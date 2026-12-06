import React, { useState, useEffect, useMemo } from 'react';
import {
  TrendingUp,
  TrendingDown,
  Briefcase,
  AlertTriangle,
  ShoppingBag,
  ShieldCheck,
  CheckCircle2,
  X,
  Wallet,
  Calendar,
  PlusCircle,
  MinusCircle,
  Sliders,
  History,
  Tag,
  BarChart3,
  Info,
  Layers,
  RefreshCw,
} from 'lucide-react';
import {
  UserProfile,
  InvestmentEntry,
  CompanyPurchase,
  CompanyLoss,
  PaymentPlatformLedger,
  OtherReceivable,
  Expense,
  Income,
  Order,
  Product,
  PreOrder,
  AccountingBaselineSettings,
  AccountingAllocationSettings,
  MonthlyAllocationSnapshot,
  CashTransaction,
  AccountingPosting,
  SubBrand,
  CompanySettings,
} from '../../types';
import {
  getAccountingAllocationSettings,
  getAccountingBaselineSettings,
  saveAccountingBaselineSettings,
  getCashTransactions,
  addCashTransaction,
  deleteCashTransaction,
  getInvestments,
  addInvestment,
  getCompanyPurchases,
  getCompanyLosses,
  getPaymentPlatformLedger,
  getOtherReceivables,
  getExpenses,
  getIncomes,
  getOrders,
  getProducts,
  DEFAULT_ACCOUNTING_BASELINE,
  DEFAULT_ACCOUNTING_ALLOCATION,
} from '../../firebase/db';
import {
  getPreOrdersList,
  getPreOrderAccountingPostings,
} from '../../firebase/preOrderDb';
import {
  computeConsolidatedOverviewBaseline,
  computePerBrandAccountingReport,
  collectLegacyUnassignedRecords,
  getAccountingDefaultBrand,
  UNASSIGNED_LEGACY_TAG,
} from '../../utils/brandAccounting';
import {
  PARENT_COMPANY_NAME,
  SHARED_ACCOUNTING_TAG,
  formatBrandBadgeMeta,
  getSellingSubBrands,
  normalizeSubBrandCode,
} from '../../utils/subBrands';
import {
  getDhakaDayEndMs,
  getDhakaDayStartMs,
  getDhakaIsoDate,
  getDhakaLastMonthRange,
  getDhakaMonthPrefix,
  getDhakaMonthRange,
} from '../../utils/dhakaDate';
import { useDialog } from '../../design-system';
import { AccountingBrandSelect } from './AccountingBrandSelect';
import { LegacyBrandTaggingModal } from './LegacyBrandTaggingModal';

interface AccountingOverviewProps {
  user: UserProfile;
  onSelectTab: (tab: string) => void;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
  globalBrandFilter?: string;
}

type PnlRangePreset = 'this_month' | 'last_month' | 'all_time' | 'custom_month' | 'custom_range';

export const AccountingOverview: React.FC<AccountingOverviewProps> = ({
  user,
  onSelectTab,
  subBrands,
  companySettings,
  globalBrandFilter,
}) => {
  const dialog = useDialog();
  const activeSellingBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: false, companySettings }),
    [subBrands, companySettings]
  );
  const allSellingBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: true, companySettings }),
    [subBrands, companySettings]
  );

  // Baseline & Allocation settings state
  const [baseline, setBaseline] = useState<AccountingBaselineSettings>(DEFAULT_ACCOUNTING_BASELINE);
  const [allocationSettings, setAllocationSettings] = useState<AccountingAllocationSettings>(
    DEFAULT_ACCOUNTING_ALLOCATION
  );

  // Data collections state
  const [cashTxns, setCashTxns] = useState<CashTransaction[]>([]);
  const [investments, setInvestments] = useState<InvestmentEntry[]>([]);
  const [purchases, setPurchases] = useState<CompanyPurchase[]>([]);
  const [losses, setLosses] = useState<CompanyLoss[]>([]);
  const [platforms, setPlatforms] = useState<PaymentPlatformLedger[]>([]);
  const [receivables, setReceivables] = useState<OtherReceivable[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [incomes, setIncomes] = useState<Income[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [preOrders, setPreOrders] = useState<PreOrder[]>([]);
  const [poPostings, setPoPostings] = useState<AccountingPosting[]>([]);

  // Brand View & P&L Date Filter State
  const [viewMode, setViewMode] = useState<string>(() => {
    const norm = normalizeSubBrandCode(globalBrandFilter);
    if (norm && norm !== 'ALL' && norm !== 'SAT') return norm;
    return 'CONSOLIDATED';
  });
  const [pnlRangePreset, setPnlRangePreset] = useState<PnlRangePreset>('this_month');
  const [selectedMonth, setSelectedMonth] = useState<string>(() => getDhakaMonthPrefix());
  const [customStartDate, setCustomStartDate] = useState<string>(() => getDhakaMonthRange().startIso);
  const [customEndDate, setCustomEndDate] = useState<string>(() => getDhakaIsoDate());

  useEffect(() => {
    const norm = normalizeSubBrandCode(globalBrandFilter);
    if (!norm || norm === 'ALL') {
      setViewMode('CONSOLIDATED');
    } else if (norm === 'SAT' || norm === 'LEGACY_SAT') {
      setViewMode(UNASSIGNED_LEGACY_TAG);
    } else if (norm === 'SHARED' || globalBrandFilter === SHARED_ACCOUNTING_TAG) {
      setViewMode(SHARED_ACCOUNTING_TAG);
    } else {
      setViewMode(norm);
    }
  }, [globalBrandFilter]);

  // Modals state
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showCashActionModal, setShowCashActionModal] = useState(false);
  const [cashActionType, setCashActionType] = useState<'cash_in' | 'cash_out'>('cash_in');
  const [showInvestmentModal, setShowInvestmentModal] = useState(false);
  const [showBulkTagModal, setShowBulkTagModal] = useState(false);

  // Form states for modals
  const [settingsForm, setSettingsForm] = useState({
    baselineCash: 0,
    baselineInvestment: 0,
    cutoffDate: getDhakaIsoDate(),
    note: 'Accounting baseline initialized.',
  });

  const [cashForm, setCashForm] = useState({
    amount: '',
    reason: '',
    note: '',
  });

  const [invForm, setInvForm] = useState({
    amount: '',
    date: getDhakaIsoDate(),
    note: 'নতুন মূলধন বিনিয়োগ',
    subBrand: getAccountingDefaultBrand(globalBrandFilter, activeSellingBrands, companySettings),
  });

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [refreshingOverview, setRefreshingOverview] = useState(false);

  const loadAccountingOverview = React.useCallback(async (forceRefresh: boolean = false) => {
    if (forceRefresh) setRefreshingOverview(true);
    try {
      const [
        baseData,
        allocData,
        cashData,
        invData,
        purData,
        lossData,
        platData,
        recData,
        expData,
        incData,
        ordData,
        prodData,
        poData,
        postData,
      ] = await Promise.all([
        getAccountingBaselineSettings(),
        getAccountingAllocationSettings(),
        getCashTransactions(),
        getInvestments(),
        getCompanyPurchases(),
        getCompanyLosses(),
        getPaymentPlatformLedger(),
        getOtherReceivables(),
        getExpenses(),
        getIncomes(),
        getOrders({ limitCount: 500, forceRefresh }),
        getProducts(false, forceRefresh),
        getPreOrdersList(300).catch(() => [] as PreOrder[]),
        getPreOrderAccountingPostings(undefined, 500).catch(() => [] as AccountingPosting[]),
      ]);
      if (baseData) {
        setBaseline(baseData);
        setSettingsForm({
          baselineCash: Number(baseData.baselineCash) || 0,
          baselineInvestment: Number(baseData.baselineInvestment) || 0,
          cutoffDate: baseData.cutoffDate || getDhakaIsoDate(),
          note: baseData.note || '',
        });
      }
      if (allocData) {
        setAllocationSettings(allocData);
      }
      setCashTxns(cashData || []);
      setInvestments(invData || []);
      setPurchases(purData || []);
      setLosses(lossData || []);
      setPlatforms(platData || []);
      setReceivables(recData || []);
      setExpenses(expData || []);
      setIncomes(incData || []);
      setOrders(ordData || []);
      setProducts(prodData || []);
      setPreOrders(Array.isArray(poData) ? poData : []);
      setPoPostings(Array.isArray(postData) ? postData : []);
    } catch (err) {
      console.error('AccountingOverview load failed:', err);
    } finally {
      setRefreshingOverview(false);
    }
  }, []);

  useEffect(() => {
    loadAccountingOverview();
  }, [loadAccountingOverview]);

  const cutoffTimestamp = baseline?.cutoffTimestamp || 0;

  // 1. EXACT Consolidated Baseline Calculation (bit-for-bit preserved)
  const consolidatedBaseline = useMemo(
    () =>
      computeConsolidatedOverviewBaseline({
        baseline,
        cashTxns,
        investments,
        expenses,
        purchases,
        orders,
        poPostings,
      }),
    [baseline, cashTxns, investments, expenses, purchases, orders, poPostings]
  );

  const {
    totalCashInHand,
    ownCashInHand,
    totalInvestment,
    effectiveBaselineInvestment,
    todayExpenses,
    monthExpenses,
    todayGrossProfit,
    todayNetProfit,
    monthGrossProfit,
    monthNetProfit,
    dueCashCollectedPostCutoff,
    newOrdersCashIncome,
    cashOutPostCutoff,
    cashExpensesPostCutoff,
    cashPurchasesPostCutoff,
    preOrderSummary,
  } = consolidatedBaseline;

  const needsBaselineInvestmentMigration =
    !baseline.baselineInvestmentMigrated && (investments || []).length === 0 && effectiveBaselineInvestment > 0;

  const postCutoffCashTxns = useMemo(
    () => cashTxns.filter((t) => (t.timestamp || 0) >= cutoffTimestamp),
    [cashTxns, cutoffTimestamp]
  );
  const postCutoffInvestments = useMemo(
    () => investments.filter((i) => (i.createdAt || 0) >= cutoffTimestamp),
    [investments, cutoffTimestamp]
  );
  const postCutoffExpenses = useMemo(
    () => expenses.filter((e) => (e.createdAt || 0) >= cutoffTimestamp),
    [expenses, cutoffTimestamp]
  );
  const postCutoffOrders = useMemo(
    () => orders.filter((o) => (o.createdAt || 0) >= cutoffTimestamp),
    [orders, cutoffTimestamp]
  );

  const addedInvestmentsPostCutoff = postCutoffInvestments.reduce(
    (s, i) => s + (Number(i.amount) || 0),
    0
  );

  const currentMonthPrefix = getDhakaMonthPrefix();
  const todayDateString = getDhakaIsoDate();
  const isToday = (ts?: number) => Boolean(ts && getDhakaIsoDate(ts) === todayDateString);
  const isCurrentMonth = (ts?: number | string) => {
    if (!ts) return false;
    if (typeof ts === 'string') return ts.slice(0, 7) === currentMonthPrefix;
    return getDhakaMonthPrefix(ts) === currentMonthPrefix;
  };
  const todayDeliveredOrdersCount = postCutoffOrders.filter(
    (o) => (o.status === 'Delivered' || o.paymentStatus === 'Paid') && isToday(o.createdAt)
  ).length;
  const monthDeliveredOrdersCount = postCutoffOrders.filter(
    (o) => (o.status === 'Delivered' || o.paymentStatus === 'Paid') && isCurrentMonth(o.createdAt)
  ).length;

  // 2. Date window for Per-Brand P&L & Breakdown
  const { pnlStartMs, pnlEndMs, pnlPeriodLabel } = useMemo(() => {
    if (pnlRangePreset === 'this_month') {
      const r = getDhakaMonthRange();
      return { pnlStartMs: r.startMs, pnlEndMs: r.endMs, pnlPeriodLabel: `This Month (${getDhakaMonthPrefix()})` };
    }
    if (pnlRangePreset === 'last_month') {
      const r = getDhakaLastMonthRange();
      return { pnlStartMs: r.startMs, pnlEndMs: r.endMs, pnlPeriodLabel: 'Last Month' };
    }
    if (pnlRangePreset === 'custom_month' && /^\d{4}-\d{2}$/.test(selectedMonth)) {
      const [y, m] = selectedMonth.split('-').map(Number);
      const startIso = `${selectedMonth}-01`;
      const endDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const endIso = `${selectedMonth}-${String(endDay).padStart(2, '0')}`;
      return {
        pnlStartMs: getDhakaDayStartMs(startIso),
        pnlEndMs: getDhakaDayEndMs(endIso),
        pnlPeriodLabel: selectedMonth,
      };
    }
    if (pnlRangePreset === 'custom_range' && customStartDate && customEndDate) {
      return {
        pnlStartMs: getDhakaDayStartMs(customStartDate),
        pnlEndMs: getDhakaDayEndMs(customEndDate),
        pnlPeriodLabel: `${customStartDate} to ${customEndDate}`,
      };
    }
    return {
      pnlStartMs: cutoffTimestamp || 0,
      pnlEndMs: Number.MAX_SAFE_INTEGER,
      pnlPeriodLabel: cutoffTimestamp > 0 ? `Since Cutoff (${baseline.cutoffDate})` : 'All Time',
    };
  }, [pnlRangePreset, selectedMonth, customStartDate, customEndDate, cutoffTimestamp, baseline.cutoffDate]);

  // 3. Per-Brand P&L + Allocation Report
  const brandReport = useMemo(
    () =>
      computePerBrandAccountingReport({
        orders,
        preOrders,
        products,
        expenses,
        incomes,
        purchases,
        losses,
        otherReceivables: receivables,
        investments,
        poPostings,
        sellingBrands: allSellingBrands,
        companySettings,
        allocationSettings,
        startMs: pnlStartMs,
        endMs: pnlEndMs,
      }),
    [
      orders,
      preOrders,
      products,
      expenses,
      incomes,
      purchases,
      losses,
      receivables,
      investments,
      poPostings,
      allSellingBrands,
      companySettings,
      allocationSettings,
      pnlStartMs,
      pnlEndMs,
    ]
  );

  // 4. Unassigned Legacy Counter (for quick tagging prompt)
  const legacyUnassignedItems = useMemo(
    () =>
      collectLegacyUnassignedRecords({
        expenses,
        incomes,
        companyPurchases: purchases,
        companyLosses: losses,
        otherReceivables: receivables,
        paymentPlatformLedger: platforms,
        investments,
        accountingPostings: poPostings,
        sellingBrands: allSellingBrands,
        companySettings,
      }),
    [expenses, incomes, purchases, losses, receivables, platforms, investments, poPostings, allSellingBrands, companySettings]
  );

  const selectedBrandRow = useMemo(() => {
    if (viewMode === 'CONSOLIDATED') return null;
    if (viewMode === SHARED_ACCOUNTING_TAG) return brandReport.sharedRow;
    if (viewMode === UNASSIGNED_LEGACY_TAG) return brandReport.unassignedRow;
    return (
      brandReport.brandRows.find((r) => r.code === viewMode) ||
      brandReport.brandRows[0] ||
      null
    );
  }, [viewMode, brandReport]);

  const maxChartAbs = useMemo(() => {
    const vals = brandReport.brandRows.flatMap((r) => [
      Math.abs(r.totalRevenue),
      Math.abs(r.profitBeforeAllocation),
      Math.abs(r.netProfitAfterAllocation),
    ]);
    return Math.max(1, ...vals);
  }, [brandReport.brandRows]);

  // Handlers
  const handleSaveBaseline = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    try {
      const bCash = parseFloat(String(settingsForm.baselineCash));
      const bInv = parseFloat(String(settingsForm.baselineInvestment));
      if (isNaN(bCash) || isNaN(bInv)) {
        setNotification({ type: 'error', message: 'অনুগ্রহ করে সঠিক সংখ্যা লিখুন' });
        setIsSubmitting(false);
        return;
      }

      await saveAccountingBaselineSettings({
        baselineCash: bCash,
        baselineInvestment: bInv,
        baselineInvestmentMigrated: Boolean(baseline.baselineInvestmentMigrated),
        cutoffDate: settingsForm.cutoffDate,
        cutoffTimestamp: getDhakaDayStartMs(settingsForm.cutoffDate) || Date.now(),
        note: settingsForm.note.trim(),
        updatedBy: user?.name || 'Admin',
      });

      setShowSettingsModal(false);
      setNotification({ type: 'success', message: 'অ্যাকাউন্টিং বেসলাইন সফলভাবে আপডেট করা হয়েছে।' });
      setTimeout(() => setNotification(null), 4000);
      await loadAccountingOverview();
    } catch (err: any) {
      setNotification({ type: 'error', message: 'বেসলাইন সেভ করা যায়নি: ' + (err?.message || 'Error') });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleAddCashTxn = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = parseFloat(cashForm.amount);
    if (isNaN(amt) || amt <= 0) {
      setNotification({ type: 'error', message: 'অনুগ্রহ করে সঠিক টাকার পরিমাণ দিন' });
      return;
    }
    if (!cashForm.reason.trim()) {
      setNotification({ type: 'error', message: 'লেনদেনের কারণ উল্লেখ করুন' });
      return;
    }

    setIsSubmitting(true);
    try {
      await addCashTransaction({
        type: cashActionType,
        amount: amt,
        reason: cashForm.reason.trim(),
        date: getDhakaIsoDate(),
        timestamp: Date.now(),
        note: cashForm.note.trim(),
        recordedBy: user?.name || 'Admin',
      });

      setCashForm({ amount: '', reason: '', note: '' });
      setShowCashActionModal(false);
      setNotification({
        type: 'success',
        message:
          cashActionType === 'cash_in'
            ? `৳${amt.toLocaleString()} ক্যাশ জমা করা হয়েছে।`
            : `৳${amt.toLocaleString()} ক্যাশ উত্তোলন/খরচ রেকর্ড করা হয়েছে।`,
      });
      setTimeout(() => setNotification(null), 4000);
      await loadAccountingOverview();
    } catch (err: any) {
      setNotification({ type: 'error', message: 'ক্যাশ রেকর্ড করা যায়নি: ' + (err?.message || 'Error') });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleAddInvestment = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = parseFloat(invForm.amount);
    if (isNaN(amt) || amt <= 0) {
      setNotification({ type: 'error', message: 'অনুগ্রহ করে সঠিক বিনিয়োগের পরিমাণ দিন' });
      return;
    }
    if (!invForm.subBrand.trim()) {
      setNotification({ type: 'error', message: 'অনুগ্রহ করে ব্র্যান্ড বা শেয়ার্ড খাত নির্বাচন করুন' });
      return;
    }

    setIsSubmitting(true);
    try {
      await addInvestment({
        amount: amt,
        date: invForm.date,
        note: invForm.note.trim(),
        subBrand: invForm.subBrand.trim(),
        createdBy: user?.name || 'Admin',
        createdAt: Date.now(),
      });

      setInvForm({
        amount: '',
        date: getDhakaIsoDate(),
        note: 'নতুন মূলধন বিনিয়োগ',
        subBrand: getAccountingDefaultBrand(globalBrandFilter, activeSellingBrands, companySettings),
      });
      setShowInvestmentModal(false);
      setNotification({
        type: 'success',
        message: `৳${amt.toLocaleString()} নতুন মূলধন বিনিয়োগ হিসেবে যোগ করা হয়েছে।`,
      });
      setTimeout(() => setNotification(null), 4000);
      await loadAccountingOverview();
    } catch (err: any) {
      setNotification({ type: 'error', message: 'বিনিয়োগ যোগ করা যায়নি: ' + (err?.message || 'Error') });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Slim Overview Title + Single Live Consolidated Cash & Investment Strip */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl px-5 py-3.5 shadow-2xs">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white tracking-tight">
            Accounting Overview
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Real-time consolidated cash, capital &amp; per-brand P&amp;L (synced with Finance Summary)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="flex items-center gap-4 px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
            <div>
              <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block">
                Cash in Hand
              </span>
              <span className="text-sm font-black font-mono text-emerald-600 dark:text-emerald-400 tabular-nums">
                ৳{totalCashInHand.toLocaleString()}
              </span>
            </div>
            <div className="h-6 w-px bg-slate-200 dark:bg-slate-700" />
            <div>
              <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block">
                Total Investment
              </span>
              <span className="text-sm font-black font-mono text-amber-600 dark:text-amber-400 tabular-nums">
                ৳{totalInvestment.toLocaleString()}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadAccountingOverview(true)}
            disabled={refreshingOverview}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs transition cursor-pointer disabled:opacity-60"
            title="Refresh Accounting Overview data"
          >
            <RefreshCw size={13} className={refreshingOverview ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>

          {needsBaselineInvestmentMigration && user?.role === 'superadmin' && (
            <button
              type="button"
              onClick={() => onSelectTab('investments')}
              className="px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 text-xs font-bold hover:bg-amber-100 dark:hover:bg-amber-900/50 transition cursor-pointer"
            >
              Migrate ৳{effectiveBaselineInvestment.toLocaleString()} to Ledger (Dry Run) →
            </button>
          )}
        </div>
      </div>

      {/* Toast Notification */}
      {notification && (
        <div
          className={`p-4 rounded-2xl flex items-center justify-between gap-3 text-sm font-semibold transition-all shadow-sm ${
            notification.type === 'success'
              ? 'bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400'
              : 'bg-rose-500/10 border border-rose-500/20 text-rose-700 dark:text-rose-400'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {notification.type === 'success' ? (
              <CheckCircle2 size={18} className="text-emerald-500" />
            ) : (
              <AlertTriangle size={18} className="text-rose-500" />
            )}
            <span>{notification.message}</span>
          </div>
          <button
            onClick={() => setNotification(null)}
            className="p-1 hover:bg-black/5 dark:hover:bg-white/5 rounded-lg cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Brand View Switcher & Bulk Tag Strip */}
      <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setViewMode('CONSOLIDATED')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                viewMode === 'CONSOLIDATED'
                  ? 'bg-slate-900 text-white dark:bg-amber-500 dark:text-slate-950'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100'
              }`}
            >
              Consolidated (All)
            </button>
            {activeSellingBrands.map((sb) => (
              <button
                key={sb.shortCode}
                type="button"
                onClick={() => setViewMode(sb.shortCode)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
                  viewMode === sb.shortCode
                    ? 'bg-slate-900 text-white dark:bg-amber-500 dark:text-slate-950'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                }`}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: sb.accentColor || '#0F766E' }}
                />
                <span>
                  {sb.name} ({sb.shortCode})
                </span>
              </button>
            ))}
            <button
              type="button"
              onClick={() => setViewMode(SHARED_ACCOUNTING_TAG)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                viewMode === SHARED_ACCOUNTING_TAG
                  ? 'bg-slate-900 text-white dark:bg-amber-500 dark:text-slate-950'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100'
              }`}
            >
              Shared ({PARENT_COMPANY_NAME})
            </button>
            <button
              type="button"
              onClick={() => setViewMode(UNASSIGNED_LEGACY_TAG)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
                viewMode === UNASSIGNED_LEGACY_TAG
                  ? 'bg-amber-600 text-white'
                  : 'bg-white dark:bg-slate-900 text-amber-700 dark:text-amber-400 border border-amber-300 dark:border-amber-800 hover:bg-amber-50'
              }`}
            >
              <span>Unassigned (Legacy)</span>
              {legacyUnassignedItems.length > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-mono text-[10px] font-black">
                  {legacyUnassignedItems.length}
                </span>
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowBulkTagModal(true)}
              className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-200 hover:bg-slate-100 flex items-center gap-1.5 cursor-pointer"
            >
              <Tag size={13} className="text-amber-600" />
              <span>Bulk Tag Legacy ({legacyUnassignedItems.length})</span>
            </button>
          </div>
        </div>

        {/* P&L Date Window Controls */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-700 text-xs">
          <span className="font-bold text-slate-500 flex items-center gap-1">
            <Calendar size={13} /> Brand P&amp;L Period:
          </span>
          <select
            value={pnlRangePreset}
            onChange={(e) => setPnlRangePreset(e.target.value as PnlRangePreset)}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1 font-semibold text-slate-800 dark:text-slate-200"
          >
            <option value="this_month">This Month (Asia/Dhaka)</option>
            <option value="last_month">Last Month</option>
            <option value="custom_month">Specific Month (YYYY-MM)</option>
            <option value="custom_range">Custom Date Range</option>
            <option value="all_time">Since Baseline Cutoff / All Time</option>
          </select>

          {pnlRangePreset === 'custom_month' && (
            <input
              type="month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1 font-mono text-slate-900 dark:text-white"
            />
          )}

          {pnlRangePreset === 'custom_range' && (
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={customStartDate}
                onChange={(e) => setCustomStartDate(e.target.value)}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-slate-800 dark:text-slate-200"
              />
              <span className="text-slate-400">to</span>
              <input
                type="date"
                value={customEndDate}
                onChange={(e) => setCustomEndDate(e.target.value)}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-slate-800 dark:text-slate-200"
              />
            </div>
          )}

          <span className="ml-auto text-[11px] font-mono text-slate-500">
            Allocation Default:{' '}
            <strong className="text-slate-800 dark:text-slate-200 uppercase">
              {allocationSettings.defaultRule.basis}
            </strong>
            {(Object.values(allocationSettings.monthlySnapshots || {}) as MonthlyAllocationSnapshot[]).some((s) => s.locked) &&
              ' · Monthly Lock Active'}
          </span>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* SINGLE BRAND / SHARED / UNASSIGNED VIEW                                   */}
      {/* ========================================================================= */}
      {viewMode !== 'CONSOLIDATED' && selectedBrandRow && (
        <div className="space-y-6">
          {/* Cash Company-Wide Notice */}
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300 flex items-start gap-2.5">
            <Info size={16} className="text-indigo-600 shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="font-bold text-slate-900 dark:text-white">
                {selectedBrandRow.label} ({selectedBrandRow.code}) — Report Scope ({pnlPeriodLabel})
              </p>
              <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">
                Cash on Hand (৳{totalCashInHand.toLocaleString()}), Bank/MFS gateway balances, and Owner Investment (৳{totalInvestment.toLocaleString()}) belong to consolidated {PARENT_COMPANY_NAME} books and are not split across selling brands.
              </p>
            </div>
            {viewMode === UNASSIGNED_LEGACY_TAG && legacyUnassignedItems.length > 0 && (
              <button
                type="button"
                onClick={() => setShowBulkTagModal(true)}
                className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs cursor-pointer shrink-0"
              >
                Assign {legacyUnassignedItems.length} Legacy Records →
              </button>
            )}
          </div>

          {/* Single Brand P&L Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
              <span className="text-xs font-bold uppercase text-slate-500">Total Brand Revenue</span>
              <div className="text-2xl font-black font-mono text-slate-900 dark:text-white mt-1 tabular-nums">
                ৳{selectedBrandRow.totalRevenue.toLocaleString()}
              </div>
              <p className="text-[11px] text-slate-500 mt-1">
                Sales: ৳{selectedBrandRow.salesRevenue.toLocaleString()} ({selectedBrandRow.ordersCount} orders) · Other: ৳{(selectedBrandRow.manualIncome + selectedBrandRow.preOrderOtherIncome).toLocaleString()}
              </p>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
              <span className="text-xs font-bold uppercase text-slate-500">Gross Profit (Rev - COGS)</span>
              <div className="text-2xl font-black font-mono text-blue-600 dark:text-blue-400 mt-1 tabular-nums">
                ৳{selectedBrandRow.grossProfit.toLocaleString()}
              </div>
              <p className="text-[11px] text-slate-500 mt-1">
                COGS: ৳{selectedBrandRow.cogs.toLocaleString()}
              </p>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
              <span className="text-xs font-bold uppercase text-slate-500">Profit Before Shared Cost</span>
              <div
                className={`text-2xl font-black font-mono mt-1 tabular-nums ${
                  selectedBrandRow.profitBeforeAllocation >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                ৳{selectedBrandRow.profitBeforeAllocation.toLocaleString()}
              </div>
              <p className="text-[11px] text-slate-500 mt-1">
                Direct Exp: ৳{selectedBrandRow.directExpenses.toLocaleString()} · Direct Loss: ৳{selectedBrandRow.directLosses.toLocaleString()}
              </p>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
              <span className="text-xs font-bold uppercase text-slate-500">
                {selectedBrandRow.kind === 'shared'
                  ? 'Residual Unallocated'
                  : 'Net Profit After Shared'}
              </span>
              <div
                className={`text-2xl font-black font-mono mt-1 tabular-nums ${
                  selectedBrandRow.netProfitAfterAllocation >= 0
                    ? 'text-indigo-600 dark:text-indigo-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                ৳{selectedBrandRow.netProfitAfterAllocation.toLocaleString()}
              </div>
              <p className="text-[11px] text-slate-500 mt-1">
                {selectedBrandRow.kind === 'shared'
                  ? `Allocated to brands: ৳${brandReport.consolidated.allocatedSharedTotal.toLocaleString()}`
                  : `Allocated Shared Cost: -৳${selectedBrandRow.allocatedSharedTotal.toLocaleString()}`}
              </p>
            </div>
          </div>

          {/* Balance Sheet Position for Selected Brand */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700">
              <div className="text-[11px] font-bold uppercase text-slate-500">Customer Due Recv.</div>
              <div className="text-lg font-black font-mono text-slate-900 dark:text-white mt-1 tabular-nums">
                ৳{selectedBrandRow.customerDueReceivables.toLocaleString()}
              </div>
            </div>
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700">
              <div className="text-[11px] font-bold uppercase text-slate-500">Customer Advances (Liability)</div>
              <div className="text-lg font-black font-mono text-amber-700 dark:text-amber-400 mt-1 tabular-nums">
                ৳{selectedBrandRow.customerAdvancesLiability.toLocaleString()}
              </div>
            </div>
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700">
              <div className="text-[11px] font-bold uppercase text-slate-500">Warehouse Inventory</div>
              <div className="text-lg font-black font-mono text-slate-900 dark:text-white mt-1 tabular-nums">
                ৳{selectedBrandRow.warehouseInventoryValue.toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-500 font-mono">
                {selectedBrandRow.warehouseStockUnits.toLocaleString()} units
              </div>
            </div>
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700">
              <div className="text-[11px] font-bold uppercase text-slate-500">In-Transit Stock</div>
              <div className="text-lg font-black font-mono text-blue-700 dark:text-blue-400 mt-1 tabular-nums">
                ৳{selectedBrandRow.inventoryInTransit.toLocaleString()}
              </div>
            </div>
          </div>

          {/* Allocated Shared Cost Breakdown for Selling Brand */}
          {selectedBrandRow.kind === 'selling' && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
              <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Layers size={16} className="text-indigo-500" />
                Allocated Shared Cost Breakdown (Report-Only)
              </h4>
              {selectedBrandRow.allocationBreakdown.length === 0 ? (
                <p className="text-xs text-slate-500 py-4 text-center">
                  No shared/parent costs recorded during {pnlPeriodLabel}.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <th className="py-2 pr-3">Category</th>
                        <th className="py-2 pr-3">Type</th>
                        <th className="py-2 pr-3">Rule Basis</th>
                        <th className="py-2 pr-3 text-right">Shared Pool (৳)</th>
                        <th className="py-2 pr-3 text-right">Brand Share %</th>
                        <th className="py-2 text-right">Allocated to {selectedBrandRow.code} (৳)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {selectedBrandRow.allocationBreakdown.map((item, idx) => (
                        <tr key={`${item.category}-${idx}`}>
                          <td className="py-2.5 pr-3 font-semibold text-slate-900 dark:text-white">
                            {item.category}
                          </td>
                          <td className="py-2.5 pr-3 capitalize text-slate-500">{item.sourceType}</td>
                          <td className="py-2.5 pr-3 uppercase font-mono text-[11px] text-indigo-600">
                            {item.basis}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums">
                            ৳{item.sharedTotal.toLocaleString()}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums">
                            {item.sharePct.toFixed(2)}%
                          </td>
                          <td className="py-2.5 text-right font-mono font-bold text-rose-600 tabular-nums">
                            -৳{item.allocatedAmount.toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* CONSOLIDATED VIEW (EXACT ORIGINAL NUMBERS + PER-BRAND P&L BREAKDOWN)     */}
      {/* ========================================================================= */}
      {viewMode === 'CONSOLIDATED' && (
        <>
          {/* 6 Key Metrics Grid (Exact Original Formulas) */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {/* Card 1: CASH IN HAND */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 flex items-center gap-2">
                    <Wallet size={16} />
                    ক্যাশ এ কত টাকা আছে (Cash in Hand)
                  </span>
                  <button
                    onClick={() => setShowSettingsModal(true)}
                    className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg cursor-pointer"
                    title="বেসলাইন সেটিংস"
                  >
                    <Sliders size={14} />
                  </button>
                </div>
                <div className="text-3xl font-black font-mono text-emerald-600 dark:text-emerald-400 tracking-tight tabular-nums">
                  ৳{totalCashInHand.toLocaleString()}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
                  ভিত্তি ক্যাশ: ৳{Number(baseline.baselineCash || 0).toLocaleString()}{' '}
                  {dueCashCollectedPostCutoff > 0 && `+ বকেয়া: ৳${dueCashCollectedPostCutoff.toLocaleString()}`}{' '}
                  {newOrdersCashIncome > 0 && `+ অর্ডার: ৳${newOrdersCashIncome.toLocaleString()}`}
                  {preOrderSummary.postCutoffCashDelta !== 0 &&
                    ` ${preOrderSummary.postCutoffCashDelta >= 0 ? '+' : '-'} প্রি-অর্ডার: ৳${Math.abs(preOrderSummary.postCutoffCashDelta).toLocaleString()}`}
                </p>
                {(preOrderSummary.customerAdvancesLiability > 0 || preOrderSummary.postingCount > 0) && (
                  <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px]">
                    <span className="text-amber-600 dark:text-amber-400 font-semibold">
                      Adv. Held: ৳{preOrderSummary.customerAdvancesLiability.toLocaleString()}
                    </span>
                    <span className="font-bold text-slate-800 dark:text-slate-200 font-mono">
                      Own Cash: ৳{ownCashInHand.toLocaleString()}
                    </span>
                  </div>
                )}
              </div>

              <div className="mt-5 pt-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2">
                <button
                  onClick={() => {
                    setCashActionType('cash_in');
                    setShowCashActionModal(true);
                  }}
                  className="flex-1 py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  <PlusCircle size={14} />
                  + ক্যাশ জমা (In)
                </button>
                <button
                  onClick={() => {
                    setCashActionType('cash_out');
                    setShowCashActionModal(true);
                  }}
                  className="flex-1 py-2 px-3 bg-slate-100 dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-rose-600 dark:text-rose-400 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  <MinusCircle size={14} />
                  - ক্যাশ খরচ (Out)
                </button>
              </div>
            </div>

            {/* Card 2: TOTAL INVESTMENT */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400 flex items-center gap-2">
                    <Briefcase size={16} />
                    আমাদের মোট বিনিয়োগ (Investment)
                  </span>
                </div>
                <div className="text-3xl font-black font-mono text-amber-600 dark:text-amber-400 tracking-tight tabular-nums">
                  ৳{totalInvestment.toLocaleString()}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2 leading-relaxed tabular-nums">
                  ভিত্তি বিনিয়োগ: ৳{effectiveBaselineInvestment.toLocaleString()}{' '}
                  {addedInvestmentsPostCutoff > 0 && `+ লেজার: ৳${addedInvestmentsPostCutoff.toLocaleString()}`}
                  {needsBaselineInvestmentMigration && (
                    <span className="block text-amber-600 dark:text-amber-400 font-semibold mt-0.5">
                      0 ledger entries — currently using legacy fallback (৳{effectiveBaselineInvestment.toLocaleString()})
                    </span>
                  )}
                </p>
              </div>

              <div className="mt-5 pt-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2">
                {needsBaselineInvestmentMigration && user?.role === 'superadmin' ? (
                  <button
                    type="button"
                    onClick={() => onSelectTab('investments')}
                    className="w-full py-2 px-3 bg-amber-500 hover:bg-amber-600 text-slate-950 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition"
                  >
                    <Briefcase size={14} />
                    Dry Run: Migrate ৳{effectiveBaselineInvestment.toLocaleString()} to Ledger →
                  </button>
                ) : (
                  <button
                    onClick={() => setShowInvestmentModal(true)}
                    className="w-full py-2 px-3 bg-gold-400 hover:bg-gold-500 text-slate-950 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition"
                  >
                    <PlusCircle size={14} />
                    + নতুন বিনিয়োগ যোগ করুন
                  </button>
                )}
              </div>
            </div>

            {/* Card 3: TODAY'S PROFIT */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400 flex items-center gap-2">
                    <TrendingUp size={16} />
                    আজকের লাভ (Today's Profit)
                  </span>
                </div>
                <div
                  className={`text-3xl font-black font-mono tracking-tight tabular-nums ${
                    todayNetProfit >= 0 ? 'text-blue-600 dark:text-blue-400' : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  ৳{todayNetProfit.toLocaleString()}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
                  আজ ডেলিভারি অর্ডার লাভ: ৳{todayGrossProfit.toLocaleString()} | খরচ: ৳{todayExpenses.toLocaleString()}
                </p>
              </div>

              <div className="mt-5 pt-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>আজকের সম্পন্ন অর্ডার:</span>
                <span className="font-bold text-slate-900 dark:text-white font-mono">
                  {todayDeliveredOrdersCount} টি
                </span>
              </div>
            </div>

            {/* Card 4: THIS MONTH'S PROFIT */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-400 flex items-center gap-2">
                    <Calendar size={16} />
                    চলতি মাসের লাভ (Month's Profit)
                  </span>
                </div>
                <div
                  className={`text-3xl font-black font-mono tracking-tight tabular-nums ${
                    monthNetProfit >= 0 ? 'text-indigo-600 dark:text-indigo-400' : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  ৳{monthNetProfit.toLocaleString()}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
                  মাসের গ্রস লাভ: ৳{monthGrossProfit.toLocaleString()} | খরচ: ৳{monthExpenses.toLocaleString()}
                </p>
              </div>

              <div className="mt-5 pt-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>মাসের সম্পন্ন অর্ডার:</span>
                <span className="font-bold text-slate-900 dark:text-white font-mono">
                  {monthDeliveredOrdersCount} টি
                </span>
              </div>
            </div>

            {/* Card 5: TODAY'S EXPENSE */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-bold uppercase tracking-wider text-rose-700 dark:text-rose-400 flex items-center gap-2">
                    <TrendingDown size={16} />
                    আজকের খরচ (Today's Expense)
                  </span>
                </div>
                <div className="text-3xl font-black font-mono text-rose-600 dark:text-rose-400 tracking-tight tabular-nums">
                  ৳{todayExpenses.toLocaleString()}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
                  আজকের নিবন্ধিত খরচ তালিকা
                </p>
              </div>

              <div className="mt-5 pt-3.5 border-t border-slate-100 dark:border-slate-800">
                <button
                  onClick={() => onSelectTab('expenses')}
                  className="w-full py-2 px-3 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  + খরচ এন্ট্রি দেখুন / যোগ করুন
                </button>
              </div>
            </div>

            {/* Card 6: THIS MONTH'S EXPENSE */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-bold uppercase tracking-wider text-purple-700 dark:text-purple-400 flex items-center gap-2">
                    <TrendingDown size={16} />
                    চলতি মাসের খরচ (Month's Expense)
                  </span>
                </div>
                <div className="text-3xl font-black font-mono text-purple-600 dark:text-purple-400 tracking-tight tabular-nums">
                  ৳{monthExpenses.toLocaleString()}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
                  চলতি মাসের সর্বমোট প্রাতিষ্ঠানিক ব্যয়
                </p>
              </div>

              <div className="mt-5 pt-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>মাসের মোট খরচ এন্ট্রি:</span>
                <span className="font-bold text-slate-900 dark:text-white font-mono">
                  {postCutoffExpenses.filter((e) => isCurrentMonth(e.date || e.createdAt)).length} টি
                </span>
              </div>
            </div>
          </div>

          {/* Per-Brand P&L Breakdown Table + Additivity Check */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <BarChart3 size={16} className="text-indigo-500" />
                  Per-Brand Profit &amp; Loss Breakdown ({pnlPeriodLabel})
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Every brand&apos;s Profit Before Shared &amp; Net Profit After Shared Allocation sums strictly to the Consolidated Net Operating Profit (৳{brandReport.consolidated.netProfit.toLocaleString()}).
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 font-mono font-bold">
                  Recon Check Diff: ৳{brandReport.consolidated.reconciliationDiff.toFixed(2)}
                </span>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-bold">
                    <th className="py-2.5 pr-3">Brand / Entity</th>
                    <th className="py-2.5 px-2 text-right">Revenue</th>
                    <th className="py-2.5 px-2 text-right">COGS</th>
                    <th className="py-2.5 px-2 text-right">Gross Profit</th>
                    <th className="py-2.5 px-2 text-right">Direct Exp+Loss</th>
                    <th className="py-2.5 px-2 text-right">Before Shared</th>
                    <th className="py-2.5 px-2 text-right">Alloc. Shared</th>
                    <th className="py-2.5 px-2 text-right">Net After Alloc.</th>
                    <th className="py-2.5 px-2 text-right">Due Recv.</th>
                    <th className="py-2.5 px-2 text-right">Adv. Liab.</th>
                    <th className="py-2.5 pl-2 text-right">Stock + Transit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {brandReport.brandRows.map((row) => (
                    <tr
                      key={row.code}
                      onClick={() => setViewMode(row.code)}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                    >
                      <td className="py-2.5 pr-3 font-bold text-slate-900 dark:text-white">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: row.accentColor }}
                          />
                          <span>
                            {row.label} ({row.code})
                          </span>
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        ৳{row.totalRevenue.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        ৳{row.cogs.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums font-semibold">
                        ৳{row.grossProfit.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-rose-600">
                        ৳{(row.directExpenses + row.directLosses).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums font-bold">
                        ৳{row.profitBeforeAllocation.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-amber-700 dark:text-amber-400">
                        {row.allocatedSharedTotal > 0 ? `-৳${row.allocatedSharedTotal.toLocaleString()}` : '৳0'}
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right font-mono tabular-nums font-black ${
                          row.netProfitAfterAllocation >= 0 ? 'text-emerald-600' : 'text-rose-600'
                        }`}
                      >
                        ৳{row.netProfitAfterAllocation.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        ৳{row.customerDueReceivables.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-amber-700">
                        ৳{row.customerAdvancesLiability.toLocaleString()}
                      </td>
                      <td className="py-2.5 pl-2 text-right font-mono tabular-nums">
                        ৳{(row.warehouseInventoryValue + row.inventoryInTransit).toLocaleString()}
                      </td>
                    </tr>
                  ))}

                  {/* Shared Overhead Pool Row */}
                  <tr
                    onClick={() => setViewMode(SHARED_ACCOUNTING_TAG)}
                    className="bg-slate-50/70 dark:bg-slate-800/30 hover:bg-slate-100 cursor-pointer"
                  >
                    <td className="py-2.5 pr-3 font-semibold text-slate-700 dark:text-slate-300">
                      Shared ({PARENT_COMPANY_NAME}) Pool
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                      ৳{brandReport.sharedRow.totalRevenue.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                      ৳{brandReport.sharedRow.cogs.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                      ৳{brandReport.sharedRow.grossProfit.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums text-rose-600">
                      ৳{(brandReport.sharedRow.directExpenses + brandReport.sharedRow.directLosses).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums text-rose-600">
                      ৳{brandReport.sharedRow.profitBeforeAllocation.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums text-emerald-700">
                      +৳{brandReport.consolidated.allocatedSharedTotal.toLocaleString()} allocated out
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums font-bold">
                      ৳{brandReport.sharedRow.netProfitAfterAllocation.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                      ৳{brandReport.sharedRow.customerDueReceivables.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                      ৳{brandReport.sharedRow.customerAdvancesLiability.toLocaleString()}
                    </td>
                    <td className="py-2.5 pl-2 text-right font-mono tabular-nums">
                      ৳{(brandReport.sharedRow.warehouseInventoryValue + brandReport.sharedRow.inventoryInTransit).toLocaleString()}
                    </td>
                  </tr>

                  {/* Unassigned Legacy Row (shown when non-zero) */}
                  {(brandReport.unassignedRow.totalRevenue !== 0 ||
                    brandReport.unassignedRow.directExpenses !== 0 ||
                    brandReport.unassignedRow.warehouseInventoryValue !== 0 ||
                    brandReport.unassignedRow.customerDueReceivables !== 0 ||
                    brandReport.unassignedRow.customerAdvancesLiability !== 0) && (
                    <tr
                      onClick={() => setViewMode(UNASSIGNED_LEGACY_TAG)}
                      className="bg-amber-50/50 dark:bg-amber-950/20 hover:bg-amber-50 cursor-pointer"
                    >
                      <td className="py-2.5 pr-3 font-bold text-amber-800 dark:text-amber-300">
                        Unassigned (Legacy / SAT)
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        ৳{brandReport.unassignedRow.totalRevenue.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        ৳{brandReport.unassignedRow.cogs.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        ৳{brandReport.unassignedRow.grossProfit.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-rose-600">
                        ৳{(brandReport.unassignedRow.directExpenses + brandReport.unassignedRow.directLosses).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums font-bold">
                        ৳{brandReport.unassignedRow.profitBeforeAllocation.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">৳0</td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums font-bold">
                        ৳{brandReport.unassignedRow.netProfitAfterAllocation.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        ৳{brandReport.unassignedRow.customerDueReceivables.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        ৳{brandReport.unassignedRow.customerAdvancesLiability.toLocaleString()}
                      </td>
                      <td className="py-2.5 pl-2 text-right font-mono tabular-nums">
                        ৳{(brandReport.unassignedRow.warehouseInventoryValue + brandReport.unassignedRow.inventoryInTransit).toLocaleString()}
                      </td>
                    </tr>
                  )}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-900 dark:border-slate-600 bg-slate-100/70 dark:bg-slate-800 font-black text-slate-900 dark:text-white">
                    <td className="py-3 pr-3">CONSOLIDATED TOTAL</td>
                    <td className="py-3 px-2 text-right font-mono tabular-nums">
                      ৳{brandReport.consolidated.totalRevenue.toLocaleString()}
                    </td>
                    <td className="py-3 px-2 text-right font-mono tabular-nums">
                      ৳{brandReport.consolidated.cogs.toLocaleString()}
                    </td>
                    <td className="py-3 px-2 text-right font-mono tabular-nums">
                      ৳{brandReport.consolidated.grossProfit.toLocaleString()}
                    </td>
                    <td className="py-3 px-2 text-right font-mono tabular-nums text-rose-600">
                      ৳{(brandReport.consolidated.totalExpenses + brandReport.consolidated.totalLosses).toLocaleString()}
                    </td>
                    <td className="py-3 px-2 text-right font-mono tabular-nums">
                      ৳{brandReport.consolidated.netProfitBeforeAllocation.toLocaleString()}
                    </td>
                    <td className="py-3 px-2 text-right font-mono tabular-nums text-slate-500">
                      ৳0 (netted)
                    </td>
                    <td
                      className={`py-3 px-2 text-right font-mono tabular-nums ${
                        brandReport.consolidated.netProfit >= 0 ? 'text-emerald-600' : 'text-rose-600'
                      }`}
                    >
                      ৳{brandReport.consolidated.netProfit.toLocaleString()}
                    </td>
                    <td className="py-3 px-2 text-right font-mono tabular-nums">
                      ৳{brandReport.consolidated.customerDueReceivables.toLocaleString()}
                    </td>
                    <td className="py-3 px-2 text-right font-mono tabular-nums">
                      ৳{brandReport.consolidated.customerAdvancesLiability.toLocaleString()}
                    </td>
                    <td className="py-3 pl-2 text-right font-mono tabular-nums">
                      ৳{(brandReport.consolidated.warehouseInventoryValue + brandReport.consolidated.inventoryInTransit).toLocaleString()}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Visual Revenue vs Net Profit Comparison Bar */}
            {brandReport.brandRows.length > 0 && (
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-3">
                {brandReport.brandRows.map((r) => {
                  const revPct = Math.round((Math.abs(r.totalRevenue) / maxChartAbs) * 100);
                  const netPct = Math.round((Math.abs(r.netProfitAfterAllocation) / maxChartAbs) * 100);
                  return (
                    <div
                      key={r.code}
                      className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-700 space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between font-bold">
                        <span>
                          {r.label} ({r.code})
                        </span>
                        <span className="font-mono text-slate-600 dark:text-slate-300">
                          Net After Shared:{' '}
                          <strong className={r.netProfitAfterAllocation >= 0 ? 'text-emerald-600' : 'text-rose-600'}>
                            ৳{r.netProfitAfterAllocation.toLocaleString()}
                          </strong>
                        </span>
                      </div>
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 text-[11px]">
                          <span className="w-16 text-slate-500">Revenue</span>
                          <div className="flex-1 h-2 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                            <div
                              className="h-full rounded-full"
                              style={{ width: `${revPct}%`, backgroundColor: r.accentColor || '#0F766E' }}
                            />
                          </div>
                          <span className="w-20 text-right font-mono tabular-nums">
                            ৳{r.totalRevenue.toLocaleString()}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-[11px]">
                          <span className="w-16 text-slate-500">Net P&amp;L</span>
                          <div className="flex-1 h-2 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                r.netProfitAfterAllocation >= 0 ? 'bg-emerald-500' : 'bg-rose-500'
                              }`}
                              style={{ width: `${netPct}%` }}
                            />
                          </div>
                          <span className="w-20 text-right font-mono tabular-nums">
                            ৳{r.netProfitAfterAllocation.toLocaleString()}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Pre-Order Financial Position Strip */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <ShoppingBag size={16} className="text-amber-500" />
                  Pre-Order Financial Position (প্রি-অর্ডার অ্যাকাউন্টিং)
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Customer advances remain a liability until converted to sale or refunded. Bank/MFS net flow:{' '}
                  {preOrderSummary.totalBankMfsDeltaAllTime >= 0 ? '+' : '-'}৳
                  {Math.abs(preOrderSummary.totalBankMfsDeltaAllTime).toLocaleString()}.
                </p>
              </div>
              <span className="text-[11px] font-mono font-bold text-slate-500 dark:text-slate-400">
                {preOrderSummary.postingCount} postings
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20">
                <div className="text-[10px] font-bold uppercase text-amber-700 dark:text-amber-400">
                  Customer Advances (Liability)
                </div>
                <div className="text-base font-black font-mono text-amber-700 dark:text-amber-300 mt-1 tabular-nums">
                  ৳{preOrderSummary.customerAdvancesLiability.toLocaleString()}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-blue-500/10 border border-blue-500/20">
                <div className="text-[10px] font-bold uppercase text-blue-700 dark:text-blue-400">
                  Inventory in Transit
                </div>
                <div className="text-base font-black font-mono text-blue-700 dark:text-blue-300 mt-1 tabular-nums">
                  ৳{preOrderSummary.inventoryInTransit.toLocaleString()}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/20">
                <div className="text-[10px] font-bold uppercase text-indigo-700 dark:text-indigo-400">
                  Pre-Order Inventory
                </div>
                <div className="text-base font-black font-mono text-indigo-700 dark:text-indigo-300 mt-1 tabular-nums">
                  ৳{preOrderSummary.preOrderInventoryValue.toLocaleString()}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
                <div className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400">
                  Other Income (Cancel Fee)
                </div>
                <div className="text-base font-black font-mono text-emerald-700 dark:text-emerald-300 mt-1 tabular-nums">
                  ৳{preOrderSummary.cancellationIncome.toLocaleString()}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-teal-500/10 border border-teal-500/20">
                <div className="text-[10px] font-bold uppercase text-teal-700 dark:text-teal-400">
                  Supplier Refunds Recv.
                </div>
                <div className="text-base font-black font-mono text-teal-700 dark:text-teal-300 mt-1 tabular-nums">
                  ৳{preOrderSummary.supplierRefundsReceivable.toLocaleString()}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20">
                <div className="text-[10px] font-bold uppercase text-rose-700 dark:text-rose-400">
                  Pre-Order Losses
                </div>
                <div className="text-base font-black font-mono text-rose-700 dark:text-rose-300 mt-1 tabular-nums">
                  ৳{preOrderSummary.cancelledLosses.toLocaleString()}
                </div>
              </div>
            </div>
          </div>

          {/* Two-Column Clean Reconciliation Statement Ledger */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left 7 Cols: Recent Cash Transactions Table */}
            <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <History size={18} className="text-gold-500" />
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    সাম্প্রতিক ক্যাশ লেনদেন (Recent Cash Records)
                  </h3>
                </div>
                <span className="text-xs font-mono font-bold text-slate-500 dark:text-slate-400">
                  {postCutoffCashTxns.length} records
                </span>
              </div>

              {postCutoffCashTxns.length === 0 ? (
                <div className="text-center py-10 bg-slate-50 dark:bg-slate-800/40 rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
                  <Wallet size={32} className="mx-auto text-slate-400 mb-2" />
                  <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                    বেসলাইন রিসেটের পর নতুন কোনো ম্যানুয়াল ক্যাশ লেনদেন রেকর্ড করা হয়নি।
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold">
                        <th className="pb-3 pl-2">তারিখ</th>
                        <th className="pb-3">ধরন</th>
                        <th className="pb-3">বিবরণ</th>
                        <th className="pb-3 text-right">পরিমাণ</th>
                        <th className="pb-3 text-center">অ্যাকশন</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {postCutoffCashTxns.slice(0, 8).map((txn) => (
                        <tr key={txn.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-3 pl-2 font-mono text-slate-600 dark:text-slate-400">
                            {txn.date || new Date(txn.timestamp).toLocaleDateString()}
                          </td>
                          <td className="py-3">
                            <span
                              className={`px-2 py-0.5 text-[10px] font-bold rounded-full ${
                                txn.type === 'cash_in' || txn.type === 'deposit'
                                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                                  : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {txn.type === 'cash_in' || txn.type === 'deposit' ? 'ক্যাশ জমা' : 'ক্যাশ খরচ'}
                            </span>
                          </td>
                          <td className="py-3 font-medium text-slate-800 dark:text-slate-200">{txn.reason}</td>
                          <td className="py-3 text-right font-bold tabular-nums">
                            <span
                              className={
                                txn.type === 'cash_in' || txn.type === 'deposit'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }
                            >
                              {txn.type === 'cash_in' || txn.type === 'deposit' ? '+' : '-'}৳
                              {(Number(txn.amount) || 0).toLocaleString()}
                            </span>
                          </td>
                          <td className="py-3 text-center">
                            <button
                              onClick={async () => {
                                const ok = await dialog.confirm({
                                  title: 'ক্যাশ লেনদেন মুছুন',
                                  message: 'এই ক্যাশ লেনদেনটি মুছে ফেলতে চান?',
                                  confirmLabel: 'মুছুন',
                                  variant: 'danger',
                                });
                                if (ok) {
                                  await deleteCashTransaction(txn.id);
                                  setCashTxns((prev) => prev.filter((c) => c.id !== txn.id));
                                }
                              }}
                              className="text-rose-500 hover:text-rose-700 text-xs font-semibold cursor-pointer"
                            >
                              মুছুন
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Right 5 Cols: Net Reconciliation Statement Summary */}
            <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white mb-4 flex items-center gap-2">
                  <ShieldCheck size={18} className="text-gold-500" />
                  ক্যাশ রিকনসিলিয়েশন স্টেটমেন্ট (Cash Statement)
                </h3>

                <div className="space-y-3 text-xs">
                  <div className="flex justify-between py-2 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-slate-600 dark:text-slate-400">ভিত্তি ক্যাশ (Baseline Starting Cash)</span>
                    <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                      ৳{(Number(baseline.baselineCash) || 0).toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-slate-600 dark:text-slate-400">বকেয়া আদায় (Due Collections)</span>
                    <span className="font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                      + ৳{dueCashCollectedPostCutoff.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-slate-600 dark:text-slate-400">নতুন অর্ডার ক্যাশ (New Order Cash)</span>
                    <span className="font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                      + ৳{newOrdersCashIncome.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-slate-600 dark:text-slate-400">ক্যাশ ব্যয়/উত্তোলন (Cash Out &amp; Exp)</span>
                    <span className="font-bold text-rose-600 dark:text-rose-400 tabular-nums">
                      - ৳{(cashOutPostCutoff + cashExpensesPostCutoff + cashPurchasesPostCutoff).toLocaleString()}
                    </span>
                  </div>
                  {preOrderSummary.postCutoffCashDelta !== 0 && (
                    <div className="flex justify-between py-2 border-b border-slate-100 dark:border-slate-800">
                      <span className="text-slate-600 dark:text-slate-400">
                        প্রি-অর্ডার নিট ক্যাশ (Pre-Order Cash Flow)
                      </span>
                      <span
                        className={`font-bold tabular-nums ${
                          preOrderSummary.postCutoffCashDelta >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {preOrderSummary.postCutoffCashDelta >= 0 ? '+ ' : '- '}৳
                        {Math.abs(preOrderSummary.postCutoffCashDelta).toLocaleString()}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between py-3 bg-emerald-500/10 border border-emerald-500/20 px-4 rounded-xl text-sm font-black">
                    <span className="text-emerald-700 dark:text-emerald-400">Total Cash in Hand (মোট ক্যাশ)</span>
                    <span className="text-emerald-700 dark:text-emerald-400 tabular-nums">
                      ৳{totalCashInHand.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-amber-700 dark:text-amber-400 font-semibold">
                      - Customer Advances held (Liability)
                    </span>
                    <span className="font-bold text-amber-700 dark:text-amber-400 tabular-nums">
                      - ৳{preOrderSummary.customerAdvancesLiability.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2.5 bg-slate-100 dark:bg-slate-800 px-4 rounded-xl text-sm font-black">
                    <span className="text-slate-900 dark:text-white">= Own Cash (নিজস্ব ক্যাশ)</span>
                    <span className="text-slate-900 dark:text-white tabular-nums">
                      ৳{ownCashInHand.toLocaleString()}
                    </span>
                  </div>
                </div>
              </div>

              <div className="mt-6 pt-4 border-t border-slate-100 dark:border-slate-800">
                <p className="text-[11px] text-slate-400 text-center">
                  কাট-অফ তারিখ: {baseline.cutoffDate || 'N/A'} (পরবর্তী সকল হিসাব লাইভ আপডেট হয়)
                </p>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Modals for Settings & Cash Action */}
      {showSettingsModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                বেসলাইন সেটিং রিসেট (Baseline Settings)
              </h3>
              <button onClick={() => setShowSettingsModal(false)} className="text-slate-400 hover:text-slate-600">
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleSaveBaseline} className="space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  ভিত্তি ক্যাশ (BDT)
                </label>
                <input
                  type="number"
                  value={settingsForm.baselineCash}
                  onChange={(e) => setSettingsForm({ ...settingsForm, baselineCash: Number(e.target.value) })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none"
                  required
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  ভিত্তি বিনিয়োগ (BDT)
                </label>
                <input
                  type="number"
                  value={settingsForm.baselineInvestment}
                  onChange={(e) => setSettingsForm({ ...settingsForm, baselineInvestment: Number(e.target.value) })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none"
                  required
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">কাট-অফ তারিখ</label>
                <input
                  type="date"
                  value={settingsForm.cutoffDate}
                  onChange={(e) => setSettingsForm({ ...settingsForm, cutoffDate: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none"
                  required
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowSettingsModal(false)}
                  className="px-4 py-2 rounded-xl font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 rounded-xl font-bold bg-gold-400 hover:bg-gold-500 text-slate-950"
                >
                  {isSubmitting ? 'সেভ হচ্ছে...' : 'সেভ করুন'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Cash Action Modal */}
      {showCashActionModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {cashActionType === 'cash_in'
                  ? 'ক্যাশ জমা ইনপুট (+ Cash In)'
                  : 'ক্যাশ খরচ/উত্তোলন (- Cash Out)'}
              </h3>
              <button onClick={() => setShowCashActionModal(false)} className="text-slate-400 hover:text-slate-600">
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleAddCashTxn} className="space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  টাকার পরিমাণ (BDT)
                </label>
                <input
                  type="number"
                  placeholder="যেমন: 500"
                  value={cashForm.amount}
                  onChange={(e) => setCashForm({ ...cashForm, amount: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none"
                  required
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">কারণ / বিবরণ</label>
                <input
                  type="text"
                  placeholder="যেমন: খুচরা খরচের জন্য ক্যাশ উত্তোলন"
                  value={cashForm.reason}
                  onChange={(e) => setCashForm({ ...cashForm, reason: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none"
                  required
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCashActionModal(false)}
                  className="px-4 py-2 rounded-xl font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 rounded-xl font-bold bg-gold-400 hover:bg-gold-500 text-slate-950"
                >
                  {isSubmitting ? 'প্রসেস হচ্ছে...' : 'জমা দিন'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Investment Modal */}
      {showInvestmentModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                নতুন মূলধন বিনিয়োগ (+ Investment)
              </h3>
              <button onClick={() => setShowInvestmentModal(false)} className="text-slate-400 hover:text-slate-600">
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleAddInvestment} className="space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  বিনিয়োগের পরিমাণ (BDT)
                </label>
                <input
                  type="number"
                  placeholder="যেমন: 10000"
                  value={invForm.amount}
                  onChange={(e) => setInvForm({ ...invForm, amount: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none"
                  required
                />
              </div>
              <AccountingBrandSelect
                value={invForm.subBrand}
                onChange={(val) => setInvForm({ ...invForm, subBrand: val })}
                subBrands={subBrands}
                companySettings={companySettings}
                label="ব্র্যান্ড / খাত (Brand) *"
              />
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">নোট / বিবরণ</label>
                <input
                  type="text"
                  value={invForm.note}
                  onChange={(e) => setInvForm({ ...invForm, note: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowInvestmentModal(false)}
                  className="px-4 py-2 rounded-xl font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 rounded-xl font-bold bg-gold-400 hover:bg-gold-500 text-slate-950"
                >
                  {isSubmitting ? 'প্রসেস হচ্ছে...' : 'যোগ করুন'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk Legacy Brand Tagging Modal */}
      <LegacyBrandTaggingModal
        isOpen={showBulkTagModal}
        onClose={() => setShowBulkTagModal(false)}
        user={user}
        subBrands={subBrands}
        companySettings={companySettings}
        onCompleted={() => {
          void loadAccountingOverview();
        }}
      />
    </div>
  );
};
