import type { AIEffort } from '../types/kitchen';

export type ProviderId = 'gemini' | 'groq' | 'sambanova' | 'cohere' | 'mistral';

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
  db?: {
    engine: 'sqlite' | 'indexeddb' | 'unavailable';
    status: 'ready' | 'fallback';
    recipeCount: number;
    savedCount?: number;
    courseDoneCount?: number;
  };
  webLookup?: {
    themealdb: boolean;
    wikipedia: boolean;
    wikibooks: boolean;
    tavily: boolean;
    exa: boolean;
    serper: boolean;
  };
  configured: {
    GEMINI_API_KEY: boolean;
    GROQ_API_KEY: boolean;
    SAMBANOVA_API_KEY: boolean;
    COHERE_API_KEY: boolean;
    MISTRAL_API_KEY: boolean;
    TAVILY_API_KEY?: boolean;
    EXA_API_KEY?: boolean;
    SERPER_API_KEY?: boolean;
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
  secretName:
    | 'GEMINI_API_KEY'
    | 'GROQ_API_KEY'
    | 'SAMBANOVA_API_KEY'
    | 'COHERE_API_KEY'
    | 'MISTRAL_API_KEY';
  models: string[];
  endpointLabel: string;
  quotaNote: string;
}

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

export const SAMBANOVA_MODELS = [
  'Meta-Llama-3.3-70B-Instruct',
  'Meta-Llama-3.1-8B-Instruct',
] as const;

export const COHERE_MODELS = [
  'command-a-03-2025',
  'command-r-plus',
] as const;

export const MISTRAL_MODELS = [
  'mistral-small-latest',
  'open-mistral-nemo',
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
    provider: 'gemini',
    label: 'Google AI Studio (Gemini)',
    secretName: 'GEMINI_API_KEY',
    models: [...GEMINI_TEXT_MODELS],
    endpointLabel: 'generativelanguage.googleapis.com',
    quotaNote: 'Default · free tier, no card',
  },
  {
    provider: 'groq',
    label: 'Groq',
    secretName: 'GROQ_API_KEY',
    models: [...GROQ_MODELS],
    endpointLabel: 'api.groq.com/openai/v1',
    quotaNote: 'Fast OpenAI-compatible · no card',
  },
  {
    provider: 'sambanova',
    label: 'SambaNova Cloud',
    secretName: 'SAMBANOVA_API_KEY',
    models: [...SAMBANOVA_MODELS],
    endpointLabel: 'api.sambanova.ai/v1',
    quotaNote: '20 RPM / 20 req/day per model · dynamic check',
  },
  {
    provider: 'cohere',
    label: 'Cohere',
    secretName: 'COHERE_API_KEY',
    models: [...COHERE_MODELS],
    endpointLabel: 'api.cohere.ai/compatibility/v1',
    quotaNote: 'Trial key · 1,000 calls/month',
  },
  {
    provider: 'mistral',
    label: 'Mistral Free Mode',
    secretName: 'MISTRAL_API_KEY',
    models: [...MISTRAL_MODELS],
    endpointLabel: 'api.mistral.ai/v1',
    quotaNote: 'Free tier · no card',
  },
];

export const ALL_TEXT_MODEL_COUNT =
  GEMINI_TEXT_MODELS.length +
  GROQ_MODELS.length +
  SAMBANOVA_MODELS.length +
  COHERE_MODELS.length +
  MISTRAL_MODELS.length;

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
    // Tamil / Sinhala / Multilingual / Deep Chef
    return ['gemini', 'cohere', 'groq', 'sambanova', 'mistral'];
  }
  // Fast Chat
  return ['gemini', 'groq', 'mistral', 'sambanova', 'cohere'];
}
