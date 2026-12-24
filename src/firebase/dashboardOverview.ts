import type {
  FinDailySummaryDoc,
  FinGlobalSummaryDoc,
  FinNumberDisplayFormat,
  FinSettings,
  PreOrderStats,
  RolePermissionsMap,
  UserProfile,
} from '../types';
import { getDhakaIsoDate } from '../utils/dhakaDate';
import { hasPermission } from '../preOrders/constants';
import {
  DASHBOARD_SUMMARY_CACHE_TTL_MS,
  getCachedDashboardInventorySummary,
  isDashboardInventoryCacheFresh,
  loadDashboardInventorySummaryOnce,
  loadDashboardOverviewSales,
  onDashboardInventorySummaryChange,
  resetDashboardSummaryCache,
  subscribeDashboardInventorySummary,
  type DashboardInventorySummaryDoc,
  type DashboardOverviewSalesSnapshot,
  type DashboardSalesDailyDoc,
  type DashboardSalesMonthlyDoc,
} from './dashboardSummary';
import { getPreOrderStatsSummary, invalidatePreOrderStatsSummaryCache } from './preOrderBootstrap';
import { localStore } from './sessionProfile';
import { getFinSettings, getFinSummaryDailyRange, getFinSummaryGlobal } from '../finance/finDb';
import { auth } from './config';
import { isBreakerOrQuotaStopError } from './meteredFirestore';
import { normalizeBrandKeyForSummary, normalizeDashboardSalesDailyDoc, normalizeDashboardSalesMonthlyDoc, pickScopedBucketFromSalesDoc, type DashboardDailyBrandSales } from './dashboardSummary';

export const DASHBOARD_OVERVIEW_CACHE_TTL_MS = DASHBOARD_SUMMARY_CACHE_TTL_MS; // 3 minutes

export interface DashboardOverviewData {
  invSummary: DashboardInventorySummaryDoc | null;
  salesOverview: DashboardOverviewSalesSnapshot;
  preOrderStats: PreOrderStats | null;
  finGlobal: FinGlobalSummaryDoc | null;
  finDailyToday: FinDailySummaryDoc | null;
  numberFormat: FinNumberDisplayFormat;
  fetchedAt: number;
  fromCache: boolean;
}

export interface DashboardOverviewAdapter {
  getCurrentUid: () => string | null;
  subscribeInventory: typeof subscribeDashboardInventorySummary;
  onInventoryChange: typeof onDashboardInventorySummaryChange;
  loadInventoryOnce: typeof loadDashboardInventorySummaryOnce;
  getCachedInventory: typeof getCachedDashboardInventorySummary;
  isInventoryFresh: typeof isDashboardInventoryCacheFresh;
  loadOverviewSales: typeof loadDashboardOverviewSales;
  getPreOrderStats: typeof getPreOrderStatsSummary;
  getFinGlobal: typeof getFinSummaryGlobal;
  getFinDailyRange: typeof getFinSummaryDailyRange;
  getFinSettings: typeof getFinSettings;
  getCachedNumberFormat: () => FinNumberDisplayFormat;
}

const defaultOverviewAdapter: DashboardOverviewAdapter = {
  getCurrentUid: () => currentAuthUidCache || auth?.currentUser?.uid || null,
  subscribeInventory: subscribeDashboardInventorySummary,
  onInventoryChange: onDashboardInventorySummaryChange,
  loadInventoryOnce: loadDashboardInventorySummaryOnce,
  getCachedInventory: getCachedDashboardInventorySummary,
  isInventoryFresh: isDashboardInventoryCacheFresh,
  loadOverviewSales: loadDashboardOverviewSales,
  getPreOrderStats: getPreOrderStatsSummary,
  getFinGlobal: getFinSummaryGlobal,
  getFinDailyRange: getFinSummaryDailyRange,
  getFinSettings: getFinSettings,
  getCachedNumberFormat: () => getCachedFinNumberFormat(),
};

let currentAuthUidCache: string | null = null;

export function setDashboardOverviewAuthUid(uid: string | null): void {
  currentAuthUidCache = uid;
}

let activeAdapter: DashboardOverviewAdapter = defaultOverviewAdapter;

export function setDashboardOverviewAdapter(adapter: Partial<DashboardOverviewAdapter> | null): void {
  activeAdapter = adapter ? { ...defaultOverviewAdapter, ...adapter } : defaultOverviewAdapter;
}

export function canUserViewDashboardFinance(
  user: UserProfile | null,
  rolePermissions?: RolePermissionsMap | null
): boolean {
  if (!user) return false;
  const isSuperAdmin =
    user.role === 'superadmin' || (user.role as string) === 'super_admin';
  return isSuperAdmin && hasPermission(user, rolePermissions || null, 'finView');
}

export function getCachedFinNumberFormat(): FinNumberDisplayFormat {
  try {
    const cached = localStore.get<Partial<FinSettings>>('fin_meta_settings');
    if (cached && (cached.numberFormat === 'bn' || cached.numberFormat === 'en')) {
      return cached.numberFormat;
    }
  } catch {}
  return 'bn';
}

interface OverviewBundleCacheEntry {
  uid: string;
  canViewFinance: boolean;
  canViewPreOrders: boolean;
  todayIso: string;
  preOrderStats: PreOrderStats | null;
  finGlobal: FinGlobalSummaryDoc | null;
  finDailyToday: FinDailySummaryDoc | null;
  numberFormat: FinNumberDisplayFormat;
  fetchedAt: number;
}

let cachedOverviewBundle: OverviewBundleCacheEntry | null = null;
const overviewInFlight = new Map<string, Promise<DashboardOverviewData>>();

export function resetDashboardOverviewCache(): void {
  cachedOverviewBundle = null;
  overviewInFlight.clear();
  resetDashboardSummaryCache();
}

export function isDashboardOverviewCacheFresh(params: {
  uid: string;
  canViewFinance: boolean;
  canViewPreOrders: boolean;
  todayIso: string;
  nowMs?: number;
}): boolean {
  const nowMs = params.nowMs ?? Date.now();
  if (!cachedOverviewBundle) return false;
  if (cachedOverviewBundle.uid !== params.uid) return false;
  if (cachedOverviewBundle.canViewFinance !== params.canViewFinance) return false;
  if (cachedOverviewBundle.canViewPreOrders !== params.canViewPreOrders) return false;
  if (cachedOverviewBundle.todayIso !== params.todayIso) return false;
  if (nowMs - cachedOverviewBundle.fetchedAt >= DASHBOARD_OVERVIEW_CACHE_TTL_MS) return false;
  return activeAdapter.isInventoryFresh(nowMs, DASHBOARD_OVERVIEW_CACHE_TTL_MS);
}

/**
 * Budgeted Overview loader enforcing <= 10 reads on initial Dashboard open
 * and 0 reads when reopened within 3 minutes.
 * Non-finance users / Brand Admins trigger 0 fin_summary / fin_settings reads.
 */
export async function loadDashboardOverviewData(params: {
  user: UserProfile | null;
  rolePermissions?: RolePermissionsMap | null;
  forceRefresh?: boolean;
  nowMs?: number;
}): Promise<DashboardOverviewData> {
  const nowMs = params.nowMs ?? Date.now();
  const forceRefresh = Boolean(params.forceRefresh);
  const uid = params.user?.id || activeAdapter.getCurrentUid() || '';
  const todayIso = getDhakaIsoDate(nowMs);
  const canViewFinance = canUserViewDashboardFinance(params.user, params.rolePermissions);
  const canViewPreOrders = params.user
    ? hasPermission(params.user, params.rolePermissions || null, 'preOrderView')
    : false;

  if (!uid) {
    const emptySales = await activeAdapter.loadOverviewSales({ forceRefresh: false, nowMs });
    return {
      invSummary: activeAdapter.getCachedInventory(),
      salesOverview: emptySales,
      preOrderStats: null,
      finGlobal: null,
      finDailyToday: null,
      numberFormat: activeAdapter.getCachedNumberFormat(),
      fetchedAt: nowMs,
      fromCache: true,
    };
  }

  if (
    !forceRefresh &&
    isDashboardOverviewCacheFresh({
      uid,
      canViewFinance,
      canViewPreOrders,
      todayIso,
      nowMs,
    })
  ) {
    const salesOverview = await activeAdapter.loadOverviewSales({ forceRefresh: false, nowMs });
    return {
      invSummary: activeAdapter.getCachedInventory(),
      salesOverview,
      preOrderStats: cachedOverviewBundle!.preOrderStats,
      finGlobal: cachedOverviewBundle!.finGlobal,
      finDailyToday: cachedOverviewBundle!.finDailyToday,
      numberFormat: cachedOverviewBundle!.numberFormat,
      fetchedAt: cachedOverviewBundle!.fetchedAt,
      fromCache: true,
    };
  }

  const flightKey = `${uid}:${canViewFinance ? 1 : 0}:${canViewPreOrders ? 1 : 0}:${todayIso}:${forceRefresh ? 'f' : 'c'}`;
  const existing = overviewInFlight.get(flightKey);
  if (existing) return existing;

  if (forceRefresh) {
    invalidatePreOrderStatsSummaryCache();
  }

  const run = (async (): Promise<DashboardOverviewData> => {
    const salesPromise = activeAdapter.loadOverviewSales({ forceRefresh, nowMs });
    const invPromise = forceRefresh
      ? activeAdapter.loadInventoryOnce(true)
      : Promise.resolve(activeAdapter.getCachedInventory());
    const preOrderPromise = canViewPreOrders
      ? activeAdapter.getPreOrderStats({ forceRefresh }).catch((err) => {
          if (isBreakerOrQuotaStopError(err)) throw err;
          return null;
        })
      : Promise.resolve(null);

    const finGlobalPromise = canViewFinance
      ? activeAdapter.getFinGlobal({ forceRefresh }).catch((err) => {
          if (isBreakerOrQuotaStopError(err)) throw err;
          return null;
        })
      : Promise.resolve(null);

    const finDailyPromise = canViewFinance
      ? activeAdapter
          .getFinDailyRange({ startDate: todayIso, endDate: todayIso, forceRefresh })
          .catch((err) => {
            if (isBreakerOrQuotaStopError(err)) throw err;
            return [] as FinDailySummaryDoc[];
          })
      : Promise.resolve([] as FinDailySummaryDoc[]);

    const finSettingsPromise = canViewFinance
      ? activeAdapter.getFinSettings({ forceRefresh }).catch((err) => {
          if (isBreakerOrQuotaStopError(err)) throw err;
          return null;
        })
      : Promise.resolve(null);

    const [salesOverview, invDoc, preOrderStats, finGlobal, finDailyDocs, finSettings] =
      await Promise.all([
        salesPromise,
        invPromise,
        preOrderPromise,
        finGlobalPromise,
        finDailyPromise,
        finSettingsPromise,
      ]);

    const finDailyToday =
      finDailyDocs.find((d) => d?.date === todayIso || d?.id === `daily_${todayIso}`) ||
      finDailyDocs[0] ||
      null;

    const numberFormat: FinNumberDisplayFormat =
      finSettings?.numberFormat === 'en' || finSettings?.numberFormat === 'bn'
        ? finSettings.numberFormat
        : activeAdapter.getCachedNumberFormat();

    const fetchedAt = nowMs;
    cachedOverviewBundle = {
      uid,
      canViewFinance,
      canViewPreOrders,
      todayIso,
      preOrderStats: preOrderStats || null,
      finGlobal: canViewFinance ? finGlobal || null : null,
      finDailyToday: canViewFinance ? finDailyToday : null,
      numberFormat,
      fetchedAt,
    };

    return {
      invSummary: invDoc ?? activeAdapter.getCachedInventory(),
      salesOverview,
      preOrderStats: preOrderStats || null,
      finGlobal: canViewFinance ? finGlobal || null : null,
      finDailyToday: canViewFinance ? finDailyToday : null,
      numberFormat,
      fetchedAt,
      fromCache: Boolean(salesOverview.fromCache) && !forceRefresh,
    };
  })().finally(() => {
    if (overviewInFlight.get(flightKey) === run) {
      overviewInFlight.delete(flightKey);
    }
  });

  overviewInFlight.set(flightKey, run);
  return run;
}

export interface ComputedOverviewMetrics {
  // Missing doc tracking & staleness
  missingSummaryDocs: string[];
  hasMissingSummaryDocs: boolean;
  oldestUpdatedAt: number | null;
  latestUpdatedAt: number;
  isStaleOver24h: boolean;

  // (ক) বিক্রি (Sales)
  todaySales: number | null;
  todayOrdersCount: number | null;
  yesterdaySales: number | null;
  yesterdayOrdersCount: number | null;
  vsYesterdayPercent: number | null;
  monthSales: number | null;
  monthOrdersCount: number | null;
  gzTodaySales: number | null;
  gzTodayOrders: number | null;
  rtxTodaySales: number | null;
  rtxTodayOrders: number | null;
  showGzCard: boolean;
  showRtxCard: boolean;
  avgOrderValue: number | null;

  // (খ) বাকি (Due)
  customerTotalDue: number | null;
  dueOrdersCount: number | null;
  courierReceivable: number | null;

  // (গ) ইনভেন্টরি (Inventory — ALWAYS Parent SAT, read-only)
  invCostValuation: number | null;
  invRetailValuation: number | null;
  invTotalUnits: number | null;
  invSkuCount: number | null;
  invLowStockCount: number | null;
  invOutOfStockCount: number | null;
  lowStockList: DashboardInventorySummaryDoc['lowStockList'];

  // (ঘ) অনুমোদন (Approvals)
  pendingProductsCount: number | null;
  deletionRequestsCount: number | null;
  pendingSignupsCount: number | null;

  // (ঙ) প্রি-অর্ডার (Pre-Orders)
  preOrderActiveCount: number | null;
  preOrderPendingPaymentCount: number | null;
  preOrderTotalDue: number | null;
  preOrderShipmentCount: number | null;
  preOrderDeliveredThisMonth: number | null;

  // (চ) টাকা (Money — strictly Super Admin + finView)
  canViewFinance: boolean;
  finTotalBalance: number | null;
  finCityBankBalance: number | null;
  finWalletTotal: number | null;
  finTodayIncome: number | null;
  finTodayExpense: number | null;
  finSupplierPayable: number | null;
}

function finiteOrNull(val: unknown): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  return val;
}

export function computeDashboardOverviewMetrics(params: {
  invSummary: DashboardInventorySummaryDoc | null;
  salesOverview: DashboardOverviewSalesSnapshot | null;
  preOrderStats: PreOrderStats | null;
  finGlobal: FinGlobalSummaryDoc | null;
  finDailyToday: FinDailySummaryDoc | null;
  brandScope: string;
  isSuperAdmin: boolean;
  canViewFinance: boolean;
  canViewPreOrders: boolean;
  allowedBrandIds: string[];
  pendingProductsBadgeCount?: number;
  pendingUsersCount?: number | null;
  nowMs?: number;
}): ComputedOverviewMetrics {
  const nowMs = params.nowMs ?? Date.now();
  const allowedBrandKeys = Array.from(
    new Set(
      (params.allowedBrandIds || [])
        .map((c) => normalizeBrandKeyForSummary(c))
        .filter((k) => Boolean(k) && k !== 'sat')
    )
  );
  const pickOpts = {
    brandScope: params.brandScope === '__DENIED__' ? '__NONE__' : params.brandScope || 'ALL',
    isSuperAdmin: params.isSuperAdmin,
    allowedBrandKeys,
  };

  const todayDoc: DashboardSalesDailyDoc | null = params.salesOverview?.todayDoc || null;
  const yesterdayDoc: DashboardSalesDailyDoc | null = params.salesOverview?.yesterdayDoc || null;
  const monthDoc: DashboardSalesMonthlyDoc | null = params.salesOverview?.monthDoc || null;

  const missingSummaryDocs: string[] = [];
  if (!params.invSummary) missingSummaryDocs.push('inventory');
  if (!todayDoc) missingSummaryDocs.push(`sales_daily_${params.salesOverview?.todayIso || 'today'}`);
  if (!monthDoc) missingSummaryDocs.push(`sales_monthly_${params.salesOverview?.monthPrefix || 'month'}`);

  const updatedTimestamps: number[] = [];
  if (params.invSummary?.updatedAt) updatedTimestamps.push(params.invSummary.updatedAt);
  if (todayDoc?.updatedAt) updatedTimestamps.push(todayDoc.updatedAt);
  if (monthDoc?.updatedAt) updatedTimestamps.push(monthDoc.updatedAt);
  if (params.preOrderStats?.lastUpdatedAt) updatedTimestamps.push(params.preOrderStats.lastUpdatedAt);

  const oldestUpdatedAt =
    updatedTimestamps.length > 0 ? Math.min(...updatedTimestamps) : null;
  const latestUpdatedAt =
    updatedTimestamps.length > 0 ? Math.max(...updatedTimestamps) : 0;
  const STALE_24H_MS = 24 * 60 * 60 * 1000;
  const isStaleOver24h =
    oldestUpdatedAt !== null && nowMs - oldestUpdatedAt > STALE_24H_MS;

  const todayBucket: DashboardDailyBrandSales | null = todayDoc
    ? pickScopedBucketFromSalesDoc(todayDoc, pickOpts)
    : null;
  const yesterdayBucket: DashboardDailyBrandSales | null = yesterdayDoc
    ? pickScopedBucketFromSalesDoc(yesterdayDoc, pickOpts)
    : null;
  const monthBucket: DashboardDailyBrandSales | null = monthDoc
    ? pickScopedBucketFromSalesDoc(monthDoc, pickOpts)
    : null;

  let vsYesterdayPercent: number | null = null;
  if (todayBucket && yesterdayBucket) {
    if (yesterdayBucket.salesTotal > 0) {
      vsYesterdayPercent = Math.round(
        ((todayBucket.salesTotal - yesterdayBucket.salesTotal) / yesterdayBucket.salesTotal) * 100
      );
    } else if (todayBucket.salesTotal > 0) {
      vsYesterdayPercent = 100;
    } else {
      vsYesterdayPercent = 0;
    }
  }

  const normalizedTodayDoc = todayDoc
    ? normalizeDashboardSalesDailyDoc(todayDoc, todayDoc.date)
    : null;
  const normalizedMonthDoc = monthDoc
    ? normalizeDashboardSalesMonthlyDoc(monthDoc, monthDoc.month)
    : null;

  const showGzCard = params.isSuperAdmin || allowedBrandKeys.includes('gz');
  const showRtxCard = params.isSuperAdmin || allowedBrandKeys.includes('rtx');

  const gzBucket = normalizedTodayDoc?.brands?.gz || null;
  const rtxBucket = normalizedTodayDoc?.brands?.rtx || null;

  const avgOrderValue =
    todayBucket && todayBucket.orderCount > 0
      ? Math.round((todayBucket.salesTotal / todayBucket.orderCount) * 100) / 100
      : null;

  // Due metrics strictly from scoped sales_monthly_{YYYY-MM}
  const customerTotalDue = monthBucket ? monthBucket.dueAmount : null;
  const dueOrdersCount = monthBucket ? (monthBucket.dueOrdersCount ?? 0) : null;
  const courierReceivable =
    params.canViewFinance && params.finGlobal
      ? finiteOrNull(params.finGlobal.coa1300Balance)
      : null;

  // Pre-orders scoped via byBrand when Brand Admin or single-brand filter is active
  const po = params.canViewPreOrders ? params.preOrderStats : null;
  const upperScope = String(params.brandScope || 'ALL').trim().toUpperCase();
  let preOrderPendingPaymentCount: number | null = null;
  let preOrderTotalDue: number | null = null;
  if (po) {
    if (upperScope && upperScope !== 'ALL' && upperScope !== '__DENIED__') {
      const bStats = po.byBrand?.[upperScope];
      preOrderPendingPaymentCount = bStats ? Number(bStats.pendingPaymentsCount || 0) : 0;
      preOrderTotalDue = bStats ? Number(bStats.totalDue || 0) : 0;
    } else if (!params.isSuperAdmin && po.byBrand) {
      let sumPending = 0;
      let sumDue = 0;
      for (const code of params.allowedBrandIds) {
        const b = po.byBrand[String(code).toUpperCase()];
        if (b) {
          sumPending += Number(b.pendingPaymentsCount || 0);
          sumDue += Number(b.totalDue || 0);
        }
      }
      preOrderPendingPaymentCount = sumPending;
      preOrderTotalDue = sumDue;
    } else {
      preOrderPendingPaymentCount = finiteOrNull(po.pendingPaymentCount);
      preOrderTotalDue = finiteOrNull(po.totalCustomerDue);
    }
  }

  const currentMonth = params.salesOverview?.monthPrefix || '';
  const preOrderDeliveredThisMonth =
    po &&
    po.deliveredThisMonthKey === currentMonth &&
    typeof po.deliveredThisMonthCount === 'number'
      ? po.deliveredThisMonthCount
      : null;

  // Approvals
  const inv = params.invSummary;
  const pendingProductsCount =
    typeof params.pendingProductsBadgeCount === 'number'
      ? params.pendingProductsBadgeCount
      : inv && typeof inv.pendingProductsCount === 'number'
      ? inv.pendingProductsCount
      : null;
  const deletionRequestsCount =
    inv && typeof inv.deletionRequestsCount === 'number'
      ? inv.deletionRequestsCount
      : null;
  const pendingSignupsCount =
    typeof params.pendingUsersCount === 'number'
      ? params.pendingUsersCount
      : inv && typeof inv.pendingSignupsCount === 'number'
      ? inv.pendingSignupsCount
      : null;

  // Touch normalizedMonthDoc so TypeScript knows helper stays consistent
  void normalizedMonthDoc;

  return {
    missingSummaryDocs,
    hasMissingSummaryDocs: missingSummaryDocs.length > 0,
    oldestUpdatedAt,
    latestUpdatedAt,
    isStaleOver24h,

    todaySales: todayBucket ? todayBucket.salesTotal : null,
    todayOrdersCount: todayBucket ? todayBucket.orderCount : null,
    yesterdaySales: yesterdayBucket ? yesterdayBucket.salesTotal : null,
    yesterdayOrdersCount: yesterdayBucket ? yesterdayBucket.orderCount : null,
    vsYesterdayPercent,
    monthSales: monthBucket ? monthBucket.salesTotal : null,
    monthOrdersCount: monthBucket ? monthBucket.orderCount : null,
    gzTodaySales: showGzCard && gzBucket ? gzBucket.salesTotal : null,
    gzTodayOrders: showGzCard && gzBucket ? gzBucket.orderCount : null,
    rtxTodaySales: showRtxCard && rtxBucket ? rtxBucket.salesTotal : null,
    rtxTodayOrders: showRtxCard && rtxBucket ? rtxBucket.orderCount : null,
    showGzCard,
    showRtxCard,
    avgOrderValue,

    customerTotalDue,
    dueOrdersCount,
    courierReceivable,

    invCostValuation: inv ? finiteOrNull(inv.totalValuation) : null,
    invRetailValuation: inv ? finiteOrNull(inv.totalRetailValuation) : null,
    invTotalUnits: inv ? finiteOrNull(inv.totalUnits) : null,
    invSkuCount: inv ? finiteOrNull(inv.skuCount) : null,
    invLowStockCount: inv ? finiteOrNull(inv.lowStockCount) : null,
    invOutOfStockCount: inv ? finiteOrNull(inv.outOfStockCount) : null,
    lowStockList: inv?.lowStockList || [],

    pendingProductsCount,
    deletionRequestsCount,
    pendingSignupsCount,

    preOrderActiveCount: po ? finiteOrNull(po.activeOrders) : null,
    preOrderPendingPaymentCount,
    preOrderTotalDue,
    preOrderShipmentCount: po ? finiteOrNull(po.internationalShipments) : null,
    preOrderDeliveredThisMonth,

    canViewFinance: params.canViewFinance,
    finTotalBalance:
      params.canViewFinance && params.finGlobal
        ? finiteOrNull(params.finGlobal.totalBalance)
        : null,
    finCityBankBalance:
      params.canViewFinance && params.finGlobal
        ? finiteOrNull(params.finGlobal.cityBankBalance)
        : null,
    finWalletTotal:
      params.canViewFinance && params.finGlobal
        ? finiteOrNull(params.finGlobal.walletTotal)
        : null,
    finTodayIncome:
      params.canViewFinance && params.finDailyToday
        ? finiteOrNull(params.finDailyToday.totalIncome)
        : null,
    finTodayExpense:
      params.canViewFinance && params.finDailyToday
        ? finiteOrNull(params.finDailyToday.totalExpense)
        : null,
    finSupplierPayable:
      params.canViewFinance && params.finGlobal
        ? finiteOrNull(params.finGlobal.supplierPayableTotal)
        : null,
  };
}
