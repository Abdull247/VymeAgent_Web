import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { structuredPatch } from 'diff';
import type {
  AgentMode,
  AppMode,
  Attachment,
  DiffHunk,
  PermissionRequest,
  ProviderConfig,
  TodoItem,
  UserQuestion,
  VymeConfig,
} from '../shared/types.js';
import {
  ASSETS_DIR,
  MEMORY_DIR,
  TOOL_OUTPUT_DIR,
  VYME_DIR,
  appPathLabel,
  effectiveKeys,
  getWorkspace,
  joinUrl,
  loadConfig,
  resolveProvider,
  resolveRef,
  resolveToolPath,
} from './config.js';
import { loadSkillInstructions, listSkills } from './skills.js';
import {
  createSubagent,
  deleteSubagent,
  listSubagents,
  messageParentFromChild,
  readSubagent,
  sendToSubagent,
  stopSubagent,
} from './subagents.js';
import { getMcpState, removeMcpServer, reloadMcp, saveMcpServer, setMcpToolRegistrar } from './mcp.js';
import { getSession } from './sessions.js';
import {
  callWhatsAppTool,
  callGmailTool,
  callYouTubeTool,
  loadWhatsAppToolSpecs,
  loadGmailToolSpecs,
  loadYouTubeToolSpecs,
  READ_ONLY_WHATSAPP_TOOLS,
  READ_ONLY_GMAIL_TOOLS,
  READ_ONLY_YOUTUBE_TOOLS,
  whatsappToolName,
  gmailToolName,
  youtubeToolName,
} from './connectors.js';
import { streamLlm, type LlmMessage } from './providers/index.js';
import { AGENT_TABS, closeTerminalSession, createTerminalSession, nextAgentTabId } from './terminal.js';

export interface ToolResultOut {
  result: string; // transport JSON string
  isError?: boolean;
  attachments?: Attachment[];
}

export interface ToolContext {
  sessionId: string;
  turnId: string;
  mode: AgentMode;
  appMode: AppMode;
  signal?: AbortSignal;
  emitProgress: (toolCallId: string, chunk: string) => void;
  askUser: (questions: UserQuestion[]) => Promise<Record<string, string>>;
  requestPlanExit: (reason: string) => Promise<boolean>;
  updateTodos: (todos: TodoItem[]) => void;
  onAttachments: (attachments: Attachment[]) => void;
  setMode: (mode: AgentMode, before?: AgentMode | null) => void;
  config: VymeConfig;
}

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  permission: 'auto' | 'ask';
  readOnlySafe?: boolean; // allowed in PLAN/ASK
  buildPermission?: (args: Record<string, unknown>) => Omit<PermissionRequest, 'requestId' | 'sessionId' | 'sessionTitle' | 'toolCallId' | 'toolName'>;
  execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResultOut>;
}

export function ok(data: unknown): ToolResultOut {
  return { result: JSON.stringify({ status: 'success', data }) };
}

export function partial(data: unknown, message: string): ToolResultOut {
  return { result: JSON.stringify({ status: 'partial', data, message }) };
}

export function err(message: string, code = 'UNKNOWN'): ToolResultOut {
  return { result: JSON.stringify({ status: 'error', message, code }), isError: true };
}

function str(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v;
  if (v == null) return fallback;
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

function shellSplit(input: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let escaped = false;
  for (const ch of input) {
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

/** Split `... | head -n 10` from tool args. */
function splitHeadPipe(args: string): { body: string; headLimit: number | null } {
  const idx = args.indexOf('|');
  if (idx < 0) return { body: args, headLimit: null };
  const left = args.slice(0, idx).trim();
  const right = args.slice(idx + 1).trim();
  const m = /^head(?:\s+-n\s*(\d+))?/.exec(right);
  if (!m) return { body: args, headLimit: null };
  return { body: left, headLimit: m[1] ? Number(m[1]) : 10 };
}

function trimOutput(output: string, headLimit: number | null): string {
  let out = output;
  if (headLimit != null) {
    out = out.split('\n').slice(0, headLimit).join('\n');
  }
  const MAX = 24000;
  if (out.length > MAX) out = `${out.slice(0, MAX)}\n… (output truncated, ${out.length} chars total)`;
  return out;
}

function formatArgsPreview(args: Record<string, unknown>, maxLen = 1200): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(args)) {
    let text: string;
    if (typeof v === 'string') text = v;
    else text = JSON.stringify(v, null, 2);
    if (text.length > maxLen) text = `${text.slice(0, maxLen)}… (${text.length} chars)`;
    lines.push(`${k}: ${text}`);
  }
  return lines.join('\n');
}

function lineCount(s: string): number {
  if (!s) return 0;
  return s.split('\n').length;
}

function makeHunks(oldContent: string, newContent: string, created: boolean): { hunks: DiffHunk[]; added: number; removed: number } {
  if (created) {
    const lines = newContent.split('\n');
    return {
      hunks: [{ start_line: 1, added: lines.length, removed: 0, diff: lines.map((l) => `+${l}`).join('\n') }],
      added: lines.length,
      removed: 0,
    };
  }
  let added = 0;
  let removed = 0;
  const hunks: DiffHunk[] = [];
  try {
    const patch = structuredPatch('a', 'b', oldContent, newContent, '', '', { context: 3 });
    for (const h of patch.hunks) {
      let hAdded = 0;
      let hRemoved = 0;
      for (const line of h.lines) {
        if (line.startsWith('+')) hAdded++;
        else if (line.startsWith('-')) hRemoved++;
      }
      added += hAdded;
      removed += hRemoved;
      hunks.push({ start_line: Math.max(1, h.oldStart), added: hAdded, removed: hRemoved, diff: h.lines.join('\n') });
    }
  } catch {
    const newLines = newContent.split('\n');
    hunks.push({ start_line: 1, added: newLines.length, removed: 0, diff: newLines.map((l) => `+${l}`).join('\n') });
    added = newLines.length;
  }
  if (hunks.length === 0) {
    // No textual change; still return a valid hunk so the UI can show the file path.
    hunks.push({ start_line: 1, added: 0, removed: 0, diff: '' });
  }
  return { hunks, added, removed };
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.js': 'text/javascript',
  '.jsx': 'text/javascript',
  '.html': 'text/html',
  '.css': 'text/css',
  '.zip': 'application/zip',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
};

function mimeFor(file: string): string {
  return MIME_BY_EXT[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function isTextMime(mime: string): boolean {
  return mime.startsWith('text/') || mime === 'application/json' || mime === 'image/svg+xml';
}

// ---------------- file tools ----------------

const readFileTool: ToolDef = {
  name: 'readFile',
  description: 'Reads a workspace file. Reads are bounded by line and byte limits; continue from start_line when the output is truncated.',
  permission: 'auto',
  readOnlySafe: true,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path (workspace-relative or ~/workspace/...)' },
      start_line: { type: 'integer', description: 'Start line (1-based, continue after a truncated read)' },
      end_line: { type: 'integer', description: 'End line (inclusive)' },
    },
    required: ['path'],
  },
  async execute(args) {
    try {
      const abs = resolveToolPath(str(args.path));
      if (!fs.existsSync(abs)) return err(`File not found: ${str(args.path)}`, 'FILE_NOT_FOUND');
      const stat = fs.statSync(abs);
      if (stat.isDirectory()) return err(`Path is a directory, not a file: ${str(args.path)}. Use the list tool to list a directory.`, 'IS_DIRECTORY');
      const MAX_LINES = 2000;
      const MAX_BYTES = 256 * 1024;
      const startLine = Math.max(1, Number(args.start_line) || 1);
      const requestedEnd = args.end_line != null ? Number(args.end_line) : undefined;
      const endCap = Math.min(requestedEnd ?? Number.MAX_SAFE_INTEGER, startLine + MAX_LINES - 1);
      const raw = fs.readFileSync(abs, 'utf8');
      const lines = raw.split('\n');
      const totalLines = lines.length;
      const outLines: string[] = [];
      let bytes = 0;
      let truncatedByBytes = false;
      let lastLine = startLine - 1;
      for (let i = startLine; i <= Math.min(endCap, totalLines); i++) {
        const line = lines[i - 1];
        const lineBytes = Buffer.byteLength(line, 'utf8') + 1;
        if (bytes + lineBytes > MAX_BYTES && outLines.length > 0) {
          truncatedByBytes = true;
          break;
        }
        outLines.push(line);
        bytes += lineBytes;
        lastLine = i;
      }
      const wantedEnd = requestedEnd != null ? Math.min(requestedEnd, totalLines) : totalLines;
      const truncated = outLines.length > 0 && lastLine < wantedEnd;
      const note = truncated
        ? truncatedByBytes
          ? `Content exceeded the ${MAX_BYTES / 1024}KB limit and was truncated. Continue with start_line=${lastLine + 1}.`
          : `Content exceeded the ${MAX_LINES}-line limit and was truncated. Continue with start_line=${lastLine + 1}.`
        : undefined;
      return ok({
        path: appPathLabel(abs),
        content: outLines.join('\n'),
        total_lines: totalLines,
        start_line: startLine,
        end_line: lastLine,
        read_lines: outLines.length,
        truncated,
        ...(note ? { note } : {}),
      });
    } catch (e) {
      return err((e as Error).message || 'Failed to read file', 'READ_ERROR');
    }
  },
};

const writeFileTool: ToolDef = {
  name: 'writeFile',
  description: 'Creates or fully rewrites a file, creating missing parent directories automatically.',
  permission: 'ask',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Target file path' },
      content: { type: 'string', description: 'Full file content' },
      overwrite: { type: 'boolean', description: 'Overwrite if the file already exists (default true)' },
    },
    required: ['path', 'content'],
  },
  buildPermission(args) {
    const p = str(args.path);
    const content = str(args.content);
    let exists = false;
    try {
      exists = fs.existsSync(resolveToolPath(p));
    } catch {
      /* ignore */
    }
    return {
      title: 'Confirm write file',
      summary: `AI requests writing ${p}`,
      details: `Characters: ${content.length}\nLines: ${lineCount(content)}\nOverwrite: ${exists ? 'yes' : 'no'}`,
      argsPreview: formatArgsPreview(args),
      patterns: [`writeFile`],
      rememberable: true,
    };
  },
  async execute(args) {
    try {
      const rawPath = str(args.path);
      const content = str(args.content);
      const abs = resolveToolPath(rawPath);
      const existed = fs.existsSync(abs);
      if (existed && fs.statSync(abs).isDirectory()) return err(`Path is a directory: ${rawPath}`, 'IS_DIRECTORY');
      if (existed && args.overwrite === false) {
        return err(`File already exists: ${rawPath} (overwrite=false)`, 'FILE_EXISTS');
      }
      const oldContent = existed ? fs.readFileSync(abs, 'utf8') : '';
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, 'utf8');
      const { hunks, added, removed } = makeHunks(oldContent, content, !existed);
      return ok({
        path: appPathLabel(abs),
        created: !existed,
        bytes_written: Buffer.byteLength(content, 'utf8'),
        lines_written: lineCount(content),
        added_lines: added,
        removed_lines: removed,
        hunks,
      });
    } catch (e) {
      return err((e as Error).message || 'Failed to write file', 'WRITE_ERROR');
    }
  },
};

const editFileTool: ToolDef = {
  name: 'editFile',
  description: 'Edits an existing file by exact string match. Multiple edits can be applied in one atomic batch (any failure rolls all back). Preferred for local edits; use writeFile to rewrite a whole file.',
  permission: 'ask',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Target file path' },
      edits: {
        type: 'array',
        description: 'Edit list; each item has old_string / new_string (and optional replace_all)',
        items: {
          type: 'object',
          properties: {
            old_string: { type: 'string', description: 'Exact text to replace, including indentation and newlines' },
            new_string: { type: 'string', description: 'Replacement text; empty string deletes the matched span' },
            replace_all: { type: 'boolean', description: 'Replace every occurrence. Default false (unique match required)' },
          },
          required: ['old_string', 'new_string'],
        },
      },
      replace_all: { type: 'boolean', description: 'Replace every occurrence when old_string matches multiple times' },
    },
    required: ['path', 'edits'],
  },
  buildPermission(args) {
    const p = str(args.path);
    const rawEdits = Array.isArray(args.edits) ? args.edits : [args.edits];
    return {
      title: 'Confirm edit file',
      summary: `AI requests editing ${p}`,
      details: `Edits: ${rawEdits.length}\nEach edit must match fully; if any fails, nothing is written.`,
      argsPreview: formatArgsPreview(args),
      patterns: [`editFile`],
      rememberable: true,
    };
  },
  async execute(args) {
    try {
      const rawPath = str(args.path);
      const abs = resolveToolPath(rawPath);
      if (!fs.existsSync(abs)) return err(`File not found: ${rawPath}`, 'FILE_NOT_FOUND');
      const oldContent = fs.readFileSync(abs, 'utf8');
      let content = oldContent;
      const rawEdits: unknown[] = Array.isArray(args.edits) ? args.edits : args.edits ? [args.edits] : [];
      if (rawEdits.length === 0) return err('Missing required parameter: edits', 'MISSING_EDITS');
      for (let i = 0; i < rawEdits.length; i++) {
        const item = rawEdits[i] as Record<string, unknown>;
        if (!item || typeof item !== 'object') return err(`Edit ${i + 1}: invalid edit object`, 'INVALID_EDIT');
        const oldStr = str(item.old_string);
        const newStr = str(item.new_string);
        const replaceAll = item.replace_all === true || args.replace_all === true;
        if (!oldStr) return err(`Edit ${i + 1}: old_string cannot be empty; use writeFile to create a file`, 'EMPTY_OLD_STRING');
        if (oldStr === newStr) return err(`Edit ${i + 1}: old_string and new_string are identical; nothing to change`, 'NO_OP');
        const first = content.indexOf(oldStr);
        if (first < 0) return err(`Edit ${i + 1}: old_string was not found in ${rawPath}. Read the file again and copy the exact text.`, 'NO_MATCH');
        const last = content.lastIndexOf(oldStr);
        if (first !== last && !replaceAll) {
          const count = content.split(oldStr).length - 1;
          return err(`Edit ${i + 1}: old_string matches ${count} times in ${rawPath}. Add more context to make it unique or set replace_all=true.`, 'MULTIPLE_MATCHES');
        }
        content = replaceAll ? content.split(oldStr).join(newStr) : content.slice(0, first) + newStr + content.slice(first + oldStr.length);
      }
      fs.writeFileSync(abs, content, 'utf8');
      const { hunks, added, removed } = makeHunks(oldContent, content, false);
      return ok({
        path: appPathLabel(abs),
        created: false,
        bytes_written: Buffer.byteLength(content, 'utf8'),
        lines_written: lineCount(content),
        edits_applied: rawEdits.length,
        added_lines: added,
        removed_lines: removed,
        hunks,
      });
    } catch (e) {
      return err((e as Error).message || 'Failed to edit file', 'EDIT_ERROR');
    }
  },
};

const listTool: ToolDef = {
  name: 'list',
  description: 'Lists directory contents in ls style with common ls options; supports appending `| head` to truncate output.',
  permission: 'auto',
  readOnlySafe: true,
  parameters: {
    type: 'object',
    properties: {
      args: { type: 'string', description: 'ls arguments and path, e.g. "-la ~/workspace/app" or "src"' },
    },
    required: ['args'],
  },
  async execute(args) {
    try {
      const { body, headLimit } = splitHeadPipe(str(args.args, '.'));
      const tokens = shellSplit(body);
      let showLong = false;
      let showHidden = false;
      const paths: string[] = [];
      for (const t of tokens) {
        if (t.startsWith('-') && t.length > 1 && !paths.length) {
          if (t.includes('l')) showLong = true;
          if (t.includes('a')) showHidden = true;
        } else {
          paths.push(t);
        }
      }
      if (paths.length === 0) paths.push('.');
      const out: string[] = [];
      for (const p of paths) {
        const abs = resolveToolPath(p);
        if (!fs.existsSync(abs)) {
          out.push(`ls: cannot access '${p}': No such file or directory`);
          continue;
        }
        const stat = fs.statSync(abs);
        if (paths.length > 1) out.push(`${p}:`);
        if (!stat.isDirectory()) {
          out.push(showLong ? formatLsLong(abs, stat, path.basename(abs)) : path.basename(abs));
          continue;
        }
        let entries = fs.readdirSync(abs, { withFileTypes: true }).map((e) => e.name);
        if (!showHidden) entries = entries.filter((n) => !n.startsWith('.'));
        entries.sort((a, b) => a.localeCompare(b));
        if (entries.length === 0) {
          out.push('');
          continue;
        }
        if (showLong) {
          out.push(`total ${entries.length}`);
          for (const name of entries) {
            const full = path.join(abs, name);
            try {
              out.push(formatLsLong(full, fs.statSync(full), name));
            } catch {
              out.push(name);
            }
          }
        } else {
          out.push(entries.join('  '));
        }
      }
      return ok({ output: trimOutput(out.join('\n'), headLimit) });
    } catch (e) {
      return err((e as Error).message || 'Failed to list directory', 'LIST_ERROR');
    }
  },
};

function formatLsLong(full: string, stat: fs.Stats, name: string): string {
  const type = stat.isDirectory() ? 'd' : '-';
  const perm = [
    stat.mode & 0o400 ? 'r' : '-',
    stat.mode & 0o200 ? 'w' : '-',
    stat.mode & 0o100 ? 'x' : '-',
    stat.mode & 0o040 ? 'r' : '-',
    stat.mode & 0o020 ? 'w' : '-',
    stat.mode & 0o010 ? 'x' : '-',
    stat.mode & 0o004 ? 'r' : '-',
    stat.mode & 0o002 ? 'w' : '-',
    stat.mode & 0o001 ? 'x' : '-',
  ].join('');
  const size = stat.isDirectory() ? 4096 : stat.size;
  const sizeStr = size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)}M` : size >= 1024 ? `${(size / 1024).toFixed(1)}K` : String(size);
  const date = stat.mtime.toLocaleDateString('en-US', { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  const suffix = stat.isDirectory() ? '/' : '';
  return `${type}${perm}  ${sizeStr.padStart(6)} ${date} ${name}${suffix}`;
}

function jsSearch(pattern: string, paths: string[], options: { ignoreCase: boolean; lineNumbers: boolean; filesOnly: boolean; glob?: string }): string[] {
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, options.ignoreCase ? 'i' : '');
  } catch {
    regex = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), options.ignoreCase ? 'i' : '');
  }
  const skipDirs = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.reference', 'coverage', '.venv', '__pycache__']);
  const results: string[] = [];
  const globRe = options.glob ? new RegExp('^' + options.glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$') : null;
  const maxMatches = 200;
  const walk = (dir: string) => {
    if (results.length >= maxMatches) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= maxMatches) return;
      if (entry.name.startsWith('.') && entry.name !== '.env' && entry.name !== '.gitignore') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        walk(full);
      } else if (entry.isFile()) {
        if (globRe && !globRe.test(entry.name) && !globRe.test(path.relative(getWorkspace(), full))) continue;
        let stat: fs.Stats;
        try {
          stat = fs.statSync(full);
        } catch {
          continue;
        }
        if (stat.size > 2 * 1024 * 1024) continue;
        let text: string;
        try {
          const buf = fs.readFileSync(full);
          if (buf.includes(0)) continue;
          text = buf.toString('utf8');
        } catch {
          continue;
        }
        const rel = path.relative(getWorkspace(), full).split(path.sep).join('/');
        let matchedFile = false;
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (regex.test(lines[i])) {
            matchedFile = true;
            if (options.filesOnly) break;
            results.push(options.lineNumbers ? `${rel}:${i + 1}:${lines[i]}` : `${rel}:${lines[i]}`);
            if (results.length >= maxMatches) break;
          }
        }
        if (matchedFile && options.filesOnly) results.push(rel);
      }
    }
  };
  for (const p of paths) {
    const abs = resolveToolPath(p);
    if (!fs.existsSync(abs)) {
      results.push(`rg: ${p}: No such file or directory`);
      continue;
    }
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) walk(abs);
    else {
      try {
        const text = fs.readFileSync(abs, 'utf8');
        const rel = path.relative(getWorkspace(), abs).split(path.sep).join('/');
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (regex.test(lines[i])) {
            results.push(options.lineNumbers ? `${rel}:${i + 1}:${lines[i]}` : `${rel}:${lines[i]}`);
            if (results.length >= maxMatches) break;
          }
        }
      } catch {
        /* ignore */
      }
    }
  }
  return results;
}

const searchTool: ToolDef = {
  name: 'search',
  description: 'Full-text search powered by ripgrep (rg) with regex support, path filtering, and `| head` output truncation.',
  permission: 'auto',
  readOnlySafe: true,
  parameters: {
    type: 'object',
    properties: {
      args: { type: 'string', description: 'rg arguments and pattern, e.g. "-n \\"fun main\\" ~/workspace/app"' },
    },
    required: ['args'],
  },
  async execute(args) {
    try {
      const { body, headLimit } = splitHeadPipe(str(args.args));
      const tokens = shellSplit(body);
      let ignoreCase = false;
      let lineNumbers = false;
      let filesOnly = false;
      let glob: string | undefined;
      let pattern = '';
      const paths: string[] = [];
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t === '--') continue;
        if (t === '-n' || t === '--line-number') {
          lineNumbers = true;
        } else if (t === '-i' || t === '--ignore-case') {
          ignoreCase = true;
        } else if (t === '-l' || t === '--files-with-matches') {
          filesOnly = true;
        } else if (t === '-g' || t === '--glob') {
          glob = tokens[++i];
        } else if (t.startsWith('--glob=')) {
          glob = t.slice(7);
        } else if (t.startsWith('-') && t.length > 1) {
          // ignore unsupported flags
        } else if (!pattern) {
          pattern = t;
        } else {
          paths.push(t);
        }
      }
      if (!pattern) return err('search: missing pattern. Usage: search args="-n \\"pattern\\" path"', 'MISSING_PATTERN');
      if (paths.length === 0) paths.push('.');

      const rgArgs: string[] = [];
      if (ignoreCase) rgArgs.push('-i');
      if (lineNumbers) rgArgs.push('-n');
      if (filesOnly) rgArgs.push('-l');
      if (glob) rgArgs.push('-g', glob);
      rgArgs.push('--no-messages', '-e', pattern, ...paths.map((p) => {
        try {
          return resolveToolPath(p);
        } catch {
          return p;
        }
      }));

      let output = '';
      let usedRg = false;
      try {
        const res = spawnSync('rg', rgArgs, { cwd: getWorkspace(), encoding: 'utf8', timeout: 20000, maxBuffer: 8 * 1024 * 1024 });
        if (res.error && (res.error as NodeJS.ErrnoException).code === 'ENOENT') {
          usedRg = false;
        } else {
          usedRg = true;
          output = (res.stdout || '').toString();
          if (!output && res.status === 2) output = (res.stderr || '').toString();
        }
      } catch {
        usedRg = false;
      }
      if (!usedRg) {
        const lines = jsSearch(pattern, paths, { ignoreCase, lineNumbers, filesOnly, glob });
        output = lines.join('\n');
      }
      return ok({ output: trimOutput(output, headLimit) });
    } catch (e) {
      return err((e as Error).message || 'Search failed', 'SEARCH_ERROR');
    }
  },
};

const sendFileTool: ToolDef = {
  name: 'sendFile',
  description: 'Sends workspace files to the user as chat attachments. Supports text, images and common binary types, with optional renaming.',
  permission: 'auto',
  readOnlySafe: true,
  parameters: {
    type: 'object',
    properties: {
      paths: { type: 'array', description: 'List of file paths to send', items: { type: 'string' } },
      names: { type: 'array', description: 'Display names matching paths one-to-one', items: { type: 'string' } },
    },
    required: ['paths'],
  },
  async execute(args, ctx) {
    try {
      const rawPaths = Array.isArray(args.paths) ? args.paths.map(String) : [String(args.paths || '')];
      const names = Array.isArray(args.names) ? args.names.map(String) : [];
      if (rawPaths.length === 0 || !rawPaths[0]) return err('paths is required', 'MISSING_PATHS');
      const attachments: Attachment[] = [];
      const files: Record<string, unknown>[] = [];
      for (let i = 0; i < rawPaths.length; i++) {
        const abs = resolveToolPath(rawPaths[i]);
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
          return err(`File not found: ${rawPaths[i]}`, 'FILE_NOT_FOUND');
        }
        const stat = fs.statSync(abs);
        if (stat.size > 25 * 1024 * 1024) return err(`File is too large (>25MB): ${rawPaths[i]}`, 'FILE_TOO_LARGE');
        const name = names[i] || path.basename(abs);
        const mime = mimeFor(abs);
        const isImage = mime.startsWith('image/');
        let dataUrl: string | undefined;
        if (isImage && stat.size <= 8 * 1024 * 1024) {
          dataUrl = `data:${mime};base64,${fs.readFileSync(abs).toString('base64')}`;
        }
        attachments.push({
          id: crypto.randomUUID(),
          name,
          path: appPathLabel(abs),
          mimeType: mime,
          sizeBytes: stat.size,
          isImage,
          dataUrl,
        });
        files.push({
          path: appPathLabel(abs),
          name,
          mime_type: mime,
          size_bytes: stat.size,
          is_image: isImage,
        });
      }
      ctx.onAttachments(attachments);
      return ok({ files, files_attached: true });
    } catch (e) {
      return err((e as Error).message || 'Failed to send file', 'SEND_FILE_ERROR');
    }
  },
};

// ---------------- shell / terminal ----------------

function isCatastrophic(command: string): boolean {
  const patterns: RegExp[] = [
    /\brm\s+(-[a-zA-Z]*\s+)*-[a-zA-Z]*[rR][a-zA-Z]*f[a-zA-Z]*\s+(\/(\s|$|\*)|~\/?(\s|$)|\.{1,2}\/\s*$)/,
    /\brm\s+-[a-zA-Z]*f[a-zA-Z]*[rR][a-zA-Z]*\s+(\/(\s|$|\*)|~\/?(\s|$))/,
    /\bmkfs(\.\w+)?\b/,
    /\bdd\s+.*\bof=\/dev\/(sd|nvme|hd|vd|disk)/,
    /:\(\)\s*\{\s*:\|:&\s*\};:/,
    /\b(shutdown|reboot|poweroff|halt)\b/,
    /\bchmod\s+-R\s+777\s+\//,
    /\b>\s*\/dev\/(sd|nvme|hd|vd|disk)/,
  ];
  return patterns.some((re) => re.test(command));
}

function commandPatterns(command: string): string[] {
  const trimmed = command.trim();
  if (!trimmed) return [];
  if (/[|;&><`$()\n]/.test(trimmed)) return [];
  const tokens = trimmed.split(/\s+/);
  const program = tokens[0];
  const distributors = new Set(['git', 'npm', 'pnpm', 'yarn', 'docker', 'cargo', 'go', 'pip', 'pip3', 'kubectl', 'gh', 'npm.cmd', 'npx']);
  if (distributors.has(program) && tokens[1] && !tokens[1].startsWith('-')) {
    return [`Bash(${program} ${tokens[1]})`];
  }
  return [`Bash(${program})`];
}

const bashTool: ToolDef = {
  name: 'Bash',
  description:
    'Runs a one-shot shell command and returns output synchronously. Each call starts in the workspace root unless cwd is given: shell state (cd, variables) does not persist between calls. Use the terminal tool instead for long-running tasks.',
  permission: 'ask',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'Shell command to run' },
      cwd: { type: 'string', description: 'Working directory for this call: an absolute path or a workspace-relative path. Defaults to the workspace root.' },
      timeout: { type: 'integer', description: 'Timeout in seconds (default 120, max 600)' },
      elevate: { type: 'boolean', description: 'Set true to request one-time user authorization when a built-in safety rule blocks the command' },
    },
    required: ['command'],
  },
  buildPermission(args) {
    const command = str(args.command);
    return {
      title: 'Confirm run command',
      summary: `AI requests running a shell command`,
      details: command,
      argsPreview: formatArgsPreview(args),
      patterns: commandPatterns(command),
      rememberable: commandPatterns(command).length > 0,
      rememberDisabledReason: commandPatterns(command).length === 0 ? 'Contains command substitution, pipes, or redirects, cannot be remembered; single-use only' : undefined,
    };
  },
  async execute(args, ctx) {
    return runBashCommand(str(args.command), args, ctx);
  },
};

export async function runBashCommand(
  command: string,
  args: { timeout?: unknown; elevate?: unknown; cwd?: unknown },
  ctx: Pick<ToolContext, 'emitProgress' | 'signal'> & { toolCallId?: string },
  streamToolCallId?: string,
): Promise<ToolResultOut> {
  if (!command.trim()) return err('command is required', 'MISSING_COMMAND');
  let cwd = getWorkspace();
  if (typeof args.cwd === 'string' && args.cwd.trim()) {
    try {
      cwd = resolveToolPath(args.cwd);
    } catch (e) {
      return err(`Bad cwd: ${(e as Error).message}`, 'BAD_CWD');
    }
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return err(`cwd is not a directory: ${args.cwd}`, 'BAD_CWD');
  }
  if (isCatastrophic(command) && args.elevate !== true) {
    return err(
      'This command looks destructive and was blocked by a built-in safety rule. If you truly need it, retry with elevate=true to ask the user for a one-time grant.',
      'HIGH_RISK_COMMAND',
    );
  }
  const timeoutSec = Math.min(600, Math.max(1, Number(args.timeout) || 120));
  const callId = streamToolCallId || ctx.toolCallId || '';
  return new Promise((resolve) => {
    let output = '';
    let truncated = false;
    const MAX_OUTPUT = 60_000;
    let lastEmit = 0;
    let settled = false;
    const proc = spawn('bash', ['-lc', command], {
      cwd,
      env: { ...process.env, TERM: 'dumb', PAGER: 'cat', GIT_PAGER: 'cat' },
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const killTree = () => {
      try {
        if (proc.pid && process.platform !== 'win32') process.kill(-proc.pid, 'SIGKILL');
        else proc.kill('SIGKILL');
      } catch {
        try {
          proc.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }
    };
    const onAbort = () => {
      killTree();
      finish(null, 'Aborted by user');
    };
    if (ctx.signal) {
      if (ctx.signal.aborted) onAbort();
      else ctx.signal.addEventListener('abort', onAbort, { once: true });
    }
    const onData = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      output += text;
      if (output.length > 400_000) {
        output = output.slice(output.length - 400_000);
        truncated = true;
      }
      const now = Date.now();
      if (callId && now - lastEmit > 200) {
        lastEmit = now;
        ctx.emitProgress(callId, text.slice(-4000));
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    const timer = setTimeout(() => {
      output += `\n[command timed out after ${timeoutSec}s]`;
      killTree();
      finish(null, `Command timed out after ${timeoutSec}s`);
    }, timeoutSec * 1000);

    function finish(code: number | null, extraError?: string) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ctx.signal?.removeEventListener('abort', onAbort);
      const tooLong = output.length > MAX_OUTPUT;
      let outText = tooLong ? output.slice(0, MAX_OUTPUT) : output;
      let outputPath: string | undefined;
      if (tooLong) {
        try {
          const file = path.join(TOOL_OUTPUT_DIR, `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.log`);
          fs.writeFileSync(file, output, 'utf8');
          outputPath = appPathLabel(file);
        } catch {
          /* ignore */
        }
      }
      const resultData: Record<string, unknown> = {
        output: outText,
        exit_code: code,
      };
      if (extraError) resultData.error = extraError;
      if (tooLong || outputPath) {
        resultData.output_truncated = true;
        if (outputPath) {
          resultData.output_path = outputPath;
          resultData.note = `Output was truncated. Full output saved to ${outputPath}; read it in segments with readFile(path="${outputPath}", start_line=...).`;
        }
      }
      if (extraError && code !== 0) {
        resolve({ result: JSON.stringify({ status: 'error', message: extraError, code: 'COMMAND_FAILED', data: resultData }), isError: true });
      } else {
        resolve(ok(resultData));
      }
    }
    proc.on('error', (e) => {
      output += `\n${e.message}`;
      finish(127, `Failed to run command: ${e.message}`);
    });
    proc.on('close', (code) => {
      finish(code ?? 0);
    });
  });
}

const terminalTool: ToolDef = {
  name: 'terminal',
  description: 'Manages persistent background terminal sessions: start a command, send input/keys, read output, close tabs.',
  permission: 'ask',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', description: 'start / send / read / close', enum: ['start', 'send', 'read', 'close'] },
      command: { type: 'string', description: 'Command for action=start (optional; starts an interactive shell when omitted)' },
      cwd: { type: 'string', description: 'For action=start: working directory of the shell (absolute or workspace-relative). Defaults to the workspace root.' },
      tab_id: { type: 'string', description: 'Target terminal tab id (send/read/close)' },
      input: { type: 'string', description: 'Text input for action=send' },
      key: { type: 'string', description: 'Key to send, e.g. ctrl+c, enter, tab' },
      notify: { type: 'boolean', description: 'For start: wait briefly for output' },
    },
    required: ['action'],
  },
  buildPermission(args) {
    const action = str(args.action);
    const detail =
      action === 'start'
        ? str(args.command) || '(interactive shell)'
        : `${action} ${str(args.tab_id)} ${str(args.input)}${args.key ? ` key=${str(args.key)}` : ''}`.trim();
    return {
      title: action === 'start' ? 'Confirm background terminal' : `Confirm terminal ${action}`,
      summary: 'AI requests using a background terminal',
      details: detail,
      argsPreview: formatArgsPreview(args),
      patterns: action === 'start' && args.command ? commandPatterns(str(args.command)) : [],
      rememberable: action !== 'start' || Boolean(args.command && commandPatterns(str(args.command)).length > 0),
    };
  },
  async execute(args, ctx) {
    try {
      const action = str(args.action, 'start').toLowerCase();
      const keyMap: Record<string, string> = {
        'ctrl+c': '\x03',
        ctrlc: '\x03',
        'ctrl+d': '\x04',
        'ctrl+z': '\x1a',
        'ctrl+l': '\x0c',
        enter: '\r',
        return: '\r',
        tab: '\t',
        esc: '\x1b',
        up: '\x1b[A',
        down: '\x1b[B',
        left: '\x1b[D',
        right: '\x1b[C',
      };
      if (action === 'start') {
        const tabId = nextAgentTabId();
        const startCwd = typeof args.cwd === 'string' && args.cwd.trim() ? resolveToolPath(args.cwd) : getWorkspace();
        const session = await createTerminalSession(`agent-${tabId}`, 120, 30, { cwd: startCwd });
        AGENT_TABS.set(tabId, { session, lastRead: 0 });
        const command = str(args.command);
        if (command) {
          session.write(`${command}\r`);
        }
        await new Promise((r) => setTimeout(r, command ? 900 : 700));
        const tab = AGENT_TABS.get(tabId) ?? { session, lastRead: 0 };
        const output = session.buffer.slice(tab.lastRead);
        tab.lastRead = session.buffer.length;
        return ok({
          tab_id: tabId,
          output: output.slice(-8000),
          running: !session.exited,
          hint: `Use terminal(action="send", tab_id="${tabId}", ...) to interact and action="read" to read new output.`,
        });
      }
      const tabId = str(args.tab_id) || Array.from(AGENT_TABS.keys()).pop() || '';
      const tab = AGENT_TABS.get(tabId);
      if (!tab) return err(`Unknown terminal tab: ${tabId}. Start one with action=start.`, 'TAB_NOT_FOUND');
      if (action === 'send') {
        let text = str(args.input);
        if (args.key) {
          const mapped = keyMap[str(args.key).toLowerCase()] ?? str(args.key);
          text += mapped;
        }
        if (text && !text.endsWith('\r') && !text.endsWith('\n') && !args.key) text += '\r';
        tab.session.write(text);
        await new Promise((r) => setTimeout(r, 500));
        const output = tab.session.buffer.slice(tab.lastRead);
        tab.lastRead = tab.session.buffer.length;
        return ok({ tab_id: tabId, output: output.slice(-8000), running: !tab.session.exited });
      }
      if (action === 'read' || action === 'output') {
        const output = tab.session.buffer.slice(tab.lastRead);
        tab.lastRead = tab.session.buffer.length;
        return ok({ tab_id: tabId, output: output.slice(-12000), running: !tab.session.exited });
      }
      if (action === 'close') {
        closeTerminalSession(`agent-${tabId}`);
        AGENT_TABS.delete(tabId);
        return ok({ tab_id: tabId, closed: true });
      }
      return err(`Unknown action: ${action}. Use start / send / read / close.`, 'INVALID_ACTION');
    } catch (e) {
      return err((e as Error).message || 'Terminal tool failed', 'TERMINAL_ERROR');
    }
  },
};

// ---------------- web tools ----------------

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)));
}

function htmlToText(html: string): string {
  let text = html;
  text = text.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  text = text.replace(/<style[\s\S]*?<\/style>/gi, ' ');
  text = text.replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  text = text.replace(/<\/(p|div|section|article|h[1-6]|li|tr|br)>/gi, '\n');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<li[^>]*>/gi, '- ');
  text = text.replace(/<[^>]+>/g, ' ');
  text = decodeEntities(text);
  return text
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const webfetchTool: ToolDef = {
  name: 'webfetch',
  description: 'Fetches a web page and returns its content as readable text (or html).',
  permission: 'auto',
  readOnlySafe: true,
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The http(s) URL to fetch' },
      format: { type: 'string', description: 'text (default) or html', enum: ['text', 'html'] },
    },
    required: ['url'],
  },
  async execute(args) {
    try {
      const url = str(args.url);
      if (!/^https?:\/\//i.test(url)) return err('Only http(s) URLs are supported', 'INVALID_URL');
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 VymeAgent/1.0', Accept: 'text/html,application/json,text/plain,*/*' },
        redirect: 'follow',
        signal: AbortSignal.timeout(30000),
      });
      const raw = await res.text();
      const contentType = res.headers.get('content-type') || '';
      let content = raw;
      if (!/html/i.test(contentType) && !/^<!doctype html|<html/i.test(raw)) {
        content = raw;
      } else if (str(args.format, 'text') !== 'html') {
        content = htmlToText(raw);
      }
      const MAX = 24000;
      const truncated = content.length > MAX;
      if (truncated) content = `${content.slice(0, MAX)}\n… (content truncated)`;
      return ok({ url: res.url, status: res.status, content_type: contentType, content, truncated });
    } catch (e) {
      return err(`Failed to fetch ${str(args.url)}: ${(e as Error).message}`, 'FETCH_ERROR');
    }
  },
};

const websearchTool: ToolDef = {
  name: 'websearch',
  description: 'Searches the internet for up-to-date information. Use when the task needs current or time-sensitive facts.',
  permission: 'auto',
  readOnlySafe: true,
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'A precise, searchable phrase' },
    },
    required: ['query'],
  },
  async execute(args) {
    const query = str(args.query).trim();
    if (!query) return err('query is required', 'MISSING_QUERY');
    try {
      const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
          Accept: 'text/html',
        },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) return err(`Web search failed: HTTP ${res.status}`, 'SEARCH_FAILED');
      const html = await res.text();
      const results: { title: string; url: string; snippet: string }[] = [];
      const linkRe = /<a[^>]+class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      const snippetRe = /<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>|<div[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/div>/gi;
      const snippets: string[] = [];
      let sm: RegExpExecArray | null;
      while ((sm = snippetRe.exec(html))) snippets.push(htmlToText(sm[1] || sm[2] || ''));
      let m: RegExpExecArray | null;
      let idx = 0;
      while ((m = linkRe.exec(html)) && results.length < 8) {
        let href = decodeEntities(m[1]);
        const uddg = /[?&]uddg=([^&]+)/.exec(href);
        if (uddg) href = decodeURIComponent(uddg[1]);
        if (href.startsWith('//')) href = `https:${href}`;
        const title = htmlToText(m[2]);
        if (title && href.startsWith('http')) {
          results.push({ title, url: href, snippet: snippets[idx] || '' });
          idx++;
        }
      }
      if (results.length === 0) return err('Web search returned no results. Try a different query.', 'NO_RESULTS');
      return ok({ query, results });
    } catch (e) {
      return err(`Web search failed: ${(e as Error).message}`, 'SEARCH_FAILED');
    }
  },
};

// ---------------- interaction / AI tools ----------------

const todoTool: ToolDef = {
  name: 'todo',
  description: 'Replace the session task list with the full items array. Submit the complete list; the UI shows it as a task dashboard. Each item: {subject, description?, status, priority?}. status may be pending, in_progress, or completed.',
  permission: 'auto',
  readOnlySafe: true,
  parameters: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        description: 'Full current todo list. Empty array clears it.',
        items: {
          type: 'object',
          properties: {
            subject: { type: 'string', description: 'Short todo title (imperative)' },
            description: { type: 'string', description: 'Details (optional)' },
            status: { type: 'string', description: 'pending, in_progress, or completed', enum: ['pending', 'in_progress', 'completed'] },
            priority: { type: 'integer', description: 'Priority; 0=normal, higher is more urgent' },
          },
          required: ['subject'],
        },
      },
    },
    required: ['items'],
  },
  async execute(args, ctx) {
    try {
      const rawItems = Array.isArray(args.items) ? args.items : [];
      const todos: TodoItem[] = rawItems.map((raw) => {
        const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const rawStatus = str(item.status, 'pending').toLowerCase();
        const status: TodoItem['status'] = rawStatus === 'completed' || rawStatus === 'done' ? 'completed' : rawStatus === 'in_progress' || rawStatus === 'in-progress' ? 'in_progress' : 'pending';
        return {
          id: crypto.randomUUID(),
          content: str(item.subject) || str(item.content) || str(item.title) || 'Task',
          status,
        };
      });
      ctx.updateTodos(todos);
      const completed = todos.filter((t) => t.status === 'completed').length;
      return ok({
        items: todos.map((t) => ({ subject: t.content, status: t.status })),
        total: todos.length,
        completed,
      });
    } catch (e) {
      return err((e as Error).message || 'Failed to update todo list', 'TODO_ERROR');
    }
  },
};

const askUserQuestionTool: ToolDef = {
  name: 'askUserQuestion',
  description: 'Ask the user one or more multiple-choice questions when a decision from them changes the next action.',
  permission: 'auto',
  readOnlySafe: true,
  parameters: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        description: '1-4 questions to ask',
        items: {
          type: 'object',
          properties: {
            question: { type: 'string', description: 'Complete question text' },
            header: { type: 'string', description: 'Short tag (≤12 chars)' },
            options: {
              type: 'array',
              description: '2-4 options',
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string', description: 'Option label (short)' },
                  description: { type: 'string', description: 'Option description' },
                },
                required: ['label'],
              },
            },
            multiSelect: { type: 'boolean', description: 'Allow multiple selections' },
          },
          required: ['question'],
        },
      },
    },
    required: ['questions'],
  },
  async execute(args, ctx) {
    try {
      const rawQuestions = Array.isArray(args.questions) ? args.questions : [];
      if (rawQuestions.length === 0) return err('questions is required', 'MISSING_QUESTIONS');
      const questions: UserQuestion[] = rawQuestions.slice(0, 4).map((raw) => {
        const q = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const opts = Array.isArray(q.options) ? q.options : [];
        return {
          question: str(q.question),
          header: str(q.header) || undefined,
          multiSelect: q.multiSelect === true,
          options: (opts.length ? opts : [{ label: 'Yes' }, { label: 'No' }]).map((o) => {
            const opt = (o && typeof o === 'object' ? o : { label: String(o) }) as Record<string, unknown>;
            return { label: str(opt.label), description: str(opt.description) || undefined };
          }),
        };
      });
      const answers = await ctx.askUser(questions);
      return ok({
        answers: questions.map((q) => ({ question: q.question, answer: answers[q.question] ?? '' })),
      });
    } catch (e) {
      return err((e as Error).message || 'Failed to ask user', 'ASK_ERROR');
    }
  },
};

const planModeTool: ToolDef = {
  name: 'planMode',
  description: 'Enter or leave PLAN mode. Call with action="enter" before complex work; call with action="exit" and a plan summary to submit the plan for user approval.',
  permission: 'auto',
  readOnlySafe: true,
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', description: 'enter or exit', enum: ['enter', 'exit'] },
      reason: { type: 'string', description: 'Why entering PLAN mode, or the plan summary when exiting' },
    },
    required: ['action'],
  },
  async execute(args, ctx) {
    const action = str(args.action).toLowerCase();
    const reason = str(args.reason);
    if (action === 'enter') {
      if (ctx.mode === 'ASK') {
        return err('MODE_SWITCH_BLOCKED: plan mode can only be switched by the user in ASK mode.', 'MODE_SWITCH_BLOCKED');
      }
      if (ctx.mode === 'PLAN') return ok({ mode: 'PLAN', already: true });
      ctx.setMode('PLAN', 'BUILD');
      return ok({ mode: 'PLAN', reason });
    }
    if (action === 'exit') {
      if (ctx.mode !== 'PLAN') return err('Not in PLAN mode.', 'NOT_IN_PLAN');
      const approved = await ctx.requestPlanExit(reason);
      if (!approved) {
        return err(
          'MODE_SWITCH_REJECTED: The user chose to keep refining the plan. Stop here and wait for their feedback in the next message. Do not call planMode again until you have revised the plan.',
          'MODE_SWITCH_REJECTED',
        );
      }
      ctx.setMode('BUILD', null);
      return ok({ mode: 'BUILD', approved: true, message: 'The user approved the plan. Continue and implement it now.' });
    }
    return err('action must be "enter" or "exit"', 'INVALID_ACTION');
  },
};

const memoryTool: ToolDef = {
  name: 'memory',
  description: 'Read and write long-term memory. Global memory holds cross-project personal preferences; project memory holds conventions for this project.',
  permission: 'auto',
  readOnlySafe: true,
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', description: 'list / read / write / delete', enum: ['list', 'read', 'write', 'delete'] },
      name: { type: 'string', description: 'Memory entry name' },
      content: { type: 'string', description: 'Memory content for write' },
      scope: { type: 'string', description: 'global or project', enum: ['global', 'project'] },
    },
    required: ['action'],
  },
  async execute(args) {
    try {
      const action = str(args.action, 'list').toLowerCase();
      const scope = str(args.scope, 'global').toLowerCase() === 'project' ? 'project' : 'global';
      const file = scope === 'project' ? path.join(getWorkspace(), '.vyme', 'memory.md') : path.join(MEMORY_DIR, 'global.md');
      const readEntries = (): { name: string; content: string }[] => {
        if (!fs.existsSync(file)) return [];
        const text = fs.readFileSync(file, 'utf8');
        const entries: { name: string; content: string }[] = [];
        const sections = text.split(/^##\s+/m).slice(1);
        for (const sec of sections) {
          const nl = sec.indexOf('\n');
          const name = (nl >= 0 ? sec.slice(0, nl) : sec).trim();
          const content = (nl >= 0 ? sec.slice(nl + 1) : '').trim();
          if (name) entries.push({ name, content });
        }
        return entries;
      };
      const writeEntries = (entries: { name: string; content: string }[]) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const text = entries.map((e) => `## ${e.name}\n${e.content}`).join('\n\n');
        fs.writeFileSync(file, text ? `${text}\n` : '', 'utf8');
      };
      if (action === 'list') {
        return ok({ scope, memories: readEntries().map((e) => ({ name: e.name, description: e.content.split('\n')[0].slice(0, 160) })) });
      }
      if (action === 'read') {
        const name = str(args.name);
        const entry = readEntries().find((e) => e.name.toLowerCase() === name.toLowerCase());
        if (!entry) return err(`Memory not found: ${name}`, 'NOT_FOUND');
        return ok({ name: entry.name, content: entry.content, scope });
      }
      if (action === 'write' || action === 'set' || action === 'save') {
        const name = str(args.name);
        const content = str(args.content);
        if (!name) return err('name is required', 'MISSING_NAME');
        const entries = readEntries().filter((e) => e.name.toLowerCase() !== name.toLowerCase());
        entries.push({ name, content });
        writeEntries(entries);
        return ok({ scope, name, saved: true });
      }
      if (action === 'delete' || action === 'remove') {
        const name = str(args.name);
        const entries = readEntries();
        const next = entries.filter((e) => e.name.toLowerCase() !== name.toLowerCase());
        if (next.length === entries.length) return err(`Memory not found: ${name}`, 'NOT_FOUND');
        writeEntries(next);
        return ok({ scope, name, deleted: true });
      }
      return err(`Unknown memory action: ${action}`, 'INVALID_ACTION');
    } catch (e) {
      return err((e as Error).message || 'Memory tool failed', 'MEMORY_ERROR');
    }
  },
};

const loadSkillTool: ToolDef = {
  name: 'loadSkill',
  description: 'Load the full body of an installed skill by name. Call this before using a skill from the available skills list.',
  permission: 'auto',
  readOnlySafe: true,
  parameters: {
    type: 'object',
    properties: {
      skill_name: { type: 'string', description: 'Skill name from the available skills list' },
    },
    required: ['skill_name'],
  },
  async execute(args) {
    const name = str(args.skill_name) || str(args.name);
    if (!name) return err('skill_name is required', 'MISSING_NAME');
    const skill = loadSkillInstructions(name);
    if (!skill) {
      const available = listSkills()
        .filter((s) => !s.disabled)
        .map((s) => s.name)
        .join(', ');
      return err(`Skill not found or disabled: ${name}. Available: ${available || '(none)'}`, 'SKILL_NOT_FOUND');
    }
    return ok({ name: skill.name, description: skill.description, content: skill.content });
  },
};

// ---------------- media / vision tools ----------------

const VISION_SESSIONS_DIR = path.join(VYME_DIR, 'vision-sessions');
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg']);

function visionProviderFor(sessionId: string): { provider: ProviderConfig; model: string } {
  const config = loadConfig();
  const ref = config.helperModels?.vision;
  const byRef = resolveRef(config, ref);
  if (byRef) return byRef;
  const session = getSession(sessionId);
  const resolved = resolveProvider(config, session);
  if (!resolved) throw new Error('No AI vendor configured. Add a vendor and API key in Settings → AI Vendors.');
  return resolved;
}

function encodeImageAttachment(rawPath: string): Attachment {
  const abs = resolveToolPath(rawPath);
  if (!fs.existsSync(abs)) throw new Error(`File not found: ${rawPath}`);
  if (!fs.statSync(abs).isFile()) throw new Error(`Path is not a file: ${rawPath}`);
  const mime = mimeFor(abs);
  if (!IMAGE_EXTS.has(path.extname(abs).toLowerCase()) && !mime.startsWith('image/')) {
    throw new Error(`Not a supported image file: ${rawPath}`);
  }
  const stat = fs.statSync(abs);
  if (stat.size <= 0) throw new Error(`Image file is empty: ${rawPath}`);
  if (stat.size > 8 * 1024 * 1024) throw new Error(`Image is too large (>8MB): ${rawPath}`);
  return {
    id: crypto.randomUUID(),
    name: path.basename(abs),
    path: appPathLabel(abs),
    mimeType: mime,
    sizeBytes: stat.size,
    isImage: true,
    dataUrl: `data:${mime};base64,${fs.readFileSync(abs).toString('base64')}`,
  };
}

interface VisionStoredMessage {
  role: 'user' | 'assistant';
  content: string;
  images?: Attachment[];
}

const viewImageTool: ToolDef = {
  name: 'viewImage',
  description: 'Reads local image files and sends them to a vision model. Pass images (1-5 paths) to start, or id with prompt to continue the same vision session.',
  permission: 'auto',
  readOnlySafe: true,
  parameters: {
    type: 'object',
    properties: {
      images: { type: 'array', description: 'Image paths (1-5), e.g. ~/workspace/screenshot.png', items: { type: 'string' } },
      id: { type: 'string', description: 'Vision session id returned by a previous call, to ask a follow-up question' },
      prompt: { type: 'string', description: 'Question or focus. Empty = describe the image(s) in detail.' },
      detail: { type: 'string', description: 'low / high / original (accepted for compatibility)', enum: ['low', 'high', 'original'] },
    },
  },
  async execute(args, ctx) {
    try {
      const rawImages = Array.isArray(args.images) ? args.images.map((v) => str(v).trim()).filter(Boolean) : [];
      const id = str(args.id).trim();
      const prompt = str(args.prompt).trim();
      const detail = str(args.detail).trim().toLowerCase();
      void detail;
      if (rawImages.length > 0 && id) return err('Pass either images or id, not both: images starts a new session, id continues an existing one.', 'INVALID_ARGS');
      if (rawImages.length === 0 && !id) return err('Missing args: pass images (1-5 paths), or id and prompt to continue.', 'MISSING_ARGS');
      if (rawImages.length > 5) return err(`At most 5 images per call, got ${rawImages.length}.`, 'TOO_MANY_IMAGES');

      const target = visionProviderFor(ctx.sessionId);
      const apiKey = effectiveKeys(target.provider)[0];
      if (!apiKey) return err(`"${target.provider.name}" is missing an API key.`, 'NO_API_KEY');

      let sessionId = '';
      let history: VisionStoredMessage[] = [];
      if (id) {
        const file = path.join(VISION_SESSIONS_DIR, `${id.replace(/[^a-zA-Z0-9_-]/g, '')}.json`);
        if (!fs.existsSync(file)) return err(`Vision session missing or expired: ${id}`, 'SESSION_NOT_FOUND');
        if (!prompt) return err('Continuing a vision session requires prompt.', 'MISSING_PROMPT');
        sessionId = id;
        history = JSON.parse(fs.readFileSync(file, 'utf8')) as VisionStoredMessage[];
        history.push({ role: 'user', content: prompt });
      } else {
        const images = rawImages.map((p) => encodeImageAttachment(p));
        sessionId = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
        const count = images.length;
        const effectivePrompt = prompt || (count === 1
          ? 'Describe this image in detail, including text, elements, layout, colors and other key information.'
          : `Analyze and compare these ${count} images: first describe each one, then list similarities and differences.`);
        history = [{ role: 'user', content: effectivePrompt, images }];
      }

      const messages: LlmMessage[] = history.map((m) => ({
        role: m.role,
        content: m.content,
        images: m.images,
      }));
      const result = await streamLlm({
        config: target.provider,
        apiKey,
        model: target.model,
        systemPrompt: 'You are a careful vision assistant. Look at the images and answer the request precisely.',
        messages,
        tools: [],
        maxOutputTokens: 4096,
        timeoutMs: 180000,
      });
      const content = result.content.trim() || '(vision model returned no content)';
      history.push({ role: 'assistant', content });
      fs.mkdirSync(VISION_SESSIONS_DIR, { recursive: true });
      fs.writeFileSync(path.join(VISION_SESSIONS_DIR, `${sessionId}.json`), JSON.stringify(history, null, 2), 'utf8');
      return ok({ vision_id: sessionId, model: target.model, content });
    } catch (e) {
      return err((e as Error).message || 'Vision call failed', 'VISION_CALL_FAILED');
    }
  },
};

const generatedImageDir = path.join(VYME_DIR, 'generated-images');

function parseDataUrlParts(dataUrl: string): { mimeType: string; base64: string } | null {
  const m = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  return { mimeType: m[1], base64: m[2] };
}

const generateImageTool: ToolDef = {
  name: 'generateImage',
  description: 'Generates images from a text prompt and shows them in chat. Uses the image generation model from Settings → Default Models. Optionally saves to the workspace with output_path.',
  permission: 'ask',
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'Detailed image description (subject, style, composition, palette, mood).' },
      size: { type: 'string', description: 'Image size, e.g. 1024x1024 (default), 1024x1536, 1536x1024.' },
      n: { type: 'integer', description: 'Number of images, default 1, max 4. dall-e-3 supports only 1.' },
      quality: { type: 'string', description: 'Quality: GPT Image models use low / medium / high / auto (default auto); dall-e-3 uses standard / hd.' },
      background: { type: 'string', description: 'transparent / opaque / auto (GPT Image models only).' },
      moderation: { type: 'string', description: 'low / auto (GPT Image models only).' },
      style: { type: 'string', description: 'vivid / natural (dall-e-3 only).' },
      output_format: { type: 'string', description: 'png / jpeg / webp (default png; GPT Image models only).' },
      output_path: { type: 'string', description: 'Optional workspace save path, e.g. ~/workspace/assets/image.png. Defaults to ~/.vyme/generated-images/.' },
    },
    required: ['prompt'],
  },
  buildPermission(args) {
    const prompt = str(args.prompt);
    const outputPath = str(args.output_path);
    const count = Number(args.n) || 1;
    return {
      title: 'Confirm generate image',
      summary: 'AI requests generating an image',
      details: `Prompt: ${prompt}\nCount: ${count}\nSave to: ${outputPath || `${appPathLabel(generatedImageDir)}/`}`,
      argsPreview: formatArgsPreview(args),
      patterns: ['generateImage'],
      rememberable: true,
    };
  },
  async execute(args, ctx) {
    try {
      const prompt = str(args.prompt).trim();
      if (!prompt) return err('Missing required parameter: prompt', 'MISSING_PROMPT');
      const size = str(args.size).trim() || '1024x1024';
      const n = args.n != null ? Number(args.n) : 1;
      if (!Number.isInteger(n) || n < 1 || n > 4) return err(`n must be between 1 and 4, got ${args.n}`, 'INVALID_PARAMS');
      const quality = str(args.quality).trim().toLowerCase() || undefined;
      const background = str(args.background).trim().toLowerCase() || undefined;
      const moderation = str(args.moderation).trim().toLowerCase() || undefined;
      const style = str(args.style).trim().toLowerCase() || undefined;
      const outputFormat = str(args.output_format).trim().toLowerCase() || undefined;
      const outputPath = str(args.output_path).trim() || undefined;

      const config = loadConfig();
      const ref = config.helperModels?.image;
      const target = resolveRef(config, ref);
      if (!target) {
        return err('No image generation model configured. Set one in Settings → Default Models → Image generation model (for example an OpenAI vendor with gpt-image-1).', 'NO_IMAGE_MODEL');
      }
      const { provider, model } = target;
      const apiKey = effectiveKeys(provider)[0];
      if (!apiKey) return err(`"${provider.name}" is missing an API key.`, 'NO_API_KEY');

      const images: { mimeType: string; base64: string }[] = [];

      if (provider.type === 'GEMINI') {
        const url = provider.useFullUrl
          ? provider.baseUrl
          : joinUrl(provider.baseUrl, `v1beta/models/${encodeURIComponent(model)}:generateContent`);
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { responseModalities: ['TEXT', 'IMAGE'], ...(n > 1 ? { candidateCount: Math.min(n, 4) } : {}) },
          }),
          signal: AbortSignal.timeout(180000),
        });
        const text = await res.text();
        if (!res.ok) return err(`Image generation failed (HTTP ${res.status}): ${text.slice(0, 400)}`, 'IMAGE_GEN_FAILED');
        let json: any;
        try {
          json = JSON.parse(text);
        } catch {
          return err('Image generation returned invalid JSON.', 'IMAGE_GEN_FAILED');
        }
        const candidates: any[] = Array.isArray(json?.candidates) ? json.candidates : [];
        for (const cand of candidates) {
          const parts: any[] = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
          for (const part of parts) {
            const inline = part?.inlineData;
            if (inline?.data) images.push({ mimeType: String(inline.mimeType || 'image/png'), base64: String(inline.data) });
          }
        }
        if (images.length === 0) return err('The Gemini model returned no image. Check that the selected model supports image output.', 'NO_IMAGE_RETURNED');
      } else {
        const isGptImage = /^gpt-image/i.test(model);
        const isDalle3 = /^dall-e-3$/i.test(model);
        if (isDalle3 && n > 1) return err('dall-e-3 supports only n=1.', 'INVALID_PARAMS');
        const url = provider.useFullUrl ? provider.baseUrl : joinUrl(provider.baseUrl, 'v1/images/generations');
        const body: Record<string, unknown> = { model, prompt, n, size };
        if (isGptImage) {
          if (quality) body.quality = quality;
          if (background) body.background = background;
          if (moderation) body.moderation = moderation;
          if (outputFormat) body.output_format = outputFormat;
        } else if (isDalle3) {
          body.response_format = 'b64_json';
          if (quality) body.quality = quality;
          if (style) body.style = style;
        } else {
          body.response_format = 'b64_json';
        }
        const customHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(provider.customHeaders || {})) {
          if (k) customHeaders[k] = String(v).replace(/\{\{API_KEY\}\}/g, apiKey);
        }
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`, ...customHeaders },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(180000),
        });
        const text = await res.text();
        if (!res.ok) return err(`Image generation failed (HTTP ${res.status}): ${text.slice(0, 400)}`, 'IMAGE_GEN_FAILED');
        let json: any;
        try {
          json = JSON.parse(text);
        } catch {
          return err('Image generation returned invalid JSON.', 'IMAGE_GEN_FAILED');
        }
        const data: any[] = Array.isArray(json?.data) ? json.data : [];
        for (const item of data) {
          if (item?.b64_json) {
            const fmt = outputFormat || 'png';
            images.push({ mimeType: `image/${fmt === 'jpg' ? 'jpeg' : fmt}`, base64: String(item.b64_json) });
          } else if (item?.url) {
            const imgRes = await fetch(String(item.url), { signal: AbortSignal.timeout(60000) });
            if (!imgRes.ok) continue;
            const buf = Buffer.from(await imgRes.arrayBuffer());
            const ct = imgRes.headers.get('content-type') || 'image/png';
            images.push({ mimeType: ct.split(';')[0], base64: buf.toString('base64') });
          }
        }
        if (images.length === 0) return err('The provider returned no image data.', 'NO_IMAGE_RETURNED');
      }

      // Save to disk and build chat attachments.
      const attachments: Attachment[] = [];
      const saved: { path: string; name: string; mime_type: string; size_bytes: number }[] = [];
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      let dir = generatedImageDir;
      let fileBase = `image-${stamp}`;
      let forcedExt = '';
      if (outputPath) {
        const abs = resolveToolPath(outputPath);
        const ext = path.extname(abs);
        if (ext) {
          dir = path.dirname(abs);
          fileBase = path.basename(abs, ext);
          forcedExt = ext;
        } else {
          dir = abs;
        }
      }
      fs.mkdirSync(dir, { recursive: true });
      for (let i = 0; i < images.length; i++) {
        const img = images[i];
        const ext = forcedExt || (img.mimeType === 'image/jpeg' ? '.jpg' : img.mimeType === 'image/webp' ? '.webp' : img.mimeType === 'image/gif' ? '.gif' : '.png');
        const name = images.length > 1 ? `${fileBase}-${i + 1}${ext}` : `${fileBase}${ext}`;
        const abs = path.join(dir, name);
        const buf = Buffer.from(img.base64, 'base64');
        fs.writeFileSync(abs, buf);
        attachments.push({
          id: crypto.randomUUID(),
          name,
          path: appPathLabel(abs),
          mimeType: img.mimeType,
          sizeBytes: buf.length,
          isImage: true,
          dataUrl: `data:${img.mimeType};base64,${img.base64}`,
        });
        saved.push({ path: appPathLabel(abs), name, mime_type: img.mimeType, size_bytes: buf.length });
      }
      ctx.onAttachments(attachments);
      return ok({ model, images: saved, message: `Generated ${saved.length} image(s) with ${model}.` });
    } catch (e) {
      return err((e as Error).message || 'Image generation failed', 'IMAGE_GEN_FAILED');
    }
  },
};

// ---------------- GitHub tools ----------------

function githubTokenOf(): string {
  const cfg = loadConfig();
  return (cfg.github?.token || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
}

function parseGithubRemoteUrl(url: string): { owner: string; repo: string } | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  let host = '';
  let repoPath = '';
  if (trimmed.includes('://')) {
    const rest = trimmed.slice(trimmed.indexOf('://') + 3);
    const slash = rest.indexOf('/');
    host = slash >= 0 ? rest.slice(0, slash) : rest;
    repoPath = slash >= 0 ? rest.slice(slash + 1).split('?')[0] : '';
  } else {
    const m = /^([^@/]+@)?([^/:]+):(.+)$/.exec(trimmed);
    if (!m) return null;
    host = m[2];
    repoPath = m[3].replace(/^\/+/, '');
  }
  const hostname = host.split('@').pop()!.split(':')[0].toLowerCase();
  if (hostname !== 'github.com' && hostname !== 'www.github.com') return null;
  const segments = repoPath.split('/').filter(Boolean);
  if (segments.length < 2) return null;
  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/, '');
  if (!owner || !repo) return null;
  return { owner, repo };
}

function resolveGithubRepo(args: Record<string, unknown>): { owner: string; repo: string } {
  const explicit = str(args.repo).trim();
  if (explicit) {
    const fromUrl = parseGithubRemoteUrl(explicit);
    if (fromUrl) return fromUrl;
    const parts = explicit.replace(/^\/+|\/+$/g, '').split('/');
    if (parts.length === 2 && parts[0] && parts[1]) return { owner: parts[0], repo: parts[1].replace(/\.git$/, '') };
    throw new Error('repo must look like "owner/repo"');
  }
  const cfg = loadConfig();
  const defaultRepo = (cfg.github?.defaultRepo || '').trim();
  if (defaultRepo) {
    const parsed = parseGithubRemoteUrl(defaultRepo) || (() => {
      const parts = defaultRepo.split('/');
      return parts.length === 2 ? { owner: parts[0], repo: parts[1].replace(/\.git$/, '') } : null;
    })();
    if (parsed) return parsed;
  }
  let remote = '';
  try {
    const r = spawnSync('git', ['config', '--get', 'remote.origin.url'], { cwd: getWorkspace(), encoding: 'utf8', timeout: 5000 });
    remote = (r.stdout || '').trim();
  } catch {
    /* ignore */
  }
  const parsed = parseGithubRemoteUrl(remote);
  if (!parsed) {
    throw new Error(`The workspace remote is not a GitHub repository${remote ? `: ${remote}` : ' (no remote configured and no default repository set)'}. Pass repo="owner/repo" or set a default repository in Settings → GitHub.`);
  }
  return parsed;
}

async function ghRequest(method: string, apiPath: string, token: string, body?: unknown, accept = 'application/vnd.github+json'): Promise<{ status: number; text: string }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: accept,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'vyme-agent-web',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`https://api.github.com${apiPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  return { status: res.status, text: await res.text() };
}

function ghErrorMessage(status: number, body: string): { message: string; code: string } {
  let detail = '';
  try {
    const parsed = JSON.parse(body);
    if (parsed?.message) detail = String(parsed.message);
  } catch {
    /* ignore */
  }
  const suffix = detail ? `: ${detail}` : '.';
  if (status === 401) return { message: 'GitHub rejected the token (HTTP 401). Check that the token is valid and has not expired (Settings → GitHub).', code: 'GITHUB_HTTP_401' };
  if (status === 403) return { message: `GitHub refused the request (HTTP 403). The token may lack permission, or the rate limit was hit${suffix}`, code: 'GITHUB_HTTP_403' };
  if (status === 404) return { message: 'GitHub resource not found (HTTP 404). Check the repository name and that the token can access it.', code: 'GITHUB_HTTP_404' };
  if (status === 422) return { message: `GitHub validation failed (HTTP 422)${suffix}`, code: 'GITHUB_HTTP_422' };
  return { message: `GitHub API error (HTTP ${status})${suffix}`, code: `GITHUB_HTTP_${status}` };
}

function ghExcerpt(text: unknown, max = 400): string {
  const s = typeof text === 'string' ? text : '';
  if (!s) return '';
  return s.length <= max ? s : `${s.slice(0, max)}…[truncated]`;
}

function summarizeIssue(o: any): Record<string, unknown> {
  return {
    number: o?.number ?? -1,
    title: o?.title ?? '',
    state: o?.state ?? '',
    is_pull_request: Boolean(o?.pull_request),
    body_excerpt: ghExcerpt(o?.body),
    user: o?.user?.login ?? '',
    labels: Array.isArray(o?.labels) ? o.labels.map((l: any) => l?.name).filter(Boolean) : [],
    comments: o?.comments ?? 0,
    created_at: o?.created_at ?? '',
    updated_at: o?.updated_at ?? '',
    html_url: o?.html_url ?? '',
  };
}

function summarizePull(o: any): Record<string, unknown> {
  return {
    number: o?.number ?? -1,
    title: o?.title ?? '',
    state: o?.state ?? '',
    draft: Boolean(o?.draft),
    merged: Boolean(o?.merged),
    mergeable: o?.mergeable ?? '',
    body_excerpt: ghExcerpt(o?.body),
    user: o?.user?.login ?? '',
    head_ref: o?.head?.ref ?? '',
    head_sha: o?.head?.sha ?? '',
    base_ref: o?.base?.ref ?? '',
    changed_files: o?.changed_files ?? 0,
    created_at: o?.created_at ?? '',
    updated_at: o?.updated_at ?? '',
    html_url: o?.html_url ?? '',
  };
}

function summarizeComment(o: any): Record<string, unknown> {
  return { user: o?.user?.login ?? '', created_at: o?.created_at ?? '', body: o?.body ?? '' };
}

function summarizeCheckRun(o: any): Record<string, unknown> {
  return {
    name: o?.name ?? '',
    status: o?.status ?? '',
    conclusion: o?.conclusion ?? '',
    started_at: o?.started_at ?? '',
    completed_at: o?.completed_at ?? '',
    html_url: o?.html_url ?? '',
  };
}

const GITHUB_READ_ACTIONS = ['list_issues', 'get_issue', 'list_issue_comments', 'list_pulls', 'get_pull', 'get_pull_diff', 'list_checks'];
const GITHUB_WRITE_ACTIONS = ['create_issue', 'update_issue', 'comment_issue', 'create_pull', 'review_pull', 'merge_pull'];

const githubTool: ToolDef = {
  name: 'github',
  description: 'Read GitHub data for a repository: list/get issues, list issue comments, list/get pull requests, get a pull request unified diff, and list CI check runs for a ref. Default repository is the current workspace remote; override with repo="owner/repo".',
  permission: 'auto',
  readOnlySafe: true,
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', description: `Read action: ${GITHUB_READ_ACTIONS.join(' / ')}` },
      repo: { type: 'string', description: 'Repository as "owner/repo". Optional: defaults to the workspace GitHub remote or the configured default repository.' },
      number: { type: 'integer', description: 'Issue or pull request number' },
      ref: { type: 'string', description: 'Branch, tag, commit SHA or PR number for list_checks' },
      state: { type: 'string', description: 'List filter: open (default) / closed / all' },
      page: { type: 'integer', description: '1-based page number; 30 items per page' },
    },
    required: ['action'],
  },
  async execute(args) {
    const action = str(args.action).toLowerCase();
    if (!action) return err('Missing required parameter: action', 'MISSING_ACTION');
    if (!GITHUB_READ_ACTIONS.includes(action)) {
      return err(`Unknown github action: ${action}. Valid: ${GITHUB_READ_ACTIONS.join(', ')}`, 'UNKNOWN_ACTION');
    }
    let repo: { owner: string; repo: string };
    try {
      repo = resolveGithubRepo(args);
    } catch (e) {
      return err((e as Error).message, 'MISSING_REPO');
    }
    const token = githubTokenOf();
    if (!token) return err('No GitHub token configured. Add a personal access token in Settings → GitHub, or set GITHUB_TOKEN on the server.', 'NO_TOKEN');
    const { owner, repo: name } = repo;
    const number = args.number != null ? Number(args.number) : NaN;
    const page = Math.max(1, Number(args.page) || 1);
    const state = str(args.state) || 'open';
    const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    try {
      switch (action) {
        case 'list_issues': {
          const r = await ghRequest('GET', `${base}/issues?state=${encodeURIComponent(state)}&page=${page}&per_page=30`, token);
          if (r.status < 200 || r.status >= 300) return err(ghErrorMessage(r.status, r.text).message, ghErrorMessage(r.status, r.text).code);
          const arr = JSON.parse(r.text);
          return ok(Array.isArray(arr) ? arr.map(summarizeIssue) : []);
        }
        case 'get_issue': {
          if (!Number.isFinite(number)) return err('Missing required parameter: number', 'MISSING_PARAM');
          const r = await ghRequest('GET', `${base}/issues/${number}`, token);
          if (r.status < 200 || r.status >= 300) return err(ghErrorMessage(r.status, r.text).message, ghErrorMessage(r.status, r.text).code);
          return ok(summarizeIssue(JSON.parse(r.text)));
        }
        case 'list_issue_comments': {
          if (!Number.isFinite(number)) return err('Missing required parameter: number', 'MISSING_PARAM');
          const r = await ghRequest('GET', `${base}/issues/${number}/comments?page=${page}&per_page=30`, token);
          if (r.status < 200 || r.status >= 300) return err(ghErrorMessage(r.status, r.text).message, ghErrorMessage(r.status, r.text).code);
          const arr = JSON.parse(r.text);
          return ok(Array.isArray(arr) ? arr.map(summarizeComment) : []);
        }
        case 'list_pulls': {
          const r = await ghRequest('GET', `${base}/pulls?state=${encodeURIComponent(state)}&page=${page}&per_page=30`, token);
          if (r.status < 200 || r.status >= 300) return err(ghErrorMessage(r.status, r.text).message, ghErrorMessage(r.status, r.text).code);
          const arr = JSON.parse(r.text);
          return ok(Array.isArray(arr) ? arr.map(summarizePull) : []);
        }
        case 'get_pull': {
          if (!Number.isFinite(number)) return err('Missing required parameter: number', 'MISSING_PARAM');
          const r = await ghRequest('GET', `${base}/pulls/${number}`, token);
          if (r.status < 200 || r.status >= 300) return err(ghErrorMessage(r.status, r.text).message, ghErrorMessage(r.status, r.text).code);
          return ok(summarizePull(JSON.parse(r.text)));
        }
        case 'get_pull_diff': {
          if (!Number.isFinite(number)) return err('Missing required parameter: number', 'MISSING_PARAM');
          const r = await ghRequest('GET', `${base}/pulls/${number}`, token, undefined, 'application/vnd.github.v3.diff');
          if (r.status < 200 || r.status >= 300) return err(ghErrorMessage(r.status, r.text).message, ghErrorMessage(r.status, r.text).code);
          return ok(r.text.slice(0, 60000));
        }
        case 'list_checks': {
          const rawRef = str(args.ref).trim();
          if (!rawRef) return err('Missing required parameter: ref', 'MISSING_PARAM');
          let sha = rawRef;
          if (/^\d+$/.test(rawRef)) {
            const pr = await ghRequest('GET', `${base}/pulls/${rawRef}`, token);
            if (pr.status < 200 || pr.status >= 300) return err(ghErrorMessage(pr.status, pr.text).message, ghErrorMessage(pr.status, pr.text).code);
            sha = String(JSON.parse(pr.text)?.head?.sha || '');
            if (!sha) return err(`Pull request ${rawRef} has no head SHA`, 'NO_HEAD_SHA');
          }
          const statusRes = await ghRequest('GET', `${base}/commits/${encodeURIComponent(sha)}/status`, token);
          const checksRes = await ghRequest('GET', `${base}/commits/${encodeURIComponent(sha)}/check-runs?per_page=30`, token);
          if (statusRes.status < 200 || statusRes.status >= 300) return err(ghErrorMessage(statusRes.status, statusRes.text).message, ghErrorMessage(statusRes.status, statusRes.text).code);
          const st = JSON.parse(statusRes.text);
          const result: Record<string, unknown> = { ref: sha, combined_state: st?.state ?? '' };
          if (checksRes.status >= 200 && checksRes.status < 300) {
            const cr = JSON.parse(checksRes.text);
            result.total_count = cr?.total_count ?? 0;
            result.check_runs = Array.isArray(cr?.check_runs) ? cr.check_runs.map(summarizeCheckRun) : [];
          } else {
            result.total_count = 0;
            result.check_runs = [];
          }
          return ok(result);
        }
      }
      return err(`Unknown action: ${action}`, 'UNKNOWN_ACTION');
    } catch (e) {
      return err(`GitHub request failed: ${(e as Error).message}`, 'GITHUB_REQUEST_FAILED');
    }
  },
};

const githubWriteTool: ToolDef = {
  name: 'githubWrite',
  description: 'Write to GitHub: create or update issues, comment on issues or pull requests, create pull requests, submit pull request reviews (APPROVE / REQUEST_CHANGES / COMMENT), and merge pull requests. Default repository is the current workspace remote; override with repo="owner/repo".',
  permission: 'ask',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', description: `Write action: ${GITHUB_WRITE_ACTIONS.join(' / ')}` },
      repo: { type: 'string', description: 'Repository as "owner/repo". Optional.' },
      number: { type: 'integer', description: 'Issue or pull request number' },
      title: { type: 'string', description: 'Issue or pull request title' },
      body: { type: 'string', description: 'Markdown body text' },
      state: { type: 'string', description: 'Target state for update_issue: open / closed' },
      head: { type: 'string', description: 'Source branch for create_pull' },
      base: { type: 'string', description: 'Target branch for create_pull' },
      event: { type: 'string', description: 'Review verdict for review_pull: APPROVE / REQUEST_CHANGES / COMMENT' },
      merge_method: { type: 'string', description: 'Merge strategy for merge_pull: merge / squash / rebase' },
    },
    required: ['action'],
  },
  buildPermission(args) {
    return {
      title: `Confirm GitHub ${str(args.action, 'write')}`,
      summary: `AI requests GitHub write: ${str(args.action, 'write')}`,
      details: formatArgsPreview(args),
      argsPreview: formatArgsPreview(args),
      patterns: ['githubWrite'],
      rememberable: true,
    };
  },
  async execute(args) {
    const action = str(args.action).toLowerCase();
    if (!action) return err('Missing required parameter: action', 'MISSING_ACTION');
    if (!GITHUB_WRITE_ACTIONS.includes(action)) {
      return err(`Unknown githubWrite action: ${action}. Valid: ${GITHUB_WRITE_ACTIONS.join(', ')}`, 'UNKNOWN_ACTION');
    }
    let repo: { owner: string; repo: string };
    try {
      repo = resolveGithubRepo(args);
    } catch (e) {
      return err((e as Error).message, 'MISSING_REPO');
    }
    const token = githubTokenOf();
    if (!token) return err('No GitHub token configured. Add a personal access token in Settings → GitHub, or set GITHUB_TOKEN on the server.', 'NO_TOKEN');
    const { owner, repo: name } = repo;
    const number = args.number != null ? Number(args.number) : NaN;
    const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    try {
      const fail = (r: { status: number; text: string }) => {
        const e = ghErrorMessage(r.status, r.text);
        return err(e.message, e.code);
      };
      const created = (o: any) => ok({ number: o?.number ?? o?.id ?? -1, html_url: o?.html_url ?? '', created_at: o?.created_at ?? '' });
      switch (action) {
        case 'create_issue': {
          const title = str(args.title).trim();
          if (!title) return err('Missing required parameter: title', 'MISSING_PARAM');
          const r = await ghRequest('POST', `${base}/issues`, token, { title, body: str(args.body) });
          if (r.status < 200 || r.status >= 300) return fail(r);
          return created(JSON.parse(r.text));
        }
        case 'update_issue': {
          if (!Number.isFinite(number)) return err('Missing required parameter: number', 'MISSING_PARAM');
          const payload: Record<string, unknown> = {};
          if (str(args.title).trim()) payload.title = str(args.title).trim();
          if (args.body !== undefined) payload.body = str(args.body);
          if (str(args.state).trim()) payload.state = str(args.state).trim();
          const r = await ghRequest('PATCH', `${base}/issues/${number}`, token, payload);
          if (r.status < 200 || r.status >= 300) return fail(r);
          return ok(summarizeIssue(JSON.parse(r.text)));
        }
        case 'comment_issue': {
          if (!Number.isFinite(number)) return err('Missing required parameter: number', 'MISSING_PARAM');
          const body = str(args.body);
          if (!body.trim()) return err('Missing required parameter: body', 'MISSING_PARAM');
          const r = await ghRequest('POST', `${base}/issues/${number}/comments`, token, { body });
          if (r.status < 200 || r.status >= 300) return fail(r);
          return created(JSON.parse(r.text));
        }
        case 'create_pull': {
          const title = str(args.title).trim();
          const head = str(args.head).trim();
          const baseBranch = str(args.base).trim();
          if (!title) return err('Missing required parameter: title', 'MISSING_PARAM');
          if (!head) return err('Missing required parameter: head', 'MISSING_PARAM');
          if (!baseBranch) return err('Missing required parameter: base', 'MISSING_PARAM');
          const r = await ghRequest('POST', `${base}/pulls`, token, { title, head, base: baseBranch, body: str(args.body) });
          if (r.status < 200 || r.status >= 300) return fail(r);
          return ok(summarizePull(JSON.parse(r.text)));
        }
        case 'review_pull': {
          if (!Number.isFinite(number)) return err('Missing required parameter: number', 'MISSING_PARAM');
          const event = str(args.event).toUpperCase();
          if (!['APPROVE', 'REQUEST_CHANGES', 'COMMENT'].includes(event)) return err('Missing or invalid parameter: event (APPROVE / REQUEST_CHANGES / COMMENT)', 'MISSING_PARAM');
          const body = str(args.body).trim();
          if (event !== 'APPROVE' && !body) return err('REQUEST_CHANGES and COMMENT reviews require a body explaining the decision.', 'MISSING_PARAM');
          const payload: Record<string, unknown> = { event };
          if (body) payload.body = body;
          const r = await ghRequest('POST', `${base}/pulls/${number}/reviews`, token, payload);
          if (r.status < 200 || r.status >= 300) return fail(r);
          const review = JSON.parse(r.text);
          return ok({ pull_request: number, state: review?.state ?? event, html_url: review?.html_url ?? '', submitted_at: review?.submitted_at ?? '' });
        }
        case 'merge_pull': {
          if (!Number.isFinite(number)) return err('Missing required parameter: number', 'MISSING_PARAM');
          const method = str(args.merge_method).trim() || 'merge';
          if (!['merge', 'squash', 'rebase'].includes(method)) return err(`Invalid merge_method: ${method}`, 'MISSING_PARAM');
          const r = await ghRequest('PUT', `${base}/pulls/${number}/merge`, token, { merge_method: method });
          if (r.status < 200 || r.status >= 300) return fail(r);
          return ok(JSON.parse(r.text));
        }
      }
      return err(`Unknown action: ${action}`, 'UNKNOWN_ACTION');
    } catch (e) {
      return err(`GitHub request failed: ${(e as Error).message}`, 'GITHUB_REQUEST_FAILED');
    }
  },
};

// ---------------- subagent tools ----------------

const taskTool: ToolDef = {
  name: 'task',
  description: 'Manage subagents: create / send / read / stop / del / list. Subagents have independent context and full tools, can run in parallel (max 5 running at once). You are notified when they finish; do not poll. Use send to append instructions or follow up on a finished subagent. create can take agent to pick a custom subagent.',
  permission: 'ask',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', description: 'create (default, spawn a subagent and run a task) / send / read / stop / del / list' },
      id: { type: 'string', description: 'Sub-session id (required for read / send / stop / del)' },
      description: { type: 'string', description: 'Short task title for create' },
      prompt: { type: 'string', description: 'Full instructions for the subagent (required for create); becomes its first user message' },
      agent: { type: 'string', description: 'Custom subagent name from the available subagents list (optional for create)' },
      message: { type: 'string', description: 'Message body for send' },
    },
  },
  buildPermission(args) {
    const action = str(args.action, 'create') || 'create';
    return {
      title: `Confirm subagent ${action}`,
      summary: action === 'create' ? `AI requests spawning a subagent: ${str(args.description) || str(args.prompt).slice(0, 80)}` : `AI requests subagent action: ${action}`,
      details: formatArgsPreview(args),
      argsPreview: formatArgsPreview(args),
      patterns: ['task'],
      rememberable: true,
    };
  },
  async execute(args, ctx) {
    const action = str(args.action, 'create').toLowerCase() || 'create';
    try {
      switch (action) {
        case 'create':
          return ok(createSubagent({ parentId: ctx.sessionId, prompt: str(args.prompt), description: str(args.description), agentName: str(args.agent) || undefined }));
        case 'send':
          return ok(sendToSubagent(ctx.sessionId, str(args.id), str(args.message)));
        case 'read':
          return ok(readSubagent(ctx.sessionId, str(args.id)));
        case 'stop':
          return ok(stopSubagent(ctx.sessionId, str(args.id)));
        case 'del':
          return ok(deleteSubagent(ctx.sessionId, str(args.id)));
        case 'list':
          return ok(listSubagents(ctx.sessionId));
        default:
          return err(`Unknown action: ${action}; supported: create / send / read / stop / del / list`, 'INVALID_ARGS');
      }
    } catch (e) {
      return err((e as Error).message || 'Subagent task failed', 'TASK_ERROR');
    }
  },
};

const messageParentTool: ToolDef = {
  name: 'messageParent',
  description: 'Lets a subagent message its parent session: report progress, ask for help, or raise a decision. Non-blocking; keep working after the call.',
  permission: 'auto',
  readOnlySafe: true,
  parameters: {
    type: 'object',
    properties: {
      message: { type: 'string', description: 'Message for the parent session' },
    },
    required: ['message'],
  },
  async execute(args, ctx) {
    try {
      messageParentFromChild(ctx.sessionId, str(args.message));
      return ok({ delivered: true });
    } catch (e) {
      return err((e as Error).message, 'MESSAGE_PARENT_ERROR');
    }
  },
};

const manageMcpTool: ToolDef = {
  name: 'manageMcp',
  description: 'Lists, adds or removes MCP servers (Model Context Protocol). add_stdio adds a local command server; add_http adds a remote HTTP server. Changes to the MCP config take effect for the current session after reconnect.',
  permission: 'ask',
  readOnlySafe: false,
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', description: 'list / add_stdio / add_http / remove' },
      server_name: { type: 'string', description: 'Server name (letters, numbers, underscores, hyphens)' },
      command: { type: 'string', description: 'Launch command for add_stdio' },
      args: { type: 'array', description: 'Command arguments for add_stdio', items: { type: 'string' } },
      url: { type: 'string', description: 'Server URL for add_http' },
      scope: { type: 'string', description: 'project / global (default: global)' },
    },
    required: ['action'],
  },
  async execute(args) {
    const action = str(args.action).toLowerCase();
    const scope = str(args.scope).toLowerCase() === 'project' ? 'project' : 'global';
    try {
      if (action === 'list') {
        return ok({ servers: getMcpState().servers.map((s) => ({ name: s.name, scope: s.scope, type: s.config.command ? 'stdio' : 'http', enabled: s.config.enabled !== false, state: s.status.state, toolCount: s.status.toolCount, error: s.status.error })) });
      }
      if (action === 'add_stdio') {
        const name = str(args.server_name).trim();
        const command = str(args.command).trim();
        if (!name) return err('Missing required parameter: server_name', 'MISSING_NAME');
        if (!command) return err('Missing required parameter: command', 'MISSING_COMMAND');
        saveMcpServer(name, scope, { command, args: Array.isArray(args.args) ? args.args.map(String) : [], enabled: true });
        await reloadMcp();
        return ok({ name, scope, added: true, message: 'MCP server added and connection attempted. Its tools are registered when connected.' });
      }
      if (action === 'add_http') {
        const name = str(args.server_name).trim();
        const url = str(args.url).trim();
        if (!name) return err('Missing required parameter: server_name', 'MISSING_NAME');
        if (!url) return err('Missing required parameter: url', 'MISSING_URL');
        saveMcpServer(name, scope, { url, enabled: true });
        await reloadMcp();
        return ok({ name, scope, added: true, message: 'MCP server added and connection attempted. Its tools are registered when connected.' });
      }
      if (action === 'remove') {
        const name = str(args.server_name).trim();
        if (!name) return err('Missing required parameter: server_name', 'MISSING_NAME');
        const removed = removeMcpServer(name, scope);
        await reloadMcp();
        if (!removed) return err(`MCP server not found in ${scope} config: ${name}`, 'NOT_FOUND');
        return ok({ name, scope, removed: true });
      }
      return err(`Unknown action: ${action}. Valid: list / add_stdio / add_http / remove`, 'INVALID_ARGS');
    } catch (e) {
      return err((e as Error).message || 'MCP config change failed', 'MCP_CONFIG_ERROR');
    }
  },
};

// Built-in connector tools (WhatsApp). They proxy to the AiCode Pro backend with
// the browser's shared connector session and use the same toolset as the
// auto-reply agent.
function whatsappParameters(spec: {
  parameters: { name: string; type: string; required?: boolean; description?: string }[];
}): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const param of spec.parameters || []) {
    if (param.type === 'array') {
      properties[param.name] = { type: 'array', items: { type: 'string' }, description: param.description || '' };
    } else if (param.type === 'object') {
      properties[param.name] = {
        type: 'object',
        description: param.description || '',
        additionalProperties: true,
      };
    } else {
      properties[param.name] = { type: param.type, description: param.description || '' };
    }
    if (param.required) required.push(param.name);
  }
  return required.length ? { type: 'object', properties, required } : { type: 'object', properties };
}

const WHATSAPP_TOOLS: ToolDef[] = loadWhatsAppToolSpecs().map((spec) => {
  const readOnly = READ_ONLY_WHATSAPP_TOOLS.has(spec.name);
  const connectorToolName = whatsappToolName(spec.name);
  return {
    name: connectorToolName,
    description: `WhatsApp (${spec.category}): ${spec.description}`,
    permission: readOnly ? 'auto' : 'ask',
    readOnlySafe: readOnly,
    parameters: whatsappParameters(spec),
    async execute(args) {
      const res = await callWhatsAppTool(spec.name, args);
      if (!res.ok) return err(res.error || 'The WhatsApp tool failed.', res.code || 'CONNECTOR_TOOL_FAILED');
      return ok(res.data);
    },
  };
});

const YOUTUBE_TOOLS: ToolDef[] = loadYouTubeToolSpecs().map((spec) => {
  const readOnly = READ_ONLY_YOUTUBE_TOOLS.has(spec.name);
  const connectorToolName = youtubeToolName(spec.name);
  return {
    name: connectorToolName,
    description: `YouTube (${spec.category}): ${spec.description}`,
    permission: readOnly ? 'auto' : 'ask',
    readOnlySafe: readOnly,
    parameters: whatsappParameters(spec),
    async execute(args) {
      const res = await callYouTubeTool(spec.name, args);
      if (!res.ok) return err(res.error || 'The YouTube tool failed.', res.code || 'CONNECTOR_TOOL_FAILED');
      return ok(res.data);
    },
  };
});

const GMAIL_TOOLS: ToolDef[] = loadGmailToolSpecs().map((spec) => {
  const readOnly = READ_ONLY_GMAIL_TOOLS.has(spec.name);
  const connectorToolName = gmailToolName(spec.name);
  return {
    name: connectorToolName,
    description: `Gmail (${spec.category}): ${spec.description}`,
    permission: readOnly ? 'auto' : 'ask',
    readOnlySafe: readOnly,
    parameters: whatsappParameters(spec),
    async execute(args) {
      const res = await callGmailTool(spec.name, args);
      if (!res.ok) return err(res.error || 'The Gmail tool failed.', res.code || 'CONNECTOR_TOOL_FAILED');
      return ok(res.data);
    },
  };
});

const BUILTIN_TOOLS: ToolDef[] = [
  ...WHATSAPP_TOOLS,
  ...YOUTUBE_TOOLS,
  ...GMAIL_TOOLS,
  readFileTool,
  writeFileTool,
  editFileTool,
  listTool,
  searchTool,
  sendFileTool,
  bashTool,
  terminalTool,
  websearchTool,
  webfetchTool,
  todoTool,
  askUserQuestionTool,
  planModeTool,
  memoryTool,
  loadSkillTool,
  viewImageTool,
  generateImageTool,
  githubTool,
  githubWriteTool,
  taskTool,
  messageParentTool,
  manageMcpTool,
];

export const ALL_TOOLS: ToolDef[] = [...BUILTIN_TOOLS];
export const TOOLS_BY_NAME = new Map(ALL_TOOLS.map((t) => [t.name, t]));

// MCP tools are registered dynamically by mcp.ts whenever servers connect or disconnect.
setMcpToolRegistrar((mcpTools) => {
  for (let i = ALL_TOOLS.length - 1; i >= 0; i--) {
    const name = ALL_TOOLS[i].name;
    if (name.startsWith('mcp__')) {
      TOOLS_BY_NAME.delete(name);
      ALL_TOOLS.splice(i, 1);
    }
  }
  for (const tool of mcpTools) {
    TOOLS_BY_NAME.set(tool.name, tool);
    ALL_TOOLS.push(tool);
  }
});

/** Tools blocked in read-only modes. */
export function readOnlyBlockReason(toolName: string, args: Record<string, unknown>, mode: AgentMode): string | null {
  if (mode === 'BUILD') return null;
  const modeLabel = mode === 'PLAN' ? 'PLAN' : 'ASK';
  if (toolName === 'writeFile' || toolName === 'editFile' || toolName === 'Bash' || toolName === 'terminal') {
    return `${modeLabel} mode is read-only: ${toolName} is blocked. Do not try to call it.`;
  }
  if (toolName === 'planMode' && mode === 'ASK' && str(args.action) !== undefined) {
    return 'MODE_SWITCH_BLOCKED: plan mode can only be switched by the user in ASK mode.';
  }
  if (toolName === 'memory') {
    const action = str(args.action, 'list').toLowerCase();
    if (!['list', 'read'].includes(action)) return `${modeLabel} mode is read-only: memory ${action} is blocked.`;
  }
  if (toolName === 'githubWrite' || toolName === 'generateImage') {
    return `${modeLabel} mode is read-only: ${toolName} is blocked. Do not try to call it.`;
  }
  if (toolName === 'task') {
    const action = str(args.action, 'create').toLowerCase() || 'create';
    if (!['list', 'read'].includes(action)) return `${modeLabel} mode is read-only: task ${action} is blocked.`;
  }
  if (toolName === 'manageMcp' && str(args.action).toLowerCase() !== 'list') {
    return `${modeLabel} mode is read-only: manageMcp ${str(args.action)} is blocked. Only list is allowed.`;
  }
  if (toolName.startsWith('mcp__')) {
    return `${modeLabel} mode is read-only: MCP tools are blocked because their side effects are unknown.`;
  }
  if (toolName.startsWith('whatsapp_')) {
    const connectorTool = TOOLS_BY_NAME.get(toolName);
    if (!connectorTool?.readOnlySafe) {
      return `${modeLabel} mode is read-only: ${toolName} changes the WhatsApp account and is blocked. Read-only WhatsApp tools still work.`;
    }
  }
  if (toolName.startsWith('youtube_')) {
    const connectorTool = TOOLS_BY_NAME.get(toolName);
    if (!connectorTool?.readOnlySafe) {
      return `${modeLabel} mode is read-only: ${toolName} changes the YouTube channel and is blocked. Read-only YouTube tools still work.`;
    }
  }
  if (toolName.startsWith('gmail_')) {
    const connectorTool = TOOLS_BY_NAME.get(toolName);
    if (!connectorTool?.readOnlySafe) {
      return `${modeLabel} mode is read-only: ${toolName} changes the Gmail mailbox and is blocked. Read-only Gmail tools still work.`;
    }
  }
  return null;
}

/** Permission rule matching, using opencode-style compact rules: `Bash(git status)`, `writeFile`. */
export function ruleMatches(rule: string, toolName: string, args: Record<string, unknown>): boolean {
  const paren = rule.indexOf('(');
  let ruleTool = rule;
  let pattern = '*';
  if (paren >= 0 && rule.endsWith(')')) {
    ruleTool = rule.slice(0, paren);
    pattern = rule.slice(paren + 1, -1);
  }
  if (ruleTool !== toolName) return false;
  if (!pattern || pattern === '*') return true;
  if (toolName === 'Bash') {
    const command = str(args.command).trim().replace(/\s+/g, ' ');
    const patternTokens = pattern.trim().split(/\s+/);
    const commandTokens = command.split(/\s+/);
    if (commandTokens.length < patternTokens.length) return false;
    return patternTokens.every((t, i) => t === commandTokens[i]);
  }
  return pattern === str(args.path) || pattern === '*';
}

export function isAlwaysAllowed(config: ProviderConfig[] | VymeConfig, toolName: string, args: Record<string, unknown>): boolean {
  const cfg = Array.isArray(config) ? null : (config as VymeConfig);
  if (!cfg) return false;
  return (cfg.permissions.allow || []).some((rule) => ruleMatches(rule, toolName, args));
}

export function isDenied(cfg: VymeConfig, toolName: string, args: Record<string, unknown>): string | null {
  for (const rule of cfg.permissions.deny || []) {
    if (ruleMatches(rule, toolName, args)) return rule;
  }
  return null;
}

export function buildToolDefs(selected: string[] | null = null): { name: string; description: string; parameters: Record<string, unknown> }[] {
  const defs = ALL_TOOLS.filter((t) => !selected || selected.includes(t.name));
  return defs.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
}

export function catalogWithAvailability(): (Record<string, unknown> & { available: boolean })[] {
  // ASSETS_DIR is dist/assets in a built package and server/assets in dev.
  const catalogFile = path.join(ASSETS_DIR, 'tools_catalog.json');
  let catalog: Record<string, unknown>[] = [];
  try {
    catalog = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
  } catch {
    catalog = [];
  }
  const connectorCatalog = loadWhatsAppToolSpecs().map((spec) => {
    const name = whatsappToolName(spec.name);
    const readOnly = READ_ONLY_WHATSAPP_TOOLS.has(spec.name);
    return {
      name,
      title: `WhatsApp: ${spec.name.replace(/_/g, ' ')}`,
      description: `${spec.description} Built-in WhatsApp connector (${spec.category}).`,
      category: 'connectors',
      permission: readOnly ? 'auto' : 'ask',
      parameters: spec.parameters,
    };
  });
  const youtubeCatalog = loadYouTubeToolSpecs().map((spec) => {
    const name = youtubeToolName(spec.name);
    const readOnly = READ_ONLY_YOUTUBE_TOOLS.has(spec.name);
    return {
      name,
      title: `YouTube: ${spec.name.replace(/_/g, ' ')}`,
      description: `${spec.description} Built-in YouTube connector (${spec.category}).`,
      category: 'connectors',
      permission: readOnly ? 'auto' : 'ask',
      parameters: spec.parameters,
    };
  });
  const gmailCatalog = loadGmailToolSpecs().map((spec) => {
    const name = gmailToolName(spec.name);
    const readOnly = READ_ONLY_GMAIL_TOOLS.has(spec.name);
    return {
      name,
      title: `Gmail: ${spec.name.replace(/_/g, ' ')}`,
      description: `${spec.description} Built-in Gmail connector (${spec.category}).`,
      category: 'connectors',
      permission: readOnly ? 'auto' : 'ask',
      parameters: spec.parameters,
    };
  });
  return [...catalog, ...connectorCatalog, ...youtubeCatalog, ...gmailCatalog].map((entry) => ({
    ...entry,
    available: TOOLS_BY_NAME.has(String(entry.name)),
  }));
}

export { VYME_DIR };
