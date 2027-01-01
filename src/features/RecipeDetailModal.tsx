import {useEffect, useMemo, useRef, useState} from 'react';
import {AnimatePresence, motion} from 'framer-motion';
import {
  AlertTriangle,
  ArrowLeftRight,
  Bookmark,
  Bot,
  CalendarDays,
  Check,
  ChefHat,
  Clock,
  Copy,
  ExternalLink,
  Flag,
  Flame,
  ImagePlus,
  Info,
  Loader2,
  MessageSquarePlus,
  Mic,
  MicOff,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShoppingCart,
  Sparkles,
  Thermometer,
  Volume2,
  WifiOff,
  X,
} from 'lucide-react';
import {RisingCakeOvenScene} from '../components/CookingAnimations';
import {EquipmentSelector} from '../components/EquipmentSelector';
import {KitchenBot2D} from '../components/KitchenBot2D';
import {RecipeVisual} from '../components/RecipeVisual';
import {getLanguageEntry} from '../data/languages';
import {NearbyStoresSheet} from '../components/NearbyStoresSheet';
import {generateRecipeFoodPhoto} from '../services/cloudImageService';
import {adaptRecipeForEquipment} from '../services/equipmentService';
import {buildAgentHandoffPrompt} from '../services/mcpManifest';
import {
  lookupIngredientNutritionOFF,
  type OpenFoodFactsNutrition,
} from '../services/openFoodFactsService';
import {
  calculateRecipeCost,
  calculateSwapDelta,
  formatCurrency,
} from '../services/pricingMath';
import {customizeRecipeSmart} from '../services/recipeCustomizer';
import {reportWrongRecipe, runLiveWebRecipeSearch} from '../services/recipeDb';
import {isValidNonNegativePriceNumber} from '../utils/formSecurity';
import {translateAndSpeak} from '../services/translationService';
import {get3VideoTutorials} from '../services/videoLinks';
import {
  startVoiceListening,
  stopBrowserTTS,
  type VoiceListenSession,
} from '../services/voiceService';
import {openExternalLink, triggerHaptic} from '../platform/capacitorBridge';
import type {
  AIEffort,
  EquipmentId,
  Recipe,
  SubstitutionOption,
  UILabels,
  VoiceSettings,
} from '../types/kitchen';

const CUSTOMIZE_CHIPS = [
  'Make it less spicy for kids',
  "I don't have coconut milk",
  'Cook it in one pot / rice cooker',
  'Scale for 5 people',
] as const;

const AGENT_PROVIDERS = ['Claude', 'Gemini', 'ChatGPT', 'Grok'] as const;

interface RecipeDetailModalProps {
  recipe: Recipe;
  labels: UILabels;
  languageCode: string;
  countryCode: string;
  customPrices: Record<string, number>;
  initialServings?: number;
  equipment: EquipmentId[];
  onUpdateEquipment: (next: EquipmentId[]) => void;
  voiceSettings?: VoiceSettings;
  aiEffort?: AIEffort;
  mcpWorkerUrl?: string;
  isOnline: boolean;
  isSaved: boolean;
  verifiedCount: number;
  reduceAnimations: boolean;
  onUpdateCustomPrice: (ingredientId: string, price: number) => void;
  onUpdateRecipePhoto?: (recipeId: string, imageUrl: string) => void;
  onToggleSave: (recipe: Recipe) => void;
  onConfirmTasty: (recipe: Recipe) => void;
  onAddToShoppingList?: (recipe: Recipe, servings: number) => void;
  onQuickPlanMeal?: (recipe: Recipe, servings: number) => void;
  onStartCookMode: (recipe: Recipe, servings: number, swaps: Record<string, SubstitutionOption>) => void;
  onClose: () => void;
}

function balanceLabel(level: 'balanced' | 'moderate' | 'rich'): {text: string; cls: string} {
  if (level === 'balanced') return {text: 'Balanced', cls: 'text-[#15803D]'};
  if (level === 'moderate') return {text: 'Moderate', cls: 'text-[#B45309]'};
  return {text: 'Rich', cls: 'text-[#DC2626]'};
}

export function RecipeDetailModal({
  recipe,
  labels,
  languageCode,
  countryCode,
  customPrices,
  initialServings,
  equipment,
  onUpdateEquipment,
  voiceSettings,
  aiEffort,
  mcpWorkerUrl: _mcpWorkerUrl,
  isOnline,
  isSaved,
  verifiedCount,
  reduceAnimations,
  onUpdateCustomPrice,
  onUpdateRecipePhoto,
  onToggleSave,
  onConfirmTasty,
  onAddToShoppingList,
  onQuickPlanMeal,
  onStartCookMode,
  onClose,
}: RecipeDetailModalProps) {
  const [workingRecipe, setWorkingRecipe] = useState<Recipe>(recipe);
  const [customHistory, setCustomHistory] = useState<Array<{recipe: Recipe; servings: number}>>([]);
  const [customSummary, setCustomSummary] = useState<string | null>(null);
  const [customDrawerOpen, setCustomDrawerOpen] = useState(false);
  const [customInput, setCustomInput] = useState('');
  const [customizing, setCustomizing] = useState(false);
  const [customListening, setCustomListening] = useState(false);
  const customVoiceRef = useRef<VoiceListenSession | null>(null);

  const [agentPanelOpen, setAgentPanelOpen] = useState(false);
  const [agentCopied, setAgentCopied] = useState<string | null>(null);
  const [translatingKey, setTranslatingKey] = useState<string | null>(null);
  const [translateNotice, setTranslateNotice] = useState<string | null>(null);

  const [servings, setServings] = useState(initialServings ?? recipe.baseServings);
  const [activeSwaps, setActiveSwaps] = useState<Record<string, SubstitutionOption>>({});
  const [nearbySheetOpen, setNearbySheetOpen] = useState(false);
  const [nearbyCategory, setNearbyCategory] = useState<'ingredients' | 'equipment' | 'all'>('all');
  const [expandedSwapId, setExpandedSwapId] = useState<string | null>(null);
  const [editingPriceId, setEditingPriceId] = useState<string | null>(null);
  const [draftPrice, setDraftPrice] = useState('');
  const [priceError, setPriceError] = useState<string | null>(null);
  const [justVerified, setJustVerified] = useState(false);
  const [showNoOven, setShowNoOven] = useState(false);
  const [generatingPhoto, setGeneratingPhoto] = useState(false);
  const [photoStatus, setPhotoStatus] = useState<string | null>(null);
  const [offLoadingId, setOffLoadingId] = useState<string | null>(null);
  const [offResults, setOffResults] = useState<Record<string, OpenFoodFactsNutrition | 'none'>>({});
  const [recheckingWeb, setRecheckingWeb] = useState(false);
  const [webCheckMsg, setWebCheckMsg] = useState<string | null>(null);
  const [reportedWrong, setReportedWrong] = useState(false);
  const [reportingWrong, setReportingWrong] = useState(false);

  useEffect(() => {
    setWorkingRecipe(recipe);
    setServings(initialServings ?? recipe.baseServings);
    setCustomHistory([]);
    setCustomSummary(null);
    setWebCheckMsg(null);
    setReportedWrong(false);
  }, [recipe.id, initialServings]);

  useEffect(() => {
    setWorkingRecipe((prev) =>
      prev.id === recipe.id ? {...prev, imageUrl: recipe.imageUrl, hasGeneratedPhoto: recipe.hasGeneratedPhoto} : prev
    );
  }, [recipe.imageUrl, recipe.hasGeneratedPhoto, recipe.id]);

  useEffect(() => {
    return () => {
      customVoiceRef.current?.stop();
      stopBrowserTTS();
    };
  }, []);

  const langEntry = getLanguageEntry(languageCode);
  const hasCustomChanges = customHistory.length > 0;

  const canGeneratePhoto =
    Boolean(onUpdateRecipePhoto) &&
    !recipe.hasGeneratedPhoto &&
    (recipe.verifiedSource === 'ai-generated' || !recipe.imageUrl);

  const handleGeneratePhoto = async () => {
    if (generatingPhoto) return;
    setGeneratingPhoto(true);
    setPhotoStatus(null);
    triggerHaptic('medium');
    try {
      const result = await generateRecipeFoodPhoto({
        recipeId: recipe.id,
        title: recipe.title,
        cuisine: recipe.cuisine,
        description: recipe.description,
      });
      onUpdateRecipePhoto?.(recipe.id, result.imageUrl);
      setPhotoStatus(result.message ?? 'Food photo updated.');
    } finally {
      setGeneratingPhoto(false);
    }
  };

  const handleLookupOFF = async (ingredientId: string, ingredientName: string) => {
    if (offLoadingId === ingredientId) return;
    if (offResults[ingredientId]) {
      setOffResults((prev) => {
        const next = {...prev};
        delete next[ingredientId];
        return next;
      });
      return;
    }
    setOffLoadingId(ingredientId);
    try {
      const data = await lookupIngredientNutritionOFF(ingredientName);
      setOffResults((prev) => ({...prev, [ingredientId]: data ?? 'none'}));
    } finally {
      setOffLoadingId(null);
    }
  };

  const handleRecheckFromWeb = async () => {
    if (recheckingWeb || !isOnline) return;
    setRecheckingWeb(true);
    setWebCheckMsg(null);
    triggerHaptic('light');
    try {
      const data = await runLiveWebRecipeSearch(workingRecipe.title);
      if (!data || (data.meals.length === 0 && data.snippets.length === 0)) {
        setWebCheckMsg('No additional live web references found for this dish right now.');
        return;
      }
      const newRefs = [
        ...data.meals.slice(0, 2).map((m) => ({
          title: `TheMealDB: ${m.title}`,
          url: m.sourceUrl,
          source: 'themealdb' as const,
        })),
        ...data.snippets.slice(0, 3).map((s) => ({
          title: s.title,
          url: s.url,
          source: (s.source === 'wikipedia' || s.source === 'wikibooks' || s.source === 'themealdb'
            ? s.source
            : 'web') as 'wikipedia' | 'wikibooks' | 'themealdb' | 'web',
        })),
      ];
      setWorkingRecipe((prev) => ({
        ...prev,
        confidenceBadge: 'Web Grounded',
        sourceRefs: [
          ...newRefs,
          ...(prev.sourceRefs ?? []).filter((r) => !newRefs.some((n) => n.url === r.url)),
        ].slice(0, 5),
      }));
      setWebCheckMsg(
        `Verified against ${data.meals.length} meal source(s) & ${data.snippets.length} web snippet(s).`
      );
    } finally {
      setRecheckingWeb(false);
    }
  };

  const handleReportWrong = async () => {
    if (reportingWrong || reportedWrong) return;
    setReportingWrong(true);
    triggerHaptic('light');
    try {
      const ok = await reportWrongRecipe({
        recipeId: workingRecipe.id,
        title: workingRecipe.title,
        reason: 'User flagged ingredients or steps as inaccurate from Recipe Detail.',
      });
      setReportedWrong(true);
      setWebCheckMsg(
        ok
          ? 'Thanks! Report saved to SQLite so this recipe can be reviewed.'
          : 'Report noted locally for review.'
      );
    } finally {
      setReportingWrong(false);
    }
  };

  const displayTitle = workingRecipe.localizedTitles?.[languageCode] ?? workingRecipe.title;

  const equipmentAdapted = useMemo(
    () => adaptRecipeForEquipment(workingRecipe, equipment),
    [workingRecipe, equipment]
  );

  const pricing = useMemo(
    () => calculateRecipeCost(workingRecipe, servings, countryCode, activeSwaps, customPrices),
    [workingRecipe, servings, countryCode, activeSwaps, customPrices]
  );

  const tutorials = useMemo(
    () =>
      get3VideoTutorials(
        workingRecipe.id,
        workingRecipe.title,
        displayTitle,
        languageCode,
        (workingRecipe.videoTutorials ?? []).find((v) => v.embedYoutubeId)?.embedYoutubeId
      ),
    [workingRecipe.id, workingRecipe.title, displayTitle, languageCode, workingRecipe.videoTutorials]
  );

  const handleTranslateSpeak = async (key: string, text: string) => {
    setTranslatingKey(key);
    setTranslateNotice(null);
    try {
      const res = await translateAndSpeak({
        text,
        targetLangCode: languageCode,
        targetLangName: langEntry.englishName,
        voiceSettings,
      });
      setTranslateNotice(
        res.source === 'original-fallback'
          ? `Speaking original text (${langEntry.nativeName} translation offline)`
          : `Translated & speaking in ${langEntry.nativeName}`
      );
    } finally {
      setTranslatingKey(null);
    }
  };

  const handleApplyCustomization = async (override?: string) => {
    const req = (override ?? customInput).trim();
    if (!req || customizing) return;
    setCustomizing(true);
    setCustomInput('');
    triggerHaptic('medium');
    try {
      const result = await customizeRecipeSmart({
        recipe: workingRecipe,
        instruction: req,
        availableEquipment: equipment,
        languageCode,
        languageName: langEntry.englishName,
        aiEffort,
      });
      setCustomHistory((prev) => [...prev, {recipe: workingRecipe, servings}]);
      setWorkingRecipe(result.recipe);
      if (result.newServings) setServings(result.newServings);
      setCustomSummary(result.summary);
    } finally {
      setCustomizing(false);
    }
  };

  const handleUndoCustomization = () => {
    setCustomHistory((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setWorkingRecipe(last.recipe);
      setServings(last.servings);
      setCustomSummary(prev.length > 1 ? 'Reverted last customization.' : null);
      return prev.slice(0, -1);
    });
  };

  const handleResetOriginal = () => {
    setWorkingRecipe(recipe);
    setServings(recipe.baseServings);
    setCustomHistory([]);
    setCustomSummary(null);
    setActiveSwaps({});
  };

  const toggleCustomVoice = () => {
    if (customListening) {
      customVoiceRef.current?.stop();
      setCustomListening(false);
      return;
    }
    const session = startVoiceListening({
      languageCode,
      onTranscript: (text, isFinal) => {
        setCustomInput(text);
        if (isFinal && text.trim()) {
          setCustomListening(false);
          void handleApplyCustomization(text);
        }
      },
      onUnsupported: () => {
        setCustomSummary('Voice recognition unavailable in this browser — type your tweak below.');
      },
      onError: () => setCustomListening(false),
      onEnd: () => setCustomListening(false),
    });
    if (session) {
      customVoiceRef.current = session;
      setCustomListening(true);
    }
  };

  const handleCopyAgentPrompt = async (agent: (typeof AGENT_PROVIDERS)[number]) => {
    const prompt = buildAgentHandoffPrompt({
      agent,
      recipe: workingRecipe,
      equipment,
      countryCode,
      languageName: langEntry.englishName,
    });
    try {
      await navigator.clipboard.writeText(prompt);
      setAgentCopied(`Copied ${agent} prompt with recipe, equipment & currency!`);
      window.setTimeout(() => setAgentCopied(null), 3200);
    } catch {
      setAgentCopied(`Ready for ${agent} — copy from Settings > MCP & AI Agents.`);
    }
  };

  const handleSavePrice = (ingId: string) => {
    if (!isValidNonNegativePriceNumber(draftPrice)) {
      const parsed = Number(draftPrice);
      setPriceError(
        Number.isFinite(parsed) && parsed < 0
          ? 'Price cannot be negative.'
          : 'Enter a valid non-negative price.'
      );
      return;
    }
    setPriceError(null);
    onUpdateCustomPrice(ingId, Number(draftPrice));
    setEditingPriceId(null);
    setDraftPrice('');
  };

  const handleConfirm = () => {
    triggerHaptic('success');
    setJustVerified(true);
    onConfirmTasty(workingRecipe);
  };

  const oilInfo = balanceLabel(workingRecipe.nutrition?.oilLevel ?? 'balanced');
  const sugarInfo = balanceLabel(workingRecipe.nutrition?.sugarLevel ?? 'balanced');

  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      initial={{opacity: 0}}
      animate={{opacity: 1}}
      exit={{opacity: 0}}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={displayTitle}
    >
      <motion.div
        className="relative flex max-h-[94vh] w-full flex-col overflow-hidden rounded-t-3xl bg-[#FFF8EE] shadow-2xl sm:max-w-3xl sm:rounded-3xl border border-[#EFE6D5]"
        initial={reduceAnimations ? {opacity: 0} : {y: 36, opacity: 0.95}}
        animate={{y: 0, opacity: 1}}
        exit={reduceAnimations ? {opacity: 0} : {y: 36, opacity: 0}}
        transition={{type: 'spring', stiffness: 320, damping: 32}}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto pb-28">
          {/* Hero Visual */}
          <div className="relative h-56 w-full sm:h-64">
            <RecipeVisual recipe={recipe} className="h-full w-full" hideLabel priority />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent" />

            <div className="absolute top-4 end-4 flex items-center gap-2 pt-safe">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  onToggleSave(recipe);
                }}
                aria-label={isSaved ? 'Remove bookmark' : 'Save recipe'}
                className="flex h-11 w-11 items-center justify-center rounded-full bg-white/95 text-[#1F2937] shadow-md transition active:scale-95"
              >
                <Bookmark
                  className={`h-5 w-5 ${isSaved ? 'fill-[#1B7A43] text-[#1B7A43]' : 'text-[#1F2937]'}`}
                />
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close recipe details"
                className="flex h-11 w-11 items-center justify-center rounded-full bg-white/95 text-[#1F2937] shadow-md transition active:scale-95"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="absolute bottom-4 start-5 end-5 text-white">
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-white/90">
                <span>
                  {recipe.regionLabel || recipe.continent || recipe.cuisine} · {recipe.difficulty} · {recipe.prepMinutes + recipe.cookMinutes} min ·{' '}
                  <span className="tabular-nums">{verifiedCount} verified</span>
                </span>
                {recipe.engineUsed && (
                  <span className="rounded-md bg-white/20 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-white backdrop-blur-sm">
                    {recipe.engineUsed}
                  </span>
                )}
              </div>
              <h2 className="mt-1 text-2xl font-bold leading-tight sm:text-3xl">
                {displayTitle}
              </h2>
            </div>
          </div>

          <div className="space-y-7 px-5 py-5 sm:px-7">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <p className="flex-1 text-sm leading-relaxed text-[#4B5563] min-w-[220px]">
                {workingRecipe.description}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void handleTranslateSpeak('hero', `${displayTitle}. ${workingRecipe.description}`)
                  }
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[#1B7A43]/30 bg-white px-3 py-2 text-xs font-bold text-[#1B7A43] transition hover:border-[#1B7A43] min-h-[38px]"
                >
                  <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{translatingKey === 'hero' ? 'Translating...' : 'Translate & Speak'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAgentPanelOpen((v) => !v)}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition min-h-[38px] ${
                    agentPanelOpen
                      ? 'border-[#1B7A43] bg-[#1B7A43] text-white'
                      : 'border-[#EFE6D5] bg-white text-[#1F2937] hover:border-[#1B7A43]'
                  }`}
                >
                  <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Connect Agent</span>
                </button>
                {canGeneratePhoto && (
                  <button
                    type="button"
                    disabled={generatingPhoto}
                    onClick={() => void handleGeneratePhoto()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[#1B7A43]/30 bg-white px-3.5 py-2 text-xs font-bold text-[#1B7A43] transition hover:border-[#1B7A43] hover:bg-[#1B7A43]/5 disabled:opacity-60 min-h-[38px]"
                  >
                    {generatingPhoto ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{generatingPhoto ? 'Generating...' : 'Generate Food Photo'}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={recheckingWeb || !isOnline}
                  onClick={() => void handleRecheckFromWeb()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2 text-xs font-bold text-[#1E40AF] transition hover:border-[#1E40AF] disabled:opacity-50 min-h-[38px]"
                >
                  {recheckingWeb ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{recheckingWeb ? 'Checking...' : 'Re-check from Web'}</span>
                </button>
                <button
                  type="button"
                  disabled={reportingWrong || reportedWrong}
                  onClick={() => void handleReportWrong()}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition min-h-[38px] ${
                    reportedWrong
                      ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
                      : 'border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C] hover:border-[#DC2626]'
                  }`}
                >
                  <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{reportedWrong ? 'Reported' : 'Report Wrong Recipe'}</span>
                </button>
              </div>
            </div>
            {translateNotice && (
              <p className="-mt-4 text-[11px] font-medium text-[#1B7A43]">{translateNotice}</p>
            )}
            {photoStatus && (
              <p className="-mt-4 text-[11px] font-medium text-[#15803D]">{photoStatus}</p>
            )}
            {webCheckMsg && (
              <p className="-mt-4 text-[11px] font-medium text-[#1E40AF]">{webCheckMsg}</p>
            )}

            {(workingRecipe.confidenceBadge ||
              workingRecipe.heatLevel ||
              workingRecipe.sourceUrl ||
              (workingRecipe.sourceRefs && workingRecipe.sourceRefs.length > 0)) && (
              <div className="-mt-4 flex flex-wrap items-center gap-2 text-[11px]">
                {workingRecipe.confidenceBadge && (
                  <span
                    className={`rounded-md border px-2 py-0.5 font-bold ${
                      workingRecipe.confidenceBadge === 'Verified Local DB'
                        ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
                        : workingRecipe.confidenceBadge === 'Web Grounded'
                          ? 'border-[#BFDBFE] bg-[#EFF6FF] text-[#1E40AF]'
                          : 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]'
                    }`}
                  >
                    {workingRecipe.confidenceBadge}
                  </span>
                )}
                {workingRecipe.heatLevel && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-[#EFE6D5] bg-white px-2 py-0.5 font-semibold text-[#4B5563]">
                    <Flame className="h-3 w-3 text-[#F58220]" aria-hidden="true" />
                    Heat: {workingRecipe.heatLevel}
                  </span>
                )}
                {(workingRecipe.sourceRefs && workingRecipe.sourceRefs.length > 0
                  ? workingRecipe.sourceRefs
                  : workingRecipe.sourceUrl
                    ? [{title: 'Source Reference', url: workingRecipe.sourceUrl, source: 'web'}]
                    : []
                )
                  .filter((ref) => /^https?:\/\//i.test(ref.url))
                  .slice(0, 3)
                  .map((ref, idx) => (
                    <button
                      key={`${ref.url}-${idx}`}
                      type="button"
                      onClick={() => openExternalLink(ref.url)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#EFE6D5] bg-white px-2 py-0.5 font-semibold text-[#1B7A43] hover:border-[#1B7A43]"
                    >
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      <span className="max-w-[160px] truncate">{ref.title}</span>
                    </button>
                  ))}
              </div>
            )}

            {/* Quick 1-Tap AI Agent Handoff */}
            <AnimatePresence initial={false}>
              {agentPanelOpen && (
                <motion.div
                  initial={reduceAnimations ? {opacity: 0} : {opacity: 0, y: -6}}
                  animate={{opacity: 1, y: 0}}
                  exit={reduceAnimations ? {opacity: 0} : {opacity: 0, y: -6}}
                  className="-mt-3 rounded-2xl border border-[#1B7A43]/30 bg-white p-4 space-y-2.5"
                >
                  <p className="text-xs font-bold text-[#1F2937]">
                    1-Tap Prompt Handoff — copy this recipe, your equipment &amp; local currency
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {AGENT_PROVIDERS.map((agent) => (
                      <button
                        key={agent}
                        type="button"
                        onClick={() => void handleCopyAgentPrompt(agent)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-3 py-2 text-xs font-bold text-[#1F2937] hover:border-[#1B7A43] min-h-[36px]"
                      >
                        <Copy className="h-3.5 w-3.5 text-[#1B7A43]" aria-hidden="true" />
                        <span>{agent}</span>
                      </button>
                    ))}
                  </div>
                  {agentCopied && <p className="text-[11px] font-semibold text-[#15803D]">{agentCopied}</p>}
                </motion.div>
              )}
            </AnimatePresence>

            {/* In-Place Customization Banner & Undo/Reset */}
            {(hasCustomChanges || customSummary) && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#1B7A43]/30 bg-[#1B7A43]/8 px-4 py-3 text-xs">
                <p className="font-semibold text-[#1F2937] flex-1 min-w-[180px]">
                  {customSummary || 'Custom recipe updates applied in place.'}
                </p>
                <div className="flex items-center gap-2">
                  {hasCustomChanges && (
                    <>
                      <button
                        type="button"
                        onClick={handleUndoCustomization}
                        className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 font-bold text-[#1F2937] border border-[#EFE6D5]"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        <span>Undo</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleResetOriginal}
                        className="rounded-lg bg-white px-2.5 py-1.5 font-bold text-[#B45309] border border-[#FDE68A]"
                      >
                        Reset to Original
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* Equipment Selector inside Recipe */}
            <section className="rounded-2xl bg-white p-4 border border-[#EFE6D5] space-y-2.5">
              <EquipmentSelector
                selected={equipment}
                onChange={onUpdateEquipment}
                compact
              />
              {equipmentAdapted.notes.length > 0 && (
                <div className="rounded-xl bg-[#FFFBEB] p-3 border border-[#FDE68A] text-xs text-[#78350F] space-y-1">
                  <p className="font-bold">
                    Adapted {equipmentAdapted.notes.length} step(s) for missing equipment:
                  </p>
                  {equipmentAdapted.notes.map((n, i) => (
                    <p key={i}>
                      Step {n.stepIndex}: No {n.missingLabel} → <strong>{n.workaroundLabel}</strong>
                    </p>
                  ))}
                </div>
              )}
              <div className="pt-2 border-t border-[#EFE6D5] flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setNearbyCategory('equipment');
                    setNearbySheetOpen(true);
                  }}
                  className="text-xs font-bold text-[#1B7A43] hover:underline flex items-center gap-1"
                >
                  📍 Find Equipment Nearby
                </button>
              </div>
            </section>

            {/* Safety Alert if poultry/meat */}
            {recipe.safetyAlerts && recipe.safetyAlerts.length > 0 && (
              <div className="flex items-start gap-3 rounded-2xl bg-[#FFFBEB] p-4 border border-[#FDE68A]">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#B45309]" aria-hidden="true" />
                <div className="text-xs leading-relaxed text-[#78350F]">
                  <p className="font-semibold">Kitchen Safety Note</p>
                  <p className="mt-0.5">{recipe.safetyAlerts.join(' ')}</p>
                </div>
              </div>
            )}

            {/* Required Equipment & Key Chef Tip / Mistake to Avoid */}
            {((workingRecipe.equipment && workingRecipe.equipment.length > 0) ||
              (workingRecipe.chefTips && workingRecipe.chefTips.length > 0)) && (
              <section className="rounded-2xl bg-white p-4 border border-[#EFE6D5] space-y-3">
                {workingRecipe.equipment && workingRecipe.equipment.length > 0 && (
                  <div>
                    <p className="text-xs font-bold text-[#1F2937] mb-1.5">Tools &amp; Equipment Needed</p>
                    <div className="flex flex-wrap gap-1.5">
                      {workingRecipe.equipment.map((eq, idx) => (
                        <span
                          key={`${eq}-${idx}`}
                          className="rounded-lg border border-[#EFE6D5] bg-[#FFF8EE] px-2.5 py-1 text-[11px] font-semibold text-[#4B5563]"
                        >
                          {eq}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {workingRecipe.chefTips && workingRecipe.chefTips.length > 0 && (
                  <div className="rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] p-3 text-xs text-[#065F46] space-y-1">
                    <p className="font-bold">Chef Tip &amp; Key Mistake to Avoid</p>
                    {workingRecipe.chefTips.map((tip, idx) => (
                      <p key={idx} className="leading-relaxed">
                        • {tip}
                      </p>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* Baking Tips & No-Oven Workaround */}
            {recipe.bakingTips && (
              <section className="rounded-2xl bg-white p-5 border border-[#EFE6D5] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <RisingCakeOvenScene size={46} reduceAnimations={reduceAnimations} />
                    <div>
                      <h3 className="text-base font-bold text-[#1F2937]">Baking Tips & Oven Guide</h3>
                      <p className="text-xs text-[#5C6573]">
                        Pan: {recipe.bakingTips.panSize} ·{' '}
                        <span className="inline-flex items-center gap-1 font-semibold text-[#B45309]">
                          <Thermometer className="h-3.5 w-3.5" aria-hidden="true" />
                          {recipe.bakingTips.ovenTempC > 0
                            ? `${recipe.bakingTips.ovenTempC}°C / ${recipe.bakingTips.ovenTempF}°F`
                            : 'No Oven Required'}
                        </span>
                      </p>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
                  <div className="rounded-xl bg-[#FFF8EE] p-3 border border-[#EFE6D5]">
                    <p className="font-bold text-[#1F2937]">Batter Consistency</p>
                    <p className="mt-1 text-[#4B5563] leading-relaxed">{recipe.bakingTips.batterConsistency}</p>
                  </div>
                  <div className="rounded-xl bg-[#FFF8EE] p-3 border border-[#EFE6D5]">
                    <p className="font-bold text-[#1F2937]">Toothpick Doneness Test</p>
                    <p className="mt-1 text-[#4B5563] leading-relaxed">{recipe.bakingTips.toothpickTest}</p>
                  </div>
                </div>

                <div className="border-t border-dashed border-[#EFE6D5] pt-3">
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      setShowNoOven((v) => !v);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-4 py-3 text-xs font-bold transition min-h-[44px] ${
                      showNoOven
                        ? 'bg-[#F58220] text-white'
                        : 'bg-[#FFFBEB] text-[#92400E] border border-[#FDE68A] hover:bg-[#FEF3C7]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 text-start">
                      <Flame className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>No Oven? Stovetop / Steamer / Pressure Cooker Workaround</span>
                    </span>
                    <span className="shrink-0">{showNoOven ? 'Hide' : 'Show'}</span>
                  </button>

                  <AnimatePresence initial={false}>
                    {showNoOven && (
                      <motion.div
                        initial={reduceAnimations ? {opacity: 0} : {opacity: 0, y: -6}}
                        animate={{opacity: 1, y: 0}}
                        exit={reduceAnimations ? {opacity: 0} : {opacity: 0, y: -6}}
                        className="mt-3 rounded-xl bg-[#FFF8EE] p-4 border border-[#FDE68A]/80 text-xs text-[#1F2937] space-y-1.5"
                      >
                        <p className="font-bold text-[#B45309]">
                          {recipe.bakingTips.noOvenWorkaround.method} · ~{recipe.bakingTips.noOvenWorkaround.minutes} min
                        </p>
                        <p className="leading-relaxed text-[#374151]">
                          {recipe.bakingTips.noOvenWorkaround.instructions}
                        </p>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </section>
            )}

            {/* Deterministic Pricing & Servings Control */}
            <section className="rounded-2xl bg-white p-5 border border-[#EFE6D5]">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <p className="text-xs font-medium text-[#5C6573]">
                    {pricing.country.flag} {pricing.country.countryName} · {labels.totalEst}
                  </p>
                  <div className="mt-1 flex items-baseline gap-2.5">
                    <motion.span
                      key={`${countryCode}-${servings}-${pricing.costPerPlate}`}
                      initial={reduceAnimations ? false : {opacity: 0.4, y: -4}}
                      animate={{opacity: 1, y: 0}}
                      className="text-3xl font-bold text-[#1B7A43] tabular-nums"
                    >
                      {formatCurrency(pricing.costPerPlate, pricing.country)}
                    </motion.span>
                    <span className="text-sm font-medium text-[#5C6573]">{labels.perPlate}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-[#5C6573] tabular-nums">
                    {labels.totalEst}: {formatCurrency(pricing.totalCost, pricing.country)}
                    {pricing.totalSavingsFromSwaps > 0 && (
                      <span className="ms-2 font-semibold text-[#15803D]">
                        · Saved {formatCurrency(pricing.totalSavingsFromSwaps, pricing.country)} with swaps
                      </span>
                    )}
                  </p>
                </div>

                <div className="w-full sm:w-52">
                  <div className="flex items-center justify-between text-xs font-semibold text-[#1F2937]">
                    <label htmlFor="servings-slider">{labels.servings}</label>
                    <span className="tabular-nums text-[#1B7A43] text-sm">{servings}</span>
                  </div>
                  <input
                    id="servings-slider"
                    type="range"
                    min={1}
                    max={50}
                    value={servings}
                    onChange={(e) => setServings(Number(e.target.value))}
                    className="kitchen-slider mt-2 w-full"
                  />
                  <div className="mt-1 flex justify-between text-[10px] text-[#5C6573] tabular-nums">
                    <span>1</span>
                    <span>Smart spice scale</span>
                    <span>50</span>
                  </div>
                </div>
              </div>
            </section>

            {/* Nutrition Profile */}
            <section>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h3 className="text-base font-bold text-[#1F2937]">{labels.nutritionPerServing}</h3>
                <div className="flex items-center gap-3 text-xs font-medium">
                  <span>
                    {labels.oilBalance}: <strong className={oilInfo.cls}>{oilInfo.text}</strong>
                  </span>
                  <span aria-hidden="true" className="text-[#D1C7B7]">·</span>
                  <span>
                    {labels.sugarBalance}: <strong className={sugarInfo.cls}>{sugarInfo.text}</strong>
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-5 divide-x rtl:divide-x-reverse divide-[#EFE6D5] rounded-2xl bg-white border border-[#EFE6D5] py-3 text-center">
                {[
                  {label: labels.calories, value: `${recipe.nutrition?.calories ?? 350}`},
                  {label: labels.protein, value: `${recipe.nutrition?.proteinG ?? 12}g`},
                  {label: labels.carbs, value: `${recipe.nutrition?.carbsG ?? 38}g`},
                  {label: labels.fat, value: `${recipe.nutrition?.fatG ?? 12}g`},
                  {label: labels.fiber, value: `${recipe.nutrition?.fiberG ?? 4}g`},
                ].map((m) => (
                  <div key={m.label} className="px-1">
                    <p className="text-sm font-bold text-[#1F2937] tabular-nums sm:text-base">{m.value}</p>
                    <p className="mt-0.5 text-[11px] text-[#5C6573] truncate">{m.label}</p>
                  </div>
                ))}
              </div>
              {Array.isArray(recipe.tags) && recipe.tags.length > 0 && (
                <p className="mt-2 text-xs text-[#5C6573]">
                  Goals: {recipe.tags.join(' · ')}
                </p>
              )}
            </section>

            {/* Ingredients & Taste-Match Swaps */}
            <section>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h3 className="text-base font-bold text-[#1F2937]">{labels.ingredients}</h3>
                <div className="flex flex-wrap items-center gap-2">
                  {onAddToShoppingList && (
                    <button
                      type="button"
                      onClick={() => onAddToShoppingList(workingRecipe, servings)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#1B7A43]/30 bg-white px-2.5 py-1.5 text-xs font-bold text-[#1B7A43] transition hover:bg-[#1B7A43] hover:text-white"
                    >
                      <ShoppingCart className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Add to List</span>
                    </button>
                  )}
                  {onQuickPlanMeal && (
                    <button
                      type="button"
                      onClick={() => onQuickPlanMeal(workingRecipe, servings)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#F58220]/30 bg-white px-2.5 py-1.5 text-xs font-bold text-[#B45309] transition hover:bg-[#F58220] hover:text-white"
                    >
                      <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Plan Meal</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setNearbyCategory('ingredients');
                      setNearbySheetOpen(true);
                    }}
                    className="text-xs font-bold text-[#1B7A43] hover:underline flex items-center gap-1"
                  >
                    Buy Nearby
                  </button>
                  <span className="text-xs text-[#5C6573]">Tap price to edit local cost</span>
                </div>
              </div>

              <div className="divide-y divide-[#EFE6D5] rounded-2xl bg-white border border-[#EFE6D5]">
                {(Array.isArray(workingRecipe.ingredients) ? workingRecipe.ingredients : []).map((ing, ingIdx) => {
                  const ingKey = ing.id || `ing-${ingIdx}`;
                  const computed = pricing.items.find((i) => i.ingredientId === ingKey) ??
                    pricing.items[ingIdx] ?? {
                      ingredientId: ingKey,
                      scaledQty: Number(ing.baseQuantity) || 1,
                      displayQty: String(ing.baseQuantity ?? 1),
                      displayName: ing.name || 'Ingredient',
                      displayUnit: ing.unit || 'unit',
                      unitCost: 0,
                      originalCost: 0,
                      priceDelta: 0,
                      isSwapped: false,
                    };
                  const hasSwaps = Array.isArray(ing.substitutions) && ing.substitutions.length > 0;
                  const isExpanded = expandedSwapId === ingKey;
                  const isEditing = editingPriceId === ingKey;

                  return (
                    <div key={`${ingKey}-${ingIdx}`} className="px-4 py-3.5">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline gap-x-2">
                            <span className="text-sm font-bold text-[#1B7A43] tabular-nums">
                              {computed.displayQty} {computed.displayUnit}
                            </span>
                            <span className="text-sm font-medium text-[#1F2937]">
                              {computed.displayName}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[#5C6573]">
                            {ing.notes && (
                              <span className="font-medium text-[#1B7A43]/90">
                                ({ing.notes})
                              </span>
                            )}
                            {computed.isSwapped && (
                              <span className="font-semibold text-[#15803D]">
                                {labels.swappedTo} · orig. {ing.name}
                              </span>
                            )}
                            {!computed.isSwapped && ing.importedItalian && (
                              <span className="font-medium text-[#B45309]">
                                Imported item — local swap available
                              </span>
                            )}
                            {ing.spiceScaleMode !== 'linear' && (
                              <span>· non-linear scale</span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={!isOnline}
                            onClick={() => void handleLookupOFF(ing.id, ing.name)}
                            title="Check nutrition per 100g via Open Food Facts"
                            aria-label={`Check nutrition for ${ing.name}`}
                            className={`flex h-8 w-8 items-center justify-center rounded-lg transition disabled:opacity-35 ${
                              offResults[ing.id]
                                ? 'bg-[#1B7A43]/12 text-[#1B7A43]'
                                : 'text-[#5C6573] hover:bg-[#FFF8EE] hover:text-[#1B7A43]'
                            }`}
                          >
                            {offLoadingId === ing.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Info className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                          {isEditing ? (
                            <div className="flex flex-col items-end gap-1">
                              <div className="flex items-center gap-1">
                                <input
                                  type="number"
                                  min={0}
                                  step="any"
                                  value={draftPrice}
                                  onChange={(e) => {
                                    setDraftPrice(e.target.value);
                                    if (priceError) setPriceError(null);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleSavePrice(ing.id);
                                  }}
                                  aria-label={`Custom price for ${ing.name}`}
                                  className="w-20 rounded-lg border border-[#1B7A43] px-2 py-1 text-xs tabular-nums"
                                  autoFocus
                                />
                                <button
                                  type="button"
                                  onClick={() => handleSavePrice(ing.id)}
                                  className="rounded-lg bg-[#1B7A43] px-2 py-1 text-xs font-semibold text-white"
                                >
                                  OK
                                </button>
                              </div>
                              {priceError && (
                                <span role="alert" className="text-[10px] font-medium text-[#DC2626]">
                                  {priceError}
                                </span>
                              )}
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingPriceId(ing.id);
                                setPriceError(null);
                                setDraftPrice(String(computed.originalCost));
                              }}
                              title="Edit local market price"
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-semibold text-[#5C6573] hover:bg-[#FFF8EE] hover:text-[#1F2937] tabular-nums"
                            >
                              <span>{formatCurrency(computed.unitCost, pricing.country)}</span>
                              <Pencil className="h-3 w-3 opacity-60" aria-hidden="true" />
                            </button>
                          )}

                          {hasSwaps && (
                            <button
                              type="button"
                              onClick={() => {
                                triggerHaptic('light');
                                setExpandedSwapId(isExpanded ? null : ing.id);
                              }}
                              className={`inline-flex items-center gap-1 rounded-xl px-3 py-2 text-xs font-semibold transition active:scale-95 min-h-[38px] ${
                                computed.isSwapped
                                  ? 'bg-[#1B7A43]/12 text-[#1B7A43]'
                                  : 'bg-[#FFF8EE] text-[#B45309] hover:bg-[#FDE68A]/50'
                              }`}
                            >
                              <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{computed.isSwapped ? labels.undoSwap : labels.swap}</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Optional Open Food Facts nutrition readout */}
                      {offResults[ing.id] && (
                        <div className="mt-2 rounded-xl bg-[#FFF8EE] px-3 py-2 text-[11px] text-[#374151] border border-[#EFE6D5]">
                          {offResults[ing.id] === 'none' ? (
                            <span className="text-[#5C6573]">
                              No Open Food Facts match found for “{ing.name}”.
                            </span>
                          ) : (() => {
                            const off = offResults[ing.id] as OpenFoodFactsNutrition;
                            return (
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-[#1B7A43]">
                                  Open Food Facts · per 100g
                                </span>
                                <span className="tabular-nums text-[#1F2937]">
                                  {off.caloriesPer100g} kcal · P {off.proteinGPer100g}g · C {off.carbsGPer100g}g · F {off.fatGPer100g}g
                                </span>
                              </div>
                            );
                          })()}
                        </div>
                      )}

                      {/* Animated Taste-Match Substitution Drawer */}
                      <AnimatePresence initial={false}>
                        {isExpanded && hasSwaps && (
                          <motion.div
                            initial={{opacity: 0, y: -6}}
                            animate={{opacity: 1, y: 0}}
                            exit={{opacity: 0, y: -6}}
                            transition={{duration: 0.2}}
                            className="mt-3 space-y-2 border-t border-dashed border-[#EFE6D5] pt-3"
                          >
                            <div className="flex items-center justify-between">
                              <p className="text-xs font-semibold text-[#1F2937]">
                                Taste-Match Swaps for {ing.name}
                              </p>
                              {computed.isSwapped && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const next = {...activeSwaps};
                                    delete next[ing.id];
                                    setActiveSwaps(next);
                                    setExpandedSwapId(null);
                                  }}
                                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#5C6573] hover:text-[#1F2937]"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  Use original
                                </button>
                              )}
                            </div>

                            {ing.substitutions.map((sub) => {
                              const deltaInfo = calculateSwapDelta(
                                ing,
                                sub,
                                recipe.baseServings,
                                servings,
                                countryCode,
                                customPrices
                              );
                              const active = activeSwaps[ing.id]?.id === sub.id;
                              return (
                                <button
                                  key={sub.id}
                                  type="button"
                                  onClick={() => {
                                    triggerHaptic('medium');
                                    setActiveSwaps((prev) => ({...prev, [ing.id]: sub}));
                                    setExpandedSwapId(null);
                                  }}
                                  className={`flex w-full items-start justify-between gap-3 rounded-xl p-3 text-start transition border ${
                                    active
                                      ? 'border-[#1B7A43] bg-[#1B7A43]/8'
                                      : 'border-[#EFE6D5] bg-[#FFF8EE]/70 hover:bg-[#FFF8EE]'
                                  }`}
                                >
                                  <div className="min-w-0">
                                    <p className="text-xs font-bold text-[#1F2937]">{sub.name}</p>
                                    <p className="mt-0.5 text-[11px] text-[#4B5563]">
                                      {sub.flavorNote} {sub.textureNote}
                                    </p>
                                    <p className="mt-1 text-[11px] text-[#5C6573]">
                                      Safe: {sub.allergySafeTags.join(' · ')}
                                    </p>
                                  </div>
                                  <span
                                    className={`shrink-0 text-xs font-bold tabular-nums ${
                                      deltaInfo.delta < 0 ? 'text-[#15803D]' : 'text-[#5C6573]'
                                    }`}
                                  >
                                    {deltaInfo.formattedDelta}
                                  </span>
                                </button>
                              );
                            })}
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* 3 YouTube Tutorials (Key-Free) */}
            <section>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h3 className="text-base font-bold text-[#1F2937]">{labels.watchTutorials}</h3>
                <span className="inline-flex items-center gap-1 text-xs font-medium text-[#5C6573]">
                  {!isOnline && <WifiOff className="h-3.5 w-3.5 text-[#B45309]" aria-hidden="true" />}
                  {isOnline ? 'Key-free YouTube links' : labels.requiresInternet}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {tutorials.map((vid, idx) => {
                  const slotLabel =
                    vid.slot === 'quick_short'
                      ? 'Quick Short · <60s'
                      : vid.slot === 'full_tutorial'
                        ? 'Full Tutorial'
                        : `Local Language`;
                  return (
                    <motion.button
                      key={vid.id}
                      type="button"
                      onClick={() => openExternalLink(vid.searchUrl)}
                      initial={reduceAnimations ? false : {opacity: 0, y: 10}}
                      animate={{opacity: 1, y: 0}}
                      transition={{delay: idx * 0.06, duration: 0.25}}
                      className="group flex flex-col justify-between rounded-2xl bg-white p-3.5 text-start border border-[#EFE6D5] transition hover:border-[#1B7A43] active:scale-[0.98]"
                    >
                      <div>
                        <div className="flex items-center justify-between text-[11px] font-semibold">
                          <span className={vid.slot === 'quick_short' ? 'text-[#F58220]' : 'text-[#1B7A43]'}>
                            {slotLabel}
                          </span>
                          <ExternalLink className="h-3.5 w-3.5 text-[#5C6573] group-hover:text-[#1B7A43]" aria-hidden="true" />
                        </div>
                        <div className="mt-2.5 flex items-center gap-2.5">
                          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FEE2E2] text-[#DC2626]">
                            <Play className="h-4 w-4 fill-[#DC2626]" aria-hidden="true" />
                          </span>
                          <p className="text-xs font-bold text-[#1F2937] line-clamp-2 leading-snug">
                            {vid.title}
                          </p>
                        </div>
                      </div>
                      <p className="mt-2.5 text-[11px] leading-relaxed text-[#5C6573]">
                        Watch hint: {vid.watchHint}
                      </p>
                    </motion.button>
                  );
                })}
              </div>
            </section>

            {/* Quick Method Overview (with live equipment workarounds + Translate & Speak per step) */}
            <section>
              <h3 className="text-base font-bold text-[#1F2937] mb-3">{labels.steps}</h3>
              <ol className="space-y-3">
                {equipmentAdapted.recipe.steps.map((st) => (
                  <li key={st.index} className="flex flex-col gap-2 rounded-2xl bg-white p-4 border border-[#EFE6D5]">
                    <div className="flex gap-3.5">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#1B7A43] text-xs font-bold text-white tabular-nums">
                        {st.index}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm leading-relaxed text-[#1F2937]">{st.instruction}</p>
                        {(st.heatLevel || st.durationSeconds || st.durationMinutes || st.tip) && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-[#5C6573]">
                            {st.heatLevel && (
                              <span className="inline-flex items-center gap-1 rounded-md bg-[#FEF3C7] px-2 py-0.5 text-[11px] font-bold text-[#92400E]">
                                <Flame className="h-3 w-3 text-[#F58220]" aria-hidden="true" />
                                {st.heatLevel} Heat
                              </span>
                            )}
                            {(st.durationMinutes || st.durationSeconds) && (
                              <span className="inline-flex items-center gap-1 font-medium text-[#B45309] tabular-nums">
                                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                                {st.durationMinutes ?? Math.max(1, Math.round((st.durationSeconds || 60) / 60))} min
                              </span>
                            )}
                            {st.tip && <span>· {st.tip}</span>}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => void handleTranslateSpeak(`step-${st.index}`, st.instruction)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#FFF8EE] px-2.5 py-1 text-[11px] font-bold text-[#1B7A43] border border-[#EFE6D5] hover:border-[#1B7A43]"
                      >
                        <Volume2 className="h-3 w-3" aria-hidden="true" />
                        <span>{translatingKey === `step-${st.index}` ? 'Translating...' : 'Translate & Speak'}</span>
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          </div>
        </div>

        {/* Sticky Customize This Recipe Drawer + Bottom Action Bar */}
        <div className="absolute bottom-0 start-0 end-0 border-t border-[#EFE6D5] bg-white/95 backdrop-blur-md pb-safe">
          <AnimatePresence initial={false}>
            {justVerified && (
              <motion.div
                initial={reduceAnimations ? {opacity: 0} : {opacity: 0, y: 10}}
                animate={{opacity: 1, y: 0}}
                exit={reduceAnimations ? {opacity: 0} : {opacity: 0, y: 10}}
                className="flex items-center justify-center gap-2.5 border-b border-[#D1FAE5] bg-[#ECFDF5] px-4 py-2 text-xs font-bold text-[#15803D]"
              >
                <KitchenBot2D state="happy" size={38} reduceAnimations={reduceAnimations} />
                <span>Saved to My Verified Recipes — happy cooking!</span>
              </motion.div>
            )}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {customDrawerOpen && (
              <motion.div
                initial={reduceAnimations ? {opacity: 0} : {opacity: 0, y: 12}}
                animate={{opacity: 1, y: 0}}
                exit={reduceAnimations ? {opacity: 0} : {opacity: 0, y: 12}}
                className="border-b border-[#EFE6D5] bg-[#FFF8EE] px-4 py-3 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 text-xs font-bold text-[#1F2937]">
                    <MessageSquarePlus className="h-4 w-4 text-[#1B7A43]" aria-hidden="true" />
                    <span>Customize This Recipe (updates live in place)</span>
                  </p>
                  <button
                    type="button"
                    onClick={() => setCustomDrawerOpen(false)}
                    aria-label="Close customize drawer"
                    className="rounded-lg p-1 text-[#5C6573] hover:text-[#1F2937]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {CUSTOMIZE_CHIPS.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      disabled={customizing}
                      onClick={() => void handleApplyCustomization(chip)}
                      className="rounded-lg border border-[#EFE6D5] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#1F2937] hover:border-[#1B7A43] disabled:opacity-50"
                    >
                      {chip}
                    </button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={toggleCustomVoice}
                    aria-label={customListening ? 'Stop voice customization' : 'Speak customization request'}
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition ${
                      customListening
                        ? 'bg-[#F58220] text-white ring-4 ring-[#F58220]/30'
                        : 'border border-[#EFE6D5] bg-white text-[#1B7A43]'
                    }`}
                  >
                    {customListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  </button>
                  <input
                    type="text"
                    value={customInput}
                    onChange={(e) => setCustomInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleApplyCustomization();
                    }}
                    placeholder='e.g. "Make it less spicy" or "Scale for 5"'
                    className="flex-1 min-w-0 rounded-xl border border-[#EFE6D5] bg-white px-3 py-2 text-xs text-[#1F2937] focus:border-[#1B7A43] focus:outline-none min-h-[40px]"
                  />
                  <button
                    type="button"
                    disabled={customizing || !customInput.trim()}
                    onClick={() => void handleApplyCustomization()}
                    aria-label="Apply customization"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#1B7A43] text-white disabled:opacity-40"
                  >
                    {customizing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="flex items-center gap-2 px-4 py-3 sm:px-5 sm:gap-3">
            <button
              type="button"
              onClick={() => setCustomDrawerOpen((v) => !v)}
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-3 text-xs font-bold transition active:scale-95 min-h-[46px] border whitespace-nowrap ${
                customDrawerOpen
                  ? 'border-[#1B7A43] bg-[#1B7A43]/12 text-[#1B7A43]'
                  : 'border-[#EFE6D5] bg-[#FFF8EE] text-[#1F2937] hover:border-[#1B7A43]'
              }`}
            >
              <MessageSquarePlus className="h-4 w-4 text-[#1B7A43]" aria-hidden="true" />
              <span className="hidden sm:inline">Customize</span>
            </button>

            <button
              type="button"
              onClick={handleConfirm}
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-3 text-xs sm:text-sm font-semibold transition active:scale-95 min-h-[46px] border whitespace-nowrap ${
                justVerified
                  ? 'border-[#16A34A] bg-[#16A34A]/10 text-[#15803D]'
                  : 'border-[#EFE6D5] bg-[#FFF8EE] text-[#1F2937] hover:bg-[#FDE68A]/35'
              }`}
            >
              {justVerified ? (
                <Check className="h-4 w-4 text-[#15803D]" aria-hidden="true" />
              ) : (
                <Sparkles className="h-4 w-4 text-[#F58220]" aria-hidden="true" />
              )}
              <span>{justVerified ? 'Verified!' : labels.confirmedTasty}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                triggerHaptic('medium');
                onStartCookMode(equipmentAdapted.recipe, servings, activeSwaps);
              }}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#1B7A43] px-4 py-3 text-xs sm:text-sm font-bold text-white shadow-sm transition hover:bg-[#156336] active:scale-[0.98] min-h-[46px]"
            >
              <ChefHat className="h-5 w-5" aria-hidden="true" />
              <span className="whitespace-nowrap">{labels.startCookMode}</span>
            </button>
          </div>
        </div>
      </motion.div>
      <NearbyStoresSheet
        isOpen={nearbySheetOpen}
        onClose={() => setNearbySheetOpen(false)}
        initialCategory={nearbyCategory}
      />
    </motion.div>
  );
}
