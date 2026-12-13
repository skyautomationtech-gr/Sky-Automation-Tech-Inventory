import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { auth } from '../src/firebase/config';
import {
  addProductColor,
  addProductModel,
  dbCache,
  findInvoiceForVerification,
  localStore,
} from '../src/firebase/db';
import {
  getUserProfile,
} from '../src/firebase/sessionProfile';
import {
  resetCircuitBreaker,
  resetFirestoreMeter,
  setMeteredFirestoreMockHandlers,
} from '../src/firebase/meteredFirestore';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
  };
}

function emptySnap(fromCache = false) {
  return {
    empty: true,
    size: 0,
    metadata: { fromCache },
    docs: [],
    forEach: () => {},
  };
}

async function testFindInvoiceForVerificationTargeted() {
  resetCircuitBreaker();
  resetFirestoreMeter();
  dbCache.invoices = null;
  dbCache.orders = null;
  localStore.invalidate('invoices');
  localStore.invalidate('orders');

  const origCurrentUser = auth.currentUser;
  Object.defineProperty(auth, 'currentUser', {
    value: { uid: 'uid-admin', email: 'admin@sat.local' },
    configurable: true,
  });

  const ops: Array<{ op: string; col: string; serializedQuery?: string }> = [];

  setMeteredFirestoreMockHandlers({
    getDocs: async (q: any) => {
      const col = q?._query?.path?.segments?.join('/') || 'unknown';
      ops.push({ op: 'getDocs', col, serializedQuery: JSON.stringify(q?._query || {}) });
      if (col === 'invoices') {
        const docData = {
          invoiceNumber: 'INV-9001',
          orderId: 'ord-9001',
          totalAmount: 4500,
          customerName: 'Targeted Client',
        };
        return {
          empty: false,
          size: 1,
          metadata: { fromCache: false },
          docs: [{ id: 'inv-doc-1', data: () => docData }],
          forEach: (cb: any) => cb({ id: 'inv-doc-1', data: () => docData }),
        };
      }
      return emptySnap(false);
    },
    getDoc: async (ref: any) => {
      const p = ref?.path || 'unknown';
      ops.push({ op: 'getDoc', col: p });
      if (p === 'orders/ord-9001') {
        return {
          exists: () => true,
          id: 'ord-9001',
          metadata: { fromCache: false },
          data: () => ({ id: 'ord-9001', customerName: 'Targeted Client', totalAmount: 4500 }),
        };
      }
      return { exists: () => false, id: p.split('/').pop(), metadata: { fromCache: false }, data: () => null };
    },
    getDocFromCache: async () => ({ exists: () => false, metadata: { fromCache: true }, data: () => null }),
    getDocsFromCache: async () => emptySnap(true),
  });

  try {
    const res = await findInvoiceForVerification('INV-9001');
    assert.equal(res.invoice?.id, 'inv-doc-1');
    assert.equal(res.invoice?.invoiceNumber, 'INV-9001');
    assert.equal(res.order?.id, 'ord-9001');

    // Must do at most 1 getDocs(invoices, where, limit(1)) and 1 getDoc(orders/ord-9001)
    assert.equal(ops.filter((o) => o.op === 'getDocs').length, 1);
    assert.equal(ops.filter((o) => o.op === 'getDoc').length, 1);
    assert.ok(ops[0].serializedQuery?.includes('invoiceNumber'), 'Invoice query must filter by invoiceNumber');

    // Verify local cache hit causes 0 extra reads
    dbCache.invoices = [res.invoice!];
    dbCache.orders = [res.order!];
    const opsBeforeCacheHit = ops.length;
    const cachedRes = await findInvoiceForVerification('INV-9001');
    assert.equal(cachedRes.invoice?.id, 'inv-doc-1');
    assert.equal(ops.length, opsBeforeCacheHit, 'Cached invoice lookup must perform 0 Firestore reads');
  } finally {
    setMeteredFirestoreMockHandlers(null);
    dbCache.invoices = null;
    dbCache.orders = null;
    Object.defineProperty(auth, 'currentUser', {
      value: origCurrentUser,
      configurable: true,
    });
  }
}

async function testGetUserProfileInFlightDedup() {
  resetCircuitBreaker();
  resetFirestoreMeter();

  const origCurrentUser = auth.currentUser;
  Object.defineProperty(auth, 'currentUser', {
    value: { uid: 'uid-dedup-1', email: 'staff@sat.local' },
    configurable: true,
  });

  let getDocCalls = 0;
  setMeteredFirestoreMockHandlers({
    getDoc: async (ref: any) => {
      getDocCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return {
        exists: () => true,
        id: ref?.id || 'uid-dedup-1',
        metadata: { fromCache: false },
        data: () => ({
          name: 'Staff Member',
          email: 'staff@sat.local',
          role: 'staff',
          active: true,
          status: 'approved',
        }),
      };
    },
  });

  try {
    const [p1, p2, p3] = await Promise.all([
      getUserProfile('uid-dedup-1'),
      getUserProfile('uid-dedup-1'),
      getUserProfile('uid-dedup-1'),
    ]);
    assert.equal(getDocCalls, 1, 'Concurrent getUserProfile calls for the same UID must share 1 getDoc');
    assert.equal(p1?.id, 'uid-dedup-1');
    assert.equal(p2?.id, 'uid-dedup-1');
    assert.equal(p3?.id, 'uid-dedup-1');
  } finally {
    setMeteredFirestoreMockHandlers(null);
    Object.defineProperty(auth, 'currentUser', {
      value: origCurrentUser,
      configurable: true,
    });
  }
}

async function testAttributeDupCheckBounded() {
  resetCircuitBreaker();
  resetFirestoreMeter();
  dbCache.colors = [{ id: 'c1', name: 'Red' }];
  dbCache.models = [{ id: 'm1', name: 'XL' }];

  const origCurrentUser = auth.currentUser;
  Object.defineProperty(auth, 'currentUser', {
    value: { uid: 'uid-admin', email: 'admin@sat.local' },
    configurable: true,
  });

  const capturedQueries: string[] = [];
  setMeteredFirestoreMockHandlers({
    getDocs: async (q: any) => {
      capturedQueries.push(JSON.stringify(q?._query || {}));
      return emptySnap(false);
    },
    getDocsFromCache: async () => emptySnap(true),
    addDoc: async (_ref: any, data: any) => ({ id: `new_${data?.name || 'item'}` }),
  });

  try {
    const addedColor = await addProductColor('Cobalt Blue');
    assert.equal(addedColor.name, 'Cobalt Blue');
    const addedModel = await addProductModel('XXL');
    assert.equal(addedModel.name, 'XXL');

    assert.equal(capturedQueries.length, 2);
    assert.ok(
      capturedQueries[0].includes('"limit":1') && capturedQueries[0].includes('Cobalt Blue'),
      'addProductColor duplicate check must query with where(name) and limit(1)'
    );
    assert.ok(
      capturedQueries[1].includes('"limit":1') && capturedQueries[1].includes('XXL'),
      'addProductModel duplicate check must query with where(name) and limit(1)'
    );
  } finally {
    setMeteredFirestoreMockHandlers(null);
    dbCache.colors = null;
    dbCache.models = null;
    Object.defineProperty(auth, 'currentUser', {
      value: origCurrentUser,
      configurable: true,
    });
  }
}

function readSrc(rel: string): string {
  return fs.readFileSync(path.resolve(rel), 'utf8');
}

function testStaticAuditInvariants() {
  const walk = (dir: string, acc: string[] = []): string[] => {
    for (const entry of fs.readdirSync(dir)) {
      const full = path.join(dir, entry);
      const st = fs.statSync(full);
      if (st.isDirectory()) walk(full, acc);
      else if (full.endsWith('.ts') || full.endsWith('.tsx')) acc.push(full);
    }
    return acc;
  };

  // 1. Confirm zero Firebase Realtime Database usage across src/
  for (const file of walk(path.resolve('src'))) {
    const body = fs.readFileSync(file, 'utf8');
    assert.equal(body.includes('firebase/database'), false, `${file} must not import firebase/database`);
    assert.equal(/\bonValue\s*\(/.test(body), false, `${file} must not call RTDB onValue()`);
    assert.equal(/\bonChildAdded\s*\(/.test(body), false, `${file} must not call RTDB onChildAdded()`);
    assert.equal(/\bonChildChanged\s*\(/.test(body), false, `${file} must not call RTDB onChildChanged()`);
    assert.equal(/\bonChildRemoved\s*\(/.test(body), false, `${file} must not call RTDB onChildRemoved()`);
  }

  // 2. Auth config & OTP gating invariants
  const configSrc = readSrc('src/firebase/config.ts');
  assert.ok(configSrc.includes('initializeAuth('), 'config.ts must initialize Auth declaratively via initializeAuth');
  assert.equal(configSrc.includes('setPersistence('), false, 'config.ts must not run post-init setPersistence loop');

  const userMgmtSrc = readSrc('src/components/UserManagement.tsx');
  assert.ok(
    userMgmtSrc.includes('initializeAuth(secondaryApp, { persistence: inMemoryPersistence })'),
    'Secondary user creation auth must use inMemoryPersistence'
  );

  const appSrc = readSrc('src/App.tsx');
  const resolveStart = appSrc.indexOf('const resolveAuthenticatedProfile = async');
  const resolveBody = appSrc.slice(resolveStart, resolveStart + 1800);
  const otpIdx = resolveBody.indexOf('let isOtpVerified = false;');
  const profileFetchIdx = resolveBody.indexOf('await getUserProfile(firebaseUser.uid');
  assert.ok(otpIdx >= 0 && profileFetchIdx > otpIdx, 'App.tsx must verify OTP gate before fetching Firestore user profile');

  // 3. Public invoice verification must not perform full-collection scans
  const verifySrc = readSrc('src/components/PublicInvoiceVerification.tsx');
  assert.ok(verifySrc.includes('findInvoiceForVerification('), 'PublicInvoiceVerification must use targeted findInvoiceForVerification');
  assert.equal(verifySrc.includes('getInvoices('), false, 'PublicInvoiceVerification must not call getInvoices()');
  assert.equal(verifySrc.includes('getOrders('), false, 'PublicInvoiceVerification must not call getOrders()');

  // 4. UI modules avoid over-fetching on date changes & tabs
  const orderMgmtSrc = readSrc('src/components/OrderManagement.tsx');
  assert.ok(orderMgmtSrc.includes('referenceLoadedRef'), 'OrderManagement must cache reference data across date filter changes');

  const invMgmtSrc = readSrc('src/components/InvoiceManagement.tsx');
  assert.ok(invMgmtSrc.includes('referenceLoadedRef'), 'InvoiceManagement must cache reference data across date filter changes');

  const dueSrc = readSrc('src/components/DuePayments.tsx');
  assert.ok(dueSrc.includes('settledLoadedRef'), 'DuePayments must lazy-load recently settled orders on tab open');
  assert.ok(dueSrc.includes('includeSettled: false'), 'DuePayments initial mount must skip fetching 60 settled orders');

  const prodMgmtSrc = readSrc('src/components/ProductManagement.tsx');
  assert.ok(prodMgmtSrc.includes('getStockLogs(productId, 15)'), 'ProductManagement delete check must limit stock log sample to 15');

  // 5. All legacy subscribeTo* helpers in db.ts & preOrderDb.ts must specify limit()
  const dbSrc = readSrc('src/firebase/db.ts');
  for (const fnName of [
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
  ]) {
    const start = dbSrc.indexOf(`export function ${fnName}`);
    assert.ok(start >= 0, `${fnName} must exist`);
    const body = dbSrc.slice(start, start + 1400);
    assert.ok(body.includes('limit('), `${fnName} must have an explicit limit() bound`);
    assert.ok(body.includes('perfTrackListener('), `${fnName} must register perfTrackListener`);
  }

  // 6. Maintenance & registry scans must specify limit()
  const subBrandSrc = readSrc('src/firebase/subBrandsRegistry.ts');
  assert.ok(subBrandSrc.includes('limit(50)'), 'ensureSubBrandsSeeded must use limit(50)');
  assert.ok(subBrandSrc.includes('limit(500)'), 'subBrandsRegistry migrations/previews must use limit(500)');

  const sessionSrc = readSrc('src/firebase/sessionProfile.ts');
  assert.ok(sessionSrc.includes('limit(500)'), 'purgeStoredPasswordsFromFirestore must bound users scan');
  assert.ok(sessionSrc.includes('limit(10)'), 'purgeStoredPasswordsFromFirestore must bound private subcollection scan');

  const preOrderSrc = readSrc('src/firebase/preOrderDb.ts');
  assert.ok(preOrderSrc.includes('limit(2000)'), 'backfillPaymentTxnLocks must bound txn lock reads');
}

async function run() {
  console.log('--- Verifying Firebase Performance & Cost Audit Optimizations (Mocked Firestore + Static Checks) ---');
  if (typeof (globalThis as any).localStorage === 'undefined') {
    (globalThis as any).localStorage = createMemoryStorage();
  }
  if (typeof (globalThis as any).sessionStorage === 'undefined') {
    (globalThis as any).sessionStorage = createMemoryStorage();
  }
  await (auth as any).authStateReady?.();

  await testFindInvoiceForVerificationTargeted();
  console.log('  [PASS] Targeted invoice verification performs O(1) lookup (0 reads on cache hit)');

  await testGetUserProfileInFlightDedup();
  console.log('  [PASS] getUserProfile deduplicates concurrent reads for same UID into 1 getDoc');

  await testAttributeDupCheckBounded();
  console.log('  [PASS] addProductColor & addProductModel duplicate checks use where(name) + limit(1)');

  testStaticAuditInvariants();
  console.log('  [PASS] Static audit invariants verified (0 RTDB usage, bounded listeners, lazy-loaded tabs, OTP gate before Firestore)');

  console.log('ALL FIREBASE AUDIT OPTIMIZATION CHECKS PASSED.');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
