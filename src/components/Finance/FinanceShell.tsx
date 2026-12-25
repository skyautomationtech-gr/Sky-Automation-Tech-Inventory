import React from 'react';
import { Landmark, RefreshCw } from 'lucide-react';
import {
  getFinanceTabById,
  type FinanceTabId,
} from '../../finance/tabRegistry';

export type { FinanceTabId };

const FINANCE_PAGE_TITLES_BN: Record<FinanceTabId, string> = {
  fin_accounts: 'অ্যাকাউন্ট',
  fin_transactions: 'লেনদেন',
  fin_income_expense: 'আয় ও ব্যয়',
  fin_sales: 'বিক্রি ও আদায়',
  fin_courier: 'কুরিয়ার সেটেলমেন্ট',
  fin_customer_due: 'গ্রাহকের বাকি',
  fin_settings: 'কুরিয়ার ও সেটিংস',
};

interface FinanceShellProps {
  activeTab: FinanceTabId;
  onNavigate?: (tab: FinanceTabId) => void;
  loading?: boolean;
  onRefresh?: () => void;
  children?: React.ReactNode;
}

export const FinanceShell: React.FC<FinanceShellProps> = ({
  activeTab,
  loading = false,
  onRefresh,
  children,
}) => {
  const activeDef = getFinanceTabById(activeTab);
  const ActiveIcon = activeDef.icon || Landmark;
  const pageTitleBn = FINANCE_PAGE_TITLES_BN[activeTab] || activeDef.label;

  return (
    <div className="fin-canvas-mesh w-full min-h-full">
      <div className="max-w-[1440px] mx-auto p-3 sm:p-5 md:p-6 lg:p-8 space-y-4 sm:space-y-5">
        {/* Minimal Page Header: Active Bangla Page Title & Refresh Action */}
        <header className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-slate-950 text-[#D4AF37] border border-[#D4AF37]/45 flex items-center justify-center shadow-xs shrink-0">
              <ActiveIcon size={15} />
            </div>
            <h1 className="text-[16px] sm:text-[18px] font-bold tracking-tight text-slate-900 dark:text-slate-50 truncate whitespace-nowrap">
              {pageTitleBn}
            </h1>
          </div>

          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              aria-label="পুনরায় লোড করুন"
              title="পুনরায় লোড করুন"
              className="fin-glass-card fin-btn-motion w-10 h-10 rounded-full inline-flex items-center justify-center text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white disabled:opacity-50 cursor-pointer shrink-0 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin text-[#D4AF37]' : ''} />
            </button>
          )}
        </header>

        {/* Page Body */}
        <div key={activeTab} className="fin-enter">{children}</div>
      </div>
    </div>
  );
};

export default FinanceShell;
