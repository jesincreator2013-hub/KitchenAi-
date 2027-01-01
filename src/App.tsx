import {Suspense, lazy, useEffect, useMemo, useRef, useState} from 'react';
import {AnimatePresence, MotionConfig, motion} from 'framer-motion';
import {
  Bookmark,
  BookOpen,
  Camera,
  ChefHat,
  Compass,
  Flag,
  Globe,
  GraduationCap,
  LifeBuoy,
  Megaphone,
  Mic,
  MicOff,
  RefreshCw,
  Search,
  Settings,
  ShoppingBag,
  Sparkles,
  User as UserIcon,
  WifiOff,
  X,
} from 'lucide-react';
import {ROLE_LABELS} from './config/rbac';
import {AuthProvider, useAuth} from './context/AuthContext';
import {ConfettiBurst} from './components/ConfettiBurst';
import {RisingCakeOvenScene, SizzlingPanScene} from './components/CookingAnimations';
import {ErrorBoundary} from './components/ErrorBoundary';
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
import {VERIFIED_SWEETS} from './data/verifiedSweets';
import {isAdminRoutePath} from './config/adminConfig';

const LazyNotFoundPage = lazy(async () => {
  const {NotFoundPage} = await import('./components/NotFoundPage');
  return {default: NotFoundPage};
});
const LazySavedView = lazy(async () => {
  const {SavedView} = await import('./features/SavedView');
  return {default: SavedView};
});

const LazyAdminPortal = lazy(async () => {
  const [{AdminAuthProvider}, {AdminPanel}] = await Promise.all([
    import('./context/AdminAuthContext'),
    import('./features/AdminPanel'),
  ]);
  return {
    default: function AdminPortalRoute({onBackToApp}: {onBackToApp: () => void}) {
      return (
        <AdminAuthProvider>
          <AdminPanel onBackToApp={onBackToApp} />
        </AdminAuthProvider>
      );
    },
  };
});
const LazyStoreView = lazy(async () => {
  const {StoreView} = await import('./features/StoreView');
  return {default: StoreView};
});
const LazyKitchenAIView = lazy(async () => {
  const {KitchenAIView} = await import('./features/KitchenAIView');
  return {default: KitchenAIView};
});
const LazyCourse30View = lazy(async () => {
  const {Course30View} = await import('./features/Course30View');
  return {default: Course30View};
});
const LazyCookbooksView = lazy(async () => {
  const {CookbooksView} = await import('./features/CookbooksView');
  return {default: CookbooksView};
});
const LazySettingsView = lazy(async () => {
  const {SettingsView} = await import('./features/SettingsView');
  return {default: SettingsView};
});
const LazyRecipeDetailModal = lazy(async () => {
  const {RecipeDetailModal} = await import('./features/RecipeDetailModal');
  return {default: RecipeDetailModal};
});
const LazyCookModeOverlay = lazy(async () => {
  const {CookModeOverlay} = await import('./features/CookModeOverlay');
  return {default: CookModeOverlay};
});
const LazyLiveChefModal = lazy(async () => {
  const {LiveChefModal} = await import('./features/LiveChefModal');
  return {default: LiveChefModal};
});
const LazyRescueSolverModal = lazy(async () => {
  const {RescueSolverModal} = await import('./features/RescueSolverModal');
  return {default: RescueSolverModal};
});
const LazyNearbyStoresSheet = lazy(async () => {
  const {NearbyStoresSheet} = await import('./components/NearbyStoresSheet');
  return {default: NearbyStoresSheet};
});
const LazyLanguageModal = lazy(async () => {
  const {LanguageModal} = await import('./components/LanguageModal');
  return {default: LanguageModal};
});
const LazyAuthModal = lazy(async () => {
  const {AuthModal} = await import('./features/AuthModal');
  return {default: AuthModal};
});
import {
  addCustomShoppingItem,
  addRecipeIngredientsToList,
  assignMealPlanSlot,
  buildWeeklyShoppingList,
  clearCheckedShoppingItems,
  removeMealPlanSlot,
  removeShoppingItem,
  toggleShoppingItem,
  type MealPlanEntry,
  type MealSlot,
  type ShoppingListItem,
  type WeekDay,
} from './utils/mealPlanner';
import {useDebouncedValue} from './hooks/useDebouncedValue';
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
import {reportWrongRecipe, runLiveWebRecipeSearch} from './services/recipeDb';
import {calculateRecipeCost, formatCurrency} from './services/pricingMath';
import {
  subscribeDbFallbackNotice,
  syncCourseProgressToBackend,
  syncSavedRecipeToBackend,
} from './services/recipeDb';
import {safeStorage} from './utils/safeStorage';
import {isAbortError, isTimeoutError, TIMEOUT_USER_MESSAGE} from './utils/safeFetch';
import {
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
  shopping: 'kitchenai_shopping_v1',
  mealPlan: 'kitchenai_mealplan_v1',
};

const KNOWN_PUBLIC_PATHS = new Set([
  '',
  '/',
  '/index.html',
  '/discover',
  '/kitchen-ai',
  '/course',
  '/cookbooks',
  '/saved',
  '/store',
  '/settings',
  '/auth',
]);

function isUnknownAppRoute(pathname: string, hash: string): boolean {
  if (isAdminRoutePath(pathname, hash)) return false;
  const clean = String(pathname || '/').replace(/\/+$/, '').toLowerCase();
  if (!clean) return false;
  return !KNOWN_PUBLIC_PATHS.has(clean);
}

function getTabFromPath(pathname: string): AppTab | null {
  const clean = String(pathname || '/').replace(/\/+$/, '').toLowerCase();
  switch (clean) {
    case '/store':
      return 'store';
    case '/kitchen-ai':
      return 'kitchen-ai';
    case '/course':
      return 'course';
    case '/cookbooks':
      return 'cookbooks';
    case '/saved':
      return 'saved';
    case '/settings':
      return 'settings';
    case '/discover':
      return 'discover';
    default:
      return null;
  }
}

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

function sanitizeRecipe(recipe: Recipe): Recipe {
  const safeIngredients = Array.isArray(recipe.ingredients)
    ? recipe.ingredients.filter((it) => it && typeof it === 'object')
    : [];
  const safeSteps = Array.isArray(recipe.steps)
    ? recipe.steps.filter((st) => st && typeof st === 'object')
    : [];
  const safeLocalized =
    recipe.localizedTitles && typeof recipe.localizedTitles === 'object'
      ? recipe.localizedTitles
      : {};
  const safeNutrition = {
    calories: 340,
    proteinG: 14,
    carbsG: 38,
    fatG: 12,
    fiberG: 4,
    oilLevel: 'balanced' as const,
    sugarLevel: 'balanced' as const,
    ...(recipe.nutrition && typeof recipe.nutrition === 'object' ? recipe.nutrition : {}),
  };

  return {
    ...recipe,
    title: String(recipe.title || 'Home-Cooked Dish'),
    localizedTitles: safeLocalized,
    cuisine: recipe.cuisine || 'Global',
    difficulty: recipe.difficulty || 'Easy',
    prepMinutes: Number.isFinite(Number(recipe.prepMinutes)) ? Number(recipe.prepMinutes) : 10,
    cookMinutes: Number.isFinite(Number(recipe.cookMinutes)) ? Number(recipe.cookMinutes) : 20,
    baseServings: Math.max(1, Number(recipe.baseServings) || 2),
    description: String(recipe.description || ''),
    ingredients: safeIngredients,
    steps: safeSteps,
    nutrition: safeNutrition,
    videoTutorials: Array.isArray(recipe.videoTutorials) ? recipe.videoTutorials : [],
    tags: Array.isArray(recipe.tags) ? recipe.tags : [],
    confirmedCount: Number.isFinite(Number(recipe.confirmedCount)) ? Number(recipe.confirmedCount) : 1,
  };
}

function annotateContinent(rawRecipe: Recipe): Recipe {
  const recipe = sanitizeRecipe(rawRecipe);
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
  return safeStorage.get<T>(key, fallback);
}

function KitchenAIApp() {
  const isOnline = useOnlineStatus();
  const {
    user,
    userProfile,
    userPrivate,
    role,
    hasPermission,
    syncSavedRecipeIds,
  } = useAuth();
  const [dbFallbackActive, setDbFallbackActive] = useState(false);

  useEffect(() => {
    return subscribeDbFallbackNotice(setDbFallbackActive);
  }, []);

  const [activeTab, setActiveTab] = useState<AppTab>(() =>
    typeof window !== 'undefined' ? getTabFromPath(window.location.pathname) ?? 'discover' : 'discover'
  );
  const [authModalOpen, setAuthModalOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' &&
    window.location.pathname.replace(/\/+$/, '').toLowerCase() === '/auth'
  );
  const [authModalMode, setAuthModalMode] = useState<'signin' | 'signup'>('signin');
  const [showAdminRoute, setShowAdminRoute] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? isAdminRoutePath(window.location.pathname, window.location.hash)
      : false
  );
  const [notFoundPath, setNotFoundPath] = useState<string | null>(() =>
    typeof window !== 'undefined' && isUnknownAppRoute(window.location.pathname, window.location.hash)
      ? window.location.pathname
      : null
  );
  const [storeAnnouncement, setStoreAnnouncement] = useState<{storeName: string; announcement: string} | null>(null);
  const [announcementDismissed, setAnnouncementDismissed] = useState(false);
  const mergedCloudUidRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncRoute = () => {
      const p = window.location.pathname;
      const h = window.location.hash;
      const admin = isAdminRoutePath(p, h);
      setShowAdminRoute(admin);
      if (!admin && isUnknownAppRoute(p, h)) {
        setNotFoundPath(p);
      } else {
        setNotFoundPath(null);
        const mapped = getTabFromPath(p);
        if (mapped) setActiveTab(mapped);
        if (p.replace(/\/+$/, '').toLowerCase() === '/auth') {
          setAuthModalOpen(true);
        }
      }
    };
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('hashchange', syncRoute);
    return () => {
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('hashchange', syncRoute);
    };
  }, []);

  useEffect(() => {
    if (!isOnline || showAdminRoute || notFoundPath) return;
    let cancelled = false;
    import('./services/adminFirestore')
      .then(({getPublicStoreAnnouncement}) => getPublicStoreAnnouncement())
      .then((data) => {
        if (!cancelled && data && data.announcement) {
          setStoreAnnouncement(data);
        }
      })
      .catch(() => {
        // Non-fatal: announcement banner simply stays hidden
      });
    return () => {
      cancelled = true;
    };
  }, [isOnline, showAdminRoute, notFoundPath]);

  const navigateHome = (tab: AppTab = 'discover') => {
    if (typeof window !== 'undefined') {
      try {
        window.history.pushState({}, '', '/');
      } catch {
        window.location.hash = '';
      }
    }
    setNotFoundPath(null);
    setShowAdminRoute(false);
    setActiveTab(tab);
  };

  const openAdminRoute = () => {
    if (typeof window !== 'undefined') {
      try {
        window.history.pushState({}, '', '/admin');
      } catch {
        window.location.hash = '#/admin';
      }
    }
    setNotFoundPath(null);
    setShowAdminRoute(true);
  };

  const exitAdminRoute = () => {
    navigateHome('discover');
  };
  const [cuisineFilter, setCuisineFilter] = useState<CuisineType | 'All' | 'Sweets & Desserts'>('All');
  const [sweetsSubFilter, setSweetsSubFilter] = useState<'all' | 'Sri Lankan' | 'Indian'>('all');
  const [continentFilter, setContinentFilter] = useState<ContinentType | 'All'>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebouncedValue(searchQuery, 280);
  const [semanticOrder, setSemanticOrder] = useState<string[] | null>(null);
  const [isSmartSearching, setIsSmartSearching] = useState(false);

  const [prefs, setPrefs] = useState<UserPreferences>(() => {
    resetLocalQwenStartupFlag();
    const defaults: UserPreferences = {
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
    };
    const loaded = loadJSON<Partial<UserPreferences>>(STORAGE_KEYS.prefs, defaults);
    const safeLoaded = loaded && typeof loaded === 'object' ? loaded : {};
    return {
      ...defaults,
      ...safeLoaded,
      customPrices:
        safeLoaded.customPrices && typeof safeLoaded.customPrices === 'object'
          ? safeLoaded.customPrices
          : {},
      aiRuntimeMode: safeLoaded.aiRuntimeMode || 'gemini-studio',
      aiEffort: safeLoaded.aiEffort || 'fast',
      voiceSettings:
        safeLoaded.voiceSettings && typeof safeLoaded.voiceSettings === 'object'
          ? {...DEFAULT_VOICE_SETTINGS, ...safeLoaded.voiceSettings}
          : DEFAULT_VOICE_SETTINGS,
      equipment: Array.isArray(safeLoaded.equipment) ? safeLoaded.equipment : DEFAULT_EQUIPMENT,
    };
  });

  const [savedIds, setSavedIds] = useState<string[]>(() => {
    const val = loadJSON<unknown>(STORAGE_KEYS.saved, []);
    return Array.isArray(val) ? val.filter((x): x is string => typeof x === 'string') : [];
  });
  const [verifiedMap, setVerifiedMap] = useState<Record<string, VerifiedRecipeRecord>>(() => {
    const val = loadJSON<unknown>(STORAGE_KEYS.verified, {});
    return val && typeof val === 'object' && !Array.isArray(val)
      ? (val as Record<string, VerifiedRecipeRecord>)
      : {};
  });
  const [generatedRecipes, setGeneratedRecipes] = useState<Recipe[]>(() => {
    const val = loadJSON<unknown>(STORAGE_KEYS.generated, []);
    return Array.isArray(val)
      ? val.filter((r): r is Recipe => Boolean(r && typeof r === 'object' && typeof (r as Recipe).id === 'string'))
      : [];
  });
  const [shoppingList, setShoppingList] = useState<ShoppingListItem[]>(() => {
    const val = loadJSON<unknown>(STORAGE_KEYS.shopping, []);
    return Array.isArray(val)
      ? val.filter((i): i is ShoppingListItem => Boolean(i && typeof i === 'object' && typeof (i as ShoppingListItem).name === 'string'))
      : [];
  });
  const [mealPlan, setMealPlan] = useState<MealPlanEntry[]>(() => {
    const val = loadJSON<unknown>(STORAGE_KEYS.mealPlan, []);
    return Array.isArray(val)
      ? val.filter((m): m is MealPlanEntry => Boolean(m && typeof m === 'object' && typeof (m as MealPlanEntry).slotKey === 'string'))
      : [];
  });
  const [externalRecipes, setExternalRecipes] = useState<Recipe[]>(() =>
    getCachedExternalRecipes()
  );
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [generatingFromSearch, setGeneratingFromSearch] = useState(false);
  const semanticAbortRef = useRef<AbortController | null>(null);

  const [courseProgress, setCourseProgress] = useState<CourseProgress>(() => {
    const val = loadJSON<Partial<CourseProgress>>(STORAGE_KEYS.course, DEFAULT_COURSE_PROGRESS);
    return {
      completedDays: Array.isArray(val?.completedDays) ? val.completedDays : [],
      streakCount: typeof val?.streakCount === 'number' ? val.streakCount : 0,
      lastCompletedDate: typeof val?.lastCompletedDate === 'string' ? val.lastCompletedDate : null,
    };
  });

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
      ...VERIFIED_SWEETS,
      ...CONTINENT_RECIPES,
      ...BAKING_RECIPES,
      ...externalRecipes,
    ]) {
      if (!r || typeof r !== 'object' || !r.id || !r.title) continue;
      if (!seen.has(r.id)) {
        seen.add(r.id);
        try {
          combined.push(annotateContinent(r));
        } catch {
          // skip corrupt cached item
        }
      }
    }
    return combined;
  }, [generatedRecipes, externalRecipes]);

  // Sync persistence via safeStorage
  useEffect(() => {
    safeStorage.set(STORAGE_KEYS.prefs, prefs);
  }, [prefs]);

  useEffect(() => {
    safeStorage.set(STORAGE_KEYS.saved, savedIds);
  }, [savedIds]);

  // Merge and sync bookmarks for signed-in Member/Staff accounts
  useEffect(() => {
    if (!user) {
      mergedCloudUidRef.current = null;
      return;
    }
    if (!hasPermission('sync:account_workspace') || !userPrivate) return;
    if (mergedCloudUidRef.current !== user.uid) {
      mergedCloudUidRef.current = user.uid;
      const cloudIds = userPrivate.savedRecipeIds;
      if (cloudIds.length > 0) {
        setSavedIds((prev) => Array.from(new Set([...prev, ...cloudIds])));
      }
    }
  }, [user, userPrivate, hasPermission]);

  useEffect(() => {
    if (!user || !hasPermission('sync:account_workspace') || !isOnline) return;
    if (mergedCloudUidRef.current !== user.uid) return;
    void syncSavedRecipeIds(savedIds);
  }, [savedIds, user, isOnline, hasPermission, syncSavedRecipeIds]);

  useEffect(() => {
    safeStorage.set(STORAGE_KEYS.verified, verifiedMap);
  }, [verifiedMap]);

  useEffect(() => {
    safeStorage.set(STORAGE_KEYS.generated, generatedRecipes.slice(0, 12));
  }, [generatedRecipes]);

  useEffect(() => {
    safeStorage.set(STORAGE_KEYS.course, courseProgress);
  }, [courseProgress]);

  useEffect(() => {
    safeStorage.set(STORAGE_KEYS.shopping, shoppingList);
  }, [shoppingList]);

  useEffect(() => {
    safeStorage.set(STORAGE_KEYS.mealPlan, mealPlan);
  }, [mealPlan]);

  // Reset pagination when filters/search change
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [cuisineFilter, continentFilter, debouncedSearchQuery]);

  // Reset scroll to top on tab switch
  useEffect(() => {
    window.scrollTo({top: 0});
  }, [activeTab]);

  // Live debounced TheMealDB dish lookup (400ms) with clean AbortController cancellation
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 3 || !isOnline) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void searchTheMealDBLive(q, prefs.languageCode, controller.signal)
        .then((res) => {
          if (controller.signal.aborted || res.recipes.length === 0) return;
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
        })
        .catch(() => {
          // Ignore aborted or failed background lookups
        });
    }, 400);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, isOnline, prefs.languageCode]);

  useEffect(() => {
    return () => {
      semanticAbortRef.current?.abort();
    };
  }, []);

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
    if (!isOnline) return;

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
  }, [prefs.languageCode, currentLang.englishName, isOnline]);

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
      showToast(exists ? 'Removed from bookmarks' : 'Saved to bookmarks');
      void syncSavedRecipeToBackend({
        recipeId: recipe.id,
        title: recipe.localizedTitles?.[prefs.languageCode] ?? recipe.title,
        remove: exists,
      });
      return exists ? prev.filter((id) => id !== recipe.id) : [recipe.id, ...prev];
    });
  };

  const handleConfirmTasty = (recipe: Recipe) => {
    setConfettiKey((k) => k + 1);
    const title = recipe.localizedTitles?.[prefs.languageCode] ?? recipe.title;
    setVerifiedMap((prev) => {
      const existing = prev[recipe.id];
      return {
        ...prev,
        [recipe.id]: {
          recipeId: recipe.id,
          title,
          confirmedAt: new Date().toISOString(),
          count: (existing?.count ?? 0) + 1,
          recipe,
        },
      };
    });
    void syncSavedRecipeToBackend({
      recipeId: recipe.id,
      title,
      confirmedTasty: true,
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
    void syncCourseProgressToBackend(day, true);
    showToast(`Day ${day} complete!`);
  };

  const handleResetStorage = () => {
    clearTranslationCache();
    safeStorage.remove(STORAGE_KEYS.prefs);
    safeStorage.remove(STORAGE_KEYS.saved);
    safeStorage.remove(STORAGE_KEYS.verified);
    safeStorage.remove(STORAGE_KEYS.generated);
    safeStorage.remove(STORAGE_KEYS.course);
    safeStorage.remove(STORAGE_KEYS.shopping);
    safeStorage.remove(STORAGE_KEYS.mealPlan);
    setSavedIds([]);
    setVerifiedMap({});
    setGeneratedRecipes([]);
    setShoppingList([]);
    setMealPlan([]);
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
        cuisine: cuisineFilter === 'Sweets & Desserts' ? 'Sweets' : cuisineFilter,
        spiceLevel: prefs.spiceLevel,
        mealGoal: prefs.mealGoal,
        inventFusion: false,
        runtimeMode: prefs.aiRuntimeMode,
        aiEffort: prefs.aiEffort === 'deep' ? 'deep' : 'balanced',
        nvidiaModelId: prefs.nvidiaModelId,
        onProgress: (msg) => setSearchGenProgress(msg),
      });
      if (result.aborted) return;
      if (result.failed || !result.recipe) {
        showToast(
          result.timedOut
            ? TIMEOUT_USER_MESSAGE
            : result.error || 'Could not generate a verified recipe right now — please retry.'
        );
        return;
      }
      handleSaveGenerated(result.recipe);
      setSelectedRecipe(result.recipe);
      showToast(result.notice || `Ready via ${result.engineUsed}`);
    } catch (err) {
      if (isAbortError(err)) return;
      showToast(
        isTimeoutError(err)
          ? TIMEOUT_USER_MESSAGE
          : 'Could not generate a verified recipe right now — please retry.'
      );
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
    try {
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
        aiEffort: prefs.aiEffort === 'deep' ? 'deep' : 'balanced',
        nvidiaModelId: prefs.nvidiaModelId,
      });
      if (result.aborted) return;
      if (result.failed || !result.recipe) {
        showToast(
          result.timedOut
            ? TIMEOUT_USER_MESSAGE
            : result.error || 'Could not extract a verified recipe right now — please retry.'
        );
        return;
      }
      handleSaveGenerated(result.recipe);
      setSelectedRecipe(result.recipe);
      showToast(`Extracted "${result.recipe.title}" into KitchenAI`);
    } catch (err) {
      if (!isAbortError(err)) {
        showToast(
          isTimeoutError(err)
            ? TIMEOUT_USER_MESSAGE
            : 'Could not extract a verified recipe right now — please retry.'
        );
      }
    }
  };

  const handleQuickRecheckCard = async (recipe: Recipe) => {
    if (!isOnline) {
      showToast('Go online to re-check this recipe against web sources.');
      return;
    }
    showToast(`Re-checking "${recipe.title}" from web...`);
    const data = await runLiveWebRecipeSearch(recipe.title);
    if (!data || (data.meals.length === 0 && data.snippets.length === 0)) {
      showToast(`No extra web references found for "${recipe.title}".`);
      return;
    }
    showToast(
      `Verified "${recipe.title}" (${data.meals.length} meal + ${data.snippets.length} web refs).`
    );
  };

  const handleQuickReportCard = async (recipe: Recipe) => {
    const ok = await reportWrongRecipe({
      recipeId: recipe.id,
      title: recipe.title,
      reason: 'User flagged recipe card as inaccurate.',
    });
    showToast(
      ok
        ? `Reported "${recipe.title}" for review.`
        : `Noted "${recipe.title}" for review locally.`
    );
  };

  const openLiveChef = (recipe?: Recipe) => {
    setLiveChefRecipeTitle(
      recipe ? recipe.localizedTitles?.[prefs.languageCode] ?? recipe.title : undefined
    );
    setLiveChefOpen(true);
  };

  const handleSmartSemanticSearch = async () => {
    const q = searchQuery.trim();
    if (!q || !isOnline) return;
    semanticAbortRef.current?.abort();
    const controller = new AbortController();
    semanticAbortRef.current = controller;

    setIsSmartSearching(true);
    try {
      const rankedIds = await semanticMatchRecipes(
        q,
        allRecipes.map((r) => ({
          id: r.id,
          text: `${r.title} ${r.cuisine} ${r.description} ${(r.ingredients ?? []).map((i) => i.name).join(' ')}`,
        })),
        controller.signal
      );
      if (controller.signal.aborted) return;
      setSemanticOrder(rankedIds);
      showToast('Sorted by smart match');
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      setSemanticOrder(null);
      showToast('Showing instant local matches');
    } finally {
      if (semanticAbortRef.current === controller) {
        setIsSmartSearching(false);
      }
    }
  };

  const filteredRecipes = useMemo(() => {
    const q = debouncedSearchQuery.trim().toLowerCase();
    let list = allRecipes.filter((r) => {
      if (cuisineFilter === 'Sweets & Desserts') {
        const isSweetOrDessert =
          r.category === 'Sweets' || r.cuisine === 'Sweets' || r.cuisine === 'Cakes & Baking';
        if (!isSweetOrDessert) return false;
        if (sweetsSubFilter === 'Sri Lankan' && r.cuisine !== 'Sri Lankan') return false;
        if (sweetsSubFilter === 'Indian' && r.cuisine !== 'Indian') return false;
      } else if (cuisineFilter !== 'All' && r.cuisine !== cuisineFilter) {
        return false;
      }
      if (continentFilter !== 'All' && r.continent !== continentFilter) return false;
      if (!q || semanticOrder) return true;
      const hay = [
        r.title,
        ...Object.values(r.localizedTitles ?? {}),
        r.description,
        r.cuisine,
        r.category ?? '',
        r.continent ?? '',
        r.regionLabel ?? '',
        ...(r.ingredients ?? []).map((i) => i.name),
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
  }, [allRecipes, cuisineFilter, sweetsSubFilter, continentFilter, debouncedSearchQuery, semanticOrder]);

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

  const handleAddRecipeToShoppingList = (recipe: Recipe, servings: number) => {
    setShoppingList((prev) => addRecipeIngredientsToList(prev, recipe, servings));
    triggerHaptic('success');
    showToast(`Added "${recipe.title}" ingredients to Shopping List.`);
  };

  const handleQuickPlanMeal = (recipe: Recipe, servings: number) => {
    setMealPlan((prev) => assignMealPlanSlot(prev, 'Mon', 'Dinner', recipe, servings));
    triggerHaptic('success');
    showToast(`Planned "${recipe.title}" for Monday Dinner — edit in Saved.`);
  };

  const handleAddCustomShoppingItem = (name: string, qty: string, unit: string): string | null => {
    const res = addCustomShoppingItem(shoppingList, name, qty, unit);
    if (res.error) return res.error;
    setShoppingList(res.items);
    return null;
  };

  const handleGenerateWeeklyShoppingList = () => {
    const map = new Map<string, Recipe>();
    for (const r of allRecipes) map.set(r.id, r);
    setShoppingList((prev) => buildWeeklyShoppingList(prev, mealPlan, map));
    triggerHaptic('success');
    showToast('Weekly meal plan ingredients added to Shopping List.');
  };

  const navItems: Array<{id: AppTab; label: string; shortLabel: string; icon: typeof Compass}> = [
    {id: 'discover', label: labels.discover, shortLabel: labels.discover, icon: Compass},
    {id: 'kitchen-ai', label: labels.kitchenAi, shortLabel: 'AI Chef', icon: ChefHat},
    {id: 'course', label: '30-Day Course', shortLabel: 'Course', icon: GraduationCap},
    {id: 'saved', label: labels.saved, shortLabel: labels.saved, icon: Bookmark},
    {id: 'store', label: 'Store', shortLabel: 'Store', icon: ShoppingBag},
    {id: 'settings', label: labels.settings, shortLabel: labels.settings, icon: Settings},
  ];

  const getRecipeVerifiedCount = (recipe: Recipe) =>
    recipe.confirmedCount + (verifiedMap[recipe.id]?.count ?? 0);

  if (showAdminRoute) {
    return (
      <MotionConfig reducedMotion={prefs.reduceAnimations ? 'always' : 'user'}>
        <ErrorBoundary sectionName="Admin Portal" onReset={exitAdminRoute}>
          <Suspense
            fallback={
              <div className="min-h-screen bg-[#FFF8EE] px-4 py-12 flex items-center justify-center">
                <div className="w-full max-w-md rounded-3xl border border-[#EFE6D5] bg-white p-8 text-center shadow-xs">
                  <p className="text-sm font-semibold text-[#1F2937]">Loading Admin Portal...</p>
                  <p className="mt-1 text-xs text-[#5C6573]">
                    Customers never need to sign in to browse recipes or send an inquiry.
                  </p>
                </div>
              </div>
            }
          >
            <LazyAdminPortal onBackToApp={exitAdminRoute} />
          </Suspense>
        </ErrorBoundary>
      </MotionConfig>
    );
  }

  if (notFoundPath) {
    return (
      <MotionConfig reducedMotion={prefs.reduceAnimations ? 'always' : 'user'}>
        <Suspense fallback={<div className="min-h-screen bg-[#FFF8EE]" />}>
          <LazyNotFoundPage
            missingPath={notFoundPath}
            onGoHome={() => navigateHome('discover')}
            onBrowseRecipes={() => navigateHome('discover')}
          />
        </Suspense>
      </MotionConfig>
    );
  }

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
                width={32}
                height={32}
                decoding="async"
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

              <button
                type="button"
                onClick={() => {
                  setAuthModalMode('signin');
                  setAuthModalOpen(true);
                }}
                aria-label={user ? `Account (${ROLE_LABELS[role]})` : 'Sign In'}
                title={user ? `${userProfile?.displayName || user.email || 'Account'} · ${ROLE_LABELS[role]}` : 'Sign In or Create Account'}
                className={`relative flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-2 sm:px-2.5 text-xs font-bold transition active:scale-95 ${
                  user
                    ? 'border-[#1B7A43]/40 bg-[#ECFDF5] text-[#1B7A43]'
                    : 'border-[#EFE6D5] bg-white text-[#1F2937] hover:border-[#1B7A43]'
                }`}
              >
                <UserIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline whitespace-nowrap">
                  {user
                    ? (userProfile?.displayName?.split(' ')[0] || ROLE_LABELS[role])
                    : 'Sign In'}
                </span>
                {user && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-[#1B7A43] sm:hidden"
                    aria-hidden="true"
                  />
                )}
              </button>
            </div>
          </div>
        </header>

        {/* Main Workspace Canvas */}
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-5 pb-24 sm:px-6 md:pb-12">
          {/* Public Store Announcement Banner (from Firestore publicStore/announcement) */}
          {storeAnnouncement && storeAnnouncement.announcement && !announcementDismissed && (
            <div
              role="status"
              className="mb-4 flex items-center justify-between gap-3 rounded-2xl border border-[#A7F3D0] bg-[#ECFDF5] px-4 py-2.5 text-xs text-[#065F46]"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Megaphone className="h-4 w-4 shrink-0 text-[#1B7A43]" aria-hidden="true" />
                <p className="font-semibold truncate sm:whitespace-normal">
                  {storeAnnouncement.storeName}: {storeAnnouncement.announcement}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('store')}
                  className="font-bold text-[#1B7A43] underline"
                >
                  View Store
                </button>
                <button
                  type="button"
                  onClick={() => setAnnouncementDismissed(true)}
                  aria-label="Dismiss announcement"
                  className="rounded-lg p-1 text-[#065F46] hover:bg-[#1B7A43]/10"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          {isOnline && dbFallbackActive && (
            <div className="mb-4 flex items-center justify-between gap-2 rounded-2xl bg-[#FFFBEB] px-4 py-2 text-xs font-medium text-[#92400E] border border-[#FDE68A]">
              <span>Local preview mode — using built-in browser recipes while backend reconnects.</span>
              <button
                type="button"
                onClick={() => setDbFallbackActive(false)}
                className="shrink-0 font-bold underline"
              >
                Dismiss
              </button>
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
                  width={1200}
                  height={675}
                  loading="eager"
                  decoding="async"
                  fetchPriority="high"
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
                  {([
                    'All',
                    'Sri Lankan',
                    'Indian',
                    'South Asian',
                    'Sweets & Desserts',
                    'Italian',
                    'Fusion',
                    'Cakes & Baking',
                    'Global',
                  ] as const).map((c) => {
                    const active = cuisineFilter === c;
                    return (
                      <button
                        key={c}
                        type="button"
                        onClick={() => {
                          triggerHaptic('light');
                          setCuisineFilter(c);
                          if (c !== 'Sweets & Desserts') setSweetsSubFilter('all');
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

                {/* Sweets & Desserts Sub-Chips */}
                {cuisineFilter === 'Sweets & Desserts' && (
                  <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#92400E] me-1">
                      Sweets Collection:
                    </span>
                    {([
                      {id: 'all', label: 'All Sweets'},
                      {id: 'Sri Lankan', label: 'Sri Lankan Sweets'},
                      {id: 'Indian', label: 'Indian Mithai'},
                    ] as const).map((sub) => {
                      const active = sweetsSubFilter === sub.id;
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => {
                            triggerHaptic('light');
                            setSweetsSubFilter(sub.id);
                          }}
                          className={`rounded-xl px-3.5 py-2 text-xs font-bold transition min-h-[36px] ${
                            active
                              ? 'bg-[#B45309] text-white shadow-xs'
                              : 'bg-white text-[#78350F] border border-[#FDE68A] hover:border-[#B45309]'
                          }`}
                        >
                          {sub.label}
                        </button>
                      );
                    })}
                  </div>
                )}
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
                        const title = recipe.localizedTitles?.[prefs.languageCode] ?? recipe.title;
                        const saved = savedIds.includes(recipe.id);
                        const hasItalianSwap = (recipe.ingredients ?? []).some((i) => i.importedItalian);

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
                              <RecipeVisual recipe={recipe} className="aspect-[4/3] w-full" />

                              <div className="flex flex-1 flex-col p-5">
                                <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs font-medium text-[#5C6573]">
                                  <p>
                                    {recipe.cuisine} · {recipe.prepMinutes + recipe.cookMinutes} min ·{' '}
                                    <span className="tabular-nums">{recipe.nutrition?.calories ?? 340} kcal</span>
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
                            <div className="flex items-center justify-between gap-2 border-t border-[#EFE6D5]/80 bg-[#FFFDF9] px-4 py-2">
                              <button
                                type="button"
                                onClick={() => void handleQuickRecheckCard(recipe)}
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-[#1E40AF] hover:bg-[#EFF6FF] transition"
                              >
                                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                                <span>Re-check Web</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleQuickReportCard(recipe)}
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-[#B91C1C] hover:bg-[#FEF2F2] transition"
                              >
                                <Flag className="h-3 w-3" aria-hidden="true" />
                                <span>Report</span>
                              </button>
                            </div>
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
            <ErrorBoundary sectionName="KitchenAI Chat">
              <Suspense
                fallback={
                  <div className="rounded-3xl border border-[#EFE6D5] bg-white p-10 text-center text-sm font-semibold text-[#5C6573]">
                    Loading Kitchen AI...
                  </div>
                }
              >
                <LazyKitchenAIView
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
              </Suspense>
            </ErrorBoundary>
          )}

          {activeTab === 'course' && (
            <ErrorBoundary sectionName="30-Day Course & Voice">
              <Suspense
                fallback={
                  <div className="rounded-3xl border border-[#EFE6D5] bg-white p-10 text-center text-sm font-semibold text-[#5C6573]">
                    Loading 30-Day Course...
                  </div>
                }
              >
                <LazyCourse30View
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
              </Suspense>
            </ErrorBoundary>
          )}

          {activeTab === 'cookbooks' && (
            <ErrorBoundary sectionName="Cookbooks">
              <Suspense
                fallback={
                  <div className="rounded-3xl border border-[#EFE6D5] bg-white p-10 text-center text-sm font-semibold text-[#5C6573]">
                    Loading Cookbooks...
                  </div>
                }
              >
                <LazyCookbooksView
                  isOnline={isOnline}
                  languageCode={prefs.languageCode}
                  voiceSettings={prefs.voiceSettings ?? DEFAULT_VOICE_SETTINGS}
                  onBack={() => setActiveTab('discover')}
                  onExtractRecipe={handleExtractRecipeFromBook}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          {activeTab === 'saved' && (
            <ErrorBoundary sectionName="Saved Recipes">
              <Suspense
                fallback={
                  <div className="rounded-3xl border border-[#EFE6D5] bg-white p-8 text-center text-sm font-semibold text-[#5C6573]">
                    Loading saved recipes...
                  </div>
                }
              >
                <LazySavedView
                  labels={labels}
                  languageCode={prefs.languageCode}
                  isOnline={isOnline}
                  savedRecipes={savedRecipes}
                  availableRecipes={allRecipes}
                  verifiedRecords={verifiedList}
                  shoppingList={shoppingList}
                  mealPlan={mealPlan}
                  reduceAnimations={prefs.reduceAnimations}
                  onOpenRecipe={(r) => setSelectedRecipe(r)}
                  onGoDiscover={() => setActiveTab('discover')}
                  onOpenCookbooks={() => setActiveTab('cookbooks')}
                  onAddCustomItem={handleAddCustomShoppingItem}
                  onToggleItem={(id) => setShoppingList((prev) => toggleShoppingItem(prev, id))}
                  onRemoveItem={(id) => setShoppingList((prev) => removeShoppingItem(prev, id))}
                  onClearChecked={() => setShoppingList((prev) => clearCheckedShoppingItems(prev))}
                  onClearAllItems={() => setShoppingList([])}
                  onAssignMeal={(day: WeekDay, slot: MealSlot, r: Recipe, servings: number) => {
                    setMealPlan((prev) => assignMealPlanSlot(prev, day, slot, r, servings));
                    showToast(`Planned "${r.title}" for ${day} ${slot}.`);
                  }}
                  onRemoveMeal={(slotKey) => setMealPlan((prev) => removeMealPlanSlot(prev, slotKey))}
                  onGenerateWeeklyList={handleGenerateWeeklyShoppingList}
                  onNotify={showToast}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          {activeTab === 'store' && (
            <ErrorBoundary sectionName="Store">
              <Suspense
                fallback={
                  <div className="rounded-3xl border border-[#EFE6D5] bg-white p-10 text-center text-sm font-semibold text-[#5C6573]">
                    Loading store...
                  </div>
                }
              >
                <LazyStoreView isOnline={isOnline} />
              </Suspense>
            </ErrorBoundary>
          )}

          {activeTab === 'settings' && (
            <ErrorBoundary sectionName="Settings & Health">
              <Suspense
                fallback={
                  <div className="rounded-3xl border border-[#EFE6D5] bg-white p-10 text-center text-sm font-semibold text-[#5C6573]">
                    Loading Settings...
                  </div>
                }
              >
                <LazySettingsView
                  prefs={prefs}
                  onUpdatePrefs={updatePrefs}
                  onOpenLanguageModal={() => setLanguageModalOpen(true)}
                  onResetStorage={handleResetStorage}
                  onOpenAdminPortal={openAdminRoute}
                  onOpenAuthModal={(mode = 'signin') => {
                    setAuthModalMode(mode);
                    setAuthModalOpen(true);
                  }}
                />
              </Suspense>
            </ErrorBoundary>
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
          <div className="grid h-16 grid-cols-6 items-center">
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
        {languageModalOpen && (
          <Suspense fallback={null}>
            <LazyLanguageModal
              open={languageModalOpen}
              selectedCode={prefs.languageCode}
              onSelect={handleSelectLanguage}
              onClose={() => setLanguageModalOpen(false)}
              searchPlaceholder={labels.searchLanguages}
              title={labels.allLanguages}
            />
          </Suspense>
        )}

        {/* Recipe Detail Modal */}
        <AnimatePresence>
          {selectedRecipe && !cookModeState && (
            <ErrorBoundary
              sectionName="Recipe Detail"
              onReset={() => {
                setSelectedRecipeServings(undefined);
                setSelectedRecipe(null);
              }}
            >
              <Suspense fallback={null}>
                <LazyRecipeDetailModal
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
                  onAddToShoppingList={handleAddRecipeToShoppingList}
                  onQuickPlanMeal={handleQuickPlanMeal}
                  onStartCookMode={(recipe, servings) => {
                    setCookModeState({recipe, servings});
                  }}
                  onClose={() => {
                    setSelectedRecipeServings(undefined);
                    setSelectedRecipe(null);
                  }}
                />
              </Suspense>
            </ErrorBoundary>
          )}
        </AnimatePresence>

        {/* Full-Screen Distraction-Free Cook Mode */}
        {cookModeState && (
          <ErrorBoundary
            sectionName="Cook Mode & Voice"
            onReset={() => setCookModeState(null)}
          >
            <Suspense fallback={null}>
              <LazyCookModeOverlay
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
            </Suspense>
          </ErrorBoundary>
        )}

        {/* Live Kitchen Camera & Voice Coach Modal */}
        <AnimatePresence>
          {liveChefOpen && (
            <ErrorBoundary
              sectionName="Camera Coach"
              onReset={() => setLiveChefOpen(false)}
            >
              <Suspense fallback={null}>
                <LazyLiveChefModal
                  languageCode={prefs.languageCode}
                  recipeTitle={liveChefRecipeTitle}
                  voiceSettings={prefs.voiceSettings ?? DEFAULT_VOICE_SETTINGS}
                  aiEffort={prefs.aiEffort ?? 'fast'}
                  reduceAnimations={prefs.reduceAnimations}
                  onClose={() => setLiveChefOpen(false)}
                />
              </Suspense>
            </ErrorBoundary>
          )}
        </AnimatePresence>

        {/* Cooking Problem Rescue Solver Modal (10 Quick-Tap Chips + AI) */}
        <AnimatePresence>
          {rescueModalOpen && (
            <ErrorBoundary
              sectionName="Rescue Solver"
              onReset={() => setRescueModalOpen(false)}
            >
              <Suspense fallback={null}>
                <LazyRescueSolverModal
                  languageCode={prefs.languageCode}
                  aiEffort={prefs.aiEffort ?? 'fast'}
                  reduceAnimations={prefs.reduceAnimations}
                  onClose={() => setRescueModalOpen(false)}
                />
              </Suspense>
            </ErrorBoundary>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {nearbyStoresOpen && (
            <ErrorBoundary
              sectionName="Live Map & Stores"
              onReset={() => setNearbyStoresOpen(false)}
            >
              <Suspense fallback={null}>
                <LazyNearbyStoresSheet
                  isOpen={nearbyStoresOpen}
                  onClose={() => setNearbyStoresOpen(false)}
                />
              </Suspense>
            </ErrorBoundary>
          )}
        </AnimatePresence>

        {authModalOpen && (
          <ErrorBoundary sectionName="Account & Sign In" onReset={() => setAuthModalOpen(false)}>
            <Suspense fallback={null}>
              <LazyAuthModal
                open={authModalOpen}
                initialMode={authModalMode}
                onClose={() => setAuthModalOpen(false)}
                onOpenStaffPortal={openAdminRoute}
              />
            </Suspense>
          </ErrorBoundary>
        )}
      </div>
    </MotionConfig>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <KitchenAIApp />
    </AuthProvider>
  );
}
