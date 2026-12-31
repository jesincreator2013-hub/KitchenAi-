import {getLanguageEntry, getSpeechBcp47Tag} from '../data/languages';
import {composeOfflineRecipe} from './offlineFallback';
import {getCachedLabels, saveCachedLabels} from './i18nCache';
import {
  buildCompactRecipePrompt,
  parseAndValidateRecipeDetailed,
  PROVIDER_TIMEOUT_MS,
  withAbortTimeout,
} from './recipeParser';
import {searchTheMealDBLive} from './recipeRepository';
import type {
  AIDiagnosticEntry,
  AIEffort,
  AIEngineTag,
  ChatMessage,
  CuisineType,
  LanguageEntry,
  MealGoal,
  Recipe,
  SpiceLevel,
  UILabels,
} from '../types/kitchen';

export interface LanguageSpec {
  code: string;
  bcp47: string;
  englishName: string;
  nativeName: string;
}

const DIAGNOSTICS_STORAGE_KEY = 'kitchenai_ai_diagnostics_v1';
const MAX_DIAGNOSTICS = 20;
const diagnosticListeners = new Set<(entries: AIDiagnosticEntry[]) => void>();

function loadInitialDiagnostics(): AIDiagnosticEntry[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(DIAGNOSTICS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as AIDiagnosticEntry[];
    return Array.isArray(parsed) ? parsed.slice(0, MAX_DIAGNOSTICS) : [];
  } catch {
    return [];
  }
}

let diagnosticsLog: AIDiagnosticEntry[] = loadInitialDiagnostics();

function persistDiagnostics(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DIAGNOSTICS_STORAGE_KEY, JSON.stringify(diagnosticsLog));
    }
  } catch {
    // ignore storage quota errors
  }
  diagnosticListeners.forEach((fn) => fn(diagnosticsLog));
}

export function getAIDiagnostics(): AIDiagnosticEntry[] {
  return diagnosticsLog;
}

export function subscribeAIDiagnostics(fn: (entries: AIDiagnosticEntry[]) => void): () => void {
  diagnosticListeners.add(fn);
  fn(diagnosticsLog);
  return () => {
    diagnosticListeners.delete(fn);
  };
}

export function clearAIDiagnostics(): void {
  diagnosticsLog = [];
  persistDiagnostics();
}

export function recordAIDiagnostic(
  entry: Omit<AIDiagnosticEntry, 'id' | 'timestamp'>
): AIDiagnosticEntry {
  const full: AIDiagnosticEntry = {
    ...entry,
    id: `diag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
  };
  diagnosticsLog = [full, ...diagnosticsLog].slice(0, MAX_DIAGNOSTICS);
  persistDiagnostics();
  return full;
}

function formatHttpFailure(status: number, bodyTextOrError?: string): string {
  const cleanDetail = (bodyTextOrError || '').trim().slice(0, 140);
  if (status === 404) return cleanDetail || '404 Model not found';
  if (status === 429) return cleanDetail || '429 Rate limit reached';
  if (status === 403) return cleanDetail || '403 API key permission denied';
  if (status === 400) return cleanDetail || '400 Invalid request or key';
  if (status === 504) return cleanDetail || `Timeout after ${Math.round(PROVIDER_TIMEOUT_MS / 1000)}s`;
  return cleanDetail ? `HTTP ${status}: ${cleanDetail}` : `HTTP ${status} failure`;
}

async function readErrorPayloadMessage(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return '';
    try {
      const json = JSON.parse(text) as {error?: string; message?: string};
      return String(json.error || json.message || text).slice(0, 160);
    } catch {
      return text.slice(0, 160);
    }
  } catch {
    return '';
  }
}

export function buildLanguageSystemInstruction(lang: {
  code: string;
  bcp47: string;
  englishName: string;
  nativeName: string;
}) {
  return `CRITICAL LANGUAGE RULE:
The user's selected language is ${lang.englishName} (${lang.nativeName}, BCP-47: ${lang.bcp47}).
You MUST respond 100% in ${lang.englishName} (${lang.nativeName}) using its natural native script for ALL text the user sees or hears (recipe titles, ingredients, cooking steps, substitution notes, rescue fixes, course lessons, and Live Chef voice replies).
- Never reply in English unless the selected language is English.
- Keep JSON keys strictly in English so parsing never breaks, while ALL JSON string values are in ${lang.englishName}.
- Understand mixed-language input (e.g., English + Tamil + Sinhala in one sentence).`;
}

export function resolveLanguageSpec(
  langOrCode?: string | LanguageEntry,
  fallbackEnglishName?: string
): LanguageSpec {
  if (langOrCode && typeof langOrCode === 'object') {
    return {
      code: langOrCode.code || 'en',
      bcp47: getSpeechBcp47Tag(langOrCode.code || 'en'),
      englishName: langOrCode.englishName || fallbackEnglishName || 'English',
      nativeName: langOrCode.nativeName || langOrCode.englishName || 'English',
    };
  }
  const code = (langOrCode || 'en').trim() || 'en';
  const entry = getLanguageEntry(code);
  return {
    code: entry.code,
    bcp47: getSpeechBcp47Tag(entry.code),
    englishName: entry.code === 'en' && fallbackEnglishName ? fallbackEnglishName : entry.englishName,
    nativeName: entry.nativeName || entry.englishName,
  };
}

function getViteEnv(key: string): string {
  try {
    const env = (import.meta as {env?: Record<string, string | undefined>}).env;
    return env?.[key]?.trim() || '';
  } catch {
    return '';
  }
}

export function normalizeOpenAIChatUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    if (!parsed.pathname || parsed.pathname === '/') {
      parsed.pathname = '/v1/chat/completions';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

export function buildCloudQwenPayload(
  systemInstruction: string,
  userPrompt: string,
  maxTokens = 900,
  aiEffort: AIEffort = 'fast'
): Record<string, unknown> {
  const trimmedUser = userPrompt.trim();
  const allowThink = aiEffort === 'deep';
  const content = allowThink
    ? (trimmedUser.startsWith('/no_think\n')
        ? trimmedUser.slice(10)
        : trimmedUser.startsWith('/no_think')
        ? trimmedUser.slice(9)
        : trimmedUser)
    : (trimmedUser.startsWith('/no_think') ? trimmedUser : `/no_think\n${trimmedUser}`);
  return {
    model: 'qwen3:0.6b',
    aiEffort,
    messages: [
      {role: 'system', content: systemInstruction},
      {role: 'user', content},
    ],
    max_tokens: maxTokens,
    temperature: 0.35,
  };
}

export interface GenerateRecipeParams {
  ingredients: string[];
  freeText?: string;
  dishQuery?: string;
  preferInternetLookup?: boolean;
  languageCode: string;
  languageName: string;
  countryCode: string;
  currencyCode: string;
  cuisine: CuisineType | 'All';
  spiceLevel: SpiceLevel;
  mealGoal: MealGoal;
  inventFusion: boolean;
  runtimeMode: 'gemini-studio' | 'offline-deterministic';
  aiEffort?: AIEffort;
  nvidiaModelId?: string;
  onProgress?: (message: string) => void;
}

export interface GenerateRecipeResult {
  recipe: Recipe;
  engineUsed: AIEngineTag;
  source: 'themealdb' | 'gemini' | 'proxy' | 'local' | 'offline';
  notice?: string;
}

interface TierAttemptResult {
  recipe: Recipe;
  engineUsed: AIEngineTag;
  source: 'gemini' | 'proxy' | 'local';
}

function buildOfflineFallback(
  params: GenerateRecipeParams,
  notice?: string
): GenerateRecipeResult {
  const recipe = composeOfflineRecipe(
    params.ingredients,
    params.languageCode,
    params.cuisine,
    params.inventFusion,
    params.mealGoal,
    params.dishQuery || params.freeText
  );
  recipe.engineUsed = 'Instant Offline';
  recipe.verifiedSource = 'offline-composed';
  return {
    recipe,
    engineUsed: 'Instant Offline',
    source: 'offline',
    notice,
  };
}

function extractTextFromGenericResponse(data: unknown): string | Record<string, unknown> | null {
  if (!data) return null;
  if (typeof data === 'string') return data;
  if (typeof data !== 'object') return null;

  const d = data as Record<string, unknown>;
  if (d.configured === false) return null;
  if (d.recipe && typeof d.recipe === 'object') return d.recipe as Record<string, unknown>;
  if (typeof d.rawText === 'string') return d.rawText;
  if (typeof d.text === 'string') return d.text;
  if (typeof d.response === 'string') return d.response;
  if (typeof d.output_text === 'string') return d.output_text;

  // OpenAI-compatible choices[0].message.content (NVIDIA NIM / proxies)
  const choices = d.choices;
  if (Array.isArray(choices) && choices[0] && typeof choices[0] === 'object') {
    const first = choices[0] as {message?: {content?: unknown}; text?: unknown};
    if (typeof first.message?.content === 'string') return first.message.content;
    if (typeof first.text === 'string') return first.text;
  }

  // Cloudflare Workers AI result.response
  if (d.result && typeof d.result === 'object') {
    const res = d.result as Record<string, unknown>;
    if (typeof res.response === 'string') return res.response;
    if (typeof res.text === 'string') return res.text;
  }

  // If the payload itself already looks like a recipe object
  if (typeof d.title === 'string' && Array.isArray(d.ingredients) && Array.isArray(d.steps)) {
    return d;
  }

  return null;
}

export function extractDishCandidate(params: GenerateRecipeParams): string | null {
  if (params.inventFusion) return null;
  const rawSource = (params.dishQuery || params.freeText || '').split('|')[0].trim();
  if (!rawSource) return null;

  // If it looks like an ingredient list / fridge query, skip direct dish lookup unless explicitly searching
  if (!params.preferInternetLookup) {
    if (rawSource.includes(',') || rawSource.length > 48) return null;
    if (/\b(i have|leftover|under |budget|spicy dinner|quick dinner|without )\b/i.test(rawSource)) {
      return null;
    }
  }

  const cleaned = rawSource.replace(/[^\p{L}\p{N}\s-]/gu, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length >= 3 && cleaned.length <= 52 ? cleaned : null;
}

async function fetchJsonTier(
  url: string,
  body: Record<string, unknown>,
  engineUsed: AIEngineTag,
  source: 'gemini' | 'proxy',
  params: GenerateRecipeParams,
  idPrefix: string
): Promise<{result: TierAttemptResult | null; failureReason?: string; skipped?: boolean}> {
  const started = Date.now();
  try {
    let httpStatus = 200;
    const data = await withAbortTimeout(async (signal) => {
      const res = await fetch(url, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(body),
        signal,
      });
      httpStatus = res.status;
      if (!res.ok) {
        const msg = await readErrorPayloadMessage(res);
        throw new Error(formatHttpFailure(res.status, msg));
      }
      return (await res.json()) as unknown;
    }, PROVIDER_TIMEOUT_MS);

    if (
      data &&
      typeof data === 'object' &&
      (data as {configured?: boolean}).configured === false
    ) {
      return {result: null, skipped: true};
    }

    const extracted = extractTextFromGenericResponse(data);
    if (!extracted) {
      const msg = 'Empty output returned from provider';
      recordAIDiagnostic({
        tier: engineUsed,
        model: String((data as {model?: string} | null)?.model || engineUsed),
        endpoint: url,
        status: httpStatus,
        ok: false,
        message: msg,
        durationMs: Date.now() - started,
      });
      return {result: null, failureReason: msg};
    }

    const detailed = parseAndValidateRecipeDetailed(extracted, {
      languageCode: params.languageCode,
      mealGoal: params.mealGoal,
      engineUsed,
      idPrefix,
    });
    if (!detailed.recipe) {
      const msg = detailed.error || 'JSON parse error';
      recordAIDiagnostic({
        tier: engineUsed,
        model: String((data as {model?: string} | null)?.model || engineUsed),
        endpoint: url,
        status: httpStatus,
        ok: false,
        message: msg,
        durationMs: Date.now() - started,
      });
      return {result: null, failureReason: msg};
    }

    recordAIDiagnostic({
      tier: engineUsed,
      model: String((data as {model?: string} | null)?.model || engineUsed),
      endpoint: url,
      status: httpStatus,
      ok: true,
      message: `Generated "${detailed.recipe.title}"`,
      durationMs: Date.now() - started,
    });
    return {result: {recipe: detailed.recipe, engineUsed, source}};
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Request failed';
    const statusMatch = msg.match(/\b(400|403|404|429|500|502|503|504)\b/);
    recordAIDiagnostic({
      tier: engineUsed,
      model: engineUsed,
      endpoint: url,
      status: statusMatch ? Number(statusMatch[1]) : undefined,
      ok: false,
      message: msg,
      durationMs: Date.now() - started,
    });
    return {result: null, failureReason: msg};
  }
}

async function fetchStreamingHeliumTier(
  body: Record<string, unknown>,
  params: GenerateRecipeParams
): Promise<{result: TierAttemptResult | null; failureReason?: string}> {
  const started = Date.now();
  const endpoint = '/api/ai/generate-recipe/helium';
  try {
    params.onProgress?.('Chef is writing your recipe...');
    let httpStatus = 200;
    let streamErrorMessage: string | undefined;
    let streamErrorStatus: number | undefined;
    let usedModel = 'gemini-helium';

    const extracted = await withAbortTimeout(async (signal) => {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({...body, stream: true}),
        signal,
      });
      httpStatus = res.status;
      if (!res.ok) {
        const errMsg = await readErrorPayloadMessage(res);
        throw new Error(formatHttpFailure(res.status, errMsg));
      }

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('text/event-stream') || !res.body) {
        const json = (await res.json()) as Record<string, unknown>;
        if (typeof json.model === 'string') usedModel = json.model;
        return extractTextFromGenericResponse(json);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finalPayload: string | Record<string, unknown> | null = null;

      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, {stream: true});
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';

        for (const rawEvent of events) {
          const line = rawEvent
            .split('\n')
            .find((l) => l.startsWith('data:'));
          if (!line) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) continue;
          try {
            const parsed = JSON.parse(jsonStr) as {
              message?: string;
              done?: boolean;
              rawText?: string;
              model?: string;
              error?: string;
              status?: number;
            };
            if (parsed.message) {
              params.onProgress?.(parsed.message);
            }
            if (parsed.model) usedModel = parsed.model;
            if (parsed.done && parsed.rawText) {
              finalPayload = parsed.rawText;
            }
            if (parsed.error) {
              streamErrorMessage = parsed.error;
              streamErrorStatus = parsed.status || 502;
              return null;
            }
          } catch {
            // ignore partial JSON event frames
          }
        }
      }

      return finalPayload;
    }, PROVIDER_TIMEOUT_MS);

    if (streamErrorMessage) {
      recordAIDiagnostic({
        tier: 'Helium',
        model: usedModel,
        endpoint,
        status: streamErrorStatus,
        ok: false,
        message: streamErrorMessage,
        durationMs: Date.now() - started,
      });
      return {result: null, failureReason: streamErrorMessage};
    }

    if (!extracted) {
      const msg = 'Empty output from Gemini Helium stream';
      recordAIDiagnostic({
        tier: 'Helium',
        model: usedModel,
        endpoint,
        status: httpStatus,
        ok: false,
        message: msg,
        durationMs: Date.now() - started,
      });
      return {result: null, failureReason: msg};
    }

    const detailed = parseAndValidateRecipeDetailed(extracted, {
      languageCode: params.languageCode,
      mealGoal: params.mealGoal,
      engineUsed: 'Helium',
      idPrefix: 'helium',
    });
    if (!detailed.recipe) {
      const msg = detailed.error || 'JSON parse error';
      recordAIDiagnostic({
        tier: 'Helium',
        model: usedModel,
        endpoint,
        status: httpStatus,
        ok: false,
        message: msg,
        durationMs: Date.now() - started,
      });
      return {result: null, failureReason: msg};
    }

    recordAIDiagnostic({
      tier: 'Helium',
      model: usedModel,
      endpoint,
      status: httpStatus,
      ok: true,
      message: `Streamed "${detailed.recipe.title}"`,
      durationMs: Date.now() - started,
    });
    return {result: {recipe: detailed.recipe, engineUsed: 'Helium', source: 'gemini'}};
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Stream failed';
    const statusMatch = msg.match(/\b(400|403|404|429|500|502|503|504)\b/);
    recordAIDiagnostic({
      tier: 'Helium',
      model: 'gemini-helium',
      endpoint,
      status: statusMatch ? Number(statusMatch[1]) : undefined,
      ok: false,
      message: msg,
      durationMs: Date.now() - started,
    });
    return {result: null, failureReason: msg};
  }
}

/**
 * Crash-Free Cloud-First AI Router (25s AbortController timeout per cloud tier):
 *   Lookup: TheMealDB Live API (free key-free real internet dish search + photo)
 *   Primary: Gemini Helium (gemini-helium, minimal thinking, SSE streaming progress)
 *   Fallback 1: Gemini 3 Flash (gemini-3.5-flash-lite / gemini-3.8-flash / gemini-3.6-flash)
 *   Fallback 2: Cloud Qwen3-0.6B Endpoint (VITE_QWEN_CLOUD_URL or /api/ai/qwen-cloud, /no_think)
 *   Fallback 3: Cloudflare Workers AI (VITE_CLOUDFLARE_AI_URL or /api/ai/cloudflare)
 *   Optional Proxy: NVIDIA NIM (if configured server-side)
 *   Safety Net: 0 MB Deterministic Offline Recipe Composer
 *
 * Logs exact diagnostics for every attempt instead of hiding errors behind "Cloud is busy".
 */
export async function generateKitchenRecipe(
  params: GenerateRecipeParams
): Promise<GenerateRecipeResult> {
  const isOffline =
    params.runtimeMode === 'offline-deterministic' ||
    (typeof navigator !== 'undefined' && !navigator.onLine);

  const langSpec = resolveLanguageSpec(params.languageCode, params.languageName);
  const langRule = buildLanguageSystemInstruction(langSpec);

  const compactPrompt = `${langRule}\n\n${buildCompactRecipePrompt({
    ingredients: params.ingredients,
    freeText: params.freeText,
    languageName: langSpec.englishName,
    cuisine: params.cuisine,
    spiceLevel: params.spiceLevel,
    mealGoal: params.mealGoal,
    inventFusion: params.inventFusion,
  })}`;

  const aiEffort = params.aiEffort || 'fast';
  const thinkingLevel =
    aiEffort === 'deep' ? 'medium' : aiEffort === 'balanced' ? 'low' : 'minimal';

  const tierPayload: Record<string, unknown> = {
    ingredients: params.ingredients,
    freeText: params.freeText,
    languageCode: params.languageCode,
    languageName: langSpec.englishName,
    countryCode: params.countryCode,
    currencyCode: params.currencyCode,
    cuisine: params.cuisine,
    spiceLevel: params.spiceLevel,
    mealGoal: params.mealGoal,
    inventFusion: params.inventFusion,
    language: langSpec,
    systemInstruction: langRule,
    aiEffort,
    thinkingConfig: {thinkingLevel},
  };

  if (isOffline) {
    return buildOfflineFallback(
      params,
      params.runtimeMode === 'offline-deterministic'
        ? 'Offline mode active — composed directly from your ingredients.'
        : 'Device offline — composed directly from your ingredients.'
    );
  }

  let lastFailureReason: string | undefined;

  // Lookup — Live Key-Free TheMealDB Search when searching/asking for a specific dish
  const dishCandidate = extractDishCandidate(params);
  if (dishCandidate) {
    params.onProgress?.(`Checking live internet catalog for "${dishCandidate}"...`);
    const mdbStarted = Date.now();
    const mdbRes = await searchTheMealDBLive(dishCandidate, params.languageCode);
    if (mdbRes.recipes.length > 0) {
      const best = mdbRes.recipes[0];
      best.engineUsed = 'TheMealDB Live';
      recordAIDiagnostic({
        tier: 'TheMealDB Live',
        model: 'TheMealDB API v1',
        endpoint: 'themealdb.com/search.php',
        status: mdbRes.status,
        ok: true,
        message: `Found "${best.title}" (${mdbRes.recipes.length} match${mdbRes.recipes.length > 1 ? 'es' : ''})`,
        durationMs: Date.now() - mdbStarted,
      });
      return {
        recipe: best,
        engineUsed: 'TheMealDB Live',
        source: 'themealdb',
        notice: `Matched live internet recipe "${best.title}"`,
      };
    }
    recordAIDiagnostic({
      tier: 'TheMealDB Live',
      model: 'TheMealDB API v1',
      endpoint: 'themealdb.com/search.php',
      status: mdbRes.status || undefined,
      ok: mdbRes.error ? false : true,
      message: mdbRes.error || `No TheMealDB match for "${dishCandidate}" — creating original AI recipe`,
      durationMs: Date.now() - mdbStarted,
    });
  }

  // Primary — Gemini Helium (fast minimal-thinking stream)
  const primary = await fetchStreamingHeliumTier(tierPayload, params);
  if (primary.result) return primary.result;
  if (primary.failureReason) lastFailureReason = primary.failureReason;

  // Fallback 1 — Gemini 3 Flash
  params.onProgress?.('Chef is refining your recipe...');
  const fallback1 = await fetchJsonTier(
    '/api/ai/generate-recipe/gemini-flash',
    tierPayload,
    'Gemini 3 Flash',
    'gemini',
    params,
    'gflash'
  );
  if (fallback1.result) return fallback1.result;
  if (fallback1.failureReason) lastFailureReason = fallback1.failureReason;

  // Fallback 2 — Cloud Qwen3-0.6B Endpoint (Ollama / vLLM / OpenAI-compatible proxy with /no_think)
  const qwenCloudUrl =
    normalizeOpenAIChatUrl(getViteEnv('VITE_QWEN_CLOUD_URL')) || '/api/ai/qwen-cloud';
  const qwenSystem = `${langRule}\n\nYou are KitchenAI. Output ONLY valid compact JSON matching the requested recipe schema. No markdown fences or <think> tags.`;
  params.onProgress?.('Trying Cloud Qwen3 chef...');
  const qwenMaxTokens = aiEffort === 'deep' ? 1600 : aiEffort === 'balanced' ? 1200 : 950;
  const fallback2 = await fetchJsonTier(
    qwenCloudUrl,
    buildCloudQwenPayload(qwenSystem, compactPrompt, qwenMaxTokens, aiEffort),
    'Qwen3 Cloud',
    'proxy',
    params,
    'qwencloud'
  );
  if (fallback2.result) return fallback2.result;
  if (!fallback2.skipped && fallback2.failureReason) lastFailureReason = fallback2.failureReason;

  // Fallback 3 — Cloudflare Workers AI Proxy
  const cloudflareUrl = getViteEnv('VITE_CLOUDFLARE_AI_URL') || '/api/ai/cloudflare';
  const fallback3 = await fetchJsonTier(
    cloudflareUrl,
    {prompt: compactPrompt, max_tokens: 900, language: langSpec},
    'Cloudflare AI',
    'proxy',
    params,
    'cf'
  );
  if (fallback3.result) return fallback3.result;
  if (!fallback3.skipped && fallback3.failureReason) lastFailureReason = fallback3.failureReason;

  // Optional Proxy — NVIDIA NIM (only if configured server-side)
  const nvidiaUrl = getViteEnv('VITE_NVIDIA_NIM_PROXY_URL') || '/api/ai/nvidia-nim';
  const nvidiaBody: Record<string, unknown> = {
    model: params.nvidiaModelId || 'nvidia/nemotron-3.5-lightning-30b-a3b',
    messages: [
      {
        role: 'system',
        content: `${langRule}\n\nYou are KitchenAI. Output ONLY valid compact JSON matching the requested recipe schema. No markdown fences or extra text.`,
      },
      {role: 'user', content: compactPrompt},
    ],
    max_tokens: 900,
    temperature: 0.35,
  };
  const nvidiaFallback = await fetchJsonTier(
    nvidiaUrl,
    nvidiaBody,
    'NVIDIA NIM',
    'proxy',
    params,
    'nim'
  );
  if (nvidiaFallback.result) return nvidiaFallback.result;
  if (!nvidiaFallback.skipped && nvidiaFallback.failureReason) {
    lastFailureReason = nvidiaFallback.failureReason;
  }

  // Zero-Crash Safety Net — 0 MB Deterministic Offline Composer
  return buildOfflineFallback(
    params,
    lastFailureReason
      ? `Built custom recipe from your ingredients (last cloud check: ${lastFailureReason} — see Settings → AI Diagnostics).`
      : 'Built custom recipe directly from your ingredients.'
  );
}

function getLocalByokHeadersSafe(): Record<string, string> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem('kitchenai_byok_keys_v1');
    if (!raw) return {};
    const parsed = JSON.parse(raw) as {gemini?: string; cerebras?: string; groq?: string};
    const headers: Record<string, string> = {};
    if (parsed.gemini?.trim()) headers['x-byok-gemini'] = parsed.gemini.trim();
    if (parsed.cerebras?.trim()) headers['x-byok-cerebras'] = parsed.cerebras.trim();
    if (parsed.groq?.trim()) headers['x-byok-groq'] = parsed.groq.trim();
    return headers;
  } catch {
    return {};
  }
}

function getChatEndpoint(): string {
  const proxyBase = getViteEnv('VITE_AI_PROXY_URL').replace(/\/+$/, '');
  return proxyBase ? `${proxyBase}/chat` : '/api/ai/chat';
}

function readLocalAnswerCache(key: string): {reply: string; modelUsed: string; providerUsed?: string} | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem('kitchenai_ai_answer_cache_v1');
    if (!raw) return null;
    const list = JSON.parse(raw) as Array<{key: string; text: string; modelUsed: string; providerUsed?: string}>;
    const hit = Array.isArray(list) ? list.find((e) => e.key === key) : undefined;
    return hit?.text ? {reply: hit.text, modelUsed: hit.modelUsed, providerUsed: hit.providerUsed} : null;
  } catch {
    return null;
  }
}

function writeLocalAnswerCache(key: string, text: string, modelUsed: string, providerUsed: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem('kitchenai_ai_answer_cache_v1');
    const existing = raw
      ? (JSON.parse(raw) as Array<{key: string; text: string; modelUsed: string; providerUsed: string; savedAt: string}>)
      : [];
    const next = [
      {key, text, modelUsed, providerUsed, savedAt: new Date().toISOString()},
      ...(Array.isArray(existing) ? existing.filter((e) => e.key !== key) : []),
    ].slice(0, 50);
    localStorage.setItem('kitchenai_ai_answer_cache_v1', JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
}

export async function runQuickAIDiagnosticTest(): Promise<AIDiagnosticEntry> {
  const started = Date.now();
  const endpoint = getChatEndpoint();
  try {
    let status = 200;
    const data = await withAbortTimeout(async (signal) => {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', ...getLocalByokHeadersSafe()},
        body: JSON.stringify({
          messages: [{role: 'user', text: 'Reply OK in two words.'}],
          languageName: 'English',
          languageCode: 'en',
          countryName: 'Sri Lanka',
        }),
        signal,
      });
      status = res.status;
      if (!res.ok) {
        const msg = await readErrorPayloadMessage(res);
        throw new Error(formatHttpFailure(res.status, msg));
      }
      return (await res.json()) as {modelUsed?: string; providerUsed?: string; reply?: string; text?: string};
    }, PROVIDER_TIMEOUT_MS);

    const out = data.reply || data.text || 'OK';
    return recordAIDiagnostic({
      tier: `Diagnostic Ping${data.providerUsed ? ` (${data.providerUsed})` : ''}`,
      model: data.modelUsed || 'gemini-helium',
      endpoint,
      status,
      ok: true,
      message: `Healthy (${out.slice(0, 60)})`,
      durationMs: Date.now() - started,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Diagnostic check failed';
    const statusMatch = msg.match(/\b(400|403|404|429|500|502|503|504)\b/);
    return recordAIDiagnostic({
      tier: 'Diagnostic Ping',
      model: '2-level-router',
      endpoint,
      status: statusMatch ? Number(statusMatch[1]) : undefined,
      ok: false,
      message: msg,
      durationMs: Date.now() - started,
    });
  }
}

export async function callClientCloudTextFallback(
  systemInstruction: string,
  userPrompt: string,
  langSpec: LanguageSpec,
  maxTokens = 700,
  aiEffort: AIEffort = 'fast'
): Promise<{text: string; modelUsed: string} | null> {
  const qwenUrl = normalizeOpenAIChatUrl(getViteEnv('VITE_QWEN_CLOUD_URL'));
  if (qwenUrl) {
    const started = Date.now();
    try {
      let status = 200;
      const data = await withAbortTimeout(async (signal) => {
        const res = await fetch(qwenUrl, {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(
            buildCloudQwenPayload(systemInstruction, userPrompt, maxTokens, aiEffort)
          ),
          signal,
        });
        status = res.status;
        if (!res.ok) {
          throw new Error(formatHttpFailure(res.status, await readErrorPayloadMessage(res)));
        }
        return (await res.json()) as unknown;
      }, PROVIDER_TIMEOUT_MS);
      const raw = extractTextFromGenericResponse(data);
      const cleaned = typeof raw === 'string' ? raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim() : '';
      if (cleaned) {
        recordAIDiagnostic({
          tier: 'Qwen3 Cloud',
          model: 'qwen3:0.6b',
          endpoint: qwenUrl,
          status,
          ok: true,
          message: 'Cloud Qwen3 reply received',
          durationMs: Date.now() - started,
        });
        return {text: cleaned, modelUsed: 'Qwen3 Cloud'};
      }
    } catch (err) {
      recordAIDiagnostic({
        tier: 'Qwen3 Cloud',
        model: 'qwen3:0.6b',
        endpoint: qwenUrl,
        ok: false,
        message: err instanceof Error ? err.message : 'Qwen3 Cloud fallback failed',
        durationMs: Date.now() - started,
      });
    }
  }

  const cfUrl = getViteEnv('VITE_CLOUDFLARE_AI_URL');
  if (cfUrl) {
    const started = Date.now();
    try {
      let status = 200;
      const data = await withAbortTimeout(async (signal) => {
        const res = await fetch(cfUrl, {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            prompt: `${systemInstruction}\n\n${userPrompt}`,
            max_tokens: maxTokens,
            language: langSpec,
          }),
          signal,
        });
        status = res.status;
        if (!res.ok) {
          throw new Error(formatHttpFailure(res.status, await readErrorPayloadMessage(res)));
        }
        return (await res.json()) as unknown;
      }, PROVIDER_TIMEOUT_MS);
      const raw = extractTextFromGenericResponse(data);
      const cleaned = typeof raw === 'string' ? raw.trim() : '';
      if (cleaned) {
        recordAIDiagnostic({
          tier: 'Cloudflare AI',
          model: 'cloudflare-workers-ai',
          endpoint: cfUrl,
          status,
          ok: true,
          message: 'Cloudflare AI reply received',
          durationMs: Date.now() - started,
        });
        return {text: cleaned, modelUsed: 'Cloudflare AI'};
      }
    } catch (err) {
      recordAIDiagnostic({
        tier: 'Cloudflare AI',
        model: 'cloudflare-workers-ai',
        endpoint: cfUrl,
        ok: false,
        message: err instanceof Error ? err.message : 'Cloudflare AI fallback failed',
        durationMs: Date.now() - started,
      });
    }
  }

  return null;
}

export async function callGeminiHeliumTranslate(
  text: string,
  targetLang: LanguageEntry
): Promise<string | null> {
  const clean = text.trim();
  if (!clean || targetLang.code === 'en') return clean || null;

  const langSpec = resolveLanguageSpec(targetLang);
  const systemInstruction = buildLanguageSystemInstruction(langSpec);
  const started = Date.now();

  try {
    let status = 200;
    const data = await withAbortTimeout(async (signal) => {
      const res = await fetch('/api/ai/translate-text', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          text: clean,
          languageCode: langSpec.code,
          languageName: langSpec.englishName,
          language: langSpec,
          systemInstruction,
          preferHelium: true,
        }),
        signal,
      });
      status = res.status;
      if (!res.ok) {
        const msg = await readErrorPayloadMessage(res);
        throw new Error(formatHttpFailure(res.status, msg));
      }
      return (await res.json()) as {translatedText?: string; translation?: string; model?: string};
    }, PROVIDER_TIMEOUT_MS);

    const out = (data?.translatedText || data?.translation || '').trim();
    if (out) return out;

    recordAIDiagnostic({
      tier: 'Translate',
      model: data?.model || 'gemini-helium',
      endpoint: '/api/ai/translate-text',
      status,
      ok: false,
      message: 'Empty translation text returned',
      durationMs: Date.now() - started,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Translation failed';
    const statusMatch = msg.match(/\b(400|403|404|429|500|502|503|504)\b/);
    recordAIDiagnostic({
      tier: 'Translate',
      model: 'gemini-helium',
      endpoint: '/api/ai/translate-text',
      status: statusMatch ? Number(statusMatch[1]) : undefined,
      ok: false,
      message: msg,
      durationMs: Date.now() - started,
    });
  }

  // Fallback to optional VITE_QWEN_CLOUD_URL / VITE_CLOUDFLARE_AI_URL if configured
  const clientFallback = await callClientCloudTextFallback(
    systemInstruction,
    `Translate the following cooking instruction accurately into ${langSpec.englishName} (${langSpec.nativeName}). Return ONLY the translated text.\n\n${clean}`,
    langSpec,
    450
  );
  return clientFallback?.text ?? null;
}

export async function translateUILabelsOnDemand(
  languageCode: string,
  languageName: string,
  baseLabels: UILabels
): Promise<UILabels> {
  const cached = getCachedLabels(languageCode);
  if (cached) return cached;

  const langSpec = resolveLanguageSpec(languageCode, languageName);
  const systemInstruction = buildLanguageSystemInstruction(langSpec);
  const started = Date.now();

  try {
    const data = await withAbortTimeout(async (signal) => {
      const res = await fetch('/api/ai/translate-ui', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          languageCode: langSpec.code,
          languageName: langSpec.englishName,
          language: langSpec,
          systemInstruction,
          labels: baseLabels,
        }),
        signal,
      });
      if (!res.ok) {
        const msg = await readErrorPayloadMessage(res);
        throw new Error(formatHttpFailure(res.status, msg));
      }
      return (await res.json()) as {labels: Partial<UILabels>};
    }, PROVIDER_TIMEOUT_MS);

    if (!data?.labels) return baseLabels;
    const merged: UILabels = {...baseLabels, ...data.labels};
    saveCachedLabels(languageCode, merged);
    return merged;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'UI translation failed';
    const statusMatch = msg.match(/\b(400|403|404|429|500|502|503|504)\b/);
    recordAIDiagnostic({
      tier: 'UI Translate',
      model: 'gemini-helium',
      endpoint: '/api/ai/translate-ui',
      status: statusMatch ? Number(statusMatch[1]) : undefined,
      ok: false,
      message: msg,
      durationMs: Date.now() - started,
    });
    return baseLabels;
  }
}

export async function sendChefChat(
  messages: ChatMessage[],
  languageName: string,
  countryName: string,
  _useSearch = false,
  languageCode?: string,
  aiEffort: AIEffort = 'fast'
): Promise<{reply: string; sources?: Array<{title?: string; url: string}>; modelUsed: string}> {
  const langSpec = resolveLanguageSpec(languageCode, languageName);
  const systemInstruction = buildLanguageSystemInstruction(langSpec);
  const started = Date.now();
  const endpoint = getChatEndpoint();
  const byokHeaders = getLocalByokHeadersSafe();
  const hasByok = Object.keys(byokHeaders).length > 0;
  const lastUserMsg = messages.filter((m) => m.role === 'user').slice(-1)[0]?.text || '';
  const cacheKey = `${langSpec.code.toLowerCase()}|${aiEffort}|${lastUserMsg.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 400)}`;

  // Check 50-answer localStorage cache for single repeat questions (0 API calls)
  if (!hasByok && messages.length <= 2 && lastUserMsg.trim().length > 0) {
    const hit = readLocalAnswerCache(cacheKey);
    if (hit) {
      recordAIDiagnostic({
        tier: 'Local Answer Cache',
        model: hit.modelUsed,
        endpoint: 'localStorage',
        status: 200,
        ok: true,
        message: 'Instant cached answer (0 API calls)',
        durationMs: 1,
      });
      return {reply: hit.reply, modelUsed: `${hit.modelUsed} (cached)`, sources: []};
    }
  }

  try {
    return await withAbortTimeout(async (signal) => {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', ...byokHeaders},
        body: JSON.stringify({
          messages: messages.slice(-10).map((m) => ({role: m.role, text: m.text})),
          languageName: langSpec.englishName,
          languageCode: langSpec.code,
          language: langSpec,
          systemInstruction,
          countryName,
          aiEffort,
        }),
        signal,
      });
      if (!res.ok) {
        const rawMsg = await readErrorPayloadMessage(res);
        const formatted = formatHttpFailure(res.status, rawMsg);
        recordAIDiagnostic({
          tier: 'Chef Chat',
          model: '2-level-router',
          endpoint,
          status: res.status,
          ok: false,
          message: formatted,
          durationMs: Date.now() - started,
        });
        throw new Error(formatted);
      }
      const payload = (await res.json()) as {
        reply?: string;
        text?: string;
        sources?: Array<{title?: string; url: string}>;
        modelUsed?: string;
        providerUsed?: string;
        cached?: boolean;
        triedCount?: number;
      };
      const replyText = (payload.reply || payload.text || '').trim();
      const modelUsed = payload.modelUsed || 'gemini-helium';
      const providerUsed = payload.providerUsed || 'gemini';

      if (!hasByok && replyText && lastUserMsg.trim().length > 0) {
        writeLocalAnswerCache(cacheKey, replyText, modelUsed, providerUsed);
      }

      recordAIDiagnostic({
        tier: `Chef Chat (${providerUsed})`,
        model: modelUsed,
        endpoint,
        status: res.status,
        ok: true,
        message: payload.cached
          ? 'Served from server prompt cache'
          : `Reply received${payload.triedCount ? ` (${payload.triedCount} tried)` : ''}`,
        durationMs: Date.now() - started,
      });
      return {
        reply: replyText,
        sources: payload.sources ?? [],
        modelUsed: payload.cached ? `${modelUsed} (cached)` : modelUsed,
      };
    }, PROVIDER_TIMEOUT_MS);
  } catch (err) {
    const transcript = messages
      .slice(-6)
      .map((m) => `${m.role === 'user' ? 'Cook' : 'Chef'}: ${m.text}`)
      .join('\n');
    const clientFallback = await callClientCloudTextFallback(
      `${systemInstruction}\nYou are KitchenAI Chef helping a cook in ${countryName}. Give calm, practical, concise advice.`,
      transcript,
      langSpec,
      aiEffort === 'deep' ? 900 : 500,
      aiEffort
    );
    if (clientFallback) {
      return {reply: clientFallback.text, modelUsed: clientFallback.modelUsed};
    }
    throw err;
  }
}

export async function requestStepTTS(
  text: string,
  languageCode: string
): Promise<string> {
  const langSpec = resolveLanguageSpec(languageCode);
  const started = Date.now();
  return withAbortTimeout(async (signal) => {
    const res = await fetch('/api/ai/tts', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({text, languageCode: langSpec.bcp47}),
      signal,
    });
    if (!res.ok) {
      const msg = formatHttpFailure(res.status, await readErrorPayloadMessage(res));
      recordAIDiagnostic({
        tier: 'Cloud TTS',
        model: 'gemini-3.8-flash-lite-tts',
        endpoint: '/api/ai/tts',
        status: res.status,
        ok: false,
        message: msg,
        durationMs: Date.now() - started,
      });
      throw new Error(msg);
    }
    const data = (await res.json()) as {audioBase64: string; mimeType: string};
    return `data:${data.mimeType || 'audio/wav'};base64,${data.audioBase64}`;
  }, PROVIDER_TIMEOUT_MS);
}

export async function semanticMatchRecipes(
  query: string,
  recipeSummaries: Array<{id: string; text: string}>
): Promise<string[]> {
  return withAbortTimeout(async (signal) => {
    const res = await fetch('/api/ai/semantic-match', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({query, items: recipeSummaries}),
      signal,
    });
    if (!res.ok) throw new Error(formatHttpFailure(res.status, await readErrorPayloadMessage(res)));
    const data = (await res.json()) as {rankedIds: string[]};
    return data.rankedIds;
  }, PROVIDER_TIMEOUT_MS);
}

/**
 * Multimodal Live Kitchen Camera Coach (compressed JPEG + spoken/typed question).
 * Routes to Gemini Helium -> Gemini 3 Flash fallback with 25s AbortController timeout.
 */
export async function analyzeKitchenCamera(params: {
  imageBase64?: string;
  mimeType?: string;
  question: string;
  languageCode?: string;
  languageName: string;
  recipeTitle?: string;
  aiEffort?: AIEffort;
}): Promise<{reply: string; engineUsed: AIEngineTag}> {
  const langSpec = resolveLanguageSpec(params.languageCode, params.languageName);
  const systemInstruction = buildLanguageSystemInstruction(langSpec);
  const started = Date.now();

  try {
    let status = 200;
    const data = await withAbortTimeout(async (signal) => {
      const res = await fetch('/api/ai/camera-coach', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          ...params,
          aiEffort: params.aiEffort || 'fast',
          languageCode: langSpec.code,
          languageName: langSpec.englishName,
          language: langSpec,
          systemInstruction,
        }),
        signal,
      });
      status = res.status;
      if (!res.ok) {
        const msg = await readErrorPayloadMessage(res);
        throw new Error(formatHttpFailure(res.status, msg));
      }
      return (await res.json()) as {reply?: string; engine?: AIEngineTag};
    }, PROVIDER_TIMEOUT_MS);

    if (data?.reply?.trim()) {
      recordAIDiagnostic({
        tier: 'Live Chef Vision',
        model: data.engine || 'Helium',
        endpoint: '/api/ai/camera-coach',
        status,
        ok: true,
        message: 'Camera advice received',
        durationMs: Date.now() - started,
      });
      return {
        reply: data.reply.trim(),
        engineUsed: data.engine || 'Helium',
      };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Camera coach failed';
    const statusMatch = msg.match(/\b(400|403|404|429|500|502|503|504)\b/);
    recordAIDiagnostic({
      tier: 'Live Chef Vision',
      model: 'gemini-helium',
      endpoint: '/api/ai/camera-coach',
      status: statusMatch ? Number(statusMatch[1]) : undefined,
      ok: false,
      message: msg,
      durationMs: Date.now() - started,
    });
  }

  return {
    reply:
      'Live vision check failed — see Settings → AI Diagnostics. Inspect golden edges, gentle bubbling, and aroma; confirm meat/poultry reaches 74°C (165°F) internally.',
    engineUsed: 'Instant Offline',
  };
}

/**
 * Instant Cooking Problem Rescue Solver (60-second science-backed fix).
 */
export async function solveRescueProblem(params: {
  problemText: string;
  languageCode?: string;
  languageName: string;
  imageBase64?: string;
  mimeType?: string;
  aiEffort?: AIEffort;
}): Promise<{title: string; scienceNote: string; steps: string[]; engineUsed: AIEngineTag}> {
  const langSpec = resolveLanguageSpec(params.languageCode, params.languageName);
  const systemInstruction = buildLanguageSystemInstruction(langSpec);
  const started = Date.now();

  try {
    let status = 200;
    const data = await withAbortTimeout(async (signal) => {
      const res = await fetch('/api/ai/rescue-solve', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          ...params,
          aiEffort: params.aiEffort || 'fast',
          languageCode: langSpec.code,
          languageName: langSpec.englishName,
          language: langSpec,
          systemInstruction,
        }),
        signal,
      });
      status = res.status;
      if (!res.ok) {
        const msg = await readErrorPayloadMessage(res);
        throw new Error(formatHttpFailure(res.status, msg));
      }
      return (await res.json()) as {
        title?: string;
        scienceNote?: string;
        steps?: string[];
        engine?: AIEngineTag;
      };
    }, PROVIDER_TIMEOUT_MS);

    if (data?.steps && data.steps.length > 0) {
      recordAIDiagnostic({
        tier: 'Rescue Solver',
        model: data.engine || 'Helium',
        endpoint: '/api/ai/rescue-solve',
        status,
        ok: true,
        message: data.title || 'Rescue guide ready',
        durationMs: Date.now() - started,
      });
      return {
        title: data.title || '60-Second Kitchen Rescue',
        scienceNote: data.scienceNote || 'Quick heat and balance adjustments fix most kitchen mishaps.',
        steps: data.steps.slice(0, 4),
        engineUsed: data.engine || 'Helium',
      };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Rescue solver failed';
    const statusMatch = msg.match(/\b(400|403|404|429|500|502|503|504)\b/);
    recordAIDiagnostic({
      tier: 'Rescue Solver',
      model: 'gemini-helium',
      endpoint: '/api/ai/rescue-solve',
      status: statusMatch ? Number(statusMatch[1]) : undefined,
      ok: false,
      message: msg,
      durationMs: Date.now() - started,
    });
  }

  return {
    title: '60-Second Instant Rescue',
    scienceNote: 'Lowering heat immediately stops further overcooking, scorching, or splitting.',
    steps: [
      'Pull the pan off direct high heat right away so nothing worsens.',
      'Taste carefully: balance sharp salt with lime/water, heavy spice with coconut milk/yogurt, or thin sauce with gentle uncovered simmering.',
      'For dry cakes, brush gently with warm milk-sugar syrup and rest 10 minutes covered.',
    ],
    engineUsed: 'Instant Offline',
  };
}
