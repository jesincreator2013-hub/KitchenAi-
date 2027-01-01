// Pure helpers for the Shopping List and Weekly Meal Planner.
// Zero UI dependencies — safe to use in browser components and Node tests.

import type {Recipe} from '../types/kitchen';
import {trimText} from './formSecurity';

export const WEEK_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
export type WeekDay = (typeof WEEK_DAYS)[number];

export const MEAL_SLOTS = ['Breakfast', 'Lunch', 'Dinner'] as const;
export type MealSlot = (typeof MEAL_SLOTS)[number];

export interface ShoppingListItem {
  id: string;
  name: string;
  quantity: number;
  unit: string;
  checked: boolean;
  sourceRecipe?: string;
}

export interface MealPlanEntry {
  slotKey: string; // e.g. "Mon:Dinner"
  day: WeekDay;
  slot: MealSlot;
  recipeId: string;
  recipeTitle: string;
  servings: number;
}

export function makeMealSlotKey(day: WeekDay, slot: MealSlot): string {
  return `${day}:${slot}`;
}

export function normalizeIngredientKey(name: string, unit: string): string {
  const cleanName = trimText(name).toLowerCase().replace(/\s+/g, ' ');
  const cleanUnit = trimText(unit).toLowerCase().replace(/\s+/g, ' ');
  return `${cleanName}__${cleanUnit}`;
}

export function roundQuantity(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 100) / 100;
}

export function formatShoppingQuantity(quantity: number, unit: string): string {
  const rounded = roundQuantity(quantity);
  const cleanUnit = trimText(unit);
  if (rounded <= 0) return cleanUnit;
  const qtyText = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/\.?0+$/, '');
  return cleanUnit ? `${qtyText} ${cleanUnit}` : qtyText;
}

export function addRecipeIngredientsToList(
  existing: ShoppingListItem[],
  recipe: Pick<Recipe, 'title' | 'baseServings' | 'ingredients'>,
  servings?: number
): ShoppingListItem[] {
  const baseServings = Math.max(1, Number(recipe.baseServings) || 2);
  const targetServings = Math.max(1, Math.min(100, Number(servings) || baseServings));
  const multiplier = targetServings / baseServings;
  const byKey = new Map<string, ShoppingListItem>();

  for (const item of existing) {
    byKey.set(normalizeIngredientKey(item.name, item.unit), {...item});
  }

  const ingredients = Array.isArray(recipe.ingredients) ? recipe.ingredients : [];
  for (const ing of ingredients) {
    const name = trimText(ing.name, 100);
    if (!name) continue;
    const unit = trimText(ing.unit || '', 30);
    const rawQty = Number(ing.baseQuantity);
    const scaledQty =
      Number.isFinite(rawQty) && rawQty > 0 ? roundQuantity(rawQty * multiplier) : 0;
    const key = normalizeIngredientKey(name, unit);
    const prev = byKey.get(key);
    if (prev) {
      prev.quantity = roundQuantity(prev.quantity + scaledQty);
      prev.checked = false;
      if (!prev.sourceRecipe) prev.sourceRecipe = recipe.title;
    } else {
      byKey.set(key, {
        id: `shop-${key.replace(/[^a-z0-9]+/g, '-')}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        quantity: scaledQty,
        unit,
        checked: false,
        sourceRecipe: recipe.title,
      });
    }
  }

  return Array.from(byKey.values());
}

export function addCustomShoppingItem(
  existing: ShoppingListItem[],
  rawName: string,
  rawQty?: string | number,
  rawUnit?: string
): {items: ShoppingListItem[]; error: string | null} {
  const name = trimText(rawName, 100);
  if (name.length < 2) {
    return {items: existing, error: 'Please enter an item name (at least 2 characters).'};
  }
  const unit = trimText(rawUnit || '', 30);
  let quantity = 1;
  if (rawQty !== undefined && String(rawQty).trim() !== '') {
    const parsed = Number(rawQty);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100_000) {
      return {items: existing, error: 'Quantity must be zero or a positive number.'};
    }
    quantity = roundQuantity(parsed);
  }
  const key = normalizeIngredientKey(name, unit);
  const idx = existing.findIndex((i) => normalizeIngredientKey(i.name, i.unit) === key);
  if (idx >= 0) {
    const next = [...existing];
    next[idx] = {
      ...next[idx],
      quantity: roundQuantity(next[idx].quantity + quantity),
      checked: false,
    };
    return {items: next, error: null};
  }
  return {
    items: [
      {
        id: `shop-custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        quantity,
        unit,
        checked: false,
      },
      ...existing,
    ],
    error: null,
  };
}

export function toggleShoppingItem(items: ShoppingListItem[], id: string): ShoppingListItem[] {
  return items.map((item) => (item.id === id ? {...item, checked: !item.checked} : item));
}

export function removeShoppingItem(items: ShoppingListItem[], id: string): ShoppingListItem[] {
  return items.filter((item) => item.id !== id);
}

export function clearCheckedShoppingItems(items: ShoppingListItem[]): ShoppingListItem[] {
  return items.filter((item) => !item.checked);
}

export function assignMealPlanSlot(
  plan: MealPlanEntry[],
  day: WeekDay,
  slot: MealSlot,
  recipe: Pick<Recipe, 'id' | 'title' | 'baseServings'>,
  servings?: number
): MealPlanEntry[] {
  const slotKey = makeMealSlotKey(day, slot);
  const cleanServings = Math.max(1, Math.min(100, Math.round(Number(servings) || recipe.baseServings || 2)));
  const filtered = plan.filter((entry) => entry.slotKey !== slotKey);
  return [
    ...filtered,
    {
      slotKey,
      day,
      slot,
      recipeId: recipe.id,
      recipeTitle: recipe.title,
      servings: cleanServings,
    },
  ];
}

export function removeMealPlanSlot(plan: MealPlanEntry[], slotKey: string): MealPlanEntry[] {
  return plan.filter((entry) => entry.slotKey !== slotKey);
}

export function buildWeeklyShoppingList(
  existing: ShoppingListItem[],
  plan: MealPlanEntry[],
  recipesById: Map<string, Pick<Recipe, 'title' | 'baseServings' | 'ingredients'>>
): ShoppingListItem[] {
  let next = [...existing];
  for (const entry of plan) {
    const recipe = recipesById.get(entry.recipeId);
    if (!recipe) continue;
    next = addRecipeIngredientsToList(next, recipe, entry.servings);
  }
  return next;
}

export function formatShoppingListForWhatsApp(
  items: ShoppingListItem[],
  title = 'KitchenAI Shopping List'
): string {
  const unchecked = items.filter((i) => !i.checked);
  const active = unchecked.length > 0 ? unchecked : items;
  if (active.length === 0) return '';

  const lines = [trimText(title, 80), ''];
  for (const item of active) {
    const qty = formatShoppingQuantity(item.quantity, item.unit);
    lines.push(`- ${item.name}${qty ? ` (${qty})` : ''}`);
  }
  return lines.join('\n');
}

export function buildWhatsAppShareUrl(message: string): string {
  const clean = trimText(message, 3000);
  if (!clean) return '';
  return `https://wa.me/?text=${encodeURIComponent(clean)}`;
}
