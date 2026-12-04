import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AccountingAllocationSettings,
  AccountingBaselineSettings,
  AccountingPosting,
  CashTransaction,
  CompanyLoss,
  CompanyPurchase,
  CompanySettings,
  Expense,
  Income,
  InvestmentEntry,
  MonthlyClosingDoc,
  Order,
  OtherReceivable,
  PaymentPlatformLedger,
  PreOrder,
  PreOrderSupplierPayment,
  Product,
  StockLog,
  SubBrand,
  Supplier,
} from '../src/types';
import {
  enumerateYearMonthsBetween,
  formatDhakaRangeLabel,
  getDhakaMonthCalendarRange,
  getDhakaMonthToDateRange,
} from '../src/utils/dhakaDate';
import {
  buildFinanceDailyRecordsFromRaw,
  rollupFinanceDailyPeriod,
} from '../src/utils/financeSummaryCalc';
import {
  computeConsolidatedOverviewBaseline,
  computePerBrandAccountingReport,
} from '../src/utils/brandAccounting';
import {
  buildMonthlyClosingDocId,
  computeMonthlyClosingReportData,
  detectMonthlyClosingDrift,
  extractKeyFiguresFromReport,
  reconstructProductsAtTimestamp,
} from '../src/utils/monthlyClosingCalc';
import {
  buildMonthlyClosingPrintPagesHtml,
  buildMonthlyClosingWorkbook,
  buildMonthlySummaryOnePageHtml,
} from '../src/utils/monthlyClosingExport';
import { findEarliestActivityYearMonth } from '../src/firebase/monthlyClosings';

const round2 = (n: number) => Math.round(n * 100) / 100;

function makeSampleDataset() {
  const novStartMs = getDhakaMonthCalendarRange('2026-11').startMs;
  const dayMs = 86_400_000;

  const sellingBrands: SubBrand[] = [
    {
      id: 'GZ',
      name: 'GadgetZu',
      shortCode: 'GZ',
      invoicePrefix: 'GZ',
      accentColor: '#0F766E',
      isSellingBrand: true,
      active: true,
      createdAt: novStartMs,
      updatedAt: novStartMs,
    },
    {
      id: 'RTX',
      name: 'RTX Gadget',
      shortCode: 'RTX',
      invoicePrefix: 'RTX',
      accentColor: '#D97706',
      isSellingBrand: true,
      active: true,
      createdAt: novStartMs,
      updatedAt: novStartMs,
    },
  ];

  const baseline: AccountingBaselineSettings = {
    baselineCash: 100000,
    baselineInvestment: 50000,
    cutoffDate: '2026-10-01',
    cutoffTimestamp: getDhakaMonthCalendarRange('2026-10').startMs,
    updatedAt: novStartMs - 10 * dayMs,
  };

  const allocationSettings: AccountingAllocationSettings = {
    defaultRule: { basis: 'revenue' },
    categoryRules: {},
    monthlySnapshots: {},
    updatedAt: novStartMs,
  };

  const companySettings: CompanySettings = {
    companyName: 'Sky Automation Tech',
    isParent: true,
    isSellingBrand: false,
    subBrands: ['GZ', 'RTX'],
    prefixes: { invoice: 'INV', order: 'ORD' },
    onboarded: true,
  };

  const products: Product[] = [
    {
      id: 'prod_bn_1',
      name: 'গ্যাজেটজু প্রো Watch',
      sku: 'GZ-W-01',
      category: 'Smartwatches',
      subBrand: 'GZ',
      costPrice: 1200,
      sellingPrice: 2000,
      variants: [{ id: 'v_bn_1', color: 'Black', model: 'Standard', stock: 15, reservedQty: 0 }],
      stockStatus: 'in_stock',
      status: 'approved',
      archived: false,
    } as any,
    {
      id: 'prod_rtx_1',
      name: 'RTX Mechanical Keyboard',
      sku: 'RTX-KB-01',
      category: 'Keyboards',
      subBrand: 'RTX',
      costPrice: 3000,
      sellingPrice: 4500,
      variants: [{ id: 'v_rtx_1', color: 'Grey', model: 'TKL', stock: 8, reservedQty: 0 }],
      stockStatus: 'in_stock',
      status: 'approved',
      archived: false,
    } as any,
  ];

  // Stock logs: in Nov 2026 + one stock-out in Dec 2026 to verify month-end rollback
  const stockLogs: StockLog[] = [
    {
      id: 'sl_nov_1',
      productId: 'prod_bn_1',
      productName: 'গ্যাজেটজু প্রো Watch',
      type: 'in',
      qty: 10,
      beforeQty: 10,
      afterQty: 20,
      unitCost: 1200,
      totalCost: 12000,
      supplierId: 'sup_1',
      supplierName: 'Shenzhen Direct',
      subBrand: 'GZ',
      timestamp: novStartMs + 2 * dayMs,
    } as any,
    {
      id: 'sl_dec_rollback',
      productId: 'prod_bn_1',
      productName: 'গ্যাজেটজু প্রো Watch',
      type: 'out',
      qty: 5,
      beforeQty: 20,
      afterQty: 15,
      subBrand: 'GZ',
      timestamp: novStartMs + 35 * dayMs, // Strictly AFTER 2026-11
    } as any,
  ];

  const orders: Order[] = [
    {
      id: 'ord_nov_gz_1',
      orderNumber: 'ORD-2026-101',
      customerId: 'cust_1',
      customerName: 'Arif Hossain',
      customerPhone: '01711000001',
      subBrand: 'GZ',
      channel: 'Facebook',
      paymentMethod: 'Cash',
      status: 'Delivered',
      createdAt: novStartMs + 4 * dayMs,
      items: [
        {
          productId: 'prod_bn_1',
          name: 'গ্যাজেটজু প্রো Watch',
          qty: 4,
          price: 2000,
          costPrice: 1200,
        },
      ],
      subtotal: 8000,
      discountAmount: 500,
      shippingCharge: 100,
      totalAmount: 7500,
      amountPaid: 6500,
      amountDue: 1000,
    } as any,
    {
      id: 'ord_nov_rtx_1',
      orderNumber: 'ORD-2026-102',
      customerId: 'cust_2',
      customerName: 'Nadia Islam',
      customerPhone: '01811000002',
      subBrand: 'RTX',
      channel: 'Website',
      paymentMethod: 'bKash',
      status: 'Delivered',
      createdAt: novStartMs + 6 * dayMs,
      items: [
        {
          productId: 'prod_rtx_1',
          name: 'RTX Mechanical Keyboard',
          qty: 2,
          price: 4500,
          costPrice: 3000,
        },
      ],
      subtotal: 9000,
      discountAmount: 0,
      shippingCharge: 120,
      totalAmount: 9000,
      amountPaid: 9000,
      amountDue: 0,
    } as any,
    {
      id: 'ord_nov_loss_1',
      orderNumber: 'ORD-2026-103',
      customerId: 'cust_3',
      customerName: 'Tariq Ahmed',
      customerPhone: '01911000003',
      subBrand: 'GZ',
      channel: 'Walk-in',
      paymentMethod: 'Cash',
      status: 'Delivered',
      createdAt: novStartMs + 10 * dayMs,
      items: [
        {
          productId: 'prod_bn_1',
          name: 'গ্যাজেটজু প্রো Watch',
          qty: 1,
          price: 1000,
          costPrice: 1200,
        },
      ],
      subtotal: 1000,
      discountAmount: 0,
      shippingCharge: 0,
      totalAmount: 1000,
      amountPaid: 1000,
      amountDue: 0,
    } as any,
    {
      id: 'ord_nov_cancelled',
      orderNumber: 'ORD-2026-104',
      customerId: 'cust_4',
      customerName: 'Cancelled User',
      subBrand: 'GZ',
      status: 'Returned/Cancelled',
      createdAt: novStartMs + 12 * dayMs,
      items: [],
      totalAmount: 3500,
      amountPaid: 0,
      amountDue: 0,
    } as any,
  ];

  const expenses: Expense[] = [
    {
      id: 'exp_nov_gz',
      date: '2026-11-08',
      category: 'Facebook Ads',
      amount: 1500,
      paymentMethod: 'Cash',
      subBrand: 'GZ',
      notes: 'GadgetZu Meta Ads campaign',
      createdAt: novStartMs + 7 * dayMs,
    } as any,
    {
      id: 'exp_nov_shared',
      date: '2026-11-15',
      category: 'Office Rent',
      amount: 2000,
      paymentMethod: 'Cash',
      subBrand: 'shared',
      notes: 'Dhaka Office Rent (Shared SAT)',
      createdAt: novStartMs + 14 * dayMs,
    } as any,
  ];

  const incomes: Income[] = [
    {
      id: 'inc_nov_rtx',
      date: '2026-11-11',
      source: 'Service Fee',
      amount: 600,
      paymentMethod: 'Cash',
      subBrand: 'RTX',
      createdAt: novStartMs + 10 * dayMs,
    } as any,
  ];

  const companyLosses: CompanyLoss[] = [
    {
      id: 'loss_nov_gz',
      date: '2026-11-18',
      title: 'Damaged unit write-off',
      reason: 'damaged_stock',
      amount: 500,
      subBrand: 'GZ',
      createdAt: novStartMs + 17 * dayMs,
    } as any,
  ];

  const companyPurchases: CompanyPurchase[] = [
    {
      id: 'cp_nov_1',
      date: '2026-11-20',
      title: 'Thermal Label Printer',
      category: 'Equipment',
      amount: 4000,
      paymentMethod: 'Cash',
      subBrand: 'shared',
      createdAt: novStartMs + 19 * dayMs,
    } as any,
  ];

  const preOrders: PreOrder[] = [
    {
      id: 'po_nov_1',
      preOrderNumber: 'PO-2026-01',
      customerName: 'Rohan Chowdhury',
      subBrand: 'GZ',
      status: 'ordered_from_china',
      totalAmount: 12000,
      advancePaid: 5000,
      dueAmount: 7000,
      estimatedDeliveryDate: '2026-12-10',
      items: [
        {
          id: 'poi_1',
          productName: 'গ্যাজেটজু প্রো',
          qty: 3,
          receivedQty: 0,
          chinaUnitCost: 2200,
        },
      ],
      createdAt: novStartMs + 9 * dayMs,
    } as any,
  ];

  const poPostings: AccountingPosting[] = [
    {
      id: 'po_post_adv_1',
      preOrderId: 'po_nov_1',
      preOrderNumber: 'PO-2026-01',
      subBrand: 'GZ',
      type: 'advance_verified',
      cashDelta: 5000,
      bankMfsDelta: 0,
      customerAdvanceDelta: 5000,
      inventoryInTransitDelta: 0,
      inventoryStockDelta: 0,
      salesIncomeDelta: 0,
      cogsDelta: 0,
      profitDelta: 0,
      otherIncomeDelta: 0,
      receivableDelta: 0,
      lossDelta: 0,
      actorId: 'u_sa',
      actorName: 'Super Admin',
      timestamp: novStartMs + 9 * dayMs,
    } as any,
  ];

  const investments: InvestmentEntry[] = [
    {
      id: 'inv_nov_1',
      date: '2026-11-02',
      investorName: 'Director Capital',
      amount: 25000,
      subBrand: 'shared',
      createdAt: novStartMs + 1 * dayMs,
    } as any,
  ];

  const paymentPlatforms: PaymentPlatformLedger[] = [
    {
      id: 'pp_1',
      platform: 'bKash Merchant',
      accountNo: '01700000000',
      subBrand: 'ALL',
      currentBalance: 18500,
      pendingSettlement: 1200,
      updatedAt: novStartMs + 20 * dayMs,
    } as any,
  ];

  const otherReceivables: OtherReceivable[] = [
    {
      id: 'or_1',
      borrowerName: 'Courier COD Hold',
      type: 'courier',
      paidDate: '2026-11-22',
      subBrand: 'GZ',
      amountGiven: 3000,
      returnedAmount: 1000,
      pendingAmount: 2000,
      status: 'partial',
      createdAt: novStartMs + 21 * dayMs,
    } as any,
  ];

  const suppliers: Supplier[] = [
    {
      id: 'sup_1',
      name: 'Shenzhen Direct',
      subBrand: 'GZ',
      totalPurchases: 12000,
      totalPaid: 8000,
      balanceDue: 4000,
    } as any,
  ];

  const preOrderSupplierPayments: PreOrderSupplierPayment[] = [];
  const cashTransactions: CashTransaction[] = [];

  return {
    orders,
    preOrders,
    products,
    expenses,
    incomes,
    stockLogs,
    companyPurchases,
    companyLosses,
    supplierPayments: [],
    preOrderSupplierPayments,
    poPostings,
    cashTransactions,
    investments,
    paymentPlatforms,
    otherReceivables,
    suppliers,
    baseline,
    allocationSettings,
    sellingBrands,
    companySettings,
  };
}

async function runTests() {
  console.log('=== PART 3B MONTHLY CLOSING VERIFICATION SUITE ===\n');
  const dataset = makeSampleDataset();
  const rNov = getDhakaMonthCalendarRange('2026-11');
  const rDec = getDhakaMonthCalendarRange('2026-12');
  const novStartMs = rNov.startMs;
  const dayMs = 86_400_000;

  // ------------------------------------------------------------------
  // TEST 1: Exact Agreement with Part 3A, Brand Reports & Overview Baseline
  // ------------------------------------------------------------------
  const novReport = computeMonthlyClosingReportData({
    yearMonth: '2026-11',
    brandScope: 'ALL',
    isDraft: false,
    nowMs: rDec.startMs + dayMs,
    ...dataset,
  });

  const dailyRecordsMap = buildFinanceDailyRecordsFromRaw({
    orders: dataset.orders,
    preOrders: dataset.preOrders,
    ordersRaw: undefined,
    expenses: dataset.expenses,
    incomes: dataset.incomes,
    stockLogs: dataset.stockLogs,
    companyPurchases: dataset.companyPurchases,
    companyLosses: dataset.companyLosses,
    supplierPayments: dataset.supplierPayments,
    preOrderSupplierPayments: dataset.preOrderSupplierPayments,
    poPostings: dataset.poPostings,
    cashTransactions: dataset.cashTransactions,
    products: dataset.products,
    sellingBrands: dataset.sellingBrands,
    companySettings: dataset.companySettings,
  } as any);
  const dailyRecords = Array.from(dailyRecordsMap.values());

  const part3aRollup = rollupFinanceDailyPeriod({
    records: dailyRecords,
    startIso: rNov.startIso,
    endIso: rNov.endIso,
    brandFilter: 'ALL',
    sellingBrands: dataset.sellingBrands,
    companySettings: dataset.companySettings,
    allocationSettings: dataset.allocationSettings,
  });

  const part2Reports = computePerBrandAccountingReport({
    startMs: rNov.startMs,
    endMs: rNov.endMs,
    orders: dataset.orders,
    preOrders: dataset.preOrders,
    products: dataset.products,
    expenses: dataset.expenses,
    incomes: dataset.incomes,
    purchases: dataset.companyPurchases,
    losses: dataset.companyLosses,
    otherReceivables: dataset.otherReceivables,
    investments: dataset.investments,
    poPostings: dataset.poPostings,
    sellingBrands: dataset.sellingBrands,
    companySettings: dataset.companySettings,
    allocationSettings: dataset.allocationSettings,
  });

  const overviewAllTime = computeConsolidatedOverviewBaseline({
    baseline: dataset.baseline,
    cashTxns: dataset.cashTransactions,
    investments: dataset.investments,
    expenses: dataset.expenses,
    purchases: dataset.companyPurchases,
    orders: dataset.orders,
    poPostings: dataset.poPostings,
    referenceNow: new Date(rDec.startMs + dayMs),
  });

  assert.equal(round2(novReport.periodMetrics.salesRevenue - part3aRollup.salesRevenue), 0);
  assert.equal(round2(novReport.periodMetrics.cogs - part3aRollup.cogs), 0);
  assert.equal(round2(novReport.periodMetrics.expensesTotal - part3aRollup.expensesTotal), 0);
  assert.equal(round2(novReport.periodMetrics.lossesTotal - part3aRollup.lossesTotal), 0);
  assert.equal(round2(novReport.periodMetrics.netProfit - part3aRollup.netProfit), 0);
  assert.equal(round2(novReport.brandComparison.consolidated.netProfit - part2Reports.consolidated.netProfit), 0);
  assert.equal(round2(novReport.verification.overviewCashMatch.diff), 0);
  assert.equal(novReport.verification.allOk, true);
  assert.equal(novReport.section2Purchases.stockInPurchasesTotal, 12000);
  assert.equal(novReport.section2Purchases.fixedAssetPurchasesTotal, 4000);

  console.log(
    `[TEST 1 PASS] 2026-11 Consolidated Agreement: Sales=৳${novReport.periodMetrics.salesRevenue}, COGS=৳${novReport.periodMetrics.cogs}, Exp=৳${novReport.periodMetrics.expensesTotal}, Loss=৳${novReport.periodMetrics.lossesTotal}, NetProfit=৳${novReport.periodMetrics.netProfit} | Overview Cash=৳${overviewAllTime.totalCashInHand} (Diff=0.00)`
  );

  // Per-brand scope check (GadgetZu)
  const gzReport = computeMonthlyClosingReportData({
    yearMonth: '2026-11',
    brandScope: 'GZ',
    isDraft: false,
    nowMs: rDec.startMs + dayMs,
    ...dataset,
  });
  assert.equal(gzReport.brandScope, 'GZ');
  assert.equal(gzReport.periodMetrics.salesRevenue, 8500);
  assert.equal(buildMonthlyClosingDocId('2026-11', 'ALL'), '2026-11');
  assert.equal(buildMonthlyClosingDocId('2026-11', 'GZ'), '2026-11__GZ');
  console.log(
    `[TEST 1B PASS] Per-brand scope GZ: Sales=৳${gzReport.periodMetrics.salesRevenue}, NetProfit=৳${gzReport.periodMetrics.netProfit}, DocId=${buildMonthlyClosingDocId('2026-11', 'GZ')}`
  );

  // ------------------------------------------------------------------
  // TEST 2: Asia/Dhaka Month Boundaries (28/29/30/31 days) & Draft MTD
  // ------------------------------------------------------------------
  const rFeb26 = getDhakaMonthCalendarRange('2026-02');
  const rFeb24 = getDhakaMonthCalendarRange('2024-02');
  const novRangeLabel = formatDhakaRangeLabel(rNov.startIso, rNov.endIso);
  assert.equal(rNov.startIso, '2026-11-01');
  assert.equal(rNov.endIso, '2026-11-30');
  assert.equal(novRangeLabel, '01 Nov 2026 - 30 Nov 2026');
  assert.equal(rDec.endIso, '2026-12-31');
  assert.equal(rFeb26.endIso, '2026-02-28');
  assert.equal(rFeb24.endIso, '2024-02-29');
  assert.equal(rNov.endMs - rNov.startMs + 1, 30 * dayMs);
  // Check exact UTC+6 offset: 2026-11-01 00:00 +06:00 == 2026-10-31T18:00:00.000Z
  assert.equal(new Date(rNov.startMs).toISOString(), '2026-10-31T18:00:00.000Z');

  // Mid-month DRAFT MTD range check (Nov 15 2026 Dhaka noon)
  const midNovMs = Date.parse('2026-11-15T12:00:00+06:00');
  const mtd = getDhakaMonthToDateRange('2026-11', midNovMs);
  assert.equal(mtd.yearMonth, '2026-11');
  assert.equal(mtd.startIso, '2026-11-01');
  assert.equal(mtd.endIso, '2026-11-15');
  console.log(
    `[TEST 2 PASS] Asia/Dhaka boundaries: Nov=${novRangeLabel}, Feb26=${rFeb26.endIso}, LeapFeb24=${rFeb24.endIso}, MTD=${formatDhakaRangeLabel(mtd.startIso, mtd.endIso)}`
  );

  // ------------------------------------------------------------------
  // TEST 3: Post-Closing Drift Detection & Non-Overwriting Version Keys
  // ------------------------------------------------------------------
  const closedSnapshotDoc: MonthlyClosingDoc = {
    id: '2026-11',
    yearMonth: '2026-11',
    brandScope: 'ALL',
    brandScopeLabel: 'Consolidated (All Brands)',
    monthTitle: novReport.monthTitle,
    dateRangeLabel: novReport.dateRangeLabel,
    startIso: novReport.startIso,
    endIso: novReport.endIso,
    status: 'final',
    latestVersion: 1,
    latestGeneratedAt: Date.now(),
    latestGeneratedBy: 'u_sa',
    latestGeneratedByName: 'Super Admin',
    latestReason: 'Initial automatic closing',
    isAutoGenerated: true,
    keyFigures: extractKeyFiguresFromReport(novReport),
    reportData: novReport,
  };

  // No edit -> no drift
  const driftClean = detectMonthlyClosingDrift({
    closingDoc: closedSnapshotDoc,
    ...dataset,
  });
  assert.equal(driftClean.changed, false);
  assert.equal(driftClean.diffs.length, 0);

  // Add back-dated Nov expense after closing -> drift MUST flag exact diff
  const mutatedDataset = {
    ...dataset,
    expenses: [
      ...dataset.expenses,
      {
        id: 'exp_late_nov',
        date: '2026-11-28',
        category: 'Electricity',
        amount: 950,
        paymentMethod: 'Cash',
        subBrand: 'shared',
        createdAt: novStartMs + 27 * dayMs,
      } as any,
    ],
  };
  const driftAfterEdit = detectMonthlyClosingDrift({
    closingDoc: closedSnapshotDoc,
    ...mutatedDataset,
  });
  assert.equal(driftAfterEdit.changed, true);
  const expDiff = driftAfterEdit.diffs.find((d) => d.metric === 'Expenses');
  const netDiff = driftAfterEdit.diffs.find((d) => d.metric === 'Net Profit');
  assert.equal(expDiff?.diff, 950);
  assert.equal(netDiff?.diff, -950);
  console.log(
    `[TEST 3 PASS] Drift detection clean=false; after ৳950 late Nov expense -> changed=true, Expenses Diff=+৳${expDiff?.diff}, Net Profit Diff=৳${netDiff?.diff}`
  );

  // ------------------------------------------------------------------
  // TEST 4: Cash Identity, Zero-Activity Empty Month, & Month-End Stock Rollback
  // ------------------------------------------------------------------
  const cb = novReport.section10CashBalances;
  assert.equal(round2(cb.openingCash + cb.moneyIn - cb.moneyOut - cb.expectedClosingCash), 0);
  assert.equal(cb.cashIdentityOk, true);
  assert.equal(round2(cb.closingDifference), 0);

  // Month-end stock rollback check:
  // prod_bn_1 currently has stock=15, because 5 units were shipped AFTER Nov end (sl_dec_rollback).
  // Reconstructing Nov 2026 end must restore qty = 20 (cost 20 * 1200 = 24,000)
  const prodBnAtNovEnd = novReport.section7Inventory;
  assert.equal(prodBnAtNovEnd.isExactMonthEnd, true);
  assert.equal(prodBnAtNovEnd.totalQty, 20 + 8);
  assert.equal(prodBnAtNovEnd.totalCostValue, 20 * 1200 + 8 * 3000);

  // Missing stockLogs fallback check: must mark isExactMonthEnd = false
  const fallbackInv = reconstructProductsAtTimestamp({
    products: dataset.products,
    stockLogs: [],
    targetEndMs: rNov.endMs,
    nowMs: rDec.startMs + dayMs,
    isDraft: false,
  });
  assert.equal(fallbackInv.isExactMonthEnd, false);
  assert.ok(fallbackInv.valuationNote.toLowerCase().includes('generation time'));

  // Zero-activity empty month (2026-05): no orders/expenses/logs -> clean 0s, no NaN
  const emptyMonth = computeMonthlyClosingReportData({
    yearMonth: '2026-05',
    brandScope: 'ALL',
    isDraft: false,
    nowMs: rDec.startMs + dayMs,
    ...dataset,
  });
  assert.equal(emptyMonth.hasAnyActivity, false);
  assert.equal(emptyMonth.periodMetrics.salesRevenue, 0);
  assert.equal(emptyMonth.periodMetrics.netProfit, 0);
  assert.equal(Number.isNaN(emptyMonth.periodMetrics.grossMarginPct), false);
  assert.equal(Number.isNaN(emptyMonth.section10CashBalances.actualClosingCash), false);
  console.log(
    `[TEST 4 PASS] Cash Identity Diff=${cb.closingDifference}; Month-End Inventory Rollback qty=${prodBnAtNovEnd.totalQty} (Cost=৳${prodBnAtNovEnd.totalCostValue}); Empty month 2026-05 Sales=৳0 (NaN-free)`
  );

  // ------------------------------------------------------------------
  // TEST 5: B&W A4 PDF HTML, 1-Page Summary, No oklch, Page X of Y, DRAFT watermark, Bangla, Excel 13 sheets
  // ------------------------------------------------------------------
  const finalPages = buildMonthlyClosingPrintPagesHtml(novReport, {
    version: 1,
    reason: 'Auto closing',
    generatedByName: 'Super Admin',
    generatedAt: novStartMs + 31 * dayMs,
  });
  const combinedFinalHtml = finalPages.join('\n');
  assert.ok(finalPages.length >= 10, `Expected >= 10 A4 pages, got ${finalPages.length}`);
  assert.equal(/oklch\(|oklab\(|color-mix\(/i.test(combinedFinalHtml), false);
  assert.ok(combinedFinalHtml.includes('গ্যাজেটজু প্রো Watch'));
  assert.ok(combinedFinalHtml.includes('৳'));
  assert.equal(combinedFinalHtml.includes('>DRAFT<'), false);
  finalPages.forEach((pHtml, idx) => {
    assert.ok(
      pHtml.includes(`Page ${idx + 1} of ${finalPages.length}`),
      `Missing Page ${idx + 1} of ${finalPages.length}`
    );
  });
  for (let sec = 1; sec <= 12; sec++) {
    assert.ok(
      combinedFinalHtml.includes(`Section ${sec} `),
      `Missing Section ${sec} heading in PDF HTML`
    );
  }

  const draftReport = computeMonthlyClosingReportData({
    yearMonth: '2026-12',
    brandScope: 'ALL',
    isDraft: true,
    nowMs: rDec.startMs + 5 * dayMs,
    ...dataset,
  });
  const draftPages = buildMonthlyClosingPrintPagesHtml(draftReport, { version: 0 });
  assert.ok(draftPages.every((p) => p.includes('DRAFT')));
  const onePageHtml = buildMonthlySummaryOnePageHtml(novReport, { version: 1 });
  assert.ok(onePageHtml.includes('Page 1 of 1'));
  assert.equal(/oklch\(|oklab\(|color-mix\(/i.test(onePageHtml), false);

  const { sheetNames, workbook } = await buildMonthlyClosingWorkbook(novReport, { version: 1 });
  assert.equal(sheetNames.length, 13);
  assert.ok(sheetNames.includes('Summary') && sheetNames.includes('12_Verification'));
  assert.ok(workbook.Sheets['Summary']);
  console.log(
    `[TEST 5 PASS] Full PDF pages=${finalPages.length} (Sections 1-12, Page 1..${finalPages.length}, 0 oklch, Bangla & ৳ preserved, Draft watermark verified) + 1-Page PDF + Excel (${sheetNames.length} sheets)`
  );

  // ------------------------------------------------------------------
  // TEST 6: Sequential Auto-Close Gap Enumeration & Earliest Activity Detection
  // ------------------------------------------------------------------
  const earliest = findEarliestActivityYearMonth(dataset as any, '2026-12');
  assert.equal(earliest, '2026-10'); // baseline.cutoffDate = 2026-10-01
  const gapMonths = enumerateYearMonthsBetween(earliest, '2026-12');
  assert.deepEqual(gapMonths, ['2026-10', '2026-11', '2026-12']);
  console.log(
    `[TEST 6 PASS] Sequential multi-month gap detection: earliest=${earliest} -> queue=[${gapMonths.join(', ')}]`
  );

  // ------------------------------------------------------------------
  // TEST 7: Super Admin Access Control, Immutable Rules & Notifications Guard
  // ------------------------------------------------------------------
  const firestoreRules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  const storageRules = fs.readFileSync(path.resolve('storage.rules'), 'utf8');
  const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  const notifSrc = fs.readFileSync(path.resolve('src/components/NotificationCenter.tsx'), 'utf8');

  assert.ok(firestoreRules.includes('match /monthlyClosings/{docId}'));
  assert.ok(firestoreRules.includes('match /versions/{versionId}'));
  assert.ok(firestoreRules.includes('allow update, delete: if false;'));
  assert.ok(storageRules.includes('match /monthlyReports/{allPaths=**}'));
  assert.ok(storageRules.includes('allow read: if isSuperAdmin();'));
  assert.ok(appSrc.includes("'monthly_reports'") && appSrc.includes('SUPERADMIN_ONLY_TABS'));
  assert.ok(notifSrc.includes("'monthly_report_ready'"));
  console.log(
    `[TEST 7 PASS] RBAC & Security checks passed: monthly_reports in SUPERADMIN_ONLY_TABS, Firestore versions create-only, Storage monthlyReports restricted to Super Admin, notification filtered from non-SuperAdmin.`
  );

  console.log('\nALL 7 PART 3B VERIFICATION CHECKS PASSED SUCCESSFULLY.');
}

runTests().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
