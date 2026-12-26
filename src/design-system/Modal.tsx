import React, { useEffect } from 'react';
import { X, AlertTriangle, AlertCircle, HelpCircle } from 'lucide-react';
import { Button } from './Button';

export interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  subtitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'full';
  showCloseButton?: boolean;
}

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  children,
  footer,
  size = 'md',
  showCloseButton = true,
}) => {
  // Close on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    if (isOpen) {
      document.addEventListener('keydown', handleKeyDown);
      document.body.style.overflow = 'hidden';
    }
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = '';
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const sizeClasses = {
    sm: 'max-w-md',
    md: 'max-w-xl',
    lg: 'max-w-3xl',
    xl: 'max-w-5xl',
    full: 'max-w-[96vw] h-[92vh]',
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 animate-fadeIn">
      {/* Glass Backdrop */}
      <div
        className="fixed inset-0 bg-[#070b16]/68 backdrop-blur-xs transition-opacity"
        onClick={onClose}
      />

      {/* Modal Dialog Card (Layered Glassmorphic Surface) */}
      <div
        className={`
          sm-modal-enter relative w-full ${sizeClasses[size]} z-10
          bg-white/95 dark:bg-[#151f36]/92 backdrop-blur-xl
          border border-slate-200/90 dark:border-white/10
          rounded-2xl shadow-[0_24px_64px_rgba(2,6,23,0.62)] overflow-hidden
          flex flex-col max-h-[90vh]
        `}
        role="dialog"
        aria-modal="true"
      >
        {/* Header */}
        {(title || showCloseButton) && (
          <div className="px-5 py-3.5 border-b border-slate-100 dark:border-white/8 flex items-center justify-between shrink-0 bg-white/70 dark:bg-[#111a2e]/55">
            <div>
              {title && (
                <h3 className="text-base font-bold text-slate-900 dark:text-[#e8ecf5] font-display">
                  {title}
                </h3>
              )}
              {subtitle && (
                <p className="text-xs text-slate-500 dark:text-[#94a3b8] mt-0.5">
                  {subtitle}
                </p>
              )}
            </div>

            {showCloseButton && (
              <button
                type="button"
                onClick={onClose}
                className="w-7.5 h-7.5 rounded-lg flex items-center justify-center text-slate-400 dark:text-[#94a3b8] hover:text-slate-700 dark:hover:text-[#e8ecf5] hover:bg-slate-100 dark:hover:bg-white/8 cursor-pointer transition-colors"
                title="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        )}

        {/* Content Body */}
        <div className="p-5 overflow-y-auto flex-1 font-sans text-[13px] text-slate-700 dark:text-[#e8ecf5] scrollbar-thin">
          {children}
        </div>

        {/* Footer */}
        {footer && (
          <div className="px-5 py-3 border-t border-slate-100 dark:border-white/8 bg-slate-50/60 dark:bg-[#0f172b]/45 flex items-center justify-end gap-2.5 shrink-0">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};

// Confirm Dialog Component
export interface ConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'warning' | 'info';
  isLoading?: boolean;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'danger',
  isLoading = false,
}) => {
  useEffect(() => {
    if (!isOpen || isLoading) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        onConfirm();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, isLoading, onConfirm]);

  const iconMap = {
    danger: <AlertTriangle className="w-6 h-6 text-rose-600 dark:text-rose-400" />,
    warning: <AlertCircle className="w-6 h-6 text-amber-500" />,
    info: <HelpCircle className="w-6 h-6 text-blue-500" />,
  };

  const buttonVariant = variant === 'danger' ? 'danger' : 'primary';

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="sm" showCloseButton={false}>
      <div className="flex flex-col items-center text-center p-2 space-y-3">
        <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-white/6 border border-transparent dark:border-white/10 flex items-center justify-center">
          {iconMap[variant]}
        </div>
        <h4 className="text-base font-bold text-slate-900 dark:text-[#e8ecf5] font-display">
          {title}
        </h4>
        <p className="text-xs text-slate-500 dark:text-[#94a3b8] leading-relaxed max-w-xs whitespace-pre-line">
          {message}
        </p>
        <div className="flex items-center gap-3 w-full pt-4">
          <Button
            variant="secondary"
            fullWidth
            onClick={onClose}
            disabled={isLoading}
          >
            {cancelLabel}
          </Button>
          <Button
            variant={buttonVariant}
            fullWidth
            onClick={onConfirm}
            isLoading={isLoading}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  );
};

// Prompt Dialog Component
export interface PromptDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (value: string) => void;
  title: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export const PromptDialog: React.FC<PromptDialogProps> = ({
  isOpen,
  onClose,
  onSubmit,
  title,
  message,
  defaultValue = '',
  placeholder = '',
  confirmLabel = 'Submit',
  cancelLabel = 'Cancel',
}) => {
  const [value, setValue] = React.useState(defaultValue);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      setValue(defaultValue);
      const t = window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 20);
      return () => window.clearTimeout(t);
    }
  }, [isOpen, defaultValue]);

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="sm" showCloseButton={false}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(value);
        }}
        className="flex flex-col p-2 space-y-3"
      >
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-500/12 border border-amber-200 dark:border-amber-400/30 flex items-center justify-center shrink-0">
            <HelpCircle className="w-5 h-5 text-amber-600 dark:text-amber-400" />
          </div>
          <div>
            <h4 className="text-sm font-bold text-slate-900 dark:text-[#e8ecf5] font-display">
              {title}
            </h4>
            {message && (
              <p className="text-xs text-slate-500 dark:text-[#94a3b8] mt-0.5 leading-snug">
                {message}
              </p>
            )}
          </div>
        </div>

        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={placeholder}
          className="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#111a2e]/85 px-3 py-2 text-xs text-slate-900 dark:text-[#e8ecf5] placeholder:text-slate-400 dark:placeholder:text-[#64748b] focus:outline-hidden focus:ring-2 focus:ring-[#d4af37]/50 focus:border-[#d4af37]/60"
        />

        <div className="flex items-center gap-2.5 pt-2">
          <Button type="button" variant="secondary" fullWidth onClick={onClose}>
            {cancelLabel}
          </Button>
          <Button type="submit" variant="primary" fullWidth>
            {confirmLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
};

// Imperative Dialog Context (replaces native window.confirm / window.prompt with dark-mode Esc/Enter dialogs)
interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'warning' | 'info';
}

interface PromptOptions {
  title?: string;
  message: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

interface DialogContextType {
  confirm: (options: ConfirmOptions | string) => Promise<boolean>;
  prompt: (options: PromptOptions | string, defaultValue?: string) => Promise<string | null>;
}

const DialogContext = React.createContext<DialogContextType | undefined>(undefined);

export const DialogProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [confirmState, setConfirmState] = React.useState<{
    options: ConfirmOptions;
    resolve: (ok: boolean) => void;
  } | null>(null);
  const [promptState, setPromptState] = React.useState<{
    options: PromptOptions;
    resolve: (val: string | null) => void;
  } | null>(null);

  const confirm = React.useCallback((options: ConfirmOptions | string) => {
    const normalized: ConfirmOptions =
      typeof options === 'string' ? { message: options, title: 'Confirm Action' } : options;
    return new Promise<boolean>((resolve) => {
      setConfirmState({ options: normalized, resolve });
    });
  }, []);

  const prompt = React.useCallback((options: PromptOptions | string, defaultValue?: string) => {
    const normalized: PromptOptions =
      typeof options === 'string'
        ? { title: 'Input Required', message: options, defaultValue: defaultValue ?? '' }
        : options;
    return new Promise<string | null>((resolve) => {
      setPromptState({ options: normalized, resolve });
    });
  }, []);

  return (
    <DialogContext.Provider value={{ confirm, prompt }}>
      {children}
      {confirmState && (
        <ConfirmDialog
          isOpen
          title={confirmState.options.title || 'Confirm Action'}
          message={confirmState.options.message}
          confirmLabel={confirmState.options.confirmLabel || 'Confirm'}
          cancelLabel={confirmState.options.cancelLabel || 'Cancel'}
          variant={confirmState.options.variant || 'warning'}
          onClose={() => {
            const res = confirmState.resolve;
            setConfirmState(null);
            res(false);
          }}
          onConfirm={() => {
            const res = confirmState.resolve;
            setConfirmState(null);
            res(true);
          }}
        />
      )}
      {promptState && (
        <PromptDialog
          isOpen
          title={promptState.options.title || 'Input Required'}
          message={promptState.options.message}
          defaultValue={promptState.options.defaultValue ?? ''}
          placeholder={promptState.options.placeholder}
          confirmLabel={promptState.options.confirmLabel || 'Submit'}
          cancelLabel={promptState.options.cancelLabel || 'Cancel'}
          onClose={() => {
            const res = promptState.resolve;
            setPromptState(null);
            res(null);
          }}
          onSubmit={(val) => {
            const res = promptState.resolve;
            setPromptState(null);
            res(val);
          }}
        />
      )}
    </DialogContext.Provider>
  );
};

export const useDialog = () => {
  const ctx = React.useContext(DialogContext);
  if (!ctx) {
    throw new Error('useDialog must be used within a DialogProvider');
  }
  return ctx;
};


// Desktop Side Drawer / Slide-over Panel
export interface DrawerProps {
  isOpen: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  subtitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: 'sm' | 'md' | 'lg' | 'xl';
}

export const Drawer: React.FC<DrawerProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  children,
  footer,
  width = 'md',
}) => {
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const widthMap = {
    sm: 'max-w-md',
    md: 'max-w-lg',
    lg: 'max-w-2xl',
    xl: 'max-w-4xl',
  };

  return (
    <div className="fixed inset-0 z-50 overflow-hidden animate-fadeIn">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-[#070b16]/68 backdrop-blur-xs transition-opacity"
        onClick={onClose}
      />

      <div className="fixed inset-y-0 right-0 flex pl-10 max-w-full">
        <div
          className={`
            w-screen ${widthMap[width]}
            bg-white/95 dark:bg-[#151f36]/94 backdrop-blur-xl
            border-l border-slate-200 dark:border-white/10 shadow-2xl
            flex flex-col h-full animate-slideInRight
          `}
        >
          {/* Header */}
          <div className="px-5 py-3.5 border-b border-slate-100 dark:border-white/8 flex items-center justify-between shrink-0 bg-white/70 dark:bg-[#111a2e]/55">
            <div>
              {title && (
                <h3 className="text-base font-bold text-slate-900 dark:text-[#e8ecf5] font-display">
                  {title}
                </h3>
              )}
              {subtitle && (
                <p className="text-xs text-slate-500 dark:text-[#94a3b8] mt-0.5">
                  {subtitle}
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={onClose}
              className="w-7.5 h-7.5 rounded-lg flex items-center justify-center text-slate-400 dark:text-[#94a3b8] hover:text-slate-700 dark:hover:text-[#e8ecf5] hover:bg-slate-100 dark:hover:bg-white/8 cursor-pointer transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Body */}
          <div className="p-5 overflow-y-auto flex-1 font-sans text-[13px] text-slate-700 dark:text-[#e8ecf5] scrollbar-thin">
            {children}
          </div>

          {/* Footer */}
          {footer && (
            <div className="px-5 py-3 border-t border-slate-100 dark:border-white/8 bg-slate-50/60 dark:bg-[#0f172b]/45 flex items-center justify-end gap-2.5 shrink-0">
              {footer}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
