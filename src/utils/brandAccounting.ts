import type {
  AccountingAllocationSettings,
  AccountingBaselineSettings,
  AccountingBulkTagCollection,
  AccountingPosting,
  AllocatedCostBreakdownItem,
  AllocationBasis,
  BrandPnLRow,
  CashTransaction,
  CompanyLoss,
  CompanyPurchase,
  CompanySettings,
  Expense,
  ImportShippingCost,
  Income,
  InvestmentEntry,
  MonthlyAllocationSnapshot,
  Order,
  OtherReceivable,
  PaymentPlatformLedger,
  PreOrder,
  Product,
  SharedAllocationRule,
  SubBrand,
} from '../types';
import {
  formatBrandBadgeMeta,
  getSellingSubBrands,
  isLegacySatCode,
  isSharedAccountingTag,
  normalizeSubBrandCode,
  SHARED_ACCOUNTING_TAG,
} from './subBrands';
import {
  getDhakaDayEndMs,
  getDhakaDayStartMs,
  getDhakaIsoDate,
  getDhakaMonthPrefix,
} from './dhakaDate';
import {
  computeProductInventoryValue,
  resolveVariantByOrderItem,
  resolveVariantCostPrice,
} from './productVariants';
import { summarizePreOrderAccounting } from '../preOrders/accounting';

export const UNASSIGNED_LEGACY_TAG = '__UNASSIGNED_LEGACY__';

const toPaisa = (n: number | undefined | null): number => {
  const num = Number(n) || 0;
  return Number.isFinite(num) ? Math.round(num * 100) : 0;
};
const fromPaisa = (p: number): number => Math.round(p) / 100;

export function getAccountingDefaultBrand(
  globalBrandFilter?: string | null,
  sellingBrands?: SubBrand[] | null,
  companySettings?: CompanySettings | null
): string {
  const active = getSellingSubBrands(sellingBrands, {
    includeInactive: false,
    companySettings,
  });
  const normFilter = normalizeSubBrandCode(globalBrandFilter);
  if (
    normFilter &&
    normFilter !== 'ALL' &&
    !isLegacySatCode(normFilter) &&
    !isSharedAccountingTag(normFilter) &&
    active.some((sb) => sb.shortCode === normFilter)
  ) {
    return normFilter;
  }
  return SHARED_ACCOUNTING_TAG;
}

/**
 * Classifies any accounting record's `subBrand` field into:
 * - `SHARED_ACCOUNTING_TAG` ('parent/shared') for parent overhead/shared
 * - Active/known selling brand shortCode (e.g. 'GZ', 'RTX', custom brand)
 * - `UNASSIGNED_LEGACY_TAG` ('__UNASSIGNED_LEGACY__') for blank, 'SAT', or unknown tags
 */
export function classifyAccountingBrand(
  rawSubBrand?: string | null,
  sellingBrands?: SubBrand[] | null,
  companySettings?: CompanySettings | null
): string {
  const raw = (rawSubBrand || '').trim();
  if (!raw) return UNASSIGNED_LEGACY_TAG;
  if (isSharedAccountingTag(raw)) return SHARED_ACCOUNTING_TAG;
  if (isLegacySatCode(raw)) return UNASSIGNED_LEGACY_TAG;

  const norm = normalizeSubBrandCode(raw);
  if (!norm) return UNASSIGNED_LEGACY_TAG;

  const selling = getSellingSubBrands(sellingBrands, {
    includeInactive: true,
    companySettings,
  });
  const matched = selling.find(
    (sb) =>
      sb.shortCode.toUpperCase() === norm ||
      sb.id.toUpperCase() === norm ||
      sb.name.toUpperCase() === norm
  );
  if (matched) return matched.shortCode;
  if (norm === 'GADGETZU' && selling.some((sb) => sb.shortCode === 'GZ')) return 'GZ';
  if (norm === 'RTXGADGET' && selling.some((sb) => sb.shortCode === 'RTX')) return 'RTX';

  return UNASSIGNED_LEGACY_TAG;
}

export function isRecordUnassignedLegacy(
  rawSubBrand?: string | null,
  sellingBrands?: SubBrand[] | null,
  companySettings?: CompanySettings | null
): boolean {
  return classifyAccountingBrand(rawSubBrand, sellingBrands, companySettings) === UNASSIGNED_LEGACY_TAG;
}

export function resolveRecordTimestamp(
  dateStr?: string | null,
  fallbackTs?: number | null
): number {
  if (dateStr && /^\d{4}-\d{2}-\d{2}/.test(dateStr.trim())) {
    return getDhakaDayStartMs(dateStr.trim().slice(0, 10));
  }
  if (typeof fallbackTs === 'number' && Number.isFinite(fallbackTs) && fallbackTs > 0) {
    return fallbackTs;
  }
  return 0;
}

export function resolveRecordMonthKey(
  dateStr?: string | null,
  fallbackTs?: number | null
): string {
  if (dateStr && /^\d{4}-\d{2}/.test(dateStr.trim())) {
    return dateStr.trim().slice(0, 7);
  }
  if (typeof fallbackTs === 'number' && Number.isFinite(fallbackTs) && fallbackTs > 0) {
    return getDhakaMonthPrefix(fallbackTs);
  }
  return getDhakaMonthPrefix(Date.now());
}

export function resolveOrderLineUnitCost(
  item: Order['items'][number],
  productMap: Map<string, Product>
): number {
  const explicitCost = Number(item?.costPrice);
  if (Number.isFinite(explicitCost) && explicitCost > 0) {
    return explicitCost;
  }
  const prod = item?.productId ? productMap.get(item.productId) : undefined;
  if (prod) {
    const variant = resolveVariantByOrderItem(prod, item.variantId);
    const resolved = resolveVariantCostPrice(prod, variant);
    if (resolved > 0) return resolved;
    const legacyPurchase = Number((prod as any).purchasePrice);
    if (Number.isFinite(legacyPurchase) && legacyPurchase > 0) return legacyPurchase;
  }
  return 0;
}

/**
 * Exact largest-remainder (Hamilton) allocation in integer paisa.
 * Ensures `sum(allocated) === totalAmount` to ৳0.00 whenever `brandCodes.length > 0`.
 * Falls back to equal split across `brandCodes` if total weight <= 0.
 */
export function allocateAmountByWeights(
  totalAmount: number,
  brandCodes: string[],
  rawWeights: Record<string, number>
): { allocated: Record<string, number>; sharesPct: Record<string, number>; usedFallbackEqual: boolean } {
  const allocated: Record<string, number> = {};
  const sharesPct: Record<string, number> = {};
  if (brandCodes.length === 0) {
    return { allocated, sharesPct, usedFallbackEqual: false };
  }

  const totalPaisa = toPaisa(totalAmount);
  const weights: number[] = brandCodes.map((code) => Math.max(0, Number(rawWeights[code]) || 0));
  let sumWeight = weights.reduce((s, w) => s + w, 0);
  let usedFallbackEqual = false;

  if (sumWeight <= 0) {
    usedFallbackEqual = true;
    for (let i = 0; i < brandCodes.length; i++) weights[i] = 1;
    sumWeight = brandCodes.length;
  }

  if (totalPaisa === 0) {
    brandCodes.forEach((code, idx) => {
      allocated[code] = 0;
      sharesPct[code] = Math.round(((weights[idx] / sumWeight) * 100) * 100) / 100;
    });
    return { allocated, sharesPct, usedFallbackEqual };
  }

  const sign = totalPaisa < 0 ? -1 : 1;
  const absPaisa = Math.abs(totalPaisa);

  const exactParts = brandCodes.map((code, idx) => {
    const ratio = weights[idx] / sumWeight;
    const exact = absPaisa * ratio;
    const floorVal = Math.floor(exact);
    return {
      code,
      idx,
      ratio,
      floorVal,
      remainder: exact - floorVal,
    };
  });

  let remaining = absPaisa - exactParts.reduce((s, p) => s + p.floorVal, 0);
  const byRemainder = [...exactParts].sort((a, b) =>
    b.remainder !== a.remainder ? b.remainder - a.remainder : a.idx - b.idx
  );
  for (let i = 0; i < remaining; i++) {
    byRemainder[i % byRemainder.length].floorVal += 1;
  }

  for (const part of exactParts) {
    allocated[part.code] = fromPaisa(sign * part.floorVal);
    sharesPct[part.code] = Math.round(part.ratio * 10000) / 100;
  }

  return { allocated, sharesPct, usedFallbackEqual };
}

export function resolveRuleWeightsForMonth(params: {
  month: string;
  category: string;
  sellingBrandCodes: string[];
  allocationSettings?: AccountingAllocationSettings | null;
  monthBrandRevenue: Record<string, number>;
  monthBrandCogs: Record<string, number>;
}): {
  basis: AllocationBasis;
  weights: Record<string, number>;
  fromSnapshot: boolean;
} {
  const {
    month,
    category,
    sellingBrandCodes,
    allocationSettings,
    monthBrandRevenue,
    monthBrandCogs,
  } = params;

  const snapshot = allocationSettings?.monthlySnapshots?.[month];
  if (snapshot?.locked) {
    const frozenForCat =
      snapshot.frozenSharesByRuleKey?.[category] ||
      snapshot.frozenSharesByRuleKey?.['__DEFAULT__'];
    const snapRule =
      snapshot.categoryRules?.[category] ||
      snapshot.defaultRule ||
      allocationSettings?.defaultRule ||
      { basis: 'revenue' as AllocationBasis };

    if (frozenForCat) {
      const weights: Record<string, number> = {};
      sellingBrandCodes.forEach((code) => {
        weights[code] = Math.max(0, Number(frozenForCat[code]) || 0);
      });
      return { basis: snapRule.basis, weights, fromSnapshot: true };
    }

    const weights = extractWeightsFromRule(snapRule, sellingBrandCodes, monthBrandRevenue, monthBrandCogs);
    return { basis: snapRule.basis, weights, fromSnapshot: true };
  }

  const rule: SharedAllocationRule =
    allocationSettings?.categoryRules?.[category] ||
    allocationSettings?.defaultRule ||
    { basis: 'revenue' };

  const weights = extractWeightsFromRule(rule, sellingBrandCodes, monthBrandRevenue, monthBrandCogs);
  return { basis: rule.basis, weights, fromSnapshot: false };
}

function extractWeightsFromRule(
  rule: SharedAllocationRule,
  brandCodes: string[],
  revenueMap: Record<string, number>,
  cogsMap: Record<string, number>
): Record<string, number> {
  const weights: Record<string, number> = {};
  for (const code of brandCodes) {
    if (rule.basis === 'revenue') {
      weights[code] = Math.max(0, Number(revenueMap[code]) || 0);
    } else if (rule.basis === 'cogs') {
      weights[code] = Math.max(0, Number(cogsMap[code]) || 0);
    } else if (rule.basis === 'custom') {
      weights[code] = Math.max(0, Number(rule.customPercentages?.[code]) || 0);
    } else {
      weights[code] = 1;
    }
  }
  return weights;
}

/**
 * Computes & freezes exact share weights for a historical YYYY-MM month so future rule edits
 * or new revenue never retroactively change locked monthly P&L numbers.
 */
export function buildMonthlyAllocationSnapshot(params: {
  month: string; // YYYY-MM
  settings: AccountingAllocationSettings;
  orders: Order[];
  products: Product[];
  sellingBrands: SubBrand[];
  companySettings?: CompanySettings | null;
  categoriesToFreeze?: string[];
  frozenBy?: string;
}): MonthlyAllocationSnapshot {
  const { month, settings, orders, products, sellingBrands, companySettings, categoriesToFreeze = [], frozenBy } = params;
  const sellingCodes = getSellingSubBrands(sellingBrands, {
    includeInactive: false,
    companySettings,
  }).map((b) => b.shortCode);

  const productMap = new Map<string, Product>();
  products.forEach((p) => productMap.set(p.id, p));

  const monthRev: Record<string, number> = {};
  const monthCogs: Record<string, number> = {};
  sellingCodes.forEach((c) => {
    monthRev[c] = 0;
    monthCogs[c] = 0;
  });

  for (const o of orders || []) {
    if (!o || o.status === 'Returned/Cancelled') continue;
    if (getDhakaMonthPrefix(o.createdAt) !== month) continue;
    const brand = classifyAccountingBrand(o.subBrand, sellingBrands, companySettings);
    if (!sellingCodes.includes(brand)) continue;
    monthRev[brand] += Number(o.totalAmount) || 0;
    const cogs = (o.items || []).reduce(
      (s, it) => s + resolveOrderLineUnitCost(it, productMap) * (Number(it.qty) || 1),
      0
    );
    monthCogs[brand] += cogs;
  }

  const frozenSharesByRuleKey: Record<string, Record<string, number>> = {};
  const allKeys = new Set<string>([
    '__DEFAULT__',
    ...Object.keys(settings.categoryRules || {}),
    ...categoriesToFreeze,
  ]);

  for (const key of allKeys) {
    const rule =
      key === '__DEFAULT__'
        ? settings.defaultRule
        : settings.categoryRules?.[key] || settings.defaultRule;
    const rawWeights = extractWeightsFromRule(rule, sellingCodes, monthRev, monthCogs);
    const { sharesPct } = allocateAmountByWeights(100, sellingCodes, rawWeights);
    frozenSharesByRuleKey[key] = sharesPct;
  }

  return {
    month,
    locked: true,
    frozenAt: Date.now(),
    frozenBy: frozenBy || 'Super Admin',
    defaultRule: {
      basis: settings.defaultRule.basis,
      ...(settings.defaultRule.customPercentages
        ? { customPercentages: { ...settings.defaultRule.customPercentages } }
        : {}),
    },
    categoryRules: { ...(settings.categoryRules || {}) },
    frozenSharesByRuleKey,
  };
}

export interface ConsolidatedOverviewBaseline {
  totalCashInHand: number;
  ownCashInHand: number;
  totalInvestment: number;
  effectiveBaselineInvestment: number;
  todayExpenses: number;
  monthExpenses: number;
  todayGrossProfit: number;
  todayNetProfit: number;
  monthGrossProfit: number;
  monthNetProfit: number;
  dueCashCollectedPostCutoff: number;
  dueCashCollectedToday: number;
  dueCashCollectedThisMonth: number;
  newOrdersCashIncome: number;
  cashInPostCutoff: number;
  cashOutPostCutoff: number;
  cashExpensesPostCutoff: number;
  cashPurchasesPostCutoff: number;
  preOrderSummary: ReturnType<typeof summarizePreOrderAccounting>;
}

export const LEGACY_UNMIGRATED_BASELINE_INVESTMENT = 39550;

/**
 * Resolves the effective baseline investment safely:
 * - Once baselineInvestmentMigrated is true OR investments ledger already has entries,
 *   the legacy 39,550 falsy fallback is permanently disabled so setting baselineInvestment = 0
 *   never double-counts capital after migrating into the investments ledger.
 * - Before migration (0 ledger entries and not migrated), preserves the existing fallback behavior.
 */
export function resolveEffectiveBaselineInvestment(
  baseline?: Partial<AccountingBaselineSettings> | null,
  investments?: Array<InvestmentEntry> | null
): number {
  const hasMigratedOrLedgerEntries =
    Boolean(baseline?.baselineInvestmentMigrated) || (investments?.length || 0) > 0;
  const raw = Number(baseline?.baselineInvestment);
  if (hasMigratedOrLedgerEntries) {
    return Number.isFinite(raw) ? raw : 0;
  }
  return Number.isFinite(raw) && raw > 0 ? raw : LEGACY_UNMIGRATED_BASELINE_INVESTMENT;
}

/**
 * Exact replica of the original consolidated Overview formulas so every single consolidated KPI
 * and Cash Reconciliation number stays bit-for-bit identical before and after Part 2.
 */
export function computeConsolidatedOverviewBaseline(params: {
  baseline: AccountingBaselineSettings;
  cashTxns: CashTransaction[];
  investments: InvestmentEntry[];
  expenses: Expense[];
  purchases: CompanyPurchase[];
  orders: Order[];
  poPostings: AccountingPosting[];
  referenceNow?: Date;
}): ConsolidatedOverviewBaseline {
  const {
    baseline,
    cashTxns,
    investments,
    expenses,
    purchases,
    orders,
    poPostings,
    referenceNow = new Date(),
  } = params;

  const cutoffTimestamp = baseline?.cutoffTimestamp || 0;
  const preOrderSummary = summarizePreOrderAccounting(poPostings, cutoffTimestamp, referenceNow);

  const postCutoffCashTxns = (cashTxns || []).filter((t) => (t.timestamp || 0) >= cutoffTimestamp);
  const postCutoffInvestments = (investments || []).filter((i) => (i.createdAt || 0) >= cutoffTimestamp);
  const postCutoffExpenses = (expenses || []).filter((e) => (e.createdAt || 0) >= cutoffTimestamp);
  const postCutoffPurchases = (purchases || []).filter((p) => (p.createdAt || 0) >= cutoffTimestamp);
  const postCutoffOrders = (orders || []).filter((o) => (o.createdAt || 0) >= cutoffTimestamp);

  const todayDateString = getDhakaIsoDate(referenceNow);
  const currentMonthPrefix = getDhakaMonthPrefix(referenceNow);

  const isToday = (timestampOrDateStr?: number | string) => {
    if (!timestampOrDateStr) return false;
    if (typeof timestampOrDateStr === 'string') {
      return timestampOrDateStr.startsWith(todayDateString);
    }
    return getDhakaIsoDate(timestampOrDateStr) === todayDateString;
  };

  const isCurrentMonth = (timestampOrDateStr?: number | string) => {
    if (!timestampOrDateStr) return false;
    if (typeof timestampOrDateStr === 'string') {
      return timestampOrDateStr.slice(0, 7) === currentMonthPrefix;
    }
    return getDhakaMonthPrefix(timestampOrDateStr) === currentMonthPrefix;
  };

  let dueCashCollectedPostCutoff = 0;
  let dueCashCollectedToday = 0;
  let dueCashCollectedThisMonth = 0;

  (orders || []).forEach((o) => {
    if (!o) return;
    const history = Array.isArray(o.paymentHistory) ? o.paymentHistory : [];
    history.forEach((p) => {
      if (p.isPreOrderAdvance) return;
      const pDate = p.date || 0;
      const isCash = p.method === 'Cash' || (p.method as string) === 'Cash on Delivery';
      if (isCash && pDate >= cutoffTimestamp) {
        const pAmt = Number(p.amount) || 0;
        dueCashCollectedPostCutoff += pAmt;
        if (isToday(pDate)) dueCashCollectedToday += pAmt;
        if (isCurrentMonth(pDate)) dueCashCollectedThisMonth += pAmt;
      }
    });
  });

  let newOrdersCashIncome = 0;
  postCutoffOrders.forEach((o) => {
    if (!o || o.status === 'Returned/Cancelled' || o.source === 'pre_order') return;
    const history = Array.isArray(o.paymentHistory) ? o.paymentHistory : [];
    const isCashOrder = o.paymentMethod === 'Cash' || (o.paymentMethod as string) === 'Cash on Delivery';

    if (history.length > 0) {
      const histSum = history.reduce((s, p) => s + (Number(p.amount) || 0), 0);
      const initialCashPaid = isCashOrder ? Math.max(0, (Number(o.amountPaid) || 0) - histSum) : 0;
      newOrdersCashIncome += initialCashPaid;
      if (o.status === 'Delivered' && isCashOrder && (Number(o.totalAmount) || 0) > (Number(o.amountPaid) || 0)) {
        newOrdersCashIncome += Math.max(0, (Number(o.totalAmount) || 0) - (Number(o.amountPaid) || 0));
      }
    } else {
      if (o.status === 'Delivered' && isCashOrder) {
        newOrdersCashIncome += Number(o.totalAmount) || 0;
      } else if (isCashOrder && (Number(o.amountPaid) || 0) > 0) {
        newOrdersCashIncome += Number(o.amountPaid) || 0;
      }
    }
  });

  const cashInPostCutoff = postCutoffCashTxns
    .filter((t) => t.type === 'cash_in' || t.type === 'deposit')
    .reduce((s, t) => s + (Number(t.amount) || 0), 0);

  const cashOutPostCutoff = postCutoffCashTxns
    .filter((t) => t.type === 'cash_out' || t.type === 'withdrawal')
    .reduce((s, t) => s + (Number(t.amount) || 0), 0);

  const cashExpensesPostCutoff = postCutoffExpenses
    .filter((e) => e.paymentMethod === 'Cash' || !e.paymentMethod)
    .reduce((s, e) => s + (Number(e.amount) || 0), 0);

  const cashPurchasesPostCutoff = postCutoffPurchases
    .filter((p) => p.paidVia === 'Cash')
    .reduce((s, p) => s + (Number(p.amount) || 0), 0);

  const totalCashInHand = Math.max(
    0,
    (Number(baseline.baselineCash) || 0) +
      cashInPostCutoff +
      dueCashCollectedPostCutoff +
      newOrdersCashIncome +
      preOrderSummary.postCutoffCashDelta -
      cashOutPostCutoff -
      cashExpensesPostCutoff -
      cashPurchasesPostCutoff
  );
  const ownCashInHand = totalCashInHand - preOrderSummary.customerAdvancesLiability;

  const addedInvestmentsPostCutoff = postCutoffInvestments.reduce((s, i) => s + (Number(i.amount) || 0), 0);
  const effectiveBaselineInvestment = resolveEffectiveBaselineInvestment(baseline, investments);
  const totalInvestment = effectiveBaselineInvestment + addedInvestmentsPostCutoff;

  const todayExpenses = postCutoffExpenses
    .filter((e) => isToday(e.date || e.createdAt))
    .reduce((s, e) => s + (Number(e.amount) || 0), 0);

  const monthExpenses = postCutoffExpenses
    .filter((e) => isCurrentMonth(e.date || e.createdAt))
    .reduce((s, e) => s + (Number(e.amount) || 0), 0);

  const getOrderNetProfit = (order: Order) => {
    if (order.status === 'Returned/Cancelled') return 0;
    const saleRevenue = Number(order.totalAmount) || 0;
    const items = Array.isArray(order.items) ? order.items : [];
    if (order.source === 'pre_order') {
      const cogs = items.reduce((sum, it) => sum + (Number(it.costPrice) || 0) * (Number(it.qty) || 1), 0);
      return saleRevenue - cogs;
    }
    const cost = items.reduce((sum, it) => sum + (Number(it.unitPrice) || 0) * (Number(it.qty) || 1), 0);
    return saleRevenue - cost;
  };

  const todayDeliveredOrders = postCutoffOrders.filter(
    (o) => (o.status === 'Delivered' || o.paymentStatus === 'Paid') && isToday(o.createdAt)
  );
  const todayGrossProfit =
    todayDeliveredOrders.reduce((s, o) => s + getOrderNetProfit(o), 0) + preOrderSummary.todayOtherIncome;
  const todayNetProfit = todayGrossProfit - todayExpenses;

  const monthDeliveredOrders = postCutoffOrders.filter(
    (o) => (o.status === 'Delivered' || o.paymentStatus === 'Paid') && isCurrentMonth(o.createdAt)
  );
  const monthGrossProfit =
    monthDeliveredOrders.reduce((s, o) => s + getOrderNetProfit(o), 0) + preOrderSummary.monthOtherIncome;
  const monthNetProfit = monthGrossProfit - monthExpenses;

  return {
    totalCashInHand,
    ownCashInHand,
    totalInvestment,
    effectiveBaselineInvestment,
    todayExpenses,
    monthExpenses,
    todayGrossProfit,
    todayNetProfit,
    monthGrossProfit,
    monthNetProfit,
    dueCashCollectedPostCutoff,
    dueCashCollectedToday,
    dueCashCollectedThisMonth,
    newOrdersCashIncome,
    cashInPostCutoff,
    cashOutPostCutoff,
    cashExpensesPostCutoff,
    cashPurchasesPostCutoff,
    preOrderSummary,
  };
}

export interface PerBrandAccountingReport {
  startMs: number;
  endMs: number;
  sellingBrands: SubBrand[];
  brandRows: BrandPnLRow[]; // Active/known selling brands
  sharedRow: BrandPnLRow;
  unassignedRow: BrandPnLRow;
  consolidated: {
    ordersCount: number;
    preOrdersCount: number;
    salesRevenue: number;
    manualIncome: number;
    preOrderOtherIncome: number;
    totalRevenue: number;
    cogs: number;
    grossProfit: number;
    directExpenses: number;
    sharedExpensesTotal: number;
    unassignedExpensesTotal: number;
    totalExpenses: number;
    directLosses: number;
    sharedLossesTotal: number;
    unassignedLossesTotal: number;
    totalLosses: number;
    netProfitBeforeAllocation: number;
    /** Sum of allocated shared expenses + losses distributed to selling brands */
    allocatedSharedTotal: number;
    /** Residual unallocated shared costs (always 0 unless 0 selling brands exist) */
    unallocatedSharedRemainder: number;
    /** Exact Consolidated Net Operating Profit */
    netProfit: number;
    customerDueReceivables: number;
    otherReceivablesPending: number;
    customerAdvancesLiability: number;
    warehouseInventoryValue: number;
    warehouseStockUnits: number;
    inventoryInTransit: number;
    fixedAssetPurchases: number;
    investmentsTotal: number;
    /** Checksum: must equal 0.00 */
    reconciliationDiff: number;
  };
}

export function computePerBrandAccountingReport(params: {
  orders: Order[];
  preOrders?: PreOrder[];
  products: Product[];
  expenses: Expense[];
  incomes?: Income[];
  purchases?: CompanyPurchase[];
  losses?: CompanyLoss[];
  otherReceivables?: OtherReceivable[];
  investments?: InvestmentEntry[];
  poPostings?: AccountingPosting[];
  sellingBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
  allocationSettings?: AccountingAllocationSettings | null;
  startMs?: number;
  endMs?: number;
  includeInactiveBrandsIfData?: boolean;
}): PerBrandAccountingReport {
  const toSafeList = <T,>(val: T[] | { items?: T[] } | null | undefined): T[] => {
    if (Array.isArray(val)) return val;
    if (val && typeof val === 'object' && Array.isArray((val as any).items)) {
      return (val as any).items;
    }
    return [];
  };

  const orders = toSafeList(params.orders);
  const preOrders = toSafeList(params.preOrders);
  const products = toSafeList(params.products);
  const expenses = toSafeList(params.expenses);
  const incomes = toSafeList(params.incomes);
  const purchases = toSafeList(params.purchases);
  const losses = toSafeList(params.losses);
  const otherReceivables = toSafeList(params.otherReceivables);
  const investments = toSafeList(params.investments);
  const poPostings = toSafeList(params.poPostings);
  const rawSellingBrands = params.sellingBrands;
  const companySettings = params.companySettings;
  const allocationSettings = params.allocationSettings;
  const startMs = params.startMs ?? 0;
  const endMs = params.endMs ?? Number.MAX_SAFE_INTEGER;
  const includeInactiveBrandsIfData = params.includeInactiveBrandsIfData ?? true;

  const activeSelling = getSellingSubBrands(rawSellingBrands, {
    includeInactive: false,
    companySettings,
  });
  const allSelling = getSellingSubBrands(rawSellingBrands, {
    includeInactive: true,
    companySettings,
  });

  // Selling brand list to display & allocate to: active selling brands (+ inactive only if flagged)
  const displaySellingBrands = includeInactiveBrandsIfData ? allSelling : activeSelling;
  const activeAllocationCodes = activeSelling.map((b) => b.shortCode);
  const allocationTargetCodes =
    activeAllocationCodes.length > 0
      ? activeAllocationCodes
      : displaySellingBrands.map((b) => b.shortCode);

  const productMap = new Map<string, Product>();
  products.forEach((p) => productMap.set(p.id, p));

  const preOrderBrandMap = new Map<string, string>();
  preOrders.forEach((po) => {
    if (po?.id) preOrderBrandMap.set(po.id, po.subBrand || '');
  });

  const makeEmptyRow = (
    code: string,
    label: string,
    accentColor: string,
    kind: BrandPnLRow['kind']
  ): BrandPnLRow => ({
    code,
    label,
    accentColor,
    kind,
    ordersCount: 0,
    preOrdersCount: 0,
    salesRevenue: 0,
    manualIncome: 0,
    preOrderOtherIncome: 0,
    totalRevenue: 0,
    cogs: 0,
    grossProfit: 0,
    directExpenses: 0,
    directLosses: 0,
    profitBeforeAllocation: 0,
    allocatedSharedExpenses: 0,
    allocatedSharedLosses: 0,
    allocatedSharedTotal: 0,
    allocationBreakdown: [],
    netProfitAfterAllocation: 0,
    customerDueReceivables: 0,
    otherReceivablesPending: 0,
    customerAdvancesLiability: 0,
    warehouseInventoryValue: 0,
    warehouseStockUnits: 0,
    inventoryInTransit: 0,
    fixedAssetPurchases: 0,
    investmentsTotal: 0,
  });

  const rowMap = new Map<string, BrandPnLRow>();
  for (const sb of displaySellingBrands) {
    rowMap.set(sb.shortCode, makeEmptyRow(sb.shortCode, sb.name, sb.accentColor || '#0F766E', 'selling'));
  }
  const sharedRow = makeEmptyRow(SHARED_ACCOUNTING_TAG, 'Parent / Shared Overhead', '#475569', 'shared');
  const unassignedRow = makeEmptyRow(UNASSIGNED_LEGACY_TAG, 'Unassigned (Legacy)', '#B45309', 'unassigned');

  const getRow = (key: string): BrandPnLRow => {
    if (key === SHARED_ACCOUNTING_TAG) return sharedRow;
    if (key === UNASSIGNED_LEGACY_TAG) return unassignedRow;
    const existing = rowMap.get(key);
    if (existing) return existing;
    const badge = formatBrandBadgeMeta(key, displaySellingBrands, companySettings);
    const created = makeEmptyRow(key, badge.label, badge.accentColor, 'selling');
    rowMap.set(key, created);
    return created;
  };

  // Monthly revenue & COGS buckets (for accurate per-month allocation basis across multi-month ranges)
  const monthRevByBrand: Record<string, Record<string, number>> = {};
  const monthCogsByBrand: Record<string, Record<string, number>> = {};

  // 1. Orders in date range (Sales Revenue, COGS) + Point-in-time Customer Due Receivables
  for (const o of orders) {
    if (!o) continue;
    const key = classifyAccountingBrand(o.subBrand, displaySellingBrands, companySettings);
    const row = getRow(key);

    if (o.status !== 'Returned/Cancelled') {
      row.customerDueReceivables = fromPaisa(
        toPaisa(row.customerDueReceivables) + Math.max(0, toPaisa(o.amountDue))
      );
    }

    const ts = Number(o.createdAt) || 0;
    if (ts < startMs || ts > endMs) continue;
    if (o.status === 'Returned/Cancelled') continue;

    const saleAmt = Number(o.totalAmount) || 0;
    const cogsAmt = (o.items || []).reduce(
      (s, it) => s + resolveOrderLineUnitCost(it, productMap) * (Number(it.qty) || 1),
      0
    );

    row.ordersCount += 1;
    row.salesRevenue = fromPaisa(toPaisa(row.salesRevenue) + toPaisa(saleAmt));
    row.cogs = fromPaisa(toPaisa(row.cogs) + toPaisa(cogsAmt));

    const mKey = getDhakaMonthPrefix(ts);
    if (!monthRevByBrand[mKey]) monthRevByBrand[mKey] = {};
    if (!monthCogsByBrand[mKey]) monthCogsByBrand[mKey] = {};
    monthRevByBrand[mKey][key] = (monthRevByBrand[mKey][key] || 0) + saleAmt;
    monthCogsByBrand[mKey][key] = (monthCogsByBrand[mKey][key] || 0) + cogsAmt;
  }

  // 2. Manual Incomes in date range
  for (const inc of incomes) {
    if (!inc || inc.source === 'order_sale') continue;
    const ts = resolveRecordTimestamp(inc.date, inc.createdAt);
    if (ts < startMs || ts > endMs) continue;
    const key = classifyAccountingBrand(inc.subBrand, displaySellingBrands, companySettings);
    const row = getRow(key);
    row.manualIncome = fromPaisa(toPaisa(row.manualIncome) + toPaisa(inc.amount));
  }

  // 3. Pre-Orders count in range + Pre-Order Postings (otherIncome + customerAdvancesLiability + inTransit)
  for (const po of preOrders) {
    if (!po) continue;
    const ts = Number(po.createdAt) || 0;
    if (ts >= startMs && ts <= endMs) {
      const key = classifyAccountingBrand(po.subBrand, displaySellingBrands, companySettings);
      getRow(key).preOrdersCount += 1;
    }
  }

  for (const pst of poPostings) {
    if (!pst) continue;
    const rawSb = pst.subBrand || preOrderBrandMap.get(pst.preOrderId) || '';
    const key = classifyAccountingBrand(rawSb, displaySellingBrands, companySettings);
    const row = getRow(key);

    // Point-in-time balance sheet liabilities/assets from postings
    row.customerAdvancesLiability = fromPaisa(
      toPaisa(row.customerAdvancesLiability) + toPaisa(pst.customerAdvanceDelta)
    );
    row.inventoryInTransit = fromPaisa(
      toPaisa(row.inventoryInTransit) + toPaisa(pst.inventoryInTransitDelta)
    );

    const ts = Number(pst.timestamp) || 0;
    if (ts >= startMs && ts <= endMs && Number(pst.otherIncomeDelta)) {
      row.preOrderOtherIncome = fromPaisa(
        toPaisa(row.preOrderOtherIncome) + toPaisa(pst.otherIncomeDelta)
      );
    }
  }

  // Clamp minor negative rounding noise on point-in-time advances/in-transit per brand
  rowMap.forEach((r) => {
    if (Math.abs(r.customerAdvancesLiability) < 0.01) r.customerAdvancesLiability = 0;
    if (Math.abs(r.inventoryInTransit) < 0.01) r.inventoryInTransit = 0;
  });

  // 4. Expenses in range (direct vs shared vs unassigned)
  // Group shared items by (monthKey, category, sourceType) so allocation & breakdown stay crisp
  const sharedPoolMap = new Map<
    string,
    { month: string; category: string; sourceType: 'expense' | 'loss'; amountPaisa: number }
  >();

  for (const exp of expenses) {
    if (!exp) continue;
    const ts = resolveRecordTimestamp(exp.date, exp.createdAt);
    if (ts < startMs || ts > endMs) continue;
    const amtP = toPaisa(exp.amount);
    if (amtP === 0) continue;

    const key = classifyAccountingBrand(exp.subBrand, displaySellingBrands, companySettings);
    if (key === SHARED_ACCOUNTING_TAG) {
      sharedRow.directExpenses = fromPaisa(toPaisa(sharedRow.directExpenses) + amtP);
      const month = resolveRecordMonthKey(exp.date, exp.createdAt);
      const category = (exp.category || 'Other Expense').trim() || 'Other Expense';
      const poolKey = `${month}::expense::${category}`;
      const prev = sharedPoolMap.get(poolKey);
      if (prev) {
        prev.amountPaisa += amtP;
      } else {
        sharedPoolMap.set(poolKey, { month, category, sourceType: 'expense', amountPaisa: amtP });
      }
    } else {
      const row = getRow(key);
      row.directExpenses = fromPaisa(toPaisa(row.directExpenses) + amtP);
    }
  }

  // 5. Company Losses in range
  for (const loss of losses) {
    if (!loss) continue;
    const ts = resolveRecordTimestamp(loss.date, loss.createdAt);
    if (ts < startMs || ts > endMs) continue;
    const amtP = toPaisa(loss.amount);
    if (amtP === 0) continue;

    const key = classifyAccountingBrand(loss.subBrand, displaySellingBrands, companySettings);
    if (key === SHARED_ACCOUNTING_TAG) {
      sharedRow.directLosses = fromPaisa(toPaisa(sharedRow.directLosses) + amtP);
      const month = resolveRecordMonthKey(loss.date, loss.createdAt);
      const category = `Loss: ${(loss.reason || 'Other').trim() || 'Other'}`;
      const poolKey = `${month}::loss::${category}`;
      const prev = sharedPoolMap.get(poolKey);
      if (prev) {
        prev.amountPaisa += amtP;
      } else {
        sharedPoolMap.set(poolKey, { month, category, sourceType: 'loss', amountPaisa: amtP });
      }
    } else {
      const row = getRow(key);
      row.directLosses = fromPaisa(toPaisa(row.directLosses) + amtP);
    }
  }

  // 6. Fixed asset purchases & investments in range + Other Receivables & Warehouse Inventory (point-in-time)
  for (const pur of purchases) {
    if (!pur) continue;
    const ts = resolveRecordTimestamp(pur.date, pur.createdAt);
    if (ts < startMs || ts > endMs) continue;
    const key = classifyAccountingBrand(pur.subBrand, displaySellingBrands, companySettings);
    const row = getRow(key);
    row.fixedAssetPurchases = fromPaisa(toPaisa(row.fixedAssetPurchases) + toPaisa(pur.amount));
  }

  for (const inv of investments) {
    if (!inv) continue;
    const ts = resolveRecordTimestamp(inv.date, inv.createdAt);
    if (ts < startMs || ts > endMs) continue;
    const key = classifyAccountingBrand(inv.subBrand, displaySellingBrands, companySettings);
    const row = getRow(key);
    row.investmentsTotal = fromPaisa(toPaisa(row.investmentsTotal) + toPaisa(inv.amount));
  }

  for (const rec of otherReceivables) {
    if (!rec || rec.status === 'Recovered' || rec.status === 'Written Off') continue;
    const dueP = Math.max(0, toPaisa(rec.amount) - toPaisa(rec.recoveredAmount));
    if (dueP <= 0) continue;
    const key = classifyAccountingBrand(rec.subBrand, displaySellingBrands, companySettings);
    const row = getRow(key);
    row.otherReceivablesPending = fromPaisa(toPaisa(row.otherReceivablesPending) + dueP);
  }

  for (const prod of products) {
    if (!prod || prod.archived || prod.status === 'rejected') continue;
    const key = classifyAccountingBrand(prod.subBrand, displaySellingBrands, companySettings);
    const row = getRow(key);
    const val = computeProductInventoryValue(prod);
    const units = (prod.variants || [])
      .filter((v) => !v?.inactive)
      .reduce((s, v) => s + Math.max(0, Number(v?.stock) || 0), 0);
    row.warehouseInventoryValue = fromPaisa(toPaisa(row.warehouseInventoryValue) + toPaisa(val));
    row.warehouseStockUnits += units;
  }

  // 7. Allocate Shared Pool to active selling brands (report-level only, exact paisa conservation)
  let totalAllocatedSharedPaisa = 0;
  const breakdownAccumByBrand = new Map<string, Map<string, AllocatedCostBreakdownItem>>();
  allocationTargetCodes.forEach((c) => breakdownAccumByBrand.set(c, new Map()));

  sharedPoolMap.forEach((pool) => {
    const sharedAmt = fromPaisa(pool.amountPaisa);
    if (allocationTargetCodes.length === 0) return;

    const { basis, weights } = resolveRuleWeightsForMonth({
      month: pool.month,
      category: pool.category,
      sellingBrandCodes: allocationTargetCodes,
      allocationSettings,
      monthBrandRevenue: monthRevByBrand[pool.month] || {},
      monthBrandCogs: monthCogsByBrand[pool.month] || {},
    });

    const { allocated, sharesPct } = allocateAmountByWeights(sharedAmt, allocationTargetCodes, weights);

    allocationTargetCodes.forEach((code) => {
      const allocAmt = allocated[code] || 0;
      const allocP = toPaisa(allocAmt);
      const row = getRow(code);
      if (pool.sourceType === 'expense') {
        row.allocatedSharedExpenses = fromPaisa(toPaisa(row.allocatedSharedExpenses) + allocP);
      } else {
        row.allocatedSharedLosses = fromPaisa(toPaisa(row.allocatedSharedLosses) + allocP);
      }
      row.allocatedSharedTotal = fromPaisa(toPaisa(row.allocatedSharedTotal) + allocP);
      totalAllocatedSharedPaisa += allocP;

      const catKey = `${pool.sourceType}::${pool.category}::${basis}`;
      const brandMap = breakdownAccumByBrand.get(code)!;
      const existing = brandMap.get(catKey);
      if (existing) {
        existing.sharedTotal = fromPaisa(toPaisa(existing.sharedTotal) + pool.amountPaisa);
        existing.allocatedAmount = fromPaisa(toPaisa(existing.allocatedAmount) + allocP);
        existing.sharePct = existing.sharedTotal > 0
          ? Math.round((existing.allocatedAmount / existing.sharedTotal) * 10000) / 100
          : sharesPct[code] || 0;
      } else {
        brandMap.set(catKey, {
          category: pool.category,
          sourceType: pool.sourceType,
          basis,
          sharedTotal: sharedAmt,
          allocatedAmount: allocAmt,
          sharePct: sharesPct[code] || 0,
        });
      }
    });
  });

  // 8. Finalize Revenue, Gross Profit, Before/After Allocation Profit for every row
  const finalizeRow = (r: BrandPnLRow) => {
    r.totalRevenue = fromPaisa(
      toPaisa(r.salesRevenue) + toPaisa(r.manualIncome) + toPaisa(r.preOrderOtherIncome)
    );
    r.grossProfit = fromPaisa(toPaisa(r.totalRevenue) - toPaisa(r.cogs));
    r.profitBeforeAllocation = fromPaisa(
      toPaisa(r.grossProfit) - toPaisa(r.directExpenses) - toPaisa(r.directLosses)
    );
    if (r.kind === 'selling') {
      r.allocatedSharedTotal = fromPaisa(
        toPaisa(r.allocatedSharedExpenses) + toPaisa(r.allocatedSharedLosses)
      );
      r.netProfitAfterAllocation = fromPaisa(
        toPaisa(r.profitBeforeAllocation) - toPaisa(r.allocatedSharedTotal)
      );
      const bMap = breakdownAccumByBrand.get(r.code);
      r.allocationBreakdown = bMap
        ? Array.from(bMap.values()).sort((a, b) => b.allocatedAmount - a.allocatedAmount)
        : [];
    } else if (r.kind === 'shared') {
      // Shared overhead has been allocated out across selling brands
      const unallocatedExp = Math.max(
        0,
        toPaisa(r.directExpenses) + toPaisa(r.directLosses) - totalAllocatedSharedPaisa
      );
      r.allocatedSharedExpenses = -fromPaisa(
        Math.min(toPaisa(r.directExpenses), totalAllocatedSharedPaisa)
      );
      r.netProfitAfterAllocation = fromPaisa(
        toPaisa(r.grossProfit) - unallocatedExp
      );
    } else {
      r.netProfitAfterAllocation = r.profitBeforeAllocation;
    }
  };

  const brandRows = Array.from(rowMap.values());
  brandRows.forEach(finalizeRow);
  finalizeRow(sharedRow);
  finalizeRow(unassignedRow);

  const allRows = [...brandRows, sharedRow, unassignedRow];

  const sumPaisa = (picker: (r: BrandPnLRow) => number): number =>
    allRows.reduce((s, r) => s + toPaisa(picker(r)), 0);

  const salesRevenueP = sumPaisa((r) => r.salesRevenue);
  const manualIncomeP = sumPaisa((r) => r.manualIncome);
  const preOrderOtherIncomeP = sumPaisa((r) => r.preOrderOtherIncome);
  const totalRevenueP = salesRevenueP + manualIncomeP + preOrderOtherIncomeP;
  const cogsP = sumPaisa((r) => r.cogs);
  const grossProfitP = totalRevenueP - cogsP;

  const directExpBrandsP = brandRows.reduce((s, r) => s + toPaisa(r.directExpenses), 0);
  const sharedExpP = toPaisa(sharedRow.directExpenses);
  const unassignedExpP = toPaisa(unassignedRow.directExpenses);
  const totalExpensesP = directExpBrandsP + sharedExpP + unassignedExpP;

  const directLossesBrandsP = brandRows.reduce((s, r) => s + toPaisa(r.directLosses), 0);
  const sharedLossesP = toPaisa(sharedRow.directLosses);
  const unassignedLossesP = toPaisa(unassignedRow.directLosses);
  const totalLossesP = directLossesBrandsP + sharedLossesP + unassignedLossesP;

  const consolidatedNetProfitP = grossProfitP - totalExpensesP - totalLossesP;
  const unallocatedSharedRemainderP =
    sharedExpP + sharedLossesP - totalAllocatedSharedPaisa;

  // Verify sum(selling brands net after allocation) + shared net after allocation (unallocated remainder & shared rev) + unassigned === consolidated
  const sumAfterAllocationP = allRows.reduce(
    (s, r) => s + toPaisa(r.netProfitAfterAllocation),
    0
  );
  const reconciliationDiff = fromPaisa(consolidatedNetProfitP - sumAfterAllocationP);

  return {
    startMs,
    endMs,
    sellingBrands: displaySellingBrands,
    brandRows,
    sharedRow,
    unassignedRow,
    consolidated: {
      ordersCount: allRows.reduce((s, r) => s + r.ordersCount, 0),
      preOrdersCount: allRows.reduce((s, r) => s + r.preOrdersCount, 0),
      salesRevenue: fromPaisa(salesRevenueP),
      manualIncome: fromPaisa(manualIncomeP),
      preOrderOtherIncome: fromPaisa(preOrderOtherIncomeP),
      totalRevenue: fromPaisa(totalRevenueP),
      cogs: fromPaisa(cogsP),
      grossProfit: fromPaisa(grossProfitP),
      directExpenses: fromPaisa(directExpBrandsP),
      sharedExpensesTotal: fromPaisa(sharedExpP),
      unassignedExpensesTotal: fromPaisa(unassignedExpP),
      totalExpenses: fromPaisa(totalExpensesP),
      directLosses: fromPaisa(directLossesBrandsP),
      sharedLossesTotal: fromPaisa(sharedLossesP),
      unassignedLossesTotal: fromPaisa(unassignedLossesP),
      totalLosses: fromPaisa(totalLossesP),
      netProfitBeforeAllocation: fromPaisa(grossProfitP - totalExpensesP - totalLossesP),
      allocatedSharedTotal: fromPaisa(totalAllocatedSharedPaisa),
      unallocatedSharedRemainder: fromPaisa(unallocatedSharedRemainderP),
      netProfit: fromPaisa(consolidatedNetProfitP),
      customerDueReceivables: fromPaisa(sumPaisa((r) => r.customerDueReceivables)),
      otherReceivablesPending: fromPaisa(sumPaisa((r) => r.otherReceivablesPending)),
      customerAdvancesLiability: fromPaisa(sumPaisa((r) => r.customerAdvancesLiability)),
      warehouseInventoryValue: fromPaisa(sumPaisa((r) => r.warehouseInventoryValue)),
      warehouseStockUnits: allRows.reduce((s, r) => s + r.warehouseStockUnits, 0),
      inventoryInTransit: fromPaisa(sumPaisa((r) => r.inventoryInTransit)),
      fixedAssetPurchases: fromPaisa(sumPaisa((r) => r.fixedAssetPurchases)),
      investmentsTotal: fromPaisa(sumPaisa((r) => r.investmentsTotal)),
      reconciliationDiff,
    },
  };
}

export interface LegacyUntaggedRecordItem {
  collection: AccountingBulkTagCollection;
  collectionLabel: string;
  id: string;
  title: string;
  date: string;
  amount: number;
  currentTag: string;
}

export function collectLegacyUnassignedRecords(params: {
  expenses?: Expense[];
  incomes?: Income[];
  companyPurchases?: CompanyPurchase[];
  companyLosses?: CompanyLoss[];
  otherReceivables?: OtherReceivable[];
  paymentPlatformLedger?: PaymentPlatformLedger[];
  importShippingCosts?: ImportShippingCost[];
  investments?: InvestmentEntry[];
  accountingPostings?: AccountingPosting[];
  sellingBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
}): LegacyUntaggedRecordItem[] {
  const { sellingBrands, companySettings } = params;
  const items: LegacyUntaggedRecordItem[] = [];

  const checkPush = (
    collection: AccountingBulkTagCollection,
    collectionLabel: string,
    id: string,
    subBrand: string | undefined,
    title: string,
    date: string,
    amount: number
  ) => {
    if (!id) return;
    if (!isRecordUnassignedLegacy(subBrand, sellingBrands, companySettings)) return;
    items.push({
      collection,
      collectionLabel,
      id,
      title,
      date,
      amount: Number(amount) || 0,
      currentTag: (subBrand || '').trim() || '(empty)',
    });
  };

  (params.expenses || []).forEach((e) =>
    checkPush('expenses', 'Expenses', e.id, e.subBrand, `${e.category}${e.notes ? ` — ${e.notes}` : ''}`, e.date || '', e.amount)
  );
  (params.incomes || []).forEach((i) => {
    if (i.source === 'order_sale') return;
    checkPush('incomes', 'Incomes', i.id, i.subBrand, `${i.category}${i.notes ? ` — ${i.notes}` : ''}`, i.date || '', i.amount);
  });
  (params.companyPurchases || []).forEach((p) =>
    checkPush('companyPurchases', 'Company Purchases', p.id, p.subBrand, `${p.title} (${p.category})`, p.date || '', p.amount)
  );
  (params.companyLosses || []).forEach((l) =>
    checkPush('companyLosses', 'Company Losses', l.id, l.subBrand, `${l.title} (${l.reason})`, l.date || '', l.amount)
  );
  (params.otherReceivables || []).forEach((r) =>
    checkPush('otherReceivables', 'Other Receivables', r.id, r.subBrand, `${r.borrowerName} (${r.type})`, r.paidDate || '', r.amount)
  );
  (params.paymentPlatformLedger || []).forEach((pl) =>
    checkPush('paymentPlatformLedger', 'Payment Gateways', pl.id, pl.subBrand, `${pl.platform}${pl.accountNo ? ` (${pl.accountNo})` : ''}`, '', pl.currentBalance)
  );
  (params.importShippingCosts || []).forEach((imp) =>
    checkPush('importShippingCosts', 'Import & Shipping', imp.id, imp.subBrand, `${imp.batchOrShipmentNo || imp.carrierOrAgent || 'Shipment'}`, imp.shipmentDate || '', imp.totalCost || (imp as any).amount || 0)
  );
  (params.investments || []).forEach((inv) =>
    checkPush('investments', 'Investments', inv.id, inv.subBrand, inv.note || 'Capital Entry', inv.date || '', inv.amount)
  );
  (params.accountingPostings || []).forEach((pst) =>
    checkPush('accountingPostings', 'Pre-Order Postings', pst.id, pst.subBrand, `${pst.preOrderNumber} (${pst.type})`, getDhakaIsoDate(pst.timestamp || Date.now()), Math.abs(pst.cashDelta || pst.bankMfsDelta || pst.salesIncomeDelta || pst.otherIncomeDelta || 0))
  );

  return items;
}
