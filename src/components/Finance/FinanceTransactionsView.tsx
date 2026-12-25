import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { DocumentSnapshot } from 'firebase/firestore';
import {
  BookOpen,
  Search,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  AlertCircle,
  CheckCircle2,
  FileImage,
  X,
} from 'lucide-react';
import type {
  FinAccount,
  FinCategory,
  FinLedgerEntry,
  FinLedgerEntryType,
  FinLedgerSummaryAggregations,
  FinSettings,
  UserProfile,
} from '../../types';
import {
  getDefaultFinSettings,
  getFinAccounts,
  getFinCategories,
  getFinLedgerSummaryAggregations,
  getFinSettings,
  getLedgerPage,
  getReversedEntryIdsSet,
  reverseLedgerEntryTransaction,
} from '../../finance/finDb';
import { resolveCashAccountIdForCoa } from '../../finance/chartOfAccounts';
import { formatBDTAmount, formatFinDateLabel } from '../../finance/format';
import {
  getDhakaDayRange,
  getDhakaMonthRange,
  getDhakaWeekRange,
} from '../../utils/dhakaDate';
import { Badge, Button, Card, EmptyState, Modal, useToast } from '../../design-system';
import { FinanceHeaderBar, FinanceTabId } from './FinanceHeaderBar';
import { FinReceiptModal } from './FinReceiptModal';
import { FinSummaryStrip } from './FinSummaryStrip';

interface FinanceTransactionsViewProps {
  user: UserProfile;
  onNavigate: (tab: FinanceTabId) => void;
}

const PAGE_SIZE = 30;

const ENTRY_TYPE_OPTIONS: Array<{ value: FinLedgerEntryType | 'all'; label: string }> = [
  { value: 'all', label: 'All Types' },
  { value: 'opening', label: 'Opening' },
  { value: 'capital', label: 'Capital' },
  { value: 'income', label: 'Income' },
  { value: 'expense', label: 'Expense' },
  { value: 'loss', label: 'Loss' },
  { value: 'transfer', label: 'Transfer' },
  { value: 'reversal', label: 'Reversal' },
  { value: 'sale', label: 'Sale' },
  { value: 'advance', label: 'Advance' },
  { value: 'courier_settlement', label: 'Courier Settlement' },
  { value: 'supplier_payment', label: 'Supplier Payment' },
  { value: 'adjustment', label: 'Adjustment' },
];

export const FinanceTransactionsView: React.FC<FinanceTransactionsViewProps> = ({
  user,
  onNavigate,
}) => {
  const { showToast } = useToast();
  const [settings, setSettings] = useState<FinSettings>(getDefaultFinSettings);
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [categories, setCategories] = useState<FinCategory[]>([]);
  const [entries, setEntries] = useState<FinLedgerEntry[]>([]);
  const [reversedIds, setReversedIds] = useState<Set<string>>(() => new Set());
  const [summary, setSummary] = useState<FinLedgerSummaryAggregations | null>(null);
  const [loading, setLoading] = useState(true);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Filters (default: This Month in Asia/Dhaka to avoid full-history reads on open)
  const [datePreset, setDatePreset] = useState<'today' | 'week' | 'month' | 'all' | 'custom'>('month');
  const [startDate, setStartDate] = useState(() => getDhakaMonthRange().startIso);
  const [endDate, setEndDate] = useState(() => getDhakaMonthRange().endIso);
  const [accountFilter, setAccountFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState<FinLedgerEntryType | 'all'>('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [searchText, setSearchText] = useState('');

  // Cursor pagination state
  const [cursorStack, setCursorStack] = useState<Array<DocumentSnapshot | null>>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [lastDoc, setLastDoc] = useState<DocumentSnapshot | null>(null);

  // Row expansion, Receipt & Reversal modal
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [receiptTarget, setReceiptTarget] = useState<FinLedgerEntry | null>(null);
  const [reverseTarget, setReverseTarget] = useState<FinLedgerEntry | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reverseAllowOverdraft, setReverseAllowOverdraft] = useState(false);
  const [reverseOverdraftReason, setReverseOverdraftReason] = useState('');
  const [reversing, setReversing] = useState(false);
  const [reverseError, setReverseError] = useState<string | null>(null);

  const loadMeta = useCallback(async (forceRefresh = false) => {
    const [loadedSettings, loadedAccounts, loadedCategories, loadedReversed] = await Promise.all([
      getFinSettings({ forceRefresh }),
      getFinAccounts({ forceRefresh }),
      getFinCategories({ forceRefresh }),
      getReversedEntryIdsSet({ forceRefresh }),
    ]);
    setSettings(loadedSettings);
    setAccounts(loadedAccounts);
    setCategories(loadedCategories);
    setReversedIds(loadedReversed);
    return loadedReversed;
  }, []);

  const loadPage = useCallback(
    async (targetPageIndex: number, cursor: DocumentSnapshot | null, forceMetaRefresh = false) => {
      setLoading(true);
      setSummaryLoading(true);
      setErrorMsg(null);
      try {
        let revSet = reversedIds;
        if (forceMetaRefresh || accounts.length === 0 || categories.length === 0) {
          revSet = await loadMeta(forceMetaRefresh);
        }
        const page = await getLedgerPage({
          pageSize: PAGE_SIZE,
          cursor,
          startDate: startDate || undefined,
          endDate: endDate || undefined,
          accountId: accountFilter,
          type: typeFilter,
          category: categoryFilter,
        });
        setEntries(page.entries);
        setHasMore(page.hasMore);
        setLastDoc(page.lastDoc);
        setPageIndex(targetPageIndex);

        const agg = await getFinLedgerSummaryAggregations({
          startDate: startDate || undefined,
          endDate: endDate || undefined,
          accountId: accountFilter,
          type: typeFilter,
          category: categoryFilter,
          loadedPageEntries: targetPageIndex === 0 ? page.entries : undefined,
          loadedHasMore: targetPageIndex === 0 ? page.hasMore : undefined,
          reversedIds: revSet,
          forceRefresh: forceMetaRefresh,
        });
        setSummary(agg);
      } catch (err: any) {
        let msg = err?.message || 'Failed to load ledger transactions.';
        try {
          const parsed = JSON.parse(msg);
          if (parsed?.error) msg = parsed.error;
        } catch {
          // ignore
        }
        setErrorMsg(msg);
        showToast(msg, 'error');
      } finally {
        setLoading(false);
        setSummaryLoading(false);
      }
    },
    [
      accounts.length,
      accountFilter,
      categories.length,
      categoryFilter,
      endDate,
      loadMeta,
      reversedIds,
      showToast,
      startDate,
      typeFilter,
    ]
  );

  useEffect(() => {
    setCursorStack([null]);
    void loadPage(0, null, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDate, endDate, accountFilter, typeFilter, categoryFilter]);

  useEffect(() => {
    if (!toastMsg) return;
    const timer = setTimeout(() => setToastMsg(null), 4000);
    return () => clearTimeout(timer);
  }, [toastMsg]);

  const fmt = useCallback(
    (amt: number) => formatBDTAmount(amt, settings.numberFormat),
    [settings.numberFormat]
  );

  const accountNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const acc of accounts) {
      map.set(acc.id, acc.name);
    }
    return map;
  }, [accounts]);

  const visibleEntries = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((entry) => {
      if (entry.description.toLowerCase().includes(q)) return true;
      if (entry.id.toLowerCase().includes(q)) return true;
      if (entry.source?.preOrderNumber?.toLowerCase().includes(q)) return true;
      if (entry.source?.customerName?.toLowerCase().includes(q)) return true;
      return (entry.lines || []).some(
        (line) =>
          line.coaName.toLowerCase().includes(q) ||
          line.coaCode.toLowerCase().includes(q) ||
          (line.memo || '').toLowerCase().includes(q)
      );
    });
  }, [entries, searchText]);

  const handleNextPage = () => {
    if (!hasMore || !lastDoc || loading) return;
    const nextIdx = pageIndex + 1;
    const nextStack = [...cursorStack.slice(0, nextIdx), lastDoc];
    setCursorStack(nextStack);
    void loadPage(nextIdx, lastDoc, false);
  };

  const handlePrevPage = () => {
    if (pageIndex <= 0 || loading) return;
    const prevIdx = pageIndex - 1;
    const prevCursor = cursorStack[prevIdx] ?? null;
    void loadPage(prevIdx, prevCursor, false);
  };

  const handleRefresh = () => {
    setCursorStack([null]);
    void loadPage(0, null, true);
  };

  const applyDatePreset = (preset: 'today' | 'week' | 'month' | 'all' | 'custom') => {
    setDatePreset(preset);
    if (preset === 'today') {
      const r = getDhakaDayRange();
      setStartDate(r.startIso);
      setEndDate(r.endIso);
    } else if (preset === 'week') {
      const r = getDhakaWeekRange(new Date(), 6);
      setStartDate(r.startIso);
      setEndDate(r.endIso);
    } else if (preset === 'month') {
      const r = getDhakaMonthRange();
      setStartDate(r.startIso);
      setEndDate(r.endIso);
    } else if (preset === 'all') {
      setStartDate('');
      setEndDate('');
    }
  };

  const clearFilters = () => {
    const r = getDhakaMonthRange();
    setDatePreset('month');
    setStartDate(r.startIso);
    setEndDate(r.endIso);
    setAccountFilter('all');
    setTypeFilter('all');
    setCategoryFilter('all');
    setSearchText('');
  };

  const reversePredictedNegativeAccounts = useMemo(() => {
    if (!reverseTarget) return [] as Array<{ id: string; name: string; after: number }>;
    const deltas = new Map<string, number>();
    for (const l of reverseTarget.lines || []) {
      const accId = resolveCashAccountIdForCoa(l.coaCode, l.cashAccountId);
      if (!accId || accId === 'cash_in_hand') continue;
      // Original line delta was (debit - credit), so reversal delta is (credit - debit)
      const delta = Number(l.credit || 0) - Number(l.debit || 0);
      deltas.set(accId, (deltas.get(accId) || 0) + delta);
    }
    const list: Array<{ id: string; name: string; after: number }> = [];
    for (const [accId, delta] of deltas.entries()) {
      if (delta >= 0) continue;
      const acc = accounts.find((a) => a.id === accId);
      const before = acc ? Number(acc.currentBalance || 0) : 0;
      const after = Math.round((before + delta) * 100) / 100;
      if (after < 0) {
        list.push({ id: accId, name: acc?.name || accId, after });
      }
    }
    return list;
  }, [reverseTarget, accounts]);

  const openReverseModal = (entry: FinLedgerEntry) => {
    setReverseTarget(entry);
    setReverseReason('');
    setReverseAllowOverdraft(false);
    setReverseOverdraftReason('');
    setReverseError(null);
  };

  const handleConfirmReverse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseTarget) return;
    if (reverseReason.trim().length < 3) {
      setReverseError('Please provide a clear reason (at least 3 characters).');
      return;
    }
    if (reversePredictedNegativeAccounts.length > 0 && !reverseAllowOverdraft) {
      setReverseError(
        `Reversing this entry makes ${reversePredictedNegativeAccounts.map((a) => `${a.name} (${fmt(a.after)})`).join(', ')} negative. Enable the Super Admin override below with a reason if intentional.`
      );
      return;
    }
    if (reverseAllowOverdraft && !reverseOverdraftReason.trim()) {
      setReverseError('Please enter a mandatory Super Admin override reason.');
      return;
    }
    setReversing(true);
    setReverseError(null);
    try {
      await reverseLedgerEntryTransaction(
        {
          entryId: reverseTarget.id,
          reason: reverseReason,
          overdraftOverrideReason: reverseAllowOverdraft
            ? reverseOverdraftReason.trim()
            : undefined,
        },
        user
      );
      setReverseTarget(null);
      setToastMsg('Reversal entry appended to ledger and account balances updated.');
      showToast('Reversal entry appended to ledger and account balances updated.', 'success');
      setCursorStack([null]);
      await loadPage(0, null, true);
    } catch (err: any) {
      let msg = err?.message || 'Could not reverse ledger entry.';
      try {
        const parsed = JSON.parse(msg);
        if (parsed?.error) msg = parsed.error;
      } catch {
        // plain string
      }
      setReverseError(msg);
      showToast(msg, 'error');
    } finally {
      setReversing(false);
    }
  };

  const getTypeBadgeVariant = (type: FinLedgerEntryType) => {
    if (type === 'capital' || type === 'income' || type === 'sale' || type === 'courier_settlement') return 'success';
    if (type === 'loss' || type === 'reversal') return 'danger';
    if (type === 'expense' || type === 'supplier_payment') return 'warning';
    if (type === 'transfer' || type === 'advance') return 'info';
    return 'gold';
  };

  const allCategoryFilterOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const c of categories) {
      if (!seen.has(c.name)) {
        seen.add(c.name);
        out.push(c.name);
      }
    }
    return out;
  }, [categories]);

  const hasActiveFilters =
    Boolean(startDate) ||
    Boolean(endDate) ||
    accountFilter !== 'all' ||
    typeFilter !== 'all' ||
    categoryFilter !== 'all' ||
    Boolean(searchText.trim());

  return (
    <div className="space-y-4">
      <FinanceHeaderBar
        activeTab="fin_transactions"
        onNavigate={onNavigate}
        settings={settings}
        loading={loading}
        onRefresh={handleRefresh}
        numberFormat={settings.numberFormat}
      />

      {toastMsg && (
        <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 size={14} className="shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
          <AlertCircle size={14} className="shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Shared Summary Strip (matches Income & Expense aggregations) */}
      <FinSummaryStrip
        summary={summary}
        loading={summaryLoading}
        numberFormat={settings.numberFormat}
        activeCategoryFilter={categoryFilter}
        onCategoryClick={(cat) => setCategoryFilter(cat)}
        showTransferTotal
      />

      {/* Filter Toolbar */}
      <Card padding="sm">
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex flex-wrap items-center gap-1 bg-slate-100 dark:bg-slate-950/80 p-1 rounded-xl border border-slate-200/80 dark:border-slate-800">
              {(
                [
                  { id: 'all', label: 'All Time' },
                  { id: 'today', label: 'Today' },
                  { id: 'week', label: 'This Week (Sat)' },
                  { id: 'month', label: 'This Month' },
                  { id: 'custom', label: 'Custom' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyDatePreset(p.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                    datePreset === p.id
                      ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {hasActiveFilters && (
              <Button variant="ghost" size="xs" onClick={clearFilters} leftIcon={<X size={12} />}>
                Clear
              </Button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end">
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                From Date
              </label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => {
                  setDatePreset('custom');
                  setStartDate(e.target.value);
                }}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                To Date
              </label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => {
                  setDatePreset('custom');
                  setEndDate(e.target.value);
                }}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                Account
              </label>
              <select
                value={accountFilter}
                onChange={(e) => setAccountFilter(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              >
                <option value="all">All Accounts</option>
                {accounts
                  .filter((acc) => acc.id !== 'cash_in_hand' || Math.abs(acc.currentBalance || 0) > 0.001)
                  .map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name}
                      {acc.currentBalance < 0 ? ' (Negative)' : ''}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                Entry Type
              </label>
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as FinLedgerEntryType | 'all')}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              >
                {ENTRY_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                Category
              </label>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              >
                <option value="all">All Categories</option>
                {allCategoryFilterOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                Search
              </label>
              <div className="relative">
                <Search
                  size={13}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
                />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Search description, COA, PO..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-8 pr-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
                />
              </div>
            </div>
          </div>
        </div>
      </Card>

      {/* Ledger Table & Mobile List */}
      <Card padding="none">
        {loading ? (
          <div className="p-6 space-y-2.5">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-12 rounded-xl bg-slate-100 dark:bg-slate-800/60 animate-pulse"
              />
            ))}
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<BookOpen size={24} />}
              title="No Ledger Entries Found"
              description={
                settings.openingConfirmed
                  ? 'No entries matched the active filters.'
                  : 'Opening balances have not been confirmed yet. Open the Opening Balances wizard to seed the ledger.'
              }
              action={
                !settings.openingConfirmed ? (
                  <Button variant="primary" size="sm" onClick={() => onNavigate('fin_opening')}>
                    Go to Opening Wizard
                  </Button>
                ) : hasActiveFilters ? (
                  <Button variant="secondary" size="sm" onClick={clearFilters}>
                    Reset Filters
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                    <th className="py-2.5 px-3.5">Date</th>
                    <th className="py-2.5 px-3">Type &amp; Flags</th>
                    <th className="py-2.5 px-3">Description &amp; Reference</th>
                    <th className="py-2.5 px-3">Cash / Bank Account</th>
                    <th className="py-2.5 px-3 text-right">Amount (Dr = Cr)</th>
                    <th className="py-2.5 px-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                  {visibleEntries.map((entry) => {
                    const isExpanded = expandedId === entry.id;
                    const isReversed = reversedIds.has(entry.id) || Boolean(entry.reversedByEntryId);
                    const isReversal = entry.type === 'reversal' || Boolean(entry.reversesEntryId);
                    return (
                      <React.Fragment key={entry.id}>
                        <tr
                          className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors ${
                            isReversed ? 'opacity-70' : ''
                          }`}
                        >
                          <td className="py-2.5 px-3.5 font-mono whitespace-nowrap text-slate-700 dark:text-slate-300">
                            {formatFinDateLabel(entry.date, settings.numberFormat)}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="flex flex-wrap items-center gap-1">
                              <Badge variant={getTypeBadgeVariant(entry.type)} size="xs">
                                {entry.type.replace(/_/g, ' ')}
                              </Badge>
                              {entry.isHistorical && (
                                <Badge variant="info" size="xs">
                                  Historical
                                </Badge>
                              )}
                              {entry.isOpening && (
                                <Badge variant="gold" size="xs">
                                  Opening
                                </Badge>
                              )}
                              {entry.isPreOpening && !entry.isHistorical && (
                                <Badge variant="neutral" size="xs">
                                  Pre-Opening (Before 2026-12-01)
                                </Badge>
                              )}
                              {entry.historicalDateApprox && (
                                <Badge variant="warning" size="xs">
                                  তারিখ আনুমানিক
                                </Badge>
                              )}
                              {isReversed && (
                                <Badge variant="danger" size="xs">
                                  Reversed
                                </Badge>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 max-w-md">
                            <div className="font-medium text-slate-900 dark:text-slate-100">
                              {entry.description}
                            </div>
                            {entry.source?.preOrderNumber && (
                              <div className="text-[11px] text-amber-700 dark:text-amber-300 mt-0.5">
                                Linked Pre-Order: {entry.source.preOrderNumber}
                                {entry.source.customerName ? ` (${entry.source.customerName})` : ''}
                              </div>
                            )}
                            {entry.reversalReason && (
                              <div className="text-[11px] text-rose-700 dark:text-rose-300 mt-0.5">
                                Reason: {entry.reversalReason}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                            {entry.accountIds.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {entry.accountIds.map((id) => (
                                  <Badge key={id} variant="neutral" size="xs">
                                    {accountNameMap.get(id) || id}
                                  </Badge>
                                ))}
                              </div>
                            ) : (
                              <span className="text-[11px] text-slate-400 italic">
                                Non-cash / Equity
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums whitespace-nowrap text-slate-900 dark:text-white">
                            {fmt(entry.totalDebit)}
                          </td>
                          <td className="py-2.5 px-3.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              {(entry.receiptUrl || entry.receiptAttached) && (
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  onClick={() => setReceiptTarget(entry)}
                                  leftIcon={<FileImage size={12} />}
                                >
                                  Receipt
                                </Button>
                              )}
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                                leftIcon={
                                  isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />
                                }
                              >
                                Dr/Cr
                              </Button>
                              {!isReversed && !isReversal && (
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  onClick={() => openReverseModal(entry)}
                                  leftIcon={<RotateCcw size={12} />}
                                >
                                  Reverse
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-slate-50/90 dark:bg-slate-950/60">
                            <td colSpan={6} className="px-4 py-3">
                              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                                  <span>
                                    Voucher ID: <code className="font-mono">{entry.id}</code> • Created by{' '}
                                    <strong className="text-slate-700 dark:text-slate-200">
                                      {entry.createdByName}
                                    </strong>
                                  </span>
                                  <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                                    Balanced: Dr {fmt(entry.totalDebit)} = Cr {fmt(entry.totalCredit)}
                                  </span>
                                </div>
                                <div className="overflow-x-auto">
                                  <table className="w-full text-[11px] border-collapse">
                                    <thead>
                                      <tr className="border-b border-slate-100 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                                        <th className="py-1 px-2">COA</th>
                                        <th className="py-1 px-2">Account</th>
                                        <th className="py-1 px-2">Category</th>
                                        <th className="py-1 px-2">Memo</th>
                                        <th className="py-1 px-2 text-right">Debit</th>
                                        <th className="py-1 px-2 text-right">Credit</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                                      {entry.lines.map((line, idx) => (
                                        <tr key={`${entry.id}_l_${idx}`}>
                                          <td className="py-1.5 px-2 font-mono text-slate-500 dark:text-slate-400">
                                            {line.coaCode}
                                          </td>
                                          <td className="py-1.5 px-2 font-semibold text-slate-800 dark:text-slate-200">
                                            {line.coaName}
                                          </td>
                                          <td className="py-1.5 px-2 uppercase text-[10px] text-slate-500">
                                            {line.category}
                                          </td>
                                          <td className="py-1.5 px-2 text-slate-500 dark:text-slate-400">
                                            {line.memo || '—'}
                                          </td>
                                          <td className="py-1.5 px-2 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                                            {line.debit > 0 ? fmt(line.debit) : '—'}
                                          </td>
                                          <td className="py-1.5 px-2 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                                            {line.credit > 0 ? fmt(line.credit) : '—'}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
              {visibleEntries.map((entry) => {
                const isExpanded = expandedId === entry.id;
                const isReversed = reversedIds.has(entry.id) || Boolean(entry.reversedByEntryId);
                const isReversal = entry.type === 'reversal' || Boolean(entry.reversesEntryId);
                return (
                  <div key={entry.id} className="p-3.5 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          {formatFinDateLabel(entry.date, settings.numberFormat)}
                        </div>
                        <div className="text-xs font-semibold text-slate-900 dark:text-white">
                          {entry.description}
                        </div>
                      </div>
                      <div className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-white shrink-0">
                        {fmt(entry.totalDebit)}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1">
                      <Badge variant={getTypeBadgeVariant(entry.type)} size="xs">
                        {entry.type.replace(/_/g, ' ')}
                      </Badge>
                      {entry.isHistorical && (
                        <Badge variant="info" size="xs">Historical</Badge>
                      )}
                      {entry.isOpening && (
                        <Badge variant="gold" size="xs">Opening</Badge>
                      )}
                      {entry.isPreOpening && !entry.isHistorical && (
                        <Badge variant="neutral" size="xs">Pre-Opening (Before 2026-12-01)</Badge>
                      )}
                      {entry.historicalDateApprox && (
                        <Badge variant="warning" size="xs">তারিখ আনুমানিক</Badge>
                      )}
                      {isReversed && <Badge variant="danger" size="xs">Reversed</Badge>}
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                          leftIcon={isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                        >
                          {isExpanded ? 'Hide Dr/Cr' : 'Inspect Dr/Cr'}
                        </Button>
                        {(entry.receiptUrl || entry.receiptAttached) && (
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => setReceiptTarget(entry)}
                            leftIcon={<FileImage size={12} />}
                          >
                            Receipt
                          </Button>
                        )}
                      </div>
                      {!isReversed && !isReversal && (
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => openReverseModal(entry)}
                          leftIcon={<RotateCcw size={12} />}
                        >
                          Reverse
                        </Button>
                      )}
                    </div>

                    {isExpanded && (
                      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2.5 space-y-1.5">
                        {entry.lines.map((line, idx) => (
                          <div key={`${entry.id}_ml_${idx}`} className="flex items-center justify-between text-[11px]">
                            <span className="text-slate-700 dark:text-slate-300">
                              {line.coaCode} · {line.coaName}
                            </span>
                            <span className="font-mono tabular-nums font-semibold">
                              {line.debit > 0 ? `Dr ${fmt(line.debit)}` : `Cr ${fmt(line.credit)}`}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* Cursor Pagination Footer */}
        <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/60 dark:bg-slate-950/30 text-xs">
          <span className="text-slate-500 dark:text-slate-400">
            Page {pageIndex + 1} • Showing {visibleEntries.length} of {entries.length} loaded (max {PAGE_SIZE}/page)
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="xs"
              disabled={pageIndex === 0 || loading}
              onClick={handlePrevPage}
              leftIcon={<ChevronLeft size={13} />}
            >
              Previous
            </Button>
            <Button
              variant="secondary"
              size="xs"
              disabled={!hasMore || loading}
              onClick={handleNextPage}
              rightIcon={<ChevronRight size={13} />}
            >
              Next
            </Button>
          </div>
        </div>
      </Card>

      {/* Reverse Entry Modal */}
      <Modal
        isOpen={Boolean(reverseTarget)}
        onClose={() => !reversing && setReverseTarget(null)}
        title="Reverse Ledger Entry"
        subtitle="Ledger rows are append-only and never deleted. Reversal posts an opposite double-entry voucher and restores any cash/bank account movement."
        size="sm"
      >
        <form onSubmit={handleConfirmReverse} className="space-y-3">
          {reverseError && (
            <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
              {reverseError}
            </div>
          )}

          {reverseTarget && (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1 text-xs">
              <div className="font-bold text-slate-900 dark:text-white">
                {reverseTarget.description}
              </div>
              <div className="text-slate-500 dark:text-slate-400 font-mono">
                {reverseTarget.date} • {fmt(reverseTarget.totalDebit)}
              </div>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Mandatory Reversal Reason *
            </label>
            <textarea
              required
              rows={3}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="Explain why this entry is being reversed..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>

          {reversePredictedNegativeAccounts.length > 0 && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800 space-y-2 text-xs">
              <div className="font-bold text-rose-800 dark:text-rose-300">
                Negative Balance Warning:{' '}
                {reversePredictedNegativeAccounts.map((a) => `${a.name} → ${fmt(a.after)}`).join(', ')}
              </div>
              <label className="inline-flex items-center gap-2 font-semibold text-rose-900 dark:text-rose-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reverseAllowOverdraft}
                  onChange={(e) => setReverseAllowOverdraft(e.target.checked)}
                  className="rounded border-rose-400"
                />
                <span>Super Admin Override: Allow negative balance</span>
              </label>
              {reverseAllowOverdraft && (
                <input
                  type="text"
                  required
                  value={reverseOverdraftReason}
                  onChange={(e) => setReverseOverdraftReason(e.target.value)}
                  placeholder="Mandatory overdraft override reason (audited)..."
                  className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              )}
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button type="button" variant="ghost" size="sm" onClick={() => setReverseTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" size="sm" isLoading={reversing} leftIcon={<RotateCcw size={13} />}>
              Append Reversal Entry
            </Button>
          </div>
        </form>
      </Modal>

      {/* Lazy Receipt Viewer Modal */}
      <FinReceiptModal entry={receiptTarget} onClose={() => setReceiptTarget(null)} />
    </div>
  );
};

export default FinanceTransactionsView;
