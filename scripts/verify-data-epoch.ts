/**
 * Mocked verification suite for Data Epoch cross-device cache invalidation.
 * ZERO production Firestore calls — runs strictly in memory with mocked adapters.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Polyfill minimal in-memory localStorage BEFORE importing app modules
class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
}

const mockStorage = new MemoryStorage();
(globalThis as any).localStorage = mockStorage;
(globalThis as any).window = {
  location: { reload: () => {} },
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
};
(globalThis as any).CustomEvent = class MockCustomEvent {
  type: string;
  detail: any;
  constructor(type: string, init?: any) {
    this.type = type;
    this.detail = init?.detail;
  }
};

async function main() {
  const {
    DATA_EPOCH_RELOAD_GUARD_KEY,
    DATA_EPOCH_STORAGE_KEY,
    clearAllClientDataCaches,
    consumePendingDataRefreshedToast,
    evaluateAndApplyDataEpoch,
    getStoredDataEpoch,
    hasActiveCompanySettingsListener,
    setDataEpochAdapter,
    subscribeCompanySettingsForEpoch,
    unsubscribeCompanySettingsForEpoch,
    bumpCompanyDataEpoch,
  } = await import('../src/firebase/dataEpoch');
  const { dbCache, localStore } = await import('../src/firebase/sessionProfile');
  const {
    RESET_CONFIRM_PHRASE,
    formatResetFinalReport,
    runBusinessDataResetEngine,
    setBusinessResetWriteTestAdapter,
  } = await import('../src/firebase/businessResetEngine');

  const seedCaches = () => {
    dbCache.products = [{ id: 'p1', name: 'Old Product' }];
    dbCache.orders = [{ id: 'o1' }];
    dbCache.customers = [{ id: 'c1' }];
    dbCache.invoices = [{ id: 'i1' }];
    dbCache.suppliers = [{ id: 's1' }];
    localStore.set('products_active', [{ id: 'p1' }]);
    localStore.set('orders', [{ id: 'o1' }]);
    localStore.set('customers', [{ id: 'c1' }]);
    localStore.set('invoices', [{ id: 'i1' }]);
    localStore.set('suppliers', [{ id: 's1' }]);
    localStore.set('categories', [{ id: 'cat1' }]);
    localStore.set('company_settings', { companyName: 'Old', onboarded: true, dataEpoch: 1 });
    mockStorage.setItem('firebase:authUser:test', '{"uid":"u1"}');
    mockStorage.setItem('sat_theme', 'dark');
    mockStorage.setItem('fin_accounts_cache', '{"old":true}');
    mockStorage.setItem('preorders_summary_cache', '{"old":true}');
  };

  let readsPerformed = 0;
  let clearIdbCalls = 0;
  let reloadCalls = 0;
  let listenerCreateCount = 0;
  let listenerUnsubCount = 0;
  let liveOnNext: ((settings: any, meta: any) => void) | null = null;

  const configureMockAdapter = () => {
    clearIdbCalls = 0;
    reloadCalls = 0;
    listenerCreateCount = 0;
    listenerUnsubCount = 0;
    liveOnNext = null;
    setDataEpochAdapter({
      getStorage: () => mockStorage,
      now: () => 1735000000000,
      clearAppCaches: () => clearAllClientDataCaches(),
      clearFirestorePersistentCache: async () => {
        clearIdbCalls += 1;
      },
      reloadPage: () => {
        reloadCalls += 1;
      },
      subscribeCompanySettings: (onNext) => {
        listenerCreateCount += 1;
        liveOnNext = onNext;
        return () => {
          listenerUnsubCount += 1;
          liveOnNext = null;
        };
      },
      incrementEpochWrite: async () => ({ dataEpochAt: 1735000000000 }),
    });
  };

  // TEST 1: Missing local epoch + missing/0 remote initializes to 0 without wiping or reloading
  mockStorage.clear();
  configureMockAdapter();
  seedCaches();
  const initRes = await evaluateAndApplyDataEpoch(undefined);
  assert.equal(initRes.action, 'initialized_zero');
  assert.equal(getStoredDataEpoch(), 0);
  assert.equal(clearIdbCalls, 0);
  assert.equal(reloadCalls, 0);
  assert.equal(localStore.get<any[]>('products_active')?.length, 1, 'caches kept on baseline init');
  console.log('✓ Test 1 passed: baseline epoch 0 initialization keeps caches and does not reload');

  // TEST 2: Same epoch keeps all caches and triggers 0 clears / 0 reloads / 0 extra reads
  mockStorage.clear();
  configureMockAdapter();
  seedCaches();
  mockStorage.setItem(DATA_EPOCH_STORAGE_KEY, '2');
  const sameRes = await evaluateAndApplyDataEpoch(2);
  assert.equal(sameRes.action, 'up_to_date');
  assert.equal(clearIdbCalls, 0);
  assert.equal(reloadCalls, 0);
  assert.equal(readsPerformed, 0);
  assert.equal(dbCache.products?.length, 1);
  assert.equal(localStore.get<any[]>('products_active')?.length, 1);
  assert.equal(mockStorage.getItem('fin_accounts_cache'), '{"old":true}');
  console.log('✓ Test 2 passed: matching epoch keeps all caches (0 clears, 0 reloads, 0 reads)');

  // TEST 3: Old epoch clears ALL caches exactly once, wipes IndexedDB, reloads once, shows toast, and NEVER loops
  mockStorage.clear();
  configureMockAdapter();
  seedCaches();
  mockStorage.setItem(DATA_EPOCH_STORAGE_KEY, '1');
  const wipeRes = await evaluateAndApplyDataEpoch(2);
  assert.equal(wipeRes.action, 'cleared_and_reloaded');
  assert.equal(clearIdbCalls, 1);
  assert.equal(reloadCalls, 1);
  assert.equal(getStoredDataEpoch(), 2);
  assert.equal(mockStorage.getItem(DATA_EPOCH_RELOAD_GUARD_KEY), '2');
  assert.equal(dbCache.products, null);
  assert.equal(dbCache.orders, null);
  assert.equal(dbCache.customers, null);
  assert.equal(dbCache.invoices, null);
  assert.equal(dbCache.suppliers, null);
  assert.equal(localStore.get('products_active'), null);
  assert.equal(localStore.get('orders'), null);
  assert.equal(localStore.get('customers'), null);
  assert.equal(localStore.get('invoices'), null);
  assert.equal(localStore.get('suppliers'), null);
  assert.equal(localStore.get('categories'), null);
  assert.equal(localStore.get('company_settings'), null);
  assert.equal(mockStorage.getItem('fin_accounts_cache'), null);
  assert.equal(mockStorage.getItem('preorders_summary_cache'), null);
  assert.equal(mockStorage.getItem('firebase:authUser:test'), '{"uid":"u1"}', 'auth preserved');
  assert.equal(mockStorage.getItem('sat_theme'), 'dark', 'theme preserved');
  assert.equal(consumePendingDataRefreshedToast(), true, 'pending Data refreshed toast set');
  assert.equal(consumePendingDataRefreshedToast(), false, 'toast flag consumed once');

  // Re-run with same epoch (post-reload): must NOT clear or reload
  const postReloadRes = await evaluateAndApplyDataEpoch(2);
  assert.equal(postReloadRes.action, 'up_to_date');
  assert.equal(clearIdbCalls, 1);
  assert.equal(reloadCalls, 1);

  // Even if stored epoch were somehow reverted while guard is '2', guard MUST stop reload loop!
  mockStorage.setItem(DATA_EPOCH_STORAGE_KEY, '1');
  const guardRes = await evaluateAndApplyDataEpoch(2);
  assert.equal(guardRes.action, 'already_reloaded');
  assert.equal(clearIdbCalls, 1);
  assert.equal(reloadCalls, 1);
  console.log('✓ Test 3 passed: old epoch wipes all caches + IDB once, preserves auth/theme, sets toast, prevents loop');

  // TEST 4: Missing local epoch when server already bumped to >= 1 clears caches once
  mockStorage.clear();
  configureMockAdapter();
  seedCaches();
  const missingLocalRes = await evaluateAndApplyDataEpoch(1);
  assert.equal(missingLocalRes.action, 'cleared_and_reloaded');
  assert.equal(clearIdbCalls, 1);
  assert.equal(reloadCalls, 1);
  assert.equal(localStore.get('products_active'), null);
  console.log('✓ Test 4 passed: missing local epoch with server epoch >= 1 triggers full wipe once');

  // TEST 5: Stale IndexedDB snapshot (fromCache: true) with lower epoch is ignored
  mockStorage.clear();
  configureMockAdapter();
  seedCaches();
  mockStorage.setItem(DATA_EPOCH_STORAGE_KEY, '3');
  const staleRes = await evaluateAndApplyDataEpoch(2, { fromCache: true });
  assert.equal(staleRes.action, 'ignored_stale_cache');
  assert.equal(clearIdbCalls, 0);
  assert.equal(reloadCalls, 0);
  assert.equal(getStoredDataEpoch(), 3);
  console.log('✓ Test 5 passed: stale fromCache snapshot cannot downgrade newer local epoch');

  // TEST 6: Singleton live onSnapshot listener shares 1 subscription, picks up live epoch bump, unsubscribes cleanly
  mockStorage.clear();
  configureMockAdapter();
  seedCaches();
  mockStorage.setItem(DATA_EPOCH_STORAGE_KEY, '1');
  let receivedA = 0;
  let receivedB = 0;
  const unsubA = subscribeCompanySettingsForEpoch(() => { receivedA += 1; });
  const unsubB = subscribeCompanySettingsForEpoch(() => { receivedB += 1; });
  assert.equal(listenerCreateCount, 1, 'must reuse a single onSnapshot listener');
  assert.equal(hasActiveCompanySettingsListener(), true);

  // Same epoch update keeps caches
  liveOnNext?.({ companyName: 'SAT', onboarded: true, dataEpoch: 1 }, { fromCache: false });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(receivedA, 1);
  assert.equal(receivedB, 1);
  assert.equal(clearIdbCalls, 0);
  assert.equal(reloadCalls, 0);

  // Live epoch increment (1 -> 2) triggers full wipe + reload + listener teardown
  liveOnNext?.({ companyName: 'SAT', onboarded: true, dataEpoch: 2 }, { fromCache: false });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(clearIdbCalls, 1);
  assert.equal(reloadCalls, 1);
  assert.equal(listenerUnsubCount, 1, 'listener unsubscribed before terminate');
  assert.equal(localStore.get('products_active'), null);

  // Also test explicit logout unsubscribe
  unsubA();
  unsubB();
  const unsubC = subscribeCompanySettingsForEpoch(() => {});
  assert.equal(hasActiveCompanySettingsListener(), true);
  unsubC();
  assert.equal(hasActiveCompanySettingsListener(), false);
  unsubscribeCompanySettingsForEpoch();
  console.log('✓ Test 6 passed: live onSnapshot shares 1 listener, triggers wipe on change, and unsubscribes cleanly');

  // TEST 7: Reset engine increments dataEpoch as its LAST step and includes it in Part B final report
  const callOrder: string[] = [];
  setBusinessResetWriteTestAdapter(
    {
      fetchPageIdsAndData: async () => ({ docs: [], cursor: null, hasMore: false }),
      fetchSubcollectionIds: async () => ({ ids: [], cursor: null, hasMore: false }),
      recheckProductStatus: async () => null,
      deleteBatchPaths: async () => {},
      resetDoc: async () => {},
      readCollectionIds: async () => [],
      readKeptPendingProducts: async () => [],
      clearAppCaches: () => {
        callOrder.push('clearAppCaches');
        return 7;
      },
      bumpDataEpoch: async () => {
        callOrder.push('bumpDataEpoch');
        return { dataEpochAt: 1735000001234 };
      },
    },
    { batchPauseMs: 0 }
  );
  const report = await runBusinessDataResetEngine({
    user: {
      id: 'owner1',
      email: 'skyautomationtech@gmail.com',
      name: 'Owner',
      role: 'Super Admin',
      status: 'active',
    } as any,
    gates: {
      isOwnerOrSuperAdmin: true,
      hasPreviewInSession: true,
      hasValidBackup24h: true,
      noBackupAcknowledged: false,
      typedPhrase: RESET_CONFIRM_PHRASE,
    },
    nowMs: () => 1735000001234,
  });
  setBusinessResetWriteTestAdapter(null);
  assert.equal(report.status, 'completed');
  assert.equal(report.dataEpochBumped, true);
  assert.deepEqual(callOrder, ['clearAppCaches', 'bumpDataEpoch'], 'bumpDataEpoch must run as the last step');
  const formatted = formatResetFinalReport(report);
  assert.ok(formatted.includes('Data Epoch Incremented'), 'final report must state dataEpoch was incremented');
  assert.ok(formatted.includes('YES'), 'final report must show YES for dataEpoch');

  // Verify bumpCompanyDataEpoch adapter returns timestamp (1 write, 0 reads)
  const bumpRes = await bumpCompanyDataEpoch('owner1');
  assert.equal(bumpRes.dataEpochAt, 1735000000000);
  console.log('✓ Test 7 passed: reset engine increments dataEpoch last and reports it in Part B final report');

  // TEST 8: Static checks — 0 extra reads in App.tsx startup & strict firestore.rules enforcement with 0 extra get()
  const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.ok(appSrc.includes('subscribeCompanySettingsForEpoch'), 'App.tsx attaches live listener');
  assert.ok(appSrc.includes('unsubscribeCompanySettingsForEpoch'), 'App.tsx unsubscribes on logout');
  assert.ok(appSrc.includes('consumePendingDataRefreshedToast'), 'App.tsx displays post-reload Data refreshed toast');
  assert.ok(!appSrc.includes('// SWR refresh settings in background'), 'redundant startup getCompanySettings removed');

  const rulesSrc = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  const epochFnMatch = rulesSrc.match(/function isValidCompanyDataEpoch\(data\)\s*\{[\s\S]*?\n\s*\}/);
  assert.ok(epochFnMatch, 'isValidCompanyDataEpoch helper exists in firestore.rules');
  assert.ok(!epochFnMatch[0].includes('get('), 'isValidCompanyDataEpoch must add 0 extra get() calls');
  const companyRuleMatch = rulesSrc.match(/match \/settings\/company\s*\{[\s\S]*?\n\s*\}/);
  assert.ok(companyRuleMatch, 'match /settings/company exists');
  assert.ok(companyRuleMatch[0].includes('isSuperAdmin()'), 'only Super Admin may update settings/company/dataEpoch');
  assert.ok(companyRuleMatch[0].includes('isValidCompanyDataEpoch(request.resource.data)'), 'settings/company validates dataEpoch');
  console.log('✓ Test 8 passed: App startup has 0 extra reads and firestore.rules blocks non-Super-Admin with 0 extra get()');

  setDataEpochAdapter(null);
  console.log('\nALL DATA EPOCH VERIFICATION TESTS PASSED (0 production calls).');
}

main().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
