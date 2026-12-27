/**
 * AI Cache Repair Utility
 *
 * Heavy on-device Qwen3-0.6B browser/WebGPU loading has been completely removed
 * to eliminate browser RAM crashes. Qwen3-0.6B now runs via an optional Cloud Endpoint
 * (VITE_QWEN_CLOUD_URL / server /api/ai/qwen-cloud).
 *
 * This module only cleans up leftover model caches from Cache API & IndexedDB
 * and clears stale local Qwen startup flags.
 */

export const LEGACY_LOCAL_QWEN_FLAG = 'localQwenEnabled';

export function resetLocalQwenStartupFlag(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(LEGACY_LOCAL_QWEN_FLAG);
    }
  } catch {
    // ignore storage errors
  }
}

function deleteIndexedDbByName(name: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(false);
        return;
      }
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      req.onblocked = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

/**
 * Deletes leftover cached model weights from browser `caches.keys()` and `IndexedDB`,
 * and removes stale local Qwen preference flags while preserving user cookbooks & recipes.
 */
export async function clearOldAiCache(): Promise<{
  cachesCleared: number;
  dbsCleared: number;
}> {
  resetLocalQwenStartupFlag();

  try {
    if (typeof localStorage !== 'undefined') {
      const rawPrefs = localStorage.getItem('kitchenai_prefs_v1');
      if (rawPrefs) {
        const parsed = JSON.parse(rawPrefs) as Record<string, unknown>;
        delete parsed.enableLocalQwen;
        if (!parsed.aiRuntimeMode) {
          parsed.aiRuntimeMode = 'gemini-studio';
        }
        localStorage.setItem('kitchenai_prefs_v1', JSON.stringify(parsed));
      }
    }
  } catch {
    // ignore corrupted prefs JSON during cleanup
  }

  let cachesCleared = 0;
  try {
    if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
      const keys = await caches.keys();
      for (const key of keys) {
        if (/google-fonts|gstatic/i.test(key)) continue;
        if (/transformers|onnx|huggingface|qwen|kokoro|webllm|model|ai/i.test(key)) {
          const deleted = await caches.delete(key);
          if (deleted) cachesCleared += 1;
        }
      }
    }
  } catch {
    // ignore Cache API errors
  }

  let dbsCleared = 0;
  try {
    if (typeof indexedDB !== 'undefined') {
      const candidateNames = new Set<string>([
        'transformers-cache',
        'onnxruntime-cache',
        'kokoro-cache',
        'huggingface-cache',
        'webllm-cache',
      ]);
      const idbWithList = indexedDB as unknown as {
        databases?: () => Promise<Array<{name?: string}>>;
      };
      if (typeof idbWithList.databases === 'function') {
        const list = await idbWithList.databases();
        for (const entry of list) {
          if (
            entry?.name &&
            entry.name !== 'kitchenai_cookbooks_v1' &&
            /transformers|onnx|huggingface|qwen|kokoro|webllm/i.test(entry.name)
          ) {
            candidateNames.add(entry.name);
          }
        }
      }
      for (const dbName of candidateNames) {
        const deleted = await deleteIndexedDbByName(dbName);
        if (deleted) dbsCleared += 1;
      }
    }
  } catch {
    // ignore IndexedDB errors
  }

  return {cachesCleared, dbsCleared};
}

export const clearLocalAiCacheAndRepair = clearOldAiCache;
