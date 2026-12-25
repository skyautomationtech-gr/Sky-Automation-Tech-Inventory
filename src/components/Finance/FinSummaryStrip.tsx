import React from 'react';
import type {
  FinCategoryTotalBreakdown,
  FinLedgerSummaryAggregations,
  FinNumberDisplayFormat,
} from '../../types';
import { roundMoney2 } from '../../finance/format';
import { AnimatedMoney, FIN_GROUP_LABELS_BN, formatCountDisplay } from './finUiKit';

interface FinSummaryStripProps {
  summary: FinLedgerSummaryAggregations | null;
  loading?: boolean;
  numberFormat: FinNumberDisplayFormat;
  activeCategoryFilter?: string;
  onCategoryClick?: (category: string) => void;
  showTransferTotal?: boolean;
  showNetCard?: boolean;
}

export const FinSummaryStrip: React.FC<FinSummaryStripProps> = ({
  summary,
  loading = false,
  numberFormat,
  activeCategoryFilter,
  onCategoryClick,
  showTransferTotal = false,
  showNetCard = false,
}) => {
  const totalIncome = roundMoney2(summary?.totalIncome ?? 0);
  const totalExpense = roundMoney2(summary?.totalExpense ?? 0);
  const totalLoss = roundMoney2(summary?.totalLoss ?? 0);
  const totalTransfer = roundMoney2(summary?.totalTransfer ?? 0);
  const netAmount = roundMoney2(totalIncome - totalExpense - totalLoss);

  const topCategories: FinCategoryTotalBreakdown[] = summary?.topCategories || [];
  const maxCatAmount =
    topCategories.length > 0
      ? Math.max(...topCategories.map((c) => c.totalAmount), 1)
      : 1;

  const showFourth = showNetCard || showTransferTotal;

  const renderSkeletonValue = () => (
    <div className="mt-1.5 h-6 w-24 rounded-md bg-slate-200/80 dark:bg-slate-800/80 animate-pulse" />
  );

  return (
    <div className="space-y-3">
      <div
        className={`grid grid-cols-2 ${
          showFourth ? 'lg:grid-cols-4' : 'sm:grid-cols-3'
        } gap-2.5`}
      >
        <div className="fin-glass-card fin-enter rounded-xl px-3.5 py-3">
          <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
            আয়
          </div>
          {loading && !summary ? (
            renderSkeletonValue()
          ) : (
            <div className="mt-0.5 text-[20px] sm:text-[22px] leading-tight font-semibold font-mono text-emerald-700 dark:text-emerald-400">
              <AnimatedMoney value={totalIncome} format={numberFormat} />
            </div>
          )}
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {formatCountDisplay(summary?.incomeCount ?? 0, numberFormat)}টি এন্ট্রি
          </div>
        </div>

        <div className="fin-glass-card fin-enter-d1 rounded-xl px-3.5 py-3">
          <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
            ব্যয়
          </div>
          {loading && !summary ? (
            renderSkeletonValue()
          ) : (
            <div className="mt-0.5 text-[20px] sm:text-[22px] leading-tight font-semibold font-mono text-amber-700 dark:text-amber-300">
              <AnimatedMoney value={totalExpense} format={numberFormat} />
            </div>
          )}
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {formatCountDisplay(summary?.expenseCount ?? 0, numberFormat)}টি এন্ট্রি
          </div>
        </div>

        <div className="fin-glass-card fin-enter-d2 rounded-xl px-3.5 py-3">
          <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
            লস
          </div>
          {loading && !summary ? (
            renderSkeletonValue()
          ) : (
            <div className="mt-0.5 text-[20px] sm:text-[22px] leading-tight font-semibold font-mono text-rose-700 dark:text-rose-400">
              <AnimatedMoney value={totalLoss} format={numberFormat} />
            </div>
          )}
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {formatCountDisplay(summary?.lossCount ?? 0, numberFormat)}টি এন্ট্রি
          </div>
        </div>

        {showNetCard ? (
          <div className="fin-glass-card fin-enter-d3 rounded-xl px-3.5 py-3">
            <div className="flex items-center justify-between gap-1 text-[12px] font-medium text-slate-600 dark:text-slate-400">
              <span>নিট</span>
              <span
                className="text-[11px] text-slate-400 dark:text-slate-500"
                title="আয় − ব্যয় − লস"
              >
                আয় − ব্যয় − লস
              </span>
            </div>
            {loading && !summary ? (
              renderSkeletonValue()
            ) : (
              <div
                className={`mt-0.5 text-[20px] sm:text-[22px] leading-tight font-semibold font-mono ${
                  netAmount < 0
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-slate-900 dark:text-slate-100'
                }`}
              >
                <AnimatedMoney value={netAmount} format={numberFormat} />
              </div>
            )}
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              {netAmount >= 0 ? 'উদ্বৃত্ত' : 'ঘাটতি'}
            </div>
          </div>
        ) : showTransferTotal ? (
          <div className="fin-glass-card fin-enter-d3 rounded-xl px-3.5 py-3">
            <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
              অভ্যন্তরীণ ট্রান্সফার
            </div>
            {loading && !summary ? (
              renderSkeletonValue()
            ) : (
              <div className="mt-0.5 text-[20px] sm:text-[22px] leading-tight font-semibold font-mono text-sky-700 dark:text-sky-400">
                <AnimatedMoney value={totalTransfer} format={numberFormat} />
              </div>
            )}
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              {formatCountDisplay(summary?.transferCount ?? 0, numberFormat)}টি ট্রান্সফার
            </div>
          </div>
        ) : null}
      </div>

      {topCategories.length > 0 && (
        <div className="fin-glass-card fin-enter rounded-xl px-3.5 py-3">
          <div className="flex items-center justify-between gap-2 mb-2.5">
            <h3 className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">
              ক্যাটাগরি অনুযায়ী অনুপাত
            </h3>
            {activeCategoryFilter && activeCategoryFilter !== 'all' && onCategoryClick && (
              <button
                type="button"
                onClick={() => onCategoryClick('all')}
                className="text-[12px] font-medium text-amber-700 dark:text-[#E2C255] hover:underline cursor-pointer"
              >
                ফিল্টার সরান
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-2.5">
            {topCategories.map((item) => {
              const pct = Math.min(
                100,
                Math.max(4, Math.round((item.totalAmount / maxCatAmount) * 100))
              );
              const barColor =
                item.type === 'income'
                  ? 'bg-emerald-600/85 dark:bg-emerald-400/90'
                  : item.type === 'loss'
                  ? 'bg-rose-600/85 dark:bg-rose-400/90'
                  : 'bg-amber-600/85 dark:bg-[#D4AF37]';
              const isSelected = activeCategoryFilter === item.category;

              return (
                <button
                  key={`${item.type}_${item.category}`}
                  type="button"
                  onClick={() => onCategoryClick?.(isSelected ? 'all' : item.category)}
                  disabled={!onCategoryClick}
                  className={`fin-btn-motion text-left rounded-lg px-2.5 py-2 transition-colors ${
                    onCategoryClick ? 'cursor-pointer hover:bg-slate-100/70 dark:hover:bg-slate-800/50' : 'cursor-default'
                  } ${
                    isSelected
                      ? 'bg-amber-50/90 dark:bg-[#D4AF37]/15 ring-1 ring-[#D4AF37]/60'
                      : ''
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2 text-[13px]">
                    <div className="flex items-baseline gap-1.5 min-w-0">
                      <span className="font-medium text-slate-800 dark:text-slate-100 truncate">
                        {item.category}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                        · {FIN_GROUP_LABELS_BN[item.type] || item.type}
                      </span>
                    </div>
                    <span className="font-mono text-[12px] font-semibold tabular-nums text-slate-900 dark:text-slate-100 shrink-0">
                      <AnimatedMoney value={item.totalAmount} format={numberFormat} />
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`fin-bar-fill h-full rounded-full ${barColor}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
