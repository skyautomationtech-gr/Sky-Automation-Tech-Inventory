/**
 * Business Reset Tool — PART B: RESUMABLE DELETION ENGINE
 * Strictly Super Admin / Owner only.
 * Protected by:
 *   1. Hard-coded KEEP/RESET allowlist check (assertDeletePlanSafe)
 *   2. Four mandatory gates (preview, backup OR ack, exact phrase, 5s final dialog)
 *   3. Bounded pagination (limit 300 by documentId), children before parents
 *   4. writeBatch <= 400 deletes, 18,000 deletes/day Spark limit (auto-stop + resume)
 *   5. Live re-check of pending_review products right before each product delete batch
 *   6. Scoped maintenance exemption (turned OFF immediately in finally)
 */
import {
  collection,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runWithMaintenanceExemption,
  runWithMeterScreen,
  setDoc,
  startAfter,
  updateDoc,
  where,
  writeBatch,
} from './meteredFirestore';
import { sendEmailVerification } from 'firebase/auth';
import { auth, db } from './config';
import { dbCache, isPermanentSuperAdminEmail, localStore } from './sessionProfile';
import { invalidateHrStaffCache } from './hrDb';
import { invalidateHrReviewsCache } from './hrReviewsDb';
import { resetDashboardSummaryCache } from './dashboardSummary';
import { bumpCompanyDataEpoch } from './dataEpoch';
import {
  PENDING_APPROVAL_STATUS,
  SPARK_SAFE_DAILY_DELETE_LIMIT,
  assertDeletePlanSafe,
  buildResetDeletePlan,
  type DeletePlanStep,
} from './businessResetSchema';
import type { UserProfile } from '../types';

export const RESET_CONFIRM_PHRASE = 'DELETE EVERYTHING EXCEPT PENDING APPROVAL PRODUCTS';
export const RESET_PAGE_SIZE = 300;
export const RESET_BATCH_MAX_DELETES = 400;
export const RESET_ENGINE_DEFAULT_READ_CAP = 50_000;
export const RESET_ENGINE_STATE_KEY = 'sat_business_reset_engine_state_v1';
export const RESET_DAILY_COUNTER_KEY = 'sat_business_reset_daily_deletes_v1';
export const RESET_DAILY_LIMIT_MESSAGE =
  'Daily limit reached, resume after 14:00 Asia/Dhaka (quota reset)';
export const RESET_PERMISSION_GUIDE_MESSAGE =
  'Permission denied by Firestore rules. Publish docs/firestore.rules.reset-window.txt in Firebase Console (Firestore > Rules), run the reset, then publish your normal firestore.rules again immediately afterwards.';

export type ResetRunStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'daily_limit_reached'
  | 'quota_exceeded'
  | 'permission_denied'
  | 'cancelled'
  | 'completed'
  | 'error';

export interface ResetGatesInput {
  isOwnerOrSuperAdmin: boolean;
  hasPreviewInSession: boolean;
  hasValidBackup24h: boolean;
  noBackupAcknowledged: boolean;
  typedPhrase: string;
}

export interface ResetGatesStatus {
  gateOwner: boolean;
  gatePreview: boolean;
  gateBackupOrAck: boolean;
  gatePhrase: boolean;
  allPassed: boolean;
}

export function evaluateResetGates(input: ResetGatesInput): ResetGatesStatus {
  const gateOwner = Boolean(input.isOwnerOrSuperAdmin);
  const gatePreview = Boolean(input.hasPreviewInSession);
  const gateBackupOrAck = Boolean(input.hasValidBackup24h || input.noBackupAcknowledged);
  const gatePhrase = input.typedPhrase === RESET_CONFIRM_PHRASE;
  return {
    gateOwner,
    gatePreview,
    gateBackupOrAck,
    gatePhrase,
    allPassed: gateOwner && gatePreview && gateBackupOrAck && gatePhrase,
  };
}

export interface ResetSavedState {
  status: ResetRunStatus;
  phase: 'deleting' | 'resetting' | 'recomputing' | 'clearing_caches' | 'done';
  currentStepIndex: number;
  currentStepId: string;
  currentDocCursor: string | null;
  currentParentCursor: string | null;
  deletedByCollection: Record<string, number>;
  totalDeleted: number;
  totalReads: number;
  keptProductsCount: number;
  skippedStatusChanged: Array<{ id: string; name?: string; reason: string }>;
  resetDone: string[];
  errors: string[];
  startedAt: number;
  updatedAt: number;
  completedAt: number | null;
  lastMessage: string;
  dayKeyPacific: string;
  deletesToday: number;
  estimatedTotalDeletes: number;
}

export interface ResetFinalReport {
  completedAt: number;
  status: ResetRunStatus;
  totalDeleted: number;
  totalReads: number;
  deletedByCollection: Record<string, number>;
  keptPendingCount: number;
  skippedStatusChanged: Array<{ id: string; name?: string; reason: string }>;
  resetItems: string[];
  errors: string[];
  cachesClearedCount: number;
  dataEpochBumped?: boolean;
  dataEpochAt?: number;
  message: string;
}

export interface ResetEngineController {
  paused: boolean;
  cancelled: boolean;
}

export interface BusinessResetWriteAdapter {
  fetchPageIdsAndData: (params: {
    colName: string;
    pageSize: number;
    cursor: string | null;
  }) => Promise<{ docs: Array<{ id: string; data: Record<string, any> }>; cursor: string | null; hasMore: boolean }>;
  fetchSubcollectionIds: (params: {
    parentCol: string;
    parentId: string;
    subName: string;
    pageSize: number;
    cursor: string | null;
  }) => Promise<{ ids: string[]; cursor: string | null; hasMore: boolean }>;
  recheckProductStatus: (productId: string) => Promise<string | null>;
  deleteBatchPaths: (paths: string[]) => Promise<void>;
  resetDoc: (colName: string, docId: string, patch: Record<string, any>, merge?: boolean) => Promise<void>;
  readCollectionIds: (colName: string, maxLimit: number) => Promise<Array<{ id: string; data: Record<string, any> }>>;
  readKeptPendingProducts: () => Promise<Array<{ id: string; data: Record<string, any> }>>;
  clearAppCaches?: () => number;
  bumpDataEpoch?: (actorUid?: string) => Promise<{ dataEpochAt: number }>;
}

let customWriteAdapter: BusinessResetWriteAdapter | null = null;
let defaultBatchPauseMs = 350;

export function setBusinessResetWriteTestAdapter(
  adapter: BusinessResetWriteAdapter | null,
  options?: { batchPauseMs?: number }
): void {
  customWriteAdapter = adapter;
  defaultBatchPauseMs = options?.batchPauseMs !== undefined ? options.batchPauseMs : adapter ? 0 : 350;
}

export function getPacificDayKey(nowMs: number = Date.now()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(nowMs));
  } catch {
    return new Date(nowMs).toISOString().slice(0, 10);
  }
}

export function getDailyDeleteCount(nowMs: number = Date.now()): { dayKey: string; count: number } {
  const dayKey = getPacificDayKey(nowMs);
  if (typeof localStorage === 'undefined') return { dayKey, count: 0 };
  try {
    const raw = localStorage.getItem(RESET_DAILY_COUNTER_KEY);
    if (!raw) return { dayKey, count: 0 };
    const parsed = JSON.parse(raw);
    if (parsed && parsed.dayKey === dayKey && typeof parsed.count === 'number') {
      return { dayKey, count: Math.max(0, Math.floor(parsed.count)) };
    }
  } catch {}
  return { dayKey, count: 0 };
}

function saveDailyDeleteCount(dayKey: string, count: number): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(RESET_DAILY_COUNTER_KEY, JSON.stringify({ dayKey, count }));
  } catch {}
}

export function loadSavedResetState(): ResetSavedState | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(RESET_ENGINE_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.currentStepIndex !== 'number') return null;
    return parsed as ResetSavedState;
  } catch {
    return null;
  }
}

function saveResetState(state: ResetSavedState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(RESET_ENGINE_STATE_KEY, JSON.stringify(state));
  } catch {}
}

export function clearSavedResetState(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(RESET_ENGINE_STATE_KEY);
  } catch {}
}

function assertSuperAdminOwner(user: UserProfile | null | undefined): void {
  if (!user) {
    throw new Error('Authentication required for Business Reset Part B.');
  }
  const role = String(user.role || '').toLowerCase();
  if (role !== 'superadmin' && role !== 'super_admin' && !isPermanentSuperAdminEmail(user.email)) {
    throw new Error('Only the owner / Super Admin can execute Business Reset Part B.');
  }
}

function isPermissionDeniedError(err: any): boolean {
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || '').toLowerCase();
  return code.includes('permission-denied') || msg.includes('missing or insufficient permissions');
}

function isQuotaExceededError(err: any): boolean {
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || '').toLowerCase();
  return (
    code.includes('resource-exhausted') ||
    msg.includes('quota exceeded') ||
    msg.includes('resource-exhausted') ||
    msg.includes('free daily')
  );
}

export interface ResetRulesCheckResult {
  ready: boolean;
  email: string;
  emailVerified: boolean;
  message: string;
}

/**
 * Lightweight 1-read check (explicit button click only) to verify whether
 * docs/firestore.rules.reset-window.txt is currently published and the signed-in
 * owner email token is verified.
 */
export async function sendOwnerVerificationEmail(
  user: UserProfile | null | undefined
): Promise<{ sent: boolean; alreadyVerified: boolean; message: string }> {
  assertSuperAdminOwner(user);
  const currentUser = auth?.currentUser;
  if (!currentUser) {
    throw new Error('No active Firebase Auth session found. Please sign in again.');
  }
  await currentUser.reload().catch(() => {});
  if (currentUser.emailVerified) {
    await currentUser.getIdToken(true).catch(() => {});
    return {
      sent: false,
      alreadyVerified: true,
      message: 'Your email is already verified! Click "Check reset rules (1 read)" now.',
    };
  }
  await sendEmailVerification(currentUser);
  return {
    sent: true,
    alreadyVerified: false,
    message:
      'Verification link sent to skyautomationtech@gmail.com! Open Gmail (check Inbox/Spam), click the link, then click "Check reset rules (1 read)".',
  };
}

export async function checkResetWindowRulesStatus(
  user: UserProfile | null | undefined
): Promise<ResetRulesCheckResult> {
  assertSuperAdminOwner(user);
  const currentUser = auth?.currentUser;
  if (currentUser && !currentUser.emailVerified) {
    await currentUser.reload().catch(() => {});
    if (currentUser.emailVerified) {
      await currentUser.getIdToken(true).catch(() => {});
    }
  }
  const email = String(currentUser?.email || user?.email || '');
  const emailVerified = Boolean(currentUser?.emailVerified);

  if (!email) {
    return {
      ready: false,
      email: '',
      emailVerified: false,
      message: 'No active Firebase Auth session found. Please sign out and sign in again.',
    };
  }
  if (!emailVerified) {
    return {
      ready: false,
      email,
      emailVerified: false,
      message: `Signed in as ${email}, but email_verified is false. Click "Send verification email" below, click the link in Gmail (check Inbox/Spam), then click "Check reset rules (1 read)" again.`,
    };
  }
  if (email.toLowerCase() !== 'skyautomationtech@gmail.com') {
    return {
      ready: false,
      email,
      emailVerified,
      message: `Signed in as ${email}. Temporary reset rules only allow skyautomationtech@gmail.com.`,
    };
  }

  try {
    await runWithMaintenanceExemption('check_reset_rules', () =>
      getDocs(query(collection(db, 'publicTracking'), limit(1)))
    );
    return {
      ready: true,
      email,
      emailVerified: true,
      message:
        'Temporary reset rules are ACTIVE! You can run the reset now. Remember to publish normal firestore.rules immediately after completion.',
    };
  } catch (err: any) {
    if (isPermissionDeniedError(err)) {
      return {
        ready: false,
        email,
        emailVerified: true,
        message:
          'Temporary reset rules are NOT published yet in Firebase Console. Copy docs/firestore.rules.reset-window.txt into Firebase Console > Firestore > Rules and click Publish, then check again.',
      };
    }
    return {
      ready: false,
      email,
      emailVerified: true,
      message: `Could not verify reset rules: ${err?.message || 'Unknown error.'}`,
    };
  }
}

async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultClearAllBusinessCaches(): number {
  let cleared = 0;
  try {
    dbCache.clearAll();
    cleared += 1;
  } catch {}
  try {
    resetDashboardSummaryCache();
    cleared += 1;
  } catch {}
  try {
    invalidateHrStaffCache();
    invalidateHrReviewsCache();
    cleared += 1;
  } catch {}

  const preserveLocalStoreKeys = (k: string): boolean => {
    if (k.startsWith('user_')) return true;
    return [
      'company_settings',
      'role_permissions',
      'sub_brands',
      'categories',
      'brands',
      'product_colors',
      'product_models',
    ].includes(k);
  };

  try {
    cleared += localStore.removeMatching((k) => !preserveLocalStoreKeys(k));
  } catch {}

  if (typeof localStorage !== 'undefined') {
    const preservePrefixes = [
      'firebase:',
      'sat_business_reset_',
      'sat_theme',
      'theme',
      'sat_dev_fs_meter',
      'sat_otp_verified',
      'sat_login_',
      'sat_cache_user_',
      'sat_sync_ts_user_',
      'sat_cache_company_settings',
      'sat_sync_ts_company_settings',
      'sat_cache_role_permissions',
      'sat_sync_ts_role_permissions',
      'sat_cache_sub_brands',
      'sat_sync_ts_sub_brands',
      'sat_cache_categories',
      'sat_sync_ts_categories',
      'sat_cache_brands',
      'sat_sync_ts_brands',
      'sat_cache_product_colors',
      'sat_sync_ts_product_colors',
      'sat_cache_product_models',
      'sat_sync_ts_product_models',
    ];
    const cachePrefixes = [
      'sat_',
      'cache_',
      'orders_',
      'customers_',
      'invoices_',
      'products_',
      'preorders_',
      'fin_',
      'hr_',
      'dashboard_',
    ];
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (preservePrefixes.some((p) => k.startsWith(p))) continue;
      if (cachePrefixes.some((p) => k.startsWith(p)) || k.includes('cache')) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      localStorage.removeItem(k);
      cleared += 1;
    }
  }

  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('sat:business-reset-cleared'));
    }
  } catch {}

  return cleared;
}

export async function zeroDashboardSummaryAndCaches(
  user: UserProfile | null | undefined
): Promise<{ pendingProductsCount: number; cachesCleared: number }> {
  assertSuperAdminOwner(user);
  const nowMs = Date.now();
  let pendingProductsCount = 0;
  try {
    const snap = await getDocs(
      query(collection(db, 'products'), where('status', '==', PENDING_APPROVAL_STATUS), limit(300))
    );
    pendingProductsCount = snap.size;
  } catch {
    pendingProductsCount = 0;
  }

  const zeroSummary = {
    id: 'inventory',
    totalValuation: 0,
    totalUnits: 0,
    skuCount: 0,
    lowStockCount: 0,
    lowStockList: [],
    categoryCounts: {},
    outOfStockCount: 0,
    archiveCount: 0,
    pendingProductsCount,
    deletionRequestsCount: 0,
    updatedAt: nowMs,
    updatedBy: user!.id,
  };

  await setDoc(doc(db, 'dashboard_summary', 'inventory'), zeroSummary, { merge: false });
  const cachesCleared = defaultClearAllBusinessCaches();
  return { pendingProductsCount, cachesCleared };
}

export async function resetAllBusinessCountersToStartFromOne(
  user: UserProfile | null | undefined
): Promise<{ resetItems: string[]; nextIds: string[]; errors: string[] }> {
  assertSuperAdminOwner(user);
  const nowMs = Date.now();
  const brandCodes = new Set<string>(['GZ', 'RTX']);

  // Discover any custom sub-brand codes and existing countersByBrand keys (<= 2 reads)
  try {
    const existingInvSnap = await getDoc(doc(db, 'settings', 'invoiceCounters'));
    if (existingInvSnap.exists()) {
      const existingByBrand = (existingInvSnap.data() as Record<string, any>)?.countersByBrand;
      if (existingByBrand && typeof existingByBrand === 'object') {
        for (const k of Object.keys(existingByBrand)) {
          const clean = String(k || '').trim().toUpperCase();
          if (clean && clean !== 'SAT') brandCodes.add(clean);
        }
      }
    }
  } catch {}

  try {
    const subSnap = await getDocs(query(collection(db, 'subBrands'), limit(100)));
    for (const d of subSnap.docs) {
      const data = (d.data() || {}) as Record<string, any>;
      const code = String(data.shortCode || d.id || '').trim().toUpperCase();
      if (code && code !== 'SAT') brandCodes.add(code);
    }
  } catch {}

  const countersByBrand: Record<string, number> = {};
  for (const code of brandCodes) {
    countersByBrand[code] = 0;
  }

  const resetItems: string[] = [];
  const nextIds: string[] = [];
  const errors: string[] = [];

  const ops: Array<{ label: string; nextId: string; run: () => Promise<void> }> = [
    {
      label: `settings/invoiceCounters (${Array.from(brandCodes).sort().join(', ')}) → 0`,
      nextId: Array.from(brandCodes).sort().map((c) => `${c}-INV-0001`).join(', '),
      run: () =>
        setDoc(
          doc(db, 'settings', 'invoiceCounters'),
          {
            countersByBrand,
            gzCounter: 0,
            rtxCounter: 0,
            satCounterRetired: true,
            lastInvoiceNumber: 0,
            nextNumber: 0,
            orderCounter: 0,
            updatedAt: nowMs,
          },
          { merge: true }
        ),
    },
    {
      label: 'settings/customerCounter → count: 0',
      nextId: 'CUS-0001',
      run: () =>
        setDoc(
          doc(db, 'settings', 'customerCounter'),
          { count: 0, nextNumber: 0, lastNumber: 0, updatedAt: nowMs },
          { merge: false }
        ),
    },
    {
      label: 'settings/preOrderCounter → count: 0',
      nextId: 'PO-0001',
      run: () =>
        setDoc(
          doc(db, 'settings', 'preOrderCounter'),
          { count: 0, nextNumber: 0, lastNumber: 0, updatedAt: nowMs },
          { merge: false }
        ),
    },
    {
      label: 'settings/supplierCounter → count: 0',
      nextId: 'SUP-0001',
      run: () =>
        setDoc(
          doc(db, 'settings', 'supplierCounter'),
          { count: 0, nextNumber: 0, lastNumber: 0, updatedAt: nowMs },
          { merge: false }
        ),
    },
    {
      label: 'hr_counters/main → nextNumber: 1',
      nextId: 'HR-0001',
      run: () =>
        setDoc(
          doc(db, 'hr_counters', 'main'),
          { id: 'main', nextNumber: 1, updatedAt: nowMs },
          { merge: false }
        ),
    },
  ];

  for (const op of ops) {
    try {
      await op.run();
      resetItems.push(op.label);
      nextIds.push(op.nextId);
    } catch (err: any) {
      errors.push(`${op.label}: ${err?.message || 'Permission denied or failed.'}`);
    }
  }

  return { resetItems, nextIds, errors };
}

const defaultWriteAdapter: BusinessResetWriteAdapter = {
  async fetchPageIdsAndData({ colName, pageSize, cursor }) {
    const colRef = collection(db, colName);
    const q = cursor
      ? query(colRef, orderBy(documentId()), startAfter(cursor), limit(pageSize))
      : query(colRef, orderBy(documentId()), limit(pageSize));
    const snap = await getDocs(q);
    const docs = snap.docs.map((d) => ({
      id: d.id,
      data: (d.data() || {}) as Record<string, any>,
    }));
    const lastId = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1].id : null;
    return { docs, cursor: lastId, hasMore: snap.docs.length === pageSize };
  },

  async fetchSubcollectionIds({ parentCol, parentId, subName, pageSize, cursor }) {
    const colRef = collection(db, parentCol, parentId, subName);
    const q = cursor
      ? query(colRef, orderBy(documentId()), startAfter(cursor), limit(pageSize))
      : query(colRef, orderBy(documentId()), limit(pageSize));
    const snap = await getDocs(q);
    const ids = snap.docs.map((d) => d.id);
    const lastId = ids.length > 0 ? ids[ids.length - 1] : null;
    return { ids, cursor: lastId, hasMore: ids.length === pageSize };
  },

  async recheckProductStatus(productId) {
    const snap = await getDoc(doc(db, 'products', productId));
    if (!snap.exists()) return null;
    const data = snap.data() as Record<string, any>;
    return String(data?.status || '');
  },

  async deleteBatchPaths(paths) {
    if (paths.length === 0) return;
    if (paths.length > RESET_BATCH_MAX_DELETES) {
      throw new Error(`Batch exceeds max delete limit (${RESET_BATCH_MAX_DELETES}).`);
    }
    const batch = writeBatch(db);
    for (const fullPath of paths) {
      const segs = fullPath.split('/');
      const ref = (doc as any)(db, ...segs);
      batch.delete(ref);
    }
    await batch.commit();
  },

  async resetDoc(colName, docId, patch, merge = true) {
    const ref = doc(db, colName, docId);
    if (merge) {
      await setDoc(ref, patch, { merge: true });
    } else {
      await setDoc(ref, patch);
    }
  },

  async readCollectionIds(colName, maxLimit) {
    const snap = await getDocs(query(collection(db, colName), orderBy(documentId()), limit(maxLimit)));
    return snap.docs.map((d) => ({
      id: d.id,
      data: (d.data() || {}) as Record<string, any>,
    }));
  },

  async readKeptPendingProducts() {
    const snap = await getDocs(
      query(collection(db, 'products'), where('status', '==', PENDING_APPROVAL_STATUS), limit(300))
    );
    return snap.docs.map((d) => ({
      id: d.id,
      data: (d.data() || {}) as Record<string, any>,
    }));
  },

  clearAppCaches: defaultClearAllBusinessCaches,
};

function getAdapter(): BusinessResetWriteAdapter {
  return customWriteAdapter || defaultWriteAdapter;
}

function computeInventorySummaryFromPendingProducts(
  products: Array<{ id: string; data: Record<string, any> }>,
  actorUid: string,
  nowMs: number
) {
  // Pending-approval products are NEVER counted in live Dashboard inventory KPIs
  // (matches src/firebase/dashboardSummary.ts: product.status !== 'approved' is excluded).
  return {
    id: 'inventory',
    totalValuation: 0,
    totalUnits: 0,
    skuCount: 0,
    lowStockCount: 0,
    lowStockList: [],
    categoryCounts: {},
    outOfStockCount: 0,
    archiveCount: 0,
    pendingProductsCount: products.length,
    deletionRequestsCount: 0,
    updatedAt: nowMs,
    updatedBy: actorUid,
  };
}

export function formatResetFinalReport(report: ResetFinalReport): string {
  const lines = [
    '=== BUSINESS DATA RESET — PART B FINAL REPORT ===',
    `Status: ${report.status.toUpperCase()}`,
    `Completed At: ${new Date(report.completedAt).toISOString()}`,
    `Total Deleted: ${report.totalDeleted.toLocaleString()}`,
    `Total Reads: ${report.totalReads.toLocaleString()}`,
    `Kept pending_review Products: ${report.keptPendingCount}`,
    `Skipped (status changed during run): ${report.skippedStatusChanged.length}`,
    `Local Caches Cleared: ${report.cachesClearedCount}`,
    `Data Epoch Incremented (forces all devices to clear caches): ${
      report.dataEpochBumped
        ? `YES${report.dataEpochAt ? ` (at ${new Date(report.dataEpochAt).toISOString()})` : ''}`
        : 'NO'
    }`,
    '',
    'Deleted Per Collection:',
  ];

  for (const [key, count] of Object.entries(report.deletedByCollection)) {
    lines.push(`- ${key}: ${count.toLocaleString()}`);
  }

  if (report.resetItems.length > 0) {
    lines.push('', 'Reset Actions Completed:');
    for (const r of report.resetItems) lines.push(`- ${r}`);
  }

  if (report.skippedStatusChanged.length > 0) {
    lines.push('', 'Skipped Products (status changed to pending_review during run):');
    for (const s of report.skippedStatusChanged) {
      lines.push(`- ${s.id}${s.name ? ` (${s.name})` : ''}: ${s.reason}`);
    }
  }

  if (report.errors.length > 0) {
    lines.push('', 'Errors / Warnings:');
    for (const e of report.errors) lines.push(`- ${e}`);
  }

  return lines.join('\n');
}

export async function runBusinessDataResetEngine(params: {
  user: UserProfile | null | undefined;
  gates: ResetGatesInput;
  estimatedTotalDeletes?: number;
  dailyLimit?: number;
  readCap?: number;
  resumeFromSaved?: boolean;
  controller?: ResetEngineController;
  nowMs?: () => number;
  batchPauseMs?: number;
  onProgress?: (state: ResetSavedState, speedDeletesPerSec: number) => void;
}): Promise<ResetFinalReport> {
  assertSuperAdminOwner(params.user);

  const gateCheck = evaluateResetGates(params.gates);
  if (!gateCheck.allPassed) {
    throw new Error('Cannot run reset: all mandatory safety gates must pass first.');
  }

  const plan: DeletePlanStep[] = buildResetDeletePlan();
  assertDeletePlanSafe(plan); // Hard runtime guard against KEEP/RESET deletion

  const adapter = getAdapter();
  const nowFn = params.nowMs || (() => Date.now());
  const startNow = nowFn();
  const dailyLimit = Math.max(1, Math.min(SPARK_SAFE_DAILY_DELETE_LIMIT, params.dailyLimit ?? SPARK_SAFE_DAILY_DELETE_LIMIT));
  const readCap = Math.max(500, params.readCap ?? RESET_ENGINE_DEFAULT_READ_CAP);
  const pauseMs = params.batchPauseMs !== undefined ? params.batchPauseMs : defaultBatchPauseMs;
  const ctrl = params.controller || { paused: false, cancelled: false };

  const dayCounter = getDailyDeleteCount(startNow);
  const existing = params.resumeFromSaved ? loadSavedResetState() : null;

  const state: ResetSavedState = existing
    ? {
        ...existing,
        status: 'running',
        updatedAt: startNow,
        dayKeyPacific: dayCounter.dayKey,
        deletesToday: dayCounter.count,
        lastMessage: 'Resuming reset…',
      }
    : {
        status: 'running',
        phase: 'deleting',
        currentStepIndex: 0,
        currentStepId: plan[0]?.id || '',
        currentDocCursor: null,
        currentParentCursor: null,
        deletedByCollection: {},
        totalDeleted: 0,
        totalReads: 0,
        keptProductsCount: 0,
        skippedStatusChanged: [],
        resetDone: [],
        errors: [],
        startedAt: startNow,
        updatedAt: startNow,
        completedAt: null,
        lastMessage: 'Starting reset…',
        dayKeyPacific: dayCounter.dayKey,
        deletesToday: dayCounter.count,
        estimatedTotalDeletes: Math.max(0, params.estimatedTotalDeletes || 0),
      };

  const sessionStartDeletes = state.totalDeleted;
  const sessionStartMs = startNow;

  const emitProgress = (msg?: string) => {
    const now = nowFn();
    state.updatedAt = now;
    if (msg) state.lastMessage = msg;
    saveResetState(state);
    saveDailyDeleteCount(state.dayKeyPacific, state.deletesToday);
    const elapsedSec = Math.max(0.001, (now - sessionStartMs) / 1000);
    const speed = Math.round(((state.totalDeleted - sessionStartDeletes) / elapsedSec) * 10) / 10;
    params.onProgress?.({ ...state, deletedByCollection: { ...state.deletedByCollection } }, speed);
  };

  const waitWhilePaused = async (): Promise<boolean> => {
    while (ctrl.paused && !ctrl.cancelled) {
      state.status = 'paused';
      emitProgress('Paused by user.');
      await sleepMs(150);
    }
    if (ctrl.cancelled) {
      state.status = 'cancelled';
      emitProgress('Cancelled by user. Progress saved for resume.');
      return false;
    }
    if (state.status === 'paused') {
      state.status = 'running';
      emitProgress('Resumed.');
    }
    return true;
  };

  const checkDailyBudget = (): boolean => {
    const currentDay = getPacificDayKey(nowFn());
    if (currentDay !== state.dayKeyPacific) {
      state.dayKeyPacific = currentDay;
      state.deletesToday = 0;
    }
    if (state.deletesToday >= dailyLimit) {
      state.status = 'daily_limit_reached';
      emitProgress(RESET_DAILY_LIMIT_MESSAGE);
      return false;
    }
    return true;
  };

  const checkReadCap = (): boolean => {
    if (state.totalReads >= readCap) {
      state.status = 'paused';
      emitProgress(`Reset read cap reached (${state.totalReads}/${readCap}). Raise cap to resume.`);
      return false;
    }
    return true;
  };

  const commitDeletes = async (colKey: string, paths: string[]): Promise<boolean> => {
    if (paths.length === 0) return true;
    const okPaused = await waitWhilePaused();
    if (!okPaused) return false;
    if (!checkDailyBudget()) return false;

    const remainingDaily = Math.max(0, dailyLimit - state.deletesToday);
    if (remainingDaily <= 0) {
      state.status = 'daily_limit_reached';
      emitProgress(RESET_DAILY_LIMIT_MESSAGE);
      return false;
    }

    let offset = 0;
    while (offset < paths.length) {
      if (!(await waitWhilePaused())) return false;
      if (!checkDailyBudget()) return false;

      const allowNow = Math.min(RESET_BATCH_MAX_DELETES, dailyLimit - state.deletesToday);
      const chunk = paths.slice(offset, offset + allowNow);
      if (chunk.length === 0) {
        state.status = 'daily_limit_reached';
        emitProgress(RESET_DAILY_LIMIT_MESSAGE);
        return false;
      }

      try {
        await adapter.deleteBatchPaths(chunk);
      } catch (err: any) {
        const verifiedFlag = auth?.currentUser ? String(Boolean(auth.currentUser.emailVerified)) : 'no-auth';
        if (isPermissionDeniedError(err)) {
          state.status = 'permission_denied';
          const detail = `${RESET_PERMISSION_GUIDE_MESSAGE} (op: delete, emailVerified: ${verifiedFlag})`;
          state.errors.push(`${colKey}: ${detail}`);
          emitProgress(detail);
          return false;
        }
        if (isQuotaExceededError(err)) {
          state.status = 'quota_exceeded';
          state.errors.push(`${colKey}: Firestore quota exceeded. ${RESET_DAILY_LIMIT_MESSAGE}`);
          emitProgress(RESET_DAILY_LIMIT_MESSAGE);
          return false;
        }
        state.status = 'error';
        state.errors.push(`${colKey}: ${err?.message || 'Batch delete failed.'}`);
        emitProgress(err?.message || 'Batch delete failed.');
        return false;
      }

      state.deletedByCollection[colKey] = (state.deletedByCollection[colKey] || 0) + chunk.length;
      state.totalDeleted += chunk.length;
      state.deletesToday += chunk.length;
      offset += chunk.length;
      emitProgress(`Deleting ${colKey}… (${state.totalDeleted.toLocaleString()} deleted)`);

      if (offset < paths.length && pauseMs > 0) {
        await sleepMs(pauseMs);
      }
    }

    return true;
  };

  const handleStepError = (colKey: string, err: any, opLabel: string = 'read') => {
    const verifiedFlag = auth?.currentUser ? String(Boolean(auth.currentUser.emailVerified)) : 'no-auth';
    if (isPermissionDeniedError(err)) {
      state.status = 'permission_denied';
      const detail = `${RESET_PERMISSION_GUIDE_MESSAGE} (op: ${opLabel}, emailVerified: ${verifiedFlag})`;
      state.errors.push(`${colKey}: ${detail}`);
      emitProgress(detail);
      return;
    }
    if (isQuotaExceededError(err)) {
      state.status = 'quota_exceeded';
      state.errors.push(`${colKey}: Firestore quota exceeded. ${RESET_DAILY_LIMIT_MESSAGE}`);
      emitProgress(RESET_DAILY_LIMIT_MESSAGE);
      return;
    }
    state.status = 'error';
    state.errors.push(`${colKey} (${opLabel}): ${err?.message || 'Operation failed.'}`);
    emitProgress(err?.message || 'Operation failed.');
  };

  let cachesClearedCount = 0;
  let dataEpochBumped = false;
  let dataEpochAt: number | undefined;

  await runWithMeterScreen('business_reset_part_b', () =>
    runWithMaintenanceExemption('business_reset_part_b', async () => {
      // PHASE 1: DELETION (children before parents)
      state.phase = 'deleting';
      emitProgress('Running deletion plan (children before parents)…');

      for (let i = state.currentStepIndex; i < plan.length; i += 1) {
        const step = plan[i];
        state.currentStepIndex = i;
        state.currentStepId = step.id;

        if (!(await waitWhilePaused())) return;
        if (!checkDailyBudget()) return;
        if (!checkReadCap()) return;

        // Singleton delete (e.g., settings/accountingBaseline)
        if (step.docId) {
          const ok = await commitDeletes(step.id, [`${step.collectionName}/${step.docId}`]);
          if (!ok) return;
          state.currentDocCursor = null;
          continue;
        }

        // Subcollection parents: delete ALL children FIRST, then parent!
        if (step.subcollections && step.subcollections.length > 0) {
          let parentCursor = state.currentParentCursor;
          while (true) {
            if (!(await waitWhilePaused())) return;
            if (!checkDailyBudget()) return;
            if (!checkReadCap()) return;

            let parentPage: {
              docs: Array<{ id: string; data: Record<string, any> }>;
              cursor: string | null;
              hasMore: boolean;
            };
            try {
              parentPage = await adapter.fetchPageIdsAndData({
                colName: step.collectionName,
                pageSize: Math.min(RESET_PAGE_SIZE, step.maxPageSize || RESET_PAGE_SIZE),
                cursor: parentCursor,
              });
            } catch (err: any) {
              handleStepError(step.id, err);
              return;
            }
            state.totalReads += Math.max(1, parentPage.docs.length);

            for (const parent of parentPage.docs) {
              // 1. Delete EVERY subcollection child first
              for (const subName of step.subcollections) {
                let subCursor: string | null = null;
                while (true) {
                  if (!(await waitWhilePaused())) return;
                  if (!checkDailyBudget()) return;
                  if (!checkReadCap()) return;

                  let subPage: { ids: string[]; cursor: string | null; hasMore: boolean };
                  try {
                    subPage = await adapter.fetchSubcollectionIds({
                      parentCol: step.collectionName,
                      parentId: parent.id,
                      subName,
                      pageSize: subName === 'reviews' ? 20 : RESET_PAGE_SIZE,
                      cursor: subCursor,
                    });
                  } catch (err: any) {
                    handleStepError(`${step.collectionName}/${subName}`, err);
                    return;
                  }
                  state.totalReads += Math.max(1, subPage.ids.length);

                  if (subPage.ids.length > 0) {
                    const childPaths = subPage.ids.map(
                      (cid) => `${step.collectionName}/${parent.id}/${subName}/${cid}`
                    );
                    const ok = await commitDeletes(`${step.collectionName}/${subName}`, childPaths);
                    if (!ok) return;
                  }

                  if (!subPage.hasMore || !subPage.cursor || subPage.ids.length === 0) break;
                  subCursor = subPage.cursor;
                }
              }
            }

            // 2. Now safe to delete parent docs in this page
            if (parentPage.docs.length > 0) {
              const parentPaths = parentPage.docs.map((p) => `${step.collectionName}/${p.id}`);
              const ok = await commitDeletes(step.id, parentPaths);
              if (!ok) return;
            }

            if (!parentPage.hasMore || !parentPage.cursor || parentPage.docs.length === 0) {
              state.currentParentCursor = null;
              break;
            }
            parentCursor = parentPage.cursor;
            state.currentParentCursor = parentCursor;
            saveResetState(state);
          }
          continue;
        }

        // Products (PARTIAL: keep pending_review, re-check status before every batch!)
        if (step.isPartialProducts) {
          let cursor = state.currentDocCursor;
          while (true) {
            if (!(await waitWhilePaused())) return;
            if (!checkDailyBudget()) return;
            if (!checkReadCap()) return;

            let page: {
              docs: Array<{ id: string; data: Record<string, any> }>;
              cursor: string | null;
              hasMore: boolean;
            };
            try {
              page = await adapter.fetchPageIdsAndData({
                colName: 'products',
                pageSize: RESET_PAGE_SIZE,
                cursor,
              });
            } catch (err: any) {
              handleStepError('products', err);
              return;
            }
            state.totalReads += Math.max(1, page.docs.length);

            const candidates = page.docs.filter((d) => {
              if (String(d.data?.status || '') === PENDING_APPROVAL_STATUS) {
                state.keptProductsCount += 1;
                return false;
              }
              return true;
            });

            // Re-check every candidate's live status immediately before deleting
            const confirmedDeletePaths: string[] = [];
            for (let cIdx = 0; cIdx < candidates.length; cIdx += 1) {
              const cand = candidates[cIdx];
              if (!checkReadCap()) return;
              let liveStatus: string | null;
              try {
                liveStatus = await adapter.recheckProductStatus(cand.id);
              } catch (err: any) {
                handleStepError(`products/${cand.id}`, err);
                return;
              }
              state.totalReads += 1;
              if (liveStatus === null) continue;
              if (liveStatus === PENDING_APPROVAL_STATUS) {
                state.keptProductsCount += 1;
                state.skippedStatusChanged.push({
                  id: cand.id,
                  name: cand.data?.name,
                  reason: 'Status changed to pending_review during run — skipped & kept.',
                });
                continue;
              }
              confirmedDeletePaths.push(`products/${cand.id}`);
              if ((cIdx + 1) % 20 === 0) {
                emitProgress(`Checking product status (${cIdx + 1}/${candidates.length})…`);
              }
            }

            if (confirmedDeletePaths.length > 0) {
              const ok = await commitDeletes('products', confirmedDeletePaths);
              if (!ok) return;
            }

            if (!page.hasMore || !page.cursor || page.docs.length === 0) {
              state.currentDocCursor = null;
              break;
            }
            cursor = page.cursor;
            state.currentDocCursor = cursor;
            saveResetState(state);
          }
          continue;
        }

        // Standard top-level DELETE collection
        let cursor = state.currentDocCursor;
        while (true) {
          if (!(await waitWhilePaused())) return;
          if (!checkDailyBudget()) return;
          if (!checkReadCap()) return;

          let page: {
            docs: Array<{ id: string; data: Record<string, any> }>;
            cursor: string | null;
            hasMore: boolean;
          };
          try {
            page = await adapter.fetchPageIdsAndData({
              colName: step.collectionName,
              pageSize: Math.min(RESET_PAGE_SIZE, step.maxPageSize || RESET_PAGE_SIZE),
              cursor,
            });
          } catch (err: any) {
            handleStepError(step.id, err);
            return;
          }
          state.totalReads += Math.max(1, page.docs.length);

          if (page.docs.length > 0) {
            const paths = page.docs.map((d) => `${step.collectionName}/${d.id}`);
            const ok = await commitDeletes(step.id, paths);
            if (!ok) return;
          }

          if (!page.hasMore || !page.cursor || page.docs.length === 0) {
            state.currentDocCursor = null;
            break;
          }
          cursor = page.cursor;
          state.currentDocCursor = cursor;
          saveResetState(state);
        }
      }

      // PHASE 2: RESET COUNTERS, fin_accounts BALANCES & fin_settings FLAGS
      state.phase = 'resetting';
      emitProgress('Resetting counters, Finance account balances & opening flags…');
      const resetNow = nowFn();

      const resetOps: Array<{ label: string; run: () => Promise<void> }> = [
        {
          label: 'settings/invoiceCounters → 0',
          run: () =>
            adapter.resetDoc('settings', 'invoiceCounters', {
              countersByBrand: { GZ: 0, RTX: 0 },
              gzCounter: 0,
              rtxCounter: 0,
              satCounterRetired: true,
              lastInvoiceNumber: 0,
              nextNumber: 0,
              orderCounter: 0,
              updatedAt: resetNow,
            }),
        },
        {
          label: 'settings/customerCounter → 0',
          run: () =>
            adapter.resetDoc(
              'settings',
              'customerCounter',
              {
                count: 0,
                nextNumber: 0,
                lastNumber: 0,
                updatedAt: resetNow,
              },
              false
            ),
        },
        {
          label: 'settings/preOrderCounter → 0',
          run: () =>
            adapter.resetDoc(
              'settings',
              'preOrderCounter',
              {
                count: 0,
                nextNumber: 0,
                lastNumber: 0,
                updatedAt: resetNow,
              },
              false
            ),
        },
        {
          label: 'settings/supplierCounter → 0',
          run: () =>
            adapter.resetDoc(
              'settings',
              'supplierCounter',
              {
                count: 0,
                nextNumber: 0,
                lastNumber: 0,
                updatedAt: resetNow,
              },
              false
            ),
        },
        {
          label: 'hr_counters/main → nextNumber = 1',
          run: () =>
            adapter.resetDoc(
              'hr_counters',
              'main',
              {
                id: 'main',
                nextNumber: 1,
                updatedAt: resetNow,
              },
              false
            ),
        },
        {
          label: 'fin_settings/config → openingConfirmed = false',
          run: () =>
            adapter.resetDoc('fin_settings', 'config', {
              openingConfirmed: false,
              updatedAt: resetNow,
            }),
        },
      ];

      for (const op of resetOps) {
        try {
          await op.run();
          state.resetDone.push(op.label);
        } catch (err: any) {
          state.errors.push(`${op.label}: ${err?.message || 'Reset failed.'}`);
        }
      }

      // Reset every fin_accounts doc balances to 0 (NEVER deleting account docs!)
      try {
        const finAccounts = await adapter.readCollectionIds('fin_accounts', 200);
        state.totalReads += Math.max(1, finAccounts.length);
        for (const acc of finAccounts) {
          await adapter.resetDoc('fin_accounts', acc.id, {
            currentBalance: 0,
            openingBalance: 0,
            updatedAt: resetNow,
            updatedBy: params.user!.id,
          });
        }
        state.resetDone.push(`fin_accounts (${finAccounts.length} docs) → currentBalance = 0, openingBalance = 0`);
      } catch (err: any) {
        state.errors.push(`fin_accounts reset: ${err?.message || 'Failed resetting balances.'}`);
      }

      // PHASE 3: RECOMPUTE SUMMARIES
      state.phase = 'recomputing';
      emitProgress('Recomputing empty dashboard, Pre-Order & Finance summary docs…');

      try {
        const keptProducts = await adapter.readKeptPendingProducts();
        state.totalReads += Math.max(1, keptProducts.length);
        state.keptProductsCount = keptProducts.length;
        const invSummary = computeInventorySummaryFromPendingProducts(
          keptProducts,
          params.user!.id,
          resetNow
        );
        await adapter.resetDoc('dashboard_summary', 'inventory', invSummary, false);
        state.resetDone.push(`dashboard_summary/inventory recomputed (${keptProducts.length} kept products)`);
      } catch (err: any) {
        state.errors.push(`dashboard_summary/inventory: ${err?.message || 'Failed.'}`);
      }

      try {
        await adapter.resetDoc(
          'preOrderStats',
          'summary',
          {
            id: 'summary',
            totalOrders: 0,
            activeOrders: 0,
            totalValue: 0,
            totalAdvance: 0,
            totalDue: 0,
            byStatus: {},
            byBrand: {},
            updatedAt: resetNow,
          },
          false
        );
        state.resetDone.push('preOrderStats/summary initialized to zeros');
      } catch (err: any) {
        state.errors.push(`preOrderStats/summary: ${err?.message || 'Failed.'}`);
      }

      try {
        await adapter.resetDoc(
          'fin_summary',
          'global',
          {
            id: 'global',
            coa1300Balance: 0,
            coa2100Balance: 0,
            coa2150Balance: 0,
            coa2300Balance: 0,
            ledgerCount: 0,
            lastLedgerEntryId: 'reset_init',
            updatedAt: resetNow,
          },
          false
        );
        state.resetDone.push('fin_summary/global initialized to zeros');
      } catch (err: any) {
        state.errors.push(`fin_summary/global: ${err?.message || 'Failed.'}`);
      }

      // PHASE 4: CLEAR ALL LOCAL CACHES & INCREMENT DATA EPOCH (LAST STEP)
      state.phase = 'clearing_caches';
      emitProgress('Clearing local browser and memory caches…');
      cachesClearedCount = adapter.clearAppCaches
        ? adapter.clearAppCaches()
        : defaultClearAllBusinessCaches();

      emitProgress('Incrementing settings/company dataEpoch so all devices refresh caches…');
      try {
        const bumpFn = adapter.bumpDataEpoch
          ? (uid?: string) => adapter.bumpDataEpoch!(uid)
          : (uid?: string) => bumpCompanyDataEpoch(uid);
        const bumpRes = await bumpFn(params.user!.id);
        dataEpochBumped = true;
        dataEpochAt = bumpRes?.dataEpochAt;
        state.resetDone.push(
          'settings/company dataEpoch incremented (+1) — all other devices will clear local caches & reload once'
        );
      } catch (err: any) {
        state.errors.push(
          `settings/company dataEpoch increment: ${err?.message || 'Failed to increment dataEpoch.'}`
        );
      }

      state.phase = 'done';
      state.status = 'completed';
      state.completedAt = nowFn();
      emitProgress('Business data reset completed.');
    })
  );

  return {
    completedAt: state.completedAt || nowFn(),
    status: state.status,
    totalDeleted: state.totalDeleted,
    totalReads: state.totalReads,
    deletedByCollection: { ...state.deletedByCollection },
    keptPendingCount: state.keptProductsCount,
    skippedStatusChanged: [...state.skippedStatusChanged],
    resetItems: [...state.resetDone],
    errors: [...state.errors],
    cachesClearedCount,
    dataEpochBumped,
    ...(dataEpochAt !== undefined ? { dataEpochAt } : {}),
    message: state.lastMessage,
  };
}

/**
 * Super Admin / Owner only: increments settings/company.dataEpoch (1 write, 0 reads)
 * so every open or returning device clears all local caches, IndexedDB persistence, and reloads once.
 */
export async function forceBumpDataEpochForDangerZone(
  user: UserProfile | null | undefined
): Promise<{ dataEpochAt: number }> {
  assertSuperAdminOwner(user);
  return runWithMeterScreen('danger_zone_data_epoch', () =>
    runWithMaintenanceExemption('danger_zone_data_epoch', () =>
      bumpCompanyDataEpoch(user?.id)
    )
  );
}
