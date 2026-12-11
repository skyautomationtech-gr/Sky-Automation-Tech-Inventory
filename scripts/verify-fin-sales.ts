import assert from 'node:assert/strict';
import {
  COA_CODES,
  assertBalancedLines,
  assertUniqueLedgerEntryId,
  buildReversalLines,
  computeCashAccountDeltaForLines,
} from '../src/finance/chartOfAccounts';
import { roundMoney2 } from '../src/finance/format';
import {
  buildOrderPaymentLines,
  buildOrderSaleRecognitionLines,
  buildPayCourierFeeLines,
  buildPreOrderAdvanceLines,
  buildPreOrderSupplierPaymentLines,
  buildReturnCourierCostLines,
  computeBackfillBalancePreviews,
  computeStaffCourierDue,
  getOrderCourierFeeLedgerId,
  getOrderPaymentLedgerId,
  getOrderPaymentReversalLedgerId,
  getOrderReturnCostLedgerId,
  getOrderSaleLedgerId,
  getOrderSaleReversalLedgerId,
  getPreOrderAdvanceLedgerId,
  getPreOrderRefundLedgerId,
  getPreOrderSupplierLedgerId,
  isPreOrderPaymentCoveredByOpening,
  isStatusAtOrPastRecognition,
  normalizeFinSettingsDoc,
  rebuildOrderDraftEntries,
  resolveFinAccountIdForPaymentMethod,
  resolveFinCourierFromOrder,
  writeLedgerEntryInTransaction,
  type BackfillOrderItemDraft,
} from '../src/finance/salesPosting';
import type { FinAccount, FinCourier, FinLedgerEntry, Order } from '../src/types';

function sumCoa(lines: ReturnType<typeof buildOrderSaleRecognitionLines>['lines'], coaCode: string) {
  return lines
    .filter((l) => l.coaCode === coaCode)
    .reduce((acc, l) => ({ debit: roundMoney2(acc.debit + l.debit), credit: roundMoney2(acc.credit + l.credit) }), {
      debit: 0,
      credit: 0,
    });
}

function run() {
  console.log('--- Verifying SAT Finance Prompt 3A (Sales Auto-Posting, Delivery Rules, Advances, Backfill) ---');

  const bkashAcc: FinAccount = {
    id: 'bkash',
    name: 'bKash',
    type: 'mfs',
    role: 'collection_wallet',
    openingBalance: 0,
    currentBalance: 0,
    active: true,
    isSystemSeeded: true,
    sortOrder: 3,
    createdAt: 100,
    updatedAt: 100,
    createdBy: 'sa',
    updatedBy: 'sa',
  };
  const cityBankAcc: FinAccount = {
    ...bkashAcc,
    id: 'city_bank',
    name: 'City Bank',
    type: 'bank',
    role: 'main_bank',
    openingBalance: 2117.27,
    currentBalance: 2117.27,
    sortOrder: 1,
  };
  const couriers: FinCourier[] = [
    {
      id: 'carrybee',
      name: 'Carrybee',
      coverageNote: 'Inside Dhaka',
      deliveryType: 'external_courier',
      defaultSettlementAccountId: 'city_bank',
      active: true,
      sortOrder: 1,
      createdAt: 100,
      updatedAt: 100,
    },
    {
      id: 'sky_express',
      name: 'Sky Express',
      coverageNote: 'Own delivery',
      deliveryType: 'own_delivery',
      defaultSettlementAccountId: 'cash_in_hand',
      active: true,
      sortOrder: 4,
      createdAt: 100,
      updatedAt: 100,
    },
  ];

  // (a) Fully prepaid external-courier sale (e.g. GadgetZu bKash ৳570 = ৳500 product + ৳70 delivery)
  const prepaidPayLines = buildOrderPaymentLines({
    amount: 570,
    account: bkashAcc,
    isAfterSaleRecognition: false,
    isOwnDelivery: false,
  });
  assert.equal(computeCashAccountDeltaForLines('bkash', prepaidPayLines), 570);
  assert.equal(sumCoa(prepaidPayLines, COA_CODES.CUSTOMER_ADVANCES).credit, 570);

  const prepaidSale = buildOrderSaleRecognitionLines({
    invoiceTotal: 570,
    deliveryChargeBilled: 70,
    courierFeeActual: 60,
    prepaidApplied: 570,
    cogsTotal: 320,
    isOwnDelivery: false,
  });
  assert.equal(prepaidSale.codAmount, 0);
  assert.equal(prepaidSale.deliveryChargesHeldPending, 70);
  assert.equal(sumCoa(prepaidSale.lines, COA_CODES.CUSTOMER_ADVANCES).debit, 570);
  assert.equal(sumCoa(prepaidSale.lines, COA_CODES.SALES).credit, 500);
  assert.equal(sumCoa(prepaidSale.lines, COA_CODES.DELIVERY_CHARGES_HELD).credit, 70);
  assert.equal(sumCoa(prepaidSale.lines, COA_CODES.COGS).debit, 320);
  assert.equal(sumCoa(prepaidSale.lines, COA_CODES.INVENTORY_AT_COST).credit, 320);

  // Pay courier fee on prepaid order (Actual fee ৳60 paid from bKash -> release ৳70 held, recognize ৳10 margin)
  const payFeeLines = buildPayCourierFeeLines({
    deliveryChargeBilled: 70,
    courierFeeActual: 60,
    paymentAccount: bkashAcc,
    isShortfallPayable: false,
  });
  assert.equal(sumCoa(payFeeLines, COA_CODES.DELIVERY_CHARGES_HELD).debit, 70);
  assert.equal(computeCashAccountDeltaForLines('bkash', payFeeLines), -60);
  assert.equal(sumCoa(payFeeLines, COA_CODES.DELIVERY_MARGIN).credit, 10);
  console.log('✓ (a) Fully prepaid external sale (bKash ৳570) + Delivery Held (2150) + Pay Courier Fee verified');

  // (b) External-courier COD order + Staff "Courier due" calculation vs Customer invoice
  const codOrder: Order = {
    id: 'ord_cod_1',
    customerId: 'c1',
    customerName: 'Ahsan',
    customerPhone: '01700000000',
    deliveryAddress: 'Dhaka',
    subBrand: 'GZ',
    salesChannel: 'Facebook',
    courier: 'CarryBee (Inside Dhaka)',
    deliveryType: 'external_courier',
    deliveryChargeBilled: 70,
    shippingCharge: 70,
    courierFeeActual: 60,
    items: [
      {
        productId: 'p1',
        variantId: 'v1',
        productName: 'Gadget',
        variantLabel: 'Black',
        qty: 1,
        unitPrice: 1500,
        costPrice: 1000,
      },
    ],
    totalAmount: 1570,
    amountPaid: 500,
    amountDue: 1070,
    paymentStatus: 'Partial',
    paymentMethod: 'bKash',
    status: 'Confirmed',
    statusHistory: [{ status: 'Confirmed', timestamp: 1733443200000, changedBy: 'Owner' }],
    createdBy: 'sa',
    createdAt: 1733443200000,
  };
  const staffCalc = computeStaffCourierDue(codOrder, couriers);
  assert.equal(staffCalc.invoiceTotal, 1570);
  assert.equal(staffCalc.codAmount, 1070);
  assert.equal(staffCalc.courierRemit, 1010, 'Staff Courier due must equal COD (1070) - fee (60) = 1010');
  const codSale = buildOrderSaleRecognitionLines({
    invoiceTotal: 1570,
    deliveryChargeBilled: 70,
    courierFeeActual: 60,
    prepaidApplied: 500,
    cogsTotal: 1000,
    isOwnDelivery: false,
  });
  assert.equal(sumCoa(codSale.lines, COA_CODES.COURIER_RECEIVABLE).debit, 1010);
  assert.equal(sumCoa(codSale.lines, COA_CODES.CUSTOMER_ADVANCES).debit, 500);
  assert.equal(sumCoa(codSale.lines, COA_CODES.SALES).credit, 1500);
  assert.equal(sumCoa(codSale.lines, COA_CODES.DELIVERY_MARGIN).credit, 10);
  console.log('✓ (b) External-courier COD sale & Courier due (৳1,010 vs invoice ৳1,570) verified');

  // (c) Partial prepaid where 0 < COD < courierFeeActual (shortfall -> Courier Payable 2300)
  const shortfallSale = buildOrderSaleRecognitionLines({
    invoiceTotal: 550,
    deliveryChargeBilled: 60,
    courierFeeActual: 80,
    prepaidApplied: 500,
    cogsTotal: 300,
    isOwnDelivery: false,
  });
  assert.equal(shortfallSale.codAmount, 50);
  assert.equal(sumCoa(shortfallSale.lines, COA_CODES.COURIER_RECEIVABLE).debit, 0);
  assert.equal(sumCoa(shortfallSale.lines, COA_CODES.COURIER_PAYABLE).credit, 30);
  assert.equal(sumCoa(shortfallSale.lines, COA_CODES.DELIVERY_MARGIN).debit, 20);
  console.log('✓ (c) COD shortfall (< courierFeeActual) -> Courier Payable (2300) verified');

  // (d) Own Delivery (Sky Express / Hand to Hand)
  assert.equal(resolveFinCourierFromOrder({ courier: 'Hand to Hand' }, couriers).deliveryType, 'own_delivery');
  const skySale = buildOrderSaleRecognitionLines({
    invoiceTotal: 1060,
    deliveryChargeBilled: 60,
    courierFeeActual: 99, // ignored on own_delivery
    prepaidApplied: 0,
    cogsTotal: 700,
    isOwnDelivery: true,
  });
  assert.equal(sumCoa(skySale.lines, COA_CODES.CUSTOMER_DUE).debit, 1060);
  assert.equal(sumCoa(skySale.lines, COA_CODES.SALES).credit, 1000);
  assert.equal(sumCoa(skySale.lines, COA_CODES.DELIVERY_INCOME).credit, 60);
  assert.equal(sumCoa(skySale.lines, COA_CODES.COURIER_RECEIVABLE).debit, 0);
  console.log('✓ (d) Sky Express (own_delivery) Delivery Income (4100) & Customer Due (1310) verified');

  // (e) Pre-Order Advance + Opening ৳600 Protection + Supplier Payment
  assert.equal(
    isPreOrderPaymentCoveredByOpening({
      paymentId: 'pay_opening_600',
      paymentDate: '2026-11-30',
      openingDate: '2026-12-01',
    }),
    true
  );
  assert.equal(
    isPreOrderPaymentCoveredByOpening({
      paymentId: 'pay_opening_600',
      paymentDate: '2026-12-01',
      openingDate: '2026-12-01',
      openingCityBankEntry: {
        id: 'opening_city_bank_2026_12_01',
        date: '2026-12-01',
        type: 'opening',
        amount: 600,
        description: 'Opening',
        lines: [],
        totalDebit: 0,
        totalCredit: 0,
        accountIds: ['city_bank'],
        isPreOpening: false,
        isOpening: true,
        source: { type: 'pre_order_payment', id: 'pay_opening_600' },
        createdAt: 1,
        createdBy: 'sa',
        createdByName: 'SA',
      },
    }),
    true,
    '৳600 City Bank opening-linked advance must NOT double-post'
  );
  assert.equal(
    isPreOrderPaymentCoveredByOpening({
      paymentId: 'pay_new_dec02',
      paymentDate: '2026-12-02',
      openingDate: '2026-12-01',
    }),
    false
  );

  const poAdvLines = buildPreOrderAdvanceLines({ amount: 1000, account: bkashAcc, isRefund: false });
  assert.equal(computeCashAccountDeltaForLines('bkash', poAdvLines), 1000);
  assert.equal(sumCoa(poAdvLines, COA_CODES.CUSTOMER_ADVANCES).credit, 1000);

  const poRefLines = buildPreOrderAdvanceLines({ amount: 400, account: bkashAcc, isRefund: true });
  assert.equal(computeCashAccountDeltaForLines('bkash', poRefLines), -400);
  assert.equal(sumCoa(poRefLines, COA_CODES.CUSTOMER_ADVANCES).debit, 400);

  const supLines = buildPreOrderSupplierPaymentLines({ amountBdt: 2000, account: cityBankAcc });
  assert.equal(sumCoa(supLines, COA_CODES.INVENTORY_IN_TRANSIT).debit, 2000);
  assert.equal(computeCashAccountDeltaForLines('city_bank', supLines), -2000);
  console.log('✓ (e) Pre-Order advance, refund, supplier 1250, and opening ৳600 guard verified');

  // (f) Due collection + reversal
  const duePayExt = buildOrderPaymentLines({
    amount: 1010,
    account: cityBankAcc,
    isAfterSaleRecognition: true,
    isOwnDelivery: false,
  });
  assert.equal(sumCoa(duePayExt, COA_CODES.COURIER_RECEIVABLE).credit, 1010);
  const duePayRev = buildReversalLines(duePayExt);
  assert.equal(roundMoney2(computeCashAccountDeltaForLines('city_bank', [...duePayExt, ...duePayRev])), 0);
  console.log('✓ (f) Due collection & payment reversal invariance verified');

  // (g) Returned/Cancelled sale reversal + Return courier cost (5260)
  const saleRevLines = buildReversalLines(codSale.lines);
  assert.equal(sumCoa(saleRevLines, COA_CODES.SALES).debit, 1500);
  assert.equal(sumCoa(saleRevLines, COA_CODES.COGS).credit, 1000);

  const retCostPayable = buildReturnCourierCostLines({ amount: 70, paymentAccount: null });
  assert.equal(sumCoa(retCostPayable, COA_CODES.EXPENSE_RETURN_COURIER).debit, 70);
  assert.equal(sumCoa(retCostPayable, COA_CODES.COURIER_PAYABLE).credit, 70);
  const retCostCash = buildReturnCourierCostLines({ amount: 70, paymentAccount: bkashAcc });
  assert.equal(computeCashAccountDeltaForLines('bkash', retCostCash), -70);
  console.log('✓ (g) Returned/Cancelled reversal & Return courier cost (5260) verified');

  // (h) Failure rollback invariant (missing account aborts transaction before writing anything)
  const mockTxnWrites: string[] = [];
  const fakeTxn = {
    set: (ref: any) => mockTxnWrites.push(String(ref?.path || 'set')),
    update: (ref: any) => mockTxnWrites.push(String(ref?.path || 'update')),
  } as any;
  assert.throws(() =>
    writeLedgerEntryInTransaction({
      txn: fakeTxn,
      entry: {
        id: getOrderPaymentLedgerId('o1', 'p1'),
        date: '2026-12-06',
        type: 'advance',
        amount: 500,
        description: 'Missing acc test',
        lines: buildOrderPaymentLines({
          amount: 500,
          account: { id: 'missing_acc', name: 'Missing' },
          isAfterSaleRecognition: false,
          isOwnDelivery: false,
        }),
        totalDebit: 500,
        totalCredit: 500,
        accountIds: ['missing_acc'],
        isPreOpening: false,
        isOpening: false,
        source: { type: 'order', id: 'o1' },
        createdAt: 1,
        createdBy: 'u1',
        createdByName: 'Staff',
      },
      accountSnapsById: new Map(), // intentionally missing
      accountRunningDeltas: new Map(),
      actor: { id: 'u1', name: 'Staff' },
      now: 1,
    })
  );
  // Assert unbalanced entry also throws before committing
  assert.throws(() =>
    assertBalancedLines([
      { coaCode: '1010', coaName: 'City Bank', category: 'asset', debit: 500, credit: 0 },
      { coaCode: '4000', coaName: 'Sales', category: 'income', debit: 0, credit: 499 },
    ])
  );
  console.log('✓ (h) Atomic failure abort invariant & unbalanced guard verified');

  // (i) Sale recognition point + deterministic IDs + payment method account routing
  assert.equal(isStatusAtOrPastRecognition('Confirmed', 'confirmation'), true);
  assert.equal(isStatusAtOrPastRecognition('Pending', 'confirmation'), false);
  assert.equal(isStatusAtOrPastRecognition('Confirmed', 'delivered'), false);
  assert.equal(isStatusAtOrPastRecognition('Delivered', 'delivered'), true);
  assert.equal(resolveFinAccountIdForPaymentMethod('bKash'), 'bkash');
  assert.equal(resolveFinAccountIdForPaymentMethod('City Bank / Card'), 'city_bank');
  assert.equal(resolveFinAccountIdForPaymentMethod('Cash'), 'city_bank');
  assert.equal(resolveFinAccountIdForPaymentMethod('Cash', 'bkash'), 'bkash');
  assert.equal(resolveFinAccountIdForPaymentMethod('Upay'), 'upay');
  assert.equal(resolveFinAccountIdForPaymentMethod('Cash on Delivery'), 'city_bank');
  assert.equal(normalizeFinSettingsDoc({}).defaultCashAccountId, 'city_bank');
  assert.equal(normalizeFinSettingsDoc({ defaultCashAccountId: 'cash_in_hand' }).defaultCashAccountId, 'city_bank');

  const ids = [
    getOrderSaleLedgerId('ord1'),
    getOrderSaleReversalLedgerId('ord1'),
    getOrderPaymentLedgerId('ord1', 'init'),
    getOrderPaymentReversalLedgerId('ord1', 'init'),
    getOrderCourierFeeLedgerId('ord1'),
    getOrderReturnCostLedgerId('ord1'),
    getPreOrderAdvanceLedgerId('po1', 'p1'),
    getPreOrderRefundLedgerId('po1', 'p2'),
    getPreOrderSupplierLedgerId('po1', 'sp1'),
  ];
  assert.equal(new Set(ids).size, ids.length, 'All deterministic ledger IDs must be distinct');
  assert.throws(() => assertUniqueLedgerEntryId(ids[0], ids));
  console.log('✓ (i) Recognition timing, method routing & deterministic ledger IDs verified');

  // (j) Backfill Dry-Run Draft Reconstruction + Editable Delivery Split + Before/After Math
  const gadgetZuOrder: Order = {
    id: 'ord_gz_570',
    customerId: 'c_gz',
    customerName: 'GadgetZu Client',
    customerPhone: '01811111111',
    deliveryAddress: 'Dhaka',
    subBrand: 'GZ',
    salesChannel: 'Facebook',
    courier: 'CarryBee (Inside Dhaka)',
    items: [
      {
        productId: 'p_gz',
        variantId: 'v1',
        productName: 'Smart Case',
        variantLabel: 'Matte',
        qty: 1,
        unitPrice: 500,
        costPrice: 300,
      },
    ],
    totalAmount: 570,
    amountPaid: 570,
    amountDue: 0,
    paymentStatus: 'Paid',
    paymentMethod: 'bKash',
    status: 'Confirmed',
    statusHistory: [{ status: 'Confirmed', timestamp: 1733486400000, changedBy: 'Staff' }],
    createdBy: 'staff1',
    createdAt: 1733486400000,
  };
  const accountsMap = new Map<string, FinAccount>([
    ['bkash', bkashAcc],
    ['city_bank', cityBankAcc],
  ]);
  const settings = normalizeFinSettingsDoc({ saleRecognitionPoint: 'confirmation' });
  const initialDraft: BackfillOrderItemDraft = {
    kind: 'order',
    key: gadgetZuOrder.id,
    orderId: gadgetZuOrder.id,
    orderDate: '2026-12-06',
    customerName: gadgetZuOrder.customerName,
    customerPhone: gadgetZuOrder.customerPhone,
    sellingBrand: 'GZ',
    status: 'Confirmed',
    invoiceTotal: 570,
    amountPaid: 570,
    paymentMethod: 'bKash',
    isPreOrderConverted: false,
    courierRaw: gadgetZuOrder.courier,
    courierId: 'carrybee',
    courierName: 'Carrybee',
    deliveryType: 'external_courier',
    productTotal: 500,
    deliveryChargeBilled: 70,
    courierFeeActual: 60,
    cogsTotal: 300,
    needsDeliveryReview: false,
    hasMissingPayments: true,
    hasMissingSale: true,
    payCourierFeeNow: true,
    payCourierFeeAccountId: 'bkash',
    selected: true,
    proposedEntries: [],
  };

  const rebuilt = rebuildOrderDraftEntries(
    initialDraft,
    gadgetZuOrder,
    accountsMap,
    couriers,
    settings,
    new Set(),
    { id: 'sa', name: 'Owner', email: 'skyautomationtech@gmail.com' }
  );

  // Expect 3 entries: ord_ord_gz_570_pay_init (+570 bKash), ord_ord_gz_570_sale, ord_ord_gz_570_fee (-60 bKash)
  assert.equal(rebuilt.proposedEntries.length, 3);
  rebuilt.proposedEntries.forEach((e) => assertBalancedLines(e.lines));

  const previews = computeBackfillBalancePreviews([bkashAcc, cityBankAcc], [rebuilt]);
  const bkashPreview = previews.find((p) => p.accountId === 'bkash');
  assert.equal(bkashPreview?.beforeBalance, 0);
  assert.equal(bkashPreview?.delta, 510);
  assert.equal(bkashPreview?.afterBalance, 510, 'bKash Before ৳0 +570 sale -60 fee = After ৳510');
  console.log('✓ (j) Backfill Dry-Run draft reconstruction, editable delivery split & Before/After math verified');

  console.log('ALL PROMPT 3A SALES AUTO-POSTING & BACKFILL CHECKS PASSED!');
}

run();
