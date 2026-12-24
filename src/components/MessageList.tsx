import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Atom,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Construction,
  Layers,
  Square,
  StopCircle,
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
import { cn, clockTime, formatDuration, formatTokenCount } from '../lib/utils';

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

function CopyIconButton({ text, className }: { text: string; className?: string }) {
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
      className={cn('flex h-6 w-6 items-center justify-center rounded-md text-[var(--vyme-muted)] hover:bg-white/10 hover:text-white', className)}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

function UserBubble({ message }: { message: UserMessage }) {
  return (
    <div className="group flex flex-col items-start gap-1 px-4 pt-3">
      <div className="max-w-[92%] rounded-[24px] bg-[var(--vyme-bubble)] px-4 py-3 text-[17px] leading-[1.45] text-[var(--vyme-bubble-fg)] font-sans-app whitespace-pre-wrap break-words">
        {message.content}
        {message.images && message.images.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {message.images.map((img) => (
              <ImageThumb key={img.id} attachment={img} />
            ))}
          </div>
        )}
      </div>
      <div className="flex items-center gap-1 px-2 opacity-0 transition-opacity group-hover:opacity-100">
        <span className="font-mono-app text-[11px] text-[var(--vyme-subtle)]">{clockTime(message.createdAt)}</span>
        {message.content && <CopyIconButton text={message.content} />}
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
      {open && (
        <div className="mb-1 ml-[7px] border-l-2 border-[var(--vyme-border)] pl-3 text-[14px] leading-relaxed whitespace-pre-wrap text-[var(--vyme-muted)] font-sans-app">
          {reasoning}
        </div>
      )}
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
      <button type="button" onClick={() => setOverride(!expanded)} className="flex min-h-[40px] w-full items-center gap-3 px-4 text-left">
        <Construction size={16} strokeWidth={1.8} className={cn('shrink-0 text-[var(--vyme-blue)]', anyRunning && 'animate-pulse')} />
        <span className={cn('flex-1 text-[15px] text-[var(--vyme-text)]', anyRunning && 'ripple-text')}>{tools.length} tool calls</span>
        {expanded ? <ChevronDown size={18} className="text-[var(--vyme-muted)]" /> : <ChevronRight size={18} className="text-[var(--vyme-muted)]" />}
      </button>
      {expanded && (
        <div className="animate-fade-in">
          {tools.map((t) => (
            <ToolRow key={t.id} message={t} />
          ))}
        </div>
      )}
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

  // Reset manual turn overrides for a fresh turn list length change is handled by keys.
  const streamingActive = Boolean(streaming);
  const thinking = streaming?.preparingTool ? toolRunningLabel(streaming.preparingTool) : 'Thinking';

  return (
    <div className="mx-auto w-full max-w-[780px] pb-4">
      {turns.map((turn, turnIndex) => {
        const isLast = turnIndex === turns.length - 1;
        const turnRunning = running && isLast;
        const duration = Math.max(0, (turnRunning ? now : turn.endAt) - turn.startAt);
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
                          <div key={`${m.id}_text`} className="group px-4 pt-1.5">
                            <Markdown content={m.content} />
                            <div className="mt-1 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                              <CopyIconButton text={m.content} />
                              {m.inputTokens || m.outputTokens ? (
                                <span className="font-mono-app text-[11px] text-[var(--vyme-muted)]">
                                  ↑{formatTokenCount(m.inputTokens || 0)} ↓{formatTokenCount(m.outputTokens || 0)}
                                </span>
                              ) : null}
                            </div>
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
    </div>
  );
});

