import React from 'react';
import {
  Landmark,
  BookOpen,
  ClipboardCheck,
  Settings2,
  RefreshCw,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { FinNumberDisplayFormat, FinSettings } from '../../types';
import { Badge } from '../../design-system';

export type FinanceTabId = 'fin_accounts' | 'fin_transactions' | 'fin_opening' | 'fin_settings';

interface FinanceHeaderBarProps {
  activeTab: FinanceTabId;
  onNavigate: (tab: FinanceTabId) => void;
  settings: FinSettings;
  loading?: boolean;
  onRefresh?: () => void;
  numberFormat: FinNumberDisplayFormat;
}

const NAV_TABS: Array<{
  id: FinanceTabId;
  label: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
}> = [
  { id: 'fin_accounts', label: 'Accounts', icon: Landmark },
  { id: 'fin_transactions', label: 'Transactions', icon: BookOpen },
  { id: 'fin_opening', label: 'Opening Balances', icon: ClipboardCheck },
  { id: 'fin_settings', label: 'Couriers & Settings', icon: Settings2 },
];

export const FinanceHeaderBar: React.FC<FinanceHeaderBarProps> = ({
  activeTab,
  onNavigate,
  settings,
  loading = false,
  onRefresh,
  numberFormat,
}) => {
  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs overflow-hidden">
      {/* Top Info Strip */}
      <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800/80 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-slate-950 text-[#D4AF37] border border-[#D4AF37]/40 flex items-center justify-center shrink-0">
            <Landmark size={16} />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white tracking-tight">
                SAT Finance &amp; Treasury
              </h1>
              <Badge variant="gold" size="xs">
                <ShieldCheck size={11} />
                <span>Super Admin Only</span>
              </Badge>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Single Treasury Owner: <strong className="text-slate-700 dark:text-slate-200">Sky Automation Tech (SAT)</strong> • Asia/Dhaka Ledger
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {settings.openingConfirmed ? (
            <Badge variant="success" size="sm">
              <CheckCircle2 size={12} />
              <span>Opening Confirmed ({settings.openingDate})</span>
            </Badge>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('fin_opening')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-300 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900/60 transition-colors cursor-pointer"
            >
              <AlertTriangle size={12} />
              <span>Opening Setup Pending</span>
            </button>
          )}

          <Badge variant="neutral" size="sm">
            <span className="font-mono">{numberFormat === 'bn' ? '১২৩.৫০ BN' : '123.50 EN'}</span>
          </Badge>

          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700/80 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
              <span>Refresh</span>
            </button>
          )}
        </div>
      </div>

      {/* Horizontal Sub-Navigation */}
      <div className="px-3 py-1.5 bg-slate-50/70 dark:bg-slate-950/40 flex items-center gap-1 overflow-x-auto no-scrollbar">
        {NAV_TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onNavigate(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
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
  );
};
