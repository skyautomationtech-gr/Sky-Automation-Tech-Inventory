import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { auth, db } from '../src/firebase/config';
import {
  CANONICAL_ERP_MODULES,
  assertNoDataUrlsInFirestorePayload,
  doc,
  getDoc,
  getDocs,
  getFirestoreMeterSnapshot,
  getModuleReadReport,
  limit,
  collection,
  query,
  resetCircuitBreaker,
  resetFirestoreMeter,
  runWithMeterScreen,
  setDoc,
  setFirestoreMeterEnabled,
  setMeteredFirestoreMockHandlers,
} from '../src/firebase/meteredFirestore';
import {
  computeInventorySummaryFromProducts,
  dbCache,
  getInventoryDashboardSummary,
  getLowStockProductsBounded,
  getProductBadgeCounts,
  getProductById,
  getProductsPage,
  invalidateProductsCache,
  localStore,
} from '../src/firebase/db';
import {
  loadDashboardOrdersSnapshot,
  resetDashboardLoaderCache,
  setDashboardLoaderAdapter,
} from '../src/firebase/dashboardLoader';
import {
  MAX_LARGE_DOC_SCAN_LIMIT,
  estimateDataUrlScanPlan,
  scanFirestoreForLargeBlobs,
} from '../src/firebase/dataUrlScanner';
import { isPersistableImageUrl } from '../src/utils/productImageUpload';
import type { Order, Product, UserProfile } from '../src/types';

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

function setupMockStorage(): void {
  const storage = createMemoryStorage();
  if (typeof (globalThis as any).localStorage === 'undefined') {
    (globalThis as any).localStorage = storage;
  }
  if (typeof (globalThis as any).sessionStorage === 'undefined') {
    (globalThis as any).sessionStorage = storage;
  }
  if (typeof (globalThis as any).window === 'undefined') {
    (globalThis as any).window = { localStorage: storage, sessionStorage: storage };
  }
}

function makeMockProduct(idx: number, overrides: Partial<Product> = {}): Product {
  return {
    id: `prod-${idx}`,
    name: `Gadget Item ${idx}`,
    sku: `SKU-${String(idx).padStart(4, '0')}`,
    category: idx % 2 === 0 ? 'Sensors' : 'Controllers',
    brand: 'SkyTech',
    subBrand: idx % 2 === 0 ? 'GZ' : 'RTX',
    costPrice: 500,
    sellingPrice: 900,
    reorderThreshold: 5,
    stockStatus: 'in_stock',
    status: 'approved',
    archived: false,
    createdAt: Date.UTC(2026, 11, 1) + idx * 1000,
    images: [],
    variants: [
      {
        id: `var-${idx}-1`,
        color: 'Black',
        model: 'Standard',
        stock: 12,
        costPrice: 500,
        sellingPrice: 900,
        sameAsProductPrice: true,
      },
    ],
    ...overrides,
  };
}

function makeMockOrder(idx: number): Order {
  return {
    id: `ord-${idx}`,
    customerId: 'cus-1',
    customerName: 'Mock Buyer',
    customerPhone: '01700000000',
    subBrand: 'GZ',
    salesChannel: 'Direct/WhatsApp',
    items: [],
    totalAmount: 1500,
    courier: 'Hand to Hand',
    paymentMethod: 'Cash',
    paymentStatus: 'Paid',
    amountPaid: 1500,
    amountDue: 0,
    status: 'Delivered',
    statusHistory: [],
    deliveryAddress: 'Dhaka',
    createdBy: 'uid-sa',
    createdAt: Date.UTC(2026, 11, 18, 5, 0, 0) - idx * 60_000,
  };
}

function verifyServiceWorkerAndVersionConfig() {
  const viteConfigSrc = fs.readFileSync(path.join(process.cwd(), 'vite.config.ts'), 'utf8');
  assert.ok(viteConfigSrc.includes("registerType: 'prompt'"), 'VitePWA must use registerType prompt');
  assert.ok(viteConfigSrc.includes("cacheId: 'sat-erp-shell-v2'"), 'SW cacheId must be bumped to sat-erp-shell-v2');
  assert.ok(viteConfigSrc.includes('skipWaiting: false'), 'SW skipWaiting must stay false for prompt flow');
  assert.ok(viteConfigSrc.includes('keepNames: true'), 'vite.config.ts must preserve esbuild.keepNames: true');

  const swPath = path.join(process.cwd(), 'dist', 'sw.js');
  assert.ok(fs.existsSync(swPath), 'dist/sw.js must exist after npm run build');
  const swText = fs.readFileSync(swPath, 'utf8');

  assert.ok(swText.includes('sat-erp-shell-v2'), 'Built dist/sw.js must contain bumped cacheId sat-erp-shell-v2');
  for (const forbidden of [
    'firestore.googleapis.com',
    'identitytoolkit.googleapis.com',
    'securetoken.googleapis.com',
    'firebasestorage.googleapis.com',
    'res.cloudinary.com',
    'api.cloudinary.com',
    'ik.imagekit.io',
    'upload.imagekit.io',
    'googleapis.com',
  ]) {
    assert.ok(
      !swText.includes(forbidden),
      `Built dist/sw.js must NEVER intercept ${forbidden}`
    );
  }

  const mainSrc = fs.readFileSync(path.join(process.cwd(), 'src/main.tsx'), 'utf8');
  const toastSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/VersionUpdateToast.tsx'), 'utf8');
  assert.ok(mainSrc.includes('sat-sw-update-available'), 'main.tsx must emit sat-sw-update-available');
  assert.ok(toastSrc.includes('sat-sw-update-available'), 'VersionUpdateToast.tsx must listen for sat-sw-update-available');

  console.log('✓ Service worker dist/sw.js & version prompt verified (zero Google/Firebase/Cloudinary/ImageKit interception)');
}

function verifyStaticCodeCutoffGuards() {
  const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.ok(
    !appSrc.includes('dbMod.getProducts('),
    'App.tsx must not eagerly call dbMod.getProducts at startup or tab change'
  );
  assert.ok(
    appSrc.includes('loadDashboardInventorySummaryOnce') &&
      appSrc.includes('onDashboardInventorySummaryChange'),
    'App.tsx must source inventory & sidebar badge counts from dashboard_summary/inventory'
  );
  assert.ok(
    !appSrc.includes('getProductBadgeCounts'),
    'App.tsx must not call getProductBadgeCounts() at startup or after saves'
  );

  for (const relPath of [
    'src/components/NotificationCenter.tsx',
    'src/components/OrderManagement.tsx',
    'src/components/InvoiceManagement.tsx',
    'src/components/PreOrders/PreOrderDetailDrawer.tsx',
  ]) {
    const text = fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
    assert.ok(!text.includes('getProducts('), `${relPath} must not call unbounded getProducts()`);
  }

  const indexesRaw = fs.readFileSync(path.join(process.cwd(), 'firestore.indexes.json'), 'utf8');
  const indexesJson = JSON.parse(indexesRaw) as {
    indexes: Array<{ collectionGroup: string; fields: Array<{ fieldPath: string }> }>;
  };
  const productIndexes = indexesJson.indexes.filter((i) => i.collectionGroup === 'products');
  assert.ok(
    productIndexes.some(
      (i) => i.fields.length === 2 && i.fields[0].fieldPath === 'archived' && i.fields[1].fieldPath === 'status'
    ),
    'firestore.indexes.json must include (archived, status) composite index for products'
  );
  assert.ok(
    productIndexes.some(
      (i) => i.fields.length === 2 && i.fields[0].fieldPath === 'archived' && i.fields[1].fieldPath === 'stockStatus'
    ),
    'firestore.indexes.json must include (archived, stockStatus) composite index for products'
  );

  console.log('✓ Static startup cutoff & composite index alignment verified');
}

async function verifyLoginDashboardAndPaginationMocked() {
  resetCircuitBreaker();
  resetFirestoreMeter();
  resetDashboardLoaderCache();
  setFirestoreMeterEnabled(true);
  invalidateProductsCache();
  localStore.invalidate('inventory_summary');
  localStore.invalidate('products_badge_counts');

  if (typeof auth?.authStateReady === 'function') {
    await auth.authStateReady();
  }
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

  const catalog35 = Array.from({ length: 35 }, (_, i) => makeMockProduct(i + 1));
  const summaryDoc = computeInventorySummaryFromProducts(catalog35, 'uid-sa');
  const ordersSample = [makeMockOrder(1), makeMockOrder(2), makeMockOrder(3)];

  let getProductsFullScans = 0;
  const capturedQueries: Array<{ col: string; limitCount?: number; hasStartAfter?: boolean }> = [];

  setDashboardLoaderAdapter({
    getDb: () => ({ _mockDb: true }),
    getCurrentUid: () => 'uid-sa',
    collection: (_db, colPath) => ({ path: colPath }),
    where: (field, op, value) => ({ kind: 'where', field, op, value }),
    orderBy: (field, direction) => ({ kind: 'orderBy', field, direction }),
    limit: (count) => ({ kind: 'limit', count }),
    query: (target, ...constraints) => ({
      _query: { path: { segments: [target.path] } },
      constraints,
    }),
    getDocs: async (q: any) => {
      const limitC = (q?.constraints || []).find((c: any) => c.kind === 'limit');
      capturedQueries.push({ col: 'orders', limitCount: limitC?.count });
      return {
        size: ordersSample.length,
        metadata: { fromCache: false },
        docs: ordersSample.map((o) => ({ id: o.id, data: () => o })),
        forEach: (cb: (d: any) => void) => ordersSample.forEach((o) => cb({ id: o.id, data: () => o })),
      };
    },
  });

  setMeteredFirestoreMockHandlers({
    getCountFromServer: async () => ({
      data: () => ({ count: 2 }),
    }),
    getDocsFromCache: async () => ({
      empty: true,
      size: 0,
      metadata: { fromCache: true },
      docs: [],
      forEach: () => {},
    }),
    getDoc: async (ref: any) => {
      const p = String(ref?.path || '');
      if (p === 'settings/inventorySummary') {
        return {
          exists: () => true,
          id: 'inventorySummary',
          metadata: { fromCache: false },
          data: () => summaryDoc,
        };
      }
      if (p.startsWith('products/')) {
        const pid = p.split('/').pop();
        const found = catalog35.find((x) => x.id === pid);
        return {
          exists: () => Boolean(found),
          id: pid,
          metadata: { fromCache: false },
          data: () => found || null,
        };
      }
      return {
        exists: () => true,
        id: p.split('/').pop() || 'doc',
        metadata: { fromCache: false },
        data: () => ({ ok: true }),
      };
    },
    getDocs: async (q: any) => {
      const segs: string[] = q?._query?.path?.segments || [];
      const col = segs.join('/') || 'unknown';
      const filters: any[] = q?._query?.filters || q?._query?.explicitOrderBy || [];
      const lim = Number(q?._query?.limit ?? 0) || undefined;
      const hasStartAfter = Boolean(q?._query?.startAt);
      capturedQueries.push({ col, limitCount: lim, hasStartAfter });

      if (col === 'products') {
        if (!lim && (!filters || filters.length === 0)) {
          getProductsFullScans += 1;
        }
        const effectiveLim = lim || catalog35.length;
        const startIdx = hasStartAfter ? 30 : 0;
        const slice = catalog35.slice(startIdx, startIdx + effectiveLim);
        return {
          empty: slice.length === 0,
          size: slice.length,
          metadata: { fromCache: false },
          docs: slice.map((item) => ({ id: item.id, data: () => item })),
          forEach: (cb: any) => slice.forEach((item) => cb({ id: item.id, data: () => item })),
        };
      }

      if (col === 'invoices') {
        const slice = [{ id: 'inv-1', invoiceNumber: 'INV-1', totalAmount: 1500 }];
        return {
          empty: false,
          size: slice.length,
          metadata: { fromCache: false },
          docs: slice.map((d) => ({ id: d.id, data: () => d })),
          forEach: (cb: any) => slice.forEach((d) => cb({ id: d.id, data: () => d })),
        };
      }

      return {
        empty: true,
        size: 0,
        metadata: { fromCache: false },
        docs: [],
        forEach: () => {},
      };
    },
  });

  try {
    // 1. Login phase (session profile + settings check)
    await runWithMeterScreen('startup', async () => {
      await getDoc(doc(db, 'users', 'uid-sa'));
      await getDoc(doc(db, 'settings', 'company'));
    });

    // 2. Dashboard phase (1 summary doc + bounded orders + bounded badge counts, ZERO getProducts full scan)
    await runWithMeterScreen('dashboard', async () => {
      const [summary, badges, dashOrders] = await Promise.all([
        getInventoryDashboardSummary(false),
        getProductBadgeCounts(false),
        loadDashboardOrdersSnapshot({ userId: 'uid-sa', brandScope: 'ALL' }),
      ]);
      assert.equal(summary?.totalProducts, 35);
      assert.ok(badges !== null);
      assert.equal(dashOrders.orders.length, 3);
    });

    assert.equal(getProductsFullScans, 0, 'Startup/Login/Dashboard must execute 0 full products collection scans');

    // 3. Products pagination 30/page + cursor page 2 + single-doc lookup + TTL cache hit
    await runWithMeterScreen('products', async () => {
      const page1 = await getProductsPage({ pageSize: 30, archived: false, status: 'approved' });
      assert.equal(page1.items.length, 30, 'Page 1 must cap strictly at 30 products');
      assert.equal(page1.hasMore, true, 'Page 1 must detect page 2 via limit(31)');
      assert.ok(page1.lastDoc !== null, 'Page 1 must return cursor lastDoc');

      const readsBeforePage1CacheHit = capturedQueries.length;
      const page1Cached = await getProductsPage({ pageSize: 30, archived: false, status: 'approved' });
      assert.equal(page1Cached.items.length, 30);
      assert.equal(capturedQueries.length, readsBeforePage1CacheHit, 'Repeat Page 1 within TTL must hit memory cache');

      const page2 = await getProductsPage({
        pageSize: 30,
        archived: false,
        status: 'approved',
        cursor: page1.lastDoc,
      });
      assert.equal(page2.items.length, 5, 'Page 2 returns remaining 5 docs');
      assert.equal(page2.hasMore, false, 'Page 2 completes catalog pagination');

      const lowStock = await getLowStockProductsBounded(30);
      assert.ok(Array.isArray(lowStock));

      const single = await getProductById('prod-35');
      assert.equal(single?.id, 'prod-35');
    });

    // 4. Simulate bounded operations across remaining canonical modules so metering tracks all 10
    await runWithMeterScreen('orders', async () => {
      await getDocs(query(collection(db, 'orders'), limit(30)));
    });
    await runWithMeterScreen('invoices', async () => {
      await getDocs(query(collection(db, 'invoices'), limit(30)));
    });
    await runWithMeterScreen('stock', async () => {
      await getDocs(query(collection(db, 'stockLogs'), limit(80)));
    });
    await runWithMeterScreen('fin_sales', async () => {
      await getDoc(doc(db, 'fin_summary', 'global'));
    });
    await runWithMeterScreen('suppliers', async () => {
      await getDocs(query(collection(db, 'suppliers'), limit(100)));
    });
    await runWithMeterScreen('fin_accounts', async () => {
      await getDocs(query(collection(db, 'fin_accounts'), limit(50)));
    });
    await runWithMeterScreen('users', async () => {
      await getDocs(query(collection(db, 'users'), limit(60)));
    });

    const moduleReport = getModuleReadReport();
    for (const modName of CANONICAL_ERP_MODULES) {
      assert.ok(modName in moduleReport, `Module report must include ${modName}`);
      assert.ok(moduleReport[modName].calls >= 1, `Module ${modName} must have recorded metered calls`);
    }

    const snap = getFirestoreMeterSnapshot();
    assert.ok(snap.byModule.Login.reads <= 5, `Login reads must be minimal, got ${snap.byModule.Login.reads}`);
    assert.equal(
      snap.byCollection.attendance?.reads ?? 0,
      0,
      'App must perform 0 reads on attendance collection'
    );
    assert.equal(
      snap.byCollection.presence?.reads ?? 0,
      0,
      'App must perform 0 reads on presence collection'
    );

    console.log('✓ Mocked per-module Firestore read accounting verified across all 10 modules (0 attendance/presence reads):');
    console.table(moduleReport);
  } finally {
    setMeteredFirestoreMockHandlers(null);
    setDashboardLoaderAdapter(null);
    invalidateProductsCache();
    if (origCurrentUserDesc) {
      Object.defineProperty(auth, 'currentUser', origCurrentUserDesc);
    } else {
      delete (auth as any).currentUser;
    }
  }
}

async function verifyUrlOnlyGuardsAndDryRunScanner() {
  resetCircuitBreaker();

  // 1. Payload guard blocks any data:image or base64 URI recursively
  assert.throws(
    () =>
      assertNoDataUrlsInFirestorePayload(
        {
          name: 'Blocked Product',
          variants: [{ id: 'v1', imageUrl: 'data:image/png;base64,iVBORw0KGgo=' }],
        },
        'products'
      ),
    /Blocked base64\/data URL write/
  );

  // 2. Metered setDoc rejects data URLs before touching Firestore
  let writeExecuted = false;
  setMeteredFirestoreMockHandlers({
    setDoc: async () => {
      writeExecuted = true;
    },
  });

  await assert.rejects(
    async () => {
      await setDoc(doc(db, 'products', 'bad-doc'), {
        images: ['data:image/jpeg;base64,/9j/4AAQSkZJRg=='],
      });
    },
    /Blocked base64\/data URL write/
  );
  assert.equal(writeExecuted, false, 'Metered setDoc must abort before writing base64 URI');

  // Valid Cloudinary HTTPS URL passes cleanly
  await setDoc(doc(db, 'products', 'good-doc'), {
    images: ['https://res.cloudinary.com/demo/image/upload/v1/sample.jpg'],
  });
  assert.equal(writeExecuted, true, 'Metered setDoc must permit HTTPS image URLs');

  assert.equal(isPersistableImageUrl('https://res.cloudinary.com/demo/image/upload/v1/a.webp'), true);
  assert.equal(isPersistableImageUrl('data:image/png;base64,AAAA'), false);
  assert.equal(isPersistableImageUrl('blob:https://app.local/123'), false);

  // 3. Super Admin only dry-run-first scanner <= 50 docs, 0 writes/deletes
  const plan = estimateDataUrlScanPlan({
    selectedCollection: 'products',
    requestedMaxDocs: 500, // should clamp cleanly to 50
  });
  assert.equal(plan.maxDocsPerRun, MAX_LARGE_DOC_SCAN_LIMIT);
  assert.ok(plan.confirmationText.includes('Will read about 50 documents'));

  const nonSuperAdmin: UserProfile = {
    id: 'uid-admin',
    name: 'Regular Admin',
    email: 'admin@example.com',
    role: 'admin',
    subBrandAccess: ['GZ'],
    status: 'approved',
    active: true,
    createdAt: Date.now(),
  };

  await assert.rejects(
    () => scanFirestoreForLargeBlobs(plan, nonSuperAdmin),
    /Only Super Admin/
  );

  const mockLargeDoc = {
    name: 'Oversized Legacy Product',
    images: ['data:image/png;base64,' + 'A'.repeat(24_000)],
  };

  let scannerWrites = 0;
  setMeteredFirestoreMockHandlers({
    getDocs: async () => ({
      empty: false,
      size: 1,
      metadata: { fromCache: false },
      docs: [{ id: 'legacy-1', data: () => mockLargeDoc }],
      forEach: (cb: any) => cb({ id: 'legacy-1', data: () => mockLargeDoc }),
    }),
    updateDoc: async () => {
      scannerWrites += 1;
    },
  });

  const superAdmin: UserProfile = {
    id: 'uid-sa',
    name: 'Super Admin',
    email: 'skyautomationtech@gmail.com',
    role: 'superadmin',
    subBrandAccess: ['GZ', 'RTX'],
    status: 'approved',
    active: true,
    createdAt: Date.now(),
  };

  const report = await scanFirestoreForLargeBlobs(plan, superAdmin);
  assert.equal(report.mode, 'dry_run');
  assert.equal(report.scannedDocs, 1);
  assert.equal(report.dataUrlDocCount, 1);
  assert.equal(scannerWrites, 0, 'Dry-run scan must execute 0 writes and 0 deletes');
  assert.equal(report.findings[0].dataUrlFields[0].path, 'images[0]');

  setMeteredFirestoreMockHandlers(null);
  console.log('✓ URL-only upload/Firestore guards and Super Admin <=50 dry-run scanner verified');
}

async function main() {
  setupMockStorage();
  verifyServiceWorkerAndVersionConfig();
  verifyStaticCodeCutoffGuards();
  await verifyLoginDashboardAndPaginationMocked();
  await verifyUrlOnlyGuardsAndDryRunScanner();
  console.log('\nALL VERIFICATIONS PASSED.');
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
