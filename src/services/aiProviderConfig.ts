import type { AIEffort } from '../types/kitchen';

export type ProviderId = 'cerebras' | 'gemini' | 'groq' | 'workers-ai';

export type ModelHealthStatus =
  | 'OK'
  | 'INVALID_KEY'
  | 'RATE_LIMITED'
  | 'MODEL_UNAVAILABLE'
  | 'TIMEOUT'
  | 'ERROR'
  | 'NOT_CONFIGURED';

export interface ModelHealthResult {
  provider: ProviderId;
  model: string;
  status: ModelHealthStatus;
  httpStatus?: number;
  latencyMs?: number;
  retryAfterSeconds?: number;
  message?: string;
}

export interface ProviderHealthSnapshot {
  configured: {
    GEMINI_API_KEY: boolean;
    CEREBRAS_API_KEY: boolean;
    GROQ_API_KEY: boolean;
    AI: boolean;
    CLOUDFLARE_AI_URL?: boolean;
    NVIDIA_NIM_API_KEY?: boolean;
    QWEN_CLOUD_URL?: boolean;
  };
  verifiedAt: string | null;
  results: ModelHealthResult[];
  readyCount: number;
  totalCount: number;
}

export interface ProviderModelPool {
  provider: ProviderId;
  label: string;
  models: string[];
  endpointLabel: string;
}

export const CEREBRAS_MODELS = [
  'qwen-3.8-27b',
  'inkling-2-small',
  'gpt-oss-120b',
] as const;

export const GEMINI_TEXT_MODELS = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
] as const;

export const GROQ_MODELS = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b',
] as const;

export const WORKERS_AI_MODELS = [
  '@cf/meta/llama-3.1-8b-instruct',
  '@cf/meta/m2m100-1.2b',
] as const;

/**
 * Audio/TTS models remain strictly separate from the free-tier text pool.
 */
export const DEDICATED_TTS_MODELS = [
  'gemini-3.8-flash-lite-tts',
  'gemini-3.8-flash-tts',
] as const;

export const PROVIDER_POOLS: ProviderModelPool[] = [
  {
    provider: 'cerebras',
    label: 'Cerebras',
    models: [...CEREBRAS_MODELS],
    endpointLabel: 'api.cerebras.ai',
  },
  {
    provider: 'gemini',
    label: 'Google AI Studio (Gemini)',
    models: [...GEMINI_TEXT_MODELS],
    endpointLabel: 'generativelanguage.googleapis.com',
  },
  {
    provider: 'groq',
    label: 'Groq',
    models: [...GROQ_MODELS],
    endpointLabel: 'api.groq.com',
  },
  {
    provider: 'workers-ai',
    label: 'Cloudflare Workers AI',
    models: [...WORKERS_AI_MODELS],
    endpointLabel: 'Workers AI Binding',
  },
];

export const ALL_TEXT_MODEL_COUNT =
  CEREBRAS_MODELS.length +
  GEMINI_TEXT_MODELS.length +
  GROQ_MODELS.length +
  WORKERS_AI_MODELS.length;

export function getCerebrasMaxCompletionTokens(effort: AIEffort = 'fast'): number {
  if (effort === 'deep') return 2048;
  if (effort === 'balanced') return 1200;
  return 600;
}

export function getProviderOrderForRequest(
  languageCode: string | undefined,
  effort: AIEffort = 'fast'
): ProviderId[] {
  const lang = (languageCode || 'en').toLowerCase().trim();
  const isMultilingualPriority =
    effort === 'deep' ||
    lang.startsWith('ta') ||
    lang.startsWith('si') ||
    (lang !== 'en' && !lang.startsWith('en-'));

  if (isMultilingualPriority) {
    return ['gemini', 'cerebras', 'groq', 'workers-ai'];
  }
  return ['cerebras', 'gemini', 'groq', 'workers-ai'];
}
