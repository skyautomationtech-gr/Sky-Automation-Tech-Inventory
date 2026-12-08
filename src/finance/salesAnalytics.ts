import {
  collection,
  getDocs,
  limit,
  orderBy,
  query,
  where,
} from '../firebase/meteredFirestore';
import type { QueryConstraint } from 'firebase/firestore';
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
import {
  PARENT_COMPANY_NAME,
  formatBrandBadgeMeta,
  normalizeSubBrandCode,
  resolveSubBrandMeta,
} from '../utils/subBrands';
import type {
  CompanySettings,
  FinAccount,
  FinCourier,
  FinLedgerEntry,
  FinNumberDisplayFormat,
  Order,
  PreOrder,
  SubBrand,
} from '../types';
import { COA_CODES, toPaisa } from './chartOfAccounts';
import { FIN_COLLECTIONS, getReversedEntryIdsSet } from './finDb';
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

export async function fetchCustomerDueWorkspaceData(): Promise<{
  orders: Order[];
  preOrders: PreOrder[];
  coa2100Balance: number;
}> {
  try {
    const [dueOrdersSnap, activePoSnap, advLedgerSnap] = await Promise.all([
      getDocs(query(collection(db, 'orders'), where('amountDue', '>', 0), limit(250))),
      getDocs(query(collection(db, 'preOrders'), where('advancePaid', '>', 0), limit(200))),
      getDocs(
        query(
          collection(db, FIN_COLLECTIONS.LEDGER),
          orderBy('date', 'desc'),
          orderBy('createdAt', 'desc'),
          limit(500)
        )
      ),
    ]);

    const orders = dueOrdersSnap.docs.map((d) => ({ id: d.id, ...d.data() } as Order));
    const preOrders = activePoSnap.docs.map((d) => ({ id: d.id, ...d.data() } as PreOrder));

    let coa2100Paisa = 0;
    for (const d of advLedgerSnap.docs) {
      const entry = d.data() as FinLedgerEntry;
      for (const line of entry.lines || []) {
        if (line.coaCode === COA_CODES.CUSTOMER_ADVANCES) {
          coa2100Paisa += toPaisa(line.credit) - toPaisa(line.debit);
        }
      }
    }

    return {
      orders,
      preOrders,
      coa2100Balance: roundMoney2(coa2100Paisa / 100),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'orders');
  }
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

export async function fetchSalesCollectionLedgerAndOrders(params: {
  startDate?: string;
  endDate?: string;
  brandFilter?: string;
}): Promise<{
  entries: FinLedgerEntry[];
  reversedIds: Set<string>;
  ordersById: Map<string, Order>;
}> {
  const brandCode =
    params.brandFilter && params.brandFilter !== 'ALL'
      ? normalizeSubBrandCode(params.brandFilter)
      : '';

  const buildLedgerQuery = (constraints: QueryConstraint[]) =>
    getDocs(query(collection(db, FIN_COLLECTIONS.LEDGER), ...constraints));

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
  constraints.push(limit(500));

  try {
    const [ledgerSnap, reversedIds, ordersSnap] = await Promise.all([
      buildLedgerQuery(constraints),
      getReversedEntryIdsSet({ forceRefresh: false }),
      getDocs(query(collection(db, 'orders'), orderBy('createdAt', 'desc'), limit(250))),
    ]);

    const entries = ledgerSnap.docs.map((d) => ({ ...(d.data() as FinLedgerEntry), id: d.id }));
    const ordersById = new Map<string, Order>();
    ordersSnap.docs.forEach((d) => {
      ordersById.set(d.id, { id: d.id, ...(d.data() as Omit<Order, 'id'>) } as Order);
    });

    return { entries, reversedIds, ordersById };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, FIN_COLLECTIONS.LEDGER);
  }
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
      logoUrl: params.companySettings?.logoUrl || '/sat_logo.jpg',
      accentHex: '#0F172A',
    };
  }
  const meta = resolveSubBrandMeta(clean, params.subBrands, params.companySettings);
  const badge = formatBrandBadgeMeta(clean, params.subBrands, params.companySettings);
  return {
    title: `${meta?.name || badge.label} (${PARENT_COMPANY_NAME})`,
    logoUrl: meta?.logoUrl || '/sat_logo.jpg',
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
      pageEl.style.fontFamily = 'Arial, Helvetica, sans-serif';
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
          ? brand.logoUrl
          : '/sat_logo.jpg';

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
