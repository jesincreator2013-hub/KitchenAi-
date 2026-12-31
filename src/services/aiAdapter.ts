import {getLanguageEntry, getSpeechBcp47Tag} from '../data/languages';
import {composeOfflineRecipe} from './offlineFallback';
import {getCachedLabels, saveCachedLabels} from './i18nCache';
import {
  buildCompactRecipePrompt,
  parseAndValidateRecipeDetailed,
  PROVIDER_TIMEOUT_MS,
  withAbortTimeout,
} from './recipeParser';
import {validateCulinaryRecipe} from './culinaryValidator';
import {
  runLiveWebRecipeSearch,
  saveVerifiedRecipeToLocalDb,
  searchUnifiedRecipes,
} from './recipeDb';
import {get3VideoTutorials} from './videoLinks';
import {
  searchFreeRecipes,
  type FreeMealResult,
  type FreeRecipeSearchResult,
} from './freeRecipeSearch';
import {safeStorage} from '../utils/safeStorage';
import {
  AI_CHAIN_MAX_WAIT_MS,
  AI_PROVIDER_TIMEOUT_MS,
  FAST_LOOKUP_TIMEOUT_MS,
  TIMEOUT_USER_MESSAGE,
  isAbortError,
  isTimeoutError,
} from '../utils/safeFetch';
import type {
  AIDiagnosticEntry,
  AIEffort,
  AIEngineTag,
  ChatMessage,
  ConfidenceBadge,
  CuisineType,
  LanguageEntry,
  MealGoal,
  Recipe,
  SourceReference,
  SpiceLevel,
  UILabels,
} from '../types/kitchen';

async function readJsonChecked<T>(res: Response): Promise<T> {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('application/json') && !ct.includes('+json')) {
    const snippet = await res.text().catch(() => '');
    const looksHtml = ct.includes('text/html') || snippet.trimStart().startsWith('<');
    throw new Error(
      looksHtml
        ? `Server returned HTML instead of JSON (HTTP ${res.status})`
        : `Unexpected non-JSON response (HTTP ${res.status})`
    );
  }
  return (await res.json()) as T;
}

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
  const parsed = safeStorage.get<AIDiagnosticEntry[]>(DIAGNOSTICS_STORAGE_KEY, []);
  return Array.isArray(parsed) ? parsed.slice(0, MAX_DIAGNOSTICS) : [];
}

let diagnosticsLog: AIDiagnosticEntry[] = loadInitialDiagnostics();

function persistDiagnostics(): void {
  safeStorage.set(DIAGNOSTICS_STORAGE_KEY, diagnosticsLog);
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
  signal?: AbortSignal;
}

export interface GenerateRecipeResult {
  recipe: Recipe | null;
  engineUsed: AIEngineTag;
  source: 'themealdb' | 'gemini' | 'proxy' | 'local' | 'offline';
  notice?: string;
  failed?: boolean;
  aborted?: boolean;
  timedOut?: boolean;
  error?: string;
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
  idPrefix: string,
  extraHeaders?: Record<string, string>,
  timeoutMs = AI_PROVIDER_TIMEOUT_MS
): Promise<{
  result: TierAttemptResult | null;
  failureReason?: string;
  skipped?: boolean;
  aborted?: boolean;
  timedOut?: boolean;
  isRateLimited?: boolean;
}> {
  if (params.signal?.aborted) {
    return {result: null, aborted: true};
  }
  const started = Date.now();
  try {
    let httpStatus = 200;
    const data = await withAbortTimeout(
      async (signal) => {
        const res = await fetch(url, {
          method: 'POST',
          headers: {'Content-Type': 'application/json', ...(extraHeaders || {})},
          body: JSON.stringify(body),
          signal,
        });
        httpStatus = res.status;
        if (!res.ok) {
          const msg = await readErrorPayloadMessage(res);
          throw new Error(formatHttpFailure(res.status, msg));
        }
        return await readJsonChecked<unknown>(res);
      },
      timeoutMs,
      params.signal
    );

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
    if (params.signal?.aborted || isAbortError(err)) {
      return {result: null, aborted: true};
    }
    const timedOut = isTimeoutError(err);
    const msg = timedOut ? TIMEOUT_USER_MESSAGE : err instanceof Error ? err.message : 'Request failed';
    const statusMatch = msg.match(/\b(400|403|404|429|500|502|503|504)\b/);
    const parsedStatus = statusMatch ? Number(statusMatch[1]) : undefined;
    recordAIDiagnostic({
      tier: engineUsed,
      model: engineUsed,
      endpoint: url,
      status: parsedStatus,
      ok: false,
      message: msg,
      durationMs: Date.now() - started,
    });
    return {
      result: null,
      failureReason: msg,
      timedOut,
      isRateLimited: parsedStatus === 429,
    };
  }
}

async function fetchStreamingHeliumTier(
  body: Record<string, unknown>,
  params: GenerateRecipeParams,
  timeoutMs = AI_PROVIDER_TIMEOUT_MS
): Promise<{
  result: TierAttemptResult | null;
  failureReason?: string;
  aborted?: boolean;
  timedOut?: boolean;
  isRateLimited?: boolean;
}> {
  if (params.signal?.aborted) {
    return {result: null, aborted: true};
  }
  const started = Date.now();
  const endpoint = '/api/ai/generate-recipe/helium';
  try {
    params.onProgress?.('Chef is writing your recipe...');
    let httpStatus = 200;
    let streamErrorMessage: string | undefined;
    let streamErrorStatus: number | undefined;
    let usedModel = 'gemini-helium';

    const extracted = await withAbortTimeout(
      async (signal) => {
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
          const json = await readJsonChecked<Record<string, unknown>>(res);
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
      },
      timeoutMs,
      params.signal
    );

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
      return {
        result: null,
        failureReason: streamErrorMessage,
        isRateLimited: streamErrorStatus === 429,
      };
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
    if (params.signal?.aborted || isAbortError(err)) {
      return {result: null, aborted: true};
    }
    const timedOut = isTimeoutError(err);
    const msg = timedOut ? TIMEOUT_USER_MESSAGE : err instanceof Error ? err.message : 'Stream failed';
    const statusMatch = msg.match(/\b(400|403|404|429|500|502|503|504)\b/);
    const parsedStatus = statusMatch ? Number(statusMatch[1]) : undefined;
    recordAIDiagnostic({
      tier: 'Helium',
      model: 'gemini-helium',
      endpoint,
      status: parsedStatus,
      ok: false,
      message: msg,
      durationMs: Date.now() - started,
    });
    return {
      result: null,
      failureReason: msg,
      timedOut,
      isRateLimited: parsedStatus === 429,
    };
  }
}

function parseMeasureString(raw: string): {qty: number; unit: string} {
  const clean = String(raw || '').trim();
  if (!clean) return {qty: 1, unit: 'portion'};
  const match = clean.match(/^(\d+(?:\.\d+)?(?:\s*\/\s*\d+)?)\s*(.*)$/);
  if (!match) return {qty: 1, unit: clean.slice(0, 24) || 'portion'};
  const numPart = match[1].trim();
  let qty = 1;
  if (numPart.includes('/')) {
    const [a, b] = numPart.split('/').map(Number);
    qty = b ? a / b : 1;
  } else {
    qty = Number(numPart) || 1;
  }
  const unit = match[2].trim().slice(0, 24) || 'portion';
  return {qty, unit};
}

function extractYoutubeEmbedId(url?: string): string | undefined {
  const clean = String(url || '').trim();
  if (!clean) return undefined;
  const vMatch = clean.match(/[?&]v=([A-Za-z0-9_-]{6,})/);
  if (vMatch?.[1]) return vMatch[1];
  const shortMatch = clean.match(/youtu\.be\/([A-Za-z0-9_-]{6,})/);
  return shortMatch?.[1];
}

function buildVerifiedWebRecipeFromFreeMeal(
  meal: FreeMealResult,
  languageCode: string,
  refs: SourceReference[]
): Recipe {
  const title = meal.title || 'Verified Dish';
  const id = `mdb-${meal.id || Date.now()}`;
  const ingredients: Recipe['ingredients'] = meal.ingredients.map((ing, idx) => {
    const {qty, unit} = parseMeasureString(ing.measure);
    const lower = ing.item.toLowerCase();
    const isProtein = /\b(chicken|beef|pork|lamb|fish|egg|tofu|lentil|chickpea|prawn|shrimp|paneer)\b/.test(lower);
    const isSpice = /\b(salt|pepper|cumin|paprika|turmeric|cinnamon|chili|chilli|garlic|ginger|herb|coriander|parsley|basil)\b/.test(lower);
    return {
      id: `${id}-ing-${idx}`,
      name: ing.item,
      baseQuantity: qty,
      unit,
      amount: `${qty} ${unit}`.trim(),
      notes: ing.measure || undefined,
      spiceScaleMode: isSpice ? 'spice' : 'linear',
      category: isProtein ? 'protein' : isSpice ? 'spice' : 'produce',
      basePriceUSD: isProtein ? 1.4 : isSpice ? 0.15 : 0.45,
      allergyFlags: lower.includes('milk') || lower.includes('cream') || lower.includes('cheese')
        ? ['dairy']
        : lower.includes('egg')
          ? ['egg']
          : lower.includes('flour') || lower.includes('bread') || lower.includes('pasta')
            ? ['gluten']
            : [],
      substitutions: [],
    };
  });

  const steps: Recipe['steps'] = (meal.steps.length > 0
    ? meal.steps
    : ['Prepare ingredients evenly and cook gently over medium heat until done.']
  ).map((instruction, idx) => ({
    index: idx + 1,
    instruction,
    heatLevel: /simmer|gentle|low/i.test(instruction)
      ? 'Low'
      : /sear|high|boil|char|fry/i.test(instruction)
        ? 'High'
        : 'Medium',
    durationMinutes: 5,
  }));

  const recipe: Recipe = {
    id,
    title,
    localizedTitles: {en: title, [languageCode]: title},
    cuisine: (meal.cuisine === 'Italian' || meal.cuisine === 'Indian' || meal.cuisine === 'Sri Lankan'
      ? meal.cuisine
      : 'Global') as CuisineType,
    category: meal.category || undefined,
    difficulty: steps.length > 7 ? 'Medium' : 'Easy',
    prepMinutes: 12,
    cookMinutes: Math.min(55, Math.max(12, steps.length * 5)),
    baseServings: 2,
    description: `${meal.cuisine || 'Global'} ${meal.category || 'classic'} grounded directly via TheMealDB & Wikipedia.`,
    imageUrl: meal.imageUrl || undefined,
    accentColor: '#1B7A43',
    ingredients,
    steps,
    nutrition: {
      calories: 360 + Math.min(220, ingredients.length * 16),
      proteinG: 16,
      carbsG: 38,
      fatG: 14,
      fiberG: 5,
      oilLevel: 'balanced',
      sugarLevel: 'balanced',
    },
    videoTutorials: get3VideoTutorials(id, title, title, languageCode, extractYoutubeEmbedId(meal.youtubeUrl)),
    tags: ['Balanced'],
    confirmedCount: 42,
    verifiedSource: 'starter',
    sourceType: 'web',
    externalSource: 'themealdb',
    engineUsed: 'TheMealDB Live',
    confidenceBadge: 'Web Grounded',
    sourceUrl: meal.sourceUrl || refs[0]?.url || '',
    sourceRefs: refs,
  };
  const checked = validateCulinaryRecipe(recipe, 'Web Grounded');
  recipe.heatLevel = checked.normalizedHeatLevel;
  recipe.sourceRefs = checked.safeSourceRefs;
  return recipe;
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
 * Logs exact diagnostics for every attempt instead of masking timeouts or rate limits.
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

  const aiEffort = params.aiEffort === 'deep' ? 'deep' : 'balanced';
  const thinkingLevel = aiEffort === 'deep' ? 'medium' : 'low';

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

  // ---------------------------------------------------------------------------
  // STRICT 3-STEP GROUNDED RECIPE PIPELINE
  // 1. Check built-in SQLite FTS5 DB first (top 3-5 matches)
  // 2. Live key-free web lookup second (TheMealDB + Wikipedia + Wikibooks + optional search APIs)
  // 3. Strict culinary validation + 1 auto-retry on invalid output + auto-save verified recipes
  // ---------------------------------------------------------------------------
  const dishCandidate = extractDishCandidate(params);
  const lookupQuery = (dishCandidate || params.freeText || params.ingredients.slice(0, 4).join(' ')).trim();
  const contextLines: string[] = [];
  const sourceRefs: SourceReference[] = [];
  let inferredBadge: ConfidenceBadge = 'AI Adapted';

  // Step 1 — Built-in SQLite FTS5 lookup
  let localDbMatches: Recipe[] = [];
  if (lookupQuery.length >= 2) {
    params.onProgress?.(`Checking built-in SQLite database for "${lookupQuery}"...`);
    try {
      const dbSearch = await searchUnifiedRecipes(lookupQuery, {
        continent: params.cuisine === 'All' ? undefined : undefined,
        limit: 5,
      });
      localDbMatches = dbSearch.recipes;
      if (localDbMatches.length > 0) {
        const bestTitleLower = localDbMatches[0].title.toLowerCase();
        const candidateLower = (dishCandidate || '').toLowerCase();
        if (
          dishCandidate &&
          !params.inventFusion &&
          params.ingredients.length <= 2 &&
          (bestTitleLower === candidateLower || bestTitleLower.includes(candidateLower))
        ) {
          const matched: Recipe = {
            ...localDbMatches[0],
            confidenceBadge: 'Verified Local DB',
          };
          const validated = validateCulinaryRecipe(matched, 'Verified Local DB');
          matched.heatLevel = validated.normalizedHeatLevel;
          matched.sourceRefs = validated.safeSourceRefs;
          return {
            recipe: matched,
            engineUsed: matched.engineUsed || 'Instant Offline',
            source: 'local',
            notice: `Loaded verified recipe "${matched.title}" from built-in SQLite DB`,
          };
        }
        inferredBadge = 'Verified Local DB';
        contextLines.push(
          'Local SQLite DB Reference Recipes:',
          ...localDbMatches.slice(0, 3).map(
            (r) =>
              `- ${r.title} (${r.cuisine}, ${r.prepMinutes + r.cookMinutes}m, serves ${r.baseServings}): ${r.ingredients
                .slice(0, 8)
                .map((i) => `${i.baseQuantity} ${i.unit} ${i.name}`)
                .join(', ')}`
          )
        );
      }
    } catch {
      // non-blocking
    }
  }

  // Step 2 — Free live internet lookup via /api/web-search (cached 30 min in SQLite)
  if (lookupQuery.length >= 2 && !params.signal?.aborted) {
    params.onProgress?.(`Checking live web sources for "${lookupQuery}"...`);
    const webStarted = Date.now();
    const webRes = await runLiveWebRecipeSearch(lookupQuery, params.signal);
    if (params.signal?.aborted) {
      return {recipe: null, engineUsed: 'Helium', source: 'proxy', failed: false, aborted: true};
    }
    if (webRes) {
      if (webRes.meals.length > 0) {
        const bestMeal = webRes.meals[0];
        inferredBadge = 'Web Grounded';
        sourceRefs.push({
          title: `TheMealDB: ${bestMeal.title}`,
          url: bestMeal.sourceUrl,
          source: 'themealdb',
        });
        contextLines.push(
          `Verified Web Meal (${bestMeal.title}, ${bestMeal.cuisine}):`,
          `Ingredients: ${bestMeal.ingredients.map((i) => `${i.measure || `${i.baseQuantity} ${i.unit}`} ${i.name}`).join('; ')}`,
          `Method summary: ${bestMeal.steps.slice(0, 5).map((s) => s.instruction).join(' ').slice(0, 500)}`
        );
        recordAIDiagnostic({
          tier: 'Web Grounding',
          model: webRes.cached ? 'SQLite Web Cache' : 'TheMealDB + Wiki',
          endpoint: '/api/web-search',
          status: 200,
          ok: true,
          message: `Found ${webRes.meals.length} meal(s) & ${webRes.snippets.length} web snippet(s)`,
          durationMs: Date.now() - webStarted,
        });
      }
      if (webRes.snippets.length > 0) {
        if (inferredBadge === 'AI Adapted') inferredBadge = 'Web Grounded';
        for (const snip of webRes.snippets.slice(0, 3)) {
          const normalizedSource: SourceReference['source'] =
            snip.source === 'themealdb' ||
            snip.source === 'wikipedia' ||
            snip.source === 'wikibooks' ||
            snip.source === 'local-db'
              ? snip.source
              : 'web';
          sourceRefs.push({
            title: snip.title,
            url: snip.url,
            source: normalizedSource,
          });
        }
        contextLines.push(
          'Live Web Culinary Notes:',
          ...webRes.snippets.slice(0, 3).map((s) => `- [${s.source}] ${s.title}: ${s.snippet}`)
        );
      }
    }

    // Direct client-side TheMealDB + Wikipedia search (free, 5s AbortController timeout, cached 30 min)
    let directFreeRes: FreeRecipeSearchResult = {meals: [], wiki: []};
    try {
      directFreeRes = await searchFreeRecipes(lookupQuery, params.signal);
      if (directFreeRes.meals.length > 0 && (!webRes || webRes.meals.length === 0)) {
        const bestMeal = directFreeRes.meals[0];
        inferredBadge = 'Web Grounded';
        if (bestMeal.sourceUrl && !sourceRefs.some((r) => r.url === bestMeal.sourceUrl)) {
          sourceRefs.push({
            title: `TheMealDB: ${bestMeal.title}`,
            url: bestMeal.sourceUrl,
            source: 'themealdb',
          });
        }
        contextLines.push(
          `Verified TheMealDB Recipe (${bestMeal.title}, ${bestMeal.cuisine}):`,
          `Ingredients: ${bestMeal.ingredients.map((i) => `${i.measure} ${i.item}`.trim()).join('; ')}`,
          `Steps: ${bestMeal.steps.slice(0, 6).join(' | ').slice(0, 700)}`
        );
      }
      if (directFreeRes.wiki.length > 0) {
        if (inferredBadge === 'AI Adapted') inferredBadge = 'Web Grounded';
        for (const w of directFreeRes.wiki.slice(0, 3)) {
          if (w.url && !sourceRefs.some((r) => r.url === w.url)) {
            sourceRefs.push({
              title: w.title,
              url: w.url,
              source: 'wikipedia',
            });
          }
        }
        contextLines.push(
          'Wikipedia Authentic Culinary Context:',
          ...directFreeRes.wiki.slice(0, 3).map((w) => `- ${w.title}: ${w.snippet}`)
        );
      }
    } catch {
      // non-blocking fallback
    }

    // Return verified live TheMealDB + Wikipedia recipe directly for clean English dish lookups
    let webResRef: Awaited<ReturnType<typeof runLiveWebRecipeSearch>> | null = webRes;
    if (
      dishCandidate &&
      !params.inventFusion &&
      params.languageCode === 'en' &&
      params.ingredients.length <= 2
    ) {
      const freeBest = directFreeRes.meals[0];
      const webBest = webResRef?.meals?.[0];
      const candidateLower = dishCandidate.toLowerCase();
      const freeMatches =
        freeBest &&
        (freeBest.title.toLowerCase().includes(candidateLower) ||
          candidateLower.includes(freeBest.title.toLowerCase()));
      const webMatches =
        webBest &&
        (webBest.title.toLowerCase().includes(candidateLower) ||
          candidateLower.includes(webBest.title.toLowerCase()));

      if (freeMatches && freeBest) {
        const best = buildVerifiedWebRecipeFromFreeMeal(freeBest, params.languageCode, sourceRefs);
        void saveVerifiedRecipeToLocalDb(best);
        return {
          recipe: best,
          engineUsed: 'TheMealDB Live',
          source: 'themealdb',
          notice: `Matched verified internet recipe "${best.title}"`,
        };
      }

      if (webMatches && webBest) {
        const mappedFromWeb: FreeMealResult = {
          id: webBest.id.replace(/^mdb-/, ''),
          title: webBest.title,
          cuisine: webBest.cuisine,
          category: 'Dish',
          imageUrl: webBest.imageUrl ?? '',
          ingredients: webBest.ingredients.map((i) => ({
            item: i.name,
            measure: i.measure || `${i.baseQuantity} ${i.unit}`.trim(),
          })),
          steps: webBest.steps.map((s) => s.instruction),
          youtubeUrl: '',
          sourceUrl: webBest.sourceUrl,
          source: 'TheMealDB',
        };
        const best = buildVerifiedWebRecipeFromFreeMeal(mappedFromWeb, params.languageCode, sourceRefs);
        void saveVerifiedRecipeToLocalDb(best);
        return {
          recipe: best,
          engineUsed: 'TheMealDB Live',
          source: 'themealdb',
          notice: `Matched verified internet recipe "${best.title}"`,
        };
      }
    }
  }

  const rawGroundedContext = contextLines.length > 0 ? contextLines.join('\n') : undefined;
  const groundedContext = rawGroundedContext ? rawGroundedContext.slice(0, 1400) : undefined;
  const enrichedPayload: Record<string, unknown> = {
    ...tierPayload,
    groundedContext,
  };
  const enrichedCompactPrompt = (
    groundedContext
      ? `${compactPrompt}\n\nGROUNDING CONTEXT (use these authentic ratios/steps and keep exact measured quantities):\n${groundedContext}`
      : compactPrompt
  ).slice(0, 3200);

  // Step 3 — Run AI tiers with strict 35s max total wait, single switch on timeout/429, and validation
  const chainDeadline = Date.now() + AI_CHAIN_MAX_WAIT_MS;
  const getRemainingBudget = (maxCap = AI_PROVIDER_TIMEOUT_MS) =>
    Math.min(maxCap, Math.max(0, chainDeadline - Date.now()));

  const finalizeAndSave = (attempt: TierAttemptResult): GenerateRecipeResult => {
    const candidateRecipe: Recipe = {
      ...attempt.recipe,
      confidenceBadge: inferredBadge,
      sourceRefs: [
        ...(attempt.recipe.sourceRefs ?? []),
        ...sourceRefs.filter(
          (sr) => !(attempt.recipe.sourceRefs ?? []).some((existing) => existing.url === sr.url)
        ),
      ],
      sourceUrl: attempt.recipe.sourceUrl || sourceRefs[0]?.url || '',
    };
    const check = validateCulinaryRecipe(candidateRecipe, inferredBadge);
    candidateRecipe.heatLevel = check.normalizedHeatLevel;
    candidateRecipe.sourceRefs = check.safeSourceRefs;
    candidateRecipe.confidenceBadge = check.confidenceBadge;

    if (check.valid && (inferredBadge === 'Web Grounded' || inferredBadge === 'Verified Local DB')) {
      void saveVerifiedRecipeToLocalDb(candidateRecipe);
    }

    return {
      ...attempt,
      recipe: candidateRecipe,
      notice:
        inferredBadge === 'Web Grounded'
          ? `Grounded via live web sources (${attempt.engineUsed})`
          : inferredBadge === 'Verified Local DB'
            ? `Grounded via built-in SQLite DB (${attempt.engineUsed})`
            : undefined,
    };
  };

  const runTierSequence = async (
    payload: Record<string, unknown>,
    promptText: string
  ): Promise<{
    attempt: TierAttemptResult | null;
    failure?: string;
    aborted?: boolean;
    timedOut?: boolean;
  }> => {
    if (params.signal?.aborted) {
      return {attempt: null, aborted: true};
    }

    let tierErr: string | undefined;
    let sawTimeout = false;
    let timeoutOrRateLimitSwitches = 0;

    // Primary — Gemini Helium (fast minimal-thinking stream)
    const budgetPrimary = getRemainingBudget(AI_PROVIDER_TIMEOUT_MS);
    if (budgetPrimary < 1500) {
      return {attempt: null, timedOut: true, failure: TIMEOUT_USER_MESSAGE};
    }
    const primary = await fetchStreamingHeliumTier(payload, params, budgetPrimary);
    if (primary.aborted) return {attempt: null, aborted: true};
    if (primary.result) return {attempt: primary.result};
    if (primary.failureReason) tierErr = primary.failureReason;
    if (primary.timedOut) sawTimeout = true;
    if (primary.timedOut || primary.isRateLimited) timeoutOrRateLimitSwitches++;

    const geminiMissing = Boolean(
      primary.failureReason && /not configured|API_KEY_INVALID/i.test(primary.failureReason)
    );

    // Fallback 1 — Gemini 4 Hydrogen / 3.8 Flash (skip if Gemini key is missing or already switched once on timeout/429)
    if (!geminiMissing && timeoutOrRateLimitSwitches <= 1) {
      const budgetFlash = getRemainingBudget(AI_PROVIDER_TIMEOUT_MS);
      if (budgetFlash < 1500) {
        return {attempt: null, timedOut: true, failure: TIMEOUT_USER_MESSAGE};
      }
      params.onProgress?.('Chef is refining your recipe with a strong model...');
      const fallback1 = await fetchJsonTier(
        '/api/ai/generate-recipe/gemini-flash',
        payload,
        'Gemini 4 Hydrogen',
        'gemini',
        params,
        'gflash',
        undefined,
        budgetFlash
      );
      if (fallback1.aborted) return {attempt: null, aborted: true};
      if (fallback1.result) return {attempt: fallback1.result};
      if (fallback1.failureReason) tierErr = fallback1.failureReason;
      if (fallback1.timedOut) sawTimeout = true;
      if (fallback1.timedOut || fallback1.isRateLimited) timeoutOrRateLimitSwitches++;
    }

    // Stop if we already exhausted our 1 failover switch on timeout/429
    if (timeoutOrRateLimitSwitches > 1) {
      return {
        attempt: null,
        timedOut: sawTimeout,
        failure: sawTimeout ? TIMEOUT_USER_MESSAGE : tierErr,
      };
    }

    // Fallback 2 — Built-in Free-Tier Provider Failover (Groq -> Cohere -> SambaNova -> Mistral)
    const budgetProviders = getRemainingBudget(AI_PROVIDER_TIMEOUT_MS);
    if (budgetProviders < 1500) {
      return {attempt: null, timedOut: true, failure: TIMEOUT_USER_MESSAGE};
    }
    const geminiNote = primary.failureReason ? ` (Gemini: ${primary.failureReason})` : '';
    params.onProgress?.(`Trying backup free culinary AI providers${geminiNote}...`);
    const providerFallback = await fetchJsonTier(
      '/api/ai/generate-recipe/providers',
      {...payload, prompt: promptText},
      'Cloud Qwen' as AIEngineTag,
      'proxy',
      params,
      'prov',
      getLocalByokHeadersSafe(),
      budgetProviders
    );
    if (providerFallback.aborted) return {attempt: null, aborted: true};
    if (providerFallback.result) return {attempt: providerFallback.result};
    if (!providerFallback.skipped && providerFallback.failureReason) {
      tierErr = primary.failureReason && !providerFallback.failureReason.includes('Gemini')
        ? `Gemini: ${primary.failureReason}. Backup: ${providerFallback.failureReason}`
        : providerFallback.failureReason;
    }
    if (providerFallback.timedOut) sawTimeout = true;
    if (providerFallback.timedOut || providerFallback.isRateLimited) timeoutOrRateLimitSwitches++;

    if (timeoutOrRateLimitSwitches > 1 || getRemainingBudget() < 2000) {
      return {
        attempt: null,
        timedOut: sawTimeout,
        failure: sawTimeout ? TIMEOUT_USER_MESSAGE : tierErr,
      };
    }

    // Fallback 3 — Optional configured proxies (Qwen3 Cloud / Cloudflare / NVIDIA NIM), max 1 switch
    const qwenCloudUrl =
      normalizeOpenAIChatUrl(getViteEnv('VITE_QWEN_CLOUD_URL')) || '/api/ai/qwen-cloud';
    const qwenSystem = `${langRule}\n\nYou are KitchenAI. Output ONLY valid compact JSON matching the requested recipe schema. No markdown fences or <think> tags.`;
    const qwenMaxTokens = aiEffort === 'deep' ? 1800 : 1400;
    const fallback2 = await fetchJsonTier(
      qwenCloudUrl,
      buildCloudQwenPayload(qwenSystem, promptText, qwenMaxTokens, aiEffort),
      'Qwen3 Cloud',
      'proxy',
      params,
      'qwencloud',
      undefined,
      getRemainingBudget(AI_PROVIDER_TIMEOUT_MS)
    );
    if (fallback2.aborted) return {attempt: null, aborted: true};
    if (fallback2.result) return {attempt: fallback2.result};
    if (!fallback2.skipped && fallback2.failureReason) tierErr = fallback2.failureReason;
    if (fallback2.timedOut) sawTimeout = true;
    if (fallback2.timedOut || fallback2.isRateLimited) timeoutOrRateLimitSwitches++;

    if (!fallback2.skipped || timeoutOrRateLimitSwitches > 1 || getRemainingBudget() < 2000) {
      return {
        attempt: null,
        timedOut: sawTimeout,
        failure: sawTimeout ? TIMEOUT_USER_MESSAGE : tierErr,
      };
    }

    const cloudflareUrl = getViteEnv('VITE_CLOUDFLARE_AI_URL') || '/api/ai/cloudflare';
    const fallback3 = await fetchJsonTier(
      cloudflareUrl,
      {prompt: promptText, max_tokens: 1200, language: langSpec},
      'Cloudflare AI',
      'proxy',
      params,
      'cf',
      undefined,
      getRemainingBudget(AI_PROVIDER_TIMEOUT_MS)
    );
    if (fallback3.aborted) return {attempt: null, aborted: true};
    if (fallback3.result) return {attempt: fallback3.result};
    if (!fallback3.skipped && fallback3.failureReason) tierErr = fallback3.failureReason;
    if (fallback3.timedOut) sawTimeout = true;

    return {
      attempt: null,
      timedOut: sawTimeout,
      failure: sawTimeout ? TIMEOUT_USER_MESSAGE : tierErr,
    };
  };

  const firstPass = await runTierSequence(enrichedPayload, enrichedCompactPrompt);
  if (firstPass.aborted || params.signal?.aborted) {
    return {
      recipe: null,
      engineUsed: 'Helium',
      source: 'proxy',
      failed: false,
      aborted: true,
    };
  }
  if (firstPass.attempt) {
    const check = validateCulinaryRecipe(firstPass.attempt.recipe, inferredBadge);
    if (check.valid) {
      return finalizeAndSave(firstPass.attempt);
    }
    if (getRemainingBudget() >= 10000) {
      params.onProgress?.('Double-checking ingredient quantities & cooking steps...');
      const retryNote = `PREVIOUS DRAFT FAILED CULINARY VALIDATION:\n- ${check.issues.slice(0, 3).join('\n- ')}\nFix with numeric quantities, standard English units, heatLevel, servings >= 1, and cookMinutes > 0.`;
      const retryPass = await runTierSequence(
        {
          ...enrichedPayload,
          aiEffort: 'balanced',
          thinkingConfig: {thinkingLevel: 'low'},
          groundedContext: `${groundedContext ? `${groundedContext}\n\n` : ''}${retryNote}`.slice(0, 1600),
        },
        `${enrichedCompactPrompt}\n\n${retryNote}`.slice(0, 3400)
      );
      if (retryPass.aborted || params.signal?.aborted) {
        return {recipe: null, engineUsed: 'Helium', source: 'proxy', failed: false, aborted: true};
      }
      if (retryPass.attempt) {
        const retryCheck = validateCulinaryRecipe(retryPass.attempt.recipe, inferredBadge);
        if (retryCheck.valid) {
          return finalizeAndSave(retryPass.attempt);
        }
      }
    }
    if (firstPass.attempt) {
      return finalizeAndSave(firstPass.attempt);
    }
  }
  if (firstPass.failure) lastFailureReason = firstPass.failure;

  if (firstPass.timedOut) {
    return buildOfflineFallback(
      params,
      'Generated via KitchenAI Smart Offline Generator (Request timed out)'
    );
  }

  // Seamlessly fall back to intelligent offline composer when AI keys/providers are unconfigured or unreachable
  return buildOfflineFallback(
    params,
    lastFailureReason
      ? `Generated via KitchenAI Smart Offline Generator (AI unavailable: ${lastFailureReason})`
      : 'Generated via KitchenAI Smart Offline Generator'
  );
}

function getLocalByokHeadersSafe(): Record<string, string> {
  const parsed = safeStorage.get<{
    gemini?: string;
    groq?: string;
    sambanova?: string;
    cohere?: string;
    mistral?: string;
  }>('kitchenai_byok_keys_v1', {});
  const headers: Record<string, string> = {};
  if (parsed?.gemini?.trim()) headers['x-byok-gemini'] = parsed.gemini.trim();
  if (parsed?.groq?.trim()) headers['x-byok-groq'] = parsed.groq.trim();
  if (parsed?.sambanova?.trim()) headers['x-byok-sambanova'] = parsed.sambanova.trim();
  if (parsed?.cohere?.trim()) headers['x-byok-cohere'] = parsed.cohere.trim();
  if (parsed?.mistral?.trim()) headers['x-byok-mistral'] = parsed.mistral.trim();
  return headers;
}

function getChatEndpoint(): string {
  const proxyBase = getViteEnv('VITE_AI_PROXY_URL').replace(/\/+$/, '');
  if (!proxyBase || proxyBase.includes('...') || proxyBase.includes('[')) {
    return '/api/ai/chat';
  }
  try {
    const parsed = new URL(proxyBase);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return `${proxyBase}/chat`;
    }
  } catch {
    // ignore invalid proxy URL and use built-in backend route
  }
  return '/api/ai/chat';
}

function readLocalAnswerCache(key: string): {reply: string; modelUsed: string; providerUsed?: string} | null {
  const list = safeStorage.get<Array<{key: string; text: string; modelUsed: string; providerUsed?: string}>>(
    'kitchenai_ai_answer_cache_v1',
    []
  );
  const hit = Array.isArray(list) ? list.find((e) => e && e.key === key) : undefined;
  return hit?.text ? {reply: hit.text, modelUsed: hit.modelUsed, providerUsed: hit.providerUsed} : null;
}

function writeLocalAnswerCache(key: string, text: string, modelUsed: string, providerUsed: string): void {
  const existing = safeStorage.get<
    Array<{key: string; text: string; modelUsed: string; providerUsed: string; savedAt: string}>
  >('kitchenai_ai_answer_cache_v1', []);
  const next = [
    {key, text, modelUsed, providerUsed, savedAt: new Date().toISOString()},
    ...(Array.isArray(existing) ? existing.filter((e) => e && e.key !== key) : []),
  ].slice(0, 50);
  safeStorage.set('kitchenai_ai_answer_cache_v1', next);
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
      return await readJsonChecked<{modelUsed?: string; providerUsed?: string; reply?: string; text?: string}>(res);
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
  aiEffort: AIEffort = 'fast',
  timeoutMs = AI_PROVIDER_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<{text: string; modelUsed: string} | null> {
  if (signal?.aborted) {
    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }
  const effectiveTimeout = Math.min(AI_PROVIDER_TIMEOUT_MS, Math.max(1000, timeoutMs));
  const qwenUrl = normalizeOpenAIChatUrl(getViteEnv('VITE_QWEN_CLOUD_URL'));
  if (qwenUrl) {
    const started = Date.now();
    try {
      let status = 200;
      const data = await withAbortTimeout(async (reqSignal) => {
        const res = await fetch(qwenUrl, {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(
            buildCloudQwenPayload(systemInstruction, userPrompt, maxTokens, aiEffort)
          ),
          signal: reqSignal,
        });
        status = res.status;
        if (!res.ok) {
          throw new Error(formatHttpFailure(res.status, await readErrorPayloadMessage(res)));
        }
        return await readJsonChecked<unknown>(res);
      }, effectiveTimeout, signal);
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
      if (signal?.aborted || isAbortError(err)) throw err;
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
      const data = await withAbortTimeout(async (reqSignal) => {
        const res = await fetch(cfUrl, {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            prompt: `${systemInstruction}\n\n${userPrompt}`,
            max_tokens: maxTokens,
            language: langSpec,
          }),
          signal: reqSignal,
        });
        status = res.status;
        if (!res.ok) {
          throw new Error(formatHttpFailure(res.status, await readErrorPayloadMessage(res)));
        }
        return await readJsonChecked<unknown>(res);
      }, effectiveTimeout, signal);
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
      if (signal?.aborted || isAbortError(err)) throw err;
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
      return await readJsonChecked<{translatedText?: string; translation?: string; model?: string}>(res);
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
      return await readJsonChecked<{labels: Partial<UILabels>}>(res);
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
  aiEffort: AIEffort = 'fast',
  signal?: AbortSignal
): Promise<{reply: string; sources?: Array<{title?: string; url: string}>; modelUsed: string}> {
  if (signal?.aborted) {
    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  const chainDeadline = Date.now() + AI_CHAIN_MAX_WAIT_MS;
  const langSpec = resolveLanguageSpec(languageCode, languageName);
  const systemInstruction = buildLanguageSystemInstruction(langSpec);
  const started = Date.now();
  const endpoint = getChatEndpoint();
  const byokHeaders = getLocalByokHeadersSafe();
  const hasByok = Object.keys(byokHeaders).length > 0;
  const cappedMessages = messages
    .slice(-6)
    .map((m) => ({role: m.role, text: String(m.text || '').slice(0, 600)}));
  const lastUserMsg = cappedMessages.filter((m) => m.role === 'user').slice(-1)[0]?.text || '';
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

  // Free TheMealDB + Wikipedia grounding before asking AI Chef (5s max timeout)
  let chatFreeRes: FreeRecipeSearchResult = {meals: [], wiki: []};
  if (lastUserMsg.trim().length >= 2 && !signal?.aborted) {
    try {
      chatFreeRes = await searchFreeRecipes(lastUserMsg.slice(0, 120), signal);
    } catch {
      chatFreeRes = {meals: [], wiki: []};
    }
  }

  if (signal?.aborted) {
    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  const freeSources: Array<{title?: string; url: string}> = [
    ...chatFreeRes.meals.slice(0, 1).map((m) => ({
      title: `TheMealDB: ${m.title}`,
      url: m.sourceUrl,
    })),
    ...chatFreeRes.wiki.slice(0, 3).map((w) => ({
      title: `Wikipedia: ${w.title}`,
      url: w.url,
    })),
  ].filter((s) => Boolean(s.url));

  const groundedChatLines: string[] = [];
  if (chatFreeRes.meals.length > 0) {
    const m = chatFreeRes.meals[0];
    groundedChatLines.push(
      `Verified TheMealDB Recipe (${m.title}, ${m.cuisine}):`,
      `Ingredients: ${m.ingredients
        .slice(0, 12)
        .map((i) => `${i.measure} ${i.item}`.trim())
        .join('; ')}`,
      `Steps: ${m.steps.slice(0, 4).join(' | ').slice(0, 450)}`
    );
  }
  if (chatFreeRes.wiki.length > 0) {
    groundedChatLines.push(
      'Wikipedia Culinary Context:',
      ...chatFreeRes.wiki.slice(0, 2).map((w) => `- ${w.title}: ${w.snippet.slice(0, 180)}`)
    );
  }
  const enrichedChatSystemInstruction = (
    groundedChatLines.length > 0
      ? `${systemInstruction}\n\nAUTHENTIC REFERENCE CONTEXT:\n${groundedChatLines.join('\n')}`
      : systemInstruction
  ).slice(0, 1800);

  const mergeSources = (serverSources?: Array<{title?: string; url: string}>) => {
    const seen = new Set<string>();
    const out: Array<{title?: string; url: string}> = [];
    for (const s of [...(serverSources ?? []), ...freeSources]) {
      if (!s?.url || seen.has(s.url)) continue;
      seen.add(s.url);
      out.push(s);
    }
    return out;
  };

  try {
    const primaryBudget = Math.min(AI_PROVIDER_TIMEOUT_MS, Math.max(1000, chainDeadline - Date.now()));
    return await withAbortTimeout(
      async (reqSignal) => {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {'Content-Type': 'application/json', ...byokHeaders},
          body: JSON.stringify({
            messages: cappedMessages,
            languageName: langSpec.englishName,
            languageCode: langSpec.code,
            language: langSpec,
            systemInstruction: enrichedChatSystemInstruction,
            countryName,
            aiEffort,
          }),
          signal: reqSignal,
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
        const payload = await readJsonChecked<{
          reply?: string;
          text?: string;
          sources?: Array<{title?: string; url: string}>;
          modelUsed?: string;
          providerUsed?: string;
          cached?: boolean;
          triedCount?: number;
        }>(res);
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
          sources: mergeSources(payload.sources),
          modelUsed: payload.cached ? `${modelUsed} (cached)` : modelUsed,
        };
      },
      primaryBudget,
      signal
    );
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) {
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    if (isTimeoutError(err) || chainDeadline - Date.now() <= 0) {
      throw new Error(TIMEOUT_USER_MESSAGE);
    }

    const remainingForFallback = chainDeadline - Date.now();
    if (remainingForFallback >= 2500) {
      const transcript = cappedMessages
        .map((m) => `${m.role === 'user' ? 'Cook' : 'Chef'}: ${m.text}`)
        .join('\n')
        .slice(0, 1600);
      const clientFallback = await callClientCloudTextFallback(
        `${enrichedChatSystemInstruction}\nYou are KitchenAI Chef helping a cook in ${countryName}. Give calm, practical, concise advice.`,
        transcript,
        langSpec,
        aiEffort === 'deep' ? 900 : 500,
        aiEffort,
        Math.min(AI_PROVIDER_TIMEOUT_MS, remainingForFallback),
        signal
      );
      if (clientFallback) {
        return {
          reply: clientFallback.text,
          sources: freeSources,
          modelUsed: clientFallback.modelUsed,
        };
      }
    }

    if (chatFreeRes.meals.length > 0) {
      const m = chatFreeRes.meals[0];
      return {
        reply: `Verified TheMealDB Recipe — ${m.title} (${m.cuisine}): Ingredients: ${m.ingredients
          .slice(0, 8)
          .map((i) => `${i.measure} ${i.item}`.trim())
          .join(', ')}. First steps: ${m.steps.slice(0, 3).join(' ')}`,
        sources: freeSources,
        modelUsed: 'TheMealDB Verified',
      };
    }
    if (chatFreeRes.wiki.length > 0) {
      return {
        reply: `${chatFreeRes.wiki[0].title}: ${chatFreeRes.wiki[0].snippet}`,
        sources: freeSources,
        modelUsed: 'Wikipedia Culinary Reference',
      };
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
      body: JSON.stringify({text: text.slice(0, 500), languageCode: langSpec.bcp47}),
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
    const data = await readJsonChecked<{audioBase64: string; mimeType: string}>(res);
    return `data:${data.mimeType || 'audio/wav'};base64,${data.audioBase64}`;
  }, AI_PROVIDER_TIMEOUT_MS);
}

export async function semanticMatchRecipes(
  query: string,
  recipeSummaries: Array<{id: string; text: string}>,
  signal?: AbortSignal
): Promise<string[]> {
  const cappedItems = recipeSummaries.slice(0, 40).map((item) => ({
    id: item.id,
    text: String(item.text || '').slice(0, 120),
  }));
  return withAbortTimeout(
    async (reqSignal) => {
      const res = await fetch('/api/ai/semantic-match', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({query: query.slice(0, 160), items: cappedItems}),
        signal: reqSignal,
      });
      if (!res.ok) throw new Error(formatHttpFailure(res.status, await readErrorPayloadMessage(res)));
      const data = await readJsonChecked<{rankedIds: string[]}>(res);
      return data.rankedIds;
    },
    FAST_LOOKUP_TIMEOUT_MS,
    signal
  );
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
      return await readJsonChecked<{reply?: string; engine?: AIEngineTag}>(res);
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
      return await readJsonChecked<{
        title?: string;
        scienceNote?: string;
        steps?: string[];
        engine?: AIEngineTag;
      }>(res);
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
