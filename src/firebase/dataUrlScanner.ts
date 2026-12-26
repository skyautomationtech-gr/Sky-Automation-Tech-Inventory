import {
  collection,
  getDocs,
  limit,
  query,
  updateDoc,
  doc,
  deleteField,
} from './meteredFirestore';
import { db } from './config';
import { isPermanentSuperAdminEmail } from './sessionProfile';
import type { UserProfile } from '../types';

export const MAX_LARGE_DOC_SCAN_LIMIT = 50;
export const LARGE_STRING_WARNING_BYTES = 16 * 1024;
export const OVERSIZED_DOC_WARNING_BYTES = 50 * 1024;

export const SCANNABLE_COLLECTIONS = [
  'products',
  'orders',
  'preOrders',
  'users',
  'customers',
  'notifications',
  'expenses',
  'incomes',
] as const;

export type ScannableCollection = (typeof SCANNABLE_COLLECTIONS)[number];

export interface LargeBlobScanPlan {
  collections: ScannableCollection[];
  maxDocsPerRun: number;
  perCollectionLimit: number;
  estimatedReads: number;
  confirmationText: string;
}

export interface LargeBlobDocFinding {
  collection: ScannableCollection;
  docId: string;
  docLabel: string;
  estimatedBytes: number;
  dataUrlFields: Array<{ path: string; preview: string; lengthChars: number }>;
  largeStringFields: Array<{ path: string; bytes: number }>;
  largeArrayFields: Array<{ path: string; length: number }>;
}

export interface LargeBlobScanReport {
  mode: 'dry_run';
  scannedAt: number;
  scannedDocs: number;
  maxDocsBudget: number;
  flaggedDocs: number;
  dataUrlDocCount: number;
  oversizedDocCount: number;
  collectionBreakdown: Record<string, { scanned: number; flagged: number }>;
  skippedCollections?: Array<{ collection: string; reason: string }>;
  findings: LargeBlobDocFinding[];
}

export interface Base64CleanResult {
  cleanedDocs: number;
  cleanedFields: number;
  errors: string[];
}

const DATA_URI_MATCH = /^\s*data:(?:image\/|[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,)/i;

function assertSuperAdminActor(user: UserProfile | null | undefined): void {
  if (!user) {
    throw new Error('Authentication required for Super Admin diagnostic scanner.');
  }
  const role = String(user.role || '').toLowerCase();
  if (role !== 'superadmin' && role !== 'super_admin' && !isPermanentSuperAdminEmail(user.email)) {
    throw new Error('Only Super Admin accounts may run the Firestore large document scanner.');
  }
}

export function estimateDataUrlScanPlan(params: {
  selectedCollection: ScannableCollection | 'ALL_PRIMARY';
  requestedMaxDocs?: number;
}): LargeBlobScanPlan {
  const maxDocsPerRun = Math.min(
    MAX_LARGE_DOC_SCAN_LIMIT,
    Math.max(1, Math.floor(Number(params.requestedMaxDocs ?? MAX_LARGE_DOC_SCAN_LIMIT)))
  );

  const collections: ScannableCollection[] =
    params.selectedCollection === 'ALL_PRIMARY'
      ? ['products', 'orders', 'preOrders', 'users', 'customers', 'notifications', 'expenses', 'incomes']
      : [params.selectedCollection];

  const perCollectionLimit =
    collections.length === 1
      ? maxDocsPerRun
      : Math.max(1, Math.floor(maxDocsPerRun / collections.length));

  const estimatedReads = Math.min(maxDocsPerRun, collections.length * perCollectionLimit);

  return {
    collections,
    maxDocsPerRun,
    perCollectionLimit,
    estimatedReads,
    confirmationText: `Will read about ${estimatedReads} documents (max ${maxDocsPerRun} reads, read-only dry run — 0 writes, 0 deletes).`,
  };
}

function utf8ByteLength(str: string): number {
  try {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str).byteLength;
    }
  } catch {}
  return str.length;
}

function inspectDocumentForBlobs(
  colName: ScannableCollection,
  docId: string,
  data: Record<string, any>
): LargeBlobDocFinding | null {
  const dataUrlFields: LargeBlobDocFinding['dataUrlFields'] = [];
  const largeStringFields: LargeBlobDocFinding['largeStringFields'] = [];
  const largeArrayFields: LargeBlobDocFinding['largeArrayFields'] = [];

  const visit = (val: unknown, path: string, depth: number) => {
    if (depth > 16 || val === null || val === undefined) return;
    if (typeof val === 'string') {
      if (DATA_URI_MATCH.test(val)) {
        dataUrlFields.push({
          path,
          preview: val.slice(0, 48) + (val.length > 48 ? '...' : ''),
          lengthChars: val.length,
        });
      }
      const bytes = utf8ByteLength(val);
      if (bytes >= LARGE_STRING_WARNING_BYTES) {
        largeStringFields.push({ path, bytes });
      }
      return;
    }
    if (Array.isArray(val)) {
      if (val.length >= 40) {
        largeArrayFields.push({ path, length: val.length });
      }
      for (let i = 0; i < val.length; i += 1) {
        visit(val[i], `${path}[${i}]`, depth + 1);
      }
      return;
    }
    if (typeof val === 'object') {
      const proto = Object.getPrototypeOf(val);
      if (proto !== Object.prototype && proto !== null) return;
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        visit(v, path ? `${path}.${k}` : k, depth + 1);
      }
    }
  };

  visit(data, '', 0);

  let estimatedBytes = 0;
  try {
    estimatedBytes = utf8ByteLength(JSON.stringify(data));
  } catch {
    estimatedBytes = 0;
  }

  const isOversized = estimatedBytes >= OVERSIZED_DOC_WARNING_BYTES;
  if (
    dataUrlFields.length === 0 &&
    largeStringFields.length === 0 &&
    largeArrayFields.length === 0 &&
    !isOversized
  ) {
    return null;
  }

  const docLabel = String(
    data.name ||
      data.orderNumber ||
      data.preOrderNumber ||
      data.invoiceNumber ||
      data.sku ||
      data.email ||
      data.title ||
      docId
  );

  return {
    collection: colName,
    docId,
    docLabel,
    estimatedBytes,
    dataUrlFields,
    largeStringFields,
    largeArrayFields,
  };
}

/**
 * Super-Admin-only, manual dry-run-first scanner.
 * Hard-capped at <= 50 Firestore document reads per run.
 * Performs ZERO writes and ZERO deletes.
 */
export async function scanFirestoreForLargeBlobs(
  plan: LargeBlobScanPlan,
  actor: UserProfile | null | undefined
): Promise<LargeBlobScanReport> {
  assertSuperAdminActor(actor);

  const hardBudget = Math.min(MAX_LARGE_DOC_SCAN_LIMIT, Math.max(1, plan.maxDocsPerRun));
  let remainingBudget = hardBudget;
  let scannedDocs = 0;
  let dataUrlDocCount = 0;
  let oversizedDocCount = 0;
  const findings: LargeBlobDocFinding[] = [];
  const collectionBreakdown: Record<string, { scanned: number; flagged: number }> = {};
  const skippedCollections: Array<{ collection: string; reason: string }> = [];

  for (const colName of plan.collections) {
    if (remainingBudget <= 0) break;
    const batchCap = Math.min(plan.perCollectionLimit, remainingBudget, MAX_LARGE_DOC_SCAN_LIMIT);
    let snap;
    try {
      snap = await getDocs(query(collection(db, colName), limit(batchCap)));
    } catch (err: any) {
      const code = String(err?.code || '').toLowerCase();
      const msg = String(err?.message || '').toLowerCase();
      if (code.includes('permission-denied') || msg.includes('missing or insufficient permissions')) {
        collectionBreakdown[colName] = { scanned: 0, flagged: 0 };
        skippedCollections.push({
          collection: colName,
          reason: 'পড়ার অনুমতি নেই বা rules দ্বারা সীমাবদ্ধ (স্কিপ করা হয়েছে)।',
        });
        continue;
      }
      throw err;
    }
    const readCount = snap.docs.length;
    scannedDocs += readCount;
    remainingBudget -= readCount;

    let colFlagged = 0;
    for (const d of snap.docs) {
      const finding = inspectDocumentForBlobs(colName, d.id, (d.data() || {}) as Record<string, any>);
      if (finding) {
        colFlagged += 1;
        if (finding.dataUrlFields.length > 0) dataUrlDocCount += 1;
        if (finding.estimatedBytes >= OVERSIZED_DOC_WARNING_BYTES) oversizedDocCount += 1;
        findings.push(finding);
      }
    }
    collectionBreakdown[colName] = { scanned: readCount, flagged: colFlagged };
  }

  findings.sort((a, b) => b.estimatedBytes - a.estimatedBytes);

  return {
    mode: 'dry_run',
    scannedAt: Date.now(),
    scannedDocs,
    maxDocsBudget: hardBudget,
    flaggedDocs: findings.length,
    dataUrlDocCount,
    oversizedDocCount,
    collectionBreakdown,
    skippedCollections,
    findings,
  };
}

function stripDataUrlStrings(value: unknown, depth: number = 0): { next: unknown; stripped: number } {
  if (depth > 16 || value === null || value === undefined) return { next: value, stripped: 0 };
  if (typeof value === 'string') {
    if (DATA_URI_MATCH.test(value)) {
      return { next: null, stripped: 1 };
    }
    return { next: value, stripped: 0 };
  }
  if (Array.isArray(value)) {
    let stripped = 0;
    const nextArr: unknown[] = [];
    for (const item of value) {
      if (typeof item === 'string' && DATA_URI_MATCH.test(item)) {
        stripped += 1;
      } else {
        const res = stripDataUrlStrings(item, depth + 1);
        stripped += res.stripped;
        nextArr.push(res.next);
      }
    }
    return { next: nextArr, stripped };
  }
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return { next: value, stripped: 0 };
    let stripped = 0;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const res = stripDataUrlStrings(v, depth + 1);
      stripped += res.stripped;
      if (res.next !== null || !(typeof v === 'string' && DATA_URI_MATCH.test(v))) {
        out[k] = res.next;
      }
    }
    return { next: out, stripped };
  }
  return { next: value, stripped: 0 };
}

/**
 * Manual cleanup ONLY after an explicit dry-run scan and explicit Super Admin confirmation.
 * Strips inline base64 data: URLs from found top-level fields without deleting any document.
 * Strictly capped to the bounded findings from the dry-run (<= 50 docs).
 */
export async function cleanFoundDataUrlsManual(
  findings: LargeBlobDocFinding[],
  actor: UserProfile | null | undefined
): Promise<Base64CleanResult> {
  assertSuperAdminActor(actor);

  const bounded = findings.filter((f) => f.dataUrlFields.length > 0).slice(0, MAX_LARGE_DOC_SCAN_LIMIT);
  let cleanedDocs = 0;
  let cleanedFields = 0;
  const errors: string[] = [];

  for (const item of bounded) {
    try {
      const topFields = new Set(item.dataUrlFields.map((f) => f.path.split(/[.[]/)[0]).filter(Boolean));
      if (topFields.size === 0) continue;

      const patch: Record<string, any> = {};
      const nestedTopFields: string[] = [];
      for (const topKey of topFields) {
        const hasNested = item.dataUrlFields.some(
          (f) => f.path !== topKey && (f.path.startsWith(`${topKey}.`) || f.path.startsWith(`${topKey}[`))
        );
        if (hasNested) {
          nestedTopFields.push(topKey);
        } else if (
          topKey === 'imageUrl' ||
          topKey === 'image' ||
          topKey === 'productImage' ||
          topKey === 'photoUrl' ||
          topKey === 'logoUrl' ||
          topKey === 'receiptUrl' ||
          topKey === 'avatarUrl'
        ) {
          patch[topKey] = deleteField();
          cleanedFields += 1;
        }
      }

      if (nestedTopFields.length > 0) {
        const { getDoc } = await import('./meteredFirestore');
        const currentSnap = await getDoc(doc(db, item.collection, item.docId));
        if (currentSnap.exists()) {
          const currentData = currentSnap.data() as Record<string, any>;
          for (const k of nestedTopFields) {
            const stripped = stripDataUrlStrings(currentData[k]);
            if (stripped.stripped > 0) {
              patch[k] = stripped.next;
              cleanedFields += stripped.stripped;
            }
          }
        }
      }

      if (Object.keys(patch).length > 0) {
        await updateDoc(doc(db, item.collection, item.docId), patch);
        cleanedDocs += 1;
      }
    } catch (err: any) {
      errors.push(`${item.collection}/${item.docId}: ${err?.message || 'Clean failed'}`);
    }
  }

  return { cleanedDocs, cleanedFields, errors };
}
