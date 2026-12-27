import React from 'react';

// Flat Card Component
export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: 'flat' | 'raised' | 'outlined' | 'soft';
  padding?: 'none' | 'sm' | 'md' | 'lg';
  header?: React.ReactNode;
  footer?: React.ReactNode;
}

export const Card: React.FC<CardProps> = ({
  children,
  variant = 'flat',
  padding = 'md',
  header,
  footer,
  className = '',
  ...props
}) => {
  const paddingMap = {
    none: 'p-0',
    sm: 'p-2.5 sm:p-3',
    md: 'p-3.5 sm:p-4',
    lg: 'p-4.5 sm:p-5',
  };

  const variantMap = {
    flat: 'bg-[var(--color-surface-card)] backdrop-blur-md border border-[var(--color-border-primary)] shadow-[var(--shadow-card)]',
    raised: 'bg-[var(--color-surface-card-hover)] backdrop-blur-lg border border-[var(--color-border-primary)] shadow-[var(--shadow-dropdown)]',
    outlined: 'bg-transparent border border-[var(--color-border-primary)]',
    soft: 'bg-[var(--color-surface-card)] border border-transparent soft-ui-flat',
  };

  return (
    <div
      className={`rounded-2xl transition-all duration-180 overflow-hidden ${variantMap[variant]} ${className}`}
      {...props}
    >
      {header && (
        <div className="px-4 py-3 border-b border-[var(--color-border-subtle)] flex items-center justify-between">
          {header}
        </div>
      )}
      <div className={paddingMap[padding]}>
        {children}
      </div>
      {footer && (
        <div className="px-4 py-2.5 border-t border-[var(--color-border-subtle)] bg-[var(--color-bg-secondary)]/50 flex items-center justify-between">
          {footer}
        </div>
      )}
    </div>
  );
};

// Glass Panel (Used ONLY for layered surfaces: top bar, sidebar, modals, dropdowns, toasts)
export interface GlassPanelProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
  intensity?: 'low' | 'medium' | 'high';
}

export const GlassPanel: React.FC<GlassPanelProps> = ({
  children,
  intensity = 'medium',
  className = '',
  ...props
}) => {
  const blurMap = {
    low: 'backdrop-blur-sm',
    medium: 'backdrop-blur-md',
    high: 'backdrop-blur-xl',
  };

  return (
    <div
      className={`
        glass-surface rounded-2xl ${blurMap[intensity]}
        bg-[var(--glass-bg)]
        border border-[var(--glass-border)]
        shadow-[var(--shadow-dropdown)] ${className}
      `}
      {...props}
    >
      {children}
    </div>
  );
};

// Empty State Card
export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  action,
  className = '',
}) => {
  return (
    <div className={`p-6 sm:p-7 text-center flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--color-border-primary)] bg-[var(--color-surface-card)]/60 backdrop-blur-sm ${className}`}>
      {icon && (
        <div className="w-11 h-11 rounded-2xl bg-[#d4af37]/14 text-[var(--color-gold-accent)] flex items-center justify-center mb-2.5 border border-[#d4af37]/25">
          {icon}
        </div>
      )}
      <h4 className="text-sm font-bold text-[var(--color-text-primary)]">
        {title}
      </h4>
      {description && (
        <p className="text-xs text-[var(--color-text-muted)] max-w-sm mt-1 mb-3.5 leading-relaxed">
          {description}
        </p>
      )}
      {action && <div className="mt-1.5">{action}</div>}
    </div>
  );
};

// Skeleton Loader Variants
export interface SkeletonProps {
  variant?: 'text' | 'circular' | 'rectangular' | 'card' | 'table-row';
  width?: string | number;
  height?: string | number;
  className?: string;
}

export const Skeleton: React.FC<SkeletonProps> = ({
  variant = 'text',
  width,
  height,
  className = '',
}) => {
  const baseClasses = 'sm-skeleton rounded';

  if (variant === 'circular') {
    return (
      <div
        className={`${baseClasses} rounded-full shrink-0 ${className}`}
        style={{ width: width || 36, height: height || 36 }}
      />
    );
  }

  if (variant === 'card') {
    return (
      <div className={`p-4 rounded-2xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] space-y-2.5 ${className}`}>
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl sm-skeleton" />
          <div className="space-y-1.5 flex-1">
            <div className="h-3 w-1/3 sm-skeleton rounded" />
            <div className="h-2.5 w-1/4 sm-skeleton rounded" />
          </div>
        </div>
        <div className="h-6 w-1/2 sm-skeleton rounded-lg mt-3" />
      </div>
    );
  }

  if (variant === 'table-row') {
    return (
      <div className={`flex items-center gap-3.5 py-2.5 px-4 border-b border-[var(--color-border-subtle)] ${className}`}>
        <div className="w-4 h-4 sm-skeleton rounded" />
        <div className="w-8 h-8 sm-skeleton rounded-lg shrink-0" />
        <div className="flex-1 space-y-1.5">
          <div className="h-3 w-2/5 sm-skeleton rounded" />
          <div className="h-2.5 w-1/5 sm-skeleton rounded" />
        </div>
        <div className="h-3 w-20 sm-skeleton rounded" />
        <div className="h-3 w-16 sm-skeleton rounded" />
      </div>
    );
  }

  return (
    <div
      className={`${baseClasses} ${variant === 'rectangular' ? 'rounded-xl' : 'rounded'} ${className}`}
      style={{
        width: width || '100%',
        height: height || (variant === 'text' ? '13px' : '36px'),
      }}
    />
  );
};
