import React, { useState, useEffect, useMemo } from 'react';
import {
  Plus,
  Trash2,
  TrendingDown,
  Search,
  CheckCircle2,
  AlertTriangle,
  X,
  Table2,
  Eye,
  Calendar,
} from 'lucide-react';
import type { QueryDocumentSnapshot, DocumentData } from 'firebase/firestore';
import {
  UserProfile,
  Expense,
  ExpenseCategory,
  ExpensePaymentMethod,
  SubBrand,
  CompanySettings,
} from '../../types';
import {
  getExpenses,
  getExpensesPage,
  getExpensesSummaryAggregate,
  addExpense,
  addExpensesBatch,
  deleteExpense,
} from '../../firebase/db';
import { getDhakaIsoDate } from '../../utils/dhakaDate';
import { useVirtualRows } from '../../hooks/useVirtualRows';
import { AccountingBrandSelect } from './AccountingBrandSelect';
import { SubBrandBadge } from '../PreOrders/PreOrderStatusBadge';
import {
  classifyAccountingBrand,
  getAccountingDefaultBrand,
  UNASSIGNED_LEGACY_TAG,
} from '../../utils/brandAccounting';
import {
  PARENT_COMPANY_NAME,
  SHARED_ACCOUNTING_TAG,
  getSellingSubBrands,
} from '../../utils/subBrands';

interface ExpensesTabProps {
  user: UserProfile;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
  globalBrandFilter?: string;
}

interface BatchExpenseRow {
  rowKey: string;
  date: string;
  title: string;
  amount: string;
  category: ExpenseCategory;
  subBrand: string;
  paymentMethod: ExpensePaymentMethod;
  note: string;
}

const EXPENSE_CATEGORY_OPTIONS: Array<{ value: ExpenseCategory; label: string }> = [
  { value: 'Warehouse/Rent', label: 'Warehouse / Office Rent' },
  { value: 'Staff Salary', label: 'Staff Salary' },
  { value: 'Packaging', label: 'Packaging (Poly / Box / Tape)' },
  { value: 'Office Supplies', label: 'Office Supplies (Paper / Mat / Stationery)' },
  { value: 'Facebook/Instagram Ads', label: 'Facebook / Instagram Ads (Boosting)' },
  { value: 'Marketing/Design', label: 'Marketing / Design' },
  { value: 'Courier/Delivery Expense', label: 'Courier / Delivery / Road Bill' },
  { value: 'Supplier Delivery/Transport', label: 'Supplier Delivery / Transport' },
  { value: 'Software/Subscription', label: 'Software / Subscription / RedotPay' },
  { value: 'Electricity', label: 'Electricity Bill' },
  { value: 'Internet', label: 'Internet Bill' },
  { value: 'Mobile/Phone Bill', label: 'Mobile / Phone Bill' },
  { value: 'Equipment/Repair', label: 'Equipment / Repair' },
  { value: 'Bank/MFS Charge', label: 'Bank / MFS Charge' },
  { value: 'Other Expense', label: 'Other Expense' },
];

const PAYMENT_METHOD_OPTIONS: ExpensePaymentMethod[] = [
  'Cash',
  'bKash',
  'Nagad',
  'Rocket',
  'Bank',
  'Upay',
  'Other',
];

function createRequestedExpensePrefillRows(defaultBrand: string): BatchExpenseRow[] {
  const targetBrand = defaultBrand || SHARED_ACCOUNTING_TAG;
  const presets: Array<{
    title: string;
    amount: string;
    category: ExpenseCategory;
    paymentMethod: ExpensePaymentMethod;
    note: string;
  }> = [
    {
      title: 'RedotPay',
      amount: '1581',
      category: 'Software/Subscription',
      paymentMethod: 'Bank',
      note: 'RedotPay operating charge (draft preset — confirm date)',
    },
    {
      title: 'Road bill',
      amount: '1585',
      category: 'Courier/Delivery Expense',
      paymentMethod: 'Cash',
      note: 'Road transport / delivery bill (draft preset — confirm date)',
    },
    {
      title: 'Poly',
      amount: '1000',
      category: 'Packaging',
      paymentMethod: 'Cash',
      note: 'Packaging poly bags (draft preset — confirm date)',
    },
    {
      title: 'Mat',
      amount: '500',
      category: 'Office Supplies',
      paymentMethod: 'Cash',
      note: 'Office / workspace mat (draft preset — confirm date)',
    },
    {
      title: 'A4 paper',
      amount: '400',
      category: 'Office Supplies',
      paymentMethod: 'Cash',
      note: 'A4 printing paper (draft preset — confirm date)',
    },
    {
      title: 'FB boost',
      amount: '390',
      category: 'Facebook/Instagram Ads',
      paymentMethod: 'Bank',
      note: 'Facebook ad boost (draft preset — confirm date)',
    },
    {
      title: 'Box (watch box)',
      amount: '360',
      category: 'Packaging',
      paymentMethod: 'Cash',
      note: 'Watch packaging boxes (draft preset — confirm date)',
    },
  ];
  return presets.map((p, idx) => ({
    rowKey: `preset-exp-${idx}-${Date.now()}`,
    date: '',
    title: p.title,
    amount: p.amount,
    category: p.category,
    subBrand: targetBrand,
    paymentMethod: p.paymentMethod,
    note: p.note,
  }));
}

function makeEmptyBatchRow(defaultBrand: string, seedDate = ''): BatchExpenseRow {
  return {
    rowKey: `row-exp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    date: seedDate,
    title: '',
    amount: '',
    category: 'Other Expense',
    subBrand: defaultBrand || SHARED_ACCOUNTING_TAG,
    paymentMethod: 'Cash',
    note: '',
  };
}

export const ExpensesTab: React.FC<ExpensesTabProps> = ({
  user,
  subBrands,
  companySettings,
  globalBrandFilter,
}) => {
  const defaultBrand = useMemo(
    () => getAccountingDefaultBrand(globalBrandFilter, subBrands, companySettings),
    [globalBrandFilter, subBrands, companySettings]
  );
  const sellingBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: true, companySettings }),
    [subBrands, companySettings]
  );

  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [allExistingExpenses, setAllExistingExpenses] = useState<Expense[]>([]);
  const [lastExpenseDoc, setLastExpenseDoc] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [hasMoreExpenses, setHasMoreExpenses] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [summaryStats, setSummaryStats] = useState<{ totalCount: number; totalAmount: number }>({
    totalCount: 0,
    totalAmount: 0,
  });
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [brandFilter, setBrandFilter] = useState<string>('ALL');

  // Entry mode: closed | single | multi
  const [entryMode, setEntryMode] = useState<'closed' | 'single' | 'multi'>('closed');

  // Single entry state
  const [category, setCategory] = useState<ExpenseCategory>('Warehouse/Rent');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(() => getDhakaIsoDate());
  const [paymentMethod, setPaymentMethod] = useState<ExpensePaymentMethod>('Cash');
  const [subBrand, setSubBrand] = useState<string>(defaultBrand);
  const [supplierName, setSupplierName] = useState('');
  const [notes, setNotes] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Batch ("Add Multiple") draft state — UI ONLY until user explicitly previews & confirms save
  const [batchRows, setBatchRows] = useState<BatchExpenseRow[]>(() =>
    createRequestedExpensePrefillRows(defaultBrand)
  );
  const [bulkApplyDate, setBulkApplyDate] = useState<string>(() => getDhakaIsoDate());
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [isSavingBatch, setIsSavingBatch] = useState(false);

  useEffect(() => {
    setSubBrand(defaultBrand);
    if (globalBrandFilter && globalBrandFilter !== 'ALL' && globalBrandFilter !== 'LEGACY_SAT') {
      setBrandFilter(globalBrandFilter);
    } else if (globalBrandFilter === 'LEGACY_SAT') {
      setBrandFilter(UNASSIGNED_LEGACY_TAG);
    } else {
      setBrandFilter('ALL');
    }
  }, [defaultBrand, globalBrandFilter]);

  const loadExpenses = async () => {
    const [pageRes, aggRes] = await Promise.all([
      getExpensesPage({
        pageSize: 100,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
      }).catch(() => ({ items: [] as Expense[], lastDoc: null, hasMore: false })),
      getExpensesSummaryAggregate(startDate || undefined, endDate || undefined).catch(() => ({
        totalCount: 0,
        totalAmount: 0,
      })),
    ]);
    setExpenses(pageRes.items || []);
    setLastExpenseDoc(pageRes.lastDoc);
    setHasMoreExpenses(pageRes.hasMore);
    setSummaryStats(aggRes);
  };

  useEffect(() => {
    loadExpenses();
  }, [startDate, endDate]);

  // Fetch full expense index when opening Add Multiple so duplicate check covers all pages
  useEffect(() => {
    if (entryMode === 'multi') {
      getExpenses()
        .then((all) => setAllExistingExpenses(all || []))
        .catch(() => setAllExistingExpenses(expenses));
    }
  }, [entryMode]);

  const handleLoadMore = async () => {
    if (!lastExpenseDoc || loadingMore) return;
    setLoadingMore(true);
    try {
      const pageRes = await getExpensesPage({
        pageSize: 100,
        cursor: lastExpenseDoc,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
      });
      setExpenses((prev) => [...prev, ...(pageRes.items || [])]);
      setLastExpenseDoc(pageRes.lastDoc);
      setHasMoreExpenses(pageRes.hasMore);
    } catch (err) {
      console.error('ExpensesTab loadMore failed:', err);
    } finally {
      setLoadingMore(false);
    }
  };

  const totalExpense =
    summaryStats.totalCount > 0 || hasMoreExpenses
      ? summaryStats.totalAmount
      : (expenses || []).reduce((s, e) => s + (Number(e?.amount) || 0), 0);

  const filtered = (expenses || []).filter((e) => {
    if (brandFilter !== 'ALL') {
      const cls = classifyAccountingBrand(e?.subBrand, subBrands, companySettings);
      if (cls !== brandFilter) return false;
    }
    if (!searchTerm) return true;
    const q = searchTerm.toLowerCase();
    return (
      (e?.category || '').toLowerCase().includes(q) ||
      (e?.notes || '').toLowerCase().includes(q) ||
      (e?.supplierName || '').toLowerCase().includes(q) ||
      (e?.subBrand || '').toLowerCase().includes(q)
    );
  });

  const filteredTotalAmount = filtered.reduce((s, e) => s + (Number(e?.amount) || 0), 0);

  const vExpenses = useVirtualRows({
    itemCount: filtered.length,
    rowHeight: 46,
    overscan: 8,
    threshold: 80,
  });
  const visibleExpenses = vExpenses.isVirtualized
    ? filtered.slice(vExpenses.startIndex, vExpenses.endIndex)
    : filtered;

  // Duplicate detection helper: compares (normalized title, rounded amount, date)
  const existingDuplicateSet = useMemo(() => {
    const keys = new Set<string>();
    const sourceList = allExistingExpenses.length > 0 ? allExistingExpenses : expenses;
    for (const e of sourceList) {
      if (!e) continue;
      const amt = Math.round((Number(e.amount) || 0) * 100) / 100;
      const d = (e.date || '').trim();
      if (!d || amt <= 0) continue;
      const t1 = (e.supplierName || '').trim().toLowerCase();
      const t2 = (e.notes || '').trim().toLowerCase();
      if (t1) keys.add(`${t1}::${amt}::${d}`);
      if (t2) keys.add(`${t2}::${amt}::${d}`);
    }
    return keys;
  }, [allExistingExpenses, expenses]);

  const batchAnalysis = useMemo(() => {
    const seenInBatch = new Map<string, number>();
    let total = 0;
    let validCount = 0;
    let missingDateCount = 0;
    let duplicateCount = 0;

    const rowsMeta = batchRows.map((row) => {
      const amt = parseFloat(row.amount);
      const validAmt = Number.isFinite(amt) && amt > 0 ? Math.round(amt * 100) / 100 : 0;
      if (validAmt > 0) total += validAmt;
      const titleNorm = row.title.trim().toLowerCase();
      const dateStr = row.date.trim();
      const isDateMissing = !/^\d{4}-\d{2}-\d{2}$/.test(dateStr);
      if (isDateMissing) missingDateCount += 1;
      if (titleNorm && validAmt > 0 && !isDateMissing) validCount += 1;

      const dupKey = titleNorm && validAmt > 0 && !isDateMissing ? `${titleNorm}::${validAmt}::${dateStr}` : '';
      const existsInLedger = dupKey ? existingDuplicateSet.has(dupKey) : false;
      let duplicateInBatch = false;
      if (dupKey) {
        const count = (seenInBatch.get(dupKey) || 0) + 1;
        seenInBatch.set(dupKey, count);
        if (count > 1) duplicateInBatch = true;
      }
      const isDuplicate = existsInLedger || duplicateInBatch;
      if (isDuplicate) duplicateCount += 1;

      return {
        rowKey: row.rowKey,
        validAmt,
        isDateMissing,
        existsInLedger,
        duplicateInBatch,
        isDuplicate,
      };
    });

    return {
      rowsMeta,
      runningTotal: Math.round(total * 100) / 100,
      validCount,
      missingDateCount,
      duplicateCount,
    };
  }, [batchRows, existingDuplicateSet]);

  const updateBatchRow = (rowKey: string, patch: Partial<BatchExpenseRow>) => {
    setBatchRows((prev) => prev.map((r) => (r.rowKey === rowKey ? { ...r, ...patch } : r)));
  };

  const removeBatchRow = (rowKey: string) => {
    setBatchRows((prev) => (prev.length <= 1 ? prev : prev.filter((r) => r.rowKey !== rowKey)));
  };

  const handleApplyDateToAll = () => {
    if (!bulkApplyDate) return;
    setBatchRows((prev) => prev.map((r) => ({ ...r, date: bulkApplyDate })));
  };

  const handleOpenPreview = () => {
    if (batchRows.length === 0) {
      setNotification({ type: 'error', message: 'Add at least one expense row first.' });
      return;
    }
    for (let i = 0; i < batchRows.length; i++) {
      const r = batchRows[i];
      const num = parseFloat(r.amount);
      if (!r.title.trim()) {
        setNotification({ type: 'error', message: `Row #${i + 1}: Title is required.` });
        return;
      }
      if (!Number.isFinite(num) || num <= 0) {
        setNotification({ type: 'error', message: `Row #${i + 1} (${r.title}): Amount must be > 0.` });
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date.trim())) {
        setNotification({
          type: 'error',
          message: `Row #${i + 1} (${r.title}): Please confirm/select a date (or use "Apply Date to All").`,
        });
        return;
      }
      if (!r.subBrand.trim()) {
        setNotification({ type: 'error', message: `Row #${i + 1} (${r.title}): Please select a brand.` });
        return;
      }
    }
    setNotification(null);
    setShowPreviewModal(true);
  };

  const handleConfirmBatchSave = async () => {
    setIsSavingBatch(true);
    try {
      const payload: Array<Omit<Expense, 'id'>> = batchRows.map((r) => ({
        category: r.category,
        amount: Math.round(parseFloat(r.amount) * 100) / 100,
        date: r.date.trim(),
        paymentMethod: r.paymentMethod,
        subBrand: r.subBrand.trim(),
        subBrandId: r.subBrand.trim(),
        supplierName: r.title.trim(),
        notes: r.note.trim(),
        createdBy: user?.name || 'Admin',
        createdAt: Date.now(),
      }));

      const res = await addExpensesBatch(payload, user);
      setShowPreviewModal(false);
      setEntryMode('closed');
      setBatchRows([makeEmptyBatchRow(defaultBrand, bulkApplyDate)]);
      setNotification({
        type: 'success',
        message: `Saved ${res.count} expenses (Total: ৳${res.totalAmount.toLocaleString()}) with 1 audit log entry.`,
      });
      setTimeout(() => setNotification(null), 5000);
      await loadExpenses();
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: 'Batch save failed: ' + (err?.message || 'Error'),
      });
    } finally {
      setIsSavingBatch(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = parseFloat(amount);
    if (isNaN(num) || num <= 0) {
      setNotification({ type: 'error', message: 'সঠিক খরচের পরিমাণ দিন' });
      return;
    }
    if (!subBrand || !subBrand.trim()) {
      setNotification({ type: 'error', message: 'ব্র্যান্ড বা Shared (all brands) নির্বাচন করুন' });
      return;
    }

    setIsSubmitting(true);
    try {
      await addExpense({
        category,
        amount: num,
        date,
        paymentMethod,
        subBrand: subBrand.trim(),
        subBrandId: subBrand.trim(),
        supplierName: supplierName.trim(),
        notes: notes.trim(),
        createdBy: user?.name || 'Admin',
        createdAt: Date.now(),
      });
      setAmount('');
      setSupplierName('');
      setNotes('');
      setSubBrand(defaultBrand);
      setEntryMode('closed');
      setNotification({ type: 'success', message: 'খরচের হিসাব সফলভাবে সংরক্ষিত হয়েছে।' });
      setTimeout(() => setNotification(null), 4000);
      await loadExpenses();
    } catch (err: any) {
      setNotification({ type: 'error', message: 'খরচ সংরক্ষণ ব্যর্থ: ' + (err?.message || 'Error') });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTargetId) return;
    try {
      await deleteExpense(deleteTargetId);
      setDeleteTargetId(null);
      setNotification({ type: 'success', message: 'খরচের রেকর্ড মুছে ফেলা হয়েছে।' });
      setTimeout(() => setNotification(null), 4000);
      await loadExpenses();
    } catch (err: any) {
      setNotification({ type: 'error', message: 'মুছে ফেলা যায়নি: ' + (err?.message || 'Error') });
    }
  };

  return (
    <div className="space-y-5">
      {/* Toast Notification */}
      {notification && (
        <div
          className={`p-4 rounded-xl flex items-center justify-between gap-3 text-sm font-semibold transition-all ${
            notification.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
              : 'bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
          }`}
        >
          <div className="flex items-center gap-2">
            {notification.type === 'success' ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}
            <span>{notification.message}</span>
          </div>
          <button
            onClick={() => setNotification(null)}
            className="p-1 hover:bg-black/5 dark:hover:bg-white/5 rounded cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTargetId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 max-w-sm w-full shadow-2xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
              <Trash2 size={24} />
            </div>
            <div className="text-center space-y-1">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">খরচের রেকর্ড মুছবেন?</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">এই রেকর্ডটি স্থায়ীভাবে মুছে ফেলা হবে।</p>
            </div>
            <div className="flex gap-2 pt-2">
              <button
                onClick={() => setDeleteTargetId(null)}
                className="flex-1 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                onClick={handleConfirmDelete}
                className="flex-1 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition cursor-pointer shadow-xs"
              >
                মুছে ফেলুন
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch Preview Before Save Modal */}
      {showPreviewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-3xl w-full p-5 sm:p-6 shadow-2xl space-y-4 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Eye size={16} className="text-emerald-600" />
                  Preview Before Saving ({batchRows.length} Expenses)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  All {batchRows.length} rows will be committed together with <strong>1 audit log entry</strong>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowPreviewModal(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {batchAnalysis.duplicateCount > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                <span>
                  <strong>Duplicate Warning:</strong> {batchAnalysis.duplicateCount} row(s) match an existing expense or another row with the same <strong>title + amount + date</strong>. Verify before confirming.
                </span>
              </div>
            )}

            <div className="overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-xl flex-1">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-700 sticky top-0">
                  <tr>
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Title</th>
                    <th className="px-3 py-2">Category</th>
                    <th className="px-3 py-2">Brand</th>
                    <th className="px-3 py-2">Method</th>
                    <th className="px-3 py-2 text-right">Amount (৳)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {batchRows.map((r, i) => {
                    const meta = batchAnalysis.rowsMeta[i];
                    return (
                      <tr
                        key={r.rowKey}
                        className={meta?.isDuplicate ? 'bg-amber-50/70 dark:bg-amber-950/20' : ''}
                      >
                        <td className="px-3 py-2 font-mono text-slate-500">{i + 1}</td>
                        <td className="px-3 py-2 font-mono text-slate-800 dark:text-slate-200">{r.date}</td>
                        <td className="px-3 py-2 font-semibold text-slate-900 dark:text-white">
                          {r.title}
                          {meta?.isDuplicate && (
                            <span className="ml-1.5 text-[10px] font-bold text-amber-700 dark:text-amber-400">
                              (Duplicate!)
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{r.category}</td>
                        <td className="px-3 py-2">
                          <SubBrandBadge subBrand={r.subBrand} subBrands={subBrands} />
                        </td>
                        <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{r.paymentMethod}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                          ৳{(parseFloat(r.amount) || 0).toLocaleString()}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div className="text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                Batch Total: <span className="font-mono text-emerald-600 dark:text-emerald-400">৳{batchAnalysis.runningTotal.toLocaleString()}</span>
                <span className="text-xs font-normal text-slate-500 ml-2">({batchRows.length} rows · 1 audit entry)</span>
              </div>
              <div className="flex gap-2 justify-end">
                <button
                  type="button"
                  onClick={() => setShowPreviewModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Back to Edit
                </button>
                <button
                  type="button"
                  disabled={isSavingBatch}
                  onClick={handleConfirmBatchSave}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50 shadow-xs"
                >
                  {isSavingBatch ? 'Saving Batch...' : `Confirm & Save ${batchRows.length} Expenses`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Slim Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <TrendingDown size={18} className="text-emerald-600" />
            দৈনন্দিন পরিচালন খরচ লেজার (Operational Expenses)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            দোকান/অফিস ভাড়া, স্টাফ বেতন, ইউটিলিটি বিল, মার্কেটিং ও কুরিয়ার খরচ
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setEntryMode(entryMode === 'single' ? 'closed' : 'single')}
            className={`px-3.5 py-2 font-bold text-xs rounded-xl transition cursor-pointer flex items-center gap-1.5 shadow-2xs ${
              entryMode === 'single'
                ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                : 'bg-emerald-600 hover:bg-emerald-700 text-white'
            }`}
          >
            <Plus size={14} /> Single Entry
          </button>
          <button
            type="button"
            onClick={() => setEntryMode(entryMode === 'multi' ? 'closed' : 'multi')}
            className={`px-3.5 py-2 font-bold text-xs rounded-xl transition cursor-pointer flex items-center gap-1.5 border ${
              entryMode === 'multi'
                ? 'bg-amber-500 text-slate-950 border-amber-500'
                : 'bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-700'
            }`}
          >
            <Table2 size={14} /> Add Multiple
          </button>
        </div>
      </div>

      {/* Summary Card, Date Filter & Search */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200/80 dark:border-emerald-900/60 p-4 rounded-xl">
        <div>
          <div className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">
            {brandFilter === 'ALL'
              ? 'মোট পরিচালন খরচ (Total Expense)'
              : `ফিল্টারকৃত খরচ (${brandFilter === UNASSIGNED_LEGACY_TAG ? 'Unassigned' : brandFilter})`}
            {brandFilter === 'ALL' && summaryStats.totalCount > 0
              ? ` • ${summaryStats.totalCount} টি রেকর্ড`
              : ` • ${filtered.length} টি`}
          </div>
          <div className="text-2xl font-black font-mono text-emerald-700 dark:text-emerald-400 mt-0.5 tabular-nums">
            ৳{(brandFilter === 'ALL' ? totalExpense : filteredTotalAmount).toLocaleString()}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto justify-end">
          <select
            value={brandFilter}
            onChange={(e) => setBrandFilter(e.target.value)}
            className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
          >
            <option value="ALL">All Brands</option>
            {sellingBrands.map((sb) => (
              <option key={sb.shortCode} value={sb.shortCode}>
                {sb.name} ({sb.shortCode})
              </option>
            ))}
            <option value={SHARED_ACCOUNTING_TAG}>Shared (All Brands)</option>
            <option value={UNASSIGNED_LEGACY_TAG}>Unassigned (Legacy)</option>
          </select>
          <div className="flex items-center gap-1.5">
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              title="শুরুর তারিখ"
              className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <span className="text-xs text-slate-400">–</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              title="শেষ তারিখ"
              className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            {(startDate || endDate) && (
              <button
                type="button"
                onClick={() => {
                  setStartDate('');
                  setEndDate('');
                }}
                className="px-2 py-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>
          <div className="relative w-full sm:w-56">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="খরচ বা ক্যাটাগরি খুঁজুন..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
        </div>
      </div>

      {/* Add Multiple (Batch Grid Mode) */}
      {entryMode === 'multi' && (
        <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 p-4 sm:p-5 rounded-2xl space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Table2 size={16} className="text-amber-600" />
                Add Multiple Expenses (Draft Grid — Nothing Saved Until You Confirm)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Confirm dates &amp; categories below, check running total and duplicate warnings, then preview &amp; save (1 audit entry for the whole batch).
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1">
                <Calendar size={13} className="text-slate-400" />
                <input
                  type="date"
                  value={bulkApplyDate}
                  onChange={(e) => setBulkApplyDate(e.target.value)}
                  className="text-xs bg-transparent text-slate-800 dark:text-slate-200 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleApplyDateToAll}
                  className="px-2 py-0.5 rounded-lg bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 text-[11px] font-bold cursor-pointer"
                >
                  Apply Date to All
                </button>
              </div>

              <button
                type="button"
                onClick={() => setBatchRows(createRequestedExpensePrefillRows(defaultBrand))}
                className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Reset to 7 Operating Rows (৳5,816)
              </button>
            </div>
          </div>

          {batchAnalysis.duplicateCount > 0 && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
              <AlertTriangle size={15} className="shrink-0" />
              <span>
                <strong>Duplicate Warning:</strong> {batchAnalysis.duplicateCount} row(s) share the same{' '}
                <strong>Title + Amount + Date</strong> with an existing expense or another row in this table.
              </span>
            </div>
          )}

          <div className="overflow-x-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
            <table className="w-full text-left text-xs min-w-[920px]">
              <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-700">
                <tr>
                  <th className="px-2.5 py-2.5 w-8">#</th>
                  <th className="px-2.5 py-2.5 w-36">Date *</th>
                  <th className="px-2.5 py-2.5 min-w-[150px]">Title *</th>
                  <th className="px-2.5 py-2.5 w-28 text-right">Amount (৳) *</th>
                  <th className="px-2.5 py-2.5 min-w-[165px]">Category</th>
                  <th className="px-2.5 py-2.5 min-w-[150px]">Brand</th>
                  <th className="px-2.5 py-2.5 w-28">Method</th>
                  <th className="px-2.5 py-2.5 min-w-[160px]">Note</th>
                  <th className="px-2 py-2.5 w-10 text-center">Del</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {batchRows.map((row, idx) => {
                  const meta = batchAnalysis.rowsMeta[idx];
                  return (
                    <tr
                      key={row.rowKey}
                      className={meta?.isDuplicate ? 'bg-amber-50/70 dark:bg-amber-950/20' : ''}
                    >
                      <td className="px-2.5 py-2 font-mono text-slate-500">{idx + 1}</td>
                      <td className="px-2 py-2">
                        <input
                          type="date"
                          value={row.date}
                          onChange={(e) => updateBatchRow(row.rowKey, { date: e.target.value })}
                          className={`w-full px-2 py-1.5 rounded-lg border text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-white ${
                            meta?.isDateMissing
                              ? 'border-amber-400 dark:border-amber-600'
                              : 'border-slate-200 dark:border-slate-700'
                          }`}
                        />
                      </td>
                      <td className="px-2 py-2">
                        <input
                          type="text"
                          placeholder="Expense title..."
                          value={row.title}
                          onChange={(e) => updateBatchRow(row.rowKey, { title: e.target.value })}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold text-slate-900 dark:text-white"
                        />
                        {meta?.isDuplicate && (
                          <span className="block text-[10px] font-bold text-amber-700 dark:text-amber-400 mt-0.5">
                            {meta.existsInLedger ? 'Matches existing expense' : 'Duplicate row in batch'}
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2">
                        <input
                          type="number"
                          step="any"
                          placeholder="0"
                          value={row.amount}
                          onChange={(e) => updateBatchRow(row.rowKey, { amount: e.target.value })}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono font-bold text-right text-slate-900 dark:text-white tabular-nums"
                        />
                      </td>
                      <td className="px-2 py-2">
                        <select
                          value={row.category}
                          onChange={(e) =>
                            updateBatchRow(row.rowKey, { category: e.target.value as ExpenseCategory })
                          }
                          className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-200"
                        >
                          {EXPENSE_CATEGORY_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-2">
                        <select
                          value={row.subBrand}
                          onChange={(e) => updateBatchRow(row.rowKey, { subBrand: e.target.value })}
                          className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-200"
                        >
                          <option value={SHARED_ACCOUNTING_TAG}>
                            Shared ({PARENT_COMPANY_NAME})
                          </option>
                          {sellingBrands.map((sb) => (
                            <option key={sb.shortCode} value={sb.shortCode}>
                              {sb.name} ({sb.shortCode})
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-2">
                        <select
                          value={row.paymentMethod}
                          onChange={(e) =>
                            updateBatchRow(row.rowKey, {
                              paymentMethod: e.target.value as ExpensePaymentMethod,
                            })
                          }
                          className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-200"
                        >
                          {PAYMENT_METHOD_OPTIONS.map((pm) => (
                            <option key={pm} value={pm}>
                              {pm}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-2">
                        <input
                          type="text"
                          placeholder="Optional note..."
                          value={row.note}
                          onChange={(e) => updateBatchRow(row.rowKey, { note: e.target.value })}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-700 dark:text-slate-300"
                        />
                      </td>
                      <td className="px-2 py-2 text-center">
                        <button
                          type="button"
                          onClick={() => removeBatchRow(row.rowKey)}
                          disabled={batchRows.length <= 1}
                          className="p-1 text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                          title="Remove row"
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() =>
                  setBatchRows((prev) => [
                    ...prev,
                    makeEmptyBatchRow(defaultBrand, prev[prev.length - 1]?.date || ''),
                  ])
                }
                className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-bold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer flex items-center gap-1.5"
              >
                <Plus size={14} /> Add Row
              </button>
              <div className="text-xs font-bold text-slate-700 dark:text-slate-200 tabular-nums">
                Running Total:{' '}
                <span className="text-base font-black font-mono text-emerald-600 dark:text-emerald-400">
                  ৳{batchAnalysis.runningTotal.toLocaleString()}
                </span>{' '}
                <span className="text-slate-500 font-normal">({batchRows.length} rows)</span>
              </div>
            </div>

            <div className="flex items-center gap-2 justify-end">
              <button
                type="button"
                onClick={() => setEntryMode('closed')}
                className="px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700 rounded-xl cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleOpenPreview}
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs transition cursor-pointer flex items-center gap-1.5"
              >
                <Eye size={14} />
                Preview &amp; Save Batch
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Single Add Form */}
      {entryMode === 'single' && (
        <form
          onSubmit={handleSubmit}
          className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 p-5 rounded-2xl space-y-4 shadow-2xs"
        >
          <div className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">
            নতুন খরচ এন্ট্রি ফরম (Single Expense)
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                খরচের ক্যাটাগরি *
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as ExpenseCategory)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                {EXPENSE_CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                টাকার পরিমাণ (৳) *
              </label>
              <input
                type="number"
                step="any"
                required
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                খরচের তারিখ *
              </label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                পেমেন্ট মাধ্যম
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as ExpensePaymentMethod)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                {PAYMENT_METHOD_OPTIONS.map((pm) => (
                  <option key={pm} value={pm}>
                    {pm}
                  </option>
                ))}
              </select>
            </div>

            <AccountingBrandSelect
              value={subBrand}
              onChange={setSubBrand}
              subBrands={subBrands}
              companySettings={companySettings}
            />

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                প্রাপক / ব্যক্তি / ভেন্ডর (Title)
              </label>
              <input
                type="text"
                placeholder="যেমন: RedotPay, Road bill, Poly..."
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-3">
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                নোট / বিবরণ
              </label>
              <input
                type="text"
                placeholder="খরচের অতিরিক্ত বিবরণ..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setEntryMode('closed')}
              className="px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700 rounded-xl cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs transition cursor-pointer"
            >
              {isSubmitting ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      )}

      {/* Ledger Table */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-2xs">
        {!filtered || filtered.length === 0 ? (
          <div className="text-center py-12 text-xs text-slate-400 dark:text-slate-500 bg-slate-50/50 dark:bg-slate-900/40">
            কোনো খরচের রেকর্ড পাওয়া যায়নি (০ টি এন্ট্রি)
          </div>
        ) : (
          <>
            <div
              ref={vExpenses.containerRef}
              onScroll={vExpenses.onScroll}
              className={`overflow-x-auto ${vExpenses.isVirtualized ? 'max-h-[600px] overflow-y-auto' : ''}`}
            >
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 uppercase font-bold border-b border-slate-200 dark:border-slate-700 sticky top-0 z-10">
                  <tr>
                    <th className="px-4 py-3">তারিখ</th>
                    <th className="px-4 py-3">ক্যাটাগরি</th>
                    <th className="px-4 py-3">ব্র্যান্ড</th>
                    <th className="px-4 py-3">পেমেন্ট মাধ্যম</th>
                    <th className="px-4 py-3 text-right">টাকার পরিমাণ (৳)</th>
                    <th className="px-4 py-3">শিরোনাম / ভেন্ডর</th>
                    <th className="px-4 py-3">নোট</th>
                    <th className="px-4 py-3 text-center">অ্যাকশন</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                  {vExpenses.isVirtualized && vExpenses.topSpacerPx > 0 && (
                    <tr>
                      <td colSpan={8} style={{ height: `${vExpenses.topSpacerPx}px`, padding: 0, border: 0 }} />
                    </tr>
                  )}
                  {visibleExpenses.map((e) => (
                    <tr key={e?.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition">
                      <td className="px-4 py-3 font-medium text-slate-700 dark:text-slate-300">{e?.date || '-'}</td>
                      <td className="px-4 py-3">
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200/60 dark:border-emerald-800/60">
                          {e?.category || 'Expense'}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <SubBrandBadge subBrand={e?.subBrand} subBrands={subBrands} />
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-400 font-medium">
                        {e?.paymentMethod || 'Cash'}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                        ৳{(Number(e?.amount) || 0).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-slate-800 dark:text-slate-200 font-semibold">
                        {e?.supplierName || '-'}
                      </td>
                      <td className="px-4 py-3 text-slate-500 dark:text-slate-400">{e?.notes || '-'}</td>
                      <td className="px-4 py-3 text-center">
                        <button
                          onClick={() => setDeleteTargetId(e?.id)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg transition cursor-pointer"
                          title="মুছে ফেলুন"
                        >
                          <Trash2 size={15} />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {vExpenses.isVirtualized && vExpenses.bottomSpacerPx > 0 && (
                    <tr>
                      <td colSpan={8} style={{ height: `${vExpenses.bottomSpacerPx}px`, padding: 0, border: 0 }} />
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-slate-50 dark:bg-slate-800/60 border-t border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300">
              <span>
                লোড করা হয়েছে {expenses.length}
                {summaryStats.totalCount > 0 ? ` / মোট ${summaryStats.totalCount}` : ''} টি রেকর্ড
              </span>
              {hasMoreExpenses && (
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={handleLoadMore}
                  className="px-3 py-1 rounded-lg bg-slate-900 dark:bg-slate-800 text-amber-400 font-bold cursor-pointer disabled:opacity-50"
                >
                  {loadingMore ? 'লোড হচ্ছে...' : 'আরও পুরনো খরচ (+100)'}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
