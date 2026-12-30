import React, { lazy, ComponentType, LazyExoticComponent, useState } from 'react';
import { RefreshCw, AlertTriangle, RotateCcw } from 'lucide-react';

const CHUNK_RETRY_PREFIX = 'sat_chunk_reload_v2_';
const LEGACY_CHUNK_RETRY_PREFIX = 'sat_chunk_reload_v1_';
const SESSION_AUTO_RELOAD_KEY = 'sat_chunk_auto_reloaded_once';
export const CHUNK_FALLBACK_MESSAGE = 'পেজটি লোড করা যায়নি — ইন্টারনেট বা নতুন ভার্সন হতে পারে';
export const CHUNK_RETRY_BUTTON_LABEL = 'আবার চেষ্টা করুন';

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
    msg.includes('failed to load module script') ||
    msg.includes('load failed') ||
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
      if (
        k &&
        (k.startsWith(CHUNK_RETRY_PREFIX) ||
          k.startsWith(LEGACY_CHUNK_RETRY_PREFIX) ||
          k === SESSION_AUTO_RELOAD_KEY)
      ) {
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
    const isOffline =
      typeof navigator !== 'undefined' && navigator.onLine === false;
    const hasAutoReloadedSession = getRetryFlag(SESSION_AUTO_RELOAD_KEY);

    try {
      const result = await importWithBust<T>(importFn, modulePathOrLabel, label, exportName);
      clearRetryFlag(`${CHUNK_RETRY_PREFIX}${label.replace(/[^a-zA-Z0-9]/g, '_')}`);
      return result;
    } catch (error: any) {
      // Auto-reload at most ONCE per session on stale-chunk errors when online (no infinite loops)
      if (
        isChunkOrStaleExportError(error) &&
        !isOffline &&
        !hasAutoReloadedSession &&
        typeof window !== 'undefined'
      ) {
        setRetryFlag(SESSION_AUTO_RELOAD_KEY);
        console.warn(
          `[Auto-Recovery] Detected stale chunk failure for "${label}". Clearing stale asset caches & reloading once...`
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

      const InlineChunkRecovery: React.FC<any> = () => {
        const [retrying, setRetrying] = useState(false);
        const [clearing, setClearing] = useState(false);

        const handleReload = () => {
          setRetrying(true);
          window.location.reload();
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
                'sm-glass-card p-3 m-2 rounded-xl border border-[var(--color-warning-border)] text-left space-y-2',
            },
            React.createElement(
              'div',
              { className: 'flex items-start gap-2' },
              React.createElement(AlertTriangle, {
                size: 15,
                className: 'text-[var(--color-warning-text)] shrink-0 mt-0.5',
              }),
              React.createElement(
                'p',
                { className: 'text-xs font-semibold text-[var(--color-text-primary)] leading-snug min-w-0 flex-1' },
                CHUNK_FALLBACK_MESSAGE
              )
            ),
            React.createElement(
              'div',
              { className: 'flex items-center gap-2 flex-wrap' },
              React.createElement(
                'button',
                {
                  type: 'button',
                  onClick: handleReload,
                  disabled: retrying || clearing,
                  className: 'cs-btn-primary !min-h-8 !py-1 !px-3 !text-xs',
                },
                React.createElement(RefreshCw, {
                  size: 12,
                  className: retrying ? 'animate-spin' : '',
                }),
                CHUNK_RETRY_BUTTON_LABEL
              )
            )
          );
        }

        return React.createElement(
          'div',
          {
            className: 'min-h-[240px] p-4 sm:p-6 flex items-center justify-center',
          },
          React.createElement(
            'div',
            {
              className:
                'sm-glass-card w-full max-w-sm p-6 rounded-2xl border border-[var(--color-warning-border)] text-center space-y-4',
            },
            React.createElement(
              'div',
              {
                className:
                  'w-11 h-11 mx-auto rounded-xl bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] flex items-center justify-center border border-[var(--color-warning-border)]',
              },
              React.createElement(AlertTriangle, { size: 22 })
            ),
            React.createElement(
              'p',
              { className: 'text-sm font-semibold text-[var(--color-text-primary)] leading-relaxed' },
              CHUNK_FALLBACK_MESSAGE
            ),
            React.createElement(
              'div',
              { className: 'flex flex-wrap items-center justify-center gap-2' },
              React.createElement(
                'button',
                {
                  type: 'button',
                  onClick: handleReload,
                  disabled: retrying || clearing,
                  className: 'cs-btn-primary !px-4 !py-2 !text-xs !rounded-xl',
                },
                React.createElement(RefreshCw, {
                  size: 14,
                  className: retrying ? 'animate-spin' : '',
                }),
                CHUNK_RETRY_BUTTON_LABEL
              ),
              React.createElement(
                'button',
                {
                  type: 'button',
                  onClick: handleClearReload,
                  disabled: clearing || retrying,
                  className: 'cs-btn-secondary !px-3.5 !py-2 !text-xs !rounded-xl',
                },
                React.createElement(RotateCcw, { size: 13 }),
                clearing ? 'ক্যাশ পরিষ্কার হচ্ছে...' : 'ক্যাশ রিফ্রেশ'
              )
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
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (!isOffline && !getRetryFlag(SESSION_AUTO_RELOAD_KEY)) {
      setRetryFlag(SESSION_AUTO_RELOAD_KEY);
      console.warn('[Auto-Recovery] vite:preloadError caught. Clearing stale caches & reloading once...');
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
    { className: 'flex items-center justify-center min-h-[40vh] p-4' },
    React.createElement(
      'div',
      {
        className:
          'sm-glass-card w-full max-w-sm p-6 rounded-2xl border border-[var(--color-warning-border)] text-center space-y-4',
      },
      React.createElement(
        'div',
        {
          className:
            'w-11 h-11 mx-auto rounded-xl bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] text-[var(--color-warning-text)] flex items-center justify-center',
        },
        React.createElement(AlertTriangle, { size: 22 })
      ),
      React.createElement(
        'p',
        { className: 'text-sm font-semibold text-[var(--color-text-primary)] leading-relaxed' },
        CHUNK_FALLBACK_MESSAGE
      ),
      React.createElement(
        'div',
        { className: 'flex flex-wrap items-center justify-center gap-2' },
        React.createElement(
          'button',
          {
            type: 'button',
            onClick: () => {
              if (onRetry) onRetry();
              else window.location.reload();
            },
            className: 'cs-btn-primary !px-4 !py-2 !text-xs !rounded-xl',
          },
          React.createElement(RefreshCw, { size: 14 }),
          CHUNK_RETRY_BUTTON_LABEL
        ),
        React.createElement(
          'button',
          {
            type: 'button',
            disabled: clearing,
            onClick: handleClearCacheAndReload,
            className: 'cs-btn-secondary !px-3.5 !py-2 !text-xs !rounded-xl',
          },
          clearing ? 'ক্যাশ পরিষ্কার হচ্ছে...' : 'ক্যাশ রিফ্রেশ'
        )
      )
    )
  );
};
