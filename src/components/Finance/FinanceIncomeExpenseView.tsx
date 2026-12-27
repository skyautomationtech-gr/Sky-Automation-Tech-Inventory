import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DocumentSnapshot } from 'firebase/firestore';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Layers,
  Loader2,
  Pencil,
  Plus,
  ReceiptText,
  RotateCcw,
  Search,
  Settings2,
  SlidersHorizontal,
  Trash2,
  TrendingDown,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react';
import type {
  FinAccount,
  FinCategory,
  FinCategoryGroup,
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
  postBatchIncomeExpenseTransaction,
  postIncomeExpenseLossTransaction,
  postTransferTransaction,
  reverseLedgerEntryTransaction,
  saveFinCategory,
  saveFinReceiptAttachment,
  toggleFinCategoryActive,
  type FinBatchRowInput,
} from '../../finance/finDb';
import {
  NON_CASH_LOSS_ACCOUNT_ID,
  buildManualIncomeExpenseLossLines,
  computeCashAccountDeltaForLines,
  resolveCashAccountIdForCoa,
} from '../../finance/chartOfAccounts';
import { getDefaultCoaForCategoryGroup } from '../../finance/categories';
import { formatBDTAmount, formatFinDateLabel, roundMoney2 } from '../../finance/format';
import {
  getDhakaDayRange,
  getDhakaIsoDate,
  getDhakaMonthRange,
  getDhakaWeekRange,
} from '../../utils/dhakaDate';
import { getImageUrl } from '../../utils/imgUrl';
import { uploadImage, validateImageUploadFile } from '../../utils/mediaUpload';
import { Button, Modal, useToast } from '../../design-system';
import { FinanceShell, type FinanceTabId } from './FinanceShell';
import { FinReceiptModal } from './FinReceiptModal';
import { FinResponsiveSheet } from './FinResponsiveSheet';
import { FinTimelineFeed } from './FinTimelineFeed';
import { NumberInput } from './NumberInput';
import {
  AnimatedMoney,
  FIN_GROUP_LABELS_BN,
  FIN_TYPE_LABELS_BN,
  formatCountDisplay,
} from './finUiKit';

interface FinanceIncomeExpenseViewProps {
  user: UserProfile;
  onNavigate: (tab: FinanceTabId) => void;
}

type DatePreset = 'today' | 'week' | 'month' | 'all' | 'custom';
type SingleMode = 'expense' | 'income' | 'loss' | 'transfer';

interface BatchRowDraft {
  uid: string;
  date: string;
  title: string;
  amount: number | null;
  categoryName: string;
  coaCode: string;
  accountId: string;
  note: string;
}

const PAGE_SIZE = 30;
const I_E_DEFAULT_TYPES: FinLedgerEntryType[] = ['expense', 'income', 'loss', 'transfer'];

const DATE_PRESETS: Array<{ id: DatePreset; label: string }> = [
  { id: 'today', label: 'আজ' },
  { id: 'week', label: 'এই সপ্তাহ' },
  { id: 'month', label: 'এই মাস' },
  { id: 'all', label: 'সব' },
  { id: 'custom', label: 'কাস্টম' },
];

export const FinanceIncomeExpenseView: React.FC<FinanceIncomeExpenseViewProps> = ({
  user,
  onNavigate,
}) => {
  const { showToast } = useToast();

  // Core state
  const [settings, setSettings] = useState<FinSettings>(getDefaultFinSettings);
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [categories, setCategories] = useState<FinCategory[]>([]);
  const [entries, setEntries] = useState<FinLedgerEntry[]>([]);
  const [reversedIds, setReversedIds] = useState<Set<string>>(() => new Set());
  const [summary, setSummary] = useState<FinLedgerSummaryAggregations | null>(null);
  const [loading, setLoading] = useState(true);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters (default: This Month in Asia/Dhaka)
  const [datePreset, setDatePreset] = useState<DatePreset>('month');
  const [startDate, setStartDate] = useState(() => getDhakaMonthRange().startIso);
  const [endDate, setEndDate] = useState(() => getDhakaMonthRange().endIso);
  const [typeFilter, setTypeFilter] = useState<'all' | 'expense' | 'income' | 'loss' | 'transfer'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [accountFilter, setAccountFilter] = useState<string>('all');
  const [searchText, setSearchText] = useState('');
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);

  // Cursor pagination
  const [cursorStack, setCursorStack] = useState<Array<DocumentSnapshot | null>>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [lastDoc, setLastDoc] = useState<DocumentSnapshot | null>(null);

  // Row inspection, Receipt & Reversal
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [receiptTarget, setReceiptTarget] = useState<FinLedgerEntry | null>(null);
  const [reverseTarget, setReverseTarget] = useState<FinLedgerEntry | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reverseAllowOverdraft, setReverseAllowOverdraft] = useState(false);
  const [reverseOverdraftReason, setReverseOverdraftReason] = useState('');
  const [reversing, setReversing] = useState(false);
  const [reverseError, setReverseError] = useState<string | null>(null);

  // Single Transaction Sheet
  const [addOpen, setAddOpen] = useState(false);
  const [addStep, setAddStep] = useState<'form' | 'preview'>('form');
  const [singleMode, setSingleMode] = useState<SingleMode>('expense');
  const [singleAmount, setSingleAmount] = useState<number | null>(0);
  const [singleDate, setSingleDate] = useState(() => getDhakaIsoDate());
  const [singleAccountId, setSingleAccountId] = useState('city_bank');
  const [singleToAccountId, setSingleToAccountId] = useState('city_bank');
  const [singleCategoryId, setSingleCategoryId] = useState('');
  const [singleDesc, setSingleDesc] = useState('');
  const [singleNote, setSingleNote] = useState('');
  const [singleAllowOverdraft, setSingleAllowOverdraft] = useState(false);
  const [singleOverdraftReason, setSingleOverdraftReason] = useState('');
  const [singleSubmitting, setSingleSubmitting] = useState(false);
  const [singleError, setSingleError] = useState<string | null>(null);

  // Background receipt upload inside Single Add Sheet
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState<string | null>(null);
  const [receiptFileName, setReceiptFileName] = useState<string>('');
  const [receiptUploadState, setReceiptUploadState] = useState<'idle' | 'uploading' | 'ready' | 'error'>('idle');
  const [receiptUploadPct, setReceiptUploadPct] = useState(0);
  const [receiptResult, setReceiptResult] = useState<string | null>(null);
  const receiptPromiseRef = useRef<Promise<string> | null>(null);
  const receiptAbortRef = useRef<AbortController | null>(null);

  // Batch ("একাধিক যোগ") Sheet
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchStep, setBatchStep] = useState<'form' | 'preview'>('form');
  const [batchMode, setBatchMode] = useState<FinCategoryGroup>('expense');
  const [batchRows, setBatchRows] = useState<BatchRowDraft[]>([]);
  const [batchAllowOverdraft, setBatchAllowOverdraft] = useState(false);
  const [batchOverdraftReason, setBatchOverdraftReason] = useState('');
  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);

  // Manage Categories Sheet
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [catTab, setCatTab] = useState<FinCategoryGroup>('expense');
  const [newCatName, setNewCatName] = useState('');
  const [newCatCoa, setNewCatCoa] = useState('');
  const [editingCat, setEditingCat] = useState<FinCategory | null>(null);
  const [editingCatName, setEditingCatName] = useState('');
  const [catSaving, setCatSaving] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);

  const fmt = useCallback(
    (amt: number) => formatBDTAmount(amt, settings.numberFormat),
    [settings.numberFormat]
  );

  const activeAccounts = useMemo(
    () => accounts.filter((a) => a.active && a.id !== 'cash_in_hand'),
    [accounts]
  );
  const accountMap = useMemo(() => {
    const m = new Map<string, FinAccount>();
    for (const a of accounts) m.set(a.id, a);
    return m;
  }, [accounts]);

  const defaultAccountId = useMemo(() => {
    if (activeAccounts.some((a) => a.id === 'city_bank')) return 'city_bank';
    return activeAccounts[0]?.id || '';
  }, [activeAccounts]);

  const getActiveCategoriesForGroup = useCallback(
    (group: FinCategoryGroup) =>
      categories.filter((c) => c.group === group && c.active),
    [categories]
  );

  // Data Loader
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

  const loadPageAndSummary = useCallback(
    async (
      targetPageIndex: number,
      cursor: DocumentSnapshot | null,
      forceMetaRefresh = false
    ) => {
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
          type: typeFilter === 'all' ? 'all' : typeFilter,
          typesIn: typeFilter === 'all' ? I_E_DEFAULT_TYPES : undefined,
          category: categoryFilter,
        });

        setEntries(page.entries);
        setHasMore(page.hasMore);
        setLastDoc(page.lastDoc);
        setPageIndex(targetPageIndex);

        // Fetch authoritative Firestore server aggregations (shared logic with Transactions tab)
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
        let msg = err?.message || 'আয়-ব্যয় তথ্য লোড করা যায়নি।';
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
      accountFilter,
      accounts.length,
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
    void loadPageAndSummary(0, null, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDate, endDate, accountFilter, typeFilter, categoryFilter]);

  useEffect(() => {
    return () => {
      if (receiptPreviewUrl) URL.revokeObjectURL(receiptPreviewUrl);
      receiptAbortRef.current?.abort();
    };
  }, [receiptPreviewUrl]);

  const applyDatePreset = (preset: DatePreset) => {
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
    applyDatePreset('month');
    setTypeFilter('all');
    setCategoryFilter('all');
    setAccountFilter('all');
    setSearchText('');
  };

  const visibleEntries = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return entries.filter((entry) => {
      if (typeFilter === 'all' && !I_E_DEFAULT_TYPES.includes(entry.type)) {
        return false;
      }
      if (!q) return true;
      if (entry.description.toLowerCase().includes(q)) return true;
      if ((entry.category || '').toLowerCase().includes(q)) return true;
      if ((entry.note || '').toLowerCase().includes(q)) return true;
      if (entry.id.toLowerCase().includes(q)) return true;
      return (entry.lines || []).some(
        (l) => l.coaName.toLowerCase().includes(q) || l.coaCode.toLowerCase().includes(q)
      );
    });
  }, [entries, searchText, typeFilter]);

  const allCategoryFilterOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const c of categories) {
      if (!seen.has(c.name)) {
        seen.add(c.name);
        list.push(c.name);
      }
    }
    return list;
  }, [categories]);

  // Summary metrics for Bento layout
  const totalIncome = roundMoney2(summary?.totalIncome ?? 0);
  const totalExpense = roundMoney2(summary?.totalExpense ?? 0);
  const totalLoss = roundMoney2(summary?.totalLoss ?? 0);
  const netResult = roundMoney2(totalIncome - totalExpense - totalLoss);

  // Horizontal category expense bars (sorted large -> small; fall back to all categories if no expenses yet)
  const categoryExpenseBars = useMemo(() => {
    const all = summary?.topCategories || [];
    const expenses = all
      .filter((c) => c.type === 'expense')
      .sort((a, b) => b.totalAmount - a.totalAmount);
    if (expenses.length > 0 && (typeFilter === 'all' || typeFilter === 'expense')) {
      return expenses;
    }
    return [...all].sort((a, b) => b.totalAmount - a.totalAmount);
  }, [summary?.topCategories, typeFilter]);

  const maxCategoryBarAmount = useMemo(() => {
    if (categoryExpenseBars.length === 0) return 1;
    return Math.max(...categoryExpenseBars.map((c) => c.totalAmount), 1);
  }, [categoryExpenseBars]);

  // ==========================================
  // SINGLE ENTRY SHEET + BACKGROUND RECEIPT UPLOAD
  // ==========================================

  const resetReceiptState = () => {
    receiptAbortRef.current?.abort();
    receiptAbortRef.current = null;
    receiptPromiseRef.current = null;
    if (receiptPreviewUrl) URL.revokeObjectURL(receiptPreviewUrl);
    setReceiptPreviewUrl(null);
    setReceiptFileName('');
    setReceiptUploadState('idle');
    setReceiptUploadPct(0);
    setReceiptResult(null);
  };

  const openSingleModal = (mode: SingleMode = 'expense') => {
    resetReceiptState();
    setSingleMode(mode);
    setAddStep('form');
    setSingleAmount(0);
    setSingleDate(getDhakaIsoDate());
    setSingleAccountId(defaultAccountId);
    const otherAcc = activeAccounts.find((a) => a.id !== defaultAccountId)?.id || '';
    setSingleToAccountId(otherAcc);

    if (mode !== 'transfer') {
      const groupCats = getActiveCategoriesForGroup(mode);
      setSingleCategoryId(groupCats[0]?.id || '');
    } else {
      setSingleCategoryId('');
    }
    setSingleDesc('');
    setSingleNote('');
    setSingleAllowOverdraft(false);
    setSingleOverdraftReason('');
    setSingleError(null);
    setAddOpen(true);
  };

  const handleSingleModeChange = (nextMode: SingleMode) => {
    setSingleMode(nextMode);
    setAddStep('form');
    setSingleAllowOverdraft(false);
    setSingleOverdraftReason('');
    setSingleError(null);
    if (nextMode !== 'transfer') {
      const groupCats = getActiveCategoriesForGroup(nextMode);
      setSingleCategoryId(groupCats[0]?.id || '');
      if (nextMode === 'income' && singleAccountId === NON_CASH_LOSS_ACCOUNT_ID) {
        setSingleAccountId(defaultAccountId);
      }
    } else if (singleAccountId === NON_CASH_LOSS_ACCOUNT_ID) {
      setSingleAccountId(defaultAccountId);
    }
  };

  const handleReceiptFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const err = validateImageUploadFile(file);
    if (err) {
      setSingleError(err);
      e.target.value = '';
      return;
    }

    resetReceiptState();
    const preview = URL.createObjectURL(file);
    setReceiptPreviewUrl(preview);
    setReceiptFileName(file.name);
    setReceiptUploadState('uploading');
    setReceiptUploadPct(5);

    const ac = new AbortController();
    receiptAbortRef.current = ac;

    const uploadPromise = uploadImage(file, '/receipts', {
      signal: ac.signal,
      onProgress: (pct) => setReceiptUploadPct(pct),
    });

    receiptPromiseRef.current = uploadPromise;

    uploadPromise
      .then((url) => {
        if (ac.signal.aborted) return;
        setReceiptResult(url);
        setReceiptUploadState('ready');
        setReceiptUploadPct(100);
      })
      .catch((uploadErr: any) => {
        if (ac.signal.aborted) return;
        setReceiptUploadState('error');
        showToast(
          `রসিদ আপলোড ব্যর্থ হয়েছে (${uploadErr?.message || 'network'})। তবুও লেনদেন সংরক্ষণ করতে পারবেন।`,
          'warning'
        );
      });
  };

  const singleSelectedCategory = useMemo(
    () => categories.find((c) => c.id === singleCategoryId) || null,
    [categories, singleCategoryId]
  );

  const singleDuplicateMatches = useMemo(() => {
    if (singleMode === 'transfer') return [];
    const amt = roundMoney2(singleAmount ?? 0);
    if (!(amt > 0)) return [];
    const catName = (singleSelectedCategory?.name || '').trim().toLowerCase();
    const descNorm = singleDesc.trim().toLowerCase();
    return entries.filter((e) => {
      if (e.type === 'reversal' || reversedIds.has(e.id) || e.reversedByEntryId) return false;
      if (e.date !== singleDate) return false;
      if (roundMoney2(e.amount || e.totalDebit) !== amt) return false;
      if (e.type !== singleMode) return false;
      const eCat = (e.category || '').trim().toLowerCase();
      const eDesc = (e.description || '').trim().toLowerCase();
      return (catName && eCat === catName) || (descNorm && eDesc === descNorm);
    });
  }, [entries, reversedIds, singleAmount, singleDate, singleDesc, singleMode, singleSelectedCategory?.name]);

  const singlePreviewData = useMemo(() => {
    const amt = roundMoney2(singleAmount ?? 0);
    if (!(amt > 0)) return null;

    if (singleMode === 'transfer') {
      const fromAcc = accountMap.get(singleAccountId);
      const toAcc = accountMap.get(singleToAccountId);
      if (!fromAcc || !toAcc || fromAcc.id === toAcc.id) return null;
      return {
        isTransfer: true as const,
        fromAcc,
        fromBefore: roundMoney2(fromAcc.currentBalance),
        fromAfter: roundMoney2(fromAcc.currentBalance - amt),
        toAcc,
        toBefore: roundMoney2(toAcc.currentBalance),
        toAfter: roundMoney2(toAcc.currentBalance + amt),
      };
    }

    const isNonCash = singleMode === 'loss' && singleAccountId === NON_CASH_LOSS_ACCOUNT_ID;
    const acc = isNonCash ? null : accountMap.get(singleAccountId) || null;
    if (!isNonCash && !acc) return null;

    const lines = buildManualIncomeExpenseLossLines({
      entryType: singleMode,
      amount: amt,
      categoryName: singleSelectedCategory?.name || 'Other',
      coaCode: singleSelectedCategory?.coaCode,
      account: acc,
      memo: singleNote.trim() || singleDesc.trim(),
    });
    const delta = acc ? computeCashAccountDeltaForLines(acc.id, lines) : 0;
    return {
      isTransfer: false as const,
      acc,
      accBefore: acc ? roundMoney2(acc.currentBalance) : 0,
      accAfter: acc ? roundMoney2(acc.currentBalance + delta) : 0,
      lines,
    };
  }, [
    accountMap,
    singleAccountId,
    singleAmount,
    singleDesc,
    singleMode,
    singleNote,
    singleSelectedCategory,
    singleToAccountId,
  ]);

  const singleWillOverdraft = useMemo(() => {
    const amt = roundMoney2(singleAmount ?? 0);
    if (!(amt > 0)) return false;
    if (singleMode === 'transfer') {
      const fromAcc = accountMap.get(singleAccountId);
      return Boolean(fromAcc && roundMoney2(fromAcc.currentBalance - amt) < 0);
    }
    if ((singleMode === 'expense' || singleMode === 'loss') && singleAccountId !== NON_CASH_LOSS_ACCOUNT_ID) {
      const acc = accountMap.get(singleAccountId);
      return Boolean(acc && roundMoney2(acc.currentBalance - amt) < 0);
    }
    return false;
  }, [accountMap, singleAccountId, singleAmount, singleMode]);

  const handleSingleProceedToPreview = (e: React.FormEvent) => {
    e.preventDefault();
    setSingleError(null);
    const amt = roundMoney2(singleAmount ?? 0);
    if (!(amt > 0)) {
      setSingleError('শূন্যের চেয়ে বেশি পরিমাণ লিখুন।');
      return;
    }
    if (!singleDate) {
      setSingleError('তারিখ নির্বাচন করুন।');
      return;
    }

    if (singleMode === 'transfer') {
      if (!singleAccountId || !singleToAccountId) {
        setSingleError('উৎস ও গন্তব্য অ্যাকাউন্ট নির্বাচন করুন।');
        return;
      }
      if (singleAccountId === singleToAccountId) {
        setSingleError('উৎস ও গন্তব্য অ্যাকাউন্ট ভিন্ন হতে হবে।');
        return;
      }
      const fromAcc = accountMap.get(singleAccountId);
      if (fromAcc && roundMoney2(fromAcc.currentBalance) < amt) {
        if (!singleAllowOverdraft) {
          setSingleError(
            `${fromAcc.name}-এ পর্যাপ্ত ব্যালেন্স নেই (আছে ${fmt(fromAcc.currentBalance)})। প্রয়োজনে Super Admin ওভাররাইড চালু করুন।`
          );
          return;
        }
        if (!singleOverdraftReason.trim()) {
          setSingleError('Super Admin ওভারড্রাফ্ট ওভাররাইডের কারণ লিখুন।');
          return;
        }
      }
      setAddStep('preview');
      return;
    }

    if (!singleDesc.trim()) {
      setSingleError('অনুগ্রহ করে সংক্ষিপ্ত বিবরণ লিখুন।');
      return;
    }
    if (!singleSelectedCategory) {
      setSingleError('একটি ক্যাটাগরি নির্বাচন করুন।');
      return;
    }
    if (singleAccountId !== NON_CASH_LOSS_ACCOUNT_ID) {
      const acc = accountMap.get(singleAccountId);
      if (!acc) {
        setSingleError('সঠিক ব্যাংক বা MFS অ্যাকাউন্ট নির্বাচন করুন।');
        return;
      }
      if ((singleMode === 'expense' || singleMode === 'loss') && roundMoney2(acc.currentBalance) < amt) {
        if (!singleAllowOverdraft) {
          setSingleError(
            `${acc.name}-এ পর্যাপ্ত ব্যালেন্স নেই (আছে ${fmt(acc.currentBalance)})। প্রয়োজনে Super Admin ওভাররাইড চালু করুন।`
          );
          return;
        }
        if (!singleOverdraftReason.trim()) {
          setSingleError('Super Admin ওভারড্রাফ্ট ওভাররাইডের কারণ লিখুন।');
          return;
        }
      }
    }

    setAddStep('preview');
  };

  const handleConfirmSingleSave = async () => {
    setSingleError(null);
    const amt = roundMoney2(singleAmount ?? 0);
    const override = singleWillOverdraft && singleAllowOverdraft ? singleOverdraftReason.trim() : undefined;
    setSingleSubmitting(true);
    try {
      if (singleMode === 'transfer') {
        await postTransferTransaction(
          {
            fromAccountId: singleAccountId,
            toAccountId: singleToAccountId,
            amount: amt,
            date: singleDate,
            note: singleNote.trim() || singleDesc.trim() || undefined,
            overdraftOverrideReason: override,
          },
          user
        );
        showToast(`${fmt(amt)} ট্রান্সফার লেডজারে সংরক্ষিত হয়েছে।`, 'success');
        setAddOpen(false);
        resetReceiptState();
        setCursorStack([null]);
        await loadPageAndSummary(0, null, true);
        return;
      }

      const readyUrl = receiptResult || undefined;
      const pendingUpload = receiptPromiseRef.current;
      const capturedFileName = receiptFileName;

      const created = await postIncomeExpenseLossTransaction(
        {
          entryType: singleMode,
          amount: amt,
          date: singleDate,
          accountId: singleAccountId,
          categoryName: singleSelectedCategory?.name || 'Other',
          coaCode: singleSelectedCategory?.coaCode,
          description: singleDesc.trim(),
          note: singleNote.trim() || undefined,
          receiptUrl: readyUrl,
          overdraftOverrideReason: override,
        },
        user
      );

      if (readyUrl) {
        void saveFinReceiptAttachment(
          {
            entryId: created.id,
            url: readyUrl,
            thumbUrl: getImageUrl(readyUrl, { width: 200 }),
            fileName: capturedFileName || undefined,
          },
          user
        ).catch(() => {});
      } else if (pendingUpload && receiptUploadState === 'uploading') {
        pendingUpload
          .then((url) =>
            saveFinReceiptAttachment(
              {
                entryId: created.id,
                url,
                thumbUrl: getImageUrl(url, { width: 200 }),
                fileName: capturedFileName || undefined,
              },
              user
            )
          )
          .then(() => {
            showToast('রসিদের ছবি ব্যাকগ্রাউন্ডে যুক্ত হয়েছে।', 'success');
          })
          .catch(() => {});
      }

      showToast(
        `${FIN_TYPE_LABELS_BN[singleMode]} (${fmt(amt)}) লেডজারে সংরক্ষিত হয়েছে।`,
        'success'
      );
      setAddOpen(false);
      if (receiptPreviewUrl) URL.revokeObjectURL(receiptPreviewUrl);
      setReceiptPreviewUrl(null);
      setReceiptFileName('');
      setReceiptUploadState('idle');
      setReceiptResult(null);
      receiptPromiseRef.current = null;
      receiptAbortRef.current = null;

      setCursorStack([null]);
      await loadPageAndSummary(0, null, true);
    } catch (err: any) {
      let msg = err?.message || 'লেনদেন সংরক্ষণ করা যায়নি।';
      try {
        const parsed = JSON.parse(msg);
        if (parsed?.error) msg = parsed.error;
      } catch {
        // ignore
      }
      setSingleError(msg);
      showToast(msg, 'error');
    } finally {
      setSingleSubmitting(false);
    }
  };

  // ==========================================
  // BATCH ENTRY ("একাধিক যোগ") SHEET
  // ==========================================

  const createBlankBatchRow = useCallback(
    (mode: FinCategoryGroup): BatchRowDraft => {
      const groupCats = getActiveCategoriesForGroup(mode);
      const firstCat = groupCats[0];
      return {
        uid: `row_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        date: getDhakaIsoDate(),
        title: '',
        amount: 0,
        categoryName: firstCat?.name || 'Other',
        coaCode: firstCat?.coaCode || getDefaultCoaForCategoryGroup(mode),
        accountId: defaultAccountId,
        note: '',
      };
    },
    [defaultAccountId, getActiveCategoriesForGroup]
  );

  const openBatchModal = () => {
    setBatchMode('expense');
    setBatchRows([createBlankBatchRow('expense'), createBlankBatchRow('expense')]);
    setBatchStep('form');
    setBatchAllowOverdraft(false);
    setBatchOverdraftReason('');
    setBatchError(null);
    setBatchOpen(true);
  };

  const handleBatchModeChange = (nextMode: FinCategoryGroup) => {
    setBatchMode(nextMode);
    setBatchStep('form');
    setBatchAllowOverdraft(false);
    setBatchOverdraftReason('');
    setBatchError(null);
    const groupCats = getActiveCategoriesForGroup(nextMode);
    const firstCat = groupCats[0];
    setBatchRows((prev) =>
      prev.map((row) => ({
        ...row,
        categoryName: firstCat?.name || 'Other',
        coaCode: firstCat?.coaCode || getDefaultCoaForCategoryGroup(nextMode),
        accountId:
          nextMode === 'income' && row.accountId === NON_CASH_LOSS_ACCOUNT_ID
            ? defaultAccountId
            : row.accountId,
      }))
    );
  };

  const updateBatchRow = (uid: string, patch: Partial<BatchRowDraft>) => {
    setBatchRows((prev) => prev.map((r) => (r.uid === uid ? { ...r, ...patch } : r)));
  };

  const batchTotal = useMemo(
    () => roundMoney2(batchRows.reduce((s, r) => s + roundMoney2(r.amount ?? 0), 0)),
    [batchRows]
  );

  const batchAccountPreview = useMemo(() => {
    const deltas = new Map<string, number>();
    for (const r of batchRows) {
      const amt = roundMoney2(r.amount ?? 0);
      if (!(amt > 0) || !r.accountId || r.accountId === NON_CASH_LOSS_ACCOUNT_ID) continue;
      const sign = batchMode === 'income' ? 1 : -1;
      deltas.set(r.accountId, roundMoney2((deltas.get(r.accountId) || 0) + sign * amt));
    }
    return Array.from(deltas.entries()).map(([accId, delta]) => {
      const acc = accountMap.get(accId);
      const before = roundMoney2(acc?.currentBalance ?? 0);
      const after = roundMoney2(before + delta);
      return {
        accId,
        name: acc?.name || accId,
        before,
        after,
        delta,
        isOverdraft: after < 0,
      };
    });
  }, [accountMap, batchMode, batchRows]);

  const batchDuplicateWarnings = useMemo(() => {
    const warnings: string[] = [];
    batchRows.forEach((row, idx) => {
      const amt = roundMoney2(row.amount ?? 0);
      if (!(amt > 0)) return;
      const hit = entries.find(
        (e) =>
          e.type === batchMode &&
          !reversedIds.has(e.id) &&
          !e.reversedByEntryId &&
          e.date === row.date &&
          roundMoney2(e.amount || e.totalDebit) === amt &&
          ((e.category || '').toLowerCase() === row.categoryName.toLowerCase() ||
            e.description.trim().toLowerCase() === row.title.trim().toLowerCase())
      );
      if (hit) {
        warnings.push(`সারি #${idx + 1} (${row.title || row.categoryName})-এর অনুরূপ এন্ট্রি ইতিমধ্যে আছে (${fmt(amt)}, ${row.date})।`);
      }
    });
    return warnings;
  }, [batchMode, batchRows, entries, fmt, reversedIds]);

  const handleBatchProceedToPreview = (e: React.FormEvent) => {
    e.preventDefault();
    setBatchError(null);
    if (batchRows.length === 0) {
      setBatchError('কমপক্ষে একটি সারি যোগ করুন।');
      return;
    }
    for (let i = 0; i < batchRows.length; i += 1) {
      const r = batchRows[i];
      if (!r.title.trim()) {
        setBatchError(`সারি #${i + 1}: বিবরণ প্রয়োজন।`);
        return;
      }
      if (!(roundMoney2(r.amount ?? 0) > 0)) {
        setBatchError(`সারি #${i + 1}: শূন্যের বেশি পরিমাণ লিখুন।`);
        return;
      }
      if (!r.date) {
        setBatchError(`সারি #${i + 1}: তারিখ নির্বাচন করুন।`);
        return;
      }
      if (!r.accountId) {
        setBatchError(`সারি #${i + 1}: অ্যাকাউন্ট নির্বাচন করুন।`);
        return;
      }
    }
    const overdraft = batchAccountPreview.find((p) => p.isOverdraft);
    if (overdraft) {
      if (!batchAllowOverdraft) {
        setBatchError(
          `${overdraft.name}-এ পর্যাপ্ত ব্যালেন্স নেই (আছে ${fmt(overdraft.before)}, প্রয়োজন ${fmt(Math.abs(overdraft.delta))})। প্রয়োজনে Super Admin ওভাররাইড চালু করুন।`
        );
        return;
      }
      if (!batchOverdraftReason.trim()) {
        setBatchError('Super Admin ওভারড্রাফ্ট ওভাররাইডের কারণ লিখুন।');
        return;
      }
    }
    setBatchStep('preview');
  };

  const handleConfirmBatchSave = async () => {
    setBatchSubmitting(true);
    setBatchError(null);
    const hasOverdraft = batchAccountPreview.some((p) => p.isOverdraft);
    try {
      const rowsPayload: FinBatchRowInput[] = batchRows.map((r) => ({
        date: r.date,
        title: r.title.trim(),
        amount: roundMoney2(r.amount ?? 0),
        categoryName: r.categoryName,
        coaCode: r.coaCode,
        accountId: r.accountId,
        note: r.note.trim() || undefined,
      }));
      const res = await postBatchIncomeExpenseTransaction(
        {
          entryType: batchMode,
          rows: rowsPayload,
          overdraftOverrideReason:
            hasOverdraft && batchAllowOverdraft ? batchOverdraftReason.trim() : undefined,
        },
        user
      );
      showToast(
        `${res.entries.length}টি ${FIN_GROUP_LABELS_BN[batchMode]} এন্ট্রি (মোট ${fmt(res.totalAmount)}) সংরক্ষিত হয়েছে।`,
        'success'
      );
      setBatchOpen(false);
      setCursorStack([null]);
      await loadPageAndSummary(0, null, true);
    } catch (err: any) {
      const msg = err?.message || 'ব্যাচ সংরক্ষণ ব্যর্থ হয়েছে।';
      setBatchError(msg);
      showToast(msg, 'error');
    } finally {
      setBatchSubmitting(false);
    }
  };

  // ==========================================
  // MANAGE CATEGORIES SHEET
  // ==========================================

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setCatError(null);
    if (!newCatName.trim()) {
      setCatError('ক্যাটাগরির নাম লিখুন।');
      return;
    }
    setCatSaving(true);
    try {
      const saved = await saveFinCategory(
        {
          name: newCatName,
          group: catTab,
          coaCode: newCatCoa.trim() || getDefaultCoaForCategoryGroup(catTab),
          active: true,
        },
        user
      );
      setNewCatName('');
      setNewCatCoa('');
      showToast(`"${saved.name}" ক্যাটাগরি যোগ হয়েছে।`, 'success');
      await loadMeta(true);
    } catch (err: any) {
      setCatError(err?.message || 'ক্যাটাগরি সংরক্ষণ করা যায়নি।');
    } finally {
      setCatSaving(false);
    }
  };

  const handleRenameCategory = async (cat: FinCategory) => {
    if (!editingCatName.trim()) {
      setCatError('ক্যাটাগরির নাম খালি রাখা যাবে না।');
      return;
    }
    setCatSaving(true);
    setCatError(null);
    try {
      await saveFinCategory(
        {
          id: cat.id,
          name: editingCatName,
          group: cat.group,
          coaCode: cat.coaCode,
          active: cat.active,
        },
        user
      );
      setEditingCat(null);
      showToast(`ক্যাটাগরির নাম "${editingCatName.trim()}" করা হয়েছে।`, 'success');
      await loadMeta(true);
    } catch (err: any) {
      setCatError(err?.message || 'নাম পরিবর্তন করা যায়নি।');
    } finally {
      setCatSaving(false);
    }
  };

  const handleToggleCategoryActive = async (cat: FinCategory) => {
    setCatSaving(true);
    setCatError(null);
    try {
      await toggleFinCategoryActive(cat, !cat.active, user);
      showToast(`${cat.name} ${cat.active ? 'নিষ্ক্রিয়' : 'সক্রিয়'} করা হয়েছে।`, 'success');
      await loadMeta(true);
    } catch (err: any) {
      setCatError(err?.message || 'ক্যাটাগরি পরিবর্তন করা যায়নি।');
    } finally {
      setCatSaving(false);
    }
  };

  // ==========================================
  // PAGINATION & REVERSAL
  // ==========================================

  const handleNextPage = () => {
    if (!hasMore || !lastDoc || loading) return;
    const nextIdx = pageIndex + 1;
    const nextStack = [...cursorStack.slice(0, nextIdx), lastDoc];
    setCursorStack(nextStack);
    void loadPageAndSummary(nextIdx, lastDoc, false);
  };

  const handlePrevPage = () => {
    if (pageIndex <= 0 || loading) return;
    const prevIdx = pageIndex - 1;
    const prevCursor = cursorStack[prevIdx] ?? null;
    void loadPageAndSummary(prevIdx, prevCursor, false);
  };

  const handleRefresh = () => {
    setCursorStack([null]);
    void loadPageAndSummary(0, null, true);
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

  const handleConfirmReverse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseTarget) return;
    if (reverseReason.trim().length < 3) {
      setReverseError('কমপক্ষে ৩ অক্ষরের একটি স্পষ্ট কারণ লিখুন।');
      return;
    }
    if (reversePredictedNegativeAccounts.length > 0 && !reverseAllowOverdraft) {
      setReverseError(
        `রিভার্স করলে ${reversePredictedNegativeAccounts.map((a) => `${a.name} (${fmt(a.after)})`).join(', ')} ঋণাত্মক হবে। প্রয়োজনে Super Admin ওভাররাইড চালু করুন।`
      );
      return;
    }
    if (reverseAllowOverdraft && !reverseOverdraftReason.trim()) {
      setReverseError('Super Admin ওভারড্রাফ্ট ওভাররাইডের কারণ লিখতে হবে।');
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
      setReverseAllowOverdraft(false);
      setReverseOverdraftReason('');
      showToast('রিভার্সাল এন্ট্রি লেডজারে যুক্ত হয়েছে ও ব্যালেন্স আপডেট হয়েছে।', 'success');
      setCursorStack([null]);
      await loadPageAndSummary(0, null, true);
    } catch (err: any) {
      setReverseError(err?.message || 'রিভার্স করা যায়নি।');
    } finally {
      setReversing(false);
    }
  };

  const singleModalCategories =
    singleMode === 'transfer' ? [] : getActiveCategoriesForGroup(singleMode);
  const batchModalCategories = getActiveCategoriesForGroup(batchMode);
  const manageCategoriesList = categories.filter((c) => c.group === catTab);

  const activeFilterCount =
    (accountFilter !== 'all' ? 1 : 0) +
    (typeFilter !== 'all' ? 1 : 0) +
    (categoryFilter !== 'all' ? 1 : 0) +
    (datePreset !== 'month' ? 1 : 0) +
    (searchText.trim() ? 1 : 0);

  const getAccountNames = useCallback(
    (entry: FinLedgerEntry) =>
      entry.accountIds.map((id) => accountMap.get(id)?.name || id),
    [accountMap]
  );

  const getMetaFlags = useCallback((entry: FinLedgerEntry, isReversed: boolean) => {
    const flags: string[] = [];
    if (entry.isHistorical) flags.push('Historical');
    if (entry.isOpening) flags.push('প্রারম্ভিক');
    if (entry.historicalDateApprox) flags.push('তারিখ আনুমানিক');
    if (isReversed) flags.push('রিভার্সড');
    return flags;
  }, []);

  return (
    <FinanceShell
      activeTab="fin_income_expense"
      onNavigate={onNavigate}
      loading={loading}
      onRefresh={handleRefresh}
    >
      <div className="space-y-4 sm:space-y-5 pb-16 md:pb-0">
        {errorMsg && (
          <div className="fin-enter flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[13px] font-medium text-[var(--color-danger-text)]">
            <AlertCircle size={15} className="shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* ওপরে শিরোনাম ও প্রধান অ্যাকশন বোতাম ("লেনদেন যোগ", "একাধিক যোগ", "ক্যাটাগরি") */}
        <section className="fin-enter flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h2 className="text-[16px] sm:text-[18px] font-bold text-[var(--color-text-primary)] tracking-tight">
              আয় ও ব্যয়
            </h2>
            <p className="text-[12px] text-[var(--color-text-muted)]">
              ব্যয়, আয়, লস ও অভ্যন্তরীণ ট্রান্সফার পরিচালনা করুন।
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setCatError(null);
                setEditingCat(null);
                setCatModalOpen(true);
              }}
              className="fin-glass-card fin-btn-motion sm-btn-press inline-flex items-center gap-1.5 px-3 py-2 rounded-2xl text-[12.5px] font-semibold text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer whitespace-nowrap"
            >
              <Settings2 size={14} className="text-gold-400" />
              <span>ক্যাটাগরি</span>
            </button>

            <button
              type="button"
              onClick={openBatchModal}
              className="fin-glass-card fin-btn-motion sm-btn-press inline-flex items-center gap-1.5 px-3 py-2 rounded-2xl text-[12.5px] font-semibold text-[var(--color-text-primary)] cursor-pointer whitespace-nowrap"
            >
              <Layers size={14} className="text-gold-400" />
              <span>একাধিক যোগ</span>
            </button>

            <button
              type="button"
              onClick={() => openSingleModal('expense')}
              className="hidden md:inline-flex fin-btn-motion sm-btn-press items-center gap-1.5 px-4 py-2 rounded-2xl text-[12.5px] font-semibold bg-gold-500 text-dark-bg hover:bg-gold-400 shadow-xs cursor-pointer whitespace-nowrap"
            >
              <Plus size={14} />
              <span>লেনদেন যোগ</span>
            </button>
          </div>
        </section>

        {/* BENTO লেআউট: বাঁয়ে বড় "নিট ফলাফল" হিরো কার্ড, ডানে তিনটি ছোট কার্ড (আয়, ব্যয়, লস) */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch fin-enter fin-enter-d1">
          {/* বাম: বড় "নিট ফলাফল" হিরো কার্ড */}
          <div className="lg:col-span-5 fin-glass-hero rounded-3xl p-5 flex flex-col justify-between gap-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-[11px] sm:text-[12px] font-semibold uppercase tracking-wider text-[var(--color-text-secondary)]">
                  নিট ফলাফল
                </div>
                <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
                  আয় − ব্যয় − লস
                </div>
              </div>
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-semibold ${
                  netResult >= 0
                    ? 'bg-[var(--color-success-bg)] border-[var(--color-success-border)] text-[var(--color-success-text)]'
                    : 'bg-[var(--color-danger-bg)] border-[var(--color-danger-border)] text-[var(--color-danger-text)]'
                }`}
              >
                {netResult >= 0 ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
                <span>{netResult >= 0 ? 'উদ্বৃত্ত' : 'ঘাটতি'}</span>
              </span>
            </div>

            <div>
              {summaryLoading && !summary ? (
                <div className="h-9 w-44 rounded-lg fin-skeleton" />
              ) : (
                <div
                  className={`text-[26px] sm:text-[32px] leading-tight font-bold font-mono tabular-nums ${
                    netResult >= 0
                      ? 'text-[var(--color-success-text)]'
                      : 'text-[var(--color-danger-text)]'
                  }`}
                >
                  {netResult > 0 ? '+' : ''}
                  <AnimatedMoney value={netResult} format={settings.numberFormat} />
                </div>
              )}
            </div>

            <div className="pt-2.5 border-t border-[var(--color-border-subtle)] flex items-center justify-between text-[12px] text-[var(--color-text-muted)] tabular-nums">
              <span>মোট সক্রিয় এন্ট্রি</span>
              <span className="font-semibold text-[var(--color-text-primary)]">
                {formatCountDisplay(
                  (summary?.incomeCount ?? 0) + (summary?.expenseCount ?? 0) + (summary?.lossCount ?? 0),
                  settings.numberFormat
                )}টি
              </span>
            </div>
          </div>

          {/* ডান: তিনটি ছোট কার্ড (আয়, ব্যয়, লস) */}
          <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <button
              type="button"
              onClick={() => setTypeFilter((prev) => (prev === 'income' ? 'all' : 'income'))}
              className={`fin-glass-card fin-card-hover text-left rounded-2xl p-4 flex flex-col justify-between gap-2 cursor-pointer ${
                typeFilter === 'income' ? 'ring-2 ring-emerald-500/60' : ''
              }`}
            >
              <div className="text-[12px] font-semibold text-[var(--color-text-secondary)]">
                আয়
              </div>
              {summaryLoading && !summary ? (
                <div className="h-7 w-24 rounded-md fin-skeleton" />
              ) : (
                <div className="text-[21px] sm:text-[23px] leading-tight font-bold font-mono tabular-nums text-[var(--color-success-text)]">
                  <AnimatedMoney value={totalIncome} format={settings.numberFormat} />
                </div>
              )}
              <div className="text-[11px] text-[var(--color-text-muted)] tabular-nums">
                {formatCountDisplay(summary?.incomeCount ?? 0, settings.numberFormat)}টি এন্ট্রি
              </div>
            </button>

            <button
              type="button"
              onClick={() => setTypeFilter((prev) => (prev === 'expense' ? 'all' : 'expense'))}
              className={`fin-glass-card fin-card-hover text-left rounded-2xl p-4 flex flex-col justify-between gap-2 cursor-pointer ${
                typeFilter === 'expense' ? 'ring-2 ring-amber-500/60' : ''
              }`}
            >
              <div className="text-[12px] font-semibold text-[var(--color-text-secondary)]">
                ব্যয়
              </div>
              {summaryLoading && !summary ? (
                <div className="h-7 w-24 rounded-md fin-skeleton" />
              ) : (
                <div className="text-[21px] sm:text-[23px] leading-tight font-bold font-mono tabular-nums text-[var(--color-warning-text)]">
                  <AnimatedMoney value={totalExpense} format={settings.numberFormat} />
                </div>
              )}
              <div className="text-[11px] text-[var(--color-text-muted)] tabular-nums">
                {formatCountDisplay(summary?.expenseCount ?? 0, settings.numberFormat)}টি এন্ট্রি
              </div>
            </button>

            <button
              type="button"
              onClick={() => setTypeFilter((prev) => (prev === 'loss' ? 'all' : 'loss'))}
              className={`fin-glass-card fin-card-hover text-left rounded-2xl p-4 flex flex-col justify-between gap-2 cursor-pointer ${
                typeFilter === 'loss' ? 'ring-2 ring-rose-500/60' : ''
              }`}
            >
              <div className="text-[12px] font-semibold text-[var(--color-text-secondary)]">
                লস
              </div>
              {summaryLoading && !summary ? (
                <div className="h-7 w-24 rounded-md fin-skeleton" />
              ) : (
                <div className="text-[21px] sm:text-[23px] leading-tight font-bold font-mono tabular-nums text-[var(--color-danger-text)]">
                  <AnimatedMoney value={totalLoss} format={settings.numberFormat} />
                </div>
              )}
              <div className="text-[11px] text-[var(--color-text-muted)] tabular-nums">
                {formatCountDisplay(summary?.lossCount ?? 0, settings.numberFormat)}টি এন্ট্রি
              </div>
            </button>
          </div>
        </section>

        {/* নিচে ক্যাটাগরি-ভিত্তিক খরচ অনুভূমিক বার (বড় থেকে ছোট, ট্যাপে সেই ক্যাটাগরির ফিল্টার) */}
        {categoryExpenseBars.length > 0 && (
          <section className="fin-glass-card fin-enter fin-enter-d2 rounded-3xl p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[14px] font-bold text-[var(--color-text-primary)] tracking-tight">
                  ক্যাটাগরি-ভিত্তিক খরচ
                </h3>
                <p className="text-[11.5px] text-[var(--color-text-muted)]">
                  যেকোনো বারে ট্যাপ করলে ওই ক্যাটাগরির এন্ট্রি ফিল্টার হবে
                </p>
              </div>
              {categoryFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setCategoryFilter('all')}
                  className="fin-btn-motion inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[12px] font-semibold bg-gold-500/18 text-gold-300 border border-gold-500/35 cursor-pointer"
                >
                  <X size={12} />
                  <span>ফিল্টার সরান</span>
                </button>
              )}
            </div>

            <div className="space-y-2">
              {categoryExpenseBars.map((item) => {
                const pct = Math.min(
                  100,
                  Math.max(4, Math.round((item.totalAmount / maxCategoryBarAmount) * 100))
                );
                const isSelected = categoryFilter === item.category;
                const barTone =
                  item.type === 'income'
                    ? 'bg-linear-to-r from-emerald-600 to-emerald-500'
                    : item.type === 'loss'
                    ? 'bg-linear-to-r from-rose-600 to-rose-500'
                    : 'bg-linear-to-r from-amber-600 to-[#D4AF37]';

                return (
                  <button
                    key={`${item.type}_${item.category}`}
                    type="button"
                    onClick={() => setCategoryFilter(isSelected ? 'all' : item.category)}
                    className={`w-full text-left rounded-2xl px-3 py-2 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-gold-500/16 ring-1 ring-gold-500/65'
                        : 'hover:bg-white/[0.04]'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2 text-[13px] mb-1.5">
                      <div className="flex items-baseline gap-2 min-w-0">
                        <span className="font-semibold text-[var(--color-text-primary)] truncate">
                          {item.category}
                        </span>
                        <span className="text-[11px] text-[var(--color-text-muted)] shrink-0">
                          {formatCountDisplay(item.count, settings.numberFormat)}টি
                        </span>
                      </div>
                      <span className="font-mono font-bold tabular-nums text-[13px] text-[var(--color-text-primary)] shrink-0">
                        <AnimatedMoney value={item.totalAmount} format={settings.numberFormat} />
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-dark-bg/85 overflow-hidden">
                      <div
                        className={`fin-bar-fill h-full rounded-full ${barTone}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* সংকুচিত ফিল্টার বার */}
        <section className="fin-glass-card fin-enter fin-enter-d3 rounded-2xl p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
              <div className="inline-flex items-center gap-0.5 bg-dark-bg/65 p-1 rounded-xl border border-[var(--color-border-primary)] overflow-x-auto max-w-full no-scrollbar">
                {DATE_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyDatePreset(p.id)}
                    className={`fin-btn-motion px-3 py-1 rounded-lg text-[12px] font-semibold whitespace-nowrap cursor-pointer ${
                      datePreset === p.id
                        ? 'bg-gold-500 text-dark-bg shadow-2xs'
                        : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <div className="hidden md:flex flex-wrap items-center gap-1.5 flex-1 min-w-0">
                <select
                  aria-label="ধরন ফিল্টার"
                  value={typeFilter}
                  onChange={(e) =>
                    setTypeFilter(e.target.value as 'all' | 'expense' | 'income' | 'loss' | 'transfer')
                  }
                  className="rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-1 text-[12px] font-medium text-[var(--color-input-text)] cursor-pointer focus:border-gold-500 focus:outline-hidden"
                >
                  <option value="all">সব ধরন</option>
                  <option value="expense">{FIN_TYPE_LABELS_BN.expense}</option>
                  <option value="income">{FIN_TYPE_LABELS_BN.income}</option>
                  <option value="loss">{FIN_TYPE_LABELS_BN.loss}</option>
                  <option value="transfer">{FIN_TYPE_LABELS_BN.transfer}</option>
                </select>

                <select
                  aria-label="ক্যাটাগরি ফিল্টার"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-1 text-[12px] font-medium text-[var(--color-input-text)] cursor-pointer focus:border-gold-500 focus:outline-hidden max-w-[160px]"
                >
                  <option value="all">সব ক্যাটাগরি</option>
                  {allCategoryFilterOptions.map((cName) => (
                    <option key={cName} value={cName}>
                      {cName}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="অ্যাকাউন্ট ফিল্টার"
                  value={accountFilter}
                  onChange={(e) => setAccountFilter(e.target.value)}
                  className="rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-1 text-[12px] font-medium text-[var(--color-input-text)] cursor-pointer focus:border-gold-500 focus:outline-hidden"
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

                <div className="relative min-w-[160px] max-w-[240px] flex-1">
                  <Search
                    size={13}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]"
                  />
                  <input
                    type="text"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="বিবরণ, নোট, ক্যাটাগরি..."
                    className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] pl-8 pr-3 py-1 text-[12px] text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setMobileFilterOpen(true)}
                className="md:hidden fin-btn-motion inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12px] font-semibold bg-[var(--color-input-bg)] text-[var(--color-text-primary)] border border-[var(--color-border-primary)] cursor-pointer"
              >
                <SlidersHorizontal size={13} className="text-gold-400" />
                <span>ফিল্টার</span>
                {activeFilterCount > 0 && (
                  <span className="px-1.5 rounded-md text-[10px] font-bold bg-gold-500 text-dark-bg tabular-nums">
                    {formatCountDisplay(activeFilterCount, settings.numberFormat)}
                  </span>
                )}
              </button>

              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="hidden md:inline-flex fin-btn-motion items-center gap-1 px-2.5 py-1 rounded-xl text-[12px] font-medium text-[var(--color-text-secondary)] hover:bg-white/[0.06] cursor-pointer"
                >
                  <X size={12} />
                  <span>রিসেট</span>
                </button>
              )}
            </div>
          </div>

          {datePreset === 'custom' && (
            <div className="hidden md:flex flex-wrap items-center gap-2.5 pt-2 border-t border-[var(--color-border-subtle)] text-[12px]">
              <span className="text-[var(--color-text-muted)] font-medium">কাস্টম তারিখ:</span>
              <input
                type="date"
                aria-label="শুরু তারিখ"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1 text-[12px] font-mono text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
              />
              <span className="text-[var(--color-text-muted)]">থেকে</span>
              <input
                type="date"
                aria-label="শেষ তারিখ"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1 text-[12px] font-mono text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
              />
            </div>
          )}

          {/* Mobile Quick Search */}
          <div className="md:hidden relative">
            <Search
              size={13}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]"
            />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="বিবরণ, নোট বা ক্যাটাগরি খুঁজুন..."
              className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] pl-8 pr-3 py-1.5 text-[12.5px] text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
            />
          </div>
        </section>

        {/* সাম্প্রতিক এন্ট্রির টাইমলাইন (Transactions-এর একই সারি নকশা) */}
        <section className="space-y-3 fin-enter fin-enter-d4">
          <div className="flex items-center justify-between px-1">
            <h3 className="text-[14px] font-bold text-[var(--color-text-primary)] tracking-tight">
              সাম্প্রতিক এন্ট্রি
            </h3>
            <span className="text-[12px] text-[var(--color-text-muted)] tabular-nums">
              {formatCountDisplay(visibleEntries.length, settings.numberFormat)}টি দেখানো হচ্ছে
            </span>
          </div>

          <FinTimelineFeed
            entries={visibleEntries}
            loading={loading}
            numberFormat={settings.numberFormat}
            reversedIds={reversedIds}
            expandedId={expandedId}
            onToggleExpand={(id) => setExpandedId((prev) => (prev === id ? null : id))}
            getAccountNames={getAccountNames}
            getMetaFlags={getMetaFlags}
            canReverseEntry={(_entry, isReversed, isReversal) => !isReversed && !isReversal}
            onReverse={(entry) => {
              setReverseTarget(entry);
              setReverseReason('');
              setReverseAllowOverdraft(false);
              setReverseOverdraftReason('');
              setReverseError(null);
            }}
            onViewReceipt={setReceiptTarget}
            emptyState={
              <div className="fin-glass-card rounded-3xl py-10 px-6 flex flex-col items-center text-center max-w-md mx-auto">
                <div className="w-14 h-14 rounded-2xl bg-gold-500/15 border border-gold-500/35 flex items-center justify-center text-gold-300 mb-3.5">
                  <ReceiptText size={26} />
                </div>
                <h3 className="text-[15px] font-bold text-[var(--color-text-primary)]">
                  কোনো আয় বা ব্যয় পাওয়া যায়নি
                </h3>
                <p className="mt-1 text-[13px] text-[var(--color-text-muted)]">
                  নতুন খরচ, আয়, লস বা ট্রান্সফার যোগ করুন অথবা তারিখের ফিল্টার পরিবর্তন করুন।
                </p>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => openSingleModal('expense')}
                  leftIcon={<Plus size={14} />}
                  className="mt-4 fin-btn-motion"
                >
                  প্রথম লেনদেন যোগ করুন
                </Button>
              </div>
            }
          />
        </section>

        {/* Cursor Pagination Footer */}
        <div className="fin-glass-card rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <span className="text-[var(--color-text-muted)] tabular-nums">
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

        {/* Mobile Floating Button */}
        <button
          type="button"
          onClick={() => openSingleModal('expense')}
          className="md:hidden fin-btn-motion fixed bottom-5 right-4 z-30 min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-gold-500 text-dark-bg hover:bg-gold-400 text-[13px] font-semibold shadow-lg border border-gold-300/40 cursor-pointer"
          aria-label="লেনদেন যোগ"
        >
          <Plus size={16} />
          <span>লেনদেন যোগ</span>
        </button>
      </div>

      {/* ==========================================
          MOBILE FILTER BOTTOM SHEET
         ========================================== */}
      <FinResponsiveSheet
        isOpen={mobileFilterOpen}
        onClose={() => setMobileFilterOpen(false)}
        title="আয় ও ব্যয় ফিল্টার"
        subtitle="সময়, ধরন, ক্যাটাগরি বা অ্যাকাউন্ট অনুযায়ী দেখুন"
        mobileOnlyBottom
      >
        <div className="space-y-4 text-[13px]">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-text-muted)] mb-1.5">
              সময়কাল
            </div>
            <div className="flex flex-wrap gap-1.5">
              {DATE_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyDatePreset(p.id)}
                  className={`px-3 py-1.5 rounded-xl text-[12px] font-semibold cursor-pointer transition-colors ${
                    datePreset === p.id
                      ? 'bg-gold-500 text-dark-bg'
                      : 'bg-dark-bg/55 border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-medium text-[var(--color-text-secondary)] mb-1">
                শুরু তারিখ
              </label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => {
                  setDatePreset('custom');
                  setStartDate(e.target.value);
                }}
                className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-2 text-[12px] font-mono text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--color-text-secondary)] mb-1">
                শেষ তারিখ
              </label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => {
                  setDatePreset('custom');
                  setEndDate(e.target.value);
                }}
                className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-2 text-[12px] font-mono text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[var(--color-text-secondary)] mb-1">
              ধরন
            </label>
            <select
              value={typeFilter}
              onChange={(e) =>
                setTypeFilter(e.target.value as 'all' | 'expense' | 'income' | 'loss' | 'transfer')
              }
              className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
            >
              <option value="all">সব ধরন</option>
              <option value="expense">{FIN_TYPE_LABELS_BN.expense}</option>
              <option value="income">{FIN_TYPE_LABELS_BN.income}</option>
              <option value="loss">{FIN_TYPE_LABELS_BN.loss}</option>
              <option value="transfer">{FIN_TYPE_LABELS_BN.transfer}</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[var(--color-text-secondary)] mb-1">
              ক্যাটাগরি
            </label>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
            >
              <option value="all">সব ক্যাটাগরি</option>
              {allCategoryFilterOptions.map((cName) => (
                <option key={cName} value={cName}>
                  {cName}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[var(--color-text-secondary)] mb-1">
              অ্যাকাউন্ট
            </label>
            <select
              value={accountFilter}
              onChange={(e) => setAccountFilter(e.target.value)}
              className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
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

          <div className="pt-2 flex items-center justify-between gap-2 border-t border-[var(--color-border-subtle)]">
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

      {/* ==========================================
          SINGLE ADD TRANSACTION SLIDE-OVER / BOTTOM SHEET
         ========================================== */}
      <FinResponsiveSheet
        isOpen={addOpen}
        onClose={() => {
          if (!singleSubmitting) {
            resetReceiptState();
            setAddOpen(false);
          }
        }}
        disableClose={singleSubmitting}
        title={addStep === 'form' ? 'নতুন লেনদেন যোগ করুন' : 'সংরক্ষণের আগে যাচাই'}
        subtitle={
          addStep === 'form'
            ? 'খরচ, আয়, লস বা ট্রান্সফার লেডজারে যুক্ত করুন'
            : 'অ্যাকাউন্টের ব্যালেন্স ও পরিমাণ ঠিক আছে কি না দেখে নিন'
        }
        size="md"
      >
        <div className="space-y-4">
          {/* বড় সেগমেন্টেড টগল: খরচ / আয় / লস / ট্রান্সফার */}
          <div className="grid grid-cols-4 gap-1.5 p-1.5 rounded-2xl bg-dark-bg/55 border border-[var(--color-border-primary)]">
            {(
              [
                { id: 'expense', label: 'খরচ', activeCls: 'bg-orange-600 text-white shadow-sm' },
                { id: 'income', label: 'আয়', activeCls: 'bg-emerald-600 text-white shadow-sm' },
                { id: 'loss', label: 'লস', activeCls: 'bg-rose-600 text-white shadow-sm' },
                { id: 'transfer', label: 'ট্রান্সফার', activeCls: 'bg-sky-600 text-white shadow-sm' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                disabled={singleSubmitting}
                onClick={() => handleSingleModeChange(tab.id)}
                className={`fin-btn-motion py-2.5 px-2 rounded-xl text-[13px] font-bold transition-colors cursor-pointer ${
                  singleMode === tab.id
                    ? tab.activeCls
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {singleError && (
            <div className="p-3 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[12.5px] font-semibold text-[var(--color-danger-text)] flex items-center gap-2">
              <AlertCircle size={14} className="shrink-0" />
              <span>{singleError}</span>
            </div>
          )}

          {addStep === 'form' ? (
            <form onSubmit={handleSingleProceedToPreview} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">
                    পরিমাণ *
                  </label>
                  <NumberInput
                    value={singleAmount}
                    onChange={setSingleAmount}
                    format={settings.numberFormat}
                    min={0}
                    ariaLabel="লেনদেনের পরিমাণ"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">
                    তারিখ *
                  </label>
                  <input
                    type="date"
                    required
                    value={singleDate}
                    onChange={(e) => setSingleDate(e.target.value)}
                    className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] font-mono text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                  />
                </div>
              </div>

              {singleMode === 'transfer' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">
                      কোন অ্যাকাউন্ট থেকে *
                    </label>
                    <select
                      value={singleAccountId}
                      onChange={(e) => setSingleAccountId(e.target.value)}
                      className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                    >
                      {activeAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name} ({fmt(acc.currentBalance)}){acc.currentBalance < 0 ? ' [ঋণাত্মক]' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">
                      কোন অ্যাকাউন্টে *
                    </label>
                    <select
                      value={singleToAccountId}
                      onChange={(e) => setSingleToAccountId(e.target.value)}
                      className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                    >
                      {activeAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name} ({fmt(acc.currentBalance)}){acc.currentBalance < 0 ? ' [ঋণাত্মক]' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">
                      {singleMode === 'income' ? 'কোন অ্যাকাউন্টে জমা *' : 'কোন অ্যাকাউন্ট থেকে *'}
                    </label>
                    <select
                      value={singleAccountId}
                      onChange={(e) => setSingleAccountId(e.target.value)}
                      className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                    >
                      {activeAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name} ({fmt(acc.currentBalance)}){acc.currentBalance < 0 ? ' [ঋণাত্মক]' : ''}
                        </option>
                      ))}
                      {singleMode === 'loss' && (
                        <option value={NON_CASH_LOSS_ACCOUNT_ID}>
                          নন-ক্যাশ সম্পদ (স্টক / সরঞ্জাম)
                        </option>
                      )}
                    </select>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]">
                        ক্যাটাগরি *
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setCatTab(singleMode);
                          setCatError(null);
                          setCatModalOpen(true);
                        }}
                        className="text-[11px] font-semibold text-gold-300 hover:underline cursor-pointer"
                      >
                        পরিচালনা
                      </button>
                    </div>
                    <select
                      value={singleCategoryId}
                      onChange={(e) => setSingleCategoryId(e.target.value)}
                      className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                    >
                      {singleModalCategories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">
                  {singleMode === 'transfer' ? 'রেফারেন্স / নোট' : 'বিবরণ *'}
                </label>
                <input
                  type="text"
                  required={singleMode !== 'transfer'}
                  value={singleDesc}
                  onChange={(e) => setSingleDesc(e.target.value)}
                  placeholder={
                    singleMode === 'expense'
                      ? 'যেমন: ডেলিভারি রাইডার খরচ বা মার্কেটিং বিল'
                      : singleMode === 'income'
                      ? 'যেমন: কুরিয়ার ক্লেইম বা অন্যান্য আয়'
                      : singleMode === 'loss'
                      ? 'যেমন: ক্ষতিগ্রস্ত পণ্যের লস'
                      : 'যেমন: bKash থেকে City Bank-এ সুইপ'
                  }
                  className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
                />
              </div>

              {singleMode !== 'transfer' && (
                <>
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">
                      নোট (ঐচ্ছিক)
                    </label>
                    <input
                      type="text"
                      value={singleNote}
                      onChange={(e) => setSingleNote(e.target.value)}
                      placeholder="ঐচ্ছিক মেমো বা ইনভয়েস রেফারেন্স"
                      className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
                    />
                  </div>

                  {/* Background Non-Blocking Receipt Upload */}
                  <div className="rounded-2xl border border-dashed border-[var(--color-border-primary)] bg-dark-bg/55 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer">
                        <Upload size={14} className="text-gold-400" />
                        <span>{receiptFileName ? 'রসিদ পরিবর্তন করুন' : 'রসিদের ছবি যুক্ত করুন (ঐচ্ছিক)'}</span>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleReceiptFileChange}
                          className="sr-only"
                        />
                      </label>

                      {receiptUploadState === 'uploading' && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--color-warning-text)]">
                          <Loader2 size={12} className="animate-spin" />
                          <span>আপলোড হচ্ছে ({receiptUploadPct}%) — যেকোনো সময় সংরক্ষণ করুন</span>
                        </span>
                      )}
                      {receiptUploadState === 'ready' && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--color-success-text)]">
                          <CheckCircle2 size={12} />
                          <span>রসিদ প্রস্তুত</span>
                        </span>
                      )}
                      {receiptUploadState === 'error' && (
                        <span className="text-[11px] font-semibold text-[var(--color-danger-text)]">
                          আপলোড ব্যর্থ (তবুও সংরক্ষণ করা যাবে)
                        </span>
                      )}
                    </div>

                    {receiptPreviewUrl && (
                      <div className="mt-2.5 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <img
                            src={receiptPreviewUrl}
                            alt="Receipt preview"
                            className="w-10 h-10 rounded-lg object-cover border border-[var(--color-border-primary)] shrink-0"
                          />
                          <span className="text-[11.5px] text-[var(--color-text-secondary)] truncate">
                            {receiptFileName}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={resetReceiptState}
                          className="text-[11px] font-semibold text-[var(--color-text-muted)] hover:text-[var(--color-danger-text)] cursor-pointer"
                        >
                          সরান
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Live Duplicate Warning */}
              {singleDuplicateMatches.length > 0 && (
                <div className="p-3 rounded-xl bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] text-[12px] text-[var(--color-warning-text)] flex items-start gap-2">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  <div>
                    <span className="font-bold">সম্ভাব্য ডুপ্লিকেট সতর্কতা:</span> {singleDate} তারিখে{' '}
                    {fmt(roundMoney2(singleAmount ?? 0))} পরিমাণের অনুরূপ এন্ট্রি ইতিমধ্যে আছে ({singleDuplicateMatches[0].description})।
                  </div>
                </div>
              )}

              {singleWillOverdraft && (
                <div className="p-3 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] space-y-2 text-[12px]">
                  <div className="font-bold text-[var(--color-danger-text)]">
                    ওভারড্রাফ্ট সতর্কতা: এটি করলে {accountMap.get(singleAccountId)?.name || singleAccountId}-এর ব্যালেন্স ঋণাত্মক হবে।
                  </div>
                  <label className="inline-flex items-center gap-2 font-semibold text-[var(--color-danger-text)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={singleAllowOverdraft}
                      onChange={(e) => setSingleAllowOverdraft(e.target.checked)}
                      className="rounded border-[var(--color-danger-border)] accent-rose-500"
                    />
                    <span>Super Admin ওভারড্রাফ্ট ওভাররাইড</span>
                  </label>
                  {singleAllowOverdraft && (
                    <input
                      type="text"
                      value={singleOverdraftReason}
                      onChange={(e) => setSingleOverdraftReason(e.target.value)}
                      placeholder="কারণ লিখুন (বাধ্যতামূলক)..."
                      className="w-full rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-[12px] text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
                    />
                  )}
                </div>
              )}

              <div className="pt-3 flex items-center justify-end gap-2 border-t border-[var(--color-border-subtle)]">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    resetReceiptState();
                    setAddOpen(false);
                  }}
                >
                  বাতিল
                </Button>
                <Button type="submit" variant="primary" size="sm">
                  যাচাই করুন
                </Button>
              </div>
            </form>
          ) : (
            <div className="space-y-3.5">
              {singleDuplicateMatches.length > 0 && (
                <div className="p-3 rounded-xl bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] text-[12px] text-[var(--color-warning-text)] flex items-start gap-2">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  <span>
                    সতর্কতা: {singleDate} তারিখে {fmt(roundMoney2(singleAmount ?? 0))} পরিমাণের অনুরূপ এন্ট্রি আগে থেকেই রয়েছে। নিশ্চিত হয়ে সংরক্ষণ করুন।
                  </span>
                </div>
              )}

              {singlePreviewData?.isTransfer ? (
                <div className="rounded-2xl border border-[var(--color-border-primary)] bg-dark-bg/55 p-3.5 space-y-2.5 text-[12.5px]">
                  <div className="font-bold text-[var(--color-text-primary)] flex items-center gap-1.5">
                    <ArrowLeftRight size={14} className="text-gold-400" />
                    <span>
                      ট্রান্সফার {fmt(roundMoney2(singleAmount ?? 0))} · {formatFinDateLabel(singleDate, settings.numberFormat)}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-xl bg-dark-elevated/85 p-2.5 border border-[var(--color-border-subtle)]">
                      <div className="text-[11px] text-[var(--color-text-muted)]">থেকে: {singlePreviewData.fromAcc.name}</div>
                      <div className="font-mono font-bold tabular-nums text-[var(--color-text-primary)]">
                        {fmt(singlePreviewData.fromBefore)} → {fmt(singlePreviewData.fromAfter)}
                      </div>
                    </div>
                    <div className="rounded-xl bg-dark-elevated/85 p-2.5 border border-[var(--color-border-subtle)]">
                      <div className="text-[11px] text-[var(--color-text-muted)]">এতে: {singlePreviewData.toAcc.name}</div>
                      <div className="font-mono font-bold tabular-nums text-[var(--color-success-text)]">
                        {fmt(singlePreviewData.toBefore)} → {fmt(singlePreviewData.toAfter)}
                      </div>
                    </div>
                  </div>
                </div>
              ) : singlePreviewData && !singlePreviewData.isTransfer ? (
                <div className="rounded-2xl border border-[var(--color-border-primary)] bg-dark-bg/55 p-3.5 space-y-2.5 text-[12.5px]">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="font-bold text-[var(--color-text-primary)]">
                        {singleDesc.trim()}
                      </div>
                      <div className="text-[11px] text-[var(--color-text-muted)]">
                        {formatFinDateLabel(singleDate, settings.numberFormat)} · {FIN_TYPE_LABELS_BN[singleMode]} · {singleSelectedCategory?.name}
                      </div>
                    </div>
                    <span className="text-base font-mono font-bold tabular-nums text-[var(--color-text-primary)] shrink-0">
                      {fmt(roundMoney2(singleAmount ?? 0))}
                    </span>
                  </div>

                  {singlePreviewData.acc ? (
                    <div className="rounded-xl bg-dark-elevated/85 px-3 py-2 border border-[var(--color-border-subtle)] flex items-center justify-between">
                      <span className="text-[var(--color-text-secondary)] font-semibold">
                        {singlePreviewData.acc.name} ব্যালেন্স
                      </span>
                      <span className="font-mono font-bold tabular-nums text-[var(--color-text-primary)]">
                        {fmt(singlePreviewData.accBefore)} → {fmt(singlePreviewData.accAfter)}
                      </span>
                    </div>
                  ) : (
                    <div className="rounded-xl bg-dark-elevated/85 px-3 py-2 border border-[var(--color-border-subtle)] text-[11.5px] text-[var(--color-text-secondary)]">
                      নন-ক্যাশ লস সমন্বয় (কোনো ব্যাংক বা ওয়ালেট ব্যালেন্স পরিবর্তন হবে না)।
                    </div>
                  )}

                  <div className="space-y-1 pt-1">
                    {singlePreviewData.lines.map((l, idx) => (
                      <div key={idx} className="flex items-center justify-between text-[11.5px] text-[var(--color-text-muted)]">
                        <span>
                          {l.coaCode} · {l.coaName}
                        </span>
                        <span className="font-mono tabular-nums font-semibold text-[var(--color-text-secondary)]">
                          {l.debit > 0 ? `Dr ${fmt(l.debit)}` : `Cr ${fmt(l.credit)}`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="pt-3 flex items-center justify-between gap-2 border-t border-[var(--color-border-subtle)]">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={singleSubmitting}
                  onClick={() => setAddStep('form')}
                >
                  ফিরে যান
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  isLoading={singleSubmitting}
                  onClick={() => void handleConfirmSingleSave()}
                >
                  সংরক্ষণ করুন
                </Button>
              </div>
            </div>
          )}
        </div>
      </FinResponsiveSheet>

      {/* ==========================================
          ADD MULTIPLE (BATCH) SLIDE-OVER / BOTTOM SHEET
         ========================================== */}
      <FinResponsiveSheet
        isOpen={batchOpen}
        onClose={() => !batchSubmitting && setBatchOpen(false)}
        disableClose={batchSubmitting}
        title={batchStep === 'form' ? 'একাধিক লেনদেন যোগ করুন' : 'ব্যাচ যাচাই করুন'}
        subtitle="সব সারি একসাথে একটি নিরাপদ ব্যাচে সংরক্ষিত হবে।"
        size="lg"
      >
        <div className="space-y-3.5">
          {/* Batch Mode Switch */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex p-1 rounded-2xl bg-dark-bg/55 border border-[var(--color-border-primary)] gap-1">
              {(['expense', 'income', 'loss'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  disabled={batchSubmitting}
                  onClick={() => handleBatchModeChange(m)}
                  className={`fin-btn-motion px-3.5 py-1.5 rounded-xl text-[12.5px] font-bold cursor-pointer transition-colors ${
                    batchMode === m
                      ? 'bg-gold-500 text-dark-bg'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  {FIN_GROUP_LABELS_BN[m]}
                </button>
              ))}
            </div>
            <div className="text-[13px] font-mono font-bold tabular-nums text-[var(--color-text-primary)]">
              মোট: {fmt(batchTotal)} ({formatCountDisplay(batchRows.length, settings.numberFormat)}টি সারি)
            </div>
          </div>

          {batchError && (
            <div className="p-2.5 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[12px] font-semibold text-[var(--color-danger-text)] flex items-center gap-2">
              <AlertCircle size={14} className="shrink-0" />
              <span>{batchError}</span>
            </div>
          )}

          {batchStep === 'form' ? (
            <form onSubmit={handleBatchProceedToPreview} className="space-y-3">
              <div className="space-y-2.5">
                {batchRows.map((row, idx) => (
                  <div
                    key={row.uid}
                    className="rounded-2xl border border-[var(--color-border-primary)] bg-dark-bg/55 p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between text-[11px] font-bold text-[var(--color-text-muted)]">
                      <span>সারি #{formatCountDisplay(idx + 1, settings.numberFormat)}</span>
                      {batchRows.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setBatchRows((prev) => prev.filter((item) => item.uid !== row.uid))
                          }
                          className="inline-flex items-center gap-1 text-[var(--color-danger-text)] hover:underline cursor-pointer"
                        >
                          <Trash2 size={11} />
                          <span>বাদ দিন</span>
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
                      <input
                        type="date"
                        value={row.date}
                        onChange={(e) => updateBatchRow(row.uid, { date: e.target.value })}
                        className="rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2 py-1.5 text-xs font-mono text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                      />
                      <input
                        type="text"
                        value={row.title}
                        onChange={(e) => updateBatchRow(row.uid, { title: e.target.value })}
                        placeholder="শিরোনাম / বিবরণ *"
                        className="lg:col-span-2 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2 py-1.5 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
                      />
                      <NumberInput
                        value={row.amount}
                        onChange={(val) => updateBatchRow(row.uid, { amount: val })}
                        format={settings.numberFormat}
                        min={0}
                        ariaLabel={`Row ${idx + 1} amount`}
                      />
                      <select
                        value={row.categoryName}
                        onChange={(e) => {
                          const cat = batchModalCategories.find((c) => c.name === e.target.value);
                          updateBatchRow(row.uid, {
                            categoryName: e.target.value,
                            coaCode: cat?.coaCode || getDefaultCoaForCategoryGroup(batchMode),
                          });
                        }}
                        className="rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2 py-1.5 text-xs text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                      >
                        {batchModalCategories.map((c) => (
                          <option key={c.id} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <select
                        value={row.accountId}
                        onChange={(e) => updateBatchRow(row.uid, { accountId: e.target.value })}
                        className="rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2 py-1.5 text-xs text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                      >
                        {activeAccounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name} ({fmt(acc.currentBalance)}){acc.currentBalance < 0 ? ' [ঋণাত্মক]' : ''}
                          </option>
                        ))}
                        {batchMode === 'loss' && (
                          <option value={NON_CASH_LOSS_ACCOUNT_ID}>
                            নন-ক্যাশ সম্পদ (স্টক / সরঞ্জাম)
                          </option>
                        )}
                      </select>
                      <input
                        type="text"
                        value={row.note}
                        onChange={(e) => updateBatchRow(row.uid, { note: e.target.value })}
                        placeholder="ঐচ্ছিক নোট"
                        className="rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2 py-1.5 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
                      />
                    </div>
                  </div>
                ))}
              </div>

              {batchAccountPreview.some((p) => p.isOverdraft) && (
                <div className="p-2.5 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] space-y-2 text-xs">
                  <div className="font-bold text-[var(--color-danger-text)]">
                    ওভারড্রাফ্ট সতর্কতা: এক বা একাধিক অ্যাকাউন্ট ঋণাত্মক হবে।
                  </div>
                  <label className="inline-flex items-center gap-2 font-semibold text-[var(--color-danger-text)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={batchAllowOverdraft}
                      onChange={(e) => setBatchAllowOverdraft(e.target.checked)}
                      className="rounded border-[var(--color-danger-border)] accent-rose-500"
                    />
                    <span>Super Admin ওভারড্রাফ্ট ওভাররাইড</span>
                  </label>
                  {batchAllowOverdraft && (
                    <input
                      type="text"
                      value={batchOverdraftReason}
                      onChange={(e) => setBatchOverdraftReason(e.target.value)}
                      placeholder="কারণ লিখুন (বাধ্যতামূলক)..."
                      className="w-full rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
                    />
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--color-border-subtle)]">
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={batchRows.length >= 25}
                  onClick={() => setBatchRows((prev) => [...prev, createBlankBatchRow(batchMode)])}
                  leftIcon={<Plus size={12} />}
                >
                  সারি যোগ করুন
                </Button>
                <div className="flex items-center gap-2">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setBatchOpen(false)}>
                    বাতিল
                  </Button>
                  <Button type="submit" variant="primary" size="sm">
                    যাচাই করুন
                  </Button>
                </div>
              </div>
            </form>
          ) : (
            <div className="space-y-3">
              {batchDuplicateWarnings.length > 0 && (
                <div className="p-2.5 rounded-xl bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] text-xs text-[var(--color-warning-text)] space-y-1">
                  {batchDuplicateWarnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-1.5">
                      <AlertTriangle size={13} className="shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="rounded-2xl border border-[var(--color-border-primary)] bg-dark-bg/55 p-3.5 space-y-2 text-xs">
                <div className="font-bold text-[var(--color-text-primary)]">
                  অ্যাকাউন্টে প্রভাব ({batchRows.length}টি {FIN_GROUP_LABELS_BN[batchMode]} · {fmt(batchTotal)})
                </div>
                {batchAccountPreview.length === 0 ? (
                  <div className="text-[11px] text-[var(--color-text-muted)]">
                    শুধুমাত্র নন-ক্যাশ লস সমন্বয় (কোনো ব্যাংক বা ওয়ালেট ব্যালেন্স পরিবর্তন হবে না)।
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {batchAccountPreview.map((p) => (
                      <div
                        key={p.accId}
                        className="flex items-center justify-between bg-dark-elevated/85 rounded-xl px-3 py-2 border border-[var(--color-border-subtle)]"
                      >
                        <span className="font-semibold text-[var(--color-text-secondary)]">
                          {p.name}
                        </span>
                        <span className="font-mono font-bold tabular-nums text-[var(--color-text-primary)]">
                          {fmt(p.before)} → {fmt(p.after)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 pt-3 border-t border-[var(--color-border-subtle)]">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={batchSubmitting}
                  onClick={() => setBatchStep('form')}
                >
                  ফিরে যান
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  isLoading={batchSubmitting}
                  onClick={() => void handleConfirmBatchSave()}
                >
                  সব সারি সংরক্ষণ করুন
                </Button>
              </div>
            </div>
          )}
        </div>
      </FinResponsiveSheet>

      {/* ==========================================
          MANAGE CATEGORIES SLIDE-OVER / BOTTOM SHEET
         ========================================== */}
      <FinResponsiveSheet
        isOpen={catModalOpen}
        onClose={() => !catSaving && setCatModalOpen(false)}
        disableClose={catSaving}
        title="ক্যাটাগরি পরিচালনা"
        subtitle="নতুন ক্যাটাগরি যোগ, নাম পরিবর্তন বা নিষ্ক্রিয় করুন।"
        size="md"
      >
        <div className="space-y-3.5">
          <div className="grid grid-cols-3 gap-1 p-1 rounded-2xl bg-dark-bg/55 border border-[var(--color-border-primary)]">
            {(['expense', 'income', 'loss'] as const).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => {
                  setCatTab(g);
                  setEditingCat(null);
                  setCatError(null);
                }}
                className={`fin-btn-motion py-2 rounded-xl text-[12.5px] font-bold cursor-pointer transition-colors ${
                  catTab === g
                    ? 'bg-gold-500 text-dark-bg'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                {FIN_GROUP_LABELS_BN[g]}
              </button>
            ))}
          </div>

          {catError && (
            <div className="p-2.5 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-xs font-semibold text-[var(--color-danger-text)]">
              {catError}
            </div>
          )}

          <form onSubmit={handleAddCategory} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              placeholder={`নতুন ${FIN_GROUP_LABELS_BN[catTab]} ক্যাটাগরি...`}
              className="flex-1 min-w-[160px] rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
            />
            <input
              type="text"
              value={newCatCoa}
              onChange={(e) => setNewCatCoa(e.target.value)}
              title={`ডিফল্ট হিসাব কোড: ${getDefaultCoaForCategoryGroup(catTab)}`}
              placeholder="কোড (ঐচ্ছিক)"
              className="w-24 rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-2 text-[12px] font-mono text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
            />
            <Button type="submit" variant="primary" size="sm" isLoading={catSaving} leftIcon={<Plus size={13} />}>
              যোগ
            </Button>
          </form>

          <div className="divide-y divide-[var(--color-border-subtle)] border border-[var(--color-border-primary)] rounded-2xl overflow-hidden bg-dark-bg/45">
            {manageCategoriesList.map((cat) => {
              const isEditing = editingCat?.id === cat.id;
              return (
                <div
                  key={cat.id}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs bg-dark-elevated/60"
                >
                  {isEditing ? (
                    <div className="flex-1 flex items-center gap-1.5">
                      <input
                        type="text"
                        value={editingCatName}
                        onChange={(e) => setEditingCatName(e.target.value)}
                        className="flex-1 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                      />
                      <Button
                        variant="primary"
                        size="xs"
                        disabled={catSaving}
                        onClick={() => void handleRenameCategory(cat)}
                      >
                        সংরক্ষণ
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => setEditingCat(null)}
                      >
                        বাতিল
                      </Button>
                    </div>
                  ) : (
                    <>
                      <span
                        title={`COA ${cat.coaCode}`}
                        className={`font-semibold text-[13px] truncate ${
                          cat.active ? 'text-[var(--color-text-primary)]' : 'text-[var(--color-text-muted)] line-through opacity-60'
                        }`}
                      >
                        {cat.name}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={catSaving}
                          onClick={() => {
                            setEditingCat(cat);
                            setEditingCatName(cat.name);
                          }}
                          leftIcon={<Pencil size={11} />}
                        >
                          রিনেম
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={catSaving}
                          onClick={() => void handleToggleCategoryActive(cat)}
                        >
                          {cat.active ? 'নিষ্ক্রিয়' : 'সক্রিয়'}
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </FinResponsiveSheet>

      {/* Receipt Preview Modal */}
      <FinReceiptModal entry={receiptTarget} onClose={() => setReceiptTarget(null)} />

      {/* Reverse Entry Modal */}
      <Modal
        isOpen={Boolean(reverseTarget)}
        onClose={() => !reversing && setReverseTarget(null)}
        title="লেনদেন রিভার্স করুন"
        subtitle="লেডজার এন্ট্রি মুছে ফেলা হয় না। বিপরীত এন্ট্রি দিয়ে ব্যালেন্স সমন্বয় করা হয়।"
        size="sm"
      >
        <form onSubmit={handleConfirmReverse} className="space-y-3">
          {reverseError && (
            <div className="p-2.5 rounded-lg bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[12px] font-medium text-[var(--color-danger-text)]">
              {reverseError}
            </div>
          )}
          {reverseTarget && (
            <div className="p-3 rounded-xl bg-dark-bg/55 border border-[var(--color-border-primary)] space-y-1 text-[13px]">
              <div className="font-semibold text-[var(--color-text-primary)]">
                {reverseTarget.description}
              </div>
              <div className="text-[12px] text-[var(--color-text-muted)] font-mono tabular-nums">
                {formatFinDateLabel(reverseTarget.date, settings.numberFormat)} ·{' '}
                {fmt(reverseTarget.amount || reverseTarget.totalDebit)}
              </div>
            </div>
          )}
          <div>
            <label className="block text-[12px] font-medium text-[var(--color-text-secondary)] mb-1">
              রিভার্সের কারণ *
            </label>
            <textarea
              required
              rows={3}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="কেন রিভার্স করছেন তা সংক্ষেপে লিখুন..."
              className="w-full rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-2 text-[13px] text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
            />
          </div>
          {reversePredictedNegativeAccounts.length > 0 && (
            <div className="p-2.5 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] space-y-2 text-[12px]">
              <div className="font-semibold text-[var(--color-danger-text)]">
                সতর্কতা:{' '}
                {reversePredictedNegativeAccounts
                  .map((a) => `${a.name} (${fmt(a.after)})`)
                  .join(', ')}
              </div>
              <label className="inline-flex items-center gap-2 font-medium text-[var(--color-danger-text)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={reverseAllowOverdraft}
                  onChange={(e) => setReverseAllowOverdraft(e.target.checked)}
                  className="rounded border-[var(--color-danger-border)] accent-rose-500"
                />
                <span>Super Admin ওভারড্রাফ্ট ওভাররাইড</span>
              </label>
              {reverseAllowOverdraft && (
                <input
                  type="text"
                  value={reverseOverdraftReason}
                  onChange={(e) => setReverseOverdraftReason(e.target.value)}
                  placeholder="কারণ লিখুন (বাধ্যতামূলক)..."
                  className="w-full rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-[12px] text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
                />
              )}
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-[var(--color-border-subtle)]">
            <Button type="button" variant="ghost" size="sm" onClick={() => setReverseTarget(null)}>
              বাতিল
            </Button>
            <Button
              type="submit"
              variant="danger"
              size="sm"
              isLoading={reversing}
              leftIcon={<RotateCcw size={13} />}
            >
              রিভার্স নিশ্চিত করুন
            </Button>
          </div>
        </form>
      </Modal>
    </FinanceShell>
  );
};

export default FinanceIncomeExpenseView;
