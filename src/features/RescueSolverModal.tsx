import {useRef, useState} from 'react';
import {motion} from 'framer-motion';
import {Camera, LifeBuoy, Mic, MicOff, Sparkles, X} from 'lucide-react';
import {RESCUE_TIPS} from '../data/substitutions';
import {getLanguageEntry} from '../data/languages';
import {solveRescueProblem} from '../services/aiAdapter';
import {startVoiceListening, type VoiceListenSession} from '../services/voiceService';
import {triggerHaptic} from '../platform/capacitorBridge';
import type {AIEffort, AIEngineTag, RescueProblemId} from '../types/kitchen';

interface RescueSolverModalProps {
  languageCode: string;
  aiEffort?: AIEffort;
  reduceAnimations: boolean;
  onClose: () => void;
}

export function RescueSolverModal({
  languageCode,
  aiEffort,
  reduceAnimations,
  onClose,
}: RescueSolverModalProps) {
  const [selectedId, setSelectedId] = useState<RescueProblemId>('salty');
  const [customText, setCustomText] = useState('');
  const [photoBase64, setPhotoBase64] = useState<string | undefined>(undefined);
  const [listening, setListening] = useState(false);
  const [solving, setSolving] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState('');
  const [aiFix, setAiFix] = useState<{
    title: string;
    scienceNote: string;
    steps: string[];
    engineUsed: AIEngineTag;
  } | null>(null);

  const voiceRef = useRef<VoiceListenSession | null>(null);
  const lang = getLanguageEntry(languageCode);
  const builtIn = RESCUE_TIPS.find((r) => r.id === selectedId) ?? RESCUE_TIPS[0];

  const handlePhotoPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setPhotoBase64(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const handleToggleMic = () => {
    if (listening) {
      voiceRef.current?.stop();
      setListening(false);
      return;
    }
    setVoiceNotice('');
    const session = startVoiceListening({
      languageCode,
      onTranscript: (t) => setCustomText(t),
      onUnsupported: () => setVoiceNotice('Voice input unavailable in this browser — type below.'),
      onEnd: () => setListening(false),
    });
    if (session) {
      voiceRef.current = session;
      setListening(true);
    }
  };

  const handleSolveCustom = async () => {
    if (solving) return;
    const problem = customText.trim() || builtIn.title;
    setSolving(true);
    triggerHaptic('medium');
    try {
      const result = await solveRescueProblem({
        problemText: problem,
        languageCode,
        languageName: lang.englishName,
        imageBase64: photoBase64,
        mimeType: 'image/jpeg',
        aiEffort,
      });
      setAiFix(result);
    } finally {
      setSolving(false);
    }
  };

  const display = aiFix ?? {
    title: `${builtIn.title} — ${builtIn.seconds}s Fix`,
    scienceNote: builtIn.scienceNote || builtIn.summary,
    steps: builtIn.steps,
    engineUsed: 'Instant Offline' as AIEngineTag,
  };

  return (
    <motion.div
      className="fixed inset-0 z-[65] flex items-end justify-center bg-black/55 sm:items-center sm:p-4"
      initial={{opacity: 0}}
      animate={{opacity: 1}}
      exit={{opacity: 0}}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Cooking Problem Rescue Solver"
    >
      <motion.div
        className="flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-3xl bg-[#FFF8EE] shadow-2xl sm:max-w-2xl sm:rounded-3xl border border-[#EFE6D5]"
        initial={reduceAnimations ? {opacity: 0} : {y: 36, opacity: 0.96}}
        animate={{y: 0, opacity: 1}}
        exit={reduceAnimations ? {opacity: 0} : {y: 36, opacity: 0}}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between border-b border-[#EFE6D5] bg-white px-5 py-4">
          <div className="flex items-center gap-2.5">
            <LifeBuoy className="h-5 w-5 text-[#F58220]" aria-hidden="true" />
            <div>
              <h2 className="text-base font-bold text-[#1F2937]">Cooking Problem Rescue</h2>
              <p className="text-xs text-[#5C6573]">Tap a quick fix or describe what went wrong</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Rescue Solver"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[#FFF8EE] text-[#1F2937]"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* 10 Quick-Tap Chips */}
          <div className="flex flex-wrap gap-2">
            {RESCUE_TIPS.map((tip) => {
              const active = !aiFix && selectedId === tip.id;
              return (
                <button
                  key={tip.id}
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setSelectedId(tip.id);
                    setAiFix(null);
                  }}
                  className={`rounded-xl px-3.5 py-2 text-xs font-bold transition min-h-[40px] border ${
                    active
                      ? 'border-[#F58220] bg-[#F58220] text-white'
                      : 'border-[#EFE6D5] bg-white text-[#1F2937] hover:border-[#F58220]'
                  }`}
                >
                  {tip.title}
                </button>
              );
            })}
          </div>

          {/* Free-text / Voice + Optional Snapshot */}
          <div className="rounded-2xl bg-white p-4 border border-[#EFE6D5] space-y-3">
            <div className="flex gap-2">
              <input
                type="text"
                value={customText}
                onChange={(e) => setCustomText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSolveCustom();
                }}
                placeholder="Describe what went wrong..."
                aria-label="Describe what went wrong"
                className="flex-1 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-3.5 py-2.5 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none min-h-[44px]"
              />
              <button
                type="button"
                onClick={handleToggleMic}
                aria-label="Speak cooking problem"
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition ${
                  listening
                    ? 'bg-[#F58220] text-white ring-4 ring-[#F58220]/30'
                    : 'bg-[#FFF8EE] text-[#1B7A43] border border-[#EFE6D5]'
                }`}
              >
                {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              </button>
              <label className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] text-[#1B7A43]" title="Optional photo snapshot">
                <Camera className="h-4 w-4" aria-hidden="true" />
                <input type="file" accept="image/*" capture="environment" onChange={handlePhotoPick} className="sr-only" />
              </label>
            </div>
            {voiceNotice && <p className="text-xs text-[#B45309]">{voiceNotice}</p>}
            {photoBase64 && (
              <p className="text-[11px] font-medium text-[#1B7A43]">Photo attached for visual rescue tips.</p>
            )}
            <button
              type="button"
              disabled={solving}
              onClick={() => void handleSolveCustom()}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#1B7A43] px-4 py-3 text-sm font-bold text-white min-h-[44px] disabled:opacity-60"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              <span>{solving ? 'Checking 60-second fix...' : 'Get AI 60-Second Fix'}</span>
            </button>
          </div>

          {/* Science-Backed 60-Second Fix Card */}
          <section className="rounded-2xl bg-white p-5 border border-[#EFE6D5]">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-bold text-[#1F2937]">{display.title}</h3>
              <span className="rounded-md bg-[#1B7A43]/10 px-2 py-0.5 text-[10px] font-semibold text-[#1B7A43]">
                {display.engineUsed}
              </span>
            </div>
            <p className="mt-1 text-xs font-medium text-[#5C6573]">{display.scienceNote}</p>
            <ol className="mt-3 space-y-2.5 text-sm text-[#1F2937]">
              {display.steps.map((s, idx) => (
                <li key={idx} className="flex gap-2.5">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#F58220] text-xs font-bold text-white tabular-nums">
                    {idx + 1}
                  </span>
                  <span className="leading-relaxed">{s}</span>
                </li>
              ))}
            </ol>
          </section>
        </div>
      </motion.div>
    </motion.div>
  );
}
