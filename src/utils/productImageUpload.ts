import { Product, ProductEditChange, Variant } from '../types';
import {
  compressSingleImage,
  deleteMediaObject,
  uploadImage,
  validateImageUploadFile,
} from './mediaUpload';

export function isPersistableImageUrl(src: unknown): src is string {
  if (typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('data:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:')
  ) {
    return false;
  }
  return (
    lower.startsWith('https://') ||
    lower.startsWith('http://') ||
    trimmed.startsWith('/')
  );
}

export function isSafeImageSrc(src: unknown): src is string {
  if (typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('vbscript:') || lower.startsWith('data:')) {
    return false;
  }
  return (
    lower.startsWith('https://') ||
    lower.startsWith('http://') ||
    lower.startsWith('blob:') ||
    trimmed.startsWith('/')
  );
}

function extractImageEntry(item: unknown): string | null {
  if (typeof item === 'string') {
    const trimmed = item.trim();
    return isPersistableImageUrl(trimmed) ? trimmed : null;
  }
  if (item && typeof item === 'object') {
    const obj = item as Record<string, unknown>;
    const candidate = obj.url ?? obj.downloadUrl ?? obj.src ?? obj.imageUrl;
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      return isPersistableImageUrl(trimmed) ? trimmed : null;
    }
  }
  return null;
}

/**
 * Normalizes product image lists across `images`, `imageUrls`, `imageUrl`, `image`, and `productImage`,
 * deduplicating while preserving primary cover order.
 */
export function normalizeProductImages(data: any): string[] {
  if (!data || typeof data !== 'object') return [];
  const rawList: unknown[] = [];

  if (Array.isArray(data.images)) rawList.push(...data.images);
  else if (typeof data.images === 'string') rawList.push(data.images);

  if (Array.isArray(data.imageUrls)) rawList.push(...data.imageUrls);
  else if (typeof data.imageUrls === 'string') rawList.push(data.imageUrls);

  if (data.imageUrl) rawList.push(data.imageUrl);
  if (data.image) rawList.push(data.image);
  if (data.productImage) rawList.push(data.productImage);

  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of rawList) {
    const extracted = extractImageEntry(item);
    if (extracted && !seen.has(extracted)) {
      seen.add(extracted);
      result.push(extracted);
    }
  }
  return result;
}

export function validateProductImageFile(file: File): string | null {
  return validateImageUploadFile(file);
}

export async function compressProductImageFile(
  file: File,
  maxDimension: number = 1600,
  quality: number = 0.8
): Promise<{ blob: Blob; dataUrl: string; mimeType: string; sizeBytes: number }> {
  return compressSingleImage(file, maxDimension, quality);
}

/**
 * Compresses product photo (<= 1600px, WebP/JPEG 0.8) and uploads via ImageKit /products folder.
 * Returns only the final HTTPS URL string.
 */
export async function uploadProductImage(
  file: File,
  _skuOrKey?: string,
  options?: {
    onProgress?: (pct: number) => void;
    onPhase?: (phase: 'preparing' | 'uploading') => void;
    onMeta?: (meta: { sizeBytes: number; originalSizeBytes: number; mimeType: string }) => void;
    signal?: AbortSignal;
  }
): Promise<string> {
  return uploadImage(file, '/products', {
    maxDimension: 1600,
    quality: 0.8,
    onPhase: options?.onPhase,
    onProgress: options?.onProgress,
    onMeta: options?.onMeta,
    signal: options?.signal,
  });
}

export { deleteMediaObject };

export function buildCategoryPathLabel(product: {
  mainCategory?: string;
  subCategory?: string;
  childCategory?: string;
  category?: string;
}): string {
  const parts = [
    product.mainCategory || product.category || '',
    product.subCategory || '',
    product.childCategory || '',
  ]
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts.join(' → ') : 'Uncategorized';
}

function formatVariantsSummary(
  variants: Variant[] = [],
  productPrices?: { sellingPrice?: number; costPrice?: number },
  includeCostPrice: boolean = false
): string {
  if (!variants.length) return 'None';
  return variants
    .map((v) => {
      const label = `${v.color || 'Default'} / ${v.model || 'Standard'}${
        v.variantNote ? ` (${v.variantNote})` : ''
      }`;
      const skuTag = v.variantSku ? ` [${v.variantSku}]` : '';
      const sp =
        v.sameAsProductPrice !== false
          ? Number(productPrices?.sellingPrice ?? v.sellingPrice ?? 0)
          : Number(v.sellingPrice ?? productPrices?.sellingPrice ?? 0);
      const cp =
        v.sameAsProductPrice !== false
          ? Number(productPrices?.costPrice ?? v.costPrice ?? 0)
          : Number(v.costPrice ?? productPrices?.costPrice ?? 0);
      const costPart = includeCostPrice ? `, Cost ৳${cp}` : '';
      const statusPart = v.inactive ? ' [Archived]' : '';
      return `${label}${skuTag}: ${Number(v.stock) || 0} pcs, Sell ৳${sp}${costPart}${statusPart}`;
    })
    .join('; ');
}

/**
 * Generates structured before/after field diffs between an existing Product and an updated payload.
 */
export function buildProductFieldDiff(
  before: Product,
  after: Partial<Product>,
  includeCostPrice: boolean
): ProductEditChange[] {
  const changes: ProductEditChange[] = [];

  const pushIfChanged = (
    field: string,
    label: string,
    prevVal: string,
    nextVal: string
  ) => {
    if (prevVal !== nextVal) {
      changes.push({
        field,
        label,
        before: prevVal || '—',
        after: nextVal || '—',
      });
    }
  };

  if (after.name !== undefined) {
    pushIfChanged('name', 'Product Name', before.name || '', after.name || '');
  }
  if (after.sku !== undefined) {
    pushIfChanged('sku', 'SKU', before.sku || '', after.sku || '');
  }
  if (after.subBrand !== undefined) {
    pushIfChanged('subBrand', 'Sub-Brand', before.subBrand || '', after.subBrand || '');
  }

  const prevCat = buildCategoryPathLabel(before);
  const nextCat = buildCategoryPathLabel({
    mainCategory: after.mainCategory ?? before.mainCategory,
    subCategory: after.subCategory ?? before.subCategory,
    childCategory: after.childCategory ?? before.childCategory,
    category: after.category ?? before.category,
  });
  pushIfChanged('category', 'Category', prevCat, nextCat);

  if (after.brand !== undefined) {
    pushIfChanged('brand', 'Brand', before.brand || '', after.brand || '');
  }
  if (after.description !== undefined) {
    pushIfChanged(
      'description',
      'Description',
      (before.description || '').trim(),
      (after.description || '').trim()
    );
  }
  if (after.notes !== undefined) {
    pushIfChanged(
      'notes',
      'Notes',
      (before.notes || '').trim(),
      (after.notes || '').trim()
    );
  }
  if (includeCostPrice && after.costPrice !== undefined) {
    if (Number(before.costPrice) !== Number(after.costPrice)) {
      changes.push({
        field: 'costPrice',
        label: 'Purchase Price',
        before: `৳${Number(before.costPrice || 0).toLocaleString()}`,
        after: `৳${Number(after.costPrice || 0).toLocaleString()}`,
      });
    }
  }
  if (after.sellingPrice !== undefined) {
    if (Number(before.sellingPrice) !== Number(after.sellingPrice)) {
      changes.push({
        field: 'sellingPrice',
        label: 'Selling Price',
        before: `৳${Number(before.sellingPrice || 0).toLocaleString()}`,
        after: `৳${Number(after.sellingPrice || 0).toLocaleString()}`,
      });
    }
  }
  if (after.firstPrice !== undefined) {
    const prevFp = before.firstPrice ?? null;
    const nextFp = after.firstPrice ?? null;
    if (prevFp !== nextFp) {
      changes.push({
        field: 'firstPrice',
        label: 'First Price',
        before: prevFp !== null ? `৳${Number(prevFp).toLocaleString()}` : 'Not set',
        after: nextFp !== null ? `৳${Number(nextFp).toLocaleString()}` : 'Not set',
      });
    }
  }
  if (after.lastPrice !== undefined) {
    const prevLp = before.lastPrice ?? null;
    const nextLp = after.lastPrice ?? null;
    if (prevLp !== nextLp) {
      changes.push({
        field: 'lastPrice',
        label: 'Last Price',
        before: prevLp !== null ? `৳${Number(prevLp).toLocaleString()}` : 'Not set',
        after: nextLp !== null ? `৳${Number(nextLp).toLocaleString()}` : 'Not set',
      });
    }
  }
  if (after.reorderThreshold !== undefined) {
    if (Number(before.reorderThreshold) !== Number(after.reorderThreshold)) {
      changes.push({
        field: 'reorderThreshold',
        label: 'Reorder Threshold',
        before: `${Number(before.reorderThreshold ?? 0)} pcs`,
        after: `${Number(after.reorderThreshold ?? 0)} pcs`,
      });
    }
  }

  if (after.images !== undefined) {
    const prevImgs = before.images || [];
    const nextImgs = after.images || [];
    const sameImages =
      prevImgs.length === nextImgs.length &&
      prevImgs.every((u, idx) => u === nextImgs[idx]);
    if (!sameImages) {
      const detail =
        prevImgs.length === nextImgs.length
          ? `${prevImgs.length} photo(s) (reordered/updated)`
          : `${prevImgs.length} photo(s) → ${nextImgs.length} photo(s)`;
      changes.push({
        field: 'images',
        label: 'Photos',
        before: `${prevImgs.length} photo(s)`,
        after: detail,
      });
    }
  }

  if (after.variants !== undefined) {
    const prevSummary = formatVariantsSummary(
      before.variants || [],
      { sellingPrice: before.sellingPrice, costPrice: before.costPrice },
      includeCostPrice
    );
    const nextSummary = formatVariantsSummary(
      after.variants || [],
      {
        sellingPrice: after.sellingPrice ?? before.sellingPrice,
        costPrice: after.costPrice ?? before.costPrice,
      },
      includeCostPrice
    );
    if (prevSummary !== nextSummary) {
      changes.push({
        field: 'variants',
        label: 'Variants & Stock',
        before: prevSummary,
        after: nextSummary,
      });
    }
  }

  return changes;
}
