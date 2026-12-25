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
  FileSpreadsheet,
  FileText,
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
import { Button, EmptyState, Modal, useToast } from '../../design-system';
import { FinanceHeaderBar, FinanceTabId } from './FinanceHeaderBar';
import { FinReceiptModal } from './FinReceiptModal';
import { FinSummaryStrip } from './FinSummaryStrip';
import { FIN_TYPE_LABELS_BN, formatCountDisplay } from './finUiKit';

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

function getTypeChipClass(type: FinLedgerEntryType): string {
  if (type === 'capital' || type === 'income' || type === 'sale' || type === 'courier_settlement') {
    return 'bg-emerald-500/12 text-emerald-800 dark:text-emerald-300';
  }
  if (type === 'loss' || type === 'reversal') {
    return 'bg-rose-500/12 text-rose-800 dark:text-rose-300';
  }
  if (type === 'expense' || type === 'supplier_payment') {
    return 'bg-amber-500/14 text-amber-800 dark:text-amber-300';
  }
  if (type === 'transfer' || type === 'advance') {
    return 'bg-sky-500/12 text-sky-800 dark:text-sky-300';
  }
  return 'bg-[#D4AF37]/15 text-amber-900 dark:text-[#E2C255]';
}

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
        <div className="fin-enter flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-50/90 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-[13px] font-medium text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 size={14} className="shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="fin-enter flex items-center gap-2 px-3.5 py-2 rounded-xl bg-rose-50/90 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-[13px] font-medium text-rose-800 dark:text-rose-300">
          <AlertCircle size={14} className="shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      <FinSummaryStrip
        summary={summary}
        loading={summaryLoading}
        numberFormat={settings.numberFormat}
        activeCategoryFilter={categoryFilter}
        onCategoryClick={(cat) => setCategoryFilter(cat)}
        showTransferTotal
      />

      {/* Filter & Export Toolbar */}
      <div className="fin-glass-card fin-enter rounded-xl p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1 bg-slate-100/80 dark:bg-slate-950/70 p-1 rounded-lg border border-slate-200/70 dark:border-slate-800 overflow-x-auto max-w-full">
            {DATE_PRESET_LABELS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyDatePreset(p.id)}
                className={`fin-btn-motion px-2.5 py-1 rounded-md text-[12px] font-medium whitespace-nowrap cursor-pointer ${
                  datePreset === p.id
                    ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {hasActiveFilters && (
              <Button
                variant="ghost"
                size="xs"
                className="fin-btn-motion whitespace-nowrap"
                onClick={clearFilters}
                leftIcon={<X size={12} />}
              >
                ফিল্টার মুছুন
              </Button>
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

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end">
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
              className="w-full rounded-lg border border-slate-300/90 dark:border-slate-700 bg-white/90 dark:bg-slate-950 px-2.5 py-1.5 text-[12px] font-mono text-slate-900 dark:text-slate-100"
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
              className="w-full rounded-lg border border-slate-300/90 dark:border-slate-700 bg-white/90 dark:bg-slate-950 px-2.5 py-1.5 text-[12px] font-mono text-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              অ্যাকাউন্ট
            </label>
            <select
              value={accountFilter}
              onChange={(e) => setAccountFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-300/90 dark:border-slate-700 bg-white/90 dark:bg-slate-950 px-2.5 py-1.5 text-[13px] text-slate-900 dark:text-slate-100"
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
              ধরন
            </label>
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as FinLedgerEntryType | 'all')}
              className="w-full rounded-lg border border-slate-300/90 dark:border-slate-700 bg-white/90 dark:bg-slate-950 px-2.5 py-1.5 text-[13px] text-slate-900 dark:text-slate-100"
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
              ক্যাটাগরি
            </label>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-300/90 dark:border-slate-700 bg-white/90 dark:bg-slate-950 px-2.5 py-1.5 text-[13px] text-slate-900 dark:text-slate-100"
            >
              <option value="all">সব ক্যাটাগরি</option>
              {allCategoryFilterOptions.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              খুঁজুন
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
                placeholder="বিবরণ, গ্রাহক, PO..."
                className="w-full rounded-lg border border-slate-300/90 dark:border-slate-700 bg-white/90 dark:bg-slate-950 pl-8 pr-2.5 py-1.5 text-[13px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Ledger Table & Mobile List */}
      <div className="fin-glass-card fin-enter rounded-2xl overflow-hidden">
        {loading ? (
          <div className="p-4 space-y-2">
            {[1, 2, 3, 4, 5].map((i) => (
              <div
                key={i}
                className="h-11 rounded-lg bg-slate-200/70 dark:bg-slate-800/60 animate-pulse"
              />
            ))}
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="p-8">
            <EmptyState
              icon={<BookOpen size={24} />}
              title="কোনো লেনদেন পাওয়া যায়নি"
              description={
                hasActiveFilters
                  ? 'এই ফিল্টারে কোনো লেনদেন নেই। তারিখ বা শর্ত পরিবর্তন করে আবার দেখুন।'
                  : 'এখনো কোনো লেনদেন লেডজারে যুক্ত হয়নি।'
              }
              action={
                hasActiveFilters ? (
                  <Button variant="secondary" size="sm" onClick={clearFilters}>
                    সব ফিল্টার মুছুন
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <>
            {/* Compact Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-950/50 text-[12px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-2.5 px-3.5 whitespace-nowrap">তারিখ</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">ধরন</th>
                    <th className="py-2.5 px-3">বিবরণ</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">অ্যাকাউন্ট</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">পরিমাণ</th>
                    <th className="py-2.5 px-3.5 text-right whitespace-nowrap">কাজ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/70 text-[13px]">
                  {visibleEntries.map((entry) => {
                    const isExpanded = expandedId === entry.id;
                    const isReversed = reversedIds.has(entry.id) || Boolean(entry.reversedByEntryId);
                    const isReversal = entry.type === 'reversal' || Boolean(entry.reversesEntryId);
                    const accText =
                      entry.accountIds.length > 0
                        ? entry.accountIds.map((id) => accountNameMap.get(id) || id).join(', ')
                        : 'নন-ক্যাশ';
                    const metaFlags: string[] = [];
                    if (entry.isHistorical) metaFlags.push('Historical');
                    if (entry.isOpening) metaFlags.push('প্রারম্ভিক');
                    if (entry.historicalDateApprox) metaFlags.push('তারিখ আনুমানিক');
                    if (isReversed) metaFlags.push('রিভার্সড');

                    return (
                      <React.Fragment key={entry.id}>
                        <tr
                          className={`hover:bg-slate-100/60 dark:hover:bg-slate-800/35 transition-colors ${
                            isReversed ? 'opacity-65' : ''
                          }`}
                        >
                          <td className="py-2.5 px-3.5 font-mono text-[12px] whitespace-nowrap text-slate-600 dark:text-slate-300 tabular-nums">
                            {formatFinDateLabel(entry.date, settings.numberFormat)}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span
                              className={`inline-block px-2 py-0.5 rounded-md text-[11px] font-medium ${getTypeChipClass(entry.type)}`}
                            >
                              {FIN_TYPE_LABELS_BN[entry.type] || entry.type}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 max-w-md">
                            <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                              {entry.description}
                            </div>
                            {(metaFlags.length > 0 || entry.source?.preOrderNumber || entry.reversalReason) && (
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                {metaFlags.join(' · ')}
                                {entry.source?.preOrderNumber
                                  ? `${metaFlags.length > 0 ? ' · ' : ''}${entry.source.preOrderNumber}`
                                  : ''}
                                {entry.reversalReason
                                  ? `${metaFlags.length > 0 || entry.source?.preOrderNumber ? ' · ' : ''}কারণ: ${entry.reversalReason}`
                                  : ''}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-[12px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {accText}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-semibold tabular-nums whitespace-nowrap text-slate-900 dark:text-white">
                            {fmt(entry.totalDebit)}
                          </td>
                          <td className="py-2.5 px-3.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-0.5">
                              {(entry.receiptUrl || entry.receiptAttached) && (
                                <button
                                  type="button"
                                  onClick={() => setReceiptTarget(entry)}
                                  title="রসিদ দেখুন"
                                  className="fin-btn-motion inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  <FileImage size={12} />
                                  <span>রসিদ</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                                className="fin-btn-motion inline-flex items-center gap-0.5 px-2 py-1 rounded-md text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                                <span>Dr/Cr</span>
                              </button>
                              {!isReversed && !isReversal && (
                                <button
                                  type="button"
                                  onClick={() => openReverseModal(entry)}
                                  className="fin-btn-motion inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                                >
                                  <RotateCcw size={12} />
                                  <span>Reverse</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-slate-50/85 dark:bg-slate-950/60">
                            <td colSpan={6} className="px-4 py-3">
                              <div className="space-y-2 text-[12px]">
                                <div className="flex flex-wrap items-center justify-between gap-2 text-slate-500 dark:text-slate-400">
                                  <span>
                                    আইডি: <code className="font-mono text-[11px]">{entry.id}</code> · {entry.createdByName}
                                  </span>
                                  <span className="font-mono font-medium text-emerald-700 dark:text-emerald-400 tabular-nums">
                                    Dr {fmt(entry.totalDebit)} = Cr {fmt(entry.totalCredit)}
                                  </span>
                                </div>
                                <div className="overflow-x-auto">
                                  <table className="w-full text-[12px] border-collapse">
                                    <thead>
                                      <tr className="border-b border-slate-200/80 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                                        <th className="py-1 px-2 font-medium">COA</th>
                                        <th className="py-1 px-2 font-medium">হিসাব</th>
                                        <th className="py-1 px-2 font-medium">মেমো</th>
                                        <th className="py-1 px-2 text-right font-medium">ডেবিট</th>
                                        <th className="py-1 px-2 text-right font-medium">ক্রেডিট</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-200/50 dark:divide-slate-800/60">
                                      {entry.lines.map((line, idx) => (
                                        <tr key={`${entry.id}_l_${idx}`}>
                                          <td className="py-1.5 px-2 font-mono text-[11px] text-slate-500">
                                            {line.coaCode}
                                          </td>
                                          <td className="py-1.5 px-2 font-medium text-slate-800 dark:text-slate-200">
                                            {line.coaName}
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

            {/* Mobile Responsive Card List */}
            <div className="md:hidden divide-y divide-slate-200/60 dark:divide-slate-800">
              {visibleEntries.map((entry) => {
                const isExpanded = expandedId === entry.id;
                const isReversed = reversedIds.has(entry.id) || Boolean(entry.reversedByEntryId);
                const isReversal = entry.type === 'reversal' || Boolean(entry.reversesEntryId);
                const accText =
                  entry.accountIds.length > 0
                    ? entry.accountIds.map((id) => accountNameMap.get(id) || id).join(', ')
                    : 'নন-ক্যাশ';
                return (
                  <div key={entry.id} className={`p-3.5 space-y-2 ${isReversed ? 'opacity-65' : ''}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                          <span className="font-mono tabular-nums">
                            {formatFinDateLabel(entry.date, settings.numberFormat)}
                          </span>
                          <span>·</span>
                          <span className={`px-1.5 py-0.5 rounded text-[11px] font-medium ${getTypeChipClass(entry.type)}`}>
                            {FIN_TYPE_LABELS_BN[entry.type] || entry.type}
                          </span>
                        </div>
                        <div className="text-[13px] font-medium text-slate-900 dark:text-white">
                          {entry.description}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {accText}
                          {entry.isHistorical ? ' · Historical' : ''}
                          {entry.historicalDateApprox ? ' · তারিখ আনুমানিক' : ''}
                          {isReversed ? ' · রিভার্সড' : ''}
                        </div>
                      </div>
                      <div className="text-[14px] font-mono font-semibold tabular-nums text-slate-900 dark:text-white shrink-0">
                        {fmt(entry.totalDebit)}
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-0.5">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                          className="fin-btn-motion inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                          <span>{isExpanded ? 'Dr/Cr লুকান' : 'Dr/Cr দেখুন'}</span>
                        </button>
                        {(entry.receiptUrl || entry.receiptAttached) && (
                          <button
                            type="button"
                            onClick={() => setReceiptTarget(entry)}
                            className="fin-btn-motion inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <FileImage size={12} />
                            <span>রসিদ</span>
                          </button>
                        )}
                      </div>
                      {!isReversed && !isReversal && (
                        <button
                          type="button"
                          onClick={() => openReverseModal(entry)}
                          className="fin-btn-motion inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                        >
                          <RotateCcw size={12} />
                          <span>Reverse</span>
                        </button>
                      )}
                    </div>

                    {isExpanded && (
                      <div className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/70 p-2.5 space-y-1.5">
                        {entry.lines.map((line, idx) => (
                          <div key={`${entry.id}_ml_${idx}`} className="flex items-center justify-between text-[11px] gap-2">
                            <span className="text-slate-700 dark:text-slate-300 truncate">
                              {line.coaCode} · {line.coaName}
                            </span>
                            <span className="font-mono tabular-nums font-medium shrink-0">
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
        <div className="px-4 py-2.5 border-t border-slate-200/70 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/50 dark:bg-slate-950/30 text-[12px]">
          <span className="text-slate-500 dark:text-slate-400 tabular-nums">
            পৃষ্ঠা {formatCountDisplay(pageIndex + 1, settings.numberFormat)} · দেখানো হচ্ছে {formatCountDisplay(visibleEntries.length, settings.numberFormat)}টি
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
                {reverseTarget.date} · {fmt(reverseTarget.totalDebit)}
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
    </div>
  );
};

export default FinanceTransactionsView;
