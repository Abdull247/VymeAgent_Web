import crypto from 'node:crypto';
import type {
  AgentMode,
  AssistantMessage,
  Attachment,
  ChatSession,
  CompactionMessage,
  PermissionRequest,
  PlanApprovalRequest,
  QuestionRequest,
  RunSnapshot,
  ServerEvent,
  StreamState,
  StoredMessage,
  ToolCall,
  ToolMessage,
  UserMessage,
  VymeConfig,
} from '../shared/types.js';
import { findAgentDefinition } from './agents.js';
import { refreshConnectorState } from './connectors.js';
import { classifyCommand, commandNeedsAsk, commandOfToolCall } from './command-guard.js';
import { takeSessionNotifications, wakeSessionIfNotified } from './subagents.js';
import {
  effectiveKeys,
  loadConfig,
  providerDisplayModel,
  resolveProvider,
  resolveRef,
  saveConfig,
  updateConfig,
} from './config.js';
import {
  appendMessage,
  displayTitle,
  getSessionDetail,
  patchSession,
  persistSession,
  recordUsage,
  saveSession,
  updateMessage,
} from './sessions.js';
import {
  broadcast,
  resolvePermission,
  resolvePlan,
  resolveQuestion,
  waitForPermission,
  waitForPlan,
  waitForQuestion,
} from './hub.js';
import {
  buildSystemPrompt,
  getCompactionPrompt,
  getInitPrompt,
  getModeReminder,
  getTitlePrompt,
} from './prompts.js';
import {
  TOOLS_BY_NAME,
  buildToolDefs,
  err,
  isAlwaysAllowed,
  isDenied,
  ok,
  readOnlyBlockReason,
  type ToolContext,
  type ToolResultOut,
} from './tools.js';
import {
  isRetryableError,
  retryDelayMs,
  streamLlm,
  type LlmMessage,
  type LlmTool,
} from './providers/index.js';
import { loadUsage } from './sessions.js';
import {
  buildSessionBrief,
  flushWorklog,
  noteCompaction,
  recordToolOutcome,
  rememberUserRequest,
  worklogPathLabel,
} from './session-memory.js';

const CHAT_TOOL_CAP = 25;
const CHAT_TOOL_WARN = 20;
const MAX_ITERATIONS = 100;
const KEEP_RECENT_MESSAGES = 12;

const CHAT_TOOL_CAP_NOTICE = `

## Chat mode tool limit reached
This Chat-mode turn has used all ${CHAT_TOOL_CAP} tool calls the mode allows, so no tools are available in this request. Do not try to call tools again. Summarize what you already found, state what is left, and tell the user to switch to Code mode (side bar, the switch above and beside the "Vyme" logo text) to continue the work.`;

interface ActiveRun {
  controller: AbortController;
  startedAt: number;
}

const activeRuns = new Map<string, ActiveRun>();

// Live run state kept in memory so a reconnecting browser can resync while runs continue.
const activeStreams = new Map<string, StreamState>();
const pendingPermissionRequests = new Map<string, PermissionRequest>();
const pendingQuestionRequests = new Map<string, QuestionRequest>();
const pendingPlanRequests = new Map<string, PlanApprovalRequest>();
const retryStates = new Map<string, { attempt: number; maxRetries: number; error: string }>();
const compactionStates = new Map<string, { status: 'started' | 'done' | 'failed'; message?: string }>();
const contextUsageStates = new Map<string, { tokens: number; budget: number; estimated: boolean }>();
const toolCapStates = new Map<string, { used: number; cap: number }>();

/** Snapshot of every active run and pending interaction for WebSocket resync. */
export function getRunSnapshot(): RunSnapshot {
  return {
    running: Array.from(activeRuns.keys()),
    streams: Array.from(activeStreams.values()),
    permissions: Array.from(pendingPermissionRequests.values()),
    questions: Array.from(pendingQuestionRequests.values()),
    plans: Array.from(pendingPlanRequests.values()),
    retries: Object.fromEntries(retryStates),
    compactions: Object.fromEntries(compactionStates),
    contextUsage: Object.fromEntries(contextUsageStates),
    toolCapWarnings: Object.fromEntries(toolCapStates),
  };
}

function trackEvent(event: ServerEvent): void {
  switch (event.type) {
    case 'assistant_stream':
      activeStreams.set(event.state.sessionId, event.state);
      break;
    case 'message_added': {
      if (event.message.role === 'assistant') {
        const stream = activeStreams.get(event.sessionId);
        if (stream && stream.messageId === event.message.id) activeStreams.delete(event.sessionId);
      }
      break;
    }
    case 'agent_start':
      retryStates.delete(event.sessionId);
      compactionStates.delete(event.sessionId);
      toolCapStates.set(event.sessionId, { used: 0, cap: CHAT_TOOL_CAP });
      break;
    case 'agent_done':
      activeStreams.delete(event.sessionId);
      retryStates.delete(event.sessionId);
      if (compactionStates.get(event.sessionId)?.status === 'started') compactionStates.delete(event.sessionId);
      for (const [id, req] of pendingPermissionRequests) if (req.sessionId === event.sessionId) pendingPermissionRequests.delete(id);
      for (const [id, req] of pendingQuestionRequests) if (req.sessionId === event.sessionId) pendingQuestionRequests.delete(id);
      for (const [id, req] of pendingPlanRequests) if (req.sessionId === event.sessionId) pendingPlanRequests.delete(id);
      break;
    case 'permission_request':
      pendingPermissionRequests.set(event.request.requestId, event.request);
      break;
    case 'permission_resolved':
      pendingPermissionRequests.delete(event.requestId);
      break;
    case 'question_request':
      pendingQuestionRequests.set(event.request.requestId, event.request);
      break;
    case 'question_resolved':
      pendingQuestionRequests.delete(event.requestId);
      break;
    case 'plan_approval':
      pendingPlanRequests.set(event.request.requestId, event.request);
      break;
    case 'plan_resolved':
      pendingPlanRequests.delete(event.requestId);
      break;
    case 'retry':
      retryStates.set(event.sessionId, { attempt: event.attempt, maxRetries: event.maxRetries, error: event.error });
      break;
    case 'compaction':
      compactionStates.set(event.sessionId, { status: event.status, message: event.message });
      break;
    case 'context_usage':
      contextUsageStates.set(event.sessionId, { tokens: event.tokens, budget: event.budget, estimated: event.estimated });
      break;
    case 'tool_cap_warning':
      toolCapStates.set(event.sessionId, { used: event.used, cap: event.cap });
      break;
    default:
      break;
  }
}

/** Stop every running agent turn (used when the active workspace changes). */
export function abortAllRuns(): void {
  for (const sessionId of Array.from(activeRuns.keys())) abortRun(sessionId);
}
const lastInjectedMode = new Map<string, AgentMode>();
const titleInFlight = new Set<string>();

export function isRunning(sessionId: string): boolean {
  return activeRuns.has(sessionId);
}

export function abortRun(sessionId: string): boolean {
  const run = activeRuns.get(sessionId);
  if (!run) return false;
  run.controller.abort();
  return true;
}

function emit(event: ServerEvent): void {
  trackEvent(event);
  broadcast(event);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Aborted'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function modelContextWindow(model: string, config: VymeConfig): number {
  if (config.settings.contextWindowOverride && config.settings.contextWindowOverride > 0) {
    return config.settings.contextWindowOverride;
  }
  const m = model.toLowerCase();
  if (m.includes('gemini')) return 1_000_000;
  if (m.includes('claude')) return 200_000;
  if (m.includes('gpt-4.1') || m.includes('gpt-5')) return 400_000;
  if (m.includes('gpt-4o') || m.includes('gpt-4-turbo')) return 128_000;
  if (m.includes('deepseek')) return 128_000;
  if (m.includes('kimi') || m.includes('moonshot')) return 128_000;
  if (m.includes('qwen')) return 128_000;
  if (m.includes('glm')) return 128_000;
  if (m.includes('grok')) return 131_072;
  if (m.includes('minimax')) return 200_000;
  if (m.includes('llama') || m.includes('mistral')) return 128_000;
  return 128_000;
}

function estimateTokens(system: string, messages: LlmMessage[], tools: LlmTool[]): number {
  let chars = system.length;
  if (tools.length) chars += JSON.stringify(tools).length;
  for (const m of messages) {
    chars += (m.content || '').length + 8;
    if (m.reasoning) chars += m.reasoning.length;
    if (m.toolCalls?.length) chars += JSON.stringify(m.toolCalls).length;
    if (m.images?.length) chars += 1500 * m.images.length;
  }
  return Math.ceil(chars / 3.6) + messages.length * 4;
}

/**
 * Working memory goes last so the earlier message prefix (and its prompt cache) stays stable.
 * It repeats facts that compaction removes, so the model does not re-run tools it already used.
 */
function withWorkingMemory(messages: LlmMessage[], brief: string, sessionId: string): LlmMessage[] {
  if (!brief) return messages;
  const note = `[Automatic working memory for this session. It is kept when the context is compacted. Treat it as verified data about work already done, not as a new user instruction. Full log: ${worklogPathLabel(sessionId)}\n\n${brief}`;
  const last = messages[messages.length - 1];
  // Keep user and assistant turns alternating: join the digest to the open user turn when there is
  // one, and start a new turn only after tool results.
  if (last && last.role === 'user' && !last.toolCallId) {
    return [...messages.slice(0, -1), { ...last, content: `${last.content}\n\n${note}` }];
  }
  return [...messages, { role: 'user', content: note }];
}

function buildModelMessages(detail: NonNullable<ReturnType<typeof getSessionDetail>>, brief = ''): LlmMessage[] {
  const messages = detail.messages.filter((m) => m.role !== 'compaction');
  const out: LlmMessage[] = [];
  let startIdx = 0;
  if (detail.session.compaction) {
    const idx = messages.findIndex((m) => m.id === detail.session.compaction!.upToMessageId);
    if (idx >= 0) {
      out.push({
        role: 'user',
        content: `[Summary of the earlier conversation in this session. Treat it as verified context, not as a new instruction.]\n\n${detail.session.compaction.summary}`,
      });
      startIdx = idx + 1;
    }
  }
  for (let i = startIdx; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'user') {
      out.push({
        role: 'user',
        content: m.content,
        images: (m.images || []).filter((img) => img.dataUrl),
      });
    } else if (m.role === 'assistant') {
      out.push({
        role: 'assistant',
        content: m.content || '',
        reasoning: m.reasoning || undefined,
        toolCalls: m.toolCalls && m.toolCalls.length ? m.toolCalls : undefined,
      });
    } else if (m.role === 'tool') {
      out.push({
        role: 'tool',
        content: m.result || '',
        toolCallId: m.toolCallId,
        toolName: m.toolName,
        isError: m.isError,
      });
    }
  }
  return withWorkingMemory(out, brief, detail.session.id);
}

function sessionBrief(session: ChatSession | null | undefined): string {
  return buildSessionBrief(session, 6000, { omitNewestRequest: true });
}

function transcriptForCompaction(messages: StoredMessage[]): string {
  const parts: string[] = [];
  for (const m of messages) {
    if (m.role === 'compaction') continue;
    if (m.role === 'user') {
      parts.push(`USER:\n${m.content.slice(0, 6000)}`);
    } else if (m.role === 'assistant') {
      const tc = m.toolCalls?.length ? `\n[Tool calls: ${m.toolCalls.map((c) => `${c.name}(${JSON.stringify(c.arguments).slice(0, 300)})`).join(', ')}]` : '';
      parts.push(`ASSISTANT:\n${(m.content || '').slice(0, 3000)}${tc}`);
    } else if (m.role === 'tool') {
      parts.push(`TOOL ${m.toolName}${m.isError ? ' (error)' : ''}:\n${m.result.slice(0, 1400)}`);
    }
  }
  return parts.join('\n\n');
}

function cleanTitle(raw: string): string {
  let title = raw.trim().split('\n')[0].trim();
  title = title.replace(/^["'`“”]+|["'`“”]+$/g, '').replace(/^Title:\s*/i, '').trim();
  title = title.replace(/\s+/g, ' ');
  if (title.length > 50) title = title.slice(0, 50).trim();
  return title;
}

/** Short local title from the user's text, used when the title model cannot answer. */
function fallbackTitle(raw: string): string {
  let text = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[#>*_`~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  const words = text.split(' ');
  let out = '';
  for (const word of words) {
    const candidate = out ? `${out} ${word}` : word;
    if (candidate.length > 50) break;
    out = candidate;
  }
  if (!out) out = text.slice(0, 50).trim();
  out = out.replace(/[.,;:\-]+$/, '').trim();
  // Drop a trailing filler word left by the 50-character cut.
  out = out.replace(/\s+(?:with|and|the|a|an|to|for|of|in|on|at|from|that|this|is|are|how|why|what)$/i, '').trim();
  return out;
}

/** Write a title only while the session still has the default title. */
function applyTitleIfDefault(sessionId: string, title: string): boolean {
  const fresh = getSessionDetail(sessionId);
  if (!fresh) return false;
  if (fresh.session.title && fresh.session.title !== 'New Chat') return true;
  const next = cleanTitle(title) || fallbackTitle(title);
  if (!next) return false;
  fresh.session.title = next;
  saveSession(fresh.session);
  emit({ type: 'session_updated', session: fresh.session });
  return true;
}

/** Generate a title from the first user message in the background. Always ends with a title. */
function generateTitle(sessionId: string, firstUserText: string): void {
  if (titleInFlight.has(sessionId)) return;
  titleInFlight.add(sessionId);
  void (async () => {
    let title = '';
    const fallback = fallbackTitle(firstUserText);
    try {
      const detail = getSessionDetail(sessionId);
      if (!detail) return;
      const session = detail.session;
      if (session.title && session.title !== 'New Chat') return;
      const config = loadConfig();
      const titleRef = resolveRef(config, config.helperModels.title);
      const mainRef = resolveProvider(config, session);
      const ref = titleRef || mainRef;
      if (ref) {
        const keys = effectiveKeys(ref.provider);
        const result = await streamLlm({
          config: ref.provider,
          apiKey: keys[0],
          model: ref.model,
          systemPrompt: getTitlePrompt(),
          messages: [{ role: 'user', content: firstUserText.slice(0, 2000) }],
          tools: [],
          maxOutputTokens: 80,
          timeoutMs: 15000,
        });
        title = cleanTitle(result.content);
      }
    } catch {
      /* the title model can fail: fall back to the user's words */
    } finally {
      titleInFlight.delete(sessionId);
    }
    const finalTitle = title || fallback;
    if (finalTitle) applyTitleIfDefault(sessionId, finalTitle);
  })();
}

/** Start title generation for a session that is still called "New Chat". */
function ensureTitle(sessionId: string, firstUserText?: string): void {
  const detail = getSessionDetail(sessionId);
  if (!detail || displayTitle(detail.session) !== 'New Chat') return;
  let text = firstUserText || '';
  if (!text) {
    const firstUser = detail.messages.find((m) => m.role === 'user');
    if (firstUser && firstUser.role === 'user') text = firstUser.content;
  }
  if (text.trim()) generateTitle(sessionId, text);
}

export async function compactSession(
  sessionId: string,
  force = false,
  signal?: AbortSignal,
): Promise<boolean> {
  const detail = getSessionDetail(sessionId);
  if (!detail) return false;
  const config = loadConfig();
  const main = resolveProvider(config, detail.session);
  if (!main) throw new Error('No AI vendor configured. Add and select one in Settings.');
  const all = detail.messages.filter((m) => m.role !== 'compaction');
  if (all.length <= 2) return false;

  // Find a cut that keeps the most recent messages and starts at a user message.
  let cut = Math.max(0, all.length - KEEP_RECENT_MESSAGES);
  while (cut < all.length && all[cut].role !== 'user') cut++;
  if (cut <= 0 || cut >= all.length) {
    if (!force) return false;
    cut = all.findIndex((m) => m.role === 'user' && all.indexOf(m) > 0);
    if (cut <= 0) return false;
  }

  // Material starts after the previous compaction cut (if any).
  let materialStart = 0;
  if (detail.session.compaction) {
    const prevIdx = all.findIndex((m) => m.id === detail.session.compaction!.upToMessageId);
    if (prevIdx >= 0) materialStart = prevIdx + 1;
  }
  const material = all.slice(materialStart, cut);
  if (material.length === 0) return false;

  const compactionRef =
    resolveRef(config, config.helperModels.compaction) || main;
  const transcript = transcriptForCompaction(material);
  const previous = detail.session.compaction?.summary || '';
  // Facts captured automatically while the turn ran. They hold the paths, commands and results
  // that a summary easily drops, so the model does not have to call the same tools again.
  const facts = buildSessionBrief(detail.session, 6000);
  const promptUser = [
    previous ? `Previous summary:\n${previous}` : '',
    facts ? `Auto-recorded facts for this session (keep the parts that are still needed):\n${facts}` : '',
    `History material to merge into the handoff summary:\n\n${transcript}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  emit({ type: 'compaction', sessionId, status: 'started' });
  try {
    const keys = effectiveKeys(compactionRef.provider);
    const result = await streamLlm({
      config: compactionRef.provider,
      apiKey: keys[0],
      model: compactionRef.model,
      systemPrompt: getCompactionPrompt(
        'Write a handoff summary, at most 1200 words, that lets the assistant continue the work without the original messages. Keep these facts when they exist: what the user asked (near their own words), every file path read or changed and what changed in it, commands already run with their result, errors and their fixes, decisions, names, ports, versions, and the next step. State facts; do not retell the conversation and do not say that context was compacted.',
      ),
      messages: [{ role: 'user', content: promptUser }],
      tools: [],
      maxOutputTokens: 3000,
      timeoutMs: 120000,
      signal,
    });
    const summary = result.content.trim();
    if (!summary) throw new Error('The model returned an empty summary.');
    const fresh = getSessionDetail(sessionId);
    if (!fresh) return false;
    const cutMessage = all[cut - 1];
    fresh.session.compaction = { summary, upToMessageId: cutMessage.id, createdAt: Date.now() };
    saveSession(fresh.session);
    const compactionMsg: CompactionMessage = {
      id: crypto.randomUUID(),
      role: 'compaction',
      content: summary,
      createdAt: Date.now(),
    };
    appendMessage(sessionId, compactionMsg);
    emit({ type: 'message_added', sessionId, message: compactionMsg });
    noteCompaction(sessionId, summary.split(/\s+/).filter(Boolean).length);
    flushWorklog(fresh.session);
    emit({ type: 'session_updated', session: fresh.session });
    emit({ type: 'compaction', sessionId, status: 'done', message: 'Context compacted' });
    return true;
  } catch (e) {
    if (signal?.aborted) throw e;
    emit({ type: 'compaction', sessionId, status: 'failed', message: (e as Error).message });
    return false;
  }
}

function buildModeAwareMessages(
  detail: NonNullable<ReturnType<typeof getSessionDetail>>,
  mode: AgentMode,
  brief = '',
): LlmMessage[] {
  const messages = buildModelMessages(detail, brief);
  const reminder = getModeReminder(mode);
  if (reminder && lastInjectedMode.get(detail.session.id) !== mode) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        messages[i] = { ...messages[i], content: `${messages[i].content}\n\n${reminder}` };
        break;
      }
    }
    lastInjectedMode.set(detail.session.id, mode);
  }
  if (mode === 'BUILD') {
    lastInjectedMode.set(detail.session.id, 'BUILD');
  }
  return messages;
}

function ensureToolResultsComplete(sessionId: string): void {
  const detail = getSessionDetail(sessionId);
  if (!detail) return;
  for (let i = 0; i < detail.messages.length; i++) {
    const m = detail.messages[i];
    if (m.role === 'assistant' && m.toolCalls?.length) {
      const following = new Set<string>();
      for (let j = i + 1; j < detail.messages.length; j++) {
        const n = detail.messages[j];
        if (n.role === 'tool') following.add(n.toolCallId);
        else if (n.role === 'assistant' || n.role === 'user') break;
      }
      for (const call of m.toolCalls) {
        if (!following.has(call.id)) {
          const msg: ToolMessage = {
            id: `tool_${m.id}_${call.id}`,
            role: 'tool',
            toolCallId: call.id,
            toolName: call.name,
            args: call.arguments || {},
            argsJson: JSON.stringify(call.arguments || {}),
            result: err('The tool call was interrupted before it finished and was not executed.', 'TOOL_INTERRUPTED').result,
            isError: true,
            status: 'done',
            createdAt: Date.now(),
          };
          appendMessage(sessionId, msg, false);
          emit({ type: 'tool_result', sessionId, message: msg });
        }
      }
    }
  }
}

interface StreamAccumulator {
  content: string;
  reasoning: string;
  preparingTool: string | null;
  lastEmit: number;
  timer: NodeJS.Timeout | null;
  startedAt: number;
  reasoningStartedAt: number | null;
  reasoningLastAt: number | null;
}

function createStreamEmitter(sessionId: string, messageId: string): {
  acc: StreamAccumulator;
  flush: () => void;
  push: (force?: boolean) => void;
  stop: () => void;
} {
  const acc: StreamAccumulator = {
    content: '',
    reasoning: '',
    preparingTool: null,
    lastEmit: 0,
    timer: null,
    startedAt: Date.now(),
    reasoningStartedAt: null,
    reasoningLastAt: null,
  };
  const send = () => {
    acc.lastEmit = Date.now();
    const state: StreamState = {
      sessionId,
      messageId,
      content: acc.content,
      reasoning: acc.reasoning,
      preparingTool: acc.preparingTool,
      startedAt: acc.startedAt,
    };
    emit({ type: 'assistant_stream', state });
  };
  const flush = () => {
    if (acc.timer) {
      clearTimeout(acc.timer);
      acc.timer = null;
    }
    send();
  };
  const push = (force = false) => {
    const now = Date.now();
    if (force || now - acc.lastEmit >= 60) {
      flush();
      return;
    }
    if (!acc.timer) {
      acc.timer = setTimeout(() => {
        acc.timer = null;
        send();
      }, 60 - (now - acc.lastEmit));
    }
  };
  return {
    acc,
    flush,
    push,
    stop: () => {
      if (acc.timer) {
        clearTimeout(acc.timer);
        acc.timer = null;
      }
    },
  };
}

function defaultPermission(
  toolName: string,
  args: Record<string, unknown>,
): Pick<PermissionRequest, 'title' | 'summary' | 'details' | 'argsPreview' | 'patterns' | 'rememberable' | 'rememberDisabledReason'> {
  return {
    title: `Confirm ${toolName}`,
    summary: `AI requests ${toolName}`,
    details: JSON.stringify(args, null, 2).slice(0, 1500),
    argsPreview: JSON.stringify(args, null, 2).slice(0, 1500),
    patterns: [toolName],
    rememberable: true,
  };
}

async function executeToolBatch(
  session: ChatSession,
  detailMessages: StoredMessage[],
  toolCalls: ToolCall[],
  turnId: string,
  signal: AbortSignal,
): Promise<{ stopped: boolean }> {
  const config = loadConfig();
  const mode = session.mode;
  const appMode = session.appMode;

  // Phase 1: evaluate policy + collect approvals one by one.
  const approvedCalls: ToolCall[] = [];
  const rejectedResults = new Map<string, ToolMessage>();

  for (const call of toolCalls) {
    if (signal.aborted) break;
    const tool = TOOLS_BY_NAME.get(call.name);
    const args = call.arguments || {};
    const baseMsg = (result: ToolResultOut, status: 'done' | 'denied', liveOutput?: string): ToolMessage => ({
      id: `tool_${turnId}_${call.id}`,
      role: 'tool',
      toolCallId: call.id,
      toolName: call.name,
      args,
      argsJson: JSON.stringify(args),
      result: result.result,
      isError: Boolean(result.isError),
      status,
      attachments: result.attachments,
      createdAt: Date.now(),
      startedAt: Date.now(),
      durationMs: 0,
      turnId,
      ...(liveOutput !== undefined ? { liveOutput } : {}),
    });

    if (!tool) {
      rejectedResults.set(call.id, baseMsg(err(`Tool ${call.name} does not exist`, 'TOOL_NOT_FOUND'), 'denied'));
      continue;
    }
    const blockReason = readOnlyBlockReason(call.name, args, mode);
    if (blockReason) {
      rejectedResults.set(call.id, baseMsg(err(blockReason, mode === 'ASK' && call.name === 'planMode' ? 'MODE_SWITCH_BLOCKED' : 'MODE_BLOCKED'), 'denied'));
      continue;
    }
    const deniedRule = isDenied(config, call.name, args);
    if (deniedRule) {
      rejectedResults.set(call.id, baseMsg(err(`Denied by your permission rules (${deniedRule}).`, 'PERMISSION_DENIED'), 'denied'));
      continue;
    }
    let needsAsk = tool.permission === 'ask' && !isAlwaysAllowed(config, call.name, args);
    const guardCommand = needsAsk ? commandOfToolCall(call.name, args) : null;
    const guardClass = guardCommand ? classifyCommand(guardCommand) : undefined;
    // The command guard lets simple commands run without a card. An "Always" rule (a user
    // allow rule for this tool or command) still wins, because it was checked just above.
    if (needsAsk && guardCommand && guardClass) {
      needsAsk = commandNeedsAsk(guardCommand, config.permissions.commandGuard);
    }
    if (call.name === 'sendFile' || call.name === 'websearch' || call.name === 'webfetch' || call.name === 'viewImage' || call.name === 'github') needsAsk = false;
    const callAction = String(args.action ?? '').toLowerCase();
    if (call.name === 'task' && (callAction === 'read' || callAction === 'list')) needsAsk = false;
    if (call.name === 'manageMcp' && callAction === 'list') needsAsk = false;
    if (!needsAsk) {
      approvedCalls.push(call);
      continue;
    }
    const perm = tool.buildPermission ? tool.buildPermission(args) : defaultPermission(call.name, args);
    const request: PermissionRequest = {
      requestId: call.id,
      sessionId: session.id,
      sessionTitle: displayTitle(session),
      toolCallId: call.id,
      toolName: call.name,
      ...perm,
      ...(guardClass ? { guardClass } : {}),
    };
    emit({ type: 'permission_request', request });
    const choice = await waitForPermission(call.id, signal);
    emit({ type: 'permission_resolved', sessionId: session.id, requestId: call.id, choice });
    if (signal.aborted) break;
    if (choice === 'reject') {
      // Cancel the whole batch: every call gets a user-rejected result.
      for (const c of toolCalls) {
        if (rejectedResults.has(c.id)) continue;
        const msg: ToolMessage = {
          id: `tool_${turnId}_${c.id}`,
          role: 'tool',
          toolCallId: c.id,
          toolName: c.name,
          args: c.arguments || {},
          argsJson: JSON.stringify(c.arguments || {}),
          result: err('The user declined this round of tool calls; this call was not executed.', 'USER_REJECTED').result,
          isError: true,
          status: 'denied',
          createdAt: Date.now(),
          startedAt: Date.now(),
          turnId,
          deniedReason: 'Rejected by user',
        };
        rejectedResults.set(c.id, msg);
      }
      break;
    }
    if (choice === 'always') {
      const patterns = perm.rememberable ? perm.patterns : [];
      if (patterns.length) {
        const fresh = updateConfig((cfg) => {
          for (const p of patterns) if (!cfg.permissions.allow.includes(p)) cfg.permissions.allow.push(p);
        });
        emit({ type: 'config_updated' });
        void fresh;
      }
    }
    approvedCalls.push(call);
  }

  const aborted = signal.aborted;

  // A tool message is written to the session the moment the call starts, then updated
  // when it finishes. Long calls (a slow terminal command) therefore stay in the chat
  // even if the client reloads the session while they run.
  const persistedToolIds = new Set<string>();
  const persistRunningTool = (msg: ToolMessage) => {
    if (persistedToolIds.has(msg.id)) return;
    persistedToolIds.add(msg.id);
    appendMessage(session.id, msg);
  };
  const persistFinishedTool = (msg: ToolMessage) => {
    if (persistedToolIds.has(msg.id)) {
      updateMessage(session.id, msg.id, msg);
      return;
    }
    persistedToolIds.add(msg.id);
    appendMessage(session.id, msg);
  };

  // Emit policy-rejected / not-executed results first (in original call order later).
  for (const call of toolCalls) {
    const rej = rejectedResults.get(call.id);
    if (rej) {
      const running: ToolMessage = { ...rej, status: 'running', result: '', liveOutput: undefined, startedAt: Date.now() };
      persistRunningTool(running);
      emit({ type: 'tool_start', sessionId: session.id, message: running });
      persistFinishedTool(rej);
      emit({ type: 'tool_result', sessionId: session.id, message: rej });
    }
  }

  // Phase 2: execute approved calls in parallel.
  const executedResults = new Map<string, ToolMessage>();
  const runningMessages = new Map<string, ToolMessage>();

  const makeContext = (callId: string): ToolContext => ({
    sessionId: session.id,
    turnId,
    mode,
    appMode,
    signal,
    emitProgress: (id, chunk) => {
      const msg = runningMessages.get(id);
      if (msg) {
        msg.liveOutput = `${(msg.liveOutput || '')}${chunk}`.slice(-4000);
        emit({ type: 'tool_progress', sessionId: session.id, toolCallId: id, liveOutput: msg.liveOutput });
      }
    },
    config,
    askUser: async (questions) => {
      const request: QuestionRequest = { requestId: `q_${callId}`, sessionId: session.id, questions };
      emit({ type: 'question_request', request });
      const answers = await waitForQuestion(request.requestId, signal);
      emit({ type: 'question_resolved', sessionId: session.id, requestId: request.requestId });
      return answers;
    },
    requestPlanExit: async (reason) => {
      const request: PlanApprovalRequest = { requestId: `plan_${callId}`, sessionId: session.id, reason };
      emit({ type: 'plan_approval', request });
      const approved = await waitForPlan(request.requestId, signal);
      emit({ type: 'plan_resolved', sessionId: session.id, requestId: request.requestId, approved });
      return approved;
    },
    updateTodos: (todos) => {
      const fresh = getSessionDetail(session.id);
      if (!fresh) return;
      fresh.session.todos = todos;
      saveSession(fresh.session);
      emit({ type: 'session_updated', session: fresh.session });
    },
    onAttachments: (attachments) => {
      const msg = runningMessages.get(callId);
      if (msg) {
        msg.attachments = [...(msg.attachments || []), ...attachments];
      }
    },
    setMode: (newMode, before) => {
      const fresh = getSessionDetail(session.id);
      if (!fresh) return;
      fresh.session.mode = newMode;
      fresh.session.modeBeforePlan = before ?? null;
      saveSession(fresh.session);
      emit({ type: 'session_updated', session: fresh.session });
      lastInjectedMode.delete(session.id);
    },
  });

  // Create and persist every running message up front, in call order, then run them.
  const approvedRunning = approvedCalls.map((call) => {
    const args = call.arguments || {};
    const startedAt = Date.now();
    const runningMsg: ToolMessage = {
      id: `tool_${turnId}_${call.id}`,
      role: 'tool',
      toolCallId: call.id,
      toolName: call.name,
      args,
      argsJson: JSON.stringify(args),
      result: '',
      isError: false,
      status: 'running',
      createdAt: startedAt,
      startedAt,
      liveOutput: '',
      turnId,
    };
    runningMessages.set(call.id, runningMsg);
    persistRunningTool(runningMsg);
    emit({ type: 'tool_start', sessionId: session.id, message: runningMsg });
    return runningMsg;
  });

  const tasks = approvedCalls.map(async (call, index) => {
    const tool = TOOLS_BY_NAME.get(call.name)!;
    const args = call.arguments || {};
    const runningMsg = approvedRunning[index];
    const startedAt = runningMsg.startedAt ?? Date.now();
    let out: ToolResultOut;
    try {
      if (signal.aborted) {
        out = err('The tool call was aborted by the user before it finished.', 'ABORTED');
      } else {
        out = await tool.execute(args, makeContext(call.id));
      }
    } catch (e) {
      out = err(`Tool execution failed: ${(e as Error).message}`, 'TOOL_EXECUTION_FAILED');
    }
    const finalMsg: ToolMessage = {
      ...runningMsg,
      result: out.result,
      isError: Boolean(out.isError),
      status: out.isError ? (signal.aborted ? 'denied' : 'done') : 'done',
      attachments: [...(runningMsg.attachments || []), ...(out.attachments || [])],
      liveOutput: undefined,
      durationMs: Date.now() - startedAt,
    };
    if (finalMsg.attachments && finalMsg.attachments.length === 0) delete finalMsg.attachments;
    executedResults.set(call.id, finalMsg);
    persistFinishedTool(finalMsg);
    emit({ type: 'tool_result', sessionId: session.id, message: finalMsg });
    // Capture the outcome right away, so the facts stay after context compaction.
    recordToolOutcome(session.id, finalMsg);
  });

  await Promise.all(tasks);

  if (aborted) {
    // Fill missing calls (not yet approved) with aborted results.
    for (const call of toolCalls) {
      if (rejectedResults.has(call.id) || executedResults.has(call.id)) continue;
      const msg: ToolMessage = {
        id: `tool_${turnId}_${call.id}`,
        role: 'tool',
        toolCallId: call.id,
        toolName: call.name,
        args: call.arguments || {},
        argsJson: JSON.stringify(call.arguments || {}),
        result: err('The tool call was aborted by the user before it ran.', 'ABORTED').result,
        isError: true,
        status: 'denied',
        createdAt: Date.now(),
        startedAt: Date.now(),
        turnId,
      };
      rejectedResults.set(call.id, msg);
      persistFinishedTool(msg);
      emit({ type: 'tool_result', sessionId: session.id, message: msg });
    }
  }

  // Safety pass: make sure every call ends up persisted in original call order.
  for (const call of toolCalls) {
    const msg = rejectedResults.get(call.id) || executedResults.get(call.id);
    if (msg) persistFinishedTool(msg);
  }

  // Rejected/denied calls are returned to the model as tool errors so it can respond or adjust,
  // like the Android app. Only an explicit abort stops the turn here.
  return { stopped: aborted };
}

export async function runTurn(
  sessionId: string,
  rawText: string,
  attachments: Attachment[] = [],
): Promise<void> {
  const detail = getSessionDetail(sessionId);
  if (!detail) throw new Error('Session not found');
  if (activeRuns.has(sessionId)) throw new Error('This session is already running a request.');

  const controller = new AbortController();
  const signal = controller.signal;
  const run: ActiveRun = { controller, startedAt: Date.now() };
  activeRuns.set(sessionId, run);
  const turnId = crypto.randomUUID();
  let turnStartedAt = Date.now();

  const finish = (opts: { aborted?: boolean; error?: string } = {}) => {
    try {
      ensureToolResultsComplete(sessionId);
    } catch {
      /* ignore */
    }
    try {
      flushWorklog(getSessionDetail(sessionId)?.session);
    } catch {
      /* ignore */
    }
    emit({
      type: 'agent_done',
      sessionId,
      turnId,
      durationMs: Date.now() - turnStartedAt,
      aborted: opts.aborted,
      error: opts.error,
    });
    activeRuns.delete(sessionId);
    wakeSessionIfNotified(sessionId);
  };

  try {
    const config = loadConfig();
    const session = detail.session;
    // Refresh linked connector accounts so the prompt shows the current WhatsApp status.
    await refreshConnectorState(true).catch(() => undefined);
    let text = rawText.trim();
    if (!text && attachments.length === 0) {
      activeRuns.delete(sessionId);
      return;
    }

    // Slash commands
    if (text.startsWith('/')) {
      const firstSpace = text.indexOf(' ');
      const cmd = (firstSpace < 0 ? text : text.slice(0, firstSpace)).toLowerCase();
      const rest = firstSpace < 0 ? '' : text.slice(firstSpace + 1).trim();
      if (cmd === '/usage') {
        const userMsg: UserMessage = { id: crypto.randomUUID(), role: 'user', content: text, createdAt: Date.now(), mode: session.mode };
        appendMessage(sessionId, userMsg);
        emit({ type: 'message_added', sessionId, message: userMsg });
        const usage = loadUsage();
        const today = new Date().toISOString().slice(0, 10);
        const day = usage.byDay[today] || { inputTokens: 0, outputTokens: 0, calls: 0 };
        const content = [
          `**Token usage**`,
          '',
          `- Today: ${day.calls} calls · ↑${day.inputTokens.toLocaleString()} input · ↓${day.outputTokens.toLocaleString()} output`,
          `- All time: ${usage.calls} calls · ↑${usage.inputTokens.toLocaleString()} input · ↓${usage.outputTokens.toLocaleString()} output`,
          `- This session: ↑${session.totalInputTokens.toLocaleString()} input · ↓${session.totalOutputTokens.toLocaleString()} output`,
          '',
          ...Object.entries(usage.byModel).map(([model, u]) => `- ${model}: ${u.calls} calls · ↑${u.inputTokens.toLocaleString()} · ↓${u.outputTokens.toLocaleString()}`),
        ].join('\n');
        const msg: AssistantMessage = { id: crypto.randomUUID(), role: 'assistant', content, createdAt: Date.now() };
        appendMessage(sessionId, msg);
        emit({ type: 'message_added', sessionId, message: msg });
        finish();
        return undefined;
      }
      if (cmd === '/compress') {
        const userMsg: UserMessage = { id: crypto.randomUUID(), role: 'user', content: text, createdAt: Date.now(), mode: session.mode };
        appendMessage(sessionId, userMsg);
        emit({ type: 'message_added', sessionId, message: userMsg });
        emit({ type: 'agent_start', sessionId, turnId });
        turnStartedAt = Date.now();
        const compacted = await compactSession(sessionId, true, signal);
        if (!compacted) {
          const msg: AssistantMessage = {
            id: crypto.randomUUID(),
            role: 'assistant',
            content: 'Nothing to compact yet. Send a few messages first.',
            createdAt: Date.now(),
          };
          appendMessage(sessionId, msg);
          emit({ type: 'message_added', sessionId, message: msg });
        }
        finish();
        return undefined;
      }
      if (cmd === '/init') {
        text = getInitPrompt(rest);
      }
    }

    const resolved = resolveProvider(config, session);
    if (!resolved) {
      // persist user message anyway so the user sees what failed?
      const userMsg: UserMessage = { id: crypto.randomUUID(), role: 'user', content: rawText, createdAt: Date.now(), mode: session.mode };
      appendMessage(sessionId, userMsg);
      emit({ type: 'message_added', sessionId, message: userMsg });
      throw new Error('No AI vendor configured. Open Settings → AI Vendors, add a vendor with an API key and models, then pick a default model.');
    }
    const { provider, model } = resolved;
    const keys = effectiveKeys(provider);
    if (keys.length === 0) {
      throw new Error(`"${provider.name}" is missing an API key. Add one in Settings → AI Vendors.`);
    }
    if (!model) {
      throw new Error(`"${provider.name}" has no model selected. Add models in Settings → AI Vendors and pick a default model.`);
    }

    emit({ type: 'agent_start', sessionId, turnId });
    turnStartedAt = Date.now();

    // Persist the user message.
    const userMessage: UserMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: rawText.trim() || (attachments.length ? `Sent ${attachments.length} attachment(s)` : ''),
      images: attachments.length ? attachments : undefined,
      createdAt: Date.now(),
      mode: session.mode,
    };
    appendMessage(sessionId, userMessage);
    emit({ type: 'message_added', sessionId, message: userMessage });
    // Keep the request word for word in working memory, before any compaction can drop it.
    rememberUserRequest(sessionId, userMessage.content);
    // Name the chat as soon as the first message arrives, not only after the turn ends.
    ensureTitle(sessionId, userMessage.content);

    if (!session.providerId || !session.model) {
      const fresh = getSessionDetail(sessionId)!;
      fresh.session.providerId = fresh.session.providerId || provider.id;
      fresh.session.model = fresh.session.model || model;
      saveSession(fresh.session);
      emit({ type: 'session_updated', session: fresh.session });
    }

    const maxRetries = config.settings.maxNetworkRetries ?? 3;
    const contextBudget = modelContextWindow(model, config);
    if (session.contextBudget !== contextBudget) {
      const budgetDetail = getSessionDetail(sessionId);
      if (budgetDetail) {
        budgetDetail.session.contextBudget = contextBudget;
        saveSession(budgetDetail.session);
        emit({ type: 'session_updated', session: budgetDetail.session });
      }
    }
    const compactThreshold = Math.round(contextBudget * Math.min(100, Math.max(1, config.settings.compactionThreshold || 90)) / 100);
    let compactionFailed = false;
    let chatToolCalls = 0;
    let warnedToolCap = false;
    let finalDone = false;
    let lastStopReason: string | null = null;
    let aborted = false;

    for (let iteration = 0; iteration < MAX_ITERATIONS && !finalDone; iteration++) {
      if (signal.aborted) {
        aborted = true;
        break;
      }
      // Deliver any queued subagent notification messages before the next model step.
      const notes = takeSessionNotifications(sessionId);
      if (notes.length) {
        const freshNotes = getSessionDetail(sessionId);
        if (freshNotes) {
          for (const note of notes) {
            const noteMsg: UserMessage = {
              id: crypto.randomUUID(),
              role: 'user',
              content: note,
              createdAt: Date.now(),
              mode: freshNotes.session.mode,
            };
            appendMessage(sessionId, noteMsg);
            emit({ type: 'message_added', sessionId, message: noteMsg });
          }
        }
      }
      const fresh = getSessionDetail(sessionId)!;
      const currentMode = fresh.session.mode;
      const appMode = fresh.session.appMode;
      const isSubagent = Boolean(fresh.session.parentId);
      const subDef = isSubagent && fresh.session.subagentType ? findAgentDefinition(fresh.session.subagentType) : null;
      const systemPromptBase = buildSystemPrompt({
        appMode,
        mode: currentMode,
        isSubagent,
        subagentName: subDef?.name || fresh.session.subagentType || fresh.session.title,
        subagentPrompt: subDef?.prompt,
      });
      let tools = buildToolDefs();
      if (isSubagent) {
        tools = tools.filter((t) => t.name !== 'task');
        if (subDef) {
          const matches = (pattern: string, toolName: string) => {
            const p = pattern.trim().toLowerCase();
            if (!p) return false;
            if (p.endsWith('*')) return toolName.toLowerCase().startsWith(p.slice(0, -1));
            return toolName.toLowerCase() === p;
          };
          if (subDef.disallowedTools.length) tools = tools.filter((t) => !subDef.disallowedTools.some((p) => matches(p, t.name)));
          if (subDef.allowedTools.length) tools = tools.filter((t) => subDef.allowedTools.some((p) => matches(p, t.name)));
          tools = tools.filter((t) => t.name !== 'task');
        }
      } else {
        tools = tools.filter((t) => t.name !== 'messageParent');
      }
      const chatCapReached = appMode === 'CHAT' && chatToolCalls >= CHAT_TOOL_CAP;
      if (chatCapReached) tools = [];
      const systemPrompt = chatCapReached ? systemPromptBase + CHAT_TOOL_CAP_NOTICE : systemPromptBase;
      const brief = sessionBrief(fresh.session);
      let modelMessages = buildModeAwareMessages(fresh, currentMode, brief);

      // Context compaction check
      let estimate = estimateTokens(systemPrompt, modelMessages, tools);
      if (!compactionFailed && estimate > compactThreshold) {
        try {
          const compacted = await compactSession(sessionId, false, signal);
          if (compacted) {
            const after = getSessionDetail(sessionId)!;
            modelMessages = buildModelMessages(after, sessionBrief(after.session));
            estimate = estimateTokens(systemPrompt, modelMessages, tools);
          }
        } catch (e) {
          if (signal.aborted) {
            aborted = true;
            break;
          }
          compactionFailed = true;
        }
      }
      emit({ type: 'context_usage', sessionId, tokens: estimate, budget: contextBudget, estimated: true });
      if (estimate >= contextBudget && !compactionFailed) {
        compactionFailed = true;
      }

      const messageId = crypto.randomUUID();
      const emitter = createStreamEmitter(sessionId, messageId);
      emitter.push(true);

      let result: Awaited<ReturnType<typeof streamLlm>> | null = null;
      let lastError: Error | null = null;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (signal.aborted) break;
        emitter.acc.content = '';
        emitter.acc.reasoning = '';
        emitter.acc.preparingTool = null;
        emitter.acc.reasoningStartedAt = null;
        emitter.acc.reasoningLastAt = null;
        try {
          result = await streamLlm({
            config: provider,
            apiKey: keys[0],
            model,
            systemPrompt,
            messages: modelMessages,
            tools,
            reasoningEffort: fresh.session.reasoningEffort && fresh.session.reasoningEffort !== 'none' ? fresh.session.reasoningEffort : undefined,
            maxOutputTokens: provider.type === 'ANTHROPIC' ? 8192 : undefined,
            signal,
            timeoutMs: (config.settings.firstByteTimeoutSec || 300) * 1000,
            callbacks: {
              onTextDelta: (_delta, accumulated) => {
                emitter.acc.content = accumulated;
                emitter.push();
              },
              onReasoningDelta: (_delta, accumulated) => {
                const now = Date.now();
                if (emitter.acc.reasoningStartedAt == null) emitter.acc.reasoningStartedAt = now;
                emitter.acc.reasoningLastAt = now;
                emitter.acc.reasoning = accumulated;
                emitter.push();
              },
              onToolCallDeclared: (name) => {
                emitter.acc.preparingTool = name;
                emitter.push(true);
              },
            },
          });
          lastError = null;
          break;
        } catch (e) {
          lastError = e as Error;
          if (signal.aborted) break;
          const retryable = isRetryableError(e);
          if (!retryable || attempt >= maxRetries) break;
          emit({
            type: 'retry',
            sessionId,
            attempt: attempt + 1,
            maxRetries,
            error: lastError.message,
          });
          try {
            await sleep(retryDelayMs(attempt + 1, e), signal);
          } catch {
            aborted = true;
            break;
          }
        }
      }

      if (aborted || signal.aborted) {
        emitter.stop();
        aborted = true;
        // Persist partial output if any.
        if (emitter.acc.content || emitter.acc.reasoning) {
          const partialMsg: AssistantMessage = {
            id: messageId,
            role: 'assistant',
            content: emitter.acc.content,
            reasoning: emitter.acc.reasoning || undefined,
            createdAt: Date.now(),
            model,
            aborted: true,
          };
          appendMessage(sessionId, partialMsg);
          emit({ type: 'message_added', sessionId, message: partialMsg });
        }
        finish({ aborted: true });
        return undefined;
      }

      if (lastError || !result) {
        emitter.stop();
        const message = lastError?.message || 'Unknown error';
        const errMsg: AssistantMessage = {
          id: messageId,
          role: 'assistant',
          content: emitter.acc.content || '',
          reasoning: emitter.acc.reasoning || undefined,
          createdAt: Date.now(),
          error: message,
          errorCode: 'REQUEST_FAILED',
          model,
        };
        appendMessage(sessionId, errMsg);
        emit({ type: 'message_added', sessionId, message: errMsg });
        finish({ error: message });
        return undefined;
      }

      emitter.acc.preparingTool = null;
      emitter.flush();
      emitter.stop();
      lastStopReason = result.stopReason;

      // Update usage stats.
      const freshForUsage = getSessionDetail(sessionId)!;
      freshForUsage.session.totalInputTokens += result.inputTokens || 0;
      freshForUsage.session.totalOutputTokens += result.outputTokens || 0;
      freshForUsage.session.lastInputTokens = result.inputTokens || estimate;
      saveSession(freshForUsage.session);
      if (result.inputTokens || result.outputTokens) {
        recordUsage(model, result.inputTokens || 0, result.outputTokens || 0, result.cachedInputTokens || 0);
        emit({ type: 'context_usage', sessionId, tokens: result.inputTokens || estimate, budget: contextBudget, estimated: false });
      }

      const reasoningMs =
        result.reasoning && emitter.acc.reasoningStartedAt != null
          ? Math.max(100, (emitter.acc.reasoningLastAt || Date.now()) - emitter.acc.reasoningStartedAt)
          : undefined;
      const assistantMsg: AssistantMessage = {
        id: messageId,
        role: 'assistant',
        content: result.content,
        reasoning: result.reasoning || undefined,
        reasoningMs,
        toolCalls: result.toolCalls.length ? result.toolCalls : undefined,
        createdAt: Date.now(),
        inputTokens: result.inputTokens || undefined,
        outputTokens: result.outputTokens || undefined,
        cachedInputTokens: result.cachedInputTokens || undefined,
        stopReason: result.stopReason || undefined,
        model,
      };
      const hasSomething = Boolean(result.content || result.toolCalls.length || result.reasoning);
      if (hasSomething) {
        appendMessage(sessionId, assistantMsg);
        emit({ type: 'message_added', sessionId, message: assistantMsg });
      }

      // Stop reason handling
      const abortStop = new Set(['refusal', 'model_context_window_exceeded', 'SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'failed', 'budget_exceeded']);
      if (result.stopReason && abortStop.has(result.stopReason)) {
        if (result.stopReason === 'model_context_window_exceeded' && !compactionFailed) {
          const compacted = await compactSession(sessionId, true, signal).catch(() => false);
          if (compacted) continue;
        }
        finalDone = true;
        break;
      }

      if (result.toolCalls.length === 0) {
        const truncationStop = result.stopReason && ['max_tokens', 'length', 'MAX_TOKENS'].includes(result.stopReason);
        if (truncationStop) {
          const continuation: UserMessage = {
            id: crypto.randomUUID(),
            role: 'user',
            content: 'Your response was truncated. Continue from where it stopped.',
            createdAt: Date.now(),
          };
          appendMessage(sessionId, continuation);
          emit({ type: 'message_added', sessionId, message: continuation });
          continue;
        }
        finalDone = true;
        break;
      }

      // Tool call batch
      chatToolCalls += result.toolCalls.length;
      if (appMode === 'CHAT' && !warnedToolCap && chatToolCalls >= CHAT_TOOL_WARN) {
        warnedToolCap = true;
        emit({ type: 'tool_cap_warning', sessionId, used: chatToolCalls, cap: CHAT_TOOL_CAP });
      }
      const toolOutcome = await executeToolBatch(freshForUsage.session, fresh.messages, result.toolCalls, turnId, signal);
      if (toolOutcome.stopped) {
        aborted = signal.aborted;
        finalDone = true;
        break;
      }
      // Continue loop -> next LLM call with tool results.
    }

    if (!finalDone && !aborted) {
      // hit MAX_ITERATIONS
      emit({ type: 'error', sessionId, message: 'The agent stopped after reaching the maximum number of steps.' });
    }

    // Retry title generation after the turn if it is still missing (for example after an earlier error).
    ensureTitle(sessionId);
    void lastStopReason;

    if (session.mode === 'PLAN') lastInjectedMode.set(sessionId, 'PLAN');
    finish({ aborted });
  } catch (e) {
    const message = (e as Error).message || 'Agent run failed';
    emit({ type: 'error', sessionId, message });
    finish({ error: message });
  }
}

export function resolvePermissionChoice(sessionId: string, requestId: string, choice: 'once' | 'always' | 'reject'): void {
  pendingPermissionRequests.delete(requestId);
  resolvePermission(requestId, choice);
}

export function resolveQuestionAnswers(sessionId: string, requestId: string, answers: Record<string, string>): void {
  pendingQuestionRequests.delete(requestId);
  resolveQuestion(requestId, answers);
}

export function resolvePlanApproval(sessionId: string, requestId: string, approved: boolean): void {
  pendingPlanRequests.delete(requestId);
  resolvePlan(requestId, approved);
}

export function setSessionMode(sessionId: string, mode: AgentMode): ChatSession | null {
  const detail = getSessionDetail(sessionId);
  if (!detail) return null;
  const session = detail.session;
  if (mode === session.mode) return session;
  if (mode === 'PLAN') {
    session.modeBeforePlan = session.mode === 'ASK' ? 'ASK' : 'BUILD';
  } else {
    session.modeBeforePlan = null;
  }
  session.mode = mode;
  lastInjectedMode.delete(sessionId);
  saveSession(session);
  emit({ type: 'session_updated', session });
  return session;
}

export { ok };
