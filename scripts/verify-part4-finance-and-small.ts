/**
 * Mocked Verification Suite for FIRESTORE READ REDUCTION, PART 4:
 * FINANCE AND SMALL ITEMS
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
  return store;
}

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
}

function verifyStaticGuards() {
  // 1. Finance Opening Balances
  const openingWizard = readSource('src/components/Finance/FinanceOpeningWizard.tsx');
  assert.ok(
    openingWizard.includes('getInventoryDashboardSummary'),
    'FinanceOpeningWizard must read getInventoryDashboardSummary (1 doc)'
  );
  assert.ok(
    !openingWizard.includes('getProducts('),
    'FinanceOpeningWizard must NOT load the whole product catalog'
  );
  assert.ok(
    openingWizard.includes('Check Existing Payment') && openingWizard.includes('handleCheckExistingPayment'),
    'FinanceOpeningWizard must gate linked pre-order payment lookup behind explicit button click'
  );
  const effectMatch = openingWizard.match(/useEffect\([\s\S]*?\n\s*\}, \[isOpen\]\);/);
  if (effectMatch) {
    assert.ok(
      !effectMatch[0].includes('findExistingPreOrderAdvanceMatch'),
      'FinanceOpeningWizard must NOT auto-run findExistingPreOrderAdvanceMatch on mount/open'
    );
  }

  // 2. Finance Metadata Cache
  const finDbSrc = readSource('src/finance/finDb.ts');
  assert.ok(finDbSrc.includes('FIN_META_CACHE_TTL_MS = 15 * 60 * 1000'), 'finDb must use 15m TTL');
  for (const key of [
    'fin_meta_settings',
    'fin_meta_accounts',
    'fin_meta_categories',
    'fin_meta_couriers',
    'fin_meta_reversed_ids',
  ]) {
    assert.ok(finDbSrc.includes(key), `finDb must persist ${key} in localStore`);
  }

  // 3. Product Permanent Delete Check
  const productMgmt = readSource('src/components/ProductManagement.tsx');
  assert.ok(
    productMgmt.includes('checkProductReferencesQuick'),
    'ProductManagement must use checkProductReferencesQuick for permanent delete check'
  );

  // 4. Supplier Detail & Customer Detail
  const supplierMgmt = readSource('src/components/SupplierManagement.tsx');
  assert.ok(
    supplierMgmt.includes('getStockLogsBySupplier'),
    'SupplierManagement must use getStockLogsBySupplier instead of global stockLogs'
  );
  assert.ok(
    !supplierMgmt.includes('getStockLogs(undefined, 50)'),
    'SupplierManagement must NOT fetch 50 global stockLogs'
  );

  const customerMgmt = readSource('src/components/CustomerManagement.tsx');
  assert.ok(
    customerMgmt.includes("customerDetailTab") && customerMgmt.includes("'preorders'"),
    'CustomerManagement must lazy-load pre-orders only when Pre-Orders tab is opened'
  );

  // 5. Global Search Palette
  const globalSearch = readSource('src/components/GlobalSearchPalette.tsx');
  assert.ok(
    globalSearch.includes('loadCloudSearchEntity'),
    'GlobalSearchPalette must use single-entity loadCloudSearchEntity'
  );
  assert.ok(
    !globalSearch.includes('loadCloudSearchIndex'),
    'GlobalSearchPalette must NOT fire 9-collection loadCloudSearchIndex'
  );

  // 6. Public Tracking Page polling interval & visibility pause
  const trackingPortal = readSource('src/components/PreOrders/PublicTrackingPortal.tsx');
  assert.ok(
    trackingPortal.includes('900_000') || trackingPortal.includes('900000') || trackingPortal.includes('15 * 60 * 1000'),
    'PublicTrackingPortal must poll every 15 minutes (900_000ms)'
  );
  assert.ok(
    trackingPortal.includes('visibilitychange') && trackingPortal.includes('stopPolling'),
    'PublicTrackingPortal must pause polling when tab is hidden'
  );

  // 7. Manual tool read-count confirmations & writeBatch
  const confirmFiles = [
    'src/components/PreOrders/PreOrderIntegrityModal.tsx',
    'src/components/PreOrders/PreOrderOverviewView.tsx',
    'src/components/PreOrders/PaymentManagementView.tsx',
    'src/components/PreOrders/CustomerTrackingLinksView.tsx',
    'src/App.tsx',
  ];
  for (const file of confirmFiles) {
    const src = readSource(file);
    assert.ok(
      src.toLowerCase().includes('will read about'),
      `${file} must show "will read about N documents" confirmation before manual tool execution`
    );
  }

  const dbSrc = readSource('src/firebase/db.ts');
  const deleteCatBlock = dbSrc.slice(dbSrc.indexOf('export async function deleteCategory'), dbSrc.indexOf('export async function deleteCategory') + 2000);
  assert.ok(deleteCatBlock.includes('writeBatch(db)'), 'deleteCategory must use writeBatch(db)');
  assert.ok(!deleteCatBlock.includes('deleteDoc('), 'deleteCategory must NOT use standalone deleteDoc()');

  const migrateBarcodesBlock = dbSrc.slice(dbSrc.indexOf('export async function migrateProductBarcodes'), dbSrc.indexOf('export async function migrateProductBarcodes') + 3500);
  assert.ok(migrateBarcodesBlock.includes('writeBatch(db)'), 'migrateProductBarcodes must use writeBatch(db)');

  const subBrandsSrc = readSource('src/firebase/subBrandsRegistry.ts');
  const reassignBlock = subBrandsSrc.slice(
    subBrandsSrc.indexOf('export async function applyHistoricalBrandReassignment'),
    subBrandsSrc.indexOf('export async function applyHistoricalBrandReassignment') + 3500
  );
  assert.ok(reassignBlock.includes('writeBatch(db)'), 'applyHistoricalBrandReassignment must use writeBatch(db)');

  console.log('✓ Static guards passed for all 7 Part 4 items');
}

function makeDocSnap(id: string, data: any, existsFlag = true) {
  return {
    id,
    exists: () => existsFlag,
    data: () => (existsFlag ? data : undefined),
    ref: { id, path: id },
  };
}

function makeQuerySnap(docs: Array<{ id: string; data: any }>) {
  const mapped = docs.map((d) => makeDocSnap(d.id, d.data, true));
  return {
    docs: mapped,
    empty: mapped.length === 0,
    size: mapped.length,
    forEach: (cb: (doc: any) => void) => mapped.forEach(cb),
  };
}

function describeQuery(q: any): { path: string; where: Array<{ field: string; op: string; value: any }>; limitVal?: number } {
  const segments = q?._query?.path?.segments || q?.path?.split('/') || [];
  const pathStr = Array.isArray(segments) ? segments.join('/') : String(q?.path || '');
  const filters: Array<{ field: string; op: string; value: any }> = [];
  const rawFilters = q?._query?.filters || [];
  for (const f of rawFilters) {
    const fieldSegs = f?.field?.segments || [];
    filters.push({
      field: Array.isArray(fieldSegs) ? fieldSegs.join('.') : String(f?.field || ''),
      op: String(f?.op || ''),
      value: f?.value?.stringValue ?? f?.value?.integerValue ?? f?.value?.booleanValue ?? f?.value,
    });
  }
  const limitVal = q?._query?.limit ?? undefined;
  return { path: pathStr, where: filters, limitVal };
}

function describeRefPath(ref: any): string {
  const segs = ref?._key?.path?.segments || ref?.path?.split('/') || [];
  return Array.isArray(segs) ? segs.join('/') : String(ref?.path || '');
}

async function verifyMockedRuntime(rawStore: Map<string, string>) {
  const { auth } = await import('../src/firebase/config');
  const { setMeteredFirestoreMockHandlers, resetFirestoreMeter } = await import(
    '../src/firebase/meteredFirestore'
  );
  const { localStore } = await import('../src/firebase/sessionProfile');

  (auth as any).currentUser = {
    uid: 'test-super-admin',
    email: 'admin@example.com',
    displayName: 'Test Admin',
    stsTokenManager: { accessToken: 'mock-token' },
    getIdToken: async () => 'mock-token',
  };

  // --- TEST 1: Finance 15m localStore metadata cache (simulated refresh = 0 reads) ---
  // Pre-seed localStore with fresh metadata simulating a prior session before browser refresh.
  localStore.set('fin_meta_settings', {
    id: 'global',
    openingConfirmed: true,
    numberFormat: 'en-IN',
    updatedAt: Date.now(),
  });
  localStore.set('fin_meta_accounts', [
    { id: 'acc-cash', name: 'Cash', type: 'cash', role: 'cash', active: true, openingBalance: 1000, currentBalance: 1000 },
  ]);
  localStore.set('fin_meta_categories', [
    { id: 'cat-sales', name: 'Sales', group: 'income', active: true, isDefault: true },
  ]);
  localStore.set('fin_meta_couriers', [
    { id: 'cour-1', name: 'Steadfast', active: true },
  ]);
  localStore.set('fin_meta_reversed_ids', ['entry-rev-1']);

  const finDb = await import('../src/finance/finDb');
  let finReads = 0;
  setMeteredFirestoreMockHandlers({
    getDoc: async (ref) => {
      finReads++;
      return makeDocSnap('global', { id: 'global', openingConfirmed: true, numberFormat: 'en-IN' });
    },
    getDocs: async (q) => {
      finReads++;
      const d = describeQuery(q);
      if (d.path === 'fin_categories') {
        return makeQuerySnap([{ id: 'cat-sales', data: { name: 'Sales', group: 'income', active: true, isDefault: true } }]);
      }
      return makeQuerySnap([]);
    },
  });

  resetFirestoreMeter();
  const s = await finDb.getFinSettings();
  const a = await finDb.getFinAccounts();
  const c = await finDb.getFinCategories();
  const co = await finDb.getFinCouriers();
  const rev = await finDb.getReversedEntryIdsSet();

  assert.equal(finReads, 0, `Simulated refresh with warm localStore must cost 0 reads (got ${finReads})`);
  assert.equal(s.openingConfirmed, true);
  assert.equal(a.length, 1);
  assert.ok(c.length >= 1);
  assert.equal(co.length, 1);
  assert.ok(rev.has('entry-rev-1'));

  // Invalidate ONLY categories; other 4 keys must remain warm in localStore
  finDb.invalidateFinCache(['categories']);
  assert.equal(localStore.getFresh('fin_meta_categories', 15 * 60 * 1000), null, 'categories cache must be cleared');
  assert.ok(localStore.getFresh('fin_meta_settings', 15 * 60 * 1000), 'settings cache must stay warm');
  assert.ok(localStore.getFresh('fin_meta_accounts', 15 * 60 * 1000), 'accounts cache must stay warm');
  assert.ok(localStore.getFresh('fin_meta_couriers', 15 * 60 * 1000), 'couriers cache must stay warm');
  assert.ok(localStore.getFresh('fin_meta_reversed_ids', 15 * 60 * 1000), 'reversedIds cache must stay warm');

  // Re-reading all 5 must trigger ONLY 1 query (categories)
  finReads = 0;
  await finDb.getFinSettings();
  await finDb.getFinAccounts();
  await finDb.getFinCategories();
  await finDb.getFinCouriers();
  await finDb.getReversedEntryIdsSet();
  assert.equal(finReads, 1, `Only invalidated categories should re-read Firestore (got ${finReads})`);
  console.log('✓ finDb 15m localStore metadata cache: 0 reads on simulated refresh, single-key invalidation = 1 read');

  // --- TEST 2: checkProductReferencesQuick ---
  const { checkProductReferencesQuick, getStockLogsBySupplier } = await import('../src/firebase/db');
  let delQueries: Array<{ path: string; limitVal?: number; where: any[] }> = [];
  setMeteredFirestoreMockHandlers({
    getDocs: async (q) => {
      const desc = describeQuery(q);
      delQueries.push(desc);
      return makeQuerySnap([]);
    },
  });

  // 2a. referenceCount === 0 -> 0 reads
  localStore.invalidate('orders');
  localStore.invalidate('invoices');
  const zeroRes = await checkProductReferencesQuick('prod-new', { referenceCount: 0 });
  assert.deepEqual(zeroRes, { ordersCount: 0, invoicesCount: 0, logsCount: 0 });
  assert.equal(delQueries.length, 0, 'referenceCount === 0 must trigger 0 Firestore queries');

  // 2b. uncached miss -> max 3 limit(1) queries
  delQueries = [];
  const missRes = await checkProductReferencesQuick('prod-1', {});
  assert.deepEqual(missRes, { ordersCount: 0, invoicesCount: 0, logsCount: 0 });
  assert.equal(delQueries.length, 3, `Uncached delete check must issue exactly 3 queries (got ${delQueries.length})`);
  for (const dq of delQueries) {
    assert.equal(dq.limitVal, 1, `Delete check query on ${dq.path} must use limit(1) (got ${dq.limitVal})`);
  }
  console.log('✓ checkProductReferencesQuick: 0 reads with referenceCount=0, 3x limit(1) on uncached miss');

  // --- TEST 3: getStockLogsBySupplier ---
  let supplierQueries: Array<{ path: string; where: Array<{ field: string; op: string; value: any }> }> = [];
  setMeteredFirestoreMockHandlers({
    getDocs: async (q) => {
      const desc = describeQuery(q);
      supplierQueries.push(desc);
      return makeQuerySnap([
        { id: 'log-1', data: { supplierName: 'Acme Corp', timestamp: 100, action: 'in' } },
        { id: 'log-2', data: { supplierName: 'Acme Corp', timestamp: 300, action: 'in' } },
      ]);
    },
  });
  const logs = await getStockLogsBySupplier('Acme Corp', 50, true);
  assert.equal(supplierQueries.length, 1);
  assert.equal(supplierQueries[0].path, 'stockLogs');
  assert.ok(
    supplierQueries[0].where.some((w) => w.field === 'supplierName' && w.value === 'Acme Corp'),
    'getStockLogsBySupplier must filter by supplierName'
  );
  assert.equal(logs[0].id, 'log-2', 'getStockLogsBySupplier must sort descending by timestamp');
  console.log('✓ getStockLogsBySupplier: single supplierName-filtered query sorted descending');

  // --- TEST 4: getPreOrdersByCustomer skips phone query when customerId returns results ---
  const { getPreOrdersByCustomer, runPreOrderIntegrityCheck } = await import('../src/firebase/preOrderDb');
  let custQueries: Array<{ where: Array<{ field: string; value: any }> }> = [];
  setMeteredFirestoreMockHandlers({
    getDocs: async (q) => {
      const desc = describeQuery(q);
      custQueries.push(desc);
      const hasCustomerId = desc.where.some((w) => w.field === 'customerId' && w.value === 'cust-hit');
      if (hasCustomerId) {
        return makeQuerySnap([{ id: 'po-1', data: { customerId: 'cust-hit', createdAt: 500 } }]);
      }
      return makeQuerySnap([]);
    },
  });

  const hitPreOrders = await getPreOrdersByCustomer('cust-hit', '01712345678');
  assert.equal(hitPreOrders.length, 1);
  assert.equal(custQueries.length, 1, 'Must skip customerPhone query when customerId returns results');

  custQueries = [];
  await getPreOrdersByCustomer('cust-miss', '01712345678');
  assert.equal(custQueries.length, 2, 'Must run customerPhone fallback when customerId returns 0 docs');
  console.log('✓ getPreOrdersByCustomer: 1 query on customerId hit, 2 queries only on miss');

  // --- TEST 5: runPreOrderIntegrityCheck skips subcollections for cleanly reconciled orders ---
  const subCollectionPathsRead: string[] = [];
  const cleanOrder = {
    preOrderNumber: 'PO-CLEAN-1',
    status: 'Advance Received',
    items: [{ qty: 2, unitPrice: 500 }],
    totalQty: 2,
    totalAmount: 1000,
    advancePaid: 400,
    dueAmount: 600,
    refundedAmount: 0,
    pendingAmount: 0,
    stockReceived: false,
    stockReceivedQty: 0,
  };
  const suspectOrder = {
    preOrderNumber: 'PO-SUSPECT-1',
    status: 'Advance Received',
    items: [{ qty: 1, unitPrice: 1000 }],
    totalQty: 1,
    totalAmount: 1000,
    advancePaid: 200,
    dueAmount: 500, // Mismatch: 1000 - 200 != 500
    refundedAmount: 0,
    pendingAmount: 0,
    stockReceived: false,
    stockReceivedQty: 0,
  };

  setMeteredFirestoreMockHandlers({
    getDocs: async (q) => {
      const desc = describeQuery(q);
      if (desc.path.includes('/payments') || desc.path.includes('/receipts')) {
        subCollectionPathsRead.push(desc.path);
        return makeQuerySnap([]);
      }
      if (desc.path === 'preOrders') {
        return makeQuerySnap([
          { id: 'po-clean', data: cleanOrder },
          { id: 'po-suspect', data: suspectOrder },
        ]);
      }
      if (desc.path === 'accountingPostings') {
        return makeQuerySnap([
          { id: 'post-clean-1', data: { preOrderId: 'po-clean', customerAdvanceDelta: 400 } },
        ]);
      }
      return makeQuerySnap([]);
    },
    getDoc: async (ref) => {
      const p = describeRefPath(ref);
      if (p.includes('/private/cost')) {
        subCollectionPathsRead.push(p);
      }
      return makeDocSnap('cost', {}, false);
    },
  });

  const report = await runPreOrderIntegrityCheck();
  assert.ok(report, 'Integrity check must return a report');
  const cleanSubReads = subCollectionPathsRead.filter((p) => p.includes('po-clean'));
  const suspectSubReads = subCollectionPathsRead.filter((p) => p.includes('po-suspect'));
  assert.equal(cleanSubReads.length, 0, `Clean order must NOT read subcollections (got ${cleanSubReads.join(', ')})`);
  assert.ok(suspectSubReads.length > 0, 'Suspect order MUST read subcollections for deep audit');
  console.log(
    `✓ runPreOrderIntegrityCheck: clean order subcollection reads=0, suspect order subcollection reads=${suspectSubReads.length}`
  );

  // Cleanup
  setMeteredFirestoreMockHandlers(null);
  (auth as any).currentUser = null;
  void rawStore;
}

async function main() {
  const rawStore = setupMockGlobals();
  verifyStaticGuards();
  await verifyMockedRuntime(rawStore);
  console.log('\nALL PART 4 CHECKS PASSED');
  process.exit(0);
}

main().catch((err) => {
  console.error('\nPART 4 VERIFICATION FAILED:', err);
  process.exit(1);
});
