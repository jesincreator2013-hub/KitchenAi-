import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addCustomShoppingItem,
  addRecipeIngredientsToList,
  assignMealPlanSlot,
  buildWeeklyShoppingList,
  buildWhatsAppShareUrl,
  clearCheckedShoppingItems,
  formatShoppingListForWhatsApp,
  removeMealPlanSlot,
  toggleShoppingItem,
  type MealPlanEntry,
  type ShoppingListItem,
} from './mealPlanner';

test('addRecipeIngredientsToList scales servings and merges matching ingredients', () => {
  const recipe = {
    title: 'Dhal Curry',
    baseServings: 2,
    ingredients: [
      {name: 'Red lentils', baseQuantity: 200, unit: 'g'},
      {name: 'Garlic', baseQuantity: 2, unit: 'cloves'},
    ] as any,
  };
  const first = addRecipeIngredientsToList([], recipe, 4);
  assert.equal(first.length, 2);
  assert.equal(first[0].quantity, 400);
  assert.equal(first[1].quantity, 4);

  const merged = addRecipeIngredientsToList(first, recipe, 2);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].quantity, 600);
  assert.equal(merged[1].quantity, 6);
});

test('addCustomShoppingItem validates name and rejects negative quantities', () => {
  const shortRes = addCustomShoppingItem([], 'a', '1', 'kg');
  assert.ok(shortRes.error);
  assert.equal(shortRes.items.length, 0);

  const negRes = addCustomShoppingItem([], 'Tomatoes', '-2', 'kg');
  assert.ok(negRes.error);
  assert.equal(negRes.items.length, 0);

  const okRes = addCustomShoppingItem([], '  Coconut milk  ', '2', 'cans');
  assert.equal(okRes.error, null);
  assert.equal(okRes.items.length, 1);
  assert.equal(okRes.items[0].name, 'Coconut milk');
  assert.equal(okRes.items[0].quantity, 2);

  const dupRes = addCustomShoppingItem(okRes.items, 'coconut milk', '1', 'cans');
  assert.equal(dupRes.items.length, 1);
  assert.equal(dupRes.items[0].quantity, 3);
});

test('toggleShoppingItem and clearCheckedShoppingItems update list cleanly', () => {
  const items: ShoppingListItem[] = [
    {id: '1', name: 'Rice', quantity: 1, unit: 'kg', checked: false},
    {id: '2', name: 'Salt', quantity: 1, unit: 'pack', checked: false},
  ];
  const toggled = toggleShoppingItem(items, '1');
  assert.equal(toggled[0].checked, true);
  const cleared = clearCheckedShoppingItems(toggled);
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0].id, '2');
});

test('meal planner assigns, replaces, removes slots, and builds weekly shopping list', () => {
  let plan: MealPlanEntry[] = [];
  plan = assignMealPlanSlot(plan, 'Mon', 'Dinner', {id: 'r1', title: 'Dhal', baseServings: 2}, 4);
  plan = assignMealPlanSlot(plan, 'Tue', 'Lunch', {id: 'r2', title: 'Pasta', baseServings: 2}, 2);
  assert.equal(plan.length, 2);

  plan = assignMealPlanSlot(plan, 'Mon', 'Dinner', {id: 'r2', title: 'Pasta', baseServings: 2}, 2);
  assert.equal(plan.length, 2);
  assert.equal(plan.find((p) => p.slotKey === 'Mon:Dinner')?.recipeId, 'r2');

  const recipesById = new Map([
    [
      'r2',
      {
        title: 'Pasta',
        baseServings: 2,
        ingredients: [{name: 'Penne', baseQuantity: 250, unit: 'g'}] as any,
      },
    ],
  ]);
  const weekly = buildWeeklyShoppingList([], plan, recipesById);
  assert.equal(weekly.length, 1);
  assert.equal(weekly[0].quantity, 500);

  const removed = removeMealPlanSlot(plan, 'Mon:Dinner');
  assert.equal(removed.length, 1);
});

test('formatShoppingListForWhatsApp and buildWhatsAppShareUrl generate safe encoded wa.me link', () => {
  const items: ShoppingListItem[] = [
    {id: '1', name: 'Onion', quantity: 3, unit: 'pcs', checked: false},
    {id: '2', name: 'Oil', quantity: 1, unit: 'bottle', checked: true},
  ];
  const text = formatShoppingListForWhatsApp(items, 'Weekly Market List');
  assert.ok(text.includes('Weekly Market List'));
  assert.ok(text.includes('- Onion (3 pcs)'));
  assert.ok(!text.includes('Oil'));

  const url = buildWhatsAppShareUrl(text);
  assert.ok(url.startsWith('https://wa.me/?text='));
  assert.ok(decodeURIComponent(url).includes('Onion (3 pcs)'));
});
