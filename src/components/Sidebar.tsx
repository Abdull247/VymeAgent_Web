import { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  Book,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Download,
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
  X,
} from 'lucide-react';
import type { AppMode, ChatSession, WorkspaceInfo } from '@shared/types';
import { useStore } from '../store';
import { Collapse, ConfirmDialog, Sheet } from './ui';
import { cn, timeAgo } from '../lib/utils';
import { getJson } from '../lib/api';

type InfoSheet = 'projects' | 'environments' | null;

const COLLAPSED_GROUPS_KEY = 'vyme:collapsedChatGroups';

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Group key for a chat: today, yesterday, or a local YYYY-MM-DD day. */
function sessionDayKey(ms: number, now: Date): string {
  const d = new Date(ms);
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function sessionDayLabel(key: string, ms: number): string {
  if (key === 'today') return 'Today';
  if (key === 'yesterday') return 'Yesterday';
  const d = new Date(ms);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}-${d.getFullYear()}`;
}

function readCollapsedGroups(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_GROUPS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/** Older day groups start collapsed; Today and Yesterday start open. */
function defaultCollapsed(key: string, hasActive: boolean): boolean {
  if (hasActive) return false;
  return key !== 'today' && key !== 'yesterday';
}

interface MenuAnchor {
  session: ChatSession;
  x: number;
  y: number;
}

/** Full sidebar body. `compact` is the desktop rail, otherwise the mobile drawer. */
export function SidebarPanel({ compact = false, onNavigate }: { compact?: boolean; onNavigate?: () => void }) {
  const sessions = useStore((s) => s.sessions);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const runningMap = useStore((s) => s.running);
  const view = useStore((s) => s.view);
  const settingsOpen = useStore((s) => s.settingsOpen);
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
  const updateToast = useStore((s) => s.updateToast);
  const dismissToast = useStore((s) => s.dismissToast);
  const workspaces = useStore((s) => s.workspaces);
  const switchWorkspace = useStore((s) => s.switchWorkspace);
  const createWorkspace = useStore((s) => s.createWorkspace);
  const deleteWorkspace = useStore((s) => s.deleteWorkspace);

  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [searchMode, setSearchMode] = useState(false);
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  const [renameTarget, setRenameTarget] = useState<ChatSession | null>(null);
  const [renameText, setRenameText] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<ChatSession | null>(null);
  const [infoSheet, setInfoSheet] = useState<InfoSheet>(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [creatingProject, setCreatingProject] = useState(false);
  const [deleteWorkspaceTarget, setDeleteWorkspaceTarget] = useState<WorkspaceInfo | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(readCollapsedGroups);

  const menuRef = useRef<HTMLDivElement>(null);
  const activeWorkspace = workspaces.find((w) => w.active)?.name || health?.workspaceName || 'default';

  const go = (fn: () => void) => {
    fn();
    onNavigate?.();
  };

  const openChat = async (s: ChatSession) => {
    onNavigate?.();
    if (s.id === activeSessionId && !settingsOpen && view === 'chat') return;
    const toastId = showToast(`Opening "${s.title || 'New Chat'}"…`, 'loading');
    await selectSession(s.id);
    dismissToast(toastId);
  };

  const openMenu = (session: ChatSession, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    setMenu({ session, x: Math.round(rect.right), y: Math.round(rect.bottom + 4) });
  };

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions
      .filter((s) => s.appMode === uiAppMode)
      .filter((s) => !q || (s.title || '').toLowerCase().includes(q))
      .sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.updatedAt - a.updatedAt);
  }, [sessions, uiAppMode, query]);

  const searching = query.trim().length > 0;

  const groups = useMemo(() => {
    const now = new Date();
    const map = new Map<string, { key: string; label: string; latest: number; sessions: ChatSession[] }>();
    for (const s of visible) {
      const key = sessionDayKey(s.updatedAt, now);
      let group = map.get(key);
      if (!group) {
        group = { key, label: sessionDayLabel(key, s.updatedAt), latest: s.updatedAt, sessions: [] };
        map.set(key, group);
      }
      group.latest = Math.max(group.latest, s.updatedAt);
      group.sessions.push(s);
    }
    return Array.from(map.values()).sort((a, b) => b.latest - a.latest);
  }, [visible]);

  const isGroupCollapsed = (key: string, hasActive: boolean): boolean => {
    if (searching) return false;
    const stored = collapsedGroups[key];
    if (typeof stored === 'boolean') return stored;
    return defaultCollapsed(key, hasActive);
  };

  const toggleGroup = (key: string, hasActive: boolean) => {
    setCollapsedGroups((prev) => {
      const stored = prev[key];
      const currently = searching ? false : typeof stored === 'boolean' ? stored : defaultCollapsed(key, hasActive);
      const next = { ...prev, [key]: !currently };
      try {
        window.localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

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
      <div className={cn('flex h-full w-full flex-col bg-[#0f0f0f] text-[var(--vyme-text)]', compact && 'border-r border-white/[0.06]')}>
        {/* Brand + mode */}
        <div className="shrink-0 px-3 pt-3">
          <div className="flex items-center gap-2">
            <span className="font-display text-[26px] leading-none tracking-tight">Vyme</span>
            <div className="relative">
              <button
                type="button"
                onClick={() => setModeMenuOpen((v) => !v)}
                className="flex items-center gap-1 rounded-full bg-white/[0.07] px-2.5 py-1 font-interface text-[12px] transition hover:bg-white/[0.12]"
              >
                {uiAppMode === 'CODE' ? 'Code' : 'Chat'}
                <ChevronDown size={13} className={cn('text-[var(--vyme-muted)] transition-transform', modeMenuOpen && 'rotate-180')} />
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
                      className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition hover:bg-white/[0.06]"
                    >
                      <span className="mt-0.5 text-[var(--vyme-text-2)]">{m === 'CODE' ? <Code2 size={15} /> : <Archive size={15} />}</span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 font-interface text-[13px] text-[var(--vyme-text)]">
                          {m === 'CODE' ? 'Code' : 'Chat'}
                          {m === uiAppMode && <Check size={13} />}
                        </span>
                        <span className="mt-0.5 block font-sans-app text-[11.5px] leading-snug text-[var(--vyme-muted)]">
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
              className="flex h-8 w-8 items-center justify-center rounded-md text-[var(--vyme-text-2)] transition hover:bg-white/[0.08] hover:text-[var(--vyme-text)]"
            >
              {searchMode ? <X size={16} /> : <Search size={16} />}
            </button>
          </div>
          {searchMode && (
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search chats"
              className="mt-2 w-full rounded-md bg-white/[0.06] px-2.5 py-1.5 font-sans-app text-[13px] outline-none placeholder:text-[var(--vyme-subtle)]"
            />
          )}
          <button
            type="button"
            onClick={() => go(() => void newSession())}
            className="mt-2.5 flex h-9 w-full items-center gap-2 rounded-md border border-white/[0.09] bg-white/[0.05] px-2.5 font-interface text-[13px] transition hover:bg-white/[0.1]"
          >
            <Plus size={15} strokeWidth={2} /> New chat
          </button>
        </div>

        {/* Workspace views */}
        <nav className="shrink-0 px-2 pt-3">
          <NavRow compact={compact} icon={<Folder size={16} strokeWidth={1.8} />} label="Projects" onClick={() => setInfoSheet('projects')} />
          <NavRow compact={compact} icon={<Book size={16} strokeWidth={1.8} />} label="Skills" active={(view === 'skills' || view === 'marketplace') && !settingsOpen} onClick={() => go(() => setView('skills'))} />
          <NavRow
            compact={compact}
            icon={<LayoutGrid size={16} strokeWidth={1.8} />}
            label="Connectors"
            active={view === 'connectors' && !settingsOpen}
            onClick={() => go(() => setView('connectors'))}
          />
          <NavRow
            compact={compact}
            icon={<Server size={16} strokeWidth={1.8} />}
            label="Environments"
            trailing={<span className="font-mono-app text-[11px] text-[var(--vyme-muted)]">local</span>}
            onClick={() => setInfoSheet('environments')}
          />
          <NavRow compact={compact} icon={<Code2 size={16} strokeWidth={1.8} />} label="Editor" active={view === 'editor' && !settingsOpen} onClick={() => go(() => setView('editor'))} />
          <NavRow compact={compact} icon={<Terminal size={16} strokeWidth={1.8} />} label="Terminal" active={view === 'terminal' && !settingsOpen} onClick={() => go(() => setView('terminal'))} />
          <NavRow compact={compact} icon={<GitBranch size={16} strokeWidth={1.8} />} label="Git" active={view === 'git' && !settingsOpen} onClick={() => go(() => setView('git'))} />
        </nav>

        {/* Chats */}
        <div className="mt-3 flex min-h-0 flex-1 flex-col">
          <div className="flex h-7 shrink-0 items-center px-3">
            <button
              type="button"
              onClick={() => setInfoSheet('projects')}
              className="flex min-w-0 items-center gap-1 font-interface text-[12px] text-[var(--vyme-muted)] transition hover:text-[var(--vyme-text)]"
            >
              <span className="truncate">{activeWorkspace}</span>
              <ChevronDown size={12} className="shrink-0" />
            </button>
            <div className="flex-1" />
            <button
              type="button"
              aria-label="Project files"
              title="Project files"
              onClick={() => go(() => setView('editor'))}
              className="flex h-6 w-6 items-center justify-center rounded text-[var(--vyme-muted)] transition hover:bg-white/[0.08] hover:text-[var(--vyme-text)]"
            >
              <Folder size={14} strokeWidth={1.8} />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {visible.length === 0 && (
              <div className="px-2 py-3 font-sans-app text-[12px] text-[var(--vyme-muted)]">{query ? 'No chats match' : 'No chats yet'}</div>
            )}
            {groups.map((group) => {
              const hasActive = group.sessions.some((s) => s.id === activeSessionId);
              const collapsed = isGroupCollapsed(group.key, hasActive);
              return (
                <div key={group.key} className="mb-0.5">
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.key, hasActive)}
                    aria-expanded={!collapsed}
                    className="flex w-full items-center gap-1 rounded-md px-2 pb-1 pt-2 text-left font-interface text-[11px] font-medium uppercase tracking-[0.12em] text-[var(--vyme-muted)] transition hover:text-[var(--vyme-text)]"
                  >
                    <ChevronRight
                      size={12}
                      strokeWidth={2.2}
                      className={cn('shrink-0 transition-transform duration-200', !collapsed && 'rotate-90')}
                    />
                    <span className="truncate">{group.label}</span>
                    <span className="ml-auto font-mono-app text-[10.5px] tracking-normal text-[var(--vyme-subtle)]">{group.sessions.length}</span>
                  </button>
                  <Collapse open={!collapsed}>
                    {group.sessions.map((s) => {
                      const active = s.id === activeSessionId && !settingsOpen;
                      const running = Boolean(runningMap[s.id]);
                      return (
                        <div
                          key={s.id}
                          className={cn(
                            'tap-row group relative flex h-8 items-center rounded-md pl-2 pr-1',
                            active ? 'bg-white/[0.1]' : 'hover:bg-white/[0.06]',
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => void openChat(s)}
                            className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left"
                          >
                            {running ? (
                              <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[#4ade80]" />
                            ) : s.isPinned ? (
                              <Pin size={11} className="shrink-0 text-[var(--vyme-muted)]" />
                            ) : null}
                            <span className={cn('min-w-0 flex-1 truncate font-sans-app text-[13px]', active ? 'text-[var(--vyme-text)]' : 'text-[var(--vyme-text-2)] group-hover:text-[var(--vyme-text)]')}>
                              {s.title || 'New Chat'}
                            </span>
                          </button>
                          <span className="hidden shrink-0 font-mono-app text-[10.5px] text-[var(--vyme-subtle)] group-hover:hidden md:block">{timeAgo(s.updatedAt)}</span>
                          <div className="flex shrink-0 items-center transition-opacity md:opacity-0 md:group-hover:opacity-100">
                            <button
                              type="button"
                              aria-label={s.isPinned ? 'Unpin chat' : 'Pin chat'}
                              title={s.isPinned ? 'Unpin' : 'Pin'}
                              onClick={() => void patchSession(s.id, { isPinned: !s.isPinned })}
                              className="flex h-6 w-6 items-center justify-center rounded text-[var(--vyme-muted)] transition hover:bg-white/10 hover:text-white"
                            >
                              {s.isPinned ? <PinOff size={13} /> : <Pin size={13} />}
                            </button>
                            <button
                              type="button"
                              aria-label="Chat options"
                              title="Options"
                              onClick={(e) => openMenu(s, e.currentTarget)}
                              className="flex h-6 w-6 items-center justify-center rounded text-[var(--vyme-muted)] transition hover:bg-white/10 hover:text-white"
                            >
                              <MoreHorizontal size={14} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </Collapse>
                </div>
              );
            })}
          </div>
        </div>
        {/* Bottom */}
        <div className="flex shrink-0 items-center gap-1 border-t border-white/[0.06] px-2 py-2">
          <button
            type="button"
            onClick={() => go(() => openSettings('menu'))}
            className={cn(
              'flex h-8 flex-1 items-center gap-2 rounded-md px-2 font-interface text-[13px] text-[var(--vyme-text-2)] transition hover:bg-white/[0.06] hover:text-[var(--vyme-text)]',
              settingsOpen && 'bg-white/[0.08] text-[var(--vyme-text)]',
            )}
          >
            <Settings size={15} strokeWidth={1.8} /> Settings
          </button>
          <button
            type="button"
            aria-label="New Chat"
            title="New Chat"
            onClick={() => go(() => void newSession())}
            className="flex h-8 w-8 items-center justify-center rounded-md bg-white text-[#141413] transition hover:bg-white/90"
          >
            <SquarePen size={15} strokeWidth={2} />
          </button>
        </div>
      </div>
      {/* Chat options menu. Portaled so the mobile drawer's transform does not clip or shrink it. */}
      {menu &&
        createPortal(
          <>
            <div className="fixed inset-0 z-[60]" onMouseDown={() => setMenu(null)} onContextMenu={(e) => e.preventDefault()} />
            <div
              className="fixed z-[61] w-[196px] overflow-hidden rounded-[12px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] py-1 shadow-2xl animate-pop"
              style={{ top: Math.min(menu.y, window.innerHeight - 210), right: Math.max(8, window.innerWidth - menu.x) }}
            >
            <div className="truncate px-3 pb-1 pt-1 font-interface text-[11px] text-[var(--vyme-muted)]">{menu.session.title || 'New Chat'}</div>
            <MenuRow
              icon={<Pencil size={15} />}
              label="Rename"
              onClick={() => {
                setRenameTarget(menu.session);
                setRenameText(menu.session.title || '');
                setMenu(null);
              }}
            />
            <MenuRow
              icon={menu.session.isPinned ? <PinOff size={15} /> : <Pin size={15} />}
              label={menu.session.isPinned ? 'Unpin' : 'Pin'}
              onClick={() => {
                void patchSession(menu.session.id, { isPinned: !menu.session.isPinned });
                setMenu(null);
              }}
            />
            <MenuRow
              icon={<Download size={15} />}
              label="Export"
              onClick={() => {
                void exportSession(menu.session);
                setMenu(null);
              }}
            />
            <div className="mx-2 my-1 h-px bg-[var(--vyme-border)]" />
            <MenuRow
              icon={<Trash2 size={15} />}
              label="Delete"
              destructive
              onClick={() => {
                setDeleteTarget(menu.session);
                setMenu(null);
              }}
            />
            </div>
          </>,
          document.body,
        )}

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
        pendingLabel="Deleting"
        onConfirm={async () => {
          if (!deleteTarget) return;
          const target = deleteTarget;
          const toastId = showToast(`Deleting "${target.title || 'New Chat'}"…`, 'loading');
          const ok = await deleteSession(target.id);
          if (ok) {
            updateToast(toastId, { message: 'Chat deleted', kind: 'success' });
            setDeleteTarget(null);
          } else {
            dismissToast(toastId);
          }
        }}
      />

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
                  <span className={cn('block truncate font-sans-app text-[16px]', ws.active ? 'font-medium text-[#4ade80]' : 'text-[var(--vyme-text)]')}>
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
          <div className="break-all px-1 font-mono-app text-[11px] text-[var(--vyme-subtle)]">{health?.workspace || '…'}</div>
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

/** Persistent desktop sidebar. Hidden on small screens, where the drawer is used. */
export function Sidebar() {
  return (
    <aside className="hidden h-full w-[268px] shrink-0 md:block">
      <SidebarPanel compact />
    </aside>
  );
}

function NavRow({
  icon,
  label,
  trailing,
  active,
  compact,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  trailing?: React.ReactNode;
  active?: boolean;
  compact?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex h-8 w-full items-center gap-2 rounded-md px-2 text-left transition-colors',
        compact ? 'text-[13px]' : 'text-[14px]',
        active ? 'bg-white/[0.1] text-[var(--vyme-text)]' : 'text-[var(--vyme-text-2)] hover:bg-white/[0.06] hover:text-[var(--vyme-text)]',
      )}
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate font-interface">{label}</span>
      {trailing}
    </button>
  );
}

function MenuRow({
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
        'flex h-8 w-full items-center gap-2.5 px-3 text-left font-interface text-[13px] transition hover:bg-white/[0.07]',
        destructive ? 'text-[#f87171]' : 'text-[var(--vyme-text)]',
      )}
    >
      {icon}
      {label}
    </button>
  );
}
