import {useMemo, useState, type FormEvent} from 'react';
import {
  CalendarDays,
  Check,
  Copy,
  ListChecks,
  Plus,
  Share2,
  ShoppingCart,
  Trash2,
} from 'lucide-react';
import type {Recipe} from '../types/kitchen';
import {
  MEAL_SLOTS,
  WEEK_DAYS,
  buildWhatsAppShareUrl,
  formatShoppingListForWhatsApp,
  formatShoppingQuantity,
  makeMealSlotKey,
  type MealPlanEntry,
  type MealSlot,
  type ShoppingListItem,
  type WeekDay,
} from '../utils/mealPlanner';

interface CookingToolsPanelProps {
  availableRecipes: Recipe[];
  savedRecipes: Recipe[];
  shoppingList: ShoppingListItem[];
  mealPlan: MealPlanEntry[];
  onAddCustomItem: (name: string, qty: string, unit: string) => string | null;
  onToggleItem: (id: string) => void;
  onRemoveItem: (id: string) => void;
  onClearChecked: () => void;
  onClearAllItems: () => void;
  onAssignMeal: (day: WeekDay, slot: MealSlot, recipe: Recipe, servings: number) => void;
  onRemoveMeal: (slotKey: string) => void;
  onGenerateWeeklyList: () => void;
  onOpenRecipe: (recipe: Recipe) => void;
  onNotify: (msg: string) => void;
}

export function CookingToolsPanel({
  availableRecipes,
  savedRecipes,
  shoppingList,
  mealPlan,
  onAddCustomItem,
  onToggleItem,
  onRemoveItem,
  onClearChecked,
  onClearAllItems,
  onAssignMeal,
  onRemoveMeal,
  onGenerateWeeklyList,
  onOpenRecipe,
  onNotify,
}: CookingToolsPanelProps) {
  const [toolTab, setToolTab] = useState<'shopping' | 'planner'>('shopping');
  const [itemName, setItemName] = useState('');
  const [itemQty, setItemQty] = useState('1');
  const [itemUnit, setItemUnit] = useState('');
  const [itemError, setItemError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [selectedSlot, setSelectedSlot] = useState<{day: WeekDay; slot: MealSlot} | null>(null);
  const [pickRecipeId, setPickRecipeId] = useState('');
  const [pickServings, setPickServings] = useState(2);

  const recipeOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: Recipe[] = [];
    for (const r of [...savedRecipes, ...availableRecipes]) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      list.push(r);
    }
    return list;
  }, [savedRecipes, availableRecipes]);

  const recipesById = useMemo(() => {
    const map = new Map<string, Recipe>();
    for (const r of recipeOptions) map.set(r.id, r);
    return map;
  }, [recipeOptions]);

  const planByKey = useMemo(() => {
    const map = new Map<string, MealPlanEntry>();
    for (const entry of mealPlan) map.set(entry.slotKey, entry);
    return map;
  }, [mealPlan]);

  const uncheckedCount = shoppingList.filter((i) => !i.checked).length;
  const checkedCount = shoppingList.length - uncheckedCount;
  const shareText = useMemo(
    () => formatShoppingListForWhatsApp(shoppingList, 'KitchenAI Shopping List'),
    [shoppingList]
  );
  const whatsappUrl = useMemo(() => buildWhatsAppShareUrl(shareText), [shareText]);

  const handleAddItem = (e: FormEvent) => {
    e.preventDefault();
    const err = onAddCustomItem(itemName, itemQty, itemUnit);
    if (err) {
      setItemError(err);
      return;
    }
    setItemError(null);
    setItemName('');
    setItemQty('1');
    setItemUnit('');
  };

  const handleCopyList = async () => {
    if (!shareText) return;
    try {
      await navigator.clipboard.writeText(shareText);
      setCopied(true);
      onNotify('Shopping list copied!');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      onNotify('Copy unavailable in this browser.');
    }
  };

  const handleOpenSlotPicker = (day: WeekDay, slot: MealSlot) => {
    const existing = planByKey.get(makeMealSlotKey(day, slot));
    setSelectedSlot({day, slot});
    setPickRecipeId(existing?.recipeId || recipeOptions[0]?.id || '');
    setPickServings(existing?.servings || 2);
  };

  const handleSaveSlot = () => {
    if (!selectedSlot || !pickRecipeId) return;
    const recipe = recipesById.get(pickRecipeId);
    if (!recipe) return;
    onAssignMeal(selectedSlot.day, selectedSlot.slot, recipe, pickServings);
    setSelectedSlot(null);
  };

  return (
    <section className="rounded-3xl border border-[#EFE6D5] bg-white p-5 sm:p-6 shadow-xs space-y-5">
      {/* Header + Subtle Segmented Switch */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-[#1F2937]">
            Kitchen Planner &amp; List
          </h2>
          <p className="text-xs text-[#5C6573]">
            Saved locally on your device for fast offline cooking.
          </p>
        </div>

        <div className="inline-flex rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] p-1">
          <button
            type="button"
            onClick={() => setToolTab('shopping')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition min-h-[38px] ${
              toolTab === 'shopping'
                ? 'bg-[#1B7A43] text-white shadow-xs'
                : 'text-[#5C6573] hover:text-[#1F2937]'
            }`}
          >
            <ShoppingCart className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Shopping List</span>
            {uncheckedCount > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                  toolTab === 'shopping' ? 'bg-white/20 text-white' : 'bg-[#1B7A43]/12 text-[#1B7A43]'
                }`}
              >
                {uncheckedCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setToolTab('planner')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition min-h-[38px] ${
              toolTab === 'planner'
                ? 'bg-[#1B7A43] text-white shadow-xs'
                : 'text-[#5C6573] hover:text-[#1F2937]'
            }`}
          >
            <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Meal Planner</span>
            {mealPlan.length > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                  toolTab === 'planner' ? 'bg-white/20 text-white' : 'bg-[#F58220]/15 text-[#B45309]'
                }`}
              >
                {mealPlan.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* SHOPPING LIST TAB */}
      {toolTab === 'shopping' && (
        <div className="space-y-4">
          <form onSubmit={handleAddItem} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
            <input
              type="text"
              maxLength={100}
              value={itemName}
              onChange={(e) => {
                setItemName(e.target.value);
                if (itemError) setItemError(null);
              }}
              placeholder="Add ingredient (e.g., Red onions)"
              aria-label="Ingredient name"
              className="sm:col-span-6 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3.5 py-2.5 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none min-h-[42px]"
            />
            <input
              type="number"
              min={0}
              step="any"
              value={itemQty}
              onChange={(e) => {
                setItemQty(e.target.value);
                if (itemError) setItemError(null);
              }}
              placeholder="Qty"
              aria-label="Quantity"
              className="sm:col-span-2 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2.5 text-sm text-[#1F2937] tabular-nums focus:border-[#1B7A43] focus:outline-none min-h-[42px]"
            />
            <input
              type="text"
              maxLength={30}
              value={itemUnit}
              onChange={(e) => setItemUnit(e.target.value)}
              placeholder="Unit (g, pcs)"
              aria-label="Unit"
              className="sm:col-span-2 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2.5 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none min-h-[42px]"
            />
            <button
              type="submit"
              className="sm:col-span-2 inline-flex items-center justify-center gap-1 rounded-xl bg-[#1B7A43] px-3 py-2.5 text-xs font-bold text-white transition hover:bg-[#156336] min-h-[42px]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Add</span>
            </button>
          </form>

          {itemError && (
            <p role="alert" className="text-xs font-semibold text-[#DC2626]">
              {itemError}
            </p>
          )}

          {shoppingList.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#E6DAC4] bg-[#FFF8EE]/50 p-6 text-center space-y-1.5">
              <ListChecks className="mx-auto h-6 w-6 text-[#1B7A43]" aria-hidden="true" />
              <p className="text-sm font-bold text-[#1F2937]">Your shopping list is empty</p>
              <p className="text-xs text-[#5C6573]">
                Add items above, tap &ldquo;Add to Shopping List&rdquo; inside any recipe, or build a weekly plan.
              </p>
            </div>
          ) : (
            <>
              <ul className="divide-y divide-[#EFE6D5] rounded-2xl border border-[#EFE6D5] bg-[#FFFDF9]">
                {shoppingList.map((item) => {
                  const qtyText = formatShoppingQuantity(item.quantity, item.unit);
                  return (
                    <li key={item.id} className="flex items-center gap-3 px-4 py-3">
                      <button
                        type="button"
                        onClick={() => onToggleItem(item.id)}
                        aria-label={item.checked ? `Uncheck ${item.name}` : `Check ${item.name}`}
                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border transition ${
                          item.checked
                            ? 'border-[#1B7A43] bg-[#1B7A43] text-white'
                            : 'border-[#D1C7B7] bg-white hover:border-[#1B7A43]'
                        }`}
                      >
                        {item.checked && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                      </button>

                      <div className="min-w-0 flex-1">
                        <p
                          className={`text-sm font-semibold ${
                            item.checked ? 'line-through text-[#9CA3AF]' : 'text-[#1F2937]'
                          }`}
                        >
                          {item.name}
                        </p>
                        {(qtyText || item.sourceRecipe) && (
                          <p className="text-[11px] text-[#5C6573] truncate tabular-nums">
                            {qtyText}
                            {qtyText && item.sourceRecipe ? ' · ' : ''}
                            {item.sourceRecipe ? `from ${item.sourceRecipe}` : ''}
                          </p>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => onRemoveItem(item.id)}
                        aria-label={`Remove ${item.name}`}
                        className="rounded-lg p-1.5 text-[#9CA3AF] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  {whatsappUrl && (
                    <a
                      href={whatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#1B7A43] px-4 py-2.5 text-xs font-bold text-white transition hover:bg-[#156336] min-h-[40px]"
                    >
                      <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Share List on WhatsApp</span>
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopyList()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#EFE6D5] bg-white px-3.5 py-2.5 text-xs font-bold text-[#1F2937] hover:border-[#1B7A43] min-h-[40px]"
                  >
                    {copied ? <Check className="h-3.5 w-3.5 text-[#1B7A43]" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                    <span>{copied ? 'Copied' : 'Copy List'}</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  {checkedCount > 0 && (
                    <button
                      type="button"
                      onClick={onClearChecked}
                      className="rounded-xl px-3 py-2 text-xs font-semibold text-[#5C6573] hover:bg-[#FFF8EE]"
                    >
                      Clear Checked ({checkedCount})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onClearAllItems}
                    className="rounded-xl px-3 py-2 text-xs font-semibold text-[#B91C1C] hover:bg-[#FEF2F2]"
                  >
                    Clear All
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* WEEKLY MEAL PLANNER TAB */}
      {toolTab === 'planner' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-[#5C6573]">
              Tap any slot to schedule a recipe for the week.
            </p>
            {mealPlan.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  onGenerateWeeklyList();
                  setToolTab('shopping');
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#F58220] px-3.5 py-2 text-xs font-bold text-white transition hover:bg-[#DC6E10] min-h-[38px]"
              >
                <ShoppingCart className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Add All Meals to Shopping List</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {WEEK_DAYS.map((day) => (
              <div
                key={day}
                className="rounded-2xl border border-[#EFE6D5] bg-[#FFFDF9] p-3 space-y-2"
              >
                <p className="text-xs font-bold uppercase tracking-wider text-[#1B7A43]">{day}</p>
                <div className="space-y-1.5">
                  {MEAL_SLOTS.map((slot) => {
                    const key = makeMealSlotKey(day, slot);
                    const entry = planByKey.get(key);
                    const recipe = entry ? recipesById.get(entry.recipeId) : undefined;
                    return (
                      <div
                        key={key}
                        className="rounded-xl border border-[#EFE6D5] bg-white p-2.5 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-bold uppercase tracking-wide text-[#5C6573]">
                            {slot}
                          </span>
                          {entry && (
                            <button
                              type="button"
                              onClick={() => onRemoveMeal(key)}
                              aria-label={`Remove ${day} ${slot}`}
                              className="text-[#9CA3AF] hover:text-[#DC2626]"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                        {entry ? (
                          <div className="flex items-center justify-between gap-1.5">
                            <button
                              type="button"
                              onClick={() => recipe && onOpenRecipe(recipe)}
                              className="min-w-0 flex-1 text-start text-xs font-bold text-[#1F2937] hover:text-[#1B7A43] truncate"
                            >
                              {entry.recipeTitle}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenSlotPicker(day, slot)}
                              className="shrink-0 text-[10px] font-semibold text-[#1B7A43] hover:underline tabular-nums"
                            >
                              {entry.servings} srv
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleOpenSlotPicker(day, slot)}
                            className="inline-flex w-full items-center gap-1 text-[11px] font-semibold text-[#5C6573] hover:text-[#1B7A43]"
                          >
                            <Plus className="h-3 w-3" aria-hidden="true" />
                            <span>Assign dish</span>
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          {selectedSlot && (
            <div className="rounded-2xl border border-[#1B7A43]/40 bg-[#ECFDF5]/60 p-4 space-y-3">
              <p className="text-xs font-bold text-[#065F46]">
                Plan {selectedSlot.day} · {selectedSlot.slot}
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <select
                  value={pickRecipeId}
                  onChange={(e) => setPickRecipeId(e.target.value)}
                  aria-label="Choose recipe"
                  className="sm:col-span-7 rounded-xl border border-[#EFE6D5] bg-white px-3 py-2 text-xs font-semibold text-[#1F2937] min-h-[40px]"
                >
                  {recipeOptions.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title} ({r.cuisine})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={1}
                  max={24}
                  value={pickServings}
                  onChange={(e) => setPickServings(Math.max(1, Math.min(24, Number(e.target.value) || 2)))}
                  aria-label="Servings"
                  className="sm:col-span-2 rounded-xl border border-[#EFE6D5] bg-white px-3 py-2 text-xs font-semibold text-[#1F2937] tabular-nums min-h-[40px]"
                />
                <div className="sm:col-span-3 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleSaveSlot}
                    className="flex-1 rounded-xl bg-[#1B7A43] px-3 py-2 text-xs font-bold text-white hover:bg-[#156336] min-h-[40px]"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedSlot(null)}
                    className="rounded-xl border border-[#EFE6D5] bg-white px-3 py-2 text-xs font-semibold text-[#5C6573] min-h-[40px]"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
