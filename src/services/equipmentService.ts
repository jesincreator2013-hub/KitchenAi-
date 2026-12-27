import type {EquipmentId, Recipe, RecipeStep} from '../types/kitchen';

export interface EquipmentOption {
  id: EquipmentId;
  label: string;
  shortLabel: string;
}

export const EQUIPMENT_OPTIONS: EquipmentOption[] = [
  {id: 'gas-stove', label: 'Gas Stove', shortLabel: 'Gas Stove'},
  {id: 'electric-induction', label: 'Electric / Induction', shortLabel: 'Induction'},
  {id: 'rice-cooker', label: 'Rice Cooker', shortLabel: 'Rice Cooker'},
  {id: 'pressure-cooker', label: 'Pressure Cooker', shortLabel: 'Pressure Cooker'},
  {id: 'frying-pan-wok', label: 'Frying Pan / Wok', shortLabel: 'Pan / Wok'},
  {id: 'blender-mixer', label: 'Blender / Mixer', shortLabel: 'Blender'},
  {id: 'microwave', label: 'Microwave', shortLabel: 'Microwave'},
  {id: 'oven', label: 'Oven', shortLabel: 'Oven'},
  {id: 'air-fryer', label: 'Air Fryer', shortLabel: 'Air Fryer'},
  {id: 'clay-pot', label: 'Clay Pot', shortLabel: 'Clay Pot'},
  {id: 'mortar-pestle', label: 'Mortar & Pestle', shortLabel: 'Mortar'},
];

export const DEFAULT_EQUIPMENT: EquipmentId[] = [
  'gas-stove',
  'frying-pan-wok',
  'rice-cooker',
];

export interface EquipmentAdaptationNote {
  stepIndex: number;
  missingEquipment: EquipmentId;
  missingLabel: string;
  workaroundLabel: string;
  originalInstruction: string;
  adaptedInstruction: string;
}

export interface EquipmentAdaptationResult {
  recipe: Recipe;
  notes: EquipmentAdaptationNote[];
  missingEquipment: EquipmentId[];
}

function getLabel(id: EquipmentId): string {
  return EQUIPMENT_OPTIONS.find((e) => e.id === id)?.label ?? id;
}

interface Rule {
  equipment: EquipmentId;
  pattern: RegExp;
  workaroundLabel: string;
  rewrite: (instruction: string) => string;
}

const ADAPTATION_RULES: Rule[] = [
  {
    equipment: 'oven',
    pattern: /\b(oven|preheat|bake at|baking tray|broil|roast in)\b/i,
    workaroundLabel: 'Stovetop Heavy Pot / Steamer Workaround',
    rewrite: (txt) =>
      `${txt} [No Oven Workaround: Place pan on a metal ring inside a preheated heavy lidded pot on LOW heat (add ~6–8 extra min) or steam covered until a toothpick comes out clean.]`,
  },
  {
    equipment: 'blender-mixer',
    pattern: /\b(blend|blender|puree|food processor|whisk electric|mixer|smooth paste)\b/i,
    workaroundLabel: 'Hand-Mash / Mortar Method',
    rewrite: (txt) =>
      `${txt} [No Blender Workaround: Crush finely using a mortar & pestle or fork-mash thoroughly with 1–2 tbsp warm liquid until smooth.]`,
  },
  {
    equipment: 'pressure-cooker',
    pattern: /\b(pressure cooker|whistle|instant pot)\b/i,
    workaroundLabel: 'Covered Simmer Pot',
    rewrite: (txt) =>
      `${txt} [No Pressure Cooker Workaround: Simmer covered in a heavy pot over medium-low heat, adding ~20 extra minutes and checking water level.]`,
  },
  {
    equipment: 'rice-cooker',
    pattern: /\b(rice cooker)\b/i,
    workaroundLabel: 'Stovetop Absorption Method',
    rewrite: (txt) =>
      `${txt} [No Rice Cooker Workaround: Bring to a boil in a lidded saucepan, turn to LOW, cover tightly for 15 min, then rest 5 min off heat.]`,
  },
  {
    equipment: 'air-fryer',
    pattern: /\b(air fryer|air-fry)\b/i,
    workaroundLabel: 'Crisp Skillet Pan-Fry',
    rewrite: (txt) =>
      `${txt} [No Air Fryer Workaround: Crisp in a lightly oiled frying pan over medium heat, turning halfway until golden.]`,
  },
  {
    equipment: 'microwave',
    pattern: /\b(microwave)\b/i,
    workaroundLabel: 'Gentle Stovetop Warm',
    rewrite: (txt) =>
      `${txt} [No Microwave Workaround: Warm gently in a small covered saucepan with 1 tbsp water on low heat, stirring once.]`,
  },
  {
    equipment: 'clay-pot',
    pattern: /\b(clay pot|earthenware)\b/i,
    workaroundLabel: 'Heavy-Bottom Steel / Ceramic Pot',
    rewrite: (txt) =>
      `${txt} [No Clay Pot Workaround: Use a heavy-bottom stainless steel or ceramic saucepan on low-medium heat for even simmering.]`,
  },
];

/**
 * Pure deterministic equipment adapter.
 * Flags and rewrites recipe steps requiring equipment missing from the user's kitchen.
 */
export function adaptRecipeForEquipment(
  recipe: Recipe,
  availableEquipment: EquipmentId[]
): EquipmentAdaptationResult {
  const hasSet = new Set(availableEquipment);
  // If user has neither gas nor electric stove, treat stovetop rules gently rather than rewriting everything
  if (hasSet.size === 0) {
    return {recipe, notes: [], missingEquipment: []};
  }

  const notes: EquipmentAdaptationNote[] = [];
  const missingSet = new Set<EquipmentId>();

  const adaptedSteps: RecipeStep[] = recipe.steps.map((step) => {
    let instruction = step.instruction;
    for (const rule of ADAPTATION_RULES) {
      if (hasSet.has(rule.equipment)) continue;
      if (instruction.includes('[No ')) continue;
      if (rule.pattern.test(instruction)) {
        missingSet.add(rule.equipment);
        const adapted = rule.rewrite(instruction);
        notes.push({
          stepIndex: step.index,
          missingEquipment: rule.equipment,
          missingLabel: getLabel(rule.equipment),
          workaroundLabel: rule.workaroundLabel,
          originalInstruction: step.instruction,
          adaptedInstruction: adapted,
        });
        instruction = adapted;
        break;
      }
    }
    return instruction === step.instruction ? step : {...step, instruction};
  });

  // Also flag bakingTips recipes with no oven if no step explicitly matched the regex
  if (
    recipe.bakingTips &&
    recipe.bakingTips.ovenTempC > 0 &&
    !hasSet.has('oven') &&
    !missingSet.has('oven')
  ) {
    missingSet.add('oven');
    notes.push({
      stepIndex: recipe.steps.length,
      missingEquipment: 'oven',
      missingLabel: 'Oven',
      workaroundLabel: `${recipe.bakingTips.noOvenWorkaround.method} (~${recipe.bakingTips.noOvenWorkaround.minutes} min)`,
      originalInstruction: 'Oven baking required',
      adaptedInstruction: recipe.bakingTips.noOvenWorkaround.instructions,
    });
  }

  if (notes.length === 0) {
    return {recipe, notes: [], missingEquipment: []};
  }

  return {
    recipe: {...recipe, steps: adaptedSteps},
    notes,
    missingEquipment: Array.from(missingSet),
  };
}
