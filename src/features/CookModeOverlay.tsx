import {useEffect, useRef, useState} from 'react';
import {AnimatePresence, motion} from 'framer-motion';
import {
  AlertTriangle,
  Camera,
  ChevronLeft,
  ChevronRight,
  LifeBuoy,
  Mic,
  MicOff,
  Timer,
  Volume2,
  X,
} from 'lucide-react';
import {CircularTimer} from '../components/CircularTimer';
import {SimmeringPotScene} from '../components/CookingAnimations';
import {SpokenText} from '../components/SpokenText';
import {RESCUE_TIPS} from '../data/substitutions';
import {
  releaseWakeLock,
  requestWakeLock,
  sendLocalTimerNotification,
  triggerHaptic,
} from '../platform/capacitorBridge';
import {getLanguageEntry} from '../data/languages';
import {requestStepTTS} from '../services/aiAdapter';
import {translateAndSpeak} from '../services/translationService';
import {
  parseCookVoiceCommand,
  startVoiceListening,
  type VoiceListenSession,
} from '../services/voiceService';
import { speakText, stopAllSpeech, getCurrentTTSEngine } from '../services/ttsEngine';
import type {CookTimer, Recipe, UILabels, VoiceSettings} from '../types/kitchen';

interface CookModeOverlayProps {
  recipe: Recipe;
  servings: number;
  labels: UILabels;
  languageCode: string;
  voiceSettings?: VoiceSettings;
  reduceAnimations: boolean;
  onOpenLiveChef?: (recipe: Recipe) => void;
  onOpenRescue?: () => void;
  onFinishAndVerify: (recipe: Recipe) => void;
  onClose: () => void;
}

export function CookModeOverlay({
  recipe,
  servings,
  labels,
  languageCode,
  voiceSettings,
  reduceAnimations,
  onOpenLiveChef,
  onOpenRescue,
  onFinishAndVerify,
  onClose,
}: CookModeOverlayProps) {
  const [stepIdx, setStepIdx] = useState(0);
  const [direction, setDirection] = useState(1);
  const [timers, setTimers] = useState<CookTimer[]>([]);
  const [showRescue, setShowRescue] = useState(false);
  const [activeRescueId, setActiveRescueId] = useState<string>('salty');
  const [ttsStatus, setTtsStatus] = useState<string>('');
  const [activeWordIdx, setActiveWordIdx] = useState(-1);
  const [wakeActive, setWakeActive] = useState(false);
  const [listeningCmd, setListeningCmd] = useState(false);
  const [voiceToast, setVoiceToast] = useState('');
  const [translatingStep, setTranslatingStep] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const voiceRef = useRef<VoiceListenSession | null>(null);
  const langEntry = getLanguageEntry(languageCode);

  const safeSteps =
    Array.isArray(recipe?.steps) && recipe.steps.length > 0
      ? recipe.steps
      : [{index: 1, instruction: `Prepare ${recipe?.title || 'your dish'} gently and serve warm.`}];
  const currentStep = safeSteps[stepIdx] ?? safeSteps[0];
  const isFirst = stepIdx === 0;
  const isLast = stepIdx >= safeSteps.length - 1;

  // Screen Wake Lock during Cook Mode
  useEffect(() => {
    let mounted = true;
    requestWakeLock().then((ok) => {
      if (mounted) setWakeActive(ok);
    });
    return () => {
      mounted = false;
      releaseWakeLock();
      voiceRef.current?.stop();
      stopAllSpeech();
    };
  }, []);

  // Parallel Multi-Pot Countdown Interval
  useEffect(() => {
    const running = timers.some((t) => t.running && t.remainingSeconds > 0);
    if (!running) return;
    const id = window.setInterval(() => {
      setTimers((prev) =>
        prev.map((t) => {
          if (!t.running || t.remainingSeconds <= 0) return t;
          const next = t.remainingSeconds - 1;
          if (next === 0) {
            sendLocalTimerNotification(t.label);
            return {...t, remainingSeconds: 0, running: false};
          }
          return {...t, remainingSeconds: next};
        })
      );
    }, 1000);
    return () => window.clearInterval(id);
  }, [timers]);

  const startOrFocusStepTimer = () => {
    if (!currentStep.durationSeconds) return;
    const existingId = `step-${currentStep.index}`;
    setTimers((prev) => {
      const found = prev.find((t) => t.id === existingId);
      if (found) {
        return prev.map((t) =>
          t.id === existingId
            ? {
                ...t,
                remainingSeconds: t.remainingSeconds === 0 ? t.totalSeconds : t.remainingSeconds,
                running: !t.running,
              }
            : t
        );
      }
      return [
        ...prev,
        {
          id: existingId,
          label: currentStep.timerLabel || `Step ${currentStep.index}`,
          totalSeconds: currentStep.durationSeconds!,
          remainingSeconds: currentStep.durationSeconds!,
          running: true,
          stepIndex: stepIdx,
        },
      ];
    });
    triggerHaptic('medium');
  };

  const toggleTimer = (id: string) => {
    setTimers((prev) =>
      prev.map((t) =>
        t.id === id
          ? {
              ...t,
              remainingSeconds: t.remainingSeconds === 0 ? t.totalSeconds : t.remainingSeconds,
              running: !t.running,
            }
          : t
      )
    );
  };

  const resetTimer = (id: string) => {
    setTimers((prev) =>
      prev.map((t) => (t.id === id ? {...t, remainingSeconds: t.totalSeconds, running: false} : t))
    );
  };

  const handleReadStep = async () => {
    setTtsStatus('Speaking...');
    try {
      await speakText(currentStep.instruction, {
        engineMode: voiceSettings?.engineMode ?? 'auto',
        geminiQuality: voiceSettings?.geminiQuality ?? 'fast',
        voicePersona: voiceSettings?.persona ?? 'neutral',
        rate: voiceSettings?.rate ?? 1,
        pitch: voiceSettings?.pitch ?? 1,
        languageCode,
        onEngineChange: (eng) => setTtsStatus(eng),
      });
      setTtsStatus('');
    } catch {
      setTtsStatus('Voice unavailable');
    }
  };

  const handleTranslateSpeak = async () => {
    setTranslatingStep(true);
    try {
      const res = await translateAndSpeak({
        text: currentStep.instruction,
        targetLangCode: languageCode,
        targetLangName: langEntry.englishName,
        voiceSettings,
        onWordIndex: (w) => setActiveWordIdx(w),
        onNoNativeVoice: (textToSpeak) => {
          void speakText(textToSpeak, {
            engineMode: voiceSettings?.engineMode ?? 'auto',
            geminiQuality: voiceSettings?.geminiQuality ?? 'fast',
            voicePersona: voiceSettings?.persona ?? 'neutral',
            rate: voiceSettings?.rate ?? 1,
            pitch: voiceSettings?.pitch ?? 1,
            languageCode,
            onEngineChange: (eng) => setTtsStatus(eng),
          });
        },
        onEnd: () => setActiveWordIdx(-1),
      });
      setTtsStatus(
        res.source === 'original-fallback' ? 'Speaking original text' : `Translated (${langEntry.nativeName})`
      );
    } finally {
      setTranslatingStep(false);
    }
  };

  const flashVoiceToast = (msg: string) => {
    setVoiceToast(msg);
    window.setTimeout(() => {
      setVoiceToast((prev) => (prev === msg ? '' : prev));
    }, 3200);
  };

  const toggleVoiceCommands = () => {
    if (listeningCmd) {
      voiceRef.current?.stop();
      setListeningCmd(false);
      return;
    }
    const session = startVoiceListening({
      languageCode,
      onTranscript: (text, isFinal) => {
        if (!isFinal) return;
        const cmd = parseCookVoiceCommand(text);
        if (cmd.type === 'next') {
          setDirection(1);
          setStepIdx((i) => Math.min(safeSteps.length - 1, i + 1));
          flashVoiceToast('Next step');
        } else if (cmd.type === 'prev') {
          setDirection(-1);
          setStepIdx((i) => Math.max(0, i - 1));
          flashVoiceToast('Previous step');
        } else if (cmd.type === 'repeat') {
          void handleReadStep();
          flashVoiceToast('Repeating step');
        } else if (cmd.type === 'timer') {
          startOrFocusStepTimer();
          flashVoiceToast(currentStep.durationSeconds ? 'Timer started' : 'No timer on this step');
        } else if (cmd.type === 'help') {
          if (onOpenRescue) onOpenRescue();
          else setShowRescue(true);
          flashVoiceToast('Opening Rescue Solver');
        } else if (cmd.type === 'swap') {
          const match = (Array.isArray(recipe?.ingredients) ? recipe.ingredients : []).find((ing) =>
            ing?.name?.toLowerCase().includes(cmd.ingredient.toLowerCase())
          );
          if (match && Array.isArray(match.substitutions) && match.substitutions.length > 0) {
            flashVoiceToast(`Swap ${match.name}: ${match.substitutions[0].name}`);
          } else {
            flashVoiceToast(`No instant swap found for "${cmd.ingredient}"`);
          }
        } else {
          flashVoiceToast(`Heard: "${text}" — try "Next step" or "Start timer"`);
        }
        setListeningCmd(false);
      },
      onUnsupported: () => {
        flashVoiceToast('Voice commands unavailable in this browser');
      },
      onError: () => setListeningCmd(false),
      onEnd: () => setListeningCmd(false),
    });

    if (session) {
      voiceRef.current = session;
      setListeningCmd(true);
      flashVoiceToast('Listening: "Next step", "Repeat", "Start timer", "Swap...", "Help"');
    }
  };

  const activeStepTimer = timers.find((t) => t.id === `step-${currentStep.index}`);
  const rescue = RESCUE_TIPS.find((r) => r.id === activeRescueId) ?? RESCUE_TIPS[0];

  return (
    <div
      className="fixed inset-0 z-[60] flex flex-col bg-[#FFF8EE] text-[#1F2937] pt-safe pb-safe"
      role="dialog"
      aria-modal="true"
      aria-label={`Cook Mode: ${recipe.title}`}
    >
      {/* Top Bar */}
      <header className="flex items-center justify-between border-b border-[#EFE6D5] bg-white px-4 py-3 sm:px-6">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-[#1B7A43] tabular-nums">
            Step {stepIdx + 1} of {safeSteps.length} · {servings} servings
            {wakeActive ? ' · Screen awake' : ''}
          </p>
          <h2 className="truncate text-base font-bold text-[#1F2937]">{recipe.title}</h2>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          {onOpenLiveChef && (
            <button
              type="button"
              onClick={() => onOpenLiveChef(recipe)}
              aria-label="Open Live Chef camera coach"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1B7A43]/10 px-3 py-2 text-xs font-bold text-[#1B7A43] border border-[#1B7A43]/25 min-h-[44px]"
            >
              <Camera className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Live Chef</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (onOpenRescue) onOpenRescue();
              else setShowRescue(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#FFFBEB] px-3 py-2 text-xs font-bold text-[#B45309] border border-[#FDE68A] min-h-[44px]"
          >
            <LifeBuoy className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">{labels.helpMessedUp}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Exit Cook Mode"
            className="flex h-11 w-11 items-center justify-center rounded-full border border-[#EFE6D5] bg-[#FFF8EE] text-[#1F2937]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </header>

      {/* Progress Line */}
      <div className="h-1.5 w-full bg-[#EFE6D5]">
        <div
          className="h-full bg-[#1B7A43] transition-all duration-300"
          style={{width: `${((stepIdx + 1) / Math.max(1, safeSteps.length)) * 100}%`}}
        />
      </div>

      {/* Parallel Multi-Pot Timers Strip */}
      {timers.length > 0 && (
        <div className="flex gap-2.5 overflow-x-auto border-b border-[#EFE6D5] bg-[#FFF8EE] px-4 py-2.5 sm:px-6">
          {timers.map((t) => (
            <CircularTimer key={t.id} timer={t} onToggle={toggleTimer} onReset={resetTimer} compact />
          ))}
        </div>
      )}

      {/* Main Focused Step Canvas */}
      <main className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-8">
        <div className="w-full max-w-2xl">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={stepIdx}
              initial={reduceAnimations ? {opacity: 0} : {x: direction * 48, opacity: 0}}
              animate={{x: 0, opacity: 1}}
              exit={reduceAnimations ? {opacity: 0} : {x: direction * -48, opacity: 0}}
              transition={{duration: 0.22, ease: 'easeOut'}}
              className="space-y-6 text-center"
            >
              <div className="flex flex-col items-center gap-2">
                <SimmeringPotScene size={62} reduceAnimations={reduceAnimations} />
                <span className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-[#1B7A43] text-lg font-bold text-white tabular-nums">
                  {currentStep.index}
                </span>
              </div>

              <p className="font-display text-2xl font-bold leading-snug text-[#1F2937] sm:text-4xl sm:leading-tight">
                <SpokenText text={currentStep.instruction} activeWordIndex={activeWordIdx} />
              </p>

              {currentStep.tip && (
                <p className="mx-auto max-w-lg text-sm font-medium text-[#5C6573]">
                  Tip: {currentStep.tip}
                </p>
              )}

              {currentStep.safetyNote && (
                <div className="mx-auto flex max-w-lg items-start gap-2.5 rounded-2xl bg-[#FFFBEB] p-4 text-start border border-[#FDE68A]">
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#B45309]" aria-hidden="true" />
                  <p className="text-xs font-semibold text-[#78350F]">{currentStep.safetyNote}</p>
                </div>
              )}

              {/* Step Timer Control */}
              {currentStep.durationSeconds && (
                <div className="pt-2">
                  {activeStepTimer ? (
                    <CircularTimer
                      timer={activeStepTimer}
                      onToggle={toggleTimer}
                      onReset={resetTimer}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={startOrFocusStepTimer}
                      className="inline-flex items-center gap-2 rounded-2xl bg-[#F58220] px-6 py-3.5 text-sm font-bold text-white shadow-sm active:scale-95 transition min-h-[48px]"
                    >
                      <Timer className="h-5 w-5" aria-hidden="true" />
                      <span>
                        Start {Math.round(currentStep.durationSeconds / 60)}m Timer ·{' '}
                        {currentStep.timerLabel || `Step ${currentStep.index}`}
                      </span>
                    </button>
                  )}
                </div>
              )}

              {/* Voice Read-Aloud & Hands-Free Commands */}
              <div className="flex flex-col items-center gap-2 pt-1">
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={handleReadStep}
                    className="inline-flex items-center gap-2 rounded-xl border border-[#EFE6D5] bg-white px-4 py-2.5 text-xs font-semibold text-[#1F2937] hover:border-[#1B7A43] min-h-[44px]"
                  >
                    <Volume2 className="h-4 w-4 text-[#1B7A43]" aria-hidden="true" />
                    <span>{labels.readAloud}</span>
                  </button>
                  <button
                    type="button"
                    disabled={translatingStep}
                    onClick={() => void handleTranslateSpeak()}
                    className="inline-flex items-center gap-2 rounded-xl border border-[#1B7A43]/30 bg-[#1B7A43]/8 px-4 py-2.5 text-xs font-bold text-[#1B7A43] hover:border-[#1B7A43] disabled:opacity-50 min-h-[44px]"
                  >
                    <Volume2 className="h-4 w-4" aria-hidden="true" />
                    <span>{translatingStep ? 'Translating...' : 'Translate & Speak'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={toggleVoiceCommands}
                    aria-label={listeningCmd ? 'Stop voice commands' : 'Start hands-free voice commands'}
                    className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition min-h-[44px] ${
                      listeningCmd
                        ? 'bg-[#F58220] text-white ring-4 ring-[#F58220]/30'
                        : 'border border-[#EFE6D5] bg-white text-[#1B7A43] hover:border-[#1B7A43]'
                    }`}
                  >
                    {listeningCmd ? <MicOff className="h-4 w-4" aria-hidden="true" /> : <Mic className="h-4 w-4" aria-hidden="true" />}
                    <span>{listeningCmd ? 'Listening...' : 'Voice Cmd'}</span>
                  </button>
                </div>
                {ttsStatus && <p className="text-[11px] text-[#5C6573]">{ttsStatus}</p>}
                {voiceToast && <p className="text-xs font-semibold text-[#B45309]">{voiceToast}</p>}
              </div>
            </motion.div>
          </AnimatePresence>
        </div>
      </main>

      {/* Bottom Thumb Navigation */}
      <footer className="flex items-center gap-3 border-t border-[#EFE6D5] bg-white px-5 py-4">
        <button
          type="button"
          disabled={isFirst}
          onClick={() => {
            setDirection(-1);
            setStepIdx((i) => Math.max(0, i - 1));
          }}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-4 py-3.5 text-sm font-semibold text-[#1F2937] disabled:opacity-40 min-h-[50px]"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          <span>{labels.prevStep}</span>
        </button>

        {isLast ? (
          <button
            type="button"
            onClick={() => {
              triggerHaptic('success');
              onFinishAndVerify(recipe);
            }}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#1B7A43] px-5 py-3.5 text-sm font-bold text-white min-h-[50px] active:scale-[0.98]"
          >
            <span>{labels.finishCooking} · {labels.confirmedTasty}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              setDirection(1);
              setStepIdx((i) => Math.min(safeSteps.length - 1, i + 1));
            }}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#1B7A43] px-5 py-3.5 text-sm font-bold text-white min-h-[50px] active:scale-[0.98]"
          >
            <span>{labels.nextStep}</span>
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </footer>

      {/* Help! I Messed Up Rescue Drawer */}
      <AnimatePresence>
        {showRescue && (
          <motion.div
            className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
            initial={{opacity: 0}}
            animate={{opacity: 1}}
            exit={{opacity: 0}}
            onClick={() => setShowRescue(false)}
          >
            <motion.div
              className="w-full max-w-lg rounded-t-3xl bg-white p-6 sm:rounded-3xl shadow-2xl border border-[#EFE6D5] pb-safe"
              initial={{y: 40}}
              animate={{y: 0}}
              exit={{y: 40}}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <LifeBuoy className="h-5 w-5 text-[#F58220]" aria-hidden="true" />
                  <h3 className="text-lg font-bold text-[#1F2937]">{labels.helpMessedUp}</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowRescue(false)}
                  aria-label="Close rescue drawer"
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-[#FFF8EE]"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto mb-4">
                {RESCUE_TIPS.map((tip) => (
                  <button
                    key={tip.id}
                    type="button"
                    onClick={() => setActiveRescueId(tip.id)}
                    className={`rounded-xl px-3 py-2 text-xs font-bold transition min-h-[38px] ${
                      activeRescueId === tip.id
                        ? 'bg-[#F58220] text-white'
                        : 'bg-[#FFF8EE] text-[#1F2937]'
                    }`}
                  >
                    {tip.title}
                  </button>
                ))}
              </div>

              <div className="rounded-2xl bg-[#FFF8EE] p-4 border border-[#EFE6D5]">
                <p className="text-sm font-bold text-[#1F2937]">
                  {rescue.title} — {rescue.seconds}s Fix
                </p>
                <p className="mt-1 text-xs text-[#5C6573]">{rescue.summary}</p>
                <ol className="mt-3 space-y-2 text-sm text-[#1F2937]">
                  {rescue.steps.map((s, idx) => (
                    <li key={idx} className="flex gap-2">
                      <span className="font-bold text-[#1B7A43]">{idx + 1}.</span>
                      <span>{s}</span>
                    </li>
                  ))}
                </ol>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
