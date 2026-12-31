import crypto from 'crypto';
import 'dotenv/config';
import express from 'express';
import path from 'path';
import {fileURLToPath} from 'url';
import {GoogleGenAI} from '@google/genai';
import {
  CustomizeRecipeSchema,
  FindSubstitutionSchema,
  GenerateRecipeSchema,
  RescueCookingSchema,
  ScaleAndPriceSchema,
  SearchRecipesSchema,
  handleMcpHttpRequest,
  runCustomizeRecipeTool,
  runFindSubstitutionTool,
  runGenerateRecipeTool,
  runRescueCookingTool,
  runScaleAndPriceTool,
  runSearchRecipesTool,
} from './mcp/kitchenai-mcp-server.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Shared Gemini client (server-side only, User-Agent telemetry header required)
function getAiClient(apiVersion?: string): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured');
  }
  return new GoogleGenAI({
    apiKey,
    ...(apiVersion ? {apiVersion} : {}),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Dedicated module-scope client for v1beta audio TTS
const audioAi = process.env.GEMINI_API_KEY
  ? getAiClient('v1beta')
  : null;

interface FormattedApiError {
  status: number;
  message: string;
  code?: string;
}

function extractGenAiError(err: unknown, fallbackMessage: string): FormattedApiError {
  const e = err as {
    status?: number;
    statusCode?: number;
    message?: string;
    error?: {code?: string; message?: string; error?: {code?: string; message?: string}};
    cause?: {statusCode?: number; error?: {code?: string; message?: string}};
  };

  const rawStatus = Number(e?.status ?? e?.statusCode ?? e?.cause?.statusCode ?? 0);
  const rawCode = String(
    e?.error?.error?.code ?? e?.error?.code ?? e?.cause?.error?.code ?? ''
  ).toLowerCase();
  const rawMessage = String(
    e?.error?.error?.message ?? e?.error?.message ?? e?.cause?.error?.message ?? e?.message ?? ''
  ).trim();

  if (rawStatus === 429 || rawCode === 'too_many_requests' || rawMessage.includes('429') || rawMessage.toLowerCase().includes('quota')) {
    return {
      status: 429,
      code: 'RESOURCE_EXHAUSTED',
      message: '429 Rate limit reached on Gemini API. Retry shortly.',
    };
  }

  if (rawStatus === 403 || rawCode.includes('permission') || rawMessage.includes('PERMISSION_DENIED')) {
    return {
      status: 403,
      code: 'PERMISSION_DENIED',
      message: rawMessage || '403 API key permission denied.',
    };
  }

  if (rawStatus === 400 && rawMessage.includes('API_KEY_INVALID')) {
    return {
      status: 400,
      code: 'API_KEY_INVALID',
      message: '400 Invalid Gemini API key.',
    };
  }

  if (rawStatus === 404) {
    return {
      status: 404,
      code: 'NOT_FOUND',
      message: rawMessage || '404 Model not found.',
    };
  }

  if (/timeout/i.test(rawMessage)) {
    return {
      status: 504,
      code: 'TIMEOUT',
      message: rawMessage,
    };
  }

  return {
    status: rawStatus >= 400 && rawStatus < 600 ? rawStatus : 502,
    message: rawMessage || fallbackMessage,
  };
}

function logRouteError(route: string, formatted: FormattedApiError): void {
  const line = `[${route}] HTTP ${formatted.status}${formatted.code ? ` (${formatted.code})` : ''}: ${formatted.message}`;
  if (formatted.status === 429 || formatted.status === 400 || formatted.status === 403) {
    console.warn(line);
  } else {
    console.error(line);
  }
}

const app = express();
app.use(express.json({limit: '4mb'}));

// Health endpoint
app.get('/api/health', (_req, res) => {
  res.json({ok: true, service: 'kitchenai'});
});

const PROVIDER_TIMEOUT_MS = 25000;

const RECIPE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    title: {type: 'string', description: 'Short clear English dish title'},
    localizedTitle: {type: 'string', description: 'Dish title translated into requested language'},
    cuisine: {type: 'string', enum: ['Sri Lankan', 'South Asian', 'Italian', 'Fusion']},
    difficulty: {type: 'string', enum: ['Easy', 'Medium', 'Chef']},
    prepMinutes: {type: 'integer'},
    cookMinutes: {type: 'integer'},
    baseServings: {type: 'integer'},
    description: {type: 'string'},
    ingredients: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: {type: 'string'},
          name: {type: 'string'},
          baseQuantity: {type: 'number'},
          unit: {type: 'string'},
          spiceScaleMode: {type: 'string', enum: ['linear', 'spice', 'salt', 'fixed']},
          category: {
            type: 'string',
            enum: ['protein', 'grain', 'produce', 'dairy', 'spice', 'pantry', 'oil', 'herb'],
          },
          basePriceUSD: {type: 'number'},
          allergyFlags: {type: 'array', items: {type: 'string'}},
          importedItalian: {type: 'boolean'},
        },
        required: ['id', 'name', 'baseQuantity', 'unit', 'spiceScaleMode', 'category', 'basePriceUSD'],
      },
    },
    steps: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: {type: 'integer'},
          instruction: {type: 'string'},
          durationSeconds: {type: 'integer'},
          timerLabel: {type: 'string'},
          tip: {type: 'string'},
          safetyNote: {type: 'string'},
        },
        required: ['index', 'instruction'],
      },
    },
    nutrition: {
      type: 'object',
      properties: {
        calories: {type: 'integer'},
        proteinG: {type: 'integer'},
        carbsG: {type: 'integer'},
        fatG: {type: 'integer'},
        fiberG: {type: 'integer'},
        oilLevel: {type: 'string', enum: ['balanced', 'moderate', 'rich']},
        sugarLevel: {type: 'string', enum: ['balanced', 'moderate', 'rich']},
      },
      required: ['calories', 'proteinG', 'carbsG', 'fatG', 'fiberG', 'oilLevel', 'sugarLevel'],
    },
    safetyAlerts: {type: 'array', items: {type: 'string'}},
  },
  required: [
    'title',
    'localizedTitle',
    'cuisine',
    'difficulty',
    'prepMinutes',
    'cookMinutes',
    'baseServings',
    'description',
    'ingredients',
    'steps',
    'nutrition',
  ],
};

function buildServerRecipePrompt(body: Record<string, unknown>): string {
  const ingredients = Array.isArray(body.ingredients) ? body.ingredients.slice(0, 14) : [];
  const freeText = String(body.freeText || '').slice(0, 220);
  const languageName = String(body.languageName || 'English');
  const cuisine = String(body.cuisine || 'Fusion');
  const spiceLevel = String(body.spiceLevel || 'Medium');
  const mealGoal = String(body.mealGoal || 'Balanced');
  const inventFusion = Boolean(body.inventFusion);

  return `Create ONE concise home-cooked recipe as strict valid JSON.
Ingredients available: ${ingredients.join(', ') || 'eggs, rice, garlic, onion'}.
Extra request: ${freeText}.
Cuisine: ${cuisine}. Fusion twist: ${inventFusion ? 'YES' : 'NO'}. Spice: ${spiceLevel}. Goal: ${mealGoal}.
Language for localizedTitle/description/ingredients/steps: ${languageName} (keep "title" in clear English).
Keep 5-8 ingredients and 4-6 short crisp steps so output stays well under 900 tokens.
Set realistic basePriceUSD per ingredient for 2 servings (0.15-3.0). Do NOT compute totals.
Include a 74°C / 165°F internal temperature safetyNote whenever meat or poultry is used.`;
}

function withServerTimeout<T>(promise: Promise<T>, ms = PROVIDER_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const seconds = Math.max(1, Math.round(ms / 1000));
    const timer = setTimeout(() => reject(new Error(`Timeout after ${seconds}s`)), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function buildServerLanguageRule(body: Record<string, unknown>): string {
  const provided = typeof body.systemInstruction === 'string' ? body.systemInstruction.trim() : '';
  if (provided.includes('CRITICAL LANGUAGE RULE:')) {
    return provided.slice(0, 1200);
  }
  const langObj = (body.language && typeof body.language === 'object' ? body.language : {}) as {
    code?: string;
    bcp47?: string;
    englishName?: string;
    nativeName?: string;
  };
  const code = String(langObj.code || body.languageCode || 'en').slice(0, 16);
  const bcp47 = String(langObj.bcp47 || (code.includes('-') ? code : `${code}-${code.toUpperCase()}`)).slice(0, 20);
  const englishName = String(langObj.englishName || body.languageName || 'English').slice(0, 60);
  const nativeName = String(langObj.nativeName || englishName).slice(0, 60);

  return `CRITICAL LANGUAGE RULE:
The user's selected language is ${englishName} (${nativeName}, BCP-47: ${bcp47}).
You MUST respond 100% in ${englishName} (${nativeName}) using its natural native script for ALL text the user sees or hears (recipe titles, ingredients, cooking steps, substitution notes, rescue fixes, course lessons, and Live Chef voice replies).
- Never reply in English unless the selected language is English.
- Keep JSON keys strictly in English so parsing never breaks, while ALL JSON string values are in ${englishName}.
- Understand mixed-language input (e.g., English + Tamil + Sinhala in one sentence).`;
}

const HELIUM_HEAD_START_MS = 4000;

type RecipeModelId = 'gemini-helium' | 'gemini-3.8-flash' | 'gemini-3.6-flash' | 'gemini-3.5-flash-lite';

function stripJsonFences(raw: string): string {
  let cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const unclosedThink = cleaned.search(/<think>/i);
  if (unclosedThink !== -1) {
    cleaned = cleaned.slice(0, unclosedThink);
  }
  return cleaned.replace(/```(?:json)?|```/gi, '').trim();
}

function parseJsonObjectSafe<T>(raw: string): T {
  const cleaned = stripJsonFences(raw);
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  const candidate =
    firstBrace !== -1 && lastBrace > firstBrace ? cleaned.slice(firstBrace, lastBrace + 1) : cleaned;
  return JSON.parse(candidate) as T;
}

export type ServerThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

function resolveServerThinkingLevel(body: Record<string, unknown>): ServerThinkingLevel {
  const effort = String(body.aiEffort || '').toLowerCase();
  if (effort === 'deep') return 'medium';
  if (effort === 'balanced') return 'low';
  if (effort === 'fast') return 'minimal';

  const direct = String(
    body.thinkingLevel ||
      (body.thinkingConfig as {thinkingLevel?: string} | undefined)?.thinkingLevel ||
      ''
  ).toLowerCase();
  if (direct === 'medium' || direct === 'high' || direct === 'low' || direct === 'minimal') {
    return direct as ServerThinkingLevel;
  }
  return 'minimal';
}

function resolveMaxRecipeTokens(thinkingLevel: ServerThinkingLevel): number {
  if (thinkingLevel === 'medium' || thinkingLevel === 'high') return 2600;
  if (thinkingLevel === 'low') return 2000;
  return 1800;
}

function buildRecipeInteractionConfig(
  model: RecipeModelId,
  thinkingLevel: ServerThinkingLevel,
  body: Record<string, unknown>
) {
  const langRule = buildServerLanguageRule(body);
  return {
    model,
    input: buildServerRecipePrompt(body),
    system_instruction: `${langRule}\n\nYou are KitchenAI. Output ONLY compact valid JSON matching the schema. Zero markdown fences or prose.`,
    generation_config: {
      thinking_level: thinkingLevel,
      max_output_tokens: resolveMaxRecipeTokens(thinkingLevel),
    },
    store: false,
    response_format: {
      type: 'text' as const,
      mime_type: 'application/json',
      schema: RECIPE_JSON_SCHEMA,
    },
  };
}

type NonStreamingInteractionParams = Parameters<GoogleGenAI['interactions']['create']>[0];

type NonStreamingInteraction = Extract<
  Awaited<ReturnType<GoogleGenAI['interactions']['create']>>,
  {output_text?: string}
>;

async function runInteractionWithFastLiteFallback(
  ai: GoogleGenAI,
  buildConfig: (model: 'gemini-helium' | 'gemini-3.5-flash-lite') => NonStreamingInteractionParams,
  validateText: (text: string) => boolean = (t) => t.trim().length > 0,
  timeoutMs = PROVIDER_TIMEOUT_MS
): Promise<{interaction: NonStreamingInteraction; modelUsed: 'gemini-helium' | 'gemini-3.5-flash-lite'}> {
  const startedAt = Date.now();
  const heliumPromise = (
    ai.interactions.create(buildConfig('gemini-helium')) as Promise<NonStreamingInteraction>
  ).then((interaction) => {
    if (!validateText(interaction.output_text || '')) {
      throw new Error('gemini-helium returned empty output');
    }
    return {interaction, modelUsed: 'gemini-helium' as const};
  });

  // Give Helium a short head-start; if it fails or stalls, run gemini-3.5-flash-lite inside the remaining 30s budget
  const headStartOutcome = await Promise.race([
    heliumPromise.then(
      (ok) => ({type: 'ok' as const, value: ok}),
      (err: unknown) => ({type: 'err' as const, err})
    ),
    new Promise<{type: 'timeout'}>((resolve) =>
      setTimeout(() => resolve({type: 'timeout'}), HELIUM_HEAD_START_MS)
    ),
  ]);

  if (headStartOutcome.type === 'ok') {
    return headStartOutcome.value;
  }

  const remainingMs = Math.max(4000, timeoutMs - (Date.now() - startedAt));
  const litePromise = (
    ai.interactions.create(buildConfig('gemini-3.5-flash-lite')) as Promise<NonStreamingInteraction>
  ).then((interaction) => {
    if (!validateText(interaction.output_text || '')) {
      throw new Error('gemini-3.5-flash-lite returned empty output');
    }
    return {interaction, modelUsed: 'gemini-3.5-flash-lite' as const};
  });

  if (headStartOutcome.type === 'err') {
    return withServerTimeout(litePromise, remainingMs);
  }

  // Helium is still pending after head start: race whichever finishes validly first within remaining 30s budget
  return withServerTimeout(Promise.any([heliumPromise, litePromise]), remainingMs);
}

async function runGeminiRecipeModel(
  model: RecipeModelId,
  thinkingLevel: ServerThinkingLevel,
  body: Record<string, unknown>
): Promise<string> {
  const ai = getAiClient();
  const interaction = await withServerTimeout(
    ai.interactions.create(buildRecipeInteractionConfig(model, thinkingLevel, body)),
    PROVIDER_TIMEOUT_MS
  );

  const rawText = (interaction.output_text || '').trim();
  if (!rawText) {
    throw new Error(`${model} returned empty output`);
  }
  return rawText;
}

// Tier 1 — Gemini Helium (fast primary free tier, minimal/low/medium thinking, optional SSE stream, 30s timeout)
app.post('/api/ai/generate-recipe/helium', async (req, res) => {
  const thinkingLevel = resolveServerThinkingLevel(req.body ?? {});
  const wantsStream =
    Boolean(req.body?.stream) ||
    String(req.headers.accept || '').includes('text/event-stream');

  if (!wantsStream) {
    try {
      const ai = getAiClient();
      const {interaction, modelUsed} = await runInteractionWithFastLiteFallback(
        ai,
        (model) => buildRecipeInteractionConfig(model, thinkingLevel, req.body ?? {})
      );
      res.json({
        rawText: (interaction.output_text || '').trim(),
        model: modelUsed,
        engine: modelUsed === 'gemini-helium' ? 'Helium' : 'Gemini 3 Flash Lite',
      });
    } catch (err) {
      const formatted = extractGenAiError(err, 'Gemini Helium timed out or returned empty output.');
      logRouteError('tier1-helium', formatted);
      res.status(formatted.status).json({error: formatted.message, retryable: true});
    }
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendEvent = (payload: Record<string, unknown>) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  sendEvent({stage: 'start', message: 'Chef is writing your recipe...'});

  let closed = false;
  let owner: 'helium' | 'lite' | null = null;
  let finished = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      closed = true;
    }
  });

  const ai = (() => {
    try {
      return getAiClient();
    } catch {
      return null;
    }
  })();

  if (!ai) {
    sendEvent({error: 'GEMINI_API_KEY is not configured.', status: 500, retryable: true});
    if (!res.writableEnded) res.end();
    return;
  }

  const streamSingleModel = async (
    model: 'gemini-helium' | 'gemini-3.5-flash-lite',
    onFirstChunk: () => boolean
  ): Promise<string> => {
    const stream = await ai.interactions.create({
      ...buildRecipeInteractionConfig(model, thinkingLevel, req.body ?? {}),
      stream: true,
    });
    let fullText = '';
    let claimed = false;
    let lastStage = 'start';
    for await (const event of stream) {
      if (closed || finished) break;
      if (
        event.event_type === 'step.delta' &&
        event.delta?.type === 'text' &&
        event.delta.text
      ) {
        if (!claimed) {
          claimed = true;
          if (!onFirstChunk()) {
            // Another model already claimed the stream
            break;
          }
        }
        fullText += event.delta.text;
        const len = fullText.length;
        if (len > 120 && lastStage === 'start') {
          lastStage = 'ingredients';
          sendEvent({stage: 'ingredients', chars: len, message: 'Chef is picking fresh ingredients...'});
        } else if (len > 420 && lastStage === 'ingredients') {
          lastStage = 'steps';
          sendEvent({stage: 'steps', chars: len, message: 'Chef is writing cooking steps...'});
        }
      }
    }
    return fullText.trim();
  };

  const hintTimer = setTimeout(() => {
    if (!closed && !finished && owner === null) {
      sendEvent({stage: 'preparing', message: 'Chef is picking fresh ingredients...'});
    }
  }, 2200);

  let triggerLite!: () => void;
  const liteTriggerPromise = new Promise<void>((resolve) => {
    triggerLite = resolve;
  });
  const headStartTimer = setTimeout(() => {
    if (!closed && !finished && owner === null) {
      triggerLite();
    }
  }, HELIUM_HEAD_START_MS);

  const heliumTask = streamSingleModel('gemini-helium', () => {
    if (owner === null) {
      owner = 'helium';
      clearTimeout(headStartTimer);
      return true;
    }
    return owner === 'helium';
  })
    .then((rawText) => {
      if (!rawText) throw new Error('gemini-helium returned empty stream');
      return {rawText, model: 'gemini-helium' as const};
    })
    .catch((err) => {
      if (owner === null) triggerLite();
      throw err;
    });

  const liteTask = liteTriggerPromise.then(async () => {
    if (closed || finished || owner === 'helium') {
      throw new Error('Helium already streaming');
    }
    return streamSingleModel('gemini-3.5-flash-lite', () => {
      if (owner === null) {
        owner = 'lite';
        return true;
      }
      return owner === 'lite';
    }).then((rawText) => {
      if (!rawText) throw new Error('gemini-3.5-flash-lite returned empty stream');
      return {rawText, model: 'gemini-3.5-flash-lite' as const};
    });
  });

  try {
    const winner = await withServerTimeout(
      Promise.any([heliumTask, liteTask]),
      PROVIDER_TIMEOUT_MS
    );
    finished = true;
    sendEvent({
      done: true,
      rawText: winner.rawText,
      model: winner.model,
      engine: winner.model === 'gemini-helium' ? 'Helium' : 'Gemini 3 Flash Lite',
    });
  } catch (err) {
    finished = true;
    const underlying = err instanceof AggregateError ? err.errors[err.errors.length - 1] ?? err : err;
    const formatted = extractGenAiError(underlying, 'Gemini recipe generation timed out.');
    logRouteError('tier1-helium-stream', formatted);
    sendEvent({error: formatted.message, status: formatted.status, retryable: true});
  } finally {
    clearTimeout(hintTimer);
    clearTimeout(headStartTimer);
    if (!res.writableEnded) res.end();
  }
});

// Tier 2 — Gemini 3 Flash Fallback (gemini-3.5-flash-lite -> gemini-3.8-flash -> gemini-3.6-flash; never gemini-3-pro-preview)
app.post('/api/ai/generate-recipe/gemini-flash', async (req, res) => {
  const thinkingLevel = resolveServerThinkingLevel(req.body ?? {});
  const attempts: Array<{model: RecipeModelId; thinking: ServerThinkingLevel}> = [
    {model: 'gemini-3.5-flash-lite', thinking: thinkingLevel},
    {model: 'gemini-3.8-flash', thinking: thinkingLevel},
    {model: 'gemini-3.6-flash', thinking: thinkingLevel},
  ];

  let lastFormatted: FormattedApiError = {status: 502, message: 'Gemini 3 Flash fallback unavailable.'};

  for (const attempt of attempts) {
    try {
      const rawText = await runGeminiRecipeModel(attempt.model, attempt.thinking, req.body ?? {});
      res.json({rawText, model: attempt.model, engine: 'Gemini 3 Flash'});
      return;
    } catch (err) {
      lastFormatted = extractGenAiError(err, `${attempt.model} unavailable.`);
      logRouteError(`tier2-${attempt.model}`, lastFormatted);
    }
  }

  res.status(lastFormatted.status).json({error: lastFormatted.message, retryable: true});
});

// Backwards-compatible unified endpoint (Tier 1 -> Tier 2 fast failover)
app.post('/api/ai/generate-recipe', async (req, res) => {
  try {
    const thinkingLevel = resolveServerThinkingLevel(req.body ?? {});
    const ai = getAiClient();
    const {interaction, modelUsed} = await runInteractionWithFastLiteFallback(
      ai,
      (model) => buildRecipeInteractionConfig(model, thinkingLevel, req.body ?? {})
    );
    res.json({
      rawText: (interaction.output_text || '').trim(),
      model: modelUsed,
      engine: modelUsed === 'gemini-helium' ? 'Helium' : 'Gemini 3 Flash',
    });
  } catch (err) {
    const formatted = extractGenAiError(err, 'Unable to generate recipe right now.');
    logRouteError('generate-recipe', formatted);
    res.status(formatted.status).json({error: formatted.message, retryable: true});
  }
});

// Shared helper: Cloud Qwen3-0.6B OpenAI-compatible endpoint (Ollama / vLLM, /no_think)
function resolveSafeCloudUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    const isHttps = parsed.protocol === 'https:';
    const isLocalHttp =
      parsed.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/i.test(parsed.hostname);
    if (!isHttps && !isLocalHttp) return null;
    if (parsed.pathname === '' || parsed.pathname === '/') {
      parsed.pathname = '/v1/chat/completions';
    }
    return parsed;
  } catch {
    return null;
  }
}

async function callServerCloudQwen(
  messages: Array<{role: string; content: string}>,
  maxTokens = 900,
  aiEffort = 'fast'
): Promise<{content: string; model: string} | null> {
  const urlRaw = process.env.QWEN_CLOUD_URL?.trim();
  if (!urlRaw) return null;
  const endpoint = resolveSafeCloudUrl(urlRaw);
  if (!endpoint) return null;

  const model = process.env.QWEN_CLOUD_MODEL?.trim() || 'qwen3:0.6b';
  const apiKey = process.env.QWEN_CLOUD_API_KEY?.trim();
  const allowThink = aiEffort === 'deep';
  const tokenCap = allowThink
    ? Math.max(maxTokens, 1600)
    : aiEffort === 'balanced'
    ? Math.max(maxTokens, 1200)
    : maxTokens;

  const normalizedMessages = messages.map((m, idx) => {
    if (idx !== messages.length - 1 || m.role !== 'user') return m;
    if (allowThink) {
      const stripped = m.content.startsWith('/no_think\n')
        ? m.content.slice(10)
        : m.content.startsWith('/no_think')
        ? m.content.slice(9)
        : m.content;
      return {...m, content: stripped};
    }
    return m.content.startsWith('/no_think') ? m : {...m, content: `/no_think\n${m.content}`};
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {'Content-Type': 'application/json'};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const upstream = await fetch(endpoint.toString(), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: normalizedMessages,
        max_tokens: tokenCap,
        temperature: 0.35,
      }),
      signal: controller.signal,
    });
    if (!upstream.ok) return null;
    const payload = (await upstream.json()) as {
      choices?: Array<{message?: {content?: string}; text?: string}>;
      response?: string;
    };
    const raw =
      payload.choices?.[0]?.message?.content ||
      payload.choices?.[0]?.text ||
      payload.response ||
      '';
    const cleanThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    const cleaned = stripJsonFences(cleanThink);
    return cleaned ? {content: cleaned, model} : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function callServerCloudflareText(
  prompt: string,
  maxTokens = 900
): Promise<string | null> {
  const cfUrlRaw = process.env.CLOUDFLARE_AI_URL?.trim();
  if (!cfUrlRaw) return null;
  let cfUrl: URL;
  try {
    cfUrl = new URL(cfUrlRaw);
    if (cfUrl.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const upstream = await fetch(cfUrl.toString(), {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({prompt, max_tokens: maxTokens}),
      signal: controller.signal,
    });
    if (!upstream.ok) return null;
    const payload = (await upstream.json()) as {
      rawText?: string;
      text?: string;
      response?: string;
      result?: {response?: string; text?: string};
    };
    const raw =
      payload.rawText ||
      payload.text ||
      payload.response ||
      payload.result?.response ||
      payload.result?.text ||
      '';
    return raw.trim() || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Fallback 2 — Cloud Qwen3-0.6B OpenAI-compatible Server Proxy (Ollama / vLLM, /no_think)
app.post('/api/ai/qwen-cloud', async (req, res) => {
  const urlRaw = process.env.QWEN_CLOUD_URL?.trim();
  if (!urlRaw) {
    res.json({configured: false, rawText: null});
    return;
  }

  const endpoint = resolveSafeCloudUrl(urlRaw);
  if (!endpoint) {
    res.status(500).json({error: 'Invalid QWEN_CLOUD_URL configuration.'});
    return;
  }

  const messages = Array.isArray(req.body?.messages) ? req.body.messages.slice(-6) : [];
  if (messages.length === 0) {
    res.status(400).json({error: 'Missing messages for Qwen3 Cloud request.'});
    return;
  }

  const model = process.env.QWEN_CLOUD_MODEL?.trim() || 'qwen3:0.6b';
  const apiKey = process.env.QWEN_CLOUD_API_KEY?.trim();
  const aiEffort = String(req.body?.aiEffort || '').toLowerCase();
  const allowThink = aiEffort === 'deep';
  const requestedMaxTokens = typeof req.body?.max_tokens === 'number' ? req.body.max_tokens : 900;
  const maxTokens = allowThink
    ? Math.max(requestedMaxTokens, 1600)
    : aiEffort === 'balanced'
    ? Math.max(requestedMaxTokens, 1200)
    : requestedMaxTokens;

  const normalizedMessages = messages.map((m: {role?: string; content?: string}, idx: number) => {
    const role = String(m?.role || 'user');
    const content = String(m?.content || '');
    if (idx !== messages.length - 1 || role !== 'user') return {role, content};
    if (allowThink) {
      const stripped = content.startsWith('/no_think\n')
        ? content.slice(10)
        : content.startsWith('/no_think')
        ? content.slice(9)
        : content;
      return {role, content: stripped};
    }
    return content.startsWith('/no_think') ? {role, content} : {role, content: `/no_think\n${content}`};
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {'Content-Type': 'application/json'};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const upstream = await fetch(endpoint.toString(), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: normalizedMessages,
        max_tokens: maxTokens,
        temperature: 0.35,
      }),
      signal: controller.signal,
    });
    if (!upstream.ok) {
      res.status(upstream.status).json({error: `Qwen3 Cloud HTTP ${upstream.status}`, retryable: true});
      return;
    }
    const payload = (await upstream.json()) as {
      choices?: Array<{message?: {content?: string}; text?: string}>;
      response?: string;
    };
    const raw =
      payload.choices?.[0]?.message?.content?.trim() ||
      payload.choices?.[0]?.text?.trim() ||
      payload.response?.trim() ||
      '';
    if (!raw) {
      res.status(502).json({error: 'Qwen3 Cloud returned empty output.', retryable: true});
      return;
    }
    const cleanThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    res.json({rawText: cleanThink, model, engine: 'Qwen3 Cloud'});
  } catch {
    res.status(504).json({error: 'Qwen3 Cloud timed out.', retryable: true});
  } finally {
    clearTimeout(timer);
  }
});

// Tier 3 — NVIDIA NIM OpenAI-compatible Server Proxy (developer key stays server-side only)
app.post('/api/ai/nvidia-nim', async (req, res) => {
  const apiKey = process.env.NVIDIA_NIM_API_KEY?.trim();
  if (!apiKey) {
    res.json({configured: false, rawText: null});
    return;
  }

  const rawModel = String(
    req.body?.model || process.env.NVIDIA_NIM_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b'
  ).trim();
  const safeModel = /^[a-zA-Z0-9._:/-]+$/.test(rawModel)
    ? rawModel
    : 'nvidia/nemotron-3.5-lightning-30b-a3b';
  const messages = Array.isArray(req.body?.messages) ? req.body.messages.slice(-6) : [];
  if (messages.length === 0) {
    res.status(400).json({error: 'Missing messages for NVIDIA NIM request.'});
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const upstream = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: safeModel,
        messages,
        max_tokens: 900,
        temperature: 0.35,
      }),
      signal: controller.signal,
    });

    if (!upstream.ok) {
      console.warn(`[tier3-nvidia-nim] HTTP ${upstream.status}`);
      res.status(upstream.status).json({error: 'NVIDIA NIM upstream failed.', retryable: true});
      return;
    }

    const payload = (await upstream.json()) as {
      choices?: Array<{message?: {content?: string}}>;
    };
    const content = payload.choices?.[0]?.message?.content?.trim() || '';
    if (!content) {
      res.status(502).json({error: 'NVIDIA NIM returned empty output.', retryable: true});
      return;
    }
    res.json({rawText: content, model: safeModel, engine: 'NVIDIA NIM'});
  } catch {
    console.warn('[tier3-nvidia-nim] Timeout or network failure');
    res.status(504).json({error: 'NVIDIA NIM timed out.', retryable: true});
  } finally {
    clearTimeout(timer);
  }
});

// Fallback 3 — Cloudflare Workers AI Optional Proxy (zero keys exposed to browser)
app.post('/api/ai/cloudflare', async (req, res) => {
  const cfUrlRaw = process.env.CLOUDFLARE_AI_URL?.trim();
  if (!cfUrlRaw) {
    res.json({configured: false, rawText: null});
    return;
  }

  let cfUrl: URL;
  try {
    cfUrl = new URL(cfUrlRaw);
    if (cfUrl.protocol !== 'https:') throw new Error('HTTPS required');
  } catch {
    res.status(500).json({error: 'Invalid CLOUDFLARE_AI_URL configuration.'});
    return;
  }

  const prompt = String(req.body?.prompt || '').slice(0, 2500);
  if (!prompt) {
    res.status(400).json({error: 'Missing prompt.'});
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const upstream = await fetch(cfUrl.toString(), {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({prompt, max_tokens: 900}),
      signal: controller.signal,
    });
    if (!upstream.ok) {
      console.warn(`[tier4-cloudflare] HTTP ${upstream.status}`);
      res.status(upstream.status).json({error: 'Cloudflare AI upstream failed.', retryable: true});
      return;
    }
    const payload = await upstream.json();
    res.json(payload);
  } catch {
    console.warn('[tier4-cloudflare] Timeout or network failure');
    res.status(504).json({error: 'Cloudflare AI timed out.', retryable: true});
  } finally {
    clearTimeout(timer);
  }
});

// 2. Fast UI Dictionary Translation (Helium + fast Flash Lite failover)
app.post('/api/ai/translate-ui', async (req, res) => {
  try {
    const ai = getAiClient();
    const {languageName, labels} = req.body ?? {};
    if (!languageName || !labels || typeof labels !== 'object') {
      res.status(400).json({error: 'Missing languageName or labels'});
      return;
    }

    const langRule = buildServerLanguageRule(req.body ?? {});
    const {interaction} = await runInteractionWithFastLiteFallback(ai, (model) => ({
      model,
      system_instruction: langRule,
      input: `Translate every string value in this compact cooking app UI dictionary into natural, friendly ${languageName}. Keep all JSON keys exact and untouched.\n${JSON.stringify(labels)}`,
      generation_config: {thinking_level: 'minimal'},
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
      },
    }));

    const translated = parseJsonObjectSafe<Record<string, string>>(interaction.output_text || '{}');
    res.json({labels: translated});
  } catch (err) {
    const formatted = extractGenAiError(err, 'Translation unavailable.');
    logRouteError('translate-ui', formatted);
    res.status(formatted.status).json({error: formatted.message});
  }
});

// 2b. Optional Cloudflare Workers AI FLUX.1-schnell Image Proxy (zero exposed frontend keys)
app.post('/api/ai/cloudflare-image', async (req, res) => {
  const cfImageUrlRaw = process.env.CLOUDFLARE_IMAGE_URL?.trim();
  if (!cfImageUrlRaw) {
    res.json({configured: false, imageBase64: null});
    return;
  }

  let cfImageUrl: URL;
  try {
    cfImageUrl = new URL(cfImageUrlRaw);
    if (cfImageUrl.protocol !== 'https:') throw new Error('HTTPS required');
  } catch {
    res.status(500).json({error: 'Invalid CLOUDFLARE_IMAGE_URL configuration.'});
    return;
  }

  const prompt = String(req.body?.prompt || '').slice(0, 600);
  if (!prompt) {
    res.status(400).json({error: 'Missing image prompt.'});
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const upstream = await fetch(cfImageUrl.toString(), {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        prompt,
        model: '@cf/black-forest-labs/flux-1-schnell',
      }),
      signal: controller.signal,
    });
    if (!upstream.ok) {
      res.json({configured: false, imageBase64: null});
      return;
    }
    const contentType = upstream.headers.get('content-type') || '';
    if (contentType.startsWith('image/')) {
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.json({
        configured: true,
        imageBase64: buf.toString('base64'),
        mimeType: contentType,
      });
      return;
    }
    const payload = await upstream.json();
    res.json({configured: true, ...payload});
  } catch {
    res.json({configured: false, imageBase64: null});
  } finally {
    clearTimeout(timer);
  }
});

// 2c. 30-Day Cooking Course Lesson Translation into any of 150+ Languages (single server-side key)
app.post('/api/ai/translate-course', async (req, res) => {
  try {
    const ai = getAiClient();
    const {languageName, lesson} = req.body ?? {};
    if (!languageName || !lesson || typeof lesson !== 'object') {
      res.status(400).json({error: 'Missing languageName or lesson'});
      return;
    }

    const langRule = buildServerLanguageRule(req.body ?? {});
    const {interaction} = await runInteractionWithFastLiteFallback(ai, (model) => ({
      model,
      system_instruction: langRule,
      input: `Translate this beginner cooking lesson JSON into natural, warm, easy-to-follow ${languageName}. Preserve exact JSON keys and array lengths.\n${JSON.stringify(lesson)}`,
      generation_config: {thinking_level: 'minimal'},
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
      },
    }));

    const parsed = parseJsonObjectSafe<Record<string, unknown>>(interaction.output_text || '{}');
    res.json({lesson: parsed});
  } catch (err) {
    const formatted = extractGenAiError(err, 'Lesson translation unavailable.');
    logRouteError('translate-course', formatted);
    res.status(formatted.status).json({error: formatted.message});
  }
});

// ---------------------------------------------------------------------------
// 3. 2-Level Free-Tier Failover + Live API Key & Model Health Checker
//    Strictly 1 API key per provider, rotating across ALL free models per key.
//    No OpenRouter. Shared secrets stay server-side only (never logged/returned).
// ---------------------------------------------------------------------------
type RouterProviderId = 'cerebras' | 'gemini' | 'groq' | 'workers-ai';
type RouterHealthStatus =
  | 'OK'
  | 'INVALID_KEY'
  | 'RATE_LIMITED'
  | 'MODEL_UNAVAILABLE'
  | 'TIMEOUT'
  | 'ERROR'
  | 'NOT_CONFIGURED';

interface RouterHealthResult {
  provider: RouterProviderId;
  model: string;
  status: RouterHealthStatus;
  httpStatus?: number;
  latencyMs?: number;
  retryAfterSeconds?: number;
  message?: string;
}

const ROUTER_CEREBRAS_MODELS = ['qwen-3.8-27b', 'inkling-2-small', 'gpt-oss-120b'] as const;
const ROUTER_GEMINI_MODELS = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
] as const;
const ROUTER_GROQ_MODELS = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b',
] as const;
const ROUTER_WORKERS_AI_MODELS = ['@cf/meta/llama-3.1-8b-instruct', '@cf/meta/m2m100-1.2b'] as const;

const ROUTER_TOTAL_MODELS =
  ROUTER_CEREBRAS_MODELS.length +
  ROUTER_GEMINI_MODELS.length +
  ROUTER_GROQ_MODELS.length +
  ROUTER_WORKERS_AI_MODELS.length;

const modelCooldownMap = new Map<string, number>();
const chatIpRateBuckets = new Map<string, number[]>();
const chatPromptCache = new Map<
  string,
  {value: {text: string; providerUsed: string; modelUsed: string; triedCount: number}; expiresAt: number}
>();
let serverLastVerifyAt = 0;
let serverVerifiedState: {
  verifiedAt: string;
  results: RouterHealthResult[];
  unavailableModels: Record<string, boolean>;
  invalidProviders: Record<string, boolean>;
} | null = null;

function constantTimeTokenMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getConfiguredFlags() {
  return {
    GEMINI_API_KEY: Boolean(process.env.GEMINI_API_KEY?.trim()),
    CEREBRAS_API_KEY: Boolean(process.env.CEREBRAS_API_KEY?.trim()),
    GROQ_API_KEY: Boolean(process.env.GROQ_API_KEY?.trim()),
    AI: Boolean(process.env.CLOUDFLARE_AI_URL?.trim() || process.env.CLOUDFLARE_TRANSLATE_URL?.trim()),
    CLOUDFLARE_AI_URL: Boolean(process.env.CLOUDFLARE_AI_URL?.trim()),
    NVIDIA_NIM_API_KEY: Boolean(process.env.NVIDIA_NIM_API_KEY?.trim()),
    QWEN_CLOUD_URL: Boolean(process.env.QWEN_CLOUD_URL?.trim()),
  };
}

function parseRetryAfter(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const num = Number(headerVal.trim());
  if (Number.isFinite(num) && num > 0) return Math.min(Math.ceil(num), 3600);
  const ts = Date.parse(headerVal);
  if (!Number.isNaN(ts)) {
    const sec = Math.ceil((ts - Date.now()) / 1000);
    return sec > 0 ? Math.min(sec, 3600) : undefined;
  }
  return undefined;
}

function markModelCooldown(provider: string, model: string, retryAfterSec?: number): void {
  const ms = retryAfterSec && retryAfterSec > 0 ? retryAfterSec * 1000 : 60_000;
  modelCooldownMap.set(`${provider}:${model}`, Date.now() + ms);
}

function isModelCoolingDown(provider: string, model: string): boolean {
  const key = `${provider}:${model}`;
  const exp = modelCooldownMap.get(key);
  if (!exp) return false;
  if (Date.now() >= exp) {
    modelCooldownMap.delete(key);
    return false;
  }
  return true;
}

function checkChatIpLimit(req: express.Request): {allowed: boolean; retryAfterSeconds: number} {
  const ip = String(req.ip || req.socket.remoteAddress || 'unknown');
  const now = Date.now();
  const windowMs = 60_000;
  const maxCalls = 10;
  const history = (chatIpRateBuckets.get(ip) ?? []).filter((t) => now - t < windowMs);
  if (history.length >= maxCalls) {
    const oldest = history[0] ?? now;
    return {allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000))};
  }
  history.push(now);
  chatIpRateBuckets.set(ip, history);
  return {allowed: true, retryAfterSeconds: 0};
}

function getCerebrasTokenBudget(effort: string): number {
  if (effort === 'deep') return 2048;
  if (effort === 'balanced') return 1200;
  return 600;
}

function getServerProviderOrder(languageCode: string, effort: string): RouterProviderId[] {
  const lang = String(languageCode || 'en').toLowerCase().trim();
  const multilingualOrDeep =
    effort === 'deep' ||
    lang.startsWith('ta') ||
    lang.startsWith('si') ||
    (lang !== 'en' && !lang.startsWith('en-'));
  return multilingualOrDeep
    ? ['gemini', 'cerebras', 'groq', 'workers-ai']
    : ['cerebras', 'gemini', 'groq', 'workers-ai'];
}

interface RouterCallOutcome {
  ok: boolean;
  text?: string;
  status: RouterHealthStatus;
  httpStatus?: number;
  retryAfterSeconds?: number;
  errorMessage?: string;
  latencyMs: number;
}

async function callServerOpenAIProvider(params: {
  url: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  maxCompletionTokens?: number;
  maxTokens?: number;
  timeoutMs: number;
}): Promise<RouterCallOutcome> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);
  try {
    const body: Record<string, unknown> = {
      model: params.model,
      messages: [
        ...(params.systemPrompt ? [{role: 'system', content: params.systemPrompt}] : []),
        {role: 'user', content: params.userPrompt},
      ],
    };
    if (typeof params.maxCompletionTokens === 'number') {
      body.max_completion_tokens = params.maxCompletionTokens;
    } else if (typeof params.maxTokens === 'number') {
      body.max_tokens = params.maxTokens;
    }
    const res = await fetch(params.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const latencyMs = Date.now() - started;

    if (res.status === 401 || res.status === 403) {
      return {ok: false, status: 'INVALID_KEY', httpStatus: res.status, errorMessage: `HTTP ${res.status} invalid key`, latencyMs};
    }
    if (res.status === 429) {
      const retryAfterSeconds = parseRetryAfter(res.headers.get('retry-after')) ?? 60;
      return {ok: false, status: 'RATE_LIMITED', httpStatus: 429, retryAfterSeconds, errorMessage: `Rate limited (${retryAfterSeconds}s)`, latencyMs};
    }
    if (res.status === 404) {
      return {ok: false, status: 'MODEL_UNAVAILABLE', httpStatus: 404, errorMessage: 'Model not found (HTTP 404)', latencyMs};
    }
    if (!res.ok) {
      let detail = '';
      try {
        const errJson = (await res.json()) as {error?: {message?: string} | string};
        detail = typeof errJson?.error === 'string' ? errJson.error : errJson?.error?.message || '';
      } catch {
        // ignore parse failure
      }
      const msg = detail ? `HTTP ${res.status}: ${detail.slice(0, 100)}` : `HTTP ${res.status}`;
      return {
        ok: false,
        status: res.status >= 400 && res.status < 500 && /deprecat|not.?found|does not exist/i.test(msg) ? 'MODEL_UNAVAILABLE' : 'ERROR',
        httpStatus: res.status,
        errorMessage: msg,
        latencyMs,
      };
    }
    const data = (await res.json()) as {choices?: Array<{message?: {content?: string}; text?: string}>};
    const raw = data.choices?.[0]?.message?.content || data.choices?.[0]?.text || '';
    const text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    if (!text) {
      return {ok: false, status: 'ERROR', httpStatus: 200, errorMessage: 'Empty model output', latencyMs};
    }
    return {ok: true, text, status: 'OK', httpStatus: 200, latencyMs};
  } catch (err) {
    const latencyMs = Date.now() - started;
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: isAbort ? 'TIMEOUT' : 'ERROR',
      errorMessage: isAbort ? `Timeout after ${Math.round(params.timeoutMs / 1000)}s` : 'Network error',
      latencyMs,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function callServerGeminiSingleModel(params: {
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  thinkingLevel?: 'minimal' | 'low' | 'medium';
  maxOutputTokens?: number;
  timeoutMs: number;
}): Promise<RouterCallOutcome> {
  const started = Date.now();
  try {
    const ai = new GoogleGenAI({
      apiKey: params.apiKey,
      httpOptions: {headers: {'User-Agent': 'aistudio-build'}},
    });
    const generationConfig: Record<string, unknown> = {};
    if (params.thinkingLevel) {
      // minimal is supported on gemini-helium & gemini-3.5-flash-lite; avoid on gemini-4-hydrogen
      if (
        params.thinkingLevel === 'minimal' &&
        params.model !== 'gemini-helium' &&
        params.model !== 'gemini-3.5-flash-lite'
      ) {
        generationConfig.thinking_level = 'low';
      } else {
        generationConfig.thinking_level = params.thinkingLevel;
      }
    }
    if (typeof params.maxOutputTokens === 'number') {
      generationConfig.max_output_tokens = params.maxOutputTokens;
    }

    const interaction = await withServerTimeout(
      ai.interactions.create({
        model: params.model,
        input: params.userPrompt,
        ...(params.systemPrompt ? {system_instruction: params.systemPrompt} : {}),
        ...(Object.keys(generationConfig).length > 0 ? {generation_config: generationConfig} : {}),
        store: false,
      }),
      params.timeoutMs
    );
    const text = (interaction.output_text || '').trim();
    const latencyMs = Date.now() - started;
    if (!text) {
      return {ok: false, status: 'ERROR', httpStatus: 200, errorMessage: 'Empty model output', latencyMs};
    }
    return {ok: true, text, status: 'OK', httpStatus: 200, latencyMs};
  } catch (err) {
    const latencyMs = Date.now() - started;
    const formatted = extractGenAiError(err, 'Gemini model error');
    if (formatted.status === 401 || formatted.status === 403 || formatted.code === 'API_KEY_INVALID') {
      return {ok: false, status: 'INVALID_KEY', httpStatus: formatted.status, errorMessage: formatted.message, latencyMs};
    }
    if (formatted.status === 429) {
      return {ok: false, status: 'RATE_LIMITED', httpStatus: 429, retryAfterSeconds: 60, errorMessage: formatted.message, latencyMs};
    }
    if (formatted.status === 404) {
      return {ok: false, status: 'MODEL_UNAVAILABLE', httpStatus: 404, errorMessage: formatted.message, latencyMs};
    }
    if (formatted.code === 'TIMEOUT' || formatted.status === 504) {
      return {ok: false, status: 'TIMEOUT', httpStatus: 504, errorMessage: formatted.message, latencyMs};
    }
    return {ok: false, status: 'ERROR', httpStatus: formatted.status, errorMessage: formatted.message, latencyMs};
  }
}

async function verifyServerProviderPool(
  provider: RouterProviderId,
  overrideApiKey?: string
): Promise<RouterHealthResult[]> {
  const results: RouterHealthResult[] = [];
  if (provider === 'workers-ai') {
    const hasAi = Boolean(process.env.CLOUDFLARE_AI_URL?.trim() || process.env.CLOUDFLARE_TRANSLATE_URL?.trim());
    for (const model of ROUTER_WORKERS_AI_MODELS) {
      if (!hasAi) {
        results.push({provider, model, status: 'NOT_CONFIGURED', message: 'Not configured (Workers AI URL/binding unset)'});
        continue;
      }
      const started = Date.now();
      const text = await callServerCloudflareText('Reply with OK', 5);
      const latencyMs = Date.now() - started;
      results.push({
        provider,
        model,
        status: text ? 'OK' : 'ERROR',
        httpStatus: text ? 200 : 502,
        latencyMs,
        message: text ? 'Working' : 'Workers AI proxy returned empty/error',
      });
    }
    return results;
  }

  const apiKey =
    overrideApiKey?.trim() ||
    (provider === 'cerebras'
      ? process.env.CEREBRAS_API_KEY?.trim()
      : provider === 'gemini'
      ? process.env.GEMINI_API_KEY?.trim()
      : process.env.GROQ_API_KEY?.trim()) ||
    '';

  const models =
    provider === 'cerebras'
      ? ROUTER_CEREBRAS_MODELS
      : provider === 'gemini'
      ? ROUTER_GEMINI_MODELS
      : ROUTER_GROQ_MODELS;

  if (!apiKey) {
    for (const model of models) {
      results.push({provider, model, status: 'NOT_CONFIGURED', message: 'Key not configured'});
    }
    return results;
  }

  let keyInvalid = false;
  for (const model of models) {
    if (keyInvalid) {
      results.push({provider, model, status: 'INVALID_KEY', message: 'Skipped (provider key invalid)'});
      continue;
    }

    let outcome: RouterCallOutcome;
    if (provider === 'cerebras') {
      outcome = await callServerOpenAIProvider({
        url: 'https://api.cerebras.ai/v1/chat/completions',
        apiKey,
        model,
        systemPrompt: '',
        userPrompt: 'Reply with OK',
        maxCompletionTokens: 5,
        timeoutMs: 8000,
      });
    } else if (provider === 'groq') {
      outcome = await callServerOpenAIProvider({
        url: 'https://api.groq.com/openai/v1/chat/completions',
        apiKey,
        model,
        systemPrompt: '',
        userPrompt: 'Reply with OK',
        maxTokens: 5,
        timeoutMs: 8000,
      });
    } else {
      outcome = await callServerGeminiSingleModel({
        apiKey,
        model,
        systemPrompt: '',
        userPrompt: 'Reply with OK',
        thinkingLevel: 'minimal',
        maxOutputTokens: model === 'gemini-helium' || model === 'gemini-3.5-flash-lite' ? 16 : 64,
        timeoutMs: 8000,
      });
    }

    if (outcome.status === 'INVALID_KEY') {
      keyInvalid = true;
    } else if (outcome.status === 'RATE_LIMITED' && !overrideApiKey) {
      markModelCooldown(provider, model, outcome.retryAfterSeconds);
    }

    results.push({
      provider,
      model,
      status: outcome.status,
      httpStatus: outcome.httpStatus,
      latencyMs: outcome.latencyMs,
      retryAfterSeconds: outcome.retryAfterSeconds,
      message: outcome.ok ? 'Working' : outcome.errorMessage,
    });
  }
  return results;
}

// GET /api/health/providers — boolean secret availability ONLY (never returns values)
app.get('/api/health/providers', (_req, res) => {
  res.json({
    ok: true,
    configured: getConfiguredFlags(),
    verifiedAt: serverVerifiedState?.verifiedAt ?? null,
    results: serverVerifiedState?.results ?? [],
    readyCount: serverVerifiedState
      ? serverVerifiedState.results.filter((r) => r.status === 'OK').length
      : 0,
    totalCount: ROUTER_TOTAL_MODELS,
  });
});

// POST /api/health/verify — live ping across every model in each configured single key (1/min throttle)
app.post('/api/health/verify', async (req, res) => {
  const adminToken = process.env.ADMIN_VERIFY_TOKEN?.trim();
  if (adminToken) {
    const provided = String(req.headers['x-admin-token'] || '');
    if (!provided || !constantTimeTokenMatch(provided, adminToken)) {
      res.status(401).json({error: 'Unauthorized verification token.'});
      return;
    }
  }

  const now = Date.now();
  if (serverLastVerifyAt > 0 && now - serverLastVerifyAt < 60_000 && serverVerifiedState) {
    const retryAfterSeconds = Math.ceil((60_000 - (now - serverLastVerifyAt)) / 1000);
    res.json({
      throttled: true,
      retryAfterSeconds,
      configured: getConfiguredFlags(),
      verifiedAt: serverVerifiedState.verifiedAt,
      results: serverVerifiedState.results,
      readyCount: serverVerifiedState.results.filter((r) => r.status === 'OK').length,
      totalCount: ROUTER_TOTAL_MODELS,
    });
    return;
  }

  serverLastVerifyAt = now;
  const [cerebrasRes, geminiRes, groqRes, workersRes] = await Promise.all([
    verifyServerProviderPool('cerebras'),
    verifyServerProviderPool('gemini'),
    verifyServerProviderPool('groq'),
    verifyServerProviderPool('workers-ai'),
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

  serverVerifiedState = {
    verifiedAt: new Date().toISOString(),
    results: allResults,
    unavailableModels,
    invalidProviders,
  };

  res.json({
    configured: getConfiguredFlags(),
    verifiedAt: serverVerifiedState.verifiedAt,
    results: allResults,
    readyCount: allResults.filter((r) => r.status === 'OK').length,
    totalCount: ROUTER_TOTAL_MODELS,
  });
});

// POST /api/ai/test-byok — stateless single-key verification (never logged or stored)
app.post('/api/ai/test-byok', async (req, res) => {
  const rate = checkChatIpLimit(req);
  if (!rate.allowed) {
    res.status(429).json({error: 'Rate limit exceeded. Try again shortly.', retryAfterSeconds: rate.retryAfterSeconds});
    return;
  }

  const provider = String(req.body?.provider || '');
  const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
  if (provider !== 'cerebras' && provider !== 'gemini' && provider !== 'groq') {
    res.status(400).json({error: 'Unsupported provider.'});
    return;
  }
  if (!apiKey || apiKey.length < 8 || apiKey.length > 512) {
    res.status(400).json({error: 'Please enter a valid API key.'});
    return;
  }

  const results = await verifyServerProviderPool(provider, apiKey);
  res.json({
    provider,
    verifiedAt: new Date().toISOString(),
    results,
    readyCount: results.filter((r) => r.status === 'OK').length,
    totalCount: results.length,
  });
});

// Multi-turn Kitchen Chef Chat with 2-level Free-Tier Failover
// Fast: Cerebras -> Gemini -> Groq -> Fallback Proxies (Qwen3 / Cloudflare AI / NVIDIA NIM)
// Tamil / Sinhala / Multilingual / Deep Chef: Gemini -> Cerebras -> Groq -> Fallback Proxies
app.post('/api/ai/chat', async (req, res) => {
  const rate = checkChatIpLimit(req);
  if (!rate.allowed) {
    res.status(429).json({error: 'Rate limit exceeded (10 AI calls/minute).', retryAfterSeconds: rate.retryAfterSeconds});
    return;
  }

  const {messages = [], countryName = 'Sri Lanka', languageCode = 'en', prompt: rawPrompt} = req.body ?? {};
  const lastMessages = Array.isArray(messages) ? messages.slice(-10) : [];
  const transcript = (
    typeof rawPrompt === 'string' && rawPrompt.trim()
      ? rawPrompt.trim()
      : lastMessages
          .map((m: {role?: string; text?: string; content?: string}) => `${m.role === 'user' ? 'Cook' : 'Chef'}: ${m.text || m.content || ''}`)
          .join('\n')
  ).slice(0, 3500);

  const langRule = buildServerLanguageRule(req.body ?? {});
  const systemPrompt = `${langRule}\n\nYou are KitchenAI Chef, a warm, crisp cooking companion helping a home cook in ${countryName}. Reply concisely (2–4 short sentences or tight bullet steps). Always give safe food-handling advice for meat/poultry (74°C / 165°F). Suggest affordable local substitutions when relevant.`;

  const effort = String(req.body?.aiEffort || 'fast').toLowerCase();
  const thinkingLevel: 'minimal' | 'low' | 'medium' =
    effort === 'deep' ? 'medium' : effort === 'balanced' ? 'low' : 'minimal';
  const queryText = transcript || 'Give me one quick weeknight dinner tip.';

  const byokCerebras = String(req.headers['x-byok-cerebras'] || '').trim();
  const byokGemini = String(req.headers['x-byok-gemini'] || '').trim();
  const byokGroq = String(req.headers['x-byok-groq'] || '').trim();
  const hasByok = Boolean(byokCerebras || byokGemini || byokGroq);

  // 10-minute prompt cache (normalized language + effort + query hash)
  const normalizedKey = crypto
    .createHash('sha256')
    .update(`${String(languageCode).toLowerCase()}|${effort}|${queryText.toLowerCase().replace(/\s+/g, ' ').trim()}`)
    .digest('hex');

  if (!hasByok) {
    const cached = chatPromptCache.get(normalizedKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({
        reply: cached.value.text,
        text: cached.value.text,
        providerUsed: cached.value.providerUsed,
        modelUsed: cached.value.modelUsed,
        cached: true,
        triedCount: 0,
        sources: [],
      });
      return;
    }
    if (cached) chatPromptCache.delete(normalizedKey);
  }

  const writeCache = (text: string, providerUsed: string, modelUsed: string, triedCount: number) => {
    if (hasByok) return;
    if (chatPromptCache.size >= 100) {
      const oldest = chatPromptCache.keys().next().value;
      if (oldest) chatPromptCache.delete(oldest);
    }
    chatPromptCache.set(normalizedKey, {
      value: {text, providerUsed, modelUsed, triedCount},
      expiresAt: Date.now() + 600_000,
    });
  };

  const providerOrder = getServerProviderOrder(String(languageCode), effort);
  const providerKeys: Record<'cerebras' | 'gemini' | 'groq', string> = {
    cerebras: byokCerebras || process.env.CEREBRAS_API_KEY?.trim() || '',
    gemini: byokGemini || process.env.GEMINI_API_KEY?.trim() || '',
    groq: byokGroq || process.env.GROQ_API_KEY?.trim() || '',
  };

  let triedCount = 0;
  let lastError = 'No AI providers configured.';

  for (const provider of providerOrder) {
    const usingByok =
      (provider === 'cerebras' && Boolean(byokCerebras)) ||
      (provider === 'gemini' && Boolean(byokGemini)) ||
      (provider === 'groq' && Boolean(byokGroq));

    if (!usingByok && serverVerifiedState?.invalidProviders?.[provider]) continue;

    if (provider === 'workers-ai') {
      const qwenReply = await callServerCloudQwen(
        [
          {role: 'system', content: systemPrompt},
          {role: 'user', content: queryText},
        ],
        effort === 'deep' ? 1000 : 600,
        effort
      );
      if (qwenReply) {
        triedCount++;
        writeCache(qwenReply.content, 'qwen-cloud', qwenReply.model, triedCount);
        res.json({
          reply: qwenReply.content,
          text: qwenReply.content,
          providerUsed: 'qwen-cloud',
          modelUsed: qwenReply.model,
          cached: false,
          triedCount,
          sources: [],
        });
        return;
      }

      const cfReply = await callServerCloudflareText(`${systemPrompt}\n\n${queryText}`, 600);
      if (cfReply) {
        triedCount++;
        writeCache(cfReply, 'workers-ai', 'cloudflare-workers-ai', triedCount);
        res.json({
          reply: cfReply,
          text: cfReply,
          providerUsed: 'workers-ai',
          modelUsed: 'cloudflare-workers-ai',
          cached: false,
          triedCount,
          sources: [],
        });
        return;
      }
      continue;
    }

    const apiKey = providerKeys[provider];
    if (!apiKey) continue;

    const models =
      provider === 'cerebras'
        ? ROUTER_CEREBRAS_MODELS
        : provider === 'gemini'
        ? ROUTER_GEMINI_MODELS
        : ROUTER_GROQ_MODELS;

    for (const model of models) {
      if (!usingByok && serverVerifiedState?.unavailableModels?.[`${provider}:${model}`]) continue;
      if (isModelCoolingDown(provider, model)) continue;

      triedCount++;
      let outcome: RouterCallOutcome;
      if (provider === 'cerebras') {
        outcome = await callServerOpenAIProvider({
          url: 'https://api.cerebras.ai/v1/chat/completions',
          apiKey,
          model,
          systemPrompt,
          userPrompt: queryText,
          maxCompletionTokens: getCerebrasTokenBudget(effort),
          timeoutMs: 20_000,
        });
      } else if (provider === 'groq') {
        outcome = await callServerOpenAIProvider({
          url: 'https://api.groq.com/openai/v1/chat/completions',
          apiKey,
          model,
          systemPrompt,
          userPrompt: queryText,
          maxTokens: effort === 'deep' ? 1600 : effort === 'balanced' ? 1000 : 600,
          timeoutMs: 20_000,
        });
      } else {
        outcome = await callServerGeminiSingleModel({
          apiKey,
          model,
          systemPrompt,
          userPrompt: queryText,
          thinkingLevel,
          timeoutMs: 20_000,
        });
      }

      if (outcome.ok && outcome.text) {
        writeCache(outcome.text, provider, model, triedCount);
        res.json({
          reply: outcome.text,
          text: outcome.text,
          providerUsed: provider,
          modelUsed: model,
          cached: false,
          triedCount,
          sources: [],
        });
        return;
      }

      lastError = `${provider}:${model} (${outcome.errorMessage || outcome.status})`;
      if (outcome.status === 'INVALID_KEY') break;
      if (
        outcome.status === 'RATE_LIMITED' ||
        (outcome.httpStatus && outcome.httpStatus >= 500) ||
        outcome.status === 'TIMEOUT'
      ) {
        markModelCooldown(provider, model, outcome.retryAfterSeconds);
      }
    }
  }

  // Final optional NVIDIA NIM server proxy fallback
  const nimKey = process.env.NVIDIA_NIM_API_KEY?.trim();
  if (nimKey) {
    const nimModel = process.env.NVIDIA_NIM_MODEL?.trim() || 'nvidia/nemotron-3.5-lightning-30b-a3b';
    triedCount++;
    const nimOutcome = await callServerOpenAIProvider({
      url: 'https://integrate.api.nvidia.com/v1/chat/completions',
      apiKey: nimKey,
      model: nimModel,
      systemPrompt,
      userPrompt: queryText,
      maxTokens: 700,
      timeoutMs: 20_000,
    });
    if (nimOutcome.ok && nimOutcome.text) {
      writeCache(nimOutcome.text, 'nvidia-nim', nimModel, triedCount);
      res.json({
        reply: nimOutcome.text,
        text: nimOutcome.text,
        providerUsed: 'nvidia-nim',
        modelUsed: nimModel,
        cached: false,
        triedCount,
        sources: [],
      });
      return;
    }
  }

  res.status(triedCount === 0 ? 503 : 502).json({
    error: lastError,
    triedCount,
  });
});

// 4. Text-to-Speech Step Read-Aloud (gemini-3.8-flash-lite-tts on v1beta, 30s timeout)
app.post('/api/ai/tts', async (req, res) => {
  try {
    const client = audioAi ?? getAiClient('v1beta');
    const {text = '', languageCode = 'en-US'} = req.body ?? {};
    const cleanText = String(text).trim().slice(0, 500);
    if (!cleanText) {
      res.status(400).json({error: 'Missing text to speak'});
      return;
    }

    const interaction = await withServerTimeout(
      client.interactions.create({
        model: 'gemini-3.8-flash-lite-tts',
        input: [
          {
            type: 'text',
            text: cleanText,
            annotations: [
              {
                type: 'speech_metadata',
                style: 'Warm, clear, unhurried home-cooking instructor guiding someone with wet hands at the stove.',
              },
            ],
          },
        ],
        response_format: {type: 'audio'},
        generation_config: {
          speech_config: [
            {
              language:
                typeof languageCode === 'string' && languageCode.trim().length >= 2
                  ? languageCode.trim()
                  : 'en-US',
              voice: 'Kore',
            },
          ],
        },
        store: false,
      }),
      PROVIDER_TIMEOUT_MS
    );

    const audio = interaction.output_audio;
    if (!audio?.data) {
      res.status(502).json({error: 'No audio returned from TTS model.'});
      return;
    }

    res.json({
      audioBase64: audio.data,
      mimeType: audio.mime_type || 'audio/wav',
    });
  } catch (err) {
    const formatted = extractGenAiError(err, 'Voice playback unavailable.');
    logRouteError('tts', formatted);
    res.status(formatted.status).json({error: formatted.message});
  }
});

// 5. Semantic Recipe Search & Match (gemini-embedding-2 cosine similarity)
function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

app.post('/api/ai/semantic-match', async (req, res) => {
  try {
    const ai = getAiClient();
    const {query = '', items = []} = req.body ?? {};
    const cleanQuery = String(query).trim();
    if (!cleanQuery || !Array.isArray(items) || items.length === 0) {
      res.status(400).json({error: 'Missing query or items'});
      return;
    }

    const cappedItems = items.slice(0, 25) as Array<{id: string; text: string}>;

    // gemini-embedding-2 treats an array `contents` as one multimodal input, so embed each entry separately.
    const embedOne = async (text: string): Promise<number[]> => {
      const r = await ai.models.embedContent({
        model: 'gemini-embedding-2',
        contents: text,
      });
      return r.embeddings?.[0]?.values ?? [];
    };

    const [qVec, ...itemVecs] = await Promise.all([
      embedOne(cleanQuery),
      ...cappedItems.map((it) => embedOne(String(it.text || ''))),
    ]);

    const ranked = cappedItems
      .map((item, idx) => ({
        id: item.id,
        score: cosineSimilarity(qVec, itemVecs[idx] ?? []),
      }))
      .sort((a, b) => b.score - a.score);

    res.json({rankedIds: ranked.map((r) => r.id), scores: ranked});
  } catch (err) {
    const formatted = extractGenAiError(err, 'Semantic matching unavailable.');
    logRouteError('semantic-match', formatted);
    res.status(formatted.status).json({error: formatted.message});
  }
});

// 6. Multimodal Live Kitchen Camera Coach (compressed JPEG + question -> Helium with fast Flash Lite failover)
app.post('/api/ai/camera-coach', async (req, res) => {
  const {imageBase64, mimeType = 'image/jpeg', question = '', languageName = 'English', recipeTitle = ''} = req.body ?? {};
  const cleanQuestion = String(question || 'Does this look cooked and what should I do next?').slice(0, 300);

  const ai = (() => {
    try {
      return getAiClient();
    } catch {
      return null;
    }
  })();

  if (!ai) {
    res.json({configured: false, reply: null});
    return;
  }

  const inputBlocks: Array<{type: 'image'; mime_type: string; data: string} | {type: 'text'; text: string}> = [];
  if (typeof imageBase64 === 'string' && imageBase64.length > 50) {
    const rawData = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
    inputBlocks.push({
      type: 'image',
      mime_type: String(mimeType || 'image/jpeg'),
      data: rawData,
    });
  }
  inputBlocks.push({
    type: 'text',
    text: `Recipe context: ${String(recipeTitle || 'Home cooking').slice(0, 80)}.\nCook asks: ${cleanQuestion}\nReply in 2 short, friendly, actionable sentences in ${languageName}. Give visual cues only and remind about 74°C (165°F) internal temperature if meat/poultry is involved or hot oil safety if frying.`,
  });

  const langRule = buildServerLanguageRule(req.body ?? {});
  const effort = String(req.body?.aiEffort || '').toLowerCase();
  const thinkingLevel = effort === 'deep' ? 'medium' : effort === 'balanced' ? 'low' : 'minimal';

  try {
    const {interaction, modelUsed} = await runInteractionWithFastLiteFallback(ai, (model) => ({
      model,
      input: inputBlocks,
      system_instruction: `${langRule}\n\nYou are KitchenAI Live Chef Coach. Give crisp, encouraging, practical stove-side visual guidance.`,
      generation_config: {thinking_level: thinkingLevel, max_output_tokens: 800},
      store: false,
    }));
    const reply = interaction.output_text?.trim();
    if (reply) {
      res.json({reply, engine: modelUsed === 'gemini-helium' ? 'Helium' : 'Gemini 3 Flash'});
      return;
    }
  } catch (err) {
    logRouteError('camera-coach', extractGenAiError(err, 'Camera coach unavailable'));
  }

  res.status(502).json({error: 'Live camera coach unavailable right now.'});
});

// 7. Instant Cooking Problem Rescue Solver (text + optional camera JPEG -> 60s science-backed JSON fix)
app.post('/api/ai/rescue-solve', async (req, res) => {
  const {problemText = '', languageName = 'English', imageBase64, mimeType = 'image/jpeg'} = req.body ?? {};
  const cleanProblem = String(problemText || '').trim().slice(0, 350);
  if (!cleanProblem) {
    res.status(400).json({error: 'Describe what went wrong in the kitchen.'});
    return;
  }

  const ai = (() => {
    try {
      return getAiClient();
    } catch {
      return null;
    }
  })();

  if (!ai) {
    res.json({configured: false, steps: []});
    return;
  }

  const inputBlocks: Array<{type: 'image'; mime_type: string; data: string} | {type: 'text'; text: string}> = [];
  if (typeof imageBase64 === 'string' && imageBase64.length > 50) {
    const rawData = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
    inputBlocks.push({type: 'image', mime_type: String(mimeType || 'image/jpeg'), data: rawData});
  }
  inputBlocks.push({
    type: 'text',
    text: `Kitchen emergency: ${cleanProblem}\nRespond in ${languageName} as JSON ONLY: {"title":"Short Fix Title","scienceNote":"1 short science sentence","steps":["step 1","step 2","step 3"]}`,
  });

  const langRule = buildServerLanguageRule(req.body ?? {});
  const effort = String(req.body?.aiEffort || '').toLowerCase();
  const thinkingLevel = effort === 'deep' ? 'medium' : effort === 'balanced' ? 'low' : 'minimal';
  const rescueTokens = effort === 'deep' ? 1400 : effort === 'balanced' ? 1100 : 900;

  try {
    const {interaction, modelUsed} = await runInteractionWithFastLiteFallback(
      ai,
      (model) => ({
        model,
        input: inputBlocks,
        system_instruction: langRule,
        generation_config: {thinking_level: thinkingLevel, max_output_tokens: rescueTokens},
        response_format: {type: 'text', mime_type: 'application/json'},
        store: false,
      }),
      (rawText) => {
        try {
          const parsed = parseJsonObjectSafe<{steps?: unknown[]}>(rawText);
          return Array.isArray(parsed.steps) && parsed.steps.length > 0;
        } catch {
          return false;
        }
      }
    );
    const parsed = parseJsonObjectSafe<{title?: string; scienceNote?: string; steps?: string[]}>(
      interaction.output_text || ''
    );
    if (Array.isArray(parsed.steps) && parsed.steps.length > 0) {
      res.json({
        title: parsed.title || '60-Second Fix',
        scienceNote: parsed.scienceNote || '',
        steps: parsed.steps.slice(0, 4),
        engine: modelUsed === 'gemini-helium' ? 'Helium' : 'Gemini 3 Flash',
      });
      return;
    }
  } catch (err) {
    logRouteError('rescue-solve', extractGenAiError(err, 'Rescue solve unavailable'));
  }

  res.status(502).json({error: 'Rescue solver unavailable right now.'});
});

// 8. Optional Cloudflare Workers AI Edge Translator (@cf/meta/m2m100-1.2b, zero exposed frontend keys)
app.post('/api/ai/cloudflare-translate', async (req, res) => {
  const cfUrlRaw = process.env.CLOUDFLARE_TRANSLATE_URL?.trim();
  if (!cfUrlRaw) {
    res.json({configured: false, translatedText: null, translation: null});
    return;
  }

  let cfUrl: URL;
  try {
    cfUrl = new URL(cfUrlRaw);
    if (cfUrl.protocol !== 'https:') throw new Error('HTTPS required');
  } catch {
    res.json({configured: false, translatedText: null, translation: null});
    return;
  }

  const text = String(req.body?.text || '').trim().slice(0, 1200);
  const sourceLang = String(req.body?.source_lang || 'en').slice(0, 8);
  const targetLang = String(req.body?.target_lang || 'en').slice(0, 8);
  if (!text) {
    res.status(400).json({error: 'Missing text to translate.'});
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const upstream = await fetch(cfUrl.toString(), {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        text,
        source_lang: sourceLang,
        target_lang: targetLang,
        model: '@cf/meta/m2m100-1.2b',
      }),
      signal: controller.signal,
    });
    if (!upstream.ok) {
      res.json({configured: false, translatedText: null});
      return;
    }
    const payload = (await upstream.json()) as Record<string, unknown>;
    const normalized =
      (typeof payload.translation === 'string' && payload.translation) ||
      (typeof payload.translatedText === 'string' && payload.translatedText) ||
      (typeof payload.translated_text === 'string' && payload.translated_text) ||
      (typeof (payload.result as {translated_text?: unknown} | undefined)?.translated_text === 'string'
        ? ((payload.result as {translated_text: string}).translated_text)
        : '');
    res.json({configured: true, ...payload, translation: normalized || null});
  } catch {
    res.json({configured: false, translatedText: null, translation: null});
  } finally {
    clearTimeout(timer);
  }
});

// 9. Single-text AI Translation Fallback (Helium -> Flash Lite -> Qwen3 Cloud -> Cloudflare AI)
app.post('/api/ai/translate-text', async (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, 1200);
  const languageName = String(req.body?.languageName || 'English').slice(0, 60);
  if (!text) {
    res.status(400).json({error: 'Missing text.'});
    return;
  }
  const langRule = buildServerLanguageRule(req.body ?? {});
  const prompt = `Translate this short cooking text naturally into ${languageName}. Output ONLY the translated text with no quotes or preamble.\n${text}`;

  try {
    const ai = getAiClient();
    const {interaction, modelUsed} = await runInteractionWithFastLiteFallback(ai, (model) => ({
      model,
      system_instruction: langRule,
      input: prompt,
      generation_config: {thinking_level: 'minimal', max_output_tokens: 800},
      store: false,
    }));
    const translatedText = (interaction.output_text || '').trim();
    res.json({translatedText, translation: translatedText, model: modelUsed});
    return;
  } catch (err) {
    const formatted = extractGenAiError(err, 'Translation unavailable.');
    logRouteError('translate-text', formatted);

    const qwenTr = await callServerCloudQwen(
      [
        {role: 'system', content: langRule},
        {role: 'user', content: prompt},
      ],
      600
    );
    if (qwenTr) {
      res.json({translatedText: qwenTr.content, translation: qwenTr.content, model: qwenTr.model});
      return;
    }

    const cfTr = await callServerCloudflareText(`${langRule}\n\n${prompt}`, 600);
    if (cfTr) {
      res.json({translatedText: cfTr, translation: cfTr, model: 'Cloudflare AI'});
      return;
    }

    res.status(formatted.status).json({error: formatted.message});
  }
});

// 10. Post-Recipe Live Customization (Helium -> Flash -> Qwen3 Cloud -> Cloudflare AI -> offline fallback)
app.post('/api/ai/customize-recipe', async (req, res) => {
  const recipe = req.body?.recipe;
  const instruction = String(req.body?.instruction || '').trim().slice(0, 300);
  const equipment = Array.isArray(req.body?.availableEquipment) ? req.body.availableEquipment : [];
  const languageName = String(req.body?.languageName || 'English').slice(0, 50);
  if (!recipe || !instruction) {
    res.status(400).json({error: 'Missing recipe or instruction.'});
    return;
  }

  const langRule = buildServerLanguageRule(req.body ?? {});
  const effort = String(req.body?.aiEffort || '').toLowerCase();
  const thinkingLevel = effort === 'deep' ? 'medium' : effort === 'balanced' ? 'low' : 'minimal';
  const customizeTokens = effort === 'deep' ? 1600 : effort === 'balanced' ? 1300 : 1100;
  const prompt = `Customize this recipe for the user request.\nRequest: ${instruction}\nEquipment available: ${equipment.join(', ') || 'standard'}\nLanguage: ${languageName}\nCurrent steps: ${JSON.stringify(recipe.steps ?? []).slice(0, 1200)}\nReturn STRICT JSON ONLY: {"summary":"1 short sentence","newServings":null,"steps":[{"index":1,"instruction":"...","tip":"optional"}]}`;

  try {
    const ai = getAiClient();
    const {interaction} = await runInteractionWithFastLiteFallback(ai, (model) => ({
      model,
      system_instruction: langRule,
      input: prompt,
      generation_config: {thinking_level: thinkingLevel, max_output_tokens: customizeTokens},
      response_format: {type: 'text', mime_type: 'application/json'},
      store: false,
    }));
    const parsed = parseJsonObjectSafe<Record<string, unknown>>(interaction.output_text || '{}');
    res.json({configured: true, ...parsed});
    return;
  } catch {
    const qwenSwap = await callServerCloudQwen(
      [
        {role: 'system', content: langRule},
        {role: 'user', content: prompt},
      ],
      customizeTokens,
      effort
    );
    if (qwenSwap) {
      try {
        const parsed = parseJsonObjectSafe<Record<string, unknown>>(qwenSwap.content);
        res.json({configured: true, ...parsed});
        return;
      } catch {
        // fall through to Cloudflare AI
      }
    }

    const cfSwap = await callServerCloudflareText(`${langRule}\n\n${prompt}`, 900);
    if (cfSwap) {
      try {
        const parsed = parseJsonObjectSafe<Record<string, unknown>>(cfSwap);
        res.json({configured: true, ...parsed});
        return;
      } catch {
        // fall through to deterministic fallback
      }
    }

    res.json({configured: false});
  }
});

// 11. MCP Server (Streamable HTTP + OpenAPI 3.1 REST tool routes)
// Security: CORS allowlist + per-IP sliding-window rate limiter + strict zod validation
const mcpRateBuckets = new Map<string, number[]>();
const MCP_RATE_LIMIT = 60;
const MCP_RATE_WINDOW_MS = 60_000;

function getAllowedMcpOrigins(): string[] {
  const configured = (process.env.MCP_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return configured.length > 0
    ? configured
    : ['http://localhost:3000', 'http://127.0.0.1:3000'];
}

function mcpGuardMiddleware(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const origin = req.headers.origin;
  const allowlist = getAllowedMcpOrigins();
  if (origin && allowlist.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const ip = String(req.ip || req.socket.remoteAddress || 'unknown');
  const now = Date.now();
  const history = (mcpRateBuckets.get(ip) ?? []).filter((t) => now - t < MCP_RATE_WINDOW_MS);
  if (history.length >= MCP_RATE_LIMIT) {
    res.status(429).json({error: 'MCP rate limit exceeded (60 requests / minute).'});
    return;
  }
  history.push(now);
  mcpRateBuckets.set(ip, history);
  next();
}

app.all('/api/mcp', mcpGuardMiddleware, async (req, res) => {
  try {
    await handleMcpHttpRequest(req, res, req.body);
  } catch (err) {
    console.warn('[mcp-http]', err instanceof Error ? err.message : 'MCP error');
    if (!res.headersSent) {
      res.status(500).json({error: 'MCP transport error.'});
    }
  }
});

app.post('/api/mcp/tools/:toolName', mcpGuardMiddleware, (req, res) => {
  const toolName = req.params.toolName;
  try {
    switch (toolName) {
      case 'search_recipes': {
        const parsed = SearchRecipesSchema.parse(req.body ?? {});
        res.json(runSearchRecipesTool(parsed));
        return;
      }
      case 'generate_recipe': {
        const parsed = GenerateRecipeSchema.parse(req.body ?? {});
        res.json(runGenerateRecipeTool(parsed));
        return;
      }
      case 'customize_recipe': {
        const parsed = CustomizeRecipeSchema.parse(req.body ?? {});
        res.json(runCustomizeRecipeTool(parsed));
        return;
      }
      case 'find_substitution': {
        const parsed = FindSubstitutionSchema.parse(req.body ?? {});
        res.json(runFindSubstitutionTool(parsed));
        return;
      }
      case 'scale_and_price': {
        const parsed = ScaleAndPriceSchema.parse(req.body ?? {});
        res.json(runScaleAndPriceTool(parsed));
        return;
      }
      case 'rescue_cooking_problem': {
        const parsed = RescueCookingSchema.parse(req.body ?? {});
        res.json(runRescueCookingTool(parsed));
        return;
      }
      default:
        res.status(404).json({error: `Unknown MCP tool: ${toolName}`});
    }
  } catch (err) {
    res.status(400).json({
      error: 'Invalid tool input.',
      details: err instanceof Error ? err.message : String(err),
    });
  }
});

// 12. Safe Allowlisted Cookbook Proxy (avoids CORS when reading Project Gutenberg / Open Library books)
const ALLOWED_COOKBOOK_HOSTS = new Set([
  'gutendex.com',
  'www.gutenberg.org',
  'gutenberg.org',
  'openlibrary.org',
]);

app.get('/api/cookbooks/fetch', async (req, res) => {
  const rawUrl = String(req.query.url || '').trim();
  if (!rawUrl) {
    res.status(400).json({error: 'Missing url parameter'});
    return;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
    if (parsedUrl.protocol !== 'https:' || !ALLOWED_COOKBOOK_HOSTS.has(parsedUrl.hostname)) {
      res.status(403).json({error: 'Host not permitted for cookbook proxy'});
      return;
    }
  } catch {
    res.status(400).json({error: 'Invalid URL'});
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const upstream = await fetch(parsedUrl.toString(), {
      signal: controller.signal,
      headers: {'User-Agent': 'KitchenAI-CookbookReader/1.0'},
    });
    if (!upstream.ok) {
      res.status(upstream.status).json({error: `Upstream returned HTTP ${upstream.status}`});
      return;
    }
    const contentType = upstream.headers.get('content-type') || '';
    const fullText = await upstream.text();
    // Cap returned text to 1.5 MB so browser memory stays tiny
    const capped = fullText.slice(0, 1_500_000);
    res.json({
      text: capped,
      isHtml: /html/i.test(contentType) || /<html|<body/i.test(capped.slice(0, 600)),
    });
  } catch (err) {
    res.status(504).json({
      error: err instanceof Error && err.name === 'AbortError' ? 'Timed out fetching book' : 'Failed to fetch book',
    });
  } finally {
    clearTimeout(timer);
  }
});

// Mount Vite middleware in dev or static dist in production
async function startServer() {
  if (!isProduction) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`KitchenAI server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start KitchenAI server:', err);
  process.exit(1);
});
