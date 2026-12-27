import React from 'react';
import { Check, ChevronRight, ChevronLeft } from 'lucide-react';

// Stepper / Wizard Indicator
export interface StepItem {
  id: string | number;
  label: string;
  description?: string;
}

export interface StepperProps {
  steps: StepItem[];
  activeStep: number; // 0-indexed
  onStepClick?: (stepIndex: number) => void;
  className?: string;
}

export const Stepper: React.FC<StepperProps> = ({
  steps,
  activeStep,
  onStepClick,
  className = '',
}) => {
  return (
    <div className={`flex items-center w-full justify-between ${className}`}>
      {steps.map((step, index) => {
        const isCompleted = index < activeStep;
        const isActive = index === activeStep;
        const isClickable = Boolean(onStepClick && index <= activeStep);

        return (
          <React.Fragment key={String(step.id)}>
            <div
              className={`flex items-center gap-2.5 ${isClickable ? 'cursor-pointer group' : ''}`}
              onClick={() => isClickable && onStepClick?.(index)}
            >
              <div
                className={`
                  w-8 h-8 rounded-full flex items-center justify-center font-mono font-bold text-xs transition-all duration-200 shrink-0
                  ${isCompleted 
                    ? 'bg-[#d4af37] text-[#0f172b] shadow-xs' 
                    : isActive 
                    ? 'bg-[var(--color-surface-card-hover)] text-[#d4af37] ring-2 ring-[#d4af37] ring-offset-2 ring-offset-[var(--color-bg-primary)]' 
                    : 'bg-[var(--color-surface-muted)] text-[var(--color-text-muted)]'
                  }
                `}
              >
                {isCompleted ? <Check className="w-4 h-4 stroke-[3]" /> : index + 1}
              </div>
              <div className="flex flex-col">
                <span
                  className={`text-xs font-semibold leading-tight ${
                    isActive
                      ? 'text-[var(--color-text-primary)] font-bold'
                      : isCompleted
                      ? 'text-[var(--color-text-secondary)]'
                      : 'text-[var(--color-text-muted)]'
                  }`}
                >
                  {step.label}
                </span>
                {step.description && (
                  <span className="text-[10px] text-[var(--color-text-muted)]">
                    {step.description}
                  </span>
                )}
              </div>
            </div>

            {index < steps.length - 1 && (
              <div
                className={`flex-1 h-0.5 mx-4 transition-colors duration-200 ${
                  index < activeStep ? 'bg-[#d4af37]' : 'bg-[var(--color-border-primary)]'
                }`}
              />
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
};

// Tabs Component (Underline + Segmented Soft-UI)
export interface TabItem<T = string> {
  id: T;
  label: string;
  icon?: React.ReactNode;
  badge?: number | string;
}

export interface TabsProps<T = string> {
  tabs: TabItem<T>[];
  activeTab: T;
  onChange: (tabId: T) => void;
  variant?: 'underline' | 'segmented';
  size?: 'sm' | 'md';
  className?: string;
}

export function Tabs<T extends string | number = string>({
  tabs,
  activeTab,
  onChange,
  variant = 'underline',
  size = 'md',
  className = '',
}: TabsProps<T>) {
  if (variant === 'segmented') {
    return (
      <div className={`inline-flex items-center p-1 rounded-xl bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] soft-ui-inner ${className}`}>
        {tabs.map((tab) => {
          const isActive = tab.id === activeTab;
          return (
            <button
              key={String(tab.id)}
              type="button"
              onClick={() => onChange(tab.id)}
              className={`
                flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all duration-150 cursor-pointer select-none
                ${isActive
                  ? 'bg-[var(--color-surface-card)] text-[var(--color-gold-accent)] border border-[#d4af37]/30 shadow-2xs font-bold'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
                }
              `}
            >
              {tab.icon && <span className="shrink-0">{tab.icon}</span>}
              <span>{tab.label}</span>
              {tab.badge !== undefined && (
                <span className={`text-[10px] font-mono px-1.5 py-0.2 rounded-full ${
                  isActive ? 'bg-[#d4af37] text-[#0f172b] font-bold' : 'bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)]'
                }`}>
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
  }

  // Underline Tabs (Standard Desktop Structure)
  return (
    <div className={`border-b border-[var(--color-border-primary)] flex items-center gap-5 ${className}`}>
      {tabs.map((tab) => {
        const isActive = tab.id === activeTab;
        return (
          <button
            key={String(tab.id)}
            type="button"
            onClick={() => onChange(tab.id)}
            className={`
              flex items-center gap-1.5 pb-2.5 pt-1 text-[13px] font-semibold transition-all duration-150 border-b-2 cursor-pointer select-none -mb-px
              ${isActive
                ? 'border-[#d4af37] text-[var(--color-gold-accent)] font-bold'
                : 'border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
              }
            `}
          >
            {tab.icon && <span className="shrink-0">{tab.icon}</span>}
            <span>{tab.label}</span>
            {tab.badge !== undefined && (
              <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded-full ${
                isActive ? 'bg-[#d4af37]/20 text-[var(--color-gold-accent)]' : 'bg-[var(--color-surface-muted)] text-[var(--color-text-muted)]'
              }`}>
                {tab.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// Breadcrumb Component
export interface BreadcrumbItem {
  label: string;
  onClick?: () => void;
  active?: boolean;
}

export interface BreadcrumbProps {
  items: BreadcrumbItem[];
  className?: string;
}

export const Breadcrumb: React.FC<BreadcrumbProps> = ({ items, className = '' }) => {
  return (
    <nav aria-label="Breadcrumb" className={`flex items-center gap-1.5 text-xs font-medium text-[var(--color-text-muted)] ${className}`}>
      {items.map((item, index) => {
        const isLast = index === items.length - 1;
        return (
          <React.Fragment key={index}>
            {item.onClick && !isLast ? (
              <button
                type="button"
                onClick={item.onClick}
                className="hover:text-[var(--color-text-primary)] hover:underline cursor-pointer"
              >
                {item.label}
              </button>
            ) : (
              <span className={isLast ? 'text-[var(--color-text-primary)] font-semibold' : ''}>
                {item.label}
              </span>
            )}
            {!isLast && <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-disabled)] shrink-0" />}
          </React.Fragment>
        );
      })}
    </nav>
  );
};

// Pagination Component (Desktop Ergonomics)
export interface PaginationProps {
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  totalItems?: number;
  pageSize?: number;
  className?: string;
}

export const Pagination: React.FC<PaginationProps> = ({
  currentPage,
  totalPages,
  onPageChange,
  totalItems,
  pageSize,
  className = '',
}) => {
  if (totalPages <= 1) return null;

  const getPageNumbers = () => {
    const pages: (number | string)[] = [];
    const maxVisible = 5;

    if (totalPages <= maxVisible) {
      for (let i = 1; i <= totalPages; i++) pages.push(i);
    } else {
      pages.push(1);
      if (currentPage > 3) pages.push('...');
      const start = Math.max(2, currentPage - 1);
      const end = Math.min(totalPages - 1, currentPage + 1);
      for (let i = start; i <= end; i++) pages.push(i);
      if (currentPage < totalPages - 2) pages.push('...');
      pages.push(totalPages);
    }

    return pages;
  };

  return (
    <div className={`flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-[var(--color-text-muted)] select-none ${className}`}>
      {totalItems !== undefined && pageSize !== undefined && (
        <div>
          Showing <span className="font-semibold text-[var(--color-text-primary)]">{(currentPage - 1) * pageSize + 1}</span> to{' '}
          <span className="font-semibold text-[var(--color-text-primary)]">{Math.min(currentPage * pageSize, totalItems)}</span> of{' '}
          <span className="font-semibold text-[var(--color-text-primary)]">{totalItems}</span> results
        </div>
      )}

      <div className="flex items-center gap-1">
        <button
          type="button"
          disabled={currentPage === 1}
          onClick={() => onPageChange(currentPage - 1)}
          className="h-7.5 px-2 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex items-center justify-center transition-colors"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        {getPageNumbers().map((p, idx) => {
          if (p === '...') {
            return (
              <span key={`dots-${idx}`} className="px-2 py-1 text-[var(--color-text-muted)]">
                ...
              </span>
            );
          }
          const isCurrent = p === currentPage;
          return (
            <button
              key={p}
              type="button"
              onClick={() => onPageChange(Number(p))}
              className={`
                h-7.5 min-w-[30px] px-2 rounded-lg text-xs font-mono font-semibold transition-colors cursor-pointer
                ${isCurrent
                  ? 'bg-[#d4af37] text-[#0f172b] font-bold shadow-[0_2px_10px_rgba(212,175,55,0.28)]'
                  : 'border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)]'
                }
              `}
            >
              {p}
            </button>
          );
        })}

        <button
          type="button"
          disabled={currentPage === totalPages}
          onClick={() => onPageChange(currentPage + 1)}
          className="h-7.5 px-2 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex items-center justify-center transition-colors"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
