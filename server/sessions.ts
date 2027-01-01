import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  AgentMode,
  AppMode,
  ChatSession,
  SessionDetail,
  StoredMessage,
  TokenUsage,
  ToolMessage,
} from '../shared/types.js';
import { SESSIONS_DIR, VYME_DIR, getWorkspaceName } from './config.js';
import { deleteSessionMemory } from './session-memory.js';

const cache = new Map<string, SessionDetail>();

function sessionFile(id: string): string {
  return path.join(SESSIONS_DIR, `${id}.json`);
}

function defaultTitle(): string {
  return 'New Chat';
}

export function createSession(appMode: AppMode = 'CODE'): ChatSession {
  const now = Date.now();
  const session: ChatSession = {
    id: crypto.randomUUID(),
    title: defaultTitle(),
    createdAt: now,
    updatedAt: now,
    appMode,
    workspace: getWorkspaceName(),
    mode: 'BUILD',
    modeBeforePlan: null,
    reasoningEffort: 'medium',
    providerId: null,
    model: null,
    todos: [],
    totalInputTokens: 0,
    totalOutputTokens: 0,
    lastInputTokens: 0,
    isPinned: false,
    compaction: null,
  };
  const detail: SessionDetail = { session, messages: [] };
  cache.set(session.id, detail);
  persistSession(session.id);
  return session;
}

export function createSubSession(opts: {
  parentId: string;
  title: string;
  subagentType: string;
  providerId?: string | null;
  model?: string | null;
  appMode?: AppMode;
  workspace?: string;
}): ChatSession {
  const now = Date.now();
  const session: ChatSession = {
    id: crypto.randomUUID(),
    title: opts.title || 'Subagent task',
    createdAt: now,
    updatedAt: now,
    appMode: opts.appMode || 'CODE',
    workspace: opts.workspace || getWorkspaceName(),
    mode: 'BUILD',
    modeBeforePlan: null,
    reasoningEffort: 'medium',
    providerId: opts.providerId || null,
    model: opts.model || null,
    todos: [],
    totalInputTokens: 0,
    totalOutputTokens: 0,
    lastInputTokens: 0,
    isPinned: false,
    compaction: null,
    parentId: opts.parentId,
    subagentType: opts.subagentType,
  };
  const detail: SessionDetail = { session, messages: [] };
  cache.set(session.id, detail);
  persistSession(session.id);
  return session;
}

/** Child sessions spawned by the task tool, oldest first. */
export function listChildSessions(parentId: string): ChatSession[] {
  const files = fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.json'));
  const children: ChatSession[] = [];
  for (const f of files) {
    const id = f.replace(/\.json$/, '');
    const detail = getSessionDetail(id);
    if (detail && detail.session.parentId === parentId) children.push(detail.session);
  }
  children.sort((a, b) => a.createdAt - b.createdAt);
  return children;
}

export function persistSession(id: string): void {
  const detail = cache.get(id);
  if (!detail) return;
  detail.session.updatedAt = Math.max(detail.session.updatedAt, Date.now());
  const tmp = `${sessionFile(id)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(detail, null, 2), 'utf8');
  fs.renameSync(tmp, sessionFile(id));
}

export function persistSessionQuiet(id: string, touch = true): void {
  const detail = cache.get(id);
  if (!detail) return;
  if (!touch) {
    const prev = detail.session.updatedAt;
    persistSession(id);
    detail.session.updatedAt = prev;
  } else {
    persistSession(id);
  }
}

export function getSessionDetail(id: string): SessionDetail | null {
  if (cache.has(id)) return cache.get(id)!;
  const file = sessionFile(id);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as SessionDetail;
    if (!parsed.session) return null;
    parsed.session.todos = parsed.session.todos || [];
    parsed.messages = parsed.messages || [];
    // A tool that was still running when the server stopped can never finish.
    // Mark it as interrupted, so the chat does not show a spinner forever.
    for (const msg of parsed.messages) {
      const tool = msg as Partial<ToolMessage>;
      if (tool.role !== 'tool' || tool.status !== 'running') continue;
      tool.status = 'done';
      if (!tool.result) {
        tool.isError = true;
        tool.result = JSON.stringify({
          status: 'error',
          message: 'Interrupted before it finished (the server restarted while this tool was running).',
          code: 'INTERRUPTED',
        });
      }
      tool.liveOutput = undefined;
    }
    cache.set(id, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export function getSession(id: string): ChatSession | null {
  return getSessionDetail(id)?.session || null;
}

export function saveSession(session: ChatSession): ChatSession {
  const detail = getSessionDetail(session.id);
  if (detail) {
    detail.session = session;
  } else {
    cache.set(session.id, { session, messages: [] });
  }
  persistSession(session.id);
  return session;
}

export function patchSession(id: string, patch: Partial<ChatSession>): ChatSession | null {
  const detail = getSessionDetail(id);
  if (!detail) return null;
  detail.session = { ...detail.session, ...patch };
  persistSession(id);
  return detail.session;
}

export function appendMessage(sessionId: string, message: StoredMessage, touch = true): void {
  const detail = getSessionDetail(sessionId);
  if (!detail) return;
  detail.messages.push(message);
  const session = detail.session;
  if (touch) {
    session.updatedAt = Date.now();
    persistSession(sessionId);
  } else {
    persistSessionQuiet(sessionId, false);
  }
}

export function updateMessage(sessionId: string, messageId: string, patch: Partial<StoredMessage>): StoredMessage | null {
  const detail = getSessionDetail(sessionId);
  if (!detail) return null;
  const idx = detail.messages.findIndex((m) => m.id === messageId);
  if (idx < 0) return null;
  detail.messages[idx] = { ...detail.messages[idx], ...patch } as StoredMessage;
  persistSessionQuiet(sessionId, false);
  return detail.messages[idx];
}

export function removeMessage(sessionId: string, messageId: string): void {
  const detail = getSessionDetail(sessionId);
  if (!detail) return;
  detail.messages = detail.messages.filter((m) => m.id !== messageId);
  persistSessionQuiet(sessionId, false);
}

export function listSessions(workspaceName: string | null = getWorkspaceName()): ChatSession[] {
  const files = fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.json'));
  const sessions: ChatSession[] = [];
  for (const f of files) {
    const id = f.replace(/\.json$/, '');
    const detail = getSessionDetail(id);
    if (!detail) continue;
    if (detail.session.parentId) continue;
    const sessionWorkspace = detail.session.workspace || 'default';
    if (workspaceName && sessionWorkspace !== workspaceName) continue;
    sessions.push(detail.session);
  }
  sessions.sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.updatedAt - a.updatedAt);
  return sessions;
}

export function deleteSession(id: string): void {
  cache.delete(id);
  const file = sessionFile(id);
  if (fs.existsSync(file)) fs.unlinkSync(file);
  deleteSessionMemory(id);
}

export function deleteSessionsByWorkspace(workspaceName: string): number {
  let removed = 0;
  for (const session of listSessions(null)) {
    if ((session.workspace || 'default') === workspaceName) {
      deleteSession(session.id);
      removed += 1;
    }
  }
  return removed;
}

export function touchSession(id: string): void {
  const detail = getSessionDetail(id);
  if (!detail) return;
  detail.session.updatedAt = Date.now();
  persistSessionQuiet(id, true);
}

export function displayTitle(session: ChatSession): string {
  return session.title?.trim() || 'New Chat';
}

export function setMode(session: ChatSession, mode: AgentMode): ChatSession {
  if (mode === session.mode) return session;
  if (mode === 'PLAN') {
    session.modeBeforePlan = session.mode === 'ASK' ? 'ASK' : 'BUILD';
  } else {
    session.modeBeforePlan = null;
  }
  session.mode = mode;
  return saveSession(session);
}

// ---------- Usage statistics ----------

const USAGE_FILE = path.join(VYME_DIR, 'usage.json');

export function emptyUsage(): TokenUsage {
  return { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, calls: 0, byModel: {}, byDay: {} };
}

export function loadUsage(): TokenUsage {
  try {
    if (fs.existsSync(USAGE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8'));
      return { ...emptyUsage(), ...parsed };
    }
  } catch {
    /* ignore */
  }
  return emptyUsage();
}

export function recordUsage(model: string, inputTokens: number, outputTokens: number, cachedInputTokens: number): void {
  const usage = loadUsage();
  usage.inputTokens += inputTokens;
  usage.outputTokens += outputTokens;
  usage.cachedInputTokens += cachedInputTokens;
  usage.calls += 1;
  const m = (usage.byModel[model] ||= { inputTokens: 0, outputTokens: 0, calls: 0 });
  m.inputTokens += inputTokens;
  m.outputTokens += outputTokens;
  m.calls += 1;
  const day = new Date().toISOString().slice(0, 10);
  const d = (usage.byDay[day] ||= { inputTokens: 0, outputTokens: 0, calls: 0 });
  d.inputTokens += inputTokens;
  d.outputTokens += outputTokens;
  d.calls += 1;
  try {
    fs.writeFileSync(USAGE_FILE, JSON.stringify(usage, null, 2), 'utf8');
  } catch {
    /* ignore */
  }
}
