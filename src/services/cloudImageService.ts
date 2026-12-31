import {withAbortTimeout} from './recipeParser';
import {getCuisineFallbackImage} from './recipeRepository';
import type {CuisineType} from '../types/kitchen';

const DB_NAME = 'kitchenai_media_v1';
const STORE_NAME = 'generated_images';

const CF_IMAGE_URL =
  ((import.meta as {env?: Record<string, string | undefined>}).env?.VITE_CLOUDFLARE_IMAGE_URL)?.trim() || '';

export interface GeneratedPhotoResult {
  imageUrl: string;
  source: 'cloudflare-flux' | 'indexeddb-cache' | 'cuisine-fallback';
  message?: string;
}

function openMediaDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function getCachedGeneratedPhoto(recipeId: string): Promise<string | null> {
  const db = await openMediaDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(recipeId);
      req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function setCachedGeneratedPhoto(recipeId: string, dataUrl: string): Promise<void> {
  const db = await openMediaDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(dataUrl, recipeId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Generates a realistic food photo using an optional Cloudflare Workers AI endpoint
 * running FLUX.1-schnell (10,000 free Neurons/day; zero API keys in frontend code).
 * Results are cached in IndexedDB so each dish is only generated once.
 * Falls back cleanly to cuisine-matched high-res photography when unconfigured or capped.
 */
export async function generateRecipeFoodPhoto(input: {
  recipeId: string;
  title: string;
  cuisine: CuisineType;
  description?: string;
}): Promise<GeneratedPhotoResult> {
  const cached = await getCachedGeneratedPhoto(input.recipeId);
  if (cached) {
    return {imageUrl: cached, source: 'indexeddb-cache', message: 'Loaded from local image cache.'};
  }

  const prompt = `Warm editorial food photography of ${input.title} (${input.cuisine}), plated on cream stoneware ceramic plate over natural linen tablecloth, soft daylight, appetizing home-cooked texture, shallow depth of field, no text, no watermark.`;

  const endpoint = CF_IMAGE_URL || '/api/ai/cloudflare-image';
  try {
    const payload = await withAbortTimeout(async (signal) => {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          prompt,
          model: '@cf/black-forest-labs/flux-1-schnell',
          recipeId: input.recipeId,
        }),
        signal,
      });
      if (!res.ok) return {configured: false, imageBase64: null};
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('application/json')) return {configured: false, imageBase64: null};
      return (await res.json()) as {
        configured?: boolean;
        imageBase64?: string | null;
        imageUrl?: string | null;
        mimeType?: string;
      };
    }, 9000);

    if (payload.configured !== false) {
      const finalUrl = payload.imageBase64
        ? payload.imageBase64.startsWith('data:')
          ? payload.imageBase64
          : `data:${payload.mimeType || 'image/jpeg'};base64,${payload.imageBase64}`
        : payload.imageUrl || '';

      if (finalUrl) {
        await setCachedGeneratedPhoto(input.recipeId, finalUrl);
        return {
          imageUrl: finalUrl,
          source: 'cloudflare-flux',
          message: 'Generated with FLUX.1-schnell & saved offline.',
        };
      }
    }
  } catch {
    // Graceful fallback below
  }

  return {
    imageUrl: getCuisineFallbackImage(input.cuisine),
    source: 'cuisine-fallback',
    message: 'Showing curated cuisine photo (configure VITE_CLOUDFLARE_IMAGE_URL to enable FLUX.1-schnell).',
  };
}
