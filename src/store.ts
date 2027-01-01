import { create } from 'zustand';
import type {
  AgentMode,
  AppMode,
  Attachment,
  ChatSession,
  ClientEvent,
  PermissionRequest,
  PlanApprovalRequest,
  QuestionRequest,
  ServerEvent,
  SessionDetail,
  StoredMessage,
  StreamState,
  VymeConfig,
  WorkspaceInfo,
} from '@shared/types';
import { deleteJson, getJson, patchJson, postJson, putJson } from './lib/api';
import { connectWs, onWsClose, onWsEvent, onWsOpen, reconnectWs, sendWs } from './lib/ws';
import { chatPath, connectorsPath, marketplacePath, navigate, parseRoute, savedViewQuery, settingsPath, skillsPath } from './lib/router';
import { readCache, removeCache, writeCache } from './lib/cache';

export type MainView = 'chat' | 'editor' | 'terminal' | 'git' | 'projects' | 'skills' | 'marketplace' | 'connectors' | 'connectorChats';

export interface HealthInfo {
  ok: boolean;
  name: string;
  version: string;
  workspace: string;
  workspaceName?: string;
  root?: string;
  configDir: string;
  configFile: string;
}

interface RetryInfo {
  attempt: number;
  maxRetries: number;
  error: string;
}

interface CompactionInfo {
  status: 'started' | 'done' | 'failed';
  message?: string;
}

interface ContextUsageInfo {
  tokens: number;
  budget: number;
  estimated: boolean;
}

export type ToastKind = 'info' | 'loading' | 'success' | 'error';

interface Toast {
  id: string;
  message: string;
  kind: ToastKind;
}

export interface ChatState {
  health: HealthInfo | null;
  config: VymeConfig | null;
  workspaces: WorkspaceInfo[];
  connected: boolean;
  initialized: boolean;
  /** Set when the first load (or a later session load) cannot reach the server. */
  bootError: string | null;

  sessions: ChatSession[];
  activeSessionId: string | null;
  detail: SessionDetail | null;
  running: Record<string, boolean>;
  streaming: Record<string, StreamState>;
  permissions: PermissionRequest[];
  questions: QuestionRequest[];
  plans: PlanApprovalRequest[];
  retries: Record<string, RetryInfo>;
  compactions: Record<string, CompactionInfo>;
  contextUsage: Record<string, ContextUsageInfo>;
  toolCapWarnings: Record<string, { used: number; cap: number }>;
  errors: Record<string, string>;
  toasts: Toast[];
  drawerBusy: Record<string, boolean>;

  // UI
  view: MainView;
  drawerOpen: boolean;
  settingsOpen: boolean;
  settingsSection: string;
  /** True when Settings was opened from the mobile drawer, so Back reopens it. */
  restoreDrawerOnBack: boolean;
  uiAppMode: AppMode;
  sidebarOpen: boolean;
  openFileRequest: { path: string; ts: number } | null;
  /** A received attachment that the user chose to attach to the composer input. */
  composerAttachment: Attachment | null;

  init: () => Promise<void>;
  /** Try the first load again after a network problem. */
  retryConnection: () => Promise<void>;
  resume: () => Promise<void>;
  refreshConfig: () => Promise<void>;
  refreshWorkspaces: () => Promise<void>;
  switchWorkspace: (name: string) => Promise<void>;
  createWorkspace: (name: string) => Promise<void>;
  deleteWorkspace: (name: string) => Promise<void>;
  refreshSessions: (opts?: { background?: boolean }) => Promise<void>;
  selectSession: (id: string, opts?: { updateUrl?: boolean; background?: boolean }) => Promise<void>;
  newSession: (appMode?: AppMode) => Promise<void>;
  deleteSession: (id: string) => Promise<boolean>;
  editMessage: (sessionId: string, messageId: string, content: string) => Promise<void>;
  deleteMessage: (sessionId: string, messageId: string) => Promise<void>;
  patchSession: (id: string, patch: Partial<ChatSession>) => Promise<ChatSession | null>;
  setSessionMode: (mode: AgentMode) => Promise<void>;
  setUiAppMode: (mode: AppMode) => Promise<void>;
  sendMessage: (text: string, attachments?: Attachment[]) => void;
  abort: () => void;
  respondPermission: (requestId: string, choice: 'once' | 'always' | 'reject') => void;
  respondQuestion: (requestId: string, answers: Record<string, string>) => void;
  respondPlan: (requestId: string, approved: boolean) => void;
  saveConfig: (next: VymeConfig) => Promise<void>;
  uploadAttachment: (file: File) => Promise<Attachment>;
  showToast: (message: string, kind?: ToastKind) => string;
  updateToast: (id: string, patch: { message?: string; kind?: ToastKind }) => void;
  dismissToast: (id: string) => void;
  setView: (view: MainView) => void;
  setDrawerOpen: (open: boolean) => void;
  openSettings: (section?: string) => void;
  closeSettings: () => void;
  openFileInEditor: (path: string) => void;
  clearOpenFileRequest: () => void;
  attachToComposer: (attachment: Attachment | null) => void;
}

let wsBound = false;
let toastSeq = 0;
const toastTimers = new Map<string, number>();

function scheduleToastDismiss(id: string, kind: ToastKind): void {
  const existing = toastTimers.get(id);
  if (existing != null) window.clearTimeout(existing);
  toastTimers.delete(id);
  if (kind === 'loading') return;
  const delay = kind === 'error' ? 6000 : kind === 'success' ? 3000 : 4200;
  const timer = window.setTimeout(() => {
    toastTimers.delete(id);
    useStore.getState().dismissToast(id);
  }, delay);
  toastTimers.set(id, timer);
}

function sortSessions(list: ChatSession[]): ChatSession[] {
  return [...list].sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.updatedAt - a.updatedAt);
}

function upsertMessage(messages: StoredMessage[], incoming: StoredMessage): StoredMessage[] {
  const idx = messages.findIndex((m) => m.id === incoming.id);
  if (idx >= 0) {
    const next = [...messages];
    next[idx] = { ...next[idx], ...incoming } as StoredMessage;
    return next;
  }
  return [...messages, incoming];
}

export const useStore = create<ChatState>((set, get) => {
  function handleEvent(event: ServerEvent): void {
    const state = get();
    switch (event.type) {
      case 'hello': {
        set({
          health: state.health
            ? { ...state.health, workspace: event.workspace, workspaceName: event.workspaceName || state.health.workspaceName, configDir: event.configDir }
            : state.health,
        });
        break;
      }
      case 'sync': {
        const snap = event.snapshot;
        const running: Record<string, boolean> = {};
        for (const id of snap.running) running[id] = true;
        const streaming: Record<string, StreamState> = {};
        for (const stream of snap.streams) streaming[stream.sessionId] = stream;
        set({
          running,
          streaming,
          permissions: snap.permissions,
          questions: snap.questions,
          plans: snap.plans,
          retries: snap.retries,
          compactions: snap.compactions,
          contextUsage: snap.contextUsage,
          toolCapWarnings: snap.toolCapWarnings,
        });
        break;
      }
      case 'workspace_changed': {
        set({
          health: state.health ? { ...state.health, workspace: event.workspace, workspaceName: event.workspaceName } : state.health,
          workspaces: event.workspaces,
          activeSessionId: null,
          detail: null,
          running: {},
          streaming: {},
          permissions: [],
          questions: [],
          plans: [],
          retries: {},
          compactions: {},
          errors: {},
        });
        void get().refreshSessions();
        break;
      }
      case 'session_updated': {
        const sessions = sortSessions(
          state.sessions.some((s) => s.id === event.session.id)
            ? state.sessions.map((s) => (s.id === event.session.id ? event.session : s))
            : [event.session, ...state.sessions],
        );
        const detail =
          state.detail && state.detail.session.id === event.session.id
            ? { ...state.detail, session: event.session }
            : state.detail;
        set({ sessions, detail });
        break;
      }
      case 'session_deleted': {
        removeCache(`session:${event.sessionId}`);
        const sessions = state.sessions.filter((s) => s.id !== event.sessionId);
        const patch: Partial<ChatState> = { sessions };
        if (state.activeSessionId === event.sessionId) {
          patch.activeSessionId = null;
          patch.detail = null;
        }
        set(patch as ChatState);
        if (state.activeSessionId === event.sessionId) {
          void get().refreshSessions();
        }
        break;
      }
      case 'message_added': {
        if (state.detail && state.detail.session.id === event.sessionId) {
          const messages = upsertMessage(state.detail.messages, event.message);
          const streaming = { ...state.streaming };
          if (event.message.role === 'assistant' && streaming[event.sessionId]?.messageId === event.message.id) {
            delete streaming[event.sessionId];
          }
          set({ detail: { ...state.detail, messages }, streaming });
        }
        // also update session updatedAt ordering if needed later
        break;
      }
      case 'message_updated': {
        if (state.detail && state.detail.session.id === event.sessionId) {
          const messages = state.detail.messages.map((m) => (m.id === event.message.id ? event.message : m));
          set({ detail: { ...state.detail, messages } });
        }
        break;
      }
      case 'messages_deleted': {
        if (state.detail && state.detail.session.id === event.sessionId) {
          const ids = new Set(event.messageIds);
          set({ detail: { ...state.detail, messages: state.detail.messages.filter((m) => !ids.has(m.id)) } });
        }
        break;
      }
      case 'assistant_stream': {
        set({ streaming: { ...state.streaming, [event.state.sessionId]: event.state } });
        break;
      }
      case 'tool_start': {
        if (state.detail && state.detail.session.id === event.sessionId) {
          const messages = upsertMessage(state.detail.messages, event.message);
          set({ detail: { ...state.detail, messages } });
        }
        break;
      }
      case 'tool_progress': {
        if (state.detail && state.detail.session.id === event.sessionId) {
          const messages = state.detail.messages.map((m) =>
            m.role === 'tool' && m.toolCallId === event.toolCallId ? { ...m, liveOutput: event.liveOutput } : m,
          );
          set({ detail: { ...state.detail, messages } });
        }
        break;
      }
      case 'tool_result': {
        if (state.detail && state.detail.session.id === event.sessionId) {
          const messages = upsertMessage(state.detail.messages, event.message);
          set({ detail: { ...state.detail, messages } });
        }
        break;
      }
      case 'permission_request': {
        set({ permissions: [...state.permissions.filter((p) => p.requestId !== event.request.requestId), event.request] });
        break;
      }
      case 'permission_resolved': {
        set({ permissions: state.permissions.filter((p) => p.requestId !== event.requestId) });
        break;
      }
      case 'question_request': {
        set({ questions: [...state.questions.filter((q) => q.requestId !== event.request.requestId), event.request] });
        break;
      }
      case 'question_resolved': {
        set({ questions: state.questions.filter((q) => q.requestId !== event.requestId) });
        break;
      }
      case 'plan_approval': {
        set({ plans: [...state.plans.filter((p) => p.requestId !== event.request.requestId), event.request] });
        break;
      }
      case 'plan_resolved': {
        set({ plans: state.plans.filter((p) => p.requestId !== event.requestId) });
        break;
      }
      case 'agent_start': {
        const errors = { ...state.errors };
        delete errors[event.sessionId];
        set({
          running: { ...state.running, [event.sessionId]: true },
          errors,
          toolCapWarnings: { ...state.toolCapWarnings, [event.sessionId]: { used: 0, cap: 25 } },
        });
        break;
      }
      case 'agent_done': {
        const running = { ...state.running };
        delete running[event.sessionId];
        const streaming = { ...state.streaming };
        delete streaming[event.sessionId];
        const retries = { ...state.retries };
        delete retries[event.sessionId];
        const errors = { ...state.errors };
        if (event.error) errors[event.sessionId] = event.error;
        set({ running, streaming, retries, errors });
        void get().refreshSessions();
        break;
      }
      case 'context_usage': {
        set({
          contextUsage: {
            ...state.contextUsage,
            [event.sessionId]: { tokens: event.tokens, budget: event.budget, estimated: event.estimated },
          },
        });
        break;
      }
      case 'retry': {
        set({
          retries: {
            ...state.retries,
            [event.sessionId]: { attempt: event.attempt, maxRetries: event.maxRetries, error: event.error },
          },
        });
        break;
      }
      case 'compaction': {
        set({ compactions: { ...state.compactions, [event.sessionId]: { status: event.status, message: event.message } } });
        break;
      }
      case 'tool_cap_warning': {
        set({ toolCapWarnings: { ...state.toolCapWarnings, [event.sessionId]: { used: event.used, cap: event.cap } } });
        break;
      }
      case 'config_updated': {
        void get().refreshConfig();
        break;
      }
      case 'error': {
        if (event.sessionId) {
          set({ errors: { ...state.errors, [event.sessionId]: event.message } });
        } else {
          get().showToast(event.message, 'error');
        }
        break;
      }
      default:
        break;
    }
  }

  /** Apply the current URL route (used by browser back/forward and first load). */
  function applyLocationFromUrl(): void {
    const route = parseRoute();
    const state = get();
    const drawer = state.restoreDrawerOnBack;
    if (route.name === 'settings') {
      // Keep restoreDrawerOnBack: Back inside Settings must still reopen the drawer at the end.
      set({ settingsOpen: true, settingsSection: route.section === 'menu' ? 'menu' : route.section, drawerOpen: false });
      return;
    }
    if (route.name === 'editor' || route.name === 'terminal' || route.name === 'git') {
      set({ settingsOpen: false, view: route.name, drawerOpen: drawer, restoreDrawerOnBack: false });
      return;
    }
    if (route.name === 'projects') {
      set({ settingsOpen: false, view: 'projects', drawerOpen: drawer, restoreDrawerOnBack: false });
      return;
    }
    if (route.name === 'skills' || route.name === 'marketplace' || route.name === 'connectors' || route.name === 'connectorChats') {
      set({ settingsOpen: false, view: route.name, drawerOpen: drawer, restoreDrawerOnBack: false });
      return;
    }
    set({ settingsOpen: false, view: 'chat', drawerOpen: drawer, restoreDrawerOnBack: false });
    if (route.name === 'chat' && route.sessionId) {
      if (route.sessionId !== state.activeSessionId) void get().selectSession(route.sessionId, { updateUrl: false });
    } else if (!state.activeSessionId) {
      void get().refreshSessions();
    } else {
      navigate(chatPath(state.activeSessionId), { replace: true });
    }
  }

  function bindWs(): void {
    if (wsBound) return;
    wsBound = true;
    window.addEventListener('popstate', applyLocationFromUrl);
    connectWs();
    onWsEvent(handleEvent);
    onWsOpen(() => {
      set({ connected: true });
      // Ask for a fresh run snapshot right away so turns that kept running while offline resume cleanly.
      sendWs({ type: 'sync_request' });
      // Background refresh only: never change the current screen, drawer or open sheets.
      void get().refreshConfig();
      void get().refreshSessions({ background: true });
      const active = get().activeSessionId;
      if (active) void get().selectSession(active, { updateUrl: false, background: true });
    });
    onWsClose(() => set({ connected: false }));
  }

  return {
    health: null,
    config: null,
    workspaces: [],
    connected: false,
    initialized: false,
    bootError: null,

    sessions: [],
    activeSessionId: null,
    detail: null,
    running: {},
    streaming: {},
    permissions: [],
    questions: [],
    plans: [],
    retries: {},
    compactions: {},
    contextUsage: {},
    toolCapWarnings: {},
    errors: {},
    toasts: [],
    drawerBusy: {},

    view: 'chat',
    drawerOpen: false,
    settingsOpen: false,
    settingsSection: 'menu',
    restoreDrawerOnBack: false,
    uiAppMode: 'CODE',
    sidebarOpen: false,
    openFileRequest: null,
    composerAttachment: null,

    async init() {
      if (get().initialized) return;
      set({ initialized: true });
      // Show the last known data at once so a cold start does not flash empty lists.
      const cachedHealth = readCache<HealthInfo>('health');
      const cachedConfig = readCache<VymeConfig>('config');
      const cachedWorkspaces = readCache<{ workspaces: WorkspaceInfo[] }>('workspaces');
      const cachedSessions = readCache<ChatSession[]>('sessions');
      // Restore the last opened chat detail at once so a cold start (especially on Android) shows the chat.
      const startRoute = parseRoute();
      const cachedDetail =
        startRoute.name === 'chat' && startRoute.sessionId ? readCache<SessionDetail>(`session:${startRoute.sessionId}`) : null;
      if (cachedHealth || cachedConfig || cachedWorkspaces?.workspaces || cachedSessions || cachedDetail?.session) {
        set({
          ...(cachedHealth && !get().health ? { health: cachedHealth } : {}),
          ...(cachedConfig && !get().config ? { config: cachedConfig } : {}),
          ...(cachedWorkspaces?.workspaces ? { workspaces: cachedWorkspaces.workspaces } : {}),
          ...(cachedSessions ? { sessions: sortSessions(cachedSessions) } : {}),
          ...(cachedDetail?.session
            ? { activeSessionId: cachedDetail.session.id, detail: cachedDetail, uiAppMode: cachedDetail.session.appMode }
            : {}),
        });
      }
      bindWs();
      try {
        const [health, config, ws] = await Promise.all([
          getJson<HealthInfo>('/api/health', { timeoutMs: 12000 }),
          getJson<VymeConfig>('/api/config', { timeoutMs: 12000 }),
          getJson<{ workspaces: WorkspaceInfo[] }>('/api/workspaces', { timeoutMs: 12000 }),
        ]);
        set({ health, config, workspaces: ws.workspaces || [], bootError: null });
        writeCache('health', health);
        writeCache('config', config);
        writeCache('workspaces', ws);
      } catch (e) {
        set({ bootError: (e as Error).message });
        get().showToast(`Cannot reach the Vyme server: ${(e as Error).message}`, 'error');
      }
      await get().refreshSessions();
      const route = parseRoute();
      if (route.name === 'settings') {
        set({ settingsOpen: true, settingsSection: route.section === 'menu' ? 'menu' : route.section, drawerOpen: false });
      } else if (route.name === 'editor' || route.name === 'terminal' || route.name === 'git') {
        set({ settingsOpen: false, view: route.name, drawerOpen: false });
      } else if (route.name === 'skills' || route.name === 'marketplace' || route.name === 'connectors' || route.name === 'connectorChats') {
        set({ settingsOpen: false, view: route.name, drawerOpen: false });
      }
    },

    /** Second try after "Cannot reach the Vyme server". Never leaves the UI spinning. */
    async retryConnection() {
      set({ bootError: null });
      reconnectWs(true);
      try {
        const [health, config, ws] = await Promise.all([
          getJson<HealthInfo>('/api/health', { timeoutMs: 12000 }),
          getJson<VymeConfig>('/api/config', { timeoutMs: 12000 }),
          getJson<{ workspaces: WorkspaceInfo[] }>('/api/workspaces', { timeoutMs: 12000 }),
        ]);
        set({ health, config, workspaces: ws.workspaces || [], bootError: null });
        writeCache('health', health);
        writeCache('config', config);
        writeCache('workspaces', ws);
      } catch (e) {
        set({ bootError: (e as Error).message });
        return;
      }
      await get().refreshSessions();
    },

    /** Quietly refresh after the app returns from the background. UI state stays as it was. */
    async resume() {
      reconnectWs();
      await Promise.all([get().refreshConfig(), get().refreshWorkspaces(), get().refreshSessions({ background: true })]);
      const active = get().activeSessionId;
      if (active) await get().selectSession(active, { updateUrl: false, background: true });
    },

    async refreshConfig() {
      try {
        const config = await getJson<VymeConfig>('/api/config');
        set({ config });
        writeCache('config', config);
      } catch {
        /* ignore */
      }
    },

    async refreshWorkspaces() {
      try {
        const ws = await getJson<{ workspaces: WorkspaceInfo[] }>('/api/workspaces');
        set({ workspaces: ws.workspaces || [] });
        writeCache('workspaces', ws);
      } catch {
        /* ignore */
      }
    },

    async switchWorkspace(name) {
      try {
        await postJson('/api/workspaces/switch', { name });
      } catch (e) {
        get().showToast(`Could not switch project: ${(e as Error).message}`, 'error');
      }
    },

    async createWorkspace(name) {
      try {
        await postJson('/api/workspaces', { name });
      } catch (e) {
        get().showToast(`Could not create project: ${(e as Error).message}`, 'error');
        throw e;
      }
    },

    async deleteWorkspace(name) {
      try {
        await deleteJson(`/api/workspaces/${encodeURIComponent(name)}`);
      } catch (e) {
        get().showToast(`Could not delete project: ${(e as Error).message}`, 'error');
        throw e;
      }
    },

    async refreshSessions(opts) {
      const background = opts?.background === true;
      try {
        const json = await getJson<{ sessions: ChatSession[] } | ChatSession[]>('/api/sessions', { timeoutMs: 15000 });
        const all = Array.isArray(json) ? json : (json as unknown as { sessions: ChatSession[] }).sessions || [];
        const sessions = sortSessions(all);
        writeCache('sessions', sessions);
        const state = get();
        if (background) {
          // Update the list and the active chat's header only. Never navigate or change open sheets.
          set({ sessions });
          if (state.detail) {
            const fresh = sessions.find((s) => s.id === state.detail?.session.id);
            if (fresh) set({ detail: { ...state.detail, session: fresh } });
          }
          return;
        }
        const route = parseRoute();
        const onChatRoute = route.name === 'chat' || route.name === 'root';
        const routeSessionId = route.name === 'chat' ? route.sessionId : undefined;
        const desiredId = routeSessionId || state.activeSessionId || null;
        const active = desiredId ? sessions.find((s) => s.id === desiredId) : undefined;

        if (active) {
          set({ sessions });
          if (!state.detail || state.detail.session.id !== active.id) {
            await get().selectSession(active.id, { updateUrl: false });
          } else {
            set({ detail: { ...state.detail, session: active } });
          }
          if (onChatRoute && (route.name === 'root' || route.sessionId !== active.id)) {
            navigate(chatPath(active.id), { replace: true });
          }
          return;
        }

        const appMode = state.uiAppMode;
        const visible = sessions.filter((s) => s.appMode === appMode);
        if (visible.length > 0) {
          set({ sessions });
          await get().selectSession(visible[0].id, { updateUrl: false });
          if (onChatRoute) navigate(chatPath(visible[0].id), { replace: true });
          return;
        }
        // No session in this mode: create a fresh one.
        set({ sessions });
        try {
          const created = await postJson<ChatSession>('/api/sessions', { appMode });
          set({
            sessions: sortSessions([created, ...sessions]),
            activeSessionId: created.id,
            detail: { session: created, messages: [] },
          });
          if (onChatRoute) navigate(chatPath(created.id), { replace: true });
        } catch (e) {
          set({ bootError: `Could not start a chat: ${(e as Error).message}` });
        }
      } catch (e) {
        console.error('refreshSessions failed', e);
        if (!get().detail) set({ bootError: (e as Error).message });
      }
    },

    async selectSession(id, opts) {
      const updateUrl = opts?.updateUrl !== false;
      const background = opts?.background === true;
      const cached = readCache<SessionDetail>(`session:${id}`);
      if (!background && cached?.session && updateUrl) {
        // Show the cached chat at once; the fresh copy replaces it when it arrives.
        set({
          activeSessionId: id,
          detail: cached,
          uiAppMode: cached.session.appMode,
          drawerOpen: false,
          view: 'chat',
          settingsOpen: false,
        });
        navigate(chatPath(id));
      }
      try {
        const res = await getJson<{ detail: SessionDetail; running: boolean }>(`/api/sessions/${id}`);
        const state = get();
        const running = { ...state.running };
        if (res.running) running[id] = true;
        else delete running[id];
        if (background) {
          // Quiet refresh: skip if the user moved to another chat or screen while loading.
          if (get().activeSessionId !== id) return;
          set({ detail: res.detail, running, uiAppMode: res.detail.session.appMode });
          writeCache(`session:${id}`, res.detail);
          return;
        }
        set({
          activeSessionId: id,
          detail: res.detail,
          running,
          uiAppMode: res.detail.session.appMode,
          ...(updateUrl ? { drawerOpen: false, view: 'chat' as const, settingsOpen: false } : {}),
        });
        writeCache(`session:${id}`, res.detail);
        if (updateUrl) navigate(chatPath(id));
      } catch (e) {
        if (background) return;
        if (updateUrl) {
          get().showToast(`Could not open session: ${(e as Error).message}`, 'error');
          if (!cached?.session) {
            set({ activeSessionId: null, detail: null });
            navigate(chatPath(), { replace: true });
            void get().refreshSessions();
          }
        } else {
          const route = parseRoute();
          if (route.name === 'chat' || route.name === 'root') {
            set({ activeSessionId: null, detail: null });
            void get().refreshSessions();
          }
        }
      }
    },

    async newSession(appMode) {
      const mode = appMode || get().uiAppMode;
      try {
        const created = await postJson<ChatSession>('/api/sessions', { appMode: mode });
        set({
          sessions: sortSessions([created, ...get().sessions]),
          activeSessionId: created.id,
          detail: { session: created, messages: [] },
          drawerOpen: false,
          view: 'chat',
          settingsOpen: false,
          uiAppMode: mode,
        });
        navigate(chatPath(created.id));
      } catch (e) {
        get().showToast(`Could not create a chat: ${(e as Error).message}`, 'error');
      }
    },

    async deleteSession(id) {
      try {
        await deleteJson(`/api/sessions/${id}`);
        removeCache(`session:${id}`);
        return true;
      } catch (e) {
        get().showToast(`Could not delete session: ${(e as Error).message}`, 'error');
        return false;
      }
    },

    async editMessage(sessionId, messageId, content) {
      try {
        const res = await patchJson<{ message: StoredMessage }>(`/api/sessions/${sessionId}/messages/${encodeURIComponent(messageId)}`, { content });
        const state = get();
        if (state.detail && state.detail.session.id === sessionId) {
          const messages = state.detail.messages.map((m) => (m.id === messageId ? res.message : m));
          set({ detail: { ...state.detail, messages } });
        }
      } catch (e) {
        get().showToast(`Could not edit message: ${(e as Error).message}`, 'error');
      }
    },

    async deleteMessage(sessionId, messageId) {
      try {
        const res = await deleteJson<{ ok: boolean; messageIds: string[] }>(`/api/sessions/${sessionId}/messages/${encodeURIComponent(messageId)}`);
        const state = get();
        if (state.detail && state.detail.session.id === sessionId) {
          const ids = new Set(res.messageIds || [messageId]);
          set({ detail: { ...state.detail, messages: state.detail.messages.filter((m) => !ids.has(m.id)) } });
        }
      } catch (e) {
        get().showToast(`Could not delete message: ${(e as Error).message}`, 'error');
      }
    },

    async patchSession(id, patch) {
      try {
        const session = await patchJson<ChatSession>(`/api/sessions/${id}`, patch);
        const state = get();
        const sessions = sortSessions(
          state.sessions.some((s) => s.id === session.id)
            ? state.sessions.map((s) => (s.id === session.id ? session : s))
            : [session, ...state.sessions],
        );
        const detail = state.detail && state.detail.session.id === session.id ? { ...state.detail, session } : state.detail;
        set({ sessions, detail });
        return session;
      } catch (e) {
        get().showToast((e as Error).message, 'error');
        return null;
      }
    },

    async setSessionMode(mode) {
      const detail = get().detail;
      if (!detail) return;
      await get().patchSession(detail.session.id, { mode });
    },

    async setUiAppMode(mode) {
      const state = get();
      set({ uiAppMode: mode });
      const detail = state.detail;
      if (detail && detail.session.appMode !== mode) {
        await get().patchSession(detail.session.id, { appMode: mode });
        await get().refreshSessions();
      }
    },

    sendMessage(text, attachments = []) {
      const state = get();
      const id = state.activeSessionId;
      if (!id) return;
      if (state.running[id]) {
        // queue-like behavior: server rejects; just ignore here
        return;
      }
      set({ errors: Object.fromEntries(Object.entries(state.errors).filter(([k]) => k !== id)) });
      const event: ClientEvent = { type: 'chat_send', sessionId: id, text, attachments };
      sendWs(event);
    },

    abort() {
      const id = get().activeSessionId;
      if (id) sendWs({ type: 'abort', sessionId: id });
    },

    respondPermission(requestId, choice) {
      const state = get();
      const req = state.permissions.find((p) => p.requestId === requestId);
      if (!req) return;
      set({ permissions: state.permissions.filter((p) => p.requestId !== requestId) });
      sendWs({ type: 'permission_response', sessionId: req.sessionId, requestId, choice });
    },

    respondQuestion(requestId, answers) {
      const state = get();
      const req = state.questions.find((q) => q.requestId === requestId);
      if (!req) return;
      set({ questions: state.questions.filter((q) => q.requestId !== requestId) });
      sendWs({ type: 'question_response', sessionId: req.sessionId, requestId, answers });
    },

    respondPlan(requestId, approved) {
      const state = get();
      const req = state.plans.find((p) => p.requestId === requestId);
      if (!req) return;
      set({ plans: state.plans.filter((p) => p.requestId !== requestId) });
      sendWs({ type: 'plan_response', sessionId: req.sessionId, requestId, approved });
    },

    async saveConfig(next) {
      try {
        const saved = await putJson<VymeConfig>('/api/config', next);
        set({ config: saved });
      } catch (e) {
        get().showToast(`Could not save config: ${(e as Error).message}`, 'error');
        throw e;
      }
    },

    async uploadAttachment(file) {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Could not read the file'));
        reader.readAsDataURL(file);
      });
      const attachment = await postJson<Attachment>('/api/attachments', {
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        dataUrl,
      });
      return attachment;
    },

    showToast(message, kind = 'info') {
      const id = `t${++toastSeq}`;
      set({ toasts: [...get().toasts, { id, message, kind }] });
      scheduleToastDismiss(id, kind);
      return id;
    },

    updateToast(id, patch) {
      const toasts = get().toasts.map((t) => (t.id === id ? { ...t, ...patch } : t));
      const updated = toasts.find((t) => t.id === id);
      set({ toasts });
      if (updated) scheduleToastDismiss(id, updated.kind);
    },

    dismissToast(id) {
      const timer = toastTimers.get(id);
      if (timer != null) window.clearTimeout(timer);
      toastTimers.delete(id);
      set({ toasts: get().toasts.filter((t) => t.id !== id) });
    },

    setView(view) {
      const state = get();
      set({ view, drawerOpen: false, settingsOpen: false });
      if (view === 'chat') {
        navigate(chatPath(state.activeSessionId));
      } else if (view === 'editor' || view === 'terminal' || view === 'git') {
        navigate(`/${view}${savedViewQuery(`/${view}`)}`);
      } else if (view === 'skills') {
        navigate(skillsPath());
      } else if (view === 'marketplace') {
        navigate(marketplacePath());
      } else if (view === 'connectors') {
        navigate(connectorsPath());
      } else if (view === 'connectorChats') {
        // The link id lives in the query string; the caller navigates with connectorChatsPath().
      } else {
        navigate('/projects');
      }
    },

    setDrawerOpen(open) {
      set({ drawerOpen: open });
    },

    openSettings(section = 'menu') {
      const next = section || 'menu';
      const current = get();
      const wasOpen = current.settingsOpen;
      set({
        settingsOpen: true,
        settingsSection: next,
        drawerOpen: false,
        ...(wasOpen ? {} : { restoreDrawerOnBack: current.drawerOpen }),
      });
      // Opening a sub-page pushes a new history entry so Back returns to the Settings list.
      // Going back to the list (fallback when there is no history) replaces the entry.
      const replace = wasOpen && (next === 'menu' || next === current.settingsSection);
      navigate(settingsPath(next), { replace });
    },

    closeSettings() {
      const state = get();
      const drawer = state.restoreDrawerOnBack;
      set({ settingsOpen: false, settingsSection: 'menu', restoreDrawerOnBack: false, drawerOpen: drawer });
      if (state.view === 'editor' || state.view === 'terminal' || state.view === 'git') {
        navigate(`/${state.view}${savedViewQuery(`/${state.view}`)}`, { replace: true });
      } else {
        navigate(chatPath(state.activeSessionId), { replace: true });
      }
    },

    openFileInEditor(path) {
      const saved = savedViewQuery('/editor');
      const params = new URLSearchParams(saved.startsWith('?') ? saved.slice(1) : saved);
      const open = (params.get('open') || '').split(',').filter(Boolean);
      if (!open.includes(path)) open.push(path);
      params.set('open', open.join(','));
      params.set('file', path);
      set({ view: 'editor', drawerOpen: false, settingsOpen: false, openFileRequest: { path, ts: Date.now() } });
      navigate(`/editor?${params.toString()}`);
    },

    clearOpenFileRequest() {
      set({ openFileRequest: null });
    },

    attachToComposer(attachment) {
      set({ composerAttachment: attachment });
    },
  };
});

export function activeProviderFor(config: VymeConfig | null, session: ChatSession | null | undefined): { providerName: string; model: string } | null {
  if (!config) return null;
  if (session?.providerId && session.model) {
    const p = config.providers.find((x) => x.id === session.providerId);
    if (p) return { providerName: p.name, model: session.model };
  }
  if (config.defaultProviderId && config.defaultModel) {
    const p = config.providers.find((x) => x.id === config.defaultProviderId);
    if (p) return { providerName: p.name, model: config.defaultModel };
  }
  const enabled = config.providers.find((p) => p.isEnabled && (p.apiKey || (p.apiKeys && p.apiKeys.length)) && (p.selectedModel || p.defaultModel || p.models[0]));
  if (enabled) return { providerName: enabled.name, model: enabled.selectedModel || enabled.defaultModel || enabled.models[0] };
  return null;
}
