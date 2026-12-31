/**
 * KitchenAI Cloudflare Worker AI Proxy
 * 2-level No-Credit-Card Free-Tier Failover (1 API key per provider, rotating across free models per key)
 * + Live API Key & Model Health Checker.
 *
 * Providers: Gemini, Groq, SambaNova Cloud, Cohere, Mistral Free Mode.
 * Shared production keys live ONLY in Worker Secrets (never in frontend VITE_* vars).
 */

export interface KvBinding {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface Env {
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  SAMBANOVA_API_KEY?: string;
  COHERE_API_KEY?: string;
  MISTRAL_API_KEY?: string;
  AI_CACHE_KV?: KvBinding;
  ADMIN_VERIFY_TOKEN?: string;
  ALLOWED_ORIGINS?: string;
}

type ProviderId = 'gemini' | 'groq' | 'sambanova' | 'cohere' | 'mistral';
type EffortLevel = 'fast' | 'balanced' | 'deep';
type HealthStatus =
  | 'OK'
  | 'INVALID_KEY'
  | 'RATE_LIMITED'
  | 'MODEL_UNAVAILABLE'
  | 'TIMEOUT'
  | 'ERROR'
  | 'NOT_CONFIGURED';

interface ModelHealthResult {
  provider: ProviderId;
  model: string;
  status: HealthStatus;
  httpStatus?: number;
  latencyMs?: number;
  retryAfterSeconds?: number;
  message?: string;
}

interface VerifiedState {
  verifiedAt: string;
  results: ModelHealthResult[];
  unavailableModels: Record<string, boolean>;
  invalidProviders: Record<string, boolean>;
}

const GEMINI_MODELS = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
] as const;
const GROQ_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'] as const;
const SAMBANOVA_MODELS = ['Meta-Llama-3.3-70B-Instruct', 'Meta-Llama-3.1-8B-Instruct'] as const;
const COHERE_MODELS = ['command-a-03-2025', 'command-r-plus'] as const;
const MISTRAL_MODELS = ['mistral-small-latest', 'open-mistral-nemo'] as const;

const TOTAL_MODELS =
  GEMINI_MODELS.length +
  GROQ_MODELS.length +
  SAMBANOVA_MODELS.length +
  COHERE_MODELS.length +
  MISTRAL_MODELS.length;

const COOLDOWN_DEFAULT_MS = 60_000;
const PROMPT_CACHE_TTL_SECONDS = 600;
const VERIFY_THROTTLE_MS = 60_000;
const VERIFY_TIMEOUT_MS = 8_000;
const CHAT_TIMEOUT_MS = 20_000;
const IP_RATE_LIMIT_MAX = 10;
const IP_RATE_LIMIT_WINDOW_MS = 60_000;
const KV_VERIFIED_STATE_KEY = 'kitchenai:verified_state:v2';

const modelCooldowns = new Map<string, number>();
const ipRateBuckets = new Map<string, number[]>();
const memoryPromptCache = new Map<string, { value: ChatSuccessResponse; expiresAt: number }>();
let lastVerifyRunAt = 0;
let cachedVerifiedState: VerifiedState | null = null;

interface ChatSuccessResponse {
  text: string;
  providerUsed: ProviderId;
  modelUsed: string;
  cached: boolean;
  triedCount: number;
}

function getConfiguredFlags(env: Env) {
  return {
    GEMINI_API_KEY: Boolean(env.GEMINI_API_KEY?.trim()),
    GROQ_API_KEY: Boolean(env.GROQ_API_KEY?.trim()),
    SAMBANOVA_API_KEY: Boolean(env.SAMBANOVA_API_KEY?.trim()),
    COHERE_API_KEY: Boolean(env.COHERE_API_KEY?.trim()),
    MISTRAL_API_KEY: Boolean(env.MISTRAL_API_KEY?.trim()),
  };
}

function getOpenAICompatibleUrl(provider: Exclude<ProviderId, 'gemini'>): string {
  switch (provider) {
    case 'groq':
      return 'https://api.groq.com/openai/v1/chat/completions';
    case 'sambanova':
      return 'https://api.sambanova.ai/v1/chat/completions';
    case 'cohere':
      return 'https://api.cohere.ai/compatibility/v1/chat/completions';
    case 'mistral':
      return 'https://api.mistral.ai/v1/chat/completions';
  }
}

function getModelsForProvider(provider: ProviderId): readonly string[] {
  switch (provider) {
    case 'gemini':
      return GEMINI_MODELS;
    case 'groq':
      return GROQ_MODELS;
    case 'sambanova':
      return SAMBANOVA_MODELS;
    case 'cohere':
      return COHERE_MODELS;
    case 'mistral':
      return MISTRAL_MODELS;
  }
}

function getCorsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin') || '';
  const allowedList = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  let allowOrigin = '';
  if (origin) {
    if (allowedList.length > 0 && allowedList.includes(origin)) {
      allowOrigin = origin;
    } else if (allowedList.length === 0) {
      try {
        const parsed = new URL(origin);
        if (
          parsed.hostname === 'localhost' ||
          parsed.hostname === '127.0.0.1' ||
          parsed.hostname.endsWith('.run.app') ||
          parsed.hostname.endsWith('.pages.dev') ||
          parsed.hostname.endsWith('.workers.dev')
        ) {
          allowOrigin = origin;
        }
      } catch {
        // ignore invalid origin
      }
    }
  }

  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, x-admin-token, x-byok-gemini, x-byok-groq, x-byok-sambanova, x-byok-cohere, x-byok-mistral',
    Vary: 'Origin',
  };
  if (allowOrigin) {
    headers['Access-Control-Allow-Origin'] = allowOrigin;
  }
  return headers;
}

function jsonResponse(body: unknown, status: number, request: Request, env: Env): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...getCorsHeaders(request, env),
    },
  });
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function parseRetryAfterSeconds(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  const asNum = Number(trimmed);
  if (Number.isFinite(asNum) && asNum > 0) return Math.min(Math.ceil(asNum), 3600);
  const asDate = Date.parse(trimmed);
  if (!Number.isNaN(asDate)) {
    const diffSec = Math.ceil((asDate - Date.now()) / 1000);
    return diffSec > 0 ? Math.min(diffSec, 3600) : undefined;
  }
  return undefined;
}

function setModelCooldown(provider: ProviderId, model: string, retryAfterSec?: number): void {
  const ms = retryAfterSec && retryAfterSec > 0 ? retryAfterSec * 1000 : COOLDOWN_DEFAULT_MS;
  modelCooldowns.set(`${provider}:${model}`, Date.now() + ms);
}

function isModelOnCooldown(provider: ProviderId, model: string): boolean {
  const key = `${provider}:${model}`;
  const expiresAt = modelCooldowns.get(key);
  if (!expiresAt) return false;
  if (Date.now() >= expiresAt) {
    modelCooldowns.delete(key);
    return false;
  }
  return true;
}

function checkIpRateLimit(request: Request): { allowed: boolean; retryAfterSec: number } {
  const ip =
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown';
  const now = Date.now();
  const history = (ipRateBuckets.get(ip) || []).filter((t) => now - t < IP_RATE_LIMIT_WINDOW_MS);
  if (history.length >= IP_RATE_LIMIT_MAX) {
    const oldest = history[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((IP_RATE_LIMIT_WINDOW_MS - (now - oldest)) / 1000));
    return { allowed: false, retryAfterSec };
  }
  history.push(now);
  ipRateBuckets.set(ip, history);
  return { allowed: true, retryAfterSec: 0 };
}

function resolveProviderOrder(languageCode: string, effort: EffortLevel): ProviderId[] {
  const lang = (languageCode || 'en').toLowerCase().trim();
  const multilingualOrDeep =
    effort === 'deep' ||
    lang.startsWith('ta') ||
    lang.startsWith('si') ||
    (lang !== 'en' && !lang.startsWith('en-'));

  if (multilingualOrDeep) {
    return ['gemini', 'cohere', 'groq', 'sambanova', 'mistral'];
  }
  return ['gemini', 'groq', 'mistral', 'sambanova', 'cohere'];
}

async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function readPromptCache(cacheKey: string, env: Env): Promise<ChatSuccessResponse | null> {
  const mem = memoryPromptCache.get(cacheKey);
  if (mem && mem.expiresAt > Date.now()) return { ...mem.value, cached: true };
  if (mem) memoryPromptCache.delete(cacheKey);

  if (env.AI_CACHE_KV) {
    try {
      const raw = await env.AI_CACHE_KV.get(`prompt:${cacheKey}`);
      if (raw) {
        const parsed = JSON.parse(raw) as ChatSuccessResponse;
        if (parsed?.text) {
          memoryPromptCache.set(cacheKey, {
            value: parsed,
            expiresAt: Date.now() + PROMPT_CACHE_TTL_SECONDS * 1000,
          });
          return { ...parsed, cached: true };
        }
      }
    } catch {
      // ignore
    }
  }
  return null;
}

async function writePromptCache(cacheKey: string, value: ChatSuccessResponse, env: Env): Promise<void> {
  const toStore: ChatSuccessResponse = { ...value, cached: false };
  if (memoryPromptCache.size >= 100) {
    const firstKey = memoryPromptCache.keys().next().value;
    if (firstKey) memoryPromptCache.delete(firstKey);
  }
  memoryPromptCache.set(cacheKey, {
    value: toStore,
    expiresAt: Date.now() + PROMPT_CACHE_TTL_SECONDS * 1000,
  });

  if (env.AI_CACHE_KV) {
    try {
      await env.AI_CACHE_KV.put(`prompt:${cacheKey}`, JSON.stringify(toStore), {
        expirationTtl: PROMPT_CACHE_TTL_SECONDS,
      });
    } catch {
      // ignore
    }
  }
}

async function loadVerifiedState(env: Env): Promise<VerifiedState | null> {
  if (cachedVerifiedState) return cachedVerifiedState;
  if (env.AI_CACHE_KV) {
    try {
      const raw = await env.AI_CACHE_KV.get(KV_VERIFIED_STATE_KEY);
      if (raw) {
        cachedVerifiedState = JSON.parse(raw) as VerifiedState;
        return cachedVerifiedState;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

async function saveVerifiedState(state: VerifiedState, env: Env): Promise<void> {
  cachedVerifiedState = state;
  if (env.AI_CACHE_KV) {
    try {
      await env.AI_CACHE_KV.put(KV_VERIFIED_STATE_KEY, JSON.stringify(state), {
        expirationTtl: 86_400,
      });
    } catch {
      // ignore
    }
  }
}

function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}

interface ProviderCallResult {
  ok: boolean;
  text?: string;
  httpStatus?: number;
  retryAfterSeconds?: number;
  status: HealthStatus;
  errorMessage?: string;
  latencyMs: number;
}

async function callOpenAICompatibleModel(params: {
  url: string;
  apiKey: string;
  model: string;
  systemInstruction: string;
  userPrompt: string;
  maxTokens?: number;
  timeoutMs: number;
}): Promise<ProviderCallResult> {
  const started = Date.now();
  const messages: Array<{ role: string; content: string }> = [];
  if (params.systemInstruction) messages.push({ role: 'system', content: params.systemInstruction });
  messages.push({ role: 'user', content: params.userPrompt });

  const body: Record<string, unknown> = {
    model: params.model,
    messages,
  };
  if (typeof params.maxTokens === 'number') body.max_tokens = params.maxTokens;

  try {
    const res = await fetchWithTimeout(
      params.url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.apiKey}`,
        },
        body: JSON.stringify(body),
      },
      params.timeoutMs
    );
    const latencyMs = Date.now() - started;

    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: 'INVALID_KEY', httpStatus: res.status, errorMessage: `HTTP ${res.status} invalid key`, latencyMs };
    }
    if (res.status === 429) {
      const retryAfterSeconds = parseRetryAfterSeconds(res.headers.get('retry-after')) ?? 60;
      return { ok: false, status: 'RATE_LIMITED', httpStatus: 429, retryAfterSeconds, errorMessage: `Rate limited (${retryAfterSeconds}s)`, latencyMs };
    }
    if (res.status === 404) {
      return { ok: false, status: 'MODEL_UNAVAILABLE', httpStatus: 404, errorMessage: 'Model not found (HTTP 404)', latencyMs };
    }
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const errJson = (await res.json()) as { error?: { message?: string } | string };
        const detail = typeof errJson?.error === 'string' ? errJson.error : errJson?.error?.message || '';
        if (detail) msg = `HTTP ${res.status}: ${detail.slice(0, 100)}`;
      } catch {
        // ignore
      }
      return {
        ok: false,
        status: res.status >= 400 && res.status < 500 && /deprecat|not.?found|does not exist/i.test(msg)
          ? 'MODEL_UNAVAILABLE'
          : 'ERROR',
        httpStatus: res.status,
        errorMessage: msg,
        latencyMs,
      };
    }

    const payload = (await res.json()) as {
      choices?: Array<{ message?: { content?: string }; text?: string }>;
    };
    const raw = payload.choices?.[0]?.message?.content || payload.choices?.[0]?.text || '';
    const text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    if (!text) return { ok: false, status: 'ERROR', httpStatus: 200, errorMessage: 'Empty model output', latencyMs };
    return { ok: true, text, status: 'OK', httpStatus: 200, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: isAbort ? 'TIMEOUT' : 'ERROR',
      errorMessage: isAbort ? `Timeout after ${Math.round(params.timeoutMs / 1000)}s` : 'Network error',
      latencyMs,
    };
  }
}

async function callGeminiModel(params: {
  apiKey: string;
  model: string;
  systemInstruction: string;
  userPrompt: string;
  maxOutputTokens?: number;
  isPing?: boolean;
  timeoutMs: number;
}): Promise<ProviderCallResult> {
  const started = Date.now();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent`;
  const body: Record<string, unknown> = {
    contents: [{ role: 'user', parts: [{ text: params.userPrompt }] }],
  };
  if (params.systemInstruction) {
    body.systemInstruction = { parts: [{ text: params.systemInstruction }] };
  }
  const generationConfig: Record<string, unknown> = {};
  if (typeof params.maxOutputTokens === 'number') generationConfig.maxOutputTokens = params.maxOutputTokens;
  if (params.isPing && (params.model === 'gemini-helium' || params.model === 'gemini-3.5-flash-lite')) {
    generationConfig.thinkingConfig = { thinkingLevel: 'MINIMAL' };
  }
  if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig;

  try {
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': params.apiKey,
        },
        body: JSON.stringify(body),
      },
      params.timeoutMs
    );
    const latencyMs = Date.now() - started;

    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: 'INVALID_KEY', httpStatus: res.status, errorMessage: `HTTP ${res.status} invalid key`, latencyMs };
    }
    if (res.status === 429) {
      const retryAfterSeconds = parseRetryAfterSeconds(res.headers.get('retry-after')) ?? 60;
      return { ok: false, status: 'RATE_LIMITED', httpStatus: 429, retryAfterSeconds, errorMessage: `Rate limited (${retryAfterSeconds}s)`, latencyMs };
    }
    if (res.status === 404) {
      return { ok: false, status: 'MODEL_UNAVAILABLE', httpStatus: 404, errorMessage: 'Model not found (HTTP 404)', latencyMs };
    }
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const errJson = (await res.json()) as { error?: { message?: string } };
        const detail = errJson?.error?.message || '';
        if (detail) msg = `HTTP ${res.status}: ${detail.slice(0, 100)}`;
        if (res.status === 400 && /api.?key.?invalid/i.test(detail)) {
          return { ok: false, status: 'INVALID_KEY', httpStatus: 400, errorMessage: 'Invalid Gemini API key', latencyMs };
        }
      } catch {
        // ignore
      }
      return { ok: false, status: 'ERROR', httpStatus: res.status, errorMessage: msg, latencyMs };
    }

    const payload = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = (payload.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
    if (!text) return { ok: false, status: 'ERROR', httpStatus: 200, errorMessage: 'Empty model output', latencyMs };
    return { ok: true, text, status: 'OK', httpStatus: 200, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: isAbort ? 'TIMEOUT' : 'ERROR',
      errorMessage: isAbort ? `Timeout after ${Math.round(params.timeoutMs / 1000)}s` : 'Network error',
      latencyMs,
    };
  }
}

async function resolveSambaNovaModels(apiKey: string): Promise<string[]> {
  try {
    const res = await fetchWithTimeout(
      'https://api.sambanova.ai/v1/models',
      { method: 'GET', headers: { Authorization: `Bearer ${apiKey}` } },
      5000
    );
    if (!res.ok) return [...SAMBANOVA_MODELS];
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    const ids = (data.data ?? [])
      .map((m) => String(m.id || '').trim())
      .filter((id) => id.length > 0 && !/embed|whisper|audio|guard|vision/i.test(id))
      .slice(0, 5);
    return ids.length > 0 ? ids : [...SAMBANOVA_MODELS];
  } catch {
    return [...SAMBANOVA_MODELS];
  }
}

async function verifySingleProvider(
  provider: ProviderId,
  apiKey: string | undefined
): Promise<ModelHealthResult[]> {
  const results: ModelHealthResult[] = [];
  if (!apiKey) {
    for (const model of getModelsForProvider(provider)) {
      results.push({ provider, model, status: 'NOT_CONFIGURED', message: 'Key not configured' });
    }
    return results;
  }

  const models = provider === 'sambanova' ? await resolveSambaNovaModels(apiKey) : [...getModelsForProvider(provider)];
  let keyInvalid = false;

  for (const model of models) {
    if (keyInvalid) {
      results.push({ provider, model, status: 'INVALID_KEY', message: 'Skipped (provider key invalid)' });
      continue;
    }

    const res =
      provider === 'gemini'
        ? await callGeminiModel({
            apiKey,
            model,
            systemInstruction: '',
            userPrompt: 'Reply with OK',
            maxOutputTokens: model === 'gemini-helium' || model === 'gemini-3.5-flash-lite' ? 5 : 16,
            isPing: true,
            timeoutMs: VERIFY_TIMEOUT_MS,
          })
        : await callOpenAICompatibleModel({
            url: getOpenAICompatibleUrl(provider),
            apiKey,
            model,
            systemInstruction: '',
            userPrompt: 'Reply with OK',
            maxTokens: 5,
            timeoutMs: VERIFY_TIMEOUT_MS,
          });

    if (res.status === 'INVALID_KEY') keyInvalid = true;
    else if (res.status === 'RATE_LIMITED') setModelCooldown(provider, model, res.retryAfterSeconds);

    results.push({
      provider,
      model,
      status: res.status,
      httpStatus: res.httpStatus,
      latencyMs: res.latencyMs,
      retryAfterSeconds: res.retryAfterSeconds,
      message: res.ok ? 'Working' : res.errorMessage,
    });
  }
  return results;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: getCorsHeaders(request, env) });
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'GET' && pathname === '/health') {
      const state = await loadVerifiedState(env);
      const readyCount = state ? state.results.filter((r) => r.status === 'OK').length : 0;
      return jsonResponse(
        {
          ok: true,
          configured: getConfiguredFlags(env),
          verifiedAt: state?.verifiedAt ?? null,
          results: state?.results ?? [],
          readyCount,
          totalCount: state?.results.length || TOTAL_MODELS,
        },
        200,
        request,
        env
      );
    }

    if (request.method === 'POST' && pathname === '/health/verify') {
      const adminToken = env.ADMIN_VERIFY_TOKEN?.trim();
      if (adminToken) {
        const provided = request.headers.get('x-admin-token') || '';
        if (!provided || !constantTimeEquals(provided, adminToken)) {
          return jsonResponse({ error: 'Unauthorized verification token.' }, 401, request, env);
        }
      }

      const now = Date.now();
      if (lastVerifyRunAt > 0 && now - lastVerifyRunAt < VERIFY_THROTTLE_MS && cachedVerifiedState) {
        const waitSec = Math.ceil((VERIFY_THROTTLE_MS - (now - lastVerifyRunAt)) / 1000);
        return jsonResponse(
          {
            throttled: true,
            retryAfterSeconds: waitSec,
            configured: getConfiguredFlags(env),
            verifiedAt: cachedVerifiedState.verifiedAt,
            results: cachedVerifiedState.results,
            readyCount: cachedVerifiedState.results.filter((r) => r.status === 'OK').length,
            totalCount: cachedVerifiedState.results.length,
          },
          200,
          request,
          env
        );
      }

      lastVerifyRunAt = now;
      const [geminiRes, groqRes, sambaRes, cohereRes, mistralRes] = await Promise.all([
        verifySingleProvider('gemini', env.GEMINI_API_KEY?.trim()),
        verifySingleProvider('groq', env.GROQ_API_KEY?.trim()),
        verifySingleProvider('sambanova', env.SAMBANOVA_API_KEY?.trim()),
        verifySingleProvider('cohere', env.COHERE_API_KEY?.trim()),
        verifySingleProvider('mistral', env.MISTRAL_API_KEY?.trim()),
      ]);

      const allResults = [...geminiRes, ...groqRes, ...sambaRes, ...cohereRes, ...mistralRes];
      const unavailableModels: Record<string, boolean> = {};
      const invalidProviders: Record<string, boolean> = {};
      for (const r of allResults) {
        if (r.status === 'MODEL_UNAVAILABLE') unavailableModels[`${r.provider}:${r.model}`] = true;
        if (r.status === 'INVALID_KEY') invalidProviders[r.provider] = true;
      }

      const state: VerifiedState = {
        verifiedAt: new Date().toISOString(),
        results: allResults,
        unavailableModels,
        invalidProviders,
      };
      await saveVerifiedState(state, env);

      return jsonResponse(
        {
          configured: getConfiguredFlags(env),
          verifiedAt: state.verifiedAt,
          results: state.results,
          readyCount: allResults.filter((r) => r.status === 'OK').length,
          totalCount: allResults.length,
        },
        200,
        request,
        env
      );
    }

    if (request.method === 'POST' && pathname === '/health/verify-byok') {
      const rate = checkIpRateLimit(request);
      if (!rate.allowed) {
        return jsonResponse({ error: 'Rate limit exceeded.', retryAfterSeconds: rate.retryAfterSec }, 429, request, env);
      }
      let body: { provider?: string; apiKey?: string } = {};
      try {
        body = (await request.json()) as { provider?: string; apiKey?: string };
      } catch {
        return jsonResponse({ error: 'Invalid JSON body.' }, 400, request, env);
      }
      const provider = body.provider as ProviderId;
      const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      if (!['gemini', 'groq', 'sambanova', 'cohere', 'mistral'].includes(provider)) {
        return jsonResponse({ error: 'Unsupported provider.' }, 400, request, env);
      }
      if (!apiKey || apiKey.length < 8) {
        return jsonResponse({ error: 'API key is required.' }, 400, request, env);
      }
      const results = await verifySingleProvider(provider, apiKey);
      return jsonResponse(
        {
          provider,
          verifiedAt: new Date().toISOString(),
          results,
          readyCount: results.filter((r) => r.status === 'OK').length,
          totalCount: results.length,
        },
        200,
        request,
        env
      );
    }

    if (request.method === 'POST' && pathname === '/chat') {
      const rate = checkIpRateLimit(request);
      if (!rate.allowed) {
        return jsonResponse({ error: 'Rate limit exceeded (10 AI calls/minute).', retryAfterSeconds: rate.retryAfterSec }, 429, request, env);
      }

      let body: {
        prompt?: string;
        messages?: Array<{ role?: string; text?: string; content?: string }>;
        systemInstruction?: string;
        languageCode?: string;
        aiEffort?: EffortLevel;
      } = {};
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return jsonResponse({ error: 'Invalid JSON body.' }, 400, request, env);
      }

      const languageCode = String(body.languageCode || 'en').slice(0, 16);
      const effort: EffortLevel = body.aiEffort === 'deep' || body.aiEffort === 'balanced' ? body.aiEffort : 'fast';
      const systemInstruction = String(body.systemInstruction || '').slice(0, 1500);
      const userPrompt = (
        body.prompt ||
        (Array.isArray(body.messages)
          ? body.messages.slice(-10).map((m) => `${m.role === 'user' ? 'Cook' : 'Chef'}: ${m.text || m.content || ''}`).join('\n')
          : '')
      )
        .trim()
        .slice(0, 3500);

      if (!userPrompt) {
        return jsonResponse({ error: 'Missing prompt or messages.' }, 400, request, env);
      }

      const normalized = `${languageCode.toLowerCase()}|${effort}|${userPrompt.toLowerCase().replace(/\s+/g, ' ').trim()}`;
      const cacheKey = await sha256Hex(normalized);
      const keys: Record<ProviderId, string> = {
        gemini: request.headers.get('x-byok-gemini')?.trim() || env.GEMINI_API_KEY?.trim() || '',
        groq: request.headers.get('x-byok-groq')?.trim() || env.GROQ_API_KEY?.trim() || '',
        sambanova: request.headers.get('x-byok-sambanova')?.trim() || env.SAMBANOVA_API_KEY?.trim() || '',
        cohere: request.headers.get('x-byok-cohere')?.trim() || env.COHERE_API_KEY?.trim() || '',
        mistral: request.headers.get('x-byok-mistral')?.trim() || env.MISTRAL_API_KEY?.trim() || '',
      };
      const hasByokHeader = (['gemini', 'groq', 'sambanova', 'cohere', 'mistral'] as const).some((p) =>
        Boolean(request.headers.get(`x-byok-${p}`)?.trim())
      );

      if (!hasByokHeader) {
        const cachedHit = await readPromptCache(cacheKey, env);
        if (cachedHit) return jsonResponse(cachedHit, 200, request, env);
      }

      const verifiedState = await loadVerifiedState(env);
      const providerOrder = resolveProviderOrder(languageCode, effort);
      const maxTokens = effort === 'deep' ? 1600 : effort === 'balanced' ? 1000 : 600;
      let triedCount = 0;
      let lastError = 'No AI providers configured.';

      for (const provider of providerOrder) {
        const usingByok = Boolean(request.headers.get(`x-byok-${provider}`)?.trim());
        if (!usingByok && verifiedState?.invalidProviders?.[provider]) continue;
        const apiKey = keys[provider];
        if (!apiKey) continue;

        const models = provider === 'sambanova' ? await resolveSambaNovaModels(apiKey) : [...getModelsForProvider(provider)];
        for (const model of models) {
          if (!usingByok && verifiedState?.unavailableModels?.[`${provider}:${model}`]) continue;
          if (isModelOnCooldown(provider, model)) continue;

          triedCount++;
          const res =
            provider === 'gemini'
              ? await callGeminiModel({
                  apiKey,
                  model,
                  systemInstruction,
                  userPrompt,
                  timeoutMs: CHAT_TIMEOUT_MS,
                })
              : await callOpenAICompatibleModel({
                  url: getOpenAICompatibleUrl(provider),
                  apiKey,
                  model,
                  systemInstruction,
                  userPrompt,
                  maxTokens,
                  timeoutMs: CHAT_TIMEOUT_MS,
                });

          if (res.ok && res.text) {
            const payload: ChatSuccessResponse = {
              text: res.text,
              providerUsed: provider,
              modelUsed: model,
              cached: false,
              triedCount,
            };
            if (!hasByokHeader) await writePromptCache(cacheKey, payload, env);
            return jsonResponse(payload, 200, request, env);
          }

          lastError = `${provider}:${model} (${res.errorMessage || res.status})`;
          if (res.status === 'INVALID_KEY') break;
          if (res.status === 'RATE_LIMITED' || (res.httpStatus && res.httpStatus >= 500) || res.status === 'TIMEOUT') {
            setModelCooldown(provider, model, res.retryAfterSeconds);
          }
        }
      }

      return jsonResponse({ error: lastError, triedCount }, triedCount === 0 ? 503 : 502, request, env);
    }

    return jsonResponse({ error: 'Not found' }, 404, request, env);
  },
};
