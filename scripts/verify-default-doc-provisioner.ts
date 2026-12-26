import assert from 'node:assert/strict';
import {
  PROVISIONABLE_DEFAULT_DOC_SPECS,
  createMissingDefaultDocs,
  planMissingDefaultDocs,
  setDefaultDocProvisionerTestAdapter,
  type DefaultDocProvisionerAdapter,
} from '../src/firebase/defaultDocProvisioner';
import type { UserProfile } from '../src/types';

function makeUser(overrides: Partial<UserProfile>): UserProfile {
  return {
    id: 'u1',
    name: 'Test User',
    email: 'test@example.com',
    role: 'staff',
    active: true,
    status: 'approved',
    createdAt: Date.now(),
    ...overrides,
  } as UserProfile;
}

async function runTests() {
  const superAdmin = makeUser({ id: 'sa1', role: 'superadmin', email: 'skyautomationtech@gmail.com' });
  const admin = makeUser({ id: 'ad1', role: 'admin' });
  const staff = makeUser({ id: 'st1', role: 'staff' });

  console.log('1) Verify zero Finance documents are in provisionable specs...');
  for (const spec of PROVISIONABLE_DEFAULT_DOC_SPECS) {
    assert.ok(!spec.path.startsWith('fin_'), `Finance path ${spec.path} must NEVER be provisioned!`);
  }
  console.log(`   PASS: ${PROVISIONABLE_DEFAULT_DOC_SPECS.length} safe non-financial specs only.`);

  console.log('2) Super Admin role guard check...');
  for (const [label, actor] of [
    ['null', null],
    ['staff', staff],
    ['admin', admin],
  ] as const) {
    await assert.rejects(() => planMissingDefaultDocs(actor), /Super Admin|লগইন/, `${label} must be blocked from plan`);
    await assert.rejects(
      () => createMissingDefaultDocs(['settings/rolePermissions'], actor),
      /Super Admin|লগইন/,
      `${label} must be blocked from apply`
    );
  }
  console.log('   PASS: Only Super Admin can preview or create missing default docs.');

  console.log('3) Never-overwrite + counter max-suffix calculation + idempotency test...');
  const store = new Map<string, Record<string, any>>([
    ['settings/customerCounter', { count: 42, sentinel: 'KEEP_ME' }], // existing doc MUST NOT be overwritten
  ]);
  const cols: Record<string, Array<{ id: string; data: Record<string, any> }>> = {
    customers: [{ id: 'c1', data: { customerId: 'CUS-0099' } }],
    suppliers: [
      { id: 's1', data: { supplierCode: 'SUP-0003' } },
      { id: 's2', data: { supplierCode: 'SUP-0012' } },
    ],
    preOrders: [{ id: 'po1', data: { preOrderNumber: 'PO-0007' } }],
    invoices: [
      { id: 'inv1', data: { invoiceNumber: 'GZ-2026-0015' } },
      { id: 'inv2', data: { invoiceNumber: 'RTX-2026-0004' } },
    ],
    hr_staff: [], // empty -> hr_counters/main must start at nextNumber: 1
  };
  const writeLog: string[] = [];

  const adapter: DefaultDocProvisionerAdapter = {
    async docExists(docPath) {
      return store.has(docPath);
    },
    async listDocs(colName, maxLimit) {
      return (cols[colName] || []).slice(0, maxLimit);
    },
    async createIfNotExistsInTxn(docPath, payload) {
      if (store.has(docPath)) return 'skipped_exists';
      store.set(docPath, payload);
      writeLog.push(docPath);
      return 'created';
    },
  };

  setDefaultDocProvisionerTestAdapter(adapter);

  const plan1 = await planMissingDefaultDocs(superAdmin);
  assert.equal(plan1.existingItems.length, 1);
  assert.equal(plan1.existingItems[0].path, 'settings/customerCounter');
  assert.equal(plan1.missingItems.length, PROVISIONABLE_DEFAULT_DOC_SPECS.length - 1);
  assert.equal(plan1.plannedWrites, 6);

  // Run apply including the already-existing customerCounter to verify NEVER overwrite
  const res1 = await createMissingDefaultDocs(
    PROVISIONABLE_DEFAULT_DOC_SPECS.map((s) => s.path),
    superAdmin
  );
  assert.equal(res1.createdCount, 6);
  assert.equal(res1.skippedCount, 1);
  assert.equal(res1.errorCount, 0);

  // Existing doc MUST be completely untouched
  assert.deepEqual(store.get('settings/customerCounter'), { count: 42, sentinel: 'KEEP_ME' });

  // Newly created counters must match max existing suffixes (or 1 for empty hr_staff)
  assert.deepEqual(store.get('settings/supplierCounter'), { count: 12 });
  assert.equal(store.get('settings/preOrderCounter')?.count, 7);
  assert.deepEqual(store.get('settings/invoiceCounters'), {
    satCounter: 0,
    gzCounter: 15,
    rtxCounter: 4,
    satCounterRetired: true,
    countersByBrand: { GZ: 15, RTX: 4 },
  });
  assert.equal(store.get('hr_counters/main')?.nextNumber, 1);
  assert.ok(store.get('settings/rolePermissions')?.admin, 'rolePermissions must have default admin map');
  assert.ok(store.get('settings/preOrderSettings')?.messageTemplates, 'preOrderSettings must have default templates');

  // Idempotency: second run creates 0 docs and skips all 7
  const writeCountAfterFirst = writeLog.length;
  const res2 = await createMissingDefaultDocs(
    PROVISIONABLE_DEFAULT_DOC_SPECS.map((s) => s.path),
    superAdmin
  );
  assert.equal(res2.createdCount, 0);
  assert.equal(res2.skippedCount, 7);
  assert.equal(res2.errorCount, 0);
  assert.equal(writeLog.length, writeCountAfterFirst, 'Second run must perform 0 writes');

  // Check plan after provisioning shows 0 missing
  const plan2 = await planMissingDefaultDocs(superAdmin);
  assert.equal(plan2.plannedWrites, 0);
  assert.equal(plan2.missingItems.length, 0);

  setDefaultDocProvisionerTestAdapter(null);
  console.log('   PASS: Existing docs preserved, counters seeded from max suffix (HR=1), idempotent second run = 0 writes.');
  console.log('ALL DEFAULT DOC PROVISIONER MOCKED TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
