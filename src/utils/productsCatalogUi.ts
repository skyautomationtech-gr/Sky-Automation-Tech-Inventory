import type { Product, SubBrand, CompanySettings } from '../types';
import {
  formatVariantLabel,
  getActiveVariants,
  getProductAvailableStock,
  getVariantAvailableStock,
  isProductOrAnyVariantLowStock,
  isVariantActive,
  resolveVariantCostPrice,
  resolveVariantReorderThreshold,
  resolveVariantSellingPrice,
  resolveVariantSkuFallback,
} from './productVariants';
import { getVariantImageUrl } from './productImageHelpers';
import { formatBrandBadgeMeta } from './subBrands';

export type CatalogStockFilter = 'all' | 'instock' | 'lowstock' | 'out';
export type CatalogSortField = 'name' | 'stock' | 'price';
export type CatalogSortOrder = 'asc' | 'desc';
export type ProductStockTone = 'instock' | 'lowstock' | 'out' | 'pending';

export interface ProductStockVisual {
  tone: ProductStockTone;
  railClass: string;
  leftBorderClass: string;
  chipClass: string;
  chipLabel: string;
  availQty: number;
  totalQty: number;
  reservedQty: number;
  isLow: boolean;
}

/**
 * Maps a product's existing stock & approval/deletion state to Transactions-style rail & chip tokens.
 */
export function getProductStockVisual(product: Partial<Product>): ProductStockVisual {
  const activeVars = getActiveVariants(product as Product);
  const totalQty = activeVars.reduce((sum, v) => sum + (Number(v.stock) || 0), 0);
  const reservedQty = Number(product.reservedQty) || 0;
  const availQty = getProductAvailableStock(product as Product);
  const isLow = isProductOrAnyVariantLowStock(product as Product);

  const isNonStandardState =
    product.status !== 'approved' ||
    Boolean(product.archived) ||
    product.deletionStatus === 'pending_approval';

  const chipLabel =
    reservedQty > 0 ? `${availQty} avail` : `${totalQty} pcs`;

  if (isNonStandardState) {
    return {
      tone: 'pending',
      railClass: 'bg-slate-400',
      leftBorderClass: 'border-l-slate-400',
      chipClass:
        'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border-[var(--color-border-primary)]',
      chipLabel: product.deletionStatus === 'pending_approval' ? 'Deletion Pending' : chipLabel,
      availQty,
      totalQty,
      reservedQty,
      isLow,
    };
  }

  if (availQty <= 0) {
    return {
      tone: 'out',
      railClass: 'bg-rose-400',
      leftBorderClass: 'border-l-rose-400',
      chipClass:
        'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]',
      chipLabel,
      availQty,
      totalQty,
      reservedQty,
      isLow,
    };
  }

  if (isLow) {
    return {
      tone: 'lowstock',
      railClass: 'bg-amber-400',
      leftBorderClass: 'border-l-amber-400',
      chipClass:
        'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]',
      chipLabel,
      availQty,
      totalQty,
      reservedQty,
      isLow,
    };
  }

  return {
    tone: 'instock',
    railClass: 'bg-emerald-400',
    leftBorderClass: 'border-l-emerald-400',
    chipClass:
      'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]',
    chipLabel,
    availQty,
    totalQty,
    reservedQty,
    isLow,
  };
}

export interface CatalogSummaryMetrics {
  totalProducts: number;
  totalUnits: number;
  lowStockCount: number;
  outOfStockCount: number;
  totalCostValue: number;
  totalSellingValue: number;
}

/**
 * Computes summary tiles strictly from already-loaded filtered products (zero Firestore reads).
 */
export function computeCatalogSummary(items: Product[]): CatalogSummaryMetrics {
  let totalUnits = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;
  let totalCostValue = 0;
  let totalSellingValue = 0;

  for (const product of items) {
    if (!product) continue;
    const activeVars = getActiveVariants(product);
    for (const v of activeVars) {
      const qty = Math.max(0, Number(v.stock) || 0);
      totalUnits += qty;
      totalCostValue += qty * Math.max(0, Number(resolveVariantCostPrice(product, v)) || 0);
      totalSellingValue += qty * Math.max(0, Number(resolveVariantSellingPrice(product, v)) || 0);
    }

    const availQty = getProductAvailableStock(product);
    if (availQty <= 0) {
      outOfStockCount += 1;
    } else if (isProductOrAnyVariantLowStock(product)) {
      lowStockCount += 1;
    }
  }

  return {
    totalProducts: items.length,
    totalUnits,
    lowStockCount,
    outOfStockCount,
    totalCostValue,
    totalSellingValue,
  };
}

export interface QuickStockCounts {
  all: number;
  instock: number;
  lowstock: number;
  out: number;
}

/**
 * Computes segmented chip counts strictly from in-memory catalog products.
 */
export function computeQuickStockCounts(items: Product[]): QuickStockCounts {
  let all = 0;
  let instock = 0;
  let lowstock = 0;
  let out = 0;

  for (const product of items) {
    if (!product || product.archived || product.status !== 'approved') continue;
    all += 1;
    const availQty = getProductAvailableStock(product);
    const isLow = isProductOrAnyVariantLowStock(product);
    if (availQty <= 0) {
      out += 1;
    } else if (isLow) {
      lowstock += 1;
    } else {
      instock += 1;
    }
  }

  return { all, instock, lowstock, out };
}

/**
 * Returns the leaf segment of a category path (e.g. "Audio > Earbuds > TWS" -> "TWS").
 */
export function getLastCategorySegment(rawPath?: string | null): string {
  const clean = String(rawPath || '').trim();
  if (!clean) return '';
  const parts = clean
    .split(/\s*[>/›]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : clean;
}

export type ActiveCatalogFilterChipKey =
  | 'search'
  | 'category'
  | 'brand'
  | 'subBrand'
  | 'stockStatus';

export interface ActiveCatalogFilterChip {
  key: ActiveCatalogFilterChipKey;
  label: string;
  isGold?: boolean;
}

const STOCK_FILTER_LABELS_BN: Record<Exclude<CatalogStockFilter, 'all'>, string> = {
  instock: 'স্টকে',
  lowstock: 'কম স্টক',
  out: 'স্টক-শেষ',
};

export function getActiveCatalogFilterChips(params: {
  search: string;
  filterCategory: string;
  filterBrand: string;
  filterSubBrand: string;
  filterStockStatus: CatalogStockFilter;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
}): ActiveCatalogFilterChip[] {
  const chips: ActiveCatalogFilterChip[] = [];

  if (params.filterStockStatus !== 'all') {
    chips.push({
      key: 'stockStatus',
      label: `স্টক: ${STOCK_FILTER_LABELS_BN[params.filterStockStatus]}`,
    });
  }
  if (params.filterCategory) {
    chips.push({
      key: 'category',
      label: `ক্যাটেগরি: ${getLastCategorySegment(params.filterCategory)}`,
      isGold: true,
    });
  }
  if (params.filterBrand) {
    chips.push({
      key: 'brand',
      label: `ব্র্যান্ড: ${params.filterBrand}`,
    });
  }
  if (params.filterSubBrand) {
    let subLabel = params.filterSubBrand;
    if (params.filterSubBrand === 'NEEDS_ASSIGNMENT') {
      subLabel = 'Needs Assignment';
    } else if (params.filterSubBrand === 'LEGACY_SAT') {
      subLabel = 'Legacy (SAT)';
    } else {
      const meta = formatBrandBadgeMeta(
        params.filterSubBrand,
        params.subBrands,
        params.companySettings
      );
      subLabel = meta.shortLabel || params.filterSubBrand;
    }
    chips.push({
      key: 'subBrand',
      label: `সাব-ব্র্যান্ড: ${subLabel}`,
    });
  }
  if (params.search.trim()) {
    chips.push({
      key: 'search',
      label: `সার্চ: "${params.search.trim()}"`,
    });
  }

  return chips;
}

export interface CatalogSortOption {
  field: CatalogSortField;
  order: CatalogSortOrder;
  label: string;
}

export const CATALOG_SORT_OPTIONS: CatalogSortOption[] = [
  { field: 'name', order: 'asc', label: 'নাম (A → Z)' },
  { field: 'name', order: 'desc', label: 'নাম (Z → A)' },
  { field: 'stock', order: 'asc', label: 'স্টক (কম → বেশি)' },
  { field: 'stock', order: 'desc', label: 'স্টক (বেশি → কম)' },
  { field: 'price', order: 'asc', label: 'মূল্য (কম → বেশি)' },
  { field: 'price', order: 'desc', label: 'মূল্য (বেশি → কম)' },
];

export function getCatalogSortLabel(
  sortBy: CatalogSortField,
  sortOrder: CatalogSortOrder
): string {
  const match = CATALOG_SORT_OPTIONS.find(
    (opt) => opt.field === sortBy && opt.order === sortOrder
  );
  return match ? match.label : 'নাম (A → Z)';
}

export interface InlineVariantRow {
  id: string;
  label: string;
  sku: string;
  thumbUrl: string;
  stock: number;
  reservedQty: number;
  availQty: number;
  sellingPrice: number;
  costPrice: number | null;
  reorderThreshold: number;
  status: 'active' | 'low' | 'out' | 'inactive';
  statusLabel: string;
}

/**
 * Extracts inline expandable variant rows strictly from in-memory product data.
 */
export function getProductVariantRows(
  product: Product,
  canViewCost: boolean
): InlineVariantRow[] {
  const variants = Array.isArray(product.variants) ? product.variants : [];
  return variants.map((v, idx) => {
    const active = isVariantActive(v);
    const stock = Math.max(0, Number(v.stock) || 0);
    const reservedQty = Math.max(0, Number(v.reservedQty) || 0);
    const availQty = getVariantAvailableStock(v);
    const reorderThreshold = resolveVariantReorderThreshold(product.reorderThreshold, v);
    const sellingPrice = resolveVariantSellingPrice(product, v);
    const costPrice = canViewCost ? resolveVariantCostPrice(product, v) : null;

    let status: InlineVariantRow['status'] = 'active';
    let statusLabel = 'স্টকে';
    if (!active) {
      status = 'inactive';
      statusLabel = 'নিষ্ক্রিয়';
    } else if (availQty <= 0) {
      status = 'out';
      statusLabel = 'স্টক-শেষ';
    } else if (availQty <= reorderThreshold) {
      status = 'low';
      statusLabel = 'কম স্টক';
    }

    return {
      id: v.id || `${product.id}-v-${idx}`,
      label: formatVariantLabel(v),
      sku: v.variantSku || resolveVariantSkuFallback(product.sku || 'SKU', idx),
      thumbUrl: getVariantImageUrl(v, product),
      stock,
      reservedQty,
      availQty,
      sellingPrice,
      costPrice,
      reorderThreshold,
      status,
      statusLabel,
    };
  });
}

export function formatBDTPlain(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `৳${safe.toLocaleString('en-US')}`;
}
