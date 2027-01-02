import {
  doc,
  getDoc,
  writeBatch,
} from '../firebase/meteredFirestore';
import { auth } from '../firebase/config';
import { db } from '../firebase/config';
import { dbCache, localStore, sanitizeData } from '../firebase/sessionProfile';
import { getCachedWebStoreVisibility } from '../firebase/webConfigDb';
import { perfTrackRead, perfTrackWrite } from './perfLogger';
import { resolveVariantSellingPrice } from './productVariants';
import { normalizeSubBrandCode } from './subBrands';
import type { Product, UserProfile, Variant } from '../types';
import type {
  PublicCatalogChunkDoc,
  PublicCatalogDoc,
  PublicCatalogProduct,
  PublicCatalogStockState,
  PublicCatalogVariant,
} from '../types/webStore';

export const PUBLIC_CATALOG_COLLECTION = 'public_catalog';
export const PUBLIC_CATALOG_VERSION = 1 as const;
export const PUBLIC_CATALOG_MAX_BYTES = 700 * 1024; // 700 KB guard per Firestore doc
export const PUBLIC_CATALOG_MAX_PRODUCTS_PER_DOC = 120;
export const PUBLIC_CATALOG_DEFAULT_LOW_STOCK_THRESHOLD = 3;
export const PUBLIC_CATALOG_DEBOUNCE_MS = 20_000; // 20 seconds
export const PUBLIC_CATALOG_SELF_HEAL_DELAY_MS = 20_000; // 20 seconds after startup load

/**
 * Keys that MUST NEVER appear anywhere inside a `public_catalog` document.
 * Exported for both runtime guards and automated deny-list verification tests.
 */
export const PUBLIC_CATALOG_FORBIDDEN_KEYS = [
  'costPrice',
  'purchasePrice',
  'landedCostTotal',
  'unitLandedCost',
  'chinaUnitCost',
  'shippingCost',
  'expectedProfit',
  'profit',
  'supplierUnitCost',
  'supplierId',
  'supplierName',
  'internalNotes',
  'notes',
  'actualShippingCost',
  'internationalFreight',
  'customsDuty',
  'localTransport',
  'handlingOther',
  'shippingExpenses',
  'lastPrice',
  'firstPrice',
  'barcode',
  'barcodeValue',
  'sku',
  'variantSku',
  'reservedQty',
  'reservedForPreOrders',
  'stock',
  'totalStock',
  'createdBy',
  'createdById',
  'submittedBy',
  'approvedBy',
  'rejectedBy',
  'editHistory',
  'deletionRequestedBy',
  'deletionRequestedAt',
  'deletionStatus',
  'reorderThreshold',
  'cost',
  'supplier',
] as const;

export interface BuildPublicCatalogConfig {
  subBrand: string;
  hiddenProductIds?: string[];
  updatedAt?: number;
  maxBytes?: number;
  maxProductsPerDoc?: number;
}

export interface BuiltPublicCatalogDocEntry {
  docId: string;
  data: PublicCatalogDoc | PublicCatalogChunkDoc;
  bytes: number;
}

export type PublicCatalogExclusionReasonCode =
  | 'missing_id'
  | 'hidden'
  | 'wrong_subbrand'
  | 'unapproved'
  | 'archived'
  | 'pending_deletion'
  | 'no_variants'
  | 'all_variants_inactive';

export interface PublicCatalogExcludedProduct {
  id: string;
  name: string;
  subBrand: string;
  status: string;
  reasons: PublicCatalogExclusionReasonCode[];
  reasonLabelsBn: string[];
}

export interface BuildPublicCatalogResult {
  subBrand: string;
  hash: string;
  productCount: number;
  chunkCount: number; // 0 when single doc; >= 1 when chunked into `${subBrand}_1..n`
  totalBytes: number;
  docs: BuiltPublicCatalogDocEntry[];
  staleChunkDocIds: string[];
  products: PublicCatalogProduct[];
  excludedProducts: PublicCatalogExcludedProduct[];
}

export interface RebuildPublicCatalogResult {
  subBrand: string;
  written: boolean;
  reason: 'updated' | 'unchanged' | 'no_cache' | 'skipped_error' | 'invalid_subbrand' | 'unauthorized_role';
  hash: string;
  productCount: number;
  chunkCount: number;
  readsUsed: number;
  writesUsed: number;
  excludedProducts?: PublicCatalogExcludedProduct[];
  error?: string;
}

export interface PublicCatalogMetaSummary {
  exists: boolean;
  subBrand: string;
  updatedAt: number;
  hash: string;
  productCount: number;
  chunkCount: number;
  docBytes: number;
}

const sessionHashBySubBrand = new Map<string, string>();
const sessionChunksBySubBrand = new Map<string, number>();
const inFlightBySubBrand = new Set<string>();
const pendingRerunBySubBrand = new Set<string>();
const debounceTimersBySubBrand = new Map<string, ReturnType<typeof setTimeout>>();

let activeSessionRoleProfile: Pick<UserProfile, 'id' | 'role' | 'status' | 'active'> | null | undefined = undefined;
const selfHealDoneSessionKeys = new Set<string>();
const selfHealTimersByKey = new Map<string, ReturnType<typeof setTimeout>>();

function isPrivilegedApprovedProfile(
  profile: Pick<UserProfile, 'role' | 'status' | 'active'> | null | undefined
): boolean {
  if (!profile) return false;
  const role = String(profile.role || '').trim().toLowerCase();
  const isPrivileged = role === 'admin' || role === 'superadmin' || role === 'super_admin';
  if (!isPrivileged) return false;
  const status = String(profile.status || 'approved').trim().toLowerCase();
  if (status !== 'approved') return false;
  if (profile.active === false) return false;
  return true;
}

/**
 * Registers the signed-in user's role/status so background catalog hooks
 * silently skip for Staff / Manager / unapproved sessions without Firestore calls.
 */
export function setPublicCatalogSessionRole(
  profile: Pick<UserProfile, 'id' | 'role' | 'status' | 'active'> | null | undefined
): void {
  activeSessionRoleProfile = profile
    ? {
        id: profile.id,
        role: profile.role,
        status: profile.status,
        active: profile.active,
      }
    : null;
}

export function isCurrentSessionAllowedToRebuildPublicCatalog(): boolean {
  if (activeSessionRoleProfile !== undefined) {
    return isPrivilegedApprovedProfile(activeSessionRoleProfile);
  }
  // Fallback when hooks fire before App.tsx explicitly called setPublicCatalogSessionRole
  try {
    const uid = auth?.currentUser?.uid;
    if (!uid) return false;
    const cached = localStore.get<UserProfile>('user_' + uid);
    return isPrivilegedApprovedProfile(cached);
  } catch {
    return false;
  }
}

export function resetPublicCatalogRuntimeForTests(): void {
  sessionHashBySubBrand.clear();
  sessionChunksBySubBrand.clear();
  inFlightBySubBrand.clear();
  pendingRerunBySubBrand.clear();
  debounceTimersBySubBrand.forEach((timer) => clearTimeout(timer));
  debounceTimersBySubBrand.clear();
  selfHealTimersByKey.forEach((timer) => clearTimeout(timer));
  selfHealTimersByKey.clear();
  selfHealDoneSessionKeys.clear();
  activeSessionRoleProfile = undefined;
}

export function getUtf8ByteLength(input: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(input).length;
  }
  return input.length;
}

/**
 * Deterministic 128-bit pure-JS hash (no Node crypto dependency so it runs identically
 * in Vite browser bundles and Node unit tests). Returns a 32-char lowercase hex string.
 */
export function computeDeterministicHash(input: string): string {
  const seeds = [0x811c9dc5, 0x9e3779b1, 0x85ebca6b, 0xc2b2ae35];
  const primes = [0x01000193, 0x27d4eb2f, 0x165667b1, 0x85ebca77];
  const h = [...seeds];

  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    for (let j = 0; j < 4; j += 1) {
      h[j] ^= code + j * 31;
      h[j] = Math.imul(h[j], primes[j]);
      h[j] ^= h[j] >>> (13 - j);
    }
  }

  for (let j = 0; j < 4; j += 1) {
    h[j] ^= input.length;
    h[j] = Math.imul(h[j], 0x85ebca6b);
    h[j] ^= h[j] >>> 13;
    h[j] = Math.imul(h[j], 0xc2b2ae35);
    h[j] ^= h[j] >>> 16;
  }

  return h.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
}

/**
 * Generates an ASCII kebab slug from `name` + "-" + first 6 chars of `id`.
 * If the ASCII kebab is empty (e.g., Bengali-only product name), returns `"product-" + id`.
 */
export function buildProductSlug(name: string, id: string): string {
  const cleanId = String(id || '').trim();
  const safeFullId = cleanId.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
  const asciiKebab = String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');

  if (!asciiKebab) {
    return `product-${safeFullId}`;
  }
  const shortId = safeFullId.replace(/[^a-z0-9]/g, '').slice(0, 6) || safeFullId.slice(0, 6);
  return `${asciiKebab}-${shortId}`;
}

/**
 * Resolves a variant's public stock state WITHOUT exposing exact stock numbers.
 * - available <= 0  => 'out'
 * - available <= threshold (variant.reorderThreshold if finite >= 0, else 3) => 'low'
 * - otherwise => 'in'
 */
export function resolvePublicVariantStockState(
  variant: Partial<Variant> | null | undefined
): PublicCatalogStockState {
  if (!variant) return 'out';
  const stock = Math.max(0, Math.floor(Number(variant.stock) || 0));
  const reserved = Math.max(0, Math.floor(Number(variant.reservedQty) || 0));
  const available = Math.max(0, stock - reserved);
  if (available <= 0) return 'out';

  const threshold =
    typeof variant.reorderThreshold === 'number' &&
    Number.isFinite(variant.reorderThreshold) &&
    variant.reorderThreshold >= 0
      ? variant.reorderThreshold
      : PUBLIC_CATALOG_DEFAULT_LOW_STOCK_THRESHOLD;

  return available <= threshold ? 'low' : 'in';
}

export function resolveProductOverallStockState(
  variants: Array<Pick<PublicCatalogVariant, 'stockState'>>
): PublicCatalogStockState {
  if (variants.some((v) => v.stockState === 'in')) return 'in';
  if (variants.some((v) => v.stockState === 'low')) return 'low';
  return 'out';
}

function buildPublicVariantDisplayName(v: Partial<Variant>): string {
  const color = String(v.color || '').trim();
  const model = String(v.model || '').trim();
  if (color && model && model.toLowerCase() !== 'standard') {
    return `${color} / ${model}`;
  }
  return color || model || 'Default';
}

/**
 * Allows ONLY valid HTTPS image URLs (ImageKit `https://ik.imagekit.io/...` or other `https://`).
 * Blocks `data:`, `blob:`, `javascript:`, relative paths, and insecure `http:` URLs.
 */
export function filterPublicImageUrls(
  product: Partial<Product> & Record<string, any>
): string[] {
  const candidates: unknown[] = [];
  if (Array.isArray(product.imageUrls)) candidates.push(...product.imageUrls);
  if (Array.isArray(product.images)) candidates.push(...product.images);

  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:') continue;
      seen.add(trimmed);
      result.push(trimmed);
    } catch {
      // Ignore malformed / relative / data URLs
    }
  }

  return result;
}

export function buildPublicCategoryPath(
  product: Partial<Product> & Record<string, any>
): string[] {
  const main = String(product.mainCategory || '').trim();
  const sub = String(product.subCategory || '').trim();
  const child = String(product.childCategory || '').trim();
  const pathParts = [main, sub, child].filter(Boolean);
  if (pathParts.length > 0) return pathParts;

  const fallback = String(product.category || '').trim();
  return fallback ? [fallback] : [];
}

function getNormalizedProductSubBrand(
  product: Partial<Product> & Record<string, any>
): string {
  return normalizeSubBrandCode(product.subBrand || product.subBrandId || '');
}

function diagnoseProductPublicCatalogExclusion(
  product: Partial<Product> & Record<string, any>,
  targetSubBrand: string,
  hiddenSet: Set<string>
): {
  eligible: boolean;
  reasons: PublicCatalogExclusionReasonCode[];
  reasonLabelsBn: string[];
} {
  const reasons: PublicCatalogExclusionReasonCode[] = [];
  const reasonLabelsBn: string[] = [];

  const cleanId = String(product.id || '').trim();
  if (!cleanId) {
    reasons.push('missing_id');
    reasonLabelsBn.push('আইডি নেই');
  }
  if (cleanId && hiddenSet.has(cleanId)) {
    reasons.push('hidden');
    reasonLabelsBn.push('লুকানো (দৃশ্যমানতা সেটিংস)');
  }

  const normalizedBrand = getNormalizedProductSubBrand(product);
  if (normalizedBrand !== targetSubBrand) {
    reasons.push('wrong_subbrand');
    reasonLabelsBn.push(
      normalizedBrand
        ? `সাব-ব্র্যান্ড ভিন্ন (${normalizedBrand})`
        : 'সাব-ব্র্যান্ড নেই'
    );
  }

  const status = String(product.status || 'approved').trim().toLowerCase();
  if (status !== 'approved') {
    reasons.push('unapproved');
    reasonLabelsBn.push(
      status === 'rejected'
        ? 'অননুমোদিত (প্রত্যাখ্যাত)'
        : 'অননুমোদিত (অনুমোদনের অপেক্ষায়)'
    );
  }

  if (Boolean(product.archived)) {
    reasons.push('archived');
    reasonLabelsBn.push('আর্কাইভ করা');
  }

  if (product.deletionStatus === 'pending_approval') {
    reasons.push('pending_deletion');
    reasonLabelsBn.push('মুছে ফেলার অপেক্ষায়');
  }

  const objectVariants = Array.isArray(product.variants)
    ? product.variants.filter((v) => v && typeof v === 'object')
    : [];
  if (objectVariants.length === 0) {
    reasons.push('no_variants');
    reasonLabelsBn.push('ভ্যারিয়েন্ট নেই');
  } else if (!objectVariants.some((v) => !v.inactive)) {
    reasons.push('all_variants_inactive');
    reasonLabelsBn.push('সব ভ্যারিয়েন্ট নিষ্ক্রিয়');
  }

  return {
    eligible: reasons.length === 0,
    reasons,
    reasonLabelsBn,
  };
}

/**
 * Pure diagnostic helper (0 Firestore reads): returns all products excluded from the
 * public catalog for `config.subBrand` along with machine codes and Bengali labels.
 */
export function inspectPublicCatalogExclusions(
  products: Array<Partial<Product> & Record<string, any>>,
  config: Pick<BuildPublicCatalogConfig, 'subBrand' | 'hiddenProductIds'>
): PublicCatalogExcludedProduct[] {
  const targetSubBrand = normalizeSubBrandCode(config.subBrand);
  if (!targetSubBrand) {
    throw new Error('subBrand is required for inspectPublicCatalogExclusions');
  }
  const hiddenSet = new Set(
    (config.hiddenProductIds || []).map((id) => String(id || '').trim()).filter(Boolean)
  );
  const excluded: PublicCatalogExcludedProduct[] = [];

  for (const raw of products || []) {
    if (!raw || typeof raw !== 'object') continue;
    const diag = diagnoseProductPublicCatalogExclusion(raw, targetSubBrand, hiddenSet);
    if (!diag.eligible) {
      excluded.push({
        id: String(raw.id || '').trim(),
        name: String(raw.name || 'Unnamed Product').trim(),
        subBrand: getNormalizedProductSubBrand(raw),
        status: String(raw.status || 'approved').trim().toLowerCase(),
        reasons: diag.reasons,
        reasonLabelsBn: diag.reasonLabelsBn,
      });
    }
  }

  excluded.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return excluded;
}

function assertNoForbiddenKeysDeep(value: unknown, pathPrefix: string = '$'): void {
  if (!value || typeof value !== 'object') return;
  const forbiddenSet = new Set<string>(PUBLIC_CATALOG_FORBIDDEN_KEYS);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoForbiddenKeysDeep(value[i], `${pathPrefix}[${i}]`);
    }
    return;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (forbiddenSet.has(key)) {
      throw new Error(`Forbidden key "${key}" detected in public catalog payload at ${pathPrefix}.${key}`);
    }
    assertNoForbiddenKeysDeep(record[key], `${pathPrefix}.${key}`);
  }
}

/**
 * Pure, deterministic builder for `public_catalog/{subBrand}` (and optional chunk docs).
 * Uses strict allow-list literals — never spreads raw `Product` or `Variant` objects.
 */
export function buildPublicCatalogDocs(
  products: Array<Partial<Product> & Record<string, any>>,
  config: BuildPublicCatalogConfig
): BuildPublicCatalogResult {
  const targetSubBrand = normalizeSubBrandCode(config.subBrand);
  if (!targetSubBrand) {
    throw new Error('subBrand is required for buildPublicCatalogDocs');
  }

  const maxBytes =
    typeof config.maxBytes === 'number' && config.maxBytes > 1024
      ? Math.floor(config.maxBytes)
      : PUBLIC_CATALOG_MAX_BYTES;
  const maxProductsPerDoc =
    typeof config.maxProductsPerDoc === 'number' && config.maxProductsPerDoc >= 1
      ? Math.floor(config.maxProductsPerDoc)
      : PUBLIC_CATALOG_MAX_PRODUCTS_PER_DOC;
  const updatedAt =
    typeof config.updatedAt === 'number' && Number.isFinite(config.updatedAt)
      ? config.updatedAt
      : Date.now();

  const hiddenSet = new Set(
    (config.hiddenProductIds || []).map((id) => String(id || '').trim()).filter(Boolean)
  );

  const publicProducts: PublicCatalogProduct[] = [];
  const excludedProducts: PublicCatalogExcludedProduct[] = [];

  for (const raw of products) {
    if (!raw || typeof raw !== 'object') continue;
    const diag = diagnoseProductPublicCatalogExclusion(raw, targetSubBrand, hiddenSet);
    if (!diag.eligible) {
      excludedProducts.push({
        id: String(raw.id || '').trim(),
        name: String(raw.name || 'Unnamed Product').trim(),
        subBrand: getNormalizedProductSubBrand(raw),
        status: String(raw.status || 'approved').trim().toLowerCase(),
        reasons: diag.reasons,
        reasonLabelsBn: diag.reasonLabelsBn,
      });
      continue;
    }

    const cleanId = String(raw.id || '').trim();
    const activeVariants = (raw.variants as Variant[]).filter(
      (v) => v && typeof v === 'object' && !v.inactive
    );

    const mappedVariants: PublicCatalogVariant[] = activeVariants.map((v, idx) => {
      const color = String(v.color || '').trim();
      const model = String(v.model || '').trim();
      const price = Math.max(0, resolveVariantSellingPrice(raw as Product, v));
      return {
        id: String(v.id || `v-${idx + 1}`).trim(),
        name: buildPublicVariantDisplayName(v),
        ...(color ? { color } : {}),
        ...(model ? { model } : {}),
        price,
        stockState: resolvePublicVariantStockState(v),
      };
    });

    const prices = mappedVariants.map((v) => v.price);
    const priceFrom = prices.length > 0 ? Math.min(...prices) : 0;
    const priceTo = prices.length > 0 ? Math.max(...prices) : 0;

    const name = String(raw.name || 'Unnamed Product').trim();
    const item: PublicCatalogProduct = {
      id: cleanId,
      slug: buildProductSlug(name, cleanId),
      name,
      categoryPath: buildPublicCategoryPath(raw),
      brand: String(raw.brand || '').trim(),
      description: String(raw.description || '').trim(),
      images: filterPublicImageUrls(raw),
      variants: mappedVariants,
      priceFrom,
      priceTo,
      stockState: resolveProductOverallStockState(mappedVariants),
      createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : 0,
    };

    publicProducts.push(item);
  }

  // Deterministic ordering keeps the content hash identical across cache/query order changes.
  publicProducts.sort((a, b) => a.id.localeCompare(b.id));
  excludedProducts.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  // Hash covers ONLY the public products payload (never updatedAt).
  const hash = computeDeterministicHash(JSON.stringify(publicProducts));

  const singleDoc: PublicCatalogDoc = {
    version: PUBLIC_CATALOG_VERSION,
    subBrand: targetSubBrand,
    updatedAt,
    hash,
    productCount: publicProducts.length,
    products: publicProducts,
  };
  const singleJson = JSON.stringify(singleDoc);
  const singleBytes = getUtf8ByteLength(singleJson);

  assertNoForbiddenKeysDeep(singleDoc);

  if (publicProducts.length <= maxProductsPerDoc && singleBytes <= maxBytes) {
    return {
      subBrand: targetSubBrand,
      hash,
      productCount: publicProducts.length,
      chunkCount: 0,
      totalBytes: singleBytes,
      docs: [
        {
          docId: targetSubBrand,
          data: singleDoc,
          bytes: singleBytes,
        },
      ],
      staleChunkDocIds: [],
      products: publicProducts,
      excludedProducts,
    };
  }

  // Chunk products so every chunk satisfies BOTH maxProductsPerDoc and maxBytes.
  const chunksProducts: PublicCatalogProduct[][] = [];
  let currentChunk: PublicCatalogProduct[] = [];

  const measureChunkBytes = (items: PublicCatalogProduct[], index: number, totalEst: number): number => {
    const sample: PublicCatalogChunkDoc = {
      version: PUBLIC_CATALOG_VERSION,
      subBrand: targetSubBrand,
      updatedAt,
      hash,
      chunkIndex: index,
      totalChunks: totalEst,
      productCount: items.length,
      products: items,
    };
    return getUtf8ByteLength(JSON.stringify(sample));
  };

  for (const prod of publicProducts) {
    const singleProdChunkBytes = measureChunkBytes([prod], 99, 99);
    if (singleProdChunkBytes > maxBytes) {
      throw new Error(
        `Single public catalog product "${prod.id}" (${singleProdChunkBytes} bytes) exceeds maxBytes (${maxBytes})`
      );
    }

    const candidate = [...currentChunk, prod];
    if (
      currentChunk.length > 0 &&
      (candidate.length > maxProductsPerDoc ||
        measureChunkBytes(candidate, chunksProducts.length + 1, 99) > maxBytes)
    ) {
      chunksProducts.push(currentChunk);
      currentChunk = [prod];
    } else {
      currentChunk = candidate;
    }
  }
  if (currentChunk.length > 0) {
    chunksProducts.push(currentChunk);
  }

  const totalChunks = chunksProducts.length;
  const metaDoc: PublicCatalogDoc = {
    version: PUBLIC_CATALOG_VERSION,
    subBrand: targetSubBrand,
    updatedAt,
    hash,
    productCount: publicProducts.length,
    chunks: totalChunks,
    products: [],
  };
  const metaBytes = getUtf8ByteLength(JSON.stringify(metaDoc));
  assertNoForbiddenKeysDeep(metaDoc);

  const docs: BuiltPublicCatalogDocEntry[] = [
    {
      docId: targetSubBrand,
      data: metaDoc,
      bytes: metaBytes,
    },
  ];
  let totalBytes = metaBytes;

  for (let i = 0; i < totalChunks; i += 1) {
    const chunkItems = chunksProducts[i];
    const chunkDoc: PublicCatalogChunkDoc = {
      version: PUBLIC_CATALOG_VERSION,
      subBrand: targetSubBrand,
      updatedAt,
      hash,
      chunkIndex: i + 1,
      totalChunks,
      productCount: chunkItems.length,
      products: chunkItems,
    };
    const chunkBytes = getUtf8ByteLength(JSON.stringify(chunkDoc));
    assertNoForbiddenKeysDeep(chunkDoc);
    if (chunkBytes > maxBytes) {
      throw new Error(
        `Public catalog chunk ${targetSubBrand}_${i + 1} (${chunkBytes} bytes) exceeds maxBytes (${maxBytes})`
      );
    }
    docs.push({
      docId: `${targetSubBrand}_${i + 1}`,
      data: chunkDoc,
      bytes: chunkBytes,
    });
    totalBytes += chunkBytes;
  }

  return {
    subBrand: targetSubBrand,
    hash,
    productCount: publicProducts.length,
    chunkCount: totalChunks,
    totalBytes,
    docs,
    staleChunkDocIds: [],
    products: publicProducts,
    excludedProducts,
  };
}

/**
 * Returns a compact public-facing signature for a product (including variant stockState,
 * NOT exact stock quantities). Used to decide whether a product mutation requires
 * rebuilding the public catalog.
 */
export function getPublicProductSignature(
  product: (Partial<Product> & Record<string, any>) | null | undefined
): string {
  if (!product || typeof product !== 'object') return 'null';
  const activeVariants = Array.isArray(product.variants)
    ? product.variants
        .filter((v) => v && typeof v === 'object' && !v.inactive)
        .map((v) => ({
          id: String(v.id || ''),
          name: buildPublicVariantDisplayName(v),
          price: Math.max(0, resolveVariantSellingPrice(product as Product, v)),
          stockState: resolvePublicVariantStockState(v),
        }))
        .sort((a, b) => a.id.localeCompare(b.id))
    : [];

  return JSON.stringify({
    subBrand: getNormalizedProductSubBrand(product),
    status: String(product.status || 'approved').trim().toLowerCase(),
    archived: Boolean(product.archived),
    deletionPending: product.deletionStatus === 'pending_approval',
    name: String(product.name || '').trim(),
    brand: String(product.brand || '').trim(),
    categoryPath: buildPublicCategoryPath(product),
    description: String(product.description || '').trim(),
    images: filterPublicImageUrls(product),
    variants: activeVariants,
  });
}

/**
 * Returns true ONLY if a product mutation affects any publicly visible field
 * (including approval/archive/deletion status, name, description, images, variant price,
 * or stockState transition). Pure raw-stock changes that stay within the same stockState
 * (e.g. 20 -> 19, both 'in') or internal-only edits (cost/SKU/barcode/notes) return false.
 */
export function shouldRebuildPublicCatalogForChange(
  oldProduct: (Partial<Product> & Record<string, any>) | null | undefined,
  newProduct: (Partial<Product> & Record<string, any>) | null | undefined
): boolean {
  return getPublicProductSignature(oldProduct) !== getPublicProductSignature(newProduct);
}

function readProductsFromExistingCaches(): Product[] | null {
  if (Array.isArray(dbCache.products) && dbCache.products.length > 0) {
    return dbCache.products;
  }
  const localActive = localStore.get<Product[]>('products_active');
  if (Array.isArray(localActive) && localActive.length > 0) {
    return localActive;
  }
  return null;
}

/**
 * Rebuilds and writes `public_catalog/{subBrand}` (and chunks if >700KB or >120 products)
 * using existing cached products with ZERO new listeners and AT MOST 1 Firestore read
 * (only when the previous hash isn't already in session memory).
 * Skips all writes when the computed content hash matches the previous hash.
 */
export async function getPublicCatalogMeta(subBrand: string = 'GZ'): Promise<PublicCatalogMetaSummary> {
  const targetSubBrand = normalizeSubBrandCode(subBrand) || 'GZ';
  const metaSnap = await getDoc(doc(db, PUBLIC_CATALOG_COLLECTION, targetSubBrand));
  perfTrackRead('publicCatalog/readMeta', 1);
  if (!metaSnap.exists()) {
    return {
      exists: false,
      subBrand: targetSubBrand,
      updatedAt: 0,
      hash: '',
      productCount: 0,
      chunkCount: 0,
      docBytes: 0,
    };
  }
  const data = metaSnap.data() as Record<string, any>;
  const hash = typeof data.hash === 'string' ? data.hash : '';
  const chunkCount =
    typeof data.chunks === 'number' && Number.isFinite(data.chunks) && data.chunks > 0
      ? Math.floor(data.chunks)
      : 0;
  sessionHashBySubBrand.set(targetSubBrand, hash);
  sessionChunksBySubBrand.set(targetSubBrand, chunkCount);
  return {
    exists: true,
    subBrand: targetSubBrand,
    updatedAt: Number(data.updatedAt) || 0,
    hash,
    productCount: Number(data.productCount) || 0,
    chunkCount,
    docBytes: getUtf8ByteLength(JSON.stringify(data)),
  };
}

export async function rebuildPublicCatalog(
  subBrand: string,
  options?: {
    products?: Array<Partial<Product> & Record<string, any>>;
    hiddenProductIds?: string[];
    forceReadMeta?: boolean;
    updatedAt?: number;
    skipRoleGuardForTest?: boolean;
  }
): Promise<RebuildPublicCatalogResult> {
  if (!options?.skipRoleGuardForTest && !isCurrentSessionAllowedToRebuildPublicCatalog()) {
    return {
      subBrand: normalizeSubBrandCode(subBrand) || '',
      written: false,
      reason: 'unauthorized_role',
      hash: '',
      productCount: 0,
      chunkCount: 0,
      readsUsed: 0,
      writesUsed: 0,
    };
  }

  const targetSubBrand = normalizeSubBrandCode(subBrand);
  if (!targetSubBrand || targetSubBrand === 'SAT') {
    return {
      subBrand: targetSubBrand || '',
      written: false,
      reason: 'invalid_subbrand',
      hash: '',
      productCount: 0,
      chunkCount: 0,
      readsUsed: 0,
      writesUsed: 0,
    };
  }

  if (inFlightBySubBrand.has(targetSubBrand)) {
    pendingRerunBySubBrand.add(targetSubBrand);
    return {
      subBrand: targetSubBrand,
      written: false,
      reason: 'unchanged',
      hash: sessionHashBySubBrand.get(targetSubBrand) || '',
      productCount: 0,
      chunkCount: sessionChunksBySubBrand.get(targetSubBrand) || 0,
      readsUsed: 0,
      writesUsed: 0,
    };
  }

  inFlightBySubBrand.add(targetSubBrand);
  let readsUsed = 0;
  let writesUsed = 0;

  try {
    const productsSource = options?.products ?? readProductsFromExistingCaches();
    if (!productsSource) {
      return {
        subBrand: targetSubBrand,
        written: false,
        reason: 'no_cache',
        hash: '',
        productCount: 0,
        chunkCount: 0,
        readsUsed: 0,
        writesUsed: 0,
      };
    }

    const hiddenIds =
      options?.hiddenProductIds ??
      getCachedWebStoreVisibility()?.hiddenProductIds ??
      [];

    const built = buildPublicCatalogDocs(productsSource, {
      subBrand: targetSubBrand,
      hiddenProductIds: hiddenIds,
      updatedAt: options?.updatedAt,
    });

    let prevHash = sessionHashBySubBrand.get(targetSubBrand);
    let prevChunks = sessionChunksBySubBrand.get(targetSubBrand) ?? 0;

    // Max 1 Firestore read to compare previous hash when session memory doesn't have it yet.
    if (prevHash === undefined || options?.forceReadMeta) {
      const metaSnap = await getDoc(doc(db, PUBLIC_CATALOG_COLLECTION, targetSubBrand));
      readsUsed += 1;
      perfTrackRead('publicCatalog/readMeta', 1);
      if (metaSnap.exists()) {
        const metaData = metaSnap.data() as Record<string, any>;
        prevHash = typeof metaData.hash === 'string' ? metaData.hash : '';
        prevChunks =
          typeof metaData.chunks === 'number' && Number.isFinite(metaData.chunks) && metaData.chunks > 0
            ? Math.floor(metaData.chunks)
            : 0;
        sessionHashBySubBrand.set(targetSubBrand, prevHash);
        sessionChunksBySubBrand.set(targetSubBrand, prevChunks);
      } else {
        prevHash = '';
        prevChunks = 0;
      }
    }

    if (prevHash && built.hash === prevHash) {
      return {
        subBrand: targetSubBrand,
        written: false,
        reason: 'unchanged',
        hash: built.hash,
        productCount: built.productCount,
        chunkCount: built.chunkCount,
        readsUsed,
        writesUsed: 0,
        excludedProducts: built.excludedProducts,
      };
    }

    const batch = writeBatch(db);
    for (const entry of built.docs) {
      batch.set(doc(db, PUBLIC_CATALOG_COLLECTION, entry.docId), sanitizeData(entry.data));
      writesUsed += 1;
    }

    // Remove obsolete chunk docs if chunk count shrunk.
    if (prevChunks > built.chunkCount) {
      for (let i = built.chunkCount + 1; i <= prevChunks; i += 1) {
        batch.delete(doc(db, PUBLIC_CATALOG_COLLECTION, `${targetSubBrand}_${i}`));
        writesUsed += 1;
      }
    }

    await batch.commit();
    perfTrackWrite('publicCatalog/rebuild', writesUsed);

    sessionHashBySubBrand.set(targetSubBrand, built.hash);
    sessionChunksBySubBrand.set(targetSubBrand, built.chunkCount);

    return {
      subBrand: targetSubBrand,
      written: true,
      reason: 'updated',
      hash: built.hash,
      productCount: built.productCount,
      chunkCount: built.chunkCount,
      readsUsed,
      writesUsed,
      excludedProducts: built.excludedProducts,
    };
  } catch (err: any) {
    console.warn(`[publicCatalog] Non-blocking rebuild failed for ${targetSubBrand}:`, err?.message || err);
    return {
      subBrand: targetSubBrand,
      written: false,
      reason: 'skipped_error',
      hash: '',
      productCount: 0,
      chunkCount: 0,
      readsUsed,
      writesUsed: 0,
      error: err?.message || String(err),
    };
  } finally {
    inFlightBySubBrand.delete(targetSubBrand);
    if (pendingRerunBySubBrand.delete(targetSubBrand)) {
      schedulePublicCatalogRebuild(targetSubBrand, 'pending_rerun');
    }
  }
}

/**
 * Schedules a non-blocking, 20-second debounced background rebuild for a sub-brand.
 * Failures are swallowed and logged so primary product/stock saves are never affected.
 */
export function schedulePublicCatalogRebuild(subBrand: string, _reason?: string): void {
  if (!isCurrentSessionAllowedToRebuildPublicCatalog()) return;
  const targetSubBrand = normalizeSubBrandCode(subBrand);
  if (!targetSubBrand || targetSubBrand === 'SAT') return;

  const existing = debounceTimersBySubBrand.get(targetSubBrand);
  if (existing) {
    clearTimeout(existing);
  }

  const timer = setTimeout(() => {
    debounceTimersBySubBrand.delete(targetSubBrand);
    if (!isCurrentSessionAllowedToRebuildPublicCatalog()) return;
    void rebuildPublicCatalog(targetSubBrand).catch(() => {});
  }, PUBLIC_CATALOG_DEBOUNCE_MS);

  debounceTimersBySubBrand.set(targetSubBrand, timer);
}

/**
 * Checks whether a product mutation affects publicly visible catalog fields (including
 * stockState transitions, NOT raw stock quantity changes) and schedules a debounced
 * rebuild for the affected sub-brand(s). Silently skipped for non-Admin/Super Admin sessions.
 * Never throws.
 */
export function maybeSchedulePublicCatalogRebuildOnProductChange(
  oldProduct: (Partial<Product> & Record<string, any>) | null | undefined,
  newProduct: (Partial<Product> & Record<string, any>) | null | undefined,
  reason?: string
): boolean {
  try {
    if (!isCurrentSessionAllowedToRebuildPublicCatalog()) {
      return false;
    }
    if (!shouldRebuildPublicCatalogForChange(oldProduct, newProduct)) {
      return false;
    }
    const brands = new Set<string>();
    const oldBrand = oldProduct ? getNormalizedProductSubBrand(oldProduct) : '';
    const newBrand = newProduct ? getNormalizedProductSubBrand(newProduct) : '';
    if (oldBrand && oldBrand !== 'SAT') brands.add(oldBrand);
    if (newBrand && newBrand !== 'SAT') brands.add(newBrand);

    brands.forEach((b) => schedulePublicCatalogRebuild(b, reason));
    return brands.size > 0;
  } catch {
    return false;
  }
}

/**
 * Admin / Super Admin startup self-heal:
 * Runs at most ONCE per session per user after products are loaded, delayed by 20s.
 * Builds from existing cached products and compares hash against `public_catalog/{subBrand}`
 * (max 1 Firestore read). Writes ONLY if hash differs; writes nothing if unchanged.
 */
export function schedulePublicCatalogStartupSelfHeal(options?: {
  subBrand?: string;
  delayMs?: number;
  products?: Array<Partial<Product> & Record<string, any>>;
  onExecute?: (subBrand: string) => Promise<void> | void;
}): boolean {
  if (!isCurrentSessionAllowedToRebuildPublicCatalog()) {
    return false;
  }
  const targetSubBrand = normalizeSubBrandCode(options?.subBrand || 'GZ') || 'GZ';
  const uid = activeSessionRoleProfile?.id || auth?.currentUser?.uid || 'admin';
  const sessionKey = `${uid}:${targetSubBrand}`;
  const storageKey = `sat_public_catalog_heal_${sessionKey}`;

  if (selfHealDoneSessionKeys.has(sessionKey)) {
    return false;
  }
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(storageKey) === '1') {
      selfHealDoneSessionKeys.add(sessionKey);
      return false;
    }
  } catch {}

  const productsSource = options?.products ?? readProductsFromExistingCaches();
  if (!productsSource || productsSource.length === 0) {
    return false;
  }

  selfHealDoneSessionKeys.add(sessionKey);
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(storageKey, '1');
    }
  } catch {}

  const delayMs =
    typeof options?.delayMs === 'number' && options.delayMs >= 0
      ? options.delayMs
      : PUBLIC_CATALOG_SELF_HEAL_DELAY_MS;

  const timer = setTimeout(() => {
    selfHealTimersByKey.delete(sessionKey);
    if (!isCurrentSessionAllowedToRebuildPublicCatalog()) return;
    if (options?.onExecute) {
      void Promise.resolve(options.onExecute(targetSubBrand)).catch(() => {});
      return;
    }
    void rebuildPublicCatalog(targetSubBrand, {
      products: options?.products,
      forceReadMeta: false,
    }).catch(() => {});
  }, delayMs);

  selfHealTimersByKey.set(sessionKey, timer);
  return true;
}
