import type { Product } from '../types';
import { buildCategoryPathLabel, normalizeProductImages } from './productImageUpload';
import {
  getActiveVariants,
  getProductCostPriceRange,
  getProductSellingPriceRange,
  resolveVariantCostPrice,
  resolveVariantSellingPrice,
} from './productVariants';
import { isDuplicateProductKeyError } from './pendingDuplicates';

export const ARCHIVE_REFRESH_COOLDOWN_MS = 15_000;

export type ArchiveSort = 'newest' | 'oldest' | 'name_asc';

export interface ArchiveFilters {
  search: string;
  subBrand: string;
  category: string;
  sort: ArchiveSort;
}

export const DEFAULT_ARCHIVE_FILTERS: ArchiveFilters = {
  search: '',
  subBrand: '',
  category: '',
  sort: 'newest',
};

export interface ArchiveCollisionReport {
  hasCollision: boolean;
  matchedSkus: string[];
  matchedBarcodes: string[];
  conflictingProducts: Array<{ id: string; name: string; sku: string }>;
}

export interface ArchiveMetadataInfo {
  archivedAt: number | null;
  archivedBy: string | null;
}

export interface ArchiveSummaryStats {
  totalArchived: number;
  totalUnits: number;
  totalCostValue: number;
  totalSellingValue: number;
  hasValuationData: boolean;
}

export interface BulkRestoreFailure {
  id: string;
  name: string;
  error: string;
}

export interface BulkRestoreResult {
  succeededIds: string[];
  failedItems: BulkRestoreFailure[];
}

/**
 * Mirrors existing ProductManagement.tsx permission rule:
 * ONLY `superadmin` can view Archive, restore archived items, or permanently delete products.
 */
export function canManageArchive(role?: string | null): boolean {
  return role === 'superadmin';
}

export function canPermanentlyDeleteArchivedProduct(role?: string | null): boolean {
  return role === 'superadmin';
}

/**
 * Exact Firestore update payload for restoring an archived product.
 * Matches existing `updateProduct(product.id, { archived: false })` byte-for-byte.
 */
export function buildRestoreProductPayload(): Pick<Product, 'archived'> {
  return { archived: false };
}

/**
 * Total stock across active variants (or fallback to product.totalStock).
 */
export function getArchivedTotalStock(product: Product): number {
  const activeVariants = getActiveVariants(product);
  if (activeVariants.length > 0) {
    return activeVariants.reduce((sum, v) => sum + Math.max(0, Math.round(Number(v.stock) || 0)), 0);
  }
  if (typeof product.totalStock === 'number' && Number.isFinite(product.totalStock)) {
    return Math.max(0, Math.round(product.totalStock));
  }
  return 0;
}

/**
 * Computes stock valuation (cost & selling value) strictly from in-memory fields.
 */
export function getArchivedProductValuation(product: Product): {
  totalUnits: number;
  costValue: number;
  sellingValue: number;
  hasPriceData: boolean;
} {
  const activeVariants = getActiveVariants(product);
  if (activeVariants.length > 0) {
    let units = 0;
    let costValue = 0;
    let sellingValue = 0;
    let hasPriceData = false;
    for (const v of activeVariants) {
      const qty = Math.max(0, Number(v.stock) || 0);
      const sell = Math.max(0, resolveVariantSellingPrice(product, v));
      const cost = Math.max(0, resolveVariantCostPrice(product, v));
      if (sell > 0 || cost > 0) hasPriceData = true;
      units += qty;
      costValue += qty * cost;
      sellingValue += qty * sell;
    }
    return {
      totalUnits: Math.round(units),
      costValue: Math.round(costValue * 100) / 100,
      sellingValue: Math.round(sellingValue * 100) / 100,
      hasPriceData,
    };
  }

  const units = getArchivedTotalStock(product);
  const sell = Math.max(0, Number(product.sellingPrice) || 0);
  const cost = Math.max(0, Number(product.costPrice) || 0);
  return {
    totalUnits: units,
    costValue: Math.round(units * cost * 100) / 100,
    sellingValue: Math.round(units * sell * 100) / 100,
    hasPriceData: sell > 0 || cost > 0,
  };
}

export function computeArchiveSummary(archivedProducts: ReadonlyArray<Product>): ArchiveSummaryStats {
  let totalUnits = 0;
  let totalCostValue = 0;
  let totalSellingValue = 0;
  let hasValuationData = false;

  for (const p of archivedProducts) {
    if (!p.archived) continue;
    const val = getArchivedProductValuation(p);
    totalUnits += val.totalUnits;
    totalCostValue += val.costValue;
    totalSellingValue += val.sellingValue;
    if (val.hasPriceData) hasValuationData = true;
  }

  return {
    totalArchived: archivedProducts.filter((p) => p.archived).length,
    totalUnits,
    totalCostValue: Math.round(totalCostValue * 100) / 100,
    totalSellingValue: Math.round(totalSellingValue * 100) / 100,
    hasValuationData,
  };
}

/**
 * Reads optional archive timestamp & actor if present in the already-loaded document
 * (without inventing fake dates/actors or making new Firestore reads).
 */
export function getArchivedMetadata(product: Product): ArchiveMetadataInfo {
  const dyn = product as Product & {
    archivedAt?: unknown;
    archivedBy?: unknown;
  };

  let archivedAt: number | null =
    typeof dyn.archivedAt === 'number' && Number.isFinite(dyn.archivedAt) && dyn.archivedAt > 0
      ? dyn.archivedAt
      : null;

  let archivedBy: string | null = null;
  if (typeof dyn.archivedBy === 'string' && dyn.archivedBy.trim()) {
    archivedBy = dyn.archivedBy.trim();
  } else if (
    dyn.archivedBy &&
    typeof dyn.archivedBy === 'object' &&
    typeof (dyn.archivedBy as { name?: unknown }).name === 'string'
  ) {
    const nm = String((dyn.archivedBy as { name: string }).name).trim();
    if (nm) archivedBy = nm;
  }

  // Fallback to optional editHistory 'archived' entry if recorded in memory
  if ((!archivedAt || !archivedBy) && Array.isArray(product.editHistory)) {
    const entry = [...product.editHistory]
      .reverse()
      .find((e) => (e?.action as string) === 'archived');
    if (entry) {
      if (!archivedAt && typeof entry.editedAt === 'number' && entry.editedAt > 0) {
        archivedAt = entry.editedAt;
      }
      if (!archivedBy && entry.editedByName) {
        archivedBy = entry.editedByName.trim() || null;
      }
    }
  }

  return { archivedAt, archivedBy };
}

/**
 * Checks strictly against already-loaded non-archived products in memory whether restoring
 * this archived product could collide on SKU or barcode. Zero Firestore reads.
 */
export function findActiveKeyCollisions(
  archivedProduct: Product,
  allLoadedProducts: ReadonlyArray<Product>
): ArchiveCollisionReport {
  const targetSkus = new Set<string>();
  const targetBarcodes = new Set<string>();

  const cleanMainSku = String(archivedProduct.sku || '').trim().toUpperCase();
  if (cleanMainSku) targetSkus.add(cleanMainSku);

  const cleanMainBarcode = String(archivedProduct.barcodeValue || '').trim().toUpperCase();
  if (cleanMainBarcode) targetBarcodes.add(cleanMainBarcode);

  for (const v of getActiveVariants(archivedProduct)) {
    const vSku = String(v.variantSku || '').trim().toUpperCase();
    if (vSku) targetSkus.add(vSku);
    const vBc = String(v.barcodeValue || '').trim().toUpperCase();
    if (vBc) targetBarcodes.add(vBc);
  }

  if (targetSkus.size === 0 && targetBarcodes.size === 0) {
    return {
      hasCollision: false,
      matchedSkus: [],
      matchedBarcodes: [],
      conflictingProducts: [],
    };
  }

  const matchedSkus = new Set<string>();
  const matchedBarcodes = new Set<string>();
  const conflictMap = new Map<string, { id: string; name: string; sku: string }>();

  for (const candidate of allLoadedProducts) {
    if (!candidate || candidate.id === archivedProduct.id || candidate.archived) continue;

    let hit = false;
    const cSku = String(candidate.sku || '').trim().toUpperCase();
    if (cSku && targetSkus.has(cSku)) {
      matchedSkus.add(cSku);
      hit = true;
    }
    const cBc = String(candidate.barcodeValue || '').trim().toUpperCase();
    if (cBc && targetBarcodes.has(cBc)) {
      matchedBarcodes.add(cBc);
      hit = true;
    }

    for (const v of getActiveVariants(candidate)) {
      const cvSku = String(v.variantSku || '').trim().toUpperCase();
      if (cvSku && targetSkus.has(cvSku)) {
        matchedSkus.add(cvSku);
        hit = true;
      }
      const cvBc = String(v.barcodeValue || '').trim().toUpperCase();
      if (cvBc && targetBarcodes.has(cvBc)) {
        matchedBarcodes.add(cvBc);
        hit = true;
      }
    }

    if (hit && !conflictMap.has(candidate.id)) {
      conflictMap.set(candidate.id, {
        id: candidate.id,
        name: candidate.name || candidate.id,
        sku: candidate.sku || '',
      });
    }
  }

  const conflictingProducts = Array.from(conflictMap.values());
  return {
    hasCollision: conflictingProducts.length > 0,
    matchedSkus: Array.from(matchedSkus),
    matchedBarcodes: Array.from(matchedBarcodes),
    conflictingProducts,
  };
}

export function formatRestoreErrorBn(err: unknown): string {
  if (isDuplicateProductKeyError(err)) {
    const kindLabel = err.kind === 'barcode' ? 'বারকোড' : 'SKU';
    const ownerInfo = err.existingProductName ? ` ("${err.existingProductName}")` : '';
    return `এই ${kindLabel} (${err.value}) এখন অন্য একটি সক্রিয় পণ্যে${ownerInfo} ব্যবহৃত হচ্ছে — তাই ফিরিয়ে আনা যায়নি।`;
  }
  const obj = err && typeof err === 'object' ? (err as { code?: unknown; message?: unknown }) : null;
  const code = obj && typeof obj.code === 'string' ? obj.code : '';
  const msg =
    err instanceof Error
      ? err.message
      : obj && typeof obj.message === 'string'
        ? obj.message
        : typeof err === 'string'
          ? err
          : '';
  const combined = `${code} ${msg}`.trim();
  if (!combined) return 'পণ্যটি সক্রিয় ক্যাটালগে ফিরিয়ে আনা যায়নি।';
  if (/permission|insufficient/i.test(combined)) {
    return 'আপনার এই পণ্যটি ফিরিয়ে আনার অনুমতি নেই।';
  }
  if (/network|offline|unavailable/i.test(combined)) {
    return 'নেটওয়ার্ক সংযোগের সমস্যার কারণে ফিরিয়ে আনা যায়নি। আবার চেষ্টা করুন।';
  }
  return `ফিরিয়ে আনা যায়নি: ${msg || code}`;
}

export function getArchiveShortCategory(product: Partial<Product>): {
  short: string;
  full: string;
} {
  const full = buildCategoryPathLabel(product) || String(product.category || 'Uncategorized');
  const parts = full
    .split(/\s*(?:>|\/|›)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length <= 2) {
    return { short: parts.join(' › ') || full, full };
  }
  return { short: parts.slice(-2).join(' › '), full };
}

export function extractArchiveFilterOptions(products: ReadonlyArray<Product>): {
  subBrands: string[];
  categories: string[];
} {
  const subSet = new Set<string>();
  const catSet = new Set<string>();

  for (const p of products) {
    if (!p.archived) continue;
    const sb = String(p.subBrand || p.subBrandId || '').trim().toUpperCase();
    if (sb) subSet.add(sb);
    const cat = String(p.mainCategory || p.category || '').trim();
    if (cat) catSet.add(cat);
  }

  return {
    subBrands: Array.from(subSet).sort((a, b) => a.localeCompare(b)),
    categories: Array.from(catSet).sort((a, b) => a.localeCompare(b)),
  };
}

export function hasActiveArchiveFilters(filters: ArchiveFilters): boolean {
  return Boolean(
    filters.search.trim() ||
      filters.subBrand.trim() ||
      filters.category.trim() ||
      filters.sort !== 'newest'
  );
}

export function filterAndSortArchivedProducts(
  products: ReadonlyArray<Product>,
  filters: ArchiveFilters
): Product[] {
  const q = filters.search.trim().toLowerCase();
  const brandFilter = filters.subBrand.trim().toUpperCase();
  const catFilter = filters.category.trim().toLowerCase();

  const filtered = products.filter((p) => {
    if (!p.archived) return false;

    if (brandFilter) {
      const pBrand = String(p.subBrand || p.subBrandId || '').trim().toUpperCase();
      if (pBrand !== brandFilter) return false;
    }

    if (catFilter) {
      const pCat = String(p.mainCategory || p.category || '').trim().toLowerCase();
      const fullPath = buildCategoryPathLabel(p).toLowerCase();
      if (pCat !== catFilter && !fullPath.includes(catFilter)) return false;
    }

    if (q) {
      const haystack = [
        p.name,
        p.sku,
        p.brand,
        p.category,
        p.mainCategory,
        p.subCategory,
        p.childCategory,
        p.barcodeValue,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });

  return filtered.sort((a, b) => {
    if (filters.sort === 'name_asc') {
      return (a.name || '').localeCompare(b.name || '');
    }
    const aMeta = getArchivedMetadata(a);
    const bMeta = getArchivedMetadata(b);
    const aTs = Number(aMeta.archivedAt || a.createdAt || 0);
    const bTs = Number(bMeta.archivedAt || b.createdAt || 0);
    if (filters.sort === 'oldest') {
      return aTs - bTs;
    }
    return bTs - aTs;
  });
}

export function formatArchiveTimestamp(ts?: number | null): string {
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

export function getArchiveRefreshCooldownSec(
  lastRefreshAtMs: number,
  nowMs: number = Date.now(),
  cooldownMs: number = ARCHIVE_REFRESH_COOLDOWN_MS
): number {
  if (!lastRefreshAtMs) return 0;
  const elapsed = nowMs - lastRefreshAtMs;
  if (elapsed >= cooldownMs) return 0;
  return Math.ceil((cooldownMs - elapsed) / 1000);
}

export function getArchivePriceDisplays(product: Product) {
  return {
    costRange: getProductCostPriceRange(product),
    sellRange: getProductSellingPriceRange(product),
    imageCount: normalizeProductImages(product).length,
    activeVariantCount: getActiveVariants(product).length,
  };
}

export function getPermanentDeleteExpectedSku(product: Pick<Product, 'sku' | 'name'>): {
  mode: 'sku' | 'name';
  expected: string;
} {
  const sku = String(product.sku || '').trim();
  if (sku) return { mode: 'sku', expected: sku };
  return { mode: 'name', expected: String(product.name || '').trim() };
}

export function isPermanentDeleteSkuMatch(
  product: Pick<Product, 'sku' | 'name'>,
  typedInput: string
): boolean {
  const { expected } = getPermanentDeleteExpectedSku(product);
  const clean = String(typedInput || '').trim();
  if (!expected || !clean) return false;
  return clean.toUpperCase() === expected.toUpperCase();
}

export async function runSequentialBulkRestore<T extends { id: string; name: string }>(
  items: ReadonlyArray<T>,
  worker: (item: T, index: number, total: number) => Promise<void>,
  onProgress?: (completed: number, total: number, currentItem: T) => void
): Promise<BulkRestoreResult> {
  const succeededIds: string[] = [];
  const failedItems: BulkRestoreFailure[] = [];
  const total = items.length;

  for (let i = 0; i < total; i += 1) {
    const item = items[i];
    onProgress?.(i, total, item);
    try {
      await worker(item, i, total);
      succeededIds.push(item.id);
    } catch (err: unknown) {
      failedItems.push({
        id: item.id,
        name: item.name || item.id,
        error: formatRestoreErrorBn(err),
      });
    }
    onProgress?.(i + 1, total, item);
  }

  return { succeededIds, failedItems };
}
