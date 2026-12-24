import { useMemo, useState } from 'react';
import {
  Archive,
  Check,
  Code2,
  Folder,
  GitBranch,
  LayoutGrid,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Server,
  Settings,
  SquarePen,
  Terminal,
  Trash2,
  Download,
  ChevronDown,
  X,
} from 'lucide-react';
import type { AppMode, ChatSession, WorkspaceInfo } from '@shared/types';
import { useStore } from '../store';
import { ConfirmDialog, Sheet } from './ui';
import { cn, timeAgo } from '../lib/utils';
import { getJson } from '../lib/api';

interface DrawerProps {
  onOpenModel?: () => void;
}

export function Drawer({}: DrawerProps) {
  const drawerOpen = useStore((s) => s.drawerOpen);
  const setDrawerOpen = useStore((s) => s.setDrawerOpen);
  const sessions = useStore((s) => s.sessions);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const uiAppMode = useStore((s) => s.uiAppMode);
  const setUiAppMode = useStore((s) => s.setUiAppMode);
  const selectSession = useStore((s) => s.selectSession);
  const newSession = useStore((s) => s.newSession);
  const deleteSession = useStore((s) => s.deleteSession);
  const patchSession = useStore((s) => s.patchSession);
  const setView = useStore((s) => s.setView);
  const openSettings = useStore((s) => s.openSettings);
  const health = useStore((s) => s.health);
  const showToast = useStore((s) => s.showToast);
  const workspaces = useStore((s) => s.workspaces);
  const switchWorkspace = useStore((s) => s.switchWorkspace);
  const createWorkspace = useStore((s) => s.createWorkspace);
  const deleteWorkspace = useStore((s) => s.deleteWorkspace);

  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [searchMode, setSearchMode] = useState(false);
  const [query, setQuery] = useState('');
  const [actionSession, setActionSession] = useState<ChatSession | null>(null);
  const [renameTarget, setRenameTarget] = useState<ChatSession | null>(null);
  const [renameText, setRenameText] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<ChatSession | null>(null);
  const [infoSheet, setInfoSheet] = useState<'projects' | 'connectors' | 'environments' | null>(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [creatingProject, setCreatingProject] = useState(false);
  const [deleteWorkspaceTarget, setDeleteWorkspaceTarget] = useState<WorkspaceInfo | null>(null);

  const activeWorkspace = workspaces.find((w) => w.active)?.name || health?.workspaceName || 'default';

  const submitNewProject = async () => {
    const name = newProjectName.trim();
    if (!name || creatingProject) return;
    setCreatingProject(true);
    try {
      await createWorkspace(name);
      setNewProjectOpen(false);
      setNewProjectName('');
    } catch {
      /* toast shown by store */
    } finally {
      setCreatingProject(false);
    }
  };

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions
      .filter((s) => s.appMode === uiAppMode)
      .filter((s) => !q || (s.title || '').toLowerCase().includes(q))
      .sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.updatedAt - a.updatedAt);
  }, [sessions, uiAppMode, query]);

  if (!drawerOpen) return null;

  const close = () => {
    setModeMenuOpen(false);
    setSearchMode(false);
    setDrawerOpen(false);
  };

  const exportSession = async (session: ChatSession) => {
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

  return (
    <>
      <div className="fixed inset-0 z-50 flex">
        <div className="absolute inset-0 bg-black/60 animate-fade-in" onClick={close} />
        <aside className="relative z-10 flex h-full w-[320px] max-w-[84vw] flex-col bg-[#111111] shadow-2xl animate-[vyme-drawer-in_0.26s_cubic-bezier(0.16,1,0.3,1)_both]">
          {/* Header */}
          <div className="relative px-4 pt-3 pb-2">
            <div className="flex items-center gap-3">
              <span className="font-display text-[36px] leading-none tracking-tight text-[var(--vyme-text)]">Vyme</span>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setModeMenuOpen((v) => !v)}
                  className="flex items-center gap-1.5 rounded-full bg-[#262626] px-3 py-1.5 font-interface text-[15px] text-[var(--vyme-text)] transition hover:bg-[#303030]"
                >
                  {uiAppMode === 'CODE' ? 'Code' : 'Chat'}
                  <ChevronDown size={15} className={cn('text-[var(--vyme-muted)] transition-transform', modeMenuOpen && 'rotate-180')} />
                </button>
                {modeMenuOpen && (
                  <div className="absolute left-0 top-[calc(100%+6px)] z-30 w-[230px] overflow-hidden rounded-[14px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] shadow-2xl animate-pop">
                    {(['CODE', 'CHAT'] as AppMode[]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          setModeMenuOpen(false);
                          if (m !== uiAppMode) void setUiAppMode(m);
                        }}
                        className="flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left transition hover:bg-white/[0.06]"
                      >
                        <span className="mt-0.5 text-[var(--vyme-text-2)]">{m === 'CODE' ? <Code2 size={16} /> : <Archive size={16} />}</span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5 font-interface text-[14px] text-[var(--vyme-text)]">
                            {m === 'CODE' ? 'Code' : 'Chat'}
                            {m === uiAppMode && <Check size={14} />}
                          </span>
                          <span className="mt-0.5 block font-sans-app text-[12px] leading-snug text-[var(--vyme-muted)]">
                            {m === 'CODE' ? 'Full engineering agent, no tool cap' : 'Light conversation, 25 tool calls per turn'}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex-1" />
              <button
                type="button"
                aria-label="Search chats"
                onClick={() => setSearchMode((v) => !v)}
                className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--vyme-text-2)] hover:bg-white/10"
              >
                {searchMode ? <X size={18} /> : <Search size={18} />}
              </button>
            </div>
            {searchMode && (
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search chats"
                className="mt-2.5 w-full rounded-full bg-white/[0.07] px-3.5 py-2 font-sans-app text-[14px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)]"
              />
            )}
          </div>

          {/* Nav rows */}
          <div className="px-2.5 pt-1">
            <DrawerRow icon={<Archive size={21} strokeWidth={1.7} />} label="Projects" onClick={() => setInfoSheet('projects')} />
            <DrawerRow icon={<LayoutGrid size={21} strokeWidth={1.7} />} label="Connectors" onClick={() => setInfoSheet('connectors')} />
            <DrawerRow
              icon={<Server size={21} strokeWidth={1.7} />}
              label="Environments"
              trailing={
                <span className="flex items-center gap-1 font-mono-app text-[12px] text-[var(--vyme-muted)]">
                  local
                  <ChevronDown size={14} />
                </span>
              }
              onClick={() => setInfoSheet('environments')}
            />
            <DrawerRow icon={<Code2 size={21} strokeWidth={1.7} />} label="Editor" onClick={() => setView('editor')} />
            <DrawerRow icon={<Terminal size={21} strokeWidth={1.7} />} label="Terminal" onClick={() => setView('terminal')} />
            <DrawerRow icon={<GitBranch size={21} strokeWidth={1.7} />} label="Git" onClick={() => setView('git')} />
          </div>

          {/* Workspace + sessions */}
          <div className="mt-3 flex min-h-0 flex-1 flex-col">
            <div className="flex items-center justify-between px-4 pb-1">
              <button
                type="button"
                onClick={() => setInfoSheet('projects')}
                className="flex min-w-0 items-center gap-1.5 font-interface text-[13px] text-[var(--vyme-muted)] transition hover:text-[var(--vyme-text)]"
              >
                <span className="truncate">{activeWorkspace}</span>
                <ChevronDown size={13} className="shrink-0" />
              </button>
              <button
                type="button"
                aria-label="Project files"
                onClick={() => {
                  close();
                  setView('editor');
                }}
                className="rounded-full p-1.5 text-[var(--vyme-text-2)] hover:bg-white/10"
              >
                <Folder size={18} strokeWidth={1.7} />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-2">
              {visible.length === 0 && (
                <div className="px-3 py-4 font-sans-app text-[13px] text-[var(--vyme-muted)]">{query ? 'No chats match' : 'No chats yet'}</div>
              )}
              {visible.map((s) => {
                const active = s.id === activeSessionId;
                return (
                  <div
                    key={s.id}
                    className={cn(
                      'group relative flex items-center rounded-[20px] transition-colors',
                      active ? 'bg-[#333333]' : 'hover:bg-white/[0.05]',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => void selectSession(s.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 px-3.5 py-3 text-left"
                    >
                      {s.isPinned && <Pin size={13} className="shrink-0 text-[var(--vyme-muted)]" />}
                      <span className="min-w-0 flex-1 truncate font-sans-app text-[16px] text-[var(--vyme-text)]">{s.title || 'New Chat'}</span>
                      {active && <Check size={18} className="shrink-0 text-[var(--vyme-text)]" />}
                    </button>
                    <button
                      type="button"
                      aria-label="Chat actions"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActionSession(s);
                      }}
                      className="mr-1.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--vyme-muted)] opacity-0 transition hover:bg-white/10 hover:text-white group-hover:opacity-100"
                    >
                      <MoreHorizontal size={17} />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Bottom bar */}
          <div className="flex items-center justify-between px-4 pt-2 pb-4 pb-safe">
            <button
              type="button"
              aria-label="Settings"
              onClick={() => openSettings('menu')}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-[#262626] text-[var(--vyme-text)] transition hover:bg-[#323232]"
            >
              <Settings size={21} strokeWidth={1.7} />
            </button>
            <button
              type="button"
              aria-label="New Chat"
              title="New Chat"
              onClick={() => void newSession()}
              className="flex h-12 w-12 items-center justify-center rounded-full bg-white text-[#141413] shadow-lg transition hover:bg-white/90"
            >
              <SquarePen size={21} strokeWidth={2} />
            </button>
          </div>
        </aside>
      </div>

      {/* Session actions */}
      <Sheet open={Boolean(actionSession)} onClose={() => setActionSession(null)} title={actionSession?.title || 'New Chat'}>
        {actionSession && (
          <div className="space-y-1">
            <ActionRow
              icon={<Pencil size={17} />}
              label="Rename"
              onClick={() => {
                setRenameTarget(actionSession);
                setRenameText(actionSession.title || '');
                setActionSession(null);
              }}
            />
            <ActionRow
              icon={actionSession.isPinned ? <PinOff size={17} /> : <Pin size={17} />}
              label={actionSession.isPinned ? 'Unpin' : 'Pin'}
              onClick={() => {
                void patchSession(actionSession.id, { isPinned: !actionSession.isPinned });
                setActionSession(null);
              }}
            />
            <ActionRow
              icon={<Download size={17} />}
              label="Export Session"
              onClick={() => {
                void exportSession(actionSession);
                setActionSession(null);
              }}
            />
            <div className="px-1 pb-1 pt-2 font-mono-app text-[11px] text-[var(--vyme-subtle)]">
              {actionSession.appMode === 'CODE' ? 'Code' : 'Chat'} · {actionSession.mode} · {timeAgo(actionSession.updatedAt)}
            </div>
            <ActionRow
              icon={<Trash2 size={17} />}
              label="Delete"
              destructive
              onClick={() => {
                setDeleteTarget(actionSession);
                setActionSession(null);
              }}
            />
          </div>
        )}
      </Sheet>

      {/* Rename */}
      <Sheet
        open={Boolean(renameTarget)}
        onClose={() => setRenameTarget(null)}
        title="Rename Session"
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setRenameTarget(null)} className="rounded-full px-4 py-2 text-[14px] text-[var(--vyme-text-2)] hover:bg-white/8">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                if (renameTarget) void patchSession(renameTarget.id, { title: renameText.trim() || 'New Chat' });
                setRenameTarget(null);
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
        open={Boolean(deleteTarget)}
        title="Delete chat"
        message={`Delete "${deleteTarget?.title || 'New Chat'}"? All messages in this session will be cleared and cannot be undone.`}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) void deleteSession(deleteTarget.id);
          setDeleteTarget(null);
        }}
      />

      {/* Info sheets */}
      <Sheet open={infoSheet === 'projects'} onClose={() => setInfoSheet(null)} title="Projects">
        <div className="space-y-2.5">
          <div className="flex items-center justify-between px-1 pb-1">
            <span className="font-interface text-[13px] text-[var(--vyme-muted)]">
              {workspaces.length} project{workspaces.length === 1 ? '' : 's'} · each keeps its own chats and files
            </span>
            <button
              type="button"
              onClick={() => {
                setNewProjectOpen((v) => !v);
                setNewProjectName('');
              }}
              className="flex shrink-0 items-center gap-1.5 rounded-full bg-white/[0.07] px-3 py-1.5 font-interface text-[13px] text-[var(--vyme-text)] transition hover:bg-white/[0.12]"
            >
              <Plus size={15} /> New
            </button>
          </div>

          {newProjectOpen && (
            <div className="rounded-[16px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] p-3 animate-fade-up">
              <div className="font-interface text-[13px] text-[var(--vyme-text-2)]">New project</div>
              <div className="mt-2 flex gap-2">
                <input
                  autoFocus
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void submitNewProject();
                    }
                  }}
                  placeholder="my-project"
                  spellCheck={false}
                  className="min-w-0 flex-1 rounded-[10px] border border-[var(--vyme-border)] bg-white/[0.04] px-3 py-2 font-mono-app text-[13px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)] focus:border-white/30"
                />
                <button
                  type="button"
                  disabled={!newProjectName.trim() || creatingProject}
                  onClick={() => void submitNewProject()}
                  className="shrink-0 rounded-[10px] bg-white px-3.5 font-interface text-[13px] font-medium text-black hover:bg-white/90 disabled:opacity-35"
                >
                  Create
                </button>
              </div>
              <div className="mt-1.5 font-sans-app text-[11.5px] text-[var(--vyme-muted)]">
                Creates <span className="font-mono-app">projects/{newProjectName.trim() || 'name'}</span> and opens it.
              </div>
            </div>
          )}

          {workspaces.map((ws) => (
            <div
              key={ws.name}
              className={cn(
                'flex items-center gap-2 rounded-[16px] border px-3 py-3 transition',
                ws.active ? 'border-[#4ade80]/35 bg-[#4ade80]/[0.06]' : 'border-[var(--vyme-border)] bg-white/[0.03]',
              )}
            >
              <button
                type="button"
                disabled={ws.active}
                onClick={() => void switchWorkspace(ws.name)}
                className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-default"
              >
                <Folder size={19} className={ws.active ? 'shrink-0 text-[#4ade80]' : 'shrink-0 text-[var(--vyme-text-2)]'} />
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      'block truncate font-sans-app text-[16px]',
                      ws.active ? 'font-medium text-[#4ade80]' : 'text-[var(--vyme-text)]',
                    )}
                  >
                    {ws.name}
                  </span>
                  <span className="mt-0.5 block truncate font-mono-app text-[11px] text-[var(--vyme-muted)]">{ws.relPath}</span>
                </span>
              </button>
              {ws.active && (
                <span className="shrink-0 rounded-full bg-[#4ade80]/15 px-2.5 py-0.5 font-interface text-[11px] text-[#4ade80]">Active</span>
              )}
              {!ws.isDefault && (
                <button
                  type="button"
                  aria-label={`Delete ${ws.name}`}
                  onClick={() => setDeleteWorkspaceTarget(ws)}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#f87171] transition hover:bg-[#f87171]/15"
                >
                  <Trash2 size={16} />
                </button>
              )}
            </div>
          ))}

          <div className="px-1 pt-1 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
            Projects are folders inside the folder where the server was started. Switching a project stops running turns and closes terminal tabs. The agent, editor, terminal and Git always work inside the active project.
          </div>
          <div className="break-all px-1 font-mono-app text-[11px] text-[var(--vyme-subtle)]">
            {health?.workspace || '…'}
          </div>
        </div>
      </Sheet>

      <ConfirmDialog
        open={Boolean(deleteWorkspaceTarget)}
        title="Delete project"
        message={`Delete "${deleteWorkspaceTarget?.name}"? Its folder and all of its chats will be removed. This cannot be undone.`}
        onCancel={() => setDeleteWorkspaceTarget(null)}
        onConfirm={() => {
          if (deleteWorkspaceTarget) void deleteWorkspace(deleteWorkspaceTarget.name);
          setDeleteWorkspaceTarget(null);
        }}
      />
      <Sheet open={infoSheet === 'connectors'} onClose={() => setInfoSheet(null)} title="Connectors">
        <div className="py-2 font-sans-app text-[14px] leading-relaxed text-[var(--vyme-text-2)]">
          Connectors (MCP servers and external integrations) are not available in this first web version yet. The agent already has local tools for files, search, shell commands, a background terminal and the web.
        </div>
      </Sheet>
      <Sheet open={infoSheet === 'environments'} onClose={() => setInfoSheet(null)} title="Environments">
        <div className="space-y-2">
          <div className="flex items-center gap-3 rounded-[14px] border border-[var(--vyme-border)] bg-white/[0.04] px-4 py-3">
            <Server size={18} className="text-[var(--vyme-text-2)]" />
            <div className="flex-1">
              <div className="font-interface text-[14px] font-medium">Local machine</div>
              <div className="font-sans-app text-[12px] text-[var(--vyme-muted)]">Commands run in your shell at the workspace folder.</div>
            </div>
            <Check size={16} className="text-[#4ade80]" />
          </div>
          <div className="px-1 font-sans-app text-[13px] leading-relaxed text-[var(--vyme-muted)]">
            Remote SSH servers and cloud sandboxes are not part of this web version yet.
          </div>
        </div>
      </Sheet>
    </>
  );
}

function DrawerRow({
  icon,
  label,
  trailing,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  trailing?: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-5 rounded-[14px] px-3.5 py-2.5 text-left transition hover:bg-white/[0.05]">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center text-[var(--vyme-text)]">{icon}</span>
      <span className="flex-1 font-sans-app text-[18px] text-[var(--vyme-text)]">{label}</span>
      {trailing}
    </button>
  );
}

function ActionRow({
  icon,
  label,
  onClick,
  destructive,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  destructive?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-3 rounded-[12px] px-3.5 py-2.5 text-left font-sans-app text-[15px] transition hover:bg-white/[0.06]',
        destructive ? 'text-[#f87171]' : 'text-[var(--vyme-text)]',
      )}
    >
      {icon}
      {label}
    </button>
  );
}
