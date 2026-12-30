import type { Product, RolePermissionsMap, UserProfile, Variant } from '../types';
import type {
  StockOperationTransactionInput,
  StockOperationTransactionResult,
} from '../firebase/db';
import { hasPermission } from '../preOrders/constants';
import { getDhakaIsoDate } from './dhakaDate';
import { buildCategoryPathLabel, normalizeProductImages } from './productImageUpload';
import {
  doesProductMatchQuery,
  formatPriceRange,
  formatVariantLabel,
  getActiveVariants,
  getProductAvailableStock,
  getProductCostPriceRange,
  getProductSellingPriceRange,
  getVariantAvailableStock,
  resolveVariantCostPrice,
  resolveVariantReorderThreshold,
  resolveVariantSellingPrice,
  resolveVariantSkuFallback,
} from './productVariants';

export const OUT_OF_STOCK_REFRESH_COOLDOWN_MS = 15_000;
export const DEFAULT_PRODUCT_REORDER_THRESHOLD = 5;
export const MAX_RESTOCK_QTY = 1_000_000;

export type OutOfStockTab = 'out_of_stock' | 'low_stock';
export type OutOfStockSort = 'stock_asc' | 'price_desc' | 'name_asc';

export interface OutOfStockFilters {
  search: string;
  subBrand: string;
  category: string;
  sort: OutOfStockSort;
}

export const DEFAULT_OUT_OF_STOCK_FILTERS: OutOfStockFilters = {
  search: '',
  subBrand: '',
  category: '',
  sort: 'stock_asc',
};

export interface OutOfStockSummary {
  outOfStockCount: number;
  lowStockCount: number;
  zeroVariantCount: number;
}

export interface VariantRestockDraft {
  variantId: string;
  selected: boolean;
  quantityInput: string;
}

export interface ValidatedVariantRestockLine {
  variant: Variant;
  quantity: number;
}

export interface SequentialRestockResult {
  latestProduct: Product | null;
  succeededVariantIds: string[];
  failedLines: Array<{ variantId: string; label: string; error: string }>;
  totalUnitsAdded: number;
}

/**
 * Mirrors existing Stock In RBAC permission rule (default true for superadmin/admin/manager/staff,
 * respecting user permissionOverrides and RolePermissionsMap).
 */
export function canPerformRestock(
  user?: UserProfile | null,
  rolePermissions?: RolePermissionsMap | null
): boolean {
  if (!user) return false;
  return hasPermission(user, rolePermissions, 'stockIn');
}

export function getOutOfStockRefreshCooldownSec(
  lastRefreshAtMs: number,
  nowMs: number = Date.now(),
  cooldownMs: number = OUT_OF_STOCK_REFRESH_COOLDOWN_MS
): number {
  if (!lastRefreshAtMs) return 0;
  const elapsed = nowMs - lastRefreshAtMs;
  if (elapsed >= cooldownMs) return 0;
  return Math.ceil((cooldownMs - elapsed) / 1000);
}

/**
 * Existing threshold fallback matches normalizeProduct() and resolveVariantReorderThreshold():
 * defaults to 5 when product.reorderThreshold is unset or invalid.
 */
export function resolveProductReorderThreshold(
  product: Pick<Product, 'reorderThreshold'> | undefined | null
): number {
  if (
    product &&
    typeof product.reorderThreshold === 'number' &&
    Number.isFinite(product.reorderThreshold) &&
    product.reorderThreshold >= 0
  ) {
    return Math.floor(product.reorderThreshold);
  }
  return DEFAULT_PRODUCT_REORDER_THRESHOLD;
}

/**
 * Preserves the exact existing Out-of-Stock rule from ProductManagement.tsx:
 * product-level available stock <= 0 or stockStatus === 'out_of_stock' (and not archived).
 */
export function isProductOutOfStock(product: Product | undefined | null): boolean {
  if (!product || product.archived) return false;
  return product.stockStatus === 'out_of_stock' || getProductAvailableStock(product) <= 0;
}

/**
 * Low-stock tab rule over in-memory loaded products (zero new Firestore reads):
 * total available stock > 0 AND total available stock <= product.reorderThreshold (default 5).
 */
export function isProductLowStock(product: Product | undefined | null): boolean {
  if (!product || product.archived) return false;
  if (product.status === 'pending_review' || product.status === 'rejected') return false;
  if (isProductOutOfStock(product)) return false;
  const avail = getProductAvailableStock(product);
  const threshold = resolveProductReorderThreshold(product);
  return avail > 0 && avail <= threshold;
}

export function partitionStockAlertProducts(products: ReadonlyArray<Product>): {
  outOfStock: Product[];
  lowStock: Product[];
} {
  const outOfStock: Product[] = [];
  const lowStock: Product[] = [];
  for (const p of products) {
    if (!p || p.archived) continue;
    if (isProductOutOfStock(p)) {
      outOfStock.push(p);
    } else if (isProductLowStock(p)) {
      lowStock.push(p);
    }
  }
  return { outOfStock, lowStock };
}

export function computeOutOfStockSummary(
  outOfStock: ReadonlyArray<Product>,
  lowStock: ReadonlyArray<Product>
): OutOfStockSummary {
  let zeroVariantCount = 0;
  for (const p of outOfStock) {
    const active = getActiveVariants(p);
    if (active.length === 0) {
      if (getProductAvailableStock(p) <= 0) zeroVariantCount += 1;
    } else {
      for (const v of active) {
        if (getVariantAvailableStock(v) <= 0) zeroVariantCount += 1;
      }
    }
  }
  return {
    outOfStockCount: outOfStock.length,
    lowStockCount: lowStock.length,
    zeroVariantCount,
  };
}

export function getOutOfStockShortCategory(product: Partial<Product>): {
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

export function extractOutOfStockFilterOptions(products: ReadonlyArray<Product>): {
  subBrands: string[];
  categories: string[];
} {
  const subSet = new Set<string>();
  const catSet = new Set<string>();

  for (const p of products) {
    if (!p || p.archived) continue;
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

export function hasActiveOutOfStockFilters(filters: OutOfStockFilters): boolean {
  return Boolean(
    filters.search.trim() ||
      filters.subBrand.trim() ||
      filters.category.trim() ||
      filters.sort !== 'stock_asc'
  );
}

export function filterAndSortOutOfStockProducts(
  products: ReadonlyArray<Product>,
  filters: OutOfStockFilters
): Product[] {
  const q = filters.search.trim();
  const brandFilter = filters.subBrand.trim().toUpperCase();
  const catFilter = filters.category.trim().toLowerCase();

  const filtered = products.filter((p) => {
    if (!p || p.archived) return false;

    if (brandFilter) {
      const pBrand = String(p.subBrand || p.subBrandId || '').trim().toUpperCase();
      if (pBrand !== brandFilter) return false;
    }

    if (catFilter) {
      const pCat = String(p.mainCategory || p.category || '').trim().toLowerCase();
      const fullPath = buildCategoryPathLabel(p).toLowerCase();
      if (pCat !== catFilter && !fullPath.includes(catFilter)) return false;
    }

    if (q && !doesProductMatchQuery(p, q)) {
      return false;
    }

    return true;
  });

  return filtered.sort((a, b) => {
    if (filters.sort === 'name_asc') {
      return (a.name || '').localeCompare(b.name || '');
    }
    if (filters.sort === 'price_desc') {
      const aSell = getProductSellingPriceRange(a).max;
      const bSell = getProductSellingPriceRange(b).max;
      if (bSell !== aSell) return bSell - aSell;
      return (a.name || '').localeCompare(b.name || '');
    }
    // 'stock_asc' — lowest available stock first, tie-broken by name
    const aStock = getProductAvailableStock(a);
    const bStock = getProductAvailableStock(b);
    if (aStock !== bStock) return aStock - bStock;
    return (a.name || '').localeCompare(b.name || '');
  });
}

export function getOutOfStockPriceDisplays(product: Product) {
  return {
    costRange: getProductCostPriceRange(product),
    sellRange: getProductSellingPriceRange(product),
    imageCount: normalizeProductImages(product).length,
    activeVariants: getActiveVariants(product),
  };
}

/**
 * Validates integer restock quantity strictly matching StockOperations / executeStockOperationTransaction rules:
 * finite positive integer in [1, 1_000_000]. Rejects decimals, negatives, 0, non-numeric input, > 1,000,000.
 */
export function validateRestockQuantityInput(raw: string | number): {
  valid: boolean;
  quantity?: number;
  error?: string;
} {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw)) {
      return { valid: false, error: 'পরিমাণ অবশ্যই পূর্ণসংখ্যা হতে হবে (দশমিক নয়)।' };
    }
    if (raw <= 0) {
      return { valid: false, error: 'পরিমাণ ১ বা তার বেশি হতে হবে।' };
    }
    if (raw > MAX_RESTOCK_QTY) {
      return {
        valid: false,
        error: `একবারে সর্বোচ্চ ${MAX_RESTOCK_QTY.toLocaleString()} পিস পর্যন্ত রিস্টক করা যাবে।`,
      };
    }
    return { valid: true, quantity: raw };
  }

  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { valid: false, error: 'বাছাই করা ভ্যারিয়েন্টের পরিমাণ লিখুন।' };
  }
  if (!/^\d+$/.test(trimmed)) {
    return {
      valid: false,
      error: 'পরিমাণ অবশ্যই ১ থেকে ১,০০০,০০০-এর মধ্যে ধনাত্মক পূর্ণসংখ্যা হতে হবে।',
    };
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num <= 0) {
    return { valid: false, error: 'পরিমাণ ১ বা তার বেশি হতে হবে।' };
  }
  if (num > MAX_RESTOCK_QTY) {
    return {
      valid: false,
      error: `একবারে সর্বোচ্চ ${MAX_RESTOCK_QTY.toLocaleString()} পিস পর্যন্ত রিস্টক করা যাবে।`,
    };
  }
  return { valid: true, quantity: num };
}

export function validateRestockDrafts(
  variants: ReadonlyArray<Variant>,
  drafts: ReadonlyArray<VariantRestockDraft>
): {
  valid: boolean;
  lines: ValidatedVariantRestockLine[];
  error?: string;
  variantErrors: Record<string, string>;
} {
  const variantMap = new Map(variants.map((v) => [v.id, v]));
  const selectedDrafts = drafts.filter((d) => d.selected && variantMap.has(d.variantId));

  if (selectedDrafts.length === 0) {
    return {
      valid: false,
      lines: [],
      error: 'অন্তত একটি ভ্যারিয়েন্ট নির্বাচন করুন।',
      variantErrors: {},
    };
  }

  const lines: ValidatedVariantRestockLine[] = [];
  const variantErrors: Record<string, string> = {};

  for (const draft of selectedDrafts) {
    const v = variantMap.get(draft.variantId)!;
    const check = validateRestockQuantityInput(draft.quantityInput);
    if (!check.valid || check.quantity === undefined) {
      variantErrors[draft.variantId] = check.error || 'অবৈধ পরিমাণ';
    } else {
      lines.push({ variant: v, quantity: check.quantity });
    }
  }

  if (Object.keys(variantErrors).length > 0) {
    const firstErr = Object.values(variantErrors)[0];
    return {
      valid: false,
      lines: [],
      error: firstErr,
      variantErrors,
    };
  }

  return { valid: true, lines, variantErrors: {} };
}

export function createInitialRestockDrafts(product: Product): VariantRestockDraft[] {
  const active = getActiveVariants(product);
  const threshold = resolveProductReorderThreshold(product);
  const anyLowOrZero = active.some(
    (v) => getVariantAvailableStock(v) <= resolveVariantReorderThreshold(threshold, v)
  );
  return active.map((v, idx) => {
    const vAvail = getVariantAvailableStock(v);
    const vThresh = resolveVariantReorderThreshold(threshold, v);
    const shouldSelect = active.length === 1 || (anyLowOrZero ? vAvail <= vThresh : idx === 0);
    return {
      variantId: v.id,
      selected: shouldSelect,
      quantityInput: '',
    };
  });
}

/**
 * Builds the exact StockOperationTransactionInput payload expected by executeStockOperationTransaction().
 */
export function buildRestockTransactionInput(params: {
  product: Product;
  variant: Variant;
  quantity: number;
  userId: string;
  userName: string;
  note?: string;
}): StockOperationTransactionInput {
  return {
    productId: params.product.id,
    variantId: params.variant.id,
    action: 'in',
    quantity: params.quantity,
    userId: params.userId || '',
    userName: params.userName || 'Operator',
    outReason: 'Sale',
    adjustNote: '',
    refNo: String(params.note || '').trim(),
    supplierName: '',
    costPrice: resolveVariantCostPrice(params.product, params.variant),
    updateCostPrice: false,
  };
}

export function formatStockOpErrorBn(err: unknown): string {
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
  if (!combined) return 'স্টক যোগ করা যায়নি।';
  if (/permission|insufficient/i.test(combined)) {
    return 'আপনার স্টক যোগ করার অনুমতি নেই।';
  }
  if (/network|offline|unavailable/i.test(combined)) {
    return 'নেটওয়ার্ক সমস্যার কারণে স্টক আপডেট হয়নি। আবার চেষ্টা করুন।';
  }
  return msg || 'স্টক যোগ করা যায়নি।';
}

export async function runSequentialRestockTransactions(params: {
  product: Product;
  lines: ReadonlyArray<ValidatedVariantRestockLine>;
  userId: string;
  userName: string;
  note?: string;
  executor: (input: StockOperationTransactionInput) => Promise<StockOperationTransactionResult>;
  onProgress?: (completed: number, total: number) => void;
}): Promise<SequentialRestockResult> {
  let latestProduct: Product | null = null;
  const succeededVariantIds: string[] = [];
  const failedLines: Array<{ variantId: string; label: string; error: string }> = [];
  let totalUnitsAdded = 0;
  const total = params.lines.length;

  for (let i = 0; i < total; i += 1) {
    const line = params.lines[i];
    params.onProgress?.(i, total);
    try {
      const payload = buildRestockTransactionInput({
        product: latestProduct || params.product,
        variant: line.variant,
        quantity: line.quantity,
        userId: params.userId,
        userName: params.userName,
        note: params.note,
      });
      const res = await params.executor(payload);
      latestProduct = res.updatedProduct;
      succeededVariantIds.push(line.variant.id);
      totalUnitsAdded += line.quantity;
    } catch (err: unknown) {
      failedLines.push({
        variantId: line.variant.id,
        label: formatVariantLabel(line.variant),
        error: formatStockOpErrorBn(err),
      });
    }
    params.onProgress?.(i + 1, total);
  }

  return {
    latestProduct,
    succeededVariantIds,
    failedLines,
    totalUnitsAdded,
  };
}

/**
 * Formats filtered Out-of-Stock / Low-Stock list into clean line-by-line WhatsApp/clipboard text.
 */
export function formatReorderListClipboardText(
  products: ReadonlyArray<Product>,
  activeTab: OutOfStockTab
): string {
  if (!products || products.length === 0) return '';
  const dateStr = getDhakaIsoDate();
  const title =
    activeTab === 'out_of_stock'
      ? `📦 *রিঅর্ডার তালিকা — স্টক শেষ (${products.length}টি পণ্য)*`
      : `⚠️ *রিঅর্ডার তালিকা — কম স্টক (${products.length}টি পণ্য)*`;

  const blocks = products.map((product, index) => {
    const threshold = resolveProductReorderThreshold(product);
    const totalAvail = getProductAvailableStock(product);
    const variants = getActiveVariants(product);
    const headerLine = `${index + 1}. *${product.name || 'Unnamed Product'}* (${product.sku || 'No SKU'}) — মোট: ${totalAvail} পিস${
      activeTab === 'low_stock' ? ` / ন্যূনতম ${threshold}` : ''
    }`;

    if (variants.length === 0) {
      return headerLine;
    }

    const relevantVariants =
      variants.length === 1
        ? variants
        : variants.filter((v) => {
            const avail = getVariantAvailableStock(v);
            const vThresh = resolveVariantReorderThreshold(threshold, v);
            return activeTab === 'out_of_stock' ? avail <= 0 : avail <= vThresh;
          });
    const listToShow = relevantVariants.length > 0 ? relevantVariants : variants;

    const variantLines = listToShow.map((v, vIdx) => {
      const vSku = v.variantSku || (product.sku ? resolveVariantSkuFallback(product.sku, vIdx) : '');
      const avail = getVariantAvailableStock(v);
      const reserved = Math.max(0, Number(v.reservedQty) || 0);
      const resNote = reserved > 0 ? ` (রিজার্ভ: ${reserved})` : '';
      return `   • ${formatVariantLabel(v)}${vSku ? ` [${vSku}]` : ''}: ${avail} পিস${resNote}`;
    });

    return [headerLine, ...variantLines].join('\n');
  });

  return [title, `তারিখ: ${dateStr}`, '', ...blocks].join('\n');
}

/**
 * Exports filtered list to Excel (.xlsx) using lazy import('xlsx') and zero Firestore reads.
 * Cost price columns are ONLY included when `options.includeCost` is strictly true.
 */
export async function exportOutOfStockToExcel(
  products: ReadonlyArray<Product>,
  options: { includeCost: boolean; activeTab: OutOfStockTab }
): Promise<void> {
  const includeCost = Boolean(options.includeCost);
  const XLSX = await import('xlsx');

  const productRows = products.map((p) => {
    const avail = getProductAvailableStock(p);
    const threshold = resolveProductReorderThreshold(p);
    const sellRange = getProductSellingPriceRange(p);
    const costRange = getProductCostPriceRange(p);
    const row: Record<string, string | number> = {
      SKU: p.sku || '',
      'পণ্যের নাম': p.name || '',
      'সাব-ব্র্যান্ড': String(p.subBrand || p.subBrandId || 'N/A').toUpperCase(),
      ব্র্যান্ড: p.brand || '',
      ক্যাটাগরি: buildCategoryPathLabel(p) || p.category || '',
      'উপলব্ধ স্টক': avail,
      'সর্বনিম্ন সীমা (Threshold)': threshold,
      'রিজার্ভ স্টক': Math.max(0, Number(p.reservedQty) || 0),
    };
    if (includeCost) {
      row['ক্রয়মূল্য (৳)'] = formatPriceRange(costRange);
    }
    row['বিক্রয়মূল্য (৳)'] = formatPriceRange(sellRange);
    return row;
  });

  const variantRows = products.flatMap((p) => {
    const threshold = resolveProductReorderThreshold(p);
    return getActiveVariants(p).map((v, idx) => {
      const avail = getVariantAvailableStock(v);
      const row: Record<string, string | number> = {
        'Product SKU': p.sku || '',
        'পণ্যের নাম': p.name || '',
        ভ্যারিয়েন্ট: formatVariantLabel(v),
        'Variant SKU':
          v.variantSku || (p.sku ? resolveVariantSkuFallback(p.sku, idx) : `SKU-V${idx + 1}`),
        'উপলব্ধ স্টক': avail,
        'সর্বনিম্ন সীমা': resolveVariantReorderThreshold(threshold, v),
      };
      if (includeCost) {
        row['ক্রয়মূল্য (৳)'] = resolveVariantCostPrice(p, v);
      }
      row['বিক্রয়মূল্য (৳)'] = resolveVariantSellingPrice(p, v);
      return row;
    });
  });

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(productRows), 'Reorder Products');
  if (variantRows.length > 0) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(variantRows), 'Variants');
  }
  const dateStr = getDhakaIsoDate();
  const prefix = options.activeTab === 'out_of_stock' ? 'out-of-stock' : 'low-stock';
  XLSX.writeFile(workbook, `${prefix}-reorder-${dateStr}.xlsx`);
}
