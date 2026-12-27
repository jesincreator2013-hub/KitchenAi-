import assert from 'node:assert/strict';
import test from 'node:test';
import {
  charIndexToWordIndex,
  groupVoicesByGender,
  hasNativeSystemVoice,
  parseCookVoiceCommand,
  resolveBestSystemVoice,
  splitIntoSpeechChunks,
} from './voiceService.ts';
import {
  buildCloudQwenPayload,
  buildLanguageSystemInstruction,
  clearAIDiagnostics,
  extractDishCandidate,
  getAIDiagnostics,
  normalizeOpenAIChatUrl,
  recordAIDiagnostic,
  resolveLanguageSpec,
} from './aiAdapter.ts';
import {clearOldAiCache} from './localQwenService.ts';
import {
  FUTURE_TINY_MODEL_CANDIDATE,
  getLightweightLocalSlotStatus,
  LIGHTWEIGHT_LOCAL_MAX_MB,
  LIGHTWEIGHT_LOCAL_SLOT_ENABLED,
} from './lightweightLocalSlot.ts';
import {extractRecipeSeedFromChapter, splitBookTextIntoChapters} from './cookbookService.ts';
import {composeOfflineRecipe} from './offlineFallback.ts';
import {translateLive} from './translationService.ts';
import {COOKING_COURSE_30, computeCourseStreak, getUnlockedBadges} from '../data/cookingCourse30.ts';
import {CONTINENT_RECIPES} from '../data/continentRecipes.ts';
import {BAKING_RECIPES} from '../data/bakingRecipes.ts';
import {STARTER_RECIPES} from '../data/starterRecipes.ts';
import {
  getCourseQuizForDay,
  getDefaultSceneForDay,
  inferCourseStepAction,
} from './courseTranslationService.ts';
import {adaptRecipeForEquipment, DEFAULT_EQUIPMENT} from './equipmentService.ts';
import {
  buildMergedRecipePrompt,
  countActiveAdvancedSettings,
  createDefaultAdvancedSettings,
  extractIngredientsFromPrompt,
} from './promptBuilder.ts';
import {customizeRecipeLocally} from './recipeCustomizer.ts';
import {inferContinent, mapMealDbToRecipe} from './recipeRepository.ts';
import {
  runFindSubstitutionTool,
  runGenerateRecipeTool,
  runRescueCookingTool,
  runScaleAndPriceTool,
  runSearchRecipesTool,
} from '../../mcp/kitchenai-mcp-server.ts';

test('parseCookVoiceCommand maps hands-free kitchen phrases accurately', () => {
  assert.deepEqual(parseCookVoiceCommand('Next step please'), {type: 'next'});
  assert.deepEqual(parseCookVoiceCommand('go back'), {type: 'prev'});
  assert.deepEqual(parseCookVoiceCommand('Previous'), {type: 'prev'});
  assert.deepEqual(parseCookVoiceCommand('Repeat that step'), {type: 'repeat'});
  assert.deepEqual(parseCookVoiceCommand('Start timer now'), {type: 'timer'});
  assert.deepEqual(parseCookVoiceCommand('Help me I burned it'), {type: 'help'});
  assert.deepEqual(parseCookVoiceCommand('swap parmesan'), {
    type: 'swap',
    ingredient: 'parmesan',
  });
  assert.deepEqual(parseCookVoiceCommand('random chatter').type, 'unknown');
});

test('computeCourseStreak advances, holds, and resets streaks deterministically', () => {
  const first = computeCourseStreak(
    {completedDays: [], streakCount: 0, lastCompletedDate: null},
    1,
    '2026-12-26'
  );
  assert.equal(first.streakCount, 1);
  assert.deepEqual(first.completedDays, [1]);

  const sameDay = computeCourseStreak(
    {completedDays: [1, 2], streakCount: 3, lastCompletedDate: '2026-12-26'},
    3,
    '2026-12-26'
  );
  assert.equal(sameDay.streakCount, 3);
  assert.deepEqual(sameDay.completedDays, [1, 2, 3]);

  const nextDay = computeCourseStreak(
    {completedDays: [1], streakCount: 3, lastCompletedDate: '2026-12-25'},
    2,
    '2026-12-26'
  );
  assert.equal(nextDay.streakCount, 4);

  const reset = computeCourseStreak(
    {completedDays: [1], streakCount: 5, lastCompletedDate: '2026-12-20'},
    2,
    '2026-12-26'
  );
  assert.equal(reset.streakCount, 1);
});

test('getUnlockedBadges unlocks progressive milestones cleanly', () => {
  assert.equal(getUnlockedBadges(0).length, 0);
  const at1 = getUnlockedBadges(1);
  assert.equal(at1.length >= 1, true);
  const at30 = getUnlockedBadges(30);
  assert.equal(at30.length, 5);
});

test('mapMealDbToRecipe maps ingredients, safety notes, image, and 3 video slots', () => {
  const mapped = mapMealDbToRecipe(
    {
      idMeal: '99999',
      strMeal: 'Spicy Garlic Chicken Pasta',
      strArea: 'Italian',
      strCategory: 'Chicken',
      strMealThumb: 'https://www.themealdb.com/images/media/meals/sample.jpg',
      strInstructions: 'Season chicken with salt. Sear until cooked through. Toss with pasta and parmesan.',
      strIngredient1: 'Chicken breast',
      strMeasure1: '300g',
      strIngredient2: 'Parmesan',
      strMeasure2: '50g',
      strIngredient3: 'Pasta',
      strMeasure3: '250g',
    },
    'en'
  );

  assert.equal(mapped.id, 'mdb-99999');
  assert.equal(mapped.cuisine, 'Italian');
  assert.equal(mapped.imageUrl, 'https://www.themealdb.com/images/media/meals/sample.jpg');
  assert.equal(mapped.videoTutorials.length, 3);
  assert.ok(mapped.ingredients.length >= 3);
  assert.ok((mapped.safetyAlerts?.length ?? 0) > 0, 'Should attach poultry safety note');
  const parmesan = mapped.ingredients.find((i) => i.name.toLowerCase().includes('parmesan'));
  assert.ok(parmesan && parmesan.substitutions.length > 0, 'Should attach local swap for Parmesan');
  assert.equal(mapped.continent, 'Europe');
});

test('resolveBestSystemVoice matches language prefix and Female/Male/Neutral persona', () => {
  const sampleVoices = [
    {name: 'Google US English Female', lang: 'en-US'},
    {name: 'Daniel', lang: 'en-GB'},
    {name: 'Pallavi Tamil', lang: 'ta-IN'},
    {name: 'Valluvar Tamil', lang: 'ta-IN'},
  ];

  const taFemale = resolveBestSystemVoice(sampleVoices, 'ta', 'female');
  assert.equal(taFemale.voice?.name, 'Pallavi Tamil');
  assert.equal(taFemale.pitchMultiplier, 1.0);

  const taMale = resolveBestSystemVoice(sampleVoices, 'ta', 'male');
  assert.equal(taMale.voice?.name, 'Valluvar Tamil');
  assert.equal(taMale.pitchMultiplier, 1.0);

  const frFallback = resolveBestSystemVoice(sampleVoices, 'fr', 'male');
  assert.equal(frFallback.voice, null);
  assert.equal(frFallback.hasNativeLanguageVoice, false);
  assert.equal(frFallback.genderMismatch, true);
  assert.equal(frFallback.pitchMultiplier, 0.78);

  const pitchFallback = resolveBestSystemVoice([{name: 'Generic FR', lang: 'fr-FR'}], 'fr', 'male');
  assert.equal(pitchFallback.voice?.name, 'Generic FR');
  assert.equal(pitchFallback.pitchMultiplier, 0.78);
  assert.equal(pitchFallback.rateMultiplier, 0.95);

  // Never silently hijack Male with a Female voice in the same language
  const noFemaleHijack = resolveBestSystemVoice(
    [{name: 'Google US English Female', lang: 'en-US'}],
    'en',
    'male'
  );
  assert.equal(noFemaleHijack.voice, null);
  assert.equal(noFemaleHijack.genderMismatch, true);
  assert.equal(noFemaleHijack.pitchMultiplier, 0.78);

  const empty = resolveBestSystemVoice([], 'en', 'female');
  assert.equal(empty.voice, null);
  assert.equal(empty.pitchMultiplier, 1.14);
});

test('charIndexToWordIndex maps character offsets accurately to spoken word indexes', () => {
  const text = 'Simmer lentils gently for ten minutes';
  assert.equal(charIndexToWordIndex(text, 0), 0);
  assert.equal(charIndexToWordIndex(text, 7), 1);
  assert.equal(charIndexToWordIndex(text, 15), 2);
  assert.equal(charIndexToWordIndex(text, 999), 5);
  assert.equal(charIndexToWordIndex('', 0), -1);
});

test('inferContinent maps global areas accurately across all 6 continents', () => {
  assert.equal(inferContinent('Sri Lankan'), 'Asia');
  assert.equal(inferContinent('Japanese'), 'Asia');
  assert.equal(inferContinent('Italian'), 'Europe');
  assert.equal(inferContinent('Moroccan'), 'Africa');
  assert.equal(inferContinent('Mexican'), 'North America');
  assert.equal(inferContinent('Brazilian'), 'South America');
  assert.equal(inferContinent('Australian'), 'Oceania');
});

test('getDefaultSceneForDay and getCourseQuizForDay return valid interactive metadata', () => {
  for (const day of COOKING_COURSE_30.slice(0, 10)) {
    const scene = getDefaultSceneForDay(day);
    assert.ok(['knife', 'heat', 'boil', 'stirfry', 'oven', 'sauce'].includes(scene.action));
    assert.ok(['low', 'medium', 'high'].includes(scene.heatLevel));
    const quiz = getCourseQuizForDay(day);
    assert.equal(quiz.options.length, 3);
    assert.ok(quiz.correctIndex >= 0 && quiz.correctIndex < 3);
    assert.ok(quiz.question.length > 5);
  }
});

test('CONTINENT_RECIPES covers all 6 continents with ingredients and 3 video slots', () => {
  const expected = new Set(['Asia', 'Europe', 'Africa', 'North America', 'South America', 'Oceania']);
  const found = new Set(CONTINENT_RECIPES.map((r) => r.continent));
  for (const c of expected) {
    assert.ok(found.has(c as never), `Missing continent recipe for ${c}`);
  }
  for (const r of CONTINENT_RECIPES) {
    assert.ok(r.ingredients.length >= 3, `${r.id} missing ingredients`);
    assert.equal(r.videoTutorials.length, 3, `${r.id} must have 3 tutorial slots`);
    assert.ok(Boolean(r.imageUrl), `${r.id} missing photo URL`);
  }
});

test('groupVoicesByGender and splitIntoSpeechChunks work cleanly across scripts', () => {
  const grouped = groupVoicesByGender(
    [
      {name: 'Daniel', lang: 'en-GB', voiceURI: 'daniel'},
      {name: 'Samantha', lang: 'en-US', voiceURI: 'samantha'},
      {name: 'System Default', lang: 'en-US', voiceURI: 'default'},
    ],
    'en'
  );
  assert.equal(grouped.male.length, 1);
  assert.equal(grouped.female.length, 1);
  assert.equal(grouped.neutral.length, 1);

  const chunks = splitIntoSpeechChunks(
    'Heat oil gently in a wide skillet for one minute. Add chopped onion, garlic, and curry leaves until fragrant and golden brown. Pour in coconut milk and simmer calmly until thick and aromatic.',
    100
  );
  assert.ok(chunks.length >= 2);
});

test('adaptRecipeForEquipment flags missing oven and blender with workarounds', () => {
  const cake = BAKING_RECIPES.find((r) => r.bakingTips && r.bakingTips.ovenTempC > 0) ?? BAKING_RECIPES[0];
  const noOven = adaptRecipeForEquipment(cake, ['gas-stove', 'frying-pan-wok']);
  assert.ok(noOven.missingEquipment.includes('oven'));
  assert.ok(noOven.notes.length > 0);

  const blenderRecipe = {
    ...STARTER_RECIPES[0],
    steps: [{index: 1, instruction: 'Blend tomatoes and cashews in a blender into a smooth paste.'}],
  };
  const noBlender = adaptRecipeForEquipment(blenderRecipe, ['gas-stove']);
  assert.ok(noBlender.missingEquipment.includes('blender-mixer'));
  assert.ok(noBlender.recipe.steps[0].instruction.includes('No Blender Workaround'));
});

test('inferCourseStepAction covers all 13 animated cooking step actions', () => {
  assert.equal(inferCourseStepAction('Wash rice gently under cold water'), 'wash');
  assert.equal(inferCourseStepAction('Chop onions into even dice'), 'chop');
  assert.equal(inferCourseStepAction('Heat the empty pan over medium flame'), 'heat');
  assert.equal(inferCourseStepAction('Bring salted water to a rolling boil'), 'boil');
  assert.equal(inferCourseStepAction('Simmer lentils gently uncovered'), 'simmer');
  assert.equal(inferCourseStepAction('Stir-fry garlic until lightly golden'), 'fry');
  assert.equal(inferCourseStepAction('Mix batter until no dry streaks remain'), 'mix');
  assert.equal(inferCourseStepAction('Pour coconut milk slowly along the rim'), 'pour');
  assert.equal(inferCourseStepAction('Bake in the preheated oven until risen'), 'bake');
  assert.equal(inferCourseStepAction('Rest the dish off heat for 5 minutes'), 'rest');
  assert.equal(inferCourseStepAction('Taste and adjust salt and lime'), 'taste');
  assert.equal(inferCourseStepAction('Plate warm with fresh herbs'), 'plate');
  assert.equal(inferCourseStepAction('Check meat thermometer safety temp 74°C'), 'safety');
});

test('customizeRecipeLocally handles kid-friendly spice, coconut milk swap, one-pot, and scaling', () => {
  const base = STARTER_RECIPES[0];
  const mild = customizeRecipeLocally(base, 'Make it less spicy for kids');
  assert.ok(mild.summary.toLowerCase().includes('kid-friendly'));

  const noCoco = customizeRecipeLocally(
    {
      ...base,
      ingredients: [
        ...base.ingredients,
        {
          id: 'coco-test',
          name: 'Coconut milk',
          baseQuantity: 200,
          unit: 'ml',
          category: 'dairy',
          spiceScaleMode: 'linear',
          allergyFlags: [],
          basePriceUSD: 0.9,
          substitutions: [],
        },
      ],
    },
    "I don't have coconut milk"
  );
  assert.ok(noCoco.recipe.ingredients.some((i) => i.name.toLowerCase().includes('evaporated milk')));

  const onePot = customizeRecipeLocally(base, 'Cook it in one pot / rice cooker');
  assert.equal(onePot.recipe.steps.length, 3);
  assert.ok(onePot.recipe.steps[0].instruction.toLowerCase().includes('rice cooker'));

  const scaled = customizeRecipeLocally(base, 'Scale for 5 people');
  assert.equal(scaled.newServings, 5);
});

test('MCP tool handlers return valid structured payloads across all core tools', () => {
  const searchRes = runSearchRecipesTool({continent: 'Africa', countryCode: 'LK'});
  assert.ok(searchRes.count >= 1);
  assert.equal(searchRes.currency, 'LKR');

  const genRes = runGenerateRecipeTool({
    ingredients: ['Eggs', 'Tomato', 'Onion'],
    equipment: ['gas-stove', 'frying-pan-wok'],
    servings: 2,
    countryCode: 'US',
    languageCode: 'en',
  });
  assert.ok(genRes.recipe.steps.length >= 2);
  assert.equal(genRes.currency, 'USD');

  const subRes = runFindSubstitutionTool({
    ingredient: 'parmesan',
    countryCode: 'LK',
    servings: 2,
  });
  assert.ok(subRes.substitutions.length >= 1);

  const scaleRes = runScaleAndPriceTool({
    recipeIdOrJson: STARTER_RECIPES[0].id,
    servings: 6,
    countryCode: 'IN',
  });
  assert.equal(scaleRes.servings, 6);
  assert.equal(scaleRes.currency, 'INR');

  const rescueRes = runRescueCookingTool({problem: 'Too salty curry', languageCode: 'en'});
  assert.ok(rescueRes.fix.steps.length >= 1);
});

test('promptBuilder counts active filters, extracts multilingual ingredients, and merges constraints cleanly', () => {
  const defaults = createDefaultAdvancedSettings('Balanced', 'Medium');
  assert.equal(countActiveAdvancedSettings(defaults, defaults, DEFAULT_EQUIPMENT, DEFAULT_EQUIPMENT), 0);

  const custom = {
    ...defaults,
    servings: 6,
    budgetCap: '500',
    maxMinutes: 20 as const,
    excludeAllergies: ['dairy', 'nuts'] as const,
    onePotOnly: true,
    noOvenWorkaround: true,
    spiceIndex: 0 as const,
    aiEffort: 'deep' as const,
  };
  const activeCount = countActiveAdvancedSettings(
    {...custom, excludeAllergies: [...custom.excludeAllergies]},
    defaults,
    [...DEFAULT_EQUIPMENT, 'oven'],
    DEFAULT_EQUIPMENT
  );
  assert.equal(activeCount, 9);

  const extracted = extractIngredientsFromPrompt(
    'I have eggs, rice, onion — spicy quick dinner under Rs. 500',
    ['Garlic']
  );
  assert.ok(extracted.some((i) => i.toLowerCase() === 'garlic'));
  assert.ok(extracted.some((i) => i.toLowerCase() === 'eggs'));
  assert.ok(extracted.some((i) => i.toLowerCase() === 'rice'));

  const merged = buildMergedRecipePrompt({
    promptText: 'eggs, rice, onion',
    activeCraving: 'Quick 15m',
    settings: {...custom, excludeAllergies: [...custom.excludeAllergies]},
    equipment: ['gas-stove', 'oven'],
    country: {countryName: 'Sri Lanka', currencyCode: 'LKR', currencySymbol: 'Rs.'},
  });
  assert.equal(merged.servings, 6);
  assert.equal(merged.spiceLevel, 'Mild');
  assert.equal(merged.aiEffort, 'deep');
  assert.ok(!merged.effectiveEquipment.includes('oven'), 'No Oven Workaround must strip oven from effective equipment');
  assert.ok(merged.freeText.includes('Budget cap: under Rs.500 LKR'));
  assert.ok(merged.freeText.includes('Strictly exclude allergens: dairy, nuts'));
  assert.ok(merged.freeText.includes('One-pot / single-pan workflow only'));
});

test('150+ language system instruction, resolveLanguageSpec, translateLive, and non-English voice fallback work cleanly', async () => {
  const siSpec = resolveLanguageSpec('si');
  assert.equal(siSpec.bcp47, 'si-LK');
  assert.equal(siSpec.englishName, 'Sinhala');
  assert.equal(siSpec.nativeName, 'සිංහල');

  const rule = buildLanguageSystemInstruction(siSpec);
  assert.ok(rule.includes('CRITICAL LANGUAGE RULE:'));
  assert.ok(rule.includes('Sinhala (සිංහල, BCP-47: si-LK)'));
  assert.ok(rule.includes('Never reply in English unless the selected language is English.'));
  assert.ok(rule.includes('Keep JSON keys strictly in English'));
  assert.ok(rule.includes('English + Tamil + Sinhala'));

  const arSpec = resolveLanguageSpec('ar-AE');
  assert.equal(arSpec.bcp47, 'ar-AE');
  assert.equal(buildLanguageSystemInstruction(arSpec).includes('ar-AE'), true);

  // English short-circuit in translateLive
  const enLang = {code: 'en', englishName: 'English', nativeName: 'English', rtl: false, region: 'Global', prebundled: true};
  assert.equal(await translateLive('Simmer gently for 5 minutes.', enLang), 'Simmer gently for 5 minutes.');

  // Non-English cache + offline fallback via mocked localStorage & fetch failure
  const store = new Map<string, string>();
  const origStorage = (globalThis as {localStorage?: Storage}).localStorage;
  const origFetch = globalThis.fetch;
  const origNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    (globalThis as {localStorage?: Storage}).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() { return store.size; },
    } as Storage;

    const jaLang = {code: 'ja', englishName: 'Japanese', nativeName: '日本語', rtl: false, region: 'East Asia', prebundled: false};
    const sample = 'Stir fry garlic and onion for 2 minutes.';
    const cacheKey = `tr_${jaLang.code}_${sample.slice(0, 80)}_${sample.length}`;
    store.set(cacheKey, 'にんにくと玉ねぎを2分間炒めます。');
    assert.equal(await translateLive(sample, jaLang), 'にんにくと玉ねぎを2分間炒めます。');

    // Uncached + offline fallback must return original text cleanly without throwing
    store.clear();
    Object.defineProperty(globalThis, 'navigator', {value: {onLine: false}, configurable: true});
    globalThis.fetch = (async () => { throw new Error('offline'); }) as typeof fetch;
    assert.equal(await translateLive(sample, jaLang), sample);
  } finally {
    if (origStorage) (globalThis as {localStorage?: Storage}).localStorage = origStorage;
    else delete (globalThis as {localStorage?: Storage}).localStorage;
    globalThis.fetch = origFetch;
    if (origNavigator) Object.defineProperty(globalThis, 'navigator', origNavigator);
  }

  // Non-English voice resolution must NOT hijack Sinhala/Arabic with an English voice
  const engOnlyVoices = [
    {name: 'Daniel', lang: 'en-GB', voiceURI: 'daniel'},
    {name: 'Samantha', lang: 'en-US', voiceURI: 'samantha'},
  ];
  assert.equal(hasNativeSystemVoice(engOnlyVoices, 'si'), false);
  const siResolved = resolveBestSystemVoice(engOnlyVoices, 'si', 'male');
  assert.equal(siResolved.voice, null);
  assert.equal(siResolved.hasNativeLanguageVoice, false);

  assert.equal(hasNativeSystemVoice(engOnlyVoices, 'en'), true);
  const enResolved = resolveBestSystemVoice(engOnlyVoices, 'en', 'male');
  assert.equal(enResolved.voice?.name, 'Daniel');
  assert.equal(enResolved.hasNativeLanguageVoice, true);
});

test('custom fallback composer uses typed ingredients & cooking methods, extractDishCandidate distinguishes dishes, and Cloud Qwen3 payload formats cleanly', () => {
  // 1) Custom recipe composer must preserve exact typed ingredients (not overwrite with unrelated starter recipe)
  const custom = composeOfflineRecipe(
    ['Eggs', 'Jackfruit', 'Lemongrass', 'Soy Sauce'],
    'en',
    'Fusion',
    false,
    'Balanced',
    'Jackfruit & Lemongrass Fried Rice'
  );
  const ingNames = custom.ingredients.map((i) => i.name.toLowerCase()).join(' ');
  assert.ok(ingNames.includes('jackfruit'), 'Should include jackfruit from user input');
  assert.ok(ingNames.includes('lemongrass'), 'Should include lemongrass from user input');
  assert.ok(custom.steps.some((s) => s.instruction.toLowerCase().includes('wok') || s.instruction.toLowerCase().includes('tossing') || s.instruction.toLowerCase().includes('toss')), 'Should use stir-fry/fried rice cooking method rules');
  assert.equal(custom.videoTutorials.length, 3);

  // Baking rule inference
  const cake = composeOfflineRecipe(['Flour', 'Banana', 'Eggs', 'Sugar'], 'en', 'Cakes & Baking', false, 'Balanced', 'Banana Mug Cake');
  assert.equal(cake.cuisine, 'Cakes & Baking');
  assert.ok(cake.steps.some((s) => s.instruction.toLowerCase().includes('toothpick')));

  // 2) Dish lookup vs pantry leftover prompt detection
  assert.equal(
    extractDishCandidate({
      ingredients: ['Pad', 'Thai'],
      freeText: 'Pad Thai | Servings: 2',
      dishQuery: 'Pad Thai',
      languageCode: 'en',
      languageName: 'English',
      countryCode: 'US',
      currencyCode: 'USD',
      cuisine: 'All',
      spiceLevel: 'Medium',
      mealGoal: 'Balanced',
      inventFusion: false,
      runtimeMode: 'gemini-studio',
    }),
    'Pad Thai'
  );
  assert.equal(
    extractDishCandidate({
      ingredients: ['Eggs', 'Rice', 'Onion'],
      freeText: 'eggs, rice, onion — spicy quick dinner',
      dishQuery: 'eggs, rice, onion — spicy quick dinner',
      languageCode: 'en',
      languageName: 'English',
      countryCode: 'US',
      currencyCode: 'USD',
      cuisine: 'All',
      spiceLevel: 'Medium',
      mealGoal: 'Balanced',
      inventFusion: false,
      runtimeMode: 'gemini-studio',
    }),
    null
  );

  // 3) Real AI Diagnostics recording & Cloud Qwen3 OpenAI-compatible URL/payload formatting
  clearAIDiagnostics();
  recordAIDiagnostic({
    tier: 'Helium',
    model: 'gemini-helium',
    endpoint: '/api/ai/generate-recipe/helium',
    status: 429,
    ok: false,
    message: '429 Rate limit reached on Gemini API.',
    durationMs: 412,
  });
  const log = getAIDiagnostics();
  assert.equal(log.length, 1);
  assert.equal(log[0].status, 429);
  assert.ok(log[0].message.includes('429'));

  assert.equal(
    normalizeOpenAIChatUrl('https://ollama.example.com'),
    'https://ollama.example.com/v1/chat/completions'
  );
  assert.equal(
    normalizeOpenAIChatUrl('https://vllm.example.com/custom/v1/chat/completions'),
    'https://vllm.example.com/custom/v1/chat/completions'
  );
  assert.equal(normalizeOpenAIChatUrl('javascript:alert(1)'), '');

  const fastPayload = buildCloudQwenPayload('Return JSON only.', 'Make lentil curry', 950, 'fast') as {
    model: string;
    aiEffort: string;
    messages: Array<{role: string; content: string}>;
  };
  assert.equal(fastPayload.model, 'qwen3:0.6b');
  assert.equal(fastPayload.aiEffort, 'fast');
  assert.ok(fastPayload.messages[1].content.startsWith('/no_think\n'));

  const deepPayload = buildCloudQwenPayload('Return JSON only.', 'Make lentil curry', 1600, 'deep') as {
    model: string;
    aiEffort: string;
    messages: Array<{role: string; content: string}>;
  };
  assert.equal(deepPayload.model, 'qwen3:0.6b');
  assert.equal(deepPayload.aiEffort, 'deep');
  assert.equal(deepPayload.messages[1].content, 'Make lentil curry');
  assert.ok(!deepPayload.messages[1].content.startsWith('/no_think'));
});

test('cookbook chapter splitter, HTML/Gutenberg cleanup, recipe seed extraction, clearOldAiCache, and disabled tiny slot', async () => {
  const gutenbergHtml = `
    <html><head><title>Test Book</title><style>body{color:red;}</style></head>
    <body>
      <p>*** START OF THE PROJECT GUTENBERG EBOOK CLASSIC COOKERY ***</p>
      <h2>Chapter 1: Garlic Tomato Pasta</h2>
      <p>Ingredients:<br/>2 tbsp olive oil<br/>2 cloves garlic<br/>400 g ripe tomatoes<br/>1 tsp salt</p>
      <p>Simmer tomatoes with warm garlic oil for 12 minutes until glossy.</p>
      <h2>Chapter 2: Cinnamon Sponge Cake</h2>
      <p>Cream butter and sugar until fluffy, fold in flour and eggs gently.</p>
      <p>*** END OF THE PROJECT GUTENBERG EBOOK CLASSIC COOKERY ***</p>
    </body></html>
  `;
  const chapters = splitBookTextIntoChapters(gutenbergHtml, {isHtml: true});
  assert.ok(chapters.length >= 2, 'Should split HTML headings into multiple chapters');
  assert.ok(!chapters.some((c) => c.content.includes('color:red')), 'Should strip style blocks');
  assert.ok(!chapters[0].content.includes('START OF THE PROJECT GUTENBERG'), 'Should strip Gutenberg header envelope');

  const seed = extractRecipeSeedFromChapter(chapters[0].content, 'Classic Cookery');
  assert.ok(seed.ingredients.length >= 2, 'Should extract ingredients from chapter');
  assert.ok(seed.ingredients.join(' ').toLowerCase().includes('garlic') || seed.ingredients.join(' ').toLowerCase().includes('tomato'));

  const repairRes = await clearOldAiCache();
  assert.equal(typeof repairRes.cachesCleared, 'number');
  assert.equal(LIGHTWEIGHT_LOCAL_SLOT_ENABLED, false);
  assert.equal(LIGHTWEIGHT_LOCAL_MAX_MB, 100);
  const slot = getLightweightLocalSlotStatus();
  assert.equal(slot.enabled, false);
  assert.equal(slot.ready, false);
  assert.ok(slot.candidateLabel.includes('SmolLM2-135M'));
  assert.ok(FUTURE_TINY_MODEL_CANDIDATE.approxSizeMb <= 100);
});


