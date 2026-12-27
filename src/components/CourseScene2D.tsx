import {motion} from 'framer-motion';
import type {CourseSceneAction, CourseStepAction} from '../types/kitchen';

export interface SauceBalance {
  salt: number;
  sweet: number;
  sour: number;
  spicy: number;
}

interface CourseScene2DProps {
  action: CourseSceneAction;
  heatLevel?: 'low' | 'medium' | 'high';
  ingredientEmoji?: string;
  ingredientTag?: string;
  timerSeconds?: number;
  isStirring?: boolean;
  progressPct?: number;
  balance?: SauceBalance;
  onBalanceChange?: (next: SauceBalance) => void;
  languageLabel?: string;
  label?: string;
  reduceAnimations?: boolean;
}

function normalizeAction(a: CourseSceneAction): CourseStepAction {
  if (a === 'knife') return 'chop';
  if (a === 'stirfry') return 'fry';
  if (a === 'oven') return 'bake';
  if (a === 'sauce') return 'taste';
  return a;
}

const ACTION_TITLES: Record<CourseStepAction, string> = {
  wash: 'Wash & Prep',
  chop: 'Chop & Knife Grip',
  heat: 'Heat Control',
  boil: 'Rolling Boil',
  simmer: 'Gentle Simmer',
  fry: 'Sauté & Stir-Fry',
  mix: 'Mix & Fold',
  pour: 'Pour & Measure',
  bake: 'Bake & Rise',
  rest: 'Rest & Cover',
  taste: 'Taste & Balance',
  plate: 'Plate & Serve',
  safety: 'Safety Check',
};

/**
 * Reusable variable-driven 2D animated SVG scene for EVERY step of the 30-Day Cooking Course.
 * All motion uses pure GPU-composited transform/opacity and honors Reduce Animations.
 */
export function CourseScene2D({
  action,
  heatLevel = 'medium',
  ingredientEmoji = '🥕',
  ingredientTag,
  timerSeconds = 0,
  isStirring = true,
  progressPct = 62,
  balance = {salt: 50, sweet: 40, sour: 45, spicy: 35},
  onBalanceChange,
  languageLabel,
  label,
  reduceAnimations = false,
}: CourseScene2DProps) {
  const mode = normalizeAction(action);
  const flameScale = heatLevel === 'high' ? 1.32 : heatLevel === 'medium' ? 0.96 : 0.62;
  const bubbleDur = heatLevel === 'high' ? 0.7 : heatLevel === 'medium' ? 1.2 : 2.1;
  const riseScale = 0.52 + Math.min(100, Math.max(0, progressPct)) / 150;
  const calm = reduceAnimations;
  const heading = languageLabel || label || ACTION_TITLES[mode];
  const caption = label || ingredientTag || ACTION_TITLES[mode];

  return (
    <div className="rounded-2xl border border-[#EFE6D5] bg-[#FFFDF9] p-4">
      <div className="mb-2 flex items-center justify-between gap-2 text-[11px] font-bold text-[#5C6573]">
        <span className="truncate">{heading}</span>
        <span className="shrink-0 tabular-nums text-[#1B7A43]">
          {mode === 'bake'
            ? `Rise ${Math.round(progressPct)}%`
            : mode === 'taste'
              ? 'Interactive Taste Check'
              : `${ACTION_TITLES[mode]} · ${heatLevel.toUpperCase()}${timerSeconds > 0 ? ` · ${Math.round(timerSeconds / 60)}m` : ''}`}
        </span>
      </div>

      {mode === 'taste' ? (
        <div className="space-y-2.5 py-1">
          {(
            [
              {key: 'salt', label: 'Salt', color: '#0284C7'},
              {key: 'sweet', label: 'Sweet', color: '#D97706'},
              {key: 'sour', label: 'Sour / Lime', color: '#16A34A'},
              {key: 'spicy', label: 'Spicy', color: '#DC2626'},
            ] as const
          ).map((axis) => (
            <div key={axis.key} className="grid grid-cols-[84px_1fr_36px] items-center gap-2 text-xs">
              <span className="font-semibold text-[#1F2937]">{axis.label}</span>
              <input
                type="range"
                min={0}
                max={100}
                value={balance[axis.key]}
                aria-label={`${axis.label} balance`}
                onChange={(e) =>
                  onBalanceChange?.({...balance, [axis.key]: Number(e.target.value)})
                }
                className="w-full accent-[#1B7A43]"
              />
              <span className="text-end font-bold tabular-nums text-[#5C6573]">
                {balance[axis.key]}
              </span>
            </div>
          ))}
          <p className="pt-1 text-[11px] font-medium text-[#1B7A43]">
            {balance.salt > 72
              ? 'Tip: Too salty — balance with lime or unsalted liquid.'
              : balance.spicy > 75
                ? 'Tip: Fiery! Cool with thick curd, coconut milk, or sugar pinch.'
                : balance.sour < 25
                  ? 'Tip: Feels flat? Add 3 drops of lime before extra salt.'
                  : 'Well-balanced chef profile — taste and serve!'}
          </p>
        </div>
      ) : (
        <svg viewBox="0 0 320 150" className="mx-auto block h-36 w-full max-w-sm" role="img" aria-label={heading}>
          <rect x="0" y="0" width="320" height="150" rx="16" fill="#FFF8EE" />

          {mode === 'wash' && (
            <>
              <rect x="148" y="18" width="24" height="14" rx="5" fill="#6B7280" />
              {[150, 160, 170].map((dx, i) => (
                <motion.circle
                  key={dx}
                  cx={dx}
                  cy={42}
                  r="4"
                  fill="#38BDF8"
                  animate={calm ? undefined : {y: [0, 38], opacity: [0.95, 0.2]}}
                  transition={{duration: 0.9, repeat: Infinity, delay: i * 0.22}}
                />
              ))}
              <path d="M96 86 Q160 128 224 86 Z" fill="#93C5FD" opacity="0.5" stroke="#2563EB" strokeWidth="2" />
              <text x="160" y="92" fontSize="24" textAnchor="middle">{ingredientEmoji}</text>
              <text x="160" y="138" fontSize="11" fill="#5C6573" textAnchor="middle" fontWeight="600">
                {caption}
              </text>
            </>
          )}

          {mode === 'chop' && (
            <>
              <rect x="52" y="114" width="216" height="10" rx="5" fill="#1B7A43" opacity="0.28" />
              <rect x="64" y="96" width="192" height="20" rx="6" fill="#D9A066" />
              <text x="150" y="92" fontSize="28" textAnchor="middle">{ingredientEmoji}</text>
              <circle cx="122" cy="76" r="10" fill="#FDE68A" stroke="#B45309" strokeWidth="2" />
              <motion.g
                style={{transformOrigin: '165px 88px'}}
                animate={calm ? undefined : {rotate: [-8, 12, -8], y: [0, 8, 0]}}
                transition={{duration: isStirring ? 0.65 : 1.35, repeat: Infinity, ease: 'easeInOut'}}
              >
                <path d="M136 74 L218 68 L226 84 L138 86 Z" fill="#E5E7EB" stroke="#4B5563" strokeWidth="2" />
                <rect x="218" y="66" width="44" height="12" rx="5" fill="#374151" />
              </motion.g>
              <text x="160" y="140" fontSize="11" fill="#5C6573" textAnchor="middle" fontWeight="600">
                {caption}
              </text>
            </>
          )}

          {mode === 'heat' && (
            <>
              <rect x="78" y="102" width="164" height="8" rx="4" fill="#374151" />
              {[124, 148, 172, 196].map((cx, i) => (
                <motion.path
                  key={cx}
                  d={`M${cx - 8} 102 Q${cx} ${72 - (i % 2) * 6} ${cx + 8} 102 Z`}
                  fill={heatLevel === 'high' ? '#EF4444' : '#F58220'}
                  style={{transformOrigin: `${cx}px 102px`}}
                  animate={
                    calm
                      ? {scaleY: flameScale}
                      : {scaleY: [flameScale * 0.85, flameScale * 1.12, flameScale * 0.9]}
                  }
                  transition={{duration: bubbleDur * 0.65, repeat: Infinity, ease: 'easeInOut', delay: i * 0.08}}
                />
              ))}
              <path d="M98 54 H222 L212 96 H108 Z" fill="#1B7A43" />
              <rect x="216" y="62" width="52" height="9" rx="4.5" fill="#1F2937" />
              <text x="160" y="138" fontSize="11" fill="#5C6573" textAnchor="middle" fontWeight="600">
                {heatLevel === 'high' ? 'High Flame — Fast Boil' : heatLevel === 'medium' ? 'Medium Flame — Sauté' : 'Low Flame — Gentle Simmer'}
              </text>
            </>
          )}

          {(mode === 'boil' || mode === 'simmer') && (
            <>
              {[130, 160, 190].map((cx, i) => (
                <motion.path
                  key={cx}
                  d={`M${cx} 54 Q${cx - 8} 36 ${cx + 4} 20`}
                  stroke={mode === 'boil' ? '#F58220' : '#9CA3AF'}
                  strokeWidth="3"
                  strokeLinecap="round"
                  fill="none"
                  animate={calm ? undefined : {y: [4, -10], opacity: [0.2, 0.9, 0]}}
                  transition={{duration: (mode === 'simmer' ? 2.2 : bubbleDur) + 0.3, repeat: Infinity, delay: i * 0.25}}
                />
              ))}
              <rect x="96" y="60" width="128" height="58" rx="14" fill="#1B7A43" />
              <rect x="78" y="68" width="18" height="8" rx="4" fill="#156336" />
              <rect x="224" y="68" width="18" height="8" rx="4" fill="#156336" />
              {(mode === 'simmer' ? [140, 180] : [122, 146, 174, 198]).map((bx, i) => (
                <motion.circle
                  key={bx}
                  cx={bx}
                  cy={66}
                  r={mode === 'simmer' ? 3 : 4 + (i % 2)}
                  fill="#FFF8EE"
                  animate={calm ? undefined : {y: [2, mode === 'simmer' ? -6 : -12, 2], opacity: [0.9, 0.35, 0.9]}}
                  transition={{duration: mode === 'simmer' ? 2.1 : bubbleDur, repeat: Infinity, delay: i * 0.14}}
                />
              ))}
              <motion.rect
                x="116"
                y="122"
                width="88"
                height="8"
                rx="4"
                fill={mode === 'simmer' ? '#F59E0B' : '#EF4444'}
                style={{transformOrigin: '160px 126px'}}
                animate={{scaleX: mode === 'simmer' ? 0.55 : flameScale * 0.85}}
              />
              <text x="160" y="143" fontSize="10" fill="#5C6573" textAnchor="middle" fontWeight="600">
                {caption}
              </text>
            </>
          )}

          {mode === 'fry' && (
            <>
              <motion.g
                style={{transformOrigin: '160px 92px'}}
                animate={calm || !isStirring ? undefined : {rotate: [0, -7, 0]}}
                transition={{duration: 0.75, repeat: Infinity, ease: 'easeInOut'}}
              >
                <path d="M88 86 Q160 124 226 86 Z" fill="#1F2937" />
                <rect x="222" y="84" width="52" height="9" rx="4.5" fill="#374151" />
              </motion.g>
              {[128, 160, 190].map((tx, i) => (
                <motion.text
                  key={tx}
                  x={tx}
                  y={84}
                  fontSize="20"
                  textAnchor="middle"
                  animate={
                    calm || !isStirring
                      ? undefined
                      : {y: [0, -34 - i * 4, 0], rotate: [0, 26 * (i % 2 === 0 ? 1 : -1), 0]}
                  }
                  transition={{duration: 0.95, repeat: Infinity, ease: 'easeOut', delay: i * 0.12}}
                >
                  {ingredientEmoji}
                </motion.text>
              ))}
              <text x="160" y="138" fontSize="11" fill="#5C6573" textAnchor="middle" fontWeight="600">
                {isStirring ? caption : 'Paused — tap Stirring to toss pan'}
              </text>
            </>
          )}

          {mode === 'mix' && (
            <>
              <path d="M98 76 Q160 126 222 76 Z" fill="#FEF3C7" stroke="#D97706" strokeWidth="3" />
              <motion.g
                style={{transformOrigin: '160px 76px'}}
                animate={calm ? undefined : {rotate: [-16, 16, -16]}}
                transition={{duration: 1.0, repeat: Infinity, ease: 'easeInOut'}}
              >
                <rect x="157" y="24" width="6" height="58" rx="3" fill="#92400E" />
                <ellipse cx="160" cy="82" rx="14" ry="7" fill="#D97706" />
              </motion.g>
              <text x="160" y="138" fontSize="11" fill="#5C6573" textAnchor="middle" fontWeight="600">
                {caption}
              </text>
            </>
          )}

          {mode === 'pour' && (
            <>
              <motion.g
                style={{transformOrigin: '130px 44px'}}
                animate={calm ? {rotate: 28} : {rotate: [18, 36, 18]}}
                transition={{duration: 1.6, repeat: Infinity, ease: 'easeInOut'}}
              >
                <rect x="92" y="26" width="44" height="32" rx="6" fill="#E5E7EB" stroke="#4B5563" strokeWidth="2" />
              </motion.g>
              <motion.rect
                x="148"
                y="46"
                width="6"
                height="48"
                rx="3"
                fill="#38BDF8"
                animate={calm ? undefined : {opacity: [0.4, 1, 0.4]}}
                transition={{duration: 0.9, repeat: Infinity}}
              />
              <rect x="116" y="88" width="88" height="30" rx="8" fill="#1B7A43" />
              <text x="160" y="138" fontSize="11" fill="#5C6573" textAnchor="middle" fontWeight="600">
                {caption}
              </text>
            </>
          )}

          {mode === 'bake' && (
            <>
              <rect x="86" y="24" width="148" height="102" rx="14" fill="#374151" />
              <rect x="100" y="38" width="120" height="72" rx="8" fill="#FEF3C7" opacity="0.28" />
              <line x1="100" y1="96" x2="220" y2="96" stroke="#D1D5DB" strokeWidth="3" />
              <rect x="122" y="78" width="76" height="18" rx="3" fill="#9CA3AF" />
              <motion.ellipse
                cx="160"
                cy="78"
                rx="35"
                ry={18}
                fill="#F59E0B"
                style={{transformOrigin: '160px 84px'}}
                animate={{scaleY: riseScale}}
                transition={{type: 'spring', stiffness: 120, damping: 16}}
              />
              <text x="160" y="141" fontSize="11" fill="#5C6573" textAnchor="middle" fontWeight="600">
                Cake rise: {Math.round(progressPct)}% — keep oven door closed
              </text>
            </>
          )}

          {mode === 'rest' && (
            <>
              <rect x="96" y="68" width="128" height="44" rx="12" fill="#1B7A43" />
              <rect x="90" y="58" width="140" height="12" rx="6" fill="#156336" />
              <motion.text
                x="160"
                y="42"
                fontSize="16"
                textAnchor="middle"
                animate={calm ? undefined : {opacity: [0.4, 1, 0.4]}}
                transition={{duration: 1.8, repeat: Infinity}}
              >
                ⏱️ Rest Covered
              </motion.text>
              <text x="160" y="138" fontSize="11" fill="#5C6573" textAnchor="middle" fontWeight="600">
                {caption}
              </text>
            </>
          )}

          {mode === 'plate' && (
            <>
              <ellipse cx="160" cy="96" rx="82" ry="20" fill="#FFFFFF" stroke="#D1C7B7" strokeWidth="3" />
              <ellipse cx="160" cy="94" rx="58" ry="12" fill="#FEF3C7" />
              <motion.text
                x="160"
                y="84"
                fontSize="28"
                textAnchor="middle"
                animate={calm ? undefined : {y: [0, -4, 0]}}
                transition={{duration: 1.6, repeat: Infinity, ease: 'easeInOut'}}
              >
                {ingredientEmoji}
              </motion.text>
              <text x="160" y="138" fontSize="11" fill="#5C6573" textAnchor="middle" fontWeight="600">
                {caption}
              </text>
            </>
          )}

          {mode === 'safety' && (
            <>
              <motion.path
                d="M160 22 L212 44 V82 C212 108 186 122 160 130 C134 122 108 108 108 82 V44 Z"
                fill="#FEF3C7"
                stroke="#B45309"
                strokeWidth="3"
                animate={calm ? undefined : {scale: [1, 1.03, 1]}}
                style={{transformOrigin: '160px 76px'}}
                transition={{duration: 2.0, repeat: Infinity, ease: 'easeInOut'}}
              />
              <text x="160" y="84" fontSize="20" textAnchor="middle" fontWeight="700" fill="#92400E">
                74°C
              </text>
              <text x="160" y="102" fontSize="10" textAnchor="middle" fontWeight="600" fill="#78350F">
                Safe Temp
              </text>
              <text x="160" y="144" fontSize="10" fill="#5C6573" textAnchor="middle" fontWeight="600">
                {caption}
              </text>
            </>
          )}
        </svg>
      )}
    </div>
  );
}
