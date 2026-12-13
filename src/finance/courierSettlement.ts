import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  startAfter,
  where,
  type DocumentSnapshot,
} from '../firebase/meteredFirestore';
import { db } from '../firebase/config';
import { handleFirestoreError, OperationType, sanitizeData } from '../firebase/sessionProfile';
import { getDhakaDayDiff, getDhakaIsoDate } from '../utils/dhakaDate';
import { normalizeSubBrandCode } from '../utils/subBrands';
import type {
  FinAccount,
  FinAuditEntry,
  FinCourier,
  FinLedgerEntry,
  FinLedgerLine,
  Order,
  OrderCourierSettlementStatus,
  UserProfile,
} from '../types';
import {
  COA_CODES,
  assertBalancedLines,
  buildReversalLines,
  computeCashAccountDeltaForLines,
  extractAccountIdsFromLines,
  resolveCoaForCashAccount,
  toPaisa,
} from './chartOfAccounts';
import {
  FIN_CACHE_TTL_MS,
  FIN_COLLECTIONS,
  getFinCouriers,
  getFinSummaryGlobal,
  invalidateFinCache,
  registerFinPageCacheClearer,
} from './finDb';
import {
  applyLedgerEntryToSummaryState,
  readFinSummaryRefsInTransaction,
  writeFinSummaryStateInTransaction,
} from './finSummary';
import { roundMoney2 } from './format';
import {
  buildPayCourierFeeLines,
  buildReturnCourierCostLines,
  computeOrderCourierFeeActual,
  computeOrderDeliveryBilled,
  getOrderCourierFeeLedgerId,
  getOrderReturnCostLedgerId,
  getOrderSaleLedgerId,
  getOrderSaleReversalLedgerId,
  resolveFinCourierFromOrder,
  writeLedgerEntryInTransaction,
} from './salesPosting';

function sanitizeIdFragment(val: string, maxLen = 40): string {
  const cleaned = String(val || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (cleaned || 'id').slice(0, maxLen);
}

export function getOrderSettlementLedgerId(orderId: string, attempt = 1): string {
  const base = `ord_${sanitizeIdFragment(orderId, 76)}_settle`;
  return attempt <= 1 ? base : `${base}_v${attempt}`.slice(0, 118);
}

export function getOrderDisputeSettlementLedgerId(orderId: string): string {
  return `ord_${sanitizeIdFragment(orderId, 70)}_settle_disp`.slice(0, 118);
}

export function getCourierSettlementReversalId(ledgerId: string): string {
  return `rev_${sanitizeIdFragment(ledgerId, 110)}`.slice(0, 118);
}

export interface OrderSettlementSnapshot {
  order: Order;
  courierId: string;
  courierName: string;
  isOwnDelivery: boolean;
  settlementStatus: OrderCourierSettlementStatus;
  invoiceTotal: number;
  prepaid: number;
  codAmount: number;
  deliveryChargeBilled: number;
  bookedCourierFee: number;
  expectedCourierFee: number;
  expectedRemit: number;
  receivedAmount: number;
  shortfallAmount: number;
  excessAmount: number;
  difference: number; // actualReceived - expectedRemit
  ageDays: number;
  relevantIsoDate: string;
  invoiceLabel: string;
  isUnsettled: boolean;
  isOverdue: boolean;
}

export function resolveOrderDeliveredOrShippedMs(order: Order): number {
  const hist = Array.isArray(order.statusHistory) ? order.statusHistory : [];
  if (order.status === 'Delivered') {
    const del = [...hist].reverse().find((h) => h.status === 'Delivered');
    if (del?.timestamp) return del.timestamp;
  }
  if (order.status === 'Shipped') {
    const ship = [...hist].reverse().find((h) => h.status === 'Shipped');
    if (ship?.timestamp) return ship.timestamp;
  }
  if (order.status === 'Returned/Cancelled') {
    const ret = [...hist].reverse().find((h) => h.status === 'Returned/Cancelled');
    if (ret?.timestamp) return ret.timestamp;
  }
  return order.createdAt || Date.now();
}

export function deriveOrderSettlementStatus(
  order: Order,
  isOwnDelivery: boolean
): OrderCourierSettlementStatus {
  if (order.status === 'Returned/Cancelled' || order.courierSettlementStatus === 'returned') {
    return 'returned';
  }
  if (order.courierSettlementStatus === 'disputed') {
    return 'disputed';
  }
  if (order.courierSettlementStatus === 'settled') {
    return 'settled';
  }
  if (isOwnDelivery) {
    return order.status === 'Delivered' ? 'delivered_unsettled' : 'with_courier';
  }
  if (order.status === 'Delivered') {
    return 'delivered_unsettled';
  }
  return 'with_courier';
}

export function computeOrderSettlementSnapshot(
  order: Order,
  couriers: FinCourier[],
  thresholdDays = 7,
  todayIso = getDhakaIsoDate()
): OrderSettlementSnapshot {
  const resolvedCourier = resolveFinCourierFromOrder(order, couriers);
  const isOwnDelivery = resolvedCourier.deliveryType === 'own_delivery';
  const settlementStatus = deriveOrderSettlementStatus(order, isOwnDelivery);

  const invoiceTotal = roundMoney2(Math.max(0, order.totalAmount || 0));
  const prepaid = roundMoney2(Math.max(0, order.amountPaid || 0));
  const codAmount = roundMoney2(Math.max(0, invoiceTotal - prepaid));
  const deliveryChargeBilled = computeOrderDeliveryBilled(order);
  const bookedCourierFee = computeOrderCourierFeeActual(order, null, couriers);
  const expectedCourierFee =
    typeof order.courierFeeActual === 'number'
      ? roundMoney2(Math.max(0, order.courierFeeActual))
      : bookedCourierFee;
  const expectedRemit = isOwnDelivery
    ? 0
    : roundMoney2(
        typeof order.courierExpectedRemit === 'number'
          ? order.courierExpectedRemit
          : Math.max(0, codAmount - expectedCourierFee)
      );

  const receivedAmount =
    settlementStatus === 'settled' || settlementStatus === 'disputed'
      ? roundMoney2(order.courierActualReceived ?? (settlementStatus === 'settled' ? expectedRemit : 0))
      : 0;
  const shortfallAmount =
    settlementStatus === 'disputed'
      ? roundMoney2(order.courierShortfallAmount ?? Math.max(0, expectedRemit - receivedAmount))
      : 0;
  const excessAmount = roundMoney2(order.courierExcessAmount ?? Math.max(0, receivedAmount - expectedRemit));
  const difference =
    settlementStatus === 'settled' || settlementStatus === 'disputed'
      ? roundMoney2(receivedAmount - expectedRemit)
      : 0;

  const refMs = resolveOrderDeliveredOrShippedMs(order);
  const relevantIsoDate = getDhakaIsoDate(new Date(refMs));
  const ageDays = Math.max(0, getDhakaDayDiff(relevantIsoDate, todayIso));
  const isUnsettled =
    !isOwnDelivery &&
    (settlementStatus === 'delivered_unsettled' || settlementStatus === 'disputed');
  const isOverdue = isUnsettled && ageDays > Math.max(1, thresholdDays);

  const invoiceLabel = order.invoiceId
    ? order.invoiceId
    : order.preOrderNumber
    ? order.preOrderNumber
    : order.id;

  return {
    order,
    courierId: resolvedCourier.courierId,
    courierName: resolvedCourier.courierName,
    isOwnDelivery,
    settlementStatus,
    invoiceTotal,
    prepaid,
    codAmount,
    deliveryChargeBilled,
    bookedCourierFee,
    expectedCourierFee,
    expectedRemit,
    receivedAmount,
    shortfallAmount,
    excessAmount,
    difference,
    ageDays,
    relevantIsoDate,
    invoiceLabel,
    isUnsettled,
    isOverdue,
  };
}

export interface CourierSettlementLineBuildResult {
  lines: FinLedgerLine[];
  expectedRemit: number;
  actualReceived: number;
  actualCourierFee: number;
  shortfallAmount: number;
  excessAmount: number;
  resultStatus: 'settled' | 'disputed';
}

/**
 * Pure double-entry line builder for external courier COD settlement:
 * - Credits Courier Receivable (1300) for booked receivable cleared (shortfall stays open in 1300 if short paid)
 * - Debits destination Cash/Bank/MFS account for actualReceived
 * - Books fee variance vs booked fee to Delivery Margin (4200)
 * - Books overpayment (received > expectedRemit) to Courier Payable (2300)
 *
 * Algebraic guarantee: sum(debit) === sum(credit) for every valid input.
 */
export function buildCourierSettlementLines(params: {
  codAmount: number;
  bookedCourierFee: number;
  actualCourierFee: number;
  actualReceived: number;
  destinationAccount: Pick<FinAccount, 'id' | 'name'>;
  orderLabel: string;
  courierName: string;
}): CourierSettlementLineBuildResult {
  const codAmount = roundMoney2(Math.max(0, params.codAmount));
  const bookedFee = roundMoney2(Math.max(0, params.bookedCourierFee));
  const actualFee = roundMoney2(Math.max(0, params.actualCourierFee));
  const actualReceived = roundMoney2(Math.max(0, params.actualReceived));

  if (!(actualReceived > 0)) {
    throw new Error('Actual received amount must be greater than zero.');
  }

  const bookedReceivable = roundMoney2(Math.max(0, codAmount - bookedFee));
  const bookedPayable = roundMoney2(Math.max(0, bookedFee - codAmount));

  const rawNewRemit = roundMoney2(codAmount - actualFee);
  const expectedRemit = rawNewRemit >= 0 ? rawNewRemit : 0;
  const expectedShortfallPayable = rawNewRemit < 0 ? roundMoney2(Math.abs(rawNewRemit)) : 0;

  let shortfallAmount = 0;
  let excessAmount = 0;

  if (toPaisa(actualReceived) < toPaisa(expectedRemit)) {
    shortfallAmount = roundMoney2(expectedRemit - actualReceived);
  } else if (toPaisa(actualReceived) > toPaisa(expectedRemit)) {
    excessAmount = roundMoney2(actualReceived - expectedRemit);
  }

  const lines: FinLedgerLine[] = [];
  const accCoa = resolveCoaForCashAccount(params.destinationAccount);

  // 1. Cash / Bank / MFS receipt
  lines.push({
    coaCode: accCoa.code,
    coaName: params.destinationAccount.name,
    category: 'asset',
    debit: actualReceived,
    credit: 0,
    cashAccountId: params.destinationAccount.id,
    memo: `${params.courierName} COD settlement for ${params.orderLabel}`,
  });

  // 2. Courier Receivable (1300) delta = shortfallAmount - bookedReceivable
  const recvNetDelta = roundMoney2(shortfallAmount - bookedReceivable);
  if (recvNetDelta > 0) {
    lines.push({
      coaCode: COA_CODES.COURIER_RECEIVABLE,
      coaName: 'Courier Receivable',
      category: 'asset',
      debit: recvNetDelta,
      credit: 0,
      memo: `Courier receivable adjustment (${params.orderLabel})`,
    });
  } else if (recvNetDelta < 0) {
    lines.push({
      coaCode: COA_CODES.COURIER_RECEIVABLE,
      coaName: 'Courier Receivable',
      category: 'asset',
      debit: 0,
      credit: roundMoney2(Math.abs(recvNetDelta)),
      memo:
        shortfallAmount > 0
          ? `Partial settlement (${params.orderLabel}); ৳${shortfallAmount.toFixed(2)} shortfall disputed in 1300`
          : `Cleared Courier Receivable (${params.orderLabel})`,
    });
  }

  // 3. Courier Payable (2300) net liability delta = (expectedShortfallPayable + excessAmount) - bookedPayable
  const payableNetDelta = roundMoney2(expectedShortfallPayable + excessAmount - bookedPayable);
  if (payableNetDelta > 0) {
    lines.push({
      coaCode: COA_CODES.COURIER_PAYABLE,
      coaName: 'Courier Payable',
      category: 'liability',
      debit: 0,
      credit: payableNetDelta,
      memo:
        excessAmount > 0
          ? `Courier overpayment refund due to ${params.courierName} (${params.orderLabel})`
          : `Courier fee shortfall payable (${params.orderLabel})`,
    });
  } else if (payableNetDelta < 0) {
    lines.push({
      coaCode: COA_CODES.COURIER_PAYABLE,
      coaName: 'Courier Payable',
      category: 'liability',
      debit: roundMoney2(Math.abs(payableNetDelta)),
      credit: 0,
      memo: `Adjusted Courier Payable (${params.orderLabel})`,
    });
  }

  // 4. Delivery Margin (4200) variance = bookedFee - actualFee (Credit if fee lower, Debit if fee higher)
  const feeVariance = roundMoney2(bookedFee - actualFee);
  if (feeVariance > 0) {
    lines.push({
      coaCode: COA_CODES.DELIVERY_MARGIN,
      coaName: 'Delivery Margin',
      category: 'income',
      debit: 0,
      credit: feeVariance,
      memo: `Lower courier fee variance (${params.orderLabel}: booked ৳${bookedFee.toFixed(2)} vs actual ৳${actualFee.toFixed(2)})`,
    });
  } else if (feeVariance < 0) {
    lines.push({
      coaCode: COA_CODES.DELIVERY_MARGIN,
      coaName: 'Delivery Margin',
      category: 'income',
      debit: roundMoney2(Math.abs(feeVariance)),
      credit: 0,
      memo: `Higher courier fee deduction (${params.orderLabel}: booked ৳${bookedFee.toFixed(2)} vs actual ৳${actualFee.toFixed(2)})`,
    });
  }

  assertBalancedLines(lines);

  return {
    lines,
    expectedRemit,
    actualReceived,
    actualCourierFee: actualFee,
    shortfallAmount,
    excessAmount,
    resultStatus: shortfallAmount > 0 ? 'disputed' : 'settled',
  };
}

export function buildDisputeReceivedLaterLines(params: {
  shortfallExpected: number;
  receivedAmount: number;
  destinationAccount: Pick<FinAccount, 'id' | 'name'>;
  orderLabel: string;
  courierName: string;
}): {
  lines: FinLedgerLine[];
  remainingShortfall: number;
  excessAmount: number;
  resolved: boolean;
} {
  const shortfall = roundMoney2(Math.max(0, params.shortfallExpected));
  const received = roundMoney2(Math.max(0, params.receivedAmount));
  if (!(received > 0)) {
    throw new Error('Dispute recovery amount must be greater than zero.');
  }
  const accCoa = resolveCoaForCashAccount(params.destinationAccount);
  const clearedRecv = Math.min(shortfall, received);
  const excessAmount = received > shortfall ? roundMoney2(received - shortfall) : 0;
  const remainingShortfall = received < shortfall ? roundMoney2(shortfall - received) : 0;

  const lines: FinLedgerLine[] = [
    {
      coaCode: accCoa.code,
      coaName: params.destinationAccount.name,
      category: 'asset',
      debit: received,
      credit: 0,
      cashAccountId: params.destinationAccount.id,
      memo: `${params.courierName} dispute recovery for ${params.orderLabel}`,
    },
  ];
  if (clearedRecv > 0) {
    lines.push({
      coaCode: COA_CODES.COURIER_RECEIVABLE,
      coaName: 'Courier Receivable',
      category: 'asset',
      debit: 0,
      credit: clearedRecv,
      memo: `Cleared disputed Courier Receivable (${params.orderLabel})`,
    });
  }
  if (excessAmount > 0) {
    lines.push({
      coaCode: COA_CODES.COURIER_PAYABLE,
      coaName: 'Courier Payable',
      category: 'liability',
      debit: 0,
      credit: excessAmount,
      memo: `Excess recovery booked to Courier Payable (${params.orderLabel})`,
    });
  }

  assertBalancedLines(lines);
  return {
    lines,
    remainingShortfall,
    excessAmount,
    resolved: remainingShortfall <= 0,
  };
}

export function buildDisputeWriteOffLines(params: {
  shortfallAmount: number;
  orderLabel: string;
  courierName: string;
  reason: string;
}): FinLedgerLine[] {
  const amount = roundMoney2(Math.max(0, params.shortfallAmount));
  if (!(amount > 0)) {
    throw new Error('Shortfall amount to write off must be greater than zero.');
  }
  if (!params.reason.trim()) {
    throw new Error('A mandatory reason is required to write off a courier shortfall.');
  }
  const lines: FinLedgerLine[] = [
    {
      coaCode: COA_CODES.LOSS_COURIER_SHORTFALL,
      coaName: 'Courier shortfall',
      category: 'loss',
      debit: amount,
      credit: 0,
      memo: `${params.courierName} shortfall write-off (${params.orderLabel}): ${params.reason.trim()}`,
    },
    {
      coaCode: COA_CODES.COURIER_RECEIVABLE,
      coaName: 'Courier Receivable',
      category: 'asset',
      debit: 0,
      credit: amount,
      memo: `Write-off disputed Courier Receivable (${params.orderLabel})`,
    },
  ];
  assertBalancedLines(lines);
  return lines;
}

export function buildPayCourierPayableLines(params: {
  amount: number;
  paymentAccount: Pick<FinAccount, 'id' | 'name'>;
  courierName: string;
  referenceNo?: string;
  memo?: string;
}): FinLedgerLine[] {
  const amount = roundMoney2(Math.max(0, params.amount));
  if (!(amount > 0)) {
    throw new Error('Payment amount must be greater than zero.');
  }
  const accCoa = resolveCoaForCashAccount(params.paymentAccount);
  const lines: FinLedgerLine[] = [
    {
      coaCode: COA_CODES.COURIER_PAYABLE,
      coaName: 'Courier Payable',
      category: 'liability',
      debit: amount,
      credit: 0,
      memo: params.memo || `Settle payable to ${params.courierName}`,
    },
    {
      coaCode: accCoa.code,
      coaName: params.paymentAccount.name,
      category: 'asset',
      debit: 0,
      credit: amount,
      cashAccountId: params.paymentAccount.id,
      memo: params.referenceNo ? `Ref: ${params.referenceNo}` : params.memo,
    },
  ];
  assertBalancedLines(lines);
  return lines;
}

export type CourierSettlementFilterStatus =
  | 'delivered_unsettled'
  | 'with_courier'
  | 'settled'
  | 'disputed'
  | 'returned'
  | 'all';

export interface CourierSettlementPageResult {
  orders: Order[];
  hasMore: boolean;
  lastDoc: DocumentSnapshot | null;
  courierReceivableNet: number;
  courierPayableNet: number;
  deliveryHeldNet: number;
}

const courierSettlementPageCache = new Map<
  string,
  { data: CourierSettlementPageResult; fetchedAt: number }
>();
const courierSettlementPageInFlight = new Map<string, Promise<CourierSettlementPageResult>>();

registerFinPageCacheClearer(() => {
  courierSettlementPageCache.clear();
});

/**
 * Low-read paginated loader for Courier Settlement view (zero onSnapshot listeners).
 * - Fetches 1 page (30 docs + 1 lookahead) using single-field order queries (no composite index required).
 * - Reads 1300 / 2300 / 2150 totals from cached `fin_summary/global` (1 doc read, 2-min TTL).
 */
export async function fetchCourierSettlementPage(params: {
  statusFilter?: CourierSettlementFilterStatus;
  pageSize?: number;
  cursor?: DocumentSnapshot | null;
  includeSummary?: boolean;
  forceRefresh?: boolean;
}): Promise<CourierSettlementPageResult> {
  const pageSize = Math.min(Math.max(params.pageSize ?? 30, 10), 50);
  const filter = params.statusFilter || 'delivered_unsettled';
  const cacheKey = !params.cursor
    ? `${filter}:${pageSize}:${params.includeSummary !== false ? 1 : 0}`
    : '';

  if (cacheKey && !params.forceRefresh) {
    const cached = courierSettlementPageCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < FIN_CACHE_TTL_MS) {
      return cached.data;
    }
    const existing = courierSettlementPageInFlight.get(cacheKey);
    if (existing) return existing;
  }

  const run = (async (): Promise<CourierSettlementPageResult> => {
    let ordQuery: ReturnType<typeof query>;
    if (filter === 'delivered_unsettled') {
      ordQuery = params.cursor
        ? query(
            collection(db, 'orders'),
            where('status', '==', 'Delivered'),
            startAfter(params.cursor),
            limit(pageSize + 1)
          )
        : query(collection(db, 'orders'), where('status', '==', 'Delivered'), limit(pageSize + 1));
    } else if (filter === 'with_courier') {
      ordQuery = params.cursor
        ? query(
            collection(db, 'orders'),
            where('status', 'in', ['Confirmed', 'Packed', 'Shipped']),
            startAfter(params.cursor),
            limit(pageSize + 1)
          )
        : query(
            collection(db, 'orders'),
            where('status', 'in', ['Confirmed', 'Packed', 'Shipped']),
            limit(pageSize + 1)
          );
    } else if (filter === 'settled') {
      ordQuery = params.cursor
        ? query(
            collection(db, 'orders'),
            where('courierSettlementStatus', '==', 'settled'),
            startAfter(params.cursor),
            limit(pageSize + 1)
          )
        : query(
            collection(db, 'orders'),
            where('courierSettlementStatus', '==', 'settled'),
            limit(pageSize + 1)
          );
    } else if (filter === 'disputed') {
      ordQuery = params.cursor
        ? query(
            collection(db, 'orders'),
            where('courierSettlementStatus', '==', 'disputed'),
            startAfter(params.cursor),
            limit(pageSize + 1)
          )
        : query(
            collection(db, 'orders'),
            where('courierSettlementStatus', '==', 'disputed'),
            limit(pageSize + 1)
          );
    } else if (filter === 'returned') {
      ordQuery = params.cursor
        ? query(
            collection(db, 'orders'),
            where('status', '==', 'Returned/Cancelled'),
            startAfter(params.cursor),
            limit(pageSize + 1)
          )
        : query(
            collection(db, 'orders'),
            where('status', '==', 'Returned/Cancelled'),
            limit(pageSize + 1)
          );
    } else {
      ordQuery = params.cursor
        ? query(
            collection(db, 'orders'),
            orderBy('createdAt', 'desc'),
            startAfter(params.cursor),
            limit(pageSize + 1)
          )
        : query(collection(db, 'orders'), orderBy('createdAt', 'desc'), limit(pageSize + 1));
    }

    try {
      const [ordersSnap, globalSummary] = await Promise.all([
        getDocs(ordQuery),
        params.includeSummary !== false
          ? getFinSummaryGlobal({ forceRefresh: params.forceRefresh })
          : Promise.resolve(null),
      ]);

      const hasMore = ordersSnap.docs.length > pageSize;
      const docs = hasMore ? ordersSnap.docs.slice(0, pageSize) : ordersSnap.docs;
      const rawOrders = docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Order, 'id'>) } as Order));
      const orders = rawOrders.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
      const lastDoc = docs.length > 0 ? docs[docs.length - 1] : null;

      const result: CourierSettlementPageResult = {
        orders,
        hasMore,
        lastDoc,
        courierReceivableNet: roundMoney2(globalSummary?.coa1300Balance || 0),
        courierPayableNet: roundMoney2(globalSummary?.coa2300Balance || 0),
        deliveryHeldNet: roundMoney2(globalSummary?.coa2150Balance || 0),
      };
      if (cacheKey) {
        courierSettlementPageCache.set(cacheKey, { data: result, fetchedAt: Date.now() });
      }
      return result;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'orders');
    }
  })().finally(() => {
    if (cacheKey && courierSettlementPageInFlight.get(cacheKey) === run) {
      courierSettlementPageInFlight.delete(cacheKey);
    }
  });

  if (cacheKey) courierSettlementPageInFlight.set(cacheKey, run);
  return run;
}

/**
 * Fetches a single settlement ledger entry on-demand (1 document read) when opening
 * Receipt/Reversal modals instead of downloading recent settlements upfront.
 */
export async function getCourierSettlementLedgerEntryById(
  ledgerId: string
): Promise<FinLedgerEntry | null> {
  if (!ledgerId) return null;
  try {
    const snap = await getDoc(doc(db, FIN_COLLECTIONS.LEDGER, ledgerId));
    return snap.exists() ? ({ ...(snap.data() as FinLedgerEntry), id: snap.id } as FinLedgerEntry) : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `${FIN_COLLECTIONS.LEDGER}/${ledgerId}`);
  }
}

/**
 * @deprecated Use `fetchCourierSettlementPage` instead. Bounded to 30 orders + fin_summary/global.
 */
export async function fetchCourierSettlementWorkspaceData(limitOrders = 30): Promise<{
  orders: Order[];
  courierReceivableNet: number;
  courierPayableNet: number;
  deliveryHeldNet: number;
  recentSettlementLedger: FinLedgerEntry[];
}> {
  const page = await fetchCourierSettlementPage({
    statusFilter: 'all',
    pageSize: Math.min(Math.max(limitOrders, 10), 30),
    includeSummary: true,
  });
  return {
    orders: page.orders,
    courierReceivableNet: page.courierReceivableNet,
    courierPayableNet: page.courierPayableNet,
    deliveryHeldNet: page.deliveryHeldNet,
    recentSettlementLedger: [],
  };
}

export interface CourierSettlementOrderInput {
  orderId: string;
  actualCourierFee: number;
  actualReceived: number;
}

/**
 * Atomically settles 1 or a selected batch of external-courier COD orders into a single cash/bank/MFS account.
 * Guarantees idempotency: settling an already settled or disputed order fails cleanly before any write.
 * Writes 1 fin_audit entry for the whole batch.
 */
export async function postCourierSettlementTransaction(
  params: {
    courierId: string;
    courierName: string;
    items: CourierSettlementOrderInput[];
    receivedDate: string;
    destinationAccountId: string;
    referenceNo?: string;
    note?: string;
    receiptUrl?: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<{
  batchId: string;
  ledgerIds: string[];
  totalReceived: number;
  disputedCount: number;
  settledCount: number;
}> {
  if (!params.items || params.items.length === 0) {
    throw new Error('Select at least one order to settle.');
  }
  if (params.items.length > 20) {
    throw new Error('Settle at most 20 orders in a single atomic batch.');
  }
  if (!params.receivedDate) {
    throw new Error('Settlement received date is required.');
  }
  if (!params.destinationAccountId || params.destinationAccountId === 'cash_in_hand') {
    throw new Error('Select a valid Bank / MFS destination account (Cash in Hand is disabled).');
  }

  const now = Date.now();
  const batchId =
    params.items.length > 1
      ? `csb_${now}_${Math.random().toString(36).slice(2, 7)}`
      : `css_${now}_${Math.random().toString(36).slice(2, 7)}`;

  const destAccRef = doc(db, FIN_COLLECTIONS.ACCOUNTS, params.destinationAccountId);

  let ledgerIds: string[] = [];
  let totalReceived = 0;
  let disputedCount = 0;
  let settledCount = 0;

  const couriers = await getFinCouriers();

  try {
    await runTransaction(db, async (txn) => {
      // 1. ALL READS UPFRONT
      const [destAccSnap, summaryState, ...orderReads] = await Promise.all([
        txn.get(destAccRef),
        readFinSummaryRefsInTransaction(txn, [params.receivedDate], now),
        ...params.items.flatMap((it) => {
          const baseId1 = getOrderSettlementLedgerId(it.orderId, 1);
          const revId1 = getCourierSettlementReversalId(baseId1);
          return [
            txn.get(doc(db, 'orders', it.orderId)),
            txn.get(doc(db, FIN_COLLECTIONS.LEDGER, baseId1)),
            txn.get(doc(db, FIN_COLLECTIONS.LEDGER, revId1)),
          ];
        }),
      ]);

      if (!destAccSnap.exists()) {
        throw new Error(`Destination account "${params.destinationAccountId}" not found.`);
      }
      const destAcc = { ...(destAccSnap.data() as FinAccount), id: destAccSnap.id };
      if (!destAcc.active) {
        throw new Error(`Destination account "${destAcc.name}" is inactive.`);
      }
      const preparedEntries: Array<{
        orderId: string;
        order: Order;
        entry: FinLedgerEntry;
        calc: CourierSettlementLineBuildResult;
      }> = [];

      for (let i = 0; i < params.items.length; i += 1) {
        const item = params.items[i];
        const ordSnap = orderReads[i * 3];
        const settle1Snap = orderReads[i * 3 + 1];
        const rev1Snap = orderReads[i * 3 + 2];

        if (!ordSnap.exists()) {
          throw new Error(`Order "${item.orderId}" not found.`);
        }
        const order = { id: ordSnap.id, ...(ordSnap.data() as Omit<Order, 'id'>) } as Order;
        const resolvedCourier = resolveFinCourierFromOrder(order, couriers);
        if (resolvedCourier.deliveryType === 'own_delivery') {
          throw new Error(`Order ${order.id} uses Sky Express (own delivery) and has no courier settlement.`);
        }
        if (resolvedCourier.courierId !== params.courierId) {
          throw new Error(
            `All orders in a batch must belong to ${params.courierName}. Order ${order.id} belongs to ${resolvedCourier.courierName}.`
          );
        }
        if (order.status === 'Returned/Cancelled' || order.courierSettlementStatus === 'returned') {
          throw new Error(`Order ${order.id} is marked as Returned and cannot be settled.`);
        }
        if (order.courierSettlementStatus === 'settled' || order.courierSettlementStatus === 'disputed') {
          throw new Error(
            `Order ${order.id} already has settlement status "${order.courierSettlementStatus}". Reverse the previous settlement first if correction is needed.`
          );
        }

        let targetLedgerId = getOrderSettlementLedgerId(order.id, 1);
        if (settle1Snap.exists()) {
          if (!rev1Snap.exists()) {
            throw new Error(
              `Duplicate settlement blocked: Ledger entry "${targetLedgerId}" already exists for Order ${order.id}.`
            );
          }
          // Prior attempt was reversed; allocate deterministic post-reversal slot
          targetLedgerId = `${targetLedgerId}_r_${now}`.slice(0, 118);
        }

        const codAmount = roundMoney2(Math.max(0, (order.totalAmount || 0) - (order.amountPaid || 0)));
        if (codAmount <= 0) {
          throw new Error(
            `Order ${order.id} has ৳0.00 COD (fully prepaid). Use "Pay Courier Fee" to settle delivery fee from Delivery Charges Held (2150).`
          );
        }

        const bookedCourierFee = computeOrderCourierFeeActual(order, null, couriers);
        const orderLabel = order.invoiceId || order.preOrderNumber || order.id;

        const calc = buildCourierSettlementLines({
          codAmount,
          bookedCourierFee,
          actualCourierFee: item.actualCourierFee,
          actualReceived: item.actualReceived,
          destinationAccount: destAcc,
          orderLabel,
          courierName: params.courierName,
        });

        const totals = assertBalancedLines(calc.lines);
        const brandCode = order.subBrand ? normalizeSubBrandCode(order.subBrand) : '';
        const refPart = params.referenceNo?.trim() ? ` · Ref: ${params.referenceNo.trim()}` : '';
        const desc =
          calc.shortfallAmount > 0
            ? `${params.courierName} partial settlement ৳${calc.actualReceived.toFixed(2)} for ${orderLabel} (shortfall ৳${calc.shortfallAmount.toFixed(2)} disputed)${refPart}`
            : calc.excessAmount > 0
            ? `${params.courierName} settlement ৳${calc.actualReceived.toFixed(2)} for ${orderLabel} (excess ৳${calc.excessAmount.toFixed(2)} payable)${refPart}`
            : `${params.courierName} COD settlement ৳${calc.actualReceived.toFixed(2)} for ${orderLabel}${refPart}`;

        const entry: FinLedgerEntry = {
          id: targetLedgerId,
          date: params.receivedDate,
          type: 'courier_settlement',
          amount: calc.actualReceived,
          category: 'Courier Settlement',
          description: desc.slice(0, 400),
          ...(params.note?.trim() ? { note: params.note.trim().slice(0, 300) } : {}),
          lines: calc.lines,
          totalDebit: totals.totalDebit,
          totalCredit: totals.totalCredit,
          accountIds: extractAccountIdsFromLines(calc.lines),
          isPreOpening: false,
          isOpening: false,
          ...(brandCode ? { sellingBrand: brandCode } : {}),
          ...(params.items.length > 1 ? { batchId } : {}),
          ...(params.receiptUrl ? { receiptUrl: params.receiptUrl, receiptAttached: true } : {}),
          source: {
            type: 'courier_settlement',
            id: order.id,
            customerName: order.customerName,
            note: params.referenceNo?.trim() || params.courierName,
          },
          createdAt: now,
          createdBy: user.id,
          createdByName: user.name || user.email || 'Super Admin',
        };

        preparedEntries.push({ orderId: order.id, order, entry, calc });
      }

      // 2. ALL WRITES ATOMICALLY
      let cashDeltaTotal = 0;
      for (const prep of preparedEntries) {
        txn.set(doc(db, FIN_COLLECTIONS.LEDGER, prep.entry.id), sanitizeData(prep.entry));
        applyLedgerEntryToSummaryState({
          state: summaryState,
          entry: prep.entry,
          now,
        });
        cashDeltaTotal = roundMoney2(
          cashDeltaTotal + computeCashAccountDeltaForLines(destAcc.id, prep.entry.lines)
        );

        txn.update(
          doc(db, 'orders', prep.orderId),
          sanitizeData({
            courierId: params.courierId,
            courier: params.courierName,
            courierFeeActual: prep.calc.actualCourierFee,
            courierSettlementStatus: prep.calc.resultStatus,
            courierSettledAt: now,
            courierSettledDate: params.receivedDate,
            courierExpectedRemit: prep.calc.expectedRemit,
            courierActualReceived: prep.calc.actualReceived,
            courierShortfallAmount: prep.calc.shortfallAmount,
            courierExcessAmount: prep.calc.excessAmount,
            courierSettlementLedgerId: prep.entry.id,
            ...(params.items.length > 1 ? { courierSettlementBatchId: batchId } : {}),
            ...(params.referenceNo?.trim() ? { courierSettlementRef: params.referenceNo.trim() } : {}),
            courierSettlementAccountId: destAcc.id,
          })
        );

        ledgerIds.push(prep.entry.id);
        totalReceived = roundMoney2(totalReceived + prep.calc.actualReceived);
        if (prep.calc.resultStatus === 'disputed') disputedCount += 1;
        else settledCount += 1;
      }

      if (cashDeltaTotal !== 0) {
        txn.update(destAccRef, {
          currentBalance: roundMoney2((destAcc.currentBalance || 0) + cashDeltaTotal),
          lastLedgerEntryId: preparedEntries[preparedEntries.length - 1].entry.id,
          updatedAt: now,
          updatedBy: user.id,
        });
      }

      // Write ONE fin_audit entry for the single or batch settlement
      const auditDoc: FinAuditEntry = {
        id: `audit_${batchId}`.slice(0, 120),
        action: params.items.length > 1 ? 'BATCH_LEDGER_POSTED' : 'LEDGER_POSTED',
        targetCollection: FIN_COLLECTIONS.LEDGER,
        targetId: params.items.length > 1 ? batchId : ledgerIds[0],
        summary: `${params.courierName} settlement (${params.items.length} order${
          params.items.length > 1 ? 's' : ''
        }): received ৳${totalReceived.toFixed(2)} into ${destAcc.name}`,
        details: {
          courierId: params.courierId,
          courierName: params.courierName,
          batchId,
          ledgerIds,
          totalReceived,
          settledCount,
          disputedCount,
          referenceNo: params.referenceNo?.trim() || '',
        },
        actorUid: user.id,
        actorEmail: user.email || '',
        actorName: user.name || user.email || 'Super Admin',
        createdAt: now,
      };
      txn.set(doc(db, FIN_COLLECTIONS.AUDIT, auditDoc.id), sanitizeData(auditDoc));
      writeFinSummaryStateInTransaction(txn, summaryState);
    });

    invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    return { batchId, ledgerIds, totalReceived, disputedCount, settledCount };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, FIN_COLLECTIONS.LEDGER);
  }
}

/**
 * Resolves a disputed courier settlement either via:
 * - `received_later`: credits remaining Courier Receivable (1300) into destination account
 * - `written_off`: posts Loss `"Courier shortfall"` (COA 6450) with mandatory reason
 */
export async function postDisputeResolutionTransaction(
  params:
    | {
        mode: 'received_later';
        orderId: string;
        receivedAmount: number;
        receivedDate: string;
        destinationAccountId: string;
        referenceNo?: string;
        note?: string;
      }
    | {
        mode: 'written_off';
        orderId: string;
        date: string;
        reason: string;
      },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<{ ledgerId: string; newStatus: 'settled' | 'disputed' }> {
  const now = Date.now();
  const ledgerId = `${getOrderDisputeSettlementLedgerId(params.orderId)}_${now}`.slice(0, 118);
  const orderRef = doc(db, 'orders', params.orderId);

  const couriers = await getFinCouriers();

  try {
    let resultStatus: 'settled' | 'disputed' = 'settled';

    await runTransaction(db, async (txn) => {
      const accRef =
        params.mode === 'received_later'
          ? doc(db, FIN_COLLECTIONS.ACCOUNTS, params.destinationAccountId)
          : null;

      const targetDate = params.mode === 'received_later' ? params.receivedDate : params.date;
      const [orderSnap, accSnap, summaryState] = await Promise.all([
        txn.get(orderRef),
        accRef ? txn.get(accRef) : Promise.resolve(null),
        readFinSummaryRefsInTransaction(txn, [targetDate], now),
      ]);

      if (!orderSnap.exists()) {
        throw new Error(`Order "${params.orderId}" not found.`);
      }
      const order = { id: orderSnap.id, ...(orderSnap.data() as Omit<Order, 'id'>) } as Order;
      if (order.courierSettlementStatus !== 'disputed') {
        throw new Error(`Order ${order.id} is not in Disputed status.`);
      }
      const shortfall = roundMoney2(
        order.courierShortfallAmount ??
          Math.max(0, (order.courierExpectedRemit || 0) - (order.courierActualReceived || 0))
      );
      if (!(shortfall > 0)) {
        throw new Error(`Order ${order.id} has no remaining shortfall balance to resolve.`);
      }

      const resolvedCourier = resolveFinCourierFromOrder(order, couriers);
      const orderLabel = order.invoiceId || order.preOrderNumber || order.id;
      const brandCode = order.subBrand ? normalizeSubBrandCode(order.subBrand) : '';

      if (params.mode === 'received_later') {
        if (params.destinationAccountId === 'cash_in_hand') {
          throw new Error('Cash in Hand is disabled. Select City Bank or an active wallet.');
        }
        if (!accSnap || !accSnap.exists()) {
          throw new Error(`Destination account "${params.destinationAccountId}" not found.`);
        }
        const destAcc = { ...(accSnap.data() as FinAccount), id: accSnap.id };
        if (!destAcc.active) {
          throw new Error(`Destination account "${destAcc.name}" is inactive.`);
        }
        const built = buildDisputeReceivedLaterLines({
          shortfallExpected: shortfall,
          receivedAmount: params.receivedAmount,
          destinationAccount: destAcc,
          orderLabel,
          courierName: resolvedCourier.courierName,
        });
        const totals = assertBalancedLines(built.lines);
        const entry: FinLedgerEntry = {
          id: ledgerId,
          date: params.receivedDate,
          type: 'courier_settlement',
          amount: roundMoney2(params.receivedAmount),
          category: 'Courier Dispute Recovery',
          description: `${resolvedCourier.courierName} dispute recovery ৳${roundMoney2(
            params.receivedAmount
          ).toFixed(2)} for ${orderLabel}${
            params.referenceNo?.trim() ? ` · Ref: ${params.referenceNo.trim()}` : ''
          }`.slice(0, 400),
          ...(params.note?.trim() ? { note: params.note.trim().slice(0, 300) } : {}),
          lines: built.lines,
          totalDebit: totals.totalDebit,
          totalCredit: totals.totalCredit,
          accountIds: extractAccountIdsFromLines(built.lines),
          isPreOpening: false,
          isOpening: false,
          ...(brandCode ? { sellingBrand: brandCode } : {}),
          source: {
            type: 'courier_settlement',
            id: order.id,
            customerName: order.customerName,
            note: params.referenceNo?.trim() || 'dispute_recovery',
          },
          createdAt: now,
          createdBy: user.id,
          createdByName: user.name || user.email || 'Super Admin',
        };

        writeLedgerEntryInTransaction({
          txn,
          entry,
          accountSnapsById: new Map([[destAcc.id, destAcc]]),
          accountRunningDeltas: new Map(),
          actor: { id: user.id, name: user.name || user.email || 'Super Admin', email: user.email },
          now,
          summaryState,
        });
        writeFinSummaryStateInTransaction(txn, summaryState);

        resultStatus = built.resolved ? 'settled' : 'disputed';
        const nextReceived = roundMoney2((order.courierActualReceived || 0) + params.receivedAmount);
        txn.update(
          orderRef,
          sanitizeData({
            courierActualReceived: nextReceived,
            courierShortfallAmount: built.remainingShortfall,
            courierExcessAmount: roundMoney2((order.courierExcessAmount || 0) + built.excessAmount),
            courierSettlementStatus: resultStatus,
            ...(built.resolved
              ? {
                  courierDisputeResolvedAt: now,
                  courierDisputeResolution: 'received_later',
                }
              : {}),
          })
        );
      } else {
        const cleanReason = params.reason.trim();
        if (!cleanReason) {
          throw new Error('Write-off reason is required.');
        }
        const lines = buildDisputeWriteOffLines({
          shortfallAmount: shortfall,
          orderLabel,
          courierName: resolvedCourier.courierName,
          reason: cleanReason,
        });
        const totals = assertBalancedLines(lines);
        const entry: FinLedgerEntry = {
          id: ledgerId,
          date: params.date,
          type: 'loss',
          amount: shortfall,
          category: 'Courier shortfall',
          description: `Courier shortfall write-off ৳${shortfall.toFixed(2)} (${
            resolvedCourier.courierName
          } · ${orderLabel}): ${cleanReason}`.slice(0, 400),
          note: cleanReason.slice(0, 300),
          lines,
          totalDebit: totals.totalDebit,
          totalCredit: totals.totalCredit,
          accountIds: [],
          isPreOpening: false,
          isOpening: false,
          ...(brandCode ? { sellingBrand: brandCode } : {}),
          source: {
            type: 'courier_settlement',
            id: order.id,
            customerName: order.customerName,
            note: 'dispute_write_off',
          },
          createdAt: now,
          createdBy: user.id,
          createdByName: user.name || user.email || 'Super Admin',
        };

        writeLedgerEntryInTransaction({
          txn,
          entry,
          accountSnapsById: new Map(),
          accountRunningDeltas: new Map(),
          actor: { id: user.id, name: user.name || user.email || 'Super Admin', email: user.email },
          now,
          summaryState,
        });
        writeFinSummaryStateInTransaction(txn, summaryState);

        resultStatus = 'settled';
        txn.update(
          orderRef,
          sanitizeData({
            courierShortfallAmount: 0,
            courierSettlementStatus: 'settled',
            courierDisputeResolvedAt: now,
            courierDisputeResolution: 'written_off',
            courierDisputeReason: cleanReason.slice(0, 250),
          })
        );
      }
    });

    invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    return { ledgerId, newStatus: resultStatus };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, FIN_COLLECTIONS.LEDGER);
  }
}

/**
 * Records a returned courier order in Finance:
 * - Marks courierSettlementStatus = 'returned' + outcome
 * - Optionally posts return courier cost (COA 5260) paid from an account OR booked to Courier Payable (2300)
 * - Idempotently reverses ord_{orderId}_sale -> rev_ord_{orderId}_sale ONLY if not already reversed
 * - NEVER touches product stock levels
 */
export async function postCourierReturnTransaction(
  params: {
    orderId: string;
    date: string;
    outcome: string;
    returnCourierFee: number;
    paymentAccountId?: string; // empty => Courier Payable (2300)
    overdraftOverrideReason?: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<{
  reversedSale: boolean;
  postedReturnFee: boolean;
  reversalLedgerId?: string;
  returnFeeLedgerId?: string;
}> {
  const now = Date.now();
  const cleanOutcome = params.outcome.trim();
  if (!cleanOutcome) {
    throw new Error('Return outcome note is required.');
  }
  if (params.paymentAccountId === 'cash_in_hand') {
    throw new Error('Cash in Hand is disabled. Use City Bank or an active wallet.');
  }
  const returnFee = roundMoney2(Math.max(0, params.returnCourierFee || 0));

  const orderRef = doc(db, 'orders', params.orderId);
  const saleId = getOrderSaleLedgerId(params.orderId);
  const revSaleId = getOrderSaleReversalLedgerId(params.orderId);
  const retFeeId = getOrderReturnCostLedgerId(params.orderId);

  let reversedSale = false;
  let postedReturnFee = false;

  try {
    await runTransaction(db, async (txn) => {
      const accRef =
        returnFee > 0 && params.paymentAccountId
          ? doc(db, FIN_COLLECTIONS.ACCOUNTS, params.paymentAccountId)
          : null;

      const [orderSnap, saleSnap, revSaleSnap, retFeeSnap, accSnap] = await Promise.all([
        txn.get(orderRef),
        txn.get(doc(db, FIN_COLLECTIONS.LEDGER, saleId)),
        txn.get(doc(db, FIN_COLLECTIONS.LEDGER, revSaleId)),
        returnFee > 0 ? txn.get(doc(db, FIN_COLLECTIONS.LEDGER, retFeeId)) : Promise.resolve(null),
        accRef ? txn.get(accRef) : Promise.resolve(null),
      ]);

      if (!orderSnap.exists()) {
        throw new Error(`Order "${params.orderId}" not found.`);
      }
      const order = { id: orderSnap.id, ...(orderSnap.data() as Omit<Order, 'id'>) } as Order;
      const orderLabel = order.invoiceId || order.preOrderNumber || order.id;
      const brandCode = order.subBrand ? normalizeSubBrandCode(order.subBrand) : '';

      const saleEntryForRev =
        saleSnap.exists() && !revSaleSnap.exists()
          ? ({ ...(saleSnap.data() as FinLedgerEntry), id: saleSnap.id } as FinLedgerEntry)
          : null;
      const summaryState = await readFinSummaryRefsInTransaction(
        txn,
        [params.date, ...(saleEntryForRev ? [saleEntryForRev.date] : [])],
        now
      );

      const accountSnapsById = new Map<string, FinAccount>();
      const accountRunningDeltas = new Map<string, number>();

      if (accSnap && accSnap.exists()) {
        accountSnapsById.set(accSnap.id, { ...(accSnap.data() as FinAccount), id: accSnap.id });
      } else if (returnFee > 0 && params.paymentAccountId) {
        throw new Error(`Payment account "${params.paymentAccountId}" not found.`);
      }

      if (saleSnap.exists() && !revSaleSnap.exists()) {
        const saleEntry = { ...(saleSnap.data() as FinLedgerEntry), id: saleSnap.id };
        const revLines = buildReversalLines(saleEntry.lines);
        const revTotals = assertBalancedLines(revLines);
        const revEntry: FinLedgerEntry = {
          id: revSaleId,
          date: params.date,
          type: 'reversal',
          amount: revTotals.totalDebit,
          category: saleEntry.category || 'Sales Recognition',
          description: `Courier return reversal of ${orderLabel}: ${cleanOutcome}`.slice(0, 400),
          lines: revLines,
          totalDebit: revTotals.totalDebit,
          totalCredit: revTotals.totalCredit,
          accountIds: extractAccountIdsFromLines(revLines),
          isPreOpening: false,
          isOpening: false,
          ...(saleEntry.sellingBrand ? { sellingBrand: saleEntry.sellingBrand } : {}),
          reversesEntryId: saleEntry.id,
          reversesEntryType: saleEntry.type,
          reversesEntryDate: saleEntry.date,
          reversalReason: cleanOutcome.slice(0, 250),
          source: {
            type: 'courier_settlement',
            id: order.id,
            customerName: order.customerName,
            note: 'courier_return_reversal',
          },
          createdAt: now,
          createdBy: user.id,
          createdByName: user.name || user.email || 'Super Admin',
        };
        writeLedgerEntryInTransaction({
          txn,
          entry: revEntry,
          accountSnapsById,
          accountRunningDeltas,
          actor: { id: user.id, name: user.name || user.email || 'Super Admin', email: user.email },
          now,
          summaryState,
          targetEntryForReversal: saleEntry,
        });
        reversedSale = true;
      }

      if (returnFee > 0 && (!retFeeSnap || !retFeeSnap.exists())) {
        const payAcc = params.paymentAccountId ? accountSnapsById.get(params.paymentAccountId) || null : null;
        const feeLines = buildReturnCourierCostLines({
          amount: returnFee,
          paymentAccount: payAcc,
          memo: `Return courier fee for ${orderLabel} (${cleanOutcome})`,
        });
        const feeTotals = assertBalancedLines(feeLines);
        const feeEntry: FinLedgerEntry = {
          id: retFeeId,
          date: params.date,
          type: 'expense',
          amount: returnFee,
          category: 'Return courier cost',
          description: `Return courier cost ৳${returnFee.toFixed(2)} for ${orderLabel} (${
            payAcc ? payAcc.name : 'Courier Payable'
          })`.slice(0, 400),
          lines: feeLines,
          totalDebit: feeTotals.totalDebit,
          totalCredit: feeTotals.totalCredit,
          accountIds: extractAccountIdsFromLines(feeLines),
          isPreOpening: false,
          isOpening: false,
          ...(brandCode ? { sellingBrand: brandCode } : {}),
          source: {
            type: 'courier_settlement',
            id: order.id,
            customerName: order.customerName,
            note: 'return_courier_cost',
          },
          createdAt: now + 1,
          createdBy: user.id,
          createdByName: user.name || user.email || 'Super Admin',
        };
        writeLedgerEntryInTransaction({
          txn,
          entry: feeEntry,
          accountSnapsById,
          accountRunningDeltas,
          actor: { id: user.id, name: user.name || user.email || 'Super Admin', email: user.email },
          now: now + 1,
          summaryState,
          overdraftOverrideReason: params.overdraftOverrideReason,
        });
        postedReturnFee = true;
      }

      writeFinSummaryStateInTransaction(txn, summaryState);

      txn.update(
        orderRef,
        sanitizeData({
          courierSettlementStatus: 'returned',
          courierReturnOutcome: cleanOutcome.slice(0, 240),
          courierReturnAt: now,
          ...(returnFee > 0
            ? {
                returnCourierCost: returnFee,
                returnCourierCostAccountId: params.paymentAccountId || 'courier_payable',
              }
            : {}),
        })
      );
    });

    invalidateFinCache(['accounts', 'aggregations', 'reversedIds', 'summaryGlobal', 'summaryDaily']);
    return {
      reversedSale,
      postedReturnFee,
      ...(reversedSale ? { reversalLedgerId: revSaleId } : {}),
      ...(postedReturnFee ? { returnFeeLedgerId: retFeeId } : {}),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, FIN_COLLECTIONS.LEDGER);
  }
}

/**
 * Pays Courier Payable (2300) OR pays courier fee on a prepaid external-courier order
 * clearing Delivery Charges Held (2150).
 */
export async function postPayCourierBalanceTransaction(
  params:
    | {
        mode: 'pay_payable';
        courierName: string;
        amount: number;
        paymentAccountId: string;
        date: string;
        referenceNo?: string;
        note?: string;
        overdraftOverrideReason?: string;
      }
    | {
        mode: 'pay_prepaid_order_fee';
        orderId: string;
        courierName: string;
        deliveryChargeBilled: number;
        actualFeePaid: number;
        paymentAccountId: string;
        date: string;
        referenceNo?: string;
        overdraftOverrideReason?: string;
      },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<{ ledgerId: string }> {
  if (!params.paymentAccountId || params.paymentAccountId === 'cash_in_hand') {
    throw new Error('Select a valid Bank / MFS account (Cash in Hand is disabled).');
  }
  const couriers = params.mode === 'pay_prepaid_order_fee' ? await getFinCouriers() : [];
  const now = Date.now();
  const ledgerId =
    params.mode === 'pay_prepaid_order_fee'
      ? getOrderCourierFeeLedgerId(params.orderId)
      : `cpay_${now}_${Math.random().toString(36).slice(2, 7)}`;

  try {
    await runTransaction(db, async (txn) => {
      const accRef = doc(db, FIN_COLLECTIONS.ACCOUNTS, params.paymentAccountId);
      const existingRef = doc(db, FIN_COLLECTIONS.LEDGER, ledgerId);
      const orderRef = params.mode === 'pay_prepaid_order_fee' ? doc(db, 'orders', params.orderId) : null;

      const [accSnap, existingSnap, orderSnap, summaryState] = await Promise.all([
        txn.get(accRef),
        txn.get(existingRef),
        orderRef ? txn.get(orderRef) : Promise.resolve(null),
        readFinSummaryRefsInTransaction(txn, [params.date], now),
      ]);

      if (existingSnap.exists()) {
        throw new Error(`Duplicate courier payment blocked (${ledgerId}).`);
      }
      if (!accSnap.exists()) {
        throw new Error(`Payment account "${params.paymentAccountId}" not found.`);
      }
      const payAcc = { ...(accSnap.data() as FinAccount), id: accSnap.id };
      if (!payAcc.active) {
        throw new Error(`Payment account "${payAcc.name}" is inactive.`);
      }

      let lines: FinLedgerLine[];
      let amountForEntry = 0;
      let description = '';
      let brandCode = '';
      let sourceId = '';
      let customerName: string | undefined;

      if (params.mode === 'pay_payable') {
        amountForEntry = roundMoney2(params.amount);
        lines = buildPayCourierPayableLines({
          amount: amountForEntry,
          paymentAccount: payAcc,
          courierName: params.courierName,
          referenceNo: params.referenceNo,
          memo: params.note,
        });
        description = `Paid ${params.courierName} payable ৳${amountForEntry.toFixed(2)} from ${payAcc.name}${
          params.referenceNo?.trim() ? ` · Ref: ${params.referenceNo.trim()}` : ''
        }`;
        sourceId = params.courierName;
      } else {
        if (!orderSnap || !orderSnap.exists()) {
          throw new Error(`Order "${params.orderId}" not found.`);
        }
        const order = { id: orderSnap.id, ...(orderSnap.data() as Omit<Order, 'id'>) } as Order;
        const resolvedCourier = resolveFinCourierFromOrder(order, couriers);
        if (resolvedCourier.deliveryType === 'own_delivery') {
          throw new Error('Sky Express (Own Delivery) orders have no external courier fee.');
        }
        const codAmount = roundMoney2(
          Math.max(0, roundMoney2(order.totalAmount || 0) - roundMoney2(order.amountPaid || 0))
        );
        if (codAmount > 0) {
          throw new Error(
            `Pay courier fee is restricted to fully prepaid external-courier orders (remaining COD ৳${codAmount.toFixed(
              2
            )}). External COD orders settle courier fee during Courier Settlement.`
          );
        }
        brandCode = order.subBrand ? normalizeSubBrandCode(order.subBrand) : '';
        sourceId = order.id;
        customerName = order.customerName;
        amountForEntry = roundMoney2(params.actualFeePaid);
        lines = buildPayCourierFeeLines({
          deliveryChargeBilled: params.deliveryChargeBilled,
          courierFeeActual: amountForEntry,
          paymentAccount: payAcc,
          memo: `Paid ${params.courierName} fee for ${order.invoiceId || order.id}`,
        });
        description = `Paid ${params.courierName} fee ৳${amountForEntry.toFixed(2)} for ${
          order.invoiceId || order.id
        } from ${payAcc.name}`;

        txn.update(
          orderRef!,
          sanitizeData({
            courierFeeActual: amountForEntry,
            courierFeePaid: amountForEntry,
            courierFeePaidAccountId: payAcc.id,
            courierSettlementStatus: 'settled',
            courierSettledAt: now,
            courierSettledDate: params.date,
            courierSettlementLedgerId: ledgerId,
            ...(params.referenceNo?.trim() ? { courierSettlementRef: params.referenceNo.trim() } : {}),
          })
        );
      }

      const totals = assertBalancedLines(lines);
      const entry: FinLedgerEntry = {
        id: ledgerId,
        date: params.date,
        type: 'courier_settlement',
        amount: amountForEntry,
        category: 'Courier Payment',
        description: description.slice(0, 400),
        lines,
        totalDebit: totals.totalDebit,
        totalCredit: totals.totalCredit,
        accountIds: extractAccountIdsFromLines(lines),
        isPreOpening: false,
        isOpening: false,
        ...(brandCode ? { sellingBrand: brandCode } : {}),
        source: {
          type: 'courier_settlement',
          id: sourceId,
          ...(customerName ? { customerName } : {}),
          note: params.referenceNo?.trim() || params.mode,
        },
        createdAt: now,
        createdBy: user.id,
        createdByName: user.name || user.email || 'Super Admin',
      };

      writeLedgerEntryInTransaction({
        txn,
        entry,
        accountSnapsById: new Map([[payAcc.id, payAcc]]),
        accountRunningDeltas: new Map(),
        actor: { id: user.id, name: user.name || user.email || 'Super Admin', email: user.email },
        now,
        summaryState,
        overdraftOverrideReason: params.overdraftOverrideReason,
      });
      writeFinSummaryStateInTransaction(txn, summaryState);
    });

    invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    return { ledgerId };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, FIN_COLLECTIONS.LEDGER);
  }
}

/**
 * Reverses a posted courier settlement ledger voucher with a mandatory reason,
 * restoring account balances and reverting the order's courierSettlementStatus cleanly.
 */
export async function reverseCourierSettlementTransaction(
  params: {
    ledgerEntryId: string;
    orderId: string;
    reason: string;
    overdraftOverrideReason?: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<{ reversalId: string }> {
  const cleanReason = params.reason.trim();
  if (!cleanReason) {
    throw new Error('Mandatory reason is required to reverse a courier settlement.');
  }
  const now = Date.now();
  const revId = getCourierSettlementReversalId(params.ledgerEntryId);

  try {
    await runTransaction(db, async (txn) => {
      const origRef = doc(db, FIN_COLLECTIONS.LEDGER, params.ledgerEntryId);
      const revRef = doc(db, FIN_COLLECTIONS.LEDGER, revId);
      const orderRef = doc(db, 'orders', params.orderId);

      const [origSnap, revSnap, orderSnap] = await Promise.all([
        txn.get(origRef),
        txn.get(revRef),
        txn.get(orderRef),
      ]);

      if (!origSnap.exists()) {
        throw new Error(`Settlement ledger entry "${params.ledgerEntryId}" not found.`);
      }
      if (revSnap.exists()) {
        throw new Error(`Settlement entry "${params.ledgerEntryId}" was already reversed.`);
      }
      const origEntry = { ...(origSnap.data() as FinLedgerEntry), id: origSnap.id };
      const [accSnaps, summaryState] = await Promise.all([
        Promise.all(
          (origEntry.accountIds || []).map((aid) => txn.get(doc(db, FIN_COLLECTIONS.ACCOUNTS, aid)))
        ),
        readFinSummaryRefsInTransaction(txn, [origEntry.date], now),
      ]);
      const accountSnapsById = new Map<string, FinAccount>();
      for (const s of accSnaps) {
        if (s.exists()) {
          accountSnapsById.set(s.id, { ...(s.data() as FinAccount), id: s.id });
        }
      }

      const revLines = buildReversalLines(origEntry.lines);
      const totals = assertBalancedLines(revLines);
      const revEntry: FinLedgerEntry = {
        id: revId,
        date: getDhakaIsoDate(new Date(now)),
        type: 'reversal',
        amount: totals.totalDebit,
        category: origEntry.category || 'Courier Settlement',
        description: `Reversal of ${origEntry.description}`.slice(0, 400),
        lines: revLines,
        totalDebit: totals.totalDebit,
        totalCredit: totals.totalCredit,
        accountIds: extractAccountIdsFromLines(revLines),
        isPreOpening: false,
        isOpening: false,
        ...(origEntry.sellingBrand ? { sellingBrand: origEntry.sellingBrand } : {}),
        reversesEntryId: origEntry.id,
        reversesEntryType: origEntry.type,
        reversesEntryDate: origEntry.date,
        reversalReason: cleanReason.slice(0, 250),
        source: {
          type: 'courier_settlement',
          id: params.orderId,
          customerName: origEntry.source?.customerName,
          note: `reversal:${origEntry.id}`,
        },
        createdAt: now,
        createdBy: user.id,
        createdByName: user.name || user.email || 'Super Admin',
      };

      writeLedgerEntryInTransaction({
        txn,
        entry: revEntry,
        accountSnapsById,
        accountRunningDeltas: new Map(),
        actor: { id: user.id, name: user.name || user.email || 'Super Admin', email: user.email },
        now,
        summaryState,
        targetEntryForReversal: origEntry,
        overdraftOverrideReason: params.overdraftOverrideReason,
      });
      writeFinSummaryStateInTransaction(txn, summaryState);

      if (orderSnap.exists()) {
        const order = orderSnap.data() as Order;
        const revertedStatus: OrderCourierSettlementStatus =
          order.status === 'Delivered' ? 'delivered_unsettled' : 'with_courier';
        txn.update(
          orderRef,
          sanitizeData({
            courierSettlementStatus: revertedStatus,
            courierSettledAt: null,
            courierSettledDate: null,
            courierActualReceived: 0,
            courierShortfallAmount: 0,
            courierExcessAmount: 0,
            courierSettlementLedgerId: null,
            courierSettlementBatchId: null,
            courierSettlementRef: null,
            courierDisputeResolution: null,
            courierDisputeResolvedAt: null,
            courierDisputeReason: null,
          })
        );
      }
    });

    invalidateFinCache(['accounts', 'aggregations', 'reversedIds', 'summaryGlobal', 'summaryDaily']);
    return { reversalId: revId };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, FIN_COLLECTIONS.LEDGER);
  }
}
