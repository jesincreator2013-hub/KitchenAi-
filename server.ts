import crypto from 'crypto';
import 'dotenv/config';
import express from 'express';
import path from 'path';
import {fileURLToPath} from 'url';
import {GoogleGenAI} from '@google/genai';
import {
  getCourseProgressFromDb,
  getDatabaseStats,
  getRecipeByIdFromDb,
  getSavedRecipesFromDb,
  initDatabase,
  readAiCache,
  readRecipeImageCache,
  saveRecipeReportToDb,
  saveRecipeToDb,
  searchRecipesInDb,
  setCourseProgressInDb,
  upsertSavedRecipeInDb,
  writeAiCache,
  writeRecipeImageCache,
} from './server/db.ts';
import {getWebSearchStatus, runLiveWebSearch} from './server/webSearch.ts';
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
import {
  checkBotProtection,
  checkSlidingWindowRateLimit,
  isValidHttpUrl,
  toSafeErrorMessage,
  trimText,
} from './src/utils/formSecurity.ts';
import {TURNSTILE_FAILED_MESSAGE, verifyTurnstileToken} from './server/turnstile.ts';
import {aiRequestGuard, requireAiRole} from './server/aiAuth.ts';

// Authentication + bot protection gate for every AI route below (sign-in required,
// per-IP rate limit, same-origin tripwire header). Admin-tier routes add a role check.
const aiGuard = aiRequestGuard();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

let lastGeminiFailure: {
  status: number;
  message: string;
  model?: string;
  timestamp: number;
} | null = null;

function recordGeminiFailure(status: number, message: string, model?: string): void {
  lastGeminiFailure = {
    status,
    message: String(message || 'Gemini error').slice(0, 140),
    model,
    timestamp: Date.now(),
  };
}

// Shared Gemini client (server-side only, User-Agent telemetry header required)
function getAiClient(apiVersion?: string): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    recordGeminiFailure(401, 'GEMINI_API_KEY is not configured');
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
app.disable('x-powered-by');

// Standard HTTP security headers.
// Note: X-Frame-Options and restrictive frame-ancestors CSP are intentionally omitted
// so the preview environment iframe can embed the app.
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(self), microphone=(self), camera=(self)');
  next();
});

app.use(express.json({limit: '4mb'}));

const serverRateLimitStore = new Map<string, number[]>();

function getClientIp(req: express.Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  const first = Array.isArray(forwarded)
    ? forwarded[0]
    : typeof forwarded === 'string'
      ? forwarded.split(',')[0]
      : '';
  return (first || req.ip || req.socket?.remoteAddress || 'unknown').trim().slice(0, 80);
}

function publicSubmissionGuard(scope: string): express.RequestHandler {
  return async (req, res, next) => {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const honeypot =
      typeof body.website === 'string'
        ? body.website
        : typeof body._hp === 'string'
          ? body._hp
          : '';
    const formLoadedAtMs =
      typeof body.formLoadedAt === 'number' && Number.isFinite(body.formLoadedAt)
        ? body.formLoadedAt
        : null;

    const botCheck = checkBotProtection({
      honeypotValue: honeypot,
      formLoadedAtMs,
    });
    if (!botCheck.allowed) {
      if (botCheck.blockedSilently) {
        res.json({ok: true});
        return;
      }
      res.status(400).json({ok: false, error: botCheck.message || 'Please wait a moment before submitting.'});
      return;
    }

    const clientIp = getClientIp(req);
    const rateKey = `${scope}:${clientIp}`;
    const rate = checkSlidingWindowRateLimit(rateKey, {store: serverRateLimitStore});
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      res.status(429).json({ok: false, error: rate.message || 'Too many submissions right now. Please wait a moment and try again.'});
      return;
    }

    const turnstile = await verifyTurnstileToken({
      token: body.turnstileToken,
      remoteIp: clientIp,
    });
    if (!turnstile.ok) {
      res.status(403).json({ok: false, error: turnstile.message || TURNSTILE_FAILED_MESSAGE});
      return;
    }

    next();
  };
}

// Standalone Turnstile verification endpoint for client-direct Firebase forms
// (Store inquiry form, Admin login, etc.). Skips gracefully when TURNSTILE_SECRET_KEY is unset.
app.post('/api/security/verify-turnstile', async (req, res) => {
  const clientIp = getClientIp(req);
  const rate = checkSlidingWindowRateLimit(`turnstile-verify:${clientIp}`, {
    store: serverRateLimitStore,
  });
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSeconds));
    res.status(429).json({
      ok: false,
      error: rate.message || 'Too many submissions right now. Please wait a moment and try again.',
    });
    return;
  }

  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const result = await verifyTurnstileToken({
    token: body.turnstileToken,
    remoteIp: clientIp,
  });
  if (!result.ok) {
    res.status(403).json({ok: false, error: result.message || TURNSTILE_FAILED_MESSAGE});
    return;
  }

  res.json({ok: true, skipped: result.skipped});
});

// Health endpoint — reports built-in SQLite status, web lookup status, and boolean secret flags ONLY
app.get('/api/health', (_req, res) => {
  const db = getDatabaseStats();
  const webLookup = getWebSearchStatus();
  res.json({
    ok: true,
    appLoaded: true,
    online: true,
    timestamp: new Date().toISOString(),
    service: 'kitchenai',
    db: {
      engine: db.engine,
      status: db.ready ? 'ready' : 'fallback',
      recipeCount: db.recipeCount,
      savedCount: db.savedCount,
      courseDoneCount: db.courseDoneCount,
    },
    webLookup,
    configured: getConfiguredFlags(),
    gemini: {
      configured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      status: lastGeminiFailure
        ? lastGeminiFailure.status
        : process.env.GEMINI_API_KEY?.trim()
          ? 200
          : 401,
      message: lastGeminiFailure
        ? lastGeminiFailure.message
        : process.env.GEMINI_API_KEY?.trim()
          ? 'Configured'
          : 'GEMINI_API_KEY not configured',
    },
    verifiedAt: serverVerifiedState?.verifiedAt ?? null,
    results: serverVerifiedState?.results ?? [],
    readyCount: serverVerifiedState
      ? serverVerifiedState.results.filter((r) => r.status === 'OK').length
      : 0,
    totalCount: serverVerifiedState?.results.length || ROUTER_STATIC_TOTAL_MODELS,
  });
});

// ---------------------------------------------------------------------------
// Built-In Self-Contained SQLite Database & Free Live Web Search API Routes
// ---------------------------------------------------------------------------
app.get('/api/recipes/search', (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 120);
  const continent = String(req.query.continent || '').trim().slice(0, 40);
  const maxMinutes = req.query.maxMinutes ? Number(req.query.maxMinutes) : undefined;
  const limit = req.query.limit ? Number(req.query.limit) : 12;

  const db = getDatabaseStats();
  if (!db.ready) {
    res.json({engine: 'unavailable', recipes: [], count: 0});
    return;
  }

  const recipes = searchRecipesInDb({q, continent, maxMinutes, limit});
  res.json({engine: 'sqlite', recipes, count: recipes.length});
});

app.get('/api/recipes/:id', (req, res) => {
  const id = String(req.params.id || '').trim().slice(0, 140);
  if (!id) {
    res.status(400).json({error: 'Missing recipe id'});
    return;
  }
  const recipe = getRecipeByIdFromDb(id);
  if (!recipe) {
    res.status(404).json({error: 'Recipe not found'});
    return;
  }
  res.json({engine: 'sqlite', recipe});
});

app.post('/api/recipes/save', publicSubmissionGuard('recipe-save'), (req, res) => {
  const body = req.body ?? {};
  const id = trimText(body.id || `recipe-${Date.now()}`, 140);
  const title = trimText(body.title || '', 180);
  const ingredients = Array.isArray(body.ingredients) ? body.ingredients : [];
  const steps = Array.isArray(body.steps) ? body.steps : [];
  const rawCookMinutes = body.cookMinutes === undefined ? 25 : Number(body.cookMinutes);
  const rawServings = body.servings === undefined ? 2 : Number(body.servings);
  const sourceUrl = trimText(body.sourceUrl || '', 500);

  if (title.length < 2 || ingredients.length === 0 || steps.length === 0) {
    res.status(400).json({error: 'Recipe requires a title, measured ingredients, and steps.'});
    return;
  }
  if (!Number.isFinite(rawCookMinutes) || rawCookMinutes < 0 || rawCookMinutes > 1440) {
    res.status(400).json({error: 'Cook time must be a valid non-negative number of minutes.'});
    return;
  }
  if (!Number.isFinite(rawServings) || rawServings < 1 || rawServings > 100) {
    res.status(400).json({error: 'Servings must be between 1 and 100.'});
    return;
  }
  if (!isValidHttpUrl(sourceUrl, true)) {
    res.status(400).json({error: 'Source link must start with http:// or https://.'});
    return;
  }

  const result = saveRecipeToDb({
    id,
    title,
    continent: trimText(body.continent || 'Global', 60),
    cuisine: trimText(body.cuisine || 'Fusion', 60),
    cookMinutes: Math.round(rawCookMinutes),
    servings: Math.round(rawServings),
    ingredients,
    steps,
    source: trimText(body.source || 'ai-adapted', 40),
    sourceUrl,
  });
  res.json(result);
});

app.get('/api/saved', (_req, res) => {
  res.json({saved: getSavedRecipesFromDb()});
});

app.post('/api/saved', publicSubmissionGuard('saved-recipe'), (req, res) => {
  const body = req.body ?? {};
  const recipeId = trimText(body.recipeId || '', 140);
  const title = trimText(body.title || '', 180);
  if (!recipeId) {
    res.status(400).json({error: 'Missing recipeId'});
    return;
  }
  const out = upsertSavedRecipeInDb({
    recipeId,
    title: title || recipeId,
    confirmedTasty: Boolean(body.confirmedTasty),
    notes: trimText(body.notes || '', 600),
    remove: Boolean(body.remove),
  });
  res.json(out);
});

app.get('/api/course-progress', (_req, res) => {
  res.json({progress: getCourseProgressFromDb()});
});

app.post('/api/course-progress', publicSubmissionGuard('course-progress'), (req, res) => {
  const day = Number(req.body?.day);
  const completed = req.body?.completed !== false;
  if (!Number.isFinite(day) || day < 1 || day > 30) {
    res.status(400).json({error: 'Day must be between 1 and 30'});
    return;
  }
  res.json(setCourseProgressInDb(day, completed));
});

app.get('/api/web-search', async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 120);
  if (!q) {
    res.json({
      query: '',
      cached: false,
      meals: [],
      snippets: [],
      sourcesActive: getWebSearchStatus(),
    });
    return;
  }
  try {
    const result = await runLiveWebSearch(q);
    res.json(result);
  } catch (err) {
    console.warn('[web-search]', err instanceof Error ? err.message : 'Search error');
    res.status(502).json({error: 'Live web search unavailable right now.'});
  }
});

// Free Recipe Image Resolver (TheMealDB + Wikimedia Commons, cached in SQLite recipe_images)
app.get('/api/recipe-image', async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (!q) {
    res.json({imageUrl: '', source: 'none', cached: false});
    return;
  }

  const cacheKey = q.toLowerCase().replace(/\s+/g, ' ').trim();
  const cached = readRecipeImageCache(cacheKey);
  if (cached) {
    res.json({imageUrl: cached.imageUrl, source: cached.source, cached: true});
    return;
  }

  const safeFetchWithTimeout = async (url: string, headers?: Record<string, string>) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      return await fetch(url, {signal: controller.signal, headers});
    } finally {
      clearTimeout(timer);
    }
  };

  // 1) Try TheMealDB first (real curated dish photos, 100% free, no key)
  try {
    const mdbUrl = `https://www.themealdb.com/api/json/v1/1/search.php?s=${encodeURIComponent(q)}`;
    const mdbRes = await safeFetchWithTimeout(mdbUrl);
    if (mdbRes.ok) {
      const mdbData = (await mdbRes.json()) as {meals?: Array<{strMealThumb?: string}> | null};
      const thumb = mdbData?.meals?.[0]?.strMealThumb?.trim();
      if (thumb && /^https:\/\//i.test(thumb)) {
        writeRecipeImageCache(cacheKey, thumb, 'themealdb');
        res.json({imageUrl: thumb, source: 'themealdb', cached: false});
        return;
      }
    }
  } catch {
    // fall through to Wikimedia Commons
  }

  // 2) Try Wikimedia Commons API (free, no key needed)
  try {
    const searchCandidates = [q, `${q} sweet`, `${q} dessert food`];
    for (const term of searchCandidates) {
      const wikiUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrlimit=6&gsrsearch=${encodeURIComponent(
        term
      )}&prop=imageinfo&iiprop=url|mime|size&iiurlwidth=640&format=json`;
      const wikiRes = await safeFetchWithTimeout(wikiUrl, {
        'User-Agent': 'KitchenAI-RecipePhotos/1.0',
      });
      if (!wikiRes.ok) continue;
      const wikiData = (await wikiRes.json()) as {
        query?: {
          pages?: Record<
            string,
            {
              title?: string;
              imageinfo?: Array<{
                url?: string;
                thumburl?: string;
                mime?: string;
                width?: number;
                height?: number;
              }>;
            }
          >;
        };
      };
      const pages = Object.values(wikiData?.query?.pages || {});
      for (const page of pages) {
        const titleLower = (page.title || '').toLowerCase();
        if (/(logo|icon|flag|map|coat[_ ]of[_ ]arms|svg|pdf|stamp|diagram|chart|portrait|poster|book|drawing)/.test(titleLower)) {
          continue;
        }
        const info = page.imageinfo?.[0];
        if (!info) continue;
        const mime = (info.mime || '').toLowerCase();
        if (!/^image\/(jpeg|jpg|png|webp)$/.test(mime)) continue;
        if ((info.width || 0) < 280 || (info.height || 0) < 180) continue;
        const candidateUrl = (info.thumburl || info.url || '').trim();
        if (candidateUrl && /^https:\/\//i.test(candidateUrl)) {
          writeRecipeImageCache(cacheKey, candidateUrl, 'wikimedia');
          res.json({imageUrl: candidateUrl, source: 'wikimedia', cached: false});
          return;
        }
      }
    }
  } catch {
    // non-fatal, cache empty string so we don't hammer APIs
  }

  writeRecipeImageCache(cacheKey, '', 'none');
  res.json({imageUrl: '', source: 'none', cached: false});
});

// Report a wrong or inaccurate recipe into SQLite recipe_reports
app.post('/api/recipes/report', publicSubmissionGuard('recipe-report'), (req, res) => {
  const recipeId = trimText(req.body?.recipeId || '', 120);
  const title = trimText(req.body?.title || '', 160);
  const reason = trimText(req.body?.reason || 'Inaccurate ingredients or steps', 500);
  if (!recipeId || title.length < 2) {
    res.status(400).json({ok: false, error: 'Please include a valid recipe title before reporting.'});
    return;
  }
  if (reason.length < 5) {
    res.status(400).json({ok: false, error: 'Please enter a short reason (at least 5 characters).'});
    return;
  }
  const saved = saveRecipeReportToDb({recipeId, title, reason});
  res.json({ok: saved});
});

const PROVIDER_TIMEOUT_MS = 25000;
const AI_CHAIN_MAX_WAIT_MS = 35000;
const TIMEOUT_USER_MESSAGE = 'This took too long—try again or switch to Fast effort.';

const RECIPE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    title: {type: 'string', description: 'Short clear English dish title'},
    localizedTitle: {type: 'string', description: 'Dish title translated into requested language'},
    cuisine: {
      type: 'string',
      enum: ['Sri Lankan', 'Indian', 'South Asian', 'Italian', 'Fusion', 'Sweets', 'Cakes & Baking', 'Global'],
    },
    category: {type: 'string'},
    difficulty: {type: 'string', enum: ['Easy', 'Medium', 'Chef']},
    prepMinutes: {type: 'integer'},
    cookMinutes: {type: 'integer'},
    baseServings: {type: 'integer'},
    description: {type: 'string'},
    equipment: {type: 'array', items: {type: 'string'}},
    chefTips: {type: 'array', items: {type: 'string'}},
    ingredients: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: {type: 'string'},
          name: {type: 'string'},
          baseQuantity: {type: 'number'},
          unit: {type: 'string'},
          notes: {type: 'string'},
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
          heatLevel: {type: 'string', enum: ['Low', 'Medium', 'High']},
          durationMinutes: {type: 'integer'},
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
  const groundedContext = String(body.groundedContext || '').slice(0, 1800);

  return `Create ONE authentic, accurate home-cooked recipe as strict valid JSON.
Ingredients available: ${ingredients.join(', ') || 'eggs, rice, garlic, onion'}.
Extra request: ${freeText}.
Cuisine: ${cuisine}. Fusion twist: ${inventFusion ? 'YES' : 'NO'}. Spice: ${spiceLevel}. Goal: ${mealGoal}.
${groundedContext ? `Reference facts from local DB / live web lookup (stay strictly faithful to authentic ratios & method):\n${groundedContext}\n` : ''}AUTHENTICITY & PRECISION RULES:
- For Sri Lankan or Indian dishes, NEVER Westernize (do NOT add random butter, heavy cream, cheddar, or olive oil unless traditionally authentic to the dish).
- Calculate ALL quantities in English digits with standard units (g, ml, tbsp, tsp, cup, °C) FIRST so measurements never scramble. Keep JSON keys and units in English.
- Translate ONLY display text (localizedTitle, description, ingredient notes, step instructions, chefTips) into ${languageName} (keep "title" in clear English).
- Include realistic baseServings (>= 1), prepMinutes, and cookMinutes (> 0).
- Use 5-9 ingredients with EXACT numeric baseQuantity and standard unit (exempt "to taste"), plus helpful notes (e.g. dual cup/tbsp equivalent).
- Write 4-7 logically ordered numbered steps specifying heatLevel ("Low" | "Medium" | "High") and durationMinutes.
- Include realistic equipment list and at least 1 practical chefTips entry (key mistake to avoid).
- Set realistic basePriceUSD per ingredient for 2 servings (0.15-3.0). Do NOT compute totals.
- Include a 74°C / 165°F internal temperature safetyNote whenever meat or poultry is used.`;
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

type RecipeModelId =
  | 'gemini-helium'
  | 'gemini-4-hydrogen'
  | 'gemini-3.5-flash-lite';

function stripJsonFences(raw: string): string {
  let cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, '');
  const unclosedThink = cleaned.search(/<think>/i);
  if (unclosedThink !== -1) {
    cleaned = cleaned.slice(0, unclosedThink);
  }
  const unclosedReasoning = cleaned.search(/<reasoning>/i);
  if (unclosedReasoning !== -1) {
    cleaned = cleaned.slice(0, unclosedReasoning);
  }
  return cleaned.replace(/```(?:json)?\s*|```/gi, '').trim();
}

export function extractAndParseJson<T = Record<string, unknown>>(rawText: unknown): T | null {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    if (rawText && typeof rawText === 'object' && !Array.isArray(rawText)) {
      return rawText as T;
    }
    return null;
  }

  const cleaned = stripJsonFences(rawText);
  if (!cleaned) return null;

  try {
    const direct = JSON.parse(cleaned);
    if (direct && typeof direct === 'object') {
      return direct as T;
    }
  } catch {
    // continue to substring extraction
  }

  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const candidate = cleaned.slice(firstBrace, lastBrace + 1);
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') {
        return parsed as T;
      }
    } catch {
      // return null below
    }
  }

  return null;
}

function parseJsonObjectSafe<T>(raw: string): T {
  const parsed = extractAndParseJson<T>(raw);
  if (parsed !== null) return parsed;
  throw new SyntaxError('Failed to parse valid JSON object from model output');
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
    system_instruction: `${langRule}\n\nYou are KitchenAI. Return ONLY a valid raw JSON object matching the requested schema. No markdown fences, no extra text, no thinking tags.`,
    generation_config: {
      thinking_level: thinkingLevel,
      max_output_tokens: resolveMaxRecipeTokens(thinkingLevel),
      response_mime_type: 'application/json',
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
  body: Record<string, unknown>,
  timeoutMs = PROVIDER_TIMEOUT_MS
): Promise<string> {
  const ai = getAiClient();
  const interaction = await withServerTimeout(
    ai.interactions.create(buildRecipeInteractionConfig(model, thinkingLevel, body)),
    timeoutMs
  );

  const rawText = (interaction.output_text || '').trim();
  if (!rawText) {
    throw new Error(`${model} returned empty output`);
  }
  return rawText;
}

// Tier 1 — Gemini Helium (fast primary free tier, minimal/low/medium thinking, optional SSE stream, 30s timeout)
app.post('/api/ai/generate-recipe/helium', aiGuard, async (req, res) => {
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
    recordGeminiFailure(formatted.status, formatted.message, 'gemini-helium');
    logRouteError('tier1-helium-stream', formatted);
    sendEvent({error: formatted.message, status: formatted.status, retryable: true});
  } finally {
    clearTimeout(hintTimer);
    clearTimeout(headStartTimer);
    if (!res.writableEnded) res.end();
  }
});

// Tier 2 — Gemini Strong Model Fallback (strict 25s cap, max 1 switch on timeout/429)
app.post('/api/ai/generate-recipe/gemini-flash', aiGuard, async (req, res) => {
  const thinkingLevel = resolveServerThinkingLevel(req.body ?? {});
  const strongThinking: ServerThinkingLevel = thinkingLevel === 'minimal' ? 'low' : thinkingLevel;
  const attempts: Array<{model: RecipeModelId; thinking: ServerThinkingLevel; label: string}> = [
    {model: 'gemini-4-hydrogen', thinking: strongThinking, label: 'Gemini 4 Hydrogen'},
    {model: 'gemini-helium', thinking: strongThinking, label: 'Gemini Helium'},
    {model: 'gemini-3.5-flash-lite', thinking: thinkingLevel, label: 'Gemini 3 Flash Lite'},
  ];

  const deadline = Date.now() + PROVIDER_TIMEOUT_MS;
  let switchCount = 0;
  let sawTimeout = false;
  let lastFormatted: FormattedApiError = {status: 502, message: 'Gemini recipe fallback unavailable.'};

  for (const attempt of attempts) {
    const remainingMs = deadline - Date.now();
    if (remainingMs < 1500) {
      sawTimeout = true;
      break;
    }
    try {
      const rawText = await runGeminiRecipeModel(
        attempt.model,
        attempt.thinking,
        req.body ?? {},
        Math.min(PROVIDER_TIMEOUT_MS, remainingMs)
      );
      const parsed = extractAndParseJson<Record<string, unknown>>(rawText);
      if (parsed && typeof parsed === 'object') {
        res.json({rawText: JSON.stringify(parsed), model: attempt.model, engine: attempt.label});
        return;
      }
      console.warn(`[gemini-flash] ${attempt.model} returned invalid JSON, trying next model...`);
      lastFormatted = {status: 502, message: `${attempt.model} returned invalid JSON.`};
      continue;
    } catch (err) {
      lastFormatted = extractGenAiError(err, `${attempt.model} unavailable.`);
      recordGeminiFailure(lastFormatted.status, lastFormatted.message, attempt.model);
      logRouteError(`tier2-${attempt.model}`, lastFormatted);
      if (lastFormatted.status === 504 || lastFormatted.code === 'TIMEOUT') sawTimeout = true;
      if (lastFormatted.status === 400 || lastFormatted.status === 403) break;
      if (lastFormatted.status === 429 || lastFormatted.status === 504 || lastFormatted.status >= 500) {
        switchCount++;
        if (switchCount > 1) break;
      }
    }
  }

  if (sawTimeout) {
    res.status(504).json({error: TIMEOUT_USER_MESSAGE, timedOut: true, retryable: true});
    return;
  }
  res.status(lastFormatted.status).json({error: lastFormatted.message, retryable: true});
});

// Tier 3 — No-Credit-Card OpenAI-Compatible Provider Failover (max 25s cap, 1 switch on timeout/429)
app.post('/api/ai/generate-recipe/providers', aiGuard, async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const langRule = buildServerLanguageRule(body);
  const promptText = (
    typeof body.prompt === 'string' && body.prompt.trim()
      ? body.prompt.trim()
      : buildServerRecipePrompt(body)
  ).slice(0, 3400);
  const systemPrompt = `${langRule}\n\nYou are KitchenAI Chef. Return ONLY a valid raw JSON object. No markdown, no extra text, no thinking tags. Output valid JSON matching the requested recipe schema. Never Westernize Sri Lankan or Indian recipes. Write all quantities in English digits with standard units (g, ml, tbsp, tsp, cup, °C) before translating display text.`;

  const byokKeys: Record<Exclude<RouterProviderId, 'gemini'>, string> = {
    groq: String(req.headers['x-byok-groq'] || '').trim(),
    cohere: String(req.headers['x-byok-cohere'] || '').trim(),
    sambanova: String(req.headers['x-byok-sambanova'] || '').trim(),
    mistral: String(req.headers['x-byok-mistral'] || '').trim(),
  };

  const providerOrder: Array<{
    provider: Exclude<RouterProviderId, 'gemini'>;
    label: string;
    models: readonly string[];
  }> = [
    {provider: 'groq', label: 'Groq Free Router', models: ROUTER_GROQ_MODELS},
    {provider: 'cohere', label: 'Cohere Free Router', models: ROUTER_COHERE_MODELS},
    {provider: 'sambanova', label: 'SambaNova Free Router', models: ROUTER_SAMBANOVA_FALLBACK_MODELS},
    {provider: 'mistral', label: 'Mistral Free Router', models: ROUTER_MISTRAL_MODELS},
  ];

  const deadline = Date.now() + PROVIDER_TIMEOUT_MS;
  let anyConfigured = false;
  let lastError = 'No free AI provider keys are configured on this server.';
  let lastStatus = 503;
  let switchCount = 0;
  let sawTimeout = false;

  outer: for (const entry of providerOrder) {
    const apiKey = byokKeys[entry.provider] || getServerProviderKey(entry.provider);
    if (!apiKey) continue;
    anyConfigured = true;
    const models =
      entry.provider === 'sambanova'
        ? await resolveSambaNovaModels(apiKey, Boolean(byokKeys.sambanova))
        : entry.models;

    for (const model of models) {
      const remainingMs = deadline - Date.now();
      if (remainingMs < 1500) {
        sawTimeout = true;
        break outer;
      }

      const outcome = await callServerOpenAIProvider({
        url: getOpenAICompatibleUrl(entry.provider),
        apiKey,
        model,
        systemPrompt,
        userPrompt: promptText,
        maxTokens: 2048,
        responseFormat: {type: 'json_object'},
        timeoutMs: Math.min(PROVIDER_TIMEOUT_MS, remainingMs),
      });

      if (outcome.ok && outcome.text) {
        const parsed = extractAndParseJson<Record<string, unknown>>(outcome.text);
        if (parsed && typeof parsed === 'object') {
          res.json({
            rawText: JSON.stringify(parsed),
            model,
            provider: entry.provider,
            engine: entry.label,
          });
          return;
        }

        console.warn(`[router] ${entry.provider}:${model} returned invalid JSON, trying next model in pool...`);
        lastError = `${entry.provider}:${model} returned invalid JSON.`;
        lastStatus = 502;
        // Treat as recoverable model error: automatically try next model without breaking pool
        continue;
      }

      if (outcome.status === 'INVALID_KEY') {
        lastError = `${entry.provider} API key rejected.`;
        lastStatus = 403;
        break;
      }
      if (outcome.status === 'TIMEOUT') {
        sawTimeout = true;
      }
      if (outcome.status === 'RATE_LIMITED' || outcome.status === 'TIMEOUT') {
        markModelCooldown(entry.provider, model, outcome.retryAfterSeconds);
      }
      lastError = outcome.errorMessage || `${entry.provider}:${model} failed`;
      lastStatus = outcome.httpStatus || 502;

      // Only abort on timeout or rate limit after failover switch cap to protect latency
      if (outcome.status === 'RATE_LIMITED' || outcome.status === 'TIMEOUT') {
        switchCount++;
        if (switchCount > 1) break outer;
      }
    }
  }

  if (!anyConfigured) {
    res.json({configured: false});
    return;
  }
  if (sawTimeout) {
    res.status(504).json({error: TIMEOUT_USER_MESSAGE, timedOut: true, retryable: true});
    return;
  }

  const geminiPrefix = lastGeminiFailure
    ? `Gemini (HTTP ${lastGeminiFailure.status}: ${lastGeminiFailure.message}). `
    : !process.env.GEMINI_API_KEY?.trim()
      ? 'Gemini (HTTP 401: GEMINI_API_KEY not configured). '
      : '';
  const finalError = `${geminiPrefix}${lastError}`.trim();
  res.status(lastStatus).json({error: finalError, retryable: true});
});

// Backwards-compatible unified endpoint (Tier 1 -> Tier 2 fast failover)
app.post('/api/ai/generate-recipe', aiGuard, async (req, res) => {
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
app.post('/api/ai/qwen-cloud', aiGuard, async (req, res) => {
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
app.post('/api/ai/nvidia-nim', aiGuard, async (req, res) => {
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
app.post('/api/ai/cloudflare', aiGuard, async (req, res) => {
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
app.post('/api/ai/translate-ui', aiGuard, async (req, res) => {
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
app.post('/api/ai/cloudflare-image', aiGuard, async (req, res) => {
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
app.post('/api/ai/translate-course', aiGuard, async (req, res) => {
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
// 3. 2-Level No-Credit-Card Free-Tier Failover + Live API Key & Model Health Checker
//    Strictly 1 API key per provider, rotating across ALL free models per key.
//    Shared secrets stay server-side only (never logged/returned).
// ---------------------------------------------------------------------------
type RouterProviderId = 'gemini' | 'groq' | 'sambanova' | 'cohere' | 'mistral';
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

const ROUTER_GEMINI_MODELS = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
] as const;
const ROUTER_GROQ_MODELS = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b',
] as const;
const ROUTER_SAMBANOVA_FALLBACK_MODELS = [
  'Meta-Llama-3.3-70B-Instruct',
  'Meta-Llama-3.1-8B-Instruct',
] as const;
const ROUTER_COHERE_MODELS = [
  'command-a-03-2025',
  'command-r-plus',
] as const;
const ROUTER_MISTRAL_MODELS = [
  'mistral-small-latest',
  'open-mistral-nemo',
] as const;

const ROUTER_STATIC_TOTAL_MODELS =
  ROUTER_GEMINI_MODELS.length +
  ROUTER_GROQ_MODELS.length +
  ROUTER_SAMBANOVA_FALLBACK_MODELS.length +
  ROUTER_COHERE_MODELS.length +
  ROUTER_MISTRAL_MODELS.length;

const modelCooldownMap = new Map<string, number>();
const chatIpRateBuckets = new Map<string, number[]>();
const chatPromptCache = new Map<
  string,
  {value: {text: string; providerUsed: string; modelUsed: string; triedCount: number}; expiresAt: number}
>();
let cachedSambaNovaModels: {models: string[]; expiresAt: number} | null = null;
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
    GROQ_API_KEY: Boolean(process.env.GROQ_API_KEY?.trim()),
    SAMBANOVA_API_KEY: Boolean(process.env.SAMBANOVA_API_KEY?.trim()),
    COHERE_API_KEY: Boolean(process.env.COHERE_API_KEY?.trim()),
    MISTRAL_API_KEY: Boolean(process.env.MISTRAL_API_KEY?.trim()),
    TAVILY_API_KEY: Boolean(process.env.TAVILY_API_KEY?.trim()),
    EXA_API_KEY: Boolean(process.env.EXA_API_KEY?.trim()),
    SERPER_API_KEY: Boolean(process.env.SERPER_API_KEY?.trim()),
    CLOUDFLARE_AI_URL: Boolean(process.env.CLOUDFLARE_AI_URL?.trim()),
    NVIDIA_NIM_API_KEY: Boolean(process.env.NVIDIA_NIM_API_KEY?.trim()),
    QWEN_CLOUD_URL: Boolean(process.env.QWEN_CLOUD_URL?.trim()),
    TURNSTILE_SECRET_KEY: Boolean(process.env.TURNSTILE_SECRET_KEY?.trim()),
    ADMIN_VERIFY_TOKEN: Boolean(process.env.ADMIN_VERIFY_TOKEN?.trim()),
  };
}

function getOpenAICompatibleUrl(provider: Exclude<RouterProviderId, 'gemini'>): string {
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

async function resolveSambaNovaModels(apiKey: string, bypassCache = false): Promise<string[]> {
  if (!bypassCache && cachedSambaNovaModels && cachedSambaNovaModels.expiresAt > Date.now()) {
    return cachedSambaNovaModels.models;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch('https://api.sambanova.ai/v1/models', {
      method: 'GET',
      headers: {Authorization: `Bearer ${apiKey}`},
      signal: controller.signal,
    });
    if (!res.ok) return [...ROUTER_SAMBANOVA_FALLBACK_MODELS];
    const data = (await res.json()) as {data?: Array<{id?: string}>};
    const ids = (data.data ?? [])
      .map((m) => String(m.id || '').trim())
      .filter((id) => id.length > 0 && !/embed|whisper|audio|guard|vision/i.test(id))
      .slice(0, 5);
    const chosen = ids.length > 0 ? ids : [...ROUTER_SAMBANOVA_FALLBACK_MODELS];
    if (!bypassCache) {
      cachedSambaNovaModels = {models: chosen, expiresAt: Date.now() + 30 * 60_000};
    }
    return chosen;
  } catch {
    return [...ROUTER_SAMBANOVA_FALLBACK_MODELS];
  } finally {
    clearTimeout(timer);
  }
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

function getServerProviderOrder(languageCode: string, effort: string): RouterProviderId[] {
  const lang = String(languageCode || 'en').toLowerCase().trim();
  const multilingualOrDeep =
    effort === 'deep' ||
    lang.startsWith('ta') ||
    lang.startsWith('si') ||
    (lang !== 'en' && !lang.startsWith('en-'));
  // Tamil / Sinhala / Multilingual / Deep Chef: Gemini -> Cohere -> Groq -> SambaNova -> Mistral
  // Fast Chat: Gemini -> Groq -> Mistral -> SambaNova -> Cohere
  return multilingualOrDeep
    ? ['gemini', 'cohere', 'groq', 'sambanova', 'mistral']
    : ['gemini', 'groq', 'mistral', 'sambanova', 'cohere'];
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
  maxTokens?: number;
  timeoutMs: number;
  responseFormat?: {type: string} | null;
}): Promise<RouterCallOutcome> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);
  try {
    const effectiveMaxTokens = Math.max(1600, params.maxTokens ?? 2048);
    const body: Record<string, unknown> = {
      model: params.model,
      messages: [
        ...(params.systemPrompt ? [{role: 'system', content: params.systemPrompt}] : []),
        {role: 'user', content: params.userPrompt},
      ],
      max_tokens: effectiveMaxTokens,
    };
    if (params.responseFormat) {
      body.response_format = params.responseFormat;
    }
    let res = await fetch(params.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    // If model rejects response_format with HTTP 400, retry once without it
    if (res.status === 400 && body.response_format) {
      console.warn(`[router] ${params.model} rejected response_format with HTTP 400, retrying once without it...`);
      const bodyNoFormat = {...body};
      delete bodyNoFormat.response_format;
      res = await fetch(params.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.apiKey}`,
        },
        body: JSON.stringify(bodyNoFormat),
        signal: controller.signal,
      });
    }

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
        const errJson = (await res.json()) as {error?: {message?: string} | string; message?: string};
        detail =
          typeof errJson?.error === 'string'
            ? errJson.error
            : errJson?.error?.message || errJson?.message || '';
      } catch {
        // ignore parse failure
      }
      const msg = detail ? `HTTP ${res.status}: ${detail.slice(0, 100)}` : `HTTP ${res.status}`;
      return {
        ok: false,
        status: res.status >= 400 && res.status < 500 && /deprecat|not.?found|does not exist|unknown model/i.test(msg) ? 'MODEL_UNAVAILABLE' : 'ERROR',
        httpStatus: res.status,
        errorMessage: msg,
        latencyMs,
      };
    }
    const data = (await res.json()) as {choices?: Array<{message?: {content?: string}; text?: string}>};
    const raw = data.choices?.[0]?.message?.content || data.choices?.[0]?.text || '';
    const text = raw
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, '')
      .trim();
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

function getServerProviderKey(provider: RouterProviderId): string {
  switch (provider) {
    case 'gemini':
      return process.env.GEMINI_API_KEY?.trim() || '';
    case 'groq':
      return process.env.GROQ_API_KEY?.trim() || '';
    case 'sambanova':
      return process.env.SAMBANOVA_API_KEY?.trim() || '';
    case 'cohere':
      return process.env.COHERE_API_KEY?.trim() || '';
    case 'mistral':
      return process.env.MISTRAL_API_KEY?.trim() || '';
  }
}

function getStaticModelsForProvider(provider: RouterProviderId): readonly string[] {
  switch (provider) {
    case 'gemini':
      return ROUTER_GEMINI_MODELS;
    case 'groq':
      return ROUTER_GROQ_MODELS;
    case 'sambanova':
      return ROUTER_SAMBANOVA_FALLBACK_MODELS;
    case 'cohere':
      return ROUTER_COHERE_MODELS;
    case 'mistral':
      return ROUTER_MISTRAL_MODELS;
  }
}

async function verifyServerProviderPool(
  provider: RouterProviderId,
  overrideApiKey?: string
): Promise<RouterHealthResult[]> {
  const results: RouterHealthResult[] = [];
  const apiKey = overrideApiKey?.trim() || getServerProviderKey(provider);

  if (!apiKey) {
    for (const model of getStaticModelsForProvider(provider)) {
      results.push({provider, model, status: 'NOT_CONFIGURED', message: 'Key not configured'});
    }
    return results;
  }

  const models =
    provider === 'sambanova'
      ? await resolveSambaNovaModels(apiKey, Boolean(overrideApiKey))
      : [...getStaticModelsForProvider(provider)];

  let keyInvalid = false;
  for (const model of models) {
    if (keyInvalid) {
      results.push({provider, model, status: 'INVALID_KEY', message: 'Skipped (provider key invalid)'});
      continue;
    }

    let outcome: RouterCallOutcome;
    if (provider === 'gemini') {
      outcome = await callServerGeminiSingleModel({
        apiKey,
        model,
        systemPrompt: '',
        userPrompt: 'Reply with OK',
        thinkingLevel: 'minimal',
        maxOutputTokens: model === 'gemini-helium' || model === 'gemini-3.5-flash-lite' ? 16 : 64,
        timeoutMs: 8000,
      });
    } else {
      outcome = await callServerOpenAIProvider({
        url: getOpenAICompatibleUrl(provider),
        apiKey,
        model,
        systemPrompt: '',
        userPrompt: 'Reply with OK',
        maxTokens: 5,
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

// GET /api/health/providers — boolean secret availability + SQLite DB & live web lookup status
app.get('/api/health/providers', (_req, res) => {
  const db = getDatabaseStats();
  res.json({
    ok: true,
    db: {
      engine: db.engine,
      status: db.ready ? 'ready' : 'fallback',
      recipeCount: db.recipeCount,
      savedCount: db.savedCount,
      courseDoneCount: db.courseDoneCount,
    },
    webLookup: getWebSearchStatus(),
    configured: getConfiguredFlags(),
    gemini: {
      configured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      status: lastGeminiFailure
        ? lastGeminiFailure.status
        : process.env.GEMINI_API_KEY?.trim()
          ? 200
          : 401,
      message: lastGeminiFailure
        ? lastGeminiFailure.message
        : process.env.GEMINI_API_KEY?.trim()
          ? 'Configured'
          : 'GEMINI_API_KEY not configured',
    },
    verifiedAt: serverVerifiedState?.verifiedAt ?? null,
    results: serverVerifiedState?.results ?? [],
    readyCount: serverVerifiedState
      ? serverVerifiedState.results.filter((r) => r.status === 'OK').length
      : 0,
    totalCount: serverVerifiedState?.results.length || ROUTER_STATIC_TOTAL_MODELS,
  });
});

// POST /api/health/verify — live 5-token ping across every model in each configured single key (1/min throttle)
app.post('/api/health/verify', requireAiRole('admin'), async (req, res) => {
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
      totalCount: serverVerifiedState.results.length,
    });
    return;
  }

  serverLastVerifyAt = now;
  const [geminiRes, groqRes, sambaRes, cohereRes, mistralRes] = await Promise.all([
    verifyServerProviderPool('gemini'),
    verifyServerProviderPool('groq'),
    verifyServerProviderPool('sambanova'),
    verifyServerProviderPool('cohere'),
    verifyServerProviderPool('mistral'),
  ]);

  const allResults = [...geminiRes, ...groqRes, ...sambaRes, ...cohereRes, ...mistralRes];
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
    totalCount: allResults.length,
  });
});

// POST /api/ai/test-byok — stateless single-key verification (never logged or stored)
app.post('/api/ai/test-byok', requireAiRole('admin'), async (req, res) => {
  const rate = checkChatIpLimit(req);
  if (!rate.allowed) {
    res.status(429).json({error: 'Rate limit exceeded. Try again shortly.', retryAfterSeconds: rate.retryAfterSeconds});
    return;
  }

  const provider = String(req.body?.provider || '') as RouterProviderId;
  const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
  if (!['gemini', 'groq', 'sambanova', 'cohere', 'mistral'].includes(provider)) {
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

// Multi-turn Kitchen Chef Chat with 2-level No-Credit-Card Free-Tier Failover
// Fast Chat: Gemini -> Groq -> Mistral -> SambaNova -> Cohere
// Tamil / Sinhala / Multilingual / Deep Chef: Gemini -> Cohere -> Groq -> SambaNova -> Mistral
app.post('/api/ai/chat', aiGuard, async (req, res) => {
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
  const maxTokens = effort === 'deep' ? 1600 : effort === 'balanced' ? 1000 : 600;
  const queryText = transcript || 'Give me one quick weeknight dinner tip.';

  const byokKeys: Record<RouterProviderId, string> = {
    gemini: String(req.headers['x-byok-gemini'] || '').trim(),
    groq: String(req.headers['x-byok-groq'] || '').trim(),
    sambanova: String(req.headers['x-byok-sambanova'] || '').trim(),
    cohere: String(req.headers['x-byok-cohere'] || '').trim(),
    mistral: String(req.headers['x-byok-mistral'] || '').trim(),
  };
  const hasByok = Object.values(byokKeys).some(Boolean);

  // 10-minute prompt cache (normalized language + effort + query hash)
  const normalizedKey = crypto
    .createHash('sha256')
    .update(`${String(languageCode).toLowerCase()}|${effort}|${queryText.toLowerCase().replace(/\s+/g, ' ').trim()}`)
    .digest('hex');

  if (!hasByok) {
    const dbCached = readAiCache(normalizedKey);
    if (dbCached && dbCached.text) {
      res.json({
        reply: dbCached.text,
        text: dbCached.text,
        providerUsed: dbCached.provider,
        modelUsed: dbCached.model,
        cached: true,
        triedCount: 0,
        sources: [],
      });
      return;
    }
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
    writeAiCache(normalizedKey, text, providerUsed, modelUsed, 600_000);
    if (chatPromptCache.size >= 100) {
      const oldest = chatPromptCache.keys().next().value;
      if (oldest) chatPromptCache.delete(oldest);
    }
    chatPromptCache.set(normalizedKey, {
      value: {text, providerUsed, modelUsed, triedCount},
      expiresAt: Date.now() + 600_000,
    });
  };

  const chainDeadline = Date.now() + AI_CHAIN_MAX_WAIT_MS;
  const providerOrder = getServerProviderOrder(String(languageCode), effort);
  let triedCount = 0;
  let switchCount = 0;
  let sawTimeout = false;
  let lastError = 'No AI providers configured.';

  outerChat: for (const provider of providerOrder) {
    const usingByok = Boolean(byokKeys[provider]);
    if (!usingByok && serverVerifiedState?.invalidProviders?.[provider]) continue;

    const apiKey = byokKeys[provider] || getServerProviderKey(provider);
    if (!apiKey) continue;

    const models =
      provider === 'sambanova'
        ? await resolveSambaNovaModels(apiKey, usingByok)
        : [...getStaticModelsForProvider(provider)];

    for (const model of models) {
      if (!usingByok && serverVerifiedState?.unavailableModels?.[`${provider}:${model}`]) continue;
      if (isModelCoolingDown(provider, model)) continue;

      const remainingMs = chainDeadline - Date.now();
      if (remainingMs < 1500) {
        sawTimeout = true;
        break outerChat;
      }
      const perCallTimeout = Math.min(PROVIDER_TIMEOUT_MS, remainingMs);

      triedCount++;
      let outcome: RouterCallOutcome;
      if (provider === 'gemini') {
        outcome = await callServerGeminiSingleModel({
          apiKey,
          model,
          systemPrompt,
          userPrompt: queryText,
          thinkingLevel,
          timeoutMs: perCallTimeout,
        });
      } else {
        outcome = await callServerOpenAIProvider({
          url: getOpenAICompatibleUrl(provider),
          apiKey,
          model,
          systemPrompt,
          userPrompt: queryText,
          maxTokens,
          timeoutMs: perCallTimeout,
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
      if (outcome.status === 'TIMEOUT') sawTimeout = true;
      if (
        outcome.status === 'RATE_LIMITED' ||
        (outcome.httpStatus && outcome.httpStatus >= 500) ||
        outcome.status === 'TIMEOUT'
      ) {
        markModelCooldown(provider, model, outcome.retryAfterSeconds);
      }

      if (outcome.status === 'RATE_LIMITED' || outcome.status === 'TIMEOUT' || outcome.status === 'ERROR') {
        switchCount++;
        if (switchCount > 1) break outerChat;
      }
    }
  }

  // Optional final self-hosted proxy fallbacks if time budget still allows
  if (chainDeadline - Date.now() >= 2500 && switchCount <= 1) {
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
  }

  if (sawTimeout || chainDeadline - Date.now() <= 0) {
    res.status(504).json({
      error: TIMEOUT_USER_MESSAGE,
      timedOut: true,
      triedCount,
    });
    return;
  }

  res.status(triedCount === 0 ? 503 : 502).json({
    error: lastError,
    triedCount,
  });
});

// 4. Text-to-Speech Step Read-Aloud (gemini-3.8-flash-lite-tts on v1beta, 30s timeout)
app.post('/api/ai/tts', aiGuard, async (req, res) => {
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

app.post('/api/ai/semantic-match', aiGuard, async (req, res) => {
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
app.post('/api/ai/camera-coach', aiGuard, async (req, res) => {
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
app.post('/api/ai/rescue-solve', aiGuard, async (req, res) => {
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
app.post('/api/ai/cloudflare-translate', aiGuard, async (req, res) => {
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
app.post('/api/ai/translate-text', aiGuard, async (req, res) => {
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
app.post('/api/ai/customize-recipe', aiGuard, async (req, res) => {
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

// Safe JSON error handler for malformed requests or unexpected API errors (no stack traces)
app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const errObj = err as {type?: string; status?: number; statusCode?: number};
  const status =
    errObj?.type === 'entity.parse.failed'
      ? 400
      : typeof errObj?.status === 'number' && errObj.status >= 400 && errObj.status < 600
        ? errObj.status
        : typeof errObj?.statusCode === 'number' && errObj.statusCode >= 400 && errObj.statusCode < 600
          ? errObj.statusCode
          : 500;
  const fallback =
    status === 400
      ? 'Invalid request format. Please check your input and try again.'
      : 'Something went wrong. Please try again.';
  if (req.path.startsWith('/api/')) {
    res.status(status).json({ok: false, error: status === 400 ? fallback : toSafeErrorMessage(err, fallback)});
    return;
  }
  next(err);
});

// Mount Vite middleware in dev or static dist in production
async function startServer() {
  const dbStatus = initDatabase();
  if (dbStatus.ready) {
    console.log(`[kitchenai-db] SQLite ready (${dbStatus.recipeCount} recipes indexed in recipes.db)`);
  }
  if (!isProduction) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true, hmr: false},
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
