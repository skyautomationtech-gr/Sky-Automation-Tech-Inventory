import {
  collection,
  doc,
  getDocs,
  limit,
  query,
  writeBatch,
  type Transaction,
} from '../firebase/meteredFirestore';
import { db } from '../firebase/config';
import { sanitizeData } from '../firebase/sessionProfile';
import { imgUrl } from './imgUrl';
import { perfTrackRead, perfTrackWrite } from './perfLogger';
import { resolveVariantSellingPrice } from './productVariants';
import type { Product, Variant } from '../types';

export const STAFF_CATALOG_COLLECTION = 'staff_catalog';
export const REBUILD_MAX_PRODUCTS_READ = 200;
export const REBUILD_MAX_MIRRORS_READ = 200;
export const REBUILD_MAX_TOTAL_READS = REBUILD_MAX_PRODUCTS_READ + REBUILD_MAX_MIRRORS_READ; // 400 hard cap

/**
 * Strict allow-list keys permitted in `staff_catalog/{productId}`.
 * Any cost, profit, supplier, or internal-note field MUST NEVER appear here.
 */
export const STAFF_CATALOG_ALLOWED_KEYS = [
  'productId',
  'name',
  'sku',
  'brand',
  'category',
  'model',
  'imageUrl',
  'subBrand',
  'variants',
  'totalStock',
  'firstPrice',
  'lastPrice',
  'active',
  'updatedAt',
] as const;

export const STAFF_CATALOG_FORBIDDEN_KEYS = [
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
] as const;

export interface StaffCatalogVariant {
  id: string;
  name: string;
  color: string;
  model: string;
  stock: number;
  /** Optional effective Viewer starting price (omitted when unset) */
  firstPrice?: number;
  /** Optional effective Viewer floor price (omitted when unset) */
  lastPrice?: number;
}

export interface StaffCatalogItem {
  productId: string;
  name: string;
  sku: string;
  brand: string;
  category: string;
  model: string;
  imageUrl: string;
  subBrand: string;
  variants: StaffCatalogVariant[];
  totalStock: number;
  firstPrice?: number | null;
  lastPrice?: number | null;
  active: boolean;
  updatedAt: number;
}

export interface ViewerPriceValidationResult {
  valid: boolean;
  firstPrice: number | null;
  lastPrice: number | null;
  firstPriceError?: string;
  lastPriceError?: string;
}

/**
 * Parses an optional Viewer price field.
 * Empty/null/undefined => null (displayed as "দাম সেট হয়নি" in Viewer app).
 */
export function parseOptionalPrice(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return NaN;
  return num;
}

function parseValidNonNegativePrice(value: unknown): number | null {
  const parsed = parseOptionalPrice(value);
  if (parsed === null || !Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

/**
 * Shared single-source-of-truth resolver for effective Viewer (Mobile Sales) prices:
 *   - firstPrice always derives from effective Selling Price (variant -> product fallback)
 *   - lastPrice keeps existing fallback (variant.lastPrice ?? legacy product.lastPrice ?? null)
 * Legacy `variant.firstPrice` / `product.firstPrice` are ignored here without deleting them from Firestore.
 */
export function getEffectiveVariantPrices(
  product?: Partial<Pick<Product, 'sellingPrice' | 'firstPrice' | 'lastPrice'>> | null,
  variant?: Partial<Pick<Variant, 'sellingPrice' | 'sameAsProductPrice' | 'firstPrice' | 'lastPrice'>> | null
): { firstPrice: number | null; lastPrice: number | null } {
  const hasVariantSell = parseValidNonNegativePrice(variant?.sellingPrice) !== null;
  const parsedProductSell = parseValidNonNegativePrice(product?.sellingPrice);
  const resolvedFirst =
    hasVariantSell || parsedProductSell !== null
      ? parseValidNonNegativePrice(
          resolveVariantSellingPrice(parsedProductSell ?? 0, variant)
        )
      : null;
  const vLast = parseValidNonNegativePrice(variant?.lastPrice);
  const pLast = parseValidNonNegativePrice(product?.lastPrice);
  return {
    firstPrice: resolvedFirst,
    lastPrice: vLast ?? pLast ?? null,
  };
}

/**
 * Validates optional Viewer pricing fields:
 * - `firstPriceRaw` represents Selling Price (starting price in Viewer)
 * - `lastPriceRaw` may be blank
 * - Both must be >= 0 when provided
 * - When both are provided, `lastPrice <= sellingPrice`
 */
export function validateViewerPrices(
  firstPriceRaw: unknown,
  lastPriceRaw: unknown
): ViewerPriceValidationResult {
  const firstParsed = parseOptionalPrice(firstPriceRaw);
  const lastParsed = parseOptionalPrice(lastPriceRaw);

  let firstPriceError: string | undefined;
  let lastPriceError: string | undefined;

  if (firstParsed !== null) {
    if (Number.isNaN(firstParsed)) {
      firstPriceError = 'Selling Price অবশ্যই সঠিক সংখ্যা হতে হবে।';
    } else if (firstParsed < 0) {
      firstPriceError = 'Selling Price ০ বা তার বেশি হতে হবে।';
    }
  }

  if (lastParsed !== null) {
    if (Number.isNaN(lastParsed)) {
      lastPriceError = 'Last Price অবশ্যই সঠিক সংখ্যা হতে হবে।';
    } else if (lastParsed < 0) {
      lastPriceError = 'Last Price ০ বা তার বেশি হতে হবে।';
    }
  }

  if (!firstPriceError && !lastPriceError && firstParsed !== null && lastParsed !== null) {
    if (lastParsed > firstParsed) {
      lastPriceError = 'Last Price, Selling Price-এর বেশি হতে পারবে না';
    }
  }

  return {
    valid: !firstPriceError && !lastPriceError,
    firstPrice: firstParsed !== null && !Number.isNaN(firstParsed) && firstParsed >= 0 ? firstParsed : null,
    lastPrice: lastParsed !== null && !Number.isNaN(lastParsed) && lastParsed >= 0 ? lastParsed : null,
    ...(firstPriceError ? { firstPriceError } : {}),
    ...(lastPriceError ? { lastPriceError } : {}),
  };
}

function buildVariantDisplayName(v: Partial<Variant>): string {
  const color = String(v.color || '').trim();
  const model = String(v.model || '').trim();
  if (color && model && model.toLowerCase() !== 'standard') {
    return `${color} / ${model}`;
  }
  return color || model || 'Default';
}

function pickThumbnailUrl(data: Partial<Product> & Record<string, any>): string {
  if (Array.isArray(data.imageThumbs) && typeof data.imageThumbs[0] === 'string' && data.imageThumbs[0].trim()) {
    return data.imageThumbs[0].trim();
  }
  const raw =
    (Array.isArray(data.imageUrls) && typeof data.imageUrls[0] === 'string' && data.imageUrls[0].trim()) ||
    (Array.isArray(data.images) && typeof data.images[0] === 'string' && data.images[0].trim()) ||
    '';
  if (!raw) return '';
  return imgUrl(raw, 'thumb') || raw;
}

export function buildStaffCatalogStockPatch(
  productData: Partial<Product> & Record<string, any>,
  nowTs: number = Date.now()
): { variants: StaffCatalogVariant[]; totalStock: number; updatedAt: number } {
  const rawVariants: any[] = Array.isArray(productData.variants) ? productData.variants : [];
  const activeRawVariants = rawVariants.filter((v) => v && !v.inactive);

  const variants: StaffCatalogVariant[] = activeRawVariants.map((v, idx) => {
    const eff = getEffectiveVariantPrices(productData, v);
    return {
      id: String(v.id || `v-${idx + 1}`),
      name: buildVariantDisplayName(v),
      color: String(v.color || 'Default').trim(),
      model: String(v.model || 'Standard').trim(),
      stock: Math.max(0, Math.round(Number(v.stock) || 0)),
      ...(eff.firstPrice !== null ? { firstPrice: eff.firstPrice } : {}),
      ...(eff.lastPrice !== null ? { lastPrice: eff.lastPrice } : {}),
    };
  });

  const totalStock =
    activeRawVariants.length > 0
      ? variants.reduce((sum, v) => sum + v.stock, 0)
      : Math.max(0, Math.round(Number(productData.totalStock) || 0));

  return {
    variants,
    totalStock,
    updatedAt: Number.isFinite(nowTs) ? nowTs : Date.now(),
  };
}

/**
 * STRICT ALLOW-LIST builder for `staff_catalog/{productId}`.
 * NEVER spreads or copies the full product object — picks only public sales fields.
 * Cost, landed cost, profit, supplier, and internal notes are strictly excluded.
 * Each active variant carries its effective `firstPrice`/`lastPrice` (omitted when unset).
 * Top-level `firstPrice`/`lastPrice` hold the minimum effective price across active
 * variants (for "থেকে ৳X" display; omitted when no variant has a price).
 */
export function buildStaffCatalogDoc(
  productId: string,
  productData: Partial<Product> & Record<string, any>,
  nowTs: number = Date.now()
): StaffCatalogItem {
  const cleanId = String(productId || productData.id || '').trim();
  const { variants, totalStock, updatedAt } = buildStaffCatalogStockPatch(productData, nowTs);

  const primaryModel = String(
    (typeof productData.model === 'string' && productData.model.trim()) ||
      variants[0]?.model ||
      ''
  ).trim();

  // Top-level prices are strictly the minimum across active variants for "থেকে ৳X" display.
  // If there are no active variants, fall back to valid legacy product-level values.
  const variantFirstPrices = variants
    .map((v) => v.firstPrice)
    .filter((p): p is number => typeof p === 'number' && Number.isFinite(p) && p >= 0);
  const variantLastPrices = variants
    .map((v) => v.lastPrice)
    .filter((p): p is number => typeof p === 'number' && Number.isFinite(p) && p >= 0);

  const firstPrice =
    variantFirstPrices.length > 0
      ? Math.min(...variantFirstPrices)
      : variants.length === 0
        ? parseValidNonNegativePrice(productData.sellingPrice)
        : null;
  const lastPrice =
    variantLastPrices.length > 0
      ? Math.min(...variantLastPrices)
      : variants.length === 0
        ? parseValidNonNegativePrice(productData.lastPrice)
        : null;

  const status = String(productData.status || 'approved');
  const archived = Boolean(productData.archived);
  const active = status === 'approved' && !archived;

  // Brand-new literal object built solely from allow-listed fields
  const docObj: StaffCatalogItem = {
    productId: cleanId,
    name: String(productData.name || 'Unnamed Product').trim(),
    sku: String(productData.sku || '').trim(),
    brand: String(productData.brand || '').trim(),
    category: String(productData.category || productData.mainCategory || '').trim(),
    model: primaryModel,
    imageUrl: pickThumbnailUrl(productData),
    subBrand: String(productData.subBrand || productData.subBrandId || '').trim(),
    variants,
    totalStock,
    ...(firstPrice !== null ? { firstPrice } : {}),
    ...(lastPrice !== null ? { lastPrice } : {}),
    active,
    updatedAt,
  };

  return docObj;
}

/**
 * Writes the full allow-listed `staff_catalog/{productId}` mirror inside an existing
 * Firestore transaction with ZERO extra reads (for Admin product changes or new product creates).
 */
export function writeStaffCatalogMirrorInTxn(
  txn: Transaction,
  productId: string,
  productData: Partial<Product> & Record<string, any>,
  nowTs: number = Date.now()
): StaffCatalogItem {
  const cleanId = String(productId || '').trim();
  const mirror = buildStaffCatalogDoc(cleanId, productData, nowTs);
  txn.set(doc(db, STAFF_CATALOG_COLLECTION, cleanId), sanitizeData(mirror));
  return mirror;
}

/**
 * Stock-only mirror update (`variants`, `totalStock`, `updatedAt`) inside an existing
 * Firestore transaction with ZERO extra reads. Satisfies strict staff update rules where
 * `firstPrice`, `lastPrice`, and `active` must remain untouched.
 */
export function updateStaffCatalogStockInTxn(
  txn: Transaction,
  productId: string,
  productData: Partial<Product> & Record<string, any>,
  nowTs: number = Date.now()
): { variants: StaffCatalogVariant[]; totalStock: number; updatedAt: number } {
  const cleanId = String(productId || '').trim();
  const patch = buildStaffCatalogStockPatch(productData, nowTs);
  txn.update(doc(db, STAFF_CATALOG_COLLECTION, cleanId), sanitizeData(patch));
  return patch;
}

/**
 * Global non-blocking warning emitter so mirror write failures log & show a
 * warning toast/banner without ever blocking the main product save or stock update.
 */
export const STAFF_CATALOG_WARNING_EVENT = 'sat-staff-catalog-warning';

export function emitStaffCatalogWarning(message: string, err?: unknown): void {
  console.warn(`[staffCatalog] ${message}`, err || '');
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(
        new CustomEvent(STAFF_CATALOG_WARNING_EVENT, { detail: { message } })
      );
    } catch {
      // Ignore event dispatch errors in non-browser/test envs
    }
  }
}

export function isLikelyMirrorPermissionOrRuleError(err: unknown): boolean {
  const code = String((err as any)?.code || '').toLowerCase();
  const msg = String((err as any)?.message || '').toLowerCase();
  return (
    code === 'permission-denied' ||
    code === 'permissions-denied' ||
    code === 'not-found' ||
    msg.includes('permission-denied') ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('no document to update') ||
    msg.includes('staff_catalog')
  );
}

/**
 * Helper to execute a Firestore transaction with `staff_catalog` mirroring enabled.
 * If the transaction fails with a permission error (e.g. live rules don't include
 * `staff_catalog` yet), retries the EXACT SAME transaction without mirror writes
 * so the main product/stock/order save is never blocked, and emits a warning.
 */
export async function runWithNonBlockingStaffCatalogMirror<T>(
  label: string,
  runner: (includeMirror: boolean) => Promise<T>
): Promise<T> {
  try {
    return await runner(true);
  } catch (err) {
    if (!isLikelyMirrorPermissionOrRuleError(err)) {
      throw err;
    }
    const result = await runner(false);
    emitStaffCatalogWarning(
      `মূল প্রোডাক্ট/স্টক আপডেট হয়েছে, তবে staff_catalog মিরর আপডেট ব্যর্থ হয়েছে (${label})। rules আপডেট বা Rebuild করুন।`,
      err
    );
    return result;
  }
}

export interface StaffCatalogRebuildPreview {
  productsScanned: number;
  existingMirrorsScanned: number;
  readsUsed: number;
  readCapReached: boolean;
  toCreate: number;
  toUpdate: number;
  toDeactivate: number;
  activeCount: number;
  inactiveCount: number;
  productDocs: Array<{ id: string; mirror: StaffCatalogItem; isNew: boolean }>;
  orphanMirrorIds: string[];
}

export interface StaffCatalogRebuildResult {
  created: number;
  updated: number;
  deactivated: number;
  readsUsed: number;
}

/**
 * Pure diff helper for previewing a `staff_catalog` rebuild (easy to unit test).
 * Never deletes orphan mirrors — marks them `active: false`.
 */
export function computeStaffCatalogRebuildPlan(
  products: Array<{ id: string; data: Record<string, any> }>,
  existingMirrorIds: string[],
  nowTs: number = Date.now()
): Omit<StaffCatalogRebuildPreview, 'readsUsed' | 'readCapReached'> {
  const existingSet = new Set(existingMirrorIds.map((id) => String(id || '').trim()).filter(Boolean));
  const productIdSet = new Set<string>();

  const productDocs: Array<{ id: string; mirror: StaffCatalogItem; isNew: boolean }> = [];
  let toCreate = 0;
  let toUpdate = 0;
  let activeCount = 0;
  let inactiveCount = 0;

  for (const row of products) {
    const cleanId = String(row.id || '').trim();
    if (!cleanId) continue;
    productIdSet.add(cleanId);
    const mirror = buildStaffCatalogDoc(cleanId, row.data, nowTs);
    const isNew = !existingSet.has(cleanId);
    if (isNew) toCreate += 1;
    else toUpdate += 1;
    if (mirror.active) activeCount += 1;
    else inactiveCount += 1;
    productDocs.push({ id: cleanId, mirror, isNew });
  }

  const orphanMirrorIds = Array.from(existingSet).filter((id) => !productIdSet.has(id));

  return {
    productsScanned: productDocs.length,
    existingMirrorsScanned: existingSet.size,
    toCreate,
    toUpdate,
    toDeactivate: orphanMirrorIds.length,
    activeCount,
    inactiveCount,
    productDocs,
    orphanMirrorIds,
  };
}

/**
 * Bounded preview loader (HARD CAP: 400 reads = 200 products + 200 staff_catalog).
 * Only called when Super Admin explicitly clicks "Preview Rebuild".
 */
export async function previewStaffCatalogRebuild(): Promise<StaffCatalogRebuildPreview> {
  const [productsSnap, mirrorsSnap] = await Promise.all([
    getDocs(query(collection(db, 'products'), limit(REBUILD_MAX_PRODUCTS_READ))),
    getDocs(query(collection(db, STAFF_CATALOG_COLLECTION), limit(REBUILD_MAX_MIRRORS_READ))),
  ]);

  const readsUsed = productsSnap.size + mirrorsSnap.size;
  perfTrackRead('staffCatalog/rebuildPreview', readsUsed);

  const products = productsSnap.docs.map((d) => ({
    id: d.id,
    data: (d.data() || {}) as Record<string, any>,
  }));
  const existingMirrorIds = mirrorsSnap.docs.map((d) => d.id);
  const readCapReached =
    productsSnap.size >= REBUILD_MAX_PRODUCTS_READ ||
    mirrorsSnap.size >= REBUILD_MAX_MIRRORS_READ;

  const plan = computeStaffCatalogRebuildPlan(products, existingMirrorIds, Date.now());
  return {
    ...plan,
    readsUsed,
    readCapReached,
  };
}

/**
 * Executes a `staff_catalog` rebuild from a confirmed preview plan.
 * Writes in Firestore batches (<= 400 ops per batch). Zero deletes — orphaned mirrors
 * are updated with `{ active: false, updatedAt }` only.
 */
export async function executeStaffCatalogRebuild(
  preview: StaffCatalogRebuildPreview
): Promise<StaffCatalogRebuildResult> {
  const nowTs = Date.now();
  const ops: Array<{ type: 'set' | 'deactivate'; id: string; mirror?: StaffCatalogItem }> = [
    ...preview.productDocs.map((p) => ({
      type: 'set' as const,
      id: p.id,
      mirror: { ...p.mirror, updatedAt: nowTs },
    })),
    ...preview.orphanMirrorIds.map((id) => ({
      type: 'deactivate' as const,
      id,
    })),
  ];

  const BATCH_LIMIT = 400;
  for (let i = 0; i < ops.length; i += BATCH_LIMIT) {
    const chunk = ops.slice(i, i + BATCH_LIMIT);
    const batch = writeBatch(db);
    for (const op of chunk) {
      const ref = doc(db, STAFF_CATALOG_COLLECTION, op.id);
      if (op.type === 'set' && op.mirror) {
        batch.set(ref, sanitizeData(op.mirror));
      } else {
        batch.set(ref, { active: false, updatedAt: nowTs }, { merge: true });
      }
    }
    await batch.commit();
  }

  perfTrackWrite('staffCatalog/rebuildExecute', ops.length);

  return {
    created: preview.toCreate,
    updated: preview.toUpdate,
    deactivated: preview.toDeactivate,
    readsUsed: preview.readsUsed,
  };
}
