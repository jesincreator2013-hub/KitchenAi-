import {EQUIPMENT_OPTIONS} from './equipmentService';
import type {
  AIEffort,
  AllergyFlag,
  ContinentType,
  CountryPricing,
  CuisineType,
  EquipmentId,
  MealGoal,
  SpiceLevel,
} from '../types/kitchen';

export type MaxCookTime = 0 | 10 | 20 | 30 | 60;

export interface KitchenAdvancedSettings {
  servings: number;
  budgetCap: string;
  maxMinutes: MaxCookTime;
  cuisine: CuisineType | 'All';
  continent: ContinentType | 'All';
  inventFusion: boolean;
  includeIngredients: string[];
  excludeAllergies: AllergyFlag[];
  mealGoal: MealGoal;
  spiceIndex: 0 | 1 | 2;
  onePotOnly: boolean;
  noOvenWorkaround: boolean;
  aiEffort: AIEffort;
}

export const SPICE_INDEX_TO_LEVEL: Record<0 | 1 | 2, SpiceLevel> = {
  0: 'Mild',
  1: 'Medium',
  2: 'Sri Lankan Spicy',
};

export const SPICE_INDEX_LABELS: Record<0 | 1 | 2, string> = {
  0: 'Kid-Mild',
  1: 'Medium',
  2: 'Sri Lankan Spicy',
};

export const ADVANCED_ALLERGIES: Array<{id: AllergyFlag; label: string}> = [
  {id: 'dairy', label: 'Dairy'},
  {id: 'nuts', label: 'Nuts'},
  {id: 'gluten', label: 'Gluten'},
  {id: 'egg', label: 'Egg'},
  {id: 'shellfish', label: 'Shellfish'},
];

export const ADVANCED_CONTINENTS: Array<{id: ContinentType | 'All'; label: string}> = [
  {id: 'All', label: 'Any Region'},
  {id: 'Asia', label: 'Asia'},
  {id: 'Europe', label: 'Europe'},
  {id: 'Africa', label: 'Africa'},
  {id: 'North America', label: 'N. America'},
  {id: 'South America', label: 'S. America'},
  {id: 'Oceania', label: 'Oceania'},
];

export function spiceLevelToIndex(level: SpiceLevel): 0 | 1 | 2 {
  if (level === 'Mild') return 0;
  if (level === 'Sri Lankan Spicy') return 2;
  return 1;
}

export function createDefaultAdvancedSettings(
  defaultMealGoal: MealGoal = 'Balanced',
  defaultSpiceLevel: SpiceLevel = 'Medium',
  defaultAiEffort: AIEffort = 'fast'
): KitchenAdvancedSettings {
  return {
    servings: 2,
    budgetCap: '',
    maxMinutes: 0,
    cuisine: 'All',
    continent: 'All',
    inventFusion: false,
    includeIngredients: [],
    excludeAllergies: [],
    mealGoal: defaultMealGoal,
    spiceIndex: spiceLevelToIndex(defaultSpiceLevel),
    onePotOnly: false,
    noOvenWorkaround: false,
    aiEffort: defaultAiEffort,
  };
}

export function countActiveAdvancedSettings(
  settings: KitchenAdvancedSettings,
  defaults: KitchenAdvancedSettings,
  equipment: EquipmentId[],
  defaultEquipment: EquipmentId[]
): number {
  let count = 0;
  if (settings.servings !== defaults.servings) count++;
  if (settings.budgetCap.trim() !== '') count++;
  if (settings.maxMinutes !== 0) count++;
  if (settings.cuisine !== 'All') count++;
  if (settings.continent !== 'All') count++;
  if (settings.inventFusion) count++;
  if (settings.includeIngredients.length > 0) count++;
  if (settings.excludeAllergies.length > 0) count++;
  if (settings.mealGoal !== defaults.mealGoal) count++;
  if (settings.spiceIndex !== defaults.spiceIndex) count++;
  if (settings.onePotOnly) count++;
  if (settings.noOvenWorkaround) count++;
  if (settings.aiEffort !== defaults.aiEffort) count++;

  const eqA = [...equipment].sort().join(',');
  const eqB = [...defaultEquipment].sort().join(',');
  if (eqA !== eqB) count++;

  return count;
}

const KNOWN_PANTRY_KEYWORDS = [
  'eggs',
  'egg',
  'rice',
  'pasta',
  'spaghetti',
  'noodles',
  'chicken',
  'fish',
  'tuna',
  'prawn',
  'prawns',
  'lentils',
  'dhal',
  'parippu',
  'chickpeas',
  'beans',
  'tofu',
  'onion',
  'shallot',
  'tomato',
  'garlic',
  'ginger',
  'potato',
  'carrot',
  'leeks',
  'spinach',
  'cabbage',
  'coconut milk',
  'coconut',
  'curry leaves',
  'basil',
  'lime',
  'lemon',
  'chili',
  'chilli',
  'cheese',
  'parmesan',
  'butter',
  'milk',
  'flour',
  'bread',
  'roti',
  'banana',
  'chocolate',
  'cocoa',
  'sugar',
  'oats',
  'eggplant',
  'mushroom',
  'paneer',
];

/**
 * Extracts pantry ingredients cleanly from free-form multilingual prompt text
 * merged with explicit Include-Only chips.
 */
export function extractIngredientsFromPrompt(
  promptText: string,
  includeIngredients: string[]
): string[] {
  const result: string[] = [];
  const pushUnique = (item: string) => {
    const clean = item.trim();
    if (!clean) return;
    if (!result.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      result.push(clean.charAt(0).toUpperCase() + clean.slice(1));
    }
  };

  for (const ing of includeIngredients) pushUnique(ing);

  const lower = promptText.toLowerCase();
  for (const kw of KNOWN_PANTRY_KEYWORDS) {
    if (new RegExp(`\\b${kw}\\b`, 'i').test(lower)) {
      pushUnique(kw);
    }
  }

  // Also grab simple comma-separated segments like "egg, rice, onion"
  if (result.length === 0 && promptText.trim()) {
    const pieces = promptText
      .split(/[,+•|/]+|\band\b/i)
      .map((s) => s.replace(/[^a-zA-Z\u0B80-\u0BFF\u0D80-\u0DFF\s-]/g, '').trim())
      .filter((s) => s.length >= 2 && s.length <= 24);
    for (const p of pieces.slice(0, 6)) {
      pushUnique(p);
    }
  }

  return result.slice(0, 12);
}

export interface MergedRecipePrompt {
  ingredients: string[];
  freeText: string;
  cuisine: CuisineType | 'All';
  mealGoal: MealGoal;
  spiceLevel: SpiceLevel;
  inventFusion: boolean;
  servings: number;
  effectiveEquipment: EquipmentId[];
  aiEffort: AIEffort;
}


/**
 * Merges the Simple Prompt text, optional quick craving chip, and all active
 * Advanced Settings into one clean structured request for aiAdapter.ts.
 */
export function buildMergedRecipePrompt(input: {
  promptText: string;
  activeCraving?: string;
  settings: KitchenAdvancedSettings;
  equipment: EquipmentId[];
  country: Pick<CountryPricing, 'countryName' | 'currencyCode' | 'currencySymbol'>;
}): MergedRecipePrompt {
  const {promptText, activeCraving, settings, equipment, country} = input;

  const ingredients = extractIngredientsFromPrompt(
    [promptText, activeCraving ?? ''].join(' '),
    settings.includeIngredients
  );

  // If "No Oven Workaround" is enabled, explicitly exclude oven from effective equipment
  // so deterministic adaptation always flags and rewrites baking steps to stovetop/steamer.
  const effectiveEquipment = settings.noOvenWorkaround
    ? equipment.filter((e) => e !== 'oven')
    : [...equipment];

  const constraints: string[] = [];
  if (promptText.trim()) constraints.push(promptText.trim());
  if (activeCraving?.trim()) constraints.push(`Craving style: ${activeCraving.trim()}`);
  constraints.push(`Servings: ${settings.servings}`);
  if (settings.budgetCap.trim()) {
    constraints.push(
      `Budget cap: under ${country.currencySymbol.trim()}${settings.budgetCap.trim()} ${country.currencyCode} (${country.countryName})`
    );
  }
  if (settings.maxMinutes > 0) {
    constraints.push(`Max cooking time: ${settings.maxMinutes >= 60 ? '60+ min' : `${settings.maxMinutes} min`}`);
  }
  if (settings.continent !== 'All') {
    constraints.push(`Region focus: ${settings.continent}`);
  }
  if (settings.includeIngredients.length > 0) {
    constraints.push(`Must include: ${settings.includeIngredients.join(', ')}`);
  }
  if (settings.excludeAllergies.length > 0) {
    constraints.push(`Strictly exclude allergens: ${settings.excludeAllergies.join(', ')}`);
  }
  if (settings.onePotOnly) {
    constraints.push('One-pot / single-pan workflow only');
  }
  if (settings.noOvenWorkaround) {
    constraints.push('No oven available — provide stovetop/steamer workaround');
  }
  if (effectiveEquipment.length > 0) {
    const eqNames = effectiveEquipment
      .map((id) => EQUIPMENT_OPTIONS.find((o) => o.id === id)?.label ?? id)
      .join(', ');
    constraints.push(`Available equipment: ${eqNames}`);
  }

  return {
    ingredients: ingredients.length > 0 ? ingredients : ['Eggs', 'Onion', 'Tomato'],
    freeText: constraints.join(' | '),
    cuisine: settings.cuisine,
    mealGoal: settings.mealGoal,
    spiceLevel: SPICE_INDEX_TO_LEVEL[settings.spiceIndex],
    inventFusion: settings.inventFusion,
    servings: settings.servings,
    effectiveEquipment,
    aiEffort: settings.aiEffort,
  };
}
