import type {VoicePersona} from '../types/kitchen';

export interface OfflineTTSPack {
  id: string;
  engine: 'piper' | 'kokoro';
  languageCode: string;
  label: string;
  persona: VoicePersona;
  approxSizeMb: number;
  installed: boolean;
}

export interface ExternalTTSAdapter {
  id: string;
  name: string;
  engine: 'piper' | 'kokoro';
  listInstalledPacks: () => OfflineTTSPack[];
  supportsLanguage: (languageCode: string) => boolean;
  synthesize: (input: {
    text: string;
    languageCode: string;
    persona: VoicePersona;
    rate: number;
    pitch: number;
  }) => Promise<Blob | null>;
}

const registeredAdapters = new Map<string, ExternalTTSAdapter>();

/**
 * Register a downloadable lightweight open-source TTS adapter (e.g. Piper or Kokoro WASM).
 * UI components automatically upgrade from Web Speech API without rewriting playback logic.
 */
export function registerExternalTTSAdapter(adapter: ExternalTTSAdapter): void {
  registeredAdapters.set(adapter.id, adapter);
}

export function getRegisteredTTSAdapters(): ExternalTTSAdapter[] {
  return Array.from(registeredAdapters.values());
}

export function findExternalTTSAdapter(languageCode: string): ExternalTTSAdapter | null {
  for (const adapter of registeredAdapters.values()) {
    if (adapter.supportsLanguage(languageCode)) return adapter;
  }
  return null;
}

export function getPlannedOpenSourceVoicePacks(): OfflineTTSPack[] {
  const dynamic = getRegisteredTTSAdapters().flatMap((a) => a.listInstalledPacks());
  if (dynamic.length > 0) return dynamic;
  return [
    {id: 'kokoro-en-af', engine: 'kokoro', languageCode: 'en', label: 'Kokoro English (Warm Female)', persona: 'female', approxSizeMb: 82, installed: false},
    {id: 'kokoro-en-am', engine: 'kokoro', languageCode: 'en', label: 'Kokoro English (Calm Male)', persona: 'male', approxSizeMb: 82, installed: false},
    {id: 'piper-ta-in', engine: 'piper', languageCode: 'ta', label: 'Piper Tamil (Natural)', persona: 'neutral', approxSizeMb: 60, installed: false},
    {id: 'piper-si-lk', engine: 'piper', languageCode: 'si', label: 'Piper Sinhala (Natural)', persona: 'neutral', approxSizeMb: 60, installed: false},
  ];
}
