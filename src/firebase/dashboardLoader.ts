import {
  collection as fbCollection,
  getDocs as fbGetDocs,
  isBreakerOrQuotaStopError,
  limit as fbLimit,
  orderBy as fbOrderBy,
  query as fbQuery,
  where as fbWhere,
} from './meteredFirestore';
import { auth, db } from './config';
import type { Order } from '../types';
import {
  getDhakaDateNDaysAgoIso,
  getDhakaDayStartMs,
  getDhakaMonthPrefix,
} from '../utils/dhakaDate';
import { perfTrackRead } from '../utils/perfLogger';
import { isLegacySatCode, matchesGlobalBrandFilter, normalizeSubBrandCode } from '../utils/subBrands';

export const DASHBOARD_ORDERS_TTL_MS = 2 * 60 * 1000; // 2-minute in-memory TTL
export const DASHBOARD_ORDERS_LIMIT = 120;

export interface DashboardOrdersWindow {
  startIso: string;
  rangeStartMs: number;
  monthStartIso: string;
  monthStartMs: number;
}

export interface DashboardOrdersSnapshot {
  orders: Order[];
  fetchedAt: number;
  rangeStartMs: number;
  rangeStartIso: string;
  monthStartMs: number;
  fromCache: boolean;
}

export interface DashboardLoaderAdapter {
  getDb: () => any;
  getCurrentUid: () => string | null;
  collection: (firestore: any, path: string) => any;
  query: (target: any, ...constraints: any[]) => any;
  where: (field: string, op: string, value: any) => any;
  orderBy: (field: string, direction?: 'asc' | 'desc') => any;
  limit: (count: number) => any;
  getDocs: (q: any) => Promise<any>;
}

const defaultAdapter: DashboardLoaderAdapter = {
  getDb: () => db,
  getCurrentUid: () => auth?.currentUser?.uid || null,
  collection: (firestore, path) => fbCollection(firestore, path),
  query: (target, ...constraints) => fbQuery(target, ...constraints),
  where: (field, op, value) => fbWhere(field, op as any, value),
  orderBy: (field, direction) => fbOrderBy(field, direction),
  limit: (count) => fbLimit(count),
  getDocs: (q) => fbGetDocs(q),
};

let activeAdapter: DashboardLoaderAdapter = defaultAdapter;

interface CacheEntry {
  snapshot: DashboardOrdersSnapshot;
  storedAt: number;
}

const dashboardOrdersCache = new Map<string, CacheEntry>();
const dashboardOrdersInFlight = new Map<string, Promise<DashboardOrdersSnapshot>>();

export function setDashboardLoaderAdapter(adapter: Partial<DashboardLoaderAdapter> | null): void {
  activeAdapter = adapter ? { ...defaultAdapter, ...adapter } : defaultAdapter;
}

export function resetDashboardLoaderCache(): void {
  dashboardOrdersCache.clear();
  dashboardOrdersInFlight.clear();
}

export function getDashboardOrdersWindowStart(nowMs: number = Date.now()): DashboardOrdersWindow {
  const monthPrefix = getDhakaMonthPrefix(nowMs);
  const monthStartIso = `${monthPrefix}-01`;
  const sevenDaysAgoIso = getDhakaDateNDaysAgoIso(6, nowMs);
  // Cover full current Asia/Dhaka month plus trailing 7-day trend even on days 1-6 of a month
  const startIso = monthStartIso < sevenDaysAgoIso ? monthStartIso : sevenDaysAgoIso;
  return {
    startIso,
    rangeStartMs: getDhakaDayStartMs(startIso),
    monthStartIso,
    monthStartMs: getDhakaDayStartMs(monthStartIso),
  };
}

export function filterDashboardOrdersByScope(
  orders: Order[],
  options: {
    isAdminOrSuperAdmin: boolean;
    allowedBrandIds: string[];
    brandScope: string;
  }
): Order[] {
  return orders.filter((order) => {
    if (!order) return false;
    if (!options.isAdminOrSuperAdmin) {
      const code = normalizeSubBrandCode(order.subBrand);
      if (!code || isLegacySatCode(code) || !options.allowedBrandIds.includes(code)) {
        return false;
      }
    }
    return matchesGlobalBrandFilter(order.subBrand, options.brandScope);
  });
}

export async function loadDashboardOrdersSnapshot(options?: {
  userId?: string;
  brandScope?: string;
  forceRefresh?: boolean;
  nowMs?: number;
}): Promise<DashboardOrdersSnapshot> {
  const nowMs = options?.nowMs ?? Date.now();
  const uid = activeAdapter.getCurrentUid() || options?.userId || null;
  const windowInfo = getDashboardOrdersWindowStart(nowMs);

  if (!uid) {
    return {
      orders: [],
      fetchedAt: nowMs,
      rangeStartMs: windowInfo.rangeStartMs,
      rangeStartIso: windowInfo.startIso,
      monthStartMs: windowInfo.monthStartMs,
      fromCache: true,
    };
  }

  // Keyed by (uid, windowStart) so brandScope changes within 2m filter in-memory with 0 extra reads.
  const cacheKey = `${uid}::${windowInfo.startIso}`;
  const forceRefresh = Boolean(options?.forceRefresh);

  if (!forceRefresh) {
    const cached = dashboardOrdersCache.get(cacheKey);
    if (cached && nowMs - cached.storedAt < DASHBOARD_ORDERS_TTL_MS) {
      return {
        ...cached.snapshot,
        fromCache: true,
      };
    }
    const existingPromise = dashboardOrdersInFlight.get(cacheKey);
    if (existingPromise) {
      return existingPromise;
    }
  }

  const runPromise = (async (): Promise<DashboardOrdersSnapshot> => {
    const colRef = activeAdapter.collection(activeAdapter.getDb(), 'orders');
    const boundedQuery = activeAdapter.query(
      colRef,
      activeAdapter.where('createdAt', '>=', windowInfo.rangeStartMs),
      activeAdapter.orderBy('createdAt', 'desc'),
      activeAdapter.limit(DASHBOARD_ORDERS_LIMIT)
    );

    const snapshot = await activeAdapter.getDocs(boundedQuery);
    const fromCache = Boolean(snapshot?.metadata?.fromCache);
    if (!fromCache) {
      perfTrackRead('orders/dashboardBounded', Number(snapshot?.size || 0) || 1);
    }

    const orders: Order[] = [];
    if (snapshot && typeof snapshot.forEach === 'function') {
      snapshot.forEach((docSnap: any) => {
        const data = typeof docSnap.data === 'function' ? docSnap.data() : docSnap.data || {};
        orders.push({ id: docSnap.id, ...data } as Order);
      });
    } else if (Array.isArray(snapshot?.docs)) {
      for (const docSnap of snapshot.docs) {
        const data = typeof docSnap.data === 'function' ? docSnap.data() : docSnap.data || {};
        orders.push({ id: docSnap.id, ...data } as Order);
      }
    }

    orders.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    const fetchedAt = nowMs;
    const result: DashboardOrdersSnapshot = {
      orders,
      fetchedAt,
      rangeStartMs: windowInfo.rangeStartMs,
      rangeStartIso: windowInfo.startIso,
      monthStartMs: windowInfo.monthStartMs,
      fromCache,
    };
    dashboardOrdersCache.set(cacheKey, { snapshot: result, storedAt: fetchedAt });
    return result;
  })()
    .catch((err) => {
      if (isBreakerOrQuotaStopError(err)) {
        throw err;
      }
      throw err;
    })
    .finally(() => {
      if (dashboardOrdersInFlight.get(cacheKey) === runPromise) {
        dashboardOrdersInFlight.delete(cacheKey);
      }
    });

  dashboardOrdersInFlight.set(cacheKey, runPromise);
  return runPromise;
}
