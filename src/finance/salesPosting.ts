import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  where,
  type Transaction,
} from '../firebase/meteredFirestore';
import { db } from '../firebase/config';
import { handleFirestoreError, OperationType, sanitizeData } from '../firebase/sessionProfile';
import { getDhakaDayEndMs, getDhakaDayStartMs, getDhakaIsoDate } from '../utils/dhakaDate';
import type {
  FinAccount,
  FinAuditEntry,
  FinCourier,
  FinCourierDeliveryType,
  FinLedgerEntry,
  FinLedgerLine,
  FinSettings,
  Invoice,
  Order,
  PreOrder,
  PreOrderPayment,
  UserProfile,
} from '../types';
import {
  COA_CODES,
  assertBalancedLines,
  buildReversalLines,
  computeCashAccountDeltaForLines,
  extractAccountIdsFromLines,
  resolveCoaForCashAccount,
} from './chartOfAccounts';
import { calculateReservedOrderFinancials } from './orderReservations';
import { roundMoney2 } from './format';
import {
  FIN_COLLECTIONS,
  getDefaultFinSettings,
  getFinAccounts,
  getFinCouriers,
  getFinSettings,
  invalidateFinCache,
} from './finDb';
import {
  applyLedgerEntryToSummaryState,
  createSummaryMutableState,
  getFinSummaryDailyRef,
  readFinSummaryRefsInTransaction,
  writeFinSummaryStateInTransaction,
  type FinSummaryMutableState,
} from './finSummary';
import { FINANCE_OPENING_DATE } from './openingDefaults';

function sanitizeIdFragment(val: string, maxLen = 40): string {
  const cleaned = String(val || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (cleaned || 'id').slice(0, maxLen);
}

export function getOrderPaymentLedgerId(orderId: string, paymentKey: string): string {
  return `ord_${sanitizeIdFragment(orderId, 44)}_pay_${sanitizeIdFragment(paymentKey, 44)}`;
}

export function getOrderPaymentReversalLedgerId(orderId: string, paymentKey: string): string {
  return `rev_${getOrderPaymentLedgerId(orderId, paymentKey)}`.slice(0, 118);
}

export function getOrderSaleLedgerId(orderId: string): string {
  return `ord_${sanitizeIdFragment(orderId, 80)}_sale`;
}

export function getOrderSaleReversalLedgerId(orderId: string): string {
  return `rev_${getOrderSaleLedgerId(orderId)}`.slice(0, 118);
}

export function getOrderCourierFeeLedgerId(orderId: string): string {
  return `ord_${sanitizeIdFragment(orderId, 80)}_fee`;
}

export function getOrderReturnCostLedgerId(orderId: string): string {
  return `ord_${sanitizeIdFragment(orderId, 76)}_retfee`;
}

export function getPreOrderAdvanceLedgerId(preOrderId: string, paymentId: string): string {
  return `po_${sanitizeIdFragment(preOrderId, 44)}_adv_${sanitizeIdFragment(paymentId, 44)}`;
}

export function getPreOrderAdvanceReversalLedgerId(preOrderId: string, paymentId: string): string {
  return `rev_${getPreOrderAdvanceLedgerId(preOrderId, paymentId)}`.slice(0, 118);
}

export function getPreOrderRefundLedgerId(preOrderId: string, paymentId: string): string {
  return `po_${sanitizeIdFragment(preOrderId, 44)}_ref_${sanitizeIdFragment(paymentId, 44)}`;
}

export function getPreOrderSupplierLedgerId(preOrderId: string, paymentId: string): string {
  return `po_${sanitizeIdFragment(preOrderId, 44)}_sup_${sanitizeIdFragment(paymentId, 44)}`;
}

export function getPreOrderSupplierReversalLedgerId(preOrderId: string, paymentId: string): string {
  return `rev_${getPreOrderSupplierLedgerId(preOrderId, paymentId)}`.slice(0, 118);
}

export function isCodPaymentMethod(method?: string | null): boolean {
  const raw = String(method || '').trim().toLowerCase();
  return raw === 'cod' || raw.includes('cash on delivery');
}

export function resolveFinAccountIdForPaymentMethod(
  method?: string | null,
  preferredCashAccountId = 'city_bank'
): string {
  const safeCash =
    preferredCashAccountId && preferredCashAccountId !== 'cash_in_hand'
      ? preferredCashAccountId
      : 'city_bank';
  const raw = String(method || '').trim().toLowerCase();
  if (!raw) return safeCash;
  if (raw === 'cash' || raw.includes('cash in hand') || raw === 'cod' || raw.includes('cash on delivery')) {
    return safeCash;
  }
  if (raw.includes('upay')) return 'upay';
  if (raw.includes('bkash')) return 'bkash';
  if (raw.includes('nagad')) return 'nagad';
  if (raw.includes('rocket')) return 'rocket';
  if (raw.includes('redot')) return 'redotpay';
  if (raw.includes('bank') || raw.includes('city') || raw.includes('card')) return 'city_bank';
  return safeCash;
}

export interface ResolvedOrderCourier {
  courierId: string;
  courierName: string;
  deliveryType: FinCourierDeliveryType;
}

export function resolveFinCourierFromOrder(
  order: Pick<Order, 'courier' | 'courierId' | 'deliveryType'>,
  couriersList?: FinCourier[]
): ResolvedOrderCourier {
  const byId = order.courierId && couriersList?.find((c) => c.id === order.courierId);
  if (byId) {
    return {
      courierId: byId.id,
      courierName: byId.name,
      deliveryType: byId.deliveryType,
    };
  }
  const rawCourier = String(order.courier || '').trim();
  const lower = rawCourier.toLowerCase();

  if (
    order.deliveryType === 'own_delivery' ||
    order.courierId === 'sky_express' ||
    lower === 'hand to hand' ||
    lower.includes('sky express') ||
    lower.includes('own delivery')
  ) {
    return {
      courierId: 'sky_express',
      courierName: 'Sky Express',
      deliveryType: 'own_delivery',
    };
  }

  if (couriersList && couriersList.length > 0) {
    const matched = couriersList.find((c) => {
      const n = c.name.trim().toLowerCase();
      return lower === n || lower.includes(n) || n.includes(lower);
    });
    if (matched) {
      return {
        courierId: matched.id,
        courierName: matched.name,
        deliveryType: matched.deliveryType,
      };
    }
  }

  if (lower.includes('carrybee') || lower.includes('carry bee')) {
    return { courierId: 'carrybee', courierName: 'Carrybee', deliveryType: 'external_courier' };
  }
  if (lower.includes('steadfast')) {
    return { courierId: 'steadfast', courierName: 'Steadfast', deliveryType: 'external_courier' };
  }
  if (lower.includes('paperfly')) {
    return { courierId: 'paperfly', courierName: 'Paperfly', deliveryType: 'external_courier' };
  }
  return {
    courierId: order.courierId || 'carrybee',
    courierName: rawCourier || 'External Courier',
    deliveryType: order.deliveryType || 'external_courier',
  };
}

export function isStatusAtOrPastRecognition(
  status: string,
  recognitionPoint: 'confirmation' | 'delivered'
): boolean {
  if (recognitionPoint === 'delivered') {
    return status === 'Delivered';
  }
  return ['Confirmed', 'Packed', 'Shipped', 'Delivered'].includes(status);
}

export function computeOrderDeliveryBilled(order: Pick<Order, 'shippingCharge' | 'deliveryChargeBilled'>, invoice?: Pick<Invoice, 'shippingCharge'> | null): number {
  const raw =
    typeof order.deliveryChargeBilled === 'number'
      ? order.deliveryChargeBilled
      : typeof order.shippingCharge === 'number'
      ? order.shippingCharge
      : typeof invoice?.shippingCharge === 'number'
      ? invoice.shippingCharge
      : 0;
  return roundMoney2(Math.max(0, raw || 0));
}

export function computeOrderCourierFeeActual(
  order: Pick<Order, 'courierFeeActual' | 'shippingCharge' | 'deliveryChargeBilled' | 'courier' | 'courierId' | 'deliveryType'>,
  invoice?: Pick<Invoice, 'shippingCharge'> | null,
  couriersList?: FinCourier[]
): number {
  const resolved = resolveFinCourierFromOrder(order, couriersList);
  if (resolved.deliveryType === 'own_delivery') return 0;
  if (typeof order.courierFeeActual === 'number' && Number.isFinite(order.courierFeeActual)) {
    return roundMoney2(Math.max(0, order.courierFeeActual));
  }
  return computeOrderDeliveryBilled(order, invoice);
}

export function computeStaffCourierDue(
  order: Pick<
    Order,
    | 'totalAmount'
    | 'amountPaid'
    | 'shippingCharge'
    | 'deliveryChargeBilled'
    | 'courierFeeActual'
    | 'courier'
    | 'courierId'
    | 'deliveryType'
    | 'status'
  >,
  couriersList?: FinCourier[]
): {
  isOwnDelivery: boolean;
  courierName: string;
  invoiceTotal: number;
  prepaid: number;
  codAmount: number;
  deliveryChargeBilled: number;
  courierFeeActual: number;
  courierRemit: number;
  courierShortfallPayable: number;
  deliveryMargin: number;
} {
  const resolved = resolveFinCourierFromOrder(order, couriersList);
  const deliveryChargeBilled = computeOrderDeliveryBilled(order);
  const courierFeeActual = computeOrderCourierFeeActual(order, null, couriersList);
  const calc = calculateReservedOrderFinancials({
    invoiceTotal: roundMoney2(order.totalAmount || 0),
    deliveryChargeBilled,
    courierFeeActual,
    prepaid: roundMoney2(order.amountPaid || 0),
    isOwnDelivery: resolved.deliveryType === 'own_delivery',
  });
  return {
    isOwnDelivery: calc.isOwnDelivery,
    courierName: resolved.courierName,
    invoiceTotal: calc.invoiceTotal,
    prepaid: calc.prepaid,
    codAmount: calc.codAmount,
    deliveryChargeBilled: calc.deliveryChargeBilled,
    courierFeeActual: calc.courierFeeActual,
    courierRemit: calc.courierRemit,
    courierShortfallPayable: calc.courierShortfallPayable,
    deliveryMargin: calc.deliveryMargin,
  };
}

export function computeOrderCogsTotal(order: Pick<Order, 'items'>): number {
  let total = 0;
  for (const item of order.items || []) {
    const qty = Math.max(0, Number(item.qty) || 0);
    const unitCost = Math.max(0, Number(item.costPrice) || 0);
    total = roundMoney2(total + qty * unitCost);
  }
  return total;
}

export function buildOrderPaymentLines(params: {
  amount: number;
  account: Pick<FinAccount, 'id' | 'name'>;
  isAfterSaleRecognition: boolean;
  isOwnDelivery: boolean;
  memo?: string;
}): FinLedgerLine[] {
  const amount = roundMoney2(params.amount);
  if (!(amount > 0)) {
    throw new Error('Order payment amount must be greater than zero.');
  }
  const accCoa = resolveCoaForCashAccount(params.account);
  const creditLine: FinLedgerLine = !params.isAfterSaleRecognition
    ? {
        coaCode: COA_CODES.CUSTOMER_ADVANCES,
        coaName: 'Customer Advances',
        category: 'liability',
        debit: 0,
        credit: amount,
        memo: params.memo || 'Advance / prepaid payment before sale recognition',
      }
    : params.isOwnDelivery
    ? {
        coaCode: COA_CODES.CUSTOMER_DUE,
        coaName: 'Customer Due',
        category: 'asset',
        debit: 0,
        credit: amount,
        memo: params.memo || 'Customer due collection',
      }
    : {
        coaCode: COA_CODES.COURIER_RECEIVABLE,
        coaName: 'Courier Receivable',
        category: 'asset',
        debit: 0,
        credit: amount,
        memo: params.memo || 'Payment collected against courier COD receivable',
      };

  const lines: FinLedgerLine[] = [
    {
      coaCode: accCoa.code,
      coaName: params.account.name,
      category: 'asset',
      debit: amount,
      credit: 0,
      cashAccountId: params.account.id,
      memo: params.memo,
    },
    creditLine,
  ];
  assertBalancedLines(lines);
  return lines;
}

export function buildOrderSaleRecognitionLines(params: {
  invoiceTotal: number;
  deliveryChargeBilled: number;
  courierFeeActual: number;
  prepaidApplied: number;
  cogsTotal: number;
  isOwnDelivery: boolean;
  memo?: string;
}): {
  lines: FinLedgerLine[];
  codAmount: number;
  courierRemit: number;
  courierShortfallPayable: number;
  deliveryMargin: number;
  deliveryChargesHeldPending: number;
  productRevenue: number;
} {
  const invoiceTotal = roundMoney2(Math.max(0, params.invoiceTotal));
  const deliveryChargeBilled = roundMoney2(Math.max(0, params.deliveryChargeBilled));
  const isOwnDelivery = Boolean(params.isOwnDelivery);
  const courierFeeActual = isOwnDelivery
    ? 0
    : roundMoney2(Math.max(0, params.courierFeeActual));
  const prepaid = roundMoney2(Math.min(invoiceTotal, Math.max(0, params.prepaidApplied)));
  const cogsTotal = roundMoney2(Math.max(0, params.cogsTotal));
  const productRevenue = roundMoney2(Math.max(0, invoiceTotal - deliveryChargeBilled));

  const calc = calculateReservedOrderFinancials({
    invoiceTotal,
    deliveryChargeBilled,
    courierFeeActual,
    prepaid,
    isOwnDelivery,
  });

  const lines: FinLedgerLine[] = [];

  if (prepaid > 0) {
    lines.push({
      coaCode: COA_CODES.CUSTOMER_ADVANCES,
      coaName: 'Customer Advances',
      category: 'liability',
      debit: prepaid,
      credit: 0,
      memo: params.memo || 'Clear prepaid customer advance on sale recognition',
    });
  }

  let deliveryChargesHeldPending = 0;

  if (isOwnDelivery) {
    if (calc.codAmount > 0) {
      lines.push({
        coaCode: COA_CODES.CUSTOMER_DUE,
        coaName: 'Customer Due',
        category: 'asset',
        debit: calc.codAmount,
        credit: 0,
        memo: 'Own delivery (Sky Express) COD / customer balance due',
      });
    }
    if (productRevenue > 0) {
      lines.push({
        coaCode: COA_CODES.SALES,
        coaName: 'Sales',
        category: 'income',
        debit: 0,
        credit: productRevenue,
        memo: 'Product sales revenue',
      });
    }
    if (deliveryChargeBilled > 0) {
      lines.push({
        coaCode: COA_CODES.DELIVERY_INCOME,
        coaName: 'Delivery Income',
        category: 'income',
        debit: 0,
        credit: deliveryChargeBilled,
        memo: 'Sky Express own-delivery income',
      });
    }
  } else if (calc.codAmount === 0) {
    // Fully prepaid before dispatch on external courier: hold deliveryChargeBilled until courier fee paid
    if (productRevenue > 0) {
      lines.push({
        coaCode: COA_CODES.SALES,
        coaName: 'Sales',
        category: 'income',
        debit: 0,
        credit: productRevenue,
        memo: 'Product sales revenue',
      });
    }
    if (deliveryChargeBilled > 0) {
      deliveryChargesHeldPending = deliveryChargeBilled;
      lines.push({
        coaCode: COA_CODES.DELIVERY_CHARGES_HELD,
        coaName: 'Delivery Charges Held',
        category: 'liability',
        debit: 0,
        credit: deliveryChargeBilled,
        memo: 'Billed delivery charge held pending courier fee payment',
      });
    }
  } else {
    // External courier with COD > 0: courier deducts courierFeeActual, owes us net courierRemit (or Courier Payable if COD < fee)
    if (calc.courierRemit > 0) {
      lines.push({
        coaCode: COA_CODES.COURIER_RECEIVABLE,
        coaName: 'Courier Receivable',
        category: 'asset',
        debit: calc.courierRemit,
        credit: 0,
        memo: `Net courier COD remit expected (COD ৳${calc.codAmount.toFixed(2)} - fee ৳${courierFeeActual.toFixed(2)})`,
      });
    }
    if (calc.courierShortfallPayable > 0) {
      lines.push({
        coaCode: COA_CODES.COURIER_PAYABLE,
        coaName: 'Courier Payable',
        category: 'liability',
        debit: 0,
        credit: calc.courierShortfallPayable,
        memo: `Courier fee exceeds COD by ৳${calc.courierShortfallPayable.toFixed(2)}`,
      });
    }
    if (productRevenue > 0) {
      lines.push({
        coaCode: COA_CODES.SALES,
        coaName: 'Sales',
        category: 'income',
        debit: 0,
        credit: productRevenue,
        memo: 'Product sales revenue',
      });
    }
    if (calc.deliveryMargin > 0) {
      lines.push({
        coaCode: COA_CODES.DELIVERY_MARGIN,
        coaName: 'Delivery Margin',
        category: 'income',
        debit: 0,
        credit: calc.deliveryMargin,
        memo: `Delivery margin (billed ৳${deliveryChargeBilled.toFixed(2)} - fee ৳${courierFeeActual.toFixed(2)})`,
      });
    } else if (calc.deliveryMargin < 0) {
      lines.push({
        coaCode: COA_CODES.DELIVERY_MARGIN,
        coaName: 'Delivery Margin',
        category: 'income',
        debit: roundMoney2(Math.abs(calc.deliveryMargin)),
        credit: 0,
        memo: `Delivery fee subsidy (billed ৳${deliveryChargeBilled.toFixed(2)} - fee ৳${courierFeeActual.toFixed(2)})`,
      });
    }
  }

  if (cogsTotal > 0) {
    lines.push({
      coaCode: COA_CODES.COGS,
      coaName: 'Cost of Goods Sold',
      category: 'expense',
      debit: cogsTotal,
      credit: 0,
      memo: 'COGS recognized for sold items',
    });
    lines.push({
      coaCode: COA_CODES.INVENTORY_AT_COST,
      coaName: 'Inventory at Cost',
      category: 'asset',
      debit: 0,
      credit: cogsTotal,
      memo: 'Inventory reduced at cost',
    });
  }

  assertBalancedLines(lines);

  return {
    lines,
    codAmount: calc.codAmount,
    courierRemit: calc.courierRemit,
    courierShortfallPayable: calc.courierShortfallPayable,
    deliveryMargin: calc.deliveryMargin,
    deliveryChargesHeldPending,
    productRevenue,
  };
}

export function buildPayCourierFeeLines(params: {
  deliveryChargeBilled: number;
  courierFeeActual: number;
  paymentAccount: Pick<FinAccount, 'id' | 'name'>;
  isShortfallPayable?: boolean;
  memo?: string;
}): FinLedgerLine[] {
  const deliveryHeld = roundMoney2(Math.max(0, params.deliveryChargeBilled));
  const feePaid = roundMoney2(Math.max(0, params.courierFeeActual));
  if (!(feePaid > 0)) {
    throw new Error('Courier fee paid must be greater than zero.');
  }
  const accCoa = resolveCoaForCashAccount(params.paymentAccount);
  const lines: FinLedgerLine[] = [];

  if (params.isShortfallPayable) {
    lines.push({
      coaCode: COA_CODES.COURIER_PAYABLE,
      coaName: 'Courier Payable',
      category: 'liability',
      debit: feePaid,
      credit: 0,
      memo: params.memo || 'Settle courier fee shortfall payable',
    });
    lines.push({
      coaCode: accCoa.code,
      coaName: params.paymentAccount.name,
      category: 'asset',
      debit: 0,
      credit: feePaid,
      cashAccountId: params.paymentAccount.id,
      memo: params.memo,
    });
  } else {
    if (deliveryHeld > 0) {
      lines.push({
        coaCode: COA_CODES.DELIVERY_CHARGES_HELD,
        coaName: 'Delivery Charges Held',
        category: 'liability',
        debit: deliveryHeld,
        credit: 0,
        memo: params.memo || 'Release held delivery charge on courier fee payment',
      });
    }
    lines.push({
      coaCode: accCoa.code,
      coaName: params.paymentAccount.name,
      category: 'asset',
      debit: 0,
      credit: feePaid,
      cashAccountId: params.paymentAccount.id,
      memo: params.memo,
    });
    const margin = roundMoney2(deliveryHeld - feePaid);
    if (margin > 0) {
      lines.push({
        coaCode: COA_CODES.DELIVERY_MARGIN,
        coaName: 'Delivery Margin',
        category: 'income',
        debit: 0,
        credit: margin,
        memo: 'Positive delivery charge margin',
      });
    } else if (margin < 0) {
      lines.push({
        coaCode: COA_CODES.DELIVERY_MARGIN,
        coaName: 'Delivery Margin',
        category: 'income',
        debit: roundMoney2(Math.abs(margin)),
        credit: 0,
        memo: 'Delivery subsidy when actual fee exceeds billed charge',
      });
    }
  }

  assertBalancedLines(lines);
  return lines;
}

export function buildReturnCourierCostLines(params: {
  amount: number;
  paymentAccount: Pick<FinAccount, 'id' | 'name'> | null; // null => Courier Payable (2300)
  memo?: string;
}): FinLedgerLine[] {
  const amount = roundMoney2(params.amount);
  if (!(amount > 0)) {
    throw new Error('Return courier cost must be greater than zero.');
  }
  const creditLine: FinLedgerLine = params.paymentAccount
    ? {
        coaCode: resolveCoaForCashAccount(params.paymentAccount).code,
        coaName: params.paymentAccount.name,
        category: 'asset',
        debit: 0,
        credit: amount,
        cashAccountId: params.paymentAccount.id,
        memo: params.memo,
      }
    : {
        coaCode: COA_CODES.COURIER_PAYABLE,
        coaName: 'Courier Payable',
        category: 'liability',
        debit: 0,
        credit: amount,
        memo: params.memo || 'Return courier fee owed to courier',
      };

  const lines: FinLedgerLine[] = [
    {
      coaCode: COA_CODES.EXPENSE_RETURN_COURIER,
      coaName: 'Return courier cost',
      category: 'expense',
      debit: amount,
      credit: 0,
      memo: params.memo,
    },
    creditLine,
  ];
  assertBalancedLines(lines);
  return lines;
}

export function buildPreOrderAdvanceLines(params: {
  amount: number;
  account: Pick<FinAccount, 'id' | 'name'>;
  isRefund?: boolean;
  memo?: string;
}): FinLedgerLine[] {
  const amount = roundMoney2(params.amount);
  if (!(amount > 0)) {
    throw new Error('Pre-order payment amount must be greater than zero.');
  }
  const accCoa = resolveCoaForCashAccount(params.account);
  const lines: FinLedgerLine[] = params.isRefund
    ? [
        {
          coaCode: COA_CODES.CUSTOMER_ADVANCES,
          coaName: 'Customer Advances',
          category: 'liability',
          debit: amount,
          credit: 0,
          memo: params.memo,
        },
        {
          coaCode: accCoa.code,
          coaName: params.account.name,
          category: 'asset',
          debit: 0,
          credit: amount,
          cashAccountId: params.account.id,
          memo: params.memo,
        },
      ]
    : [
        {
          coaCode: accCoa.code,
          coaName: params.account.name,
          category: 'asset',
          debit: amount,
          credit: 0,
          cashAccountId: params.account.id,
          memo: params.memo,
        },
        {
          coaCode: COA_CODES.CUSTOMER_ADVANCES,
          coaName: 'Customer Advances',
          category: 'liability',
          debit: 0,
          credit: amount,
          memo: params.memo,
        },
      ];
  assertBalancedLines(lines);
  return lines;
}

export function buildPreOrderSupplierPaymentLines(params: {
  amountBdt: number;
  account: Pick<FinAccount, 'id' | 'name'>;
  memo?: string;
}): FinLedgerLine[] {
  const amount = roundMoney2(params.amountBdt);
  if (!(amount > 0)) {
    throw new Error('Supplier payment BDT amount must be greater than zero.');
  }
  const accCoa = resolveCoaForCashAccount(params.account);
  const lines: FinLedgerLine[] = [
    {
      coaCode: COA_CODES.INVENTORY_IN_TRANSIT,
      coaName: 'Inventory in Transit',
      category: 'asset',
      debit: amount,
      credit: 0,
      memo: params.memo,
    },
    {
      coaCode: accCoa.code,
      coaName: params.account.name,
      category: 'asset',
      debit: 0,
      credit: amount,
      cashAccountId: params.account.id,
      memo: params.memo,
    },
  ];
  assertBalancedLines(lines);
  return lines;
}

export function isPreOrderPaymentCoveredByOpening(params: {
  paymentId: string;
  paymentDate: string;
  openingDate: string;
  openingCityBankEntry?: FinLedgerEntry | null;
}): boolean {
  if (params.paymentDate && params.openingDate && params.paymentDate < params.openingDate) {
    return true;
  }
  const linkedSource = params.openingCityBankEntry?.source;
  if (linkedSource?.type === 'pre_order_payment' && linkedSource?.id === params.paymentId) {
    return true;
  }
  return false;
}

export function normalizeFinSettingsDoc(raw?: Partial<FinSettings> | null): FinSettings {
  const def = getDefaultFinSettings();
  if (!raw) return def;
  return {
    ...def,
    ...raw,
    id: 'config',
    numberFormat: raw.numberFormat === 'en' ? 'en' : 'bn',
    saleRecognitionPoint: raw.saleRecognitionPoint === 'delivered' ? 'delivered' : 'confirmation',
    legacyAccountingPostingsEnabled:
      typeof raw.legacyAccountingPostingsEnabled === 'boolean'
        ? raw.legacyAccountingPostingsEnabled
        : def.legacyAccountingPostingsEnabled,
    defaultCashAccountId:
      typeof raw.defaultCashAccountId === 'string' &&
      raw.defaultCashAccountId.trim() &&
      raw.defaultCashAccountId !== 'cash_in_hand'
        ? raw.defaultCashAccountId.trim()
        : def.defaultCashAccountId,
    autoPosting: {
      ...def.autoPosting,
      ...(raw.autoPosting || {}),
    },
  };
}

/**
 * Helper to apply ledger writes cleanly inside an existing Firestore runTransaction
 * where all reads (`settings`, `fin_accounts`, existing `fin_ledger` docs) were ALREADY fetched
 * before any writes in the transaction.
 */
export function writeLedgerEntryInTransaction(params: {
  txn: Transaction;
  entry: FinLedgerEntry;
  accountSnapsById: Map<string, FinAccount>;
  accountRunningDeltas: Map<string, number>;
  actor: { id: string; name: string; email?: string };
  now: number;
  summaryState?: FinSummaryMutableState | null;
  targetEntryForReversal?: FinLedgerEntry | null;
  overdraftOverrideReason?: string;
}): void {
  const {
    txn,
    entry,
    accountSnapsById,
    accountRunningDeltas,
    actor,
    now,
    summaryState,
    targetEntryForReversal,
    overdraftOverrideReason,
  } = params;
  assertBalancedLines(entry.lines);

  const ledgerRef = doc(db, FIN_COLLECTIONS.LEDGER, entry.id);
  txn.set(ledgerRef, sanitizeData(entry));

  const overdraftAudits: FinAuditEntry[] = [];
  for (const accId of entry.accountIds) {
    const acc = accountSnapsById.get(accId);
    if (!acc) {
      throw new Error(`Finance account "${accId}" was not found. Configure accounts in Finance first.`);
    }
    const isReversingLegacyCash = entry.type === 'reversal' && accId === 'cash_in_hand';
    if (accId === 'cash_in_hand' && !isReversingLegacyCash) {
      throw new Error('Cash in Hand is disabled. Route cash to City Bank or an active wallet.');
    }
    if (!acc.active && !isReversingLegacyCash) {
      throw new Error(`Finance account "${acc.name}" is inactive.`);
    }
    const delta = computeCashAccountDeltaForLines(accId, entry.lines);
    if (delta !== 0) {
      const prevDelta = accountRunningDeltas.get(accId) || 0;
      const nextDelta = roundMoney2(prevDelta + delta);
      accountRunningDeltas.set(accId, nextDelta);
      const nextBalance = roundMoney2((acc.currentBalance || 0) + nextDelta);
      if (nextBalance < 0 && !(accId === 'cash_in_hand' && delta > 0)) {
        const cleanOverride = overdraftOverrideReason?.trim();
        if (!cleanOverride) {
          throw new Error(
            `Overdraft blocked: "${acc.name}" would become negative (৳${nextBalance.toFixed(
              2
            )}, current ৳${roundMoney2(acc.currentBalance || 0).toFixed(
              2
            )}). Super Admin override + reason required.`
          );
        }
        const odAuditId = `audit_overdraft_${entry.id}_${accId}`.slice(0, 120);
        overdraftAudits.push({
          id: odAuditId,
          action: 'OVERRIDDEN_NEGATIVE_BALANCE',
          targetCollection: FIN_COLLECTIONS.ACCOUNTS,
          targetId: accId,
          summary: `Super Admin overrode negative balance on ${acc.name} (৳${roundMoney2(
            acc.currentBalance || 0
          ).toFixed(2)} → ৳${nextBalance.toFixed(2)}): ${cleanOverride.slice(0, 140)}`,
          details: {
            accountId: accId,
            accountName: acc.name,
            beforeBalance: roundMoney2(acc.currentBalance || 0),
            afterBalance: nextBalance,
            ledgerId: entry.id,
            sourceType: entry.source?.type || entry.type,
            reason: cleanOverride.slice(0, 300),
          },
          actorUid: actor.id,
          actorEmail: actor.email || '',
          actorName: actor.name || 'Super Admin',
          createdAt: now,
        });
      }
      txn.update(doc(db, FIN_COLLECTIONS.ACCOUNTS, accId), {
        currentBalance: nextBalance,
        lastLedgerEntryId: entry.id,
        updatedAt: now,
        updatedBy: actor.id,
      });
    }
  }

  if (summaryState) {
    applyLedgerEntryToSummaryState({
      state: summaryState,
      entry,
      targetEntryForReversal,
      now,
    });
  }

  const auditId = `audit_${entry.id}`.slice(0, 120);
  const auditDoc: FinAuditEntry = {
    id: auditId,
    action: 'LEDGER_POSTED',
    targetCollection: FIN_COLLECTIONS.LEDGER,
    targetId: entry.id,
    summary: entry.description.slice(0, 400),
    details: {
      type: entry.type,
      amount: entry.amount,
      sellingBrand: entry.sellingBrand || null,
      source: entry.source,
    },
    actorUid: actor.id,
    actorEmail: actor.email || '',
    actorName: actor.name || 'Staff',
    createdAt: now,
  };
  txn.set(doc(db, FIN_COLLECTIONS.AUDIT, auditId), sanitizeData(auditDoc));
  for (const odAudit of overdraftAudits) {
    txn.set(doc(db, FIN_COLLECTIONS.AUDIT, odAudit.id), sanitizeData(odAudit));
  }
}

// ==========================================
// MANUAL COURIER FEE, RETURN COST & ORDER POST
// ==========================================

export async function recordOrderPayCourierFeeTransaction(
  params: {
    orderId: string;
    courierFeeActual: number;
    paymentAccountId: string;
    date?: string;
    note?: string;
    overdraftOverrideReason?: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<FinLedgerEntry> {
  const feeActual = roundMoney2(params.courierFeeActual);
  if (!(feeActual > 0)) {
    throw new Error('Courier fee must be greater than zero.');
  }
  if (!params.paymentAccountId || params.paymentAccountId === 'cash_in_hand') {
    throw new Error('Select a valid Bank / MFS account to pay courier fee from.');
  }

  const now = Date.now();
  const date = params.date || getDhakaIsoDate(new Date(now));
  const ledgerId = getOrderCourierFeeLedgerId(params.orderId);
  const orderRef = doc(db, 'orders', params.orderId);
  const accRef = doc(db, FIN_COLLECTIONS.ACCOUNTS, params.paymentAccountId);
  const ledgerRef = doc(db, FIN_COLLECTIONS.LEDGER, ledgerId);

  try {
    const created = await runTransaction(db, async (txn) => {
      const [orderSnap, accSnap, ledgerSnap, summaryState] = await Promise.all([
        txn.get(orderRef),
        txn.get(accRef),
        txn.get(ledgerRef),
        readFinSummaryRefsInTransaction(txn, [date], now),
      ]);
      if (!orderSnap.exists()) throw new Error('Order not found.');
      if (!accSnap.exists()) throw new Error('Selected payment account not found.');
      if (ledgerSnap.exists()) {
        throw new Error('Courier fee has already been posted for this order.');
      }

      const order = { ...(orderSnap.data() as Order), id: orderSnap.id };
      const acc = { ...(accSnap.data() as FinAccount), id: accSnap.id };
      if (!acc.active) throw new Error(`Account "${acc.name}" is inactive.`);

      const resolvedCourier = resolveFinCourierFromOrder(order);
      if (resolvedCourier.deliveryType === 'own_delivery') {
        throw new Error('Sky Express (Own Delivery) orders have ৳0 external courier fee.');
      }

      const billed = computeOrderDeliveryBilled(order);
      const calc = calculateReservedOrderFinancials({
        invoiceTotal: roundMoney2(order.totalAmount || 0),
        deliveryChargeBilled: billed,
        courierFeeActual: feeActual,
        prepaid: roundMoney2(order.amountPaid || 0),
        isOwnDelivery: false,
      });

      if (calc.codAmount > 0) {
        throw new Error(
          `Pay courier fee is restricted to fully prepaid external-courier orders (remaining COD ৳${calc.codAmount.toFixed(
            2
          )}). External COD orders deduct their fee during Courier Settlement.`
        );
      }

      const lines = buildPayCourierFeeLines({
        deliveryChargeBilled: billed,
        courierFeeActual: feeActual,
        paymentAccount: acc,
        isShortfallPayable: false,
        memo: params.note?.trim() || `${resolvedCourier.courierName} fee for order ${order.id}`,
      });
      const totals = assertBalancedLines(lines);

      const entry: FinLedgerEntry = {
        id: ledgerId,
        date,
        type: 'expense',
        amount: totals.totalDebit,
        category: 'Courier Fee',
        description: `Paid ${resolvedCourier.courierName} courier fee ৳${feeActual.toFixed(2)} for Order ${order.id} from ${acc.name}`,
        ...(params.note?.trim() ? { note: params.note.trim().slice(0, 300) } : {}),
        lines,
        totalDebit: totals.totalDebit,
        totalCredit: totals.totalCredit,
        accountIds: extractAccountIdsFromLines(lines),
        isPreOpening: false,
        isOpening: false,
        ...(order.subBrand ? { sellingBrand: order.subBrand } : {}),
        source: {
          type: 'order',
          id: order.id,
          customerName: order.customerName,
          note: `courier_fee:${resolvedCourier.courierId}`,
        },
        createdAt: now,
        createdBy: user.id,
        createdByName: user.name || user.email || 'Super Admin',
      };

      const accountMap = new Map<string, FinAccount>([[acc.id, acc]]);
      const deltas = new Map<string, number>();
      writeLedgerEntryInTransaction({
        txn,
        entry,
        accountSnapsById: accountMap,
        accountRunningDeltas: deltas,
        actor: { id: user.id, name: user.name || 'Super Admin', email: user.email },
        now,
        summaryState,
        overdraftOverrideReason: params.overdraftOverrideReason,
      });
      writeFinSummaryStateInTransaction(txn, summaryState);

      txn.update(
        orderRef,
        sanitizeData({
          courierFeeActual: feeActual,
          courierFeePaid: feeActual,
          courierFeePaidAccountId: acc.id,
          deliveryType: resolvedCourier.deliveryType,
          courierId: resolvedCourier.courierId,
          deliveryChargeBilled: billed,
        })
      );

      return entry;
    });

    invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    return created;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `${FIN_COLLECTIONS.LEDGER}/${ledgerId}`);
  }
}

export async function recordOrderReturnCourierCostTransaction(
  params: {
    orderId: string;
    amount: number;
    paymentAccountId: string | null; // null => Courier Payable (2300)
    date?: string;
    note?: string;
    overdraftOverrideReason?: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<FinLedgerEntry> {
  const amount = roundMoney2(params.amount);
  if (!(amount > 0)) {
    throw new Error('Return courier cost must be greater than zero.');
  }
  if (params.paymentAccountId === 'cash_in_hand') {
    throw new Error('Cash in Hand is disabled. Use City Bank or an active wallet.');
  }

  const now = Date.now();
  const date = params.date || getDhakaIsoDate(new Date(now));
  const ledgerId = getOrderReturnCostLedgerId(params.orderId);
  const orderRef = doc(db, 'orders', params.orderId);
  const ledgerRef = doc(db, FIN_COLLECTIONS.LEDGER, ledgerId);
  const accRef = params.paymentAccountId
    ? doc(db, FIN_COLLECTIONS.ACCOUNTS, params.paymentAccountId)
    : null;

  try {
    const created = await runTransaction(db, async (txn) => {
      const [orderSnap, ledgerSnap, accSnap, summaryState] = await Promise.all([
        txn.get(orderRef),
        txn.get(ledgerRef),
        accRef ? txn.get(accRef) : Promise.resolve(null),
        readFinSummaryRefsInTransaction(txn, [date], now),
      ]);
      if (!orderSnap.exists()) throw new Error('Order not found.');
      if (ledgerSnap.exists()) {
        throw new Error('Return courier cost has already been posted for this order.');
      }

      const order = { ...(orderSnap.data() as Order), id: orderSnap.id };
      let acc: FinAccount | null = null;
      if (accRef) {
        if (!accSnap || !accSnap.exists()) throw new Error('Selected payment account not found.');
        acc = { ...(accSnap.data() as FinAccount), id: accSnap.id };
        if (!acc.active) throw new Error(`Account "${acc.name}" is inactive.`);
      }

      const lines = buildReturnCourierCostLines({
        amount,
        paymentAccount: acc,
        memo: params.note?.trim() || `Return courier cost for Order ${order.id}`,
      });
      const totals = assertBalancedLines(lines);

      const entry: FinLedgerEntry = {
        id: ledgerId,
        date,
        type: 'expense',
        amount: totals.totalDebit,
        category: 'Return courier cost',
        description: `Return courier cost ৳${amount.toFixed(2)} for Order ${order.id} (${acc ? `paid from ${acc.name}` : 'owed to courier'})`,
        ...(params.note?.trim() ? { note: params.note.trim().slice(0, 300) } : {}),
        lines,
        totalDebit: totals.totalDebit,
        totalCredit: totals.totalCredit,
        accountIds: extractAccountIdsFromLines(lines),
        isPreOpening: false,
        isOpening: false,
        ...(order.subBrand ? { sellingBrand: order.subBrand } : {}),
        source: {
          type: 'order',
          id: order.id,
          customerName: order.customerName,
          note: 'return_courier_cost',
        },
        createdAt: now,
        createdBy: user.id,
        createdByName: user.name || user.email || 'Super Admin',
      };

      const accountMap = new Map<string, FinAccount>();
      if (acc) accountMap.set(acc.id, acc);
      const deltas = new Map<string, number>();
      writeLedgerEntryInTransaction({
        txn,
        entry,
        accountSnapsById: accountMap,
        accountRunningDeltas: deltas,
        actor: { id: user.id, name: user.name || 'Super Admin', email: user.email },
        now,
        summaryState,
        overdraftOverrideReason: params.overdraftOverrideReason,
      });
      writeFinSummaryStateInTransaction(txn, summaryState);

      txn.update(
        orderRef,
        sanitizeData({
          returnCourierCost: amount,
          returnCourierCostAccountId: acc ? acc.id : 'courier_payable',
        })
      );

      return entry;
    });

    invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    return created;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `${FIN_COLLECTIONS.LEDGER}/${ledgerId}`);
  }
}

export async function manualPostOrderToFinanceTransaction(
  params: {
    orderId: string;
    deliveryChargeBilledOverride?: number;
    courierFeeActualOverride?: number;
    courierIdOverride?: string;
    recognitionPointOverride?: 'confirmation' | 'delivered';
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<{ postedEntries: FinLedgerEntry[] }> {
  const orderRef = doc(db, 'orders', params.orderId);
  const now = Date.now();

  try {
    // Pre-fetch order + cached settings/couriers + invoice to know exact deterministic ledger IDs & account IDs
    const [preOrderSnap, settings, couriersList] = await Promise.all([
      getDoc(orderRef),
      getFinSettings(),
      getFinCouriers(),
    ]);
    if (!preOrderSnap.exists()) throw new Error('Order not found.');
    const prelimOrder = { ...(preOrderSnap.data() as Order), id: preOrderSnap.id };
    const recognitionPoint =
      params.recognitionPointOverride || settings.saleRecognitionPoint || 'confirmation';

    let prelimInvoice: Invoice | null = null;
    if (prelimOrder.invoiceId) {
      const invSnap = await getDoc(doc(db, 'invoices', prelimOrder.invoiceId));
      if (invSnap.exists()) prelimInvoice = { ...(invSnap.data() as Invoice), id: invSnap.id };
    }

    const cashDefaultAccId = settings.defaultCashAccountId || 'city_bank';
    const payRecords = buildNormalizedOrderPaymentRecords(prelimOrder);
    const neededAccountIds = new Set<string>();
    const nonPrePrelim = payRecords.filter((p) => !p.isPreOrderAdvance);
    for (const p of nonPrePrelim) {
      neededAccountIds.add(resolveFinAccountIdForPaymentMethod(p.method, cashDefaultAccId));
    }

    const saleLedgerId = getOrderSaleLedgerId(prelimOrder.id);
    const revSaleLedgerId = getOrderSaleReversalLedgerId(prelimOrder.id);
    const candidateDates = Array.from(
      new Set([
        getDhakaIsoDate(new Date(prelimOrder.createdAt || now)),
        getDhakaIsoDate(new Date(now)),
        ...nonPrePrelim.map((p) => getDhakaIsoDate(new Date(p.date || prelimOrder.createdAt || now))),
      ])
    );

    const postedEntries = await runTransaction(db, async (txn) => {
      const orderSnap = await txn.get(orderRef);
      if (!orderSnap.exists()) throw new Error('Order not found.');
      const order = { ...(orderSnap.data() as Order), id: orderSnap.id };

      const [saleSnap, revSaleSnap, summaryState, ...otherSnaps] = await Promise.all([
        txn.get(doc(db, FIN_COLLECTIONS.LEDGER, saleLedgerId)),
        txn.get(doc(db, FIN_COLLECTIONS.LEDGER, revSaleLedgerId)),
        readFinSummaryRefsInTransaction(txn, candidateDates, now),
        ...Array.from(neededAccountIds).map((accId) =>
          txn.get(doc(db, FIN_COLLECTIONS.ACCOUNTS, accId))
        ),
        ...payRecords
          .filter((p) => !p.isPreOrderAdvance)
          .map((p) =>
            txn.get(doc(db, FIN_COLLECTIONS.LEDGER, getOrderPaymentLedgerId(order.id, p.payKey)))
          ),
      ]);

      // Ensure reversal target date summary doc is fetched before writes if it falls outside candidateDates
      if (order.status === 'Returned/Cancelled' && saleSnap.exists() && !revSaleSnap.exists()) {
        const origSale = saleSnap.data() as FinLedgerEntry;
        if (origSale.date && !summaryState.dailyByDate.has(origSale.date)) {
          const extraSnap = await txn.get(getFinSummaryDailyRef(origSale.date));
          const mergedState = createSummaryMutableState(null, new Map([[origSale.date, extraSnap]]), now);
          const extraDoc = mergedState.dailyByDate.get(origSale.date);
          if (extraDoc) summaryState.dailyByDate.set(origSale.date, extraDoc);
        }
      }

      const accIdsArr = Array.from(neededAccountIds);
      const accountMap = new Map<string, FinAccount>();
      for (let i = 0; i < accIdsArr.length; i += 1) {
        const snap = otherSnaps[i];
        if (snap && snap.exists()) {
          accountMap.set(accIdsArr[i], { ...(snap.data() as FinAccount), id: snap.id });
        }
      }
      const paySnapStart = accIdsArr.length;
      const nonPrePayRecords = payRecords.filter((p) => !p.isPreOrderAdvance);
      const existingPayMap = new Map<string, boolean>();
      for (let i = 0; i < nonPrePayRecords.length; i += 1) {
        const snap = otherSnaps[paySnapStart + i];
        existingPayMap.set(nonPrePayRecords[i].payKey, Boolean(snap?.exists()));
      }

      const resolvedCourier = resolveFinCourierFromOrder(
        {
          courier: order.courier,
          courierId: params.courierIdOverride ?? order.courierId,
          deliveryType: order.deliveryType,
        },
        couriersList
      );
      const isOwnDelivery = resolvedCourier.deliveryType === 'own_delivery';
      const deliveryBilled =
        typeof params.deliveryChargeBilledOverride === 'number'
          ? roundMoney2(Math.max(0, params.deliveryChargeBilledOverride))
          : computeOrderDeliveryBilled(order, prelimInvoice);
      const courierFeeActual = isOwnDelivery
        ? 0
        : typeof params.courierFeeActualOverride === 'number'
        ? roundMoney2(Math.max(0, params.courierFeeActualOverride))
        : computeOrderCourierFeeActual(
            { ...order, courierId: resolvedCourier.courierId, deliveryType: resolvedCourier.deliveryType },
            prelimInvoice,
            couriersList
          );

      const isRecognizedStatus = isStatusAtOrPastRecognition(order.status, recognitionPoint);
      const isCancelled = order.status === 'Returned/Cancelled';
      const orderDate = getDhakaIsoDate(new Date(order.createdAt || now));
      const deltas = new Map<string, number>();
      const created: FinLedgerEntry[] = [];

      // 1. Post missing non-pre-order bank/MFS/cash receipts
      // External-courier COD entries marked as 'COD' do NOT receive money upfront; money arrives via Courier Settlement.
      for (const p of nonPrePayRecords) {
        if (existingPayMap.get(p.payKey)) continue;
        if (!isOwnDelivery && isCodPaymentMethod(p.method)) {
          throw new Error(
            `External-courier order ${order.id} cannot post a COD cash receipt upfront. Collect COD remittance via Finance → Courier Settlement.`
          );
        }
        const payAccId = resolveFinAccountIdForPaymentMethod(p.method, cashDefaultAccId);
        const payAcc = accountMap.get(payAccId);
        if (!payAcc) {
          throw new Error(`Account "${payAccId}" not found. Configure accounts in Finance first.`);
        }
        const ledgerId = getOrderPaymentLedgerId(order.id, p.payKey);
        const payDate = getDhakaIsoDate(new Date(p.date || order.createdAt || now));
        const isAfterSale = saleSnap.exists() && p.payKey !== 'init';
        const lines = buildOrderPaymentLines({
          amount: p.amount,
          account: payAcc,
          isAfterSaleRecognition: isAfterSale,
          isOwnDelivery,
          memo: `Order ${order.id} payment (${p.method}) - ${order.customerName}`,
        });
        const totals = assertBalancedLines(lines);
        const payEntry: FinLedgerEntry = {
          id: ledgerId,
          date: payDate,
          type: isAfterSale ? 'sale' : 'advance',
          amount: totals.totalDebit,
          category: isAfterSale ? 'Sales Collection' : 'Order Prepaid',
          description: `${isAfterSale ? 'Collected due' : 'Prepaid'} ৳${p.amount.toFixed(2)} via ${payAcc.name} for Order ${order.id} (${order.customerName})`,
          lines,
          totalDebit: totals.totalDebit,
          totalCredit: totals.totalCredit,
          accountIds: extractAccountIdsFromLines(lines),
          isPreOpening: false,
          isOpening: false,
          ...(order.subBrand ? { sellingBrand: order.subBrand } : {}),
          source: {
            type: 'order',
            id: order.id,
            customerName: order.customerName,
            note: `payment:${p.payKey}`,
          },
          createdAt: p.date || now,
          createdBy: user.id,
          createdByName: user.name || user.email || 'Super Admin',
        };
        writeLedgerEntryInTransaction({
          txn,
          entry: payEntry,
          accountSnapsById: accountMap,
          accountRunningDeltas: deltas,
          actor: { id: user.id, name: user.name || 'Super Admin', email: user.email },
          now,
          summaryState,
        });
        created.push(payEntry);
      }

      // 2. Post sale recognition if status qualifies & not yet posted
      if (isRecognizedStatus && !saleSnap.exists()) {
        const cogsTotal = computeOrderCogsTotal(order);
        // Any payment already applied up to sale recognition clears Customer Advances (2100)
        const preSalePaid = roundMoney2(
          payRecords.reduce((s, p) => s + (p.payKey === 'init' || p.isPreOrderAdvance ? p.amount : 0), 0)
        );
        const prepaidApplied = roundMoney2(
          Math.min(order.totalAmount || 0, Math.max(preSalePaid, order.amountPaid || 0))
        );
        const built = buildOrderSaleRecognitionLines({
          invoiceTotal: roundMoney2(order.totalAmount || 0),
          deliveryChargeBilled: deliveryBilled,
          courierFeeActual,
          prepaidApplied,
          cogsTotal,
          isOwnDelivery,
          memo: `Order ${order.id} (${order.customerName}) via ${resolvedCourier.courierName}`,
        });
        const totals = assertBalancedLines(built.lines);
        const saleEntry: FinLedgerEntry = {
          id: saleLedgerId,
          date: orderDate,
          type: 'sale',
          amount: totals.totalDebit,
          category: 'Product Sale',
          description: `Sale recognized for Order ${order.id} (${order.customerName}) · Total ৳${roundMoney2(order.totalAmount || 0).toFixed(2)} (${resolvedCourier.courierName})`,
          lines: built.lines,
          totalDebit: totals.totalDebit,
          totalCredit: totals.totalCredit,
          accountIds: extractAccountIdsFromLines(built.lines),
          isPreOpening: false,
          isOpening: false,
          ...(order.subBrand ? { sellingBrand: order.subBrand } : {}),
          source: {
            type: 'order',
            id: order.id,
            customerName: order.customerName,
            note: `sale:${resolvedCourier.courierId}`,
          },
          createdAt: now,
          createdBy: user.id,
          createdByName: user.name || user.email || 'Super Admin',
        };
        writeLedgerEntryInTransaction({
          txn,
          entry: saleEntry,
          accountSnapsById: accountMap,
          accountRunningDeltas: deltas,
          actor: { id: user.id, name: user.name || 'Super Admin', email: user.email },
          now,
          summaryState,
        });
        created.push(saleEntry);
      }

      // 3. If order is cancelled and sale existed but reversal didn't, reverse it
      if (isCancelled && saleSnap.exists() && !revSaleSnap.exists()) {
        const origSale = saleSnap.data() as FinLedgerEntry;
        const revLines = buildReversalLines(origSale.lines);
        const revTotals = assertBalancedLines(revLines);
        const revEntry: FinLedgerEntry = {
          id: revSaleLedgerId,
          date: getDhakaIsoDate(new Date(now)),
          type: 'reversal',
          amount: revTotals.totalDebit,
          category: 'Sale Reversal',
          description: `Reversal of sale for Returned/Cancelled Order ${order.id} (${order.customerName})`,
          reversesEntryId: origSale.id,
          reversesEntryType: origSale.type,
          reversesEntryDate: origSale.date,
          reversalReason: 'Order Returned/Cancelled',
          lines: revLines,
          totalDebit: revTotals.totalDebit,
          totalCredit: revTotals.totalCredit,
          accountIds: extractAccountIdsFromLines(revLines),
          isPreOpening: false,
          isOpening: false,
          ...(order.subBrand ? { sellingBrand: order.subBrand } : {}),
          source: {
            type: 'order',
            id: order.id,
            customerName: order.customerName,
            note: 'cancel_reversal',
          },
          createdAt: now,
          createdBy: user.id,
          createdByName: user.name || user.email || 'Super Admin',
        };
        writeLedgerEntryInTransaction({
          txn,
          entry: revEntry,
          accountSnapsById: accountMap,
          accountRunningDeltas: deltas,
          actor: { id: user.id, name: user.name || 'Super Admin', email: user.email },
          now,
          summaryState,
          targetEntryForReversal: origSale,
        });
        created.push(revEntry);
      }

      writeFinSummaryStateInTransaction(txn, summaryState);

      // Persist clean courier metadata onto the Order document if edited or missing
      txn.update(
        orderRef,
        sanitizeData({
          deliveryType: resolvedCourier.deliveryType,
          courierId: resolvedCourier.courierId,
          deliveryChargeBilled: deliveryBilled,
          courierFeeActual,
        })
      );

      return created;
    });

    if (postedEntries.length > 0) {
      invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    }
    return { postedEntries };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `orders/${params.orderId}`);
  }
}

export interface NormalizedOrderPaymentRecord {
  payKey: string;
  amount: number;
  method: string;
  date: number;
  isPreOrderAdvance: boolean;
}

export function buildNormalizedOrderPaymentRecords(order: Order): NormalizedOrderPaymentRecord[] {
  const history = Array.isArray(order.paymentHistory) ? order.paymentHistory : [];
  if (history.length > 0) {
    return history
      .filter((h) => roundMoney2(Number(h.amount || 0)) > 0)
      .map((h, idx) => ({
        payKey: h.id ? sanitizeIdFragment(h.id, 44) : idx === 0 ? 'init' : `h_${idx}`,
        amount: roundMoney2(Number(h.amount || 0)),
        method: h.method || order.paymentMethod || 'Cash',
        date: Number(h.date || order.createdAt || Date.now()),
        isPreOrderAdvance: Boolean(h.isPreOrderAdvance),
      }));
  }
  const fallbackPaid = roundMoney2(Number(order.amountPaid || 0));
  if (fallbackPaid > 0) {
    return [
      {
        payKey: 'init',
        amount: fallbackPaid,
        method: order.paymentMethod || 'Cash',
        date: Number(order.createdAt || Date.now()),
        isPreOrderAdvance: order.source === 'pre_order',
      },
    ];
  }
  return [];
}

// ==========================================
// 2026-12-01 BACKFILL DRY-RUN & APPLY
// ==========================================

export interface BackfillOrderItemDraft {
  kind: 'order';
  key: string; // orderId
  orderId: string;
  orderDate: string;
  customerName: string;
  customerPhone: string;
  sellingBrand: string;
  status: Order['status'];
  invoiceId?: string;
  invoiceNumber?: string;
  invoiceTotal: number;
  amountPaid: number;
  paymentMethod: string;
  isPreOrderConverted: boolean;
  courierRaw: string;
  courierId: string;
  courierName: string;
  deliveryType: FinCourierDeliveryType;
  productTotal: number;
  deliveryChargeBilled: number;
  courierFeeActual: number;
  cogsTotal: number;
  needsDeliveryReview: boolean;
  hasMissingPayments: boolean;
  hasMissingSale: boolean;
  payCourierFeeNow: boolean;
  payCourierFeeAccountId: string;
  selected: boolean;
  proposedEntries: FinLedgerEntry[];
}

export interface BackfillPreOrderAdvanceDraft {
  kind: 'pre_order_advance';
  key: string; // `${preOrderId}_${paymentId}`
  preOrderId: string;
  preOrderNumber: string;
  paymentId: string;
  customerName: string;
  sellingBrand: string;
  paymentType: PreOrderPayment['type'];
  paymentDate: string;
  amount: number;
  method: string;
  accountId: string;
  selected: boolean;
  proposedEntries: FinLedgerEntry[];
}

export type BackfillDraftItem = BackfillOrderItemDraft | BackfillPreOrderAdvanceDraft;

export interface BackfillAccountBalancePreview {
  accountId: string;
  accountName: string;
  beforeBalance: number;
  delta: number;
  afterBalance: number;
}

export interface BackfillPreviewResult {
  fromDate: string;
  scannedOrdersCount: number;
  scannedInvoicesCount: number;
  scannedPreOrdersCount: number;
  items: BackfillDraftItem[];
  accountsBefore: FinAccount[];
  couriers: FinCourier[];
  settings: FinSettings;
  balancePreviews: BackfillAccountBalancePreview[];
  skippedOpeningAdvanceCount: number;
  alreadyPostedCount: number;
}

export function rebuildOrderDraftEntries(
  draft: BackfillOrderItemDraft,
  order: Order,
  accountsById: Map<string, FinAccount>,
  couriersList: FinCourier[],
  settings: FinSettings,
  existingLedgerIds: Set<string>,
  actor: Pick<UserProfile, 'id' | 'name' | 'email'>
): BackfillOrderItemDraft {
  const safeTotal = roundMoney2(Math.max(0, draft.invoiceTotal));
  const safeDelivery = roundMoney2(Math.min(safeTotal, Math.max(0, draft.deliveryChargeBilled)));
  const productTotal = roundMoney2(Math.max(0, safeTotal - safeDelivery));

  const resolvedCourier = resolveFinCourierFromOrder(
    {
      courier: order.courier,
      courierId: draft.courierId,
      deliveryType: draft.deliveryType,
    },
    couriersList
  );
  const isOwnDelivery = resolvedCourier.deliveryType === 'own_delivery';
  const safeFee = isOwnDelivery ? 0 : roundMoney2(Math.max(0, draft.courierFeeActual));
  const now = Date.now();
  const recognitionPoint = settings.saleRecognitionPoint || 'confirmation';
  const isRecognized = isStatusAtOrPastRecognition(order.status, recognitionPoint);
  const isCancelled = order.status === 'Returned/Cancelled';

  const proposed: FinLedgerEntry[] = [];
  const payRecords = buildNormalizedOrderPaymentRecords(order);
  const nonPrePayRecords = payRecords.filter((p) => !p.isPreOrderAdvance);
  let hasMissingPayments = false;
  const saleId = getOrderSaleLedgerId(order.id);
  const saleAlreadyExists = existingLedgerIds.has(saleId);

  const cashDefaultAccId = settings.defaultCashAccountId || 'city_bank';
  for (const p of nonPrePayRecords) {
    if (!isOwnDelivery && isCodPaymentMethod(p.method)) continue;
    const payLedgerId = getOrderPaymentLedgerId(order.id, p.payKey);
    if (existingLedgerIds.has(payLedgerId)) continue;
    hasMissingPayments = true;
    const accId = resolveFinAccountIdForPaymentMethod(p.method, cashDefaultAccId);
    const acc = accountsById.get(accId) || { id: accId, name: p.method || accId };
    const isAfterSale = saleAlreadyExists && p.payKey !== 'init';
    const lines = buildOrderPaymentLines({
      amount: p.amount,
      account: acc,
      isAfterSaleRecognition: isAfterSale,
      isOwnDelivery,
      memo: `Backfill Order ${order.id} payment (${p.method})`,
    });
    const totals = assertBalancedLines(lines);
    proposed.push({
      id: payLedgerId,
      date: getDhakaIsoDate(new Date(p.date || order.createdAt || now)),
      type: isAfterSale ? 'sale' : 'advance',
      amount: totals.totalDebit,
      category: isAfterSale ? 'Sales Collection' : 'Order Prepaid',
      description: `Backfill ${isAfterSale ? 'collection' : 'prepaid'} ৳${p.amount.toFixed(2)} via ${acc.name} for Order ${order.id} (${order.customerName})`,
      lines,
      totalDebit: totals.totalDebit,
      totalCredit: totals.totalCredit,
      accountIds: extractAccountIdsFromLines(lines),
      isPreOpening: false,
      isOpening: false,
      ...(order.subBrand ? { sellingBrand: order.subBrand } : {}),
      source: {
        type: 'order',
        id: order.id,
        customerName: order.customerName,
        note: `backfill_pay:${p.payKey}`,
      },
      createdAt: p.date || order.createdAt || now,
      createdBy: actor.id,
      createdByName: actor.name || actor.email || 'Super Admin',
    });
  }

  let hasMissingSale = false;
  const isFullyPrepaidExternal =
    !isOwnDelivery && roundMoney2(Math.max(0, safeTotal - roundMoney2(order.amountPaid || 0))) === 0;

  if ((isRecognized || isCancelled) && !saleAlreadyExists) {
    // Recognize only if the order was ever confirmed/delivered (check statusHistory)
    const wasEverRecognized =
      isRecognized ||
      (order.statusHistory || []).some((h) =>
        isStatusAtOrPastRecognition(h.status, recognitionPoint)
      );
    if (wasEverRecognized) {
      hasMissingSale = true;
      const prepaidApplied = roundMoney2(Math.min(safeTotal, Math.max(0, order.amountPaid || 0)));
      const built = buildOrderSaleRecognitionLines({
        invoiceTotal: safeTotal,
        deliveryChargeBilled: safeDelivery,
        courierFeeActual: safeFee,
        prepaidApplied,
        cogsTotal: draft.cogsTotal,
        isOwnDelivery,
        memo: `Backfill Sale Order ${order.id} (${order.customerName})`,
      });
      const totals = assertBalancedLines(built.lines);
      proposed.push({
        id: saleId,
        date: draft.orderDate,
        type: 'sale',
        amount: totals.totalDebit,
        category: 'Product Sale',
        description: `Backfill sale for Order ${order.id} (${order.customerName}) · Total ৳${safeTotal.toFixed(2)} (${resolvedCourier.courierName})`,
        lines: built.lines,
        totalDebit: totals.totalDebit,
        totalCredit: totals.totalCredit,
        accountIds: extractAccountIdsFromLines(built.lines),
        isPreOpening: false,
        isOpening: false,
        ...(order.subBrand ? { sellingBrand: order.subBrand } : {}),
        source: {
          type: 'order',
          id: order.id,
          customerName: order.customerName,
          note: `backfill_sale:${resolvedCourier.courierId}`,
        },
        createdAt: order.createdAt || now,
        createdBy: actor.id,
        createdByName: actor.name || actor.email || 'Super Admin',
      });

      if (isCancelled) {
        const revId = getOrderSaleReversalLedgerId(order.id);
        if (!existingLedgerIds.has(revId)) {
          const revLines = buildReversalLines(built.lines);
          const revTotals = assertBalancedLines(revLines);
          proposed.push({
            id: revId,
            date: draft.orderDate,
            type: 'reversal',
            amount: revTotals.totalDebit,
            category: 'Sale Reversal',
            description: `Backfill cancellation reversal for Order ${order.id} (${order.customerName})`,
            reversesEntryId: saleId,
            reversesEntryType: 'sale',
            reversesEntryDate: draft.orderDate,
            reversalReason: 'Order Returned/Cancelled',
            lines: revLines,
            totalDebit: revTotals.totalDebit,
            totalCredit: revTotals.totalCredit,
            accountIds: extractAccountIdsFromLines(revLines),
            isPreOpening: false,
            isOpening: false,
            ...(order.subBrand ? { sellingBrand: order.subBrand } : {}),
            source: {
              type: 'order',
              id: order.id,
              customerName: order.customerName,
              note: 'backfill_cancel_reversal',
            },
            createdAt: (order.createdAt || now) + 1,
            createdBy: actor.id,
            createdByName: actor.name || actor.email || 'Super Admin',
          });
        }
      }
    }
  }

  // Optional Pay Courier Fee for prepaid external courier if toggled ON in dry-run preview
  const feeLedgerId = getOrderCourierFeeLedgerId(order.id);
  if (
    draft.payCourierFeeNow &&
    isFullyPrepaidExternal &&
    safeFee > 0 &&
    !existingLedgerIds.has(feeLedgerId)
  ) {
    const accId =
      draft.payCourierFeeAccountId && draft.payCourierFeeAccountId !== 'cash_in_hand'
        ? draft.payCourierFeeAccountId
        : resolveFinAccountIdForPaymentMethod(draft.paymentMethod, cashDefaultAccId);
    const acc = accountsById.get(accId) || { id: accId, name: accId };
    const feeLines = buildPayCourierFeeLines({
      deliveryChargeBilled: safeDelivery,
      courierFeeActual: safeFee,
      paymentAccount: acc,
      isShortfallPayable: false,
      memo: `Backfill courier fee paid for Order ${order.id}`,
    });
    const feeTotals = assertBalancedLines(feeLines);
    proposed.push({
      id: feeLedgerId,
      date: draft.orderDate,
      type: 'expense',
      amount: feeTotals.totalDebit,
      category: 'Courier Fee',
      description: `Backfill ${resolvedCourier.courierName} courier fee ৳${safeFee.toFixed(2)} for Order ${order.id} from ${acc.name}`,
      lines: feeLines,
      totalDebit: feeTotals.totalDebit,
      totalCredit: feeTotals.totalCredit,
      accountIds: extractAccountIdsFromLines(feeLines),
      isPreOpening: false,
      isOpening: false,
      ...(order.subBrand ? { sellingBrand: order.subBrand } : {}),
      source: {
        type: 'order',
        id: order.id,
        customerName: order.customerName,
        note: `backfill_courier_fee:${resolvedCourier.courierId}`,
      },
      createdAt: (order.createdAt || now) + 2,
      createdBy: actor.id,
      createdByName: actor.name || actor.email || 'Super Admin',
    });
  }

  return {
    ...draft,
    courierId: resolvedCourier.courierId,
    courierName: resolvedCourier.courierName,
    deliveryType: resolvedCourier.deliveryType,
    productTotal,
    deliveryChargeBilled: safeDelivery,
    courierFeeActual: safeFee,
    hasMissingPayments,
    hasMissingSale,
    proposedEntries: proposed,
  };
}

export function computeBackfillBalancePreviews(
  accountsBefore: FinAccount[],
  items: BackfillDraftItem[]
): BackfillAccountBalancePreview[] {
  const deltaByAcc = new Map<string, number>();
  for (const acc of accountsBefore) {
    deltaByAcc.set(acc.id, 0);
  }
  for (const item of items) {
    if (!item.selected) continue;
    for (const entry of item.proposedEntries) {
      for (const accId of entry.accountIds) {
        const d = computeCashAccountDeltaForLines(accId, entry.lines);
        deltaByAcc.set(accId, roundMoney2((deltaByAcc.get(accId) || 0) + d));
      }
    }
  }
  return accountsBefore.map((acc) => {
    const before = roundMoney2(acc.currentBalance || 0);
    const delta = roundMoney2(deltaByAcc.get(acc.id) || 0);
    return {
      accountId: acc.id,
      accountName: acc.name,
      beforeBalance: before,
      delta,
      afterBalance: roundMoney2(before + delta),
    };
  });
}

export async function previewBackfillFromDate(
  fromDate: string = FINANCE_OPENING_DATE,
  actor: Pick<UserProfile, 'id' | 'name' | 'email'>,
  options?: { toDate?: string; maxDocsPerCollection?: number }
): Promise<{
  preview: BackfillPreviewResult;
  ordersById: Map<string, Order>;
  existingLedgerIds: Set<string>;
}> {
  const toDate = options?.toDate || getDhakaIsoDate();
  const maxDocs = Math.min(Math.max(Number(options?.maxDocsPerCollection ?? 50), 10), 150);
  const fromStartMs = getDhakaDayStartMs(fromDate);
  const toEndMs = getDhakaDayEndMs(toDate);

  const [
    settings,
    accountsBefore,
    couriers,
    openingBankSnap,
    ledgerSnap,
    ordersSnap,
    invoicesSnap,
    preOrdersSnap,
    poPaymentsSnap,
  ] = await Promise.all([
    getFinSettings(),
    getFinAccounts(),
    getFinCouriers(),
    getDoc(doc(db, FIN_COLLECTIONS.LEDGER, 'opening_city_bank_2026_12_01')),
    getDocs(
      query(
        collection(db, FIN_COLLECTIONS.LEDGER),
        where('date', '>=', fromDate),
        where('date', '<=', toDate),
        orderBy('date', 'desc'),
        orderBy('createdAt', 'desc'),
        limit(Math.min(500, maxDocs * 4))
      )
    ),
    getDocs(
      query(
        collection(db, 'orders'),
        where('createdAt', '>=', fromStartMs),
        where('createdAt', '<=', toEndMs),
        orderBy('createdAt', 'desc'),
        limit(maxDocs)
      )
    ),
    getDocs(
      query(
        collection(db, 'invoices'),
        where('generatedAt', '>=', fromStartMs),
        where('generatedAt', '<=', toEndMs),
        orderBy('generatedAt', 'desc'),
        limit(maxDocs)
      )
    ),
    getDocs(
      query(
        collection(db, 'preOrders'),
        where('createdAt', '<=', toEndMs),
        orderBy('createdAt', 'desc'),
        limit(maxDocs)
      )
    ),
    getDocs(
      query(
        collectionGroup(db, 'payments'),
        where('createdAt', '>=', fromStartMs),
        where('createdAt', '<=', toEndMs),
        orderBy('createdAt', 'desc'),
        limit(maxDocs)
      )
    ),
  ]);

  const accountsById = new Map<string, FinAccount>(accountsBefore.map((a) => [a.id, a]));
  const openingBankEntry = openingBankSnap.exists()
    ? (openingBankSnap.data() as FinLedgerEntry)
    : null;

  const existingLedgerIds = new Set<string>(ledgerSnap.docs.map((d) => d.id));
  const invoicesByOrderId = new Map<string, Invoice>();
  for (const invDoc of invoicesSnap.docs) {
    const inv = { ...(invDoc.data() as Invoice), id: invDoc.id };
    if (inv.orderId) invoicesByOrderId.set(inv.orderId, inv);
  }

  const preOrdersById = new Map<string, PreOrder>();
  for (const poDoc of preOrdersSnap.docs) {
    preOrdersById.set(poDoc.id, { ...(poDoc.data() as PreOrder), id: poDoc.id });
  }

  const ordersById = new Map<string, Order>();
  const items: BackfillDraftItem[] = [];
  let alreadyPostedCount = 0;
  let skippedOpeningAdvanceCount = 0;

  for (const ordDoc of ordersSnap.docs) {
    const order = { ...(ordDoc.data() as Order), id: ordDoc.id };
    ordersById.set(order.id, order);
    const inv = invoicesByOrderId.get(order.id) || null;
    if (inv?.voided) continue;

    const resolvedCourier = resolveFinCourierFromOrder(order, couriers);
    const isOwnDelivery = resolvedCourier.deliveryType === 'own_delivery';
    const deliveryBilled = computeOrderDeliveryBilled(order, inv);
    const feeActual = computeOrderCourierFeeActual(order, inv, couriers);
    const invTotal = roundMoney2(Number(order.totalAmount ?? inv?.totalAmount ?? 0));
    const cogsTotal = computeOrderCogsTotal(order);
    const payAccId = resolveFinAccountIdForPaymentMethod(
      order.paymentMethod,
      settings.defaultCashAccountId || 'city_bank'
    );

    const baseDraft: BackfillOrderItemDraft = {
      kind: 'order',
      key: order.id,
      orderId: order.id,
      orderDate: getDhakaIsoDate(new Date(order.createdAt || Date.now())),
      customerName: order.customerName || 'Customer',
      customerPhone: order.customerPhone || '',
      sellingBrand: order.subBrand || 'SAT',
      status: order.status,
      invoiceId: inv?.id || order.invoiceId,
      invoiceNumber: inv?.invoiceNumber,
      invoiceTotal: invTotal,
      amountPaid: roundMoney2(Number(order.amountPaid || 0)),
      paymentMethod: order.paymentMethod || 'Cash',
      isPreOrderConverted: order.source === 'pre_order',
      courierRaw: order.courier || '',
      courierId: resolvedCourier.courierId,
      courierName: resolvedCourier.courierName,
      deliveryType: resolvedCourier.deliveryType,
      productTotal: roundMoney2(Math.max(0, invTotal - deliveryBilled)),
      deliveryChargeBilled: deliveryBilled,
      courierFeeActual: feeActual,
      cogsTotal,
      needsDeliveryReview: !isOwnDelivery && deliveryBilled === 0,
      hasMissingPayments: false,
      hasMissingSale: false,
      payCourierFeeNow: false,
      payCourierFeeAccountId: payAccId,
      selected: true,
      proposedEntries: [],
    };

    const built = rebuildOrderDraftEntries(
      baseDraft,
      order,
      accountsById,
      couriers,
      settings,
      existingLedgerIds,
      actor
    );

    if (built.proposedEntries.length === 0) {
      alreadyPostedCount += 1;
      continue;
    }
    items.push(built);
  }

  for (const payDoc of poPaymentsSnap.docs) {
    const p = { ...(payDoc.data() as PreOrderPayment), id: payDoc.id };
    if (p.status === 'rejected') continue;
    if (p.type === 'reversal') continue;

    const po = preOrdersById.get(p.preOrderId);
    const payDate = getDhakaIsoDate(new Date(p.receivedAt || p.createdAt || Date.now()));
    const isOpeningCovered = isPreOrderPaymentCoveredByOpening({
      paymentId: p.id,
      paymentDate: payDate,
      openingDate: settings.openingDate || fromDate,
      openingCityBankEntry: openingBankEntry,
    });
    if (isOpeningCovered) {
      skippedOpeningAdvanceCount += 1;
      continue;
    }

    const isRefund = p.type === 'refund';
    const ledgerId = isRefund
      ? getPreOrderRefundLedgerId(p.preOrderId, p.id)
      : getPreOrderAdvanceLedgerId(p.preOrderId, p.id);

    if (existingLedgerIds.has(ledgerId)) {
      alreadyPostedCount += 1;
      continue;
    }

    const accId = resolveFinAccountIdForPaymentMethod(
      p.method,
      settings.defaultCashAccountId || 'city_bank'
    );
    const acc = accountsById.get(accId) || { id: accId, name: p.method || accId };
    const lines = buildPreOrderAdvanceLines({
      amount: roundMoney2(p.amount),
      account: acc,
      isRefund,
      memo: `Backfill Pre-Order ${p.preOrderNumber || p.preOrderId} ${isRefund ? 'refund' : 'advance'} (${p.method})`,
    });
    const totals = assertBalancedLines(lines);
    const sellingBrand = po?.subBrand || p.subBrand || '';

    const entry: FinLedgerEntry = {
      id: ledgerId,
      date: payDate,
      type: 'advance',
      amount: totals.totalDebit,
      category: isRefund ? 'Pre-Order Customer Refund' : 'Pre-Order Advance',
      description: `Backfill Pre-Order ${p.preOrderNumber || p.preOrderId} ${isRefund ? 'refund' : 'advance'} ৳${roundMoney2(p.amount).toFixed(2)} (${acc.name})`,
      lines,
      totalDebit: totals.totalDebit,
      totalCredit: totals.totalCredit,
      accountIds: extractAccountIdsFromLines(lines),
      isPreOpening: false,
      isOpening: false,
      ...(sellingBrand ? { sellingBrand } : {}),
      source: {
        type: 'pre_order_payment',
        id: p.id,
        preOrderId: p.preOrderId,
        preOrderNumber: p.preOrderNumber,
        customerName: p.customerName || po?.customerName,
      },
      createdAt: p.createdAt || Date.now(),
      createdBy: actor.id,
      createdByName: actor.name || actor.email || 'Super Admin',
    };

    items.push({
      kind: 'pre_order_advance',
      key: `${p.preOrderId}_${p.id}`,
      preOrderId: p.preOrderId,
      preOrderNumber: p.preOrderNumber || po?.preOrderNumber || p.preOrderId,
      paymentId: p.id,
      customerName: p.customerName || po?.customerName || 'Customer',
      sellingBrand: sellingBrand || 'SAT',
      paymentType: p.type,
      paymentDate: payDate,
      amount: roundMoney2(p.amount),
      method: p.method,
      accountId: accId,
      selected: true,
      proposedEntries: [entry],
    });
  }

  const balancePreviews = computeBackfillBalancePreviews(accountsBefore, items);

  return {
    preview: {
      fromDate,
      scannedOrdersCount: ordersSnap.size,
      scannedInvoicesCount: invoicesSnap.size,
      scannedPreOrdersCount: preOrdersSnap.size,
      items,
      accountsBefore,
      couriers,
      settings,
      balancePreviews,
      skippedOpeningAdvanceCount,
      alreadyPostedCount,
    },
    ordersById,
    existingLedgerIds,
  };
}

export async function applyBackfillEntries(
  items: BackfillDraftItem[],
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<{ postedCount: number; skippedDuplicatesCount: number }> {
  const selected = items.filter((it) => it.selected && it.proposedEntries.length > 0);
  if (selected.length === 0) {
    throw new Error('Select at least one unposted item to apply.');
  }

  const allEntries: FinLedgerEntry[] = [];
  const orderMetadataUpdates: Array<{
    orderId: string;
    patch: Partial<Order>;
  }> = [];

  for (const item of selected) {
    for (const entry of item.proposedEntries) {
      allEntries.push(entry);
    }
    if (item.kind === 'order') {
      const feePaidEntry = item.proposedEntries.find((e) => e.id === getOrderCourierFeeLedgerId(item.orderId));
      orderMetadataUpdates.push({
        orderId: item.orderId,
        patch: {
          deliveryType: item.deliveryType,
          courierId: item.courierId,
          deliveryChargeBilled: item.deliveryChargeBilled,
          courierFeeActual: item.courierFeeActual,
          ...(feePaidEntry
            ? {
                courierFeePaid: item.courierFeeActual,
                courierFeePaidAccountId: item.payCourierFeeAccountId,
              }
            : {}),
        },
      });
    }
  }

  const uniqueAccIds = Array.from(
    new Set(allEntries.flatMap((e) => e.accountIds || []))
  );
  const uniqueDates = Array.from(new Set(allEntries.map((e) => e.date).filter(Boolean)));
  const now = Date.now();

  let postedCount = 0;
  let skippedDuplicatesCount = 0;

  try {
    await runTransaction(db, async (txn) => {
      // Phase 1: ALL reads before any writes
      const [accSnaps, ledgerSnaps, summaryState] = await Promise.all([
        Promise.all(uniqueAccIds.map((id) => txn.get(doc(db, FIN_COLLECTIONS.ACCOUNTS, id)))),
        Promise.all(allEntries.map((e) => txn.get(doc(db, FIN_COLLECTIONS.LEDGER, e.id)))),
        readFinSummaryRefsInTransaction(txn, uniqueDates, now),
      ]);

      const accountMap = new Map<string, FinAccount>();
      for (let i = 0; i < uniqueAccIds.length; i += 1) {
        const snap = accSnaps[i];
        if (!snap.exists()) {
          throw new Error(`Account "${uniqueAccIds[i]}" does not exist. Add the account in Finance Accounts first.`);
        }
        accountMap.set(uniqueAccIds[i], { ...(snap.data() as FinAccount), id: snap.id });
      }

      const deltas = new Map<string, number>();

      // Phase 2: Writes
      for (let i = 0; i < allEntries.length; i += 1) {
        const entry = allEntries[i];
        if (ledgerSnaps[i].exists()) {
          skippedDuplicatesCount += 1;
          continue;
        }
        writeLedgerEntryInTransaction({
          txn,
          entry,
          accountSnapsById: accountMap,
          accountRunningDeltas: deltas,
          actor: { id: user.id, name: user.name || 'Super Admin', email: user.email },
          now,
          summaryState,
        });
        postedCount += 1;
      }

      for (const upd of orderMetadataUpdates) {
        txn.update(doc(db, 'orders', upd.orderId), sanitizeData(upd.patch));
      }

      if (postedCount > 0) {
        writeFinSummaryStateInTransaction(txn, summaryState);
        const batchAudit: FinAuditEntry = {
          id: `audit_backfill_${now}`,
          action: 'BATCH_LEDGER_POSTED',
          targetCollection: FIN_COLLECTIONS.LEDGER,
          targetId: `backfill_${now}`,
          summary: `Applied 2026-12-01 Backfill: posted ${postedCount} ledger entries (${selected.length} source items)`,
          details: {
            postedCount,
            skippedDuplicatesCount,
            sourceItems: selected.length,
          },
          actorUid: user.id,
          actorEmail: user.email || '',
          actorName: user.name || user.email || 'Super Admin',
          createdAt: now,
        };
        txn.set(doc(db, FIN_COLLECTIONS.AUDIT, batchAudit.id), sanitizeData(batchAudit));
      }
    });

    invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    return { postedCount, skippedDuplicatesCount };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, FIN_COLLECTIONS.LEDGER);
  }
}
