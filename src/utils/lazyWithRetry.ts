import React, { lazy, ComponentType, LazyExoticComponent, useState } from 'react';
import { RefreshCw, AlertTriangle, RotateCcw } from 'lucide-react';

const CHUNK_RETRY_PREFIX = 'sat_chunk_reload_v2_';
const LEGACY_CHUNK_RETRY_PREFIX = 'sat_chunk_reload_v1_';

export interface LazyWithRetryOptions {
  exportName?: string;
  compact?: boolean;
  label?: string;
}

export function isValidReactComponent(value: unknown): boolean {
  if (typeof value === 'function') return true;
  if (typeof value === 'object' && value !== null && '$$typeof' in value) return true;
  return false;
}

export function isChunkOrStaleExportError(error: unknown): boolean {
  const msg = String((error as any)?.message || error || '').toLowerCase();
  return (
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('importing a module script failed') ||
    msg.includes('chunkloaderror') ||
    msg.includes('loading chunk') ||
    msg.includes('mime type text/html') ||
    msg.includes('expected a javascript') ||
    msg.includes('stale or invalid module export') ||
    msg.includes('was not found') ||
    msg.includes('networkerror when attempting to fetch resource')
  );
}

export function extractModuleComponent<T extends ComponentType<any>>(
  mod: any,
  exportName?: string
): T | null {
  if (!mod || (typeof mod !== 'object' && typeof mod !== 'function')) {
    return null;
  }

  if (exportName && exportName in mod && isValidReactComponent(mod[exportName])) {
    return mod[exportName] as T;
  }

  if ('default' in mod) {
    const def = mod.default;
    if (isValidReactComponent(def)) {
      return def as T;
    }
    // Unwrap one extra default layer if a CJS/ESM interop bridge double-wrapped it
    if (def && typeof def === 'object' && 'default' in def && isValidReactComponent(def.default)) {
      return def.default as T;
    }
    // Fallback if named export matches component when default was stripped
    if (exportName && def && typeof def === 'object' && exportName in def && isValidReactComponent(def[exportName])) {
      return def[exportName] as T;
    }
  }

  if (!exportName && isValidReactComponent(mod)) {
    return mod as T;
  }

  return null;
}

/**
 * Deletes stale Workbox / lazy-chunk caches (preserving Auth, Firestore IDB, and user prefs)
 * and asks any waiting Service Worker to activate so the next reload fetches fresh chunks.
 */
export async function clearStaleAssetCachesAndUpdateSW(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter(
            (key) =>
              key.includes('sat-erp-shell') ||
              key.includes('workbox') ||
              key.includes('app-lazy-chunks')
          )
          .map((key) => caches.delete(key).catch(() => false))
      );
    }
  } catch {
    // ignore Cache API errors
  }

  try {
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      for (const reg of registrations) {
        try {
          if (reg.waiting) {
            reg.waiting.postMessage({ type: 'SKIP_WAITING' });
          } else {
            await reg.update();
            if (reg.waiting) {
              reg.waiting.postMessage({ type: 'SKIP_WAITING' });
            }
          }
        } catch {
          // ignore per-registration update error
        }
      }
    }
  } catch {
    // ignore SW errors
  }
}

export async function clearAssetCacheAndHardReload(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    // Clear only chunk-reload guard flags (preserve auth/session state where possible)
    const toRemove: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i);
      if (k && (k.startsWith(CHUNK_RETRY_PREFIX) || k.startsWith(LEGACY_CHUNK_RETRY_PREFIX))) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => window.sessionStorage.removeItem(k));
  } catch {
    // ignore storage errors
  }

  await clearStaleAssetCachesAndUpdateSW();

  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
    }
  } catch {
    // ignore unregister errors
  }

  try {
    const url = new URL(window.location.href);
    url.searchParams.set('v', String(Date.now()));
    window.location.replace(url.toString());
  } catch {
    window.location.reload();
  }
}

function getRetryFlag(storageKey: string): boolean {
  try {
    return window.sessionStorage.getItem(storageKey) === 'true';
  } catch {
    return false;
  }
}

function setRetryFlag(storageKey: string): void {
  try {
    window.sessionStorage.setItem(storageKey, 'true');
  } catch {
    // ignore storage errors
  }
}

function clearRetryFlag(storageKey: string): void {
  try {
    window.sessionStorage.removeItem(storageKey);
  } catch {
    // ignore storage errors
  }
}

async function importWithBust<T extends ComponentType<any>>(
  importFn: () => Promise<any>,
  modulePathOrLabel: string,
  label: string,
  exportName?: string
): Promise<{ default: T }> {
  const tryExtract = (mod: any): T => {
    const resolved = extractModuleComponent<T>(mod, exportName);
    if (!resolved) {
      throw new Error(
        `Stale or invalid module export for "${label}" (expected ${exportName || 'default'} component, received ${String(mod?.default ?? mod)}).`
      );
    }
    return resolved;
  };

  try {
    const mod = await importFn();
    return { default: tryExtract(mod) };
  } catch (firstErr) {
    // Wait briefly for transient network hiccup or dev server rebuild before retrying
    await new Promise((resolve) => setTimeout(resolve, 250));

    // In Vite dev mode, bypass browser's failed ESM module map cache with a query timestamp
    const isDev = Boolean((import.meta as any)?.env?.DEV);
    if (isDev && modulePathOrLabel.startsWith('src/')) {
      try {
        const bustedUrl = `/${modulePathOrLabel}?retry=${Date.now()}`;
        const freshMod = await import(/* @vite-ignore */ bustedUrl);
        const resolved = extractModuleComponent<T>(freshMod, exportName);
        if (resolved) {
          return { default: resolved };
        }
      } catch {
        // Fall through to primary loader retry
      }
    }

    const retryMod = await importFn();
    try {
      return { default: tryExtract(retryMod) };
    } catch {
      throw firstErr instanceof Error ? firstErr : new Error(String(firstErr));
    }
  }
}

/**
 * Single resilient React.lazy wrapper used across all route/modal chunks:
 * 1. Validates the resolved export is an actual React component (supports function, class, memo, forwardRef, and double-wrapped default).
 * 2. Retries transient import failures (with Vite dev ESM cache-busting).
 * 3. On stale chunk / invalid export, updates any waiting SW + clears stale asset caches and reloads ONCE automatically.
 * 4. If recovery still cannot fetch the module (e.g. offline), renders an inline recovery card with working in-place Retry & Clear Cache buttons instead of permanently poisoning React.lazy.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  importFn: () => Promise<any>,
  modulePathOrLabel: string = 'View',
  options?: LazyWithRetryOptions
): LazyExoticComponent<T> {
  const label = options?.label || modulePathOrLabel;
  const exportName = options?.exportName;
  const compact = Boolean(options?.compact);

  return lazy(async () => {
    const storageKey = `${CHUNK_RETRY_PREFIX}${label.replace(/[^a-zA-Z0-9]/g, '_')}`;
    const hasReloaded = getRetryFlag(storageKey);

    try {
      const result = await importWithBust<T>(importFn, modulePathOrLabel, label, exportName);
      clearRetryFlag(storageKey);
      return result;
    } catch (error: any) {
      if (isChunkOrStaleExportError(error) && !hasReloaded && typeof window !== 'undefined') {
        setRetryFlag(storageKey);
        console.warn(
          `[Auto-Recovery] Detected stale chunk failure for "${label}". Clearing stale asset caches & reloading...`
        );
        await clearStaleAssetCachesAndUpdateSW();
        try {
          const url = new URL(window.location.href);
          url.searchParams.set('v', String(Date.now()));
          window.location.replace(url.toString());
        } catch {
          window.location.reload();
        }
        return new Promise<{ default: T }>(() => {});
      }

      const initialError =
        error instanceof Error ? error.message : String(error || `Failed to load ${label}`);

      const InlineChunkRecovery: React.FC<any> = (componentProps) => {
        const [LoadedComp, setLoadedComp] = useState<T | null>(null);
        const [retrying, setRetrying] = useState(false);
        const [clearing, setClearing] = useState(false);
        const [errMsg, setErrMsg] = useState(initialError);

        if (LoadedComp) {
          return React.createElement(LoadedComp, componentProps);
        }

        const handleRetry = async () => {
          setRetrying(true);
          try {
            clearRetryFlag(storageKey);
            await clearStaleAssetCachesAndUpdateSW();
            const res = await importWithBust<T>(importFn, modulePathOrLabel, label, exportName);
            setLoadedComp(() => res.default);
          } catch (retryErr: any) {
            setErrMsg(
              retryErr instanceof Error
                ? retryErr.message
                : String(retryErr || `Failed to load ${label}`)
            );
          } finally {
            setRetrying(false);
          }
        };

        const handleClearReload = async () => {
          setClearing(true);
          await clearAssetCacheAndHardReload();
        };

        if (compact) {
          return React.createElement(
            'div',
            {
              className:
                'p-3 m-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-left space-y-2',
            },
            React.createElement(
              'div',
              { className: 'flex items-start gap-2' },
              React.createElement(AlertTriangle, {
                size: 15,
                className: 'text-amber-600 dark:text-amber-400 shrink-0 mt-0.5',
              }),
              React.createElement(
                'div',
                { className: 'min-w-0 flex-1' },
                React.createElement(
                  'p',
                  { className: 'text-xs font-bold text-slate-900 dark:text-white truncate' },
                  `Failed to load ${label}`
                ),
                React.createElement(
                  'p',
                  { className: 'text-[11px] text-rose-700 dark:text-rose-300 break-words mt-0.5' },
                  errMsg
                )
              )
            ),
            React.createElement(
              'div',
              { className: 'flex items-center gap-2 flex-wrap' },
              React.createElement(
                'button',
                {
                  type: 'button',
                  onClick: handleRetry,
                  disabled: retrying || clearing,
                  className:
                    'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-50',
                },
                React.createElement(RefreshCw, {
                  size: 12,
                  className: retrying ? 'animate-spin' : '',
                }),
                retrying ? 'Retrying...' : 'Retry'
              ),
              React.createElement(
                'button',
                {
                  type: 'button',
                  onClick: handleClearReload,
                  disabled: clearing,
                  className:
                    'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium cursor-pointer disabled:opacity-50',
                },
                React.createElement(RotateCcw, { size: 12 }),
                clearing ? 'Clearing...' : 'Refresh App'
              )
            )
          );
        }

        return React.createElement(
          'div',
          {
            className:
              'min-h-[280px] p-6 sm:p-8 flex flex-col items-center justify-center text-center bg-white dark:bg-slate-900 rounded-3xl border border-amber-200 dark:border-amber-900/50 shadow-sm m-2 sm:m-4',
          },
          React.createElement(
            'div',
            {
              className:
                'w-12 h-12 rounded-2xl bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center mb-3 border border-amber-200 dark:border-amber-800/60',
            },
            React.createElement(AlertTriangle, { size: 24 })
          ),
          React.createElement(
            'h2',
            { className: 'text-lg font-bold text-slate-900 dark:text-white mb-1' },
            `${label} needs a refresh`
          ),
          React.createElement(
            'p',
            { className: 'text-sm text-slate-600 dark:text-slate-300 max-w-md mb-4' },
            'A newer version of the app may be available, or a cached file is outdated. Click Refresh App to load the latest version.'
          ),
          React.createElement(
            'p',
            {
              className:
                'text-xs font-mono text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 mb-5 max-w-lg break-words',
            },
            errMsg
          ),
          React.createElement(
            'div',
            { className: 'flex flex-wrap items-center justify-center gap-3' },
            React.createElement(
              'button',
              {
                type: 'button',
                onClick: handleClearReload,
                disabled: clearing || retrying,
                className:
                  'inline-flex items-center gap-2 px-5 py-2.5 bg-slate-900 hover:bg-slate-800 dark:bg-amber-400 dark:hover:bg-amber-300 dark:text-slate-950 text-white text-sm font-semibold rounded-xl shadow-xs transition-colors cursor-pointer disabled:opacity-50',
              },
              React.createElement(RotateCcw, { size: 15 }),
              clearing ? 'Clearing Cache...' : 'Clear Cache & Reload'
            ),
            React.createElement(
              'button',
              {
                type: 'button',
                onClick: handleRetry,
                disabled: retrying || clearing,
                className:
                  'inline-flex items-center gap-2 px-4 py-2.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-sm font-semibold rounded-xl transition-colors cursor-pointer disabled:opacity-50',
              },
              React.createElement(RefreshCw, {
                size: 15,
                className: retrying ? 'animate-spin' : '',
              }),
              retrying ? 'Retrying...' : 'Retry'
            )
          )
        );
      };

      return { default: InlineChunkRecovery as unknown as T };
    }
  });
}

export function initPreloadErrorRecovery(): void {
  if (typeof window === 'undefined') return;

  window.addEventListener('vite:preloadError', (event: any) => {
    event.preventDefault();
    const storageKey = `${CHUNK_RETRY_PREFIX}global_preload`;
    if (!getRetryFlag(storageKey)) {
      setRetryFlag(storageKey);
      console.warn('[Auto-Recovery] vite:preloadError caught. Clearing stale caches & reloading...');
      void clearStaleAssetCachesAndUpdateSW().finally(() => {
        try {
          const url = new URL(window.location.href);
          url.searchParams.set('v', String(Date.now()));
          window.location.replace(url.toString());
        } catch {
          window.location.reload();
        }
      });
    }
  });
}

interface ChunkErrorFallbackProps {
  error?: Error | null;
  onRetry?: () => void;
}

export const ChunkErrorFallback: React.FC<ChunkErrorFallbackProps> = ({ onRetry }) => {
  const [clearing, setClearing] = useState(false);

  const handleClearCacheAndReload = async () => {
    setClearing(true);
    await clearAssetCacheAndHardReload();
  };

  return React.createElement(
    'div',
    { className: 'flex flex-col items-center justify-center min-h-[50vh] p-6 text-center' },
    React.createElement(
      'div',
      {
        className:
          'w-16 h-16 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-600 dark:text-amber-400 flex items-center justify-center mb-4',
      },
      React.createElement(AlertTriangle, { size: 32 })
    ),
    React.createElement(
      'h3',
      { className: 'text-xl font-bold text-slate-900 dark:text-white mb-2' },
      'New Version Available / Cached Asset Outdated'
    ),
    React.createElement(
      'p',
      { className: 'text-sm text-slate-600 dark:text-slate-300 max-w-md mb-6' },
      'The application was updated on the server. Your browser loaded an older cached script or chunk that is no longer available.'
    ),
    React.createElement(
      'div',
      { className: 'flex items-center gap-3' },
      React.createElement(
        'button',
        {
          type: 'button',
          onClick: () => {
            if (onRetry) onRetry();
            else window.location.reload();
          },
          className:
            'inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs transition-colors cursor-pointer shadow-md',
        },
        React.createElement(RefreshCw, { size: 15 }),
        'Reload App'
      ),
      React.createElement(
        'button',
        {
          type: 'button',
          disabled: clearing,
          onClick: handleClearCacheAndReload,
          className:
            'inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 font-semibold text-xs transition-colors cursor-pointer',
        },
        clearing ? 'Clearing...' : 'Clear Cache & Reload'
      )
    )
  );
};
