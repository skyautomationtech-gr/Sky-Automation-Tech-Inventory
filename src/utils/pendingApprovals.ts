import type {
  CompanySettings,
  Product,
  ProductEditHistoryEntry,
  SubBrand,
  UserProfile,
} from '../types';
import { buildCategoryPathLabel, normalizeProductImages } from './productImageUpload';
import {
  getActiveVariants,
  getProductCostPriceRange,
  getProductSellingPriceRange,
  isNewFormatProductSku,
  MANUAL_NEW_PRODUCT_SKU_REGEX,
  resolveVariantCostPrice,
  resolveVariantSellingPrice,
} from './productVariants';
import {
  isLegacySatCode,
  normalizeSubBrandCode,
  productNeedsBrandAssignment,
} from './subBrands';

export const PENDING_REFRESH_COOLDOWN_MS = 15_000;
export const LOW_MARGIN_THRESHOLD_PCT = 10;
export const AGING_AMBER_DAYS = 3;
export const AGING_RED_DAYS = 7;

export type PendingApprovalSort = 'oldest' | 'newest' | 'margin_low';

export type PendingCheckSeverity = 'pass' | 'warning' | 'danger';

export type PendingCheckId =
  | 'images'
  | 'description'
  | 'pricing'
  | 'taxonomy'
  | 'variant_stock'
  | 'barcode'
  | 'sku_format'
  | 'duplicate';

export interface PendingCheckItem {
  id: PendingCheckId;
  label: string;
  shortLabel: string;
  severity: PendingCheckSeverity;
  reason: string;
}

export interface PendingApprovalFilters {
  search: string;
  subBrand: string;
  submitter: string;
  sort: PendingApprovalSort;
  warningsOnly: boolean;
}

export const DEFAULT_PENDING_FILTERS: PendingApprovalFilters = {
  search: '',
  subBrand: '',
  submitter: '',
  sort: 'oldest',
  warningsOnly: false,
};

export interface PendingProductMetrics {
  imageCount: number;
  activeVariantCount: number;
  totalStock: number;
  costMin: number;
  costMax: number;
  sellMin: number;
  sellMax: number;
  worstMarginPct: number | null; // lowest margin % across base/active variants
  hasLoss: boolean;
  hasLowMargin: boolean;
}

export interface PendingAgeInfo {
  days: number;
  label: string;
  severity: 'normal' | 'amber' | 'danger';
}

export interface PendingQueueSummary {
  total: number;
  withWarnings: number;
  aged3Plus: number;
  duplicateCount: number;
}

export interface BulkItemFailure {
  id: string;
  name: string;
  error: string;
}

export interface BulkRunResult {
  succeededIds: string[];
  failedItems: BulkItemFailure[];
}

export interface PendingFilterContext {
  duplicateIds?: ReadonlySet<string>;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
}

/**
 * Mirrors existing ProductManagement.tsx permission rule:
 * ONLY `superadmin` can approve/reject pending products.
 */
export function canApprovePendingProducts(role?: string | null): boolean {
  return role === 'superadmin';
}

/**
 * Builds the exact Firestore update payload for approving a pending product.
 * Matches existing `executeApproveProduct` in ProductManagement.tsx byte-for-byte.
 */
export function buildApproveProductPayload(
  product: Pick<Product, 'editHistory'>,
  actor: Pick<UserProfile, 'id' | 'name' | 'role'> | null | undefined,
  nowTs: number,
  entryIdSuffix: string = Math.random().toString(36).slice(2, 6)
): Partial<Product> {
  const existingHistory: ProductEditHistoryEntry[] = Array.isArray(product.editHistory)
    ? product.editHistory
    : [];
  const approvedEntry: ProductEditHistoryEntry = {
    id: `eh-${nowTs}-${entryIdSuffix}`,
    editedByUid: actor?.id || '',
    editedByName: actor?.name || 'Super Admin',
    editedByRole: actor?.role || 'superadmin',
    editedAt: nowTs,
    action: 'approved',
    changes: [],
  };
  return {
    status: 'approved',
    rejectionReason: '',
    approvedBy: {
      uid: actor?.id || '',
      name: actor?.name || 'Super Admin',
      role: actor?.role || 'superadmin',
    },
    approvedAt: nowTs,
    editHistory: [...existingHistory, approvedEntry],
  };
}

/**
 * Builds the exact Firestore update payload for rejecting a pending product.
 * Matches existing `handleConfirmRejectProduct` in ProductManagement.tsx byte-for-byte.
 */
export function buildRejectProductPayload(
  product: Pick<Product, 'editHistory'>,
  actor: Pick<UserProfile, 'id' | 'name' | 'role'> | null | undefined,
  trimmedReason: string,
  nowTs: number,
  entryIdSuffix: string = Math.random().toString(36).slice(2, 6)
): Partial<Product> {
  const existingHistory: ProductEditHistoryEntry[] = Array.isArray(product.editHistory)
    ? product.editHistory
    : [];
  const rejectedEntry: ProductEditHistoryEntry = {
    id: `eh-${nowTs}-${entryIdSuffix}`,
    editedByUid: actor?.id || '',
    editedByName: actor?.name || 'Super Admin',
    editedByRole: actor?.role || 'superadmin',
    editedAt: nowTs,
    action: 'rejected',
    note: trimmedReason,
    changes: [],
  };
  return {
    status: 'rejected',
    rejectionReason: trimmedReason,
    rejectedBy: {
      uid: actor?.id || '',
      name: actor?.name || 'Super Admin',
      role: actor?.role || 'superadmin',
    },
    rejectedAt: nowTs,
    editHistory: [...existingHistory, rejectedEntry],
  };
}

/**
 * Returns the last N segments of a product's category path (default: last 2).
 */
export function getShortCategoryPath(product: Partial<Product>, maxLevels: number = 2): {
  short: string;
  full: string;
} {
  const full = buildCategoryPathLabel(product) || 'Uncategorized';
  const parts = full
    .split(/\s*(?:>|\/|›)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length <= maxLevels) {
    return { short: parts.join(' › ') || full, full };
  }
  return { short: parts.slice(-maxLevels).join(' › '), full };
}

/**
 * Computes compact financial & inventory metrics purely from already-loaded data.
 */
export function getPendingProductMetrics(product: Product): PendingProductMetrics {
  const images = normalizeProductImages(product);
  const activeVariants = getActiveVariants(product);
  const totalStock = activeVariants.reduce((s, v) => s + Math.max(0, Number(v.stock) || 0), 0);
  const costRange = getProductCostPriceRange(product);
  const sellRange = getProductSellingPriceRange(product);

  const marginSamples: number[] = [];
  let hasLoss = false;
  let hasLowMargin = false;

  if (activeVariants.length > 0) {
    for (const v of activeVariants) {
      const sell = resolveVariantSellingPrice(product, v);
      const cost = resolveVariantCostPrice(product, v);
      if (sell <= 0 && cost <= 0) continue;
      if (sell <= cost) {
        hasLoss = true;
      }
      if (sell > 0) {
        const pct = Math.round(((sell - cost) / sell) * 1000) / 10;
        marginSamples.push(pct);
        if (sell > cost && pct < LOW_MARGIN_THRESHOLD_PCT) {
          hasLowMargin = true;
        }
      } else if (cost > 0) {
        marginSamples.push(-100);
      }
    }
  } else {
    const sell = Number(product.sellingPrice) || 0;
    const cost = Number(product.costPrice) || 0;
    if (sell > 0 || cost > 0) {
      if (sell <= cost) hasLoss = true;
      if (sell > 0) {
        const pct = Math.round(((sell - cost) / sell) * 1000) / 10;
        marginSamples.push(pct);
        if (sell > cost && pct < LOW_MARGIN_THRESHOLD_PCT) hasLowMargin = true;
      } else if (cost > 0) {
        marginSamples.push(-100);
      }
    }
  }

  const worstMarginPct =
    marginSamples.length > 0 ? Math.min(...marginSamples) : null;

  return {
    imageCount: images.length,
    activeVariantCount: activeVariants.length,
    totalStock,
    costMin: costRange.min,
    costMax: costRange.max,
    sellMin: sellRange.min,
    sellMax: sellRange.max,
    worstMarginPct,
    hasLoss,
    hasLowMargin,
  };
}

/**
 * Computes waiting duration in days with severity badge colors.
 */
export function getPendingAgeInfo(
  product: Pick<Product, 'submittedAt' | 'createdAt'>,
  nowMs: number = Date.now()
): PendingAgeInfo {
  const ts = Number(product.submittedAt || product.createdAt || 0);
  if (!ts || !Number.isFinite(ts) || ts <= 0) {
    return { days: 0, label: 'সময় অজানা', severity: 'normal' };
  }
  const diffMs = Math.max(0, nowMs - ts);
  const days = Math.floor(diffMs / (24 * 60 * 60 * 1000));
  const severity: 'normal' | 'amber' | 'danger' =
    days >= AGING_RED_DAYS ? 'danger' : days >= AGING_AMBER_DAYS ? 'amber' : 'normal';
  const label = days === 0 ? 'আজ জমা' : `${days} দিন ধরে অপেক্ষায়`;
  return { days, label, severity };
}

const LEGACY_SKU_REGEX = /^[A-Z0-9]{2,6}(?:-[A-Z0-9]{1,8})+$/;

function detectVariantSkuPrefixMismatch(product: Product): string | null {
  const pSku = String(product.sku || '').trim().toUpperCase();
  if (!pSku) return null;
  const activeVariants = getActiveVariants(product);
  for (const v of activeVariants) {
    const vSku = String(v.variantSku || '').trim().toUpperCase();
    if (!vSku) continue;
    if (!vSku.startsWith(pSku)) {
      return `ভ্যারিয়েন্ট SKU (${vSku}) মূল পণ্য SKU (${pSku})-এর সাথে মিলছে না`;
    }
  }
  return null;
}

/**
 * Automatic read-only checklist computed strictly from already-loaded product data.
 * Zero Firestore reads. Warnings never block approval.
 */
export function evaluatePendingProductChecks(
  product: Product,
  isDuplicate: boolean = false
): PendingCheckItem[] {
  const metrics = getPendingProductMetrics(product);
  const activeVariants = getActiveVariants(product);
  const checks: PendingCheckItem[] = [];

  // 1. Images
  checks.push(
    metrics.imageCount > 0
      ? {
          id: 'images',
          label: `ছবি আছে (${metrics.imageCount}টি)`,
          shortLabel: 'ছবি আছে',
          severity: 'pass',
          reason: `পণ্যটিতে ${metrics.imageCount}টি ছবি যুক্ত আছে।`,
        }
      : {
          id: 'images',
          label: 'ছবি নেই',
          shortLabel: 'ছবি নেই',
          severity: 'warning',
          reason: 'কোনো পণ্যের ছবি আপলোড করা হয়নি। অনুমোদনের আগে Edit করে ছবি যোগ করা ভালো।',
        }
  );

  // 2. Description
  const desc = String(product.description || '').trim();
  checks.push(
    desc.length > 0
      ? {
          id: 'description',
          label: 'বিবরণ আছে',
          shortLabel: 'বিবরণ',
          severity: 'pass',
          reason: `পণ্যের বিবরণ (${desc.length} অক্ষর) দেওয়া আছে।`,
        }
      : {
          id: 'description',
          label: 'বিবরণ নেই',
          shortLabel: 'বিবরণ নেই',
          severity: 'warning',
          reason: 'পণ্যের কোনো বিবরণ (Description) লেখা হয়নি।',
        }
  );

  // 3. Pricing / Margin
  if (metrics.hasLoss) {
    checks.push({
      id: 'pricing',
      label: 'বিক্রয়মূল্য ≤ ক্রয়মূল্য (লোকসান)',
      shortLabel: 'লোকসান',
      severity: 'danger',
      reason: `এক বা একাধিক ভ্যারিয়েন্টে বিক্রয়মূল্য ক্রয়মূল্যের সমান বা কম (সর্বনিম্ন মার্জিন: ${
        metrics.worstMarginPct !== null ? `${metrics.worstMarginPct}%` : '—'
      })।`,
    });
  } else if (metrics.hasLowMargin) {
    checks.push({
      id: 'pricing',
      label: `মার্জিন ${LOW_MARGIN_THRESHOLD_PCT}%-এর নিচে`,
      shortLabel: 'মার্জিন কম',
      severity: 'warning',
      reason: `সর্বনিম্ন লাভের হার ${metrics.worstMarginPct ?? 0}%, যা ${LOW_MARGIN_THRESHOLD_PCT}%-এর নিচে।`,
    });
  } else if (metrics.sellMin <= 0) {
    checks.push({
      id: 'pricing',
      label: 'বিক্রয়মূল্য নির্ধারিত নয়',
      shortLabel: 'দাম নেই',
      severity: 'danger',
      reason: 'পণ্যের বিক্রয়মূল্য ০ বা সেট করা হয়নি।',
    });
  } else {
    checks.push({
      id: 'pricing',
      label: 'দাম ও মার্জিন ঠিক আছে',
      shortLabel: 'মার্জিন ঠিক',
      severity: 'pass',
      reason:
        metrics.worstMarginPct !== null
          ? `সর্বনিম্ন মার্জিন ${metrics.worstMarginPct}%।`
          : 'বিক্রয়মূল্য ক্রয়মূল্যের চেয়ে বেশি।',
    });
  }

  // 4. Category / Brand completeness
  const rawCat = String(product.category || product.mainCategory || '').trim();
  const rawBrand = String(product.brand || '').trim();
  const catMissing = !rawCat || rawCat.toLowerCase() === 'uncategorized';
  const brandMissing = !rawBrand || rawBrand.toLowerCase() === 'generic';
  if (catMissing || brandMissing) {
    const missingParts = [
      catMissing ? 'ক্যাটেগরি' : '',
      brandMissing ? 'ব্র্যান্ড' : '',
    ].filter(Boolean);
    checks.push({
      id: 'taxonomy',
      label: `${missingParts.join(' ও ')} অসম্পূর্ণ`,
      shortLabel: 'ক্যাটেগরি/ব্র্যান্ড',
      severity: 'warning',
      reason: `${missingParts.join(' ও ')} ঠিকমতো বাছাই করা হয়নি বা Generic/Uncategorized রয়েছে।`,
    });
  } else {
    checks.push({
      id: 'taxonomy',
      label: 'ক্যাটেগরি ও ব্র্যান্ড সম্পূর্ণ',
      shortLabel: 'ক্যাটেগরি ঠিক',
      severity: 'pass',
      reason: `${getShortCategoryPath(product).full} · ${rawBrand}`,
    });
  }

  // 5. Variant stock
  const zeroStockVariants = activeVariants.filter((v) => (Number(v.stock) || 0) <= 0);
  if (metrics.totalStock <= 0) {
    checks.push({
      id: 'variant_stock',
      label: 'মোট স্টক শূন্য',
      shortLabel: 'স্টক শূন্য',
      severity: 'warning',
      reason: 'কোনো ভ্যারিয়েন্টেই স্টক নেই (মোট ০)।',
    });
  } else if (zeroStockVariants.length > 0) {
    checks.push({
      id: 'variant_stock',
      label: `${zeroStockVariants.length}টি ভ্যারিয়েন্টে স্টক শূন্য`,
      shortLabel: 'ভ্যারিয়েন্ট ০',
      severity: 'warning',
      reason: `মোট ${activeVariants.length}টি ভ্যারিয়েন্টের মধ্যে ${zeroStockVariants.length}টিতে স্টক ০।`,
    });
  } else {
    checks.push({
      id: 'variant_stock',
      label: `সব ভ্যারিয়েন্টে স্টক আছে (${metrics.totalStock} pcs)`,
      shortLabel: 'স্টক ঠিক',
      severity: 'pass',
      reason: `${activeVariants.length}টি সক্রিয় ভ্যারিয়েন্টে মোট ${metrics.totalStock} পিস স্টক আছে।`,
    });
  }

  // 6. Barcode
  const hasBarcode =
    Boolean(String(product.barcodeValue || '').trim()) ||
    activeVariants.some((v) => Boolean(String(v.barcodeValue || '').trim()));
  checks.push(
    hasBarcode
      ? {
          id: 'barcode',
          label: 'বারকোড আছে',
          shortLabel: 'বারকোড',
          severity: 'pass',
          reason: product.barcodeValue
            ? `বারকোড: ${product.barcodeValue}`
            : 'ভ্যারিয়েন্ট বারকোড যুক্ত আছে।',
        }
      : {
          id: 'barcode',
          label: 'বারকোড নেই',
          shortLabel: 'বারকোড নেই',
          severity: 'warning',
          reason: 'পণ্য বা কোনো ভ্যারিয়েন্টেই বারকোড দেওয়া হয়নি।',
        }
  );

  // 7. SKU format & variant-SKU prefix consistency
  const cleanSku = String(product.sku || '').trim().toUpperCase();
  const skuMismatch = detectVariantSkuPrefixMismatch(product);
  const validSkuFormat =
    isNewFormatProductSku(cleanSku) ||
    MANUAL_NEW_PRODUCT_SKU_REGEX.test(cleanSku) ||
    LEGACY_SKU_REGEX.test(cleanSku);

  if (!cleanSku) {
    checks.push({
      id: 'sku_format',
      label: 'SKU খালি',
      shortLabel: 'SKU নেই',
      severity: 'danger',
      reason: 'পণ্যের SKU কোড দেওয়া হয়নি।',
    });
  } else if (skuMismatch) {
    checks.push({
      id: 'sku_format',
      label: 'ভ্যারিয়েন্ট SKU অমিল',
      shortLabel: 'SKU অমিল',
      severity: 'warning',
      reason: `${skuMismatch}। পণ্য SKU বদলানোর পর ভ্যারিয়েন্ট SKU আপডেট হয়নি হতে পারে।`,
    });
  } else if (!validSkuFormat) {
    checks.push({
      id: 'sku_format',
      label: 'SKU বিন্যাস সন্দেহজনক',
      shortLabel: 'SKU সন্দেহজনক',
      severity: 'warning',
      reason: `"${cleanSku}" প্রচলিত ৬-অক্ষরের (যেমন G00001) বা লেগ্যাসি (XX-YY-001) বিন্যাসে নেই।`,
    });
  } else {
    checks.push({
      id: 'sku_format',
      label: 'SKU বিন্যাস ঠিক আছে',
      shortLabel: 'SKU ঠিক',
      severity: 'pass',
      reason: `SKU: ${cleanSku}`,
    });
  }

  // 8. Duplicate flag (only emit warning item when flagged)
  if (isDuplicate) {
    checks.push({
      id: 'duplicate',
      label: 'ডুপ্লিকেট হিসেবে চিহ্নিত',
      shortLabel: 'ডুপ্লিকেট',
      severity: 'danger',
      reason:
        'একই SKU, বারকোড বা নাম+ব্র্যান্ড+ক্যাটেগরির অন্য অপেক্ষমাণ পণ্য রয়েছে। বাল্ক অনুমোদনে এটি স্কিপ হবে; Find duplicates ব্যবহার করুন।',
    });
  }

  return checks;
}

export function getPendingWarningChecks(
  product: Product,
  isDuplicate: boolean = false
): PendingCheckItem[] {
  return evaluatePendingProductChecks(product, isDuplicate).filter(
    (c) => c.severity !== 'pass'
  );
}

export function computePendingQueueSummary(
  products: ReadonlyArray<Product>,
  duplicateIds: ReadonlySet<string> = new Set(),
  nowMs: number = Date.now()
): PendingQueueSummary {
  let withWarnings = 0;
  let aged3Plus = 0;
  let duplicateCount = 0;
  for (const p of products) {
    const isDup = duplicateIds.has(p.id);
    if (isDup) duplicateCount += 1;
    if (getPendingWarningChecks(p, isDup).length > 0) withWarnings += 1;
    if (getPendingAgeInfo(p, nowMs).days >= AGING_AMBER_DAYS) aged3Plus += 1;
  }
  return {
    total: products.length,
    withWarnings,
    aged3Plus,
    duplicateCount,
  };
}

export function hasActivePendingFilters(filters: PendingApprovalFilters): boolean {
  return Boolean(
    filters.search.trim() ||
      filters.subBrand ||
      filters.submitter ||
      filters.warningsOnly ||
      filters.sort !== 'oldest'
  );
}

export function filterAndSortPendingProducts(
  products: ReadonlyArray<Product>,
  filters: PendingApprovalFilters,
  ctx: PendingFilterContext = {}
): Product[] {
  const q = filters.search.trim().toLowerCase();
  const duplicateIds = ctx.duplicateIds || new Set<string>();
  const subBrands = ctx.subBrands || [];
  const companySettings = ctx.companySettings || null;

  const filtered = products.filter((p) => {
    const subName = (p.submittedBy?.name || p.createdBy || 'Unknown').toLowerCase();
    const subKey =
      p.submittedBy?.uid ||
      p.createdById ||
      p.submittedBy?.name ||
      p.createdBy ||
      'unknown';
    const catPath = buildCategoryPathLabel(p).toLowerCase();

    const matchesQuery =
      !q ||
      (p.name || '').toLowerCase().includes(q) ||
      (p.sku || '').toLowerCase().includes(q) ||
      (p.brand || '').toLowerCase().includes(q) ||
      catPath.includes(q) ||
      subName.includes(q);

    const matchesSubBrand = !filters.subBrand
      ? true
      : filters.subBrand === 'NEEDS_ASSIGNMENT'
      ? productNeedsBrandAssignment(p, subBrands, companySettings)
      : filters.subBrand === 'LEGACY_SAT'
      ? isLegacySatCode(p.subBrand)
      : normalizeSubBrandCode(p.subBrand) === normalizeSubBrandCode(filters.subBrand);

    const matchesSubmitter = !filters.submitter || subKey === filters.submitter;

    const matchesWarnings =
      !filters.warningsOnly ||
      getPendingWarningChecks(p, duplicateIds.has(p.id)).length > 0;

    return matchesQuery && matchesSubBrand && matchesSubmitter && matchesWarnings;
  });

  return filtered.sort((a, b) => {
    if (filters.sort === 'newest') {
      return (b.submittedAt || b.createdAt || 0) - (a.submittedAt || a.createdAt || 0);
    }
    if (filters.sort === 'margin_low') {
      const ma = getPendingProductMetrics(a).worstMarginPct;
      const mb = getPendingProductMetrics(b).worstMarginPct;
      const va = ma === null ? Number.POSITIVE_INFINITY : ma;
      const vb = mb === null ? Number.POSITIVE_INFINITY : mb;
      if (va !== vb) return va - vb;
      return (a.submittedAt || a.createdAt || 0) - (b.submittedAt || b.createdAt || 0);
    }
    // Default: oldest first (FIFO review queue)
    return (a.submittedAt || a.createdAt || 0) - (b.submittedAt || b.createdAt || 0);
  });
}

export function formatPendingDateTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return 'সময় অজানা';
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

export function getPendingRefreshCooldownSec(
  lastRefreshAtMs: number,
  nowMs: number = Date.now(),
  cooldownMs: number = PENDING_REFRESH_COOLDOWN_MS
): number {
  if (!lastRefreshAtMs) return 0;
  const elapsed = nowMs - lastRefreshAtMs;
  if (elapsed >= cooldownMs) return 0;
  return Math.ceil((cooldownMs - elapsed) / 1000);
}

/**
 * Sequential bulk runner with partial failure tolerance.
 * Always continues through remaining items if one throws, returning succeeded IDs and failures.
 */
export async function runSequentialBulkAction<T extends { id: string; name: string }>(
  items: ReadonlyArray<T>,
  worker: (item: T, index: number, total: number) => Promise<void>,
  onProgress?: (completed: number, total: number, currentItem: T) => void
): Promise<BulkRunResult> {
  const succeededIds: string[] = [];
  const failedItems: BulkItemFailure[] = [];
  const total = items.length;

  for (let i = 0; i < total; i += 1) {
    const item = items[i];
    onProgress?.(i, total, item);
    try {
      await worker(item, i, total);
      succeededIds.push(item.id);
    } catch (err: any) {
      failedItems.push({
        id: item.id,
        name: item.name || item.id,
        error: err?.message || 'অজানা ত্রুটি হয়েছে।',
      });
    }
    onProgress?.(i + 1, total, item);
  }

  return { succeededIds, failedItems };
}
