import type {
  AccountingAllocationSettings,
  AccountingBaselineSettings,
  AccountingPosting,
  BrandPnLRow,
  CashTransaction,
  CompanyLoss,
  CompanyPurchase,
  CompanySettings,
  Expense,
  FinanceCashSnapshot,
  FinanceDailyRecord,
  FinancePeriodMetricSet,
  Income,
  InvestmentEntry,
  MonthlyClosingDoc,
  MonthlyClosingDriftItem,
  MonthlyClosingDriftResult,
  MonthlyClosingKeyFigures,
  MonthlyClosingNamedAmountRow,
  MonthlyClosingReportData,
  MonthlyClosingTopCustomerRow,
  MonthlyClosingTopProductRow,
  Order,
  OtherReceivable,
  PaymentPlatformLedger,
  PreOrder,
  PreOrderSupplierPayment,
  Product,
  StockLog,
  SubBrand,
  Supplier,
} from '../types';
import {
  classifyAccountingBrand,
  computeConsolidatedOverviewBaseline,
  computePerBrandAccountingReport,
  resolveOrderLineUnitCost,
  resolveRecordTimestamp,
} from './brandAccounting';
import {
  formatDhakaDisplayDate,
  formatDhakaMonthTitle,
  formatDhakaRangeLabel,
  getDhakaDayEndMs,
  getDhakaDayStartMs,
  getDhakaIsoDate,
  getDhakaMonthCalendarRange,
  getDhakaMonthToDateRange,
} from './dhakaDate';
import {
  buildFinanceDailyRecordsFromRaw,
  computeCashPositionSummary,
  computeInventoryNowSummary,
  computePreOrderSourcingSummary,
  rollupFinanceDailyPeriod,
  safeNum,
  toFinanceBrandDocKey,
  verifyMonthMetricsAgainstRawAndReports,
} from './financeSummaryCalc';
import {
  PARENT_COMPANY_NAME,
  formatBrandBadgeMeta,
  getSellingSubBrands,
  SHARED_ACCOUNTING_TAG,
} from './subBrands';
import {
  getProductAvailableStock,
  resolveVariantByOrderItem,
  resolveVariantCostPrice,
} from './productVariants';

const toPaisa = (n: unknown): number => {
  const num = safeNum(n);
  return Math.round(num * 100);
};

const fromPaisa = (p: number): number => {
  if (!Number.isFinite(p)) return 0;
  return Math.round(p) / 100;
};

export interface MonthlyClosingRawInputs {
  yearMonth: string;
  brandScope?: string; // 'ALL' | selling brand shortCode
  isDraft?: boolean;
  nowMs?: number;
  orders?: Order[];
  preOrders?: PreOrder[];
  products?: Product[];
  expenses?: Expense[];
  incomes?: Income[];
  stockLogs?: StockLog[];
  companyPurchases?: CompanyPurchase[];
  companyLosses?: CompanyLoss[];
  supplierPayments?: Array<{
    id?: string;
    supplierId?: string;
    supplierName?: string;
    amount?: number;
    date?: string;
    createdAt?: number;
    paymentMethod?: string;
    subBrand?: string;
  }>;
  preOrderSupplierPayments?: PreOrderSupplierPayment[];
  poPostings?: AccountingPosting[];
  cashTransactions?: CashTransaction[];
  investments?: InvestmentEntry[];
  paymentPlatforms?: PaymentPlatformLedger[];
  otherReceivables?: OtherReceivable[];
  suppliers?: Supplier[];
  baseline: AccountingBaselineSettings;
  allocationSettings?: AccountingAllocationSettings | null;
  sellingBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
  previousClosingDoc?: MonthlyClosingDoc | null;
  periodStartCashSnapshot?: FinanceCashSnapshot | null;
}

export function buildMonthlyClosingDocId(yearMonth: string, brandScope: string = 'ALL'): string {
  const cleanYm = yearMonth.trim();
  const scope = (brandScope || 'ALL').trim().toUpperCase();
  if (!scope || scope === 'ALL') return cleanYm;
  return `${cleanYm}__${scope.replace(/[^A-Z0-9_-]/g, '_')}`;
}

export function extractKeyFiguresFromReport(
  reportData: MonthlyClosingReportData
): MonthlyClosingKeyFigures {
  return {
    sales: safeNum(reportData.periodMetrics.salesRevenue),
    cogs: safeNum(reportData.periodMetrics.cogs),
    expenses: safeNum(reportData.periodMetrics.expensesTotal),
    losses: safeNum(reportData.periodMetrics.lossesTotal),
    purchases: safeNum(reportData.periodMetrics.stockInPurchasesTotal),
    netProfit: safeNum(reportData.periodMetrics.netProfit),
  };
}

/**
 * Reconstructs inventory quantities at `targetEndMs` by starting from current `products`
 * and reversing every StockLog recorded strictly AFTER `targetEndMs`.
 * Returns `isExactMonthEnd: false` whenever `stockLogs` are empty or insufficient for past rollback.
 */
export function reconstructProductsAtTimestamp(params: {
  products: Product[];
  stockLogs: StockLog[];
  targetEndMs: number;
  nowMs: number;
  isDraft: boolean;
}): {
  productsAtEnd: Product[];
  isExactMonthEnd: boolean;
  valuationNote: string;
} {
  const { products = [], stockLogs = [], targetEndMs, nowMs, isDraft } = params;

  if (isDraft || targetEndMs >= nowMs - 60_000) {
    return {
      productsAtEnd: products,
      isExactMonthEnd: true,
      valuationNote:
        'Live warehouse stock as of report generation time (purchase cost valuation, excluding archived and non-approved products).',
    };
  }

  if (!Array.isArray(stockLogs) || stockLogs.length === 0) {
    return {
      productsAtEnd: products,
      isExactMonthEnd: false,
      valuationNote:
        'Valued at generation time — historical stockLogs are not present to roll back stock quantities to month end.',
    };
  }

  const logsAfterEnd = stockLogs.filter(
    (l) => l && safeNum(l.timestamp) > targetEndMs
  );
  const prodLogsBeforeOrAtEnd = new Set<string>();
  stockLogs.forEach((l) => {
    if (l?.productId && safeNum(l.timestamp) <= targetEndMs) {
      prodLogsBeforeOrAtEnd.add(l.productId);
    }
  });

  // Roll back deltas (afterQty - beforeQty) recorded after month end
  const deltaByProdVariant = new Map<string, number>();
  const deltaByProdUnscoped = new Map<string, number>();

  for (const log of logsAfterEnd) {
    if (!log.productId) continue;
    let delta = 0;
    if (
      typeof log.afterQty === 'number' &&
      Number.isFinite(log.afterQty) &&
      typeof log.beforeQty === 'number' &&
      Number.isFinite(log.beforeQty)
    ) {
      delta = log.afterQty - log.beforeQty;
    } else {
      const q = safeNum(log.qty);
      if (
        log.type === 'in' ||
        log.type === 'cancellation_restock' ||
        log.type === 'return_restock'
      ) {
        delta = Math.abs(q);
      } else if (log.type === 'out' || log.type === 'sale') {
        delta = -Math.abs(q);
      } else {
        delta = q;
      }
    }

    if (log.variantId) {
      const k = `${log.productId}::${log.variantId}`;
      deltaByProdVariant.set(k, (deltaByProdVariant.get(k) || 0) + delta);
    } else {
      deltaByProdUnscoped.set(
        log.productId,
        (deltaByProdUnscoped.get(log.productId) || 0) + delta
      );
    }
  }

  let hadNegativeRollbackAnomaly = false;
  const productsAtEnd = products.map((prod) => {
    // Product created after month end with zero history before month end -> 0 qty at month end
    if (
      safeNum(prod.createdAt) > targetEndMs &&
      !prodLogsBeforeOrAtEnd.has(prod.id)
    ) {
      return {
        ...prod,
        variants: (prod.variants || []).map((v) => ({
          ...v,
          stock: 0,
          reservedQty: 0,
        })),
      };
    }

    let prodUnscopedRemaining = deltaByProdUnscoped.get(prod.id) || 0;
    const nextVariants = (prod.variants || []).map((v, idx) => {
      const vDelta = deltaByProdVariant.get(`${prod.id}::${v.id}`) || 0;
      let totalRollback = vDelta;
      if (prodUnscopedRemaining !== 0 && idx === 0) {
        totalRollback += prodUnscopedRemaining;
        prodUnscopedRemaining = 0;
      }
      const rawAtEnd = safeNum(v.stock) - totalRollback;
      if (rawAtEnd < -0.01) {
        hadNegativeRollbackAnomaly = true;
      }
      return {
        ...v,
        stock: Math.max(0, rawAtEnd),
      };
    });

    return {
      ...prod,
      variants: nextVariants,
    };
  });

  if (hadNegativeRollbackAnomaly) {
    return {
      productsAtEnd: products,
      isExactMonthEnd: false,
      valuationNote:
        'Valued at generation time — historical stockLogs rollback produced inconsistent quantities (pre-log adjustments may exist).',
    };
  }

  return {
    productsAtEnd,
    isExactMonthEnd: true,
    valuationNote:
      logsAfterEnd.length > 0
        ? `Reconstructed to ${formatDhakaDisplayDate(getDhakaIsoDate(targetEndMs))} month end by rolling back ${logsAfterEnd.length} post-period stock log movement(s) (purchase cost valuation).`
        : `Exact month-end warehouse stock as of ${formatDhakaDisplayDate(getDhakaIsoDate(targetEndMs))} (zero post-period stock movements recorded).`,
  };
}

function buildNamedPctRows(
  entries: Array<{ label: string; count: number; amount: number }>,
  denominator: number
): MonthlyClosingNamedAmountRow[] {
  const denom = Math.abs(denominator) > 0.01 ? denominator : 0;
  return entries
    .map((e) => ({
      label: e.label,
      count: e.count,
      amount: fromPaisa(toPaisa(e.amount)),
      pct: denom > 0 ? Math.round((e.amount / denom) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.amount - a.amount);
}

/**
 * Generates the complete, audit-grade Monthly Closing Report strictly reusing Part 3A
 * (`buildFinanceDailyRecordsFromRaw`, `rollupFinanceDailyPeriod`, `computeInventoryNowSummary`,
 * `computePreOrderSourcingSummary`, `computeCashPositionSummary`, `verifyMonthMetricsAgainstRawAndReports`)
 * and Part 2 (`computePerBrandAccountingReport`, `computeConsolidatedOverviewBaseline`).
 * Zero second set of formulas.
 */
export function computeMonthlyClosingReportData(
  params: MonthlyClosingRawInputs
): MonthlyClosingReportData {
  const {
    yearMonth,
    brandScope = 'ALL',
    isDraft = false,
    nowMs = Date.now(),
    orders = [],
    preOrders = [],
    products = [],
    expenses = [],
    incomes = [],
    stockLogs = [],
    companyPurchases = [],
    companyLosses = [],
    supplierPayments = [],
    preOrderSupplierPayments = [],
    poPostings = [],
    cashTransactions = [],
    investments = [],
    paymentPlatforms = [],
    otherReceivables = [],
    suppliers = [],
    baseline,
    allocationSettings,
    sellingBrands,
    companySettings,
    previousClosingDoc = null,
    periodStartCashSnapshot = null,
  } = params;

  const range = isDraft
    ? getDhakaMonthToDateRange(yearMonth, nowMs)
    : getDhakaMonthCalendarRange(yearMonth);
  const { startIso, endIso, startMs, endMs } = range;
  const cleanYm = range.yearMonth;
  const monthTitle = formatDhakaMonthTitle(cleanYm);
  const dateRangeLabel = formatDhakaRangeLabel(startIso, endIso);

  const isConsolidated = !brandScope || brandScope === 'ALL';
  const normalizedScope = isConsolidated
    ? 'ALL'
    : classifyAccountingBrand(brandScope, sellingBrands, companySettings);
  const scopeMeta = isConsolidated
    ? { shortCode: 'ALL', label: 'Consolidated (All Brands)' }
    : formatBrandBadgeMeta(normalizedScope, sellingBrands, companySettings);

  const productMap = new Map<string, Product>();
  products.forEach((p) => {
    if (p?.id) productMap.set(p.id, p);
  });

  const targetDocKey = isConsolidated ? 'ALL' : toFinanceBrandDocKey(normalizedScope);
  const matchesBrand = (rawSb?: string | null): boolean => {
    if (isConsolidated) return true;
    const docKey = toFinanceBrandDocKey(
      classifyAccountingBrand(rawSb, sellingBrands, companySettings)
    );
    return docKey === targetDocKey;
  };

  // 1. Canonical Part 3A Daily Records & Rollup
  const rawDailyMap = buildFinanceDailyRecordsFromRaw({
    orders,
    preOrders,
    products,
    expenses,
    incomes,
    stockLogs,
    companyPurchases,
    companyLosses,
    supplierPayments,
    preOrderSupplierPayments,
    poPostings,
    cashTransactions,
    sellingBrands,
    companySettings,
    nowMs,
  });
  const rawDailyList: FinanceDailyRecord[] = Array.from(rawDailyMap.values());

  const periodMetrics = rollupFinanceDailyPeriod({
    records: rawDailyList,
    startIso,
    endIso,
    brandFilter: isConsolidated ? 'ALL' : normalizedScope,
    sellingBrands,
    companySettings,
    allocationSettings,
  });

  const activeSelling = getSellingSubBrands(sellingBrands, {
    includeInactive: false,
    companySettings,
  });
  const allSelling = getSellingSubBrands(sellingBrands, {
    includeInactive: true,
    companySettings,
  });
  const brandCodesList = (activeSelling.length > 0 ? activeSelling : allSelling).map(
    (b) => b.shortCode
  );
  const perBrandMetrics: Record<string, FinancePeriodMetricSet> = {};
  for (const code of brandCodesList) {
    perBrandMetrics[code] = rollupFinanceDailyPeriod({
      records: rawDailyList,
      startIso,
      endIso,
      brandFilter: code,
      sellingBrands,
      companySettings,
      allocationSettings,
    });
  }

  // 2. Canonical Part 2 Brand Comparison Report (exact shared cost allocation & P&L)
  const brandComparisonReport = computePerBrandAccountingReport({
    orders,
    preOrders,
    products,
    expenses,
    incomes,
    purchases: companyPurchases,
    losses: companyLosses,
    otherReceivables,
    investments,
    poPostings,
    sellingBrands,
    companySettings,
    allocationSettings,
    startMs,
    endMs,
  });

  // 3. Section 1: Detailed Sales Breakdown (strictly consistent with Part 3A orders rule)
  const dailyOrdersCountMap = new Map<string, number>();
  const dailySalesPMap = new Map<string, number>();
  const dailyCogsPMap = new Map<string, number>();
  const channelMap = new Map<string, { count: number; amountP: number }>();
  const payMethodMap = new Map<string, { count: number; amountP: number }>();
  const prodSalesMap = new Map<string, MonthlyClosingTopProductRow>();
  const custSalesMap = new Map<string, MonthlyClosingTopCustomerRow>();
  const categoryCogsMap = new Map<
    string,
    { qty: number; revP: number; cogsP: number }
  >();
  const lossMakingOrdersList: MonthlyClosingReportData['section5Losses']['lossMakingOrdersList'] = [];

  let cancelledOrdersCount = 0;
  let cancelledOrdersValueP = 0;

  for (const o of orders) {
    if (!o) continue;
    const ts = safeNum(o.createdAt);
    if (ts < startMs || ts > endMs) continue;
    if (!matchesBrand(o.subBrand)) continue;

    if (o.status === 'Returned/Cancelled') {
      cancelledOrdersCount += 1;
      cancelledOrdersValueP += toPaisa(o.totalAmount);
      continue;
    }

    const dIso = getDhakaIsoDate(ts);
    const saleAmtP = toPaisa(o.totalAmount);
    const items = Array.isArray(o.items) ? o.items : [];
    let orderCogsP = 0;

    for (const it of items) {
      const qty = Math.max(1, safeNum(it.qty) || 1);
      const unitCost = resolveOrderLineUnitCost(it, productMap);
      const lineRevP = Math.round(qty * toPaisa(it.unitPrice));
      const lineCogsP = Math.round(qty * toPaisa(unitCost));
      orderCogsP += lineCogsP;

      const prod = it.productId ? productMap.get(it.productId) : undefined;
      const cat = (prod?.category || 'Uncategorized').trim() || 'Uncategorized';
      const cPrev = categoryCogsMap.get(cat) || { qty: 0, revP: 0, cogsP: 0 };
      cPrev.qty += qty;
      cPrev.revP += lineRevP;
      cPrev.cogsP += lineCogsP;
      categoryCogsMap.set(cat, cPrev);

      const pKey = it.productId || it.productName || 'unknown';
      const pPrev = prodSalesMap.get(pKey) || {
        productId: it.productId || '',
        productName: it.productName || prod?.name || 'Unnamed Product',
        sku: prod?.sku || it.variantSku || '',
        subBrand: o.subBrand || prod?.subBrand || '',
        category: cat,
        qty: 0,
        revenue: 0,
        cogs: 0,
        grossProfit: 0,
      };
      pPrev.qty += qty;
      pPrev.revenue = fromPaisa(toPaisa(pPrev.revenue) + lineRevP);
      pPrev.cogs = fromPaisa(toPaisa(pPrev.cogs) + lineCogsP);
      pPrev.grossProfit = fromPaisa(toPaisa(pPrev.revenue) - toPaisa(pPrev.cogs));
      prodSalesMap.set(pKey, pPrev);
    }

    // Reconcile category revenue proportion if order-level discount/shipping changed totalAmount vs line sum
    // Keep daily & order COGS exact to resolveOrderLineUnitCost
    dailyOrdersCountMap.set(dIso, (dailyOrdersCountMap.get(dIso) || 0) + 1);
    dailySalesPMap.set(dIso, (dailySalesPMap.get(dIso) || 0) + saleAmtP);
    dailyCogsPMap.set(dIso, (dailyCogsPMap.get(dIso) || 0) + orderCogsP);

    const chName = (o.salesChannel || 'Direct/WhatsApp').trim() || 'Direct/WhatsApp';
    const chPrev = channelMap.get(chName) || { count: 0, amountP: 0 };
    chPrev.count += 1;
    chPrev.amountP += saleAmtP;
    channelMap.set(chName, chPrev);

    const pmName = (o.paymentMethod || 'Cash').trim() || 'Cash';
    const pmPrev = payMethodMap.get(pmName) || { count: 0, amountP: 0 };
    pmPrev.count += 1;
    pmPrev.amountP += saleAmtP;
    payMethodMap.set(pmName, pmPrev);

    const cKey = o.customerId || o.customerPhone || o.customerName || o.id;
    const custPrev = custSalesMap.get(cKey) || {
      customerId: o.customerId || '',
      customerName: o.customerName || 'Walk-in Customer',
      customerPhone: o.customerPhone || '',
      ordersCount: 0,
      totalSpent: 0,
      amountPaid: 0,
      amountDue: 0,
    };
    custPrev.ordersCount += 1;
    custPrev.totalSpent = fromPaisa(toPaisa(custPrev.totalSpent) + saleAmtP);
    custPrev.amountPaid = fromPaisa(toPaisa(custPrev.amountPaid) + toPaisa(o.amountPaid));
    custPrev.amountDue = fromPaisa(toPaisa(custPrev.amountDue) + Math.max(0, toPaisa(o.amountDue)));
    custSalesMap.set(cKey, custPrev);

    if (fromPaisa(orderCogsP) > fromPaisa(saleAmtP) + 0.01) {
      lossMakingOrdersList.push({
        orderId: o.id,
        date: dIso,
        customerName: o.customerName || 'Customer',
        subBrand: o.subBrand || '',
        revenue: fromPaisa(saleAmtP),
        cogs: fromPaisa(orderCogsP),
        lossAmount: fromPaisa(orderCogsP - saleAmtP),
      });
    }
  }

  lossMakingOrdersList.sort((a, b) => b.lossAmount - a.lossAmount);

  const dailySales = periodMetrics.dailySeries.map((d) => {
    const rev = fromPaisa(dailySalesPMap.get(d.date) || 0);
    const cg = fromPaisa(dailyCogsPMap.get(d.date) || 0);
    return {
      date: d.date,
      label: d.label,
      ordersCount: dailyOrdersCountMap.get(d.date) || 0,
      salesRevenue: rev,
      cogs: cg,
      grossProfit: fromPaisa(toPaisa(rev) - toPaisa(cg)),
    };
  });

  const allProdsRows = Array.from(prodSalesMap.values());
  const topProductsByRevenue = [...allProdsRows]
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 10);
  const topProductsByQty = [...allProdsRows]
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 10);
  const bestCustomers = Array.from(custSalesMap.values())
    .sort((a, b) => b.totalSpent - a.totalSpent)
    .slice(0, 10);

  // 4. Section 2: Purchases (Inventory Stock-In vs Company Asset Purchases strictly separated)
  const stockSupplierMap = new Map<string, { count: number; amountP: number }>();
  const stockCategoryMap = new Map<string, { count: number; amountP: number }>();

  for (const log of stockLogs) {
    if (!log || log.type !== 'in') continue;
    const ts = safeNum(log.timestamp);
    if (ts < startMs || ts > endMs) continue;
    const units = Math.max(0, safeNum(log.qty));
    if (units <= 0) continue;
    const prod = log.productId ? productMap.get(log.productId) : undefined;
    if (!matchesBrand(prod?.subBrand || SHARED_ACCOUNTING_TAG)) continue;

    const variant = prod ? resolveVariantByOrderItem(prod, log.variantId) : undefined;
    const explicitUnitCost = safeNum(log.purchasePrice);
    const unitCost =
      explicitUnitCost > 0
        ? explicitUnitCost
        : prod
        ? resolveVariantCostPrice(prod, variant)
        : 0;
    const amtP = Math.round(units * toPaisa(unitCost));

    const supName = (log.supplierName || 'Direct / Unspecified Supplier').trim();
    const sPrev = stockSupplierMap.get(supName) || { count: 0, amountP: 0 };
    sPrev.count += units;
    sPrev.amountP += amtP;
    stockSupplierMap.set(supName, sPrev);

    const catName = (prod?.category || 'Uncategorized').trim() || 'Uncategorized';
    const cPrev = stockCategoryMap.get(catName) || { count: 0, amountP: 0 };
    cPrev.count += units;
    cPrev.amountP += amtP;
    stockCategoryMap.set(catName, cPrev);
  }

  const fixedAssetPurchases: MonthlyClosingReportData['section2Purchases']['fixedAssetPurchases'] = [];
  for (const pur of companyPurchases) {
    if (!pur) continue;
    const ts = resolveRecordTimestamp(pur.date, pur.createdAt);
    if (ts < startMs || ts > endMs) continue;
    if (!matchesBrand(pur.subBrand)) continue;
    const dIso =
      pur.date && /^\d{4}-\d{2}-\d{2}/.test(pur.date)
        ? pur.date.slice(0, 10)
        : getDhakaIsoDate(ts);
    fixedAssetPurchases.push({
      id: pur.id,
      date: dIso,
      title: pur.title || 'Company Asset Purchase',
      category: pur.category || 'Equipment',
      supplier: pur.supplier || '—',
      paidVia: pur.paidVia || 'Cash',
      subBrand: pur.subBrand || SHARED_ACCOUNTING_TAG,
      amount: safeNum(pur.amount),
    });
  }
  fixedAssetPurchases.sort((a, b) => b.amount - a.amount);

  // 5. Section 3: COGS & Gross Profit
  const section3ByCategory = Array.from(categoryCogsMap.entries())
    .map(([category, val]) => {
      const rev = fromPaisa(val.revP);
      const cg = fromPaisa(val.cogsP);
      const gp = fromPaisa(val.revP - val.cogsP);
      return {
        category,
        qty: val.qty,
        revenue: rev,
        cogs: cg,
        grossProfit: gp,
        marginPct: rev > 0 ? Math.round((gp / rev) * 1000) / 10 : 0,
      };
    })
    .sort((a, b) => b.cogs - a.cogs);

  const section3ByBrand = brandComparisonReport.brandRows.map((br) => ({
    code: br.code,
    label: br.label,
    ordersCount: br.ordersCount,
    salesRevenue: br.salesRevenue,
    cogs: br.cogs,
    grossProfit: fromPaisa(toPaisa(br.salesRevenue) - toPaisa(br.cogs)),
    marginPct:
      br.salesRevenue > 0
        ? Math.round(
            (fromPaisa(toPaisa(br.salesRevenue) - toPaisa(br.cogs)) / br.salesRevenue) * 1000
          ) / 10
        : 0,
  }));

  // 6. Section 4: Expenses Breakdown
  const expCatCountMap = new Map<string, number>();
  const topExpensesList: MonthlyClosingReportData['section4Expenses']['topExpenses'] = [];
  for (const exp of expenses) {
    if (!exp) continue;
    const ts = resolveRecordTimestamp(exp.date, exp.createdAt);
    if (ts < startMs || ts > endMs) continue;
    if (!matchesBrand(exp.subBrand)) continue;
    const cat = (exp.category || 'Other Expense').trim() || 'Other Expense';
    expCatCountMap.set(cat, (expCatCountMap.get(cat) || 0) + 1);
    const dIso =
      exp.date && /^\d{4}-\d{2}-\d{2}/.test(exp.date)
        ? exp.date.slice(0, 10)
        : getDhakaIsoDate(ts);
    topExpensesList.push({
      id: exp.id,
      date: dIso,
      category: cat,
      paymentMethod: exp.paymentMethod || 'Cash',
      supplierName: exp.supplierName || '—',
      subBrand: exp.subBrand || SHARED_ACCOUNTING_TAG,
      notes: exp.notes || '',
      amount: safeNum(exp.amount),
    });
  }
  topExpensesList.sort((a, b) => b.amount - a.amount);

  const expTotalDenom = Math.abs(periodMetrics.expensesTotal) > 0.01 ? periodMetrics.expensesTotal : 0;
  const expensesByCategoryPct = periodMetrics.expensesByCategory.map((e) => ({
    category: e.category,
    count: expCatCountMap.get(e.category) || 0,
    amount: e.amount,
    pct: expTotalDenom > 0 ? Math.round((e.amount / expTotalDenom) * 1000) / 10 : 0,
  }));

  // 7. Section 5: Losses & Write-Offs
  const lossCountByType = new Map<string, number>();
  const companyLossesList: MonthlyClosingReportData['section5Losses']['companyLossesList'] = [];
  let damagedStockCount = 0;
  let damagedStockAmountP = 0;
  let writeOffsAmountP = 0;

  for (const loss of companyLosses) {
    if (!loss) continue;
    const ts = resolveRecordTimestamp(loss.date, loss.createdAt);
    if (ts < startMs || ts > endMs) continue;
    if (!matchesBrand(loss.subBrand)) continue;
    const reason = (loss.reason || 'Other').trim() || 'Other';
    const amt = safeNum(loss.amount);
    lossCountByType.set(reason, (lossCountByType.get(reason) || 0) + 1);
    const dIso =
      loss.date && /^\d{4}-\d{2}-\d{2}/.test(loss.date)
        ? loss.date.slice(0, 10)
        : getDhakaIsoDate(ts);
    companyLossesList.push({
      id: loss.id,
      date: dIso,
      title: loss.title || reason,
      reason,
      subBrand: loss.subBrand || SHARED_ACCOUNTING_TAG,
      amount: amt,
    });
    if (/damag/i.test(reason) || /damag/i.test(loss.title || '')) {
      damagedStockCount += 1;
      damagedStockAmountP += toPaisa(amt);
    }
    if (/bad debt|write.?off|depreciation|theft|missing/i.test(reason)) {
      writeOffsAmountP += toPaisa(amt);
    }
  }
  companyLossesList.sort((a, b) => b.amount - a.amount);

  const lossDenom = Math.abs(periodMetrics.lossesTotal) > 0.01 ? periodMetrics.lossesTotal : 0;
  const lossesByTypePct = periodMetrics.lossesByType.map((l) => ({
    type: l.type,
    count: lossCountByType.get(l.type) || 0,
    amount: l.amount,
    pct: lossDenom > 0 ? Math.round((l.amount / lossDenom) * 1000) / 10 : 0,
  }));

  // 8. Section 7: Inventory at Month End
  const invRecon = reconstructProductsAtTimestamp({
    products,
    stockLogs,
    targetEndMs: endMs,
    nowMs,
    isDraft,
  });
  const invSummary = computeInventoryNowSummary({
    products: invRecon.productsAtEnd,
    brandFilter: isConsolidated ? 'ALL' : normalizedScope,
    sellingBrands,
    companySettings,
  });

  let outOfStockCount = 0;
  let lowStockCount = 0;
  for (const prod of invRecon.productsAtEnd) {
    if (!prod || prod.archived || (prod.status && prod.status !== 'approved')) continue;
    if (!matchesBrand(prod.subBrand)) continue;
    const avail = getProductAvailableStock(prod);
    const thresh = prod.reorderThreshold || 5;
    if (avail <= 0) outOfStockCount += 1;
    else if (avail <= thresh) lowStockCount += 1;
  }

  // 9. Section 8: Pre-Orders & Sourcing
  const preOrdersUpToEnd = isDraft
    ? preOrders
    : preOrders.filter((p) => safeNum(p?.createdAt) <= endMs);
  const poPostingsUpToEnd = isDraft
    ? poPostings
    : poPostings.filter((p) => safeNum(p?.timestamp) <= endMs);
  const supPaysUpToEnd = isDraft
    ? preOrderSupplierPayments
    : preOrderSupplierPayments.filter(
        (sp) => resolveRecordTimestamp(sp?.date, sp?.createdAt) <= endMs
      );

  const preOrderSourcing = computePreOrderSourcingSummary({
    preOrders: preOrdersUpToEnd,
    poPostings: poPostingsUpToEnd,
    supplierPayments: supPaysUpToEnd,
    startMs,
    endMs,
    brandFilter: isConsolidated ? 'ALL' : normalizedScope,
    sellingBrands,
    companySettings,
  });

  let createdInMonthCount = 0;
  let receivedInMonthCount = 0;
  let deliveredInMonthCount = 0;
  let cancelledInMonthCount = 0;
  for (const po of preOrders) {
    if (!po || !matchesBrand(po.subBrand)) continue;
    const cTs = safeNum(po.createdAt);
    if (cTs >= startMs && cTs <= endMs) createdInMonthCount += 1;
    const rTs = safeNum(po.stockReceivedAt);
    if (rTs >= startMs && rTs <= endMs) receivedInMonthCount += 1;
    const convTs = safeNum(po.convertedAt) || safeNum(po.updatedAt);
    if (po.status === 'Delivered' && convTs >= startMs && convTs <= endMs) {
      deliveredInMonthCount += 1;
    }
    const canTs = safeNum(po.cancelledAt) || safeNum(po.updatedAt);
    if (
      (po.status === 'Cancelled' || po.status === 'Refunded') &&
      canTs >= startMs &&
      canTs <= endMs
    ) {
      cancelledInMonthCount += 1;
    }
  }

  // 10. Section 9: Receivables & Payables (as of month end or live draft)
  const ordersUpToEnd = isDraft
    ? orders
    : orders.filter((o) => safeNum(o?.createdAt) <= endMs);

  let customerDueOrderTotalP = 0;
  let customerDuePreOrderTotalP = 0;
  let bucket0_30P = 0;
  let bucket31_60P = 0;
  let bucket61_90P = 0;
  let bucket90PlusP = 0;

  const bucketDue = (dueP: number, createdAt: number) => {
    const ageDays = Math.max(0, Math.floor((endMs - (createdAt || endMs)) / 86_400_000));
    if (ageDays <= 30) bucket0_30P += dueP;
    else if (ageDays <= 60) bucket31_60P += dueP;
    else if (ageDays <= 90) bucket61_90P += dueP;
    else bucket90PlusP += dueP;
  };

  for (const o of ordersUpToEnd) {
    if (!o || o.status === 'Returned/Cancelled' || !matchesBrand(o.subBrand)) continue;
    const dueP = Math.max(0, toPaisa(o.amountDue));
    if (dueP <= 0) continue;
    customerDueOrderTotalP += dueP;
    bucketDue(dueP, safeNum(o.createdAt));
  }

  for (const po of preOrdersUpToEnd) {
    if (
      !po ||
      po.status === 'Cancelled' ||
      po.status === 'Refunded' ||
      !matchesBrand(po.subBrand)
    ) {
      continue;
    }
    const dueP = Math.max(0, toPaisa(po.dueAmount));
    if (dueP <= 0) continue;
    customerDuePreOrderTotalP += dueP;
    bucketDue(dueP, safeNum(po.createdAt));
  }

  const supplierBalances = (suppliers || [])
    .filter((s) => s && (isConsolidated || matchesBrand(s.subBrand)))
    .map((s) => ({
      id: s.id,
      name: s.name || s.companyName || 'Supplier',
      subBrand: s.subBrand || SHARED_ACCOUNTING_TAG,
      totalPurchases: safeNum(s.totalPurchases),
      totalPaid: safeNum(s.totalPaid),
      outstandingDue: Math.max(0, safeNum(s.outstandingDue)),
    }))
    .filter((s) => s.outstandingDue > 0 || s.totalPurchases > 0)
    .sort((a, b) => b.outstandingDue - a.outstandingDue);

  const supplierBalancesTotal = fromPaisa(
    supplierBalances.reduce((sum, s) => sum + toPaisa(s.outstandingDue), 0)
  );

  const otherReceivablesList = (otherReceivables || [])
    .filter(
      (r) =>
        r &&
        r.status !== 'Recovered' &&
        r.status !== 'Written Off' &&
        matchesBrand(r.subBrand)
    )
    .map((r) => ({
      id: r.id,
      borrowerName: r.borrowerName || 'Borrower',
      type: r.type || 'Other',
      paidDate: r.paidDate || '',
      subBrand: r.subBrand || SHARED_ACCOUNTING_TAG,
      pendingAmount: Math.max(0, fromPaisa(toPaisa(r.amount) - toPaisa(r.recoveredAmount))),
      status: r.status,
    }))
    .filter((r) => r.pendingAmount > 0)
    .sort((a, b) => b.pendingAmount - a.pendingAmount);

  const otherReceivablesTotal = fromPaisa(
    otherReceivablesList.reduce((sum, r) => sum + toPaisa(r.pendingAmount), 0)
  );

  // 11. Section 10: Cash & Balances + Opening/Closing Identity
  // Filter raw ledgers up to `endMs` (exact month end reconstruction) vs `startMs - 1` (opening)
  const filterCashToCutoff = (limitMs: number) => ({
    cashTxns: cashTransactions.filter((t) => safeNum(t?.timestamp) <= limitMs),
    investments: investments.filter(
      (i) => resolveRecordTimestamp(i?.date, i?.createdAt) <= limitMs
    ),
    expenses: expenses.filter(
      (e) => resolveRecordTimestamp(e?.date, e?.createdAt) <= limitMs
    ),
    purchases: companyPurchases.filter(
      (p) => resolveRecordTimestamp(p?.date, p?.createdAt) <= limitMs
    ),
    orders: orders
      .filter((o) => safeNum(o?.createdAt) <= limitMs)
      .map((o) => ({
        ...o,
        paymentHistory: (o.paymentHistory || []).filter(
          (ph) => safeNum(ph?.date) <= limitMs
        ),
      })),
    poPostings: poPostings.filter((p) => safeNum(p?.timestamp) <= limitMs),
  });

  const endFiltered = filterCashToCutoff(endMs);
  const overviewAsOfEnd = computeConsolidatedOverviewBaseline({
    baseline,
    cashTxns: endFiltered.cashTxns,
    investments: endFiltered.investments,
    expenses: endFiltered.expenses,
    purchases: endFiltered.purchases,
    orders: endFiltered.orders,
    poPostings: endFiltered.poPostings,
    referenceNow: new Date(endMs),
  });

  const consolidatedPeriodRollup = isConsolidated
    ? periodMetrics
    : rollupFinanceDailyPeriod({
        records: rawDailyList,
        startIso,
        endIso,
        brandFilter: 'ALL',
        sellingBrands,
        companySettings,
        allocationSettings,
      });

  const moneyIn = isConsolidated
    ? periodMetrics.cashInflow
    : consolidatedPeriodRollup.cashInflow;
  const moneyOut = isConsolidated
    ? periodMetrics.cashOutflow
    : consolidatedPeriodRollup.cashOutflow;

  let openingCash = 0;
  let openingSource: MonthlyClosingReportData['section10CashBalances']['openingSource'] =
    'baseline_fallback';
  let openingLabel = 'Calculated from accounting baseline up to month start';

  if (
    previousClosingDoc &&
    typeof previousClosingDoc.reportData?.section10CashBalances?.actualClosingCash ===
      'number'
  ) {
    openingCash = safeNum(
      previousClosingDoc.reportData.section10CashBalances.actualClosingCash
    );
    openingSource = 'previous_closing_snapshot';
    openingLabel = `Previous closing report (${previousClosingDoc.monthTitle})`;
  } else if (periodStartCashSnapshot) {
    openingCash = safeNum(periodStartCashSnapshot.openingCash);
    openingSource = 'daily_snapshot';
    openingLabel = `Daily opening snapshot (${periodStartCashSnapshot.date})`;
  } else if (startMs > (baseline?.cutoffTimestamp || 0)) {
    const startFiltered = filterCashToCutoff(startMs - 1);
    const overviewBeforeStart = computeConsolidatedOverviewBaseline({
      baseline,
      cashTxns: startFiltered.cashTxns,
      investments: startFiltered.investments,
      expenses: startFiltered.expenses,
      purchases: startFiltered.purchases,
      orders: startFiltered.orders,
      poPostings: startFiltered.poPostings,
      referenceNow: new Date(startMs - 1),
    });
    openingCash = safeNum(overviewBeforeStart.totalCashInHand);
    openingSource = 'baseline_fallback';
    openingLabel = `Reconstructed from baseline (${baseline.cutoffDate || 'cutoff'}) up to ${formatDhakaDisplayDate(startIso)}`;
  } else {
    openingCash = safeNum(baseline?.baselineCash);
    openingSource = 'baseline_fallback';
    openingLabel = `Baseline opening cash (${baseline.cutoffDate || 'initial'})`;
  }

  const expectedClosingCash = fromPaisa(
    toPaisa(openingCash) + toPaisa(moneyIn) - toPaisa(moneyOut)
  );
  const actualClosingCash =
    endMs >= (baseline?.cutoffTimestamp || 0)
      ? safeNum(overviewAsOfEnd.totalCashInHand)
      : expectedClosingCash;
  const closingDifference = fromPaisa(
    toPaisa(expectedClosingCash) - toPaisa(actualClosingCash)
  );
  const cashIdentityOk = Math.abs(closingDifference) < 1;

  const isExactMonthEndCash = isDraft || endMs >= (baseline?.cutoffTimestamp || 0);
  const cashModeNote = isDraft
    ? 'Live month-to-date cash position synced with Accounting Overview baseline formulas.'
    : endMs >= (baseline?.cutoffTimestamp || 0)
    ? 'Reconstructed to exact month-end using post-cutoff cash ledger movements and verified baseline.'
    : 'Month precedes accounting baseline cutoff date; closing cash reflects baseline plus period movements (platform account balances below are valued at generation time).';

  const cashPositionLive = computeCashPositionSummary({
    baseline,
    cashTxns: endFiltered.cashTxns,
    investments: endFiltered.investments,
    expenses: endFiltered.expenses,
    purchases: endFiltered.purchases,
    orders: endFiltered.orders,
    preOrders: preOrdersUpToEnd,
    poPostings: endFiltered.poPostings,
    paymentPlatforms,
    otherReceivables,
    suppliers,
    brandFilter: isConsolidated ? 'ALL' : normalizedScope,
    sellingBrands,
    companySettings,
    referenceNow: new Date(endMs),
  });

  const customerAdvancesHeld = isConsolidated
    ? safeNum(overviewAsOfEnd.preOrderSummary.customerAdvancesLiability)
    : safeNum(preOrderSourcing.customerAdvancesHeld);
  const ownCash = fromPaisa(toPaisa(actualClosingCash) - toPaisa(customerAdvancesHeld));
  const ownerInvestmentInMonth = fromPaisa(
    investments
      .filter((inv) => {
        const ts = resolveRecordTimestamp(inv?.date, inv?.createdAt);
        return ts >= startMs && ts <= endMs && matchesBrand(inv?.subBrand);
      })
      .reduce((s, inv) => s + toPaisa(inv.amount), 0)
  );

  // 12. Section 12: Canonical Part 3A Verification
  const verification = verifyMonthMetricsAgainstRawAndReports({
    monthStartIso: startIso,
    monthEndIso: endIso,
    displayedSummaries: rawDailyList,
    orders,
    preOrders,
    products,
    expenses,
    incomes,
    stockLogs,
    companyPurchases,
    companyLosses,
    supplierPayments,
    preOrderSupplierPayments,
    poPostings,
    cashTransactions,
    investments,
    baseline,
    sellingBrands,
    companySettings,
    allocationSettings,
    cashPositionActual: {
      ...cashPositionLive,
      totalCashInHand: actualClosingCash,
    },
    openingSnapshot:
      openingSource !== 'baseline_fallback'
        ? {
            id: startIso,
            date: startIso,
            openingCash,
            cashInflows: moneyIn,
            cashOutflows: moneyOut,
            closingCash: actualClosingCash,
            recordedAt: nowMs,
          }
        : periodStartCashSnapshot,
    periodStartIso: startIso,
    periodEndIso: endIso,
    periodInflows: moneyIn,
    periodOutflows: moneyOut,
  });

  const hasAnyActivity =
    periodMetrics.ordersCount > 0 ||
    Math.abs(periodMetrics.salesRevenue) > 0 ||
    Math.abs(periodMetrics.expensesTotal) > 0 ||
    Math.abs(periodMetrics.lossesTotal) > 0 ||
    Math.abs(periodMetrics.stockInPurchasesTotal) > 0 ||
    Math.abs(periodMetrics.fixedAssetPurchasesTotal) > 0 ||
    Math.abs(periodMetrics.manualIncome) > 0 ||
    Math.abs(periodMetrics.preOrderOtherIncome) > 0 ||
    Math.abs(periodMetrics.preOrderSupplierPaid) > 0 ||
    Math.abs(moneyIn) > 0 ||
    Math.abs(moneyOut) > 0;

  const companyName = (companySettings?.companyName || PARENT_COMPANY_NAME).trim();
  const parentCreditLine =
    companySettings?.parentCreditLine || `A concern of ${companyName}`;

  const assumptions: string[] = [
    `Time zone: All daily, weekly, and monthly cutoffs strictly use Asia/Dhaka (UTC+6): ${startIso} 00:00:00 to ${endIso} 23:59:59.`,
    'Revenue & COGS: Derived strictly from non-cancelled orders using Part 3A financeSummaryCalc formulas. Returned/Cancelled orders are excluded from sales revenue and reported separately.',
    'Discounts & Delivery Charges: Discounts are net-deducted inside order totalAmount; delivery/shipping charges included in order totals are tracked separately in memo fields.',
    'Purchases Separation: Resale Inventory Stock-In (stockLogs type="in") is accounted separately from Fixed Asset / Equipment Purchases (companyPurchases) so no purchase is double-counted.',
    'Shared Overhead Allocation: Parent/Shared expenses and losses are allocated across active selling brands using Part 2 frozen/active allocation weights with exact integer-paisa conservation.',
    `Inventory Valuation: ${invRecon.valuationNote}`,
    `Cash Position & Payment Accounts: ${cashModeNote}`,
  ];

  return {
    yearMonth: cleanYm,
    monthTitle,
    brandScope: isConsolidated ? 'ALL' : normalizedScope,
    brandScopeLabel: scopeMeta.label,
    companyName,
    parentCreditLine,
    startIso,
    endIso,
    startMs,
    endMs,
    dateRangeLabel,
    isDraft,
    hasAnyActivity,
    generatedAt: nowMs,
    periodMetrics,
    perBrandMetrics,
    brandComparison: {
      rows: brandComparisonReport.brandRows,
      sharedRow: brandComparisonReport.sharedRow,
      unassignedRow: brandComparisonReport.unassignedRow,
      consolidated: {
        ordersCount: brandComparisonReport.consolidated.ordersCount,
        preOrdersCount: brandComparisonReport.consolidated.preOrdersCount,
        salesRevenue: brandComparisonReport.consolidated.salesRevenue,
        manualIncome: brandComparisonReport.consolidated.manualIncome,
        preOrderOtherIncome: brandComparisonReport.consolidated.preOrderOtherIncome,
        totalRevenue: brandComparisonReport.consolidated.totalRevenue,
        cogs: brandComparisonReport.consolidated.cogs,
        grossProfit: brandComparisonReport.consolidated.grossProfit,
        directExpenses: brandComparisonReport.consolidated.directExpenses,
        sharedExpensesTotal: brandComparisonReport.consolidated.sharedExpensesTotal,
        unassignedExpensesTotal: brandComparisonReport.consolidated.unassignedExpensesTotal,
        totalExpenses: brandComparisonReport.consolidated.totalExpenses,
        directLosses: brandComparisonReport.consolidated.directLosses,
        sharedLossesTotal: brandComparisonReport.consolidated.sharedLossesTotal,
        unassignedLossesTotal: brandComparisonReport.consolidated.unassignedLossesTotal,
        totalLosses: brandComparisonReport.consolidated.totalLosses,
        allocatedSharedTotal: brandComparisonReport.consolidated.allocatedSharedTotal,
        unallocatedSharedRemainder: brandComparisonReport.consolidated.unallocatedSharedRemainder,
        netProfit: brandComparisonReport.consolidated.netProfit,
        reconciliationDiff: brandComparisonReport.consolidated.reconciliationDiff,
      },
    },
    section1Sales: {
      ordersCount: periodMetrics.ordersCount,
      salesRevenue: periodMetrics.salesRevenue,
      discountTotal: periodMetrics.discountTotal,
      deliveryChargeTotal: periodMetrics.deliveryChargeTotal,
      salesCollected: periodMetrics.salesCollected,
      dueCreated: periodMetrics.dueCreated,
      orderPaymentsCollected: periodMetrics.orderPaymentsCollected,
      manualIncome: periodMetrics.manualIncome,
      preOrderOtherIncome: periodMetrics.preOrderOtherIncome,
      totalIncome: periodMetrics.totalIncome,
      dailySales,
      byChannel: buildNamedPctRows(
        Array.from(channelMap.entries()).map(([label, v]) => ({
          label,
          count: v.count,
          amount: fromPaisa(v.amountP),
        })),
        periodMetrics.salesRevenue
      ),
      byPaymentMethod: buildNamedPctRows(
        Array.from(payMethodMap.entries()).map(([label, v]) => ({
          label,
          count: v.count,
          amount: fromPaisa(v.amountP),
        })),
        periodMetrics.salesRevenue
      ),
      topProductsByRevenue,
      topProductsByQty,
      bestCustomers,
      cancelledOrdersCount,
      cancelledOrdersValue: fromPaisa(cancelledOrdersValueP),
    },
    section2Purchases: {
      stockInUnits: periodMetrics.stockInUnits,
      stockInPurchasesTotal: periodMetrics.stockInPurchasesTotal,
      stockInBySupplier: buildNamedPctRows(
        Array.from(stockSupplierMap.entries()).map(([label, v]) => ({
          label,
          count: v.count,
          amount: fromPaisa(v.amountP),
        })),
        periodMetrics.stockInPurchasesTotal
      ),
      stockInByCategory: buildNamedPctRows(
        Array.from(stockCategoryMap.entries()).map(([label, v]) => ({
          label,
          count: v.count,
          amount: fromPaisa(v.amountP),
        })),
        periodMetrics.stockInPurchasesTotal
      ),
      fixedAssetPurchasesTotal: periodMetrics.fixedAssetPurchasesTotal,
      fixedAssetPurchases,
    },
    section3Cogs: {
      salesRevenue: periodMetrics.salesRevenue,
      cogs: periodMetrics.cogs,
      grossProfit: periodMetrics.grossProfit,
      grossMarginPct: periodMetrics.grossMarginPct,
      byCategory: section3ByCategory,
      byBrand: section3ByBrand,
    },
    section4Expenses: {
      expensesTotal: periodMetrics.expensesTotal,
      allocatedSharedExpenses: periodMetrics.allocatedSharedExpenses,
      byCategory: expensesByCategoryPct,
      topExpenses: topExpensesList.slice(0, 15),
    },
    section5Losses: {
      lossesTotal: periodMetrics.lossesTotal,
      allocatedSharedLosses: periodMetrics.allocatedSharedLosses,
      damagedStockCount,
      damagedStockAmount: fromPaisa(damagedStockAmountP),
      writeOffsAmount: fromPaisa(writeOffsAmountP),
      byType: lossesByTypePct,
      companyLossesList,
      lossMakingOrdersCount: periodMetrics.lossMakingOrdersCount,
      lossMakingOrdersLossAmount: periodMetrics.lossMakingOrdersAmount,
      lossMakingOrdersList,
    },
    section7Inventory: {
      ...invSummary,
      outOfStockCount,
      lowStockCount,
      isExactMonthEnd: invRecon.isExactMonthEnd,
      valuationNote: invRecon.valuationNote,
    },
    section8PreOrders: {
      ...preOrderSourcing,
      createdInMonthCount,
      receivedInMonthCount,
      deliveredInMonthCount,
      cancelledInMonthCount,
    },
    section9ReceivablesPayables: {
      customerDueTotal: fromPaisa(customerDueOrderTotalP + customerDuePreOrderTotalP),
      customerDueOrderTotal: fromPaisa(customerDueOrderTotalP),
      customerDuePreOrderTotal: fromPaisa(customerDuePreOrderTotalP),
      customerDueAging: {
        bucket0_30: fromPaisa(bucket0_30P),
        bucket31_60: fromPaisa(bucket31_60P),
        bucket61_90: fromPaisa(bucket61_90P),
        bucket90Plus: fromPaisa(bucket90PlusP),
      },
      supplierBalancesTotal,
      supplierBalances,
      otherReceivablesTotal,
      otherReceivablesList,
    },
    section10CashBalances: {
      openingCash,
      openingSource,
      openingLabel,
      moneyIn,
      moneyOut,
      expectedClosingCash,
      actualClosingCash,
      closingDifference,
      cashIdentityOk,
      isExactMonthEndCash,
      cashModeNote,
      customerAdvancesHeld,
      ownCash,
      ownerInvestmentTotal: safeNum(overviewAsOfEnd.totalInvestment),
      ownerInvestmentInMonth,
      accounts: cashPositionLive.paymentAccounts,
      paymentAccountsTotal: cashPositionLive.paymentAccountsTotal,
      paymentAccountsPendingTotal: cashPositionLive.paymentAccountsPendingTotal,
    },
    verification,
    overviewBaselineSummary: {
      totalCashInHand: safeNum(overviewAsOfEnd.totalCashInHand),
      ownCashInHand: fromPaisa(
        toPaisa(overviewAsOfEnd.totalCashInHand) -
          toPaisa(overviewAsOfEnd.preOrderSummary.customerAdvancesLiability)
      ),
      totalInvestment: safeNum(overviewAsOfEnd.totalInvestment),
      customerAdvancesLiability: safeNum(
        overviewAsOfEnd.preOrderSummary.customerAdvancesLiability
      ),
      totalCustomerReceivables: fromPaisa(
        customerDueOrderTotalP + customerDuePreOrderTotalP + toPaisa(otherReceivablesTotal)
      ),
      netProfitConsolidated: brandComparisonReport.consolidated.netProfit,
    },
    assumptions,
  };
}

/**
 * Re-computes key monthly figures from raw records and detects if any post-closing
 * back-dated edits or deletions modified sales, COGS, expenses, losses, purchases, or net profit.
 */
export function detectMonthlyClosingDrift(params: {
  closingDoc: MonthlyClosingDoc;
  orders?: Order[];
  preOrders?: PreOrder[];
  products?: Product[];
  expenses?: Expense[];
  incomes?: Income[];
  stockLogs?: StockLog[];
  companyPurchases?: CompanyPurchase[];
  companyLosses?: CompanyLoss[];
  supplierPayments?: any[];
  preOrderSupplierPayments?: PreOrderSupplierPayment[];
  poPostings?: AccountingPosting[];
  cashTransactions?: CashTransaction[];
  sellingBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
  allocationSettings?: AccountingAllocationSettings | null;
}): MonthlyClosingDriftResult {
  const { closingDoc, sellingBrands, companySettings, allocationSettings } = params;
  const rawDailyMap = buildFinanceDailyRecordsFromRaw({
    orders: params.orders,
    preOrders: params.preOrders,
    products: params.products,
    expenses: params.expenses,
    incomes: params.incomes,
    stockLogs: params.stockLogs,
    companyPurchases: params.companyPurchases,
    companyLosses: params.companyLosses,
    supplierPayments: params.supplierPayments,
    preOrderSupplierPayments: params.preOrderSupplierPayments,
    poPostings: params.poPostings,
    cashTransactions: params.cashTransactions,
    sellingBrands,
    companySettings,
  });

  const currentRollup = rollupFinanceDailyPeriod({
    records: Array.from(rawDailyMap.values()),
    startIso: closingDoc.startIso,
    endIso: closingDoc.endIso,
    brandFilter: closingDoc.brandScope || 'ALL',
    sellingBrands,
    companySettings,
    allocationSettings,
  });

  const closed = closingDoc.keyFigures;
  const comparisons: Array<{ metric: string; closedValue: number; currentRawValue: number }> = [
    { metric: 'Sales Revenue', closedValue: closed.sales, currentRawValue: currentRollup.salesRevenue },
    { metric: 'COGS', closedValue: closed.cogs, currentRawValue: currentRollup.cogs },
    { metric: 'Expenses', closedValue: closed.expenses, currentRawValue: currentRollup.expensesTotal },
    { metric: 'Losses', closedValue: closed.losses, currentRawValue: currentRollup.lossesTotal },
    { metric: 'Stock Purchases', closedValue: closed.purchases, currentRawValue: currentRollup.stockInPurchasesTotal },
    { metric: 'Net Profit', closedValue: closed.netProfit, currentRawValue: currentRollup.netProfit },
  ];

  const diffs: MonthlyClosingDriftItem[] = [];
  for (const item of comparisons) {
    const d = fromPaisa(toPaisa(item.currentRawValue) - toPaisa(item.closedValue));
    if (Math.abs(d) >= 0.05) {
      diffs.push({
        metric: item.metric,
        closedValue: item.closedValue,
        currentRawValue: item.currentRawValue,
        diff: d,
      });
    }
  }

  return {
    changed: diffs.length > 0,
    checkedAt: Date.now(),
    diffs,
  };
}
