// Bridge from the Vyme agent to Vyme's built-in connectors.
//
// Connectors run on the hosted AiCode Pro backend. The browser keeps its web
// session token in localStorage; the web app also sends that session to this
// server (POST /api/connectors/session), which stores it in
// ~/.vyme/connectors.json. Agent tools then call the backend on the user's
// behalf, using the same WhatsApp tool endpoints as the auto-reply agent.

import fs from 'node:fs';
import path from 'node:path';
import { ASSETS_DIR, VYME_DIR } from './config.js';

export const DEFAULT_CONNECTOR_BASE_URL = 'https://aicodepro.onrender.com';

const SESSION_FILE = path.join(VYME_DIR, 'connectors.json');
const STATE_TTL_MS = 5000;
const MAX_RESULT_CHARS = 24000;

export interface ConnectorSession {
  token: string;
  baseUrl: string;
  userId?: string;
  deviceFid?: string;
  deviceName?: string;
  updatedAt: string;
}

export interface WhatsAppLinkInfo {
  id: string;
  status: string;
  connected?: boolean;
  active?: boolean;
  phoneNumber?: string | null;
  jid?: string | null;
  sessionStorage?: string;
  lastError?: string | null;
  createdAt?: string;
  linkedAt?: string | null;
}

export interface YouTubeAccountInfo {
  id: string;
  provider: string;
  channelId?: string | null;
  title?: string | null;
  handle?: string | null;
  email?: string | null;
  avatarUrl?: string | null;
  status: string;
  grantedScopes?: string[];
  isDefault?: boolean;
  lastError?: string | null;
  uploadsPlaylistId?: string | null;
  connectedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
  url?: string | null;
}

export interface GmailAccountInfo {
  id: string;
  provider: string;
  email?: string | null;
  name?: string | null;
  title?: string | null;
  avatarUrl?: string | null;
  status: string;
  grantedScopes?: string[];
  isDefault?: boolean;
  lastError?: string | null;
  messagesTotal?: number | null;
  threadsTotal?: number | null;
  connectedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface ConnectorState {
  configured: boolean;
  baseUrl: string;
  updatedAt?: string;
  links: WhatsAppLinkInfo[];
  activeLink: WhatsAppLinkInfo | null;
  error: string | null;
  youtubeAccounts: YouTubeAccountInfo[];
  activeYouTubeAccount: YouTubeAccountInfo | null;
  youtubeError: string | null;
  gmailAccounts: GmailAccountInfo[];
  activeGmailAccount: GmailAccountInfo | null;
  gmailError: string | null;
}

export interface ConnectorToolSpec {
  name: string;
  category: string;
  description: string;
  parameters: { name: string; type: string; required?: boolean; description?: string }[];
}

interface ConnectorToolFile {
  version: number;
  connector: { id: string; name: string };
  tools: ConnectorToolSpec[];
}

let cachedState: { state: ConnectorState; at: number } | null = null;
let whatsappToolSpecsCache: ConnectorToolSpec[] | null = null;
let youtubeToolSpecsCache: ConnectorToolSpec[] | null = null;
let gmailToolSpecsCache: ConnectorToolSpec[] | null = null;

function emptyState(error: string | null = null): ConnectorState {
  return {
    configured: Boolean(getConnectorSession()),
    baseUrl: getConnectorSession()?.baseUrl || DEFAULT_CONNECTOR_BASE_URL,
    links: [],
    activeLink: null,
    error,
    youtubeAccounts: [],
    activeYouTubeAccount: null,
    youtubeError: null,
    gmailAccounts: [],
    activeGmailAccount: null,
    gmailError: null,
  };
}

export function normalizeConnectorBaseUrl(value: unknown): string {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  if (!raw) return DEFAULT_CONNECTOR_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Connector base URL is not valid.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Connector base URL must start with http:// or https://');
  }
  return raw;
}

export function getConnectorSession(): ConnectorSession | null {
  try {
    if (!fs.existsSync(SESSION_FILE)) return null;
    const parsed = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8')) as Partial<ConnectorSession>;
    if (!parsed || typeof parsed.token !== 'string' || !parsed.token.startsWith('aicw_')) return null;
    return {
      token: parsed.token,
      baseUrl: normalizeConnectorBaseUrl(parsed.baseUrl),
      userId: typeof parsed.userId === 'string' ? parsed.userId : undefined,
      deviceFid: typeof parsed.deviceFid === 'string' ? parsed.deviceFid : undefined,
      deviceName: typeof parsed.deviceName === 'string' ? parsed.deviceName : undefined,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveConnectorSession(input: Record<string, unknown>): ConnectorState {
  const token = typeof input?.token === 'string' ? input.token.trim() : '';
  if (!token.startsWith('aicw_')) throw new Error('The connector session token is not valid.');
  const session: ConnectorSession = {
    token,
    baseUrl: normalizeConnectorBaseUrl(input.baseUrl),
    userId: typeof input.userId === 'string' ? input.userId : undefined,
    deviceFid: typeof input.deviceFid === 'string' ? input.deviceFid : undefined,
    deviceName: typeof input.deviceName === 'string' ? input.deviceName : undefined,
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(VYME_DIR, { recursive: true });
  fs.writeFileSync(SESSION_FILE, `${JSON.stringify(session, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(SESSION_FILE, 0o600);
  } catch {
    /* best effort on filesystems without chmod */
  }
  cachedState = null;
  return emptyState();
}

export function clearConnectorSession(): ConnectorState {
  try {
    if (fs.existsSync(SESSION_FILE)) fs.unlinkSync(SESSION_FILE);
  } catch {
    /* ignore */
  }
  cachedState = null;
  return emptyState();
}

/** The browser's session, without the secret token. */
export function publicConnectorSession(): Record<string, unknown> {
  const session = getConnectorSession();
  if (!session) {
    return { configured: false, baseUrl: DEFAULT_CONNECTOR_BASE_URL };
  }
  return {
    configured: true,
    baseUrl: session.baseUrl,
    userId: session.userId || null,
    deviceFid: session.deviceFid || null,
    deviceName: session.deviceName || null,
    updatedAt: session.updatedAt,
  };
}

function loadToolSpecFile(fileName: string): ConnectorToolSpec[] {
  try {
    const file = path.join(ASSETS_DIR, fileName);
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as ConnectorToolFile;
    return Array.isArray(parsed.tools) ? parsed.tools : [];
  } catch {
    return [];
  }
}

export function loadWhatsAppToolSpecs(): ConnectorToolSpec[] {
  if (!whatsappToolSpecsCache) whatsappToolSpecsCache = loadToolSpecFile('whatsapp_tools.json');
  return whatsappToolSpecsCache;
}

export function loadYouTubeToolSpecs(): ConnectorToolSpec[] {
  if (!youtubeToolSpecsCache) youtubeToolSpecsCache = loadToolSpecFile('youtube_tools.json');
  return youtubeToolSpecsCache;
}

export function loadGmailToolSpecs(): ConnectorToolSpec[] {
  if (!gmailToolSpecsCache) gmailToolSpecsCache = loadToolSpecFile('gmail_tools.json');
  return gmailToolSpecsCache;
}

export const READ_ONLY_WHATSAPP_TOOLS = new Set([
  'get_chat_list',
  'get_messages',
  'search_messages',
  'get_message_by_id',
  'fetch_history',
  'export_chat',
  'check_number',
  'get_profile',
  'get_profile_picture',
  'get_group_metadata',
  'get_group_invite_code',
  'get_pending_join_requests',
  'download_media',
  'get_media_type',
  'get_connection_status',
  'get_account_info',
  'get_labels',
  'get_catalog',
]);

export function whatsappToolName(raw: string): string {
  return `whatsapp_${raw}`;
}

export const READ_ONLY_YOUTUBE_TOOLS = new Set([
  'get_account_info',
  'get_channel',
  'get_channel_analytics',
  'get_video_analytics',
  'list_videos',
  'get_video',
  'search_videos',
  'list_playlists',
  'list_playlist_items',
  'list_comments',
  'list_live_broadcasts',
]);

export function youtubeToolName(raw: string): string {
  return `youtube_${raw}`;
}

export const READ_ONLY_GMAIL_TOOLS = new Set([
  'get_account_info',
  'get_profile',
  'list_labels',
  'list_messages',
  'search_messages',
  'get_message',
  'get_thread',
  'list_drafts',
  'get_draft',
]);

export function gmailToolName(raw: string): string {
  return `gmail_${raw}`;
}

function pickActiveGmailAccount(accounts: GmailAccountInfo[]): GmailAccountInfo | null {
  return (
    accounts.find((account) => account.isDefault && account.status === 'connected') ||
    accounts.find((account) => account.status === 'connected') ||
    accounts.find((account) => account.isDefault) ||
    accounts[0] ||
    null
  );
}

function pickActiveYouTubeAccount(accounts: YouTubeAccountInfo[]): YouTubeAccountInfo | null {
  return (
    accounts.find((account) => account.isDefault && account.status === 'connected') ||
    accounts.find((account) => account.status === 'connected') ||
    accounts.find((account) => account.isDefault) ||
    accounts[0] ||
    null
  );
}

function pickActiveLink(links: WhatsAppLinkInfo[]): WhatsAppLinkInfo | null {
  return (
    links.find((link) => link.status === 'linked' && link.connected) ||
    links.find((link) => link.status === 'linked') ||
    links.find((link) => link.status === 'pending') ||
    links.find((link) => link.status === 'disconnected') ||
    links[0] ||
    null
  );
}

class ConnectorApiError extends Error {
  code: string;
  status: number;
  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = 'ConnectorApiError';
    this.code = code;
    this.status = status;
  }
}

async function connectorRequest<T>(
  pathPart: string,
  options: { method?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<T> {
  const session = getConnectorSession();
  if (!session) {
    throw new ConnectorApiError(
      'No connector session is shared with the agent yet. Open Connectors in the sidebar, link an account once, then try again.',
      'CONNECTOR_NOT_CONFIGURED',
      0,
    );
  }
  const { method = 'GET', body, timeoutMs = 30000 } = options;
  const headers: Record<string, string> = { Accept: 'application/json', 'x-web-token': session.token };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${session.baseUrl}/api/connectors${pathPart}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e) {
    const aborted = (e as Error).name === 'AbortError';
    throw new ConnectorApiError(
      aborted
        ? 'The connector server did not answer in time.'
        : 'Cannot reach the connector server. Check the connection and the server URL in Connectors.',
      aborted ? 'TIMEOUT' : 'NETWORK',
      0,
    );
  } finally {
    clearTimeout(timer);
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
    const nested = (rec.error && typeof rec.error === 'object' ? rec.error : {}) as Record<string, unknown>;
    const message =
      (typeof nested.message === 'string' && nested.message) ||
      (typeof rec.message === 'string' && rec.message) ||
      `Connector request failed (${res.status})`;
    const code = typeof nested.code === 'string' ? nested.code : `HTTP_${res.status}`;
    if (res.status === 401) {
      throw new ConnectorApiError(
        'The connector session expired. Open Connectors in the sidebar so the browser can share a fresh session, then try again.',
        'CONNECTOR_SESSION_EXPIRED',
        401,
      );
    }
    throw new ConnectorApiError(message, code, res.status);
  }
  return data as T;
}

/** Refresh the list of linked WhatsApp links. Never throws; errors go in state.error. */
export async function refreshConnectorState(force = true): Promise<ConnectorState> {
  if (!force && cachedState && Date.now() - cachedState.at < STATE_TTL_MS) {
    return cachedState.state;
  }
  if (!getConnectorSession()) {
    const state = emptyState();
    cachedState = { state, at: Date.now() };
    return state;
  }
  try {
    const [waResult, ytResult, gmResult] = await Promise.allSettled([
      connectorRequest<{ links?: WhatsAppLinkInfo[] }>('/whatsapp/links', { timeoutMs: 15000 }),
      connectorRequest<{ accounts?: YouTubeAccountInfo[] }>('/youtube/accounts', { timeoutMs: 15000 }),
      connectorRequest<{ accounts?: GmailAccountInfo[] }>('/gmail/accounts', { timeoutMs: 15000 }),
    ]);
    const links =
      waResult.status === 'fulfilled' && Array.isArray(waResult.value?.links) ? waResult.value.links : [];
    const error =
      waResult.status === 'rejected' ? (waResult.reason as Error).message || 'Could not read WhatsApp links.' : null;
    const youtubeAccounts =
      ytResult.status === 'fulfilled' && Array.isArray(ytResult.value?.accounts) ? ytResult.value.accounts : [];
    let youtubeError: string | null = null;
    if (ytResult.status === 'rejected') {
      const reason = ytResult.reason as ConnectorApiError;
      youtubeError =
        reason?.status === 404
          ? 'The YouTube connector is not available on the server yet.'
          : reason?.message || 'Could not read YouTube accounts.';
    }
    const gmailAccounts =
      gmResult.status === 'fulfilled' && Array.isArray(gmResult.value?.accounts) ? gmResult.value.accounts : [];
    let gmailError: string | null = null;
    if (gmResult.status === 'rejected') {
      const reason = gmResult.reason as ConnectorApiError;
      gmailError =
        reason?.status === 404
          ? 'The Gmail connector is not available on the server yet.'
          : reason?.message || 'Could not read Gmail accounts.';
    }
    const state: ConnectorState = {
      configured: true,
      baseUrl: getConnectorSession()?.baseUrl || DEFAULT_CONNECTOR_BASE_URL,
      updatedAt: new Date().toISOString(),
      links,
      activeLink: pickActiveLink(links),
      error,
      youtubeAccounts,
      activeYouTubeAccount: pickActiveYouTubeAccount(youtubeAccounts),
      youtubeError,
      gmailAccounts,
      activeGmailAccount: pickActiveGmailAccount(gmailAccounts),
      gmailError,
    };
    cachedState = { state, at: Date.now() };
    return state;
  } catch (e) {
    const base = emptyState((e as Error).message);
    const state: ConnectorState = { ...base, updatedAt: new Date().toISOString() };
    cachedState = { state, at: Date.now() };
    return state;
  }
}

export function getConnectorState(): ConnectorState {
  return cachedState?.state || emptyState();
}

/** Short account list for the agent's runtime context. */
export function getConnectorPromptContext(): string {
  const session = getConnectorSession();
  if (!session) {
    return [
      '- No connector session is shared with this agent yet.',
      '- Connectors (WhatsApp, YouTube and Gmail) are built into Vyme. If the user asks to use WhatsApp, YouTube or Gmail, tell them to open Connectors in the sidebar and link their account once. The browser then shares the session with this agent automatically.',
    ].join('\n');
  }
  const state = getConnectorState();
  const lines = [`- Connector server: ${session.baseUrl}`];

  if (state.error) {
    lines.push(`- WhatsApp: could not read linked accounts: ${state.error}`);
  } else if (state.links.length === 0) {
    lines.push('- WhatsApp: no linked account yet. The user can link one from Connectors in the sidebar.');
  } else {
    for (const link of state.links) {
      const phone = link.phoneNumber ? `+${link.phoneNumber}` : link.jid || 'linked device';
      const connected = link.connected ? 'socket open' : 'socket closed';
      const active = state.activeLink && state.activeLink.id === link.id ? ' · used by the whatsapp_* tools' : '';
      lines.push(`- WhatsApp: ${phone} · status ${link.status} · ${connected}${active}`);
    }
  }

  if (state.youtubeError) {
    lines.push(`- YouTube: ${state.youtubeError}`);
  } else if (state.youtubeAccounts.length === 0) {
    lines.push('- YouTube: no connected channel yet. The user can connect one from Connectors in the sidebar.');
  } else {
    for (const account of state.youtubeAccounts) {
      const name = account.title || account.channelId || 'YouTube channel';
      const handle = account.handle ? ` (${account.handle})` : '';
      const active =
        state.activeYouTubeAccount && state.activeYouTubeAccount.id === account.id
          ? ' · used by the youtube_* tools'
          : '';
      lines.push(`- YouTube: ${name}${handle} · status ${account.status}${active}`);
    }
  }

  if (state.gmailError) {
    lines.push(`- Gmail: ${state.gmailError}`);
  } else if (state.gmailAccounts.length === 0) {
    lines.push('- Gmail: no connected account yet. The user can connect one from Connectors in the sidebar.');
  } else {
    for (const account of state.gmailAccounts) {
      const name = account.email || account.title || account.name || 'Gmail account';
      const active =
        state.activeGmailAccount && state.activeGmailAccount.id === account.id
          ? ' · used by the gmail_* tools'
          : '';
      lines.push(`- Gmail: ${name} · status ${account.status}${active}`);
    }
  }

  return lines.join('\n');
}

export interface WhatsAppToolCallResult {
  ok: boolean;
  data?: unknown;
  error?: string;
  code?: string;
}

function capResult(value: unknown, label = 'connector'): unknown {
  const text = JSON.stringify(value);
  if (text === undefined) return value;
  if (text.length <= MAX_RESULT_CHARS) return value;
  return {
    truncated: true,
    preview: `${text.slice(0, MAX_RESULT_CHARS)}…`,
    totalChars: text.length,
    note: `The ${label} tool result was too large. Ask for a smaller limit or a narrower query.`,
  };
}

/** Run one WhatsApp tool on the active link, using the browser's shared session. */
export async function callWhatsAppTool(toolName: string, args: Record<string, unknown>): Promise<WhatsAppToolCallResult> {
  try {
    const state = await refreshConnectorState(false);
    if (!state.configured) {
      return {
        ok: false,
        code: 'CONNECTOR_NOT_CONFIGURED',
        error:
          'No connector session is shared with the agent yet. Open Connectors in the sidebar and link the WhatsApp account once, then try again.',
      };
    }
    if (state.error) {
      return { ok: false, code: 'CONNECTOR_STATE_FAILED', error: state.error };
    }
    const link = state.activeLink;
    if (!link) {
      return {
        ok: false,
        code: 'NO_WHATSAPP_LINK',
        error: 'No WhatsApp account is linked. Open Connectors in the sidebar and link one first.',
      };
    }
    const data = await connectorRequest<{ tool: string; result: unknown }>(
      `/whatsapp/links/${encodeURIComponent(link.id)}/tools/${encodeURIComponent(toolName)}`,
      { method: 'POST', body: args, timeoutMs: 65000 },
    );
    return { ok: true, data: capResult(data, 'WhatsApp') };
  } catch (e) {
    const err = e as ConnectorApiError;
    return { ok: false, code: err.code || 'CONNECTOR_TOOL_FAILED', error: err.message || 'The WhatsApp tool failed.' };
  }
}

/** Run one YouTube tool on the active channel, using the browser's shared session. */
export async function callYouTubeTool(toolName: string, args: Record<string, unknown>): Promise<WhatsAppToolCallResult> {
  try {
    const state = await refreshConnectorState(false);
    if (!state.configured) {
      return {
        ok: false,
        code: 'CONNECTOR_NOT_CONFIGURED',
        error:
          'No connector session is shared with the agent yet. Open Connectors in the sidebar and connect the YouTube channel once, then try again.',
      };
    }
    if (state.youtubeError) {
      return { ok: false, code: 'CONNECTOR_STATE_FAILED', error: state.youtubeError };
    }
    const account = state.activeYouTubeAccount;
    if (!account) {
      return {
        ok: false,
        code: 'NO_YOUTUBE_ACCOUNT',
        error: 'No YouTube channel is connected. Open Connectors in the sidebar and connect one first.',
      };
    }
    const data = await connectorRequest<{ tool: string; result: unknown }>(
      `/youtube/accounts/${encodeURIComponent(account.id)}/tools/${encodeURIComponent(toolName)}`,
      { method: 'POST', body: args, timeoutMs: 180000 },
    );
    return { ok: true, data: capResult(data, 'YouTube') };
  } catch (e) {
    const err = e as ConnectorApiError;
    return { ok: false, code: err.code || 'CONNECTOR_TOOL_FAILED', error: err.message || 'The YouTube tool failed.' };
  }
}

/** Run one Gmail tool on the active account, using the browser's shared session. */
export async function callGmailTool(toolName: string, args: Record<string, unknown>): Promise<WhatsAppToolCallResult> {
  try {
    const state = await refreshConnectorState(false);
    if (!state.configured) {
      return {
        ok: false,
        code: 'CONNECTOR_NOT_CONFIGURED',
        error:
          'No connector session is shared with the agent yet. Open Connectors in the sidebar and connect the Gmail account once, then try again.',
      };
    }
    if (state.gmailError) {
      return { ok: false, code: 'CONNECTOR_STATE_FAILED', error: state.gmailError };
    }
    const account = state.activeGmailAccount;
    if (!account) {
      return {
        ok: false,
        code: 'NO_GMAIL_ACCOUNT',
        error: 'No Gmail account is connected. Open Connectors in the sidebar and connect one first.',
      };
    }
    const data = await connectorRequest<{ tool: string; result: unknown }>(
      `/gmail/accounts/${encodeURIComponent(account.id)}/tools/${encodeURIComponent(toolName)}`,
      { method: 'POST', body: args, timeoutMs: 120000 },
    );
    return { ok: true, data: capResult(data, 'Gmail') };
  } catch (e) {
    const err = e as ConnectorApiError;
    return { ok: false, code: err.code || 'CONNECTOR_TOOL_FAILED', error: err.message || 'The Gmail tool failed.' };
  }
}
