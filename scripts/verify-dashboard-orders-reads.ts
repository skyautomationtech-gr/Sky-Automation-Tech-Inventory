import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DASHBOARD_ORDERS_LIMIT,
  DASHBOARD_ORDERS_TTL_MS,
  filterDashboardOrdersByScope,
  loadDashboardOrdersSnapshot,
  resetDashboardLoaderCache,
  setDashboardLoaderAdapter,
} from '../src/firebase/dashboardLoader';
import {
  CIRCUIT_BREAKER_MAX_CALLS,
  FirestoreCircuitBreakerError,
  getDocs,
  isBreakerOrQuotaStopError,
  resetCircuitBreaker,
  resetFirestoreMeter,
  setMeterScreen,
  setMeteredFirestoreMockHandlers,
} from '../src/firebase/meteredFirestore';
import { auth } from '../src/firebase/config';
import { addLoginHistory, localStore } from '../src/firebase/sessionProfile';
import { getAllUsers } from '../src/firebase/db';
import type { Order } from '../src/types';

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

function makeOrder(id: string, subBrand: string, createdAt: number, totalAmount = 1200): Order {
  return {
    id,
    customerId: 'cus-1',
    customerName: 'Test Customer',
    customerPhone: '01700000000',
    subBrand,
    salesChannel: 'Direct/WhatsApp',
    items: [],
    totalAmount,
    courier: 'Hand to Hand',
    paymentMethod: 'Cash',
    paymentStatus: 'Paid',
    amountPaid: totalAmount,
    amountDue: 0,
    status: 'Delivered',
    statusHistory: [],
    deliveryAddress: 'Dhaka',
    createdBy: 'uid-superadmin',
    createdAt,
  };
}

async function testDashboardBoundedSingleLoadAndCaching() {
  resetDashboardLoaderCache();
  resetCircuitBreaker();
  resetFirestoreMeter();

  const nowMs = Date.UTC(2026, 11, 10, 8, 0, 0);
  const sampleOrders: Order[] = [
    makeOrder('ord-1', 'GZ', nowMs - 1000, 1500),
    makeOrder('ord-2', 'RTX', nowMs - 2000, 2200),
    makeOrder('ord-3', 'SAT', nowMs - 3000, 900),
  ];

  let queryCount = 0;
  let capturedQueryArgs: any[] = [];

  setDashboardLoaderAdapter({
    getDb: () => ({ _mockDb: true }),
    getCurrentUid: () => 'uid-superadmin',
    collection: (_db, colPath) => ({ path: colPath }),
    where: (field, op, value) => ({ kind: 'where', field, op, value }),
    orderBy: (field, direction) => ({ kind: 'orderBy', field, direction }),
    limit: (count) => ({ kind: 'limit', count }),
    query: (target, ...constraints) => {
      capturedQueryArgs = [target, ...constraints];
      return {
        _query: { path: { segments: [target.path] } },
        constraints,
      };
    },
    getDocs: async () => {
      queryCount += 1;
      await Promise.resolve();
      return {
        size: sampleOrders.length,
        metadata: { fromCache: false },
        docs: sampleOrders.map((o) => ({ id: o.id, data: () => o })),
        forEach: (cb: (d: any) => void) =>
          sampleOrders.forEach((o) => cb({ id: o.id, data: () => o })),
      };
    },
  });

  // 1. StrictMode / concurrent mount simulation: two concurrent loads share ONE promise -> 1 query
  const [snapA, snapB] = await Promise.all([
    loadDashboardOrdersSnapshot({ userId: 'uid-superadmin', brandScope: 'ALL', nowMs }),
    loadDashboardOrdersSnapshot({ userId: 'uid-superadmin', brandScope: 'ALL', nowMs }),
  ]);
  assert.equal(queryCount, 1, 'Dashboard concurrent/StrictMode mount must execute at most 1 orders query');
  assert.equal(snapA.orders.length, 3);
  assert.equal(snapB.orders.length, 3);

  // Verify bounded query structure: orders collection + createdAt >= Dhaka bound + orderBy desc + limit(120)
  assert.equal(capturedQueryArgs[0].path, 'orders');
  const whereConstraint = capturedQueryArgs.find((c) => c.kind === 'where');
  const orderConstraint = capturedQueryArgs.find((c) => c.kind === 'orderBy');
  const limitConstraint = capturedQueryArgs.find((c) => c.kind === 'limit');
  assert.ok(whereConstraint && whereConstraint.field === 'createdAt' && whereConstraint.op === '>=');
  assert.ok(orderConstraint && orderConstraint.field === 'createdAt' && orderConstraint.direction === 'desc');
  assert.equal(limitConstraint?.count, DASHBOARD_ORDERS_LIMIT);

  // 2. Re-render inside 2-min TTL makes 0 additional orders queries
  const snapRerender = await loadDashboardOrdersSnapshot({
    userId: 'uid-superadmin',
    brandScope: 'ALL',
    nowMs: nowMs + 30_000,
  });
  assert.equal(queryCount, 1, 'Dashboard re-render within 2-min TTL must execute 0 new orders queries');
  assert.equal(snapRerender.fromCache, true);

  // 3. Switching brandScope makes <= 1 (here 0) new orders queries and scopes in-memory accurately
  const snapBrandSwitch = await loadDashboardOrdersSnapshot({
    userId: 'uid-superadmin',
    brandScope: 'GZ',
    nowMs: nowMs + 45_000,
  });
  assert.equal(queryCount, 1, 'Switching brand scope within TTL must make at most 1 (0) new query');
  const gzOnly = filterDashboardOrdersByScope(snapBrandSwitch.orders, {
    isAdminOrSuperAdmin: true,
    allowedBrandIds: ['GZ', 'RTX'],
    brandScope: 'GZ',
  });
  assert.deepEqual(
    gzOnly.map((o) => o.id),
    ['ord-1']
  );

  // Switching to RTX also stays <= 1 query even after TTL expiry
  const snapAfterTtl = await loadDashboardOrdersSnapshot({
    userId: 'uid-superadmin',
    brandScope: 'RTX',
    nowMs: nowMs + DASHBOARD_ORDERS_TTL_MS + 5_000,
  });
  assert.equal(queryCount, 2, 'Brand switch after 2-min TTL expires makes at most 1 new bounded query');
  const rtxOnly = filterDashboardOrdersByScope(snapAfterTtl.orders, {
    isAdminOrSuperAdmin: true,
    allowedBrandIds: ['GZ', 'RTX'],
    brandScope: 'RTX',
  });
  assert.deepEqual(
    rtxOnly.map((o) => o.id),
    ['ord-2']
  );

  // Manual forceRefresh triggers 1 new query
  await loadDashboardOrdersSnapshot({
    userId: 'uid-superadmin',
    brandScope: 'ALL',
    forceRefresh: true,
    nowMs: nowMs + DASHBOARD_ORDERS_TTL_MS + 6_000,
  });
  assert.equal(queryCount, 3, 'Manual refresh triggers 1 new bounded query');

  setDashboardLoaderAdapter(null);
}

async function testAddLoginHistoryAndGetAllUsersNeverTouchOrders() {
  resetCircuitBreaker();
  resetFirestoreMeter();
  localStore.invalidate('all_users');
  localStore.invalidate('users');

  const touchedCollections: string[] = [];
  const origCurrentUser = auth.currentUser;
  Object.defineProperty(auth, 'currentUser', {
    value: { uid: 'uid-staff-1', email: 'staff@sat.local' },
    configurable: true,
  });

  setMeteredFirestoreMockHandlers({
    addDoc: async (ref: any) => {
      const colPath = String(ref?.path || ref?._path?.segments?.join('/') || '');
      touchedCollections.push(colPath);
      return { id: 'mock-hist-1' };
    },
    getDocs: async (q: any) => {
      const segs = q?._query?.path?.segments || [];
      const colPath = segs.join('/') || String(q?.path || '');
      touchedCollections.push(colPath);
      return {
        size: 1,
        metadata: { fromCache: false },
        docs: [{ id: 'uid-staff-1', data: () => ({ name: 'Staff', role: 'staff', email: 'staff@sat.local' }) }],
        forEach: (cb: (d: any) => void) =>
          cb({ id: 'uid-staff-1', data: () => ({ name: 'Staff', role: 'staff', email: 'staff@sat.local' }) }),
      };
    },
    getDocsFromCache: async () => ({
      empty: true,
      size: 0,
      metadata: { fromCache: true },
      docs: [],
      forEach: () => {},
    }),
  });

  try {
    await addLoginHistory('uid-staff-1', {
      timestamp: Date.now(),
      userAgent: 'node-test',
      platform: 'test',
      status: 'success',
    });
    const users = await getAllUsers(true);
    assert.equal(users.length, 1);

    assert.ok(
      touchedCollections.some((p) => p.includes('loginHistory')),
      'addLoginHistory should write to users/{uid}/loginHistory'
    );
    assert.ok(
      touchedCollections.includes('users'),
      'getAllUsers should read from users collection'
    );
    assert.equal(
      touchedCollections.filter((p) => p === 'orders' || p.startsWith('orders/')).length,
      0,
      'addLoginHistory and getAllUsers must NEVER touch orders collection'
    );
  } finally {
    setMeteredFirestoreMockHandlers(null);
    Object.defineProperty(auth, 'currentUser', {
      value: origCurrentUser,
      configurable: true,
    });
  }
}

async function testCircuitBreakerTripsEarlyWithRealNamesAndNoStaleFallback() {
  resetCircuitBreaker();
  resetFirestoreMeter();
  resetDashboardLoaderCache();
  setMeterScreen('dashboard');

  let mockedNetworkHits = 0;
  setMeteredFirestoreMockHandlers({
    getDocs: async () => {
      mockedNetworkHits += 1;
      return {
        size: 2,
        metadata: { fromCache: false },
        docs: [],
        forEach: () => {},
      };
    },
  });

  const mockOrdersQuery = {
    _query: { path: { segments: ['orders'] } },
  };

  async function simulatedDashboardOrdersLoopIteration() {
    return getDocs(mockOrdersQuery as any);
  }

  let caughtError: unknown = null;
  try {
    for (let i = 0; i < CIRCUIT_BREAKER_MAX_CALLS + 4; i++) {
      await simulatedDashboardOrdersLoopIteration();
    }
  } catch (err) {
    caughtError = err;
  }

  assert.ok(caughtError instanceof FirestoreCircuitBreakerError, 'Circuit breaker must throw FirestoreCircuitBreakerError');
  assert.ok(isBreakerOrQuotaStopError(caughtError), 'isBreakerOrQuotaStopError must recognize breaker trip');
  assert.equal(
    mockedNetworkHits,
    CIRCUIT_BREAKER_MAX_CALLS,
    `Circuit breaker must trip on call #${CIRCUIT_BREAKER_MAX_CALLS + 1} before calling Firestore`
  );

  const errMsg = (caughtError as Error).message;
  assert.ok(
    errMsg.includes('simulatedDashboardOrdersLoopIteration') &&
      errMsg.includes('verify-dashboard-orders-reads.ts'),
    `Circuit breaker error must include real function and file name, got: ${errMsg}`
  );
  assert.ok(errMsg.includes('collection=orders') && errMsg.includes('op=getDocs'));

  // Ensure loadDashboardOrdersSnapshot propagates breaker error without returning stale data
  setDashboardLoaderAdapter({
    getDb: () => ({ _mockDb: true }),
    getCurrentUid: () => 'uid-superadmin',
    collection: (_db, colPath) => ({ path: colPath }),
    where: (field, op, value) => ({ kind: 'where', field, op, value }),
    orderBy: (field, direction) => ({ kind: 'orderBy', field, direction }),
    limit: (count) => ({ kind: 'limit', count }),
    query: (target) => ({ _query: { path: { segments: [target.path] } } }),
    getDocs: async () => {
      throw caughtError;
    },
  });

  let dashboardPropagatedError: unknown = null;
  try {
    await loadDashboardOrdersSnapshot({ userId: 'uid-superadmin', brandScope: 'ALL', forceRefresh: true });
  } catch (err) {
    dashboardPropagatedError = err;
  }
  assert.ok(
    isBreakerOrQuotaStopError(dashboardPropagatedError),
    'loadDashboardOrdersSnapshot must throw breaker error rather than silently returning stale data'
  );

  setDashboardLoaderAdapter(null);
  setMeteredFirestoreMockHandlers(null);
}

function testStaticInvariants() {
  const dbContent = fs.readFileSync(path.resolve('src/firebase/db.ts'), 'utf8');
  const sessionContent = fs.readFileSync(path.resolve('src/firebase/sessionProfile.ts'), 'utf8');
  const dashboardContent = fs.readFileSync(path.resolve('src/components/DashboardView.tsx'), 'utf8');
  const viteContent = fs.readFileSync(path.resolve('vite.config.ts'), 'utf8');

  // addLoginHistory must not reference orders
  const addLoginStart = sessionContent.indexOf('export async function addLoginHistory');
  const addLoginEnd = sessionContent.indexOf('export async function getLoginHistory');
  const addLoginBody = sessionContent.slice(addLoginStart, addLoginEnd);
  assert.equal(addLoginBody.includes("'orders'"), false, 'addLoginHistory must never reference orders');

  // getAllUsers must not reference orders
  const getAllUsersStart = dbContent.indexOf('export async function getAllUsers');
  const getAllUsersEnd = dbContent.indexOf('export async function getCategories');
  const getAllUsersBody = dbContent.slice(getAllUsersStart, getAllUsersEnd);
  assert.equal(getAllUsersBody.includes("'orders'"), false, 'getAllUsers must never reference orders');

  // DashboardView must NOT attach listeners or auto-refresh polling on orders
  assert.equal(dashboardContent.includes('onSnapshot'), false, 'DashboardView must have 0 onSnapshot listeners');
  assert.equal(dashboardContent.includes('subscribeToOrders'), false, 'DashboardView must not call subscribeToOrders');
  assert.equal(dashboardContent.includes('setInterval'), false, 'DashboardView must not poll with setInterval');
  assert.equal(dashboardContent.includes('getAllUsers'), false, 'DashboardView must not load getAllUsers on mount');
  assert.equal(dashboardContent.includes('getTodayAttendance'), false, 'DashboardView must not run unbounded getTodayAttendance');
  assert.equal(dashboardContent.includes('getCustomers'), false, 'DashboardView must not fetch unused customers list on mount');

  // vite.config.ts must preserve function names in production build
  assert.ok(viteContent.includes('keepNames: true'), 'vite.config.ts must enable keepNames: true');
}

async function run() {
  console.log('--- Verifying Dashboard Bounded Orders Loader & Firestore Loop Prevention (Mocked Firestore Only) ---');
  if (typeof (globalThis as any).localStorage === 'undefined') {
    (globalThis as any).localStorage = createMemoryStorage();
  }
  if (typeof (globalThis as any).sessionStorage === 'undefined') {
    (globalThis as any).sessionStorage = createMemoryStorage();
  }

  await testDashboardBoundedSingleLoadAndCaching();
  console.log('  [PASS] Dashboard single bounded load, 2-min TTL cache, StrictMode promise dedup, and brand-scope switch');

  await testAddLoginHistoryAndGetAllUsersNeverTouchOrders();
  console.log('  [PASS] addLoginHistory and getAllUsers never read the orders collection');

  await testCircuitBreakerTripsEarlyWithRealNamesAndNoStaleFallback();
  console.log('  [PASS] Circuit breaker trips early with real function & file names and no silent stale fallback');

  testStaticInvariants();
  console.log('  [PASS] Static invariants (no Dashboard listeners/polling/extra startup queries, keepNames enabled)');

  console.log('ALL DASHBOARD & CIRCUIT BREAKER CHECKS PASSED.');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
