import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { DocumentSnapshot } from 'firebase/firestore';
import {
  AlertCircle,
  BookOpenCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  FileText,
  RotateCcw,
  Search,
  SlidersHorizontal,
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
  exportFinanceTableToExcel,
  exportFinanceTableToPdf,
} from '../../finance/salesAnalytics';
import {
  getDhakaDayRange,
  getDhakaIsoDate,
  getDhakaMonthRange,
  getDhakaWeekRange,
} from '../../utils/dhakaDate';
import { Button, Modal, useToast } from '../../design-system';
import { FinanceShell, type FinanceTabId } from './FinanceShell';
import { FinReceiptModal } from './FinReceiptModal';
import { FinResponsiveSheet } from './FinResponsiveSheet';
import { FinTimelineFeed } from './FinTimelineFeed';
import { AnimatedMoney, FIN_TYPE_LABELS_BN, formatCountDisplay } from './finUiKit';

interface FinanceTransactionsViewProps {
  user: UserProfile;
  onNavigate: (tab: FinanceTabId) => void;
}

const PAGE_SIZE = 30;

const ENTRY_TYPE_OPTIONS: Array<{ value: FinLedgerEntryType | 'all'; label: string }> = [
  { value: 'all', label: 'সব ধরন' },
  { value: 'opening', label: FIN_TYPE_LABELS_BN.opening },
  { value: 'capital', label: FIN_TYPE_LABELS_BN.capital },
  { value: 'income', label: FIN_TYPE_LABELS_BN.income },
  { value: 'expense', label: FIN_TYPE_LABELS_BN.expense },
  { value: 'loss', label: FIN_TYPE_LABELS_BN.loss },
  { value: 'transfer', label: FIN_TYPE_LABELS_BN.transfer },
  { value: 'reversal', label: FIN_TYPE_LABELS_BN.reversal },
  { value: 'sale', label: FIN_TYPE_LABELS_BN.sale },
  { value: 'advance', label: FIN_TYPE_LABELS_BN.advance },
  { value: 'courier_settlement', label: FIN_TYPE_LABELS_BN.courier_settlement },
  { value: 'supplier_payment', label: FIN_TYPE_LABELS_BN.supplier_payment },
  { value: 'adjustment', label: FIN_TYPE_LABELS_BN.adjustment },
];

const DATE_PRESET_LABELS: Array<{
  id: 'all' | 'today' | 'week' | 'month' | 'custom';
  label: string;
}> = [
  { id: 'all', label: 'সব' },
  { id: 'today', label: 'আজ' },
  { id: 'week', label: 'এই সপ্তাহ' },
  { id: 'month', label: 'এই মাস' },
  { id: 'custom', label: 'কাস্টম' },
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
  const [exportingFormat, setExportingFormat] = useState<'excel' | 'pdf' | null>(null);

  // Filters (default: This Month in Asia/Dhaka to avoid full-history reads on open)
  const [datePreset, setDatePreset] = useState<'today' | 'week' | 'month' | 'all' | 'custom'>('month');
  const [startDate, setStartDate] = useState(() => getDhakaMonthRange().startIso);
  const [endDate, setEndDate] = useState(() => getDhakaMonthRange().endIso);
  const [accountFilter, setAccountFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState<FinLedgerEntryType | 'all'>('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [searchText, setSearchText] = useState('');
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);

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
        let msg = err?.message || 'লেনদেন লোড করা যায়নি।';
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

  const buildFilterSummaryText = useCallback(() => {
    const parts: string[] = [];
    if (startDate || endDate) parts.push(`তারিখ: ${startDate || 'শুরু'} থেকে ${endDate || 'আজ'}`);
    else parts.push('সময়: সব');
    if (typeFilter !== 'all') parts.push(`ধরন: ${FIN_TYPE_LABELS_BN[typeFilter]}`);
    if (accountFilter !== 'all') parts.push(`অ্যাকাউন্ট: ${accountNameMap.get(accountFilter) || accountFilter}`);
    if (categoryFilter !== 'all') parts.push(`ক্যাটাগরি: ${categoryFilter}`);
    if (searchText.trim()) parts.push(`খোঁজ: "${searchText.trim()}"`);
    return parts.join(' | ');
  }, [accountFilter, accountNameMap, categoryFilter, endDate, searchText, startDate, typeFilter]);

  const handleExport = async (format: 'excel' | 'pdf') => {
    if (visibleEntries.length === 0) {
      showToast('এক্সপোর্ট করার মতো কোনো লেনদেন নেই।', 'warning');
      return;
    }
    setExportingFormat(format);
    try {
      const columns = [
        { key: 'date', header: 'তারিখ', width: 14 },
        { key: 'type', header: 'ধরন', width: 16 },
        { key: 'description', header: 'বিবরণ', width: 34 },
        { key: 'account', header: 'অ্যাকাউন্ট', width: 20 },
        { key: 'amount', header: 'পরিমাণ (৳)', width: 14, numeric: true },
        { key: 'status', header: 'অবস্থা', width: 14 },
      ];
      const rows = visibleEntries.map((entry) => {
        const isReversed = reversedIds.has(entry.id) || Boolean(entry.reversedByEntryId);
        const accLabel =
          entry.accountIds.length > 0
            ? entry.accountIds.map((id) => accountNameMap.get(id) || id).join(', ')
            : 'নন-ক্যাশ';
        const statusFlags: string[] = [];
        if (isReversed) statusFlags.push('রিভার্সড');
        if (entry.isHistorical) statusFlags.push('Historical');
        if (entry.historicalDateApprox) statusFlags.push('তারিখ আনুমানিক');
        return {
          date: entry.date,
          type: FIN_TYPE_LABELS_BN[entry.type] || entry.type,
          description: entry.description,
          account: accLabel,
          amount: entry.totalDebit,
          status: statusFlags.join(', ') || 'সক্রিয়',
        };
      });
      const dateTag = getDhakaIsoDate();
      const filterSummary = buildFilterSummaryText();

      if (format === 'excel') {
        await exportFinanceTableToExcel({
          title: 'SAT লেনদেন তালিকা',
          filename: `sat-transactions-${dateTag}.xlsx`,
          filterSummary,
          columns,
          rows,
        });
        showToast('Excel ফাইল ডাউনলোড হয়েছে।', 'success');
      } else {
        await exportFinanceTableToPdf({
          title: 'SAT লেনদেন তালিকা',
          filename: `sat-transactions-${dateTag}.pdf`,
          filterSummary,
          columns,
          rows,
          kpis: [
            { label: 'মোট আয়', value: fmt(summary?.totalIncome ?? 0) },
            { label: 'মোট ব্যয়', value: fmt(summary?.totalExpense ?? 0) },
            { label: 'মোট লস', value: fmt(summary?.totalLoss ?? 0) },
            { label: 'দেখানো এন্ট্রি', value: formatCountDisplay(visibleEntries.length, settings.numberFormat) },
          ],
          numberFormat: settings.numberFormat,
        });
        showToast('PDF ফাইল ডাউনলোড হয়েছে।', 'success');
      }
    } catch (err: any) {
      showToast(err?.message || 'এক্সপোর্ট করা যায়নি।', 'error');
    } finally {
      setExportingFormat(null);
    }
  };

  const reversePredictedNegativeAccounts = useMemo(() => {
    if (!reverseTarget) return [] as Array<{ id: string; name: string; after: number }>;
    const deltas = new Map<string, number>();
    for (const l of reverseTarget.lines || []) {
      const accId = resolveCashAccountIdForCoa(l.coaCode, l.cashAccountId);
      if (!accId || accId === 'cash_in_hand') continue;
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
      setReverseError('কমপক্ষে ৩ অক্ষরের একটি স্পষ্ট কারণ লিখুন।');
      return;
    }
    if (reversePredictedNegativeAccounts.length > 0 && !reverseAllowOverdraft) {
      setReverseError(
        `রিভার্স করলে ${reversePredictedNegativeAccounts.map((a) => `${a.name} (${fmt(a.after)})`).join(', ')} ঋণাত্মক হবে। প্রয়োজন হলে নিচের ওভাররাইড চালু করুন।`
      );
      return;
    }
    if (reverseAllowOverdraft && !reverseOverdraftReason.trim()) {
      setReverseError('ওভারড্রাফ্ট ওভাররাইডের কারণ লিখতে হবে।');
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
      setToastMsg('রিভার্সাল এন্ট্রি লেডজারে যুক্ত হয়েছে ও ব্যালেন্স আপডেট হয়েছে।');
      showToast('রিভার্সাল এন্ট্রি লেডজারে যুক্ত হয়েছে।', 'success');
      setCursorStack([null]);
      await loadPage(0, null, true);
    } catch (err: any) {
      let msg = err?.message || 'রিভার্স করা যায়নি।';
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

  const activeFilterCount =
    (accountFilter !== 'all' ? 1 : 0) +
    (typeFilter !== 'all' ? 1 : 0) +
    (categoryFilter !== 'all' ? 1 : 0) +
    (datePreset !== 'month' ? 1 : 0) +
    (searchText.trim() ? 1 : 0);

  const hasActiveFilters =
    Boolean(startDate) ||
    Boolean(endDate) ||
    accountFilter !== 'all' ||
    typeFilter !== 'all' ||
    categoryFilter !== 'all' ||
    Boolean(searchText.trim());

  const getAccountNames = useCallback(
    (entry: FinLedgerEntry) =>
      entry.accountIds.map((id) => accountNameMap.get(id) || id),
    [accountNameMap]
  );

  const getMetaFlags = useCallback((entry: FinLedgerEntry, isReversed: boolean) => {
    const flags: string[] = [];
    if (entry.isHistorical) flags.push('Historical');
    if (entry.isOpening) flags.push('প্রারম্ভিক');
    if (entry.historicalDateApprox) flags.push('তারিখ আনুমানিক');
    if (isReversed) flags.push('রিভার্সড');
    return flags;
  }, []);

  const canReverseEntry = useCallback(
    (_entry: FinLedgerEntry, isReversed: boolean, isReversal: boolean) =>
      !isReversed && !isReversal,
    []
  );

  return (
    <FinanceShell
      activeTab="fin_transactions"
      onNavigate={onNavigate}
      loading={loading}
      onRefresh={handleRefresh}
    >
      <div className="space-y-4">
        {toastMsg && (
          <div className="fin-enter flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-emerald-50/90 dark:bg-emerald-950/45 border border-emerald-200 dark:border-emerald-800 text-[13px] font-medium text-emerald-800 dark:text-emerald-300">
            <CheckCircle2 size={15} className="shrink-0" />
            <span>{toastMsg}</span>
          </div>
        )}

        {errorMsg && (
          <div className="fin-enter flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-rose-50/90 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800 text-[13px] font-medium text-rose-800 dark:text-rose-300">
            <AlertCircle size={15} className="shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* ওপরে ছোট সারসংক্ষেপ-স্ট্রিপ (আয়, ব্যয়, লস, ট্রান্সফার) */}
        <section className="fin-glass-card fin-enter rounded-2xl p-3 sm:px-5 sm:py-3.5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
            <div className="space-y-0.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                আয়
              </div>
              {summaryLoading && !summary ? (
                <div className="h-6 w-24 rounded-md fin-skeleton" />
              ) : (
                <div className="text-[18px] sm:text-[20px] font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                  <AnimatedMoney value={summary?.totalIncome ?? 0} format={settings.numberFormat} />
                </div>
              )}
              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {formatCountDisplay(summary?.incomeCount ?? 0, settings.numberFormat)}টি এন্ট্রি
              </div>
            </div>

            <div className="space-y-0.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                ব্যয়
              </div>
              {summaryLoading && !summary ? (
                <div className="h-6 w-24 rounded-md fin-skeleton" />
              ) : (
                <div className="text-[18px] sm:text-[20px] font-bold font-mono tabular-nums text-orange-700 dark:text-orange-400">
                  <AnimatedMoney value={summary?.totalExpense ?? 0} format={settings.numberFormat} />
                </div>
              )}
              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {formatCountDisplay(summary?.expenseCount ?? 0, settings.numberFormat)}টি এন্ট্রি
              </div>
            </div>

            <div className="space-y-0.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                লস
              </div>
              {summaryLoading && !summary ? (
                <div className="h-6 w-24 rounded-md fin-skeleton" />
              ) : (
                <div className="text-[18px] sm:text-[20px] font-bold font-mono tabular-nums text-rose-700 dark:text-rose-400">
                  <AnimatedMoney value={summary?.totalLoss ?? 0} format={settings.numberFormat} />
                </div>
              )}
              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {formatCountDisplay(summary?.lossCount ?? 0, settings.numberFormat)}টি এন্ট্রি
              </div>
            </div>

            <div className="space-y-0.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                ট্রান্সফার
              </div>
              {summaryLoading && !summary ? (
                <div className="h-6 w-24 rounded-md fin-skeleton" />
              ) : (
                <div className="text-[18px] sm:text-[20px] font-bold font-mono tabular-nums text-sky-700 dark:text-sky-400">
                  <AnimatedMoney value={summary?.totalTransfer ?? 0} format={settings.numberFormat} />
                </div>
              )}
              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {formatCountDisplay(summary?.transferCount ?? 0, settings.numberFormat)}টি ট্রান্সফার
              </div>
            </div>
          </div>
        </section>

        {/* সংকুচিত ফিল্টার চিপ-বার (ডেস্কটপ) ও মোবাইল "ফিল্টার" বোতাম + এক্সপোর্ট */}
        <section className="fin-glass-card fin-enter fin-enter-d1 rounded-2xl p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {/* Date Preset Capsule + Desktop Chip Bar */}
            <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
              <div className="inline-flex items-center gap-0.5 bg-slate-900/5 dark:bg-slate-950/70 p-1 rounded-full border border-slate-200/70 dark:border-slate-800 overflow-x-auto max-w-full no-scrollbar">
                {DATE_PRESET_LABELS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyDatePreset(p.id)}
                    className={`fin-btn-motion px-3 py-1 rounded-full text-[12px] font-semibold whitespace-nowrap cursor-pointer ${
                      datePreset === p.id
                        ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950 shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {/* Desktop inline filter chips (ধরন, অ্যাকাউন্ট, ক্যাটাগরি, সার্চ) */}
              <div className="hidden md:flex flex-wrap items-center gap-1.5 flex-1 min-w-0">
                <select
                  aria-label="ধরন ফিল্টার"
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value as FinLedgerEntryType | 'all')}
                  className="rounded-full border border-slate-200/90 dark:border-slate-700/80 bg-white/80 dark:bg-slate-950/75 px-3 py-1 text-[12px] font-medium text-slate-800 dark:text-slate-100 cursor-pointer"
                >
                  {ENTRY_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="অ্যাকাউন্ট ফিল্টার"
                  value={accountFilter}
                  onChange={(e) => setAccountFilter(e.target.value)}
                  className="rounded-full border border-slate-200/90 dark:border-slate-700/80 bg-white/80 dark:bg-slate-950/75 px-3 py-1 text-[12px] font-medium text-slate-800 dark:text-slate-100 cursor-pointer"
                >
                  <option value="all">সব অ্যাকাউন্ট</option>
                  {accounts
                    .filter((acc) => acc.id !== 'cash_in_hand' || Math.abs(acc.currentBalance || 0) > 0.001)
                    .map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name}
                        {acc.currentBalance < 0 ? ' (ঋণাত্মক)' : ''}
                      </option>
                    ))}
                </select>

                <select
                  aria-label="ক্যাটাগরি ফিল্টার"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="rounded-full border border-slate-200/90 dark:border-slate-700/80 bg-white/80 dark:bg-slate-950/75 px-3 py-1 text-[12px] font-medium text-slate-800 dark:text-slate-100 cursor-pointer max-w-[160px]"
                >
                  <option value="all">সব ক্যাটাগরি</option>
                  {allCategoryFilterOptions.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>

                <div className="relative min-w-[165px] max-w-[240px] flex-1">
                  <Search
                    size={13}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                  />
                  <input
                    type="text"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="খুঁজুন (বিবরণ, গ্রাহক...)"
                    className="w-full rounded-full border border-slate-200/90 dark:border-slate-700/80 bg-white/80 dark:bg-slate-950/75 pl-8 pr-3 py-1 text-[12px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
                  />
                </div>
              </div>
            </div>

            {/* Right Controls: Mobile Filter Button + Exports */}
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setMobileFilterOpen(true)}
                className="md:hidden fin-btn-motion inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-semibold bg-white/90 dark:bg-slate-900 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                <SlidersHorizontal size={13} className="text-[#B89628] dark:text-[#E2C255]" />
                <span>ফিল্টার</span>
                {activeFilterCount > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-[#D4AF37] text-slate-950 tabular-nums">
                    {formatCountDisplay(activeFilterCount, settings.numberFormat)}
                  </span>
                )}
              </button>

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  title="সব ফিল্টার মুছুন"
                  className="hidden md:inline-flex fin-btn-motion items-center gap-1 px-2.5 py-1 rounded-full text-[12px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X size={12} />
                  <span>রিসেট</span>
                </button>
              )}

              <Button
                variant="secondary"
                size="xs"
                className="fin-btn-motion whitespace-nowrap"
                disabled={visibleEntries.length === 0 || exportingFormat !== null}
                isLoading={exportingFormat === 'excel'}
                onClick={() => void handleExport('excel')}
                leftIcon={<FileSpreadsheet size={12} />}
              >
                Excel
              </Button>
              <Button
                variant="secondary"
                size="xs"
                className="fin-btn-motion whitespace-nowrap"
                disabled={visibleEntries.length === 0 || exportingFormat !== null}
                isLoading={exportingFormat === 'pdf'}
                onClick={() => void handleExport('pdf')}
                leftIcon={<FileText size={12} />}
              >
                PDF
              </Button>
            </div>
          </div>

          {/* Custom Date Inputs Row on Desktop when 'custom' selected */}
          {datePreset === 'custom' && (
            <div className="hidden md:flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-200/60 dark:border-slate-800/80 text-[12px]">
              <span className="text-slate-500 dark:text-slate-400 font-medium">কাস্টম তারিখ:</span>
              <input
                type="date"
                aria-label="শুরু তারিখ"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="rounded-lg border border-slate-300/90 dark:border-slate-700 bg-white/90 dark:bg-slate-950 px-2.5 py-1 text-[12px] font-mono text-slate-900 dark:text-slate-100"
              />
              <span className="text-slate-400">থেকে</span>
              <input
                type="date"
                aria-label="শেষ তারিখ"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="rounded-lg border border-slate-300/90 dark:border-slate-700 bg-white/90 dark:bg-slate-950 px-2.5 py-1 text-[12px] font-mono text-slate-900 dark:text-slate-100"
              />
            </div>
          )}

          {/* Mobile Quick Search Bar */}
          <div className="md:hidden relative">
            <Search
              size={13}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
            />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="বিবরণ, গ্রাহক বা রেফারেন্স খুঁজুন..."
              className="w-full rounded-full border border-slate-200/90 dark:border-slate-700/80 bg-white/85 dark:bg-slate-950/75 pl-8 pr-3 py-1.5 text-[12.5px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
            />
          </div>

          {/* Active Non-Default Filter Indicator */}
          {(typeFilter !== 'all' || accountFilter !== 'all' || categoryFilter !== 'all') && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]">
              {typeFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setTypeFilter('all')}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-900/8 dark:bg-white/10 text-slate-800 dark:text-slate-200 cursor-pointer"
                >
                  <span>ধরন: {FIN_TYPE_LABELS_BN[typeFilter]}</span>
                  <X size={11} />
                </button>
              )}
              {accountFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setAccountFilter('all')}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-900/8 dark:bg-white/10 text-slate-800 dark:text-slate-200 cursor-pointer"
                >
                  <span>অ্যাকাউন্ট: {accountNameMap.get(accountFilter) || accountFilter}</span>
                  <X size={11} />
                </button>
              )}
              {categoryFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setCategoryFilter('all')}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#D4AF37]/20 text-amber-900 dark:text-[#E2C255] cursor-pointer"
                >
                  <span>ক্যাটাগরি: {categoryFilter}</span>
                  <X size={11} />
                </button>
              )}
            </div>
          )}
        </section>

        {/* টাইমলাইন ফিড */}
        <div className="fin-enter fin-enter-d2">
          <FinTimelineFeed
            entries={visibleEntries}
            loading={loading}
            numberFormat={settings.numberFormat}
            reversedIds={reversedIds}
            expandedId={expandedId}
            onToggleExpand={(id) => setExpandedId((prev) => (prev === id ? null : id))}
            getAccountNames={getAccountNames}
            getMetaFlags={getMetaFlags}
            canReverseEntry={canReverseEntry}
            onReverse={openReverseModal}
            onViewReceipt={setReceiptTarget}
            emptyState={
              <div className="fin-glass-card rounded-3xl py-10 px-6 flex flex-col items-center text-center max-w-md mx-auto">
                <div className="w-14 h-14 rounded-2xl bg-[#D4AF37]/15 border border-[#D4AF37]/35 flex items-center justify-center text-[#93741E] dark:text-[#E2C255] mb-3.5">
                  <BookOpenCheck size={26} />
                </div>
                <h3 className="text-[15px] font-bold text-slate-900 dark:text-white">
                  কোনো লেনদেন পাওয়া যায়নি
                </h3>
                <p className="mt-1 text-[13px] text-slate-500 dark:text-slate-400">
                  {hasActiveFilters
                    ? 'এই ফিল্টারে কোনো লেনদেন নেই। তারিখ বা শর্ত বদলে আবার দেখুন।'
                    : 'এখনো কোনো লেনদেন লেডজারে যুক্ত হয়নি।'}
                </p>
                {hasActiveFilters && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={clearFilters}
                    className="mt-4 fin-btn-motion"
                  >
                    সব ফিল্টার মুছুন
                  </Button>
                )}
              </div>
            }
          />
        </div>

        {/* Cursor Pagination Footer */}
        <div className="fin-glass-card rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <span className="text-slate-600 dark:text-slate-400 tabular-nums">
            পৃষ্ঠা {formatCountDisplay(pageIndex + 1, settings.numberFormat)} · দেখানো হচ্ছে{' '}
            {formatCountDisplay(visibleEntries.length, settings.numberFormat)}টি
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="xs"
              className="fin-btn-motion whitespace-nowrap"
              disabled={pageIndex === 0 || loading}
              onClick={handlePrevPage}
              leftIcon={<ChevronLeft size={13} />}
            >
              আগের পাতা
            </Button>
            <Button
              variant="secondary"
              size="xs"
              className="fin-btn-motion whitespace-nowrap"
              disabled={!hasMore || loading}
              onClick={handleNextPage}
              rightIcon={<ChevronRight size={13} />}
            >
              পরের পাতা
            </Button>
          </div>
        </div>
      </div>

      {/* Mobile Bottom Filter Sheet */}
      <FinResponsiveSheet
        isOpen={mobileFilterOpen}
        onClose={() => setMobileFilterOpen(false)}
        title="লেনদেন ফিল্টার"
        subtitle="সময়, ধরন, অ্যাকাউন্ট বা ক্যাটাগরি অনুযায়ী বাছাই করুন"
        mobileOnlyBottom
      >
        <div className="space-y-4 text-[13px]">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
              সময়কাল
            </div>
            <div className="flex flex-wrap gap-1.5">
              {DATE_PRESET_LABELS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyDatePreset(p.id)}
                  className={`px-3 py-1.5 rounded-full text-[12px] font-semibold cursor-pointer ${
                    datePreset === p.id
                      ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                শুরু তারিখ
              </label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => {
                  setDatePreset('custom');
                  setStartDate(e.target.value);
                }}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-[12px] font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                শেষ তারিখ
              </label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => {
                  setDatePreset('custom');
                  setEndDate(e.target.value);
                }}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-[12px] font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              ধরন
            </label>
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as FinLedgerEntryType | 'all')}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-[13px]"
            >
              {ENTRY_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              অ্যাকাউন্ট
            </label>
            <select
              value={accountFilter}
              onChange={(e) => setAccountFilter(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-[13px]"
            >
              <option value="all">সব অ্যাকাউন্ট</option>
              {accounts
                .filter((acc) => acc.id !== 'cash_in_hand' || Math.abs(acc.currentBalance || 0) > 0.001)
                .map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                    {acc.currentBalance < 0 ? ' (ঋণাত্মক)' : ''}
                  </option>
                ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              ক্যাটাগরি
            </label>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-[13px]"
            >
              <option value="all">সব ক্যাটাগরি</option>
              {allCategoryFilterOptions.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div className="pt-2 flex items-center justify-between gap-2 border-t border-slate-200 dark:border-slate-800">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                clearFilters();
                setMobileFilterOpen(false);
              }}
            >
              রিসেট
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => setMobileFilterOpen(false)}
            >
              প্রয়োগ করুন
            </Button>
          </div>
        </div>
      </FinResponsiveSheet>

      {/* Reverse Entry Modal */}
      <Modal
        isOpen={Boolean(reverseTarget)}
        onClose={() => !reversing && setReverseTarget(null)}
        title="লেনদেন রিভার্স করুন"
        subtitle="লেডজার এন্ট্রি কখনো মুছে ফেলা হয় না। বিপরীত এন্ট্রি যুক্ত করে ব্যালেন্স ফিরিয়ে আনা হয়।"
        size="sm"
      >
        <form onSubmit={handleConfirmReverse} className="space-y-3">
          {reverseError && (
            <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-[12px] font-medium text-rose-800 dark:text-rose-300">
              {reverseError}
            </div>
          )}

          {reverseTarget && (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1 text-[13px]">
              <div className="font-semibold text-slate-900 dark:text-white">
                {reverseTarget.description}
              </div>
              <div className="text-[12px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {formatFinDateLabel(reverseTarget.date, settings.numberFormat)} · {fmt(reverseTarget.totalDebit)}
              </div>
            </div>
          )}

          <div>
            <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              রিভার্সের কারণ *
            </label>
            <textarea
              required
              rows={3}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="কেন রিভার্স করছেন তা সংক্ষেপে লিখুন..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-[13px] text-slate-900 dark:text-slate-100"
            />
          </div>

          {reversePredictedNegativeAccounts.length > 0 && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800 space-y-2 text-[12px]">
              <div className="font-semibold text-rose-800 dark:text-rose-300">
                সতর্কতা:{' '}
                {reversePredictedNegativeAccounts.map((a) => `${a.name} → ${fmt(a.after)}`).join(', ')}
              </div>
              <label className="inline-flex items-center gap-2 font-medium text-rose-900 dark:text-rose-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reverseAllowOverdraft}
                  onChange={(e) => setReverseAllowOverdraft(e.target.checked)}
                  className="rounded border-rose-400"
                />
                <span>Super Admin ওভারড্রাফ্ট ওভাররাইড</span>
              </label>
              {reverseAllowOverdraft && (
                <input
                  type="text"
                  required
                  value={reverseOverdraftReason}
                  onChange={(e) => setReverseOverdraftReason(e.target.value)}
                  placeholder="কারণ লিখুন (বাধ্যতামূলক)..."
                  className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[12px]"
                />
              )}
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button type="button" variant="ghost" size="sm" onClick={() => setReverseTarget(null)}>
              বাতিল
            </Button>
            <Button type="submit" variant="danger" size="sm" isLoading={reversing} leftIcon={<RotateCcw size={13} />}>
              রিভার্স নিশ্চিত করুন
            </Button>
          </div>
        </form>
      </Modal>

      <FinReceiptModal entry={receiptTarget} onClose={() => setReceiptTarget(null)} />
    </FinanceShell>
  );
};

export default FinanceTransactionsView;
