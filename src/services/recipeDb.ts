import type { Recipe, CuisineType } from '../types/kitchen';
import { searchCloudSqlRecipes, getCloudSqlRecipeById } from './cloudSqlDb';
import { searchSupabaseRecipes } from './supabaseDb';
import { CONTINENT_RECIPES } from '../data/continentRecipes';
import { STARTER_RECIPES } from '../data/starterRecipes';

const fullRecipeCache = new Map<string, Recipe>();

function getR2BaseUrl(): string {
  try {
    const env = (import.meta as { env?: Record<string, string | undefined> }).env;
    return env?.VITE_R2_PUBLIC_BASE_URL?.trim().replace(/\/+$/, '') || '';
  } catch {
    return '';
  }
}

export type RecipeSearchSource = 'cloud-sql' | 'supabase' | 'local';

export async function searchUnifiedRecipes(
  query: string,
  filters?: { continent?: string; maxMinutes?: number; limit?: number; searchSourcePref?: 'auto' | 'cloud-sql' | 'supabase' }
): Promise<{ recipes: Recipe[]; sourceUsed: RecipeSearchSource }> {
  const pref = filters?.searchSourcePref || 'auto';
  const limit = filters?.limit || 12;

  // 1) Cloud SQL
  if (pref === 'auto' || pref === 'cloud-sql') {
    const cloudSqlResults = await searchCloudSqlRecipes(query, { ...filters, limit });
    if (cloudSqlResults.length > 0) {
      return { recipes: cloudSqlResults, sourceUsed: 'cloud-sql' };
    }
  }

  // 2) Supabase Postgres
  if (pref === 'auto' || pref === 'supabase') {
    const supabaseResults = await searchSupabaseRecipes(query, { ...filters, limit });
    if (supabaseResults.length > 0) {
      return { recipes: supabaseResults, sourceUsed: 'supabase' };
    }
  }

  // 3) Local fallback (STARTER_RECIPES + CONTINENT_RECIPES)
  const allLocal = [...STARTER_RECIPES, ...Object.values(CONTINENT_RECIPES).flat()];
  const qLower = query.toLowerCase().trim();
  const filtered = allLocal.filter((r) => {
    if (qLower && !r.title.toLowerCase().includes(qLower) && !r.description.toLowerCase().includes(qLower) && !r.cuisine.toLowerCase().includes(qLower)) {
      return false;
    }
    if (filters?.continent && filters.continent !== 'All' && r.continent !== filters.continent) {
      return false;
    }
    if (filters?.maxMinutes && (r.prepMinutes + r.cookMinutes) > filters.maxMinutes) {
      return false;
    }
    return true;
  });

  return { recipes: filtered.slice(0, limit), sourceUsed: 'local' };
}

export async function fetchFullRecipe(recipeSummary: Recipe & { r2_chunk_url?: string }): Promise<Recipe> {
  if (fullRecipeCache.has(recipeSummary.id)) {
    return fullRecipeCache.get(recipeSummary.id)!;
  }

  // 1) Try Cloud SQL full recipe endpoint
  const cloudSqlFull = await getCloudSqlRecipeById(recipeSummary.id);
  if (cloudSqlFull && cloudSqlFull.ingredients && cloudSqlFull.ingredients.length > 0) {
    fullRecipeCache.set(recipeSummary.id, cloudSqlFull);
    return cloudSqlFull;
  }

  // 2) Try Cloudflare R2 if r2_chunk_url or default path exists
  const r2Base = getR2BaseUrl();
  const chunkPath = recipeSummary.r2_chunk_url || `recipes/${recipeSummary.id}.json`;
  if (r2Base) {
    try {
      const res = await fetch(`${r2Base}/${chunkPath.replace(/^\/+/, '')}`);
      if (res.ok) {
        const full = await res.json() as Recipe;
        if (full && full.ingredients) {
          fullRecipeCache.set(recipeSummary.id, full);
          return full;
        }
      }
    } catch {}
  }

  // 3) Fallback to summary
  return recipeSummary;
}

export async function searchRecipesForAI(userPrompt: string, filters?: { continent?: string; maxMinutes?: number }): Promise<Recipe[]> {
  const { recipes } = await searchUnifiedRecipes(userPrompt, { ...filters, limit: 5 });
  return recipes;
}
