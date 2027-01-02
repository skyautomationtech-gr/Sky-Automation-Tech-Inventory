import {
  collection as fbCollection,
  doc as fbDoc,
  documentId as fbDocumentId,
  getCountFromServer as fbGetCountFromServer,
  getCircuitBreakerTrips,
  getDoc as fbGetDoc,
  getDocs as fbGetDocs,
  isBreakerOrQuotaStopError,
  limit as fbLimit,
  onSnapshot as fbOnSnapshot,
  orderBy as fbOrderBy,
  query as fbQuery,
  runTransaction as fbRunTransaction,
  where as fbWhere,
  writeBatch as fbWriteBatch,
  type Transaction,
} from './meteredFirestore';
import { auth, db } from './config';
import type { Order, Product, Variant } from '../types';
import {
  DHAKA_TIMEZONE,
  getDhakaDateNDaysAgoIso,
  getDhakaDayEndMs,
  getDhakaDayStartMs,
  getDhakaIsoDate,
  getDhakaMonthCalendarRange,
  getDhakaMonthPrefix,
  shiftDhakaYearMonth,
} from '../utils/dhakaDate';
import {
  isLegacySatCode,
  normalizeSubBrandCode,
} from '../utils/subBrands';
import {
  getProductAvailableStock,
  getVariantAvailableStock,
  resolveVariantCostPrice,
  resolveVariantReorderThreshold,
  resolveVariantSellingPrice,
} from '../utils/productVariants';
import { perfTrackListener, perfTrackRead, perfTrackWrite } from '../utils/perfLogger';

export const DASHBOARD_SUMMARY_COLLECTION = 'dashboard_summary';
export const DASHBOARD_INVENTORY_DOC_ID = 'inventory';
export const DASHBOARD_SALES_DAILY_PREFIX = 'sales_daily_';
export const DASHBOARD_SALES_MONTHLY_PREFIX = 'sales_monthly_';
export const DASHBOARD_LOW_STOCK_LIST_MAX = 20;
export const DASHBOARD_SALES_WINDOW_DAYS = 7;
export const DASHBOARD_REBUILD_PRODUCTS_LIMIT = 500;
export const DASHBOARD_REBUILD_ORDERS_LIMIT = 500;
export const DASHBOARD_SUMMARY_CACHE_TTL_MS = 3 * 60 * 1000;
export const DASHBOARD_SELF_HEAL_LOOKBACK_DAYS = 7;
export const DASHBOARD_SELF_HEAL_LOOKBACK_MONTHS = 2; // current month + previous month
export const DASHBOARD_SELF_HEAL_READ_CAP = 300;
export const DASHBOARD_SELF_HEAL_QUERY_CHUNK = 7;
export const DASHBOARD_SELF_HEAL_CALL_GAP_MS = 1500;
export const DASHBOARD_SELF_HEAL_START_DELAY_MS = 8000;

const SALES_CONFIRMED_STATUSES = new Set(['Confirmed', 'Packed', 'Shipped', 'Delivered']);

export interface DashboardInventoryLowStockItem {
  id: string;
  name: string;
  qty: number;
  reorderLevel: number;
}

export interface DashboardInventorySummaryDoc {
  id: 'inventory';
  totalValuation: number;
  totalRetailValuation?: number;
  totalUnits: number;
  skuCount: number;
  lowStockCount: number;
  lowStockList: DashboardInventoryLowStockItem[]; // max 20
  categoryCounts: Record<string, number>;
  outOfStockCount?: number;
  archiveCount?: number;
  pendingProductsCount?: number;
  deletionRequestsCount?: number;
  pendingSignupsCount?: number;
  updatedAt: number;
  updatedBy?: string;
}

export interface DashboardDailyBrandSales {
  salesTotal: number;
  orderCount: number;
  collectedAmount: number;
  dueAmount: number;
  dueOrdersCount?: number;
  returnedTotal: number;
  returnedCount: number;
}

export interface DashboardSalesDailyDoc {
  id: string; // sales_daily_YYYY-MM-DD
  date: string; // YYYY-MM-DD (Asia/Dhaka)
  brands: {
    sat: DashboardDailyBrandSales;
    [brandKey: string]: DashboardDailyBrandSales; // e.g. gz, rtx
  };
  updatedAt: number;
}

export interface DashboardSalesMonthlyDoc {
  id: string; // sales_monthly_YYYY-MM
  month: string; // YYYY-MM (Asia/Dhaka)
  brands: {
    sat: DashboardDailyBrandSales;
    [brandKey: string]: DashboardDailyBrandSales; // e.g. gz, rtx
  };
  updatedAt: number;
}

export interface DashboardSummaryAdapter {
  getDb: () => any;
  getCurrentUid: () => string | null;
  doc: (firestore: any, col: string, id: string) => any;
  collection: (firestore: any, col: string) => any;
  query: (target: any, ...constraints: any[]) => any;
  where: (field: any, op: string, value: any) => any;
  documentId: () => any;
  orderBy: (field: string, dir?: 'asc' | 'desc') => any;
  limit: (n: number) => any;
  getDoc: (ref: any) => Promise<any>;
  getDocs: (q: any) => Promise<any>;
  getCountFromServer: (q: any) => Promise<any>;
  runTransaction: <T = any>(firestore: any, updateFunction: (txn: any) => Promise<T>) => Promise<T>;
  writeBatch: (firestore: any) => any;
  onSnapshot: (ref: any, onNext: (snap: any) => void, onError?: (err: any) => void) => () => void;
  isCircuitBreakerOpen?: () => boolean;
}

const defaultAdapter: DashboardSummaryAdapter = {
  getDb: () => db,
  getCurrentUid: () => auth?.currentUser?.uid || null,
  doc: (firestore, col, id) => fbDoc(firestore, col, id),
  collection: (firestore, col) => fbCollection(firestore, col),
  query: (target, ...constraints) => fbQuery(target, ...constraints),
  where: (field, op, value) => fbWhere(field, op as any, value),
  documentId: () => fbDocumentId(),
  orderBy: (field, dir) => fbOrderBy(field, dir),
  limit: (n) => fbLimit(n),
  getDoc: (ref) => fbGetDoc(ref),
  getDocs: (q) => fbGetDocs(q),
  getCountFromServer: (q) => fbGetCountFromServer(q),
  runTransaction: (firestore, updateFunction) => fbRunTransaction(firestore, updateFunction),
  writeBatch: (firestore) => fbWriteBatch(firestore),
  onSnapshot: (ref, onNext, onError) => fbOnSnapshot(ref, onNext, onError),
  isCircuitBreakerOpen: () => getCircuitBreakerTrips().length > 0,
};

let activeAdapter: DashboardSummaryAdapter = defaultAdapter;

export function setDashboardSummaryAdapter(adapter: Partial<DashboardSummaryAdapter> | null): void {
  activeAdapter = adapter ? { ...defaultAdapter, ...adapter } : defaultAdapter;
}

// ==========================================
// IN-MEMORY SESSION CACHE & IN-FLIGHT DEDUP
// ==========================================
let cachedInventorySummary: { data: DashboardInventorySummaryDoc; ts: number } | null = null;
const cachedSalesDaily = new Map<string, { data: DashboardSalesDailyDoc; exists?: boolean; ts: number }>();
const cachedSalesMonthly = new Map<string, { data: DashboardSalesMonthlyDoc; exists?: boolean; ts: number }>();
let inventoryInFlight: Promise<DashboardInventorySummaryDoc | null> | null = null;
const salesDailyInFlight = new Map<string, Promise<DashboardSalesDailyDoc[]>>();
const salesOverviewInFlight = new Map<string, Promise<DashboardOverviewSalesSnapshot>>();
const inventorySummaryWatchers = new Set<(summary: DashboardInventorySummaryDoc | null) => void>();

function setCachedInventorySummary(data: DashboardInventorySummaryDoc | null, ts: number = Date.now()): void {
  cachedInventorySummary = data ? { data, ts } : null;
  inventorySummaryWatchers.forEach((cb) => {
    try {
      cb(data);
    } catch {}
  });
}

export function onDashboardInventorySummaryChange(
  listener: (summary: DashboardInventorySummaryDoc | null) => void
): () => void {
  inventorySummaryWatchers.add(listener);
  if (cachedInventorySummary?.data) {
    try {
      listener(cachedInventorySummary.data);
    } catch {}
  }
  return () => {
    inventorySummaryWatchers.delete(listener);
  };
}

export function resetDashboardSummaryCache(): void {
  setCachedInventorySummary(null);
  cachedSalesDaily.clear();
  cachedSalesMonthly.clear();
  inventoryInFlight = null;
  salesDailyInFlight.clear();
  salesOverviewInFlight.clear();
}

export function getCachedDashboardInventorySummary(): DashboardInventorySummaryDoc | null {
  return cachedInventorySummary?.data || null;
}

export function isDashboardInventoryCacheFresh(
  nowMs: number = Date.now(),
  ttlMs: number = DASHBOARD_SUMMARY_CACHE_TTL_MS
): boolean {
  return Boolean(cachedInventorySummary && nowMs - cachedInventorySummary.ts < ttlMs);
}

/**
 * Updates only the in-memory cached pendingProductsCount (0 reads/writes) and notifies
 * watchers (including App.tsx sidebar badge) immediately.
 */
export function syncCachedPendingProductsCount(freshCount: number, nowMs: number = Date.now()): void {
  const safeCount = Math.max(0, Math.round(Number(freshCount) || 0));
  const base = cachedInventorySummary?.data || createEmptyInventorySummary(nowMs);
  setCachedInventorySummary(
    {
      ...base,
      pendingProductsCount: safeCount,
      updatedAt: Math.max(base.updatedAt || 0, nowMs),
    },
    nowMs
  );
}

/**
 * Updates only the in-memory cached pendingSignupsCount (0 reads/writes).
 */
export function syncCachedPendingSignupsCount(freshCount: number, nowMs: number = Date.now()): void {
  const safeCount = Math.max(0, Math.round(Number(freshCount) || 0));
  const base = cachedInventorySummary?.data;
  if (!base) return;
  setCachedInventorySummary(
    {
      ...base,
      pendingSignupsCount: safeCount,
    },
    nowMs
  );
}

export async function reconcilePendingSignupsCountInTxn(
  freshCount: number,
  actorUid?: string,
  nowMs: number = Date.now()
): Promise<{ reconciled: boolean; previousCount: number; newCount: number }> {
  const safeFresh = Math.max(0, Math.round(Number(freshCount) || 0));
  const firestore = activeAdapter.getDb();
  const invRef = getDashboardInventoryDocRef();

  let previousCount = 0;
  let reconciled = false;
  let nextDoc: DashboardInventorySummaryDoc | null = null;

  await activeAdapter.runTransaction(firestore, async (txn: any) => {
    const snap = await txn.get(invRef);
    const exists = Boolean(snap && typeof snap.exists === 'function' ? snap.exists() : snap?.exists);
    const raw = exists && snap ? (typeof snap.data === 'function' ? snap.data() : snap.data) : null;
    const base = normalizeDashboardInventoryDoc(raw, nowMs);
    previousCount =
      typeof base.pendingSignupsCount === 'number'
        ? Math.max(0, Math.round(base.pendingSignupsCount))
        : -1;

    if (previousCount === safeFresh && exists) {
      nextDoc = base;
      reconciled = false;
      return;
    }

    const updated: DashboardInventorySummaryDoc = {
      ...base,
      pendingSignupsCount: safeFresh,
      updatedAt: nowMs,
      ...(actorUid ? { updatedBy: String(actorUid).slice(0, 128) } : base.updatedBy ? { updatedBy: base.updatedBy } : {}),
    };
    txn.set(invRef, serializeDashboardInventoryDoc(updated));
    nextDoc = updated;
    reconciled = true;
  });

  if (nextDoc) {
    setCachedInventorySummary(nextDoc, nowMs);
  }
  return { reconciled, previousCount: Math.max(0, previousCount), newCount: safeFresh };
}

/**
 * Single-transaction reconciliation of dashboard_summary/inventory.pendingProductsCount
 * against a fully loaded fresh server pending list. Never runs in a loop.
 */
export async function reconcilePendingProductsCountInTxn(
  freshCount: number,
  actorUid?: string,
  nowMs: number = Date.now()
): Promise<{ reconciled: boolean; previousCount: number; newCount: number }> {
  const safeFresh = Math.max(0, Math.round(Number(freshCount) || 0));
  const firestore = activeAdapter.getDb();
  const invRef = getDashboardInventoryDocRef();

  let previousCount = 0;
  let reconciled = false;
  let nextDoc: DashboardInventorySummaryDoc | null = null;

  await activeAdapter.runTransaction(firestore, async (txn: any) => {
    const snap = await txn.get(invRef);
    const exists = Boolean(snap && typeof snap.exists === 'function' ? snap.exists() : snap?.exists);
    const raw = exists && snap ? (typeof snap.data === 'function' ? snap.data() : snap.data) : null;
    const base = normalizeDashboardInventoryDoc(raw, nowMs);
    previousCount = Math.max(0, Math.round(Number(base.pendingProductsCount) || 0));

    if (previousCount === safeFresh && exists) {
      nextDoc = base;
      reconciled = false;
      return;
    }

    const updated: DashboardInventorySummaryDoc = {
      ...base,
      pendingProductsCount: safeFresh,
      updatedAt: nowMs,
      ...(actorUid ? { updatedBy: String(actorUid).slice(0, 128) } : base.updatedBy ? { updatedBy: base.updatedBy } : {}),
    };
    txn.set(invRef, serializeDashboardInventoryDoc(updated));
    nextDoc = updated;
    reconciled = true;
  });

  if (nextDoc) {
    setCachedInventorySummary(nextDoc, nowMs);
  } else {
    syncCachedPendingProductsCount(safeFresh, nowMs);
  }

  return { reconciled, previousCount, newCount: safeFresh };
}

// ==========================================
// DOCUMENT ID & REF HELPERS
// ==========================================
export function getDashboardSalesDailyDocId(dateIso: string): string {
  return `${DASHBOARD_SALES_DAILY_PREFIX}${dateIso}`;
}

export function getDashboardSalesMonthlyDocId(dateOrMonthPrefix: string): string {
  const monthPrefix = String(dateOrMonthPrefix || '').slice(0, 7);
  return `${DASHBOARD_SALES_MONTHLY_PREFIX}${monthPrefix}`;
}

export function getDashboardInventoryDocRef() {
  return activeAdapter.doc(
    activeAdapter.getDb(),
    DASHBOARD_SUMMARY_COLLECTION,
    DASHBOARD_INVENTORY_DOC_ID
  );
}

export function getDashboardSalesDailyDocRef(dateIso: string) {
  return activeAdapter.doc(
    activeAdapter.getDb(),
    DASHBOARD_SUMMARY_COLLECTION,
    getDashboardSalesDailyDocId(dateIso)
  );
}

export function getDashboardSalesMonthlyDocRef(dateOrMonthPrefix: string) {
  return activeAdapter.doc(
    activeAdapter.getDb(),
    DASHBOARD_SUMMARY_COLLECTION,
    getDashboardSalesMonthlyDocId(dateOrMonthPrefix)
  );
}

export function getLast7DhakaDateIsos(nowMs: number = Date.now()): string[] {
  const dates: string[] = [];
  for (let i = DASHBOARD_SALES_WINDOW_DAYS - 1; i >= 0; i -= 1) {
    dates.push(getDhakaDateNDaysAgoIso(i, nowMs));
  }
  return dates;
}

export function createEmptyBrandSales(): DashboardDailyBrandSales {
  return {
    salesTotal: 0,
    orderCount: 0,
    collectedAmount: 0,
    dueAmount: 0,
    dueOrdersCount: 0,
    returnedTotal: 0,
    returnedCount: 0,
  };
}

export function createEmptyInventorySummary(nowMs: number = Date.now()): DashboardInventorySummaryDoc {
  return {
    id: DASHBOARD_INVENTORY_DOC_ID,
    totalValuation: 0,
    totalRetailValuation: 0,
    totalUnits: 0,
    skuCount: 0,
    lowStockCount: 0,
    lowStockList: [],
    categoryCounts: {},
    outOfStockCount: 0,
    archiveCount: 0,
    pendingProductsCount: 0,
    deletionRequestsCount: 0,
    updatedAt: nowMs,
  };
}

export function createEmptySalesDailyDoc(dateIso: string, nowMs: number = Date.now()): DashboardSalesDailyDoc {
  return {
    id: getDashboardSalesDailyDocId(dateIso),
    date: dateIso,
    brands: {
      sat: createEmptyBrandSales(),
    },
    updatedAt: nowMs,
  };
}

export function createEmptySalesMonthlyDoc(
  dateOrMonthPrefix: string,
  nowMs: number = Date.now()
): DashboardSalesMonthlyDoc {
  const monthPrefix = String(dateOrMonthPrefix || '').slice(0, 7);
  return {
    id: getDashboardSalesMonthlyDocId(monthPrefix),
    month: monthPrefix,
    brands: {
      sat: createEmptyBrandSales(),
    },
    updatedAt: nowMs,
  };
}

function roundMoney2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function normalizeBrandKeyForSummary(rawBrand?: string | null): string {
  const norm = normalizeSubBrandCode(rawBrand);
  if (!norm || isLegacySatCode(norm)) return 'sat';
  return norm.toLowerCase();
}

function normalizeLowStockItem(item: Partial<DashboardInventoryLowStockItem>): DashboardInventoryLowStockItem {
  return {
    id: String(item.id || ''),
    name: String(item.name || 'Unnamed Product').slice(0, 120),
    qty: Math.max(0, Math.round(Number(item.qty) || 0)),
    reorderLevel: Math.max(0, Math.round(Number(item.reorderLevel) || 0)),
  };
}

function sortAndTrimLowStockList(
  list: DashboardInventoryLowStockItem[]
): DashboardInventoryLowStockItem[] {
  return [...list]
    .filter((item) => Boolean(item.id))
    .sort((a, b) => {
      const gapA = a.qty - a.reorderLevel;
      const gapB = b.qty - b.reorderLevel;
      if (gapA !== gapB) return gapA - gapB;
      return a.qty - b.qty || a.name.localeCompare(b.name);
    })
    .slice(0, DASHBOARD_LOW_STOCK_LIST_MAX);
}

// ==========================================
// PURE INVENTORY CONTRIBUTION & DELTA HELPERS
// ==========================================
export interface ProductInventoryContribution {
  included: boolean;
  skuCount: number;
  units: number;
  valuation: number;
  retailValuation: number;
  isLowStock: boolean;
  category: string;
  lowStockItem: DashboardInventoryLowStockItem | null;
  isOutOfStock: boolean;
  isArchived: boolean;
  isPendingReview: boolean;
  isDeletionPending: boolean;
}

export function computeProductInventoryContribution(
  product?: (Partial<Product> & { id?: string }) | null
): ProductInventoryContribution {
  if (!product) {
    return {
      included: false,
      skuCount: 0,
      units: 0,
      valuation: 0,
      retailValuation: 0,
      isLowStock: false,
      category: 'Uncategorized',
      lowStockItem: null,
      isOutOfStock: false,
      isArchived: false,
      isPendingReview: false,
      isDeletionPending: false,
    };
  }

  const avail = getProductAvailableStock(product as Product);
  const isArchived = Boolean(product.archived);
  const isPendingReview = !isArchived && product.status === 'pending_review';
  const isDeletionPending = product.deletionStatus === 'pending_approval';
  const isOutOfStock =
    !isArchived && (product.stockStatus === 'out_of_stock' || avail <= 0);

  if (isArchived || product.status !== 'approved') {
    return {
      included: false,
      skuCount: 0,
      units: 0,
      valuation: 0,
      retailValuation: 0,
      isLowStock: false,
      category: 'Uncategorized',
      lowStockItem: null,
      isOutOfStock,
      isArchived,
      isPendingReview,
      isDeletionPending,
    };
  }

  const allVars: Variant[] = Array.isArray(product.variants) ? product.variants : [];
  const activeVars = allVars.filter((v) => !v.inactive);
  const listVars = activeVars.length > 0 ? activeVars : allVars;

  const units = listVars.reduce((acc, v) => acc + Math.max(0, Number(v.stock) || 0), 0);
  const valuation = roundMoney2(
    listVars.reduce((acc, v) => {
      const qty = Math.max(0, Number(v.stock) || 0);
      const cost = resolveVariantCostPrice(Number(product.costPrice) || 0, v);
      return acc + qty * cost;
    }, 0)
  );
  const retailValuation = roundMoney2(
    listVars.reduce((acc, v) => {
      const qty = Math.max(0, Number(v.stock) || 0);
      const selling = resolveVariantSellingPrice(Number(product.sellingPrice) || 0, v);
      return acc + qty * selling;
    }, 0)
  );

  const reorderLevel = Math.max(0, Number(product.reorderThreshold) || 0);
  const isLowStock =
    avail <= reorderLevel ||
    listVars.some(
      (v) => getVariantAvailableStock(v) <= resolveVariantReorderThreshold(reorderLevel, v)
    );

  const category = String(product.mainCategory || product.category || 'Uncategorized').trim() || 'Uncategorized';
  const lowStockItem =
    isLowStock && product.id
      ? normalizeLowStockItem({
          id: product.id,
          name: product.name || 'Unnamed Product',
          qty: Math.max(0, avail),
          reorderLevel,
        })
      : null;

  return {
    included: true,
    skuCount: 1,
    units,
    valuation,
    retailValuation,
    isLowStock,
    category,
    lowStockItem,
    isOutOfStock,
    isArchived,
    isPendingReview,
    isDeletionPending,
  };
}

export function computeDashboardInventorySummaryFromProducts(
  products: Array<Product & { id: string }>,
  updatedBy?: string,
  nowMs: number = Date.now(),
  extra?: { pendingSignupsCount?: number }
): DashboardInventorySummaryDoc {
  const categoryCounts: Record<string, number> = {};
  const lowStockItems: DashboardInventoryLowStockItem[] = [];
  let totalValuation = 0;
  let totalRetailValuation = 0;
  let totalUnits = 0;
  let skuCount = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;
  let archiveCount = 0;
  let pendingProductsCount = 0;
  let deletionRequestsCount = 0;

  for (const prod of products) {
    const contrib = computeProductInventoryContribution(prod);
    if (contrib.isOutOfStock) outOfStockCount += 1;
    if (contrib.isArchived) archiveCount += 1;
    if (contrib.isPendingReview) pendingProductsCount += 1;
    if (contrib.isDeletionPending) deletionRequestsCount += 1;
    if (!contrib.included) continue;
    skuCount += contrib.skuCount;
    totalUnits += contrib.units;
    totalValuation += contrib.valuation;
    totalRetailValuation += contrib.retailValuation;
    if (contrib.isLowStock) {
      lowStockCount += 1;
      if (contrib.lowStockItem) {
        lowStockItems.push(contrib.lowStockItem);
      }
    }
    if (contrib.units > 0 || categoryCounts[contrib.category] !== undefined) {
      categoryCounts[contrib.category] = (categoryCounts[contrib.category] || 0) + contrib.units;
    } else {
      categoryCounts[contrib.category] = (categoryCounts[contrib.category] || 0) + 0;
    }
  }

  return {
    id: DASHBOARD_INVENTORY_DOC_ID,
    totalValuation: roundMoney2(totalValuation),
    totalRetailValuation: roundMoney2(totalRetailValuation),
    totalUnits: Math.max(0, Math.round(totalUnits)),
    skuCount: Math.max(0, Math.round(skuCount)),
    lowStockCount: Math.max(0, Math.round(lowStockCount)),
    lowStockList: sortAndTrimLowStockList(lowStockItems),
    categoryCounts,
    outOfStockCount: Math.max(0, Math.round(outOfStockCount)),
    archiveCount: Math.max(0, Math.round(archiveCount)),
    pendingProductsCount: Math.max(0, Math.round(pendingProductsCount)),
    deletionRequestsCount: Math.max(0, Math.round(deletionRequestsCount)),
    ...(typeof extra?.pendingSignupsCount === 'number'
      ? { pendingSignupsCount: Math.max(0, Math.round(extra.pendingSignupsCount)) }
      : {}),
    updatedAt: nowMs,
    ...(updatedBy ? { updatedBy } : {}),
  };
}

export function normalizeDashboardInventoryDoc(
  raw: any,
  nowMs: number = Date.now()
): DashboardInventorySummaryDoc {
  if (!raw || typeof raw !== 'object') {
    return createEmptyInventorySummary(nowMs);
  }
  const categoryCounts: Record<string, number> = {};
  if (raw.categoryCounts && typeof raw.categoryCounts === 'object') {
    for (const [k, v] of Object.entries(raw.categoryCounts)) {
      const val = Math.max(0, Math.round(Number(v) || 0));
      if (k && val >= 0) categoryCounts[k] = val;
    }
  }
  const rawList = Array.isArray(raw.lowStockList) ? raw.lowStockList : [];
  const lowStockList = sortAndTrimLowStockList(rawList.map(normalizeLowStockItem));
  return {
    id: DASHBOARD_INVENTORY_DOC_ID,
    totalValuation: roundMoney2(Math.max(0, Number(raw.totalValuation) || 0)),
    ...(typeof raw.totalRetailValuation === 'number' && Number.isFinite(raw.totalRetailValuation)
      ? { totalRetailValuation: roundMoney2(Math.max(0, Number(raw.totalRetailValuation) || 0)) }
      : {}),
    totalUnits: Math.max(0, Math.round(Number(raw.totalUnits) || 0)),
    skuCount: Math.max(0, Math.round(Number(raw.skuCount) || 0)),
    lowStockCount: Math.max(0, Math.round(Number(raw.lowStockCount) || 0)),
    lowStockList,
    categoryCounts,
    outOfStockCount: Math.max(0, Math.round(Number(raw.outOfStockCount) || 0)),
    archiveCount: Math.max(0, Math.round(Number(raw.archiveCount) || 0)),
    pendingProductsCount: Math.max(0, Math.round(Number(raw.pendingProductsCount) || 0)),
    deletionRequestsCount: Math.max(0, Math.round(Number(raw.deletionRequestsCount) || 0)),
    ...(typeof raw.pendingSignupsCount === 'number' && Number.isFinite(raw.pendingSignupsCount)
      ? { pendingSignupsCount: Math.max(0, Math.round(raw.pendingSignupsCount)) }
      : {}),
    updatedAt: Number(raw.updatedAt) || nowMs,
    ...(raw.updatedBy ? { updatedBy: String(raw.updatedBy) } : {}),
  };
}

export interface ProductChangePair {
  productId: string;
  oldProduct: (Partial<Product> & { id?: string }) | null;
  newProduct: (Partial<Product> & { id?: string }) | null;
}

/**
 * Applies one or more product before/after changes to the parent-owned dashboard_summary/inventory doc.
 */
export function applyProductInventoryDeltas(
  prevDoc: DashboardInventorySummaryDoc | null | undefined,
  changes: ProductChangePair[],
  updatedBy?: string,
  nowMs: number = Date.now()
): DashboardInventorySummaryDoc {
  const next = normalizeDashboardInventoryDoc(prevDoc, nowMs);
  const lowStockMap = new Map<string, DashboardInventoryLowStockItem>();
  for (const item of next.lowStockList) {
    lowStockMap.set(item.id, item);
  }
  const categoryCounts: Record<string, number> = { ...next.categoryCounts };

  let totalValuation = next.totalValuation;
  const trackRetail =
    typeof next.totalRetailValuation === 'number' || !prevDoc || (prevDoc.skuCount || 0) === 0;
  let totalRetailValuation = trackRetail ? Number(next.totalRetailValuation || 0) : undefined;
  let totalUnits = next.totalUnits;
  let skuCount = next.skuCount;
  let lowStockCount = next.lowStockCount;
  let outOfStockCount = next.outOfStockCount ?? 0;
  let archiveCount = next.archiveCount ?? 0;
  let pendingProductsCount = next.pendingProductsCount ?? 0;
  let deletionRequestsCount = next.deletionRequestsCount ?? 0;

  for (const change of changes) {
    const oldP = change.oldProduct ? { ...change.oldProduct, id: change.oldProduct.id || change.productId } : null;
    const newP = change.newProduct ? { ...change.newProduct, id: change.newProduct.id || change.productId } : null;

    const oldC = computeProductInventoryContribution(oldP);
    const newC = computeProductInventoryContribution(newP);

    skuCount = Math.max(0, skuCount - oldC.skuCount + newC.skuCount);
    totalUnits = Math.max(0, totalUnits - oldC.units + newC.units);
    totalValuation = Math.max(0, roundMoney2(totalValuation - oldC.valuation + newC.valuation));
    if (totalRetailValuation !== undefined) {
      totalRetailValuation = Math.max(
        0,
        roundMoney2(totalRetailValuation - oldC.retailValuation + newC.retailValuation)
      );
    }
    lowStockCount = Math.max(0, lowStockCount - (oldC.isLowStock ? 1 : 0) + (newC.isLowStock ? 1 : 0));
    outOfStockCount = Math.max(0, outOfStockCount - (oldC.isOutOfStock ? 1 : 0) + (newC.isOutOfStock ? 1 : 0));
    archiveCount = Math.max(0, archiveCount - (oldC.isArchived ? 1 : 0) + (newC.isArchived ? 1 : 0));
    pendingProductsCount = Math.max(
      0,
      pendingProductsCount - (oldC.isPendingReview ? 1 : 0) + (newC.isPendingReview ? 1 : 0)
    );
    deletionRequestsCount = Math.max(
      0,
      deletionRequestsCount - (oldC.isDeletionPending ? 1 : 0) + (newC.isDeletionPending ? 1 : 0)
    );

    if (oldC.included) {
      const prevCat = Math.max(0, (categoryCounts[oldC.category] || 0) - oldC.units);
      if (prevCat <= 0) {
        delete categoryCounts[oldC.category];
      } else {
        categoryCounts[oldC.category] = prevCat;
      }
    }
    if (newC.included) {
      const nextCat = Math.max(0, (categoryCounts[newC.category] || 0) + newC.units);
      if (nextCat > 0 || newC.skuCount > 0) {
        categoryCounts[newC.category] = nextCat;
      }
    }

    lowStockMap.delete(change.productId);
    if (newC.included && newC.isLowStock && newC.lowStockItem) {
      lowStockMap.set(change.productId, newC.lowStockItem);
    }
  }

  return {
    id: DASHBOARD_INVENTORY_DOC_ID,
    totalValuation,
    ...(totalRetailValuation !== undefined ? { totalRetailValuation } : {}),
    totalUnits,
    skuCount,
    lowStockCount,
    lowStockList: sortAndTrimLowStockList(Array.from(lowStockMap.values())),
    categoryCounts,
    outOfStockCount,
    archiveCount,
    pendingProductsCount,
    deletionRequestsCount,
    ...(typeof next.pendingSignupsCount === 'number'
      ? { pendingSignupsCount: next.pendingSignupsCount }
      : {}),
    updatedAt: nowMs,
    ...(updatedBy ? { updatedBy } : next.updatedBy ? { updatedBy: next.updatedBy } : {}),
  };
}

/**
 * Strips undefined keys and prepares inventory summary doc for Firestore write rules.
 */
export function serializeDashboardInventoryDoc(
  docData: DashboardInventorySummaryDoc
): Record<string, any> {
  const out: Record<string, any> = {
    id: DASHBOARD_INVENTORY_DOC_ID,
    totalValuation: roundMoney2(Math.max(0, Number(docData.totalValuation) || 0)),
    ...(typeof docData.totalRetailValuation === 'number' && Number.isFinite(docData.totalRetailValuation)
      ? { totalRetailValuation: roundMoney2(Math.max(0, Number(docData.totalRetailValuation) || 0)) }
      : {}),
    totalUnits: Math.max(0, Math.round(Number(docData.totalUnits) || 0)),
    skuCount: Math.max(0, Math.round(Number(docData.skuCount) || 0)),
    lowStockCount: Math.max(0, Math.round(Number(docData.lowStockCount) || 0)),
    lowStockList: sortAndTrimLowStockList(docData.lowStockList || []).map((i) => ({
      id: i.id,
      name: i.name,
      qty: i.qty,
      reorderLevel: i.reorderLevel,
    })),
    categoryCounts: { ...(docData.categoryCounts || {}) },
    outOfStockCount: Math.max(0, Math.round(Number(docData.outOfStockCount) || 0)),
    archiveCount: Math.max(0, Math.round(Number(docData.archiveCount) || 0)),
    pendingProductsCount: Math.max(0, Math.round(Number(docData.pendingProductsCount) || 0)),
    deletionRequestsCount: Math.max(0, Math.round(Number(docData.deletionRequestsCount) || 0)),
    ...(typeof docData.pendingSignupsCount === 'number' && Number.isFinite(docData.pendingSignupsCount)
      ? { pendingSignupsCount: Math.max(0, Math.round(docData.pendingSignupsCount)) }
      : {}),
    updatedAt: Number(docData.updatedAt) || Date.now(),
  };
  if (docData.updatedBy) {
    out.updatedBy = String(docData.updatedBy).slice(0, 128);
  }
  return out;
}

// ==========================================
// PURE DAILY SALES CONTRIBUTION & DELTA HELPERS
// ==========================================
export function isOrderConfirmedForDashboard(status?: string | null): boolean {
  return Boolean(status && SALES_CONFIRMED_STATUSES.has(status));
}

export function isOrderReturnedForDashboard(status?: string | null): boolean {
  return status === 'Returned/Cancelled';
}

export function computeOrderSalesBucket(order?: Partial<Order> | null): DashboardDailyBrandSales {
  if (!order) return createEmptyBrandSales();
  if (isOrderReturnedForDashboard(order.status)) {
    return {
      salesTotal: 0,
      orderCount: 0,
      collectedAmount: 0,
      dueAmount: 0,
      dueOrdersCount: 0,
      returnedTotal: roundMoney2(Math.max(0, Number(order.totalAmount) || 0)),
      returnedCount: 1,
    };
  }
  if (!isOrderConfirmedForDashboard(order.status)) {
    return createEmptyBrandSales();
  }
  const total = roundMoney2(Math.max(0, Number(order.totalAmount) || 0));
  const paid = roundMoney2(Math.max(0, Number(order.amountPaid) || 0));
  const due = roundMoney2(
    order.amountDue !== undefined
      ? Math.max(0, Number(order.amountDue) || 0)
      : Math.max(0, total - paid)
  );
  return {
    salesTotal: total,
    orderCount: 1,
    collectedAmount: paid,
    dueAmount: due,
    dueOrdersCount: due > 0 ? 1 : 0,
    returnedTotal: 0,
    returnedCount: 0,
  };
}

function addBuckets(a: DashboardDailyBrandSales, b: DashboardDailyBrandSales, sign: 1 | -1 = 1): DashboardDailyBrandSales {
  return {
    salesTotal: roundMoney2(Math.max(0, a.salesTotal + sign * b.salesTotal)),
    orderCount: Math.max(0, Math.round(a.orderCount + sign * b.orderCount)),
    collectedAmount: roundMoney2(Math.max(0, a.collectedAmount + sign * b.collectedAmount)),
    dueAmount: roundMoney2(Math.max(0, a.dueAmount + sign * b.dueAmount)),
    dueOrdersCount: Math.max(0, Math.round((a.dueOrdersCount || 0) + sign * (b.dueOrdersCount || 0))),
    returnedTotal: roundMoney2(Math.max(0, a.returnedTotal + sign * b.returnedTotal)),
    returnedCount: Math.max(0, Math.round(a.returnedCount + sign * b.returnedCount)),
  };
}

export function normalizeBrandSalesBucket(raw: any): DashboardDailyBrandSales {
  if (!raw || typeof raw !== 'object') return createEmptyBrandSales();
  return {
    salesTotal: roundMoney2(Math.max(0, Number(raw.salesTotal) || 0)),
    orderCount: Math.max(0, Math.round(Number(raw.orderCount) || 0)),
    collectedAmount: roundMoney2(Math.max(0, Number(raw.collectedAmount) || 0)),
    dueAmount: roundMoney2(Math.max(0, Number(raw.dueAmount) || 0)),
    dueOrdersCount: Math.max(0, Math.round(Number(raw.dueOrdersCount) || 0)),
    returnedTotal: roundMoney2(Math.max(0, Number(raw.returnedTotal) || 0)),
    returnedCount: Math.max(0, Math.round(Number(raw.returnedCount) || 0)),
  };
}

export function normalizeDashboardSalesDailyDoc(
  raw: any,
  dateIso: string,
  nowMs: number = Date.now()
): DashboardSalesDailyDoc {
  const brands: Record<string, DashboardDailyBrandSales> = {
    sat: createEmptyBrandSales(),
  };
  if (raw?.brands && typeof raw.brands === 'object') {
    for (const [key, bucket] of Object.entries(raw.brands)) {
      const cleanKey = String(key || '').trim().toLowerCase();
      if (!cleanKey) continue;
      brands[cleanKey] = normalizeBrandSalesBucket(bucket);
    }
  }
  return {
    id: getDashboardSalesDailyDocId(dateIso),
    date: dateIso,
    brands: brands as DashboardSalesDailyDoc['brands'],
    updatedAt: Number(raw?.updatedAt) || nowMs,
  };
}

export function normalizeDashboardSalesMonthlyDoc(
  raw: any,
  dateOrMonthPrefix: string,
  nowMs: number = Date.now()
): DashboardSalesMonthlyDoc {
  const monthPrefix = String(dateOrMonthPrefix || '').slice(0, 7);
  const brands: Record<string, DashboardDailyBrandSales> = {
    sat: createEmptyBrandSales(),
  };
  if (raw?.brands && typeof raw.brands === 'object') {
    for (const [key, bucket] of Object.entries(raw.brands)) {
      const cleanKey = String(key || '').trim().toLowerCase();
      if (!cleanKey) continue;
      brands[cleanKey] = normalizeBrandSalesBucket(bucket);
    }
  }
  return {
    id: getDashboardSalesMonthlyDocId(monthPrefix),
    month: monthPrefix,
    brands: brands as DashboardSalesMonthlyDoc['brands'],
    updatedAt: Number(raw?.updatedAt) || nowMs,
  };
}

export function recomputeSatTotalInSalesDoc<T extends { brands: { sat: DashboardDailyBrandSales; [k: string]: DashboardDailyBrandSales } }>(
  docData: T
): T {
  const sat = createEmptyBrandSales();
  for (const [k, bucket] of Object.entries(docData.brands)) {
    if (k === 'sat') continue;
    sat.salesTotal = roundMoney2(sat.salesTotal + (bucket.salesTotal || 0));
    sat.orderCount += bucket.orderCount || 0;
    sat.collectedAmount = roundMoney2(sat.collectedAmount + (bucket.collectedAmount || 0));
    sat.dueAmount = roundMoney2(sat.dueAmount + (bucket.dueAmount || 0));
    sat.dueOrdersCount = (sat.dueOrdersCount || 0) + (bucket.dueOrdersCount || 0);
    sat.returnedTotal = roundMoney2(sat.returnedTotal + (bucket.returnedTotal || 0));
    sat.returnedCount += bucket.returnedCount || 0;
  }
  return {
    ...docData,
    brands: {
      ...docData.brands,
      sat,
    },
  };
}

function applyOrderDeltaToBrandMap(
  baseBrands: Record<string, DashboardDailyBrandSales>,
  oldOrder: Partial<Order> | null,
  newOrder: Partial<Order> | null
): Record<string, DashboardDailyBrandSales> {
  const brands: Record<string, DashboardDailyBrandSales> = { ...baseBrands };

  if (oldOrder) {
    const oldBrand = normalizeBrandKeyForSummary(oldOrder.subBrand);
    const oldBucket = computeOrderSalesBucket(oldOrder);
    if (
      oldBucket.salesTotal ||
      oldBucket.orderCount ||
      oldBucket.collectedAmount ||
      oldBucket.dueAmount ||
      oldBucket.dueOrdersCount ||
      oldBucket.returnedTotal ||
      oldBucket.returnedCount
    ) {
      if (oldBrand !== 'sat') {
        brands[oldBrand] = addBuckets(brands[oldBrand] || createEmptyBrandSales(), oldBucket, -1);
      }
      brands.sat = addBuckets(brands.sat || createEmptyBrandSales(), oldBucket, -1);
    }
  }

  if (newOrder) {
    const newBrand = normalizeBrandKeyForSummary(newOrder.subBrand);
    const newBucket = computeOrderSalesBucket(newOrder);
    if (
      newBucket.salesTotal ||
      newBucket.orderCount ||
      newBucket.collectedAmount ||
      newBucket.dueAmount ||
      newBucket.dueOrdersCount ||
      newBucket.returnedTotal ||
      newBucket.returnedCount
    ) {
      if (newBrand !== 'sat') {
        brands[newBrand] = addBuckets(brands[newBrand] || createEmptyBrandSales(), newBucket, 1);
      }
      brands.sat = addBuckets(brands.sat || createEmptyBrandSales(), newBucket, 1);
    }
  }

  return brands;
}

/**
 * Applies an order before/after transition to dashboard_summary/sales_daily_{YYYY-MM-DD}.
 * Updates both the specific selling brand key (e.g. 'gz', 'rtx') and 'sat' total.
 */
export function applyOrderSalesDelta(
  prevDoc: DashboardSalesDailyDoc | null | undefined,
  dateIso: string,
  oldOrder: Partial<Order> | null,
  newOrder: Partial<Order> | null,
  nowMs: number = Date.now()
): DashboardSalesDailyDoc {
  const next = normalizeDashboardSalesDailyDoc(prevDoc, dateIso, nowMs);
  const brands = applyOrderDeltaToBrandMap(next.brands, oldOrder, newOrder);

  return {
    id: getDashboardSalesDailyDocId(dateIso),
    date: dateIso,
    brands: brands as DashboardSalesDailyDoc['brands'],
    updatedAt: nowMs,
  };
}

/**
 * Applies an order before/after transition to dashboard_summary/sales_monthly_{YYYY-MM}.
 */
export function applyOrderMonthlySalesDelta(
  prevDoc: DashboardSalesMonthlyDoc | null | undefined,
  dateOrMonthPrefix: string,
  oldOrder: Partial<Order> | null,
  newOrder: Partial<Order> | null,
  nowMs: number = Date.now()
): DashboardSalesMonthlyDoc {
  const monthPrefix = String(dateOrMonthPrefix || '').slice(0, 7);
  const next = normalizeDashboardSalesMonthlyDoc(prevDoc, monthPrefix, nowMs);
  const brands = applyOrderDeltaToBrandMap(next.brands, oldOrder, newOrder);

  return {
    id: getDashboardSalesMonthlyDocId(monthPrefix),
    month: monthPrefix,
    brands: brands as DashboardSalesMonthlyDoc['brands'],
    updatedAt: nowMs,
  };
}

export function computeDashboardSalesDailyDocsFromOrders(
  orders: Order[],
  dateIsos: string[],
  nowMs: number = Date.now()
): DashboardSalesDailyDoc[] {
  const byDate = new Map<string, DashboardSalesDailyDoc>();
  for (const iso of dateIsos) {
    byDate.set(iso, createEmptySalesDailyDoc(iso, nowMs));
  }

  for (const order of orders) {
    if (!order) continue;
    const orderIso = getDhakaIsoDate(order.createdAt || nowMs);
    const existing = byDate.get(orderIso);
    if (!existing) continue;
    const updated = applyOrderSalesDelta(existing, orderIso, null, order, nowMs);
    byDate.set(orderIso, updated);
  }

  return dateIsos.map((iso) => recomputeSatTotalInSalesDoc(byDate.get(iso)!));
}

export function computeDashboardSalesMonthlyDocFromOrders(
  orders: Order[],
  monthPrefix: string,
  nowMs: number = Date.now()
): DashboardSalesMonthlyDoc {
  let docData = createEmptySalesMonthlyDoc(monthPrefix, nowMs);
  for (const order of orders) {
    if (!order) continue;
    const orderMonth = getDhakaMonthPrefix(order.createdAt || nowMs);
    if (orderMonth !== monthPrefix) continue;
    docData = applyOrderMonthlySalesDelta(docData, monthPrefix, null, order, nowMs);
  }
  return recomputeSatTotalInSalesDoc(docData);
}

// ==========================================
// SCOPE-AWARE SALES AGGREGATION FOR DASHBOARD
// ==========================================
export interface AggregatedDashboardSales {
  todaySales: number;
  todayOrdersCount: number;
  yesterdaySales: number;
  vsYesterdayPercent: number;
  totalDue: number;
  totalCollected: number;
  collectionRate: number;
  windowSalesTotal: number;
  todayBrandSplit: Record<string, number>;
  dueBrandSplit: Record<string, number>;
  brandSummaryRows: Array<{
    key: string;
    code: string;
    salesTotal: number;
    orderCount: number;
    dueAmount: number;
  }>;
  weeklySalesTrend: Array<{
    dateIso: string;
    day: string;
    amount: number;
    count: number;
  }>;
  latestUpdatedAt: number;
}

export function pickScopedBucketFromSalesDoc(
  salesDoc: Pick<DashboardSalesDailyDoc, 'brands'> | null | undefined,
  options: {
    brandScope: string;
    isSuperAdmin: boolean;
    allowedBrandKeys: string[]; // lowercase e.g. ['gz'] or ['gz', 'rtx']
  }
): DashboardDailyBrandSales {
  if (!salesDoc?.brands) return createEmptyBrandSales();

  const normalizedScope = String(options.brandScope || 'ALL').trim().toUpperCase();
  const isAllScope = !normalizedScope || normalizedScope === 'ALL';

  // Single specific brand requested
  if (!isAllScope) {
    const scopeKey =
      normalizedScope === 'LEGACY_SAT' || normalizedScope === 'SAT'
        ? 'sat'
        : normalizedScope.toLowerCase();
    if (!options.isSuperAdmin && (scopeKey === 'sat' || !options.allowedBrandKeys.includes(scopeKey))) {
      return createEmptyBrandSales();
    }
    return normalizeBrandSalesBucket(salesDoc.brands[scopeKey]);
  }

  // "All Selling Brands" scope:
  // - Super Admin: strictly sum all non-'sat' selling brand maps (e.g. gz + rtx)
  // - Brand Admin / Staff: strictly sum ONLY their allowed brand key(s)
  const total = createEmptyBrandSales();
  for (const [k, rawBucket] of Object.entries(salesDoc.brands)) {
    const key = k.toLowerCase();
    if (key === 'sat') continue;
    if (!options.isSuperAdmin && !options.allowedBrandKeys.includes(key)) {
      continue;
    }
    const b = normalizeBrandSalesBucket(rawBucket);
    total.salesTotal = roundMoney2(total.salesTotal + b.salesTotal);
    total.orderCount += b.orderCount;
    total.collectedAmount = roundMoney2(total.collectedAmount + b.collectedAmount);
    total.dueAmount = roundMoney2(total.dueAmount + b.dueAmount);
    total.dueOrdersCount = (total.dueOrdersCount || 0) + (b.dueOrdersCount || 0);
    total.returnedTotal = roundMoney2(total.returnedTotal + b.returnedTotal);
    total.returnedCount += b.returnedCount;
  }
  return total;
}

export function aggregateSalesFromDailyDocs(
  dailyDocs: DashboardSalesDailyDoc[],
  options: {
    brandScope: string;
    isSuperAdmin: boolean;
    allowedBrandIds: string[]; // e.g. ['GZ'] or ['GZ', 'RTX']
    sellingBrandCodes?: string[]; // e.g. ['GZ', 'RTX']
    nowMs?: number;
  }
): AggregatedDashboardSales {
  const nowMs = options.nowMs ?? Date.now();
  const dateIsos = getLast7DhakaDateIsos(nowMs);
  const todayIso = dateIsos[dateIsos.length - 1];
  const yesterdayIso = dateIsos[dateIsos.length - 2];

  const allowedBrandKeys = Array.from(
    new Set(
      (options.allowedBrandIds || [])
        .map((c) => normalizeBrandKeyForSummary(c))
        .filter((k) => Boolean(k) && k !== 'sat')
    )
  );
  const sellingKeys = Array.from(
    new Set(
      (options.sellingBrandCodes || [])
        .map((c) => normalizeBrandKeyForSummary(c))
        .filter((k) => Boolean(k) && k !== 'sat')
    )
  );

  const byDate = new Map<string, DashboardSalesDailyDoc>();
  let latestUpdatedAt = 0;
  for (const d of dailyDocs) {
    if (!d?.date) continue;
    byDate.set(d.date, d);
    if ((d.updatedAt || 0) > latestUpdatedAt) latestUpdatedAt = d.updatedAt;
  }

  const pickOpts = {
    brandScope: options.brandScope,
    isSuperAdmin: options.isSuperAdmin,
    allowedBrandKeys,
  };

  const todayDoc = byDate.get(todayIso);
  const yesterdayDoc = byDate.get(yesterdayIso);

  const todayBucket = pickScopedBucketFromSalesDoc(todayDoc, pickOpts);
  const yesterdayBucket = pickScopedBucketFromSalesDoc(yesterdayDoc, pickOpts);

  let vsYesterdayPercent = 0;
  if (yesterdayBucket.salesTotal > 0) {
    vsYesterdayPercent = Math.round(
      ((todayBucket.salesTotal - yesterdayBucket.salesTotal) / yesterdayBucket.salesTotal) * 100
    );
  } else if (todayBucket.salesTotal > 0) {
    vsYesterdayPercent = 100;
  }

  const todayBrandSplit: Record<string, number> = {};
  const dueBrandSplit: Record<string, number> = {};
  const brandTotalsMap = new Map<
    string,
    { key: string; code: string; salesTotal: number; orderCount: number; dueAmount: number }
  >();

  for (const k of sellingKeys) {
    if (!options.isSuperAdmin && !allowedBrandKeys.includes(k)) continue;
    const code = k.toUpperCase();
    todayBrandSplit[code] = normalizeBrandSalesBucket(todayDoc?.brands?.[k]).salesTotal;
    dueBrandSplit[code] = 0;
    brandTotalsMap.set(k, { key: k, code, salesTotal: 0, orderCount: 0, dueAmount: 0 });
  }

  let totalDue = 0;
  let totalCollected = 0;
  let windowSalesTotal = 0;
  const weeklySalesTrend: AggregatedDashboardSales['weeklySalesTrend'] = [];

  for (const iso of dateIsos) {
    const docData = byDate.get(iso);
    const dayBucket = pickScopedBucketFromSalesDoc(docData, pickOpts);
    const dayStartMs = getDhakaDayStartMs(iso);
    const dayName = new Date(dayStartMs + 12 * 60 * 60 * 1000).toLocaleDateString('en-US', {
      weekday: 'short',
      timeZone: DHAKA_TIMEZONE,
    });

    weeklySalesTrend.push({
      dateIso: iso,
      day: dayName,
      amount: dayBucket.salesTotal,
      count: dayBucket.orderCount,
    });

    windowSalesTotal = roundMoney2(windowSalesTotal + dayBucket.salesTotal);
    totalDue = roundMoney2(totalDue + dayBucket.dueAmount);
    totalCollected = roundMoney2(totalCollected + dayBucket.collectedAmount);

    if (docData?.brands) {
      for (const [rawKey, rawBucket] of Object.entries(docData.brands)) {
        const key = rawKey.toLowerCase();
        if (key === 'sat') continue;
        if (!options.isSuperAdmin && !allowedBrandKeys.includes(key)) continue;
        const b = normalizeBrandSalesBucket(rawBucket);
        const code = key.toUpperCase();
        dueBrandSplit[code] = roundMoney2((dueBrandSplit[code] || 0) + b.dueAmount);
        if (!brandTotalsMap.has(key)) {
          brandTotalsMap.set(key, { key, code, salesTotal: 0, orderCount: 0, dueAmount: 0 });
        }
        const entry = brandTotalsMap.get(key)!;
        entry.salesTotal = roundMoney2(entry.salesTotal + b.salesTotal);
        entry.orderCount += b.orderCount;
        entry.dueAmount = roundMoney2(entry.dueAmount + b.dueAmount);
      }
    }
  }

  const paidPlusDue = totalCollected + totalDue;
  const collectionRate = paidPlusDue > 0 ? Math.round((totalCollected / paidPlusDue) * 100) : 100;

  return {
    todaySales: todayBucket.salesTotal,
    todayOrdersCount: todayBucket.orderCount,
    yesterdaySales: yesterdayBucket.salesTotal,
    vsYesterdayPercent,
    totalDue,
    totalCollected,
    collectionRate,
    windowSalesTotal,
    todayBrandSplit,
    dueBrandSplit,
    brandSummaryRows: Array.from(brandTotalsMap.values()),
    weeklySalesTrend,
    latestUpdatedAt,
  };
}

// ==========================================
// TRANSACTIONAL UPDATE HELPERS (USED BY DB.TS & PREORDERDB.TS)
// ==========================================
export async function readDashboardInventoryInTxn(
  txn: Transaction
): Promise<DashboardInventorySummaryDoc> {
  const snap = await txn.get(getDashboardInventoryDocRef());
  if (!snap || !snap.exists()) {
    return createEmptyInventorySummary();
  }
  return normalizeDashboardInventoryDoc(snap.data());
}

export function writeDashboardInventoryDeltaInTxn(
  txn: Transaction,
  prevSummary: DashboardInventorySummaryDoc,
  changes: ProductChangePair[],
  updatedBy?: string,
  nowMs: number = Date.now()
): DashboardInventorySummaryDoc {
  const next = applyProductInventoryDeltas(prevSummary, changes, updatedBy, nowMs);
  txn.set(getDashboardInventoryDocRef(), serializeDashboardInventoryDoc(next));
  setCachedInventorySummary(next, nowMs);
  return next;
}

export async function readDashboardSalesDailyInTxn(
  txn: Transaction,
  dateIso: string
): Promise<DashboardSalesDailyDoc> {
  const snap = await txn.get(getDashboardSalesDailyDocRef(dateIso));
  if (!snap || !snap.exists()) {
    return createEmptySalesDailyDoc(dateIso);
  }
  return normalizeDashboardSalesDailyDoc(snap.data(), dateIso);
}

export function writeDashboardSalesDailyDeltaInTxn(
  txn: Transaction,
  prevDoc: DashboardSalesDailyDoc,
  dateIso: string,
  oldOrder: Partial<Order> | null,
  newOrder: Partial<Order> | null,
  nowMs: number = Date.now()
): DashboardSalesDailyDoc {
  const next = applyOrderSalesDelta(prevDoc, dateIso, oldOrder, newOrder, nowMs);
  txn.set(getDashboardSalesDailyDocRef(dateIso), next);
  cachedSalesDaily.set(dateIso, { data: next, exists: true, ts: nowMs });
  return next;
}

export async function readDashboardSalesMonthlyInTxn(
  txn: Transaction,
  dateOrMonthPrefix: string
): Promise<DashboardSalesMonthlyDoc> {
  const monthPrefix = String(dateOrMonthPrefix || '').slice(0, 7);
  const snap = await txn.get(getDashboardSalesMonthlyDocRef(monthPrefix));
  if (!snap || !snap.exists()) {
    return createEmptySalesMonthlyDoc(monthPrefix);
  }
  return normalizeDashboardSalesMonthlyDoc(snap.data(), monthPrefix);
}

export function writeDashboardSalesMonthlyDeltaInTxn(
  txn: Transaction,
  prevDoc: DashboardSalesMonthlyDoc,
  dateOrMonthPrefix: string,
  oldOrder: Partial<Order> | null,
  newOrder: Partial<Order> | null,
  nowMs: number = Date.now()
): DashboardSalesMonthlyDoc {
  const monthPrefix = String(dateOrMonthPrefix || '').slice(0, 7);
  const next = applyOrderMonthlySalesDelta(prevDoc, monthPrefix, oldOrder, newOrder, nowMs);
  txn.set(getDashboardSalesMonthlyDocRef(monthPrefix), next);
  cachedSalesMonthly.set(monthPrefix, { data: next, exists: true, ts: nowMs });
  return next;
}

export interface DashboardSalesPeriodTxnState {
  daily: DashboardSalesDailyDoc;
  monthly: DashboardSalesMonthlyDoc;
}

export async function readDashboardSalesPeriodInTxn(
  txn: Transaction,
  dateIso: string
): Promise<DashboardSalesPeriodTxnState> {
  const [daily, monthly] = await Promise.all([
    readDashboardSalesDailyInTxn(txn, dateIso),
    readDashboardSalesMonthlyInTxn(txn, dateIso),
  ]);
  return { daily, monthly };
}

export function writeDashboardSalesPeriodDeltaInTxn(
  txn: Transaction,
  prevState: DashboardSalesPeriodTxnState,
  dateIso: string,
  oldOrder: Partial<Order> | null,
  newOrder: Partial<Order> | null,
  nowMs: number = Date.now()
): DashboardSalesPeriodTxnState {
  const daily = writeDashboardSalesDailyDeltaInTxn(
    txn,
    prevState.daily,
    dateIso,
    oldOrder,
    newOrder,
    nowMs
  );
  const monthly = writeDashboardSalesMonthlyDeltaInTxn(
    txn,
    prevState.monthly,
    dateIso,
    oldOrder,
    newOrder,
    nowMs
  );
  return { daily, monthly };
}

// ==========================================
// DASHBOARD READ / SINGLE-DOC LISTENER (BUDGET <= 10 READS)
// ==========================================
export function subscribeDashboardInventorySummary(
  onData: (summary: DashboardInventorySummaryDoc | null) => void,
  onError?: (err: unknown) => void
): () => void {
  if (!activeAdapter.getCurrentUid()) {
    onData(cachedInventorySummary?.data || null);
    return () => {};
  }
  const ref = getDashboardInventoryDocRef();
  const stopPerf = perfTrackListener('dashboard_summary/inventory');
  const unsub = activeAdapter.onSnapshot(
    ref,
    (snap: any) => {
      if (!snap || !snap.exists()) {
        onData(null);
        return;
      }
      const normalized = normalizeDashboardInventoryDoc(snap.data());
      setCachedInventorySummary(normalized, Date.now());
      if (!snap?.metadata?.fromCache) {
        perfTrackRead('dashboard_summary/inventory', 1);
      }
      onData(normalized);
    },
    (err: any) => {
      if (onError) onError(err);
    }
  );
  return () => {
    stopPerf();
    unsub();
  };
}

export async function loadDashboardInventorySummaryOnce(
  forceRefresh: boolean = false
): Promise<DashboardInventorySummaryDoc | null> {
  if (
    !forceRefresh &&
    cachedInventorySummary &&
    Date.now() - cachedInventorySummary.ts < DASHBOARD_SUMMARY_CACHE_TTL_MS
  ) {
    return cachedInventorySummary.data;
  }
  if (!activeAdapter.getCurrentUid()) {
    return cachedInventorySummary?.data || null;
  }
  if (inventoryInFlight && !forceRefresh) {
    return inventoryInFlight;
  }
  const run = (async () => {
    try {
      const snap = await activeAdapter.getDoc(getDashboardInventoryDocRef());
      if (!snap || !snap.exists()) {
        return null;
      }
      const normalized = normalizeDashboardInventoryDoc(snap.data());
      setCachedInventorySummary(normalized, Date.now());
      if (!snap?.metadata?.fromCache) {
        perfTrackRead('dashboard_summary/inventory', 1);
      }
      return normalized;
    } catch (err) {
      if (isBreakerOrQuotaStopError(err)) throw err;
      return cachedInventorySummary?.data || null;
    }
  })().finally(() => {
    if (inventoryInFlight === run) {
      inventoryInFlight = null;
    }
  });
  inventoryInFlight = run;
  return run;
}

/**
 * Loads the last 7 Asia/Dhaka daily sales summary docs via ONE batched getDocs query
 * (where documentId() in [...7 ids], limit(7)) with session caching and in-flight dedup.
 * Avoids firing 7 separate getDoc calls from the same callsite (which trips the 4-call circuit breaker).
 */
export async function loadDashboardSalesLast7Days(options?: {
  forceRefresh?: boolean;
  nowMs?: number;
}): Promise<DashboardSalesDailyDoc[]> {
  const nowMs = options?.nowMs ?? Date.now();
  const forceRefresh = Boolean(options?.forceRefresh);
  const dateIsos = getLast7DhakaDateIsos(nowMs);

  if (!activeAdapter.getCurrentUid()) {
    return dateIsos.map((iso) => cachedSalesDaily.get(iso)?.data || createEmptySalesDailyDoc(iso, 0));
  }

  const missingIsos = forceRefresh
    ? dateIsos
    : dateIsos.filter((iso) => {
        const hit = cachedSalesDaily.get(iso);
        return !hit || nowMs - hit.ts >= DASHBOARD_SUMMARY_CACHE_TTL_MS;
      });

  if (missingIsos.length === 0) {
    return dateIsos.map((iso) => cachedSalesDaily.get(iso)?.data || createEmptySalesDailyDoc(iso, 0));
  }

  const flightKey = `${forceRefresh ? 'force' : 'cache'}:${missingIsos.join(',')}`;
  const existingFlight = salesDailyInFlight.get(flightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const run = (async () => {
    const docIds = missingIsos.map((iso) => getDashboardSalesDailyDocId(iso));
    try {
      const q = activeAdapter.query(
        activeAdapter.collection(activeAdapter.getDb(), DASHBOARD_SUMMARY_COLLECTION),
        activeAdapter.where(activeAdapter.documentId(), 'in', docIds),
        activeAdapter.limit(docIds.length)
      );
      const snap = await activeAdapter.getDocs(q);

      const foundByIso = new Map<string, any>();
      let docCount = 0;
      const collect = (d: any) => {
        docCount += 1;
        const data = typeof d.data === 'function' ? d.data() : d.data || {};
        const docId = String(d.id || '');
        const iso =
          typeof data?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.date)
            ? data.date
            : docId.startsWith(DASHBOARD_SALES_DAILY_PREFIX)
            ? docId.slice(DASHBOARD_SALES_DAILY_PREFIX.length)
            : '';
        if (iso) {
          foundByIso.set(iso, data);
        }
      };

      if (snap?.docs && Array.isArray(snap.docs)) {
        for (const d of snap.docs) collect(d);
      } else if (typeof snap?.forEach === 'function') {
        snap.forEach(collect);
      }

      if (!snap?.metadata?.fromCache) {
        perfTrackRead('dashboard_summary/sales_daily', Math.max(1, docCount));
      }

      for (const iso of missingIsos) {
        const raw = foundByIso.get(iso);
        const normalized = raw
          ? normalizeDashboardSalesDailyDoc(raw, iso, nowMs)
          : createEmptySalesDailyDoc(iso, 0);
        cachedSalesDaily.set(iso, { data: normalized, exists: Boolean(raw), ts: nowMs });
      }
    } catch (err) {
      if (isBreakerOrQuotaStopError(err)) throw err;
      console.warn('Could not load dashboard_summary daily sales batch:', err);
      // Fallback to cached entries or zeros without firing repeated per-day getDoc loops
      return dateIsos.map((iso) => cachedSalesDaily.get(iso)?.data || createEmptySalesDailyDoc(iso, 0));
    }

    return dateIsos.map((iso) => cachedSalesDaily.get(iso)?.data || createEmptySalesDailyDoc(iso, 0));
  })().finally(() => {
    salesDailyInFlight.delete(flightKey);
  });

  salesDailyInFlight.set(flightKey, run);
  return run;
}

export interface DashboardOverviewSalesSnapshot {
  todayIso: string;
  yesterdayIso: string;
  monthPrefix: string;
  todayDoc: DashboardSalesDailyDoc | null;
  yesterdayDoc: DashboardSalesDailyDoc | null;
  monthDoc: DashboardSalesMonthlyDoc | null;
  fromCache: boolean;
}

/**
 * Budgeted Overview loader: fetches ONLY today's daily doc, yesterday's daily doc, and the
 * current month's summary doc (`sales_monthly_{YYYY-MM}`) in ONE batched getDocs call (max 3 reads),
 * with a strict 3-minute session cache (0 reads on reopen within 3 min) and in-flight dedup.
 * Returns `null` for any missing summary doc so UI renders "—" honestly without guessing.
 */
export async function loadDashboardOverviewSales(options?: {
  forceRefresh?: boolean;
  nowMs?: number;
}): Promise<DashboardOverviewSalesSnapshot> {
  const nowMs = options?.nowMs ?? Date.now();
  const forceRefresh = Boolean(options?.forceRefresh);
  const todayIso = getDhakaIsoDate(nowMs);
  const yesterdayIso = getDhakaDateNDaysAgoIso(1, nowMs);
  const monthPrefix = getDhakaMonthPrefix(nowMs);

  const todayHit = cachedSalesDaily.get(todayIso);
  const yestHit = cachedSalesDaily.get(yesterdayIso);
  const monthHit = cachedSalesMonthly.get(monthPrefix);

  const buildFromCache = (fromCache: boolean): DashboardOverviewSalesSnapshot => ({
    todayIso,
    yesterdayIso,
    monthPrefix,
    todayDoc: todayHit?.exists ? todayHit.data : null,
    yesterdayDoc: yestHit?.exists ? yestHit.data : null,
    monthDoc: monthHit?.exists ? monthHit.data : null,
    fromCache,
  });

  if (!activeAdapter.getCurrentUid()) {
    return buildFromCache(true);
  }

  const allFresh =
    !forceRefresh &&
    todayHit &&
    yestHit &&
    monthHit &&
    nowMs - todayHit.ts < DASHBOARD_SUMMARY_CACHE_TTL_MS &&
    nowMs - yestHit.ts < DASHBOARD_SUMMARY_CACHE_TTL_MS &&
    nowMs - monthHit.ts < DASHBOARD_SUMMARY_CACHE_TTL_MS;

  if (allFresh) {
    return buildFromCache(true);
  }

  const flightKey = `${forceRefresh ? 'force' : 'cache'}:${todayIso}:${yesterdayIso}:${monthPrefix}`;
  const existingFlight = salesOverviewInFlight.get(flightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const docIds = [
    getDashboardSalesDailyDocId(todayIso),
    getDashboardSalesDailyDocId(yesterdayIso),
    getDashboardSalesMonthlyDocId(monthPrefix),
  ];

  const run = (async (): Promise<DashboardOverviewSalesSnapshot> => {
    try {
      const q = activeAdapter.query(
        activeAdapter.collection(activeAdapter.getDb(), DASHBOARD_SUMMARY_COLLECTION),
        activeAdapter.where(activeAdapter.documentId(), 'in', docIds),
        activeAdapter.limit(docIds.length)
      );
      const snap = await activeAdapter.getDocs(q);
      const foundById = new Map<string, any>();
      let docCount = 0;
      const collect = (d: any) => {
        docCount += 1;
        const data = typeof d.data === 'function' ? d.data() : d.data || {};
        const docId = String(d.id || '');
        if (docId) foundById.set(docId, data);
      };
      if (snap?.docs && Array.isArray(snap.docs)) {
        for (const d of snap.docs) collect(d);
      } else if (typeof snap?.forEach === 'function') {
        snap.forEach(collect);
      }

      if (!snap?.metadata?.fromCache) {
        perfTrackRead('dashboard_summary/overview_batch', Math.max(1, docCount));
      }

      const rawToday = foundById.get(docIds[0]);
      const rawYesterday = foundById.get(docIds[1]);
      const rawMonth = foundById.get(docIds[2]);

      const todayDoc = rawToday ? normalizeDashboardSalesDailyDoc(rawToday, todayIso, nowMs) : null;
      const yesterdayDoc = rawYesterday
        ? normalizeDashboardSalesDailyDoc(rawYesterday, yesterdayIso, nowMs)
        : null;
      const monthDoc = rawMonth ? normalizeDashboardSalesMonthlyDoc(rawMonth, monthPrefix, nowMs) : null;

      cachedSalesDaily.set(todayIso, {
        data: todayDoc || createEmptySalesDailyDoc(todayIso, 0),
        exists: Boolean(rawToday),
        ts: nowMs,
      });
      cachedSalesDaily.set(yesterdayIso, {
        data: yesterdayDoc || createEmptySalesDailyDoc(yesterdayIso, 0),
        exists: Boolean(rawYesterday),
        ts: nowMs,
      });
      cachedSalesMonthly.set(monthPrefix, {
        data: monthDoc || createEmptySalesMonthlyDoc(monthPrefix, 0),
        exists: Boolean(rawMonth),
        ts: nowMs,
      });

      return {
        todayIso,
        yesterdayIso,
        monthPrefix,
        todayDoc,
        yesterdayDoc,
        monthDoc,
        fromCache: Boolean(snap?.metadata?.fromCache),
      };
    } catch (err) {
      if (isBreakerOrQuotaStopError(err)) throw err;
      console.warn('Could not load dashboard overview summary docs:', err);
      return buildFromCache(true);
    }
  })().finally(() => {
    salesOverviewInFlight.delete(flightKey);
  });

  salesOverviewInFlight.set(flightKey, run);
  return run;
}

// ==========================================
// SUPER ADMIN MANUAL REBUILD SUMMARY (BOUNDED, NEVER AUTOMATIC)
// ==========================================
export interface RebuildSummaryEstimate {
  estimatedProducts: number;
  estimatedOrders: number;
  estimatedTotalReads: number;
  productsLimit: number;
  ordersLimit: number;
  dateIsos: string[];
  monthPrefix: string;
}

export async function estimateRebuildSummaryReads(
  nowMs: number = Date.now()
): Promise<RebuildSummaryEstimate> {
  const dateIsos = getLast7DhakaDateIsos(nowMs);
  const monthPrefix = getDhakaMonthPrefix(nowMs);
  const monthStartIso = `${monthPrefix}-01`;
  const earliestIso = monthStartIso < dateIsos[0] ? monthStartIso : dateIsos[0];
  const rangeStartMs = getDhakaDayStartMs(earliestIso);
  let estimatedProducts = DASHBOARD_REBUILD_PRODUCTS_LIMIT;
  let estimatedOrders = DASHBOARD_REBUILD_ORDERS_LIMIT;

  try {
    const prodQ = activeAdapter.query(
      activeAdapter.collection(activeAdapter.getDb(), 'products'),
      activeAdapter.where('archived', '==', false)
    );
    const ordQ = activeAdapter.query(
      activeAdapter.collection(activeAdapter.getDb(), 'orders'),
      activeAdapter.where('createdAt', '>=', rangeStartMs)
    );
    const [prodCnt, ordCnt] = await Promise.all([
      activeAdapter.getCountFromServer(prodQ),
      activeAdapter.getCountFromServer(ordQ),
    ]);
    estimatedProducts = Math.min(
      DASHBOARD_REBUILD_PRODUCTS_LIMIT,
      Math.max(0, Number(prodCnt?.data?.()?.count) || 0)
    );
    estimatedOrders = Math.min(
      DASHBOARD_REBUILD_ORDERS_LIMIT,
      Math.max(0, Number(ordCnt?.data?.()?.count) || 0)
    );
  } catch {
    // Fallback to upper-bound limit labels if count query fails
  }

  return {
    estimatedProducts,
    estimatedOrders,
    estimatedTotalReads: estimatedProducts + estimatedOrders,
    productsLimit: DASHBOARD_REBUILD_PRODUCTS_LIMIT,
    ordersLimit: DASHBOARD_REBUILD_ORDERS_LIMIT,
    dateIsos,
    monthPrefix,
  };
}

export interface RebuildSummaryResult {
  inventory: DashboardInventorySummaryDoc;
  salesDailyDocs: DashboardSalesDailyDoc[];
  salesMonthlyDoc: DashboardSalesMonthlyDoc;
  productsRead: number;
  ordersRead: number;
}

export async function rebuildDashboardSummariesManual(
  actorUid: string,
  options?: { nowMs?: number }
): Promise<RebuildSummaryResult> {
  const nowMs = options?.nowMs ?? Date.now();
  const dateIsos = getLast7DhakaDateIsos(nowMs);
  const monthPrefix = getDhakaMonthPrefix(nowMs);
  const monthStartIso = `${monthPrefix}-01`;
  const earliestIso = monthStartIso < dateIsos[0] ? monthStartIso : dateIsos[0];
  const rangeStartMs = getDhakaDayStartMs(earliestIso);
  const firestore = activeAdapter.getDb();

  const prodQ = activeAdapter.query(
    activeAdapter.collection(firestore, 'products'),
    activeAdapter.where('archived', '==', false),
    activeAdapter.limit(DASHBOARD_REBUILD_PRODUCTS_LIMIT)
  );
  const ordQ = activeAdapter.query(
    activeAdapter.collection(firestore, 'orders'),
    activeAdapter.where('createdAt', '>=', rangeStartMs),
    activeAdapter.orderBy('createdAt', 'desc'),
    activeAdapter.limit(DASHBOARD_REBUILD_ORDERS_LIMIT)
  );
  const pendingUsersQ = activeAdapter.query(
    activeAdapter.collection(firestore, 'users'),
    activeAdapter.where('status', '==', 'pending_approval')
  );

  const [prodSnap, ordSnap, pendingUsersCnt] = await Promise.all([
    activeAdapter.getDocs(prodQ),
    activeAdapter.getDocs(ordQ),
    activeAdapter.getCountFromServer(pendingUsersQ).catch(() => null),
  ]);

  const products: Array<Product & { id: string }> = [];
  if (prodSnap?.docs) {
    for (const d of prodSnap.docs) {
      const data = typeof d.data === 'function' ? d.data() : d.data || {};
      products.push({ id: d.id, ...data } as Product & { id: string });
    }
  } else if (typeof prodSnap?.forEach === 'function') {
    prodSnap.forEach((d: any) => {
      const data = typeof d.data === 'function' ? d.data() : d.data || {};
      products.push({ id: d.id, ...data } as Product & { id: string });
    });
  }

  const orders: Order[] = [];
  if (ordSnap?.docs) {
    for (const d of ordSnap.docs) {
      const data = typeof d.data === 'function' ? d.data() : d.data || {};
      orders.push({ id: d.id, ...data } as Order);
    }
  } else if (typeof ordSnap?.forEach === 'function') {
    ordSnap.forEach((d: any) => {
      const data = typeof d.data === 'function' ? d.data() : d.data || {};
      orders.push({ id: d.id, ...data } as Order);
    });
  }

  const pendingSignupsCount =
    pendingUsersCnt?.data && typeof pendingUsersCnt.data()?.count === 'number'
      ? Math.max(0, Math.round(pendingUsersCnt.data().count))
      : undefined;

  perfTrackRead('dashboard_summary/rebuild_products', products.length || 1);
  perfTrackRead('dashboard_summary/rebuild_orders', orders.length || 1);

  const inventory = computeDashboardInventorySummaryFromProducts(
    products,
    actorUid,
    nowMs,
    pendingSignupsCount !== undefined ? { pendingSignupsCount } : undefined
  );
  const salesDailyDocs = computeDashboardSalesDailyDocsFromOrders(orders, dateIsos, nowMs);
  const salesMonthlyDoc = computeDashboardSalesMonthlyDocFromOrders(orders, monthPrefix, nowMs);

  const batch = activeAdapter.writeBatch(firestore);
  batch.set(getDashboardInventoryDocRef(), serializeDashboardInventoryDoc(inventory));
  for (const daily of salesDailyDocs) {
    batch.set(getDashboardSalesDailyDocRef(daily.date), daily);
  }
  batch.set(getDashboardSalesMonthlyDocRef(monthPrefix), salesMonthlyDoc);
  await batch.commit();
  perfTrackWrite('dashboard_summary/rebuild', 2 + salesDailyDocs.length);

  setCachedInventorySummary(inventory, nowMs);
  for (const daily of salesDailyDocs) {
    cachedSalesDaily.set(daily.date, { data: daily, exists: true, ts: nowMs });
  }
  cachedSalesMonthly.set(monthPrefix, { data: salesMonthlyDoc, exists: true, ts: nowMs });

  return {
    inventory,
    salesDailyDocs,
    salesMonthlyDoc,
    productsRead: products.length,
    ordersRead: orders.length,
  };
}

// ==========================================
// BOUNDED BACKGROUND SELF-HEAL (ADMIN / SUPER ADMIN ONLY)
// ==========================================
const SELF_HEAL_SESSION_KEY = 'sat_dash_self_heal_attempted_v1';
const attemptedSelfHealPeriodsMem = new Set<string>();
let selfHealInFlight: Promise<SelfHealResult> | null = null;

function readAttemptedSelfHealPeriods(): Set<string> {
  const out = new Set<string>(attemptedSelfHealPeriodsMem);
  try {
    if (typeof sessionStorage !== 'undefined') {
      const raw = sessionStorage.getItem(SELF_HEAL_SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const k of parsed) {
            if (typeof k === 'string') out.add(k);
          }
        }
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return out;
}

function markSelfHealPeriodsAttempted(keys: string[]): void {
  if (!keys.length) return;
  for (const k of keys) attemptedSelfHealPeriodsMem.add(k);
  try {
    if (typeof sessionStorage !== 'undefined') {
      const merged = readAttemptedSelfHealPeriods();
      sessionStorage.setItem(SELF_HEAL_SESSION_KEY, JSON.stringify(Array.from(merged)));
    }
  } catch {
    // Ignore storage write errors
  }
}

export function resetSelfHealSessionCache(): void {
  attemptedSelfHealPeriodsMem.clear();
  selfHealInFlight = null;
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(SELF_HEAL_SESSION_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export interface SelfHealResult {
  skipped: boolean;
  reason?:
    | 'not_admin'
    | 'not_signed_in'
    | 'in_flight'
    | 'nothing_missing'
    | 'read_cap_exceeded'
    | 'no_activity'
    | 'breaker_open'
    | 'error';
  readsUsed: number;
  healedDaily: string[];
  healedMonthly: string[];
}

function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Silent, bounded background self-heal for missing sales_daily / sales_monthly docs.
 * - Strictly Admin / Super Admin only (0 reads for all other roles).
 * - Checks last 7 past Dhaka days (< today) + current & previous month (max 9 IDs total).
 * - Queries dashboard_summary in chunks of <= 7 (max 2 getDocs calls) with >= 1.5s gap.
 * - Marks candidate periods as attempted up front so errors/breaker stops never loop.
 * - Skips silently whenever the circuit breaker is open or any error occurs (console.debug only).
 * - Hard total read cap (default 300 docs): aborts safely if exceeded.
 * - Writes ONLY missing periods that actually have order activity.
 */
export async function autoHealMissingPastSalesSummaries(params: {
  isAdminOrSuperAdmin: boolean;
  nowMs?: number;
  readCap?: number;
  lookbackDays?: number;
  lookbackMonths?: number;
  callGapMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<SelfHealResult> {
  if (!params.isAdminOrSuperAdmin) {
    return { skipped: true, reason: 'not_admin', readsUsed: 0, healedDaily: [], healedMonthly: [] };
  }
  if (!activeAdapter.getCurrentUid()) {
    return { skipped: true, reason: 'not_signed_in', readsUsed: 0, healedDaily: [], healedMonthly: [] };
  }
  if (selfHealInFlight) {
    return { skipped: true, reason: 'in_flight', readsUsed: 0, healedDaily: [], healedMonthly: [] };
  }

  const nowMs = params.nowMs ?? Date.now();
  const readCap = Math.max(10, Math.min(DASHBOARD_SELF_HEAL_READ_CAP, params.readCap ?? DASHBOARD_SELF_HEAL_READ_CAP));
  const lookbackDays = Math.max(
    1,
    Math.min(DASHBOARD_SELF_HEAL_LOOKBACK_DAYS, params.lookbackDays ?? DASHBOARD_SELF_HEAL_LOOKBACK_DAYS)
  );
  const lookbackMonths = Math.max(
    1,
    Math.min(DASHBOARD_SELF_HEAL_LOOKBACK_MONTHS, params.lookbackMonths ?? DASHBOARD_SELF_HEAL_LOOKBACK_MONTHS)
  );
  const callGapMs = Math.max(0, params.callGapMs ?? DASHBOARD_SELF_HEAL_CALL_GAP_MS);
  const sleep = params.sleep ?? defaultSleep;
  const isBreakerOpen = () => Boolean(activeAdapter.isCircuitBreakerOpen?.());

  const run = (async (): Promise<SelfHealResult> => {
    let readsUsed = 0;
    let candidateAttemptKeys: string[] = [];
    try {
      const firestore = activeAdapter.getDb();
      const attempted = readAttemptedSelfHealPeriods();
      const currentMonthPrefix = getDhakaMonthPrefix(nowMs);

      const pastDayIsos: string[] = [];
      for (let i = lookbackDays; i >= 1; i -= 1) {
        const iso = getDhakaDateNDaysAgoIso(i, nowMs);
        if (!attempted.has(`daily:${iso}`)) {
          pastDayIsos.push(iso);
        }
      }

      const targetMonths: string[] = [];
      for (let i = lookbackMonths - 1; i >= 0; i -= 1) {
        const ym = shiftDhakaYearMonth(currentMonthPrefix, -i);
        if (!attempted.has(`monthly:${ym}`)) {
          targetMonths.push(ym);
        }
      }

      if (pastDayIsos.length === 0 && targetMonths.length === 0) {
        return { skipped: true, reason: 'nothing_missing', readsUsed: 0, healedDaily: [], healedMonthly: [] };
      }

      // Mark all candidate periods up front so any error/breaker trip never repeats in the same session.
      candidateAttemptKeys = [
        ...pastDayIsos.map((iso) => `daily:${iso}`),
        ...targetMonths.map((ym) => `monthly:${ym}`),
      ];
      markSelfHealPeriodsAttempted(candidateAttemptKeys);

      if (isBreakerOpen()) {
        console.debug('[DashboardSelfHeal] Skipped: circuit breaker is open.');
        return { skipped: true, reason: 'breaker_open', readsUsed: 0, healedDaily: [], healedMonthly: [] };
      }

      const existingDocIds = new Set<string>();
      const candidateIds = [
        ...pastDayIsos.map((iso) => getDashboardSalesDailyDocId(iso)),
        ...targetMonths.map((ym) => getDashboardSalesMonthlyDocId(ym)),
      ];
      let getDocsIssued = 0;

      for (let i = 0; i < candidateIds.length; i += DASHBOARD_SELF_HEAL_QUERY_CHUNK) {
        if (isBreakerOpen()) {
          console.debug('[DashboardSelfHeal] Stopped: circuit breaker opened during check.');
          return { skipped: true, reason: 'breaker_open', readsUsed, healedDaily: [], healedMonthly: [] };
        }
        if (readsUsed >= readCap) {
          console.debug('[DashboardSelfHeal] Skipped: read cap reached while checking existing summary docs.', {
            readsUsed,
            readCap,
          });
          return { skipped: true, reason: 'read_cap_exceeded', readsUsed, healedDaily: [], healedMonthly: [] };
        }
        if (getDocsIssued > 0 && callGapMs > 0) {
          await sleep(callGapMs);
          if (isBreakerOpen()) {
            console.debug('[DashboardSelfHeal] Stopped: circuit breaker opened while waiting between chunks.');
            return { skipped: true, reason: 'breaker_open', readsUsed, healedDaily: [], healedMonthly: [] };
          }
        }
        const chunk = candidateIds.slice(i, i + DASHBOARD_SELF_HEAL_QUERY_CHUNK);
        const q = activeAdapter.query(
          activeAdapter.collection(firestore, DASHBOARD_SUMMARY_COLLECTION),
          activeAdapter.where(activeAdapter.documentId(), 'in', chunk),
          activeAdapter.limit(chunk.length)
        );
        getDocsIssued += 1;
        const snap = await activeAdapter.getDocs(q);
        let chunkCount = 0;
        const collect = (d: any) => {
          chunkCount += 1;
          const id = String(d?.id || '');
          if (id) existingDocIds.add(id);
        };
        if (snap?.docs && Array.isArray(snap.docs)) {
          for (const d of snap.docs) collect(d);
        } else if (typeof snap?.forEach === 'function') {
          snap.forEach(collect);
        }
        readsUsed += Math.max(1, chunkCount);
        perfTrackRead('dashboard_summary/self_heal_check', Math.max(1, chunkCount));
      }

      const missingDays = pastDayIsos.filter((iso) => !existingDocIds.has(getDashboardSalesDailyDocId(iso)));
      const missingMonths = targetMonths.filter((ym) => !existingDocIds.has(getDashboardSalesMonthlyDocId(ym)));

      if (missingDays.length === 0 && missingMonths.length === 0) {
        return { skipped: true, reason: 'nothing_missing', readsUsed, healedDaily: [], healedMonthly: [] };
      }

      // Compute exact time window covering only missing periods (clip current month to nowMs)
      let earliestStartMs = Infinity;
      let latestEndMs = -Infinity;
      for (const iso of missingDays) {
        const s = getDhakaDayStartMs(iso);
        const e = getDhakaDayEndMs(iso);
        if (s < earliestStartMs) earliestStartMs = s;
        if (e > latestEndMs) latestEndMs = e;
      }
      for (const ym of missingMonths) {
        const cal = getDhakaMonthCalendarRange(ym);
        const clippedEnd = ym === currentMonthPrefix ? Math.min(cal.endMs, nowMs) : cal.endMs;
        if (cal.startMs < earliestStartMs) earliestStartMs = cal.startMs;
        if (clippedEnd > latestEndMs) latestEndMs = clippedEnd;
      }

      const remainingBudget = readCap - readsUsed;
      if (remainingBudget <= 0) {
        console.debug('[DashboardSelfHeal] Skipped: read cap reached before querying orders.', {
          readsUsed,
          readCap,
        });
        return { skipped: true, reason: 'read_cap_exceeded', readsUsed, healedDaily: [], healedMonthly: [] };
      }

      if (getDocsIssued > 0 && callGapMs > 0) {
        await sleep(callGapMs);
      }
      if (isBreakerOpen()) {
        console.debug('[DashboardSelfHeal] Stopped: circuit breaker opened before orders query.');
        return { skipped: true, reason: 'breaker_open', readsUsed, healedDaily: [], healedMonthly: [] };
      }

      // Fetch at most remainingBudget orders so total reads strictly never exceed readCap.
      const ordQ = activeAdapter.query(
        activeAdapter.collection(firestore, 'orders'),
        activeAdapter.where('createdAt', '>=', earliestStartMs),
        activeAdapter.where('createdAt', '<=', latestEndMs),
        activeAdapter.orderBy('createdAt', 'desc'),
        activeAdapter.limit(remainingBudget)
      );
      const ordSnap = await activeAdapter.getDocs(ordQ);
      const orders: Order[] = [];
      const collectOrder = (d: any) => {
        const data = typeof d?.data === 'function' ? d.data() : d?.data || {};
        orders.push({ id: String(d?.id || ''), ...data } as Order);
      };
      if (ordSnap?.docs && Array.isArray(ordSnap.docs)) {
        for (const d of ordSnap.docs) collectOrder(d);
      } else if (typeof ordSnap?.forEach === 'function') {
        ordSnap.forEach(collectOrder);
      }
      readsUsed += Math.max(1, orders.length);
      perfTrackRead('dashboard_summary/self_heal_orders', Math.max(1, orders.length));

      if (orders.length >= remainingBudget) {
        console.debug('[DashboardSelfHeal] Aborted: order count reached read cap; no partial summaries written.', {
          readsUsed,
          readCap,
        });
        return { skipped: true, reason: 'read_cap_exceeded', readsUsed, healedDaily: [], healedMonthly: [] };
      }

      // Filter strictly to missing days/months that actually have order activity
      const activeDaySet = new Set<string>();
      const activeMonthSet = new Set<string>();
      for (const ord of orders) {
        if (!ord?.createdAt) continue;
        const iso = getDhakaIsoDate(ord.createdAt);
        const ym = getDhakaMonthPrefix(ord.createdAt);
        if (missingDays.includes(iso)) activeDaySet.add(iso);
        if (missingMonths.includes(ym)) activeMonthSet.add(ym);
      }

      const daysToHeal = missingDays.filter((iso) => activeDaySet.has(iso));
      const monthsToHeal = missingMonths.filter((ym) => activeMonthSet.has(ym));

      if (daysToHeal.length === 0 && monthsToHeal.length === 0) {
        return { skipped: true, reason: 'no_activity', readsUsed, healedDaily: [], healedMonthly: [] };
      }

      const dailyDocsToWrite =
        daysToHeal.length > 0 ? computeDashboardSalesDailyDocsFromOrders(orders, daysToHeal, nowMs) : [];
      const monthlyDocsToWrite = monthsToHeal.map((ym) =>
        computeDashboardSalesMonthlyDocFromOrders(orders, ym, nowMs)
      );

      const batch = activeAdapter.writeBatch(firestore);
      for (const dailyDoc of dailyDocsToWrite) {
        batch.set(getDashboardSalesDailyDocRef(dailyDoc.date), dailyDoc);
      }
      for (const monthlyDoc of monthlyDocsToWrite) {
        batch.set(getDashboardSalesMonthlyDocRef(monthlyDoc.month), monthlyDoc);
      }
      await batch.commit();
      perfTrackWrite('dashboard_summary/self_heal', dailyDocsToWrite.length + monthlyDocsToWrite.length);

      for (const dailyDoc of dailyDocsToWrite) {
        cachedSalesDaily.set(dailyDoc.date, { data: dailyDoc, exists: true, ts: nowMs });
      }
      for (const monthlyDoc of monthlyDocsToWrite) {
        cachedSalesMonthly.set(monthlyDoc.month, { data: monthlyDoc, exists: true, ts: nowMs });
      }

      return {
        skipped: false,
        readsUsed,
        healedDaily: daysToHeal,
        healedMonthly: monthsToHeal,
      };
    } catch (err) {
      console.debug('[DashboardSelfHeal] Silent stop during background self-heal:', err);
      return {
        skipped: true,
        reason: isBreakerOrQuotaStopError(err) ? 'breaker_open' : 'error',
        readsUsed,
        healedDaily: [],
        healedMonthly: [],
      };
    } finally {
      if (candidateAttemptKeys.length > 0) {
        markSelfHealPeriodsAttempted(candidateAttemptKeys);
      }
    }
  })().finally(() => {
    selfHealInFlight = null;
  });

  selfHealInFlight = run;
  return run;
}
