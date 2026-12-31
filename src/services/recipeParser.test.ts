import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROVIDER_TIMEOUT_MS,
  extractAndParseJson,
  parseAndValidateRecipe,
  parseAndValidateRecipeDetailed,
  stripModelArtifacts,
  withAbortTimeout,
} from './recipeParser';

test('extractAndParseJson strips <reasoning> and <think> tags, fences, and prose', () => {
  const withReasoning = `<reasoning>
1. We need fresh fish, boiled potatoes, green chillies, and breadcrumbs.
2. Cutlets should be coated and shallow/deep fried until golden.
</reasoning>
Here is the requested authentic Sri Lankan fish cutlet recipe:
\`\`\`json
{
  "title": "Authentic Sri Lankan Fish Cutlets",
  "servings": 4,
  "ingredients": ["canned mackerel", "potatoes", "onion", "chilli"]
}
\`\`\`
Enjoy cooking!`;

  const parsed = extractAndParseJson<{title: string; servings: number}>(withReasoning);
  assert.ok(parsed);
  assert.equal(parsed.title, 'Authentic Sri Lankan Fish Cutlets');
  assert.equal(parsed.servings, 4);

  // Direct prose without fences
  const withProse = 'Sure! {"title":"Quick Fish Cutlet","cookMinutes":15} That is all.';
  const parsedProse = extractAndParseJson<{title: string}>(withProse);
  assert.ok(parsedProse);
  assert.equal(parsedProse.title, 'Quick Fish Cutlet');

  // Truncated / invalid input returns null instead of throwing
  assert.equal(extractAndParseJson(''), null);
  assert.equal(extractAndParseJson('not a json at all'), null);
  assert.equal(extractAndParseJson('{ broken: json'), null);
  assert.equal(extractAndParseJson('<reasoning>unclosed reasoning block'), null);
});

test('stripModelArtifacts removes <think> blocks, markdown fences, and stray prose', () => {
  const raw = `<think>
Let me think about a quick Sri Lankan dinner...
</think>
Here is your recipe:
\`\`\`json
{"title":"Egg Curry","ingredients":[{"name":"Eggs","baseQuantity":3,"unit":"pcs"}],"steps":[{"index":1,"instruction":"Simmer gently."}]}
\`\`\`
Enjoy!`;

  const cleaned = stripModelArtifacts(raw);
  const parsed = JSON.parse(cleaned) as {title: string};
  assert.equal(parsed.title, 'Egg Curry');
});

test('stripModelArtifacts handles unclosed <think> and <reasoning> blocks cleanly', () => {
  assert.equal(stripModelArtifacts('<think>running out of tokens before closing tag'), '');
  assert.equal(stripModelArtifacts('<reasoning>running out of tokens before closing tag'), '');
});

test('parseAndValidateRecipe rejects empty or incomplete JSON cleanly', () => {
  assert.equal(parseAndValidateRecipe('', {languageCode: 'en', mealGoal: 'Balanced', engineUsed: 'Helium'}), null);
  assert.equal(parseAndValidateRecipe('{}', {languageCode: 'en', mealGoal: 'Balanced', engineUsed: 'Helium'}), null);
  assert.equal(
    parseAndValidateRecipe(
      JSON.stringify({title: 'Incomplete', ingredients: [], steps: []}),
      {languageCode: 'en', mealGoal: 'Balanced', engineUsed: 'Gemini 3 Flash'}
    ),
    null
  );
});

test('parseAndValidateRecipe normalizes recipe, adds engineUsed, swaps, safety note, and 3 YouTube tutorials', () => {
  const raw = `<think>Quick fusion plan</think>\`\`\`json
{
  "title": "Spicy Chicken Parmesan Pasta",
  "localizedTitle": "Spicy Chicken Parmesan Pasta",
  "cuisine": "Fusion",
  "difficulty": "Easy",
  "prepMinutes": 10,
  "cookMinutes": 18,
  "baseServings": 2,
  "description": "Fast fusion pasta.",
  "ingredients": [
    {"id":"chicken","name":"Chicken breast","baseQuantity":250,"unit":"g","spiceScaleMode":"linear","category":"protein","basePriceUSD":1.8},
    {"id":"parm","name":"Parmesan","baseQuantity":40,"unit":"g","spiceScaleMode":"linear","category":"dairy","basePriceUSD":1.2}
  ],
  "steps": [
    {"index":1,"instruction":"Sear chicken until golden.","durationSeconds":300,"timerLabel":"Sear Chicken"}
  ],
  "nutrition": {"calories":490,"proteinG":34,"carbsG":48,"fatG":17,"fiberG":3,"oilLevel":"balanced","sugarLevel":"balanced"}
}
\`\`\``;

  const recipe = parseAndValidateRecipe(raw, {
    languageCode: 'en',
    mealGoal: 'High Protein',
    engineUsed: 'NVIDIA NIM',
    idPrefix: 'nim',
  });

  assert.ok(recipe);
  assert.equal(recipe.engineUsed, 'NVIDIA NIM');
  assert.equal(recipe.videoTutorials.length, 3);
  assert.equal(recipe.verifiedSource, 'ai-generated');
  assert.ok(recipe.ingredients[1].substitutions.length > 0);
  assert.ok(recipe.safetyAlerts?.some((a) => a.includes('74°C')));
});

test('withAbortTimeout aborts slow calls strictly after timeoutMs and defaults to 25s', async () => {
  assert.equal(PROVIDER_TIMEOUT_MS, 25000);
  const badJson = parseAndValidateRecipeDetailed('<think>thinking</think>{broken json', {
    languageCode: 'en',
    mealGoal: 'Balanced',
    engineUsed: 'Helium',
  });
  assert.equal(badJson.recipe, null);
  assert.ok(badJson.error?.includes('JSON parse error'));

  await assert.rejects(
    withAbortTimeout(
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
      100
    ),
    (err: unknown) =>
      err instanceof Error &&
      err.name === 'TimeoutError' &&
      err.message.includes('This took too long')
  );

  const externalController = new AbortController();
  setTimeout(() => externalController.abort(), 30);
  await assert.rejects(
    withAbortTimeout(
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
      5000,
      externalController.signal
    ),
    (err: unknown) => err instanceof Error && err.name === 'AbortError'
  );
});
