import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Landmark, MoreHorizontal, RefreshCw, X } from 'lucide-react';
import {
  FINANCE_TAB_REGISTRY,
  type FinanceTabDefinition,
  type FinanceTabId,
} from '../../finance/tabRegistry';

export type { FinanceTabId };

const SHELL_NAV_LABELS_BN: Record<FinanceTabId, { short: string; full: string }> = {
  fin_accounts: { short: 'অ্যাকাউন্ট', full: 'অ্যাকাউন্ট' },
  fin_transactions: { short: 'লেনদেন', full: 'লেনদেন' },
  fin_income_expense: { short: 'আয়-ব্যয়', full: 'আয় ও ব্যয়' },
  fin_sales: { short: 'বিক্রি ও আদায়', full: 'বিক্রি ও আদায়' },
  fin_courier: { short: 'কুরিয়ার', full: 'কুরিয়ার সেটেলমেন্ট' },
  fin_customer_due: { short: 'বাকি', full: 'গ্রাহকের বাকি' },
  fin_settings: { short: 'সেটিংস', full: 'কুরিয়ার ও সেটিংস' },
};

const MOBILE_PRIMARY_IDS: readonly FinanceTabId[] = [
  'fin_accounts',
  'fin_transactions',
  'fin_income_expense',
  'fin_sales',
  'fin_courier',
];

const MOBILE_OVERFLOW_IDS: readonly FinanceTabId[] = [
  'fin_customer_due',
  'fin_settings',
];

interface FinanceShellProps {
  activeTab: FinanceTabId;
  onNavigate: (tab: FinanceTabId) => void;
  loading?: boolean;
  onRefresh?: () => void;
  children?: React.ReactNode;
}

export const FinanceShell: React.FC<FinanceShellProps> = ({
  activeTab,
  onNavigate,
  loading = false,
  onRefresh,
  children,
}) => {
  const navTrackRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Partial<Record<FinanceTabId, HTMLButtonElement | null>>>({});
  const [underline, setUnderline] = useState<{ x: number; scale: number; ready: boolean }>({
    x: 0,
    scale: 0,
    ready: false,
  });
  const [moreOpen, setMoreOpen] = useState(false);

  const measureIndicator = useCallback(() => {
    const track = navTrackRef.current;
    const activeEl = tabRefs.current[activeTab];
    if (!track || !activeEl) return;
    const trackRect = track.getBoundingClientRect();
    const btnRect = activeEl.getBoundingClientRect();
    if (trackRect.width <= 0 || btnRect.width <= 0) return;
    const x = btnRect.left - trackRect.left;
    // Scale relative to a 100px base bar so transform remains purely GPU-composited
    const scale = btnRect.width / 100;
    setUnderline({ x, scale, ready: true });
  }, [activeTab]);

  useLayoutEffect(() => {
    measureIndicator();
  }, [measureIndicator]);

  useEffect(() => {
    const onResize = () => measureIndicator();
    window.addEventListener('resize', onResize);
    const track = navTrackRef.current;
    let ro: ResizeObserver | null = null;
    if (track && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onResize);
      ro.observe(track);
    }
    return () => {
      window.removeEventListener('resize', onResize);
      ro?.disconnect();
    };
  }, [measureIndicator]);

  useEffect(() => {
    setMoreOpen(false);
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
        tabRefs.current[targetTab.id]?.focus();
        onNavigate(targetTab.id);
      }
    }
  };

  const tabById = (id: FinanceTabId): FinanceTabDefinition | undefined =>
    FINANCE_TAB_REGISTRY.find((t) => t.id === id);

  const isOverflowActive = MOBILE_OVERFLOW_IDS.includes(activeTab);

  return (
    <div className="fin-canvas-mesh border border-slate-200/70 dark:border-slate-800/80 overflow-x-clip">
      <div className="fin-ledger-motif p-3 sm:p-5 pb-28 md:pb-6 space-y-4 sm:space-y-5">
        {/* Top Minimal Bar + Desktop Centered Floating Glass Capsule */}
        <header className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="w-8 h-8 rounded-xl bg-slate-950 text-[#D4AF37] border border-[#D4AF37]/45 flex items-center justify-center shadow-xs">
              <Landmark size={15} />
            </div>
            <h1 className="text-[15px] sm:text-[17px] font-bold tracking-tight text-slate-900 dark:text-slate-50 whitespace-nowrap">
              অর্থ ও ট্রেজারি
            </h1>
          </div>

          {/* Centered Floating Glass Capsule Navigator (Desktop) */}
          <nav
            aria-label="অর্থ ও ট্রেজারি নেভিগেশন"
            className="hidden md:flex justify-center flex-1 min-w-0"
          >
            <div
              ref={navTrackRef}
              role="tablist"
              className="fin-nav-capsule relative inline-flex items-center gap-0.5 rounded-full p-1 max-w-full overflow-x-auto no-scrollbar"
            >
              {/* Shared GPU-composited sliding underline */}
              {underline.ready && (
                <span
                  aria-hidden="true"
                  style={{
                    width: '100px',
                    transformOrigin: 'left center',
                    transform: `translate3d(${underline.x}px, 0, 0) scaleX(${underline.scale})`,
                    transition: 'transform 220ms cubic-bezier(0.16, 1, 0.3, 1)',
                  }}
                  className="pointer-events-none absolute bottom-1 left-0 h-[2px] rounded-full bg-linear-to-r from-[#B89628] via-[#E2C255] to-[#B89628] opacity-90"
                />
              )}

              {FINANCE_TAB_REGISTRY.map((tab, idx) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                const labelMeta = SHELL_NAV_LABELS_BN[tab.id];
                return (
                  <button
                    key={tab.id}
                    ref={(el) => {
                      tabRefs.current[tab.id] = el;
                    }}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    tabIndex={isActive ? 0 : -1}
                    title={labelMeta?.full || tab.label}
                    onKeyDown={(e) => handleTabKeyDown(e, idx)}
                    onClick={() => onNavigate(tab.id)}
                    className={`fin-btn-motion relative inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-full text-[12px] font-semibold whitespace-nowrap shrink-0 cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37] ${
                      isActive
                        ? 'bg-slate-900/95 text-[#E2C255] dark:bg-[#D4AF37]/20 dark:text-[#E2C255] shadow-[0_0_16px_rgba(212,175,55,0.24)]'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
                    }`}
                  >
                    <Icon size={13} className={isActive ? 'text-[#E2C255]' : ''} />
                    <span>{labelMeta?.short || tab.label}</span>
                  </button>
                );
              })}
            </div>
          </nav>

          {/* Compact Refresh Icon Action */}
          <div className="flex items-center shrink-0">
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={loading}
                aria-label="পুনরায় লোড করুন"
                title="পুনরায় লোড করুন"
                className="fin-nav-capsule fin-btn-motion w-10 h-10 rounded-full inline-flex items-center justify-center text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white disabled:opacity-50 cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
              >
                <RefreshCw size={15} className={loading ? 'animate-spin text-[#D4AF37]' : ''} />
              </button>
            )}
          </div>
        </header>

        {/* Page Body with Fade-Slide on Tab Switch */}
        <div key={activeTab} className="fin-enter">{children}</div>
      </div>

      {/* Mobile Overflow Popover ("আরও") */}
      {moreOpen && (
        <>
          <div
            className="md:hidden fixed inset-0 z-30 bg-slate-950/20 backdrop-blur-[1px]"
            onClick={() => setMoreOpen(false)}
          />
          <div
            role="menu"
            aria-label="অন্যান্য Finance পাতা"
            className="md:hidden fixed bottom-[82px] right-3 z-40 fin-nav-capsule rounded-2xl p-2 min-w-[210px] fin-enter space-y-1"
          >
            <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <span>আরও পাতা</span>
              <button
                type="button"
                data-fin-compact="true"
                onClick={() => setMoreOpen(false)}
                aria-label="বন্ধ করুন"
                className="w-8 h-8 rounded-full inline-flex items-center justify-center text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
              >
                <X size={14} />
              </button>
            </div>
            {MOBILE_OVERFLOW_IDS.map((id) => {
              const tab = tabById(id);
              if (!tab) return null;
              const Icon = tab.icon;
              const isActive = activeTab === id;
              const labelMeta = SHELL_NAV_LABELS_BN[id];
              return (
                <button
                  key={id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false);
                    onNavigate(id);
                  }}
                  className={`w-full min-h-[44px] flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-[13px] font-semibold cursor-pointer transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37] ${
                    isActive
                      ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37]/20 dark:text-[#E2C255]'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <Icon size={15} className={isActive ? 'text-[#E2C255]' : ''} />
                  <span>{labelMeta.full}</span>
                </button>
              );
            })}
          </div>
        </>
      )}

      {/* Mobile Bottom Floating Glass Dock (5 primary + "আরও") */}
      <nav
        aria-label="মোবাইল অর্থ নেভিগেশন"
        className="md:hidden fixed bottom-2.5 inset-x-2.5 z-40 fin-nav-capsule rounded-2xl px-1.5 py-1 flex items-center justify-around"
      >
        {MOBILE_PRIMARY_IDS.map((id) => {
          const tab = tabById(id);
          if (!tab) return null;
          const Icon = tab.icon;
          const isActive = activeTab === id;
          const labelMeta = SHELL_NAV_LABELS_BN[id];
          const mobileShort = id === 'fin_sales' ? 'বিক্রি' : labelMeta.short;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onNavigate(id)}
              aria-current={isActive ? 'page' : undefined}
              className={`fin-btn-motion relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] px-2 py-1.5 rounded-xl min-w-[48px] cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37] ${
                isActive
                  ? 'text-[#93741E] dark:text-[#E2C255] bg-[#D4AF37]/12 dark:bg-[#D4AF37]/18'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Icon size={16} />
              <span className="text-[10px] font-semibold leading-none whitespace-nowrap">
                {mobileShort}
              </span>
              {isActive && (
                <span
                  aria-hidden="true"
                  className="w-4 h-[2px] rounded-full bg-[#D4AF37] mt-0.5"
                />
              )}
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setMoreOpen((v) => !v)}
          aria-expanded={moreOpen}
          className={`fin-btn-motion relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] px-2 py-1.5 rounded-xl min-w-[48px] cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37] ${
            isOverflowActive || moreOpen
              ? 'text-[#93741E] dark:text-[#E2C255] bg-[#D4AF37]/12 dark:bg-[#D4AF37]/18'
              : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          <MoreHorizontal size={16} />
          <span className="text-[10px] font-semibold leading-none whitespace-nowrap">আরও</span>
          {isOverflowActive && (
            <span
              aria-hidden="true"
              className="w-4 h-[2px] rounded-full bg-[#D4AF37] mt-0.5"
            />
          )}
        </button>
      </nav>
    </div>
  );
};

export default FinanceShell;
