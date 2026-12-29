import { Brand, Category, Product, Variant } from '../types';
import { getSafeVariants, resolveVariantSkuFallback } from './productVariants';

export const UNKNOWN_PRODUCT_FIELD = '— অজানা —';

export interface SafeProductVariantView {
  raw: Variant;
  id: string;
  color: string;
  model: string;
  displayLabel: string;
  variantSku: string;
  barcodeValue: string;
  stock: number;
  reservedQty: number;
  inactive: boolean;
}

export interface SafeProductDisplay {
  id: string;
  name: string;
  sku: string;
  barcodeValue: string;
  qrValue: string;
  category: string;
  categoryBroken: boolean;
  brand: string;
  brandBroken: boolean;
  reorderThreshold: number;
  variants: SafeProductVariantView[];
}

function cleanText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function toSafeCodePart(value: string, fallback: string): string {
  const cleaned = value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || fallback;
}

/**
 * Normalizes a product for safe detail/overview rendering even when fields are
 * missing, null, malformed, or reference deleted categories/brands/models.
 */
export function resolveSafeProductDisplay(
  product: Partial<Product> | null | undefined,
  categories?: Array<Partial<Category> | null | undefined> | null,
  brands?: Array<Partial<Brand> | null | undefined> | null
): SafeProductDisplay {
  const p = product && typeof product === 'object' ? product : {};
  const id = cleanText(p.id);
  const rawName = cleanText(p.name);
  const rawSku = cleanText(p.sku);
  const rawBarcode = cleanText(p.barcodeValue);
  const rawCategory = cleanText(p.category) || cleanText(p.mainCategory);
  const rawBrand = cleanText(p.brand);

  const safeCategories = Array.isArray(categories)
    ? categories
        .map((c) => cleanText(c?.name).toLowerCase())
        .filter(Boolean)
    : [];
  const safeBrands = Array.isArray(brands)
    ? brands
        .map((b) => cleanText(b?.name).toLowerCase())
        .filter(Boolean)
    : [];

  const categoryBroken = Boolean(
    rawCategory &&
      safeCategories.length > 0 &&
      !safeCategories.includes(rawCategory.toLowerCase())
  );
  const brandBroken = Boolean(
    rawBrand &&
      safeBrands.length > 0 &&
      !safeBrands.includes(rawBrand.toLowerCase())
  );

  const rawThresh = Number(p.reorderThreshold);
  const reorderThreshold =
    Number.isFinite(rawThresh) && rawThresh >= 0 ? rawThresh : 5;

  const variants: SafeProductVariantView[] = getSafeVariants(p as Pick<Product, 'variants'>).map(
    (v, idx) => {
      const color = cleanText(v.color);
      const model = cleanText(v.model);
      const note = cleanText(v.variantNote);
      const displayColor = color || UNKNOWN_PRODUCT_FIELD;
      const displayModel = model || UNKNOWN_PRODUCT_FIELD;
      const baseLabel =
        color || model ? `${displayColor} • ${displayModel}` : UNKNOWN_PRODUCT_FIELD;
      const displayLabel = note ? `${baseLabel} (${note})` : baseLabel;

      const vColorCode = toSafeCodePart(color, 'VAR');
      const vModelCode = toSafeCodePart(model, `V${idx + 1}`);
      const skuPrefix = rawSku || 'SKU';
      const variantSku =
        cleanText(v.variantSku) ||
        (rawSku ? resolveVariantSkuFallback(rawSku, idx) : `${skuPrefix}-V${idx + 1}`);
      const barcodeValue =
        cleanText(v.barcodeValue) || `${skuPrefix}-${vColorCode}-${vModelCode}`;

      const stockNum = Number(v.stock);
      const reservedNum = Number(v.reservedQty);

      return {
        raw: v,
        id: cleanText(v.id) || `var-${idx}`,
        color: displayColor,
        model: displayModel,
        displayLabel,
        variantSku,
        barcodeValue,
        stock: Number.isFinite(stockNum) ? stockNum : 0,
        reservedQty: Number.isFinite(reservedNum) && reservedNum > 0 ? reservedNum : 0,
        inactive: Boolean(v.inactive),
      };
    }
  );

  return {
    id,
    name: rawName || UNKNOWN_PRODUCT_FIELD,
    sku: rawSku || UNKNOWN_PRODUCT_FIELD,
    barcodeValue: rawBarcode || rawSku,
    qrValue: rawSku || id,
    category: rawCategory || UNKNOWN_PRODUCT_FIELD,
    categoryBroken,
    brand: rawBrand || UNKNOWN_PRODUCT_FIELD,
    brandBroken,
    reorderThreshold,
    variants,
  };
}
