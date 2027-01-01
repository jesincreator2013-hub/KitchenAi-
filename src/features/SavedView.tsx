import {Bookmark, BookOpen, CheckCircle2, Globe, Wifi, WifiOff} from 'lucide-react';
import {CookingToolsPanel} from '../components/CookingToolsPanel';
import {KitchenBot2D} from '../components/KitchenBot2D';
import {RecipeVisual} from '../components/RecipeVisual';
import {getLanguageEntry} from '../data/languages200';
import {listCachedLanguageCodes} from '../services/i18nCache';
import {getRecipeChunkManifestPreview} from '../services/recipeRepository';
import type {Recipe, UILabels, VerifiedRecipeRecord} from '../types/kitchen';
import type {MealPlanEntry, MealSlot, ShoppingListItem, WeekDay} from '../utils/mealPlanner';

interface SavedViewProps {
  labels: UILabels;
  languageCode: string;
  isOnline: boolean;
  savedRecipes: Recipe[];
  availableRecipes: Recipe[];
  verifiedRecords: VerifiedRecipeRecord[];
  shoppingList: ShoppingListItem[];
  mealPlan: MealPlanEntry[];
  reduceAnimations: boolean;
  onOpenRecipe: (recipe: Recipe) => void;
  onGoDiscover: () => void;
  onOpenCookbooks: () => void;
  onAddCustomItem: (name: string, qty: string, unit: string) => string | null;
  onToggleItem: (id: string) => void;
  onRemoveItem: (id: string) => void;
  onClearChecked: () => void;
  onClearAllItems: () => void;
  onAssignMeal: (day: WeekDay, slot: MealSlot, recipe: Recipe, servings: number) => void;
  onRemoveMeal: (slotKey: string) => void;
  onGenerateWeeklyList: () => void;
  onNotify: (msg: string) => void;
}

export function SavedView({
  labels,
  languageCode,
  isOnline,
  savedRecipes,
  availableRecipes,
  verifiedRecords,
  shoppingList,
  mealPlan,
  reduceAnimations,
  onOpenRecipe,
  onGoDiscover,
  onOpenCookbooks,
  onAddCustomItem,
  onToggleItem,
  onRemoveItem,
  onClearChecked,
  onClearAllItems,
  onAssignMeal,
  onRemoveMeal,
  onGenerateWeeklyList,
  onNotify,
}: SavedViewProps) {
  const cachedLangs = listCachedLanguageCodes();
  const chunks = getRecipeChunkManifestPreview();

  return (
    <div className="space-y-8">
      {/* Compact Status Summary + Cookbooks Shortcut */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-3xl bg-white p-5 border border-[#EFE6D5]">
        <div className="flex items-center gap-3">
          {isOnline ? (
            <Wifi className="h-5 w-5 text-[#1B7A43]" aria-hidden="true" />
          ) : (
            <WifiOff className="h-5 w-5 text-[#B45309]" aria-hidden="true" />
          )}
          <div>
            <p className="text-sm font-bold text-[#1F2937]">
              {isOnline ? 'Connected · Offline copy ready' : 'Offline Mode · Using cached library'}
            </p>
            <p className="text-xs text-[#5C6573] tabular-nums">
              {savedRecipes.length} saved · {verifiedRecords.length} verified · {cachedLangs.length} offline language packs
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenCookbooks}
          className="inline-flex items-center gap-2 rounded-xl bg-[#1B7A43] px-4 py-2.5 text-xs font-bold text-white min-h-[42px]"
        >
          <BookOpen className="h-4 w-4" aria-hidden="true" />
          <span>Open Cookbooks Library</span>
        </button>
      </section>

      {/* Shopping List & Weekly Meal Planner */}
      <CookingToolsPanel
        availableRecipes={availableRecipes}
        savedRecipes={savedRecipes}
        shoppingList={shoppingList}
        mealPlan={mealPlan}
        onAddCustomItem={onAddCustomItem}
        onToggleItem={onToggleItem}
        onRemoveItem={onRemoveItem}
        onClearChecked={onClearChecked}
        onClearAllItems={onClearAllItems}
        onAssignMeal={onAssignMeal}
        onRemoveMeal={onRemoveMeal}
        onGenerateWeeklyList={onGenerateWeeklyList}
        onOpenRecipe={onOpenRecipe}
        onNotify={onNotify}
      />

      {/* My Verified Recipes */}
      <section>
        <div className="mb-3 flex items-center gap-2">
          <CheckCircle2 className="h-5 w-5 text-[#1B7A43]" aria-hidden="true" />
          <h2 className="text-xl font-bold text-[#1F2937]">My Verified Recipes</h2>
        </div>

        {verifiedRecords.length === 0 ? (
          <div className="flex flex-col items-center rounded-3xl bg-white p-8 text-center border border-[#EFE6D5]">
            <KitchenBot2D state="idle" size={92} reduceAnimations={reduceAnimations} />
            <p className="mt-3 text-base font-bold text-[#1F2937]">No verified dishes yet</p>
            <p className="mt-1 max-w-sm text-sm text-[#5C6573]">
              Cook a recipe and tap &ldquo;{labels.confirmedTasty}&rdquo; to build your trusted personal cookbook.
            </p>
            <button
              type="button"
              onClick={onGoDiscover}
              className="mt-4 rounded-xl bg-[#1B7A43] px-5 py-2.5 text-sm font-semibold text-white min-h-[44px]"
            >
              Browse Recipes
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {verifiedRecords.map((rec) => (
              <div
                key={rec.recipeId}
                className="flex items-center justify-between gap-3 rounded-2xl bg-white p-4 border border-[#EFE6D5]"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-[#1F2937]">{rec.title}</p>
                  <p className="mt-0.5 text-xs text-[#5C6573] tabular-nums">
                    Confirmed {rec.count}× · {new Date(rec.confirmedAt).toLocaleDateString()}
                  </p>
                </div>
                {rec.recipe && (
                  <button
                    type="button"
                    onClick={() => onOpenRecipe(rec.recipe!)}
                    className="shrink-0 rounded-xl bg-[#FFF8EE] px-3 py-2 text-xs font-semibold text-[#1B7A43] min-h-[38px]"
                  >
                    Cook Again
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Bookmarked Recipes */}
      <section>
        <div className="mb-3 flex items-center gap-2">
          <Bookmark className="h-5 w-5 text-[#F58220]" aria-hidden="true" />
          <h2 className="text-xl font-bold text-[#1F2937]">Bookmarked</h2>
        </div>

        {savedRecipes.length === 0 ? (
          <div className="flex items-center gap-3 rounded-2xl bg-white p-5 text-sm text-[#5C6573] border border-[#EFE6D5]">
            <KitchenBot2D state="idle" size={52} reduceAnimations={reduceAnimations} className="shrink-0" />
            <p>
              Tap the bookmark icon on any recipe to keep it handy here for offline stove access.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {savedRecipes.map((recipe) => (
              <button
                key={recipe.id}
                type="button"
                onClick={() => onOpenRecipe(recipe)}
                className="group flex flex-col overflow-hidden rounded-2xl bg-white text-start border border-[#EFE6D5] transition hover:border-[#1B7A43]"
              >
                <RecipeVisual recipe={recipe} className="aspect-[16/10] w-full" />
                <div className="p-4">
                  <p className="text-xs text-[#5C6573]">
                    {recipe.cuisine} · {recipe.prepMinutes + recipe.cookMinutes} min
                  </p>
                  <p className="mt-1 text-base font-bold text-[#1F2937]">
                    {recipe.localizedTitles?.[languageCode] ?? recipe.title}
                  </p>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Cached Language Packs & Scalable Chunk Index */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="rounded-2xl bg-white p-5 border border-[#EFE6D5]">
          <div className="flex items-center gap-2 mb-3">
            <Globe className="h-4 w-4 text-[#1B7A43]" aria-hidden="true" />
            <h3 className="text-sm font-bold text-[#1F2937]">Cached Language Packs</h3>
          </div>
          <p className="text-xs text-[#5C6573] leading-relaxed">
            {cachedLangs
              .map((code) => {
                const l = getLanguageEntry(code);
                return `${l.nativeName} (${l.code.toUpperCase()})`;
              })
              .join(' · ')}
          </p>
        </div>

        <div className="rounded-2xl bg-white p-5 border border-[#EFE6D5]">
          <h3 className="text-sm font-bold text-[#1F2937] mb-3">Cloud Pack Index Ready</h3>
          <div className="space-y-1.5 text-xs text-[#5C6573]">
            {chunks.map((c) => (
              <div key={c.chunkId} className="flex items-center justify-between tabular-nums">
                <span>{c.cuisine} ({c.chunkId}.json)</span>
                <span className="font-semibold text-[#1F2937]">{c.count.toLocaleString()}</span>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
