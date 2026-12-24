import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { auth, db } from '../src/firebase/config';
import {
  addBrand,
  addCategory,
  addProduct,
  addProductColor,
  addProductModel,
  addStockLog,
  archiveProduct,
  deleteBrand,
  deleteCategory,
  deleteProduct,
  deleteProductColor,
  deleteProductModel,
  findProductInLocalCaches,
  getAllUsers,
  getBrands,
  getCategories,
  getProductById,
  getProductColors,
  getProductModels,
  getProductsPage,
  getStockLogs,
  invalidateProductsCache,
  invalidateStockLogsCache,
  localStore,
  createUserProfile,
  updateCategory,
  updateProduct,
  updateUserProfile,
} from '../src/firebase/db';
import {
  DASHBOARD_INVENTORY_DOC_ID,
  DASHBOARD_SUMMARY_COLLECTION,
  computeDashboardInventorySummaryFromProducts,
  onDashboardInventorySummaryChange,
  resetDashboardSummaryCache,
  setDashboardSummaryAdapter,
  type DashboardInventorySummaryDoc,
} from '../src/firebase/dashboardSummary';
import {
  dbCache,
  removeUserFromCache,
} from '../src/firebase/sessionProfile';
import {
  doc,
  resetCircuitBreaker,
  resetFirestoreMeter,
  setFirestoreMeterEnabled,
  setMeteredFirestoreMockHandlers,
} from '../src/firebase/meteredFirestore';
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
  Object.defineProperty(globalThis, 'localStorage', {
    value: storageMock,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storageMock,
    configurable: true,
  });
}

function verifyStaticNoSaveFullRefreshGuards() {
  const root = process.cwd();
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const formSrc = fs.readFileSync(path.join(root, 'src/components/ProductFormModal.tsx'), 'utf8');
  const prodMgmtSrc = fs.readFileSync(path.join(root, 'src/components/ProductManagement.tsx'), 'utf8');
  const stockSrc = fs.readFileSync(path.join(root, 'src/components/StockOperations.tsx'), 'utf8');
  const userMgmtSrc = fs.readFileSync(path.join(root, 'src/components/UserManagement.tsx'), 'utf8');
  const dbSrc = fs.readFileSync(path.join(root, 'src/firebase/db.ts'), 'utf8');

  // 1. App.tsx: no getProductBadgeCounts, scoped refreshApplicationData, dashboard_summary/inventory badges
  assert.ok(!appSrc.includes('getProductBadgeCounts('), 'App.tsx must not call getProductBadgeCounts()');
  assert.ok(
    !appSrc.includes('getInventoryDashboardSummary('),
    'App.tsx must not call legacy getInventoryDashboardSummary()'
  );
  assert.ok(
    appSrc.includes('onDashboardInventorySummaryChange(') &&
      appSrc.includes('loadDashboardInventorySummaryOnce('),
    'App.tsx must source badge counters from dashboard_summary/inventory'
  );
  assert.ok(
    !appSrc.includes('handleMigrateBarcodes') ||
      !/handleMigrateBarcodes[\s\S]{0,450}refreshApplicationData\(/.test(appSrc),
    'handleMigrateBarcodes must not invoke full refreshApplicationData()'
  );
  assert.ok(
    !/executeClearSampleData[\s\S]{0,3500}refreshApplicationData\(/.test(appSrc),
    'executeClearSampleData must not invoke refreshApplicationData()'
  );
  const refreshFnMatch = appSrc.match(
    /const refreshApplicationData\s*=[\s\S]*?return run;\s*\};/
  );
  assert.ok(refreshFnMatch, 'refreshApplicationData definition must exist in App.tsx');
  assert.ok(
    !refreshFnMatch[0].includes('getProductBadgeCounts'),
    'Scoped refreshApplicationData must not call getProductBadgeCounts()'
  );
  assert.ok(
    refreshFnMatch[0].includes('targetTab === \'products\''),
    'refreshApplicationData must branch cleanly by targetTab (current screen only)'
  );

  // 2. ProductFormModal.tsx: zero calls to onRefreshData
  assert.equal(
    (formSrc.match(/\bonRefreshData\s*\(/g) || []).length,
    0,
    'ProductFormModal.tsx must never invoke onRefreshData()'
  );

  // 3. ProductManagement.tsx: onRefreshData only in refreshQueueWithState (explicit Refresh/Retry button)
  const prodRefreshCalls = (prodMgmtSrc.match(/\bonRefreshData\s*\?\.\(|\bonRefreshData\s*\(/g) || []).length;
  assert.equal(
    prodRefreshCalls,
    1,
    `ProductManagement.tsx must have at most 1 explicit Refresh call to onRefreshData, found ${prodRefreshCalls}`
  );
  assert.ok(
    prodMgmtSrc.includes('refreshQueueWithState'),
    'Explicit refreshQueueWithState must remain for user-pressed Refresh'
  );

  // 4. StockOperations.tsx: zero calls to onRefreshData in handleTransaction or anywhere else
  assert.equal(
    (stockSrc.match(/\bonRefreshData\s*\(/g) || []).length,
    0,
    'StockOperations.tsx must not call onRefreshData() after saves'
  );
  const stockTxnMatch = stockSrc.match(/const handleTransaction[\s\S]*?finally\s*\{[\s\S]*?\}\s*\};/);
  assert.ok(stockTxnMatch, 'handleTransaction must exist in StockOperations.tsx');
  assert.ok(
    !stockTxnMatch[0].includes('refreshLedger('),
    'StockOperations handleTransaction must prepend stock log locally without re-running refreshLedger()'
  );

  // 5. UserManagement.tsx: fetchUsersList called ONLY by the explicit Refresh button
  const fetchUsersCallMatches = userMgmtSrc.match(/\bfetchUsersList\s*\(/g) || [];
  // Definition doesn't match `fetchUsersList(`, only calls match it
  assert.equal(
    fetchUsersCallMatches.length,
    1,
    `UserManagement.tsx must call fetchUsersList() ONLY once (explicit Refresh button), found ${fetchUsersCallMatches.length}`
  );

  // 6. db.ts: zero invalidateProductsCache calls outside syncProductStockStatuses, zero invalidateStockLogsCache inside addStockLog
  const invProdMatches = dbSrc.match(/(?<!function\s)invalidateProductsCache\(\)/g) || [];
  assert.equal(
    invProdMatches.length,
    1,
    `db.ts should only retain invalidateProductsCache() in syncProductStockStatuses (admin bulk helper), found ${invProdMatches.length}`
  );
  const addStockLogBlock = dbSrc.match(/export async function addStockLog[\s\S]*?^\}/m);
  assert.ok(addStockLogBlock, 'addStockLog function must exist in db.ts');
  assert.ok(
    !addStockLogBlock[0].includes('invalidateStockLogsCache'),
    'addStockLog must not wipe stockLogsMemoryCache'
  );

  console.log('✓ Static checks passed: 0 save-triggered refreshApplicationData/onRefreshData/fetchUsersList calls');
}

async function verifyMockedMutationReadsAndCaches() {
  resetCircuitBreaker();
  resetFirestoreMeter();
  resetDashboardSummaryCache();
  invalidateProductsCache();
  invalidateStockLogsCache();
  dbCache.clearAll();
  localStorage.clear();
  setFirestoreMeterEnabled(true);

  const origCurrentUserDesc = Object.getOwnPropertyDescriptor(auth, 'currentUser');
  Object.defineProperty(auth, 'currentUser', {
    value: {
      uid: 'uid-sa',
      email: 'skyautomationtech@gmail.com',
      _stopProactiveRefresh: () => {},
      _startProactiveRefresh: () => {},
    },
    configurable: true,
  });

  // In-memory simulated Firestore store
  const docsStore = new Map<string, Record<string, any>>();

  const makeProduct = (id: string, name: string, sku: string, stock: number, status: 'approved' | 'pending_review' = 'approved'): Product => ({
    id,
    name,
    sku,
    category: 'Smart Switches',
    mainCategory: 'Smart Switches',
    brand: 'Sky',
    subBrand: 'GZ',
    subBrandId: 'GZ',
    costPrice: 500,
    sellingPrice: 800,
    reorderThreshold: 2,
    images: ['https://res.cloudinary.com/demo/image/upload/v1/sample.jpg'],
    imageUrls: ['https://res.cloudinary.com/demo/image/upload/v1/sample.jpg'],
    variants: [
      {
        id: 'v-1',
        color: 'Black',
        model: 'Standard',
        stock,
        costPrice: 500,
        sellingPrice: 800,
        sameAsProductPrice: true,
      },
    ],
    totalStock: stock,
    reservedQty: 0,
    stockStatus: stock <= 0 ? 'out_of_stock' : stock <= 2 ? 'low_stock' : 'in_stock',
    status,
    archived: false,
    createdAt: 1_700_000_000_000,
  });

  const p1 = makeProduct('p-1', 'Alpha Switch', 'SW-001', 10, 'approved');
  const p2 = makeProduct('p-2', 'Beta Sensor', 'SN-002', 5, 'approved');
  docsStore.set('products/p-1', p1);
  docsStore.set('products/p-2', p2);
  docsStore.set('categories/cat-1', { name: 'Smart Switches', level: 'main', parentId: null });
  docsStore.set('brands/brand-1', { name: 'Sky', createdAt: 1_700_000_000_000 });
  docsStore.set('productColors/col-1', { name: 'Black', hexCode: '#000000' }); // legacy doc with hexCode to verify it is ignored on read
  docsStore.set('productModels/mod-1', { name: 'Standard' });
  docsStore.set('users/uid-sa', {
    email: 'skyautomationtech@gmail.com',
    name: 'Super Admin',
    role: 'superadmin',
    active: true,
    status: 'approved',
    createdAt: 1_700_000_000_000,
  });
  docsStore.set('stockLogs/log-1', {
    productId: 'p-1',
    productName: 'Alpha Switch',
    type: 'in',
    qty: 10,
    reason: 'Opening Stock',
    userId: 'uid-sa',
    userName: 'Super Admin',
    beforeQty: 0,
    afterQty: 10,
    refNo: 'OPEN-STOCK',
    timestamp: 1_700_000_000_000,
  });

  const initialSummary = computeDashboardInventorySummaryFromProducts([p1, p2], 'uid-sa');
  docsStore.set(`${DASHBOARD_SUMMARY_COLLECTION}/${DASHBOARD_INVENTORY_DOC_ID}`, initialSummary);

  // Track every single query & getDoc executed
  const readLog: Array<{ op: 'getDoc' | 'getDocs' | 'getCountFromServer'; target: string }> = [];
  let autoIdSeq = 100;

  const listByCollection = (col: string) => {
    const out: Array<{ id: string; data: () => any }> = [];
    for (const [k, v] of docsStore.entries()) {
      if (k.startsWith(`${col}/`)) {
        const id = k.slice(col.length + 1);
        out.push({ id, data: () => ({ ...v }) });
      }
    }
    return out;
  };

  setDashboardSummaryAdapter({
    getDb: () => ({ _mockDb: true }),
    getCurrentUid: () => 'uid-sa',
    doc: (_db, col, id) => ({ path: `${col}/${id}`, id }),
    getDoc: async (ref: any) => {
      const p = String(ref?.path || '');
      readLog.push({ op: 'getDoc', target: p });
      const val = docsStore.get(p);
      return {
        exists: () => Boolean(val),
        id: p.split('/').pop(),
        metadata: { fromCache: false },
        data: () => (val ? { ...val } : null),
      };
    },
  });

  setMeteredFirestoreMockHandlers({
    getCountFromServer: async (q: any) => {
      const col = (q?._query?.path?.segments || []).join('/') || 'unknown';
      readLog.push({ op: 'getCountFromServer', target: col });
      return { data: () => ({ count: 0 }) };
    },
    getDocsFromCache: async () => ({
      empty: true,
      size: 0,
      metadata: { fromCache: true },
      docs: [],
      forEach: () => {},
    }),
    getDoc: async (ref: any) => {
      const p = String(ref?.path || '');
      readLog.push({ op: 'getDoc', target: p });
      const val = docsStore.get(p);
      return {
        exists: () => Boolean(val),
        id: p.split('/').pop(),
        metadata: { fromCache: false },
        data: () => (val ? { ...val } : null),
      };
    },
    getDocs: async (q: any) => {
      const segs: string[] = q?._query?.path?.segments || [];
      const col = segs.join('/') || 'unknown';
      readLog.push({ op: 'getDocs', target: col });
      let rows = listByCollection(col);
      const unwrapFirestoreValue = (v: any): any => {
        if (!v || typeof v !== 'object') return v;
        if ('booleanValue' in v) return Boolean(v.booleanValue);
        if ('stringValue' in v) return String(v.stringValue);
        if ('integerValue' in v) return Number(v.integerValue);
        if ('doubleValue' in v) return Number(v.doubleValue);
        if ('nullValue' in v) return null;
        return v;
      };
      const filters: any[] = q?._query?.filters || [];
      for (const f of filters) {
        const fieldPath = f?.field?.segments?.join('.') || '';
        const opStr = String(f?.op || '==');
        const val = unwrapFirestoreValue(f?.value);
        if (fieldPath && (opStr === 'EQUAL' || opStr === '==')) {
          rows = rows.filter((r) => r.data()?.[fieldPath] === val);
        }
      }
      const lim = Number(q?._query?.limit ?? 0);
      if (lim > 0) rows = rows.slice(0, lim);
      return {
        empty: rows.length === 0,
        size: rows.length,
        metadata: { fromCache: false },
        docs: rows,
        forEach: (cb: any) => rows.forEach((d) => cb(d)),
      };
    },
    addDoc: async (colRef: any, data: any) => {
      const segs: string[] = colRef?._path?.segments || colRef?.path?.split('/') || [];
      const col = segs.join('/') || 'unknown';
      const newId = `auto-${++autoIdSeq}`;
      docsStore.set(`${col}/${newId}`, { ...data });
      return { id: newId, path: `${col}/${newId}` };
    },
    setDoc: async (ref: any, data: any, opts?: any) => {
      const p = String(ref?.path || '');
      const prev = opts?.merge ? docsStore.get(p) || {} : {};
      docsStore.set(p, { ...prev, ...data });
    },
    updateDoc: async (ref: any, data: any) => {
      const p = String(ref?.path || '');
      const prev = docsStore.get(p) || {};
      docsStore.set(p, { ...prev, ...data });
    },
    deleteDoc: async (ref: any) => {
      const p = String(ref?.path || '');
      docsStore.delete(p);
    },
    writeBatch: () => {
      const staged: Array<() => void> = [];
      const b = {
        set: (ref: any, data: any, opts?: any) => {
          const p = String(ref?.path || '');
          staged.push(() => {
            const prev = opts?.merge ? docsStore.get(p) || {} : {};
            docsStore.set(p, { ...prev, ...data });
          });
          return b;
        },
        update: (ref: any, data: any) => {
          const p = String(ref?.path || '');
          staged.push(() => {
            const prev = docsStore.get(p) || {};
            docsStore.set(p, { ...prev, ...data });
          });
          return b;
        },
        delete: (ref: any) => {
          const p = String(ref?.path || '');
          staged.push(() => {
            docsStore.delete(p);
          });
          return b;
        },
        commit: async () => {
          for (const op of staged) op();
        },
      };
      return b;
    },
    runTransaction: async (_db: any, fn: (txn: any) => Promise<any>) => {
      const staged: Array<() => void> = [];
      const txn = {
        get: async (ref: any) => {
          const p = String(ref?.path || '');
          readLog.push({ op: 'getDoc', target: p });
          const val = docsStore.get(p);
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
            const prev = opts?.merge ? docsStore.get(p) || {} : {};
            docsStore.set(p, { ...prev, ...data });
          });
        },
        update: (ref: any, data: any) => {
          const p = String(ref?.path || '');
          staged.push(() => {
            const prev = docsStore.get(p) || {};
            docsStore.set(p, { ...prev, ...data });
          });
        },
        delete: (ref: any) => {
          const p = String(ref?.path || '');
          staged.push(() => {
            docsStore.delete(p);
          });
        },
      };
      const res = await fn(txn);
      staged.forEach((apply) => apply());
      return res;
    },
  });

  // Subscribe to dashboard inventory summary notifications (simulates App.tsx sidebar badge listener)
  let latestInvSummary: DashboardInventorySummaryDoc | null = null;
  const unsubSummary = onDashboardInventorySummaryChange((docVal) => {
    latestInvSummary = docVal;
  });

  try {
    // ---------------------------------------------------------
    // Phase 1: Warm up initial module caches (startup + products page 1 + users + stockLogs)
    // ---------------------------------------------------------
    await Promise.all([
      getCategories(false),
      getBrands(false),
      getProductColors(false),
      getProductModels(false),
      getProductsPage({ pageSize: 30, archived: false, status: 'approved' }),
      getStockLogs(undefined, 80, false),
      getAllUsers(false),
    ]);

    // Clear readLog so we strictly measure post-warm-up save operations!
    readLog.length = 0;

    // ---------------------------------------------------------
    // Phase 2: Save a new product (addProduct)
    // Expectation: ONLY transaction summary read (1 getDoc), 0 startup queries!
    // ---------------------------------------------------------
    const newProdId = await addProduct(
      {
        name: 'Gamma Relay',
        sku: 'RL-003',
        category: 'Smart Switches',
        mainCategory: 'Smart Switches',
        brand: 'Sky',
        subBrand: 'GZ',
        subBrandId: 'GZ',
        costPrice: 300,
        sellingPrice: 550,
        reorderThreshold: 2,
        images: ['https://res.cloudinary.com/demo/image/upload/v1/relay.jpg'],
        variants: [
          {
            id: 'v-1',
            color: 'Black',
            model: 'Standard',
            stock: 4,
            costPrice: 300,
            sellingPrice: 550,
            sameAsProductPrice: true,
          },
        ],
        archived: false,
        status: 'approved',
        createdAt: 1_700_000_005_000,
      },
      'uid-sa',
      'Super Admin'
    );

    const startupReadsOnAdd = readLog.filter(
      (r) =>
        r.target !== `${DASHBOARD_SUMMARY_COLLECTION}/${DASHBOARD_INVENTORY_DOC_ID}` &&
        r.target !== `products/${newProdId}` &&
        !r.target.startsWith('productSkuIndex/') &&
        !r.target.startsWith('productBarcodeIndex/')
    );
    assert.equal(
      startupReadsOnAdd.length,
      0,
      `Saving a product must trigger 0 startup queries! Unexpected reads: ${JSON.stringify(startupReadsOnAdd)}`
    );
    assert.equal(
      readLog.filter((r) => r.op !== 'getDoc').length,
      0,
      'Saving a product must trigger 0 collection queries'
    );
    assert.ok(
      readLog.length <= 2,
      `addProduct should perform only summary + SKU uniqueness index reads (<=2), got ${readLog.length}`
    );
    assert.equal(
      readLog.filter((r) => r.op === 'getCountFromServer').length,
      0,
      'Saving a product must trigger 0 getCountFromServer calls'
    );

    // Subsequent reads across catalog page 1, lookup tables, stock logs, and single-product lookup MUST hit cache with 0 reads!
    const readsBeforeFollowUp = readLog.length;
    const pageAfterAdd = await getProductsPage({ pageSize: 30, archived: false, status: 'approved' });
    const catsAfterAdd = await getCategories(false);
    const brandsAfterAdd = await getBrands(false);
    const colsAfterAdd = await getProductColors(false);
    const modsAfterAdd = await getProductModels(false);
    const logsAfterAdd = await getStockLogs(undefined, 80, false);
    const lookedUp = await getProductById(newProdId, false);

    assert.equal(
      readLog.length,
      readsBeforeFollowUp,
      `Post-save reads of cached collections must execute 0 Firestore queries! Extra: ${JSON.stringify(readLog.slice(readsBeforeFollowUp))}`
    );
    assert.equal(pageAfterAdd.items.some((p) => p.id === newProdId), true, 'New product must be patched into products page cache');
    assert.equal(lookedUp?.id, newProdId, 'getProductById must find newly added product in local caches');
    assert.equal(catsAfterAdd.length, 1);
    assert.equal(brandsAfterAdd.length, 1);
    assert.equal(colsAfterAdd.length, 1);
    assert.equal(modsAfterAdd.length, 1);
    assert.equal(
      logsAfterAdd.some((l) => l.productId === newProdId && l.qty === 4),
      true,
      'Opening stock log must be prepended into stockLogs cache without re-querying'
    );

    // ---------------------------------------------------------
    // Phase 3: Update product stock -> out_of_stock, check badge push, archive & delete
    // ---------------------------------------------------------
    readLog.length = 0;
    await updateProduct(newProdId, {
      variants: [
        {
          id: 'v-1',
          color: 'Black',
          model: 'Standard',
          stock: 0,
          costPrice: 300,
          sellingPrice: 550,
          sameAsProductPrice: true,
        },
      ],
    });
    assert.equal(
      readLog.length,
      2,
      `updateProduct transaction must perform at most 2 reads (product + summary), got ${readLog.length}`
    );
    assert.equal(latestInvSummary?.outOfStockCount, 1, 'Live summary listener must increment outOfStockCount to 1');

    // Out-of-stock product must move out of approved-in-stock cache cleanly
    const cachedAfterOos = findProductInLocalCaches(newProdId);
    assert.equal(cachedAfterOos?.stockStatus, 'out_of_stock');

    await archiveProduct(newProdId);
    assert.equal(latestInvSummary?.archiveCount, 1, 'Live summary listener must track archiveCount = 1');
    assert.equal(latestInvSummary?.outOfStockCount, 0, 'Archiving an OOS product must decrement outOfStockCount back to 0');

    await deleteProduct(newProdId);
    assert.equal(latestInvSummary?.archiveCount, 0, 'Deleting archived product must decrement archiveCount back to 0');
    assert.equal(findProductInLocalCaches(newProdId), null, 'Deleted product must be removed from all local caches');

    // ---------------------------------------------------------
    // Phase 4: Lookup table CRUD must NEVER invalidate product caches
    // ---------------------------------------------------------
    readLog.length = 0;
    const cat = await addCategory('Sensors', 'main', null);
    await updateCategory(cat.id, 'Smart Sensors', 'main', null);
    assert.equal((await getCategories(false)).some((c) => c.name === 'Smart Sensors'), true);
    await deleteCategory(cat.id);
    assert.equal((await getCategories(false)).some((c) => c.id === cat.id), false);

    const brand = await addBrand('Tuya');
    await deleteBrand(brand.id);
    assert.equal((await getBrands(false)).some((b) => b.id === brand.id), false);

    const loadedColors = await getProductColors(false);
    assert.ok(loadedColors.length > 0 && loadedColors.every((c) => !('hexCode' in c)), 'Legacy hexCode must be stripped on read');
    const dupCol = await addProductColor('  black  ');
    assert.equal(dupCol.id, 'col-1', 'Duplicate color check must be trimmed and case-insensitive');
    const col = await addProductColor('  Midnight   Blue  ');
    assert.equal(col.name, 'Midnight Blue');
    assert.deepEqual(Object.keys(docsStore.get(`productColors/${col.id}`)), ['name'], 'New color doc must store ONLY name');
    assert.deepEqual(Object.keys(col).sort(), ['id', 'name']);
    await deleteProductColor(col.id);
    assert.equal((await getProductColors(false)).some((c) => c.id === col.id), false);

    const mod = await addProductModel('Pro V2');
    await deleteProductModel(mod.id);
    assert.equal((await getProductModels(false)).some((m) => m.id === mod.id), false);

    // Confirm products page cache is STILL warm (0 product queries triggered)
    const readsBeforeProductCheck = readLog.length;
    const catalogStillCached = await getProductsPage({ pageSize: 30, archived: false, status: 'approved' });
    assert.equal(
      readLog.length,
      readsBeforeProductCheck,
      'Category/Brand/Attribute mutations must NOT invalidate product caches'
    );
    assert.equal(catalogStillCached.items.length, 2);

    // Confirm zero product queries occurred during lookup CRUD
    assert.equal(
      readLog.filter((r) => r.target.startsWith('products')).length,
      0,
      'Category/Brand/Attribute CRUD must perform 0 product reads'
    );

    // ---------------------------------------------------------
    // Phase 5: addStockLog updates ledger cache in-place & user cache updates in-place
    // ---------------------------------------------------------
    readLog.length = 0;
    const createdLog = await addStockLog({
      productId: 'p-1',
      productName: 'Alpha Switch',
      type: 'in',
      qty: 5,
      reason: 'Restock',
      userId: 'uid-sa',
      userName: 'Super Admin',
      beforeQty: 10,
      afterQty: 15,
      refNo: 'PO-1',
    });
    const logsNow = await getStockLogs(undefined, 80, false);
    const prodsStillCached = await getProductsPage({ pageSize: 30, archived: false, status: 'approved' });
    assert.equal(readLog.length, 0, 'addStockLog + subsequent cached reads must execute 0 extra Firestore reads');
    assert.equal(logsNow[0]?.id, createdLog.id, 'New stock log must be prepended at index 0');
    assert.equal(prodsStillCached.items.length, 2);

    // User profile cache CRUD
    await createUserProfile('uid-staff-1', {
      email: 'staff1@example.com',
      name: 'Staff One',
      role: 'staff',
      status: 'approved',
      active: true,
    });
    await updateUserProfile('uid-staff-1', { role: 'manager' });
    let usersNow = await getAllUsers(false);
    assert.equal(usersNow.find((u) => u.id === 'uid-staff-1')?.role, 'manager');
    removeUserFromCache('uid-staff-1');
    usersNow = await getAllUsers(false);
    assert.equal(usersNow.some((u) => u.id === 'uid-staff-1'), false);
    assert.equal(
      readLog.filter((r) => r.op === 'getDocs' && r.target === 'users').length,
      0,
      'User mutations must update local users cache in-place without re-scanning users collection'
    );

    console.log('✓ Mocked runtime verification passed: saving product = 1–2 transaction reads + 0 startup queries');
  } finally {
    unsubSummary();
    setDashboardSummaryAdapter(null);
    setMeteredFirestoreMockHandlers(null);
    invalidateProductsCache();
    invalidateStockLogsCache();
    dbCache.clearAll();
    if (origCurrentUserDesc) {
      Object.defineProperty(auth, 'currentUser', origCurrentUserDesc);
    } else {
      delete (auth as any).currentUser;
    }
  }
}

async function main() {
  setupMockStorage();
  verifyStaticNoSaveFullRefreshGuards();
  await verifyMockedMutationReadsAndCaches();
  console.log('\nALL PART 1B VERIFICATION CHECKS PASSED.');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('PART 1B TEST FAILED:', err);
    process.exit(1);
  });
