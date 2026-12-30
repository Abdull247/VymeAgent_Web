import { useCallback, useSyncExternalStore } from 'react';

const CHANGE_EVENT = 'vyme:locationchange';
const QUERY_STORAGE_PREFIX = 'vyme:query:';
const LOCATION_KEY = 'vyme:lastLocation';

export type ParsedRoute =
  | { name: 'root' }
  | { name: 'chat'; sessionId?: string }
  | { name: 'settings'; section: string }
  | { name: 'editor' }
  | { name: 'terminal' }
  | { name: 'git' }
  | { name: 'projects' }
  | { name: 'skills' }
  | { name: 'marketplace' }
  | { name: 'connectors' }
  | { name: 'connectorChats' };

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseRoute(pathname: string = window.location.pathname): ParsedRoute {
  const segs = pathname
    .split('/')
    .filter(Boolean)
    .map(safeDecode);
  const [first, second] = segs;
  if (first === 'chat') return { name: 'chat', sessionId: second || undefined };
  if (first === 'settings') return { name: 'settings', section: second || 'menu' };
  if (first === 'editor') return { name: 'editor' };
  if (first === 'terminal') return { name: 'terminal' };
  if (first === 'git') return { name: 'git' };
  if (first === 'projects') return { name: 'projects' };
  if (first === 'skills') return second === 'marketplace' ? { name: 'marketplace' } : { name: 'skills' };
  if (first === 'connectors') return second === 'chats' ? { name: 'connectorChats' } : { name: 'connectors' };
  return { name: 'root' };
}

export function chatPath(sessionId?: string | null): string {
  return sessionId ? `/chat/${encodeURIComponent(sessionId)}` : '/chat';
}

export function marketplacePath(): string {
  return '/skills/marketplace';
}

export function skillsPath(): string {
  return '/skills';
}

export function connectorsPath(): string {
  return '/connectors';
}

export function connectorChatsPath(linkId: string, chatId?: string | null): string {
  const params = new URLSearchParams({ link: linkId });
  if (chatId) params.set('chat', chatId);
  return `/connectors/chats?${params.toString()}`;
}

export function settingsPath(section: string = 'menu'): string {
  return section && section !== 'menu' ? `/settings/${encodeURIComponent(section)}` : '/settings';
}

// ---------------- back stack depth ----------------

function readDepth(state: unknown): number {
  if (state && typeof state === 'object') {
    const value = (state as { vymeDepth?: unknown }).vymeDepth;
    if (typeof value === 'number' && value >= 0) return value;
  }
  return 0;
}

function readInitialDepth(): number {
  try {
    return readDepth(window.history.state);
  } catch {
    return 0;
  }
}

let navDepth = typeof window !== 'undefined' ? readInitialDepth() : 0;

/** Number of in-app screens the user can go back to. */
export function navDepthValue(): number {
  return navDepth;
}

/** Go back one in-app screen if possible, otherwise run the fallback. */
export function goBackOr(fallback: () => void): void {
  if (navDepth > 0) {
    window.history.back();
    return;
  }
  fallback();
}

/** Remember the last screen so the Android app can reopen it after a cold start. */
function rememberLocation(): void {
  try {
    const params = new URLSearchParams(window.location.search);
    // Popup flags must not reopen a sheet on the next launch.
    params.delete('model');
    params.delete('files');
    const search = params.toString();
    window.localStorage.setItem(LOCATION_KEY, `${window.location.pathname}${search ? `?${search}` : ''}`);
  } catch {
    /* storage can be blocked */
  }
}

/** On Android the WebView always starts at "/"; reopen the last screen instead. */
export function restoreNativeLocation(): void {
  try {
    const path = window.location.pathname;
    if (path !== '/' && path !== '' && path !== '/index.html') return;
    const saved = window.localStorage.getItem(LOCATION_KEY);
    if (!saved || !saved.startsWith('/')) return;
    const target = new URL(saved, window.location.origin);
    if (target.origin !== window.location.origin) return;
    window.history.replaceState({ vymeDepth: 0 }, '', `${target.pathname}${target.search}`);
    navDepth = 0;
  } catch {
    /* ignore */
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', (event) => {
    const state = event.state ?? window.history.state;
    navDepth = readDepth(state);
    rememberLocation();
  });
}

function rememberViewQuery(pathname: string, search: string): void {
  const route = parseRoute(pathname);
  if (route.name === 'editor' || route.name === 'terminal' || route.name === 'git') {
    try {
      sessionStorage.setItem(QUERY_STORAGE_PREFIX + route.name, search);
    } catch {
      /* ignore */
    }
  }
}

/** Last saved query string for a full-screen view, used when the user returns to that view. */
export function savedViewQuery(path: '/editor' | '/terminal' | '/git'): string {
  try {
    return sessionStorage.getItem(QUERY_STORAGE_PREFIX + path.slice(1)) || '';
  } catch {
    return '';
  }
}

function notify(): void {
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  const url = to.startsWith('/') ? to : `/${to}`;
  const current = window.location.pathname + window.location.search + window.location.hash;
  if (url === current) return;
  try {
    if (opts.replace) {
      window.history.replaceState({ ...(window.history.state || {}), vymeDepth: navDepth }, '', url);
    } else {
      navDepth += 1;
      window.history.pushState({ vymeDepth: navDepth }, '', url);
    }
  } catch {
    return;
  }
  rememberLocation();
  const qIdx = url.indexOf('?');
  const pathname = qIdx >= 0 ? url.slice(0, qIdx) : url;
  const search = qIdx >= 0 ? url.slice(qIdx) : '';
  rememberViewQuery(pathname, search);
  notify();
}

export type QueryPatch = Record<string, string | null | undefined | false>;

/** Update query parameters in place (replaceState) so the state survives a reload. */
export function updateQuery(patch: QueryPatch): void {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined || value === false || value === '') url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  const search = url.searchParams.toString();
  const target = `${url.pathname}${search ? `?${search}` : ''}${url.hash}`;
  navigate(target, { replace: true });
}

function subscribeLocation(onChange: () => void): () => void {
  window.addEventListener('popstate', onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function getLocationSnapshot(): string {
  return window.location.pathname + window.location.search;
}

function useLocationString(): string {
  return useSyncExternalStore(subscribeLocation, getLocationSnapshot, () => '/');
}

export function useLocation(): { pathname: string; search: string } {
  const location = useLocationString();
  const qIdx = location.indexOf('?');
  return qIdx < 0 ? { pathname: location, search: '' } : { pathname: location.slice(0, qIdx), search: location.slice(qIdx) };
}

export function useQueryParam(key: string): string {
  const location = useLocationString();
  const qIdx = location.indexOf('?');
  if (qIdx < 0) return '';
  return new URLSearchParams(location.slice(qIdx + 1)).get(key) || '';
}

export function useQueryFlag(key: string): [boolean, (open: boolean) => void] {
  const value = useQueryParam(key) === '1';
  const set = useCallback(
    (open: boolean) => {
      updateQuery({ [key]: open ? '1' : null });
    },
    [key],
  );
  return [value, set];
}
