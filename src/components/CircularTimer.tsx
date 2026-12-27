import {Pause, Play, RotateCcw} from 'lucide-react';
import type {CookTimer} from '../types/kitchen';

interface CircularTimerProps {
  timer: CookTimer;
  onToggle: (id: string) => void;
  onReset: (id: string) => void;
  compact?: boolean;
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

export function CircularTimer({timer, onToggle, onReset, compact = false}: CircularTimerProps) {
  const size = compact ? 52 : 124;
  const stroke = compact ? 4.5 : 9;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const progress = timer.totalSeconds > 0 ? timer.remainingSeconds / timer.totalSeconds : 0;
  const offset = circumference * (1 - Math.max(0, Math.min(1, progress)));

  const isDone = timer.remainingSeconds === 0;
  const isWarning = !isDone && progress < 0.25;
  const strokeColor = isDone ? '#DC2626' : isWarning ? '#F58220' : '#1B7A43';

  if (compact) {
    return (
      <div className="flex items-center gap-2.5 rounded-2xl bg-white px-3 py-2 border border-[#EFE6D5] shadow-xs">
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0 -rotate-90">
          <circle cx={size / 2} cy={size / 2} r={radius} stroke="#EFE6D5" strokeWidth={stroke} fill="none" />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            stroke={strokeColor}
            strokeWidth={stroke}
            strokeLinecap="round"
            fill="none"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            className="transition-[stroke-dashoffset] duration-300"
          />
        </svg>
        <div className="min-w-0">
          <p className="truncate text-[11px] font-semibold text-[#5C6573]">{timer.label}</p>
          <p className={`text-sm font-bold tabular-nums ${isDone ? 'text-[#DC2626]' : 'text-[#1F2937]'}`}>
            {isDone ? 'Done!' : formatClock(timer.remainingSeconds)}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onToggle(timer.id)}
          aria-label={timer.running ? `Pause ${timer.label}` : `Resume ${timer.label}`}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#FFF8EE] text-[#1B7A43]"
        >
          {timer.running ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-3">
      <div className="relative flex items-center justify-center" style={{width: size, height: size}}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
          <circle cx={size / 2} cy={size / 2} r={radius} stroke="#EFE6D5" strokeWidth={stroke} fill="none" />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            stroke={strokeColor}
            strokeWidth={stroke}
            strokeLinecap="round"
            fill="none"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            className="transition-[stroke-dashoffset] duration-300"
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className={`text-2xl font-bold tabular-nums ${isDone ? 'text-[#DC2626]' : 'text-[#1F2937]'}`}>
            {isDone ? '0:00' : formatClock(timer.remainingSeconds)}
          </span>
          <span className="text-[11px] font-medium text-[#5C6573]">{isDone ? 'Ready!' : timer.label}</span>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onToggle(timer.id)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#1B7A43] px-4 py-2 text-xs font-semibold text-white min-h-[40px] active:scale-95 transition"
        >
          {timer.running ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          <span>{timer.running ? 'Pause' : isDone ? 'Restart' : 'Start Timer'}</span>
        </button>
        <button
          type="button"
          onClick={() => onReset(timer.id)}
          aria-label={`Reset ${timer.label}`}
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#EFE6D5] bg-white text-[#5C6573] hover:text-[#1F2937] active:scale-95 transition"
        >
          <RotateCcw className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
