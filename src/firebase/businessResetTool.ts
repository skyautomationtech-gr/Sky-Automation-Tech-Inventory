/**
 * Business Reset Tool — PART A: BACKUP & DRY-RUN PREVIEW ONLY
 * STRICTLY READ-ONLY: zero writes, zero deletes, zero updates.
 * Never imports setDoc, updateDoc, addDoc, deleteDoc, writeBatch, runTransaction, or deleteField.
 */
import * as XLSX from 'xlsx';
import {
  collection,
  collectionGroup,
  doc,
  documentId,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runWithMeterScreen,
  startAfter,
  where,
} from './meteredFirestore';
import { db } from './config';
import { isPermanentSuperAdminEmail } from './sessionProfile';
import {
  CSV_EXPORT_COLLECTIONS,
  PENDING_APPROVAL_STATUS,
  PENDING_PREVIEW_DISPLAY_LIMIT,
  RESET_BACKUP_DEFAULT_READ_CAP,
  RESET_BACKUP_MAX_READ_CAP,
  RESET_COLLECTION_SPECS,
  RESET_PREVIEW_DEFAULT_READ_CAP,
  SPARK_DAILY_DELETE_LIMIT,
  saveBackupCompletionMeta,
  type ResetActionCategory,
  type ResetCollectionSpec,
} from './businessResetSchema';
import type { UserProfile } from '../types';

export type PreviewRowStatus =
  | 'exact'
  | 'partial_sampled'
  | 'blocked_by_rules'
  | 'read_cap_reached'
  | 'error';

export interface ResetPreviewSubcollectionRow {
  subcollection: string;
  count: number | null;
  status: PreviewRowStatus;
  note: string;
}

export interface ResetPreviewRow {
  id: string;
  collectionName: string;
  label: string;
  category: ResetActionCategory;
  willDelete: number | null;
  willKeep: number | null;
  willReset: number | null;
  totalCount: number | null;
  status: PreviewRowStatus;
  note: string;
  subcollections?: ResetPreviewSubcollectionRow[];
}

export interface PendingReviewProductItem {
  id: string;
  name: string;
  sku: string;
  status: string;
}

export interface ResetPreviewReport {
  generatedAt: number;
  readCap: number;
  readsUsed: number;
  estimatedReads: number;
  totalWillDelete: number;
  totalWillKeep: number;
  totalWillReset: number;
  totalUnclassifiedDocs: number;
  estimatedSparkDays: number;
  pendingReviewProducts: PendingReviewProductItem[];
  pendingReviewTotalCount: number;
  rows: ResetPreviewRow[];
  unclassifiedRows: ResetPreviewRow[];
  blockedCollections: string[];
  truncated: boolean;
}

export interface BackupFileArtifact {
  fileName: string;
  mimeType: string;
  collectionId: string;
  format: 'json' | 'csv' | 'xlsx' | 'manifest';
  recordCount: number;
  content: string | Uint8Array;
}

export interface BackupProgressState {
  phase: 'preparing' | 'exporting' | 'subcollections' | 'building_files' | 'done' | 'cancelled';
  currentCollection: string;
  completedCollections: number;
  totalCollections: number;
  docsExported: number;
  readsUsed: number;
  readCap: number;
  percent: number;
}

export interface BackupRunResult {
  completedAt: number;
  databaseId: string;
  totalDocs: number;
  totalDeleteEstimate: number;
  readsUsed: number;
  readCap: number;
  counts: Record<string, number>;
  subcollectionCounts: Record<string, number>;
  blockedCollections: string[];
  pendingReviewCount: number;
  truncated: boolean;
  cancelled: boolean;
  manifest: Record<string, any>;
  files: BackupFileArtifact[];
}

export interface BusinessResetReadAdapter {
  getSingletonExists: (colName: string, docId: string) => Promise<{ exists: boolean; data: Record<string, any> | null }>;
  countCollection: (colName: string) => Promise<number>;
  countCollectionWhereEq: (colName: string, field: string, value: string) => Promise<number>;
  countCollectionGroup: (subName: string) => Promise<number>;
  countSubcollection: (parentCol: string, parentId: string, subName: string) => Promise<number>;
  fetchPendingReviewProducts: (limitCount: number) => Promise<PendingReviewProductItem[]>;
  fetchCollectionPage: (params: {
    colName: string;
    pageSize: number;
    cursor: unknown | null;
  }) => Promise<{ docs: Array<{ id: string; data: Record<string, any> }>; cursor: unknown | null; hasMore: boolean }>;
  fetchSubcollectionPage: (params: {
    parentCol: string;
    parentId: string;
    subName: string;
    pageSize: number;
    cursor: unknown | null;
  }) => Promise<{ docs: Array<{ id: string; data: Record<string, any> }>; cursor: unknown | null; hasMore: boolean }>;
}

let customReadAdapter: BusinessResetReadAdapter | null = null;
let defaultPaceMs = 2600; // Gentle pacing avoids 10s circuit-breaker bursts on multi-page backups

export function setBusinessResetTestAdapter(
  adapter: BusinessResetReadAdapter | null,
  options?: { paceMs?: number }
): void {
  customReadAdapter = adapter;
  defaultPaceMs = options?.paceMs !== undefined ? options.paceMs : adapter ? 0 : 2600;
}

function assertSuperAdminOwner(user: UserProfile | null | undefined): void {
  if (!user) {
    throw new Error('Authentication required for Business Reset Tool.');
  }
  const role = String(user.role || '').toLowerCase();
  if (role !== 'superadmin' && role !== 'super_admin' && !isPermanentSuperAdminEmail(user.email)) {
    throw new Error('Only the owner / Super Admin can access the Business Reset Tool.');
  }
}

function isPermissionDeniedError(err: any): boolean {
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || '').toLowerCase();
  return code.includes('permission-denied') || msg.includes('missing or insufficient permissions');
}

function normalizeForJson(val: any): any {
  if (val === null || val === undefined) return val;
  if (typeof val === 'number' || typeof val === 'string' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) return val.map(normalizeForJson);
  if (typeof val?.toDate === 'function') {
    try {
      return val.toDate().toISOString();
    } catch {
      return String(val);
    }
  }
  if (typeof val === 'object' && typeof val.seconds === 'number' && typeof val.nanoseconds === 'number') {
    return new Date(val.seconds * 1000 + Math.floor(val.nanoseconds / 1e6)).toISOString();
  }
  if (typeof val === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = normalizeForJson(v);
    }
    return out;
  }
  return String(val);
}

function flattenForCsvRow(record: { id: string; data: Record<string, any> }): Record<string, string | number | boolean> {
  const flat: Record<string, string | number | boolean> = { id: record.id };
  const normalized = normalizeForJson(record.data) || {};
  for (const [k, v] of Object.entries(normalized)) {
    if (v === null || v === undefined) {
      flat[k] = '';
    } else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      flat[k] = v;
    } else {
      flat[k] = JSON.stringify(v);
    }
  }
  return flat;
}

export function buildCsvFromRecords(records: Array<{ id: string; data: Record<string, any> }>): string {
  if (records.length === 0) return 'id\n';
  const rows = records.map(flattenForCsvRow);
  const headersSet = new Set<string>(['id']);
  for (const row of rows) {
    for (const k of Object.keys(row)) headersSet.add(k);
  }
  const headers = Array.from(headersSet);
  const escapeCell = (val: unknown): string => {
    const str = String(val ?? '');
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [headers.map(escapeCell).join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCell(row[h])).join(','));
  }
  return lines.join('\n');
}

export function buildXlsxBytesFromRecords(
  sheetName: string,
  records: Array<{ id: string; data: Record<string, any> }>
): Uint8Array {
  const rows = records.length > 0 ? records.map(flattenForCsvRow) : [{ id: '' }];
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  return new Uint8Array(out as ArrayBuffer);
}

const defaultReadAdapter: BusinessResetReadAdapter = {
  async getSingletonExists(colName, docId) {
    const snap = await getDoc(doc(db, colName, docId));
    return {
      exists: snap.exists(),
      data: snap.exists() ? (snap.data() as Record<string, any>) : null,
    };
  },
  async countCollection(colName) {
    const snap = await getCountFromServer(collection(db, colName));
    return Number(snap.data().count || 0);
  },
  async countCollectionWhereEq(colName, field, value) {
    const q = query(collection(db, colName), where(field, '==', value));
    const snap = await getCountFromServer(q);
    return Number(snap.data().count || 0);
  },
  async countCollectionGroup(subName) {
    const snap = await getCountFromServer(collectionGroup(db, subName));
    return Number(snap.data().count || 0);
  },
  async countSubcollection(parentCol, parentId, subName) {
    const snap = await getCountFromServer(collection(db, parentCol, parentId, subName));
    return Number(snap.data().count || 0);
  },
  async fetchPendingReviewProducts(limitCount) {
    const q = query(
      collection(db, 'products'),
      where('status', '==', PENDING_APPROVAL_STATUS),
      limit(limitCount)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data() as Record<string, any>;
      return {
        id: d.id,
        name: String(data.name || 'Unnamed Product'),
        sku: String(data.sku || '—'),
        status: String(data.status || PENDING_APPROVAL_STATUS),
      };
    });
  },
  async fetchCollectionPage({ colName, pageSize, cursor }) {
    const colRef = collection(db, colName);
    const q = cursor
      ? query(colRef, orderBy(documentId()), startAfter(cursor), limit(pageSize))
      : query(colRef, orderBy(documentId()), limit(pageSize));
    const snap = await getDocs(q);
    const docs = snap.docs.map((d) => ({
      id: d.id,
      data: normalizeForJson(d.data() as Record<string, any>),
    }));
    const lastId = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1].id : null;
    return {
      docs,
      cursor: lastId,
      hasMore: snap.docs.length === pageSize,
    };
  },
  async fetchSubcollectionPage({ parentCol, parentId, subName, pageSize, cursor }) {
    const colRef = collection(db, parentCol, parentId, subName);
    const q = cursor
      ? query(colRef, orderBy(documentId()), startAfter(cursor), limit(pageSize))
      : query(colRef, orderBy(documentId()), limit(pageSize));
    const snap = await getDocs(q);
    const docs = snap.docs.map((d) => ({
      id: d.id,
      data: normalizeForJson(d.data() as Record<string, any>),
    }));
    const lastId = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1].id : null;
    return {
      docs,
      cursor: lastId,
      hasMore: snap.docs.length === pageSize,
    };
  },
};

function getAdapter(): BusinessResetReadAdapter {
  return customReadAdapter || defaultReadAdapter;
}

class ReadCapTracker {
  public readsUsed = 0;
  public truncated = false;
  constructor(public readonly cap: number) {}

  canRead(estimated = 1): boolean {
    if (this.readsUsed + estimated > this.cap) {
      this.truncated = true;
      return false;
    }
    return true;
  }

  consume(amount: number): void {
    this.readsUsed += Math.max(0, amount);
  }
}

async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export function estimatePreviewReadCount(): number {
  // ~1 getCountFromServer read per collection + 1 per singleton + pending_review product sample + payments CG count
  const singletonCount = RESET_COLLECTION_SPECS.filter((s) => Boolean(s.docId)).length;
  const colCount = RESET_COLLECTION_SPECS.filter((s) => !s.docId).length;
  return singletonCount + colCount + 25;
}

export async function runBusinessResetPreview(
  user: UserProfile | null | undefined,
  options?: {
    readCap?: number;
    includeSubcollectionSample?: boolean;
  }
): Promise<ResetPreviewReport> {
  assertSuperAdminOwner(user);

  const readCap = Math.max(
    50,
    Math.min(5000, Math.floor(Number(options?.readCap ?? RESET_PREVIEW_DEFAULT_READ_CAP)))
  );
  const includeSubcollectionSample = options?.includeSubcollectionSample !== false;

  return runWithMeterScreen('business_reset_preview', async () => {
    const adapter = getAdapter();
    const tracker = new ReadCapTracker(readCap);
    const rows: ResetPreviewRow[] = [];
    const blockedCollections: string[] = [];
    let pendingReviewProducts: PendingReviewProductItem[] = [];
    let pendingReviewTotalCount = 0;

    for (const spec of RESET_COLLECTION_SPECS) {
      if (!tracker.canRead(1)) {
        rows.push({
          id: spec.id,
          collectionName: spec.collectionName,
          label: spec.label,
          category: spec.category,
          willDelete: null,
          willKeep: null,
          willReset: null,
          totalCount: null,
          status: 'read_cap_reached',
          note: `Skipped — preview read cap (${readCap}) reached.`,
        });
        continue;
      }

      if (spec.listBlockedByRulesInPartA) {
        blockedCollections.push(spec.id);
        rows.push({
          id: spec.id,
          collectionName: spec.collectionName,
          label: spec.label,
          category: spec.category,
          willDelete: null,
          willKeep: null,
          willReset: null,
          totalCount: null,
          status: 'blocked_by_rules',
          note: spec.note,
        });
        continue;
      }

      try {
        if (spec.docId) {
          const res = await adapter.getSingletonExists(spec.collectionName, spec.docId);
          tracker.consume(1);
          const count = res.exists ? 1 : 0;
          rows.push({
            id: spec.id,
            collectionName: spec.collectionName,
            label: spec.label,
            category: spec.category,
            willDelete: spec.category === 'delete' ? count : 0,
            willKeep: spec.category === 'keep' ? count : 0,
            willReset: spec.category === 'reset' ? count : 0,
            totalCount: count,
            status: 'exact',
            note: spec.resetDescription ? `${spec.note} (${spec.resetDescription})` : spec.note,
          });
          continue;
        }

        if (spec.id === 'products') {
          const total = await adapter.countCollection('products');
          tracker.consume(Math.max(1, Math.ceil(total / 1000)));

          const pendingCount = await adapter.countCollectionWhereEq(
            'products',
            'status',
            PENDING_APPROVAL_STATUS
          );
          tracker.consume(Math.max(1, Math.ceil(pendingCount / 1000)));
          pendingReviewTotalCount = pendingCount;

          if (pendingCount > 0 && tracker.canRead(Math.min(pendingCount, PENDING_PREVIEW_DISPLAY_LIMIT))) {
            pendingReviewProducts = await adapter.fetchPendingReviewProducts(
              PENDING_PREVIEW_DISPLAY_LIMIT
            );
            tracker.consume(Math.max(1, pendingReviewProducts.length));
          }

          rows.push({
            id: spec.id,
            collectionName: spec.collectionName,
            label: spec.label,
            category: 'partial',
            willDelete: Math.max(0, total - pendingCount),
            willKeep: pendingCount,
            willReset: 0,
            totalCount: total,
            status: 'exact',
            note: `Keeping ${pendingCount} pending_review product(s); deleting ${Math.max(0, total - pendingCount)} other product(s).`,
          });
          continue;
        }

        const total = await adapter.countCollection(spec.collectionName);
        tracker.consume(Math.max(1, Math.ceil(total / 1000)));

        let subRows: ResetPreviewSubcollectionRow[] | undefined;
        if (spec.subcollections && spec.subcollections.length > 0 && includeSubcollectionSample) {
          subRows = [];
          for (const subName of spec.subcollections) {
            if (spec.collectionName === 'preOrders' && subName === 'payments') {
              if (!tracker.canRead(1)) {
                subRows.push({
                  subcollection: subName,
                  count: null,
                  status: 'read_cap_reached',
                  note: 'Skipped — preview read cap reached.',
                });
                continue;
              }
              try {
                const cgCount = await adapter.countCollectionGroup('payments');
                tracker.consume(Math.max(1, Math.ceil(cgCount / 1000)));
                subRows.push({
                  subcollection: subName,
                  count: cgCount,
                  status: 'exact',
                  note: 'Counted via collectionGroup("payments").',
                });
              } catch (err: any) {
                subRows.push({
                  subcollection: subName,
                  count: null,
                  status: isPermissionDeniedError(err) ? 'blocked_by_rules' : 'error',
                  note: err?.message || 'Unable to count collectionGroup.',
                });
              }
            } else {
              subRows.push({
                subcollection: subName,
                count: null,
                status: 'partial_sampled',
                note: 'Exact count calculated during full backup (avoids N+1 reads in preview).',
              });
            }
          }
        }

        rows.push({
          id: spec.id,
          collectionName: spec.collectionName,
          label: spec.label,
          category: spec.category,
          willDelete: spec.category === 'delete' ? total : 0,
          willKeep: spec.category === 'keep' ? total : 0,
          willReset: spec.category === 'reset' ? total : 0,
          totalCount: total,
          status: 'exact',
          note: spec.resetDescription ? `${spec.note} (${spec.resetDescription})` : spec.note,
          subcollections: subRows,
        });
      } catch (err: any) {
        if (isPermissionDeniedError(err)) {
          blockedCollections.push(spec.id);
        }
        rows.push({
          id: spec.id,
          collectionName: spec.collectionName,
          label: spec.label,
          category: spec.category,
          willDelete: null,
          willKeep: null,
          willReset: null,
          totalCount: null,
          status: isPermissionDeniedError(err) ? 'blocked_by_rules' : 'error',
          note: isPermissionDeniedError(err)
            ? `Blocked by firestore.rules (${err?.message || 'permission-denied'}).`
            : err?.message || 'Failed to count collection.',
        });
      }
    }

    let totalWillDelete = 0;
    let totalWillKeep = 0;
    let totalWillReset = 0;
    let totalUnclassifiedDocs = 0;

    for (const row of rows) {
      if (row.willDelete) totalWillDelete += row.willDelete;
      if (row.willKeep) totalWillKeep += row.willKeep;
      if (row.willReset) totalWillReset += row.willReset;
      if (row.category === 'delete' && row.subcollections) {
        for (const s of row.subcollections) {
          if (s.count) totalWillDelete += s.count;
        }
      }
    }

    const estimatedSparkDays =
      totalWillDelete > 0 ? Math.ceil(totalWillDelete / SPARK_DAILY_DELETE_LIMIT) : 0;

    return {
      generatedAt: Date.now(),
      readCap,
      readsUsed: tracker.readsUsed,
      estimatedReads: estimatePreviewReadCount(),
      totalWillDelete,
      totalWillKeep,
      totalWillReset,
      totalUnclassifiedDocs,
      estimatedSparkDays,
      pendingReviewProducts,
      pendingReviewTotalCount,
      rows,
      unclassifiedRows: [],
      blockedCollections,
      truncated: tracker.truncated,
    };
  });
}

export function formatResetPreviewReport(report: ResetPreviewReport): string {
  const lines: string[] = [
    '=== BUSINESS DATA RESET — PART A DRY-RUN REPORT (READ-ONLY) ===',
    `Generated: ${new Date(report.generatedAt).toISOString()}`,
    `Reads Used: ${report.readsUsed} / ${report.readCap}`,
    `Total WILL DELETE (known): ${report.totalWillDelete}`,
    `Total WILL KEEP: ${report.totalWillKeep}`,
    `Total WILL RESET: ${report.totalWillReset}`,
    `Unclassified (Needs Decision): ${report.totalUnclassifiedDocs}`,
    `Estimated Spark Days (20,000 deletes/day): ${report.estimatedSparkDays}`,
    `Pending Approval Products Kept: ${report.pendingReviewTotalCount}`,
    '',
    'Collection | Category | Delete | Keep | Reset | Status',
    '---|---|---|---|---|---',
  ];

  for (const r of report.rows) {
    lines.push(
      `${r.id} | ${r.category.toUpperCase()} | ${r.willDelete ?? '—'} | ${r.willKeep ?? '—'} | ${r.willReset ?? '—'} | ${r.status}`
    );
    if (r.subcollections) {
      for (const s of r.subcollections) {
        lines.push(`  └─ ${r.id}/*/${s.subcollection} | SUB | ${s.count ?? 'backup'} | 0 | 0 | ${s.status}`);
      }
    }
  }

  if (report.pendingReviewProducts.length > 0) {
    lines.push('', 'Pending Approval Products (KEPT):');
    for (const p of report.pendingReviewProducts) {
      lines.push(`- ${p.name} (SKU: ${p.sku}, ID: ${p.id})`);
    }
  }

  if (report.blockedCollections.length > 0) {
    lines.push('', `Blocked by Rules in Part A: ${report.blockedCollections.join(', ')}`);
  }

  return lines.join('\n');
}

export function triggerFileDownload(artifact: BackupFileArtifact): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blobPart: BlobPart =
    artifact.content instanceof Uint8Array
      ? (artifact.content.slice().buffer as ArrayBuffer)
      : artifact.content;
  const blob = new Blob([blobPart], { type: artifact.mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = artifact.fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function runBusinessDataBackup(
  user: UserProfile | null | undefined,
  options?: {
    readCap?: number;
    databaseId?: string;
    pageSize?: number;
    paceMs?: number;
    signal?: AbortSignal;
    onProgress?: (progress: BackupProgressState) => void;
    autoDownload?: boolean;
  }
): Promise<BackupRunResult> {
  assertSuperAdminOwner(user);

  const readCap = Math.max(
    100,
    Math.min(
      RESET_BACKUP_MAX_READ_CAP,
      Math.floor(Number(options?.readCap ?? RESET_BACKUP_DEFAULT_READ_CAP))
    )
  );
  const basePageSize = Math.max(5, Math.min(100, Math.floor(Number(options?.pageSize ?? 100))));
  const paceMs = options?.paceMs !== undefined ? options.paceMs : defaultPaceMs;
  const databaseId = options?.databaseId || 'ai-studio-6630a5d3-18da-424e-ba5b-db65e1dcfa41';
  const csvSet = new Set<string>(CSV_EXPORT_COLLECTIONS);

  return runWithMeterScreen('business_reset_backup', async () => {
    const adapter = getAdapter();
    const tracker = new ReadCapTracker(readCap);
    const files: BackupFileArtifact[] = [];
    const counts: Record<string, number> = {};
    const subcollectionCounts: Record<string, number> = {};
    const blockedCollections: string[] = [];
    let totalDocs = 0;
    let totalDeleteEstimate = 0;
    let pendingReviewCount = 0;
    let cancelled = false;

    const specs = RESET_COLLECTION_SPECS;
    const dateSlug = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

    const emit = (
      phase: BackupProgressState['phase'],
      currentCollection: string,
      completedCollections: number
    ) => {
      options?.onProgress?.({
        phase,
        currentCollection,
        completedCollections,
        totalCollections: specs.length,
        docsExported: totalDocs,
        readsUsed: tracker.readsUsed,
        readCap,
        percent:
          specs.length > 0
            ? Math.min(100, Math.round((completedCollections / specs.length) * 100))
            : 100,
      });
    };

    emit('preparing', 'Starting backup…', 0);

    for (let i = 0; i < specs.length; i += 1) {
      if (options?.signal?.aborted) {
        cancelled = true;
        break;
      }
      const spec: ResetCollectionSpec = specs[i];
      emit('exporting', spec.id, i);

      if (spec.listBlockedByRulesInPartA) {
        blockedCollections.push(spec.id);
        counts[spec.id] = 0;
        continue;
      }

      if (!tracker.canRead(1)) {
        break;
      }

      const exportedRecords: Array<{
        id: string;
        data: Record<string, any>;
        subcollections?: Record<string, Array<{ id: string; data: Record<string, any> }>>;
      }> = [];

      try {
        if (spec.docId) {
          const res = await adapter.getSingletonExists(spec.collectionName, spec.docId);
          tracker.consume(1);
          if (res.exists && res.data) {
            exportedRecords.push({
              id: spec.docId,
              data: normalizeForJson(res.data),
            });
          }
        } else {
          const pageSize = spec.maxPageSize ? Math.min(basePageSize, spec.maxPageSize) : basePageSize;
          let cursor: unknown | null = null;
          let pageIdx = 0;

          while (true) {
            if (options?.signal?.aborted) {
              cancelled = true;
              break;
            }
            if (!tracker.canRead(1)) break;

            if (pageIdx > 0) {
              await sleepMs(paceMs);
            }

            const page = await adapter.fetchCollectionPage({
              colName: spec.collectionName,
              pageSize: Math.min(pageSize, Math.max(1, tracker.cap - tracker.readsUsed)),
              cursor,
            });
            tracker.consume(Math.max(1, page.docs.length));
            pageIdx += 1;

            for (const d of page.docs) {
              exportedRecords.push({
                id: d.id,
                data: normalizeForJson(d.data),
              });
            }

            if (!page.hasMore || !page.cursor || page.docs.length === 0) break;
            cursor = page.cursor;
          }

          // Export subcollections (e.g., all 7 preOrders subcollections, hr_staff/reviews, users subcollections)
          if (spec.subcollections && spec.subcollections.length > 0 && !cancelled) {
            emit('subcollections', `${spec.id} (subcollections)`, i);
            let subCallsForRepeatGuard = 0;
            for (const rec of exportedRecords) {
              if (options?.signal?.aborted) {
                cancelled = true;
                break;
              }
              const subMap: Record<string, Array<{ id: string; data: Record<string, any> }>> = {};

              for (const subName of spec.subcollections) {
                if (!tracker.canRead(1)) break;
                const subKey = `${spec.collectionName}/${subName}`;
                const subPageSize = subName === 'reviews' ? 20 : Math.min(basePageSize, 100);
                let subCursor: unknown | null = null;
                const subDocs: Array<{ id: string; data: Record<string, any> }> = [];

                while (true) {
                  if (options?.signal?.aborted) {
                    cancelled = true;
                    break;
                  }
                  if (!tracker.canRead(1)) break;
                  subCallsForRepeatGuard += 1;
                  if (subCallsForRepeatGuard > 3 && paceMs > 0) {
                    await sleepMs(paceMs);
                  }
                  try {
                    const subPage = await adapter.fetchSubcollectionPage({
                      parentCol: spec.collectionName,
                      parentId: rec.id,
                      subName,
                      pageSize: Math.min(subPageSize, Math.max(1, tracker.cap - tracker.readsUsed)),
                      cursor: subCursor,
                    });
                    tracker.consume(Math.max(1, subPage.docs.length));
                    for (const sd of subPage.docs) {
                      subDocs.push({ id: sd.id, data: normalizeForJson(sd.data) });
                    }
                    if (!subPage.hasMore || !subPage.cursor || subPage.docs.length === 0) break;
                    subCursor = subPage.cursor;
                  } catch (subErr: any) {
                    if (isPermissionDeniedError(subErr)) {
                      const blockedKey = `${spec.collectionName}/*/${subName}`;
                      if (!blockedCollections.includes(blockedKey)) {
                        blockedCollections.push(blockedKey);
                      }
                    }
                    break;
                  }
                }

                subMap[subName] = subDocs;
                subcollectionCounts[subKey] = (subcollectionCounts[subKey] || 0) + subDocs.length;
                if (spec.category === 'delete') {
                  totalDeleteEstimate += subDocs.length;
                }
                totalDocs += subDocs.length;
              }

              rec.subcollections = subMap;
            }
          }
        }
      } catch (err: any) {
        if (isPermissionDeniedError(err)) {
          blockedCollections.push(spec.id);
        }
        counts[spec.id] = 0;
        continue;
      }

      counts[spec.id] = exportedRecords.length;
      totalDocs += exportedRecords.length;

      if (spec.id === 'products') {
        const pendingCount = exportedRecords.filter(
          (r) => String(r.data?.status || '') === PENDING_APPROVAL_STATUS
        ).length;
        pendingReviewCount = pendingCount;
        totalDeleteEstimate += Math.max(0, exportedRecords.length - pendingCount);
      } else if (spec.category === 'delete') {
        totalDeleteEstimate += exportedRecords.length;
      }

      const safeFileSlug = spec.id.replace(/[^a-zA-Z0-9_-]/g, '_');
      files.push({
        fileName: `backup-${dateSlug}-${safeFileSlug}.json`,
        mimeType: 'application/json',
        collectionId: spec.id,
        format: 'json',
        recordCount: exportedRecords.length,
        content: JSON.stringify(
          {
            collection: spec.id,
            category: spec.category,
            exportedAt: new Date().toISOString(),
            recordCount: exportedRecords.length,
            records: exportedRecords,
          },
          null,
          2
        ),
      });

      if (csvSet.has(spec.collectionName) && !spec.docId) {
        files.push({
          fileName: `backup-${dateSlug}-${safeFileSlug}.csv`,
          mimeType: 'text/csv;charset=utf-8',
          collectionId: spec.id,
          format: 'csv',
          recordCount: exportedRecords.length,
          content: buildCsvFromRecords(exportedRecords),
        });
        files.push({
          fileName: `backup-${dateSlug}-${safeFileSlug}.xlsx`,
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          collectionId: spec.id,
          format: 'xlsx',
          recordCount: exportedRecords.length,
          content: buildXlsxBytesFromRecords(spec.collectionName, exportedRecords),
        });
      }
    }

    emit('building_files', 'Building manifest…', specs.length);

    const completedAt = Date.now();
    const manifest = {
      tool: 'Sky Automation Tech Business Data Reset (Part A Backup)',
      version: 1,
      completedAt: new Date(completedAt).toISOString(),
      completedAtMs: completedAt,
      databaseId,
      totalDocs,
      totalDeleteEstimate,
      pendingReviewProductsKept: pendingReviewCount,
      estimatedSparkDays:
        totalDeleteEstimate > 0 ? Math.ceil(totalDeleteEstimate / SPARK_DAILY_DELETE_LIMIT) : 0,
      readsUsed: tracker.readsUsed,
      readCap,
      truncated: tracker.truncated,
      cancelled,
      counts,
      subcollectionCounts,
      blockedCollections,
      files: files.map((f) => ({
        fileName: f.fileName,
        format: f.format,
        collectionId: f.collectionId,
        recordCount: f.recordCount,
      })),
    };

    files.unshift({
      fileName: `backup-${dateSlug}-MANIFEST.json`,
      mimeType: 'application/json',
      collectionId: 'manifest',
      format: 'manifest',
      recordCount: totalDocs,
      content: JSON.stringify(manifest, null, 2),
    });

    if (!cancelled && !tracker.truncated) {
      saveBackupCompletionMeta({
        completedAt,
        totalDocs,
        totalDeleteEstimate,
        counts,
        blockedCollections,
      });
    }

    if (options?.autoDownload && typeof document !== 'undefined') {
      // Download manifest first, then stagger files gently so browsers don't suppress them
      for (let i = 0; i < files.length; i += 1) {
        triggerFileDownload(files[i]);
        if (i < files.length - 1) {
          await sleepMs(220);
        }
      }
    }

    emit(cancelled ? 'cancelled' : 'done', cancelled ? 'Cancelled' : 'Complete', specs.length);

    return {
      completedAt,
      databaseId,
      totalDocs,
      totalDeleteEstimate,
      readsUsed: tracker.readsUsed,
      readCap,
      counts,
      subcollectionCounts,
      blockedCollections,
      pendingReviewCount,
      truncated: tracker.truncated,
      cancelled,
      manifest,
      files,
    };
  });
}
