import { validateViewerPrices, parseOptionalPrice } from './staffCatalog';
import { roundMoney2 } from '../finance/format';
import type { Variant } from '../types';

export interface CleanCategoryPathInput {
  mainCategory?: string | null;
  subCategory?: string | null;
  childCategory?: string | null;
  category?: string | null;
}

/**
 * Strips any misleading parenthetical "(or ...)" alternatives for display in
 * the Step 5 Review summary without modifying stored category records.
 */
export function cleanCategorySegmentForDisplay(raw?: string | null): string {
  return String(raw || '')
    .replace(/\s*\(or\s+[^)]*\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Builds the Review Category Path strictly as "Main › Sub › Child", omitting empty segments.
 */
export function formatReviewCategoryPath(input: CleanCategoryPathInput): string {
  const parts = [
    input.mainCategory || input.category || '',
    input.subCategory || '',
    input.childCategory || '',
  ]
    .map(cleanCategorySegmentForDisplay)
    .filter(Boolean);

  return parts.length > 0 ? parts.join(' › ') : 'Uncategorized';
}

export interface ProductDerivedPrices {
  sellingPrice: number;
  costPrice: number;
  minSell: number;
  maxSell: number;
  minCost: number;
  maxCost: number;
  activeCount: number;
  sellSummaryLabel: string;
  costSummaryLabel: string;
}

function formatTakaSimple(amount: number): string {
  return `৳${amount.toLocaleString('en-US')}`;
}

/**
 * Derives product-level sellingPrice & costPrice strictly as the minimum across active variants.
 * Excludes inactive variants (falls back to all variants only when none are active).
 */
export function computeProductDerivedPrices(
  variants: Partial<Variant>[],
  fallback: { sellingPrice?: number; costPrice?: number } = {}
): ProductDerivedPrices {
  const active = variants.filter((v) => v && !v.inactive);
  const pool = active.length > 0 ? active : variants.filter(Boolean);

  const sellVals = pool
    .map((v) => Number(v.sellingPrice ?? fallback.sellingPrice ?? 0))
    .filter((n) => Number.isFinite(n) && n >= 0);
  const costVals = pool
    .map((v) => Number(v.costPrice ?? fallback.costPrice ?? 0))
    .filter((n) => Number.isFinite(n) && n >= 0);

  const minSell = sellVals.length > 0 ? Math.min(...sellVals) : Math.max(0, Number(fallback.sellingPrice) || 0);
  const maxSell = sellVals.length > 0 ? Math.max(...sellVals) : minSell;
  const minCost = costVals.length > 0 ? Math.min(...costVals) : Math.max(0, Number(fallback.costPrice) || 0);
  const maxCost = costVals.length > 0 ? Math.max(...costVals) : minCost;

  const sellSummaryLabel =
    minSell === maxSell
      ? formatTakaSimple(minSell)
      : `${formatTakaSimple(minSell)} – ${formatTakaSimple(maxSell)}`;
  const costSummaryLabel =
    minCost === maxCost
      ? formatTakaSimple(minCost)
      : `${formatTakaSimple(minCost)} – ${formatTakaSimple(maxCost)}`;

  return {
    sellingPrice: minSell,
    costPrice: minCost,
    minSell,
    maxSell,
    minCost,
    maxCost,
    activeCount: active.length,
    sellSummaryLabel,
    costSummaryLabel,
  };
}

/**
 * Computes Last Price from Selling Price minus a percentage discount using roundMoney2.
 */
export function computeQuickLastPrice(
  sellingPriceRaw: unknown,
  discountPercent: number
): number | null {
  const sell = parseOptionalPrice(sellingPriceRaw);
  if (sell === null || Number.isNaN(sell) || sell <= 0) return null;
  if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100) return null;
  return roundMoney2(sell * (1 - discountPercent / 100));
}

export interface ViewerPriceFeedback {
  valid: boolean;
  firstPrice: number | null;
  lastPrice: number | null;
  firstPriceError?: string;
  lastPriceError?: string;
  /** Non-blocking warning when Last Price < Purchase Price */
  belowCostWarning: boolean;
  belowCostMessage?: string;
  /** Live profit amount & margin % against Purchase Price (null when hidden or unset) */
  lastPriceProfit: number | null;
  firstPriceMargin: number | null;
  lastPriceMargin: number | null;
}

/**
 * Computes inline validation errors (blocking), below-cost warning (non-blocking),
 * and live profit/margin for the Viewer (Mobile Sales) Pricing card.
 */
export function computeViewerPriceFeedback(params: {
  firstPriceRaw: unknown;
  lastPriceRaw: unknown;
  costPriceRaw: unknown;
  hideCostFields: boolean;
}): ViewerPriceFeedback {
  const validation = validateViewerPrices(params.firstPriceRaw, params.lastPriceRaw);
  const parsedCost = parseOptionalPrice(params.costPriceRaw);
  const hasValidCost =
    !params.hideCostFields &&
    parsedCost !== null &&
    Number.isFinite(parsedCost) &&
    parsedCost >= 0;

  const belowCostWarning =
    hasValidCost &&
    parsedCost > 0 &&
    !validation.lastPriceError &&
    validation.lastPrice !== null &&
    validation.lastPrice < parsedCost;

  const lastPriceProfit =
    hasValidCost &&
    !validation.lastPriceError &&
    validation.lastPrice !== null
      ? roundMoney2(validation.lastPrice - parsedCost)
      : null;

  const firstPriceMargin =
    hasValidCost &&
    !validation.firstPriceError &&
    validation.firstPrice !== null &&
    validation.firstPrice > 0
      ? Math.round(((validation.firstPrice - parsedCost) / validation.firstPrice) * 100)
      : null;

  const lastPriceMargin =
    hasValidCost &&
    !validation.lastPriceError &&
    validation.lastPrice !== null &&
    validation.lastPrice > 0
      ? Math.round(((validation.lastPrice - parsedCost) / validation.lastPrice) * 100)
      : null;

  return {
    valid: validation.valid,
    firstPrice: validation.firstPrice,
    lastPrice: validation.lastPrice,
    firstPriceError: validation.firstPriceError,
    lastPriceError: validation.lastPriceError,
    belowCostWarning,
    belowCostMessage: belowCostWarning
      ? 'ক্রয়মূল্যের নিচে — লোকসান হবে'
      : undefined,
    lastPriceProfit,
    firstPriceMargin,
    lastPriceMargin,
  };
}

const ORDERED_FIELD_KEYS = [
  'name',
  'subBrand',
  'sku',
  'mainCategory',
  'brand',
  'subCategory',
  'childCategory',
  'costPrice',
  'sellingPrice',
  'firstPrice',
  'lastPrice',
  'reorderThreshold',
  'variants',
];

/**
 * Returns the first error key in visual reading order for scroll-to-error + shake feedback.
 */
export function getFirstInvalidFieldKey(errors: Record<string, string>): string | null {
  const activeKeys = Object.keys(errors).filter((k) => Boolean(errors[k]));
  if (activeKeys.length === 0) return null;
  for (const preferred of ORDERED_FIELD_KEYS) {
    if (activeKeys.includes(preferred)) return preferred;
  }
  return activeKeys[0];
}
