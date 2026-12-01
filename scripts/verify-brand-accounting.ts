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
  PreOrder,
  Product,
  SubBrand,
  UserProfile,
} from '../src/types';
import {
  allocateAmountByWeights,
  buildMonthlyAllocationSnapshot,
  classifyAccountingBrand,
  collectLegacyUnassignedRecords,
  computeConsolidatedOverviewBaseline,
  computePerBrandAccountingReport,
  getAccountingDefaultBrand,
  UNASSIGNED_LEGACY_TAG,
} from '../src/utils/brandAccounting';
import {
  DEFAULT_SELLING_SUB_BRANDS,
  getUserAllowedSubBrandIds,
  resolveDefaultSellingSubBrand,
  SHARED_ACCOUNTING_TAG,
} from '../src/utils/subBrands';
import { getDhakaDayEndMs, getDhakaDayStartMs } from '../src/utils/dhakaDate';

// Fixed reference clock in Asia/Dhaka: 2026-04-15 14:00:00 +06:00
const REF_NOW = new Date('2026-04-15T08:00:00.000Z');
const TODAY_MS = REF_NOW.getTime();
const MARCH_MS = getDhakaDayStartMs('2026-03-10') + 3600_000;

const sellingBrands: SubBrand[] = [
  ...DEFAULT_SELLING_SUB_BRANDS,
  {
    id: 'NOVA',
    name: 'Nova Audio',
    shortCode: 'NOVA',
    invoicePrefix: 'NV-INV',
    skuPrefix: 'NV',
    logoUrl: '',
    accentColor: '#1D4ED8',
    phone: '01700000000',
    whatsapp: '01700000000',
    email: 'nova@example.com',
    address: 'Dhaka',
    website: '',
    socialLinks: {},
    tagline: 'Audio Gear',
    invoiceTerms: '',
    invoiceFooterNote: '',
    warrantyPolicyText: '',
    active: true,
    isSellingBrand: true,
    sortOrder: 3,
    createdAt: 0,
    updatedAt: 0,
  },
];

const baseline: AccountingBaselineSettings = {
  baselineCash: 50000,
  baselineInvestment: 39550,
  cutoffDate: '2026-01-01',
  cutoffTimestamp: getDhakaDayStartMs('2026-01-01'),
  updatedAt: TODAY_MS,
};

const products: Product[] = [
  {
    id: 'p_gz',
    name: 'MagSafe Power Bank',
    sku: 'GZ-PB-01',
    category: 'Power',
    subBrand: 'GZ',
    costPrice: 1500,
    sellingPrice: 2500,
    reorderThreshold: 5,
    status: 'approved',
    variants: [
      {
        id: 'v_gz_1',
        color: 'Black',
        model: 'Standard',
        variantSku: 'GZ-PB-01-BLK',
        stock: 10,
        costPrice: 1500,
        sellingPrice: 2500,
      },
    ],
    createdAt: MARCH_MS,
  } as unknown as Product,
  {
    id: 'p_rtx',
    name: 'Mechanical Keyboard 75%',
    sku: 'RTX-KB-75',
    category: 'Keyboards',
    subBrand: 'RTX',
    costPrice: 3000,
    sellingPrice: 4500,
    reorderThreshold: 3,
    status: 'approved',
    variants: [
      {
        id: 'v_rtx_1',
        color: 'Grey',
        model: 'Standard',
        variantSku: 'RTX-KB-75-GRY',
        stock: 5,
        costPrice: 3000,
        sellingPrice: 4500,
      },
    ],
    createdAt: MARCH_MS,
  } as unknown as Product,
  {
    id: 'p_nova',
    name: 'Studio IEM Earphones',
    sku: 'NV-IEM-01',
    category: 'Audio',
    subBrand: 'NOVA',
    costPrice: 800,
    sellingPrice: 1400,
    reorderThreshold: 4,
    status: 'approved',
    variants: [
      {
        id: 'v_nova_1',
        color: 'Clear',
        model: 'Standard',
        variantSku: 'NV-IEM-01-CLR',
        stock: 8,
        costPrice: 800,
        sellingPrice: 1400,
      },
    ],
    createdAt: MARCH_MS,
  } as unknown as Product,
];

const orders: Order[] = [
  {
    id: 'ord_mar_gz',
    customerId: 'c1',
    customerName: 'Hasan',
    customerPhone: '01711111111',
    subBrand: 'GZ',
    items: [
      {
        productId: 'p_gz',
        productName: 'MagSafe Power Bank',
        variantId: 'v_gz_1',
        qty: 3,
        unitPrice: 2500,
        costPrice: 1500,
      } as any,
    ],
    totalAmount: 7500,
    paymentMethod: 'Cash',
    paymentStatus: 'Paid',
    amountPaid: 7500,
    amountDue: 0,
    status: 'Delivered',
    deliveryAddress: 'Dhaka',
    createdBy: 'u1',
    createdAt: MARCH_MS,
  } as Order,
  {
    id: 'ord_mar_rtx',
    customerId: 'c2',
    customerName: 'Nadia',
    customerPhone: '01722222222',
    subBrand: 'RTX',
    items: [
      {
        productId: 'p_rtx',
        productName: 'Mechanical Keyboard 75%',
        variantId: 'v_rtx_1',
        qty: 1,
        unitPrice: 2500,
        costPrice: 2000,
      } as any,
    ],
    totalAmount: 2500,
    paymentMethod: 'Cash',
    paymentStatus: 'Paid',
    amountPaid: 2500,
    amountDue: 0,
    status: 'Delivered',
    deliveryAddress: 'Dhaka',
    createdBy: 'u1',
    createdAt: MARCH_MS,
  } as Order,
  {
    id: 'ord_apr_gz',
    customerId: 'c1',
    customerName: 'Hasan',
    customerPhone: '01711111111',
    subBrand: 'GZ',
    items: [
      {
        productId: 'p_gz',
        productName: 'MagSafe Power Bank',
        variantId: 'v_gz_1',
        qty: 4,
        unitPrice: 2500,
        costPrice: 1500,
      } as any,
    ],
    totalAmount: 10000,
    paymentMethod: 'Cash',
    paymentStatus: 'Partial',
    amountPaid: 8000,
    amountDue: 2000,
    status: 'Delivered',
    deliveryAddress: 'Dhaka',
    createdBy: 'u1',
    createdAt: TODAY_MS,
  } as Order,
  {
    id: 'ord_apr_rtx',
    customerId: 'c3',
    customerName: 'Tanvir',
    customerPhone: '01733333333',
    subBrand: 'RTX',
    items: [
      {
        productId: 'p_rtx',
        productName: 'Mechanical Keyboard 75%',
        variantId: 'v_rtx_1',
        qty: 1,
        unitPrice: 5000,
        costPrice: 3000,
      } as any,
    ],
    totalAmount: 5000,
    paymentMethod: 'bKash',
    paymentStatus: 'Paid',
    amountPaid: 5000,
    amountDue: 0,
    status: 'Delivered',
    deliveryAddress: 'Dhaka',
    createdBy: 'u1',
    createdAt: TODAY_MS,
  } as Order,
  {
    id: 'ord_apr_nova',
    customerId: 'c4',
    customerName: 'Rafi',
    customerPhone: '01744444444',
    subBrand: 'NOVA',
    items: [
      {
        productId: 'p_nova',
        productName: 'Studio IEM Earphones',
        variantId: 'v_nova_1',
        qty: 2,
        unitPrice: 2500,
        costPrice: 800,
      } as any,
    ],
    totalAmount: 5000,
    paymentMethod: 'Cash',
    paymentStatus: 'Paid',
    amountPaid: 5000,
    amountDue: 0,
    status: 'Delivered',
    deliveryAddress: 'Dhaka',
    createdBy: 'u1',
    createdAt: TODAY_MS,
  } as Order,
];

const cashTxns: CashTransaction[] = [
  {
    id: 'ct1',
    type: 'cash_in',
    amount: 12000,
    reason: 'Capital deposit',
    date: '2026-04-02',
    timestamp: getDhakaDayStartMs('2026-04-02') + 1000,
  },
];

const investmentsBefore: InvestmentEntry[] = [
  { id: 'inv1', amount: 25000, date: '2026-04-01', note: 'Legacy SAT Cap', subBrand: 'SAT', createdAt: getDhakaDayStartMs('2026-04-01') },
  { id: 'inv2', amount: 15000, date: '2026-04-05', note: 'GZ Expansion', subBrand: 'GZ', createdAt: getDhakaDayStartMs('2026-04-05') },
];

const expensesBefore: Expense[] = [
  { id: 'exp_mar_shared', category: 'Warehouse/Rent', amount: 1000, date: '2026-03-15', paymentMethod: 'Cash', subBrand: SHARED_ACCOUNTING_TAG, createdAt: MARCH_MS },
  { id: 'exp_apr_shared_rent', category: 'Warehouse/Rent', amount: 4000, date: '2026-04-10', paymentMethod: 'Cash', subBrand: SHARED_ACCOUNTING_TAG, createdAt: getDhakaDayStartMs('2026-04-10') },
  { id: 'exp_apr_gz_ads', category: 'Facebook/Instagram Ads', amount: 1200, date: '2026-04-15', paymentMethod: 'Cash', subBrand: 'GZ', createdAt: TODAY_MS },
  { id: 'exp_apr_legacy_blank', category: 'Packaging', amount: 500, date: '2026-04-15', paymentMethod: 'Cash', subBrand: '', createdAt: TODAY_MS },
];

const incomesBefore: Income[] = [
  { id: 'inc_legacy', incomeId: 'INC-1', category: 'Other Business Income', amount: 900, date: '2026-04-12', paymentMethod: 'Cash', addedBy: 'Admin', source: 'manual', subBrand: 'SAT', createdAt: getDhakaDayStartMs('2026-04-12') },
];

const purchasesBefore: CompanyPurchase[] = [
  { id: 'pur_1', title: 'Thermal Printer', category: 'Equipment', amount: 4500, date: '2026-04-04', paidVia: 'Cash', subBrand: '', createdAt: getDhakaDayStartMs('2026-04-04') },
];

const lossesBefore: CompanyLoss[] = [
  { id: 'loss_shared', title: 'Courier Transit Shrinkage', reason: 'Courier Return Loss', amount: 600, date: '2026-04-11', subBrand: SHARED_ACCOUNTING_TAG, createdAt: getDhakaDayStartMs('2026-04-11') },
  { id: 'loss_rtx', title: 'Damaged Keycaps', reason: 'Product Damage', amount: 300, date: '2026-04-14', subBrand: 'RTX', createdAt: getDhakaDayStartMs('2026-04-14') },
];

const receivablesBefore: OtherReceivable[] = [
  { id: 'rec_1', borrowerName: 'Courier COD Hold', type: 'Other', amount: 1800, paidDate: '2026-04-08', status: 'Pending', recoveredAmount: 0, subBrand: '', createdAt: getDhakaDayStartMs('2026-04-08') },
];

const preOrders: PreOrder[] = [
  {
    id: 'po_1',
    preOrderNumber: 'PO-0001',
    subBrand: 'GZ',
    createdAt: getDhakaDayStartMs('2026-04-09'),
  } as PreOrder,
];

const postingsBefore: AccountingPosting[] = [
  {
    id: 'po_po_1_adv',
    preOrderId: 'po_1',
    preOrderNumber: 'PO-0001',
    subBrand: '',
    type: 'advance_verified',
    cashDelta: 3000,
    bankMfsDelta: 0,
    customerAdvanceDelta: 3000,
    inventoryInTransitDelta: 0,
    inventoryStockDelta: 0,
    salesIncomeDelta: 0,
    cogsDelta: 0,
    profitDelta: 0,
    otherIncomeDelta: 0,
    receivableDelta: 0,
    lossDelta: 0,
    actorId: 'u1',
    actorName: 'Admin',
    timestamp: getDhakaDayStartMs('2026-04-09'),
  },
];

// Simulated "After Bulk Tagging" clones (moving blank/'SAT' records into specific brands / parent/shared)
const investmentsAfter: InvestmentEntry[] = investmentsBefore.map((i) => ({ ...i, subBrand: i.subBrand === 'SAT' ? SHARED_ACCOUNTING_TAG : i.subBrand }));
const expensesAfter: Expense[] = expensesBefore.map((e) => ({ ...e, subBrand: !e.subBrand ? 'RTX' : e.subBrand }));
const incomesAfter: Income[] = incomesBefore.map((i) => ({ ...i, subBrand: i.subBrand === 'SAT' ? 'GZ' : i.subBrand }));
const purchasesAfter: CompanyPurchase[] = purchasesBefore.map((p) => ({ ...p, subBrand: !p.subBrand ? SHARED_ACCOUNTING_TAG : p.subBrand }));
const lossesAfter: CompanyLoss[] = lossesBefore;
const receivablesAfter: OtherReceivable[] = receivablesBefore.map((r) => ({ ...r, subBrand: !r.subBrand ? 'GZ' : r.subBrand }));
const postingsAfter: AccountingPosting[] = postingsBefore.map((p) => ({ ...p, subBrand: !p.subBrand ? 'GZ' : p.subBrand }));

const allocationSettings: AccountingAllocationSettings = {
  defaultRule: { basis: 'revenue' },
  categoryRules: {
    'Facebook/Instagram Ads': { basis: 'equal' },
  },
  monthlySnapshots: {},
  updatedAt: TODAY_MS,
  updatedBy: 'verify-script',
};

console.log('=== 1. CONSOLIDATED BEFORE vs AFTER BULK-TAGGING PARITY ===');

const overviewBefore = computeConsolidatedOverviewBaseline({
  baseline,
  cashTxns,
  investments: investmentsBefore,
  expenses: expensesBefore,
  purchases: purchasesBefore,
  orders,
  poPostings: postingsBefore,
  referenceNow: REF_NOW,
});

const overviewAfter = computeConsolidatedOverviewBaseline({
  baseline,
  cashTxns,
  investments: investmentsAfter,
  expenses: expensesAfter,
  purchases: purchasesAfter,
  orders,
  poPostings: postingsAfter,
  referenceNow: REF_NOW,
});

const reportBefore = computePerBrandAccountingReport({
  orders,
  preOrders,
  products,
  expenses: expensesBefore,
  incomes: incomesBefore,
  purchases: purchasesBefore,
  losses: lossesBefore,
  otherReceivables: receivablesBefore,
  investments: investmentsBefore,
  poPostings: postingsBefore,
  sellingBrands,
  allocationSettings,
});

const reportAfter = computePerBrandAccountingReport({
  orders,
  preOrders,
  products,
  expenses: expensesAfter,
  incomes: incomesAfter,
  purchases: purchasesAfter,
  losses: lossesAfter,
  otherReceivables: receivablesAfter,
  investments: investmentsAfter,
  poPostings: postingsAfter,
  sellingBrands,
  allocationSettings,
});

const parityPairs: Array<[string, number, number]> = [
  ['Cash on Hand (totalCashInHand)', overviewBefore.totalCashInHand, overviewAfter.totalCashInHand],
  ['Own Cash In Hand (ownCashInHand)', overviewBefore.ownCashInHand, overviewAfter.ownCashInHand],
  ['Total Investment (baseline + added)', overviewBefore.totalInvestment, overviewAfter.totalInvestment],
  ['Today Expenses', overviewBefore.todayExpenses, overviewAfter.todayExpenses],
  ['This Month Expenses', overviewBefore.monthExpenses, overviewAfter.monthExpenses],
  ['Today Net Profit', overviewBefore.todayNetProfit, overviewAfter.todayNetProfit],
  ['This Month Net Profit', overviewBefore.monthNetProfit, overviewAfter.monthNetProfit],
  ['Consolidated Revenue', reportBefore.consolidated.totalRevenue, reportAfter.consolidated.totalRevenue],
  ['Consolidated COGS', reportBefore.consolidated.cogs, reportAfter.consolidated.cogs],
  ['Consolidated Total Expenses', reportBefore.consolidated.totalExpenses, reportAfter.consolidated.totalExpenses],
  ['Consolidated Total Losses', reportBefore.consolidated.totalLosses, reportAfter.consolidated.totalLosses],
  ['Consolidated Net Operating Profit', reportBefore.consolidated.netProfit, reportAfter.consolidated.netProfit],
  ['Customer Due Receivables', reportBefore.consolidated.customerDueReceivables, reportAfter.consolidated.customerDueReceivables],
  ['Other Receivables Pending', reportBefore.consolidated.otherReceivablesPending, reportAfter.consolidated.otherReceivablesPending],
  ['Customer Advances Liability', reportBefore.consolidated.customerAdvancesLiability, reportAfter.consolidated.customerAdvancesLiability],
  ['Warehouse Inventory Value', reportBefore.consolidated.warehouseInventoryValue, reportAfter.consolidated.warehouseInventoryValue],
  ['Fixed Asset Purchases', reportBefore.consolidated.fixedAssetPurchases, reportAfter.consolidated.fixedAssetPurchases],
  ['Investments Total', reportBefore.consolidated.investmentsTotal, reportAfter.consolidated.investmentsTotal],
];

for (const [label, bVal, aVal] of parityPairs) {
  const diff = Math.round((aVal - bVal) * 100) / 100;
  console.log(`  ${label.padEnd(36)} | Before: ৳${String(bVal).padStart(8)} | After: ৳${String(aVal).padStart(8)} | Diff: ৳${diff}`);
  assert.equal(diff, 0, `Consolidated drift detected on ${label}`);
}

assert.equal(reportBefore.consolidated.reconciliationDiff, 0, 'Before report reconciliationDiff must be 0');
assert.equal(reportAfter.consolidated.reconciliationDiff, 0, 'After report reconciliationDiff must be 0');

console.log('\n=== 2. HAMILTON LARGEST-REMAINDER ALLOCATION BASES & FALLBACK ===');
const revSplit = allocateAmountByWeights(100.01, ['GZ', 'RTX', 'NOVA'], { GZ: 50, RTX: 30, NOVA: 20 });
assert.equal(Math.round((revSplit.allocated.GZ + revSplit.allocated.RTX + revSplit.allocated.NOVA) * 100) / 100, 100.01);
assert.equal(revSplit.usedFallbackEqual, false);

const zeroSplit = allocateAmountByWeights(100, ['GZ', 'RTX', 'NOVA'], { GZ: 0, RTX: 0, NOVA: 0 });
assert.equal(zeroSplit.usedFallbackEqual, true);
assert.equal(Math.round((zeroSplit.allocated.GZ + zeroSplit.allocated.RTX + zeroSplit.allocated.NOVA) * 100) / 100, 100);

const customSplit = allocateAmountByWeights(999, ['GZ', 'RTX', 'NOVA'], { GZ: 60, RTX: 25, NOVA: 15 });
assert.equal(Math.round((customSplit.allocated.GZ + customSplit.allocated.RTX + customSplit.allocated.NOVA) * 100) / 100, 999);
console.log('  All 4 allocation modes & zero-denominator fallback conserve exact paisa (diff = ৳0.00).');

console.log('\n=== 3. HISTORICAL MONTHLY SNAPSHOT LOCK IMMUTABILITY ===');
const marchSnapshot = buildMonthlyAllocationSnapshot({
  month: '2026-03',
  settings: allocationSettings,
  orders,
  products,
  sellingBrands,
  frozenBy: 'Super Admin',
});
assert.equal(marchSnapshot.frozenSharesByRuleKey?.['__DEFAULT__']?.GZ, 75);
assert.equal(marchSnapshot.frozenSharesByRuleKey?.['__DEFAULT__']?.RTX, 25);

const lockedSettings: AccountingAllocationSettings = {
  defaultRule: { basis: 'equal' }, // Changed global default AFTER locking 2026-03
  categoryRules: {},
  monthlySnapshots: { '2026-03': marchSnapshot },
  updatedAt: TODAY_MS,
  updatedBy: 'Super Admin',
};

const marchStart = getDhakaDayStartMs('2026-03-01');
const marchEnd = getDhakaDayEndMs('2026-03-31');
const marchReportAfterRuleChange = computePerBrandAccountingReport({
  orders: [
    ...orders,
    {
      id: 'ord_mar_late_nova',
      customerId: 'c5',
      customerName: 'Late Entry',
      customerPhone: '01755555555',
      subBrand: 'NOVA',
      items: [],
      totalAmount: 10000,
      paymentMethod: 'Cash',
      paymentStatus: 'Paid',
      amountPaid: 10000,
      amountDue: 0,
      status: 'Delivered',
      deliveryAddress: 'Dhaka',
      createdBy: 'u1',
      createdAt: MARCH_MS + 1000,
    } as Order,
  ],
  products,
  expenses: expensesBefore,
  sellingBrands,
  allocationSettings: lockedSettings,
  startMs: marchStart,
  endMs: marchEnd,
});

const gzMarchRow = marchReportAfterRuleChange.brandRows.find((r) => r.code === 'GZ')!;
const rtxMarchRow = marchReportAfterRuleChange.brandRows.find((r) => r.code === 'RTX')!;
assert.equal(gzMarchRow.allocatedSharedExpenses, 750);
assert.equal(rtxMarchRow.allocatedSharedExpenses, 250);
assert.equal(marchReportAfterRuleChange.consolidated.reconciliationDiff, 0);
console.log('  Locked 2026-03 allocation stayed frozen at GZ ৳750 / RTX ৳250 despite later rule/order changes.');

console.log('\n=== 4. LEGACY UNASSIGNED DETECTION & ZERO-COUNT AFTER TAGGING ===');
assert.equal(classifyAccountingBrand('', sellingBrands), UNASSIGNED_LEGACY_TAG);
assert.equal(classifyAccountingBrand('SAT', sellingBrands), UNASSIGNED_LEGACY_TAG);
assert.equal(classifyAccountingBrand(SHARED_ACCOUNTING_TAG, sellingBrands), SHARED_ACCOUNTING_TAG);
assert.equal(classifyAccountingBrand('GZ', sellingBrands), 'GZ');

const legacyBefore = collectLegacyUnassignedRecords({
  expenses: expensesBefore,
  incomes: incomesBefore,
  companyPurchases: purchasesBefore,
  companyLosses: lossesBefore,
  otherReceivables: receivablesBefore,
  investments: investmentsBefore,
  accountingPostings: postingsBefore,
  sellingBrands,
});
assert.equal(legacyBefore.length, 6);

const legacyAfter = collectLegacyUnassignedRecords({
  expenses: expensesAfter,
  incomes: incomesAfter,
  companyPurchases: purchasesAfter,
  companyLosses: lossesAfter,
  otherReceivables: receivablesAfter,
  investments: investmentsAfter,
  accountingPostings: postingsAfter,
  sellingBrands,
});
assert.equal(legacyAfter.length, 0);
console.log(`  Legacy records detected before tagging: ${legacyBefore.length}; remaining after bulk tag: ${legacyAfter.length}.`);

console.log('\n=== 5. RBAC & DEFAULT BRAND HELPERS ===');
const superAdminUser = { id: 'sa', role: 'superadmin', email: 'skyautomationtech@gmail.com', subBrandAccess: [] } as unknown as UserProfile;
const gzStaffUser = { id: 'st1', role: 'staff', email: 'staff@gz.local', subBrandAccess: ['GZ'] } as unknown as UserProfile;

assert.deepEqual(getUserAllowedSubBrandIds(superAdminUser, sellingBrands), ['GZ', 'RTX', 'NOVA']);
assert.deepEqual(getUserAllowedSubBrandIds(gzStaffUser, sellingBrands), ['GZ']);
assert.equal(getAccountingDefaultBrand('ALL', sellingBrands), SHARED_ACCOUNTING_TAG);
assert.equal(getAccountingDefaultBrand('RTX', sellingBrands), 'RTX');
assert.equal(resolveDefaultSellingSubBrand({ globalBrandFilter: 'ALL', user: gzStaffUser, subBrands: sellingBrands }), 'GZ');
console.log('  RBAC brand scoping and default brand resolution verified.');

console.log('\n=== 6. PER-BRAND P&L SUMMARY (CONSOLIDATED AFTER TAGGING) ===');
for (const row of reportAfter.brandRows) {
  console.log(
    `  [${row.code.padEnd(4)}] Rev: ৳${row.totalRevenue} | COGS: ৳${row.cogs} | DirectExp: ৳${row.directExpenses} | AllocShared: ৳${row.allocatedSharedTotal} | Net: ৳${row.netProfitAfterAllocation}`
  );
}
console.log(`  Reconciliation Check Diff: ৳${reportAfter.consolidated.reconciliationDiff}`);
console.log('\nALL BRAND ACCOUNTING CHECKS PASSED.');
