import React, { useState, useEffect } from 'react';
import { RefreshCw, Sparkles, X } from 'lucide-react';

export const VersionUpdateToast: React.FC = () => {
  const [updateAvailable, setUpdateAvailable] = useState(false);

  useEffect(() => {
    let initialBuildId: string | null = null;

    const checkVersion = async () => {
      try {
        const res = await fetch('/version.json?t=' + Date.now(), { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        if (data && data.buildId) {
          if (!initialBuildId) {
            initialBuildId = data.buildId;
          } else if (initialBuildId !== data.buildId) {
            setUpdateAvailable(true);
          }
        }
      } catch {}
    };

    // Listen for Workbox SW prompt-update event
    const handleSwUpdate = () => {
      setUpdateAvailable(true);
    };
    window.addEventListener('sat-sw-update-available', handleSwUpdate);

    // Check version on mount and every 10 minutes
    void checkVersion();
    const interval = window.setInterval(checkVersion, 10 * 60 * 1000);

    // Check version on window focus
    const handleFocus = () => {
      void checkVersion();
    };
    window.addEventListener('focus', handleFocus);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('sat-sw-update-available', handleSwUpdate);
    };
  }, []);

  const handleRefresh = async () => {
    const applyUpdate = (window as any).__SAT_APPLY_SW_UPDATE__;
    if (typeof applyUpdate === 'function') {
      try {
        await applyUpdate();
        return;
      } catch {
        // fallback to hard reload below
      }
    }
    window.location.reload();
  };

  if (!updateAvailable) return null;

  return (
    <div className="fixed bottom-6 right-6 z-50 flex items-center gap-3 px-4 py-3 rounded-2xl bg-slate-900 dark:bg-slate-800 border border-amber-500/40 text-white shadow-2xl animate-bounce">
      <div className="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center shrink-0">
        <Sparkles size={18} />
      </div>
      <div className="min-w-0 pr-2">
        <div className="text-xs font-bold text-white">New Version Available</div>
        <div className="text-[10px] text-slate-300">Update is ready. Click refresh to load.</div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => { void handleRefresh(); }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs transition-colors cursor-pointer"
        >
          <RefreshCw size={13} />
          Refresh
        </button>
        <button
          type="button"
          onClick={() => setUpdateAvailable(false)}
          aria-label="Dismiss update banner"
          className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
};
