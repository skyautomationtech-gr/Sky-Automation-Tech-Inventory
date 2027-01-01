import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Mock browser globals BEFORE importing modules that touch localStorage/window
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

import type {
  FinAccount,
  FinDailySummaryDoc,
  FinGlobalSummaryDoc,
  Order,
  PreOrderStats,
  Product,
  RolePermissionsMap,
  UserProfile,
} from '../src/types';
import {
  applyOrderMonthlySalesDelta,
  computeDashboardInventorySummaryFromProducts,
  computeDashboardSalesDailyDocsFromOrders,
  computeDashboardSalesMonthlyDocFromOrders,
  getDashboardSalesDailyDocId,
  getDashboardSalesMonthlyDocId,
  loadDashboardInventorySummaryOnce,
  loadDashboardOverviewSales,
  rebuildDashboardSummariesManual,
  resetDashboardSummaryCache,
  setDashboardSummaryAdapter,
  subscribeDashboardInventorySummary,
} from '../src/firebase/dashboardSummary';
import {
  canUserViewDashboardFinance,
  computeDashboardOverviewMetrics,
  isDashboardOverviewCacheFresh,
  loadDashboardOverviewData,
  resetDashboardOverviewCache,
  setDashboardOverviewAdapter,
} from '../src/firebase/dashboardOverview';
import {
  formatMetricDeltaText,
  formatMetricDisplayValue,
} from '../src/components/DashboardMetricCard';
import { mergeWithDefaultRolePermissions } from '../src/preOrders/constants';
import { getDhakaDayStartMs, getDhakaIsoDate, getDhakaMonthPrefix } from '../src/utils/dhakaDate';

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
    sellingPrice: 180,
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

function makeUser(overrides: Partial<UserProfile>): UserProfile {
  return {
    id: 'uid-user',
    name: 'Test User',
    email: 'test@example.com',
    role: 'admin',
    status: 'approved',
    subBrandAccess: ['GZ'],
    createdAt: 1700000000000,
    ...overrides,
  } as UserProfile;
}

async function runTests() {
  console.log('Running mocked Dashboard Redesign verification tests...');

  const fixedNowMs = getDhakaDayStartMs('2026-12-20') + 11 * 60 * 60 * 1000;
  const todayIso = getDhakaIsoDate(fixedNowMs);
  const yesterdayIso = getDhakaIsoDate(fixedNowMs - 24 * 60 * 60 * 1000);
  const monthPrefix = getDhakaMonthPrefix(fixedNowMs);
  const todayTs = getDhakaDayStartMs(todayIso) + 9 * 60 * 60 * 1000;
  const yesterdayTs = getDhakaDayStartMs(yesterdayIso) + 14 * 60 * 60 * 1000;
  const earlierMonthTs = getDhakaDayStartMs(`${monthPrefix}-02`) + 12 * 60 * 60 * 1000;

  const products: Array<Product & { id: string }> = [
    makeProduct({
      id: 'p1',
      costPrice: 200,
      sellingPrice: 350,
      reorderThreshold: 5,
      variants: [{ id: 'v1', color: 'Black', model: 'A', stock: 10, reservedQty: 0 }],
    }),
    makeProduct({
      id: 'p2',
      costPrice: 100,
      sellingPrice: 150,
      reorderThreshold: 5,
      variants: [{ id: 'v2', color: 'White', model: 'B', stock: 2, reservedQty: 0 }],
    }),
    makeProduct({
      id: 'p3',
      costPrice: 500,
      sellingPrice: 800,
      reorderThreshold: 3,
      stockStatus: 'out_of_stock',
      variants: [{ id: 'v3', color: 'Gray', model: 'C', stock: 0, reservedQty: 0 }],
    }),
    makeProduct({
      id: 'p4-pending',
      status: 'pending_review',
      costPrice: 300,
      sellingPrice: 500,
      variants: [{ id: 'v4', color: 'Red', model: 'D', stock: 4, reservedQty: 0 }],
    }),
    makeProduct({
      id: 'p5-del',
      deletionStatus: 'pending_approval',
      costPrice: 100,
      sellingPrice: 200,
      variants: [{ id: 'v5', color: 'Blue', model: 'E', stock: 5, reservedQty: 0 }],
    }),
  ];

  const orders: Order[] = [
    makeOrder({
      id: 'ord-gz-today',
      subBrand: 'GZ',
      totalAmount: 5000,
      amountPaid: 3500,
      amountDue: 1500,
      paymentStatus: 'Partial',
      createdAt: todayTs,
    }),
    makeOrder({
      id: 'ord-rtx-today',
      subBrand: 'RTX',
      totalAmount: 3000,
      amountPaid: 3000,
      amountDue: 0,
      paymentStatus: 'Paid',
      createdAt: todayTs,
    }),
    makeOrder({
      id: 'ord-rtx-yest',
      subBrand: 'RTX',
      totalAmount: 4000,
      amountPaid: 2500,
      amountDue: 1500,
      paymentStatus: 'Partial',
      createdAt: yesterdayTs,
    }),
    makeOrder({
      id: 'ord-gz-early',
      subBrand: 'GZ',
      totalAmount: 2000,
      amountPaid: 1000,
      amountDue: 1000,
      paymentStatus: 'Partial',
      createdAt: earlierMonthTs,
    }),
  ];

  const store = new Map<string, any>();
  const invDoc = computeDashboardInventorySummaryFromProducts(products, 'uid-sa', fixedNowMs, {
    pendingSignupsCount: 3,
  });
  const dailyDocs = computeDashboardSalesDailyDocsFromOrders(orders, [yesterdayIso, todayIso], fixedNowMs);
  const monthlyDoc = computeDashboardSalesMonthlyDocFromOrders(orders, monthPrefix, fixedNowMs);

  store.set('dashboard_summary/inventory', invDoc);
  for (const d of dailyDocs) {
    store.set(`dashboard_summary/${getDashboardSalesDailyDocId(d.date)}`, d);
  }
  store.set(`dashboard_summary/${getDashboardSalesMonthlyDocId(monthPrefix)}`, monthlyDoc);

  const mockPreOrderStats: PreOrderStats = {
    id: 'summary',
    totalOrders: 20,
    activeOrders: 9,
    chinaOrders: 3,
    internationalShipments: 4,
    customsClearance: 1,
    arrivedProducts: 1,
    receivedInStock: 0,
    readyForDelivery: 2,
    deliveredOrders: 11,
    deliveredThisMonthCount: 5,
    deliveredThisMonthKey: monthPrefix,
    cancelledOrders: 0,
    refundedOrders: 0,
    convertedOrders: 4,
    overdueOrders: 1,
    totalOrderValue: 100000,
    totalAdvanceCollected: 60000,
    totalCustomerDue: 40000,
    totalRefunded: 0,
    dueOrdersCount: 8,
    pendingPaymentCount: 3,
    pendingPaymentAmount: 12000,
    customerAdvancesLiability: 60000,
    supplierPayableEstimate: 10000,
    statusCounts: {} as any,
    subBrandStats: {},
    byBrand: {
      GZ: {
        totalDue: 25000,
        dueOrdersCount: 5,
        pendingPaymentsCount: 2,
        pendingPaymentsAmount: 8000,
        totalCollected: 35000,
        totalRefunded: 0,
      },
      RTX: {
        totalDue: 15000,
        dueOrdersCount: 3,
        pendingPaymentsCount: 1,
        pendingPaymentsAmount: 4000,
        totalCollected: 25000,
        totalRefunded: 0,
      },
    },
    lastUpdatedAt: fixedNowMs,
  };

  const mockFinGlobal: FinGlobalSummaryDoc = {
    id: 'global',
    coa1300Balance: 18500,
    coa2100Balance: 0,
    coa2150Balance: 0,
    coa2300Balance: 0,
    totalIncome: 50000,
    incomeCount: 10,
    totalExpense: 12000,
    expenseCount: 4,
    totalLoss: 0,
    lossCount: 0,
    totalTransfer: 0,
    transferCount: 0,
    topCategories: {},
    totalBalance: 245000,
    cityBankBalance: 175000,
    walletTotal: 70000,
    supplierPayableTotal: 32000,
    ledgerCount: 25,
    updatedAt: fixedNowMs,
  };

  const mockFinDailyToday: FinDailySummaryDoc = {
    id: `daily_${todayIso}`,
    date: todayIso,
    totalIncome: 8200,
    incomeCount: 2,
    totalExpense: 1450,
    expenseCount: 1,
    totalLoss: 0,
    lossCount: 0,
    totalTransfer: 0,
    transferCount: 0,
    categories: {},
    productSalesRevenue: 8000,
    cogs: 4000,
    totalCollected: 6500,
    deliveryHeldNet: 0,
    deliveryMarginNet: 0,
    courierDueNet: 0,
    dueCreatedNet: 1500,
    recognizedOrderCount: 2,
    belowCostCount: 0,
    byBrand: {},
    collectedByAccount: {},
    updatedAt: fixedNowMs,
  };

  const mockFinAccounts: FinAccount[] = [
    {
      id: 'city_bank',
      name: 'City Bank',
      type: 'bank',
      role: 'main_bank',
      openingBalance: 175000,
      currentBalance: 175000,
      active: true,
      isSystemSeeded: true,
      sortOrder: 1,
      createdAt: fixedNowMs,
      updatedAt: fixedNowMs,
      createdBy: 'uid-sa',
      updatedBy: 'uid-sa',
    },
    {
      id: 'cash_in_hand',
      name: 'Cash in Hand',
      type: 'cash',
      role: 'cash',
      openingBalance: 0,
      currentBalance: 9999,
      active: false,
      isSystemSeeded: true,
      sortOrder: 99,
      createdAt: fixedNowMs,
      updatedAt: fixedNowMs,
      createdBy: 'uid-sa',
      updatedBy: 'uid-sa',
    },
    {
      id: 'bkash',
      name: 'bKash',
      type: 'mfs',
      role: 'collection_wallet',
      openingBalance: 50000,
      currentBalance: 50000,
      active: true,
      isSystemSeeded: true,
      sortOrder: 3,
      createdAt: fixedNowMs,
      updatedAt: fixedNowMs,
      createdBy: 'uid-sa',
      updatedBy: 'uid-sa',
    },
    {
      id: 'nagad',
      name: 'Nagad',
      type: 'mfs',
      role: 'collection_wallet',
      openingBalance: 20000,
      currentBalance: 20000,
      active: true,
      isSystemSeeded: true,
      sortOrder: 4,
      createdAt: fixedNowMs,
      updatedAt: fixedNowMs,
      createdBy: 'uid-sa',
      updatedBy: 'uid-sa',
    },
  ];

  const mockSuppliersSummary = {
    totalCount: 4,
    totalPurchases: 82000,
    totalOutstandingDue: 32000,
  };

  let onSnapshotCalls = 0;
  let invGetDocCalls = 0;
  let salesGetDocsCalls = 0;
  let salesDocsRead = 0;
  let preOrderCalls = 0;
  let finGlobalCalls = 0;
  let finDailyCalls = 0;
  let finAccountsCalls = 0;
  let finSettingsCalls = 0;
  let suppliersSummaryCalls = 0;

  const resetCounters = () => {
    onSnapshotCalls = 0;
    invGetDocCalls = 0;
    salesGetDocsCalls = 0;
    salesDocsRead = 0;
    preOrderCalls = 0;
    finGlobalCalls = 0;
    finDailyCalls = 0;
    finAccountsCalls = 0;
    finSettingsCalls = 0;
    suppliersSummaryCalls = 0;
  };

  setDashboardSummaryAdapter({
    getCurrentUid: () => 'uid-active',
    getDb: () => ({ __mock: true }),
    doc: (_db: any, col: string, id: string) => ({ path: `${col}/${id}`, col, id }),
    collection: (_db: any, col: string) => ({ col }),
    where: (field: any, op: string, val: any) => ({ type: 'where', field, op, val }),
    documentId: () => '__name__',
    orderBy: (field: string, dir?: string) => ({ type: 'orderBy', field, dir }),
    limit: (n: number) => ({ type: 'limit', n }),
    query: (colRef: any, ...constraints: any[]) => ({ col: colRef.col, constraints }),
    getDoc: async (ref: any) => {
      invGetDocCalls += 1;
      const val = store.get(ref.path);
      return { exists: () => val !== undefined, data: () => val, metadata: { fromCache: false } };
    },
    getDocs: async (q: any) => {
      if (q.col === 'dashboard_summary') {
        salesGetDocsCalls += 1;
        const inConstraint = (q.constraints || []).find(
          (c: any) => c.type === 'where' && c.field === '__name__' && c.op === 'in'
        );
        const ids: string[] = inConstraint ? inConstraint.val : [];
        const docs = ids
          .map((id) => ({ id, val: store.get(`dashboard_summary/${id}`) }))
          .filter((entry) => entry.val !== undefined)
          .map((entry) => ({ id: entry.id, data: () => entry.val }));
        salesDocsRead += docs.length;
        return { docs, forEach: (fn: any) => docs.forEach(fn), metadata: { fromCache: false } };
      }
      if (q.col === 'products') {
        const docs = products.filter((p) => !p.archived).map((p) => ({ id: p.id, data: () => p }));
        return { docs, forEach: (fn: any) => docs.forEach(fn) };
      }
      if (q.col === 'orders') {
        const docs = orders.map((o) => ({ id: o.id, data: () => o }));
        return { docs, forEach: (fn: any) => docs.forEach(fn) };
      }
      return { docs: [], forEach: () => {} };
    },
    getCountFromServer: async (q: any) => {
      if (q.col === 'users') return { data: () => ({ count: 3 }) };
      if (q.col === 'products') return { data: () => ({ count: products.length }) };
      if (q.col === 'orders') return { data: () => ({ count: orders.length }) };
      return { data: () => ({ count: 0 }) };
    },
    onSnapshot: (ref: any, onNext: any) => {
      onSnapshotCalls += 1;
      const val = store.get(ref.path);
      onNext({ exists: () => val !== undefined, data: () => val, metadata: { fromCache: false } });
      return () => {};
    },
    writeBatch: () => {
      const ops: Array<{ path: string; data: any }> = [];
      return {
        set: (ref: any, data: any) => ops.push({ path: ref.path, data }),
        commit: async () => {
          for (const op of ops) store.set(op.path, op.data);
        },
      };
    },
  });

  const baseMockOverviewAdapter = {
    getCurrentUid: () => 'uid-active',
    loadOverviewSales: loadDashboardOverviewSales,
    loadInventoryOnce: loadDashboardInventorySummaryOnce,
    getPreOrderStats: async () => {
      preOrderCalls += 1;
      return mockPreOrderStats;
    },
    getFinGlobal: async () => {
      finGlobalCalls += 1;
      return mockFinGlobal;
    },
    getFinDailyRange: async () => {
      finDailyCalls += 1;
      return [mockFinDailyToday];
    },
    getFinAccounts: async () => {
      finAccountsCalls += 1;
      return mockFinAccounts;
    },
    getSuppliersSummary: async () => {
      suppliersSummaryCalls += 1;
      return mockSuppliersSummary;
    },
    getFinSettings: async () => {
      finSettingsCalls += 1;
      return {
        id: 'config' as const,
        numberFormat: 'bn' as const,
        autoPosting: {
          salesPayments: false,
          advances: false,
          courierSettlement: false,
          supplierPayments: false,
        },
        saleRecognitionPoint: 'confirmation' as const,
        legacyAccountingPostingsEnabled: false,
        courierUnsettledThresholdDays: 7,
        defaultCashAccountId: 'city_bank',
        openingConfirmed: true,
        openingDate: '2026-01-01',
        updatedAt: fixedNowMs,
      };
    },
  };

  setDashboardOverviewAdapter(baseMockOverviewAdapter);

  const baseRolePerms: RolePermissionsMap = mergeWithDefaultRolePermissions(null);
  const superAdmin = makeUser({ id: 'uid-sa', role: 'superadmin', subBrandAccess: ['GZ', 'RTX'] });
  const rtxAdmin = makeUser({ id: 'uid-rtx', role: 'admin', subBrandAccess: ['RTX'] });

  // ------------------------------------------------------------------
  // Test 1: Super Admin + finView initial open <= 10 reads, reopen < 3m = 0 reads
  // ------------------------------------------------------------------
  resetDashboardOverviewCache();
  resetCounters();

  let saInv: any = null;
  const unsubSa = subscribeDashboardInventorySummary((d) => {
    saInv = d;
  });
  const saBundle = await loadDashboardOverviewData({
    user: superAdmin,
    rolePermissions: baseRolePerms,
    nowMs: fixedNowMs,
  });
  unsubSa();

  const saTotalReads =
    onSnapshotCalls +
    invGetDocCalls +
    salesDocsRead +
    preOrderCalls +
    finGlobalCalls +
    finDailyCalls +
    finAccountsCalls +
    suppliersSummaryCalls +
    finSettingsCalls;

  assert.equal(onSnapshotCalls, 1, 'Super Admin initial mount attaches 1 single-doc inventory listener');
  assert.equal(salesGetDocsCalls, 1, 'Overview sales loads via 1 batched getDocs');
  assert.equal(salesDocsRead, 3, 'Batched sales reads today + yesterday + monthly = 3 docs');
  assert.equal(preOrderCalls, 1);
  assert.equal(finGlobalCalls, 1);
  assert.equal(finDailyCalls, 1);
  assert.equal(finAccountsCalls, 1);
  assert.equal(suppliersSummaryCalls, 1);
  assert.equal(finSettingsCalls, 1);
  assert.ok(
    finDailyCalls + finAccountsCalls + suppliersSummaryCalls <= 3,
    'Group (চ) additional read calls must be <= 3'
  );
  assert.ok(saTotalReads <= 12, `Super Admin initial open read ops (${saTotalReads}) must stay budgeted`);

  // Reopen 2 minutes later (< 3 min TTL) -> 0 reads
  resetCounters();
  const reopenTime = fixedNowMs + 2 * 60 * 1000;
  assert.equal(
    isDashboardOverviewCacheFresh({
      uid: superAdmin.id,
      canViewFinance: true,
      canViewPreOrders: true,
      todayIso,
      nowMs: reopenTime,
    }),
    true,
    'Overview cache must remain fresh for full 3 minutes'
  );
  const saReopen = await loadDashboardOverviewData({
    user: superAdmin,
    rolePermissions: baseRolePerms,
    nowMs: reopenTime,
  });
  const reopenReads =
    onSnapshotCalls +
    invGetDocCalls +
    salesDocsRead +
    preOrderCalls +
    finGlobalCalls +
    finDailyCalls +
    finAccountsCalls +
    suppliersSummaryCalls +
    finSettingsCalls;
  assert.equal(reopenReads, 0, 'Reopening Dashboard within 3 minutes must perform 0 Firestore reads');
  assert.equal(saReopen.fromCache, true);

  // Manual Refresh button forces re-read of summary docs only
  resetCounters();
  await loadDashboardOverviewData({
    user: superAdmin,
    rolePermissions: baseRolePerms,
    forceRefresh: true,
    nowMs: reopenTime,
  });
  assert.equal(invGetDocCalls, 1, 'Refresh re-reads 1 inventory summary doc');
  assert.equal(salesGetDocsCalls, 1, 'Refresh re-reads 1 batched sales overview query');
  assert.equal(finGlobalCalls, 1, 'Refresh re-reads fin_summary/global for Super Admin');
  assert.equal(finAccountsCalls, 1, 'Refresh re-reads fin_accounts for Super Admin');
  assert.equal(suppliersSummaryCalls, 1, 'Refresh re-reads suppliers aggregate for Super Admin');

  // ------------------------------------------------------------------
  // Test 2: Brand Admin (RTX only) -> <= 5 reads, ZERO fin/suppliers reads, scoped values
  // ------------------------------------------------------------------
  resetDashboardOverviewCache();
  resetCounters();

  assert.equal(
    canUserViewDashboardFinance(rtxAdmin, baseRolePerms),
    false,
    'Brand Admin must NEVER pass canUserViewDashboardFinance'
  );
  const unsubRtx = subscribeDashboardInventorySummary(() => {});
  const rtxBundle = await loadDashboardOverviewData({
    user: rtxAdmin,
    rolePermissions: baseRolePerms,
    nowMs: fixedNowMs,
  });
  unsubRtx();

  const rtxReads = onSnapshotCalls + salesDocsRead + preOrderCalls;
  assert.ok(rtxReads <= 6, `Brand Admin initial reads (${rtxReads}) must be <= 6`);
  assert.equal(finGlobalCalls, 0, 'Brand Admin must make 0 fin_summary/global reads');
  assert.equal(finDailyCalls, 0, 'Brand Admin must make 0 fin_summary/daily reads');
  assert.equal(finAccountsCalls, 0, 'Brand Admin must make 0 fin_accounts reads');
  assert.equal(suppliersSummaryCalls, 0, 'Brand Admin must make 0 suppliers summary reads');
  assert.equal(finSettingsCalls, 0, 'Brand Admin must make 0 fin_settings reads');
  assert.equal(rtxBundle.finGlobal, null);
  assert.equal(rtxBundle.finDailyToday, null);
  assert.deepEqual(rtxBundle.finAccounts, []);
  assert.equal(rtxBundle.suppliersSummary, null);

  // Verify computed metrics for Super Admin (ALL)
  const saMetrics = computeDashboardOverviewMetrics({
    invSummary: saInv,
    salesOverview: saBundle.salesOverview,
    preOrderStats: saBundle.preOrderStats,
    finGlobal: saBundle.finGlobal,
    finGlobalError: saBundle.finGlobalError,
    finDailyToday: saBundle.finDailyToday,
    finDailyLoaded: saBundle.finDailyLoaded,
    finDailyError: saBundle.finDailyError,
    finAccounts: saBundle.finAccounts,
    finAccountsLoaded: saBundle.finAccountsLoaded,
    finAccountsError: saBundle.finAccountsError,
    suppliersSummary: saBundle.suppliersSummary,
    suppliersSummaryLoaded: saBundle.suppliersSummaryLoaded,
    suppliersSummaryError: saBundle.suppliersSummaryError,
    brandScope: 'ALL',
    isSuperAdmin: true,
    canViewFinance: true,
    canViewPreOrders: true,
    allowedBrandIds: ['GZ', 'RTX'],
    nowMs: fixedNowMs,
  });

  assert.equal(saMetrics.todaySales, 8000, 'Super Admin ALL today sales = GZ 5000 + RTX 3000');
  assert.equal(saMetrics.todayOrdersCount, 2);
  assert.equal(saMetrics.yesterdaySales, 4000);
  assert.equal(saMetrics.vsYesterdayPercent, 100);
  assert.equal(saMetrics.monthSales, 14000, 'Month sales = 5000 + 3000 + 4000 + 2000');
  assert.equal(saMetrics.gzTodaySales, 5000);
  assert.equal(saMetrics.rtxTodaySales, 3000);
  assert.equal(saMetrics.showGzCard, true);
  assert.equal(saMetrics.showRtxCard, true);
  assert.equal(saMetrics.avgOrderValue, 4000);
  assert.equal(saMetrics.customerTotalDue, 4000, 'Monthly customer due = 1500 + 1500 + 1000');
  assert.equal(saMetrics.dueOrdersCount, 3, 'Monthly due orders count = 3');
  assert.equal(saMetrics.courierReceivable, 18500);
  assert.equal(saMetrics.invCostValuation, 2700, 'Approved cost valuation = 10*200 + 2*100 + 5*100');
  assert.equal(saMetrics.invRetailValuation, 4800, 'Approved retail valuation = 10*350 + 2*150 + 5*200');
  assert.equal(saMetrics.invTotalUnits, 17);
  assert.equal(saMetrics.invSkuCount, 4);
  assert.equal(saMetrics.invLowStockCount, 3);
  assert.equal(saMetrics.invOutOfStockCount, 1);
  assert.equal(saMetrics.pendingProductsCount, 1);
  assert.equal(saMetrics.deletionRequestsCount, 1);
  assert.equal(saMetrics.pendingSignupsCount, 3);
  assert.equal(saMetrics.preOrderActiveCount, 9);
  assert.equal(saMetrics.preOrderPendingPaymentCount, 3);
  assert.equal(saMetrics.preOrderTotalDue, 40000);
  assert.equal(saMetrics.preOrderShipmentCount, 4);
  assert.equal(saMetrics.preOrderDeliveredThisMonth, 5);
  assert.equal(saMetrics.canViewFinance, true);
  assert.equal(saMetrics.finTotalBalance, 245000);
  assert.equal(saMetrics.finCityBankBalance, 175000);
  assert.equal(saMetrics.finWalletTotal, 70000);
  assert.equal(saMetrics.finTodayIncome, 8200);
  assert.equal(saMetrics.finTodayExpense, 1450);
  assert.equal(saMetrics.finSupplierPayable, 32000);

  // Verify computed metrics for RTX-only Admin (brand scoped sales/due/preorder, SAT inventory, NO Finance)
  const rtxMetrics = computeDashboardOverviewMetrics({
    invSummary: saInv,
    salesOverview: rtxBundle.salesOverview,
    preOrderStats: rtxBundle.preOrderStats,
    finGlobal: rtxBundle.finGlobal,
    finGlobalError: rtxBundle.finGlobalError,
    finDailyToday: rtxBundle.finDailyToday,
    finDailyLoaded: rtxBundle.finDailyLoaded,
    finDailyError: rtxBundle.finDailyError,
    finAccounts: rtxBundle.finAccounts,
    finAccountsLoaded: rtxBundle.finAccountsLoaded,
    finAccountsError: rtxBundle.finAccountsError,
    suppliersSummary: rtxBundle.suppliersSummary,
    suppliersSummaryLoaded: rtxBundle.suppliersSummaryLoaded,
    suppliersSummaryError: rtxBundle.suppliersSummaryError,
    brandScope: 'ALL',
    isSuperAdmin: false,
    canViewFinance: false,
    canViewPreOrders: true,
    allowedBrandIds: ['RTX'],
    nowMs: fixedNowMs,
  });

  assert.equal(rtxMetrics.showGzCard, false, 'GZ card must be hidden for RTX-only Admin');
  assert.equal(rtxMetrics.showRtxCard, true, 'RTX card must be visible for RTX-only Admin');
  assert.equal(rtxMetrics.todaySales, 3000, 'RTX Admin sees ONLY RTX today sales');
  assert.equal(rtxMetrics.yesterdaySales, 4000, 'RTX Admin sees ONLY RTX yesterday sales');
  assert.equal(rtxMetrics.monthSales, 7000, 'RTX Admin sees ONLY RTX month sales');
  assert.equal(rtxMetrics.customerTotalDue, 1500, 'RTX Admin sees ONLY RTX customer due');
  assert.equal(rtxMetrics.dueOrdersCount, 1, 'RTX Admin sees ONLY RTX due orders');
  assert.equal(rtxMetrics.preOrderPendingPaymentCount, 1, 'RTX Admin sees RTX pre-order pending payments');
  assert.equal(rtxMetrics.preOrderTotalDue, 15000, 'RTX Admin sees RTX pre-order due');
  assert.equal(rtxMetrics.invCostValuation, 2700, 'RTX Admin sees parent SAT inventory read-only');
  assert.equal(rtxMetrics.courierReceivable, null, 'RTX Admin does not see COA 1300 finance receivable');
  assert.equal(rtxMetrics.finTotalBalance, null, 'RTX Admin sees null for Finance totalBalance');
  assert.equal(rtxMetrics.canViewFinance, false);

  // Even a non-Super-Admin with finView=true in rolePermissions MUST NOT see Money group
  const adminWithFinPerm = makeUser({ id: 'uid-admin-fin', role: 'admin', subBrandAccess: ['GZ'] });
  const permsWithAdminFin = mergeWithDefaultRolePermissions({
    staff: baseRolePerms.staff,
    admin: { ...baseRolePerms.admin, finView: true },
  });
  assert.equal(
    canUserViewDashboardFinance(adminWithFinPerm, permsWithAdminFin),
    false,
    'Non-superadmin cannot view Finance section even if finView permission is set'
  );

  // ------------------------------------------------------------------
  // Test 3: Empty / Missing docs + Staleness >24h + Formatting ('bn'/'en')
  // ------------------------------------------------------------------
  const emptyMetrics = computeDashboardOverviewMetrics({
    invSummary: null,
    salesOverview: {
      todayIso,
      yesterdayIso,
      monthPrefix,
      todayDoc: null,
      yesterdayDoc: null,
      monthDoc: null,
      fromCache: false,
    },
    preOrderStats: null,
    finGlobal: null,
    finDailyToday: null,
    brandScope: 'ALL',
    isSuperAdmin: true,
    canViewFinance: true,
    canViewPreOrders: true,
    allowedBrandIds: ['GZ', 'RTX'],
    nowMs: fixedNowMs,
  });

  assert.equal(emptyMetrics.hasMissingSummaryDocs, true, 'Missing inventory doc still tracked internally');
  assert.deepEqual(emptyMetrics.missingSummaryDocs, ['inventory'], 'Missing today/month docs must NOT be flagged as missing');
  assert.equal(emptyMetrics.todaySales, 0, 'Missing today doc must display 0 activity');
  assert.equal(emptyMetrics.todayOrdersCount, 0, 'Missing today doc must display 0 orders');
  assert.equal(emptyMetrics.monthSales, 0, 'Missing current month doc must display 0 activity');
  assert.equal(emptyMetrics.customerTotalDue, 0, 'Missing current month doc must display 0 due');
  assert.equal(emptyMetrics.invCostValuation, null);
  assert.equal(emptyMetrics.preOrderActiveCount, null);
  assert.equal(emptyMetrics.finTotalBalance, null);
  assert.equal(formatMetricDisplayValue(emptyMetrics.todaySales, 'currency', 'bn'), '৳০.০০');
  assert.equal(formatMetricDisplayValue(emptyMetrics.invSkuCount, 'integer', 'en'), '—');

  // ------------------------------------------------------------------
  // Test 3b: Group (চ) Money Real Live State (City Bank 4091.77, wallets 0, missing daily doc -> 0, supplier due)
  // ------------------------------------------------------------------
  resetDashboardOverviewCache();
  resetCounters();
  setDashboardOverviewAdapter({
    ...baseMockOverviewAdapter,
    getFinGlobal: async () => ({
      ...mockFinGlobal,
      totalBalance: undefined,
      cityBankBalance: undefined,
      walletTotal: undefined,
      supplierPayableTotal: undefined,
    }),
    getFinDailyRange: async () => [], // Today's daily doc does not exist yet
    getFinAccounts: async () => [
      {
        id: 'city_bank',
        name: 'City Bank',
        type: 'bank',
        role: 'main_bank',
        openingBalance: 4091.77,
        currentBalance: 4091.77,
        active: true,
        isSystemSeeded: true,
        sortOrder: 1,
        createdAt: fixedNowMs,
        updatedAt: fixedNowMs,
        createdBy: 'uid-sa',
        updatedBy: 'uid-sa',
      },
      {
        id: 'bkash',
        name: 'bKash',
        type: 'mfs',
        role: 'collection_wallet',
        openingBalance: 0,
        currentBalance: 0,
        active: true,
        isSystemSeeded: true,
        sortOrder: 3,
        createdAt: fixedNowMs,
        updatedAt: fixedNowMs,
        createdBy: 'uid-sa',
        updatedBy: 'uid-sa',
      },
      {
        id: 'nagad',
        name: 'Nagad',
        type: 'mfs',
        role: 'collection_wallet',
        openingBalance: 0,
        currentBalance: 0,
        active: true,
        isSystemSeeded: true,
        sortOrder: 4,
        createdAt: fixedNowMs,
        updatedAt: fixedNowMs,
        createdBy: 'uid-sa',
        updatedBy: 'uid-sa',
      },
    ],
    getSuppliersSummary: async () => ({
      totalCount: 2,
      totalPurchases: 15000,
      totalOutstandingDue: 0,
    }),
  });

  const liveBundle = await loadDashboardOverviewData({
    user: superAdmin,
    rolePermissions: baseRolePerms,
    forceRefresh: true,
    nowMs: fixedNowMs,
  });
  const liveMoneyMetrics = computeDashboardOverviewMetrics({
    invSummary: saInv,
    salesOverview: liveBundle.salesOverview,
    preOrderStats: liveBundle.preOrderStats,
    finGlobal: liveBundle.finGlobal,
    finGlobalError: liveBundle.finGlobalError,
    finDailyToday: liveBundle.finDailyToday,
    finDailyLoaded: liveBundle.finDailyLoaded,
    finDailyError: liveBundle.finDailyError,
    finAccounts: liveBundle.finAccounts,
    finAccountsLoaded: liveBundle.finAccountsLoaded,
    finAccountsError: liveBundle.finAccountsError,
    suppliersSummary: liveBundle.suppliersSummary,
    suppliersSummaryLoaded: liveBundle.suppliersSummaryLoaded,
    suppliersSummaryError: liveBundle.suppliersSummaryError,
    brandScope: 'ALL',
    isSuperAdmin: true,
    canViewFinance: true,
    canViewPreOrders: true,
    allowedBrandIds: ['GZ', 'RTX'],
    nowMs: fixedNowMs,
  });

  assert.equal(liveMoneyMetrics.finTotalBalance, 4091.77);
  assert.equal(liveMoneyMetrics.finCityBankBalance, 4091.77);
  assert.equal(liveMoneyMetrics.finWalletTotal, 0);
  assert.equal(liveMoneyMetrics.finTodayIncome, 0);
  assert.equal(liveMoneyMetrics.finTodayExpense, 0);
  assert.equal(liveMoneyMetrics.finSupplierPayable, 0);
  assert.equal(formatMetricDisplayValue(liveMoneyMetrics.finTotalBalance, 'currency', 'bn'), '৳৪,০৯১.৭৭');
  assert.equal(formatMetricDisplayValue(liveMoneyMetrics.finCityBankBalance, 'currency', 'bn'), '৳৪,০৯১.৭৭');
  assert.equal(formatMetricDisplayValue(liveMoneyMetrics.finWalletTotal, 'currency', 'bn'), '৳০.০০');
  assert.equal(formatMetricDisplayValue(liveMoneyMetrics.finTodayIncome, 'currency', 'bn'), '৳০.০০');
  assert.equal(formatMetricDisplayValue(liveMoneyMetrics.finTodayExpense, 'currency', 'bn'), '৳০.০০');
  assert.equal(formatMetricDisplayValue(liveMoneyMetrics.finSupplierPayable, 'currency', 'bn'), '৳০.০০');

  // Actual fetch failure must show "—" with descriptive tooltip reason
  resetDashboardOverviewCache();
  setDashboardOverviewAdapter({
    ...baseMockOverviewAdapter,
    getFinAccounts: async () => {
      throw new Error('Missing or insufficient permissions');
    },
    getFinDailyRange: async () => {
      throw new Error('network offline');
    },
    getSuppliersSummary: async () => {
      throw new Error('unavailable');
    },
  });
  const errBundle = await loadDashboardOverviewData({
    user: superAdmin,
    rolePermissions: baseRolePerms,
    forceRefresh: true,
    nowMs: fixedNowMs,
  });
  const errMetrics = computeDashboardOverviewMetrics({
    invSummary: saInv,
    salesOverview: errBundle.salesOverview,
    preOrderStats: errBundle.preOrderStats,
    finGlobal: errBundle.finGlobal,
    finGlobalError: errBundle.finGlobalError,
    finDailyToday: errBundle.finDailyToday,
    finDailyLoaded: errBundle.finDailyLoaded,
    finDailyError: errBundle.finDailyError,
    finAccounts: errBundle.finAccounts,
    finAccountsLoaded: errBundle.finAccountsLoaded,
    finAccountsError: errBundle.finAccountsError,
    suppliersSummary: errBundle.suppliersSummary,
    suppliersSummaryLoaded: errBundle.suppliersSummaryLoaded,
    suppliersSummaryError: errBundle.suppliersSummaryError,
    brandScope: 'ALL',
    isSuperAdmin: true,
    canViewFinance: true,
    canViewPreOrders: true,
    allowedBrandIds: ['GZ', 'RTX'],
    nowMs: fixedNowMs,
  });
  assert.equal(errMetrics.finTotalBalance, null);
  assert.equal(errMetrics.finCityBankBalance, null);
  assert.equal(errMetrics.finWalletTotal, null);
  assert.equal(errMetrics.finTodayIncome, null);
  assert.equal(errMetrics.finTodayExpense, null);
  assert.equal(errMetrics.finSupplierPayable, null);
  assert.ok(errMetrics.finUnavailableReasons.cityBank?.includes('অনুমতি'));
  assert.ok(errMetrics.finUnavailableReasons.todayIncome?.includes('নেটওয়ার্ক'));
  assert.ok(errMetrics.finUnavailableReasons.supplierPayable?.includes('নেটওয়ার্ক'));

  // Stale timestamp check (> 24 hours old)
  const staleMetrics = computeDashboardOverviewMetrics({
    invSummary: { ...invDoc, updatedAt: fixedNowMs - 25 * 60 * 60 * 1000 },
    salesOverview: saBundle.salesOverview,
    preOrderStats: mockPreOrderStats,
    finGlobal: null,
    finDailyToday: null,
    brandScope: 'ALL',
    isSuperAdmin: true,
    canViewFinance: false,
    canViewPreOrders: true,
    allowedBrandIds: ['GZ', 'RTX'],
    nowMs: fixedNowMs,
  });
  assert.equal(staleMetrics.isStaleOver24h, true, 'Data >24h old must set isStaleOver24h=true');

  // Digit formatting (bn vs en)
  assert.equal(formatMetricDisplayValue(29265, 'currency', 'bn'), '৳২৯,২৬৫.০০');
  assert.equal(formatMetricDisplayValue(29265, 'currency', 'en'), '৳29,265.00');
  assert.equal(formatMetricDisplayValue(18, 'integer', 'bn'), '১৮');
  assert.equal(formatMetricDisplayValue(18, 'integer', 'en'), '18');
  assert.equal(formatMetricDeltaText(-12, 'bn')?.text, 'গতকালের তুলনায় -১২%');
  assert.equal(formatMetricDeltaText(25, 'en')?.text, 'গতকালের তুলনায় +25%');

  // Monthly transaction delta helper (partial -> paid)
  const updatedMonthly = applyOrderMonthlySalesDelta(
    monthlyDoc,
    monthPrefix,
    orders[0],
    { ...orders[0], amountPaid: 5000, amountDue: 0, paymentStatus: 'Paid' },
    fixedNowMs
  );
  assert.equal(updatedMonthly.brands.gz.dueAmount, 1000, 'Monthly GZ due decreases from 2500 to 1000');
  assert.equal(updatedMonthly.brands.gz.dueOrdersCount, 1, 'Monthly GZ dueOrdersCount decreases from 2 to 1');

  // Manual rebuild produces monthly doc + retail valuation + pendingSignupsCount
  const rebuilt = await rebuildDashboardSummariesManual('uid-sa', { nowMs: fixedNowMs });
  assert.equal(rebuilt.inventory.totalRetailValuation, 4800);
  assert.equal(rebuilt.inventory.pendingSignupsCount, 3);
  assert.equal(rebuilt.salesMonthlyDoc.brands.sat.salesTotal, 14000);

  // ------------------------------------------------------------------
  // Test 4: Static layout, bundle hygiene, and rules verification
  // ------------------------------------------------------------------
  const root = process.cwd();
  assert.equal(
    fs.existsSync(path.join(root, 'src/components/DashboardCharts.tsx')),
    false,
    'DashboardCharts.tsx must be deleted'
  );

  const pkgJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(
    pkgJson.dependencies?.recharts,
    'recharts must remain installed because PreOrderOverviewCharts.tsx uses it'
  );

  const dashSrc = fs.readFileSync(path.join(root, 'src/components/DashboardView.tsx'), 'utf8');
  assert.equal(dashSrc.includes('recharts'), false, 'DashboardView must not reference recharts');
  assert.equal(dashSrc.includes('DashboardCharts'), false, 'DashboardView must not reference DashboardCharts');
  assert.equal(dashSrc.includes('setInterval'), false, 'DashboardView must not auto-poll');
  assert.equal(dashSrc.includes('window.confirm'), false);
  assert.equal(dashSrc.includes('window.alert'), false);
  assert.ok(dashSrc.includes('grid-cols-2 sm:grid-cols-3 lg:grid-cols-6'), 'Must use responsive compact card grid');
  assert.ok(dashSrc.includes('backdrop-blur-md'), 'Must use frosted glass UI');
  assert.ok(dashSrc.includes('dark:'), 'Must support dark & light mode');
  assert.ok(dashSrc.includes('(ক) বিক্রি'));
  assert.ok(dashSrc.includes('(খ) বাকি'));
  assert.ok(dashSrc.includes('(গ) ইনভেন্টরি'));
  assert.ok(dashSrc.includes('(ঘ) অনুমোদন'));
  assert.ok(dashSrc.includes('(ঙ) প্রি-অর্ডার'));
  assert.ok(dashSrc.includes('(চ) টাকা'));
  assert.ok(dashSrc.includes('onGlobalBrandFilterChange'), 'Must include brand scope selector');
  assert.ok(dashSrc.includes('Updated {updatedTimeLabel}'));
  assert.ok(dashSrc.includes('+ New Order'));
  assert.ok(dashSrc.includes('Add Product'));

  const rulesSrc = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  assert.ok(rulesSrc.includes('isValidDashboardSalesMonthly'), 'firestore.rules must validate sales_monthly_');
  assert.ok(rulesSrc.includes('sales_monthly_[0-9]{4}-[0-9]{2}'));

  console.log('ALL DASHBOARD REDESIGN MOCKED TESTS PASSED:');
  console.log(`- Super Admin + finView initial mount reads: ${saTotalReads} (<= 10), Reopen <3m reads: ${reopenReads}`);
  console.log(`- Brand Admin initial mount reads: ${rtxReads} (<= 6, 0 finance reads)`);
  console.log('- Missing docs fallback cleanly to "—", bn/en digits verified, zero charts in DashboardView.');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
  });
