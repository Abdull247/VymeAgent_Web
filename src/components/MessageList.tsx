import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Atom,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Construction,
  Database,
  Layers,
  MoreHorizontal,
  Pencil,
  Square,
  StopCircle,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AssistantMessage,
  Attachment,
  ChatSession,
  CompactionMessage,
  StoredMessage,
  StreamState,
  ToolMessage,
  UserMessage,
} from '@shared/types';
import { Markdown } from './Markdown';
import { ToolRow, toolRunningLabel } from './ToolRow';
import { cn, clockTime, formatDuration, formatTaskDuration, formatTokenCount } from '../lib/utils';
import { Collapse, ConfirmDialog, Sheet } from './ui';
import { useStore } from '../store';

interface Turn {
  key: string;
  user?: UserMessage;
  items: StoredMessage[];
  startAt: number;
  endAt: number;
}

function buildTurns(messages: StoredMessage[]): Turn[] {
  const turns: Turn[] = [];
  let current: Turn | null = null;
  for (const m of messages) {
    if (m.role === 'user') {
      if (current) turns.push(current);
      current = { key: m.id, user: m, items: [], startAt: m.createdAt, endAt: m.createdAt };
    } else {
      if (!current) {
        current = { key: `turn_${m.id}`, items: [], startAt: m.createdAt, endAt: m.createdAt };
      }
      current.items.push(m);
      current.endAt = Math.max(current.endAt, m.createdAt);
    }
  }
  if (current) turns.push(current);
  return turns;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(t);
  }, [active]);
  return now;
}

function TypingDots({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1', className)}>
      <span className="typing-dot inline-block h-1 w-1 rounded-full bg-white/75" />
      <span className="typing-dot inline-block h-1 w-1 rounded-full bg-white/75" />
      <span className="typing-dot inline-block h-1 w-1 rounded-full bg-white/75" />
    </span>
  );
}

interface TurnMeta {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  anchor?: AssistantMessage;
}

function getTurnMeta(turn: Turn): TurnMeta {
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let anchor: AssistantMessage | undefined;
  for (const m of turn.items) {
    if (m.role !== 'assistant') continue;
    inputTokens += m.inputTokens || 0;
    outputTokens += m.outputTokens || 0;
    cachedInputTokens += m.cachedInputTokens || 0;
    if (m.content && m.content.trim()) anchor = m;
  }
  return { inputTokens, outputTokens, cachedInputTokens, anchor };
}

/** Meta row under the model reply: tokens, cache hit, duration, Copy and More options (same as the mobile app). */
function AssistantMetaRow({
  message,
  meta,
  durationMs,
  showActions,
  onEdit,
  onDelete,
}: {
  message: AssistantMessage;
  meta: TurnMeta;
  durationMs?: number;
  showActions?: boolean;
  onEdit?: (message: AssistantMessage) => void;
  onDelete?: (message: AssistantMessage) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  const tokenStats = meta.inputTokens > 0 || meta.outputTokens > 0 ? `↑${formatTokenCount(meta.inputTokens)} ↓${formatTokenCount(meta.outputTokens)}` : null;
  const cacheRate =
    meta.inputTokens > 0 && meta.cachedInputTokens > 0 ? `${Math.min(100, Math.round((meta.cachedInputTokens * 100) / meta.inputTokens))}%` : null;
  const durationText = durationMs != null && durationMs > 0 ? formatTaskDuration(durationMs) : null;
  const hasMeta = Boolean(tokenStats || cacheRate || durationText);
  if (!hasMeta && !showActions) return null;

  const copyText = () => {
    navigator.clipboard?.writeText(message.content).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
      setMenuOpen(false);
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-4 pt-1 pb-0.5 font-mono-app text-[11px] text-[var(--vyme-muted)]">
      {tokenStats && <span>{tokenStats}</span>}
      {cacheRate && (
        <span className="flex items-center gap-1" title={`Cache hit rate ${cacheRate}`}>
          <Database size={11} />
          {cacheRate}
        </span>
      )}
      {durationText && (
        <span className="flex items-center gap-1" title={`Task duration ${durationText}`}>
          <Clock size={11} />
          {durationText}
        </span>
      )}
      {showActions && message.content && (
        <button
          type="button"
          aria-label="Copy"
          title="Copy"
          onClick={copyText}
          className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--vyme-muted)] transition hover:bg-white/10 hover:text-[var(--vyme-text)]"
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
      )}
      {showActions && (
        <div className="relative" ref={menuRef}>
          <button
            type="button"
            aria-label="More options"
            title="More options"
            onClick={() => setMenuOpen((v) => !v)}
            className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--vyme-muted)] transition hover:bg-white/10 hover:text-[var(--vyme-text)]"
          >
            <MoreHorizontal size={14} />
          </button>
          {menuOpen && (
            <div className="absolute bottom-[calc(100%+4px)] left-0 z-30 w-[176px] overflow-hidden rounded-[12px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] py-1 shadow-2xl animate-pop">
              {onEdit && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onEdit(message);
                  }}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left font-sans-app text-[14px] text-[var(--vyme-text)] transition hover:bg-white/[0.06]"
                >
                  <Pencil size={14} /> Edit message
                </button>
              )}
              {message.content && (
                <button
                  type="button"
                  onClick={copyText}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left font-sans-app text-[14px] text-[var(--vyme-text)] transition hover:bg-white/[0.06]"
                >
                  <Copy size={14} /> Copy text
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onDelete(message);
                  }}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left font-sans-app text-[14px] text-[#f87171] transition hover:bg-[#f87171]/10"
                >
                  <Trash2 size={14} /> Delete message
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function UserBubble({ message }: { message: UserMessage }) {
  const [actionsOpen, setActionsOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const textRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Same as the mobile bubble: messages longer than 8 lines collapse behind a fade + "Show more".
  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    const check = () => setOverflowing(el.scrollHeight > 8 * 20 + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [message.content]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  const copyText = () => {
    navigator.clipboard?.writeText(message.content).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
      setMenuOpen(false);
    });
  };

  return (
    <div className="flex flex-col items-end gap-1 px-4 pt-3">
      <div
        role="button"
        tabIndex={0}
        aria-label="Message options"
        onClick={() => {
          setMenuOpen(false);
          setActionsOpen((v) => !v);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setActionsOpen((v) => !v);
          }
        }}
        className="max-w-[88%] cursor-pointer rounded-[26px] bg-[var(--vyme-bubble)] px-4 py-3 font-sans-app text-[16px] leading-[20px] text-[var(--vyme-bubble-fg)] shadow-sm transition-shadow active:brightness-[0.98]"
      >
        <div className="relative">
          <div
            ref={textRef}
            className={cn('selectable whitespace-pre-wrap break-words', overflowing && !expanded && 'max-h-[160px] overflow-hidden')}
          >
            {message.content}
          </div>
          {overflowing && !expanded && (
            <div
              className="pointer-events-none absolute inset-x-0 bottom-0 h-10"
              style={{ background: 'linear-gradient(to bottom, transparent, var(--vyme-bubble))' }}
            />
          )}
        </div>
        {message.images && message.images.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2" onClick={(e) => e.stopPropagation()}>
            {message.images.map((img) => (
              <ImageThumb key={img.id} attachment={img} />
            ))}
          </div>
        )}
        {overflowing && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((v) => !v);
            }}
            className="mt-1 block w-full rounded-[12px] py-0.5 text-left font-sans-app text-[14px] font-semibold text-[var(--vyme-bubble-fg)]/70 transition hover:text-[var(--vyme-bubble-fg)]"
          >
            {expanded ? 'Show less' : 'Show more'}
          </button>
        )}
      </div>

      {/* Action row slides open under the bubble when the bubble is tapped. */}
      <div className={cn('grid transition-[grid-template-rows] duration-[250ms] ease-out', actionsOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}>
        <div className="min-h-0 overflow-hidden">
          <div
            className={cn(
              'flex items-center justify-end gap-1 pr-1 transition-opacity duration-[200ms]',
              actionsOpen ? 'opacity-100 delay-100' : 'opacity-0',
            )}
          >
            <span className="px-1 font-mono-app text-[11px] text-[var(--vyme-subtle)]">{clockTime(message.createdAt)}</span>
            {message.content && (
              <button
                type="button"
                aria-label="Copy"
                onClick={copyText}
                className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--vyme-muted)] hover:bg-white/10 hover:text-[var(--vyme-text)]"
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
              </button>
            )}
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                aria-label="More options"
                onClick={() => setMenuOpen((v) => !v)}
                className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--vyme-muted)] hover:bg-white/10 hover:text-[var(--vyme-text)]"
              >
                <MoreHorizontal size={15} />
              </button>
              {menuOpen && (
                <div className="absolute right-0 top-[calc(100%+4px)] z-30 w-[170px] overflow-hidden rounded-[12px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] py-1 shadow-2xl animate-pop">
                  <button
                    type="button"
                    onClick={copyText}
                    className="flex w-full items-center gap-2 px-3.5 py-2 text-left font-sans-app text-[14px] text-[var(--vyme-text)] transition hover:bg-white/[0.06]"
                  >
                    <Copy size={14} /> Copy message
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActionsOpen(false);
                      setMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 px-3.5 py-2 text-left font-sans-app text-[14px] text-[var(--vyme-text)] transition hover:bg-white/[0.06]"
                  >
                    <X size={14} /> Hide options
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function ImageThumb({ attachment }: { attachment: Attachment }) {
  const [open, setOpen] = useState(false);
  if (!attachment.dataUrl) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="overflow-hidden rounded-xl border border-white/10">
        <img src={attachment.dataUrl} alt={attachment.name} className="h-24 w-24 object-cover" />
      </button>
      {open && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/85 p-6" onClick={() => setOpen(false)}>
          <img src={attachment.dataUrl} alt={attachment.name} className="max-h-full max-w-full rounded-xl object-contain" />
        </div>
      )}
    </>
  );
}

function ThoughtRow({ reasoning, durationMs, live }: { reasoning: string; durationMs?: number; live?: boolean }) {
  const [open, setOpen] = useState(false);
  const seconds = durationMs != null ? Math.max(0.1, durationMs / 1000) : null;
  const text = live ? 'Thinking' : seconds != null ? `Thought for ${seconds < 1 ? seconds.toFixed(1) : Math.round(seconds)}s` : 'Thought';
  return (
    <div className="px-4">
      <button type="button" onClick={() => setOpen(!open)} className="flex min-h-[32px] items-center gap-2 text-left">
        <Atom size={15} className={cn('text-[var(--vyme-muted)]', live && 'animate-spin [animation-duration:3s]')} />
        <span className={cn('font-interface text-[14px] text-[var(--vyme-muted)]', live && 'ripple-text')}>{live ? 'Thinking' : text}</span>
        {live && <TypingDots />}
        {!live && <ChevronRight size={14} className={cn('text-[var(--vyme-muted)] transition-transform', open && 'rotate-90')} />}
      </button>
      <Collapse open={open}>
        <div className="mb-1 ml-[7px] border-l-2 border-[var(--vyme-border)] pl-3 text-[14px] leading-relaxed whitespace-pre-wrap text-[var(--vyme-muted)] font-sans-app">
          {reasoning}
        </div>
      </Collapse>
    </div>
  );
}

function ErrorBubble({ message, title = 'Request failed' }: { message: string; title?: string }) {
  return (
    <div className="mx-4 my-2 rounded-[12px] border border-[#f87171]/30 bg-[#f87171]/[0.08] px-3.5 py-3">
      <div className="flex items-center gap-2 font-interface text-[13px] font-medium text-[#fca5a5]">
        <AlertCircle size={15} />
        {title}
      </div>
      <div className="mt-1.5 font-sans-app text-[14px] leading-relaxed break-words text-[#fecaca]">{message}</div>
    </div>
  );
}

function CompactionCard({ message }: { message: CompactionMessage }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="px-4 py-1.5">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 rounded-[10px] border border-[var(--vyme-border)] bg-white/[0.03] px-3 py-2 text-left"
      >
        <Layers size={15} className="text-[var(--vyme-blue)]" />
        <span className="flex-1 font-interface text-[13px] text-[var(--vyme-text-2)]">Context compacted · earlier messages summarized</span>
        {open ? <ChevronDown size={15} className="text-[var(--vyme-muted)]" /> : <ChevronRight size={15} className="text-[var(--vyme-muted)]" />}
      </button>
      {open && (
        <div className="mt-1.5 rounded-[10px] bg-white/[0.03] px-3 py-2 font-sans-app text-[13px] leading-relaxed whitespace-pre-wrap text-[var(--vyme-muted)]">
          {message.content}
        </div>
      )}
    </div>
  );
}

function ToolGroup({ tools }: { tools: ToolMessage[] }) {
  const anyRunning = tools.some((t) => t.status === 'running');
  const [override, setOverride] = useState<boolean | null>(null);
  const expanded = override ?? anyRunning;
  return (
    <div>
      <button type="button" onClick={() => setOverride(!expanded)} className="flex min-h-[36px] w-full items-center gap-3 px-4 py-1 text-left">
        <Construction size={16} strokeWidth={1.8} className={cn('shrink-0 text-[var(--vyme-blue)]', anyRunning && 'animate-pulse')} />
        <span className={cn('flex-1 text-[15px] text-[var(--vyme-text)]', anyRunning && 'ripple-text')}>{tools.length} tool calls</span>
        <ChevronDown size={18} className={cn('text-[var(--vyme-muted)] transition-transform duration-[200ms]', expanded && 'rotate-180')} />
      </button>
      <Collapse open={expanded}>
        <div>
          {tools.map((t) => (
            <ToolRow key={t.id} message={t} />
          ))}
        </div>
      </Collapse>
    </div>
  );
}

interface MessageListProps {
  session: ChatSession;
  messages: StoredMessage[];
  running: boolean;
  streaming?: StreamState;
  retry?: { attempt: number; maxRetries: number; error: string };
  compaction?: { status: 'started' | 'done' | 'failed'; message?: string };
  localError?: string;
}

export const MessageList = memo(function MessageList({
  session,
  messages,
  running,
  streaming,
  retry,
  compaction,
  localError,
}: MessageListProps) {
  const turns = useMemo(() => buildTurns(messages), [messages]);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const now = useNow(running);
  const lastTurn = turns[turns.length - 1];
  const isChat = session.appMode === 'CHAT';
  const editMessage = useStore((s) => s.editMessage);
  const deleteMessage = useStore((s) => s.deleteMessage);
  const [editTarget, setEditTarget] = useState<AssistantMessage | null>(null);
  const [editText, setEditText] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<AssistantMessage | null>(null);

  const openEdit = (message: AssistantMessage) => {
    setEditText(message.content);
    setEditTarget(message);
  };

  // Reset manual turn overrides for a fresh turn list length change is handled by keys.
  const streamingActive = Boolean(streaming);
  const thinking = streaming?.preparingTool ? toolRunningLabel(streaming.preparingTool) : 'Thinking';

  return (
    <div className="mx-auto w-full max-w-[780px] pb-4">
      {turns.map((turn, turnIndex) => {
        const isLast = turnIndex === turns.length - 1;
        const turnRunning = running && isLast;
        const turnFinished = !isLast || !running;
        const duration = Math.max(0, (turnRunning ? now : turn.endAt) - turn.startAt);
        const meta = getTurnMeta(turn);
        const anchorId = meta.anchor?.id;
        const hasAssistantWork = turn.items.length > 0;
        const manual = overrides[turn.key];
        const expanded = isChat || !hasAssistantWork ? true : manual ?? turnRunning;
        const finalAssistant = [...turn.items].reverse().find((m): m is AssistantMessage => m.role === 'assistant');
        const showStreaming = isLast && streamingActive;
        const showStreamingHere = isLast && (running || streamingActive || retry || compaction?.status === 'started');

        const toggle = () => {
          if (isChat || !hasAssistantWork) return;
          setOverrides((prev) => ({ ...prev, [turn.key]: !expanded }));
        };

        return (
          <div key={turn.key} className="animate-fade-up">
            {turn.user && <UserBubble message={turn.user} />}

            {!isChat && hasAssistantWork && (
              <button type="button" onClick={toggle} className="flex items-center gap-1.5 px-4 py-2 text-left">
                <span className="font-interface text-[15px] text-[var(--vyme-muted)]">
                  {turnRunning ? 'Running' : `Completed in ${formatDuration(duration)}`}
                </span>
                {expanded ? (
                  <ChevronDown size={17} className="text-[#6f6d67]" />
                ) : (
                  <ChevronRight size={17} className="text-[#6f6d67]" />
                )}
              </button>
            )}

            {expanded ? (
              <div className="space-y-0.5">
                {(() => {
                  const nodes: React.ReactNode[] = [];
                  let pendingTools: ToolMessage[] = [];
                  const flushTools = (key: string) => {
                    if (pendingTools.length === 0) return;
                    if (pendingTools.length === 1) {
                      nodes.push(<ToolRow key={pendingTools[0].id} message={pendingTools[0]} />);
                    } else {
                      nodes.push(<ToolGroup key={`group_${key}`} tools={pendingTools} />);
                    }
                    pendingTools = [];
                  };
                  turn.items.forEach((m, idx) => {
                    if (m.role === 'tool') {
                      pendingTools.push(m);
                      return;
                    }
                    flushTools(`${turn.key}_${idx}`);
                    if (m.role === 'assistant') {
                      if (m.reasoning) {
                        nodes.push(<ThoughtRow key={`${m.id}_thought`} reasoning={m.reasoning} durationMs={m.reasoningMs} />);
                      }
                      if (m.content) {
                        nodes.push(
                          <div key={`${m.id}_text`} className="px-4 pt-1 pb-0">
                            <Markdown content={m.content} />
                          </div>,
                        );
                      }
                      if (m.error) {
                        nodes.push(<ErrorBubble key={`${m.id}_error`} message={m.error} />);
                      }
                      if (m.aborted) {
                        nodes.push(
                          <div key={`${m.id}_aborted`} className="flex items-center gap-2 px-4 py-1 font-interface text-[13px] text-[var(--vyme-muted)]">
                            <StopCircle size={14} /> Stopped
                          </div>,
                        );
                      }
                      if (m.id === anchorId && turnFinished && meta.anchor) {
                        nodes.push(
                          <AssistantMetaRow
                            key={`${m.id}_meta`}
                            message={meta.anchor}
                            meta={meta}
                            durationMs={duration}
                            showActions
                            onEdit={openEdit}
                            onDelete={setDeleteTarget}
                          />,
                        );
                      }
                      if (!m.content && !m.reasoning && !m.error && !m.toolCalls?.length && !m.aborted) {
                        // empty assistant message; skip
                      }
                    } else if (m.role === 'compaction') {
                      nodes.push(<CompactionCard key={m.id} message={m} />);
                    }
                  });
                  flushTools(`${turn.key}_end`);
                  return nodes;
                })()}
              </div>
            ) : (
              <div className="space-y-0.5">
                {finalAssistant && finalAssistant.role === 'assistant' && (
                  <>
                    {finalAssistant.content && (
                      <div className="px-4 pt-1.5">
                        <Markdown content={finalAssistant.content} />
                      </div>
                    )}
                    {finalAssistant.error && <ErrorBubble message={finalAssistant.error} />}
                    {turnFinished && meta.anchor && (
                      <AssistantMetaRow
                        message={meta.anchor}
                        meta={meta}
                        durationMs={duration}
                        showActions
                        onEdit={openEdit}
                        onDelete={setDeleteTarget}
                      />
                    )}
                  </>
                )}
                {!finalAssistant && hasAssistantWork && (
                  <div className="px-4 py-1 font-interface text-[13px] text-[var(--vyme-muted)]">Click to show details</div>
                )}
              </div>
            )}

            {showStreamingHere && (
              <div className="mt-0.5">
                {streaming?.reasoning && (
                  <div className="px-4 pt-1">
                    <button type="button" className="flex items-center gap-2 font-interface text-[14px] text-[var(--vyme-muted)]">
                      <Atom size={15} className="animate-spin [animation-duration:3s]" />
                      <span className="ripple-text">Thinking</span>
                      <TypingDots />
                    </button>
                  </div>
                )}
                {streaming?.content ? (
                  <div className="px-4 pt-1.5">
                    <Markdown content={streaming.content} className="streaming-md" />
                    {running && (
                      <div className="mt-1 flex items-center gap-2 font-interface text-[13px] text-[var(--vyme-muted)]">
                        <TypingDots />
                      </div>
                    )}
                  </div>
                ) : (
                  streaming && !streaming.reasoning && (
                    <div className="flex min-h-[40px] items-center gap-2 px-4">
                      <span className="ripple-text font-interface text-[14px]">{thinking}</span>
                      <TypingDots />
                    </div>
                  )
                )}
                {streaming?.reasoning && !streaming.content && null}
                {compaction?.status === 'started' && (
                  <div className="flex min-h-[40px] items-center gap-2 px-4">
                    <span className="ripple-text font-interface text-[14px]">Compressing context</span>
                    <TypingDots />
                  </div>
                )}
                {retry && (
                  <div className="px-4 py-1.5">
                    <div className="flex items-center gap-1.5 font-interface text-[13px] text-[#fca5a5]">
                      <AlertCircle size={14} />
                      {retry.error.length > 120 ? `${retry.error.slice(0, 120)}…` : retry.error}
                    </div>
                    <div className="mt-1 flex items-center gap-2 font-sans-app text-[13px] text-[var(--vyme-muted)]">
                      Retrying {retry.attempt}/{retry.maxRetries}
                      <TypingDots />
                    </div>
                  </div>
                )}
                {localError && <ErrorBubble message={localError} />}
              </div>
            )}
          </div>
        );
      })}
      {turns.length === 0 && (running || streamingActive || localError) && (
        <div>
          {streaming?.content && (
            <div className="px-4 pt-4">
              <Markdown content={streaming.content} />
            </div>
          )}
          {(running || streamingActive) && !streaming?.content && (
            <div className="flex min-h-[40px] items-center gap-2 px-4 pt-4">
              <span className="ripple-text font-interface text-[14px]">{thinking}</span>
              <TypingDots />
            </div>
          )}
          {compaction?.status === 'started' && (
            <div className="flex min-h-[40px] items-center gap-2 px-4 pt-4">
              <span className="ripple-text font-interface text-[14px]">Compressing context</span>
              <TypingDots />
            </div>
          )}
          {retry && (
            <div className="px-4 pt-3">
              <div className="flex items-center gap-1.5 font-interface text-[13px] text-[#fca5a5]">
                <AlertCircle size={14} />
                {retry.error.length > 120 ? `${retry.error.slice(0, 120)}…` : retry.error}
              </div>
              <div className="mt-1 flex items-center gap-2 font-sans-app text-[13px] text-[var(--vyme-muted)]">
                Retrying {retry.attempt}/{retry.maxRetries}
                <TypingDots />
              </div>
            </div>
          )}
          {localError && <ErrorBubble message={localError} />}
        </div>
      )}
      <div className="h-2" />

      <Sheet
        open={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title="Edit message"
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditTarget(null)} className="rounded-full px-4 py-2 text-[14px] text-[var(--vyme-text-2)] hover:bg-white/8">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                if (editTarget) void editMessage(session.id, editTarget.id, editText);
                setEditTarget(null);
              }}
              className="rounded-full bg-white px-4 py-2 text-[14px] font-medium text-black hover:bg-white/90"
            >
              Save
            </button>
          </div>
        }
      >
        <textarea
          autoFocus
          value={editText}
          onChange={(e) => setEditText(e.target.value)}
          spellCheck={false}
          className="h-[42vh] w-full resize-y rounded-[14px] border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-3 font-sans-app text-[15px] leading-relaxed text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)] focus:border-white/30"
        />
      </Sheet>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete message"
        message="Delete this reply? This cannot be undone."
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          const target = deleteTarget;
          setDeleteTarget(null);
          if (target) void deleteMessage(session.id, target.id);
        }}
      />
    </div>
  );
});

