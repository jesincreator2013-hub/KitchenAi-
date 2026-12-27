import {Wrench} from 'lucide-react';
import {EQUIPMENT_OPTIONS} from '../services/equipmentService';
import {triggerHaptic} from '../platform/capacitorBridge';
import type {EquipmentId} from '../types/kitchen';

interface EquipmentSelectorProps {
  selected: EquipmentId[];
  onChange: (next: EquipmentId[]) => void;
  title?: string;
  compact?: boolean;
}

export function EquipmentSelector({
  selected,
  onChange,
  title = 'Equipment I Have',
  compact = false,
}: EquipmentSelectorProps) {
  const toggle = (id: EquipmentId) => {
    triggerHaptic('light');
    if (selected.includes(id)) {
      onChange(selected.filter((x) => x !== id));
    } else {
      onChange([...selected, id]);
    }
  };

  return (
    <div className="space-y-2">
      <p className="flex items-center gap-1.5 text-xs font-bold text-[#1F2937]">
        <Wrench className="h-3.5 w-3.5 text-[#1B7A43]" aria-hidden="true" />
        <span>{title}</span>
        <span className="font-normal text-[#5C6573]">({selected.length} selected)</span>
      </p>
      <div className="flex flex-wrap gap-1.5">
        {EQUIPMENT_OPTIONS.map((eq) => {
          const active = selected.includes(eq.id);
          return (
            <button
              key={eq.id}
              type="button"
              onClick={() => toggle(eq.id)}
              aria-pressed={active}
              className={`rounded-xl border font-semibold transition active:scale-95 ${
                compact ? 'px-2.5 py-1.5 text-[11px] min-h-[32px]' : 'px-3 py-2 text-xs min-h-[36px]'
              } ${
                active
                  ? 'border-[#1B7A43] bg-[#1B7A43] text-white'
                  : 'border-[#EFE6D5] bg-[#FFF8EE] text-[#4B5563] hover:border-[#1B7A43]/60'
              }`}
            >
              {compact ? eq.shortLabel : eq.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
