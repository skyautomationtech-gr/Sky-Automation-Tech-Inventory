/**
 * Super Admin Safe Default-Document Provisioner (create-if-not-exists).
 *
 * Kept strictly SEPARATE from src/firebase/dataHealthCheck.ts so Data Health Check
 * remains 100% read-only with zero write/transaction imports.
 *
 * STRICT SAFETY GUARANTEES:
 *  - Super Admin only (assertSuperAdmin).
 *  - Uses runTransaction checking `if (snap.exists()) return 'skipped'` -> NEVER overwrites!
 *  - Idempotent: running a second time creates 0 documents.
 *  - Counters start from highest existing numeric suffix in bounded reads (limit 50),
 *    or 0 when empty (hr_counters/main starts at nextNumber: 1).
 *  - NEVER touches any Finance document or balance (fin_accounts, fin_ledger, fin_settings, fin_summary).
 */
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  runWithMaintenanceExemption,
} from './meteredFirestore';
import { db } from './config';
import { isPermanentSuperAdminEmail } from './sessionProfile';
import { mergeWithDefaultRolePermissions } from '../preOrders/constants';
import { mergeWithDefaultPreOrderSettings } from '../preOrders/templates';
import type { UserProfile } from '../types';

export const COUNTER_SCAN_LIMIT = 50;

export type ProvisionableDefaultDocPath =
  | 'settings/rolePermissions'
  | 'settings/preOrderSettings'
  | 'settings/customerCounter'
  | 'settings/supplierCounter'
  | 'settings/preOrderCounter'
  | 'settings/invoiceCounters'
  | 'hr_counters/main';

export interface ProvisionableDocSpec {
  path: ProvisionableDefaultDocPath;
  labelBn: string;
  descriptionBn: string;
}

export const PROVISIONABLE_DEFAULT_DOC_SPECS: readonly ProvisionableDocSpec[] = [
  {
    path: 'settings/rolePermissions',
    labelBn: 'রোল পারমিশন',
    descriptionBn: 'mergeWithDefaultRolePermissions(null) থেকে ডিফল্ট রোল পারমিশন',
  },
  {
    path: 'settings/preOrderSettings',
    labelBn: 'প্রি-অর্ডার সেটিংস',
    descriptionBn: 'mergeWithDefaultPreOrderSettings(null) থেকে ডিফল্ট টেমপ্লেট ও দিন-সীমা',
  },
  {
    path: 'settings/customerCounter',
    labelBn: 'কাস্টমার কাউন্টার',
    descriptionBn: 'সর্বোচ্চ CUS-XXXX নম্বর অনুযায়ী count (রেকর্ড না থাকলে 0)',
  },
  {
    path: 'settings/supplierCounter',
    labelBn: 'সাপ্লায়ার কাউন্টার',
    descriptionBn: 'সর্বোচ্চ SUP-XXXX নম্বর অনুযায়ী count (রেকর্ড না থাকলে 0)',
  },
  {
    path: 'settings/preOrderCounter',
    labelBn: 'প্রি-অর্ডার কাউন্টার',
    descriptionBn: 'সর্বোচ্চ PO-XXXX নম্বর অনুযায়ী count (রেকর্ড না থাকলে 0)',
  },
  {
    path: 'settings/invoiceCounters',
    labelBn: 'ইনভয়েস কাউন্টার',
    descriptionBn: 'সর্বোচ্চ GZ-/RTX- ইনভয়েস নম্বর অনুযায়ী countersByBrand (রেকর্ড না থাকলে 0)',
  },
  {
    path: 'hr_counters/main',
    labelBn: 'HR কাউন্টার',
    descriptionBn: 'সর্বোচ্চ HR-XXXX + 1 অনুযায়ী nextNumber (রেকর্ড না থাকলে 1)',
  },
] as const;

const ALLOWED_PATH_SET = new Set<string>(PROVISIONABLE_DEFAULT_DOC_SPECS.map((s) => s.path));

export interface DefaultDocPlanItem {
  path: ProvisionableDefaultDocPath;
  labelBn: string;
  descriptionBn: string;
  exists: boolean;
  willCreate: boolean;
  payloadPreview?: Record<string, any>;
}

export interface DefaultDocPlan {
  checkedAt: number;
  items: DefaultDocPlanItem[];
  missingItems: DefaultDocPlanItem[];
  existingItems: DefaultDocPlanItem[];
  estimatedReads: number;
  plannedWrites: number;
}

export interface DefaultDocProvisionResultItem {
  path: ProvisionableDefaultDocPath;
  status: 'created' | 'skipped_exists' | 'error';
  messageBn: string;
}

export interface DefaultDocProvisionResult {
  executedAt: number;
  createdCount: number;
  skippedCount: number;
  errorCount: number;
  results: DefaultDocProvisionResultItem[];
}

export interface DefaultDocProvisionerAdapter {
  docExists: (path: string) => Promise<boolean>;
  listDocs: (colName: string, maxLimit: number) => Promise<Array<{ id: string; data: Record<string, any> }>>;
  createIfNotExistsInTxn: (
    path: string,
    payload: Record<string, any>
  ) => Promise<'created' | 'skipped_exists'>;
}

let testAdapter: DefaultDocProvisionerAdapter | null = null;

export function setDefaultDocProvisionerTestAdapter(
  adapter: DefaultDocProvisionerAdapter | null
): void {
  testAdapter = adapter;
}

function assertSuperAdmin(actor: UserProfile | null | undefined): void {
  if (!actor) {
    throw new Error('ডিফল্ট ডকুমেন্ট তৈরি করতে লগইন করা প্রয়োজন।');
  }
  const role = String(actor.role || '').toLowerCase();
  const allowed =
    role === 'superadmin' || role === 'super_admin' || isPermanentSuperAdminEmail(actor.email);
  if (!allowed) {
    throw new Error('শুধুমাত্র Super Admin অনুপস্থিত ডিফল্ট ডকুমেন্ট তৈরি করতে পারবেন।');
  }
}

function isPermissionDeniedError(err: any): boolean {
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || '').toLowerCase();
  return code.includes('permission-denied') || msg.includes('missing or insufficient permissions');
}

const defaultAdapter: DefaultDocProvisionerAdapter = {
  async docExists(path: string): Promise<boolean> {
    const [col, id] = path.split('/');
    const snap = await getDoc(doc(db, col, id));
    return snap.exists();
  },
  async listDocs(colName: string, maxLimit: number) {
    try {
      const snap = await getDocs(query(collection(db, colName), limit(maxLimit)));
      return snap.docs.map((d) => ({ id: d.id, data: (d.data() || {}) as Record<string, any> }));
    } catch (err) {
      if (isPermissionDeniedError(err)) return [];
      throw err;
    }
  },
  async createIfNotExistsInTxn(
    path: string,
    payload: Record<string, any>
  ): Promise<'created' | 'skipped_exists'> {
    const [col, id] = path.split('/');
    const ref = doc(db, col, id);
    return runTransaction(db, async (txn) => {
      const snap = await txn.get(ref);
      if (snap.exists()) {
        return 'skipped_exists';
      }
      txn.set(ref, payload);
      return 'created';
    });
  },
};

function getAdapter(): DefaultDocProvisionerAdapter {
  return testAdapter || defaultAdapter;
}

export function extractMaxNumericSuffix(values: Array<unknown>, prefixPattern: RegExp): number {
  let maxVal = 0;
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const m = raw.trim().toUpperCase().match(prefixPattern);
    if (m && m[1]) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxVal) {
        maxVal = n;
      }
    }
  }
  return maxVal;
}

async function buildDefaultPayloadForPath(
  path: ProvisionableDefaultDocPath,
  adapter: DefaultDocProvisionerAdapter,
  now: number
): Promise<{ payload: Record<string, any>; reads: number }> {
  switch (path) {
    case 'settings/rolePermissions':
      return {
        payload: { ...mergeWithDefaultRolePermissions(null) },
        reads: 0,
      };
    case 'settings/preOrderSettings':
      return {
        payload: {
          ...mergeWithDefaultPreOrderSettings(null),
          updatedAt: now,
        },
        reads: 0,
      };
    case 'settings/customerCounter': {
      const docs = await adapter.listDocs('customers', COUNTER_SCAN_LIMIT);
      const maxNum = extractMaxNumericSuffix(
        docs.map((d) => d.data.customerId || d.data.customerCode || d.id),
        /CUS-(\d+)/
      );
      return { payload: { count: maxNum }, reads: Math.max(1, docs.length) };
    }
    case 'settings/supplierCounter': {
      const docs = await adapter.listDocs('suppliers', COUNTER_SCAN_LIMIT);
      const maxNum = extractMaxNumericSuffix(
        docs.map((d) => d.data.supplierCode || d.id),
        /SUP-(\d+)/
      );
      return { payload: { count: maxNum }, reads: Math.max(1, docs.length) };
    }
    case 'settings/preOrderCounter': {
      const docs = await adapter.listDocs('preOrders', COUNTER_SCAN_LIMIT);
      const maxNum = extractMaxNumericSuffix(
        docs.map((d) => d.data.preOrderNumber || d.id),
        /PO-(\d+)/
      );
      return { payload: { count: maxNum, updatedAt: now }, reads: Math.max(1, docs.length) };
    }
    case 'settings/invoiceCounters': {
      const docs = await adapter.listDocs('invoices', COUNTER_SCAN_LIMIT);
      const invNums = docs.map((d) => d.data.invoiceNumber || d.id);
      const maxGz = extractMaxNumericSuffix(invNums, /^GZ-(?:[0-9]{2,4}-)?(\d+)/);
      const maxRtx = extractMaxNumericSuffix(invNums, /^RTX-(?:[0-9]{2,4}-)?(\d+)/);
      return {
        payload: {
          satCounter: 0,
          gzCounter: maxGz,
          rtxCounter: maxRtx,
          satCounterRetired: true,
          countersByBrand: {
            GZ: maxGz,
            RTX: maxRtx,
          },
        },
        reads: Math.max(1, docs.length),
      };
    }
    case 'hr_counters/main': {
      const docs = await adapter.listDocs('hr_staff', COUNTER_SCAN_LIMIT);
      const maxHr = extractMaxNumericSuffix(
        docs.map((d) => d.data.hrId || d.id),
        /HR-(\d+)/
      );
      return {
        payload: {
          id: 'main',
          nextNumber: Math.max(1, maxHr + 1),
          updatedAt: now,
        },
        reads: Math.max(1, docs.length),
      };
    }
  }
}

/**
 * Read-only preview: checks which safe default docs are missing and prepares their
 * initial payloads without performing any writes.
 */
export async function planMissingDefaultDocs(
  actor: UserProfile | null | undefined
): Promise<DefaultDocPlan> {
  assertSuperAdmin(actor);

  return runWithMaintenanceExemption('default_doc_provisioner_plan', async () => {
    const adapter = getAdapter();
    const now = Date.now();
    let estimatedReads = 0;
    const items: DefaultDocPlanItem[] = [];

    for (const spec of PROVISIONABLE_DEFAULT_DOC_SPECS) {
      estimatedReads += 1;
      const exists = await adapter.docExists(spec.path);
      if (exists) {
        items.push({
          ...spec,
          exists: true,
          willCreate: false,
        });
      } else {
        const built = await buildDefaultPayloadForPath(spec.path, adapter, now);
        estimatedReads += built.reads;
        items.push({
          ...spec,
          exists: false,
          willCreate: true,
          payloadPreview: built.payload,
        });
      }
    }

    const missingItems = items.filter((i) => !i.exists);
    const existingItems = items.filter((i) => i.exists);

    return {
      checkedAt: now,
      items,
      missingItems,
      existingItems,
      estimatedReads,
      plannedWrites: missingItems.length,
    };
  });
}

/**
 * Creates ONLY missing safe default documents inside runTransaction (create-if-not-exists).
 * NEVER overwrites existing documents and NEVER touches any Finance document/balance.
 */
export async function createMissingDefaultDocs(
  paths: ProvisionableDefaultDocPath[],
  actor: UserProfile | null | undefined
): Promise<DefaultDocProvisionResult> {
  assertSuperAdmin(actor);

  const uniquePaths = Array.from(new Set(paths)).filter((p) => ALLOWED_PATH_SET.has(p));

  return runWithMaintenanceExemption('default_doc_provisioner_apply', async () => {
    const adapter = getAdapter();
    const now = Date.now();
    const results: DefaultDocProvisionResultItem[] = [];
    let createdCount = 0;
    let skippedCount = 0;
    let errorCount = 0;

    for (const docPath of uniquePaths) {
      try {
        // Fast check before scanning records for counter defaults
        const alreadyExists = await adapter.docExists(docPath);
        if (alreadyExists) {
          skippedCount += 1;
          results.push({
            path: docPath,
            status: 'skipped_exists',
            messageBn: 'আগে থেকেই আছে — ওভাররাইট করা হয়নি।',
          });
          continue;
        }

        const { payload } = await buildDefaultPayloadForPath(docPath, adapter, now);
        const outcome = await adapter.createIfNotExistsInTxn(docPath, payload);
        if (outcome === 'created') {
          createdCount += 1;
          results.push({
            path: docPath,
            status: 'created',
            messageBn: 'সফলভাবে তৈরি হয়েছে।',
          });
        } else {
          skippedCount += 1;
          results.push({
            path: docPath,
            status: 'skipped_exists',
            messageBn: 'ট্রানজাকশনে বিদ্যমান পাওয়া গেছে — ওভাররাইট করা হয়নি।',
          });
        }
      } catch (err: any) {
        errorCount += 1;
        results.push({
          path: docPath,
          status: 'error',
          messageBn: isPermissionDeniedError(err)
            ? 'পারমিশন নেই (বর্তমান firestore.rules অনুযায়ী অনুমোদিত নয়)।'
            : err?.message || 'তৈরি করতে সমস্যা হয়েছে।',
        });
      }
    }

    return {
      executedAt: now,
      createdCount,
      skippedCount,
      errorCount,
      results,
    };
  });
}
