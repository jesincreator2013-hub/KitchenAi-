import {motion} from 'framer-motion';

export type MascotState = 'idle' | 'cooking-loading' | 'happy-verified' | 'empty-state';

interface MascotPotProps {
  state?: MascotState;
  size?: number;
  reduceAnimations?: boolean;
  className?: string;
}

export function MascotPot({
  state = 'idle',
  size = 96,
  reduceAnimations = false,
  className = '',
}: MascotPotProps) {
  const animate = !reduceAnimations;

  const lidVariants = {
    idle: {y: 0, rotate: -6},
    'cooking-loading': {
      y: [-2, -10, -2],
      rotate: [-6, -15, -4, -6],
      transition: {duration: 0.9, repeat: Infinity, ease: 'easeInOut' as const},
    },
    'happy-verified': {
      y: [-1, -12, 0],
      rotate: [-8, -18, -6],
      transition: {duration: 0.7, ease: 'easeOut' as const},
    },
    'empty-state': {y: 2, rotate: -2},
  };

  const bodyVariants = {
    idle: {scale: 1, y: 0},
    'cooking-loading': {
      y: [0, -3, 0],
      scale: [1, 1.03, 1],
      transition: {duration: 0.9, repeat: Infinity, ease: 'easeInOut' as const},
    },
    'happy-verified': {
      scale: [1, 1.08, 0.98, 1],
      transition: {duration: 0.65, ease: 'easeOut' as const},
    },
    'empty-state': {scale: 0.98, y: 0},
  };

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      fill="none"
      role="img"
      aria-label="KitchenAI smiling cooking pot mascot"
      className={className}
    >
      {/* Rising saffron & honey steam curls */}
      <motion.path
        d="M52 44 C46 34, 58 27, 51 16"
        stroke="#F58220"
        strokeWidth="3.5"
        strokeLinecap="round"
        initial={{opacity: 0.5, y: 2}}
        animate={
          animate && (state === 'cooking-loading' || state === 'idle' || state === 'happy-verified')
            ? {opacity: [0.35, 1, 0.35], y: [2, -6, 2]}
            : {opacity: 0.3}
        }
        transition={{duration: state === 'cooking-loading' ? 0.9 : 2.6, repeat: Infinity, ease: 'easeInOut'}}
      />
      <motion.path
        d="M65 41 C72 30, 59 22, 67 11"
        stroke="#FBBF24"
        strokeWidth="3.5"
        strokeLinecap="round"
        initial={{opacity: 0.4, y: 2}}
        animate={
          animate && (state === 'cooking-loading' || state === 'idle' || state === 'happy-verified')
            ? {opacity: [0.3, 0.95, 0.3], y: [3, -7, 3]}
            : {opacity: 0.25}
        }
        transition={{
          duration: state === 'cooking-loading' ? 0.8 : 2.9,
          delay: 0.25,
          repeat: Infinity,
          ease: 'easeInOut',
        }}
      />

      {/* Twinkling AI sparkle */}
      <motion.path
        d="M90 22 L92 28 L98 30 L92 32 L90 38 L88 32 L82 30 L88 28 Z"
        fill="#FBBF24"
        animate={
          animate && state !== 'empty-state'
            ? {scale: [0.8, 1.18, 0.8], opacity: [0.6, 1, 0.6]}
            : {scale: 0.85, opacity: 0.45}
        }
        style={{transformOrigin: '90px 30px'}}
        transition={{duration: 2.1, repeat: Infinity, ease: 'easeInOut'}}
      />

      {/* Fresh basil leaf */}
      <path
        d="M91 50 C98 40, 108 45, 104 54 C97 60, 89 56, 91 50 Z"
        fill="#22A055"
      />
      <path d="M92 52 L102 47" stroke="#156336" strokeWidth="1.2" strokeLinecap="round" />

      {/* Pot group */}
      <motion.g
        variants={bodyVariants}
        animate={animate ? state : 'idle'}
        style={{transformOrigin: '60px 76px'}}
      >
        {/* Handles */}
        <path
          d="M27 65 C16 65, 16 80, 27 80"
          stroke="#E8DCC6"
          strokeWidth="6"
          strokeLinecap="round"
        />
        <path
          d="M93 65 C104 65, 104 80, 93 80"
          stroke="#E8DCC6"
          strokeWidth="6"
          strokeLinecap="round"
        />

        {/* Tilted Lid */}
        <motion.g
          variants={lidVariants}
          animate={animate ? state : 'idle'}
          style={{transformOrigin: '52px 48px'}}
        >
          <ellipse cx="52" cy="49" rx="31" ry="8" fill="#EFE6D5" />
          <ellipse cx="52" cy="46.5" rx="28" ry="6.5" fill="#FFFDF9" />
          <rect x="46" y="36" width="12" height="6" rx="3" fill="#FFF8EE" stroke="#E5D9C3" strokeWidth="1.5" />
        </motion.g>

        {/* Cream Pot Body */}
        <path
          d="M26 57 H94 V79 C94 94 82 104 67 104 H53 C38 104 26 94 26 79 Z"
          fill="#FFFDF9"
          stroke="#E5D9C3"
          strokeWidth="2"
        />

        {/* Herb Green Rim & Simmering Saffron Broth */}
        <ellipse cx="60" cy="57" rx="34" ry="8" fill="#1B7A43" />
        <ellipse cx="60" cy="57" rx="29" ry="5.2" fill="#F58220" />
        <ellipse cx="56" cy="56.5" rx="12" ry="1.8" fill="#FBBF24" opacity="0.65" />

        {/* Expressive Eyes */}
        {state === 'happy-verified' ? (
          <>
            <path d="M43 79 Q47 73 51 79" stroke="#3B2314" strokeWidth="3.2" strokeLinecap="round" />
            <path d="M69 79 Q73 73 77 79" stroke="#3B2314" strokeWidth="3.2" strokeLinecap="round" />
          </>
        ) : state === 'empty-state' ? (
          <>
            <circle cx="47" cy="78" r="3.4" fill="#3B2314" />
            <circle cx="73" cy="78" r="3.4" fill="#3B2314" />
          </>
        ) : (
          <>
            <circle cx="47" cy="77" r="4.6" fill="#3B2314" />
            <circle cx="48.5" cy="75.5" r="1.6" fill="#FFFFFF" />
            <circle cx="73" cy="77" r="4.6" fill="#3B2314" />
            <circle cx="74.5" cy="75.5" r="1.6" fill="#FFFFFF" />
          </>
        )}

        {/* Rosy Cheeks */}
        <ellipse cx="39" cy="85" rx="5.5" ry="3" fill="#F7A79B" opacity="0.65" />
        <ellipse cx="81" cy="85" rx="5.5" ry="3" fill="#F7A79B" opacity="0.65" />

        {/* Smile */}
        {state === 'empty-state' ? (
          <path d="M54 88 Q60 91 66 88" stroke="#6E281F" strokeWidth="2.4" strokeLinecap="round" />
        ) : (
          <>
            <path d="M51 84 C51 94, 69 94, 69 84 Z" fill="#6E281F" />
            <path d="M55 89 Q60 92.5 65 89" fill="#F7A79B" />
          </>
        )}
      </motion.g>
    </svg>
  );
}
