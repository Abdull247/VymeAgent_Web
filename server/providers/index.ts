import type { LlmRequest, LlmResult } from './types.js';
import { streamOpenAI } from './openai.js';
import { streamAnthropic } from './anthropic.js';
import { streamGemini } from './gemini.js';

export async function streamLlm(req: LlmRequest): Promise<LlmResult> {
  if (req.config.type === 'ANTHROPIC') return streamAnthropic(req);
  if (req.config.type === 'GEMINI') return streamGemini(req);
  return streamOpenAI(req);
}

export * from './types.js';
export { fetchOpenAIModels } from './openai.js';
