import {hashCacheKey, readWebCache, saveRecipeToDb, writeWebCache} from './db.ts';

const WEB_TIMEOUT_MS = 5_000;
const WEB_CACHE_TTL_MS = 30 * 60_000; // 30 minutes

export interface WebSearchSnippet {
  title: string;
  url: string;
  snippet: string;
  source: 'themealdb' | 'wikipedia' | 'wikibooks' | 'tavily' | 'exa' | 'serper';
}

export interface GroundedMealResult {
  id: string;
  title: string;
  cuisine: string;
  continent: string;
  cookMinutes: number;
  servings: number;
  ingredients: Array<{
    name: string;
    measure: string;
    baseQuantity: number;
    unit: string;
  }>;
  steps: Array<{index: number; instruction: string}>;
  imageUrl?: string;
  source: 'themealdb';
  sourceUrl: string;
}

export interface LiveWebSearchResponse {
  query: string;
  cached: boolean;
  meals: GroundedMealResult[];
  snippets: WebSearchSnippet[];
  sourcesActive: {
    themealdb: true;
    wikipedia: true;
    wikibooks: true;
    tavily: boolean;
    exa: boolean;
    serper: boolean;
  };
}

function stripHtml(raw: string): string {
  return String(raw || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeHttpUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

function parseMeasureParts(measure: string): {qty: number; unit: string} {
  const clean = measure.trim();
  const match = clean.match(/^(\d+(?:\.\d+)?(?:\s*\/\s*\d+)?)\s*(.*)$/);
  if (!match) {
    return {qty: 1, unit: clean || 'to taste'};
  }
  const numPart = match[1].replace(/\s+/g, '');
  let qty = 1;
  if (numPart.includes('/')) {
    const [a, b] = numPart.split('/').map(Number);
    qty = b ? a / b : 1;
  } else {
    qty = Number(numPart) || 1;
  }
  return {qty: Math.max(0.1, Number(qty.toFixed(2))), unit: (match[2] || 'unit').trim()};
}

function mapAreaToContinent(area: string): string {
  const a = area.toLowerCase();
  if (/italian|french|spanish|british|greek|polish|croatian|dutch|irish|portuguese|russian|turkish|ukrainian/.test(a)) {
    return 'Europe';
  }
  if (/american|canadian|mexican|jamaican/.test(a)) return 'North America';
  if (/brazilian|argentinian|peruvian/.test(a)) return 'South America';
  if (/moroccan|egyptian|tunisian|kenyan|nigerian|ethiopian/.test(a)) return 'Africa';
  if (/australian/.test(a)) return 'Oceania';
  return 'Asia';
}

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEB_TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...init,
      headers: {
        'User-Agent': 'KitchenAI-GroundedSearch/1.0',
        ...(init?.headers || {}),
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTheMealDB(query: string): Promise<GroundedMealResult[]> {
  try {
    const url = `https://www.themealdb.com/api/json/v1/1/search.php?s=${encodeURIComponent(query)}`;
    const res = await fetchWithTimeout(url);
    if (!res.ok) return [];
    const data = (await res.json()) as {meals?: Array<Record<string, string | null>> | null};
    const rawMeals = Array.isArray(data.meals) ? data.meals.slice(0, 3) : [];

    const parsed: GroundedMealResult[] = [];
    for (const m of rawMeals) {
      const mealId = String(m.idMeal || '').trim();
      const title = stripHtml(String(m.strMeal || ''));
      if (!mealId || !title) continue;

      const ingredients: GroundedMealResult['ingredients'] = [];
      for (let i = 1; i <= 20; i++) {
        const name = stripHtml(String(m[`strIngredient${i}`] || ''));
        if (!name) continue;
        const measure = stripHtml(String(m[`strMeasure${i}`] || '')) || '1 unit';
        const {qty, unit} = parseMeasureParts(measure);
        ingredients.push({name, measure, baseQuantity: qty, unit});
      }

      const rawInstructions = stripHtml(String(m.strInstructions || ''));
      const sentences = rawInstructions
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 10)
        .slice(0, 12);

      const steps =
        sentences.length > 0
          ? sentences.map((instruction, idx) => ({index: idx + 1, instruction}))
          : [{index: 1, instruction: rawInstructions.slice(0, 400)}];

      const area = String(m.strArea || 'Global');
      const continent = mapAreaToContinent(area);
      const sourceUrl =
        sanitizeHttpUrl(m.strSource) ||
        `https://www.themealdb.com/meal/${encodeURIComponent(mealId)}`;

      const meal: GroundedMealResult = {
        id: `themealdb-${mealId}`,
        title,
        cuisine: area,
        continent,
        cookMinutes: Math.max(15, Math.min(90, steps.length * 6)),
        servings: 4,
        ingredients,
        steps,
        imageUrl: sanitizeHttpUrl(m.strMealThumb) || undefined,
        source: 'themealdb',
        sourceUrl,
      };
      parsed.push(meal);

      // Auto-save verified TheMealDB recipe into local SQLite DB so it works offline next time!
      if (ingredients.length > 0 && steps.length > 0) {
        saveRecipeToDb({
          id: meal.id,
          title: meal.title,
          continent: meal.continent,
          cuisine: meal.cuisine,
          cookMinutes: meal.cookMinutes,
          servings: meal.servings,
          ingredients: meal.ingredients.map((ing, idx) => ({
            id: `ing-${idx + 1}`,
            name: ing.name,
            baseQuantity: ing.baseQuantity,
            unit: ing.unit,
            spiceScaleMode: 'linear',
            category: 'pantry',
            basePriceUSD: 0.75,
            allergyFlags: [],
            substitutions: [],
          })),
          steps: meal.steps,
          source: 'themealdb',
          sourceUrl: meal.sourceUrl,
        });
      }
    }
    return parsed;
  } catch {
    return [];
  }
}

async function fetchWikipediaSummary(query: string): Promise<WebSearchSnippet[]> {
  try {
    const searchUrl = `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(
      `${query} dish recipe`
    )}&limit=2&namespace=0&format=json`;
    const searchRes = await fetchWithTimeout(searchUrl);
    if (!searchRes.ok) return [];
    const data = (await searchRes.json()) as [string, string[], string[], string[]];
    const titles = Array.isArray(data?.[1]) ? data[1].slice(0, 2) : [];
    const snippets: WebSearchSnippet[] = [];

    for (const title of titles) {
      try {
        const sumUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
        const sumRes = await fetchWithTimeout(sumUrl);
        if (!sumRes.ok) continue;
        const sumData = (await sumRes.json()) as {
          title?: string;
          extract?: string;
          content_urls?: {desktop?: {page?: string}};
        };
        const url = sanitizeHttpUrl(sumData.content_urls?.desktop?.page);
        const snippet = stripHtml(sumData.extract || '').slice(0, 320);
        if (snippet && url) {
          snippets.push({
            title: stripHtml(sumData.title || title),
            url,
            snippet,
            source: 'wikipedia',
          });
        }
      } catch {
        // continue
      }
    }
    return snippets;
  } catch {
    return [];
  }
}

async function fetchWikibooksCookbook(query: string): Promise<WebSearchSnippet[]> {
  try {
    const url = `https://en.wikibooks.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      `Cookbook:${query}`
    )}&srlimit=2&format=json`;
    const res = await fetchWithTimeout(url);
    if (!res.ok) return [];
    const data = (await res.json()) as {
      query?: {search?: Array<{title?: string; snippet?: string}>};
    };
    const items = data.query?.search ?? [];
    return items
      .map((item) => {
        const title = stripHtml(item.title || '');
        const pageUrl = `https://en.wikibooks.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`;
        return {
          title,
          url: sanitizeHttpUrl(pageUrl),
          snippet: stripHtml(item.snippet || '').slice(0, 280),
          source: 'wikibooks' as const,
        };
      })
      .filter((s) => s.title && s.url);
  } catch {
    return [];
  }
}

async function fetchTavily(query: string, apiKey: string): Promise<WebSearchSnippet[]> {
  try {
    const res = await fetchWithTimeout('https://api.tavily.com/search', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        api_key: apiKey,
        query: `${query} authentic recipe measurements`,
        max_results: 3,
      }),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: Array<{title?: string; url?: string; content?: string}>;
    };
    return (data.results ?? [])
      .slice(0, 3)
      .map((r) => ({
        title: stripHtml(r.title || ''),
        url: sanitizeHttpUrl(r.url),
        snippet: stripHtml(r.content || '').slice(0, 300),
        source: 'tavily' as const,
      }))
      .filter((s) => s.title && s.url);
  } catch {
    return [];
  }
}

async function fetchSerper(query: string, apiKey: string): Promise<WebSearchSnippet[]> {
  try {
    const res = await fetchWithTimeout('https://google.serper.dev/search', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-API-KEY': apiKey},
      body: JSON.stringify({q: `${query} recipe measurements`, num: 3}),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      organic?: Array<{title?: string; link?: string; snippet?: string}>;
    };
    return (data.organic ?? [])
      .slice(0, 3)
      .map((r) => ({
        title: stripHtml(r.title || ''),
        url: sanitizeHttpUrl(r.link),
        snippet: stripHtml(r.snippet || '').slice(0, 300),
        source: 'serper' as const,
      }))
      .filter((s) => s.title && s.url);
  } catch {
    return [];
  }
}

async function fetchExaSearch(query: string, apiKey: string): Promise<WebSearchSnippet[]> {
  try {
    const res = await fetchWithTimeout('https://api.exa.ai/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
      },
      body: JSON.stringify({
        query: `${query} authentic recipe ingredients measurements steps`,
        numResults: 3,
        type: 'auto',
        contents: {
          text: {maxCharacters: 360},
        },
      }),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: Array<{title?: string; url?: string; text?: string; summary?: string}>;
    };
    return (data.results ?? [])
      .slice(0, 3)
      .map((r) => ({
        title: stripHtml(r.title || ''),
        url: sanitizeHttpUrl(r.url),
        snippet: stripHtml(r.summary || r.text || '').slice(0, 300),
        source: 'exa' as const,
      }))
      .filter((s) => s.title && s.url);
  } catch {
    return [];
  }
}

export function getWebSearchStatus() {
  return {
    themealdb: true as const,
    wikipedia: true as const,
    wikibooks: true as const,
    tavily: Boolean(process.env.TAVILY_API_KEY?.trim()),
    exa: Boolean(process.env.EXA_API_KEY?.trim()),
    serper: Boolean(process.env.SERPER_API_KEY?.trim()),
  };
}

export async function runLiveWebSearch(rawQuery: string): Promise<LiveWebSearchResponse> {
  const query = rawQuery.trim().slice(0, 120);
  const sourcesActive = getWebSearchStatus();
  if (!query) {
    return {query: '', cached: false, meals: [], snippets: [], sourcesActive};
  }

  const cacheKey = hashCacheKey(`web:${query.toLowerCase().replace(/\s+/g, ' ')}`);
  const cached = readWebCache(cacheKey) as Omit<LiveWebSearchResponse, 'cached' | 'sourcesActive'> | null;
  if (cached && Array.isArray(cached.meals) && Array.isArray(cached.snippets)) {
    return {
      ...cached,
      cached: true,
      sourcesActive,
    };
  }

  const tasks: Array<Promise<WebSearchSnippet[]>> = [
    fetchWikipediaSummary(query),
    fetchWikibooksCookbook(query),
  ];
  const tavilyKey = process.env.TAVILY_API_KEY?.trim();
  const exaKey = process.env.EXA_API_KEY?.trim();
  const serperKey = process.env.SERPER_API_KEY?.trim();
  if (tavilyKey) tasks.push(fetchTavily(query, tavilyKey));
  if (exaKey) tasks.push(fetchExaSearch(query, exaKey));
  if (serperKey) tasks.push(fetchSerper(query, serperKey));

  const [meals, ...snippetGroups] = await Promise.all([
    fetchTheMealDB(query),
    ...tasks,
  ]);

  const snippets = snippetGroups.flat().slice(0, 8);
  const payload = {query, meals, snippets};
  writeWebCache(cacheKey, payload, WEB_CACHE_TTL_MS);

  return {
    ...payload,
    cached: false,
    sourcesActive,
  };
}
