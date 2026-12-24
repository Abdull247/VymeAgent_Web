import type { Attachment, ProviderConfig, ToolCall } from '../../shared/types.js';

export interface LlmTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  images?: Attachment[];
  reasoning?: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
}

export interface LlmResult {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  stopReason: string | null;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

export interface StreamCallbacks {
  onTextDelta?: (delta: string, accumulated: string) => void;
  onReasoningDelta?: (delta: string, accumulated: string) => void;
  onToolCallDeclared?: (name: string) => void;
}

export interface LlmRequest {
  config: ProviderConfig;
  apiKey: string;
  model: string;
  systemPrompt: string;
  messages: LlmMessage[];
  tools: LlmTool[];
  reasoningEffort?: string | null;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  callbacks?: StreamCallbacks;
}

export class LlmHttpError extends Error {
  status: number;
  body: string;
  retryAfterMs?: number;
  constructor(message: string, status: number, body: string, retryAfterMs?: number) {
    super(message);
    this.name = 'LlmHttpError';
    this.status = status;
    this.body = body;
    this.retryAfterMs = retryAfterMs;
  }
}

export function isRetryableError(err: unknown): boolean {
  if (!(err instanceof LlmHttpError)) {
    const msg = String((err as Error)?.message || err);
    if (/abort/i.test(msg)) return false;
    return true; // network errors
  }
  return err.status === 408 || err.status === 409 || err.status === 425 || err.status === 429 || err.status >= 500;
}

export function retryDelayMs(attempt: number, err: unknown): number {
  if (err instanceof LlmHttpError && err.retryAfterMs) return Math.min(err.retryAfterMs, 30000);
  return Math.min(1000 * Math.pow(2, attempt - 1), 15000);
}

export function resolveHeaders(config: ProviderConfig, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(config.customHeaders || {})) {
    if (!k) continue;
    headers[k] = String(v).replace(/\{\{API_KEY\}\}/g, apiKey).replace(/\{\{SESSION_ID\}\}/g, '');
  }
  return headers;
}

/** Raise a readable HTTP error with status + response text (truncated). */
export async function throwHttpError(res: Response): Promise<never> {
  let body = '';
  try {
    body = await res.text();
  } catch {
    /* ignore */
  }
  let message = `HTTP ${res.status} ${res.statusText}`;
  try {
    const parsed = JSON.parse(body);
    const err = parsed?.error;
    if (typeof err === 'string') message = err;
    else if (err?.message) message = err.message;
    else if (parsed?.message) message = parsed.message;
  } catch {
    const trimmed = body.trim();
    if (trimmed) message = `${message}: ${trimmed.slice(0, 300)}`;
  }
  const retryAfter = res.headers.get('retry-after');
  let retryAfterMs: number | undefined;
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs)) retryAfterMs = secs * 1000;
  }
  throw new LlmHttpError(message, res.status, body.slice(0, 2000), retryAfterMs);
}

/** Parse an SSE response, calling the handler for each data payload. */
export async function readSse(
  res: Response,
  onData: (data: string, eventName?: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (!res.body) throw new Error('Response has no body');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      let eventName: string | undefined;
      for (const line of lines) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          const data = line.slice(5).trim();
          if (data) onData(data, eventName);
        } else if (line.trim() === '') {
          eventName = undefined;
        }
      }
    }
    if (buffer.trim().startsWith('data:')) {
      const data = buffer.trim().slice(5).trim();
      if (data) onData(data);
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* ignore */
    }
    if (signal?.aborted) {
      // caller handles cancellation
    }
  }
}

export function makeAbortSignal(req: LlmRequest): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timeoutMs = req.timeoutMs && req.timeoutMs > 0 ? req.timeoutMs : 300_000;
  const timer = setTimeout(() => controller.abort(new Error('Request timed out')), timeoutMs);
  const onAbort = () => controller.abort(req.signal?.reason || new Error('Aborted'));
  if (req.signal) {
    if (req.signal.aborted) controller.abort(req.signal.reason);
    else req.signal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', onAbort);
    },
  };
}

export function parseToolArgs(raw: string): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : { value: v };
  } catch {
    // Some models emit trailing garbage or truncated JSON; try to recover the first object.
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const v = JSON.parse(raw.slice(start, end + 1));
        if (v && typeof v === 'object') return v as Record<string, unknown>;
      } catch {
        /* ignore */
      }
    }
    return { _raw: raw };
  }
}

export function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
