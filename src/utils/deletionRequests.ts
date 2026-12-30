import type { Product } from '../types';

export const REFRESH_COOLDOWN_MS = 15_000;

export type DeletionRequestSort = 'newest' | 'oldest';

export interface DeletionRequestFilters {
  search: string;
  requester: string; // '' = all
  subBrand: string; // '' = all
  sort: DeletionRequestSort;
}

export const DEFAULT_DELETION_FILTERS: DeletionRequestFilters = {
  search: '',
  requester: '',
  subBrand: '',
  sort: 'newest',
};

/**
 * Currently ONLY Super Admin (`superadmin`) can view and review Deletion Requests.
 * Mirrors ProductManagement.tsx existing authorization rule identically.
 */
export function canReviewDeletionRequests(role?: string | null): boolean {
  return role === 'superadmin';
}

/**
 * Returns the exact Firestore update payload for rejecting a deletion request.
 * Intentionally writes ONLY `{ deletionStatus: null }` — matching existing code byte-for-byte.
 */
export function buildRejectDeletionPayload(): Pick<Product, 'deletionStatus'> {
  return { deletionStatus: null };
}

/**
 * Total stock across top-level `totalStock` or summed `variants`.
 */
export function getDeletionRequestTotalStock(product: Product): number {
  if (typeof product.totalStock === 'number' && Number.isFinite(product.totalStock)) {
    return Math.max(0, Math.round(product.totalStock));
  }
  if (Array.isArray(product.variants) && product.variants.length > 0) {
    return product.variants.reduce(
      (sum, v) => sum + Math.max(0, Math.round(Number(v?.stock) || 0)),
      0
    );
  }
  return 0;
}

export interface DeletionProductRiskSummary {
  totalStock: number;
  reservedQty: number;
  variantCount: number;
  referenceCount: number | null;
  hasStockWarning: boolean;
  hasReferenceWarning: boolean;
}

/**
 * Evaluates in-memory risk signals WITHOUT triggering any Firestore read.
 */
export function getDeletionProductRiskSummary(
  product: Product & { referenceCount?: number }
): DeletionProductRiskSummary {
  const totalStock = getDeletionRequestTotalStock(product);
  const reservedQty = Math.max(0, Math.round(Number(product.reservedQty) || 0));
  const variantCount = Array.isArray(product.variants) ? product.variants.length : 0;
  const referenceCount =
    typeof product.referenceCount === 'number' && Number.isFinite(product.referenceCount)
      ? Math.max(0, Math.round(product.referenceCount))
      : null;

  return {
    totalStock,
    reservedQty,
    variantCount,
    referenceCount,
    hasStockWarning: totalStock > 0 || reservedQty > 0,
    hasReferenceWarning: referenceCount !== null && referenceCount > 0,
  };
}

/**
 * Verifies user-typed confirmation text matches the product SKU (trimmed, case-insensitive).
 * If a legacy product has an empty SKU, requires matching the exact product name instead.
 */
export function getDeleteConfirmExpectedValue(product: Pick<Product, 'sku' | 'name'>): {
  mode: 'sku' | 'name';
  expected: string;
} {
  const sku = String(product.sku || '').trim();
  if (sku) return { mode: 'sku', expected: sku };
  return { mode: 'name', expected: String(product.name || '').trim() };
}

export function isDeleteConfirmSkuMatch(
  product: Pick<Product, 'sku' | 'name'>,
  typedInput: string
): boolean {
  const { expected } = getDeleteConfirmExpectedValue(product);
  const cleanTyped = String(typedInput || '').trim();
  if (!expected || !cleanTyped) return false;
  return cleanTyped.toUpperCase() === expected.toUpperCase();
}

/**
 * Extracts filter dropdown options strictly from the currently loaded pending requests.
 */
export function extractDeletionFilterOptions(products: ReadonlyArray<Product>): {
  requesters: string[];
  subBrands: string[];
} {
  const requesterSet = new Set<string>();
  const subBrandSet = new Set<string>();

  for (const p of products) {
    if (p.deletionStatus !== 'pending_approval') continue;
    const req = String(p.deletionRequestedBy || '').trim();
    if (req) requesterSet.add(req);
    const sb = String(p.subBrand || p.subBrandId || '').trim().toUpperCase();
    if (sb) subBrandSet.add(sb);
  }

  return {
    requesters: Array.from(requesterSet).sort((a, b) => a.localeCompare(b)),
    subBrands: Array.from(subBrandSet).sort((a, b) => a.localeCompare(b)),
  };
}

/**
 * Client-side filter & sort strictly over already-loaded pending deletion requests.
 * Zero extra Firestore reads or listeners.
 */
export function filterAndSortDeletionRequests(
  products: ReadonlyArray<Product>,
  filters: DeletionRequestFilters
): Product[] {
  const q = filters.search.trim().toLowerCase();
  const reqFilter = filters.requester.trim().toLowerCase();
  const brandFilter = filters.subBrand.trim().toUpperCase();

  const filtered = products.filter((p) => {
    if (p.deletionStatus !== 'pending_approval') return false;

    if (reqFilter) {
      const pReq = String(p.deletionRequestedBy || '').trim().toLowerCase();
      if (pReq !== reqFilter) return false;
    }

    if (brandFilter) {
      const pBrand = String(p.subBrand || p.subBrandId || '').trim().toUpperCase();
      if (pBrand !== brandFilter) return false;
    }

    if (q) {
      const haystack = [
        p.name,
        p.sku,
        p.deletionRequestedBy,
        p.category,
        p.brand,
        p.subBrand,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });

  return filtered.sort((a, b) => {
    const aTs = Number(a.deletionRequestedAt || a.createdAt || 0);
    const bTs = Number(b.deletionRequestedAt || b.createdAt || 0);
    if (filters.sort === 'oldest') {
      return aTs - bTs;
    }
    return bTs - aTs;
  });
}

export function hasActiveDeletionFilters(filters: DeletionRequestFilters): boolean {
  return Boolean(
    filters.search.trim() ||
      filters.requester.trim() ||
      filters.subBrand.trim() ||
      filters.sort !== 'newest'
  );
}

/**
 * Readable date/time formatter (Asia/Dhaka timezone).
 */
export function formatDeletionTimestamp(ts?: number): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return 'সময় উল্লেখ নেই';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleString();
  }
}

/**
 * Checks if a refresh request is allowed under the 15-second cooldown guard.
 */
export function getRefreshCooldownRemainingSec(
  lastRefreshAtMs: number,
  nowMs: number = Date.now(),
  cooldownMs: number = REFRESH_COOLDOWN_MS
): number {
  if (!lastRefreshAtMs) return 0;
  const elapsed = nowMs - lastRefreshAtMs;
  if (elapsed >= cooldownMs) return 0;
  return Math.ceil((cooldownMs - elapsed) / 1000);
}
