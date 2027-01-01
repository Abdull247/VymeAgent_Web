import { useSyncExternalStore } from 'react';
import { Capacitor } from '@capacitor/core';

/**
 * Server bookmarks for the web, Android and future desktop shells.
 *
 * On the web the page origin is always available as "This server". In the
 * Android app the UI is bundled locally, so the user adds one or more Vyme
 * servers on first launch. The active server decides where REST and WebSocket
 * calls go; switching servers reloads the app so every store starts clean.
 */

export interface ServerEntry {
  id: string;
  name: string;
  /** Normalized base URL without a trailing slash, e.g. http://192.168.1.20:4319 */
  url: string;
  addedAt: number;
  lastUsedAt?: number;
  /** True for the page origin entry on the web. It can never be removed. */
  isLocal?: boolean;
}

export interface ServerHealth {
  ok: boolean;
  name: string;
  version: string;
  workspace?: string;
  workspaceName?: string;
  configDir?: string;
}

export interface VerifyResult {
  ok: boolean;
  url: string;
  latencyMs?: number;
  health?: ServerHealth;
  error?: string;
}

export interface ServersSnapshot {
  servers: ServerEntry[];
  active: ServerEntry | null;
}

const SERVERS_KEY = 'vyme:servers';
const ACTIVE_KEY = 'vyme:activeServer';
const LOCAL_ID = 'local';
const CHANGE_EVENT = 'vyme:servers-change';

/** True inside the packaged desktop app (Tauri webview). */
export function isDesktopApp(): boolean {
  try {
    return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  } catch {
    return false;
  }
}

/** True inside the Android app (Capacitor). */
export function isAndroidApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/** True in a packaged app (Android or desktop), false in a normal browser. */
export function isNativeApp(): boolean {
  return isDesktopApp() || isAndroidApp();
}

// ---------------- URLs ----------------

/** Turn user text into a clean base URL. "192.168.1.5:4319" becomes "http://192.168.1.5:4319". */
export function normalizeServerUrl(input: string): string {
  let raw = input.trim();
  if (!raw) throw new Error('Enter the server address.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `http://${raw}`;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('That address is not valid. Example: http://192.168.1.20:4319');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('The address must start with http:// or https://.');
  }
  if (!parsed.hostname) throw new Error('The address needs a host name or IP address.');
  const basePath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${basePath}`;
}

export function serverUrlLabel(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

function friendlyName(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  } catch {
    return url;
  }
}

// ---------------- storage ----------------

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
    /* storage can be blocked or full: keep the in-memory view working */
  }
}

function localEntry(): ServerEntry {
  const origin = normalizeServerUrl(window.location.origin);
  return { id: LOCAL_ID, name: 'This server', url: origin, addedAt: 0, isLocal: true };
}

function readStoredServers(): ServerEntry[] {
  const raw = readStorage(SERVERS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const list: ServerEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.id !== 'string' || typeof rec.url !== 'string' || rec.id === LOCAL_ID) continue;
      let url: string;
      try {
        url = normalizeServerUrl(rec.url);
      } catch {
        continue;
      }
      list.push({
        id: rec.id,
        name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : friendlyName(url),
        url,
        addedAt: typeof rec.addedAt === 'number' ? rec.addedAt : Date.now(),
        ...(typeof rec.lastUsedAt === 'number' ? { lastUsedAt: rec.lastUsedAt } : {}),
      });
    }
    return list;
  } catch {
    return [];
  }
}

function readActiveId(): string | null {
  return readStorage(ACTIVE_KEY);
}

function writeServers(servers: ServerEntry[]): void {
  // The web origin entry is derived from the page, so it is never stored.
  writeStorage(SERVERS_KEY, JSON.stringify(servers.filter((s) => !s.isLocal && s.id !== LOCAL_ID)));
}

/** All known servers. On the web, "This server" is always first. */
export function listServers(): ServerEntry[] {
  const stored = readStoredServers();
  if (isNativeApp()) return stored;
  const local = localEntry();
  const others = stored.filter((s) => s.url !== local.url);
  return [local, ...others];
}

/** Active server: the saved choice, or the page origin on the web. Null on native before setup. */
export function getActiveServer(): ServerEntry | null {
  const servers = listServers();
  const id = readActiveId();
  const picked = id ? servers.find((s) => s.id === id) : undefined;
  if (picked) return picked;
  if (!isNativeApp()) return servers.find((s) => s.isLocal) || servers[0] || null;
  return null;
}

/** REST base URL for the active server. Empty string means same-origin relative calls. */
export function apiBase(): string {
  const active = getActiveServer();
  if (!active) return '';
  try {
    if (new URL(active.url).origin === window.location.origin) return '';
  } catch {
    /* fall through to the absolute URL */
  }
  return active.url;
}

/** Prefix an API path with the active server address. */
export function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = apiBase();
  if (!base) return path;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

/** WebSocket URL of the active server. */
export function serverWsUrl(): string {
  const base = apiBase();
  let target: URL;
  try {
    target = new URL(base || window.location.origin);
  } catch {
    target = new URL(window.location.origin);
  }
  const proto = target.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${target.host}/ws`;
}

// ---------------- mutations ----------------

function emitChange(): void {
  snapshot = null;
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function addServer(input: { name?: string; url: string }): ServerEntry {
  const url = normalizeServerUrl(input.url);
  const existing = listServers();
  if (existing.some((s) => s.url === url)) {
    throw new Error('This server is already in your list.');
  }
  const entry: ServerEntry = {
    id: `srv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: input.name?.trim() || friendlyName(url),
    url,
    addedAt: Date.now(),
  };
  writeServers([...existing, entry]);
  emitChange();
  return entry;
}

export function removeServer(id: string): void {
  if (id === LOCAL_ID) return;
  const existing = listServers();
  const next = existing.filter((s) => s.id !== id);
  writeServers(next);
  if (readActiveId() === id) {
    const fallback = isNativeApp() ? next[0] || null : null;
    writeStorage(ACTIVE_KEY, fallback ? fallback.id : null);
  }
  emitChange();
}

export function setActiveServer(id: string): void {
  const entry = listServers().find((s) => s.id === id);
  if (!entry) throw new Error('Server not found.');
  writeStorage(ACTIVE_KEY, id);
  writeServers(listServers().map((s) => (s.id === id ? { ...s, lastUsedAt: Date.now() } : s)));
  emitChange();
}

/** Return the sign-in page to the app. Native uses a server page that opens the vyme:// deep link. */
export function oauthReturnUrl(): string {
  if (isNativeApp()) {
    const base = apiBase();
    if (base) return `${base}/api/oauth/return`;
  }
  return `${window.location.origin}/`;
}

// ---------------- verification ----------------

/** Ask a server for its health. Never throws; returns a readable error on failure. */
export async function verifyServer(input: string, timeoutMs = 8000): Promise<VerifyResult> {
  let url: string;
  try {
    url = normalizeServerUrl(input);
  } catch (e) {
    return { ok: false, url: input, error: (e as Error).message };
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const started = performance.now();
  try {
    const res = await fetch(`${url}/api/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
      cache: 'no-store',
    });
    const latencyMs = Math.round(performance.now() - started);
    if (!res.ok) {
      return { ok: false, url, latencyMs, error: `The server answered with HTTP ${res.status}. Check the address and port.` };
    }
    const data = (await res.json()) as Partial<ServerHealth>;
    if (!data || data.ok !== true || typeof data.name !== 'string') {
      return { ok: false, url, latencyMs, error: 'That address answered, but it is not a Vyme server.' };
    }
    return { ok: true, url, latencyMs, health: data as ServerHealth };
  } catch (e) {
    const aborted = (e as Error).name === 'AbortError';
    return {
      ok: false,
      url,
      error: aborted
        ? 'The server did not answer in time. Check that it is running and reachable.'
        : 'Cannot reach the server. Check the address, the Wi-Fi network and that the server runs with --host 0.0.0.0.',
    };
  } finally {
    window.clearTimeout(timer);
  }
}

// ---------------- React binding ----------------

let snapshot: ServersSnapshot | null = null;

function getSnapshot(): ServersSnapshot {
  if (!snapshot) {
    const servers = listServers();
    const active = getActiveServer();
    snapshot = { servers, active };
  }
  return snapshot;
}

function subscribe(onChange: () => void): () => void {
  const onLocalChange = () => onChange();
  const onStorage = () => {
    snapshot = null;
    onChange();
  };
  window.addEventListener(CHANGE_EVENT, onLocalChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onLocalChange);
    window.removeEventListener('storage', onStorage);
  };
}

/** Current server list and active server; re-renders when the list changes. */
export function useServers(): ServersSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
