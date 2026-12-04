import assert from 'node:assert/strict';
import type {
  AccountingBaselineSettings,
  CompanyLoss,
  Expense,
  InvestmentEntry,
  Order,
  Product,
  SubBrand,
} from '../src/types';
import { getDhakaDayEndMs, getDhakaDayStartMs } from '../src/utils/dhakaDate';
import {
  computeConsolidatedOverviewBaseline,
  computePerBrandAccountingReport,
  resolveEffectiveBaselineInvestment,
} from '../src/utils/brandAccounting';
import {
  buildFinanceDailyRecordsFromRaw,
  computeCashPositionSummary,
  rollupFinanceDailyPeriod,
} from '../src/utils/financeSummaryCalc';
import { computeMonthlyClosingReportData } from '../src/utils/monthlyClosingCalc';
import { SHARED_ACCOUNTING_TAG } from '../src/utils/subBrands';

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

const cutoffDate = '2026-03-31';
const cutoffTs = getDhakaDayStartMs(cutoffDate);
const refDate = new Date('2026-11-18T12:00:00+06:00');
const monthStartMs = getDhakaDayStartMs('2026-11-01');
const monthEndMs = getDhakaDayEndMs('2026-11-30');

const sampleProducts: Product[] = [
  {
    id: 'prod-1',
    name: 'Smart Watch X',
    brand: 'GadgetZu',
    category: 'Watches',
    sku: 'SWX-1',
    costPrice: 1200,
    sellingPrice: 1500,
    totalStock: 10,
    reorderThreshold: 2,
    images: [],
    archived: false,
    subBrand: 'GZ',
    status: 'approved',
    variants: [
      { id: 'v1', color: 'Black', model: 'X', variantSku: 'SWX-BLK', costPrice: 1200, sellingPrice: 1500, stock: 10 },
    ],
    createdAt: cutoffTs + 1000,
  },
];

// Include one loss-making order with COGS 1200 vs sale 847 => loss 353
const sampleOrders: Order[] = [
  {
    id: 'ord-353',
    customerId: 'cust-1',
    customerName: 'Demo Customer',
    customerPhone: '01700000000',
    subBrand: 'GZ',
    salesChannel: 'Facebook',
    items: [
      {
        productId: 'prod-1',
        variantId: 'v1',
        productName: 'Smart Watch X',
        variantLabel: 'Black',
        qty: 1,
        unitPrice: 1500,
        costPrice: 1200,
      },
    ],
    discountAmount: 653,
    shippingCharge: 0,
    totalAmount: 847,
    courier: 'Hand to Hand',
    paymentMethod: 'Cash',
    paymentStatus: 'Paid',
    amountPaid: 847,
    amountDue: 0,
    status: 'Delivered',
    statusHistory: [],
    deliveryAddress: 'Dhaka',
    createdBy: 'Admin',
    createdAt: Date.parse('2026-11-10T14:00:00+06:00'),
  },
];

// --- BEFORE MIGRATION (0 investments ledger entries, legacy fallback 39,550) ---
const baselineBefore: AccountingBaselineSettings = {
  baselineCash: 10000,
  baselineInvestment: 0,
  baselineInvestmentMigrated: false,
  cutoffDate,
  cutoffTimestamp: cutoffTs,
  updatedAt: cutoffTs,
};

const overviewBefore = computeConsolidatedOverviewBaseline({
  baseline: baselineBefore,
  cashTxns: [],
  investments: [],
  expenses: [],
  purchases: [],
  orders: sampleOrders,
  poPostings: [],
  referenceNow: refDate,
});

const cashPosBefore = computeCashPositionSummary({
  baseline: baselineBefore,
  cashTxns: [],
  investments: [],
  expenses: [],
  purchases: [],
  orders: sampleOrders,
  preOrders: [],
  poPostings: [],
  paymentPlatforms: [],
  otherReceivables: [],
  suppliers: [],
  sellingBrands,
  referenceNow: refDate,
});

assert.equal(resolveEffectiveBaselineInvestment(baselineBefore, []), 39550);
assert.equal(overviewBefore.totalInvestment, 39550);
assert.equal(cashPosBefore.totalInvestment, 39550);
assert.equal(overviewBefore.totalCashInHand, cashPosBefore.totalCashInHand);

// --- AFTER MIGRATION (1 Owner Capital doc 39,550 + baselineInvestment=0 + baselineInvestmentMigrated=true) ---
const migratedInvestments: InvestmentEntry[] = [
  {
    id: 'inv-migrated-1',
    amount: 39550,
    date: '2026-03-31',
    note: 'Owner Capital (Migrated from Accounting Baseline ৳39,550)',
    subBrand: SHARED_ACCOUNTING_TAG,
    subBrandId: SHARED_ACCOUNTING_TAG,
    source: 'baseline_migration',
    isLocked: true,
    createdBy: 'Super Admin',
    createdAt: cutoffTs + 1000,
  },
];

const baselineAfter: AccountingBaselineSettings = {
  ...baselineBefore,
  baselineInvestment: 0,
  baselineInvestmentMigrated: true,
};

const overviewAfterMigration = computeConsolidatedOverviewBaseline({
  baseline: baselineAfter,
  cashTxns: [],
  investments: migratedInvestments,
  expenses: [],
  purchases: [],
  orders: sampleOrders,
  poPostings: [],
  referenceNow: refDate,
});

const cashPosAfterMigration = computeCashPositionSummary({
  baseline: baselineAfter,
  cashTxns: [],
  investments: migratedInvestments,
  expenses: [],
  purchases: [],
  orders: sampleOrders,
  preOrders: [],
  poPostings: [],
  paymentPlatforms: [],
  otherReceivables: [],
  suppliers: [],
  sellingBrands,
  referenceNow: refDate,
});

assert.equal(resolveEffectiveBaselineInvestment(baselineAfter, migratedInvestments), 0);
assert.equal(overviewAfterMigration.totalInvestment, 39550, 'No double counting after migration!');
assert.equal(cashPosAfterMigration.totalInvestment, 39550);
assert.equal(
  overviewAfterMigration.totalCashInHand,
  overviewBefore.totalCashInHand,
  'Cash in Hand must be 0 delta after moving 39,550 to Investments ledger'
);
assert.equal(cashPosAfterMigration.totalCashInHand, overviewAfterMigration.totalCashInHand);

// --- SIMULATE ADDING REQUESTED 7 OPERATING EXPENSES (5,816) + PRINTER LOSS (2,000) ---
const batchExpenses: Expense[] = [
  { id: 'e1', category: 'Software/Subscription', supplierName: 'RedotPay', amount: 1581, date: '2026-11-15', paymentMethod: 'Bank', subBrand: SHARED_ACCOUNTING_TAG, createdAt: Date.parse('2026-11-15T10:00:00+06:00') },
  { id: 'e2', category: 'Courier/Delivery Expense', supplierName: 'Road bill', amount: 1585, date: '2026-11-15', paymentMethod: 'Cash', subBrand: SHARED_ACCOUNTING_TAG, createdAt: Date.parse('2026-11-15T10:01:00+06:00') },
  { id: 'e3', category: 'Packaging', supplierName: 'Poly', amount: 1000, date: '2026-11-15', paymentMethod: 'Cash', subBrand: SHARED_ACCOUNTING_TAG, createdAt: Date.parse('2026-11-15T10:02:00+06:00') },
  { id: 'e4', category: 'Office Supplies', supplierName: 'Mat', amount: 500, date: '2026-11-15', paymentMethod: 'Cash', subBrand: SHARED_ACCOUNTING_TAG, createdAt: Date.parse('2026-11-15T10:03:00+06:00') },
  { id: 'e5', category: 'Office Supplies', supplierName: 'A4 paper', amount: 400, date: '2026-11-15', paymentMethod: 'Cash', subBrand: SHARED_ACCOUNTING_TAG, createdAt: Date.parse('2026-11-15T10:04:00+06:00') },
  { id: 'e6', category: 'Facebook/Instagram Ads', supplierName: 'FB boost', amount: 390, date: '2026-11-15', paymentMethod: 'Bank', subBrand: SHARED_ACCOUNTING_TAG, createdAt: Date.parse('2026-11-15T10:05:00+06:00') },
  { id: 'e7', category: 'Packaging', supplierName: 'Box (watch box)', amount: 360, date: '2026-11-15', paymentMethod: 'Cash', subBrand: SHARED_ACCOUNTING_TAG, createdAt: Date.parse('2026-11-15T10:06:00+06:00') },
];

const batchLosses: CompanyLoss[] = [
  {
    id: 'l1',
    title: 'Printer loss',
    reason: 'Equipment / Asset Loss',
    amount: 2000,
    date: '2026-11-15',
    paymentMethod: 'Non-Cash Write-off',
    subBrand: SHARED_ACCOUNTING_TAG,
    createdAt: Date.parse('2026-11-15T10:10:00+06:00'),
  },
];

const overviewWithEntries = computeConsolidatedOverviewBaseline({
  baseline: baselineAfter,
  cashTxns: [],
  investments: migratedInvestments,
  expenses: batchExpenses,
  purchases: [],
  orders: sampleOrders,
  poPostings: [],
  referenceNow: refDate,
});

const dailyRecords = Array.from(
  buildFinanceDailyRecordsFromRaw({
    orders: sampleOrders,
    preOrders: [],
    products: sampleProducts,
    expenses: batchExpenses,
    incomes: [],
    stockLogs: [],
    companyPurchases: [],
    companyLosses: batchLosses,
    supplierPayments: [],
    preOrderSupplierPayments: [],
    poPostings: [],
    cashTransactions: [],
    sellingBrands,
  }).values()
);

const financeSummaryMonth = rollupFinanceDailyPeriod({
  records: dailyRecords,
  startIso: '2026-11-01',
  endIso: '2026-11-30',
  brandFilter: 'ALL',
  sellingBrands,
});

const reportsMonth = computePerBrandAccountingReport({
  orders: sampleOrders,
  preOrders: [],
  products: sampleProducts,
  expenses: batchExpenses,
  incomes: [],
  purchases: [],
  losses: batchLosses,
  investments: migratedInvestments,
  poPostings: [],
  sellingBrands,
  startMs: monthStartMs,
  endMs: monthEndMs,
});

const monthlyClosing = computeMonthlyClosingReportData({
  yearMonth: '2026-11',
  brandScope: 'ALL',
  isDraft: false,
  nowMs: monthEndMs,
  orders: sampleOrders,
  preOrders: [],
  products: sampleProducts,
  expenses: batchExpenses,
  incomes: [],
  stockLogs: [],
  companyPurchases: [],
  companyLosses: batchLosses,
  supplierPayments: [],
  preOrderSupplierPayments: [],
  poPostings: [],
  cashTransactions: [],
  investments: migratedInvestments,
  baseline: baselineAfter,
  sellingBrands,
});

assert.equal(overviewWithEntries.monthExpenses, 5816);
assert.equal(financeSummaryMonth.expensesTotal, 5816);
assert.equal(reportsMonth.consolidated.totalExpenses, 5816);
assert.equal(monthlyClosing.periodMetrics.expensesTotal, 5816);

assert.equal(financeSummaryMonth.lossesTotal, 2000);
assert.equal(reportsMonth.consolidated.totalLosses, 2000);
assert.equal(monthlyClosing.periodMetrics.lossesTotal, 2000);

// Sales Loss 353 memo check: already subtracted inside Gross Profit (847 - 1200 = -353)
assert.equal(financeSummaryMonth.grossProfit, -353);
assert.equal(financeSummaryMonth.lossMakingOrdersCount, 1);
assert.equal(financeSummaryMonth.lossMakingOrdersAmount, 353);

// Net Profit must agree across Finance Summary, Reports, and Monthly Closing (-353 - 5816 - 2000 = -8169)
assert.equal(financeSummaryMonth.netProfit, -8169);
assert.equal(reportsMonth.consolidated.netProfit, -8169);
assert.equal(monthlyClosing.periodMetrics.netProfit, -8169);

// Cash Position check: 10000 opening + 847 cash order - (1585+1000+500+400+360 = 3845 cash expenses) = 7002
const cashWithEntries = computeCashPositionSummary({
  baseline: baselineAfter,
  cashTxns: [],
  investments: migratedInvestments,
  expenses: batchExpenses,
  purchases: [],
  orders: sampleOrders,
  preOrders: [],
  poPostings: [],
  paymentPlatforms: [],
  otherReceivables: [],
  suppliers: [],
  sellingBrands,
  referenceNow: refDate,
});
assert.equal(overviewWithEntries.totalCashInHand, 7002);
assert.equal(cashWithEntries.totalCashInHand, 7002);
assert.equal(monthlyClosing.overviewBaselineSummary.totalCashInHand, 7002);
assert.equal(monthlyClosing.section10CashBalances.actualClosingCash, 7002);
assert.equal(cashWithEntries.totalInvestment, 39550);
assert.equal(monthlyClosing.overviewBaselineSummary.totalInvestment, 39550);
assert.equal(monthlyClosing.section10CashBalances.ownerInvestmentTotal, 39550);

console.log('PASSED: Accounting migration, batch expenses (5,816), Printer loss (2,000), Sales loss (353) memo, and Overview/Finance Summary/Reports/Monthly Closing parity verified with 0.00 discrepancy.');
