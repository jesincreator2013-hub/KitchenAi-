import {UI_LABELS} from '../data/languages200';
import type {UILabels} from '../types/kitchen';

const CACHE_PREFIX = 'kitchenai_i18n_v1_';

export function getCachedLabels(languageCode: string): UILabels | null {
  const base = languageCode.split('-')[0].toLowerCase();
  if (UI_LABELS[languageCode]) return UI_LABELS[languageCode];
  if (UI_LABELS[base]) return UI_LABELS[base];
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + languageCode);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UILabels>;
    return {...UI_LABELS.en, ...parsed};
  } catch {
    return null;
  }
}

export function saveCachedLabels(languageCode: string, labels: Partial<UILabels>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(CACHE_PREFIX + languageCode, JSON.stringify(labels));
  } catch {
    // Storage quota exceeded — ignore gracefully
  }
}

export function listCachedLanguageCodes(): string[] {
  const bundled = Object.keys(UI_LABELS);
  if (typeof localStorage === 'undefined') return bundled;
  const cached: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(CACHE_PREFIX)) {
      cached.push(k.replace(CACHE_PREFIX, ''));
    }
  }
  return Array.from(new Set([...bundled, ...cached]));
}

export function clearTranslationCache(): void {
  if (typeof localStorage === 'undefined') return;
  const toDelete: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(CACHE_PREFIX)) toDelete.push(k);
  }
  toDelete.forEach((k) => localStorage.removeItem(k));
}
