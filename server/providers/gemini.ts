import crypto from 'node:crypto';
import { joinUrl } from '../config.js';
import type { ToolCall } from '../../shared/types.js';
import {
  makeAbortSignal,
  parseToolArgs,
  readSse,
  resolveHeaders,
  throwHttpError,
  type LlmRequest,
  type LlmResult,
} from './types.js';

function parseDataUrl(dataUrl: string): { mimeType: string; data: string } | null {
  const m = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  return { mimeType: m[1], data: m[2] };
}

/** Gemini schemas reject some JSON Schema keys; keep the basic subset. */
function cleanSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(cleanSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (k === 'additionalProperties' || k === '$schema' || k === 'default') continue;
    if (k === 'properties' && v && typeof v === 'object') {
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) props[pk] = cleanSchema(pv);
      out[k] = props;
    } else if (k === 'items') {
      out[k] = cleanSchema(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export async function streamGemini(req: LlmRequest): Promise<LlmResult> {
  const { signal, cleanup } = makeAbortSignal(req);
  try {
    const url = req.config.useFullUrl
      ? req.config.baseUrl
      : joinUrl(req.config.baseUrl, `v1beta/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`);

    const contents: Record<string, unknown>[] = [];
    for (const m of req.messages) {
      if (m.role === 'user') {
        const parts: unknown[] = [];
        if (m.content) parts.push({ text: m.content });
        for (const img of m.images || []) {
          if (img.dataUrl) {
            const parsed = parseDataUrl(img.dataUrl);
            if (parsed) parts.push({ inlineData: { mimeType: parsed.mimeType, data: parsed.data } });
          }
        }
        contents.push({ role: 'user', parts: parts.length ? parts : [{ text: m.content || '' }] });
      } else if (m.role === 'assistant') {
        const parts: unknown[] = [];
        if (m.content) parts.push({ text: m.content });
        for (const tc of m.toolCalls || []) {
          parts.push({ functionCall: { name: tc.name, args: tc.arguments || {} } });
        }
        if (parts.length) contents.push({ role: 'model', parts });
      } else if (m.role === 'tool') {
        const part = {
          functionResponse: {
            name: m.toolName || 'tool',
            response: { result: m.content || '' },
          },
        };
        const last = contents[contents.length - 1];
        if (last && last.role === 'user' && Array.isArray(last.parts) && (last.parts as any[]).every((p) => p.functionResponse)) {
          (last.parts as unknown[]).push(part);
        } else {
          contents.push({ role: 'user', parts: [part] });
        }
      }
    }

    const body: Record<string, unknown> = {
      contents,
      generationConfig: { maxOutputTokens: req.maxOutputTokens || 8192 },
    };
    if (req.systemPrompt.trim()) body.systemInstruction = { parts: [{ text: req.systemPrompt }] };
    if (req.tools.length) {
      body.tools = [
        {
          functionDeclarations: req.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: cleanSchema(t.parameters),
          })),
        },
      ];
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'x-goog-api-key': req.apiKey,
        ...resolveHeaders(req.config, req.apiKey),
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) await throwHttpError(res);

    let content = '';
    let reasoning = '';
    let stopReason: string | null = null;
    let inputTokens = 0;
    let outputTokens = 0;
    let cachedInputTokens = 0;
    const toolCalls: ToolCall[] = [];

    const handlePayload = (data: string) => {
      if (data === '[DONE]') return;
      let json: any;
      try {
        json = JSON.parse(data);
      } catch {
        return;
      }
      if (json.error) throw new Error(json.error.message || 'Gemini stream error');
      const usage = json.usageMetadata;
      if (usage) {
        inputTokens = Math.max(inputTokens, Number(usage.promptTokenCount || 0));
        outputTokens = Math.max(outputTokens, Number(usage.candidatesTokenCount || 0));
        cachedInputTokens = Math.max(cachedInputTokens, Number(usage.cachedContentTokenCount || 0));
      }
      const cand = json.candidates?.[0];
      if (!cand) return;
      if (cand.finishReason) stopReason = cand.finishReason;
      const parts = cand.content?.parts || [];
      for (const part of parts) {
        if (part.thought === true && typeof part.text === 'string') {
          reasoning += part.text;
          req.callbacks?.onReasoningDelta?.(part.text, reasoning);
        } else if (typeof part.text === 'string' && part.text) {
          content += part.text;
          req.callbacks?.onTextDelta?.(part.text, content);
        } else if (part.functionCall) {
          const fc = part.functionCall;
          const name = String(fc.name || '');
          if (!name) continue;
          req.callbacks?.onToolCallDeclared?.(name);
          toolCalls.push({
            id: `call_${crypto.randomUUID().slice(0, 12)}`,
            name,
            arguments: (fc.args && typeof fc.args === 'object' ? fc.args : parseToolArgs(String(fc.args || '{}'))) as Record<string, unknown>,
          });
        }
      }
    };

    await readSse(res, handlePayload, signal);

    return {
      content,
      reasoning,
      toolCalls,
      stopReason: stopReason === 'STOP' && toolCalls.length ? 'tool_use' : stopReason,
      inputTokens,
      outputTokens,
      cachedInputTokens,
    };
  } finally {
    cleanup();
  }
}
