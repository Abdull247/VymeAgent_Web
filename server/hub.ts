import type { ServerEvent } from '../shared/types.js';

type Listener = (event: ServerEvent) => void;

const listeners = new Set<Listener>();

export function onServerEvent(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function broadcast(event: ServerEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      /* ignore listener errors */
    }
  }
}

interface Pending<T> {
  resolve: (value: T) => void;
  cleanup?: () => void;
}

export const pendingPermissions = new Map<string, Pending<'once' | 'always' | 'reject'>>();
export const pendingQuestions = new Map<string, Pending<Record<string, string>>>();
export const pendingPlans = new Map<string, Pending<boolean>>();

export function waitForPermission(requestId: string, signal?: AbortSignal): Promise<'once' | 'always' | 'reject'> {
  return new Promise((resolve) => {
    const done = (value: 'once' | 'always' | 'reject') => {
      pendingPermissions.delete(requestId);
      signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = () => done('reject');
    pendingPermissions.set(requestId, { resolve: done });
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

export function resolvePermission(requestId: string, choice: 'once' | 'always' | 'reject'): boolean {
  const pending = pendingPermissions.get(requestId);
  if (!pending) return false;
  pending.resolve(choice);
  return true;
}

export function waitForQuestion(requestId: string, signal?: AbortSignal): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    const done = (value: Record<string, string>) => {
      pendingQuestions.delete(requestId);
      signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = () => done({});
    pendingQuestions.set(requestId, { resolve: done });
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

export function resolveQuestion(requestId: string, answers: Record<string, string>): boolean {
  const pending = pendingQuestions.get(requestId);
  if (!pending) return false;
  pending.resolve(answers);
  return true;
}

export function waitForPlan(requestId: string, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (value: boolean) => {
      pendingPlans.delete(requestId);
      signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = () => done(false);
    pendingPlans.set(requestId, { resolve: done });
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

export function resolvePlan(requestId: string, approved: boolean): boolean {
  const pending = pendingPlans.get(requestId);
  if (!pending) return false;
  pending.resolve(approved);
  return true;
}
