import React, { useState, useEffect, useMemo } from 'react';
import {
  Plus,
  Trash2,
  Briefcase,
  CheckCircle2,
  AlertTriangle,
  X,
  ArrowRight,
  ShieldCheck,
} from 'lucide-react';
import {
  UserProfile,
  InvestmentEntry,
  SubBrand,
  CompanySettings,
  AccountingBaselineSettings,
  CashTransaction,
  Expense,
  CompanyPurchase,
  Order,
  AccountingPosting,
  PaymentPlatformLedger,
  OtherReceivable,
  Supplier,
  PreOrder,
} from '../../types';
import {
  getInvestments,
  addInvestment,
  deleteInvestment,
  getAccountingBaselineSettings,
  migrateBaselineInvestmentToLedger,
  DEFAULT_ACCOUNTING_BASELINE,
  getCashTransactions,
  getExpenses,
  getCompanyPurchases,
  getOrders,
  getPaymentPlatformLedger,
  getOtherReceivables,
  getSuppliers,
} from '../../firebase/db';
import { getPreOrdersList, getPreOrderAccountingPostings } from '../../firebase/preOrderDb';
import { SHARED_ACCOUNTING_TAG, PARENT_COMPANY_NAME, getSellingSubBrands } from '../../utils/subBrands';
import { SubBrandBadge } from '../PreOrders/PreOrderStatusBadge';
import { getDhakaIsoDate } from '../../utils/dhakaDate';
import { AccountingBrandSelect } from './AccountingBrandSelect';
import {
  classifyAccountingBrand,
  computeConsolidatedOverviewBaseline,
  getAccountingDefaultBrand,
  resolveEffectiveBaselineInvestment,
  UNASSIGNED_LEGACY_TAG,
} from '../../utils/brandAccounting';
import { computeCashPositionSummary } from '../../utils/financeSummaryCalc';

interface InvestmentsTabProps {
  user: UserProfile;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
  globalBrandFilter?: string;
}

const DEFAULT_CAPITAL_ENTRY_DATE = '2026-12-04';

export const InvestmentsTab: React.FC<InvestmentsTabProps> = ({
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

  const [investments, setInvestments] = useState<InvestmentEntry[]>([]);
  const [baseline, setBaseline] = useState<AccountingBaselineSettings>(DEFAULT_ACCOUNTING_BASELINE);
  const [cashTxns, setCashTxns] = useState<CashTransaction[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [purchases, setPurchases] = useState<CompanyPurchase[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [preOrders, setPreOrders] = useState<PreOrder[]>([]);
  const [poPostings, setPoPostings] = useState<AccountingPosting[]>([]);
  const [paymentPlatforms, setPaymentPlatforms] = useState<PaymentPlatformLedger[]>([]);
  const [otherReceivables, setOtherReceivables] = useState<OtherReceivable[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);

  const [brandFilter, setBrandFilter] = useState<string>('ALL');
  const [showForm, setShowForm] = useState(false);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(() => getDhakaIsoDate());
  const [note, setNote] = useState('ব্যবসায়িক মূলধন বিনিয়োগ');
  const [subBrand, setSubBrand] = useState<string>(defaultBrand);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Dry-run baseline migration controls (manual user trigger only — never auto-writes)
  const [migrationDate, setMigrationDate] = useState<string>(DEFAULT_CAPITAL_ENTRY_DATE);
  const [migrationBrand, setMigrationBrand] = useState<string>(SHARED_ACCOUNTING_TAG);
  const [migrationNote, setMigrationNote] = useState<string>('Owner investment');
  const [isMigrating, setIsMigrating] = useState(false);
  const [confirmMigrationOpen, setConfirmMigrationOpen] = useState(false);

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

  const loadData = async () => {
    const [
      list,
      baseData,
      cashData,
      expData,
      purData,
      ordData,
      poData,
      postData,
      platData,
      recData,
      supData,
    ] = await Promise.all([
      getInvestments().catch(() => [] as InvestmentEntry[]),
      getAccountingBaselineSettings().catch(() => DEFAULT_ACCOUNTING_BASELINE),
      getCashTransactions().catch(() => [] as CashTransaction[]),
      getExpenses().catch(() => [] as Expense[]),
      getCompanyPurchases().catch(() => [] as CompanyPurchase[]),
      getOrders({ limitCount: 500 }).catch(() => [] as Order[]),
      getPreOrdersList(300).catch(() => [] as PreOrder[]),
      getPreOrderAccountingPostings(undefined, 500).catch(() => [] as AccountingPosting[]),
      getPaymentPlatformLedger().catch(() => [] as PaymentPlatformLedger[]),
      getOtherReceivables().catch(() => [] as OtherReceivable[]),
      getSuppliers().catch(() => [] as Supplier[]),
    ]);
    setInvestments(list || []);
    setBaseline(baseData || DEFAULT_ACCOUNTING_BASELINE);
    setCashTxns(cashData || []);
    setExpenses(expData || []);
    setPurchases(purData || []);
    setOrders(ordData || []);
    setPreOrders(Array.isArray(poData) ? poData : []);
    setPoPostings(Array.isArray(postData) ? postData : []);
    setPaymentPlatforms(platData || []);
    setOtherReceivables(recData || []);
    setSuppliers(supData || []);
  };

  useEffect(() => {
    loadData();
  }, []);

  const effectiveBaselineAmt = useMemo(
    () => resolveEffectiveBaselineInvestment(baseline, investments),
    [baseline, investments]
  );

  const showBaselineMigrationPanel =
    !baseline.baselineInvestmentMigrated && investments.length === 0 && effectiveBaselineAmt > 0;

  const migrationSourceExplanation =
    Number(baseline.baselineInvestment) > 0
      ? `settings/accountingBaseline.baselineInvestment (৳${Number(baseline.baselineInvestment).toLocaleString()})`
      : `Legacy fallback in resolveEffectiveBaselineInvestment() (৳39,550 when settings.baselineInvestment is 0 and investments ledger has 0 entries)`;

  // Exact live Before / After simulation using shared consolidated calculators
  const migrationSimulation = useMemo(() => {
    const beforeOverview = computeConsolidatedOverviewBaseline({
      baseline,
      cashTxns,
      investments,
      expenses,
      purchases,
      orders,
      poPostings,
    });
    const beforeCashPos = computeCashPositionSummary({
      baseline,
      cashTxns,
      investments,
      expenses,
      purchases,
      orders,
      preOrders,
      poPostings,
      paymentPlatforms,
      otherReceivables,
      suppliers,
      sellingBrands,
      companySettings,
    });

    const cutoffFloor = Math.max(Number(baseline.cutoffTimestamp) || 0, 1);
    const simulatedEntry: InvestmentEntry = {
      id: 'preview-owner-capital',
      title: 'Owner capital',
      amount: effectiveBaselineAmt,
      date: migrationDate || DEFAULT_CAPITAL_ENTRY_DATE,
      note: migrationNote.trim() || 'Owner investment',
      subBrand: migrationBrand || SHARED_ACCOUNTING_TAG,
      subBrandId: migrationBrand || SHARED_ACCOUNTING_TAG,
      source: 'baseline_migration',
      isLocked: true,
      createdBy: user?.name || 'Super Admin',
      createdAt: Math.max(Date.now(), cutoffFloor + 1000),
    };

    const afterBaseline: AccountingBaselineSettings = {
      ...baseline,
      baselineInvestment: 0,
      baselineInvestmentMigrated: true,
    };
    const afterInvestments = [simulatedEntry];

    const afterOverview = computeConsolidatedOverviewBaseline({
      baseline: afterBaseline,
      cashTxns,
      investments: afterInvestments,
      expenses,
      purchases,
      orders,
      poPostings,
    });
    const afterCashPos = computeCashPositionSummary({
      baseline: afterBaseline,
      cashTxns,
      investments: afterInvestments,
      expenses,
      purchases,
      orders,
      preOrders,
      poPostings,
      paymentPlatforms,
      otherReceivables,
      suppliers,
      sellingBrands,
      companySettings,
    });

    const calcNetPos = (cp: typeof beforeCashPos) =>
      Math.round(
        (cp.totalCashInHand +
          cp.paymentAccountsTotal +
          cp.totalCustomerReceivables -
          cp.totalSupplierPayables -
          cp.customerAdvancesLiability) *
          100
      ) / 100;

    const beforeCash = beforeOverview.totalCashInHand;
    const afterCash = afterOverview.totalCashInHand;
    const beforeInv = beforeOverview.totalInvestment;
    const afterInv = afterOverview.totalInvestment;
    const beforeNet = calcNetPos(beforeCashPos);
    const afterNet = calcNetPos(afterCashPos);

    const cashDelta = Math.round((afterCash - beforeCash) * 100) / 100;
    const invDelta = Math.round((afterInv - beforeInv) * 100) / 100;
    const netDelta = Math.round((afterNet - beforeNet) * 100) / 100;

    const hasUnexpectedDelta =
      Math.abs(cashDelta) >= 0.01 || Math.abs(invDelta) >= 0.01 || Math.abs(netDelta) >= 0.01;

    return {
      beforeCash,
      afterCash,
      cashDelta,
      beforeInv,
      afterInv,
      invDelta,
      beforeNet,
      afterNet,
      netDelta,
      hasUnexpectedDelta,
    };
  }, [
    baseline,
    cashTxns,
    investments,
    expenses,
    purchases,
    orders,
    preOrders,
    poPostings,
    paymentPlatforms,
    otherReceivables,
    suppliers,
    sellingBrands,
    companySettings,
    effectiveBaselineAmt,
    migrationDate,
    migrationNote,
    migrationBrand,
    user?.name,
  ]);

  const filteredInvestments = (investments || []).filter((i) => {
    if (brandFilter === 'ALL') return true;
    return classifyAccountingBrand(i?.subBrand, subBrands, companySettings) === brandFilter;
  });

  const totalInvested = filteredInvestments.reduce((s, i) => s + (Number(i?.amount) || 0), 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = parseFloat(amount);
    if (isNaN(num) || num <= 0) {
      setNotification({ type: 'error', message: 'সঠিক টাকার পরিমাণ দিন' });
      return;
    }

    if (!subBrand || !subBrand.trim()) {
      setNotification({ type: 'error', message: 'ব্র্যান্ড বা Shared (all brands) নির্বাচন করুন' });
      return;
    }

    setIsSubmitting(true);
    try {
      await addInvestment({
        amount: num,
        date,
        note: note.trim(),
        subBrand: subBrand.trim(),
        subBrandId: subBrand.trim(),
        createdBy: user?.name || 'Admin',
        createdAt: Date.now(),
      });
      setAmount('');
      setNote('ব্যবসায়িক মূলধন বিনিয়োগ');
      setSubBrand(defaultBrand);
      setShowForm(false);
      setNotification({ type: 'success', message: 'মূলধন বিনিয়োগ সফলভাবে সংরক্ষণ করা হয়েছে।' });
      setTimeout(() => setNotification(null), 4000);
      await loadData();
    } catch (err: any) {
      setNotification({ type: 'error', message: err?.message || 'মূলধন সংরক্ষণ করতে সমস্যা হয়েছে' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleExecuteMigration = async () => {
    if (!migrationDate || !/^\d{4}-\d{2}-\d{2}$/.test(migrationDate)) {
      setNotification({ type: 'error', message: 'Please select a valid Owner Capital date before migrating.' });
      setConfirmMigrationOpen(false);
      return;
    }
    if (migrationSimulation.hasUnexpectedDelta) {
      setNotification({
        type: 'error',
        message: `STOPPED: Dry-run check detected an unexpected total change (Cash delta: ৳${migrationSimulation.cashDelta}, Investment delta: ৳${migrationSimulation.invDelta}, Net Position delta: ৳${migrationSimulation.netDelta}). Nothing was saved.`,
      });
      setConfirmMigrationOpen(false);
      return;
    }

    setIsMigrating(true);
    try {
      const res = await migrateBaselineInvestmentToLedger({
        date: migrationDate,
        amount: effectiveBaselineAmt,
        note: migrationNote.trim() || 'Owner investment',
        subBrand: migrationBrand || SHARED_ACCOUNTING_TAG,
        user,
      });
      setConfirmMigrationOpen(false);
      setNotification({
        type: 'success',
        message: `Migrated Owner capital ৳${res.amount.toLocaleString()} into Investments ledger (${res.investmentId}) and cleared baseline fallback to ৳0.`,
      });
      await loadData();
    } catch (err: any) {
      setNotification({ type: 'error', message: err?.message || 'Migration failed' });
    } finally {
      setIsMigrating(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTargetId) return;
    try {
      await deleteInvestment(deleteTargetId);
      setDeleteTargetId(null);
      setNotification({ type: 'success', message: 'মূলধন রেকর্ড মুছে ফেলা হয়েছে।' });
      setTimeout(() => setNotification(null), 4000);
      await loadData();
    } catch (err: any) {
      setNotification({ type: 'error', message: 'মুছে ফেলা যায়নি: ' + (err?.message || 'Error') });
    }
  };

  const fmtDelta = (val: number) => (val === 0 ? '৳0' : `${val > 0 ? '+' : '-'}৳${Math.abs(val).toLocaleString()}`);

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
          <button onClick={() => setNotification(null)} className="p-1 hover:bg-black/5 dark:hover:bg-white/5 rounded cursor-pointer">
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
              <h3 className="text-base font-bold text-slate-900 dark:text-white">মূলধন রেকর্ড মুছে ফেলবেন?</h3>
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

      {/* Migration Confirmation Modal */}
      {confirmMigrationOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 max-w-lg w-full shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <ShieldCheck size={16} className="text-amber-600" />
                Preview &amp; Confirm Owner Capital Migration
              </h3>
              <button
                type="button"
                onClick={() => setConfirmMigrationOpen(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="text-xs text-slate-600 dark:text-slate-300 space-y-2.5">
              <p>This atomic write will:</p>
              <ul className="list-disc pl-4 space-y-1">
                <li>
                  Create <strong>1</strong> locked entry in <code>investments</code>:{' '}
                  <strong>Owner capital</strong> · <strong>৳{effectiveBaselineAmt.toLocaleString()}</strong> on{' '}
                  <strong>{migrationDate}</strong> · Note: <em>{migrationNote || 'Owner investment'}</em> · Brand:{' '}
                  <strong>
                    {migrationBrand === SHARED_ACCOUNTING_TAG
                      ? `Shared (${PARENT_COMPANY_NAME})`
                      : migrationBrand}
                  </strong>
                  .
                </li>
                <li>
                  Set <code>settings/accountingBaseline.baselineInvestment = 0</code> and{' '}
                  <code>baselineInvestmentMigrated = true</code> so there is zero double-count.
                </li>
                <li>Write 1 audit log entry.</li>
              </ul>

              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-left text-xs tabular-nums">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-700">
                    <tr>
                      <th className="px-3 py-2">Metric</th>
                      <th className="px-3 py-2 text-right">Before</th>
                      <th className="px-3 py-2 text-right">After</th>
                      <th className="px-3 py-2 text-right">Change</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    <tr>
                      <td className="px-3 py-1.5 font-semibold">Cash in Hand</td>
                      <td className="px-3 py-1.5 text-right font-mono">৳{migrationSimulation.beforeCash.toLocaleString()}</td>
                      <td className="px-3 py-1.5 text-right font-mono">৳{migrationSimulation.afterCash.toLocaleString()}</td>
                      <td className="px-3 py-1.5 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">
                        {fmtDelta(migrationSimulation.cashDelta)}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3 py-1.5 font-semibold">Total Investment</td>
                      <td className="px-3 py-1.5 text-right font-mono">৳{migrationSimulation.beforeInv.toLocaleString()}</td>
                      <td className="px-3 py-1.5 text-right font-mono">৳{migrationSimulation.afterInv.toLocaleString()}</td>
                      <td className="px-3 py-1.5 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">
                        {fmtDelta(migrationSimulation.invDelta)}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3 py-1.5 font-semibold">Net Position</td>
                      <td className="px-3 py-1.5 text-right font-mono">৳{migrationSimulation.beforeNet.toLocaleString()}</td>
                      <td className="px-3 py-1.5 text-right font-mono">৳{migrationSimulation.afterNet.toLocaleString()}</td>
                      <td className="px-3 py-1.5 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">
                        {fmtDelta(migrationSimulation.netDelta)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmMigrationOpen(false)}
                className="flex-1 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isMigrating || migrationSimulation.hasUnexpectedDelta}
                onClick={handleExecuteMigration}
                className="flex-1 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {isMigrating ? 'Migrating...' : `Confirm & Write ৳${effectiveBaselineAmt.toLocaleString()}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Slim Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Briefcase size={18} className="text-amber-500" />
            মূলধন ও বিনিয়োগ লেজার (Capital &amp; Investments)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            মালিক ও অংশীদারদের ব্যবসায়িক মূলধন বিনিয়োগের পূর্ণাঙ্গ রেকর্ড
          </p>
        </div>

        <button
          onClick={() => setShowForm(!showForm)}
          className="self-start sm:self-auto px-4 py-2 bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs rounded-xl transition cursor-pointer flex items-center gap-2 shadow-xs"
        >
          <Plus size={15} /> + নতুন মূলধন যোগ করুন
        </button>
      </div>

      {/* Dry-Run Baseline Migration Card (shown ONLY when unmigrated & ledger empty) */}
      {showBaselineMigrationPanel && (
        <div className="bg-amber-50/70 dark:bg-amber-950/25 border border-amber-300 dark:border-amber-800/80 rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                <AlertTriangle size={14} />
                Dry Run: Owner Capital Migration (৳{effectiveBaselineAmt.toLocaleString()})
              </div>
              <p className="text-xs text-slate-700 dark:text-slate-300 mt-1">
                Currently <strong>৳{effectiveBaselineAmt.toLocaleString()}</strong> comes from{' '}
                <code className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-900 border border-amber-200 dark:border-amber-800 text-[11px]">
                  {migrationSourceExplanation}
                </code>{' '}
                while the <code>investments</code> ledger has 0 entries. Preview below — nothing is saved until you click Confirm:
              </p>
            </div>
            <span className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 shrink-0">
              Preview Only · 0 Writes Made
            </span>
          </div>

          {migrationSimulation.hasUnexpectedDelta && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 font-semibold flex items-center gap-2">
              <AlertTriangle size={16} className="shrink-0" />
              <span>
                STOPPED: Before/After totals changed unexpectedly (Cash delta {fmtDelta(migrationSimulation.cashDelta)}, Investment delta {fmtDelta(migrationSimulation.invDelta)}, Net Position delta {fmtDelta(migrationSimulation.netDelta)}). Save is blocked to protect accounting integrity.
              </span>
            </div>
          )}

          <div className="overflow-x-auto bg-white dark:bg-slate-900 border border-amber-200/80 dark:border-slate-800 rounded-xl">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-700">
                <tr>
                  <th className="px-3.5 py-2.5">Metric / Field</th>
                  <th className="px-3.5 py-2.5 text-right">Before Migration</th>
                  <th className="px-3.5 py-2.5 text-right">After Migration</th>
                  <th className="px-3.5 py-2.5 text-right">Net Change</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                <tr>
                  <td className="px-3.5 py-2 font-semibold text-slate-800 dark:text-slate-200">
                    Cash in Hand (Overview &amp; Finance Summary)
                  </td>
                  <td className="px-3.5 py-2 text-right font-mono text-slate-800 dark:text-slate-200">
                    ৳{migrationSimulation.beforeCash.toLocaleString()}
                  </td>
                  <td className="px-3.5 py-2 text-right font-mono text-slate-800 dark:text-slate-200">
                    ৳{migrationSimulation.afterCash.toLocaleString()}
                  </td>
                  <td
                    className={`px-3.5 py-2 text-right font-mono font-bold ${
                      migrationSimulation.cashDelta === 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {fmtDelta(migrationSimulation.cashDelta)}
                  </td>
                </tr>
                <tr>
                  <td className="px-3.5 py-2 font-semibold text-slate-800 dark:text-slate-200">
                    Hidden Fallback / Baseline Source
                  </td>
                  <td className="px-3.5 py-2 text-right font-mono text-amber-700 dark:text-amber-400">
                    ৳{effectiveBaselineAmt.toLocaleString()}
                  </td>
                  <td className="px-3.5 py-2 text-right font-mono text-slate-700 dark:text-slate-300">
                    ৳0 (cleared)
                  </td>
                  <td className="px-3.5 py-2 text-right font-mono font-bold text-slate-600 dark:text-slate-400">
                    -৳{effectiveBaselineAmt.toLocaleString()}
                  </td>
                </tr>
                <tr>
                  <td className="px-3.5 py-2 font-semibold text-slate-800 dark:text-slate-200">
                    Investments Ledger (<code>investments</code>)
                  </td>
                  <td className="px-3.5 py-2 text-right font-mono text-slate-600 dark:text-slate-400">
                    ৳0 (0 entries)
                  </td>
                  <td className="px-3.5 py-2 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">
                    ৳{effectiveBaselineAmt.toLocaleString()} (1 Owner capital)
                  </td>
                  <td className="px-3.5 py-2 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">
                    +৳{effectiveBaselineAmt.toLocaleString()}
                  </td>
                </tr>
                <tr className="bg-slate-50/70 dark:bg-slate-800/30 font-bold">
                  <td className="px-3.5 py-2 text-slate-900 dark:text-white">
                    Total Investment (Overview &amp; Finance Summary)
                  </td>
                  <td className="px-3.5 py-2 text-right font-mono text-slate-900 dark:text-white">
                    ৳{migrationSimulation.beforeInv.toLocaleString()}
                  </td>
                  <td className="px-3.5 py-2 text-right font-mono text-slate-900 dark:text-white">
                    ৳{migrationSimulation.afterInv.toLocaleString()}
                  </td>
                  <td
                    className={`px-3.5 py-2 text-right font-mono ${
                      migrationSimulation.invDelta === 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {migrationSimulation.invDelta === 0 ? '৳0 (No double-count)' : fmtDelta(migrationSimulation.invDelta)}
                  </td>
                </tr>
                <tr className="bg-slate-50/40 dark:bg-slate-800/20 font-bold">
                  <td className="px-3.5 py-2 text-slate-900 dark:text-white">
                    Net Position (Cash + Gateways + Receivables − Payables − Adv.)
                  </td>
                  <td className="px-3.5 py-2 text-right font-mono text-slate-900 dark:text-white">
                    ৳{migrationSimulation.beforeNet.toLocaleString()}
                  </td>
                  <td className="px-3.5 py-2 text-right font-mono text-slate-900 dark:text-white">
                    ৳{migrationSimulation.afterNet.toLocaleString()}
                  </td>
                  <td
                    className={`px-3.5 py-2 text-right font-mono ${
                      migrationSimulation.netDelta === 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {fmtDelta(migrationSimulation.netDelta)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {user?.role === 'superadmin' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end pt-1">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Capital Entry Date (Editable) *
                </label>
                <input
                  type="date"
                  value={migrationDate}
                  onChange={(e) => setMigrationDate(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-amber-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-medium focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Brand (Default Shared SAT)
                </label>
                <select
                  value={migrationBrand}
                  onChange={(e) => setMigrationBrand(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                >
                  <option value={SHARED_ACCOUNTING_TAG}>Shared ({PARENT_COMPANY_NAME})</option>
                  {sellingBrands.map((sb) => (
                    <option key={sb.shortCode} value={sb.shortCode}>
                      {sb.name} ({sb.shortCode})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Entry Note (Owner capital)
                </label>
                <input
                  type="text"
                  value={migrationNote}
                  onChange={(e) => setMigrationNote(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
              <button
                type="button"
                disabled={migrationSimulation.hasUnexpectedDelta}
                onClick={() => {
                  if (!migrationDate) {
                    setNotification({
                      type: 'error',
                      message: 'Please select the capital date before running the migration.',
                    });
                    return;
                  }
                  setConfirmMigrationOpen(true);
                }}
                className="w-full py-2.5 px-4 bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs rounded-xl transition cursor-pointer flex items-center justify-center gap-1.5 shadow-xs disabled:opacity-50"
              >
                <span>Preview &amp; Migrate ৳{effectiveBaselineAmt.toLocaleString()}</span>
                <ArrowRight size={14} />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Summary Card */}
      <div className="bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-900/60 p-4 rounded-xl flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-amber-800 dark:text-amber-300">
            মোট মূলধন বিনিয়োগ লেজার (Investments Ledger Total)
          </div>
          <div className="text-2xl font-black font-mono text-amber-700 dark:text-amber-400 mt-0.5 tabular-nums">
            ৳{totalInvested.toLocaleString()}
          </div>
          {showBaselineMigrationPanel && (
            <div className="text-[11px] text-amber-700/80 dark:text-amber-300/80 mt-0.5">
              Overview shows ৳{effectiveBaselineAmt.toLocaleString()} from unmigrated baseline fallback until migrated above.
            </div>
          )}
        </div>
        <div className="flex items-center gap-2">
          <select
            value={brandFilter}
            onChange={(e) => setBrandFilter(e.target.value)}
            className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-amber-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200"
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
          <div className="text-xs font-bold text-amber-900 dark:text-amber-200 bg-amber-200/60 dark:bg-amber-900/40 px-2.5 py-1 rounded-lg tabular-nums">
            {filteredInvestments.length} টি এন্ট্রি
          </div>
        </div>
      </div>

      {/* Add Form */}
      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 p-5 rounded-2xl space-y-4 shadow-2xs"
        >
          <div className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">
            নতুন মূলধন বিনিয়োগ এন্ট্রি ফরম
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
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
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-bold focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                বিনিয়োগের তারিখ *
              </label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-medium focus:outline-none focus:ring-2 focus:ring-amber-500"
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
                বিবরণ / নোট
              </label>
              <input
                type="text"
                placeholder="যেমন: ব্যাংক ডিপোজিট বা ওনার্স ইকুইটি..."
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white font-medium focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700 rounded-xl cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2 bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs rounded-xl shadow-xs transition cursor-pointer"
            >
              {isSubmitting ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      )}

      {/* Table */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-2xs">
        {filteredInvestments.length === 0 ? (
          <div className="text-center py-12 text-xs text-slate-400 dark:text-slate-500 bg-slate-50/50 dark:bg-slate-900/40">
            কোনো মূলধন এন্ট্রি পাওয়া যায়নি (০ টি রেকর্ড)
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 uppercase font-bold border-b border-slate-200 dark:border-slate-700">
                <tr>
                  <th className="px-4 py-3">তারিখ</th>
                  <th className="px-4 py-3">সাব-ব্র্যান্ড</th>
                  <th className="px-4 py-3">বিবরণ / নোট</th>
                  <th className="px-4 py-3 text-right">টাকার পরিমাণ (৳)</th>
                  <th className="px-4 py-3">এন্ট্রি করেছেন</th>
                  <th className="px-4 py-3 text-center">অ্যাকশন</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                {filteredInvestments.map((inv) => (
                  <tr key={inv?.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition">
                    <td className="px-4 py-3 font-medium text-slate-700 dark:text-slate-300">{inv?.date || '-'}</td>
                    <td className="px-4 py-3">
                      <SubBrandBadge subBrand={inv?.subBrand} subBrands={subBrands} />
                    </td>
                    <td className="px-4 py-3 text-slate-800 dark:text-slate-200 font-medium">
                      {(inv?.title || inv?.source === 'baseline_migration') && (
                        <span className="inline-block mr-2 px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                          {inv?.title || 'Owner capital'}
                        </span>
                      )}
                      {inv?.note || 'ব্যবসায়িক মূলধন'}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-amber-700 dark:text-amber-400 tabular-nums">
                      ৳{(Number(inv?.amount) || 0).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-slate-500 dark:text-slate-400">{inv?.createdBy || 'Admin'}</td>
                    <td className="px-4 py-3 text-center">
                      <button
                        onClick={() => setDeleteTargetId(inv?.id)}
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
