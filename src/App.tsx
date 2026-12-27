import {useEffect, useMemo, useRef, useState} from 'react';
import {AnimatePresence, MotionConfig, motion} from 'framer-motion';
import {
  Bookmark,
  BookOpen,
  Camera,
  ChefHat,
  Compass,
  Globe,
  GraduationCap,
  LifeBuoy,
  Mic,
  MicOff,
  Search,
  Settings,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import {ConfettiBurst} from './components/ConfettiBurst';
import {RisingCakeOvenScene, SizzlingPanScene} from './components/CookingAnimations';
import {LanguageModal} from './components/LanguageModal';
import {KitchenBot2D} from './components/KitchenBot2D';
import {RecipeVisual} from './components/RecipeVisual';
import {BAKING_RECIPES} from './data/bakingRecipes';
import {CONTINENTS, CONTINENT_RECIPES} from './data/continentRecipes';
import {computeCourseStreak} from './data/cookingCourse30';
import {COUNTRIES, detectDefaultCountry, getCountryByCode} from './data/countries';
import {
  UI_LABELS,
  detectDefaultLanguage,
  getLanguageEntry,
} from './data/languages';
import {STARTER_RECIPES} from './data/starterRecipes';
import {CookModeOverlay} from './features/CookModeOverlay';
import {CookbooksView} from './features/CookbooksView';
import {Course30View} from './features/Course30View';
import {KitchenAIView} from './features/KitchenAIView';
import {LiveChefModal} from './features/LiveChefModal';
import {RecipeDetailModal} from './features/RecipeDetailModal';
import {RescueSolverModal} from './features/RescueSolverModal';
import {SavedView} from './features/SavedView';
import {SettingsView} from './features/SettingsView';
import {NearbyStoresSheet} from './components/NearbyStoresSheet';
import {useOnlineStatus} from './hooks/useOnlineStatus';
import {triggerHaptic} from './platform/capacitorBridge';
import {
  generateKitchenRecipe,
  semanticMatchRecipes,
  translateUILabelsOnDemand,
} from './services/aiAdapter';
import {extractRecipeSeedFromChapter} from './services/cookbookService';
import {DEFAULT_EQUIPMENT} from './services/equipmentService';
import {clearTranslationCache, getCachedLabels} from './services/i18nCache';
import {resetLocalQwenStartupFlag} from './services/localQwenService';
import {calculateRecipeCost, formatCurrency} from './services/pricingMath';
import {
  fetchCloudRecipeChunk,
  fetchTheMealDBCatalog,
  getCachedExternalRecipes,
  inferContinent,
  searchTheMealDBLive,
} from './services/recipeRepository';
import {startVoiceListening, type VoiceListenSession} from './services/voiceService';
import type {
  AppTab,
  ContinentType,
  CourseProgress,
  CuisineType,
  LanguageEntry,
  Recipe,
  UILabels,
  UserPreferences,
  VerifiedRecipeRecord,
  VoiceSettings,
} from './types/kitchen';

const PAGE_SIZE = 12;

const STORAGE_KEYS = {
  prefs: 'kitchenai_prefs_v1',
  saved: 'kitchenai_saved_v1',
  verified: 'kitchenai_verified_v1',
  generated: 'kitchenai_generated_v1',
  course: 'kitchenai_course_v1',
};

const DEFAULT_COURSE_PROGRESS: CourseProgress = {
  completedDays: [],
  streakCount: 0,
  lastCompletedDate: null,
};

const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  persona: 'neutral',
  rate: 1,
  pitch: 1,
};

function annotateContinent(recipe: Recipe): Recipe {
  if (recipe.continent) return recipe;
  const titleLower = recipe.title.toLowerCase();
  if (titleLower.includes('tiramisu') || recipe.cuisine === 'Italian') {
    return {...recipe, continent: 'Europe', regionLabel: recipe.regionLabel ?? 'Italy · Europe'};
  }
  if (titleLower.includes('ribbon') || recipe.cuisine === 'Sri Lankan') {
    return {...recipe, continent: 'Asia', regionLabel: recipe.regionLabel ?? 'Sri Lanka · South Asia'};
  }
  if (recipe.cuisine === 'South Asian') {
    return {...recipe, continent: 'Asia', regionLabel: recipe.regionLabel ?? 'South Asia'};
  }
  if (recipe.cuisine === 'Fusion') {
    return {...recipe, continent: 'Asia', regionLabel: recipe.regionLabel ?? 'Global Fusion'};
  }
  return {...recipe, continent: inferContinent(recipe.cuisine)};
}

function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export default function App() {
  const isOnline = useOnlineStatus();

  const [activeTab, setActiveTab] = useState<AppTab>('discover');
  const [cuisineFilter, setCuisineFilter] = useState<CuisineType | 'All'>('All');
  const [continentFilter, setContinentFilter] = useState<ContinentType | 'All'>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [semanticOrder, setSemanticOrder] = useState<string[] | null>(null);
  const [isSmartSearching, setIsSmartSearching] = useState(false);

  const [prefs, setPrefs] = useState<UserPreferences>(() => {
    resetLocalQwenStartupFlag();
    const loaded = loadJSON<UserPreferences>(STORAGE_KEYS.prefs, {
      countryCode: detectDefaultCountry(),
      languageCode: detectDefaultLanguage(),
      spiceLevel: 'Medium',
      mealGoal: 'Balanced',
      reduceAnimations: false,
      customPrices: {},
      aiRuntimeMode: 'gemini-studio',
      aiEffort: 'fast',
      voiceSettings: DEFAULT_VOICE_SETTINGS,
      equipment: DEFAULT_EQUIPMENT,
    });
    return {
      ...loaded,
      aiRuntimeMode: loaded.aiRuntimeMode || 'gemini-studio',
      aiEffort: loaded.aiEffort || 'fast',
      voiceSettings: loaded.voiceSettings ?? DEFAULT_VOICE_SETTINGS,
      equipment: Array.isArray(loaded.equipment) ? loaded.equipment : DEFAULT_EQUIPMENT,
    };
  });

  const [savedIds, setSavedIds] = useState<string[]>(() => loadJSON<string[]>(STORAGE_KEYS.saved, []));
  const [verifiedMap, setVerifiedMap] = useState<Record<string, VerifiedRecipeRecord>>(() =>
    loadJSON<Record<string, VerifiedRecipeRecord>>(STORAGE_KEYS.verified, {})
  );
  const [generatedRecipes, setGeneratedRecipes] = useState<Recipe[]>(() =>
    loadJSON<Recipe[]>(STORAGE_KEYS.generated, [])
  );
  const [externalRecipes, setExternalRecipes] = useState<Recipe[]>(() =>
    getCachedExternalRecipes()
  );
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [generatingFromSearch, setGeneratingFromSearch] = useState(false);

  const [courseProgress, setCourseProgress] = useState<CourseProgress>(() =>
    loadJSON<CourseProgress>(STORAGE_KEYS.course, DEFAULT_COURSE_PROGRESS)
  );

  const [labels, setLabels] = useState<UILabels>(
    () => getCachedLabels(prefs.languageCode) ?? UI_LABELS.en
  );
  const [translatingLang, setTranslatingLang] = useState(false);

  const [languageModalOpen, setLanguageModalOpen] = useState(false);
  const [liveChefOpen, setLiveChefOpen] = useState(false);
  const [liveChefRecipeTitle, setLiveChefRecipeTitle] = useState<string | undefined>(undefined);
  const [rescueModalOpen, setRescueModalOpen] = useState(false);
  const [nearbyStoresOpen, setNearbyStoresOpen] = useState(false);
  const [selectedRecipe, setSelectedRecipe] = useState<Recipe | null>(null);
  const [selectedRecipeServings, setSelectedRecipeServings] = useState<number | undefined>(undefined);
  const [cookModeState, setCookModeState] = useState<{recipe: Recipe; servings: number} | null>(null);
  const [confettiKey, setConfettiKey] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [searchListening, setSearchListening] = useState(false);
  const searchVoiceRef = useRef<VoiceListenSession | null>(null);

  const currentLang = useMemo(() => getLanguageEntry(prefs.languageCode), [prefs.languageCode]);
  const currentCountry = useMemo(() => getCountryByCode(prefs.countryCode), [prefs.countryCode]);

  const allRecipes = useMemo(() => {
    const seen = new Set<string>();
    const combined: Recipe[] = [];
    for (const r of [
      ...generatedRecipes,
      ...STARTER_RECIPES,
      ...CONTINENT_RECIPES,
      ...BAKING_RECIPES,
      ...externalRecipes,
    ]) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        combined.push(annotateContinent(r));
      }
    }
    return combined;
  }, [generatedRecipes, externalRecipes]);

  // Sync persistence to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.prefs, JSON.stringify(prefs));
    } catch {
      // ignore
    }
  }, [prefs]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.saved, JSON.stringify(savedIds));
    } catch {
      // ignore
    }
  }, [savedIds]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.verified, JSON.stringify(verifiedMap));
    } catch {
      // ignore
    }
  }, [verifiedMap]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.generated, JSON.stringify(generatedRecipes.slice(0, 12)));
    } catch {
      // ignore
    }
  }, [generatedRecipes]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.course, JSON.stringify(courseProgress));
    } catch {
      // ignore
    }
  }, [courseProgress]);

  // Reset pagination when filters/search change
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [cuisineFilter, continentFilter, searchQuery]);

  // Reset scroll to top on tab switch
  useEffect(() => {
    window.scrollTo({top: 0});
  }, [activeTab]);

  // Background fetch of live TheMealDB catalog + optional Cloud CDN chunk
  useEffect(() => {
    if (!isOnline) return;
    let cancelled = false;
    setLoadingCatalog(true);

    Promise.allSettled([
      fetchTheMealDBCatalog(prefs.languageCode),
      fetchCloudRecipeChunk(1),
    ])
      .then((results) => {
        if (cancelled) return;
        const merged: Recipe[] = [];
        for (const res of results) {
          if (res.status === 'fulfilled' && Array.isArray(res.value)) {
            merged.push(...res.value);
          }
        }
        if (merged.length > 0) {
          setExternalRecipes((prev) => {
            const seen = new Set(prev.map((r) => r.id));
            const next = [...prev];
            for (const item of merged) {
              if (!seen.has(item.id)) {
                seen.add(item.id);
                next.push(item);
              }
            }
            return next;
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingCatalog(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOnline, prefs.languageCode]);

  // Live debounced TheMealDB dish lookup whenever user searches for a dish in Discover
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 3 || !isOnline || prefs.aiRuntimeMode === 'offline-deterministic') return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void searchTheMealDBLive(q, prefs.languageCode).then((res) => {
        if (cancelled || res.recipes.length === 0) return;
        setExternalRecipes((prev) => {
          const seen = new Set(prev.map((r) => r.id));
          const next = [...prev];
          for (const item of res.recipes) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              next.push(item);
            }
          }
          return next;
        });
      });
    }, 420);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery, isOnline, prefs.languageCode, prefs.aiRuntimeMode]);

  // Apply RTL mirroring + document lang attribute
  useEffect(() => {
    document.documentElement.dir = currentLang.rtl ? 'rtl' : 'ltr';
    document.documentElement.lang = currentLang.code;
  }, [currentLang]);

  // Load / translate UI labels on language change
  useEffect(() => {
    const cached = getCachedLabels(prefs.languageCode);
    if (cached) {
      setLabels(cached);
      setTranslatingLang(false);
      return;
    }
    setLabels(UI_LABELS.en);
    if (!isOnline || prefs.aiRuntimeMode === 'offline-deterministic') return;

    let cancelled = false;
    setTranslatingLang(true);
    translateUILabelsOnDemand(prefs.languageCode, currentLang.englishName, UI_LABELS.en)
      .then((res) => {
        if (!cancelled) setLabels(res);
      })
      .finally(() => {
        if (!cancelled) setTranslatingLang(false);
      });
    return () => {
      cancelled = true;
    };
  }, [prefs.languageCode, currentLang.englishName, isOnline, prefs.aiRuntimeMode]);

  // Keyboard Escape handler (mirrors Android hardware back button)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (liveChefOpen) {
        setLiveChefOpen(false);
      } else if (rescueModalOpen) {
        setRescueModalOpen(false);
      } else if (cookModeState) {
        setCookModeState(null);
      } else if (selectedRecipe) {
        setSelectedRecipe(null);
      } else if (languageModalOpen) {
        setLanguageModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cookModeState, selectedRecipe, languageModalOpen, liveChefOpen, rescueModalOpen]);

  // Brief auto-clearing toast
  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2800);
  };

  const updatePrefs = (patch: Partial<UserPreferences>) => {
    setPrefs((prev) => ({...prev, ...patch}));
  };

  const handleSelectLanguage = (lang: LanguageEntry) => {
    triggerHaptic('light');
    updatePrefs({languageCode: lang.code});
    showToast(`${lang.nativeName}${lang.rtl ? ' (RTL)' : ''}`);
  };

  const handleUpdateCustomPrice = (ingredientId: string, price: number) => {
    setPrefs((prev) => ({
      ...prev,
      customPrices: {...prev.customPrices, [ingredientId]: price},
    }));
    showToast('Saved custom market price');
  };

  const handleToggleSave = (recipe: Recipe) => {
    setSavedIds((prev) => {
      const exists = prev.includes(recipe.id);
      showToast(exists ? 'Removed from bookmarks' : 'Saved for offline cooking');
      return exists ? prev.filter((id) => id !== recipe.id) : [recipe.id, ...prev];
    });
  };

  const handleConfirmTasty = (recipe: Recipe) => {
    setConfettiKey((k) => k + 1);
    setVerifiedMap((prev) => {
      const existing = prev[recipe.id];
      return {
        ...prev,
        [recipe.id]: {
          recipeId: recipe.id,
          title: recipe.localizedTitles[prefs.languageCode] ?? recipe.title,
          confirmedAt: new Date().toISOString(),
          count: (existing?.count ?? 0) + 1,
          recipe,
        },
      };
    });
    showToast('Added to My Verified Recipes!');
  };

  const handleSaveGenerated = (recipe: Recipe) => {
    setGeneratedRecipes((prev) => [recipe, ...prev.filter((r) => r.id !== recipe.id)].slice(0, 12));
  };

  const handleUpdateRecipePhoto = (recipeId: string, imageUrl: string) => {
    setGeneratedRecipes((prev) =>
      prev.map((r) => (r.id === recipeId ? {...r, imageUrl, hasGeneratedPhoto: true} : r))
    );
    setExternalRecipes((prev) =>
      prev.map((r) => (r.id === recipeId ? {...r, imageUrl, hasGeneratedPhoto: true} : r))
    );
    setSelectedRecipe((prev) =>
      prev && prev.id === recipeId ? {...prev, imageUrl, hasGeneratedPhoto: true} : prev
    );
  };

  const handleCompleteCourseDay = (day: number) => {
    const todayIso = new Date().toISOString().slice(0, 10);
    setConfettiKey((k) => k + 1);
    setCourseProgress((prev) => computeCourseStreak(prev, day, todayIso));
    showToast(`Day ${day} complete!`);
  };

  const handleResetStorage = () => {
    clearTranslationCache();
    localStorage.removeItem(STORAGE_KEYS.prefs);
    localStorage.removeItem(STORAGE_KEYS.saved);
    localStorage.removeItem(STORAGE_KEYS.verified);
    localStorage.removeItem(STORAGE_KEYS.generated);
    localStorage.removeItem(STORAGE_KEYS.course);
    setSavedIds([]);
    setVerifiedMap({});
    setGeneratedRecipes([]);
    setCourseProgress(DEFAULT_COURSE_PROGRESS);
    setPrefs({
      countryCode: detectDefaultCountry(),
      languageCode: 'en',
      spiceLevel: 'Medium',
      mealGoal: 'Balanced',
      reduceAnimations: false,
      customPrices: {},
      aiRuntimeMode: 'gemini-studio',
      voiceSettings: DEFAULT_VOICE_SETTINGS,
      equipment: DEFAULT_EQUIPMENT,
    });
    showToast('Local cache reset');
  };

  const toggleSearchVoice = () => {
    if (searchListening) {
      searchVoiceRef.current?.stop();
      setSearchListening(false);
      return;
    }
    const session = startVoiceListening({
      languageCode: prefs.languageCode,
      onTranscript: (text, isFinal) => {
        setSearchQuery(text);
        if (isFinal) {
          setSearchListening(false);
          if (text.trim()) setSemanticOrder(null);
        }
      },
      onUnsupported: () => {
        showToast('Voice search unavailable in this browser');
      },
      onError: () => setSearchListening(false),
      onEnd: () => setSearchListening(false),
    });
    if (session) {
      searchVoiceRef.current = session;
      setSearchListening(true);
    }
  };

  const [searchGenProgress, setSearchGenProgress] = useState('Chef is writing your recipe...');

  const handleGenerateFromSearch = async () => {
    const q = searchQuery.trim();
    if (!q || generatingFromSearch) return;
    setGeneratingFromSearch(true);
    setSearchGenProgress('Chef is writing your recipe...');
    triggerHaptic('medium');
    try {
      const result = await generateKitchenRecipe({
        ingredients: q.split(/,|and/i).map((s) => s.trim()).filter(Boolean).slice(0, 8),
        freeText: q,
        dishQuery: q,
        preferInternetLookup: true,
        languageCode: prefs.languageCode,
        languageName: currentLang.englishName,
        countryCode: prefs.countryCode,
        currencyCode: currentCountry.currencyCode,
        cuisine: cuisineFilter,
        spiceLevel: prefs.spiceLevel,
        mealGoal: prefs.mealGoal,
        inventFusion: false,
        runtimeMode: prefs.aiRuntimeMode,
        aiEffort: prefs.aiEffort ?? 'fast',
        nvidiaModelId: prefs.nvidiaModelId,
        onProgress: (msg) => setSearchGenProgress(msg),
      });
      handleSaveGenerated(result.recipe);
      setSelectedRecipe(result.recipe);
      showToast(result.notice || `Ready via ${result.engineUsed}`);
    } finally {
      setGeneratingFromSearch(false);
    }
  };

  const handleExtractRecipeFromBook = async (
    chapterText: string,
    bookTitle: string,
    chapterTitle: string
  ) => {
    const seed = extractRecipeSeedFromChapter(chapterText, bookTitle);
    triggerHaptic('medium');
    const result = await generateKitchenRecipe({
      ingredients: seed.ingredients,
      freeText: seed.promptText,
      dishQuery: seed.dishTitle || chapterTitle,
      preferInternetLookup: false,
      languageCode: prefs.languageCode,
      languageName: currentLang.englishName,
      countryCode: prefs.countryCode,
      currencyCode: currentCountry.currencyCode,
      cuisine: 'Global',
      spiceLevel: prefs.spiceLevel,
      mealGoal: prefs.mealGoal,
      inventFusion: false,
      runtimeMode: prefs.aiRuntimeMode,
      aiEffort: prefs.aiEffort ?? 'fast',
      nvidiaModelId: prefs.nvidiaModelId,
    });
    handleSaveGenerated(result.recipe);
    setSelectedRecipe(result.recipe);
    showToast(`Extracted "${result.recipe.title}" into KitchenAI`);
  };

  const openLiveChef = (recipe?: Recipe) => {
    setLiveChefRecipeTitle(
      recipe ? recipe.localizedTitles[prefs.languageCode] ?? recipe.title : undefined
    );
    setLiveChefOpen(true);
  };

  const handleSmartSemanticSearch = async () => {
    const q = searchQuery.trim();
    if (!q || !isOnline) return;
    setIsSmartSearching(true);
    try {
      const rankedIds = await semanticMatchRecipes(
        q,
        allRecipes.map((r) => ({
          id: r.id,
          text: `${r.title} ${r.cuisine} ${r.description} ${r.ingredients.map((i) => i.name).join(' ')}`,
        }))
      );
      setSemanticOrder(rankedIds);
      showToast('Sorted by smart match');
    } catch {
      setSemanticOrder(null);
      showToast('Showing instant local matches');
    } finally {
      setIsSmartSearching(false);
    }
  };

  const filteredRecipes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let list = allRecipes.filter((r) => {
      if (cuisineFilter !== 'All' && r.cuisine !== cuisineFilter) return false;
      if (continentFilter !== 'All' && r.continent !== continentFilter) return false;
      if (!q || semanticOrder) return true;
      const hay = [
        r.title,
        ...Object.values(r.localizedTitles),
        r.description,
        r.cuisine,
        r.continent ?? '',
        r.regionLabel ?? '',
        ...r.ingredients.map((i) => i.name),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });

    if (semanticOrder && q) {
      const rankMap = new Map(semanticOrder.map((id, idx) => [id, idx]));
      list = [...list].sort((a, b) => (rankMap.get(a.id) ?? 999) - (rankMap.get(b.id) ?? 999));
    }
    return list;
  }, [allRecipes, cuisineFilter, continentFilter, searchQuery, semanticOrder]);

  const savedRecipes = useMemo(
    () => allRecipes.filter((r) => savedIds.includes(r.id)),
    [allRecipes, savedIds]
  );

  const verifiedList = useMemo(
    () =>
      Object.values(verifiedMap).sort(
        (a, b) => new Date(b.confirmedAt).getTime() - new Date(a.confirmedAt).getTime()
      ),
    [verifiedMap]
  );

  const visibleRecipes = useMemo(
    () => filteredRecipes.slice(0, visibleCount),
    [filteredRecipes, visibleCount]
  );

  const navItems: Array<{id: AppTab; label: string; shortLabel: string; icon: typeof Compass}> = [
    {id: 'discover', label: labels.discover, shortLabel: labels.discover, icon: Compass},
    {id: 'kitchen-ai', label: labels.kitchenAi, shortLabel: 'AI Chef', icon: ChefHat},
    {id: 'course', label: '30-Day Course', shortLabel: 'Course', icon: GraduationCap},
    {id: 'saved', label: labels.saved, shortLabel: labels.saved, icon: Bookmark},
    {id: 'settings', label: labels.settings, shortLabel: labels.settings, icon: Settings},
  ];

  const getRecipeVerifiedCount = (recipe: Recipe) =>
    recipe.confirmedCount + (verifiedMap[recipe.id]?.count ?? 0);

  return (
    <MotionConfig reducedMotion={prefs.reduceAnimations ? 'always' : 'user'}>
      <div className="min-h-screen bg-[#FFF8EE] text-[#1F2937] flex flex-col">
        <ConfettiBurst triggerKey={confettiKey} />

        {/* Sticky Top Header (Clean 3-Zone Contract, Compact Mobile Height) */}
        <header className="sticky top-0 z-30 border-b border-[#EFE6D5] bg-[#FFF8EE]/92 backdrop-blur-md pt-safe">
          <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-3 sm:gap-4 sm:px-6 lg:gap-8">
            {/* Zone 1: Brand mark */}
            <button
              type="button"
              onClick={() => setActiveTab('discover')}
              className="flex shrink-0 items-center gap-2 whitespace-nowrap"
            >
              <img
                src="/assets/aistudio/1798268797572_60f6136d.jpg"
                alt="KitchenAI mascot"
                className="h-8 w-8 rounded-xl object-cover shadow-xs"
              />
              <span className="font-display text-base sm:text-lg font-bold tracking-tight text-[#1F2937]">
                KitchenAI
              </span>
            </button>

            {/* Zone 2: Desktop Single-Line Nav */}
            <nav className="hidden md:flex items-center gap-6" aria-label="Primary navigation">
              {navItems.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      setActiveTab(item.id);
                    }}
                    className={`relative py-1 text-sm font-semibold whitespace-nowrap shrink-0 transition ${
                      active ? 'text-[#1B7A43]' : 'text-[#5C6573] hover:text-[#1F2937]'
                    }`}
                  >
                    {item.label}
                    {active && (
                      <motion.span
                        layoutId="desktop-nav-underline"
                        className="absolute bottom-0 start-0 end-0 h-0.5 rounded-full bg-[#1B7A43]"
                      />
                    )}
                  </button>
                );
              })}
            </nav>

            {/* Zone 3: Language Quick-Switch Pills + Globe 200+ */}
            <div className="flex items-center gap-1.5 shrink-0">
              <div className="flex items-center rounded-xl bg-white p-0.5 border border-[#EFE6D5]">
                {[
                  {code: 'en', label: 'EN'},
                  {code: 'ta', label: 'தமிழ்'},
                  {code: 'si', label: 'සිංහල'},
                ].map((pill) => {
                  const active = prefs.languageCode === pill.code;
                  return (
                    <button
                      key={pill.code}
                      type="button"
                      onClick={() => handleSelectLanguage(getLanguageEntry(pill.code))}
                      className={`relative rounded-lg px-2 py-1 text-[11px] font-bold whitespace-nowrap transition min-h-[32px] ${
                        active ? 'text-white' : 'text-[#5C6573] hover:text-[#1F2937]'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="lang-pill"
                          className="absolute inset-0 rounded-lg bg-[#1B7A43]"
                          transition={{type: 'spring', stiffness: 420, damping: 32}}
                        />
                      )}
                      <span className="relative z-10">{pill.label}</span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setLanguageModalOpen(true)}
                aria-label={labels.allLanguages}
                title={labels.allLanguages}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#EFE6D5] bg-white text-[#1B7A43] transition hover:bg-[#1B7A43]/10 active:scale-95"
              >
                <Globe className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </header>

        {/* Main Workspace Canvas */}
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-5 pb-24 sm:px-6 md:pb-12">
          {/* Subtle non-intrusive offline notice */}
          {!isOnline && (
            <div className="mb-4 flex items-center gap-2 rounded-2xl bg-[#FFFBEB] px-4 py-2.5 text-xs font-semibold text-[#92400E] border border-[#FDE68A]">
              <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Offline mode — recipes, swaps, pricing math, and Cook Mode timers work 100% locally.</span>
            </div>
          )}

          {translatingLang && (
            <p className="mb-3 text-xs font-medium text-[#1B7A43]">
              Preparing {currentLang.nativeName} interface pack (English shown while caching)...
            </p>
          )}

          {activeTab === 'discover' && (
            <div className="space-y-7">
              {/* Warm Editorial Hero */}
              <section className="relative overflow-hidden rounded-3xl border border-[#EFE6D5] bg-[#FFFDF9] shadow-xs">
                <img
                  src="/src/assets/images/hero_kitchen_spread_1798269568714.jpg"
                  alt="Warm kitchen table with ceramic pot, fresh basil, curry leaves, garlic, and tomatoes"
                  referrerPolicy="no-referrer"
                  className="pointer-events-none absolute inset-0 h-full w-full object-cover object-right opacity-95"
                />
                <div className="pointer-events-none absolute inset-0 bg-[#FFF8EE]/88 sm:bg-transparent sm:bg-gradient-to-r sm:from-[#FFF8EE] sm:via-[#FFF8EE]/94 sm:to-[#FFF8EE]/18" />

                <div className="relative z-10 flex flex-col justify-between gap-5 p-5 sm:p-10 md:flex-row md:items-center">
                  <div className="max-w-xl">
                    <p className="text-xs font-semibold text-[#1B7A43]">
                      {labels.heroEyebrow}
                    </p>
                    <h1 className="mt-2 font-display text-[1.75rem] font-bold leading-tight text-[#1F2937] sm:text-4xl lg:text-5xl">
                      {labels.heroTitle}
                    </h1>
                    <p className="mt-2.5 text-sm leading-relaxed text-[#374151] sm:text-base max-w-lg">
                      {labels.heroSubtitle}
                    </p>
                    <div className="mt-5 flex flex-wrap items-center gap-2.5 sm:gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic('medium');
                          setActiveTab('kitchen-ai');
                        }}
                        className="inline-flex items-center gap-2 rounded-2xl bg-[#1B7A43] px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-[#156336] active:scale-95 min-h-[46px]"
                      >
                        <Sparkles className="h-4 w-4 text-[#FBBF24]" aria-hidden="true" />
                        <span>{labels.heroCta}</span>
                      </button>

                      <select
                        value={prefs.countryCode}
                        onChange={(e) => updatePrefs({countryCode: e.target.value})}
                        aria-label="Select country and currency"
                        className="rounded-2xl border border-[#EFE6D5] bg-white/95 px-3.5 py-3 text-xs sm:text-sm font-semibold text-[#1F2937] min-h-[46px] focus:border-[#1B7A43] focus:outline-none"
                      >
                        {COUNTRIES.map((c) => (
                          <option key={c.countryCode} value={c.countryCode}>
                            {c.flag} {c.currencyCode} ({c.currencySymbol.trim()})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="hidden md:flex shrink-0 flex-col items-center rounded-full bg-[#FFF8EE]/90 p-3 shadow-sm border border-[#EFE6D5] backdrop-blur-xs">
                    <SizzlingPanScene size={102} reduceAnimations={prefs.reduceAnimations} />
                  </div>
                </div>
              </section>

              {/* Search & Cuisine Filter Toolbar */}
              <section className="space-y-3.5">
                <div className="flex flex-row items-center gap-2 sm:gap-2.5">
                  <div className="relative flex-1 min-w-0">
                    <Search className="pointer-events-none absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5C6573]" />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        if (!e.target.value.trim()) setSemanticOrder(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && searchQuery.trim()) handleSmartSemanticSearch();
                      }}
                      placeholder={labels.searchPlaceholder}
                      aria-label={labels.searchPlaceholder}
                      className="w-full rounded-2xl border border-[#EFE6D5] bg-white py-3 ps-10 pe-11 text-sm text-[#1F2937] placeholder:text-[#6B7280] focus:border-[#1B7A43] focus:outline-none focus:ring-2 focus:ring-[#1B7A43]/20 min-h-[46px]"
                    />
                    <button
                      type="button"
                      onClick={toggleSearchVoice}
                      aria-label={searchListening ? 'Stop voice search' : 'Voice recipe search'}
                      className={`absolute end-1.5 top-1/2 -translate-y-1/2 flex h-9 w-9 items-center justify-center rounded-xl transition ${
                        searchListening
                          ? 'bg-[#F58220] text-white ring-4 ring-[#F58220]/30'
                          : 'text-[#1B7A43] hover:bg-[#1B7A43]/10'
                      }`}
                    >
                      {searchListening ? <MicOff className="h-4 w-4" aria-hidden="true" /> : <Mic className="h-4 w-4" aria-hidden="true" />}
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={!searchQuery.trim() || !isOnline || isSmartSearching}
                    onClick={handleSmartSemanticSearch}
                    className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-2xl border border-[#EFE6D5] bg-white px-3 sm:px-4 py-3 text-xs font-bold text-[#1B7A43] transition hover:border-[#1B7A43] disabled:opacity-45 min-h-[46px] whitespace-nowrap"
                  >
                    <Sparkles className="h-4 w-4 text-[#F58220]" aria-hidden="true" />
                    <span className="hidden sm:inline">{isSmartSearching ? 'Matching...' : 'Smart Match'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('cookbooks')}
                    aria-label="Open Cookbooks Library"
                    className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-2xl border border-[#EFE6D5] bg-white px-3 sm:px-3.5 py-3 text-xs font-bold text-[#1F2937] transition hover:border-[#1B7A43] min-h-[46px] whitespace-nowrap"
                  >
                    <BookOpen className="h-4 w-4 text-[#1B7A43]" aria-hidden="true" />
                    <span className="hidden sm:inline">Cookbooks</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRescueModalOpen(true)}
                    aria-label="Open Cooking Problem Rescue Solver"
                    className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] px-3 sm:px-3.5 py-3 text-xs font-bold text-[#B45309] transition hover:bg-[#FEF3C7] min-h-[46px] whitespace-nowrap"
                  >
                    <LifeBuoy className="h-4 w-4" aria-hidden="true" />
                    <span className="hidden sm:inline">Rescue</span>
                  </button>
                </div>

                {/* Cuisine Filter Bar with layoutId highlight */}
                <div className="flex gap-1.5 overflow-x-auto pb-1">
                  {(['All', 'Sri Lankan', 'South Asian', 'Italian', 'Fusion', 'Cakes & Baking', 'Global'] as const).map((c) => {
                    const active = cuisineFilter === c;
                    return (
                      <button
                        key={c}
                        type="button"
                        onClick={() => {
                          triggerHaptic('light');
                          setCuisineFilter(c);
                        }}
                        className={`relative shrink-0 whitespace-nowrap rounded-xl px-4 py-2.5 text-xs font-bold transition min-h-[42px] ${
                          active ? 'text-white' : 'bg-white text-[#5C6573] border border-[#EFE6D5] hover:text-[#1F2937]'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="cuisine-pill"
                            className="absolute inset-0 rounded-xl bg-[#1B7A43]"
                            transition={{type: 'spring', stiffness: 420, damping: 32}}
                          />
                        )}
                        <span className="relative z-10">{c === 'All' ? labels.allCuisines : c}</span>
                      </button>
                    );
                  })}
                </div>
                {/* Continent Collections Filter Bar */}
                <div className="space-y-1.5">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#5C6573]">
                    Continent Collections
                  </p>
                  <div className="flex gap-1.5 overflow-x-auto pb-1">
                    {CONTINENTS.map((ct) => {
                      const active = continentFilter === ct.id;
                      return (
                        <button
                          key={ct.id}
                          type="button"
                          onClick={() => {
                            triggerHaptic('light');
                            setContinentFilter(ct.id);
                          }}
                          className={`relative shrink-0 whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-semibold transition min-h-[38px] ${
                            active
                              ? 'text-white'
                              : 'bg-white/90 text-[#4B5563] border border-[#EFE6D5] hover:border-[#1B7A43]/50 hover:text-[#1F2937]'
                          }`}
                        >
                          {active && (
                            <motion.span
                              layoutId="continent-pill"
                              className="absolute inset-0 rounded-xl bg-[#B45309]"
                              transition={{type: 'spring', stiffness: 420, damping: 32}}
                            />
                          )}
                          <span className="relative z-10">{ct.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
                {/* Cakes & Baking warm animated banner */}
                {cuisineFilter === 'Cakes & Baking' && (
                  <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] px-5 py-3.5">
                    <div className="flex items-center gap-3">
                      <RisingCakeOvenScene size={56} reduceAnimations={prefs.reduceAnimations} />
                      <div>
                        <p className="text-sm font-bold text-[#92400E]">Cakes & Home Baking</p>
                        <p className="text-xs text-[#78350F]">
                          Every cake includes pan sizes, °C/°F oven tips, toothpick tests, and a No-Oven stovetop workaround.
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </section>

              {/* Recipe Grid */}
              <section className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#5C6573]">
                  <p className="font-medium tabular-nums">
                    Showing {visibleRecipes.length} of {filteredRecipes.length} recipes
                    {loadingCatalog ? ' · syncing global catalog...' : ''}
                  </p>
                  {searchQuery.trim() && (
                    <button
                      type="button"
                      disabled={generatingFromSearch}
                      onClick={() => void handleGenerateFromSearch()}
                      className="inline-flex items-center gap-1.5 font-bold text-[#1B7A43] hover:underline disabled:opacity-50"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-[#F58220]" aria-hidden="true" />
                      <span>
                        {generatingFromSearch
                          ? searchGenProgress
                          : `Generate Full Guide for "${searchQuery.trim()}"`}
                      </span>
                    </button>
                  )}
                </div>

                {filteredRecipes.length === 0 ? (
                  <div className="flex flex-col items-center rounded-3xl bg-white p-10 text-center border border-[#EFE6D5]">
                    <KitchenBot2D
                      state={generatingFromSearch ? 'thinking' : 'idle'}
                      size={88}
                      reduceAnimations={prefs.reduceAnimations}
                    />
                    <p className="mt-3 text-base font-bold text-[#1F2937]">No matching recipes in catalog yet</p>
                    <p className="mt-1 text-sm text-[#5C6573] max-w-md">
                      Let KitchenAI build a full step-by-step recipe with pricing, swaps, and 3 video guides instantly.
                    </p>
                    <div className="mt-4 flex flex-wrap justify-center gap-2.5">
                      {searchQuery.trim() && (
                        <button
                          type="button"
                          disabled={generatingFromSearch}
                          onClick={() => void handleGenerateFromSearch()}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#1B7A43] px-5 py-2.5 text-sm font-semibold text-white min-h-[44px] disabled:opacity-60"
                        >
                          <Sparkles className="h-4 w-4 text-[#FBBF24]" aria-hidden="true" />
                          <span>
                            {generatingFromSearch ? searchGenProgress : 'Generate Full Guide with KitchenAI'}
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setActiveTab('kitchen-ai')}
                        className="rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-5 py-2.5 text-sm font-semibold text-[#1F2937] min-h-[44px]"
                      >
                        {labels.heroCta}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                      {visibleRecipes.map((recipe, idx) => {
                        const cost = calculateRecipeCost(
                          recipe,
                          recipe.baseServings,
                          prefs.countryCode,
                          {},
                          prefs.customPrices
                        );
                        const title = recipe.localizedTitles[prefs.languageCode] ?? recipe.title;
                        const saved = savedIds.includes(recipe.id);
                        const hasItalianSwap = recipe.ingredients.some((i) => i.importedItalian);

                        return (
                          <motion.article
                            key={recipe.id}
                            initial={prefs.reduceAnimations ? false : {opacity: 0, y: 12}}
                            animate={{opacity: 1, y: 0}}
                            transition={{delay: Math.min((idx % PAGE_SIZE) * 0.03, 0.2), duration: 0.24}}
                            className="group flex flex-col overflow-hidden rounded-3xl bg-white border border-[#EFE6D5] transition hover:border-[#1B7A43]/60 hover:shadow-md"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                triggerHaptic('light');
                                setSelectedRecipe(recipe);
                              }}
                              className="flex flex-1 flex-col text-start"
                            >
                              <RecipeVisual recipe={recipe} className="h-44 w-full" />

                              <div className="flex flex-1 flex-col p-5">
                                <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs font-medium text-[#5C6573]">
                                  <p>
                                    {recipe.cuisine} · {recipe.prepMinutes + recipe.cookMinutes} min ·{' '}
                                    <span className="tabular-nums">{recipe.nutrition.calories} kcal</span>
                                  </p>
                                  {recipe.engineUsed && (
                                    <span className="rounded-md bg-[#1B7A43]/10 px-1.5 py-0.5 text-[10px] font-semibold text-[#1B7A43]">
                                      {recipe.engineUsed}
                                    </span>
                                  )}
                                </div>

                                <h3 className="mt-1.5 font-display text-lg font-bold leading-snug text-[#1F2937] group-hover:text-[#1B7A43] transition">
                                  {title}
                                </h3>

                                <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[#5C6573]">
                                  {recipe.description}
                                </p>

                                <div className="mt-auto flex items-baseline justify-between gap-2 pt-4 border-t border-[#EFE6D5]/80">
                                  <div>
                                    <span className="text-base font-bold text-[#1B7A43] tabular-nums">
                                      {formatCurrency(cost.costPerPlate, currentCountry)}
                                    </span>
                                    <span className="ms-1 text-xs text-[#5C6573]">{labels.perPlate}</span>
                                  </div>
                                  <span className="text-[11px] font-medium text-[#5C6573] tabular-nums">
                                    {recipe.bakingTips ? 'Oven + Stovetop · ' : hasItalianSwap ? 'Local swaps · ' : ''}
                                    3 videos
                                    {saved ? ' · Saved' : ''}
                                  </span>
                                </div>
                              </div>
                            </button>
                          </motion.article>
                        );
                      })}
                    </div>

                    {filteredRecipes.length > visibleCount && (
                      <div className="flex justify-center pt-2">
                        <button
                          type="button"
                          onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                          className="rounded-2xl border border-[#1B7A43] bg-white px-6 py-3 text-sm font-bold text-[#1B7A43] transition hover:bg-[#1B7A43] hover:text-white min-h-[46px]"
                        >
                          Load More ({filteredRecipes.length - visibleCount} remaining)
                        </button>
                      </div>
                    )}
                  </>
                )}
              </section>
            </div>
          )}

          {activeTab === 'kitchen-ai' && (
            <KitchenAIView
              labels={labels}
              languageCode={prefs.languageCode}
              countryCode={prefs.countryCode}
              onUpdateCountryCode={(code) => updatePrefs({countryCode: code})}
              spiceLevel={prefs.spiceLevel}
              defaultMealGoal={prefs.mealGoal}
              equipment={prefs.equipment ?? DEFAULT_EQUIPMENT}
              onUpdateEquipment={(next) => updatePrefs({equipment: next})}
              voiceSettings={prefs.voiceSettings ?? DEFAULT_VOICE_SETTINGS}
              onUpdateVoiceSettings={(next) => updatePrefs({voiceSettings: next})}
              onOpenLanguageModal={() => setLanguageModalOpen(true)}
              onOpenLiveChef={() => openLiveChef()}
              aiRuntimeMode={prefs.aiRuntimeMode}
              aiEffort={prefs.aiEffort ?? 'fast'}
              onUpdateAiEffort={(effort) => updatePrefs({aiEffort: effort})}
              nvidiaModelId={prefs.nvidiaModelId}
              reduceAnimations={prefs.reduceAnimations}
              onOpenRecipe={(r, initServings) => {
                setSelectedRecipeServings(initServings);
                setSelectedRecipe(r);
              }}
              onSaveGenerated={handleSaveGenerated}
            />
          )}

          {activeTab === 'course' && (
            <Course30View
              languageCode={prefs.languageCode}
              progress={courseProgress}
              voiceSettings={prefs.voiceSettings ?? DEFAULT_VOICE_SETTINGS}
              onUpdateVoiceSettings={(next) => updatePrefs({voiceSettings: next})}
              reduceAnimations={prefs.reduceAnimations}
              onCompleteDay={handleCompleteCourseDay}
              onOpenPracticeRecipe={(recipeId) => {
                const found =
                  (recipeId ? allRecipes.find((r) => r.id === recipeId) : undefined) ??
                  STARTER_RECIPES[0];
                if (found) setSelectedRecipe(found);
              }}
            />
          )}

          {activeTab === 'cookbooks' && (
            <CookbooksView
              isOnline={isOnline}
              languageCode={prefs.languageCode}
              voiceSettings={prefs.voiceSettings ?? DEFAULT_VOICE_SETTINGS}
              onBack={() => setActiveTab('discover')}
              onExtractRecipe={handleExtractRecipeFromBook}
            />
          )}

          {activeTab === 'saved' && (
            <SavedView
              labels={labels}
              languageCode={prefs.languageCode}
              isOnline={isOnline}
              savedRecipes={savedRecipes}
              verifiedRecords={verifiedList}
              reduceAnimations={prefs.reduceAnimations}
              onOpenRecipe={(r) => setSelectedRecipe(r)}
              onGoDiscover={() => setActiveTab('discover')}
              onOpenCookbooks={() => setActiveTab('cookbooks')}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              prefs={prefs}
              onUpdatePrefs={updatePrefs}
              onOpenLanguageModal={() => setLanguageModalOpen(true)}
              onResetStorage={handleResetStorage}
            />
          )}
        </main>

        {/* Floating Live Chef Camera Coach Button */}
        {!cookModeState && (
          <button
            type="button"
            onClick={() => openLiveChef(selectedRecipe ?? undefined)}
            aria-label="Open Live Chef Camera Coach"
            className={`fixed bottom-20 end-3.5 z-30 items-center gap-1.5 rounded-full bg-[#1B7A43] px-3.5 py-2.5 text-xs font-bold text-white shadow-lg transition hover:bg-[#156336] active:scale-95 md:bottom-6 md:end-6 md:gap-2 md:px-4 md:py-3 min-h-[42px] md:min-h-[46px] ${
              activeTab === 'kitchen-ai' ? 'hidden md:inline-flex' : 'inline-flex'
            }`}
          >
            <Camera className="h-4 w-4 text-[#FBBF24]" aria-hidden="true" />
            <span>Live Chef</span>
          </button>
        )}

        {/* Sticky Mobile 5-Tab Bottom Navigation (64px + safe-area) */}
        <nav
          className="fixed bottom-0 start-0 end-0 z-30 border-t border-[#EFE6D5] bg-white/95 backdrop-blur-md pb-safe md:hidden"
          aria-label="Mobile navigation"
        >
          <div className="grid h-16 grid-cols-5 items-center">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setActiveTab(item.id);
                  }}
                  className={`flex h-full flex-col items-center justify-center gap-0.5 px-1 transition active:scale-95 ${
                    active ? 'text-[#1B7A43]' : 'text-[#5C6573]'
                  }`}
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                  <span className="text-[10px] font-semibold truncate max-w-[66px]">
                    {item.shortLabel}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Toast feedback */}
        <AnimatePresence>
          {toast && (
            <motion.div
              initial={{opacity: 0, y: 18}}
              animate={{opacity: 1, y: 0}}
              exit={{opacity: 0, y: 18}}
              className="fixed bottom-20 start-1/2 z-50 -translate-x-1/2 rounded-full bg-[#1F2937] px-4 py-2 text-xs font-semibold text-white shadow-lg md:bottom-6 whitespace-nowrap"
              role="status"
            >
              {toast}
            </motion.div>
          )}
        </AnimatePresence>

        {/* 200+ Languages Searchable Globe Modal */}
        <LanguageModal
          open={languageModalOpen}
          selectedCode={prefs.languageCode}
          onSelect={handleSelectLanguage}
          onClose={() => setLanguageModalOpen(false)}
          searchPlaceholder={labels.searchLanguages}
          title={labels.allLanguages}
        />

        {/* Recipe Detail Modal */}
        <AnimatePresence>
          {selectedRecipe && !cookModeState && (
            <RecipeDetailModal
              recipe={selectedRecipe}
              labels={labels}
              languageCode={prefs.languageCode}
              countryCode={prefs.countryCode}
              customPrices={prefs.customPrices}
              initialServings={selectedRecipeServings}
              equipment={prefs.equipment ?? DEFAULT_EQUIPMENT}
              onUpdateEquipment={(next) => updatePrefs({equipment: next})}
              voiceSettings={prefs.voiceSettings ?? DEFAULT_VOICE_SETTINGS}
              aiEffort={prefs.aiEffort ?? 'fast'}
              mcpWorkerUrl={prefs.mcpWorkerUrl}
              isOnline={isOnline}
              isSaved={savedIds.includes(selectedRecipe.id)}
              verifiedCount={getRecipeVerifiedCount(selectedRecipe)}
              reduceAnimations={prefs.reduceAnimations}
              onUpdateCustomPrice={handleUpdateCustomPrice}
              onUpdateRecipePhoto={handleUpdateRecipePhoto}
              onToggleSave={handleToggleSave}
              onConfirmTasty={handleConfirmTasty}
              onStartCookMode={(recipe, servings) => {
                setCookModeState({recipe, servings});
              }}
              onClose={() => {
                setSelectedRecipeServings(undefined);
                setSelectedRecipe(null);
              }}
            />
          )}
        </AnimatePresence>

        {/* Full-Screen Distraction-Free Cook Mode */}
        {cookModeState && (
          <CookModeOverlay
            recipe={cookModeState.recipe}
            servings={cookModeState.servings}
            labels={labels}
            languageCode={prefs.languageCode}
            voiceSettings={prefs.voiceSettings ?? DEFAULT_VOICE_SETTINGS}
            reduceAnimations={prefs.reduceAnimations}
            onOpenLiveChef={(r) => openLiveChef(r)}
            onOpenRescue={() => setRescueModalOpen(true)}
            onFinishAndVerify={(r) => {
              handleConfirmTasty(r);
              setCookModeState(null);
            }}
            onClose={() => setCookModeState(null)}
          />
        )}

        {/* Live Kitchen Camera & Voice Coach Modal */}
        <AnimatePresence>
          {liveChefOpen && (
            <LiveChefModal
              languageCode={prefs.languageCode}
              recipeTitle={liveChefRecipeTitle}
              voiceSettings={prefs.voiceSettings ?? DEFAULT_VOICE_SETTINGS}
              aiEffort={prefs.aiEffort ?? 'fast'}
              reduceAnimations={prefs.reduceAnimations}
              onClose={() => setLiveChefOpen(false)}
            />
          )}
        </AnimatePresence>

        {/* Cooking Problem Rescue Solver Modal (10 Quick-Tap Chips + AI) */}
        <AnimatePresence>
          {rescueModalOpen && (
            <RescueSolverModal
              languageCode={prefs.languageCode}
              aiEffort={prefs.aiEffort ?? 'fast'}
              reduceAnimations={prefs.reduceAnimations}
              onClose={() => setRescueModalOpen(false)}
            />
          )}
        </AnimatePresence>

        <AnimatePresence>
          {nearbyStoresOpen && (
            <NearbyStoresSheet
              isOpen={nearbyStoresOpen}
              onClose={() => setNearbyStoresOpen(false)}
            />
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
