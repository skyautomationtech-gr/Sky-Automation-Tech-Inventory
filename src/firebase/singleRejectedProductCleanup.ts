/**
 * One-time safe deletion tool for ONE hardcoded rejected product:
 *   products/xSlwFuiy9ooNrr2UoPLs (SKU SAT-MTA-RIL-001, RIMLO C01 80W ক্যাবল)
 *
 * STRICT SAFETY GUARANTEES:
 *  - Target document ID is hardcoded (cannot delete any other product).
 *  - Super Admin only (assertSuperAdmin).
 *  - Preview is 100% read-only; reference scan is hard-capped at 50 docs across
 *    orders, invoices, stockLogs, preOrders, and stockPurchases.
 *  - Delete is allowed ONLY when ALL hard gates pass:
 *      1) Product exists at products/xSlwFuiy9ooNrr2UoPLs
 *      2) status === 'rejected'
 *      3) 0 references found across orders / invoices / stockLogs / preOrders / stockPurchases
 *         (and 0 scan errors)
 *  - If status === 'rejected' and stock > 0, deletion additionally requires a second
 *    explicit confirmation checkbox (`confirmNonZeroStock: true`).
 *  - Delete commits in ONE writeBatch touching ONLY:
 *      - products/xSlwFuiy9ooNrr2UoPLs
 *      - productSkuIndex/* docs owned by xSlwFuiy9ooNrr2UoPLs
 *      - productBarcodeIndex/* docs owned by xSlwFuiy9ooNrr2UoPLs
 *  - NEVER touches dashboard_summary, counters, or any Finance data/collections.
 */
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runWithMaintenanceExemption,
  where,
  writeBatch,
} from './meteredFirestore';
import { db } from './config';
import { isPermanentSuperAdminEmail } from './sessionProfile';
import {
  PRODUCT_BARCODE_INDEX_COLLECTION,
  PRODUCT_SKU_INDEX_COLLECTION,
  collectProductUniqueKeys,
  normalizeUniqueIndexDocId,
} from '../utils/pendingDuplicates';
import type { Product, UserProfile } from '../types';

export const TARGET_REJECTED_PRODUCT_ID = 'xSlwFuiy9ooNrr2UoPLs' as const;
export const TARGET_REJECTED_PRODUCT_SKU = 'SAT-MTA-RIL-001' as const;
export const TARGET_REJECTED_PRODUCT_NAME_HINT = 'RIMLO C01 80W ক্যাবল' as const;

export const MAX_REFERENCE_SCAN_TOTAL_DOCS = 50;

export const REFERENCE_COLLECTION_LIMITS = {
  orders: 12,
  invoices: 12,
  stockLogs: 10,
  preOrders: 10,
  stockPurchases: 6,
} as const;
// 12 + 12 + 10 + 10 + 6 === 50

export type ReferenceCollectionName = keyof typeof REFERENCE_COLLECTION_LIMITS;

export const REFERENCE_COLLECTIONS: readonly ReferenceCollectionName[] = [
  'orders',
  'invoices',
  'stockLogs',
  'preOrders',
  'stockPurchases',
] as const;

export interface TargetProductSummary {
  id: string;
  name: string;
  sku: string;
  status: string;
  archived: boolean;
  totalStockField: number;
  variantStockSum: number;
  hasNonZeroVariantStock: boolean;
  effectiveStock: number;
  reservedQty: number;
  deletionStatus: string | null;
  stockStatus: string;
  createdAt: number | null;
}

export interface ProductIndexDocEntry {
  collection: typeof PRODUCT_SKU_INDEX_COLLECTION | typeof PRODUCT_BARCODE_INDEX_COLLECTION;
  docId: string;
  path: string;
  rawValue: string;
  ownerProductId: string;
  ownedByTarget: boolean;
  willDelete: boolean;
}

export interface CollectionReferenceCheck {
  collection: ReferenceCollectionName;
  strategy: 'indexed_productId_eq' | 'bounded_scan';
  limit: number;
  scannedDocs: number;
  matchedDocIds: string[];
  truncated: boolean;
  error?: string;
}

export interface RejectedProductPreviewReport {
  checkedAt: number;
  targetProductId: typeof TARGET_REJECTED_PRODUCT_ID;
  exists: boolean;
  product: TargetProductSummary | null;
  indexDocs: ProductIndexDocEntry[];
  ownedIndexDocs: ProductIndexDocEntry[];
  foreignIndexDocs: ProductIndexDocEntry[];
  references: CollectionReferenceCheck[];
  totalReferenceDocsScanned: number;
  maxReferenceScanBudget: number;
  totalReferenceMatches: number;
  hasReferenceScanErrors: boolean;
  totalReadsEstimate: number;
  requiresNonZeroStockAck: boolean;
  nonZeroStockValue: number;
  canDelete: boolean;
  blockReasonsBn: string[];
  warningsBn: string[];
}

export interface RejectedProductDeleteResult {
  executedAt: number;
  targetProductId: typeof TARGET_REJECTED_PRODUCT_ID;
  deletedProduct: {
    id: typeof TARGET_REJECTED_PRODUCT_ID;
    name: string;
    sku: string;
    stock: number;
    totalStockField: number;
    variantStockSum: number;
  };
  deletedPaths: string[];
  skippedForeignIndexPaths: string[];
  batchWriteCount: number;
}

export interface SingleRejectedProductAdapter {
  getDocByPath: (col: string, id: string) => Promise<Record<string, any> | null>;
  queryByProductId: (
    col: string,
    productId: string,
    maxLimit: number
  ) => Promise<Array<{ id: string; data: Record<string, any> }>>;
  listDocsBounded: (
    col: string,
    maxLimit: number
  ) => Promise<Array<{ id: string; data: Record<string, any> }>>;
  deletePathsInSingleBatch: (paths: string[]) => Promise<void>;
}

let testAdapter: SingleRejectedProductAdapter | null = null;

export function setSingleRejectedProductTestAdapter(
  adapter: SingleRejectedProductAdapter | null
): void {
  testAdapter = adapter;
}

function assertSuperAdmin(actor: UserProfile | null | undefined): void {
  if (!actor) {
    throw new Error('এই টুল ব্যবহার করতে লগইন করা প্রয়োজন।');
  }
  const role = String(actor.role || '').toLowerCase();
  const allowed =
    role === 'superadmin' || role === 'super_admin' || isPermanentSuperAdminEmail(actor.email);
  if (!allowed) {
    throw new Error('শুধুমাত্র Super Admin এই এককালীন ডিলিট টুল ব্যবহার করতে পারবেন।');
  }
}

export function formatBengaliNumber(n: number): string {
  const digits = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  return String(n).replace(/[0-9]/g, (d) => digits[Number(d)] ?? d);
}

function isPermissionDeniedError(err: any): boolean {
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || '').toLowerCase();
  return code.includes('permission-denied') || msg.includes('missing or insufficient permissions');
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  if (raw && typeof raw === 'object') {
    const maybe = raw as { toMillis?: () => number; seconds?: number };
    if (typeof maybe.toMillis === 'function') {
      const ms = maybe.toMillis();
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof maybe.seconds === 'number' && Number.isFinite(maybe.seconds)) {
      return maybe.seconds * 1000;
    }
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function assertPathAllowedForDeletion(path: string): void {
  const expectedProductPath = `products/${TARGET_REJECTED_PRODUCT_ID}`;
  if (path === expectedProductPath) return;
  if (
    path.startsWith(`${PRODUCT_SKU_INDEX_COLLECTION}/`) ||
    path.startsWith(`${PRODUCT_BARCODE_INDEX_COLLECTION}/`)
  ) {
    const docId = path.split('/')[1] || '';
    if (docId && path.split('/').length === 2) return;
  }
  throw new Error(`অননুমোদিত ডিলিট পাথ প্রতিরোধ করা হয়েছে: ${path}`);
}

const defaultAdapter: SingleRejectedProductAdapter = {
  async getDocByPath(col: string, id: string): Promise<Record<string, any> | null> {
    const snap = await getDoc(doc(db, col, id));
    return snap.exists() ? ((snap.data() || {}) as Record<string, any>) : null;
  },
  async queryByProductId(col: string, productId: string, maxLimit: number) {
    const snap = await getDocs(
      query(collection(db, col), where('productId', '==', productId), limit(maxLimit))
    );
    return snap.docs.map((d) => ({ id: d.id, data: (d.data() || {}) as Record<string, any> }));
  },
  async listDocsBounded(col: string, maxLimit: number) {
    const snap = await getDocs(query(collection(db, col), limit(maxLimit)));
    return snap.docs.map((d) => ({ id: d.id, data: (d.data() || {}) as Record<string, any> }));
  },
  async deletePathsInSingleBatch(paths: string[]): Promise<void> {
    for (const p of paths) {
      assertPathAllowedForDeletion(p);
    }
    const batch = writeBatch(db);
    for (const p of paths) {
      const [col, id] = p.split('/');
      batch.delete(doc(db, col, id));
    }
    await batch.commit();
  },
};

function getAdapter(): SingleRejectedProductAdapter {
  return testAdapter || defaultAdapter;
}

/**
 * Recursively inspects a document payload for exact matches to TARGET_REJECTED_PRODUCT_ID
 * inside known product reference fields (`productId`, `linkedProductId`, `productIds`, `items[]`, etc.).
 */
export function documentReferencesTargetProduct(
  data: Record<string, any> | null | undefined,
  targetId: string = TARGET_REJECTED_PRODUCT_ID
): boolean {
  if (!data || typeof data !== 'object') return false;
  const visited = new WeakSet<object>();

  const matches = (value: unknown, depth: number): boolean => {
    if (depth > 5 || value === null || value === undefined) return false;
    if (typeof value === 'string') return value.trim() === targetId;
    if (typeof value !== 'object') return false;
    if (visited.has(value as object)) return false;
    visited.add(value as object);

    if (Array.isArray(value)) {
      return value.some((item) => matches(item, depth + 1));
    }

    const obj = value as Record<string, unknown>;
    if (
      obj.productId === targetId ||
      obj.linkedProductId === targetId ||
      (typeof obj.productId === 'string' && obj.productId.trim() === targetId) ||
      (typeof obj.linkedProductId === 'string' && obj.linkedProductId.trim() === targetId)
    ) {
      return true;
    }

    if (Array.isArray(obj.productIds) && obj.productIds.some((id) => String(id || '').trim() === targetId)) {
      return true;
    }

    const nestedKeys = ['items', 'lines', 'lineItems', 'receipts', 'receivedItems', 'products', 'entries'];
    for (const key of nestedKeys) {
      if (key in obj && matches(obj[key], depth + 1)) {
        return true;
      }
    }
    return false;
  };

  return matches(data, 0);
}

function summarizeTargetProduct(raw: Record<string, any>): TargetProductSummary {
  const totalStockField = Number(raw.totalStock) || 0;
  const variants = Array.isArray(raw.variants) ? raw.variants : [];
  let variantStockSum = 0;
  let hasNonZeroVariantStock = false;
  for (const v of variants) {
    const s = Number(v?.stock) || 0;
    variantStockSum += s;
    if (s !== 0) hasNonZeroVariantStock = true;
  }
  const effectiveStock = Math.max(Math.abs(totalStockField), Math.abs(variantStockSum));
  return {
    id: TARGET_REJECTED_PRODUCT_ID,
    name: String(raw.name || ''),
    sku: String(raw.sku || ''),
    status: String(raw.status ?? ''),
    archived: raw.archived === true,
    totalStockField,
    variantStockSum,
    hasNonZeroVariantStock,
    effectiveStock,
    reservedQty: Number(raw.reservedQty) || 0,
    deletionStatus: raw.deletionStatus ? String(raw.deletionStatus) : null,
    stockStatus: String(raw.stockStatus || ''),
    createdAt: parseTimestampMs(raw.createdAt),
  };
}

async function inspectIndexDocs(
  adapter: SingleRejectedProductAdapter,
  rawProduct: Record<string, any> | null
): Promise<{ indexDocs: ProductIndexDocEntry[]; reads: number }> {
  let reads = 0;
  const seenPaths = new Map<string, ProductIndexDocEntry>();

  const recordDoc = (
    col: typeof PRODUCT_SKU_INDEX_COLLECTION | typeof PRODUCT_BARCODE_INDEX_COLLECTION,
    docId: string,
    data: Record<string, any>
  ) => {
    const path = `${col}/${docId}`;
    const ownerProductId = String(data.productId || '');
    const ownedByTarget = ownerProductId === TARGET_REJECTED_PRODUCT_ID;
    seenPaths.set(path, {
      collection: col,
      docId,
      path,
      rawValue: String(data.rawValue || ''),
      ownerProductId,
      ownedByTarget,
      willDelete: ownedByTarget,
    });
  };

  // 1. Direct query for any SKU/Barcode index doc owned by TARGET_REJECTED_PRODUCT_ID (catches orphaned/renamed keys)
  for (const col of [PRODUCT_SKU_INDEX_COLLECTION, PRODUCT_BARCODE_INDEX_COLLECTION] as const) {
    try {
      const hits = await adapter.queryByProductId(col, TARGET_REJECTED_PRODUCT_ID, 10);
      reads += Math.max(1, hits.length);
      for (const h of hits) {
        recordDoc(col, h.id, h.data);
      }
    } catch {
      reads += 1;
    }
  }

  // 2. Also inspect deterministic index keys derived from product fields + hardcoded SKU hint
  const candidateKeys: Array<{
    col: typeof PRODUCT_SKU_INDEX_COLLECTION | typeof PRODUCT_BARCODE_INDEX_COLLECTION;
    docId: string;
  }> = [];
  const defaultSkuDocId = normalizeUniqueIndexDocId('sku', TARGET_REJECTED_PRODUCT_SKU);
  if (defaultSkuDocId) {
    candidateKeys.push({ col: PRODUCT_SKU_INDEX_COLLECTION, docId: defaultSkuDocId });
  }
  if (rawProduct) {
    const { skuKeys, barcodeKeys } = collectProductUniqueKeys(rawProduct as Partial<Product>);
    for (const sk of skuKeys) {
      candidateKeys.push({ col: PRODUCT_SKU_INDEX_COLLECTION, docId: sk.docId });
    }
    for (const bk of barcodeKeys) {
      candidateKeys.push({ col: PRODUCT_BARCODE_INDEX_COLLECTION, docId: bk.docId });
    }
  }

  const checkedKeys = new Set<string>();
  for (const cand of candidateKeys) {
    const path = `${cand.col}/${cand.docId}`;
    if (seenPaths.has(path) || checkedKeys.has(path)) continue;
    checkedKeys.add(path);
    try {
      const data = await adapter.getDocByPath(cand.col, cand.docId);
      reads += 1;
      if (data) {
        recordDoc(cand.col, cand.docId, data);
      }
    } catch {
      reads += 1;
    }
  }

  return {
    indexDocs: Array.from(seenPaths.values()).sort((a, b) => a.path.localeCompare(b.path)),
    reads,
  };
}

async function scanReferencesBounded(
  adapter: SingleRejectedProductAdapter
): Promise<{
  checks: CollectionReferenceCheck[];
  totalDocsScanned: number;
  totalMatches: number;
  hasErrors: boolean;
}> {
  const checks: CollectionReferenceCheck[] = [];
  let remainingBudget = MAX_REFERENCE_SCAN_TOTAL_DOCS;
  let totalDocsScanned = 0;
  let totalMatches = 0;
  let hasErrors = false;

  for (const colName of REFERENCE_COLLECTIONS) {
    const configuredLimit = REFERENCE_COLLECTION_LIMITS[colName];
    const effectiveLimit = Math.max(0, Math.min(configuredLimit, remainingBudget));
    const strategy: CollectionReferenceCheck['strategy'] =
      colName === 'stockLogs' ? 'indexed_productId_eq' : 'bounded_scan';

    if (effectiveLimit === 0) {
      checks.push({
        collection: colName,
        strategy,
        limit: 0,
        scannedDocs: 0,
        matchedDocIds: [],
        truncated: false,
      });
      continue;
    }

    try {
      const docs =
        strategy === 'indexed_productId_eq'
          ? await adapter.queryByProductId(colName, TARGET_REJECTED_PRODUCT_ID, effectiveLimit)
          : await adapter.listDocsBounded(colName, effectiveLimit);

      const boundedDocs = docs.slice(0, effectiveLimit);
      remainingBudget = Math.max(0, remainingBudget - boundedDocs.length);
      totalDocsScanned += boundedDocs.length;

      const matchedDocIds =
        strategy === 'indexed_productId_eq'
          ? boundedDocs.map((d) => d.id)
          : boundedDocs
              .filter((d) => documentReferencesTargetProduct(d.data, TARGET_REJECTED_PRODUCT_ID))
              .map((d) => d.id);

      totalMatches += matchedDocIds.length;
      checks.push({
        collection: colName,
        strategy,
        limit: effectiveLimit,
        scannedDocs: boundedDocs.length,
        matchedDocIds,
        truncated: boundedDocs.length >= effectiveLimit,
      });
    } catch (err: any) {
      hasErrors = true;
      checks.push({
        collection: colName,
        strategy,
        limit: effectiveLimit,
        scannedDocs: 0,
        matchedDocIds: [],
        truncated: false,
        error: isPermissionDeniedError(err)
          ? 'পড়ার অনুমতি নেই (permission-denied)'
          : err?.message || 'স্ক্যান করতে সমস্যা হয়েছে।',
      });
    }
  }

  return { checks, totalDocsScanned, totalMatches, hasErrors };
}

function evaluateGates(params: {
  exists: boolean;
  product: TargetProductSummary | null;
  references: CollectionReferenceCheck[];
  hasReferenceScanErrors: boolean;
  foreignIndexDocs: ProductIndexDocEntry[];
}): {
  blockReasonsBn: string[];
  warningsBn: string[];
  requiresNonZeroStockAck: boolean;
  nonZeroStockValue: number;
} {
  const blockReasonsBn: string[] = [];
  const warningsBn: string[] = [];
  let requiresNonZeroStockAck = false;
  let nonZeroStockValue = 0;

  if (!params.exists || !params.product) {
    blockReasonsBn.push(`products/${TARGET_REJECTED_PRODUCT_ID} ডকুমেন্টটি Firestore-এ পাওয়া যায়নি (হয়তো আগেই মুছে ফেলা হয়েছে)।`);
    return { blockReasonsBn, warningsBn, requiresNonZeroStockAck, nonZeroStockValue };
  }

  const p = params.product;
  if (p.status !== 'rejected') {
    blockReasonsBn.push(`প্রোডাক্টের status '${p.status || '(খালি)'}' — শুধু 'rejected' হলেই মোছা যাবে।`);
  }

  const hasNonZeroStock =
    p.totalStockField !== 0 || p.variantStockSum !== 0 || p.hasNonZeroVariantStock;
  if (hasNonZeroStock) {
    nonZeroStockValue =
      p.totalStockField > 0 || p.variantStockSum > 0
        ? Math.max(p.totalStockField, p.variantStockSum)
        : p.effectiveStock;
    if (p.status === 'rejected') {
      requiresNonZeroStockAck = true;
      warningsBn.push(
        `স্টক ০ নয় (totalStock: ${p.totalStockField}, variant stock যোগফল: ${p.variantStockSum})। মোছার আগে দ্বিতীয় নিশ্চিতকরণ চেকবক্সে টিক দিতে হবে।`
      );
    }
  }

  if (params.hasReferenceScanErrors) {
    const failedCols = params.references.filter((r) => Boolean(r.error)).map((r) => r.collection);
    blockReasonsBn.push(
      `রেফারেন্স যাচাই অসম্পূর্ণ (${failedCols.join(', ')}) — নিরাপদ নিশ্চিতকরণ ছাড়া মোছা বন্ধ রাখা হয়েছে।`
    );
  }

  for (const ref of params.references) {
    if (ref.matchedDocIds.length > 0) {
      blockReasonsBn.push(
        `${ref.collection} কালেকশনে ${ref.matchedDocIds.length}টি ডকুমেন্টে এই প্রোডাক্টটি ব্যবহৃত হয়েছে (${ref.matchedDocIds.slice(0, 5).join(', ')})।`
      );
    }
  }

  const truncatedCols = params.references.filter((r) => r.truncated && r.strategy === 'bounded_scan');
  if (truncatedCols.length > 0) {
    warningsBn.push(
      `সীমিত রিড (সর্বোচ্চ ৫০ ডকুমেন্ট) চালু থাকায় ${truncatedCols.map((c) => `${c.collection} (${c.scannedDocs}/${c.limit})`).join(', ')} কালেকশনে আরও পুরোনো ডকুমেন্ট থাকতে পারে।`
    );
  }

  if (params.foreignIndexDocs.length > 0) {
    warningsBn.push(
      `${params.foreignIndexDocs.length}টি index ডকুমেন্ট অন্য প্রোডাক্টের মালিকানায় আছে (${params.foreignIndexDocs.map((d) => d.path).join(', ')}) — সেগুলো মোছা হবে না।`
    );
  }

  if (p.sku && p.sku.trim().toUpperCase() !== TARGET_REJECTED_PRODUCT_SKU) {
    warningsBn.push(
      `প্রোডাক্টের বর্তমান SKU '${p.sku}' প্রত্যাশিত '${TARGET_REJECTED_PRODUCT_SKU}' থেকে আলাদা।`
    );
  }

  if (!p.archived && p.effectiveStock === 0 && p.status === 'rejected') {
    warningsBn.push(
      'দ্রষ্টব্য: archived না হওয়ায় ও স্টক ০ থাকায় dashboard_summary/inventory.outOfStockCount ১ বেশি দেখাতে পারে (এই টুল dashboard_summary বা কোনো কাউন্টার বদলায় না)।'
    );
  }

  return { blockReasonsBn, warningsBn, requiresNonZeroStockAck, nonZeroStockValue };
}

/**
 * STEP 1 (Read-Only): Loads products/xSlwFuiy9ooNrr2UoPLs, inspects index docs,
 * and checks references across orders/invoices/stockLogs/preOrders/stockPurchases (<= 50 docs).
 */
export async function previewSingleRejectedProductCleanup(
  actor: UserProfile | null | undefined
): Promise<RejectedProductPreviewReport> {
  assertSuperAdmin(actor);

  return runWithMaintenanceExemption('single_rejected_product_preview', async () => {
    const adapter = getAdapter();
    const now = Date.now();

    const rawProduct = await adapter.getDocByPath('products', TARGET_REJECTED_PRODUCT_ID);
    const exists = Boolean(rawProduct);
    const product = rawProduct ? summarizeTargetProduct(rawProduct) : null;

    const { indexDocs, reads: indexReads } = await inspectIndexDocs(adapter, rawProduct);
    const ownedIndexDocs = indexDocs.filter((d) => d.ownedByTarget);
    const foreignIndexDocs = indexDocs.filter((d) => !d.ownedByTarget);

    const refScan = await scanReferencesBounded(adapter);
    const {
      blockReasonsBn,
      warningsBn,
      requiresNonZeroStockAck,
      nonZeroStockValue,
    } = evaluateGates({
      exists,
      product,
      references: refScan.checks,
      hasReferenceScanErrors: refScan.hasErrors,
      foreignIndexDocs,
    });

    return {
      checkedAt: now,
      targetProductId: TARGET_REJECTED_PRODUCT_ID,
      exists,
      product,
      indexDocs,
      ownedIndexDocs,
      foreignIndexDocs,
      references: refScan.checks,
      totalReferenceDocsScanned: refScan.totalDocsScanned,
      maxReferenceScanBudget: MAX_REFERENCE_SCAN_TOTAL_DOCS,
      totalReferenceMatches: refScan.totalMatches,
      hasReferenceScanErrors: refScan.hasErrors,
      totalReadsEstimate: 1 + indexReads + refScan.totalDocsScanned,
      requiresNonZeroStockAck,
      nonZeroStockValue,
      canDelete: blockReasonsBn.length === 0,
      blockReasonsBn,
      warningsBn,
    };
  });
}

/**
 * STEP 3 (Single writeBatch): Re-verifies ALL safety gates directly from Firestore,
 * then deletes ONLY products/xSlwFuiy9ooNrr2UoPLs + owned productSkuIndex / productBarcodeIndex docs.
 */
export async function executeSingleRejectedProductDelete(
  actor: UserProfile | null | undefined,
  options: { confirmed: boolean; confirmNonZeroStock?: boolean }
): Promise<RejectedProductDeleteResult> {
  assertSuperAdmin(actor);

  if (!options?.confirmed) {
    throw new Error('মোছার আগে নিশ্চিতকরণ চেকবক্সে টিক দিতে হবে।');
  }

  return runWithMaintenanceExemption('single_rejected_product_delete', async () => {
    const adapter = getAdapter();

    // Always re-run full read-only verification right before deleting (never trust UI state)
    const freshPreview = await previewSingleRejectedProductCleanup(actor);
    if (!freshPreview.canDelete || !freshPreview.product) {
      throw new Error(
        freshPreview.blockReasonsBn[0] || 'মোছার শর্ত পূরণ হয়নি — ডিলিট বাতিল করা হয়েছে।'
      );
    }

    if (freshPreview.requiresNonZeroStockAck && !options.confirmNonZeroStock) {
      const stockBn = formatBengaliNumber(freshPreview.nonZeroStockValue);
      throw new Error(
        `এই rejected প্রোডাক্টের স্টক (${stockBn}) শূন্য নয় — দ্বিতীয় নিশ্চিতকরণ চেকবক্সে টিক দিতে হবে।`
      );
    }

    const pathsToDelete: string[] = [
      `products/${TARGET_REJECTED_PRODUCT_ID}`,
      ...freshPreview.ownedIndexDocs.map((d) => d.path),
    ];

    for (const p of pathsToDelete) {
      assertPathAllowedForDeletion(p);
    }

    const deletedProduct = {
      id: TARGET_REJECTED_PRODUCT_ID,
      name: freshPreview.product.name,
      sku: freshPreview.product.sku,
      stock: freshPreview.nonZeroStockValue,
      totalStockField: freshPreview.product.totalStockField,
      variantStockSum: freshPreview.product.variantStockSum,
    };

    console.info(
      `[Section 9G One-Time Delete] প্রোডাক্ট মোছা হচ্ছে: ${deletedProduct.name} | SKU: ${deletedProduct.sku} | স্টক: ${deletedProduct.stock} | ID: ${deletedProduct.id}`,
      { deletedPaths: pathsToDelete }
    );

    await adapter.deletePathsInSingleBatch(pathsToDelete);

    return {
      executedAt: Date.now(),
      targetProductId: TARGET_REJECTED_PRODUCT_ID,
      deletedProduct,
      deletedPaths: pathsToDelete,
      skippedForeignIndexPaths: freshPreview.foreignIndexDocs.map((d) => d.path),
      batchWriteCount: pathsToDelete.length,
    };
  });
}
