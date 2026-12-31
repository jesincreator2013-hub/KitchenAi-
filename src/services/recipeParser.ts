import {TASTE_MATCH_SWAPS} from '../data/substitutions';
import {get3VideoTutorials} from './videoLinks';
import {
  AI_PROVIDER_TIMEOUT_MS,
  TIMEOUT_USER_MESSAGE,
  isAbortError,
} from '../utils/safeFetch';
import type {
  AIEngineTag,
  AllergyFlag,
  CuisineType,
  Ingredient,
  MealGoal,
  Recipe,
  SpiceScaleMode,
} from '../types/kitchen';

const VALID_CUISINES: CuisineType[] = [
  'Sri Lankan',
  'Indian',
  'South Asian',
  'Italian',
  'Fusion',
  'Sweets',
  'Cakes & Baking',
  'Global',
];
const VALID_DIFFICULTIES = ['Easy', 'Medium', 'Chef'] as const;
const VALID_SCALE_MODES: SpiceScaleMode[] = ['linear', 'spice', 'salt', 'fixed'];
const VALID_CATEGORIES: Ingredient['category'][] = [
  'protein',
  'grain',
  'produce',
  'dairy',
  'spice',
  'pantry',
  'oil',
  'herb',
];
const VALID_ALLERGY_FLAGS: AllergyFlag[] = ['dairy', 'gluten', 'nuts', 'egg', 'shellfish', 'soy'];
const VALID_BALANCE = ['balanced', 'moderate', 'rich'] as const;

export const PROVIDER_TIMEOUT_MS = AI_PROVIDER_TIMEOUT_MS;

/**
 * Wraps an async operation in a strict AbortController timeout (default 25s).
 * Supports optional external cancellation signal and always clears timers in finally.
 */
export async function withAbortTimeout<T>(
  task: (signal: AbortSignal) => Promise<T>,
  timeoutMs = PROVIDER_TIMEOUT_MS,
  externalSignal?: AbortSignal
): Promise<T> {
  if (externalSignal?.aborted) {
    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    controller.abort(abortErr);
  };
  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, {once: true});
  }

  const timer = setTimeout(() => {
    timedOut = true;
    const timeoutErr = new Error(TIMEOUT_USER_MESSAGE);
    timeoutErr.name = 'TimeoutError';
    controller.abort(timeoutErr);
  }, Math.max(100, timeoutMs));

  try {
    return await task(controller.signal);
  } catch (err) {
    if (externalSignal?.aborted && !timedOut) {
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    if (timedOut || isAbortError(err)) {
      const timeoutErr = new Error(TIMEOUT_USER_MESSAGE);
      timeoutErr.name = 'TimeoutError';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Strips <think>...</think> and <reasoning>...</reasoning> blocks, markdown code fences (```json ... ```),
 * and any surrounding prose before parsing a JSON object string.
 */
export function stripModelArtifacts(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';

  // Remove closed <think>...</think> and <reasoning>...</reasoning> blocks (case-insensitive, multiline)
  let cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, '');

  // If an unclosed <think> or <reasoning> block ran out of tokens, drop everything from that tag onward
  const unclosedThink = cleaned.search(/<think>/i);
  if (unclosedThink !== -1) {
    cleaned = cleaned.slice(0, unclosedThink);
  }
  const unclosedReasoning = cleaned.search(/<reasoning>/i);
  if (unclosedReasoning !== -1) {
    cleaned = cleaned.slice(0, unclosedReasoning);
  }

  // Strip ```json ... ``` or ``` ... ``` fences
  cleaned = cleaned.replace(/```(?:json)?\s*/gi, '').replace(/```/g, '').trim();

  // Extract outermost JSON object if extra text wraps it
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }

  return cleaned.trim();
}

/**
 * Bulletproof helper to extract and parse JSON from AI model outputs:
 * 1. Removes <think>...</think> and <reasoning>...</reasoning> blocks.
 * 2. Strips markdown code fences (```json ... ``` or ``` ... ```).
 * 3. Tries direct JSON.parse first.
 * 4. If direct parse fails, extracts substring from first '{' to last '}' and parses again.
 * 5. Returns null instead of throwing an uncaught error.
 */
export function extractAndParseJson<T = Record<string, unknown>>(rawText: unknown): T | null {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    if (rawText && typeof rawText === 'object' && !Array.isArray(rawText)) {
      return rawText as T;
    }
    return null;
  }

  // Remove closed <think> and <reasoning> blocks
  let cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, '');

  // Drop unclosed <think> or <reasoning>
  const unclosedThink = cleaned.search(/<think>/i);
  if (unclosedThink !== -1) {
    cleaned = cleaned.slice(0, unclosedThink);
  }
  const unclosedReasoning = cleaned.search(/<reasoning>/i);
  if (unclosedReasoning !== -1) {
    cleaned = cleaned.slice(0, unclosedReasoning);
  }

  // Strip markdown code fences
  cleaned = cleaned.replace(/```(?:json)?\s*/gi, '').replace(/```/g, '').trim();
  if (!cleaned) return null;

  // Try direct parse first
  try {
    const direct = JSON.parse(cleaned);
    if (direct && typeof direct === 'object') {
      return direct as T;
    }
  } catch {
    // continue to brace extraction
  }

  // Slices from first '{' to last '}'
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const candidate = cleaned.slice(firstBrace, lastBrace + 1);
    try {
      const parsedCandidate = JSON.parse(candidate);
      if (parsedCandidate && typeof parsedCandidate === 'object') {
        return parsedCandidate as T;
      }
    } catch {
      // return null below
    }
  }

  return null;
}

function attachKnownSwaps(name: string) {
  const lower = name.toLowerCase();
  if (lower.includes('parmesan') || lower.includes('pecorino')) return TASTE_MATCH_SWAPS.parmesan;
  if (lower.includes('heavy cream') || lower.includes('whipping cream')) {
    return TASTE_MATCH_SWAPS['heavy-cream'];
  }
  if (lower.includes('fresh basil') || lower === 'basil') return TASTE_MATCH_SWAPS['fresh-basil'];
  if (lower.includes('olive oil')) return TASTE_MATCH_SWAPS['olive-oil'];
  if (lower.includes('ricotta')) return TASTE_MATCH_SWAPS.ricotta;
  return [];
}

export interface ParseRecipeDetailedResult {
  recipe: Recipe | null;
  error?: string;
}

/**
 * Parses raw text or JSON object from any AI tier, strips <think> blocks and fences,
 * slices first '{' to last '}', validates required fields, and reports exact parse errors.
 */
export function parseAndValidateRecipeDetailed(
  raw: unknown,
  opts: {
    languageCode: string;
    mealGoal: MealGoal;
    engineUsed: AIEngineTag;
    idPrefix?: string;
  }
): ParseRecipeDetailedResult {
  let parsed: Record<string, unknown> | null = null;

  if (typeof raw === 'string') {
    const candidate = extractAndParseJson<Record<string, unknown>>(raw);
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      return {recipe: null, error: 'JSON parse error: invalid or incomplete JSON object'};
    }
    parsed = candidate;
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    parsed = raw as Record<string, unknown>;
  }

  if (!parsed) {
    return {recipe: null, error: 'JSON parse error: unreadable response payload'};
  }

  const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
  const rawIngredients = Array.isArray(parsed.ingredients) ? parsed.ingredients : [];
  const rawSteps = Array.isArray(parsed.steps) ? parsed.steps : [];

  if (!title || rawIngredients.length === 0 || rawSteps.length === 0) {
    return {
      recipe: null,
      error: 'JSON parse error: missing title, ingredients, or steps',
    };
  }

  const recipe = buildValidatedRecipeFromObject(parsed, title, rawIngredients, rawSteps, opts);
  if (!recipe) {
    return {recipe: null, error: 'JSON parse error: invalid ingredients or steps array'};
  }
  return {recipe};
}

export function parseAndValidateRecipe(
  raw: unknown,
  opts: {
    languageCode: string;
    mealGoal: MealGoal;
    engineUsed: AIEngineTag;
    idPrefix?: string;
  }
): Recipe | null {
  return parseAndValidateRecipeDetailed(raw, opts).recipe;
}

function buildValidatedRecipeFromObject(
  parsed: Record<string, unknown>,
  title: string,
  rawIngredients: unknown[],
  rawSteps: unknown[],
  opts: {
    languageCode: string;
    mealGoal: MealGoal;
    engineUsed: AIEngineTag;
    idPrefix?: string;
  }
): Recipe | null {

  const ingredients: Ingredient[] = rawIngredients
    .map((entry, idx): Ingredient | null => {
      if (!entry || typeof entry !== 'object') return null;
      const ing = entry as Record<string, unknown>;
      const rawName =
        typeof ing.name === 'string' && ing.name.trim()
          ? ing.name.trim()
          : typeof ing.item === 'string' && ing.item.trim()
            ? ing.item.trim()
            : '';
      if (!rawName) return null;

      const scaleCandidate = String(ing.spiceScaleMode || 'linear');
      const spiceScaleMode: SpiceScaleMode = VALID_SCALE_MODES.includes(scaleCandidate as SpiceScaleMode)
        ? (scaleCandidate as SpiceScaleMode)
        : 'linear';

      const catCandidate = String(ing.category || 'produce');
      const category: Ingredient['category'] = VALID_CATEGORIES.includes(
        catCandidate as Ingredient['category']
      )
        ? (catCandidate as Ingredient['category'])
        : 'produce';

      const allergyFlags: AllergyFlag[] = Array.isArray(ing.allergyFlags)
        ? ing.allergyFlags.filter((f): f is AllergyFlag =>
            VALID_ALLERGY_FLAGS.includes(String(f) as AllergyFlag)
          )
        : [];

      const rawAmount = ing.baseQuantity ?? ing.amount;
      const parsedNum =
        typeof rawAmount === 'number'
          ? rawAmount
          : typeof rawAmount === 'string'
            ? Number.parseFloat(rawAmount.replace(/[^\d.]/g, ''))
            : NaN;
      const qty = Number.isFinite(parsedNum) && parsedNum > 0 ? parsedNum : 1;
      const unitRaw = String(ing.unit || '').trim();
      const isToTaste =
        String(rawAmount ?? '').toLowerCase().includes('to taste') ||
        unitRaw.toLowerCase().includes('to taste');
      const price = Number(ing.basePriceUSD);
      const swaps = attachKnownSwaps(rawName);
      const notes = typeof ing.notes === 'string' && ing.notes.trim() ? ing.notes.trim() : undefined;

      return {
        id: String(ing.id || `ing-${idx + 1}`).replace(/\s+/g, '-').toLowerCase(),
        name: rawName,
        baseQuantity: qty,
        amount:
          typeof rawAmount === 'string' && rawAmount.trim()
            ? rawAmount.trim()
            : String(qty),
        unit: isToTaste ? 'to taste' : unitRaw || 'unit',
        notes,
        spiceScaleMode,
        category,
        basePriceUSD: Number.isFinite(price) && price > 0 ? Math.min(25, Math.max(0.1, price)) : 0.45,
        allergyFlags,
        substitutions: swaps,
        importedItalian: Boolean(ing.importedItalian) || swaps.length > 0,
      };
    })
    .filter((x): x is Ingredient => x !== null);

  const steps = rawSteps
    .map((entry, idx) => {
      if (typeof entry === 'string' && entry.trim()) {
        return {index: idx + 1, instruction: entry.trim()};
      }
      if (!entry || typeof entry !== 'object') return null;
      const st = entry as Record<string, unknown>;
      const instruction = typeof st.instruction === 'string' ? st.instruction.trim() : '';
      if (!instruction) return null;
      const durSec = Number(st.durationSeconds);
      const durMin = Number(st.durationMinutes);
      const durationMinutes =
        Number.isFinite(durMin) && durMin > 0
          ? Math.round(durMin)
          : Number.isFinite(durSec) && durSec > 0
            ? Math.max(1, Math.round(durSec / 60))
            : undefined;
      const durationSeconds =
        Number.isFinite(durSec) && durSec > 0
          ? Math.round(durSec)
          : durationMinutes
            ? durationMinutes * 60
            : undefined;
      const heatRaw = String(st.heatLevel || '').trim();
      const heatLevel: 'Low' | 'Medium' | 'High' | undefined =
        heatRaw === 'Low' || heatRaw === 'Medium' || heatRaw === 'High'
          ? heatRaw
          : undefined;
      return {
        index: Math.max(1, Math.round(Number(st.stepNumber ?? st.index ?? idx + 1))),
        instruction,
        durationSeconds,
        durationMinutes,
        heatLevel,
        timerLabel: typeof st.timerLabel === 'string' && st.timerLabel.trim() ? st.timerLabel.trim() : undefined,
        tip: typeof st.tip === 'string' && st.tip.trim() ? st.tip.trim() : undefined,
        safetyNote:
          typeof st.safetyNote === 'string' && st.safetyNote.trim() ? st.safetyNote.trim() : undefined,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  if (ingredients.length === 0 || steps.length === 0) return null;

  const cuisineRaw = String(parsed.cuisine || 'Fusion');
  const cuisine: CuisineType = VALID_CUISINES.includes(cuisineRaw as CuisineType)
    ? (cuisineRaw as CuisineType)
    : 'Fusion';

  const diffRaw = String(parsed.difficulty || 'Easy');
  const difficulty: Recipe['difficulty'] = (VALID_DIFFICULTIES as readonly string[]).includes(diffRaw)
    ? (diffRaw as Recipe['difficulty'])
    : 'Easy';

  const nutRaw = (parsed.nutrition && typeof parsed.nutrition === 'object'
    ? parsed.nutrition
    : {}) as Record<string, unknown>;

  const oilRaw = String(nutRaw.oilLevel || 'balanced');
  const sugarRaw = String(nutRaw.sugarLevel || 'balanced');

  const localizedTitle =
    typeof parsed.localizedTitle === 'string' && parsed.localizedTitle.trim()
      ? parsed.localizedTitle.trim()
      : title;

  const id = `${opts.idPrefix || 'ai'}-${Date.now()}`;
  const hasMeat = [title, ...ingredients.map((i) => i.name)]
    .join(' ')
    .toLowerCase()
    .match(/\b(chicken|beef|pork|turkey|duck|lamb|mutton|meat|fish|prawn|shrimp)\b/);

  const alerts = Array.isArray(parsed.safetyAlerts)
    ? parsed.safetyAlerts.filter((s): s is string => typeof s === 'string' && Boolean(s.trim()))
    : [];
  if (hasMeat && !alerts.some((a) => a.includes('74') || a.includes('165'))) {
    alerts.push('Cook meat/poultry to an internal temperature of 74°C (165°F) before serving.');
  }

  const equipment = Array.isArray(parsed.equipment)
    ? parsed.equipment.filter((e): e is string => typeof e === 'string' && Boolean(e.trim()))
    : undefined;
  const chefTips = Array.isArray(parsed.chefTips)
    ? parsed.chefTips.filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
    : undefined;
  const sourceTypeRaw = String(parsed.sourceType || '');
  const sourceType: Recipe['sourceType'] =
    sourceTypeRaw === 'db' || sourceTypeRaw === 'web' || sourceTypeRaw === 'ai'
      ? sourceTypeRaw
      : 'ai';
  const imageUrl =
    typeof parsed.imageUrl === 'string' && /^https?:\/\//i.test(parsed.imageUrl.trim())
      ? parsed.imageUrl.trim()
      : undefined;
  const sourceUrl =
    typeof parsed.sourceUrl === 'string' && /^https?:\/\//i.test(parsed.sourceUrl.trim())
      ? parsed.sourceUrl.trim()
      : undefined;
  const category =
    typeof parsed.category === 'string' && parsed.category.trim()
      ? parsed.category.trim()
      : cuisine === 'Sweets'
        ? 'Sweets'
        : undefined;

  return {
    id,
    title,
    localizedTitles: {
      en: title,
      [opts.languageCode]: localizedTitle,
    },
    cuisine,
    category,
    difficulty,
    prepMinutes: Math.max(1, Math.round(Number(parsed.prepMinutes) || 10)),
    cookMinutes: Math.max(1, Math.round(Number(parsed.cookMinutes) || 15)),
    baseServings: Math.max(1, Math.round(Number(parsed.servings ?? parsed.baseServings) || 2)),
    description:
      typeof parsed.description === 'string' && parsed.description.trim()
        ? parsed.description.trim()
        : `Home-cooked ${cuisine} dish tailored to your kitchen ingredients.`,
    accentColor:
      cuisine === 'Italian'
        ? '#C05621'
        : cuisine === 'Sweets'
          ? '#B45309'
          : cuisine === 'Fusion'
            ? '#F58220'
            : '#1B7A43',
    imageUrl,
    sourceUrl,
    sourceType,
    equipment: equipment && equipment.length > 0 ? equipment : undefined,
    chefTips: chefTips && chefTips.length > 0 ? chefTips : undefined,
    ingredients,
    steps,
    nutrition: {
      calories: Math.max(50, Math.round(Number(nutRaw.calories) || 380)),
      proteinG: Math.max(0, Math.round(Number(nutRaw.proteinG) || 16)),
      carbsG: Math.max(0, Math.round(Number(nutRaw.carbsG) || 42)),
      fatG: Math.max(0, Math.round(Number(nutRaw.fatG) || 13)),
      fiberG: Math.max(0, Math.round(Number(nutRaw.fiberG) || 5)),
      oilLevel: (VALID_BALANCE as readonly string[]).includes(oilRaw)
        ? (oilRaw as Recipe['nutrition']['oilLevel'])
        : 'balanced',
      sugarLevel: (VALID_BALANCE as readonly string[]).includes(sugarRaw)
        ? (sugarRaw as Recipe['nutrition']['sugarLevel'])
        : 'balanced',
    },
    videoTutorials: get3VideoTutorials(id, title, localizedTitle, opts.languageCode),
    tags: [opts.mealGoal],
    confirmedCount: 1,
    verifiedSource: opts.engineUsed === 'Instant Offline' ? 'offline-composed' : 'ai-generated',
    engineUsed: opts.engineUsed,
    safetyAlerts: alerts.length > 0 ? alerts : undefined,
  };
}

/**
 * Shared concise recipe prompt used across cloud & local tiers so replies stay
 * under 1100 tokens, stay authentic, and parse deterministically.
 */
export function buildCompactRecipePrompt(params: {
  ingredients: string[];
  freeText?: string;
  languageName: string;
  cuisine: string;
  spiceLevel: string;
  mealGoal: string;
  inventFusion: boolean;
  noThinkPrefix?: boolean;
}): string {
  const prefix = params.noThinkPrefix ? '/no_think\n' : '';
  return `${prefix}Create ONE authentic home-cooked recipe as valid JSON ONLY (no markdown fences, no commentary).
Ingredients available: ${params.ingredients.join(', ') || 'eggs, rice, garlic, onion'}.
Extra request: ${String(params.freeText || '').slice(0, 220)}.
Cuisine: ${params.cuisine}. Fusion twist: ${params.inventFusion ? 'YES' : 'NO'}. Spice: ${params.spiceLevel}. Goal: ${params.mealGoal}.
AUTHENTICITY & PRECISION RULES:
- For Sri Lankan or Indian dishes, NEVER Westernize (do NOT add random butter, heavy cream, cheddar, or olive oil unless traditionally authentic).
- Compute ALL quantities in English digits with standard units (g, ml, tbsp, tsp, cup, °C) FIRST so measurements never scramble, and keep JSON keys and units in English.
- Translate ONLY user-facing text fields (localizedTitle, description, ingredient notes, step instructions, chefTips) to ${params.languageName} (keep "title" in clear English).
- Include 5-9 measured ingredients with exact numeric baseQuantity/amount and unit (exempt "to taste"), plus 4-7 numbered steps with heatLevel ("Low"|"Medium"|"High") and durationMinutes.
- Include realistic basePriceUSD per ingredient for 2 servings (0.15-3.0) and a 74°C/165°F safetyNote if meat/poultry is used.
Schema keys: title, localizedTitle, cuisine ("Sri Lankan"|"Indian"|"South Asian"|"Italian"|"Fusion"|"Sweets"|"Cakes & Baking"|"Global"), category, difficulty ("Easy"|"Medium"|"Chef"), servings, prepMinutes, cookMinutes, description, sourceType ("ai"), sourceUrl, imageUrl, equipment ([string]), chefTips ([string]), ingredients ([{id,name,item,baseQuantity,amount,unit,notes,spiceScaleMode("linear"|"spice"|"salt"|"fixed"),category,basePriceUSD,allergyFlags,importedItalian}]), steps ([{index,stepNumber,instruction,heatLevel("Low"|"Medium"|"High"),durationMinutes,durationSeconds,timerLabel,tip,safetyNote}]), nutrition ({calories,proteinG,carbsG,fatG,fiberG,oilLevel,sugarLevel}), safetyAlerts ([string]).`;
}
