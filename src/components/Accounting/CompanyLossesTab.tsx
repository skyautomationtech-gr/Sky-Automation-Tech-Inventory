import React, { useState, useEffect, useMemo } from 'react';
import {
  Plus,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  X,
  Table2,
  Eye,
  Calendar,
  Info,
} from 'lucide-react';
import {
  UserProfile,
  CompanyLoss,
  SubBrand,
  CompanySettings,
  Order,
  Product,
} from '../../types';
import {
  getCompanyLosses,
  addCompanyLoss,
  addCompanyLossesBatch,
  deleteCompanyLoss,
  getOrders,
  getProducts,
} from '../../firebase/db';
import {
  PARENT_COMPANY_NAME,
  SHARED_ACCOUNTING_TAG,
  getSellingSubBrands,
} from '../../utils/subBrands';
import { SubBrandBadge } from '../PreOrders/PreOrderStatusBadge';
import { getDhakaIsoDate } from '../../utils/dhakaDate';
import { AccountingBrandSelect } from './AccountingBrandSelect';
import {
  classifyAccountingBrand,
  getAccountingDefaultBrand,
  resolveOrderLineUnitCost,
  UNASSIGNED_LEGACY_TAG,
} from '../../utils/brandAccounting';

interface CompanyLossesTabProps {
  user: UserProfile;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
  globalBrandFilter?: string;
}

interface BatchLossRow {
  rowKey: string;
  date: string;
  title: string;
  amount: string;
  reason: string;
  subBrand: string;
  paymentMethod: string;
  note: string;
}

const DEFAULT_LOSS_ENTRY_DATE = '2026-12-04';

const LOSS_REASON_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'Equipment / Asset Loss', label: 'Manual company loss (Equipment / Printer)' },
  { value: 'Product Damage', label: 'Product Damage (পণ্য ড্যামেজ / নষ্ট)' },
  { value: 'Courier Return Loss', label: 'Courier Return / Transit Loss' },
  { value: 'Dead Stock Write-off', label: 'Dead Stock Write-off' },
  { value: 'Theft/Missing', label: 'Theft / Inventory Shortage' },
  { value: 'Bad Debt', label: 'Bad Debt (অনাদায়ী দেনা)' },
  { value: 'Depreciation', label: 'Depreciation' },
  { value: 'System Error', label: 'System / Billing Error' },
  { value: 'Other', label: 'Other Business Loss' },
];

const LOSS_PAYMENT_METHOD_OPTIONS = [
  'Cash',
  'Non-Cash Write-off',
  'bKash',
  'Nagad',
  'Bank',
  'Other',
];

function createRequestedLossPrefillRows(): BatchLossRow[] {
  return [
    {
      rowKey: `preset-loss-0-${Date.now()}`,
      date: DEFAULT_LOSS_ENTRY_DATE,
      title: 'Printer loss',
      amount: '2000',
      reason: 'Equipment / Asset Loss',
      subBrand: SHARED_ACCOUNTING_TAG,
      paymentMethod: 'Cash',
      note: 'Printer loss (manual company loss)',
    },
  ];
}

function createSalesLoss353DraftRow(): BatchLossRow {
  return {
    rowKey: 'optional-sales-loss-353',
    date: DEFAULT_LOSS_ENTRY_DATE,
    title: 'Sales loss 353',
    amount: '353',
    reason: 'Other',
    subBrand: SHARED_ACCOUNTING_TAG,
    paymentMethod: 'Cash',
    note: 'Sales loss 353 (optional — include only if not already in Loss Orders)',
  };
}

function makeEmptyLossBatchRow(defaultBrand: string, seedDate = DEFAULT_LOSS_ENTRY_DATE): BatchLossRow {
  return {
    rowKey: `row-loss-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    date: seedDate,
    title: '',
    amount: '',
    reason: 'Equipment / Asset Loss',
    subBrand: defaultBrand || SHARED_ACCOUNTING_TAG,
    paymentMethod: 'Cash',
    note: '',
  };
}

export const CompanyLossesTab: React.FC<CompanyLossesTabProps> = ({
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

  const [losses, setLosses] = useState<CompanyLoss[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [brandFilter, setBrandFilter] = useState<string>('ALL');

  const [entryMode, setEntryMode] = useState<'closed' | 'single' | 'multi'>('closed');

  // Single entry state
  const [title, setTitle] = useState('');
  const [reason, setReason] = useState('Equipment / Asset Loss');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(() => getDhakaIsoDate());
  const [subBrand, setSubBrand] = useState<string>(defaultBrand);
  const [paymentMethod, setPaymentMethod] = useState<string>('Cash');
  const [note, setNote] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Batch ("Add Multiple") draft state — UI ONLY until user explicitly confirms save
  const [batchRows, setBatchRows] = useState<BatchLossRow[]>(() => createRequestedLossPrefillRows());
  const [includeSalesLoss353, setIncludeSalesLoss353] = useState<boolean>(false);
  const [salesLoss353Row, setSalesLoss353Row] = useState<BatchLossRow>(() => createSalesLoss353DraftRow());
  const [bulkApplyDate, setBulkApplyDate] = useState<string>(DEFAULT_LOSS_ENTRY_DATE);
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

  const loadLosses = async () => {
    const list = await getCompanyLosses().catch(() => []);
    setLosses(list || []);
  };

  useEffect(() => {
    loadLosses();
    Promise.all([getOrders({ limitCount: 400 }), getProducts(true)])
      .then(([ordList, prodList]) => {
        setOrders(ordList || []);
        setProducts(prodList || []);
      })
      .catch(() => {});
  }, []);

  // Audit order-level losses already captured inside COGS (matches FinanceSummary / ReportsAnalytics)
  const autoOrderLossAudit = useMemo(() => {
    const productMap = new Map<string, Product>();
    (products || []).forEach((p) => {
      if (p?.id) productMap.set(p.id, p);
    });
    const matchedOrders: Array<{ id: string; customerName: string; loss: number; sale: number; cogs: number }> = [];
    for (const o of orders || []) {
      if (!o || o.status === 'Returned/Cancelled') continue;
      const saleAmt = Number(o.totalAmount) || 0;
      const items = Array.isArray(o.items) ? o.items : [];
      const cogsAmt = items.reduce(
        (sum, it) => sum + resolveOrderLineUnitCost(it, productMap) * (Number(it.qty) || 1),
        0
      );
      const loss = Math.round((cogsAmt - saleAmt) * 100) / 100;
      if (loss > 0.01) {
        matchedOrders.push({
          id: o.id,
          customerName: o.customerName || 'Customer',
          loss,
          sale: saleAmt,
          cogs: cogsAmt,
        });
      }
    }
    const totalAmount = matchedOrders.reduce((s, r) => s + r.loss, 0);
    const matches353 = matchedOrders.filter((r) => Math.abs(r.loss - 353) < 1);
    return {
      count: matchedOrders.length,
      totalAmount: Math.round(totalAmount * 100) / 100,
      matches353,
      totalExact353Match: Math.abs(totalAmount - 353) < 1,
    };
  }, [orders, products]);

  const filteredLosses = (losses || []).filter((l) => {
    if (brandFilter === 'ALL') return true;
    return classifyAccountingBrand(l?.subBrand, subBrands, companySettings) === brandFilter;
  });

  const totalLoss = filteredLosses.reduce((s, l) => s + (Number(l?.amount) || 0), 0);

  // Duplicate detection: (title + amount + date) against all existing companyLosses + intra-batch
  const existingDuplicateSet = useMemo(() => {
    const keys = new Set<string>();
    for (const l of losses || []) {
      if (!l) continue;
      const t = (l.title || '').trim().toLowerCase();
      const amt = Math.round((Number(l.amount) || 0) * 100) / 100;
      const d = (l.date || '').trim();
      if (t && amt > 0 && d) keys.add(`${t}::${amt}::${d}`);
    }
    return keys;
  }, [losses]);

  const salesLoss353InLossOrders =
    autoOrderLossAudit.matches353.length > 0 || autoOrderLossAudit.totalExact353Match;

  // If 353 already exists in Loss Orders, never allow manual duplicate inclusion
  useEffect(() => {
    if (salesLoss353InLossOrders && includeSalesLoss353) {
      setIncludeSalesLoss353(false);
    }
  }, [salesLoss353InLossOrders, includeSalesLoss353]);

  const effectiveBatchRows = useMemo(() => {
    if (!salesLoss353InLossOrders && includeSalesLoss353) {
      return [...batchRows, salesLoss353Row];
    }
    return batchRows;
  }, [batchRows, salesLoss353InLossOrders, includeSalesLoss353, salesLoss353Row]);

  const batchAnalysis = useMemo(() => {
    const seenInBatch = new Map<string, number>();
    let total = 0;
    let missingDateCount = 0;
    let duplicateCount = 0;

    const rowsMeta = effectiveBatchRows.map((row) => {
      const amt = parseFloat(row.amount);
      const validAmt = Number.isFinite(amt) && amt > 0 ? Math.round(amt * 100) / 100 : 0;
      if (validAmt > 0) total += validAmt;
      const titleNorm = row.title.trim().toLowerCase();
      const dateStr = row.date.trim();
      const isDateMissing = !/^\d{4}-\d{2}-\d{2}$/.test(dateStr);
      if (isDateMissing) missingDateCount += 1;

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
      missingDateCount,
      duplicateCount,
    };
  }, [effectiveBatchRows, existingDuplicateSet]);

  const updateBatchRow = (rowKey: string, patch: Partial<BatchLossRow>) => {
    setBatchRows((prev) => prev.map((r) => (r.rowKey === rowKey ? { ...r, ...patch } : r)));
  };

  const removeBatchRow = (rowKey: string) => {
    setBatchRows((prev) => (prev.length <= 1 ? prev : prev.filter((r) => r.rowKey !== rowKey)));
  };

  const handleApplyDateToAll = () => {
    if (!bulkApplyDate) return;
    setBatchRows((prev) => prev.map((r) => ({ ...r, date: bulkApplyDate })));
    setSalesLoss353Row((prev) => ({ ...prev, date: bulkApplyDate }));
  };

  const handleOpenPreview = () => {
    if (effectiveBatchRows.length === 0) {
      setNotification({ type: 'error', message: 'Add at least one loss row first.' });
      return;
    }
    for (let i = 0; i < effectiveBatchRows.length; i++) {
      const r = effectiveBatchRows[i];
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
          message: `Row #${i + 1} (${r.title}): Please confirm/select a date before saving.`,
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
      const payload: Array<Omit<CompanyLoss, 'id'>> = effectiveBatchRows.map((r) => ({
        title: r.title.trim(),
        reason: r.reason,
        amount: Math.round(parseFloat(r.amount) * 100) / 100,
        date: r.date.trim(),
        paymentMethod: r.paymentMethod,
        subBrand: r.subBrand.trim(),
        subBrandId: r.subBrand.trim(),
        note: r.note.trim(),
        recordedBy: user?.name || 'Admin',
        createdAt: Date.now(),
      }));

      const res = await addCompanyLossesBatch(payload, user);
      setShowPreviewModal(false);
      setEntryMode('closed');
      setIncludeSalesLoss353(false);
      setBatchRows([makeEmptyLossBatchRow(SHARED_ACCOUNTING_TAG, bulkApplyDate)]);
      setNotification({
        type: 'success',
        message: `Saved ${res.count} loss entries (Total: ৳${res.totalAmount.toLocaleString()}) with 1 audit log entry.`,
      });
      setTimeout(() => setNotification(null), 5000);
      await loadLosses();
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
      setNotification({ type: 'error', message: 'সঠিক টাকার পরিমাণ দিন' });
      return;
    }
    if (!title.trim()) {
      setNotification({ type: 'error', message: 'ক্ষতির বিবরণ বা আইটেমের নাম দিন' });
      return;
    }
    if (!subBrand || !subBrand.trim()) {
      setNotification({ type: 'error', message: 'ব্র্যান্ড বা Shared (all brands) নির্বাচন করুন' });
      return;
    }

    setIsSubmitting(true);
    try {
      await addCompanyLoss({
        title: title.trim(),
        reason,
        amount: num,
        date,
        paymentMethod,
        subBrand: subBrand.trim(),
        subBrandId: subBrand.trim(),
        note: note.trim(),
        recordedBy: user?.name || 'Admin',
        createdAt: Date.now(),
      });
      setTitle('');
      setAmount('');
      setNote('');
      setSubBrand(defaultBrand);
      setEntryMode('closed');
      setNotification({ type: 'success', message: 'ক্ষতি ও অপচয়ের রেকর্ড সফলভাবে সংরক্ষিত হয়েছে।' });
      setTimeout(() => setNotification(null), 4000);
      await loadLosses();
    } catch (err: any) {
      setNotification({ type: 'error', message: 'সংরক্ষণ ব্যর্থ: ' + (err?.message || 'Error') });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTargetId) return;
    try {
      await deleteCompanyLoss(deleteTargetId);
      setLosses((prev) => prev.filter((l) => l.id !== deleteTargetId));
      setDeleteTargetId(null);
      setNotification({ type: 'success', message: 'ক্ষতির রেকর্ড মুছে ফেলা হয়েছে।' });
      setTimeout(() => setNotification(null), 4000);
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
              <h3 className="text-base font-bold text-slate-900 dark:text-white">ক্ষতির রেকর্ড মুছে ফেলবেন?</h3>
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
                  <Eye size={16} className="text-rose-600" />
                  Preview Before Saving ({effectiveBatchRows.length} Loss Row{effectiveBatchRows.length === 1 ? '' : 's'})
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  All selected rows will be committed together with <strong>1 audit log entry</strong>.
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

            {salesLoss353InLossOrders ? (
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-300 flex items-start gap-2">
                <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
                <span>
                  <strong>Sales loss 353 NOT included:</strong> Already exists in <em>Loss Orders</em> (automatically deducted in COGS / Gross Profit) so it will not be double-counted.
                </span>
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-slate-800 dark:text-slate-200 flex items-start gap-2.5">
                <input
                  id="preview-sales-loss-353"
                  type="checkbox"
                  checked={includeSalesLoss353}
                  onChange={(e) => setIncludeSalesLoss353(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer"
                />
                <label htmlFor="preview-sales-loss-353" className="cursor-pointer space-y-0.5">
                  <div className="font-bold">
                    Include &ldquo;Sales loss 353&rdquo; (৳353)? <span className="text-[11px] font-normal text-slate-500">(Unchecked by default — 0 matching orders found in Loss Orders)</span>
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">
                    Leave unchecked to save only Printer loss (৳2,000). Check only if your ৳353 sales loss is not already recorded in Orders.
                  </div>
                </label>
              </div>
            )}

            {batchAnalysis.duplicateCount > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                <span>
                  <strong>Duplicate Warning:</strong> {batchAnalysis.duplicateCount} row(s) share the same{' '}
                  <strong>Title + Amount + Date</strong> with an existing record or another row.
                </span>
              </div>
            )}

            <div className="overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-xl flex-1">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-700">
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
                  {effectiveBatchRows.map((r, i) => {
                    const meta = batchAnalysis.rowsMeta[i];
                    return (
                      <tr
                        key={r.rowKey}
                        className={meta?.isDuplicate ? 'bg-amber-50/70 dark:bg-amber-950/20' : ''}
                      >
                        <td className="px-3 py-2 font-mono text-slate-500">{i + 1}</td>
                        <td className="px-3 py-2 font-mono text-slate-800 dark:text-slate-200">{r.date}</td>
                        <td className="px-3 py-2 font-semibold text-slate-900 dark:text-white">{r.title}</td>
                        <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{r.reason}</td>
                        <td className="px-3 py-2">
                          <SubBrandBadge subBrand={r.subBrand} subBrands={subBrands} />
                        </td>
                        <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{r.paymentMethod}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-rose-600 dark:text-rose-400 tabular-nums">
                          ৳{(parseFloat(r.amount) || 0).toLocaleString()}
                        </td>
                      </tr>
                    );
                  })}
                  {!salesLoss353InLossOrders && !includeSalesLoss353 && (
                    <tr className="bg-slate-50/60 dark:bg-slate-800/30 text-slate-400">
                      <td className="px-3 py-2 font-mono">—</td>
                      <td className="px-3 py-2 font-mono">{salesLoss353Row.date}</td>
                      <td className="px-3 py-2 italic">Sales loss 353 (Excluded — toggle above to include)</td>
                      <td className="px-3 py-2">Other</td>
                      <td className="px-3 py-2">Shared</td>
                      <td className="px-3 py-2">{salesLoss353Row.paymentMethod}</td>
                      <td className="px-3 py-2 text-right font-mono line-through">৳353</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div className="text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                Batch Total:{' '}
                <span className="font-mono text-rose-600 dark:text-rose-400">
                  ৳{batchAnalysis.runningTotal.toLocaleString()}
                </span>
                <span className="text-xs font-normal text-slate-500 ml-2">
                  ({effectiveBatchRows.length} row(s) · 1 audit entry)
                </span>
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
                  className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50 shadow-xs"
                >
                  {isSavingBatch ? 'Saving Batch...' : `Confirm & Save ${effectiveBatchRows.length} Loss Row(s)`}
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
            <AlertTriangle size={18} className="text-rose-600" />
            কোম্পানির ক্ষতি ও অপচয় লেজার (Company Losses &amp; Damages)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            পণ্য নষ্ট, যন্ত্রপাতি ক্ষতি, কুরিয়ার রিটার্ন ড্যামেজ, চুরি বা অনাদায়ী ক্ষতির হিসাব
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setEntryMode(entryMode === 'single' ? 'closed' : 'single')}
            className={`px-3.5 py-2 font-bold text-xs rounded-xl transition cursor-pointer flex items-center gap-1.5 shadow-2xs ${
              entryMode === 'single'
                ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                : 'bg-rose-600 hover:bg-rose-700 text-white'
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

      {/* Auto-Counted Order Losses Check (Prevents Double-Entering Sales Order Loss like 353) */}
      <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300 flex items-start gap-2.5">
        <Info size={16} className="text-indigo-500 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <div className="font-bold text-slate-900 dark:text-white">
            Order Sales Losses Are Already Counted Automatically Inside COGS (Do Not Double-Enter)
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-400">
            Any order sold below product cost (<code>COGS &gt; Sale Total</code>) automatically reduces{' '}
            <strong>Gross Profit = Sales − COGS</strong> and appears as a memo in Finance Summary &amp; Loss Orders. Only log non-order / asset / damage write-offs here (like <em>Printer loss ৳2,000</em>).
            {autoOrderLossAudit.count > 0 ? (
              <span className="block mt-1 font-semibold text-indigo-700 dark:text-indigo-300 tabular-nums">
                Detected in live Orders: {autoOrderLossAudit.count} loss-making order(s) totaling ৳
                {autoOrderLossAudit.totalAmount.toLocaleString()}
                {(autoOrderLossAudit.matches353.length > 0 || autoOrderLossAudit.totalExact353Match) &&
                  ' (Includes ~৳353 order loss — already deducted in Gross Profit!)'}
              </span>
            ) : (
              <span className="block mt-1 text-slate-500">
                Detected in scanned orders: 0 orders with COGS &gt; totalAmount. (Check the Loss Orders tab if a discount/delivery loss wasn&apos;t COGS-based.)
              </span>
            )}
          </p>
        </div>
      </div>

      {/* Summary Card */}
      <div className="bg-rose-50/50 dark:bg-rose-950/20 border border-rose-200/80 dark:border-rose-900/60 p-4 rounded-xl flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-rose-800 dark:text-rose-300">
            মোট ক্ষতি ও অপচয় (Total Company Losses)
          </div>
          <div className="text-2xl font-black font-mono text-rose-700 dark:text-rose-400 mt-0.5 tabular-nums">
            ৳{totalLoss.toLocaleString()}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={brandFilter}
            onChange={(e) => setBrandFilter(e.target.value)}
            className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-rose-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200"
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
          <div className="text-xs font-bold text-rose-900 dark:text-rose-200 bg-rose-200/60 dark:bg-rose-900/40 px-2.5 py-1 rounded-lg tabular-nums">
            {filteredLosses.length} টি এন্ট্রি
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
                Add Multiple Company Losses (Draft Grid — Nothing Saved Until You Confirm)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Confirm date &amp; details, review duplicate warnings, then preview &amp; save (1 audit entry for the batch).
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
                onClick={() => {
                  setBatchRows(createRequestedLossPrefillRows());
                  setSalesLoss353Row(createSalesLoss353DraftRow());
                  setIncludeSalesLoss353(false);
                }}
                className="px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-xs font-bold text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/60 cursor-pointer"
              >
                Import my entries (Printer loss ৳2,000)
              </button>
            </div>
          </div>

          {batchAnalysis.duplicateCount > 0 && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
              <AlertTriangle size={15} className="shrink-0" />
              <span>
                <strong>Duplicate Warning:</strong> {batchAnalysis.duplicateCount} row(s) share the same{' '}
                <strong>Title + Amount + Date</strong> with an existing loss entry or another row.
              </span>
            </div>
          )}

          <div className="overflow-x-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
            <table className="w-full text-left text-xs min-w-[920px]">
              <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-700">
                <tr>
                  <th className="px-2.5 py-2.5 w-8">#</th>
                  <th className="px-2.5 py-2.5 w-36">Date *</th>
                  <th className="px-2.5 py-2.5 min-w-[160px]">Title *</th>
                  <th className="px-2.5 py-2.5 w-28 text-right">Amount (৳) *</th>
                  <th className="px-2.5 py-2.5 min-w-[165px]">Category</th>
                  <th className="px-2.5 py-2.5 min-w-[150px]">Brand</th>
                  <th className="px-2.5 py-2.5 w-36">Method</th>
                  <th className="px-2.5 py-2.5 min-w-[150px]">Note</th>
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
                      <td className="px-2.5 py-2">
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
                      <td className="px-2.5 py-2">
                        <input
                          type="text"
                          placeholder="Loss title..."
                          value={row.title}
                          onChange={(e) => updateBatchRow(row.rowKey, { title: e.target.value })}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold text-slate-900 dark:text-white"
                        />
                        {meta?.isDuplicate && (
                          <span className="block text-[10px] font-bold text-amber-700 dark:text-amber-400 mt-0.5">
                            {meta.existsInLedger ? 'Matches existing loss' : 'Duplicate row in batch'}
                          </span>
                        )}
                      </td>
                      <td className="px-2.5 py-2">
                        <input
                          type="number"
                          step="any"
                          placeholder="0"
                          value={row.amount}
                          onChange={(e) => updateBatchRow(row.rowKey, { amount: e.target.value })}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono font-bold text-right text-slate-900 dark:text-white tabular-nums"
                        />
                      </td>
                      <td className="px-2.5 py-2">
                        <select
                          value={row.reason}
                          onChange={(e) => updateBatchRow(row.rowKey, { reason: e.target.value })}
                          className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-200"
                        >
                          {LOSS_REASON_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2.5 py-2">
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
                      <td className="px-2.5 py-2">
                        <select
                          value={row.paymentMethod}
                          onChange={(e) => updateBatchRow(row.rowKey, { paymentMethod: e.target.value })}
                          className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-200"
                        >
                          {LOSS_PAYMENT_METHOD_OPTIONS.map((pm) => (
                            <option key={pm} value={pm}>
                              {pm}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2.5 py-2">
                        <input
                          type="text"
                          placeholder="Optional note..."
                          value={row.note}
                          onChange={(e) => updateBatchRow(row.rowKey, { note: e.target.value })}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-700 dark:text-slate-300"
                        />
                      </td>
                      <td className="px-2.5 py-2 text-center">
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
                {!salesLoss353InLossOrders && (
                  <tr className={includeSalesLoss353 ? 'bg-rose-50/40 dark:bg-rose-950/20' : 'bg-slate-50/60 dark:bg-slate-800/30 opacity-75'}>
                    <td className="px-2.5 py-2 text-center">
                      <input
                        type="checkbox"
                        checked={includeSalesLoss353}
                        onChange={(e) => setIncludeSalesLoss353(e.target.checked)}
                        title="Check to include Sales loss 353 (unchecked by default)"
                        className="h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer"
                      />
                    </td>
                    <td className="px-2 py-2">
                      <input
                        type="date"
                        value={salesLoss353Row.date}
                        disabled={!includeSalesLoss353}
                        onChange={(e) => setSalesLoss353Row((p) => ({ ...p, date: e.target.value }))}
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-60"
                      />
                    </td>
                    <td className="px-2 py-2">
                      <div className="text-xs font-semibold text-slate-900 dark:text-white">{salesLoss353Row.title}</div>
                      <span className="block text-[10px] text-amber-700 dark:text-amber-400">
                        {includeSalesLoss353 ? 'Included (manual override)' : 'Unchecked by default (0 in Loss Orders)'}
                      </span>
                    </td>
                    <td className="px-2 py-2">
                      <input
                        type="number"
                        step="any"
                        value={salesLoss353Row.amount}
                        disabled={!includeSalesLoss353}
                        onChange={(e) => setSalesLoss353Row((p) => ({ ...p, amount: e.target.value }))}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono font-bold text-right text-slate-900 dark:text-white tabular-nums disabled:opacity-60"
                      />
                    </td>
                    <td className="px-2 py-2 text-xs text-slate-600 dark:text-slate-300">Other</td>
                    <td className="px-2 py-2">
                      <select
                        value={salesLoss353Row.subBrand}
                        disabled={!includeSalesLoss353}
                        onChange={(e) => setSalesLoss353Row((p) => ({ ...p, subBrand: e.target.value }))}
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-200 disabled:opacity-60"
                      >
                        <option value={SHARED_ACCOUNTING_TAG}>Shared ({PARENT_COMPANY_NAME})</option>
                        {sellingBrands.map((sb) => (
                          <option key={sb.shortCode} value={sb.shortCode}>
                            {sb.name} ({sb.shortCode})
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-2">
                      <select
                        value={salesLoss353Row.paymentMethod}
                        disabled={!includeSalesLoss353}
                        onChange={(e) => setSalesLoss353Row((p) => ({ ...p, paymentMethod: e.target.value }))}
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-200 disabled:opacity-60"
                      >
                        {LOSS_PAYMENT_METHOD_OPTIONS.map((pm) => (
                          <option key={pm} value={pm}>
                            {pm}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-2">
                      <input
                        type="text"
                        value={salesLoss353Row.note}
                        disabled={!includeSalesLoss353}
                        onChange={(e) => setSalesLoss353Row((p) => ({ ...p, note: e.target.value }))}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-700 dark:text-slate-300 disabled:opacity-60"
                      />
                    </td>
                    <td className="px-2 py-2 text-center text-[10px] text-slate-400">Opt.</td>
                  </tr>
                )}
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
                    makeEmptyLossBatchRow(SHARED_ACCOUNTING_TAG, prev[prev.length - 1]?.date || DEFAULT_LOSS_ENTRY_DATE),
                  ])
                }
                className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-bold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer flex items-center gap-1.5"
              >
                <Plus size={14} /> Add Row
              </button>
              <div className="text-xs font-bold text-slate-700 dark:text-slate-200 tabular-nums">
                Running Total:{' '}
                <span className="text-base font-black font-mono text-rose-600 dark:text-rose-400">
                  ৳{batchAnalysis.runningTotal.toLocaleString()}
                </span>{' '}
                <span className="text-slate-500 font-normal">({effectiveBatchRows.length} row(s))</span>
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
                className="px-5 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs rounded-xl shadow-xs transition cursor-pointer flex items-center gap-1.5"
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
            নতুন ক্ষতি / অপচয় এন্ট্রি (Single Loss)
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                ক্ষতির বিষয় / পণ্যের নাম *
              </label>
              <input
                type="text"
                required
                placeholder="যেমন: Printer loss, ড্যামেজ চার্জার..."
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-medium focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                ক্ষতির কারণ (Category)
              </label>
              <select
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-medium focus:outline-none focus:ring-2 focus:ring-rose-500"
              >
                {LOSS_REASON_OPTIONS.map((opt) => (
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
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-bold focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                তারিখ *
              </label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-medium focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>

            <AccountingBrandSelect
              value={subBrand}
              onChange={setSubBrand}
              subBrands={subBrands}
              companySettings={companySettings}
              label="সাব-ব্র্যান্ড / খাত *"
            />

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                পেমেন্ট / সমন্বয় মাধ্যম
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-medium focus:outline-none focus:ring-2 focus:ring-rose-500"
              >
                {LOSS_PAYMENT_METHOD_OPTIONS.map((pm) => (
                  <option key={pm} value={pm}>
                    {pm}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2 lg:col-span-3">
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                নোট / বিস্তারিত
              </label>
              <input
                type="text"
                placeholder="যেমন: রিফান্ড না পেয়ে ফেলে দিতে হয়েছে..."
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-medium focus:outline-none focus:ring-2 focus:ring-rose-500"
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
              className="px-5 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs rounded-xl shadow-xs transition cursor-pointer"
            >
              {isSubmitting ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      )}

      {/* Table */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-2xs">
        {filteredLosses.length === 0 ? (
          <div className="text-center py-12 text-xs text-slate-400 dark:text-slate-500 bg-slate-50/50 dark:bg-slate-900/40">
            কোনো ক্ষতির রেকর্ড নেই (০ টি এন্ট্রি)
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 uppercase font-bold border-b border-slate-200 dark:border-slate-700">
                <tr>
                  <th className="px-4 py-3">তারিখ</th>
                  <th className="px-4 py-3">ক্ষতির বিষয়</th>
                  <th className="px-4 py-3">কারণ</th>
                  <th className="px-4 py-3">ব্র্যান্ড</th>
                  <th className="px-4 py-3 text-right">টাকার পরিমাণ (৳)</th>
                  <th className="px-4 py-3">নোট</th>
                  <th className="px-4 py-3 text-center">অ্যাকশন</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                {filteredLosses.map((l) => (
                  <tr key={l?.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition">
                    <td className="px-4 py-3 font-medium text-slate-700 dark:text-slate-300">{l?.date || '-'}</td>
                    <td className="px-4 py-3 font-bold text-slate-900 dark:text-white">{l?.title || '-'}</td>
                    <td className="px-4 py-3">
                      <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200/60 dark:border-rose-800/60">
                        {l?.reason || 'Loss'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <SubBrandBadge subBrand={l?.subBrand} subBrands={subBrands} />
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-rose-700 dark:text-rose-400 tabular-nums">
                      ৳{(Number(l?.amount) || 0).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-slate-500 dark:text-slate-400">{l?.note || '-'}</td>
                    <td className="px-4 py-3 text-center">
                      <button
                        onClick={() => setDeleteTargetId(l?.id)}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg transition cursor-pointer"
                        title="মুছে ফেলুন"
                      >
                        <Trash2 size={15} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
