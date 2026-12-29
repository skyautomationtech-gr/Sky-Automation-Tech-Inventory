import React, { useState, useEffect, useMemo, useCallback } from 'react';
import SafeModalPortal from './SafeModalPortal';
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
    <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 border-b border-[var(--color-border-subtle)] pb-1.5">
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 min-w-0">
        <h2 className="text-[13px] font-extrabold tracking-tight text-[var(--color-text-primary)]">
          {title}
        </h2>
        {subtitle && (
          <span className="text-[11px] font-medium text-[var(--color-text-muted)] truncate">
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
      <div className="space-y-4 w-full max-w-[1920px] mx-auto pb-10" aria-busy="true" aria-label="Loading Sky Inventory Overview">
        <div className="sm-glass-card rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-2">
              <div className="sm-skeleton h-6 w-56 rounded-lg" />
              <div className="sm-skeleton h-3.5 w-80 max-w-full rounded-md" />
            </div>
            <div className="flex items-center gap-2">
              <div className="sm-skeleton h-8 w-24 rounded-xl" />
              <div className="sm-skeleton h-8 w-28 rounded-xl" />
              <div className="sm-skeleton h-8 w-24 rounded-xl" />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="sm-skeleton h-7 w-24 rounded-full" />
            ))}
          </div>
        </div>
        {[6, 3, 6].map((count, gIdx) => (
          <div key={gIdx} className="space-y-2.5">
            <div className="sm-skeleton h-4 w-36 rounded-md" />
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 max-[380px]:grid-cols-1 gap-2.5">
              {Array.from({ length: count }).map((_, cIdx) => (
                <div key={cIdx} className="sm-glass-card rounded-2xl p-3 min-h-[96px] flex flex-col justify-between">
                  <div className="flex items-center justify-between">
                    <div className="sm-skeleton w-6 h-6 rounded-lg" />
                    <div className="sm-skeleton h-3 w-12 rounded-md" />
                  </div>
                  <div className="space-y-1.5 mt-2">
                    <div className="sm-skeleton h-5 w-24 rounded-md" />
                    <div className="sm-skeleton h-3 w-16 rounded-md" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-4 w-full max-w-[1920px] mx-auto pb-10">
      {/* Executive Obsidian Glass Header */}
      <div className="sm-glass-card relative overflow-hidden rounded-2xl backdrop-blur-md p-3.5 sm:p-4 dark:shadow-[0_12px_36px_-10px_rgba(2,6,23,0.62)]">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px] bg-gradient-to-r from-transparent via-gold-500/65 to-transparent"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -right-14 -top-14 w-52 h-52 rounded-full bg-gold-500/12 blur-3xl"
        />
        <div className="relative flex flex-col gap-3">
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg sm:text-xl font-black tracking-tight text-[var(--color-text-primary)]">
                  Sky Inventory Overview
                </h1>
                {scopeBadgeMeta ? (
                  <span
                    style={scopeBadgeMeta.badgeStyle}
                    className="px-2 py-0.5 text-[10.5px] font-bold rounded-md border"
                  >
                    {scopeBadgeMeta.label}
                  </span>
                ) : (
                  <span className="text-[11px] font-medium text-[var(--color-text-muted)]">
                    · {isSuperAdmin ? 'সব ব্র্যান্ড' : 'বরাদ্দকৃত ব্র্যান্ড'}
                  </span>
                )}
                <span className="inline-flex items-center gap-1 text-[11px] font-mono tabular-nums text-[var(--color-text-muted)]">
                  <span aria-hidden="true">·</span>
                  <Clock size={11} />
                  Updated {updatedTimeLabel}
                </span>
              </div>
              <p className="text-[11.5px] text-[var(--color-text-secondary)] mt-0.5">
                এক নজরে দৈনিক ও মাসিক ব্যবসা — মূল ইনভেন্টরি (SAT) এবং ব্র্যান্ড অনুযায়ী বিক্রয়।
              </p>
            </div>

            {/* Header Primary & Utility Actions */}
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void handleRefreshSummaryDocs()}
                disabled={refreshingDashboard}
                className="sm-btn-press h-8 inline-flex items-center gap-1.5 px-2.5 text-[11.5px] font-semibold text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] bg-[var(--color-surface-muted)]/60 hover:bg-[var(--color-surface-card-hover)] rounded-xl border border-[var(--color-border-subtle)] cursor-pointer disabled:opacity-60 whitespace-nowrap"
                title="সামারি ডকুমেন্ট পুনরায় লোড করো"
              >
                <RefreshCw size={13} className={refreshingDashboard ? 'animate-spin' : ''} />
                Refresh
              </button>

              <button
                type="button"
                onClick={() => onNavigateToTab('orders', 'create')}
                className="sm-btn-press h-8 inline-flex items-center gap-1.5 px-3 text-[11.5px] font-bold text-dark-bg bg-gold-500 hover:bg-[var(--color-app-gold-hover)] rounded-xl shadow-[0_6px_18px_-6px_rgba(212,175,55,0.5)] cursor-pointer whitespace-nowrap"
              >
                <PlusCircle size={13} />
                + New Order
              </button>

              <button
                type="button"
                onClick={() => onNavigateToTab('products', 'create')}
                className="sm-btn-press h-8 inline-flex items-center gap-1.5 px-2.5 text-[11.5px] font-semibold text-[var(--color-text-primary)] bg-[var(--color-surface-muted)]/60 hover:bg-[var(--color-surface-card-hover)] rounded-xl border border-[var(--color-border-subtle)] cursor-pointer whitespace-nowrap"
              >
                <Package size={13} />
                Add Product
              </button>

              {isSuperAdmin && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleOpenRebuildModal()}
                    className="sm-btn-press h-8 inline-flex items-center gap-1.5 px-2.5 text-[11.5px] font-semibold text-[var(--color-warning-text)] bg-[var(--color-warning-bg)] hover:border-gold-500/50 rounded-xl border border-[var(--color-warning-border)] cursor-pointer whitespace-nowrap"
                    title="সামারি ডকুমেন্ট পুনরায় তৈরি করো"
                  >
                    <Database size={12} />
                    Rebuild summary
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowOtpModal(true);
                      void handleFetchLiveLoginCodes();
                    }}
                    className="sm-btn-press h-8 inline-flex items-center gap-1.5 px-2.5 text-[11.5px] font-semibold text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] bg-[var(--color-surface-muted)]/60 hover:bg-[var(--color-surface-card-hover)] rounded-xl border border-[var(--color-border-subtle)] cursor-pointer whitespace-nowrap"
                    title="স্টাফ লগইন OTP কোড দেখো"
                  >
                    <ShieldCheck size={12} className="text-gold-500" />
                    OTP Codes
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Compact Glass Brand Filter Pills (Parent + Selling Brands) */}
          {onGlobalBrandFilterChange && (
            <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--color-border-subtle)]" role="group" aria-label="Selling Brand Scope">
              {!isAdminOrSuperAdmin && visibleBrandOptions.length === 1 ? (
                <div
                  className="px-2.5 py-1 rounded-full border text-[11px] font-bold inline-flex items-center gap-1.5"
                  style={
                    formatBrandBadgeMeta(visibleBrandOptions[0].shortCode, subBrands).badgeStyle
                  }
                >
                  <span>
                    {visibleBrandOptions[0].name} ({visibleBrandOptions[0].shortCode})
                  </span>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => onGlobalBrandFilterChange('ALL')}
                    className={`sm-btn-press px-2.5 py-1 rounded-full text-[11px] font-bold border transition-all cursor-pointer whitespace-nowrap ${
                      !globalBrandFilter || globalBrandFilter === 'ALL'
                        ? 'bg-gold-500 text-dark-bg border-gold-500 shadow-[0_4px_14px_-4px_rgba(212,175,55,0.55)]'
                        : 'bg-[var(--color-surface-muted)]/45 text-[var(--color-text-secondary)] border-[var(--color-border-subtle)] hover:border-gold-500/40 hover:text-[var(--color-text-primary)]'
                    }`}
                  >
                    All Selling Brands
                  </button>
                  {visibleBrandOptions.map((sb) => {
                    const active = globalBrandFilter === sb.shortCode;
                    return (
                      <button
                        key={sb.shortCode}
                        type="button"
                        onClick={() => onGlobalBrandFilterChange(sb.shortCode)}
                        className={`sm-btn-press px-2.5 py-1 rounded-full text-[11px] font-bold border transition-all cursor-pointer whitespace-nowrap ${
                          active
                            ? 'bg-gold-500 text-dark-bg border-gold-500 shadow-[0_4px_14px_-4px_rgba(212,175,55,0.55)]'
                            : 'bg-[var(--color-surface-muted)]/45 text-[var(--color-text-secondary)] border-[var(--color-border-subtle)] hover:border-gold-500/40 hover:text-[var(--color-text-primary)]'
                        }`}
                      >
                        {sb.name} ({sb.shortCode})
                      </button>
                    );
                  })}
                  {isAdminOrSuperAdmin && (
                    <button
                      type="button"
                      onClick={() => onGlobalBrandFilterChange('LEGACY_SAT')}
                      className={`sm-btn-press px-2.5 py-1 rounded-full text-[11px] font-bold border transition-all cursor-pointer whitespace-nowrap ${
                        globalBrandFilter === 'LEGACY_SAT'
                          ? 'bg-gold-500 text-dark-bg border-gold-500 shadow-[0_4px_14px_-4px_rgba(212,175,55,0.55)]'
                          : 'bg-[var(--color-surface-muted)]/45 text-[var(--color-text-secondary)] border-[var(--color-border-subtle)] hover:border-gold-500/40 hover:text-[var(--color-text-primary)]'
                      }`}
                    >
                      Legacy Records (SAT)
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Circuit Breaker / Quota Stop Error */}
      {dashboardError && (
        <div className="bg-[var(--color-danger-bg)] backdrop-blur-md border border-[var(--color-danger-border)] rounded-2xl px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-[var(--color-danger-text)]">
          <div className="flex items-center gap-2 font-medium">
            <AlertCircle size={15} className="shrink-0" />
            <span>{dashboardError}</span>
          </div>
          <button
            type="button"
            onClick={() => void handleRefreshSummaryDocs()}
            className="sm-btn-press px-3 py-1 rounded-lg bg-rose-500 hover:bg-rose-400 text-dark-bg font-bold cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Missing Summary Docs Notice (Super Admin actionable) */}
      {isSuperAdmin && metrics.hasMissingSummaryDocs && (
        <div className="bg-[var(--color-warning-bg)] backdrop-blur-md border border-[var(--color-warning-border)] rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--color-warning-text)]">
          <div className="flex items-center gap-2 font-medium">
            <FileWarning size={15} className="shrink-0" />
            <span>
              কিছু সামারি ডকুমেন্ট অনুপস্থিত ({metrics.missingSummaryDocs.join(', ')}) — Rebuild summary চালাও
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleOpenRebuildModal()}
            className="sm-btn-press px-3 py-1.5 rounded-lg bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-bold cursor-pointer shrink-0"
          >
            Rebuild summary
          </button>
        </div>
      )}

      {/* Staleness >24h Warning */}
      {metrics.isStaleOver24h && !metrics.hasMissingSummaryDocs && (
        <div className="bg-[var(--color-warning-bg)] backdrop-blur-md border border-[var(--color-warning-border)] rounded-2xl px-4 py-2 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--color-warning-text)]">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle size={14} className="shrink-0" />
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
      <section className="space-y-2" aria-label="বিক্রি">
        <SectionHeading
          title="(ক) বিক্রি"
          subtitle="আজ, গতকাল এবং চলতি মাসের সারসংক্ষেপ"
        />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 max-[380px]:grid-cols-1 gap-2.5 auto-rows-fr">
          <DashboardMetricCard
            staggerIndex={0}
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
            staggerIndex={1}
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
            staggerIndex={2}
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
              staggerIndex={3}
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
              staggerIndex={4}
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
            staggerIndex={5}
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
      <section className="space-y-2" aria-label="বাকি">
        <SectionHeading
          title="(খ) বাকি"
          subtitle="কাস্টমার বকেয়া ও কুরিয়ার পাওনা"
        />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 max-[380px]:grid-cols-1 gap-2.5 auto-rows-fr">
          <DashboardMetricCard
            staggerIndex={2}
            label="মোট কাস্টমার বাকি"
            value={metrics.customerTotalDue}
            kind="currency"
            numberFormat={numberFormat}
            accent="rose"
            icon={Coins}
            onClick={() => onNavigateToTab('receivables')}
          />
          <DashboardMetricCard
            staggerIndex={3}
            label="বাকি অর্ডারের সংখ্যা"
            value={metrics.dueOrdersCount}
            kind="integer"
            numberFormat={numberFormat}
            accent="amber"
            icon={Receipt}
            onClick={() => onNavigateToTab('receivables')}
          />
          <DashboardMetricCard
            staggerIndex={4}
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
      <section className="space-y-2" aria-label="ইনভেন্টরি">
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
                className="text-[11px] font-semibold text-[var(--color-warning-text)] hover:underline cursor-pointer"
              >
                কম স্টক তালিকা ({formatFinInteger(metrics.lowStockList.length, numberFormat)})
              </button>
            ) : null
          }
        />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 max-[380px]:grid-cols-1 gap-2.5 auto-rows-fr">
          <DashboardMetricCard
            staggerIndex={2}
            label="মোট মূল্য (ক্রয়দামে)"
            value={metrics.invCostValuation}
            kind="currency"
            numberFormat={numberFormat}
            accent="sky"
            icon={Package}
            onClick={() => onNavigateToTab('products', 'catalog')}
          />
          <DashboardMetricCard
            staggerIndex={3}
            label="মোট মূল্য (বিক্রয়মূল্যে)"
            value={metrics.invRetailValuation}
            kind="currency"
            numberFormat={numberFormat}
            accent="emerald"
            icon={TrendingUp}
            onClick={() => onNavigateToTab('products', 'catalog')}
          />
          <DashboardMetricCard
            staggerIndex={4}
            label="মোট ইউনিট"
            value={metrics.invTotalUnits}
            kind="integer"
            numberFormat={numberFormat}
            accent="sky"
            icon={Boxes}
            onClick={() => onNavigateToTab('products', 'catalog')}
          />
          <DashboardMetricCard
            staggerIndex={5}
            label="SKU সংখ্যা"
            value={metrics.invSkuCount}
            kind="integer"
            numberFormat={numberFormat}
            accent="violet"
            icon={Layers}
            onClick={() => onNavigateToTab('products', 'catalog')}
          />
          <DashboardMetricCard
            staggerIndex={6}
            label="কম স্টক"
            value={metrics.invLowStockCount}
            kind="integer"
            numberFormat={numberFormat}
            accent="amber"
            icon={AlertTriangle}
            onClick={() => onNavigateToTab('products', 'catalog')}
          />
          <DashboardMetricCard
            staggerIndex={7}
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
      <section className="space-y-2" aria-label="অনুমোদন">
        <SectionHeading
          title="(ঘ) অনুমোদন"
          subtitle="পণ্য ও সাইন-আপ অনুমোদন সারি"
        />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 max-[380px]:grid-cols-1 gap-2.5 auto-rows-fr">
          <DashboardMetricCard
            staggerIndex={4}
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
            staggerIndex={5}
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
            staggerIndex={6}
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
      <section className="space-y-2" aria-label="প্রি-অর্ডার">
        <SectionHeading
          title="(ঙ) প্রি-অর্ডার"
          subtitle="চলমান অর্ডার, পেমেন্ট যাচাই ও শিপমেন্ট"
        />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 max-[380px]:grid-cols-1 gap-2.5 auto-rows-fr">
          <DashboardMetricCard
            staggerIndex={5}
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
            staggerIndex={6}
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
            staggerIndex={7}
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
            staggerIndex={8}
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
            staggerIndex={9}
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
        <section className="space-y-2" aria-label="টাকা">
          <SectionHeading
            title="(চ) টাকা"
            subtitle="হিসাব ব্যালেন্স, দৈনিক আয়-ব্যয় ও সাপ্লায়ার দেনা"
          />
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 max-[380px]:grid-cols-1 gap-2.5 auto-rows-fr">
            <DashboardMetricCard
              staggerIndex={5}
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
              staggerIndex={6}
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
              staggerIndex={7}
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
              staggerIndex={8}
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
              staggerIndex={9}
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
              staggerIndex={10}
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
        <SafeModalPortal
          isOpen={showLowStockPreview}
          onClose={() => setShowLowStockPreview(false)}
        >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-overlay)] backdrop-blur-xs p-4"
          onClick={() => setShowLowStockPreview(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sm-modal-enter sm-glass-card rounded-2xl max-w-lg w-full p-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[var(--color-text-primary)] flex items-center gap-2">
                  <AlertTriangle size={17} className="text-[var(--color-warning-text)]" />
                  কম স্টক SKU তালিকা ({formatFinInteger(metrics.lowStockList.length, numberFormat)} /{' '}
                  {formatFinInteger(metrics.invLowStockCount || 0, numberFormat)})
                </h3>
                <p className="text-xs text-[var(--color-text-muted)] mt-1">
                  সামারি ডকুমেন্ট থেকে লোড হয়েছে (০ অতিরিক্ত রিড)।
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowLowStockPreview(false)}
                className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer p-1 rounded-lg hover:bg-[var(--color-surface-muted)]/50 transition-colors"
                aria-label="Close"
              >
                <X size={17} />
              </button>
            </div>

            <div className="mt-3.5 max-h-80 overflow-y-auto divide-y divide-[var(--color-border-subtle)]">
              {metrics.lowStockList.map((item) => (
                <div
                  key={item.id}
                  onClick={() => {
                    setShowLowStockPreview(false);
                    onNavigateToTab('products', 'view', item.id);
                  }}
                  className="py-2.5 px-2 flex items-center justify-between gap-3 hover:bg-[var(--color-table-row-hover)] rounded-lg cursor-pointer transition-colors"
                >
                  <span className="text-xs font-medium text-[var(--color-text-primary)] truncate">
                    {item.name}
                  </span>
                  <span className="text-xs font-mono shrink-0 text-[var(--color-warning-text)] font-bold tabular-nums">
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
                className="sm-btn-press px-4 py-2 text-xs font-bold rounded-xl bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg cursor-pointer"
              >
                সব পণ্য দেখো
              </button>
            </div>
          </div>
        </div>
        </SafeModalPortal>
      )}

      {/* Super Admin: Live Staff Login OTP Codes Modal (0 reads on mount) */}
      {isSuperAdmin && showOtpModal && (
        <SafeModalPortal
          isOpen={Boolean(isSuperAdmin && showOtpModal)}
          onClose={() => setShowOtpModal(false)}
        >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-overlay)] backdrop-blur-xs p-4"
          onClick={() => setShowOtpModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sm-modal-enter sm-glass-card rounded-2xl max-w-md w-full p-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[var(--color-text-primary)] flex items-center gap-2">
                  <ShieldCheck size={17} className="text-gold-500" />
                  Live Staff Login Codes
                </h3>
                <p className="text-xs text-[var(--color-text-muted)] mt-1">
                  Super Admin only · সক্রিয় OTP কোড
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowOtpModal(false)}
                className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer p-1 rounded-lg hover:bg-[var(--color-surface-muted)]/50 transition-colors"
                aria-label="Close"
              >
                <X size={17} />
              </button>
            </div>

            <div className="mt-4 space-y-2 max-h-72 overflow-y-auto">
              {loadingCodes ? (
                <div className="py-6 text-center text-xs text-[var(--color-text-muted)]">লোড হচ্ছে...</div>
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
                        className="flex items-center justify-between p-3 rounded-xl bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)]"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-[var(--color-text-primary)] truncate">
                            {item.staffName || 'Staff'}
                          </div>
                          <div className="text-[11px] text-[var(--color-text-muted)] truncate">
                            {item.email} · {minsLeft}m বাকি
                          </div>
                        </div>
                        <span className="px-3 py-1 text-sm font-mono font-black tracking-widest rounded-lg bg-dark-bg text-gold-500 border border-gold-500/40 shrink-0">
                          {item.otpCode}
                        </span>
                      </div>
                    );
                  })
              ) : (
                <div className="py-6 text-center text-xs text-[var(--color-text-muted)] italic">
                  কোনো সক্রিয় স্টাফ OTP কোড নেই
                </div>
              )}
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => void handleFetchLiveLoginCodes()}
                disabled={loadingCodes}
                className="sm-btn-press px-3.5 py-2 text-xs font-semibold rounded-xl bg-[var(--color-surface-muted)]/70 hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-subtle)] text-[var(--color-text-primary)] cursor-pointer disabled:opacity-60"
              >
                {loadingCodes ? 'Loading…' : 'Reload'}
              </button>
              <button
                type="button"
                onClick={() => setShowOtpModal(false)}
                className="sm-btn-press px-3.5 py-2 text-xs font-bold rounded-xl bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
        </SafeModalPortal>
      )}

      {/* Super Admin: Bounded Rebuild Summary Confirmation Modal */}
      {isSuperAdmin && showRebuildModal && (
        <SafeModalPortal
          isOpen={Boolean(isSuperAdmin && showRebuildModal)}
          onClose={() => { if (!rebuilding) setShowRebuildModal(false); }}
          disableClose={rebuilding}
        >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-overlay)] backdrop-blur-xs p-4"
          onClick={() => { if (!rebuilding) setShowRebuildModal(false); }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sm-modal-enter sm-glass-card rounded-2xl max-w-md w-full p-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[var(--color-text-primary)] flex items-center gap-2">
                  <Database size={17} className="text-gold-500" />
                  Rebuild Dashboard Summaries
                </h3>
                <p className="text-xs text-[var(--color-text-muted)] mt-1">
                  ইনভেন্টরি, ৭ দিনের দৈনিক বিক্রি এবং চলতি মাসের সামারি পুনর্গঠন করো।
                </p>
              </div>
              <button
                type="button"
                onClick={() => !rebuilding && setShowRebuildModal(false)}
                className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer p-1 rounded-lg hover:bg-[var(--color-surface-muted)]/50 transition-colors"
                aria-label="Close"
              >
                <X size={17} />
              </button>
            </div>

            <div className="mt-4 rounded-xl bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] p-3.5 text-xs text-[var(--color-warning-text)]">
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
                className="sm-btn-press px-4 py-2 text-xs font-semibold rounded-xl bg-[var(--color-surface-muted)]/70 hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-subtle)] text-[var(--color-text-primary)] cursor-pointer disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={rebuilding || estimatingRebuild}
                onClick={() => void handleConfirmRebuild()}
                className="sm-btn-press px-4 py-2 text-xs font-bold rounded-xl bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg cursor-pointer disabled:opacity-60"
              >
                {rebuilding ? 'Rebuilding…' : 'Confirm Rebuild'}
              </button>
            </div>
          </div>
        </div>
        </SafeModalPortal>
      )}
    </div>
  );
}
