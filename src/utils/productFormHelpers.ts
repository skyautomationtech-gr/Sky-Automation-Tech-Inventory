import { validateViewerPrices, parseOptionalPrice } from './staffCatalog';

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

export interface ViewerPriceFeedback {
  valid: boolean;
  firstPrice: number | null;
  lastPrice: number | null;
  firstPriceError?: string;
  lastPriceError?: string;
  /** Non-blocking warning when Last Price < Purchase Price */
  belowCostWarning: boolean;
  belowCostMessage?: string;
  /** Live profit margin % against Purchase Price (null when hidden or unset) */
  firstPriceMargin: number | null;
  lastPriceMargin: number | null;
}

/**
 * Computes inline validation errors (blocking), below-cost warning (non-blocking),
 * and live margin percentages for the Viewer (Mobile Sales) Pricing card.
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
      ? 'ক্রয়মূল্যের নিচে বিক্রি হবে — নিশ্চিত?'
      : undefined,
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
