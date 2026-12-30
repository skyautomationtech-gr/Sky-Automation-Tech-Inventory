import React, { ReactNode } from 'react';
import { AlertTriangle, RefreshCw, Home, RotateCcw, X } from 'lucide-react';
import {
  CHUNK_FALLBACK_MESSAGE,
  CHUNK_RETRY_BUTTON_LABEL,
  clearAssetCacheAndHardReload,
  isChunkOrStaleExportError,
} from '../utils/lazyWithRetry';

interface Props {
  children: ReactNode;
  fallbackTitle?: string;
  modulePath?: string;
  compact?: boolean;
  onReset?: () => void;
  onClose?: () => void;
  overlayFallback?: boolean;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends (React.Component as any) {
  state: State = {
    hasError: false,
    error: null,
  };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: any) {
    console.error('ErrorBoundary caught an error:', error, errorInfo);
  }

  handleReset = () => {
    const err = this.state.error;
    if (isChunkOrStaleExportError(err)) {
      void clearAssetCacheAndHardReload();
      return;
    }
    this.setState({ hasError: false, error: null });
    if (this.props.onReset) {
      this.props.onReset();
    }
  };

  handleClose = () => {
    this.setState({ hasError: false, error: null });
    if (this.props.onClose) {
      this.props.onClose();
    } else if (this.props.onReset) {
      this.props.onReset();
    }
  };

  handleHardRefresh = () => {
    void clearAssetCacheAndHardReload();
  };

  render() {
    if (this.state.hasError) {
      const isStaleChunk = isChunkOrStaleExportError(this.state.error);
      if (this.props.overlayFallback) {
        return (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-[var(--color-overlay)] backdrop-blur-xs"
            onClick={this.handleClose}
          >
            <div
              className="sm-glass-card w-full max-w-md rounded-2xl border border-[var(--color-danger-border)] bg-[var(--color-surface-card)] p-5 shadow-2xl space-y-3 text-left"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] flex items-center justify-center shrink-0">
                  <AlertTriangle size={18} className="text-[var(--color-danger-text)]" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-[var(--color-text-primary)]">
                    {isStaleChunk
                      ? CHUNK_FALLBACK_MESSAGE
                      : this.props.fallbackTitle || 'দুঃখিত, এই অংশটি দেখানো যায়নি'}
                  </p>
                  {!isStaleChunk && this.state.error?.message && (
                    <p className="text-xs text-[var(--color-danger-text)] break-words mt-1">
                      {this.state.error.message}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={this.handleClose}
                  aria-label="বন্ধ করুন"
                  className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] cursor-pointer shrink-0"
                >
                  <X size={16} />
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={this.handleClose}
                  className="cs-btn-secondary !min-h-8 !py-1.5 !px-3 !text-xs"
                >
                  বন্ধ করুন
                </button>
                <button
                  type="button"
                  onClick={this.handleReset}
                  className="cs-btn-primary !min-h-8 !py-1.5 !px-3 !text-xs"
                >
                  <RefreshCw size={12} />
                  {CHUNK_RETRY_BUTTON_LABEL}
                </button>
              </div>
            </div>
          </div>
        );
      }

      if (this.props.compact) {
        return (
          <div className="p-3 m-2 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] space-y-2 text-left">
            <div className="flex items-start gap-2">
              <AlertTriangle size={15} className="text-[var(--color-danger-text)] shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-[var(--color-text-primary)] truncate">
                  {this.props.fallbackTitle || 'Section failed to render'}
                </p>
                {this.props.modulePath && (
                  <p className="text-[11px] font-mono text-[var(--color-text-secondary)] break-all mt-0.5">
                    {this.props.modulePath}
                  </p>
                )}
                {this.state.error?.message && (
                  <p className="text-[11px] text-[var(--color-danger-text)] break-words mt-0.5">
                    {this.state.error.message}
                  </p>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={this.handleReset}
                className="cs-btn-primary !min-h-8 !py-1 !px-3"
              >
                <RefreshCw size={12} />
                {isStaleChunk ? 'Refresh App' : 'Retry'}
              </button>
              {this.props.onClose && (
                <button
                  type="button"
                  onClick={this.handleClose}
                  className="cs-btn-secondary !min-h-8 !py-1 !px-2.5"
                >
                  বন্ধ করুন
                </button>
              )}
              <button
                type="button"
                onClick={this.handleHardRefresh}
                className="cs-btn-secondary !min-h-8 !py-1 !px-2.5"
              >
                Reload
              </button>
            </div>
          </div>
        );
      }

      if (isStaleChunk) {
        return (
          <div className="min-h-[240px] p-4 sm:p-6 flex items-center justify-center">
            <div className="sm-glass-card w-full max-w-sm p-6 rounded-2xl border border-[var(--color-warning-border)] text-center space-y-4">
              <div className="w-11 h-11 mx-auto rounded-xl bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] flex items-center justify-center">
                <AlertTriangle size={22} />
              </div>
              <p className="text-sm font-semibold text-[var(--color-text-primary)] leading-relaxed">
                {CHUNK_FALLBACK_MESSAGE}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="cs-btn-primary !px-4 !py-2 !text-xs !rounded-xl"
                >
                  <RefreshCw size={14} />
                  {CHUNK_RETRY_BUTTON_LABEL}
                </button>
                <button
                  type="button"
                  onClick={this.handleHardRefresh}
                  className="cs-btn-secondary !px-3.5 !py-2 !text-xs !rounded-xl"
                >
                  <RotateCcw size={13} />
                  ক্যাশ রিফ্রেশ
                </button>
              </div>
            </div>
          </div>
        );
      }

      return (
        <div className="min-h-[300px] p-8 flex flex-col items-center justify-center text-center sm-glass-card rounded-3xl border border-[var(--color-danger-border)] m-4">
          <div className="w-14 h-14 bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] rounded-2xl flex items-center justify-center mb-4">
            <AlertTriangle size={28} />
          </div>
          <h2 className="text-xl font-bold text-[var(--color-text-primary)] mb-2">
            {this.props.fallbackTitle || 'Something went wrong in this section'}
          </h2>
          <p className="text-sm text-[var(--color-text-secondary)] max-w-md mb-4">
            An unexpected error occurred while loading this view. You can reload the section or navigate back safely.
          </p>
          {this.props.modulePath && (
            <p className="text-xs font-mono cs-sub-surface text-[var(--color-text-secondary)] px-3 py-1 rounded-lg mb-3 max-w-lg break-all">
              File: {this.props.modulePath}
            </p>
          )}
          {this.state.error?.message && (
            <p className="text-xs font-mono cs-sub-surface text-[var(--color-danger-text)] px-3 py-1.5 rounded-lg mb-6 max-w-lg break-words">
              {this.state.error.message}
            </p>
          )}
          <div className="flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={this.handleReset}
              className="cs-btn-primary !px-5 !py-2.5 !text-sm !rounded-xl"
            >
              <RefreshCw size={16} />
              Retry
            </button>
            <button
              type="button"
              onClick={this.handleHardRefresh}
              className="cs-btn-secondary !px-5 !py-2.5 !text-sm !rounded-xl"
            >
              <Home size={16} />
              Reload Page
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
