/**
 * Mocked Verification Suite for FIRESTORE READ REDUCTION, PART 6:
 * FINAL SMALL ITEMS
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

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
}

function verifyStaticGuards() {
  // 1. Company Settings: no upfront countSubBrandReferences, limit(1) on delete click, Delete enabled by default
  const settingsSrc = readSrc('src/components/CompanySettingsView.tsx');
  assert.ok(!settingsSrc.includes('countSubBrandReferences'), 'CompanySettingsView must not call countSubBrandReferences on open');
  assert.ok(!settingsSrc.includes('refCountsMap'), 'CompanySettingsView must not hold refCountsMap state');
  assert.ok(
    settingsSrc.includes('const canDelete = !isOnlyActive && isSuperAdmin'),
    'Sub-brand Delete button must be enabled by default for Super Admin (unless only active brand)'
  );

  const subBrandSrc = readSrc('src/firebase/subBrandsRegistry.ts');
  const countBlock = subBrandSrc.slice(
    subBrandSrc.indexOf('export async function countSubBrandReferences'),
    subBrandSrc.indexOf('export async function deleteUnusedSubBrand')
  );
  const limitMatches = countBlock.match(/limit\(1\)/g) || [];
  assert.equal(limitMatches.length, 4, 'countSubBrandReferences must use limit(1) across all 4 collections');
  assert.ok(!countBlock.includes('limit(100)'), 'countSubBrandReferences must not use limit(100)');

  // 2. InvoiceManagement reuses getOrdersPage({ pageSize: 30 })
  const invSrc = readSrc('src/components/InvoiceManagement.tsx');
  assert.ok(!invSrc.includes('getOrders('), 'InvoiceManagement must not call separate getOrders({ limitCount: 40 })');
  assert.ok(
    invSrc.includes('getOrdersPage({ pageSize: 30 })'),
    'InvoiceManagement must reuse getOrdersPage({ pageSize: 30 })'
  );

  // 3. DuePayments Recently Settled uses cached getOrdersPage({ pageSize: 30 })
  const dueSrc = readSrc('src/components/DuePayments.tsx');
  assert.ok(!dueSrc.includes('getOrders('), 'DuePayments must not call uncached getOrders({ limitCount: 60 })');
  const dueMatches = dueSrc.match(/getOrdersPage\(\{ pageSize: 30 \}\)/g) || [];
  assert.equal(dueMatches.length, 2, 'DuePayments must use getOrdersPage({ pageSize: 30 }) in both settled paths');

  // 4. Login lookups deferred lazily in App.tsx
  const appSrc = readSrc('src/App.tsx');
  const loginBlock = appSrc.slice(
    appSrc.indexOf('const loadedLookupsRef = useRef'),
    appSrc.indexOf('// Lazy-load catalog lookup tables')
  );
  assert.ok(!loginBlock.includes('getCategories'), 'Login effect must not call getCategories');
  assert.ok(!loginBlock.includes('getBrands'), 'Login effect must not call getBrands');
  assert.ok(!loginBlock.includes('getProductColors'), 'Login effect must not call getProductColors');
  assert.ok(!loginBlock.includes('getProductModels'), 'Login effect must not call getProductModels');
  assert.ok(
    appSrc.includes('loadedLookupsRef.current.categories') &&
      appSrc.includes('loadedLookupsRef.current.brands') &&
      appSrc.includes('loadedLookupsRef.current.colors') &&
      appSrc.includes('loadedLookupsRef.current.models'),
    'App.tsx must lazily load catalog lookups per screen'
  );

  // 5. All 11 unused subscribeTo* helpers + 4 confirmed unused read helpers removed
  const dbSrc = readSrc('src/firebase/db.ts');
  for (const name of [
    'subscribeToUsers',
    'subscribeToCategories',
    'subscribeToBrands',
    'subscribeToProductColors',
    'subscribeToProductModels',
    'subscribeToProducts',
    'subscribeToCustomers',
    'subscribeToOrders',
    'subscribeToInvoices',
    'subscribeToSuppliers',
    'getProductAttributes',
    'getActiveSuppliers',
  ]) {
    assert.ok(!dbSrc.includes(`function ${name}(`), `${name} must be removed from src/firebase/db.ts`);
  }
  assert.ok(!dbSrc.includes('onSnapshot'), 'src/firebase/db.ts must have zero onSnapshot references left');

  const poSrc = readSrc('src/firebase/preOrderDb.ts');
  for (const name of [
    'subscribeToAccountingPostings',
    'getPreOrdersList',
    'getPreOrderNotifications',
  ]) {
    assert.ok(!poSrc.includes(`function ${name}(`), `${name} must be removed from src/firebase/preOrderDb.ts`);
  }
  assert.ok(!poSrc.includes('onSnapshot'), 'src/firebase/preOrderDb.ts must have zero onSnapshot references left');

  console.log('✓ Static guards passed for all 6 Part 6 items');
}

function makeDocSnap(id: string, data: any) {
  return {
    id,
    exists: () => true,
    data: () => data,
    ref: { id, path: id },
  };
}

function makeQuerySnap(docs: Array<{ id: string; data: any }>) {
  const mapped = docs.map((d) => makeDocSnap(d.id, d.data));
  return {
    docs: mapped,
    empty: mapped.length === 0,
    size: mapped.length,
    metadata: { fromCache: false },
    forEach: (cb: (doc: any) => void) => mapped.forEach(cb),
  };
}

function describeQuery(q: any): { path: string; limitVal?: number } {
  const segs = q?._query?.path?.segments || [];
  return {
    path: Array.isArray(segs) ? segs.join('/') : '',
    limitVal: q?._query?.limit ?? undefined,
  };
}

async function verifyMockedRuntime() {
  const { auth } = await import('../src/firebase/config');
  const { setMeteredFirestoreMockHandlers, resetFirestoreMeter } = await import(
    '../src/firebase/meteredFirestore'
  );
  const { getOrdersPage, getInvoicesPage } = await import('../src/firebase/db');
  const { countSubBrandReferences, deleteUnusedSubBrand } = await import(
    '../src/firebase/subBrandsRegistry'
  );
  const { localStore } = await import('../src/firebase/sessionProfile');

  (auth as any).currentUser = {
    uid: 'test-super-admin',
    email: 'admin@example.com',
    displayName: 'Test Admin',
    stsTokenManager: { accessToken: 'mock-token' },
    getIdToken: async () => 'mock-token',
  };

  // --- TEST 1: countSubBrandReferences uses limit(1) and deleteUnusedSubBrand blocks clearly ---
  const brandQueries: Array<{ path: string; limitVal?: number }> = [];
  setMeteredFirestoreMockHandlers({
    getDocs: async (q) => {
      const desc = describeQuery(q);
      brandQueries.push(desc);
      if (desc.path === 'products' || desc.path === 'orders') {
        return makeQuerySnap([{ id: 'doc-1', data: { subBrand: 'GZ' } }]);
      }
      return makeQuerySnap([]);
    },
  });
  resetFirestoreMeter();
  const refs = await countSubBrandReferences('GZ');
  assert.equal(brandQueries.length, 4);
  for (const bq of brandQueries) {
    assert.equal(bq.limitVal, 1, `Expected limit(1) on ${bq.path}, got ${bq.limitVal}`);
  }
  assert.equal(refs.products, 1);
  assert.equal(refs.orders, 1);
  assert.equal(refs.invoices, 0);
  assert.equal(refs.preOrders, 0);
  await assert.rejects(
    () => deleteUnusedSubBrand('GZ'),
    /Cannot delete GZ: existing records found in Products, Orders/
  );
  console.log('✓ Sub-brand delete check: 4x limit(1) queries only on click, clear blocking message');

  // --- TEST 2: Date-filtered orders and invoices pages cached 5m under date-scoped keys ---
  let orderReads = 0;
  let invoiceReads = 0;
  setMeteredFirestoreMockHandlers({
    getDocs: async (q) => {
      const desc = describeQuery(q);
      if (desc.path === 'orders') {
        orderReads++;
        return makeQuerySnap([{ id: 'o1', data: { createdAt: 1700000000000, subBrand: 'GZ' } }]);
      }
      if (desc.path === 'invoices') {
        invoiceReads++;
        return makeQuerySnap([{ id: 'i1', data: { generatedAt: 1700000000000, subBrand: 'GZ' } }]);
      }
      return makeQuerySnap([]);
    },
  });

  localStore.invalidate('orders_page');
  localStore.invalidate('invoices_page');

  // Unfiltered orders_page reused between OrderManagement, InvoiceManagement, and DuePayments
  orderReads = 0;
  await getOrdersPage({ pageSize: 30 });
  await getOrdersPage({ pageSize: 30 });
  assert.equal(orderReads, 1, `Shared orders_page cache must serve repeat reads with 0 queries (got ${orderReads})`);

  // Date-filtered orders page cached under its own key
  orderReads = 0;
  await getOrdersPage({ pageSize: 30, dateFrom: '2026-12-01', dateTo: '2026-12-10' });
  await getOrdersPage({ pageSize: 30, dateFrom: '2026-12-01', dateTo: '2026-12-10' });
  assert.equal(orderReads, 1, `Date-filtered orders_page must hit cache on repeat (got ${orderReads})`);

  // Different date range gets its own cache key
  await getOrdersPage({ pageSize: 30, dateFrom: '2026-12-11', dateTo: '2026-12-20' });
  assert.equal(orderReads, 2, 'Distinct date range must fetch and cache separately');

  // Date-filtered invoices page cached under its own key
  invoiceReads = 0;
  await getInvoicesPage({ pageSize: 30, dateFrom: '2026-12-01', dateTo: '2026-12-10' });
  await getInvoicesPage({ pageSize: 30, dateFrom: '2026-12-01', dateTo: '2026-12-10' });
  assert.equal(invoiceReads, 1, `Date-filtered invoices_page must hit cache on repeat (got ${invoiceReads})`);

  console.log('✓ Shared orders_page & date-filtered orders/invoices 5m TTL caches verified (0 repeat reads)');

  setMeteredFirestoreMockHandlers(null);
  (auth as any).currentUser = null;
}

async function main() {
  setupMockGlobals();
  verifyStaticGuards();
  await verifyMockedRuntime();
  console.log('\nALL PART 6 CHECKS PASSED');
  process.exit(0);
}

main().catch((err) => {
  console.error('\nPART 6 VERIFICATION FAILED:', err);
  process.exit(1);
});
