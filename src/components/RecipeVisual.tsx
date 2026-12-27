import {useEffect, useState} from 'react';
import {UtensilsCrossed} from 'lucide-react';
import {getCuisineFallbackImage} from '../services/recipeRepository';
import type {Recipe} from '../types/kitchen';

interface RecipeVisualProps {
  recipe: Recipe;
  className?: string;
  hideLabel?: boolean;
}

export function RecipeVisual({recipe, className = '', hideLabel = false}: RecipeVisualProps) {
  const fallbackUrl = getCuisineFallbackImage(recipe.cuisine);
  const [activeSrc, setActiveSrc] = useState<string>(recipe.imageUrl || fallbackUrl);
  const [loaded, setLoaded] = useState(false);
  const [useSvgFallback, setUseSvgFallback] = useState(false);

  useEffect(() => {
    setActiveSrc(recipe.imageUrl || fallbackUrl);
    setLoaded(false);
    setUseSvgFallback(false);
  }, [recipe.imageUrl, fallbackUrl]);

  if (activeSrc && !useSvgFallback) {
    return (
      <div className={`relative overflow-hidden bg-[#EFE6D5] ${className}`}>
        {!loaded && (
          <div
            className="absolute inset-0 animate-pulse bg-[#EFE6D5]"
            aria-hidden="true"
          />
        )}
        <img
          src={activeSrc}
          alt={recipe.title}
          referrerPolicy="no-referrer"
          loading="lazy"
          onLoad={() => setLoaded(true)}
          onError={() => {
            if (activeSrc !== fallbackUrl && fallbackUrl) {
              setActiveSrc(fallbackUrl);
              setLoaded(false);
            } else {
              setUseSvgFallback(true);
            }
          }}
          className={`h-full w-full object-cover transition-all duration-300 group-hover:scale-[1.03] ${
            loaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      </div>
    );
  }

  // Cohesive culinary vector illustration fallback when even cuisine photo cannot load
  return (
    <div
      className={`relative flex flex-col justify-end overflow-hidden p-4 ${className}`}
      style={{
        background: `linear-gradient(145deg, ${recipe.accentColor}16 0%, ${recipe.accentColor}2C 100%)`,
      }}
    >
      <svg
        viewBox="0 0 240 160"
        className="pointer-events-none absolute inset-0 h-full w-full opacity-90"
        aria-hidden="true"
      >
        <circle cx="195" cy="40" r="54" fill={recipe.accentColor} opacity="0.14" />
        <circle cx="48" cy="130" r="40" fill="#FBBF24" opacity="0.16" />
        <ellipse cx="120" cy="96" rx="56" ry="20" fill="#FFFDF9" stroke={recipe.accentColor} strokeWidth="2" opacity="0.9" />
        <path
          d="M68 96 Q74 134 120 134 Q166 134 172 96"
          fill="#FFFDF9"
          stroke={recipe.accentColor}
          strokeWidth="2"
          opacity="0.92"
        />
        <ellipse cx="120" cy="96" rx="46" ry="13" fill={recipe.accentColor} opacity="0.72" />
        <path d="M108 66 Q104 54 110 44" stroke="#F58220" strokeWidth="2.5" strokeLinecap="round" fill="none" />
        <path d="M128 64 Q134 52 126 42" stroke="#FBBF24" strokeWidth="2.5" strokeLinecap="round" fill="none" />
        <circle cx="108" cy="95" r="4" fill="#FFF8EE" opacity="0.85" />
        <circle cx="132" cy="98" r="5" fill="#FBBF24" opacity="0.9" />
        <path d="M118 89 C125 83, 134 87, 130 93 C124 96, 117 93, 118 89 Z" fill="#1B7A43" />
      </svg>

      {!hideLabel && (
        <div className="relative z-10 flex items-center gap-1.5 text-[11px] font-semibold text-[#1F2937]/80">
          <UtensilsCrossed className="h-3.5 w-3.5" style={{color: recipe.accentColor}} aria-hidden="true" />
          <span>{recipe.cuisine}</span>
        </div>
      )}
    </div>
  );
}
