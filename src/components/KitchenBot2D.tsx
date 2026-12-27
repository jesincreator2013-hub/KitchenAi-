import {motion} from 'framer-motion';

export type KitchenBotState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'happy';

interface KitchenBot2DProps {
  state?: KitchenBotState;
  isTyping?: boolean;
  size?: number;
  reduceAnimations?: boolean;
  className?: string;
}

const SPARKLE_BURST_POSITIONS = [
  {cx: 22, cy: 26, delay: 0},
  {cx: 98, cy: 24, delay: 0.08},
  {cx: 16, cy: 56, delay: 0.14},
  {cx: 104, cy: 54, delay: 0.05},
];

export function KitchenBot2D({
  state = 'idle',
  isTyping = false,
  size = 96,
  reduceAnimations = false,
  className = '',
}: KitchenBot2DProps) {
  const animate = !reduceAnimations;

  const potBodyAnimate = !animate
    ? {y: 0, rotate: state === 'listening' ? -4 : isTyping && state === 'idle' ? -2 : 0, scale: 1}
    : state === 'listening'
      ? {
          rotate: [-4, -6, -4],
          y: [0, -2, 0],
          scale: [1, 1.02, 1],
          transition: {duration: 1.6, repeat: Infinity, ease: 'easeInOut' as const},
        }
      : state === 'thinking'
        ? {
            rotate: [-2, 2.5, -2],
            y: [0, -3.5, 0],
            scale: [1, 1.03, 1],
            transition: {duration: 0.75, repeat: Infinity, ease: 'easeInOut' as const},
          }
        : state === 'speaking'
          ? {
              y: [0, -2.5, 0, -1.5, 0],
              rotate: [-1, 1.5, -1],
              scale: [1, 1.02, 1],
              transition: {duration: 0.55, repeat: Infinity, ease: 'easeInOut' as const},
            }
          : state === 'happy'
            ? {
                y: [0, -10, 0, -5, 0],
                rotate: [0, -5, 5, 0],
                scale: [1, 1.08, 0.97, 1.03, 1],
                transition: {duration: 0.85, ease: 'easeOut' as const},
              }
            : isTyping
              ? {
                  rotate: -2.5,
                  y: [0, -2, 0],
                  scale: 1.02,
                  transition: {duration: 1.8, repeat: Infinity, ease: 'easeInOut' as const},
                }
              : {
                  y: [0, -2.5, 0],
                  rotate: 0,
                  scale: [1, 1.015, 1],
                  transition: {duration: 3.2, repeat: Infinity, ease: 'easeInOut' as const},
                };

  const lidAnimate = !animate
    ? {y: 0, rotate: -7}
    : state === 'thinking'
      ? {
          y: [-2, -11, -3, -9, -2],
          rotate: [-7, -17, -3, -14, -7],
          transition: {duration: 0.72, repeat: Infinity, ease: 'easeInOut' as const},
        }
      : state === 'speaking'
        ? {
            y: [-1, -6, -1, -4, -1],
            rotate: [-6, -12, -5, -10, -6],
            transition: {duration: 0.45, repeat: Infinity, ease: 'easeInOut' as const},
          }
        : state === 'happy'
          ? {
              y: [-1, -13, -1],
              rotate: [-7, -20, -7],
              transition: {duration: 0.65, ease: 'easeOut' as const},
            }
          : state === 'listening'
            ? {
                y: -2,
                rotate: -10,
                transition: {duration: 0.35, ease: 'easeOut' as const},
              }
            : isTyping
              ? {
                  y: [-1, -3, -1],
                  rotate: [-8, -11, -8],
                  transition: {duration: 1.6, repeat: Infinity, ease: 'easeInOut' as const},
                }
              : {
                  y: [0, -1.5, 0],
                  rotate: -7,
                  transition: {duration: 3.2, repeat: Infinity, ease: 'easeInOut' as const},
                };

  const steamDuration = state === 'thinking' ? 0.75 : state === 'happy' ? 1.2 : isTyping ? 1.6 : 2.6;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      fill="none"
      role="img"
      aria-label={`KitchenAI mascot (${state})`}
      data-bot-state={state}
      className={className}
    >
      {/* State 2: Listening pulsing sound-wave rings */}
      {state === 'listening' && (
        <g style={{transformOrigin: '60px 72px'}}>
          <motion.circle
            cx="60"
            cy="72"
            r="43"
            stroke="#1B7A43"
            strokeWidth="2.4"
            strokeDasharray="6 4"
            animate={
              animate
                ? {scale: [0.94, 1.14, 0.94], opacity: [0.65, 0.15, 0.65]}
                : {scale: 1.02, opacity: 0.45}
            }
            style={{transformOrigin: '60px 72px'}}
            transition={{duration: 1.4, repeat: Infinity, ease: 'easeInOut'}}
          />
          <motion.circle
            cx="60"
            cy="72"
            r="51"
            stroke="#F58220"
            strokeWidth="2"
            animate={
              animate
                ? {scale: [0.92, 1.12, 0.92], opacity: [0.5, 0.08, 0.5]}
                : {scale: 1.05, opacity: 0.3}
            }
            style={{transformOrigin: '60px 72px'}}
            transition={{duration: 1.4, delay: 0.35, repeat: Infinity, ease: 'easeInOut'}}
          />
        </g>
      )}

      {/* State 3: Thinking orbiting AI sparkle stars */}
      {state === 'thinking' && (
        <motion.g
          animate={animate ? {rotate: [0, 360]} : undefined}
          style={{transformOrigin: '60px 58px'}}
          transition={{duration: 3.4, repeat: Infinity, ease: 'linear'}}
        >
          <path
            d="M22 44 L24 49 L29 51 L24 53 L22 58 L20 53 L15 51 L20 49 Z"
            fill="#FBBF24"
          />
          <path
            d="M98 44 L100 49 L105 51 L100 53 L98 58 L96 53 L91 51 L96 49 Z"
            fill="#F58220"
          />
        </motion.g>
      )}

      {/* State 5: Happy tiny golden confetti stars */}
      {state === 'happy' &&
        SPARKLE_BURST_POSITIONS.map((star, idx) => (
          <motion.path
            key={idx}
            d={`M${star.cx} ${star.cy - 5} L${star.cx + 1.5} ${star.cy - 1.5} L${star.cx + 5} ${star.cy} L${star.cx + 1.5} ${star.cy + 1.5} L${star.cx} ${star.cy + 5} L${star.cx - 1.5} ${star.cy + 1.5} L${star.cx - 5} ${star.cy} L${star.cx - 1.5} ${star.cy - 1.5} Z`}
            fill={idx % 2 === 0 ? '#FBBF24' : '#F58220'}
            initial={animate ? {scale: 0.4, opacity: 0, y: 6} : {scale: 1, opacity: 0.9}}
            animate={
              animate
                ? {scale: [0.5, 1.25, 0.95], opacity: [0, 1, 0.85], y: [6, -6, -3]}
                : {scale: 1, opacity: 0.9}
            }
            style={{transformOrigin: `${star.cx}px ${star.cy}px`}}
            transition={{duration: 0.85, delay: star.delay, ease: 'easeOut'}}
          />
        ))}

      {/* Saffron-orange swirling steam curls */}
      <motion.path
        d="M52 44 C45 34, 59 26, 51 15"
        stroke="#F58220"
        strokeWidth="3.5"
        strokeLinecap="round"
        initial={{opacity: 0.5, y: 2}}
        animate={
          animate
            ? {
                opacity: [0.35, 1, 0.35],
                y: state === 'thinking' ? [3, -9, 3] : [2, -6, 2],
              }
            : {opacity: 0.5}
        }
        transition={{duration: steamDuration, repeat: Infinity, ease: 'easeInOut'}}
      />
      <motion.path
        d="M66 41 C73 30, 59 21, 67 10"
        stroke="#FBBF24"
        strokeWidth="3.2"
        strokeLinecap="round"
        initial={{opacity: 0.45, y: 2}}
        animate={
          animate
            ? {
                opacity: [0.3, 0.95, 0.3],
                y: state === 'thinking' ? [4, -10, 4] : [2, -7, 2],
              }
            : {opacity: 0.45}
        }
        transition={{duration: steamDuration * 1.08, delay: 0.25, repeat: Infinity, ease: 'easeInOut'}}
      />

      {/* Ambient twinkling AI sparkle star */}
      <motion.path
        d="M90 21 L92 27 L98 29 L92 31 L90 37 L88 31 L82 29 L88 27 Z"
        fill="#FBBF24"
        animate={
          animate
            ? {
                scale: isTyping || state === 'thinking' ? [0.85, 1.3, 0.85] : [0.8, 1.15, 0.8],
                opacity: [0.65, 1, 0.65],
              }
            : {scale: 1, opacity: 0.8}
        }
        style={{transformOrigin: '90px 29px'}}
        transition={{duration: state === 'thinking' ? 1.1 : 2.1, repeat: Infinity, ease: 'easeInOut'}}
      />

      {/* Main Cheerful Cream Pot */}
      <motion.g animate={potBodyAnimate} style={{transformOrigin: '60px 80px'}}>
        {/* Handles */}
        <path
          d="M27 65 C16 65, 16 80, 27 80"
          stroke="#E5D9C3"
          strokeWidth="6"
          strokeLinecap="round"
        />
        <path
          d="M93 65 C104 65, 104 80, 93 80"
          stroke="#E5D9C3"
          strokeWidth="6"
          strokeLinecap="round"
        />

        {/* Fresh green basil leaf on rim */}
        <path
          d="M91 50 C98 40, 108 45, 104 54 C97 60, 89 56, 91 50 Z"
          fill="#22A055"
        />
        <path d="M92 52 L102 47" stroke="#156336" strokeWidth="1.2" strokeLinecap="round" />

        {/* Tilted Lid */}
        <motion.g animate={lidAnimate} style={{transformOrigin: '52px 48px'}}>
          <ellipse cx="52" cy="49" rx="31" ry="8" fill="#EFE6D5" />
          <ellipse cx="52" cy="46.5" rx="28" ry="6.5" fill="#FFFDF9" />
          <rect
            x="46"
            y="36"
            width="12"
            height="6"
            rx="3"
            fill="#FFF8EE"
            stroke="#E5D9C3"
            strokeWidth="1.5"
          />
        </motion.g>

        {/* Cream Pot Body (#FFF8EE) */}
        <path
          d="M26 57 H94 V79 C94 94 82 104 67 104 H53 C38 104 26 94 26 79 Z"
          fill="#FFF8EE"
          stroke="#E5D9C3"
          strokeWidth="2"
        />

        {/* Herb-Green Rim (#1B7A43) & Saffron Broth */}
        <ellipse cx="60" cy="57" rx="34" ry="8" fill="#1B7A43" />
        <ellipse cx="60" cy="57" rx="29" ry="5.2" fill="#F58220" />
        <ellipse cx="56" cy="56.5" rx="12" ry="1.8" fill="#FBBF24" opacity="0.65" />

        {/* Eyes */}
        {state === 'happy' ? (
          <>
            <path d="M43 79 Q47 72.5 51 79" stroke="#3B2314" strokeWidth="3.2" strokeLinecap="round" />
            <path d="M69 79 Q73 72.5 77 79" stroke="#3B2314" strokeWidth="3.2" strokeLinecap="round" />
          </>
        ) : (
          <motion.g
            animate={
              animate && state === 'idle'
                ? {scaleY: [1, 1, 0.12, 1], transition: {duration: 0.28, repeat: Infinity, repeatDelay: 3.8}}
                : {scaleY: 1}
            }
            style={{transformOrigin: '60px 77px'}}
          >
            <circle cx="47" cy="77" r={isTyping || state === 'listening' ? 5 : 4.5} fill="#3B2314" />
            <circle cx="48.5" cy="75.3" r="1.6" fill="#FFFFFF" />
            <circle cx="73" cy="77" r={isTyping || state === 'listening' ? 5 : 4.5} fill="#3B2314" />
            <circle cx="74.5" cy="75.3" r="1.6" fill="#FFFFFF" />
          </motion.g>
        )}

        {/* Rosy Cheeks */}
        <ellipse cx="38.5" cy="85" rx="5.5" ry="3" fill="#F7A79B" opacity={state === 'happy' ? 0.85 : 0.65} />
        <ellipse cx="81.5" cy="85" rx="5.5" ry="3" fill="#F7A79B" opacity={state === 'happy' ? 0.85 : 0.65} />

        {/* Mouth synced cleanly to state */}
        {state === 'speaking' ? (
          <motion.ellipse
            cx="60"
            cy="88"
            rx="7"
            ry="4.8"
            fill="#6E281F"
            animate={animate ? {scaleY: [0.55, 1.25, 0.7, 1.15, 0.55]} : {scaleY: 1}}
            style={{transformOrigin: '60px 88px'}}
            transition={{duration: 0.48, repeat: Infinity, ease: 'easeInOut'}}
          />
        ) : state === 'thinking' ? (
          <ellipse cx="60" cy="89" rx="4.5" ry="3.2" fill="#6E281F" />
        ) : state === 'listening' ? (
          <path d="M54 87 Q60 91 66 87" stroke="#6E281F" strokeWidth="2.6" strokeLinecap="round" />
        ) : state === 'happy' ? (
          <>
            <path d="M49 83.5 C49 95.5, 71 95.5, 71 83.5 Z" fill="#6E281F" />
            <path d="M54 89.5 Q60 93.5 66 89.5" fill="#F7A79B" />
          </>
        ) : (
          <>
            <path d="M52 84.5 C52 93.5, 68 93.5, 68 84.5 Z" fill="#6E281F" />
            <path d="M55.5 89 Q60 92 64.5 89" fill="#F7A79B" />
          </>
        )}
      </motion.g>
    </svg>
  );
}
