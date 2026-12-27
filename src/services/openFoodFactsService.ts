import {withAbortTimeout} from './recipeParser';

export interface OpenFoodFactsNutrition {
  productName: string;
  brand?: string;
  caloriesPer100g: number;
  proteinGPer100g: number;
  carbsGPer100g: number;
  fatGPer100g: number;
  fiberGPer100g: number;
  sourceUrl: string;
}

const OFF_CACHE_KEY = 'kitchenai_off_nutrition_v1';

function readCache(): Record<string, OpenFoodFactsNutrition> {
  try {
    const raw = localStorage.getItem(OFF_CACHE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, OpenFoodFactsNutrition>) : {};
  } catch {
    return {};
  }
}

function writeCache(map: Record<string, OpenFoodFactsNutrition>): void {
  try {
    const keys = Object.keys(map);
    const trimmed = keys.slice(-40).reduce<Record<string, OpenFoodFactsNutrition>>((acc, k) => {
      acc[k] = map[k];
      return acc;
    }, {});
    localStorage.setItem(OFF_CACHE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage errors
  }
}

/**
 * Queries the free Open Food Facts API for ingredient nutrition per 100g.
 * Cached locally in localStorage; returns null cleanly if offline or unmatched.
 */
export async function lookupIngredientNutritionOFF(
  ingredientName: string
): Promise<OpenFoodFactsNutrition | null> {
  const key = ingredientName.trim().toLowerCase();
  if (!key) return null;

  const cached = readCache();
  if (cached[key]) return cached[key];

  try {
    const url = `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(
      key
    )}&search_simple=1&action=process&json=1&page_size=1&fields=product_name,brands,nutriments,url`;

    const data = await withAbortTimeout(async (signal) => {
      const res = await fetch(url, {signal});
      if (!res.ok) return null;
      return (await res.json()) as {
        products?: Array<{
          product_name?: string;
          brands?: string;
          url?: string;
          nutriments?: Record<string, number | undefined>;
        }>;
      };
    }, 5000);

    const p = data?.products?.[0];
    if (!p || !p.nutriments) return null;

    const entry: OpenFoodFactsNutrition = {
      productName: p.product_name?.trim() || ingredientName,
      brand: p.brands?.trim() || undefined,
      caloriesPer100g: Math.round(Number(p.nutriments['energy-kcal_100g'] ?? 0)),
      proteinGPer100g: Number((Number(p.nutriments.proteins_100g ?? 0)).toFixed(1)),
      carbsGPer100g: Number((Number(p.nutriments.carbohydrates_100g ?? 0)).toFixed(1)),
      fatGPer100g: Number((Number(p.nutriments.fat_100g ?? 0)).toFixed(1)),
      fiberGPer100g: Number((Number(p.nutriments.fiber_100g ?? 0)).toFixed(1)),
      sourceUrl: p.url || `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(key)}`,
    };

    writeCache({...cached, [key]: entry});
    return entry;
  } catch {
    return null;
  }
}
