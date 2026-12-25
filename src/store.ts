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
import { connectWs, onWsClose, onWsEvent, onWsOpen, sendWs } from './lib/ws';

export type MainView = 'chat' | 'editor' | 'terminal' | 'git' | 'projects';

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

interface Toast {
  id: string;
  message: string;
  kind: 'info' | 'error';
}

export interface ChatState {
  health: HealthInfo | null;
  config: VymeConfig | null;
  workspaces: WorkspaceInfo[];
  connected: boolean;
  initialized: boolean;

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
  uiAppMode: AppMode;
  sidebarOpen: boolean;
  openFileRequest: { path: string; ts: number } | null;

  init: () => Promise<void>;
  refreshConfig: () => Promise<void>;
  refreshWorkspaces: () => Promise<void>;
  switchWorkspace: (name: string) => Promise<void>;
  createWorkspace: (name: string) => Promise<void>;
  deleteWorkspace: (name: string) => Promise<void>;
  refreshSessions: () => Promise<void>;
  selectSession: (id: string) => Promise<void>;
  newSession: (appMode?: AppMode) => Promise<void>;
  deleteSession: (id: string) => Promise<void>;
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
  showToast: (message: string, kind?: 'info' | 'error') => void;
  dismissToast: (id: string) => void;
  setView: (view: MainView) => void;
  setDrawerOpen: (open: boolean) => void;
  openSettings: (section?: string) => void;
  closeSettings: () => void;
  openFileInEditor: (path: string) => void;
  clearOpenFileRequest: () => void;
}

let wsBound = false;
let toastSeq = 0;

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

  function bindWs(): void {
    if (wsBound) return;
    wsBound = true;
    connectWs();
    onWsEvent(handleEvent);
    onWsOpen(() => {
      set({ connected: true });
      // Ask for a fresh run snapshot right away so turns that kept running while offline resume cleanly.
      sendWs({ type: 'sync_request' });
      void get().refreshConfig();
      void get().refreshSessions();
      const active = get().activeSessionId;
      if (active) void get().selectSession(active);
    });
    onWsClose(() => set({ connected: false }));
  }

  return {
    health: null,
    config: null,
    workspaces: [],
    connected: false,
    initialized: false,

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
    uiAppMode: 'CODE',
    sidebarOpen: false,
    openFileRequest: null,

    async init() {
      if (get().initialized) return;
      set({ initialized: true });
      bindWs();
      try {
        const [health, config, ws] = await Promise.all([
          getJson<HealthInfo>('/api/health'),
          getJson<VymeConfig>('/api/config'),
          getJson<{ workspaces: WorkspaceInfo[] }>('/api/workspaces'),
        ]);
        set({ health, config, workspaces: ws.workspaces || [] });
      } catch (e) {
        get().showToast(`Cannot reach the Vyme server: ${(e as Error).message}`, 'error');
      }
      await get().refreshSessions();
    },

    async refreshConfig() {
      try {
        const config = await getJson<VymeConfig>('/api/config');
        set({ config });
      } catch {
        /* ignore */
      }
    },

    async refreshWorkspaces() {
      try {
        const ws = await getJson<{ workspaces: WorkspaceInfo[] }>('/api/workspaces');
        set({ workspaces: ws.workspaces || [] });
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

    async refreshSessions() {
      try {
        const json = await getJson<{ sessions: ChatSession[] } | ChatSession[]>('/api/sessions');
        const all = Array.isArray(json) ? json : (json as unknown as { sessions: ChatSession[] }).sessions || [];
        let sessions = sortSessions(all);
        const state = get();
        const appMode = state.uiAppMode;
        const visible = sessions.filter((s) => s.appMode === appMode);

        if (state.activeSessionId && sessions.some((s) => s.id === state.activeSessionId)) {
          set({ sessions });
          const active = sessions.find((s) => s.id === state.activeSessionId)!;
          if (!state.detail || state.detail.session.id !== active.id) {
            await get().selectSession(active.id);
          } else {
            set({ detail: { ...state.detail, session: active } });
          }
          return;
        }
        if (visible.length > 0) {
          set({ sessions });
          await get().selectSession(visible[0].id);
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
        } catch {
          /* ignore */
        }
      } catch (e) {
        console.error('refreshSessions failed', e);
      }
    },

    async selectSession(id) {
      try {
        const res = await getJson<{ detail: SessionDetail; running: boolean }>(`/api/sessions/${id}`);
        const state = get();
        const running = { ...state.running };
        if (res.running) running[id] = true;
        else delete running[id];
        set({
          activeSessionId: id,
          detail: res.detail,
          running,
          uiAppMode: res.detail.session.appMode,
          drawerOpen: false,
        });
      } catch (e) {
        get().showToast(`Could not open session: ${(e as Error).message}`, 'error');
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
          uiAppMode: mode,
        });
      } catch (e) {
        get().showToast(`Could not create a chat: ${(e as Error).message}`, 'error');
      }
    },

    async deleteSession(id) {
      try {
        await deleteJson(`/api/sessions/${id}`);
      } catch (e) {
        get().showToast(`Could not delete session: ${(e as Error).message}`, 'error');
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
      window.setTimeout(() => get().dismissToast(id), 4200);
    },

    dismissToast(id) {
      set({ toasts: get().toasts.filter((t) => t.id !== id) });
    },

    setView(view) {
      set({ view, drawerOpen: false });
    },

    setDrawerOpen(open) {
      set({ drawerOpen: open });
    },

    openSettings(section = 'menu') {
      set({ settingsOpen: true, settingsSection: section, drawerOpen: false });
    },

    closeSettings() {
      set({ settingsOpen: false });
    },

    openFileInEditor(path) {
      set({ openFileRequest: { path, ts: Date.now() }, view: 'editor', drawerOpen: false });
    },

    clearOpenFileRequest() {
      set({ openFileRequest: null });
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
