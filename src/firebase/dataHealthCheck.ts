/**
 * Super Admin Read-Only "Data Health Check" Engine.
 *
 * STRICT GUARANTEES:
 *  - Zero Firestore writes (never imports setDoc, updateDoc, deleteDoc, addDoc, writeBatch, or runTransaction).
 *  - Zero real-time listeners (never imports onSnapshot).
 *  - Hard read budget cap: MAX_DATA_HEALTH_TOTAL_READS = 400 documents per run.
 *  - Super Admin only (assertSuperAdmin).
 *  - Never exposes plaintext password field VALUES (reports only count + user ID/label + key names).
 *  - Does NOT modify any accounting logic or financial data; reuses computeBalanceIntegrityReportFromEntries.
 */
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runWithMaintenanceExemption,
} from './meteredFirestore';
import { auth, db } from './config';
import { isPermanentSuperAdminEmail } from './sessionProfile';
import { DATA_EPOCH_STORAGE_KEY } from './dataEpoch';
import { computeBalanceIntegrityReportFromEntries } from '../finance/finSummary';
import { roundMoney2 } from '../finance/format';
import { getDhakaIsoDate } from '../utils/dhakaDate';
import { getProductAvailableStock } from '../utils/productVariants';
import type {
  FinAccount,
  FinGlobalSummaryDoc,
  FinLedgerEntry,
  Product,
  UserProfile,
} from '../types';

export const MAX_DATA_HEALTH_TOTAL_READS = 400;
export const DATA_HEALTH_CACHE_KEY = 'sat_data_health_check_last_report_v1';

// Expected current Finance baseline (read-only verification only)
export const EXPECTED_CITY_BANK_BALANCE = 4091.77;
export const EXPECTED_FIN_ACCOUNT_COUNT = 7;

export const DATA_HEALTH_READ_LIMITS = {
  singletons: 13, // excludes staff_config/main (not in firestore.rules -> 0 runtime reads)
  subBrands: 10,
  categories: 20,
  brands: 20,
  productColors: 15,
  productModels: 15,
  users: 25,
  products: 55,
  productSkuIndex: 30,
  orders: 40,
  dashboardSummaryDocs: 33,
  finAccounts: 15,
  finLedger: 60,
  invoices: 10,
  customers: 10,
  suppliers: 8,
  hrStaff: 8,
  staffCatalog: 0, // not in firestore.rules -> static info only (0 runtime reads)
  legacyProbes: 4, // presence, attendance, auditLogs, legacy notification col (sandbox/masterStockLedger/stockLedger not in rules -> 0 reads)
} as const;

// Sanity check at module load: worst-case sum must NEVER exceed 400
const _TOTAL_PLANNED_LIMIT =
  DATA_HEALTH_READ_LIMITS.singletons +
  DATA_HEALTH_READ_LIMITS.subBrands +
  DATA_HEALTH_READ_LIMITS.categories +
  DATA_HEALTH_READ_LIMITS.brands +
  DATA_HEALTH_READ_LIMITS.productColors +
  DATA_HEALTH_READ_LIMITS.productModels +
  DATA_HEALTH_READ_LIMITS.users +
  DATA_HEALTH_READ_LIMITS.products +
  DATA_HEALTH_READ_LIMITS.productSkuIndex +
  DATA_HEALTH_READ_LIMITS.orders +
  DATA_HEALTH_READ_LIMITS.dashboardSummaryDocs +
  DATA_HEALTH_READ_LIMITS.finAccounts +
  DATA_HEALTH_READ_LIMITS.finLedger +
  DATA_HEALTH_READ_LIMITS.invoices +
  DATA_HEALTH_READ_LIMITS.customers +
  DATA_HEALTH_READ_LIMITS.suppliers +
  DATA_HEALTH_READ_LIMITS.hrStaff +
  DATA_HEALTH_READ_LIMITS.staffCatalog +
  DATA_HEALTH_READ_LIMITS.legacyProbes;

export const DATA_HEALTH_ESTIMATED_MAX_READS = _TOTAL_PLANNED_LIMIT; // 400

export type DataHealthStatus = 'ok' | 'info' | 'warning' | 'error';

export type DataHealthSectionId =
  | 'essentials'
  | 'users_roles'
  | 'product_status'
  | 'pending_sku'
  | 'products_stock'
  | 'orphans_legacy'
  | 'daily_monthly_summary'
  | 'finance'
  | 'auth_vs_users'
  | 'local_epoch';

export interface DataHealthFinding {
  id: string;
  section: DataHealthSectionId;
  sectionTitleBn: string;
  titleBn: string;
  status: DataHealthStatus;
  priority: number; // 1 = highest urgency
  target: string;
  reasonBn: string;
  whereToFixBn: string;
  proposedSafeFixBn: string;
  details?: string[];
}

export interface DataHealthSectionSummary {
  id: DataHealthSectionId;
  titleBn: string;
  okCount: number;
  infoCount: number;
  warningCount: number;
  errorCount: number;
}

export interface ProductStatusGroupRow {
  key: string;
  labelBn: string;
  count: number;
  includedInInventory: boolean;
  includedInPending: boolean;
  includedInLegacyAudit: boolean;
}

export interface ProductExtraDocItem {
  id: string;
  name: string;
  sku: string;
  status: string;
  archived: boolean;
  active?: boolean;
  deleted?: boolean;
  isDraft?: boolean;
  deletionStatus?: string;
  createdAt?: number | string | null;
  excludedFromBn: string;
}

export interface DataHealthCheckReport {
  checkedAt: number;
  checkedByUid: string;
  checkedByEmail: string;
  readOnlyVerified: true;
  readsUsed: number;
  maxReadsBudget: number;
  budgetHit: boolean;
  totalOk: number;
  totalInfo: number;
  totalWarning: number;
  totalError: number;
  sections: DataHealthSectionSummary[];
  findings: DataHealthFinding[];
  fixPriorityOrder: DataHealthFinding[];
  collectionReads: Record<string, number>;
  notesBn: string[];
  productStatusBreakdown?: {
    totalFetched: number;
    inventoryApprovedCount: number;
    pendingReviewCount: number;
    extraCount: number;
    groups: ProductStatusGroupRow[];
    extraDocs: ProductExtraDocItem[];
  };
}

export interface DataHealthReadDoc {
  id: string;
  data: Record<string, any>;
}

export interface DataHealthReadResult {
  docs: DataHealthReadDoc[];
  permissionDenied?: boolean;
  errorMessage?: string;
}

export interface DataHealthAdapter {
  readDoc: (path: string) => Promise<{
    exists: boolean;
    data: Record<string, any> | null;
    permissionDenied?: boolean;
    errorMessage?: string;
  }>;
  readCollection: (
    colName: string,
    maxLimit: number,
    options?: { orderByField?: string; orderDir?: 'asc' | 'desc' }
  ) => Promise<DataHealthReadResult>;
  getCurrentAuthUser: () => { uid: string; email: string | null } | null;
  getLocalEpoch: () => number | null;
}

const FORBIDDEN_PASSWORD_KEYS = [
  'password',
  'plainPassword',
  'rawPassword',
  'tempPassword',
  'initialPassword',
  'customPassword',
  'credentials',
  'plainCredentials',
];

const SINGLETON_SPECS: Array<{
  path: string;
  labelBn: string;
  missingBehavior: 'auto_create' | 'critical' | 'not_in_rules';
  missingReasonBn: string;
  requiredFields?: string[];
  whereToFixBn: string;
  proposedSafeFixBn: string;
}> = [
  {
    path: 'settings/company',
    labelBn: 'কোম্পানি সেটিংস',
    missingBehavior: 'critical',
    missingReasonBn: 'অপরিহার্য ডকুমেন্টটি নেই — অ্যাপের নাম, লোগো, ব্র্যান্ড ও dataEpoch লিসেনার এটি ছাড়া কাজ করবে না।',
    requiredFields: ['companyName', 'dataEpoch'],
    whereToFixBn: 'Company Settings → General Profile',
    proposedSafeFixBn: 'General Profile খুলে তথ্য যাচাই করে Save করুন (dataEpoch অক্ষত রেখে)।',
  },
  {
    path: 'settings/rolePermissions',
    labelBn: 'রোল পারমিশন',
    missingBehavior: 'auto_create',
    missingReasonBn: 'প্রথম ব্যবহারে নিজে তৈরি হবে — preOrderBootstrap.ts-এ mergeWithDefaultRolePermissions(null) ডিফল্ট হিসেবে কাজ করে।',
    requiredFields: ['admin'],
    whereToFixBn: 'User Management → Role Permissions অথবা "অনুপস্থিত ডিফল্ট ডকুমেন্ট তৈরি করো"',
    proposedSafeFixBn: 'নিচের নিরাপদ create-if-not-exists বোতামে ক্লিক করলে ডিফল্ট পারমিশন তৈরি হবে (আগেরটা ওভাররাইট করবে না)।',
  },
  {
    path: 'settings/invoiceCounters',
    labelBn: 'ইনভয়েস কাউন্টার',
    missingBehavior: 'auto_create',
    missingReasonBn: 'প্রথম ব্যবহারে নিজে তৈরি হবে — সাব-ব্র্যান্ড সিড বা প্রথম ইনভয়েস তৈরির সময় অটো-ইনিশিয়ালাইজ হয়।',
    whereToFixBn: 'Company Settings → System → "অনুপস্থিত ডিফল্ট ডকুমেন্ট তৈরি করো"',
    proposedSafeFixBn: 'সর্বোচ্চ বিদ্যমান ইনভয়েস নম্বর মিলিয়ে create-if-not-exists দিয়ে তৈরি করুন; কখনো অন্ধভাবে ১ করবেন না।',
  },
  {
    path: 'settings/customerCounter',
    labelBn: 'কাস্টমার কাউন্টার',
    missingBehavior: 'auto_create',
    missingReasonBn: 'প্রথম ব্যবহারে নিজে তৈরি হবে — getNextCustomerId() ডকুমেন্ট না থাকলে ০ ধরে শুরু করে।',
    whereToFixBn: 'Company Settings → System → "অনুপস্থিত ডিফল্ট ডকুমেন্ট তৈরি করো"',
    proposedSafeFixBn: 'সর্বোচ্চ CUS-XXXX নম্বর যাচাই করে create-if-not-exists দিয়ে তৈরি করুন।',
  },
  {
    path: 'settings/supplierCounter',
    labelBn: 'সাপ্লায়ার কাউন্টার',
    missingBehavior: 'auto_create',
    missingReasonBn: 'প্রথম ব্যবহারে নিজে তৈরি হবে — getNextSupplierCode() ডকুমেন্ট না থাকলে ০ ধরে শুরু করে।',
    whereToFixBn: 'Company Settings → System → "অনুপস্থিত ডিফল্ট ডকুমেন্ট তৈরি করো"',
    proposedSafeFixBn: 'সর্বোচ্চ SUP-XXXX নম্বর যাচাই করে create-if-not-exists দিয়ে তৈরি করুন।',
  },
  {
    path: 'settings/preOrderCounter',
    labelBn: 'প্রি-অর্ডার কাউন্টার',
    missingBehavior: 'auto_create',
    missingReasonBn: 'প্রথম ব্যবহারে নিজে তৈরি হবে — getNextPreOrderNumber() ডকুমেন্ট না থাকলে ০ ধরে শুরু করে।',
    whereToFixBn: 'Company Settings → System → "অনুপস্থিত ডিফল্ট ডকুমেন্ট তৈরি করো"',
    proposedSafeFixBn: 'সর্বোচ্চ PO-XXXX নম্বর যাচাই করে create-if-not-exists দিয়ে তৈরি করুন।',
  },
  {
    path: 'settings/preOrderSettings',
    labelBn: 'প্রি-অর্ডার সেটিংস',
    missingBehavior: 'auto_create',
    missingReasonBn: 'প্রথম ব্যবহারে নিজে তৈরি হবে — templates.ts-এ mergeWithDefaultPreOrderSettings(null) ডিফল্ট হিসেবে ব্যবহৃত হয়।',
    whereToFixBn: 'Pre-Orders → Settings অথবা "অনুপস্থিত ডিফল্ট ডকুমেন্ট তৈরি করো"',
    proposedSafeFixBn: 'ডিফল্ট প্রি-অর্ডার টেমপ্লেট ও দিন-সীমা দিয়ে create-if-not-exists চালান।',
  },
  {
    path: 'settings/inventorySummary',
    labelBn: 'ইনভেন্টরি সামারি (settings)',
    missingBehavior: 'auto_create',
    missingReasonBn: 'প্রথম ব্যবহারে নিজে তৈরি হবে — এটি ঐচ্ছিক ক্যাশ ডকুমেন্ট, মূল ইনভেন্টরি dashboard_summary/inventory থেকে চলে।',
    whereToFixBn: 'Dashboard → Inventory Refresh',
    proposedSafeFixBn: 'ড্যাশবোর্ড রিবিল্ড বা ম্যানুয়াল রিফ্রেশে প্রয়োজন হলে আপডেট হবে।',
  },
  {
    path: 'dashboard_summary/inventory',
    labelBn: 'ড্যাশবোর্ড ইনভেন্টরি সামারি',
    missingBehavior: 'critical',
    missingReasonBn: 'অপরিহার্য ডকুমেন্টটি নেই — এটি ছাড়া Dashboard-এর মোট ভ্যালুয়েশন, ইউনিট, SKU ও লো-স্টক কার্ড দেখাবে না।',
    requiredFields: ['totalValuation', 'totalUnits', 'skuCount', 'lowStockCount', 'updatedAt'],
    whereToFixBn: 'Dashboard → Rebuild Inventory Summary',
    proposedSafeFixBn: 'Super Admin ড্যাশবোর্ড সামারি রিবিল্ড চালালে আসল প্রোডাক্ট থেকে পুনরায় তৈরি হবে।',
  },
  {
    path: 'preOrderStats/summary',
    labelBn: 'প্রি-অর্ডার স্ট্যাটস সামারি',
    missingBehavior: 'critical',
    missingReasonBn: 'অপরিহার্য ডকুমেন্টটি নেই — প্রি-অর্ডার ওভারভিউ ও KPI কার্ডের সংখ্যা এটি থেকে আসে।',
    requiredFields: ['id', 'totalOrders'],
    whereToFixBn: 'Pre-Orders → Summary Rebuild',
    proposedSafeFixBn: 'প্রি-অর্ডার সামারি রিবিল্ড করুন (নতুন অর্ডার এলে অটো-আপডেট হবে)।',
  },
  {
    path: 'fin_settings/config',
    labelBn: 'Finance সেটিংস',
    missingBehavior: 'critical',
    missingReasonBn: 'অপরিহার্য ডকুমেন্টটি নেই — firestore.rules ও Finance পোস্টিং ফ্লো এটি ছাড়া আপডেট করতে পারে না।',
    requiredFields: ['id', 'numberFormat', 'autoPosting', 'openingDate'],
    whereToFixBn: 'Finance → Couriers & Settings',
    proposedSafeFixBn: 'Finance Settings খুলে শুধু প্রদর্শন/সেটিংস যাচাই করে Save করুন (ব্যালেন্স ও autoPosting না বদলে)।',
  },
  {
    path: 'fin_summary/global',
    labelBn: 'Finance গ্লোবাল সামারি',
    missingBehavior: 'critical',
    missingReasonBn: 'অপরিহার্য ডকুমেন্টটি নেই — Dashboard-এর টাকার কার্ড ও Finance সামারি এটি থেকে আসে।',
    requiredFields: ['id', 'coa1300Balance', 'coa2100Balance', 'coa2150Balance', 'coa2300Balance', 'ledgerCount'],
    whereToFixBn: 'Finance → Summary Rebuild (ম্যানুয়াল)',
    proposedSafeFixBn: 'লেজার ঠিক থাকলে শুধুমাত্র সামারি রিবিল্ড করুন; ব্যালেন্সে হাত দেবেন না।',
  },
  {
    path: 'hr_counters/main',
    labelBn: 'HR কাউন্টার',
    missingBehavior: 'auto_create',
    missingReasonBn: 'প্রথম ব্যবহারে নিজে তৈরি হবে — প্রথম HR স্টাফ যোগ করার সময় hrDb.ts nextNumber: 1 ধরে শুরু করে।',
    requiredFields: ['nextNumber'],
    whereToFixBn: 'Company Settings → System → "অনুপস্থিত ডিফল্ট ডকুমেন্ট তৈরি করো"',
    proposedSafeFixBn: 'সর্বোচ্চ HR-XXXX + ১ অনুযায়ী nextNumber দিয়ে create-if-not-exists চালান।',
  },
  {
    path: 'staff_config/main',
    labelBn: 'staff_config (rules-এ নেই)',
    missingBehavior: 'not_in_rules',
    missingReasonBn: 'rules-এ নেই — ক্লায়েন্ট থেকে অ্যাক্সেস বন্ধ (0 রিড, 0 পারমিশন ত্রুটি)।',
    whereToFixBn: 'কোনো পরিবর্তন লাগবে না',
    proposedSafeFixBn: 'বর্তমান অ্যাপে এটি সক্রিয় নয়; রানটাইমে পড়া বন্ধ রাখা হয়েছে।',
  },
];

const LEGACY_PO_NOTIF_COLLECTION = ['preOrder', 'Notifications'].join('');

const RULES_KNOWN_LEGACY_COLLECTIONS = new Set([
  'presence',
  'attendance',
  'auditLogs',
  LEGACY_PO_NOTIF_COLLECTION,
]);

const NOT_IN_RULES_COLLECTIONS = new Set([
  'sandbox',
  'masterStockLedger',
  'stockLedger',
  'staff_catalog',
  'staff_config',
]);

const SECTION_TITLES_BN: Record<DataHealthSectionId, string> = {
  essentials: '১. অপরিহার্য ডকুমেন্ট ও ফিল্ড',
  users_roles: '২. ইউজার, রোল ও পাসওয়ার্ড নিরাপত্তা',
  product_status: '৩. প্রোডাক্ট অবস্থা অনুযায়ী (সংখ্যা অমিল যাচাই)',
  pending_sku: '৪. Pending Approvals ও SKU ইনডেক্স',
  products_stock: '৫. প্রোডাক্ট, রেফারেন্স ও স্টক',
  orphans_legacy: '৬. অনাথ ডকুমেন্ট ও পুরোনো কালেকশন',
  daily_monthly_summary: '৭. দৈনিক/মাসিক সেলস সামারি (৩১ দিন)',
  finance: '৮. Finance স্বাস্থ্য পরীক্ষা (শুধু পড়া)',
  auth_vs_users: '৯. Firebase Auth বনাম users',
  local_epoch: '১০. স্থানীয় ক্যাশ ও dataEpoch',
};

const VALID_ROLES = new Set(['superadmin', 'super_admin', 'admin', 'manager', 'staff']);
const VALID_USER_STATUSES = new Set(['approved', 'pending_approval', 'rejected', 'suspended', 'inactive']);
const SALES_CONFIRMED_STATUSES = new Set(['Confirmed', 'Packed', 'Shipped', 'Delivered']);

let testAdapter: DataHealthAdapter | null = null;

export function setDataHealthTestAdapter(adapter: DataHealthAdapter | null): void {
  testAdapter = adapter;
}

function isPermissionDeniedError(err: any): boolean {
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || '').toLowerCase();
  return code.includes('permission-denied') || msg.includes('missing or insufficient permissions');
}

const defaultAdapter: DataHealthAdapter = {
  async readDoc(path: string) {
    try {
      const [col, id] = path.split('/');
      const snap = await getDoc(doc(db, col, id));
      return {
        exists: snap.exists(),
        data: snap.exists() ? (snap.data() as Record<string, any>) : null,
      };
    } catch (err: any) {
      return {
        exists: false,
        data: null,
        permissionDenied: isPermissionDeniedError(err),
        errorMessage: err?.message || 'Read failed',
      };
    }
  },
  async readCollection(colName, maxLimit, options) {
    try {
      const colRef = collection(db, colName);
      const q = options?.orderByField
        ? query(colRef, orderBy(options.orderByField, options.orderDir || 'desc'), limit(maxLimit))
        : query(colRef, limit(maxLimit));
      const snap = await getDocs(q);
      return {
        docs: snap.docs.map((d) => ({
          id: d.id,
          data: d.data() as Record<string, any>,
        })),
      };
    } catch (err: any) {
      // If orderBy failed due to missing index or field, never retry blindly without budget — just surface cleanly.
      return {
        docs: [],
        permissionDenied: isPermissionDeniedError(err),
        errorMessage: err?.message || 'Collection read failed',
      };
    }
  },
  getCurrentAuthUser() {
    const u = auth?.currentUser;
    if (!u) return null;
    return { uid: u.uid, email: u.email || null };
  },
  getLocalEpoch() {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(DATA_EPOCH_STORAGE_KEY);
      if (raw === null || raw === '') return null;
      const num = Number(raw);
      return Number.isFinite(num) ? num : null;
    } catch {
      return null;
    }
  },
};

function getAdapter(): DataHealthAdapter {
  return testAdapter || defaultAdapter;
}

export function assertSuperAdminForDataHealth(actor: UserProfile | null | undefined): void {
  if (!actor) {
    throw new Error('Data Health Check চালাতে লগইন করা প্রয়োজন।');
  }
  const role = String(actor.role || '').toLowerCase();
  const allowed =
    role === 'superadmin' || role === 'super_admin' || isPermanentSuperAdminEmail(actor.email);
  if (!allowed) {
    throw new Error('শুধুমাত্র Super Admin এই Data Health Check চালাতে পারবেন।');
  }
}

export function getDataHealthReadPlanSummary(): {
  maxReads: number;
  breakdown: Array<{ labelBn: string; limit: number }>;
} {
  return {
    maxReads: MAX_DATA_HEALTH_TOTAL_READS,
    breakdown: [
      { labelBn: 'সিঙ্গেলটন সেটিংস, কাউন্টার ও সামারি', limit: DATA_HEALTH_READ_LIMITS.singletons },
      { labelBn: 'সাব-ব্র্যান্ড, ক্যাটাগরি, ব্র্যান্ড, কালার, মডেল', limit: DATA_HEALTH_READ_LIMITS.subBrands + DATA_HEALTH_READ_LIMITS.categories + DATA_HEALTH_READ_LIMITS.brands + DATA_HEALTH_READ_LIMITS.productColors + DATA_HEALTH_READ_LIMITS.productModels },
      { labelBn: 'users (রোল ও পাসওয়ার্ড কী পরীক্ষা)', limit: DATA_HEALTH_READ_LIMITS.users },
      { labelBn: 'products ও productSkuIndex', limit: DATA_HEALTH_READ_LIMITS.products + DATA_HEALTH_READ_LIMITS.productSkuIndex },
      { labelBn: 'সাম্প্রতিক orders ও dashboard_summary (৩১ দিন)', limit: DATA_HEALTH_READ_LIMITS.orders + DATA_HEALTH_READ_LIMITS.dashboardSummaryDocs },
      { labelBn: 'fin_accounts ও সাম্প্রতিক fin_ledger', limit: DATA_HEALTH_READ_LIMITS.finAccounts + DATA_HEALTH_READ_LIMITS.finLedger },
      { labelBn: 'invoices, customers, suppliers, hr_staff', limit: DATA_HEALTH_READ_LIMITS.invoices + DATA_HEALTH_READ_LIMITS.customers + DATA_HEALTH_READ_LIMITS.suppliers + DATA_HEALTH_READ_LIMITS.hrStaff },
      { labelBn: 'পুরোনো/অবশিষ্ট কালেকশন প্রোব (limit 1)', limit: DATA_HEALTH_READ_LIMITS.legacyProbes },
    ],
  };
}

export function loadCachedDataHealthReport(): DataHealthCheckReport | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(DATA_HEALTH_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DataHealthCheckReport;
    if (!parsed || typeof parsed.checkedAt !== 'number' || !Array.isArray(parsed.findings)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveCachedDataHealthReport(report: DataHealthCheckReport): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(DATA_HEALTH_CACHE_KEY, JSON.stringify(report));
  } catch {
    // Ignore storage quota failures
  }
}

export async function runDataHealthCheck(
  actor: UserProfile | null | undefined,
  options?: { maxReadsBudget?: number; saveCache?: boolean }
): Promise<DataHealthCheckReport> {
  assertSuperAdminForDataHealth(actor);

  return runWithMaintenanceExemption('data_health_check', async () => {
    const adapter = getAdapter();
    const maxReadsBudget = Math.min(
      MAX_DATA_HEALTH_TOTAL_READS,
      Math.max(1, Math.floor(Number(options?.maxReadsBudget ?? MAX_DATA_HEALTH_TOTAL_READS)))
    );

  let readsUsed = 0;
  let budgetHit = false;
  const collectionReads: Record<string, number> = {};
  const findings: DataHealthFinding[] = [];
  const notesBn: string[] = [];
  let seq = 0;

  const pushFinding = (f: Omit<DataHealthFinding, 'id' | 'sectionTitleBn'>) => {
    seq += 1;
    findings.push({
      ...f,
      id: `dh_${seq}`,
      sectionTitleBn: SECTION_TITLES_BN[f.section],
    });
  };

  const trackRead = (bucket: string, count: number) => {
    readsUsed += count;
    collectionReads[bucket] = (collectionReads[bucket] || 0) + count;
  };

  const remainingBudget = () => Math.max(0, maxReadsBudget - readsUsed);

  const safeReadDoc = async (path: string) => {
    if (remainingBudget() < 1) {
      budgetHit = true;
      return {
        exists: false,
        data: null as Record<string, any> | null,
        permissionDenied: false,
        errorMessage: undefined as string | undefined,
        skippedBudget: true as const,
      };
    }
    trackRead('singletons', 1);
    const res = await adapter.readDoc(path);
    return { ...res, skippedBudget: false as const };
  };

  const safeReadCollection = async (
    colName: string,
    wantedLimit: number,
    opts?: { orderByField?: string; orderDir?: 'asc' | 'desc' }
  ) => {
    const rem = remainingBudget();
    if (rem < 1) {
      budgetHit = true;
      return {
        docs: [] as DataHealthReadDoc[],
        permissionDenied: false,
        errorMessage: undefined as string | undefined,
        skippedBudget: true as const,
      };
    }
    const capped = Math.min(wantedLimit, rem);
    const res = await adapter.readCollection(colName, capped, opts);
    // Conservative read accounting: bill at least 1 read unit per query if permission wasn't denied before execution
    const billed = res.docs.length > 0 ? res.docs.length : 1;
    trackRead(colName, Math.min(billed, rem));
    return { ...res, skippedBudget: false as const, limitUsed: capped };
  };

  // =========================================================
  // STEP 1: Singletons & Essential Config Docs
  // =========================================================
  const singletonMap = new Map<string, Record<string, any> | null>();
  for (const spec of SINGLETON_SPECS) {
    // Never read paths that are absent from firestore.rules (avoids console permission errors & saves reads).
    if (spec.missingBehavior === 'not_in_rules') {
      singletonMap.set(spec.path, null);
      pushFinding({
        section: 'essentials',
        titleBn: `${spec.labelBn} (${spec.path})`,
        status: 'info',
        priority: 6,
        target: spec.path,
        reasonBn: spec.missingReasonBn,
        whereToFixBn: spec.whereToFixBn,
        proposedSafeFixBn: spec.proposedSafeFixBn,
      });
      continue;
    }

    const res = await safeReadDoc(spec.path);
    if (res.skippedBudget) {
      pushFinding({
        section: 'essentials',
        titleBn: `${spec.labelBn} (${spec.path})`,
        status: 'warning',
        priority: 3,
        target: spec.path,
        reasonBn: '৪০০ রিড সীমা শেষ হওয়ায় পড়া সম্ভব হয়নি।',
        whereToFixBn: spec.whereToFixBn,
        proposedSafeFixBn: spec.proposedSafeFixBn,
      });
      continue;
    }

    if (res.permissionDenied) {
      const isRuleMissing = NOT_IN_RULES_COLLECTIONS.has(spec.path.split('/')[0]);
      pushFinding({
        section: 'essentials',
        titleBn: `${spec.labelBn} (${spec.path})`,
        status: isRuleMissing ? 'info' : 'warning',
        priority: isRuleMissing ? 6 : 2,
        target: spec.path,
        reasonBn: isRuleMissing
          ? 'rules-এ নেই — ক্লায়েন্ট থেকে অ্যাক্সেস বন্ধ (0 রিড, 0 পারমিশন ত্রুটি)।'
          : `permission-denied: ${res.errorMessage || 'পড়ার অনুমতি নেই'}`,
        whereToFixBn: spec.whereToFixBn,
        proposedSafeFixBn: spec.proposedSafeFixBn,
      });
      singletonMap.set(spec.path, null);
      continue;
    }

    if (!res.exists || !res.data) {
      singletonMap.set(spec.path, null);
      const isAutoCreate = spec.missingBehavior === 'auto_create';
      pushFinding({
        section: 'essentials',
        titleBn: `${spec.labelBn} (${spec.path})`,
        status: isAutoCreate ? 'info' : 'error',
        priority: isAutoCreate ? 5 : 1,
        target: spec.path,
        reasonBn: spec.missingReasonBn,
        whereToFixBn: spec.whereToFixBn,
        proposedSafeFixBn: spec.proposedSafeFixBn,
      });
      continue;
    }

    singletonMap.set(spec.path, res.data);
    const missingFields = (spec.requiredFields || []).filter(
      (f) => res.data![f] === undefined || res.data![f] === null || res.data![f] === ''
    );
    if (missingFields.length > 0) {
      pushFinding({
        section: 'essentials',
        titleBn: `${spec.labelBn} (${spec.path})`,
        status: 'warning',
        priority: 2,
        target: spec.path,
        reasonBn: `প্রয়োজনীয় ফিল্ড অনুপস্থিত: ${missingFields.join(', ')}`,
        whereToFixBn: spec.whereToFixBn,
        proposedSafeFixBn: spec.proposedSafeFixBn,
      });
    } else {
      pushFinding({
        section: 'essentials',
        titleBn: `${spec.labelBn} (${spec.path})`,
        status: 'ok',
        priority: 5,
        target: spec.path,
        reasonBn: 'ডকুমেন্ট আছে এবং প্রয়োজনীয় ফিল্ড ঠিক আছে।',
        whereToFixBn: 'প্রয়োজন নেই',
        proposedSafeFixBn: 'কোনো পরিবর্তন লাগবে না।',
      });
    }
  }

  // Brand / sub-brand settings check on settings/company
  const companyDoc = singletonMap.get('settings/company');
  if (companyDoc) {
    const epochVal = companyDoc.dataEpoch;
    if (typeof epochVal !== 'number' || !Number.isFinite(epochVal)) {
      pushFinding({
        section: 'essentials',
        titleBn: 'settings/company → dataEpoch ফরম্যাট',
        status: 'warning',
        priority: 3,
        target: 'settings/company.dataEpoch',
        reasonBn: `dataEpoch সংখ্যা হওয়া উচিত, বর্তমানে: ${typeof epochVal}`,
        whereToFixBn: 'Company Settings → System',
        proposedSafeFixBn: 'Super Admin ক্যাশ রিফ্রেশ বোতাম চাপলে dataEpoch সঠিকভাবে সেট হবে।',
      });
    }
  }

  // Reference Collections
  const subBrandsRes = await safeReadCollection('subBrands', DATA_HEALTH_READ_LIMITS.subBrands);
  const categoriesRes = await safeReadCollection('categories', DATA_HEALTH_READ_LIMITS.categories);
  const brandsRes = await safeReadCollection('brands', DATA_HEALTH_READ_LIMITS.brands);
  const colorsRes = await safeReadCollection('productColors', DATA_HEALTH_READ_LIMITS.productColors);
  const modelsRes = await safeReadCollection('productModels', DATA_HEALTH_READ_LIMITS.productModels);

  const subBrandIds = new Set(subBrandsRes.docs.map((d) => String(d.data.shortCode || d.id).toUpperCase()));
  const missingCoreSubBrands = ['GZ', 'RTX'].filter((c) => !subBrandIds.has(c));
  pushFinding({
    section: 'essentials',
    titleBn: 'সাব-ব্র্যান্ড (GZ, RTX)',
    status: subBrandsRes.skippedBudget
      ? 'warning'
      : missingCoreSubBrands.length === 0
      ? 'ok'
      : 'error',
    priority: missingCoreSubBrands.length === 0 ? 5 : 1,
    target: 'subBrands',
    reasonBn: subBrandsRes.skippedBudget
      ? 'রিড সীমার কারণে পরীক্ষা করা যায়নি।'
      : missingCoreSubBrands.length === 0
      ? `GZ ও RTX সহ মোট ${subBrandsRes.docs.length}টি সাব-ব্র্যান্ড পাওয়া গেছে।`
      : `অনুপস্থিত সাব-ব্র্যান্ড: ${missingCoreSubBrands.join(', ')}`,
    whereToFixBn: 'Company Settings → Sub-Brands',
    proposedSafeFixBn: 'Sub-Brands সেকশন খুলে অনুপস্থিত GZ/RTX পুনরায় সিড/তৈরি করুন।',
  });

  const refSpecs = [
    { name: 'categories', labelBn: 'ক্যাটাগরি', res: categoriesRes },
    { name: 'brands', labelBn: 'ব্র্যান্ড', res: brandsRes },
    { name: 'productColors', labelBn: 'কালার', res: colorsRes },
    { name: 'productModels', labelBn: 'মডেল', res: modelsRes },
  ];
  for (const r of refSpecs) {
    pushFinding({
      section: 'essentials',
      titleBn: `${r.labelBn} (${r.name})`,
      status: r.res.skippedBudget ? 'warning' : r.res.docs.length > 0 ? 'ok' : 'warning',
      priority: r.res.docs.length > 0 ? 5 : 3,
      target: r.name,
      reasonBn: r.res.skippedBudget
        ? 'রিড সীমার কারণে পড়া যায়নি।'
        : r.res.docs.length > 0
        ? `${r.res.docs.length}টি ডকুমেন্ট পাওয়া গেছে।`
        : 'কালেকশনটি খালি — প্রোডাক্ট তৈরির আগে যোগ করা দরকার।',
      whereToFixBn: `Products → Attributes (${r.name})`,
      proposedSafeFixBn: 'প্রয়োজন অনুযায়ী নতুন নাম যোগ করুন।',
    });
  }

  // staff_catalog is not present in firestore.rules -> emit static info with 0 runtime reads
  pushFinding({
    section: 'essentials',
    titleBn: 'staff_catalog (rules-এ নেই)',
    status: 'info',
    priority: 6,
    target: 'staff_catalog',
    reasonBn: 'rules-এ নেই — ক্লায়েন্ট থেকে অ্যাক্সেস বন্ধ (0 রিড, 0 পারমিশন ত্রুটি)।',
    whereToFixBn: 'কোনো পরিবর্তন লাগবে না',
    proposedSafeFixBn: 'বর্তমান অ্যাপে ব্যবহৃত নয়; রানটাইমে পড়া বন্ধ রাখা হয়েছে।',
  });

  // =========================================================
  // STEP 2: Users, Roles & Plaintext Password Keys
  // =========================================================
  const usersRes = await safeReadCollection('users', DATA_HEALTH_READ_LIMITS.users);
  const userIds = new Set(usersRes.docs.map((d) => d.id));
  const superAdmins: string[] = [];
  const invalidFormatUsers: string[] = [];
  const passwordKeyUsers: string[] = [];
  const inactiveOrPendingUsers: string[] = [];

  for (const u of usersRes.docs) {
    const d = u.data;
    const label = String(d.email || d.name || u.id).slice(0, 60);
    const role = String(d.role || '').toLowerCase();
    if (role === 'superadmin' || role === 'super_admin' || isPermanentSuperAdminEmail(d.email)) {
      superAdmins.push(label);
    }

    const badParts: string[] = [];
    if (!VALID_ROLES.has(role)) badParts.push(`role=${role || 'empty'}`);
    if (d.status && !VALID_USER_STATUSES.has(String(d.status))) {
      badParts.push(`status=${String(d.status)}`);
    }
    if (d.permissionOverrides !== undefined && (typeof d.permissionOverrides !== 'object' || d.permissionOverrides === null || Array.isArray(d.permissionOverrides))) {
      badParts.push('permissionOverrides (map নয়)');
    }
    if (badParts.length > 0) {
      invalidFormatUsers.push(`${u.id} (${label}): ${badParts.join(', ')}`);
    }

    // Check plaintext password field NAMES ONLY — NEVER read or display values!
    const foundPwKeys = FORBIDDEN_PASSWORD_KEYS.filter((k) => Object.prototype.hasOwnProperty.call(d, k));
    if (foundPwKeys.length > 0) {
      passwordKeyUsers.push(`${u.id} (${label}): ${foundPwKeys.join(', ')}`);
    }

    if (d.active === false || (d.status && d.status !== 'approved')) {
      inactiveOrPendingUsers.push(`${label} [active=${String(d.active ?? true)}, status=${String(d.status || 'missing')}]`);
    }
  }

  pushFinding({
    section: 'users_roles',
    titleBn: 'Super Admin উপস্থিতি',
    status: usersRes.skippedBudget ? 'warning' : superAdmins.length > 0 ? 'ok' : 'error',
    priority: superAdmins.length > 0 ? 5 : 1,
    target: 'users',
    reasonBn: usersRes.skippedBudget
      ? 'রিড সীমার কারণে পড়া যায়নি।'
      : superAdmins.length > 0
      ? `${superAdmins.length} জন Super Admin পাওয়া গেছে।`
      : 'users কালেকশনে কোনো Super Admin পাওয়া যায়নি!',
    whereToFixBn: 'User Management / Firebase Console → users',
    proposedSafeFixBn: 'মালিক অ্যাকাউন্টের role = "superadmin", active = true, status = "approved" নিশ্চিত করুন।',
    details: superAdmins.slice(0, 10),
  });

  pushFinding({
    section: 'users_roles',
    titleBn: 'রোল/স্ট্যাটাস/পারমিশন ফরম্যাট',
    status: invalidFormatUsers.length === 0 ? 'ok' : 'warning',
    priority: invalidFormatUsers.length === 0 ? 5 : 2,
    target: 'users',
    reasonBn:
      invalidFormatUsers.length === 0
        ? `পরীক্ষিত ${usersRes.docs.length} জন ইউজারের ফরম্যাট ঠিক আছে।`
        : `${invalidFormatUsers.length} জন ইউজারের role/status/permissionOverrides ফরম্যাট অসামঞ্জস্যপূর্ণ।`,
    whereToFixBn: 'User Management',
    proposedSafeFixBn: 'সংশ্লিষ্ট ইউজারের প্রোফাইল খুলে সঠিক role/status সেভ করুন।',
    details: invalidFormatUsers.slice(0, 15),
  });

  pushFinding({
    section: 'users_roles',
    titleBn: 'প্লেইনটেক্সট পাসওয়ার্ড ফিল্ড পরীক্ষা',
    status: passwordKeyUsers.length === 0 ? 'ok' : 'error',
    priority: passwordKeyUsers.length === 0 ? 5 : 1,
    target: 'users (পাসওয়ার্ড কী নাম)',
    reasonBn:
      passwordKeyUsers.length === 0
        ? 'কোনো ইউজার ডকুমেন্টে পাসওয়ার্ড কী পাওয়া যায়নি।'
        : `${passwordKeyUsers.length} জন ইউজারের ডকুমেন্টে নিষিদ্ধ পাসওয়ার্ড ফিল্ড পাওয়া গেছে (নিরাপত্তার কারণে মান দেখানো হয়নি)।`,
    whereToFixBn: 'Firebase Console → users',
    proposedSafeFixBn: 'ম্যানুয়ালি সেই ফিল্ডগুলো ডিলিট করুন (Firebase Auth পাসওয়ার্ড নিরাপদ থাকবে)।',
    details: passwordKeyUsers.slice(0, 15),
  });

  // =========================================================
  // STEP 3 & 4: Products, Stock, Pending Approvals & SKU Index
  // =========================================================
  const productsRes = await safeReadCollection('products', DATA_HEALTH_READ_LIMITS.products);
  const skuIndexRes = await safeReadCollection('productSkuIndex', DATA_HEALTH_READ_LIMITS.productSkuIndex);

  const validCategoryNames = new Set(
    categoriesRes.docs.flatMap((d) => [String(d.id).toLowerCase(), String(d.data.name || '').trim().toLowerCase()]).filter(Boolean)
  );
  const validBrandNames = new Set(
    brandsRes.docs.flatMap((d) => [String(d.id).toLowerCase(), String(d.data.name || '').trim().toLowerCase()]).filter(Boolean)
  );
  const validModelNames = new Set(
    modelsRes.docs.flatMap((d) => [String(d.id).toLowerCase(), String(d.data.name || '').trim().toLowerCase()]).filter(Boolean)
  );

  let computedPendingCount = 0;
  let computedApprovedCount = 0;
  let computedTotalUnits = 0;
  const skuToProducts = new Map<string, string[]>();
  const productIdsLoaded = new Set<string>();
  const negativeStockProducts: string[] = [];
  const brokenProductRefs: string[] = [];

  for (const p of productsRes.docs) {
    productIdsLoaded.add(p.id);
    const data = p.data as Product & Record<string, any>;
    const isArchived = Boolean(data.archived);
    if (!isArchived && data.status === 'pending_review') computedPendingCount += 1;
    if (!isArchived && data.status === 'approved') {
      computedApprovedCount += 1;
      const avail = getProductAvailableStock(data as Product);
      if (avail < 0) negativeStockProducts.push(`${p.id} (${data.name || 'Unnamed'}): ${avail}`);
      computedTotalUnits += Math.max(0, avail);
    }

    // Also check negative individual variant stock
    if (Array.isArray(data.variants)) {
      for (const v of data.variants as any[]) {
        const q = Number(v?.quantity ?? v?.stock ?? 0);
        if (Number.isFinite(q) && q < 0) {
          negativeStockProducts.push(`${p.id} variant ${v?.sku || v?.id || ''}: ${q}`);
        }
      }
    }

    // Collect SKUs for duplicate check
    const rawSku = String(data.sku || '').trim().toUpperCase();
    if (rawSku) {
      const list = skuToProducts.get(rawSku) || [];
      list.push(p.id);
      skuToProducts.set(rawSku, list);
    }

    // Broken attribute references
    const cat = String(data.category || '').trim().toLowerCase();
    if (cat && validCategoryNames.size > 0 && !validCategoryNames.has(cat)) {
      brokenProductRefs.push(`${p.id}: category "${data.category}" নেই`);
    }
    const br = String(data.brand || '').trim().toLowerCase();
    if (br && validBrandNames.size > 0 && !validBrandNames.has(br)) {
      brokenProductRefs.push(`${p.id}: brand "${data.brand}" নেই`);
    }
    const mdl = String(data.model || '').trim().toLowerCase();
    if (mdl && validModelNames.size > 0 && !validModelNames.has(mdl)) {
      brokenProductRefs.push(`${p.id}: model "${data.model}" নেই`);
    }
  }

  const duplicateSkus = Array.from(skuToProducts.entries())
    .filter(([, ids]) => ids.length > 1)
    .map(([sku, ids]) => `${sku} → ${ids.join(', ')}`);

  const invSummaryDoc = singletonMap.get('dashboard_summary/inventory');
  const storedPendingCount = Number(invSummaryDoc?.pendingProductsCount ?? 0);
  const sampleTruncatedProducts = productsRes.docs.length >= DATA_HEALTH_READ_LIMITS.products;

  // =========================================================
  // STEP 3A: Product Status Breakdown (36 vs 35 mismatch audit)
  // =========================================================
  const statusGroupMap = new Map<string, ProductStatusGroupRow>();
  const extraProductDocs: ProductExtraDocItem[] = [];
  for (const p of productsRes.docs) {
    const raw = p.data as Record<string, any>;
    const archivedVal = Boolean(raw.archived);
    const statusVal =
      raw.status === undefined || raw.status === null || raw.status === ''
        ? '(missing)'
        : String(raw.status);
    const activeVal = typeof raw.active === 'boolean' ? raw.active : undefined;
    const deletedVal = Boolean(raw.deleted);
    const isDraftVal = Boolean(raw.isDraft);
    const deletionStatusVal = raw.deletionStatus ? String(raw.deletionStatus) : undefined;

    const inInventory = !archivedVal && statusVal === 'approved';
    const inPending = !archivedVal && statusVal === 'pending_review';
    const parts = [`archived=${archivedVal}`, `status=${statusVal}`];
    if (activeVal !== undefined) parts.push(`active=${activeVal}`);
    if (deletedVal) parts.push('deleted=true');
    if (isDraftVal) parts.push('isDraft=true');
    if (deletionStatusVal) parts.push(`deletionStatus=${deletionStatusVal}`);
    const key = parts.join(' | ');

    const existing = statusGroupMap.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      statusGroupMap.set(key, {
        key,
        labelBn: key,
        count: 1,
        includedInInventory: inInventory,
        includedInPending: inPending,
        includedInLegacyAudit: true,
      });
    }

    if (!inInventory && !inPending) {
      const reasons: string[] = [];
      if (archivedVal) reasons.push('archived=true (ইনভেন্টরি ও পেন্ডিং তালিকা থেকে বাদ)');
      if (statusVal === 'rejected') reasons.push('status=rejected (ইনভেন্টরি ও পেন্ডিং থেকে বাদ)');
      if (statusVal === '(missing)') reasons.push('status ফিল্ড অনুপস্থিত');
      if (deletedVal) reasons.push('deleted=true');
      if (isDraftVal) reasons.push('isDraft=true');
      if (deletionStatusVal) reasons.push(`deletionStatus=${deletionStatusVal}`);
      if (reasons.length === 0) reasons.push(`অন্য status=${statusVal}`);

      extraProductDocs.push({
        id: p.id,
        name: String(raw.name || 'Unnamed'),
        sku: String(raw.sku || '—'),
        status: statusVal,
        archived: archivedVal,
        ...(activeVal !== undefined ? { active: activeVal } : {}),
        ...(deletedVal ? { deleted: true } : {}),
        ...(isDraftVal ? { isDraft: true } : {}),
        ...(deletionStatusVal ? { deletionStatus: deletionStatusVal } : {}),
        createdAt: raw.createdAt ?? null,
        excludedFromBn: `Inventory ও Pending Approvals থেকে বাদ (${reasons.join('; ')}); শুধু Legacy Media Audit-এ গণনা হয়`,
      });
    }
  }

  const productStatusGroups = Array.from(statusGroupMap.values()).sort((a, b) => b.count - a.count);
  const groupDetailLines = productStatusGroups.map((g) => {
    const where: string[] = [];
    if (g.includedInInventory) where.push('Inventory');
    if (g.includedInPending) where.push('Pending Approvals');
    where.push('Legacy Media Audit');
    return `${g.labelBn} → ${g.count}টি [দৃশ্যমান: ${where.join(', ')}]`;
  });

  pushFinding({
    section: 'product_status',
    titleBn: 'প্রোডাক্ট অবস্থা অনুযায়ী গ্রুপিং',
    status: extraProductDocs.length === 0 ? 'ok' : 'warning',
    priority: extraProductDocs.length === 0 ? 5 : 2,
    target: 'products (status / archived / active / deleted / isDraft)',
    reasonBn: `মোট পড়া প্রোডাক্ট=${productsRes.docs.length}টি | Inventory (approved, !archived)=${computedApprovedCount}টি | Pending Approvals (pending_review, !archived)=${computedPendingCount}টি | অতিরিক্ত/বাদ পড়া=${extraProductDocs.length}টি${sampleTruncatedProducts ? ' (নমুনা সীমিত)' : ''}।`,
    whereToFixBn: 'Products → Archived / Rejected / Firebase Console → products',
    proposedSafeFixBn: 'কোনো ডকুমেন্ট স্বয়ংক্রিয়ভাবে মুছবেন না; নিচের অতিরিক্ত ডকুমেন্টগুলোর অবস্থা যাচাই করে সিদ্ধান্ত নিন।',
    details: groupDetailLines,
  });

  if (extraProductDocs.length > 0) {
    pushFinding({
      section: 'product_status',
      titleBn: `অতিরিক্ত / লুকানো প্রোডাক্ট ডকুমেন্ট (${extraProductDocs.length}টি)`,
      status: 'warning',
      priority: 2,
      target: 'products (excluded from Inventory & Pending)',
      reasonBn: `ইনভেন্টরি ও Pending Approvals-এর বাইরে ${extraProductDocs.length}টি ডকুমেন্ট পাওয়া গেছে — এগুলোই Legacy Media Audit-এ সংখ্যা বাড়িয়ে দেখাচ্ছে।`,
      whereToFixBn: 'Firebase Console → products (ম্যানুয়ালি যাচাই)',
      proposedSafeFixBn: 'ডিলিট না করে আগে নাম, SKU ও createdAt দেখে ঠিক করুন আর্কাইভ রাখা হবে নাকি approve/archive-clean করা হবে।',
      details: extraProductDocs.map((d) => {
        const dt = d.createdAt ? new Date(Number(d.createdAt)).toISOString().slice(0, 10) : 'unknown';
        return `ID=${d.id} | নাম=${d.name} | SKU=${d.sku} | status=${d.status} | archived=${d.archived} | createdAt=${dt} | ${d.excludedFromBn}`;
      }),
    });
  }

  pushFinding({
    section: 'product_status',
    titleBn: 'গণনা নিয়মের তুলনা (৪টি জায়গা)',
    status: 'info',
    priority: 5,
    target: 'Inventory / Pending / dashboard_summary / Legacy Media Audit',
    reasonBn:
      'Inventory তালিকা (getProductsPage) শুধু archived==false && status=="approved" গণনা করে; Pending Approvals শুধু archived==false && status=="pending_review" গণনা করে; dashboard_summary/inventory শুধু approved && !archived গণনা করে; কিন্তু Legacy Media Audit (getProducts(true)) কোনো ফিল্টার ছাড়া সব products ডকুমেন্ট আনে।',
    whereToFixBn: 'Company Settings → Legacy Media Audit',
    proposedSafeFixBn:
      'প্রস্তাবিত একীভূত নিয়ম: UI-তে "সক্রিয় প্রোডাক্ট (approved)" ও "মোট ডকুমেন্ট (archived/pending/rejected সহ)" আলাদা করে দেখানো, যাতে বিভ্রান্তি না থাকে।',
  });

  pushFinding({
    section: 'pending_sku',
    titleBn: 'Pending Approvals কাউন্টার বনাম তালিকা',
    status: !invSummaryDoc
      ? 'warning'
      : sampleTruncatedProducts
      ? 'warning'
      : storedPendingCount === computedPendingCount
      ? 'ok'
      : 'warning',
    priority: storedPendingCount === computedPendingCount ? 5 : 2,
    target: 'dashboard_summary/inventory.pendingProductsCount',
    reasonBn: !invSummaryDoc
      ? 'dashboard_summary/inventory ডকুমেন্ট নেই।'
      : sampleTruncatedProducts
      ? `নমুনা সীমিত (${productsRes.docs.length}টি): সামারি=${storedPendingCount}, নমুনায় pending=${computedPendingCount}`
      : storedPendingCount === computedPendingCount
      ? `মিলে গেছে (${storedPendingCount}টি pending প্রোডাক্ট)।`
      : `অমিল: সামারি=${storedPendingCount}, আসল তালিকা=${computedPendingCount}`,
    whereToFixBn: 'Products → Pending Approvals / Dashboard Summary Rebuild',
    proposedSafeFixBn: 'Super Admin ড্যাশবোর্ড সামারি রিবিল্ড করে কাউন্টার সিঙ্ক করুন।',
  });

  pushFinding({
    section: 'pending_sku',
    titleBn: 'ডুপ্লিকেট SKU পরীক্ষা',
    status: duplicateSkus.length === 0 ? 'ok' : 'error',
    priority: duplicateSkus.length === 0 ? 5 : 1,
    target: 'products.sku',
    reasonBn:
      duplicateSkus.length === 0
        ? `পরীক্ষিত ${productsRes.docs.length}টি প্রোডাক্টে ডুপ্লিকেট SKU নেই।`
        : `${duplicateSkus.length}টি ডুপ্লিকেট SKU পাওয়া গেছে।`,
    whereToFixBn: 'Products → Edit Product',
    proposedSafeFixBn: 'প্রতিটি ডুপ্লিকেট প্রোডাক্টের জন্য আলাদা SKU নির্ধারণ করুন।',
    details: duplicateSkus.slice(0, 15),
  });

  const skuIndexMismatches: string[] = [];
  for (const idxDoc of skuIndexRes.docs) {
    const pid = String(idxDoc.data.productId || '');
    const rawVal = String(idxDoc.data.rawValue || '').trim().toUpperCase();
    if (!pid) {
      skuIndexMismatches.push(`${idxDoc.id}: productId নেই`);
    } else if (!sampleTruncatedProducts && !productIdsLoaded.has(pid)) {
      skuIndexMismatches.push(`${idxDoc.id} (${rawVal}) → অনাথ productId=${pid}`);
    }
  }
  pushFinding({
    section: 'pending_sku',
    titleBn: 'SKU ইনডেক্স সামঞ্জস্য (productSkuIndex)',
    status: skuIndexMismatches.length === 0 ? 'ok' : 'warning',
    priority: skuIndexMismatches.length === 0 ? 5 : 2,
    target: 'productSkuIndex',
    reasonBn:
      skuIndexMismatches.length === 0
        ? `পরীক্ষিত ${skuIndexRes.docs.length}টি SKU ইনডেক্স ডকুমেন্ট ঠিক আছে।`
        : `${skuIndexMismatches.length}টি SKU ইনডেক্সে অমিল/অনাথ রেফারেন্স আছে।`,
    whereToFixBn: 'Firebase Console → productSkuIndex',
    proposedSafeFixBn: 'যাচাই করে শুধু অনাথ ইনডেক্স এন্ট্রিগুলো সরান (মূল প্রোডাক্ট ঠিক রেখে)।',
    details: skuIndexMismatches.slice(0, 15),
  });

  pushFinding({
    section: 'products_stock',
    titleBn: 'প্রোডাক্ট রেফারেন্স (ক্যাটাগরি/ব্র্যান্ড/মডেল)',
    status: brokenProductRefs.length === 0 ? 'ok' : 'warning',
    priority: brokenProductRefs.length === 0 ? 5 : 3,
    target: 'products',
    reasonBn:
      brokenProductRefs.length === 0
        ? `পরীক্ষিত ${productsRes.docs.length}টি প্রোডাক্টের রেফারেন্স ঠিক আছে।`
        : `${brokenProductRefs.length}টি ভাঙা ক্যাটাগরি/ব্র্যান্ড/মডেল রেফারেন্স পাওয়া গেছে।`,
    whereToFixBn: 'Products → Edit / Attributes',
    proposedSafeFixBn: 'অনুপস্থিত ক্যাটাগরি/ব্র্যান্ড/মডেল তৈরি করুন অথবা প্রোডাক্টে সঠিক মান সেট করুন।',
    details: brokenProductRefs.slice(0, 15),
  });

  pushFinding({
    section: 'products_stock',
    titleBn: 'ঋণাত্মক স্টক পরীক্ষা',
    status: negativeStockProducts.length === 0 ? 'ok' : 'error',
    priority: negativeStockProducts.length === 0 ? 5 : 1,
    target: 'products.variants / quantity',
    reasonBn:
      negativeStockProducts.length === 0
        ? 'কোনো প্রোডাক্টে ঋণাত্মক স্টক নেই।'
        : `${negativeStockProducts.length}টি প্রোডাক্ট/ভ্যারিয়েন্টে ঋণাত্মক স্টক পাওয়া গেছে।`,
    whereToFixBn: 'Stock Operations → Adjustment',
    proposedSafeFixBn: 'ফিজিক্যাল স্টক গুনে Stock Adjustment দিয়ে সংশোধন করুন।',
    details: negativeStockProducts.slice(0, 15),
  });

  const storedUnits = Number(invSummaryDoc?.totalUnits ?? 0);
  const storedSkuCount = Number(invSummaryDoc?.skuCount ?? 0);
  const stockMismatch =
    Boolean(invSummaryDoc) &&
    !sampleTruncatedProducts &&
    (storedUnits !== computedTotalUnits || storedSkuCount !== computedApprovedCount);

  pushFinding({
    section: 'products_stock',
    titleBn: 'ইনভেন্টরি সামারি বনাম গণনাকৃত স্টক',
    status: !invSummaryDoc
      ? 'warning'
      : sampleTruncatedProducts
      ? 'warning'
      : stockMismatch
      ? 'warning'
      : 'ok',
    priority: stockMismatch ? 2 : 5,
    target: 'dashboard_summary/inventory',
    reasonBn: !invSummaryDoc
      ? 'সামারি ডকুমেন্ট অনুপস্থিত।'
      : sampleTruncatedProducts
      ? `নমুনা সীমিত (${productsRes.docs.length}): সামারি units=${storedUnits}, নমুনা units=${computedTotalUnits}`
      : stockMismatch
      ? `অমিল: সামারি (sku=${storedSkuCount}, units=${storedUnits}) বনাম আসল (sku=${computedApprovedCount}, units=${computedTotalUnits})`
      : `মিলে গেছে (sku=${computedApprovedCount}, units=${computedTotalUnits})।`,
    whereToFixBn: 'Dashboard → Rebuild Summary',
    proposedSafeFixBn: 'ড্যাশবোর্ড ইনভেন্টরি সামারি রিবিল্ড করুন (প্রোডাক্ট ডেটা বদলাবে না)।',
  });

  // =========================================================
  // STEP 5: Orphans & Legacy Collections
  // =========================================================
  const ordersRes = await safeReadCollection('orders', DATA_HEALTH_READ_LIMITS.orders, {
    orderByField: 'createdAt',
    orderDir: 'desc',
  });
  const invoicesRes = await safeReadCollection('invoices', DATA_HEALTH_READ_LIMITS.invoices);
  const customersRes = await safeReadCollection('customers', DATA_HEALTH_READ_LIMITS.customers);
  const suppliersRes = await safeReadCollection('suppliers', DATA_HEALTH_READ_LIMITS.suppliers);
  const hrStaffRes = await safeReadCollection('hr_staff', DATA_HEALTH_READ_LIMITS.hrStaff);

  const customerIds = new Set(customersRes.docs.map((d) => d.id));
  const orphanOrderRefs: string[] = [];
  if (customersRes.docs.length < DATA_HEALTH_READ_LIMITS.customers) {
    for (const o of ordersRes.docs) {
      const cid = String(o.data.customerId || '').trim();
      if (cid && !customerIds.has(cid)) {
        orphanOrderRefs.push(`order ${o.id} → missing customer ${cid}`);
      }
    }
  }
  const orphanHrLinks: string[] = [];
  if (usersRes.docs.length < DATA_HEALTH_READ_LIMITS.users) {
    for (const h of hrStaffRes.docs) {
      const uid = String(h.data.linkedUserUid || '').trim();
      if (uid && !userIds.has(uid)) {
        orphanHrLinks.push(`hr_staff ${h.id} → missing user ${uid}`);
      }
    }
  }

  pushFinding({
    section: 'orphans_legacy',
    titleBn: 'অনাথ রেফারেন্স (অর্ডার / ইনভয়েস / কাস্টমার / সাপ্লায়ার / HR)',
    status: orphanOrderRefs.length === 0 && orphanHrLinks.length === 0 ? 'ok' : 'warning',
    priority: orphanOrderRefs.length + orphanHrLinks.length > 0 ? 2 : 5,
    target: 'orders, hr_staff',
    reasonBn:
      orphanOrderRefs.length === 0 && orphanHrLinks.length === 0
        ? `নমুনা যাচাইয়ে কোনো ভাঙা রেফারেন্স পাওয়া যায়নি (orders=${ordersRes.docs.length}, invoices=${invoicesRes.docs.length}, customers=${customersRes.docs.length}, suppliers=${suppliersRes.docs.length}, hr_staff=${hrStaffRes.docs.length})।`
        : `${orphanOrderRefs.length + orphanHrLinks.length}টি অনাথ রেফারেন্স পাওয়া গেছে।`,
    whereToFixBn: 'Firebase Console / সংশ্লিষ্ট মডিউল',
    proposedSafeFixBn: 'মুছে যাওয়া রেকর্ডের রেফারেন্স ম্যানুয়ালি যাচাই করে হালনাগাদ করুন।',
    details: [...orphanOrderRefs, ...orphanHrLinks].slice(0, 15),
  });

  // Probe legacy collections that ARE allowed in firestore.rules (limit 1 each).
  // sandbox, masterStockLedger, stockLedger are NOT in firestore.rules -> emit static info (0 reads, 0 permission errors).
  const legacyCollections = [
    'presence',
    'attendance',
    'auditLogs',
    LEGACY_PO_NOTIF_COLLECTION,
  ];
  const staticNotInRulesLegacy = ['sandbox', 'masterStockLedger', 'stockLedger'];
  const leftoverCols: string[] = [];
  const ruleMissingNotes: string[] = staticNotInRulesLegacy.map(
    (col) => `${col} (rules-এ নেই — ক্লায়েন্ট থেকে অ্যাক্সেস বন্ধ, 0 রিড)`
  );
  for (const col of legacyCollections) {
    const res = await safeReadCollection(col, 1);
    if (res.skippedBudget) continue;
    if (res.permissionDenied && NOT_IN_RULES_COLLECTIONS.has(col)) {
      ruleMissingNotes.push(`${col} (rules-এ নেই — ক্লায়েন্ট থেকে অ্যাক্সেস বন্ধ)`);
    } else if (res.docs.length > 0) {
      leftoverCols.push(
        `${col}${RULES_KNOWN_LEGACY_COLLECTIONS.has(col) ? ' (legacy read-only)' : ''}: ডেটা পড়ে আছে`
      );
    }
  }
  pushFinding({
    section: 'orphans_legacy',
    titleBn: 'পুরোনো/অব্যবহৃত কালেকশন প্রোব',
    status: leftoverCols.length === 0 ? 'ok' : 'warning',
    priority: leftoverCols.length === 0 ? 5 : 3,
    target: [...legacyCollections, ...staticNotInRulesLegacy].join(', '),
    reasonBn:
      leftoverCols.length === 0
        ? 'পুরোনো কালেকশনগুলোতে কোনো অবশিষ্ট ডেটা পাওয়া যায়নি (rules-বহির্ভূত ৩টি কালেকশন পড়া হয়নি)।'
        : `${leftoverCols.length}টি পুরোনো কালেকশনে এখনো ডেটা আছে।`,
    whereToFixBn: 'Firebase Console (ব্যাকআপ নেওয়ার পর)',
    proposedSafeFixBn: 'প্রয়োজনীয় ব্যাকআপ রেখে অব্যবহৃত কালেকশন মুছে ফেলার সিদ্ধান্ত নিন।',
    details: [...leftoverCols, ...ruleMissingNotes],
  });

  // =========================================================
  // STEP 6: Daily / Monthly Summaries (Recent 31 days)
  // =========================================================
  const dashSummaryRes = await safeReadCollection(
    'dashboard_summary',
    DATA_HEALTH_READ_LIMITS.dashboardSummaryDocs
  );
  const dailyDocs = new Map<string, Record<string, any>>();
  const monthlyDocs = new Map<string, Record<string, any>>();
  for (const d of dashSummaryRes.docs) {
    if (d.id.startsWith('sales_daily_')) {
      dailyDocs.set(d.id.replace('sales_daily_', ''), d.data);
    } else if (d.id.startsWith('sales_monthly_')) {
      monthlyDocs.set(d.id.replace('sales_monthly_', ''), d.data);
    }
  }

  const todayIso = getDhakaIsoDate(new Date());
  const cutoffMs = Date.now() - 31 * 24 * 60 * 60 * 1000;
  const recentOrderStats = new Map<string, { count: number; total: number }>();
  for (const o of ordersRes.docs) {
    const createdAt = Number(o.data.createdAt || 0);
    if (!createdAt || createdAt < cutoffMs) continue;
    if (!SALES_CONFIRMED_STATUSES.has(String(o.data.status || ''))) continue;
    const dateIso = getDhakaIsoDate(new Date(createdAt));
    const prev = recentOrderStats.get(dateIso) || { count: 0, total: 0 };
    prev.count += 1;
    prev.total = roundMoney2(prev.total + Number(o.data.totalAmount ?? o.data.total ?? 0));
    recentOrderStats.set(dateIso, prev);
  }

  const summaryDiffs: string[] = [];
  for (const [dateIso, real] of recentOrderStats.entries()) {
    const docData = dailyDocs.get(dateIso);
    if (!docData) {
      summaryDiffs.push(`${dateIso}: sales_daily_${dateIso} ডকুমেন্ট নেই (orders=${real.count}, ৳${real.total})`);
      continue;
    }
    const brandsMap = (docData.brands || {}) as Record<string, any>;
    let sumCount = 0;
    let sumTotal = 0;
    for (const key of Object.keys(brandsMap)) {
      if (key === 'sat') continue; // avoid double counting parent aggregate if present
      sumCount += Number(brandsMap[key]?.orderCount || 0);
      sumTotal += Number(brandsMap[key]?.salesTotal || 0);
    }
    sumTotal = roundMoney2(sumTotal);
    if (sumCount !== real.count || Math.abs(sumTotal - real.total) >= 1) {
      summaryDiffs.push(`${dateIso}: সামারি (${sumCount} অর্ডার, ৳${sumTotal}) বনাম নমুনা অর্ডার (${real.count} অর্ডার, ৳${real.total})`);
    }
  }

  const currentMonth = todayIso.slice(0, 7);
  pushFinding({
    section: 'daily_monthly_summary',
    titleBn: `দৈনিক/মাসিক সামারি (সাম্প্রতিক ৩১ দিন, মাস: ${currentMonth})`,
    status: summaryDiffs.length === 0 ? 'ok' : 'warning',
    priority: summaryDiffs.length === 0 ? 5 : 3,
    target: 'dashboard_summary/sales_daily_*, sales_monthly_*',
    reasonBn:
      summaryDiffs.length === 0
        ? `${dailyDocs.size}টি দৈনিক ও ${monthlyDocs.size}টি মাসিক ডকুমেন্ট পরীক্ষা করা হয়েছে; কোনো অমিল নেই।`
        : `${summaryDiffs.length}টি দিনে অমিল বা অনুপস্থিত সামারি পাওয়া গেছে।`,
    whereToFixBn: 'Dashboard → Rebuild Sales Summary',
    proposedSafeFixBn: 'অর্ডার ডেটা ঠিক রেখে সামারি ডকুমেন্ট রিবিল্ড করুন।',
    details: summaryDiffs.slice(0, 15),
  });

  // =========================================================
  // STEP 7: Finance Read-Only Integrity Check
  // =========================================================
  const finAccountsRes = await safeReadCollection('fin_accounts', DATA_HEALTH_READ_LIMITS.finAccounts);
  const finLedgerRes = await safeReadCollection('fin_ledger', DATA_HEALTH_READ_LIMITS.finLedger, {
    orderByField: 'createdAt',
    orderDir: 'desc',
  });
  const finGlobalDoc = (singletonMap.get('fin_summary/global') as FinGlobalSummaryDoc | null) || null;
  const finSettingsDoc = singletonMap.get('fin_settings/config');

  const accounts: FinAccount[] = finAccountsRes.docs.map((d) => ({
    ...(d.data as any),
    id: d.id,
  }));
  const ledgerEntries: FinLedgerEntry[] = finLedgerRes.docs.map((d) => ({
    ...(d.data as any),
    id: d.id,
  }));

  pushFinding({
    section: 'finance',
    titleBn: `fin_accounts সংখ্যা (প্রত্যাশিত ${EXPECTED_FIN_ACCOUNT_COUNT}টি)`,
    status: accounts.length === EXPECTED_FIN_ACCOUNT_COUNT ? 'ok' : accounts.length > 0 ? 'warning' : 'error',
    priority: accounts.length === 0 ? 1 : accounts.length === EXPECTED_FIN_ACCOUNT_COUNT ? 5 : 2,
    target: 'fin_accounts',
    reasonBn:
      accounts.length === EXPECTED_FIN_ACCOUNT_COUNT
        ? `ঠিক ${accounts.length}টি অ্যাকাউন্ট পাওয়া গেছে।`
        : `পাওয়া গেছে ${accounts.length}টি অ্যাকাউন্ট (প্রত্যাশিত ${EXPECTED_FIN_ACCOUNT_COUNT}টি; অ্যাপের ডিফল্ট সিডে সাধারণত ৬টি থাকে)।`,
    whereToFixBn: 'Finance → Accounts',
    proposedSafeFixBn: 'কোনো অ্যাকাউন্ট বাড়ানো বা কমানোর আগে যাচাই করুন।',
    details: accounts.map((a) => `${a.id} (${a.name}): ৳${roundMoney2(Number(a.currentBalance || 0)).toFixed(2)}`),
  });

  // Negative account balance check
  const negAccounts = accounts.filter((a) => Number(a.currentBalance || 0) < 0);
  pushFinding({
    section: 'finance',
    titleBn: 'অ্যাকাউন্টে ঋণাত্মক ব্যালেন্স পরীক্ষা',
    status: negAccounts.length === 0 ? 'ok' : 'error',
    priority: negAccounts.length === 0 ? 5 : 1,
    target: 'fin_accounts.currentBalance',
    reasonBn:
      negAccounts.length === 0
        ? 'কোনো অ্যাকাউন্টের ব্যালেন্স ঋণাত্মক নয়।'
        : `${negAccounts.length}টি অ্যাকাউন্টের ব্যালেন্স ঋণাত্মক!`,
    whereToFixBn: 'Finance → Transactions / Ledger রিভিউ',
    proposedSafeFixBn: 'সরাসরি ব্যালেন্স বদলাবেন না; সংশ্লিষ্ট ভুল এন্ট্রি Reverse বা সমন্বয় করুন।',
    details: negAccounts.map((a) => `${a.name} (${a.id}): ৳${roundMoney2(Number(a.currentBalance || 0)).toFixed(2)}`),
  });

  // Expected baseline check: City Bank = 4,091.77, others = 0
  const baselineMismatches: string[] = [];
  for (const acc of accounts) {
    const bal = roundMoney2(Number(acc.currentBalance || 0));
    const expected = acc.id === 'city_bank' ? EXPECTED_CITY_BANK_BALANCE : 0;
    if (Math.abs(bal - expected) >= 0.01) {
      baselineMismatches.push(`${acc.name} (${acc.id}): আছে ৳${bal.toFixed(2)}, প্রত্যাশিত ৳${expected.toFixed(2)}`);
    }
  }
  if (!accounts.some((a) => a.id === 'city_bank')) {
    baselineMismatches.unshift('city_bank অ্যাকাউন্টটি পাওয়া যায়নি!');
  }
  pushFinding({
    section: 'finance',
    titleBn: 'বর্তমান প্রত্যাশিত ব্যালেন্স (City Bank ৳৪,০৯১.৭৭, বাকি সব ৳০)',
    status: baselineMismatches.length === 0 ? 'ok' : 'warning',
    priority: baselineMismatches.length === 0 ? 5 : 2,
    target: 'fin_accounts',
    reasonBn:
      baselineMismatches.length === 0
        ? 'সব অ্যাকাউন্টের ব্যালেন্স প্রত্যাশিত মানের সাথে পুরোপুরি মিলে গেছে।'
        : 'প্রত্যাশিত বেসলাইন থেকে পার্থক্য পাওয়া গেছে (নতুন লেনদেন হয়ে থাকলে এটি স্বাভাবিক হতে পারে)।',
    whereToFixBn: 'Finance → Accounts & Transactions',
    proposedSafeFixBn: 'কোনো কিছু বদলানোর আগে সাম্প্রতিক লেজার এন্ট্রিগুলো মিলিয়ে নিন।',
    details: baselineMismatches,
  });

  // Reuse pure ledger integrity calculator
  const truncatedLedger = ledgerEntries.length >= DATA_HEALTH_READ_LIMITS.finLedger;
  const openingDate = String(finSettingsDoc?.openingDate || '2026-12-01');
  const integrity = computeBalanceIntegrityReportFromEntries({
    entries: ledgerEntries,
    accounts,
    storedGlobal: finGlobalDoc,
    startDate: '',
    endDate: '',
    openingDate,
    truncated: truncatedLedger,
  });

  pushFinding({
    section: 'finance',
    titleBn: 'লেজার Dr/Cr সমতা পরীক্ষা',
    status: integrity.unbalancedEntriesCount === 0 ? 'ok' : 'error',
    priority: integrity.unbalancedEntriesCount === 0 ? 5 : 1,
    target: 'fin_ledger',
    reasonBn:
      integrity.unbalancedEntriesCount === 0
        ? `পরীক্ষিত ${integrity.scannedEntries}টি লেজার এন্ট্রির প্রতিটি Dr = Cr সমান।`
        : `${integrity.unbalancedEntriesCount}টি অসামঞ্জস্যপূর্ণ (Dr ≠ Cr) এন্ট্রি পাওয়া গেছে!`,
    whereToFixBn: 'Finance → Transactions',
    proposedSafeFixBn: 'হিসাববিদ/সুপার অ্যাডমিন হিসেবে সংশ্লিষ্ট এন্ট্রিটি ম্যানুয়ালি যাচাই করুন।',
    details: integrity.unbalancedEntries.map(
      (e) => `${e.id} (${e.date}): Dr ৳${e.totalDebits} ≠ Cr ৳${e.totalCredits}`
    ),
  });

  const driftAccounts = integrity.accountChecks.filter((c) => c.hasDrift);
  pushFinding({
    section: 'finance',
    titleBn: 'fin_accounts বনাম fin_ledger নিট মিল',
    status: truncatedLedger ? 'warning' : driftAccounts.length === 0 ? 'ok' : 'error',
    priority: driftAccounts.length > 0 ? 1 : truncatedLedger ? 4 : 5,
    target: 'fin_accounts vs fin_ledger',
    reasonBn: truncatedLedger
      ? `সীমিত নমুনা (${ledgerEntries.length} এন্ট্রি) পড়া হয়েছে — সম্পূর্ণ তুলনার জন্য সীমা বড় নয়, তাই সতর্কতা দেখানো হচ্ছে।`
      : driftAccounts.length === 0
      ? `পরীক্ষিত ${ledgerEntries.length}টি এন্ট্রি অনুযায়ী সব অ্যাকাউন্ট ব্যালেন্স মিলে গেছে।`
      : `${driftAccounts.length}টি অ্যাকাউন্টে সংরক্ষিত ব্যালেন্স ও লেজারের নিটে পার্থক্য আছে!`,
    whereToFixBn: 'Finance → Accounts',
    proposedSafeFixBn: 'সরাসরি ব্যালেন্স এডিট করবেন না; রিভার্স/অ্যাডজাস্টমেন্টের আগে পূর্ণ লেজার রিপোর্ট দেখুন।',
    details: driftAccounts.map(
      (c) => `${c.accountName}: stored ৳${c.storedCurrentBalance}, ledger ৳${c.ledgerComputedBalance}, diff ৳${c.drift}`
    ),
  });

  if (finGlobalDoc) {
    const coaDiffs: string[] = [];
    if (!truncatedLedger) {
      for (const k of ['coa1300Balance', 'coa2100Balance', 'coa2150Balance', 'coa2300Balance'] as const) {
        const stored = roundMoney2(Number(integrity.storedGlobalSummary[k] || 0));
        const computed = roundMoney2(Number(integrity.computedCoa[k] || 0));
        if (Math.abs(stored - computed) >= 0.01) {
          coaDiffs.push(`${k}: summary ৳${stored} বনাম ledger ৳${computed}`);
        }
      }
    }
    pushFinding({
      section: 'finance',
      titleBn: 'fin_summary/global বনাম fin_ledger',
      status: truncatedLedger ? 'warning' : coaDiffs.length === 0 ? 'ok' : 'warning',
      priority: coaDiffs.length > 0 ? 2 : 5,
      target: 'fin_summary/global',
      reasonBn: truncatedLedger
        ? 'লেজার ৬০টি এন্ট্রিতে সীমাবদ্ধ হওয়ায় পূর্ণ COA তুলনা আংশিক।'
        : coaDiffs.length === 0
        ? 'COA সামারি (1300, 2100, 2150, 2300) লেজারের সাথে মিলেছে।'
        : `${coaDiffs.length}টি COA সামারি ফিল্ডে অমিল।`,
      whereToFixBn: 'Finance → Rebuild Summary',
      proposedSafeFixBn: 'লেজার ঠিক থাকলে শুধুমাত্র সামারি রিবিল্ড করুন।',
      details: coaDiffs,
    });
  }

  // Flag autoPosting OFF clearly for awareness
  const autoPosting = (finSettingsDoc?.autoPosting || {}) as Record<string, boolean>;
  const allAutoOff = Object.values(autoPosting).every((v) => !v);
  if (allAutoOff) {
    notesBn.push('সতর্কতা: Finance-এর সব autoPosting সুইচ বর্তমানে OFF (নতুন বিক্রি স্বয়ংক্রিয়ভাবে লেজারে যাবে না)।');
  }

  // =========================================================
  // STEP 8: Auth vs users
  // =========================================================
  const authUser = adapter.getCurrentAuthUser();
  const currentInUsers = authUser ? userIds.has(authUser.uid) : false;
  pushFinding({
    section: 'auth_vs_users',
    titleBn: 'বর্তমান Auth ইউজার বনাম users ডকুমেন্ট',
    status: !authUser ? 'warning' : currentInUsers ? 'ok' : 'error',
    priority: !authUser || currentInUsers ? 4 : 1,
    target: 'Firebase Auth ↔ users',
    reasonBn: !authUser
      ? 'বর্তমান Auth সেশন পাওয়া যায়নি।'
      : currentInUsers
      ? `বর্তমান লগইন (${authUser.email || authUser.uid}) users কালেকশনে পাওয়া গেছে।`
      : `বর্তমান Auth ইউজার (${authUser.email || authUser.uid}) users কালেকশনে নেই!`,
    whereToFixBn: 'Firebase Console → Authentication ও users',
    proposedSafeFixBn: 'মিসিং users প্রোফাইল তৈরি বা ম্যানুয়ালি যাচাই করুন।',
  });

  pushFinding({
    section: 'auth_vs_users',
    titleBn: 'নিষ্ক্রিয়/অপেক্ষমাণ ইউজার ও সম্পূর্ণ Auth তালিকা নোট',
    status: inactiveOrPendingUsers.length === 0 ? 'warning' : 'warning',
    priority: 4,
    target: 'Firebase Auth (ক্লায়েন্ট সীমাবদ্ধতা)',
    reasonBn:
      inactiveOrPendingUsers.length === 0
        ? 'users-এ কোনো নিষ্ক্রিয়/পেন্ডিং ইউজার নেই। তবে ক্লায়েন্ট SDK দিয়ে সব Auth ইউজারের তালিকা পাওয়া যায় না।'
        : `${inactiveOrPendingUsers.length} জন নিষ্ক্রিয়/পেন্ডিং ইউজার আছে। সব Auth ইউজার ক্রস-চেক করতে Admin SDK / Console এক্সপোর্ট লাগে।`,
    whereToFixBn: 'Firebase Console → Authentication → Users',
    proposedSafeFixBn: 'অপ্রয়োজনীয়/পুরোনো Auth অ্যাকাউন্ট ম্যানুয়ালি Console থেকে মিলিয়ে নিন।',
    details: inactiveOrPendingUsers.slice(0, 15),
  });

  // =========================================================
  // STEP 9: Local dataEpoch vs remote settings/company.dataEpoch
  // =========================================================
  const remoteEpoch = typeof companyDoc?.dataEpoch === 'number' ? companyDoc.dataEpoch : null;
  const localEpoch = adapter.getLocalEpoch();
  const epochMatches = remoteEpoch !== null && localEpoch !== null && remoteEpoch === localEpoch;
  pushFinding({
    section: 'local_epoch',
    titleBn: 'dataEpoch বনাম এই ডিভাইসের ক্যাশ',
    status: epochMatches ? 'ok' : 'warning',
    priority: epochMatches ? 5 : 3,
    target: `localStorage[${DATA_EPOCH_STORAGE_KEY}]`,
    reasonBn:
      remoteEpoch === null
        ? 'সার্ভারে settings/company.dataEpoch পাওয়া যায়নি।'
        : localEpoch === null
        ? `সার্ভার epoch=${remoteEpoch}, কিন্তু এই ডিভাইসে ক্যাশ epoch সংরক্ষিত নেই।`
        : epochMatches
        ? `মিলে গেছে (epoch = ${remoteEpoch})।`
        : `অমিল: সার্ভার epoch=${remoteEpoch}, ডিভাইস ক্যাশ epoch=${localEpoch}।`,
    whereToFixBn: 'Company Settings → System (Hard Refresh)',
    proposedSafeFixBn: 'এই ডিভাইসে ব্রাউজার ক্যাশ ক্লিয়ার করে পেজ রিলোড করুন।',
  });

  // =========================================================
  // STEP 10: Summaries & Fix Priority Order
  // =========================================================
  const sectionMap = new Map<DataHealthSectionId, DataHealthSectionSummary>();
  for (const id of Object.keys(SECTION_TITLES_BN) as DataHealthSectionId[]) {
    sectionMap.set(id, {
      id,
      titleBn: SECTION_TITLES_BN[id],
      okCount: 0,
      infoCount: 0,
      warningCount: 0,
      errorCount: 0,
    });
  }

  let totalOk = 0;
  let totalInfo = 0;
  let totalWarning = 0;
  let totalError = 0;
  for (const f of findings) {
    const sec = sectionMap.get(f.section)!;
    if (f.status === 'ok') {
      sec.okCount += 1;
      totalOk += 1;
    } else if (f.status === 'info') {
      sec.infoCount += 1;
      totalInfo += 1;
    } else if (f.status === 'warning') {
      sec.warningCount += 1;
      totalWarning += 1;
    } else {
      sec.errorCount += 1;
      totalError += 1;
    }
  }

  const fixPriorityOrder = findings
    .filter((f) => f.status === 'error' || f.status === 'warning')
    .sort((a, b) => {
      if (a.status !== b.status) {
        return a.status === 'error' ? -1 : b.status === 'error' ? 1 : 0;
      }
      return a.priority - b.priority;
    });

  if (budgetHit) {
    notesBn.push(`রিড সীমা (${maxReadsBudget} ডকুমেন্ট) পূর্ণ হওয়ায় কিছু পরীক্ষা আংশিক রাখা হয়েছে।`);
  }

  const report: DataHealthCheckReport = {
    checkedAt: Date.now(),
    checkedByUid: actor?.id || '',
    checkedByEmail: actor?.email || '',
    readOnlyVerified: true,
    readsUsed,
    maxReadsBudget,
    budgetHit,
    totalOk,
    totalInfo,
    totalWarning,
    totalError,
    sections: Array.from(sectionMap.values()),
    findings,
    fixPriorityOrder,
    collectionReads,
    notesBn,
    productStatusBreakdown: {
      totalFetched: productsRes.docs.length,
      inventoryApprovedCount: computedApprovedCount,
      pendingReviewCount: computedPendingCount,
      extraCount: extraProductDocs.length,
      groups: productStatusGroups,
      extraDocs: extraProductDocs,
    },
  };

  if (options?.saveCache !== false) {
    saveCachedDataHealthReport(report);
  }

  return report;
  });
}

export function buildDataHealthJsonString(report: DataHealthCheckReport): string {
  return JSON.stringify(report, null, 2);
}

function formatStatusLabelBn(status: DataHealthStatus): string {
  if (status === 'ok') return '✓ ঠিক';
  if (status === 'info') return 'ℹ প্রথম ব্যবহারে নিজে তৈরি হবে';
  if (status === 'warning') return '⚠ সতর্কতা';
  return '✗ সমস্যা';
}

export async function exportDataHealthToExcel(report: DataHealthCheckReport): Promise<void> {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();

  const summaryRows = [
    ['রিপোর্টের সময়', new Date(report.checkedAt).toLocaleString('en-GB')],
    ['পরীক্ষাকারী', report.checkedByEmail || report.checkedByUid],
    ['ব্যবহৃত রিড', `${report.readsUsed} / ${report.maxReadsBudget}`],
    ['শুধু পড়া (0 Write / 0 Delete)', 'হ্যাঁ'],
    ['✓ ঠিক', report.totalOk],
    ['ℹ প্রথম ব্যবহারে নিজে তৈরি হবে / তথ্য', report.totalInfo ?? 0],
    ['⚠ সতর্কতা', report.totalWarning],
    ['✗ সমস্যা', report.totalError],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryRows), 'Summary');

  const findingRows = report.findings.map((f, idx) => ({
    '#': idx + 1,
    বিভাগ: f.sectionTitleBn,
    অবস্থা: formatStatusLabelBn(f.status),
    শিরোনাম: f.titleBn,
    টার্গেট: f.target,
    কারণ: f.reasonBn,
    'কোথায় ঠিক করবেন': f.whereToFixBn,
    'প্রস্তাবিত নিরাপদ মেরামত': f.proposedSafeFixBn,
    বিস্তারিত: (f.details || []).join(' | '),
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(findingRows), 'Findings');

  const priorityRows = report.fixPriorityOrder.map((f, idx) => ({
    ক্রম: idx + 1,
    অবস্থা: f.status === 'error' ? '✗ সমস্যা' : '⚠ সতর্কতা',
    বিভাগ: f.sectionTitleBn,
    শিরোনাম: f.titleBn,
    টার্গেট: f.target,
    করণীয়: f.proposedSafeFixBn,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(priorityRows), 'FixPriority');

  if (report.productStatusBreakdown) {
    const statusRows = report.productStatusBreakdown.groups.map((g) => ({
      অবস্থা: g.labelBn,
      সংখ্যা: g.count,
      Inventory: g.includedInInventory ? 'হ্যাঁ' : 'না',
      'Pending Approvals': g.includedInPending ? 'হ্যাঁ' : 'না',
      'Legacy Media Audit': g.includedInLegacyAudit ? 'হ্যাঁ' : 'না',
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(statusRows), 'ProductStatus');
  }

  const dateTag = getDhakaIsoDate(new Date(report.checkedAt));
  XLSX.writeFile(wb, `stock-mate-data-health-${dateTag}.xlsx`);
}
