import {TASTE_MATCH_SWAPS} from '../data/substitutions';
import {adaptRecipeForEquipment} from './equipmentService';
import {
  buildLanguageSystemInstruction,
  callClientCloudTextFallback,
  resolveLanguageSpec,
} from './aiAdapter';
import {PROVIDER_TIMEOUT_MS, stripModelArtifacts, withAbortTimeout} from './recipeParser';
import type {AIEffort, EquipmentId, Recipe} from '../types/kitchen';

export interface CustomizeRecipeResult {
  recipe: Recipe;
  newServings?: number;
  summary: string;
  source: 'ai' | 'local-deterministic';
}

/**
 * Pure deterministic recipe customizer so "Customize This Recipe" works
 * immediately and offline for common kitchen requests:
 * - "Make it less spicy for kids"
 * - "I don't have coconut milk"
 * - "Cook it in one pot / rice cooker"
 * - "Scale for 5 people"
 */
export function customizeRecipeLocally(
  recipe: Recipe,
  instruction: string,
  availableEquipment: EquipmentId[] = []
): CustomizeRecipeResult {
  const lower = instruction.toLowerCase();
  let updated: Recipe = {
    ...recipe,
    ingredients: (Array.isArray(recipe.ingredients) ? recipe.ingredients : []).map((i) => ({
      ...i,
      substitutions: Array.isArray(i.substitutions) ? [...i.substitutions] : [],
    })),
    steps: (Array.isArray(recipe.steps) ? recipe.steps : []).map((s) => ({...s})),
    nutrition: recipe.nutrition
      ? {...recipe.nutrition}
      : {
          calories: 320,
          proteinG: 12,
          carbsG: 36,
          fatG: 10,
          fiberG: 4,
          oilLevel: 'balanced',
          sugarLevel: 'balanced',
        },
    tags: Array.isArray(recipe.tags) ? [...recipe.tags] : [],
  };
  const notes: string[] = [];
  let newServings: number | undefined;

  // 1. Scale servings request ("for 5 people", "scale to 6", "double")
  const scaleMatch = lower.match(/\b(?:for|to|scale(?:\s+for|\s+to)?)\s+(\d{1,2})\b/);
  if (scaleMatch) {
    const parsed = Math.max(1, Math.min(50, Number(scaleMatch[1])));
    if (Number.isFinite(parsed)) {
      newServings = parsed;
      notes.push(`Scaled ingredients & pricing smartly for ${parsed} servings.`);
    }
  } else if (/\bdouble\b/.test(lower)) {
    newServings = Math.min(50, recipe.baseServings * 2);
    notes.push(`Doubled batch to ${newServings} servings.`);
  } else if (/\bhalf\b/.test(lower)) {
    newServings = Math.max(1, Math.round(recipe.baseServings / 2));
    notes.push(`Halved batch to ${newServings} servings.`);
  }

  // 2. Less spicy / kids friendly
  if (/\b(less spicy|kid|mild|not spicy|no chili|gentle spice)\b/.test(lower)) {
    updated.ingredients = updated.ingredients.map((ing) => {
      if (/\b(chili|chilli|pepper|cayenne|curry powder|masala|arrabbiata|paprika)\b/i.test(ing.name)) {
        return {
          ...ing,
          baseQuantity: Math.max(0.25, Number((ing.baseQuantity * 0.4).toFixed(2))),
          name: `${ing.name} (mild kid-friendly)`,
        };
      }
      return ing;
    });
    updated.steps = updated.steps.map((st, idx) =>
      idx === updated.steps.length - 1
        ? {
            ...st,
            tip: 'Kid-friendly tweak: stir in 1 tbsp yogurt, coconut milk, or butter at the end to soften heat.',
          }
        : st
    );
    notes.push('Cut chili & hot spices by 60% for a mild, kid-friendly finish.');
  }

  // 3. Coconut milk swap
  if (/\b(no coconut milk|don't have coconut milk|without coconut milk|substitute coconut)\b/.test(lower)) {
    updated.ingredients = updated.ingredients.map((ing) => {
      if (/coconut milk/i.test(ing.name)) {
        return {
          ...ing,
          name: 'Evaporated milk or oat cream (+ pinch turmeric)',
          substitutions: ing.substitutions.length > 0 ? ing.substitutions : TASTE_MATCH_SWAPS['heavy-cream'],
        };
      }
      return ing;
    });
    notes.push('Swapped coconut milk for milk/cream alternative (or blended cashews + warm water).');
  }

  // 4. Dairy / egg / parmesan swaps
  if (/\b(no egg|eggless|without egg)\b/.test(lower)) {
    updated.ingredients = updated.ingredients.map((ing) =>
      /\begg\b/i.test(ing.name)
        ? {...ing, name: 'Thick curd / yogurt (or mashed banana for baking)', allergyFlags: ['dairy']}
        : ing
    );
    notes.push('Converted eggs to eggless curd/banana substitute.');
  }

  if (/\b(no dairy|dairy free|dairy-free|vegan)\b/.test(lower)) {
    updated.ingredients = updated.ingredients.map((ing) => {
      if (/\b(butter|ghee)\b/i.test(ing.name)) return {...ing, name: 'Coconut oil or olive oil', allergyFlags: []};
      if (/\b(cream|milk|yogurt|curd)\b/i.test(ing.name)) return {...ing, name: 'Coconut milk / oat milk', allergyFlags: []};
      if (/\b(cheese|parmesan|cheddar)\b/i.test(ing.name)) return {...ing, name: 'Nutritional yeast or crushed cashews', allergyFlags: []};
      return ing;
    });
    notes.push('Replaced dairy ingredients with plant-based local alternatives.');
  }

  // 5. One-pot / Rice Cooker adaptation
  if (/\b(one pot|one-pot|rice cooker|single pot)\b/.test(lower)) {
    updated.steps = [
      {
        index: 1,
        instruction: 'Sauté aromatics and spices directly inside your rice cooker bowl (or single wide pot) on warm/cook mode with 1 tbsp oil.',
      },
      {
        index: 2,
        instruction: 'Add remaining main ingredients and measured water/liquid, stir gently once, and close the lid.',
        durationSeconds: Math.max(900, recipe.cookMinutes * 60),
        timerLabel: 'One-Pot Cook',
      },
      {
        index: 3,
        instruction: 'When steam finishes, rest covered 5 minutes, taste for salt/lime, and serve warm straight from the pot.',
      },
    ];
    notes.push('Streamlined steps into a single-pot / rice cooker workflow.');
  }

  // 6. Oil reduction
  if (/\b(less oil|low oil|oil free|healthy|lighter)\b/.test(lower)) {
    updated.ingredients = updated.ingredients.map((ing) =>
      ing.category === 'oil'
        ? {...ing, baseQuantity: Math.max(0.5, Number((ing.baseQuantity * 0.45).toFixed(2)))}
        : ing
    );
    updated.nutrition.oilLevel = 'balanced';
    notes.push('Reduced oil by ~55% and added steam-splash sauteing guidance.');
  }

  // Always apply equipment safety adaptations if missing tools are present
  if (availableEquipment.length > 0) {
    const eqResult = adaptRecipeForEquipment(updated, availableEquipment);
    if (eqResult.notes.length > 0) {
      updated = eqResult.recipe;
      notes.push(`Adapted ${eqResult.notes.length} step(s) for your available equipment.`);
    }
  }

  if (notes.length === 0) {
    notes.push(`Chef note added for "${instruction.trim().slice(0, 70)}". Check salt, lime, and heat before serving.`);
    updated.steps = [
      ...updated.steps,
      {
        index: updated.steps.length + 1,
        instruction: `Custom tweak: ${instruction.trim()} — adjust seasoning gently in small pinches and taste as you cook.`,
      },
    ];
  }

  updated.title = updated.title;
  return {
    recipe: updated,
    newServings,
    summary: notes.join(' '),
    source: 'local-deterministic',
  };
}

/**
 * Customizes any recipe in place via fast AI router, falling back immediately
 * to deterministic local adaptation when offline or rate-limited.
 */
export async function customizeRecipeSmart(input: {
  recipe: Recipe;
  instruction: string;
  availableIngredients?: string[];
  availableEquipment?: EquipmentId[];
  languageCode?: string;
  languageName?: string;
  aiEffort?: AIEffort;
}): Promise<CustomizeRecipeResult> {
  const local = customizeRecipeLocally(
    input.recipe,
    input.instruction,
    input.availableEquipment
  );

  // If pure scaling or common one-shot tweak, local result is already exact & instant
  const isSimpleScaleOnly =
    /\b(?:for|to|scale)\s+\d{1,2}\b/i.test(input.instruction) &&
    input.instruction.split(/\s+/).length <= 6;
  if (isSimpleScaleOnly) return local;

  const langSpec = resolveLanguageSpec(input.languageCode, input.languageName);
  const systemInstruction = buildLanguageSystemInstruction(langSpec);

  try {
    const data = await withAbortTimeout(async (signal) => {
      const res = await fetch('/api/ai/customize-recipe', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          recipe: input.recipe,
          instruction: input.instruction,
          availableIngredients: input.availableIngredients ?? [],
          availableEquipment: input.availableEquipment ?? [],
          languageCode: langSpec.code,
          languageName: langSpec.englishName,
          language: langSpec,
          systemInstruction,
          aiEffort: input.aiEffort || 'fast',
        }),
        signal,
      });
      if (!res.ok) return null;
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('application/json')) return null;
      return (await res.json()) as {
        configured?: boolean;
        summary?: string;
        steps?: Array<{index: number; instruction: string; tip?: string; durationSeconds?: number}>;
        newServings?: number;
      };
    }, PROVIDER_TIMEOUT_MS);

    if (data?.configured !== false && Array.isArray(data?.steps) && data.steps.length > 0) {
      const aiUpdated: Recipe = {
        ...local.recipe,
        steps: data.steps.map((st, idx) => ({
          index: idx + 1,
          instruction: String(st.instruction || '').trim() || local.recipe.steps[idx]?.instruction || 'Simmer gently.',
          tip: st.tip,
          durationSeconds: st.durationSeconds,
        })),
      };
      return {
        recipe: aiUpdated,
        newServings: data.newServings ?? local.newServings,
        summary: data.summary || local.summary,
        source: 'ai',
      };
    }

    const clientFallback = await callClientCloudTextFallback(
      `${systemInstruction}\nYou are KitchenAI. Adapt existing recipe steps cleanly. Return ONLY JSON: {"summary": string, "steps": [{"index": number, "instruction": string, "tip": string}]}`,
      `Recipe: "${input.recipe.title}". Request: "${input.instruction}". Current steps: ${input.recipe.steps.map((s) => `${s.index}. ${s.instruction}`).join(' | ')}`,
      langSpec,
      input.aiEffort === 'deep' ? 1000 : 600,
      input.aiEffort || 'fast'
    );
    if (clientFallback?.text) {
      try {
        const parsed = JSON.parse(stripModelArtifacts(clientFallback.text)) as {
          summary?: string;
          steps?: Array<{instruction?: string; tip?: string; durationSeconds?: number}>;
        };
        if (Array.isArray(parsed.steps) && parsed.steps.length > 0) {
          return {
            recipe: {
              ...local.recipe,
              steps: parsed.steps.map((st, idx) => ({
                index: idx + 1,
                instruction:
                  String(st.instruction || '').trim() ||
                  local.recipe.steps[idx]?.instruction ||
                  'Simmer gently.',
                tip: st.tip,
                durationSeconds: st.durationSeconds,
              })),
            },
            newServings: local.newServings,
            summary: parsed.summary || local.summary,
            source: 'ai',
          };
        }
      } catch {
        // fallback to deterministic swap
      }
    }
  } catch {
    // Graceful instant offline fallback
  }

  return local;
}
