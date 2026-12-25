import crypto from 'node:crypto';
import type { ChatSession } from '../shared/types.js';
import { findAgentDefinition, listAgentDefinitions } from './agents.js';
import { loadConfig } from './config.js';
import {
  createSubSession,
  deleteSession,
  getSession,
  getSessionDetail,
  listChildSessions,
} from './sessions.js';

export const MAX_RUNNING_SUBAGENTS = 5;

interface ChildState {
  queued: string[];
  definitionName: string | null;
}

const runningChildren = new Set<string>();
const childStates = new Map<string, ChildState>();
/** Notifications waiting to be delivered to a parent session. */
const parentNotifications = new Map<string, string[]>();
const wakingParents = new Set<string>();

function agentModule() {
  return import('./agent.js');
}

export function isChildRunning(childId: string): boolean {
  return runningChildren.has(childId);
}

export function runningSubagentCountFor(parentId: string): number {
  let count = 0;
  for (const childId of runningChildren) {
    if (getSession(childId)?.parentId === parentId) count++;
  }
  return count;
}

/** Queue notifications for a session and wake it if it is idle. */
export function notifySession(sessionId: string, text: string): void {
  const queue = parentNotifications.get(sessionId) || [];
  queue.push(text);
  parentNotifications.set(sessionId, queue);
  void drainNotifications(sessionId);
}

export function takeSessionNotifications(sessionId: string): string[] {
  const queue = parentNotifications.get(sessionId);
  if (!queue || queue.length === 0) return [];
  parentNotifications.delete(sessionId);
  return queue;
}

/** Called when a session run finishes: wake the session if notifications are waiting. */
export function wakeSessionIfNotified(sessionId: string): void {
  if ((parentNotifications.get(sessionId) || []).length > 0) void drainNotifications(sessionId);
}

async function drainNotifications(sessionId: string): Promise<void> {
  if (wakingParents.has(sessionId)) return;
  const agent = await agentModule();
  if (agent.isRunning(sessionId)) return;
  wakingParents.add(sessionId);
  try {
    while (true) {
      if (agent.isRunning(sessionId)) return;
      if (!getSession(sessionId)) {
        parentNotifications.delete(sessionId);
        return;
      }
      const notes = takeSessionNotifications(sessionId);
      if (notes.length === 0) return;
      try {
        await agent.runTurn(sessionId, notes.join('\n\n'));
      } catch {
        /* session may have been deleted or is already running */
        return;
      }
    }
  } finally {
    wakingParents.delete(sessionId);
  }
}

function lastAssistantOutput(childId: string): string {
  const detail = getSessionDetail(childId);
  if (!detail) return '(subagent session no longer exists)';
  const messages = detail.messages;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'assistant' && m.content && m.content.trim()) return m.content;
  }
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  if (lastUser && lastUser.role === 'user') return `(Subagent has not replied yet) request: ${lastUser.content.slice(0, 500)}`;
  return '(Subagent session is empty)';
}

function childState(childId: string, definitionName: string | null = null): ChildState {
  let st = childStates.get(childId);
  if (!st) {
    st = { queued: [], definitionName };
    childStates.set(childId, st);
  }
  return st;
}

async function startChildRun(childId: string, prompt: string): Promise<void> {
  const agent = await agentModule();
  runningChildren.add(childId);
  try {
    await agent.runTurn(childId, prompt);
    // Deliver queued follow-up messages to the same child before reporting finish.
    while (true) {
      const st = childStates.get(childId);
      if (!st || st.queued.length === 0) break;
      if (!getSession(childId) || agent.isRunning(childId)) break;
      const next = st.queued.shift()!;
      await agent.runTurn(childId, next);
    }
  } catch (e) {
    const child = getSession(childId);
    if (child?.parentId) {
      notifySession(
        child.parentId,
        `[Subagent notification]\n- id: ${childId}\n- title: ${child.title}\n- state: failed\n- error: ${(e as Error).message || 'Subagent run failed'}`,
      );
    }
  } finally {
    runningChildren.delete(childId);
  }
  const child = getSession(childId);
  if (!child) return;
  // A queued message may have arrived while the last turn was finishing.
  const st = childStates.get(childId);
  if (st && st.queued.length > 0 && !agent.isRunning(childId)) {
    const next = st.queued.shift()!;
    void startChildRun(childId, next);
    return;
  }
  const output = lastAssistantOutput(childId);
  notifySession(
    child.parentId || '',
    `[Subagent notification]\n- id: ${childId}\n- title: ${child.title}\n- agent: ${child.subagentType || 'subagent'}\n- state: completed\n\nFinal output:\n${output}`,
  );
}

function titleFor(description: string | undefined, prompt: string): string {
  const raw = (description || prompt || 'Subagent task').replace(/\s+/g, ' ').trim();
  return raw.length > 60 ? `${raw.slice(0, 58)}…` : raw || 'Subagent task';
}

export function createSubagent(args: {
  parentId: string;
  prompt: string;
  description?: string;
  agentName?: string;
}): { id: string; state: string; agent?: string; message: string } {
  const parent = getSession(args.parentId);
  if (!parent) throw new Error('Current session not found');
  if (runningSubagentCountFor(args.parentId) >= MAX_RUNNING_SUBAGENTS) {
    throw new Error(`Subagent limit reached (at most ${MAX_RUNNING_SUBAGENTS} running). Wait for one to finish or stop it before creating another.`);
  }
  const prompt = args.prompt.trim();
  if (!prompt) throw new Error('Invalid parameter: prompt cannot be empty');
  let definition = null as ReturnType<typeof findAgentDefinition> | null;
  const agentName = args.agentName?.trim();
  if (agentName) {
    definition = findAgentDefinition(agentName);
    if (!definition) {
      const available = listAgentDefinitions()
        .filter((d) => !d.disabled)
        .map((d) => d.name);
      throw new Error(`Subagent definition not found: ${agentName} (${available.length ? `available: ${available.join(', ')}` : 'no custom subagents defined'})`);
    }
    if (definition.disabled) throw new Error(`Subagent definition is disabled: ${agentName}`);
  }
  const config = loadConfig();
  let providerId: string | null = parent.providerId || null;
  let model: string | null = parent.model || null;
  if (definition) {
    if (definition.model) model = definition.model;
    if (definition.provider) {
      const p = config.providers.find(
        (x) => x.id === definition!.provider || x.name.toLowerCase() === definition!.provider!.toLowerCase(),
      );
      if (p) providerId = p.id;
    }
  }
  const child = createSubSession({
    parentId: args.parentId,
    title: titleFor(args.description, prompt),
    subagentType: definition?.name || 'subagent',
    providerId,
    model,
    appMode: parent.appMode,
    workspace: parent.workspace,
  });
  childState(child.id, definition?.name || null);
  void startChildRun(child.id, prompt);
  return {
    id: child.id,
    state: 'running',
    ...(definition ? { agent: definition.name } : {}),
    message: 'Subagent created and started. You will be notified when it finishes. Use task(action="read", id=...) to read output, task(action="stop", id=...) to stop it.',
  };
}

function getOwnedChild(parentId: string, childId: string): ChatSession {
  if (!childId) throw new Error('Invalid parameter: id cannot be empty');
  const child = getSession(childId);
  if (!child) throw new Error(`Sub-session not found: ${childId}`);
  if (child.parentId !== parentId) throw new Error('Can only manage subagents spawned by the current session');
  return child;
}

export function sendToSubagent(parentId: string, childId: string, message: string): { id: string; state: string; message: string } {
  const child = getOwnedChild(parentId, childId);
  const text = message.trim();
  if (!text) throw new Error('Invalid parameter: message cannot be empty');
  const st = childState(child.id);
  if (isChildRunning(child.id)) {
    st.queued.push(text);
    return { id: child.id, state: 'delivered', message: 'Message delivered to the running subagent. It receives it after the current step; a finished subagent is woken again. You can keep using send.' };
  }
  void startChildRun(child.id, text);
  return { id: child.id, state: 'delivered', message: 'Subagent woken with your message. You will be notified when it finishes. You can keep using send.' };
}

export function readSubagent(parentId: string, childId: string): { id: string; title: string; state: string; updatedAt: number; lastOutput: string } {
  const child = getOwnedChild(parentId, childId);
  return {
    id: child.id,
    title: child.title,
    state: isChildRunning(child.id) ? 'running' : 'completed',
    updatedAt: child.updatedAt,
    lastOutput: lastAssistantOutput(child.id),
  };
}

export function stopSubagent(parentId: string, childId: string): { id: string; state: string; message: string } {
  const child = getOwnedChild(parentId, childId);
  const st = childStates.get(child.id);
  if (st) st.queued = [];
  if (isChildRunning(child.id)) {
    void agentModule().then((agent) => agent.abortRun(child.id));
    return { id: child.id, state: 'stopping', message: 'Stop requested; cancelling the subagent task.' };
  }
  return { id: child.id, state: 'idle', message: 'Subagent is not running.' };
}

export function deleteSubagent(parentId: string, childId: string): { id: string; state: string; message: string } {
  const child = getOwnedChild(parentId, childId);
  if (isChildRunning(child.id)) {
    void agentModule().then((agent) => agent.abortRun(child.id));
  }
  childStates.delete(child.id);
  deleteSession(child.id);
  return { id: child.id, state: 'deleted', message: 'Subagent deleted (including all of its messages).' };
}

export function listSubagents(parentId: string): { subagents: { id: string; title: string; state: string; createdAt: number; updatedAt: number }[]; count: number; runningCount: number; maxRunning: number } {
  const subs = listChildSessions(parentId).map((s) => ({
    id: s.id,
    title: s.title,
    state: isChildRunning(s.id) ? 'running' : 'completed',
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  }));
  return {
    subagents: subs,
    count: subs.length,
    runningCount: subs.filter((s) => s.state === 'running').length,
    maxRunning: MAX_RUNNING_SUBAGENTS,
  };
}

/** Message from a subagent to its parent session. */
export function messageParentFromChild(childId: string, message: string): void {
  const child = getSession(childId);
  if (!child?.parentId) throw new Error('Only subagents can message a parent session');
  const text = message.trim();
  if (!text) throw new Error('message cannot be empty');
  notifySession(child.parentId, `[Message from subagent]\n- id: ${child.id}\n- title: ${child.title}\n\n${text}`);
}

export function newSubagentId(): string {
  return crypto.randomUUID();
}
