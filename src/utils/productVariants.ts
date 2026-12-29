import {
  CompanySettings,
  Product,
  RolePermissionsMap,
  SubBrand,
  UserProfile,
  Variant,
} from '../types';
import { hasPermission } from '../preOrders/constants';
import {
  getSellingSubBrands,
  isLegacySatCode,
  normalizeSubBrandCode,
  resolveSubBrandMeta,
} from './subBrands';

export const MAX_VARIANTS_PER_PRODUCT = 100;
export const NEW_PRODUCT_SKU_REGEX = /^[A-Z][0-9]{5}$/;
export const MANUAL_NEW_PRODUCT_SKU_REGEX = /^[A-Z0-9]{6}$/;
export const MANUAL_NEW_SKU_ERROR_MESSAGE = 'SKU ঠিক ৬ অক্ষরের হতে হবে (যেমন G00001)';

export function isNewFormatProductSku(sku?: string | null): boolean {
  const clean = String(sku || '').trim().toUpperCase();
  return NEW_PRODUCT_SKU_REGEX.test(clean);
}

/**
 * Converts a 0-based variant index to an alphabetical suffix:
 * 0 -> A, 1 -> B, ..., 25 -> Z, 26 -> AA, 27 -> AB, ...
 */
export function indexToVariantAlphaSuffix(index: number): string {
  let n = Math.max(0, Math.floor(Number(index) || 0));
  let suffix = '';
  do {
    suffix = String.fromCharCode(65 + (n % 26)) + suffix;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return suffix;
}

/**
 * Shared fallback/placeholder generator for Variant SKU:
 * - New 6-char product SKU (`^[A-Z][0-9]{5}$`): `${baseSku}${A..Z, AA..}` (e.g. G00001A)
 * - Legacy product SKU: `${baseSku}-V${index + 1}` (unchanged)
 */
export function resolveVariantSkuFallback(
  productSku?: string | null,
  index: number = 0
): string {
  const baseSku = String(productSku || 'SKU').trim().toUpperCase() || 'SKU';
  const safeIndex = Math.max(0, Math.floor(Number(index) || 0));
  if (isNewFormatProductSku(baseSku)) {
    return `${baseSku}${indexToVariantAlphaSuffix(safeIndex)}`;
  }
  return `${baseSku}-V${safeIndex + 1}`;
}

/**
 * Returns the saved `variant.variantSku` if present (never mutating existing saved SKUs),
 * falling back to `resolveVariantSkuFallback` only when missing/blank.
 */
export function getVariantDisplaySku(
  productSku: string | undefined | null,
  variant: Pick<Variant, 'variantSku'> | undefined | null,
  index: number = 0
): string {
  const existing = (variant?.variantSku || '').trim().toUpperCase();
  if (existing) return existing;
  return resolveVariantSkuFallback(productSku, index);
}

export function formatNewProductSku(letter: string, seq: number): string {
  const cleanLetter = (letter || 'G').trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 1) || 'G';
  const safeSeq = Math.max(1, Math.min(99999, Math.floor(Number(seq) || 1)));
  return `${cleanLetter}${String(safeSeq).padStart(5, '0')}`;
}

export function parseNewProductSkuSeq(
  sku?: string | null,
  expectedLetter?: string
): number | null {
  const clean = String(sku || '').trim().toUpperCase();
  if (!NEW_PRODUCT_SKU_REGEX.test(clean)) return null;
  if (expectedLetter && clean[0] !== expectedLetter.trim().toUpperCase()) return null;
  const num = Number(clean.slice(1));
  return Number.isFinite(num) && num >= 0 ? num : null;
}

/**
 * Resolves a unique single uppercase letter [A-Z] for a selling sub-brand:
 * - GZ -> 'G', RTX -> 'R'
 * - Any other sub-brand gets the first unused uppercase letter from its `skuPrefix` / `shortCode` / `name`
 */
export function resolveSubBrandSkuLetter(
  subBrandCode?: string | null,
  subBrands?: SubBrand[] | null,
  companySettings?: CompanySettings | null
): string {
  const meta = resolveSubBrandMeta(subBrandCode, subBrands, companySettings);
  const rawCode = normalizeSubBrandCode(subBrandCode);
  const targetCode = meta?.shortCode?.toUpperCase() || (rawCode && !isLegacySatCode(rawCode) ? rawCode : 'GZ');

  if (targetCode === 'GZ' || targetCode === 'GADGETZU') return 'G';
  if (targetCode === 'RTX' || targetCode === 'RTXGADGET') return 'R';

  const usedLetters = new Set<string>(['G', 'R']);
  const assigned = new Map<string, string>([
    ['GZ', 'G'],
    ['RTX', 'R'],
  ]);

  const pickUnusedLetter = (sources: string[]): string => {
    for (const src of sources) {
      const letters = src.toUpperCase().replace(/[^A-Z]/g, '');
      for (const ch of letters) {
        if (!usedLetters.has(ch)) {
          return ch;
        }
      }
    }
    for (let code = 65; code <= 90; code += 1) {
      const ch = String.fromCharCode(code);
      if (!usedLetters.has(ch)) return ch;
    }
    return 'P';
  };

  const sellingList = getSellingSubBrands(subBrands, {
    includeInactive: true,
    companySettings,
  });

  for (const sb of sellingList) {
    const sbCode = (sb.shortCode || sb.id || '').trim().toUpperCase();
    if (!sbCode || sbCode === 'GZ' || sbCode === 'RTX' || isLegacySatCode(sbCode)) continue;
    const chosen = pickUnusedLetter([sb.skuPrefix || '', sbCode, sb.name || '']);
    assigned.set(sbCode, chosen);
    usedLetters.add(chosen);
  }

  if (assigned.has(targetCode)) {
    return assigned.get(targetCode)!;
  }
  return pickUnusedLetter([meta?.skuPrefix || '', targetCode, meta?.name || '']);
}

export function getLocalMaxNewSkuSeq(
  letter: string,
  products: Array<Pick<Product, 'sku'>> = []
): number {
  const cleanLetter = (letter || '').trim().toUpperCase();
  if (!cleanLetter) return 0;
  let maxSeq = 0;
  for (const p of products) {
    const seq = parseNewProductSkuSeq(p?.sku, cleanLetter);
    if (seq !== null && seq > maxSeq) {
      maxSeq = seq;
    }
  }
  return maxSeq;
}

interface SkuSessionCacheEntry {
  dbQueried: boolean;
  maxSeq: number;
}

const sessionSkuCache = new Map<string, SkuSessionCacheEntry>();

export function getSessionSkuCacheEntry(letter: string): SkuSessionCacheEntry {
  const cleanLetter = (letter || 'G').trim().toUpperCase();
  return sessionSkuCache.get(cleanLetter) || { dbQueried: false, maxSeq: 0 };
}

export function markSessionSkuDbMax(letter: string, maxSeq: number): void {
  const cleanLetter = (letter || 'G').trim().toUpperCase();
  const prev = sessionSkuCache.get(cleanLetter);
  const safeSeq = Math.max(prev?.maxSeq ?? 0, Math.max(0, Math.floor(Number(maxSeq) || 0)));
  sessionSkuCache.set(cleanLetter, {
    dbQueried: true,
    maxSeq: safeSeq,
  });
}

export function recordSavedNewProductSku(sku?: string | null): void {
  const clean = String(sku || '').trim().toUpperCase();
  const seq = parseNewProductSkuSeq(clean);
  if (seq === null) return;
  const letter = clean[0];
  const prev = sessionSkuCache.get(letter);
  sessionSkuCache.set(letter, {
    dbQueried: prev?.dbQueried ?? false,
    maxSeq: Math.max(prev?.maxSeq ?? 0, seq),
  });
}

export function resetSkuSequenceCacheForTests(): void {
  sessionSkuCache.clear();
}

export function computeNextSkuNumberFromSources(params: {
  letter: string;
  dbOrSessionMax?: number;
  localProducts?: Array<Pick<Product, 'sku'>>;
  offset?: number;
}): { sku: string; letter: string; seq: number } {
  const cleanLetter = (params.letter || 'G').trim().toUpperCase().slice(0, 1) || 'G';
  const dbMax = Math.max(0, Math.floor(Number(params.dbOrSessionMax) || 0));
  const localMax = getLocalMaxNewSkuSeq(cleanLetter, params.localProducts || []);
  const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
  const seq = Math.max(dbMax, localMax) + 1 + offset;
  return {
    sku: formatNewProductSku(cleanLetter, seq),
    letter: cleanLetter,
    seq,
  };
}

export function normalizeAttributeName(value?: string | null): string {
  return (value || '').trim().replace(/\s+/g, ' ');
}

export function normalizeAttributeCompareKey(value?: string | null): string {
  return normalizeAttributeName(value).toLowerCase();
}

export function buildVariantUniquenessKey(variant: {
  color?: string | null;
  model?: string | null;
  variantNote?: string | null;
}): string {
  const c = normalizeAttributeCompareKey(variant.color);
  const m = normalizeAttributeCompareKey(variant.model);
  const n = normalizeAttributeCompareKey(variant.variantNote);
  return `${c}::${m}::${n}`;
}

export function formatVariantLabel(
  variant: Pick<Variant, 'color' | 'model' | 'variantNote'> | undefined | null
): string {
  if (!variant || typeof variant !== 'object') return 'Standard';
  const color = String(variant.color ?? '').trim() || 'Default';
  const model = String(variant.model ?? '').trim() || 'Standard';
  const base = `${color} - ${model}`;
  const note = String(variant.variantNote ?? '').trim();
  return note ? `${base} (${note})` : base;
}

export function isVariantActive(variant: Partial<Variant> | undefined | null): boolean {
  return Boolean(variant && typeof variant === 'object' && !variant.inactive);
}

export function getSafeVariants(
  product: Pick<Product, 'variants'> | undefined | null
): Variant[] {
  if (!product || !Array.isArray(product.variants)) return [];
  return product.variants.filter((v): v is Variant => Boolean(v && typeof v === 'object'));
}

export function getActiveVariants(product: Pick<Product, 'variants'> | undefined | null): Variant[] {
  const list = getSafeVariants(product);
  const active = list.filter((v) => !v.inactive);
  return active.length > 0 ? active : list;
}

/**
 * Resolves the effective selling price for a variant.
 * Legacy variants (no sellingPrice or sameAsProductPrice !== false) dynamically inherit product.sellingPrice.
 */
export function resolveVariantSellingPrice(
  product: Pick<Product, 'sellingPrice'> | number | undefined | null,
  variant?: Pick<Variant, 'sellingPrice' | 'sameAsProductPrice'> | null
): number {
  const productPrice =
    typeof product === 'number'
      ? Number(product || 0)
      : Number(product?.sellingPrice || 0);
  if (!variant) return Math.max(0, Number.isFinite(productPrice) ? productPrice : 0);
  const inheritsProduct = variant.sameAsProductPrice !== false;
  if (!inheritsProduct && typeof variant.sellingPrice === 'number' && Number.isFinite(variant.sellingPrice)) {
    return Math.max(0, variant.sellingPrice);
  }
  if (
    variant.sameAsProductPrice === undefined &&
    typeof variant.sellingPrice === 'number' &&
    Number.isFinite(variant.sellingPrice) &&
    variant.sellingPrice !== productPrice
  ) {
    return Math.max(0, variant.sellingPrice);
  }
  return Math.max(0, Number.isFinite(productPrice) ? productPrice : 0);
}

/**
 * Resolves the effective purchase/cost price for a variant.
 * Legacy variants (no costPrice or sameAsProductPrice !== false) dynamically inherit product.costPrice.
 */
export function resolveVariantCostPrice(
  product: Pick<Product, 'costPrice'> | number | undefined | null,
  variant?: Pick<Variant, 'costPrice' | 'sameAsProductPrice'> | null
): number {
  const productCost =
    typeof product === 'number'
      ? Number(product || 0)
      : Number(product?.costPrice || 0);
  if (!variant) return Math.max(0, Number.isFinite(productCost) ? productCost : 0);
  const inheritsProduct = variant.sameAsProductPrice !== false;
  if (!inheritsProduct && typeof variant.costPrice === 'number' && Number.isFinite(variant.costPrice)) {
    return Math.max(0, variant.costPrice);
  }
  if (
    variant.sameAsProductPrice === undefined &&
    typeof variant.costPrice === 'number' &&
    Number.isFinite(variant.costPrice) &&
    variant.costPrice !== productCost
  ) {
    return Math.max(0, variant.costPrice);
  }
  return Math.max(0, Number.isFinite(productCost) ? productCost : 0);
}

export function resolveVariantReorderThreshold(
  product: Pick<Product, 'reorderThreshold'> | number | undefined | null,
  variant?: Pick<Variant, 'reorderThreshold'> | null
): number {
  if (
    variant &&
    typeof variant.reorderThreshold === 'number' &&
    Number.isFinite(variant.reorderThreshold) &&
    variant.reorderThreshold >= 0
  ) {
    return variant.reorderThreshold;
  }
  const prodThresh =
    typeof product === 'number'
      ? Number(product ?? 5)
      : Number(product?.reorderThreshold ?? 5);
  return Math.max(0, Number.isFinite(prodThresh) ? prodThresh : 5);
}

export function getProductSellingPriceRange(
  product: Pick<Product, 'sellingPrice' | 'variants'> | undefined | null
): { min: number; max: number; isRange: boolean } {
  if (!product) return { min: 0, max: 0, isRange: false };
  const safeList = getSafeVariants(product);
  const activeVariants = safeList.filter((v) => !v.inactive);
  const list = activeVariants.length > 0 ? activeVariants : safeList;
  if (list.length === 0) {
    const p = Math.max(0, Number(product.sellingPrice) || 0);
    return { min: p, max: p, isRange: false };
  }
  const prices = list.map((v) => resolveVariantSellingPrice(product, v));
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  return { min, max, isRange: min !== max };
}

export function getProductCostPriceRange(
  product: Pick<Product, 'costPrice' | 'variants'> | undefined | null
): { min: number; max: number; isRange: boolean } {
  if (!product) return { min: 0, max: 0, isRange: false };
  const safeList = getSafeVariants(product);
  const activeVariants = safeList.filter((v) => !v.inactive);
  const list = activeVariants.length > 0 ? activeVariants : safeList;
  if (list.length === 0) {
    const c = Math.max(0, Number(product.costPrice) || 0);
    return { min: c, max: c, isRange: false };
  }
  const costs = list.map((v) => resolveVariantCostPrice(product, v));
  const min = Math.min(...costs);
  const max = Math.max(...costs);
  return { min, max, isRange: min !== max };
}

export function formatPriceRange(
  range: { min: number; max: number; isRange: boolean },
  currencySymbol: string = '৳'
): string {
  const minStr = `${currencySymbol}${Number(range.min || 0).toLocaleString()}`;
  if (!range.isRange) return minStr;
  const maxStr = `${currencySymbol}${Number(range.max || 0).toLocaleString()}`;
  return `${minStr} - ${maxStr}`;
}

export function computeVariantProfitMargin(
  sellingPrice: number,
  costPrice: number
): { profit: number; marginPercent: number; isLoss: boolean } {
  const sp = Number(sellingPrice) || 0;
  const cp = Number(costPrice) || 0;
  const profit = sp - cp;
  const marginPercent = sp > 0 ? Math.round((profit / sp) * 100) : 0;
  return {
    profit,
    marginPercent,
    isLoss: sp > 0 && sp < cp,
  };
}

export function generateNextVariantSku(
  productSku: string,
  existingVariants: Array<Pick<Variant, 'variantSku'>> = [],
  explicitIndex?: number
): string {
  const baseSku = (productSku || 'SKU').trim().toUpperCase() || 'SKU';
  const used = new Set(
    existingVariants
      .map((v) => (v.variantSku || '').trim().toUpperCase())
      .filter(Boolean)
  );
  if (isNewFormatProductSku(baseSku)) {
    let idx = Math.max(0, explicitIndex !== undefined ? explicitIndex - 1 : existingVariants.length);
    let candidate = `${baseSku}${indexToVariantAlphaSuffix(idx)}`;
    while (used.has(candidate)) {
      idx += 1;
      candidate = `${baseSku}${indexToVariantAlphaSuffix(idx)}`;
    }
    return candidate;
  }
  let num = Math.max(1, explicitIndex ?? existingVariants.length + 1);
  while (used.has(`${baseSku}-V${num}`)) {
    num += 1;
  }
  return `${baseSku}-V${num}`;
}

export function resolveVariantByOrderItem(
  product: Pick<Product, 'variants'> | undefined | null,
  variantId?: string | null
): Variant | undefined {
  const list = getSafeVariants(product);
  if (list.length === 0) return undefined;
  if (variantId) {
    const exact = list.find((v) => v.id === variantId);
    if (exact) return exact;
  }
  return list.find((v) => !v.inactive) || list[0];
}

export function computeProductInventoryValue(
  product: Pick<Product, 'costPrice' | 'variants' | 'totalStock'> | undefined | null
): number {
  if (!product) return 0;
  const list = getSafeVariants(product);
  if (list.length > 0) {
    return list.reduce((sum, v) => {
      const qty = Math.max(0, Number(v.stock) || 0);
      const unitCost = resolveVariantCostPrice(product, v);
      return sum + qty * unitCost;
    }, 0);
  }
  return Math.max(0, Number(product.totalStock) || 0) * Math.max(0, Number(product.costPrice) || 0);
}

export function isProductOrAnyVariantLowStock(
  product: Pick<Product, 'variants' | 'reorderThreshold' | 'totalStock' | 'reservedQty' | 'archived' | 'status'> | undefined | null
): boolean {
  if (!product || product.archived || product.status === 'pending_review' || product.status === 'rejected') {
    return false;
  }
  const activeVariants = getSafeVariants(product).filter((v) => !v.inactive);
  if (activeVariants.length > 0) {
    return activeVariants.some((v) => {
      const avail = Math.max(0, (Number(v.stock) || 0) - Math.max(0, Number(v.reservedQty) || 0));
      const thresh = resolveVariantReorderThreshold(product, v);
      return avail <= thresh;
    });
  }
  const totalAvail = Math.max(
    0,
    (Number(product.totalStock) || 0) - Math.max(0, Number(product.reservedQty) || 0)
  );
  return totalAvail <= Math.max(0, Number(product.reorderThreshold ?? 5));
}

export function isVariantLowStock(
  product: Pick<Product, 'reorderThreshold'> | undefined | null,
  variant: Pick<Variant, 'stock' | 'reservedQty' | 'reorderThreshold' | 'inactive'> | undefined | null
): boolean {
  if (!variant || variant.inactive) return false;
  const avail = Math.max(0, (Number(variant.stock) || 0) - Math.max(0, Number(variant.reservedQty) || 0));
  const thresh = resolveVariantReorderThreshold(product, variant);
  return avail <= thresh;
}

export function doesProductMatchQuery(
  product: Product,
  rawQuery: string
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (
    String(product.name ?? '').toLowerCase().includes(q) ||
    String(product.sku ?? '').toLowerCase().includes(q) ||
    String(product.brand ?? '').toLowerCase().includes(q) ||
    String(product.category ?? '').toLowerCase().includes(q) ||
    String(product.barcodeValue ?? '').toLowerCase().includes(q)
  ) {
    return true;
  }
  return getSafeVariants(product).some(
    (v) =>
      String(v.color ?? '').toLowerCase().includes(q) ||
      String(v.model ?? '').toLowerCase().includes(q) ||
      String(v.variantNote ?? '').toLowerCase().includes(q) ||
      String(v.variantSku ?? '').toLowerCase().includes(q) ||
      String(v.barcodeValue ?? '').toLowerCase().includes(q)
  );
}

/**
 * Checks whether the current user is permitted to see product purchase/cost price and profit margins.
 * Defaults to false for 'staff' unless explicitly overridden to true, and true for admin/superadmin/manager.
 */
export function canViewProductCost(
  user?: UserProfile | null,
  rolePermissions?: RolePermissionsMap | null
): boolean {
  if (!user) return false;
  return hasPermission(user, rolePermissions, 'viewProductCost');
}

export function getVariantAvailableStock(
  variant: Pick<Variant, 'stock' | 'reservedQty'> | undefined | null
): number {
  if (!variant) return 0;
  return Math.max(0, (Number(variant.stock) || 0) - Math.max(0, Number(variant.reservedQty) || 0));
}

export function getProductAvailableStock(
  product: Pick<Product, 'totalStock' | 'variants' | 'reservedQty'> | undefined | null,
  variantId?: string
): number {
  if (!product) return 0;
  const list = getSafeVariants(product);
  if (variantId) {
    const v = list.find((item) => item.id === variantId);
    return getVariantAvailableStock(v);
  }
  const totalStock =
    list.length > 0
      ? list.reduce((acc, v) => acc + (Number(v.stock) || 0), 0)
      : Number(product.totalStock) || 0;
  const variantReservedSum = list.reduce(
    (acc, v) => acc + Math.max(0, Number(v.reservedQty) || 0),
    0
  );
  const reservedQty = Math.max(Number(product.reservedQty) || 0, variantReservedSum);
  return Math.max(0, totalStock - reservedQty);
}
