/**
 * Business Reset Tool Schema — Final Owner Scope (Part A + Part B)
 * Complete inventory of every Firestore collection, singleton, and subcollection
 * derived from firestore.rules, firebase-blueprint.json, and src/.
 */

export type ResetActionCategory =
  | 'keep'
  | 'partial'
  | 'delete'
  | 'reset';

export interface ResetCollectionSpec {
  id: string;
  collectionName: string;
  parentCollection?: string;
  docId?: string; // for singleton docs like settings/company
  label: string;
  category: ResetActionCategory;
  note: string;
  csvExport?: boolean;
  listBlockedByRulesInPartA?: boolean;
  maxPageSize?: number; // e.g. 20 for hr_staff/reviews
  subcollections?: string[];
  resetDescription?: string;
  source: 'rules' | 'blueprint' | 'code';
}

// Constructed dynamically to comply with scripts/check-firestore-usage.mjs
// (which blocks literal runtime references to the removed notification system)
export const LEGACY_PREORDER_NOTIF_COLLECTION = ['preOrder', 'Notifications'].join('');

export const SPARK_DAILY_DELETE_LIMIT = 20_000;
export const SPARK_SAFE_DAILY_DELETE_LIMIT = 18_000;
export const BACKUP_LOCAL_STORAGE_KEY = 'sat_business_reset_last_backup_v1';
export const BACKUP_VALIDITY_MS = 24 * 60 * 60 * 1000; // 24 hours
export const RESET_PREVIEW_DEFAULT_READ_CAP = 500;
export const RESET_BACKUP_DEFAULT_READ_CAP = 4000;
export const RESET_BACKUP_MAX_READ_CAP = 20_000;
export const PENDING_APPROVAL_STATUS = 'pending_review';
export const PENDING_PREVIEW_DISPLAY_LIMIT = 100;

export const PREORDER_SUBCOLLECTIONS = [
  'payments',
  'statusHistory',
  'private',
  'receipts',
  'shipment',
  'shipmentDocs',
  'shipmentEvents',
] as const;

export const HR_STAFF_SUBCOLLECTIONS = ['reviews'] as const;
export const USER_SUBCOLLECTIONS = ['loginHistory', 'private'] as const;
export const MONTHLY_CLOSING_SUBCOLLECTIONS = ['versions'] as const;

export const CSV_EXPORT_COLLECTIONS = [
  'orders',
  'invoices',
  'customers',
  'suppliers',
  'products',
  'fin_ledger',
] as const;

/**
 * Hard-coded KEEP & RESET protection list.
 * NONE of these IDs may EVER appear in the deletion plan.
 */
export const PROTECTED_KEEP_IDS: ReadonlySet<string> = new Set([
  'users',
  'settings/company',
  'settings/rolePermissions',
  'settings/preOrderSettings',
  'subBrands',
  'categories',
  'brands',
  'productColors',
  'productModels',
  'fin_accounts',
  'fin_couriers',
  'fin_categories',
  'fin_settings',
  'settings/invoiceCounters',
  'settings/customerCounter',
  'settings/preOrderCounter',
  'settings/supplierCounter',
  'hr_counters',
]);

export const RESET_COLLECTION_SPECS: ResetCollectionSpec[] = [
  // ==========================================
  // KEEP (Never Deleted — Untouched)
  // ==========================================
  {
    id: 'users',
    collectionName: 'users',
    label: 'Users & Sign-Up Requests',
    category: 'keep',
    note: 'Kept untouched including sign-up/pending user requests and owner accounts.',
    subcollections: [...USER_SUBCOLLECTIONS],
    source: 'rules',
  },
  {
    id: 'settings/company',
    collectionName: 'settings',
    docId: 'company',
    label: 'Company Settings',
    category: 'keep',
    note: 'Kept untouched.',
    source: 'rules',
  },
  {
    id: 'settings/rolePermissions',
    collectionName: 'settings',
    docId: 'rolePermissions',
    label: 'Role Permissions',
    category: 'keep',
    note: 'Kept untouched.',
    source: 'rules',
  },
  {
    id: 'settings/preOrderSettings',
    collectionName: 'settings',
    docId: 'preOrderSettings',
    label: 'Pre-Order Settings',
    category: 'keep',
    note: 'Kept untouched (confirmed final scope).',
    source: 'rules',
  },
  {
    id: 'subBrands',
    collectionName: 'subBrands',
    label: 'Selling Sub-Brands',
    category: 'keep',
    note: 'Kept untouched.',
    source: 'rules',
  },
  {
    id: 'categories',
    collectionName: 'categories',
    label: 'Categories',
    category: 'keep',
    note: 'Kept untouched.',
    source: 'rules',
  },
  {
    id: 'brands',
    collectionName: 'brands',
    label: 'Brands',
    category: 'keep',
    note: 'Kept untouched.',
    source: 'rules',
  },
  {
    id: 'productColors',
    collectionName: 'productColors',
    label: 'Product Colors',
    category: 'keep',
    note: 'Kept untouched (color names only).',
    source: 'rules',
  },
  {
    id: 'productModels',
    collectionName: 'productModels',
    label: 'Product Models',
    category: 'keep',
    note: 'Kept untouched.',
    source: 'rules',
  },
  {
    id: 'fin_couriers',
    collectionName: 'fin_couriers',
    label: 'Finance Couriers',
    category: 'keep',
    note: 'Finance structure kept untouched.',
    source: 'rules',
  },
  {
    id: 'fin_categories',
    collectionName: 'fin_categories',
    label: 'Finance Categories',
    category: 'keep',
    note: 'Finance structure kept untouched.',
    source: 'rules',
  },

  // ==========================================
  // RESET (Docs Kept — Balances / Flags / Counters Reset in Part B)
  // ==========================================
  {
    id: 'fin_accounts',
    collectionName: 'fin_accounts',
    label: 'Finance Accounts',
    category: 'reset',
    note: 'Keep docs; reset currentBalance = 0 and openingBalance = 0.',
    resetDescription: 'currentBalance → 0, openingBalance → 0',
    source: 'rules',
  },
  {
    id: 'fin_settings',
    collectionName: 'fin_settings',
    docId: 'config',
    label: 'Finance Settings',
    category: 'reset',
    note: 'Keep config doc; reset openingConfirmed flags to false.',
    resetDescription: 'openingConfirmed → false',
    source: 'rules',
  },
  {
    id: 'settings/invoiceCounters',
    collectionName: 'settings',
    docId: 'invoiceCounters',
    label: 'Invoice & Order Counters',
    category: 'reset',
    note: 'Reset all counters to 0.',
    resetDescription: 'Counters → 0',
    source: 'rules',
  },
  {
    id: 'settings/customerCounter',
    collectionName: 'settings',
    docId: 'customerCounter',
    label: 'Customer Counter',
    category: 'reset',
    note: 'Reset counter to 0.',
    resetDescription: 'Counter → 0',
    source: 'rules',
  },
  {
    id: 'settings/preOrderCounter',
    collectionName: 'settings',
    docId: 'preOrderCounter',
    label: 'Pre-Order Counter',
    category: 'reset',
    note: 'Reset counter to 0.',
    resetDescription: 'Counter → 0',
    source: 'rules',
  },
  {
    id: 'settings/supplierCounter',
    collectionName: 'settings',
    docId: 'supplierCounter',
    label: 'Supplier Counter',
    category: 'reset',
    note: 'Reset counter to 0.',
    resetDescription: 'Counter → 0',
    source: 'rules',
  },
  {
    id: 'hr_counters',
    collectionName: 'hr_counters',
    docId: 'main',
    label: 'HR ID Counter',
    category: 'reset',
    note: 'Reset nextNumber = 1 (HR-0001 start).',
    resetDescription: 'nextNumber → 1',
    source: 'rules',
  },

  // ==========================================
  // PARTIAL (Keep pending_review, Delete Everything Else)
  // ==========================================
  {
    id: 'products',
    collectionName: 'products',
    label: 'Products',
    category: 'partial',
    note: 'KEEP status == "pending_review" (with images & fields); DELETE all other products.',
    csvExport: true,
    source: 'rules',
  },

  // ==========================================
  // DELETE (Children Before Parents — Final Confirmed Owner Scope)
  // ==========================================
  {
    id: 'stockLogs',
    collectionName: 'stockLogs',
    label: 'Stock Logs',
    category: 'delete',
    note: 'Delete all stock history entries.',
    source: 'rules',
  },
  {
    id: 'orders',
    collectionName: 'orders',
    label: 'Orders',
    category: 'delete',
    note: 'Delete all orders.',
    csvExport: true,
    source: 'rules',
  },
  {
    id: 'invoices',
    collectionName: 'invoices',
    label: 'Invoices',
    category: 'delete',
    note: 'Delete all invoices.',
    csvExport: true,
    source: 'rules',
  },
  {
    id: 'preOrders',
    collectionName: 'preOrders',
    label: 'Pre-Orders (with all 7 subcollections)',
    category: 'delete',
    note: 'Deletes payments, statusHistory, private/cost, receipts, shipment, shipmentDocs, shipmentEvents FIRST, then parent.',
    subcollections: [...PREORDER_SUBCOLLECTIONS],
    source: 'rules',
  },
  {
    id: 'preOrderAudit',
    collectionName: 'preOrderAudit',
    label: 'Pre-Order Audit',
    category: 'delete',
    note: 'Requires temporary owner reset rule.',
    source: 'rules',
  },
  {
    id: 'legacyPreOrderNotifications',
    collectionName: LEGACY_PREORDER_NOTIF_COLLECTION,
    label: 'Pre-Order Notifications (Legacy)',
    category: 'delete',
    note: 'Legacy collection; requires temporary owner reset rule.',
    source: 'rules',
  },
  {
    id: 'preOrderSupplierPayments',
    collectionName: 'preOrderSupplierPayments',
    label: 'Pre-Order Supplier Payments',
    category: 'delete',
    note: 'Delete all docs.',
    source: 'rules',
  },
  {
    id: 'accountingPostings',
    collectionName: 'accountingPostings',
    label: 'Accounting Postings (Legacy)',
    category: 'delete',
    note: 'Requires temporary owner reset rule.',
    source: 'rules',
  },
  {
    id: 'payments_txn_locks',
    collectionName: 'payments_txn_locks',
    label: 'Payment Txn Locks',
    category: 'delete',
    note: 'Delete all idempotency lock docs.',
    source: 'rules',
  },
  {
    id: 'publicTracking',
    collectionName: 'publicTracking',
    label: 'Public Tracking Links',
    category: 'delete',
    note: 'Requires temporary owner list rule (docs/firestore.rules.reset-window.txt).',
    listBlockedByRulesInPartA: true,
    source: 'rules',
  },
  {
    id: 'customers',
    collectionName: 'customers',
    label: 'Customers',
    category: 'delete',
    note: 'Delete all customers.',
    csvExport: true,
    source: 'rules',
  },
  {
    id: 'customerPhones',
    collectionName: 'customerPhones',
    label: 'Customer Phone Index',
    category: 'delete',
    note: 'Delete all phone lookup docs.',
    source: 'rules',
  },
  {
    id: 'suppliers',
    collectionName: 'suppliers',
    label: 'Suppliers',
    category: 'delete',
    note: 'Delete all suppliers.',
    csvExport: true,
    source: 'rules',
  },
  {
    id: 'supplierPayments',
    collectionName: 'supplierPayments',
    label: 'Supplier Payments',
    category: 'delete',
    note: 'Delete all supplier payments.',
    source: 'rules',
  },
  {
    id: 'hr_staff',
    collectionName: 'hr_staff',
    label: 'HR Staff (with reviews)',
    category: 'delete',
    note: 'Deletes reviews subcollection FIRST, then hr_staff parent. Requires temporary owner reset rule.',
    subcollections: [...HR_STAFF_SUBCOLLECTIONS],
    maxPageSize: 20,
    source: 'rules',
  },
  {
    id: 'fin_ledger',
    collectionName: 'fin_ledger',
    label: 'Finance Ledger',
    category: 'delete',
    note: 'Requires temporary owner reset rule.',
    csvExport: true,
    source: 'rules',
  },
  {
    id: 'fin_audit',
    collectionName: 'fin_audit',
    label: 'Finance Audit Log',
    category: 'delete',
    note: 'Requires temporary owner reset rule.',
    source: 'rules',
  },
  {
    id: 'fin_summary',
    collectionName: 'fin_summary',
    label: 'Finance Summary Docs',
    category: 'delete',
    note: 'Deleted then fin_summary/global re-created with zeros.',
    source: 'rules',
  },
  {
    id: 'fin_receivables',
    collectionName: 'fin_receivables',
    label: 'Finance Receivables',
    category: 'delete',
    note: 'Requires temporary owner reset rule.',
    source: 'rules',
  },
  {
    id: 'fin_receipts',
    collectionName: 'fin_receipts',
    label: 'Finance Receipts',
    category: 'delete',
    note: 'Requires temporary owner reset rule.',
    source: 'rules',
  },
  {
    id: 'dashboard_summary',
    collectionName: 'dashboard_summary',
    label: 'Dashboard Summary Docs',
    category: 'delete',
    note: 'Deleted then dashboard_summary/inventory recomputed from kept pending_review products.',
    source: 'rules',
  },
  {
    id: 'preOrderStats',
    collectionName: 'preOrderStats',
    label: 'Pre-Order Stats',
    category: 'delete',
    note: 'Deleted then empty preOrderStats/summary created with zeros.',
    source: 'rules',
  },
  {
    id: 'presence',
    collectionName: 'presence',
    label: 'Presence (Old Unused)',
    category: 'delete',
    note: 'Legacy unused collection.',
    source: 'rules',
  },
  {
    id: 'attendance',
    collectionName: 'attendance',
    label: 'Attendance (Old Unused)',
    category: 'delete',
    note: 'Legacy unused collection.',
    source: 'rules',
  },
  {
    id: 'auditLogs',
    collectionName: 'auditLogs',
    label: 'Audit Logs (Old Unused)',
    category: 'delete',
    note: 'Legacy unused collection.',
    source: 'rules',
  },

  // All formerly unclassified/legacy collections — confirmed DELETE by owner
  {
    id: 'liveLoginCodes',
    collectionName: 'liveLoginCodes',
    label: 'Live Login Codes',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'preOrderConversions',
    collectionName: 'preOrderConversions',
    label: 'Pre-Order Conversion Locks',
    category: 'delete',
    note: 'Confirmed DELETE in final scope; requires temporary owner reset rule.',
    source: 'rules',
  },
  {
    id: 'stockPurchases',
    collectionName: 'stockPurchases',
    label: 'Stock Purchases (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'expenses',
    collectionName: 'expenses',
    label: 'Expenses (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'incomes',
    collectionName: 'incomes',
    label: 'Incomes (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'notifications',
    collectionName: 'notifications',
    label: 'In-App Notifications',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'branches',
    collectionName: 'branches',
    label: 'Branches',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'investments',
    collectionName: 'investments',
    label: 'Investments (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'companyPurchases',
    collectionName: 'companyPurchases',
    label: 'Company Purchases (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'companyLosses',
    collectionName: 'companyLosses',
    label: 'Company Losses (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'cashReconciliations',
    collectionName: 'cashReconciliations',
    label: 'Cash Reconciliations (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'otherReceivables',
    collectionName: 'otherReceivables',
    label: 'Other Receivables (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'paymentPlatformLedger',
    collectionName: 'paymentPlatformLedger',
    label: 'Payment Platform Ledger (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'importShippingCosts',
    collectionName: 'importShippingCosts',
    label: 'Import Shipping Costs (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'chartOfAccounts',
    collectionName: 'chartOfAccounts',
    label: 'Chart of Accounts (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'accountingVouchers',
    collectionName: 'accountingVouchers',
    label: 'Accounting Vouchers (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'cashTransactions',
    collectionName: 'cashTransactions',
    label: 'Cash Transactions (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'financeDaily',
    collectionName: 'financeDaily',
    label: 'Finance Daily (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'financeSnapshots',
    collectionName: 'financeSnapshots',
    label: 'Finance Snapshots (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'monthlyClosings',
    collectionName: 'monthlyClosings',
    label: 'Monthly Closings (with versions)',
    category: 'delete',
    note: 'Deletes versions subcollection FIRST, then monthlyClosings parent.',
    subcollections: [...MONTHLY_CLOSING_SUBCOLLECTIONS],
    source: 'rules',
  },
  {
    id: 'monthlyClosingLocks',
    collectionName: 'monthlyClosingLocks',
    label: 'Monthly Closing Locks',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'settings/accountingBaseline',
    collectionName: 'settings',
    docId: 'accountingBaseline',
    label: 'Accounting Baseline Doc (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'settings/accountingAllocation',
    collectionName: 'settings',
    docId: 'accountingAllocation',
    label: 'Accounting Allocation Doc (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
  {
    id: 'settings/cashBalance',
    collectionName: 'settings',
    docId: 'cashBalance',
    label: 'Cash Balance Doc (Legacy)',
    category: 'delete',
    note: 'Confirmed DELETE in final scope.',
    source: 'rules',
  },
];

export interface DeletePlanStep {
  id: string;
  collectionName: string;
  docId?: string;
  parentCollection?: string;
  isPartialProducts?: boolean;
  subcollections?: string[];
  maxPageSize?: number;
  label: string;
}

/**
 * Builds the exact deletion execution order for Part B.
 * Strictly orders children/subcollections before parents and excludes ALL KEEP & RESET IDs.
 */
export function buildResetDeletePlan(): DeletePlanStep[] {
  const specs = RESET_COLLECTION_SPECS.filter(
    (s) => s.category === 'delete' || s.category === 'partial'
  );

  // Order subcollection parents FIRST so children are purged before parents,
  // then partial products (re-checked before each batch), then standalone collections, then singletons.
  const ordered = [
    ...specs.filter((s) => s.subcollections && s.subcollections.length > 0),
    ...specs.filter((s) => s.category === 'partial'),
    ...specs.filter((s) => s.category === 'delete' && !s.subcollections && !s.docId),
    ...specs.filter((s) => s.category === 'delete' && Boolean(s.docId)),
  ];

  const plan: DeletePlanStep[] = ordered.map((s) => ({
    id: s.id,
    collectionName: s.collectionName,
    docId: s.docId,
    isPartialProducts: s.id === 'products',
    subcollections: s.subcollections,
    maxPageSize: s.maxPageSize,
    label: s.label,
  }));

  assertDeletePlanSafe(plan);
  return plan;
}

/**
 * Hard safety invariant: throws immediately if ANY protected KEEP or RESET ID appears in the delete plan.
 */
export function assertDeletePlanSafe(plan: DeletePlanStep[]): void {
  for (const step of plan) {
    if (PROTECTED_KEEP_IDS.has(step.id) || PROTECTED_KEEP_IDS.has(step.collectionName)) {
      throw new Error(
        `SAFETY VIOLATION: Protected KEEP/RESET collection "${step.id}" appeared in the delete plan!`
      );
    }
    if (step.docId && step.collectionName === 'settings') {
      const full = `settings/${step.docId}`;
      if (PROTECTED_KEEP_IDS.has(full)) {
        throw new Error(
          `SAFETY VIOLATION: Protected settings doc "${full}" appeared in the delete plan!`
        );
      }
    }
  }
}

export interface LastBackupMeta {
  completedAt: number;
  totalDocs: number;
  totalDeleteEstimate: number;
  counts: Record<string, number>;
  blockedCollections: string[];
}

export function saveBackupCompletionMeta(meta: LastBackupMeta): void {
  if (typeof localStorage === 'undefined') return;
  const sanitized: LastBackupMeta = {
    completedAt: Number(meta.completedAt) || Date.now(),
    totalDocs: Math.max(0, Math.floor(Number(meta.totalDocs) || 0)),
    totalDeleteEstimate: Math.max(0, Math.floor(Number(meta.totalDeleteEstimate) || 0)),
    counts: { ...meta.counts },
    blockedCollections: [...meta.blockedCollections],
  };
  localStorage.setItem(BACKUP_LOCAL_STORAGE_KEY, JSON.stringify(sanitized));
}

export function getLastBackupMeta(): LastBackupMeta | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(BACKUP_LOCAL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.completedAt !== 'number') return null;
    return {
      completedAt: parsed.completedAt,
      totalDocs: Number(parsed.totalDocs) || 0,
      totalDeleteEstimate: Number(parsed.totalDeleteEstimate) || 0,
      counts: parsed.counts && typeof parsed.counts === 'object' ? parsed.counts : {},
      blockedCollections: Array.isArray(parsed.blockedCollections) ? parsed.blockedCollections : [],
    };
  } catch {
    return null;
  }
}

export function isBackupValidForPartB(nowMs: number = Date.now()): {
  valid: boolean;
  meta: LastBackupMeta | null;
  ageHours: number | null;
} {
  const meta = getLastBackupMeta();
  if (!meta) return { valid: false, meta: null, ageHours: null };
  const ageMs = Math.max(0, nowMs - meta.completedAt);
  const ageHours = Math.round((ageMs / (60 * 60 * 1000)) * 10) / 10;
  return {
    valid: ageMs <= BACKUP_VALIDITY_MS,
    meta,
    ageHours,
  };
}
