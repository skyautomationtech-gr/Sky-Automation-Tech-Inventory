import React, { createContext, useContext, useState, useCallback, useMemo } from 'react';
import { CheckCircle2, AlertCircle, AlertTriangle, Info, X } from 'lucide-react';

export type ToastType = 'success' | 'error' | 'warning' | 'info';

export interface ToastItem {
  id: string;
  type: ToastType;
  title?: string;
  message: string;
  duration?: number;
  action?: {
    label: string;
    onClick: () => void;
  };
}

interface ToastContextType {
  toast: (options: Omit<ToastItem, 'id'>) => string;
  showToast: (message: string, type?: ToastType, title?: string) => string;
  success: (message: string, title?: string) => string;
  error: (message: string, title?: string) => string;
  warning: (message: string, title?: string) => string;
  info: (message: string, title?: string) => string;
  dismiss: (id: string) => void;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const addToast = useCallback((options: Omit<ToastItem, 'id'>) => {
    const id = Math.random().toString(36).substring(2, 9);
    const newToast: ToastItem = { ...options, id };

    setToasts((prev) => [...prev, newToast]);

    const duration = options.duration ?? 4000;
    if (duration > 0) {
      setTimeout(() => {
        dismiss(id);
      }, duration);
    }

    return id;
  }, [dismiss]);

  const showToast = useCallback(
    (message: string, type: ToastType = 'info', title?: string) => {
      return addToast({
        type,
        message,
        title,
        duration: type === 'error' ? 6000 : 4000,
      });
    },
    [addToast]
  );

  const success = useCallback((message: string, title?: string) => {
    return addToast({ type: 'success', message, title });
  }, [addToast]);

  const error = useCallback((message: string, title?: string) => {
    return addToast({ type: 'error', message, title, duration: 6000 });
  }, [addToast]);

  const warning = useCallback((message: string, title?: string) => {
    return addToast({ type: 'warning', message, title });
  }, [addToast]);

  const info = useCallback((message: string, title?: string) => {
    return addToast({ type: 'info', message, title });
  }, [addToast]);

  const contextValue = useMemo(
    () => ({ toast: addToast, showToast, success, error, warning, info, dismiss }),
    [addToast, showToast, success, error, warning, info, dismiss]
  );

  const iconMap: Record<ToastType, React.ReactNode> = {
    success: <CheckCircle2 className="w-4.5 h-4.5 text-[var(--color-success-text)] shrink-0" />,
    error: <AlertCircle className="w-4.5 h-4.5 text-[var(--color-danger-text)] shrink-0" />,
    warning: <AlertTriangle className="w-4.5 h-4.5 text-[var(--color-warning-text)] shrink-0" />,
    info: <Info className="w-4.5 h-4.5 text-[var(--color-info-text)] shrink-0" />,
  };

  const borderStyles: Record<ToastType, string> = {
    success: 'border-[var(--color-success-border)]',
    error: 'border-[var(--color-danger-border)]',
    warning: 'border-[var(--color-warning-border)]',
    info: 'border-[var(--color-info-border)]',
  };

  return (
    <ToastContext.Provider value={contextValue}>
      {children}
      {/* Toast Container Top-Right (Desktop) */}
      <div className="fixed top-4 right-4 z-[1070] flex flex-col gap-2 max-w-sm w-full pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`
              pointer-events-auto p-3.5 rounded-xl flex items-start gap-2.5
              sm-glass-card border
              ${borderStyles[t.type]}
              animate-slideInRight
            `}
          >
            {iconMap[t.type]}
            <div className="flex-1 min-w-0">
              {t.title && (
                <h5 className="text-xs font-bold text-[var(--color-text-primary)] font-sans">
                  {t.title}
                </h5>
              )}
              <p className="text-xs text-[var(--color-text-secondary)] font-sans leading-snug mt-0.5">
                {t.message}
              </p>
              {t.action && (
                <button
                  type="button"
                  onClick={() => {
                    t.action?.onClick();
                    dismiss(t.id);
                  }}
                  className="mt-1.5 text-xs font-bold text-[var(--color-gold-accent)] hover:text-[var(--color-gold-hover)] hover:underline cursor-pointer"
                >
                  {t.action.label}
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismiss(t.id)}
              className="p-1 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] rounded cursor-pointer shrink-0 transition-colors"
              title="Dismiss"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
};

export const useToast = () => {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return context;
};
