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
  MEMORY_DIR,
  TOOL_OUTPUT_DIR,
  VYME_DIR,
  appPathLabel,
  getWorkspace,
  resolveToolPath,
} from './config.js';
import { getSkill } from './prompts.js';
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
  description: 'Runs a one-shot shell command in the workspace and returns output synchronously. Use the terminal tool instead for long-running tasks.',
  permission: 'ask',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'Shell command to run' },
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
  args: { timeout?: unknown; elevate?: unknown },
  ctx: Pick<ToolContext, 'emitProgress' | 'signal'> & { toolCallId?: string },
  streamToolCallId?: string,
): Promise<ToolResultOut> {
  if (!command.trim()) return err('command is required', 'MISSING_COMMAND');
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
      cwd: getWorkspace(),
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
        const session = await createTerminalSession(`agent-${tabId}`, 120, 30, { cwd: getWorkspace() });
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
    const skill = getSkill(name);
    if (!skill) return err(`Skill not found: ${name}. It may not be installed in ~/.vyme/skills.`, 'SKILL_NOT_FOUND');
    return ok({ name: skill.name, description: skill.description, content: skill.body });
  },
};

export const ALL_TOOLS: ToolDef[] = [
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
];

export const TOOLS_BY_NAME = new Map(ALL_TOOLS.map((t) => [t.name, t]));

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
  const catalogFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'tools_catalog.json');
  let catalog: Record<string, unknown>[] = [];
  try {
    catalog = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
  } catch {
    catalog = [];
  }
  return catalog.map((entry) => ({
    ...entry,
    available: TOOLS_BY_NAME.has(String(entry.name)),
  }));
}

export { VYME_DIR };
