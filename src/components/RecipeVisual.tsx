import {useEffect, useState} from 'react';
import {motion} from 'framer-motion';
import {Sparkles, UtensilsCrossed} from 'lucide-react';
import {resolveRecipeImageUrl} from '../services/recipeDb';
import {getCuisineFallbackImage} from '../services/recipeRepository';
import type {Recipe} from '../types/kitchen';

interface RecipeVisualProps {
  recipe: Recipe;
  className?: string;
  hideLabel?: boolean;
  priority?: boolean;
}

export function RecipeVisual({
  recipe,
  className = '',
  hideLabel = false,
  priority = false,
}: RecipeVisualProps) {
  const safeTitle = recipe?.title || 'KitchenAI Dish';
  const safeCuisine = recipe?.cuisine || 'Global';
  const isSweet = recipe?.category === 'Sweets' || safeCuisine === 'Sweets';
  const cuisineFallback = isSweet ? '' : getCuisineFallbackImage(safeCuisine);
  const [activeSrc, setActiveSrc] = useState<string>(recipe?.imageUrl || cuisineFallback);
  const [loaded, setLoaded] = useState(false);
  const [useStyledFallback, setUseStyledFallback] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setUseStyledFallback(false);

    if (recipe?.imageUrl) {
      setActiveSrc(recipe.imageUrl);
      return;
    }

    if (cuisineFallback) {
      setActiveSrc(cuisineFallback);
      return;
    }

    // Sweet or missing-image recipe: auto-fetch real food photo on demand (TheMealDB + Wikimedia Commons)
    setActiveSrc('');
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setUseStyledFallback(true);
      return;
    }

    void resolveRecipeImageUrl(safeTitle)
      .then((fetchedUrl) => {
        if (cancelled) return;
        if (fetchedUrl) {
          setActiveSrc(fetchedUrl);
        } else {
          setUseStyledFallback(true);
        }
      })
      .catch(() => {
        if (!cancelled) setUseStyledFallback(true);
      });

    return () => {
      cancelled = true;
    };
  }, [recipe?.imageUrl, safeTitle, cuisineFallback]);

  if (activeSrc && !useStyledFallback) {
    return (
      <div className={`relative overflow-hidden bg-[#EFE6D5] ${className}`}>
        {!loaded && (
          <div
            className="absolute inset-0 animate-pulse bg-gradient-to-br from-[#ECFDF5] via-[#FFF8EE] to-[#FEF3C7]"
            aria-hidden="true"
          />
        )}
        <motion.img
          src={activeSrc}
          alt={recipe.title}
          width={640}
          height={480}
          referrerPolicy="no-referrer"
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : undefined}
          decoding="async"
          initial={{opacity: 0}}
          animate={{opacity: loaded ? 1 : 0}}
          transition={{duration: 0.35, ease: 'easeOut'}}
          onLoad={() => setLoaded(true)}
          onError={() => {
            if (cuisineFallback && activeSrc !== cuisineFallback) {
              setActiveSrc(cuisineFallback);
              setLoaded(false);
            } else {
              setUseStyledFallback(true);
            }
          }}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
        />
      </div>
    );
  }

  // Warm herb-green & saffron styled dish card (zero broken image icons)
  const badgeText = isSweet
    ? `${recipe.cuisine} Sweet`
    : recipe.category || recipe.cuisine;

  return (
    <div
      className={`relative flex flex-col justify-between overflow-hidden p-4 ${className}`}
      style={{
        background: isSweet
          ? 'linear-gradient(135deg, #064E3B 0%, #1B7A43 48%, #B45309 100%)'
          : 'linear-gradient(135deg, #1B7A43 0%, #156336 55%, #C05621 100%)',
      }}
    >
      <div
        className="pointer-events-none absolute -end-8 -top-8 h-32 w-32 rounded-full bg-[#FBBF24]/25 blur-xl"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute -bottom-10 -start-6 h-28 w-28 rounded-full bg-[#FEF3C7]/20 blur-lg"
        aria-hidden="true"
      />

      <div className="relative z-10 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 rounded-full bg-white/18 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-[#FEF3C7] backdrop-blur-xs">
          {isSweet ? (
            <Sparkles className="h-3 w-3 text-[#FBBF24]" aria-hidden="true" />
          ) : (
            <UtensilsCrossed className="h-3 w-3 text-[#FBBF24]" aria-hidden="true" />
          )}
          <span>{badgeText}</span>
        </span>
      </div>

      {!hideLabel && (
        <div className="relative z-10 mt-auto pt-4">
          <p className="font-display text-base font-bold leading-snug text-white drop-shadow-xs line-clamp-2">
            {recipe.title}
          </p>
        </div>
      )}
    </div>
  );
}
