import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {z} from 'zod';
import {STARTER_RECIPES} from '../src/data/starterRecipes.ts';
import {CONTINENT_RECIPES} from '../src/data/continentRecipes.ts';
import {BAKING_RECIPES} from '../src/data/bakingRecipes.ts';
import {RESCUE_TIPS, TASTE_MATCH_SWAPS} from '../src/data/substitutions.ts';
import {getCountryByCode} from '../src/data/countries.ts';
import {calculateRecipeCost, formatCurrency} from '../src/services/pricingMath.ts';
import {composeOfflineRecipe} from '../src/services/offlineFallback.ts';
import {customizeRecipeLocally} from '../src/services/recipeCustomizer.ts';
import {adaptRecipeForEquipment} from '../src/services/equipmentService.ts';
import type {CuisineType, EquipmentId, MealGoal, Recipe} from '../src/types/kitchen.ts';

const ALL_CATALOG_RECIPES: Recipe[] = [
  ...STARTER_RECIPES,
  ...CONTINENT_RECIPES,
  ...BAKING_RECIPES,
];

// Zod schemas for all 6 KitchenAI MCP tools
export const SearchRecipesSchema = z.object({
  query: z.string().max(120).optional(),
  ingredients: z.array(z.string().max(60)).max(15).optional(),
  cuisine: z.string().max(40).optional(),
  continent: z.string().max(40).optional(),
  maxMinutes: z.number().min(1).max(600).optional(),
  countryCode: z.string().max(5).optional(),
  languageCode: z.string().max(10).optional(),
});

export const GenerateRecipeSchema = z.object({
  ingredients: z.array(z.string().min(1).max(60)).min(1).max(16),
  equipment: z.array(z.string().max(40)).max(12).optional(),
  craving: z.string().max(140).optional(),
  servings: z.number().min(1).max(50).default(2),
  budget: z.number().min(0).max(100000).optional(),
  countryCode: z.string().max(5).default('LK'),
  languageCode: z.string().max(10).default('en'),
  spiceLevel: z.string().max(30).optional(),
});

export const CustomizeRecipeSchema = z.object({
  recipeJson: z.record(z.string(), z.unknown()),
  instruction: z.string().min(1).max(300),
  availableIngredients: z.array(z.string().max(60)).max(20).optional(),
  availableEquipment: z.array(z.string().max(40)).max(12).optional(),
});

export const FindSubstitutionSchema = z.object({
  ingredient: z.string().min(1).max(80),
  countryCode: z.string().max(5).default('LK'),
  allergyFlags: z.array(z.string().max(20)).max(10).optional(),
  servings: z.number().min(1).max(50).default(2),
});

export const ScaleAndPriceSchema = z.object({
  recipeIdOrJson: z.union([z.string().max(100), z.record(z.string(), z.unknown())]),
  servings: z.number().min(1).max(50),
  countryCode: z.string().max(5).default('LK'),
  customPriceOverrides: z.record(z.string(), z.number().min(0)).optional(),
});

export const RescueCookingSchema = z.object({
  problem: z.string().min(1).max(240),
  dishContext: z.string().max(140).optional(),
  languageCode: z.string().max(10).default('en'),
});

// Pure executable handlers shared by MCP server AND REST/OpenAPI routes
export function runSearchRecipesTool(input: z.infer<typeof SearchRecipesSchema>) {
  const q = (input.query ?? '').trim().toLowerCase();
  const ingFilters = (input.ingredients ?? []).map((i) => i.toLowerCase());
  const country = getCountryByCode(input.countryCode ?? 'LK');

  const matches = ALL_CATALOG_RECIPES.filter((r) => {
    if (input.cuisine && input.cuisine !== 'All' && r.cuisine.toLowerCase() !== input.cuisine.toLowerCase()) {
      return false;
    }
    if (input.continent && input.continent !== 'All' && (r.continent ?? '').toLowerCase() !== input.continent.toLowerCase()) {
      return false;
    }
    if (input.maxMinutes && r.prepMinutes + r.cookMinutes > input.maxMinutes) {
      return false;
    }
    if (q) {
      const hay = `${r.title} ${r.description} ${r.cuisine} ${r.regionLabel ?? ''} ${r.ingredients.map((i) => i.name).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (ingFilters.length > 0) {
      const ingText = r.ingredients.map((i) => i.name.toLowerCase()).join(' ');
      if (!ingFilters.some((f) => ingText.includes(f))) return false;
    }
    return true;
  }).slice(0, 12);

  return {
    count: matches.length,
    country: country.countryCode,
    currency: country.currencyCode,
    recipes: matches.map((r) => {
      const cost = calculateRecipeCost(r, r.baseServings, country.countryCode);
      return {
        id: r.id,
        title: r.localizedTitles[input.languageCode ?? 'en'] ?? r.title,
        cuisine: r.cuisine,
        continent: r.continent ?? 'Asia',
        totalMinutes: r.prepMinutes + r.cookMinutes,
        costPerPlate: cost.costPerPlate,
        formattedCostPerPlate: formatCurrency(cost.costPerPlate, country),
      };
    }),
  };
}

export function runGenerateRecipeTool(input: z.infer<typeof GenerateRecipeSchema>) {
  const goal: MealGoal = input.craving?.toLowerCase().includes('quick') ? 'Quick <20 min' : 'Balanced';
  const recipe = composeOfflineRecipe(
    input.ingredients,
    input.languageCode,
    'Fusion' as CuisineType,
    Boolean(input.craving?.toLowerCase().includes('fusion')),
    goal
  );
  const adapted = adaptRecipeForEquipment(recipe, (input.equipment ?? []) as EquipmentId[]);
  const pricing = calculateRecipeCost(adapted.recipe, input.servings, input.countryCode);
  return {
    recipe: adapted.recipe,
    servings: input.servings,
    costPerPlate: pricing.costPerPlate,
    totalCost: pricing.totalCost,
    currency: pricing.country.currencyCode,
    withinBudget: input.budget ? pricing.totalCost <= input.budget : true,
    equipmentNotes: adapted.notes,
  };
}

export function runCustomizeRecipeTool(input: z.infer<typeof CustomizeRecipeSchema>) {
  const base = input.recipeJson as unknown as Recipe;
  if (!base || !Array.isArray(base.ingredients) || !Array.isArray(base.steps)) {
    throw new Error('recipeJson must include ingredients[] and steps[].');
  }
  return customizeRecipeLocally(
    base,
    input.instruction,
    (input.availableEquipment ?? []) as EquipmentId[]
  );
}

export function runFindSubstitutionTool(input: z.infer<typeof FindSubstitutionSchema>) {
  const key = input.ingredient.trim().toLowerCase().replace(/\s+/g, '-');
  const direct =
    TASTE_MATCH_SWAPS[key] ??
    Object.entries(TASTE_MATCH_SWAPS).find(([k]) => key.includes(k) || k.includes(key))?.[1] ??
    [];
  const country = getCountryByCode(input.countryCode);
  const avoid = new Set((input.allergyFlags ?? []).map((a) => a.toLowerCase()));

  const filtered = direct.filter((opt) => {
    if (avoid.has('dairy') && !opt.allergySafeTags.includes('dairy-free')) return false;
    if (avoid.has('nuts') && !opt.allergySafeTags.includes('nut-free')) return false;
    if (avoid.has('gluten') && !opt.allergySafeTags.includes('gluten-free')) return false;
    return true;
  });

  return {
    ingredient: input.ingredient,
    country: country.countryCode,
    currency: country.currencyCode,
    servings: input.servings,
    substitutions: filtered,
  };
}

export function runScaleAndPriceTool(input: z.infer<typeof ScaleAndPriceSchema>) {
  const recipe =
    typeof input.recipeIdOrJson === 'string'
      ? ALL_CATALOG_RECIPES.find((r) => r.id === input.recipeIdOrJson)
      : (input.recipeIdOrJson as unknown as Recipe);
  if (!recipe || !Array.isArray(recipe.ingredients)) {
    throw new Error('Recipe not found or invalid recipeJson.');
  }
  const pricing = calculateRecipeCost(
    recipe,
    input.servings,
    input.countryCode,
    {},
    input.customPriceOverrides ?? {}
  );
  return {
    title: recipe.title,
    servings: input.servings,
    currency: pricing.country.currencyCode,
    totalCost: pricing.totalCost,
    costPerPlate: pricing.costPerPlate,
    formattedCostPerPlate: formatCurrency(pricing.costPerPlate, pricing.country),
    items: pricing.items.map((i) => ({
      name: i.displayName,
      quantity: i.displayQty,
      unit: i.displayUnit,
      cost: i.unitCost,
    })),
  };
}

export function runRescueCookingTool(input: z.infer<typeof RescueCookingSchema>) {
  const p = input.problem.toLowerCase();
  const match =
    RESCUE_TIPS.find((tip) => p.includes(tip.id.replace('-', ' ')) || p.includes(tip.title.toLowerCase().split(' ')[1] || '')) ??
    RESCUE_TIPS.find((t) =>
      (p.includes('salt') && t.id === 'salty') ||
      (p.includes('spic') && t.id === 'spicy') ||
      (p.includes('water') && t.id === 'watery') ||
      (p.includes('burn') && t.id === 'burnt') ||
      (p.includes('rice') && t.id === 'undercooked-rice') ||
      (p.includes('cake') && t.id === 'cake-sunk')
    ) ??
    RESCUE_TIPS[0];

  return {
    problem: input.problem,
    dishContext: input.dishContext ?? '',
    languageCode: input.languageCode,
    fix: match,
  };
}

function asTextResult(payload: unknown) {
  return {
    content: [{type: 'text' as const, text: JSON.stringify(payload, null, 2)}],
  };
}

/**
 * Builds a fresh MCP server instance exposing all 6 live KitchenAI tools.
 */
export function createKitchenAIMcpServer(): McpServer {
  const server = new McpServer({
    name: 'kitchenai-mcp-server',
    version: '1.0.0',
  });

  server.tool(
    'search_recipes',
    'Search KitchenAI recipes by query, ingredients, cuisine, continent, or max cooking time.',
    SearchRecipesSchema.shape,
    async (args) => asTextResult(runSearchRecipesTool(args))
  );

  server.tool(
    'generate_recipe',
    'Generate a tailored KitchenAI recipe with equipment adaptations and country pricing.',
    GenerateRecipeSchema.shape,
    async (args) => asTextResult(runGenerateRecipeTool(args))
  );

  server.tool(
    'customize_recipe',
    'Customize any recipe in place for kid-friendly spice, swaps, scaling, or equipment.',
    CustomizeRecipeSchema.shape,
    async (args) => asTextResult(runCustomizeRecipeTool(args))
  );

  server.tool(
    'find_substitution',
    'Find Taste-Match allergy-safe ingredient substitutions with price multipliers.',
    FindSubstitutionSchema.shape,
    async (args) => asTextResult(runFindSubstitutionTool(args))
  );

  server.tool(
    'scale_and_price',
    'Scale recipe ingredients with non-linear salt/spice math and compute local currency costs.',
    ScaleAndPriceSchema.shape,
    async (args) => asTextResult(runScaleAndPriceTool(args))
  );

  server.tool(
    'rescue_cooking_problem',
    'Return fast science-backed kitchen rescue instructions for cooking mistakes.',
    RescueCookingSchema.shape,
    async (args) => asTextResult(runRescueCookingTool(args))
  );

  return server;
}

/**
 * Streamable HTTP handler helper for Express / Cloudflare Worker deployment.
 */
export async function handleMcpHttpRequest(req: unknown, res: unknown, parsedBody?: unknown): Promise<void> {
  const server = createKitchenAIMcpServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  await server.connect(transport);
  await transport.handleRequest(req as Parameters<typeof transport.handleRequest>[0], res as Parameters<typeof transport.handleRequest>[1], parsedBody);
}

// Run stdio transport directly when invoked as: npx tsx mcp/kitchenai-mcp-server.ts --stdio
const invokedAsCli =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv.includes('--stdio');

if (invokedAsCli) {
  const server = createKitchenAIMcpServer();
  const transport = new StdioServerTransport();
  server.connect(transport).catch((err) => {
    console.error('KitchenAI MCP stdio error:', err);
    process.exit(1);
  });
}
