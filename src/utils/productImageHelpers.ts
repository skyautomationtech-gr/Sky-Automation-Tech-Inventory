import type { Product, Variant } from '../types';
import { isCloudinaryUrl, isImageKitUrl, imgUrl } from './imgUrl';
import { normalizeProductImages } from './productImageUpload';

export type ProductImagePreset = 'thumb' | 'card' | 'preview' | 'full';

export const PRODUCTS_VIEW_MODE_STORAGE_KEY = 'stockmate:products:viewMode';

export interface ProductImageTransformSpec {
  width: number;
  height?: number;
  quality: number;
  format: 'auto';
  crop?: 'maintain_ratio' | 'at_max';
}

export const PRODUCT_IMAGE_PRESETS: Record<ProductImagePreset, ProductImageTransformSpec> = {
  // 56–64px UI thumbs rendered crisp at 2x–3x DPR
  thumb: { width: 168, height: 168, quality: 80, format: 'auto' },
  // 4:3 grid cards (desktop & mobile)
  card: { width: 640, height: 480, quality: 80, format: 'auto' },
  // Overview gallery main stage & hover preview popover
  preview: { width: 900, quality: 82, format: 'auto' },
  // Full-screen lightbox
  full: { width: 1400, quality: 85, format: 'auto' },
};

/**
 * Validates that an image URL is safe and renderable in `<img>`.
 * Rejects empty strings, `javascript:`, `vbscript:`, unsafe `data:` URIs, or bare garbage strings.
 * Upgrades `http://ik.imagekit.io/...` to `https://` to prevent mixed-content blocking on HTTPS origins.
 */
export function normalizeDisplayImageUrl(raw?: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('data:')
  ) {
    return '';
  }

  // Allow relative app paths and blob previews directly
  if (lower.startsWith('blob:') || trimmed.startsWith('/')) {
    return trimmed;
  }

  if (!lower.startsWith('https://') && !lower.startsWith('http://')) {
    return '';
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return '';
    }
    if (
      parsed.protocol === 'http:' &&
      parsed.hostname.toLowerCase() === 'ik.imagekit.io'
    ) {
      parsed.protocol = 'https:';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

/**
 * Formats ImageKit delivery URLs with sharp `tr=w-…,h-…,q-80,f-auto` transforms,
 * delegates Cloudinary URLs to legacy `imgUrl`, and returns other valid URLs untouched.
 */
export function buildOptimizedProductImageUrl(
  rawUrl?: string | null,
  preset: ProductImagePreset = 'card'
): string {
  const safe = normalizeDisplayImageUrl(rawUrl);
  if (!safe) return '';

  if (safe.startsWith('blob:') || safe.startsWith('/')) {
    return safe;
  }

  if (isImageKitUrl(safe)) {
    const spec = PRODUCT_IMAGE_PRESETS[preset] || PRODUCT_IMAGE_PRESETS.card;
    try {
      const parsed = new URL(safe);
      const existingTr = parsed.searchParams.get('tr');
      const preserved = existingTr
        ? existingTr
            .split(',')
            .map((p) => p.trim())
            .filter(
              (p) =>
                p &&
                !/^(?:w-\d+|h-\d+|q-\d+|f-[a-z]+)$/i.test(p)
            )
        : [];
      const tokens = [`w-${spec.width}`];
      if (spec.height) tokens.push(`h-${spec.height}`);
      tokens.push(`q-${spec.quality}`, `f-${spec.format}`);
      parsed.searchParams.set('tr', [...tokens, ...preserved].join(','));
      return parsed.toString();
    } catch {
      return safe;
    }
  }

  if (isCloudinaryUrl(safe)) {
    const mappedSize = preset === 'preview' ? 'full' : preset;
    return imgUrl(safe, mappedSize);
  }

  return safe;
}

export interface ProductImageSet {
  /** Primary ordered full gallery image URLs (`images[0]` is cover). */
  images: string[];
  /** Optional stored thumbnail URLs matching `images` when available. */
  thumbs: string[];
  /** First valid gallery image URL (cover). */
  cover: string;
  /** Preferred cover thumbnail URL (may fall back to `cover`). */
  coverThumb: string;
}

/**
 * Extracts a clean, deduplicated image set from any product shape (`images`, `imageUrls`,
 * `imageUrl`, `image`, `productImage`, `imageThumbs`).
 */
export function getProductImageSet(
  product?: Partial<Product> | null
): ProductImageSet {
  if (!product || typeof product !== 'object') {
    return { images: [], thumbs: [], cover: '', coverThumb: '' };
  }

  const normalizedFull = normalizeProductImages(product)
    .map((u) => normalizeDisplayImageUrl(u))
    .filter(Boolean);

  const rawThumbs = Array.isArray(product.imageThumbs)
    ? product.imageThumbs
        .map((u) => normalizeDisplayImageUrl(u))
        .filter(Boolean)
    : [];

  // Fallback if a legacy record only had `imageThumbs` populated
  const images = normalizedFull.length > 0 ? normalizedFull : rawThumbs;
  const cover = images[0] || '';
  const coverThumb = rawThumbs[0] || cover;

  return {
    images,
    thumbs: rawThumbs,
    cover,
    coverThumb,
  };
}

/**
 * Resolves an optional variant-level photo from legacy/dynamic fields without modifying schema,
 * falling back cleanly to the parent product's cover photo.
 */
export function getVariantImageUrl(
  variant?: Partial<Variant> | null,
  product?: Partial<Product> | null
): string {
  if (variant && typeof variant === 'object') {
    const dyn = variant as Record<string, unknown>;
    const candidates: unknown[] = [
      dyn.thumbUrl,
      dyn.imageUrl,
      dyn.image,
      Array.isArray(dyn.images) ? dyn.images[0] : null,
      Array.isArray(dyn.imageUrls) ? dyn.imageUrls[0] : null,
    ];
    for (const c of candidates) {
      const safe = normalizeDisplayImageUrl(c);
      if (safe) return safe;
    }
  }
  return getProductImageSet(product).cover;
}

export function getProductInitials(name?: string | null): string {
  const clean = String(name || '').trim();
  if (!clean) return 'SM';
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

/**
 * Safe modulo navigation for gallery & lightbox arrows.
 */
export function stepGalleryIndex(current: number, delta: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  const safeTotal = Math.floor(total);
  const safeCurrent = Number.isFinite(current) ? Math.floor(current) : 0;
  return (((safeCurrent + delta) % safeTotal) + safeTotal) % safeTotal;
}

/**
 * Persists and retrieves Table vs Grid preference safely in `localStorage`.
 * Always degrades gracefully to `'table'` if storage is blocked or corrupted.
 */
export function readStoredProductsViewMode(
  storage?: Pick<Storage, 'getItem'> | null
): 'table' | 'grid' {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined'
        ? window.localStorage
        : null;
    if (!target) return 'table';
    const raw = target.getItem(PRODUCTS_VIEW_MODE_STORAGE_KEY);
    return raw === 'grid' ? 'grid' : 'table';
  } catch {
    return 'table';
  }
}

export function writeStoredProductsViewMode(
  mode: 'table' | 'grid',
  storage?: Pick<Storage, 'setItem'> | null
): void {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined'
        ? window.localStorage
        : null;
    if (!target) return;
    target.setItem(PRODUCTS_VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota / privacy mode failures cleanly
  }
}

export type CatalogMoreMenuItemKey =
  | 'export_csv_filtered'
  | 'export_csv_all'
  | 'export_excel'
  | 'import_csv'
  | 'sky_sync'
  | 'rebuild_staff_catalog';

export interface CatalogMoreMenuItemDescriptor {
  key: CatalogMoreMenuItemKey;
  visible: boolean;
}

/**
 * Pure permission gate for the Products "আরও ▾" dropdown menu.
 * Mirrors existing button visibility 1:1 (`Rebuild staff catalog` strictly Super Admin).
 */
export function getCatalogMoreMenuItems(params: {
  isSuperAdmin: boolean;
}): CatalogMoreMenuItemDescriptor[] {
  const items: CatalogMoreMenuItemDescriptor[] = [
    { key: 'export_csv_filtered', visible: true },
    { key: 'export_csv_all', visible: true },
    { key: 'export_excel', visible: true },
    { key: 'import_csv', visible: true },
    { key: 'sky_sync', visible: true },
    { key: 'rebuild_staff_catalog', visible: Boolean(params.isSuperAdmin) },
  ];
  return items.filter((item) => item.visible);
}
