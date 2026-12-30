import { apiUrl } from './servers';

export interface ApiOptions extends RequestInit {
  /** Milliseconds before the request gives up. Default 30000. */
  timeoutMs?: number;
}

function timeoutError(ms: number): Error {
  return new Error(
    `The server did not answer in ${Math.round(ms / 1000)} seconds. Check the network, the Wi-Fi and the server address.`,
  );
}

function networkError(e: unknown): Error {
  const raw = e instanceof Error ? e.message : String(e);
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(raw)) {
    return new Error('Cannot reach the server. Check the network, the Wi-Fi and the server address.');
  }
  return new Error(raw || 'The request failed.');
}

export async function api<T = unknown>(path: string, options: ApiOptions = {}): Promise<T> {
  const { timeoutMs = 30_000, ...init } = options;
  const controller = init.signal ? null : new AbortController();
  const timer = controller ? window.setTimeout(() => controller.abort(), timeoutMs) : null;
  let text: string;
  let ok: boolean;
  let status: number;
  try {
    const res = await fetch(apiUrl(path), {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
      headers: {
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers || {}),
      },
    });
    ok = res.ok;
    status = res.status;
    text = await res.text();
  } catch (e) {
    // Cancel by our own timer, or by the caller's signal.
    if (controller && (e as Error).name === 'AbortError') throw timeoutError(timeoutMs);
    if (init.signal && (e as Error).name === 'AbortError') throw new Error('The request was cancelled.');
    throw networkError(e);
  } finally {
    if (timer !== null) window.clearTimeout(timer);
  }
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!ok) {
    let message = `Request failed (${status})`;
    if (data && typeof data === 'object') {
      const rec = data as Record<string, unknown>;
      if (typeof rec.error === 'string' && rec.error) message = rec.error;
      else if (typeof rec.message === 'string' && rec.message) message = rec.message;
    } else if (typeof data === 'string' && data.trim()) {
      message = data.trim().slice(0, 300);
    }
    throw new Error(message);
  }
  return data as T;
}

export function getJson<T>(path: string, options?: ApiOptions): Promise<T> {
  return api<T>(path, options);
}

export function postJson<T>(path: string, body: unknown, options?: ApiOptions): Promise<T> {
  return api<T>(path, { ...options, method: 'POST', body: JSON.stringify(body) });
}

export function putJson<T>(path: string, body: unknown, options?: ApiOptions): Promise<T> {
  return api<T>(path, { ...options, method: 'PUT', body: JSON.stringify(body) });
}

export function patchJson<T>(path: string, body: unknown, options?: ApiOptions): Promise<T> {
  return api<T>(path, { ...options, method: 'PATCH', body: JSON.stringify(body) });
}

export function deleteJson<T>(path: string, options?: ApiOptions): Promise<T> {
  return api<T>(path, { ...options, method: 'DELETE' });
}
