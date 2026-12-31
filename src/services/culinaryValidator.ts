import type { ConfidenceBadge, Ingredient, Recipe, RecipeStep, SourceReference } from '../types/kitchen';

export interface CulinaryValidationResult {
  valid: boolean;
  issues: string[];
  normalizedHeatLevel: 'Low' | 'Medium' | 'High';
  confidenceBadge: ConfidenceBadge;
  safeSourceRefs: SourceReference[];
}

export function sanitizeExternalUrl(raw?: string): string {
  if (!raw || typeof raw !== 'string') return '';
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

export function inferHeatLevel(steps: RecipeStep[]): 'Low' | 'Medium' | 'High' {
  const joined = steps.map((s) => `${s.instruction} ${s.tip || ''}`).join(' ').toLowerCase();
  if (/high heat|sear|stir-?fry|deep.?fry|rolling boil|char|wok/.test(joined)) return 'High';
  if (/simmer|low heat|gentle|slow cook|steep|rest|bake at 1[567]0/.test(joined)) return 'Low';
  return 'Medium';
}

// Major culinary ingredients whose appearance in steps should be reflected in the ingredients list
const MAJOR_INGREDIENT_KEYWORDS = [
  'chicken',
  'beef',
  'pork',
  'lamb',
  'mutton',
  'fish',
  'salmon',
  'tuna',
  'prawn',
  'shrimp',
  'squid',
  'egg',
  'eggs',
  'tofu',
  'paneer',
  'rice',
  'pasta',
  'noodles',
  'flour',
  'semolina',
  'rava',
  'besan',
  'urad dal',
  'lentil',
  'chickpea',
  'potato',
  'carrot',
  'onion',
  'garlic',
  'ginger',
  'tomato',
  'coconut milk',
  'coconut',
  'jaggery',
  'treacle',
  'condensed milk',
  'ghee',
  'butter',
  'cream',
  'cheese',
  'yogurt',
  'curd',
  'cashew',
  'almond',
  'pistachio',
  'raisin',
  'cardamom',
  'cinnamon',
  'turmeric',
  'saffron',
];

function isMajorIngredientListed(keyword: string, ingredientNamesJoined: string): boolean {
  if (ingredientNamesJoined.includes(keyword)) return true;
  // Handle simple plural / synonym variations
  if (keyword === 'eggs' && ingredientNamesJoined.includes('egg')) return true;
  if (keyword === 'egg' && ingredientNamesJoined.includes('egg')) return true;
  if (keyword === 'rava' && (ingredientNamesJoined.includes('semolina') || ingredientNamesJoined.includes('sooji'))) return true;
  if (keyword === 'semolina' && (ingredientNamesJoined.includes('rava') || ingredientNamesJoined.includes('sooji'))) return true;
  if (keyword === 'besan' && ingredientNamesJoined.includes('gram flour')) return true;
  if (keyword === 'curd' && ingredientNamesJoined.includes('yogurt')) return true;
  if (keyword === 'jaggery' && (ingredientNamesJoined.includes('treacle') || ingredientNamesJoined.includes('sugar') || ingredientNamesJoined.includes('panela'))) return true;
  if (keyword === 'treacle' && (ingredientNamesJoined.includes('jaggery') || ingredientNamesJoined.includes('syrup'))) return true;
  if (keyword === 'ghee' && ingredientNamesJoined.includes('butter')) return true;
  if (keyword === 'shrimp' && ingredientNamesJoined.includes('prawn')) return true;
  if (keyword === 'prawn' && ingredientNamesJoined.includes('shrimp')) return true;
  return false;
}

export function validateCulinaryRecipe(
  recipe: Partial<Recipe>,
  fallbackBadge: ConfidenceBadge = 'AI Adapted'
): CulinaryValidationResult {
  const issues: string[] = [];

  const servings = Number(recipe.baseServings ?? 0);
  if (!Number.isFinite(servings) || servings < 1) {
    issues.push('Missing valid servings count (>= 1).');
  }

  const cookMinutes = Number(recipe.cookMinutes ?? 0);
  if (!Number.isFinite(cookMinutes) || cookMinutes <= 0) {
    issues.push('Cook time must be greater than 0 minutes.');
  }

  const ingredients = Array.isArray(recipe.ingredients) ? (recipe.ingredients as Ingredient[]) : [];
  if (ingredients.length < 3) {
    issues.push('Needs at least 3 measured ingredients.');
  } else {
    const missingQty = ingredients.filter((ing) => {
      if (!ing?.name?.trim()) return true;
      const unitLower = (ing.unit || '').trim().toLowerCase();
      const amountLower = String(ing.amount ?? '').trim().toLowerCase();
      if (unitLower === 'to taste' || amountLower === 'to taste' || unitLower === 'pinch') {
        return false;
      }
      const num = Number(ing.baseQuantity);
      return !Number.isFinite(num) || num <= 0 || !unitLower;
    });
    if (missingQty.length > 0) {
      issues.push(`${missingQty.length} ingredient(s) missing exact numeric amount or unit.`);
    }
  }

  const steps = Array.isArray(recipe.steps) ? (recipe.steps as RecipeStep[]) : [];
  if (steps.length < 3) {
    issues.push('Needs at least 3 numbered cooking steps.');
  } else {
    const seenSteps = new Set<string>();
    let duplicateCount = 0;
    for (const s of steps) {
      const normalized = (s?.instruction || '').toLowerCase().replace(/\s+/g, ' ').trim();
      if (!normalized) {
        issues.push('One or more cooking steps are empty.');
        break;
      }
      if (normalized.length > 18 && seenSteps.has(normalized)) {
        duplicateCount++;
      }
      seenSteps.add(normalized);
    }
    if (duplicateCount > 0) {
      issues.push(`Contains ${duplicateCount} duplicated cooking step(s).`);
    }
  }

  // Check if major ingredients mentioned in cooking steps are missing from ingredients list
  if (ingredients.length >= 3 && steps.length >= 3) {
    const ingJoined = ingredients.map((i) => `${i.name || ''} ${i.notes || ''}`).join(' ').toLowerCase();
    const stepsJoined = steps.map((s) => (s.instruction || '').toLowerCase()).join(' ');
    const missingMajor: string[] = [];

    for (const kw of MAJOR_INGREDIENT_KEYWORDS) {
      const pattern = new RegExp(`\\b${kw.replace(/\s+/g, '\\s+')}\\b`, 'i');
      if (!pattern.test(stepsJoined)) continue;
      // Avoid flagging negative mentions like "no cream" / "without butter" / "don't add egg"
      const negPattern = new RegExp(`\\b(?:no|without|skip|omit|instead of|replace)\\s+${kw.replace(/\s+/g, '\\s+')}\\b`, 'i');
      if (negPattern.test(stepsJoined)) continue;
      if (!isMajorIngredientListed(kw, ingJoined)) {
        missingMajor.push(kw);
      }
    }

    if (missingMajor.length >= 2) {
      issues.push(`Steps reference major ingredient(s) missing from ingredients list: ${missingMajor.slice(0, 4).join(', ')}.`);
    }
  }

  const safeSourceRefs: SourceReference[] = (recipe.sourceRefs ?? [])
    .map((ref) => ({
      ...ref,
      url: sanitizeExternalUrl(ref.url),
    }))
    .filter((ref) => ref.title && ref.url);

  const primaryUrl = sanitizeExternalUrl(recipe.sourceUrl);
  if (primaryUrl && !safeSourceRefs.some((r) => r.url === primaryUrl)) {
    safeSourceRefs.unshift({
      title: recipe.confidenceBadge === 'Web Grounded' ? 'Source Recipe' : 'Reference',
      url: primaryUrl,
      source: 'web',
    });
  }

  const normalizedHeatLevel: 'Low' | 'Medium' | 'High' =
    recipe.heatLevel === 'Low' || recipe.heatLevel === 'Medium' || recipe.heatLevel === 'High'
      ? recipe.heatLevel
      : inferHeatLevel(steps);

  return {
    valid: issues.length === 0,
    issues,
    normalizedHeatLevel,
    confidenceBadge: recipe.confidenceBadge || fallbackBadge,
    safeSourceRefs,
  };
}
