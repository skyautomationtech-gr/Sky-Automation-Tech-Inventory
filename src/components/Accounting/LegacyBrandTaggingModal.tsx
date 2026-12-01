import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Filter,
  ShieldCheck,
  Tag,
  X,
} from 'lucide-react';
import {
  AccountingBulkTagCollection,
  AccountingPosting,
  CompanyLoss,
  CompanyPurchase,
  CompanySettings,
  Expense,
  ImportShippingCost,
  Income,
  InvestmentEntry,
  OtherReceivable,
  PaymentPlatformLedger,
  SubBrand,
  UserProfile,
} from '../../types';
import {
  bulkAssignAccountingSubBrand,
  getCompanyLosses,
  getCompanyPurchases,
  getExpenses,
  getImportShippingCosts,
  getIncomes,
  getInvestments,
  getOtherReceivables,
  getPaymentPlatformLedger,
} from '../../firebase/db';
import { getPreOrderAccountingPostings } from '../../firebase/preOrderDb';
import {
  collectLegacyUnassignedRecords,
  LegacyUntaggedRecordItem,
} from '../../utils/brandAccounting';
import {
  getSellingSubBrands,
  PARENT_COMPANY_NAME,
  SHARED_ACCOUNTING_TAG,
} from '../../utils/subBrands';

interface LegacyBrandTaggingModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: UserProfile;
  subBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
  onCompleted?: () => void;
}

const COLLECTION_OPTIONS: Array<{ value: 'ALL' | AccountingBulkTagCollection; label: string }> = [
  { value: 'ALL', label: 'All Accounting Collections' },
  { value: 'expenses', label: 'Expenses' },
  { value: 'incomes', label: 'Manual Incomes' },
  { value: 'companyPurchases', label: 'Company Purchases' },
  { value: 'companyLosses', label: 'Company Losses' },
  { value: 'otherReceivables', label: 'Other Receivables' },
  { value: 'paymentPlatformLedger', label: 'Payment Gateways' },
  { value: 'importShippingCosts', label: 'Import & Shipping Costs' },
  { value: 'investments', label: 'Investments' },
  { value: 'accountingPostings', label: 'Pre-Order Postings' },
];

export const LegacyBrandTaggingModal: React.FC<LegacyBrandTaggingModalProps> = ({
  isOpen,
  onClose,
  user,
  subBrands,
  companySettings,
  onCompleted,
}) => {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [records, setRecords] = useState<LegacyUntaggedRecordItem[]>([]);
  const [collectionFilter, setCollectionFilter] = useState<'ALL' | AccountingBulkTagCollection>('ALL');
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [targetBrand, setTargetBrand] = useState<string>(SHARED_ACCOUNTING_TAG);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const activeSellingBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: false, companySettings }),
    [subBrands, companySettings]
  );

  const scanRecords = async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const [
        expenses,
        incomes,
        companyPurchases,
        companyLosses,
        otherReceivables,
        paymentPlatformLedger,
        importShippingCosts,
        investments,
        accountingPostings,
      ] = await Promise.all([
        getExpenses().catch(() => [] as Expense[]),
        getIncomes().catch(() => [] as Income[]),
        getCompanyPurchases().catch(() => [] as CompanyPurchase[]),
        getCompanyLosses().catch(() => [] as CompanyLoss[]),
        getOtherReceivables().catch(() => [] as OtherReceivable[]),
        getPaymentPlatformLedger().catch(() => [] as PaymentPlatformLedger[]),
        getImportShippingCosts().catch(() => [] as ImportShippingCost[]),
        getInvestments().catch(() => [] as InvestmentEntry[]),
        getPreOrderAccountingPostings(undefined, 800).catch(() => [] as AccountingPosting[]),
      ]);

      const found = collectLegacyUnassignedRecords({
        expenses,
        incomes,
        companyPurchases,
        companyLosses,
        otherReceivables,
        paymentPlatformLedger,
        importShippingCosts,
        investments,
        accountingPostings,
        sellingBrands: subBrands,
        companySettings,
      });

      setRecords(found);
      setSelectedKeys(new Set());
    } catch (err: any) {
      setErrorMsg('Failed to scan accounting records: ' + (err?.message || 'Error'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setSuccessMsg('');
      scanRecords();
    }
  }, [isOpen]);

  const filteredRecords = useMemo(() => {
    if (collectionFilter === 'ALL') return records;
    return records.filter((r) => r.collection === collectionFilter);
  }, [records, collectionFilter]);

  const rowKey = (r: LegacyUntaggedRecordItem) => `${r.collection}::${r.id}`;

  const selectedItems = useMemo(
    () => records.filter((r) => selectedKeys.has(rowKey(r))),
    [records, selectedKeys]
  );

  const selectedTotalAmount = useMemo(
    () => selectedItems.reduce((s, r) => s + (Number(r.amount) || 0), 0),
    [selectedItems]
  );

  const allFilteredSelected =
    filteredRecords.length > 0 && filteredRecords.every((r) => selectedKeys.has(rowKey(r)));

  const toggleSelectAllFiltered = () => {
    const next = new Set(selectedKeys);
    if (allFilteredSelected) {
      filteredRecords.forEach((r) => next.delete(rowKey(r)));
    } else {
      filteredRecords.forEach((r) => next.add(rowKey(r)));
    }
    setSelectedKeys(next);
  };

  const toggleOne = (key: string) => {
    const next = new Set(selectedKeys);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSelectedKeys(next);
  };

  const handleApplyBulkTag = async () => {
    if (selectedItems.length === 0) {
      setErrorMsg('Select at least one unassigned record to tag.');
      return;
    }
    if (!targetBrand) {
      setErrorMsg('Select a target brand or Shared (all brands).');
      return;
    }

    setSaving(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const res = await bulkAssignAccountingSubBrand(
        selectedItems.map((item) => ({ collection: item.collection, id: item.id })),
        targetBrand,
        user
      );
      setSuccessMsg(
        `Tagged ${res.updatedCount} record(s) to "${targetBrand}". Consolidated totals remained unchanged (৳0 delta).`
      );
      await scanRecords();
      onCompleted?.();
    } catch (err: any) {
      setErrorMsg('Bulk tagging failed: ' + (err?.message || 'Error'));
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950/50">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400">
              <Tag size={18} />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Legacy Accounting Brand Tagging Tool
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Assign untagged, empty, or retired SAT legacy records to a selling brand or Shared overhead.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Alerts */}
        {(errorMsg || successMsg) && (
          <div className="px-6 pt-4">
            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs font-semibold flex items-center gap-2">
                <AlertTriangle size={15} className="shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}
            {successMsg && (
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs font-semibold flex items-center gap-2">
                <CheckCircle2 size={15} className="shrink-0" />
                <span>{successMsg}</span>
              </div>
            )}
          </div>
        )}

        {/* Controls & Preview Strip */}
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                Filter Collection
              </label>
              <div className="relative">
                <Filter size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <select
                  value={collectionFilter}
                  onChange={(e) => setCollectionFilter(e.target.value as any)}
                  className="w-full pl-8 pr-3 py-2 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-medium text-slate-900 dark:text-slate-100"
                >
                  {COLLECTION_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                Assign Selected Records To *
              </label>
              <select
                value={targetBrand}
                onChange={(e) => setTargetBrand(e.target.value)}
                className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-900 dark:text-slate-100"
              >
                <option value={SHARED_ACCOUNTING_TAG}>
                  Shared (all brands) — {PARENT_COMPANY_NAME}
                </option>
                {activeSellingBrands.map((sb) => (
                  <option key={sb.shortCode} value={sb.shortCode}>
                    {sb.name} ({sb.shortCode})
                  </option>
                ))}
              </select>
            </div>

            <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 flex items-center gap-2.5">
              <ShieldCheck size={18} className="text-emerald-600 shrink-0" />
              <div className="text-[11px] leading-tight">
                <div className="font-bold text-slate-800 dark:text-slate-200">
                  Preview: Consolidated Impact = ৳0
                </div>
                <div className="text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                  Moving {selectedItems.length} item(s) totaling ৳{selectedTotalAmount.toLocaleString()} from Unassigned → {targetBrand}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Table Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4">
          {loading ? (
            <div className="py-12 text-center text-xs text-slate-500">
              Scanning accounting collections for unassigned legacy records...
            </div>
          ) : filteredRecords.length === 0 ? (
            <div className="py-12 text-center text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900 rounded-xl">
              No unassigned legacy records found in this view. Every entry carries a valid brand tag.
            </div>
          ) : (
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 font-bold border-b border-slate-200 dark:border-slate-800 sticky top-0">
                  <tr>
                    <th className="px-3 py-2.5 w-9">
                      <input
                        type="checkbox"
                        checked={allFilteredSelected}
                        onChange={toggleSelectAllFiltered}
                        className="rounded border-slate-300 cursor-pointer"
                      />
                    </th>
                    <th className="px-3 py-2.5">Collection</th>
                    <th className="px-3 py-2.5">Date</th>
                    <th className="px-3 py-2.5">Description</th>
                    <th className="px-3 py-2.5">Current Tag</th>
                    <th className="px-3 py-2.5 text-right">Amount (৳)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredRecords.map((rec) => {
                    const key = rowKey(rec);
                    const checked = selectedKeys.has(key);
                    return (
                      <tr
                        key={key}
                        onClick={() => toggleOne(key)}
                        className={`cursor-pointer transition ${
                          checked
                            ? 'bg-amber-50/70 dark:bg-amber-950/20'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleOne(key)}
                            className="rounded border-slate-300 cursor-pointer"
                          />
                        </td>
                        <td className="px-3 py-2.5 font-semibold text-slate-700 dark:text-slate-300">
                          {rec.collectionLabel}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-slate-500 dark:text-slate-400">
                          {rec.date || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-slate-900 dark:text-slate-100 font-medium max-w-xs truncate">
                          {rec.title}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] text-amber-700 dark:text-amber-400">
                          {rec.currentTag}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums text-slate-800 dark:text-slate-200">
                          ৳{rec.amount.toLocaleString()}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            Found <strong>{records.length}</strong> unassigned record(s) total • Selected{' '}
            <strong>{selectedItems.length}</strong>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              disabled={saving || selectedItems.length === 0}
              onClick={handleApplyBulkTag}
              className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-bold hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {saving ? 'Applying Tags...' : `Tag ${selectedItems.length} Selected`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
