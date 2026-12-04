import React, { ComponentType, useState } from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';

export interface LazyWithRetryOptions {
  exportName?: string;
  compact?: boolean;
  label?: string;
}

function extractModuleComponent<T extends ComponentType<any>>(
  mod: any,
  exportName?: string
): T | null {
  if (!mod) return null;
  if (exportName && mod[exportName]) {
    return mod[exportName] as T;
  }
  if (mod.default) {
    return mod.default as T;
  }
  return null;
}

async function importWithBust<T extends ComponentType<any>>(
  loader: () => Promise<any>,
  modulePath: string,
  exportName?: string
): Promise<{ default: T }> {
  try {
    const mod = await loader();
    const resolved = extractModuleComponent<T>(mod, exportName);
    if (!resolved) {
      throw new Error(
        `Module "${modulePath}" loaded, but export "${exportName || 'default'}" was not found.`
      );
    }
    return { default: resolved };
  } catch (firstErr) {
    // Wait briefly for transient network or dev server rebuild/restart before retry
    await new Promise((resolve) => setTimeout(resolve, 250));

    // In Vite dev mode, bypass browser's failed ESM module map cache with a query timestamp
    if (import.meta.env.DEV && modulePath.startsWith('src/')) {
      try {
        const bustedUrl = `/${modulePath}?retry=${Date.now()}`;
        const freshMod = await import(/* @vite-ignore */ bustedUrl);
        const resolved = extractModuleComponent<T>(freshMod, exportName);
        if (resolved) {
          return { default: resolved };
        }
      } catch {
        // Fall through to primary loader retry so original error context is preserved
      }
    }

    const retryMod = await loader();
    const resolved = extractModuleComponent<T>(retryMod, exportName);
    if (!resolved) {
      throw firstErr instanceof Error ? firstErr : new Error(String(firstErr));
    }
    return { default: resolved };
  }
}

/**
 * Resilient React.lazy wrapper that:
 * 1. Automatically retries failed dynamic module fetches (with Vite dev cache-busting).
 * 2. Never crashes the outer Application Root ErrorBoundary on chunk load failure.
 * 3. Renders an inline error state naming the exact file path and a Retry button that reloads the chunk in-place.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  loader: () => Promise<any>,
  modulePath: string,
  options?: LazyWithRetryOptions
): React.LazyExoticComponent<T> {
  const { exportName, compact = false, label } = options || {};

  return React.lazy(async () => {
    try {
      return await importWithBust<T>(loader, modulePath, exportName);
    } catch (err: any) {
      const initialError =
        err instanceof Error ? err.message : String(err || 'Failed to load module chunk');

      const ChunkLoadFallback: React.FC<any> = (componentProps) => {
        const [LoadedComp, setLoadedComp] = useState<T | null>(null);
        const [retrying, setRetrying] = useState(false);
        const [errorMsg, setErrorMsg] = useState(initialError);

        if (LoadedComp) {
          const Resolved = LoadedComp;
          return <Resolved {...componentProps} />;
        }

        const handleRetry = async () => {
          setRetrying(true);
          try {
            const res = await importWithBust<T>(loader, modulePath, exportName);
            setLoadedComp(() => res.default);
          } catch (retryErr: any) {
            setErrorMsg(
              retryErr instanceof Error
                ? retryErr.message
                : String(retryErr || 'Failed to load module chunk')
            );
          } finally {
            setRetrying(false);
          }
        };

        if (compact) {
          return (
            <div className="p-3 m-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-left space-y-2">
              <div className="flex items-start gap-2">
                <AlertTriangle size={15} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                    Failed to load {label || 'module'}
                  </p>
                  <p className="text-[11px] font-mono text-slate-600 dark:text-slate-300 break-all mt-0.5">
                    {modulePath}
                  </p>
                  <p className="text-[11px] text-rose-700 dark:text-rose-300 break-words mt-1">
                    {errorMsg}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleRetry}
                  disabled={retrying}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw size={12} className={retrying ? 'animate-spin' : ''} />
                  {retrying ? 'Retrying...' : 'Retry'}
                </button>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium cursor-pointer"
                >
                  <RotateCcw size={12} />
                  Reload
                </button>
              </div>
            </div>
          );
        }

        return (
          <div className="min-h-[280px] p-6 sm:p-8 flex flex-col items-center justify-center text-center bg-white dark:bg-slate-900 rounded-3xl border border-amber-200 dark:border-amber-900/50 shadow-sm m-2 sm:m-4">
            <div className="w-12 h-12 rounded-2xl bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center mb-3 border border-amber-200 dark:border-amber-800/60">
              <AlertTriangle size={24} />
            </div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white mb-1">
              Unable to Load {label || 'Module'}
            </h2>
            <p className="text-xs font-mono text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 mb-3 break-all">
              File: {modulePath}
              {exportName ? ` (${exportName})` : ''}
            </p>
            <p className="text-xs text-rose-700 dark:text-rose-300 max-w-lg break-words mb-5">
              {errorMsg}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={handleRetry}
                disabled={retrying}
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-slate-900 hover:bg-slate-800 dark:bg-amber-400 dark:hover:bg-amber-300 dark:text-slate-950 text-white text-sm font-semibold rounded-xl shadow-xs transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw size={15} className={retrying ? 'animate-spin' : ''} />
                {retrying ? 'Retrying Module...' : 'Retry'}
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-2 px-4 py-2.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-sm font-semibold rounded-xl transition-colors cursor-pointer"
              >
                <RotateCcw size={15} />
                Reload Page
              </button>
            </div>
          </div>
        );
      };

      return { default: ChunkLoadFallback as unknown as T };
    }
  });
}
