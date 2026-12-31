import {useEffect, useMemo, useRef, useState} from 'react';
import {AnimatePresence, motion} from 'framer-motion';
import {
  ArrowUp,
  Camera,
  ChevronDown,
  Globe,
  MessageSquare,
  Mic,
  MicOff,
  Plus,
  RotateCcw,
  Send,
  Settings2,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import {SimmeringPotScene} from '../components/CookingAnimations';
import {EquipmentSelector} from '../components/EquipmentSelector';
import {KitchenBot2D} from '../components/KitchenBot2D';
import {AIEffortSelector} from '../components/AIEffortSelector';
import {COUNTRIES, getCountryByCode} from '../data/countries';
import {getLanguageEntry} from '../data/languages';
import {generateKitchenRecipe, sendChefChat} from '../services/aiAdapter';
import {adaptRecipeForEquipment, DEFAULT_EQUIPMENT} from '../services/equipmentService';
import {
  ADVANCED_ALLERGIES,
  ADVANCED_CONTINENTS,
  buildMergedRecipePrompt,
  countActiveAdvancedSettings,
  createDefaultAdvancedSettings,
  SPICE_INDEX_LABELS,
  type KitchenAdvancedSettings,
  type MaxCookTime,
} from '../services/promptBuilder';
import {customizeRecipeLocally} from '../services/recipeCustomizer';
import {startVoiceListening, type VoiceListenSession} from '../services/voiceService';
import {triggerHaptic} from '../platform/capacitorBridge';
import {
  isAbortError,
  isTimeoutError,
  TIMEOUT_USER_MESSAGE,
} from '../utils/safeFetch';
import type {
  AIEffort,
  ChatMessage,
  CuisineType,
  EquipmentId,
  MealGoal,
  Recipe,
  SpiceLevel,
  UILabels,
  VoicePersona,
  VoiceSettings,
} from '../types/kitchen';

const STORAGE_KEY_ADVANCED = 'kitchenai_advanced_settings_v1';

const INSPIRATION_CHIPS = [
  'Quick 15m',
  'Spicy & Crispy',
  'Comfort Meal',
  'Budget Saver',
  'Cake / Sweet',
] as const;

const MAX_TIME_OPTIONS: Array<{value: MaxCookTime; label: string}> = [
  {value: 0, label: 'Any'},
  {value: 10, label: '10 min'},
  {value: 20, label: '20 min'},
  {value: 30, label: '30 min'},
  {value: 60, label: '60+ min'},
];

const CUISINE_OPTIONS: Array<CuisineType | 'All'> = [
  'All',
  'Sri Lankan',
  'Indian',
  'South Asian',
  'Sweets',
  'Italian',
  'Fusion',
  'Cakes & Baking',
  'Global',
];

const MEAL_GOALS: MealGoal[] = [
  'Balanced',
  'Quick <20 min',
  'High Protein',
  'Low Oil',
  'Budget Saver',
  'Exam/Sports Fuel',
];

const QUICK_INCLUDE_SUGGESTIONS = [
  'Eggs',
  'Rice',
  'Chicken',
  'Onion',
  'Tomato',
  'Coconut Milk',
  'Red Lentils',
  'Pasta',
  'Garlic',
  'Curry Leaves',
];

type DrawerSectionId = 'basics' | 'cuisine' | 'health' | 'equipment' | 'output';

interface KitchenAIViewProps {
  labels: UILabels;
  languageCode: string;
  countryCode: string;
  onUpdateCountryCode: (code: string) => void;
  spiceLevel: SpiceLevel;
  defaultMealGoal: MealGoal;
  equipment: EquipmentId[];
  onUpdateEquipment: (next: EquipmentId[]) => void;
  voiceSettings: VoiceSettings;
  onUpdateVoiceSettings: (next: VoiceSettings) => void;
  onOpenLanguageModal: () => void;
  onOpenLiveChef: () => void;
  aiRuntimeMode: 'gemini-studio' | 'offline-deterministic';
  aiEffort?: AIEffort;
  onUpdateAiEffort?: (effort: AIEffort) => void;
  nvidiaModelId?: string;
  reduceAnimations: boolean;
  onOpenRecipe: (recipe: Recipe, initialServings?: number) => void;
  onSaveGenerated: (recipe: Recipe) => void;
}

function loadAdvancedSettings(defaults: KitchenAdvancedSettings): KitchenAdvancedSettings {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(STORAGE_KEY_ADVANCED) : null;
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<KitchenAdvancedSettings>;
    if (!parsed || typeof parsed !== 'object') return defaults;
    return {
      ...defaults,
      ...parsed,
      includeIngredients: Array.isArray(parsed.includeIngredients) ? parsed.includeIngredients : [],
      excludeAllergies: Array.isArray(parsed.excludeAllergies) ? parsed.excludeAllergies : [],
      servings:
        typeof parsed.servings === 'number' && parsed.servings >= 1 && parsed.servings <= 50
          ? parsed.servings
          : defaults.servings,
      spiceIndex:
        parsed.spiceIndex === 0 || parsed.spiceIndex === 1 || parsed.spiceIndex === 2
          ? parsed.spiceIndex
          : defaults.spiceIndex,
      aiEffort:
        parsed.aiEffort === 'deep' || parsed.aiEffort === 'balanced' || parsed.aiEffort === 'fast'
          ? parsed.aiEffort
          : defaults.aiEffort,
    };
  } catch {
    return defaults;
  }
}

function ToggleRow({
  id,
  label,
  description,
  checked,
  onToggle,
}: {
  id: string;
  label: string;
  description?: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-1">
      <label htmlFor={id} className="min-w-0 cursor-pointer">
        <span className="block text-xs font-bold text-[#1F2937]">{label}</span>
        {description && <span className="block text-[11px] text-[#5C6573]">{description}</span>}
      </label>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={onToggle}
        className={`relative h-7 w-12 shrink-0 rounded-full transition-colors duration-200 ${
          checked ? 'bg-[#1B7A43]' : 'bg-[#DFD3BD]'
        }`}
      >
        <span
          className={`absolute top-1 start-1 h-5 w-5 rounded-full bg-white shadow transition-transform duration-200 ${
            checked ? 'translate-x-5 rtl:-translate-x-5' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  );
}

function DrawerAccordion({
  id,
  title,
  summary,
  open,
  onToggle,
  reduceAnimations,
  children,
}: {
  id: DrawerSectionId;
  title: string;
  summary?: string;
  open: boolean;
  onToggle: (id: DrawerSectionId) => void;
  reduceAnimations: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="border-t border-[#EFE6D5] first:border-t-0">
      <button
        type="button"
        onClick={() => {
          triggerHaptic('light');
          onToggle(id);
        }}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-start transition hover:bg-[#FFF8EE]/70 min-h-[48px]"
      >
        <div className="min-w-0">
          <p className="text-sm font-bold text-[#1F2937]">{title}</p>
          {summary && <p className="truncate text-[11px] text-[#5C6573]">{summary}</p>}
        </div>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-[#5C6573] transition-transform duration-200 ${
            open ? 'rotate-180 text-[#1B7A43]' : ''
          }`}
          aria-hidden="true"
        />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key={`${id}-body`}
            initial={reduceAnimations ? {opacity: 0} : {opacity: 0, y: -6}}
            animate={{opacity: 1, y: 0}}
            exit={reduceAnimations ? {opacity: 0} : {opacity: 0, y: -6}}
            transition={{duration: 0.18, ease: 'easeOut'}}
            className="px-4 pb-4 pt-1 space-y-4"
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function KitchenAIView({
  labels,
  languageCode,
  countryCode,
  onUpdateCountryCode,
  spiceLevel,
  defaultMealGoal,
  equipment,
  onUpdateEquipment,
  voiceSettings,
  onUpdateVoiceSettings,
  onOpenLanguageModal,
  onOpenLiveChef,
  aiRuntimeMode,
  aiEffort,
  onUpdateAiEffort,
  nvidiaModelId,
  reduceAnimations,
  onOpenRecipe,
  onSaveGenerated,
}: KitchenAIViewProps) {
  const defaultSettings = useMemo(
    () => createDefaultAdvancedSettings(defaultMealGoal, spiceLevel, aiEffort || 'fast'),
    [defaultMealGoal, spiceLevel, aiEffort]
  );

  const [promptText, setPromptText] = useState('');
  const [activeCraving, setActiveCraving] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [openSection, setOpenSection] = useState<DrawerSectionId>('basics');
  const [includeDraft, setIncludeDraft] = useState('');
  const [advanced, setAdvanced] = useState<KitchenAdvancedSettings>(() =>
    loadAdvancedSettings(defaultSettings)
  );

  useEffect(() => {
    if (aiEffort && advanced.aiEffort !== aiEffort) {
      setAdvanced((prev) => ({...prev, aiEffort}));
    }
  }, [aiEffort]);

  const [loading, setLoading] = useState(false);
  const [justHappy, setJustHappy] = useState(false);
  const [progressMessage, setProgressMessage] = useState('Chef is writing your recipe...');
  const [notice, setNotice] = useState('');
  const [generationError, setGenerationError] = useState('');
  const [generationTimedOut, setGenerationTimedOut] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState('');
  const voiceRef = useRef<VoiceListenSession | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);
  const generateAbortRef = useRef<AbortController | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);

  // Subtle collapsible Chef Chat drawer (keeps Simple Prompt default calm & spacious)
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: 'Tell me what is in your fridge, mix Tamil / Sinhala / English freely, or ask for a quick substitution!',
      timestamp: 'Now',
    },
  ]);
  const [chatInput, setChatInput] = useState('');
  const [chatListening, setChatListening] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const chatVoiceRef = useRef<VoiceListenSession | null>(null);

  const country = getCountryByCode(countryCode);
  const lang = getLanguageEntry(languageCode);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_ADVANCED, JSON.stringify(advanced));
    } catch {
      // ignore quota errors
    }
  }, [advanced]);

  useEffect(() => {
    if (!drawerOpen) return;
    const timer = window.setTimeout(() => {
      drawerRef.current?.scrollIntoView({behavior: 'smooth', block: 'nearest'});
    }, 90);
    return () => window.clearTimeout(timer);
  }, [drawerOpen]);

  useEffect(() => {
    return () => {
      voiceRef.current?.stop();
      chatVoiceRef.current?.stop();
      generateAbortRef.current?.abort();
      chatAbortRef.current?.abort();
    };
  }, []);

  const activeCount = useMemo(
    () => countActiveAdvancedSettings(advanced, defaultSettings, equipment, DEFAULT_EQUIPMENT),
    [advanced, defaultSettings, equipment]
  );

  const updateAdvanced = (patch: Partial<KitchenAdvancedSettings>) => {
    setAdvanced((prev) => ({...prev, ...patch}));
  };

  const addIncludeIngredient = (raw?: string) => {
    const clean = (raw ?? includeDraft).trim();
    if (!clean) return;
    if (!advanced.includeIngredients.some((i) => i.toLowerCase() === clean.toLowerCase())) {
      updateAdvanced({includeIngredients: [...advanced.includeIngredients, clean]});
    }
    setIncludeDraft('');
    triggerHaptic('light');
  };

  const toggleAllergy = (id: KitchenAdvancedSettings['excludeAllergies'][number]) => {
    triggerHaptic('light');
    updateAdvanced({
      excludeAllergies: advanced.excludeAllergies.includes(id)
        ? advanced.excludeAllergies.filter((a) => a !== id)
        : [...advanced.excludeAllergies, id],
    });
  };

  const handleResetAll = () => {
    triggerHaptic('medium');
    setAdvanced(defaultSettings);
    onUpdateEquipment(DEFAULT_EQUIPMENT);
    setActiveCraving('');
    try {
      localStorage.removeItem(STORAGE_KEY_ADVANCED);
    } catch {
      // ignore
    }
    setNotice('Advanced settings reset to defaults.');
  };

  const togglePromptVoice = () => {
    if (listening) {
      voiceRef.current?.stop();
      setListening(false);
      return;
    }
    setVoiceNotice('');
    const session = startVoiceListening({
      languageCode,
      onTranscript: (text, isFinal) => {
        setPromptText((prev) => {
          if (!isFinal) return text;
          return prev && !text.toLowerCase().includes(prev.toLowerCase()) ? `${prev} ${text}` : text;
        });
        if (isFinal) setListening(false);
      },
      onUnsupported: () => {
        setVoiceNotice('Voice recognition unavailable in this browser — type your request above.');
      },
      onError: () => setListening(false),
      onEnd: () => setListening(false),
    });
    if (session) {
      voiceRef.current = session;
      setListening(true);
      triggerHaptic('light');
    }
  };

  const toggleChatVoice = () => {
    if (chatListening) {
      chatVoiceRef.current?.stop();
      setChatListening(false);
      return;
    }
    const session = startVoiceListening({
      languageCode,
      onTranscript: (text, isFinal) => {
        setChatInput(text);
        if (isFinal) setChatListening(false);
      },
      onUnsupported: () => {
        setVoiceNotice('Voice input unavailable in this browser.');
      },
      onError: () => setChatListening(false),
      onEnd: () => setChatListening(false),
    });
    if (session) {
      chatVoiceRef.current = session;
      setChatListening(true);
    }
  };

  const handleGenerate = async (overrideEffort?: AIEffort) => {
    generateAbortRef.current?.abort();
    const controller = new AbortController();
    generateAbortRef.current = controller;

    const effectiveEffort = overrideEffort ?? advanced.aiEffort;
    if (overrideEffort) {
      updateAdvanced({aiEffort: overrideEffort});
      onUpdateAiEffort?.(overrideEffort);
    }

    setLoading(true);
    setProgressMessage('Chef is writing your recipe...');
    setNotice('');
    setGenerationError('');
    setGenerationTimedOut(false);
    triggerHaptic('medium');

    try {
      const merged = buildMergedRecipePrompt({
        promptText,
        activeCraving,
        settings: {...advanced, aiEffort: effectiveEffort},
        equipment,
        country,
      });

      const result = await generateKitchenRecipe({
        ingredients: merged.ingredients,
        freeText: merged.freeText,
        dishQuery: promptText.trim(),
        languageCode,
        languageName: lang.englishName,
        countryCode,
        currencyCode: country.currencyCode,
        cuisine: merged.cuisine,
        spiceLevel: merged.spiceLevel,
        mealGoal: merged.mealGoal,
        inventFusion: merged.inventFusion,
        runtimeMode: aiRuntimeMode,
        aiEffort: effectiveEffort === 'deep' ? 'deep' : 'balanced',
        nvidiaModelId,
        signal: controller.signal,
        onProgress: (msg) => {
          if (!controller.signal.aborted) setProgressMessage(msg);
        },
      });

      if (result.aborted || controller.signal.aborted) {
        return;
      }

      if (result.failed || !result.recipe) {
        const timedOut = Boolean(result.timedOut) || isTimeoutError(result.error);
        setGenerationTimedOut(timedOut);
        setGenerationError(
          timedOut
            ? TIMEOUT_USER_MESSAGE
            : result.error || 'Could not generate a verified recipe right now. Please tap Retry.'
        );
        return;
      }

      let finalRecipe = result.recipe;
      if (advanced.onePotOnly) {
        finalRecipe = customizeRecipeLocally(
          finalRecipe,
          'Cook it in one pot / rice cooker',
          merged.effectiveEquipment
        ).recipe;
      }
      const eqAdapted = adaptRecipeForEquipment(finalRecipe, merged.effectiveEquipment);

      setJustHappy(true);
      window.setTimeout(() => setJustHappy(false), 2200);
      const eqNote =
        eqAdapted.notes.length > 0
          ? ` · Adapted ${eqAdapted.notes.length} step(s) for your equipment`
          : '';
      setNotice(
        result.notice
          ? `${result.engineUsed}: ${result.notice}${eqNote}`
          : `Ready via ${result.engineUsed}${eqNote}`
      );
      onSaveGenerated(eqAdapted.recipe);
      onOpenRecipe(eqAdapted.recipe, merged.servings);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        return;
      }
      const timedOut = isTimeoutError(err);
      setGenerationTimedOut(timedOut);
      setGenerationError(
        timedOut
          ? TIMEOUT_USER_MESSAGE
          : err instanceof Error
            ? err.message
            : 'Could not generate a verified recipe right now. Please tap Retry.'
      );
    } finally {
      if (generateAbortRef.current === controller) {
        setLoading(false);
      }
    }
  };

  const handleSendChat = async (retryText?: string, overrideEffort?: AIEffort) => {
    const trimmed = (retryText ?? chatInput).trim();
    if (!trimmed) return;

    chatAbortRef.current?.abort();
    const controller = new AbortController();
    chatAbortRef.current = controller;

    const effectiveEffort = overrideEffort ?? advanced.aiEffort;
    if (overrideEffort) {
      updateAdvanced({aiEffort: overrideEffort});
      onUpdateAiEffort?.(overrideEffort);
    }

    const baseMessages = retryText
      ? chatMessages.filter((m) => !m.isTimeout)
      : chatMessages;

    const nextHistory: ChatMessage[] = retryText
      ? baseMessages
      : [
          ...baseMessages,
          {
            id: `u-${Date.now()}`,
            role: 'user',
            text: trimmed,
            timestamp: new Date().toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}),
          },
        ];

    if (!retryText) {
      setChatInput('');
    }
    setChatMessages(nextHistory);
    setChatLoading(true);
    try {
      const data = await sendChefChat(
        nextHistory,
        lang.englishName,
        country.countryName,
        false,
        languageCode,
        effectiveEffort,
        controller.signal
      );
      if (controller.signal.aborted) return;
      setChatMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: data.reply,
          sources: data.sources,
          modelUsed: data.modelUsed,
          timestamp: new Date().toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}),
        },
      ]);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        return;
      }
      const timedOut = isTimeoutError(err);
      setChatMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          text: timedOut
            ? TIMEOUT_USER_MESSAGE
            : err instanceof Error
              ? err.message
              : 'Chef chat is offline right now — use Generate Recipe above for instant offline recipes.',
          timestamp: 'Now',
          retryText: trimmed,
          isTimeout: timedOut,
        },
      ]);
    } finally {
      if (chatAbortRef.current === controller) {
        setChatLoading(false);
      }
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-5 pt-2 sm:pt-6 pb-8">
      {/* === LAYER 1: CALM, SPACIOUS SIMPLE PROMPT MODE === */}
      <section className="flex flex-col items-center text-center space-y-2">
        <KitchenBot2D
          state={
            loading
              ? 'thinking'
              : listening || chatListening
                ? 'listening'
                : justHappy
                  ? 'happy'
                  : 'idle'
          }
          isTyping={promptText.trim().length > 0}
          size={94}
          reduceAnimations={reduceAnimations}
        />
        <h2 dir="auto" className="font-display text-3xl font-bold tracking-tight text-[#1F2937] sm:text-4xl">
          What are we cooking today?
        </h2>
        <p dir="auto" className="max-w-md text-sm text-[#5C6573]">
          Type or speak naturally in {lang.nativeName} or any mix of languages.
        </p>
      </section>

      {/* Large Rounded Prompt Box with Leading Mic/Camera + Trailing 44x44px Live Conversation <-> Enter Slot */}
      <section className="rounded-3xl bg-white border border-[#EFE6D5] shadow-sm transition-shadow focus-within:border-[#1B7A43] focus-within:ring-4 focus-within:ring-[#1B7A43]/10">
        <label htmlFor="simple-kitchen-prompt" className="sr-only">
          Describe what ingredients you have, craving, or budget
        </label>
        <textarea
          id="simple-kitchen-prompt"
          dir="auto"
          rows={3}
          value={promptText}
          onChange={(e) => setPromptText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && (promptText.trim().length > 0 || e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void handleGenerate();
            }
          }}
          placeholder={`I have eggs, rice, onion — spicy quick dinner under ${country.currencySymbol.trim()}500`}
          className="w-full resize-none rounded-t-3xl bg-transparent px-5 pt-5 pb-2 text-base leading-relaxed text-[#1F2937] placeholder:text-[#9CA3AF] focus:outline-none sm:text-[17px]"
        />

        <div className="flex items-center justify-between gap-2 px-3 pb-3 pt-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={togglePromptVoice}
              aria-label={listening ? 'Stop voice prompt' : 'Speak your recipe prompt'}
              title={`Speak in ${lang.nativeName}`}
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl transition active:scale-95 ${
                listening
                  ? 'bg-[#F58220] text-white ring-4 ring-[#F58220]/30'
                  : 'bg-[#FFF8EE] text-[#1B7A43] hover:bg-[#1B7A43]/10'
              }`}
            >
              {listening ? <MicOff className="h-5 w-5" aria-hidden="true" /> : <Mic className="h-5 w-5" aria-hidden="true" />}
            </button>
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                onOpenLiveChef();
              }}
              aria-label="Open Live Chef camera for fridge photo"
              title="Snap ingredients with Live Chef"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#FFF8EE] text-[#1B7A43] transition hover:bg-[#1B7A43]/10 active:scale-95"
            >
              <Camera className="h-5 w-5" aria-hidden="true" />
            </button>
            <span className="ms-1 truncate text-[11px] font-medium text-[#5C6573]">
              {country.flag} {country.currencyCode} · {lang.nativeName}
            </span>
          </div>

          {/* Fixed-size 44x44px circular trailing slot: Live Conversation <-> Enter/Send */}
          <div className="relative h-11 w-11 shrink-0 flex items-center justify-center">
            <AnimatePresence mode="wait" initial={false}>
              {promptText.trim().length === 0 ? (
                <motion.button
                  key="live-conversation-slot"
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    onOpenLiveChef();
                  }}
                  aria-label="Start Live Chef Conversation"
                  title="Start Live Chef Conversation"
                  initial={{scale: 0.75, opacity: 0}}
                  animate={{scale: 1, opacity: 1}}
                  exit={{scale: 0.75, opacity: 0}}
                  transition={{duration: reduceAnimations ? 0 : 0.14}}
                  className="flex h-11 w-11 items-center justify-center rounded-full bg-[#1B7A43]/12 text-[#1B7A43] border border-[#1B7A43]/25 transition hover:bg-[#1B7A43] hover:text-white active:scale-95"
                >
                  <svg
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M4 10v4" />
                    <path d="M8 7v10" />
                    <path d="M12 4v16" />
                    <path d="M16 7v10" />
                    <path d="M20 11v2" />
                    <circle cx="19.5" cy="5.5" r="1.5" fill="#F58220" stroke="none" />
                  </svg>
                </motion.button>
              ) : (
                <motion.button
                  key="enter-generate-slot"
                  type="button"
                  disabled={loading}
                  onClick={() => void handleGenerate()}
                  aria-label="Generate Recipe"
                  title="Generate Recipe (Enter)"
                  initial={{scale: 0.75, opacity: 0}}
                  animate={{scale: 1, opacity: 1}}
                  exit={{scale: 0.75, opacity: 0}}
                  transition={{duration: reduceAnimations ? 0 : 0.14}}
                  className="flex h-11 w-11 items-center justify-center rounded-full bg-[#1B7A43] text-white shadow-sm transition hover:bg-[#156336] disabled:opacity-60 active:scale-95"
                >
                  <ArrowUp className="h-5 w-5" aria-hidden="true" />
                </motion.button>
              )}
            </AnimatePresence>
          </div>
        </div>
      </section>

      {voiceNotice && (
        <p className="text-center text-xs font-medium text-[#B45309]">{voiceNotice}</p>
      )}

      {/* One Subtle Row of 5 Quick Inspiration Craving Chips */}
      <div
        className="flex gap-2 overflow-x-auto pb-1 sm:flex-wrap sm:justify-center"
        aria-label="Quick craving inspirations"
      >
        {INSPIRATION_CHIPS.map((chip) => {
          const active = activeCraving === chip;
          return (
            <button
              key={chip}
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setActiveCraving(active ? '' : chip);
              }}
              className={`shrink-0 whitespace-nowrap rounded-2xl border px-3.5 py-2.5 text-xs font-semibold transition active:scale-95 min-h-[40px] ${
                active
                  ? 'border-[#F58220] bg-[#F58220] text-white shadow-xs'
                  : 'border-[#EFE6D5] bg-white text-[#4B5563] hover:border-[#F58220]/60 hover:text-[#1F2937]'
              }`}
            >
              {chip}
            </button>
          );
        })}
      </div>

      {/* Primary Generate Recipe CTA (Spring Press + Bubbling Pot Loader) */}
      <motion.button
        type="button"
        disabled={loading}
        onClick={() => void handleGenerate()}
        whileTap={reduceAnimations ? undefined : {scale: 0.97}}
        transition={{type: 'spring', stiffness: 450, damping: 24}}
        className="flex w-full items-center justify-center gap-2.5 rounded-2xl bg-[#1B7A43] px-6 py-4 text-base font-bold text-white shadow-md transition-colors hover:bg-[#156336] disabled:opacity-75 min-h-[54px]"
      >
        {loading ? (
          <>
            <SimmeringPotScene size={28} reduceAnimations={reduceAnimations} />
            <span>{progressMessage}</span>
          </>
        ) : (
          <>
            <Sparkles className="h-5 w-5 text-[#FBBF24]" aria-hidden="true" />
            <span>{labels.generateRecipe}</span>
          </>
        )}
      </motion.button>

      {notice && !generationError && (
        <p className="text-center text-xs font-medium text-[#1B7A43]">{notice}</p>
      )}

      {generationError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-xs text-[#991B1B]"
        >
          <p className="flex-1 min-w-[200px] leading-relaxed font-medium">{generationError}</p>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {(generationTimedOut || advanced.aiEffort !== 'fast') && (
              <button
                type="button"
                onClick={() => void handleGenerate('fast')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#DC2626]/30 bg-white px-3 py-2 text-xs font-bold text-[#991B1B] transition hover:bg-[#FEE2E2]"
              >
                <span>Switch to Fast</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleGenerate()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#DC2626] px-3.5 py-2 text-xs font-bold text-white transition hover:bg-[#B91C1C]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          </div>
        </div>
      )}

      {/* Subtle Toggle Pill for Layer 2: Advanced Settings */}
      <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
        <button
          type="button"
          onClick={() => {
            triggerHaptic('light');
            setDrawerOpen((v) => !v);
          }}
          aria-expanded={drawerOpen}
          className={`inline-flex items-center gap-2 rounded-full border px-4 py-2.5 text-xs font-bold transition active:scale-95 min-h-[44px] ${
            drawerOpen
              ? 'border-[#1B7A43] bg-[#1B7A43]/10 text-[#1B7A43]'
              : 'border-[#EFE6D5] bg-white text-[#4B5563] hover:border-[#1B7A43]/60 hover:text-[#1F2937]'
          }`}
        >
          <Settings2 className="h-4 w-4 text-[#1B7A43]" aria-hidden="true" />
          <span>Advanced Settings (optional)</span>
          {activeCount > 0 && (
            <span className="rounded-full bg-[#F58220] px-2 py-0.5 text-[10px] font-bold text-white tabular-nums">
              {activeCount} active
            </span>
          )}
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform duration-200 ${drawerOpen ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>

        <button
          type="button"
          onClick={() => {
            triggerHaptic('light');
            setChatOpen((v) => !v);
          }}
          aria-expanded={chatOpen}
          className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2.5 text-xs font-bold transition active:scale-95 min-h-[44px] ${
            chatOpen
              ? 'border-[#1B7A43] bg-[#1B7A43]/10 text-[#1B7A43]'
              : 'border-[#EFE6D5] bg-white text-[#4B5563] hover:border-[#1B7A43]/60'
          }`}
        >
          <MessageSquare className="h-3.5 w-3.5 text-[#1B7A43]" aria-hidden="true" />
          <span>{labels.askChef}</span>
        </button>
      </div>

      {/* === LAYER 2: EXPANDABLE ADVANCED SETTINGS DRAWER (60 FPS GPU Accordion) === */}
      <AnimatePresence initial={false}>
        {drawerOpen && (
          <motion.section
            ref={drawerRef}
            key="advanced-settings-drawer"
            initial={reduceAnimations ? {opacity: 0} : {opacity: 0, y: -12, scale: 0.99}}
            animate={{opacity: 1, y: 0, scale: 1}}
            exit={reduceAnimations ? {opacity: 0} : {opacity: 0, y: -10, scale: 0.99}}
            transition={{duration: 0.22, ease: [0.22, 1, 0.36, 1]}}
            className="overflow-hidden rounded-3xl border border-[#EFE6D5] bg-white shadow-sm"
            aria-label="Advanced recipe settings"
          >
            {/* 1. Basics */}
            <DrawerAccordion
              id="basics"
              title="Basics"
              summary={`${advanced.servings} servings · ${country.currencyCode}${advanced.budgetCap ? ` max ${advanced.budgetCap}` : ''} · ${advanced.maxMinutes ? `${advanced.maxMinutes} min` : 'Any time'}`}
              open={openSection === 'basics'}
              onToggle={(id) => setOpenSection(openSection === id ? ('' as DrawerSectionId) : id)}
              reduceAnimations={reduceAnimations}
            >
              <div>
                <div className="flex items-center justify-between text-xs font-semibold text-[#1F2937]">
                  <label htmlFor="adv-servings">Servings</label>
                  <span className="tabular-nums font-bold text-[#1B7A43]">{advanced.servings}</span>
                </div>
                <input
                  id="adv-servings"
                  type="range"
                  min={1}
                  max={50}
                  value={advanced.servings}
                  onChange={(e) => updateAdvanced({servings: Number(e.target.value)})}
                  className="kitchen-slider mt-2 w-full"
                />
                <div className="mt-1 flex justify-between text-[10px] text-[#5C6573] tabular-nums">
                  <span>1</span>
                  <span>Smart spice scaling</span>
                  <span>50</span>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="adv-country" className="mb-1 block text-xs font-semibold text-[#5C6573]">
                    Country &amp; Currency
                  </label>
                  <select
                    id="adv-country"
                    value={countryCode}
                    onChange={(e) => onUpdateCountryCode(e.target.value)}
                    className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-3 py-2.5 text-xs font-semibold text-[#1F2937] focus:border-[#1B7A43] focus:outline-none min-h-[44px]"
                  >
                    {COUNTRIES.map((c) => (
                      <option key={c.countryCode} value={c.countryCode}>
                        {c.flag} {c.countryName} ({c.currencyCode})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="adv-budget" className="mb-1 block text-xs font-semibold text-[#5C6573]">
                    Budget Cap ({country.currencySymbol.trim()})
                  </label>
                  <input
                    id="adv-budget"
                    type="number"
                    min={0}
                    inputMode="decimal"
                    value={advanced.budgetCap}
                    onChange={(e) => updateAdvanced({budgetCap: e.target.value})}
                    placeholder={`e.g. ${country.budgetPresets[1] ?? 500}`}
                    className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-3 py-2.5 text-xs font-semibold text-[#1F2937] placeholder:text-[#9CA3AF] focus:border-[#1B7A43] focus:outline-none min-h-[44px] tabular-nums"
                  />
                </div>
              </div>

              <div>
                <p className="mb-1.5 text-xs font-semibold text-[#5C6573]">Max Cooking Time</p>
                <div className="flex flex-wrap gap-1.5">
                  {MAX_TIME_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => updateAdvanced({maxMinutes: opt.value})}
                      className={`rounded-xl px-3 py-2 text-xs font-semibold transition min-h-[40px] ${
                        advanced.maxMinutes === opt.value
                          ? 'bg-[#1B7A43] text-white'
                          : 'bg-[#FFF8EE] text-[#4B5563] border border-[#EFE6D5]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </DrawerAccordion>

            {/* 2. Cuisine & Style */}
            <DrawerAccordion
              id="cuisine"
              title="Cuisine & Style"
              summary={`${advanced.cuisine === 'All' ? 'All cuisines' : advanced.cuisine}${advanced.continent !== 'All' ? ` · ${advanced.continent}` : ''}${advanced.inventFusion ? ' · Fusion On' : ''}`}
              open={openSection === 'cuisine'}
              onToggle={(id) => setOpenSection(openSection === id ? ('' as DrawerSectionId) : id)}
              reduceAnimations={reduceAnimations}
            >
              <div>
                <p className="mb-1.5 text-xs font-semibold text-[#5C6573]">Cuisine</p>
                <div className="flex flex-wrap gap-1.5">
                  {CUISINE_OPTIONS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => updateAdvanced({cuisine: c})}
                      className={`rounded-xl px-3 py-2 text-xs font-semibold transition min-h-[40px] ${
                        advanced.cuisine === c
                          ? 'bg-[#1B7A43] text-white'
                          : 'bg-[#FFF8EE] text-[#4B5563] border border-[#EFE6D5]'
                      }`}
                    >
                      {c === 'All' ? labels.allCuisines : c}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <p className="mb-1.5 text-xs font-semibold text-[#5C6573]">Continental Region</p>
                <div className="flex flex-wrap gap-1.5">
                  {ADVANCED_CONTINENTS.map((ct) => (
                    <button
                      key={ct.id}
                      type="button"
                      onClick={() => updateAdvanced({continent: ct.id})}
                      className={`rounded-xl px-3 py-2 text-xs font-semibold transition min-h-[40px] ${
                        advanced.continent === ct.id
                          ? 'bg-[#B45309] text-white'
                          : 'bg-[#FFF8EE] text-[#4B5563] border border-[#EFE6D5]'
                      }`}
                    >
                      {ct.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t border-dashed border-[#EFE6D5] pt-3">
                <ToggleRow
                  id="adv-fusion-toggle"
                  label={labels.inventNewDish}
                  description="Blend global flavors creatively from your pantry."
                  checked={advanced.inventFusion}
                  onToggle={() => updateAdvanced({inventFusion: !advanced.inventFusion})}
                />
              </div>
            </DrawerAccordion>

            {/* 3. Ingredients & Health */}
            <DrawerAccordion
              id="health"
              title="Ingredients & Health"
              summary={`${advanced.mealGoal} · ${SPICE_INDEX_LABELS[advanced.spiceIndex]}${advanced.excludeAllergies.length ? ` · No ${advanced.excludeAllergies.join('/')}` : ''}`}
              open={openSection === 'health'}
              onToggle={(id) => setOpenSection(openSection === id ? ('' as DrawerSectionId) : id)}
              reduceAnimations={reduceAnimations}
            >
              <div>
                <p className="mb-1.5 text-xs font-semibold text-[#5C6573]">Include-Only Ingredients</p>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={includeDraft}
                    onChange={(e) => setIncludeDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addIncludeIngredient();
                      }
                    }}
                    placeholder="Add required ingredient..."
                    className="flex-1 min-w-0 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-3 py-2 text-xs text-[#1F2937] focus:border-[#1B7A43] focus:outline-none min-h-[44px]"
                  />
                  <button
                    type="button"
                    onClick={() => addIncludeIngredient()}
                    aria-label="Add include ingredient"
                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#1B7A43] text-white"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
                {advanced.includeIngredients.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {advanced.includeIngredients.map((item) => (
                      <button
                        key={item}
                        type="button"
                        onClick={() =>
                          updateAdvanced({
                            includeIngredients: advanced.includeIngredients.filter((x) => x !== item),
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-xl bg-[#1B7A43] px-3 py-1.5 text-xs font-semibold text-white min-h-[34px]"
                      >
                        <span>{item}</span>
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                )}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {QUICK_INCLUDE_SUGGESTIONS.filter(
                    (s) => !advanced.includeIngredients.some((i) => i.toLowerCase() === s.toLowerCase())
                  ).map((item) => (
                    <button
                      key={item}
                      type="button"
                      onClick={() => addIncludeIngredient(item)}
                      className="rounded-lg border border-[#EFE6D5] bg-[#FFF8EE] px-2.5 py-1.5 text-[11px] font-semibold text-[#4B5563] hover:border-[#1B7A43]"
                    >
                      + {item}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <p className="mb-1.5 text-xs font-semibold text-[#5C6573]">Exclude / Allergy Flags</p>
                <div className="flex flex-wrap gap-1.5">
                  {ADVANCED_ALLERGIES.map((al) => {
                    const active = advanced.excludeAllergies.includes(al.id);
                    return (
                      <button
                        key={al.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleAllergy(al.id)}
                        className={`rounded-xl border px-3 py-2 text-xs font-semibold transition min-h-[40px] ${
                          active
                            ? 'border-[#DC2626] bg-[#FEE2E2] text-[#991B1B]'
                            : 'border-[#EFE6D5] bg-[#FFF8EE] text-[#4B5563]'
                        }`}
                      >
                        No {al.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <p className="mb-1.5 text-xs font-semibold text-[#5C6573]">Meal Goal</p>
                <div className="flex flex-wrap gap-1.5">
                  {MEAL_GOALS.map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => updateAdvanced({mealGoal: g})}
                      className={`rounded-xl px-3 py-2 text-xs font-semibold transition min-h-[40px] ${
                        advanced.mealGoal === g
                          ? 'bg-[#F58220] text-white'
                          : 'bg-[#FFF8EE] text-[#4B5563] border border-[#EFE6D5]'
                      }`}
                    >
                      {g}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between text-xs font-semibold text-[#1F2937]">
                  <label htmlFor="adv-spice">Spice Level</label>
                  <span className="font-bold text-[#F58220]">
                    {SPICE_INDEX_LABELS[advanced.spiceIndex]}
                  </span>
                </div>
                <input
                  id="adv-spice"
                  type="range"
                  min={0}
                  max={2}
                  step={1}
                  value={advanced.spiceIndex}
                  onChange={(e) =>
                    updateAdvanced({spiceIndex: Number(e.target.value) as 0 | 1 | 2})
                  }
                  className="kitchen-slider mt-2 w-full"
                />
                <div className="mt-1 flex justify-between text-[10px] text-[#5C6573]">
                  <span>Kid-Mild</span>
                  <span>Medium</span>
                  <span>Sri Lankan Spicy</span>
                </div>
              </div>
            </DrawerAccordion>

            {/* 4. Equipment I Have */}
            <DrawerAccordion
              id="equipment"
              title="Equipment I Have"
              summary={`${equipment.length} selected${advanced.onePotOnly ? ' · One-Pot' : ''}${advanced.noOvenWorkaround ? ' · No Oven' : ''}`}
              open={openSection === 'equipment'}
              onToggle={(id) => setOpenSection(openSection === id ? ('' as DrawerSectionId) : id)}
              reduceAnimations={reduceAnimations}
            >
              <EquipmentSelector
                selected={equipment}
                onChange={onUpdateEquipment}
                compact
              />
              <div className="space-y-2 border-t border-dashed border-[#EFE6D5] pt-3">
                <ToggleRow
                  id="adv-one-pot"
                  label="One-Pot Only"
                  description="Rewrite workflow for a single pot or rice cooker."
                  checked={advanced.onePotOnly}
                  onToggle={() => updateAdvanced({onePotOnly: !advanced.onePotOnly})}
                />
                <ToggleRow
                  id="adv-no-oven"
                  label="No Oven Workaround"
                  description="Automatically switch baking steps to stovetop or steamer."
                  checked={advanced.noOvenWorkaround}
                  onToggle={() => updateAdvanced({noOvenWorkaround: !advanced.noOvenWorkaround})}
                />
              </div>
            </DrawerAccordion>

            {/* 5. AI & Output Controls */}
            <DrawerAccordion
              id="output"
              title="AI & Output Controls"
              summary={`${advanced.aiEffort === 'deep' ? 'Deep Chef' : advanced.aiEffort === 'balanced' ? 'Balanced' : 'Fast'} effort · ${lang.nativeName}`}
              open={openSection === 'output'}
              onToggle={(id) => setOpenSection(openSection === id ? ('' as DrawerSectionId) : id)}
              reduceAnimations={reduceAnimations}
            >
              <div>
                <p className="mb-2 flex items-center gap-1.5 text-xs font-bold text-[#1F2937]">
                  <Sparkles className="h-3.5 w-3.5 text-[#1B7A43]" aria-hidden="true" />
                  <span>AI Effort / Thinking Level</span>
                </p>
                <AIEffortSelector
                  value={advanced.aiEffort}
                  onChange={(val) => {
                    updateAdvanced({aiEffort: val});
                    onUpdateAiEffort?.(val);
                  }}
                  layoutId="kitchen-ai-drawer-effort"
                  reduceAnimations={reduceAnimations}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EFE6D5] pt-3">
                <div>
                  <p className="text-xs font-bold text-[#1F2937]">Output Language</p>
                  <p className="text-[11px] text-[#5C6573]">
                    {lang.nativeName} ({lang.englishName})
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onOpenLanguageModal}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#1B7A43] bg-[#1B7A43]/8 px-3.5 py-2 text-xs font-bold text-[#1B7A43] min-h-[42px]"
                >
                  <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Choose (150+)</span>
                </button>
              </div>

              <div>
                <p className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-[#1F2937]">
                  <Volume2 className="h-3.5 w-3.5 text-[#1B7A43]" aria-hidden="true" />
                  <span>Voice Persona</span>
                </p>
                <div className="flex gap-2">
                  {(['female', 'male', 'neutral'] as VoicePersona[]).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => onUpdateVoiceSettings({...voiceSettings, persona: p})}
                      className={`flex-1 rounded-xl px-3 py-2.5 text-xs font-bold capitalize transition min-h-[42px] ${
                        voiceSettings.persona === p
                          ? 'bg-[#1B7A43] text-white'
                          : 'bg-[#FFF8EE] text-[#4B5563] border border-[#EFE6D5]'
                      }`}
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t border-dashed border-[#EFE6D5] pt-3">
                <button
                  type="button"
                  onClick={handleResetAll}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#FEE2E2] bg-[#FEF2F2] px-4 py-2.5 text-xs font-bold text-[#DC2626] min-h-[44px]"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  <span>Reset All Settings</span>
                </button>
              </div>
            </DrawerAccordion>
          </motion.section>
        )}
      </AnimatePresence>

      {/* Optional Collapsible Chef Chat (stays hidden by default for a calm 3-second screen) */}
      <AnimatePresence initial={false}>
        {chatOpen && (
          <motion.aside
            key="chef-chat-drawer"
            initial={reduceAnimations ? {opacity: 0} : {opacity: 0, y: 10}}
            animate={{opacity: 1, y: 0}}
            exit={reduceAnimations ? {opacity: 0} : {opacity: 0, y: 8}}
            transition={{duration: 0.2}}
            className="flex flex-col overflow-hidden rounded-3xl border border-[#EFE6D5] bg-white shadow-sm"
          >
            <div className="flex items-center justify-between border-b border-[#EFE6D5] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-[#1B7A43]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-[#1F2937]">{labels.askChef}</h3>
              </div>
              <span className="rounded-lg bg-[#FFF8EE] px-2.5 py-1 text-[11px] font-semibold text-[#1B7A43]">
                {lang.nativeName}
              </span>
            </div>

            <div className="max-h-80 min-h-[180px] space-y-3 overflow-y-auto px-5 py-4">
              {chatMessages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[88%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                      msg.role === 'user'
                        ? 'bg-[#1B7A43] text-white'
                        : 'bg-[#FFF8EE] text-[#1F2937]'
                    }`}
                  >
                    <p>{msg.text}</p>
                    {msg.retryText && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleSendChat(msg.retryText)}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#1B7A43] px-2.5 py-1 text-xs font-bold text-white transition hover:bg-[#156336]"
                        >
                          <RotateCcw className="h-3 w-3" aria-hidden="true" />
                          <span>Retry</span>
                        </button>
                        {(msg.isTimeout || advanced.aiEffort !== 'fast') && (
                          <button
                            type="button"
                            onClick={() => void handleSendChat(msg.retryText, 'fast')}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#1B7A43]/30 bg-white px-2.5 py-1 text-xs font-bold text-[#1B7A43] transition hover:bg-[#ECFDF5]"
                          >
                            <span>Switch to Fast</span>
                          </button>
                        )}
                      </div>
                    )}
                    {msg.sources && msg.sources.length > 0 && (
                      <div className="mt-2 space-y-1 border-t border-[#EFE6D5] pt-2 text-[11px]">
                        {msg.sources.map((src, i) => (
                          <a
                            key={i}
                            href={src.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block truncate font-semibold text-[#1B7A43] hover:underline"
                          >
                            {src.title || src.url}
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                  <span className="mt-1 text-[10px] text-[#5C6573]">
                    {msg.timestamp}
                    {msg.modelUsed ? ` · ${msg.modelUsed}` : ''}
                  </span>
                </div>
              ))}
              {chatLoading && <p className="text-xs font-medium text-[#5C6573]">Chef is thinking...</p>}
            </div>

            <div className="flex gap-2 border-t border-[#EFE6D5] bg-[#FFFDF9] p-3">
              <button
                type="button"
                onClick={toggleChatVoice}
                aria-label={chatListening ? 'Stop voice chat input' : 'Speak mixed-language message'}
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition ${
                  chatListening
                    ? 'bg-[#F58220] text-white ring-4 ring-[#F58220]/30'
                    : 'border border-[#EFE6D5] bg-[#FFF8EE] text-[#1B7A43]'
                }`}
              >
                {chatListening ? <MicOff className="h-4 w-4" aria-hidden="true" /> : <Mic className="h-4 w-4" aria-hidden="true" />}
              </button>
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSendChat();
                }}
                placeholder="Ask a quick swap or timing cue..."
                aria-label="Ask Kitchen Chef"
                className="flex-1 min-w-0 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-3.5 py-2.5 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none min-h-[44px]"
              />
              <button
                type="button"
                disabled={chatLoading || !chatInput.trim()}
                onClick={() => void handleSendChat()}
                aria-label="Send message to Kitchen Chef"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#1B7A43] text-white disabled:opacity-40"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>
    </div>
  );
}
