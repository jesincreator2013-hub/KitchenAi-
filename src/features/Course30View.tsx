import {useEffect, useMemo, useState} from 'react';
import {AnimatePresence, motion} from 'framer-motion';
import {
  Award,
  CheckCircle2,
  Flame,
  HelpCircle,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  Volume2,
} from 'lucide-react';
import {CourseScene2D, type SauceBalance} from '../components/CourseScene2D';
import {KitchenBot2D} from '../components/KitchenBot2D';
import {SpokenText} from '../components/SpokenText';
import {
  COOKING_COURSE_30,
  COURSE_BADGES,
  getUnlockedBadges,
} from '../data/cookingCourse30';
import {getLanguageEntry} from '../data/languages';
import {
  getDefaultSceneForDay,
  getInstantCourseTranslation,
  inferCourseStepAction,
  translateCourseDayOnDemand,
  type TranslatedCoursePayload,
} from '../services/courseTranslationService';
import {translateAndSpeak} from '../services/translationService';
import {speakWithWordHighlight, stopBrowserTTS} from '../services/voiceService';
import {triggerHaptic} from '../platform/capacitorBridge';
import type {CourseDay, CourseProgress, VoicePersona, VoiceSettings} from '../types/kitchen';

interface Course30ViewProps {
  languageCode: string;
  progress: CourseProgress;
  voiceSettings: VoiceSettings;
  onUpdateVoiceSettings: (next: VoiceSettings) => void;
  reduceAnimations: boolean;
  onCompleteDay: (day: number) => void;
  onOpenPracticeRecipe: (recipeId?: string) => void;
}

const WEEK_META = [
  {week: 1 as const, label: 'Week 1 (1–7)', title: 'Kitchen Basics & Safety'},
  {week: 2 as const, label: 'Week 2 (8–14)', title: 'Everyday Essentials'},
  {week: 3 as const, label: 'Week 3 (15–22)', title: 'Real Meals & Global'},
  {week: 4 as const, label: 'Week 4 (23–30)', title: 'Baking & Hosting'},
];

const SPEEDS = [0.8, 1, 1.25] as const;

export function Course30View({
  languageCode,
  progress,
  voiceSettings,
  onUpdateVoiceSettings,
  reduceAnimations,
  onCompleteDay,
  onOpenPracticeRecipe,
}: Course30ViewProps) {
  const [activeWeek, setActiveWeek] = useState<1 | 2 | 3 | 4>(1);
  const [selectedDay, setSelectedDay] = useState<CourseDay>(COOKING_COURSE_30[0]);
  const [localized, setLocalized] = useState<TranslatedCoursePayload>(() =>
    getInstantCourseTranslation(COOKING_COURSE_30[0], languageCode)
  );
  const [translating, setTranslating] = useState(false);

  // Interactive 2D scene variables
  const defaultScene = useMemo(() => getDefaultSceneForDay(selectedDay), [selectedDay]);
  const [heatLevel, setHeatLevel] = useState<'low' | 'medium' | 'high'>(defaultScene.heatLevel);
  const [isStirring, setIsStirring] = useState(true);
  const [ovenRisePct, setOvenRisePct] = useState(65);
  const [sauceBalance, setSauceBalance] = useState<SauceBalance>({
    salt: 50,
    sweet: 40,
    sour: 45,
    spicy: 35,
  });

  // TTS & word highlighting state
  const [activeStepIdx, setActiveStepIdx] = useState(0);
  const [speakingLineIdx, setSpeakingLineIdx] = useState<number | null>(null);
  const [activeWordIdx, setActiveWordIdx] = useState(-1);
  const [isPaused, setIsPaused] = useState(false);
  const [justCelebrated, setJustCelebrated] = useState(false);
  const [translatingStepIdx, setTranslatingStepIdx] = useState<number | null>(null);

  // Quiz state
  const [quizAnswer, setQuizAnswer] = useState<number | null>(null);

  const langEntry = getLanguageEntry(languageCode);
  const unlocked = getUnlockedBadges(progress.completedDays.length);
  const weekDays = COOKING_COURSE_30.filter((d) => d.week === activeWeek);
  const isCompleted = progress.completedDays.includes(selectedDay.day);

  // Reset scene variables when switching days
  useEffect(() => {
    const sc = getDefaultSceneForDay(selectedDay);
    setHeatLevel(sc.heatLevel);
    setIsStirring(true);
    setOvenRisePct(65);
    setActiveStepIdx(0);
    setQuizAnswer(null);
    stopBrowserTTS();
    setSpeakingLineIdx(null);
    setActiveWordIdx(-1);
  }, [selectedDay]);

  // Translate selected day into any of 150+ languages (cached in localStorage)
  useEffect(() => {
    setLocalized(getInstantCourseTranslation(selectedDay, languageCode));
    if (languageCode === 'en') {
      setTranslating(false);
      return;
    }
    let cancelled = false;
    setTranslating(true);
    translateCourseDayOnDemand(selectedDay, languageCode, langEntry.englishName)
      .then((res) => {
        if (!cancelled) setLocalized(res);
      })
      .finally(() => {
        if (!cancelled) setTranslating(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDay, languageCode, langEntry.englishName]);

  useEffect(() => {
    return () => {
      stopBrowserTTS();
    };
  }, []);

  const allLines = [
    `${localized.title}. ${localized.goal}`,
    ...localized.lessons,
  ];

  const readLinesSequentially = (lines: string[], idx: number) => {
    if (idx >= lines.length) {
      setSpeakingLineIdx(null);
      setActiveWordIdx(-1);
      setIsPaused(false);
      return;
    }
    setSpeakingLineIdx(idx);
    setActiveWordIdx(0);
    setIsPaused(false);
    const ok = speakWithWordHighlight({
      text: lines[idx],
      languageCode,
      persona: voiceSettings.persona,
      rate: voiceSettings.rate,
      pitch: voiceSettings.pitch,
      preferredVoiceURI: voiceSettings.preferredVoiceURI,
      onWordIndex: (w) => setActiveWordIdx(w),
      onEnd: () => readLinesSequentially(lines, idx + 1),
    });
    if (!ok) {
      setSpeakingLineIdx(null);
      setActiveWordIdx(-1);
    }
  };

  const handleListen = () => {
    if (speakingLineIdx !== null && isPaused && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis?.resume();
        setIsPaused(false);
        return;
      } catch {
        // Fall through to restarting narration
      }
    }
    readLinesSequentially(allLines, 0);
  };

  const handlePause = () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis?.pause();
        setIsPaused(true);
      } catch {
        // Ignore unsupported pause
      }
    }
  };

  const handleReplay = () => {
    stopBrowserTTS();
    readLinesSequentially(allLines, 0);
  };

  const handleComplete = () => {
    triggerHaptic('success');
    onCompleteDay(selectedDay.day);
    setJustCelebrated(true);
    window.setTimeout(() => setJustCelebrated(false), 3200);
  };

  const activeStepText =
    selectedDay.lessons[activeStepIdx] ?? selectedDay.lessons[0] ?? localized.title;
  const activeSceneAction = useMemo(
    () => inferCourseStepAction(activeStepText, selectedDay.title),
    [activeStepText, selectedDay.title]
  );

  const handleTranslateSpeakStep = async (line: string, lineIdx: number) => {
    setTranslatingStepIdx(lineIdx);
    setActiveStepIdx(lineIdx);
    setSpeakingLineIdx(lineIdx + 1);
    try {
      await translateAndSpeak({
        text: line,
        targetLangCode: languageCode,
        targetLangName: langEntry.englishName,
        voiceSettings,
        onWordIndex: (w) => setActiveWordIdx(w),
        onEnd: () => {
          setSpeakingLineIdx(null);
          setActiveWordIdx(-1);
        },
      });
    } finally {
      setTranslatingStepIdx(null);
    }
  };

  const quiz = localized.quiz;

  return (
    <div className="space-y-6">
      {/* Header Progress Card */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-3xl bg-white p-5 sm:p-6 border border-[#EFE6D5]">
        <div>
          <p className="text-xs font-semibold text-[#1B7A43]">
            Free Beginner Curriculum · {langEntry.nativeName}
            {translating ? ' (translating...)' : ''}
          </p>
          <h2 className="mt-1 font-display text-2xl font-bold text-[#1F2937] sm:text-3xl">
            30-Day Zero-to-Chef Course
          </h2>
          <p className="mt-1 text-sm text-[#5C6573]">
            Interactive 2D kitchen scenes, 150+ language voice narration, daily streaks, and graduation badges.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <KitchenBot2D
            state={
              justCelebrated || isCompleted
                ? 'happy'
                : speakingLineIdx !== null && !isPaused
                  ? 'speaking'
                  : 'idle'
            }
            size={64}
            reduceAnimations={reduceAnimations}
            className="shrink-0"
          />
          <div className="rounded-2xl bg-[#FFF8EE] px-4 py-3 text-center border border-[#EFE6D5]">
            <p className="flex items-center justify-center gap-1 text-lg font-bold text-[#F58220] tabular-nums">
              <Flame className="h-4 w-4" aria-hidden="true" />
              {progress.streakCount}
            </p>
            <p className="text-[11px] font-medium text-[#5C6573]">Day Streak</p>
          </div>
          <div className="rounded-2xl bg-[#FFF8EE] px-4 py-3 text-center border border-[#EFE6D5]">
            <p className="text-lg font-bold text-[#1B7A43] tabular-nums">
              {progress.completedDays.length}/30
            </p>
            <p className="text-[11px] font-medium text-[#5C6573]">Completed</p>
          </div>
        </div>
      </section>

      {/* Week Tabs */}
      <div className="flex gap-2 overflow-x-auto pb-1">
        {WEEK_META.map((wm) => (
          <button
            key={wm.week}
            type="button"
            onClick={() => {
              setActiveWeek(wm.week);
              const first = COOKING_COURSE_30.find((d) => d.week === wm.week);
              if (first) setSelectedDay(first);
            }}
            className={`shrink-0 rounded-xl px-4 py-2.5 text-start transition border min-h-[46px] ${
              activeWeek === wm.week
                ? 'border-[#1B7A43] bg-[#1B7A43] text-white'
                : 'border-[#EFE6D5] bg-white text-[#1F2937]'
            }`}
          >
            <p className="text-[11px] font-semibold opacity-85">{wm.label}</p>
            <p className="text-xs font-bold">{wm.title}</p>
          </button>
        ))}
      </div>

      {/* Days Grid + Lesson Reader */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
        <div className="space-y-2 lg:col-span-5">
          {weekDays.map((day) => {
            const done = progress.completedDays.includes(day.day);
            const active = selectedDay.day === day.day;
            return (
              <button
                key={day.day}
                type="button"
                onClick={() => setSelectedDay(day)}
                className={`flex w-full items-center justify-between gap-3 rounded-2xl p-3.5 text-start border transition min-h-[54px] ${
                  active
                    ? 'border-[#1B7A43] bg-[#1B7A43]/8'
                    : 'border-[#EFE6D5] bg-white hover:border-[#1B7A43]/50'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold tabular-nums ${
                      done ? 'bg-[#1B7A43] text-white' : 'bg-[#FFF8EE] text-[#1F2937]'
                    }`}
                  >
                    {done ? '✓' : day.day}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-[#1F2937]">
                      Day {day.day}: {day.title}
                    </p>
                    <p className="text-[11px] text-[#5C6573]">{day.durationMinutes} min lesson</p>
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Lesson Detail, Interactive 2D Scene, Voice Persona TTS, and Quiz */}
        <section className="rounded-3xl bg-white p-5 sm:p-6 border border-[#EFE6D5] lg:col-span-7 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-[#1B7A43]">
                Week {selectedDay.week} · Day {selectedDay.day} · {selectedDay.durationMinutes} min
              </p>
              <h3 className="mt-1 font-display text-2xl font-bold text-[#1F2937]">
                <SpokenText
                  text={localized.title}
                  activeWordIndex={speakingLineIdx === 0 ? activeWordIdx : -1}
                />
              </h3>
              <p className="mt-1 text-sm text-[#5C6573]">{localized.goal}</p>
            </div>
            <AnimatePresence>
              {(justCelebrated || isCompleted) && (
                <motion.div
                  initial={{scale: 0.7, opacity: 0}}
                  animate={{scale: 1, opacity: 1}}
                  exit={{scale: 0.7, opacity: 0}}
                  className="flex flex-col items-center rounded-2xl bg-[#ECFDF5] border border-[#D1FAE5] px-3 py-2"
                >
                  <KitchenBot2D state="happy" size={62} reduceAnimations={reduceAnimations} />
                  <span className="text-[10px] font-bold text-[#15803D]">
                    {justCelebrated ? 'Day Complete!' : 'Completed'}
                  </span>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Interactive Variable-Driven 2D Lesson Scene (updates per selected step) */}
          <div className="space-y-2.5">
            <CourseScene2D
              action={activeSceneAction}
              heatLevel={heatLevel}
              ingredientEmoji={defaultScene.ingredientEmoji}
              ingredientTag={localized.lessons[activeStepIdx]}
              timerSeconds={selectedDay.durationMinutes * 60}
              isStirring={isStirring}
              progressPct={ovenRisePct}
              balance={sauceBalance}
              onBalanceChange={setSauceBalance}
              languageLabel={`Step ${activeStepIdx + 1}: ${localized.title}`}
              label={localized.lessons[activeStepIdx]?.slice(0, 48)}
              reduceAnimations={reduceAnimations}
            />

            {activeSceneAction !== 'taste' && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-[#5C6573]">Live Scene Controls:</span>
                {(['low', 'medium', 'high'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setHeatLevel(lvl)}
                    className={`rounded-lg px-2.5 py-1.5 font-bold capitalize min-h-[32px] ${
                      heatLevel === lvl ? 'bg-[#F58220] text-white' : 'bg-[#FFF8EE] text-[#5C6573]'
                    }`}
                  >
                    {lvl}
                  </button>
                ))}
                {(activeSceneAction === 'fry' || activeSceneAction === 'chop' || activeSceneAction === 'mix') && (
                  <button
                    type="button"
                    onClick={() => setIsStirring((v) => !v)}
                    className={`rounded-lg px-2.5 py-1.5 font-bold min-h-[32px] ${
                      isStirring ? 'bg-[#1B7A43] text-white' : 'bg-[#FFF8EE] text-[#5C6573]'
                    }`}
                  >
                    {activeSceneAction === 'chop'
                      ? isStirring
                        ? 'Faster Pace'
                        : 'Calm Pace'
                      : isStirring
                        ? 'Motion On'
                        : 'Paused'}
                  </button>
                )}
                {activeSceneAction === 'bake' && (
                  <label className="inline-flex items-center gap-2 font-semibold text-[#5C6573]">
                    <span>Rise</span>
                    <input
                      type="range"
                      min={10}
                      max={100}
                      value={ovenRisePct}
                      onChange={(e) => setOvenRisePct(Number(e.target.value))}
                      className="w-24 accent-[#F58220]"
                    />
                  </label>
                )}
              </div>
            )}
          </div>

          {/* Multilingual Voice Persona + Speed Controls */}
          <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-[#FFF8EE] p-3 border border-[#EFE6D5]">
            <button
              type="button"
              onClick={handleListen}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1B7A43] px-3.5 py-2 text-xs font-bold text-white min-h-[38px]"
            >
              {speakingLineIdx !== null && !isPaused ? (
                <Volume2 className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Play className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{isPaused ? 'Resume' : 'Listen'}</span>
            </button>
            <button
              type="button"
              disabled={speakingLineIdx === null}
              onClick={handlePause}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#EFE6D5] bg-white px-3 py-2 text-xs font-semibold text-[#1F2937] disabled:opacity-40 min-h-[38px]"
            >
              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Pause</span>
            </button>
            <button
              type="button"
              onClick={handleReplay}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#EFE6D5] bg-white px-3 py-2 text-xs font-semibold text-[#1F2937] min-h-[38px]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Replay</span>
            </button>

            <div className="flex items-center gap-1">
              {(['female', 'male', 'neutral'] as VoicePersona[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => onUpdateVoiceSettings({...voiceSettings, persona: p})}
                  className={`rounded-lg px-2 py-1 text-[11px] font-bold capitalize ${
                    voiceSettings.persona === p ? 'bg-[#1B7A43] text-white' : 'bg-white text-[#5C6573]'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>

            <div className="ms-auto flex items-center gap-1">
              {SPEEDS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => onUpdateVoiceSettings({...voiceSettings, rate: s})}
                  className={`rounded-lg px-2 py-1 text-[11px] font-bold tabular-nums ${
                    voiceSettings.rate === s ? 'bg-[#F58220] text-white' : 'bg-white text-[#5C6573]'
                  }`}
                >
                  {s}x
                </button>
              ))}
            </div>
          </div>

          {/* Highlighted Exact Word Lesson Lines with per-step 2D scene sync & Translate + Speak */}
          <ol className="space-y-2.5">
            {localized.lessons.map((line, i) => {
              const activeLine = speakingLineIdx === i + 1;
              const selectedStep = activeStepIdx === i;
              return (
                <li
                  key={i}
                  onClick={() => setActiveStepIdx(i)}
                  className={`cursor-pointer rounded-2xl p-3.5 text-sm transition border space-y-2 ${
                    activeLine || selectedStep
                      ? 'border-[#1B7A43] bg-[#1B7A43]/8 font-medium text-[#1F2937]'
                      : 'border-[#EFE6D5] bg-white text-[#374151] hover:border-[#1B7A43]/50'
                  }`}
                >
                  <div className="flex gap-3">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#1B7A43] text-xs font-bold text-white tabular-nums">
                      {i + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <SpokenText
                        text={line}
                        activeWordIndex={activeLine ? activeWordIdx : -1}
                      />
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleTranslateSpeakStep(line, i);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#FFF8EE] px-2.5 py-1 text-[11px] font-bold text-[#1B7A43] border border-[#EFE6D5] hover:border-[#1B7A43]"
                    >
                      <Volume2 className="h-3 w-3" aria-hidden="true" />
                      <span>{translatingStepIdx === i ? 'Translating...' : 'Translate & Speak'}</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>

          <div className="flex items-start gap-2.5 rounded-2xl bg-[#FFFBEB] p-3.5 border border-[#FDE68A] text-xs text-[#78350F]">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
            <p>{localized.safetyNote}</p>
          </div>

          {/* Quick Interactive Quiz Check */}
          {quiz && (
            <div className="rounded-2xl border border-[#EFE6D5] bg-[#FFF8EE]/70 p-4 space-y-2.5">
              <p className="flex items-center gap-1.5 text-xs font-bold text-[#1F2937]">
                <HelpCircle className="h-4 w-4 text-[#1B7A43]" aria-hidden="true" />
                <span>Quick Check: {quiz.question}</span>
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {quiz.options.map((opt, idx) => {
                  const chosen = quizAnswer === idx;
                  const right = idx === quiz.correctIndex;
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setQuizAnswer(idx);
                        triggerHaptic(right ? 'success' : 'light');
                      }}
                      className={`rounded-xl border px-3 py-2 text-start text-xs font-semibold transition min-h-[40px] ${
                        chosen
                          ? right
                            ? 'border-[#16A34A] bg-[#16A34A]/15 text-[#15803D]'
                            : 'border-[#DC2626] bg-[#FEE2E2] text-[#991B1B]'
                          : 'border-[#EFE6D5] bg-white text-[#1F2937] hover:border-[#1B7A43]'
                      }`}
                    >
                      {opt}
                    </button>
                  );
                })}
              </div>
              {quizAnswer !== null && (
                <p className="text-[11px] font-medium text-[#374151]">
                  {quizAnswer === quiz.correctIndex ? 'Correct! ' : 'Good try — '}
                  {quiz.explanation}
                </p>
              )}
            </div>
          )}

          <AnimatePresence initial={false}>
            {(justCelebrated || isCompleted) && (
              <motion.div
                initial={reduceAnimations ? {opacity: 0} : {opacity: 0, y: 8}}
                animate={{opacity: 1, y: 0}}
                exit={reduceAnimations ? {opacity: 0} : {opacity: 0, y: 8}}
                className="flex items-center gap-3 rounded-2xl border border-[#D1FAE5] bg-[#ECFDF5] px-4 py-3"
              >
                <KitchenBot2D state="happy" size={50} reduceAnimations={reduceAnimations} className="shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#15803D]">
                    {justCelebrated ? `Woohoo! Day ${selectedDay.day} Complete!` : `Day ${selectedDay.day} Completed`}
                  </p>
                  <p className="text-[11px] text-[#065F46]">
                    Streak: {progress.streakCount} day{progress.streakCount === 1 ? '' : 's'} · {progress.completedDays.length}/30 lessons done
                  </p>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={handleComplete}
              className={`inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-5 py-3.5 text-sm font-bold min-h-[48px] transition active:scale-[0.98] ${
                isCompleted
                  ? 'bg-[#1B7A43]/12 text-[#1B7A43] border border-[#1B7A43]'
                  : 'bg-[#1B7A43] text-white hover:bg-[#156336]'
              }`}
            >
              <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
              <span>{isCompleted ? `Day ${selectedDay.day} Completed!` : `Complete Day ${selectedDay.day}`}</span>
            </button>
            {selectedDay.practiceRecipeId && (
              <button
                type="button"
                onClick={() => onOpenPracticeRecipe(selectedDay.practiceRecipeId)}
                className="rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-4 py-3.5 text-sm font-bold text-[#1F2937] min-h-[48px]"
              >
                Cook Practice Dish
              </button>
            )}
          </div>
        </section>
      </div>

      {/* Beginner Badges */}
      <section className="rounded-3xl bg-white p-5 border border-[#EFE6D5]">
        <div className="flex items-center gap-2 mb-3">
          <Award className="h-5 w-5 text-[#F58220]" aria-hidden="true" />
          <h3 className="text-base font-bold text-[#1F2937]">Unlockable Beginner Badges</h3>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {COURSE_BADGES.map((badge) => {
            const earned = unlocked.some((b) => b.id === badge.id);
            return (
              <div
                key={badge.id}
                className={`rounded-2xl p-3 text-center border ${
                  earned ? 'border-[#F58220] bg-[#FFFBEB]' : 'border-[#EFE6D5] bg-[#FFF8EE]/50 opacity-60'
                }`}
              >
                <Award className={`mx-auto h-6 w-6 ${earned ? 'text-[#F58220]' : 'text-[#9CA3AF]'}`} />
                <p className="mt-1.5 text-xs font-bold text-[#1F2937]">{badge.title}</p>
                <p className="text-[10px] text-[#5C6573]">Day {badge.requiredDays}</p>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
