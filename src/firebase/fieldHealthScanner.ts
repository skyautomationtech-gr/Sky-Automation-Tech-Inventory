import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  updateDoc,
} from './meteredFirestore';
import { db } from './config';
import { isPermanentSuperAdminEmail } from './sessionProfile';
import type { UserProfile } from '../types';

export const MAX_FIELD_HEALTH_SCAN_LIMIT = 80;
export const MAX_SINGLE_COLLECTION_SCAN_LIMIT = 50;

export const FIELD_HEALTH_COLLECTIONS = [
  'users',
  'subBrands',
  'products',
  'orders',
  'invoices',
  'customers',
  'preOrders',
  'stockLogs',
  'fin_accounts',
  'fin_ledger',
  'fin_couriers',
  'fin_categories',
  'fin_receivables',
  'hr_staff',
  'productColors',
  'productModels',
] as const;

export type FieldHealthCollection = (typeof FIELD_HEALTH_COLLECTIONS)[number];

export type FieldHealthScope = 'SETTINGS_ONLY' | 'ALL_CORE' | FieldHealthCollection;

export type FieldIssueSeverity = 'critical' | 'query_index' | 'auto_fixable';

export interface SingletonSpec {
  path: string;
  label: string;
  criticalFields: string[];
  recommendedFields?: string[];
  nestedRequired?: Record<string, string[]>;
  recoveryHint: string;
}

export const FIELD_HEALTH_SINGLETONS: SingletonSpec[] = [
  {
    path: 'settings/company',
    label: 'Company Settings',
    criticalFields: ['companyName'],
    recommendedFields: ['phone', 'email', 'address', 'currency'],
    recoveryHint: 'Open Company Settings → General Profile and click Save.',
  },
  {
    path: 'settings/rolePermissions',
    label: 'Role Permissions',
    criticalFields: ['admin'],
    recommendedFields: ['manager', 'staff'],
    recoveryHint: 'Open User Management → Role Permissions and click Save.',
  },
  {
    path: 'settings/invoiceCounters',
    label: 'Invoice Number Counter',
    criticalFields: [],
    recommendedFields: ['lastInvoiceNumber', 'nextNumber'],
    recoveryHint: 'Do NOT reset blindly to 1; verify latest invoice number before restoring.',
  },
  {
    path: 'settings/customerCounter',
    label: 'Customer ID Counter',
    criticalFields: [],
    recommendedFields: ['nextNumber'],
    recoveryHint: 'Check highest existing customer ID before manually restoring.',
  },
  {
    path: 'settings/preOrderCounter',
    label: 'Pre-Order Number Counter',
    criticalFields: [],
    recommendedFields: ['nextNumber'],
    recoveryHint: 'Check highest existing pre-order number before manually restoring.',
  },
  {
    path: 'settings/supplierCounter',
    label: 'Supplier ID Counter',
    criticalFields: [],
    recommendedFields: ['nextNumber'],
    recoveryHint: 'Check highest existing supplier ID before manually restoring.',
  },
  {
    path: 'settings/preOrderSettings',
    label: 'Pre-Order Settings',
    criticalFields: [],
    recommendedFields: ['defaultAdvancePercent'],
    recoveryHint: 'Open Pre-Order Settings and save your defaults.',
  },
  {
    path: 'fin_settings/config',
    label: 'Finance Settings Config',
    criticalFields: ['id', 'numberFormat', 'autoPosting', 'openingConfirmed', 'openingDate', 'updatedAt'],
    nestedRequired: {
      autoPosting: ['salesPayments', 'advances', 'courierSettlement', 'supplierPayments'],
    },
    recoveryHint: 'Required by firestore.rules for Finance edits; restore via Finance → Settings.',
  },
  {
    path: 'fin_summary/global',
    label: 'Finance Global Summary',
    criticalFields: [
      'id',
      'coa1300Balance',
      'coa2100Balance',
      'coa2150Balance',
      'coa2300Balance',
      'ledgerCount',
      'updatedAt',
    ],
    recoveryHint: 'Run Finance → Accounts → Manual Tools → Rebuild Summary.',
  },
  {
    path: 'dashboard_summary/inventory',
    label: 'Dashboard Inventory Summary',
    criticalFields: ['id', 'totalValuation', 'totalUnits', 'skuCount', 'lowStockCount', 'updatedAt'],
    recoveryHint: 'Rebuild Dashboard inventory summary from Super Admin dashboard controls.',
  },
  {
    path: 'hr_counters/main',
    label: 'HR ID Counter',
    criticalFields: ['nextNumber'],
    recoveryHint: 'Set nextNumber = (highest existing HR-XXXX number + 1) in Firebase Console.',
  },
];

export interface FieldIssue {
  field: string;
  severity: FieldIssueSeverity;
  reason: string;
  suggestedValue?: unknown;
  canAutoFix: boolean;
}

export interface DocHealthFinding {
  docPath: string;
  collection: string;
  docId: string;
  docLabel: string;
  missingDoc: boolean;
  issues: FieldIssue[];
  recoveryHint?: string;
}

export interface FieldHealthScanPlan {
  scope: FieldHealthScope;
  singletonPaths: string[];
  collections: FieldHealthCollection[];
  maxDocsPerRun: number;
  perCollectionLimit: number;
  estimatedReads: number;
  confirmationText: string;
}

export interface FieldHealthScanReport {
  scannedAt: number;
  scope: FieldHealthScope;
  scannedDocs: number;
  missingSingletons: number;
  affectedDocs: number;
  criticalCount: number;
  queryIndexCount: number;
  autoFixableCount: number;
  collectionBreakdown: Record<string, { scanned: number; affected: number }>;
  findings: DocHealthFinding[];
}

export interface FieldHealthFixResult {
  fixedDocs: number;
  fixedFields: number;
  skippedDocs: number;
  errors: string[];
}

export interface FieldHealthAdapter {
  readSingleton: (docPath: string) => Promise<{ exists: boolean; data: Record<string, any> | null }>;
  readCollectionSample: (
    colName: FieldHealthCollection,
    limitCount: number
  ) => Promise<Array<{ id: string; data: Record<string, any> }>>;
  patchDocument: (colName: string, docId: string, patch: Record<string, any>) => Promise<void>;
}

let customAdapter: FieldHealthAdapter | null = null;

export function setFieldHealthTestAdapter(adapter: FieldHealthAdapter | null): void {
  customAdapter = adapter;
}

const defaultAdapter: FieldHealthAdapter = {
  async readSingleton(docPath: string) {
    const parts = docPath.split('/');
    const ref = doc(db, parts[0], parts[1]);
    const snap = await getDoc(ref);
    return {
      exists: snap.exists(),
      data: snap.exists() ? (snap.data() as Record<string, any>) : null,
    };
  },
  async readCollectionSample(colName: FieldHealthCollection, limitCount: number) {
    const snap = await getDocs(query(collection(db, colName), limit(limitCount)));
    return snap.docs.map((d) => ({
      id: d.id,
      data: d.data() as Record<string, any>,
    }));
  },
  async patchDocument(colName: string, docId: string, patch: Record<string, any>) {
    await updateDoc(doc(db, colName, docId), patch);
  },
};

function getAdapter(): FieldHealthAdapter {
  return customAdapter || defaultAdapter;
}

function assertSuperAdminActor(user: UserProfile | null | undefined): void {
  if (!user) {
    throw new Error('Authentication required for Super Admin Field Health Scanner.');
  }
  const role = String(user.role || '').toLowerCase();
  if (role !== 'superadmin' && role !== 'super_admin' && !isPermanentSuperAdminEmail(user.email)) {
    throw new Error('Only Super Admin accounts may run the Firestore Field Health Scanner.');
  }
}

function isMissingValue(val: unknown): boolean {
  return val === undefined || val === null;
}

function isMissingString(val: unknown): boolean {
  return typeof val !== 'string' || val.trim().length === 0;
}

function getDocLabel(colName: string, docId: string, data: Record<string, any>): string {
  const candidate =
    data.fullName ||
    data.name ||
    data.hrId ||
    data.preOrderNumber ||
    data.invoiceNumber ||
    data.orderNumber ||
    data.sku ||
    data.email ||
    data.companyName ||
    docId;
  return String(candidate).slice(0, 64);
}

function deriveProductIdsFromItems(data: Record<string, any>): string[] | null {
  if (!Array.isArray(data.items) || data.items.length === 0) return null;
  const ids = Array.from(
    new Set(
      data.items
        .map((item: any) => String(item?.productId || '').trim())
        .filter(Boolean)
    )
  );
  return ids.length > 0 ? ids : null;
}

function computeProductStockStatus(data: Record<string, any>): 'in_stock' | 'low_stock' | 'out_of_stock' {
  let stock = 0;
  if (Array.isArray(data.variants) && data.variants.length > 0) {
    stock = data.variants.reduce((sum: number, v: any) => {
      const qty = Number(v?.quantity ?? v?.stock ?? 0);
      return sum + (Number.isFinite(qty) ? qty : 0);
    }, 0);
  } else {
    const raw = Number(data.quantity ?? data.stock ?? data.totalStock ?? 0);
    stock = Number.isFinite(raw) ? raw : 0;
  }
  const reorder = Number(data.reorderLevel ?? data.minStock ?? 5);
  const threshold = Number.isFinite(reorder) ? reorder : 5;
  if (stock <= 0) return 'out_of_stock';
  if (stock <= threshold) return 'low_stock';
  return 'in_stock';
}

export function estimateFieldHealthScanPlan(params: {
  scope: FieldHealthScope;
  requestedMaxDocs?: number;
}): FieldHealthScanPlan {
  const scope = params.scope;

  if (scope === 'SETTINGS_ONLY') {
    const singletonPaths = FIELD_HEALTH_SINGLETONS.map((s) => s.path);
    const estimatedReads = singletonPaths.length;
    return {
      scope,
      singletonPaths,
      collections: [],
      maxDocsPerRun: estimatedReads,
      perCollectionLimit: 0,
      estimatedReads,
      confirmationText: `Will read about ${estimatedReads} critical settings/counter documents (read-only dry run — 0 writes, 0 deletes).`,
    };
  }

  if (scope === 'ALL_CORE') {
    const maxDocsPerRun = Math.min(
      MAX_FIELD_HEALTH_SCAN_LIMIT,
      Math.max(16, Math.floor(Number(params.requestedMaxDocs ?? 64)))
    );
    const collections = [...FIELD_HEALTH_COLLECTIONS];
    const perCollectionLimit = Math.max(1, Math.floor(maxDocsPerRun / collections.length));
    const estimatedReads = Math.min(maxDocsPerRun, collections.length * perCollectionLimit);
    return {
      scope,
      singletonPaths: [],
      collections,
      maxDocsPerRun,
      perCollectionLimit,
      estimatedReads,
      confirmationText: `Will read about ${estimatedReads} sample documents across ${collections.length} collections (max ${maxDocsPerRun} reads, read-only dry run — 0 writes, 0 deletes).`,
    };
  }

  const perCollectionLimit = Math.min(
    MAX_SINGLE_COLLECTION_SCAN_LIMIT,
    Math.max(1, Math.floor(Number(params.requestedMaxDocs ?? 25)))
  );
  return {
    scope,
    singletonPaths: [],
    collections: [scope],
    maxDocsPerRun: perCollectionLimit,
    perCollectionLimit,
    estimatedReads: perCollectionLimit,
    confirmationText: `Will read up to ${perCollectionLimit} documents from "${scope}" (read-only dry run — 0 writes, 0 deletes).`,
  };
}

export function inspectSingletonFields(
  spec: SingletonSpec,
  exists: boolean,
  data: Record<string, any> | null
): DocHealthFinding | null {
  const [colName, docId] = spec.path.split('/');
  if (!exists || !data) {
    return {
      docPath: spec.path,
      collection: colName,
      docId,
      docLabel: spec.label,
      missingDoc: true,
      recoveryHint: spec.recoveryHint,
      issues: [
        {
          field: '(document missing)',
          severity: 'critical',
          reason: `Required config/counter document "${spec.path}" does not exist.`,
          canAutoFix: false,
        },
      ],
    };
  }

  const issues: FieldIssue[] = [];

  for (const field of spec.criticalFields) {
    if (isMissingValue(data[field])) {
      issues.push({
        field,
        severity: 'critical',
        reason: `Required by app logic or firestore.rules on ${spec.path}.`,
        canAutoFix: false,
      });
    }
  }

  if (spec.nestedRequired) {
    for (const [parentKey, childKeys] of Object.entries(spec.nestedRequired)) {
      const nested = data[parentKey];
      if (!nested || typeof nested !== 'object') continue;
      for (const child of childKeys) {
        if (isMissingValue(nested[child])) {
          issues.push({
            field: `${parentKey}.${child}`,
            severity: 'critical',
            reason: `Required nested setting inside ${spec.path}.${parentKey} (enforced by firestore.rules).`,
            canAutoFix: false,
          });
        }
      }
    }
  }

  if (spec.recommendedFields) {
    for (const field of spec.recommendedFields) {
      if (isMissingValue(data[field])) {
        issues.push({
          field,
          severity: 'query_index',
          reason: `Recommended field is missing on ${spec.path}.`,
          canAutoFix: false,
        });
      }
    }
  }

  if (issues.length === 0) return null;
  return {
    docPath: spec.path,
    collection: colName,
    docId,
    docLabel: spec.label,
    missingDoc: false,
    recoveryHint: spec.recoveryHint,
    issues,
  };
}

export function inspectCollectionDocFields(
  colName: FieldHealthCollection,
  docId: string,
  data: Record<string, any>
): DocHealthFinding | null {
  const issues: FieldIssue[] = [];

  const addCritical = (field: string, reason: string) => {
    issues.push({ field, severity: 'critical', reason, canAutoFix: false });
  };
  const addQuery = (field: string, reason: string) => {
    issues.push({ field, severity: 'query_index', reason, canAutoFix: false });
  };
  const addAutoFix = (field: string, suggestedValue: unknown, reason: string) => {
    issues.push({
      field,
      severity: 'auto_fixable',
      reason,
      suggestedValue,
      canAutoFix: true,
    });
  };

  switch (colName) {
    case 'users': {
      if (isMissingString(data.email)) addCritical('email', 'Required for login identity and permanent owner checks.');
      if (isMissingString(data.role)) addCritical('role', 'Required for permissions & firestore.rules RBAC.');
      if (isMissingValue(data.active)) {
        addAutoFix('active', true, 'Missing active flag; safe default is true (does not change role/status).');
      }
      if (isMissingString(data.status)) {
        addCritical('status', 'Required for approved/pending user state (never auto-approved).');
      }
      break;
    }

    case 'subBrands': {
      for (const f of ['id', 'name', 'shortCode', 'invoicePrefix', 'accentColor']) {
        if (isMissingString(data[f])) addCritical(f, `Required sub-brand field in blueprint & invoice numbering.`);
      }
      if (isMissingValue(data.active)) addCritical('active', 'Controls whether brand appears active in selectors.');
      if (isMissingValue(data.isSellingBrand)) addCritical('isSellingBrand', 'Determines whether brand can be used on sales/orders.');
      break;
    }

    case 'products': {
      if (isMissingString(data.name)) addCritical('name', 'Required for product display & search.');
      if (isMissingValue(data.archived)) {
        addAutoFix('archived', false, 'Missing archived field hides this product from where("archived","==",false) queries.');
      }
      if (isMissingString(data.stockStatus)) {
        const computedStatus = computeProductStockStatus(data);
        addAutoFix(
          'stockStatus',
          computedStatus,
          `Missing stockStatus breaks out-of-stock/low-stock queries; derived from stock as "${computedStatus}".`
        );
      }
      if (isMissingString(data.sku)) addQuery('sku', 'Missing SKU hides product from SKU prefix search.');
      break;
    }

    case 'orders': {
      if (isMissingValue(data.createdAt)) {
        addQuery('createdAt', 'Missing createdAt makes this order DISAPPEAR from orderBy("createdAt","desc") lists.');
      }
      if (isMissingString(data.status)) addCritical('status', 'Required for order workflow & courier settlement queries.');
      if (isMissingValue(data.totalAmount) && isMissingValue(data.total)) {
        addCritical('totalAmount', 'Order total amount is missing — financial record needs manual check.');
      }
      if (!Array.isArray(data.productIds)) {
        const derived = deriveProductIdsFromItems(data);
        if (derived) {
          addAutoFix(
            'productIds',
            derived,
            'Missing productIds breaks product-delete reference check; safely derived from items[].productId.'
          );
        } else {
          addQuery('productIds', 'Missing productIds array (no items[].productId found to derive from).');
        }
      }
      break;
    }

    case 'invoices': {
      if (isMissingValue(data.generatedAt)) {
        addQuery('generatedAt', 'Missing generatedAt makes this invoice DISAPPEAR from orderBy("generatedAt","desc") lists.');
      }
      if (isMissingString(data.invoiceNumber)) {
        addQuery('invoiceNumber', 'Missing invoiceNumber breaks invoice lookup & verification.');
      }
      if (!Array.isArray(data.productIds)) {
        const derived = deriveProductIdsFromItems(data);
        if (derived) {
          addAutoFix(
            'productIds',
            derived,
            'Missing productIds breaks product-delete reference check; safely derived from items[].productId.'
          );
        }
      }
      break;
    }

    case 'customers': {
      if (isMissingString(data.name)) addCritical('name', 'Customer display name is missing.');
      if (isMissingString(data.phone)) addQuery('phone', 'Customer phone is used for search & pre-order linking.');
      break;
    }

    case 'preOrders': {
      for (const f of ['preOrderNumber', 'subBrand', 'customerName', 'customerPhone', 'status']) {
        if (isMissingString(data[f])) addCritical(f, 'Required Pre-Order field.');
      }
      if (!Array.isArray(data.items)) addCritical('items', 'Pre-Order items array is missing.');
      if (isMissingValue(data.totalAmount)) addCritical('totalAmount', 'Pre-Order totalAmount is missing.');
      if (isMissingValue(data.createdAt)) {
        addQuery('createdAt', 'Missing createdAt makes this pre-order DISAPPEAR from default lists.');
      }
      break;
    }

    case 'stockLogs': {
      if (isMissingString(data.productId)) {
        addQuery('productId', 'Missing productId hides this log from Product Stock History.');
      }
      if (isMissingValue(data.timestamp)) {
        addQuery('timestamp', 'Missing timestamp makes this stock log DISAPPEAR from orderBy("timestamp","desc") queries.');
      }
      break;
    }

    case 'fin_accounts': {
      for (const f of [
        'id',
        'name',
        'type',
        'role',
        'openingBalance',
        'currentBalance',
        'active',
        'isSystemSeeded',
        'sortOrder',
        'createdAt',
        'updatedAt',
        'createdBy',
        'updatedBy',
      ]) {
        if (isMissingValue(data[f])) {
          addCritical(
            f,
            f === 'sortOrder'
              ? 'Required by firestore.rules AND orderBy("sortOrder","asc") — missing hides account!'
              : 'Required by firestore.rules on fin_accounts — future updates will fail!'
          );
        }
      }
      break;
    }

    case 'fin_ledger': {
      for (const f of [
        'id',
        'date',
        'type',
        'description',
        'lines',
        'totalDebit',
        'totalCredit',
        'accountIds',
        'isPreOpening',
        'isOpening',
        'source',
        'createdAt',
        'createdBy',
        'createdByName',
      ]) {
        if (isMissingValue(data[f])) {
          addCritical(
            f,
            f === 'date' || f === 'createdAt'
              ? 'Required by firestore.rules AND orderBy("date","desc") / orderBy("createdAt","desc")!'
              : 'Required immutable accounting ledger field (firestore.rules).'
          );
        }
      }
      break;
    }

    case 'fin_couriers': {
      for (const f of [
        'id',
        'name',
        'coverageNote',
        'deliveryType',
        'defaultSettlementAccountId',
        'active',
        'sortOrder',
        'createdAt',
        'updatedAt',
      ]) {
        if (isMissingValue(data[f])) {
          addCritical(f, 'Required by firestore.rules on fin_couriers (sortOrder also needed for list query).');
        }
      }
      break;
    }

    case 'fin_categories': {
      for (const f of ['id', 'name', 'group', 'coaCode', 'active', 'isDefault', 'sortOrder', 'createdAt', 'updatedAt']) {
        if (isMissingValue(data[f])) {
          addCritical(f, 'Required by firestore.rules on fin_categories (sortOrder also needed for list query).');
        }
      }
      break;
    }

    case 'fin_receivables': {
      for (const f of [
        'id',
        'type',
        'personName',
        'description',
        'amount',
        'status',
        'isOpening',
        'date',
        'createdAt',
        'updatedAt',
        'createdBy',
      ]) {
        if (isMissingValue(data[f])) {
          addCritical(f, 'Required by firestore.rules on fin_receivables.');
        }
      }
      break;
    }

    case 'hr_staff': {
      const hrCritical = [
        'hrId',
        'fullName',
        'phone',
        'joiningDate',
        'contractStartDate',
        'contractEndDate',
        'contractMonths',
        'status',
        'createdAt',
        'updatedAt',
      ];
      let hasHrCriticalMissing = false;
      for (const f of hrCritical) {
        if (isMissingValue(data[f])) {
          hasHrCriticalMissing = true;
          addCritical(
            f,
            f === 'hrId'
              ? 'Required by firestore.rules AND orderBy("hrId","asc") — missing hides HR profile!'
              : 'Required by firestore.rules on hr_staff — future updates will fail!'
          );
        }
      }
      if (!Array.isArray(data.reviewIndex)) {
        if (!hasHrCriticalMissing) {
          addAutoFix(
            'reviewIndex',
            [],
            'Missing reviewIndex array (Part 2 dashboard ratings); safe default is empty array [].'
          );
        } else {
          addQuery(
            'reviewIndex',
            'Missing reviewIndex array — restore required HR fields first before patching reviewIndex.'
          );
        }
      }
      break;
    }

    case 'productColors':
    case 'productModels': {
      if (isMissingString(data.name)) {
        addCritical('name', `Required ${colName} name field (color hex is permanently removed and NOT needed).`);
      }
      break;
    }
  }

  if (issues.length === 0) return null;

  return {
    docPath: `${colName}/${docId}`,
    collection: colName,
    docId,
    docLabel: getDocLabel(colName, docId, data),
    missingDoc: false,
    issues,
  };
}

export async function scanFirestoreFieldHealth(
  plan: FieldHealthScanPlan,
  actor: UserProfile | null | undefined
): Promise<FieldHealthScanReport> {
  assertSuperAdminActor(actor);

  const adapter = getAdapter();
  const findings: DocHealthFinding[] = [];
  const collectionBreakdown: Record<string, { scanned: number; affected: number }> = {};
  let scannedDocs = 0;
  let missingSingletons = 0;

  if (plan.singletonPaths.length > 0) {
    const specByPath = new Map(FIELD_HEALTH_SINGLETONS.map((s) => [s.path, s]));
    for (const docPath of plan.singletonPaths) {
      const spec = specByPath.get(docPath);
      if (!spec) continue;
      scannedDocs += 1;
      const res = await adapter.readSingleton(docPath);
      const finding = inspectSingletonFields(spec, res.exists, res.data);
      const key = 'settings & singletons';
      if (!collectionBreakdown[key]) collectionBreakdown[key] = { scanned: 0, affected: 0 };
      collectionBreakdown[key].scanned += 1;
      if (finding) {
        if (finding.missingDoc) missingSingletons += 1;
        collectionBreakdown[key].affected += 1;
        findings.push(finding);
      }
    }
  }

  for (const colName of plan.collections) {
    if (scannedDocs >= plan.maxDocsPerRun) break;
    const remaining = plan.maxDocsPerRun - scannedDocs;
    const limitForCol = Math.min(plan.perCollectionLimit, remaining);
    if (limitForCol <= 0) break;

    const docs = await adapter.readCollectionSample(colName, limitForCol);
    collectionBreakdown[colName] = { scanned: docs.length, affected: 0 };
    scannedDocs += docs.length;

    for (const item of docs) {
      const finding = inspectCollectionDocFields(colName, item.id, item.data);
      if (finding) {
        collectionBreakdown[colName].affected += 1;
        findings.push(finding);
      }
    }
  }

  let criticalCount = 0;
  let queryIndexCount = 0;
  let autoFixableCount = 0;

  for (const f of findings) {
    for (const iss of f.issues) {
      if (iss.severity === 'critical') criticalCount += 1;
      else if (iss.severity === 'query_index') queryIndexCount += 1;
      else if (iss.severity === 'auto_fixable') autoFixableCount += 1;
    }
  }

  return {
    scannedAt: Date.now(),
    scope: plan.scope,
    scannedDocs,
    missingSingletons,
    affectedDocs: findings.length,
    criticalCount,
    queryIndexCount,
    autoFixableCount,
    collectionBreakdown,
    findings,
  };
}

/**
 * Applies ONLY safe, non-financial, non-security-weakening auto-fixes
 * discovered during a dry-run scan. Never modifies balances, ledger debit/credit,
 * user roles, approval status, or existing field values.
 */
export async function applySafeFieldFixes(
  findings: DocHealthFinding[],
  actor: UserProfile | null | undefined
): Promise<FieldHealthFixResult> {
  assertSuperAdminActor(actor);

  const adapter = getAdapter();
  const candidates = findings
    .filter((f) => !f.missingDoc && f.issues.some((i) => i.canAutoFix && i.suggestedValue !== undefined))
    .slice(0, MAX_FIELD_HEALTH_SCAN_LIMIT);

  let fixedDocs = 0;
  let fixedFields = 0;
  let skippedDocs = 0;
  const errors: string[] = [];

  for (const item of candidates) {
    // Safety guard: never patch hr_staff.reviewIndex if a required HR field is missing
    if (
      item.collection === 'hr_staff' &&
      item.issues.some((i) => i.severity === 'critical')
    ) {
      skippedDocs += 1;
      continue;
    }

    const patch: Record<string, any> = {};
    for (const iss of item.issues) {
      if (!iss.canAutoFix || iss.suggestedValue === undefined) continue;
      // Extra allowlist guard — financial or auth-escalation fields can never be patched here
      const allowedKey =
        (item.collection === 'users' && iss.field === 'active') ||
        (item.collection === 'products' && (iss.field === 'archived' || iss.field === 'stockStatus')) ||
        ((item.collection === 'orders' || item.collection === 'invoices') && iss.field === 'productIds') ||
        (item.collection === 'hr_staff' && iss.field === 'reviewIndex');

      if (!allowedKey) continue;
      patch[iss.field] = iss.suggestedValue;
    }

    const keys = Object.keys(patch);
    if (keys.length === 0) {
      skippedDocs += 1;
      continue;
    }

    try {
      await adapter.patchDocument(item.collection, item.docId, patch);
      fixedDocs += 1;
      fixedFields += keys.length;
    } catch (err: any) {
      errors.push(`${item.docPath}: ${err?.message || 'Patch failed'}`);
    }
  }

  return { fixedDocs, fixedFields, skippedDocs, errors };
}
