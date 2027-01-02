import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { auth, db } from '../src/firebase/config';
import {
  CIRCUIT_BREAKER_COLLECTION_BURST_MAX,
  CIRCUIT_BREAKER_MAX_CALLS,
  FirestoreCircuitBreakerError,
  collection,
  doc,
  getDocs,
  resetCircuitBreaker,
  setMeteredFirestoreMockHandlers,
} from '../src/firebase/meteredFirestore';
import {
  loadDashboardInventorySummaryOnce,
  loadDashboardOverviewSales,
  loadDashboardSalesLast7Days,
  resetDashboardSummaryCache,
  setDashboardSummaryAdapter,
} from '../src/firebase/dashboardSummary';
import {
  loadDashboardOverviewData,
  resetDashboardOverviewCache,
  setDashboardOverviewAdapter,
} from '../src/firebase/dashboardOverview';
import {
  getPreOrderStatsSummary,
  invalidatePreOrderStatsSummaryCache,
} from '../src/firebase/preOrderBootstrap';
import {
  getFinAccounts,
  getFinSettings,
  getFinSummaryDailyRange,
  getFinSummaryGlobal,
  invalidateFinCache,
} from '../src/finance/finDb';
import type { RolePermissionsMap, UserProfile } from '../src/types';

function setupMockStorage() {
  const store = new Map<string, string>();
  const storageMock = {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, val: string) => {
      store.set(key, String(val));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: storageMock,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storageMock,
    configurable: true,
  });
}

function makeDeferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function run() {
  setupMockStorage();
  resetCircuitBreaker();

  // Ensure auth.currentUser appears signed in for unit tests
  const mockUser = {
    uid: 'uid-test-sa',
    email: 'sa@example.com',
    _stopProactiveRefresh: () => {},
    _startProactiveRefresh: () => {},
  };
  Object.defineProperty(auth, 'currentUser', {
    get: () => mockUser,
    set: () => {},
    configurable: true,
  });

  const superAdmin: UserProfile = {
    id: 'uid-test-sa',
    name: 'Test SA',
    email: 'sa@example.com',
    role: 'superadmin',
    active: true,
    status: 'approved',
    subBrandAccess: ['GZ', 'RTX'],
  } as UserProfile;

  const perms: RolePermissionsMap = {
    superadmin: {
      preOrderView: true,
      finView: true,
    } as any,
    admin: {} as any,
    manager: {} as any,
    staff: {} as any,
  };

  // =========================================================================
  // TEST 1: Circuit breaker thresholds unchanged & collection key isolation
  // =========================================================================
  assert.equal(CIRCUIT_BREAKER_MAX_CALLS, 4, 'CIRCUIT_BREAKER_MAX_CALLS must remain 4');
  assert.equal(
    CIRCUIT_BREAKER_COLLECTION_BURST_MAX,
    8,
    'CIRCUIT_BREAKER_COLLECTION_BURST_MAX must remain 8'
  );

  resetCircuitBreaker();
  setMeteredFirestoreMockHandlers({
    getDocs: async () => ({ docs: [], size: 0, empty: true, forEach: () => {}, metadata: { fromCache: false } }),
  });

  // 1 call each to 5 different collections MUST NOT trip each other
  const distinctCols = ['dashboard_summary', 'fin_summary', 'preOrderStats', 'fin_accounts', 'fin_settings'];
  for (const colName of distinctCols) {
    await getDocs(collection(db, colName));
  }

  // 5 rapid calls to the SAME collection+op MUST still trip on the 5th call
  let trippedErr: unknown = null;
  for (let i = 0; i < 5; i += 1) {
    try {
      await getDocs(collection(db, 'loop_test_col'));
    } catch (err) {
      trippedErr = err;
    }
  }
  assert.ok(
    trippedErr instanceof FirestoreCircuitBreakerError,
    '5 rapid identical calls to the same collection+op must still trip the circuit breaker'
  );
  assert.equal(trippedErr.trip.callsIn10s, 5, 'Circuit breaker must report 5 calls in 10s');

  // =========================================================================
  // TEST 2: Concurrent loadDashboardOverviewData (mixed forceRefresh + mid-flight reset)
  // =========================================================================
  resetCircuitBreaker();
  resetDashboardOverviewCache();

  const counts = {
    invGetDoc: 0,
    salesGetDocs: 0,
    preOrderGetDoc: 0,
    finGlobalGetDoc: 0,
    finDailyGetDocs: 0,
    finAccountsGetDocs: 0,
    suppliersAgg: 0,
    finSettingsGetDoc: 0,
  };
  const gate = makeDeferred<void>();

  setDashboardOverviewAdapter({
    getCurrentUid: () => 'uid-test-sa',
    getCachedInventory: () => null,
    isInventoryFresh: () => false,
    loadInventoryOnce: async () => {
      counts.invGetDoc += 1;
      await gate.promise;
      return { updatedAt: 1000, totalValuation: 100, totalRetailValuation: 200, totalUnits: 5, skuCount: 2, lowStockCount: 0, outOfStockCount: 0, lowStockList: [] } as any;
    },
    loadOverviewSales: async () => {
      counts.salesGetDocs += 1;
      await gate.promise;
      return { todayIso: '2027-01-02', yesterdayIso: '2027-01-01', monthPrefix: '2027-01', todayDoc: null, yesterdayDoc: null, monthDoc: null, fromCache: false };
    },
    getPreOrderStats: async () => {
      counts.preOrderGetDoc += 1;
      await gate.promise;
      return null;
    },
    getFinGlobal: async () => {
      counts.finGlobalGetDoc += 1;
      await gate.promise;
      return null;
    },
    getFinDailyRange: async () => {
      counts.finDailyGetDocs += 1;
      await gate.promise;
      return [];
    },
    getFinAccounts: async () => {
      counts.finAccountsGetDocs += 1;
      await gate.promise;
      return [];
    },
    getSuppliersSummary: async () => {
      counts.suppliersAgg += 1;
      await gate.promise;
      return { totalCount: 0, totalPurchases: 0, totalOutstandingDue: 0 };
    },
    getFinSettings: async () => {
      counts.finSettingsGetDoc += 1;
      await gate.promise;
      return { numberFormat: 'bn' } as any;
    },
  });

  const p1 = loadDashboardOverviewData({ user: superAdmin, rolePermissions: perms, forceRefresh: false, nowMs: 10_000 });
  const p2 = loadDashboardOverviewData({ user: superAdmin, rolePermissions: perms, forceRefresh: true, nowMs: 10_000 });
  const p3 = loadDashboardOverviewData({ user: superAdmin, rolePermissions: perms, forceRefresh: true, nowMs: 10_000 });
  resetDashboardOverviewCache();
  const p4 = loadDashboardOverviewData({ user: superAdmin, rolePermissions: perms, forceRefresh: false, nowMs: 10_000 });
  const p5 = loadDashboardOverviewData({ user: superAdmin, rolePermissions: perms, forceRefresh: true, nowMs: 10_000 });

  await sleep(10);
  gate.resolve();
  await Promise.all([p1, p2, p3, p4, p5]);

  assert.equal(counts.salesGetDocs, 1, 'dashboard_summary getDocs must dedupe to 1 call');
  assert.equal(counts.invGetDoc, 0, 'initial false+coalesced forceRefresh must not exceed 1 inventory getDoc');
  assert.equal(counts.preOrderGetDoc, 1, 'preOrderStats getDoc must dedupe to 1 call');
  assert.equal(counts.finGlobalGetDoc, 1, 'fin_summary getDoc must dedupe to 1 call');
  assert.equal(counts.finDailyGetDocs, 1, 'fin_summary getDocs must dedupe to 1 call');
  assert.equal(counts.finAccountsGetDocs, 1, 'fin_accounts getDocs must dedupe to 1 call');
  assert.equal(counts.suppliersAgg, 1, 'suppliers aggregate must dedupe to 1 call');
  assert.equal(counts.finSettingsGetDoc, 1, 'fin_settings getDoc must dedupe to 1 call');

  setDashboardOverviewAdapter(null);

  // =========================================================================
  // TEST 3: dashboardSummary direct loaders dedupe across mixed forceRefresh + mid-flight reset
  // =========================================================================
  resetCircuitBreaker();
  resetDashboardSummaryCache();
  let dsGetDocCalls = 0;
  let dsGetDocsCalls = 0;
  const dsGate = makeDeferred<void>();

  setDashboardSummaryAdapter({
    getCurrentUid: () => 'uid-test-sa',
    getDoc: async () => {
      dsGetDocCalls += 1;
      await dsGate.promise;
      return { exists: () => false, data: () => ({}), metadata: { fromCache: false } };
    },
    getDocs: async () => {
      dsGetDocsCalls += 1;
      await dsGate.promise;
      return { docs: [], size: 0, forEach: () => {}, metadata: { fromCache: false } };
    },
  });

  const i1 = loadDashboardInventorySummaryOnce(false);
  const i2 = loadDashboardInventorySummaryOnce(true);
  resetDashboardSummaryCache();
  const i3 = loadDashboardInventorySummaryOnce(true);

  const s1 = loadDashboardOverviewSales({ forceRefresh: false, nowMs: 20_000 });
  const s2 = loadDashboardOverviewSales({ forceRefresh: true, nowMs: 20_000 });
  const s3 = loadDashboardOverviewSales({ forceRefresh: true, nowMs: 20_000 });

  const d1 = loadDashboardSalesLast7Days({ forceRefresh: false, nowMs: 20_000 });
  const d2 = loadDashboardSalesLast7Days({ forceRefresh: true, nowMs: 20_000 });

  await sleep(10);
  dsGate.resolve();
  await Promise.all([i1, i2, i3, s1, s2, s3, d1, d2]);

  assert.equal(dsGetDocCalls, 1, 'loadDashboardInventorySummaryOnce must dedupe to 1 getDoc even with forceRefresh/reset');
  assert.equal(dsGetDocsCalls, 2, 'loadDashboardOverviewSales (1) + loadDashboardSalesLast7Days (1) = 2 getDocs total');
  setDashboardSummaryAdapter(null);

  // =========================================================================
  // TEST 4: preOrderStats/summary & finDb direct loaders dedupe + TTL cache
  // =========================================================================
  resetCircuitBreaker();
  invalidatePreOrderStatsSummaryCache();
  invalidateFinCache();

  const poGate = makeDeferred<void>();
  let poDocCalls = 0;
  let finDocCalls = 0;
  let finDocsCalls = 0;

  setMeteredFirestoreMockHandlers({
    getDoc: async (ref: any) => {
      const p = String(ref?.path || '');
      if (p.includes('preOrderStats')) {
        poDocCalls += 1;
        await poGate.promise;
        return { exists: () => false, data: () => ({}), metadata: { fromCache: false } };
      }
      finDocCalls += 1;
      await poGate.promise;
      return { exists: () => false, data: () => ({}), metadata: { fromCache: false } };
    },
    getDocs: async () => {
      finDocsCalls += 1;
      await poGate.promise;
      return { docs: [], size: 0, empty: true, forEach: () => {}, metadata: { fromCache: false } };
    },
  });

  const poCalls = [
    getPreOrderStatsSummary({ forceRefresh: false }),
    getPreOrderStatsSummary({ forceRefresh: true }),
    (() => {
      invalidatePreOrderStatsSummaryCache();
      return getPreOrderStatsSummary({ forceRefresh: true });
    })(),
  ];

  const finCalls = [
    getFinSettings({ forceRefresh: false }),
    getFinSettings({ forceRefresh: true }),
    getFinAccounts({ forceRefresh: false }),
    getFinAccounts({ forceRefresh: true }),
    getFinSummaryGlobal({ forceRefresh: false }),
    getFinSummaryGlobal({ forceRefresh: true }),
    getFinSummaryDailyRange({ startDate: '2027-01-02', endDate: '2027-01-02', forceRefresh: false }),
    getFinSummaryDailyRange({ startDate: '2027-01-02', endDate: '2027-01-02', forceRefresh: true }),
    getFinSummaryDailyRange({ startDate: '2027-01-02', endDate: '2027-01-02', forceRefresh: true }),
  ];

  await sleep(10);
  poGate.resolve();
  await Promise.all([...poCalls, ...finCalls]);

  assert.equal(poDocCalls, 1, 'preOrderStats/summary must dedupe to 1 getDoc even across forceRefresh + invalidation');
  assert.equal(finDocCalls, 2, 'fin_settings/config (1) + fin_summary/global (1) = 2 getDoc calls');
  assert.equal(finDocsCalls, 2, 'fin_accounts (1) + fin_summary/daily (1) = 2 getDocs calls');

  // Repeat non-forced calls immediately -> MUST hit TTL cache (0 extra reads)
  const prevFinDocs = finDocsCalls;
  const prevFinDoc = finDocCalls;
  await Promise.all([
    getFinSettings({ forceRefresh: false }),
    getFinAccounts({ forceRefresh: false }),
    getFinSummaryGlobal({ forceRefresh: false }),
    getFinSummaryDailyRange({ startDate: '2027-01-02', endDate: '2027-01-02', forceRefresh: false }),
  ]);
  assert.equal(finDocCalls, prevFinDoc, 'Cached fin getDoc loaders must make 0 extra reads within TTL');
  assert.equal(finDocsCalls, prevFinDocs, 'Cached fin getDocs loaders must make 0 extra reads within TTL');

  setMeteredFirestoreMockHandlers(null);

  // =========================================================================
  // TEST 5: Static invariants for DashboardView, App.tsx, and db.ts
  // =========================================================================
  const root = process.cwd();
  const dashSrc = fs.readFileSync(path.join(root, 'src/components/DashboardView.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const dbSrc = fs.readFileSync(path.join(root, 'src/firebase/db.ts'), 'utf8');

  const onCachesMatch = dashSrc.match(/const onCachesCleared = \(\) => \{[\s\S]*?\n    \};/);
  assert.ok(onCachesMatch, 'onCachesCleared handler must exist in DashboardView.tsx');
  assert.ok(
    !onCachesMatch[0].includes('loadDashboardOverviewData'),
    'onCachesCleared must not trigger forced loadDashboardOverviewData burst during dataEpoch reload'
  );
  assert.ok(
    dashSrc.includes('DATA_REFRESHED_EVENT'),
    'DashboardView must listen to DATA_REFRESHED_EVENT for no-reload refreshes only'
  );
  assert.ok(
    dashSrc.includes('getCircuitBreakerTrips()') && dashSrc.includes('refreshInFlightRef'),
    'handleRefreshSummaryDocs must guard against open breaker and double-clicks'
  );
  assert.ok(
    appSrc.includes("setMeterScreen(currentTab || 'dashboard')"),
    'App.tsx must set meter screen on initial workspace ready instead of leaving it at startup'
  );
  assert.ok(
    dbSrc.includes('SUPPLIERS_SUMMARY_SHORT_TTL_MS') &&
      dbSrc.includes("dedupeDbRead('getSuppliersSummaryAggregate'") &&
      dbSrc.includes('invalidateSuppliersSummaryCache'),
    'db.ts must dedupe and short-cache getSuppliersSummaryAggregate with unified invalidation'
  );

  console.log('✓ verify-dashboard-startup-breaker.ts PASSED (all 5 test suites)');
}

run().catch((err) => {
  console.error('✗ verify-dashboard-startup-breaker.ts FAILED:', err);
  process.exit(1);
});
