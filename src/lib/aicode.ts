// Client for the hosted AiCode Pro backend (the service the mobile app uses).
//
// The backend did not support browsers, so it now answers CORS preflight
// requests and accepts a `web` auth mode: POST /api/connectors/users creates a
// user plus a web device and returns an opaque token (aicw_...) that the
// browser keeps in localStorage. Every call sends it as `x-web-token`.

import { apiUrl } from './servers';

export const DEFAULT_BASE_URL = 'https://aicodepro.onrender.com';

const BASE_URL_KEY = 'vyme:aicode:baseUrl';
const SESSION_KEY = 'vyme:aicode:webSession';

export interface WebSession {
  token: string;
  tokenType: string;
  userId: string;
  deviceFid: string;
  deviceName: string;
  createdAt: string;
}

export interface DeviceInfo {
  id: string;
  fid: string;
  name?: string | null;
  platform?: string | null;
  createdAt?: string;
  lastSeenAt?: string | null;
}

export interface IdentityInfo {
  id: string;
  authMode: string;
  label?: string | null;
  createdAt?: string;
  lastUsedAt?: string | null;
}

export interface MeResponse {
  user: { id: string; handle?: string | null; createdAt?: string };
  identities: IdentityInfo[];
  devices: DeviceInfo[];
}

export interface MarketplaceCategory {
  id: string;
  name: string;
  skillCount: number;
}

export interface MarketplaceSkillSummary {
  id: string;
  categoryId: string;
  name: string;
  description: string;
  creator?: string | null;
  publishedAt?: string | null;
  version?: string | null;
  scope?: 'global' | 'project';
  requiredTools?: string[];
}

export interface MarketplaceSkillDetail extends MarketplaceSkillSummary {
  instructions: string;
}

export interface MarketplacePage {
  items: MarketplaceSkillSummary[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface ConnectionProvider {
  id: string;
  name: string;
  description?: string;
  available: boolean;
  configured?: boolean;
  missingConfig?: string[];
  auth?: string;
  redirectUri?: string | null;
  sessionStorageModes?: string[];
  defaultSessionStorage?: string;
}

export type LinkStatus = 'pending' | 'linked' | 'disconnected' | 'logged_out';

export interface WhatsAppLink {
  id: string;
  provider: string;
  status: LinkStatus;
  sessionStorage: 'disk' | 'db';
  device?: DeviceInfo | null;
  phoneNumber?: string | null;
  jid?: string | null;
  qr?: string | null;
  qrUpdatedAt?: string | null;
  /** 8 character code for the "link with phone number" flow. */
  pairingCode?: string | null;
  pairingCodeUpdatedAt?: string | null;
  connected: boolean;
  active: boolean;
  lastError?: string | null;
  createdAt: string;
  linkedAt?: string | null;
}

export class AicodeError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'AicodeError';
    this.status = status;
    this.code = code;
  }
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* private mode or full quota: the page still works for this session */
  }
}

/** Base URL, with an optional override saved in localStorage. */
export function getBaseUrl(): string {
  const saved = readStorage(BASE_URL_KEY);
  const url = (saved || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  return url || DEFAULT_BASE_URL;
}

export function setBaseUrl(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  writeStorage(BASE_URL_KEY, clean && clean !== DEFAULT_BASE_URL ? clean : null);
}

export function baseUrlHost(): string {
  return getBaseUrl().replace(/^https?:\/\//, '');
}

export function getSession(): WebSession | null {
  const raw = readStorage(SESSION_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<WebSession>;
    if (!parsed || typeof parsed.token !== 'string' || !parsed.token.startsWith('aicw_')) return null;
    return {
      token: parsed.token,
      tokenType: parsed.tokenType || 'x-web-token',
      userId: parsed.userId || '',
      deviceFid: parsed.deviceFid || '',
      deviceName: parsed.deviceName || 'Web browser',
      createdAt: parsed.createdAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function clearSession(): void {
  writeStorage(SESSION_KEY, null);
}

// The Vyme agent runs on this local server. Share the browser's connector
// session with it, so the agent can use the built-in WhatsApp tools on the
// linked account. The server stores it in ~/.vyme/connectors.json.
let lastSyncedKey = '';
let lastSyncedAt = 0;

function pushConnectorSession(session: WebSession, force = false): Promise<void> {
  const baseUrl = getBaseUrl();
  const key = `${baseUrl}|${session.token}`;
  const now = Date.now();
  if (!force && key === lastSyncedKey && now - lastSyncedAt < 30_000) return Promise.resolve();
  lastSyncedKey = key;
  lastSyncedAt = now;
  return fetch(apiUrl('/api/connectors/session'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: session.token,
      baseUrl,
      userId: session.userId,
      deviceFid: session.deviceFid,
      deviceName: session.deviceName,
    }),
  })
    .then((res) => {
      if (!res.ok) lastSyncedKey = '';
    })
    .catch(() => {
      lastSyncedKey = '';
    });
}

/** Send the stored browser session to the local Vyme server for the agent tools. */
export async function syncConnectorSession(force = false): Promise<void> {
  const session = getSession();
  if (!session) return;
  await pushConnectorSession(session, force);
}

/** Forget the session locally and on the local Vyme server. */
export function forgetConnectorSession(): void {
  clearSession();
  lastSyncedKey = '';
  lastSyncedAt = 0;
  try {
    void fetch(apiUrl('/api/connectors/session'), { method: 'DELETE' }).catch(() => undefined);
  } catch {
    /* ignore */
  }
}

function saveSession(session: WebSession): WebSession {
  writeStorage(SESSION_KEY, JSON.stringify(session));
  void pushConnectorSession(session, true);
  return session;
}

function describeBrowser(): string {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'Browser';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Mac OS X/.test(ua)
      ? 'macOS'
      : /Android/.test(ua)
        ? 'Android'
        : /(iPhone|iPad)/.test(ua)
          ? 'iOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return os ? `Vyme web (${browser} on ${os})` : `Vyme web (${browser})`;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  token?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export async function aicodeRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, token, signal, timeoutMs = 30_000 } = options;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['x-web-token'] = token;

  let res: Response;
  try {
    res = await fetch(`${getBaseUrl()}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      mode: 'cors',
    });
  } catch (err) {
    const aborted = (err as Error).name === 'AbortError';
    throw new AicodeError(
      aborted ? 'The AiCode Pro server did not answer in time.' : 'Cannot reach the AiCode Pro server. Check your connection.',
      0,
      aborted ? 'TIMEOUT' : 'NETWORK',
    );
  } finally {
    window.clearTimeout(timer);
  }

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!res.ok) {
    const rec = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const err = (rec.error && typeof rec.error === 'object' ? rec.error : {}) as Record<string, unknown>;
    const message =
      (typeof err.message === 'string' && err.message) ||
      (typeof rec.message === 'string' && rec.message) ||
      (typeof data === 'string' && data.trim().slice(0, 300)) ||
      `Request failed (${res.status})`;
    const code = typeof err.code === 'string' ? err.code : `HTTP_${res.status}`;
    throw new AicodeError(message, res.status, code);
  }

  return data as T;
}

/**
 * Return the browser's web session, registering one on first use. The token is
 * the identity of this browser profile, so it is only created once and kept in
 * localStorage.
 */
export async function ensureSession(force = false): Promise<WebSession> {
  if (!force) {
    const existing = getSession();
    if (existing) {
      void pushConnectorSession(existing);
      return existing;
    }
  } else {
    clearSession();
  }

  const deviceName = describeBrowser();
  const res = await aicodeRequest<{
    token: string;
    tokenType?: string;
    user: { id: string };
    device: DeviceInfo;
  }>('/api/connectors/users', {
    method: 'POST',
    body: { authMode: 'web', deviceName, platform: 'web' },
  });

  return saveSession({
    token: res.token,
    tokenType: res.tokenType || 'x-web-token',
    userId: res.user?.id || '',
    deviceFid: res.device?.fid || '',
    deviceName: res.device?.name || deviceName,
    createdAt: new Date().toISOString(),
  });
}

/** Run a request with the stored web token; a 401 drops the token and retries once. */
export async function sessionRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  let session = await ensureSession();
  try {
    return await aicodeRequest<T>(path, { ...options, token: session.token });
  } catch (err) {
    if (err instanceof AicodeError && err.status === 401) {
      session = await ensureSession(true);
      return aicodeRequest<T>(path, { ...options, token: session.token });
    }
    throw err;
  }
}

// ---------------- marketplace ----------------

export function listMarketplaceCategories(signal?: AbortSignal): Promise<MarketplaceCategory[]> {
  return aicodeRequest<{ categories?: MarketplaceCategory[] }>('/api/marketplace/categories', { signal }).then(
    (res) => res.categories || [],
  );
}

export function listMarketplaceSkills(
  params: { categoryId?: string | null; page?: number; pageSize?: number } = {},
  signal?: AbortSignal,
): Promise<MarketplacePage> {
  const search = new URLSearchParams();
  if (params.categoryId) search.set('category', params.categoryId);
  search.set('page', String(params.page ?? 1));
  search.set('pageSize', String(params.pageSize ?? 20));
  return aicodeRequest<MarketplacePage>(`/api/marketplace/skills?${search.toString()}`, { signal });
}

export function getMarketplaceSkill(id: string, signal?: AbortSignal): Promise<MarketplaceSkillDetail> {
  return aicodeRequest<MarketplaceSkillDetail>(`/api/marketplace/skills/${encodeURIComponent(id)}`, { signal });
}

// ---------------- connectors ----------------

export function listProviders(signal?: AbortSignal): Promise<ConnectionProvider[]> {
  return aicodeRequest<{ providers?: ConnectionProvider[] }>('/api/connectors/providers', { signal }).then(
    (res) => res.providers || [],
  );
}

export function getMe(): Promise<MeResponse> {
  return sessionRequest<MeResponse>('/api/connectors/users/me');
}

export function listWhatsAppLinks(): Promise<WhatsAppLink[]> {
  return sessionRequest<{ links?: WhatsAppLink[] }>('/api/connectors/whatsapp/links').then((res) => res.links || []);
}

export function createWhatsAppLink(): Promise<WhatsAppLink> {
  return sessionRequest<WhatsAppLink>('/api/connectors/whatsapp/links', {
    method: 'POST',
    body: { sessionStorage: 'db' },
    timeoutMs: 45_000,
  });
}

export function getWhatsAppLink(id: string): Promise<WhatsAppLink> {
  return sessionRequest<WhatsAppLink>(`/api/connectors/whatsapp/links/${encodeURIComponent(id)}`);
}

export function requestWhatsAppPairingCode(id: string, phoneNumber: string): Promise<WhatsAppLink> {
  return sessionRequest<WhatsAppLink>(`/api/connectors/whatsapp/links/${encodeURIComponent(id)}/pairing-code`, {
    method: 'POST',
    body: { phoneNumber },
    timeoutMs: 60_000,
  });
}

export function disconnectWhatsAppLink(id: string): Promise<WhatsAppLink> {
  return sessionRequest<WhatsAppLink>(`/api/connectors/whatsapp/links/${encodeURIComponent(id)}/disconnect`, {
    method: 'POST',
    timeoutMs: 30_000,
  });
}

export function connectWhatsAppLink(id: string): Promise<WhatsAppLink> {
  return sessionRequest<WhatsAppLink>(`/api/connectors/whatsapp/links/${encodeURIComponent(id)}/connect`, {
    method: 'POST',
    timeoutMs: 45_000,
  });
}

export function deleteWhatsAppLink(id: string): Promise<{ ok: boolean }> {
  return sessionRequest<{ ok: boolean }>(`/api/connectors/whatsapp/links/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// ---------------- YouTube ----------------

export interface YouTubeAccount {
  id: string;
  provider: string;
  channelId?: string | null;
  title?: string | null;
  handle?: string | null;
  email?: string | null;
  avatarUrl?: string | null;
  status: 'connected' | 'reauthorization_required' | 'disconnected' | string;
  grantedScopes?: string[];
  isDefault?: boolean;
  lastError?: string | null;
  uploadsPlaylistId?: string | null;
  connectedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
  url?: string | null;
}

export interface YouTubeConnectResponse {
  url: string;
  state: string;
  expiresInSeconds?: number;
  redirectUri?: string;
  scopes?: string[];
}

export function listYouTubeAccounts(): Promise<YouTubeAccount[]> {
  return sessionRequest<{ accounts?: YouTubeAccount[] }>('/api/connectors/youtube/accounts').then(
    (res) => res.accounts || [],
  );
}

export function connectYouTube(returnUrl: string): Promise<YouTubeConnectResponse> {
  return sessionRequest<YouTubeConnectResponse>('/api/connectors/youtube/connect', {
    method: 'POST',
    body: { returnUrl },
  });
}

export function setDefaultYouTubeAccount(id: string): Promise<{ account: YouTubeAccount }> {
  return sessionRequest<{ account: YouTubeAccount }>(
    `/api/connectors/youtube/accounts/${encodeURIComponent(id)}/default`,
    { method: 'POST' },
  );
}

export function deleteYouTubeAccount(id: string): Promise<{ ok: boolean }> {
  return sessionRequest<{ ok: boolean }>(`/api/connectors/youtube/accounts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// ---------------- Gmail ----------------

export interface GmailAccount {
  id: string;
  provider: string;
  email?: string | null;
  name?: string | null;
  title?: string | null;
  avatarUrl?: string | null;
  status: 'connected' | 'reauthorization_required' | 'disconnected' | string;
  grantedScopes?: string[];
  isDefault?: boolean;
  lastError?: string | null;
  messagesTotal?: number | null;
  threadsTotal?: number | null;
  connectedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface GmailConnectResponse {
  url: string;
  state: string;
  expiresInSeconds?: number;
  redirectUri?: string;
  scopes?: string[];
}

export function listGmailAccounts(): Promise<GmailAccount[]> {
  return sessionRequest<{ accounts?: GmailAccount[] }>('/api/connectors/gmail/accounts').then(
    (res) => res.accounts || [],
  );
}

export function connectGmail(returnUrl: string): Promise<GmailConnectResponse> {
  return sessionRequest<GmailConnectResponse>('/api/connectors/gmail/connect', {
    method: 'POST',
    body: { returnUrl },
  });
}

export function setDefaultGmailAccount(id: string): Promise<{ account: GmailAccount }> {
  return sessionRequest<{ account: GmailAccount }>(
    `/api/connectors/gmail/accounts/${encodeURIComponent(id)}/default`,
    { method: 'POST' },
  );
}

export function deleteGmailAccount(id: string): Promise<{ ok: boolean }> {
  return sessionRequest<{ ok: boolean }>(`/api/connectors/gmail/accounts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// ---------------- connector catalog, agent tools, settings and chats ----------------

export interface ConnectorCatalogEntry {
  id: string;
  name: string;
  description?: string;
  library?: string;
  status?: string;
  features?: string[];
  tools?: string[];
}

export interface ConnectorCatalog {
  version: number;
  connectors: ConnectorCatalogEntry[];
}

export interface WhatsAppToolParameter {
  name: string;
  type?: string;
  required?: boolean;
  description?: string;
}

export interface WhatsAppToolInfo {
  name: string;
  category?: string;
  description?: string;
  parameters?: WhatsAppToolParameter[];
}

export type AutoReplyScope = 'dm' | 'groups' | 'all';

export interface ConnectorSettings {
  autoReply: boolean;
  replyTo: AutoReplyScope;
  model: string;
  fallbackModels: string[];
  systemPrompt: string;
  allowedTools: string[];
  workspace: string;
  historyLimit: number;
  replyDelayMs: number;
  ignorePrefix: string;
}

export interface ConnectorSettingsResponse {
  linkId: string;
  settings: ConnectorSettings;
  updatedAt?: string | null;
  defaults: { model: string; llmConfigured: boolean; maxHistory: number };
  tools: WhatsAppToolInfo[];
}

export interface AgentChat {
  id: string;
  linkId: string;
  jid: string;
  name?: string | null;
  isGroup: boolean;
  lastMessageAt: string;
  lastMessagePreview?: string | null;
  messageCount: number;
  createdAt: string;
}

export interface AgentMessage {
  id: string;
  chatId: string;
  direction: 'in' | 'out';
  senderJid?: string | null;
  senderName?: string | null;
  text: string;
  createdAt: string;
}

export function getConnectorCatalog(signal?: AbortSignal): Promise<ConnectorCatalog> {
  return aicodeRequest<ConnectorCatalog>('/api/connectors/catalog', { signal });
}

export function listWhatsAppTools(): Promise<WhatsAppToolInfo[]> {
  return aicodeRequest<{ tools?: WhatsAppToolInfo[] }>('/api/connectors/whatsapp/tools').then((res) => res.tools || []);
}

export function getWhatsAppSettings(linkId: string): Promise<ConnectorSettingsResponse> {
  return sessionRequest<ConnectorSettingsResponse>(`/api/connectors/whatsapp/links/${encodeURIComponent(linkId)}/settings`);
}

export function saveWhatsAppSettings(
  linkId: string,
  settings: Partial<ConnectorSettings>,
): Promise<ConnectorSettingsResponse> {
  return sessionRequest<ConnectorSettingsResponse>(`/api/connectors/whatsapp/links/${encodeURIComponent(linkId)}/settings`, {
    method: 'PUT',
    body: settings,
  });
}

export function listWhatsAppAgentChats(linkId: string): Promise<AgentChat[]> {
  return sessionRequest<{ chats?: AgentChat[] }>(
    `/api/connectors/whatsapp/links/${encodeURIComponent(linkId)}/agent-chats`,
  ).then((res) => res.chats || []);
}

export function getWhatsAppAgentChatMessages(
  linkId: string,
  chatId: string,
  limit = 200,
): Promise<{ chat: AgentChat; messages: AgentMessage[] }> {
  return sessionRequest<{ chat: AgentChat; messages: AgentMessage[] }>(
    `/api/connectors/whatsapp/links/${encodeURIComponent(linkId)}/agent-chats/${encodeURIComponent(chatId)}/messages?limit=${limit}`,
  );
}

export function runWhatsAppTool(
  linkId: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<{ tool: string; result: unknown }> {
  return sessionRequest<{ tool: string; result: unknown }>(
    `/api/connectors/whatsapp/links/${encodeURIComponent(linkId)}/tools/${encodeURIComponent(tool)}`,
    { method: 'POST', body: args, timeoutMs: 60_000 },
  );
}

export function linkStatusLabel(
  link: Pick<WhatsAppLink, 'status' | 'connected'> & { pairingCode?: string | null },
): string {
  switch (link.status) {
    case 'linked':
      return link.connected ? 'Connected' : 'Linked (socket closed)';
    case 'pending':
      return link.pairingCode ? 'Waiting for the code' : 'Waiting for QR scan';
    case 'disconnected':
      return 'Disconnected';
    case 'logged_out':
      return 'Logged out on the phone';
    default:
      return 'Unknown';
  }
}
