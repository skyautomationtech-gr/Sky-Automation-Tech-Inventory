import type { Brand, Category, Product, SubBrand, UserProfile } from '../types';
import { normalizeAttributeCompareKey, normalizeAttributeName } from './productVariants';

export type BrandSortOption = 'name_asc' | 'most_products' | 'most_stock' | 'most_out_of_stock';

export const MAX_BRAND_NAME_LENGTH = 80;
export const BRANDS_REFRESH_COOLDOWN_MS = 15_000;

export interface BrandPermissions {
  canView: boolean;
  canWrite: boolean;
}

export interface BrandMetrics {
  totalProducts: number;
  totalUnits: number;
  inStockCount: number;
  outOfStockCount: number;
}

export interface BrandsSummary {
  totalBrands: number;
  emptyBrandsCount: number;
  outOfStockBrandsCount: number;
}

export interface BrandValidationResult {
  valid: boolean;
  normalizedName: string;
  normalizedLogoUrl: string;
  isDuplicate: boolean;
  matchedExistingName?: string;
  nameError?: string;
  logoError?: string;
}

export interface BrandWritePayload {
  name: string;
  logoUrl?: string;
  associatedSubBrands: string[];
  associatedCategories: string[];
}

/**
 * Aligns UI permissions strictly with firestore.rules (`match /brands/{docId}`):
 * - read: `isWorkingOrExempt()` (viewable by staff/manager/admin/superadmin, hidden for reseller/unauthenticated)
 * - write: `isAdminWorking()` (`superadmin`, `super_admin`, `admin` ONLY)
 */
export function getBrandPermissions(
  user?: Pick<UserProfile, 'role' | 'active' | 'status'> | null
): BrandPermissions {
  if (!user) {
    return { canView: false, canWrite: false };
  }
  const role = String(user.role || '').toLowerCase();
  const isReseller = role === 'reseller';
  const isAdmin = role === 'superadmin' || role === 'super_admin' || role === 'admin';
  const isWorkingRole =
    isAdmin || role === 'manager' || role === 'staff';

  if (isReseller || !isWorkingRole) {
    return { canView: false, canWrite: false };
  }

  return {
    canView: true,
    canWrite: isAdmin,
  };
}

export function isSystemNoBrand(name?: string | null): boolean {
  return normalizeAttributeCompareKey(name) === 'no brand';
}

export function formatBrandNumber(value: number | null | undefined): string {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return Math.trunc(num).toLocaleString('en-US');
}

export function formatBrandCountLabel(
  count: number | null | undefined,
  unitBn: string
): string {
  return `${formatBrandNumber(count)} ${unitBn}`;
}

export function getBrandInitials(name?: string | null): string {
  const clean = normalizeAttributeName(name);
  if (!clean) return 'BR';
  const parts = clean.split(' ').filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.substring(0, 2).toUpperCase();
}

export function getBrandsRefreshCooldownSec(
  lastRefreshAt: number,
  now: number = Date.now(),
  cooldownMs: number = BRANDS_REFRESH_COOLDOWN_MS
): number {
  if (!lastRefreshAt) return 0;
  const elapsed = now - lastRefreshAt;
  if (elapsed >= cooldownMs) return 0;
  return Math.ceil((cooldownMs - elapsed) / 1000);
}

export function isValidBrandLogoUrl(rawUrl?: string | null): boolean {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/')) return true;
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function validateBrandInput(params: {
  rawName: string;
  rawLogoUrl?: string;
  existingBrands: ReadonlyArray<Pick<Brand, 'id' | 'name'>>;
  editingBrandId?: string | null;
}): BrandValidationResult {
  const normalizedName = normalizeAttributeName(params.rawName);
  const normalizedLogoUrl = String(params.rawLogoUrl || '').trim();

  let nameError: string | undefined;
  let isDuplicate = false;
  let matchedExistingName: string | undefined;

  if (!normalizedName) {
    nameError = 'ব্র্যান্ডের নাম লিখুন।';
  } else if (normalizedName.length > MAX_BRAND_NAME_LENGTH) {
    nameError = `ব্র্যান্ডের নাম সর্বোচ্চ ${formatBrandNumber(MAX_BRAND_NAME_LENGTH)} অক্ষরের মধ্যে হতে হবে।`;
  } else {
    const compareKey = normalizeAttributeCompareKey(normalizedName);
    const dup = params.existingBrands.find(
      (b) =>
        b.id !== params.editingBrandId &&
        normalizeAttributeCompareKey(b.name) === compareKey
    );
    if (dup) {
      isDuplicate = true;
      matchedExistingName = normalizeAttributeName(dup.name);
      nameError = `এই ব্র্যান্ডটি আগে থেকেই আছে (${matchedExistingName})।`;
    }
  }

  let logoError: string | undefined;
  if (normalizedLogoUrl && !isValidBrandLogoUrl(normalizedLogoUrl)) {
    logoError = 'সঠিক ইমেজ URL দিন (https:// বা http:// দিয়ে শুরু)।';
  }

  return {
    valid: !nameError && !logoError,
    normalizedName,
    normalizedLogoUrl,
    isDuplicate,
    matchedExistingName,
    nameError,
    logoError,
  };
}

/**
 * Produces exact arguments compatible with existing `addBrand` and `updateBrand`:
 * - On create (`hadExistingLogo` unused/false): omits `logoUrl` if blank (`undefined`).
 * - On update: if the brand previously had a `logoUrl` and user cleared it to empty, passes `''`
 *   so `updateBrand`'s `if (logoUrl !== undefined)` clears the stored URL cleanly.
 */
export function buildBrandWritePayload(params: {
  rawName: string;
  rawLogoUrl?: string;
  associatedSubBrands?: ReadonlyArray<string>;
  associatedCategories?: ReadonlyArray<string>;
  isEdit?: boolean;
  previousLogoUrl?: string;
}): BrandWritePayload {
  const cleanName = normalizeAttributeName(params.rawName);
  const cleanLogo = String(params.rawLogoUrl || '').trim();
  const logoUrl = cleanLogo
    ? cleanLogo
    : params.isEdit && params.previousLogoUrl
    ? ''
    : undefined;

  const subBrandsSet = new Set<string>();
  (params.associatedSubBrands || []).forEach((s) => {
    const clean = String(s || '').trim();
    if (clean) subBrandsSet.add(clean);
  });

  const categoriesSet = new Set<string>();
  (params.associatedCategories || []).forEach((c) => {
    const clean = normalizeAttributeName(c);
    if (clean) categoriesSet.add(clean);
  });

  return {
    name: cleanName,
    ...(logoUrl !== undefined ? { logoUrl } : {}),
    associatedSubBrands: Array.from(subBrandsSet),
    associatedCategories: Array.from(categoriesSet),
  };
}

export function computeBrandMetricsMap(
  brands: ReadonlyArray<Brand>,
  products: ReadonlyArray<Product>
): {
  metricsById: Record<string, BrandMetrics>;
  hasProductData: boolean;
} {
  const metricsById: Record<string, BrandMetrics> = {};
  const activeProducts = products.filter((p) => p && !p.archived);

  // Pre-group products by exact brand name string (preserving existing behavior: p.brand === brand.name && !p.archived)
  const grouped = new Map<string, BrandMetrics>();
  for (const p of activeProducts) {
    const brandName = typeof p.brand === 'string' ? p.brand : '';
    if (!brandName) continue;
    let bucket = grouped.get(brandName);
    if (!bucket) {
      bucket = {
        totalProducts: 0,
        totalUnits: 0,
        inStockCount: 0,
        outOfStockCount: 0,
      };
      grouped.set(brandName, bucket);
    }
    const stock =
      Array.isArray(p.variants)
        ? p.variants.reduce((sum, v) => sum + (v?.stock || 0), 0)
        : p.totalStock || 0;
    bucket.totalProducts += 1;
    bucket.totalUnits += stock;
    if (stock > 0) {
      bucket.inStockCount += 1;
    } else {
      bucket.outOfStockCount += 1;
    }
  }

  for (const brand of brands) {
    const match = grouped.get(brand.name);
    metricsById[brand.id] = match
      ? { ...match }
      : {
          totalProducts: 0,
          totalUnits: 0,
          inStockCount: 0,
          outOfStockCount: 0,
        };
  }

  return {
    metricsById,
    hasProductData: products.length > 0,
  };
}

export function computeBrandsSummary(
  brands: ReadonlyArray<Brand>,
  metricsById: Record<string, BrandMetrics>
): BrandsSummary {
  let emptyBrandsCount = 0;
  let outOfStockBrandsCount = 0;

  for (const b of brands) {
    const m = metricsById[b.id];
    if (!m || m.totalProducts === 0) {
      emptyBrandsCount += 1;
    }
    if (m && m.outOfStockCount > 0) {
      outOfStockBrandsCount += 1;
    }
  }

  return {
    totalBrands: brands.length,
    emptyBrandsCount,
    outOfStockBrandsCount,
  };
}

export function filterAndSortBrands(params: {
  brands: ReadonlyArray<Brand>;
  metricsById: Record<string, BrandMetrics>;
  search: string;
  subBrandFilter: string;
  hasOutOfStockOnly: boolean;
  emptyOnly: boolean;
  sortBy: BrandSortOption;
}): Brand[] {
  const q = normalizeAttributeCompareKey(params.search);
  const sbFilter = String(params.subBrandFilter || '').trim().toUpperCase();

  const filtered = params.brands.filter((brand) => {
    if (!brand) return false;
    const metrics = params.metricsById[brand.id] || {
      totalProducts: 0,
      totalUnits: 0,
      inStockCount: 0,
      outOfStockCount: 0,
    };

    if (params.hasOutOfStockOnly && metrics.outOfStockCount <= 0) {
      return false;
    }
    if (params.emptyOnly && metrics.totalProducts > 0) {
      return false;
    }

    if (sbFilter && sbFilter !== 'ALL') {
      const associated = (brand.associatedSubBrands || []).map((s) =>
        String(s || '').trim().toUpperCase()
      );
      if (!associated.includes(sbFilter)) {
        return false;
      }
    }

    if (q) {
      const nameMatch = normalizeAttributeCompareKey(brand.name).includes(q);
      const catMatch = (brand.associatedCategories || []).some((cat) =>
        normalizeAttributeCompareKey(cat).includes(q)
      );
      if (!nameMatch && !catMatch) {
        return false;
      }
    }

    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    const ma = params.metricsById[a.id] || {
      totalProducts: 0,
      totalUnits: 0,
      inStockCount: 0,
      outOfStockCount: 0,
    };
    const mb = params.metricsById[b.id] || {
      totalProducts: 0,
      totalUnits: 0,
      inStockCount: 0,
      outOfStockCount: 0,
    };

    if (params.sortBy === 'most_products') {
      const diff = mb.totalProducts - ma.totalProducts;
      if (diff !== 0) return diff;
    } else if (params.sortBy === 'most_stock') {
      const diff = mb.totalUnits - ma.totalUnits;
      if (diff !== 0) return diff;
    } else if (params.sortBy === 'most_out_of_stock') {
      const diff = mb.outOfStockCount - ma.outOfStockCount;
      if (diff !== 0) return diff;
    }

    return String(a.name || '').localeCompare(String(b.name || ''), undefined, {
      sensitivity: 'base',
    });
  });

  return sorted;
}

export function getMainCategoryOptions(
  categories: ReadonlyArray<Category>,
  extraSelected?: ReadonlyArray<string>
): string[] {
  const seen = new Set<string>();
  const list: string[] = [];

  categories
    .filter((c) => c && (c.level === 'main' || !c.level))
    .forEach((c) => {
      const clean = normalizeAttributeName(c.name);
      const key = normalizeAttributeCompareKey(clean);
      if (clean && !seen.has(key)) {
        seen.add(key);
        list.push(clean);
      }
    });

  (extraSelected || []).forEach((name) => {
    const clean = normalizeAttributeName(name);
    const key = normalizeAttributeCompareKey(clean);
    if (clean && !seen.has(key)) {
      seen.add(key);
      list.push(clean);
    }
  });

  return list.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

export function collectExtraBrandSubBrandCodes(
  brands: ReadonlyArray<Brand>,
  sellingSubBrands: ReadonlyArray<SubBrand>
): string[] {
  const known = new Set(
    sellingSubBrands.map((s) => String(s.shortCode || '').trim().toUpperCase())
  );
  const extras = new Set<string>();
  brands.forEach((b) => {
    (b.associatedSubBrands || []).forEach((sb) => {
      const code = String(sb || '').trim().toUpperCase();
      if (code && !known.has(code)) {
        extras.add(code);
      }
    });
  });
  return Array.from(extras).sort();
}
