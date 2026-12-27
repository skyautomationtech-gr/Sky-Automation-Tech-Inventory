import React from 'react';

// Linear Progress Bar
export interface ProgressBarProps {
  value: number; // 0 to 100
  max?: number;
  label?: string;
  showPercentage?: boolean;
  variant?: 'gold' | 'success' | 'warning' | 'danger' | 'info';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export const ProgressBar: React.FC<ProgressBarProps> = ({
  value,
  max = 100,
  label,
  showPercentage = false,
  variant = 'gold',
  size = 'md',
  className = '',
}) => {
  const percentage = Math.min(Math.max(Math.round((value / max) * 100), 0), 100);

  const sizeClasses = {
    sm: 'h-1.5',
    md: 'h-2.5',
    lg: 'h-4',
  };

  const variantBarClasses = {
    gold: 'bg-[var(--color-gold-accent)]',
    success: 'bg-[var(--color-success-text)]',
    warning: 'bg-[var(--color-warning-text)]',
    danger: 'bg-[var(--color-danger-text)]',
    info: 'bg-[var(--color-info-text)]',
  };

  return (
    <div className={`w-full flex flex-col gap-1.5 ${className}`}>
      {(label || showPercentage) && (
        <div className="flex items-center justify-between text-xs font-semibold text-[var(--color-text-primary)]">
          {label && <span>{label}</span>}
          {showPercentage && <span className="font-mono tabular-nums">{percentage}%</span>}
        </div>
      )}
      <div className={`w-full bg-[var(--color-surface-muted)] rounded-full overflow-hidden ${sizeClasses[size]}`}>
        <div
          className={`h-full rounded-full transition-all duration-300 ${variantBarClasses[variant]}`}
          style={{ width: `${percentage}%` }}
        />
      </div>
    </div>
  );
};

// Circular Progress Ring (Tactile Neumorphic Soft-UI style)
export interface ProgressRingProps {
  value: number; // 0 to 100
  size?: number; // diameter in px
  strokeWidth?: number;
  variant?: 'gold' | 'success' | 'danger' | 'info';
  children?: React.ReactNode;
  className?: string;
}

export const ProgressRing: React.FC<ProgressRingProps> = ({
  value,
  size = 80,
  strokeWidth = 7,
  variant = 'gold',
  children,
  className = '',
}) => {
  const percentage = Math.min(Math.max(value, 0), 100);
  const radius = (size - strokeWidth) / 2;
  const circumference = radius * 2 * Math.PI;
  const offset = circumference - (percentage / 100) * circumference;

  const colorMap = {
    gold: 'var(--color-gold-accent)',
    success: 'var(--color-success-text)',
    danger: 'var(--color-danger-text)',
    info: 'var(--color-info-text)',
  };

  return (
    <div
      className={`relative inline-flex items-center justify-center ${className}`}
      style={{ width: size, height: size }}
    >
      <svg className="transform -rotate-90" width={size} height={size}>
        {/* Background track circle */}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke="currentColor"
          strokeWidth={strokeWidth}
          className="text-[var(--color-surface-muted)]"
          fill="transparent"
        />
        {/* Active progress stroke */}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={colorMap[variant]}
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
          className="transition-all duration-500 ease-out"
          fill="transparent"
        />
      </svg>
      {/* Centered label or content */}
      <div className="absolute inset-0 flex items-center justify-center font-mono tabular-nums font-bold text-xs text-[var(--color-text-primary)]">
        {children !== undefined ? children : `${percentage}%`}
      </div>
    </div>
  );
};
