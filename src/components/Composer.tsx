import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  Check,
  ChevronDown,
  Cpu,
  FileText,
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
import { cn, formatBytes, uid } from '../lib/utils';
import { Sheet, Spinner } from './ui';
import { ModelLogo } from './ModelLogo';
import { attachmentSrc, isImageAttachment, isVideoAttachment } from './MediaViewer';

/** One selected file in the composer strip, shown before and during the upload. */
interface PendingUpload {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  kind: 'image' | 'video' | 'file';
  previewUrl?: string;
  status: 'uploading' | 'done' | 'error';
  attachment?: Attachment;
}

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
  const composerAttachment = useStore((s) => s.composerAttachment);
  const attachToComposer = useStore((s) => s.attachToComposer);
  const composerDraft = useStore((s) => s.composerDraft);
  const setComposerDraft = useStore((s) => s.setComposerDraft);
  // True from the click on Send until the server confirms the new message.
  const sending = useStore((s) => Boolean(s.sending[session.id]));
  const sendAck = useStore((s) => s.sendAck[session.id] ?? 0);

  const [text, setText] = useState('');
  const [pending, setPending] = useState<PendingUpload[]>([]);
  const [showPlus, setShowPlus] = useState(false);
  const [reasoningOpen, setReasoningOpen] = useState(false);
  const [queued, setQueued] = useState<{ text: string; attachments: Attachment[] } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const plusWrapRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef<PendingUpload[]>(pending);
  pendingRef.current = pending;
  // What the composer held when Send was clicked, so it clears only after the server reply.
  const pendingSend = useRef<{ text: string; ids: string[]; ack: number } | null>(null);

  const attachments = useMemo(
    () => pending.flatMap((p) => (p.status === 'done' && p.attachment ? [p.attachment] : [])),
    [pending],
  );
  const uploading = pending.filter((p) => p.status === 'uploading').length;

  const enterToSend = config?.settings.enterToSend ?? true;
  const showContextRing = config?.settings.showContextRing !== false;
  const compactThreshold = config?.settings.compactionThreshold ?? 90;
  const contextUsage = useStore((s) => s.contextUsage[session.id]);
  const usedTokens = contextUsage?.tokens ?? session.lastInputTokens ?? 0;
  const contextBudget = contextUsage?.budget ?? session.contextBudget ?? 0;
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

  const showSlash = !running && text.startsWith('/') && !text.includes('\n') && !text.trim().includes(' ');
  const filteredCommands = showSlash
    ? text === '/'
      ? SLASH_COMMANDS
      : SLASH_COMMANDS.filter((c) => `/${c.name}`.startsWith(text))
    : [];

  // Clear the input only when the server has stored the message. Until then the text
  // and the files stay in the box, so a slow server never loses what was typed.
  useEffect(() => {
    const sent = pendingSend.current;
    if (!sent) return;
    if (sending && sendAck === sent.ack) return;
    pendingSend.current = null;
    if (sendAck === sent.ack) return; // the send failed: keep the text for another try
    const ids = new Set(sent.ids);
    setText((cur) => (cur === sent.text ? '' : cur));
    setPending((prev) => {
      prev.forEach((p) => {
        if (ids.has(p.id) && p.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(p.previewUrl);
      });
      return prev.filter((p) => !ids.has(p.id));
    });
    textareaRef.current?.focus();
  }, [sending, sendAck]);

  // Send a queued message when the agent finishes.
  useEffect(() => {
    if (queued && !running) {
      const q = queued;
      setQueued(null);
      sendMessage(q.text, q.attachments);
    }
  }, [running, queued, sendMessage]);

  // A file the user chose to attach from a message. It is already uploaded, so it goes in as done.
  useEffect(() => {
    if (!composerAttachment) return;
    const mime = composerAttachment.mimeType || 'application/octet-stream';
    const item: PendingUpload = {
      id: `att-${composerAttachment.id}`,
      name: composerAttachment.name,
      size: composerAttachment.sizeBytes || 0,
      mimeType: mime,
      kind: isVideoAttachment(composerAttachment) ? 'video' : isImageAttachment(composerAttachment) ? 'image' : 'file',
      previewUrl: isImageAttachment(composerAttachment) || isVideoAttachment(composerAttachment) ? attachmentSrc(composerAttachment) ?? undefined : undefined,
      status: 'done',
      attachment: composerAttachment,
    };
    setPending((prev) => (prev.some((p) => p.id === item.id) ? prev : [...prev, item]));
    attachToComposer(null);
    textareaRef.current?.focus();
  }, [composerAttachment, attachToComposer]);

  // Rewind fills the box with the message it removed.
  useEffect(() => {
    if (!composerDraft) return;
    setText(composerDraft.text);
    setPending(
      composerDraft.attachments.map((att) => ({
        id: `att-${att.id}`,
        name: att.name,
        size: att.sizeBytes || 0,
        mimeType: att.mimeType || 'application/octet-stream',
        kind: isVideoAttachment(att) ? 'video' : isImageAttachment(att) ? 'image' : 'file',
        status: 'done',
        attachment: att,
      })),
    );
    setComposerDraft(null);
    textareaRef.current?.focus();
  }, [composerDraft, setComposerDraft]);

  // Drop the preview blobs when the composer unmounts.
  useEffect(
    () => () => {
      pendingRef.current.forEach((p) => {
        if (p.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(p.previewUrl);
      });
    },
    [],
  );

  // Close the plus menu on outside click.
  useEffect(() => {
    if (!showPlus) return;
    const onClick = (e: MouseEvent) => {
      if (plusWrapRef.current && !plusWrapRef.current.contains(e.target as Node)) setShowPlus(false);
    };
    window.addEventListener('mousedown', onClick);
    return () => window.removeEventListener('mousedown', onClick);
  }, [showPlus]);

  // Auto-grow textarea with its content (one line starts at 20px, capped at 160px).
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.min(160, Math.max(20, el.scrollHeight));
    el.style.height = `${next}px`;
  }, [text]);

  const clearPending = () => {
    setPending((prev) => {
      prev.forEach((p) => {
        if (p.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(p.previewUrl);
      });
      return [];
    });
  };

  const removePending = (id: string) => {
    setPending((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target?.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.id !== id);
    });
  };

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return;
    if (uploading > 0) {
      showToast('Wait for uploads to finish first.');
      return;
    }
    if (sending) return;
    if (running) {
      if (queued) {
        showToast('A queued message is already waiting.');
        return;
      }
      setQueued({ text: trimmed, attachments });
      setText('');
      clearPending();
      return;
    }
    // Keep the box as it is, and clear it when the message reaches the server.
    pendingSend.current = { text: trimmed, ids: pending.map((p) => p.id), ack: sendAck };
    if (!sendMessage(trimmed, attachments)) pendingSend.current = null;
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

  // Show every chosen file at once with a preview, then swap in the uploaded attachment.
  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files).slice(0, 8);
    const items: PendingUpload[] = list.map((file) => {
      const mime = file.type || 'application/octet-stream';
      const kind = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'file';
      return {
        id: uid(),
        name: file.name || 'file',
        size: file.size,
        mimeType: mime,
        kind,
        previewUrl: kind === 'file' ? undefined : URL.createObjectURL(file),
        status: 'uploading',
      };
    });
    setPending((prev) => [...prev, ...items]);
    items.forEach((item, i) => {
      void uploadAttachment(list[i])
        .then((att) => {
          setPending((prev) => prev.map((p) => (p.id === item.id ? { ...p, status: 'done', attachment: att } : p)));
        })
        .catch((e: Error) => {
          setPending((prev) => prev.map((p) => (p.id === item.id ? { ...p, status: 'error' } : p)));
          showToast(`Upload failed: ${e.message}`, 'error');
        });
    });
  };

  const canSend = text.trim().length > 0 || attachments.length > 0;
  const showStop = running && !canSend;
  const modelLabel = modelInfo?.model
    ? modelInfo.model.length > 22
      ? `${modelInfo.model.slice(0, 22)}…`
      : modelInfo.model
    : 'Select model';
  const effortLabel = EFFORTS.find((e) => e.value === reasoningEffort)?.label || 'Medium';

  return (
    <div className="relative mx-auto w-full max-w-[780px] px-4">
      {/* Floating project files shortcut */}
      {!hasPanel && hasProvider && (
        <button
          type="button"
          onClick={onOpenFiles}
          aria-label="Project files"
          title="Project files"
          className="absolute -top-11 right-4 flex h-9 w-9 items-center justify-center rounded-full border border-[var(--vyme-input-border)] bg-[var(--vyme-surface)] text-[var(--vyme-muted)] transition-colors hover:text-[var(--vyme-text)]"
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
          className="absolute bottom-[calc(100%-6px)] left-4 z-30 w-[248px] overflow-hidden rounded-[15px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] py-1.5 shadow-2xl animate-pop"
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

      {/* Composer: rounded 15px shell, text on top, toolbar row below (same layout as OpenHands). */}
      <div
        className="composer-shell relative rounded-[15px] border bg-[var(--vyme-input-bg)] px-3 pt-2.5 pb-2"
        style={{ borderColor: 'var(--vyme-input-border)' }}
      >
        {pending.length > 0 && (
          <div className="pb-1">
            <div className="flex items-center justify-between pb-1.5 font-interface text-[11px] text-[var(--vyme-muted)]">
              <span>
                {pending.length} file{pending.length === 1 ? '' : 's'}
              </span>
              {uploading > 0 && (
                <span className="flex items-center gap-1.5">
                  <Spinner size={11} />
                  Uploading {uploading}…
                </span>
              )}
            </div>
            <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1.5">
              {pending.map((item) => (
                <div
                  key={item.id}
                  className={cn(
                    'relative h-[76px] w-[76px] shrink-0 overflow-hidden rounded-[12px] border bg-white/[0.04] transition-opacity',
                    item.status === 'error' ? 'border-[#7f1d1d]' : 'border-[var(--vyme-input-border)]',
                  )}
                >
                  {item.kind !== 'file' && item.previewUrl ? (
                    item.kind === 'video' ? (
                      <>
                        <video src={item.previewUrl} muted playsInline preload="metadata" className="h-full w-full object-cover" />
                        <span className="absolute inset-0 flex items-center justify-center">
                          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-black/55 text-white">
                            <Play size={12} fill="currentColor" />
                          </span>
                        </span>
                      </>
                    ) : (
                      <img src={item.previewUrl} alt={item.name} className="h-full w-full object-cover" draggable={false} />
                    )
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-1 px-1.5">
                      <FileText size={18} className="text-[var(--vyme-muted)]" />
                      <span className="w-full truncate text-center font-interface text-[9.5px] text-[var(--vyme-text-2)]">{item.name}</span>
                      <span className="font-mono-app text-[9px] text-[var(--vyme-subtle)]">{formatBytes(item.size)}</span>
                    </div>
                  )}
                  {item.status === 'uploading' && (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-white">
                      <Spinner size={16} />
                    </span>
                  )}
                  {item.status === 'error' && (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/65 text-[#fca5a5]">
                      <AlertCircle size={16} />
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label={`Remove ${item.name}`}
                    onClick={() => removePending(item.id)}
                    className="absolute top-0.5 right-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/65 text-white"
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="pb-2.5">
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            rows={1}
            placeholder={running ? 'Press enter to queue…' : 'Type a message to chat with AI…'}
            className="composer-input block min-h-[20px] w-full resize-none bg-transparent p-0 font-sans-app text-[16px] leading-[20px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)]"
            style={{ maxHeight: 160 }}
          />
        </div>

        <div className="flex w-full min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              aria-label="Add attachment"
              onClick={() => setShowPlus((v) => !v)}
              className={cn(
                'flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors duration-75',
                showPlus
                  ? 'bg-white/10 text-[var(--vyme-text)]'
                  : 'text-[var(--vyme-muted)] hover:bg-white/10 hover:text-[var(--vyme-text)]',
              )}
            >
              <Plus size={16} strokeWidth={2} />
            </button>

            <button
              type="button"
              aria-label="Select model"
              title={modelInfo?.model || 'Select model'}
              onClick={onOpenModel}
              className="inline-flex h-7 max-w-[220px] min-w-0 items-center gap-1.5 rounded-full border border-transparent px-2 text-[12px] leading-5 whitespace-nowrap transition-colors duration-75 hover:border-[var(--vyme-input-border)] hover:bg-white/10"
            >
              <ModelLogo model={modelInfo?.model} size={15} />
              <span className="truncate font-medium text-[var(--vyme-text)]">{modelLabel}</span>
              {modelInfo?.model && (
                <>
                  <span className="text-[var(--vyme-muted)] opacity-50" aria-hidden>
                    ·
                  </span>
                  <span className="truncate text-[var(--vyme-muted)]">{effortLabel}</span>
                </>
              )}
              <ChevronDown size={13} className="shrink-0 text-[var(--vyme-muted)]" />
            </button>

            <button
              type="button"
              aria-label="Reasoning effort"
              title={`Reasoning effort: ${reasoningEffort}`}
              onClick={() => setReasoningOpen(true)}
              disabled={running}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--vyme-muted)] transition-colors duration-75 hover:bg-white/10 hover:text-[var(--vyme-text)] disabled:opacity-40"
            >
              <Zap size={15} strokeWidth={2} />
            </button>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <span className="relative flex h-7 w-7 shrink-0 items-center justify-center">
              {showContextRing && (sending || (contextBudget > 0 && usedTokens > 0)) && (
                <ContextRing used={usedTokens} budget={contextBudget} threshold={compactThreshold} pending={sending} />
              )}
              {showStop ? (
                <button
                  type="button"
                  aria-label="Stop"
                  onClick={abort}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--vyme-red)] text-white transition hover:opacity-90"
                >
                  <Square size={11} fill="currentColor" />
                </button>
              ) : (
                <button
                  type="button"
                  aria-label={uploading > 0 ? 'Uploading, please wait' : sending ? 'Sending' : 'Send'}
                  aria-busy={uploading > 0 || sending}
                  disabled={!canSend || uploading > 0 || sending}
                  onClick={submit}
                  className={cn(
                    'flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-opacity duration-150',
                    !canSend || uploading > 0 || sending
                      ? 'cursor-not-allowed bg-white/10 text-[var(--vyme-muted)]'
                      : running
                        ? 'bg-[#f59e0b] text-white hover:opacity-85'
                        : 'bg-[var(--vyme-send)] text-[var(--vyme-send-fg)] hover:opacity-85',
                    // Fade the button while a file is still uploading.
                    uploading > 0 && 'opacity-40',
                  )}
                >
                  {sending ? <Spinner size={14} /> : <ArrowUp size={16} strokeWidth={2.2} />}
                </button>
              )}
            </span>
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

/**
 * Ring around the send button that fills as the context window fills. It turns amber just
 * before the auto-compaction point and red at it, which is where the session gets compacted.
 */
function ContextRing({
  used,
  budget,
  threshold,
  pending = false,
}: {
  used: number;
  budget: number;
  threshold: number;
  /** The ring spins while a message is on its way to the server. */
  pending?: boolean;
}) {
  if (pending) {
    return (
      <svg width={36} height={36} viewBox="0 0 36 36" aria-hidden className="pointer-events-none absolute -inset-1 h-9 w-9 animate-[spin_900ms_linear_infinite]">
        <title>Sending…</title>
        <circle cx={18} cy={18} r={15.5} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth={2.2} />
        <circle
          cx={18}
          cy={18}
          r={15.5}
          fill="none"
          stroke="var(--vyme-send)"
          strokeWidth={2.2}
          strokeLinecap="round"
          strokeDasharray={2 * Math.PI * 15.5}
          strokeDashoffset={(2 * Math.PI * 15.5) / 4}
        />
      </svg>
    );
  }
  const pct = Math.max(0, Math.min(100, (used / Math.max(1, budget)) * 100));
  const radius = 15.5;
  const circumference = 2 * Math.PI * radius;
  const color = pct >= threshold ? '#f87171' : pct >= threshold - 10 ? '#fbbf24' : 'var(--vyme-send)';
  const tickAngle = ((-90 + (Math.min(100, Math.max(1, threshold)) / 100) * 360) * Math.PI) / 180;
  const tickX = 18 + 16.9 * Math.cos(tickAngle);
  const tickY = 18 + 16.9 * Math.sin(tickAngle);
  const title = `Context ${Math.round(pct)}% · ${Math.round(used / 1000)}k of ${Math.round(budget / 1000)}k tokens · compact at ${threshold}%`;
  return (
    <svg
      width={36}
      height={36}
      viewBox="0 0 36 36"
      aria-hidden
      className="pointer-events-none absolute -inset-1 h-9 w-9"
    >
      <title>{title}</title>
      <circle cx={18} cy={18} r={radius} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth={2.2} />
      <circle
        cx={18}
        cy={18}
        r={radius}
        fill="none"
        stroke={color}
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - pct / 100)}
        transform="rotate(-90 18 18)"
        style={{ transition: 'stroke-dashoffset 500ms ease, stroke 300ms ease' }}
      />
      <circle cx={tickX} cy={tickY} r={1.25} fill="rgba(255,255,255,0.55)" />
    </svg>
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
