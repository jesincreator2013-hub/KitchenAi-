import { FAST_LOOKUP_TIMEOUT_MS, safeFetchFastJson } from '../utils/safeFetch';

export interface FreeMealIngredient {
  item: string;
  measure: string;
}

export interface FreeMealResult {
  id: string;
  title: string;
  cuisine: string;
  category: string;
  imageUrl: string;
  ingredients: FreeMealIngredient[];
  steps: string[];
  youtubeUrl: string;
  sourceUrl: string;
  source: 'TheMealDB';
}

export interface FreeWikiResult {
  title: string;
  snippet: string;
  url: string;
  source: 'Wikipedia';
}

export interface FreeRecipeSearchResult {
  meals: FreeMealResult[];
  wiki: FreeWikiResult[];
}

interface CacheEntry {
  expiresAt: number;
  value: FreeRecipeSearchResult;
}

const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 80;
const searchMemoryCache = new Map<string, CacheEntry>();

export async function safeFetchJson<T = unknown>(
  url: string,
  timeoutMs = FAST_LOOKUP_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<T | null> {
  return safeFetchFastJson<T>(url, { timeoutMs, signal });
}

interface TheMealDBApiResponse {
  meals?: Array<Record<string, string | null>> | null;
}

export async function searchTheMealDB(
  query: string,
  signal?: AbortSignal
): Promise<FreeMealResult[]> {
  try {
    const cleanQuery = (query ?? '').trim();
    if (!cleanQuery || signal?.aborted) return [];

    const url = `https://www.themealdb.com/api/json/v1/1/search.php?s=${encodeURIComponent(cleanQuery)}`;
    const data = await safeFetchFastJson<TheMealDBApiResponse>(url, {
      timeoutMs: FAST_LOOKUP_TIMEOUT_MS,
      signal,
    });
    if (!Array.isArray(data?.meals)) return [];

    const results: FreeMealResult[] = [];
    for (const meal of data.meals) {
      if (!meal || typeof meal !== 'object') continue;
      const record = meal as Record<string, string | null>;
      const id = (record?.idMeal ?? '').trim();
      const title = (record?.strMeal ?? '').trim();
      if (!id || !title) continue;

      const ingredients: FreeMealIngredient[] = [];
      for (let i = 1; i <= 20; i++) {
        const rawIng = record[`strIngredient${i}`]?.trim() ?? '';
        if (!rawIng) continue;
        const rawMeasure = record[`strMeasure${i}`]?.trim() ?? '';
        ingredients.push({
          item: rawIng,
          measure: rawMeasure,
        });
      }

      const rawInstructions = record?.strInstructions ?? '';
      const steps = rawInstructions
        .split(/\r?\n/)
        .map((line) => line.replace(/^STEP\s*\d+[:.)-]?\s*/i, '').trim())
        .filter(Boolean);

      const rawSource = record?.strSource?.trim() ?? '';
      results.push({
        id,
        title,
        cuisine: record?.strArea?.trim() || 'Global',
        category: record?.strCategory?.trim() ?? '',
        imageUrl: record?.strMealThumb?.trim() ?? '',
        ingredients,
        steps,
        youtubeUrl: record?.strYoutube?.trim() ?? '',
        sourceUrl: rawSource || `https://www.themealdb.com/meal/${encodeURIComponent(id)}`,
        source: 'TheMealDB',
      });
    }

    return results;
  } catch {
    return [];
  }
}

interface WikipediaSearchItem {
  title?: string;
  snippet?: string;
}

interface WikipediaApiResponse {
  query?: {
    search?: WikipediaSearchItem[];
  };
}

export async function searchWikipedia(
  query: string,
  signal?: AbortSignal
): Promise<FreeWikiResult[]> {
  try {
    const cleanQuery = (query ?? '').trim();
    if (!cleanQuery || signal?.aborted) return [];

    const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      `${cleanQuery} recipe dish`
    )}&srlimit=3&format=json&origin=*`;

    const data = await safeFetchFastJson<WikipediaApiResponse>(url, {
      timeoutMs: FAST_LOOKUP_TIMEOUT_MS,
      signal,
    });
    if (!Array.isArray(data?.query?.search)) return [];

    const results: FreeWikiResult[] = [];
    for (const item of data.query.search) {
      const title = (item?.title ?? '').trim();
      if (!title) continue;
      const snippet = (item?.snippet ?? '').replace(/<[^>]*>/g, '').trim();
      results.push({
        title,
        snippet,
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
        source: 'Wikipedia',
      });
    }

    return results;
  } catch {
    return [];
  }
}

export async function searchFreeRecipes(
  query: string,
  signal?: AbortSignal
): Promise<FreeRecipeSearchResult> {
  try {
    const normalized = (query ?? '').trim().toLowerCase();
    if (!normalized || signal?.aborted) {
      return { meals: [], wiki: [] };
    }

    const now = Date.now();
    const cached = searchMemoryCache.get(normalized);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    const [mealsSettled, wikiSettled] = await Promise.allSettled([
      searchTheMealDB(query, signal),
      searchWikipedia(query, signal),
    ]);

    const value: FreeRecipeSearchResult = {
      meals: mealsSettled.status === 'fulfilled' && Array.isArray(mealsSettled.value)
        ? mealsSettled.value
        : [],
      wiki: wikiSettled.status === 'fulfilled' && Array.isArray(wikiSettled.value)
        ? wikiSettled.value
        : [],
    };

    if (signal?.aborted) {
      return value;
    }

    if (searchMemoryCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = searchMemoryCache.keys().next().value;
      if (oldestKey !== undefined) {
        searchMemoryCache.delete(oldestKey);
      }
    }
    searchMemoryCache.set(normalized, {
      expiresAt: now + CACHE_TTL_MS,
      value,
    });

    return value;
  } catch {
    return { meals: [], wiki: [] };
  }
}
