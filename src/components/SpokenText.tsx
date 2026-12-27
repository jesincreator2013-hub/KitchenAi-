interface SpokenTextProps {
  text: string;
  activeWordIndex: number;
  className?: string;
}

/**
 * Highlights the exact spoken word during TTS playback across Live Chef,
 * Cook Mode, and the 30-Day Cooking Course.
 */
export function SpokenText({text, activeWordIndex, className = ''}: SpokenTextProps) {
  if (activeWordIndex < 0) {
    return <span className={className}>{text}</span>;
  }

  const parts = text.split(/(\s+)/);
  let wordCounter = 0;

  return (
    <span className={className}>
      {parts.map((part, idx) => {
        if (/^\s+$/.test(part)) return part;
        const isCurrent = wordCounter === activeWordIndex;
        wordCounter++;
        return (
          <span
            key={idx}
            className={
              isCurrent
                ? 'rounded bg-[#FDE68A] px-0.5 text-[#1F2937] transition-colors duration-100'
                : 'transition-colors duration-100'
            }
          >
            {part}
          </span>
        );
      })}
    </span>
  );
}
