import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Mock browser globals BEFORE importing modules that touch config/auth/localStorage
const memStorage = new Map<string, string>();
const mockStorage = {
  getItem: (k: string) => memStorage.get(k) ?? null,
  setItem: (k: string, v: string) => void memStorage.set(k, String(v)),
  removeItem: (k: string) => void memStorage.delete(k),
  clear: () => memStorage.clear(),
  key: (i: number) => Array.from(memStorage.keys())[i] ?? null,
  get length() {
    return memStorage.size;
  },
};
(globalThis as any).localStorage = mockStorage;
(globalThis as any).sessionStorage = mockStorage;
(globalThis as any).window = {
  localStorage: mockStorage,
  sessionStorage: mockStorage,
  location: { href: 'http://localhost:3000/', pathname: '/', search: '', hostname: 'localhost' },
  addEventListener: () => {},
  removeEventListener: () => {},
};

import type { Order, Product } from '../src/types';
import {
  DASHBOARD_LOW_STOCK_LIST_MAX,
  DASHBOARD_REBUILD_ORDERS_LIMIT,
  DASHBOARD_REBUILD_PRODUCTS_LIMIT,
  DASHBOARD_SELF_HEAL_CALL_GAP_MS,
  DASHBOARD_SELF_HEAL_LOOKBACK_DAYS,
  DASHBOARD_SELF_HEAL_LOOKBACK_MONTHS,
  DASHBOARD_SELF_HEAL_QUERY_CHUNK,
  DASHBOARD_SELF_HEAL_READ_CAP,
  DASHBOARD_SELF_HEAL_START_DELAY_MS,
  aggregateSalesFromDailyDocs,
  applyOrderSalesDelta,
  applyProductInventoryDeltas,
  autoHealMissingPastSalesSummaries,
  computeDashboardInventorySummaryFromProducts,
  computeDashboardSalesDailyDocsFromOrders,
  estimateRebuildSummaryReads,
  getDashboardSalesDailyDocId,
  getDashboardSalesMonthlyDocId,
  getLast7DhakaDateIsos,
  loadDashboardInventorySummaryOnce,
  loadDashboardSalesLast7Days,
  readDashboardSalesPeriodInTxn,
  rebuildDashboardSummariesManual,
  resetDashboardSummaryCache,
  resetSelfHealSessionCache,
  setDashboardSummaryAdapter,
  subscribeDashboardInventorySummary,
  writeDashboardSalesPeriodDeltaInTxn,
  type DashboardInventorySummaryDoc,
  type DashboardSalesDailyDoc,
} from '../src/firebase/dashboardSummary';
import { formatDhakaTimeHHmm, getDhakaDateNDaysAgoIso, getDhakaDayStartMs, shiftDhakaYearMonth } from '../src/utils/dhakaDate';
import { formatDigits } from '../src/finance/format';

function makeProduct(overrides: Partial<Product> & { id: string }): Product & { id: string } {
  const stock = overrides.variants?.[0]?.stock ?? 10;
  return {
    name: `Product ${overrides.id}`,
    sku: `SKU-${overrides.id}`,
    description: '',
    category: 'Smart Switches',
    mainCategory: 'Smart Switches',
    brand: 'SAT',
    subBrand: 'SAT',
    costPrice: 100,
    sellingPrice: 150,
    reorderThreshold: 5,
    images: [],
    variants: [
      {
        id: 'v-1',
        color: 'Black',
        model: 'Standard',
        stock,
        reservedQty: 0,
      },
    ],
    totalStock: stock,
    archived: false,
    status: 'approved',
    createdAt: 1700000000000,
    ...overrides,
  };
}

function makeOrder(overrides: Partial<Order> & { id: string }): Order {
  return {
    customerId: 'cust-1',
    customerName: 'Test Customer',
    customerPhone: '01700000000',
    subBrand: 'GZ',
    salesChannel: 'Facebook',
    items: [],
    discountAmount: 0,
    shippingCharge: 0,
    totalAmount: 1000,
    courier: 'Steadfast',
    paymentMethod: 'Cash',
    paymentStatus: 'Paid',
    amountPaid: 1000,
    amountDue: 0,
    status: 'Confirmed',
    statusHistory: [],
    deliveryAddress: 'Dhaka',
    notes: '',
    createdBy: 'Admin',
    createdAt: Date.now(),
    ...overrides,
  };
}

async function runTests() {
  console.log('Running mocked Dashboard Summary verification tests...');

  const fixedNowMs = getDhakaDayStartMs('2026-12-19') + 10 * 60 * 60 * 1000; // 10:00 AM Dhaka
  const dateIsos = getLast7DhakaDateIsos(fixedNowMs);
  assert.equal(dateIsos.length, 7, 'Must compute 7 Dhaka date keys');
  const todayIso = dateIsos[6];
  const yesterdayIso = dateIsos[5];
  const todayTs = getDhakaDayStartMs(todayIso) + 9 * 60 * 60 * 1000;
  const yesterdayTs = getDhakaDayStartMs(yesterdayIso) + 14 * 60 * 60 * 1000;

  // Build parent-owned product catalog matching real screenshot totals:
  // Total valuation: 29,265 | Total units: 118 | Low stock SKUs: 18 (plus 5 healthy SKUs = 23 SKUs)
  const parentProducts: Array<Product & { id: string }> = [];
  // 18 low-stock SKUs: each 2 units @ ৳150 = 36 units, ৳5,400 valuation
  for (let i = 1; i <= 18; i++) {
    parentProducts.push(
      makeProduct({
        id: `low-${i}`,
        name: `Low Item ${i}`,
        category: i <= 10 ? 'Sensors' : 'Relays',
        mainCategory: i <= 10 ? 'Sensors' : 'Relays',
        subBrand: 'SAT',
        costPrice: 150,
        reorderThreshold: 5,
        variants: [{ id: 'v-1', color: 'Black', model: 'Std', stock: 2, reservedQty: 0 }],
        totalStock: 2,
      })
    );
  }
  // 5 healthy SKUs totaling 118 - 36 = 82 units and 29265 - 5400 = 23865 valuation
  // 4 × 16 units @ ৳300 = 64 units, ৳19,200
  for (let i = 1; i <= 4; i++) {
    parentProducts.push(
      makeProduct({
        id: `ok-${i}`,
        name: `Healthy Item ${i}`,
        category: 'Smart Switches',
        mainCategory: 'Smart Switches',
        subBrand: 'SAT',
        costPrice: 300,
        reorderThreshold: 5,
        variants: [{ id: 'v-1', color: 'White', model: 'Std', stock: 16, reservedQty: 0 }],
        totalStock: 16,
      })
    );
  }
  // 1 × 18 units totaling ৳4,665 (15 @ ৳260 = 3900, 3 @ ৳255 = 765; both variants > reorderThreshold 2)
  parentProducts.push(
    makeProduct({
      id: 'ok-5',
      name: 'Precision Module',
      category: 'Controllers',
      mainCategory: 'Controllers',
      subBrand: 'SAT',
      costPrice: 260,
      reorderThreshold: 2,
      variants: [
        { id: 'v-1', color: 'Black', model: 'A', stock: 15, reservedQty: 0, costPrice: 260 },
        { id: 'v-2', color: 'Silver', model: 'B', stock: 3, reservedQty: 0, costPrice: 255 },
      ],
      totalStock: 18,
    })
  );

  // Add archived & pending products to ensure they are excluded
  parentProducts.push(
    makeProduct({ id: 'arch-1', archived: true, costPrice: 9999, variants: [{ id: 'v-1', color: 'Red', model: 'X', stock: 50 }] }),
    makeProduct({ id: 'pend-1', status: 'pending_review', costPrice: 5000, variants: [{ id: 'v-1', color: 'Blue', model: 'Y', stock: 20 }] })
  );

  // ------------------------------------------------------------------
  // Test 1: Mocked Firestore store + Dashboard read budget (<= 10 reads)
  // ------------------------------------------------------------------
  const store = new Map<string, any>();
  let getDocCalls = 0;
  let onSnapshotCalls = 0;
  let getDocsCalls = 0;
  let activeListeners = 0;
  const capturedLimits: number[] = [];

  const mockOrders: Order[] = [
    makeOrder({ id: 'o-gz-1', subBrand: 'GZ', totalAmount: 5000, amountPaid: 3500, amountDue: 1500, paymentStatus: 'Partial', createdAt: todayTs }),
    makeOrder({ id: 'o-gz-2', subBrand: 'GZ', totalAmount: 2000, amountPaid: 2000, amountDue: 0, paymentStatus: 'Paid', createdAt: yesterdayTs }),
    makeOrder({ id: 'o-rtx-1', subBrand: 'RTX', totalAmount: 3000, amountPaid: 3000, amountDue: 0, paymentStatus: 'Paid', createdAt: todayTs }),
    makeOrder({ id: 'o-rtx-2', subBrand: 'RTX', totalAmount: 1000, amountPaid: 0, amountDue: 1000, paymentStatus: 'Due', createdAt: yesterdayTs }),
    makeOrder({ id: 'o-ret-1', subBrand: 'GZ', totalAmount: 700, amountPaid: 0, amountDue: 0, status: 'Returned/Cancelled', createdAt: todayTs }),
    makeOrder({ id: 'o-pend-1', subBrand: 'RTX', totalAmount: 9999, amountPaid: 0, amountDue: 9999, status: 'Pending', createdAt: todayTs }),
  ];

  // Pre-seed summary store using the same pure builders used by Rebuild Summary
  const seededInventory = computeDashboardInventorySummaryFromProducts(parentProducts, 'uid-sa', fixedNowMs);
  const seededDailyDocs = computeDashboardSalesDailyDocsFromOrders(mockOrders, dateIsos, fixedNowMs);
  store.set('dashboard_summary/inventory', seededInventory);
  for (const d of seededDailyDocs) {
    store.set(`dashboard_summary/${getDashboardSalesDailyDocId(d.date)}`, d);
  }

  setDashboardSummaryAdapter({
    getCurrentUid: () => 'uid-sa',
    getDb: () => ({ __mock: true }),
    doc: (_db: any, col: string, id: string) => ({ path: `${col}/${id}`, col, id }),
    collection: (_db: any, col: string) => ({ col }),
    where: (field: any, op: string, val: any) => ({ type: 'where', field, op, val }),
    documentId: () => '__name__',
    orderBy: (field: string, dir?: string) => ({ type: 'orderBy', field, dir }),
    limit: (n: number) => {
      capturedLimits.push(n);
      return { type: 'limit', n };
    },
    query: (colRef: any, ...constraints: any[]) => ({ col: colRef.col, constraints }),
    getDoc: async (ref: any) => {
      getDocCalls += 1;
      const val = store.get(ref.path);
      return {
        exists: () => val !== undefined,
        data: () => val,
        metadata: { fromCache: false },
      };
    },
    getDocs: async (q: any) => {
      getDocsCalls += 1;
      if (q.col === 'dashboard_summary') {
        const inConstraint = (q.constraints || []).find(
          (c: any) => c.type === 'where' && c.field === '__name__' && c.op === 'in'
        );
        const ids: string[] = inConstraint ? inConstraint.val : [];
        const docs = ids
          .map((id) => ({ id, val: store.get(`dashboard_summary/${id}`) }))
          .filter((entry) => entry.val !== undefined)
          .map((entry) => ({ id: entry.id, data: () => entry.val }));
        return { docs, forEach: (fn: any) => docs.forEach(fn), metadata: { fromCache: false } };
      }
      if (q.col === 'products') {
        const docs = parentProducts
          .filter((p) => !p.archived)
          .slice(0, DASHBOARD_REBUILD_PRODUCTS_LIMIT)
          .map((p) => ({ id: p.id, data: () => p }));
        return { docs, forEach: (fn: any) => docs.forEach(fn) };
      }
      if (q.col === 'orders') {
        const docs = mockOrders
          .slice(0, DASHBOARD_REBUILD_ORDERS_LIMIT)
          .map((o) => ({ id: o.id, data: () => o }));
        return { docs, forEach: (fn: any) => docs.forEach(fn) };
      }
      return { docs: [], forEach: () => {} };
    },
    getCountFromServer: async (q: any) => {
      if (q.col === 'products') {
        return { data: () => ({ count: parentProducts.filter((p) => !p.archived).length }) };
      }
      if (q.col === 'orders') {
        return { data: () => ({ count: mockOrders.length }) };
      }
      return { data: () => ({ count: 0 }) };
    },
    onSnapshot: (ref: any, onNext: any) => {
      onSnapshotCalls += 1;
      activeListeners += 1;
      const val = store.get(ref.path);
      onNext({
        exists: () => val !== undefined,
        data: () => val,
        metadata: { fromCache: false },
      });
      return () => {
        activeListeners -= 1;
      };
    },
    writeBatch: () => {
      const pending: Array<{ path: string; data: any }> = [];
      return {
        set: (ref: any, data: any) => pending.push({ path: ref.path, data }),
        commit: async () => {
          for (const item of pending) store.set(item.path, item.data);
        },
      };
    },
  });

  resetDashboardSummaryCache();

  // Simulate Dashboard mount (including StrictMode duplicate call): 1 listener + 1 batched getDocs (<= 7 docs)
  let mountedInv: DashboardInventorySummaryDoc | null = null;
  const unsub = subscribeDashboardInventorySummary((doc) => {
    mountedInv = doc;
  });
  const [loadedDaily, loadedDailyStrictDup] = await Promise.all([
    loadDashboardSalesLast7Days({ nowMs: fixedNowMs }),
    loadDashboardSalesLast7Days({ nowMs: fixedNowMs }),
  ]);
  assert.equal(loadedDailyStrictDup.length, 7);

  const initialTotalCalls = onSnapshotCalls + getDocCalls + getDocsCalls;
  const initialTotalReads = onSnapshotCalls + getDocCalls + 7; // max 1 inventory + 7 daily docs
  assert.equal(onSnapshotCalls, 1, 'Dashboard mount must open exactly 1 single-doc listener');
  assert.equal(getDocCalls, 0, 'Dashboard mount must make 0 per-day getDoc calls (avoids circuit breaker)');
  assert.equal(getDocsCalls, 1, 'Dashboard mount (even under StrictMode dup) must execute 1 batched getDocs call');
  assert.equal(capturedLimits[0], 7, 'Batched daily summary query must apply limit(7)');
  assert.ok(initialTotalCalls <= 2, `Mount network calls (${initialTotalCalls}) must be <= 2`);
  assert.ok(initialTotalReads <= 10, `Dashboard mount doc reads (${initialTotalReads}) must be <= 10`);
  unsub();
  assert.equal(activeListeners, 0, 'Listener must cleanly unsubscribe on unmount');

  // Verify parent inventory values match exact target
  assert.ok(mountedInv !== null);
  assert.equal(mountedInv!.totalValuation, 29265);
  assert.equal(mountedInv!.totalUnits, 118);
  assert.equal(mountedInv!.skuCount, 23);
  assert.equal(mountedInv!.lowStockCount, 18);
  assert.equal(
    mountedInv!.lowStockList.length,
    18,
    'lowStockList should contain all 18 items (capped at 20)'
  );
  assert.equal(mountedInv!.categoryCounts['Sensors'], 20);
  assert.equal(mountedInv!.categoryCounts['Relays'], 16);
  assert.equal(mountedInv!.categoryCounts['Smart Switches'], 64);
  assert.equal(mountedInv!.categoryCounts['Controllers'], 18);

  // Verify Manual Refresh reads ONLY summary docs (1 getDoc + 1 batched getDocs <= 8 doc reads)
  getDocCalls = 0;
  getDocsCalls = 0;
  const refreshInv = await loadDashboardInventorySummaryOnce(true);
  const refreshDaily = await loadDashboardSalesLast7Days({ forceRefresh: true, nowMs: fixedNowMs });
  assert.equal(getDocCalls, 1, 'Manual refresh must read 1 inventory doc via getDoc');
  assert.equal(getDocsCalls, 1, 'Manual refresh must read 7 daily docs via 1 batched getDocs');
  assert.equal(refreshInv?.totalValuation, 29265);
  assert.equal(refreshDaily.length, 7);

  // ------------------------------------------------------------------
  // Test 2: Super Admin "All Selling Brands" = gz + rtx (NO double counting sat)
  // ------------------------------------------------------------------
  const todayDoc = loadedDaily.find((d) => d.date === todayIso)!;
  assert.equal(todayDoc.brands.gz.salesTotal, 5000);
  assert.equal(todayDoc.brands.rtx.salesTotal, 3000);
  assert.equal(todayDoc.brands.sat.salesTotal, 8000, 'sat total must equal gz + rtx');
  assert.equal(todayDoc.brands.gz.returnedTotal, 700, 'Returned order tracked separately');

  const saAll = aggregateSalesFromDailyDocs(loadedDaily, {
    brandScope: 'ALL',
    isSuperAdmin: true,
    allowedBrandIds: ['GZ', 'RTX'],
    sellingBrandCodes: ['GZ', 'RTX'],
    nowMs: fixedNowMs,
  });
  assert.equal(saAll.todaySales, 8000, 'Super Admin ALL today sales must equal gz (5000) + rtx (3000)');
  assert.equal(saAll.todayOrdersCount, 2, 'Pending & returned orders excluded from confirmed count');
  assert.equal(saAll.yesterdaySales, 3000, 'Super Admin ALL yesterday = gz (2000) + rtx (1000)');
  assert.equal(saAll.windowSalesTotal, 11000, '7-day total = 8000 + 3000');
  assert.equal(saAll.totalDue, 2500, 'Total due = gz (1500) + rtx (1000)');
  assert.equal(saAll.totalCollected, 8500);
  assert.equal(saAll.todayBrandSplit.GZ, 5000);
  assert.equal(saAll.todayBrandSplit.RTX, 3000);

  // Super Admin single brand scope (GZ) — sales scoped, parent inventory unchanged
  const saGz = aggregateSalesFromDailyDocs(loadedDaily, {
    brandScope: 'GZ',
    isSuperAdmin: true,
    allowedBrandIds: ['GZ', 'RTX'],
    sellingBrandCodes: ['GZ', 'RTX'],
    nowMs: fixedNowMs,
  });
  assert.equal(saGz.todaySales, 5000);
  assert.equal(saGz.windowSalesTotal, 7000);
  assert.equal(saGz.totalDue, 1500);

  // ------------------------------------------------------------------
  // Test 3: GadgetZu Admin sees ONLY gz sales (never rtx, never sat)
  // ------------------------------------------------------------------
  const gzAdmin = aggregateSalesFromDailyDocs(loadedDaily, {
    brandScope: 'ALL',
    isSuperAdmin: false,
    allowedBrandIds: ['GZ'],
    sellingBrandCodes: ['GZ', 'RTX'],
    nowMs: fixedNowMs,
  });
  assert.equal(gzAdmin.todaySales, 5000, 'GadgetZu Admin must see ONLY gz sales today');
  assert.equal(gzAdmin.yesterdaySales, 2000, 'GadgetZu Admin must see ONLY gz sales yesterday');
  assert.equal(gzAdmin.windowSalesTotal, 7000, 'GadgetZu Admin 7-day total must be gz only');
  assert.equal(gzAdmin.totalDue, 1500, 'GadgetZu Admin due must be gz only');
  assert.equal(gzAdmin.brandSummaryRows.length, 1, 'GadgetZu Admin must only have 1 brand row');
  assert.equal(gzAdmin.brandSummaryRows[0].code, 'GZ');

  // Even if GadgetZu Admin tries to request RTX directly, sales return 0
  const gzAdminTryRtx = aggregateSalesFromDailyDocs(loadedDaily, {
    brandScope: 'RTX',
    isSuperAdmin: false,
    allowedBrandIds: ['GZ'],
    sellingBrandCodes: ['GZ', 'RTX'],
    nowMs: fixedNowMs,
  });
  assert.equal(gzAdminTryRtx.todaySales, 0);
  assert.equal(gzAdminTryRtx.windowSalesTotal, 0);

  // ------------------------------------------------------------------
  // Test 4: Delta helpers (add, stock in/out/adj, archive, delete, cap 20)
  // ------------------------------------------------------------------
  let inv = mountedInv!;
  // Add 5 more low-stock items to verify lowStockList stays capped at 20 while lowStockCount hits 23
  const newLowItems = Array.from({ length: 5 }, (_, idx) =>
    makeProduct({
      id: `extra-low-${idx + 1}`,
      name: `Extra Low ${idx + 1}`,
      costPrice: 100,
      reorderThreshold: 10,
      variants: [{ id: 'v-1', color: 'Black', model: 'Std', stock: 1 }],
      totalStock: 1,
    })
  );
  inv = applyProductInventoryDeltas(
    inv,
    newLowItems.map((p) => ({ productId: p.id, oldProduct: null, newProduct: p })),
    'uid-sa',
    fixedNowMs + 1000
  );
  assert.equal(inv.skuCount, 28);
  assert.equal(inv.totalUnits, 123);
  assert.equal(inv.totalValuation, 29765);
  assert.equal(inv.lowStockCount, 23);
  assert.equal(inv.lowStockList.length, DASHBOARD_LOW_STOCK_LIST_MAX, 'lowStockList must cap at 20');

  // Stock out (sale of 2 units of ok-1 @ ৳300)
  const ok1Before = parentProducts.find((p) => p.id === 'ok-1')!;
  const ok1AfterSale = {
    ...ok1Before,
    variants: [{ ...ok1Before.variants[0], stock: 14 }],
    totalStock: 14,
  };
  inv = applyProductInventoryDeltas(
    inv,
    [{ productId: ok1Before.id, oldProduct: ok1Before, newProduct: ok1AfterSale }],
    'uid-sa',
    fixedNowMs + 2000
  );
  assert.equal(inv.totalUnits, 121);
  assert.equal(inv.totalValuation, 29165);

  // Return / archive / delete
  inv = applyProductInventoryDeltas(
    inv,
    [{ productId: ok1Before.id, oldProduct: ok1AfterSale, newProduct: ok1Before }],
    'uid-sa',
    fixedNowMs + 3000
  );
  assert.equal(inv.totalUnits, 123);
  assert.equal(inv.totalValuation, 29765);

  inv = applyProductInventoryDeltas(
    inv,
    [{ productId: ok1Before.id, oldProduct: ok1Before, newProduct: { ...ok1Before, archived: true } }],
    'uid-sa',
    fixedNowMs + 4000
  );
  assert.equal(inv.skuCount, 27);
  assert.equal(inv.totalUnits, 107);
  assert.equal(inv.totalValuation, 24965);

  inv = applyProductInventoryDeltas(
    inv,
    [{ productId: newLowItems[0].id, oldProduct: newLowItems[0], newProduct: null }],
    'uid-sa',
    fixedNowMs + 5000
  );
  assert.equal(inv.skuCount, 26);
  assert.equal(inv.lowStockCount, 22);

  // Sales daily deltas: confirm, pay, delete payment, return
  let daily: DashboardSalesDailyDoc = todayDoc;
  const newConfirmed = makeOrder({ id: 'o-new', subBrand: 'GZ', totalAmount: 1000, amountPaid: 400, amountDue: 600, paymentStatus: 'Partial', createdAt: todayTs });
  daily = applyOrderSalesDelta(daily, todayIso, null, newConfirmed, fixedNowMs + 1000);
  assert.equal(daily.brands.gz.salesTotal, 6000);
  assert.equal(daily.brands.gz.dueAmount, 2100);
  assert.equal(daily.brands.sat.salesTotal, 9000);

  const afterPay = { ...newConfirmed, amountPaid: 1000, amountDue: 0, paymentStatus: 'Paid' as const };
  daily = applyOrderSalesDelta(daily, todayIso, newConfirmed, afterPay, fixedNowMs + 2000);
  assert.equal(daily.brands.gz.collectedAmount, 4500);
  assert.equal(daily.brands.gz.dueAmount, 1500);
  assert.equal(daily.brands.sat.collectedAmount, 7500);

  const afterReturn = { ...afterPay, status: 'Returned/Cancelled' as const, amountDue: 0 };
  daily = applyOrderSalesDelta(daily, todayIso, afterPay, afterReturn, fixedNowMs + 3000);
  assert.equal(daily.brands.gz.salesTotal, 5000);
  assert.equal(daily.brands.gz.returnedCount, 2);
  assert.equal(daily.brands.sat.salesTotal, 8000);

  // ------------------------------------------------------------------
  // Test 5: Manual Rebuild summary estimate & bounded limits
  // ------------------------------------------------------------------
  capturedLimits.length = 0;
  const est = await estimateRebuildSummaryReads(fixedNowMs);
  assert.equal(est.productsLimit, 500);
  assert.equal(est.ordersLimit, 500);
  assert.equal(est.estimatedProducts, 24); // 23 approved + 1 pending_review (not archived)
  assert.equal(est.estimatedOrders, mockOrders.length);
  assert.equal(est.estimatedTotalReads, 24 + mockOrders.length);

  const rebuilt = await rebuildDashboardSummariesManual('uid-sa', { nowMs: fixedNowMs });
  assert.ok(capturedLimits.includes(500), 'Rebuild must apply limit(500)');
  assert.equal(rebuilt.inventory.totalValuation, 29265);
  assert.equal(rebuilt.inventory.totalUnits, 118);
  assert.equal(rebuilt.salesDailyDocs.length, 7);
  assert.equal(store.get('dashboard_summary/inventory').totalValuation, 29265);

  // ------------------------------------------------------------------
  // Test 6: Static checks (rules, DashboardView, App, preOrderDb, db)
  // ------------------------------------------------------------------
  const root = process.cwd();
  const rulesText = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  assert.ok(rulesText.includes('match /dashboard_summary/{summaryId}'), 'Missing dashboard_summary rules');
  assert.ok(rulesText.includes('isValidDashboardInventorySummary'), 'Missing inventory validator');
  assert.ok(rulesText.includes('isValidDashboardSalesDaily'), 'Missing daily sales validator');
  assert.ok(
    /match \/dashboard_summary\/\{summaryId\}[\s\S]*allow delete:\s*if false;/.test(rulesText),
    'dashboard_summary must forbid deletes'
  );

  const dashSrc = fs.readFileSync(path.join(root, 'src/components/DashboardView.tsx'), 'utf8');
  assert.equal(dashSrc.includes('onSnapshot'), false, 'DashboardView must not call raw onSnapshot');
  assert.equal(dashSrc.includes('setInterval'), false, 'DashboardView must not poll with setInterval');
  assert.equal(dashSrc.includes('loadDashboardOrdersSnapshot'), false, 'DashboardView must not scan orders');
  assert.equal(dashSrc.includes('getProducts('), false, 'DashboardView must not scan products');
  assert.equal(dashSrc.includes('getInvoices('), false, 'DashboardView must not fetch invoices on mount');
  assert.equal(dashSrc.includes('getPendingApprovalUsers('), false, 'DashboardView must not fetch pending users on mount');
  assert.equal(dashSrc.includes('getWorkingPresenceOnce('), false, 'DashboardView must not fetch presence on mount');
  assert.equal(dashSrc.includes('Rebuild summary'), false, 'DashboardView must permanently remove Rebuild summary button & banner');
  assert.equal(dashSrc.includes('showRebuildModal'), false, 'DashboardView must remove rebuild modal UI');
  assert.equal(dashSrc.includes('কিছু সামারি ডকুমেন্ট অনুপস্থিত'), false, 'DashboardView must remove missing-summary yellow banner');
  assert.ok(dashSrc.includes('autoHealMissingPastSalesSummaries'), 'DashboardView must trigger bounded background self-heal');
  assert.ok(dashSrc.includes('DASHBOARD_SELF_HEAL_START_DELAY_MS'), 'DashboardView must delay self-heal until after primary load');
  assert.ok(dashSrc.includes('clearTimeout(selfHealTimer)'), 'DashboardView must cancel pending self-heal timer on unmount');
  assert.ok(dashSrc.includes('subscribeDashboardInventorySummary'), 'DashboardView must use single-doc listener helper');
  assert.ok(dashSrc.includes('loadDashboardOverviewData'), 'DashboardView must use budgeted overview loader');
  assert.ok(dashSrc.includes('Updated {updatedTimeLabel}'), 'DashboardView must show Updated hh:mm');
  assert.ok(dashSrc.includes("formatDigits(formatDhakaTimeHHmm(lastUpdatedMs), 'en')"), 'Updated hh:mm must use unambiguous English digits');
  assert.ok(dashSrc.includes('OTP Codes'), 'DashboardView must preserve OTP Codes button');

  const pmSrc = fs.readFileSync(path.join(root, 'src/components/ProductManagement.tsx'), 'utf8');
  assert.ok(pmSrc.includes('Rebuild staff catalog'), 'Products page Rebuild staff catalog must remain untouched');

  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const loginEffectMatch = appSrc.match(/if \(isWorkspaceReady && user\)[\s\S]{0,1200}?\}\);/);
  assert.ok(
    !loginEffectMatch || !loginEffectMatch[0].includes('getInventoryDashboardSummary'),
    'App.tsx login effect must not redundantly read legacy settings/inventorySummary'
  );

  const preOrderSrc = fs.readFileSync(path.join(root, 'src/firebase/preOrderDb.ts'), 'utf8');
  assert.equal(
    (preOrderSrc.match(/writeDashboardInventoryDeltaInTxn\(/g) || []).length,
    3,
    'preOrderDb.ts must update dashboard_summary/inventory in receive, convert, and cancel transactions'
  );
  assert.ok(
    preOrderSrc.includes('writeDashboardSalesPeriodDeltaInTxn(') ||
      preOrderSrc.includes('writeDashboardSalesDailyDeltaInTxn('),
    'preOrderDb.ts must update daily & monthly sales summaries on convert-to-sale'
  );

  // ------------------------------------------------------------------
  // Test 7: First-write creates daily & monthly docs, second adds, cancel decreases
  // ------------------------------------------------------------------
  const newDayIso = '2027-01-05';
  const newMonth = '2027-01';
  const txnStore = new Map<string, any>();
  const makeMockTxn = () => ({
    get: async (ref: any) => ({
      exists: () => txnStore.has(ref.path),
      data: () => txnStore.get(ref.path),
    }),
    set: (ref: any, data: any) => {
      txnStore.set(ref.path, data);
    },
  });

  const ord1 = makeOrder({
    id: 'o-day-1',
    subBrand: 'GZ',
    totalAmount: 1500,
    amountPaid: 1000,
    amountDue: 500,
    paymentStatus: 'Partial',
    createdAt: getDhakaDayStartMs(newDayIso) + 8 * 60 * 60 * 1000,
  });
  const ord2 = makeOrder({
    id: 'o-day-2',
    subBrand: 'RTX',
    totalAmount: 2500,
    amountPaid: 2500,
    amountDue: 0,
    paymentStatus: 'Paid',
    createdAt: getDhakaDayStartMs(newDayIso) + 12 * 60 * 60 * 1000,
  });

  const txn1 = makeMockTxn();
  const state1 = await readDashboardSalesPeriodInTxn(txn1 as any, newDayIso);
  writeDashboardSalesPeriodDeltaInTxn(txn1 as any, state1, newDayIso, null, ord1, ord1.createdAt);
  assert.ok(txnStore.has(`dashboard_summary/${getDashboardSalesDailyDocId(newDayIso)}`), 'First order must create sales_daily doc');
  assert.ok(txnStore.has(`dashboard_summary/${getDashboardSalesMonthlyDocId(newMonth)}`), 'First order must create sales_monthly doc');
  assert.equal(txnStore.get(`dashboard_summary/${getDashboardSalesDailyDocId(newDayIso)}`).brands.gz.salesTotal, 1500);
  assert.equal(txnStore.get(`dashboard_summary/${getDashboardSalesMonthlyDocId(newMonth)}`).brands.sat.salesTotal, 1500);

  const txn2 = makeMockTxn();
  const state2 = await readDashboardSalesPeriodInTxn(txn2 as any, newDayIso);
  writeDashboardSalesPeriodDeltaInTxn(txn2 as any, state2, newDayIso, null, ord2, ord2.createdAt);
  assert.equal(txnStore.get(`dashboard_summary/${getDashboardSalesDailyDocId(newDayIso)}`).brands.sat.salesTotal, 4000, 'Second order adds without double counting');
  assert.equal(txnStore.get(`dashboard_summary/${getDashboardSalesDailyDocId(newDayIso)}`).brands.sat.orderCount, 2);
  assert.equal(txnStore.get(`dashboard_summary/${getDashboardSalesMonthlyDocId(newMonth)}`).brands.rtx.salesTotal, 2500);

  const txn3 = makeMockTxn();
  const state3 = await readDashboardSalesPeriodInTxn(txn3 as any, newDayIso);
  const cancelledOrd1 = { ...ord1, status: 'Returned/Cancelled' as const, amountDue: 0 };
  writeDashboardSalesPeriodDeltaInTxn(txn3 as any, state3, newDayIso, ord1, cancelledOrd1, ord2.createdAt + 1000);
  assert.equal(txnStore.get(`dashboard_summary/${getDashboardSalesDailyDocId(newDayIso)}`).brands.sat.salesTotal, 2500, 'Cancel decreases daily sales');
  assert.equal(txnStore.get(`dashboard_summary/${getDashboardSalesDailyDocId(newDayIso)}`).brands.gz.returnedCount, 1);
  assert.equal(txnStore.get(`dashboard_summary/${getDashboardSalesMonthlyDocId(newMonth)}`).brands.sat.salesTotal, 2500, 'Cancel decreases monthly sales');

  // ------------------------------------------------------------------
  // Test 8: Bounded background self-heal (max 9 IDs / 2 chunks, gap, dedup on error, breaker-open skip)
  // ------------------------------------------------------------------
  assert.equal(DASHBOARD_SELF_HEAL_LOOKBACK_DAYS, 7, 'Self-heal lookback days must be 7');
  assert.equal(DASHBOARD_SELF_HEAL_LOOKBACK_MONTHS, 2, 'Self-heal lookback months must be 2 (current + previous)');
  assert.equal(DASHBOARD_SELF_HEAL_QUERY_CHUNK, 7, 'Self-heal chunk size must be 7');
  assert.ok(DASHBOARD_SELF_HEAL_CALL_GAP_MS >= 1500, 'Self-heal gap must be >= 1500ms');
  assert.equal(DASHBOARD_SELF_HEAL_START_DELAY_MS, 8000, 'Self-heal start delay must be 8000ms');

  const healNowMs = getDhakaDayStartMs('2027-01-10') + 10 * 60 * 60 * 1000;
  const missingPastIso = getDhakaDateNDaysAgoIso(3, healNowMs); // 2027-01-07
  const emptyPastIso = getDhakaDateNDaysAgoIso(2, healNowMs); // 2027-01-08
  const currentMonth = '2027-01';
  const missingPastMonth = shiftDhakaYearMonth('2027-01', -1); // 2026-12
  const healStore = new Map<string, any>();
  let healOrders: Order[] = [
    makeOrder({
      id: 'past-1',
      subBrand: 'GZ',
      totalAmount: 900,
      amountPaid: 900,
      amountDue: 0,
      createdAt: getDhakaDayStartMs(missingPastIso) + 5 * 60 * 60 * 1000,
    }),
    makeOrder({
      id: 'past-m-1',
      subBrand: 'RTX',
      totalAmount: 2200,
      amountPaid: 2200,
      amountDue: 0,
      createdAt: getDhakaDayStartMs(`${missingPastMonth}-15`) + 5 * 60 * 60 * 1000,
    }),
  ];
  let healQueryReads = 0;
  let healSummaryQueries = 0;
  let healRequestedIds: string[] = [];
  let healBreakerOpen = false;
  let healThrowError: Error | null = null;
  const sleepCallsMs: number[] = [];
  const spySleep = async (ms: number) => {
    sleepCallsMs.push(ms);
  };

  setDashboardSummaryAdapter({
    getCurrentUid: () => 'uid-admin',
    getDb: () => ({ __mock: true }),
    doc: (_db: any, col: string, id: string) => ({ path: `${col}/${id}`, col, id }),
    collection: (_db: any, col: string) => ({ col }),
    where: (field: any, op: string, val: any) => ({ type: 'where', field, op, val }),
    documentId: () => '__name__',
    orderBy: (field: string, dir?: string) => ({ type: 'orderBy', field, dir }),
    limit: (n: number) => ({ type: 'limit', n }),
    query: (colRef: any, ...constraints: any[]) => ({ col: colRef.col, constraints }),
    isCircuitBreakerOpen: () => healBreakerOpen,
    getDocs: async (q: any) => {
      healQueryReads += 1;
      if (healThrowError) {
        throw healThrowError;
      }
      if (q.col === 'dashboard_summary') {
        healSummaryQueries += 1;
        const inConstraint = (q.constraints || []).find((c: any) => c.type === 'where' && c.field === '__name__' && c.op === 'in');
        const ids: string[] = inConstraint ? inConstraint.val : [];
        assert.ok(ids.length <= 7, 'Self-heal dashboard_summary chunk must be <= 7');
        healRequestedIds.push(...ids);
        const docs = ids
          .map((id) => ({ id, val: healStore.get(`dashboard_summary/${id}`) }))
          .filter((entry) => entry.val !== undefined)
          .map((entry) => ({ id: entry.id, data: () => entry.val }));
        return { docs, forEach: (fn: any) => docs.forEach(fn) };
      }
      if (q.col === 'orders') {
        const limitC = (q.constraints || []).find((c: any) => c.type === 'limit');
        const maxN = limitC ? limitC.n : healOrders.length;
        const docs = healOrders.slice(0, maxN).map((o) => ({ id: o.id, data: () => o }));
        return { docs, forEach: (fn: any) => docs.forEach(fn) };
      }
      return { docs: [], forEach: () => {} };
    },
    writeBatch: () => {
      const pending: Array<{ path: string; data: any }> = [];
      return {
        set: (ref: any, data: any) => pending.push({ path: ref.path, data }),
        commit: async () => {
          for (const item of pending) healStore.set(item.path, item.data);
        },
      };
    },
  });

  resetSelfHealSessionCache();
  // Non-admin must be skipped with 0 reads
  const staffRes = await autoHealMissingPastSalesSummaries({
    isAdminOrSuperAdmin: false,
    nowMs: healNowMs,
    sleep: spySleep,
  });
  assert.equal(staffRes.skipped, true);
  assert.equal(staffRes.reason, 'not_admin');
  assert.equal(healQueryReads, 0, 'Non-admin must trigger 0 self-heal reads');

  // Default lookback checks exactly 7 past days + current & previous month = 9 IDs in 2 chunks (<= 2 calls), with >=1.5s gap
  healSummaryQueries = 0;
  healRequestedIds = [];
  sleepCallsMs.length = 0;
  const healRes1 = await autoHealMissingPastSalesSummaries({
    isAdminOrSuperAdmin: true,
    nowMs: healNowMs,
    sleep: spySleep,
  });
  assert.equal(healRes1.skipped, false);
  assert.equal(healRequestedIds.length, 9, 'Default self-heal must check exactly 9 IDs (7 past days + 2 months)');
  assert.ok(healSummaryQueries <= 2, `Self-heal dashboard_summary queries (${healSummaryQueries}) must be <= 2`);
  assert.equal(healSummaryQueries, 2, '9 IDs chunked by 7 must issue 2 dashboard_summary getDocs calls');
  assert.ok(
    healRequestedIds.includes(getDashboardSalesMonthlyDocId(currentMonth)) &&
      healRequestedIds.includes(getDashboardSalesMonthlyDocId(missingPastMonth)),
    'Default self-heal must check current and previous month'
  );
  assert.equal(
    healRequestedIds.includes(getDashboardSalesDailyDocId('2027-01-10')),
    false,
    'Default self-heal must exclude today from daily lookback'
  );
  assert.ok(sleepCallsMs.length >= 2, 'Self-heal must wait between chunk 1->2 and chunk 2->orders');
  assert.ok(sleepCallsMs.every((ms) => ms >= 1500), 'Every inter-call gap must be >= 1500ms');
  assert.deepEqual(healRes1.healedDaily, [missingPastIso]);
  assert.deepEqual(healRes1.healedMonthly, [missingPastMonth, currentMonth]);
  assert.equal(healStore.has(`dashboard_summary/${getDashboardSalesDailyDocId(emptyPastIso)}`), false, 'Empty past day must not be written');
  assert.equal(healStore.get(`dashboard_summary/${getDashboardSalesDailyDocId(missingPastIso)}`).brands.gz.salesTotal, 900);
  assert.equal(healStore.get(`dashboard_summary/${getDashboardSalesMonthlyDocId(missingPastMonth)}`).brands.rtx.salesTotal, 2200);
  assert.equal(healStore.get(`dashboard_summary/${getDashboardSalesMonthlyDocId(currentMonth)}`).brands.gz.salesTotal, 900);

  // Second call in same session makes 0 reads (dedup)
  const readsAfterFirst = healQueryReads;
  const healRes2 = await autoHealMissingPastSalesSummaries({
    isAdminOrSuperAdmin: true,
    nowMs: healNowMs,
    sleep: spySleep,
  });
  assert.equal(healRes2.skipped, true);
  assert.equal(healQueryReads, readsAfterFirst, 'Second self-heal call in same session must perform 0 queries');

  // Error during query still marks attempted so second call in same session performs 0 queries (no retry loop, never throws)
  resetSelfHealSessionCache();
  healQueryReads = 0;
  healThrowError = new Error('Simulated Firestore failure');
  const errRes1 = await autoHealMissingPastSalesSummaries({
    isAdminOrSuperAdmin: true,
    nowMs: healNowMs,
    sleep: spySleep,
  });
  assert.equal(errRes1.skipped, true);
  assert.equal(errRes1.reason, 'error');
  assert.equal(healQueryReads, 1, 'Error on first chunk must stop immediately');
  healThrowError = null;
  const errRes2 = await autoHealMissingPastSalesSummaries({
    isAdminOrSuperAdmin: true,
    nowMs: healNowMs,
    sleep: spySleep,
  });
  assert.equal(errRes2.skipped, true);
  assert.equal(errRes2.reason, 'nothing_missing');
  assert.equal(healQueryReads, 1, 'After error, second call in same session must perform 0 queries');

  // Simulated circuit breaker error stops silently with reason='breaker_open' and still marks attempted
  resetSelfHealSessionCache();
  healQueryReads = 0;
  const cbErr = new Error('breaker tripped');
  cbErr.name = 'FirestoreCircuitBreakerError';
  healThrowError = cbErr;
  const cbErrRes1 = await autoHealMissingPastSalesSummaries({
    isAdminOrSuperAdmin: true,
    nowMs: healNowMs,
    sleep: spySleep,
  });
  assert.equal(cbErrRes1.skipped, true);
  assert.equal(cbErrRes1.reason, 'breaker_open');
  healThrowError = null;
  const cbErrRes2 = await autoHealMissingPastSalesSummaries({
    isAdminOrSuperAdmin: true,
    nowMs: healNowMs,
    sleep: spySleep,
  });
  assert.equal(cbErrRes2.skipped, true);
  assert.equal(healQueryReads, 1, 'After breaker error, second call must perform 0 queries');

  // Pre-existing open circuit breaker skips immediately with 0 reads and does not trip further
  resetSelfHealSessionCache();
  healQueryReads = 0;
  healBreakerOpen = true;
  const openRes = await autoHealMissingPastSalesSummaries({
    isAdminOrSuperAdmin: true,
    nowMs: healNowMs,
    sleep: spySleep,
  });
  assert.equal(openRes.skipped, true);
  assert.equal(openRes.reason, 'breaker_open');
  assert.equal(healQueryReads, 0, 'When breaker is already open, self-heal must perform 0 queries');
  healBreakerOpen = false;

  // Read cap exceeded aborts safely without writing partial docs
  resetSelfHealSessionCache();
  healStore.clear();
  healOrders = Array.from({ length: DASHBOARD_SELF_HEAL_READ_CAP + 20 }, (_, i) =>
    makeOrder({
      id: `bulk-${i}`,
      createdAt: getDhakaDayStartMs(missingPastIso) + i * 1000,
    })
  );
  const capRes = await autoHealMissingPastSalesSummaries({
    isAdminOrSuperAdmin: true,
    nowMs: healNowMs,
    lookbackDays: 5,
    lookbackMonths: 1,
    readCap: DASHBOARD_SELF_HEAL_READ_CAP,
    sleep: spySleep,
  });
  assert.equal(capRes.skipped, true);
  assert.equal(capRes.reason, 'read_cap_exceeded');
  assert.equal(healStore.size, 0, 'Cap overflow must write 0 partial summary docs');

  // ------------------------------------------------------------------
  // Test 9: Time formatter validation (never "14:88", valid "14:08" / "14:44")
  // ------------------------------------------------------------------
  for (let h = 0; h < 24; h++) {
    for (let m = 0; m < 60; m++) {
      const ts = Date.UTC(2026, 11, 31, h, m, 0);
      const formatted = formatDhakaTimeHHmm(ts);
      const match = /^(\d{2}):(\d{2})$/.exec(formatted);
      assert.ok(match, `Invalid time format: ${formatted}`);
      assert.ok(Number(match![1]) >= 0 && Number(match![1]) <= 23, `Invalid hour in ${formatted}`);
      assert.ok(Number(match![2]) >= 0 && Number(match![2]) <= 59, `Invalid minute in ${formatted}`);
    }
  }
  assert.equal(formatDigits(formatDhakaTimeHHmm(Date.UTC(2026, 11, 31, 8, 8, 0)), 'en'), '14:08');
  assert.equal(formatDigits(formatDhakaTimeHHmm(Date.UTC(2026, 11, 31, 8, 44, 0)), 'en'), '14:44');

  console.log('ALL DASHBOARD SUMMARY TESTS PASSED:');
  console.log(`- Mount reads: ${initialTotalReads} (1 listener + 7 daily getDoc, 0 collection scans, <= 10 budget)`);
  console.log(`- Super Admin ALL: inventory=৳${mountedInv!.totalValuation} / ${mountedInv!.totalUnits} units / ${mountedInv!.lowStockCount} low-stock | today sales=৳${saAll.todaySales} (GZ ৳${saAll.todayBrandSplit.GZ} + RTX ৳${saAll.todayBrandSplit.RTX})`);
  console.log(`- GadgetZu Admin: inventory=৳${mountedInv!.totalValuation} (parent read-only) | today sales=৳${gzAdmin.todaySales} (gz only, 7d=৳${gzAdmin.windowSalesTotal})`);
  console.log(`- Rebuild limits: products=${DASHBOARD_REBUILD_PRODUCTS_LIMIT}, orders=${DASHBOARD_REBUILD_ORDERS_LIMIT}`);
  console.log(`- Self-heal: 7d+2m (9 IDs, <=2 getDocs), gap=${DASHBOARD_SELF_HEAL_CALL_GAP_MS}ms, delay=${DASHBOARD_SELF_HEAL_START_DELAY_MS}ms, cap=${DASHBOARD_SELF_HEAL_READ_CAP}, dedup-on-error=ok, breaker-open-safe=ok`);
  console.log('- Time formatter: all 1440 minutes valid, 14:08 & 14:44 rendered unambiguously in EN digits');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
  });
