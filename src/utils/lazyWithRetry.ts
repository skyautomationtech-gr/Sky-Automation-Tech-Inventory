import React, { lazy, ComponentType, LazyExoticComponent, useState } from 'react';
import { RefreshCw, AlertTriangle } from 'lucide-react';

const CHUNK_RETRY_PREFIX = 'sat_chunk_reload_v1_';

export function lazyWithRetry<T extends ComponentType<any>>(
  importFn: () => Promise<any>,
  chunkLabel: string = 'View',
  options?: { exportName?: string; compact?: boolean; label?: string }
): LazyExoticComponent<T> {
  const label = options?.label || chunkLabel;
  const exportName = options?.exportName;

  return lazy(async () => {
    const storageKey = `${CHUNK_RETRY_PREFIX}${label.replace(/[^a-zA-Z0-9]/g, '_')}`;
    const hasReloaded = window.sessionStorage.getItem(storageKey) === 'true';

    try {
      const mod = await importFn();
      const resolved =
        exportName && mod && typeof mod === 'object' && exportName in mod
          ? mod[exportName]
          : mod && typeof mod === 'object' && 'default' in mod
          ? mod.default
          : mod;

      if (!resolved) {
        throw new Error(
          `Stale or invalid module export for "${label}" (expected ${exportName || 'default'} component, received ${String(resolved)}).`
        );
      }

      window.sessionStorage.removeItem(storageKey);
      return { default: resolved };
    } catch (error: any) {
      const msg = String(error?.message || error || '').toLowerCase();
      const isChunkError =
        msg.includes('failed to fetch dynamically imported module') ||
        msg.includes('importing a module script failed') ||
        msg.includes('chunkloaderror') ||
        msg.includes('mime type text/html') ||
        msg.includes('stale or invalid module export') ||
        msg.includes('networkerror when attempting to fetch resource');

      if (isChunkError && !hasReloaded) {
        window.sessionStorage.setItem(storageKey, 'true');
        console.warn(`[Auto-Recovery] Detected stale chunk failure for "${label}". Triggering automatic reload...`);
        window.location.reload();
        return new Promise(() => {});
      }

      throw error;
    }
  });
}

export function initPreloadErrorRecovery(): void {
  if (typeof window === 'undefined') return;

  window.addEventListener('vite:preloadError', (event: any) => {
    event.preventDefault();
    const storageKey = `${CHUNK_RETRY_PREFIX}global_preload`;
    const hasReloaded = window.sessionStorage.getItem(storageKey) === 'true';
    if (!hasReloaded) {
      window.sessionStorage.setItem(storageKey, 'true');
      console.warn('[Auto-Recovery] vite:preloadError caught. Reloading page...');
      window.location.reload();
    }
  });
}

interface ChunkErrorFallbackProps {
  error?: Error | null;
  onRetry?: () => void;
}

export const ChunkErrorFallback: React.FC<ChunkErrorFallbackProps> = ({ error, onRetry }) => {
  const [clearing, setClearing] = useState(false);

  const handleClearCacheAndReload = async () => {
    setClearing(true);
    try {
      window.sessionStorage.clear();
      window.localStorage.clear();
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const reg of regs) {
          await reg.unregister();
        }
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        for (const key of keys) {
          await caches.delete(key);
        }
      }
    } catch {}
    setTimeout(() => {
      window.location.href = window.location.pathname + '?reload=' + Date.now();
    }, 300);
  };

  return React.createElement(
    'div',
    { className: 'flex flex-col items-center justify-center min-h-[50vh] p-6 text-center' },
    React.createElement(
      'div',
      { className: 'w-16 h-16 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-600 dark:text-amber-400 flex items-center justify-center mb-4' },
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
          className: 'inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs transition-colors cursor-pointer shadow-md'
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
          className: 'inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 font-semibold text-xs transition-colors cursor-pointer'
        },
        clearing ? 'Clearing...' : 'Clear Cache & Reload'
      )
    )
  );
};
