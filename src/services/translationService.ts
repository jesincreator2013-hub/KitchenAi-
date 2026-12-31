import {getLanguageEntry} from '../data/languages';
import {callGeminiHeliumTranslate, resolveLanguageSpec} from './aiAdapter';
import {withAbortTimeout} from './recipeParser';
import {speakWithWordHighlight} from './voiceService';
import type {LanguageEntry, VoiceSettings} from '../types/kitchen';

function getCfTranslateUrl(): string {
  try {
    const env = (import.meta as {env?: Record<string, string | undefined>}).env;
    return env?.VITE_CLOUDFLARE_TRANSLATE_URL?.trim() || '';
  } catch {
    return '';
  }
}

function safeStorageGet(key: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, value);
  } catch {
    // ignore storage quota errors
  }
}

function isOnlineNow(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine;
}

/**
 * Exact live translation pipeline across ALL 150+ languages:
 * 1. Instant localStorage cache (`tr_${targetLang.code}_${text.slice(0, 80)}_${text.length}`)
 * 2. Cloudflare Workers AI (@cf/meta/m2m100-1.2b) if configured
 * 3. Gemini Helium fallback when online
 * 4. Offline uncached fallback: returns original text cleanly (never blocks or crashes)
 */
export async function translateLive(text: string, targetLang: LanguageEntry): Promise<string> {
  if (!text || targetLang.code === 'en') return text;
  const cacheKey = `tr_${targetLang.code}_${text.slice(0, 80)}_${text.length}`;
  const cached = safeStorageGet(cacheKey);
  if (cached) return cached;

  // 1) Try Cloudflare Workers AI (@cf/meta/m2m100-1.2b) if configured
  const cfUrl = getCfTranslateUrl();
  if (isOnlineNow() && cfUrl) {
    try {
      const res = await withAbortTimeout(
        (signal) =>
          fetch(cfUrl, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({text, source: 'en', target: targetLang.code}),
            signal,
          }),
        30000
      );
      if (res.ok && (res.headers.get('content-type') || '').toLowerCase().includes('application/json')) {
        const data = (await res.json()) as {
          translation?: string;
          translatedText?: string;
          translated_text?: string;
          result?: {translated_text?: string};
        };
        const cfTranslated =
          data?.translation ||
          data?.translatedText ||
          data?.translated_text ||
          data?.result?.translated_text;
        if (cfTranslated?.trim()) {
          const clean = cfTranslated.trim();
          safeStorageSet(cacheKey, clean);
          return clean;
        }
      }
    } catch {
      // Fall through to Gemini Helium
    }
  }

  // 1b) Try server-side Cloudflare translation proxy if no direct client URL was provided
  if (isOnlineNow() && !cfUrl) {
    try {
      const res = await withAbortTimeout(
        (signal) =>
          fetch('/api/ai/cloudflare-translate', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              text,
              source_lang: 'en',
              target_lang: targetLang.code.split('-')[0],
              model: '@cf/meta/m2m100-1.2b',
            }),
            signal,
          }),
        30000
      );
      if (res.ok && (res.headers.get('content-type') || '').toLowerCase().includes('application/json')) {
        const data = (await res.json()) as {
          configured?: boolean;
          translation?: string;
          translatedText?: string;
          translated_text?: string;
        };
        const cfText = data?.translation || data?.translatedText || data?.translated_text;
        if (data?.configured !== false && cfText?.trim()) {
          const clean = cfText.trim();
          safeStorageSet(cacheKey, clean);
          return clean;
        }
      }
    } catch {
      // Fall through to Gemini Helium
    }
  }

  // 2) Fallback: translate with Gemini Helium when online
  if (isOnlineNow()) {
    const translated = await callGeminiHeliumTranslate(text, targetLang);
    if (translated) {
      safeStorageSet(cacheKey, translated);
      return translated;
    }
  }

  // 3) Offline uncached fallback: never block or crash
  return text;
}

export interface TranslationResult {
  translatedText: string;
  source: 'identity' | 'local-cache' | 'cloudflare-m2m100' | 'ai-router' | 'original-fallback';
}

/**
 * Structured wrapper around `translateLive` preserving source metadata for UI status badges.
 */
export async function translateText(
  text: string,
  targetLangCode: string,
  targetLangName: string,
  sourceLangCode = 'en'
): Promise<TranslationResult> {
  const clean = text.trim();
  if (!clean) return {translatedText: '', source: 'identity'};
  if (targetLangCode.toLowerCase() === sourceLangCode.toLowerCase()) {
    return {translatedText: clean, source: 'identity'};
  }

  const entry = getLanguageEntry(targetLangCode);
  const targetLang: LanguageEntry =
    entry.code === 'en' && targetLangCode !== 'en'
      ? {
          code: targetLangCode,
          englishName: targetLangName || targetLangCode,
          nativeName: targetLangName || targetLangCode,
          rtl: false,
          region: 'Global',
          prebundled: false,
        }
      : entry;

  const cacheKey = `tr_${targetLang.code}_${clean.slice(0, 80)}_${clean.length}`;
  const wasCached = Boolean(safeStorageGet(cacheKey));
  const translated = await translateLive(clean, targetLang);

  if (wasCached && translated) {
    return {translatedText: translated, source: 'local-cache'};
  }
  if (translated && translated !== clean) {
    return {translatedText: translated, source: 'ai-router'};
  }
  return {translatedText: clean, source: 'original-fallback'};
}

/**
 * Translates text into the user's active language (150+ list) via `translateLive`
 * and immediately plays it through the selected Male / Female / Neutral voice.
 */
export async function translateAndSpeak(input: {
  text: string;
  targetLangCode: string;
  targetLangName: string;
  voiceSettings?: VoiceSettings;
  onWordIndex?: (wordIdx: number) => void;
  onTranslated?: (result: TranslationResult) => void;
  onNoNativeVoice?: (textToSpeak: string, bcp47: string) => void;
  onEnd?: () => void;
}): Promise<TranslationResult> {
  const spec = resolveLanguageSpec(input.targetLangCode, input.targetLangName);
  const result = await translateText(input.text, spec.code, spec.englishName);
  input.onTranslated?.(result);

  speakWithWordHighlight({
    text: result.translatedText,
    languageCode: spec.code,
    persona: input.voiceSettings?.persona ?? 'neutral',
    rate: input.voiceSettings?.rate ?? 0.95,
    pitch: input.voiceSettings?.pitch ?? 1,
    preferredVoiceURI: input.voiceSettings?.preferredVoiceURI,
    onWordIndex: input.onWordIndex,
    onNoNativeVoice: input.onNoNativeVoice
      ? () => input.onNoNativeVoice?.(result.translatedText, spec.bcp47)
      : undefined,
    onEnd: input.onEnd,
  });

  return result;
}
