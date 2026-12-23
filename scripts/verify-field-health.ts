import assert from 'node:assert/strict';
import {
  FIELD_HEALTH_SINGLETONS,
  MAX_FIELD_HEALTH_SCAN_LIMIT,
  applySafeFieldFixes,
  estimateFieldHealthScanPlan,
  inspectCollectionDocFields,
  inspectSingletonFields,
  scanFirestoreFieldHealth,
  setFieldHealthTestAdapter,
} from '../src/firebase/fieldHealthScanner';
import type { UserProfile } from '../src/types';

const superAdmin: UserProfile = {
  id: 'sa_1',
  name: 'Super Admin',
  email: 'skyautomationtech@gmail.com',
  role: 'superadmin',
  active: true,
} as UserProfile;

const regularAdmin: UserProfile = {
  id: 'adm_1',
  name: 'Admin User',
  email: 'admin@example.com',
  role: 'admin',
  active: true,
} as UserProfile;

async function run() {
  // 1. Read budget bounds
  const settingsPlan = estimateFieldHealthScanPlan({ scope: 'SETTINGS_ONLY' });
  assert.equal(settingsPlan.estimatedReads, FIELD_HEALTH_SINGLETONS.length);
  assert.equal(settingsPlan.collections.length, 0);

  const allCorePlan = estimateFieldHealthScanPlan({ scope: 'ALL_CORE', requestedMaxDocs: 999 });
  assert.ok(allCorePlan.maxDocsPerRun <= MAX_FIELD_HEALTH_SCAN_LIMIT);
  assert.ok(allCorePlan.estimatedReads <= MAX_FIELD_HEALTH_SCAN_LIMIT);

  const singlePlan = estimateFieldHealthScanPlan({ scope: 'products', requestedMaxDocs: 999 });
  assert.equal(singlePlan.estimatedReads, 50);

  // 2. Singleton inspection
  const finSettingsSpec = FIELD_HEALTH_SINGLETONS.find((s) => s.path === 'fin_settings/config')!;
  const missingNested = inspectSingletonFields(finSettingsSpec, true, {
    id: 'config',
    numberFormat: 'BD',
    autoPosting: { salesPayments: true, advances: true }, // missing courierSettlement & supplierPayments
    openingConfirmed: true,
    openingDate: '2026-01-01',
    updatedAt: 1000,
  });
  assert.ok(missingNested);
  assert.ok(missingNested.issues.some((i) => i.field === 'autoPosting.courierSettlement' && i.severity === 'critical'));
  assert.ok(missingNested.issues.every((i) => !i.canAutoFix));

  const missingDoc = inspectSingletonFields(finSettingsSpec, false, null);
  assert.ok(missingDoc?.missingDoc);

  // 3. Collection doc inspection & safe auto-fix rules
  const productFinding = inspectCollectionDocFields('products', 'p1', {
    name: 'Test Motor',
    quantity: 3,
    reorderLevel: 5,
    // missing archived, stockStatus, sku
  });
  assert.ok(productFinding);
  assert.ok(productFinding.issues.some((i) => i.field === 'archived' && i.suggestedValue === false && i.canAutoFix));
  assert.ok(productFinding.issues.some((i) => i.field === 'stockStatus' && i.suggestedValue === 'low_stock' && i.canAutoFix));
  assert.ok(productFinding.issues.some((i) => i.field === 'sku' && i.severity === 'query_index' && !i.canAutoFix));

  const orderFinding = inspectCollectionDocFields('orders', 'o1', {
    status: 'Confirmed',
    totalAmount: 500,
    items: [{ productId: 'p1' }, { productId: 'p2' }, { productId: 'p1' }],
    // missing createdAt (query breaking) & productIds (auto-fixable)
  });
  assert.ok(orderFinding);
  assert.ok(orderFinding.issues.some((i) => i.field === 'createdAt' && i.severity === 'query_index' && !i.canAutoFix));
  assert.deepEqual(
    orderFinding.issues.find((i) => i.field === 'productIds')?.suggestedValue,
    ['p1', 'p2']
  );

  // Financial docs must NEVER be auto-fixed
  const finAccFinding = inspectCollectionDocFields('fin_accounts', 'city_bank', {
    id: 'city_bank',
    name: 'City Bank',
    // missing currentBalance, openingBalance, sortOrder, etc.
  });
  assert.ok(finAccFinding);
  assert.ok(finAccFinding.issues.every((i) => !i.canAutoFix && i.severity === 'critical'));

  // Color hex removal check: productColors only needs name
  assert.equal(inspectCollectionDocFields('productColors', 'c1', { name: 'Red' }), null);

  // HR staff missing critical field must NOT auto-fix reviewIndex
  const hrBroken = inspectCollectionDocFields('hr_staff', 'hr1', { fullName: 'Broken HR' });
  assert.ok(hrBroken);
  assert.equal(hrBroken.issues.find((i) => i.field === 'reviewIndex')?.canAutoFix, false);

  // HR staff intact except reviewIndex CAN auto-fix []
  const hrMissingIndex = inspectCollectionDocFields('hr_staff', 'hr2', {
    hrId: 'HR-0002',
    fullName: 'Valid HR',
    phone: '01700000000',
    joiningDate: '2026-01-01',
    contractStartDate: '2026-01-01',
    contractEndDate: '2027-01-01',
    contractMonths: 12,
    status: 'Active',
    createdAt: 1000,
    updatedAt: 1000,
  });
  assert.ok(hrMissingIndex);
  assert.deepEqual(hrMissingIndex.issues.find((i) => i.field === 'reviewIndex')?.suggestedValue, []);
  assert.equal(hrMissingIndex.issues.find((i) => i.field === 'reviewIndex')?.canAutoFix, true);

  // 4. Mocked end-to-end scan & fix + RBAC check
  const patches: Array<{ colName: string; docId: string; patch: Record<string, any> }> = [];
  setFieldHealthTestAdapter({
    async readSingleton() {
      return { exists: true, data: {} };
    },
    async readCollectionSample(colName) {
      if (colName === 'products') {
        return [{ id: 'p_1', data: { name: 'Sensor', quantity: 0 } }];
      }
      if (colName === 'fin_accounts') {
        return [{ id: 'bank_1', data: { id: 'bank_1', name: 'Bank' } }];
      }
      return [];
    },
    async patchDocument(colName, docId, patch) {
      patches.push({ colName, docId, patch });
    },
  });

  await assert.rejects(() => scanFirestoreFieldHealth(allCorePlan, regularAdmin), /Only Super Admin/);
  const report = await scanFirestoreFieldHealth(allCorePlan, superAdmin);
  assert.equal(report.scannedDocs, 2);
  assert.equal(report.autoFixableCount, 2); // products.archived + products.stockStatus
  assert.ok(report.criticalCount > 0); // fin_accounts missing required fields

  await assert.rejects(() => applySafeFieldFixes(report.findings, regularAdmin), /Only Super Admin/);
  const fixRes = await applySafeFieldFixes(report.findings, superAdmin);
  assert.equal(fixRes.fixedDocs, 1);
  assert.equal(fixRes.fixedFields, 2);
  assert.deepEqual(patches, [
    {
      colName: 'products',
      docId: 'p_1',
      patch: { archived: false, stockStatus: 'out_of_stock' },
    },
  ]);

  setFieldHealthTestAdapter(null);
  console.log('verify-field-health: ALL CHECKS PASSED');
}

run().catch((err) => {
  console.error('verify-field-health FAILED:', err);
  process.exit(1);
});
