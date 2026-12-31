/**
 * KitchenAI Cloudflare Worker AI Proxy
 * 2-level Free-Tier Failover (1 API key per provider, rotating across ALL free models inside each key)
 * + Live API Key & Model Health Checker.
 *
 * Security invariants:
 * - Shared production keys live ONLY in Worker Secrets (never in frontend VITE_* vars).
 * - Strictly 1 API key per provider (no multi-account/multi-key rotation).
 * - Optional user BYOK keys sent via headers are used strictly for that single request and never logged/stored.
 * - Never prints, returns, or logs API key values.
 * - No OpenRouter integration.
 */

export interface AiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface KvBinding {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface Env {
  CEREBRAS_API_KEY?: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  AI?: AiBinding;
  AI_CACHE_KV?: KvBinding;
  ADMIN_VERIFY_TOKEN?: string;
  ALLOWED_ORIGINS?: string;
}

type ProviderId = 'cerebras' | 'gemini' | 'groq' | 'workers-ai';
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
  unavailableModels: Record<string, boolean>; // key: provider:model
  invalidProviders: Record<string, boolean>; // key: provider
}

const CEREBRAS_MODELS = ['qwen-3.8-27b', 'inkling-2-small', 'gpt-oss-120b'] as const;
const GEMINI_MODELS = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
] as const;
const GROQ_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'] as const;
const WORKERS_AI_MODELS = ['@cf/meta/llama-3.1-8b-instruct', '@cf/meta/m2m100-1.2b'] as const;

const TOTAL_MODELS =
  CEREBRAS_MODELS.length + GEMINI_MODELS.length + GROQ_MODELS.length + WORKERS_AI_MODELS.length;

const COOLDOWN_DEFAULT_MS = 60_000;
const PROMPT_CACHE_TTL_SECONDS = 600; // 10 minutes
const VERIFY_THROTTLE_MS = 60_000; // 1 run per minute
const VERIFY_TIMEOUT_MS = 8_000;
const CHAT_TIMEOUT_MS = 20_000;
const IP_RATE_LIMIT_MAX = 10;
const IP_RATE_LIMIT_WINDOW_MS = 60_000;
const KV_VERIFIED_STATE_KEY = 'kitchenai:verified_state:v1';

// In-memory isolate state (backed by optional KV when bound)
const modelCooldowns = new Map<string, number>(); // provider:model -> expiresAtMs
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
      'Content-Type, x-admin-token, x-byok-gemini, x-byok-cerebras, x-byok-groq',
    Vary: 'Origin',
  };
  if (allowOrigin) {
    headers['Access-Control-Allow-Origin'] = allowOrigin;
  }
  return headers;
}

function jsonResponse(
  body: unknown,
  status: number,
  request: Request,
  env: Env
): Response {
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
  const ms = (retryAfterSec && retryAfterSec > 0 ? retryAfterSec * 1000 : COOLDOWN_DEFAULT_MS);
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

function resolveCerebrasTokens(effort: EffortLevel): number {
  if (effort === 'deep') return 2048;
  if (effort === 'balanced') return 1200;
  return 600;
}

function resolveProviderOrder(languageCode: string, effort: EffortLevel): ProviderId[] {
  const lang = (languageCode || 'en').toLowerCase().trim();
  const multilingualOrDeep =
    effort === 'deep' ||
    lang.startsWith('ta') ||
    lang.startsWith('si') ||
    (lang !== 'en' && !lang.startsWith('en-'));

  if (multilingualOrDeep) {
    return ['gemini', 'cerebras', 'groq', 'workers-ai'];
  }
  return ['cerebras', 'gemini', 'groq', 'workers-ai'];
}

async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function readPromptCache(cacheKey: string, env: Env): Promise<ChatSuccessResponse | null> {
  // 1) Memory cache
  const mem = memoryPromptCache.get(cacheKey);
  if (mem && mem.expiresAt > Date.now()) {
    return { ...mem.value, cached: true };
  }
  if (mem) memoryPromptCache.delete(cacheKey);

  // 2) KV cache (optional)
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
      // ignore cache read failure
    }
  }

  // 3) Cloudflare Cache API (if available in Workers runtime)
  try {
    const cfCaches = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
    if (cfCaches) {
      const fakeReq = new Request(`https://kitchenai-cache.internal/prompt/${cacheKey}`);
      const match = await cfCaches.match(fakeReq);
      if (match) {
        const parsed = (await match.json()) as ChatSuccessResponse;
        if (parsed?.text) {
          return { ...parsed, cached: true };
        }
      }
    }
  } catch {
    // ignore Cache API error
  }

  return null;
}

async function writePromptCache(
  cacheKey: string,
  value: ChatSuccessResponse,
  env: Env
): Promise<void> {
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
      // ignore KV write failure
    }
  }

  try {
    const cfCaches = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
    if (cfCaches) {
      const fakeReq = new Request(`https://kitchenai-cache.internal/prompt/${cacheKey}`);
      const resp = new Response(JSON.stringify(toStore), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': `public, max-age=${PROMPT_CACHE_TTL_SECONDS}`,
        },
      });
      await cfCaches.put(fakeReq, resp);
    }
  } catch {
    // ignore Cache API error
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

function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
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
  maxCompletionTokens?: number;
  maxTokens?: number;
  timeoutMs: number;
}): Promise<ProviderCallResult> {
  const started = Date.now();
  const messages: Array<{ role: string; content: string }> = [];
  if (params.systemInstruction) {
    messages.push({ role: 'system', content: params.systemInstruction });
  }
  messages.push({ role: 'user', content: params.userPrompt });

  const body: Record<string, unknown> = {
    model: params.model,
    messages,
  };
  if (typeof params.maxCompletionTokens === 'number') {
    body.max_completion_tokens = params.maxCompletionTokens;
  } else if (typeof params.maxTokens === 'number') {
    body.max_tokens = params.maxTokens;
  }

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
      return {
        ok: false,
        status: 'INVALID_KEY',
        httpStatus: res.status,
        errorMessage: `HTTP ${res.status} invalid or unauthorized key`,
        latencyMs,
      };
    }
    if (res.status === 429) {
      const retryAfterSeconds = parseRetryAfterSeconds(res.headers.get('retry-after')) ?? 60;
      return {
        ok: false,
        status: 'RATE_LIMITED',
        httpStatus: 429,
        retryAfterSeconds,
        errorMessage: `Rate limited (retry in ${retryAfterSeconds}s)`,
        latencyMs,
      };
    }
    if (res.status === 404) {
      return {
        ok: false,
        status: 'MODEL_UNAVAILABLE',
        httpStatus: 404,
        errorMessage: `Model not found (HTTP 404)`,
        latencyMs,
      };
    }
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const errJson = (await res.json()) as { error?: { message?: string } | string };
        const detail =
          typeof errJson?.error === 'string'
            ? errJson.error
            : errJson?.error?.message || '';
        if (detail) msg = `HTTP ${res.status}: ${detail.slice(0, 100)}`;
      } catch {
        // keep generic HTTP status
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
    const raw =
      payload.choices?.[0]?.message?.content ||
      payload.choices?.[0]?.text ||
      '';
    const text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    if (!text) {
      return {
        ok: false,
        status: 'ERROR',
        httpStatus: 200,
        errorMessage: 'Empty model output',
        latencyMs,
      };
    }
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
  // Text-only free-tier REST endpoint — never attach googleSearch / googleMaps grounding tools or top_k
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent`;

  const body: Record<string, unknown> = {
    contents: [{ role: 'user', parts: [{ text: params.userPrompt }] }],
  };
  if (params.systemInstruction) {
    body.systemInstruction = { parts: [{ text: params.systemInstruction }] };
  }

  const generationConfig: Record<string, unknown> = {};
  if (typeof params.maxOutputTokens === 'number') {
    generationConfig.maxOutputTokens = params.maxOutputTokens;
  }
  // gemini-helium & gemini-3.5-flash-lite support minimal thinking; never send top_k or deprecated sampling params on helium/4-hydrogen/3.8/3.6
  if (params.isPing && (params.model === 'gemini-helium' || params.model === 'gemini-3.5-flash-lite')) {
    generationConfig.thinkingConfig = { thinkingLevel: 'MINIMAL' };
  }
  if (Object.keys(generationConfig).length > 0) {
    body.generationConfig = generationConfig;
  }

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
      return {
        ok: false,
        status: 'INVALID_KEY',
        httpStatus: res.status,
        errorMessage: `HTTP ${res.status} invalid or forbidden Gemini key`,
        latencyMs,
      };
    }
    if (res.status === 429) {
      const retryAfterSeconds = parseRetryAfterSeconds(res.headers.get('retry-after')) ?? 60;
      return {
        ok: false,
        status: 'RATE_LIMITED',
        httpStatus: 429,
        retryAfterSeconds,
        errorMessage: `Rate limited (retry in ${retryAfterSeconds}s)`,
        latencyMs,
      };
    }
    if (res.status === 404) {
      return {
        ok: false,
        status: 'MODEL_UNAVAILABLE',
        httpStatus: 404,
        errorMessage: 'Model not found (HTTP 404)',
        latencyMs,
      };
    }
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const errJson = (await res.json()) as { error?: { message?: string; status?: string } };
        const detail = errJson?.error?.message || '';
        if (detail) msg = `HTTP ${res.status}: ${detail.slice(0, 100)}`;
        if (res.status === 400 && /api.?key.?invalid/i.test(detail)) {
          return {
            ok: false,
            status: 'INVALID_KEY',
            httpStatus: 400,
            errorMessage: 'Invalid Gemini API key',
            latencyMs,
          };
        }
      } catch {
        // keep generic message
      }
      return {
        ok: false,
        status: 'ERROR',
        httpStatus: res.status,
        errorMessage: msg,
        latencyMs,
      };
    }

    const payload = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const parts = payload.candidates?.[0]?.content?.parts || [];
    const text = parts
      .map((p) => p.text || '')
      .join('')
      .trim();
    if (!text) {
      return {
        ok: false,
        status: 'ERROR',
        httpStatus: 200,
        errorMessage: 'Empty model output',
        latencyMs,
      };
    }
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

async function callWorkersAI(
  ai: AiBinding,
  model: string,
  prompt: string,
  systemInstruction: string,
  languageCode: string
): Promise<ProviderCallResult> {
  const started = Date.now();
  try {
    if (model === '@cf/meta/m2m100-1.2b') {
      const targetLang = (languageCode || 'en').split('-')[0].slice(0, 5);
      const out = (await ai.run(model, {
        text: prompt.slice(0, 800),
        source_lang: 'en',
        target_lang: targetLang,
      })) as { translated_text?: string };
      const text = out?.translated_text?.trim() || '';
      return text
        ? { ok: true, text, status: 'OK', httpStatus: 200, latencyMs: Date.now() - started }
        : { ok: false, status: 'ERROR', errorMessage: 'Empty Workers AI translation', latencyMs: Date.now() - started };
    }

    const out = (await ai.run(model, {
      messages: [
        ...(systemInstruction ? [{ role: 'system', content: systemInstruction }] : []),
        { role: 'user', content: prompt },
      ],
      max_tokens: 512,
    })) as { response?: string };
    const text = out?.response?.trim() || '';
    return text
      ? { ok: true, text, status: 'OK', httpStatus: 200, latencyMs: Date.now() - started }
      : { ok: false, status: 'ERROR', errorMessage: 'Empty Workers AI output', latencyMs: Date.now() - started };
  } catch (err) {
    return {
      ok: false,
      status: 'ERROR',
      errorMessage: err instanceof Error ? err.message.slice(0, 100) : 'Workers AI error',
      latencyMs: Date.now() - started,
    };
  }
}

async function verifySingleProvider(
  provider: ProviderId,
  apiKey: string | undefined,
  aiBinding: AiBinding | undefined
): Promise<ModelHealthResult[]> {
  const results: ModelHealthResult[] = [];

  if (provider === 'workers-ai') {
    for (const model of WORKERS_AI_MODELS) {
      if (!aiBinding) {
        results.push({ provider, model, status: 'NOT_CONFIGURED', message: 'AI binding not configured' });
        continue;
      }
      const res = await callWorkersAI(aiBinding, model, 'Reply with OK', '', 'en');
      results.push({
        provider,
        model,
        status: res.status,
        httpStatus: res.httpStatus,
        latencyMs: res.latencyMs,
        message: res.ok ? 'Working' : res.errorMessage,
      });
    }
    return results;
  }

  const models =
    provider === 'cerebras'
      ? CEREBRAS_MODELS
      : provider === 'gemini'
      ? GEMINI_MODELS
      : GROQ_MODELS;

  if (!apiKey) {
    for (const model of models) {
      results.push({ provider, model, status: 'NOT_CONFIGURED', message: 'Key not configured' });
    }
    return results;
  }

  let keyInvalid = false;
  for (const model of models) {
    if (keyInvalid) {
      results.push({
        provider,
        model,
        status: 'INVALID_KEY',
        message: 'Skipped (provider key invalid)',
      });
      continue;
    }

    let res: ProviderCallResult;
    if (provider === 'cerebras') {
      res = await callOpenAICompatibleModel({
        url: 'https://api.cerebras.ai/v1/chat/completions',
        apiKey,
        model,
        systemInstruction: '',
        userPrompt: 'Reply with OK',
        maxCompletionTokens: 5,
        timeoutMs: VERIFY_TIMEOUT_MS,
      });
    } else if (provider === 'groq') {
      res = await callOpenAICompatibleModel({
        url: 'https://api.groq.com/openai/v1/chat/completions',
        apiKey,
        model,
        systemInstruction: '',
        userPrompt: 'Reply with OK',
        maxTokens: 5,
        timeoutMs: VERIFY_TIMEOUT_MS,
      });
    } else {
      res = await callGeminiModel({
        apiKey,
        model,
        systemInstruction: '',
        userPrompt: 'Reply with OK',
        maxOutputTokens: model === 'gemini-helium' || model === 'gemini-3.5-flash-lite' ? 5 : 16,
        isPing: true,
        timeoutMs: VERIFY_TIMEOUT_MS,
      });
    }

    if (res.status === 'INVALID_KEY') {
      keyInvalid = true;
    } else if (res.status === 'RATE_LIMITED') {
      setModelCooldown(provider, model, res.retryAfterSeconds);
    }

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

    // 1. GET /health — boolean configuration flags only (never return/log secrets)
    if (request.method === 'GET' && pathname === '/health') {
      const state = await loadVerifiedState(env);
      const readyCount = state
        ? state.results.filter((r) => r.status === 'OK').length
        : 0;

      return jsonResponse(
        {
          ok: true,
          configured: {
            GEMINI_API_KEY: Boolean(env.GEMINI_API_KEY?.trim()),
            CEREBRAS_API_KEY: Boolean(env.CEREBRAS_API_KEY?.trim()),
            GROQ_API_KEY: Boolean(env.GROQ_API_KEY?.trim()),
            AI: Boolean(env.AI),
          },
          verifiedAt: state?.verifiedAt ?? null,
          results: state?.results ?? [],
          readyCount,
          totalCount: TOTAL_MODELS,
        },
        200,
        request,
        env
      );
    }

    // 2. POST /health/verify — live ping across every model inside each configured single key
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
            configured: {
              GEMINI_API_KEY: Boolean(env.GEMINI_API_KEY?.trim()),
              CEREBRAS_API_KEY: Boolean(env.CEREBRAS_API_KEY?.trim()),
              GROQ_API_KEY: Boolean(env.GROQ_API_KEY?.trim()),
              AI: Boolean(env.AI),
            },
            verifiedAt: cachedVerifiedState.verifiedAt,
            results: cachedVerifiedState.results,
            readyCount: cachedVerifiedState.results.filter((r) => r.status === 'OK').length,
            totalCount: TOTAL_MODELS,
          },
          200,
          request,
          env
        );
      }

      lastVerifyRunAt = now;

      const [cerebrasRes, geminiRes, groqRes, workersRes] = await Promise.all([
        verifySingleProvider('cerebras', env.CEREBRAS_API_KEY?.trim(), undefined),
        verifySingleProvider('gemini', env.GEMINI_API_KEY?.trim(), undefined),
        verifySingleProvider('groq', env.GROQ_API_KEY?.trim(), undefined),
        verifySingleProvider('workers-ai', undefined, env.AI),
      ]);

      const allResults = [...cerebrasRes, ...geminiRes, ...groqRes, ...workersRes];
      const unavailableModels: Record<string, boolean> = {};
      const invalidProviders: Record<string, boolean> = {};

      for (const r of allResults) {
        if (r.status === 'MODEL_UNAVAILABLE') {
          unavailableModels[`${r.provider}:${r.model}`] = true;
        }
        if (r.status === 'INVALID_KEY') {
          invalidProviders[r.provider] = true;
        }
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
          configured: {
            GEMINI_API_KEY: Boolean(env.GEMINI_API_KEY?.trim()),
            CEREBRAS_API_KEY: Boolean(env.CEREBRAS_API_KEY?.trim()),
            GROQ_API_KEY: Boolean(env.GROQ_API_KEY?.trim()),
            AI: Boolean(env.AI),
          },
          verifiedAt: state.verifiedAt,
          results: state.results,
          readyCount: allResults.filter((r) => r.status === 'OK').length,
          totalCount: TOTAL_MODELS,
        },
        200,
        request,
        env
      );
    }

    // 3. POST /health/verify-byok — stateless single-provider test (never stored or logged)
    if (request.method === 'POST' && pathname === '/health/verify-byok') {
      const rate = checkIpRateLimit(request);
      if (!rate.allowed) {
        return jsonResponse(
          { error: 'Rate limit exceeded. Try again shortly.', retryAfterSeconds: rate.retryAfterSec },
          429,
          request,
          env
        );
      }

      let body: { provider?: string; apiKey?: string } = {};
      try {
        body = (await request.json()) as { provider?: string; apiKey?: string };
      } catch {
        return jsonResponse({ error: 'Invalid JSON body.' }, 400, request, env);
      }

      const provider = body.provider;
      const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      if (provider !== 'cerebras' && provider !== 'gemini' && provider !== 'groq') {
        return jsonResponse({ error: 'Unsupported provider.' }, 400, request, env);
      }
      if (!apiKey || apiKey.length < 8) {
        return jsonResponse({ error: 'API key is required.' }, 400, request, env);
      }

      const results = await verifySingleProvider(provider, apiKey, undefined);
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

    // 4. POST /chat — 2-level Free-Tier Failover with cooldowns, prompt cache & IP rate limit
    if (request.method === 'POST' && pathname === '/chat') {
      const rate = checkIpRateLimit(request);
      if (!rate.allowed) {
        return jsonResponse(
          { error: 'Rate limit exceeded (10 AI calls/minute).', retryAfterSeconds: rate.retryAfterSec },
          429,
          request,
          env
        );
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
      const effort: EffortLevel =
        body.aiEffort === 'deep' || body.aiEffort === 'balanced' ? body.aiEffort : 'fast';
      const systemInstruction = String(body.systemInstruction || '').slice(0, 1500);
      const userPrompt = (
        body.prompt ||
        (Array.isArray(body.messages)
          ? body.messages
              .slice(-10)
              .map((m) => `${m.role === 'user' ? 'Cook' : 'Chef'}: ${m.text || m.content || ''}`)
              .join('\n')
          : '')
      )
        .trim()
        .slice(0, 3500);

      if (!userPrompt) {
        return jsonResponse({ error: 'Missing prompt or messages.' }, 400, request, env);
      }

      // 10-minute prompt cache keyed by normalized language + effort + query hash
      const normalized = `${languageCode.toLowerCase()}|${effort}|${userPrompt.toLowerCase().replace(/\s+/g, ' ').trim()}`;
      const cacheKey = await sha256Hex(normalized);
      const hasByokHeader = Boolean(
        request.headers.get('x-byok-gemini') ||
          request.headers.get('x-byok-cerebras') ||
          request.headers.get('x-byok-groq')
      );

      if (!hasByokHeader) {
        const cachedHit = await readPromptCache(cacheKey, env);
        if (cachedHit) {
          return jsonResponse(cachedHit, 200, request, env);
        }
      }

      const verifiedState = await loadVerifiedState(env);
      const providerOrder = resolveProviderOrder(languageCode, effort);

      const keys: Record<Exclude<ProviderId, 'workers-ai'>, string> = {
        cerebras: request.headers.get('x-byok-cerebras')?.trim() || env.CEREBRAS_API_KEY?.trim() || '',
        gemini: request.headers.get('x-byok-gemini')?.trim() || env.GEMINI_API_KEY?.trim() || '',
        groq: request.headers.get('x-byok-groq')?.trim() || env.GROQ_API_KEY?.trim() || '',
      };

      let triedCount = 0;
      let lastError = 'No AI providers configured.';

      for (const provider of providerOrder) {
        // Skip invalid shared providers unless caller supplied a BYOK key for this provider
        const usingByok =
          provider !== 'workers-ai' && Boolean(request.headers.get(`x-byok-${provider}`)?.trim());
        if (!usingByok && verifiedState?.invalidProviders?.[provider]) {
          continue;
        }

        if (provider === 'workers-ai') {
          if (!env.AI) continue;
          const isTranslationLike = /translat/i.test(userPrompt);
          const model = isTranslationLike ? '@cf/meta/m2m100-1.2b' : '@cf/meta/llama-3.1-8b-instruct';
          if (isModelOnCooldown(provider, model)) continue;
          triedCount++;
          const res = await callWorkersAI(env.AI, model, userPrompt, systemInstruction, languageCode);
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
          lastError = res.errorMessage || 'Workers AI failed';
          setModelCooldown(provider, model, 60);
          continue;
        }

        const apiKey = keys[provider];
        if (!apiKey) continue;

        const models =
          provider === 'cerebras'
            ? CEREBRAS_MODELS
            : provider === 'gemini'
            ? GEMINI_MODELS
            : GROQ_MODELS;

        for (const model of models) {
          if (!usingByok && verifiedState?.unavailableModels?.[`${provider}:${model}`]) continue;
          if (isModelOnCooldown(provider, model)) continue;

          triedCount++;
          let res: ProviderCallResult;
          if (provider === 'cerebras') {
            res = await callOpenAICompatibleModel({
              url: 'https://api.cerebras.ai/v1/chat/completions',
              apiKey,
              model,
              systemInstruction,
              userPrompt,
              maxCompletionTokens: resolveCerebrasTokens(effort),
              timeoutMs: CHAT_TIMEOUT_MS,
            });
          } else if (provider === 'groq') {
            res = await callOpenAICompatibleModel({
              url: 'https://api.groq.com/openai/v1/chat/completions',
              apiKey,
              model,
              systemInstruction,
              userPrompt,
              maxTokens: effort === 'deep' ? 1600 : effort === 'balanced' ? 1000 : 600,
              timeoutMs: CHAT_TIMEOUT_MS,
            });
          } else {
            res = await callGeminiModel({
              apiKey,
              model,
              systemInstruction,
              userPrompt,
              timeoutMs: CHAT_TIMEOUT_MS,
            });
          }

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

          if (res.status === 'INVALID_KEY') {
            // Immediately skip remaining models in this provider
            break;
          }
          if (
            res.status === 'RATE_LIMITED' ||
            (res.httpStatus && res.httpStatus >= 500) ||
            res.status === 'TIMEOUT'
          ) {
            setModelCooldown(provider, model, res.retryAfterSeconds);
          }
        }
      }

      return jsonResponse(
        {
          error: lastError,
          triedCount,
        },
        triedCount === 0 ? 503 : 502,
        request,
        env
      );
    }

    return jsonResponse({ error: 'Not found' }, 404, request, env);
  },
};
