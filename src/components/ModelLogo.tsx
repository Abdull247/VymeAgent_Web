import { Cloud, Cpu } from 'lucide-react';
import { cn } from '../lib/utils';

/** Brand keys that have a logo in /public/model-icons (converted from the mobile app drawables). */
const BRAND_KEYS = new Set([
  'doubao',
  'minimax',
  'moonshot',
  'zhipu',
  'alibaba',
  'deepseek',
  'grok',
  'groq',
  'anthropic',
  'google',
  'hunyuan',
  'openrouter',
  'perplexity',
  'siliconflow',
  'ollama',
  'meta',
  'mistral',
  'openai',
]);

/** Brands the mobile app tints to the theme foreground (white in dark, black in light). */
const TINTED = new Set(['grok', 'groq', 'moonshot', 'openai', 'openrouter', 'perplexity', 'ollama', 'meta', 'mistral']);

/** Same matching order as modelBrandKey() in the mobile app's ProviderLogo.kt. */
export function modelBrandKey(modelName: string): string {
  const target = (modelName || '').toLowerCase();
  if (target.includes('doubao')) return 'doubao';
  if (target.includes('minimax') || target.includes('abab')) return 'minimax';
  if (target.includes('moonshot') || target.includes('kimi')) return 'moonshot';
  if (target.includes('zhipu') || target.includes('bigmodel') || target.includes('glm')) return 'zhipu';
  if (target.includes('qwen') || target.includes('alibaba') || target.includes('aliyun') || target.includes('dashscope')) return 'alibaba';
  if (target.includes('deepseek') || target.includes('deep-seek')) return 'deepseek';
  if (target.includes('grok') || target.includes('xai')) return 'grok';
  if (target.includes('groq')) return 'groq';
  if (target.includes('claude') || target.includes('anthropic')) return 'anthropic';
  if (target.includes('google') || target.includes('gemini') || target.includes('gemma')) return 'google';
  if (target.includes('hunyuan') || target.includes('tencent')) return 'hunyuan';
  if (target.includes('openrouter')) return 'openrouter';
  if (target.includes('perplexity')) return 'perplexity';
  if (target.includes('siliconflow')) return 'siliconflow';
  if (target.includes('ollama')) return 'ollama';
  if (target.includes('meta') || target.includes('llama')) return 'meta';
  if (target.includes('mistral')) return 'mistral';
  if (
    target.includes('gpt') ||
    target.includes('o1') ||
    target.includes('o3') ||
    target.includes('o4') ||
    target.includes('openai') ||
    target.includes('chatgpt') ||
    target.includes('dall-e')
  ) {
    return 'openai';
  }
  return 'other';
}

/** Provider name wins; the protocol type is the fallback (same as providerBrandKey in the mobile app). */
export function providerBrandKey(name: string, type?: string): string {
  const byName = modelBrandKey(name);
  if (BRAND_KEYS.has(byName)) return byName;
  if (type === 'ANTHROPIC') return 'anthropic';
  if (type === 'GEMINI') return 'google';
  if (type === 'OPENAI') return 'openai';
  return 'other';
}

export function ModelLogo({
  model,
  providerName,
  providerType,
  size = 20,
  className,
}: {
  /** Model name; when set, the brand is picked from the model name. */
  model?: string | null;
  providerName?: string;
  providerType?: string;
  size?: number;
  className?: string;
}) {
  const key = model != null && model !== '' ? modelBrandKey(model) : providerBrandKey(providerName || '', providerType);
  if (!BRAND_KEYS.has(key)) {
    return <Cpu size={size} className={cn('shrink-0 text-[var(--vyme-muted)]', className)} />;
  }
  return (
    <img
      src={`/model-icons/${key}.svg`}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={cn('shrink-0 select-none object-contain', TINTED.has(key) && 'model-logo-tint', className)}
      style={{ width: size, height: size }}
    />
  );
}

export { Cloud as ProviderFallbackIcon };
