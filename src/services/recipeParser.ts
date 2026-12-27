import {TASTE_MATCH_SWAPS} from '../data/substitutions';
import {get3VideoTutorials} from './videoLinks';
import type {
  AIEngineTag,
  AllergyFlag,
  CuisineType,
  Ingredient,
  MealGoal,
  Recipe,
  SpiceScaleMode,
} from '../types/kitchen';

const VALID_CUISINES: CuisineType[] = ['Sri Lankan', 'South Asian', 'Italian', 'Fusion'];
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

export const PROVIDER_TIMEOUT_MS = 25000;

/**
 * Wraps an async operation in a strict AbortController timeout (default 25s).
 */
export async function withAbortTimeout<T>(
  task: (signal: AbortSignal) => Promise<T>,
  timeoutMs = PROVIDER_TIMEOUT_MS
): Promise<T> {
  const controller = new AbortController();
  const seconds = Math.max(1, Math.round(timeoutMs / 1000));
  const timer = setTimeout(
    () => controller.abort(new Error(`Timeout after ${seconds}s`)),
    timeoutMs
  );
  try {
    return await task(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Strips <think>...</think> blocks, markdown code fences (```json ... ```),
 * and any surrounding prose before parsing a JSON object string.
 */
export function stripModelArtifacts(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';

  // Remove closed <think>...</think> blocks (case-insensitive, multiline)
  let cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');

  // If an unclosed <think> block ran out of tokens, drop everything from <think> onward
  const unclosedThink = cleaned.search(/<think>/i);
  if (unclosedThink !== -1) {
    cleaned = cleaned.slice(0, unclosedThink);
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
    const cleaned = stripModelArtifacts(raw);
    if (!cleaned) {
      return {recipe: null, error: 'Empty output after stripping <think> / prose'};
    }
    try {
      const candidate = JSON.parse(cleaned);
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsed = candidate as Record<string, unknown>;
      } else {
        return {recipe: null, error: 'JSON parse error: root value is not an object'};
      }
    } catch (err) {
      return {
        recipe: null,
        error: `JSON parse error (${err instanceof Error ? err.message : 'invalid JSON'})`,
      };
    }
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
      const name = typeof ing.name === 'string' ? ing.name.trim() : '';
      if (!name) return null;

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

      const qty = Number(ing.baseQuantity);
      const price = Number(ing.basePriceUSD);
      const swaps = attachKnownSwaps(name);

      return {
        id: String(ing.id || `ing-${idx + 1}`).replace(/\s+/g, '-').toLowerCase(),
        name,
        baseQuantity: Number.isFinite(qty) && qty > 0 ? qty : 1,
        unit: String(ing.unit || 'unit').trim() || 'unit',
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
      const dur = Number(st.durationSeconds);
      return {
        index: idx + 1,
        instruction,
        durationSeconds: Number.isFinite(dur) && dur > 0 ? Math.round(dur) : undefined,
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

  return {
    id,
    title,
    localizedTitles: {
      en: title,
      [opts.languageCode]: localizedTitle,
    },
    cuisine,
    difficulty,
    prepMinutes: Math.max(1, Math.round(Number(parsed.prepMinutes) || 10)),
    cookMinutes: Math.max(1, Math.round(Number(parsed.cookMinutes) || 15)),
    baseServings: Math.max(1, Math.round(Number(parsed.baseServings) || 2)),
    description:
      typeof parsed.description === 'string' && parsed.description.trim()
        ? parsed.description.trim()
        : `Home-cooked ${cuisine} dish tailored to your kitchen ingredients.`,
    accentColor: cuisine === 'Italian' ? '#C05621' : cuisine === 'Fusion' ? '#F58220' : '#1B7A43',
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
 * under 900 tokens and parse deterministically.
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
  return `${prefix}Create ONE concise home-cooked recipe as valid JSON ONLY (no markdown fences, no commentary).
Ingredients available: ${params.ingredients.join(', ') || 'eggs, rice, garlic, onion'}.
Extra request: ${String(params.freeText || '').slice(0, 200)}.
Cuisine: ${params.cuisine}. Fusion twist: ${params.inventFusion ? 'YES' : 'NO'}. Spice: ${params.spiceLevel}. Goal: ${params.mealGoal}.
Language for localizedTitle/description/ingredients/steps: ${params.languageName} (keep "title" in clear English).
Keep 5-8 ingredients and 4-6 short steps so JSON fits cleanly under 900 tokens. Set realistic basePriceUSD per ingredient for 2 servings (0.15-3.0). Include 74°C/165°F safetyNote if meat/poultry is used.
Schema keys: title, localizedTitle, cuisine ("Sri Lankan"|"South Asian"|"Italian"|"Fusion"), difficulty ("Easy"|"Medium"|"Chef"), prepMinutes, cookMinutes, baseServings, description, ingredients ([{id,name,baseQuantity,unit,spiceScaleMode("linear"|"spice"|"salt"|"fixed"),category,basePriceUSD,allergyFlags,importedItalian}]), steps ([{index,instruction,durationSeconds,timerLabel,tip,safetyNote}]), nutrition ({calories,proteinG,carbsG,fatG,fiberG,oilLevel,sugarLevel}), safetyAlerts ([string]).`;
}
