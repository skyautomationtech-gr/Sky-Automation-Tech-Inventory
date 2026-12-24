import {
  AccountingPosting,
  PreOrder,
  PreOrderPayment,
  PreOrderPrivateCost,
  PreOrderSettings,
  PreOrderStats,
  PreOrderStatsRebuildDiff,
  PreOrderStatus,
  PreOrderSupplierPayment,
} from '../types';
import {
  PRE_ORDER_STATUSES,
  computeItemCostMap,
  getTodayIsoDate,
  isPreOrderOverdue,
  normalizePreOrderItems,
} from './constants';
import { getDhakaMonthPrefix } from '../utils/dhakaDate';
import { calculatePerOrderSupplierSummary, fromPaisa, roundMoney, toPaisa } from './calculations';

export function createEmptyPreOrderStats(): PreOrderStats {
  const statusCounts = {} as Record<PreOrderStatus, number>;
  PRE_ORDER_STATUSES.forEach((st) => {
    statusCounts[st] = 0;
  });

  return {
    id: 'summary',
    totalOrders: 0,
    activeOrders: 0,
    chinaOrders: 0,
    internationalShipments: 0,
    customsClearance: 0,
    arrivedProducts: 0,
    receivedInStock: 0,
    readyForDelivery: 0,
    deliveredOrders: 0,
    cancelledOrders: 0,
    refundedOrders: 0,
    convertedOrders: 0,
    overdueOrders: 0,
    dueOrdersCount: 0,
    deliveredThisMonthCount: 0,
    deliveredThisMonthKey: getDhakaMonthPrefix(Date.now()),
    totalOrderValue: 0,
    totalAdvanceCollected: 0,
    totalCustomerDue: 0,
    totalRefunded: 0,
    pendingPaymentAmount: 0,
    pendingPaymentCount: 0,
    customerAdvancesLiability: 0,
    supplierPayableEstimate: 0,
    statusCounts,
    subBrandStats: {
      GZ: { count: 0, totalAmount: 0, advancePaid: 0, dueAmount: 0 },
      RTX: { count: 0, totalAmount: 0, advancePaid: 0, dueAmount: 0 },
    },
    byBrand: {
      GZ: {
        totalDue: 0,
        dueOrdersCount: 0,
        pendingPaymentsCount: 0,
        pendingPaymentsAmount: 0,
        totalCollected: 0,
        totalRefunded: 0,
      },
      RTX: {
        totalDue: 0,
        dueOrdersCount: 0,
        pendingPaymentsCount: 0,
        pendingPaymentsAmount: 0,
        totalCollected: 0,
        totalRefunded: 0,
      },
    },
    lastUpdatedAt: Date.now(),
  };
}

export function isActivePreOrderStatus(status: PreOrderStatus): boolean {
  return status !== 'Delivered' && status !== 'Cancelled' && status !== 'Refunded';
}

export function computePreOrderStatsFromData(params: {
  preOrders: PreOrder[];
  pendingPayments?: PreOrderPayment[];
  supplierPayments?: PreOrderSupplierPayment[];
  privateCostsByOrder?: Record<string, PreOrderPrivateCost | null>;
  postings?: AccountingPosting[];
  rebuiltBy?: string;
}): PreOrderStats {
  const stats = createEmptyPreOrderStats();
  const now = Date.now();

  let totalValuePaisa = 0;
  let totalAdvancePaisa = 0;
  let totalDuePaisa = 0;
  let totalRefundedPaisa = 0;
  let supplierPayablePaisa = 0;
  let dueOrdersCount = 0;
  let deliveredThisMonthCount = 0;
  const currentMonthKey = getDhakaMonthPrefix(now);
  const orderBrandById = new Map<string, string>();
  const byBrand = stats.byBrand || {};
  stats.byBrand = byBrand;

  const ensureByBrand = (brandKey: string) => {
    if (!byBrand[brandKey]) {
      byBrand[brandKey] = {
        totalDue: 0,
        dueOrdersCount: 0,
        pendingPaymentsCount: 0,
        pendingPaymentsAmount: 0,
        totalCollected: 0,
        totalRefunded: 0,
      };
    }
    return byBrand[brandKey];
  };

  for (const po of params.preOrders || []) {
    if (!po) continue;
    stats.totalOrders += 1;
    stats.statusCounts[po.status] = (stats.statusCounts[po.status] || 0) + 1;

    if (isActivePreOrderStatus(po.status)) stats.activeOrders += 1;
    if (po.status === 'Ordered from China' || po.status === 'China Warehouse') stats.chinaOrders += 1;
    if (po.status === 'International Shipment') stats.internationalShipments += 1;
    if (po.status === 'Customs Clearance') stats.customsClearance += 1;
    if (po.status === 'Arrived in Bangladesh') stats.arrivedProducts += 1;
    if (po.status === 'Received in Stock') stats.receivedInStock += 1;
    if (po.status === 'Ready for Delivery') stats.readyForDelivery += 1;
    if (po.status === 'Delivered') {
      stats.deliveredOrders += 1;
      const deliveredTs = Number(po.updatedAt || po.createdAt || 0);
      if (deliveredTs > 0 && getDhakaMonthPrefix(deliveredTs) === currentMonthKey) {
        deliveredThisMonthCount += 1;
      }
    }
    if (po.status === 'Cancelled') stats.cancelledOrders += 1;
    if (po.status === 'Refunded') stats.refundedOrders += 1;
    if (po.convertedSaleId || po.convertedOrderId) stats.convertedOrders += 1;
    if (isPreOrderOverdue(po.estimatedDeliveryDate, po.status, po.stockReceived)) {
      stats.overdueOrders += 1;
    }

    const totalPaisa = toPaisa(po.totalAmount);
    const advPaisa = toPaisa(po.advancePaid);
    const refPaisa = toPaisa(po.refundedAmount);
    const isVoid = po.status === 'Cancelled' || po.status === 'Refunded';
    const duePaisa = isVoid ? 0 : Math.max(0, toPaisa(po.dueAmount));
    const isDueOrder = !isVoid && duePaisa > 0;

    if (!isVoid) {
      totalValuePaisa += totalPaisa;
    }
    totalAdvancePaisa += advPaisa;
    totalDuePaisa += duePaisa;
    totalRefundedPaisa += refPaisa;
    if (isDueOrder) dueOrdersCount += 1;

    const sb = (po.subBrand || 'SAT').trim().toUpperCase() || 'SAT';
    if (po.id) orderBrandById.set(po.id, sb);
    if (!stats.subBrandStats[sb]) {
      stats.subBrandStats[sb] = { count: 0, totalAmount: 0, advancePaid: 0, dueAmount: 0 };
    }
    stats.subBrandStats[sb].count += 1;
    if (!isVoid) {
      stats.subBrandStats[sb].totalAmount = fromPaisa(toPaisa(stats.subBrandStats[sb].totalAmount) + totalPaisa);
    }
    stats.subBrandStats[sb].advancePaid = fromPaisa(toPaisa(stats.subBrandStats[sb].advancePaid) + advPaisa);
    stats.subBrandStats[sb].dueAmount = fromPaisa(toPaisa(stats.subBrandStats[sb].dueAmount) + duePaisa);

    const bb = ensureByBrand(sb);
    bb.totalDue = fromPaisa(toPaisa(bb.totalDue) + duePaisa);
    if (isDueOrder) bb.dueOrdersCount += 1;
    bb.totalCollected = fromPaisa(toPaisa(bb.totalCollected) + advPaisa);
    bb.totalRefunded = fromPaisa(toPaisa(bb.totalRefunded) + refPaisa);

    // Optional private-cost supplier payable calculation (Admin rebuild only)
    const priv = params.privateCostsByOrder?.[po.id];
    if (priv && !isVoid) {
      const items = normalizePreOrderItems(po);
      const costMap = computeItemCostMap(po, priv);
      const supSum = calculatePerOrderSupplierSummary({
        qty: po.totalQty || po.qty,
        chinaUnitCost: priv.chinaUnitCost || 0,
        items: items.map((it) => ({
          qty: it.qty,
          chinaUnitCost: costMap[it.itemId]?.chinaUnitCost ?? priv.chinaUnitCost ?? 0,
        })),
        preOrderId: po.id,
        supplierPayments: params.supplierPayments || [],
      });
      supplierPayablePaisa += toPaisa(supSum.supplierDue);
    }
  }

  let pendingAmountPaisa = 0;
  let pendingCount = 0;
  if (Array.isArray(params.pendingPayments) && params.pendingPayments.length > 0) {
    for (const pay of params.pendingPayments) {
      if (pay.status === 'pending' && pay.type !== 'refund' && pay.type !== 'reversal') {
        const amtP = Math.max(0, toPaisa(pay.amount));
        pendingCount += 1;
        pendingAmountPaisa += amtP;
        const payBrand =
          (pay.subBrand || (pay.preOrderId ? orderBrandById.get(pay.preOrderId) : '') || 'SAT')
            .trim()
            .toUpperCase() || 'SAT';
        const bb = ensureByBrand(payBrand);
        bb.pendingPaymentsCount += 1;
        bb.pendingPaymentsAmount = fromPaisa(toPaisa(bb.pendingPaymentsAmount) + amtP);
      }
    }
  } else {
    for (const po of params.preOrders || []) {
      const pAmtP = Math.max(0, toPaisa(po.pendingAmount));
      if (pAmtP > 0) {
        pendingAmountPaisa += pAmtP;
        pendingCount += 1;
        const sb = (po.subBrand || 'SAT').trim().toUpperCase() || 'SAT';
        const bb = ensureByBrand(sb);
        bb.pendingPaymentsCount += 1;
        bb.pendingPaymentsAmount = fromPaisa(toPaisa(bb.pendingPaymentsAmount) + pAmtP);
      }
    }
  }

  let customerAdvanceLiabilityPaisa = 0;
  if (Array.isArray(params.postings) && params.postings.length > 0) {
    customerAdvanceLiabilityPaisa = params.postings.reduce(
      (s, pst) => s + toPaisa(pst.customerAdvanceDelta),
      0
    );
  } else {
    // Fallback before postings load: active unconverted orders net advance
    for (const po of params.preOrders || []) {
      if (!po.convertedSaleId && !po.convertedOrderId && po.status !== 'Delivered') {
        customerAdvanceLiabilityPaisa += Math.max(0, toPaisa(po.advancePaid) - toPaisa(po.refundedAmount));
      }
    }
  }

  stats.dueOrdersCount = dueOrdersCount;
  stats.deliveredThisMonthCount = deliveredThisMonthCount;
  stats.deliveredThisMonthKey = currentMonthKey;
  stats.totalOrderValue = fromPaisa(totalValuePaisa);
  stats.totalAdvanceCollected = fromPaisa(totalAdvancePaisa);
  stats.totalCustomerDue = fromPaisa(totalDuePaisa);
  stats.totalRefunded = fromPaisa(totalRefundedPaisa);
  stats.pendingPaymentAmount = fromPaisa(pendingAmountPaisa);
  stats.pendingPaymentCount = pendingCount;
  stats.customerAdvancesLiability = fromPaisa(Math.max(0, customerAdvanceLiabilityPaisa));
  stats.supplierPayableEstimate = fromPaisa(supplierPayablePaisa);
  stats.lastUpdatedAt = now;
  if (params.rebuiltBy) {
    stats.lastRebuiltAt = now;
    stats.rebuiltBy = params.rebuiltBy;
  }

  return stats;
}

export function diffPreOrderStats(
  before: PreOrderStats | null | undefined,
  after: PreOrderStats
): PreOrderStatsRebuildDiff[] {
  const b = before || createEmptyPreOrderStats();
  const fields: Array<{ key: keyof PreOrderStats; label: string }> = [
    { key: 'totalOrders', label: 'Total Pre-Orders' },
    { key: 'activeOrders', label: 'Active Orders' },
    { key: 'totalAdvanceCollected', label: 'Advance Collected (৳)' },
    { key: 'totalCustomerDue', label: 'Customer Due (৳)' },
    { key: 'pendingPaymentCount', label: 'Pending Payments Count' },
    { key: 'pendingPaymentAmount', label: 'Pending Payments Amount (৳)' },
    { key: 'deliveredOrders', label: 'Delivered Orders' },
    { key: 'cancelledOrders', label: 'Cancelled Orders' },
    { key: 'overdueOrders', label: 'Overdue Orders' },
    { key: 'customerAdvancesLiability', label: 'Customer Advances Liability (৳)' },
  ];

  const diffs: PreOrderStatsRebuildDiff[] = [];
  for (const item of fields) {
    const prevVal = roundMoney(Number(b[item.key] || 0));
    const nextVal = roundMoney(Number(after[item.key] || 0));
    const delta = roundMoney(nextVal - prevVal);
    if (delta !== 0) {
      diffs.push({
        field: String(item.key),
        label: item.label,
        before: prevVal,
        after: nextVal,
        diff: delta,
      });
    }
  }
  return diffs;
}

export interface NeedsAttentionBuckets {
  overdueArrivals: PreOrder[];
  pendingVerifications: PreOrder[];
  duePastDays: PreOrder[];
  refundRequired: PreOrder[];
  arrivedNotReceived: PreOrder[];
  receivedNotDelivered: PreOrder[];
  trackingDisabledOrFailed: PreOrder[];
  totalAlerts: number;
}

export function computeNeedsAttentionBuckets(
  preOrders: PreOrder[],
  settings: PreOrderSettings,
  _todayIso: string = getTodayIsoDate(),
  nowMs: number = Date.now()
): NeedsAttentionBuckets {
  const overdueArrivals: PreOrder[] = [];
  const pendingVerifications: PreOrder[] = [];
  const duePastDays: PreOrder[] = [];
  const refundRequired: PreOrder[] = [];
  const arrivedNotReceived: PreOrder[] = [];
  const receivedNotDelivered: PreOrder[] = [];
  const trackingDisabledOrFailed: PreOrder[] = [];

  const dueThresholdMs = 7 * 86400000;
  const recNotConvThresholdMs = Math.max(1, settings.receivedNotConvertedDays || 3) * 86400000;

  for (const po of preOrders || []) {
    if (!po) continue;
    const isTerminal = po.status === 'Delivered' || po.status === 'Cancelled' || po.status === 'Refunded';

    if (isPreOrderOverdue(po.estimatedDeliveryDate, po.status, po.stockReceived)) {
      overdueArrivals.push(po);
    }

    if (Number(po.pendingAmount || 0) > 0) {
      pendingVerifications.push(po);
    }

    if (!isTerminal && Number(po.dueAmount || 0) > 0 && nowMs - (po.createdAt || nowMs) >= dueThresholdMs) {
      duePastDays.push(po);
    }

    if (po.status === 'Cancelled' && toPaisa(po.advancePaid) - toPaisa(po.refundedAmount) > 0) {
      refundRequired.push(po);
    }

    if (po.status === 'Arrived in Bangladesh' && !po.stockReceived) {
      arrivedNotReceived.push(po);
    }

    if (
      po.stockReceived &&
      !isTerminal &&
      po.stockReceivedAt &&
      nowMs - po.stockReceivedAt >= recNotConvThresholdMs
    ) {
      receivedNotDelivered.push(po);
    }

    if (!isTerminal && (po.trackingEnabled === false || !po.trackingToken)) {
      trackingDisabledOrFailed.push(po);
    }
  }

  return {
    overdueArrivals,
    pendingVerifications,
    duePastDays,
    refundRequired,
    arrivedNotReceived,
    receivedNotDelivered,
    trackingDisabledOrFailed,
    totalAlerts:
      overdueArrivals.length +
      pendingVerifications.length +
      duePastDays.length +
      refundRequired.length +
      arrivedNotReceived.length +
      receivedNotDelivered.length +
      trackingDisabledOrFailed.length,
  };
}
