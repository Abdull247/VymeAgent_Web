import { useMemo, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  Copy,
  Eye,
  FileText,
  FolderTree,
  Github,
  Globe,
  Image as ImageIcon,
  ListChecks,
  Mail,
  Map as MapIcon,
  MessageCircle,
  MessageCircleQuestion,
  Paperclip,
  PencilLine,
  Plug,
  Search,
  Send,
  Terminal,
  Users,
  Wrench,
  Youtube,
} from 'lucide-react';
import type { DiffHunk, ToolMessage } from '@shared/types';
import { cn, baseName, dirName } from '../lib/utils';
import { Collapse } from './ui';
import { AttachmentList } from './AttachmentList';
import { MediaViewer, type MediaItem } from './MediaViewer';

/** Paths of the images a `viewImage` call looks at, in the order the agent sent them. */
function viewedImagePaths(message: ToolMessage): string[] {
  if (message.toolName !== 'viewImage') return [];
  const raw = message.args?.images;
  if (!Array.isArray(raw)) return [];
  return raw.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
}

function imagePathSrc(filePath: string): string {
  return `/api/attachments/raw?path=${encodeURIComponent(filePath)}`;
}

/** Image strip above the Instruction block: shows the file the agent is looking at. */
function ViewedImages({ paths }: { paths: string[] }) {
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const items: MediaItem[] = paths.map((p, i) => ({ id: `view-${i}-${p}`, name: baseName(p), src: imagePathSrc(p), kind: 'image' }));
  return (
    <div>
      <div className="mb-1 font-interface text-[11px] font-medium uppercase tracking-wide text-[var(--vyme-muted)]">Image</div>
      <div className="no-scrollbar flex gap-2 overflow-x-auto">
        {items.map((item, index) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setViewerIndex(index)}
            className="relative h-[164px] w-[240px] shrink-0 overflow-hidden rounded-[14px] border border-white/10 bg-white/[0.04] transition active:scale-[0.99]"
          >
            <img src={item.src} alt={item.name} className="h-full w-full object-cover" draggable={false} loading="lazy" />
            <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-2 pt-5 pb-1.5 text-left font-interface text-[11px] text-white">
              {item.name}
            </span>
          </button>
        ))}
      </div>
      {viewerIndex != null && <MediaViewer items={items} startIndex={viewerIndex} onClose={() => setViewerIndex(null)} />}
    </div>
  );
}

export interface ParsedTransport {
  status?: string;
  data?: any;
  message?: string;
  code?: string;
}

export function parseTransport(raw: string): ParsedTransport | null {
  if (!raw) return null;
  const text = raw.trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    if (parsed && typeof parsed === 'object' && ('status' in parsed || 'data' in parsed || 'message' in parsed)) return parsed;
    return null;
  } catch {
    return null;
  }
}

export interface EditDiff {
  path: string;
  added: number;
  removed: number;
  hunks: DiffHunk[];
}

export function parseEditDiff(message: ToolMessage): EditDiff | null {
  if (message.isError || message.status !== 'done') return null;
  if (message.toolName !== 'editFile' && message.toolName !== 'writeFile') return null;
  const parsed = parseTransport(message.result);
  const data = parsed?.status === 'success' || parsed?.status === 'partial' ? parsed.data : null;
  if (!data || typeof data !== 'object') return null;
  const hunks: DiffHunk[] = [];
  if (Array.isArray(data.hunks)) {
    for (const h of data.hunks) {
      if (h && typeof h.diff === 'string') {
        hunks.push({ start_line: Number(h.start_line) || 1, added: Number(h.added) || 0, removed: Number(h.removed) || 0, diff: h.diff });
      }
    }
  } else if (typeof data.diff === 'string') {
    hunks.push({ start_line: Number(data.start_line) || 1, diff: data.diff });
  }
  if (hunks.length === 0) return null;
  return {
    path: String(data.path || (typeof message.args?.path === 'string' ? message.args.path : '')),
    added: Number(data.added_lines) || hunks.reduce((n, h) => n + (h.added || 0), 0),
    removed: Number(data.removed_lines) || hunks.reduce((n, h) => n + (h.removed || 0), 0),
    hunks,
  };
}

export function formatToolResult(raw: string): string {
  const parsed = parseTransport(raw);
  if (parsed) {
    if (parsed.status === 'error') return parsed.message || raw;
    const data = parsed.data;
    if (data == null) return parsed.message || '';
    if (typeof data === 'string') return data;
    if (typeof data === 'object') {
      if (typeof data.output === 'string') {
        const code = data.exit_code != null ? `\n\n[exit code: ${data.exit_code}]` : '';
        return `${data.output}${code}`.trim();
      }
      if (typeof data.content === 'string') return data.content;
      if (typeof data.stdout === 'string') return data.stdout;
      if (typeof data.text === 'string') return data.text;
      return JSON.stringify(data, null, 2);
    }
  }
  return raw;
}

export function extractFilePath(message: ToolMessage): string | null {
  const fromArgs = message.args && typeof message.args.path === 'string' ? message.args.path : null;
  if (message.toolName === 'writeFile' || message.toolName === 'editFile' || message.toolName === 'readFile') {
    const parsed = parseTransport(message.result);
    if (parsed?.data && typeof parsed.data.path === 'string') return parsed.data.path;
    return fromArgs;
  }
  return null;
}

function toolIcon(name: string): ReactNode {
  const p = { size: 16, strokeWidth: 1.8 };
  const lower = name.toLowerCase();
  if (lower.startsWith('mcp__')) return <Plug {...p} />;
  if (lower.startsWith('whatsapp_')) return <MessageCircle {...p} />;
  if (lower.startsWith('youtube_')) return <Youtube {...p} />;
  if (lower.startsWith('gmail_')) return <Mail {...p} />;
  switch (lower) {
    case 'writefile':
    case 'editfile':
      return <PencilLine {...p} />;
    case 'readfile':
      return <FileText {...p} />;
    case 'list':
      return <FolderTree {...p} />;
    case 'search':
    case 'websearch':
      return <Search {...p} />;
    case 'sendfile':
      return <Paperclip {...p} />;
    case 'bash':
    case 'terminal':
      return <Terminal {...p} />;
    case 'webfetch':
      return <Globe {...p} />;
    case 'todo':
      return <ListChecks {...p} />;
    case 'memory':
      return <Brain {...p} />;
    case 'loadskill':
      return <BookOpen {...p} />;
    case 'askuserquestion':
      return <MessageCircleQuestion {...p} />;
    case 'planmode':
      return <MapIcon {...p} />;
    case 'viewimage':
      return <Eye {...p} />;
    case 'generateimage':
      return <ImageIcon {...p} />;
    case 'task':
      return <Users {...p} />;
    case 'messageparent':
      return <Send {...p} />;
    case 'github':
    case 'githubwrite':
      return <Github {...p} />;
    case 'managemcp':
      return <Plug {...p} />;
    default:
      return <Wrench {...p} />;
  }
}

export function toolRunningLabel(name: string | null | undefined): string {
  const lower = (name || '').toLowerCase();
  if (lower.startsWith('mcp__')) return 'Calling MCP tool';
  if (lower.startsWith('whatsapp_')) return 'Using WhatsApp';
  if (lower.startsWith('youtube_')) return 'Using YouTube';
  if (lower.startsWith('gmail_')) return 'Using Gmail';
  switch (lower) {
    case 'writefile':
    case 'editfile':
      return 'Editing file';
    case 'readfile':
      return 'Reading file';
    case 'bash':
      return 'Running command';
    case 'terminal':
      return 'Using terminal';
    case 'search':
      return 'Searching code';
    case 'list':
      return 'Listing files';
    case 'websearch':
    case 'webfetch':
      return 'Searching the web';
    case 'todo':
      return 'Updating tasks';
    case 'generateimage':
      return 'Generating image';
    case 'viewimage':
      return 'Viewing image';
    case 'task':
      return 'Running subagent';
    case 'github':
      return 'Reading GitHub';
    case 'githubwrite':
      return 'Updating GitHub';
    case 'managemcp':
      return 'Managing MCP';
    default:
      return 'Thinking';
  }
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label="Copy"
      onClick={() => {
        navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
      className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--vyme-muted)] hover:bg-white/10 hover:text-white"
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

export function DiffView({ diff, startLine }: { diff: string; startLine: number }) {
  const lines = diff.split('\n');
  let lineNo = startLine;
  return (
    <div className="overflow-x-auto py-1 font-mono-code text-[12.5px] leading-[1.6]">
      {lines.map((line, i) => {
        const isAdd = line.startsWith('+');
        const isDel = line.startsWith('-');
        const isHunk = line.startsWith('@@');
        const content = isAdd || isDel || line.startsWith(' ') ? line.slice(1) : line;
        const currentNo = isDel ? null : lineNo++;
        if (isHunk) {
          return (
            <div key={i} className="bg-white/[0.04] px-3 py-0.5 text-[11px] text-[var(--vyme-muted)]">
              {line}
            </div>
          );
        }
        return (
          <div
            key={i}
            className={cn(
              'flex min-w-max whitespace-pre pr-3',
              isAdd && 'bg-[var(--vyme-diff-add-bg)]',
              isDel && 'bg-[var(--vyme-diff-remove-bg)]',
            )}
          >
            <span className="w-10 shrink-0 select-none pr-2 text-right text-[11px] text-[var(--vyme-subtle)]">{currentNo ?? ''}</span>
            <span className={cn('w-4 shrink-0 select-none', isAdd ? 'text-[var(--vyme-diff-add)]' : isDel ? 'text-[var(--vyme-diff-remove)]' : 'text-transparent')}>
              {isAdd ? '+' : isDel ? '-' : ' '}
            </span>
            <span className={cn(isAdd ? 'text-[#a7f3c0]' : isDel ? 'text-[#fca5a5]' : 'text-[var(--vyme-text-2)]')}>{content || ' '}</span>
          </div>
        );
      })}
    </div>
  );
}

function ToolSection({ label, content }: { label: string; content: string }) {
  return (
    <div>
      <div className="mb-1 font-interface text-[11px] font-medium uppercase tracking-wide text-[var(--vyme-muted)]">{label}</div>
      <div className="max-h-[320px] overflow-auto rounded-[8px] bg-white/[0.045] px-3 py-2 font-mono-code text-[12px] leading-[1.55] whitespace-pre-wrap break-words text-[var(--vyme-text-2)]">
        {content}
      </div>
    </div>
  );
}

function formatArgsText(args: Record<string, unknown>): string {
  const entries = Object.entries(args || {});
  if (entries.length === 0) return '';
  return entries
    .map(([k, v]) => {
      const value = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
      return `${k}: ${value}`;
    })
    .join('\n');
}

function argHint(args: Record<string, unknown>): string | null {
  if (!args) return null;
  const preferred = ['command', 'cmd', 'path', 'file_path', 'file', 'query', 'pattern', 'url', 'name', 'skill_name', 'jid', 'phone', 'video_id', 'playlist_id', 'message_id', 'draft_id', 'label_id', 'thread_id', 'title'];
  for (const key of preferred) {
    if (args[key] != null) {
      const v = typeof args[key] === 'string' ? (args[key] as string) : JSON.stringify(args[key]);
      return v.replace(/\s+/g, ' ').trim() || null;
    }
  }
  const first = Object.values(args)[0];
  if (first == null) return null;
  return String(typeof first === 'string' ? first : JSON.stringify(first)).slice(0, 120);
}

export function ToolRow({ message }: { message: ToolMessage }) {
  const running = message.status === 'running';
  const [override, setOverride] = useState<boolean | null>(null);
  const expanded = override ?? running;
  const edit = useMemo(() => parseEditDiff(message), [message]);
  const resultText = useMemo(() => (running ? '' : formatToolResult(message.result)), [running, message.result]);
  const argsText = useMemo(() => formatArgsText(message.args || {}), [message.args]);
  const hint = useMemo(() => argHint(message.args || {}), [message.args]);
  const filePath = useMemo(() => (edit ? edit.path : extractFilePath(message)), [edit, message]);
  const viewed = useMemo(() => viewedImagePaths(message), [message]);
  const hasBody =
    running || Boolean(edit) || Boolean(resultText) || Boolean(argsText) || Boolean(message.attachments?.length) || viewed.length > 0;
  const displayLabel = running ? toolRunningLabel(message.toolName) : message.toolName;

  const dir = filePath ? dirName(filePath) : '';
  const file = filePath ? baseName(filePath) : '';
  const shownHint = hint && !filePath ? hint : null;

  return (
    <div className="w-full">
      <button
        type="button"
        disabled={!hasBody}
        onClick={() => setOverride(!expanded)}
        className="flex min-h-[36px] w-full items-center gap-3 px-4 py-1 text-left disabled:cursor-default"
      >
        <span
          className={cn(
            'flex h-4 w-4 shrink-0 items-center justify-center',
            message.isError ? 'text-[var(--vyme-red)]' : message.status === 'denied' ? 'text-[var(--vyme-muted)]' : 'text-[var(--vyme-blue)]',
          )}
        >
          {message.status === 'denied' && !running ? <AlertCircle size={16} strokeWidth={1.8} /> : toolIcon(message.toolName)}
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
          <span
            className={cn(
              'shrink-0 text-[15px] text-[var(--vyme-text)]',
              running && 'ripple-text',
              message.status === 'denied' && !running && 'text-[var(--vyme-muted)] line-through decoration-white/25',
            )}
          >
            {displayLabel}
          </span>
          {filePath && !running && (
            <>
              {dir && <span className="shrink truncate font-mono-app text-[11px] text-[var(--vyme-muted)]">{dir}</span>}
              <span className="shrink-0 font-mono-app text-[11px] text-[var(--vyme-text-2)]">{file}</span>
            </>
          )}
          {shownHint && !running && (
            <span className="truncate font-mono-app text-[11px] text-[var(--vyme-muted)]">{shownHint}</span>
          )}
          {running && shownHint && <span className="truncate font-mono-app text-[11px] text-[var(--vyme-muted)]">{shownHint}</span>}
        </span>
        {edit && !running && (
          <span className="flex shrink-0 items-center gap-1.5 font-mono-app text-[12px]">
            {edit.added > 0 && <span className="text-[var(--vyme-diff-add)]">+{edit.added}</span>}
            {edit.removed > 0 && <span className="text-[var(--vyme-diff-remove)]">-{edit.removed}</span>}
          </span>
        )}
        {hasBody && (
          <span className="shrink-0 text-[var(--vyme-muted)]">
            <ChevronDown size={18} className={cn('transition-transform duration-[200ms]', expanded && 'rotate-180')} />
          </span>
        )}
      </button>

      <Collapse open={expanded && hasBody}>
        <div className="px-4 pb-3">
          {viewed.length > 0 && (
            <div className="pb-2">
              <ViewedImages paths={viewed} />
            </div>
          )}
          {running ? (
            <>
              {message.liveOutput ? (
                <div className="max-h-[260px] overflow-auto rounded-[8px] border border-[var(--vyme-border)] bg-[#151515] px-3 py-2 font-mono-code text-[12px] leading-[1.55] whitespace-pre-wrap text-[var(--vyme-text-2)]">
                  {message.liveOutput.slice(-4000)}
                </div>
              ) : (
                <div className="flex items-center gap-2 py-1 text-[13px] text-[var(--vyme-muted)]">
                  <span className="inline-flex gap-1">
                    <span className="typing-dot inline-block h-1 w-1 rounded-full bg-white/70" />
                    <span className="typing-dot inline-block h-1 w-1 rounded-full bg-white/70" />
                    <span className="typing-dot inline-block h-1 w-1 rounded-full bg-white/70" />
                  </span>
                  {displayLabel}…
                </div>
              )}
            </>
          ) : edit ? (
            <div className="overflow-hidden rounded-[10px] border border-[var(--vyme-border)] bg-[#161616]">
              <div className="flex h-9 items-center justify-between border-b border-[var(--vyme-border)] pr-2 pl-3">
                <span className="truncate font-mono-app text-[11px] text-[var(--vyme-muted)]">{edit.path}</span>
                <CopyButton text={edit.hunks.map((h) => h.diff).join('\n')} />
              </div>
              <div className="max-h-[420px] overflow-auto">
                {edit.hunks.map((h, i) => (
                  <DiffView key={i} diff={h.diff} startLine={h.start_line} />
                ))}
              </div>
              <div className="border-t border-[var(--vyme-border)] px-3 py-1.5 font-interface text-[11px] text-[var(--vyme-muted)]">
                +{edit.added} −{edit.removed} · {edit.path ? 1 : 0} files
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {argsText && <ToolSection label="Instruction" content={argsText} />}
              {resultText && <ToolSection label={message.isError ? 'Error' : 'Result'} content={resultText} />}
              {!argsText && !resultText && <div className="text-[13px] text-[var(--vyme-muted)]">No details</div>}
            </div>
          )}
        </div>
      </Collapse>

      {!running && message.attachments && message.attachments.length > 0 && (
        <div className="mt-2 px-4">
          <AttachmentList attachments={message.attachments} mediaTiles />
        </div>
      )}
    </div>
  );
}
