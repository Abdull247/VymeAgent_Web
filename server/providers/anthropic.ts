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

function parseDataUrl(dataUrl: string): { mediaType: string; data: string } | null {
  const m = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  return { mediaType: m[1], data: m[2] };
}

export async function streamAnthropic(req: LlmRequest): Promise<LlmResult> {
  const { signal, cleanup } = makeAbortSignal(req);
  try {
    const url = req.config.useFullUrl ? req.config.baseUrl : joinUrl(req.config.baseUrl, 'v1/messages');

    const messages: Record<string, unknown>[] = [];
    for (const m of req.messages) {
      if (m.role === 'user') {
        const blocks: unknown[] = [];
        for (const img of m.images || []) {
          if (img.dataUrl) {
            const parsed = parseDataUrl(img.dataUrl);
            if (parsed) {
              blocks.push({ type: 'image', source: { type: 'base64', media_type: parsed.mediaType, data: parsed.data } });
            }
          }
        }
        if (m.content) blocks.push({ type: 'text', text: m.content });
        messages.push({ role: 'user', content: blocks.length === 1 && blocks[0] && (blocks[0] as any).type === 'text' ? m.content : blocks });
      } else if (m.role === 'assistant') {
        const blocks: unknown[] = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const tc of m.toolCalls || []) {
          blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments || {} });
        }
        if (blocks.length) messages.push({ role: 'assistant', content: blocks });
      } else if (m.role === 'tool') {
        const block = {
          type: 'tool_result',
          tool_use_id: m.toolCallId,
          content: m.content || '(empty result)',
          ...(m.isError ? { is_error: true } : {}),
        };
        const last = messages[messages.length - 1];
        if (last && last.role === 'user' && Array.isArray(last.content) && (last.content as any[]).every((b) => b.type === 'tool_result')) {
          (last.content as unknown[]).push(block);
        } else {
          messages.push({ role: 'user', content: [block] });
        }
      }
    }

    const body: Record<string, unknown> = {
      model: req.model,
      max_tokens: req.maxOutputTokens || 8192,
      messages,
      stream: true,
    };
    if (req.systemPrompt.trim()) {
      body.system = req.config.anthropicCacheBreakpoints === false
        ? req.systemPrompt
        : [{ type: 'text', text: req.systemPrompt, cache_control: { type: 'ephemeral' } }];
    }
    if (req.tools.length) {
      body.tools = req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }));
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'x-api-key': req.apiKey,
        'anthropic-version': '2023-06-01',
        ...resolveHeaders(req.config, req.apiKey),
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) await throwHttpError(res);

    let content = '';
    let reasoning = '';
    let stopReason: string | null = null;
    let stopDetail: string | null = null;
    let inputTokens = 0;
    let outputTokens = 0;
    let cachedInputTokens = 0;
    const blockTypes = new Map<number, string>();
    const toolBlocks = new Map<number, { id: string; name: string; args: string }>();

    const handlePayload = (data: string, eventName?: string) => {
      let json: any;
      try {
        json = JSON.parse(data);
      } catch {
        return;
      }
      const type = json.type || eventName;
      if (type === 'message_start') {
        const usage = json.message?.usage;
        if (usage) {
          inputTokens = Number(usage.input_tokens || 0);
          cachedInputTokens = Number(usage.cache_read_input_tokens || 0);
          outputTokens = Number(usage.output_tokens || 0);
        }
      } else if (type === 'content_block_start') {
        const idx = Number(json.index);
        const block = json.content_block || {};
        blockTypes.set(idx, block.type);
        if (block.type === 'tool_use') {
          toolBlocks.set(idx, { id: block.id || `toolu_${crypto.randomUUID().slice(0, 12)}`, name: block.name || '', args: '' });
          if (block.name) req.callbacks?.onToolCallDeclared?.(block.name);
        } else if (block.type === 'text' && typeof block.text === 'string' && block.text) {
          content += block.text;
          req.callbacks?.onTextDelta?.(block.text, content);
        }
      } else if (type === 'content_block_delta') {
        const idx = Number(json.index);
        const delta = json.delta || {};
        if (delta.type === 'text_delta' && typeof delta.text === 'string') {
          content += delta.text;
          req.callbacks?.onTextDelta?.(delta.text, content);
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          reasoning += delta.thinking;
          req.callbacks?.onReasoningDelta?.(delta.thinking, reasoning);
        } else if (delta.type === 'input_json_delta') {
          const tb = toolBlocks.get(idx);
          if (tb && typeof delta.partial_json === 'string') tb.args += delta.partial_json;
        }
      } else if (type === 'message_delta') {
        if (json.delta?.stop_reason) stopReason = json.delta.stop_reason;
        if (json.delta?.stop_details?.explanation) stopDetail = json.delta.stop_details.explanation;
        const usage = json.usage;
        if (usage) {
          if (usage.output_tokens != null) outputTokens = Number(usage.output_tokens);
          if (usage.input_tokens != null) inputTokens = Math.max(inputTokens, Number(usage.input_tokens));
        }
      } else if (type === 'error') {
        throw new Error(json.error?.message || json.message || 'Anthropic stream error');
      }
    };

    await readSse(res, handlePayload, signal);

    const toolCalls: ToolCall[] = Array.from(toolBlocks.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, tb]) => ({ id: tb.id, name: tb.name, arguments: parseToolArgs(tb.args) }));

    return {
      content,
      reasoning,
      toolCalls,
      stopReason: stopReason || (stopDetail ? `refusal: ${stopDetail}` : null),
      inputTokens,
      outputTokens,
      cachedInputTokens,
    };
  } finally {
    cleanup();
  }
}
