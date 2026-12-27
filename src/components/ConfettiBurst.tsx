import {motion} from 'framer-motion';

const COLORS = ['#1B7A43', '#F58220', '#FBBF24', '#16A34A', '#DC2626', '#E8DCC6'];

export function ConfettiBurst({triggerKey}: {triggerKey: number}) {
  if (triggerKey === 0) return null;

  const particles = Array.from({length: 18}, (_, i) => {
    const angle = (i / 18) * Math.PI * 2;
    const distance = 44 + (i % 4) * 18;
    return {
      id: `${triggerKey}-${i}`,
      x: Math.cos(angle) * distance,
      y: Math.sin(angle) * distance - 18,
      rotate: (i % 2 === 0 ? 1 : -1) * (120 + i * 18),
      color: COLORS[i % COLORS.length],
    };
  });

  return (
    <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center overflow-hidden" aria-hidden="true">
      {particles.map((p) => (
        <motion.span
          key={p.id}
          className="absolute h-2.5 w-2.5 rounded-xs"
          style={{backgroundColor: p.color}}
          initial={{x: 0, y: 0, opacity: 1, scale: 0.6, rotate: 0}}
          animate={{x: p.x * 2.2, y: p.y * 2.2 + 55, opacity: 0, scale: 1.1, rotate: p.rotate}}
          transition={{duration: 0.85, ease: 'easeOut'}}
        />
      ))}
    </div>
  );
}
