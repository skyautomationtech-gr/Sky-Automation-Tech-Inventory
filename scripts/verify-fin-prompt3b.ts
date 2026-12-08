import assert from 'node:assert/strict';
import {
  COA_CODES,
  assertBalancedLines,
} from '../src/finance/chartOfAccounts';
import {
  buildCourierSettlementLines,
  buildDisputeReceivedLaterLines,
  buildDisputeWriteOffLines,
  buildPayCourierPayableLines,
  computeOrderSettlementSnapshot,
  getCourierSettlementReversalId,
  getOrderSettlementLedgerId,
} from '../src/finance/courierSettlement';
import {
  buildCustomerDueBreakdown,
  computeOrderProductDueExcludingDelivery,
  computeSalesCollectionAnalyticsFromLedger,
  resolveSalesDatePresetRange,
} from '../src/finance/salesAnalytics';
import { buildPayCourierFeeLines, buildReturnCourierCostLines } from '../src/finance/salesPosting';
import { formatDigits, parseFlexibleNumber } from '../src/finance/format';
import { buildPaymentTxnLockId, mergeWithDefaultRolePermissions } from '../src/preOrders/constants';
import { buildSidebarGroups } from '../src/navigation/sidebarConfig';
import type { FinAccount, FinCourier, FinLedgerEntry, Order, PreOrder, UserProfile } from '../src/types';

function sumDrCr(lines: Array<{ debit: number; credit: number }>) {
  const dr = Math.round(lines.reduce((s, l) => s + l.debit, 0) * 100) / 100;
  const cr = Math.round(lines.reduce((s, l) => s + l.credit, 0) * 100) / 100;
  return { dr, cr };
}

function run() {
  console.log('=== Verifying Finance Prompt 3B (Courier Settlement, Customer Due, Sales & Collection) ===');

  const bankAcc: FinAccount = {
    id: 'city_bank',
    name: 'City Bank',
    type: 'bank',
    role: 'main_bank',
    openingBalance: 10000,
    currentBalance: 10000,
    active: true,
    isSystemSeeded: true,
    sortOrder: 1,
    createdAt: 1,
    updatedAt: 1,
    createdBy: 'sa',
    updatedBy: 'sa',
  };

  const cashAcc: FinAccount = {
    ...bankAcc,
    id: 'cash_in_hand',
    name: 'Cash in Hand',
    type: 'cash',
    role: 'cash',
  };

  const couriers: FinCourier[] = [
    {
      id: 'carrybee',
      name: 'Carrybee',
      coverageNote: 'Nationwide',
      deliveryType: 'external_courier',
      defaultSettlementAccountId: 'city_bank',
      active: true,
      sortOrder: 1,
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: 'sky_express',
      name: 'Sky Express',
      coverageNote: 'Own delivery',
      deliveryType: 'own_delivery',
      defaultSettlementAccountId: 'cash_in_hand',
      active: true,
      sortOrder: 4,
      createdAt: 1,
      updatedAt: 1,
    },
  ];

  // ------------------------------------------------------------------
  // 1. COURIER SETTLEMENT: Exact, Fee Variance, Shortfall Dispute, Overpayment
  // ------------------------------------------------------------------
  // 1a. Exact settlement: COD 570, booked fee 70, actual fee 70, received 500
  const exact = buildCourierSettlementLines({
    codAmount: 570,
    bookedCourierFee: 70,
    actualCourierFee: 70,
    actualReceived: 500,
    destinationAccount: bankAcc,
    orderLabel: 'GZ-INV-1001',
    courierName: 'Carrybee',
  });
  assert.equal(exact.resultStatus, 'settled');
  assert.equal(exact.shortfallAmount, 0);
  assert.equal(exact.excessAmount, 0);
  assert.deepEqual(sumDrCr(exact.lines), { dr: 500, cr: 500 });
  assert.equal(exact.lines.find((l) => l.coaCode === COA_CODES.COURIER_RECEIVABLE)?.credit, 500);

  // 1b. Fee variance: booked fee 70 vs actual 60, received 510 -> +10 Delivery Margin (4200)
  const feeVar = buildCourierSettlementLines({
    codAmount: 570,
    bookedCourierFee: 70,
    actualCourierFee: 60,
    actualReceived: 510,
    destinationAccount: bankAcc,
    orderLabel: 'GZ-INV-1002',
    courierName: 'Carrybee',
  });
  assert.equal(feeVar.resultStatus, 'settled');
  assert.deepEqual(sumDrCr(feeVar.lines), { dr: 510, cr: 510 });
  assert.equal(feeVar.lines.find((l) => l.coaCode === COA_CODES.DELIVERY_MARGIN)?.credit, 10);

  // 1c. Short payment: COD 570, fee 70 -> remit 500, actual received 450 -> Disputed 50 stays in 1300
  const shortPay = buildCourierSettlementLines({
    codAmount: 570,
    bookedCourierFee: 70,
    actualCourierFee: 70,
    actualReceived: 450,
    destinationAccount: bankAcc,
    orderLabel: 'GZ-INV-1003',
    courierName: 'Carrybee',
  });
  assert.equal(shortPay.resultStatus, 'disputed');
  assert.equal(shortPay.shortfallAmount, 50);
  assert.equal(shortPay.lines.find((l) => l.coaCode === COA_CODES.COURIER_RECEIVABLE)?.credit, 450);
  assertBalancedLines(shortPay.lines);

  // 1d. Dispute resolution: received later vs write-off
  const recLater = buildDisputeReceivedLaterLines({
    shortfallExpected: 50,
    receivedAmount: 50,
    destinationAccount: bankAcc,
    orderLabel: 'GZ-INV-1003',
    courierName: 'Carrybee',
  });
  assert.equal(recLater.resolved, true);
  assert.equal(recLater.remainingShortfall, 0);
  assertBalancedLines(recLater.lines);

  assert.throws(() =>
    buildDisputeWriteOffLines({
      shortfallAmount: 50,
      orderLabel: 'GZ-INV-1003',
      courierName: 'Carrybee',
      reason: '   ',
    })
  );
  const writeOff = buildDisputeWriteOffLines({
    shortfallAmount: 50,
    orderLabel: 'GZ-INV-1003',
    courierName: 'Carrybee',
    reason: 'Lost parcel deduction confirmed',
  });
  assert.equal(writeOff[0].coaCode, COA_CODES.LOSS_COURIER_SHORTFALL);
  assert.equal(writeOff[0].debit, 50);
  assert.equal(writeOff[1].coaCode, COA_CODES.COURIER_RECEIVABLE);
  assert.equal(writeOff[1].credit, 50);

  // 1e. Overpayment: received 530 vs expected remit 500 -> excess 30 to Courier Payable (2300)
  const overPay = buildCourierSettlementLines({
    codAmount: 570,
    bookedCourierFee: 70,
    actualCourierFee: 70,
    actualReceived: 530,
    destinationAccount: bankAcc,
    orderLabel: 'GZ-INV-1004',
    courierName: 'Carrybee',
  });
  assert.equal(overPay.resultStatus, 'settled');
  assert.equal(overPay.excessAmount, 30);
  assert.equal(overPay.lines.find((l) => l.coaCode === COA_CODES.COURIER_PAYABLE)?.credit, 30);
  assertBalancedLines(overPay.lines);

  // 1f. Pay Courier Payable (2300), Prepaid Courier Fee (2150), and Return Cost (5260)
  const payPayable = buildPayCourierPayableLines({
    amount: 30,
    paymentAccount: bankAcc,
    courierName: 'Carrybee',
  });
  assert.equal(payPayable[0].coaCode, COA_CODES.COURIER_PAYABLE);
  assert.equal(payPayable[0].debit, 30);
  assertBalancedLines(payPayable);

  const prepaidFee = buildPayCourierFeeLines({
    deliveryChargeBilled: 80,
    courierFeeActual: 70,
    paymentAccount: cashAcc,
  });
  assertBalancedLines(prepaidFee);

  const returnFee = buildReturnCourierCostLines({
    amount: 60,
    paymentAccount: null, // booked to Courier Payable 2300
  });
  assert.equal(returnFee[0].coaCode, COA_CODES.EXPENSE_RETURN_COURIER);
  assert.equal(returnFee[1].coaCode, COA_CODES.COURIER_PAYABLE);
  assertBalancedLines(returnFee);

  // 1g. Deterministic IDs & Overdue Threshold
  assert.equal(getOrderSettlementLedgerId('order_abc_1'), 'ord_order_abc_1_settle');
  assert.equal(
    getCourierSettlementReversalId('ord_order_abc_1_settle'),
    'rev_ord_order_abc_1_settle'
  );
  const overdueOrder: Order = {
    id: 'ord_late',
    customerId: 'c1',
    customerName: 'Late Test',
    customerPhone: '01700000000',
    subBrand: 'GZ',
    salesChannel: 'Direct/WhatsApp',
    items: [],
    totalAmount: 570,
    shippingCharge: 70,
    deliveryChargeBilled: 70,
    courier: 'Carrybee',
    paymentMethod: 'Cash',
    paymentStatus: 'Due',
    amountPaid: 0,
    amountDue: 570,
    status: 'Delivered',
    statusHistory: [{ status: 'Delivered', timestamp: Date.UTC(2026, 10, 20, 6, 0, 0), changedBy: 'u1' }],
    deliveryAddress: 'Dhaka',
    createdBy: 'u1',
    createdAt: Date.UTC(2026, 10, 19, 6, 0, 0),
  };
  const snapLate = computeOrderSettlementSnapshot(overdueOrder, couriers, 7, '2026-12-06');
  assert.equal(snapLate.isOverdue, true);
  assert.equal(snapLate.settlementStatus, 'delivered_unsettled');
  console.log('✓ Courier Settlement accounting, dispute, overpayment, return & overdue threshold verified');

  // ------------------------------------------------------------------
  // 2. CUSTOMER DUE, COURIER COD EXCLUSION, BRAND ISOLATION & ADVANCES 2100
  // ------------------------------------------------------------------
  // Delivery charge must NEVER be included in product due
  assert.equal(
    computeOrderProductDueExcludingDelivery({
      totalAmount: 1070,
      amountPaid: 400,
      shippingCharge: 70,
      deliveryChargeBilled: 70,
    }),
    600
  );

  const dueOrderGz: Order = {
    ...overdueOrder,
    id: 'ord_due_gz',
    invoiceId: 'GZ-INV-2001',
    subBrand: 'GZ',
    courier: 'Sky Express',
    totalAmount: 1070,
    shippingCharge: 70,
    deliveryChargeBilled: 70,
    amountPaid: 200,
    amountDue: 870,
    createdAt: Date.UTC(2026, 10, 1, 6, 0, 0), // > 31 days vs 2026-12-06
  };
  const dueOrderRtxSamePhone: Order = {
    ...dueOrderGz,
    id: 'ord_due_rtx',
    invoiceId: 'RTX-INV-2001',
    subBrand: 'RTX',
    totalAmount: 550,
    shippingCharge: 50,
    deliveryChargeBilled: 50,
    amountPaid: 0,
    amountDue: 550,
    createdAt: Date.UTC(2026, 11, 4, 6, 0, 0), // 2 days old (0-7 bucket)
  };
  const activePo = {
    id: 'po_1',
    preOrderNumber: 'PO-0010',
    customerName: 'Advance User',
    customerPhone: '01800000000',
    customerAddress: 'Dhaka',
    subBrand: 'GZ',
    items: [],
    productName: 'Sample Pre-Order',
    qty: 1,
    sellingUnitPrice: 2000,
    subtotal: 2000,
    deliveryCharge: 0,
    discount: 0,
    totalAmount: 2000,
    advancePaid: 600,
    refundedAmount: 0,
    dueAmount: 1400,
    status: 'Order Confirmed',
    createdBy: 'u1',
    createdAt: Date.UTC(2026, 11, 2, 6, 0, 0),
  } as PreOrder;

  const dueBreakdown = buildCustomerDueBreakdown({
    orders: [overdueOrder, dueOrderGz, dueOrderRtxSamePhone],
    preOrders: [activePo],
    couriers,
    coa2100Balance: 600,
    todayIso: '2026-12-06',
  });
  // External courier Carrybee order is excluded from customerGroups and tallied in courierSummaries
  assert.equal(dueBreakdown.customerGroups.length, 2, 'Same customer across GZ & RTX must stay separate');
  assert.equal(dueBreakdown.totalCustomerDue, 1300); // (1000-200)=800 + (500-0)=500
  assert.equal(dueBreakdown.agingSummary.bucket31Plus, 800);
  assert.equal(dueBreakdown.agingSummary.bucket0_7, 500);
  assert.equal(dueBreakdown.courierSummaries.length, 1);
  assert.equal(dueBreakdown.totalCourierCodInTransit, 570);
  assert.equal(dueBreakdown.operationalAdvancesTotal, 600);
  assert.equal(dueBreakdown.advancesVariance, 0);

  // Payment duplicate TrxID lock
  assert.equal(buildPaymentTxnLockId('Cash', 'TRX123'), '');
  assert.equal(buildPaymentTxnLockId('bKash', ' trx-9988 '), 'BKASH_TRX-9988');
  console.log('✓ Customer Due (delivery-excluded, external COD isolated, GZ vs RTX separate, COA 2100 reconciled) verified');

  // ------------------------------------------------------------------
  // 3. SALES & COLLECTION ANALYTICS (SATURDAY WEEK, NETTING, NEGATIVE MARGIN)
  // ------------------------------------------------------------------
  // 2026-12-06 is a Sunday -> Saturday start of week must be 2026-12-05
  const weekRange = resolveSalesDatePresetRange('this_week', new Date(Date.UTC(2026, 11, 6, 12, 0, 0)));
  assert.equal(weekRange.startIso, '2026-12-05');
  assert.equal(weekRange.endIso, '2026-12-11');

  const saleEntryGz: FinLedgerEntry = {
    id: 'ord_s1_sale',
    date: '2026-12-06',
    type: 'sale',
    amount: 570,
    category: 'Sales Recognition',
    description: 'GZ Sale',
    sellingBrand: 'GZ',
    lines: [
      { coaCode: '1020', coaName: 'bKash', category: 'asset', debit: 570, credit: 0, cashAccountId: 'bkash' },
      { coaCode: COA_CODES.SALES, coaName: 'Sales Revenue', category: 'income', debit: 0, credit: 500 },
      { coaCode: COA_CODES.DELIVERY_INCOME, coaName: 'Delivery Income', category: 'income', debit: 0, credit: 70 },
      { coaCode: COA_CODES.COGS, coaName: 'COGS', category: 'expense', debit: 300, credit: 0 },
      { coaCode: COA_CODES.INVENTORY_AT_COST, coaName: 'Inventory', category: 'asset', debit: 0, credit: 300 },
    ],
    totalDebit: 870,
    totalCredit: 870,
    accountIds: ['bkash'],
    isPreOpening: false,
    isOpening: false,
    source: { type: 'order', id: 's1', customerName: 'Rahim' },
    createdAt: 1000,
    createdBy: 'sa',
    createdByName: 'Super Admin',
  };

  const lossSaleEntryRtx: FinLedgerEntry = {
    ...saleEntryGz,
    id: 'ord_s2_sale',
    sellingBrand: 'RTX',
    lines: [
      { coaCode: '1000', coaName: 'Cash in Hand', category: 'asset', debit: 400, credit: 0, cashAccountId: 'cash_in_hand' },
      { coaCode: COA_CODES.SALES, coaName: 'Sales Revenue', category: 'income', debit: 0, credit: 400 },
      { coaCode: COA_CODES.COGS, coaName: 'COGS', category: 'expense', debit: 500, credit: 0 },
      { coaCode: COA_CODES.INVENTORY_AT_COST, coaName: 'Inventory', category: 'asset', debit: 0, credit: 500 },
    ],
    totalDebit: 900,
    totalCredit: 900,
    accountIds: ['cash_in_hand'],
    source: { type: 'order', id: 's2', customerName: 'Karim' },
  };

  const reversedOriginal: FinLedgerEntry = {
    ...saleEntryGz,
    id: 'ord_s3_sale',
    source: { type: 'order', id: 's3', customerName: 'Reversed' },
  };
  const reversalDoc: FinLedgerEntry = {
    ...saleEntryGz,
    id: 'rev_ord_s3_sale',
    type: 'reversal',
    reversesEntryId: 'ord_s3_sale',
  };

  const salesAnalyticsAll = computeSalesCollectionAnalyticsFromLedger({
    entries: [saleEntryGz, lossSaleEntryRtx, reversedOriginal, reversalDoc],
    reversedIds: new Set(),
    ordersById: new Map(),
    accounts: [bankAcc, cashAcc, { ...cashAcc, id: 'bkash', name: 'bKash' }],
    brandFilter: 'ALL',
  });
  assert.equal(salesAnalyticsAll.kpis.productSalesRevenue, 900);
  assert.equal(salesAnalyticsAll.kpis.cogs, 800);
  assert.equal(salesAnalyticsAll.kpis.grossProfit, 100);
  assert.equal(salesAnalyticsAll.kpis.collectedByAccount.bkash, 570);
  assert.equal(salesAnalyticsAll.kpis.collectedByAccount.cash_in_hand, 400);
  assert.equal(salesAnalyticsAll.kpis.belowCostCount, 1);
  assert.equal(salesAnalyticsAll.orderRows.find((r) => r.orderId === 's2')?.isBelowCost, true);

  const salesAnalyticsGz = computeSalesCollectionAnalyticsFromLedger({
    entries: [saleEntryGz, lossSaleEntryRtx, reversedOriginal, reversalDoc],
    reversedIds: new Set(),
    ordersById: new Map(),
    accounts: [bankAcc, cashAcc, { ...cashAcc, id: 'bkash', name: 'bKash' }],
    brandFilter: 'GZ',
  });
  assert.equal(salesAnalyticsGz.kpis.productSalesRevenue, 500);
  assert.equal(salesAnalyticsGz.kpis.grossProfit, 200);
  console.log('✓ Sales & Collection analytics (Saturday week, reversal netting, negative margin, brand split) verified');

  // ------------------------------------------------------------------
  // 4. BANGLA/ENGLISH DIGITS & RBAC
  // ------------------------------------------------------------------
  assert.equal(parseFlexibleNumber('১,২৩৪.৫০'), 1234.5);
  assert.equal(formatDigits('500', 'bn'), '৫০০');
  const perms = mergeWithDefaultRolePermissions(undefined);
  const superAdmin: UserProfile = {
    id: 'sa',
    name: 'SA',
    email: 'sa@test.com',
    role: 'superadmin',
    subBrandAccess: ['SAT', 'GZ', 'RTX'],
    active: true,
    createdAt: 1,
  };
  const adminUser: UserProfile = {
    ...superAdmin,
    id: 'adm',
    role: 'admin',
    permissionOverrides: { finView: true, finManage: true },
  };
  const saSidebar = buildSidebarGroups({ user: superAdmin, rolePermissions: perms });
  const admSidebar = buildSidebarGroups({ user: adminUser, rolePermissions: perms });
  const finItems = saSidebar.find((g) => g.id === 'finance')?.items.map((i) => i.tab) || [];
  assert.ok(finItems.includes('fin_courier'));
  assert.ok(finItems.includes('fin_customer_due'));
  assert.equal(admSidebar.some((g) => g.id === 'finance'), false);
  console.log('✓ Bangla/English parsing & Super Admin only access verified');

  console.log('ALL PROMPT 3B VERIFICATION CHECKS PASSED ✓');
}

run();
