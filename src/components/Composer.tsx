import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  Cpu,
  Image as ImageIcon,
  Map as MapIcon,
  MessageSquare,
  Paperclip,
  Play,
  Plus,
  Square,
  X,
  Zap,
} from 'lucide-react';
import type { AgentMode, Attachment, ChatSession, ReasoningEffort } from '@shared/types';
import { useStore, activeProviderFor } from '../store';
import { cn } from '../lib/utils';
import { Sheet, Spinner } from './ui';
import { ModelLogo } from './ModelLogo';

interface SlashCommand {
  name: string;
  description: string;
}

const SLASH_COMMANDS: SlashCommand[] = [
  { name: 'compress', description: 'Manually compact this session context' },
  { name: 'init', description: 'Analyze the workspace codebase and generate or improve the AGENTS.md project rules' },
  { name: 'usage', description: 'View today and all-time call count, token usage and estimated cost' },
];

const MODES: { mode: AgentMode; label: string; icon: typeof Play }[] = [
  { mode: 'BUILD', label: 'Build', icon: Play },
  { mode: 'PLAN', label: 'Plan', icon: MapIcon },
  { mode: 'ASK', label: 'Ask', icon: MessageSquare },
];

const EFFORTS: { value: ReasoningEffort; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

interface ComposerProps {
  session: ChatSession;
  running: boolean;
  onOpenModel: () => void;
  onOpenFiles: () => void;
  modeBanner?: boolean;
}

export function Composer({ session, running, onOpenModel, onOpenFiles }: ComposerProps) {
  const config = useStore((s) => s.config);
  const sendMessage = useStore((s) => s.sendMessage);
  const abort = useStore((s) => s.abort);
  const uploadAttachment = useStore((s) => s.uploadAttachment);
  const setSessionMode = useStore((s) => s.setSessionMode);
  const patchSession = useStore((s) => s.patchSession);
  const showToast = useStore((s) => s.showToast);

  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const [showPlus, setShowPlus] = useState(false);
  const [reasoningOpen, setReasoningOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const [queued, setQueued] = useState<{ text: string; attachments: Attachment[] } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const plusWrapRef = useRef<HTMLDivElement>(null);

  const enterToSend = config?.settings.enterToSend ?? true;
  const modelInfo = activeProviderFor(config, session);
  const reasoningEffort: ReasoningEffort = session.reasoningEffort || 'medium';
  const hasPanel = useStore((s) =>
    s.permissions.some((p) => p.sessionId === session.id) ||
    s.questions.some((q) => q.sessionId === session.id) ||
    s.plans.some((p) => p.sessionId === session.id),
  );
  const hasProvider = useStore((s) => {
    const cfg = s.config;
    if (!cfg) return true;
    return cfg.providers.some((p) => p.isEnabled && (p.apiKey || (p.apiKeys && p.apiKeys.length > 0)) && p.models.length > 0);
  });

  // Mobile behavior: the bar is slim until the field is focused, grows to multiple lines, or has attachments.
  const expanded = focused || overflowing || attachments.length > 0;

  const showSlash = !running && text.startsWith('/') && !text.includes('\n') && !text.trim().includes(' ');
  const filteredCommands = showSlash
    ? text === '/'
      ? SLASH_COMMANDS
      : SLASH_COMMANDS.filter((c) => `/${c.name}`.startsWith(text))
    : [];

  // Send a queued message when the agent finishes.
  useEffect(() => {
    if (queued && !running) {
      const q = queued;
      setQueued(null);
      sendMessage(q.text, q.attachments);
    }
  }, [running, queued, sendMessage]);

  // Close the plus menu on outside click.
  useEffect(() => {
    if (!showPlus) return;
    const onClick = (e: MouseEvent) => {
      if (plusWrapRef.current && !plusWrapRef.current.contains(e.target as Node)) setShowPlus(false);
    };
    window.addEventListener('mousedown', onClick);
    return () => window.removeEventListener('mousedown', onClick);
  }, [showPlus]);

  // Auto-grow textarea up to 140px (same cap as the mobile app).
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.min(140, Math.max(44, el.scrollHeight));
    el.style.height = `${next}px`;
    setOverflowing(el.scrollHeight > 44);
  }, [text]);

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return;
    if (uploading > 0) {
      showToast('Wait for uploads to finish first.');
      return;
    }
    if (running) {
      if (queued) {
        showToast('A queued message is already waiting.');
        return;
      }
      setQueued({ text: trimmed, attachments });
      setText('');
      setAttachments([]);
      return;
    }
    sendMessage(trimmed, attachments);
    setText('');
    setAttachments([]);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter') {
      const sendCombo = enterToSend ? !e.shiftKey : e.metaKey || e.ctrlKey;
      if (sendCombo && !e.nativeEvent.isComposing) {
        e.preventDefault();
        submit();
      }
    } else if (e.key === 'Escape') {
      setShowPlus(false);
    } else if (e.key === 'Tab' && filteredCommands.length > 0) {
      e.preventDefault();
      setText(`/${filteredCommands[0].name} `);
    }
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files).slice(0, 8);
    setUploading((n) => n + list.length);
    for (const file of list) {
      try {
        const att = await uploadAttachment(file);
        setAttachments((prev) => [...prev, att]);
      } catch (e) {
        showToast(`Upload failed: ${(e as Error).message}`, 'error');
      } finally {
        setUploading((n) => Math.max(0, n - 1));
      }
    }
  };

  const hasContent = text.trim().length > 0 || attachments.length > 0 || queued != null;
  const canSend = text.trim().length > 0 || attachments.length > 0;
  const showStop = running && !canSend;

  return (
    <div className={cn('relative mx-auto w-full max-w-[780px] transition-[padding] duration-[250ms] ease-out', expanded ? 'px-[6px]' : 'px-[10px]')}>
      {/* Floating project files shortcut */}
      {!hasPanel && hasProvider && (
        <button
          type="button"
          onClick={onOpenFiles}
          aria-label="Project files"
          title="Project files"
          className="absolute -top-11 right-3 flex h-10 w-10 items-center justify-center rounded-full border border-[var(--vyme-input-border)] bg-[var(--vyme-input-bg)]/95 text-[var(--vyme-text-2)] shadow-lg backdrop-blur transition hover:text-[var(--vyme-text)]"
        >
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="8" y1="13" x2="16" y2="13" />
            <line x1="8" y1="17" x2="13" y2="17" />
          </svg>
        </button>
      )}

      {session.mode !== 'BUILD' && (
        <div className="mb-2 flex justify-center">
          <button
            type="button"
            onClick={() => setShowPlus(true)}
            className="flex items-center gap-1.5 rounded-full border border-[var(--vyme-input-border)] bg-[var(--vyme-surface)] px-3 py-1 font-interface text-[12px] text-[var(--vyme-text-2)]"
          >
            {session.mode === 'PLAN' ? <MapIcon size={13} /> : <MessageSquare size={13} />}
            {session.mode === 'PLAN' ? 'Plan mode · read-only, submits a plan' : 'Ask mode · read-only answers'}
          </button>
        </div>
      )}

      {/* Slash command menu */}
      {filteredCommands.length > 0 && (
        <div className="mb-2 overflow-hidden rounded-[14px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] shadow-xl animate-fade-up">
          {filteredCommands.map((cmd, i) => (
            <button
              key={cmd.name}
              type="button"
              onClick={() => {
                setText(`/${cmd.name} `);
                textareaRef.current?.focus();
              }}
              className={cn(
                'flex w-full flex-col items-start gap-0.5 px-3.5 py-2.5 text-left transition hover:bg-white/[0.06]',
                i > 0 && 'border-t border-[var(--vyme-border)]',
              )}
            >
              <span className="font-mono-app text-[13px] text-[var(--vyme-text)]">/{cmd.name}</span>
              <span className="font-sans-app text-[12.5px] leading-snug text-[var(--vyme-muted)]">{cmd.description}</span>
            </button>
          ))}
        </div>
      )}

      {/* Plus menu */}
      {showPlus && (
        <div
          ref={plusWrapRef}
          className="absolute bottom-[calc(100%-6px)] left-2.5 z-30 w-[248px] overflow-hidden rounded-[18px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] py-1.5 shadow-2xl animate-pop"
        >
          <MenuBtn
            icon={<Paperclip size={18} />}
            label="Upload File"
            onClick={() => {
              setShowPlus(false);
              fileInputRef.current?.click();
            }}
          />
          <MenuBtn
            icon={<ImageIcon size={18} />}
            label="Upload Image"
            onClick={() => {
              setShowPlus(false);
              imageInputRef.current?.click();
            }}
          />
          <MenuBtn
            icon={<Cpu size={18} />}
            label="Model"
            trailing={<span className="max-w-[100px] truncate font-mono-app text-[11px] text-[var(--vyme-muted)]">{modelInfo?.model || 'None'}</span>}
            onClick={() => {
              setShowPlus(false);
              onOpenModel();
            }}
          />
          <div className="mx-3.5 my-1.5 h-px bg-[var(--vyme-border)]" />
          {MODES.map((m) => {
            const Icon = m.icon;
            const active = session.mode === m.mode;
            return (
              <MenuBtn
                key={m.mode}
                icon={<Icon size={18} />}
                label={m.label}
                trailing={active ? <Check size={17} className="text-[var(--vyme-text)]" /> : undefined}
                onClick={() => {
                  setShowPlus(false);
                  void setSessionMode(m.mode);
                }}
              />
            );
          })}
        </div>
      )}

      {/* Composer pill: collapsed = one slim row, expanded = text row + plus / model / reasoning / send row */}
      <div
        className={cn(
          'relative border bg-[var(--vyme-input-bg)] shadow-[0_8px_28px_rgba(0,0,0,0.35)] transition-[border-radius] duration-[250ms] ease-out',
          expanded ? 'rounded-[24px]' : 'rounded-[28px]',
        )}
        style={{ borderColor: 'var(--vyme-input-border)' }}
      >
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2 px-3 pt-2 pb-0.5">
            {attachments.map((a) => (
              <div key={a.id} className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.05] py-1 pr-1.5 pl-2 text-[12px]">
                {a.isImage && a.dataUrl ? (
                  <img src={a.dataUrl} alt={a.name} className="h-7 w-7 rounded object-cover" />
                ) : (
                  <Paperclip size={13} className="text-[var(--vyme-muted)]" />
                )}
                <span className="max-w-[140px] truncate text-[var(--vyme-text-2)]">{a.name}</span>
                <button
                  type="button"
                  aria-label="Remove attachment"
                  onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))}
                  className="rounded-full p-1 text-[var(--vyme-muted)] hover:bg-white/10 hover:text-[var(--vyme-text)]"
                >
                  <X size={12} />
                </button>
              </div>
            ))}
            {uploading > 0 && (
              <div className="flex items-center gap-1.5 rounded-xl bg-white/[0.05] px-2.5 py-1.5 text-[12px] text-[var(--vyme-muted)]">
                <Spinner size={12} /> Uploading…
              </div>
            )}
          </div>
        )}

        <div className="relative">
          {/* Text row: side slots leave room for plus and send in the collapsed state; bottom slot opens for the tools row when expanded. */}
          <div
            className="transition-all duration-[250ms] ease-out"
            style={{
              paddingLeft: expanded ? 0 : 40,
              paddingRight: expanded ? 0 : 40,
              paddingBottom: expanded ? 44 : 0,
            }}
          >
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKeyDown}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              rows={1}
              placeholder={running ? 'Press enter to queue…' : 'Type a message to chat with AI…'}
              className="composer-input block min-h-[44px] w-full resize-none bg-transparent px-2.5 py-[10px] font-sans-app text-[16px] leading-[24px] text-[var(--vyme-text)] outline-none placeholder:italic placeholder:text-[var(--vyme-subtle)]"
              style={{ maxHeight: 140 }}
            />
          </div>

          {/* Tools row: sits at the bottom of the pill in both states. */}
          <div className="absolute inset-x-0 bottom-0 flex h-11 items-center">
            <button
              type="button"
              aria-label="Add attachment"
              onClick={() => setShowPlus((v) => !v)}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--vyme-input-btn)] text-[var(--vyme-text)] transition hover:opacity-80"
            >
              <Plus size={20} strokeWidth={2} />
            </button>

            <div
              className={cn(
                'flex items-center overflow-hidden transition-all duration-[250ms] ease-out',
                expanded ? 'w-9 opacity-100' : 'w-0 opacity-0',
              )}
            >
              <button
                type="button"
                aria-label="Select model"
                title="Select model"
                onMouseDown={(e) => e.preventDefault()}
                onClick={onOpenModel}
                disabled={!expanded}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition hover:bg-white/8"
              >
                <ModelLogo model={modelInfo?.model} size={20} />
              </button>
            </div>

            <div className="flex-1" />

            <div
              className={cn(
                'flex items-center overflow-hidden transition-all duration-[250ms] ease-out',
                expanded ? 'w-9 opacity-100' : 'w-0 opacity-0',
              )}
            >
              <button
                type="button"
                aria-label="Reasoning effort"
                title={`Reasoning effort: ${reasoningEffort}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setReasoningOpen(true)}
                disabled={!expanded || running}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--vyme-text-2)] transition hover:bg-white/8 hover:text-[var(--vyme-text)] disabled:opacity-40"
              >
                <Zap size={19} strokeWidth={1.9} />
              </button>
            </div>

            {showStop ? (
              <button
                type="button"
                aria-label="Stop"
                onClick={abort}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--vyme-red)] text-white transition hover:opacity-90"
              >
                <Square size={13} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                aria-label="Send"
                disabled={!canSend || uploading > 0}
                onClick={submit}
                className={cn(
                  'flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition',
                  !canSend || uploading > 0
                    ? 'bg-[var(--vyme-input-btn)] text-[var(--vyme-subtle)]'
                    : running
                      ? 'bg-[#f59e0b] text-white hover:opacity-90'
                      : 'bg-[var(--vyme-send)] text-[var(--vyme-send-fg)] hover:opacity-90',
                )}
              >
                <ArrowUp size={19} strokeWidth={2.4} />
              </button>
            )}
          </div>
        </div>
      </div>

      {queued && (
        <div className="mt-2 flex items-center justify-center gap-2">
          <span className="max-w-[80%] truncate rounded-full bg-white/[0.07] px-3 py-1 font-sans-app text-[12px] text-[var(--vyme-text-2)]">
            Queued: {queued.text}
          </span>
          <button type="button" onClick={() => setQueued(null)} className="rounded-full p-1 text-[var(--vyme-muted)] hover:text-[var(--vyme-text)]" aria-label="Remove queued message">
            <X size={13} />
          </button>
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Reasoning effort sheet */}
      <Sheet open={reasoningOpen} onClose={() => setReasoningOpen(false)} title="Reasoning effort">
        <div className="-mx-2 space-y-0.5">
          {EFFORTS.map((e) => {
            const active = reasoningEffort === e.value;
            return (
              <button
                key={e.value}
                type="button"
                onClick={() => {
                  setReasoningOpen(false);
                  void patchSession(session.id, { reasoningEffort: e.value });
                }}
                className="flex w-full items-center gap-3 rounded-[10px] px-3 py-3 text-left transition hover:bg-white/[0.05]"
              >
                <Zap size={19} className={active ? 'text-[var(--vyme-green)]' : 'text-[var(--vyme-muted)]'} />
                <span className={cn('flex-1 font-sans-app text-[16px]', active ? 'text-[var(--vyme-green)]' : 'text-[var(--vyme-text)]')}>{e.label}</span>
                {active && <Check size={18} className="text-[var(--vyme-green)]" />}
              </button>
            );
          })}
        </div>
      </Sheet>
    </div>
  );
}

function MenuBtn({ icon, label, trailing, onClick }: { icon: React.ReactNode; label: string; trailing?: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition hover:bg-white/[0.06]">
      <span className="flex h-5 w-5 shrink-0 items-center justify-center text-[var(--vyme-text-2)]">{icon}</span>
      <span className="flex-1 font-sans-app text-[16px] text-[var(--vyme-text)]">{label}</span>
      {trailing}
    </button>
  );
}
