import { joinUrl } from '../config.js';
import type { ToolCall } from '../../shared/types.js';
import {
  LlmHttpError,
  makeAbortSignal,
  parseToolArgs,
  readSse,
  resolveHeaders,
  throwHttpError,
  type LlmRequest,
  type LlmResult,
} from './types.js';

interface StreamToolCallAcc {
  id: string;
  name: string;
  args: string;
}

export async function streamOpenAI(req: LlmRequest): Promise<LlmResult> {
  if (req.config.useResponseApi) return streamOpenAIResponses(req);
  const { signal, cleanup } = makeAbortSignal(req);
  try {
    const url = req.config.useFullUrl
      ? req.config.baseUrl
      : joinUrl(req.config.baseUrl, 'v1/chat/completions');
    const messages: Record<string, unknown>[] = [];
    if (req.systemPrompt.trim()) messages.push({ role: 'system', content: req.systemPrompt });

    for (const m of req.messages) {
      if (m.role === 'user') {
        if (m.images?.length) {
          const parts: unknown[] = [];
          if (m.content) parts.push({ type: 'text', text: m.content });
          for (const img of m.images) {
            if (img.dataUrl) parts.push({ type: 'image_url', image_url: { url: img.dataUrl } });
          }
          messages.push({ role: 'user', content: parts.length ? parts : m.content });
        } else {
          messages.push({ role: 'user', content: m.content });
        }
      } else if (m.role === 'assistant') {
        const msg: Record<string, unknown> = { role: 'assistant', content: m.content || '' };
        if (m.toolCalls?.length) {
          msg.tool_calls = m.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: JSON.stringify(tc.arguments || {}) },
          }));
        }
        if (m.reasoning) msg.reasoning_content = m.reasoning;
        messages.push(msg);
      } else if (m.role === 'tool') {
        messages.push({
          role: 'tool',
          tool_call_id: m.toolCallId,
          content: m.content,
        });
      }
    }

    const body: Record<string, unknown> = {
      model: req.model,
      messages,
      stream: true,
      stream_options: { include_usage: true },
    };
    if (req.tools.length) {
      body.tools = req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
      body.tool_choice = 'auto';
    }
    if (req.maxOutputTokens) body.max_tokens = req.maxOutputTokens;
    if (req.reasoningEffort && req.reasoningEffort !== 'none') {
      body.reasoning_effort = req.reasoningEffort === 'xhigh' ? 'high' : req.reasoningEffort;
    }
    if (req.config.openaiChatCacheKey) body.prompt_cache_key = `vyme-${req.model}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${req.apiKey}`,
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
    const toolAcc = new Map<number, StreamToolCallAcc>();
    const declared = new Set<string>();

    const handlePayload = (data: string) => {
      if (data === '[DONE]') return;
      let json: any;
      try {
        json = JSON.parse(data);
      } catch {
        return;
      }
      if (json.error) {
        throw new LlmHttpError(json.error.message || JSON.stringify(json.error), 500, data);
      }
      const usage = json.usage;
      if (usage) {
        inputTokens = Math.max(inputTokens, Number(usage.prompt_tokens || 0));
        outputTokens = Math.max(outputTokens, Number(usage.completion_tokens || 0));
        cachedInputTokens = Math.max(
          cachedInputTokens,
          Number(usage.prompt_tokens_details?.cached_tokens || 0),
        );
      }
      const choice = json.choices?.[0];
      if (!choice) return;
      if (choice.finish_reason) stopReason = choice.finish_reason;
      const delta = choice.delta || {};
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
        reasoning += delta.reasoning_content;
        req.callbacks?.onReasoningDelta?.(delta.reasoning_content, reasoning);
      } else if (typeof delta.reasoning === 'string' && delta.reasoning) {
        reasoning += delta.reasoning;
        req.callbacks?.onReasoningDelta?.(delta.reasoning, reasoning);
      }
      if (typeof delta.content === 'string' && delta.content) {
        content += delta.content;
        req.callbacks?.onTextDelta?.(delta.content, content);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = Number(tc.index ?? 0);
          let acc = toolAcc.get(idx);
          if (!acc) {
            acc = { id: tc.id || `call_${idx}_${Math.random().toString(36).slice(2, 8)}`, name: '', args: '' };
            toolAcc.set(idx, acc);
          }
          if (tc.id) acc.id = tc.id;
          if (tc.function?.name) {
            acc.name += tc.function.name;
            if (!declared.has(acc.id)) {
              declared.add(acc.id);
            }
          }
          if (typeof tc.function?.arguments === 'string') acc.args += tc.function.arguments;
          if (acc.name && req.callbacks?.onToolCallDeclared) {
            const key = `${idx}:${acc.name}`;
            if (!declared.has(key)) {
              declared.add(key);
              req.callbacks.onToolCallDeclared(acc.name);
            }
          }
        }
      }
    };

    await readSse(res, handlePayload, signal);

    const toolCalls: ToolCall[] = Array.from(toolAcc.entries())
      .sort((a, b) => a[0] - b[0])
      .filter(([, acc]) => acc.name)
      .map(([idx, acc]) => ({
        id: acc.id || `call_${idx}`,
        name: acc.name,
        arguments: parseToolArgs(acc.args),
      }));

    if (!content && toolCalls.length === 0 && stopReason === null) {
      throw new Error('The model returned an empty response.');
    }

    return { content, reasoning, toolCalls, stopReason, inputTokens, outputTokens, cachedInputTokens };
  } finally {
    cleanup();
  }
}

async function streamOpenAIResponses(req: LlmRequest): Promise<LlmResult> {
  const { signal, cleanup } = makeAbortSignal(req);
  try {
    const url = req.config.useFullUrl ? req.config.baseUrl : joinUrl(req.config.baseUrl, 'v1/responses');
    const input: Record<string, unknown>[] = [];
    for (const m of req.messages) {
      if (m.role === 'user') {
        const content: unknown[] = [];
        if (m.content) content.push({ type: 'input_text', text: m.content });
        for (const img of m.images || []) {
          if (img.dataUrl) content.push({ type: 'input_image', image_url: img.dataUrl });
        }
        input.push({ role: 'user', content: content.length ? content : m.content });
      } else if (m.role === 'assistant') {
        if (m.content) input.push({ role: 'assistant', content: m.content });
        for (const tc of m.toolCalls || []) {
          input.push({
            type: 'function_call',
            call_id: tc.id,
            name: tc.name,
            arguments: JSON.stringify(tc.arguments || {}),
          });
        }
      } else if (m.role === 'tool') {
        input.push({ type: 'function_call_output', call_id: m.toolCallId, output: m.content });
      }
    }
    const body: Record<string, unknown> = {
      model: req.model,
      instructions: req.systemPrompt || undefined,
      input,
      stream: true,
    };
    if (req.tools.length) {
      body.tools = req.tools.map((t) => ({
        type: 'function',
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      }));
    }
    if (req.maxOutputTokens) body.max_output_tokens = req.maxOutputTokens;
    if (req.reasoningEffort && req.reasoningEffort !== 'none') {
      body.reasoning = { effort: req.reasoningEffort === 'xhigh' ? 'high' : req.reasoningEffort };
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${req.apiKey}`,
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
    const calls = new Map<string, { id: string; name: string; args: string }>();
    const byItem = new Map<string, string>();

    const handlePayload = (data: string) => {
      if (data === '[DONE]') return;
      let json: any;
      try {
        json = JSON.parse(data);
      } catch {
        return;
      }
      const type = json.type;
      if (type === 'response.output_text.delta' && typeof json.delta === 'string') {
        content += json.delta;
        req.callbacks?.onTextDelta?.(json.delta, content);
      } else if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') {
        if (typeof json.delta === 'string') {
          reasoning += json.delta;
          req.callbacks?.onReasoningDelta?.(json.delta, reasoning);
        }
      } else if (type === 'response.output_item.added' && json.item?.type === 'function_call') {
        const id = json.item.call_id || json.item.id || `call_${calls.size}`;
        const itemId = json.item.id || id;
        calls.set(id, { id, name: json.item.name || '', args: '' });
        byItem.set(itemId, id);
        if (json.item.name) req.callbacks?.onToolCallDeclared?.(json.item.name);
      } else if (type === 'response.function_call_arguments.delta') {
        const callId = byItem.get(json.item_id || '') || json.item_id;
        const c = callId ? calls.get(callId) : undefined;
        if (c && typeof json.delta === 'string') c.args += json.delta;
      } else if (type === 'response.completed') {
        const resp = json.response || {};
        stopReason = resp.status === 'incomplete' ? 'length' : 'stop';
        const usage = resp.usage;
        if (usage) {
          inputTokens = Number(usage.input_tokens || 0);
          outputTokens = Number(usage.output_tokens || 0);
          cachedInputTokens = Number(usage.input_tokens_details?.cached_tokens || 0);
        }
        for (const item of resp.output || []) {
          if (item.type === 'function_call' && item.call_id) {
            const existing = calls.get(item.call_id);
            if (existing) {
              if (item.name) existing.name = item.name;
              if (item.arguments) existing.args = item.arguments;
            } else {
              calls.set(item.call_id, { id: item.call_id, name: item.name, args: item.arguments || '' });
            }
          }
        }
      } else if (type === 'response.failed' || type === 'error') {
        throw new LlmHttpError(json.response?.error?.message || json.message || 'Responses API error', 500, data);
      }
    };

    await readSse(res, handlePayload, signal);

    const toolCalls: ToolCall[] = Array.from(calls.values())
      .filter((c) => c.name)
      .map((c) => ({ id: c.id, name: c.name, arguments: parseToolArgs(c.args) }));

    return { content, reasoning, toolCalls, stopReason, inputTokens, outputTokens, cachedInputTokens };
  } finally {
    cleanup();
  }
}

export async function fetchOpenAIModels(
  baseUrl: string,
  apiKey: string,
  type: 'OPENAI' | 'ANTHROPIC' | 'GEMINI',
  extraHeaders?: Record<string, string>,
): Promise<string[]> {
  let url: string;
  const headers: Record<string, string> = { ...(extraHeaders || {}) };
  if (type === 'GEMINI') {
    url = joinUrl(baseUrl, 'v1beta/models?pageSize=1000');
    headers['x-goog-api-key'] = apiKey;
  } else if (type === 'ANTHROPIC') {
    url = joinUrl(baseUrl, 'v1/models?limit=1000');
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else {
    url = joinUrl(baseUrl, 'v1/models');
    headers.Authorization = `Bearer ${apiKey}`;
  }
  headers.Accept = 'application/json';
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
  if (!res.ok) await throwHttpError(res);
  const json: any = await res.json();
  if (type === 'GEMINI') {
    return (json.models || [])
      .filter((m: any) => !Array.isArray(m.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent'))
      .map((m: any) => String(m.name || '').replace(/^models\//, ''))
      .filter(Boolean);
  }
  return (json.data || json.models || [])
    .map((m: any) => String(m.id || m.name || ''))
    .filter(Boolean);
}
