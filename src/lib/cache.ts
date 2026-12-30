import { apiBase } from './servers';

/**
 * Local cache for the last server responses, scoped per active server.
 *
 * The Android app bundles the UI, so a cold start used to show empty lists and
 * "Loading…" until the network answered. With this cache the last known
 * config, health, sessions and the opened chat render at once, then the store
 * refreshes them from the server.
 */

const PREFIX = 'vyme:cache:';
const MAX_BYTES = 400_000;

function scope(): string {
  try {
    return apiBase() || window.location.origin || 'local';
  } catch {
    return 'local';
  }
}

function storageKey(name: string): string {
  return `${PREFIX}${scope()}:${name}`;
}

export function readCache<T>(name: string): T | null {
  try {
    const raw = window.localStorage.getItem(storageKey(name));
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function writeCache(name: string, value: unknown): void {
  try {
    const raw = JSON.stringify(value);
    if (!raw || raw.length > MAX_BYTES) return;
    window.localStorage.setItem(storageKey(name), raw);
  } catch {
    /* storage can be full or blocked */
  }
}

export function removeCache(name: string): void {
  try {
    window.localStorage.removeItem(storageKey(name));
  } catch {
    /* ignore */
  }
}
