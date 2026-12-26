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
    flat: 'bg-white dark:bg-[#151f36]/75 dark:backdrop-blur-md border border-slate-200/90 dark:border-white/8 shadow-2xs dark:shadow-[0_6px_22px_rgba(2,6,23,0.32)]',
    raised: 'bg-white dark:bg-[#1c2944]/85 dark:backdrop-blur-lg border border-slate-200/90 dark:border-white/10 shadow-md dark:shadow-[0_12px_32px_rgba(2,6,23,0.45)]',
    outlined: 'bg-transparent border border-slate-200 dark:border-white/10',
    soft: 'bg-slate-50 dark:bg-[#151f36]/90 border border-transparent soft-ui-flat',
  };

  return (
    <div
      className={`rounded-2xl transition-all duration-180 overflow-hidden ${variantMap[variant]} ${className}`}
      {...props}
    >
      {header && (
        <div className="px-4 py-3 border-b border-slate-100 dark:border-white/8 flex items-center justify-between">
          {header}
        </div>
      )}
      <div className={paddingMap[padding]}>
        {children}
      </div>
      {footer && (
        <div className="px-4 py-2.5 border-t border-slate-100 dark:border-white/8 bg-slate-50/50 dark:bg-[#0f172b]/40 flex items-center justify-between">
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
        bg-white/82 dark:bg-[#151f36]/75
        border border-white/60 dark:border-white/8
        shadow-lg dark:shadow-[0_12px_36px_rgba(2,6,23,0.44)] ${className}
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
    <div className={`p-6 sm:p-7 text-center flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 dark:border-white/12 bg-slate-50/60 dark:bg-[#151f36]/55 backdrop-blur-sm ${className}`}>
      {icon && (
        <div className="w-11 h-11 rounded-2xl bg-[#d4af37]/12 dark:bg-[#d4af37]/14 text-[#93741e] dark:text-[#e6c35a] flex items-center justify-center mb-2.5 border border-[#d4af37]/20">
          {icon}
        </div>
      )}
      <h4 className="text-sm font-bold text-slate-800 dark:text-[#e8ecf5]">
        {title}
      </h4>
      {description && (
        <p className="text-xs text-slate-500 dark:text-[#94a3b8] max-w-sm mt-1 mb-3.5 leading-relaxed">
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
      <div className={`p-4 rounded-2xl border border-slate-200 dark:border-white/8 bg-white dark:bg-[#151f36]/75 space-y-2.5 ${className}`}>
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
      <div className={`flex items-center gap-3.5 py-2.5 px-4 border-b border-slate-100 dark:border-white/6 ${className}`}>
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
