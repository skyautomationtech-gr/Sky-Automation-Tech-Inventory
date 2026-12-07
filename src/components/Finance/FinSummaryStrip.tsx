import React from 'react';
import type { FinCategoryTotalBreakdown, FinLedgerSummaryAggregations, FinNumberDisplayFormat } from '../../types';
import { formatBDTAmount } from '../../finance/format';
import { Badge, Card } from '../../design-system';

interface FinSummaryStripProps {
  summary: FinLedgerSummaryAggregations | null;
  loading?: boolean;
  numberFormat: FinNumberDisplayFormat;
  activeCategoryFilter?: string;
  onCategoryClick?: (category: string) => void;
  showTransferTotal?: boolean;
}

export const FinSummaryStrip: React.FC<FinSummaryStripProps> = ({
  summary,
  loading = false,
  numberFormat,
  activeCategoryFilter,
  onCategoryClick,
  showTransferTotal = false,
}) => {
  const fmt = (val: number) => formatBDTAmount(val, numberFormat);
  const topCategories: FinCategoryTotalBreakdown[] = summary?.topCategories || [];
  const maxCatAmount = topCategories.length > 0 ? Math.max(...topCategories.map((c) => c.totalAmount), 1) : 1;

  return (
    <div className="space-y-3">
      <div
        className={`grid grid-cols-1 sm:grid-cols-3 ${
          showTransferTotal ? 'lg:grid-cols-4' : ''
        } gap-3`}
      >
        <Card padding="sm">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Total Expense
          </div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-amber-700 dark:text-amber-300">
            {loading && !summary ? '—' : fmt(summary?.totalExpense ?? 0)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {summary?.expenseCount ?? 0} net entr{(summary?.expenseCount ?? 0) === 1 ? 'y' : 'ies'}
          </div>
        </Card>

        <Card padding="sm">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Total Income
          </div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {loading && !summary ? '—' : fmt(summary?.totalIncome ?? 0)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {summary?.incomeCount ?? 0} net entr{(summary?.incomeCount ?? 0) === 1 ? 'y' : 'ies'}
          </div>
        </Card>

        <Card padding="sm">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Total Loss
          </div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-rose-700 dark:text-rose-400">
            {loading && !summary ? '—' : fmt(summary?.totalLoss ?? 0)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {summary?.lossCount ?? 0} net entr{(summary?.lossCount ?? 0) === 1 ? 'y' : 'ies'}
          </div>
        </Card>

        {showTransferTotal && (
          <Card padding="sm">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Internal Transfers
            </div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-blue-700 dark:text-blue-400">
              {loading && !summary ? '—' : fmt(summary?.totalTransfer ?? 0)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              {summary?.transferCount ?? 0} transfer{(summary?.transferCount ?? 0) === 1 ? '' : 's'} (non-P&amp;L)
            </div>
          </Card>
        )}
      </div>

      {topCategories.length > 0 && (
        <Card padding="sm">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Top Categories
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Net of reversals for active filter
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {topCategories.map((item) => {
              const pct = Math.min(100, Math.max(4, Math.round((item.totalAmount / maxCatAmount) * 100)));
              const barColor =
                item.type === 'income'
                  ? 'bg-emerald-500 dark:bg-emerald-400'
                  : item.type === 'loss'
                  ? 'bg-rose-500 dark:bg-rose-400'
                  : 'bg-amber-500 dark:bg-[#D4AF37]';
              const isSelected = activeCategoryFilter === item.category;

              return (
                <button
                  key={`${item.type}_${item.category}`}
                  type="button"
                  onClick={() => onCategoryClick?.(isSelected ? 'all' : item.category)}
                  disabled={!onCategoryClick}
                  className={`text-left rounded-xl border px-3 py-2 transition-colors ${
                    onCategoryClick ? 'cursor-pointer hover:border-[#D4AF37]/70' : 'cursor-default'
                  } ${
                    isSelected
                      ? 'border-[#D4AF37] bg-[#D4AF37]/10 dark:bg-[#D4AF37]/15'
                      : 'border-slate-200/80 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                        {item.category}
                      </span>
                      <Badge
                        variant={
                          item.type === 'income' ? 'success' : item.type === 'loss' ? 'danger' : 'warning'
                        }
                        size="xs"
                      >
                        {item.type}
                      </Badge>
                    </div>
                    <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white shrink-0">
                      {fmt(item.totalAmount)}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
                  </div>
                </button>
              );
            })}
          </div>
        </Card>
      )}
    </div>
  );
};
