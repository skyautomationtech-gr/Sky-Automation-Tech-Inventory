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
    gold: 'bg-[var(--color-gold-accent)]/15 text-[var(--color-gold-accent)] border border-[var(--color-gold-accent)]/35 font-bold',
    success: 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border border-[var(--color-success-border)] font-semibold',
    warning: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] font-semibold',
    danger: 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] font-semibold',
    info: 'bg-[var(--color-info-bg)] text-[var(--color-info-text)] border border-[var(--color-info-border)] font-semibold',
    neutral: 'bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)] border border-[var(--color-border-primary)]',
    subBrand: 'bg-[var(--color-bg-primary)] text-[var(--color-gold-hover)] border border-[var(--color-gold-accent)]/40 font-mono font-bold shadow-3xs',
  };

  const dotColorClasses: Record<BadgeVariant, string> = {
    gold: 'bg-[var(--color-gold-accent)]',
    success: 'bg-[var(--color-success-text)]',
    warning: 'bg-[var(--color-warning-text)]',
    danger: 'bg-[var(--color-danger-text)]',
    info: 'bg-[var(--color-info-text)]',
    neutral: 'bg-[var(--color-text-muted)]',
    subBrand: 'bg-[var(--color-gold-accent)]',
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
