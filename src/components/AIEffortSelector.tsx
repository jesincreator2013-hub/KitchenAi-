import {motion} from 'framer-motion';
import {Brain, Scale, Zap} from 'lucide-react';
import {triggerHaptic} from '../platform/capacitorBridge';
import type {AIEffort} from '../types/kitchen';

export interface AIEffortSelectorProps {
  value: AIEffort;
  onChange: (value: AIEffort) => void;
  layoutId?: string;
  reduceAnimations?: boolean;
  className?: string;
  showDetails?: boolean;
}

export const AI_EFFORT_OPTIONS: Array<{
  id: AIEffort;
  label: string;
  tag: string;
  summary: string;
  icon: typeof Zap;
  color: string;
}> = [
  {
    id: 'fast',
    label: 'Fast',
    tag: '⚡ Minimal Thinking',
    summary: 'Instant everyday recipes & quick swaps',
    icon: Zap,
    color: '#1B7A43',
  },
  {
    id: 'balanced',
    label: 'Balanced',
    tag: '⚖️ Low Thinking',
    summary: 'Smarter swaps, equipment & timing',
    icon: Scale,
    color: '#F58220',
  },
  {
    id: 'deep',
    label: 'Deep Chef',
    tag: '🧠 Deep Reasoning',
    summary: 'Complex fusion, baking science & rescues',
    icon: Brain,
    color: '#8B5CF6',
  },
];

export function AIEffortSelector({
  value,
  onChange,
  layoutId = 'ai-effort-pill-active',
  reduceAnimations = false,
  className = '',
  showDetails = true,
}: AIEffortSelectorProps) {
  const activeOption = AI_EFFORT_OPTIONS.find((o) => o.id === value) ?? AI_EFFORT_OPTIONS[0];

  return (
    <div className={`space-y-2.5 ${className}`}>
      {/* 3-Option Animated Shared-Layout Pill Selector */}
      <div
        role="radiogroup"
        aria-label="AI Effort and Thinking Level"
        className="relative grid grid-cols-3 gap-1.5 rounded-2xl border border-[#EFE6D5] bg-[#FFF8EE]/80 p-1.5 shadow-sm"
      >
        {AI_EFFORT_OPTIONS.map((opt) => {
          const isSelected = value === opt.id;
          const IconComponent = opt.icon;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              onClick={() => {
                triggerHaptic('light');
                onChange(opt.id);
              }}
              className={`relative z-10 flex min-h-[46px] flex-col items-center justify-center rounded-xl px-2 py-1.5 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1B7A43] ${
                isSelected ? 'text-[#1F2937]' : 'text-[#5C6573] hover:text-[#1F2937]'
              }`}
            >
              {isSelected && (
                <motion.div
                  layoutId={layoutId}
                  className="absolute inset-0 rounded-xl bg-white shadow-sm ring-1 ring-[#1B7A43]/20"
                  transition={
                    reduceAnimations
                      ? {duration: 0}
                      : {type: 'spring', stiffness: 450, damping: 32}
                  }
                  style={{zIndex: -1}}
                />
              )}
              <span className="flex items-center gap-1.5 text-xs font-bold leading-tight">
                <IconComponent
                  className="h-3.5 w-3.5 shrink-0"
                  style={{color: isSelected ? opt.color : '#78716C'}}
                  aria-hidden="true"
                />
                <span>{opt.label}</span>
              </span>
              <span
                className={`mt-0.5 text-[10px] font-semibold tabular-nums ${
                  isSelected ? 'text-[#1B7A43]' : 'text-[#78716C]'
                }`}
              >
                {opt.id === 'fast' ? '⚡ Instant' : opt.id === 'balanced' ? '⚖️ Balanced' : '🧠 Deep'}
              </span>
            </button>
          );
        })}
      </div>

      {/* Tradeoff Explanation Subtitle */}
      <div className="space-y-1">
        <p className="text-start text-[11px] leading-relaxed text-[#5C6573]">
          <em>Faster replies use less data/time; Deep Chef thinks longer for creative or tricky dishes.</em>
        </p>

        {showDetails && (
          <p className="text-start text-[10px] font-medium text-[#78716C]">
            Active mode: <strong className="text-[#1F2937]">{activeOption.label}</strong> ({activeOption.tag}) — {activeOption.summary}.
          </p>
        )}
      </div>
    </div>
  );
}
