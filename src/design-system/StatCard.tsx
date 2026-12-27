import React from 'react';
import { TrendingUp, TrendingDown, Minus } from 'lucide-react';
import { AnimatedNumber } from './AnimatedNumber';

export interface StatCardProps {
  label: string;
  value: number;
  prefix?: string;
  suffix?: string;
  decimals?: number;
  trend?: {
    value: number | string;
    isPositive?: boolean;
    label?: string;
  };
  icon?: React.ReactNode;
  variant?: 'gold' | 'default' | 'success' | 'danger' | 'info';
  helperText?: string;
  onClick?: () => void;
  className?: string;
}

export const StatCard: React.FC<StatCardProps> = ({
  label,
  value,
  prefix = '',
  suffix = '',
  decimals = 0,
  trend,
  icon,
  variant = 'default',
  helperText,
  onClick,
  className = '',
}) => {
  const variantStyles = {
    gold: 'border-[var(--color-gold-accent)]/30',
    default: 'border-[var(--color-border-primary)]',
    success: 'border-[var(--color-success-border)]',
    danger: 'border-[var(--color-danger-border)]',
    info: 'border-[var(--color-info-border)]',
  };

  const iconBgStyles = {
    gold: 'bg-[var(--color-gold-accent)]/12 text-[var(--color-gold-accent)]',
    default: 'bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)]',
    success: 'bg-[var(--color-success-bg)] text-[var(--color-success-text)]',
    danger: 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]',
    info: 'bg-[var(--color-info-bg)] text-[var(--color-info-text)]',
  };

  return (
    <div
      onClick={onClick}
      className={`
        sm-glass-card
        p-3.5 sm:p-4 rounded-2xl transition-all duration-200 hover:-translate-y-0.5
        flex flex-col justify-between
        ${variantStyles[variant]}
        ${onClick ? 'cursor-pointer' : ''}
        ${className}
      `}
    >
      <div>
        <div className="flex items-center justify-between gap-2.5 mb-1.5">
          <span className="text-[11px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider">
            {label}
          </span>
          {icon && (
            <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${iconBgStyles[variant]}`}>
              {icon}
            </div>
          )}
        </div>

        <div className="flex items-baseline gap-1 mt-0.5 font-mono tabular-nums font-black text-xl sm:text-2xl text-[var(--color-text-primary)] tracking-tight">
          {prefix && <span className="text-base sm:text-lg font-bold opacity-80">{prefix}</span>}
          <AnimatedNumber value={value} decimals={decimals} duration={280} />
          {suffix && <span className="text-xs font-sans font-medium text-[var(--color-text-muted)] ml-1">{suffix}</span>}
        </div>
      </div>

      {(trend || helperText) && (
        <div className="flex items-center justify-between gap-2 mt-2.5 pt-2 border-t border-[var(--color-border-subtle)] text-xs">
          {trend && (
            <div className="flex items-center gap-1.5 font-semibold">
              <span
                className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums font-bold ${
                  trend.isPositive === true
                    ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)]'
                    : trend.isPositive === false
                    ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]'
                    : 'bg-[var(--color-surface-card-hover)] text-[var(--color-text-muted)]'
                }`}
              >
                {trend.isPositive === true ? (
                  <TrendingUp className="w-3 h-3" />
                ) : trend.isPositive === false ? (
                  <TrendingDown className="w-3 h-3" />
                ) : (
                  <Minus className="w-3 h-3" />
                )}
                {trend.value}
              </span>
              {trend.label && (
                <span className="text-[11px] text-[var(--color-text-muted)] truncate">{trend.label}</span>
              )}
            </div>
          )}

          {helperText && !trend && (
            <span className="text-[11px] text-[var(--color-text-muted)] truncate">
              {helperText}
            </span>
          )}
        </div>
      )}
    </div>
  );
};
