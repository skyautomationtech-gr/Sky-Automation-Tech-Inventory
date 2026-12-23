import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Polyfill browser localStorage for offline Node tests
const memStorage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
  setItem: (k: string, v: string) => {
    memStorage.set(k, String(v));
  },
  removeItem: (k: string) => {
    memStorage.delete(k);
  },
  clear: () => {
    memStorage.clear();
  },
};

import {
  BACKUP_LOCAL_STORAGE_KEY,
  BACKUP_VALIDITY_MS,
  PREORDER_SUBCOLLECTIONS,
  RESET_COLLECTION_SPECS,
  getLastBackupMeta,
  isBackupValidForPartB,
  saveBackupCompletionMeta,
} from '../src/firebase/businessResetSchema';
import {
  formatResetPreviewReport,
  runBusinessDataBackup,
  runBusinessResetPreview,
  setBusinessResetTestAdapter,
} from '../src/firebase/businessResetTool';
import type { UserProfile } from '../src/types';

const superAdmin: UserProfile = {
  id: 'owner_1',
  name: 'Owner',
  email: 'skyautomationtech@gmail.com',
  role: 'superadmin',
  active: true,
} as UserProfile;

const regularAdmin: UserProfile = {
  id: 'adm_1',
  name: 'Admin',
  email: 'admin@example.com',
  role: 'admin',
  active: true,
} as UserProfile;

async function run() {
  memStorage.clear();

  // 1. Static ZERO-WRITE / ZERO-DELETE audit on Part A files
  const toolSrc = fs.readFileSync(path.resolve('src/firebase/businessResetTool.ts'), 'utf8');
  const schemaSrc = fs.readFileSync(path.resolve('src/firebase/businessResetSchema.ts'), 'utf8');
  const forbiddenWriteTokens = /\b(setDoc|updateDoc|addDoc|deleteDoc|writeBatch|runTransaction|deleteField)\s*\(/;
  assert.ok(!forbiddenWriteTokens.test(toolSrc), 'businessResetTool.ts must NEVER call any write or delete API');
  assert.ok(!forbiddenWriteTokens.test(schemaSrc), 'businessResetSchema.ts must NEVER call any write or delete API');

  // Verify permanent firestore.rules was NOT altered to allow deletes on immutable collections
  const rulesText = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.ok(rulesText.includes('allow list: if false;'), 'publicTracking allow list: if false must stay intact in Part A');
  assert.ok(rulesText.includes('match /fin_ledger/{entryId}'));
  assert.ok(rulesText.includes('allow update, delete: if false;'));

  // Verify docs/RESET_BUSINESS_DATA.md exists and documents temporary rule changes
  const docText = fs.readFileSync(path.resolve('docs/RESET_BUSINESS_DATA.md'), 'utf8');
  assert.ok(docText.includes('firestore.rules.reset-window.txt') && docText.includes('18,000'));
  assert.ok(docText.includes('hr_counters'));

  // Verify CompanySettingsView hides Danger Zone from non-Super Admin
  const settingsViewSrc = fs.readFileSync(path.resolve('src/components/CompanySettingsView.tsx'), 'utf8');
  assert.ok(settingsViewSrc.includes("id: 'danger'") && settingsViewSrc.includes('DangerZoneResetPanel'));

  // 2. Build offline mocked Firestore dataset
  const mockCollections: Record<string, Array<{ id: string; data: Record<string, any> }>> = {
    users: [
      { id: 'owner_1', data: { email: 'skyautomationtech@gmail.com', role: 'superadmin', active: true } },
      { id: 'pending_u', data: { email: 'new@example.com', role: 'staff', status: 'pending' } },
    ],
    products: [
      { id: 'p_keep_1', data: { name: 'Pending Servo Motor', sku: 'SRV-901', status: 'pending_review', imageUrl: 'https://ik.imagekit.io/demo/p1.webp' } },
      { id: 'p_keep_2', data: { name: 'Pending Relay Board', sku: 'RLY-220', status: 'pending_review' } },
      { id: 'p_del_1', data: { name: 'Approved PLC', sku: 'PLC-100', status: 'approved', archived: false } },
      { id: 'p_del_2', data: { name: 'Archived Cable', sku: 'CBL-010', status: 'approved', archived: true } },
      { id: 'p_del_3', data: { name: 'Out of Stock Switch', sku: 'SW-50', status: 'approved', stockStatus: 'out_of_stock' } },
    ],
    orders: [
      { id: 'ord_1', data: { orderNumber: 'ORD-1', totalAmount: 1500, createdAt: 1000 } },
      { id: 'ord_2', data: { orderNumber: 'ORD-2', totalAmount: 2500, createdAt: 2000 } },
    ],
    invoices: [{ id: 'inv_1', data: { invoiceNumber: 'INV-1', generatedAt: 1000 } }],
    customers: [{ id: 'c_1', data: { name: 'Rahim', phone: '01700000001' } }],
    suppliers: [{ id: 's_1', data: { name: 'Shenzhen Co' } }],
    preOrders: [{ id: 'po_1', data: { preOrderNumber: 'PO-001', totalAmount: 5000, status: 'Pending' } }],
    stockLogs: [{ id: 'sl_1', data: { productId: 'p_del_1', timestamp: 1000 } }],
    fin_accounts: [{ id: 'city_bank', data: { id: 'city_bank', name: 'City Bank', currentBalance: 12000 } }],
    fin_ledger: [{ id: 'fl_1', data: { id: 'fl_1', date: '2026-12-20', description: 'Sale', totalDebit: 1500, totalCredit: 1500 } }],
    hr_staff: [{ id: 'hr_1', data: { hrId: 'HR-0001', fullName: 'Ayesha' } }],
    hr_counters: [{ id: 'main', data: { nextNumber: 2 } }],
    categories: [{ id: 'cat_1', data: { name: 'PLC' } }],
    brands: [{ id: 'br_1', data: { name: 'Delta' } }],
    productColors: [{ id: 'col_1', data: { name: 'Red' } }],
    productModels: [{ id: 'mod_1', data: { name: 'DVP-14SS2' } }],
    subBrands: [{ id: 'GZ', data: { id: 'GZ', name: 'GearZone' } }],
    settings: [
      { id: 'company', data: { companyName: 'Sky Automation Tech' } },
      { id: 'rolePermissions', data: { admin: { hrView: true } } },
      { id: 'invoiceCounters', data: { nextNumber: 45 } },
    ],
    fin_settings: [{ id: 'config', data: { id: 'config', openingConfirmed: true } }],
    // Unclassified doc for decision test
    expenses: [{ id: 'exp_1', data: { amount: 500 } }],
  };

  const mockSubcollections: Record<string, Array<{ id: string; data: Record<string, any> }>> = {
    'preOrders/po_1/payments': [{ id: 'pay_1', data: { amount: 1000, method: 'Bank' } }],
    'preOrders/po_1/statusHistory': [{ id: 'sh_1', data: { status: 'Pending' } }],
    'preOrders/po_1/private': [{ id: 'cost', data: { supplierUnitCost: 3000 } }],
    'preOrders/po_1/receipts': [{ id: 'rc_1', data: { url: 'https://ik.imagekit.io/demo/r.webp' } }],
    'preOrders/po_1/shipment': [{ id: 'shp_1', data: { trackingNo: 'TRK-1' } }],
    'preOrders/po_1/shipmentDocs': [{ id: 'sd_1', data: { title: 'BL' } }],
    'preOrders/po_1/shipmentEvents': [{ id: 'se_1', data: { event: 'Departed' } }],
    'hr_staff/hr_1/reviews': [{ id: 'rev_1', data: { rating: 5, goodPoints: 'Great' } }],
    'users/owner_1/loginHistory': [{ id: 'lh_1', data: { at: 1000 } }],
    'users/owner_1/private': [{ id: 'employment', data: { joined: '2025-01-01' } }],
  };

  setBusinessResetTestAdapter(
    {
      async getSingletonExists(colName, docId) {
        const hit = (mockCollections[colName] || []).find((d) => d.id === docId);
        return { exists: Boolean(hit), data: hit ? hit.data : null };
      },
      async countCollection(colName) {
        if (colName === 'publicTracking') {
          const err: any = new Error('Missing or insufficient permissions.');
          err.code = 'permission-denied';
          throw err;
        }
        return (mockCollections[colName] || []).length;
      },
      async countCollectionWhereEq(colName, field, value) {
        return (mockCollections[colName] || []).filter((d) => d.data[field] === value).length;
      },
      async countCollectionGroup(subName) {
        let sum = 0;
        for (const [k, docs] of Object.entries(mockSubcollections)) {
          if (k.endsWith(`/${subName}`)) sum += docs.length;
        }
        return sum;
      },
      async countSubcollection(parentCol, parentId, subName) {
        return (mockSubcollections[`${parentCol}/${parentId}/${subName}`] || []).length;
      },
      async fetchPendingReviewProducts(limitCount) {
        return (mockCollections.products || [])
          .filter((d) => d.data.status === 'pending_review')
          .slice(0, limitCount)
          .map((d) => ({
            id: d.id,
            name: d.data.name,
            sku: d.data.sku,
            status: d.data.status,
          }));
      },
      async fetchCollectionPage({ colName, pageSize, cursor }) {
        const all = mockCollections[colName] || [];
        const start = typeof cursor === 'number' ? cursor : 0;
        const slice = all.slice(start, start + pageSize);
        const nextIdx = start + slice.length;
        return {
          docs: slice,
          cursor: nextIdx < all.length ? nextIdx : null,
          hasMore: nextIdx < all.length,
        };
      },
      async fetchSubcollectionPage({ parentCol, parentId, subName, pageSize, cursor }) {
        const all = mockSubcollections[`${parentCol}/${parentId}/${subName}`] || [];
        const start = typeof cursor === 'number' ? cursor : 0;
        const slice = all.slice(start, start + pageSize);
        const nextIdx = start + slice.length;
        return {
          docs: slice,
          cursor: nextIdx < all.length ? nextIdx : null,
          hasMore: nextIdx < all.length,
        };
      },
    },
    { paceMs: 0 }
  );

  // 3. RBAC check
  await assert.rejects(() => runBusinessResetPreview(regularAdmin), /Only the owner \/ Super Admin/);
  await assert.rejects(() => runBusinessDataBackup(regularAdmin), /Only the owner \/ Super Admin/);

  // 4. Dry-run preview accuracy checks
  const preview = await runBusinessResetPreview(superAdmin);
  const productsRow = preview.rows.find((r) => r.id === 'products')!;
  assert.equal(productsRow.totalCount, 5);
  assert.equal(productsRow.willKeep, 2, 'Must keep both pending_review products');
  assert.equal(productsRow.willDelete, 3, 'Must mark the 3 non-pending products for delete');
  assert.equal(preview.pendingReviewTotalCount, 2);
  assert.equal(preview.pendingReviewProducts.length, 2);
  assert.ok(preview.pendingReviewProducts.some((p) => p.sku === 'SRV-901'));
  assert.ok(preview.pendingReviewProducts.some((p) => p.sku === 'RLY-220'));

  // publicTracking gracefully flagged blocked_by_rules
  const trackingRow = preview.rows.find((r) => r.id === 'publicTracking')!;
  assert.equal(trackingRow.status, 'blocked_by_rules');
  assert.ok(preview.blockedCollections.includes('publicTracking'));

  // Final confirmed scope: no unclassified collections remain; expenses is DELETE, hr_counters is RESET
  assert.equal(preview.unclassifiedRows.length, 0);
  assert.equal(preview.totalUnclassifiedDocs, 0);
  const expRow = preview.rows.find((r) => r.id === 'expenses')!;
  assert.equal(expRow.category, 'delete');
  assert.equal(expRow.willDelete, 1);

  const hrCounterRow = preview.rows.find((r) => r.id === 'hr_counters')!;
  assert.equal(hrCounterRow.category, 'reset');
  assert.equal(hrCounterRow.willReset, 1);

  // Spark days estimate & totals (orders:2 + invoices:1 + customers:1 + suppliers:1 + preOrders:1 + payments CG:1 + stockLogs:1 + hr_staff:1 + products_del:3 + fin_ledger:1 + expenses:1 = 14)
  assert.equal(preview.totalWillDelete, 14);
  assert.equal(preview.estimatedSparkDays, 1);
  assert.equal(preview.totalWillReset, 4); // fin_accounts + fin_settings + invoiceCounters + hr_counters

  // Copyable report text check
  const reportText = formatResetPreviewReport(preview);
  assert.ok(reportText.includes('Pending Approval Products (KEPT):'));
  assert.ok(reportText.includes('SRV-901'));
  assert.ok(reportText.includes('publicTracking'));

  // 5. Backup check: JSON per collection + subcollections + CSV/XLSX + manifest + 24h localStorage metadata ONLY
  assert.equal(isBackupValidForPartB().valid, false);
  const backup = await runBusinessDataBackup(superAdmin, { autoDownload: false, paceMs: 0 });
  assert.equal(backup.cancelled, false);
  assert.equal(backup.truncated, false);
  assert.equal(backup.pendingReviewCount, 2);

  // Verify ALL 7 preOrders subcollections are exported inside backup JSON
  const preOrdersJsonFile = backup.files.find((f) => f.collectionId === 'preOrders' && f.format === 'json')!;
  assert.ok(preOrdersJsonFile);
  const parsedPreOrders = JSON.parse(preOrdersJsonFile.content as string);
  for (const sub of PREORDER_SUBCOLLECTIONS) {
    assert.equal(
      parsedPreOrders.records[0].subcollections[sub].length,
      1,
      `Missing preOrders subcollection "${sub}" in backup`
    );
  }

  // Verify hr_staff/reviews subcollection exported
  const hrJsonFile = backup.files.find((f) => f.collectionId === 'hr_staff' && f.format === 'json')!;
  const parsedHr = JSON.parse(hrJsonFile.content as string);
  assert.equal(parsedHr.records[0].subcollections.reviews.length, 1);

  // Verify CSV and XLSX exist for all 6 required collections
  for (const col of ['orders', 'invoices', 'customers', 'suppliers', 'products', 'fin_ledger']) {
    assert.ok(backup.files.some((f) => f.collectionId === col && f.format === 'csv'), `Missing CSV for ${col}`);
    assert.ok(backup.files.some((f) => f.collectionId === col && f.format === 'xlsx'), `Missing XLSX for ${col}`);
  }

  // Verify manifest file exists and has counts
  const manifestFile = backup.files.find((f) => f.format === 'manifest')!;
  assert.ok(manifestFile);
  assert.equal(backup.manifest.subcollectionCounts['preOrders/payments'], 1);
  assert.equal(backup.manifest.subcollectionCounts['preOrders/private'], 1);
  assert.equal(backup.manifest.pendingReviewProductsKept, 2);

  // Verify localStorage stores ONLY timestamp & counts (zero doc contents!)
  const rawStored = localStorage.getItem(BACKUP_LOCAL_STORAGE_KEY)!;
  assert.ok(rawStored);
  assert.ok(!rawStored.includes('Pending Servo Motor'), 'localStorage must NEVER store document contents');
  assert.ok(isBackupValidForPartB(backup.completedAt + 1000).valid);
  assert.equal(isBackupValidForPartB(backup.completedAt + BACKUP_VALIDITY_MS + 1000).valid, false);

  // Sanity check that every RESET_COLLECTION_SPECS entry has unique id
  const ids = new Set(RESET_COLLECTION_SPECS.map((s) => s.id));
  assert.equal(ids.size, RESET_COLLECTION_SPECS.length);

  setBusinessResetTestAdapter(null);
  console.log('verify-business-reset-parta: ALL CHECKS PASSED');
}

run().catch((err) => {
  console.error('verify-business-reset-parta FAILED:', err);
  process.exit(1);
});
