/**
 * Crash-safe helpers for browser storage, JSON API fetches, and optional Web APIs.
 * Guarantees that corrupted localStorage, missing env vars, HTML 404/500 responses,
 * or restricted iframe/browser APIs can never throw an unhandled error.
 */

import {
  FAST_LOOKUP_TIMEOUT_MS,
  TIMEOUT_USER_MESSAGE,
  isAbortError,
} from './safeFetch';

const KITCHEN_CACHE_PREFIXES = ['kitchenai_', 'kitchen_ai_', 'ka_'];
const KITCHEN_CACHE_EXACT_KEYS = [
  'lang',
  'recipes',
  'savedIds',
  'verifiedMap',
  'prefs',
  'courseProgress',
  'cookbook_cache',
];

function isBrowser(): boolean {
  return typeof window !== 'undefined';
}

export const safeStorage = {
  get<T>(key: string, fallback: T): T {
    if (!isBrowser()) return fallback;
    try {
      const raw = window.localStorage.getItem(key);
      if (raw === null || raw === '') return fallback;
      return JSON.parse(raw) as T;
    } catch (err) {
      console.warn(`[safeStorage] Failed to read "${key}":`, err);
      return fallback;
    }
  },

  getString(key: string, fallback = ''): string {
    if (!isBrowser()) return fallback;
    try {
      const raw = window.localStorage.getItem(key);
      return raw === null ? fallback : raw;
    } catch {
      return fallback;
    }
  },

  set(key: string, value: unknown): boolean {
    if (!isBrowser()) return false;
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (err) {
      console.warn(`[safeStorage] Failed to write "${key}":`, err);
      return false;
    }
  },

  setString(key: string, value: string): boolean {
    if (!isBrowser()) return false;
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch (err) {
      console.warn(`[safeStorage] Failed to write string "${key}":`, err);
      return false;
    }
  },

  remove(key: string): void {
    if (!isBrowser()) return;
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Ignore storage access errors in private/restricted iframes
    }
  },

  clearKitchenCaches(): void {
    if (!isBrowser()) return;
    try {
      const toDelete: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (!k) continue;
        if (
          KITCHEN_CACHE_EXACT_KEYS.includes(k) ||
          KITCHEN_CACHE_PREFIXES.some((prefix) => k.startsWith(prefix))
        ) {
          toDelete.push(k);
        }
      }
      for (const k of toDelete) {
        try {
          window.localStorage.removeItem(k);
        } catch {
          // Ignore individual removal failures
        }
      }
    } catch (err) {
      console.warn('[safeStorage] Failed to clear caches:', err);
    }

    // Best-effort clear of local IndexedDB database
    try {
      if (hasIndexedDB()) {
        window.indexedDB.deleteDatabase('kitchenai_recipes_db');
      }
    } catch {
      // Ignore IndexedDB failures in restricted browsers
    }
  },
};

export interface SafeFetchResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error?: string;
  isHtml?: boolean;
  isTimeout?: boolean;
}

export async function safeFetchJson<T = unknown>(
  url: string,
  init: RequestInit = {},
  timeoutMs = FAST_LOOKUP_TIMEOUT_MS,
): Promise<SafeFetchResult<T>> {
  const controller = new AbortController();
  let timedOut = false;
  const externalSignal = init.signal;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      return { ok: false, status: 0, data: null, error: 'Request cancelled.' };
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
    });

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const isJson = contentType.includes('application/json') || contentType.includes('+json');

    if (!isJson) {
      const text = await res.text().catch(() => '');
      const looksLikeHtml =
        contentType.includes('text/html') || text.trimStart().startsWith('<');
      return {
        ok: false,
        status: res.status,
        data: null,
        isHtml: looksLikeHtml,
        error: looksLikeHtml
          ? `Server returned an unexpected HTML page (HTTP ${res.status || 'unknown'}).`
          : res.ok
            ? 'Server returned a non-JSON response.'
            : text.slice(0, 180) || `HTTP ${res.status}`,
      };
    }

    let parsed: unknown = null;
    try {
      parsed = await res.json();
    } catch {
      return {
        ok: false,
        status: res.status,
        data: null,
        error: `Invalid JSON response (HTTP ${res.status}).`,
      };
    }

    if (!res.ok) {
      const msg =
        parsed &&
        typeof parsed === 'object' &&
        'error' in parsed &&
        typeof (parsed as { error?: unknown }).error === 'string'
          ? (parsed as { error: string }).error
          : parsed &&
              typeof parsed === 'object' &&
              'message' in parsed &&
              typeof (parsed as { message?: unknown }).message === 'string'
            ? (parsed as { message: string }).message
            : `Request failed (HTTP ${res.status}).`;
      return { ok: false, status: res.status, data: parsed as T, error: msg };
    }

    return { ok: true, status: res.status, data: parsed as T };
  } catch (err) {
    if (externalSignal?.aborted && !timedOut) {
      return { ok: false, status: 0, data: null, error: 'Request cancelled.' };
    }
    if (timedOut || isAbortError(err)) {
      return {
        ok: false,
        status: 0,
        data: null,
        isTimeout: true,
        error: TIMEOUT_USER_MESSAGE,
      };
    }
    const message = err instanceof Error ? err.message : 'Network request failed.';
    return { ok: false, status: 0, data: null, error: message };
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function hasSpeechSynthesis(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      typeof window.speechSynthesis?.speak === 'function'
    );
  } catch {
    return false;
  }
}

export function hasGeolocation(): boolean {
  try {
    return (
      typeof navigator !== 'undefined' &&
      'geolocation' in navigator &&
      typeof navigator.geolocation?.getCurrentPosition === 'function'
    );
  } catch {
    return false;
  }
}

export function hasMediaDevices(): boolean {
  try {
    return (
      typeof navigator !== 'undefined' &&
      'mediaDevices' in navigator &&
      typeof navigator.mediaDevices?.getUserMedia === 'function'
    );
  } catch {
    return false;
  }
}

export function hasIndexedDB(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined' && window.indexedDB !== null;
  } catch {
    return false;
  }
}
