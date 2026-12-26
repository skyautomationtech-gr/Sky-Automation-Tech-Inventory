import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DATA_HEALTH_ESTIMATED_MAX_READS,
  MAX_DATA_HEALTH_TOTAL_READS,
  buildDataHealthJsonString,
  runDataHealthCheck,
  setDataHealthTestAdapter,
  type DataHealthAdapter,
} from '../src/firebase/dataHealthCheck';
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
  console.log('1) Static read-only, zero-listener & removed scanner check...');
  const srcCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src/firebase/dataHealthCheck.ts'),
    'utf8'
  );
  const importBlockMatch = srcCode.match(/import\s+\{[\s\S]*?\}\s+from\s+'\.\/meteredFirestore';/);
  assert.ok(importBlockMatch, 'Expected meteredFirestore import block');
  for (const forbidden of ['setDoc', 'updateDoc', 'deleteDoc', 'addDoc', 'writeBatch', 'runTransaction', 'onSnapshot']) {
    assert.ok(
      !importBlockMatch[0].includes(forbidden),
      `dataHealthCheck.ts MUST NOT import ${forbidden}`
    );
  }
  assert.equal(MAX_DATA_HEALTH_TOTAL_READS, 400, 'Hard read cap must be 400');
  assert.ok(
    DATA_HEALTH_ESTIMATED_MAX_READS <= 400,
    `Planned max reads (${DATA_HEALTH_ESTIMATED_MAX_READS}) must be <= 400`
  );
  console.log(`   PASS: Zero write/listener imports, planned max reads = ${DATA_HEALTH_ESTIMATED_MAX_READS}/400.`);

  console.log('2) Super Admin role guard check...');
  const superAdmin = makeUser({ id: 'sa1', role: 'superadmin', email: 'skyautomationtech@gmail.com' });
  const staff = makeUser({ id: 'st1', role: 'staff' });
  const admin = makeUser({ id: 'ad1', role: 'admin' });
  const manager = makeUser({ id: 'mg1', role: 'manager' });

  for (const [label, actor] of [
    ['null', null],
    ['staff', staff],
    ['manager', manager],
    ['admin', admin],
  ] as const) {
    await assert.rejects(
      () => runDataHealthCheck(actor, { saveCache: false }),
      /Super Admin|লগইন/,
      `Expected ${label} to be blocked`
    );
  }
  console.log('   PASS: null, staff, manager, and admin are blocked from running Data Health Check.');

  console.log('3) Full diagnostic, info vs error classification, 33+2+1=36 product breakdown & zero non-rule reads...');
  let actualAdapterReads = 0;
  const nonRuleReadsAttempted: string[] = [];

  const mockDocs: Record<string, Record<string, any> | null> = {
    'settings/company': { companyName: 'Stock Mate', dataEpoch: 5 },
    'settings/rolePermissions': null, // missing -> MUST be 'info' (auto_create)
    'settings/invoiceCounters': null, // missing -> MUST be 'info'
    'settings/customerCounter': null, // missing -> MUST be 'info'
    'settings/supplierCounter': null, // missing -> MUST be 'info'
    'settings/preOrderCounter': null, // missing -> MUST be 'info'
    'settings/preOrderSettings': null, // missing -> MUST be 'info'
    'settings/inventorySummary': null, // missing -> MUST be 'info'
    'dashboard_summary/inventory': {
      id: 'inventory',
      totalValuation: 1000,
      totalUnits: 99, // intentional mismatch vs products
      skuCount: 33,
      lowStockCount: 0,
      pendingProductsCount: 5, // intentional mismatch vs 2 real pending
      updatedAt: Date.now(),
    },
    'preOrderStats/summary': { id: 'summary', totalOrders: 1 },
    'fin_settings/config': {
      id: 'config',
      numberFormat: 'bn',
      autoPosting: { salesPayments: false, advances: false, courierSettlement: false, supplierPayments: false },
      openingDate: '2026-12-01',
    },
    'fin_summary/global': null, // missing critical Finance doc -> MUST be 'error'
    'hr_counters/main': null, // missing -> MUST be 'info'
  };

  // Build exact 33 approved + 2 pending + 1 extra archived = 36 products
  const products36: Array<{ id: string; data: Record<string, any> }> = [];
  for (let i = 1; i <= 33; i++) {
    products36.push({
      id: `p_app_${i}`,
      data: {
        name: `Approved Item ${i}`,
        sku: i === 1 ? 'DUP-1' : `APP-${i}`,
        archived: false,
        status: 'approved',
        category: i === 1 ? 'MissingCat' : 'Electronics',
        brand: 'Sony',
        model: 'XM5',
        variants: [{ id: `v_app_${i}`, sku: i === 1 ? 'DUP-1' : `APP-${i}`, quantity: i === 1 ? -2 : 3 }],
      },
    });
  }
  for (let i = 1; i <= 2; i++) {
    products36.push({
      id: `p_pen_${i}`,
      data: {
        name: `Pending Item ${i}`,
        sku: i === 1 ? 'DUP-1' : `PEN-${i}`,
        archived: false,
        status: 'pending_review',
        category: 'Electronics',
        brand: 'Sony',
        model: 'XM5',
        variants: [{ id: `v_pen_${i}`, sku: i === 1 ? 'DUP-1' : `PEN-${i}`, quantity: 5 }],
      },
    });
  }
  products36.push({
    id: 'p_extra_archived',
    data: {
      name: 'Old Archived Product',
      sku: 'OLD-ARCH-1',
      archived: true,
      status: 'approved',
      category: 'Electronics',
      brand: 'Sony',
      model: 'XM5',
      createdAt: Date.UTC(2026, 0, 15),
    },
  });

  const todayIso = new Date().toISOString().slice(0, 10);
  const mockCollections: Record<string, Array<{ id: string; data: Record<string, any> }>> = {
    subBrands: [
      { id: 'GZ', data: { shortCode: 'GZ', name: 'GadgetZu' } },
      { id: 'RTX', data: { shortCode: 'RTX', name: 'RTX Gadget' } },
    ],
    categories: [{ id: 'cat1', data: { name: 'Electronics' } }],
    brands: [{ id: 'br1', data: { name: 'Sony' } }],
    productColors: [{ id: 'col1', data: { name: 'Black' } }],
    productModels: [{ id: 'mod1', data: { name: 'XM5' } }],
    users: [
      { id: 'sa1', data: { email: 'skyautomationtech@gmail.com', role: 'superadmin', active: true, status: 'approved' } },
      {
        id: 'u_bad',
        data: {
          email: 'bad@example.com',
          role: 'staff',
          active: false,
          status: 'pending_approval',
          plainPassword: 'TOP_SECRET_DO_NOT_LEAK',
        },
      },
    ],
    products: products36,
    productSkuIndex: [
      { id: 'idx_orphan', data: { productId: 'deleted_prod', rawValue: 'ORPH-9', kind: 'sku' } },
    ],
    orders: [
      {
        id: 'ord1',
        data: {
          customerId: 'missing_cust',
          status: 'Confirmed',
          totalAmount: 1500,
          createdAt: Date.now() - 1000,
        },
      },
    ],
    dashboard_summary: [
      { id: `sales_daily_${todayIso}`, data: { date: todayIso, brands: { gz: { orderCount: 1, salesTotal: 900 } } } },
      { id: `sales_monthly_${todayIso.slice(0, 7)}`, data: { month: todayIso.slice(0, 7), brands: {} } },
    ],
    invoices: [],
    customers: [{ id: 'c1', data: { name: 'Real Customer' } }],
    suppliers: [],
    hr_staff: [{ id: 'hr1', data: { linkedUserUid: 'deleted_uid' } }],
    presence: [{ id: 'old_pres', data: { online: false } }],
    attendance: [],
    auditLogs: [],
    preOrderNotifications: [],
    fin_accounts: [
      { id: 'city_bank', data: { name: 'City Bank', currentBalance: 4091.77, openingBalance: 4091.77 } },
      { id: 'cash_in_hand', data: { name: 'Cash in Hand', currentBalance: 0, openingBalance: 0 } },
      { id: 'bkash', data: { name: 'bKash', currentBalance: 0, openingBalance: 0 } },
      { id: 'nagad', data: { name: 'Nagad', currentBalance: 0, openingBalance: 0 } },
      { id: 'rocket', data: { name: 'Rocket', currentBalance: 0, openingBalance: 0 } },
      { id: 'redotpay', data: { name: 'RedotPay', currentBalance: 0, openingBalance: 0 } },
    ],
    fin_ledger: [
      {
        id: 'opening_city_bank_2026_12_01',
        data: {
          date: '2026-12-01',
          type: 'opening',
          lines: [
            { coaCode: '1100', cashAccountId: 'city_bank', debit: 4091.77, credit: 0 },
            { coaCode: '3000', debit: 0, credit: 4091.77 },
          ],
        },
      },
    ],
  };

  const forbiddenRuntimePaths = new Set(['staff_config/main', 'staff_catalog', 'sandbox', 'masterStockLedger', 'stockLedger']);

  const adapter: DataHealthAdapter = {
    async readDoc(docPath) {
      if (forbiddenRuntimePaths.has(docPath)) nonRuleReadsAttempted.push(docPath);
      actualAdapterReads += 1;
      const d = mockDocs[docPath];
      return { exists: Boolean(d), data: d || null };
    },
    async readCollection(colName, maxLimit) {
      if (forbiddenRuntimePaths.has(colName)) nonRuleReadsAttempted.push(colName);
      const arr = (mockCollections[colName] || []).slice(0, maxLimit);
      actualAdapterReads += Math.max(1, arr.length);
      return { docs: arr };
    },
    getCurrentAuthUser: () => ({ uid: 'sa1', email: 'skyautomationtech@gmail.com' }),
    getLocalEpoch: () => 4,
  };

  setDataHealthTestAdapter(adapter);
  const report = await runDataHealthCheck(superAdmin, { saveCache: false });

  assert.equal(report.readOnlyVerified, true);
  assert.ok(report.readsUsed <= 400, `readsUsed ${report.readsUsed} exceeded 400`);
  assert.equal(report.readsUsed, actualAdapterReads, 'Report readsUsed should match actual adapter reads');
  assert.deepEqual(
    nonRuleReadsAttempted,
    [],
    `Must NEVER attempt runtime reads on non-rule paths, got: ${nonRuleReadsAttempted.join(', ')}`
  );

  // Verify product status breakdown (33 + 2 + 1 = 36)
  assert.ok(report.productStatusBreakdown, 'productStatusBreakdown must be present');
  assert.equal(report.productStatusBreakdown.totalFetched, 36);
  assert.equal(report.productStatusBreakdown.inventoryApprovedCount, 33);
  assert.equal(report.productStatusBreakdown.pendingReviewCount, 2);
  assert.equal(report.productStatusBreakdown.extraCount, 1);
  assert.equal(report.productStatusBreakdown.extraDocs[0].id, 'p_extra_archived');
  assert.equal(report.productStatusBreakdown.extraDocs[0].sku, 'OLD-ARCH-1');

  // Password value must NEVER leak
  const serialized = buildDataHealthJsonString(report);
  assert.ok(!serialized.includes('TOP_SECRET_DO_NOT_LEAK'), 'Plaintext password VALUE must NEVER appear in report!');
  assert.ok(serialized.includes('plainPassword'), 'Password FIELD NAME should be reported');

  // Verify info vs error classification on singletons
  const byTarget = (t: string) => report.findings.find((f) => f.target === t);
  assert.equal(byTarget('settings/rolePermissions')?.status, 'info');
  assert.equal(byTarget('settings/preOrderSettings')?.status, 'info');
  assert.equal(byTarget('settings/customerCounter')?.status, 'info');
  assert.equal(byTarget('settings/supplierCounter')?.status, 'info');
  assert.equal(byTarget('settings/preOrderCounter')?.status, 'info');
  assert.equal(byTarget('settings/invoiceCounters')?.status, 'info');
  assert.equal(byTarget('settings/inventorySummary')?.status, 'info');
  assert.equal(byTarget('hr_counters/main')?.status, 'info');
  assert.equal(byTarget('staff_config/main')?.status, 'info');
  assert.equal(byTarget('staff_catalog')?.status, 'info');
  assert.equal(byTarget('fin_summary/global')?.status, 'error');

  // Ensure fixPriorityOrder never contains 'info'
  assert.ok(
    report.fixPriorityOrder.every((f) => f.status === 'error' || f.status === 'warning'),
    'fixPriorityOrder must only contain error/warning items'
  );

  // Verify specific findings fired properly
  const byTitle = (substr: string) => report.findings.find((f) => f.titleBn.includes(substr));
  assert.equal(byTitle('প্লেইনটেক্সট পাসওয়ার্ড')?.status, 'error');
  assert.equal(byTitle('ডুপ্লিকেট SKU')?.status, 'error');
  assert.equal(byTitle('ঋণাত্মক স্টক')?.status, 'error');
  assert.equal(byTitle('SKU ইনডেক্স')?.status, 'warning');
  assert.equal(byTitle('Pending Approvals')?.status, 'warning');
  assert.equal(byTitle('প্রোডাক্ট অবস্থা অনুযায়ী গ্রুপিং')?.status, 'warning');
  assert.equal(byTitle('অতিরিক্ত / লুকানো প্রোডাক্ট')?.status, 'warning');
  assert.equal(byTitle('গণনা নিয়মের তুলনা')?.status, 'info');
  assert.equal(byTitle('বর্তমান প্রত্যাশিত ব্যালেন্স')?.status, 'ok');
  assert.equal(byTitle('লেজার Dr/Cr')?.status, 'ok');
  assert.equal(byTitle('dataEpoch বনাম এই ডিভাইসের ক্যাশ')?.status, 'warning');
  assert.ok(report.totalInfo > 0, 'totalInfo should be > 0');
  assert.equal(report.fixPriorityOrder[0].status, 'error', 'Priority list must place errors before warnings');
  console.log(
    `   PASS: ok=${report.totalOk}, info=${report.totalInfo}, warn=${report.totalWarning}, err=${report.totalError}, reads=${report.readsUsed}/400, nonRuleReads=0.`
  );

  console.log('4) Strict custom read budget cap test...');
  actualAdapterReads = 0;
  const cappedReport = await runDataHealthCheck(superAdmin, { maxReadsBudget: 12, saveCache: false });
  assert.ok(cappedReport.readsUsed <= 12, `Capped reads ${cappedReport.readsUsed} exceeded 12`);
  assert.ok(actualAdapterReads <= 12, `Adapter reads ${actualAdapterReads} exceeded 12`);
  assert.equal(cappedReport.budgetHit, true, 'Should mark budgetHit=true when cap reached');
  console.log(`   PASS: Hard budget cap respected (${cappedReport.readsUsed}/12 reads, budgetHit=true).`);

  setDataHealthTestAdapter(null);
  console.log('ALL DATA HEALTH CHECK MOCKED TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
