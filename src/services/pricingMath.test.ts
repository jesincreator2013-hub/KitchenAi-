import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateRecipeCost,
  calculateSwapDelta,
  formatCurrency,
  scaleQuantity,
} from './pricingMath';
import {get3VideoTutorials} from './videoLinks';
import {STARTER_RECIPES} from '../data/starterRecipes';
import {TASTE_MATCH_SWAPS} from '../data/substitutions';
import {LANGUAGES_200, getLanguageEntry} from '../data/languages200';
import {getCountryByCode} from '../data/countries';

test('non-linear spice & salt scaling prevents overshoot at large servings', () => {
  const linear = scaleQuantity(100, 2, 10, 'linear');
  const spice = scaleQuantity(10, 2, 10, 'spice');
  const salt = scaleQuantity(10, 2, 10, 'salt');

  assert.equal(linear, 500);
  assert.ok(spice < 50 && spice > 25, `expected moderate spice scale, got ${spice}`);
  assert.ok(salt < spice, `expected salt scale gentler than spice scale, got salt=${salt} spice=${spice}`);
});

test('country pricing math updates deterministically across LKR, INR, USD, GBP, EUR', () => {
  const pasta = STARTER_RECIPES.find((r) => r.id === 'it-tomato-basil-pasta')!;
  const lkr = calculateRecipeCost(pasta, 2, 'LK');
  const inr = calculateRecipeCost(pasta, 2, 'IN');
  const usd = calculateRecipeCost(pasta, 2, 'US');
  const gbp = calculateRecipeCost(pasta, 2, 'GB');
  const eur = calculateRecipeCost(pasta, 2, 'EU');

  assert.equal(lkr.costPerPlate, Math.round(lkr.totalCost / 2 / 5) * 5);
  assert.ok(lkr.totalCost > inr.totalCost);
  assert.ok(inr.totalCost > usd.totalCost);
  assert.ok(gbp.totalCost > 0 && eur.totalCost > 0);
  assert.ok(formatCurrency(lkr.costPerPlate, getCountryByCode('LK')).startsWith('Rs.'));
  assert.ok(formatCurrency(inr.costPerPlate, getCountryByCode('IN')).startsWith('₹'));
});

test('Taste-Match Italian Parmesan -> Aged Cheddar swap reduces cost accurately', () => {
  const pasta = STARTER_RECIPES.find((r) => r.id === 'it-tomato-basil-pasta')!;
  const parm = pasta.ingredients.find((i) => i.id === 'parmesan')!;
  const cheddar = TASTE_MATCH_SWAPS.parmesan[0];

  const basePricing = calculateRecipeCost(pasta, 2, 'LK');
  const swappedPricing = calculateRecipeCost(pasta, 2, 'LK', {parmesan: cheddar});
  const delta = calculateSwapDelta(parm, cheddar, 2, 2, 'LK');

  assert.ok(delta.delta < 0, 'Aged Cheddar should save money vs imported Parmesan');
  assert.ok(swappedPricing.totalCost < basePricing.totalCost);
  assert.ok(swappedPricing.totalSavingsFromSwaps > 0);
});

test('every recipe yields exactly 3 key-free YouTube tutorial slots', () => {
  const taTutorials = get3VideoTutorials(
    'lk-egg-curry',
    'Sri Lankan Egg Curry',
    'இலங்கை முட்டை குழம்பு',
    'ta'
  );
  assert.equal(taTutorials.length, 3);
  assert.deepEqual(
    taTutorials.map((t) => t.slot),
    ['quick_short', 'full_tutorial', 'local_language']
  );
  assert.ok(taTutorials.every((t) => t.searchUrl.startsWith('https://www.youtube.com/results?search_query=')));
  assert.ok(taTutorials[2].searchUrl.includes('Tamil'));
});

test('languages directory ships 200+ entries with RTL flags for Arabic & Urdu', () => {
  assert.ok(LANGUAGES_200.length >= 200, `expected 200+ languages, got ${LANGUAGES_200.length}`);
  assert.equal(getLanguageEntry('ar').rtl, true);
  assert.equal(getLanguageEntry('ur').rtl, true);
  assert.equal(getLanguageEntry('he').rtl, true);
  assert.equal(getLanguageEntry('en').rtl, false);
  assert.equal(getLanguageEntry('ta').prebundled, true);
  assert.equal(getLanguageEntry('si').prebundled, true);
});
