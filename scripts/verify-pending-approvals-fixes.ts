import assert from 'node:assert/strict';
import { auth, db } from '../src/firebase/config';
import {
  addProduct,
  batchDeletePendingDuplicates,
  deleteProduct,
  getPendingApprovalsFreshPage,
  localStore,
  updateProduct,
} from '../src/firebase/db';
import {
  DASHBOARD_INVENTORY_DOC_ID,
  DASHBOARD_SUMMARY_COLLECTION,
  createEmptyInventorySummary,
  getCachedDashboardInventorySummary,
  onDashboardInventorySummaryChange,
  resetDashboardSummaryCache,
  setDashboardSummaryAdapter,
} from '../src/firebase/dashboardSummary';
import {
  resetCircuitBreaker,
  resetFirestoreMeter,
  setFirestoreMeterEnabled,
  setMeteredFirestoreMockHandlers,
} from '../src/firebase/meteredFirestore';
import {
  PRODUCT_BARCODE_INDEX_COLLECTION,
  PRODUCT_SKU_INDEX_COLLECTION,
  DuplicateProductKeyError,
  findDuplicateGroupsInPending,
  getDuplicateProductIds,
  isDuplicateProductKeyError,
  pickKeepAndDeleteIds,
} from '../src/utils/pendingDuplicates';
import type { Product } from '../src/types';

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
  Object.defineProperty(globalThis, 'localStorage', { value: storageMock, configurable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: storageMock, configurable: true });
}

interface QuerySpec {
  collectionPath: string;
  filters: Array<{ field: string; op: string; value: any }>;
  limitCount: number | null;
  startAfterId: string | null;
  orderByDocId: boolean;
}

function unwrapFirestoreValue(v: any): any {
  if (v === null || v === undefined || typeof v !== 'object') return v;
  if ('booleanValue' in v) return v.booleanValue;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('nullValue' in v) return null;
  return v;
}

function parseQuery(q: any): QuerySpec {
  const qObj = q?._query || q;
  const spec: QuerySpec = {
    collectionPath:
      qObj?.path?.segments?.join('/') ||
      q?._path?.segments?.join('/') ||
      q?.path ||
      'unknown',
    filters: [],
    limitCount: null,
    startAfterId: null,
    orderByDocId: false,
  };
  if (Array.isArray(qObj?.filters)) {
    for (const f of qObj.filters) {
      const field =
        f?.field?.segments?.join('.') ||
        (typeof f?.field === 'string' ? f.field : f?._fieldPath?.internalPath?.segments?.join('.')) ||
        '';
      spec.filters.push({ field, op: f?.op || '==', value: unwrapFirestoreValue(f?.value) });
    }
  }
  if (Array.isArray(qObj?.explicitOrderBy)) {
    for (const o of qObj.explicitOrderBy) {
      const segs = o?.field?.segments;
      if (Array.isArray(segs) && segs.includes('__name__')) {
        spec.orderByDocId = true;
      }
    }
  }
  if (typeof qObj?.limit === 'number' && Number.isFinite(qObj.limit)) {
    spec.limitCount = qObj.limit;
  }
  const bound = qObj?.startAt?.position;
  if (Array.isArray(bound) && bound.length > 0) {
    const first = bound[0];
    if (typeof first === 'string') spec.startAfterId = first;
    else if (first?.referenceValue) {
      const parts = String(first.referenceValue).split('/');
      spec.startAfterId = parts[parts.length - 1] || null;
    } else if (first?.stringValue) {
      spec.startAfterId = first.stringValue;
    }
  }
  return spec;
}

function docPathFromRef(ref: any): string {
  if (typeof ref === 'string') return ref;
  return ref?.path || ref?._key?.path?.segments?.join('/') || '';
}

function collectionFromRef(ref: any): string {
  const p = docPathFromRef(ref);
  const parts = p.split('/').filter(Boolean);
  return parts.length >= 2 ? parts.slice(0, -1).join('/') : p;
}

function idFromRef(ref: any): string {
  if (ref?.id && !String(ref.id).includes('/')) return String(ref.id);
  const parts = docPathFromRef(ref).split('/').filter(Boolean);
  return parts[parts.length - 1] || `auto_${Math.random().toString(36).slice(2, 10)}`;
}

function makeProduct(overrides: Partial<Product> & { id: string }): Product {
  return {
    name: `Product ${overrides.id}`,
    sku: `SKU-${overrides.id.toUpperCase()}`,
    category: 'Accessories',
    mainCategory: 'Accessories',
    subCategory: '',
    childCategory: '',
    brand: 'SkyBrand',
    subBrand: 'RTX',
    description: '',
    notes: '',
    costPrice: 100,
    sellingPrice: 200,
    reorderThreshold: 5,
    images: [],
    imageUrls: [],
    variants: [
      {
        id: `v-${overrides.id}`,
        color: 'Black',
        model: 'Standard',
        stock: 5,
        variantSku: `SKU-${overrides.id.toUpperCase()}-V1`,
        barcodeValue: `RTX-${overrides.id.slice(-4).toUpperCase()}`,
        sameAsProductPrice: true,
        sellingPrice: 200,
        costPrice: 100,
      },
    ],
    totalStock: 5,
    stockStatus: 'in_stock',
    archived: false,
    status: 'pending_review',
    barcodeValue: `BC-${overrides.id.toUpperCase()}`,
    createdAt: 1700000000000,
    submittedAt: 1700000000000,
    createdById: 'admin-1',
    createdBy: 'Admin One',
    submittedBy: { uid: 'admin-1', name: 'Admin One', role: 'admin' },
    ...overrides,
  } as Product;
}

async function main() {
  setupMockStorage();
  resetCircuitBreaker();
  setFirestoreMeterEnabled(false);

  // Set fake signed-in user (no real Firebase auth/network call)
  const fakeUser = {
    uid: 'superadmin-1',
    email: 'owner@test.local',
    _stopProactiveRefresh: () => {},
  };
  Object.defineProperty(auth, 'currentUser', {
    get: () => fakeUser,
    set: () => {},
    configurable: true,
  });

  // In-memory mock Firestore store
  const store = new Map<string, Record<string, any>>();
  const stats = {
    getDocsCalls: 0,
    getDocsFromCacheCalls: 0,
    getDocsFromServerCalls: 0,
    getDocsFromServerDocsReturned: 0,
    txnCalls: 0,
    txnWrites: 0,
  };

  let txnLock: Promise<void> = Promise.resolve();

  const makeSnap = (path: string, data: Record<string, any> | undefined) => {
    const id = path.split('/').pop() || '';
    return {
      id,
      ref: { path, id },
      exists: () => data !== undefined,
      data: () => (data ? structuredClone(data) : undefined),
      metadata: { fromCache: false },
    };
  };

  const runMockTxn = async (_db: any, fn: (txn: any) => Promise<any>) => {
    stats.txnCalls += 1;
    let release!: () => void;
    const prev = txnLock;
    txnLock = new Promise<void>((res) => {
      release = res;
    });
    await prev;
    try {
      const staged = new Map<string, Record<string, any> | null>();
      const txn = {
        get: async (ref: any) => {
          const p = docPathFromRef(ref);
          const data = staged.has(p) ? staged.get(p) ?? undefined : store.get(p);
          return makeSnap(p, data);
        },
        set: (ref: any, data: Record<string, any>) => {
          const p = docPathFromRef(ref);
          staged.set(p, structuredClone(data));
          stats.txnWrites += 1;
        },
        update: (ref: any, patch: Record<string, any>) => {
          const p = docPathFromRef(ref);
          const base = staged.has(p) ? staged.get(p) : store.get(p);
          if (!base) throw new Error(`Document missing on update: ${p}`);
          staged.set(p, { ...structuredClone(base), ...structuredClone(patch) });
          stats.txnWrites += 1;
        },
        delete: (ref: any) => {
          const p = docPathFromRef(ref);
          staged.set(p, null);
          stats.txnWrites += 1;
        },
      };
      const result = await fn(txn);
      staged.forEach((val, key) => {
        if (val === null) store.delete(key);
        else store.set(key, val);
      });
      return result;
    } finally {
      release();
    }
  };

  const runQuery = (q: any) => {
    const spec = parseQuery(q);
    const colPrefix = `${spec.collectionPath}/`;
    const matched: Array<{ id: string; path: string; data: Record<string, any> }> = [];

    for (const [k, v] of store.entries()) {
      if (!k.startsWith(colPrefix)) continue;
      const rest = k.slice(colPrefix.length);
      if (rest.includes('/')) continue;

      let ok = true;
      for (const f of spec.filters) {
        if (f.op === '==' && v[f.field] !== f.value) {
          ok = false;
          break;
        }
      }
      if (ok) matched.push({ id: rest, path: k, data: v });
    }

    matched.sort((a, b) => a.id.localeCompare(b.id));
    let sliced = matched;
    if (spec.startAfterId) {
      sliced = sliced.filter((m) => m.id.localeCompare(spec.startAfterId!) > 0);
    }
    if (spec.limitCount !== null) {
      sliced = sliced.slice(0, spec.limitCount);
    }
    const docs = sliced.map((m) => makeSnap(m.path, m.data));
    return {
      docs,
      size: docs.length,
      empty: docs.length === 0,
      metadata: { fromCache: false },
      forEach: (cb: any) => docs.forEach(cb),
    };
  };

  const mockDoc = (_dbOrCol: any, pathOrFirst?: string, ...rest: string[]) => {
    const fullPath = [pathOrFirst, ...rest].filter(Boolean).join('/');
    if (!fullPath) {
      const id = `auto_${Math.random().toString(36).slice(2, 10)}`;
      return { path: `products/${id}`, id };
    }
    const parts = fullPath.split('/').filter(Boolean);
    if (parts.length % 2 === 1) {
      const id = `auto_${Math.random().toString(36).slice(2, 10)}`;
      return { path: `${fullPath}/${id}`, id };
    }
    return { path: fullPath, id: parts[parts.length - 1] };
  };

  setMeteredFirestoreMockHandlers({
    getDocs: async (q: any) => {
      stats.getDocsCalls += 1;
      return runQuery(q);
    },
    getDocsFromCache: async (q: any) => {
      stats.getDocsFromCacheCalls += 1;
      return runQuery(q);
    },
    getDocsFromServer: async (q: any) => {
      stats.getDocsFromServerCalls += 1;
      const snap = runQuery(q);
      stats.getDocsFromServerDocsReturned += snap.size;
      return snap;
    },
    getDoc: async (ref: any) => {
      const p = docPathFromRef(ref);
      return makeSnap(p, store.get(p));
    },
    runTransaction: runMockTxn,
  });

  setDashboardSummaryAdapter({
    getDb: () => db,
    doc: (d: any, ...segs: string[]) => {
      const p = segs.join('/');
      return { path: p, id: segs[segs.length - 1] };
    },
    getDoc: async (ref: any) => {
      const p = docPathFromRef(ref);
      return makeSnap(p, store.get(p));
    },
    runTransaction: runMockTxn,
  });

  const invPath = `${DASHBOARD_SUMMARY_COLLECTION}/${DASHBOARD_INVENTORY_DOC_ID}`;
  resetDashboardSummaryCache();
  resetFirestoreMeter();

  // Track sidebar badge updates via watcher (same path App.tsx uses)
  let latestSidebarBadge = -1;
  const unsub = onDashboardInventorySummaryChange((docVal) => {
    latestSidebarBadge = docVal?.pendingProductsCount ?? 0;
  });

  // =========================================================================
  // TEST 1: Fresh Pending Approvals load (23 docs on server, badge drifted 28)
  //         -> 1 server query <= 100 docs, bypasses cache, reconciles 28 -> 23
  // =========================================================================
  store.set(invPath, {
    ...createEmptyInventorySummary(1700000000000),
    pendingProductsCount: 28,
  });
  for (let i = 1; i <= 23; i += 1) {
    const id = `p_${String(i).padStart(3, '0')}`;
    store.set(`products/${id}`, makeProduct({ id }));
  }
  // Add approved & archived docs that must NOT appear in pending queue
  store.set('products/app_1', makeProduct({ id: 'app_1', status: 'approved', archived: false }));
  store.set('products/arch_1', makeProduct({ id: 'arch_1', status: 'pending_review', archived: true }));

  const page1 = await getPendingApprovalsFreshPage({
    pageSize: 100,
    isSuperAdmin: true,
    actorUid: 'superadmin-1',
  });

  assert.equal(stats.getDocsCalls, 0, 'Must bypass getDocs (productsPageMemoryCache/local cache)');
  assert.equal(stats.getDocsFromCacheCalls, 0, 'Must never call getDocsFromCache');
  assert.equal(stats.getDocsFromServerCalls, 1, 'Opening Pending Approvals must run exactly 1 server query');
  assert.ok(page1.queriedCount <= 100, `Query returned ${page1.queriedCount} docs (must be <= 100)`);
  assert.equal(page1.items.length, 23, 'Queue must show all 23 pending server docs');
  assert.equal(page1.hasMore, false);
  assert.equal(page1.reconciled, true, 'Super Admin session must reconcile drifted counter 28 -> 23');
  assert.equal(page1.previousPendingCount, 28);
  assert.equal(store.get(invPath)?.pendingProductsCount, 23, 'Firestore summary counter must now be 23');
  assert.equal(latestSidebarBadge, 23, 'Sidebar badge watcher must equal list size (23)');
  assert.equal(
    localStore.get<any>('products_badge_counts')?.pendingProductsCount,
    23,
    'Cached badge count must equal list size (23)'
  );

  // Re-open when counter is already equal -> 0 reconcile writes (no loops)
  const writesBeforeSecondOpen = stats.txnWrites;
  const page1Again = await getPendingApprovalsFreshPage({
    pageSize: 100,
    isSuperAdmin: true,
    actorUid: 'superadmin-1',
  });
  assert.equal(page1Again.reconciled, false, 'Must not rewrite summary when counter already matches');
  assert.equal(stats.txnWrites, writesBeforeSecondOpen, '0 txn writes when counter is already accurate');
  console.log('✓ Test 1 passed: 1 server query (<=100), list === badge === 23, drifted 28→23 reconciled once');

  // =========================================================================
  // TEST 2: Load more cursor when > 100 docs exist (105 pending docs)
  // =========================================================================
  store.clear();
  stats.getDocsFromServerCalls = 0;
  stats.txnWrites = 0;
  store.set(invPath, { ...createEmptyInventorySummary(), pendingProductsCount: 99 });
  for (let i = 1; i <= 105; i += 1) {
    const id = `bulk_${String(i).padStart(3, '0')}`;
    store.set(`products/${id}`, makeProduct({ id }));
  }
  const bigP1 = await getPendingApprovalsFreshPage({
    pageSize: 100,
    isSuperAdmin: true,
    actorUid: 'superadmin-1',
  });
  assert.equal(bigP1.items.length, 100, 'Page 1 must be capped at 100 docs');
  assert.equal(bigP1.hasMore, true, 'hasMore must be true when 105 docs exist');
  assert.equal(bigP1.reconciled, undefined, 'Must NOT reconcile when list is truncated (hasMore=true)');
  assert.equal(store.get(invPath)?.pendingProductsCount, 99, 'Summary untouched while truncated');

  const bigP2 = await getPendingApprovalsFreshPage({
    pageSize: 100,
    cursor: bigP1.lastDoc,
    isSuperAdmin: true,
    actorUid: 'superadmin-1',
    skipReconcile: true,
  });
  assert.equal(bigP2.items.length, 5, 'Load more page 2 must return remaining 5 docs');
  assert.equal(bigP2.hasMore, false);
  const combinedIds = new Set([...bigP1.items, ...bigP2.items].map((p) => p.id));
  assert.equal(combinedIds.size, 105, 'Combined cursor pages must contain all 105 unique docs');
  console.log('✓ Test 2 passed: 100-doc server page + Load more cursor yields 105 unique docs without premature reconcile');

  // =========================================================================
  // TEST 3: Double-click & idempotency retry create EXACTLY 1 doc & 1 counter bump
  // =========================================================================
  store.clear();
  store.set(invPath, { ...createEmptyInventorySummary(), pendingProductsCount: 0 });
  const idemId = 'prd_1700000123456_abcdef123456';
  const newProdInput = makeProduct({
    id: 'ignored',
    sku: 'RTX-MOUSE-001',
    barcodeValue: 'RTX-9A2B',
    variants: [
      {
        id: 'v1',
        color: 'Black',
        model: 'Wireless',
        stock: 10,
        variantSku: 'RTX-MOUSE-001-V1',
        barcodeValue: 'RTX-7C4D',
        sameAsProductPrice: true,
        sellingPrice: 1500,
        costPrice: 900,
      },
    ],
  });
  const { id: _dropId, ...prodPayload } = newProdInput;

  const [idA, idB] = await Promise.all([
    addProduct(prodPayload, 'admin-1', 'Admin One', { idempotencyId: idemId }),
    addProduct(prodPayload, 'admin-1', 'Admin One', { idempotencyId: idemId }),
  ]);
  assert.equal(idA, idemId);
  assert.equal(idB, idemId);

  const idC = await addProduct(prodPayload, 'admin-1', 'Admin One', { idempotencyId: idemId });
  assert.equal(idC, idemId);

  const productDocsAfterDouble = Array.from(store.keys()).filter((k) => k.startsWith('products/'));
  const stockLogsAfterDouble = Array.from(store.keys()).filter((k) => k.startsWith('stockLogs/'));
  assert.equal(productDocsAfterDouble.length, 1, 'Double click + retry must create EXACTLY 1 product doc');
  assert.equal(stockLogsAfterDouble.length, 1, 'Double click + retry must create EXACTLY 1 stockLog');
  assert.equal(store.get(invPath)?.pendingProductsCount, 1, 'pendingProductsCount must be incremented by exactly 1');
  assert.ok(store.has(`${PRODUCT_SKU_INDEX_COLLECTION}/sku_RTX-MOUSE-001`), 'Main SKU index doc written');
  assert.ok(store.has(`${PRODUCT_SKU_INDEX_COLLECTION}/sku_RTX-MOUSE-001-V1`), 'Variant SKU index doc written');
  assert.ok(store.has(`${PRODUCT_BARCODE_INDEX_COLLECTION}/bc_RTX-9A2B`), 'Main barcode index doc written');
  assert.ok(store.has(`${PRODUCT_BARCODE_INDEX_COLLECTION}/bc_RTX-7C4D`), 'Variant barcode index doc written');
  console.log('✓ Test 3 passed: Concurrent double submit & retry with same idempotencyId created 1 doc, 1 stockLog, +1 count');

  // =========================================================================
  // TEST 4: Duplicate SKU, variant SKU, and barcode blocked cleanly
  // =========================================================================
  resetCircuitBreaker();
  let dupMainSkuErr: unknown = null;
  try {
    await addProduct(
      {
        ...prodPayload,
        name: 'Different Name',
        barcodeValue: 'RTX-NEW1',
        variants: [{ id: 'vm1', color: 'Black', model: 'Std', stock: 1, variantSku: 'RTX-NEW-V1', barcodeValue: 'RTX-NV1' }],
      },
      'admin-2',
      'Admin Two',
      { idempotencyId: 'prd_other_001' }
    );
  } catch (e) {
    dupMainSkuErr = e;
  }
  assert.ok(isDuplicateProductKeyError(dupMainSkuErr), 'Duplicate main SKU must throw DuplicateProductKeyError');
  assert.match(
    (dupMainSkuErr as DuplicateProductKeyError).message,
    /A product with this SKU already exists/i
  );
  assert.equal((dupMainSkuErr as DuplicateProductKeyError).existingProductId, idemId);

  let dupVarSkuErr: unknown = null;
  try {
    await addProduct(
      {
        ...prodPayload,
        sku: 'RTX-UNIQUE-002',
        barcodeValue: 'RTX-NEW2',
        variants: [
          {
            id: 'vx',
            color: 'Red',
            model: 'Pro',
            stock: 2,
            variantSku: 'RTX-MOUSE-001-V1',
            barcodeValue: 'RTX-NEW3',
          },
        ],
      },
      'admin-2',
      'Admin Two',
      { idempotencyId: 'prd_other_002' }
    );
  } catch (e) {
    dupVarSkuErr = e;
  }
  assert.ok(isDuplicateProductKeyError(dupVarSkuErr), 'Duplicate variant SKU must be blocked');

  let dupBarcodeErr: unknown = null;
  try {
    await addProduct(
      {
        ...prodPayload,
        sku: 'RTX-UNIQUE-003',
        barcodeValue: 'RTX-9A2B',
        variants: [{ id: 'vb1', color: 'Black', model: 'Std', stock: 1, variantSku: 'RTX-UNQ3-V1', barcodeValue: 'RTX-NB1' }],
      },
      'admin-2',
      'Admin Two',
      { idempotencyId: 'prd_other_003' }
    );
  } catch (e) {
    dupBarcodeErr = e;
  }
  assert.ok(isDuplicateProductKeyError(dupBarcodeErr), 'Duplicate barcode must be blocked');

  // updateProduct trying to take an existing SKU must also fail
  await addProduct(
    {
      ...prodPayload,
      sku: 'RTX-OWN-004',
      barcodeValue: 'RTX-OWN4',
      variants: [{ id: 'vo1', color: 'Black', model: 'Std', stock: 1, variantSku: 'RTX-OWN-004-V1', barcodeValue: 'RTX-OV4' }],
    },
    'admin-1',
    'Admin One',
    { idempotencyId: 'prd_own_004' }
  );
  let dupUpdateErr: unknown = null;
  try {
    await updateProduct('prd_own_004', { sku: 'RTX-MOUSE-001' });
  } catch (e) {
    dupUpdateErr = e;
  }
  assert.ok(isDuplicateProductKeyError(dupUpdateErr), 'updateProduct must block colliding SKU');

  // deleteProduct releases index so SKU can be reused
  await deleteProduct('prd_own_004');
  assert.ok(!store.has(`${PRODUCT_SKU_INDEX_COLLECTION}/sku_RTX-OWN-004`), 'Deleted product releases SKU index');
  console.log('✓ Test 4 passed: Duplicate main SKU, variant SKU, barcode, and colliding update blocked; delete releases index');

  // =========================================================================
  // TEST 5: Duplicate cleanup tool (0 reads) + transactional batch delete + Approve All skips duplicates
  // =========================================================================
  store.clear();
  stats.getDocsFromServerCalls = 0;
  const dupA = makeProduct({ id: 'd_old', sku: 'DUP-1', barcodeValue: 'BC-DUP1', name: 'Cable Pro', brand: 'Sky', category: 'Cables', submittedAt: 1000 });
  const dupB = makeProduct({ id: 'd_mid', sku: 'DUP-1', barcodeValue: 'BC-DUP2', name: 'Cable Pro', brand: 'Sky', category: 'Cables', submittedAt: 2000 });
  const dupC = makeProduct({ id: 'd_new', sku: 'DUP-1', barcodeValue: 'BC-DUP3', name: 'Cable Pro', brand: 'Sky', category: 'Cables', submittedAt: 3000 });
  const clean1 = makeProduct({ id: 'clean_1', sku: 'CLN-1', barcodeValue: 'BC-CLN1', name: 'Unique Lamp', brand: 'Sky', category: 'Lights', submittedAt: 2500 });
  const approvedDoc = makeProduct({ id: 'app_safe', sku: 'APP-1', status: 'approved', archived: false });

  [dupA, dupB, dupC, clean1, approvedDoc].forEach((p) => {
    store.set(`products/${p.id}`, p);
  });
  store.set(`${PRODUCT_SKU_INDEX_COLLECTION}/sku_DUP-1`, {
    key: 'sku_DUP-1',
    rawValue: 'DUP-1',
    kind: 'sku',
    productId: 'd_old',
  });
  store.set(invPath, { ...createEmptyInventorySummary(), pendingProductsCount: 4 });

  const readsBeforeFindDupes = stats.getDocsFromServerCalls;
  const loadedPending = [dupA, dupB, dupC, clean1];
  const groups = findDuplicateGroupsInPending(loadedPending);
  assert.equal(stats.getDocsFromServerCalls, readsBeforeFindDupes, 'Find duplicates must use 0 Firestore reads');
  assert.equal(groups.length, 1);
  assert.equal(groups[0].products.length, 3);
  assert.equal(groups[0].oldestId, 'd_old');
  assert.equal(groups[0].newestId, 'd_new');

  const dupIdSet = getDuplicateProductIds(groups);
  const approveAllSafe = loadedPending.filter((p) => !dupIdSet.has(p.id));
  assert.deepEqual(
    approveAllSafe.map((p) => p.id),
    ['clean_1'],
    'Approve All must skip all duplicate-flagged items'
  );

  const pickNewest = pickKeepAndDeleteIds(groups[0], 'newest');
  assert.equal(pickNewest.keepId, 'd_new');
  assert.deepEqual(pickNewest.deleteIds.sort(), ['d_mid', 'd_old']);

  const pickOldest = pickKeepAndDeleteIds(groups[0], 'oldest');
  assert.equal(pickOldest.keepId, 'd_old');
  assert.deepEqual(pickOldest.deleteIds.sort(), ['d_mid', 'd_new']);

  const pickSelected = pickKeepAndDeleteIds(groups[0], 'selected', 'd_mid');
  assert.equal(pickSelected.keepId, 'd_mid');
  assert.deepEqual(pickSelected.deleteIds.sort(), ['d_new', 'd_old']);

  // Also pass an approved doc ID to confirm batchDeletePendingDuplicates skips non-pending docs
  const delRes = await batchDeletePendingDuplicates([...pickSelected.deleteIds, 'app_safe'], 'superadmin-1');
  assert.deepEqual(delRes.deletedIds.sort(), ['d_new', 'd_old']);
  assert.deepEqual(delRes.skippedIds, ['app_safe']);
  assert.equal(store.has('products/d_mid'), true, 'Chosen kept doc must remain');
  assert.equal(store.has('products/d_old'), false, 'Deleted duplicate must be removed');
  assert.equal(store.has('products/d_new'), false, 'Deleted duplicate must be removed');
  assert.equal(store.has('products/app_safe'), true, 'Approved doc must never be deleted by duplicate cleanup');
  assert.equal(store.has(`${PRODUCT_SKU_INDEX_COLLECTION}/sku_DUP-1`), false, 'Deleted owner index doc must be cleaned');
  assert.equal(store.get(invPath)?.pendingProductsCount, 2, 'pendingProductsCount must drop 4 -> 2 in same txn');
  assert.equal(getCachedDashboardInventorySummary()?.pendingProductsCount, 2, 'Sidebar badge cache must update to 2');

  unsub();
  console.log('✓ Test 5 passed: Find duplicates (0 reads), Keep newest/oldest/selected, transactional delete + counter 4→2, Approve All skips duplicates');

  console.log('\n=== BEFORE vs AFTER READ SUMMARY ===');
  console.log('Before: Opening Pending Approvals hit cached getProductsPage (limit 30/50, 5-min TTL) + separate badge query.');
  console.log('After:  Opening Pending Approvals = 1 getDocsFromServer query (limit <=100, 0 cache reads) + 1 single-doc txn check (0 writes when aligned).');
  console.log('After:  Find duplicates = 0 extra Firestore reads (runs on already-loaded list).');
  console.log('ALL PENDING APPROVALS MOCKED TESTS PASSED!');
  process.exit(0);
}

main().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
