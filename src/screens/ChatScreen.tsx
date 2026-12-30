import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, Download, MoreVertical, Pencil, Pin, PinOff, Plus, RefreshCw, Server, SquarePen, Trash2 } from 'lucide-react';
import { useStore } from '../store';
import { Mascot } from '../components/Mascot';
import { MessageList } from '../components/MessageList';
import { Composer } from '../components/Composer';
import { ModelSheet } from '../components/ModelSheet';
import { ProjectFilesSheet } from '../components/ProjectFilesSheet';
import { PermissionPanel, PlanApprovalPanel, QuestionPanel, TodoBar } from '../components/Panels';
import { ConfirmDialog, Sheet, IconButton, Spinner } from '../components/ui';
import { getJson } from '../lib/api';
import { useQueryFlag } from '../lib/router';
import { cn } from '../lib/utils';

export function ChatScreen() {
  const detail = useStore((s) => s.detail);
  const config = useStore((s) => s.config);
  const runningMap = useStore((s) => s.running);
  const streamingMap = useStore((s) => s.streaming);
  const retries = useStore((s) => s.retries);
  const compactions = useStore((s) => s.compactions);
  const toolCapWarnings = useStore((s) => s.toolCapWarnings);
  const errors = useStore((s) => s.errors);
  const permissions = useStore((s) => s.permissions);
  const questions = useStore((s) => s.questions);
  const plans = useStore((s) => s.plans);
  const respondPermission = useStore((s) => s.respondPermission);
  const respondQuestion = useStore((s) => s.respondQuestion);
  const respondPlan = useStore((s) => s.respondPlan);
  const setDrawerOpen = useStore((s) => s.setDrawerOpen);
  const newSession = useStore((s) => s.newSession);
  const openSettings = useStore((s) => s.openSettings);
  const patchSession = useStore((s) => s.patchSession);
  const deleteSession = useStore((s) => s.deleteSession);
  const showToast = useStore((s) => s.showToast);
  const updateToast = useStore((s) => s.updateToast);
  const dismissToast = useStore((s) => s.dismissToast);
  const bootError = useStore((s) => s.bootError);
  const retryConnection = useStore((s) => s.retryConnection);

  const [retrying, setRetrying] = useState(false);

  const [modelOpen, setModelOpen] = useQueryFlag('model');
  const [filesOpen, setFilesOpen] = useQueryFlag('files');
  const [menuOpen, setMenuOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameText, setRenameText] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);

  const session = detail?.session;
  const messages = detail?.messages ?? [];
  const sessionId = session?.id;
  const running = sessionId ? Boolean(runningMap[sessionId]) : false;
  const streaming = sessionId ? streamingMap[sessionId] : undefined;
  const retry = sessionId ? retries[sessionId] : undefined;
  const compaction = sessionId ? compactions[sessionId] : undefined;
  const localError = sessionId ? errors[sessionId] : undefined;

  const sessionPermissions = useMemo(() => permissions.filter((p) => p.sessionId === sessionId), [permissions, sessionId]);
  const sessionQuestions = useMemo(() => questions.filter((q) => q.sessionId === sessionId), [questions, sessionId]);
  const sessionPlans = useMemo(() => plans.filter((p) => p.sessionId === sessionId), [plans, sessionId]);
  const hasProvider = useMemo(() => {
    if (!config) return true;
    return config.providers.some((p) => p.isEnabled && (p.apiKey || (p.apiKeys && p.apiKeys.length > 0)) && p.models.length > 0);
  }, [config]);

  const showWelcome = messages.length === 0 && !running && !streaming && !localError;
  const contentKey = `${messages.length}|${streaming?.content?.length ?? 0}|${streaming?.reasoning?.length ?? 0}|${running}|${streaming?.preparingTool ?? ''}|${localError ?? ''}`;

  // Auto-scroll to the newest content when the user is near the bottom.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (atBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [contentKey, sessionId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      atBottomRef.current = true;
      el.scrollTop = el.scrollHeight;
    }
  }, [sessionId]);

  useEffect(() => {
    if (!menuOpen) return;
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener('mousedown', onClick);
    return () => window.removeEventListener('mousedown', onClick);
  }, [menuOpen]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
  }, []);

  const exportChat = async () => {
    if (!session) return;
    try {
      const res = await getJson<{ detail: unknown }>(`/api/sessions/${session.id}`);
      const blob = new Blob([JSON.stringify(res.detail, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(session.title || 'chat').replace(/[^\w\-]+/g, '_')}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Session exported');
    } catch (e) {
      showToast(`Export failed: ${(e as Error).message}`, 'error');
    }
  };

  if (!session) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-[var(--vyme-bg)] px-6 text-center text-[var(--vyme-muted)]">
        {bootError ? (
          <>
            <CircleAlert size={30} className="text-[#f87171]" />
            <div className="font-interface text-[16px] font-medium text-[var(--vyme-text)]">
              Cannot reach the Vyme server
            </div>
            <p className="max-w-[330px] font-sans-app text-[13px] leading-relaxed">{bootError}</p>
            <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                disabled={retrying}
                onClick={() => {
                  setRetrying(true);
                  void retryConnection().finally(() => setRetrying(false));
                }}
                className="inline-flex h-10 items-center gap-1.5 rounded-full bg-[var(--vyme-text)] px-4 font-interface text-[13.5px] font-medium text-[var(--vyme-bg)] transition disabled:opacity-50"
              >
                {retrying ? <Spinner size={14} /> : <RefreshCw size={14} />}
                Try again
              </button>
              <button
                type="button"
                onClick={() => openSettings('servers')}
                className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-4 font-interface text-[13.5px] text-[var(--vyme-text)] transition hover:bg-white/[0.08]"
              >
                <Server size={14} />
                Change server
              </button>
            </div>
          </>
        ) : (
          <Spinner size={44} />
        )}
      </div>
    );
  }

  const todoPosition = config?.settings.todoDisplayPosition ?? 'above_input';
  const todos = session.todos || [];
  const capWarning = sessionId ? toolCapWarnings[sessionId] : undefined;
  const showCapWarning = running && session.appMode === 'CHAT' && capWarning && capWarning.used >= 20 && capWarning.used < capWarning.cap;

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-[var(--vyme-bg)]">
      {/* Header: sits in normal flow above the messages, so nothing scrolls under it. */}
      <header className="relative z-20 flex h-14 shrink-0 items-center gap-1 bg-[var(--vyme-bg)] px-2">
          <IconButton label="Menu" className="md:hidden" onClick={() => setDrawerOpen(true)}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
              <line x1="4" y1="9" x2="20" y2="9" />
              <line x1="4" y1="15" x2="15" y2="15" />
            </svg>
          </IconButton>
          <h1 className="min-w-0 flex-1 truncate px-1 text-center font-serif-app text-[17px] font-medium text-[var(--vyme-text)]">
            {session.title || 'New Chat'}
          </h1>
          <IconButton label="New Chat" className="md:hidden" onClick={() => void newSession()}>
            <SquarePen size={19} strokeWidth={1.8} />
          </IconButton>
          <div className="relative" ref={menuRef}>
            <IconButton label="More" onClick={() => setMenuOpen((v) => !v)}>
              <MoreVertical size={20} strokeWidth={1.8} />
            </IconButton>
            {menuOpen && (
              <div className="absolute right-1 top-[calc(100%+2px)] z-30 w-[190px] overflow-hidden rounded-[14px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] py-1 shadow-2xl animate-pop">
                <ChatMenuItem
                  icon={<Pencil size={16} />}
                  label="Rename"
                  onClick={() => {
                    setRenameText(session.title || '');
                    setRenameOpen(true);
                    setMenuOpen(false);
                  }}
                />
                <ChatMenuItem
                  icon={session.isPinned ? <PinOff size={16} /> : <Pin size={16} />}
                  label={session.isPinned ? 'Unpin' : 'Pin'}
                  onClick={() => {
                    void patchSession(session.id, { isPinned: !session.isPinned });
                    setMenuOpen(false);
                  }}
                />
                <ChatMenuItem
                  icon={<Download size={16} />}
                  label="Export Session"
                  onClick={() => {
                    void exportChat();
                    setMenuOpen(false);
                  }}
                />
                <div className="mx-3 my-1 h-px bg-[var(--vyme-border)]" />
                <ChatMenuItem
                  icon={<Trash2 size={16} />}
                  label="Delete"
                  destructive
                  onClick={() => {
                    setDeleteOpen(true);
                    setMenuOpen(false);
                  }}
                />
              </div>
            )}
          </div>
      </header>

      {/* Messages */}
      <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain">
        {showWelcome ? (
          <div className="flex h-full flex-col items-center justify-center pb-40">
            {todoPosition === 'below_title' && sessionId && <div className="w-full max-w-[780px]"><TodoBar todos={todos} /></div>}
            <Mascot size={150} className="mb-3" />
            <div className="font-display text-[22px] font-bold tracking-wide text-[var(--vyme-text)]">Say hello</div>
          </div>
        ) : (
          <div className="pt-3 pb-[164px]">
            {todoPosition === 'below_title' && <div className="mx-auto w-full max-w-[780px]"><TodoBar todos={todos} /></div>}
            <MessageList
              session={session}
              messages={messages}
              running={running}
              streaming={streaming}
              retry={retry}
              compaction={compaction}
              localError={localError}
            />
          </div>
        )}
      </div>

      {/* Floating bottom area: panels + composer sit over the message scroll, raised with space below the input bar. */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10">
        <div className="composer-fade pointer-events-none absolute inset-x-0 -top-12 bottom-0" />
        <div className="relative mx-auto w-full max-w-[780px]">
          {todoPosition === 'above_input' && (
            <div className="pointer-events-auto">
              <TodoBar todos={todos} />
            </div>
          )}

          {(showCapWarning || sessionPlans.length > 0 || sessionQuestions.length > 0 || sessionPermissions.length > 0 || Boolean(config && !hasProvider)) && (
            <div className="pointer-events-auto">
              {showCapWarning && capWarning && (
                <div className="mx-4 mb-2 flex items-center gap-2 rounded-[12px] border border-[#fbbf24]/30 bg-[#fbbf24]/10 px-3.5 py-2 font-interface text-[13px] text-[#fcd34d]">
                  Tool call limit: {capWarning.used}/{capWarning.cap} used in this Chat-mode turn. Switch to Code mode for longer tasks.
                </div>
              )}

              {sessionPlans.map((p) => (
                <PlanApprovalPanel key={p.requestId} request={p} onRespond={(approved) => respondPlan(p.requestId, approved)} />
              ))}
              {sessionQuestions.map((q) => (
                <QuestionPanel key={q.requestId} request={q} onSubmit={(answers) => respondQuestion(q.requestId, answers)} />
              ))}
              {sessionPermissions.map((p) => (
                <PermissionPanel key={p.requestId} request={p} onChoice={(choice) => respondPermission(p.requestId, choice)} />
              ))}

              {config && !hasProvider && (
                <div className="mx-4 mb-2 flex items-center gap-3 rounded-[14px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] px-3.5 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="font-interface text-[14px] font-medium text-[var(--vyme-text)]">No AI vendor configured</div>
                    <div className="mt-0.5 font-sans-app text-[12.5px] leading-snug text-[var(--vyme-muted)]">Add a vendor and API key in Settings → AI Vendors to start chatting.</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => openSettings('providers')}
                    className="flex shrink-0 items-center gap-1.5 rounded-full bg-white px-3.5 py-2 font-interface text-[13px] font-medium text-black hover:bg-white/90"
                  >
                    <Plus size={14} /> Add vendor
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="pointer-events-auto relative pt-1 pb-[calc(var(--safe-bottom)+20px)]">
          <Composer
            session={session}
            running={running}
            onOpenModel={() => setModelOpen(true)}
            onOpenFiles={() => setFilesOpen(true)}
          />
        </div>
      </div>

      <ModelSheet open={modelOpen} onClose={() => setModelOpen(false)} />
      <ProjectFilesSheet open={filesOpen} onClose={() => setFilesOpen(false)} />

      <Sheet
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        title="Rename Session"
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setRenameOpen(false)} className="rounded-full px-4 py-2 text-[14px] text-[var(--vyme-text-2)] hover:bg-white/8">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                void patchSession(session.id, { title: renameText.trim() || 'New Chat' });
                setRenameOpen(false);
              }}
              className="rounded-full bg-white px-4 py-2 text-[14px] font-medium text-black hover:bg-white/90"
            >
              Save
            </button>
          </div>
        }
      >
        <input
          autoFocus
          value={renameText}
          onChange={(e) => setRenameText(e.target.value)}
          placeholder="Session name"
          className="w-full rounded-[12px] border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2.5 font-sans-app text-[15px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)] focus:border-white/30"
        />
      </Sheet>

      <ConfirmDialog
        open={deleteOpen}
        title="Delete chat"
        message={`Delete "${session.title || 'New Chat'}"? All messages in this session will be cleared and cannot be undone.`}
        pendingLabel="Deleting"
        onCancel={() => setDeleteOpen(false)}
        onConfirm={async () => {
          const toastId = showToast(`Deleting "${session.title || 'New Chat'}"…`, 'loading');
          const ok = await deleteSession(session.id);
          if (ok) {
            updateToast(toastId, { message: 'Chat deleted', kind: 'success' });
            setDeleteOpen(false);
          } else {
            dismissToast(toastId);
          }
        }}
      />
    </div>
  );
}

function ChatMenuItem({ icon, label, onClick, destructive }: { icon: React.ReactNode; label: string; onClick: () => void; destructive?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left font-sans-app text-[14.5px] transition hover:bg-white/[0.06]',
        destructive ? 'text-[#f87171]' : 'text-[var(--vyme-text)]',
      )}
    >
      {icon}
      {label}
    </button>
  );
}
