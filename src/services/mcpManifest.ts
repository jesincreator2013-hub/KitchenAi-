import {getCountryByCode} from '../data/countries';
import {EQUIPMENT_OPTIONS} from './equipmentService';
import type {EquipmentId, Recipe} from '../types/kitchen';

export const MCP_TOOL_NAMES = [
  'search_recipes',
  'generate_recipe',
  'customize_recipe',
  'find_substitution',
  'scale_and_price',
  'rescue_cooking_problem',
] as const;

export function buildMcpHostConfig(serverUrl: string) {
  const cleanUrl = serverUrl.trim() || 'http://localhost:3000/api/mcp';
  return {
    mcpServers: {
      kitchenai: {
        url: cleanUrl,
        transport: 'streamable-http',
        description: 'KitchenAI global cooking companion — 6 deterministic + AI tools (zero client secrets).',
      },
    },
  };
}

export function buildMcpManifest(serverUrl: string) {
  const cleanUrl = serverUrl.trim() || 'http://localhost:3000/api/mcp';
  return {
    schemaVersion: '1.0.0',
    name: 'KitchenAI MCP Server',
    description: 'Search, generate, customize, substitute, scale/price, and rescue recipes across 150+ languages.',
    transport: {
      type: 'streamable-http',
      endpoint: cleanUrl,
      stdioCommand: 'npx tsx mcp/kitchenai-mcp-server.ts --stdio',
    },
    authentication: {
      type: 'none',
      note: 'Server-side keys stay strictly in backend environment variables — never in client manifests.',
    },
    tools: [
      {
        name: 'search_recipes',
        description: 'Search built-in & continent recipes by query, ingredients, cuisine, continent, or max time.',
        inputSchema: {
          type: 'object',
          properties: {
            query: {type: 'string'},
            ingredients: {type: 'array', items: {type: 'string'}},
            cuisine: {type: 'string'},
            continent: {type: 'string'},
            maxMinutes: {type: 'number'},
            countryCode: {type: 'string'},
            languageCode: {type: 'string'},
          },
        },
      },
      {
        name: 'generate_recipe',
        description: 'Compose a tailored recipe with equipment workarounds and country pricing bases.',
        inputSchema: {
          type: 'object',
          required: ['ingredients', 'servings', 'countryCode', 'languageCode'],
          properties: {
            ingredients: {type: 'array', items: {type: 'string'}},
            equipment: {type: 'array', items: {type: 'string'}},
            craving: {type: 'string'},
            servings: {type: 'number'},
            budget: {type: 'number'},
            countryCode: {type: 'string'},
            languageCode: {type: 'string'},
            spiceLevel: {type: 'string'},
          },
        },
      },
      {
        name: 'customize_recipe',
        description: 'Modify a recipe in place for kid-friendly spice, missing ingredients, or one-pot/missing equipment.',
        inputSchema: {
          type: 'object',
          required: ['recipeJson', 'instruction'],
          properties: {
            recipeJson: {type: 'object'},
            instruction: {type: 'string'},
            availableIngredients: {type: 'array', items: {type: 'string'}},
            availableEquipment: {type: 'array', items: {type: 'string'}},
          },
        },
      },
      {
        name: 'find_substitution',
        description: 'Return Taste-Match allergy-safe ingredient swaps with cost delta multiplier.',
        inputSchema: {
          type: 'object',
          required: ['ingredient', 'countryCode', 'servings'],
          properties: {
            ingredient: {type: 'string'},
            countryCode: {type: 'string'},
            allergyFlags: {type: 'array', items: {type: 'string'}},
            servings: {type: 'number'},
          },
        },
      },
      {
        name: 'scale_and_price',
        description: 'Scale a recipe deterministically (non-linear salt/spice scaling) and compute local currency costs.',
        inputSchema: {
          type: 'object',
          required: ['recipeIdOrJson', 'servings', 'countryCode'],
          properties: {
            recipeIdOrJson: {oneOf: [{type: 'string'}, {type: 'object'}]},
            servings: {type: 'number'},
            countryCode: {type: 'string'},
            customPriceOverrides: {type: 'object'},
          },
        },
      },
      {
        name: 'rescue_cooking_problem',
        description: 'Return fast science-backed fixes for salty, spicy, watery, burnt, curdled, or sunk dishes.',
        inputSchema: {
          type: 'object',
          required: ['problem', 'languageCode'],
          properties: {
            problem: {type: 'string'},
            dishContext: {type: 'string'},
            languageCode: {type: 'string'},
          },
        },
      },
    ],
  };
}

export function buildOpenApiSpec(serverUrl: string) {
  const baseUrl = serverUrl.trim().replace(/\/api\/mcp\/?$/, '') || 'http://localhost:3000';
  return {
    openapi: '3.1.0',
    info: {
      title: 'KitchenAI Tools API',
      version: '1.0.0',
      description: 'OpenAPI 3.1 schema for ChatGPT Actions, Gemini Extensions, and Grok-compatible tool callers.',
    },
    servers: [{url: baseUrl}],
    paths: {
      '/api/mcp/tools/search_recipes': {
        post: {
          operationId: 'search_recipes',
          summary: 'Search recipes by query, ingredients, cuisine, continent, and max cooking time.',
          requestBody: {required: true, content: {'application/json': {schema: {type: 'object'}}}},
          responses: {'200': {description: 'Matching recipes'}},
        },
      },
      '/api/mcp/tools/generate_recipe': {
        post: {
          operationId: 'generate_recipe',
          summary: 'Generate a recipe matching available pantry, equipment, craving, and currency.',
          requestBody: {required: true, content: {'application/json': {schema: {type: 'object'}}}},
          responses: {'200': {description: 'Generated recipe'}},
        },
      },
      '/api/mcp/tools/customize_recipe': {
        post: {
          operationId: 'customize_recipe',
          summary: 'Customize an existing recipe in place.',
          requestBody: {required: true, content: {'application/json': {schema: {type: 'object'}}}},
          responses: {'200': {description: 'Customized recipe'}},
        },
      },
      '/api/mcp/tools/find_substitution': {
        post: {
          operationId: 'find_substitution',
          summary: 'Find allergy-safe Taste-Match ingredient substitutions.',
          requestBody: {required: true, content: {'application/json': {schema: {type: 'object'}}}},
          responses: {'200': {description: 'Substitution options'}},
        },
      },
      '/api/mcp/tools/scale_and_price': {
        post: {
          operationId: 'scale_and_price',
          summary: 'Scale recipe servings and calculate deterministic country pricing.',
          requestBody: {required: true, content: {'application/json': {schema: {type: 'object'}}}},
          responses: {'200': {description: 'Scaled quantities and cost per plate'}},
        },
      },
      '/api/mcp/tools/rescue_cooking_problem': {
        post: {
          operationId: 'rescue_cooking_problem',
          summary: 'Get instant kitchen rescue instructions.',
          requestBody: {required: true, content: {'application/json': {schema: {type: 'object'}}}},
          responses: {'200': {description: 'Rescue steps'}},
        },
      },
    },
  };
}

export function downloadJsonFile(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], {type: 'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Packages the active recipe, equipment, allergies, country currency, and language
 * into a ready-to-paste prompt for Claude, Gemini, ChatGPT, or Grok.
 */
export function buildAgentHandoffPrompt(input: {
  agent: 'Claude' | 'Gemini' | 'ChatGPT' | 'Grok';
  recipe?: Recipe;
  equipment: EquipmentId[];
  countryCode: string;
  languageName: string;
}): string {
  const country = getCountryByCode(input.countryCode);
  const eqLabels =
    input.equipment.length > 0
      ? input.equipment
          .map((id) => EQUIPMENT_OPTIONS.find((o) => o.id === id)?.label ?? id)
          .join(', ')
      : 'Standard kitchen equipment';

  const header = `Hi ${input.agent}, act as my KitchenAI sous-chef in ${country.countryName} (${country.currencyCode}). Reply in ${input.languageName}.\nMy available equipment: ${eqLabels}.`;

  if (!input.recipe) {
    return `${header}\nHelp me plan a tasty budget-friendly meal tonight using everyday local ingredients. Include safe internal temperatures (74°C / 165°F for poultry) and practical substitutions.`;
  }

  const ingList = input.recipe.ingredients
    .map((i) => `- ${i.baseQuantity} ${i.unit} ${i.name}`)
    .join('\n');
  const allergySet = new Set(input.recipe.ingredients.flatMap((i) => i.allergyFlags));
  const allergyText = allergySet.size > 0 ? Array.from(allergySet).join(', ') : 'None flagged';

  return `${header}\nActive Recipe: ${input.recipe.title} (${input.recipe.cuisine}, ${input.recipe.baseServings} servings)\nPotential Allergens: ${allergyText}\nIngredients:\n${ingList}\n\nPlease suggest smart local swaps to lower cost in ${country.currencyCode}, adapt steps for my equipment, and answer my follow-up cooking questions concisely.`;
}
