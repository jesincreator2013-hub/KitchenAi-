import {getCountryByCode} from '../data/countries';
import type {CountryPricing, Ingredient, Recipe, SubstitutionOption} from '../types/kitchen';

/**
 * Deterministic smart scaling so salt and chili don't overshoot on large batches.
 * - linear: straight ratio
 * - spice: exponent 0.72 above base servings
 * - salt: exponent 0.65 above base servings
 * - fixed: keeps at least 1 unit when scaling small (e.g., whole bay leaf / pot glaze)
 */
export function scaleQuantity(
  baseQuantity: number,
  baseServings: number,
  targetServings: number,
  mode: Ingredient['spiceScaleMode']
): number {
  const safeBase = Math.max(1, baseServings);
  const safeTarget = Math.max(1, Math.min(50, targetServings));
  const ratio = safeTarget / safeBase;

  let raw = baseQuantity * ratio;
  if (ratio > 1) {
    if (mode === 'spice') raw = baseQuantity * Math.pow(ratio, 0.72);
    if (mode === 'salt') raw = baseQuantity * Math.pow(ratio, 0.65);
    if (mode === 'fixed') raw = Math.max(baseQuantity, baseQuantity * Math.sqrt(ratio));
  } else if (mode === 'fixed') {
    raw = Math.max(baseQuantity * 0.5, raw);
  }

  return roundSmart(raw);
}

export function roundSmart(value: number): number {
  if (value >= 100) return Math.round(value / 5) * 5;
  if (value >= 10) return Math.round(value * 2) / 2;
  if (value >= 1) return Math.round(value * 4) / 4;
  return Math.max(0.125, Math.round(value * 8) / 8);
}

export function formatQuantity(value: number): string {
  if (Number.isInteger(value)) return String(value);
  const whole = Math.floor(value);
  const frac = value - whole;
  const fracMap: Array<[number, string]> = [
    [0.25, '¼'],
    [0.33, '⅓'],
    [0.5, '½'],
    [0.67, '⅔'],
    [0.75, '¾'],
  ];
  for (const [target, glyph] of fracMap) {
    if (Math.abs(frac - target) < 0.08) {
      return whole > 0 ? `${whole}${glyph}` : glyph;
    }
  }
  return value.toFixed(1).replace(/\.0$/, '');
}

export function getIngredientBaseLocalCost(
  ingredient: Ingredient,
  country: CountryPricing,
  customPrices: Record<string, number> = {}
): number {
  if (customPrices[ingredient.id] !== undefined && Number.isFinite(customPrices[ingredient.id])) {
    return Math.max(0, customPrices[ingredient.id]);
  }
  if (country.staplePriceOverrides[ingredient.id] !== undefined) {
    return country.staplePriceOverrides[ingredient.id];
  }
  return roundCurrencyAmount(
    ingredient.basePriceUSD * country.exchangeMultiplier,
    country.currencyCode
  );
}

export function roundCurrencyAmount(amount: number, currencyCode: string): number {
  const zeroDecimal = ['LKR', 'JPY', 'KRW', 'INR'].includes(currencyCode);
  if (zeroDecimal) {
    if (currencyCode === 'LKR') return Math.round(amount / 5) * 5;
    return Math.round(amount);
  }
  return Math.round(amount * 100) / 100;
}

export function formatCurrency(amount: number, country: CountryPricing): string {
  try {
    const zeroDecimal = ['LKR', 'INR', 'JPY', 'KRW'].includes(country.currencyCode);
    const formatted = new Intl.NumberFormat(
      country.countryCode === 'LK' ? 'en-LK' : 'en-US',
      {
        minimumFractionDigits: zeroDecimal ? 0 : 2,
        maximumFractionDigits: zeroDecimal ? 0 : 2,
      }
    ).format(Math.abs(amount));
    const sign = amount < 0 ? '-' : '';
    return `${sign}${country.currencySymbol}${country.currencySymbol.length > 2 ? '' : ''}${formatted}`;
  } catch {
    return `${country.currencySymbol}${amount.toFixed(2)}`;
  }
}

export interface ComputedIngredientCost {
  ingredientId: string;
  scaledQty: number;
  displayQty: string;
  displayName: string;
  displayUnit: string;
  unitCost: number;
  originalCost: number;
  priceDelta: number;
  isSwapped: boolean;
  appliedSwap?: SubstitutionOption;
}

export interface ComputedRecipePricing {
  country: CountryPricing;
  totalCost: number;
  costPerPlate: number;
  totalSavingsFromSwaps: number;
  items: ComputedIngredientCost[];
}

export function calculateRecipeCost(
  recipe: Recipe,
  targetServings: number,
  countryCode: string,
  activeSwaps: Record<string, SubstitutionOption> = {},
  customPrices: Record<string, number> = {}
): ComputedRecipePricing {
  const country = getCountryByCode(countryCode);
  const safeBaseServings = Math.max(1, Number(recipe?.baseServings) || 2);
  const ratio = Math.max(1, Math.min(50, Number(targetServings) || safeBaseServings)) / safeBaseServings;

  let totalCost = 0;
  let totalSavingsFromSwaps = 0;
  const safeIngredients = Array.isArray(recipe?.ingredients) ? recipe.ingredients : [];

  const items: ComputedIngredientCost[] = safeIngredients.map((ing, idx) => {
    const ingId = ing?.id || `ing-${idx}`;
    const safeQty = Number.isFinite(Number(ing?.baseQuantity)) ? Number(ing.baseQuantity) : 1;
    const safePrice = Number.isFinite(Number(ing?.basePriceUSD)) ? Number(ing.basePriceUSD) : 0.35;
    const safeIng: Ingredient = {
      id: ingId,
      name: ing?.name || 'Ingredient',
      baseQuantity: safeQty,
      unit: ing?.unit || 'unit',
      spiceScaleMode: ing?.spiceScaleMode || 'linear',
      category: ing?.category || 'produce',
      basePriceUSD: safePrice,
      allergyFlags: Array.isArray(ing?.allergyFlags) ? ing.allergyFlags : [],
      substitutions: Array.isArray(ing?.substitutions) ? ing.substitutions : [],
      importedItalian: ing?.importedItalian,
      notes: ing?.notes,
    };

    const baseLocal = getIngredientBaseLocalCost(safeIng, country, customPrices);
    const scaledScaleRatio =
      ratio > 1 && safeIng.spiceScaleMode === 'spice'
        ? Math.pow(ratio, 0.72)
        : ratio > 1 && safeIng.spiceScaleMode === 'salt'
          ? Math.pow(ratio, 0.65)
          : ratio > 1 && safeIng.spiceScaleMode === 'fixed'
            ? Math.sqrt(ratio)
            : ratio;

    const originalCost = roundCurrencyAmount(baseLocal * scaledScaleRatio, country.currencyCode);
    const swap = activeSwaps[ingId];

    if (swap) {
      const swapQty = roundSmart(
        scaleQuantity(safeIng.baseQuantity, safeBaseServings, targetServings, safeIng.spiceScaleMode) *
          (Number(swap.quantityMultiplier) || 1)
      );
      const swapCost = roundCurrencyAmount(
        originalCost * (Number(swap.priceMultiplier) || 1),
        country.currencyCode
      );
      const delta = roundCurrencyAmount(swapCost - originalCost, country.currencyCode);
      totalCost += swapCost;
      if (delta < 0) totalSavingsFromSwaps += Math.abs(delta);
      return {
        ingredientId: ingId,
        scaledQty: swapQty,
        displayQty: formatQuantity(swapQty),
        displayName: swap.name,
        displayUnit: swap.unit,
        unitCost: swapCost,
        originalCost,
        priceDelta: delta,
        isSwapped: true,
        appliedSwap: swap,
      };
    }

    const scaledQty = scaleQuantity(
      safeIng.baseQuantity,
      safeBaseServings,
      targetServings,
      safeIng.spiceScaleMode
    );
    totalCost += originalCost;
    return {
      ingredientId: ingId,
      scaledQty,
      displayQty: formatQuantity(scaledQty),
      displayName: safeIng.name,
      displayUnit: safeIng.unit,
      unitCost: originalCost,
      originalCost,
      priceDelta: 0,
      isSwapped: false,
    };
  });

  const roundedTotal = roundCurrencyAmount(totalCost, country.currencyCode);
  const costPerPlate = roundCurrencyAmount(
    roundedTotal / Math.max(1, targetServings),
    country.currencyCode
  );

  return {
    country,
    totalCost: roundedTotal,
    costPerPlate,
    totalSavingsFromSwaps: roundCurrencyAmount(totalSavingsFromSwaps, country.currencyCode),
    items,
  };
}

export function calculateSwapDelta(
  ingredient: Ingredient,
  swap: SubstitutionOption,
  baseServings: number,
  targetServings: number,
  countryCode: string,
  customPrices: Record<string, number> = {}
): {original: number; swapped: number; delta: number; formattedDelta: string} {
  const country = getCountryByCode(countryCode);
  const ratio = Math.max(1, Math.min(50, targetServings)) / Math.max(1, baseServings);
  const baseLocal = getIngredientBaseLocalCost(ingredient, country, customPrices);
  const original = roundCurrencyAmount(baseLocal * ratio, country.currencyCode);
  const swapped = roundCurrencyAmount(original * swap.priceMultiplier, country.currencyCode);
  const delta = roundCurrencyAmount(swapped - original, country.currencyCode);
  const prefix = delta > 0 ? '+' : '';
  return {
    original,
    swapped,
    delta,
    formattedDelta: `${prefix}${formatCurrency(delta, country)}`,
  };
}
