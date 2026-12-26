import React from 'react';

export type BadgeVariant = 'gold' | 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'subBrand';
export type BadgeSize = 'xs' | 'sm' | 'md';

export interface BadgeProps {
  children: React.ReactNode;
  variant?: BadgeVariant;
  size?: BadgeSize;
  dot?: boolean;
  pulse?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

export const Badge: React.FC<BadgeProps> = ({
  children,
  variant = 'neutral',
  size = 'sm',
  dot = false,
  pulse = false,
  className = '',
  style,
}) => {
  const sizeClasses: Record<BadgeSize, string> = {
    xs: 'text-[10px] px-1.5 py-0.5 rounded gap-1',
    sm: 'text-xs px-2 py-0.5 rounded-md gap-1.5',
    md: 'text-xs px-2.5 py-1 rounded-lg gap-1.5 font-semibold',
  };

  const variantClasses: Record<BadgeVariant, string> = {
    gold: 'bg-[#d4af37]/15 text-[#93741e] dark:text-[#e6c35a] border border-[#d4af37]/32 font-bold',
    success: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-500/14 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-400/30 font-semibold',
    warning: 'bg-amber-50 text-amber-800 dark:bg-amber-500/14 dark:text-amber-300 border border-amber-200/80 dark:border-amber-400/30 font-semibold',
    danger: 'bg-rose-50 text-rose-800 dark:bg-rose-500/14 dark:text-rose-300 border border-rose-200/80 dark:border-rose-400/30 font-semibold',
    info: 'bg-sky-50 text-sky-800 dark:bg-sky-500/14 dark:text-sky-300 border border-sky-200/80 dark:border-sky-400/30 font-semibold',
    neutral: 'bg-slate-100 text-slate-700 dark:bg-white/6 dark:text-[#cbd5e1] border border-slate-200 dark:border-white/10',
    subBrand: 'bg-[#0f172b] text-[#e6c35a] border border-[#d4af37]/38 font-mono font-bold shadow-3xs',
  };

  const dotColorClasses: Record<BadgeVariant, string> = {
    gold: 'bg-[#d4af37]',
    success: 'bg-emerald-400',
    warning: 'bg-amber-400',
    danger: 'bg-rose-400',
    info: 'bg-sky-400',
    neutral: 'bg-slate-400',
    subBrand: 'bg-[#d4af37]',
  };

  return (
    <span
      style={style}
      className={`
        inline-flex items-center font-sans tracking-tight shrink-0 select-none
        ${sizeClasses[size]}
        ${variantClasses[variant]}
        ${className}
      `}
    >
      {dot && (
        <span
          className={`
            w-1.5 h-1.5 rounded-full shrink-0
            ${dotColorClasses[variant]}
            ${pulse ? 'animate-pulse' : ''}
          `}
        />
      )}
      {children}
    </span>
  );
};
