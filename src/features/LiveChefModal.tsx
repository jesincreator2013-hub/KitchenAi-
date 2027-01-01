import {useEffect, useRef, useState} from 'react';
import {motion} from 'framer-motion';
import {
  Camera,
  Mic,
  MicOff,
  Send,
  ShieldAlert,
  Sparkles,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import {KitchenBot2D} from '../components/KitchenBot2D';
import {SpokenText} from '../components/SpokenText';
import {getLanguageEntry} from '../data/languages';
import {analyzeKitchenCamera, requestStepTTS} from '../services/aiAdapter';
import {
  speakWithWordHighlight,
  startVoiceListening,
  stopBrowserTTS,
  type VoiceListenSession,
} from '../services/voiceService';
import {triggerHaptic} from '../platform/capacitorBridge';
import type {AIEffort, AIEngineTag, VoiceSettings} from '../types/kitchen';

interface LiveChefModalProps {
  languageCode: string;
  recipeTitle?: string;
  voiceSettings?: VoiceSettings;
  aiEffort?: AIEffort;
  reduceAnimations: boolean;
  onClose: () => void;
}

interface TurnEntry {
  id: string;
  question: string;
  reply: string;
  engineUsed: AIEngineTag;
}

const QUICK_PROMPTS = [
  'Does this look cooked?',
  "What's next?",
  'What can I make with these?',
];

export function LiveChefModal({
  languageCode,
  recipeTitle,
  voiceSettings,
  aiEffort,
  reduceAnimations,
  onClose,
}: LiveChefModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const voiceRef = useRef<VoiceListenSession | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const [cameraState, setCameraState] = useState<'initializing' | 'live' | 'fallback'>('initializing');
  const [uploadedPreview, setUploadedPreview] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [voiceToast, setVoiceToast] = useState('');
  const [turns, setTurns] = useState<TurnEntry[]>([]);
  const [speakingTurnId, setSpeakingTurnId] = useState<string | null>(null);
  const [activeWordIdx, setActiveWordIdx] = useState(-1);

  const lang = getLanguageEntry(languageCode);

  useEffect(() => {
    let active = true;

    async function startCamera() {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (active) setCameraState('fallback');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {facingMode: {ideal: 'environment'}, width: {ideal: 960}, height: {ideal: 720}},
          audio: false,
        });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraState('live');
      } catch {
        if (active) setCameraState('fallback');
      }
    }

    void startCamera();

    return () => {
      active = false;
      voiceRef.current?.stop();
      stopBrowserTTS();
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, []);

  const captureCompressedJpeg = (): string | undefined => {
    if (uploadedPreview) return uploadedPreview;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || cameraState !== 'live' || video.videoWidth === 0) return undefined;

    const maxW = 640;
    const scale = Math.min(1, maxW / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.72);
  };

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setUploadedPreview(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const speakViaCloudTTS = async (text: string, bcp47: string) => {
    try {
      const src = await requestStepTTS(text, bcp47);
      if (audioRef.current) audioRef.current.pause();
      const audio = new Audio(src);
      audioRef.current = audio;
      audio.onended = () => {
        setSpeakingTurnId(null);
        setActiveWordIdx(-1);
      };
      await audio.play();
    } catch {
      setSpeakingTurnId(null);
      setActiveWordIdx(-1);
    }
  };

  const speakReply = async (text: string, turnId: string) => {
    setSpeakingTurnId(turnId);
    const ok = speakWithWordHighlight({
      text,
      languageCode,
      persona: voiceSettings?.persona ?? 'neutral',
      rate: voiceSettings?.rate ?? 1,
      pitch: voiceSettings?.pitch ?? 1,
      preferredVoiceURI: voiceSettings?.preferredVoiceURI,
      onWordIndex: (w) => setActiveWordIdx(w),
      onNoNativeVoice: (bcp47) => {
        void speakViaCloudTTS(text, bcp47);
      },
      onEnd: () => {
        setSpeakingTurnId(null);
        setActiveWordIdx(-1);
      },
    });
    if (ok) return;

    await speakViaCloudTTS(text, languageCode);
  };

  const handleAsk = async (promptOverride?: string) => {
    const q = (promptOverride ?? question).trim();
    if (!q || busy) return;
    setBusy(true);
    setQuestion('');
    triggerHaptic('medium');

    try {
      const snapshot = captureCompressedJpeg();
      const res = await analyzeKitchenCamera({
        imageBase64: snapshot,
        mimeType: 'image/jpeg',
        question: q,
        languageCode,
        languageName: lang.englishName,
        recipeTitle,
        aiEffort,
      });

      const entry: TurnEntry = {
        id: `live-${Date.now()}`,
        question: q,
        reply: res.reply,
        engineUsed: res.engineUsed,
      };
      setTurns((prev) => [entry, ...prev].slice(0, 6));
      void speakReply(res.reply, entry.id);
    } finally {
      setBusy(false);
    }
  };

  const toggleMic = () => {
    if (listening) {
      voiceRef.current?.stop();
      setListening(false);
      return;
    }

    setVoiceToast('');
    const session = startVoiceListening({
      languageCode,
      onTranscript: (text, isFinal) => {
        setQuestion(text);
        if (isFinal && text) {
          setListening(false);
          void handleAsk(text);
        }
      },
      onUnsupported: () => {
        setVoiceToast('Voice input is unavailable in this browser — type your question below.');
      },
      onError: () => {
        setListening(false);
      },
      onEnd: () => setListening(false),
    });

    if (session) {
      voiceRef.current = session;
      setListening(true);
      triggerHaptic('light');
    }
  };

  return (
    <motion.div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/65 sm:items-center sm:p-4"
      initial={{opacity: 0}}
      animate={{opacity: 1}}
      exit={{opacity: 0}}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Live Chef Camera Coach"
    >
      <motion.div
        className="flex max-h-[94vh] w-full flex-col overflow-hidden rounded-t-3xl bg-[#FFF8EE] shadow-2xl sm:max-w-xl sm:rounded-3xl border border-[#EFE6D5]"
        initial={reduceAnimations ? {opacity: 0} : {y: 36, opacity: 0.96}}
        animate={{y: 0, opacity: 1}}
        exit={reduceAnimations ? {opacity: 0} : {y: 36, opacity: 0}}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between border-b border-[#EFE6D5] bg-white px-5 py-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <KitchenBot2D
              state={
                busy
                  ? 'thinking'
                  : listening
                    ? 'listening'
                    : speakingTurnId
                      ? 'speaking'
                      : 'idle'
              }
              isTyping={question.trim().length > 0}
              size={48}
              reduceAnimations={reduceAnimations}
              className="shrink-0"
            />
            <div className="min-w-0">
              <h2 className="text-base font-bold text-[#1F2937] flex items-center gap-1.5">
                <span>Live Chef Conversation</span>
                <Camera className="h-4 w-4 text-[#1B7A43] shrink-0" aria-hidden="true" />
              </h2>
              <p className="truncate text-[11px] text-[#5C6573]">
                {busy
                  ? 'Thinking through your dish...'
                  : listening
                    ? 'Listening to your voice...'
                    : speakingTurnId
                      ? 'Chef is speaking aloud...'
                      : recipeTitle
                        ? `Watching: ${recipeTitle}`
                        : 'Point camera or ask any cooking question'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Live Chef"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[#FFF8EE] text-[#1F2937]"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {/* Camera preview / Upload photo fallback */}
          <div className="relative overflow-hidden rounded-2xl bg-[#1F2937] aspect-[4/3] flex items-center justify-center">
            {cameraState === 'live' && !uploadedPreview ? (
              <video ref={videoRef} playsInline muted className="h-full w-full object-cover" />
            ) : uploadedPreview ? (
              <img
                src={uploadedPreview}
                alt="Uploaded kitchen snapshot"
                width={640}
                height={480}
                loading="lazy"
                decoding="async"
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 p-6 text-center text-white">
                <KitchenBot2D
                  state={busy ? 'thinking' : listening ? 'listening' : speakingTurnId ? 'speaking' : 'idle'}
                  size={84}
                  reduceAnimations={reduceAnimations}
                />
                <p className="text-sm font-bold">Camera unavailable — talk or upload a kitchen photo</p>
                <p className="text-xs text-white/75 max-w-xs">
                  Ask aloud or upload any pan/ingredient photo for visual cooking tips.
                </p>
              </div>
            )}
            <label className="absolute bottom-3 end-3 inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-white/95 px-3 py-2 text-xs font-bold text-[#1F2937] shadow-md min-h-[38px]">
              <Upload className="h-3.5 w-3.5 text-[#1B7A43]" aria-hidden="true" />
              <span>{uploadedPreview ? 'Change Photo' : 'Upload Photo'}</span>
              <input type="file" accept="image/*" capture="environment" onChange={handlePhotoUpload} className="sr-only" />
            </label>
          </div>
          <canvas ref={canvasRef} className="hidden" />

          {/* Safety Disclaimer (mandatory) */}
          <div className="flex items-start gap-2.5 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-3 text-xs text-[#78350F]">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
            <p>
              Camera analysis gives visual tips only—always verify meat/poultry internal temperature and hot oil safety.
            </p>
          </div>

          {/* Quick-tap Chef prompts */}
          <div className="flex flex-wrap gap-2">
            {QUICK_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={busy}
                onClick={() => handleAsk(prompt)}
                className="rounded-xl border border-[#EFE6D5] bg-white px-3 py-2 text-xs font-semibold text-[#1F2937] hover:border-[#1B7A43] disabled:opacity-50 min-h-[38px]"
              >
                {prompt}
              </button>
            ))}
          </div>

          {/* Live progress indicator */}
          {busy && (
            <div className="flex items-center gap-2 rounded-2xl border border-[#1B7A43]/25 bg-white px-4 py-3 text-xs font-semibold text-[#1B7A43]">
              <Sparkles className="h-4 w-4 animate-pulse text-[#F58220]" aria-hidden="true" />
              <span>Chef is checking your dish &amp; writing a reply...</span>
            </div>
          )}

          {/* Conversation replies */}
          {turns.length > 0 && (
            <div className="space-y-3">
              {turns.map((turn) => (
                <div key={turn.id} className="rounded-2xl bg-white p-4 border border-[#EFE6D5] space-y-2">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[#5C6573]">
                    <span className="truncate">You: {turn.question}</span>
                    <span className="shrink-0 rounded-md bg-[#1B7A43]/10 px-1.5 py-0.5 text-[10px] text-[#1B7A43]">
                      {turn.engineUsed}
                    </span>
                  </div>
                  <p className="text-sm leading-relaxed text-[#1F2937]">
                    <SpokenText
                      text={turn.reply}
                      activeWordIndex={speakingTurnId === turn.id ? activeWordIdx : -1}
                    />
                  </p>
                  <button
                    type="button"
                    onClick={() => void speakReply(turn.reply, turn.id)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#1B7A43]"
                  >
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Read Aloud</span>
                  </button>
                </div>
              ))}
            </div>
          )}

          {voiceToast && <p className="text-xs font-medium text-[#B45309]">{voiceToast}</p>}
        </div>

        {/* Bottom Talk / Ask Bar */}
        <div className="flex items-center gap-2 border-t border-[#EFE6D5] bg-white p-3 pb-safe">
          <button
            type="button"
            onClick={toggleMic}
            aria-label={listening ? 'Stop voice question' : 'Speak to Live Chef'}
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition ${
              listening
                ? 'bg-[#F58220] text-white ring-4 ring-[#F58220]/30'
                : 'bg-[#FFF8EE] text-[#1B7A43] border border-[#EFE6D5]'
            }`}
          >
            {listening ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
          </button>
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleAsk();
            }}
            placeholder='Ask in any mix of languages, e.g. "Does this look cooked?"'
            aria-label="Ask Live Chef a question"
            className="flex-1 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-3.5 py-2.5 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none min-h-[44px]"
          />
          <button
            type="button"
            disabled={busy || !question.trim()}
            onClick={() => void handleAsk()}
            aria-label="Send snapshot and question"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#1B7A43] text-white disabled:opacity-40"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
