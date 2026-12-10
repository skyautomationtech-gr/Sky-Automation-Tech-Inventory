import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Landmark,
  RefreshCw,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import type { FinNumberDisplayFormat, FinSettings } from '../../types';
import {
  FINANCE_TAB_REGISTRY,
  type FinanceTabId,
} from '../../finance/tabRegistry';
import {
  FINANCE_MAX_READS_PER_MIN,
  getFirestoreMeterSnapshot,
  getScreenReadsLastMinute,
  resetFinanceQuotaCap,
  subscribeFirestoreMeter,
} from '../../firebase/meteredFirestore';

export type { FinanceTabId };

interface FinanceHeaderBarProps {
  activeTab: FinanceTabId;
  onNavigate: (tab: FinanceTabId) => void;
  settings: FinSettings;
  loading?: boolean;
  onRefresh?: () => void;
  numberFormat: FinNumberDisplayFormat;
}

export const FinanceHeaderBar: React.FC<FinanceHeaderBarProps> = ({
  activeTab,
  onNavigate,
  settings,
  loading = false,
  onRefresh,
  numberFormat,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const tabButtonRefs = useRef<Partial<Record<FinanceTabId, HTMLButtonElement | null>>>({});
  const [fadeLeft, setFadeLeft] = useState(false);
  const [fadeRight, setFadeRight] = useState(false);
  const [meterSnap, setMeterSnap] = useState(() => getFirestoreMeterSnapshot());
  const [tabReadsPerMin, setTabReadsPerMin] = useState(() => getScreenReadsLastMinute(activeTab));

  useEffect(() => {
    const syncMeter = () => {
      setMeterSnap(getFirestoreMeterSnapshot());
      setTabReadsPerMin(getScreenReadsLastMinute(activeTab));
    };
    syncMeter();
    const unsub = subscribeFirestoreMeter(syncMeter);
    return unsub;
  }, [activeTab]);

  const updateEdgeFades = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const { scrollLeft, scrollWidth, clientWidth } = el;
    setFadeLeft(scrollLeft > 4);
    setFadeRight(scrollLeft + clientWidth < scrollWidth - 4);
  };

  useEffect(() => {
    updateEdgeFades();
    const el = scrollContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateEdgeFades);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const btn = tabButtonRefs.current[activeTab];
    if (btn && typeof btn.scrollIntoView === 'function') {
      btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
    const timer = window.setTimeout(updateEdgeFades, 180);
    return () => window.clearTimeout(timer);
  }, [activeTab]);

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const count = FINANCE_TAB_REGISTRY.length;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % count;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + count) % count;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = count - 1;

    if (nextIdx !== null) {
      e.preventDefault();
      const targetTab = FINANCE_TAB_REGISTRY[nextIdx];
      if (targetTab) {
        tabButtonRefs.current[targetTab.id]?.focus();
        onNavigate(targetTab.id);
      }
    }
  };

  return (
    <div className="w-full max-w-full rounded-2xl border border-slate-200/90 dark:border-slate-800/90 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md shadow-2xs overflow-hidden">
      {/* Compact Header Strip */}
      <div className="px-3.5 sm:px-4 py-2.5 border-b border-slate-100 dark:border-slate-800/80 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-slate-950 text-[#D4AF37] border border-[#D4AF37]/40 flex items-center justify-center shrink-0">
            <Landmark size={15} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <h1 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white tracking-tight">
                SAT Finance &amp; Treasury
              </h1>
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 dark:text-[#E2C255]">
                <ShieldCheck size={12} />
                <span>Super Admin Only</span>
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              Sky Automation Tech (SAT) · Asia/Dhaka Ledger ·{' '}
              <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                {numberFormat === 'bn' ? '১২৩.৫০ BN' : '123.50 EN'}
              </span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            title={`Live Finance quota meter: ${tabReadsPerMin}/${FINANCE_MAX_READS_PER_MIN} reads in the last 60s on this tab · Session total: ${meterSnap.totalReads} reads`}
            className={`inline-flex items-center gap-1.5 text-[11px] font-mono font-semibold px-2 py-1 rounded-lg border whitespace-nowrap shrink-0 ${
              tabReadsPerMin >= FINANCE_MAX_READS_PER_MIN
                ? 'bg-rose-500/15 border-rose-500/40 text-rose-700 dark:text-rose-300'
                : tabReadsPerMin >= 300
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-700 dark:text-amber-300'
                  : 'bg-slate-100/80 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
            }`}
          >
            <Activity size={11} className="shrink-0" />
            <span>
              {tabReadsPerMin}/{FINANCE_MAX_READS_PER_MIN}/m · {meterSnap.totalReads}R
            </span>
            {tabReadsPerMin >= FINANCE_MAX_READS_PER_MIN && (
              <button
                type="button"
                onClick={() => resetFinanceQuotaCap(activeTab)}
                className="underline font-bold ml-1 cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>

          {settings.openingConfirmed ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 px-2 py-1 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-800/60 whitespace-nowrap shrink-0">
              <CheckCircle2 size={12} />
              <span>Opening Locked ({settings.openingDate})</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('fin_opening')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-300 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900/60 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <AlertTriangle size={12} />
              <span>Opening Setup Pending</span>
            </button>
          )}

          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700/80 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
              <span>Refresh</span>
            </button>
          )}
        </div>
      </div>

      {/* Single Scrollable Finance Tab Bar with Edge Fades (360px+ safe) */}
      <div className="relative bg-slate-50/75 dark:bg-slate-950/45 max-w-full overflow-hidden">
        {fadeLeft && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 w-7 bg-linear-to-r from-slate-50 dark:from-slate-950 to-transparent z-10"
          />
        )}
        {fadeRight && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-7 bg-linear-to-l from-slate-50 dark:from-slate-950 to-transparent z-10"
          />
        )}

        <div
          ref={scrollContainerRef}
          onScroll={updateEdgeFades}
          role="tablist"
          aria-label="Finance Navigation"
          className="px-3 py-1.5 flex items-center gap-1 overflow-x-auto no-scrollbar scroll-smooth"
        >
          {FINANCE_TAB_REGISTRY.map((tab, idx) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabButtonRefs.current[tab.id] = el;
                }}
                type="button"
                role="tab"
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                onClick={() => onNavigate(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-all cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37] ${
                  isActive
                    ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800/70'
                }`}
              >
                <Icon size={13} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
