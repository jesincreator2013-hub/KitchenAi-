import {motion} from 'framer-motion';

interface AnimProps {
  reduceAnimations?: boolean;
  size?: number;
  className?: string;
}

/**
 * 1. Simmering Pot — bubbling broth + rising saffron steam curls (GPU transform/opacity only).
 */
export function SimmeringPotScene({reduceAnimations = false, size = 64, className = ''}: AnimProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 80 80"
      className={className}
      aria-hidden="true"
    >
      {/* Rising saffron steam curls */}
      {[28, 40, 52].map((x, idx) => (
        <motion.path
          key={x}
          d={`M${x} 30 Q${x - 4} 22 ${x} 14 Q${x + 4} 8 ${x} 4`}
          fill="none"
          stroke={idx === 1 ? '#F58220' : '#FBBF24'}
          strokeWidth="2.4"
          strokeLinecap="round"
          initial={{opacity: 0.7, y: 2}}
          animate={
            reduceAnimations
              ? {opacity: 0.55, y: 0}
              : {opacity: [0.25, 0.9, 0.25], y: [3, -6, 3]}
          }
          transition={{duration: 2.2 + idx * 0.35, repeat: Infinity, ease: 'easeInOut', delay: idx * 0.25}}
        />
      ))}

      {/* Pot handles */}
      <rect x="10" y="42" width="10" height="5" rx="2.5" fill="#156336" />
      <rect x="60" y="42" width="10" height="5" rx="2.5" fill="#156336" />

      {/* Pot body */}
      <path d="M18 36 H62 V58 C62 64 56 68 48 68 H32 C24 68 18 64 18 58 Z" fill="#1B7A43" />
      <ellipse cx="40" cy="36" rx="22" ry="6" fill="#F58220" />
      <ellipse cx="40" cy="36" rx="18" ry="4" fill="#FBBF24" opacity="0.85" />

      {/* Bubbling broth pops */}
      {[32, 42, 49].map((cx, idx) => (
        <motion.circle
          key={cx}
          cx={cx}
          cy={35}
          r={idx === 1 ? 3 : 2.2}
          fill="#FFF8EE"
          animate={
            reduceAnimations
              ? {opacity: 0.7}
              : {scale: [0.6, 1.35, 0.6], opacity: [0.4, 0.95, 0.4]}
          }
          transition={{duration: 1.1 + idx * 0.25, repeat: Infinity, ease: 'easeInOut', delay: idx * 0.3}}
          style={{transformOrigin: `${cx}px 35px`}}
        />
      ))}
    </svg>
  );
}

/**
 * 2. Sizzling Pan Flip — tossing veggie/egg arc on Discover hero & Live Chef screen.
 */
export function SizzlingPanScene({reduceAnimations = false, size = 76, className = ''}: AnimProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 88 80" className={className} aria-hidden="true">
      {/* Tossing veggie/egg */}
      <motion.g
        animate={
          reduceAnimations
            ? {y: 0, rotate: 0}
            : {y: [0, -18, 0], rotate: [0, 14, -8, 0]}
        }
        transition={{duration: 2.4, repeat: Infinity, ease: 'easeInOut'}}
        style={{transformOrigin: '42px 36px'}}
      >
        <ellipse cx="36" cy="36" rx="9" ry="5.5" fill="#FFFDF9" stroke="#EFE6D5" strokeWidth="1.5" />
        <circle cx="36" cy="35" r="3.4" fill="#FBBF24" />
        <rect x="46" y="30" width="7" height="4" rx="2" fill="#1B7A43" transform="rotate(-18 46 30)" />
        <circle cx="28" cy="28" r="2.8" fill="#EA580C" />
      </motion.g>

      {/* Pan & Handle */}
      <motion.g
        animate={reduceAnimations ? {rotate: 0} : {rotate: [0, -5, 2, 0]}}
        transition={{duration: 2.4, repeat: Infinity, ease: 'easeInOut'}}
        style={{transformOrigin: '76px 56px'}}
      >
        <rect x="54" y="51" width="24" height="5.5" rx="2.75" fill="#1F2937" transform="rotate(-10 54 51)" />
        <path d="M16 48 H58 L54 62 H20 Z" fill="#374151" />
        <ellipse cx="37" cy="48" rx="21" ry="4" fill="#4B5563" />
      </motion.g>

      {/* Gentle flame pips */}
      {[28, 37, 46].map((x, idx) => (
        <motion.ellipse
          key={x}
          cx={x}
          cy={68}
          rx="3"
          ry="4.5"
          fill={idx === 1 ? '#F58220' : '#FBBF24'}
          animate={reduceAnimations ? {opacity: 0.7} : {scaleY: [0.8, 1.25, 0.8], opacity: [0.65, 1, 0.65]}}
          transition={{duration: 0.9 + idx * 0.15, repeat: Infinity, ease: 'easeInOut'}}
          style={{transformOrigin: `${x}px 71px`}}
        />
      ))}
    </svg>
  );
}

/**
 * 3. Rising Cake Oven — cake batter puffing gently inside a warm glowing oven.
 */
export function RisingCakeOvenScene({reduceAnimations = false, size = 72, className = ''}: AnimProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 80 80" className={className} aria-hidden="true">
      {/* Oven outer frame */}
      <rect x="10" y="14" width="60" height="56" rx="10" fill="#1F2937" />
      {/* Warm oven window */}
      <rect x="18" y="28" width="44" height="32" rx="6" fill="#451A03" />
      <motion.rect
        x="18"
        y="28"
        width="44"
        height="32"
        rx="6"
        fill="#F59E0B"
        animate={reduceAnimations ? {opacity: 0.25} : {opacity: [0.18, 0.36, 0.18]}}
        transition={{duration: 2.8, repeat: Infinity, ease: 'easeInOut'}}
      />
      {/* Top oven dials */}
      {[26, 40, 54].map((cx) => (
        <circle key={cx} cx={cx} cy={21} r="2.5" fill="#FBBF24" />
      ))}
      {/* Rising cake dome */}
      <motion.g
        animate={reduceAnimations ? {scaleY: 1} : {scaleY: [0.82, 1.15, 0.96, 1.15]}}
        transition={{duration: 3.4, repeat: Infinity, ease: 'easeInOut'}}
        style={{transformOrigin: '40px 52px'}}
      >
        <path d="M26 52 Q40 34 54 52 Z" fill="#FDE68A" />
        <rect x="26" y="48" width="28" height="6" rx="2" fill="#D97706" />
      </motion.g>
      {/* Cake tin */}
      <rect x="23" y="52" width="34" height="5" rx="1.5" fill="#9CA3AF" />
    </svg>
  );
}

/**
 * 4. Happy Mascot Celebration — lid pop + twinkle stars + confetti bursts.
 */
export function CelebrationMascotScene({reduceAnimations = false, size = 84, className = ''}: AnimProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 96 88" className={className} aria-hidden="true">
      {/* Twinkle stars */}
      {[
        {x: 18, y: 20, c: '#F58220'},
        {x: 78, y: 18, c: '#FBBF24'},
        {x: 14, y: 50, c: '#1B7A43'},
        {x: 82, y: 48, c: '#F58220'},
      ].map((s, idx) => (
        <motion.circle
          key={idx}
          cx={s.x}
          cy={s.y}
          r="3.2"
          fill={s.c}
          animate={reduceAnimations ? {opacity: 0.9} : {scale: [0.5, 1.4, 0.5], opacity: [0.4, 1, 0.4]}}
          transition={{duration: 1.4, repeat: Infinity, ease: 'easeInOut', delay: idx * 0.2}}
          style={{transformOrigin: `${s.x}px ${s.y}px`}}
        />
      ))}

      {/* Popping lid */}
      <motion.g
        animate={reduceAnimations ? {y: -4, rotate: -6} : {y: [0, -10, -2, -8, 0], rotate: [0, -10, 4, -8, 0]}}
        transition={{duration: 1.8, repeat: Infinity, ease: 'easeInOut'}}
        style={{transformOrigin: '48px 34px'}}
      >
        <ellipse cx="48" cy="34" rx="22" ry="6" fill="#156336" />
        <rect x="42" y="25" width="12" height="5" rx="2.5" fill="#FBBF24" />
      </motion.g>

      {/* Smiling pot body */}
      <path d="M24 38 H72 V64 C72 71 65 76 56 76 H40 C31 76 24 71 24 64 Z" fill="#1B7A43" />
      <ellipse cx="48" cy="38" rx="24" ry="5" fill="#FBBF24" />
      {/* Happy eyes */}
      <circle cx="39" cy="54" r="3" fill="#FFF8EE" />
      <circle cx="57" cy="54" r="3" fill="#FFF8EE" />
      {/* Big cheerful smile */}
      <path d="M40 62 Q48 69 56 62" fill="none" stroke="#FFF8EE" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
