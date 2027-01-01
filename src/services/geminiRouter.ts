import type { AIEffort, Recipe } from '../types/kitchen';
import { recordAIDiagnostic } from './aiAdapter';
import {
  ALL_TEXT_MODEL_COUNT,
  PROVIDER_POOLS,
  type ModelHealthResult,
  type ProviderHealthSnapshot,
  type ProviderId,
} from './aiProviderConfig';
import { searchUnifiedRecipes, type RecipeSearchSource } from './recipeDb';
import { hasIndexedDB, safeFetchJson, safeStorage } from '../utils/safeStorage';

export type FreeTierModelId =
  | 'auto'
  | 'gemini-helium'
  | 'gemini-4-hydrogen'
  | 'gemini-3.8-flash'
  | 'gemini-3.6-flash'
  | 'gemini-3.5-flash-lite';

export type ByokProviderId = ProviderId;

export interface ByokKeys {
  gemini: string;
  groq: string;
  sambanova: string;
  cohere: string;
  mistral: string;
}

export interface GeminiRouterOptions {
  modelPreference?: FreeTierModelId;
  aiEffort?: AIEffort;
  languageCode?: string;
  systemInstruction?: string;
  temperature?: number;
  timeoutMs?: number;
  skipCache?: boolean;
}

export interface RouterAnswerResult {
  text: string;
  providerUsed: string;
  modelUsed: string;
  cached: boolean;
  triedCount: number;
}

interface CachedAnswerEntry {
  key: string;
  text: string;
  providerUsed: string;
  modelUsed: string;
  savedAt: string;
}

const BYOK_STORAGE_KEY = 'kitchenai_byok_keys_v1';
const ANSWER_CACHE_STORAGE_KEY = 'kitchenai_ai_answer_cache_v1';
const HEALTH_SNAPSHOT_STORAGE_KEY = 'kitchenai_provider_health_v1';
const MAX_CACHED_ANSWERS = 50;

export function getAiProxyBaseUrl(): string {
  try {
    const env = (import.meta as { env?: Record<string, string | undefined> }).env;
    const raw = env?.VITE_AI_PROXY_URL?.trim() || '';
    if (!raw || raw.includes('...') || raw.includes('[') || raw.includes(']')) {
      return '';
    }
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return raw.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function getEndpoint(workerPath: string, serverFallbackPath: string): string {
  const base = getAiProxyBaseUrl();
  return base ? `${base}${workerPath}` : serverFallbackPath;
}

// ---------------------------------------------------------------------------
// Optional user BYOK keys (strictly localStorage, never logged or shared)
// ---------------------------------------------------------------------------
const EMPTY_BYOK: ByokKeys = {
  gemini: '',
  groq: '',
  sambanova: '',
  cohere: '',
  mistral: '',
};

export function getByokKeys(): ByokKeys {
  const parsed = safeStorage.get<Partial<ByokKeys>>(BYOK_STORAGE_KEY, {});
  return {
    gemini: typeof parsed?.gemini === 'string' ? parsed.gemini.trim() : '',
    groq: typeof parsed?.groq === 'string' ? parsed.groq.trim() : '',
    sambanova: typeof parsed?.sambanova === 'string' ? parsed.sambanova.trim() : '',
    cohere: typeof parsed?.cohere === 'string' ? parsed.cohere.trim() : '',
    mistral: typeof parsed?.mistral === 'string' ? parsed.mistral.trim() : '',
  };
}

export function saveByokKeys(keys: Partial<ByokKeys>): ByokKeys {
  const current = getByokKeys();
  const next: ByokKeys = {
    gemini: typeof keys.gemini === 'string' ? keys.gemini.trim() : current.gemini,
    groq: typeof keys.groq === 'string' ? keys.groq.trim() : current.groq,
    sambanova: typeof keys.sambanova === 'string' ? keys.sambanova.trim() : current.sambanova,
    cohere: typeof keys.cohere === 'string' ? keys.cohere.trim() : current.cohere,
    mistral: typeof keys.mistral === 'string' ? keys.mistral.trim() : current.mistral,
  };
  safeStorage.set(BYOK_STORAGE_KEY, next);
  return next;
}

export function clearByokKeys(): void {
  safeStorage.remove(BYOK_STORAGE_KEY);
}

export function buildByokHeaders(): Record<string, string> {
  const keys = getByokKeys();
  const headers: Record<string, string> = {};
  if (keys.gemini) headers['x-byok-gemini'] = keys.gemini;
  if (keys.groq) headers['x-byok-groq'] = keys.groq;
  if (keys.sambanova) headers['x-byok-sambanova'] = keys.sambanova;
  if (keys.cohere) headers['x-byok-cohere'] = keys.cohere;
  if (keys.mistral) headers['x-byok-mistral'] = keys.mistral;
  return headers;
}

// ---------------------------------------------------------------------------
// Local 50-answer cache (0 API calls for repeat questions)
// ---------------------------------------------------------------------------
function normalizeAnswerCacheKey(
  prompt: string,
  languageCode: string,
  effort: AIEffort
): string {
  const cleanPrompt = prompt.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 400);
  return `${languageCode.toLowerCase()}|${effort}|${cleanPrompt}`;
}

function loadAnswerCache(): CachedAnswerEntry[] {
  const parsed = safeStorage.get<CachedAnswerEntry[]>(ANSWER_CACHE_STORAGE_KEY, []);
  return Array.isArray(parsed) ? parsed.slice(0, MAX_CACHED_ANSWERS) : [];
}

export function getCachedAIAnswer(
  prompt: string,
  languageCode = 'en',
  effort: AIEffort = 'fast'
): RouterAnswerResult | null {
  const key = normalizeAnswerCacheKey(prompt, languageCode, effort);
  const hit = loadAnswerCache().find((entry) => entry && entry.key === key && typeof entry.text === 'string');
  if (!hit) return null;
  return {
    text: hit.text,
    providerUsed: hit.providerUsed,
    modelUsed: hit.modelUsed,
    cached: true,
    triedCount: 0,
  };
}

export function saveCachedAIAnswer(
  prompt: string,
  result: Omit<RouterAnswerResult, 'cached' | 'triedCount'>,
  languageCode = 'en',
  effort: AIEffort = 'fast'
): void {
  const key = normalizeAnswerCacheKey(prompt, languageCode, effort);
  const existing = loadAnswerCache().filter((entry) => entry && entry.key !== key);
  const next: CachedAnswerEntry[] = [
    {
      key,
      text: result.text,
      providerUsed: result.providerUsed,
      modelUsed: result.modelUsed,
      savedAt: new Date().toISOString(),
    },
    ...existing,
  ].slice(0, MAX_CACHED_ANSWERS);
  safeStorage.set(ANSWER_CACHE_STORAGE_KEY, next);
}

export function clearAIAnswerCache(): void {
  safeStorage.remove(ANSWER_CACHE_STORAGE_KEY);
}

export function getCachedAIAnswerCount(): number {
  return loadAnswerCache().length;
}

// ---------------------------------------------------------------------------
// Zero-AI shortcut: search/open catalog recipes from built-in SQLite / IndexedDB
// ---------------------------------------------------------------------------
export async function tryZeroAIShortcut(
  query: string,
  filters?: {
    continent?: string;
    maxMinutes?: number;
    limit?: number;
  }
): Promise<{ recipes: Recipe[]; sourceUsed: RecipeSearchSource }> {
  return searchUnifiedRecipes(query, filters);
}

// ---------------------------------------------------------------------------
// Live Provider Health Snapshot & Verification
// ---------------------------------------------------------------------------
function buildEmptySnapshot(): ProviderHealthSnapshot {
  return {
    db: {
      engine: hasIndexedDB() ? 'indexeddb' : 'unavailable',
      status: 'fallback',
      recipeCount: 0,
    },
    webLookup: {
      themealdb: true,
      wikipedia: true,
      wikibooks: true,
      tavily: false,
      exa: false,
      serper: false,
    },
    configured: {
      GEMINI_API_KEY: false,
      GROQ_API_KEY: false,
      SAMBANOVA_API_KEY: false,
      COHERE_API_KEY: false,
      MISTRAL_API_KEY: false,
      TAVILY_API_KEY: false,
      EXA_API_KEY: false,
      SERPER_API_KEY: false,
    },
    verifiedAt: null,
    results: PROVIDER_POOLS.flatMap((pool) =>
      pool.models.map((model) => ({
        provider: pool.provider,
        model,
        status: 'NOT_CONFIGURED' as const,
        message: 'Not verified yet',
      }))
    ),
    readyCount: 0,
    totalCount: ALL_TEXT_MODEL_COUNT,
  };
}

function normalizeSnapshot(
  raw: Partial<ProviderHealthSnapshot> | null | undefined,
  fallback?: ProviderHealthSnapshot
): ProviderHealthSnapshot {
  const base = fallback || buildEmptySnapshot();
  const data = raw && typeof raw === 'object' ? raw : {};
  const results =
    Array.isArray(data.results) && data.results.length > 0
      ? data.results.filter((r) => r && typeof r.provider === 'string' && typeof r.model === 'string')
      : base.results;

  return {
    db: {
      engine: data.db?.engine || base.db?.engine || (hasIndexedDB() ? 'indexeddb' : 'unavailable'),
      status: data.db?.status || base.db?.status || 'fallback',
      recipeCount: typeof data.db?.recipeCount === 'number' ? data.db.recipeCount : base.db?.recipeCount ?? 0,
    },
    webLookup: {
      themealdb: data.webLookup?.themealdb ?? base.webLookup?.themealdb ?? true,
      wikipedia: data.webLookup?.wikipedia ?? base.webLookup?.wikipedia ?? true,
      wikibooks: data.webLookup?.wikibooks ?? base.webLookup?.wikibooks ?? true,
      tavily: Boolean(data.webLookup?.tavily ?? base.webLookup?.tavily),
      exa: Boolean(data.webLookup?.exa ?? base.webLookup?.exa),
      serper: Boolean(data.webLookup?.serper ?? base.webLookup?.serper),
    },
    configured: {
      GEMINI_API_KEY: Boolean(data.configured?.GEMINI_API_KEY ?? base.configured.GEMINI_API_KEY),
      GROQ_API_KEY: Boolean(data.configured?.GROQ_API_KEY ?? base.configured.GROQ_API_KEY),
      SAMBANOVA_API_KEY: Boolean(data.configured?.SAMBANOVA_API_KEY ?? base.configured.SAMBANOVA_API_KEY),
      COHERE_API_KEY: Boolean(data.configured?.COHERE_API_KEY ?? base.configured.COHERE_API_KEY),
      MISTRAL_API_KEY: Boolean(data.configured?.MISTRAL_API_KEY ?? base.configured.MISTRAL_API_KEY),
      TAVILY_API_KEY: Boolean(data.configured?.TAVILY_API_KEY ?? base.configured.TAVILY_API_KEY),
      EXA_API_KEY: Boolean(data.configured?.EXA_API_KEY ?? base.configured.EXA_API_KEY),
      SERPER_API_KEY: Boolean(data.configured?.SERPER_API_KEY ?? base.configured.SERPER_API_KEY),
      CLOUDFLARE_AI_URL: Boolean(data.configured?.CLOUDFLARE_AI_URL ?? base.configured.CLOUDFLARE_AI_URL),
      NVIDIA_NIM_API_KEY: Boolean(data.configured?.NVIDIA_NIM_API_KEY ?? base.configured.NVIDIA_NIM_API_KEY),
      QWEN_CLOUD_URL: Boolean(data.configured?.QWEN_CLOUD_URL ?? base.configured.QWEN_CLOUD_URL),
    },
    verifiedAt: data.verifiedAt ?? base.verifiedAt ?? null,
    results,
    readyCount:
      typeof data.readyCount === 'number' && (Array.isArray(data.results) ? data.results.length > 0 : true)
        ? data.readyCount
        : base.readyCount,
    totalCount: typeof data.totalCount === 'number' && data.totalCount > 0 ? data.totalCount : ALL_TEXT_MODEL_COUNT,
  };
}

export function loadSavedHealthSnapshot(): ProviderHealthSnapshot {
  const parsed = safeStorage.get<Partial<ProviderHealthSnapshot> | null>(
    HEALTH_SNAPSHOT_STORAGE_KEY,
    null
  );
  return normalizeSnapshot(parsed, buildEmptySnapshot());
}

function saveHealthSnapshot(snapshot: ProviderHealthSnapshot): void {
  safeStorage.set(HEALTH_SNAPSHOT_STORAGE_KEY, snapshot);
}

export async function fetchProviderHealth(): Promise<ProviderHealthSnapshot> {
  const endpoint = getEndpoint('/health', '/api/health/providers');
  const saved = loadSavedHealthSnapshot();
  const result = await safeFetchJson<Partial<ProviderHealthSnapshot>>(
    endpoint,
    { method: 'GET' },
    12_000
  );
  if (!result.ok || !result.data) return saved;
  return normalizeSnapshot(result.data, saved);
}

export async function verifyAllProvidersAndModels(
  adminToken?: string
): Promise<ProviderHealthSnapshot & { throttled?: boolean; retryAfterSeconds?: number; error?: string }> {
  const endpoint = getEndpoint('/health/verify', '/api/health/verify');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (adminToken?.trim()) {
    headers['x-admin-token'] = adminToken.trim();
  }

  const result = await safeFetchJson<
    Partial<ProviderHealthSnapshot> & {
      throttled?: boolean;
      retryAfterSeconds?: number;
      error?: string;
    }
  >(endpoint, { method: 'POST', headers }, 30_000);

  if (!result.ok || !result.data) {
    throw new Error(result.error || `Verification failed (HTTP ${result.status || 'network'})`);
  }

  const prev = loadSavedHealthSnapshot();
  const snapshot = normalizeSnapshot(
    {
      ...result.data,
      verifiedAt: result.data.verifiedAt || new Date().toISOString(),
      results: Array.isArray(result.data.results) ? result.data.results : [],
      readyCount: typeof result.data.readyCount === 'number' ? result.data.readyCount : 0,
    },
    prev
  );
  saveHealthSnapshot(snapshot);
  return {
    ...snapshot,
    throttled: result.data.throttled,
    retryAfterSeconds: result.data.retryAfterSeconds,
  };
}

export async function testByokProviderKey(
  provider: ByokProviderId,
  apiKey: string
): Promise<{
  provider: ByokProviderId;
  verifiedAt: string;
  results: ModelHealthResult[];
  readyCount: number;
  totalCount: number;
}> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    throw new Error('Enter an API key first.');
  }
  const endpoint = getEndpoint('/health/verify-byok', '/api/ai/test-byok');
  const result = await safeFetchJson<{
    provider?: ByokProviderId;
    verifiedAt?: string;
    results?: ModelHealthResult[];
    readyCount?: number;
    totalCount?: number;
    error?: string;
  }>(
    endpoint,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, apiKey: trimmed }),
    },
    20_000
  );

  if (!result.ok || !result.data) {
    throw new Error(result.error || `Key test failed (HTTP ${result.status || 'network'})`);
  }
  return {
    provider,
    verifiedAt: result.data.verifiedAt || new Date().toISOString(),
    results: Array.isArray(result.data.results) ? result.data.results : [],
    readyCount: typeof result.data.readyCount === 'number' ? result.data.readyCount : 0,
    totalCount: typeof result.data.totalCount === 'number' ? result.data.totalCount : 0,
  };
}

// ---------------------------------------------------------------------------
// Main 2-Level Free-Tier Failover Chat Router
// ---------------------------------------------------------------------------
export async function callGeminiFreeTierRouter(
  prompt: string,
  options: GeminiRouterOptions = {}
): Promise<RouterAnswerResult> {
  const effort = options.aiEffort || 'fast';
  const languageCode = options.languageCode || 'en';
  const timeoutMs = options.timeoutMs || 30_000;
  const startTime = Date.now();

  const hasByok = Object.keys(buildByokHeaders()).length > 0;
  if (!options.skipCache && !hasByok) {
    const cached = getCachedAIAnswer(prompt, languageCode, effort);
    if (cached) {
      recordAIDiagnostic({
        tier: 'Local Answer Cache',
        model: cached.modelUsed,
        endpoint: 'localStorage',
        status: 200,
        ok: true,
        message: 'Instant repeat answer (0 API calls)',
        durationMs: 1,
      });
      return cached;
    }
  }

  const endpoint = getEndpoint('/chat', '/api/ai/chat');
  const result = await safeFetchJson<{
    text?: string;
    reply?: string;
    providerUsed?: string;
    modelUsed?: string;
    cached?: boolean;
    triedCount?: number;
    error?: string;
  }>(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...buildByokHeaders(),
      },
      body: JSON.stringify({
        prompt,
        messages: [{ role: 'user', text: prompt }],
        languageCode,
        aiEffort: effort,
        systemInstruction: options.systemInstruction,
      }),
    },
    timeoutMs
  );

  if (!result.ok || !result.data) {
    const errorMsg = result.error || `AI proxy returned HTTP ${result.status || 'network'}`;
    recordAIDiagnostic({
      tier: '2-Level Router',
      model: options.modelPreference || 'auto',
      endpoint,
      status: result.status || 500,
      ok: false,
      message: errorMsg,
      durationMs: Date.now() - startTime,
    });
    throw new Error(`All free-tier AI models failed. Last error: ${errorMsg}`);
  }

  const text = (result.data.text || result.data.reply || '').trim();
  if (!text) {
    throw new Error('Empty response from AI proxy');
  }

  const providerUsed = result.data.providerUsed || 'gemini';
  const modelUsed = result.data.modelUsed || 'gemini-helium';
  const cached = Boolean(result.data.cached);
  const triedCount = typeof result.data.triedCount === 'number' ? result.data.triedCount : 1;

  if (!hasByok && !cached) {
    saveCachedAIAnswer(prompt, { text, providerUsed, modelUsed }, languageCode, effort);
  }

  recordAIDiagnostic({
    tier: `2-Level Router (${providerUsed})`,
    model: modelUsed,
    endpoint,
    status: 200,
    ok: true,
    message: cached ? 'Served from server prompt cache' : `Success after ${triedCount} attempt(s)`,
    durationMs: Date.now() - startTime,
  });

  return { text, providerUsed, modelUsed, cached, triedCount };
}
