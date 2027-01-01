import {ArrowLeft, Compass, UtensilsCrossed} from 'lucide-react';

interface NotFoundPageProps {
  missingPath: string;
  onGoHome: () => void;
  onBrowseRecipes: () => void;
}

export function NotFoundPage({missingPath, onGoHome, onBrowseRecipes}: NotFoundPageProps) {
  return (
    <div className="min-h-screen bg-[#FFF8EE] px-4 py-16 flex items-center justify-center">
      <div className="w-full max-w-md rounded-3xl border border-[#EFE6D5] bg-white p-8 text-center shadow-xs space-y-5">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-[#1B7A43]/10 text-[#1B7A43]">
          <UtensilsCrossed className="h-8 w-8" aria-hidden="true" />
        </div>

        <div className="space-y-2">
          <p className="text-xs font-bold uppercase tracking-widest text-[#F58220]">
            404 · Page Not Found
          </p>
          <h1 className="font-display text-2xl font-bold text-[#1F2937]">
            This dish isn&apos;t on the menu
          </h1>
          <p className="text-sm leading-relaxed text-[#5C6573]">
            We couldn&apos;t find{' '}
            <code className="rounded bg-[#FFF8EE] px-1.5 py-0.5 font-mono text-xs text-[#1F2937] break-all">
              {missingPath || '/unknown'}
            </code>
            . Head back to explore recipes, meal plans, and the store.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5 pt-2">
          <button
            type="button"
            onClick={onGoHome}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-[#1B7A43] px-5 py-2.5 text-sm font-bold text-white transition hover:bg-[#156336] min-h-[44px]"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to Home</span>
          </button>
          <button
            type="button"
            onClick={onBrowseRecipes}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-[#EFE6D5] bg-white px-5 py-2.5 text-sm font-bold text-[#1F2937] transition hover:border-[#1B7A43] min-h-[44px]"
          >
            <Compass className="h-4 w-4 text-[#1B7A43]" aria-hidden="true" />
            <span>Browse Recipes</span>
          </button>
        </div>
      </div>
    </div>
  );
}
