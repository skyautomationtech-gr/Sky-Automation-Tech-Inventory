import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  setDoc,
  where,
} from './meteredFirestore';
import { auth, db, getFirebaseStorage } from './config';
import type {
  AccountingAllocationSettings,
  AccountingBaselineSettings,
  AccountingPosting,
  CashTransaction,
  CompanyLoss,
  CompanyPurchase,
  CompanySettings,
  Expense,
  Income,
  InvestmentEntry,
  MonthlyClosingDoc,
  MonthlyClosingDriftResult,
  MonthlyClosingLockDoc,
  MonthlyClosingReportData,
  MonthlyClosingVersionDoc,
  Order,
  OtherReceivable,
  PaymentPlatformLedger,
  PreOrder,
  PreOrderSupplierPayment,
  Product,
  StockLog,
  SubBrand,
  Supplier,
  UserProfile,
} from '../types';
import {
  enumerateYearMonthsBetween,
  formatDhakaMonthTitle,
  getDhakaDayStartMs,
  getDhakaMonthPrefix,
  shiftDhakaYearMonth,
} from '../utils/dhakaDate';
import { resolveRecordTimestamp } from '../utils/brandAccounting';
import {
  buildMonthlyClosingDocId,
  computeMonthlyClosingReportData,
  detectMonthlyClosingDrift,
  extractKeyFiguresFromReport,
} from '../utils/monthlyClosingCalc';
import { generateMonthlyClosingPdfBlob } from '../utils/monthlyClosingExport';
import {
  addNotification,
  getAccountingAllocationSettings,
  getAccountingBaselineSettings,
  getCompanySettings,
  getProducts,
  logAuditAction,
} from './db';
import { getFinanceCashSnapshot } from './financeSummary';
import { getSubBrands } from './subBrandsRegistry';

const sanitize = <T extends Record<string, any>>(obj: T): T => {
  const out: any = {};
  Object.keys(obj || {}).forEach((k) => {
    const v = (obj as any)[k];
    if (v !== undefined) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        out[k] = sanitize(v);
      } else {
        out[k] = v;
      }
    }
  });
  return out;
};

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo: Array<{ providerId?: string | null; email?: string | null }>;
  };
}

function logFirestorePermissionError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: auth?.currentUser?.uid,
      email: auth?.currentUser?.email,
      emailVerified: auth?.currentUser?.emailVerified,
      isAnonymous: auth?.currentUser?.isAnonymous,
      tenantId: auth?.currentUser?.tenantId,
      providerInfo:
        auth?.currentUser?.providerData?.map((provider: any) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  return errInfo;
}

export function isPermissionDeniedError(err: any): boolean {
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || '').toLowerCase();
  return code.includes('permission-denied') || msg.includes('missing or insufficient permissions');
}

function isMissingIndexError(err: any): boolean {
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || '').toLowerCase();
  return code.includes('failed-precondition') || msg.includes('requires an index');
}

async function fetchDocsSafe<T>(colName: string, constraints: any[] = []): Promise<T[]> {
  try {
    const q =
      constraints.length > 0
        ? query(collection(db, colName), ...constraints)
        : collection(db, colName);
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as T));
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      logFirestorePermissionError(err, OperationType.LIST, colName);
    }
    return [];
  }
}

export interface MonthlyClosingDataset {
  orders: Order[];
  preOrders: PreOrder[];
  products: Product[];
  expenses: Expense[];
  incomes: Income[];
  stockLogs: StockLog[];
  companyPurchases: CompanyPurchase[];
  companyLosses: CompanyLoss[];
  supplierPayments: any[];
  preOrderSupplierPayments: PreOrderSupplierPayment[];
  poPostings: AccountingPosting[];
  cashTransactions: CashTransaction[];
  investments: InvestmentEntry[];
  paymentPlatforms: PaymentPlatformLedger[];
  otherReceivables: OtherReceivable[];
  suppliers: Supplier[];
  baseline: AccountingBaselineSettings;
  allocationSettings: AccountingAllocationSettings | null;
  sellingBrands: SubBrand[];
  companySettings: CompanySettings | null;
}

let cachedMonthlyRawDataset: { data: MonthlyClosingDataset; fetchedAt: number } | null = null;
const MONTHLY_RAW_CACHE_TTL_MS = 90_000;

export function invalidateMonthlyClosingsCache(): void {
  cachedMonthlyRawDataset = null;
}

export async function loadMonthlyClosingRawDataset(
  forceRefresh = false
): Promise<MonthlyClosingDataset> {
  if (
    !forceRefresh &&
    cachedMonthlyRawDataset &&
    Date.now() - cachedMonthlyRawDataset.fetchedAt < MONTHLY_RAW_CACHE_TTL_MS
  ) {
    return cachedMonthlyRawDataset.data;
  }

  const [
    orders,
    preOrders,
    products,
    expenses,
    incomes,
    stockLogs,
    companyPurchases,
    companyLosses,
    supplierPayments,
    preOrderSupplierPayments,
    poPostings,
    cashTransactions,
    investments,
    paymentPlatforms,
    otherReceivables,
    suppliers,
    baseline,
    allocationSettings,
    sellingBrands,
    companySettings,
  ] = await Promise.all([
    fetchDocsSafe<Order>('orders'),
    fetchDocsSafe<PreOrder>('preOrders'),
    getProducts(true),
    fetchDocsSafe<Expense>('expenses'),
    fetchDocsSafe<Income>('incomes'),
    fetchDocsSafe<StockLog>('stockLogs'),
    fetchDocsSafe<CompanyPurchase>('companyPurchases'),
    fetchDocsSafe<CompanyLoss>('companyLosses'),
    fetchDocsSafe<any>('supplierPayments'),
    fetchDocsSafe<PreOrderSupplierPayment>('preOrderSupplierPayments'),
    fetchDocsSafe<AccountingPosting>('accountingPostings'),
    fetchDocsSafe<CashTransaction>('cashTransactions'),
    fetchDocsSafe<InvestmentEntry>('investments'),
    fetchDocsSafe<PaymentPlatformLedger>('paymentPlatformLedger'),
    fetchDocsSafe<OtherReceivable>('otherReceivables'),
    fetchDocsSafe<Supplier>('suppliers', [limit(500)]),
    getAccountingBaselineSettings(),
    getAccountingAllocationSettings().catch(() => null),
    getSubBrands().catch(() => [] as SubBrand[]),
    getCompanySettings().catch(() => null),
  ]);

  const data: MonthlyClosingDataset = {
    orders,
    preOrders,
    products,
    expenses,
    incomes,
    stockLogs,
    companyPurchases,
    companyLosses,
    supplierPayments,
    preOrderSupplierPayments,
    poPostings,
    cashTransactions,
    investments,
    paymentPlatforms,
    otherReceivables,
    suppliers,
    baseline,
    allocationSettings,
    sellingBrands,
    companySettings,
  };
  cachedMonthlyRawDataset = { data, fetchedAt: Date.now() };
  return data;
}

let cachedDraftDataset: { yearMonth: string; data: MonthlyClosingDataset; fetchedAt: number } | null = null;

/**
 * Bounded dataset loader for Current Month Draft: queries only records from `min(monthStart, cutoffDate)`
 * forward (plus unpaid/due orders) rather than reading multi-year archives on every Monthly Reports visit.
 */
export async function loadCurrentMonthDraftDataset(
  yearMonth: string,
  forceRefresh = false
): Promise<MonthlyClosingDataset> {
  if (
    !forceRefresh &&
    cachedDraftDataset &&
    cachedDraftDataset.yearMonth === yearMonth &&
    Date.now() - cachedDraftDataset.fetchedAt < MONTHLY_RAW_CACHE_TTL_MS
  ) {
    return cachedDraftDataset.data;
  }

  const [baseline, allocationSettings, sellingBrands, companySettings, products] = await Promise.all([
    getAccountingBaselineSettings(),
    getAccountingAllocationSettings().catch(() => null),
    getSubBrands().catch(() => [] as SubBrand[]),
    getCompanySettings().catch(() => null),
    getProducts(true),
  ]);

  const monthStartIso = `${yearMonth}-01`;
  const monthStartMs = getDhakaDayStartMs(monthStartIso);
  const cutoffIso = baseline.cutoffDate || '2026-03-31';
  const cutoffMs = getDhakaDayStartMs(cutoffIso);
  const minIso = monthStartIso < cutoffIso ? monthStartIso : cutoffIso;
  const minMs = Math.min(monthStartMs, cutoffMs);

  const [
    ordersRecent,
    dueOrders,
    preOrders,
    expensesByCreated,
    expensesByDate,
    incomesByCreated,
    incomesByDate,
    stockLogs,
    purchasesByCreated,
    purchasesByDate,
    lossesByCreated,
    lossesByDate,
    supplierPayments,
    preOrderSupplierPayments,
    poPostings,
    cashTransactions,
    investments,
    paymentPlatforms,
    otherReceivables,
    suppliers,
  ] = await Promise.all([
    fetchDocsSafe<Order>('orders', [where('createdAt', '>=', minMs)]),
    fetchDocsSafe<Order>('orders', [where('amountDue', '>', 0), limit(400)]),
    fetchDocsSafe<PreOrder>('preOrders', [orderBy('createdAt', 'desc'), limit(400)]),
    fetchDocsSafe<Expense>('expenses', [where('createdAt', '>=', minMs)]),
    fetchDocsSafe<Expense>('expenses', [where('date', '>=', minIso)]),
    fetchDocsSafe<Income>('incomes', [where('createdAt', '>=', minMs)]),
    fetchDocsSafe<Income>('incomes', [where('date', '>=', minIso)]),
    fetchDocsSafe<StockLog>('stockLogs', [where('timestamp', '>=', monthStartMs)]),
    fetchDocsSafe<CompanyPurchase>('companyPurchases', [where('createdAt', '>=', minMs)]),
    fetchDocsSafe<CompanyPurchase>('companyPurchases', [where('date', '>=', minIso)]),
    fetchDocsSafe<CompanyLoss>('companyLosses', [where('createdAt', '>=', minMs)]),
    fetchDocsSafe<CompanyLoss>('companyLosses', [where('date', '>=', minIso)]),
    fetchDocsSafe<any>('supplierPayments', [where('createdAt', '>=', minMs)]),
    fetchDocsSafe<PreOrderSupplierPayment>('preOrderSupplierPayments', [orderBy('createdAt', 'desc'), limit(400)]),
    fetchDocsSafe<AccountingPosting>('accountingPostings', [limit(500)]),
    fetchDocsSafe<CashTransaction>('cashTransactions', [where('timestamp', '>=', minMs)]),
    fetchDocsSafe<InvestmentEntry>('investments', [where('createdAt', '>=', minMs)]),
    fetchDocsSafe<PaymentPlatformLedger>('paymentPlatformLedger', [limit(400)]),
    fetchDocsSafe<OtherReceivable>('otherReceivables', [limit(400)]),
    fetchDocsSafe<Supplier>('suppliers', [limit(500)]),
  ]);

  const dedup = <T extends { id?: string }>(arr: T[]): T[] => {
    const m = new Map<string, T>();
    arr.forEach((x, idx) => m.set(x?.id || String(idx), x));
    return Array.from(m.values());
  };

  const data: MonthlyClosingDataset = {
    orders: dedup([...ordersRecent, ...dueOrders]),
    preOrders,
    products,
    expenses: dedup([...expensesByCreated, ...expensesByDate]),
    incomes: dedup([...incomesByCreated, ...incomesByDate]),
    stockLogs,
    companyPurchases: dedup([...purchasesByCreated, ...purchasesByDate]),
    companyLosses: dedup([...lossesByCreated, ...lossesByDate]),
    supplierPayments,
    preOrderSupplierPayments,
    poPostings,
    cashTransactions,
    investments,
    paymentPlatforms,
    otherReceivables,
    suppliers,
    baseline,
    allocationSettings,
    sellingBrands,
    companySettings,
  };
  cachedDraftDataset = { yearMonth, data, fetchedAt: Date.now() };
  return data;
}

export async function listMonthlyClosings(
  brandScope: string = 'ALL',
  maxDocs: number = 60
): Promise<MonthlyClosingDoc[]> {
  if (!auth?.currentUser) return [];
  const cleanScope = (brandScope || 'ALL').trim() || 'ALL';
  try {
    const q = query(
      collection(db, 'monthlyClosings'),
      where('brandScope', '==', cleanScope),
      orderBy('yearMonth', 'desc'),
      limit(maxDocs)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as MonthlyClosingDoc));
  } catch (err: any) {
    if (isMissingIndexError(err)) {
      const q = query(collection(db, 'monthlyClosings'), orderBy('yearMonth', 'desc'), limit(240));
      const snap = await getDocs(q);
      return snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as any) } as MonthlyClosingDoc))
        .filter((docItem) => (docItem.brandScope || 'ALL') === cleanScope);
    }
    if (isPermissionDeniedError(err)) {
      logFirestorePermissionError(err, OperationType.LIST, 'monthlyClosings');
      throw new Error(
        'Missing or insufficient permissions on monthlyClosings. Please ensure latest Firestore rules are deployed.'
      );
    }
    throw err;
  }
}

export async function getMonthlyClosingDoc(
  yearMonth: string,
  brandScope: string = 'ALL'
): Promise<MonthlyClosingDoc | null> {
  if (!auth?.currentUser) return null;
  const docId = buildMonthlyClosingDocId(yearMonth, brandScope);
  try {
    const snap = await getDoc(doc(db, 'monthlyClosings', docId));
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as any) } as MonthlyClosingDoc;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      logFirestorePermissionError(err, OperationType.GET, `monthlyClosings/${docId}`);
    }
    return null;
  }
}

export async function listMonthlyClosingVersions(
  docId: string
): Promise<MonthlyClosingVersionDoc[]> {
  if (!auth?.currentUser || !docId) return [];
  try {
    const q = query(
      collection(db, 'monthlyClosings', docId, 'versions'),
      orderBy('version', 'desc')
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as MonthlyClosingVersionDoc));
  } catch (err: any) {
    if (isPermissionDeniedError(err)) {
      logFirestorePermissionError(err, OperationType.LIST, `monthlyClosings/${docId}/versions`);
      throw new Error('Missing permissions on monthly closing version history.');
    }
    const snap = await getDocs(collection(db, 'monthlyClosings', docId, 'versions'));
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as any) } as MonthlyClosingVersionDoc))
      .sort((a, b) => (b.version || 0) - (a.version || 0));
  }
}

/**
 * Atomic Firestore transaction lock preventing duplicate auto-generation across tabs or sessions.
 */
export async function acquireMonthlyClosingLock(params: {
  lockKey: string;
  yearMonth: string;
  actor: Pick<UserProfile, 'id' | 'email'>;
  leaseMs?: number;
  nowMs?: number;
}): Promise<{ acquired: boolean; reason?: string }> {
  const { lockKey, yearMonth, actor, leaseMs = 5 * 60 * 1000, nowMs = Date.now() } = params;
  const lockRef = doc(db, 'monthlyClosingLocks', lockKey);

  return runTransaction(db, async (txn) => {
    const existing = await txn.get(lockRef);
    if (existing.exists()) {
      const data = existing.data() as MonthlyClosingLockDoc;
      if (data.status === 'in_progress' && (data.expiresAt || 0) > nowMs) {
        return { acquired: false, reason: 'Already generating in another session or tab.' };
      }
      if (data.status === 'completed') {
        const parentRef = doc(db, 'monthlyClosings', lockKey);
        const parentSnap = await txn.get(parentRef);
        if (parentSnap.exists()) {
          return { acquired: false, reason: 'Month already closed.' };
        }
      }
    }

    const nextLock: MonthlyClosingLockDoc = {
      id: lockKey,
      yearMonth,
      ownerUid: actor.id,
      ownerEmail: actor.email || '',
      status: 'in_progress',
      startedAt: nowMs,
      expiresAt: nowMs + leaseMs,
    };
    txn.set(lockRef, sanitize(nextLock));
    return { acquired: true };
  });
}

export async function releaseMonthlyClosingLock(params: {
  lockKey: string;
  yearMonth: string;
  actor: Pick<UserProfile, 'id' | 'email'>;
  outcome: 'completed' | 'failed';
  versionGenerated?: number;
}): Promise<void> {
  try {
    const nowMs = Date.now();
    await setDoc(
      doc(db, 'monthlyClosingLocks', params.lockKey),
      sanitize({
        id: params.lockKey,
        yearMonth: params.yearMonth,
        ownerUid: params.actor.id,
        ownerEmail: params.actor.email || '',
        status: params.outcome,
        completedAt: nowMs,
        expiresAt: nowMs,
        versionGenerated: params.versionGenerated,
      }),
      { merge: true }
    );
  } catch {
    // Non-blocking lock cleanup
  }
}

async function uploadMonthlyPdfToStorage(params: {
  yearMonth: string;
  brandScope: string;
  version: number;
  pdfBlob: Blob;
}): Promise<{ pdfUrl?: string; storagePath: string; pdfSizeBytes: number; uploadWarning?: string }> {
  const folder =
    !params.brandScope || params.brandScope === 'ALL'
      ? params.yearMonth
      : `${params.yearMonth}_${params.brandScope.replace(/[^A-Z0-9_-]/gi, '_')}`;
  const storagePath = `monthlyReports/${folder}/v${params.version}.pdf`;
  const pdfSizeBytes = params.pdfBlob.size;

  try {
    const storage = await getFirebaseStorage();
    if (!storage) {
      return {
        storagePath,
        pdfSizeBytes,
        uploadWarning: 'Firebase Storage is unavailable; snapshot saved without remote PDF URL.',
      };
    }
    const { ref, uploadBytes, getDownloadURL } = await import('firebase/storage');
    const storageRef = ref(storage, storagePath);
    await uploadBytes(storageRef, params.pdfBlob, {
      contentType: 'application/pdf',
      customMetadata: {
        yearMonth: params.yearMonth,
        brandScope: params.brandScope,
        version: String(params.version),
      },
    });
    const pdfUrl = await getDownloadURL(storageRef);
    return { pdfUrl, storagePath, pdfSizeBytes };
  } catch (err: any) {
    return {
      storagePath,
      pdfSizeBytes,
      uploadWarning:
        err?.message || 'Storage upload failed (check Storage rules/CORS); local download still works.',
    };
  }
}

export interface SaveMonthlyClosingResult {
  closingDoc: MonthlyClosingDoc;
  versionDoc: MonthlyClosingVersionDoc;
  pdfBlob: Blob | null;
  uploadWarning?: string;
}

/**
 * Computes, renders B&W PDF, uploads to Storage, writes create-only `versions/v{n}`,
 * updates `monthlyClosings/{docId}`, and writes Audit Log + optional Super Admin notification.
 */
export async function generateAndSaveMonthlyClosing(params: {
  yearMonth: string;
  brandScope?: string;
  actor: UserProfile;
  reason: string;
  isAutoGenerated?: boolean;
  notifySuperAdmin?: boolean;
  dataset?: MonthlyClosingDataset;
  skipPdfUpload?: boolean;
  onProgress?: (pct: number) => void;
}): Promise<SaveMonthlyClosingResult> {
  if (!auth?.currentUser) {
    throw new Error('Authentication required to generate monthly closing reports.');
  }

  const {
    yearMonth,
    brandScope = 'ALL',
    actor,
    reason,
    isAutoGenerated = false,
    notifySuperAdmin = false,
    skipPdfUpload = false,
    onProgress,
  } = params;

  onProgress?.(5);
  const dataset = params.dataset || (await loadMonthlyClosingRawDataset());
  const docId = buildMonthlyClosingDocId(yearMonth, brandScope);
  const prevYm = shiftDhakaYearMonth(yearMonth, -1);

  const [existingDoc, previousClosingDoc] = await Promise.all([
    getMonthlyClosingDoc(yearMonth, brandScope),
    getMonthlyClosingDoc(prevYm, brandScope),
  ]);

  const nowMs = Date.now();
  onProgress?.(20);

  // Build initial report data so we obtain exact startIso for optional daily cash snapshot lookup
  const initialDraftReport = computeMonthlyClosingReportData({
    yearMonth,
    brandScope,
    isDraft: false,
    nowMs,
    ...dataset,
    previousClosingDoc,
    periodStartCashSnapshot: null,
  });

  const periodStartCashSnapshot = !previousClosingDoc
    ? await getFinanceCashSnapshot(initialDraftReport.startIso).catch(() => null)
    : null;

  const reportData: MonthlyClosingReportData = periodStartCashSnapshot
    ? computeMonthlyClosingReportData({
        yearMonth,
        brandScope,
        isDraft: false,
        nowMs,
        ...dataset,
        previousClosingDoc,
        periodStartCashSnapshot,
      })
    : initialDraftReport;

  const nextVersion = existingDoc ? (existingDoc.latestVersion || 1) + 1 : 1;
  const keyFigures = extractKeyFiguresFromReport(reportData);
  onProgress?.(35);

  let pdfBlob: Blob | null = null;
  let pdfUrl: string | undefined;
  let storagePath: string | undefined;
  let pdfSizeBytes: number | undefined;
  let uploadWarning: string | undefined;

  if (!skipPdfUpload && typeof document !== 'undefined') {
    pdfBlob = await generateMonthlyClosingPdfBlob(
      reportData,
      {
        version: nextVersion,
        reason,
        generatedByName: actor.name || actor.email || 'Super Admin',
        generatedAt: nowMs,
      },
      (p) => onProgress?.(35 + Math.round(p * 0.45))
    );

    onProgress?.(82);
    const upRes = await uploadMonthlyPdfToStorage({
      yearMonth,
      brandScope: reportData.brandScope,
      version: nextVersion,
      pdfBlob,
    });
    pdfUrl = upRes.pdfUrl;
    storagePath = upRes.storagePath;
    pdfSizeBytes = upRes.pdfSizeBytes;
    uploadWarning = upRes.uploadWarning;
  }

  onProgress?.(90);

  const versionDocId = `v${nextVersion}`;
  const versionDoc: MonthlyClosingVersionDoc = {
    id: versionDocId,
    version: nextVersion,
    docId,
    yearMonth: reportData.yearMonth,
    brandScope: reportData.brandScope,
    monthTitle: reportData.monthTitle,
    dateRangeLabel: reportData.dateRangeLabel,
    startIso: reportData.startIso,
    endIso: reportData.endIso,
    status: 'final',
    reason: reason.trim() || (isAutoGenerated ? 'Automatic month-end closing' : 'Manual generation'),
    isAutoGenerated,
    generatedAt: nowMs,
    generatedBy: actor.id,
    generatedByName: actor.name || actor.email || 'Super Admin',
    pdfUrl,
    storagePath,
    pdfSizeBytes,
    keyFigures,
    reportData,
  };

  // Create-only immutable version snapshot
  const versionRef = doc(db, 'monthlyClosings', docId, 'versions', versionDocId);
  await setDoc(versionRef, sanitize(versionDoc));

  const closingDoc: MonthlyClosingDoc = {
    id: docId,
    yearMonth: reportData.yearMonth,
    brandScope: reportData.brandScope,
    brandScopeLabel: reportData.brandScopeLabel,
    monthTitle: reportData.monthTitle,
    dateRangeLabel: reportData.dateRangeLabel,
    startIso: reportData.startIso,
    endIso: reportData.endIso,
    status: 'final',
    latestVersion: nextVersion,
    latestGeneratedAt: nowMs,
    latestGeneratedBy: actor.id,
    latestGeneratedByName: actor.name || actor.email || 'Super Admin',
    latestReason: versionDoc.reason,
    latestPdfUrl: pdfUrl,
    latestStoragePath: storagePath,
    latestPdfSizeBytes: pdfSizeBytes,
    isAutoGenerated,
    keyFigures,
    driftDetected: false,
    driftCheckedAt: nowMs,
    driftDiffs: [],
    reportData,
  };

  await setDoc(doc(db, 'monthlyClosings', docId), sanitize(closingDoc));

  // Audit log on regeneration (or initial generation)
  if (existingDoc) {
    await logAuditAction(
      'UPDATE',
      'MonthlyClosing',
      docId,
      `${reportData.monthTitle} (${reportData.brandScopeLabel})`,
      `Regenerated Monthly Closing v${nextVersion} (was v${existingDoc.latestVersion}). Reason: "${versionDoc.reason}". Net Profit: ৳${keyFigures.netProfit.toLocaleString('en-BD')} (was ৳${existingDoc.keyFigures.netProfit.toLocaleString('en-BD')}).`,
      actor
    );
  } else {
    await logAuditAction(
      'CREATE',
      'MonthlyClosing',
      docId,
      `${reportData.monthTitle} (${reportData.brandScopeLabel})`,
      `${isAutoGenerated ? 'Auto-generated' : 'Generated'} Monthly Closing v1. Net Profit: ৳${keyFigures.netProfit.toLocaleString('en-BD')}.`,
      actor
    );
  }

  if (notifySuperAdmin) {
    await addNotification({
      type: 'monthly_report_ready',
      title: 'Monthly Report Ready',
      message: `Report for ${reportData.monthTitle} is ready`,
      targetScreen: 'monthly_reports',
      targetId: docId,
      forRoles: ['superadmin'],
    });
  }

  onProgress?.(100);
  return { closingDoc, versionDoc, pdfBlob, uploadWarning };
}

/**
 * Determines earliest business month that has any historical operational data
 * (orders, expenses, incomes, stockLogs, companyPurchases, companyLosses, preOrders),
 * clamped safely so auto-closing never tries to generate empty decades.
 */
export function findEarliestActivityYearMonth(
  dataset: MonthlyClosingDataset,
  lastClosedYm: string
): string {
  const candidates: string[] = [];

  const pushTs = (ts?: number | null) => {
    if (typeof ts === 'number' && Number.isFinite(ts) && ts > 946684800000) {
      candidates.push(getDhakaMonthPrefix(ts));
    }
  };
  const pushDateOrTs = (dateStr?: string | null, ts?: number | null) => {
    if (dateStr && /^\d{4}-\d{2}/.test(dateStr.trim())) {
      candidates.push(dateStr.trim().slice(0, 7));
      return;
    }
    pushTs(ts);
  };

  dataset.orders.forEach((o) => pushTs(o?.createdAt));
  dataset.preOrders.forEach((p) => pushTs(p?.createdAt));
  dataset.expenses.forEach((e) => pushDateOrTs(e?.date, e?.createdAt));
  dataset.incomes.forEach((i) => pushDateOrTs(i?.date, i?.createdAt));
  dataset.stockLogs.forEach((l) => pushTs(l?.timestamp));
  dataset.companyPurchases.forEach((p) => pushDateOrTs(p?.date, p?.createdAt));
  dataset.companyLosses.forEach((l) => pushDateOrTs(l?.date, l?.createdAt));
  dataset.cashTransactions.forEach((c) => pushDateOrTs(c?.date, c?.timestamp));

  if (dataset.baseline?.cutoffDate && /^\d{4}-\d{2}/.test(dataset.baseline.cutoffDate)) {
    candidates.push(dataset.baseline.cutoffDate.slice(0, 7));
  }

  const valid = candidates.filter((ym) => /^\d{4}-\d{2}$/.test(ym) && ym <= lastClosedYm).sort();
  if (valid.length === 0) return lastClosedYm;

  const floorYm = shiftDhakaYearMonth(lastClosedYm, -11); // Cap backfill lookback at 12 months
  return valid[0] > floorYm ? valid[0] : floorYm;
}

export interface AutoCloseProgressEvent {
  currentIndex: number;
  total: number;
  yearMonth: string;
  monthTitle: string;
}

/**
 * Client-side automatic month-end closing engine (runs when Super Admin opens app
 * on or after the 1st of a new month). Generates any missing past months sequentially,
 * guarded per month by atomic Firestore locks so concurrent tabs/sessions never duplicate work.
 */
export async function autoCloseMissingMonthsForSuperAdmin(params: {
  actor: UserProfile;
  nowMs?: number;
  onProgress?: (evt: AutoCloseProgressEvent) => void;
}): Promise<{
  generatedMonths: Array<{ yearMonth: string; monthTitle: string; docId: string }>;
  skippedLockedMonths: string[];
}> {
  const { actor, nowMs = Date.now(), onProgress } = params;
  if (!auth?.currentUser) return { generatedMonths: [], skippedLockedMonths: [] };
  const isSuper =
    actor?.role === 'superadmin' || (actor?.role as string) === 'super_admin';
  if (!isSuper) return { generatedMonths: [], skippedLockedMonths: [] };

  const currentYm = getDhakaMonthPrefix(nowMs);
  const lastClosedYm = shiftDhakaYearMonth(currentYm, -1);

  // 1. Session storage fast path (0 Firestore reads on repeat renders/reloads in same tab)
  const SESSION_KEY = 'sat_mc_autoclose_checked_ym';
  try {
    if (typeof window !== 'undefined' && window.sessionStorage?.getItem(SESSION_KEY) === lastClosedYm) {
      return { generatedMonths: [], skippedLockedMonths: [] };
    }
  } catch {}

  // 2. Single lightweight marker doc read (1 doc read instead of listing 120 monthlyClosings docs)
  const markerRef = doc(db, 'settings', 'monthlyAutoCloseMarker');
  try {
    const markerSnap = await getDoc(markerRef);
    if (markerSnap.exists() && markerSnap.data()?.lastClosedYm === lastClosedYm) {
      try {
        window.sessionStorage?.setItem(SESSION_KEY, lastClosedYm);
      } catch {}
      return { generatedMonths: [], skippedLockedMonths: [] };
    }
  } catch {
    // Non-fatal: continue to listMonthlyClosings fallback
  }

  const existingDocs = await listMonthlyClosings('ALL', 24);
  const existingSet = new Set(existingDocs.map((d) => d.yearMonth));

  // Quick exit if previous month is already closed and at least one prior report exists
  if (existingSet.has(lastClosedYm) && existingDocs.length >= 1) {
    try {
      await setDoc(
        markerRef,
        { lastClosedYm, checkedAt: Date.now(), checkedBy: actor.id },
        { merge: true }
      );
      window.sessionStorage?.setItem(SESSION_KEY, lastClosedYm);
    } catch {}
    return { generatedMonths: [], skippedLockedMonths: [] };
  }

  const dataset = await loadMonthlyClosingRawDataset();
  const earliestYm = findEarliestActivityYearMonth(dataset, lastClosedYm);
  const allCandidateMonths = enumerateYearMonthsBetween(earliestYm, lastClosedYm);
  const missingMonths = allCandidateMonths.filter((ym) => !existingSet.has(ym));

  if (missingMonths.length === 0) {
    try {
      await setDoc(
        markerRef,
        { lastClosedYm, checkedAt: Date.now(), checkedBy: actor.id },
        { merge: true }
      );
      window.sessionStorage?.setItem(SESSION_KEY, lastClosedYm);
    } catch {}
    return { generatedMonths: [], skippedLockedMonths: [] };
  }

  const generatedMonths: Array<{ yearMonth: string; monthTitle: string; docId: string }> = [];
  const skippedLockedMonths: string[] = [];

  for (let i = 0; i < missingMonths.length; i++) {
    const ym = missingMonths[i];
    const monthTitle = formatDhakaMonthTitle(ym);
    onProgress?.({
      currentIndex: i + 1,
      total: missingMonths.length,
      yearMonth: ym,
      monthTitle,
    });

    const lock = await acquireMonthlyClosingLock({
      lockKey: ym,
      yearMonth: ym,
      actor,
      nowMs: Date.now(),
    });

    if (!lock.acquired) {
      skippedLockedMonths.push(ym);
      continue;
    }

    try {
      const saved = await generateAndSaveMonthlyClosing({
        yearMonth: ym,
        brandScope: 'ALL',
        actor,
        reason: `Automatic month-end closing for ${monthTitle}`,
        isAutoGenerated: true,
        notifySuperAdmin: true,
        dataset,
      });

      await releaseMonthlyClosingLock({
        lockKey: ym,
        yearMonth: ym,
        actor,
        outcome: 'completed',
        versionGenerated: saved.versionDoc.version,
      });

      generatedMonths.push({
        yearMonth: ym,
        monthTitle,
        docId: saved.closingDoc.id,
      });
    } catch (err) {
      await releaseMonthlyClosingLock({
        lockKey: ym,
        yearMonth: ym,
        actor,
        outcome: 'failed',
      });
      throw err;
    }
  }

  if (skippedLockedMonths.length === 0) {
    try {
      await setDoc(
        markerRef,
        { lastClosedYm, checkedAt: Date.now(), checkedBy: actor.id },
        { merge: true }
      );
      window.sessionStorage?.setItem(SESSION_KEY, lastClosedYm);
    } catch {}
  }

  return { generatedMonths, skippedLockedMonths };
}

/**
 * Checks closed MonthlyClosingDoc entries against current raw Firestore collections
 * and returns a map of docId -> drift result (marking any changed closed months).
 */
export async function checkClosedMonthsForDrift(params: {
  closings: MonthlyClosingDoc[];
  dataset?: MonthlyClosingDataset;
  persistFlags?: boolean;
}): Promise<Record<string, MonthlyClosingDriftResult>> {
  const { closings, persistFlags = true } = params;
  const finalClosings = closings.filter((c) => c.status !== 'draft');
  if (finalClosings.length === 0) return {};

  const dataset = params.dataset || (await loadMonthlyClosingRawDataset());
  const results: Record<string, MonthlyClosingDriftResult> = {};

  for (const closingDoc of finalClosings) {
    const drift = detectMonthlyClosingDrift({
      closingDoc,
      ...dataset,
    });
    results[closingDoc.id] = drift;

    const statusChanged =
      (drift.changed && closingDoc.status !== 'changed_after_closing') ||
      (!drift.changed && closingDoc.status === 'changed_after_closing');

    if (persistFlags && auth?.currentUser && statusChanged) {
      try {
        await setDoc(
          doc(db, 'monthlyClosings', closingDoc.id),
          sanitize({
            status: drift.changed ? 'changed_after_closing' : 'final',
            driftDetected: drift.changed,
            driftCheckedAt: drift.checkedAt,
            driftDiffs: drift.diffs,
          }),
          { merge: true }
        );
      } catch {
        // Non-blocking flag persistence
      }
    }
  }

  return results;
}

export async function generateCurrentMonthDraftData(params: {
  brandScope?: string;
  dataset?: MonthlyClosingDataset;
  forceRefresh?: boolean;
}): Promise<{
  reportData: MonthlyClosingReportData;
  dataset: MonthlyClosingDataset;
}> {
  const { brandScope = 'ALL', forceRefresh = false } = params;
  const nowMs = Date.now();
  const currentYm = getDhakaMonthPrefix(nowMs);
  const dataset = params.dataset || (await loadCurrentMonthDraftDataset(currentYm, forceRefresh));
  const prevYm = shiftDhakaYearMonth(currentYm, -1);

  const previousClosingDoc = await getMonthlyClosingDoc(prevYm, brandScope).catch(() => null);
  const startIso = `${currentYm}-01`;
  const periodStartCashSnapshot = !previousClosingDoc
    ? await getFinanceCashSnapshot(startIso).catch(() => null)
    : null;

  const reportData = computeMonthlyClosingReportData({
    yearMonth: currentYm,
    brandScope,
    isDraft: true,
    nowMs,
    ...dataset,
    previousClosingDoc,
    periodStartCashSnapshot,
  });

  return { reportData, dataset };
}

export function buildClosingAuditPayloadSummary(docItem: MonthlyClosingDoc): string {
  const kf = docItem.keyFigures;
  return `${docItem.monthTitle} (${docItem.dateRangeLabel}) v${docItem.latestVersion} | Sales: ৳${kf.sales.toLocaleString('en-BD')} | Net Profit: ৳${kf.netProfit.toLocaleString('en-BD')}`;
}

export function getVerificationTimestampLabel(ts: number): string {
  return resolveRecordTimestamp(undefined, ts) > 0 ? new Date(ts).toISOString() : '';
}
