import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DocumentSnapshot } from 'firebase/firestore';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FileImage,
  Layers,
  Loader2,
  Pencil,
  Plus,
  ReceiptText,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  Trash2,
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
import { Badge, Button, Card, EmptyState, Modal, useToast } from '../../design-system';
import { FinanceHeaderBar, FinanceTabId } from './FinanceHeaderBar';
import { FinReceiptModal } from './FinReceiptModal';
import { FinSummaryStrip } from './FinSummaryStrip';
import { NumberInput } from './NumberInput';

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

  // Single Transaction Modal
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

  // Background receipt upload inside Single Add Modal
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState<string | null>(null);
  const [receiptFileName, setReceiptFileName] = useState<string>('');
  const [receiptUploadState, setReceiptUploadState] = useState<'idle' | 'uploading' | 'ready' | 'error'>('idle');
  const [receiptUploadPct, setReceiptUploadPct] = useState(0);
  const [receiptResult, setReceiptResult] = useState<string | null>(null);
  const receiptPromiseRef = useRef<Promise<string> | null>(null);
  const receiptAbortRef = useRef<AbortController | null>(null);

  // Batch ("Add Multiple") Modal
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchStep, setBatchStep] = useState<'form' | 'preview'>('form');
  const [batchMode, setBatchMode] = useState<FinCategoryGroup>('expense');
  const [batchRows, setBatchRows] = useState<BatchRowDraft[]>([]);
  const [batchAllowOverdraft, setBatchAllowOverdraft] = useState(false);
  const [batchOverdraftReason, setBatchOverdraftReason] = useState('');
  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);

  // Manage Categories Modal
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
        let msg = err?.message || 'Failed to load Income & Expense data.';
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

  // Cleanup any preview objectURL on unmount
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
      const r = getDhakaWeekRange(new Date(), 6); // Sat..Fri business week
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

  // ==========================================
  // SINGLE ENTRY MODAL + BACKGROUND RECEIPT UPLOAD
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
          `Receipt background upload failed (${uploadErr?.message || 'network'}). You can still save the transaction.`,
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
      setSingleError('Enter an amount greater than zero.');
      return;
    }
    if (!singleDate) {
      setSingleError('Select a transaction date.');
      return;
    }

    if (singleMode === 'transfer') {
      if (!singleAccountId || !singleToAccountId) {
        setSingleError('Select both source and destination accounts.');
        return;
      }
      if (singleAccountId === singleToAccountId) {
        setSingleError('Source and destination accounts must be different.');
        return;
      }
      const fromAcc = accountMap.get(singleAccountId);
      if (fromAcc && roundMoney2(fromAcc.currentBalance) < amt) {
        if (!singleAllowOverdraft) {
          setSingleError(
            `Insufficient balance in ${fromAcc.name} (available ${fmt(fromAcc.currentBalance)}). Enable Super Admin Overdraft Override with a reason if intentional.`
          );
          return;
        }
        if (!singleOverdraftReason.trim()) {
          setSingleError('Please enter a mandatory Super Admin overdraft override reason.');
          return;
        }
      }
      setAddStep('preview');
      return;
    }

    if (!singleDesc.trim()) {
      setSingleError('Please enter a short description.');
      return;
    }
    if (!singleSelectedCategory) {
      setSingleError('Select a category.');
      return;
    }
    if (singleAccountId !== NON_CASH_LOSS_ACCOUNT_ID) {
      const acc = accountMap.get(singleAccountId);
      if (!acc) {
        setSingleError('Select a valid Bank / MFS account.');
        return;
      }
      if ((singleMode === 'expense' || singleMode === 'loss') && roundMoney2(acc.currentBalance) < amt) {
        if (!singleAllowOverdraft) {
          setSingleError(
            `Insufficient balance in ${acc.name} (available ${fmt(acc.currentBalance)}). Enable Super Admin Overdraft Override with a reason if intentional.`
          );
          return;
        }
        if (!singleOverdraftReason.trim()) {
          setSingleError('Please enter a mandatory Super Admin overdraft override reason.');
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
        showToast(`Transfer of ${fmt(amt)} posted to ledger.`, 'success');
        setAddOpen(false);
        resetReceiptState();
        setCursorStack([null]);
        await loadPageAndSummary(0, null, true);
        return;
      }

      const readyUrl = receiptResult || undefined;
      const pendingUpload = receiptPromiseRef.current;
      const capturedFileName = receiptFileName;

      // Save ledger entry immediately WITHOUT waiting on receipt upload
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

      // Attach receipt in background if upload is still running or already completed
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
            showToast('Receipt photo attached in background.', 'success');
          })
          .catch(() => {
            // already warned user softly
          });
      }

      showToast(
        `${singleMode.charAt(0).toUpperCase() + singleMode.slice(1)} of ${fmt(amt)} saved to ledger.`,
        'success'
      );
      setAddOpen(false);
      // Clear preview URL state without aborting in-flight background upload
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
      let msg = err?.message || 'Failed to save transaction.';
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
  // BATCH ENTRY ("ADD MULTIPLE") MODAL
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
        warnings.push(`Row #${idx + 1} (${row.title || row.categoryName}) matches an existing entry (${fmt(amt)} on ${row.date}).`);
      }
    });
    return warnings;
  }, [batchMode, batchRows, entries, fmt, reversedIds]);

  const handleBatchProceedToPreview = (e: React.FormEvent) => {
    e.preventDefault();
    setBatchError(null);
    if (batchRows.length === 0) {
      setBatchError('Add at least one row.');
      return;
    }
    for (let i = 0; i < batchRows.length; i += 1) {
      const r = batchRows[i];
      if (!r.title.trim()) {
        setBatchError(`Row #${i + 1}: Title / description is required.`);
        return;
      }
      if (!(roundMoney2(r.amount ?? 0) > 0)) {
        setBatchError(`Row #${i + 1}: Amount must be greater than zero.`);
        return;
      }
      if (!r.date) {
        setBatchError(`Row #${i + 1}: Date is required.`);
        return;
      }
      if (!r.accountId) {
        setBatchError(`Row #${i + 1}: Select an account.`);
        return;
      }
    }
    const overdraft = batchAccountPreview.find((p) => p.isOverdraft);
    if (overdraft) {
      if (!batchAllowOverdraft) {
        setBatchError(
          `Insufficient combined balance in ${overdraft.name} (available ${fmt(overdraft.before)}, needed ${fmt(Math.abs(overdraft.delta))}). Enable Super Admin Overdraft Override below if intentional.`
        );
        return;
      }
      if (!batchOverdraftReason.trim()) {
        setBatchError('Please provide a mandatory Super Admin overdraft override reason.');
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
        `Posted ${res.entries.length} ${batchMode} entries totaling ${fmt(res.totalAmount)} in one atomic batch.`,
        'success'
      );
      setBatchOpen(false);
      setCursorStack([null]);
      await loadPageAndSummary(0, null, true);
    } catch (err: any) {
      const msg = err?.message || 'Batch submission failed.';
      setBatchError(msg);
      showToast(msg, 'error');
    } finally {
      setBatchSubmitting(false);
    }
  };

  // ==========================================
  // MANAGE CATEGORIES MODAL
  // ==========================================

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setCatError(null);
    if (!newCatName.trim()) {
      setCatError('Category name is required.');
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
      showToast(`Category "${saved.name}" added.`, 'success');
      await loadMeta(true);
    } catch (err: any) {
      setCatError(err?.message || 'Failed to save category.');
    } finally {
      setCatSaving(false);
    }
  };

  const handleRenameCategory = async (cat: FinCategory) => {
    if (!editingCatName.trim()) {
      setCatError('Category name cannot be empty.');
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
      showToast(`Renamed category to "${editingCatName.trim()}".`, 'success');
      await loadMeta(true);
    } catch (err: any) {
      setCatError(err?.message || 'Failed to rename category.');
    } finally {
      setCatSaving(false);
    }
  };

  const handleToggleCategoryActive = async (cat: FinCategory) => {
    setCatSaving(true);
    setCatError(null);
    try {
      await toggleFinCategoryActive(cat, !cat.active, user);
      showToast(`${cat.name} ${cat.active ? 'deactivated' : 'activated'}.`, 'success');
      await loadMeta(true);
    } catch (err: any) {
      setCatError(err?.message || 'Could not update category status.');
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
      setReverseError('Please provide a clear reason (at least 3 characters).');
      return;
    }
    if (reversePredictedNegativeAccounts.length > 0 && !reverseAllowOverdraft) {
      setReverseError(
        `Reversing makes ${reversePredictedNegativeAccounts.map((a) => `${a.name} (${fmt(a.after)})`).join(', ')} negative. Enable Super Admin override below with a reason if intentional.`
      );
      return;
    }
    if (reverseAllowOverdraft && !reverseOverdraftReason.trim()) {
      setReverseError('Please provide a mandatory Super Admin override reason.');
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
      showToast('Reversal entry appended to ledger and balances restored.', 'success');
      setCursorStack([null]);
      await loadPageAndSummary(0, null, true);
    } catch (err: any) {
      setReverseError(err?.message || 'Could not reverse entry.');
    } finally {
      setReversing(false);
    }
  };

  const getTypeBadgeVariant = (type: FinLedgerEntryType) => {
    if (type === 'income') return 'success';
    if (type === 'loss' || type === 'reversal') return 'danger';
    if (type === 'expense') return 'warning';
    if (type === 'transfer') return 'info';
    return 'gold';
  };

  const singleModalCategories =
    singleMode === 'transfer' ? [] : getActiveCategoriesForGroup(singleMode);
  const batchModalCategories = getActiveCategoriesForGroup(batchMode);
  const manageCategoriesList = categories.filter((c) => c.group === catTab);

  return (
    <div className="space-y-4">
      <FinanceHeaderBar
        activeTab="fin_income_expense"
        onNavigate={onNavigate}
        settings={settings}
        loading={loading}
        onRefresh={handleRefresh}
        numberFormat={settings.numberFormat}
      />

      {errorMsg && (
        <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
          <AlertCircle size={14} className="shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">
            Income, Expenses &amp; Losses
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Post SAT operating expenses, non-sales income, losses, internal transfers, and receipts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setCatError(null);
              setEditingCat(null);
              setCatModalOpen(true);
            }}
            leftIcon={<Settings2 size={14} />}
          >
            Manage Categories
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={openBatchModal}
            leftIcon={<Layers size={14} />}
          >
            + Add Multiple
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => openSingleModal('expense')}
            leftIcon={<Plus size={14} />}
          >
            Add Transaction
          </Button>
        </div>
      </div>

      {/* Shared Summary Strip (Firestore getAggregateFromServer parity with Transactions tab) */}
      <FinSummaryStrip
        summary={summary}
        loading={summaryLoading}
        numberFormat={settings.numberFormat}
        activeCategoryFilter={categoryFilter}
        onCategoryClick={(cat) => setCategoryFilter(cat)}
      />

      {/* Filter Toolbar */}
      <Card padding="sm">
        <div className="space-y-2.5">
          {/* Date Presets */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex flex-wrap items-center gap-1 bg-slate-100 dark:bg-slate-950/80 p-1 rounded-xl border border-slate-200/80 dark:border-slate-800">
              {(
                [
                  { id: 'today', label: 'Today' },
                  { id: 'week', label: 'This Week (Sat)' },
                  { id: 'month', label: 'This Month' },
                  { id: 'all', label: 'All Time' },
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

            <Button variant="ghost" size="xs" onClick={clearFilters} leftIcon={<X size={12} />}>
              Reset Filters
            </Button>
          </div>

          {/* Field Filters */}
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
                Type
              </label>
              <select
                value={typeFilter}
                onChange={(e) =>
                  setTypeFilter(e.target.value as 'all' | 'expense' | 'income' | 'loss' | 'transfer')
                }
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              >
                <option value="all">All (Exp / Inc / Loss / Trf)</option>
                <option value="expense">Expense</option>
                <option value="income">Income</option>
                <option value="loss">Loss</option>
                <option value="transfer">Transfer</option>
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
                {allCategoryFilterOptions.map((cName) => (
                  <option key={cName} value={cName}>
                    {cName}
                  </option>
                ))}
              </select>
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
                      {acc.name}{acc.currentBalance < 0 ? ' (Negative)' : ''}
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
                  placeholder="Title, note, category..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-8 pr-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
                />
              </div>
            </div>
          </div>
        </div>
      </Card>

      {/* Ledger Entries List */}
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
              icon={<ReceiptText size={24} />}
              title="No Income or Expense Entries Found"
              description="Record an expense, non-sales income, loss, or bank transfer, or expand your date filter."
              action={
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => openSingleModal('expense')}
                  leftIcon={<Plus size={14} />}
                >
                  Add First Transaction
                </Button>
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
                    <th className="py-2.5 px-3">Type &amp; Category</th>
                    <th className="py-2.5 px-3">Description &amp; Note</th>
                    <th className="py-2.5 px-3">Account</th>
                    <th className="py-2.5 px-3 text-right">Amount</th>
                    <th className="py-2.5 px-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                  {visibleEntries.map((entry) => {
                    const isExpanded = expandedId === entry.id;
                    const isReversed = reversedIds.has(entry.id) || Boolean(entry.reversedByEntryId);
                    const isReversal = entry.type === 'reversal' || Boolean(entry.reversesEntryId);
                    const hasReceipt = Boolean(entry.receiptUrl || entry.receiptAttached);

                    return (
                      <React.Fragment key={entry.id}>
                        <tr
                          className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors ${
                            isReversed ? 'opacity-65' : ''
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
                              {entry.category && (
                                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                                  {entry.category}
                                </span>
                              )}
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
                                  Pre-Opening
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
                            {entry.note && (
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                {entry.note}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                            {entry.accountIds.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {entry.accountIds.map((id) => (
                                  <Badge key={id} variant="neutral" size="xs">
                                    {accountMap.get(id)?.name || id}
                                  </Badge>
                                ))}
                              </div>
                            ) : (
                              <span className="text-[11px] text-slate-400 italic">
                                Non-cash / Inventory
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums whitespace-nowrap text-slate-900 dark:text-white">
                            {fmt(entry.amount || entry.totalDebit)}
                          </td>
                          <td className="py-2.5 px-3.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              {hasReceipt && (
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
                                  onClick={() => {
                                    setReverseTarget(entry);
                                    setReverseReason('');
                                    setReverseError(null);
                                  }}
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
                                    Voucher <code className="font-mono">{entry.id}</code> · By{' '}
                                    <strong className="text-slate-700 dark:text-slate-200">
                                      {entry.createdByName}
                                    </strong>
                                  </span>
                                  <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                                    Dr {fmt(entry.totalDebit)} = Cr {fmt(entry.totalCredit)}
                                  </span>
                                </div>
                                <table className="w-full text-[11px] border-collapse">
                                  <thead>
                                    <tr className="border-b border-slate-100 dark:border-slate-800 text-slate-500">
                                      <th className="py-1 px-2">COA</th>
                                      <th className="py-1 px-2">Account</th>
                                      <th className="py-1 px-2">Category</th>
                                      <th className="py-1 px-2 text-right">Debit</th>
                                      <th className="py-1 px-2 text-right">Credit</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                                    {entry.lines.map((line, idx) => (
                                      <tr key={`${entry.id}_l_${idx}`}>
                                        <td className="py-1 px-2 font-mono text-slate-500">
                                          {line.coaCode}
                                        </td>
                                        <td className="py-1 px-2 font-semibold text-slate-800 dark:text-slate-200">
                                          {line.coaName}
                                        </td>
                                        <td className="py-1 px-2 uppercase text-[10px] text-slate-500">
                                          {line.category}
                                        </td>
                                        <td className="py-1 px-2 text-right font-mono tabular-nums">
                                          {line.debit > 0 ? fmt(line.debit) : '—'}
                                        </td>
                                        <td className="py-1 px-2 text-right font-mono tabular-nums">
                                          {line.credit > 0 ? fmt(line.credit) : '—'}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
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

            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
              {visibleEntries.map((entry) => {
                const isReversed = reversedIds.has(entry.id) || Boolean(entry.reversedByEntryId);
                const isReversal = entry.type === 'reversal' || Boolean(entry.reversesEntryId);
                const hasReceipt = Boolean(entry.receiptUrl || entry.receiptAttached);

                return (
                  <div key={entry.id} className="p-3.5 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-0.5 min-w-0">
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          {formatFinDateLabel(entry.date, settings.numberFormat)}
                        </div>
                        <div className="text-xs font-semibold text-slate-900 dark:text-white">
                          {entry.description}
                        </div>
                        {entry.note && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {entry.note}
                          </div>
                        )}
                      </div>
                      <div className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-white shrink-0">
                        {fmt(entry.amount || entry.totalDebit)}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                      <Badge variant={getTypeBadgeVariant(entry.type)} size="xs">
                        {entry.type}
                      </Badge>
                      {entry.category && (
                        <Badge variant="neutral" size="xs">
                          {entry.category}
                        </Badge>
                      )}
                      {entry.isHistorical && (
                        <Badge variant="info" size="xs">
                          Historical
                        </Badge>
                      )}
                      {entry.isPreOpening && !entry.isHistorical && (
                        <Badge variant="neutral" size="xs">
                          Pre-Opening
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

                    <div className="flex items-center justify-between pt-1">
                      <div className="flex items-center gap-1">
                        {hasReceipt && (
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
                          onClick={() => {
                            setReverseTarget(entry);
                            setReverseReason('');
                            setReverseError(null);
                          }}
                          leftIcon={<RotateCcw size={12} />}
                        >
                          Reverse
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* Cursor Pagination */}
        <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/60 dark:bg-slate-950/30 text-xs">
          <span className="text-slate-500 dark:text-slate-400">
            Page {pageIndex + 1} · {visibleEntries.length} shown (max {PAGE_SIZE}/page)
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

      <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 px-1">
        <ShieldCheck size={13} className="text-[#D4AF37] shrink-0" />
        <span>
          Server-side aggregations &amp; append-only double-entry ledger (zero listeners, zero auto-writes).
        </span>
      </div>

      {/* ==========================================
          SINGLE ADD TRANSACTION MODAL
         ========================================== */}
      <Modal
        isOpen={addOpen}
        onClose={() => {
          if (!singleSubmitting) {
            resetReceiptState();
            setAddOpen(false);
          }
        }}
        title={addStep === 'form' ? 'Add Income / Expense / Loss / Transfer' : 'Preview Before Saving'}
        subtitle={
          addStep === 'form'
            ? 'Double-entry voucher posts atomically and updates account balance.'
            : 'Verify accounts, double-entry lines, and before/after balances before posting.'
        }
        size="md"
      >
        <div className="space-y-3.5">
          {/* Segmented Switch */}
          <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            {(
              [
                { id: 'expense', label: 'Expense' },
                { id: 'income', label: 'Income' },
                { id: 'loss', label: 'Loss' },
                { id: 'transfer', label: 'Transfer' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                disabled={singleSubmitting}
                onClick={() => handleSingleModeChange(tab.id)}
                className={`py-1.5 px-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  singleMode === tab.id
                    ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {singleError && (
            <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300 flex items-center gap-2">
              <AlertCircle size={14} className="shrink-0" />
              <span>{singleError}</span>
            </div>
          )}

          {addStep === 'form' ? (
            <form onSubmit={handleSingleProceedToPreview} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                    Amount *
                  </label>
                  <NumberInput
                    value={singleAmount}
                    onChange={setSingleAmount}
                    format={settings.numberFormat}
                    min={0}
                    ariaLabel="Transaction amount"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                    Date (Asia/Dhaka) *
                  </label>
                  <input
                    type="date"
                    required
                    value={singleDate}
                    onChange={(e) => setSingleDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              {singleMode === 'transfer' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                      From Account *
                    </label>
                    <select
                      value={singleAccountId}
                      onChange={(e) => setSingleAccountId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100"
                    >
                      {activeAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name} ({fmt(acc.currentBalance)}){acc.currentBalance < 0 ? ' [NEGATIVE]' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                      To Account *
                    </label>
                    <select
                      value={singleToAccountId}
                      onChange={(e) => setSingleToAccountId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100"
                    >
                      {activeAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name} ({fmt(acc.currentBalance)}){acc.currentBalance < 0 ? ' [NEGATIVE]' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                      {singleMode === 'income' ? 'Deposit To Account *' : 'Paid From Account *'}
                    </label>
                    <select
                      value={singleAccountId}
                      onChange={(e) => setSingleAccountId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100"
                    >
                      {activeAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name} ({fmt(acc.currentBalance)}){acc.currentBalance < 0 ? ' [NEGATIVE]' : ''}
                        </option>
                      ))}
                      {singleMode === 'loss' && (
                        <option value={NON_CASH_LOSS_ACCOUNT_ID}>
                          Non-cash Asset (Inventory / Equipment)
                        </option>
                      )}
                    </select>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Category *
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setCatTab(singleMode);
                          setCatError(null);
                          setCatModalOpen(true);
                        }}
                        className="text-[11px] font-semibold text-amber-700 dark:text-[#E2C255] hover:underline cursor-pointer"
                      >
                        Manage
                      </button>
                    </div>
                    <select
                      value={singleCategoryId}
                      onChange={(e) => setSingleCategoryId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100"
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
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                  {singleMode === 'transfer' ? 'Reference / Note' : 'Description *'}
                </label>
                <input
                  type="text"
                  required={singleMode !== 'transfer'}
                  value={singleDesc}
                  onChange={(e) => setSingleDesc(e.target.value)}
                  placeholder={
                    singleMode === 'expense'
                      ? 'e.g. Facebook Ads boost or Delivery rider fuel'
                      : singleMode === 'income'
                      ? 'e.g. Courier claim refund'
                      : singleMode === 'loss'
                      ? 'e.g. Thermal printer head damaged'
                      : 'e.g. bKash sweep to City Bank'
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                />
              </div>

              {singleMode !== 'transfer' && (
                <>
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                      Note (Optional)
                    </label>
                    <input
                      type="text"
                      value={singleNote}
                      onChange={(e) => setSingleNote(e.target.value)}
                      placeholder="Optional memo or invoice reference"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                    />
                  </div>

                  {/* Background Non-Blocking Receipt Upload */}
                  <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/60 p-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                        <Upload size={13} className="text-[#D4AF37]" />
                        <span>{receiptFileName ? 'Change Receipt Photo' : 'Attach Receipt Photo (Optional)'}</span>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleReceiptFileChange}
                          className="sr-only"
                        />
                      </label>

                      {receiptUploadState === 'uploading' && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                          <Loader2 size={12} className="animate-spin" />
                          <span>Uploading in background ({receiptUploadPct}%) — Save anytime</span>
                        </span>
                      )}
                      {receiptUploadState === 'ready' && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                          <CheckCircle2 size={12} />
                          <span>Receipt ready</span>
                        </span>
                      )}
                      {receiptUploadState === 'error' && (
                        <span className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                          Upload failed (you can still save)
                        </span>
                      )}
                    </div>

                    {receiptPreviewUrl && (
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <img
                            src={receiptPreviewUrl}
                            alt="Receipt preview"
                            className="w-10 h-10 rounded-lg object-cover border border-slate-200 dark:border-slate-800 shrink-0"
                          />
                          <span className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                            {receiptFileName}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={resetReceiptState}
                          className="text-[11px] font-semibold text-slate-500 hover:text-rose-600 cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Live Duplicate Warning */}
              {singleDuplicateMatches.length > 0 && (
                <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  <div>
                    <span className="font-bold">Possible duplicate detected:</span> An active{' '}
                    {singleMode} entry of {fmt(roundMoney2(singleAmount ?? 0))} on {singleDate}{' '}
                    already exists in loaded entries ({singleDuplicateMatches[0].description}).
                  </div>
                </div>
              )}

              {singleWillOverdraft && (
                <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800 space-y-2 text-xs">
                  <div className="font-bold text-rose-800 dark:text-rose-300">
                    Overdraft Alert: This posting makes {accountMap.get(singleAccountId)?.name || singleAccountId} negative.
                  </div>
                  <label className="inline-flex items-center gap-2 font-semibold text-rose-900 dark:text-rose-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={singleAllowOverdraft}
                      onChange={(e) => setSingleAllowOverdraft(e.target.checked)}
                      className="rounded border-rose-400"
                    />
                    <span>Super Admin Overdraft Override (logs audit entry)</span>
                  </label>
                  {singleAllowOverdraft && (
                    <input
                      type="text"
                      value={singleOverdraftReason}
                      onChange={(e) => setSingleOverdraftReason(e.target.value)}
                      placeholder="Mandatory reason for negative balance override..."
                      className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                    />
                  )}
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    resetReceiptState();
                    setAddOpen(false);
                  }}
                >
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm">
                  Preview Entry
                </Button>
              </div>
            </form>
          ) : (
            <div className="space-y-3">
              {singleDuplicateMatches.length > 0 && (
                <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  <span>
                    Duplicate check warning: similar entry already exists on {singleDate} for{' '}
                    {fmt(roundMoney2(singleAmount ?? 0))}. Confirm only if this is intentional.
                  </span>
                </div>
              )}

              {singlePreviewData?.isTransfer ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-2 text-xs">
                  <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <ArrowLeftRight size={14} className="text-[#D4AF37]" />
                    <span>
                      Transfer {fmt(roundMoney2(singleAmount ?? 0))} on {singleDate}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div className="rounded-lg bg-white dark:bg-slate-900 p-2 border border-slate-200 dark:border-slate-800">
                      <div className="text-[11px] text-slate-500">From: {singlePreviewData.fromAcc.name}</div>
                      <div className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                        {fmt(singlePreviewData.fromBefore)} → {fmt(singlePreviewData.fromAfter)}
                      </div>
                    </div>
                    <div className="rounded-lg bg-white dark:bg-slate-900 p-2 border border-slate-200 dark:border-slate-800">
                      <div className="text-[11px] text-slate-500">To: {singlePreviewData.toAcc.name}</div>
                      <div className="font-mono font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                        {fmt(singlePreviewData.toBefore)} → {fmt(singlePreviewData.toAfter)}
                      </div>
                    </div>
                  </div>
                </div>
              ) : singlePreviewData && !singlePreviewData.isTransfer ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="font-bold text-slate-900 dark:text-white">
                        {singleDesc.trim()}
                      </span>
                      <div className="text-[11px] text-slate-500">
                        {singleDate} · {singleMode.toUpperCase()} · {singleSelectedCategory?.name}
                      </div>
                    </div>
                    <span className="text-base font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                      {fmt(roundMoney2(singleAmount ?? 0))}
                    </span>
                  </div>

                  {singlePreviewData.acc ? (
                    <div className="rounded-lg bg-white dark:bg-slate-900 px-3 py-2 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-300 font-semibold">
                        {singlePreviewData.acc.name} Balance
                      </span>
                      <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                        {fmt(singlePreviewData.accBefore)} → {fmt(singlePreviewData.accAfter)}
                      </span>
                    </div>
                  ) : (
                    <div className="rounded-lg bg-white dark:bg-slate-900 px-3 py-2 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300">
                      Non-cash loss write-off (no cash or bank account balance changed).
                    </div>
                  )}

                  <div className="space-y-1 pt-1">
                    {singlePreviewData.lines.map((l, idx) => (
                      <div key={idx} className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
                        <span>
                          {l.coaCode} · {l.coaName}
                        </span>
                        <span className="font-mono tabular-nums font-semibold">
                          {l.debit > 0 ? `Dr ${fmt(l.debit)}` : `Cr ${fmt(l.credit)}`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="pt-2 flex items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={singleSubmitting}
                  onClick={() => setAddStep('form')}
                >
                  Back to Edit
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  isLoading={singleSubmitting}
                  onClick={() => void handleConfirmSingleSave()}
                >
                  Confirm &amp; Post
                </Button>
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* ==========================================
          ADD MULTIPLE (BATCH) MODAL
         ========================================== */}
      <Modal
        isOpen={batchOpen}
        onClose={() => !batchSubmitting && setBatchOpen(false)}
        title={batchStep === 'form' ? 'Add Multiple Entries (Atomic Batch)' : 'Preview Batch Posting'}
        subtitle="Posts all rows in a single atomic transaction with 1 audit entry."
        size="lg"
      >
        <div className="space-y-3">
          {/* Batch Mode Switch */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 gap-1">
              {(['expense', 'income', 'loss'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  disabled={batchSubmitting}
                  onClick={() => handleBatchModeChange(m)}
                  className={`px-3 py-1 rounded-lg text-xs font-bold capitalize cursor-pointer ${
                    batchMode === m
                      ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
            <div className="text-xs font-mono font-bold tabular-nums text-slate-900 dark:text-white">
              Running Total: {fmt(batchTotal)} ({batchRows.length} rows)
            </div>
          </div>

          {batchError && (
            <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300 flex items-center gap-2">
              <AlertCircle size={14} className="shrink-0" />
              <span>{batchError}</span>
            </div>
          )}

          {batchStep === 'form' ? (
            <form onSubmit={handleBatchProceedToPreview} className="space-y-3">
              <div className="space-y-2 max-h-[55vh] overflow-y-auto pr-1">
                {batchRows.map((row, idx) => (
                  <div
                    key={row.uid}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between text-[11px] font-bold text-slate-500">
                      <span>Row #{idx + 1}</span>
                      {batchRows.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setBatchRows((prev) => prev.filter((item) => item.uid !== row.uid))
                          }
                          className="inline-flex items-center gap-1 text-rose-600 hover:underline cursor-pointer"
                        >
                          <Trash2 size={11} />
                          <span>Remove</span>
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
                      <input
                        type="date"
                        value={row.date}
                        onChange={(e) => updateBatchRow(row.uid, { date: e.target.value })}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs font-mono"
                      />
                      <input
                        type="text"
                        value={row.title}
                        onChange={(e) => updateBatchRow(row.uid, { title: e.target.value })}
                        placeholder="Title / Description *"
                        className="lg:col-span-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs"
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
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs"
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
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs"
                      >
                        {activeAccounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name} ({fmt(acc.currentBalance)}){acc.currentBalance < 0 ? ' [NEGATIVE]' : ''}
                          </option>
                        ))}
                        {batchMode === 'loss' && (
                          <option value={NON_CASH_LOSS_ACCOUNT_ID}>
                            Non-cash Asset (Inventory / Equipment)
                          </option>
                        )}
                      </select>
                      <input
                        type="text"
                        value={row.note}
                        onChange={(e) => updateBatchRow(row.uid, { note: e.target.value })}
                        placeholder="Optional note"
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs"
                      />
                    </div>
                  </div>
                ))}
              </div>

              {batchAccountPreview.some((p) => p.isOverdraft) && (
                <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800 space-y-2 text-xs">
                  <div className="font-bold text-rose-800 dark:text-rose-300">
                    Overdraft Alert: One or more accounts will drop below ৳0.00.
                  </div>
                  <label className="inline-flex items-center gap-2 font-semibold text-rose-900 dark:text-rose-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={batchAllowOverdraft}
                      onChange={(e) => setBatchAllowOverdraft(e.target.checked)}
                      className="rounded border-rose-400"
                    />
                    <span>Super Admin Overdraft Override (logs audit entry)</span>
                  </label>
                  {batchAllowOverdraft && (
                    <input
                      type="text"
                      value={batchOverdraftReason}
                      onChange={(e) => setBatchOverdraftReason(e.target.value)}
                      placeholder="Mandatory reason for negative balance override..."
                      className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                    />
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={batchRows.length >= 25}
                  onClick={() => setBatchRows((prev) => [...prev, createBlankBatchRow(batchMode)])}
                  leftIcon={<Plus size={12} />}
                >
                  Add Row
                </Button>
                <div className="flex items-center gap-2">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setBatchOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary" size="sm">
                    Preview Batch
                  </Button>
                </div>
              </div>
            </form>
          ) : (
            <div className="space-y-3">
              {batchDuplicateWarnings.length > 0 && (
                <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                  {batchDuplicateWarnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-1.5">
                      <AlertTriangle size={13} className="shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-2 text-xs">
                <div className="font-bold text-slate-900 dark:text-white">
                  Account Balance Impact ({batchRows.length} {batchMode} rows · {fmt(batchTotal)})
                </div>
                {batchAccountPreview.length === 0 ? (
                  <div className="text-[11px] text-slate-500">
                    Non-cash asset write-offs only (no cash/bank account impact).
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {batchAccountPreview.map((p) => (
                      <div
                        key={p.accId}
                        className="flex items-center justify-between bg-white dark:bg-slate-900 rounded-lg px-2.5 py-1.5 border border-slate-200 dark:border-slate-800"
                      >
                        <span className="font-semibold text-slate-700 dark:text-slate-200">
                          {p.name}
                        </span>
                        <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                          {fmt(p.before)} → {fmt(p.after)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={batchSubmitting}
                  onClick={() => setBatchStep('form')}
                >
                  Back to Rows
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  isLoading={batchSubmitting}
                  onClick={() => void handleConfirmBatchSave()}
                >
                  Confirm &amp; Post Batch
                </Button>
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* ==========================================
          MANAGE CATEGORIES MODAL
         ========================================== */}
      <Modal
        isOpen={catModalOpen}
        onClose={() => !catSaving && setCatModalOpen(false)}
        title="Manage Income / Expense / Loss Categories"
        subtitle="Add custom categories, rename labels, or deactivate unused ones without deleting historical ledger entries."
        size="md"
      >
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            {(['expense', 'income', 'loss'] as const).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => {
                  setCatTab(g);
                  setEditingCat(null);
                  setCatError(null);
                }}
                className={`py-1.5 rounded-lg text-xs font-bold capitalize cursor-pointer ${
                  catTab === g
                    ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {g}
              </button>
            ))}
          </div>

          {catError && (
            <div className="p-2 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
              {catError}
            </div>
          )}

          <form onSubmit={handleAddCategory} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              placeholder={`New ${catTab} category name...`}
              className="flex-1 min-w-[160px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            />
            <input
              type="text"
              value={newCatCoa}
              onChange={(e) => setNewCatCoa(e.target.value)}
              placeholder={`COA (${getDefaultCoaForCategoryGroup(catTab)})`}
              className="w-24 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs font-mono"
            />
            <Button type="submit" variant="primary" size="xs" isLoading={catSaving} leftIcon={<Plus size={12} />}>
              Add
            </Button>
          </form>

          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
            {manageCategoriesList.map((cat) => {
              const isEditing = editingCat?.id === cat.id;
              return (
                <div
                  key={cat.id}
                  className="px-3 py-2 flex items-center justify-between gap-2 text-xs bg-white dark:bg-slate-900"
                >
                  {isEditing ? (
                    <div className="flex-1 flex items-center gap-1.5">
                      <input
                        type="text"
                        value={editingCatName}
                        onChange={(e) => setEditingCatName(e.target.value)}
                        className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs"
                      />
                      <Button
                        variant="primary"
                        size="xs"
                        disabled={catSaving}
                        onClick={() => void handleRenameCategory(cat)}
                      >
                        Save
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => setEditingCat(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`font-semibold truncate ${
                            cat.active ? 'text-slate-900 dark:text-white' : 'text-slate-400 line-through'
                          }`}
                        >
                          {cat.name}
                        </span>
                        <span className="text-[10px] font-mono text-slate-400">
                          COA {cat.coaCode}
                        </span>
                      </div>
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
                          Rename
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={catSaving}
                          onClick={() => void handleToggleCategoryActive(cat)}
                        >
                          {cat.active ? 'Deactivate' : 'Activate'}
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </Modal>

      {/* Receipt Preview Modal */}
      <FinReceiptModal entry={receiptTarget} onClose={() => setReceiptTarget(null)} />

      {/* Reverse Entry Modal */}
      <Modal
        isOpen={Boolean(reverseTarget)}
        onClose={() => !reversing && setReverseTarget(null)}
        title="Reverse Ledger Entry"
        subtitle="Ledger entries are append-only. Reversal restores affected cash/bank balances (including any paired sweep fee)."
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
              <div className="text-slate-500 font-mono">
                {reverseTarget.date} · {fmt(reverseTarget.amount || reverseTarget.totalDebit)}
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
                Overdraft Warning: Reversal makes{' '}
                {reversePredictedNegativeAccounts
                  .map((a) => `${a.name} (${fmt(a.after)})`)
                  .join(', ')}{' '}
                negative.
              </div>
              <label className="inline-flex items-center gap-2 font-semibold text-rose-900 dark:text-rose-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reverseAllowOverdraft}
                  onChange={(e) => setReverseAllowOverdraft(e.target.checked)}
                  className="rounded border-rose-400"
                />
                <span>Super Admin Overdraft Override (logs audit entry)</span>
              </label>
              {reverseAllowOverdraft && (
                <input
                  type="text"
                  value={reverseOverdraftReason}
                  onChange={(e) => setReverseOverdraftReason(e.target.value)}
                  placeholder="Mandatory reason for negative balance override..."
                  className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                />
              )}
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button type="button" variant="ghost" size="sm" onClick={() => setReverseTarget(null)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="danger"
              size="sm"
              isLoading={reversing}
              leftIcon={<RotateCcw size={13} />}
            >
              Append Reversal Entry
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};

export default FinanceIncomeExpenseView;
