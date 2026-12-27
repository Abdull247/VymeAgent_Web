import { useCallback, useSyncExternalStore } from 'react';

const CHANGE_EVENT = 'vyme:locationchange';
const QUERY_STORAGE_PREFIX = 'vyme:query:';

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
    if (opts.replace) window.history.replaceState(null, '', url);
    else window.history.pushState(null, '', url);
  } catch {
    return;
  }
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
