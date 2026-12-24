import type { Product } from '../types';

export const PRODUCT_SKU_INDEX_COLLECTION = 'productSkuIndex';
export const PRODUCT_BARCODE_INDEX_COLLECTION = 'productBarcodeIndex';

export type DuplicateMatchReason = 'sku' | 'barcode' | 'name_brand_category';

export interface UniqueKeyEntry {
  kind: 'sku' | 'barcode';
  rawValue: string;
  docId: string;
  source: 'product' | 'variant';
}

export class DuplicateProductKeyError extends Error {
  public readonly kind: 'sku' | 'barcode';
  public readonly value: string;
  public readonly existingProductId: string;
  public readonly existingProductName: string;

  constructor(params: {
    kind: 'sku' | 'barcode';
    value: string;
    existingProductId: string;
    existingProductName?: string;
  }) {
    const label = params.kind === 'sku' ? 'SKU' : 'barcode';
    const namePart = params.existingProductName ? ` ("${params.existingProductName}")` : '';
    super(`A product with this ${label} already exists: ${params.value}${namePart}.`);
    this.name = 'DuplicateProductKeyError';
    this.kind = params.kind;
    this.value = params.value;
    this.existingProductId = params.existingProductId;
    this.existingProductName = params.existingProductName || '';
  }
}

export function isDuplicateProductKeyError(err: unknown): err is DuplicateProductKeyError {
  return (
    err instanceof DuplicateProductKeyError ||
    (Boolean(err) && typeof err === 'object' && (err as any).name === 'DuplicateProductKeyError')
  );
}

/**
 * Produces a deterministic, Firestore-safe document ID (<= 128 chars, [a-zA-Z0-9_-]).
 */
export function normalizeUniqueIndexDocId(kind: 'sku' | 'barcode', raw: string): string {
  const prefix = kind === 'sku' ? 'sku_' : 'bc_';
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return '';
  const maxBody = 128 - prefix.length;
  return `${prefix}${cleaned.slice(0, maxBody)}`;
}

/**
 * Generates one stable idempotency ID per Add Product form session.
 * Safe as a Firestore document ID (<= 128 chars, [a-zA-Z0-9_-]).
 */
export function generateProductIdempotencyId(nowMs: number = Date.now()): string {
  let rand = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(6);
      crypto.getRandomValues(bytes);
      rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {}
  if (!rand) {
    rand = Math.random().toString(36).slice(2, 14);
  }
  return `prd_${nowMs}_${rand}`;
}

export function sanitizeIdempotencyDocId(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.length > 128) return '';
  if (!/^[a-zA-Z0-9_-]+$/.test(s)) return '';
  return s;
}

/**
 * Extracts all unique SKU & barcode index keys owned by a product (main + active/all variants).
 * Deduplicated so a product never conflicts with itself.
 */
export function collectProductUniqueKeys(product: Partial<Product> | null | undefined): {
  skuKeys: UniqueKeyEntry[];
  barcodeKeys: UniqueKeyEntry[];
} {
  const skuMap = new Map<string, UniqueKeyEntry>();
  const barcodeMap = new Map<string, UniqueKeyEntry>();

  if (!product) {
    return { skuKeys: [], barcodeKeys: [] };
  }

  const pushKey = (
    map: Map<string, UniqueKeyEntry>,
    kind: 'sku' | 'barcode',
    raw: unknown,
    source: 'product' | 'variant'
  ) => {
    const trimmed = String(raw || '').trim().toUpperCase();
    if (!trimmed) return;
    const docId = normalizeUniqueIndexDocId(kind, trimmed);
    if (!docId || map.has(docId)) return;
    map.set(docId, { kind, rawValue: trimmed, docId, source });
  };

  pushKey(skuMap, 'sku', product.sku, 'product');
  pushKey(barcodeMap, 'barcode', product.barcodeValue, 'product');

  if (Array.isArray(product.variants)) {
    for (const v of product.variants) {
      if (!v) continue;
      pushKey(skuMap, 'sku', v.variantSku, 'variant');
      pushKey(barcodeMap, 'barcode', v.barcodeValue, 'variant');
    }
  }

  return {
    skuKeys: Array.from(skuMap.values()),
    barcodeKeys: Array.from(barcodeMap.values()),
  };
}

export function normalizeNameBrandCategorySignature(product: Partial<Product>): string {
  const norm = (s: unknown) =>
    String(s || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
  const name = norm(product.name);
  if (!name) return '';
  const brand = norm(product.brand);
  const category = norm(product.mainCategory || product.category);
  return `${name}||${brand}||${category}`;
}

export interface PendingDuplicateGroup {
  groupKey: string;
  reasons: DuplicateMatchReason[];
  matchValues: string[];
  products: Product[]; // sorted oldest -> newest by submittedAt || createdAt
  newestId: string;
  oldestId: string;
}

/**
 * Pure client-side duplicate detector operating strictly on the already-loaded list (0 reads).
 * Groups pending products sharing:
 *   1. Exact normalized SKU (main or variantSku)
 *   2. Exact normalized barcode (main or variant barcodeValue)
 *   3. Exact normalized name + brand + category
 */
export function findDuplicateGroupsInPending(products: Product[]): PendingDuplicateGroup[] {
  const n = products.length;
  if (n < 2) return [];

  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const skuOwners = new Map<string, number[]>();
  const barcodeOwners = new Map<string, number[]>();
  const sigOwners = new Map<string, number[]>();

  const register = (map: Map<string, number[]>, key: string, idx: number) => {
    if (!key) return;
    const arr = map.get(key);
    if (arr) arr.push(idx);
    else map.set(key, [idx]);
  };

  for (let i = 0; i < n; i++) {
    const p = products[i];
    const { skuKeys, barcodeKeys } = collectProductUniqueKeys(p);
    for (const sk of skuKeys) {
      register(skuOwners, sk.rawValue, i);
    }
    for (const bk of barcodeKeys) {
      register(barcodeOwners, bk.rawValue, i);
    }
    const sig = normalizeNameBrandCategorySignature(p);
    if (sig) {
      register(sigOwners, sig, i);
    }
  }

  const pairReasons = new Map<string, { reasons: Set<DuplicateMatchReason>; values: Set<string> }>();
  const addGroupLinks = (
    map: Map<string, number[]>,
    reason: DuplicateMatchReason
  ) => {
    map.forEach((indices, val) => {
      if (indices.length < 2) return;
      for (let i = 1; i < indices.length; i++) {
        union(indices[0], indices[i]);
      }
      for (const idx of indices) {
        const rootKey = String(idx);
        const existing = pairReasons.get(rootKey) || {
          reasons: new Set<DuplicateMatchReason>(),
          values: new Set<string>(),
        };
        existing.reasons.add(reason);
        existing.values.add(reason === 'name_brand_category' ? val.replace(/\|\|/g, ' · ') : val);
        pairReasons.set(rootKey, existing);
      }
    });
  };

  addGroupLinks(skuOwners, 'sku');
  addGroupLinks(barcodeOwners, 'barcode');
  addGroupLinks(sigOwners, 'name_brand_category');

  const clusters = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const list = clusters.get(r);
    if (list) list.push(i);
    else clusters.set(r, [i]);
  }

  const groups: PendingDuplicateGroup[] = [];
  clusters.forEach((indices, rootIdx) => {
    if (indices.length < 2) return;
    const reasonsSet = new Set<DuplicateMatchReason>();
    const valuesSet = new Set<string>();
    for (const idx of indices) {
      const info = pairReasons.get(String(idx));
      if (info) {
        info.reasons.forEach((r) => reasonsSet.add(r));
        info.values.forEach((v) => valuesSet.add(v));
      }
    }
    const sorted = indices
      .map((i) => products[i])
      .sort((a, b) => {
        const ta = Number(a.submittedAt || a.createdAt || 0);
        const tb = Number(b.submittedAt || b.createdAt || 0);
        if (ta !== tb) return ta - tb;
        return String(a.id).localeCompare(String(b.id));
      });
    const oldest = sorted[0];
    const newest = sorted[sorted.length - 1];
    groups.push({
      groupKey: `dup_${rootIdx}_${oldest.id}`,
      reasons: Array.from(reasonsSet),
      matchValues: Array.from(valuesSet).slice(0, 4),
      products: sorted,
      oldestId: oldest.id,
      newestId: newest.id,
    });
  });

  return groups.sort((a, b) => b.products.length - a.products.length);
}

export function getDuplicateProductIds(groups: PendingDuplicateGroup[]): Set<string> {
  const ids = new Set<string>();
  for (const g of groups) {
    for (const p of g.products) {
      ids.add(p.id);
    }
  }
  return ids;
}

export function pickKeepAndDeleteIds(
  group: PendingDuplicateGroup,
  mode: 'newest' | 'oldest' | 'selected',
  selectedKeepId?: string
): { keepId: string; deleteIds: string[] } {
  let keepId =
    mode === 'newest'
      ? group.newestId
      : mode === 'oldest'
      ? group.oldestId
      : selectedKeepId || '';

  if (!keepId || !group.products.some((p) => p.id === keepId)) {
    keepId = group.newestId;
  }

  return {
    keepId,
    deleteIds: group.products.filter((p) => p.id !== keepId).map((p) => p.id),
  };
}
