import React, { Suspense, useState, useEffect, useMemo, useCallback } from 'react';
import {
  DollarSign,
  Package,
  AlertTriangle,
  PlusCircle,
  TrendingUp,
  Layers,
  Sparkles,
  ArrowRight,
  ShieldCheck,
  ShoppingBag,
  Receipt,
  Users,
  AlertCircle,
  Coins,
  ChevronRight,
  RefreshCw,
  Database,
  X,
} from 'lucide-react';
import {
  collection,
  getDocs,
  isBreakerOrQuotaStopError,
  limit,
  query,
} from '../firebase/meteredFirestore';
import type { Product, UserProfile, Invoice, SubBrand, PresenceRecord, Order } from '../types';
import {
  formatDhakaTime12h,
  formatDurationCompact,
  toEpochMs,
} from '../utils/attendanceLogic';
import {
  checkInUser,
  checkOutUser,
  localStore,
  type InventoryDashboardSummary,
} from '../firebase/db';
import {
  aggregateSalesFromDailyDocs,
  estimateRebuildSummaryReads,
  getCachedDashboardInventorySummary,
  loadDashboardInventorySummaryOnce,
  loadDashboardSalesLast7Days,
  rebuildDashboardSummariesManual,
  subscribeDashboardInventorySummary,
  type DashboardInventorySummaryDoc,
  type DashboardSalesDailyDoc,
  type RebuildSummaryEstimate,
} from '../firebase/dashboardSummary';
import { auth, db } from '../firebase/config';
import {
  formatDhakaTimeHHmm,
  getDhakaMonthPrefix,
  getDhakaDayStartMs,
} from '../utils/dhakaDate';
import {
  formatBrandBadgeMeta,
  getSellingSubBrands,
  getUserAllowedSubBrandIds,
  isLegacySatCode,
  matchesGlobalBrandFilter,
  normalizeSubBrandCode,
} from '../utils/subBrands';
import { useToast } from '../design-system';
import { lazyWithRetry } from '../utils/lazyWithRetry';

const DashboardSalesTrendChart = lazyWithRetry(
  () => import('./DashboardCharts'),
  'src/components/DashboardCharts.tsx',
  { exportName: 'DashboardSalesTrendChart', label: 'Sales Trend Chart' }
);
const DashboardCategoryStockChart = lazyWithRetry(
  () => import('./DashboardCharts'),
  'src/components/DashboardCharts.tsx',
  { exportName: 'DashboardCategoryStockChart', label: 'Category Stock Chart' }
);

interface DashboardViewProps {
  products: Product[];
  user: UserProfile | null;
  onNavigateToTab: (tab: string, subAction?: string, initialId?: string | null) => void;
  onUserUpdate: () => void;
  subBrands?: SubBrand[];
  globalBrandFilter?: string;
  presence?: PresenceRecord | null;
  liveActiveMinutes?: number;
  pendingAttendanceReviewCount?: number;
  onRequestCheckIn?: () => void;
  onRequestCheckOut?: () => void;
  inventorySummary?: InventoryDashboardSummary | null;
  onInventorySummaryUpdated?: (summary: InventoryDashboardSummary) => void;
  pendingProductsBadgeCount?: number;
}

export default function DashboardView({
  products: _products,
  user,
  onNavigateToTab,
  onUserUpdate,
  subBrands = [],
  globalBrandFilter = 'ALL',
  presence = null,
  liveActiveMinutes = 0,
  pendingAttendanceReviewCount = 0,
  onRequestCheckIn,
  onRequestCheckOut,
  inventorySummary: _legacyInventorySummary = null,
  onInventorySummaryUpdated: _onLegacyInventorySummaryUpdated,
  pendingProductsBadgeCount,
}: DashboardViewProps) {
  const { showToast } = useToast();
  const isSuperAdmin =
    user?.role === 'superadmin' || (user?.role as string) === 'super_admin';
  const isAdminOrSuperAdmin = user?.role === 'admin' || isSuperAdmin;

  const [processingAttendance, setProcessingAttendance] = useState(false);

  // Parent-owned inventory summary (1 doc: dashboard_summary/inventory, single-doc listener)
  const [invSummary, setInvSummary] = useState<DashboardInventorySummaryDoc | null>(
    () => getCachedDashboardInventorySummary()
  );
  // Last 7 Asia/Dhaka daily sales summary docs (7 getDoc reads: dashboard_summary/sales_daily_{YYYY-MM-DD})
  const [salesDailyDocs, setSalesDailyDocs] = useState<DashboardSalesDailyDoc[]>([]);
  const [loadingData, setLoadingData] = useState<boolean>(
    () => !getCachedDashboardInventorySummary()
  );
  const [refreshingDashboard, setRefreshingDashboard] = useState(false);
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [lastUpdatedMs, setLastUpdatedMs] = useState<number>(
    () => getCachedDashboardInventorySummary()?.updatedAt || 0
  );

  // Super Admin manual rebuild modal state (never runs automatically)
  const [showRebuildModal, setShowRebuildModal] = useState(false);
  const [rebuildEstimate, setRebuildEstimate] = useState<RebuildSummaryEstimate | null>(null);
  const [estimatingRebuild, setEstimatingRebuild] = useState(false);
  const [rebuildingSummary, setRebuildingSummary] = useState(false);

  // Low stock preview modal (reads directly from invSummary.lowStockList, 0 extra reads)
  const [showLowStockPreview, setShowLowStockPreview] = useState(false);

  // Secondary cards use only already-cached localStore (0 Firestore reads on mount)
  const [cachedOrders] = useState<Order[]>(
    () => localStore.get<Order[]>('orders')?.slice(0, 60) || []
  );
  const [cachedInvoices] = useState<Invoice[]>(
    () => localStore.get<Invoice[]>('invoices')?.slice(0, 10) || []
  );
  const [liveLoginCodes, setLiveLoginCodes] = useState<any[]>([]);
  const [loadingCodes, setLoadingCodes] = useState(false);

  useEffect(() => {
    if (!isSuperAdmin || !auth?.currentUser) {
      setLiveLoginCodes([]);
    }
  }, [isSuperAdmin]);

  // Budgeted Dashboard load:
  // - 1 single-doc listener on dashboard_summary/inventory (1 read on initial snapshot)
  // - 7 getDoc reads on dashboard_summary/sales_daily_{YYYY-MM-DD}
  // Total = 8 document reads (<= 10), 0 collection scans, 0 auto-refresh/polling.
  useEffect(() => {
    if (!auth?.currentUser || !user?.id) {
      setLoadingData(false);
      return;
    }
    let cancelled = false;
    setDashboardError(null);

    const unsubscribeInventory = subscribeDashboardInventorySummary(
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

    void loadDashboardSalesLast7Days({ forceRefresh: false })
      .then((docs) => {
        if (cancelled) return;
        setSalesDailyDocs(docs);
        const latestDailyTs = docs.reduce((max, d) => Math.max(max, d.updatedAt || 0), 0);
        if (latestDailyTs > 0) {
          setLastUpdatedMs((prev) => Math.max(prev, latestDailyTs));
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
  }, [user?.id, showToast]);

  // Manual Refresh button: re-reads ONLY summary docs (1 + 7 = 8 reads)
  const handleRefreshSummaryDocs = useCallback(async () => {
    if (!auth?.currentUser || !user?.id || refreshingDashboard) return;
    setRefreshingDashboard(true);
    setDashboardError(null);
    try {
      const [invDoc, dailyDocs] = await Promise.all([
        loadDashboardInventorySummaryOnce(true),
        loadDashboardSalesLast7Days({ forceRefresh: true }),
      ]);
      if (invDoc) {
        setInvSummary(invDoc);
      }
      setSalesDailyDocs(dailyDocs);
      const latestTs = Math.max(
        invDoc?.updatedAt || 0,
        dailyDocs.reduce((max, d) => Math.max(max, d.updatedAt || 0), 0),
        Date.now()
      );
      setLastUpdatedMs(latestTs);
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
  }, [user?.id, refreshingDashboard, showToast]);

  // Super Admin ONLY: open manual Rebuild summary confirmation modal with read estimate
  const handleOpenRebuildModal = useCallback(async () => {
    if (!isSuperAdmin || estimatingRebuild || rebuildingSummary) return;
    setShowRebuildModal(true);
    setEstimatingRebuild(true);
    setRebuildEstimate(null);
    try {
      const est = await estimateRebuildSummaryReads();
      setRebuildEstimate(est);
    } catch {
      setRebuildEstimate(null);
    } finally {
      setEstimatingRebuild(false);
    }
  }, [isSuperAdmin, estimatingRebuild, rebuildingSummary]);

  const handleConfirmRebuildSummary = useCallback(async () => {
    if (!isSuperAdmin || !user?.id || rebuildingSummary) return;
    setRebuildingSummary(true);
    try {
      const res = await rebuildDashboardSummariesManual(user.id);
      setInvSummary(res.inventory);
      setSalesDailyDocs(res.salesDailyDocs);
      setLastUpdatedMs(res.inventory.updatedAt || Date.now());
      setShowRebuildModal(false);
      showToast(
        `Summary rebuilt (${res.productsRead} products, ${res.ordersRead} orders read).`,
        'success'
      );
    } catch (err: any) {
      showToast(err?.message || 'Failed to rebuild dashboard summary.', 'error');
    } finally {
      setRebuildingSummary(false);
    }
  }, [isSuperAdmin, user?.id, rebuildingSummary, showToast]);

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

  // Explicit brand access resolution so a Brand Admin (e.g. GadgetZu Admin with subBrandAccess: ['GZ'])
  // sees ONLY their assigned brand's sales while Super Admin sees all selling brands consolidated.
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

  const effectiveBrandScope = useMemo(() => {
    if (isSuperAdmin) return globalBrandFilter || 'ALL';
    if (!globalBrandFilter || globalBrandFilter === 'ALL') return 'ALL';
    const normalized = normalizeSubBrandCode(globalBrandFilter);
    if (!normalized || isLegacySatCode(normalized)) return '__DENIED__';
    return allowedBrandIds.includes(normalized) ? normalized : '__DENIED__';
  }, [isSuperAdmin, globalBrandFilter, allowedBrandIds]);

  const isCheckedIn = Boolean(
    presence ? presence.checkedIn : user?.currentSessionStatus === 'checked_in'
  );

  const handleCheckIn = async () => {
    if (onRequestCheckIn) {
      onRequestCheckIn();
      return;
    }
    if (!user || processingAttendance || isCheckedIn) return;
    setProcessingAttendance(true);
    try {
      const defaultBrand = allowedBrandIds[0] || getUserAllowedSubBrandIds(user, subBrands)[0] || 'GZ';
      await checkInUser(user.id, user.name, user.role, defaultBrand);
      await onUserUpdate();
    } catch (err) {
      console.error(err);
      showToast('Failed to check in', 'error');
    } finally {
      setProcessingAttendance(false);
    }
  };

  const handleCheckOut = async () => {
    if (onRequestCheckOut) {
      onRequestCheckOut();
      return;
    }
    if (!user || processingAttendance || !isCheckedIn) return;
    setProcessingAttendance(true);
    try {
      await checkOutUser(user.id, user.currentSessionId || null);
      await onUserUpdate();
    } catch (err) {
      console.error(err);
      showToast('Failed to check out', 'error');
    } finally {
      setProcessingAttendance(false);
    }
  };

  const scopeBadgeMeta = useMemo(() => {
    if (!globalBrandFilter || globalBrandFilter === 'ALL') return null;
    if (globalBrandFilter === 'LEGACY_SAT') return formatBrandBadgeMeta('SAT', subBrands);
    return formatBrandBadgeMeta(globalBrandFilter, subBrands);
  }, [globalBrandFilter, subBrands]);

  const dashboardMetrics = useMemo(() => {
    // 1. INVENTORY CARDS — ALWAYS parent-owned (SAT), scope-independent, never brand-filtered
    const totalStockUnits = invSummary?.totalUnits ?? 0;
    const totalStockValue = invSummary?.totalValuation ?? 0;
    const skuCount = invSummary?.skuCount ?? 0;
    const lowStockCount = invSummary?.lowStockCount ?? 0;
    const lowStockList = invSummary?.lowStockList ?? [];
    const categoryStockData = Object.entries(invSummary?.categoryCounts ?? {})
      .map(([name, value]) => ({ name, value: Number(value) || 0 }))
      .filter((entry) => entry.value > 0)
      .sort((a, b) => b.value - a.value);

    // 2. SALES CARDS & 7-DAY TREND — strictly from dashboard_summary/sales_daily_{YYYY-MM-DD}
    const salesAgg = aggregateSalesFromDailyDocs(salesDailyDocs, {
      brandScope: effectiveBrandScope === '__DENIED__' ? '__NONE__' : effectiveBrandScope,
      isSuperAdmin,
      allowedBrandIds,
      sellingBrandCodes: sellingBrandsList.map((sb) => sb.shortCode),
    });

    const visibleBrandRows = isSuperAdmin
      ? sellingBrandsList
      : sellingBrandsList.filter((sb) => allowedBrandIds.includes(sb.shortCode));

    const brandSalesMap = new Map(salesAgg.brandSummaryRows.map((r) => [r.code, r]));
    const subBrandSalesRows: Array<{
      code: string;
      name: string;
      accentColor: string;
      revenue: number;
      orders: number;
    }> = visibleBrandRows.map((sb) => {
      const match = brandSalesMap.get(sb.shortCode);
      return {
        code: sb.shortCode,
        name: sb.name,
        accentColor: sb.accentColor,
        revenue: match?.salesTotal ?? 0,
        orders: match?.orderCount ?? 0,
      };
    });

    if (isSuperAdmin) {
      for (const r of salesAgg.brandSummaryRows) {
        if (!subBrandSalesRows.some((row) => row.code === r.code)) {
          const meta = formatBrandBadgeMeta(r.code, subBrands);
          subBrandSalesRows.push({
            code: meta.shortLabel,
            name: meta.label,
            accentColor: meta.accentColor,
            revenue: r.salesTotal,
            orders: r.orderCount,
          });
        }
      }
    }

    const pendingProductsCount = pendingProductsBadgeCount ?? 0;

    // 3. SECONDARY TABLES — strictly cached localStore only (0 extra Firestore reads on mount)
    const canAccessCachedBrand = (rawBrand?: string | null): boolean => {
      if (isSuperAdmin) return true;
      const code = normalizeSubBrandCode(rawBrand);
      if (!code || isLegacySatCode(code)) return false;
      return allowedBrandIds.includes(code);
    };

    const scopedCachedOrders = cachedOrders.filter(
      (o) => canAccessCachedBrand(o.subBrand) && matchesGlobalBrandFilter(o.subBrand, globalBrandFilter)
    );
    const scopedCachedInvoices = cachedInvoices.filter(
      (inv) =>
        canAccessCachedBrand(inv.subBrand) && matchesGlobalBrandFilter(inv.subBrand, globalBrandFilter)
    );

    const monthStartMs = getDhakaDayStartMs(`${getDhakaMonthPrefix(Date.now())}-01`);
    const salesMap = new Map<
      string,
      { id: string; name: string; shortName: string; qty: number; revenue: number }
    >();
    scopedCachedOrders
      .filter((o) => o.createdAt >= monthStartMs && o.status !== 'Returned/Cancelled')
      .forEach((order) => {
        (order.items || []).forEach((item) => {
          const pName = item.productName || 'Unknown Product';
          const existing = salesMap.get(item.productId);
          if (existing) {
            existing.qty += item.qty;
            existing.revenue += item.qty * item.unitPrice;
          } else {
            salesMap.set(item.productId, {
              id: item.productId,
              name: pName,
              shortName: pName.length > 22 ? pName.slice(0, 20) + '…' : pName,
              qty: item.qty,
              revenue: item.qty * item.unitPrice,
            });
          }
        });
      });

    const topSellingProducts = Array.from(salesMap.values())
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 5);

    const recentOrders = [...scopedCachedOrders]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 5);
    const recentInvoices = [...scopedCachedInvoices]
      .sort((a, b) => b.generatedAt - a.generatedAt)
      .slice(0, 5);

    return {
      totalStockUnits,
      totalStockValue,
      skuCount,
      lowStockCount,
      lowStockList,
      categoryStockData,
      todaySales: salesAgg.todaySales,
      todayOrdersCount: salesAgg.todayOrdersCount,
      todayBrandSplit: salesAgg.todayBrandSplit,
      vsYesterdayPercent: salesAgg.vsYesterdayPercent,
      totalDue: salesAgg.totalDue,
      dueBrandSplit: salesAgg.dueBrandSplit,
      collectionRate: salesAgg.collectionRate,
      windowSalesTotal: salesAgg.windowSalesTotal,
      weeklySalesTrend: salesAgg.weeklySalesTrend,
      subBrandSalesRows,
      pendingProductsCount,
      topSellingProducts,
      recentOrders,
      recentInvoices,
    };
  }, [
    invSummary,
    salesDailyDocs,
    effectiveBrandScope,
    isSuperAdmin,
    allowedBrandIds,
    sellingBrandsList,
    subBrands,
    pendingProductsBadgeCount,
    cachedOrders,
    cachedInvoices,
    globalBrandFilter,
  ]);

  const {
    totalStockUnits,
    totalStockValue,
    skuCount,
    lowStockCount,
    lowStockList,
    categoryStockData,
    todaySales,
    todayOrdersCount,
    todayBrandSplit,
    vsYesterdayPercent,
    totalDue,
    dueBrandSplit,
    collectionRate,
    windowSalesTotal,
    weeklySalesTrend,
    subBrandSalesRows,
    pendingProductsCount,
    topSellingProducts,
    recentOrders,
    recentInvoices,
  } = dashboardMetrics;

  const updatedTimeLabel = lastUpdatedMs > 0 ? formatDhakaTimeHHmm(lastUpdatedMs) : '--:--';

  const getSubBrandBadge = (subBrand: string) => {
    const meta = formatBrandBadgeMeta(subBrand, subBrands);
    return (
      <span
        style={meta.badgeStyle}
        className="px-2 py-0.5 text-xs font-bold rounded border inline-flex items-center gap-1"
      >
        {meta.label}
      </span>
    );
  };

  if (loadingData) {
    return (
      <div className="flex items-center justify-center min-h-[500px]">
        <div className="flex flex-col items-center gap-3">
          <div className="w-10 h-10 border-4 border-gold-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
            Loading Sky Inventory Pro Overview...
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 w-full max-w-[1920px] mx-auto pb-10">
      {/* Dashboard Top Header Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Sky Inventory Overview
            </h1>
            <span className="px-2.5 py-0.5 text-xs font-semibold rounded-full bg-gold-500/10 text-gold-700 dark:text-gold-400 border border-gold-500/20">
              Live Desktop Console
            </span>
            {scopeBadgeMeta ? (
              <span
                style={scopeBadgeMeta.badgeStyle}
                className="px-2.5 py-0.5 text-xs font-bold rounded-full border"
              >
                Scope: {scopeBadgeMeta.label}
              </span>
            ) : (
              <span className="px-2.5 py-0.5 text-xs font-semibold rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                {isSuperAdmin ? 'All Selling Brands (Consolidated)' : 'Assigned Brand Sales'}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Parent-owned inventory valuation (SAT) and brand-scoped daily sales summaries.
          </p>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500 px-1">
            Updated {updatedTimeLabel}
          </span>
          <button
            type="button"
            onClick={() => void handleRefreshSummaryDocs()}
            disabled={refreshingDashboard}
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl transition-colors cursor-pointer disabled:opacity-60"
            title="Re-read dashboard summary documents"
          >
            <RefreshCw size={14} className={refreshingDashboard ? 'animate-spin' : ''} />
            Refresh
          </button>
          {isSuperAdmin && (
            <button
              type="button"
              onClick={() => void handleOpenRebuildModal()}
              disabled={rebuildingSummary}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 hover:bg-amber-100 dark:hover:bg-amber-900/40 rounded-xl transition-colors cursor-pointer disabled:opacity-60"
              title="Manually rebuild summary documents from source data"
            >
              <Database size={14} />
              Rebuild summary
            </button>
          )}
          <button
            onClick={() => onNavigateToTab('orders', 'create')}
            className="flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-900 bg-gold-400 hover:bg-gold-500 rounded-xl shadow-xs transition-colors cursor-pointer"
          >
            <PlusCircle size={15} />
            + New Order
          </button>
          <button
            onClick={() => onNavigateToTab('products', 'create')}
            className="flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl transition-colors cursor-pointer"
          >
            <Package size={15} />
            Add Product
          </button>
        </div>
      </div>

      {dashboardError && (
        <div className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 rounded-2xl p-4 flex items-center justify-between gap-3 text-xs text-rose-800 dark:text-rose-200">
          <div className="flex items-center gap-2 font-medium">
            <AlertCircle size={16} className="shrink-0 text-rose-600 dark:text-rose-400" />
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

      {/* Row 1: KPI Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5 gap-4">
        {/* KPI 1: Today's Sales */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/80 rounded-2xl p-5 shadow-sm transition-all hover:shadow-md">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Today's Sales</span>
            <div className="w-9 h-9 rounded-xl bg-gold-500/10 text-gold-600 dark:text-gold-400 flex items-center justify-center">
              <DollarSign size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-2xl font-black text-slate-900 dark:text-white tabular-nums">
              ৳ {todaySales.toLocaleString()}
            </div>
            <div className="flex items-center gap-2 mt-2 text-xs">
              <span
                className={`font-semibold ${
                  vsYesterdayPercent >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {vsYesterdayPercent >= 0 ? `+${vsYesterdayPercent}%` : `${vsYesterdayPercent}%`}
              </span>
              <span className="text-slate-400">vs yesterday ({todayOrdersCount} orders)</span>
            </div>
            {isSuperAdmin &&
              (!globalBrandFilter || globalBrandFilter === 'ALL') &&
              sellingBrandsList.length > 0 && (
                <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap gap-x-2.5 gap-y-1 text-[10px]">
                  {sellingBrandsList.map((sb) => (
                    <span key={sb.shortCode} className="font-mono text-slate-600 dark:text-slate-300">
                      <strong style={{ color: sb.accentColor }}>{sb.shortCode}</strong>: ৳
                      {(todayBrandSplit[sb.shortCode] || 0).toLocaleString()}
                    </span>
                  ))}
                </div>
              )}
          </div>
        </div>

        {/* KPI 2: Parent-Owned Inventory Valuation / Stock Units */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/80 rounded-2xl p-5 shadow-sm transition-all hover:shadow-md">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {isAdminOrSuperAdmin ? 'Inventory Valuation' : 'Catalog Stock Units'}
            </span>
            <div className="w-9 h-9 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <Package size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-2xl font-black text-slate-900 dark:text-white tabular-nums">
              {isAdminOrSuperAdmin
                ? `৳ ${totalStockValue.toLocaleString()}`
                : `${totalStockUnits.toLocaleString()} Units`}
            </div>
            <div className="flex items-center justify-between gap-2 mt-2 text-xs text-slate-500 dark:text-slate-400">
              {isAdminOrSuperAdmin ? (
                <span>
                  <span className="font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                    {totalStockUnits.toLocaleString()}
                  </span>{' '}
                  units · {skuCount} SKUs
                </span>
              ) : (
                <span>Parent inventory (SAT) · read-only</span>
              )}
              {isSuperAdmin && !invSummary && (
                <button
                  type="button"
                  onClick={() => void handleOpenRebuildModal()}
                  className="text-[11px] font-bold text-amber-600 hover:underline cursor-pointer shrink-0"
                >
                  Rebuild
                </button>
              )}
            </div>
            {!isSuperAdmin && (
              <div className="text-[10px] text-slate-400 mt-1">
                Parent stock (SKY AUTOMATION TECH) · read-only
              </div>
            )}
          </div>
        </div>

        {/* KPI 3: Low Stock Reorders */}
        <div
          onClick={() => onNavigateToTab('products', 'reorder')}
          className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/80 rounded-2xl p-5 shadow-sm transition-all hover:shadow-md cursor-pointer group"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Low Stock Reorders
            </span>
            <div className="w-9 h-9 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center group-hover:scale-110 transition-transform">
              <AlertTriangle size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-2xl font-black text-slate-900 dark:text-white tabular-nums">
              {lowStockCount} <span className="text-sm font-normal text-slate-400">SKUs</span>
            </div>
            <div className="flex items-center justify-between mt-2 text-xs">
              <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium">
                <span>View restock list</span>
                <ChevronRight size={14} />
              </span>
              {lowStockList.length > 0 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowLowStockPreview(true);
                  }}
                  className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 underline cursor-pointer"
                >
                  Preview ({lowStockList.length})
                </button>
              )}
            </div>
          </div>
        </div>

        {/* KPI 4: Due Receivables (7-day summary window) */}
        <div
          onClick={() => onNavigateToTab('due_payments')}
          className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/80 rounded-2xl p-5 shadow-sm transition-all hover:shadow-md cursor-pointer group"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Due Receivables (7d)
            </span>
            <div className="w-9 h-9 rounded-xl bg-purple-500/10 text-purple-600 dark:text-purple-400 flex items-center justify-center group-hover:scale-110 transition-transform">
              <Coins size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-2xl font-black text-slate-900 dark:text-white tabular-nums">
              ৳ {totalDue.toLocaleString()}
            </div>
            <div className="flex items-center gap-2 mt-2 text-xs">
              <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                {collectionRate}%
              </span>
              <span className="text-slate-400">collection rate</span>
            </div>
            {isSuperAdmin &&
              (!globalBrandFilter || globalBrandFilter === 'ALL') &&
              sellingBrandsList.length > 0 && (
                <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap gap-x-2.5 gap-y-1 text-[10px]">
                  {sellingBrandsList.map((sb) => (
                    <span key={sb.shortCode} className="font-mono text-slate-600 dark:text-slate-300">
                      <strong style={{ color: sb.accentColor }}>{sb.shortCode}</strong>: ৳
                      {(dueBrandSplit[sb.shortCode] || 0).toLocaleString()}
                    </span>
                  ))}
                </div>
              )}
          </div>
        </div>

        {/* KPI 5: Work Session */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/80 rounded-2xl p-5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Work Session</span>
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                isCheckedIn ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-700'
              }`}
            />
          </div>
          <div className="mt-2">
            <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
              {user?.name || 'Staff User'}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {isCheckedIn ? (
                <span>
                  Checked in
                  {presence?.checkedInAt ? ` · ${formatDhakaTime12h(presence.checkedInAt)}` : ''}
                  {liveActiveMinutes > 0 ? ` (${formatDurationCompact(liveActiveMinutes)} active)` : ''}
                </span>
              ) : (
                'Not Checked In'
              )}
            </div>
            {isSuperAdmin && pendingAttendanceReviewCount > 0 && (
              <button
                type="button"
                onClick={() => onNavigateToTab('attendance')}
                className="mt-1.5 text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer block"
              >
                {pendingAttendanceReviewCount} missed check-out pending review →
              </button>
            )}
          </div>
          <div className="mt-3">
            {isCheckedIn ? (
              <button
                onClick={handleCheckOut}
                disabled={processingAttendance}
                className="w-full py-1.5 px-3 text-xs font-bold text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/50 rounded-lg hover:bg-rose-100 transition-colors cursor-pointer"
              >
                {processingAttendance ? 'Updating...' : 'End Shift / Check Out'}
              </button>
            ) : (
              <button
                onClick={handleCheckIn}
                disabled={processingAttendance}
                className="w-full py-1.5 px-3 text-xs font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/50 rounded-lg hover:bg-emerald-100 transition-colors cursor-pointer"
              >
                {processingAttendance ? 'Updating...' : 'Start Shift / Check In'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Row 2: Wide Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* 8 Cols: 7-Day Sales Trend */}
        <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <TrendingUp size={18} className="text-gold-500" />
                7-Day Sales Trend & Volume
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Daily confirmed sales from summary docs (Asia/Dhaka)
              </p>
            </div>
            <div className="text-right">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                7-Day Total
              </span>
              <div className="text-lg font-black text-slate-900 dark:text-white tabular-nums">
                ৳ {windowSalesTotal.toLocaleString()}
              </div>
            </div>
          </div>

          <div className="h-72 w-full">
            <Suspense
              fallback={
                <div className="h-full w-full rounded-xl bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
              }
            >
              <DashboardSalesTrendChart data={weeklySalesTrend} />
            </Suspense>
          </div>
        </div>

        {/* 4 Cols: Category Stock Distribution (Parent Inventory) */}
        <div className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Layers size={18} className="text-gold-500" />
              Category Stock Distribution
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Parent inventory unit counts by category
            </p>
          </div>

          <div className="h-56 w-full my-4 flex items-center justify-center">
            {categoryStockData.length > 0 ? (
              <Suspense
                fallback={
                  <div className="h-full w-full rounded-xl bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
                }
              >
                <DashboardCategoryStockChart data={categoryStockData} />
              </Suspense>
            ) : (
              <div className="text-xs text-slate-400 italic text-center">
                No category data available
              </div>
            )}
          </div>

          {/* Sub-brand 7-day sales breakdown */}
          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-500 dark:text-slate-400">
                7-Day Revenue Breakdown
              </span>
              <span className="font-mono font-bold text-slate-900 dark:text-white">
                Total: ৳{windowSalesTotal.toLocaleString()}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {subBrandSalesRows.map((row) => (
                <div
                  key={row.code}
                  className="bg-slate-50 dark:bg-slate-800/50 rounded-xl p-2 text-center border border-slate-200/50 dark:border-slate-800"
                >
                  <span
                    style={{ color: row.accentColor }}
                    className="text-[10px] font-bold block truncate"
                  >
                    {row.code}
                  </span>
                  <span className="text-xs font-black text-slate-800 dark:text-slate-200 tabular-nums">
                    ৳{row.revenue.toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Row 3: Desktop Operations Grid (cached localStore only — 0 Firestore reads on mount) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 space-y-6">
          {/* Recent Orders Card */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <ShoppingBag size={18} className="text-gold-500" />
                  Recent Orders
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Cached preview — open Orders for live records
                </p>
              </div>
              <button
                onClick={() => onNavigateToTab('orders')}
                className="text-xs font-semibold text-gold-600 dark:text-gold-400 hover:underline flex items-center gap-1 cursor-pointer"
              >
                View all orders <ArrowRight size={13} />
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold">
                    <th className="pb-3 pl-2">Order ID</th>
                    <th className="pb-3">Customer</th>
                    <th className="pb-3">Sub-Brand</th>
                    <th className="pb-3 text-right">Amount</th>
                    <th className="pb-3 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {recentOrders.length > 0 ? (
                    recentOrders.map((order) => (
                      <tr
                        key={order.id}
                        onClick={() => onNavigateToTab('orders', 'view', order.id)}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer transition-colors"
                      >
                        <td className="py-3 pl-2 font-mono font-bold text-slate-900 dark:text-white">
                          #{order.id.slice(-6).toUpperCase()}
                        </td>
                        <td className="py-3 text-slate-700 dark:text-slate-300 font-medium">
                          {order.customerName || 'Guest'}
                        </td>
                        <td className="py-3">{getSubBrandBadge(order.subBrand)}</td>
                        <td className="py-3 text-right font-bold text-slate-900 dark:text-white tabular-nums">
                          ৳ {order.totalAmount.toLocaleString()}
                        </td>
                        <td className="py-3 text-center">
                          <span
                            className={`px-2 py-0.5 text-[10px] font-bold rounded-full ${
                              order.status === 'Delivered'
                                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                                : order.status === 'Shipped'
                                ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400'
                                : order.status === 'Returned/Cancelled'
                                ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                                : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                            }`}
                          >
                            {order.status}
                          </span>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-400 italic">
                        Open Orders to load live order list
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Recent Invoices Card */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Receipt size={18} className="text-gold-500" />
                  Generated Invoices
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Cached preview — open Invoices for live records
                </p>
              </div>
              <button
                onClick={() => onNavigateToTab('invoices')}
                className="text-xs font-semibold text-gold-600 dark:text-gold-400 hover:underline flex items-center gap-1 cursor-pointer"
              >
                View all invoices <ArrowRight size={13} />
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold">
                    <th className="pb-3 pl-2">Invoice #</th>
                    <th className="pb-3">Customer</th>
                    <th className="pb-3 text-right">Grand Total</th>
                    <th className="pb-3 text-center">Payment</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {recentInvoices.length > 0 ? (
                    recentInvoices.map((inv) => (
                      <tr
                        key={inv.id}
                        onClick={() => onNavigateToTab('invoices', 'view', inv.id)}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer transition-colors"
                      >
                        <td className="py-3 pl-2 font-mono font-bold text-slate-900 dark:text-white">
                          {inv.invoiceNumber}
                        </td>
                        <td className="py-3 text-slate-700 dark:text-slate-300 font-medium">
                          {inv.customerName}
                        </td>
                        <td className="py-3 text-right font-bold text-slate-900 dark:text-white tabular-nums">
                          ৳ {inv.totalAmount.toLocaleString()}
                        </td>
                        <td className="py-3 text-center">
                          <span
                            className={`px-2 py-0.5 text-[10px] font-bold rounded-full ${
                              inv.paymentStatus === 'Paid'
                                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                                : inv.paymentStatus === 'Partial'
                                ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                                : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {inv.paymentStatus}
                          </span>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-slate-400 italic">
                        Open Invoices to load live invoices
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* 5 Cols: Best Sellers & Super Admin Quick Tools */}
        <div className="lg:col-span-5 space-y-6">
          {/* Best Sellers Card */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Sparkles size={18} className="text-gold-500" />
                  Top Best Sellers
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Highest volume SKUs (cached)
                </p>
              </div>
            </div>

            <div className="space-y-3">
              {topSellingProducts.length > 0 ? (
                topSellingProducts.map((p, idx) => (
                  <div
                    key={p.id}
                    onClick={() => onNavigateToTab('products', 'view', p.id)}
                    className="flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/50 dark:border-slate-800 hover:border-gold-500/40 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3">
                      <span className="w-6 h-6 rounded-lg bg-gold-500/10 text-gold-700 dark:text-gold-400 font-black text-xs flex items-center justify-center">
                        #{idx + 1}
                      </span>
                      <div>
                        <div className="text-xs font-bold text-slate-900 dark:text-white line-clamp-1">
                          {p.name}
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                          {p.qty} units sold
                        </div>
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-xs font-black text-slate-900 dark:text-white tabular-nums">
                        ৳ {p.revenue.toLocaleString()}
                      </div>
                    </div>
                  </div>
                ))
              ) : (
                <div className="text-xs text-slate-400 italic text-center py-6">
                  No cached sales recorded this month
                </div>
              )}
            </div>
          </div>

          {/* Pending Product Approvals Alert (Super Admin Only, uses sidebar badge count — 0 extra reads) */}
          {isSuperAdmin && pendingProductsCount > 0 && (
            <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 rounded-2xl p-5 shadow-sm">
              <div className="flex items-center gap-2 text-amber-800 dark:text-amber-400 font-bold text-sm">
                <AlertCircle size={18} />
                Action Required ({pendingProductsCount})
              </div>
              <div className="mt-2 space-y-2 text-xs">
                <div
                  onClick={() => onNavigateToTab('products', 'pending')}
                  className="flex items-center justify-between p-2 rounded-lg bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900/40 cursor-pointer hover:underline"
                >
                  <span className="text-amber-900 dark:text-amber-300 font-medium">
                    {pendingProductsCount} products awaiting review
                  </span>
                  <ChevronRight size={14} className="text-amber-600" />
                </div>
              </div>
            </div>
          )}

          {/* Super Admin Only: Live Staff Login OTP Codes (on-demand only, 0 reads on mount) */}
          {isSuperAdmin && (
            <div className="bg-white dark:bg-slate-900 border border-amber-200/80 dark:border-amber-900/50 rounded-2xl p-6 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <ShieldCheck size={18} className="text-amber-500" />
                    Live Staff Login Codes
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Super Admin only • Click to check active codes
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleFetchLiveLoginCodes()}
                  disabled={loadingCodes}
                  className="px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 hover:bg-amber-100 cursor-pointer disabled:opacity-60"
                >
                  {loadingCodes ? 'Loading…' : 'Check codes'}
                </button>
              </div>

              <div className="space-y-2">
                {liveLoginCodes.filter((c) => c.otpCode && (!c.expiresAt || c.expiresAt > Date.now()))
                  .length > 0 ? (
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
                              {item.email} • expires ~{minsLeft}m
                            </div>
                          </div>
                          <span className="px-3 py-1 text-sm font-mono font-black tracking-widest rounded-lg bg-slate-900 text-[#D4AF37] dark:bg-slate-950 border border-[#D4AF37]/40 shrink-0">
                            {item.otpCode}
                          </span>
                        </div>
                      );
                    })
                ) : (
                  <div className="text-xs text-slate-400 italic text-center py-4">
                    No active staff login codes loaded
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Working Now quick link (Super Admin Only — 0 presence reads on mount) */}
          {isSuperAdmin && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <Users size={18} className="text-gold-500" />
                    Staff Attendance
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Open Attendance Log to view live staff presence
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigateToTab('attendance')}
                  className="text-xs font-semibold text-gold-600 dark:text-gold-400 hover:underline flex items-center gap-1 cursor-pointer shrink-0"
                >
                  Open Log <ArrowRight size={13} />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Super Admin Manual Rebuild Summary Confirmation Modal */}
      {showRebuildModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Database size={18} className="text-amber-500" />
                  Rebuild Dashboard Summary
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Super Admin manual recompute of parent inventory and last 7 days of sales.
                </p>
              </div>
              <button
                type="button"
                onClick={() => !rebuildingSummary && setShowRebuildModal(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-4 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 text-xs text-amber-900 dark:text-amber-200">
              {estimatingRebuild ? (
                <span>Estimating document reads...</span>
              ) : rebuildEstimate ? (
                <span>
                  This will read about{' '}
                  <strong className="font-mono">{rebuildEstimate.estimatedTotalReads}</strong>{' '}
                  documents ({rebuildEstimate.estimatedProducts} products and{' '}
                  {rebuildEstimate.estimatedOrders} orders from the last 7 days; capped at{' '}
                  {rebuildEstimate.productsLimit} / {rebuildEstimate.ordersLimit}).
                </span>
              ) : (
                <span>
                  This will read up to <strong>500</strong> products and up to <strong>500</strong>{' '}
                  orders from the last 7 days.
                </span>
              )}
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowRebuildModal(false)}
                disabled={rebuildingSummary}
                className="px-4 py-2 text-xs font-semibold rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmRebuildSummary()}
                disabled={estimatingRebuild || rebuildingSummary}
                className="px-4 py-2 text-xs font-bold rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 cursor-pointer disabled:opacity-50"
              >
                {rebuildingSummary ? 'Rebuilding…' : 'Confirm Rebuild'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Low Stock Top 20 Preview Modal */}
      {showLowStockPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-lg w-full p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <AlertTriangle size={18} className="text-amber-500" />
                  Low Stock SKUs (Top {lowStockList.length} of {lowStockCount})
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Loaded from parent summary document (0 extra reads).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowLowStockPreview(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-4 max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {lowStockList.map((item) => (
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
                  <span className="text-xs font-mono shrink-0 text-amber-600 dark:text-amber-400 font-bold">
                    {item.qty} / min {item.reorderLevel}
                  </span>
                </div>
              ))}
            </div>

            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowLowStockPreview(false);
                  onNavigateToTab('products', 'reorder');
                }}
                className="px-4 py-2 text-xs font-bold rounded-xl bg-gold-400 hover:bg-gold-500 text-slate-900 cursor-pointer"
              >
                Open Full Restock List
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
