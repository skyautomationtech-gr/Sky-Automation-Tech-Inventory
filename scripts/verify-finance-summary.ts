import assert from 'node:assert/strict';
import type {
  AccountingAllocationSettings,
  AccountingBaselineSettings,
  AccountingPosting,
  CashTransaction,
  CompanyLoss,
  CompanyPurchase,
  Expense,
  Income,
  InvestmentEntry,
  Order,
  OtherReceivable,
  PaymentPlatformLedger,
  PreOrder,
  PreOrderSupplierPayment,
  Product,
  RolePermissionsMap,
  StockLog,
  SubBrand,
  Supplier,
  UserProfile,
} from '../src/types';
import {
  formatDhakaRangeLabel,
  getDhakaDayEndMs,
  getDhakaDayStartMs,
  getDhakaIsoDate,
  getDhakaWeekRange,
} from '../src/utils/dhakaDate';
import {
  buildFinanceDailyRecordsFromRaw,
  computeCashPositionSummary,
  computeInventoryNowSummary,
  computePreOrderSourcingSummary,
  rollupFinanceDailyPeriod,
  verifyMonthMetricsAgainstRawAndReports,
} from '../src/utils/financeSummaryCalc';
import { computeConsolidatedOverviewBaseline } from '../src/utils/brandAccounting';
import { DEFAULT_ROLE_PERMISSIONS, hasPermission } from '../src/preOrders/constants';

const sellingBrands: SubBrand[] = [
  {
    id: 'GZ',
    name: 'GadgetZu',
    shortCode: 'GZ',
    invoicePrefix: 'GZ-INV',
    accentColor: '#0d9488',
    active: true,
    isSellingBrand: true,
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 'RTX',
    name: 'RTX Gadget',
    shortCode: 'RTX',
    invoicePrefix: 'RTX-INV',
    accentColor: '#2563eb',
    active: true,
    isSellingBrand: true,
    createdAt: 1,
    updatedAt: 1,
  },
];

// 1. Asia/Dhaka Boundary & Week Start Test (23:59 vs 00:01 Asia/Dhaka = UTC+6)
{
  const nov15_2359_dhaka = Date.parse('2026-11-15T23:59:00+06:00');
  const nov16_0001_dhaka = Date.parse('2026-11-16T00:01:00+06:00');
  assert.equal(getDhakaIsoDate(nov15_2359_dhaka), '2026-11-15');
  assert.equal(getDhakaIsoDate(nov16_0001_dhaka), '2026-11-16');
  assert.ok(nov15_2359_dhaka <= getDhakaDayEndMs('2026-11-15'));
  assert.ok(nov16_0001_dhaka >= getDhakaDayStartMs('2026-11-16'));

  // Sunday 2026-11-15 with Saturday start (6) -> Saturday 2026-11-14 .. Friday 2026-11-20
  const sunDhaka = new Date('2026-11-15T12:00:00+06:00');
  const satWeek = getDhakaWeekRange(sunDhaka, 6);
  assert.equal(satWeek.startIso, '2026-11-14');
  assert.equal(satWeek.endIso, '2026-11-20');

  // Same date with Monday start (1) -> Monday 2026-11-09 .. Sunday 2026-11-15
  const monWeek = getDhakaWeekRange(sunDhaka, 1);
  assert.equal(monWeek.startIso, '2026-11-09');
  assert.equal(monWeek.endIso, '2026-11-15');
  assert.equal(formatDhakaRangeLabel('2026-11-01', '2026-11-30'), '01 Nov 2026 - 30 Nov 2026');
}

// 2. Empty-state safety (no NaN / Infinity)
{
  const emptyRollup = rollupFinanceDailyPeriod({
    records: [],
    startIso: '2026-11-01',
    endIso: '2026-11-30',
    brandFilter: 'ALL',
    sellingBrands,
  });
  Object.entries(emptyRollup).forEach(([k, v]) => {
    if (typeof v === 'number') {
      assert.ok(Number.isFinite(v), `Empty rollup ${k} must be finite`);
      assert.equal(v, 0, `Empty rollup ${k} must be 0`);
    }
  });
  const emptyInv = computeInventoryNowSummary({ products: [], brandFilter: 'ALL', sellingBrands });
  assert.equal(emptyInv.totalCostValue, 0);
  assert.equal(emptyInv.totalQty, 0);
}

// 3. Full Mathematical Reconciliation (Summary == Raw == Reports == Overview Cash)
{
  const nov10Ms = Date.parse('2026-11-10T14:00:00+06:00');
  const nov15_2359_ms = Date.parse('2026-11-15T23:59:00+06:00');
  const nov16_0001_ms = Date.parse('2026-11-16T00:01:00+06:00');

  const products: Product[] = [
    {
      id: 'p1',
      name: 'Smart Watch Pro',
      sku: 'SWP-1',
      category: 'Wearables',
      subBrand: 'GZ',
      costPrice: 1000,
      sellingPrice: 1600,
      status: 'approved',
      archived: false,
      totalStock: 10,
      reservedQty: 2,
      variants: [
        { id: 'v1', color: 'Black', model: '44mm', costPrice: 1000, sellingPrice: 1600, stock: 10, reservedQty: 2 },
      ],
      createdAt: nov10Ms,
    } as unknown as Product,
    {
      id: 'p2',
      name: 'RTX Earbuds',
      sku: 'RTXE-1',
      category: 'Audio',
      subBrand: 'RTX',
      costPrice: 500,
      sellingPrice: 900,
      status: 'approved',
      archived: false,
      totalStock: 20,
      variants: [
        { id: 'v2', color: 'White', model: 'Std', costPrice: 500, sellingPrice: 900, stock: 20, reservedQty: 0 },
      ],
      createdAt: nov10Ms,
    } as unknown as Product,
    {
      id: 'p_arch',
      name: 'Archived Item',
      sku: 'ARC-1',
      category: 'Audio',
      subBrand: 'GZ',
      costPrice: 5000,
      sellingPrice: 7000,
      status: 'approved',
      archived: true,
      totalStock: 5,
      variants: [{ id: 'va', color: 'Black', model: 'Std', costPrice: 5000, sellingPrice: 7000, stock: 5 }],
      createdAt: nov10Ms,
    } as unknown as Product,
    {
      id: 'p_pend',
      name: 'Pending Item',
      sku: 'PND-1',
      category: 'Audio',
      subBrand: 'GZ',
      costPrice: 4000,
      sellingPrice: 6000,
      status: 'pending_review',
      archived: false,
      totalStock: 3,
      variants: [{ id: 'vp', color: 'Black', model: 'Std', costPrice: 4000, sellingPrice: 6000, stock: 3 }],
      createdAt: nov10Ms,
    } as unknown as Product,
  ];

  // Inventory Now check: excludes p_arch and p_pend; 10*1000 + 20*500 = 20,000 cost
  const invAll = computeInventoryNowSummary({ products, brandFilter: 'ALL', sellingBrands });
  assert.equal(invAll.totalCostValue, 20000);
  assert.equal(invAll.totalSellingValue, 10 * 1600 + 20 * 900);
  assert.equal(invAll.totalQty, 30);
  assert.equal(invAll.reservedQty, 2);
  assert.equal(invAll.availableQty, 28);
  assert.equal(invAll.excludedArchivedCount, 1);
  assert.equal(invAll.excludedPendingOrRejectedCount, 1);

  const orders: Order[] = [
    // GZ order with discount & delivery charge
    {
      id: 'ord1',
      customerName: 'A',
      customerPhone: '017',
      subBrand: 'GZ',
      items: [{ productId: 'p1', variantId: 'v1', productName: 'Smart Watch Pro', qty: 2, unitPrice: 1600, total: 3200 }],
      discountAmount: 200,
      shippingCharge: 100,
      totalAmount: 3100, // 3200 - 200 + 100
      amountPaid: 2000,
      amountDue: 1100,
      status: 'Delivered',
      paymentMethod: 'Cash',
      paymentStatus: 'Partial',
      createdAt: nov15_2359_ms,
      createdBy: 'u1',
    } as unknown as Order,
    // RTX order on next Dhaka day (00:01) that sells at a loss (cogs 1000 > totalAmount 800)
    {
      id: 'ord2',
      customerName: 'B',
      customerPhone: '018',
      subBrand: 'RTX',
      items: [{ productId: 'p2', variantId: 'v2', productName: 'RTX Earbuds', qty: 2, unitPrice: 400, total: 800 }],
      discountAmount: 0,
      shippingCharge: 0,
      totalAmount: 800,
      amountPaid: 800,
      amountDue: 0,
      status: 'Delivered',
      paymentMethod: 'Cash',
      paymentStatus: 'Paid',
      createdAt: nov16_0001_ms,
      createdBy: 'u1',
    } as unknown as Order,
    // Cancelled order (must be excluded from sales & COGS)
    {
      id: 'ord_cancel',
      customerName: 'C',
      customerPhone: '019',
      subBrand: 'GZ',
      items: [{ productId: 'p1', variantId: 'v1', productName: 'Smart Watch Pro', qty: 5, unitPrice: 1600, total: 8000 }],
      totalAmount: 8000,
      amountPaid: 0,
      amountDue: 0,
      status: 'Returned/Cancelled',
      paymentMethod: 'Cash',
      paymentStatus: 'Due',
      createdAt: nov16_0001_ms,
      createdBy: 'u1',
    } as unknown as Order,
  ];

  const stockLogs: StockLog[] = [
    {
      id: 'sl1',
      productId: 'p1',
      productName: 'Smart Watch Pro',
      type: 'in',
      qty: 5,
      purchasePrice: 1000,
      subBrand: 'GZ',
      timestamp: nov10Ms,
      userId: 'u1',
      userName: 'Admin',
    } as unknown as StockLog,
  ];

  const companyPurchases: CompanyPurchase[] = [
    {
      id: 'cp1',
      title: 'Thermal Label Printer',
      itemName: 'Thermal Label Printer',
      category: 'Equipment',
      amount: 4500,
      paidVia: 'Cash',
      date: '2026-11-12',
      subBrand: 'GZ',
      createdAt: nov10Ms,
    } as unknown as CompanyPurchase,
  ];

  const expenses: Expense[] = [
    {
      id: 'ex1',
      category: 'Marketing',
      amount: 300,
      date: '2026-11-15',
      subBrand: 'GZ',
      createdAt: nov15_2359_ms,
    } as unknown as Expense,
    // Shared HQ rent
    {
      id: 'ex2',
      category: 'Rent',
      amount: 1000,
      date: '2026-11-16',
      subBrand: 'parent/shared',
      createdAt: nov16_0001_ms,
    } as unknown as Expense,
  ];

  const incomes: Income[] = [
    // Manual other income
    {
      id: 'inc1',
      category: 'Commission',
      source: 'manual',
      amount: 250,
      date: '2026-11-15',
      subBrand: 'RTX',
      createdAt: nov15_2359_ms,
    } as unknown as Income,
    // Auto order_sale income (must NOT double count!)
    {
      id: 'inc_order',
      category: 'Sales',
      source: 'order_sale',
      orderId: 'ord1',
      amount: 2000,
      date: '2026-11-15',
      subBrand: 'GZ',
      createdAt: nov15_2359_ms,
    } as unknown as Income,
  ];

  const companyLosses: CompanyLoss[] = [
    {
      id: 'loss1',
      title: 'Damaged Stock',
      reason: 'Damaged Stock',
      type: 'Damaged Stock',
      amount: 150,
      date: '2026-11-16',
      subBrand: 'GZ',
      createdAt: nov16_0001_ms,
    } as unknown as CompanyLoss,
  ];

  const poPostings: AccountingPosting[] = [
    // Capitalized Pre-Order shipping (stored in accountingPostings, NOT in P&L expenses)
    {
      id: 'post_ship',
      preOrderId: 'po1',
      preOrderNumber: 'PO-0001',
      subBrand: 'GZ',
      type: 'shipping_expense',
      direction: 'debit',
      cashDelta: -1500,
      customerAdvanceDelta: 0,
      inventoryInTransitDelta: 1500,
      inventoryStockDelta: 0,
      salesIncomeDelta: 0,
      cogsDelta: 0,
      profitDelta: 0,
      otherIncomeDelta: 0,
      receivableDelta: 0,
      lossDelta: 0,
      timestamp: nov15_2359_ms,
    } as unknown as AccountingPosting,
    // Duplicate loss posting mirrored from companyLosses (must NOT double count)
    {
      id: 'post_loss',
      preOrderId: 'po1',
      preOrderNumber: 'PO-0001',
      subBrand: 'GZ',
      type: 'inventory_damaged_loss',
      direction: 'debit',
      cashDelta: 0,
      customerAdvanceDelta: 0,
      inventoryInTransitDelta: -150,
      inventoryStockDelta: 0,
      salesIncomeDelta: 0,
      cogsDelta: 0,
      profitDelta: -150,
      otherIncomeDelta: 0,
      receivableDelta: 0,
      lossDelta: 150,
      timestamp: nov16_0001_ms,
    } as unknown as AccountingPosting,
    {
      id: 'post_adv',
      preOrderId: 'po1',
      preOrderNumber: 'PO-0001',
      subBrand: 'GZ',
      type: 'customer_advance_received',
      direction: 'credit',
      cashDelta: 1200,
      customerAdvanceDelta: 1200,
      inventoryInTransitDelta: 0,
      inventoryStockDelta: 0,
      salesIncomeDelta: 0,
      cogsDelta: 0,
      profitDelta: 0,
      otherIncomeDelta: 0,
      receivableDelta: 0,
      lossDelta: 0,
      timestamp: nov10Ms,
    } as unknown as AccountingPosting,
    {
      id: 'post_ret',
      preOrderId: 'po2',
      preOrderNumber: 'PO-0002',
      subBrand: 'GZ',
      type: 'cancellation_retained_income',
      direction: 'credit',
      cashDelta: 0,
      customerAdvanceDelta: -200,
      inventoryInTransitDelta: 0,
      inventoryStockDelta: 0,
      salesIncomeDelta: 0,
      cogsDelta: 0,
      profitDelta: 200,
      otherIncomeDelta: 200,
      receivableDelta: 0,
      lossDelta: 0,
      timestamp: nov16_0001_ms,
    } as unknown as AccountingPosting,
  ];

  const preOrders: PreOrder[] = [
    {
      id: 'po1',
      preOrderNumber: 'PO-0001',
      subBrand: 'GZ',
      customerName: 'K',
      customerPhone: '017',
      items: [{ itemId: 'i1', productName: 'Drone', qty: 3, receivedQty: 1, damagedQty: 0, sellingUnitPrice: 2000, lineTotal: 6000 }],
      itemCount: 1,
      totalQty: 3,
      qty: 3,
      sellingUnitPrice: 2000,
      subtotal: 6000,
      deliveryCharge: 0,
      discount: 0,
      totalAmount: 6000,
      advancePaid: 1200,
      pendingAmount: 0,
      refundedAmount: 0,
      dueAmount: 4800,
      status: 'Purchased',
      estimatedDeliveryDate: '2026-11-28',
      createdAt: nov10Ms,
      updatedAt: nov10Ms,
      createdBy: 'u1',
      createdByName: 'Admin',
    } as unknown as PreOrder,
  ];

  const supplierPayments: any[] = [];
  const preOrderSupplierPayments: PreOrderSupplierPayment[] = [];
  const cashTransactions: CashTransaction[] = [];
  const investments: InvestmentEntry[] = [
    { id: 'inv1', amount: 50000, date: '2026-11-01', note: 'Capital', createdAt: nov10Ms } as unknown as InvestmentEntry,
  ];
  const paymentPlatforms: PaymentPlatformLedger[] = [];
  const otherReceivables: OtherReceivable[] = [];
  const suppliers: Supplier[] = [];
  const baseline: AccountingBaselineSettings = {
    baselineCash: 10000,
    baselineInvestment: 20000,
    cutoffDate: '2026-10-31',
    cutoffTimestamp: Date.parse('2026-10-31T23:59:59+06:00'),
    updatedAt: nov10Ms,
  };
  const allocationSettings: AccountingAllocationSettings = {
    defaultRule: { basis: 'equal' },
    categoryRules: {},
    monthlySnapshots: {},
    updatedAt: nov10Ms,
  };

  const dailyMap = buildFinanceDailyRecordsFromRaw({
    orders,
    preOrders,
    products,
    expenses,
    incomes,
    stockLogs,
    companyPurchases,
    companyLosses,
    supplierPayments,
    preOrderSupplierPayments,
    poPostings,
    cashTransactions,
    sellingBrands,
    nowMs: Date.now(),
  });
  const dailyRecords = Array.from(dailyMap.values());

  // Verify daily boundary separation: ord1 on 2026-11-15 vs ord2 on 2026-11-16
  assert.equal(dailyMap.get('2026-11-15_GZ')?.salesRevenue, 3100);
  assert.equal(dailyMap.get('2026-11-16_RTX')?.salesRevenue, 800);
  assert.equal(dailyMap.get('2026-11-16_RTX')?.lossMakingOrdersCount, 1);
  assert.equal(dailyMap.get('2026-11-16_RTX')?.lossMakingOrdersAmount, 200); // 1000 COGS - 800 rev

  // Verify Stock-In purchases and Fixed Asset Purchases are strictly separated
  const cons = rollupFinanceDailyPeriod({
    records: dailyRecords,
    startIso: '2026-11-01',
    endIso: '2026-11-30',
    brandFilter: 'ALL',
    sellingBrands,
    allocationSettings,
  });
  assert.equal(cons.salesRevenue, 3900); // 3100 + 800
  assert.equal(cons.cogs, 3000); // (2 * 1000) + (2 * 500)
  assert.equal(cons.grossProfit, 900);
  assert.equal(cons.expensesTotal, 1300); // 300 + 1000 (capitalized PO shipping stays in transit)
  assert.equal(cons.stockInPurchasesTotal, 5000); // 5 * 1000
  assert.equal(cons.fixedAssetPurchasesTotal, 4500);
  assert.equal(cons.lossesTotal, 150); // companyLosses only, no double-count of post_loss
  assert.equal(cons.manualIncome, 250); // inc1 only, no double-count of inc_order
  assert.equal(cons.preOrderOtherIncome, 200);
  // Net Profit = Gross (900) + OtherIncome (250 + 200) - Expenses (1300) - Losses (150) = -100
  assert.equal(cons.netProfit, -100);

  // Verify brand additivity: GZ + RTX == Consolidated (equal allocation splits 1000 shared rent 500/500)
  const gz = rollupFinanceDailyPeriod({
    records: dailyRecords,
    startIso: '2026-11-01',
    endIso: '2026-11-30',
    brandFilter: 'GZ',
    sellingBrands,
    allocationSettings,
  });
  const rtx = rollupFinanceDailyPeriod({
    records: dailyRecords,
    startIso: '2026-11-01',
    endIso: '2026-11-30',
    brandFilter: 'RTX',
    sellingBrands,
    allocationSettings,
  });
  assert.equal(gz.salesRevenue + rtx.salesRevenue, cons.salesRevenue);
  assert.equal(gz.cogs + rtx.cogs, cons.cogs);
  assert.equal(gz.grossProfit + rtx.grossProfit, cons.grossProfit);
  assert.equal(
    gz.expensesTotal + gz.allocatedSharedExpenses + rtx.expensesTotal + rtx.allocatedSharedExpenses,
    cons.expensesTotal
  );
  assert.equal(gz.netProfit + rtx.netProfit, cons.netProfit);

  // Verify against Reports + AccountingOverview baseline
  const cashSummary = computeCashPositionSummary({
    baseline,
    cashTxns: cashTransactions,
    investments,
    expenses,
    purchases: companyPurchases,
    orders,
    preOrders,
    poPostings,
    paymentPlatforms,
    otherReceivables,
    suppliers,
    brandFilter: 'ALL',
    sellingBrands,
  });
  const overviewRef = computeConsolidatedOverviewBaseline({
    baseline,
    cashTxns: cashTransactions,
    investments,
    expenses,
    purchases: companyPurchases,
    orders,
    poPostings,
  });
  assert.equal(cashSummary.totalCashInHand, overviewRef.totalCashInHand);
  assert.equal(cashSummary.ownCashInHand, overviewRef.ownCashInHand);

  const verifyRes = verifyMonthMetricsAgainstRawAndReports({
    monthStartIso: '2026-11-01',
    monthEndIso: '2026-11-30',
    displayedSummaries: dailyRecords,
    orders,
    preOrders,
    products,
    expenses,
    incomes,
    stockLogs,
    companyPurchases,
    companyLosses,
    supplierPayments,
    preOrderSupplierPayments,
    poPostings,
    cashTransactions,
    investments,
    baseline,
    sellingBrands,
    allocationSettings,
    cashPositionActual: cashSummary,
    openingSnapshot: null,
    periodStartIso: '2026-11-01',
    periodEndIso: '2026-11-30',
    periodInflows: cons.cashInflow,
    periodOutflows: cons.cashOutflow,
  });
  assert.equal(verifyRes.allOk, true, 'All monthly verification rows must be OK');
  assert.equal(verifyRes.overviewCashMatch.status, 'OK', 'Overview cash must match exactly');
  assert.equal(verifyRes.cashIdentity.available, false);

  // Verify Pre-Order sourcing
  const poSourcing = computePreOrderSourcingSummary({
    preOrders,
    poPostings,
    supplierPayments: preOrderSupplierPayments,
    startMs: getDhakaDayStartMs('2026-11-01'),
    endMs: getDhakaDayEndMs('2026-11-30'),
    brandFilter: 'ALL',
    sellingBrands,
  });
  assert.equal(poSourcing.openPreOrdersCount, 1);
  assert.equal(poSourcing.qtyStillToArrive, 2); // 3 - 1
  assert.equal(poSourcing.goodsInTransitValue, 1350); // 1500 shipping capitalized - 150 damaged
  assert.equal(poSourcing.customerAdvancesHeld, 1000); // 1200 advance - 200 cancellation retained
  assert.equal(poSourcing.customerDueOnPreOrders, 4800);
}

// 4. Strict RBAC Permissions Check (Staff & Manager NEVER allowed even if overrides set)
{
  const perms: RolePermissionsMap = {
    ...DEFAULT_ROLE_PERMISSIONS,
    admin: { ...DEFAULT_ROLE_PERMISSIONS.admin, viewFinanceSummary: true },
    staff: { ...DEFAULT_ROLE_PERMISSIONS.staff, viewFinanceSummary: true },
    manager: { ...DEFAULT_ROLE_PERMISSIONS.manager, viewFinanceSummary: true },
  };
  const staffUser = {
    id: 'u_staff',
    role: 'staff',
    permissionOverrides: { viewFinanceSummary: true },
  } as unknown as UserProfile;
  const managerUser = {
    id: 'u_mgr',
    role: 'manager',
    permissionOverrides: { viewFinanceSummary: true },
  } as unknown as UserProfile;
  const adminAllowed = {
    id: 'u_adm1',
    role: 'admin',
  } as unknown as UserProfile;
  const adminDenied = {
    id: 'u_adm2',
    role: 'admin',
    permissionOverrides: { viewFinanceSummary: false },
  } as unknown as UserProfile;
  const superAdmin = {
    id: 'u_sa',
    role: 'superadmin',
  } as unknown as UserProfile;

  assert.equal(hasPermission(staffUser, perms, 'viewFinanceSummary'), false);
  assert.equal(hasPermission(managerUser, perms, 'viewFinanceSummary'), false);
  assert.equal(hasPermission(adminAllowed, perms, 'viewFinanceSummary'), true);
  assert.equal(hasPermission(adminDenied, perms, 'viewFinanceSummary'), false);
  assert.equal(hasPermission(superAdmin, perms, 'viewFinanceSummary'), true);
}

console.log('ALL FINANCE SUMMARY VERIFICATION CHECKS PASSED!');
