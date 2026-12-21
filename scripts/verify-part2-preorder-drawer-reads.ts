/**
 * Mocked Verification Suite for FIRESTORE READ REDUCTION, PART 2: PRE-ORDER DETAIL DRAWER
 *
 * Strictly offline — NO production Firestore access.
 * Verifies:
 *  1. Static guards:
 *     - PreOrderDetailDrawer opens with getPreOrderFullDetail (includeAudit: false) ONLY.
 *     - preOrderAudit, preOrderSupplierPayments, receipts, and accountingPostings are lazy-loaded per tab/section.
 *     - PreOrderShipmentTab is only mounted when activeTab === 'shipment' and uses cached getters.
 *     - firestore.indexes.json contains preOrderSupplierPayments (preOrderIds CONTAINS, createdAt DESC).
 *     - getPreOrderSupplierPayments no longer fires two parallel queries on normal orders.
 *  2. Mocked runtime verification:
 *     - Drawer open (getPreOrderFullDetail) = <= 4 reads/queries (preOrders/{id}, payments limit 100, statusHistory limit 50, private/cost).
 *     - Re-opening the same order within 2 minutes = 0 reads/queries.
 *     - Each tab click (Audit, Supplier, Shipment) and section open (Receipts, Accounting Postings) loads ONLY its own data once; clicking again within 2 minutes = 0 queries.
 *     - Shipment tab loads its 3 queries (shipment/details, shipmentDocs, shipmentEvents) once and re-opening within 2 minutes = 0 queries.
 *     - preOrderSupplierPayments query runs strictly 1 array-contains query when preOrderIds records exist, and uses one-time safe fallback ONLY for legacy orders without preOrderIds (never re-runs fallback on empty orders).
 *     - Invalidating one order's cache after a payment/status/shipment write leaves other orders' caches warm (0 reads on the other order).
 *     - Cache entries expire after 2 minutes (PRE_ORDER_DETAIL_CACHE_TTL_MS = 120_000 ms).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Polyfill browser-ish globals required by firebase modules in Node.js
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

function unwrapFirestoreValue(v: any): any {
  if (!v || typeof v !== 'object') return v;
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('stringValue' in v) return String(v.stringValue);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('nullValue' in v) return null;
  if (v.arrayValue?.values) return v.arrayValue.values.map(unwrapFirestoreValue);
  return v;
}

function verifyStaticDrawerGuards() {
  const root = process.cwd();
  const drawerSrc = fs.readFileSync(path.join(root, 'src/components/PreOrders/PreOrderDetailDrawer.tsx'), 'utf8');
  const shipmentSrc = fs.readFileSync(path.join(root, 'src/components/PreOrders/PreOrderShipmentTab.tsx'), 'utf8');
  const preOrderDbSrc = fs.readFileSync(path.join(root, 'src/firebase/preOrderDb.ts'), 'utf8');
  const indexesJson = JSON.parse(fs.readFileSync(path.join(root, 'firestore.indexes.json'), 'utf8'));

  // 1. loadDetail must pass includeAudit: false and must NOT call supplierPayments/receipts/accountingPostings
  assert.ok(
    drawerSrc.includes('includeAudit: false'),
    'PreOrderDetailDrawer must pass includeAudit: false to getPreOrderFullDetail'
  );
  assert.ok(
    !drawerSrc.includes("const [supPays, rcptList, postingList] = await Promise.all"),
    'PreOrderDetailDrawer must NOT eagerly fetch supplier payments, receipts, and accounting postings on open'
  );

  // 2. PreOrderShipmentTab must only mount when activeTab === 'shipment'
  assert.match(
    drawerSrc,
    /activeTab\s*===\s*'shipment'\s*&&\s*\(\s*<PreOrderShipmentTab/,
    'PreOrderShipmentTab must only render when activeTab === "shipment"'
  );

  // 3. No parallel double-query inside getPreOrderSupplierPayments
  assert.ok(
    !preOrderDbSrc.includes('const [byArraySnap, bySingleSnap] = await Promise.all'),
    'getPreOrderSupplierPayments must NOT run two parallel queries'
  );

  // 4. Composite index exists for preOrderIds array-contains + createdAt desc
  const hasArrayContainsIndex = (indexesJson.indexes || []).some(
    (idx: any) =>
      idx.collectionGroup === 'preOrderSupplierPayments' &&
      Array.isArray(idx.fields) &&
      idx.fields.some((f: any) => f.fieldPath === 'preOrderIds' && f.arrayConfig === 'CONTAINS') &&
      idx.fields.some((f: any) => f.fieldPath === 'createdAt' && f.order === 'DESCENDING')
  );
  assert.ok(
    hasArrayContainsIndex,
    'firestore.indexes.json must include preOrderSupplierPayments (preOrderIds CONTAINS, createdAt DESC)'
  );

  // 5. Shipment tab uses invalidation helper instead of forcing full parent reloads
  assert.ok(
    shipmentSrc.includes('invalidatePreOrderDetailCache'),
    'PreOrderShipmentTab must invalidate only the edited order cache on writes'
  );

  console.log('✓ Static guards passed: lazy tabs, no parallel supplier query, index present');
}

async function verifyMockedRuntimeBehavior() {
  const { auth } = await import('../src/firebase/config');
  const { setMeteredFirestoreMockHandlers } = await import('../src/firebase/meteredFirestore');
  const {
    PRE_ORDER_DETAIL_CACHE_TTL_MS,
    addPreOrderSupplierPayment,
    getPreOrderAccountingPostings,
    getPreOrderAuditLogs,
    getPreOrderFullDetail,
    getPreOrderReceipts,
    getPreOrderShipment,
    getPreOrderShipmentDocs,
    getPreOrderShipmentEvents,
    getPreOrderSupplierPayments,
    invalidatePreOrderDetailCache,
    reversePreOrderSupplierPayment,
  } = await import('../src/firebase/preOrderDb');

  assert.equal(PRE_ORDER_DETAIL_CACHE_TTL_MS, 2 * 60_000, 'Cache TTL must be exactly 2 minutes (120,000 ms)');

  const origUserDesc = Object.getOwnPropertyDescriptor(auth, 'currentUser');
  Object.defineProperty(auth, 'currentUser', {
    value: {
      uid: 'uid-sa',
      email: 'skyautomationtech@gmail.com',
      displayName: 'Super Admin',
      getIdToken: async () => 'mock-token',
      getIdTokenResult: async () => ({ claims: { role: 'superadmin' } }),
      _stopProactiveRefresh: () => {},
      _startProactiveRefresh: () => {},
    },
    configurable: true,
  });

  // Simulated Firestore store
  const store = new Map<string, Record<string, any>>();
  const seed = (p: string, data: Record<string, any>) => store.set(p, data);

  // Order A: modern order with preOrderIds-tagged supplier payment
  seed('preOrders/po-A', {
    id: 'po-A',
    preOrderNumber: 'PO-001',
    subBrand: 'GZ',
    customerName: 'Alice',
    customerPhone: '01700000001',
    status: 'ordered',
    totalQty: 2,
    items: [{ itemId: 'i-1', productName: 'Relay', qty: 2, sellingUnitPrice: 1000 }],
    subtotal: 2000,
    totalAmount: 2000,
    advancePaid: 500,
    dueAmount: 1500,
    stockReceivedQty: 1,
    createdAt: 1_700_000_000_000,
  });
  seed('preOrders/po-A/private/cost', { preOrderId: 'po-A', chinaUnitCost: 400, shippingCost: 150, expectedProfit: 1050 });
  seed('preOrders/po-A/payments/pay-1', { preOrderId: 'po-A', amount: 500, type: 'advance', status: 'verified', createdAt: 1_700_000_001_000 });
  seed('preOrders/po-A/statusHistory/h-1', { preOrderId: 'po-A', toStatus: 'ordered', timestamp: 1_700_000_001_000 });
  seed('preOrders/po-A/receipts/rcpt-1', { preOrderId: 'po-A', receivedQty: 1, damagedQty: 0, receivedAt: 1_700_000_002_000 });
  seed('preOrders/po-A/shipment/details', { preOrderId: 'po-A', shippingMethod: 'Air', trackingNumber: 'AWB-123' });
  seed('preOrders/po-A/shipmentDocs/doc-1', { preOrderId: 'po-A', fileName: 'inv.pdf', isDeleted: false, uploadedAt: 1_700_000_002_000 });
  seed('preOrders/po-A/shipmentEvents/evt-1', { preOrderId: 'po-A', text: 'Dispatched', timestamp: 1_700_000_002_000 });
  seed('preOrderAudit/aud-1', { preOrderId: 'po-A', action: 'CREATED', summary: 'Created', timestamp: 1_700_000_001_000 });
  seed('accountingPostings/post-1', { preOrderId: 'po-A', type: 'advance_verified', timestamp: 1_700_000_001_000 });
  seed('preOrderSupplierPayments/sp-modern', {
    preOrderId: 'po-A',
    preOrderIds: ['po-A'],
    allocations: [{ preOrderId: 'po-A', preOrderNumber: 'PO-001', amountBdt: 300 }],
    supplierId: 'sup-1',
    supplierName: 'Shenzhen Co',
    amount: 300,
    amountBdt: 300,
    currency: 'BDT',
    type: 'payment',
    method: 'Bank Transfer',
    createdAt: 1_700_000_003_000,
  });

  // Order B: legacy order whose supplier payment lacks preOrderIds
  seed('preOrders/po-B', {
    id: 'po-B',
    preOrderNumber: 'PO-002',
    subBrand: 'GZ',
    customerName: 'Bob',
    status: 'ordered',
    totalQty: 1,
    items: [{ itemId: 'i-1', productName: 'Sensor', qty: 1, sellingUnitPrice: 800 }],
    createdAt: 1_700_000_000_000,
  });
  seed('preOrderSupplierPayments/sp-legacy', {
    preOrderId: 'po-B',
    // intentionally NO preOrderIds field
    supplierId: 'sup-1',
    supplierName: 'Shenzhen Co',
    amount: 200,
    amountBdt: 200,
    currency: 'BDT',
    type: 'payment',
    method: 'Cash',
    createdAt: 1_700_000_004_000,
  });

  // Order C: order with zero supplier payments
  seed('preOrders/po-C', {
    id: 'po-C',
    preOrderNumber: 'PO-003',
    subBrand: 'GZ',
    customerName: 'Carol',
    status: 'draft',
    totalQty: 1,
    items: [{ itemId: 'i-1', productName: 'Switch', qty: 1, sellingUnitPrice: 500 }],
    createdAt: 1_700_000_000_000,
  });

  seed('fin_settings/config', {
    openingDate: '2026-12-01',
    defaultCashAccountId: 'cash',
    legacyAccountingPostingsEnabled: false,
    autoPosting: { supplierPayments: false },
  });

  const readLog: Array<{ op: 'getDoc' | 'getDocs'; target: string; filters?: string[]; limit?: number }> = [];

  const listByCollection = (col: string) => {
    const out: Array<{ id: string; data: () => Record<string, any> }> = [];
    const prefix = `${col}/`;
    for (const [k, v] of store.entries()) {
      if (!k.startsWith(prefix)) continue;
      const rest = k.slice(prefix.length);
      if (rest.includes('/')) continue; // direct children only
      out.push({ id: rest, data: () => ({ ...v }) });
    }
    return out;
  };

  setMeteredFirestoreMockHandlers({
    getDocFromCache: async () => {
      throw new Error('cache miss');
    },
    getDoc: async (ref: any) => {
      const p = String(ref?.path || '');
      readLog.push({ op: 'getDoc', target: p });
      const val = store.get(p);
      return {
        exists: () => Boolean(val),
        id: p.split('/').pop(),
        metadata: { fromCache: false },
        data: () => (val ? { ...val } : null),
      };
    },
    getDocs: async (q: any) => {
      const col = (q?._query?.path?.segments || []).join('/') || 'unknown';
      const filters: any[] = q?._query?.filters || [];
      const filterDesc = filters.map((f) => {
        const field = f?.field?.segments?.join('.') || '';
        const op = String(f?.op || '');
        const val = unwrapFirestoreValue(f?.value);
        return `${field} ${op} ${JSON.stringify(val)}`;
      });
      const lim = Number(q?._query?.limit ?? 0) || undefined;
      readLog.push({ op: 'getDocs', target: col, filters: filterDesc, limit: lim });

      let rows = listByCollection(col);
      for (const f of filters) {
        const field = f?.field?.segments?.join('.') || '';
        const op = String(f?.op || '');
        const val = unwrapFirestoreValue(f?.value);
        if (!field) continue;
        if (op === 'EQUAL' || op === '==') {
          rows = rows.filter((r) => r.data()?.[field] === val);
        } else if (op === 'ARRAY_CONTAINS' || op === 'array-contains') {
          rows = rows.filter((r) => {
            const arr = r.data()?.[field];
            return Array.isArray(arr) && arr.includes(val);
          });
        }
      }
      if (lim && lim > 0) rows = rows.slice(0, lim);
      return {
        empty: rows.length === 0,
        size: rows.length,
        metadata: { fromCache: false },
        docs: rows,
        forEach: (cb: any) => rows.forEach((d) => cb(d)),
      };
    },
    runTransaction: async (_db: any, fn: (txn: any) => Promise<any>) => {
      const staged: Array<() => void> = [];
      const txn = {
        get: async (ref: any) => {
          const p = String(ref?.path || '');
          readLog.push({ op: 'getDoc', target: p });
          const val = store.get(p);
          return {
            exists: () => Boolean(val),
            id: p.split('/').pop(),
            metadata: { fromCache: false },
            data: () => (val ? { ...val } : null),
          };
        },
        set: (ref: any, data: any, opts?: any) => {
          const p = String(ref?.path || '');
          staged.push(() => {
            const prev = opts?.merge ? store.get(p) || {} : {};
            store.set(p, { ...prev, ...data });
          });
        },
        update: (ref: any, data: any) => {
          const p = String(ref?.path || '');
          staged.push(() => {
            const prev = store.get(p) || {};
            store.set(p, { ...prev, ...data });
          });
        },
        delete: (ref: any) => {
          const p = String(ref?.path || '');
          staged.push(() => store.delete(p));
        },
      };
      const res = await fn(txn);
      staged.forEach((apply) => apply());
      return res;
    },
  });

  const origNow = Date.now;
  let fakeNow = 1_700_001_000_000;
  Date.now = () => fakeNow;

  try {
    invalidatePreOrderDetailCache();

    // ---------------------------------------------------------
    // 1. Drawer open: <= 4 reads/queries, NO audit/supplier/receipts/postings/shipment
    // ---------------------------------------------------------
    readLog.length = 0;
    const detailA = await getPreOrderFullDetail('po-A', {
      canViewProfit: true,
      canViewSupplier: true,
      canViewAudit: true,
      includeAudit: false,
    });
    assert.ok(detailA);
    assert.equal(readLog.length, 4, `Drawer open (with private/cost permission) must run exactly 4 ops, got ${readLog.length}: ${JSON.stringify(readLog)}`);
    assert.equal(readLog.find((r) => r.target === 'preOrders/po-A/payments')?.limit, 100);
    assert.equal(readLog.find((r) => r.target === 'preOrders/po-A/statusHistory')?.limit, 50);
    assert.equal(readLog.some((r) => r.target === 'preOrderAudit'), false, 'Audit must NOT load on drawer open');
    assert.equal(readLog.some((r) => r.target === 'preOrderSupplierPayments'), false, 'Supplier payments must NOT load on drawer open');
    assert.equal(readLog.some((r) => r.target.includes('receipts')), false, 'Receipts must NOT load on drawer open');
    assert.equal(readLog.some((r) => r.target === 'accountingPostings'), false, 'Accounting postings must NOT load on drawer open');
    assert.equal(readLog.some((r) => r.target.includes('shipment')), false, 'Shipment data must NOT load on drawer open');
    assert.equal(detailA.auditLogs.length, 0);

    // ---------------------------------------------------------
    // 2. Re-open same order within 2 minutes = 0 queries
    // ---------------------------------------------------------
    readLog.length = 0;
    fakeNow += 60_000; // +1 min (< 2 min TTL)
    const detailAAgain = await getPreOrderFullDetail('po-A', {
      canViewProfit: true,
      canViewSupplier: true,
      canViewAudit: true,
      includeAudit: false,
    });
    assert.ok(detailAAgain);
    assert.equal(readLog.length, 0, `Re-opening same order within 2 minutes must cost 0 reads, got ${readLog.length}`);

    // ---------------------------------------------------------
    // 3. Each tab / section click loads ONLY its own data once
    // ---------------------------------------------------------
    // Audit tab
    readLog.length = 0;
    const audits = await getPreOrderAuditLogs('po-A', 50);
    assert.equal(audits.length, 1);
    assert.equal(readLog.length, 1);
    assert.equal(readLog[0].target, 'preOrderAudit');
    readLog.length = 0;
    await getPreOrderAuditLogs('po-A', 50);
    assert.equal(readLog.length, 0, 'Re-clicking Audit tab within 2 min = 0 queries');

    // Supplier tab (modern record WITH preOrderIds -> strictly 1 array-contains query!)
    readLog.length = 0;
    const supModern = await getPreOrderSupplierPayments('po-A', 50);
    assert.equal(supModern.length, 1);
    assert.equal(readLog.length, 1, `Modern supplier payments must run strictly 1 query, got ${readLog.length}: ${JSON.stringify(readLog)}`);
    assert.equal(readLog[0].target, 'preOrderSupplierPayments');
    assert.ok(readLog[0].filters?.some((f) => f.includes('preOrderIds') && f.toLowerCase().includes('contains')));
    readLog.length = 0;
    await getPreOrderSupplierPayments('po-A', 50);
    assert.equal(readLog.length, 0, 'Re-clicking Supplier tab within 2 min = 0 queries');

    // Receipts section
    readLog.length = 0;
    const rcpts = await getPreOrderReceipts('po-A', 25);
    assert.equal(rcpts.length, 1);
    assert.equal(readLog.length, 1);
    assert.equal(readLog[0].target, 'preOrders/po-A/receipts');
    readLog.length = 0;
    await getPreOrderReceipts('po-A', 25);
    assert.equal(readLog.length, 0, 'Re-opening Receipts within 2 min = 0 queries');

    // Accounting postings section
    readLog.length = 0;
    const postings = await getPreOrderAccountingPostings('po-A', 50);
    assert.equal(postings.length, 1);
    assert.equal(readLog.length, 1);
    assert.equal(readLog[0].target, 'accountingPostings');
    readLog.length = 0;
    await getPreOrderAccountingPostings('po-A', 50);
    assert.equal(readLog.length, 0, 'Re-opening Accounting Postings within 2 min = 0 queries');

    // Shipment tab (3 queries once, 0 on re-open within 2 min)
    readLog.length = 0;
    const [shp, shpDocs, shpEvts] = await Promise.all([
      getPreOrderShipment('po-A'),
      getPreOrderShipmentDocs('po-A', false),
      getPreOrderShipmentEvents('po-A', 100),
    ]);
    assert.ok(shp);
    assert.equal(shpDocs.length, 1);
    assert.equal(shpEvts.length, 1);
    assert.equal(readLog.length, 3, `Shipment tab must run exactly 3 queries on first open, got ${readLog.length}`);
    readLog.length = 0;
    await Promise.all([
      getPreOrderShipment('po-A'),
      getPreOrderShipmentDocs('po-A', false),
      getPreOrderShipmentEvents('po-A', 100),
    ]);
    assert.equal(readLog.length, 0, 'Re-opening Shipment tab within 2 min = 0 queries');

    // ---------------------------------------------------------
    // 4. Legacy supplier payment fallback (one-time safe fallback per order)
    // ---------------------------------------------------------
    readLog.length = 0;
    const supLegacy = await getPreOrderSupplierPayments('po-B', 50);
    assert.equal(supLegacy.length, 1, 'Legacy supplier payment without preOrderIds must still be found');
    assert.equal(supLegacy[0].id, 'sp-legacy');
    assert.equal(readLog.length, 2, 'First lookup of legacy-only order runs primary + 1 one-time fallback');

    // Empty order C: fallback runs once on first lookup, then NEVER again after cache expires
    readLog.length = 0;
    const supEmpty1 = await getPreOrderSupplierPayments('po-C', 50);
    assert.equal(supEmpty1.length, 0);
    assert.equal(readLog.length, 2, 'First lookup of empty order runs primary + 1 one-time fallback');
    fakeNow += PRE_ORDER_DETAIL_CACHE_TTL_MS + 1000; // expire 2-min cache
    readLog.length = 0;
    const supEmpty2 = await getPreOrderSupplierPayments('po-C', 50);
    assert.equal(supEmpty2.length, 0);
    assert.equal(readLog.length, 1, 'After 2-min TTL, empty order MUST NOT re-run legacy fallback (only 1 primary query)');

    // ---------------------------------------------------------
    // 5. New & reversed supplier payment ALWAYS write preOrderIds
    // ---------------------------------------------------------
    const newPayId = await addPreOrderSupplierPayment(
      {
        supplierId: 'sup-1',
        supplierName: 'Shenzhen Co',
        amount: 100,
        currency: 'BDT',
        amountBdt: 100,
        method: 'Cash',
        date: '2026-12-21',
        idempotencyKey: 'TEST-KEY-1',
        preOrderId: 'po-C',
        preOrderNumber: 'PO-003',
      },
      { id: 'uid-sa', name: 'Super Admin', role: 'superadmin' }
    );
    assert.deepEqual(store.get(`preOrderSupplierPayments/${newPayId}`)?.preOrderIds, ['po-C']);

    const revPayId = await reversePreOrderSupplierPayment(
      newPayId,
      'Test reversal',
      { id: 'uid-sa', name: 'Super Admin', role: 'superadmin' }
    );
    assert.deepEqual(store.get(`preOrderSupplierPayments/${revPayId}`)?.preOrderIds, ['po-C']);

    // ---------------------------------------------------------
    // 6. Per-order invalidation leaves other orders warm
    // ---------------------------------------------------------
    fakeNow = 1_700_005_000_000;
    await getPreOrderFullDetail('po-A', { canViewProfit: true, canViewSupplier: true });
    await getPreOrderFullDetail('po-B', { canViewProfit: false, canViewSupplier: false });

    // Invalidate ONLY po-A
    invalidatePreOrderDetailCache('po-A');
    readLog.length = 0;
    const detailBAgain = await getPreOrderFullDetail('po-B', { canViewProfit: false, canViewSupplier: false });
    assert.ok(detailBAgain);
    assert.equal(readLog.length, 0, 'Invalidating po-A must NOT invalidate po-B cache');

    const detailAAfterInv = await getPreOrderFullDetail('po-A', { canViewProfit: true, canViewSupplier: true });
    assert.ok(detailAAfterInv);
    assert.equal(readLog.length, 4, 'Invalidated po-A must re-fetch its 4 core reads');

    // ---------------------------------------------------------
    // 7. No-profit/no-supplier staff only runs 3 reads on drawer open
    // ---------------------------------------------------------
    invalidatePreOrderDetailCache('po-B');
    readLog.length = 0;
    const staffDetail = await getPreOrderFullDetail('po-B', { canViewProfit: false, canViewSupplier: false });
    assert.ok(staffDetail);
    assert.equal(readLog.length, 3, 'Staff without profit/supplier permission must run only 3 reads (no private/cost)');

    console.log(
      '✓ Mocked runtime verification passed: open<=4 (3 without cost), tabs lazy & cached 2m, reopen=0, supplier query merged (1 query + 1x safe legacy fallback)'
    );
  } finally {
    Date.now = origNow;
    invalidatePreOrderDetailCache();
    setMeteredFirestoreMockHandlers(null);
    if (origUserDesc) {
      Object.defineProperty(auth, 'currentUser', origUserDesc);
    } else {
      delete (auth as any).currentUser;
    }
  }
}

async function main() {
  setupMockGlobals();
  verifyStaticDrawerGuards();
  await verifyMockedRuntimeBehavior();
  console.log('\nALL PART 2 VERIFICATION CHECKS PASSED.');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('PART 2 TEST FAILED:', err);
    process.exit(1);
  });
