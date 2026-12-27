import {registerExternalTTSAdapter, type ExternalTTSAdapter} from './ttsAdapters';
import type {VoicePersona} from '../types/kitchen';

export interface KokoroVoiceOption {
  id: string;
  label: string;
  gender: 'male' | 'female';
  accent: 'US' | 'UK';
}

export const KOKORO_VOICES: KokoroVoiceOption[] = [
  {id: 'af_heart', label: 'Heart (US Female · Warm)', gender: 'female', accent: 'US'},
  {id: 'af_bella', label: 'Bella (US Female · Bright)', gender: 'female', accent: 'US'},
  {id: 'bf_emma', label: 'Emma (UK Female · Clear)', gender: 'female', accent: 'UK'},
  {id: 'am_adam', label: 'Adam (US Male · Natural)', gender: 'male', accent: 'US'},
  {id: 'am_michael', label: 'Michael (US Male · Calm)', gender: 'male', accent: 'US'},
  {id: 'bm_george', label: 'George (UK Male · Warm)', gender: 'male', accent: 'UK'},
];

export const KOKORO_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';

export interface KokoroEngineState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  progress: number;
  message: string;
  selectedVoiceId: string;
}

let state: KokoroEngineState = {
  status: 'idle',
  progress: 0,
  message: 'Not downloaded (~92 MB q8 ONNX, cached locally, Apache-2.0)',
  selectedVoiceId: 'af_heart',
};

interface KokoroInstance {
  generate: (
    text: string,
    opts?: {voice?: string; speed?: number}
  ) => Promise<{toBlob: () => Blob | Promise<Blob>}>;
}

let instance: KokoroInstance | null = null;
const listeners = new Set<(next: KokoroEngineState) => void>();

function emit(patch: Partial<KokoroEngineState>): void {
  state = {...state, ...patch};
  listeners.forEach((fn) => fn(state));
}

export function getKokoroState(): KokoroEngineState {
  return state;
}

export function subscribeKokoroState(fn: (next: KokoroEngineState) => void): () => void {
  listeners.add(fn);
  fn(state);
  return () => listeners.delete(fn);
}

export function setKokoroSelectedVoice(voiceId: string): void {
  if (KOKORO_VOICES.some((v) => v.id === voiceId)) {
    emit({selectedVoiceId: voiceId});
  }
}

export function pickKokoroVoiceForPersona(
  persona: VoicePersona,
  preferredVoiceId?: string
): string {
  if (preferredVoiceId && KOKORO_VOICES.some((v) => v.id === preferredVoiceId)) {
    const chosen = KOKORO_VOICES.find((v) => v.id === preferredVoiceId)!;
    if (persona === 'neutral' || chosen.gender === persona) {
      return chosen.id;
    }
  }
  if (persona === 'male') return 'am_adam';
  if (persona === 'female') return 'af_heart';
  return 'af_heart';
}

export function isKokoroReady(): boolean {
  return state.status === 'ready' && instance !== null;
}

function registerAdapter(): void {
  const adapter: ExternalTTSAdapter = {
    id: 'kokoro-82m-onnx',
    name: 'Kokoro-82M Neural Voice (Local q8)',
    engine: 'kokoro',
    supportsLanguage: (langCode: string) =>
      langCode.toLowerCase().startsWith('en'),
    listInstalledPacks: () =>
      KOKORO_VOICES.map((v) => ({
        id: `kokoro-${v.id}`,
        engine: 'kokoro',
        languageCode: 'en',
        label: `Kokoro ${v.label}`,
        persona: v.gender,
        approxSizeMb: 92,
        installed: state.status === 'ready',
      })),
    synthesize: async ({text, persona, rate}) => {
      return kokoroSpeak(text, {
        voice: pickKokoroVoiceForPersona(persona, state.selectedVoiceId),
        speed: rate,
      });
    },
  };
  registerExternalTTSAdapter(adapter);
}

export async function kokoroSpeak(text: string, opts?: {voice?: string; speed?: number}): Promise<Blob | null> {
  if (!instance || state.status !== 'ready') return null;
  const voice = opts?.voice || pickKokoroVoiceForPersona('neutral', state.selectedVoiceId);
  try {
    const audio = await instance.generate(text, {
      voice,
      speed: Math.min(1.35, Math.max(0.75, opts?.speed ?? 1)),
    });
    const blob = await audio.toBlob();
    return blob instanceof Blob ? blob : null;
  } catch {
    return null;
  }
}

/**
 * Lazy-downloads kokoro-js (onnx-community/Kokoro-82M-v1.0-ONNX, q8 ~92 MB).
 * Cached locally by the browser Cache API / IndexedDB for offline natural speech.
 */
export async function downloadKokoroVoicePack(): Promise<boolean> {
  if (state.status === 'ready' && instance) return true;
  if (state.status === 'loading') return false;

  emit({
    status: 'loading',
    progress: 8,
    message: 'Loading Kokoro-82M runtime...',
  });

  try {
    const mod = await import('kokoro-js');
    const KokoroTTS = mod.KokoroTTS;
    if (!KokoroTTS || typeof KokoroTTS.from_pretrained !== 'function') {
      throw new Error('kokoro-js module unavailable in this runtime.');
    }

    const loaded = (await KokoroTTS.from_pretrained(KOKORO_MODEL_ID, {
      dtype: 'q8',
      device: 'wasm',
      progress_callback: (info: {progress?: number; status?: string}) => {
        if (typeof info?.progress === 'number') {
          const pct = Math.min(98, Math.max(10, Math.round(info.progress)));
          emit({progress: pct, message: `Downloading Natural Voice Pack... ${pct}%`});
        }
      },
    })) as KokoroInstance;

    instance = loaded;
    registerAdapter();
    emit({
      status: 'ready',
      progress: 100,
      message: 'Natural Voice Pack ready offline (6 Male & Female neural voices).',
    });
    return true;
  } catch (err) {
    emit({
      status: 'error',
      progress: 0,
      message:
        err instanceof Error
          ? `Voice pack unavailable right now (${err.message.slice(0, 70)}). Using natural OS voices.`
          : 'Could not download neural voice pack. Using natural OS voices.',
    });
    return false;
  }
}

export function unloadKokoroModel(): void {
  instance = null;
  emit({
    status: 'idle',
    progress: 0,
    message: 'Unloaded from memory. Tap to reload anytime (~92 MB cached).',
  });
}
