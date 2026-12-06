import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
  where,
  writeBatch,
} from './meteredFirestore';
import { auth, db } from './config';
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
  FinancePreOrderSourcingSummary,
  FinanceVerificationResult,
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
  getDhakaDayEndMs,
  getDhakaDayStartMs,
  getDhakaIsoDate,
  getDhakaMonthRange,
} from '../utils/dhakaDate';
import {
  buildFinanceDailyRecordsFromRaw,
  computeCashPositionSummary,
  computePreOrderSourcingSummary,
  rollupFinanceDailyPeriod,
  safeNum,
  verifyMonthMetricsAgainstRawAndReports,
} from '../utils/financeSummaryCalc';
import {
  getAccountingAllocationSettings,
  getAccountingBaselineSettings,
  getCompanySettings,
  getProducts,
} from './db';
import { getSubBrands } from './subBrandsRegistry';

const sanitize = <T extends Record<string, any>>(obj: T): T => {
  const out: any = {};
  Object.keys(obj || {}).forEach((k) => {
    const v = (obj as any)[k];
    if (v !== undefined) out[k] = v;
  });
  return out;
};

const financeDailyRangeCache = new Map<string, { data: FinanceDailyRecord[]; fetchedAt: number }>();
const pointInTimeCache = new Map<string, { data: any; fetchedAt: number }>();
const FINANCE_SUMMARY_CACHE_TTL_MS = 60_000;
const snapshotWrittenSessionCache = new Map<string, string>();

export function invalidateFinanceSummaryCaches(): void {
  financeDailyRangeCache.clear();
  pointInTimeCache.clear();
}

/**
 * Reads only financeDaily summary documents inside [startIso .. endIso] (Asia/Dhaka).
 * Cached for 60s so period/brand switches don't re-read identical date ranges.
 */
export async function getFinanceDailyRange(
  startIso: string,
  endIso: string,
  forceRefresh = false
): Promise<FinanceDailyRecord[]> {
  if (!auth?.currentUser || !startIso || !endIso) return [];
  const cacheKey = `${startIso}|${endIso}`;
  if (!forceRefresh) {
    const cached = financeDailyRangeCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < FINANCE_SUMMARY_CACHE_TTL_MS) {
      return cached.data;
    }
    // Reuse a superset range already cached within TTL to eliminate repeat queries across tabs
    for (const [key, entry] of financeDailyRangeCache.entries()) {
      if (Date.now() - entry.fetchedAt >= FINANCE_SUMMARY_CACHE_TTL_MS) continue;
      const [cStart, cEnd] = key.split('|');
      if (cStart && cEnd && cStart <= startIso && cEnd >= endIso) {
        return entry.data.filter((d) => d.date >= startIso && d.date <= endIso);
      }
    }
  }
  const q = query(
    collection(db, 'financeDaily'),
    where('date', '>=', startIso),
    where('date', '<=', endIso),
    orderBy('date', 'asc')
  );
  const snap = await getDocs(q);
  const list = snap.docs.map((d) => ({
    ...(d.data() as FinanceDailyRecord),
    id: d.id,
  }));
  financeDailyRangeCache.set(cacheKey, { data: list, fetchedAt: Date.now() });
  return list;
}

export async function getFinanceCashSnapshot(dateIso: string): Promise<FinanceCashSnapshot | null> {
  if (!auth?.currentUser || !dateIso) return null;
  try {
    const snap = await getDoc(doc(db, 'financeSnapshots', dateIso));
    if (!snap.exists()) return null;
    return { ...(snap.data() as FinanceCashSnapshot), id: snap.id };
  } catch {
    return null;
  }
}

export async function recordTodayCashSnapshotIfMissing(params: {
  dateIso: string;
  openingCash: number;
  cashInflows: number;
  cashOutflows: number;
  closingCash: number;
  actorName?: string;
}): Promise<FinanceCashSnapshot | null> {
  if (!auth?.currentUser || !params.dateIso) return null;
  const sig = `${safeNum(params.cashInflows)}|${safeNum(params.cashOutflows)}|${safeNum(params.closingCash)}`;
  if (snapshotWrittenSessionCache.get(params.dateIso) === sig) {
    return null;
  }
  try {
    const ref = doc(db, 'financeSnapshots', params.dateIso);
    const existing = await getDoc(ref);
    if (existing.exists()) {
      const prev = existing.data() as FinanceCashSnapshot;
      const unchanged =
        Math.abs(safeNum(prev.cashInflows) - safeNum(params.cashInflows)) < 0.01 &&
        Math.abs(safeNum(prev.cashOutflows) - safeNum(params.cashOutflows)) < 0.01 &&
        Math.abs(safeNum(prev.closingCash) - safeNum(params.closingCash)) < 0.01;
      snapshotWrittenSessionCache.set(params.dateIso, sig);
      if (unchanged) {
        return prev;
      }
      const updated: FinanceCashSnapshot = {
        ...prev,
        id: params.dateIso,
        date: params.dateIso,
        cashInflows: safeNum(params.cashInflows),
        cashOutflows: safeNum(params.cashOutflows),
        closingCash: safeNum(params.closingCash),
        recordedAt: Date.now(),
      };
      await setDoc(ref, sanitize(updated), { merge: true });
      return updated;
    }
    const fresh: FinanceCashSnapshot = {
      id: params.dateIso,
      date: params.dateIso,
      openingCash: safeNum(params.openingCash),
      cashInflows: safeNum(params.cashInflows),
      cashOutflows: safeNum(params.cashOutflows),
      closingCash: safeNum(params.closingCash),
      recordedAt: Date.now(),
      recordedBy: params.actorName || auth.currentUser.email || 'system',
    };
    await setDoc(ref, sanitize(fresh));
    snapshotWrittenSessionCache.set(params.dateIso, sig);
    return fresh;
  } catch {
    return null;
  }
}

async function fetchDocsSafe<T>(colName: string, constraints: any[] = []): Promise<T[]> {
  try {
    const q = constraints.length > 0 ? query(collection(db, colName), ...constraints) : collection(db, colName);
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as T));
  } catch {
    return [];
  }
}

/**
 * Fetches date-bounded operational records for [minStartIso .. maxEndIso] (with safe padding for
 * date-string vs createdAt matching) and updates ONLY those dates inside `financeDaily`.
 */
export async function syncFinanceDailyForDates(dates: string[]): Promise<FinanceDailyRecord[]> {
  if (!auth?.currentUser || !dates || dates.length === 0) return [];
  const cleanDates = Array.from(new Set(dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))).sort();
  if (cleanDates.length === 0) return [];

  const minIso = cleanDates[0];
  const maxIso = cleanDates[cleanDates.length - 1];
  const startMs = getDhakaDayStartMs(minIso);
  const endMs = getDhakaDayEndMs(maxIso);
  const dateSet = new Set(cleanDates);

  const [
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
    existingDocsSnap,
  ] = await Promise.all([
    fetchDocsSafe<Order>('orders', [where('createdAt', '>=', startMs), where('createdAt', '<=', endMs)]),
    fetchDocsSafe<PreOrder>('preOrders'),
    getProducts(true),
    fetchDocsSafe<Expense>('expenses', [where('date', '>=', minIso), where('date', '<=', maxIso)]),
    fetchDocsSafe<Income>('incomes', [where('date', '>=', minIso), where('date', '<=', maxIso)]),
    fetchDocsSafe<StockLog>('stockLogs', [where('timestamp', '>=', startMs), where('timestamp', '<=', endMs)]),
    fetchDocsSafe<CompanyPurchase>('companyPurchases', [where('createdAt', '>=', startMs), where('createdAt', '<=', endMs)]),
    fetchDocsSafe<CompanyLoss>('companyLosses', [where('createdAt', '>=', startMs), where('createdAt', '<=', endMs)]),
    fetchDocsSafe<any>('supplierPayments', [where('createdAt', '>=', startMs), where('createdAt', '<=', endMs)]),
    fetchDocsSafe<PreOrderSupplierPayment>('preOrderSupplierPayments', [where('createdAt', '>=', startMs), where('createdAt', '<=', endMs)]),
    fetchDocsSafe<AccountingPosting>('accountingPostings', [where('timestamp', '>=', startMs), where('timestamp', '<=', endMs)]),
    fetchDocsSafe<CashTransaction>('cashTransactions', [where('timestamp', '>=', startMs), where('timestamp', '<=', endMs)]),
    getSubBrands().catch(() => [] as SubBrand[]),
    getCompanySettings().catch(() => null),
    getDocs(
      query(collection(db, 'financeDaily'), where('date', '>=', minIso), where('date', '<=', maxIso))
    ).catch(() => null),
  ]);

  // Also include due payment orders updated inside date window (for paymentHistory collections on older orders)
  const paymentHistoryOrders = await fetchDocsSafe<Order>('orders', [
    where('updatedAt', '>=', startMs),
    where('updatedAt', '<=', endMs),
  ]);
  const mergedOrdersMap = new Map<string, Order>();
  [...orders, ...paymentHistoryOrders].forEach((o) => {
    if (o?.id) mergedOrdersMap.set(o.id, o);
  });

  // Also capture any date-tagged expenses/purchases/losses whose createdAt fell slightly outside
  const [dateExp, datePur, dateLoss] = await Promise.all([
    fetchDocsSafe<Expense>('expenses', [where('createdAt', '>=', startMs), where('createdAt', '<=', endMs)]),
    fetchDocsSafe<CompanyPurchase>('companyPurchases', [where('date', '>=', minIso), where('date', '<=', maxIso)]),
    fetchDocsSafe<CompanyLoss>('companyLosses', [where('date', '>=', minIso), where('date', '<=', maxIso)]),
  ]);

  const dedupById = <T extends { id?: string }>(arr: T[]): T[] => {
    const m = new Map<string, T>();
    arr.forEach((x, idx) => m.set(x.id || String(idx), x));
    return Array.from(m.values());
  };

  const nowMs = Date.now();
  const rebuiltMap = buildFinanceDailyRecordsFromRaw({
    orders: Array.from(mergedOrdersMap.values()),
    preOrders,
    products,
    expenses: dedupById([...expenses, ...dateExp]),
    incomes,
    stockLogs,
    companyPurchases: dedupById([...companyPurchases, ...datePur]),
    companyLosses: dedupById([...companyLosses, ...dateLoss]),
    supplierPayments,
    preOrderSupplierPayments,
    poPostings,
    cashTransactions,
    sellingBrands,
    companySettings,
    restrictToDates: dateSet,
    nowMs,
  });

  const existingIdsForDates = new Set<string>();
  existingDocsSnap?.docs.forEach((d) => {
    const data = d.data() as FinanceDailyRecord;
    if (dateSet.has(data.date)) existingIdsForDates.add(d.id);
  });

  let batch = writeBatch(db);
  let opCount = 0;
  const commitIfNeeded = async (force = false) => {
    if (opCount >= 400 || (force && opCount > 0)) {
      await batch.commit();
      batch = writeBatch(db);
      opCount = 0;
    }
  };

  for (const [id, rec] of rebuiltMap.entries()) {
    batch.set(doc(db, 'financeDaily', id), sanitize(rec));
    existingIdsForDates.delete(id);
    opCount += 1;
    await commitIfNeeded(false);
  }

  // Delete stale brand buckets on those synced dates that no longer have any entries
  for (const staleId of existingIdsForDates) {
    batch.delete(doc(db, 'financeDaily', staleId));
    opCount += 1;
    await commitIfNeeded(false);
  }

  await commitIfNeeded(true);
  invalidateFinanceSummaryCaches();
  return Array.from(rebuiltMap.values());
}

// Debounced fire-and-forget sync queue so primary operational transactions remain fast & resilient
const pendingSyncDates = new Set<string>();
let syncTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleFinanceDailySync(dates?: Array<string | number | undefined | null>): void {
  if (!auth?.currentUser) return;
  const resolved = (dates && dates.length > 0 ? dates : [Date.now()])
    .map((d) => {
      if (!d) return '';
      if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d.trim())) return d.trim().slice(0, 10);
      if (typeof d === 'number' && Number.isFinite(d) && d > 0) return getDhakaIsoDate(d);
      return '';
    })
    .filter(Boolean);

  if (resolved.length === 0) resolved.push(getDhakaIsoDate());
  resolved.forEach((iso) => pendingSyncDates.add(iso));

  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    const batchDates = Array.from(pendingSyncDates);
    pendingSyncDates.clear();
    syncTimer = null;
    if (batchDates.length > 0) {
      void syncFinanceDailyForDates(batchDates).catch(() => {
        // Non-blocking: e.g. Staff users are intentionally not permitted to write financeDaily directly
      });
    }
  }, 600);
}

/**
 * Super Admin "Rebuild Summaries" utility:
 * Scans raw operational collections once, rebuilds every financeDaily doc cleanly,
 * and returns before/after consolidated diffs.
 */
export async function rebuildAllFinanceDaily(): Promise<{
  docsWritten: number;
  docsDeleted: number;
  datesCovered: number;
  beforeTotals: { sales: number; cogs: number; expenses: number; losses: number; netProfit: number };
  afterTotals: { sales: number; cogs: number; expenses: number; losses: number; netProfit: number };
}> {
  if (!auth?.currentUser) {
    throw new Error('Authentication required to rebuild finance summaries.');
  }

  const [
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
    allocationSettings,
    existingSnap,
  ] = await Promise.all([
    fetchDocsSafe<Order>('orders'),
    fetchDocsSafe<PreOrder>('preOrders'),
    getProducts(true),
    fetchDocsSafe<Expense>('expenses'),
    fetchDocsSafe<Income>('incomes'),
    fetchDocsSafe<StockLog>('stockLogs'),
    fetchDocsSafe<CompanyPurchase>('companyPurchases'),
    fetchDocsSafe<CompanyLoss>('companyLosses'),
    fetchDocsSafe<any>('supplierPayments'),
    fetchDocsSafe<PreOrderSupplierPayment>('preOrderSupplierPayments'),
    fetchDocsSafe<AccountingPosting>('accountingPostings'),
    fetchDocsSafe<CashTransaction>('cashTransactions'),
    getSubBrands().catch(() => [] as SubBrand[]),
    getCompanySettings().catch(() => null),
    getAccountingAllocationSettings().catch(() => null),
    getDocs(collection(db, 'financeDaily')).catch(() => null),
  ]);

  const existingRecords: FinanceDailyRecord[] = [];
  const existingIds = new Set<string>();
  existingSnap?.docs.forEach((d) => {
    existingIds.add(d.id);
    existingRecords.push({ ...(d.data() as FinanceDailyRecord), id: d.id });
  });

  const nowMs = Date.now();
  const rebuiltMap = buildFinanceDailyRecordsFromRaw({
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

  const beforeRollup = rollupFinanceDailyPeriod({
    records: existingRecords,
    startIso: '2000-01-01',
    endIso: '2099-12-31',
    brandFilter: 'ALL',
    sellingBrands,
    companySettings,
    allocationSettings,
  });

  const rebuiltList = Array.from(rebuiltMap.values()).map((r) => ({ ...r, rebuiltAt: nowMs }));
  const afterRollup = rollupFinanceDailyPeriod({
    records: rebuiltList,
    startIso: '2000-01-01',
    endIso: '2099-12-31',
    brandFilter: 'ALL',
    sellingBrands,
    companySettings,
    allocationSettings,
  });

  let batch = writeBatch(db);
  let opCount = 0;
  let docsWritten = 0;
  let docsDeleted = 0;
  const commitIfNeeded = async (force = false) => {
    if (opCount >= 400 || (force && opCount > 0)) {
      await batch.commit();
      batch = writeBatch(db);
      opCount = 0;
    }
  };

  for (const rec of rebuiltList) {
    batch.set(doc(db, 'financeDaily', rec.id), sanitize(rec));
    existingIds.delete(rec.id);
    docsWritten += 1;
    opCount += 1;
    await commitIfNeeded(false);
  }

  for (const staleId of existingIds) {
    batch.delete(doc(db, 'financeDaily', staleId));
    docsDeleted += 1;
    opCount += 1;
    await commitIfNeeded(false);
  }
  await commitIfNeeded(true);
  invalidateFinanceSummaryCaches();

  const uniqueDates = new Set(rebuiltList.map((r) => r.date));

  return {
    docsWritten,
    docsDeleted,
    datesCovered: uniqueDates.size,
    beforeTotals: {
      sales: beforeRollup.salesRevenue,
      cogs: beforeRollup.cogs,
      expenses: beforeRollup.expensesTotal,
      losses: beforeRollup.lossesTotal,
      netProfit: beforeRollup.netProfit,
    },
    afterTotals: {
      sales: afterRollup.salesRevenue,
      cogs: afterRollup.cogs,
      expenses: afterRollup.expensesTotal,
      losses: afterRollup.lossesTotal,
      netProfit: afterRollup.netProfit,
    },
  };
}

/**
 * Loads only what is needed for Point-in-Time cards (Cash Position & Pre-Order Sourcing)
 * using cutoff-bounded / status-bounded queries rather than unconditional full-collection scans.
 */
export async function fetchFinancePointInTimeState(params: {
  startMs: number;
  endMs: number;
  brandFilter?: string;
  sellingBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
  forceRefresh?: boolean;
}): Promise<{
  cashPosition: FinanceCashPositionSummary;
  preOrderSourcing: FinancePreOrderSourcingSummary;
  baseline: AccountingBaselineSettings;
  allocationSettings: AccountingAllocationSettings | null;
  lastTodayOrderTs: number;
}> {
  const { startMs, endMs, brandFilter = 'ALL', sellingBrands, companySettings, forceRefresh = false } = params;
  const cacheKey = `${brandFilter}|${startMs}|${endMs}`;
  if (!forceRefresh) {
    const cached = pointInTimeCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < FINANCE_SUMMARY_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const [baseline, allocationSettings] = await Promise.all([
    getAccountingBaselineSettings(),
    getAccountingAllocationSettings().catch(() => null),
  ]);

  const cutoffMs = getDhakaDayStartMs(baseline.cutoffDate || '2026-03-31');
  const todayStartMs = getDhakaDayStartMs(getDhakaIsoDate());

  const [
    cashTxns,
    investments,
    expensesPostCutoff,
    purchasesPostCutoff,
    ordersPostCutoff,
    openOrDuePreOrders,
    poPostings,
    paymentPlatforms,
    otherReceivables,
    suppliers,
    preOrderSupplierPayments,
    todayLatestOrder,
  ] = await Promise.all([
    fetchDocsSafe<CashTransaction>('cashTransactions', [where('timestamp', '>=', cutoffMs)]),
    fetchDocsSafe<InvestmentEntry>('investments', [where('createdAt', '>=', cutoffMs)]),
    fetchDocsSafe<Expense>('expenses', [where('createdAt', '>=', cutoffMs)]),
    fetchDocsSafe<CompanyPurchase>('companyPurchases', [where('createdAt', '>=', cutoffMs)]),
    fetchDocsSafe<Order>('orders', [where('createdAt', '>=', cutoffMs)]),
    fetchDocsSafe<PreOrder>('preOrders'),
    fetchDocsSafe<AccountingPosting>('accountingPostings'),
    fetchDocsSafe<PaymentPlatformLedger>('paymentPlatformLedger'),
    fetchDocsSafe<OtherReceivable>('otherReceivables'),
    fetchDocsSafe<Supplier>('suppliers', [limit(300)]),
    fetchDocsSafe<PreOrderSupplierPayment>('preOrderSupplierPayments', [
      orderBy('createdAt', 'desc'),
      limit(400),
    ]),
    fetchDocsSafe<Order>('orders', [
      where('createdAt', '>=', todayStartMs),
      orderBy('createdAt', 'desc'),
      limit(1),
    ]),
  ]);

  // Also include pre-cutoff unpaid/payment-history orders needed for accurate Cash & Receivables
  const preCutoffDueOrSettled = await fetchDocsSafe<Order>('orders', [
    where('amountDue', '>', 0),
    limit(400),
  ]);
  const ordersMap = new Map<string, Order>();
  [...ordersPostCutoff, ...preCutoffDueOrSettled].forEach((o) => {
    if (o?.id) ordersMap.set(o.id, o);
  });
  const mergedOrders = Array.from(ordersMap.values());

  const cashPosition = computeCashPositionSummary({
    baseline,
    cashTxns,
    investments,
    expenses: expensesPostCutoff,
    purchases: purchasesPostCutoff,
    orders: mergedOrders,
    preOrders: openOrDuePreOrders,
    poPostings,
    paymentPlatforms,
    otherReceivables,
    suppliers,
    brandFilter,
    sellingBrands,
    companySettings,
  });

  const preOrderSourcing = computePreOrderSourcingSummary({
    preOrders: openOrDuePreOrders,
    poPostings,
    supplierPayments: preOrderSupplierPayments,
    startMs,
    endMs,
    brandFilter,
    sellingBrands,
    companySettings,
  });

  const lastTodayOrderTs = safeNum(todayLatestOrder[0]?.createdAt);

  const result = {
    cashPosition,
    preOrderSourcing,
    baseline,
    allocationSettings,
    lastTodayOrderTs,
  };
  pointInTimeCache.set(cacheKey, { data: result, fetchedAt: Date.now() });
  return result;
}

/**
 * Super Admin Verify action: loads current month raw collections + computes fresh verification
 * against displayed summaries, Reports, Accounting Overview, and Cash Identity.
 */
export async function runFinanceMonthVerification(params: {
  displayedSummaries: FinanceDailyRecord[];
  products: Product[];
  sellingBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
  cashPositionActual: FinanceCashPositionSummary;
  periodStartIso: string;
  periodEndIso: string;
  periodInflows: number;
  periodOutflows: number;
}): Promise<FinanceVerificationResult> {
  const monthRange = getDhakaMonthRange();
  const [
    orders,
    preOrders,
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
    allocationSettings,
    openingSnapshot,
  ] = await Promise.all([
    fetchDocsSafe<Order>('orders'),
    fetchDocsSafe<PreOrder>('preOrders'),
    fetchDocsSafe<Expense>('expenses'),
    fetchDocsSafe<Income>('incomes'),
    fetchDocsSafe<StockLog>('stockLogs'),
    fetchDocsSafe<CompanyPurchase>('companyPurchases'),
    fetchDocsSafe<CompanyLoss>('companyLosses'),
    fetchDocsSafe<any>('supplierPayments'),
    fetchDocsSafe<PreOrderSupplierPayment>('preOrderSupplierPayments'),
    fetchDocsSafe<AccountingPosting>('accountingPostings'),
    fetchDocsSafe<CashTransaction>('cashTransactions'),
    fetchDocsSafe<InvestmentEntry>('investments'),
    getAccountingBaselineSettings(),
    getAccountingAllocationSettings().catch(() => null),
    getFinanceCashSnapshot(params.periodStartIso),
  ]);

  return verifyMonthMetricsAgainstRawAndReports({
    monthStartIso: monthRange.startIso,
    monthEndIso: monthRange.endIso,
    displayedSummaries: params.displayedSummaries,
    orders,
    preOrders,
    products: params.products,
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
    sellingBrands: params.sellingBrands,
    companySettings: params.companySettings,
    allocationSettings,
    cashPositionActual: params.cashPositionActual,
    openingSnapshot,
    periodStartIso: params.periodStartIso,
    periodEndIso: params.periodEndIso,
    periodInflows: params.periodInflows,
    periodOutflows: params.periodOutflows,
  });
}

export type FinanceDrilldownMetric =
  | 'sales'
  | 'cogs'
  | 'gross_profit'
  | 'expenses'
  | 'purchases'
  | 'losses'
  | 'net_profit'
  | 'inventory'
  | 'preorders'
  | 'cash';

/**
 * On-demand bounded drilldown fetcher when the user clicks a KPI card.
 */
export async function fetchFinanceMetricDrilldown(params: {
  metric: FinanceDrilldownMetric;
  startIso: string;
  endIso: string;
}): Promise<{
  orders: Order[];
  expenses: Expense[];
  incomes: Income[];
  stockLogs: StockLog[];
  companyPurchases: CompanyPurchase[];
  companyLosses: CompanyLoss[];
  supplierPayments: PreOrderSupplierPayment[];
}> {
  const { metric, startIso, endIso } = params;
  const startMs = getDhakaDayStartMs(startIso);
  const endMs = getDhakaDayEndMs(endIso);

  if (metric === 'sales' || metric === 'cogs' || metric === 'gross_profit') {
    const orders = await fetchDocsSafe<Order>('orders', [
      where('createdAt', '>=', startMs),
      where('createdAt', '<=', endMs),
      orderBy('createdAt', 'desc'),
      limit(250),
    ]);
    return {
      orders,
      expenses: [],
      incomes: [],
      stockLogs: [],
      companyPurchases: [],
      companyLosses: [],
      supplierPayments: [],
    };
  }

  if (metric === 'expenses') {
    const [byDate, byCreated] = await Promise.all([
      fetchDocsSafe<Expense>('expenses', [
        where('date', '>=', startIso),
        where('date', '<=', endIso),
        limit(250),
      ]),
      fetchDocsSafe<Expense>('expenses', [
        where('createdAt', '>=', startMs),
        where('createdAt', '<=', endMs),
        limit(250),
      ]),
    ]);
    const map = new Map<string, Expense>();
    [...byDate, ...byCreated].forEach((e) => map.set(e.id, e));
    return {
      orders: [],
      expenses: Array.from(map.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
      incomes: [],
      stockLogs: [],
      companyPurchases: [],
      companyLosses: [],
      supplierPayments: [],
    };
  }

  if (metric === 'purchases') {
    const [logs, purByDate, purByCreated] = await Promise.all([
      fetchDocsSafe<StockLog>('stockLogs', [
        where('timestamp', '>=', startMs),
        where('timestamp', '<=', endMs),
        orderBy('timestamp', 'desc'),
        limit(250),
      ]),
      fetchDocsSafe<CompanyPurchase>('companyPurchases', [
        where('date', '>=', startIso),
        where('date', '<=', endIso),
        limit(200),
      ]),
      fetchDocsSafe<CompanyPurchase>('companyPurchases', [
        where('createdAt', '>=', startMs),
        where('createdAt', '<=', endMs),
        limit(200),
      ]),
    ]);
    const pMap = new Map<string, CompanyPurchase>();
    [...purByDate, ...purByCreated].forEach((p) => pMap.set(p.id, p));
    return {
      orders: [],
      expenses: [],
      incomes: [],
      stockLogs: logs.filter((l) => l.type === 'in'),
      companyPurchases: Array.from(pMap.values()),
      companyLosses: [],
      supplierPayments: [],
    };
  }

  if (metric === 'losses') {
    const [byDate, byCreated, orders] = await Promise.all([
      fetchDocsSafe<CompanyLoss>('companyLosses', [
        where('date', '>=', startIso),
        where('date', '<=', endIso),
        limit(250),
      ]),
      fetchDocsSafe<CompanyLoss>('companyLosses', [
        where('createdAt', '>=', startMs),
        where('createdAt', '<=', endMs),
        limit(250),
      ]),
      fetchDocsSafe<Order>('orders', [
        where('createdAt', '>=', startMs),
        where('createdAt', '<=', endMs),
        limit(250),
      ]),
    ]);
    const lMap = new Map<string, CompanyLoss>();
    [...byDate, ...byCreated].forEach((l) => lMap.set(l.id, l));
    return {
      orders,
      expenses: [],
      incomes: [],
      stockLogs: [],
      companyPurchases: [],
      companyLosses: Array.from(lMap.values()),
      supplierPayments: [],
    };
  }

  if (metric === 'net_profit') {
    const [orders, expByDate, incByDate, lossByDate] = await Promise.all([
      fetchDocsSafe<Order>('orders', [
        where('createdAt', '>=', startMs),
        where('createdAt', '<=', endMs),
        limit(250),
      ]),
      fetchDocsSafe<Expense>('expenses', [
        where('date', '>=', startIso),
        where('date', '<=', endIso),
        limit(250),
      ]),
      fetchDocsSafe<Income>('incomes', [
        where('date', '>=', startIso),
        where('date', '<=', endIso),
        limit(250),
      ]),
      fetchDocsSafe<CompanyLoss>('companyLosses', [
        where('date', '>=', startIso),
        where('date', '<=', endIso),
        limit(250),
      ]),
    ]);
    return {
      orders,
      expenses: expByDate,
      incomes: incByDate.filter((i) => i.source !== 'order_sale'),
      stockLogs: [],
      companyPurchases: [],
      companyLosses: lossByDate,
      supplierPayments: [],
    };
  }

  if (metric === 'preorders') {
    const supplierPayments = await fetchDocsSafe<PreOrderSupplierPayment>(
      'preOrderSupplierPayments',
      [
        where('createdAt', '>=', startMs),
        where('createdAt', '<=', endMs),
        orderBy('createdAt', 'desc'),
        limit(250),
      ]
    );
    return {
      orders: [],
      expenses: [],
      incomes: [],
      stockLogs: [],
      companyPurchases: [],
      companyLosses: [],
      supplierPayments,
    };
  }

  return {
    orders: [],
    expenses: [],
    incomes: [],
    stockLogs: [],
    companyPurchases: [],
    companyLosses: [],
    supplierPayments: [],
  };
}
