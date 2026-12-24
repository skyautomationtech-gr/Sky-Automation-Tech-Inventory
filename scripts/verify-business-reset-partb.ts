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
  key: (i: number) => Array.from(memStorage.keys())[i] ?? null,
  get length() {
    return memStorage.size;
  },
  clear: () => {
    memStorage.clear();
  },
};

import {
  PREORDER_SUBCOLLECTIONS,
  PROTECTED_KEEP_IDS,
  SPARK_SAFE_DAILY_DELETE_LIMIT,
  assertDeletePlanSafe,
  buildResetDeletePlan,
} from '../src/firebase/businessResetSchema';
import {
  RESET_BATCH_MAX_DELETES,
  RESET_CONFIRM_PHRASE,
  RESET_DAILY_LIMIT_MESSAGE,
  RESET_PERMISSION_GUIDE_MESSAGE,
  clearSavedResetState,
  evaluateResetGates,
  formatResetFinalReport,
  loadSavedResetState,
  runBusinessDataResetEngine,
  setBusinessResetWriteTestAdapter,
} from '../src/firebase/businessResetEngine';
import {
  isMaintenanceExemptionActive,
  runWithMaintenanceExemption,
} from '../src/firebase/meteredFirestore';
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

const allPassedGates = {
  isOwnerOrSuperAdmin: true,
  hasPreviewInSession: true,
  hasValidBackup24h: false,
  noBackupAcknowledged: true,
  typedPhrase: RESET_CONFIRM_PHRASE,
};

async function run() {
  memStorage.clear();

  // -------------------------------------------------------
  // 1. Static rules check: permanent firestore.rules UNTOUCHED,
  //    docs/firestore.rules.reset-window.txt created properly
  // -------------------------------------------------------
  const permRules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.ok(
    !permRules.includes('isVerifiedOwnerReset'),
    'Permanent firestore.rules must NOT contain temporary reset override'
  );
  assert.ok(
    permRules.includes('allow list: if false;'),
    'Permanent firestore.rules publicTracking allow list: if false must stay intact'
  );

  const resetWindowRules = fs.readFileSync(
    path.resolve('docs/firestore.rules.reset-window.txt'),
    'utf8'
  );
  assert.ok(resetWindowRules.includes('function isVerifiedOwnerReset()'));
  assert.ok(resetWindowRules.includes('request.auth.token.email_verified == true'));
  assert.ok(resetWindowRules.includes('skyautomationtech@gmail.com'));
  assert.ok(resetWindowRules.includes('allow list: if isVerifiedOwnerReset();'));
  assert.ok(resetWindowRules.includes('allow delete: if isVerifiedOwnerReset();'));

  // -------------------------------------------------------
  // 2. Hard-coded KEEP/RESET safety check on delete plan
  // -------------------------------------------------------
  const plan = buildResetDeletePlan();
  assertDeletePlanSafe(plan); // Must NOT throw

  for (const protectedId of PROTECTED_KEEP_IDS) {
    assert.ok(
      !plan.some((step) => step.id === protectedId || step.collectionName === protectedId),
      `PROTECTED_KEEP_ID "${protectedId}" must never appear in delete plan!`
    );
  }

  for (const forbiddenId of [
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
    'hr_counters',
  ]) {
    assert.throws(
      () =>
        assertDeletePlanSafe([
          {
            id: forbiddenId,
            label: forbiddenId,
            collectionName: forbiddenId.split('/')[0],
            docId: forbiddenId.split('/')[1],
          },
        ]),
      /SAFETY VIOLATION/,
      `assertDeletePlanSafe must throw for ${forbiddenId}`
    );
  }

  // -------------------------------------------------------
  // 3. Maintenance exemption scoping (always turned OFF in finally)
  // -------------------------------------------------------
  assert.equal(isMaintenanceExemptionActive(), false);
  await runWithMaintenanceExemption('test_ok', async () => {
    assert.equal(isMaintenanceExemptionActive(), true);
  });
  assert.equal(isMaintenanceExemptionActive(), false);

  await assert.rejects(
    () =>
      runWithMaintenanceExemption('test_throw', async () => {
        assert.equal(isMaintenanceExemptionActive(), true);
        throw new Error('boom');
      }),
    /boom/
  );
  assert.equal(isMaintenanceExemptionActive(), false, 'Exemption MUST reset to false even after throw');

  // -------------------------------------------------------
  // 4. All 4 gates + RBAC block execution with ZERO writes/deletes
  // -------------------------------------------------------
  let touched = false;
  setBusinessResetWriteTestAdapter({
    fetchPageIdsAndData: async () => {
      touched = true;
      return { docs: [], cursor: null, hasMore: false };
    },
    fetchSubcollectionIds: async () => {
      touched = true;
      return { ids: [], cursor: null, hasMore: false };
    },
    recheckProductStatus: async () => {
      touched = true;
      return null;
    },
    deleteBatchPaths: async () => {
      touched = true;
    },
    resetDoc: async () => {
      touched = true;
    },
    readCollectionIds: async () => {
      touched = true;
      return [];
    },
    readKeptPendingProducts: async () => {
      touched = true;
      return [];
    },
  });

  await assert.rejects(
    () => runBusinessDataResetEngine({ user: regularAdmin, gates: allPassedGates }),
    /Only the owner \/ Super Admin/
  );
  await assert.rejects(
    () =>
      runBusinessDataResetEngine({
        user: superAdmin,
        gates: { ...allPassedGates, hasPreviewInSession: false },
      }),
    /safety gates/
  );
  await assert.rejects(
    () =>
      runBusinessDataResetEngine({
        user: superAdmin,
        gates: { ...allPassedGates, hasValidBackup24h: false, noBackupAcknowledged: false },
      }),
    /safety gates/
  );
  await assert.rejects(
    () =>
      runBusinessDataResetEngine({
        user: superAdmin,
        gates: { ...allPassedGates, typedPhrase: 'DELETE EVERYTHING' },
      }),
    /safety gates/
  );
  assert.equal(touched, false, 'Zero Firestore calls allowed when any gate fails');
  assert.equal(evaluateResetGates(allPassedGates).allPassed, true);

  // -------------------------------------------------------
  // 5. Full mocked deletion run:
  //    - children deleted BEFORE parents
  //    - pending_review kept & live status change skipped
  //    - batch size <= 400
  //    - counters, fin_accounts, fin_settings reset
  //    - summaries recomputed
  // -------------------------------------------------------
  const deletedOrder: string[] = [];
  const batchSizes: number[] = [];
  const resetCalls: Array<{ col: string; id: string; patch: Record<string, any> }> = [];
  let cachesCleared = false;

  const mockCols: Record<string, Array<{ id: string; data: Record<string, any> }>> = {
    preOrders: [{ id: 'po_1', data: { preOrderNumber: 'PO-1' } }],
    hr_staff: [{ id: 'hr_1', data: { hrId: 'HR-0001' } }],
    monthlyClosings: [{ id: 'mc_1', data: { yearMonth: '2026-11' } }],
    products: [
      { id: 'p_keep', data: { name: 'Pending Motor', status: 'pending_review', stock: 4, costPrice: 250, category: 'Motor' } },
      { id: 'p_race', data: { name: 'Moved Mid-Run', status: 'approved', stock: 2, costPrice: 100, category: 'PLC' } },
      { id: 'p_del', data: { name: 'Approved Cable', status: 'approved', stock: 10, costPrice: 50, category: 'Cable' } },
    ],
    orders: Array.from({ length: 450 }, (_, i) => ({ id: `ord_${i}`, data: { n: i } })),
    fin_accounts: [
      { id: 'city_bank', data: { id: 'city_bank', currentBalance: 50000, openingBalance: 10000 } },
      { id: 'bkash', data: { id: 'bkash', currentBalance: 4500, openingBalance: 500 } },
    ],
  };

  const mockSubs: Record<string, string[]> = {
    'preOrders/po_1/payments': ['pay_1'],
    'preOrders/po_1/statusHistory': ['sh_1'],
    'preOrders/po_1/private': ['cost'],
    'preOrders/po_1/receipts': ['rc_1'],
    'preOrders/po_1/shipment': ['shp_1'],
    'preOrders/po_1/shipmentDocs': ['sd_1'],
    'preOrders/po_1/shipmentEvents': ['se_1'],
    'hr_staff/hr_1/reviews': ['rev_1'],
    'monthlyClosings/mc_1/versions': ['v1'],
  };

  setBusinessResetWriteTestAdapter({
    async fetchPageIdsAndData({ colName, pageSize, cursor }) {
      const all = mockCols[colName] || [];
      const startIdx = cursor ? all.findIndex((d) => d.id === cursor) + 1 : 0;
      const slice = all.slice(startIdx, startIdx + pageSize);
      const last = slice.length > 0 ? slice[slice.length - 1].id : null;
      return { docs: slice, cursor: last, hasMore: startIdx + slice.length < all.length };
    },
    async fetchSubcollectionIds({ parentCol, parentId, subName, pageSize, cursor }) {
      const all = mockSubs[`${parentCol}/${parentId}/${subName}`] || [];
      const startIdx = cursor ? all.indexOf(cursor) + 1 : 0;
      const slice = all.slice(startIdx, startIdx + pageSize);
      const last = slice.length > 0 ? slice[slice.length - 1] : null;
      return { ids: slice, cursor: last, hasMore: startIdx + slice.length < all.length };
    },
    async recheckProductStatus(productId) {
      // Simulate p_race changing to pending_review right before deletion!
      if (productId === 'p_race') return 'pending_review';
      if (productId === 'p_del') return 'approved';
      return 'pending_review';
    },
    async deleteBatchPaths(paths) {
      assert.ok(paths.length <= RESET_BATCH_MAX_DELETES, `Batch exceeded ${RESET_BATCH_MAX_DELETES}`);
      batchSizes.push(paths.length);
      deletedOrder.push(...paths);
    },
    async resetDoc(colName, docId, patch) {
      resetCalls.push({ col: colName, id: docId, patch });
    },
    async readCollectionIds(colName) {
      return mockCols[colName] || [];
    },
    async readKeptPendingProducts() {
      return [mockCols.products[0], { ...mockCols.products[1], data: { ...mockCols.products[1].data, status: 'pending_review' } }];
    },
    clearAppCaches() {
      cachesCleared = true;
      return 7;
    },
  });

  const report = await runBusinessDataResetEngine({
    user: superAdmin,
    gates: allPassedGates,
    estimatedTotalDeletes: 463,
    batchPauseMs: 0,
  });

  assert.equal(report.status, 'completed');
  assert.equal(report.errors.length, 0);
  assert.equal(cachesCleared, true);
  assert.equal(report.cachesClearedCount, 7);

  // Children deleted strictly BEFORE parents
  const poParentIdx = deletedOrder.indexOf('preOrders/po_1');
  assert.ok(poParentIdx >= 0);
  for (const sub of PREORDER_SUBCOLLECTIONS) {
    const childPath = `preOrders/po_1/${sub}/${mockSubs[`preOrders/po_1/${sub}`][0]}`;
    const childIdx = deletedOrder.indexOf(childPath);
    assert.ok(childIdx >= 0 && childIdx < poParentIdx, `Child ${childPath} must be deleted BEFORE preOrders/po_1`);
  }
  assert.ok(deletedOrder.indexOf('hr_staff/hr_1/reviews/rev_1') < deletedOrder.indexOf('hr_staff/hr_1'));
  assert.ok(deletedOrder.indexOf('monthlyClosings/mc_1/versions/v1') < deletedOrder.indexOf('monthlyClosings/mc_1'));

  // pending_review kept & mid-run race product skipped
  assert.ok(!deletedOrder.includes('products/p_keep'));
  assert.ok(!deletedOrder.includes('products/p_race'));
  assert.ok(deletedOrder.includes('products/p_del'));
  assert.equal(report.skippedStatusChanged.length, 1);
  assert.equal(report.skippedStatusChanged[0].id, 'p_race');
  assert.equal(report.keptPendingCount, 2);

  // Batch size cap <= 400 respected (450 orders split across 300+150 page batches, never >400)
  assert.ok(batchSizes.every((sz) => sz <= RESET_BATCH_MAX_DELETES));

  // Verify post-reset updates
  const findReset = (col: string, id: string) => resetCalls.find((r) => r.col === col && r.id === id);
  assert.equal(findReset('settings', 'invoiceCounters')?.patch.nextNumber, 0);
  assert.equal(findReset('settings', 'invoiceCounters')?.patch.gzCounter, 0);
  assert.equal(findReset('settings', 'invoiceCounters')?.patch.rtxCounter, 0);
  assert.equal(findReset('settings', 'invoiceCounters')?.patch.countersByBrand?.GZ, 0);
  assert.equal(findReset('settings', 'invoiceCounters')?.patch.countersByBrand?.RTX, 0);
  assert.equal(findReset('settings', 'customerCounter')?.patch.count, 0);
  assert.equal(findReset('settings', 'preOrderCounter')?.patch.count, 0);
  assert.equal(findReset('settings', 'supplierCounter')?.patch.count, 0);
  assert.equal(findReset('settings', 'customerCounter')?.patch.nextNumber, 0);
  assert.equal(findReset('settings', 'preOrderCounter')?.patch.nextNumber, 0);
  assert.equal(findReset('settings', 'supplierCounter')?.patch.nextNumber, 0);
  assert.equal(findReset('hr_counters', 'main')?.patch.nextNumber, 1);
  assert.ok(!('lastHrId' in (findReset('hr_counters', 'main')?.patch || {})), 'hr_counters/main must not write empty lastHrId');
  assert.equal(findReset('fin_settings', 'config')?.patch.openingConfirmed, false);
  assert.equal(findReset('fin_accounts', 'city_bank')?.patch.currentBalance, 0);
  assert.equal(findReset('fin_accounts', 'city_bank')?.patch.openingBalance, 0);
  assert.equal(findReset('fin_accounts', 'bkash')?.patch.currentBalance, 0);

  // Summaries recomputed (pending_review products stay out of live inventory KPIs)
  const invSum = findReset('dashboard_summary', 'inventory')?.patch;
  assert.equal(invSum?.skuCount, 0);
  assert.equal(invSum?.totalUnits, 0);
  assert.equal(invSum?.totalValuation, 0);
  assert.equal(invSum?.pendingProductsCount, 2);
  assert.equal(findReset('preOrderStats', 'summary')?.patch.totalOrders, 0);
  assert.equal(findReset('fin_summary', 'global')?.patch.ledgerCount, 0);
  assert.equal(findReset('fin_summary', 'global')?.patch.lastLedgerEntryId, 'reset_init');

  // Final report text formatting
  const reportText = formatResetFinalReport(report);
  assert.ok(reportText.includes('p_race'));
  assert.ok(reportText.includes('dashboard_summary/inventory recomputed'));

  // -------------------------------------------------------
  // 6. Spark daily limit (18,000/day) auto-stop & next-day resume
  // -------------------------------------------------------
  memStorage.clear();
  clearSavedResetState();
  let deletedCountDay1 = 0;
  const mockLots = Array.from({ length: 12 }, (_, i) => ({ id: `l_${i}`, data: {} }));
  const day1Ms = Date.parse('2026-12-23T10:00:00Z');
  const day2Ms = Date.parse('2026-12-24T10:00:00Z');

  setBusinessResetWriteTestAdapter({
    async fetchPageIdsAndData({ colName, pageSize, cursor }) {
      if (colName !== 'stockLogs') return { docs: [], cursor: null, hasMore: false };
      const startIdx = cursor ? mockLots.findIndex((d) => d.id === cursor) + 1 : 0;
      const slice = mockLots.slice(startIdx, startIdx + pageSize);
      const last = slice.length > 0 ? slice[slice.length - 1].id : null;
      return { docs: slice, cursor: last, hasMore: startIdx + slice.length < mockLots.length };
    },
    fetchSubcollectionIds: async () => ({ ids: [], cursor: null, hasMore: false }),
    recheckProductStatus: async () => null,
    async deleteBatchPaths(paths) {
      deletedCountDay1 += paths.length;
    },
    resetDoc: async () => {},
    readCollectionIds: async () => [],
    readKeptPendingProducts: async () => [],
    clearAppCaches: () => 0,
  });

  // Use dailyLimit=5 to test exact auto-stop + resume logic cleanly
  assert.equal(SPARK_SAFE_DAILY_DELETE_LIMIT, 18_000);
  const stopRep = await runBusinessDataResetEngine({
    user: superAdmin,
    gates: allPassedGates,
    dailyLimit: 5,
    nowMs: () => day1Ms,
    batchPauseMs: 0,
  });
  assert.equal(stopRep.status, 'daily_limit_reached');
  assert.equal(stopRep.message, RESET_DAILY_LIMIT_MESSAGE);
  assert.equal(deletedCountDay1, 5);
  const savedAfterStop = loadSavedResetState();
  assert.ok(savedAfterStop && savedAfterStop.status === 'daily_limit_reached');

  // Resume next Pacific day — budget resets and finishes remaining docs
  const resumeRep = await runBusinessDataResetEngine({
    user: superAdmin,
    gates: allPassedGates,
    dailyLimit: 100,
    resumeFromSaved: true,
    nowMs: () => day2Ms,
    batchPauseMs: 0,
  });
  assert.equal(resumeRep.status, 'completed');
  assert.ok(resumeRep.totalDeleted >= 12);

  // -------------------------------------------------------
  // 7. permission-denied on first delete stops cleanly with guidance
  // -------------------------------------------------------
  memStorage.clear();
  clearSavedResetState();
  setBusinessResetWriteTestAdapter({
    fetchPageIdsAndData: async ({ colName }) =>
      colName === 'stockLogs'
        ? { docs: [{ id: 's1', data: {} }], cursor: 's1', hasMore: false }
        : { docs: [], cursor: null, hasMore: false },
    fetchSubcollectionIds: async () => ({ ids: [], cursor: null, hasMore: false }),
    recheckProductStatus: async () => null,
    deleteBatchPaths: async () => {
      const err: any = new Error('Missing or insufficient permissions.');
      err.code = 'permission-denied';
      throw err;
    },
    resetDoc: async () => {},
    readCollectionIds: async () => [],
    readKeptPendingProducts: async () => [],
    clearAppCaches: () => 0,
  });

  const permRep = await runBusinessDataResetEngine({
    user: superAdmin,
    gates: allPassedGates,
    batchPauseMs: 0,
  });
  assert.equal(permRep.status, 'permission_denied');
  assert.ok(permRep.message.startsWith(RESET_PERMISSION_GUIDE_MESSAGE));
  assert.ok(permRep.message.includes('op: delete'));
  assert.ok(permRep.errors[0].includes('docs/firestore.rules.reset-window.txt'));

  setBusinessResetWriteTestAdapter(null);
  console.log('verify-business-reset-partb: ALL CHECKS PASSED');
}

run().catch((err) => {
  console.error('verify-business-reset-partb FAILED:', err);
  process.exit(1);
});
