import React, { useMemo } from 'react';
import {
  CalendarDays,
  ChevronDown,
  ChevronUp,
  FileImage,
  RotateCcw,
} from 'lucide-react';
import type {
  FinLedgerEntry,
  FinLedgerEntryType,
  FinNumberDisplayFormat,
} from '../../types';
import { formatBDTAmount, formatFinDateLabel, roundMoney2 } from '../../finance/format';
import { getDhakaIsoDate, shiftDhakaIsoDate } from '../../utils/dhakaDate';
import { FIN_TYPE_LABELS_BN, formatCountDisplay } from './finUiKit';

export interface FinTimelineFeedProps {
  entries: FinLedgerEntry[];
  loading: boolean;
  numberFormat: FinNumberDisplayFormat;
  reversedIds: Set<string>;
  expandedId: string | null;
  onToggleExpand: (id: string) => void;
  getAccountNames: (entry: FinLedgerEntry) => string[];
  getMetaFlags: (entry: FinLedgerEntry, isReversed: boolean) => string[];
  canReverseEntry: (
    entry: FinLedgerEntry,
    isReversed: boolean,
    isReversal: boolean
  ) => boolean;
  onReverse: (entry: FinLedgerEntry) => void;
  onViewReceipt: (entry: FinLedgerEntry) => void;
  emptyState: React.ReactNode;
}

function getRailColorClass(type: FinLedgerEntryType): string {
  if (type === 'income' || type === 'capital' || type === 'sale' || type === 'courier_settlement') {
    return 'bg-emerald-400';
  }
  if (type === 'expense' || type === 'supplier_payment') {
    return 'bg-amber-400';
  }
  if (type === 'loss') {
    return 'bg-rose-400';
  }
  if (type === 'reversal') {
    return 'bg-gold-400';
  }
  if (type === 'transfer' || type === 'advance') {
    return 'bg-sky-400';
  }
  return 'bg-slate-400';
}

function getTypeBadgeClass(type: FinLedgerEntryType): string {
  if (type === 'income' || type === 'capital' || type === 'sale' || type === 'courier_settlement') {
    return 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]';
  }
  if (type === 'expense' || type === 'supplier_payment') {
    return 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]';
  }
  if (type === 'loss') {
    return 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]';
  }
  if (type === 'reversal') {
    return 'bg-gold-500/12 text-gold-300 border-gold-500/35';
  }
  if (type === 'transfer' || type === 'advance') {
    return 'bg-[var(--color-info-bg)] text-[var(--color-info-text)] border-[var(--color-info-border)]';
  }
  return 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border-[var(--color-border-primary)]';
}

function getAmountPrefixAndTone(type: FinLedgerEntryType): {
  prefix: string;
  toneClass: string;
} {
  if (type === 'income' || type === 'capital' || type === 'sale' || type === 'courier_settlement') {
    return { prefix: '+', toneClass: 'text-[var(--color-success-text)]' };
  }
  if (type === 'expense' || type === 'loss' || type === 'supplier_payment') {
    return { prefix: '−', toneClass: 'text-[var(--color-danger-text)]' };
  }
  if (type === 'reversal') {
    return { prefix: '', toneClass: 'text-gold-300' };
  }
  if (type === 'transfer' || type === 'advance') {
    return { prefix: '', toneClass: 'text-[var(--color-info-text)]' };
  }
  return { prefix: '', toneClass: 'text-[var(--color-text-primary)]' };
}

export const FinTimelineFeed: React.FC<FinTimelineFeedProps> = ({
  entries,
  loading,
  numberFormat,
  reversedIds,
  expandedId,
  onToggleExpand,
  getAccountNames,
  getMetaFlags,
  canReverseEntry,
  onReverse,
  onViewReceipt,
  emptyState,
}) => {
  const fmt = (amt: number) => formatBDTAmount(amt, numberFormat);
  const todayIso = getDhakaIsoDate();
  const yesterdayIso = shiftDhakaIsoDate(-1);

  const dayGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        date: string;
        items: FinLedgerEntry[];
        dayIncome: number;
        dayExpense: number;
        dayLoss: number;
      }
    >();

    for (const entry of entries) {
      const dateKey = entry.date || 'unknown';
      let bucket = map.get(dateKey);
      if (!bucket) {
        bucket = { date: dateKey, items: [], dayIncome: 0, dayExpense: 0, dayLoss: 0 };
        map.set(dateKey, bucket);
      }
      bucket.items.push(entry);

      const isReversed = reversedIds.has(entry.id) || Boolean(entry.reversedByEntryId);
      const isReversal = entry.type === 'reversal' || Boolean(entry.reversesEntryId);
      if (!isReversed && !isReversal) {
        const amt = roundMoney2(entry.amount || entry.totalDebit || 0);
        if (entry.type === 'income' || entry.type === 'sale') {
          bucket.dayIncome = roundMoney2(bucket.dayIncome + amt);
        } else if (entry.type === 'expense') {
          bucket.dayExpense = roundMoney2(bucket.dayExpense + amt);
        } else if (entry.type === 'loss') {
          bucket.dayLoss = roundMoney2(bucket.dayLoss + amt);
        }
      }
    }

    return Array.from(map.values()).map((g) => ({
      ...g,
      dayNet: roundMoney2(g.dayIncome - g.dayExpense - g.dayLoss),
    }));
  }, [entries, reversedIds]);

  const formatGroupTitle = (iso: string): string => {
    if (iso === todayIso) return `আজ · ${formatFinDateLabel(iso, numberFormat)}`;
    if (iso === yesterdayIso) return `গতকাল · ${formatFinDateLabel(iso, numberFormat)}`;
    return formatFinDateLabel(iso, numberFormat);
  };

  if (loading) {
    return (
      <div className="space-y-2.5 p-3 sm:p-4">
        {[1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="h-16 rounded-2xl sm-skeleton" />
        ))}
      </div>
    );
  }

  if (entries.length === 0) {
    return <div className="p-6 sm:p-8">{emptyState}</div>;
  }

  return (
    <div className="space-y-5">
      {dayGroups.map((group) => {
        const netPos = group.dayNet >= 0;
        const netPrefix = group.dayNet > 0 ? '+' : group.dayNet < 0 ? '−' : '';
        const netAbs = Math.abs(group.dayNet);

        return (
          <section key={group.date} className="space-y-2">
            {/* Day Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-1">
              <div className="inline-flex items-center gap-2 text-[12px] font-semibold text-[var(--color-text-secondary)]">
                <CalendarDays size={13} className="text-gold-400 shrink-0" />
                <span>{formatGroupTitle(group.date)}</span>
                <span className="text-[var(--color-text-muted)]" aria-hidden="true">·</span>
                <span className="text-[11px] font-normal text-[var(--color-text-muted)] tabular-nums">
                  {formatCountDisplay(group.items.length, numberFormat)}টি
                </span>
              </div>

              <div
                title="দিনের নিট (আয় − ব্যয় − লস)"
                className="inline-flex items-center gap-1.5 text-[12px] tabular-nums"
              >
                <span className="text-[var(--color-text-muted)]">দিনের নিট:</span>
                <span
                  className={`font-mono font-bold ${
                    group.dayNet === 0
                      ? 'text-[var(--color-text-secondary)]'
                      : netPos
                      ? 'text-[var(--color-success-text)]'
                      : 'text-[var(--color-danger-text)]'
                  }`}
                >
                  {netPrefix}
                  {fmt(netAbs)}
                </span>
              </div>
            </div>

            {/* Day Glass Rows */}
            <div className="space-y-2">
              {group.items.map((entry, rowIdx) => {
                const isExpanded = expandedId === entry.id;
                const isReversed = reversedIds.has(entry.id) || Boolean(entry.reversedByEntryId);
                const isReversal = entry.type === 'reversal' || Boolean(entry.reversesEntryId);
                const hasReceipt = Boolean(entry.receiptUrl || entry.receiptAttached);
                const accountNames = getAccountNames(entry);
                const metaFlags = getMetaFlags(entry, isReversed);
                const amountVal = entry.amount || entry.totalDebit;
                const { prefix, toneClass } = getAmountPrefixAndTone(entry.type);
                const allowReverse = canReverseEntry(entry, isReversed, isReversal);

                return (
                  <div
                    key={entry.id}
                    style={{ '--sm-delay': `${Math.min(rowIdx * 24, 180)}ms` } as React.CSSProperties}
                    className={`sm-glass-card fin-card-hover sm-stagger-item rounded-2xl overflow-hidden ${
                      isReversed ? 'opacity-55 border-gold-500/20' : ''
                    }`}
                  >
                    {/* Main Interactive Row */}
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() => onToggleExpand(entry.id)}
                      className="w-full text-left flex items-stretch gap-3 p-3 sm:px-4 sm:py-2.5 cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-gold-500"
                    >
                      {/* Colored Type Rail */}
                      <span
                        aria-hidden="true"
                        className={`w-1.5 rounded-full shrink-0 my-0.5 ${getRailColorClass(entry.type)}`}
                      />

                      {/* Center Content: Description + Type Badge + Account + Metadata */}
                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span
                            className={`text-[13.5px] sm:text-[14px] font-semibold truncate max-w-full ${
                              isReversed
                                ? 'line-through text-[var(--color-text-muted)]'
                                : 'text-[var(--color-text-primary)]'
                            }`}
                          >
                            {entry.description}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] sm:text-[11.5px]">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10.5px] font-semibold border ${getTypeBadgeClass(
                              entry.type
                            )}`}
                          >
                            {FIN_TYPE_LABELS_BN[entry.type] || entry.type}
                          </span>

                          {entry.category && (
                            <>
                              <span className="text-[var(--color-text-muted)]" aria-hidden="true">·</span>
                              <span className="text-[var(--color-text-secondary)] truncate max-w-[160px]">
                                {entry.category}
                              </span>
                            </>
                          )}

                          {/* Account Chip(s) */}
                          {accountNames.length > 0 ? (
                            accountNames.map((name, idx) => (
                              <span
                                key={`${entry.id}_acc_${idx}`}
                                className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-white/[0.06] text-[var(--color-text-secondary)] border border-[var(--color-border-subtle)]"
                              >
                                {name}
                              </span>
                            ))
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-white/[0.05] text-[var(--color-text-muted)] border border-[var(--color-border-subtle)]">
                              নন-ক্যাশ
                            </span>
                          )}

                          {metaFlags.map((flag) => (
                            <span
                              key={`${entry.id}_flag_${flag}`}
                              className={`text-[11px] ${
                                flag === 'রিভার্সড'
                                  ? 'text-gold-300 font-semibold'
                                  : 'text-[var(--color-text-muted)]'
                              }`}
                            >
                              · {flag}
                            </span>
                          ))}
                        </div>
                      </div>

                      {/* Right: Amount + Expand Chevron */}
                      <div className="flex items-center gap-2 shrink-0 self-center">
                        <div
                          className={`text-[14px] sm:text-[15px] font-mono font-bold tabular-nums whitespace-nowrap ${
                            isReversed
                              ? 'line-through text-[var(--color-text-muted)]'
                              : toneClass
                          }`}
                        >
                          {prefix}
                          {fmt(amountVal)}
                        </div>
                        <span className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--color-text-muted)] bg-white/[0.06]">
                          {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                        </span>
                      </div>
                    </button>

                    {/* Expanded Details Drawer: Dr/Cr, Reference & Actions */}
                    {isExpanded && (
                      <div className="border-t border-[var(--color-border-subtle)] bg-dark-bg/65 px-4 py-3 space-y-3 sm-page-enter">
                        {/* Reference & Note Meta */}
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--color-text-muted)]">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span>
                              রেফারেন্স: <code className="font-mono text-[var(--color-text-primary)]">{entry.id}</code>
                            </span>
                            {entry.source?.preOrderNumber && (
                              <span>অর্ডার: <strong className="font-mono text-[var(--color-text-primary)]">{entry.source.preOrderNumber}</strong></span>
                            )}
                            {entry.source?.customerName && (
                              <span>গ্রাহক: <span className="text-[var(--color-text-secondary)]">{entry.source.customerName}</span></span>
                            )}
                            <span>এন্ট্রিদাতা: <span className="text-[var(--color-text-secondary)]">{entry.createdByName}</span></span>
                          </div>
                          <span className="font-mono font-semibold text-[var(--color-success-text)] tabular-nums">
                            Dr {fmt(entry.totalDebit)} = Cr {fmt(entry.totalCredit)}
                          </span>
                        </div>

                        {(entry.note || entry.reversalReason) && (
                          <div className="text-[12px] text-[var(--color-text-secondary)] space-y-0.5">
                            {entry.note && <div>নোট: {entry.note}</div>}
                            {entry.reversalReason && (
                              <div className="text-[var(--color-danger-text)]">
                                রিভার্সের কারণ: {entry.reversalReason}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Dr/Cr Breakdown Lines */}
                        <div className="rounded-xl border border-[var(--color-border-primary)] bg-dark-card/85 divide-y divide-[var(--color-border-subtle)]">
                          {entry.lines.map((line, idx) => (
                            <div
                              key={`${entry.id}_dl_${idx}`}
                              className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[12px]"
                            >
                              <div className="min-w-0 flex items-center gap-2">
                                <span
                                  title={`COA ${line.coaCode}`}
                                  className="font-mono text-[11px] text-[var(--color-text-muted)] shrink-0"
                                >
                                  {line.coaCode}
                                </span>
                                <span className="font-medium text-[var(--color-text-primary)] truncate">
                                  {line.coaName}
                                </span>
                                {line.memo && (
                                  <span className="text-[11px] text-[var(--color-text-muted)] truncate max-w-[200px]">
                                    · {line.memo}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-3 font-mono tabular-nums text-[12px] shrink-0">
                                {line.debit > 0 && (
                                  <span className="font-semibold text-[var(--color-success-text)]">
                                    Dr {fmt(line.debit)}
                                  </span>
                                )}
                                {line.credit > 0 && (
                                  <span className="font-semibold text-[var(--color-warning-text)]">
                                    Cr {fmt(line.credit)}
                                  </span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>

                        {/* Actions: Receipt & Reverse */}
                        {(hasReceipt || allowReverse) && (
                          <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
                            {hasReceipt && (
                              <button
                                type="button"
                                onClick={() => onViewReceipt(entry)}
                                className="sm-btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12px] font-semibold bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] border border-[var(--color-border-primary)] cursor-pointer"
                              >
                                <FileImage size={13} />
                                <span>রসিদ দেখুন</span>
                              </button>
                            )}
                            {allowReverse && (
                              <button
                                type="button"
                                onClick={() => onReverse(entry)}
                                className="sm-btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12px] font-semibold bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] hover:opacity-90 border border-[var(--color-danger-border)] cursor-pointer"
                              >
                                <RotateCcw size={13} />
                                <span>Reverse</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
};

export default FinTimelineFeed;
