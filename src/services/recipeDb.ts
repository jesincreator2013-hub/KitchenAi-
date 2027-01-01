import { BAKING_RECIPES } from '../data/bakingRecipes';
import { CONTINENT_RECIPES } from '../data/continentRecipes';
import { STARTER_RECIPES } from '../data/starterRecipes';
import { VERIFIED_SWEETS } from '../data/verifiedSweets';
import type { Recipe } from '../types/kitchen';
import { FAST_LOOKUP_TIMEOUT_MS } from '../utils/safeFetch';
import { hasIndexedDB, safeFetchJson } from '../utils/safeStorage';
import { checkSlidingWindowRateLimit, trimText } from '../utils/formSecurity';

export type RecipeSearchSource = 'sqlite' | 'indexeddb' | 'local';

const IDB_NAME = 'kitchenai_offline_db_v1';
const IDB_VERSION = 1;
const STORE_RECIPES = 'recipes';
const STORE_SAVED = 'saved_recipes';
const STORE_COURSE = 'course_progress';

const fullRecipeCache = new Map<string, Recipe>();

let usingDbFallback = false;
const dbFallbackListeners = new Set<(isFallback: boolean) => void>();

export function isUsingDbFallback(): boolean {
  return usingDbFallback;
}

export function subscribeDbFallbackNotice(listener: (isFallback: boolean) => void): () => void {
  dbFallbackListeners.add(listener);
  listener(usingDbFallback);
  return () => {
    dbFallbackListeners.delete(listener);
  };
}

function setDbFallbackState(next: boolean): void {
  if (usingDbFallback === next) return;
  usingDbFallback = next;
  dbFallbackListeners.forEach((fn) => {
    try {
      fn(next);
    } catch {
      // ignore listener errors
    }
  });
}

export interface WebSearchResultPayload {
  query: string;
  cached: boolean;
  meals: Array<{
    id: string;
    title: string;
    cuisine: string;
    continent: string;
    cookMinutes: number;
    servings: number;
    ingredients: Array<{ name: string; measure: string; baseQuantity: number; unit: string }>;
    steps: Array<{ index: number; instruction: string }>;
    imageUrl?: string;
    source: 'themealdb';
    sourceUrl: string;
  }>;
  snippets: Array<{
    title: string;
    url: string;
    snippet: string;
    source: string;
  }>;
  sourcesActive?: {
    themealdb: boolean;
    wikipedia: boolean;
    wikibooks: boolean;
    tavily: boolean;
    exa: boolean;
    serper: boolean;
  };
}

function getAllBundledRecipes(): Recipe[] {
  const safeStarter = Array.isArray(STARTER_RECIPES) ? STARTER_RECIPES : [];
  const safeBaking = Array.isArray(BAKING_RECIPES) ? BAKING_RECIPES : [];
  const safeContinent = Array.isArray(CONTINENT_RECIPES) ? CONTINENT_RECIPES : [];
  const safeSweets = Array.isArray(VERIFIED_SWEETS) ? VERIFIED_SWEETS : [];
  const combined = [...safeStarter, ...safeSweets, ...safeBaking, ...safeContinent];
  const valid: Recipe[] = [];
  for (const r of combined) {
    try {
      if (!r || typeof r !== 'object' || !r.id || !r.title) continue;
      valid.push({
        ...r,
        localizedTitles:
          r.localizedTitles && typeof r.localizedTitles === 'object' ? r.localizedTitles : {},
        ingredients: Array.isArray(r.ingredients) ? r.ingredients : [],
        steps: Array.isArray(r.steps) ? r.steps : [],
        videoTutorials: Array.isArray(r.videoTutorials) ? r.videoTutorials : [],
        tags: Array.isArray(r.tags) ? r.tags : [],
        sourceType: r.sourceType ?? 'db',
        confidenceBadge: r.confidenceBadge ?? 'Verified Local DB',
      });
    } catch {
      // skip malformed seed item
    }
  }
  return valid;
}

// ---------------------------------------------------------------------------
// IndexedDB fallback (used when running in a static-only browser preview)
// ---------------------------------------------------------------------------
function openIndexedDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDB()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_RECIPES)) {
            db.createObjectStore(STORE_RECIPES, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(STORE_SAVED)) {
            db.createObjectStore(STORE_SAVED, { keyPath: 'recipeId' });
          }
          if (!db.objectStoreNames.contains(STORE_COURSE)) {
            db.createObjectStore(STORE_COURSE, { keyPath: 'day' });
          }
        } catch {
          // ignore upgrade failures
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function seedIndexedDbIfEmpty(db: IDBDatabase): Promise<void> {
  try {
    const count = await new Promise<number>((resolve) => {
      try {
        const tx = db.transaction(STORE_RECIPES, 'readonly');
        const req = tx.objectStore(STORE_RECIPES).count();
        req.onsuccess = () => resolve(req.result || 0);
        req.onerror = () => resolve(0);
      } catch {
        resolve(0);
      }
    });
    if (count > 0) return;

    const seeded = getAllBundledRecipes();
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_RECIPES, 'readwrite');
        const store = tx.objectStore(STORE_RECIPES);
        for (const r of seeded) {
          try {
            if (r && r.id && r.title) {
              store.put(r);
            }
          } catch {
            // ignore individual bad seed item
          }
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    // ignore
  }
}

async function searchIndexedDbRecipes(
  query: string,
  filters?: { continent?: string; maxMinutes?: number; limit?: number }
): Promise<Recipe[]> {
  const db = await openIndexedDb();
  const limit = filters?.limit || 12;
  let all: Recipe[] = [];

  if (db) {
    await seedIndexedDbIfEmpty(db);
    all = await new Promise<Recipe[]>((resolve) => {
      try {
        const tx = db.transaction(STORE_RECIPES, 'readonly');
        const req = tx.objectStore(STORE_RECIPES).getAll();
        req.onsuccess = () => resolve((req.result as Recipe[]) || getAllBundledRecipes());
        req.onerror = () => resolve(getAllBundledRecipes());
      } catch {
        resolve(getAllBundledRecipes());
      }
    });
  } else {
    all = getAllBundledRecipes();
  }

  const qLower = query.toLowerCase().trim();
  const filtered = all.filter((r) => {
    if (!r || typeof r.title !== 'string') return false;
    if (
      qLower &&
      !r.title.toLowerCase().includes(qLower) &&
      !(r.description || '').toLowerCase().includes(qLower) &&
      !(r.cuisine || '').toLowerCase().includes(qLower)
    ) {
      return false;
    }
    if (filters?.continent && filters.continent !== 'All' && r.continent !== filters.continent) {
      return false;
    }
    if (filters?.maxMinutes && (r.prepMinutes || 0) + (r.cookMinutes || 0) > filters.maxMinutes) {
      return false;
    }
    return true;
  });

  return filtered.slice(0, limit);
}

// ---------------------------------------------------------------------------
// Unified Recipe DB (built-in SQLite API first -> IndexedDB fallback)
// ---------------------------------------------------------------------------
function mapDbRecordToRecipe(raw: Record<string, unknown>): Recipe {
  const id = String(raw.id || '');
  const bundled = getAllBundledRecipes().find((r) => r.id === id);
  if (bundled) {
    return {
      ...bundled,
      confidenceBadge: (raw.confidenceBadge as Recipe['confidenceBadge']) || 'Verified Local DB',
      sourceUrl: (raw.sourceUrl as string) || bundled.sourceUrl,
    };
  }

  const ingredients = Array.isArray(raw.ingredients)
    ? raw.ingredients.filter((it) => it && typeof it === 'object')
    : [];
  const steps = Array.isArray(raw.steps)
    ? raw.steps.filter((st) => st && typeof st === 'object')
    : [];
  const cookMinutes = Math.max(1, Number(raw.cookMinutes || 25));

  return {
    id,
    title: String(raw.title || 'Home-Cooked Dish'),
    localizedTitles:
      raw.localizedTitles && typeof raw.localizedTitles === 'object'
        ? (raw.localizedTitles as Record<string, string>)
        : {},
    cuisine: (String(raw.cuisine || 'Global') as Recipe['cuisine']),
    category: typeof raw.category === 'string' && raw.category.trim() ? raw.category.trim() : undefined,
    difficulty: 'Easy',
    prepMinutes: Math.max(5, Math.round(cookMinutes * 0.35)),
    cookMinutes: Math.max(5, Math.round(cookMinutes * 0.65)),
    baseServings: Math.max(1, Number(raw.servings || 2)),
    description: `${String(raw.cuisine || 'Global')} dish stored in KitchenAI built-in SQLite database.`,
    accentColor: raw.category === 'Sweets' ? '#B45309' : '#1B7A43',
    imageUrl: typeof raw.imageUrl === 'string' && raw.imageUrl.trim() ? raw.imageUrl.trim() : undefined,
    ingredients: ingredients as Recipe['ingredients'],
    steps: steps as Recipe['steps'],
    equipment: Array.isArray(raw.equipment) ? raw.equipment.map(String) : undefined,
    chefTips: Array.isArray(raw.chefTips) ? raw.chefTips.map(String) : undefined,
    nutrition: {
      calories: 380,
      proteinG: 16,
      carbsG: 42,
      fatG: 12,
      fiberG: 5,
      oilLevel: 'balanced',
      sugarLevel: 'balanced',
    },
    videoTutorials: [],
    tags: ['Balanced'],
    confirmedCount: 1,
    verifiedSource: raw.source === 'starter' ? 'starter' : 'ai-generated',
    sourceType: (raw.sourceType === 'db' || raw.sourceType === 'web' || raw.sourceType === 'ai'
      ? raw.sourceType
      : raw.source === 'starter'
        ? 'db'
        : raw.source === 'themealdb'
          ? 'web'
          : 'ai'),
    continent: (String(raw.continent || 'Global') as Recipe['continent']),
    confidenceBadge: (raw.confidenceBadge as Recipe['confidenceBadge']) || 'Verified Local DB',
    sourceUrl: String(raw.sourceUrl || ''),
  };
}

export async function searchUnifiedRecipes(
  query: string,
  filters?: { continent?: string; maxMinutes?: number; limit?: number }
): Promise<{ recipes: Recipe[]; sourceUsed: RecipeSearchSource }> {
  const limit = filters?.limit || 12;
  const params = new URLSearchParams();
  if (query.trim()) params.set('q', query.trim());
  if (filters?.continent && filters.continent !== 'All') params.set('continent', filters.continent);
  if (filters?.maxMinutes) params.set('maxMinutes', String(filters.maxMinutes));
  params.set('limit', String(limit));

  const result = await safeFetchJson<{ recipes?: Array<Record<string, unknown>>; engine?: string }>(
    `/api/recipes/search?${params.toString()}`,
    { method: 'GET' },
    FAST_LOOKUP_TIMEOUT_MS
  );

  if (result.ok && result.data) {
    setDbFallbackState(false);
    if (Array.isArray(result.data.recipes) && result.data.recipes.length > 0) {
      return {
        recipes: result.data.recipes.map(mapDbRecordToRecipe),
        sourceUsed: result.data.engine === 'sqlite' ? 'sqlite' : 'local',
      };
    }
    if (result.data.engine === 'sqlite') {
      return { recipes: [], sourceUsed: 'sqlite' };
    }
  } else {
    setDbFallbackState(true);
  }

  const fallback = await searchIndexedDbRecipes(query, filters);
  return { recipes: fallback, sourceUsed: hasIndexedDB() ? 'indexeddb' : 'local' };
}

export async function fetchFullRecipe(recipeSummary: Recipe): Promise<Recipe> {
  if (fullRecipeCache.has(recipeSummary.id)) {
    return fullRecipeCache.get(recipeSummary.id)!;
  }

  const result = await safeFetchJson<{ recipe?: Record<string, unknown> }>(
    `/api/recipes/${encodeURIComponent(recipeSummary.id)}`,
    { method: 'GET' },
    FAST_LOOKUP_TIMEOUT_MS
  );

  if (result.ok && result.data?.recipe) {
    setDbFallbackState(false);
    const mapped = mapDbRecordToRecipe(result.data.recipe);
    fullRecipeCache.set(mapped.id, mapped);
    return mapped;
  }

  return recipeSummary;
}

export async function saveVerifiedRecipeToLocalDb(recipe: Recipe): Promise<boolean> {
  fullRecipeCache.set(recipe.id, recipe);

  // Mirror to IndexedDB immediately for offline reliability
  const idb = await openIndexedDb();
  if (idb) {
    try {
      const tx = idb.transaction(STORE_RECIPES, 'readwrite');
      tx.objectStore(STORE_RECIPES).put(recipe);
    } catch {
      // ignore
    }
  }

  const result = await safeFetchJson(
    '/api/recipes/save',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: recipe.id,
        title: recipe.title,
        continent: recipe.continent || 'Global',
        cuisine: recipe.cuisine,
        cookMinutes: (recipe.prepMinutes || 0) + (recipe.cookMinutes || 0),
        servings: recipe.baseServings || 2,
        ingredients: recipe.ingredients,
        steps: recipe.steps,
        source:
          recipe.externalSource === 'themealdb'
            ? 'themealdb'
            : recipe.verifiedSource === 'starter'
              ? 'starter'
              : 'ai-adapted',
        sourceUrl: recipe.sourceUrl || '',
        category: recipe.category || '',
        imageUrl: recipe.imageUrl || '',
        equipment: recipe.equipment || [],
        chefTips: recipe.chefTips || [],
      }),
    },
    FAST_LOOKUP_TIMEOUT_MS
  );

  if (!result.ok) setDbFallbackState(true);
  return result.ok;
}

export async function runLiveWebRecipeSearch(
  query: string,
  signal?: AbortSignal
): Promise<WebSearchResultPayload | null> {
  const q = query.trim();
  if (!q || signal?.aborted) return null;
  const result = await safeFetchJson<WebSearchResultPayload>(
    `/api/web-search?q=${encodeURIComponent(q)}`,
    { method: 'GET', signal },
    FAST_LOOKUP_TIMEOUT_MS
  );
  if (!result.ok || !result.data) return null;
  return result.data;
}

export async function syncSavedRecipeToBackend(payload: {
  recipeId: string;
  title: string;
  confirmedTasty?: boolean;
  notes?: string;
  remove?: boolean;
}): Promise<void> {
  const idb = await openIndexedDb();
  if (idb) {
    try {
      const tx = idb.transaction(STORE_SAVED, 'readwrite');
      if (payload.remove) {
        tx.objectStore(STORE_SAVED).delete(payload.recipeId);
      } else {
        tx.objectStore(STORE_SAVED).put({ ...payload, savedAt: new Date().toISOString() });
      }
    } catch {
      // ignore
    }
  }

  const result = await safeFetchJson(
    '/api/saved',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    FAST_LOOKUP_TIMEOUT_MS
  );
  if (!result.ok) setDbFallbackState(true);
}

export async function syncCourseProgressToBackend(day: number, completed: boolean): Promise<void> {
  const idb = await openIndexedDb();
  if (idb) {
    try {
      const tx = idb.transaction(STORE_COURSE, 'readwrite');
      tx.objectStore(STORE_COURSE).put({ day, completed, updatedAt: new Date().toISOString() });
    } catch {
      // ignore
    }
  }

  const result = await safeFetchJson(
    '/api/course-progress',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ day, completed }),
    },
    FAST_LOOKUP_TIMEOUT_MS
  );
  if (!result.ok) setDbFallbackState(true);
}

export async function searchRecipesForAI(
  userPrompt: string,
  filters?: { continent?: string; maxMinutes?: number }
): Promise<Recipe[]> {
  const { recipes } = await searchUnifiedRecipes(userPrompt, { ...filters, limit: 5 });
  return recipes;
}

const recipeImageMemoryCache = new Map<string, string>();
const recipeImageInflight = new Map<string, Promise<string>>();

export async function resolveRecipeImageUrl(query: string): Promise<string> {
  const normalized = String(query || '').trim().toLowerCase();
  if (!normalized) return '';
  if (recipeImageMemoryCache.has(normalized)) {
    return recipeImageMemoryCache.get(normalized)!;
  }
  if (recipeImageInflight.has(normalized)) {
    return recipeImageInflight.get(normalized)!;
  }
  const task = (async () => {
    try {
      const result = await safeFetchJson<{ imageUrl?: string }>(
        `/api/recipe-image?q=${encodeURIComponent(String(query || '').trim())}`,
        { method: 'GET' },
        FAST_LOOKUP_TIMEOUT_MS
      );
      const url = result.ok && typeof result.data?.imageUrl === 'string' ? result.data.imageUrl.trim() : '';
      recipeImageMemoryCache.set(normalized, url);
      return url;
    } catch {
      return '';
    } finally {
      recipeImageInflight.delete(normalized);
    }
  })();
  recipeImageInflight.set(normalized, task);
  return task;
}

export async function reportWrongRecipe(payload: {
  recipeId: string;
  title: string;
  reason: string;
  website?: string;
  formLoadedAt?: number;
}): Promise<boolean> {
  const rate = checkSlidingWindowRateLimit('report-recipe');
  if (!rate.allowed) return false;
  const cleaned = {
    recipeId: trimText(payload.recipeId, 120),
    title: trimText(payload.title, 160),
    reason: trimText(payload.reason || 'Inaccurate ingredients or steps', 500),
    ...(payload.website ? { website: payload.website } : {}),
    ...(typeof payload.formLoadedAt === 'number' ? { formLoadedAt: payload.formLoadedAt } : {}),
  };
  if (!cleaned.recipeId || cleaned.title.length < 2) return false;
  const result = await safeFetchJson<{ ok?: boolean }>(
    '/api/recipes/report',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cleaned),
    },
    FAST_LOOKUP_TIMEOUT_MS
  );
  return Boolean(result.ok && result.data?.ok !== false);
}

