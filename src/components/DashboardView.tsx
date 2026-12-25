import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Boxes,
  Calculator,
  Calendar,
  CheckCircle2,
  Clock,
  Coins,
  CreditCard,
  Database,
  FileWarning,
  Landmark,
  Layers,
  Package,
  PackageCheck,
  PackageMinus,
  PackagePlus,
  Plane,
  PlusCircle,
  Receipt,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Trash2,
  TrendingUp,
  Truck,
  UserPlus,
  Wallet,
  X,
} from 'lucide-react';
import {
  collection,
  getDocs,
  isBreakerOrQuotaStopError,
  limit,
  query,
} from '../firebase/meteredFirestore';
import type {
  FinAccount,
  FinDailySummaryDoc,
  FinGlobalSummaryDoc,
  FinNumberDisplayFormat,
  PreOrderStats,
  Product,
  RolePermissionsMap,
  SubBrand,
  UserProfile,
} from '../types';
import { type InventoryDashboardSummary } from '../firebase/db';
import {
  estimateRebuildSummaryReads,
  getCachedDashboardInventorySummary,
  isDashboardInventoryCacheFresh,
  loadDashboardInventorySummaryOnce,
  onDashboardInventorySummaryChange,
  rebuildDashboardSummariesManual,
  subscribeDashboardInventorySummary,
  type DashboardInventorySummaryDoc,
  type DashboardOverviewSalesSnapshot,
  type RebuildSummaryEstimate,
} from '../firebase/dashboardSummary';
import {
  canUserViewDashboardFinance,
  computeDashboardOverviewMetrics,
  getCachedFinNumberFormat,
  loadDashboardOverviewData,
  resetDashboardOverviewCache,
  type DashboardSuppliersSummary,
} from '../firebase/dashboardOverview';
import { hasPermission } from '../preOrders/constants';
import { auth, db } from '../firebase/config';
import { formatDhakaTimeHHmm, getDhakaIsoDate, getDhakaMonthPrefix } from '../utils/dhakaDate';
import {
  formatBrandBadgeMeta,
  getSellingSubBrands,
  getUserAllowedSubBrandIds,
  isLegacySatCode,
  normalizeSubBrandCode,
} from '../utils/subBrands';
import { formatDigits, formatFinInteger } from '../finance/format';
import { useToast } from '../design-system';
import DashboardMetricCard from './DashboardMetricCard';

interface DashboardViewProps {
  products: Product[];
  user: UserProfile | null;
  rolePermissions?: RolePermissionsMap | null;
  onNavigateToTab: (tab: string, subAction?: string, initialId?: string | null) => void;
  onUserUpdate: () => void;
  subBrands?: SubBrand[];
  globalBrandFilter?: string;
  onGlobalBrandFilterChange?: (brandFilter: string) => void;
  inventorySummary?: InventoryDashboardSummary | null;
  onInventorySummaryUpdated?: (summary: InventoryDashboardSummary) => void;
  pendingProductsBadgeCount?: number;
  pendingUsersCount?: number | null;
}

interface SectionHeadingProps {
  title: string;
  subtitle?: string;
  rightSlot?: React.ReactNode;
}

function SectionHeading({ title, subtitle, rightSlot }: SectionHeadingProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
      <div className="flex items-baseline gap-2.5 min-w-0">
        <h2 className="text-sm font-extrabold tracking-tight text-slate-800 dark:text-slate-100">
          {title}
        </h2>
        {subtitle && (
          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
            {subtitle}
          </span>
        )}
      </div>
      {rightSlot && <div className="shrink-0">{rightSlot}</div>}
    </div>
  );
}

export default function DashboardView({
  products: _products,
  user,
  rolePermissions = null,
  onNavigateToTab,
  onUserUpdate: _onUserUpdate,
  subBrands = [],
  globalBrandFilter = 'ALL',
  onGlobalBrandFilterChange,
  inventorySummary: _legacyInventorySummary = null,
  onInventorySummaryUpdated: _onLegacyInventorySummaryUpdated,
  pendingProductsBadgeCount,
  pendingUsersCount = null,
}: DashboardViewProps) {
  const { showToast } = useToast();
  const isSuperAdmin =
    user?.role === 'superadmin' || (user?.role as string) === 'super_admin';
  const isAdminOrSuperAdmin = user?.role === 'admin' || isSuperAdmin;
  const canViewFinance = canUserViewDashboardFinance(user, rolePermissions);
  const canViewPreOrders = useMemo(
    () => (user ? hasPermission(user, rolePermissions, 'preOrderView') : false),
    [user, rolePermissions]
  );

  // State backed by budgeted summary documents (<= 10 reads on initial mount, 0 within 3m)
  const [invSummary, setInvSummary] = useState<DashboardInventorySummaryDoc | null>(
    () => getCachedDashboardInventorySummary()
  );
  const [salesOverview, setSalesOverview] = useState<DashboardOverviewSalesSnapshot | null>(null);
  const [preOrderStats, setPreOrderStats] = useState<PreOrderStats | null>(null);
  const [finGlobal, setFinGlobal] = useState<FinGlobalSummaryDoc | null>(null);
  const [finGlobalError, setFinGlobalError] = useState<string | null>(null);
  const [finDailyToday, setFinDailyToday] = useState<FinDailySummaryDoc | null>(null);
  const [finDailyLoaded, setFinDailyLoaded] = useState<boolean>(false);
  const [finDailyError, setFinDailyError] = useState<string | null>(null);
  const [finAccounts, setFinAccounts] = useState<FinAccount[]>([]);
  const [finAccountsLoaded, setFinAccountsLoaded] = useState<boolean>(false);
  const [finAccountsError, setFinAccountsError] = useState<string | null>(null);
  const [suppliersSummary, setSuppliersSummary] = useState<DashboardSuppliersSummary | null>(null);
  const [suppliersSummaryLoaded, setSuppliersSummaryLoaded] = useState<boolean>(false);
  const [suppliersSummaryError, setSuppliersSummaryError] = useState<string | null>(null);
  const [numberFormat, setNumberFormat] = useState<FinNumberDisplayFormat>(() =>
    getCachedFinNumberFormat()
  );

  const [loadingData, setLoadingData] = useState<boolean>(
    () => !isDashboardInventoryCacheFresh() && !getCachedDashboardInventorySummary()
  );
  const [refreshingDashboard, setRefreshingDashboard] = useState(false);
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [lastUpdatedMs, setLastUpdatedMs] = useState<number>(
    () => getCachedDashboardInventorySummary()?.updatedAt || 0
  );

  // Modals (all 0 reads until clicked)
  const [showLowStockPreview, setShowLowStockPreview] = useState(false);
  const [showOtpModal, setShowOtpModal] = useState(false);
  const [liveLoginCodes, setLiveLoginCodes] = useState<any[]>([]);
  const [loadingCodes, setLoadingCodes] = useState(false);

  const [showRebuildModal, setShowRebuildModal] = useState(false);
  const [rebuildEstimate, setRebuildEstimate] = useState<RebuildSummaryEstimate | null>(null);
  const [estimatingRebuild, setEstimatingRebuild] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);

  useEffect(() => {
    if (!isSuperAdmin || !auth?.currentUser) {
      setLiveLoginCodes([]);
      setShowOtpModal(false);
    }
  }, [isSuperAdmin]);

  // Budgeted Dashboard load:
  // - Initial open: 1 inventory listener (or cached if <3m) + 1 batched sales_overview (<=3 docs)
  //   + 1 preOrderStats/summary (if permitted) + fin summary/settings (only if Super Admin & finView) <= 8 reads total
  // - Reopen within 3 minutes: 0 reads
  // - 0 collection scans, 0 auto-refresh/polling
  useEffect(() => {
    if (!auth?.currentUser || !user?.id) {
      setLoadingData(false);
      return;
    }
    let cancelled = false;
    setDashboardError(null);

    const invFresh = isDashboardInventoryCacheFresh();
    const unsubscribeInventory = invFresh
      ? onDashboardInventorySummaryChange((summaryDoc) => {
          if (cancelled) return;
          setInvSummary(summaryDoc);
          if (summaryDoc?.updatedAt) {
            setLastUpdatedMs((prev) => Math.max(prev, summaryDoc.updatedAt));
          }
        })
      : subscribeDashboardInventorySummary(
          (summaryDoc) => {
            if (cancelled) return;
            setInvSummary(summaryDoc);
            if (summaryDoc?.updatedAt) {
              setLastUpdatedMs((prev) => Math.max(prev, summaryDoc.updatedAt));
            }
            setLoadingData(false);
          },
          (err: any) => {
            if (cancelled) return;
            if (isBreakerOrQuotaStopError(err)) {
              const msg = err?.message || 'Firestore read guard stopped repeated requests.';
              setDashboardError(msg);
              showToast(msg, 'error');
            }
            setLoadingData(false);
          }
        );

    void loadDashboardOverviewData({
      user,
      rolePermissions,
      forceRefresh: false,
    })
      .then((bundle) => {
        if (cancelled) return;
        if (bundle.invSummary) setInvSummary(bundle.invSummary);
        setSalesOverview(bundle.salesOverview);
        setPreOrderStats(bundle.preOrderStats);
        setFinGlobal(bundle.finGlobal);
        setFinGlobalError(bundle.finGlobalError);
        setFinDailyToday(bundle.finDailyToday);
        setFinDailyLoaded(bundle.finDailyLoaded);
        setFinDailyError(bundle.finDailyError);
        setFinAccounts(bundle.finAccounts);
        setFinAccountsLoaded(bundle.finAccountsLoaded);
        setFinAccountsError(bundle.finAccountsError);
        setSuppliersSummary(bundle.suppliersSummary);
        setSuppliersSummaryLoaded(bundle.suppliersSummaryLoaded);
        setSuppliersSummaryError(bundle.suppliersSummaryError);
        setNumberFormat(bundle.numberFormat);
        const latestTs = Math.max(
          bundle.invSummary?.updatedAt || 0,
          bundle.salesOverview?.todayDoc?.updatedAt || 0,
          bundle.salesOverview?.monthDoc?.updatedAt || 0,
          bundle.preOrderStats?.lastUpdatedAt || 0,
          bundle.fetchedAt || 0
        );
        if (latestTs > 0) {
          setLastUpdatedMs((prev) => Math.max(prev, latestTs));
        }
      })
      .catch((err: any) => {
        if (cancelled) return;
        if (isBreakerOrQuotaStopError(err)) {
          const msg = err?.message || 'Firestore read guard stopped repeated requests.';
          setDashboardError(msg);
          showToast(msg, 'error');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingData(false);
      });

    return () => {
      cancelled = true;
      unsubscribeInventory();
    };
  }, [user?.id, user?.role, canViewFinance, canViewPreOrders, showToast]);

  // Manual Refresh button: re-reads ONLY summary docs
  const handleRefreshSummaryDocs = useCallback(async () => {
    if (!auth?.currentUser || !user?.id || refreshingDashboard) return;
    setRefreshingDashboard(true);
    setDashboardError(null);
    try {
      const bundle = await loadDashboardOverviewData({
        user,
        rolePermissions,
        forceRefresh: true,
      });
      setInvSummary(bundle.invSummary);
      setSalesOverview(bundle.salesOverview);
      setPreOrderStats(bundle.preOrderStats);
      setFinGlobal(bundle.finGlobal);
      setFinGlobalError(bundle.finGlobalError);
      setFinDailyToday(bundle.finDailyToday);
      setFinDailyLoaded(bundle.finDailyLoaded);
      setFinDailyError(bundle.finDailyError);
      setFinAccounts(bundle.finAccounts);
      setFinAccountsLoaded(bundle.finAccountsLoaded);
      setFinAccountsError(bundle.finAccountsError);
      setSuppliersSummary(bundle.suppliersSummary);
      setSuppliersSummaryLoaded(bundle.suppliersSummaryLoaded);
      setSuppliersSummaryError(bundle.suppliersSummaryError);
      setNumberFormat(bundle.numberFormat);
      setLastUpdatedMs(Date.now());
    } catch (err: any) {
      if (isBreakerOrQuotaStopError(err)) {
        const msg = err?.message || 'Firestore read guard stopped repeated requests.';
        setDashboardError(msg);
        showToast(msg, 'error');
      } else {
        showToast(err?.message || 'Failed to refresh dashboard summary.', 'error');
      }
    } finally {
      setRefreshingDashboard(false);
    }
  }, [user, rolePermissions, refreshingDashboard, showToast]);

  // Immediately clear stale dashboard state if caches are cleared in the same tab
  useEffect(() => {
    const onCachesCleared = () => {
      resetDashboardOverviewCache();
      setInvSummary(null);
      setSalesOverview(null);
      setPreOrderStats(null);
      setFinGlobal(null);
      setFinGlobalError(null);
      setFinDailyToday(null);
      setFinDailyLoaded(false);
      setFinDailyError(null);
      setFinAccounts([]);
      setFinAccountsLoaded(false);
      setFinAccountsError(null);
      setSuppliersSummary(null);
      setSuppliersSummaryLoaded(false);
      setSuppliersSummaryError(null);
      setLastUpdatedMs(Date.now());
      if (auth?.currentUser && user?.id) {
        void loadDashboardOverviewData({
          user,
          rolePermissions,
          forceRefresh: true,
        })
          .then((bundle) => {
            setInvSummary(bundle.invSummary);
            setSalesOverview(bundle.salesOverview);
            setPreOrderStats(bundle.preOrderStats);
            setFinGlobal(bundle.finGlobal);
            setFinGlobalError(bundle.finGlobalError);
            setFinDailyToday(bundle.finDailyToday);
            setFinDailyLoaded(bundle.finDailyLoaded);
            setFinDailyError(bundle.finDailyError);
            setFinAccounts(bundle.finAccounts);
            setFinAccountsLoaded(bundle.finAccountsLoaded);
            setFinAccountsError(bundle.finAccountsError);
            setSuppliersSummary(bundle.suppliersSummary);
            setSuppliersSummaryLoaded(bundle.suppliersSummaryLoaded);
            setSuppliersSummaryError(bundle.suppliersSummaryError);
            setNumberFormat(bundle.numberFormat);
          })
          .catch(() => null);
      }
    };
    window.addEventListener('sat:data-caches-cleared', onCachesCleared);
    return () => window.removeEventListener('sat:data-caches-cleared', onCachesCleared);
  }, [user, rolePermissions]);

  // Manual-only live login codes check (0 reads on mount)
  const handleFetchLiveLoginCodes = useCallback(async () => {
    if (!isSuperAdmin || !auth?.currentUser || loadingCodes) return;
    setLoadingCodes(true);
    try {
      const codesSnap = await getDocs(query(collection(db, 'liveLoginCodes'), limit(20)));
      const codes: any[] = [];
      codesSnap.forEach((docSnap) => codes.unshift({ id: docSnap.id, ...docSnap.data() }));
      setLiveLoginCodes(codes);
    } catch (err: any) {
      showToast(err?.message || 'Failed to load active login codes.', 'error');
    } finally {
      setLoadingCodes(false);
    }
  }, [isSuperAdmin, loadingCodes, showToast]);

  const handleOpenRebuildModal = useCallback(async () => {
    if (!isSuperAdmin || !auth?.currentUser) return;
    setShowRebuildModal(true);
    setEstimatingRebuild(true);
    try {
      const estimate = await estimateRebuildSummaryReads();
      setRebuildEstimate(estimate);
    } catch {
      const nowMs = Date.now();
      setRebuildEstimate({
        estimatedProducts: 500,
        estimatedOrders: 500,
        estimatedTotalReads: 1000,
        productsLimit: 500,
        ordersLimit: 500,
        dateIsos: [getDhakaIsoDate(nowMs)],
        monthPrefix: getDhakaMonthPrefix(nowMs),
      });
    } finally {
      setEstimatingRebuild(false);
    }
  }, [isSuperAdmin]);

  const handleConfirmRebuild = useCallback(async () => {
    if (!isSuperAdmin || !user?.id || rebuilding) return;
    setRebuilding(true);
    try {
      const res = await rebuildDashboardSummariesManual(user.id);
      setInvSummary(res.inventory);
      await handleRefreshSummaryDocs();
      showToast(
        `Summary rebuilt (${res.productsRead} products, ${res.ordersRead} orders read).`,
        'success'
      );
      setShowRebuildModal(false);
    } catch (err: any) {
      showToast(err?.message || 'Failed to rebuild dashboard summaries.', 'error');
    } finally {
      setRebuilding(false);
    }
  }, [isSuperAdmin, user?.id, rebuilding, handleRefreshSummaryDocs, showToast]);

  const sellingBrandsList = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: false }),
    [subBrands]
  );

  const userBrandAccessKey = Array.isArray(user?.subBrandAccess)
    ? user.subBrandAccess.join(',')
    : '';
  const subBrandsKey = useMemo(
    () => subBrands.map((sb) => `${sb.shortCode}:${sb.active ? 1 : 0}`).join(','),
    [subBrands]
  );

  const allowedBrandIds = useMemo(() => {
    if (isSuperAdmin) {
      return sellingBrandsList.map((sb) => sb.shortCode);
    }
    const explicit = Array.isArray(user?.subBrandAccess)
      ? Array.from(
          new Set(
            user.subBrandAccess
              .map((b) => normalizeSubBrandCode(b))
              .filter((b) => Boolean(b) && !isLegacySatCode(b))
          )
        )
      : [];
    if (explicit.length > 0) {
      return explicit;
    }
    return getUserAllowedSubBrandIds(user, subBrands, { includeInactive: true });
  }, [isSuperAdmin, user?.id, user?.role, userBrandAccessKey, subBrandsKey, sellingBrandsList]);

  const visibleBrandOptions = useMemo(() => {
    if (isAdminOrSuperAdmin) return sellingBrandsList;
    if (allowedBrandIds.length === 0) return sellingBrandsList;
    return sellingBrandsList.filter((sb) => allowedBrandIds.includes(sb.shortCode));
  }, [isAdminOrSuperAdmin, sellingBrandsList, allowedBrandIds]);

  const effectiveBrandScope = useMemo(() => {
    if (isSuperAdmin) return globalBrandFilter || 'ALL';
    if (!globalBrandFilter || globalBrandFilter === 'ALL') return 'ALL';
    const normalized = normalizeSubBrandCode(globalBrandFilter);
    if (!normalized || isLegacySatCode(normalized)) return '__DENIED__';
    return allowedBrandIds.includes(normalized) ? normalized : '__DENIED__';
  }, [isSuperAdmin, globalBrandFilter, allowedBrandIds]);

  const scopeBadgeMeta = useMemo(() => {
    if (!globalBrandFilter || globalBrandFilter === 'ALL') return null;
    if (globalBrandFilter === 'LEGACY_SAT') return formatBrandBadgeMeta('SAT', subBrands);
    return formatBrandBadgeMeta(globalBrandFilter, subBrands);
  }, [globalBrandFilter, subBrands]);

  const metrics = useMemo(
    () =>
      computeDashboardOverviewMetrics({
        invSummary,
        salesOverview,
        preOrderStats,
        finGlobal,
        finGlobalError,
        finDailyToday,
        finDailyLoaded,
        finDailyError,
        finAccounts,
        finAccountsLoaded,
        finAccountsError,
        suppliersSummary,
        suppliersSummaryLoaded,
        suppliersSummaryError,
        brandScope: effectiveBrandScope,
        isSuperAdmin,
        canViewFinance,
        canViewPreOrders,
        allowedBrandIds,
        pendingProductsBadgeCount,
        pendingUsersCount,
      }),
    [
      invSummary,
      salesOverview,
      preOrderStats,
      finGlobal,
      finGlobalError,
      finDailyToday,
      finDailyLoaded,
      finDailyError,
      finAccounts,
      finAccountsLoaded,
      finAccountsError,
      suppliersSummary,
      suppliersSummaryLoaded,
      suppliersSummaryError,
      effectiveBrandScope,
      isSuperAdmin,
      canViewFinance,
      canViewPreOrders,
      allowedBrandIds,
      pendingProductsBadgeCount,
      pendingUsersCount,
    ]
  );

  const updatedTimeLabel = useMemo(() => {
    if (lastUpdatedMs <= 0) return '--:--';
    return formatDigits(formatDhakaTimeHHmm(lastUpdatedMs), numberFormat);
  }, [lastUpdatedMs, numberFormat]);

  const orderCountLabel = (count: number | null): string | null => {
    if (count === null || !Number.isFinite(count)) return null;
    return `${formatFinInteger(count, numberFormat)}টি অর্ডার`;
  };

  if (loadingData) {
    return (
      <div className="flex items-center justify-center min-h-[420px]">
        <div className="flex flex-col items-center gap-3">
          <div className="w-9 h-9 border-4 border-[#D4AF37] border-t-transparent rounded-full animate-spin" />
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
            Loading Sky Inventory Overview...
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 w-full max-w-[1920px] mx-auto pb-10">
      {/* Compact Frosted Glass Header */}
      <div className="relative overflow-hidden rounded-2xl bg-white/80 dark:bg-slate-900/70 backdrop-blur-md border border-slate-200/80 dark:border-white/10 p-4 sm:p-5 shadow-xs">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -right-12 -top-12 w-48 h-48 rounded-full bg-amber-400/10 dark:bg-[#D4AF37]/10 blur-2xl"
        />
        <div className="relative flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl sm:text-2xl font-black tracking-tight text-slate-900 dark:text-white">
                Sky Inventory Overview
              </h1>
              {scopeBadgeMeta ? (
                <span
                  style={scopeBadgeMeta.badgeStyle}
                  className="px-2 py-0.5 text-[11px] font-bold rounded-md border"
                >
                  {scopeBadgeMeta.label}
                </span>
              ) : (
                <span className="px-2 py-0.5 text-[11px] font-semibold rounded-md bg-slate-100/90 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700/80">
                  {isSuperAdmin ? 'সব ব্র্যান্ড' : 'বরাদ্দকৃত ব্র্যান্ড'}
                </span>
              )}
              <span className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                <Clock size={12} />
                Updated {updatedTimeLabel}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              এক নজরে দৈনিক ও মাসিক ব্যবসা — মূল ইনভেন্টরি (SAT) এবং ব্র্যান্ড অনুযায়ী বিক্রয়।
            </p>
          </div>

          {/* Header Actions & Brand Scope Selector */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Brand Scope Selector */}
            {onGlobalBrandFilterChange && (
              !isAdminOrSuperAdmin && visibleBrandOptions.length === 1 ? (
                <div
                  className="px-2.5 py-1.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5"
                  style={
                    formatBrandBadgeMeta(visibleBrandOptions[0].shortCode, subBrands).badgeStyle
                  }
                >
                  <span>
                    {visibleBrandOptions[0].name} ({visibleBrandOptions[0].shortCode})
                  </span>
                </div>
              ) : (
                <select
                  value={globalBrandFilter || 'ALL'}
                  onChange={(e) => onGlobalBrandFilterChange(e.target.value)}
                  aria-label="Selling Brand Scope"
                  className="h-9 bg-white/90 dark:bg-slate-950/90 border border-slate-200 dark:border-slate-700/80 rounded-xl px-3 text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-[#D4AF37] cursor-pointer"
                >
                  <option value="ALL">All Selling Brands</option>
                  {visibleBrandOptions.map((sb) => (
                    <option key={sb.shortCode} value={sb.shortCode}>
                      {sb.name} ({sb.shortCode})
                    </option>
                  ))}
                  {isAdminOrSuperAdmin && (
                    <option value="LEGACY_SAT">Legacy Records (SAT)</option>
                  )}
                </select>
              )
            )}

            <button
              type="button"
              onClick={() => void handleRefreshSummaryDocs()}
              disabled={refreshingDashboard}
              className="h-9 inline-flex items-center gap-1.5 px-3 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100/90 dark:bg-slate-800/90 hover:bg-slate-200/90 dark:hover:bg-slate-700 rounded-xl border border-slate-200/70 dark:border-slate-700/70 transition-colors cursor-pointer disabled:opacity-60"
              title="সামারি ডকুমেন্ট পুনরায় লোড করো"
            >
              <RefreshCw size={14} className={refreshingDashboard ? 'animate-spin' : ''} />
              Refresh
            </button>

            <button
              type="button"
              onClick={() => onNavigateToTab('orders', 'create')}
              className="h-9 inline-flex items-center gap-1.5 px-3.5 text-xs font-bold text-slate-950 bg-[#D4AF37] hover:bg-amber-400 rounded-xl shadow-xs transition-colors cursor-pointer"
            >
              <PlusCircle size={14} />
              + New Order
            </button>

            <button
              type="button"
              onClick={() => onNavigateToTab('products', 'create')}
              className="h-9 inline-flex items-center gap-1.5 px-3.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100/90 dark:bg-slate-800/90 hover:bg-slate-200/90 dark:hover:bg-slate-700 rounded-xl border border-slate-200/70 dark:border-slate-700/70 transition-colors cursor-pointer"
            >
              <Package size={14} />
              Add Product
            </button>

            {isSuperAdmin && (
              <>
                <button
                  type="button"
                  onClick={() => void handleOpenRebuildModal()}
                  className="h-9 inline-flex items-center gap-1.5 px-3 text-xs font-semibold text-amber-800 dark:text-amber-300 bg-amber-50/90 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 rounded-xl border border-amber-200/80 dark:border-amber-800/60 transition-colors cursor-pointer"
                  title="সামারি ডকুমেন্ট পুনরায় তৈরি করো"
                >
                  <Database size={13} />
                  Rebuild summary
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowOtpModal(true);
                    void handleFetchLiveLoginCodes();
                  }}
                  className="h-9 inline-flex items-center gap-1.5 px-3 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100/90 dark:bg-slate-800/90 hover:bg-slate-200/90 dark:hover:bg-slate-700 rounded-xl border border-slate-200/70 dark:border-slate-700/70 transition-colors cursor-pointer"
                  title="স্টাফ লগইন OTP কোড দেখো"
                >
                  <ShieldCheck size={13} className="text-amber-500" />
                  OTP Codes
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Circuit Breaker / Quota Stop Error */}
      {dashboardError && (
        <div className="bg-rose-50/90 dark:bg-rose-950/40 backdrop-blur-md border border-rose-200 dark:border-rose-900/60 rounded-2xl px-4 py-3 flex items-center justify-between gap-3 text-xs text-rose-800 dark:text-rose-200">
          <div className="flex items-center gap-2 font-medium">
            <AlertCircle size={15} className="shrink-0 text-rose-600 dark:text-rose-400" />
            <span>{dashboardError}</span>
          </div>
          <button
            type="button"
            onClick={() => void handleRefreshSummaryDocs()}
            className="px-3 py-1 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700 cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Missing Summary Docs Notice (Super Admin actionable) */}
      {isSuperAdmin && metrics.hasMissingSummaryDocs && (
        <div className="bg-amber-50/85 dark:bg-amber-950/35 backdrop-blur-md border border-amber-200/90 dark:border-amber-800/60 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-2 font-medium">
            <FileWarning size={15} className="shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              কিছু সামারি ডকুমেন্ট অনুপস্থিত ({metrics.missingSummaryDocs.join(', ')}) — Rebuild summary চালাও
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleOpenRebuildModal()}
            className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold cursor-pointer shrink-0"
          >
            Rebuild summary
          </button>
        </div>
      )}

      {/* Staleness >24h Warning */}
      {metrics.isStaleOver24h && !metrics.hasMissingSummaryDocs && (
        <div className="bg-amber-50/75 dark:bg-amber-950/30 backdrop-blur-md border border-amber-200/80 dark:border-amber-800/50 rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-800 dark:text-amber-300">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle size={14} className="shrink-0 text-amber-600 dark:text-amber-400" />
            <span>সামারি তথ্য ২৪ ঘণ্টার বেশি পুরোনো — হালনাগাদ করতে Refresh ক্লিক করো।</span>
          </div>
          <button
            type="button"
            onClick={() => void handleRefreshSummaryDocs()}
            className="text-xs font-bold underline cursor-pointer shrink-0"
          >
            Refresh এখনই
          </button>
        </div>
      )}

      {/* Group (ক): বিক্রি (Sales) */}
      <section className="space-y-2.5" aria-label="বিক্রি">
        <SectionHeading
          title="(ক) বিক্রি"
          subtitle="আজ, গতকাল এবং চলতি মাসের সারসংক্ষেপ"
        />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 auto-rows-fr">
          <DashboardMetricCard
            label="আজ"
            value={metrics.todaySales}
            kind="currency"
            numberFormat={numberFormat}
            deltaPercent={metrics.vsYesterdayPercent}
            subline={orderCountLabel(metrics.todayOrdersCount)}
            accent="gold"
            icon={TrendingUp}
            onClick={() => onNavigateToTab('orders', 'list')}
          />
          <DashboardMetricCard
            label="গতকাল"
            value={metrics.yesterdaySales}
            kind="currency"
            numberFormat={numberFormat}
            subline={orderCountLabel(metrics.yesterdayOrdersCount)}
            accent="gold"
            icon={ShoppingBag}
            onClick={() => onNavigateToTab('orders', 'list')}
          />
          <DashboardMetricCard
            label="এই মাস"
            value={metrics.monthSales}
            kind="currency"
            numberFormat={numberFormat}
            subline={orderCountLabel(metrics.monthOrdersCount)}
            accent="gold"
            icon={Calendar}
            onClick={() => onNavigateToTab('orders', 'list')}
          />
          {metrics.showGzCard && (
            <DashboardMetricCard
              label="GZ আলাদা"
              value={metrics.gzTodaySales}
              kind="currency"
              numberFormat={numberFormat}
              subline={orderCountLabel(metrics.gzTodayOrders)}
              accent="amber"
              icon={Sparkles}
              onClick={() => onNavigateToTab('orders', 'list')}
            />
          )}
          {metrics.showRtxCard && (
            <DashboardMetricCard
              label="RTX আলাদা"
              value={metrics.rtxTodaySales}
              kind="currency"
              numberFormat={numberFormat}
              subline={orderCountLabel(metrics.rtxTodayOrders)}
              accent="sky"
              icon={Sparkles}
              onClick={() => onNavigateToTab('orders', 'list')}
            />
          )}
          <DashboardMetricCard
            label="গড় অর্ডার মূল্য"
            value={metrics.avgOrderValue}
            kind="currency"
            numberFormat={numberFormat}
            subline={
              metrics.todayOrdersCount === 0
                ? 'আজ অর্ডার নেই'
                : orderCountLabel(metrics.todayOrdersCount)
            }
            accent="violet"
            icon={Calculator}
            onClick={() => onNavigateToTab('orders', 'list')}
          />
        </div>
      </section>

      {/* Group (খ): বাকি (Due) */}
      <section className="space-y-2.5" aria-label="বাকি">
        <SectionHeading
          title="(খ) বাকি"
          subtitle="কাস্টমার বকেয়া ও কুরিয়ার পাওনা"
        />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 auto-rows-fr">
          <DashboardMetricCard
            label="মোট কাস্টমার বাকি"
            value={metrics.customerTotalDue}
            kind="currency"
            numberFormat={numberFormat}
            accent="rose"
            icon={Coins}
            onClick={() => onNavigateToTab('receivables')}
          />
          <DashboardMetricCard
            label="বাকি অর্ডারের সংখ্যা"
            value={metrics.dueOrdersCount}
            kind="integer"
            numberFormat={numberFormat}
            accent="amber"
            icon={Receipt}
            onClick={() => onNavigateToTab('receivables')}
          />
          <DashboardMetricCard
            label="কুরিয়ারের কাছে পাওনা"
            value={metrics.courierReceivable}
            kind="currency"
            numberFormat={numberFormat}
            accent="sky"
            icon={Truck}
            unavailableReason={metrics.finUnavailableReasons.courierReceivable}
            onClick={() =>
              onNavigateToTab(canViewFinance ? 'fin_courier' : 'receivables')
            }
          />
        </div>
      </section>

      {/* Group (গ): ইনভেন্টরি (Inventory — ALWAYS parent SAT, read-only) */}
      <section className="space-y-2.5" aria-label="ইনভেন্টরি">
        <SectionHeading
          title="(গ) ইনভেন্টরি"
          subtitle={
            isSuperAdmin
              ? 'মূল ইনভেন্টরি (SAT)'
              : 'মূল ইনভেন্টরি (SAT · কেবল দেখার জন্য)'
          }
          rightSlot={
            metrics.lowStockList.length > 0 ? (
              <button
                type="button"
                onClick={() => setShowLowStockPreview(true)}
                className="text-xs font-semibold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
              >
                কম স্টক তালিকা ({formatFinInteger(metrics.lowStockList.length, numberFormat)})
              </button>
            ) : null
          }
        />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 auto-rows-fr">
          <DashboardMetricCard
            label="মোট মূল্য (ক্রয়দামে)"
            value={metrics.invCostValuation}
            kind="currency"
            numberFormat={numberFormat}
            accent="sky"
            icon={Package}
            onClick={() => onNavigateToTab('products', 'catalog')}
          />
          <DashboardMetricCard
            label="মোট মূল্য (বিক্রয়মূল্যে)"
            value={metrics.invRetailValuation}
            kind="currency"
            numberFormat={numberFormat}
            accent="emerald"
            icon={TrendingUp}
            onClick={() => onNavigateToTab('products', 'catalog')}
          />
          <DashboardMetricCard
            label="মোট ইউনিট"
            value={metrics.invTotalUnits}
            kind="integer"
            numberFormat={numberFormat}
            accent="sky"
            icon={Boxes}
            onClick={() => onNavigateToTab('products', 'catalog')}
          />
          <DashboardMetricCard
            label="SKU সংখ্যা"
            value={metrics.invSkuCount}
            kind="integer"
            numberFormat={numberFormat}
            accent="violet"
            icon={Layers}
            onClick={() => onNavigateToTab('products', 'catalog')}
          />
          <DashboardMetricCard
            label="কম স্টক"
            value={metrics.invLowStockCount}
            kind="integer"
            numberFormat={numberFormat}
            accent="amber"
            icon={AlertTriangle}
            onClick={() => onNavigateToTab('products', 'catalog')}
          />
          <DashboardMetricCard
            label="স্টক শেষ"
            value={metrics.invOutOfStockCount}
            kind="integer"
            numberFormat={numberFormat}
            accent="rose"
            icon={PackageMinus}
            onClick={() => onNavigateToTab('products', 'out_of_stock')}
          />
        </div>
      </section>

      {/* Group (ঘ): অনুমোদন (Approvals) */}
      <section className="space-y-2.5" aria-label="অনুমোদন">
        <SectionHeading
          title="(ঘ) অনুমোদন"
          subtitle="পণ্য ও সাইন-আপ অনুমোদন সারি"
        />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 auto-rows-fr">
          <DashboardMetricCard
            label="Pending Approvals"
            value={metrics.pendingProductsCount}
            kind="integer"
            numberFormat={numberFormat}
            accent="amber"
            icon={CheckCircle2}
            onClick={() =>
              onNavigateToTab('products', isSuperAdmin ? 'pending' : 'catalog')
            }
          />
          <DashboardMetricCard
            label="Deletion Requests"
            value={metrics.deletionRequestsCount}
            kind="integer"
            numberFormat={numberFormat}
            accent="rose"
            icon={Trash2}
            onClick={() =>
              onNavigateToTab('products', isSuperAdmin ? 'deletion_requests' : 'catalog')
            }
          />
          <DashboardMetricCard
            label="নতুন সাইন-আপ অনুরোধ"
            value={metrics.pendingSignupsCount}
            kind="integer"
            numberFormat={numberFormat}
            accent="violet"
            icon={UserPlus}
            onClick={() =>
              onNavigateToTab('users', isSuperAdmin ? 'pending' : 'registry')
            }
          />
        </div>
      </section>

      {/* Group (ঙ): প্রি-অর্ডার (Pre-Orders) */}
      <section className="space-y-2.5" aria-label="প্রি-অর্ডার">
        <SectionHeading
          title="(ঙ) প্রি-অর্ডার"
          subtitle="চলমান অর্ডার, পেমেন্ট যাচাই ও শিপমেন্ট"
        />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 auto-rows-fr">
          <DashboardMetricCard
            label="চালু প্রি-অর্ডার"
            value={metrics.preOrderActiveCount}
            kind="integer"
            numberFormat={numberFormat}
            accent="emerald"
            icon={PackagePlus}
            onClick={() =>
              onNavigateToTab(canViewPreOrders ? 'preorder_overview' : 'dashboard')
            }
          />
          <DashboardMetricCard
            label="পেমেন্টের অপেক্ষায়"
            value={metrics.preOrderPendingPaymentCount}
            kind="integer"
            numberFormat={numberFormat}
            accent="amber"
            icon={Clock}
            onClick={() =>
              onNavigateToTab(canViewPreOrders ? 'preorder_payments' : 'dashboard')
            }
          />
          <DashboardMetricCard
            label="মোট বাকি"
            value={metrics.preOrderTotalDue}
            kind="currency"
            numberFormat={numberFormat}
            accent="rose"
            icon={Coins}
            onClick={() =>
              onNavigateToTab(canViewPreOrders ? 'preorder_list' : 'dashboard')
            }
          />
          <DashboardMetricCard
            label="শিপমেন্টে"
            value={metrics.preOrderShipmentCount}
            kind="integer"
            numberFormat={numberFormat}
            accent="sky"
            icon={Plane}
            onClick={() =>
              onNavigateToTab(canViewPreOrders ? 'preorder_overview' : 'dashboard')
            }
          />
          <DashboardMetricCard
            label="এই মাসে ডেলিভারি"
            value={metrics.preOrderDeliveredThisMonth}
            kind="integer"
            numberFormat={numberFormat}
            accent="emerald"
            icon={PackageCheck}
            onClick={() =>
              onNavigateToTab(canViewPreOrders ? 'preorder_overview' : 'dashboard')
            }
          />
        </div>
      </section>

      {/* Group (চ): টাকা (Money — strictly Super Admin AND finView; completely hidden otherwise) */}
      {canViewFinance && (
        <section className="space-y-2.5" aria-label="টাকা">
          <SectionHeading
            title="(চ) টাকা"
            subtitle="হিসাব ব্যালেন্স, দৈনিক আয়-ব্যয় ও সাপ্লায়ার দেনা"
          />
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 auto-rows-fr">
            <DashboardMetricCard
              label="মোট ব্যালেন্স"
              value={metrics.finTotalBalance}
              kind="currency"
              numberFormat={numberFormat}
              accent="emerald"
              icon={Wallet}
              unavailableReason={metrics.finUnavailableReasons.totalBalance}
              onClick={() => onNavigateToTab('fin_accounts')}
            />
            <DashboardMetricCard
              label="City Bank"
              value={metrics.finCityBankBalance}
              kind="currency"
              numberFormat={numberFormat}
              accent="sky"
              icon={Landmark}
              unavailableReason={metrics.finUnavailableReasons.cityBank}
              onClick={() => onNavigateToTab('fin_accounts')}
            />
            <DashboardMetricCard
              label="ওয়ালেট মোট"
              value={metrics.finWalletTotal}
              kind="currency"
              numberFormat={numberFormat}
              accent="violet"
              icon={CreditCard}
              unavailableReason={metrics.finUnavailableReasons.walletTotal}
              onClick={() => onNavigateToTab('fin_accounts')}
            />
            <DashboardMetricCard
              label="আজকের আয়"
              value={metrics.finTodayIncome}
              kind="currency"
              numberFormat={numberFormat}
              accent="emerald"
              icon={ArrowUpRight}
              unavailableReason={metrics.finUnavailableReasons.todayIncome}
              onClick={() => onNavigateToTab('fin_income_expense')}
            />
            <DashboardMetricCard
              label="আজকের খরচ"
              value={metrics.finTodayExpense}
              kind="currency"
              numberFormat={numberFormat}
              accent="rose"
              icon={ArrowDownRight}
              unavailableReason={metrics.finUnavailableReasons.todayExpense}
              onClick={() => onNavigateToTab('fin_income_expense')}
            />
            <DashboardMetricCard
              label="সাপ্লায়ার দেনা"
              value={metrics.finSupplierPayable}
              kind="currency"
              numberFormat={numberFormat}
              accent="amber"
              icon={Receipt}
              unavailableReason={metrics.finUnavailableReasons.supplierPayable}
              onClick={() => onNavigateToTab('suppliers')}
            />
          </div>
        </section>
      )}

      {/* Low Stock Top 20 Preview Modal (reads invSummary.lowStockList, 0 extra reads) */}
      {showLowStockPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border border-slate-200 dark:border-white/10 rounded-2xl max-w-lg w-full p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <AlertTriangle size={18} className="text-amber-500" />
                  কম স্টক SKU তালিকা ({formatFinInteger(metrics.lowStockList.length, numberFormat)} /{' '}
                  {formatFinInteger(metrics.invLowStockCount || 0, numberFormat)})
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  সামারি ডকুমেন্ট থেকে লোড হয়েছে (০ অতিরিক্ত রিড)।
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowLowStockPreview(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-4 max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {metrics.lowStockList.map((item) => (
                <div
                  key={item.id}
                  onClick={() => {
                    setShowLowStockPreview(false);
                    onNavigateToTab('products', 'view', item.id);
                  }}
                  className="py-2.5 px-2 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 rounded-lg cursor-pointer"
                >
                  <span className="text-xs font-medium text-slate-900 dark:text-white truncate">
                    {item.name}
                  </span>
                  <span className="text-xs font-mono shrink-0 text-amber-600 dark:text-amber-400 font-bold tabular-nums">
                    {formatFinInteger(item.qty, numberFormat)} / min{' '}
                    {formatFinInteger(item.reorderLevel, numberFormat)}
                  </span>
                </div>
              ))}
            </div>

            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowLowStockPreview(false);
                  onNavigateToTab('products', 'catalog');
                }}
                className="px-4 py-2 text-xs font-bold rounded-xl bg-[#D4AF37] hover:bg-amber-400 text-slate-950 cursor-pointer"
              >
                সব পণ্য দেখো
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Super Admin: Live Staff Login OTP Codes Modal (0 reads on mount) */}
      {isSuperAdmin && showOtpModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border border-slate-200 dark:border-white/10 rounded-2xl max-w-md w-full p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <ShieldCheck size={18} className="text-amber-500" />
                  Live Staff Login Codes
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Super Admin only · সক্রিয় OTP কোড
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowOtpModal(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-4 space-y-2 max-h-72 overflow-y-auto">
              {loadingCodes ? (
                <div className="py-6 text-center text-xs text-slate-500">লোড হচ্ছে...</div>
              ) : liveLoginCodes.filter(
                  (c) => c.otpCode && (!c.expiresAt || c.expiresAt > Date.now())
                ).length > 0 ? (
                liveLoginCodes
                  .filter((c) => c.otpCode && (!c.expiresAt || c.expiresAt > Date.now()))
                  .map((item) => {
                    const minsLeft = item.expiresAt
                      ? Math.max(1, Math.ceil((item.expiresAt - Date.now()) / 60000))
                      : 5;
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-900/40"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                            {item.staffName || 'Staff'}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {item.email} · {minsLeft}m বাকি
                          </div>
                        </div>
                        <span className="px-3 py-1 text-sm font-mono font-black tracking-widest rounded-lg bg-slate-900 text-[#D4AF37] border border-[#D4AF37]/40 shrink-0">
                          {item.otpCode}
                        </span>
                      </div>
                    );
                  })
              ) : (
                <div className="py-6 text-center text-xs text-slate-400 italic">
                  কোনো সক্রিয় স্টাফ OTP কোড নেই
                </div>
              )}
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => void handleFetchLiveLoginCodes()}
                disabled={loadingCodes}
                className="px-3.5 py-2 text-xs font-semibold rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-60"
              >
                {loadingCodes ? 'Loading…' : 'Reload'}
              </button>
              <button
                type="button"
                onClick={() => setShowOtpModal(false)}
                className="px-3.5 py-2 text-xs font-bold rounded-xl bg-[#D4AF37] text-slate-950 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Super Admin: Bounded Rebuild Summary Confirmation Modal */}
      {isSuperAdmin && showRebuildModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border border-slate-200 dark:border-white/10 rounded-2xl max-w-md w-full p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Database size={18} className="text-amber-500" />
                  Rebuild Dashboard Summaries
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  ইনভেন্টরি, ৭ দিনের দৈনিক বিক্রি এবং চলতি মাসের সামারি পুনর্গঠন করো।
                </p>
              </div>
              <button
                type="button"
                onClick={() => !rebuilding && setShowRebuildModal(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-4 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/50 p-3.5 text-xs text-amber-900 dark:text-amber-200">
              {estimatingRebuild ? (
                <span>হিসাব করা হচ্ছে...</span>
              ) : rebuildEstimate ? (
                <span>
                  This rebuild <strong>will read about {rebuildEstimate.estimatedTotalReads} documents</strong>{' '}
                  (~{rebuildEstimate.estimatedProducts} products + ~{rebuildEstimate.estimatedOrders}{' '}
                  orders for {rebuildEstimate.monthPrefix}).
                </span>
              ) : (
                <span>This rebuild will read up to 1,000 summary source documents.</span>
              )}
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={rebuilding}
                onClick={() => setShowRebuildModal(false)}
                className="px-4 py-2 text-xs font-semibold rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={rebuilding || estimatingRebuild}
                onClick={() => void handleConfirmRebuild()}
                className="px-4 py-2 text-xs font-bold rounded-xl bg-[#D4AF37] hover:bg-amber-400 text-slate-950 cursor-pointer disabled:opacity-60"
              >
                {rebuilding ? 'Rebuilding…' : 'Confirm Rebuild'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
