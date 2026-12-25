import React, { ReactNode } from 'react';
import { AlertTriangle, RefreshCw, Home, RotateCcw } from 'lucide-react';
import {
  clearAssetCacheAndHardReload,
  isChunkOrStaleExportError,
} from '../utils/lazyWithRetry';

interface Props {
  children: ReactNode;
  fallbackTitle?: string;
  modulePath?: string;
  compact?: boolean;
  onReset?: () => void;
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

  handleHardRefresh = () => {
    void clearAssetCacheAndHardReload();
  };

  render() {
    if (this.state.hasError) {
      const isStaleChunk = isChunkOrStaleExportError(this.state.error);
      if (this.props.compact) {
        return (
          <div className="p-3 m-2 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 space-y-2 text-left">
            <div className="flex items-start gap-2">
              <AlertTriangle size={15} className="text-red-500 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                  {this.props.fallbackTitle || 'Section failed to render'}
                </p>
                {this.props.modulePath && (
                  <p className="text-[11px] font-mono text-slate-600 dark:text-slate-300 break-all mt-0.5">
                    {this.props.modulePath}
                  </p>
                )}
                {this.state.error?.message && (
                  <p className="text-[11px] text-red-700 dark:text-red-300 break-words mt-0.5">
                    {this.state.error.message}
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={this.handleReset}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 dark:bg-amber-400 dark:text-slate-950 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                <RefreshCw size={12} />
                {isStaleChunk ? 'Refresh App' : 'Retry'}
              </button>
              <button
                type="button"
                onClick={this.handleHardRefresh}
                className="flex items-center gap-1 px-2.5 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium rounded-lg cursor-pointer"
              >
                Reload
              </button>
            </div>
          </div>
        );
      }

      return (
        <div className="min-h-[300px] p-8 flex flex-col items-center justify-center text-center bg-white dark:bg-slate-900 rounded-3xl border border-red-100 dark:border-red-900/40 shadow-sm m-4">
          <div className="w-14 h-14 bg-red-50 dark:bg-red-950/50 text-red-500 rounded-2xl flex items-center justify-center mb-4">
            <AlertTriangle size={28} />
          </div>
          <h2 className="text-xl font-bold text-slate-800 dark:text-slate-100 mb-2">
            {this.props.fallbackTitle || 'Something went wrong in this section'}
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mb-4">
            {isStaleChunk
              ? 'An updated version of the app was deployed or a cached page chunk is outdated. Clear Cache & Reload to load the latest files.'
              : 'An unexpected error occurred while loading this view. You can reload the section or navigate back safely.'}
          </p>
          {this.props.modulePath && (
            <p className="text-xs font-mono bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 mb-3 max-w-lg break-all">
              File: {this.props.modulePath}
            </p>
          )}
          {this.state.error?.message && (
            <p className="text-xs font-mono bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 mb-6 max-w-lg break-words">
              {this.state.error.message}
            </p>
          )}
          <div className="flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={this.handleReset}
              className="flex items-center gap-2 px-5 py-2.5 bg-slate-900 hover:bg-slate-800 dark:bg-amber-400 dark:hover:bg-amber-300 dark:text-slate-950 text-white text-sm font-semibold rounded-xl shadow-xs transition-colors cursor-pointer"
            >
              {isStaleChunk ? <RotateCcw size={16} /> : <RefreshCw size={16} />}
              {isStaleChunk ? 'Clear Cache & Reload' : 'Retry'}
            </button>
            <button
              type="button"
              onClick={this.handleHardRefresh}
              className="flex items-center gap-2 px-5 py-2.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-sm font-semibold rounded-xl transition-colors cursor-pointer"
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
