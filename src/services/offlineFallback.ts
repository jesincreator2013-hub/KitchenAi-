import {TASTE_MATCH_SWAPS} from '../data/substitutions';
import {get3VideoTutorials} from './videoLinks';
import type {CuisineType, Ingredient, MealGoal, Recipe, RecipeStep} from '../types/kitchen';

type CookingMethod = 'baking' | 'soup' | 'curry' | 'stirfry' | 'grill' | 'skillet';

function inferCookingMethod(queryText: string, ingredients: string[]): CookingMethod {
  const hay = `${queryText} ${ingredients.join(' ')}`.toLowerCase();
  if (/\b(cake|bake|muffin|brownie|cookie|sponge|pastry|bread|cupcake|loaf)\b/.test(hay)) {
    return 'baking';
  }
  if (/\b(soup|broth|stew|ramen|congee|porridge|chowder|pho)\b/.test(hay)) {
    return 'soup';
  }
  if (/\b(curry|masala|korma|vindaloo|dhal|parippu|gravy|coconut milk)\b/.test(hay)) {
    return 'curry';
  }
  if (/\b(fried rice|koththu|kottu|noodle|pasta|spaghetti|wok|stir[- ]?fry|pad thai|chow mein)\b/.test(hay)) {
    return 'stirfry';
  }
  if (/\b(grill|roast|bbq|tandoori|air[- ]?fry|baked)\b/.test(hay)) {
    return 'grill';
  }
  return 'skillet';
}

function classifyIngredient(
  rawName: string,
  idx: number
): {
  category: Ingredient['category'];
  unit: string;
  baseQuantity: number;
  spiceScaleMode: Ingredient['spiceScaleMode'];
  basePriceUSD: number;
  allergyFlags: Ingredient['allergyFlags'];
  substitutions: Ingredient['substitutions'];
} {
  const lower = rawName.toLowerCase();
  const isProtein = /\b(chicken|beef|pork|turkey|lamb|mutton|duck|fish|tuna|salmon|prawn|shrimp|egg|eggs|tofu|paneer|lentil|dhal|parippu|chickpea|bean)\b/.test(lower);
  const isGrain = /\b(rice|pasta|spaghetti|noodle|flour|oats|bread|roti|quinoa|couscous|semolina)\b/.test(lower);
  const isSpice = /\b(salt|pepper|chili|chilli|turmeric|cumin|coriander|cinnamon|cardamom|paprika|spice|curry powder|masala|soy sauce)\b/.test(lower);
  const isDairy = /\b(milk|cream|cheese|parmesan|butter|yogurt|curd|ghee|ricotta)\b/.test(lower);
  const isOil = /\b(oil|coconut oil|olive oil|ghee)\b/.test(lower);

  const swaps =
    lower.includes('parmesan') || lower.includes('pecorino')
      ? TASTE_MATCH_SWAPS.parmesan
      : lower.includes('heavy cream') || lower.includes('cream')
        ? TASTE_MATCH_SWAPS['heavy-cream']
        : lower.includes('basil')
          ? TASTE_MATCH_SWAPS['fresh-basil']
          : lower.includes('olive oil')
            ? TASTE_MATCH_SWAPS['olive-oil']
            : lower.includes('ricotta')
              ? TASTE_MATCH_SWAPS.ricotta
              : lower.includes('butter')
                ? TASTE_MATCH_SWAPS.butter
                : lower.includes('egg')
                  ? TASTE_MATCH_SWAPS.egg
                  : [];

  const allergyFlags: Ingredient['allergyFlags'] = [];
  if (isDairy && !lower.includes('coconut milk')) allergyFlags.push('dairy');
  if (/\b(egg|eggs)\b/.test(lower)) allergyFlags.push('egg');
  if (/\b(wheat|flour|pasta|spaghetti|bread|noodle|soy sauce)\b/.test(lower)) allergyFlags.push('gluten');
  if (/\b(peanut|cashew|almond|walnut|nut)\b/.test(lower)) allergyFlags.push('nuts');
  if (/\b(prawn|shrimp|crab|lobster|shellfish)\b/.test(lower)) allergyFlags.push('shellfish');
  if (/\b(soy|tofu|edamame)\b/.test(lower)) allergyFlags.push('soy');

  if (isOil) {
    return {
      category: 'oil',
      unit: 'tbsp',
      baseQuantity: 1.5,
      spiceScaleMode: 'linear',
      basePriceUSD: 0.25,
      allergyFlags,
      substitutions: swaps,
    };
  }
  if (lower.includes('salt')) {
    return {
      category: 'pantry',
      unit: 'tsp',
      baseQuantity: 0.75,
      spiceScaleMode: 'salt',
      basePriceUSD: 0.08,
      allergyFlags,
      substitutions: swaps,
    };
  }
  if (isSpice) {
    return {
      category: 'spice',
      unit: lower.includes('sauce') ? 'tbsp' : 'tsp',
      baseQuantity: 1,
      spiceScaleMode: 'spice',
      basePriceUSD: 0.2,
      allergyFlags,
      substitutions: swaps,
    };
  }
  if (lower.includes('egg')) {
    return {
      category: 'protein',
      unit: 'pcs',
      baseQuantity: 2,
      spiceScaleMode: 'linear',
      basePriceUSD: 0.5,
      allergyFlags,
      substitutions: swaps,
    };
  }
  if (lower.includes('coconut milk') || lower === 'milk') {
    return {
      category: 'pantry',
      unit: 'ml',
      baseQuantity: 200,
      spiceScaleMode: 'linear',
      basePriceUSD: 0.85,
      allergyFlags,
      substitutions: swaps,
    };
  }
  if (isProtein) {
    return {
      category: 'protein',
      unit: 'g',
      baseQuantity: 220,
      spiceScaleMode: 'linear',
      basePriceUSD: 1.65,
      allergyFlags,
      substitutions: swaps,
    };
  }
  if (isGrain) {
    return {
      category: 'grain',
      unit: 'g',
      baseQuantity: 180,
      spiceScaleMode: 'linear',
      basePriceUSD: 0.55,
      allergyFlags,
      substitutions: swaps,
    };
  }

  return {
    category: idx === 0 ? 'protein' : 'produce',
    unit: 'g',
    baseQuantity: idx < 2 ? 150 : 80,
    spiceScaleMode: 'linear',
    basePriceUSD: idx === 0 ? 0.95 : 0.45,
    allergyFlags,
    substitutions: swaps,
  };
}

function buildStepsForMethod(
  method: CookingMethod,
  lead: string,
  allItems: string[],
  hasMeat: boolean
): RecipeStep[] {
  const joined = allItems.join(', ');
  const safetyNote = hasMeat
    ? 'Verify internal meat/poultry temperature reaches 74°C (165°F) with zero pink center.'
    : undefined;

  switch (method) {
    case 'baking':
      return [
        {
          index: 1,
          instruction: `Preheat oven to 175°C (350°F) and line a pan, or grease a heavy lidded pot for stovetop steaming. Measure ${joined}.`,
          durationSeconds: 180,
          timerLabel: 'Prep Batter',
        },
        {
          index: 2,
          instruction: `Whisk wet ingredients gently until glossy, then fold in dry pantry ingredients (${allItems.slice(0, 4).join(', ')}) just until smooth without overmixing.`,
          durationSeconds: 180,
          timerLabel: 'Mix Smoothly',
        },
        {
          index: 3,
          instruction: 'Bake 25–30 minutes (or steam over very low heat in a covered heavy pot for 32 minutes) until a toothpick inserted in the center comes out clean.',
          durationSeconds: 1500,
          timerLabel: 'Bake / Steam',
          tip: 'Let rest 10 minutes on a rack before slicing so structure sets cleanly.',
        },
      ];
    case 'soup':
      return [
        {
          index: 1,
          instruction: `Chop ${joined} evenly so aromatics soften quickly and main ingredients cook at the same pace.`,
        },
        {
          index: 2,
          instruction: 'Warm 1 tbsp oil over medium heat. Sauté aromatics (garlic, onion, ginger) for 2 minutes until fragrant.',
          durationSeconds: 120,
          timerLabel: 'Sweat Aromatics',
        },
        {
          index: 3,
          instruction: `Add ${lead} plus 450 ml warm water or broth. Simmer gently for 10–12 minutes until tender and flavorful.`,
          durationSeconds: 600,
          timerLabel: 'Simmer Broth',
          safetyNote,
        },
        {
          index: 4,
          instruction: 'Fold in delicate greens, black pepper, and lime/acid off heat. Taste and serve piping hot.',
          durationSeconds: 120,
          timerLabel: 'Finish & Season',
        },
      ];
    case 'curry':
      return [
        {
          index: 1,
          instruction: `Wash, trim, and cut ${joined} into uniform pieces.`,
        },
        {
          index: 2,
          instruction: 'Heat 1 tbsp oil over medium heat. Temper onion, garlic, curry leaves, and whole/ground spices for 90 seconds until aromatic.',
          durationSeconds: 90,
          timerLabel: 'Temper Spices',
        },
        {
          index: 3,
          instruction: `Coat ${lead} in the spice base and sear 3–4 minutes to lock in savory depth.`,
          durationSeconds: 240,
          timerLabel: `Sear ${lead}`,
          safetyNote,
        },
        {
          index: 4,
          instruction: 'Pour in coconut milk or warm water, reduce flame to low-medium, and simmer gently for 8–10 minutes until rich and glossy. Finish with lime juice.',
          durationSeconds: 480,
          timerLabel: 'Simmer Curry',
        },
      ];
    case 'stirfry':
      return [
        {
          index: 1,
          instruction: `Prep everything before turning up the flame: slice/portion ${joined} within arm's reach of the stove.`,
        },
        {
          index: 2,
          instruction: 'Heat a wide wok or frying pan over medium-high heat with 1 tbsp oil. Stir-fry garlic, onion, and spices 60 seconds until golden.',
          durationSeconds: 60,
          timerLabel: 'Aromatics Flash',
        },
        {
          index: 3,
          instruction: `Add ${lead} and toss briskly 3–4 minutes until seared and tender (scramble eggs separately on the side if included).`,
          durationSeconds: 240,
          timerLabel: `Sear ${lead}`,
          safetyNote,
        },
        {
          index: 4,
          instruction: 'Fold in cooked rice/noodles and remaining vegetables, season with pepper/soy/salt, and toss 2 minutes over high heat until smoky.',
          durationSeconds: 120,
          timerLabel: 'Wok Toss',
        },
      ];
    case 'grill':
      return [
        {
          index: 1,
          instruction: `Pat ${lead} dry and rub thoroughly with spices, salt, pepper, oil, and ${allItems.slice(1, 4).join(', ') || 'garlic and herbs'}.`,
        },
        {
          index: 2,
          instruction: 'Preheat pan, grill, oven (200°C), or air fryer (190°C) until hot.',
          durationSeconds: 180,
          timerLabel: 'Preheat Grill',
        },
        {
          index: 3,
          instruction: `Roast or sear ${lead} for 12–16 minutes, turning halfway, until deeply caramelized on the edges.`,
          durationSeconds: 780,
          timerLabel: `Roast ${lead}`,
          safetyNote,
        },
        {
          index: 4,
          instruction: 'Rest 5 minutes before slicing and finish with fresh lime or herbs.',
          durationSeconds: 300,
          timerLabel: 'Rest & Plate',
        },
      ];
    default:
      return [
        {
          index: 1,
          instruction: `Prep and chop ${joined} into even bite-sized pieces so everything cooks evenly in one pan.`,
        },
        {
          index: 2,
          instruction: 'Warm 1 tbsp cooking oil over medium heat. Sizzle aromatics (garlic, onion, or herbs) until fragrant and translucent.',
          durationSeconds: 150,
          timerLabel: 'Sauté Base',
        },
        {
          index: 3,
          instruction: `Add ${lead} and sear briskly 4–5 minutes until lightly browned and juicy.`,
          durationSeconds: 300,
          timerLabel: `Cook ${lead}`,
          safetyNote,
        },
        {
          index: 4,
          instruction: 'Fold in remaining ingredients, season with salt, pepper, and a splash of warm water or citrus. Simmer 3 minutes until glossy and cohesive.',
          durationSeconds: 180,
          timerLabel: 'Glaze & Serve',
        },
      ];
  }
}

/**
 * Deterministic custom recipe builder using the user's ACTUAL typed ingredients
 * and inferred cooking method rules — guarantees every custom dish or ingredient
 * combination produces a real, cookable guide with swaps, pricing, and 3 video links.
 */
export function composeOfflineRecipe(
  ingredientsInput: string[],
  languageCode: string,
  preferredCuisine: CuisineType | 'All',
  inventFusion: boolean,
  mealGoal: MealGoal,
  freeText?: string
): Recipe {
  let cleaned = ingredientsInput
    .map((x) => x.trim())
    .filter((x) => x.length >= 2);

  if (cleaned.length === 0 && freeText?.trim()) {
    cleaned = freeText
      .split(/[,+|/&•]+|\band\b|\bwith\b/i)
      .map((s) => s.replace(/[^\p{L}\p{N}\s-]/gu, '').trim())
      .filter((s) => s.length >= 2 && s.length <= 28)
      .slice(0, 6);
  }

  if (cleaned.length === 0) {
    cleaned = ['Eggs', 'Onion', 'Garlic'];
  }

  const method = inferCookingMethod(freeText || '', cleaned);
  const formattedItems = cleaned.map((item) => item.charAt(0).toUpperCase() + item.slice(1));
  const lead = formattedItems[0];
  const secondary = formattedItems[1];

  const customDishFromPrompt =
    freeText &&
    freeText.trim().length >= 3 &&
    freeText.trim().length <= 48 &&
    !freeText.includes('|') &&
    !/[,;]/.test(freeText)
      ? freeText.trim().replace(/\b\w/g, (c) => c.toUpperCase())
      : '';

  const methodNoun =
    method === 'baking'
      ? 'Baked Loaf / Cake'
      : method === 'soup'
        ? 'Simmered Soup'
        : method === 'curry'
          ? 'Spiced Curry'
          : method === 'stirfry'
            ? 'Wok Stir-Fry'
            : method === 'grill'
              ? 'Charred Roast'
              : 'One-Pan Skillet';

  const title = customDishFromPrompt
    ? customDishFromPrompt
    : inventFusion && secondary
      ? `${lead} & ${secondary} Fusion ${methodNoun}`
      : secondary
        ? `${lead} & ${secondary} ${methodNoun}`
        : `${lead} ${methodNoun}`;

  const id = `custom-${Date.now()}`;
  const cuisine: CuisineType =
    method === 'baking'
      ? 'Cakes & Baking'
      : inventFusion
        ? 'Fusion'
        : preferredCuisine === 'All'
          ? 'Fusion'
          : preferredCuisine;

  const builtIngredients: Ingredient[] = formattedItems.slice(0, 8).map((name, idx) => {
    const info = classifyIngredient(name, idx);
    return {
      id: `custom-${idx}-${name.toLowerCase().replace(/\W+/g, '-')}`,
      name,
      baseQuantity: info.baseQuantity,
      unit: info.unit,
      spiceScaleMode: info.spiceScaleMode,
      category: info.category,
      basePriceUSD: info.basePriceUSD,
      allergyFlags: info.allergyFlags,
      substitutions: info.substitutions,
      importedItalian: info.substitutions.length > 0,
    };
  });

  // Add subtle essential pantry seasoning if user gave only 1–2 raw items
  if (!formattedItems.some((i) => /salt|oil|garlic|onion/i.test(i))) {
    builtIngredients.push({
      id: 'custom-pantry-seasoning',
      name: 'Garlic, Salt & Cooking Oil',
      baseQuantity: 1,
      unit: 'set',
      spiceScaleMode: 'salt',
      category: 'pantry',
      basePriceUSD: 0.25,
      allergyFlags: [],
      substitutions: [],
    });
  }

  const hasMeat = formattedItems.some((t) =>
    /\b(chicken|beef|pork|turkey|lamb|mutton|duck|fish|prawn|shrimp|meat)\b/i.test(t)
  );

  const steps = buildStepsForMethod(method, lead, formattedItems, hasMeat);

  return {
    id,
    title,
    localizedTitles: {
      en: title,
      [languageCode]: title,
    },
    cuisine,
    difficulty: method === 'baking' || method === 'grill' ? 'Medium' : 'Easy',
    prepMinutes: 8,
    cookMinutes: method === 'baking' ? 28 : method === 'curry' ? 18 : 12,
    baseServings: 2,
    description: `Custom ${cuisine} ${methodNoun.toLowerCase()} built around your exact ingredients: ${formattedItems.join(', ')}.`,
    accentColor: method === 'baking' ? '#D97706' : cuisine === 'Italian' ? '#C05621' : '#1B7A43',
    ingredients: builtIngredients,
    steps,
    nutrition: {
      calories: method === 'baking' ? 340 : hasMeat ? 430 : 350,
      proteinG: hasMeat ? 28 : 13,
      carbsG: method === 'baking' ? 48 : 38,
      fatG: 13,
      fiberG: 5,
      oilLevel: 'balanced',
      sugarLevel: method === 'baking' ? 'moderate' : 'balanced',
    },
    videoTutorials: get3VideoTutorials(id, title, title, languageCode),
    tags: [mealGoal, method === 'stirfry' || method === 'skillet' ? 'Quick <20 min' : 'Balanced'],
    confirmedCount: 1,
    verifiedSource: 'offline-composed',
    engineUsed: 'Instant Offline',
    safetyAlerts: hasMeat
      ? ['Verify internal meat/poultry temperature reaches 74°C (165°F) before serving.']
      : undefined,
  };
}
