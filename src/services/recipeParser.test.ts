import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROVIDER_TIMEOUT_MS,
  parseAndValidateRecipe,
  parseAndValidateRecipeDetailed,
  stripModelArtifacts,
  withAbortTimeout,
} from './recipeParser';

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

test('stripModelArtifacts handles unclosed <think> block cleanly', () => {
  const raw = '<think>running out of tokens before closing tag';
  assert.equal(stripModelArtifacts(raw), '');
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
      60
    ),
    /aborted/
  );
});
