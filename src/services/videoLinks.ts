import {getLanguageEntry} from '../data/languages200';
import type {RecipeVideoTutorial} from '../types/kitchen';

export function buildYouTubeSearchUrl(query: string): string {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query.trim())}`;
}

export function get3VideoTutorials(
  recipeId: string,
  englishTitle: string,
  localizedTitle: string,
  languageCode: string,
  existingEmbedId?: string
): RecipeVideoTutorial[] {
  const lang = getLanguageEntry(languageCode);

  const shortQuery = `${englishTitle} quick recipe youtube shorts`;
  const fullQuery = `${englishTitle} step by step full recipe tutorial`;
  const localQuery =
    lang.code === 'en'
      ? `${englishTitle} easy home style recipe`
      : `${localizedTitle || englishTitle} recipe in ${lang.englishName}`;

  return [
    {
      id: `${recipeId}-vid-short`,
      slot: 'quick_short',
      title: `${englishTitle} — Quick Look`,
      languageCode: 'en',
      searchUrl: buildYouTubeSearchUrl(shortQuery),
      watchHint: 'Scan portion balance and final glossy texture before heating your pan.',
      requiresInternet: true,
    },
    {
      id: `${recipeId}-vid-full`,
      slot: 'full_tutorial',
      title: `${englishTitle} — Full Step-by-Step`,
      languageCode: 'en',
      searchUrl: buildYouTubeSearchUrl(fullQuery),
      embedYoutubeId: existingEmbedId,
      watchHint: 'Watch for the golden-brown onion stage and simmer thickness cue.',
      requiresInternet: true,
    },
    {
      id: `${recipeId}-vid-local`,
      slot: 'local_language',
      title:
        lang.code === 'en'
          ? `${englishTitle} — Home-Cook Tips`
          : `${localizedTitle || englishTitle} — ${lang.nativeName}`,
      languageCode: lang.code,
      searchUrl: buildYouTubeSearchUrl(localQuery),
      watchHint:
        lang.code === 'en'
          ? 'Compare seasoning timing and budget swaps from home cooks.'
          : `Hear tips and ingredient names explained naturally in ${lang.nativeName}.`,
      requiresInternet: true,
    },
  ];
}
