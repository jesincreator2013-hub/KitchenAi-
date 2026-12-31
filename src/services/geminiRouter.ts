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

export type FreeTierModelId =
  | 'auto'
  | 'gemini-helium'
  | 'gemini-4-hydrogen'
  | 'gemini-3.8-flash'
  | 'gemini-3.6-flash'
  | 'gemini-3.5-flash-lite';

export type ByokProviderId = Exclude<ProviderId, 'workers-ai'>;

export interface ByokKeys {
  gemini: string;
  cerebras: string;
  groq: string;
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
    return raw ? raw.replace(/\/+$/, '') : '';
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
export function getByokKeys(): ByokKeys {
  try {
    if (typeof localStorage === 'undefined') return { gemini: '', cerebras: '', groq: '' };
    const raw = localStorage.getItem(BYOK_STORAGE_KEY);
    if (!raw) return { gemini: '', cerebras: '', groq: '' };
    const parsed = JSON.parse(raw) as Partial<ByokKeys>;
    return {
      gemini: typeof parsed.gemini === 'string' ? parsed.gemini.trim() : '',
      cerebras: typeof parsed.cerebras === 'string' ? parsed.cerebras.trim() : '',
      groq: typeof parsed.groq === 'string' ? parsed.groq.trim() : '',
    };
  } catch {
    return { gemini: '', cerebras: '', groq: '' };
  }
}

export function saveByokKeys(keys: Partial<ByokKeys>): ByokKeys {
  const current = getByokKeys();
  const next: ByokKeys = {
    gemini: typeof keys.gemini === 'string' ? keys.gemini.trim() : current.gemini,
    cerebras: typeof keys.cerebras === 'string' ? keys.cerebras.trim() : current.cerebras,
    groq: typeof keys.groq === 'string' ? keys.groq.trim() : current.groq,
  };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BYOK_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage errors
  }
  return next;
}

export function clearByokKeys(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(BYOK_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function buildByokHeaders(): Record<string, string> {
  const keys = getByokKeys();
  const headers: Record<string, string> = {};
  if (keys.gemini) headers['x-byok-gemini'] = keys.gemini;
  if (keys.cerebras) headers['x-byok-cerebras'] = keys.cerebras;
  if (keys.groq) headers['x-byok-groq'] = keys.groq;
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
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(ANSWER_CACHE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as CachedAnswerEntry[];
    return Array.isArray(parsed) ? parsed.slice(0, MAX_CACHED_ANSWERS) : [];
  } catch {
    return [];
  }
}

export function getCachedAIAnswer(
  prompt: string,
  languageCode = 'en',
  effort: AIEffort = 'fast'
): RouterAnswerResult | null {
  const key = normalizeAnswerCacheKey(prompt, languageCode, effort);
  const hit = loadAnswerCache().find((entry) => entry.key === key);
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
  const existing = loadAnswerCache().filter((entry) => entry.key !== key);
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
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ANSWER_CACHE_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function clearAIAnswerCache(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(ANSWER_CACHE_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export function getCachedAIAnswerCount(): number {
  return loadAnswerCache().length;
}

// ---------------------------------------------------------------------------
// Zero-AI shortcut: search/open catalog recipes from Cloud SQL / Supabase / R2 / local
// ---------------------------------------------------------------------------
export async function tryZeroAIShortcut(
  query: string,
  filters?: {
    continent?: string;
    maxMinutes?: number;
    limit?: number;
    searchSourcePref?: 'auto' | 'cloud-sql' | 'supabase';
  }
): Promise<{ recipes: Recipe[]; sourceUsed: RecipeSearchSource }> {
  return searchUnifiedRecipes(query, filters);
}

// ---------------------------------------------------------------------------
// Live Provider Health Snapshot & Verification
// ---------------------------------------------------------------------------
function buildEmptySnapshot(): ProviderHealthSnapshot {
  return {
    configured: {
      GEMINI_API_KEY: false,
      CEREBRAS_API_KEY: false,
      GROQ_API_KEY: false,
      AI: false,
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

export function loadSavedHealthSnapshot(): ProviderHealthSnapshot {
  try {
    if (typeof localStorage === 'undefined') return buildEmptySnapshot();
    const raw = localStorage.getItem(HEALTH_SNAPSHOT_STORAGE_KEY);
    if (!raw) return buildEmptySnapshot();
    const parsed = JSON.parse(raw) as ProviderHealthSnapshot;
    if (parsed && Array.isArray(parsed.results)) return parsed;
  } catch {
    // ignore
  }
  return buildEmptySnapshot();
}

function saveHealthSnapshot(snapshot: ProviderHealthSnapshot): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(HEALTH_SNAPSHOT_STORAGE_KEY, JSON.stringify(snapshot));
    }
  } catch {
    // ignore
  }
}

export async function fetchProviderHealth(): Promise<ProviderHealthSnapshot> {
  const endpoint = getEndpoint('/health', '/api/health/providers');
  try {
    const res = await fetch(endpoint, { method: 'GET' });
    if (!res.ok) return loadSavedHealthSnapshot();
    const data = (await res.json()) as Partial<ProviderHealthSnapshot>;
    const saved = loadSavedHealthSnapshot();
    const snapshot: ProviderHealthSnapshot = {
      configured: {
        GEMINI_API_KEY: Boolean(data.configured?.GEMINI_API_KEY),
        CEREBRAS_API_KEY: Boolean(data.configured?.CEREBRAS_API_KEY),
        GROQ_API_KEY: Boolean(data.configured?.GROQ_API_KEY),
        AI: Boolean(data.configured?.AI),
        CLOUDFLARE_AI_URL: Boolean(data.configured?.CLOUDFLARE_AI_URL),
        NVIDIA_NIM_API_KEY: Boolean(data.configured?.NVIDIA_NIM_API_KEY),
        QWEN_CLOUD_URL: Boolean(data.configured?.QWEN_CLOUD_URL),
      },
      verifiedAt: data.verifiedAt ?? saved.verifiedAt ?? null,
      results:
        Array.isArray(data.results) && data.results.length > 0
          ? data.results
          : saved.results,
      readyCount:
        typeof data.readyCount === 'number' && (data.results?.length ?? 0) > 0
          ? data.readyCount
          : saved.readyCount,
      totalCount: data.totalCount || ALL_TEXT_MODEL_COUNT,
    };
    return snapshot;
  } catch {
    return loadSavedHealthSnapshot();
  }
}

export async function verifyAllProvidersAndModels(
  adminToken?: string
): Promise<ProviderHealthSnapshot & { throttled?: boolean; retryAfterSeconds?: number; error?: string }> {
  const endpoint = getEndpoint('/health/verify', '/api/health/verify');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (adminToken?.trim()) {
    headers['x-admin-token'] = adminToken.trim();
  }

  const res = await fetch(endpoint, { method: 'POST', headers });
  const data = (await res.json().catch(() => ({}))) as Partial<ProviderHealthSnapshot> & {
    throttled?: boolean;
    retryAfterSeconds?: number;
    error?: string;
  };

  if (!res.ok) {
    throw new Error(data.error || `Verification failed (HTTP ${res.status})`);
  }

  const snapshot: ProviderHealthSnapshot = {
    configured: {
      GEMINI_API_KEY: Boolean(data.configured?.GEMINI_API_KEY),
      CEREBRAS_API_KEY: Boolean(data.configured?.CEREBRAS_API_KEY),
      GROQ_API_KEY: Boolean(data.configured?.GROQ_API_KEY),
      AI: Boolean(data.configured?.AI),
      CLOUDFLARE_AI_URL: Boolean(data.configured?.CLOUDFLARE_AI_URL),
      NVIDIA_NIM_API_KEY: Boolean(data.configured?.NVIDIA_NIM_API_KEY),
      QWEN_CLOUD_URL: Boolean(data.configured?.QWEN_CLOUD_URL),
    },
    verifiedAt: data.verifiedAt || new Date().toISOString(),
    results: Array.isArray(data.results) ? data.results : [],
    readyCount: typeof data.readyCount === 'number' ? data.readyCount : 0,
    totalCount: data.totalCount || ALL_TEXT_MODEL_COUNT,
  };
  saveHealthSnapshot(snapshot);
  return {
    ...snapshot,
    throttled: data.throttled,
    retryAfterSeconds: data.retryAfterSeconds,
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
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider, apiKey: trimmed }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    provider?: ByokProviderId;
    verifiedAt?: string;
    results?: ModelHealthResult[];
    readyCount?: number;
    totalCount?: number;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `Key test failed (HTTP ${res.status})`);
  }
  return {
    provider,
    verifiedAt: data.verifiedAt || new Date().toISOString(),
    results: Array.isArray(data.results) ? data.results : [],
    readyCount: typeof data.readyCount === 'number' ? data.readyCount : 0,
    totalCount: typeof data.totalCount === 'number' ? data.totalCount : 0,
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
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(endpoint, {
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
      signal: controller.signal,
    });

    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || `AI proxy returned HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      text?: string;
      reply?: string;
      providerUsed?: string;
      modelUsed?: string;
      cached?: boolean;
      triedCount?: number;
    };

    const text = (data.text || data.reply || '').trim();
    if (!text) {
      throw new Error('Empty response from AI proxy');
    }

    const providerUsed = data.providerUsed || 'gemini';
    const modelUsed = data.modelUsed || 'gemini-helium';
    const cached = Boolean(data.cached);
    const triedCount = typeof data.triedCount === 'number' ? data.triedCount : 1;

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
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    recordAIDiagnostic({
      tier: '2-Level Router',
      model: options.modelPreference || 'auto',
      endpoint,
      status: 500,
      ok: false,
      message: errorMsg,
      durationMs: Date.now() - startTime,
    });
    throw new Error(`All free-tier AI models failed. Last error: ${errorMsg}`);
  } finally {
    clearTimeout(timeoutId);
  }
}
