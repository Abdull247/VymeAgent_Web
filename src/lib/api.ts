import { apiUrl } from './servers';

export async function api<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(apiUrl(path), {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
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

export function getJson<T>(path: string): Promise<T> {
  return api<T>(path);
}

export function postJson<T>(path: string, body: unknown): Promise<T> {
  return api<T>(path, { method: 'POST', body: JSON.stringify(body) });
}

export function putJson<T>(path: string, body: unknown): Promise<T> {
  return api<T>(path, { method: 'PUT', body: JSON.stringify(body) });
}

export function patchJson<T>(path: string, body: unknown): Promise<T> {
  return api<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
}

export function deleteJson<T>(path: string): Promise<T> {
  return api<T>(path, { method: 'DELETE' });
}
