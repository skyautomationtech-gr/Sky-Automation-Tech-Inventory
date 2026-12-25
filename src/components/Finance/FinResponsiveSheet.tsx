import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

interface FinResponsiveSheetProps {
  isOpen: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: string;
  size?: 'md' | 'lg' | 'xl';
  /** If true, renders as a bottom sheet on all viewports (used e.g. for mobile filter sheets). */
  mobileOnlyBottom?: boolean;
  disableClose?: boolean;
  children: React.ReactNode;
}

/**
 * Responsive Finance Sheet:
 * - Desktop (`md:`): Right-hand slide-over side panel
 * - Mobile (`<md`): Bottom sheet rising from the bottom edge
 * Rendered via portal so CSS transforms on ancestors never trap fixed coordinates.
 */
export const FinResponsiveSheet: React.FC<FinResponsiveSheetProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  size = 'md',
  mobileOnlyBottom = false,
  disableClose = false,
  children,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !disableClose) {
        onClose();
      }
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen, disableClose, onClose]);

  if (!isOpen) return null;

  const desktopWidthMap = {
    md: 'md:max-w-lg',
    lg: 'md:max-w-2xl',
    xl: 'md:max-w-3xl',
  };

  const panelClasses = mobileOnlyBottom
    ? 'inset-x-0 bottom-0 max-h-[88dvh] rounded-t-3xl border-t fin-sheet-up'
    : `inset-x-0 bottom-0 max-h-[88dvh] rounded-t-3xl border-t md:inset-x-auto md:inset-y-0 md:right-0 md:max-h-none md:h-full md:w-full ${desktopWidthMap[size]} md:rounded-none md:rounded-l-3xl md:border-t-0 md:border-l fin-sheet-responsive`;

  const sheetNode = (
    <div
      className="fixed inset-0 z-50"
      role="dialog"
      aria-modal="true"
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-slate-950/55 backdrop-blur-xs transition-opacity"
        onClick={() => {
          if (!disableClose) onClose();
        }}
      />

      {/* Sheet Container */}
      <div
        className={`fin-sheet-panel fixed ${panelClasses} z-10 flex flex-col bg-[#fffdf8]/95 dark:bg-slate-900/95 backdrop-blur-xl border-slate-200/90 dark:border-[#D4AF37]/25 shadow-2xl overflow-hidden`}
      >
        {/* Mobile grab handle */}
        <div className={`${mobileOnlyBottom ? 'flex' : 'flex md:hidden'} justify-center pt-2.5 pb-1 shrink-0`}>
          <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700" aria-hidden="true" />
        </div>

        {/* Sticky Header */}
        <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200/75 dark:border-slate-800 flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h3 className="text-[16px] font-bold text-slate-900 dark:text-white tracking-tight truncate">
              {title}
            </h3>
            {subtitle && (
              <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={disableClose}
            onClick={onClose}
            aria-label="বন্ধ করুন"
            className="fin-btn-motion w-10 h-10 rounded-full flex items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer shrink-0 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
          >
            <X size={17} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          {children}
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(sheetNode, document.body);
  }
  return sheetNode;
};

export default FinResponsiveSheet;
