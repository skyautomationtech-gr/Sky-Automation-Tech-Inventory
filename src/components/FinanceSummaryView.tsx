import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  ComposedChart,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRightLeft,
  ArrowUpRight,
  Box,
  Calculator,
  Calendar,
  CheckCircle2,
  ChevronRight,
  CreditCard,
  DollarSign,
  HelpCircle,
  Info,
  Landmark,
  Layers,
  Minus,
  Package,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  TrendingDown,
  TrendingUp,
  Truck,
  Wallet,
  X,
} from 'lucide-react';
import type {
  AccountingAllocationSettings,
  CompanySettings,
  FinanceCashPositionSummary,
  FinanceDailyRecord,
  FinancePeriodMetricSet,
  FinancePreOrderSourcingSummary,
  FinanceSummaryPeriodTab,
  FinanceVerificationResult,
  Product,
  SubBrand,
  UserProfile,
} from '../types';
import {
  formatDhakaDisplayDate,
  formatDhakaRangeLabel,
  getDhakaDayEndMs,
  getDhakaDayStartMs,
  getDhakaIsoDate,
  getDhakaLastMonthRange,
  getDhakaLastWeekRange,
  getDhakaMonthRange,
  getDhakaWeekdayLabel,
  getDhakaWeekRange,
  getPreviousEqualDhakaRange,
  normalizeWeekStartDay,
} from '../utils/dhakaDate';
import { getSellingSubBrands } from '../utils/subBrands';
import {
  computeInventoryNowSummary,
  computeMetricDelta,
  rollupFinanceDailyPeriod,
} from '../utils/financeSummaryCalc';
import {
  fetchFinanceMetricDrilldown,
  fetchFinancePointInTimeState,
  getFinanceDailyRange,
  invalidateFinanceSummaryCaches,
  rebuildAllFinanceDaily,
  recordTodayCashSnapshotIfMissing,
  runFinanceMonthVerification,
  syncFinanceDailyForDates,
  type FinanceDrilldownMetric,
} from '../firebase/financeSummary';
import { isFeatureEnabled, isSafeModeActive, useQuotaGuardConfig } from '../firebase/quotaGuardConfig';
import { useLowDataMode } from '../firebase/lowDataMode';

interface FinanceSummaryViewProps {
  user: UserProfile;
  products: Product[];
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
  globalBrandFilter?: string;
}

const CHART_COLORS = ['#0d9488', '#d97706', '#2563eb', '#e11d48', '#7c3aed', '#059669', '#475569'];

const formatBdt = (value: number): string => {
  const num = Number.isFinite(value) ? value : 0;
  const abs = Math.abs(num);
  const formatted = abs.toLocaleString('en-BD', {
    minimumFractionDigits: abs % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return num < 0 ? `-৳${formatted}` : `৳${formatted}`;
};

const formatCompactBdt = (value: number): string => {
  const num = Number.isFinite(value) ? value : 0;
  const abs = Math.abs(num);
  const sign = num < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}৳${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 100_000) return `${sign}৳${(abs / 1_000).toFixed(0)}k`;
  return formatBdt(num);
};

interface CardHelpPopoverProps {
  title: string;
  formula: string;
  source: string;
}

const CardHelpButton: React.FC<CardHelpPopoverProps> = ({ title, formula, source }) => {
  const [open, setOpen] = useState(false);

  return (
    <div
      className="relative"
      onClick={(e) => e.stopPropagation()}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        title="How it is calculated"
        aria-label={`How ${title} is calculated`}
        className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
      >
        <HelpCircle size={14} />
      </button>
      {open && (
        <div
          className="absolute right-0 top-7 z-30 w-64 rounded-xl bg-slate-900 dark:bg-slate-950 text-white p-3 shadow-xl border border-slate-700 text-[11px] leading-relaxed pointer-events-auto"
          onClick={(e) => e.stopPropagation()}
        >
          <p className="font-bold text-amber-300 mb-1">{title} — Formula</p>
          <p className="text-slate-100 font-medium mb-1.5">{formula}</p>
          <p className="text-[10px] text-slate-400 border-t border-slate-800 pt-1.5">
            Source: {source}
          </p>
        </div>
      )}
    </div>
  );
};

const DeltaBadge: React.FC<{
  current: number;
  previous: number;
  invertGood?: boolean;
  label?: string;
}> = ({ current, previous, invertGood = false, label = 'vs prev' }) => {
  const d = computeMetricDelta(current, previous);
  if (d.direction === 'flat') {
    return (
      <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
        <Minus size={11} /> 0% {label}
      </span>
    );
  }
  const isUp = d.direction === 'up';
  const isPositiveOutcome = invertGood ? !isUp : isUp;
  const colorCls = isPositiveOutcome
    ? 'text-emerald-600 dark:text-emerald-400'
    : 'text-rose-600 dark:text-rose-400';

  return (
    <span className={`inline-flex items-center gap-0.5 text-[11px] font-bold tabular-nums ${colorCls}`}>
      {isUp ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
      {d.pct !== null ? `${Math.abs(d.pct)}%` : formatCompactBdt(Math.abs(d.diff))} {label}
    </span>
  );
};

export default function FinanceSummaryView({
  user,
  products,
  subBrands = [],
  companySettings,
  globalBrandFilter = 'ALL',
}: FinanceSummaryViewProps) {
  const isSuperAdmin = user?.role === 'superadmin' || (user?.role as string) === 'super_admin';
  const weekStartDay = useMemo(
    () => normalizeWeekStartDay(companySettings?.weekStartDay),
    [companySettings?.weekStartDay]
  );

  const sellingBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: false, companySettings }),
    [subBrands, companySettings]
  );

  const todayIso = useMemo(() => getDhakaIsoDate(), []);
  const todayRange = useMemo(() => ({ startIso: todayIso, endIso: todayIso }), [todayIso]);
  const thisWeekRange = useMemo(() => getDhakaWeekRange(new Date(), weekStartDay), [weekStartDay]);
  const thisMonthRange = useMemo(() => getDhakaMonthRange(new Date()), []);
  const prevWeekRange = useMemo(
    () => getDhakaLastWeekRange(new Date(), weekStartDay),
    [weekStartDay]
  );
  const prevMonthRange = useMemo(() => getDhakaLastMonthRange(new Date()), []);

  const [periodTab, setPeriodTab] = useState<FinanceSummaryPeriodTab>('this_month');
  const [customStartIso, setCustomStartIso] = useState<string>(thisMonthRange.startIso);
  const [customEndIso, setCustomEndIso] = useState<string>(thisMonthRange.endIso);
  const [brandFilter, setBrandFilter] = useState<string>(
    globalBrandFilter && globalBrandFilter !== 'ALL' ? globalBrandFilter : 'ALL'
  );

  useEffect(() => {
    if (globalBrandFilter && globalBrandFilter !== 'ALL') {
      setBrandFilter(globalBrandFilter);
    } else {
      setBrandFilter('ALL');
    }
  }, [globalBrandFilter]);

  const activeRange = useMemo(() => {
    if (periodTab === 'today') return todayRange;
    if (periodTab === 'this_week') return thisWeekRange;
    if (periodTab === 'this_month') return thisMonthRange;
    const s = customStartIso && customStartIso <= (customEndIso || customStartIso) ? customStartIso : customEndIso || todayIso;
    const e = customEndIso && customEndIso >= s ? customEndIso : s;
    return { startIso: s, endIso: e };
  }, [periodTab, todayRange, thisWeekRange, thisMonthRange, customStartIso, customEndIso, todayIso]);

  const prevEqualRange = useMemo(() => {
    if (periodTab === 'this_week') return prevWeekRange;
    if (periodTab === 'this_month') {
      // Compare to same number of elapsed days or full prev month: use previous equal range for strict fairness
      return getPreviousEqualDhakaRange(activeRange.startIso, activeRange.endIso);
    }
    return getPreviousEqualDhakaRange(activeRange.startIso, activeRange.endIso);
  }, [periodTab, prevWeekRange, activeRange]);

  const [loading, setLoading] = useState(true);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [dailyRecords, setDailyRecords] = useState<FinanceDailyRecord[]>([]);
  const [allocationSettings, setAllocationSettings] = useState<AccountingAllocationSettings | null>(
    null
  );
  const [cashPosition, setCashPosition] = useState<FinanceCashPositionSummary | null>(null);
  const [preOrderSourcing, setPreOrderSourcing] = useState<FinancePreOrderSourcingSummary | null>(
    null
  );

  // Drilldown Drawer State
  const [activeDrilldown, setActiveDrilldown] = useState<FinanceDrilldownMetric | null>(null);
  const [drilldownLoading, setDrilldownLoading] = useState(false);
  const [drilldownData, setDrilldownData] = useState<Awaited<
    ReturnType<typeof fetchFinanceMetricDrilldown>
  > | null>(null);

  // Super Admin Rebuild & Verify state
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [rebuildResult, setRebuildResult] = useState<Awaited<
    ReturnType<typeof rebuildAllFinanceDaily>
  > | null>(null);

  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<FinanceVerificationResult | null>(null);
  const [showVerifyPanel, setShowVerifyPanel] = useState(false);

  const quotaGuard = useQuotaGuardConfig();
  const lowDataMode = useLowDataMode();
  const sellingBrandsRef = React.useRef(sellingBrands);
  sellingBrandsRef.current = sellingBrands;
  const companySettingsRef = React.useRef(companySettings);
  companySettingsRef.current = companySettings;
  const autoSyncedTodayRef = React.useRef(false);

  // Fetch bounded daily summaries + point-in-time state (uses 60s cache on range switches; forceRefresh bypasses cache)
  const loadSummaryData = useCallback(async (force = false) => {
    setLoading(true);
    setErrorMsg('');
    try {
      const candidateStarts = [
        activeRange.startIso,
        prevEqualRange.startIso,
        todayRange.startIso,
        thisWeekRange.startIso,
        thisMonthRange.startIso,
      ].filter(Boolean);
      const candidateEnds = [
        activeRange.endIso,
        prevEqualRange.endIso,
        todayRange.endIso,
        thisWeekRange.endIso,
        thisMonthRange.endIso,
      ].filter(Boolean);

      const minIso = candidateStarts.sort()[0] || todayIso;
      const maxIso = candidateEnds.sort().slice(-1)[0] || todayIso;

      const startMs = getDhakaDayStartMs(activeRange.startIso);
      const endMs = getDhakaDayEndMs(activeRange.endIso);

      const [recordsRaw, pointInTime] = await Promise.all([
        getFinanceDailyRange(minIso, maxIso, force),
        fetchFinancePointInTimeState({
          startMs,
          endMs,
          brandFilter,
          sellingBrands: sellingBrandsRef.current,
          companySettings: companySettingsRef.current,
          forceRefresh: force,
        }),
      ]);

      // Auto-sync Today at most once per view session ONLY when summaries kill switch is enabled & not in Safe/LowData mode
      let records = recordsRaw;
      const autoSyncAllowed = isFeatureEnabled('summaries') && !isSafeModeActive() && !lowDataMode;
      const todayRecords = records.filter((r) => r.date === todayIso);
      const latestSummaryTs = todayRecords.reduce(
        (m, r) => Math.max(m, Number(r.updatedAt) || 0),
        0
      );
      if (
        autoSyncAllowed &&
        !autoSyncedTodayRef.current &&
        (todayRecords.length === 0 ||
          (pointInTime.lastTodayOrderTs > 0 && pointInTime.lastTodayOrderTs > latestSummaryTs + 1500))
      ) {
        autoSyncedTodayRef.current = true;
        try {
          await syncFinanceDailyForDates([todayIso]);
          records = await getFinanceDailyRange(minIso, maxIso, true);
        } catch {
          // Non-fatal fallback
        }
      }

      setDailyRecords(records);
      setAllocationSettings(pointInTime.allocationSettings);
      setCashPosition(pointInTime.cashPosition);
      setPreOrderSourcing(pointInTime.preOrderSourcing);

      // Record consolidated opening/closing cash snapshot only when summaries enabled & values changed
      if (brandFilter === 'ALL' && autoSyncAllowed) {
        const consolidatedTodayRollup = rollupFinanceDailyPeriod({
          records,
          startIso: todayIso,
          endIso: todayIso,
          brandFilter: 'ALL',
          sellingBrands: sellingBrandsRef.current,
          companySettings: companySettingsRef.current,
          allocationSettings: pointInTime.allocationSettings,
        });
        const closing = pointInTime.cashPosition.totalCashInHand;
        const openingApprox =
          Math.round(
            (closing - consolidatedTodayRollup.cashInflow + consolidatedTodayRollup.cashOutflow) *
              100
          ) / 100;
        void recordTodayCashSnapshotIfMissing({
          dateIso: todayIso,
          openingCash: openingApprox,
          cashInflows: consolidatedTodayRollup.cashInflow,
          cashOutflows: consolidatedTodayRollup.cashOutflow,
          closingCash: closing,
          actorName: user?.name || user?.email,
        });
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load Finance Summary.');
    } finally {
      setLoading(false);
    }
  }, [
    activeRange.startIso,
    activeRange.endIso,
    prevEqualRange.startIso,
    prevEqualRange.endIso,
    todayRange.startIso,
    todayRange.endIso,
    thisWeekRange.startIso,
    thisWeekRange.endIso,
    thisMonthRange.startIso,
    thisMonthRange.endIso,
    todayIso,
    brandFilter,
    user?.name,
    user?.email,
    lowDataMode,
  ]);

  useEffect(() => {
    void loadSummaryData(refreshNonce > 0);
  }, [loadSummaryData, refreshNonce, quotaGuard.safeMode]);

  // Period Metric Rollups
  const activeMetrics: FinancePeriodMetricSet = useMemo(
    () =>
      rollupFinanceDailyPeriod({
        records: dailyRecords,
        startIso: activeRange.startIso,
        endIso: activeRange.endIso,
        brandFilter,
        sellingBrands,
        companySettings,
        allocationSettings,
      }),
    [dailyRecords, activeRange, brandFilter, sellingBrands, companySettings, allocationSettings]
  );

  const prevMetrics: FinancePeriodMetricSet = useMemo(
    () =>
      rollupFinanceDailyPeriod({
        records: dailyRecords,
        startIso: prevEqualRange.startIso,
        endIso: prevEqualRange.endIso,
        brandFilter,
        sellingBrands,
        companySettings,
        allocationSettings,
      }),
    [dailyRecords, prevEqualRange, brandFilter, sellingBrands, companySettings, allocationSettings]
  );

  const todayMetrics = useMemo(
    () =>
      rollupFinanceDailyPeriod({
        records: dailyRecords,
        startIso: todayRange.startIso,
        endIso: todayRange.endIso,
        brandFilter,
        sellingBrands,
        companySettings,
        allocationSettings,
      }),
    [dailyRecords, todayRange, brandFilter, sellingBrands, companySettings, allocationSettings]
  );

  const weekMetrics = useMemo(
    () =>
      rollupFinanceDailyPeriod({
        records: dailyRecords,
        startIso: thisWeekRange.startIso,
        endIso: thisWeekRange.endIso,
        brandFilter,
        sellingBrands,
        companySettings,
        allocationSettings,
      }),
    [dailyRecords, thisWeekRange, brandFilter, sellingBrands, companySettings, allocationSettings]
  );

  const monthMetrics = useMemo(
    () =>
      rollupFinanceDailyPeriod({
        records: dailyRecords,
        startIso: thisMonthRange.startIso,
        endIso: thisMonthRange.endIso,
        brandFilter,
        sellingBrands,
        companySettings,
        allocationSettings,
      }),
    [dailyRecords, thisMonthRange, brandFilter, sellingBrands, companySettings, allocationSettings]
  );

  // Inventory Valuation ("As of now", strictly cost price, excludes archived & pending/rejected)
  const inventoryNow = useMemo(
    () =>
      computeInventoryNowSummary({
        products,
        brandFilter,
        sellingBrands,
        companySettings,
      }),
    [products, brandFilter, sellingBrands, companySettings]
  );

  const handleOpenDrilldown = async (metric: FinanceDrilldownMetric) => {
    setActiveDrilldown(metric);
    if (metric === 'inventory' || metric === 'cash') {
      setDrilldownData(null);
      setDrilldownLoading(false);
      return;
    }
    setDrilldownLoading(true);
    try {
      const data = await fetchFinanceMetricDrilldown({
        metric,
        startIso: activeRange.startIso,
        endIso: activeRange.endIso,
      });
      setDrilldownData(data);
    } catch {
      setDrilldownData(null);
    } finally {
      setDrilldownLoading(false);
    }
  };

  const handleShortcutPrevWeek = () => {
    setCustomStartIso(prevWeekRange.startIso);
    setCustomEndIso(prevWeekRange.endIso);
    setPeriodTab('custom');
  };

  const handleShortcutPrevMonth = () => {
    setCustomStartIso(prevMonthRange.startIso);
    setCustomEndIso(prevMonthRange.endIso);
    setPeriodTab('custom');
  };

  const handleRebuildSummaries = async () => {
    if (!isSuperAdmin || rebuilding) return;
    setRebuilding(true);
    setConfirmRebuild(false);
    setErrorMsg('');
    try {
      const res = await rebuildAllFinanceDaily();
      setRebuildResult(res);
      setRefreshNonce((n) => n + 1);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to rebuild finance daily summaries.');
    } finally {
      setRebuilding(false);
    }
  };

  const handleRunVerify = async () => {
    if (!isSuperAdmin || verifying) return;
    setVerifying(true);
    setShowVerifyPanel(true);
    setErrorMsg('');
    try {
      const monthConsolidatedSummaries = dailyRecords.filter(
        (r) => r.date >= thisMonthRange.startIso && r.date <= thisMonthRange.endIso
      );
      const consolidatedActive = rollupFinanceDailyPeriod({
        records: dailyRecords,
        startIso: activeRange.startIso,
        endIso: activeRange.endIso,
        brandFilter: 'ALL',
        sellingBrands,
        companySettings,
        allocationSettings,
      });
      // Always compare consolidated overview cash for accurate integrity verification
      const pitConsolidated =
        brandFilter === 'ALL' && cashPosition
          ? cashPosition
          : (
              await fetchFinancePointInTimeState({
                startMs: getDhakaDayStartMs(activeRange.startIso),
                endMs: getDhakaDayEndMs(activeRange.endIso),
                brandFilter: 'ALL',
                sellingBrands,
                companySettings,
              })
            ).cashPosition;

      const res = await runFinanceMonthVerification({
        displayedSummaries: monthConsolidatedSummaries,
        products,
        sellingBrands,
        companySettings,
        cashPositionActual: pitConsolidated,
        periodStartIso: activeRange.startIso,
        periodEndIso: activeRange.endIso,
        periodInflows: consolidatedActive.cashInflow,
        periodOutflows: consolidatedActive.cashOutflow,
      });
      setVerifyResult(res);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  const activeBrandLabel = useMemo(() => {
    if (!brandFilter || brandFilter === 'ALL') return 'Consolidated (All Brands)';
    const matched = sellingBrands.find((b) => b.shortCode === brandFilter);
    return matched ? `${matched.name} (${matched.shortCode})` : brandFilter;
  }, [brandFilter, sellingBrands]);

  const expenseTopCategories = activeMetrics.expensesByCategory.slice(0, 6);
  const stockCategoryChartData = inventoryNow.byCategory.slice(0, 7);

  return (
    <div className="space-y-5 pb-10">
      {/* Header & Controls Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-teal-600 text-white flex items-center justify-center shrink-0">
                <Calculator size={17} />
              </div>
              <div>
                <h1 className="text-lg sm:text-xl font-black text-slate-900 dark:text-white tracking-tight">
                  Finance Summary
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {activeBrandLabel} • Asia/Dhaka (UTC+6) • Week starts {getDhakaWeekdayLabel(weekStartDay)}
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Brand Filter */}
            <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1.5">
              <Layers size={13} className="text-slate-500 shrink-0" />
              <select
                value={brandFilter}
                onChange={(e) => setBrandFilter(e.target.value)}
                aria-label="Filter by brand"
                className="bg-transparent text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-hidden cursor-pointer"
              >
                <option value="ALL">Consolidated (All Selling Brands + Shared)</option>
                {sellingBrands.map((b) => (
                  <option key={b.shortCode} value={b.shortCode}>
                    {b.name} ({b.shortCode})
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => {
                invalidateFinanceSummaryCaches();
                setRefreshNonce((n) => n + 1);
              }}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/70 transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
              Refresh
            </button>

            {isSuperAdmin && (
              <>
                <button
                  type="button"
                  onClick={handleRunVerify}
                  disabled={verifying}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/40 text-xs font-bold text-teal-800 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-900/50 transition cursor-pointer disabled:opacity-50"
                >
                  <ShieldCheck size={13} />
                  {verifying ? 'Verifying...' : 'Verify'}
                </button>

                <button
                  type="button"
                  onClick={() => setConfirmRebuild(true)}
                  disabled={rebuilding}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-bold hover:opacity-90 transition cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw size={13} className={rebuilding ? 'animate-spin' : ''} />
                  {rebuilding ? 'Rebuilding...' : 'Rebuild Summaries'}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Period Tabs + Shortcuts + Exact Date Range */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'today', label: 'Today' },
                { id: 'this_week', label: 'This Week' },
                { id: 'this_month', label: 'This Month' },
                { id: 'custom', label: 'Custom Range' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setPeriodTab(t.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                  periodTab === t.id
                    ? 'bg-slate-900 dark:bg-teal-600 text-white shadow-2xs'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {t.label}
              </button>
            ))}

            <span className="h-4 w-px bg-slate-200 dark:bg-slate-700 mx-1 hidden sm:inline-block" />

            <button
              type="button"
              onClick={handleShortcutPrevWeek}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer"
            >
              Previous Week
            </button>
            <button
              type="button"
              onClick={handleShortcutPrevMonth}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer"
            >
              Previous Month
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {periodTab === 'custom' && (
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  value={customStartIso}
                  max={todayIso}
                  onChange={(e) => setCustomStartIso(e.target.value)}
                  className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-mono font-semibold text-slate-800 dark:text-slate-100"
                />
                <span className="text-xs text-slate-400">to</span>
                <input
                  type="date"
                  value={customEndIso}
                  max={todayIso}
                  onChange={(e) => setCustomEndIso(e.target.value)}
                  className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-mono font-semibold text-slate-800 dark:text-slate-100"
                />
              </div>
            )}
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700 px-3 py-1.5 rounded-xl tabular-nums">
              <Calendar size={13} className="text-teal-600 dark:text-teal-400" />
              <span>{formatDhakaRangeLabel(activeRange.startIso, activeRange.endIso)}</span>
              <span className="text-[11px] font-normal text-slate-400 ml-1">
                (vs {formatDhakaRangeLabel(prevEqualRange.startIso, prevEqualRange.endIso)})
              </span>
            </div>
          </div>
        </div>

        {/* Confirm Rebuild Banner */}
        {confirmRebuild && isSuperAdmin && (
          <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
              <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Rebuild All Daily Finance Summaries?</p>
                <p className="text-[11px] opacity-90 mt-0.5">
                  Scans orders, expenses, incomes, stock logs, purchases, losses, and Pre-Orders once to regenerate every daily summary document and show exact before/after diffs.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmRebuild(false)}
                className="px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 text-xs font-bold text-amber-900 dark:text-amber-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRebuildSummaries}
                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer"
              >
                Confirm Rebuild
              </button>
            </div>
          </div>
        )}

        {/* Rebuild Result Banner */}
        {rebuildResult && (
          <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-bold text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
                <CheckCircle2 size={15} className="text-emerald-600" />
                Summaries Rebuilt: {rebuildResult.docsWritten} document(s) written across{' '}
                {rebuildResult.datesCovered} date(s) ({rebuildResult.docsDeleted} stale removed)
              </span>
              <button
                type="button"
                onClick={() => setRebuildResult(null)}
                className="text-emerald-700 dark:text-emerald-300 hover:opacity-75 cursor-pointer"
              >
                <X size={14} />
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px] tabular-nums">
              {(
                [
                  { label: 'Sales', key: 'sales' },
                  { label: 'COGS', key: 'cogs' },
                  { label: 'Expenses', key: 'expenses' },
                  { label: 'Losses', key: 'losses' },
                  { label: 'Net Profit', key: 'netProfit' },
                ] as const
              ).map((item) => {
                const beforeVal = rebuildResult.beforeTotals[item.key];
                const afterVal = rebuildResult.afterTotals[item.key];
                const diff = Math.round((afterVal - beforeVal) * 100) / 100;
                return (
                  <div
                    key={item.key}
                    className="bg-white/80 dark:bg-slate-900/60 rounded-lg px-2.5 py-1.5 border border-emerald-200/70 dark:border-emerald-800/50"
                  >
                    <p className="text-[10px] font-semibold text-slate-500">{item.label}</p>
                    <p className="font-bold text-slate-900 dark:text-white">{formatBdt(afterVal)}</p>
                    <p className="text-[10px] text-slate-500">
                      Diff: {diff >= 0 ? `+${formatBdt(diff)}` : formatBdt(diff)}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-200 flex items-center gap-2">
            <AlertTriangle size={15} className="shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>

      {/* Super Admin Verification Panel */}
      {showVerifyPanel && isSuperAdmin && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-teal-200 dark:border-teal-800/70 p-4 sm:p-5 shadow-xs space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <ShieldCheck size={18} className="text-teal-600" />
              <div>
                <h2 className="text-sm font-black text-slate-900 dark:text-white">
                  Ledger Reconciliation &amp; Cash Identity Check
                </h2>
                <p className="text-[11px] text-slate-500">
                  {verifyResult
                    ? `Checked ${verifyResult.monthLabel} (${formatDhakaRangeLabel(
                        verifyResult.startIso,
                        verifyResult.endIso
                      )}) against raw Firestore collections & Reports formulas`
                    : 'Running raw collection verification...'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowVerifyPanel(false)}
              className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X size={15} />
            </button>
          </div>

          {verifying ? (
            <div className="py-6 text-center text-xs text-slate-500">
              Comparing monthly daily summaries against raw Firestore records, Reports &amp; Accounting Overview...
            </div>
          ) : verifyResult ? (
            <div className="space-y-4">
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-left border-collapse text-xs tabular-nums">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase text-slate-500">
                      <th className="py-2 px-3">Metric</th>
                      <th className="py-2 px-3 text-right">Daily Summaries</th>
                      <th className="py-2 px-3 text-right">Raw Collections</th>
                      <th className="py-2 px-3 text-right">Reports / Reference</th>
                      <th className="py-2 px-3 text-right">Diff</th>
                      <th className="py-2 px-3 text-center">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {verifyResult.rows.map((r) => (
                      <tr key={r.metric}>
                        <td className="py-2 px-3 font-bold text-slate-800 dark:text-slate-100">
                          {r.metric}
                        </td>
                        <td className="py-2 px-3 text-right">{formatBdt(r.summaryValue)}</td>
                        <td className="py-2 px-3 text-right">{formatBdt(r.rawValue)}</td>
                        <td className="py-2 px-3 text-right text-slate-500">
                          {r.referenceValue !== undefined ? formatBdt(r.referenceValue) : '—'}
                        </td>
                        <td className="py-2 px-3 text-right font-semibold">
                          {formatBdt(r.diffVsRaw)}
                        </td>
                        <td className="py-2 px-3 text-center">
                          <span
                            className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${
                              r.status === 'OK'
                                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                                : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                            }`}
                          >
                            {r.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 space-y-1 tabular-nums">
                  <p className="font-bold text-slate-800 dark:text-slate-100">
                    Overview Cash Match
                  </p>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300">
                    Finance Summary Cash: <strong>{formatBdt(verifyResult.overviewCashMatch.financeSummaryCash)}</strong> vs
                    Accounting Overview: <strong>{formatBdt(verifyResult.overviewCashMatch.overviewCash)}</strong>{' '}
                    (Diff: {formatBdt(verifyResult.overviewCashMatch.diff)} —{' '}
                    <span
                      className={
                        verifyResult.overviewCashMatch.status === 'OK'
                          ? 'text-emerald-600 font-bold'
                          : 'text-rose-600 font-bold'
                      }
                    >
                      {verifyResult.overviewCashMatch.status}
                    </span>
                    )
                  </p>
                </div>

                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 space-y-1 tabular-nums">
                  <p className="font-bold text-slate-800 dark:text-slate-100">
                    Cash Identity (Opening + Inflows - Outflows = Closing)
                  </p>
                  {verifyResult.cashIdentity.available ? (
                    <p className="text-[11px] text-slate-600 dark:text-slate-300">
                      {formatBdt(verifyResult.cashIdentity.openingCash || 0)} +{' '}
                      {formatBdt(verifyResult.cashIdentity.inflows || 0)} -{' '}
                      {formatBdt(verifyResult.cashIdentity.outflows || 0)} ={' '}
                      <strong>{formatBdt(verifyResult.cashIdentity.expectedClosing || 0)}</strong> vs
                      Actual <strong>{formatBdt(verifyResult.cashIdentity.actualClosing || 0)}</strong>{' '}
                      (Diff: {formatBdt(verifyResult.cashIdentity.diff || 0)} —{' '}
                      <span
                        className={
                          verifyResult.cashIdentity.status === 'OK'
                            ? 'text-emerald-600 font-bold'
                            : 'text-rose-600 font-bold'
                        }
                      >
                        {verifyResult.cashIdentity.status}
                      </span>
                      )
                    </p>
                  ) : (
                    <p className="text-[11px] text-slate-500">
                      Not available — {verifyResult.cashIdentity.reason}
                    </p>
                  )}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {/* 10 KPI CARDS GRID (12-Column Responsive Layout) */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-4">
        {/* 1. SALES */}
        <div
          onClick={() => void handleOpenDrilldown('sales')}
          className="xl:col-span-3 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs hover:border-teal-300 dark:hover:border-teal-700 transition cursor-pointer flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 flex items-center justify-center">
                  <ShoppingBag size={14} />
                </span>
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide">
                  Sales
                </span>
              </div>
              <CardHelpButton
                title="Sales"
                formula="Sum of totalAmount across non-cancelled Sales Orders created in the period (subtotal - discount + delivery)."
                source="orders (excluding Returned/Cancelled)"
              />
            </div>
            <p className="text-2xl font-black text-slate-900 dark:text-white tabular-nums">
              {loading ? '...' : formatBdt(activeMetrics.salesRevenue)}
            </p>
            <div className="mt-1 flex items-center justify-between">
              <DeltaBadge current={activeMetrics.salesRevenue} previous={prevMetrics.salesRevenue} />
              <span className="text-[11px] text-slate-400 tabular-nums">
                {activeMetrics.ordersCount} order(s)
              </span>
            </div>
          </div>
          <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-2 text-[11px] tabular-nums">
            <div>
              <span className="text-slate-400 block">Collected</span>
              <span className="font-bold text-emerald-600 dark:text-emerald-400">
                {formatBdt(activeMetrics.salesCollected)}
              </span>
            </div>
            <div className="text-right">
              <span className="text-slate-400 block">Due Created</span>
              <span className="font-bold text-amber-600 dark:text-amber-400">
                {formatBdt(activeMetrics.dueCreated)}
              </span>
            </div>
          </div>
        </div>

        {/* 2. COGS */}
        <div
          onClick={() => void handleOpenDrilldown('cogs')}
          className="xl:col-span-3 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs hover:border-teal-300 dark:hover:border-teal-700 transition cursor-pointer flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 flex items-center justify-center">
                  <Package size={14} />
                </span>
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide">
                  COGS (Cost of Goods)
                </span>
              </div>
              <CardHelpButton
                title="COGS"
                formula="Sum of (qty × resolved purchase cost) across items in non-cancelled orders."
                source="orders.items + product variant costPrice (matches Reports)"
              />
            </div>
            <p className="text-2xl font-black text-slate-900 dark:text-white tabular-nums">
              {loading ? '...' : formatBdt(activeMetrics.cogs)}
            </p>
            <div className="mt-1 flex items-center justify-between">
              <DeltaBadge
                current={activeMetrics.cogs}
                previous={prevMetrics.cogs}
                invertGood
              />
              <span className="text-[11px] text-slate-400 tabular-nums">
                {activeMetrics.salesRevenue > 0
                  ? `${((activeMetrics.cogs / activeMetrics.salesRevenue) * 100).toFixed(1)}% of sales`
                  : '0% of sales'}
              </span>
            </div>
          </div>
          <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-500">
            <span>Purchase cost of sold units</span>
            <ChevronRight size={13} className="text-slate-400" />
          </div>
        </div>

        {/* 3. GROSS PROFIT */}
        <div
          onClick={() => void handleOpenDrilldown('gross_profit')}
          className="xl:col-span-3 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs hover:border-teal-300 dark:hover:border-teal-700 transition cursor-pointer flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 flex items-center justify-center">
                  <TrendingUp size={14} />
                </span>
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide">
                  Gross Profit
                </span>
              </div>
              <CardHelpButton
                title="Gross Profit"
                formula="Sales Revenue - COGS. Gross Margin % = (Gross Profit / Sales) × 100."
                source="orders minus purchase cost"
              />
            </div>
            <p
              className={`text-2xl font-black tabular-nums ${
                activeMetrics.grossProfit >= 0
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {loading ? '...' : formatBdt(activeMetrics.grossProfit)}
            </p>
            <div className="mt-1 flex items-center justify-between">
              <DeltaBadge current={activeMetrics.grossProfit} previous={prevMetrics.grossProfit} />
              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300 tabular-nums">
                {activeMetrics.grossMarginPct}% margin
              </span>
            </div>
          </div>
          <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-500">
            <span>Discounts: {formatBdt(activeMetrics.discountTotal)}</span>
            <span>Delivery: {formatBdt(activeMetrics.deliveryChargeTotal)}</span>
          </div>
        </div>

        {/* 4. NET PROFIT */}
        <div
          onClick={() => void handleOpenDrilldown('net_profit')}
          className="xl:col-span-3 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs hover:border-teal-300 dark:hover:border-teal-700 transition cursor-pointer flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 flex items-center justify-center">
                  <DollarSign size={14} />
                </span>
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide">
                  Net Profit
                </span>
              </div>
              <CardHelpButton
                title="Net Profit"
                formula="Gross Profit + Other Income (Manual & Pre-Order Retained) - Operating Expenses - Losses (incl. allocated shared costs when viewing a single brand)."
                source="orders, incomes, expenses, companyLosses (matches Reports)"
              />
            </div>
            <p
              className={`text-2xl font-black tabular-nums ${
                activeMetrics.netProfit >= 0
                  ? 'text-slate-900 dark:text-white'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {loading ? '...' : formatBdt(activeMetrics.netProfit)}
            </p>
            <div className="mt-1 flex items-center justify-between">
              <DeltaBadge current={activeMetrics.netProfit} previous={prevMetrics.netProfit} />
              <span className="text-[11px] font-bold text-slate-500 tabular-nums">
                {activeMetrics.netMarginPct}% net margin
              </span>
            </div>
          </div>
          <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] tabular-nums text-slate-500">
            <span>
              Other Inc:{' '}
              {formatBdt(activeMetrics.manualIncome + activeMetrics.preOrderOtherIncome)}
            </span>
            {brandFilter !== 'ALL' && (
              <span>
                Shared Alloc:{' '}
                {formatBdt(
                  activeMetrics.allocatedSharedExpenses + activeMetrics.allocatedSharedLosses
                )}
              </span>
            )}
          </div>
        </div>

        {/* 5. EXPENSES */}
        <div
          onClick={() => void handleOpenDrilldown('expenses')}
          className="xl:col-span-4 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs hover:border-teal-300 dark:hover:border-teal-700 transition cursor-pointer flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center">
                  <CreditCard size={14} />
                </span>
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide">
                  Operating Expenses
                </span>
              </div>
              <CardHelpButton
                title="Operating Expenses"
                formula="Sum of expenses in the period by category. Capitalized Pre-Order shipping/customs are excluded so inventory cost is not counted twice."
                source="expenses (excluding capitalized Pre-Order shipping)"
              />
            </div>
            <p className="text-2xl font-black text-slate-900 dark:text-white tabular-nums">
              {loading ? '...' : formatBdt(activeMetrics.expensesTotal)}
            </p>
            <div className="mt-1 flex items-center justify-between">
              <DeltaBadge
                current={activeMetrics.expensesTotal}
                previous={prevMetrics.expensesTotal}
                invertGood
              />
              {brandFilter !== 'ALL' && activeMetrics.allocatedSharedExpenses > 0 && (
                <span className="text-[11px] text-slate-500 tabular-nums">
                  +{formatBdt(activeMetrics.allocatedSharedExpenses)} shared
                </span>
              )}
            </div>
          </div>
          <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap gap-x-3 gap-y-1 text-[11px] tabular-nums">
            {expenseTopCategories.length === 0 ? (
              <span className="text-slate-400">No expenses recorded in this period</span>
            ) : (
              expenseTopCategories.slice(0, 3).map((cat) => (
                <span key={cat.category} className="text-slate-600 dark:text-slate-300">
                  <span className="text-slate-400">{cat.category}:</span>{' '}
                  <strong>{formatBdt(cat.amount)}</strong>
                </span>
              ))
            )}
          </div>
        </div>

        {/* 6. PURCHASES */}
        <div
          onClick={() => void handleOpenDrilldown('purchases')}
          className="xl:col-span-4 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs hover:border-teal-300 dark:hover:border-teal-700 transition cursor-pointer flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 flex items-center justify-center">
                  <ShoppingCart size={14} />
                </span>
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide">
                  Purchases (Stock In)
                </span>
              </div>
              <CardHelpButton
                title="Purchases"
                formula="Inventory restocks (stockLogs type='in': qty × purchasePrice) shown separately from Fixed Asset Purchases (companyPurchases) so nothing is ever counted twice."
                source="stockLogs (inventory) & companyPurchases (fixed assets)"
              />
            </div>
            <p className="text-2xl font-black text-slate-900 dark:text-white tabular-nums">
              {loading ? '...' : formatBdt(activeMetrics.stockInPurchasesTotal)}
            </p>
            <div className="mt-1 flex items-center justify-between">
              <DeltaBadge
                current={activeMetrics.stockInPurchasesTotal}
                previous={prevMetrics.stockInPurchasesTotal}
              />
              <span className="text-[11px] text-slate-400 tabular-nums">
                {activeMetrics.stockInUnits} units stocked in
              </span>
            </div>
          </div>
          <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-2 text-[11px] tabular-nums">
            <div>
              <span className="text-slate-400 block">Fixed Assets</span>
              <span className="font-bold text-slate-700 dark:text-slate-200">
                {formatBdt(activeMetrics.fixedAssetPurchasesTotal)}
              </span>
            </div>
            <div className="text-right">
              <span className="text-slate-400 block">Supplier Paid</span>
              <span className="font-bold text-slate-700 dark:text-slate-200">
                {formatBdt(activeMetrics.supplierPaymentsTotal)}
              </span>
            </div>
          </div>
        </div>

        {/* 7. LOSSES */}
        <div
          onClick={() => void handleOpenDrilldown('losses')}
          className="xl:col-span-4 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs hover:border-teal-300 dark:hover:border-teal-700 transition cursor-pointer flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 flex items-center justify-center">
                  <TrendingDown size={14} />
                </span>
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide">
                  Losses
                </span>
              </div>
              <CardHelpButton
                title="Losses"
                formula="Sum of Company Losses (damaged stock, Pre-Order write-offs, etc.). Loss-making sales orders are shown below as a memo because their negative margin is already inside COGS."
                source="companyLosses (orders shown as memo only)"
              />
            </div>
            <p className="text-2xl font-black text-rose-600 dark:text-rose-400 tabular-nums">
              {loading ? '...' : formatBdt(activeMetrics.lossesTotal)}
            </p>
            <div className="mt-1 flex items-center justify-between">
              <DeltaBadge
                current={activeMetrics.lossesTotal}
                previous={prevMetrics.lossesTotal}
                invertGood
              />
              {brandFilter !== 'ALL' && activeMetrics.allocatedSharedLosses > 0 && (
                <span className="text-[11px] text-slate-500 tabular-nums">
                  +{formatBdt(activeMetrics.allocatedSharedLosses)} shared
                </span>
              )}
            </div>
          </div>
          <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] tabular-nums text-slate-500">
            <span>
              Loss Orders (in COGS): {activeMetrics.lossMakingOrdersCount} (
              {formatBdt(activeMetrics.lossMakingOrdersAmount)})
            </span>
            <ChevronRight size={13} className="text-slate-400" />
          </div>
        </div>

        {/* 8. INVENTORY NOW (AS OF NOW) */}
        <div
          onClick={() => void handleOpenDrilldown('inventory')}
          className="xl:col-span-4 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs hover:border-teal-300 dark:hover:border-teal-700 transition cursor-pointer flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-cyan-50 dark:bg-cyan-950/60 text-cyan-700 dark:text-cyan-300 flex items-center justify-center">
                  <Box size={14} />
                </span>
                <div>
                  <span className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide block">
                    Inventory Value
                  </span>
                  <span className="text-[10px] font-semibold text-cyan-700 dark:text-cyan-400">
                    As of now • Cost Price
                  </span>
                </div>
              </div>
              <CardHelpButton
                title="Inventory Now"
                formula="Sum of (variant stock × costPrice) for active approved products. Excludes archived and pending/rejected products. Reserved Pre-Order stock is tracked separately."
                source="products (live catalog)"
              />
            </div>
            <p className="text-2xl font-black text-slate-900 dark:text-white tabular-nums">
              {formatBdt(inventoryNow.totalCostValue)}
            </p>
            <div className="mt-1 flex items-center justify-between text-[11px] tabular-nums text-slate-500">
              <span>
                <strong>{inventoryNow.totalQty}</strong> units on hand ({inventoryNow.reservedQty} reserved)
              </span>
              <span>Free: {inventoryNow.availableQty}</span>
            </div>
          </div>
          <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-2 text-[11px] tabular-nums">
            <div>
              <span className="text-slate-400 block">Selling Value</span>
              <span className="font-bold text-slate-700 dark:text-slate-200">
                {formatBdt(inventoryNow.totalSellingValue)}
              </span>
            </div>
            <div className="text-right">
              <span className="text-slate-400 block">Expected Margin</span>
              <span className="font-bold text-emerald-600 dark:text-emerald-400">
                {formatBdt(inventoryNow.expectedMarginAmount)} ({inventoryNow.expectedMarginPct}%)
              </span>
            </div>
          </div>
        </div>

        {/* 9. PRE-ORDER SOURCING */}
        <div
          onClick={() => void handleOpenDrilldown('preorders')}
          className="xl:col-span-4 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs hover:border-teal-300 dark:hover:border-teal-700 transition cursor-pointer flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-violet-50 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300 flex items-center justify-center">
                  <Truck size={14} />
                </span>
                <div>
                  <span className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide block">
                    Pre-Order Sourcing
                  </span>
                  <span className="text-[10px] font-semibold text-violet-700 dark:text-violet-400">
                    Goods in Transit &amp; Advances
                  </span>
                </div>
              </div>
              <CardHelpButton
                title="Pre-Order Sourcing"
                formula="Goods in Transit reflects capitalized supplier & shipping outlays not yet received/cancelled. Paid in Period reflects supplier payments dated inside the selected range."
                source="preOrders, preOrderSupplierPayments, accountingPostings"
              />
            </div>
            <p className="text-2xl font-black text-slate-900 dark:text-white tabular-nums">
              {loading || !preOrderSourcing ? '...' : formatBdt(preOrderSourcing.goodsInTransitValue)}
            </p>
            <div className="mt-1 flex items-center justify-between text-[11px] tabular-nums text-slate-500">
              <span>
                <strong>{preOrderSourcing?.openPreOrdersCount || 0}</strong> open Pre-Order(s)
              </span>
              <span>{preOrderSourcing?.qtyStillToArrive || 0} units awaiting arrival</span>
            </div>
          </div>
          <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-3 gap-1.5 text-[11px] tabular-nums">
            <div>
              <span className="text-slate-400 block">Paid (Period)</span>
              <span className="font-bold text-slate-700 dark:text-slate-200">
                {formatBdt(preOrderSourcing?.supplierPaidInPeriod || 0)}
              </span>
            </div>
            <div>
              <span className="text-slate-400 block">Cust. Advances</span>
              <span className="font-bold text-amber-600 dark:text-amber-400">
                {formatBdt(preOrderSourcing?.customerAdvancesHeld || 0)}
              </span>
            </div>
            <div className="text-right">
              <span className="text-slate-400 block">Cust. Due</span>
              <span className="font-bold text-slate-700 dark:text-slate-200">
                {formatBdt(preOrderSourcing?.customerDueOnPreOrders || 0)}
              </span>
            </div>
          </div>
        </div>

        {/* 10. CASH POSITION (AS OF NOW) */}
        <div
          onClick={() => void handleOpenDrilldown('cash')}
          className="xl:col-span-4 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs hover:border-teal-300 dark:hover:border-teal-700 transition cursor-pointer flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 flex items-center justify-center">
                  <Wallet size={14} />
                </span>
                <div>
                  <span className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wide block">
                    Cash Position
                  </span>
                  <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                    As of now • Matches Accounting Overview
                  </span>
                </div>
              </div>
              <CardHelpButton
                title="Cash Position"
                formula="Baseline Opening Cash + Capital In + Order & Pre-Order Receipts - Expenses - Assets - Supplier Outlays. Own Cash = Total Cash - Customer Advance Liability."
                source="settings/accountingBaseline + live ledgers"
              />
            </div>
            <p className="text-2xl font-black text-slate-900 dark:text-white tabular-nums">
              {loading || !cashPosition ? '...' : formatBdt(cashPosition.totalCashInHand)}
            </p>
            <div className="mt-1 flex items-center justify-between text-[11px] tabular-nums text-slate-500">
              <span>
                Own Cash: <strong className="text-emerald-700 dark:text-emerald-400">{formatBdt(cashPosition?.ownCashInHand || 0)}</strong>
              </span>
              <span>
                Cust. Adv: {formatBdt(cashPosition?.customerAdvancesLiability || 0)}
              </span>
            </div>
          </div>
          <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-3 gap-1.5 text-[11px] tabular-nums">
            <div>
              <span className="text-slate-400 block">Receivables</span>
              <span className="font-bold text-slate-700 dark:text-slate-200">
                {formatBdt(cashPosition?.totalCustomerReceivables || 0)}
              </span>
            </div>
            <div>
              <span className="text-slate-400 block">Payables</span>
              <span className="font-bold text-rose-600 dark:text-rose-400">
                {formatBdt(cashPosition?.totalSupplierPayables || 0)}
              </span>
            </div>
            <div className="text-right">
              <span className="text-slate-400 block">Gateways</span>
              <span className="font-bold text-slate-700 dark:text-slate-200">
                {formatBdt(cashPosition?.paymentAccountsTotal || 0)}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* TODAY vs THIS WEEK vs THIS MONTH COMPARISON TABLE */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-5 shadow-xs space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
              <ArrowRightLeft size={15} className="text-teal-600" />
              Today vs This Week vs This Month
            </h2>
            <p className="text-[11px] text-slate-500">
              Asia/Dhaka • Today ({formatDhakaDisplayDate(todayRange.startIso)}) • Week (
              {formatDhakaRangeLabel(thisWeekRange.startIso, thisWeekRange.endIso)}) • Month (
              {formatDhakaRangeLabel(thisMonthRange.startIso, thisMonthRange.endIso)})
            </p>
          </div>
        </div>

        <div className="overflow-x-auto border border-slate-200/80 dark:border-slate-800 rounded-xl">
          <table className="w-full text-left border-collapse text-xs tabular-nums">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase text-slate-500">
                <th className="py-2.5 px-3.5">Financial Metric</th>
                <th className="py-2.5 px-3.5 text-right">Today</th>
                <th className="py-2.5 px-3.5 text-right">This Week</th>
                <th className="py-2.5 px-3.5 text-right">This Month</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {[
                { label: 'Sales Revenue', getVal: (m: FinancePeriodMetricSet) => m.salesRevenue, bold: true },
                { label: 'Sales Collected (at order)', getVal: (m: FinancePeriodMetricSet) => m.salesCollected },
                { label: 'COGS (Purchase Cost)', getVal: (m: FinancePeriodMetricSet) => m.cogs },
                { label: 'Gross Profit', getVal: (m: FinancePeriodMetricSet) => m.grossProfit, bold: true },
                { label: 'Other Income', getVal: (m: FinancePeriodMetricSet) => m.manualIncome + m.preOrderOtherIncome },
                { label: 'Operating Expenses', getVal: (m: FinancePeriodMetricSet) => m.expensesTotal },
                { label: 'Purchases (Stock In)', getVal: (m: FinancePeriodMetricSet) => m.stockInPurchasesTotal },
                { label: 'Fixed Asset Purchases', getVal: (m: FinancePeriodMetricSet) => m.fixedAssetPurchasesTotal },
                { label: 'Losses', getVal: (m: FinancePeriodMetricSet) => m.lossesTotal },
                { label: 'Net Profit', getVal: (m: FinancePeriodMetricSet) => m.netProfit, highlight: true },
              ].map((row) => (
                <tr
                  key={row.label}
                  className={
                    row.highlight
                      ? 'bg-teal-50/50 dark:bg-teal-950/20 font-black text-slate-900 dark:text-white'
                      : row.bold
                      ? 'font-bold text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-300'
                  }
                >
                  <td className="py-2 px-3.5">{row.label}</td>
                  <td className="py-2 px-3.5 text-right">{formatBdt(row.getVal(todayMetrics))}</td>
                  <td className="py-2 px-3.5 text-right">{formatBdt(row.getVal(weekMetrics))}</td>
                  <td className="py-2 px-3.5 text-right">{formatBdt(row.getVal(monthMetrics))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* CHARTS SECTION (12-COL GRID) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* 1. Sales vs Expenses vs Net Profit by Day */}
        <div className="xl:col-span-12 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-5 shadow-xs space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-black text-slate-900 dark:text-white">
                Sales vs Expenses vs Net Profit by Day
              </h2>
              <p className="text-[11px] text-slate-500">
                Daily Asia/Dhaka trend for {formatDhakaRangeLabel(activeRange.startIso, activeRange.endIso)}
              </p>
            </div>
          </div>
          <div className="h-72 w-full">
            {activeMetrics.dailySeries.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                No activity recorded in this date range.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={activeMetrics.dailySeries} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    tickFormatter={(v) => formatCompactBdt(Number(v))}
                    width={64}
                  />
                  <RechartsTooltip
                    formatter={(val: any, name: any) => [formatBdt(Number(val)), String(name)]}
                    contentStyle={{
                      borderRadius: '12px',
                      border: '1px solid #cbd5e1',
                      fontSize: '12px',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Bar dataKey="sales" name="Sales" fill="#0d9488" radius={[4, 4, 0, 0]} maxBarSize={28} />
                  <Bar dataKey="expenses" name="Expenses" fill="#d97706" radius={[4, 4, 0, 0]} maxBarSize={28} />
                  <Line
                    type="monotone"
                    dataKey="netProfit"
                    name="Net Profit"
                    stroke="#2563eb"
                    strokeWidth={2.5}
                    dot={{ r: 3 }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        {/* 2. Expenses by Category */}
        <div className="xl:col-span-6 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-5 shadow-xs space-y-3">
          <div>
            <h2 className="text-sm font-black text-slate-900 dark:text-white">
              Expenses by Category
            </h2>
            <p className="text-[11px] text-slate-500">
              Top operating expense categories for selected range
            </p>
          </div>
          <div className="h-64 w-full">
            {expenseTopCategories.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                No operating expenses in selected period.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={expenseTopCategories}
                  layout="vertical"
                  margin={{ top: 5, right: 20, left: 10, bottom: 5 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                  <XAxis
                    type="number"
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    tickFormatter={(v) => formatCompactBdt(Number(v))}
                  />
                  <YAxis
                    type="category"
                    dataKey="category"
                    width={115}
                    tick={{ fontSize: 11, fill: '#475569' }}
                  />
                  <RechartsTooltip
                    formatter={(val: any) => [formatBdt(Number(val)), 'Expenses']}
                    contentStyle={{
                      borderRadius: '12px',
                      border: '1px solid #cbd5e1',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="amount" radius={[0, 6, 6, 0]} maxBarSize={22}>
                    {expenseTopCategories.map((_, idx) => (
                      <Cell key={idx} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        {/* 3. Stock Value by Category (Cost Price) */}
        <div className="xl:col-span-6 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-5 shadow-xs space-y-3">
          <div>
            <h2 className="text-sm font-black text-slate-900 dark:text-white">
              Stock Value by Category (Cost Price)
            </h2>
            <p className="text-[11px] text-slate-500">
              Live warehouse cost valuation ({inventoryNow.totalQty} units • {formatBdt(inventoryNow.totalCostValue)})
            </p>
          </div>
          <div className="h-64 w-full">
            {stockCategoryChartData.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                No active approved inventory available.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={stockCategoryChartData}
                  layout="vertical"
                  margin={{ top: 5, right: 20, left: 10, bottom: 5 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                  <XAxis
                    type="number"
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    tickFormatter={(v) => formatCompactBdt(Number(v))}
                  />
                  <YAxis
                    type="category"
                    dataKey="category"
                    width={115}
                    tick={{ fontSize: 11, fill: '#475569' }}
                  />
                  <RechartsTooltip
                    formatter={(val: any) => [formatBdt(Number(val)), 'Cost Value']}
                    contentStyle={{
                      borderRadius: '12px',
                      border: '1px solid #cbd5e1',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="costValue" fill="#0d9488" radius={[0, 6, 6, 0]} maxBarSize={22} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>

      {/* SLIDE-OVER DETAIL DRAWER */}
      {activeDrilldown && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 flex justify-end"
          onClick={() => setActiveDrilldown(null)}
        >
          <div
            className="w-full max-w-2xl bg-white dark:bg-slate-900 h-full overflow-y-auto shadow-2xl border-l border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h2 className="text-base font-black text-slate-900 dark:text-white uppercase tracking-tight">
                  {activeDrilldown.replace(/_/g, ' ')} — Detailed Breakdown
                </h2>
                <p className="text-xs text-slate-500">
                  {activeBrandLabel} •{' '}
                  {activeDrilldown === 'inventory' || activeDrilldown === 'cash'
                    ? 'Point-in-time (As of now)'
                    : formatDhakaRangeLabel(activeRange.startIso, activeRange.endIso)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveDrilldown(null)}
                className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X size={17} />
              </button>
            </div>

            {drilldownLoading ? (
              <div className="py-12 text-center text-xs text-slate-500">
                Loading bounded records for this period...
              </div>
            ) : activeDrilldown === 'inventory' ? (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                    <span className="text-slate-400 block">Cost Value</span>
                    <strong className="text-sm text-slate-900 dark:text-white">
                      {formatBdt(inventoryNow.totalCostValue)}
                    </strong>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                    <span className="text-slate-400 block">Selling Value</span>
                    <strong className="text-sm text-slate-900 dark:text-white">
                      {formatBdt(inventoryNow.totalSellingValue)}
                    </strong>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                    <span className="text-slate-400 block">Total Qty</span>
                    <strong className="text-sm text-slate-900 dark:text-white">
                      {inventoryNow.totalQty}
                    </strong>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                    <span className="text-slate-400 block">Pre-Order Reserved</span>
                    <strong className="text-sm text-amber-600">{inventoryNow.reservedQty}</strong>
                  </div>
                </div>

                <p className="text-[11px] text-slate-500">
                  Excluded: {inventoryNow.excludedArchivedCount} archived,{' '}
                  {inventoryNow.excludedPendingOrRejectedCount} pending/rejected product(s).
                </p>

                <div>
                  <h3 className="font-bold text-slate-800 dark:text-slate-100 mb-2">
                    By Brand
                  </h3>
                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-xs tabular-nums">
                      <thead className="bg-slate-50 dark:bg-slate-800 text-[11px] uppercase text-slate-500">
                        <tr>
                          <th className="py-2 px-3">Brand</th>
                          <th className="py-2 px-3 text-right">Qty (Reserved)</th>
                          <th className="py-2 px-3 text-right">Cost Value</th>
                          <th className="py-2 px-3 text-right">Selling Value</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {inventoryNow.byBrand.map((b) => (
                          <tr key={b.code}>
                            <td className="py-2 px-3 font-semibold">{b.label}</td>
                            <td className="py-2 px-3 text-right">
                              {b.qty} ({b.reservedQty})
                            </td>
                            <td className="py-2 px-3 text-right font-bold">{formatBdt(b.costValue)}</td>
                            <td className="py-2 px-3 text-right">{formatBdt(b.sellingValue)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div>
                  <h3 className="font-bold text-slate-800 dark:text-slate-100 mb-2">
                    By Category
                  </h3>
                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-xs tabular-nums">
                      <thead className="bg-slate-50 dark:bg-slate-800 text-[11px] uppercase text-slate-500">
                        <tr>
                          <th className="py-2 px-3">Category</th>
                          <th className="py-2 px-3 text-right">Qty</th>
                          <th className="py-2 px-3 text-right">Cost Value</th>
                          <th className="py-2 px-3 text-right">Selling Value</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {inventoryNow.byCategory.map((c) => (
                          <tr key={c.category}>
                            <td className="py-2 px-3 font-semibold">{c.category}</td>
                            <td className="py-2 px-3 text-right">{c.qty}</td>
                            <td className="py-2 px-3 text-right font-bold">{formatBdt(c.costValue)}</td>
                            <td className="py-2 px-3 text-right">{formatBdt(c.sellingValue)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            ) : activeDrilldown === 'cash' && cashPosition ? (
              <div className="space-y-4 text-xs tabular-nums">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                    <span className="text-slate-400 block">Total Cash on Hand</span>
                    <strong className="text-base text-slate-900 dark:text-white">
                      {formatBdt(cashPosition.totalCashInHand)}
                    </strong>
                  </div>
                  <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800">
                    <span className="text-emerald-700 dark:text-emerald-400 block">Own Cash</span>
                    <strong className="text-base text-emerald-800 dark:text-emerald-300">
                      {formatBdt(cashPosition.ownCashInHand)}
                    </strong>
                  </div>
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800">
                    <span className="text-amber-700 dark:text-amber-400 block">
                      Customer Advances Held
                    </span>
                    <strong className="text-base text-amber-800 dark:text-amber-300">
                      {formatBdt(cashPosition.customerAdvancesLiability)}
                    </strong>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1.5">
                    <h3 className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                      <Landmark size={14} className="text-teal-600" />
                      Customer Receivables
                    </h3>
                    <div className="flex justify-between">
                      <span>Order Dues:</span>
                      <strong>{formatBdt(cashPosition.customerOrderReceivables)}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span>Pre-Order Dues:</span>
                      <strong>{formatBdt(cashPosition.customerPreOrderReceivables)}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span>Other Receivables:</span>
                      <strong>{formatBdt(cashPosition.otherReceivablesPending)}</strong>
                    </div>
                    <div className="flex justify-between border-t border-slate-100 dark:border-slate-800 pt-1.5 font-black">
                      <span>Total Receivables:</span>
                      <span>{formatBdt(cashPosition.totalCustomerReceivables)}</span>
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1.5">
                    <h3 className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                      <Truck size={14} className="text-rose-600" />
                      Supplier Payables
                    </h3>
                    <div className="flex justify-between">
                      <span>Regular Supplier Payables:</span>
                      <strong>{formatBdt(cashPosition.supplierPayables)}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span>Open Pre-Order Payables:</span>
                      <strong>{formatBdt(cashPosition.preOrderSupplierOpenBalance)}</strong>
                    </div>
                    <div className="flex justify-between border-t border-slate-100 dark:border-slate-800 pt-1.5 font-black text-rose-600">
                      <span>Total Payables:</span>
                      <span>{formatBdt(cashPosition.totalSupplierPayables)}</span>
                    </div>
                  </div>
                </div>

                <div>
                  <h3 className="font-bold text-slate-800 dark:text-slate-100 mb-2">
                    Payment Platform Balances ({formatBdt(cashPosition.paymentAccountsTotal)})
                  </h3>
                  {cashPosition.paymentAccounts.length === 0 ? (
                    <p className="text-slate-400">No payment platform accounts recorded.</p>
                  ) : (
                    <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 dark:bg-slate-800 text-[11px] uppercase text-slate-500">
                          <tr>
                            <th className="py-2 px-3">Platform</th>
                            <th className="py-2 px-3">Account</th>
                            <th className="py-2 px-3 text-right">Balance</th>
                            <th className="py-2 px-3 text-right">Pending</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {cashPosition.paymentAccounts.map((acc) => (
                            <tr key={acc.id}>
                              <td className="py-2 px-3 font-semibold">{acc.platform}</td>
                              <td className="py-2 px-3 text-slate-500">{acc.accountNo}</td>
                              <td className="py-2 px-3 text-right font-bold">
                                {formatBdt(acc.currentBalance)}
                              </td>
                              <td className="py-2 px-3 text-right text-amber-600">
                                {formatBdt(acc.pendingSettlement)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            ) : activeDrilldown === 'preorders' && preOrderSourcing ? (
              <div className="space-y-4 text-xs tabular-nums">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                    <span className="text-slate-400 block">Supplier Paid (Period)</span>
                    <strong className="text-sm">{formatBdt(preOrderSourcing.supplierPaidInPeriod)}</strong>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                    <span className="text-slate-400 block">Paid on Open Pre-Orders</span>
                    <strong className="text-sm">{formatBdt(preOrderSourcing.supplierPaidForOpenOrders)}</strong>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                    <span className="text-slate-400 block">Goods in Transit</span>
                    <strong className="text-sm">{formatBdt(preOrderSourcing.goodsInTransitValue)}</strong>
                  </div>
                </div>

                <div>
                  <h3 className="font-bold text-slate-800 dark:text-slate-100 mb-2">
                    Next Expected Pre-Order Arrivals ({preOrderSourcing.nextExpectedArrivals.length})
                  </h3>
                  {preOrderSourcing.nextExpectedArrivals.length === 0 ? (
                    <p className="text-slate-400">No open Pre-Orders pending arrival.</p>
                  ) : (
                    <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 dark:bg-slate-800 text-[11px] uppercase text-slate-500">
                          <tr>
                            <th className="py-2 px-3">Pre-Order</th>
                            <th className="py-2 px-3">Customer</th>
                            <th className="py-2 px-3">ETA</th>
                            <th className="py-2 px-3 text-right">Qty</th>
                            <th className="py-2 px-3 text-right">Due</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {preOrderSourcing.nextExpectedArrivals.map((po) => (
                            <tr key={po.id}>
                              <td className="py-2 px-3 font-bold">{po.preOrderNumber}</td>
                              <td className="py-2 px-3">{po.customerName}</td>
                              <td className="py-2 px-3 text-slate-500">
                                {po.estimatedDeliveryDate || po.status}
                              </td>
                              <td className="py-2 px-3 text-right">{po.remainingQty}</td>
                              <td className="py-2 px-3 text-right font-semibold">
                                {formatBdt(po.dueAmount)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {drilldownData && drilldownData.supplierPayments.length > 0 && (
                  <div>
                    <h3 className="font-bold text-slate-800 dark:text-slate-100 mb-2">
                      Recent Supplier Payments in Period
                    </h3>
                    <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 dark:bg-slate-800 text-[11px] uppercase text-slate-500">
                          <tr>
                            <th className="py-2 px-3">Date</th>
                            <th className="py-2 px-3">Supplier</th>
                            <th className="py-2 px-3">Method</th>
                            <th className="py-2 px-3 text-right">Amount (BDT)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {drilldownData.supplierPayments.map((sp) => (
                            <tr key={sp.id}>
                              <td className="py-2 px-3">{sp.date}</td>
                              <td className="py-2 px-3 font-semibold">{sp.supplierName}</td>
                              <td className="py-2 px-3">{sp.method}</td>
                              <td className="py-2 px-3 text-right font-bold">
                                {sp.type === 'reversal' ? `-${formatBdt(sp.amountBdt)}` : formatBdt(sp.amountBdt)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4 text-xs tabular-nums">
                {drilldownData?.orders && drilldownData.orders.length > 0 && (
                  <div>
                    <h3 className="font-bold text-slate-800 dark:text-slate-100 mb-2">
                      Orders ({drilldownData.orders.length} shown)
                    </h3>
                    <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 dark:bg-slate-800 text-[11px] uppercase text-slate-500">
                          <tr>
                            <th className="py-2 px-3">Customer</th>
                            <th className="py-2 px-3">Status</th>
                            <th className="py-2 px-3 text-right">Total</th>
                            <th className="py-2 px-3 text-right">Paid</th>
                            <th className="py-2 px-3 text-right">Due</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {drilldownData.orders
                            .filter(
                              (o) =>
                                brandFilter === 'ALL' ||
                                (o.subBrand || '').toUpperCase() === brandFilter.toUpperCase()
                            )
                            .slice(0, 60)
                            .map((o) => (
                              <tr key={o.id}>
                                <td className="py-2 px-3 font-semibold">{o.customerName}</td>
                                <td className="py-2 px-3 text-slate-500">{o.status}</td>
                                <td className="py-2 px-3 text-right font-bold">
                                  {formatBdt(o.totalAmount)}
                                </td>
                                <td className="py-2 px-3 text-right text-emerald-600">
                                  {formatBdt(o.amountPaid)}
                                </td>
                                <td className="py-2 px-3 text-right text-amber-600">
                                  {formatBdt(o.amountDue)}
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {drilldownData?.expenses && drilldownData.expenses.length > 0 && (
                  <div>
                    <h3 className="font-bold text-slate-800 dark:text-slate-100 mb-2">
                      Expenses ({drilldownData.expenses.length})
                    </h3>
                    <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 dark:bg-slate-800 text-[11px] uppercase text-slate-500">
                          <tr>
                            <th className="py-2 px-3">Date</th>
                            <th className="py-2 px-3">Category</th>
                            <th className="py-2 px-3">Description</th>
                            <th className="py-2 px-3 text-right">Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {drilldownData.expenses.slice(0, 60).map((e) => (
                            <tr key={e.id}>
                              <td className="py-2 px-3">{e.date}</td>
                              <td className="py-2 px-3 font-semibold">{e.category}</td>
                              <td className="py-2 px-3 text-slate-500 truncate max-w-[180px]">
                                {e.description || e.notes || '—'}
                              </td>
                              <td className="py-2 px-3 text-right font-bold">{formatBdt(e.amount)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {drilldownData?.stockLogs && drilldownData.stockLogs.length > 0 && (
                  <div>
                    <h3 className="font-bold text-slate-800 dark:text-slate-100 mb-2">
                      Inventory Stock-In Logs ({drilldownData.stockLogs.length})
                    </h3>
                    <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 dark:bg-slate-800 text-[11px] uppercase text-slate-500">
                          <tr>
                            <th className="py-2 px-3">Product</th>
                            <th className="py-2 px-3 text-right">Qty</th>
                            <th className="py-2 px-3 text-right">Unit Cost</th>
                            <th className="py-2 px-3 text-right">Total Cost</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {drilldownData.stockLogs.slice(0, 60).map((l) => (
                            <tr key={l.id}>
                              <td className="py-2 px-3 font-semibold">{l.productName}</td>
                              <td className="py-2 px-3 text-right">{Math.abs(l.qty || 0)}</td>
                              <td className="py-2 px-3 text-right">
                                {formatBdt(Number(l.purchasePrice || 0))}
                              </td>
                              <td className="py-2 px-3 text-right font-bold">
                                {formatBdt(Math.abs(l.qty || 0) * Number(l.purchasePrice || 0))}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {drilldownData?.companyPurchases && drilldownData.companyPurchases.length > 0 && (
                  <div>
                    <h3 className="font-bold text-slate-800 dark:text-slate-100 mb-2">
                      Fixed Asset Purchases ({drilldownData.companyPurchases.length})
                    </h3>
                    <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 dark:bg-slate-800 text-[11px] uppercase text-slate-500">
                          <tr>
                            <th className="py-2 px-3">Date</th>
                            <th className="py-2 px-3">Item</th>
                            <th className="py-2 px-3">Category</th>
                            <th className="py-2 px-3 text-right">Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {drilldownData.companyPurchases.map((p) => (
                            <tr key={p.id}>
                              <td className="py-2 px-3">{p.date}</td>
                              <td className="py-2 px-3 font-semibold">{p.itemName}</td>
                              <td className="py-2 px-3">{p.category}</td>
                              <td className="py-2 px-3 text-right font-bold">{formatBdt(p.amount)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {drilldownData?.companyLosses && drilldownData.companyLosses.length > 0 && (
                  <div>
                    <h3 className="font-bold text-slate-800 dark:text-slate-100 mb-2">
                      Company Losses ({drilldownData.companyLosses.length})
                    </h3>
                    <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 dark:bg-slate-800 text-[11px] uppercase text-slate-500">
                          <tr>
                            <th className="py-2 px-3">Date</th>
                            <th className="py-2 px-3">Type</th>
                            <th className="py-2 px-3">Description</th>
                            <th className="py-2 px-3 text-right">Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {drilldownData.companyLosses.map((l) => (
                            <tr key={l.id}>
                              <td className="py-2 px-3">{l.date}</td>
                              <td className="py-2 px-3 font-semibold">{l.type}</td>
                              <td className="py-2 px-3 text-slate-500">{l.description || '—'}</td>
                              <td className="py-2 px-3 text-right font-bold text-rose-600">
                                {formatBdt(l.amount)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {(!drilldownData ||
                  (drilldownData.orders.length === 0 &&
                    drilldownData.expenses.length === 0 &&
                    drilldownData.incomes.length === 0 &&
                    drilldownData.stockLogs.length === 0 &&
                    drilldownData.companyPurchases.length === 0 &&
                    drilldownData.companyLosses.length === 0)) && (
                  <div className="p-6 rounded-xl bg-slate-50 dark:bg-slate-800/40 text-center text-slate-400">
                    No underlying transactions recorded in this date range.
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
