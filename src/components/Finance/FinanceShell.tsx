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
    <div className="fin-canvas-mesh sm-page-enter w-full min-h-full">
      <div className="max-w-[1440px] mx-auto p-3 sm:p-5 md:p-6 lg:p-8 space-y-4 sm:space-y-5">
        {/* Minimal Page Header: Active Bangla Page Title & Refresh Action */}
        <header className="sm-glass-card rounded-2xl px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-gold-500/15 text-gold-400 border border-gold-500/35 flex items-center justify-center shadow-xs shrink-0">
              <ActiveIcon size={16} />
            </div>
            <h1 className="text-[16px] sm:text-[18px] font-bold tracking-tight text-[var(--color-text-primary)] truncate whitespace-nowrap">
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
              className="sm-btn-press w-10 h-10 rounded-full border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-card-hover)] inline-flex items-center justify-center text-[var(--color-text-secondary)] hover:text-gold-400 disabled:opacity-50 cursor-pointer shrink-0 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-gold-500"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin text-gold-400' : ''} />
            </button>
          )}
        </header>

        {/* Page Body */}
        <div key={activeTab} className="sm-page-enter">{children}</div>
      </div>
    </div>
  );
};

export default FinanceShell;
