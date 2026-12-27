import React from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'soft';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  isLoading?: boolean;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
  fullWidth?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({
  children,
  variant = 'primary',
  size = 'md',
  isLoading = false,
  leftIcon,
  rightIcon,
  fullWidth = false,
  className = '',
  disabled,
  ...props
}, ref) => {
  const isDisabled = disabled || isLoading;

  // Base layout, font, transition & micro-interaction styles
  const baseClasses = 'sm-btn-press inline-flex items-center justify-center font-sans font-semibold cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-bg-primary)] disabled:cursor-not-allowed disabled:opacity-50';

  // Compact sizing specifications
  const sizeClasses: Record<ButtonSize, string> = {
    xs: 'h-6.5 px-2 text-[11px] rounded-md gap-1',
    sm: 'h-7.5 px-2.5 text-xs rounded-lg gap-1.5',
    md: 'h-8.5 px-3.5 text-xs sm:text-[13px] rounded-lg gap-1.5',
    lg: 'h-10 px-4.5 text-sm rounded-xl gap-2',
    xl: 'h-11.5 px-5 text-sm sm:text-base rounded-xl gap-2.5 font-bold',
  };

  // Variant styling using semantic CSS variables
  const variantClasses: Record<ButtonVariant, string> = {
    primary: 'bg-[var(--color-gold-accent)] hover:bg-[var(--color-gold-hover)] active:bg-[var(--color-gold-active)] text-[var(--color-gold-text-on-accent)] shadow-[0_2px_10px_rgba(212,175,55,0.2)] hover:shadow-[0_6px_20px_rgba(212,175,55,0.34)] font-bold',
    secondary: 'bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-card-hover)] active:bg-[var(--color-surface-muted)] text-[var(--color-text-primary)] border border-[var(--color-border-primary)] shadow-2xs backdrop-blur-md',
    ghost: 'bg-transparent hover:bg-[var(--color-surface-card-hover)] active:bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]',
    danger: 'bg-[var(--color-danger-bg)] hover:opacity-90 text-[var(--color-danger-text)] border border-[var(--color-danger-border)] shadow-2xs',
    soft: 'bg-[var(--color-surface-card-hover)] hover:bg-[var(--color-surface-muted)] text-[var(--color-text-primary)] border border-[var(--color-border-subtle)]',
  };

  const widthClass = fullWidth ? 'w-full' : '';

  return (
    <button
      ref={ref}
      disabled={isDisabled}
      className={`${baseClasses} ${sizeClasses[size]} ${variantClasses[variant]} ${widthClass} ${className}`}
      {...props}
    >
      {isLoading ? (
        <>
          <Loader2 className="w-4 h-4 animate-spin shrink-0 text-current" />
          <span>{children}</span>
        </>
      ) : (
        <>
          {leftIcon && <span className="shrink-0 flex items-center">{leftIcon}</span>}
          <span>{children}</span>
          {rightIcon && <span className="shrink-0 flex items-center">{rightIcon}</span>}
        </>
      )}
    </button>
  );
});

Button.displayName = 'Button';

// Icon-Only Button
export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  icon: React.ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  isLoading?: boolean;
  'aria-label': string;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(({
  icon,
  variant = 'ghost',
  size = 'md',
  isLoading = false,
  className = '',
  disabled,
  ...props
}, ref) => {
  const iconSizeClasses: Record<ButtonSize, string> = {
    xs: 'w-7 h-7 rounded-md p-1',
    sm: 'w-8 h-8 rounded-lg p-1.5',
    md: 'w-9 h-9 rounded-lg p-2',
    lg: 'w-11 h-11 rounded-xl p-2.5',
    xl: 'w-13 h-13 rounded-xl p-3',
  };

  return (
    <Button
      ref={ref}
      variant={variant}
      size={size}
      isLoading={isLoading}
      disabled={disabled}
      className={`${iconSizeClasses[size]} !px-0 ${className}`}
      {...props}
    >
      {!isLoading && icon}
    </Button>
  );
});

IconButton.displayName = 'IconButton';

// Segmented Button Group
export interface ButtonGroupProps {
  children: React.ReactNode;
  className?: string;
  isAttached?: boolean;
}

export const ButtonGroup: React.FC<ButtonGroupProps> = ({
  children,
  className = '',
  isAttached = true,
}) => {
  if (!isAttached) {
    return <div className={`inline-flex items-center gap-2 ${className}`}>{children}</div>;
  }

  return (
    <div className={`inline-flex items-center rounded-lg shadow-2xs [&>button]:rounded-none [&>button:first-child]:rounded-l-lg [&>button:last-child]:rounded-r-lg [&>button:not(:first-child)]:-ml-[1px] ${className}`}>
      {children}
    </div>
  );
};
