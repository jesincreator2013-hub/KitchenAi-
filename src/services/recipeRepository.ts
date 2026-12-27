import {STARTER_RECIPES} from '../data/starterRecipes';
import {BAKING_RECIPES} from '../data/bakingRecipes';
import {TASTE_MATCH_SWAPS} from '../data/substitutions';
import {get3VideoTutorials} from './videoLinks';
import {withAbortTimeout} from './recipeParser';
import type {ContinentType, CuisineType, Ingredient, MealGoal, Recipe} from '../types/kitchen';

const CACHE_KEY = 'kitchenai_external_recipes_v1';
const THEMEALDB_BASE = 'https://www.themealdb.com/api/json/v1/1';
const CLOUD_CDN_BASE =
  ((import.meta as {env?: Record<string, string | undefined>}).env?.VITE_RECIPE_CLOUD_CDN_URL)?.trim() || '';

export interface RecipeChunkIndexEntry {
  chunkId: string;
  countryCode: string;
  cuisine: CuisineType;
  count: number;
  url: string;
}

export interface TheMealDBRawMeal {
  idMeal: string;
  strMeal: string;
  strCategory?: string;
  strArea?: string;
  strInstructions?: string;
  strMealThumb?: string;
  strYoutube?: string;
  [key: string]: string | null | undefined;
}

/**
 * Cuisine-matched crisp local fallback photography so no recipe card ever displays a broken image.
 */
export function getCuisineFallbackImage(cuisine: CuisineType): string {
  switch (cuisine) {
    case 'Italian':
      return '/src/assets/images/dish_tomato_basil_pasta_1798269569248.jpg';
    case 'Fusion':
      return '/src/assets/images/dish_deviled_chicken_pasta_1798269567064.jpg';
    case 'Sri Lankan':
      return '/src/assets/images/dish_egg_curry_1798269568124.jpg';
    case 'South Asian':
      return '/src/assets/images/dish_chicken_koththu_1798269570229.jpg';
    case 'Cakes & Baking':
      return '/src/assets/images/cake_vanilla_sponge_1798307116300.jpg';
    default:
      return '/src/assets/images/hero_kitchen_spread_1798269568714.jpg';
  }
}

function mapAreaAndCategoryToCuisine(area?: string, category?: string): CuisineType {
  const cat = String(category || '').toLowerCase();
  const a = String(area || '').toLowerCase();
  if (cat.includes('dessert')) return 'Cakes & Baking';
  if (a.includes('italian')) return 'Italian';
  if (a.includes('indian') || a.includes('pakistani')) return 'South Asian';
  if (a.includes('sri lankan')) return 'Sri Lankan';
  return 'Global';
}

export function inferContinent(areaOrCuisine?: string): ContinentType {
  const val = String(areaOrCuisine || '').toLowerCase();
  if (/sri lankan|south asian|indian|pakistani|japanese|chinese|thai|korean|vietnam|malay|filipino|asia/.test(val)) {
    return 'Asia';
  }
  if (/italian|french|spanish|greek|polish|portuguese|british|irish|german|dutch|europe|russian|croatian/.test(val)) {
    return 'Europe';
  }
  if (/moroccan|egyptian|kenyan|tunisian|ethiopian|nigerian|african|africa/.test(val)) {
    return 'Africa';
  }
  if (/american|canadian|mexican|jamaican|north america/.test(val)) {
    return 'North America';
  }
  if (/brazilian|peruvian|argentinian|colombian|venezuelan|south america/.test(val)) {
    return 'South America';
  }
  if (/australian|new zealand|oceania/.test(val)) {
    return 'Oceania';
  }
  return 'Asia';
}

function parseMeasureQuantity(raw?: string | null): {qty: number; unit: string} {
  const text = String(raw || '').trim();
  if (!text) return {qty: 1, unit: 'portion'};
  const match = text.match(/^(\d+(?:\.\d+)?)\s*(.*)$/);
  if (match) {
    return {qty: Math.max(0.25, Number(match[1]) || 1), unit: match[2].trim() || 'unit'};
  }
  return {qty: 1, unit: text};
}

function extractYoutubeId(url?: string | null): string | undefined {
  if (!url) return undefined;
  const match = url.match(/(?:v=|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  return match ? match[1] : undefined;
}

/**
 * Pure mapper converting a TheMealDB meal object into KitchenAI's Recipe schema
 * with deterministic country pricing base, Taste-Match swaps, nutrition estimates,
 * and 3 key-free YouTube tutorial links.
 */
export function mapMealDbToRecipe(meal: TheMealDBRawMeal, languageCode = 'en'): Recipe {
  const cuisine = mapAreaAndCategoryToCuisine(meal.strArea, meal.strCategory);
  const ingredients: Ingredient[] = [];

  for (let i = 1; i <= 20; i++) {
    const ingName = meal[`strIngredient${i}`]?.trim();
    if (!ingName) continue;
    const {qty, unit} = parseMeasureQuantity(meal[`strMeasure${i}`]);
    const lower = ingName.toLowerCase();
    const swaps = lower.includes('parmesan')
      ? TASTE_MATCH_SWAPS.parmesan
      : lower.includes('heavy cream') || lower.includes('double cream')
        ? TASTE_MATCH_SWAPS['heavy-cream']
        : lower.includes('basil')
          ? TASTE_MATCH_SWAPS['fresh-basil']
          : lower.includes('olive oil')
            ? TASTE_MATCH_SWAPS['olive-oil']
            : lower.includes('ricotta')
              ? TASTE_MATCH_SWAPS.ricotta
              : lower.includes('butter')
                ? TASTE_MATCH_SWAPS.butter
                : lower.includes('egg')
                  ? TASTE_MATCH_SWAPS.egg
                  : [];

    const isProtein = /\b(chicken|beef|pork|lamb|fish|salmon|prawn|shrimp|egg|tofu|lentil|bean)\b/.test(lower);
    const isSpice = /\b(salt|pepper|chili|chilli|turmeric|cumin|curry|paprika|spice|cinnamon)\b/.test(lower);

    ingredients.push({
      id: `mdb-${meal.idMeal}-ing-${i}`,
      name: ingName,
      baseQuantity: qty,
      unit,
      spiceScaleMode: lower.includes('salt') ? 'salt' : isSpice ? 'spice' : 'linear',
      category: isProtein ? 'protein' : isSpice ? 'spice' : 'produce',
      basePriceUSD: isProtein ? 1.4 : isSpice ? 0.15 : 0.45,
      allergyFlags: lower.includes('milk') || lower.includes('cream') || lower.includes('cheese')
        ? ['dairy']
        : lower.includes('egg')
          ? ['egg']
          : lower.includes('flour') || lower.includes('pasta')
            ? ['gluten']
            : [],
      substitutions: swaps,
      importedItalian: swaps.length > 0 && cuisine === 'Italian',
    });
  }

  const rawInstructions = String(meal.strInstructions || '')
    .split(/\r?\n+/)
    .map((line) => line.replace(/^STEP\s*\d+[:.-]?\s*/i, '').trim())
    .filter((line) => line.length > 8);

  const steps = (rawInstructions.length > 0 ? rawInstructions : ['Prep ingredients and cook gently until fragrant and thoroughly done.']).map(
    (instruction, idx) => ({
      index: idx + 1,
      instruction,
    })
  );

  const title = meal.strMeal.trim();
  const id = `mdb-${meal.idMeal}`;
  const hasMeat = [title, ...ingredients.map((i) => i.name)]
    .join(' ')
    .toLowerCase()
    .match(/\b(chicken|beef|pork|turkey|lamb|mutton|duck|meat|fish|prawn|shrimp)\b/);

  const tags: MealGoal[] = ['Balanced'];
  if (steps.length <= 5) tags.push('Quick <20 min');

  return {
    id,
    title,
    localizedTitles: {en: title, [languageCode]: title},
    cuisine,
    difficulty: steps.length > 7 ? 'Medium' : 'Easy',
    prepMinutes: 12,
    cookMinutes: Math.min(55, Math.max(12, steps.length * 5)),
    baseServings: 2,
    description: `${meal.strArea || 'Global'} ${meal.strCategory || 'home-cooked'} classic fetched live with step-by-step guide and local budget scaling.`,
    imageUrl: meal.strMealThumb || getCuisineFallbackImage(cuisine),
    accentColor: cuisine === 'Italian' ? '#C05621' : cuisine === 'Cakes & Baking' ? '#D97706' : '#1B7A43',
    ingredients,
    steps,
    nutrition: {
      calories: 360 + Math.min(220, ingredients.length * 16),
      proteinG: hasMeat ? 26 : 12,
      carbsG: 42,
      fatG: 14,
      fiberG: 5,
      oilLevel: 'balanced',
      sugarLevel: cuisine === 'Cakes & Baking' ? 'moderate' : 'balanced',
    },
    videoTutorials: get3VideoTutorials(id, title, title, languageCode, extractYoutubeId(meal.strYoutube)),
    tags,
    confirmedCount: 42,
    verifiedSource: 'starter',
    externalSource: 'themealdb',
    continent: inferContinent(meal.strArea || cuisine),
    regionLabel: meal.strArea || undefined,
    safetyAlerts: hasMeat
      ? ['Verify internal meat/poultry temperature reaches 74°C (165°F) before serving.']
      : undefined,
  };
}

function readExternalCache(): Recipe[] {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Recipe[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeExternalCache(recipes: Recipe[]): void {
  try {
    const unique = new Map<string, Recipe>();
    for (const r of recipes) unique.set(r.id, r);
    const trimmed = Array.from(unique.values()).slice(0, 80);
    localStorage.setItem(CACHE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Returns bundled flagship Sri Lankan, South Asian, Italian, Fusion, AND Cakes & Baking recipes first.
 */
export async function listStarterRecipes(languageCode: string): Promise<Recipe[]> {
  const combined = [...STARTER_RECIPES, ...BAKING_RECIPES];
  return combined.map((recipe) => {
    const localized = recipe.localizedTitles[languageCode] ?? recipe.title;
    return {
      ...recipe,
      videoTutorials: get3VideoTutorials(
        recipe.id,
        recipe.title,
        localized,
        languageCode,
        recipe.videoTutorials.find((v) => v.embedYoutubeId)?.embedYoutubeId
      ),
    };
  });
}

export function getCachedExternalRecipes(): Recipe[] {
  return readExternalCache();
}

export interface TheMealDBSearchResult {
  recipes: Recipe[];
  status: number;
  error?: string;
}

/**
 * Live key-free dish lookup against TheMealDB (`search.php?s=<dish>`).
 * Returns structured status & errors for AI Diagnostics logging.
 */
export async function searchTheMealDBLive(
  dishQuery: string,
  languageCode: string
): Promise<TheMealDBSearchResult> {
  const trimmed = dishQuery.trim();
  if (!trimmed) return {recipes: [], status: 400, error: 'Empty dish search query'};

  try {
    const q = encodeURIComponent(trimmed);
    let httpStatus = 200;
    const data = await withAbortTimeout(async (signal) => {
      const res = await fetch(`${THEMEALDB_BASE}/search.php?s=${q}`, {signal});
      httpStatus = res.status;
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from TheMealDB`);
      }
      return (await res.json()) as {meals: TheMealDBRawMeal[] | null};
    }, 12000);

    const mapped = (data.meals ?? [])
      .slice(0, 12)
      .map((m) => mapMealDbToRecipe(m, languageCode));
    if (mapped.length > 0) {
      writeExternalCache([...mapped, ...readExternalCache()]);
    }
    return {recipes: mapped, status: httpStatus};
  } catch (err) {
    return {
      recipes: [],
      status: 0,
      error: err instanceof Error ? err.message : 'TheMealDB lookup failed',
    };
  }
}

/**
 * Fetches full live recipes from the free public TheMealDB API (Italian, Indian,
 * Desserts, or keyword search) and caches them cleanly in localStorage.
 */
export async function fetchTheMealDBCatalog(
  languageCode: string,
  options?: {query?: string; limitPerArea?: number}
): Promise<Recipe[]> {
  const limit = options?.limitPerArea ?? 6;
  try {
    if (options?.query?.trim()) {
      const res = await searchTheMealDBLive(options.query, languageCode);
      return res.recipes;
    }

    // Load curated Italian & Indian preview IDs then lookup full recipe steps/images
    const areaUrls = [
      `${THEMEALDB_BASE}/filter.php?a=Italian`,
      `${THEMEALDB_BASE}/filter.php?a=Indian`,
    ];

    const areaLists = await Promise.all(
      areaUrls.map(async (url) => {
        try {
          const data = await withAbortTimeout(async (signal) => {
            const res = await fetch(url, {signal});
            if (!res.ok) return {meals: null};
            return (await res.json()) as {meals: Array<{idMeal: string}> | null};
          }, 6000);
          return (data.meals ?? []).slice(0, limit).map((m) => m.idMeal);
        } catch {
          return [];
        }
      })
    );

    const ids = Array.from(new Set(areaLists.flat())).slice(0, 12);
    if (ids.length === 0) return readExternalCache();

    const meals = await Promise.all(
      ids.map(async (idMeal) => {
        try {
          const data = await withAbortTimeout(async (signal) => {
            const res = await fetch(`${THEMEALDB_BASE}/lookup.php?i=${encodeURIComponent(idMeal)}`, {signal});
            if (!res.ok) return {meals: null};
            return (await res.json()) as {meals: TheMealDBRawMeal[] | null};
          }, 6000);
          return data.meals?.[0] ?? null;
        } catch {
          return null;
        }
      })
    );

    const mapped = meals
      .filter((m): m is TheMealDBRawMeal => m !== null)
      .map((m) => mapMealDbToRecipe(m, languageCode));

    if (mapped.length > 0) {
      writeExternalCache([...mapped, ...readExternalCache()]);
    }
    return mapped;
  } catch {
    return readExternalCache();
  }
}

/**
 * Scalable Cloud CDN adapter (Cloudflare R2 / static JSON chunks supporting 200,000+ recipes).
 * Only fetches when VITE_RECIPE_CLOUD_CDN_URL is configured.
 */
export async function fetchCloudRecipeChunk(page = 1, cuisineSlug?: string): Promise<Recipe[]> {
  if (!CLOUD_CDN_BASE) return [];
  try {
    const cleanBase = CLOUD_CDN_BASE.replace(/\/$/, '');
    const targetUrl = cuisineSlug
      ? `${cleanBase}/cuisines/${encodeURIComponent(cuisineSlug.toLowerCase())}.json`
      : `${cleanBase}/chunks/page-${String(page).padStart(3, '0')}.json`;

    const data = await withAbortTimeout(async (signal) => {
      const res = await fetch(targetUrl, {signal});
      if (!res.ok) return [];
      return (await res.json()) as Recipe[];
    }, 6000);

    const valid = Array.isArray(data) ? data.map((r) => ({...r, externalSource: 'cloud-cdn' as const})) : [];
    if (valid.length > 0) writeExternalCache([...valid, ...readExternalCache()]);
    return valid;
  } catch {
    return [];
  }
}

export function getRecipeChunkManifestPreview(): RecipeChunkIndexEntry[] {
  return [
    {chunkId: 'lk-quick', countryCode: 'LK', cuisine: 'Sri Lankan', count: 1200, url: '/chunks/lk-quick.json'},
    {chunkId: 'sa-classics', countryCode: 'IN', cuisine: 'South Asian', count: 24000, url: '/chunks/sa-classics.json'},
    {chunkId: 'it-pasta', countryCode: 'IT', cuisine: 'Italian', count: 32000, url: '/cuisines/italian.json'},
    {chunkId: 'baking-lab', countryCode: 'GLOBAL', cuisine: 'Cakes & Baking', count: 48000, url: '/cuisines/baking.json'},
    {chunkId: 'global-cdn', countryCode: 'GLOBAL', cuisine: 'Global', count: 95000, url: '/chunks/page-001.json'},
  ];
}
