import { GoogleGenAI } from '@google/genai';
import { getSpeechBcp47Tag } from '../data/languages';
import { classifyVoiceGender, waitForSystemVoices } from './voiceService';
import { getKokoroState, downloadKokoroVoicePack, unloadKokoroModel, kokoroSpeak } from './kokoroService';
import type { VoicePersona } from '../types/kitchen';

export type TTSEngineMode = 'auto' | 'gemini' | 'kokoro' | 'device';
export type GeminiTTSQuality = 'fast' | 'expressive';

export interface TTSOptions {
  engineMode?: TTSEngineMode;
  geminiQuality?: GeminiTTSQuality;
  voicePersona?: VoicePersona;
  rate?: number;
  pitch?: number;
  languageCode?: string;
  onEngineChange?: (engine: 'Gemini TTS' | 'Kokoro Offline' | 'Device Voice') => void;
}

const audioCache = new Map<string, string>(); // cache key -> object URL
let currentAudioElement: HTMLAudioElement | null = null;
let currentUtterance: SpeechSynthesisUtterance | null = null;
let currentActiveEngine: 'Gemini TTS' | 'Kokoro Offline' | 'Device Voice' = 'Device Voice';

function getApiKey(): string {
  try {
    const env = (import.meta as { env?: Record<string, string | undefined> }).env;
    return env?.VITE_GEMINI_API_KEY || env?.GEMINI_API_KEY || '';
  } catch {
    return '';
  }
}

export function getCurrentTTSEngine(): 'Gemini TTS' | 'Kokoro Offline' | 'Device Voice' {
  return currentActiveEngine;
}

export function stopAllSpeech(): void {
  if (currentAudioElement) {
    try {
      currentAudioElement.pause();
      currentAudioElement.currentTime = 0;
    } catch {}
    currentAudioElement = null;
  }
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    try {
      window.speechSynthesis.cancel();
    } catch {}
  }
  currentUtterance = null;
}

export async function speakText(text: string, options: TTSOptions = {}): Promise<void> {
  if (!text || !text.trim()) return;
  stopAllSpeech();

  const mode = options.engineMode || 'auto';
  const quality = options.geminiQuality || 'fast';
  const persona = options.voicePersona || 'neutral';
  const langCode = options.languageCode || 'en';
  const rate = options.rate || 1;

  const isOnline = typeof navigator !== 'undefined' && navigator.onLine;
  const apiKey = getApiKey();

  // Tier 1 — Gemini TTS (Online)
  if ((mode === 'auto' || mode === 'gemini') && isOnline && apiKey) {
    const modelName = quality === 'expressive' ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts';
    const cacheKey = `tts_${modelName}_${persona}_${langCode}_${text}`;

    if (audioCache.has(cacheKey)) {
      const audioUrl = audioCache.get(cacheKey)!;
      currentActiveEngine = 'Gemini TTS';
      options.onEngineChange?.('Gemini TTS');
      await playAudioUrl(audioUrl, rate);
      return;
    }

    try {
      const ai = new GoogleGenAI({ apiKey });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);

      // Request audio via Gemini TTS
      const responsePromise = ai.models.generateContent({
        model: modelName,
        contents: `Read the following recipe step aloud naturally in voice style ${persona} (${langCode}):\n\n${text}`,
        config: {
          responseMimeType: 'audio/mp3',
        },
      });

      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Gemini TTS timeout')), 15000)
      );

      const res: any = await Promise.race([responsePromise, timeoutPromise]);
      clearTimeout(timer);

      // If binary audio returned
      const candidates = res?.candidates || res?.output || [];
      const part = candidates[0]?.content?.parts?.[0];
      const audioBytes = part?.inlineData?.data || res?.audioBytes;

      if (audioBytes) {
        const blob = base64ToBlob(audioBytes, 'audio/mp3');
        const url = URL.createObjectURL(blob);
        audioCache.set(cacheKey, url);
        currentActiveEngine = 'Gemini TTS';
        options.onEngineChange?.('Gemini TTS');
        await playAudioUrl(url, rate);
        return;
      }
    } catch {
      // Fall through to Tier 2 / Tier 3 on HTTP 429, timeout, or failure
    }
  }

  // Tier 2 — Offline Kokoro-82M (if downloaded and language supported, e.g. en, es, fr, etc., but not Tamil/Sinhala)
  const kokoroState = getKokoroState();
  const isSupportedByKokoro = !['ta', 'si', 'ta-in', 'si-lk'].some(l => langCode.toLowerCase().startsWith(l));

  if ((mode === 'auto' || mode === 'kokoro') && kokoroState.status === 'ready' && isSupportedByKokoro) {
    try {
      const voiceId = persona === 'male' ? 'am_adam' : persona === 'female' ? 'af_heart' : 'af_nicole';
      const blob = await kokoroSpeak(text, { voice: voiceId, speed: rate });
      if (blob) {
        const url = URL.createObjectURL(blob);
        currentActiveEngine = 'Kokoro Offline';
        options.onEngineChange?.('Kokoro Offline');
        await playAudioUrl(url, rate);
        return;
      }
    } catch {
      // Fall through to Tier 3 on error
    }
  }

  // Tier 3 — Tuned Browser speechSynthesis Fallback
  currentActiveEngine = 'Device Voice';
  options.onEngineChange?.('Device Voice');
  await speakWithBrowserFallback(text, langCode, persona, rate, options.pitch || 1);
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const byteChars = atob(base64);
  const byteNumbers = new Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i++) {
    byteNumbers[i] = byteChars.charCodeAt(i);
  }
  const byteArray = new Uint8Array(byteNumbers);
  return new Blob([byteArray], { type: mimeType });
}

async function playAudioUrl(url: string, rate: number): Promise<void> {
  return new Promise((resolve) => {
    const audio = new Audio(url);
    currentAudioElement = audio;
    audio.playbackRate = rate;
    audio.onended = () => {
      currentAudioElement = null;
      resolve();
    };
    audio.onerror = () => {
      currentAudioElement = null;
      resolve();
    };
    audio.play().catch(() => {
      currentAudioElement = null;
      resolve();
    });
  });
}

async function speakWithBrowserFallback(
  text: string,
  langCode: string,
  persona: VoicePersona,
  rate: number,
  pitch: number
): Promise<void> {
  if (typeof window === 'undefined' || !window.speechSynthesis) return;

  const voices = await waitForSystemVoices(1000);
  const bcp47 = getSpeechBcp47Tag(langCode).toLowerCase();
  const langPrefix = bcp47.split('-')[0];

  const matched = voices.filter((v) => {
    const vLang = v.lang.toLowerCase();
    return vLang === bcp47 || vLang.startsWith(langPrefix);
  });

  const ranked = matched.sort((a, b) => {
    const gA = classifyVoiceGender({ name: a.name, lang: a.lang });
    const gB = classifyVoiceGender({ name: b.name, lang: b.lang });
    if (gA === persona && gB !== persona) return -1;
    if (gB === persona && gA !== persona) return 1;
    return 0;
  });

  const chosenVoice = ranked[0] || voices.find((v) => v.lang.toLowerCase().startsWith('en')) || voices[0];

  return new Promise((resolve) => {
    const utter = new SpeechSynthesisUtterance(text);
    currentUtterance = utter;
    if (chosenVoice) utter.voice = chosenVoice;
    utter.rate = Math.max(0.75, Math.min(1.25, rate));
    utter.pitch = Math.max(0.8, Math.min(1.2, pitch));

    utter.onend = () => {
      currentUtterance = null;
      resolve();
    };
    utter.onerror = () => {
      currentUtterance = null;
      resolve();
    };

    window.speechSynthesis.speak(utter);
  });
}
