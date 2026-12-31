import assert from 'node:assert/strict';
import test from 'node:test';
import {
  safeFetchJson,
  searchFreeRecipes,
  searchTheMealDB,
  searchWikipedia,
} from './freeRecipeSearch.ts';

test('searchFreeRecipes returns empty arrays cleanly on empty queries', async () => {
  const empty = await searchFreeRecipes('   ');
  assert.deepEqual(empty, {meals: [], wiki: []});
});

test('safeFetchJson returns null cleanly on non-OK HTTP status, non-JSON content-type, and network errors', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response('Not Found', {status: 404, headers: {'content-type': 'text/plain'}})) as typeof fetch;
    assert.equal(await safeFetchJson('https://example.com/404', 500), null);

    globalThis.fetch = (async () =>
      new Response('<html>oops</html>', {status: 200, headers: {'content-type': 'text/html'}})) as typeof fetch;
    assert.equal(await safeFetchJson('https://example.com/html', 500), null);

    globalThis.fetch = (async () => {
      throw new Error('Network down');
    }) as typeof fetch;
    assert.equal(await safeFetchJson('https://example.com/err', 500), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('searchTheMealDB & searchWikipedia parse cleanly, strip HTML tags, and degrade independently via Promise.allSettled', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;

  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetchCount += 1;
      const url = String(input);
      if (url.includes('themealdb.com')) {
        return new Response(
          JSON.stringify({
            meals: [
              {
                idMeal: '52772',
                strMeal: 'Teriyaki Chicken Casserole',
                strArea: 'Japanese',
                strCategory: 'Chicken',
                strMealThumb: 'https://www.themealdb.com/images/media/meals/wvpsxx1468256321.jpg',
                strYoutube: 'https://www.youtube.com/watch?v=4aZr5hZXP_s',
                strSource: null,
                strInstructions: 'Preheat oven.\r\n\r\nBake chicken for 25 mins.',
                strIngredient1: 'soy sauce',
                strMeasure1: '3/4 cup',
                strIngredient2: 'chicken breasts',
                strMeasure2: '2',
                strIngredient3: '',
                strMeasure3: ' ',
              },
            ],
          }),
          {status: 200, headers: {'content-type': 'application/json'}}
        );
      }
      if (url.includes('wikipedia.org')) {
        return new Response(
          JSON.stringify({
            query: {
              search: [
                {
                  title: 'Teriyaki sauce',
                  snippet: '<span class="searchmatch">Teriyaki</span> is a cooking technique.',
                },
              ],
            },
          }),
          {status: 200, headers: {'content-type': 'application/json; charset=utf-8'}}
        );
      }
      throw new Error('Unexpected URL');
    }) as typeof fetch;

    const first = await searchFreeRecipes('Teriyaki Chicken Unique Test');
    assert.equal(first.meals.length, 1);
    assert.equal(first.meals[0].title, 'Teriyaki Chicken Casserole');
    assert.equal(first.meals[0].ingredients.length, 2);
    assert.deepEqual(first.meals[0].ingredients[0], {item: 'soy sauce', measure: '3/4 cup'});
    assert.equal(first.meals[0].steps.length, 2);
    assert.equal(first.meals[0].source, 'TheMealDB');

    assert.equal(first.wiki.length, 1);
    assert.equal(first.wiki[0].title, 'Teriyaki sauce');
    assert.equal(first.wiki[0].snippet, 'Teriyaki is a cooking technique.');
    assert.equal(first.wiki[0].url, 'https://en.wikipedia.org/wiki/Teriyaki_sauce');
    assert.equal(first.wiki[0].source, 'Wikipedia');

    const countAfterFirst = fetchCount;
    const second = await searchFreeRecipes('teriyaki chicken unique test');
    assert.equal(fetchCount, countAfterFirst, '30-minute in-memory cache should avoid repeat fetch');
    assert.equal(second.meals.length, 1);

    // Partial failure test: TheMealDB fails while Wikipedia still returns cleanly
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('themealdb.com')) {
        return new Response('Server error', {status: 500, headers: {'content-type': 'text/plain'}});
      }
      return new Response(
        JSON.stringify({
          query: {
            search: [{title: 'Hoppers', snippet: '<b>Appam</b> pancake dish'}],
          },
        }),
        {status: 200, headers: {'content-type': 'application/json'}}
      );
    }) as typeof fetch;

    const partial = await searchFreeRecipes('Appam Partial Failure Test');
    assert.equal(partial.meals.length, 0);
    assert.equal(partial.wiki.length, 1);
    assert.equal(partial.wiki[0].snippet, 'Appam pancake dish');
    assert.equal((await searchTheMealDB('anything')).length, 0);
    assert.equal((await searchWikipedia('anything')).length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
