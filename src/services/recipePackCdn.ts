import {withAbortTimeout} from './recipeParser';
import type {ContinentType, Recipe} from '../types/kitchen';

export interface EcosystemRecipePack {
  id: string;
  title: string;
  source: 'cloudflare-r2' | 'huggingface';
  continent: ContinentType | 'Global';
  estimatedRecipes: number;
  chunkPath: string;
  description: string;
}

const CDN_BASE =
  ((import.meta as {env?: Record<string, string | undefined>}).env?.VITE_RECIPE_CLOUD_CDN_URL)?.trim() || '';

/**
 * Curated chunked open-source dataset pack index (50K–200K+ JSON slices).
 * Never bundles monolithic datasets into the client app.
 */
export function getEcosystemRecipePacks(): EcosystemRecipePack[] {
  return [
    {
      id: 'pack-asia',
      title: 'Asia Heritage Pack',
      source: 'cloudflare-r2',
      continent: 'Asia',
      estimatedRecipes: 48000,
      chunkPath: '/cuisines/asia.json',
      description: 'Sri Lankan, South Asian, Japanese, Thai, and regional home curries.',
    },
    {
      id: 'pack-europe',
      title: 'Europe Pantry Pack',
      source: 'cloudflare-r2',
      continent: 'Europe',
      estimatedRecipes: 52000,
      chunkPath: '/cuisines/europe.json',
      description: 'Italian pastas, Spanish rice dishes, French stews, and baked breads.',
    },
    {
      id: 'pack-africa-americas',
      title: 'Africa & Americas Slice',
      source: 'huggingface',
      continent: 'Global',
      estimatedRecipes: 44000,
      chunkPath: '/cuisines/africa-americas.json',
      description: 'Jollof, tagines, tacos, feijoada, arepas, and weeknight bowls.',
    },
    {
      id: 'pack-oceania-baking',
      title: 'Oceania & Baking Lab',
      source: 'huggingface',
      continent: 'Oceania',
      estimatedRecipes: 36000,
      chunkPath: '/cuisines/oceania-baking.json',
      description: 'Pies, pavlova desserts, sponges, and no-oven steamer adaptations.',
    },
  ];
}

export async function loadRecipePackChunk(pack: EcosystemRecipePack): Promise<Recipe[]> {
  if (!CDN_BASE) return [];
  try {
    const cleanBase = CDN_BASE.replace(/\/$/, '');
    const url = `${cleanBase}${pack.chunkPath}`;
    const data = await withAbortTimeout(async (signal) => {
      const res = await fetch(url, {signal});
      if (!res.ok) return [];
      return (await res.json()) as Recipe[];
    }, 6500);
    return Array.isArray(data) ? data.map((r) => ({...r, externalSource: 'cloud-cdn' as const})) : [];
  } catch {
    return [];
  }
}
