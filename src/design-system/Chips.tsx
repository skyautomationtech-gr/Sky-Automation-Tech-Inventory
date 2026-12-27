import React from 'react';
import { X, Check } from 'lucide-react';

export interface ChipOption<T = string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
  count?: number;
}

export interface MultiSelectChipsProps<T = string> {
  options: ChipOption<T>[];
  selected: T[];
  onChange: (selected: T[]) => void;
  size?: 'sm' | 'md';
  className?: string;
}

export function MultiSelectChips<T extends string | number = string>({
  options,
  selected,
  onChange,
  size = 'md',
  className = '',
}: MultiSelectChipsProps<T>) {
  const toggleOption = (val: T) => {
    if (selected.includes(val)) {
      onChange(selected.filter(item => item !== val));
    } else {
      onChange([...selected, val]);
    }
  };

  const sizeClasses = {
    sm: 'h-7 px-2.5 text-xs rounded-md gap-1.5',
    md: 'h-8 px-3 text-xs rounded-lg gap-2',
  };

  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className}`}>
      {options.map((option) => {
        const isSelected = selected.includes(option.value);
        return (
          <button
            key={String(option.value)}
            type="button"
            onClick={() => toggleOption(option.value)}
            className={`
              inline-flex items-center font-sans font-semibold transition-all duration-150 cursor-pointer select-none active:scale-[0.98] border
              ${sizeClasses[size]}
              ${isSelected
                ? 'bg-[var(--color-gold-accent)] border-[var(--color-gold-accent)] text-[var(--color-gold-text-on-accent)] shadow-2xs font-bold'
                : 'bg-[var(--color-surface-card)] border-[var(--color-border-primary)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-card-hover)] hover:text-[var(--color-text-primary)]'
              }
            `}
          >
            {isSelected && <Check className="w-3 h-3 text-[var(--color-gold-text-on-accent)] stroke-[3]" />}
            {option.icon && !isSelected && <span className="shrink-0">{option.icon}</span>}
            <span>{option.label}</span>
            {option.count !== undefined && (
              <span className={`text-[10px] font-mono tabular-nums px-1 py-0.2 rounded-full ${
                isSelected ? 'bg-black/15 text-[var(--color-gold-text-on-accent)]' : 'bg-[var(--color-surface-muted)] text-[var(--color-text-muted)]'
              }`}>
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// Removable Tag Chip (for selected filters, badges)
export interface RemovableChipProps {
  label: string;
  onRemove: () => void;
  icon?: React.ReactNode;
  variant?: 'default' | 'gold' | 'danger';
}

export const RemovableChip: React.FC<RemovableChipProps> = ({
  label,
  onRemove,
  icon,
  variant = 'default',
}) => {
  const variantStyles = {
    default: 'bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] border-[var(--color-border-primary)]',
    gold: 'bg-[var(--color-gold-accent)]/15 text-[var(--color-gold-accent)] border-[var(--color-gold-accent)]/38',
    danger: 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]',
  };

  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-lg border shadow-3xs ${variantStyles[variant]}`}>
      {icon && <span className="shrink-0">{icon}</span>}
      <span>{label}</span>
      <button
        type="button"
        onClick={onRemove}
        className="p-0.5 hover:opacity-75 cursor-pointer rounded-full"
        title="Remove"
      >
        <X className="w-3 h-3" />
      </button>
    </span>
  );
};
