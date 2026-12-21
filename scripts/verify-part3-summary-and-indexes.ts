/**
 * Mocked Verification Suite for FIRESTORE READ REDUCTION, PART 3:
 * PRE-ORDER PAYMENTS SUMMARY, INDEXES, NO SILENT FALLBACKS & DOUBLE-FETCH FIX
 *
 * Strictly offline — NO production Firestore access.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function setupMockGlobals() {
  const store = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };
  (globalThis as any).localStorage = mockLocalStorage;
  (globalThis as any).sessionStorage = mockLocalStorage;
  if (typeof (globalThis as any).window === 'undefined') {
    (globalThis as any).window = {
      localStorage: mockLocalStorage,
      sessionStorage: mockLocalStorage,
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      location: { hostname: 'localhost', origin: 'http://localhost:3000', pathname: '/', search: '', hash: '' },
    };
  }
}

function hasIndex(
  indexes: any[],
  collectionGroup: string,
  queryScope: 'COLLECTION' | 'COLLECTION_GROUP',
  expectedFields: Array<{ fieldPath: string; order?: string; arrayConfig?: string }>
): boolean {
  return indexes.some((idx) => {
    if (idx.collectionGroup !== collectionGroup || idx.queryScope !== queryScope) return false;
    if (!Array.isArray(idx.fields) || idx.fields.length !== expectedFields.length) return false;
    return expectedFields.every((ef, i) => {
      const f = idx.fields[i];
      if (f.fieldPath !== ef.fieldPath) return false;
      if (ef.order && f.order !== ef.order) return false;
      if (ef.arrayConfig && f.arrayConfig !== ef.arrayConfig) return false;
      return true;
    });
  });
}

function verifyIndexesJson() {
  const root = process.cwd();
  const raw = fs.readFileSync(path.join(root, 'firestore.indexes.json'), 'utf8');
  const parsed = JSON.parse(raw);
  const indexes: any[] = parsed.indexes || [];
  const fieldOverrides: any[] = parsed.fieldOverrides || [];

  // 1. COLLECTION_GROUP fieldOverride for payments.status
  const statusOverride = fieldOverrides.find(
    (fo) => fo.collectionGroup === 'payments' && fo.fieldPath === 'status'
  );
  assert.ok(statusOverride, 'payments.status fieldOverride must exist');
  assert.ok(
    (statusOverride.indexes || []).some(
      (i: any) => i.queryScope === 'COLLECTION_GROUP' && i.order === 'ASCENDING'
    ),
    'payments.status must have COLLECTION_GROUP ASCENDING override'
  );

  // 2. Required missing preOrders createdAt DESC composite indexes
  const requiredPreOrderDesc: Array<string[]> = [
    ['subBrand', 'supplierId'],
    ['status', 'supplierId'],
    ['status', 'paymentState'],
    ['supplierId', 'paymentState'],
    ['subBrand', 'status', 'paymentState'],
    ['subBrand', 'status', 'supplierId'],
  ];
  for (const eqFields of requiredPreOrderDesc) {
    const fields = [
      ...eqFields.map((fieldPath) => ({ fieldPath, order: 'ASCENDING' })),
      { fieldPath: 'createdAt', order: 'DESCENDING' },
    ];
    assert.ok(
      hasIndex(indexes, 'preOrders', 'COLLECTION', fields),
      `Missing preOrders DESC index: ${eqFields.join(' + ')} + createdAt desc`
    );
  }

  // 3. preOrders createdAt ASC variants for sort options
  const requiredPreOrderAsc: Array<string[]> = [
    ['subBrand'],
    ['status'],
    ['subBrand', 'status'],
    ['supplierId'],
    ['paymentState'],
    ['subBrand', 'paymentState'],
    ['subBrand', 'supplierId'],
    ['status', 'supplierId'],
    ['status', 'paymentState'],
    ['supplierId', 'paymentState'],
    ['subBrand', 'status', 'paymentState'],
    ['subBrand', 'status', 'supplierId'],
  ];
  for (const eqFields of requiredPreOrderAsc) {
    const fields = [
      ...eqFields.map((fieldPath) => ({ fieldPath, order: 'ASCENDING' })),
      { fieldPath: 'createdAt', order: 'ASCENDING' },
    ];
    assert.ok(
      hasIndex(indexes, 'preOrders', 'COLLECTION', fields),
      `Missing preOrders ASC index: ${eqFields.join(' + ')} + createdAt asc`
    );
  }

  // 4. payments collection group indexes
  for (const eqField of ['type', 'method']) {
    assert.ok(
      hasIndex(indexes, 'payments', 'COLLECTION_GROUP', [
        { fieldPath: eqField, order: 'ASCENDING' },
        { fieldPath: 'subBrand', order: 'ASCENDING' },
        { fieldPath: 'createdAt', order: 'DESCENDING' },
      ]),
      `Missing payments COLLECTION_GROUP index: ${eqField} + subBrand + createdAt desc`
    );
  }

  // 5. All 16 unused legacy indexes removed
  const removedCollections = new Set([
    'attendance',
    'expenses',
    'incomes',
    'companyPurchases',
    'companyLosses',
    'otherReceivables',
    'investments',
    'importShippingCosts',
    'financeDaily',
    'monthlyClosings',
  ]);
  const remainingLegacy = indexes.filter((idx) => removedCollections.has(idx.collectionGroup));
  assert.equal(
    remainingLegacy.length,
    0,
    `Expected 0 legacy indexes, found: ${remainingLegacy.map((i) => i.collectionGroup).join(', ')}`
  );

  // 6. Existing essential indexes preserved (Part 1 & Part 2)
  assert.ok(
    hasIndex(indexes, 'products', 'COLLECTION', [
      { fieldPath: 'archived', order: 'ASCENDING' },
      { fieldPath: 'status', order: 'ASCENDING' },
    ]),
    'products (archived, status) index must remain'
  );
  assert.ok(
    hasIndex(indexes, 'products', 'COLLECTION', [
      { fieldPath: 'archived', order: 'ASCENDING' },
      { fieldPath: 'stockStatus', order: 'ASCENDING' },
    ]),
    'products (archived, stockStatus) index must remain'
  );
  assert.ok(
    hasIndex(indexes, 'preOrderSupplierPayments', 'COLLECTION', [
      { fieldPath: 'preOrderIds', arrayConfig: 'CONTAINS' },
      { fieldPath: 'createdAt', order: 'DESCENDING' },
    ]),
    'preOrderSupplierPayments (preOrderIds CONTAINS, createdAt DESC) index must remain'
  );

  console.log(
    `✓ firestore.indexes.json valid: ${indexes.length} composite indexes, ${fieldOverrides.length} field overrides, 0 legacy indexes`
  );
}

function verifyStaticCodeGuards() {
  const root = process.cwd();
  const preOrderDbSrc = fs.readFileSync(path.join(root, 'src/firebase/preOrderDb.ts'), 'utf8');
  const allViewSrc = fs.readFileSync(
    path.join(root, 'src/components/PreOrders/AllPreOrdersView.tsx'),
    'utf8'
  );
  const payViewSrc = fs.readFileSync(
    path.join(root, 'src/components/PreOrders/PaymentManagementView.tsx'),
    'utf8'
  );

  // 1. No silent "drop all filters" fallback constraints remain in preOrderDb.ts
  assert.ok(
    !preOrderDbSrc.includes('fallbackConstraints'),
    'preOrderDb.ts must not contain fallbackConstraints'
  );
  const indexNoticeMatches = preOrderDbSrc.match(/Filter combination needs an index/g) || [];
  assert.equal(
    indexNoticeMatches.length,
    3,
    `Expected exactly 3 "Filter combination needs an index" handlers, found ${indexNoticeMatches.length}`
  );

  // 2. getPreOrderPaymentsSummary must not contain the old dueOrders count / 120 preOrders + 50 payments scan
  const summaryStart = preOrderDbSrc.indexOf('export async function getPreOrderPaymentsSummary(');
  assert.ok(summaryStart > 0, 'getPreOrderPaymentsSummary not found');
  const summaryBlock = preOrderDbSrc.slice(summaryStart, summaryStart + 4000);
  assert.ok(
    !summaryBlock.includes("where('dueAmount', '>', 0)"),
    'getPreOrderPaymentsSummary must not run dueOrders query'
  );
  assert.ok(
    !summaryBlock.includes('limit(120)'),
    'getPreOrderPaymentsSummary must not scan 120 preOrders'
  );
  assert.ok(
    !summaryBlock.includes('limit(50)'),
    'getPreOrderPaymentsSummary must not scan 50 payments'
  );
  assert.ok(
    summaryBlock.includes('getPreOrderStatsSummary'),
    'getPreOrderPaymentsSummary must read preOrderStats/summary via getPreOrderStatsSummary'
  );

  // 3. Double-fetch fix in AllPreOrdersView & PaymentManagementView
  for (const [name, src] of [
    ['AllPreOrdersView', allViewSrc],
    ['PaymentManagementView', payViewSrc],
  ] as const) {
    assert.ok(
      src.includes('const [cursorState, setCursorState]'),
      `${name} must use filterKey-scoped cursorState`
    );
    assert.ok(
      src.includes('const isSameFilterKey = cursorState.key === filterKey'),
      `${name} must compare cursorState.key === filterKey during render`
    );
    assert.ok(
      !src.includes('setCursorHistory([null])'),
      `${name} must not reset separate cursorHistory in an effect`
    );
    assert.ok(
      !src.includes('setPageIndex(0)'),
      `${name} must not call separate setPageIndex(0) in an effect`
    );
  }

  console.log('✓ Static guards passed: no silent fallbacks, no summary scan, filterKey cursor fix active');
}

async function verifyMockedRuntimeBehavior() {
  const { auth } = await import('../src/firebase/config');
  const { setMeteredFirestoreMockHandlers, resetFirestoreMeter } = await import(
    '../src/firebase/meteredFirestore'
  );
  const { computePreOrderStatsFromData } = await import('../src/preOrders/stats');
  const { invalidatePreOrderStatsSummaryCache } = await import('../src/firebase/preOrderBootstrap');
  const {
    getPreOrderPaymentsSummary,
    queryPreOrdersPage,
    queryPreOrderPaymentsGroup,
    queryPreOrderDueList,
    rebuildPreOrderStats,
  } = await import('../src/firebase/preOrderDb');

  (auth as any).currentUser = {
    uid: 'test-super-admin',
    email: 'admin@example.com',
    displayName: 'Test Admin',
    stsTokenManager: { accessToken: 'mock-token' },
    getIdToken: async () => 'mock-token',
  };

  // --- TEST 1: computePreOrderStatsFromData builds accurate dueOrdersCount and byBrand ---
  const sampleOrders: any[] = [
    {
      id: 'po-gz-1',
      preOrderNumber: 'PO-GZ-001',
      subBrand: 'GZ',
      status: 'Advance Received',
      totalAmount: 10000,
      advancePaid: 3000,
      dueAmount: 7000,
      refundedAmount: 0,
      pendingAmount: 0,
      createdAt: 1000,
    },
    {
      id: 'po-gz-2',
      preOrderNumber: 'PO-GZ-002',
      subBrand: 'GZ',
      status: 'Cancelled',
      totalAmount: 5000,
      advancePaid: 1000,
      dueAmount: 4000, // void order must NOT count toward totalDue or dueOrdersCount
      refundedAmount: 1000,
      pendingAmount: 0,
      createdAt: 2000,
    },
    {
      id: 'po-rtx-1',
      preOrderNumber: 'PO-RTX-001',
      subBrand: 'RTX',
      status: 'Ordered from China',
      totalAmount: 20000,
      advancePaid: 5000,
      dueAmount: 15000,
      refundedAmount: 500,
      pendingAmount: 0,
      createdAt: 3000,
    },
    {
      id: 'po-rtx-2',
      preOrderNumber: 'PO-RTX-002',
      subBrand: 'RTX',
      status: 'Delivered',
      totalAmount: 8000,
      advancePaid: 8000,
      dueAmount: 0,
      refundedAmount: 0,
      pendingAmount: 0,
      createdAt: 4000,
    },
  ];
  const samplePendingPayments: any[] = [
    {
      id: 'pay-p1',
      preOrderId: 'po-gz-1',
      subBrand: 'GZ',
      status: 'pending',
      type: 'advance',
      amount: 1200,
    },
    {
      id: 'pay-p2',
      preOrderId: 'po-rtx-1', // missing subBrand -> falls back to orderBrandById
      status: 'pending',
      type: 'partial',
      amount: 2500,
    },
  ];

  const computed = computePreOrderStatsFromData({
    preOrders: sampleOrders,
    pendingPayments: samplePendingPayments,
    rebuiltBy: 'Test Admin',
  });
  assert.equal(computed.dueOrdersCount, 2);
  assert.equal(computed.byBrand?.GZ.totalDue, 7000);
  assert.equal(computed.byBrand?.GZ.dueOrdersCount, 1);
  assert.equal(computed.byBrand?.GZ.totalCollected, 4000);
  assert.equal(computed.byBrand?.GZ.totalRefunded, 1000);
  assert.equal(computed.byBrand?.GZ.pendingPaymentsCount, 1);
  assert.equal(computed.byBrand?.GZ.pendingPaymentsAmount, 1200);
  assert.equal(computed.byBrand?.RTX.totalDue, 15000);
  assert.equal(computed.byBrand?.RTX.dueOrdersCount, 1);
  assert.equal(computed.byBrand?.RTX.totalCollected, 13000);
  assert.equal(computed.byBrand?.RTX.totalRefunded, 500);
  assert.equal(computed.byBrand?.RTX.pendingPaymentsCount, 1);
  assert.equal(computed.byBrand?.RTX.pendingPaymentsAmount, 2500);
  console.log('✓ computePreOrderStatsFromData populates byBrand and dueOrdersCount accurately');

  // --- TEST 2: getPreOrderPaymentsSummary reads ONLY 1 doc (preOrderStats/summary) ---
  resetFirestoreMeter();
  invalidatePreOrderStatsSummaryCache();
  let getDocCalls: string[] = [];
  let getDocsCalls: string[] = [];
  let getCountCalls = 0;
  let storedSummary: any = computed;

  setMeteredFirestoreMockHandlers({
    getDoc: async (ref: any) => {
      const p = String(ref?.path || '');
      getDocCalls.push(p);
      if (p === 'preOrderStats/summary' && storedSummary) {
        return { id: 'summary', exists: () => true, data: () => storedSummary };
      }
      return { id: ref?.id || 'x', exists: () => false, data: () => ({}) };
    },
    getDocs: async (q: any) => {
      getDocsCalls.push(String(q?._query?.path || q?.path || 'query'));
      return { docs: [], size: 0, empty: true, forEach: () => {} };
    },
    getCountFromServer: async () => {
      getCountCalls += 1;
      return { data: () => ({ count: 0 }) };
    },
    setDoc: async (ref: any, data: any) => {
      if (String(ref?.path || '') === 'preOrderStats/summary') {
        storedSummary = data;
      }
    },
  });

  // Cold read: Super Admin ALL
  const allSummary = await getPreOrderPaymentsSummary(undefined, 'ALL');
  assert.deepEqual(getDocCalls, ['preOrderStats/summary']);
  assert.equal(getDocsCalls.length, 0, 'getPreOrderPaymentsSummary must NOT run getDocs queries');
  assert.equal(getCountCalls, 0, 'getPreOrderPaymentsSummary must NOT run getCountFromServer');
  assert.equal(allSummary.totalVerifiedAdvance, 17000);
  assert.equal(allSummary.totalCustomerDue, 22000);
  assert.equal(allSummary.totalPendingVerification, 3700);
  assert.equal(allSummary.pendingCountApprox, 2);
  assert.equal(allSummary.totalRefunded, 1500);
  assert.equal(allSummary.dueOrdersCount, 2);

  // Warm cache: Brand Admin GZ (0 extra reads!)
  const gzSummary = await getPreOrderPaymentsSummary(['GZ'], 'ALL');
  assert.equal(getDocCalls.length, 1, 'Warm cache must cost 0 extra getDoc reads');
  assert.equal(getDocsCalls.length, 0);
  assert.equal(gzSummary.totalVerifiedAdvance, 4000);
  assert.equal(gzSummary.totalCustomerDue, 7000);
  assert.equal(gzSummary.totalPendingVerification, 1200);
  assert.equal(gzSummary.pendingCountApprox, 1);
  assert.equal(gzSummary.totalRefunded, 1000);
  assert.equal(gzSummary.dueOrdersCount, 1);

  // Warm cache: Multi-brand ['GZ','RTX'] filtered to 'RTX' (0 extra reads!)
  const rtxSummary = await getPreOrderPaymentsSummary(['GZ', 'RTX'], 'RTX');
  assert.equal(getDocCalls.length, 1);
  assert.equal(rtxSummary.totalVerifiedAdvance, 13000);
  assert.equal(rtxSummary.totalCustomerDue, 15000);
  assert.equal(rtxSummary.totalPendingVerification, 2500);
  assert.equal(rtxSummary.pendingCountApprox, 1);
  assert.equal(rtxSummary.totalRefunded, 500);
  assert.equal(rtxSummary.dueOrdersCount, 1);

  // Warm cache: Brand Admin ['GZ'] requesting 'RTX' -> strictly zeros
  const blockedSummary = await getPreOrderPaymentsSummary(['GZ'], 'RTX');
  assert.equal(blockedSummary.totalVerifiedAdvance, 0);
  assert.equal(blockedSummary.totalCustomerDue, 0);
  assert.equal(blockedSummary.pendingCountApprox, 0);
  assert.equal(blockedSummary.dueOrdersCount, 0);

  // Legacy doc missing byBrand -> 0 extra reads, derives safely from subBrandStats
  invalidatePreOrderStatsSummaryCache();
  getDocCalls = [];
  storedSummary = {
    ...computed,
    byBrand: undefined,
  };
  const legacyGz = await getPreOrderPaymentsSummary(['GZ'], 'ALL');
  assert.deepEqual(getDocCalls, ['preOrderStats/summary']);
  assert.equal(getDocsCalls.length, 0);
  assert.equal(legacyGz.totalVerifiedAdvance, 4000);
  assert.equal(legacyGz.totalCustomerDue, 7000);

  console.log(
    '✓ getPreOrderPaymentsSummary reads strictly 1 doc (0 on warm cache), respects brand access, 0 scan queries'
  );

  // --- TEST 3: rebuildPreOrderStats writes byBrand cleanly ---
  setMeteredFirestoreMockHandlers({
    getDoc: async (ref: any) => {
      const p = String(ref?.path || '');
      if (p === 'preOrderStats/summary') {
        return { id: 'summary', exists: () => true, data: () => computed };
      }
      return { id: ref?.id || 'x', exists: () => false, data: () => ({}) };
    },
    getDocs: async (q: any) => {
      const col = String(q?._query?.collectionGroup || q?._query?.path?.segments?.join('/') || '');
      if (col.includes('preOrders')) {
        return {
          docs: sampleOrders.map((o) => ({ id: o.id, data: () => o })),
          size: sampleOrders.length,
          empty: false,
          forEach: (cb: any) => sampleOrders.forEach((o) => cb({ id: o.id, data: () => o })),
        };
      }
      if (col.includes('payments')) {
        return {
          docs: samplePendingPayments.map((p) => ({ id: p.id, data: () => p })),
          size: samplePendingPayments.length,
          empty: false,
          forEach: (cb: any) => samplePendingPayments.forEach((p) => cb({ id: p.id, data: () => p })),
        };
      }
      return { docs: [], size: 0, empty: true, forEach: () => {} };
    },
    setDoc: async (ref: any, data: any) => {
      if (String(ref?.path || '') === 'preOrderStats/summary') {
        storedSummary = data;
      }
    },
  });

  const rebuildRes = await rebuildPreOrderStats({
    id: 'test-super-admin',
    name: 'Test Admin',
    role: 'super_admin',
    email: 'admin@example.com',
  });
  assert.ok(rebuildRes.stats.byBrand, 'rebuildPreOrderStats must populate byBrand');
  assert.equal(storedSummary.byBrand.GZ.totalDue, 7000);
  assert.equal(storedSummary.byBrand.RTX.totalDue, 15000);
  assert.equal(storedSummary.dueOrdersCount, 2);
  console.log('✓ rebuildPreOrderStats writes byBrand and dueOrdersCount');

  // --- TEST 4: failed-precondition triggers 0 fallback reads in all 3 query functions ---
  let indexErrCalls: Array<{ fn: string; count: number }> = [];
  let activeCalls = 0;
  setMeteredFirestoreMockHandlers({
    getDocs: async () => {
      activeCalls += 1;
      const err: any = new Error('The query requires an index.');
      err.code = 'failed-precondition';
      throw err;
    },
  });

  // queryPreOrdersPage
  activeCalls = 0;
  const poRes = await queryPreOrdersPage({
    subBrand: 'GZ',
    supplierId: 'sup-1',
    statuses: ['Advance Received'],
    paymentState: 'partially_paid',
    sortField: 'createdAt',
    sortDir: 'desc',
  });
  indexErrCalls.push({ fn: 'queryPreOrdersPage', count: activeCalls });
  assert.deepEqual(poRes, {
    items: [],
    lastDoc: null,
    hasMore: false,
    indexNotice: 'Filter combination needs an index',
  });
  assert.equal(activeCalls, 1, 'queryPreOrdersPage must NOT run any fallback query');

  // queryPreOrderPaymentsGroup (note: 1 optional reversal lookup may run on cold cache + 1 primary query; verify NO fallback query!)
  // Run once to prime/ignore reversal error, then verify count === 2 max (1 reversal + 1 primary, never 3).
  activeCalls = 0;
  const payRes = await queryPreOrderPaymentsGroup({
    status: 'pending',
    subBrand: 'GZ',
  });
  indexErrCalls.push({ fn: 'queryPreOrderPaymentsGroup', count: activeCalls });
  assert.deepEqual(payRes, {
    items: [],
    lastDoc: null,
    hasMore: false,
    indexNotice: 'Filter combination needs an index',
  });
  assert.ok(activeCalls <= 2, `queryPreOrderPaymentsGroup must NOT run fallback queries (got ${activeCalls})`);

  // queryPreOrderDueList
  activeCalls = 0;
  const dueRes = await queryPreOrderDueList({
    subBrand: 'GZ',
  });
  indexErrCalls.push({ fn: 'queryPreOrderDueList', count: activeCalls });
  assert.deepEqual(dueRes, {
    items: [],
    lastDoc: null,
    hasMore: false,
    indexNotice: 'Filter combination needs an index',
  });
  assert.equal(activeCalls, 1, 'queryPreOrderDueList must NOT run any fallback query');

  console.log(
    `✓ failed-precondition returns empty + indexNotice with 0 fallback reads (${indexErrCalls
      .map((c) => `${c.fn}=${c.count}`)
      .join(', ')})`
  );

  // Clean up mock handlers & auth stub
  setMeteredFirestoreMockHandlers(null);
  (auth as any).currentUser = null;
}

async function main() {
  setupMockGlobals();
  verifyIndexesJson();
  verifyStaticCodeGuards();
  await verifyMockedRuntimeBehavior();
  console.log('\nALL PART 3 CHECKS PASSED');
  process.exit(0);
}

main().catch((err) => {
  console.error('\nPART 3 VERIFICATION FAILED:', err);
  process.exit(1);
});
