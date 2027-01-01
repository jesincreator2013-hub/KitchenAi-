export type CuisineType =
  | 'Sri Lankan'
  | 'Indian'
  | 'South Asian'
  | 'Italian'
  | 'Fusion'
  | 'Cakes & Baking'
  | 'Sweets'
  | 'Global';

export type ContinentType =
  | 'Asia'
  | 'Europe'
  | 'Africa'
  | 'North America'
  | 'South America'
  | 'Oceania';

export type VoicePersona = 'female' | 'male' | 'neutral';

export interface VoiceSettings {
  persona: VoicePersona;
  rate: number;
  pitch: number;
  engineMode?: 'auto' | 'gemini' | 'kokoro' | 'device';
  geminiQuality?: 'fast' | 'expressive';
  preferredVoiceURI?: string;
  useKokoroNeural?: boolean;
  kokoroVoiceId?: string;
}

export type EquipmentId =
  | 'gas-stove'
  | 'electric-induction'
  | 'rice-cooker'
  | 'pressure-cooker'
  | 'frying-pan-wok'
  | 'blender-mixer'
  | 'microwave'
  | 'oven'
  | 'air-fryer'
  | 'clay-pot'
  | 'mortar-pestle';

export type SpiceScaleMode = 'linear' | 'spice' | 'salt' | 'fixed';

export type MealGoal =
  | 'Balanced'
  | 'Quick <20 min'
  | 'High Protein'
  | 'Low Oil'
  | 'Budget Saver'
  | 'Exam/Sports Fuel';

export type SpiceLevel = 'Mild' | 'Medium' | 'Sri Lankan Spicy';

export type AppTab = 'discover' | 'kitchen-ai' | 'course' | 'cookbooks' | 'saved' | 'store' | 'settings';

export type AllergyFlag = 'dairy' | 'gluten' | 'nuts' | 'egg' | 'shellfish' | 'soy';

export type SafetyTag =
  | 'dairy-free'
  | 'nut-free'
  | 'gluten-free'
  | 'vegetarian'
  | 'vegan';

export interface SubstitutionOption {
  id: string;
  name: string;
  quantityMultiplier: number;
  unit: string;
  flavorNote: string;
  textureNote: string;
  priceMultiplier: number;
  allergySafeTags: SafetyTag[];
  bestFor?: string;
}

export interface Ingredient {
  id: string;
  name: string;
  baseQuantity: number;
  unit: string;
  spiceScaleMode: SpiceScaleMode;
  category:
    | 'protein'
    | 'grain'
    | 'produce'
    | 'dairy'
    | 'spice'
    | 'pantry'
    | 'oil'
    | 'herb';
  basePriceUSD: number;
  allergyFlags: AllergyFlag[];
  substitutions: SubstitutionOption[];
  importedItalian?: boolean;
  amount?: string;
  notes?: string;
}

export interface RecipeStep {
  index: number;
  instruction: string;
  durationSeconds?: number;
  durationMinutes?: number;
  heatLevel?: 'Low' | 'Medium' | 'High';
  timerLabel?: string;
  tip?: string;
  safetyNote?: string;
}

export interface NutritionProfile {
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  fiberG: number;
  oilLevel: 'balanced' | 'moderate' | 'rich';
  sugarLevel: 'balanced' | 'moderate' | 'rich';
}

export interface RecipeVideoTutorial {
  id: string;
  slot: 'quick_short' | 'full_tutorial' | 'local_language';
  title: string;
  languageCode: string;
  searchUrl: string;
  embedYoutubeId?: string;
  watchHint: string;
  requiresInternet: true;
}

export type AIEngineTag =
  | 'TheMealDB Live'
  | 'Helium'
  | 'Gemini 4 Hydrogen'
  | 'Gemini 3 Flash'
  | 'Groq'
  | 'SambaNova'
  | 'Cohere'
  | 'Mistral'
  | 'Qwen3 Cloud'
  | 'Cloudflare AI'
  | 'NVIDIA NIM'
  | 'Instant Offline';

export interface AIDiagnosticEntry {
  id: string;
  timestamp: string;
  tier: string;
  model: string;
  endpoint: string;
  status?: number;
  ok: boolean;
  message: string;
  durationMs: number;
}

export interface BakingTips {
  panSize: string;
  ovenTempC: number;
  ovenTempF: number;
  batterConsistency: string;
  toothpickTest: string;
  noOvenWorkaround: {
    method: 'Stovetop Heavy Pot' | 'Steamer' | 'Pressure Cooker';
    instructions: string;
    minutes: number;
  };
}

export type ConfidenceBadge = 'Verified Local DB' | 'Web Grounded' | 'AI Adapted';

export interface SourceReference {
  title: string;
  url: string;
  source: 'local-db' | 'themealdb' | 'wikipedia' | 'wikibooks' | 'web';
}

export interface Recipe {
  id: string;
  title: string;
  localizedTitles: Record<string, string>;
  cuisine: CuisineType;
  category?: string;
  difficulty: 'Easy' | 'Medium' | 'Chef';
  prepMinutes: number;
  cookMinutes: number;
  baseServings: number;
  description: string;
  imageUrl?: string;
  accentColor: string;
  ingredients: Ingredient[];
  equipment?: string[];
  chefTips?: string[];
  steps: RecipeStep[];
  nutrition: NutritionProfile;
  videoTutorials: RecipeVideoTutorial[];
  tags: MealGoal[];
  confirmedCount: number;
  verifiedSource: 'starter' | 'ai-generated' | 'offline-composed';
  sourceType?: 'db' | 'web' | 'ai';
  engineUsed?: AIEngineTag;
  safetyAlerts?: string[];
  bakingTips?: BakingTips;
  externalSource?: 'themealdb' | 'cloud-cdn';
  continent?: ContinentType;
  regionLabel?: string;
  hasGeneratedPhoto?: boolean;
  confidenceBadge?: ConfidenceBadge;
  sourceUrl?: string;
  sourceRefs?: SourceReference[];
  heatLevel?: 'Low' | 'Medium' | 'High';
}

export interface CountryPricing {
  countryCode: string;
  countryName: string;
  flag: string;
  currencyCode: string;
  currencySymbol: string;
  exchangeMultiplier: number;
  staplePriceOverrides: Record<string, number>;
  budgetPresets: number[];
}

export interface LanguageEntry {
  code: string;
  englishName: string;
  nativeName: string;
  rtl: boolean;
  region: string;
  prebundled: boolean;
}

export interface CookTimer {
  id: string;
  label: string;
  totalSeconds: number;
  remainingSeconds: number;
  running: boolean;
  stepIndex: number;
}

export type AIEffort = 'fast' | 'balanced' | 'deep';

export interface UserPreferences {
  countryCode: string;
  languageCode: string;
  spiceLevel: SpiceLevel;
  mealGoal: MealGoal;
  aiEffort?: AIEffort;
  modelPreference?: string;
  reduceAnimations: boolean;
  customPrices: Record<string, number>;
  aiRuntimeMode: 'gemini-studio' | 'offline-deterministic';
  nvidiaModelId?: string;
  voiceSettings?: VoiceSettings;
  equipment?: EquipmentId[];
  mcpWorkerUrl?: string;
}

export interface VerifiedRecipeRecord {
  recipeId: string;
  title: string;
  confirmedAt: string;
  count: number;
  recipe?: Recipe;
}

export type RescueProblemId =
  | 'salty'
  | 'spicy'
  | 'watery'
  | 'thick'
  | 'burnt'
  | 'undercooked-rice'
  | 'tough-meat'
  | 'curdled'
  | 'cake-sunk'
  | 'cake-dry';

export interface RescueTip {
  id: RescueProblemId;
  title: string;
  summary: string;
  steps: string[];
  seconds: number;
  scienceNote?: string;
}

export type CourseStepAction =
  | 'wash'
  | 'chop'
  | 'heat'
  | 'boil'
  | 'simmer'
  | 'fry'
  | 'mix'
  | 'pour'
  | 'bake'
  | 'rest'
  | 'taste'
  | 'plate'
  | 'safety';

export type CourseSceneAction =
  | 'knife'
  | 'heat'
  | 'boil'
  | 'stirfry'
  | 'oven'
  | 'sauce'
  | CourseStepAction;

export interface CourseQuiz {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
}

export interface CourseDay {
  day: number;
  week: 1 | 2 | 3 | 4;
  weekTitle: string;
  title: string;
  goal: string;
  durationMinutes: number;
  safetyNote: string;
  lessons: string[];
  practiceRecipeQuery?: string;
  practiceRecipeId?: string;
  sceneAction?: CourseSceneAction;
  defaultHeatLevel?: 'low' | 'medium' | 'high';
  ingredientEmoji?: string;
  quiz?: CourseQuiz;
}

export interface CourseBadge {
  id: string;
  title: string;
  requiredDays: number;
  description: string;
}

export interface CourseProgress {
  completedDays: number[];
  streakCount: number;
  lastCompletedDate: string | null;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  sources?: Array<{title?: string; url: string}>;
  modelUsed?: string;
  retryText?: string;
  isTimeout?: boolean;
}

export interface UILabels {
  discover: string;
  kitchenAi: string;
  saved: string;
  settings: string;
  heroEyebrow: string;
  heroTitle: string;
  heroSubtitle: string;
  heroCta: string;
  searchPlaceholder: string;
  allCuisines: string;
  prep: string;
  cook: string;
  servings: string;
  perPlate: string;
  totalEst: string;
  ingredients: string;
  steps: string;
  swap: string;
  swappedTo: string;
  undoSwap: string;
  startCookMode: string;
  confirmedTasty: string;
  watchTutorials: string;
  requiresInternet: string;
  nutritionPerServing: string;
  calories: string;
  protein: string;
  carbs: string;
  fat: string;
  fiber: string;
  oilBalance: string;
  sugarBalance: string;
  whatsInKitchen: string;
  addIngredient: string;
  generateRecipe: string;
  inventNewDish: string;
  allLanguages: string;
  searchLanguages: string;
  helpMessedUp: string;
  readAloud: string;
  nextStep: string;
  prevStep: string;
  finishCooking: string;
  saveRecipe: string;
  savedRecipe: string;
  offlineReady: string;
  askChef: string;
}

export type CookbookTheme = 'cream' | 'sepia' | 'dark';

export interface CookbookChapter {
  id: string;
  title: string;
  content: string;
}

export type CookbookSourceKind = 'starter' | 'gutendex' | 'openlibrary' | 'uploaded';

export interface CookbookItem {
  id: string;
  title: string;
  author: string;
  source: CookbookSourceKind;
  language?: string;
  coverUrl?: string;
  description?: string;
  publishYear?: number;
  readHtmlUrl?: string;
  readTextUrl?: string;
  epubUrl?: string;
  externalUrl?: string;
  chapters?: CookbookChapter[];
  savedOffline?: boolean;
  bookmarkedChapter?: number;
  updatedAt?: string;
}
