import {
  collection,
  doc,
  documentId,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  where,
} from '../firebase/meteredFirestore';
import type { DocumentSnapshot, QueryConstraint } from 'firebase/firestore';
import { db } from '../firebase/config';
import { handleFirestoreError, OperationType } from '../firebase/sessionProfile';
import {
  getDhakaDayDiff,
  getDhakaDayRange,
  getDhakaIsoDate,
  getDhakaMonthRange,
  getDhakaWeekRange,
} from '../utils/dhakaDate';
import { sanitizeClonedDomForHtml2Canvas } from '../utils/html2canvasColorSanitize';
import { getImageUrl } from '../utils/imgUrl';
import {
  PARENT_COMPANY_NAME,
  formatBrandBadgeMeta,
  normalizeSubBrandCode,
  resolveSubBrandMeta,
} from '../utils/subBrands';
import { APP_LOGO_URL, resolveAppLogoUrl } from '../utils/brandLogos';
import type {
  CompanySettings,
  FinAccount,
  FinCourier,
  FinDailySummaryDoc,
  FinGlobalSummaryDoc,
  FinLedgerEntry,
  FinNumberDisplayFormat,
  Order,
  PreOrder,
  SubBrand,
} from '../types';
import { COA_CODES, toPaisa } from './chartOfAccounts';
import {
  FIN_COLLECTIONS,
  FIN_CACHE_TTL_MS,
  getFinSummaryDailyRange,
  getFinSummaryGlobal,
  getReversedEntryIdsSet,
  registerFinPageCacheClearer,
} from './finDb';
import { formatBDTAmount, formatDigits, roundMoney2 } from './format';
import {
  computeOrderDeliveryBilled,
  resolveFinCourierFromOrder,
} from './salesPosting';

// ==========================================
// DATE PRESETS (Asia/Dhaka, Week starts Saturday = 6)
// ==========================================

export type SalesDatePreset =
  | 'today'
  | 'this_week'
  | 'this_month'
  | 'last_month'
  | 'custom';

export function resolveSalesDatePresetRange(
  preset: SalesDatePreset,
  now: Date = new Date()
): { startIso: string; endIso: string } {
  if (preset === 'today') {
    return getDhakaDayRange(now);
  }
  if (preset === 'this_week') {
    return getDhakaWeekRange(now, 6); // Saturday start
  }
  if (preset === 'last_month') {
    const todayIso = getDhakaIsoDate(now);
    const [yStr, mStr] = todayIso.split('-');
    const year = Number(yStr);
    const month = Number(mStr); // 1..12
    const prevYear = month === 1 ? year - 1 : year;
    const prevMonth = month === 1 ? 12 : month - 1;
    const anchor = new Date(Date.UTC(prevYear, prevMonth - 1, 15));
    return getDhakaMonthRange(anchor);
  }
  return getDhakaMonthRange(now);
}

// ==========================================
// CUSTOMER DUE + COD IN TRANSIT + ADVANCES
// ==========================================

/**
 * Delivery charge is NEVER part of customer product due.
 */
export function computeOrderProductDueExcludingDelivery(order: Pick<Order, 'totalAmount' | 'amountPaid' | 'shippingCharge' | 'deliveryChargeBilled'>): number {
  const deliveryBilled = computeOrderDeliveryBilled(order);
  const productTotal = roundMoney2(Math.max(0, (order.totalAmount || 0) - deliveryBilled));
  const paid = roundMoney2(Math.max(0, order.amountPaid || 0));
  return roundMoney2(Math.max(0, productTotal - paid));
}

export interface CustomerDueOrderItem {
  order: Order;
  orderId: string;
  invoiceLabel: string;
  sellingBrand: string;
  orderDateIso: string;
  ageDays: number;
  productTotal: number;
  deliveryChargeBilled: number;
  amountPaid: number;
  productDue: number;
}

export interface CustomerDueGroup {
  groupKey: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  sellingBrand: string;
  orderCount: number;
  totalDue: number;
  oldestDueDate: string;
  oldestAgeDays: number;
  bucket0_7: number;
  bucket8_30: number;
  bucket31Plus: number;
  orders: CustomerDueOrderItem[];
}

export interface CourierInTransitSummary {
  courierId: string;
  courierName: string;
  orderCount: number;
  deliveredAwaitingCount: number;
  disputedCount: number;
  withCourierCount: number;
  totalCodInTransit: number;
  oldestDate: string;
  oldestAgeDays: number;
}

export interface CustomerAdvanceHeldRow {
  id: string;
  sourceType: 'pre_order' | 'order';
  linkedNumber: string;
  customerName: string;
  customerPhone: string;
  sellingBrand: string;
  amount: number;
  date: string;
  status: string;
}

export interface CustomerDueBreakdownResult {
  customerGroups: CustomerDueGroup[];
  totalCustomerDue: number;
  agingSummary: {
    bucket0_7: number;
    bucket8_30: number;
    bucket31Plus: number;
  };
  courierSummaries: CourierInTransitSummary[];
  totalCourierCodInTransit: number;
  advancesRows: CustomerAdvanceHeldRow[];
  operationalAdvancesTotal: number;
  coa2100Balance: number;
  advancesVariance: number;
}

export function buildCustomerDueBreakdown(params: {
  orders: Order[];
  preOrders: PreOrder[];
  couriers: FinCourier[];
  coa2100Balance: number;
  brandFilter?: string;
  searchQuery?: string;
  startDate?: string;
  endDate?: string;
  todayIso?: string;
}): CustomerDueBreakdownResult {
  const todayIso = params.todayIso || getDhakaIsoDate();
  const brandFilter = normalizeSubBrandCode(params.brandFilter || 'ALL');
  const q = (params.searchQuery || '').trim().toLowerCase();

  const matchesFilters = (brandRaw?: string | null, name?: string, phone?: string, dateIso?: string, extraRef?: string) => {
    const brandCode = normalizeSubBrandCode(brandRaw || '') || 'UNASSIGNED';
    if (brandFilter && brandFilter !== 'ALL' && brandCode !== brandFilter) {
      return false;
    }
    if (params.startDate && dateIso && dateIso < params.startDate) return false;
    if (params.endDate && dateIso && dateIso > params.endDate) return false;
    if (q) {
      const hay = `${name || ''} ${phone || ''} ${extraRef || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };

  // (a) Customers who owe us (own_delivery / credit orders with unpaid product due; NEVER external courier COD)
  const groupMap = new Map<string, CustomerDueGroup>();
  const courierMap = new Map<string, CourierInTransitSummary>();

  for (const order of params.orders) {
    if (!order || order.status === 'Returned/Cancelled') continue;
    const orderDateIso = getDhakaIsoDate(new Date(order.createdAt || Date.now()));
    const resolvedCourier = resolveFinCourierFromOrder(order, params.couriers);
    const isOwnDelivery = resolvedCourier.deliveryType === 'own_delivery';
    const brandCode = normalizeSubBrandCode(order.subBrand) || 'UNASSIGNED';
    const invLabel = order.invoiceId || order.preOrderNumber || order.id;

    if (!matchesFilters(brandCode, order.customerName, order.customerPhone, orderDateIso, invLabel)) {
      continue;
    }

    if (isOwnDelivery) {
      const productDue = computeOrderProductDueExcludingDelivery(order);
      if (productDue <= 0) continue;

      const deliveryChargeBilled = computeOrderDeliveryBilled(order);
      const productTotal = roundMoney2(Math.max(0, (order.totalAmount || 0) - deliveryChargeBilled));
      const ageDays = Math.max(0, getDhakaDayDiff(orderDateIso, todayIso));

      const phoneOrId = (order.customerPhone || order.customerId || order.customerName || 'unknown')
        .trim()
        .toLowerCase();
      const groupKey = `${brandCode}::${phoneOrId}`;

      const item: CustomerDueOrderItem = {
        order,
        orderId: order.id,
        invoiceLabel: invLabel,
        sellingBrand: brandCode,
        orderDateIso,
        ageDays,
        productTotal,
        deliveryChargeBilled,
        amountPaid: roundMoney2(order.amountPaid || 0),
        productDue,
      };

      const existing = groupMap.get(groupKey) || {
        groupKey,
        customerId: order.customerId || '',
        customerName: order.customerName || 'Walk-in Customer',
        customerPhone: order.customerPhone || '',
        sellingBrand: brandCode,
        orderCount: 0,
        totalDue: 0,
        oldestDueDate: orderDateIso,
        oldestAgeDays: ageDays,
        bucket0_7: 0,
        bucket8_30: 0,
        bucket31Plus: 0,
        orders: [],
      };

      existing.orderCount += 1;
      existing.totalDue = roundMoney2(existing.totalDue + productDue);
      if (orderDateIso < existing.oldestDueDate) {
        existing.oldestDueDate = orderDateIso;
      }
      if (ageDays > existing.oldestAgeDays) {
        existing.oldestAgeDays = ageDays;
      }
      if (ageDays <= 7) {
        existing.bucket0_7 = roundMoney2(existing.bucket0_7 + productDue);
      } else if (ageDays <= 30) {
        existing.bucket8_30 = roundMoney2(existing.bucket8_30 + productDue);
      } else {
        existing.bucket31Plus = roundMoney2(existing.bucket31Plus + productDue);
      }
      existing.orders.push(item);
      groupMap.set(groupKey, existing);
    } else {
      // (b) External courier COD in transit / awaiting settlement / disputed shortfall
      if (order.courierSettlementStatus === 'settled' || order.courierSettlementStatus === 'returned') {
        continue;
      }
      const codRemaining =
        order.courierSettlementStatus === 'disputed'
          ? roundMoney2(order.courierShortfallAmount || 0)
          : roundMoney2(Math.max(0, (order.totalAmount || 0) - (order.amountPaid || 0)));
      if (codRemaining <= 0) continue;

      const ageDays = Math.max(0, getDhakaDayDiff(orderDateIso, todayIso));
      const existing = courierMap.get(resolvedCourier.courierId) || {
        courierId: resolvedCourier.courierId,
        courierName: resolvedCourier.courierName,
        orderCount: 0,
        deliveredAwaitingCount: 0,
        disputedCount: 0,
        withCourierCount: 0,
        totalCodInTransit: 0,
        oldestDate: orderDateIso,
        oldestAgeDays: ageDays,
      };
      existing.orderCount += 1;
      existing.totalCodInTransit = roundMoney2(existing.totalCodInTransit + codRemaining);
      if (order.courierSettlementStatus === 'disputed') {
        existing.disputedCount += 1;
      } else if (order.status === 'Delivered') {
        existing.deliveredAwaitingCount += 1;
      } else {
        existing.withCourierCount += 1;
      }
      if (orderDateIso < existing.oldestDate) existing.oldestDate = orderDateIso;
      if (ageDays > existing.oldestAgeDays) existing.oldestAgeDays = ageDays;
      courierMap.set(resolvedCourier.courierId, existing);
    }
  }

  const customerGroups = Array.from(groupMap.values()).sort(
    (a, b) => b.totalDue - a.totalDue || b.oldestAgeDays - a.oldestAgeDays
  );
  const totalCustomerDue = roundMoney2(customerGroups.reduce((s, g) => s + g.totalDue, 0));
  const agingSummary = {
    bucket0_7: roundMoney2(customerGroups.reduce((s, g) => s + g.bucket0_7, 0)),
    bucket8_30: roundMoney2(customerGroups.reduce((s, g) => s + g.bucket8_30, 0)),
    bucket31Plus: roundMoney2(customerGroups.reduce((s, g) => s + g.bucket31Plus, 0)),
  };

  const courierSummaries = Array.from(courierMap.values()).sort(
    (a, b) => b.totalCodInTransit - a.totalCodInTransit
  );
  const totalCourierCodInTransit = roundMoney2(
    courierSummaries.reduce((s, c) => s + c.totalCodInTransit, 0)
  );

  // (c) Customer Advances Held (active pre-orders not Delivered/Cancelled/Refunded with advancePaid > 0)
  const advancesRows: CustomerAdvanceHeldRow[] = [];
  for (const po of params.preOrders) {
    if (!po) continue;
    if (['Delivered', 'Cancelled', 'Refunded'].includes(po.status)) continue;
    if (po.convertedOrderId) continue; // Converted pre-orders transfer into Order settlement
    const adv = roundMoney2(Math.max(0, po.advancePaid || 0));
    if (adv <= 0) continue;
    const poDate = getDhakaIsoDate(new Date(po.createdAt || Date.now()));
    const brandCode = normalizeSubBrandCode(po.subBrand) || 'UNASSIGNED';
    if (!matchesFilters(brandCode, po.customerName, po.customerPhone, poDate, po.preOrderNumber)) {
      continue;
    }
    advancesRows.push({
      id: po.id,
      sourceType: 'pre_order',
      linkedNumber: po.preOrderNumber || po.id,
      customerName: po.customerName || 'Customer',
      customerPhone: po.customerPhone || '',
      sellingBrand: brandCode,
      amount: adv,
      date: poDate,
      status: po.status,
    });
  }

  advancesRows.sort((a, b) => b.date.localeCompare(a.date));
  const operationalAdvancesTotal = roundMoney2(advancesRows.reduce((s, r) => s + r.amount, 0));
  const coa2100Balance = roundMoney2(params.coa2100Balance || 0);
  const advancesVariance = roundMoney2(operationalAdvancesTotal - coa2100Balance);

  return {
    customerGroups,
    totalCustomerDue,
    agingSummary,
    courierSummaries,
    totalCourierCodInTransit,
    advancesRows,
    operationalAdvancesTotal,
    coa2100Balance,
    advancesVariance,
  };
}

export interface CustomerDuePageResult {
  orders: Order[];
  preOrders: PreOrder[];
  orderHasMore: boolean;
  orderLastDoc: DocumentSnapshot | null;
  preOrderHasMore: boolean;
  preOrderLastDoc: DocumentSnapshot | null;
  coa2100Balance: number;
}

const customerDuePageCache = new Map<string, { data: CustomerDuePageResult; fetchedAt: number }>();
const customerDuePageInFlight = new Map<string, Promise<CustomerDuePageResult>>();
const salesCollectionPageCache = new Map<string, { data: SalesCollectionPageResult; fetchedAt: number }>();
const salesCollectionPageInFlight = new Map<string, Promise<SalesCollectionPageResult>>();

registerFinPageCacheClearer(() => {
  customerDuePageCache.clear();
  salesCollectionPageCache.clear();
});

/**
 * Low-read cursor-paginated loader for Customer Due & Advances (max 30 + 30 + 1 summary doc = 63 reads on open).
 * - Uses single-field queries only (`where + orderBy` on the same field, no composite index needed).
 * - Reads COA 2100 balance from cached `fin_summary/global` (1 doc read instead of scanning 500 fin_ledger docs).
 */
export async function fetchCustomerDuePage(params?: {
  orderCursor?: DocumentSnapshot | null;
  preOrderCursor?: DocumentSnapshot | null;
  loadOrders?: boolean;
  loadPreOrders?: boolean;
  pageSize?: number;
  includeSummary?: boolean;
  forceRefresh?: boolean;
}): Promise<CustomerDuePageResult> {
  const pageSize = Math.min(Math.max(params?.pageSize ?? 30, 10), 50);
  const shouldLoadOrders = params?.loadOrders !== false;
  const shouldLoadPreOrders = params?.loadPreOrders !== false;

  const isFirstPage = !params?.orderCursor && !params?.preOrderCursor;
  const cacheKey = isFirstPage
    ? `${pageSize}:${shouldLoadOrders ? 1 : 0}:${shouldLoadPreOrders ? 1 : 0}:${params?.includeSummary !== false ? 1 : 0}`
    : '';

  if (cacheKey && !params?.forceRefresh) {
    const cached = customerDuePageCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < FIN_CACHE_TTL_MS) {
      return cached.data;
    }
    const existing = customerDuePageInFlight.get(cacheKey);
    if (existing) return existing;
  }

  const run = (async (): Promise<CustomerDuePageResult> => {
    try {
      const ordersQ = params?.orderCursor
        ? query(
            collection(db, 'orders'),
            where('amountDue', '>', 0),
            orderBy('amountDue', 'desc'),
            startAfter(params.orderCursor),
            limit(pageSize + 1)
          )
        : query(
            collection(db, 'orders'),
            where('amountDue', '>', 0),
            orderBy('amountDue', 'desc'),
            limit(pageSize + 1)
          );

      const preOrdersQ = params?.preOrderCursor
        ? query(
            collection(db, 'preOrders'),
            where('advancePaid', '>', 0),
            orderBy('advancePaid', 'desc'),
            startAfter(params.preOrderCursor),
            limit(pageSize + 1)
          )
        : query(
            collection(db, 'preOrders'),
            where('advancePaid', '>', 0),
            orderBy('advancePaid', 'desc'),
            limit(pageSize + 1)
          );

      const [dueOrdersSnap, activePoSnap, globalSummary] = await Promise.all([
        shouldLoadOrders ? getDocs(ordersQ) : Promise.resolve(null),
        shouldLoadPreOrders ? getDocs(preOrdersQ) : Promise.resolve(null),
        params?.includeSummary !== false
          ? getFinSummaryGlobal({ forceRefresh: params?.forceRefresh })
          : Promise.resolve(null),
      ]);

      const orderDocs = dueOrdersSnap?.docs || [];
      const orderHasMore = orderDocs.length > pageSize;
      const trimmedOrders = orderHasMore ? orderDocs.slice(0, pageSize) : orderDocs;
      const orders = trimmedOrders.map((d) => ({ id: d.id, ...d.data() } as Order));
      const orderLastDoc = trimmedOrders.length > 0 ? trimmedOrders[trimmedOrders.length - 1] : null;

      const poDocs = activePoSnap?.docs || [];
      const preOrderHasMore = poDocs.length > pageSize;
      const trimmedPos = preOrderHasMore ? poDocs.slice(0, pageSize) : poDocs;
      const preOrders = trimmedPos.map((d) => ({ id: d.id, ...d.data() } as PreOrder));
      const preOrderLastDoc = trimmedPos.length > 0 ? trimmedPos[trimmedPos.length - 1] : null;

      const result: CustomerDuePageResult = {
        orders,
        preOrders,
        orderHasMore,
        orderLastDoc,
        preOrderHasMore,
        preOrderLastDoc,
        coa2100Balance: roundMoney2(globalSummary?.coa2100Balance || 0),
      };
      if (cacheKey) {
        customerDuePageCache.set(cacheKey, { data: result, fetchedAt: Date.now() });
      }
      return result;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'orders');
    }
  })().finally(() => {
    if (cacheKey && customerDuePageInFlight.get(cacheKey) === run) {
      customerDuePageInFlight.delete(cacheKey);
    }
  });

  if (cacheKey) customerDuePageInFlight.set(cacheKey, run);
  return run;
}

/**
 * @deprecated Use `fetchCustomerDuePage` instead. Bounded to 30 orders + 30 pre-orders + fin_summary/global.
 */
export async function fetchCustomerDueWorkspaceData(): Promise<{
  orders: Order[];
  preOrders: PreOrder[];
  coa2100Balance: number;
}> {
  const page = await fetchCustomerDuePage({ pageSize: 30, includeSummary: true });
  return {
    orders: page.orders,
    preOrders: page.preOrders,
    coa2100Balance: page.coa2100Balance,
  };
}

// ==========================================
// SALES & COLLECTION ANALYTICS (FROM fin_ledger)
// ==========================================

export interface SalesCollectionKpis {
  productSalesRevenue: number;
  cogs: number;
  grossProfit: number;
  deliveryHeldNet: number;
  deliveryMarginAndIncome: number;
  totalCollected: number;
  collectedByAccount: Record<string, number>;
  dueCreatedNet: number;
  courierDueNet: number;
  recognizedOrderCount: number;
  belowCostCount: number;
}

export interface DailySalesCollectionPoint {
  date: string;
  salesRevenue: number;
  collected: number;
}

export interface SalesOrderRow {
  ledgerId: string;
  orderId: string;
  date: string;
  invoiceLabel: string;
  sellingBrand: string;
  customerName: string;
  revenue: number;
  cogs: number;
  grossProfit: number;
  paid: number;
  due: number;
  status: string;
  isBelowCost: boolean;
}

export interface SalesCollectionAnalyticsResult {
  kpis: SalesCollectionKpis;
  dailySeries: DailySalesCollectionPoint[];
  orderRows: SalesOrderRow[];
}

export function computeSalesCollectionAnalyticsFromLedger(params: {
  entries: FinLedgerEntry[];
  reversedIds: Set<string>;
  ordersById: Map<string, Order>;
  accounts: FinAccount[];
  startDate?: string;
  endDate?: string;
  brandFilter?: string;
}): SalesCollectionAnalyticsResult {
  const brandFilter = normalizeSubBrandCode(params.brandFilter || 'ALL');
  const activeReversed = new Set<string>(params.reversedIds);
  for (const e of params.entries) {
    if (e.type === 'reversal' && e.reversesEntryId) {
      activeReversed.add(e.reversesEntryId);
    }
  }

  let salesPaisa = 0;
  let cogsPaisa = 0;
  let delHeldPaisa = 0;
  let delMarginPaisa = 0;
  let dueCreatedPaisa = 0;
  let courierDuePaisa = 0;

  const accountCashPaisa = new Map<string, number>();
  for (const a of params.accounts) {
    accountCashPaisa.set(a.id, 0);
  }

  const dailyMap = new Map<string, { salesPaisa: number; collectedPaisa: number }>();
  const orderRows: SalesOrderRow[] = [];

  for (const entry of params.entries) {
    // Reversal netting: exclude reversed original entries and reversal docs themselves
    // (mirrors Transactions tab net view so Sales KPIs reconcile 1:1 with Transactions)
    if (entry.type === 'reversal') continue;
    if (activeReversed.has(entry.id) || entry.reversedByEntryId) continue;

    if (params.startDate && entry.date < params.startDate) continue;
    if (params.endDate && entry.date > params.endDate) continue;

    const entryBrand = normalizeSubBrandCode(entry.sellingBrand || '');
    if (brandFilter && brandFilter !== 'ALL' && entryBrand !== brandFilter) continue;

    const isSalesFlowType =
      entry.type === 'sale' ||
      entry.type === 'advance' ||
      entry.type === 'courier_settlement';
    if (!isSalesFlowType) continue;

    let entryRevenuePaisa = 0;
    let entryCogsPaisa = 0;
    let entryCollectedPaisa = 0;

    for (const line of entry.lines || []) {
      const dr = toPaisa(line.debit);
      const cr = toPaisa(line.credit);

      if (line.coaCode === COA_CODES.SALES) {
        const net = cr - dr;
        salesPaisa += net;
        entryRevenuePaisa += net;
      } else if (line.coaCode === COA_CODES.COGS) {
        const net = dr - cr;
        cogsPaisa += net;
        entryCogsPaisa += net;
      } else if (line.coaCode === COA_CODES.DELIVERY_CHARGES_HELD) {
        delHeldPaisa += cr - dr;
      } else if (
        line.coaCode === COA_CODES.DELIVERY_MARGIN ||
        line.coaCode === COA_CODES.DELIVERY_INCOME
      ) {
        delMarginPaisa += cr - dr;
      } else if (line.coaCode === COA_CODES.CUSTOMER_DUE) {
        dueCreatedPaisa += dr - cr;
      } else if (line.coaCode === COA_CODES.COURIER_RECEIVABLE) {
        courierDuePaisa += dr - cr;
      }

      if (line.cashAccountId) {
        const cashInNet = dr - cr;
        accountCashPaisa.set(
          line.cashAccountId,
          (accountCashPaisa.get(line.cashAccountId) || 0) + cashInNet
        );
        entryCollectedPaisa += cashInNet;
      }
    }

    const dayRec = dailyMap.get(entry.date) || { salesPaisa: 0, collectedPaisa: 0 };
    dayRec.salesPaisa += entryRevenuePaisa;
    dayRec.collectedPaisa += entryCollectedPaisa;
    dailyMap.set(entry.date, dayRec);

    // Order table rows correspond to recognized sale entries (source.type === 'order' & category === 'Sales Recognition' or id ending '_sale')
    if (
      entry.type === 'sale' &&
      entry.source?.type === 'order' &&
      entry.source?.id &&
      (entry.id.endsWith('_sale') || entry.category === 'Sales Recognition')
    ) {
      const orderId = entry.source.id;
      const ord = params.ordersById.get(orderId);
      const revenue = roundMoney2(entryRevenuePaisa / 100);
      const cogs = roundMoney2(entryCogsPaisa / 100);
      const grossProfit = roundMoney2(revenue - cogs);
      const paid = roundMoney2(ord?.amountPaid || 0);
      const due = roundMoney2(ord?.amountDue || 0);
      const invoiceLabel = ord?.invoiceId || ord?.preOrderNumber || orderId;
      orderRows.push({
        ledgerId: entry.id,
        orderId,
        date: entry.date,
        invoiceLabel,
        sellingBrand: entryBrand || normalizeSubBrandCode(ord?.subBrand || '') || 'SAT',
        customerName: ord?.customerName || entry.source.customerName || 'Customer',
        revenue,
        cogs,
        grossProfit,
        paid,
        due,
        status: ord?.status || 'Confirmed',
        isBelowCost: grossProfit < 0,
      });
    }
  }

  orderRows.sort((a, b) => b.date.localeCompare(a.date) || a.invoiceLabel.localeCompare(b.invoiceLabel));

  const collectedByAccount: Record<string, number> = {};
  let totalCollectedPaisa = 0;
  for (const [accId, p] of accountCashPaisa.entries()) {
    collectedByAccount[accId] = roundMoney2(p / 100);
    totalCollectedPaisa += p;
  }

  const productSalesRevenue = roundMoney2(salesPaisa / 100);
  const cogs = roundMoney2(cogsPaisa / 100);
  const grossProfit = roundMoney2(productSalesRevenue - cogs);

  const dailySeries: DailySalesCollectionPoint[] = Array.from(dailyMap.entries())
    .map(([date, val]) => ({
      date,
      salesRevenue: roundMoney2(val.salesPaisa / 100),
      collected: roundMoney2(val.collectedPaisa / 100),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  return {
    kpis: {
      productSalesRevenue,
      cogs,
      grossProfit,
      deliveryHeldNet: roundMoney2(delHeldPaisa / 100),
      deliveryMarginAndIncome: roundMoney2(delMarginPaisa / 100),
      totalCollected: roundMoney2(totalCollectedPaisa / 100),
      collectedByAccount,
      dueCreatedNet: roundMoney2(dueCreatedPaisa / 100),
      courierDueNet: roundMoney2(courierDuePaisa / 100),
      recognizedOrderCount: orderRows.length,
      belowCostCount: orderRows.filter((r) => r.isBelowCost).length,
    },
    dailySeries,
    orderRows,
  };
}

// ==========================================
// BOUNDED ORDER CACHE & PAGINATED SALES ANALYTICS
// ==========================================

const ordersByIdCache = new Map<string, { data: Order | null; fetchedAt: number }>();

export function invalidateSalesOrdersCache(orderId?: string): void {
  if (orderId) {
    ordersByIdCache.delete(orderId);
  } else {
    ordersByIdCache.clear();
  }
}

export async function getOrdersByIdsCached(
  orderIds: string[],
  options?: { forceRefresh?: boolean }
): Promise<Map<string, Order>> {
  const uniqueIds = Array.from(new Set(orderIds.filter(Boolean))).slice(0, 40);
  const now = Date.now();
  const result = new Map<string, Order>();
  const toFetch: string[] = [];

  for (const id of uniqueIds) {
    const cached = ordersByIdCache.get(id);
    if (!options?.forceRefresh && cached && now - cached.fetchedAt < FIN_CACHE_TTL_MS) {
      if (cached.data) result.set(id, cached.data);
    } else {
      toFetch.push(id);
    }
  }

  if (toFetch.length > 0) {
    const chunks: string[][] = [];
    for (let i = 0; i < toFetch.length; i += 30) {
      chunks.push(toFetch.slice(i, i + 30));
    }
    const chunkSnaps = await Promise.all(
      chunks.map((chunk) =>
        getDocs(query(collection(db, 'orders'), where(documentId(), 'in', chunk)))
      )
    );
    const fetchedById = new Map<string, Order>();
    chunkSnaps.forEach((snap) => {
      snap.docs.forEach((d) => {
        fetchedById.set(d.id, { id: d.id, ...(d.data() as Omit<Order, 'id'>) } as Order);
      });
    });
    const fetchedAt = Date.now();
    toFetch.forEach((id) => {
      const ord = fetchedById.get(id) || null;
      ordersByIdCache.set(id, { data: ord, fetchedAt });
      if (ord) result.set(id, ord);
    });
  }

  return result;
}

export function computeSalesKpisFromSummaryDocs(params: {
  dailyDocs: FinDailySummaryDoc[];
  globalDoc: FinGlobalSummaryDoc | null;
  accounts: FinAccount[];
  brandFilter?: string;
  useGlobal?: boolean;
}): {
  kpis: SalesCollectionKpis | null;
  dailySeries: DailySalesCollectionPoint[];
} {
  const brand = normalizeSubBrandCode(params.brandFilter || 'ALL');
  const isAllBrands = !brand || brand === 'ALL';

  const buildZeroByAccount = (): Record<string, number> => {
    const map: Record<string, number> = {};
    for (const acc of params.accounts) map[acc.id] = 0;
    return map;
  };

  if (params.useGlobal) {
    const g = params.globalDoc;
    if (!g) return { kpis: null, dailySeries: [] };

    if (!isAllBrands) {
      const b = g.byBrand?.[brand];
      const salesRevenue = roundMoney2(b?.sales || 0);
      const cogs = roundMoney2(b?.cogs || 0);
      return {
        kpis: {
          productSalesRevenue: salesRevenue,
          cogs,
          grossProfit: roundMoney2(salesRevenue - cogs),
          deliveryHeldNet: 0,
          deliveryMarginAndIncome: 0,
          totalCollected: roundMoney2(b?.collected || 0),
          collectedByAccount: buildZeroByAccount(),
          dueCreatedNet: 0,
          courierDueNet: 0,
          recognizedOrderCount: b?.orders || 0,
          belowCostCount: 0,
        },
        dailySeries: [],
      };
    }

    const salesRevenue = roundMoney2(g.productSalesRevenue || 0);
    const cogs = roundMoney2(g.cogs || 0);
    const byAcc = buildZeroByAccount();
    let totalCollected = 0;
    Object.entries(g.collectedByAccount || {}).forEach(([accId, val]) => {
      const rounded = roundMoney2(Number(val) || 0);
      byAcc[accId] = rounded;
      totalCollected = roundMoney2(totalCollected + rounded);
    });

    return {
      kpis: {
        productSalesRevenue: salesRevenue,
        cogs,
        grossProfit: roundMoney2(salesRevenue - cogs),
        deliveryHeldNet: roundMoney2(g.coa2150Balance || 0),
        deliveryMarginAndIncome: roundMoney2(g.deliveryMarginNet || 0),
        totalCollected: g.totalCollected !== undefined ? roundMoney2(g.totalCollected) : totalCollected,
        collectedByAccount: byAcc,
        dueCreatedNet: roundMoney2(g.dueCreatedNet || 0),
        courierDueNet: roundMoney2(g.coa1300Balance || 0),
        recognizedOrderCount: g.recognizedOrderCount || 0,
        belowCostCount: g.belowCostCount || 0,
      },
      dailySeries: [],
    };
  }

  if (params.dailyDocs.length === 0) {
    return { kpis: null, dailySeries: [] };
  }

  const byAcc = buildZeroByAccount();
  let salesPaisa = 0;
  let cogsPaisa = 0;
  let delHeldPaisa = 0;
  let delMarginPaisa = 0;
  let dueCreatedPaisa = 0;
  let courierDuePaisa = 0;
  let totalCollectedPaisa = 0;
  let recognizedOrderCount = 0;
  let belowCostCount = 0;

  const dailySeries: DailySalesCollectionPoint[] = [];
  const sorted = [...params.dailyDocs].sort((a, b) => a.date.localeCompare(b.date));

  for (const day of sorted) {
    if (!isAllBrands) {
      const b = day.byBrand?.[brand];
      const rev = roundMoney2(b?.sales || 0);
      const dayCogs = roundMoney2(b?.cogs || 0);
      const dayCol = roundMoney2(b?.collected || 0);
      salesPaisa += toPaisa(rev);
      cogsPaisa += toPaisa(dayCogs);
      totalCollectedPaisa += toPaisa(dayCol);
      recognizedOrderCount += b?.orders || 0;
      dailySeries.push({
        date: day.date,
        salesRevenue: rev,
        collected: dayCol,
      });
    } else {
      const rev = roundMoney2(day.productSalesRevenue || 0);
      const dayCogs = roundMoney2(day.cogs || 0);
      salesPaisa += toPaisa(rev);
      cogsPaisa += toPaisa(dayCogs);
      delHeldPaisa += toPaisa(day.deliveryHeldNet || 0);
      delMarginPaisa += toPaisa(day.deliveryMarginNet || 0);
      dueCreatedPaisa += toPaisa(day.dueCreatedNet || 0);
      courierDuePaisa += toPaisa(day.courierDueNet || 0);
      recognizedOrderCount += day.recognizedOrderCount || 0;
      belowCostCount += day.belowCostCount || 0;

      let dayColPaisa = 0;
      Object.entries(day.collectedByAccount || {}).forEach(([accId, val]) => {
        const p = toPaisa(Number(val) || 0);
        byAcc[accId] = roundMoney2((byAcc[accId] || 0) + p / 100);
        dayColPaisa += p;
      });
      totalCollectedPaisa += dayColPaisa;
      dailySeries.push({
        date: day.date,
        salesRevenue: rev,
        collected: roundMoney2(dayColPaisa / 100),
      });
    }
  }

  const productSalesRevenue = roundMoney2(salesPaisa / 100);
  const cogs = roundMoney2(cogsPaisa / 100);

  return {
    kpis: {
      productSalesRevenue,
      cogs,
      grossProfit: roundMoney2(productSalesRevenue - cogs),
      deliveryHeldNet: roundMoney2(delHeldPaisa / 100),
      deliveryMarginAndIncome: roundMoney2(delMarginPaisa / 100),
      totalCollected: roundMoney2(totalCollectedPaisa / 100),
      collectedByAccount: byAcc,
      dueCreatedNet: roundMoney2(dueCreatedPaisa / 100),
      courierDueNet: roundMoney2(courierDuePaisa / 100),
      recognizedOrderCount,
      belowCostCount,
    },
    dailySeries,
  };
}

export interface SalesCollectionPageResult {
  entries: FinLedgerEntry[];
  reversedIds: Set<string>;
  ordersById: Map<string, Order>;
  hasMore: boolean;
  lastDoc: DocumentSnapshot | null;
  dailySummaries: FinDailySummaryDoc[];
  globalSummary: FinGlobalSummaryDoc | null;
}

/**
 * Low-read cursor-paginated loader for Sales & Collection:
 * - Reads 1 cursor page (`limit(pageSize + 1)`, default 30) from `fin_ledger`.
 * - Resolves ONLY the order IDs on this page via `getOrdersByIdsCached` (<= 30 docs, 2-min cache).
 * - Reads pre-aggregated `fin_summary` daily/global docs (<= 7–31 cached docs) for full-period KPIs & chart.
 */
export async function fetchSalesCollectionPage(params: {
  startDate?: string;
  endDate?: string;
  brandFilter?: string;
  pageSize?: number;
  cursor?: DocumentSnapshot | null;
  includeSummary?: boolean;
  forceRefresh?: boolean;
}): Promise<SalesCollectionPageResult> {
  const pageSize = Math.min(Math.max(params.pageSize ?? 30, 10), 50);
  const brandCode =
    params.brandFilter && params.brandFilter !== 'ALL'
      ? normalizeSubBrandCode(params.brandFilter)
      : '';

  const cacheKey = !params.cursor
    ? `${params.startDate || ''}:${params.endDate || ''}:${brandCode}:${pageSize}:${params.includeSummary !== false ? 1 : 0}`
    : '';

  if (cacheKey && !params.forceRefresh) {
    const cached = salesCollectionPageCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < FIN_CACHE_TTL_MS) {
      return cached.data;
    }
    const existing = salesCollectionPageInFlight.get(cacheKey);
    if (existing) return existing;
  }

  const run = (async (): Promise<SalesCollectionPageResult> => {
    const constraints: QueryConstraint[] = [];
    if (brandCode) {
      constraints.push(where('sellingBrand', '==', brandCode));
    }
    if (params.startDate) {
      constraints.push(where('date', '>=', params.startDate));
    }
    if (params.endDate) {
      constraints.push(where('date', '<=', params.endDate));
    }
    constraints.push(orderBy('date', 'desc'));
    constraints.push(orderBy('createdAt', 'desc'));
    if (params.cursor) {
      constraints.push(startAfter(params.cursor));
    }
    constraints.push(limit(pageSize + 1));

    try {
      const useDateSummary = Boolean(params.startDate && params.endDate);
      const [ledgerSnap, reversedIds, dailySummaries, globalSummary] = await Promise.all([
        getDocs(query(collection(db, FIN_COLLECTIONS.LEDGER), ...constraints)),
        getReversedEntryIdsSet({ forceRefresh: params.forceRefresh }),
        params.includeSummary !== false && useDateSummary
          ? getFinSummaryDailyRange({
              startDate: params.startDate!,
              endDate: params.endDate!,
              forceRefresh: params.forceRefresh,
            })
          : Promise.resolve([] as FinDailySummaryDoc[]),
        params.includeSummary !== false && !useDateSummary
          ? getFinSummaryGlobal({ forceRefresh: params.forceRefresh })
          : Promise.resolve(null),
      ]);

      const hasMore = ledgerSnap.docs.length > pageSize;
      const docs = hasMore ? ledgerSnap.docs.slice(0, pageSize) : ledgerSnap.docs;
      const entries = docs.map((d) => ({ ...(d.data() as FinLedgerEntry), id: d.id }));
      const lastDoc = docs.length > 0 ? docs[docs.length - 1] : null;

      const neededOrderIds = entries
        .filter((e) => e.source?.type === 'order' && e.source?.id)
        .map((e) => String(e.source!.id));
      const ordersById = await getOrdersByIdsCached(neededOrderIds, {
        forceRefresh: params.forceRefresh,
      });

      const result: SalesCollectionPageResult = {
        entries,
        reversedIds,
        ordersById,
        hasMore,
        lastDoc,
        dailySummaries,
        globalSummary,
      };
      if (cacheKey) {
        salesCollectionPageCache.set(cacheKey, { data: result, fetchedAt: Date.now() });
      }
      return result;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, FIN_COLLECTIONS.LEDGER);
    }
  })().finally(() => {
    if (cacheKey && salesCollectionPageInFlight.get(cacheKey) === run) {
      salesCollectionPageInFlight.delete(cacheKey);
    }
  });

  if (cacheKey) salesCollectionPageInFlight.set(cacheKey, run);
  return run;
}

/**
 * @deprecated Use `fetchSalesCollectionPage` instead. Bounded to 30 ledger docs + matching order docs.
 */
export async function fetchSalesCollectionLedgerAndOrders(params: {
  startDate?: string;
  endDate?: string;
  brandFilter?: string;
}): Promise<{
  entries: FinLedgerEntry[];
  reversedIds: Set<string>;
  ordersById: Map<string, Order>;
}> {
  const page = await fetchSalesCollectionPage({
    startDate: params.startDate,
    endDate: params.endDate,
    brandFilter: params.brandFilter,
    pageSize: 30,
    includeSummary: false,
  });
  return {
    entries: page.entries,
    reversedIds: page.reversedIds,
    ordersById: page.ordersById,
  };
}

// ==========================================
// EXCEL & EXPLICIT HEX PDF EXPORTS (WITH BRAND LOGO)
// ==========================================

export interface FinanceExportColumn {
  key: string;
  header: string;
  numeric?: boolean;
  width?: number;
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function resolveBrandHeaderForExport(params: {
  brandCode?: string;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
}): { title: string; logoUrl: string; accentHex: string } {
  const clean = normalizeSubBrandCode(params.brandCode || 'ALL');
  if (!clean || clean === 'ALL') {
    return {
      title: PARENT_COMPANY_NAME,
      logoUrl: resolveAppLogoUrl(params.companySettings?.logoUrl),
      accentHex: '#0F172A',
    };
  }
  const meta = resolveSubBrandMeta(clean, params.subBrands, params.companySettings);
  const badge = formatBrandBadgeMeta(clean, params.subBrands, params.companySettings);
  return {
    title: `${meta?.name || badge.label} (${PARENT_COMPANY_NAME})`,
    logoUrl: resolveAppLogoUrl(meta?.logoUrl),
    accentHex: badge.accentColor || '#0F172A',
  };
}

export async function exportFinanceTableToExcel(params: {
  title: string;
  filename: string;
  brandCode?: string;
  filterSummary: string;
  columns: FinanceExportColumn[];
  rows: Array<Record<string, unknown>>;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
}): Promise<void> {
  const brand = resolveBrandHeaderForExport(params);
  const generatedAt = new Date().toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const aoa: Array<Array<string | number>> = [
    [params.title],
    [`Entity / Brand: ${brand.title} | Exported: ${generatedAt}`],
    [`Filters: ${params.filterSummary || 'All'}`],
    [],
    params.columns.map((c) => c.header),
  ];

  for (const row of params.rows) {
    aoa.push(
      params.columns.map((col) => {
        const raw = row[col.key];
        if (raw === null || raw === undefined || raw === '') return col.numeric ? 0 : '';
        if (col.numeric) {
          const n = Number(raw);
          return Number.isFinite(n) ? n : 0;
        }
        const s = String(raw);
        return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      })
    );
  }

  const XLSX = await import('xlsx');
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = params.columns.map((c) => ({ wch: c.width || Math.max(14, c.header.length + 4) }));
  (ws as any)['!views'] = [{ state: 'frozen', ySplit: 5 }];
  const wb = XLSX.utils.book_new();
  const sheetName = params.title.replace(/[\\/?*[\]:]/g, '').slice(0, 31) || 'Finance';
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  const finalName = params.filename.endsWith('.xlsx') ? params.filename : `${params.filename}.xlsx`;
  XLSX.writeFile(wb, finalName);
}

/**
 * Strictly explicit hex-color A4 PDF export (no oklch / CSS variables anywhere)
 * using html2canvas + jsPDF with Brand name and logo.
 */
export async function exportFinanceTableToPdf(params: {
  title: string;
  filename: string;
  brandCode?: string;
  filterSummary: string;
  columns: FinanceExportColumn[];
  rows: Array<Record<string, unknown>>;
  kpis?: Array<{ label: string; value: string }>;
  numberFormat?: FinNumberDisplayFormat;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
}): Promise<void> {
  const brand = resolveBrandHeaderForExport(params);
  const nf = params.numberFormat || 'bn';
  const isLandscape = params.columns.length > 6;
  const orientation = isLandscape ? 'landscape' : 'portrait';
  const rowsPerPage = isLandscape ? 18 : 25;
  const totalPages = Math.max(1, Math.ceil(params.rows.length / rowsPerPage));
  const pageWidthPx = isLandscape ? 1120 : 790;
  const pageHeightPx = isLandscape ? 790 : 1120;

  const generatedAt = new Date().toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([
    import('html2canvas'),
    import('jspdf'),
  ]);

  const pdf = new jsPDF({
    orientation,
    unit: 'pt',
    format: 'a4',
    compress: true,
  });

  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.left = '-99999px';
  host.style.top = '0';
  host.style.zIndex = '-1';
  host.style.background = '#ffffff';
  host.style.color = '#0f172a';
  document.body.appendChild(host);

  try {
    for (let pageIdx = 0; pageIdx < totalPages; pageIdx += 1) {
      const start = pageIdx * rowsPerPage;
      const slice = params.rows.slice(start, start + rowsPerPage);

      const pageEl = document.createElement('div');
      pageEl.id = `fin-pdf-page-${pageIdx}`;
      pageEl.style.width = `${pageWidthPx}px`;
      pageEl.style.minHeight = `${pageHeightPx}px`;
      pageEl.style.padding = '26px 28px 22px 28px';
      pageEl.style.boxSizing = 'border-box';
      pageEl.style.backgroundColor = '#ffffff';
      pageEl.style.color = '#0f172a';
      pageEl.style.fontFamily = "'Hind Siliguri', Arial, Helvetica, sans-serif";
      pageEl.style.display = 'flex';
      pageEl.style.flexDirection = 'column';
      pageEl.style.justifyContent = 'space-between';

      const kpiHtml =
        pageIdx === 0 && params.kpis && params.kpis.length > 0
          ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
              ${params.kpis
                .map(
                  (k) => `<div style="border:1px solid #cbd5e1;background:#f8fafc;padding:6px 10px;border-radius:6px;min-width:125px;">
                    <div style="font-size:9px;color:#475569;text-transform:uppercase;font-weight:700;">${escapeHtml(k.label)}</div>
                    <div style="font-size:13px;color:#0f172a;font-weight:700;margin-top:2px;">${escapeHtml(k.value)}</div>
                  </div>`
                )
                .join('')}
            </div>`
          : '';

      const thHtml = params.columns
        .map(
          (col) => `<th style="padding:7px 6px;border-bottom:2px solid #0f172a;border-top:1px solid #cbd5e1;background:#f1f5f9;color:#0f172a;font-size:10px;font-weight:700;text-align:${
            col.numeric ? 'right' : 'left'
          };white-space:nowrap;">${escapeHtml(col.header)}</th>`
        )
        .join('');

      const rowsHtml =
        slice.length === 0
          ? `<tr><td colspan="${params.columns.length}" style="padding:20px;text-align:center;font-size:11px;color:#475569;">No records match the active filters.</td></tr>`
          : slice
              .map((row, rIdx) => {
                const isRedFlag = Boolean(row.__negativeFlag);
                const bg = isRedFlag ? '#fff1f2' : rIdx % 2 === 1 ? '#f8fafc' : '#ffffff';
                const textColor = isRedFlag ? '#9f1239' : '#0f172a';
                return `<tr style="background:${bg};">
                  ${params.columns
                    .map((col) => {
                      const raw = row[col.key];
                      const formatted =
                        raw === null || raw === undefined || raw === ''
                          ? '—'
                          : col.numeric
                          ? formatBDTAmount(Number(raw) || 0, nf)
                          : formatDigits(String(raw), nf);
                      return `<td style="padding:6px;border-bottom:1px solid #e2e8f0;color:${textColor};font-size:10px;line-height:1.35;text-align:${
                        col.numeric ? 'right' : 'left'
                      };">${escapeHtml(formatted)}</td>`;
                    })
                    .join('')}
                </tr>`;
              })
              .join('');

      const safeLogoUrl =
        brand.logoUrl && (brand.logoUrl.startsWith('/') || brand.logoUrl.startsWith('https://'))
          ? getImageUrl(resolveAppLogoUrl(brand.logoUrl), { width: 160 })
          : APP_LOGO_URL;

      pageEl.innerHTML = `
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #0f172a;padding-bottom:10px;margin-bottom:12px;">
            <div style="display:flex;align-items:center;gap:10px;">
              <img src="${escapeHtml(safeLogoUrl)}" alt="" style="width:36px;height:36px;object-fit:cover;border-radius:6px;border:1px solid #cbd5e1;background:#ffffff;" crossorigin="anonymous" />
              <div>
                <div style="font-size:16px;font-weight:800;color:#0f172a;">${escapeHtml(params.title)}</div>
                <div style="font-size:10px;color:#475569;margin-top:2px;">${escapeHtml(brand.title)} · ${escapeHtml(params.filterSummary || 'All Records')}</div>
              </div>
            </div>
            <div style="text-align:right;font-size:10px;color:#475569;">
              <div style="font-weight:700;color:#0f172a;">Generated</div>
              <div>${escapeHtml(generatedAt)}</div>
            </div>
          </div>
          ${kpiHtml}
          <table style="width:100%;border-collapse:collapse;">
            <thead><tr>${thHtml}</tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;border-top:1px solid #cbd5e1;padding-top:8px;margin-top:12px;font-size:9px;color:#64748b;">
          <span>${escapeHtml(PARENT_COMPANY_NAME)} · Official Finance Report</span>
          <span>Page ${pageIdx + 1} of ${totalPages}</span>
        </div>
      `;

      host.appendChild(pageEl);
      const canvas = await html2canvas(pageEl, {
        scale: 1.8,
        backgroundColor: '#ffffff',
        useCORS: true,
        logging: false,
        onclone: (clonedDoc) => sanitizeClonedDomForHtml2Canvas(clonedDoc, pageEl.id),
      });
      host.removeChild(pageEl);

      const imgData = canvas.toDataURL('image/jpeg', 0.94);
      const pdfWidth = pdf.internal.pageSize.getWidth();
      const pdfHeight = (canvas.height * pdfWidth) / canvas.width;
      if (pageIdx > 0) pdf.addPage();
      pdf.addImage(imgData, 'JPEG', 0, 0, pdfWidth, pdfHeight);
    }

    const finalName = params.filename.endsWith('.pdf') ? params.filename : `${params.filename}.pdf`;
    pdf.save(finalName);
  } finally {
    if (host.parentNode) {
      host.parentNode.removeChild(host);
    }
  }
}
