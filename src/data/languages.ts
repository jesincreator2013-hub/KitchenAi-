/**
 * Unified 150+ System Languages Registry (200+ world languages included).
 * Re-exports the flagship registry with BCP-47 speech/STT tag resolution so
 * Voice Recognition & Text-to-Speech automatically match the active script.
 */
export {
  LANGUAGES_200,
  LANGUAGES_200 as SYSTEM_LANGUAGES,
  UI_LABELS,
  UI_LABELS as PREBUNDLED_UI_LABELS,
  getLanguageEntry,
  detectDefaultLanguage,
} from './languages200';

export const QUICK_LANGUAGE_CODES = ['en', 'ta', 'si'] as const;

const DEFAULT_BCP47_MAP: Record<string, string> = {
  en: 'en-US',
  ta: 'ta-IN',
  si: 'si-LK',
  hi: 'hi-IN',
  bn: 'bn-IN',
  te: 'te-IN',
  mr: 'mr-IN',
  ur: 'ur-PK',
  gu: 'gu-IN',
  kn: 'kn-IN',
  ml: 'ml-IN',
  pa: 'pa-IN',
  ar: 'ar-SA',
  he: 'he-IL',
  fa: 'fa-IR',
  tr: 'tr-TR',
  it: 'it-IT',
  fr: 'fr-FR',
  es: 'es-ES',
  de: 'de-DE',
  pt: 'pt-BR',
  ru: 'ru-RU',
  ja: 'ja-JP',
  ko: 'ko-KR',
  zh: 'zh-CN',
  ms: 'ms-MY',
  id: 'id-ID',
  th: 'th-TH',
  vi: 'vi-VN',
  nl: 'nl-NL',
  pl: 'pl-PL',
  sv: 'sv-SE',
  el: 'el-GR',
  uk: 'uk-UA',
  ro: 'ro-RO',
  cs: 'cs-CZ',
  hu: 'hu-HU',
  fi: 'fi-FI',
  no: 'nb-NO',
  da: 'da-DK',
};

export function getSpeechBcp47Tag(code: string): string {
  if (!code) return 'en-US';
  if (code.includes('-')) return code;
  return DEFAULT_BCP47_MAP[code] ?? `${code}-${code.toUpperCase()}`;
}
