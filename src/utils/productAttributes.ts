import type { Product, ProductColor, ProductModel, UserProfile } from '../types';
import {
  getSafeVariants,
  normalizeAttributeCompareKey,
  normalizeAttributeName,
} from './productVariants';

export type AttributeTab = 'colors' | 'models';
export type AttributeSort = 'name_asc' | 'most_used' | 'unused_first';

export const MAX_ATTRIBUTE_NAME_LENGTH = 80; // Matches firestore.rules isValidProductColorCreate/ModelCreate (size <= 80)
export const ATTRIBUTES_REFRESH_COOLDOWN_MS = 15_000;

export interface AttributePermissions {
  canView: boolean;
  canAdd: boolean;
  canDelete: boolean;
}

/**
 * Computes effective permissions aligned with both UI role visibility (`!isStaff`)
 * and `firestore.rules` (`create` for active working users, `delete` strictly for `isAdminWorking()`).
 */
export function getAttributePermissions(user?: Pick<UserProfile, 'role' | 'active' | 'status'> | null): AttributePermissions {
  if (!user) {
    return { canView: false, canAdd: false, canDelete: false };
  }
  const role = String(user.role || '').toLowerCase();
  const isStaffOrReseller = role === 'staff' || role === 'reseller';
  const isAdmin = role === 'superadmin' || role === 'super_admin' || role === 'admin';
  const isManager = role === 'manager';

  if (isStaffOrReseller || (!isAdmin && !isManager)) {
    return { canView: false, canAdd: false, canDelete: false };
  }

  return {
    canView: true,
    canAdd: true,
    canDelete: isAdmin,
  };
}

export function formatAttributeCount(value: number | null | undefined): string {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return Math.trunc(num).toLocaleString('en-US');
}

export function getAttributesRefreshCooldownSec(
  lastRefreshAt: number,
  now: number = Date.now(),
  cooldownMs: number = ATTRIBUTES_REFRESH_COOLDOWN_MS
): number {
  if (!lastRefreshAt) return 0;
  const elapsed = now - lastRefreshAt;
  if (elapsed >= cooldownMs) return 0;
  return Math.ceil((cooldownMs - elapsed) / 1000);
}

export interface AttributeValidationResult {
  valid: boolean;
  normalizedName: string;
  isDuplicate: boolean;
  matchedExistingName?: string;
  error?: string;
}

/**
 * Validates new color or model/size name strictly on client-side before Firestore add:
 * - trims and collapses internal whitespace
 * - rejects empty or > MAX_ATTRIBUTE_NAME_LENGTH (80 chars)
 * - detects case-insensitive / whitespace-normalized duplicates and built-in defaults
 */
export function validateNewAttributeName<T extends { id: string; name: string }>(params: {
  rawName: string;
  tab: AttributeTab;
  existingItems: ReadonlyArray<T>;
}): AttributeValidationResult {
  const normalizedName = normalizeAttributeName(params.rawName);
  if (!normalizedName) {
    return {
      valid: false,
      normalizedName: '',
      isDuplicate: false,
      error: params.tab === 'colors' ? 'রঙের নাম লিখুন।' : 'মডেল বা সাইজের নাম লিখুন।',
    };
  }

  if (normalizedName.length > MAX_ATTRIBUTE_NAME_LENGTH) {
    return {
      valid: false,
      normalizedName,
      isDuplicate: false,
      error: `নাম সর্বোচ্চ ${formatAttributeCount(MAX_ATTRIBUTE_NAME_LENGTH)} অক্ষরের মধ্যে হতে হবে।`,
    };
  }

  const compareKey = normalizeAttributeCompareKey(normalizedName);
  const builtinKey = params.tab === 'colors' ? 'default' : 'standard';
  const builtinLabel = params.tab === 'colors' ? 'Default' : 'Standard';

  if (compareKey === builtinKey) {
    return {
      valid: false,
      normalizedName,
      isDuplicate: true,
      matchedExistingName: builtinLabel,
      error: `এটি আগে থেকেই আছে (${builtinLabel})।`,
    };
  }

  const existingMatch = params.existingItems.find(
    (item) => normalizeAttributeCompareKey(item.name) === compareKey
  );
  if (existingMatch) {
    const cleanExisting = normalizeAttributeName(existingMatch.name);
    return {
      valid: false,
      normalizedName,
      isDuplicate: true,
      matchedExistingName: cleanExisting,
      error: `এটি আগে থেকেই আছে ("${cleanExisting}")।`,
    };
  }

  return {
    valid: true,
    normalizedName,
    isDuplicate: false,
  };
}

/**
 * Produces the exact single-string argument passed to existing `addProductColor(name)` / `addProductModel(name)`
 * which writes `{ name: cleanName }` to `productColors` / `productModels`.
 */
export function buildAttributeAddInputName(rawName: string): string {
  return normalizeAttributeName(rawName);
}

export interface ColorSwatchResult {
  matched: boolean;
  hex: string | null;
}

const COLOR_SWATCH_KEYWORDS: ReadonlyArray<readonly [RegExp, string]> = [
  // Multi-word / nuanced shades first so "Rose Gold" doesn't hit generic "Gold" before Rose Gold
  [/\brose\s*gold\b|\bরোজ\s*গোল্ড\b/i, '#e0a99d'],
  [/\bchampagne\b|\bstarlight\b/i, '#eadbc8'],
  [/\bspace\s*black\b|\bmatte\s*black\b|\bjet\s*black\b|\bpitch\s*black\b/i, '#18181b'],
  [/\bmidnight\b/i, '#0f172a'],
  [/\bsky\s*blue\b|\blight\s*blue\b|\bice\s*blue\b|\bআকাশি\b/i, '#38bdf8'],
  [/\bnavy\b|\bdark\s*blue\b|\broyal\s*blue\b/i, '#1e3a8a'],
  [/\bdark\s*green\b|\bforest\s*green\b|\bolive\b/i, '#15803d'],
  [/\bmint\b|\blight\s*green\b|\blime\b/i, '#34d399'],
  [/\bgraphite\b|\btitanium\b|\bspace\s*gr[ae]y\b|\bcharcoal\b|\bslate\b/i, '#475569'],
  [/\bcream\b|\bivory\b|\boff\s*white\b/i, '#f5f0e1'],
  [/\bbeige\b|\bsand\b|\bkhaki\b/i, '#d6c3a5'],
  [/\bmaroon\b|\bburgundy\b|\bwine\b/i, '#881337'],
  // Core single-word & Bengali color names
  [/\bblack\b|কালো/i, '#111827'],
  [/\bwhite\b|সাদা/i, '#f8fafc'],
  [/\bred\b|\bcrimson\b|লাল/i, '#dc2626'],
  [/\bgreen\b|\bemerald\b|সবুজ/i, '#16a34a'],
  [/\bblue\b|\bcobalt\b|\bazure\b|নীল/i, '#2563eb'],
  [/\bgold\b|\bgolden\b|সোনালি|সোনালী/i, '#d4af37'],
  [/\bsilver\b|\bchrome\b|\bplatinum\b|রুপালি|রুপালী|সিলভার/i, '#cbd5e1'],
  [/\bpurple\b|\bviolet\b|\blavender\b|\bplum\b|বেগুনি/i, '#9333ea'],
  [/\bpink\b|\bmagenta\b|\brose\b|গোলাপি|গোলাপী/i, '#ec4899'],
  [/\borange\b|\bcoral\b|\bpeach\b|\bamber\b|কমলা/i, '#f97316'],
  [/\bgr[ae]y\b|\bash\b|ধূসর/i, '#94a3b8'],
  [/\byellow\b|\bmustard\b|হলুদ/i, '#eab308'],
  [/\bbrown\b|\bcoffee\b|\bchocolate\b|\bbronze\b|\bcopper\b|\btan\b|বাদামি|বাদামী/i, '#92400e'],
  [/\bteal\b|\bcyan\b|\bturquoise\b|\baqua\b/i, '#0d9488'],
];

/**
 * Purely decorative color-dot resolver from attribute name.
 * Never persists any field in Firestore; unknown names return `{ matched: false, hex: null }`.
 */
export function resolveColorSwatch(colorName?: string | null): ColorSwatchResult {
  const clean = normalizeAttributeName(colorName);
  if (!clean) {
    return { matched: false, hex: null };
  }
  for (const [pattern, hex] of COLOR_SWATCH_KEYWORDS) {
    if (pattern.test(clean)) {
      return { matched: true, hex };
    }
  }
  return { matched: false, hex: null };
}

export interface AttributeUsageReport {
  hasProductData: boolean;
  colorUsageById: Map<string, number>;
  modelUsageById: Map<string, number>;
  unusedColorsCount: number | null;
  unusedModelsCount: number | null;
}

/**
 * Computes per-attribute unique product usage counts strictly from in-memory loaded products.
 * Never triggers Firestore reads; when no product data is held in memory, sets `hasProductData = false`
 * so the UI hides counts rather than guessing 0.
 */
export function computeAttributeUsageReport(params: {
  colors: ReadonlyArray<ProductColor>;
  models: ReadonlyArray<ProductModel>;
  products: ReadonlyArray<Product>;
}): AttributeUsageReport {
  const hasProductData = Array.isArray(params.products) && params.products.length > 0;
  const colorUsageById = new Map<string, number>();
  const modelUsageById = new Map<string, number>();

  if (!hasProductData) {
    return {
      hasProductData: false,
      colorUsageById,
      modelUsageById,
      unusedColorsCount: null,
      unusedModelsCount: null,
    };
  }

  // Track unique non-archived products referencing each normalized color/model key
  const colorProductIds = new Map<string, Set<string>>();
  const modelProductIds = new Map<string, Set<string>>();

  for (const product of params.products) {
    if (!product || !product.id || product.archived) continue;
    const variants = getSafeVariants(product);
    for (const variant of variants) {
      const cKey = normalizeAttributeCompareKey(variant.color);
      if (cKey) {
        let set = colorProductIds.get(cKey);
        if (!set) {
          set = new Set<string>();
          colorProductIds.set(cKey, set);
        }
        set.add(product.id);
      }

      const mKey = normalizeAttributeCompareKey(variant.model);
      if (mKey) {
        let set = modelProductIds.get(mKey);
        if (!set) {
          set = new Set<string>();
          modelProductIds.set(mKey, set);
        }
        set.add(product.id);
      }
    }
  }

  let unusedColorsCount = 0;
  for (const c of params.colors) {
    const count = colorProductIds.get(normalizeAttributeCompareKey(c.name))?.size ?? 0;
    colorUsageById.set(c.id, count);
    if (count === 0) unusedColorsCount += 1;
  }

  let unusedModelsCount = 0;
  for (const m of params.models) {
    const count = modelProductIds.get(normalizeAttributeCompareKey(m.name))?.size ?? 0;
    modelUsageById.set(m.id, count);
    if (count === 0) unusedModelsCount += 1;
  }

  return {
    hasProductData: true,
    colorUsageById,
    modelUsageById,
    unusedColorsCount,
    unusedModelsCount,
  };
}

export interface AttributeDisplayItem<T extends { id: string; name: string } = { id: string; name: string }> {
  id: string;
  name: string;
  usageCount: number | null;
  raw: T;
}

export function filterAndSortAttributes<T extends { id: string; name: string }>(params: {
  items: ReadonlyArray<T>;
  usageById: Map<string, number>;
  hasProductData: boolean;
  search: string;
  sort: AttributeSort;
  unusedOnly: boolean;
}): AttributeDisplayItem<T>[] {
  const queryKey = normalizeAttributeCompareKey(params.search);

  const list: AttributeDisplayItem<T>[] = [];
  for (const item of params.items) {
    const cleanName = normalizeAttributeName(item.name);
    if (!cleanName) continue;
    const itemKey = normalizeAttributeCompareKey(cleanName);
    if (queryKey && !itemKey.includes(queryKey)) continue;

    const usageCount = params.hasProductData ? (params.usageById.get(item.id) ?? 0) : null;
    if (params.unusedOnly && params.hasProductData && (usageCount ?? 0) > 0) {
      continue;
    }

    list.push({
      id: item.id,
      name: cleanName,
      usageCount,
      raw: item,
    });
  }

  const effectiveSort: AttributeSort =
    !params.hasProductData && params.sort !== 'name_asc' ? 'name_asc' : params.sort;

  list.sort((a, b) => {
    if (effectiveSort === 'most_used') {
      const diff = (b.usageCount ?? 0) - (a.usageCount ?? 0);
      if (diff !== 0) return diff;
    } else if (effectiveSort === 'unused_first') {
      const diff = (a.usageCount ?? 0) - (b.usageCount ?? 0);
      if (diff !== 0) return diff;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });

  return list;
}
