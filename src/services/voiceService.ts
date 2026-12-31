import {getSpeechBcp47Tag} from '../data/languages';
import {findExternalTTSAdapter} from './ttsAdapters';
import type {VoicePersona} from '../types/kitchen';

interface BrowserSpeechRecognitionEvent {
  results: ArrayLike<{
    0: {transcript: string};
    isFinal: boolean;
  }>;
}

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((ev: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((ev: {error?: string}) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => BrowserSpeechRecognition;

function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getRecognitionCtor() !== null;
}

export interface VoiceListenSession {
  stop: () => void;
}

export function startVoiceListening(options: {
  languageCode: string;
  onTranscript: (text: string, isFinal: boolean) => void;
  onUnsupported?: () => void;
  onError?: (reason: string) => void;
  onEnd?: () => void;
}): VoiceListenSession | null {
  const Ctor = getRecognitionCtor();
  if (!Ctor) {
    options.onUnsupported?.();
    return null;
  }

  try {
    const rec = new Ctor();
    rec.lang = getSpeechBcp47Tag(options.languageCode);
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      const idx = event.results.length - 1;
      const result = event.results[idx];
      if (!result || !result[0]) return;
      options.onTranscript(result[0].transcript.trim(), Boolean(result.isFinal));
    };

    rec.onerror = (ev) => {
      options.onError?.(ev.error || 'Voice recognition stopped.');
    };

    rec.onend = () => {
      options.onEnd?.();
    };

    rec.start();
    return {
      stop: () => {
        try {
          rec.stop();
        } catch {
          // already stopped
        }
      },
    };
  } catch {
    options.onError?.('Could not start microphone.');
    return null;
  }
}

export type CookVoiceCommand =
  | {type: 'next'}
  | {type: 'prev'}
  | {type: 'repeat'}
  | {type: 'timer'}
  | {type: 'help'}
  | {type: 'swap'; ingredient: string}
  | {type: 'unknown'; raw: string};

export function parseCookVoiceCommand(transcript: string): CookVoiceCommand {
  const raw = String(transcript || '').trim();
  const lower = raw.toLowerCase();

  if (!lower) return {type: 'unknown', raw};
  if (/\b(next step|next|forward|continue|go on)\b/.test(lower)) return {type: 'next'};
  if (/\b(previous step|previous|back|go back|last step)\b/.test(lower)) return {type: 'prev'};
  if (/\b(repeat|say again|read again|again)\b/.test(lower)) return {type: 'repeat'};
  if (/\b(start timer|set timer|timer|countdown)\b/.test(lower)) return {type: 'timer'};
  if (/\b(help|rescue|messed up|fix it|problem)\b/.test(lower)) return {type: 'help'};

  const swapMatch = lower.match(/\bswap\s+(.+)/);
  if (swapMatch && swapMatch[1]) {
    return {type: 'swap', ingredient: swapMatch[1].trim()};
  }

  return {type: 'unknown', raw};
}

export interface VoiceCandidate {
  name: string;
  lang: string;
  voiceURI?: string;
}

export interface GroupedVoices<T extends VoiceCandidate = VoiceCandidate> {
  female: T[];
  male: T[];
  neutral: T[];
  all: T[];
}

const FEMALE_HINTS =
  /\b(female|woman|girl|samantha|victoria|karen|moira|tessa|zira|heera|kalpana|veena|pallavi|sangeeta|shruti|swara|aria|jenny|sonia|libby|serena|alice|susan|hazel|linda|catherine|ava|allison|amelie|anna|elsa|joana|laura|luciana|milena|monica|nora|paulina|sara|yuna|kyoko|mei-jia|ting-ting|fiona|veena|neerja|tanya|kanya|lekha|damayanti)\b/i;

const MALE_HINTS =
  /\b(male|man|boy|daniel|alex|david|mark|ravi|george|oliver|ryan|arthur|thomas|fred|guy|william|hemant|prabhat|madhur|valluvar|aaron|andrew|brian|christopher|eric|evan|gordon|henry|james|jorge|juan|lee|luca|maged|martin|nathan|nicolas|otto|rishi|roger|sam|stephen|tomas|xander|yuri|eddy|reed|rocko|sandy|shelley)\b/i;

/**
 * Classifies a system voice into real gender buckets instead of guessing blindly.
 */
export function classifyVoiceGender(voice: VoiceCandidate): VoicePersona {
  const n = voice.name.toLowerCase();
  // Explicit labels take top priority
  if (/\b(male)\b/.test(n) && !/\b(female)\b/.test(n)) return 'male';
  if (/\b(female)\b/.test(n)) return 'female';
  if (MALE_HINTS.test(n) && !FEMALE_HINTS.test(n)) return 'male';
  if (FEMALE_HINTS.test(n)) return 'female';
  return 'neutral';
}

/**
 * Groups detected OS voices into Female, Male, and Neutral/All.
 */
export function groupVoicesByGender<T extends VoiceCandidate>(
  voices: T[],
  languageCode?: string
): GroupedVoices<T> {
  const scoped = (() => {
    if (!languageCode) return voices;
    const bcp47 = getSpeechBcp47Tag(languageCode).toLowerCase();
    const prefix = bcp47.split('-')[0];
    const langMatch = voices.filter((v) => v.lang.toLowerCase().startsWith(prefix));
    return langMatch.length > 0 ? langMatch : voices;
  })();

  const female: T[] = [];
  const male: T[] = [];
  const neutral: T[] = [];

  for (const v of scoped) {
    const g = classifyVoiceGender(v);
    if (g === 'female') female.push(v);
    else if (g === 'male') male.push(v);
    else neutral.push(v);
  }

  return {female, male, neutral, all: scoped};
}

/**
 * Awaits speechSynthesis.onvoiceschanged before reading getVoices() so browsers
 * that load voices asynchronously don't return empty or female-only index 0.
 */
export function waitForSystemVoices(timeoutMs = 1200): Promise<SpeechSynthesisVoice[]> {
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || !window.speechSynthesis) {
      return Promise.resolve([]);
    }
    const existing = window.speechSynthesis.getVoices?.() ?? [];
    if (existing.length > 0) return Promise.resolve(existing);

    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        try {
          resolve(window.speechSynthesis?.getVoices?.() ?? []);
        } catch {
          resolve([]);
        }
      };
      const timer = window.setTimeout(finish, timeoutMs);
      try {
        const prev = window.speechSynthesis.onvoiceschanged;
        window.speechSynthesis.onvoiceschanged = (ev) => {
          if (typeof prev === 'function') {
            try {
              prev.call(window.speechSynthesis, ev);
            } catch {
              // ignore
            }
          }
          finish();
        };
      } catch {
        finish();
      }
    });
  } catch {
    return Promise.resolve([]);
  }
}

export interface ResolvedVoice<T extends VoiceCandidate = VoiceCandidate> {
  voice: T | null;
  pitchMultiplier: number;
  rateMultiplier: number;
  genderMismatch: boolean;
  hasNativeLanguageVoice: boolean;
}

/**
 * Returns true if the device OS has at least one installed voice matching the language's BCP-47 prefix.
 */
export function hasNativeSystemVoice(voices: VoiceCandidate[], languageCode: string): boolean {
  if (voices.length === 0) return false;
  const bcp47 = getSpeechBcp47Tag(languageCode).toLowerCase();
  const prefix = bcp47.split('-')[0];
  return voices.some((v) => v.lang.toLowerCase() === bcp47 || v.lang.toLowerCase().startsWith(prefix));
}

/**
 * Matches language BCP-47 tag + Male/Female/Neutral persona WITHOUT silently
 * falling back to a female voice when Male is explicitly requested OR hijacking
 * non-English scripts with an English voice.
 * Applies realistic pitch (0.78 Male / 1.0 Neutral / 1.14 Female) and pacing (0.95x).
 */
export function resolveBestSystemVoice<T extends VoiceCandidate>(
  voices: T[],
  languageCode: string,
  persona: VoicePersona,
  preferredVoiceURI?: string
): ResolvedVoice<T> {
  const personaPitch = persona === 'male' ? 0.78 : persona === 'female' ? 1.14 : 1.0;
  const naturalRate = 0.95;

  if (preferredVoiceURI) {
    const manual = voices.find((v) => v.voiceURI === preferredVoiceURI || v.name === preferredVoiceURI);
    if (manual) {
      const detected = classifyVoiceGender(manual);
      const needsPitchTune = persona !== 'neutral' && detected !== persona;
      return {
        voice: manual,
        pitchMultiplier: needsPitchTune ? personaPitch : 1.0,
        rateMultiplier: naturalRate,
        genderMismatch: needsPitchTune,
        hasNativeLanguageVoice: true,
      };
    }
  }

  if (voices.length === 0) {
    return {
      voice: null,
      pitchMultiplier: personaPitch,
      rateMultiplier: naturalRate,
      genderMismatch: true,
      hasNativeLanguageVoice: false,
    };
  }

  const bcp47 = getSpeechBcp47Tag(languageCode).toLowerCase();
  const prefix = bcp47.split('-')[0];
  const exactPool = voices.filter((v) => v.lang.toLowerCase() === bcp47);
  const regionalPool = voices.filter(
    (v) => v.lang.toLowerCase() !== bcp47 && v.lang.toLowerCase().startsWith(prefix)
  );
  // Prefer exact locale first, while keeping same-language regional variants so Male/Female isn't missed
  const langPool = [...exactPool, ...regionalPool];
  const hasNativeLanguageVoice = langPool.length > 0;
  const isEnglish = prefix === 'en';
  const pool = hasNativeLanguageVoice ? langPool : isEnglish ? voices : [];

  if (!hasNativeLanguageVoice && !isEnglish) {
    // Do NOT force an English voice onto Sinhala/Tamil/Hindi/Arabic/etc. — let cloud TTS handle it
    return {
      voice: null,
      pitchMultiplier: personaPitch,
      rateMultiplier: naturalRate,
      genderMismatch: true,
      hasNativeLanguageVoice: false,
    };
  }

  const grouped = groupVoicesByGender(pool);

  if (persona === 'male') {
    if (grouped.male.length > 0) {
      return {
        voice: grouped.male[0],
        pitchMultiplier: 1.0,
        rateMultiplier: naturalRate,
        genderMismatch: false,
        hasNativeLanguageVoice,
      };
    }
    if (grouped.neutral.length > 0) {
      return {
        voice: grouped.neutral[0],
        pitchMultiplier: 0.78,
        rateMultiplier: naturalRate,
        genderMismatch: false,
        hasNativeLanguageVoice,
      };
    }
    return {
      voice: null,
      pitchMultiplier: 0.78,
      rateMultiplier: naturalRate,
      genderMismatch: true,
      hasNativeLanguageVoice,
    };
  }

  if (persona === 'female') {
    if (grouped.female.length > 0) {
      return {
        voice: grouped.female[0],
        pitchMultiplier: 1.0,
        rateMultiplier: naturalRate,
        genderMismatch: false,
        hasNativeLanguageVoice,
      };
    }
    if (grouped.neutral.length > 0) {
      return {
        voice: grouped.neutral[0],
        pitchMultiplier: 1.14,
        rateMultiplier: naturalRate,
        genderMismatch: false,
        hasNativeLanguageVoice,
      };
    }
    return {
      voice: pool[0] ?? null,
      pitchMultiplier: 1.14,
      rateMultiplier: naturalRate,
      genderMismatch: true,
      hasNativeLanguageVoice,
    };
  }

  // Neutral preference
  const pick = grouped.neutral[0] ?? pool[0] ?? null;
  return {
    voice: pick,
    pitchMultiplier: 1.0,
    rateMultiplier: naturalRate,
    genderMismatch: false,
    hasNativeLanguageVoice,
  };
}

/**
 * Splits long recipe or course narration into natural sentence/clause chunks
 * so speech breathes naturally across English, Tamil, Sinhala, and 150+ languages.
 */
export function splitIntoSpeechChunks(text: string, maxChars = 155): string[] {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const rawSentences = clean
    .split(/(?<=[.!?।॥;:])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  for (const sentence of rawSentences) {
    if (sentence.length <= maxChars) {
      chunks.push(sentence);
      continue;
    }
    const subParts = sentence.split(/,\s+/).map((p) => p.trim()).filter(Boolean);
    let current = '';
    for (const part of subParts) {
      const candidate = current ? `${current}, ${part}` : part;
      if (candidate.length <= maxChars) {
        current = candidate;
      } else {
        if (current) chunks.push(current);
        current = part;
      }
    }
    if (current) chunks.push(current);
  }
  return chunks.length > 0 ? chunks : [clean];
}

let activeWordTimer: number | null = null;
let activePauseTimer: number | null = null;
let activeExternalAudio: HTMLAudioElement | null = null;
let activePlaybackToken = 0;

function clearTimers(): void {
  if (typeof window === 'undefined') return;
  if (activeWordTimer !== null) {
    window.clearInterval(activeWordTimer);
    activeWordTimer = null;
  }
  if (activePauseTimer !== null) {
    window.clearTimeout(activePauseTimer);
    activePauseTimer = null;
  }
}

export function stopBrowserTTS(): void {
  activePlaybackToken++;
  clearTimers();
  if (activeExternalAudio) {
    try {
      activeExternalAudio.pause();
    } catch {
      // ignore
    }
    activeExternalAudio = null;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis?.cancel();
    } catch {
      // ignore
    }
  }
}

export interface SpeakOptions {
  text: string;
  languageCode: string;
  persona?: VoicePersona;
  rate?: number;
  pitch?: number;
  preferredVoiceURI?: string;
  onWordIndex?: (wordIdx: number) => void;
  onGenderFallback?: (message: string) => void;
  onNoNativeVoice?: (bcp47: string) => void;
  onEnd?: () => void;
}

export function charIndexToWordIndex(text: string, charIndex: number): number {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return -1;
  let cursor = 0;
  for (let i = 0; i < words.length; i++) {
    const idx = text.indexOf(words[i], cursor);
    if (idx === -1) break;
    const end = idx + words[i].length;
    if (charIndex < end) return i;
    cursor = end;
  }
  return words.length - 1;
}

/**
 * Enhanced multilingual TTS player:
 * - Waits for speechSynthesis.onvoiceschanged before selecting OS voices
 * - Uses optional Kokoro-82M neural voices when downloaded locally
 * - Splits text into natural sentence chunks with breathing pauses (~220ms)
 * - Highlights the exact spoken word via native onboundary or calibrated fallback ticker
 */
export function speakWithWordHighlight(options: SpeakOptions): boolean {
  const cleanText = String(options.text || '').trim();
  if (!cleanText) return false;

  const persona = options.persona ?? 'neutral';
  const baseRate = Math.min(1.5, Math.max(0.6, options.rate ?? 1));
  const userPitch = Math.min(1.3, Math.max(0.7, options.pitch ?? 1));
  const words = cleanText.split(/\s+/).filter(Boolean);

  stopBrowserTTS();
  const token = activePlaybackToken;

  // Check if Kokoro-82M / Piper neural adapter is installed and supports this language
  const extAdapter = findExternalTTSAdapter(options.languageCode);
  if (extAdapter) {
    void extAdapter
      .synthesize({
        text: cleanText,
        languageCode: options.languageCode,
        persona,
        rate: baseRate * 0.95,
        pitch: userPitch,
      })
      .then((blob) => {
        if (token !== activePlaybackToken) return;
        if (!blob) {
          playChunkedSystemTTS(token, cleanText, words, options, persona, baseRate, userPitch);
          return;
        }
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        activeExternalAudio = audio;
        audio.onended = () => {
          if (token !== activePlaybackToken) return;
          clearTimers();
          URL.revokeObjectURL(url);
          options.onWordIndex?.(-1);
          options.onEnd?.();
        };
        if (options.onWordIndex && words.length > 0) {
          let w = 0;
          const stepMs = Math.max(180, Math.round(330 / baseRate));
          options.onWordIndex(0);
          activeWordTimer = window.setInterval(() => {
            if (token !== activePlaybackToken) {
              clearTimers();
              return;
            }
            w++;
            if (w < words.length) options.onWordIndex?.(w);
            else clearTimers();
          }, stepMs);
        }
        void audio.play().catch(() => {
          if (token !== activePlaybackToken) return;
          clearTimers();
          options.onEnd?.();
        });
      });
    return true;
  }

  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
  playChunkedSystemTTS(token, cleanText, words, options, persona, baseRate, userPitch);
  return true;
}

function playChunkedSystemTTS(
  token: number,
  cleanText: string,
  allWords: string[],
  options: SpeakOptions,
  persona: VoicePersona,
  baseRate: number,
  userPitch: number
): void {
  void waitForSystemVoices(1000).then((voices) => {
    if (token !== activePlaybackToken) return;

    const {voice, pitchMultiplier, rateMultiplier, genderMismatch, hasNativeLanguageVoice} =
      resolveBestSystemVoice(
        voices,
        options.languageCode,
        persona,
        options.preferredVoiceURI
      );

    const bcp47 = getSpeechBcp47Tag(options.languageCode);

    // If browser lacks a native voice for a non-English script and caller provides cloud TTS,
    // delegate playback cleanly so all 150+ languages sound natural.
    if (!hasNativeLanguageVoice && options.onNoNativeVoice && !bcp47.toLowerCase().startsWith('en')) {
      options.onNoNativeVoice(bcp47);
      return;
    }

    if (genderMismatch && persona === 'male' && !voice) {
      options.onGenderFallback?.(
        `No native Male voice found for this language — applied realistic lower pitch (${pitchMultiplier}) & pacing.`
      );
    }

    const chunks = splitIntoSpeechChunks(cleanText, 155);
    const finalRate = Math.min(1.5, Math.max(0.6, baseRate * rateMultiplier));
    const finalPitch = Math.min(1.4, Math.max(0.65, userPitch * pitchMultiplier));

    let wordOffset = 0;

    const speakChunk = (chunkIdx: number) => {
      if (token !== activePlaybackToken) return;
      if (chunkIdx >= chunks.length) {
        clearTimers();
        options.onWordIndex?.(-1);
        options.onEnd?.();
        return;
      }

      const chunk = chunks[chunkIdx];
      const chunkWords = chunk.split(/\s+/).filter(Boolean);
      const utter = new SpeechSynthesisUtterance(chunk);
      utter.lang = bcp47;
      utter.rate = finalRate;
      utter.pitch = finalPitch;
      if (voice) utter.voice = voice;

      let receivedBoundary = false;
      const chunkStartOffset = wordOffset;

      if (options.onWordIndex && allWords.length > 0) {
        options.onWordIndex(Math.min(allWords.length - 1, chunkStartOffset));
        utter.onboundary = (ev) => {
          if (token !== activePlaybackToken) return;
          if (ev.name === 'word' || ev.name === undefined) {
            receivedBoundary = true;
            if (activeWordTimer !== null) {
              window.clearInterval(activeWordTimer);
              activeWordTimer = null;
            }
            const localIdx = charIndexToWordIndex(chunk, ev.charIndex);
            options.onWordIndex?.(Math.min(allWords.length - 1, chunkStartOffset + Math.max(0, localIdx)));
          }
        };

        let localApprox = 0;
        const msPerWord = Math.max(210, Math.round(360 / finalRate));
        activeWordTimer = window.setInterval(() => {
          if (token !== activePlaybackToken || receivedBoundary) {
            if (activeWordTimer !== null) {
              window.clearInterval(activeWordTimer);
              activeWordTimer = null;
            }
            return;
          }
          localApprox++;
          if (localApprox < chunkWords.length) {
            options.onWordIndex?.(Math.min(allWords.length - 1, chunkStartOffset + localApprox));
          }
        }, msPerWord);
      }

      const next = () => {
        if (token !== activePlaybackToken) return;
        if (activeWordTimer !== null) {
          window.clearInterval(activeWordTimer);
          activeWordTimer = null;
        }
        wordOffset += chunkWords.length;
        // Brief natural breathing pause (220ms) between sentences
        activePauseTimer = window.setTimeout(() => speakChunk(chunkIdx + 1), 220);
      };

      utter.onend = next;
      utter.onerror = next;

      try {
        window.speechSynthesis.speak(utter);
      } catch {
        next();
      }
    };

    speakChunk(0);
  });
}

export function speakWithBrowserTTS(
  text: string,
  languageCode: string,
  rate = 1,
  onEnd?: () => void,
  persona: VoicePersona = 'neutral',
  pitch = 1
): boolean {
  return speakWithWordHighlight({text, languageCode, rate, persona, pitch, onEnd});
}
