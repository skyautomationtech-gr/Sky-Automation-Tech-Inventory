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
    gold: 'border-l-4 border-l-[#d4af37]',
    default: 'border-l-4 border-l-slate-400 dark:border-l-white/25',
    success: 'border-l-4 border-l-emerald-400',
    danger: 'border-l-4 border-l-rose-400',
    info: 'border-l-4 border-l-sky-400',
  };

  const iconBgStyles = {
    gold: 'bg-[#d4af37]/12 text-[#93741e] dark:text-[#e6c35a]',
    default: 'bg-slate-100 dark:bg-white/6 text-slate-700 dark:text-[#e8ecf5]',
    success: 'bg-emerald-50 dark:bg-emerald-500/14 text-emerald-600 dark:text-emerald-300',
    danger: 'bg-rose-50 dark:bg-rose-500/14 text-rose-600 dark:text-rose-300',
    info: 'bg-sky-50 dark:bg-sky-500/14 text-sky-600 dark:text-sky-300',
  };

  return (
    <div
      onClick={onClick}
      className={`
        bg-white dark:bg-[#151f36]/75 dark:backdrop-blur-md border border-slate-200/90 dark:border-white/8
        p-3.5 sm:p-4 rounded-2xl shadow-2xs dark:shadow-[0_6px_24px_rgba(2,6,23,0.34)] transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md dark:hover:border-white/14
        flex flex-col justify-between
        ${variantStyles[variant]}
        ${onClick ? 'cursor-pointer' : ''}
        ${className}
      `}
    >
      <div>
        <div className="flex items-center justify-between gap-2.5 mb-1.5">
          <span className="text-[11px] font-bold text-slate-500 dark:text-[#94a3b8] uppercase tracking-wider">
            {label}
          </span>
          {icon && (
            <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${iconBgStyles[variant]}`}>
              {icon}
            </div>
          )}
        </div>

        <div className="flex items-baseline gap-1 mt-0.5 font-mono font-black text-xl sm:text-2xl text-slate-900 dark:text-[#e8ecf5] tracking-tight">
          {prefix && <span className="text-base sm:text-lg font-bold opacity-80">{prefix}</span>}
          <AnimatedNumber value={value} decimals={decimals} duration={280} />
          {suffix && <span className="text-xs font-sans font-medium text-slate-400 dark:text-[#94a3b8] ml-1">{suffix}</span>}
        </div>
      </div>

      {(trend || helperText) && (
        <div className="flex items-center justify-between gap-2 mt-2.5 pt-2 border-t border-slate-100 dark:border-white/8 text-xs">
          {trend && (
            <div className="flex items-center gap-1.5 font-semibold">
              <span
                className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[11px] font-mono font-bold ${
                  trend.isPositive === true
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/14 dark:text-emerald-300'
                    : trend.isPositive === false
                    ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/14 dark:text-rose-300'
                    : 'bg-slate-100 text-slate-600 dark:bg-white/6 dark:text-[#94a3b8]'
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
                <span className="text-[11px] text-slate-400 dark:text-[#94a3b8] truncate">{trend.label}</span>
              )}
            </div>
          )}

          {helperText && !trend && (
            <span className="text-[11px] text-slate-500 dark:text-[#94a3b8] truncate">
              {helperText}
            </span>
          )}
        </div>
      )}
    </div>
  );
};
