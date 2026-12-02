import type {
  AccountingAllocationSettings,
  AccountingBaselineSettings,
  AccountingPosting,
  CashTransaction,
  CompanyLoss,
  CompanyPurchase,
  CompanySettings,
  Expense,
  FinanceCashPositionSummary,
  FinanceCashSnapshot,
  FinanceDailyRecord,
  FinanceInventoryNowSummary,
  FinancePeriodMetricSet,
  FinancePreOrderSourcingSummary,
  FinanceVerificationResult,
  FinanceVerifyRow,
  Income,
  InvestmentEntry,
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
  allocateAmountByWeights,
  classifyAccountingBrand,
  computeConsolidatedOverviewBaseline,
  computePerBrandAccountingReport,
  resolveOrderLineUnitCost,
  resolveRecordTimestamp,
  resolveRuleWeightsForMonth,
  UNASSIGNED_LEGACY_TAG,
} from './brandAccounting';
import {
  enumerateDhakaDates,
  formatDhakaDisplayDate,
  getDhakaDayEndMs,
  getDhakaDayStartMs,
  getDhakaIsoDate,
  getDhakaMonthPrefix,
} from './dhakaDate';
import {
  getSellingSubBrands,
  SHARED_ACCOUNTING_TAG,
} from './subBrands';
import {
  resolveVariantByOrderItem,
  resolveVariantCostPrice,
  resolveVariantSellingPrice,
} from './productVariants';

export const FINANCE_DAILY_SHARED_KEY = 'SHARED';
export const FINANCE_DAILY_UNASSIGNED_KEY = 'UNASSIGNED';

export function safeNum(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

const toPaisa = (n: unknown): number => {
  const num = safeNum(n);
  return Math.round(num * 100);
};

const fromPaisa = (p: number): number => {
  if (!Number.isFinite(p)) return 0;
  return Math.round(p) / 100;
};

export function toFinanceBrandDocKey(classifiedBrand: string): string {
  if (classifiedBrand === SHARED_ACCOUNTING_TAG) return FINANCE_DAILY_SHARED_KEY;
  if (classifiedBrand === UNASSIGNED_LEGACY_TAG || !classifiedBrand) return FINANCE_DAILY_UNASSIGNED_KEY;
  return classifiedBrand.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function fromFinanceBrandDocKey(docBrandKey: string): string {
  if (docBrandKey === FINANCE_DAILY_SHARED_KEY || docBrandKey === SHARED_ACCOUNTING_TAG) {
    return SHARED_ACCOUNTING_TAG;
  }
  if (docBrandKey === FINANCE_DAILY_UNASSIGNED_KEY || docBrandKey === UNASSIGNED_LEGACY_TAG || !docBrandKey) {
    return UNASSIGNED_LEGACY_TAG;
  }
  return docBrandKey;
}

export function buildFinanceDailyDocId(dateIso: string, docBrandKey: string): string {
  return `${dateIso}_${toFinanceBrandDocKey(docBrandKey)}`;
}

export function computeMetricDelta(
  current: number,
  previous: number
): { pct: number | null; direction: 'up' | 'down' | 'flat'; diff: number } {
  const curr = safeNum(current);
  const prev = safeNum(previous);
  const diff = fromPaisa(toPaisa(curr) - toPaisa(prev));
  if (Math.abs(diff) < 0.01) {
    return { pct: 0, direction: 'flat', diff: 0 };
  }
  if (Math.abs(prev) < 0.01) {
    return { pct: null, direction: diff > 0 ? 'up' : 'down', diff };
  }
  const pct = Math.round(((curr - prev) / Math.abs(prev)) * 1000) / 10;
  if (!Number.isFinite(pct)) {
    return { pct: null, direction: diff > 0 ? 'up' : 'down', diff };
  }
  return { pct, direction: diff > 0 ? 'up' : 'down', diff };
}

function makeEmptyDailyRecord(date: string, docBrandKey: string, now: number): FinanceDailyRecord {
  const cleanKey = toFinanceBrandDocKey(docBrandKey);
  return {
    id: buildFinanceDailyDocId(date, cleanKey),
    date,
    subBrand: cleanKey,
    ordersCount: 0,
    salesRevenue: 0,
    discountTotal: 0,
    deliveryChargeTotal: 0,
    salesCollected: 0,
    dueCreated: 0,
    orderPaymentsCollected: 0,
    cogs: 0,
    grossProfit: 0,
    manualIncome: 0,
    preOrderOtherIncome: 0,
    expensesTotal: 0,
    expensesByCategory: {},
    stockInPurchasesTotal: 0,
    stockInUnits: 0,
    fixedAssetPurchasesTotal: 0,
    lossesTotal: 0,
    lossesByType: {},
    lossMakingOrdersCount: 0,
    lossMakingOrdersAmount: 0,
    preOrderSupplierPaid: 0,
    supplierPaymentsTotal: 0,
    cashInflow: 0,
    cashOutflow: 0,
    updatedAt: now,
  };
}

/**
 * Pure aggregation from raw operational collections into per-(date, brand) FinanceDailyRecord docs.
 * Used identically by Rebuild Summaries, targeted Date Sync, and Super Admin raw Verification.
 */
export function buildFinanceDailyRecordsFromRaw(params: {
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
    amount?: number;
    date?: string;
    createdAt?: number;
    paymentMethod?: string;
    subBrand?: string;
  }>;
  preOrderSupplierPayments?: PreOrderSupplierPayment[];
  poPostings?: AccountingPosting[];
  cashTransactions?: CashTransaction[];
  sellingBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
  restrictToDates?: Set<string>;
  nowMs?: number;
}): Map<string, FinanceDailyRecord> {
  const {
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
    sellingBrands,
    companySettings,
    restrictToDates,
    nowMs = Date.now(),
  } = params;

  const productMap = new Map<string, Product>();
  products.forEach((p) => {
    if (p?.id) productMap.set(p.id, p);
  });

  const preOrderBrandMap = new Map<string, string>();
  preOrders.forEach((po) => {
    if (po?.id) preOrderBrandMap.set(po.id, po.subBrand || '');
  });

  const map = new Map<string, FinanceDailyRecord>();
  const getRec = (dateIso: string, rawSubBrand?: string | null): FinanceDailyRecord | null => {
    if (!dateIso || !/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return null;
    if (restrictToDates && !restrictToDates.has(dateIso)) return null;
    const classified = classifyAccountingBrand(rawSubBrand, sellingBrands, companySettings);
    const docKey = toFinanceBrandDocKey(classified);
    const id = buildFinanceDailyDocId(dateIso, docKey);
    let rec = map.get(id);
    if (!rec) {
      rec = makeEmptyDailyRecord(dateIso, docKey, nowMs);
      map.set(id, rec);
    }
    return rec;
  };

  // 1. Orders (Sales Revenue, Discounts, Delivery, COGS, Collected/Due on Order, Payment History Collections, Cash Flows)
  for (const o of orders) {
    if (!o) continue;
    const isCancelled = o.status === 'Returned/Cancelled';
    const orderDate = getDhakaIsoDate(safeNum(o.createdAt) || Date.now());

    if (!isCancelled) {
      const rec = getRec(orderDate, o.subBrand);
      const saleAmt = safeNum(o.totalAmount);
      const discAmt = Math.max(0, safeNum(o.discountAmount));
      const shipAmt = Math.max(0, safeNum(o.shippingCharge));
      const paidAmt = Math.max(0, safeNum(o.amountPaid));
      const dueAmt = Math.max(0, safeNum(o.amountDue));
      const items = Array.isArray(o.items) ? o.items : [];
      const cogsAmt = items.reduce(
        (sum, it) => sum + resolveOrderLineUnitCost(it, productMap) * (safeNum(it.qty) || 1),
        0
      );

      if (rec) {
        rec.ordersCount += 1;
        rec.salesRevenue = fromPaisa(toPaisa(rec.salesRevenue) + toPaisa(saleAmt));
        rec.discountTotal = fromPaisa(toPaisa(rec.discountTotal) + toPaisa(discAmt));
        rec.deliveryChargeTotal = fromPaisa(toPaisa(rec.deliveryChargeTotal) + toPaisa(shipAmt));
        rec.salesCollected = fromPaisa(toPaisa(rec.salesCollected) + toPaisa(paidAmt));
        rec.dueCreated = fromPaisa(toPaisa(rec.dueCreated) + toPaisa(dueAmt));
        rec.cogs = fromPaisa(toPaisa(rec.cogs) + toPaisa(cogsAmt));
        rec.grossProfit = fromPaisa(toPaisa(rec.salesRevenue) - toPaisa(rec.cogs));

        if (cogsAmt > saleAmt + 0.01) {
          rec.lossMakingOrdersCount += 1;
          rec.lossMakingOrdersAmount = fromPaisa(
            toPaisa(rec.lossMakingOrdersAmount) + toPaisa(cogsAmt - saleAmt)
          );
        }

        // Initial non-pre-order cash payment collected at creation
        if (o.source !== 'pre_order') {
          const hist = Array.isArray(o.paymentHistory) ? o.paymentHistory : [];
          const isCashOrder =
            o.paymentMethod === 'Cash' || (o.paymentMethod as string) === 'Cash on Delivery';
          if (isCashOrder) {
            const histSum = hist.reduce((s, p) => s + safeNum(p?.amount), 0);
            const initialCash =
              hist.length > 0
                ? Math.max(0, paidAmt - histSum)
                : o.status === 'Delivered'
                ? saleAmt
                : paidAmt;
            if (initialCash > 0) {
              rec.cashInflow = fromPaisa(toPaisa(rec.cashInflow) + toPaisa(initialCash));
            }
          }
        }
      }
    }

    // Due collections / paymentHistory entries attributed to payment date
    const history = Array.isArray(o.paymentHistory) ? o.paymentHistory : [];
    for (const ph of history) {
      if (!ph || ph.isPreOrderAdvance) continue;
      const amt = Math.max(0, safeNum(ph.amount));
      if (amt <= 0) continue;
      const pDate = getDhakaIsoDate(safeNum(ph.date) || safeNum(o.createdAt) || Date.now());
      const pRec = getRec(pDate, o.subBrand);
      if (pRec) {
        pRec.orderPaymentsCollected = fromPaisa(toPaisa(pRec.orderPaymentsCollected) + toPaisa(amt));
        const isCash = ph.method === 'Cash' || (ph.method as string) === 'Cash on Delivery';
        if (isCash) {
          pRec.cashInflow = fromPaisa(toPaisa(pRec.cashInflow) + toPaisa(amt));
        }
      }
    }
  }

  // 2. Manual Incomes (strictly skip auto order_sale entries to prevent double-counting)
  for (const inc of incomes) {
    if (!inc || inc.source === 'order_sale') continue;
    const ts = resolveRecordTimestamp(inc.date, inc.createdAt);
    const dateIso = inc.date && /^\d{4}-\d{2}-\d{2}/.test(inc.date) ? inc.date.slice(0, 10) : getDhakaIsoDate(ts || Date.now());
    const rec = getRec(dateIso, inc.subBrand);
    if (rec) {
      rec.manualIncome = fromPaisa(toPaisa(rec.manualIncome) + toPaisa(inc.amount));
    }
  }

  // 3. Pre-Order Accounting Postings (otherIncomeDelta + cashDelta)
  for (const pst of poPostings) {
    if (!pst) continue;
    const ts = safeNum(pst.timestamp) || Date.now();
    const dateIso = getDhakaIsoDate(ts);
    const rawSb = pst.subBrand || preOrderBrandMap.get(pst.preOrderId) || '';
    const rec = getRec(dateIso, rawSb);
    if (!rec) continue;

    if (safeNum(pst.otherIncomeDelta) !== 0) {
      rec.preOrderOtherIncome = fromPaisa(
        toPaisa(rec.preOrderOtherIncome) + toPaisa(pst.otherIncomeDelta)
      );
    }
    const cd = safeNum(pst.cashDelta);
    if (cd > 0) {
      rec.cashInflow = fromPaisa(toPaisa(rec.cashInflow) + toPaisa(cd));
    } else if (cd < 0) {
      rec.cashOutflow = fromPaisa(toPaisa(rec.cashOutflow) + toPaisa(Math.abs(cd)));
    }
  }

  // 4. Expenses (Operating Expenses)
  for (const exp of expenses) {
    if (!exp) continue;
    const ts = resolveRecordTimestamp(exp.date, exp.createdAt);
    const dateIso = exp.date && /^\d{4}-\d{2}-\d{2}/.test(exp.date) ? exp.date.slice(0, 10) : getDhakaIsoDate(ts || Date.now());
    const rec = getRec(dateIso, exp.subBrand);
    if (!rec) continue;
    const amt = safeNum(exp.amount);
    if (amt === 0) continue;
    rec.expensesTotal = fromPaisa(toPaisa(rec.expensesTotal) + toPaisa(amt));
    const cat = (exp.category || 'Other Expense').trim() || 'Other Expense';
    rec.expensesByCategory[cat] = fromPaisa(toPaisa(rec.expensesByCategory[cat]) + toPaisa(amt));
    if (!exp.paymentMethod || exp.paymentMethod === 'Cash') {
      rec.cashOutflow = fromPaisa(toPaisa(rec.cashOutflow) + toPaisa(amt));
    }
  }

  // 5. Stock-In Inventory Purchases (from stockLogs type === 'in')
  for (const log of stockLogs) {
    if (!log || log.type !== 'in') continue;
    const units = Math.max(0, safeNum(log.qty));
    if (units <= 0) continue;
    const dateIso = getDhakaIsoDate(safeNum(log.timestamp) || Date.now());
    const prod = log.productId ? productMap.get(log.productId) : undefined;
    const variant = prod ? resolveVariantByOrderItem(prod, log.variantId) : undefined;
    const explicitUnitCost = safeNum(log.purchasePrice);
    const unitCost =
      explicitUnitCost > 0
        ? explicitUnitCost
        : prod
        ? resolveVariantCostPrice(prod, variant)
        : 0;
    const purchaseVal = fromPaisa(Math.round(units * toPaisa(unitCost)));
    const rec = getRec(dateIso, prod?.subBrand || SHARED_ACCOUNTING_TAG);
    if (rec) {
      rec.stockInUnits += units;
      rec.stockInPurchasesTotal = fromPaisa(
        toPaisa(rec.stockInPurchasesTotal) + toPaisa(purchaseVal)
      );
    }
  }

  // 6. Company Purchases (Fixed Assets / Office Equipment — tracked separately from inventory stock-in)
  for (const pur of companyPurchases) {
    if (!pur) continue;
    const ts = resolveRecordTimestamp(pur.date, pur.createdAt);
    const dateIso = pur.date && /^\d{4}-\d{2}-\d{2}/.test(pur.date) ? pur.date.slice(0, 10) : getDhakaIsoDate(ts || Date.now());
    const rec = getRec(dateIso, pur.subBrand);
    if (!rec) continue;
    const amt = safeNum(pur.amount);
    rec.fixedAssetPurchasesTotal = fromPaisa(
      toPaisa(rec.fixedAssetPurchasesTotal) + toPaisa(amt)
    );
    if (pur.paidVia === 'Cash') {
      rec.cashOutflow = fromPaisa(toPaisa(rec.cashOutflow) + toPaisa(amt));
    }
  }

  // 7. Company Losses (includes Stock Damage, Courier Lost, Bad Debt, Pre-Order Damage & Cancellation Losses)
  for (const loss of companyLosses) {
    if (!loss) continue;
    const ts = resolveRecordTimestamp(loss.date, loss.createdAt);
    const dateIso = loss.date && /^\d{4}-\d{2}-\d{2}/.test(loss.date) ? loss.date.slice(0, 10) : getDhakaIsoDate(ts || Date.now());
    const rec = getRec(dateIso, loss.subBrand);
    if (!rec) continue;
    const amt = safeNum(loss.amount);
    if (amt === 0) continue;
    rec.lossesTotal = fromPaisa(toPaisa(rec.lossesTotal) + toPaisa(amt));
    const reason = (loss.reason || 'Other').trim() || 'Other';
    rec.lossesByType[reason] = fromPaisa(toPaisa(rec.lossesByType[reason]) + toPaisa(amt));
  }

  // 8. Pre-Order Supplier Payments (allocated per brand when multi-order allocations exist; reversals subtracted)
  for (const sp of preOrderSupplierPayments) {
    if (!sp) continue;
    const ts = resolveRecordTimestamp(sp.date, sp.createdAt);
    const dateIso =
      sp.date && /^\d{4}-\d{2}-\d{2}/.test(sp.date)
        ? sp.date.slice(0, 10)
        : getDhakaIsoDate(ts || Date.now());
    const sign = sp.type === 'reversal' ? -1 : 1;
    const spSubBrand = (sp as any).subBrand || '';
    if (Array.isArray(sp.allocations) && sp.allocations.length > 0) {
      for (const alloc of sp.allocations) {
        const amt = safeNum(alloc?.amountBdt) * sign;
        if (amt === 0) continue;
        const sb = preOrderBrandMap.get(alloc.preOrderId) || spSubBrand;
        const rec = getRec(dateIso, sb);
        if (rec) {
          rec.preOrderSupplierPaid = fromPaisa(
            toPaisa(rec.preOrderSupplierPaid) + toPaisa(amt)
          );
        }
      }
    } else {
      const amt = safeNum(sp.amountBdt) * sign;
      if (amt !== 0) {
        const sb = (sp.preOrderId ? preOrderBrandMap.get(sp.preOrderId) : '') || spSubBrand;
        const rec = getRec(dateIso, sb);
        if (rec) {
          rec.preOrderSupplierPaid = fromPaisa(
            toPaisa(rec.preOrderSupplierPaid) + toPaisa(amt)
          );
        }
      }
    }
  }

  // 9. Regular Supplier Payments
  for (const sp of supplierPayments) {
    if (!sp) continue;
    const amt = safeNum(sp.amount);
    if (amt <= 0) continue;
    const ts = resolveRecordTimestamp(sp.date, sp.createdAt);
    const dateIso = sp.date && /^\d{4}-\d{2}-\d{2}/.test(sp.date) ? sp.date.slice(0, 10) : getDhakaIsoDate(ts || Date.now());
    const rec = getRec(dateIso, sp.subBrand || SHARED_ACCOUNTING_TAG);
    if (rec) {
      rec.supplierPaymentsTotal = fromPaisa(
        toPaisa(rec.supplierPaymentsTotal) + toPaisa(amt)
      );
    }
  }

  // 10. Manual Cash Drawer In/Out Transactions
  for (const txn of cashTransactions) {
    if (!txn) continue;
    const amt = safeNum(txn.amount);
    if (amt <= 0) continue;
    const dateIso =
      txn.date && /^\d{4}-\d{2}-\d{2}/.test(txn.date)
        ? txn.date.slice(0, 10)
        : getDhakaIsoDate(safeNum(txn.timestamp) || Date.now());
    const rec = getRec(dateIso, txn.subBrand || SHARED_ACCOUNTING_TAG);
    if (!rec) continue;
    if (txn.type === 'cash_in' || txn.type === 'deposit') {
      rec.cashInflow = fromPaisa(toPaisa(rec.cashInflow) + toPaisa(amt));
    } else if (txn.type === 'cash_out' || txn.type === 'withdrawal') {
      rec.cashOutflow = fromPaisa(toPaisa(rec.cashOutflow) + toPaisa(amt));
    }
  }

  return map;
}

/**
 * Rolls up FinanceDailyRecord[] across [startIso..endIso] for either 'ALL' (Consolidated)
 * or a single selling brand (with optional Part 2 shared overhead allocation).
 */
export function rollupFinanceDailyPeriod(params: {
  records: FinanceDailyRecord[];
  startIso: string;
  endIso: string;
  brandFilter?: string; // 'ALL' | selling shortCode
  sellingBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
  allocationSettings?: AccountingAllocationSettings | null;
  applySharedAllocationForBrand?: boolean;
}): FinancePeriodMetricSet {
  const {
    records = [],
    startIso,
    endIso,
    brandFilter = 'ALL',
    sellingBrands,
    companySettings,
    allocationSettings,
    applySharedAllocationForBrand = true,
  } = params;

  const isConsolidated = !brandFilter || brandFilter === 'ALL';
  const sellingCodes = getSellingSubBrands(sellingBrands, {
    includeInactive: false,
    companySettings,
  }).map((b) => b.shortCode);
  const allSelling = getSellingSubBrands(sellingBrands, {
    includeInactive: true,
    companySettings,
  });
  const allocTargets =
    sellingCodes.length > 0 ? sellingCodes : allSelling.map((b) => b.shortCode);

  const normalizedFilterDocKey = isConsolidated
    ? 'ALL'
    : toFinanceBrandDocKey(classifyAccountingBrand(brandFilter, sellingBrands, companySettings));

  let ordersCount = 0;
  let salesRevenueP = 0;
  let discountTotalP = 0;
  let deliveryChargeTotalP = 0;
  let salesCollectedP = 0;
  let dueCreatedP = 0;
  let orderPaymentsCollectedP = 0;
  let cogsP = 0;
  let manualIncomeP = 0;
  let preOrderOtherIncomeP = 0;
  let expensesTotalP = 0;
  let stockInPurchasesTotalP = 0;
  let stockInUnits = 0;
  let fixedAssetPurchasesTotalP = 0;
  let lossesTotalP = 0;
  let lossMakingOrdersCount = 0;
  let lossMakingOrdersAmountP = 0;
  let preOrderSupplierPaidP = 0;
  let supplierPaymentsTotalP = 0;
  let cashInflowP = 0;
  let cashOutflowP = 0;

  const expCatPaisa = new Map<string, number>();
  const lossTypePaisa = new Map<string, number>();

  // For Part 2 Shared Cost Allocation when filtering by a single selling brand
  const monthRevByBrand: Record<string, Record<string, number>> = {};
  const monthCogsByBrand: Record<string, Record<string, number>> = {};
  const sharedPoolMap = new Map<
    string,
    { month: string; category: string; sourceType: 'expense' | 'loss'; amountPaisa: number }
  >();

  // Daily series accumulator
  const datesList = enumerateDhakaDates(startIso, endIso);
  const dailyMap = new Map<
    string,
    { salesP: number; cogsP: number; otherIncP: number; expP: number; lossP: number }
  >();
  for (const d of datesList) {
    dailyMap.set(d, { salesP: 0, cogsP: 0, otherIncP: 0, expP: 0, lossP: 0 });
  }

  for (const rec of records) {
    if (!rec || !rec.date) continue;
    if (rec.date < startIso || rec.date > endIso) continue;

    const recKey = toFinanceBrandDocKey(rec.subBrand);
    const month = rec.date.slice(0, 7);

    // Always capture consolidated monthly brand revenue/cogs & shared pools for Part 2 allocation
    if (!isConsolidated) {
      if (allocTargets.includes(recKey)) {
        if (!monthRevByBrand[month]) monthRevByBrand[month] = {};
        if (!monthCogsByBrand[month]) monthCogsByBrand[month] = {};
        monthRevByBrand[month][recKey] =
          (monthRevByBrand[month][recKey] || 0) + safeNum(rec.salesRevenue);
        monthCogsByBrand[month][recKey] =
          (monthCogsByBrand[month][recKey] || 0) + safeNum(rec.cogs);
      }
      if (recKey === FINANCE_DAILY_SHARED_KEY && applySharedAllocationForBrand) {
        Object.entries(rec.expensesByCategory || {}).forEach(([cat, val]) => {
          const amtP = toPaisa(val);
          if (amtP === 0) return;
          const k = `${month}::expense::${cat}`;
          const prev = sharedPoolMap.get(k);
          if (prev) prev.amountPaisa += amtP;
          else sharedPoolMap.set(k, { month, category: cat, sourceType: 'expense', amountPaisa: amtP });
        });
        Object.entries(rec.lossesByType || {}).forEach(([reason, val]) => {
          const amtP = toPaisa(val);
          if (amtP === 0) return;
          const cat = `Loss: ${reason}`;
          const k = `${month}::loss::${cat}`;
          const prev = sharedPoolMap.get(k);
          if (prev) prev.amountPaisa += amtP;
          else sharedPoolMap.set(k, { month, category: cat, sourceType: 'loss', amountPaisa: amtP });
        });
      }
    }

    if (!isConsolidated && recKey !== normalizedFilterDocKey) continue;

    ordersCount += safeNum(rec.ordersCount);
    salesRevenueP += toPaisa(rec.salesRevenue);
    discountTotalP += toPaisa(rec.discountTotal);
    deliveryChargeTotalP += toPaisa(rec.deliveryChargeTotal);
    salesCollectedP += toPaisa(rec.salesCollected);
    dueCreatedP += toPaisa(rec.dueCreated);
    orderPaymentsCollectedP += toPaisa(rec.orderPaymentsCollected);
    cogsP += toPaisa(rec.cogs);
    manualIncomeP += toPaisa(rec.manualIncome);
    preOrderOtherIncomeP += toPaisa(rec.preOrderOtherIncome);
    expensesTotalP += toPaisa(rec.expensesTotal);
    stockInPurchasesTotalP += toPaisa(rec.stockInPurchasesTotal);
    stockInUnits += safeNum(rec.stockInUnits);
    fixedAssetPurchasesTotalP += toPaisa(rec.fixedAssetPurchasesTotal);
    lossesTotalP += toPaisa(rec.lossesTotal);
    lossMakingOrdersCount += safeNum(rec.lossMakingOrdersCount);
    lossMakingOrdersAmountP += toPaisa(rec.lossMakingOrdersAmount);
    preOrderSupplierPaidP += toPaisa(rec.preOrderSupplierPaid);
    supplierPaymentsTotalP += toPaisa(rec.supplierPaymentsTotal);
    cashInflowP += toPaisa(rec.cashInflow);
    cashOutflowP += toPaisa(rec.cashOutflow);

    Object.entries(rec.expensesByCategory || {}).forEach(([cat, val]) => {
      const p = toPaisa(val);
      if (p !== 0) expCatPaisa.set(cat, (expCatPaisa.get(cat) || 0) + p);
    });

    Object.entries(rec.lossesByType || {}).forEach(([reason, val]) => {
      const p = toPaisa(val);
      if (p !== 0) lossTypePaisa.set(reason, (lossTypePaisa.get(reason) || 0) + p);
    });

    const dBucket = dailyMap.get(rec.date) || {
      salesP: 0,
      cogsP: 0,
      otherIncP: 0,
      expP: 0,
      lossP: 0,
    };
    dBucket.salesP += toPaisa(rec.salesRevenue);
    dBucket.cogsP += toPaisa(rec.cogs);
    dBucket.otherIncP += toPaisa(rec.manualIncome) + toPaisa(rec.preOrderOtherIncome);
    dBucket.expP += toPaisa(rec.expensesTotal);
    dBucket.lossP += toPaisa(rec.lossesTotal);
    dailyMap.set(rec.date, dBucket);
  }

  // Allocate shared pool to single brand when applicable
  let allocatedSharedExpensesP = 0;
  let allocatedSharedLossesP = 0;
  if (!isConsolidated && applySharedAllocationForBrand && allocTargets.includes(normalizedFilterDocKey)) {
    sharedPoolMap.forEach((pool) => {
      const sharedAmt = fromPaisa(pool.amountPaisa);
      const { weights } = resolveRuleWeightsForMonth({
        month: pool.month,
        category: pool.category,
        sellingBrandCodes: allocTargets,
        allocationSettings,
        monthBrandRevenue: monthRevByBrand[pool.month] || {},
        monthBrandCogs: monthCogsByBrand[pool.month] || {},
      });
      const { allocated } = allocateAmountByWeights(sharedAmt, allocTargets, weights);
      const brandPortionP = toPaisa(allocated[normalizedFilterDocKey] || 0);
      if (pool.sourceType === 'expense') {
        allocatedSharedExpensesP += brandPortionP;
      } else {
        allocatedSharedLossesP += brandPortionP;
      }
    });
  }

  const salesRevenue = fromPaisa(salesRevenueP);
  const cogs = fromPaisa(cogsP);
  const grossProfit = fromPaisa(salesRevenueP - cogsP);
  const grossMarginPct =
    salesRevenue > 0 ? Math.round((grossProfit / salesRevenue) * 1000) / 10 : 0;

  const manualIncome = fromPaisa(manualIncomeP);
  const preOrderOtherIncome = fromPaisa(preOrderOtherIncomeP);
  const totalIncome = fromPaisa(salesRevenueP + manualIncomeP + preOrderOtherIncomeP);

  const expensesTotal = fromPaisa(expensesTotalP);
  const lossesTotal = fromPaisa(lossesTotalP);
  const allocatedSharedExpenses = fromPaisa(allocatedSharedExpensesP);
  const allocatedSharedLosses = fromPaisa(allocatedSharedLossesP);

  const netProfitDirectOnly = fromPaisa(
    (salesRevenueP - cogsP) + manualIncomeP + preOrderOtherIncomeP - expensesTotalP - lossesTotalP
  );
  const netProfit = fromPaisa(
    toPaisa(netProfitDirectOnly) - allocatedSharedExpensesP - allocatedSharedLossesP
  );
  const netMarginPct =
    totalIncome > 0 ? Math.round((netProfit / totalIncome) * 1000) / 10 : 0;

  const expensesByCategory = Array.from(expCatPaisa.entries())
    .map(([category, p]) => ({ category, amount: fromPaisa(p) }))
    .filter((x) => x.amount !== 0)
    .sort((a, b) => b.amount - a.amount);

  const lossesByType = Array.from(lossTypePaisa.entries())
    .map(([type, p]) => ({ type, amount: fromPaisa(p) }))
    .filter((x) => x.amount !== 0)
    .sort((a, b) => b.amount - a.amount);

  const dailySeries = Array.from(dailyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, vals]) => {
      const sales = fromPaisa(vals.salesP);
      const expenses = fromPaisa(vals.expP);
      const losses = fromPaisa(vals.lossP);
      const gp = fromPaisa(vals.salesP - vals.cogsP);
      const np = fromPaisa(vals.salesP - vals.cogsP + vals.otherIncP - vals.expP - vals.lossP);
      return {
        date,
        label: formatDhakaDisplayDate(date).slice(0, 6),
        sales,
        expenses,
        losses,
        grossProfit: gp,
        netProfit: np,
      };
    });

  return {
    ordersCount,
    salesRevenue,
    discountTotal: fromPaisa(discountTotalP),
    deliveryChargeTotal: fromPaisa(deliveryChargeTotalP),
    salesCollected: fromPaisa(salesCollectedP),
    dueCreated: fromPaisa(dueCreatedP),
    orderPaymentsCollected: fromPaisa(orderPaymentsCollectedP),
    cogs,
    grossProfit,
    grossMarginPct,
    manualIncome,
    preOrderOtherIncome,
    totalIncome,
    expensesTotal,
    expensesByCategory,
    stockInPurchasesTotal: fromPaisa(stockInPurchasesTotalP),
    stockInUnits,
    fixedAssetPurchasesTotal: fromPaisa(fixedAssetPurchasesTotalP),
    lossesTotal,
    lossesByType,
    lossMakingOrdersCount,
    lossMakingOrdersAmount: fromPaisa(lossMakingOrdersAmountP),
    allocatedSharedExpenses,
    allocatedSharedLosses,
    netProfit,
    netProfitDirectOnly,
    netMarginPct,
    preOrderSupplierPaid: fromPaisa(preOrderSupplierPaidP),
    supplierPaymentsTotal: fromPaisa(supplierPaymentsTotalP),
    cashInflow: fromPaisa(cashInflowP),
    cashOutflow: fromPaisa(cashOutflowP),
    dailySeries,
  };
}

/**
 * Inventory Now ("as of now") — strictly purchase cost valuation.
 * Excludes archived and rejected/pending_review (non-approved) products.
 */
export function computeInventoryNowSummary(params: {
  products: Product[];
  brandFilter?: string;
  sellingBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
}): FinanceInventoryNowSummary {
  const { products = [], brandFilter = 'ALL', sellingBrands, companySettings } = params;
  const isConsolidated = !brandFilter || brandFilter === 'ALL';
  const targetDocKey = isConsolidated
    ? 'ALL'
    : toFinanceBrandDocKey(classifyAccountingBrand(brandFilter, sellingBrands, companySettings));
  const sellingList = getSellingSubBrands(sellingBrands, { includeInactive: true, companySettings });

  let totalQty = 0;
  let reservedQty = 0;
  let costValueP = 0;
  let sellingValueP = 0;
  let excludedArchivedCount = 0;
  let excludedPendingOrRejectedCount = 0;

  const catMap = new Map<
    string,
    { qty: number; reservedQty: number; costP: number; sellP: number }
  >();
  const brandMap = new Map<
    string,
    { code: string; label: string; qty: number; reservedQty: number; costP: number; sellP: number }
  >();

  for (const prod of products) {
    if (!prod) continue;
    const classified = classifyAccountingBrand(prod.subBrand, sellingBrands, companySettings);
    const prodDocKey = toFinanceBrandDocKey(classified);
    if (!isConsolidated && prodDocKey !== targetDocKey) continue;

    if (prod.archived) {
      excludedArchivedCount += 1;
      continue;
    }
    if (prod.status && prod.status !== 'approved') {
      excludedPendingOrRejectedCount += 1;
      continue;
    }

    let pQty = 0;
    let pRes = 0;
    let pCostP = 0;
    let pSellP = 0;

    const variants = Array.isArray(prod.variants) ? prod.variants : [];
    for (const v of variants) {
      if (!v || v.inactive) continue;
      const qty = Math.max(0, safeNum(v.stock));
      const res = Math.max(0, safeNum(v.reservedQty));
      const unitCost = Math.max(0, resolveVariantCostPrice(prod, v));
      const unitSell = Math.max(0, resolveVariantSellingPrice(prod, v));
      pQty += qty;
      pRes += res;
      pCostP += Math.round(qty * toPaisa(unitCost));
      pSellP += Math.round(qty * toPaisa(unitSell));
    }

    totalQty += pQty;
    reservedQty += pRes;
    costValueP += pCostP;
    sellingValueP += pSellP;

    const catName = (prod.category || 'Uncategorized').trim() || 'Uncategorized';
    const cPrev = catMap.get(catName) || { qty: 0, reservedQty: 0, costP: 0, sellP: 0 };
    cPrev.qty += pQty;
    cPrev.reservedQty += pRes;
    cPrev.costP += pCostP;
    cPrev.sellP += pSellP;
    catMap.set(catName, cPrev);

    const sbObj = sellingList.find((s) => s.shortCode === prodDocKey);
    const brandLabel = sbObj
      ? `${sbObj.name} (${sbObj.shortCode})`
      : prodDocKey === FINANCE_DAILY_SHARED_KEY
      ? 'Shared / HQ'
      : 'Unassigned / Legacy';
    const bPrev = brandMap.get(prodDocKey) || {
      code: prodDocKey,
      label: brandLabel,
      qty: 0,
      reservedQty: 0,
      costP: 0,
      sellP: 0,
    };
    bPrev.qty += pQty;
    bPrev.reservedQty += pRes;
    bPrev.costP += pCostP;
    bPrev.sellP += pSellP;
    brandMap.set(prodDocKey, bPrev);
  }

  const totalCostValue = fromPaisa(costValueP);
  const totalSellingValue = fromPaisa(sellingValueP);
  const expectedMarginAmount = fromPaisa(sellingValueP - costValueP);
  const expectedMarginPct =
    totalSellingValue > 0
      ? Math.round((expectedMarginAmount / totalSellingValue) * 1000) / 10
      : 0;

  const byCategory = Array.from(catMap.entries())
    .map(([category, v]) => ({
      category,
      qty: v.qty,
      reservedQty: v.reservedQty,
      costValue: fromPaisa(v.costP),
      sellingValue: fromPaisa(v.sellP),
    }))
    .sort((a, b) => b.costValue - a.costValue);

  const byBrand = Array.from(brandMap.values())
    .map((v) => ({
      code: v.code,
      label: v.label,
      qty: v.qty,
      reservedQty: v.reservedQty,
      costValue: fromPaisa(v.costP),
      sellingValue: fromPaisa(v.sellP),
    }))
    .sort((a, b) => b.costValue - a.costValue);

  return {
    totalQty,
    reservedQty,
    availableQty: Math.max(0, totalQty - reservedQty),
    totalCostValue,
    totalSellingValue,
    expectedMarginAmount,
    expectedMarginPct,
    excludedArchivedCount,
    excludedPendingOrRejectedCount,
    byCategory,
    byBrand,
  };
}

/**
 * Pre-Order Sourcing ("as of now" + supplier payments in selected period).
 */
export function computePreOrderSourcingSummary(params: {
  preOrders: PreOrder[];
  poPostings: AccountingPosting[];
  supplierPayments: PreOrderSupplierPayment[];
  startMs: number;
  endMs: number;
  brandFilter?: string;
  sellingBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
}): FinancePreOrderSourcingSummary {
  const {
    preOrders = [],
    poPostings = [],
    supplierPayments = [],
    startMs,
    endMs,
    brandFilter = 'ALL',
    sellingBrands,
    companySettings,
  } = params;

  const isConsolidated = !brandFilter || brandFilter === 'ALL';
  const targetDocKey = isConsolidated
    ? 'ALL'
    : toFinanceBrandDocKey(classifyAccountingBrand(brandFilter, sellingBrands, companySettings));

  const poMap = new Map<string, PreOrder>();
  preOrders.forEach((po) => {
    if (po?.id) poMap.set(po.id, po);
  });

  const matchesBrand = (rawSb?: string | null) => {
    if (isConsolidated) return true;
    const key = toFinanceBrandDocKey(classifyAccountingBrand(rawSb, sellingBrands, companySettings));
    return key === targetDocKey;
  };

  let openPreOrdersCount = 0;
  let qtyStillToArrive = 0;
  let customerDueOnPreOrdersP = 0;
  const openPoIds = new Set<string>();
  const arrivals: FinancePreOrderSourcingSummary['nextExpectedArrivals'] = [];

  for (const po of preOrders) {
    if (!po || !matchesBrand(po.subBrand)) continue;
    const isClosed = po.status === 'Delivered' || po.status === 'Cancelled' || po.status === 'Refunded';
    if (!isClosed) {
      openPreOrdersCount += 1;
      openPoIds.add(po.id);
      customerDueOnPreOrdersP += Math.max(0, toPaisa(po.dueAmount));

      let remQty = 0;
      if (Array.isArray(po.items) && po.items.length > 0) {
        for (const it of po.items) {
          const ordered = Math.max(0, safeNum(it.qty));
          const rec = Math.max(0, safeNum(it.receivedQty));
          const dmg = Math.max(0, safeNum(it.damagedQty));
          remQty += Math.max(0, ordered - rec - dmg);
        }
      } else {
        const ordered = Math.max(0, safeNum(po.totalQty ?? po.qty));
        const rec = Math.max(0, safeNum(po.stockReceivedQty));
        const dmg = Math.max(0, safeNum(po.damagedQty));
        remQty = Math.max(0, ordered - rec - dmg);
      }
      qtyStillToArrive += remQty;

      arrivals.push({
        id: po.id,
        preOrderNumber: po.preOrderNumber || po.id,
        customerName: po.customerName || 'Customer',
        subBrand: po.subBrand || '',
        estimatedDeliveryDate: po.estimatedDeliveryDate || '',
        remainingQty: remQty,
        status: po.status,
        advancePaid: safeNum(po.advancePaid),
        dueAmount: Math.max(0, safeNum(po.dueAmount)),
      });
    } else if (po.status === 'Delivered') {
      customerDueOnPreOrdersP += Math.max(0, toPaisa(po.dueAmount));
    }
  }

  arrivals.sort((a, b) => {
    const ad = a.estimatedDeliveryDate || '9999-12-31';
    const bd = b.estimatedDeliveryDate || '9999-12-31';
    return ad.localeCompare(bd);
  });

  // Goods in transit & Customer advances held from accountingPostings (exact match with AccountingOverview)
  let inTransitP = 0;
  let advancesHeldP = 0;
  for (const pst of poPostings) {
    if (!pst) continue;
    const sb = pst.subBrand || poMap.get(pst.preOrderId)?.subBrand || '';
    if (!matchesBrand(sb)) continue;
    inTransitP += toPaisa(pst.inventoryInTransitDelta);
    advancesHeldP += toPaisa(pst.customerAdvanceDelta);
  }

  let supplierPaidInPeriodP = 0;
  let supplierPaidForOpenOrdersP = 0;

  for (const sp of supplierPayments) {
    if (!sp) continue;
    const sign = sp.type === 'reversal' ? -1 : 1;
    const ts = resolveRecordTimestamp(sp.date, sp.createdAt);
    const inPeriod = ts >= startMs && ts <= endMs;
    const spSubBrand = (sp as any).subBrand || '';

    if (Array.isArray(sp.allocations) && sp.allocations.length > 0) {
      for (const alloc of sp.allocations) {
        const po = poMap.get(alloc.preOrderId);
        const sb = po?.subBrand || spSubBrand;
        if (!matchesBrand(sb)) continue;
        const amtP = toPaisa(alloc.amountBdt) * sign;
        if (inPeriod) supplierPaidInPeriodP += amtP;
        if (openPoIds.has(alloc.preOrderId)) supplierPaidForOpenOrdersP += amtP;
      }
    } else {
      const po = sp.preOrderId ? poMap.get(sp.preOrderId) : undefined;
      const sb = po?.subBrand || spSubBrand;
      if (!matchesBrand(sb)) continue;
      const amtP = toPaisa(sp.amountBdt) * sign;
      if (inPeriod) supplierPaidInPeriodP += amtP;
      if (sp.preOrderId && openPoIds.has(sp.preOrderId)) supplierPaidForOpenOrdersP += amtP;
    }
  }

  const goodsInTransitValue = Math.abs(fromPaisa(inTransitP)) < 0.01 ? 0 : Math.max(0, fromPaisa(inTransitP));
  const customerAdvancesHeld = Math.abs(fromPaisa(advancesHeldP)) < 0.01 ? 0 : Math.max(0, fromPaisa(advancesHeldP));

  return {
    supplierPaidInPeriod: fromPaisa(supplierPaidInPeriodP),
    supplierPaidForOpenOrders: Math.max(0, fromPaisa(supplierPaidForOpenOrdersP)),
    goodsInTransitValue,
    openPreOrdersCount,
    qtyStillToArrive,
    customerAdvancesHeld,
    customerDueOnPreOrders: fromPaisa(customerDueOnPreOrdersP),
    nextExpectedArrivals: arrivals.slice(0, 12),
  };
}

/**
 * Cash Position ("as of now") matching AccountingOverview baseline formulas strictly.
 */
export function computeCashPositionSummary(params: {
  baseline: AccountingBaselineSettings;
  cashTxns: CashTransaction[];
  investments: InvestmentEntry[];
  expenses: Expense[];
  purchases: CompanyPurchase[];
  orders: Order[];
  preOrders: PreOrder[];
  poPostings: AccountingPosting[];
  paymentPlatforms: PaymentPlatformLedger[];
  otherReceivables: OtherReceivable[];
  suppliers: Supplier[];
  brandFilter?: string;
  sellingBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
  referenceNow?: Date;
}): FinanceCashPositionSummary {
  const {
    baseline,
    cashTxns,
    investments,
    expenses,
    purchases,
    orders,
    preOrders,
    poPostings,
    paymentPlatforms,
    otherReceivables,
    suppliers,
    brandFilter = 'ALL',
    sellingBrands,
    companySettings,
    referenceNow,
  } = params;

  const baseOverview = computeConsolidatedOverviewBaseline({
    baseline,
    cashTxns,
    investments,
    expenses,
    purchases,
    orders,
    poPostings,
    referenceNow,
  });

  const isConsolidated = !brandFilter || brandFilter === 'ALL';
  const targetDocKey = isConsolidated
    ? 'ALL'
    : toFinanceBrandDocKey(classifyAccountingBrand(brandFilter, sellingBrands, companySettings));
  const matchesBrand = (rawSb?: string | null) => {
    if (isConsolidated) return true;
    const key = toFinanceBrandDocKey(classifyAccountingBrand(rawSb, sellingBrands, companySettings));
    return key === targetDocKey;
  };

  const accounts = (paymentPlatforms || [])
    .filter((p) => p && matchesBrand(p.subBrand))
    .map((p) => ({
      id: p.id,
      platform: p.platform || 'Account',
      accountNo: p.accountNo || '',
      subBrand: p.subBrand || '',
      currentBalance: safeNum(p.currentBalance),
      pendingSettlement: safeNum(p.pendingSettlement),
    }));

  const paymentAccountsTotal = fromPaisa(
    accounts.reduce((s, a) => s + toPaisa(a.currentBalance), 0)
  );
  const paymentAccountsPendingTotal = fromPaisa(
    accounts.reduce((s, a) => s + toPaisa(a.pendingSettlement), 0)
  );

  const customerOrderReceivables = fromPaisa(
    (orders || [])
      .filter((o) => o && o.status !== 'Returned/Cancelled' && matchesBrand(o.subBrand))
      .reduce((s, o) => s + Math.max(0, toPaisa(o.amountDue)), 0)
  );

  const customerPreOrderReceivables = fromPaisa(
    (preOrders || [])
      .filter(
        (po) =>
          po &&
          po.status !== 'Cancelled' &&
          po.status !== 'Refunded' &&
          matchesBrand(po.subBrand)
      )
      .reduce((s, po) => s + Math.max(0, toPaisa(po.dueAmount)), 0)
  );

  const otherReceivablesPending = fromPaisa(
    (otherReceivables || [])
      .filter(
        (r) =>
          r &&
          r.status !== 'Recovered' &&
          r.status !== 'Written Off' &&
          matchesBrand(r.subBrand)
      )
      .reduce((s, r) => s + Math.max(0, toPaisa(r.amount) - toPaisa(r.recoveredAmount)), 0)
  );

  const supplierPayables = fromPaisa(
    (suppliers || [])
      .filter((s) => s && (isConsolidated || matchesBrand(s.subBrand)))
      .reduce((sum, s) => sum + Math.max(0, toPaisa(s.outstandingDue)), 0)
  );

  return {
    totalCashInHand: baseOverview.totalCashInHand,
    customerAdvancesLiability: baseOverview.preOrderSummary.customerAdvancesLiability,
    ownCashInHand: baseOverview.ownCashInHand,
    totalInvestment: baseOverview.totalInvestment,
    paymentAccounts: accounts,
    paymentAccountsTotal,
    paymentAccountsPendingTotal,
    customerOrderReceivables,
    customerPreOrderReceivables,
    otherReceivablesPending,
    totalCustomerReceivables: fromPaisa(
      toPaisa(customerOrderReceivables) +
        toPaisa(customerPreOrderReceivables) +
        toPaisa(otherReceivablesPending)
    ),
    supplierPayables,
    preOrderSupplierOpenBalance: 0,
    totalSupplierPayables: supplierPayables,
    baselineCutoffDate: baseline.cutoffDate,
  };
}

/**
 * Super Admin Verification Engine:
 * Recomputes current month's key metrics from raw Firestore records and compares against
 * both displayed `financeDaily` summaries AND `Reports` (`computePerBrandAccountingReport`)
 * + `AccountingOverview` (`computeConsolidatedOverviewBaseline`), plus Cash Identity Check.
 */
export function verifyMonthMetricsAgainstRawAndReports(params: {
  monthStartIso: string;
  monthEndIso: string;
  displayedSummaries: FinanceDailyRecord[];
  orders: Order[];
  preOrders: PreOrder[];
  products: Product[];
  expenses: Expense[];
  incomes: Income[];
  stockLogs: StockLog[];
  companyPurchases: CompanyPurchase[];
  companyLosses: CompanyLoss[];
  supplierPayments: Array<any>;
  preOrderSupplierPayments: PreOrderSupplierPayment[];
  poPostings: AccountingPosting[];
  cashTransactions: CashTransaction[];
  investments: InvestmentEntry[];
  baseline: AccountingBaselineSettings;
  sellingBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
  allocationSettings?: AccountingAllocationSettings | null;
  cashPositionActual: FinanceCashPositionSummary;
  openingSnapshot?: FinanceCashSnapshot | null;
  periodStartIso?: string;
  periodEndIso?: string;
  periodInflows?: number;
  periodOutflows?: number;
}): FinanceVerificationResult {
  const {
    monthStartIso,
    monthEndIso,
    displayedSummaries,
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
    cashPositionActual,
    openingSnapshot,
    periodInflows = 0,
    periodOutflows = 0,
  } = params;

  const summaryRollup = rollupFinanceDailyPeriod({
    records: displayedSummaries,
    startIso: monthStartIso,
    endIso: monthEndIso,
    brandFilter: 'ALL',
    sellingBrands,
    companySettings,
    allocationSettings,
  });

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
  });

  const rawRollup = rollupFinanceDailyPeriod({
    records: Array.from(rawDailyMap.values()),
    startIso: monthStartIso,
    endIso: monthEndIso,
    brandFilter: 'ALL',
    sellingBrands,
    companySettings,
    allocationSettings,
  });

  const reportsRef = computePerBrandAccountingReport({
    orders,
    preOrders,
    products,
    expenses,
    incomes,
    purchases: companyPurchases,
    losses: companyLosses,
    investments,
    poPostings,
    sellingBrands,
    companySettings,
    allocationSettings,
    startMs: getDhakaDayStartMs(monthStartIso),
    endMs: getDhakaDayEndMs(monthEndIso),
  });

  const overviewBase = computeConsolidatedOverviewBaseline({
    baseline,
    cashTxns: cashTransactions,
    investments,
    expenses,
    purchases: companyPurchases,
    orders,
    poPostings,
  });

  const makeRow = (
    metric: string,
    summaryValue: number,
    rawValue: number,
    referenceValue?: number,
    referenceLabel?: string
  ): FinanceVerifyRow => {
    const diffVsRaw = fromPaisa(toPaisa(summaryValue) - toPaisa(rawValue));
    const diffVsRef =
      referenceValue !== undefined
        ? fromPaisa(toPaisa(summaryValue) - toPaisa(referenceValue))
        : undefined;
    const rawOk = Math.abs(diffVsRaw) < 0.05;
    const refOk = diffVsRef === undefined || Math.abs(diffVsRef) < 0.05;
    return {
      metric,
      summaryValue,
      rawValue,
      referenceValue,
      referenceLabel,
      diffVsRaw,
      diffVsRef,
      status: rawOk && refOk ? 'OK' : 'MISMATCH',
    };
  };

  const rows: FinanceVerifyRow[] = [
    makeRow('Sales Revenue', summaryRollup.salesRevenue, rawRollup.salesRevenue, reportsRef.consolidated.salesRevenue, 'Reports'),
    makeRow('Cost of Goods Sold (COGS)', summaryRollup.cogs, rawRollup.cogs, reportsRef.consolidated.cogs, 'Reports'),
    makeRow('Gross Profit (Sales - COGS)', summaryRollup.grossProfit, rawRollup.grossProfit),
    makeRow('Operating Expenses', summaryRollup.expensesTotal, rawRollup.expensesTotal, reportsRef.consolidated.totalExpenses, 'Reports'),
    makeRow('Inventory Stock-In Purchases', summaryRollup.stockInPurchasesTotal, rawRollup.stockInPurchasesTotal),
    makeRow('Company Losses', summaryRollup.lossesTotal, rawRollup.lossesTotal, reportsRef.consolidated.totalLosses, 'Reports'),
    makeRow('Net Operating Profit', summaryRollup.netProfit, rawRollup.netProfit, reportsRef.consolidated.netProfit, 'Reports'),
  ];

  const cashDiff = fromPaisa(
    toPaisa(cashPositionActual.totalCashInHand) - toPaisa(overviewBase.totalCashInHand)
  );
  const overviewCashMatch = {
    financeSummaryCash: cashPositionActual.totalCashInHand,
    overviewCash: overviewBase.totalCashInHand,
    diff: cashDiff,
    status: Math.abs(cashDiff) < 0.05 ? ('OK' as const) : ('MISMATCH' as const),
  };

  // Cash Identity Check: Opening + Inflows - Outflows = Closing
  // Available when an opening snapshot exists OR period starts on/before baseline cutoffDate
  let cashIdentity: FinanceVerificationResult['cashIdentity'];
  if (openingSnapshot) {
    const expectedClosing = fromPaisa(
      toPaisa(openingSnapshot.openingCash) + toPaisa(periodInflows) - toPaisa(periodOutflows)
    );
    const idDiff = fromPaisa(toPaisa(expectedClosing) - toPaisa(cashPositionActual.totalCashInHand));
    cashIdentity = {
      available: true,
      openingLabel: `Opening Snapshot (${openingSnapshot.date})`,
      openingCash: openingSnapshot.openingCash,
      inflows: periodInflows,
      outflows: periodOutflows,
      expectedClosing,
      actualClosing: cashPositionActual.totalCashInHand,
      diff: idDiff,
      status: Math.abs(idDiff) < 0.05 ? 'OK' : 'MISMATCH',
    };
  } else {
    cashIdentity = {
      available: false,
      reason:
        'Not available — daily opening cash snapshot has not yet been recorded for the start of this period.',
    };
  }

  return {
    monthLabel: getDhakaMonthPrefix(getDhakaDayStartMs(monthStartIso)),
    startIso: monthStartIso,
    endIso: monthEndIso,
    checkedAt: Date.now(),
    allOk: rows.every((r) => r.status === 'OK') && overviewCashMatch.status === 'OK',
    rows,
    overviewCashMatch,
    cashIdentity,
  };
}
