import { UI_LABELS } from '../data/languages200';
import type { UILabels } from '../types/kitchen';
import { safeStorage } from '../utils/safeStorage';

const CACHE_PREFIX = 'kitchenai_i18n_v1_';

export function getCachedLabels(languageCode: string): UILabels | null {
  const safeCode = typeof languageCode === 'string' && languageCode ? languageCode : 'en';
  const base = safeCode.split('-')[0].toLowerCase();
  if (UI_LABELS[safeCode]) return UI_LABELS[safeCode];
  if (UI_LABELS[base]) return UI_LABELS[base];
  const parsed = safeStorage.get<Partial<UILabels> | null>(CACHE_PREFIX + safeCode, null);
  if (!parsed || typeof parsed !== 'object') return null;
  return { ...UI_LABELS.en, ...parsed };
}

export function saveCachedLabels(languageCode: string, labels: Partial<UILabels>): void {
  if (!languageCode) return;
  safeStorage.set(CACHE_PREFIX + languageCode, labels);
}

export function listCachedLanguageCodes(): string[] {
  const bundled = Object.keys(UI_LABELS);
  const cached: string[] = [];
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith(CACHE_PREFIX)) {
          cached.push(k.replace(CACHE_PREFIX, ''));
        }
      }
    }
  } catch {
    // Ignore storage access errors in restricted iframes
  }
  return Array.from(new Set([...bundled, ...cached]));
}

export function clearTranslationCache(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const toDelete: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(CACHE_PREFIX)) toDelete.push(k);
    }
    toDelete.forEach((k) => safeStorage.remove(k));
  } catch {
    // Ignore storage access errors
  }
}
