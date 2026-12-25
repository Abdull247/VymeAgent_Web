/**
 * Automatic working memory for a session.
 *
 * The agent does not have to call a tool to store anything: every user request and every tool
 * outcome is recorded here as it happens. After context compaction the record stays, so the
 * model keeps the paths, commands, outputs and decisions it already collected instead of
 * running the same tools again. The digest is injected into the model messages and a readable
 * copy is written to ~/.vyme/session-memory/<sessionId>.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ChatSession, ToolMessage } from '../shared/types.js';
import { SESSION_MEMORY_DIR } from './config.js';

interface RequestFact {
  at: number;
  text: string;
}

interface FileFact {
  at: number;
  reads: number;
  writes: number;
  lines?: number;
  note?: string;
}

interface CommandFact {
  at: number;
  command: string;
  ok: boolean;
  summary: string;
}

interface ToolFact {
  at: number;
  name: string;
  summary: string;
}

interface SessionMemory {
  sessionId: string;
  updatedAt: number;
  requests: RequestFact[];
  files: Record<string, FileFact>;
  commands: CommandFact[];
  recent: ToolFact[];
  compactions: { at: number; words: number }[];
}

const MAX_REQUESTS = 12;
const MAX_FILES = 50;
const MAX_COMMANDS = 40;
const MAX_RECENT = 30;
const MAX_BRIEF_CHARS = 6000;

const cache = new Map<string, SessionMemory>();

function memoryFile(sessionId: string): string {
  return path.join(SESSION_MEMORY_DIR, `${sessionId}.json`);
}

function worklogFile(sessionId: string): string {
  return path.join(SESSION_MEMORY_DIR, `${sessionId}.md`);
}

function emptyMemory(sessionId: string): SessionMemory {
  return {
    sessionId,
    updatedAt: Date.now(),
    requests: [],
    files: {},
    commands: [],
    recent: [],
    compactions: [],
  };
}

function load(sessionId: string): SessionMemory {
  const hit = cache.get(sessionId);
  if (hit) return hit;
  let memory = emptyMemory(sessionId);
  try {
    const file = memoryFile(sessionId);
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<SessionMemory>;
      memory = {
        ...memory,
        ...parsed,
        requests: Array.isArray(parsed.requests) ? parsed.requests : [],
        files: parsed.files && typeof parsed.files === 'object' ? parsed.files : {},
        commands: Array.isArray(parsed.commands) ? parsed.commands : [],
        recent: Array.isArray(parsed.recent) ? parsed.recent : [],
        compactions: Array.isArray(parsed.compactions) ? parsed.compactions : [],
      };
    }
  } catch {
    memory = emptyMemory(sessionId);
  }
  cache.set(sessionId, memory);
  return memory;
}

function save(memory: SessionMemory): void {
  memory.updatedAt = Date.now();
  try {
    const file = memoryFile(memory.sessionId);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(memory, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    /* working memory is best-effort; never fail a turn because of it */
  }
}

function oneLine(text: string, max: number): string {
  const flat = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Pull the human part out of a tool result: {status, data:{...}} or {status:'error', message}. */
function resultText(raw: string): string {
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.message === 'string' && parsed.status === 'error') return `error: ${parsed.message}`;
    const data = (parsed.data ?? parsed) as Record<string, unknown>;
    if (typeof data !== 'object' || data === null) return String(data);
    for (const key of ['output', 'stdout', 'content', 'diff', 'result', 'text', 'message', 'matches', 'entries', 'files']) {
      const value = (data as Record<string, unknown>)[key];
      if (typeof value === 'string' && value.trim()) return value;
      if (Array.isArray(value) && value.length) return JSON.stringify(value);
    }
    return JSON.stringify(data);
  } catch {
    return raw;
  }
}

function argPath(args: Record<string, unknown>): string {
  for (const key of ['path', 'file_path', 'file', 'target']) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function argCommand(args: Record<string, unknown>): string {
  const value = args.command ?? args.cmd;
  return typeof value === 'string' ? value.trim() : '';
}

function noteFile(memory: SessionMemory, filePath: string, kind: 'read' | 'write', msg: ToolMessage, lines?: number): void {
  if (!filePath) return;
  const key = filePath.replace(/^~\/workspace\/?/, '') || filePath;
  const fact = memory.files[key] || { at: Date.now(), reads: 0, writes: 0 };
  fact.at = Date.now();
  if (kind === 'read') fact.reads += 1;
  else fact.writes += 1;
  if (lines && lines > 0) fact.lines = lines;
  if (!msg.isError) {
    const text = resultText(msg.result);
    if (text && kind === 'write') fact.note = oneLine(text, 120);
  }
  memory.files[key] = fact;

  const entries = Object.entries(memory.files);
  if (entries.length > MAX_FILES) {
    entries.sort((a, b) => b[1].at - a[1].at);
    memory.files = Object.fromEntries(entries.slice(0, MAX_FILES));
  }
}

/** Record a user message so the task request survives compaction word for word. */
export function rememberUserRequest(sessionId: string, text: string): void {
  const clean = String(text || '').trim();
  if (!clean) return;
  const memory = load(sessionId);
  const flat = clean.replace(/\s+/g, ' ');
  if (memory.requests.some((r) => r.text === flat)) return;
  memory.requests.push({ at: Date.now(), text: flat.slice(0, 600) });
  if (memory.requests.length > MAX_REQUESTS) memory.requests = memory.requests.slice(-MAX_REQUESTS);
  save(memory);
}

/** Record one finished tool call. Called for every call, so nothing needs a save action. */
export function recordToolOutcome(sessionId: string, msg: ToolMessage): void {
  const memory = load(sessionId);
  const args = msg.args || {};
  const summary = oneLine(resultText(msg.result), 200);
  const filePath = argPath(args);
  const command = argCommand(args);

  if (msg.toolName === 'readFile') {
    let lines: number | undefined;
    try {
      const parsed = JSON.parse(msg.result) as { data?: { total_lines?: number } };
      lines = parsed.data?.total_lines;
    } catch {
      /* ignore */
    }
    noteFile(memory, filePath, 'read', msg, lines);
  } else if (msg.toolName === 'writeFile' || msg.toolName === 'editFile') {
    noteFile(memory, filePath, 'write', msg);
  } else if (msg.toolName === 'Bash' || msg.toolName === 'terminal') {
    const shown = command || String(args.action || msg.toolName);
    memory.commands.push({ at: Date.now(), command: shown.slice(0, 200), ok: !msg.isError, summary });
    if (memory.commands.length > MAX_COMMANDS) memory.commands = memory.commands.slice(-MAX_COMMANDS);
  } else {
    const what =
      msg.toolName === 'search'
        ? `search ${String(args.query ?? args.pattern ?? '')}`.trim()
        : msg.toolName === 'list'
          ? `list ${String(args.args ?? args.path ?? '')}`.trim()
          : msg.toolName === 'webfetch'
            ? `webfetch ${String(args.url ?? '')}`.trim()
            : msg.toolName;
    memory.recent.push({ at: Date.now(), name: what.slice(0, 160), summary: msg.isError ? `failed: ${summary}` : summary });
    if (memory.recent.length > MAX_RECENT) memory.recent = memory.recent.slice(-MAX_RECENT);
  }

  save(memory);
}

/** Note that a compaction ran, so the digest can say how many summaries exist. */
export function noteCompaction(sessionId: string, words: number): void {
  const memory = load(sessionId);
  memory.compactions.push({ at: Date.now(), words });
  save(memory);
}

function openTodos(session: ChatSession | undefined | null): string[] {
  const todos = session?.todos || [];
  return todos
    .filter((t) => t.status !== 'completed')
    .map((t) => `${t.status === 'in_progress' ? '[doing]' : '[open]'} ${t.content}`);
}

/** Compact markdown digest of the session, safe to put in the model messages. */
export function buildSessionBrief(
  session: ChatSession | null | undefined,
  maxChars = MAX_BRIEF_CHARS,
  opts: { omitNewestRequest?: boolean } = {},
): string {
  if (!session) return '';
  const memory = load(session.id);
  const hasData = memory.requests.length || memory.commands.length || Object.keys(memory.files).length || memory.recent.length;
  if (!hasData) return '';

  const sections: string[] = [];
  const todos = openTodos(session);
  if (todos.length) sections.push(['### Open tasks', ...todos.slice(0, 12).map((t) => `- ${t}`)].join('\n'));

  // The newest request is usually the message that is already in the model messages. Leave it out
  // there, so the model does not read the same instruction twice.
  const requests = opts.omitNewestRequest ? memory.requests.slice(0, -1) : memory.requests;
  if (requests.length) {
    const lines = requests.slice(-8).map((r) => `- ${r.text}`);
    sections.push(['### What the user asked (newest last, verbatim)', ...lines].join('\n'));
  }

  const files = Object.entries(memory.files).sort((a, b) => b[1].at - a[1].at);
  if (files.length) {
    const lines = files.slice(0, 18).map(([file, fact]) => {
      const bits: string[] = [];
      if (fact.reads) bits.push(`read ${fact.reads}×`);
      if (fact.writes) bits.push(`wrote ${fact.writes}×`);
      if (fact.lines) bits.push(`~${fact.lines} lines`);
      if (fact.note) bits.push(fact.note);
      return `- ${file} — ${bits.join(', ') || 'touched'}`;
    });
    sections.push(['### Files already read or changed (do not read them again just to find out)', ...lines].join('\n'));
  }

  if (memory.commands.length) {
    const lines = memory.commands.slice(-12).map((c) => `- \`${c.command}\` → ${c.ok ? 'ok' : 'failed'}: ${c.summary || '(no output)'}`);
    sections.push(['### Commands already run (reuse the result, do not re-run)', ...lines].join('\n'));
  }

  if (memory.recent.length) {
    const lines = memory.recent.slice(-10).map((r) => `- ${r.name}: ${r.summary}`);
    sections.push(['### Other tool results already collected', ...lines].join('\n'));
  }

  if (memory.compactions.length) {
    sections.push(`### Context note\nEarlier messages were summarized ${memory.compactions.length}×. This digest records facts, not the full text.`);
  }

  let brief = sections.join('\n\n');
  if (brief.length > maxChars) brief = `${brief.slice(0, maxChars - 60)}\n… (digest cut, keep going from current state)`;
  return brief;
}

/** Readable copy of the working memory. Written at the end of a turn and before compaction. */
export function flushWorklog(session: ChatSession | null | undefined): void {
  if (!session) return;
  const memory = load(session.id);
  try {
    const lines: string[] = [
      `# Working memory: ${session.title || 'New Chat'}`,
      '',
      `Session: ${session.id}`,
      `Workspace: ${session.workspace || 'default'}`,
      `Updated: ${new Date().toISOString()}`,
      '',
    ];
    const brief = buildSessionBrief(session, 20_000);
    if (brief) lines.push('## Digest', '', brief, '');
    if (memory.requests.length) {
      lines.push('## User requests');
      for (const r of memory.requests) lines.push(`- ${new Date(r.at).toISOString()}: ${r.text}`);
      lines.push('');
    }
    if (memory.commands.length) {
      lines.push('## Commands');
      for (const c of memory.commands) lines.push(`- ${c.ok ? 'ok' : 'failed'} \`${c.command}\` → ${c.summary}`);
      lines.push('');
    }
    const files = Object.entries(memory.files);
    if (files.length) {
      lines.push('## Files');
      for (const [file, fact] of files) lines.push(`- ${file}: read ${fact.reads}×, wrote ${fact.writes}×${fact.lines ? `, ~${fact.lines} lines` : ''}${fact.note ? ` — ${fact.note}` : ''}`);
      lines.push('');
    }
    if (memory.recent.length) {
      lines.push('## Tool results');
      for (const r of memory.recent) lines.push(`- ${r.name}: ${r.summary}`);
      lines.push('');
    }
    fs.writeFileSync(worklogFile(session.id), `${lines.join('\n').trimEnd()}\n`, 'utf8');
  } catch {
    /* ignore */
  }
}

/** Human-friendly path shown to the model in the digest header. */
export function worklogPathLabel(sessionId: string): string {
  return `~/.vyme/session-memory/${sessionId}.md`;
}

export function deleteSessionMemory(sessionId: string): void {
  cache.delete(sessionId);
  for (const file of [memoryFile(sessionId), worklogFile(sessionId)]) {
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch {
      /* ignore */
    }
  }
}
