import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  where,
  type DocumentReference,
  type DocumentSnapshot,
  type Transaction,
} from '../firebase/meteredFirestore';
import { db } from '../firebase/config';
import { handleFirestoreError, OperationType } from '../firebase/sessionProfile';
import { getDhakaIsoDate } from '../utils/dhakaDate';
import { normalizeSubBrandCode } from '../utils/subBrands';
import type {
  FinBalanceIntegrityAccountCheck,
  FinBalanceIntegrityReport,
  FinCategoryGroup,
  FinCategoryTotalBreakdown,
  FinDailySummaryDoc,
  FinGlobalSummaryDoc,
  FinLedgerEntry,
  FinLedgerEntryType,
  FinSummaryBrandRollup,
  FinSummaryCategoryRollup,
  FinAccount,
} from '../types';
import { COA_CODES, toPaisa } from './chartOfAccounts';
import { roundMoney2 } from './format';

export const FIN_SUMMARY_COLLECTION = 'fin_summary';
export const FIN_SUMMARY_GLOBAL_ID = 'global';
export const FIN_SUMMARY_MAX_DAILY_DOCS = 62;
export const FIN_SUMMARY_REBUILD_MAX_LEDGER_DOCS = 500;

function sanitizeSummaryData<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) {
    return obj.map((item) => sanitizeSummaryData(item)) as unknown as T;
  }
  if (typeof obj === 'object' && !(obj instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = sanitizeSummaryData(v);
      }
    }
    return out as T;
  }
  return obj;
}

export function getFinSummaryGlobalRef(): DocumentReference {
  return doc(db, FIN_SUMMARY_COLLECTION, FIN_SUMMARY_GLOBAL_ID);
}

export function getFinSummaryDailyDocId(dateIso: string): string {
  return `daily_${dateIso}`;
}

export function getFinSummaryDailyRef(dateIso: string): DocumentReference {
  return doc(db, FIN_SUMMARY_COLLECTION, getFinSummaryDailyDocId(dateIso));
}

export function buildEmptyGlobalSummary(now: number = Date.now()): FinGlobalSummaryDoc {
  return {
    id: 'global',
    coa1300Balance: 0,
    coa2100Balance: 0,
    coa2150Balance: 0,
    coa2300Balance: 0,
    totalIncome: 0,
    incomeCount: 0,
    totalExpense: 0,
    expenseCount: 0,
    totalLoss: 0,
    lossCount: 0,
    totalTransfer: 0,
    transferCount: 0,
    topCategories: {},
    productSalesRevenue: 0,
    cogs: 0,
    totalCollected: 0,
    deliveryMarginNet: 0,
    dueCreatedNet: 0,
    recognizedOrderCount: 0,
    belowCostCount: 0,
    byBrand: {},
    collectedByAccount: {},
    ledgerCount: 0,
    updatedAt: now,
  };
}

export function buildEmptyDailySummary(dateIso: string, now: number = Date.now()): FinDailySummaryDoc {
  return {
    id: getFinSummaryDailyDocId(dateIso),
    date: dateIso,
    totalIncome: 0,
    incomeCount: 0,
    totalExpense: 0,
    expenseCount: 0,
    totalLoss: 0,
    lossCount: 0,
    totalTransfer: 0,
    transferCount: 0,
    categories: {},
    productSalesRevenue: 0,
    cogs: 0,
    totalCollected: 0,
    deliveryHeldNet: 0,
    deliveryMarginNet: 0,
    courierDueNet: 0,
    dueCreatedNet: 0,
    recognizedOrderCount: 0,
    belowCostCount: 0,
    byBrand: {},
    collectedByAccount: {},
    updatedAt: now,
  };
}

function normalizeGlobalSummary(raw: Partial<FinGlobalSummaryDoc> | undefined | null, now = Date.now()): FinGlobalSummaryDoc {
  const base = buildEmptyGlobalSummary(now);
  if (!raw) return base;
  return {
    ...base,
    ...raw,
    id: 'global',
    topCategories: raw.topCategories ? { ...raw.topCategories } : {},
    byBrand: raw.byBrand ? { ...raw.byBrand } : {},
    collectedByAccount: raw.collectedByAccount ? { ...raw.collectedByAccount } : {},
  };
}

function normalizeDailySummary(
  dateIso: string,
  raw: Partial<FinDailySummaryDoc> | undefined | null,
  now = Date.now()
): FinDailySummaryDoc {
  const base = buildEmptyDailySummary(dateIso, now);
  if (!raw) return base;
  return {
    ...base,
    ...raw,
    id: getFinSummaryDailyDocId(dateIso),
    date: raw.date || dateIso,
    categories: raw.categories ? { ...raw.categories } : {},
    byBrand: raw.byBrand ? { ...raw.byBrand } : {},
    collectedByAccount: raw.collectedByAccount ? { ...raw.collectedByAccount } : {},
  };
}

function applyCategoryDelta(
  map: Record<string, FinSummaryCategoryRollup>,
  grp: FinCategoryGroup,
  rawCategory: string,
  amountDelta: number,
  countDelta: number
): void {
  const category = (rawCategory || 'Other').trim() || 'Other';
  const key = `${grp}::${category}`;
  const prev = map[key] || { category, type: grp, totalAmount: 0, count: 0 };
  const nextTotal = Math.max(0, roundMoney2(prev.totalAmount + amountDelta));
  const nextCount = Math.max(0, Math.round(prev.count + countDelta));
  if (nextTotal === 0 && nextCount === 0) {
    delete map[key];
  } else {
    map[key] = {
      category,
      type: grp,
      totalAmount: nextTotal,
      count: nextCount,
    };
  }
}

export interface FinSummaryMutableState {
  global: FinGlobalSummaryDoc;
  globalDirty: boolean;
  dailyByDate: Map<string, FinDailySummaryDoc>;
  dirtyDates: Set<string>;
  existingGlobalFound: boolean;
}

export function createSummaryMutableState(
  globalSnap: DocumentSnapshot | null,
  dailySnapsByDate: Map<string, DocumentSnapshot>,
  now: number = Date.now()
): FinSummaryMutableState {
  const existingGlobalFound = Boolean(globalSnap && globalSnap.exists());
  const global = normalizeGlobalSummary(
    existingGlobalFound ? (globalSnap!.data() as Partial<FinGlobalSummaryDoc>) : null,
    now
  );
  const dailyByDate = new Map<string, FinDailySummaryDoc>();
  for (const [dateIso, snap] of dailySnapsByDate.entries()) {
    dailyByDate.set(
      dateIso,
      normalizeDailySummary(dateIso, snap.exists() ? (snap.data() as Partial<FinDailySummaryDoc>) : null, now)
    );
  }
  return {
    global,
    globalDirty: false,
    dailyByDate,
    dirtyDates: new Set<string>(),
    existingGlobalFound,
  };
}

export function applyLedgerEntryToSummaryState(params: {
  state: FinSummaryMutableState;
  entry: FinLedgerEntry;
  targetEntryForReversal?: FinLedgerEntry | null;
  now?: number;
}): void {
  const { state, entry, targetEntryForReversal } = params;
  const now = params.now || Date.now();
  const g = state.global;

  // 1. Update global COA liability/receivable balances using exact line paisa math
  let d1300 = 0;
  let d2100 = 0;
  let d2150 = 0;
  let d2300 = 0;
  for (const line of entry.lines || []) {
    const dr = toPaisa(line.debit);
    const cr = toPaisa(line.credit);
    if (line.coaCode === COA_CODES.COURIER_RECEIVABLE) d1300 += dr - cr;
    else if (line.coaCode === COA_CODES.CUSTOMER_ADVANCES) d2100 += cr - dr;
    else if (line.coaCode === COA_CODES.DELIVERY_CHARGES_HELD) d2150 += cr - dr;
    else if (line.coaCode === COA_CODES.COURIER_PAYABLE) d2300 += cr - dr;
  }

  g.coa1300Balance = roundMoney2((toPaisa(g.coa1300Balance) + d1300) / 100);
  g.coa2100Balance = roundMoney2((toPaisa(g.coa2100Balance) + d2100) / 100);
  g.coa2150Balance = roundMoney2((toPaisa(g.coa2150Balance) + d2150) / 100);
  g.coa2300Balance = roundMoney2((toPaisa(g.coa2300Balance) + d2300) / 100);
  g.ledgerCount = Math.max(0, (g.ledgerCount || 0) + 1);
  g.lastLedgerEntryId = entry.id;
  g.lastLedgerDate = entry.date;
  g.updatedAt = now;
  state.globalDirty = true;

  // Determine the daily doc date to update (reversals net against the original entry date)
  const targetDate =
    entry.type === 'reversal'
      ? targetEntryForReversal?.date || entry.reversesEntryDate || entry.date
      : entry.date;
  if (!targetDate) return;

  let dayDoc = state.dailyByDate.get(targetDate);
  if (!dayDoc) {
    dayDoc = buildEmptyDailySummary(targetDate, now);
    state.dailyByDate.set(targetDate, dayDoc);
  }

  // 2. Operating totals (expense/income/loss/transfer, excluding openings)
  const effectiveIsOpening =
    entry.type === 'reversal' ? Boolean(targetEntryForReversal?.isOpening) : Boolean(entry.isOpening);
  const effectiveOpType =
    entry.type === 'reversal'
      ? (targetEntryForReversal?.type || entry.reversesEntryType)
      : entry.type;
  const opSign = entry.type === 'reversal' ? -1 : 1;
  const effectiveCategory =
    entry.type === 'reversal'
      ? targetEntryForReversal?.category || entry.category
      : entry.category;
  const opAmount = roundMoney2(entry.amount || 0);

  if (
    !effectiveIsOpening &&
    (effectiveOpType === 'income' ||
      effectiveOpType === 'expense' ||
      effectiveOpType === 'loss' ||
      effectiveOpType === 'transfer')
  ) {
    const signedAmt = roundMoney2(opAmount * opSign);
    if (effectiveOpType === 'income') {
      g.totalIncome = Math.max(0, roundMoney2((g.totalIncome || 0) + signedAmt));
      g.incomeCount = Math.max(0, (g.incomeCount || 0) + opSign);
      dayDoc.totalIncome = Math.max(0, roundMoney2((dayDoc.totalIncome || 0) + signedAmt));
      dayDoc.incomeCount = Math.max(0, (dayDoc.incomeCount || 0) + opSign);
      applyCategoryDelta(g.topCategories, 'income', effectiveCategory, signedAmt, opSign);
      applyCategoryDelta(dayDoc.categories, 'income', effectiveCategory, signedAmt, opSign);
    } else if (effectiveOpType === 'expense') {
      g.totalExpense = Math.max(0, roundMoney2((g.totalExpense || 0) + signedAmt));
      g.expenseCount = Math.max(0, (g.expenseCount || 0) + opSign);
      dayDoc.totalExpense = Math.max(0, roundMoney2((dayDoc.totalExpense || 0) + signedAmt));
      dayDoc.expenseCount = Math.max(0, (dayDoc.expenseCount || 0) + opSign);
      applyCategoryDelta(g.topCategories, 'expense', effectiveCategory, signedAmt, opSign);
      applyCategoryDelta(dayDoc.categories, 'expense', effectiveCategory, signedAmt, opSign);
    } else if (effectiveOpType === 'loss') {
      g.totalLoss = Math.max(0, roundMoney2((g.totalLoss || 0) + signedAmt));
      g.lossCount = Math.max(0, (g.lossCount || 0) + opSign);
      dayDoc.totalLoss = Math.max(0, roundMoney2((dayDoc.totalLoss || 0) + signedAmt));
      dayDoc.lossCount = Math.max(0, (dayDoc.lossCount || 0) + opSign);
      applyCategoryDelta(g.topCategories, 'loss', effectiveCategory, signedAmt, opSign);
      applyCategoryDelta(dayDoc.categories, 'loss', effectiveCategory, signedAmt, opSign);
    } else if (effectiveOpType === 'transfer') {
      g.totalTransfer = Math.max(0, roundMoney2((g.totalTransfer || 0) + signedAmt));
      g.transferCount = Math.max(0, (g.transferCount || 0) + opSign);
      dayDoc.totalTransfer = Math.max(0, roundMoney2((dayDoc.totalTransfer || 0) + signedAmt));
      dayDoc.transferCount = Math.max(0, (dayDoc.transferCount || 0) + opSign);
    }
    dayDoc.lastLedgerEntryId = entry.id;
    dayDoc.updatedAt = now;
    state.dirtyDates.add(targetDate);
  }

  // 3. Sales & Collection daily KPIs (sale, advance, courier_settlement & their reversals)
  const isSalesFlowOp =
    effectiveOpType === 'sale' ||
    effectiveOpType === 'advance' ||
    effectiveOpType === 'courier_settlement';

  if (isSalesFlowOp) {
    // If reversing and targetEntryForReversal was provided, negate the original entry's metrics.
    // Otherwise (normal post or reversal without target snapshot), sum lines directly (reversal lines are already inverted).
    const sourceEntry =
      entry.type === 'reversal' && targetEntryForReversal ? targetEntryForReversal : entry;
    const mult = entry.type === 'reversal' && targetEntryForReversal ? -1 : 1;

    let revPaisa = 0;
    let cogsPaisa = 0;
    let delHeldPaisa = 0;
    let delMarginPaisa = 0;
    let dueCreatedPaisa = 0;
    let courierDuePaisa = 0;
    let collectedPaisa = 0;

    for (const line of sourceEntry.lines || []) {
      const dr = toPaisa(line.debit);
      const cr = toPaisa(line.credit);
      if (line.coaCode === COA_CODES.SALES) revPaisa += (cr - dr) * mult;
      else if (line.coaCode === COA_CODES.COGS) cogsPaisa += (dr - cr) * mult;
      else if (line.coaCode === COA_CODES.DELIVERY_CHARGES_HELD) delHeldPaisa += (cr - dr) * mult;
      else if (
        line.coaCode === COA_CODES.DELIVERY_MARGIN ||
        line.coaCode === COA_CODES.DELIVERY_INCOME
      ) {
        delMarginPaisa += (cr - dr) * mult;
      } else if (line.coaCode === COA_CODES.CUSTOMER_DUE) {
        dueCreatedPaisa += (dr - cr) * mult;
      } else if (line.coaCode === COA_CODES.COURIER_RECEIVABLE) {
        courierDuePaisa += (dr - cr) * mult;
      }

      if (line.cashAccountId) {
        const cashDeltaPaisa = (dr - cr) * mult;
        collectedPaisa += cashDeltaPaisa;
        const prevAcc = dayDoc.collectedByAccount[line.cashAccountId] || 0;
        const nextAcc = roundMoney2((toPaisa(prevAcc) + cashDeltaPaisa) / 100);
        if (nextAcc === 0) {
          delete dayDoc.collectedByAccount[line.cashAccountId];
        } else {
          dayDoc.collectedByAccount[line.cashAccountId] = nextAcc;
        }
        g.collectedByAccount = g.collectedByAccount || {};
        const prevGAcc = g.collectedByAccount[line.cashAccountId] || 0;
        const nextGAcc = roundMoney2((toPaisa(prevGAcc) + cashDeltaPaisa) / 100);
        if (nextGAcc === 0) {
          delete g.collectedByAccount[line.cashAccountId];
        } else {
          g.collectedByAccount[line.cashAccountId] = nextGAcc;
        }
      }
    }

    dayDoc.productSalesRevenue = roundMoney2(
      (toPaisa(dayDoc.productSalesRevenue) + revPaisa) / 100
    );
    dayDoc.cogs = roundMoney2((toPaisa(dayDoc.cogs) + cogsPaisa) / 100);
    dayDoc.totalCollected = roundMoney2(
      (toPaisa(dayDoc.totalCollected) + collectedPaisa) / 100
    );
    dayDoc.deliveryHeldNet = roundMoney2(
      (toPaisa(dayDoc.deliveryHeldNet) + delHeldPaisa) / 100
    );
    dayDoc.deliveryMarginNet = roundMoney2(
      (toPaisa(dayDoc.deliveryMarginNet) + delMarginPaisa) / 100
    );
    dayDoc.courierDueNet = roundMoney2(
      (toPaisa(dayDoc.courierDueNet) + courierDuePaisa) / 100
    );
    dayDoc.dueCreatedNet = roundMoney2(
      (toPaisa(dayDoc.dueCreatedNet) + dueCreatedPaisa) / 100
    );

    g.productSalesRevenue = roundMoney2(
      (toPaisa(g.productSalesRevenue || 0) + revPaisa) / 100
    );
    g.cogs = roundMoney2((toPaisa(g.cogs || 0) + cogsPaisa) / 100);
    g.totalCollected = roundMoney2(
      (toPaisa(g.totalCollected || 0) + collectedPaisa) / 100
    );
    g.deliveryMarginNet = roundMoney2(
      (toPaisa(g.deliveryMarginNet || 0) + delMarginPaisa) / 100
    );
    g.dueCreatedNet = roundMoney2(
      (toPaisa(g.dueCreatedNet || 0) + dueCreatedPaisa) / 100
    );

    const isRecognizedOrderSale =
      sourceEntry.type === 'sale' &&
      sourceEntry.source?.type === 'order' &&
      Boolean(sourceEntry.source?.id) &&
      (sourceEntry.id.endsWith('_sale') || sourceEntry.category === 'Sales Recognition');

    if (isRecognizedOrderSale) {
      dayDoc.recognizedOrderCount = Math.max(0, (dayDoc.recognizedOrderCount || 0) + mult);
      g.recognizedOrderCount = Math.max(0, (g.recognizedOrderCount || 0) + mult);
      const grossProfitPaisa = Math.abs(revPaisa) - Math.abs(cogsPaisa);
      if (grossProfitPaisa < 0) {
        dayDoc.belowCostCount = Math.max(0, (dayDoc.belowCostCount || 0) + mult);
        g.belowCostCount = Math.max(0, (g.belowCostCount || 0) + mult);
      }
    }

    const brandKey = normalizeSubBrandCode(sourceEntry.sellingBrand || '') || 'SAT';
    const prevBrand: FinSummaryBrandRollup = dayDoc.byBrand[brandKey] || {
      sales: 0,
      cogs: 0,
      collected: 0,
      orders: 0,
    };
    const nextBrand: FinSummaryBrandRollup = {
      sales: roundMoney2((toPaisa(prevBrand.sales) + revPaisa) / 100),
      cogs: roundMoney2((toPaisa(prevBrand.cogs) + cogsPaisa) / 100),
      collected: roundMoney2((toPaisa(prevBrand.collected) + collectedPaisa) / 100),
      orders: Math.max(0, (prevBrand.orders || 0) + (isRecognizedOrderSale ? mult : 0)),
    };
    if (
      nextBrand.sales === 0 &&
      nextBrand.cogs === 0 &&
      nextBrand.collected === 0 &&
      nextBrand.orders === 0
    ) {
      delete dayDoc.byBrand[brandKey];
    } else {
      dayDoc.byBrand[brandKey] = nextBrand;
    }

    g.byBrand = g.byBrand || {};
    const prevGBrand: FinSummaryBrandRollup = g.byBrand[brandKey] || {
      sales: 0,
      cogs: 0,
      collected: 0,
      orders: 0,
    };
    const nextGBrand: FinSummaryBrandRollup = {
      sales: roundMoney2((toPaisa(prevGBrand.sales) + revPaisa) / 100),
      cogs: roundMoney2((toPaisa(prevGBrand.cogs) + cogsPaisa) / 100),
      collected: roundMoney2((toPaisa(prevGBrand.collected) + collectedPaisa) / 100),
      orders: Math.max(0, (prevGBrand.orders || 0) + (isRecognizedOrderSale ? mult : 0)),
    };
    if (
      nextGBrand.sales === 0 &&
      nextGBrand.cogs === 0 &&
      nextGBrand.collected === 0 &&
      nextGBrand.orders === 0
    ) {
      delete g.byBrand[brandKey];
    } else {
      g.byBrand[brandKey] = nextGBrand;
    }

    dayDoc.lastLedgerEntryId = entry.id;
    dayDoc.updatedAt = now;
    state.dirtyDates.add(targetDate);
  }
}

export async function readFinSummaryRefsInTransaction(
  txn: Transaction,
  dates: string[],
  now: number = Date.now()
): Promise<FinSummaryMutableState> {
  const uniqueDates = Array.from(new Set(dates.filter(Boolean)));
  const refs: Array<{ key: 'global' | string; ref: DocumentReference }> = [
    { key: 'global', ref: getFinSummaryGlobalRef() },
    ...uniqueDates.map((d) => ({ key: d, ref: getFinSummaryDailyRef(d) })),
  ];
  const snaps = await Promise.all(refs.map((r) => txn.get(r.ref)));
  const globalSnap = snaps[0] || null;
  const dailySnaps = new Map<string, DocumentSnapshot>();
  uniqueDates.forEach((d, idx) => {
    const snap = snaps[idx + 1];
    if (snap) dailySnaps.set(d, snap);
  });
  return createSummaryMutableState(globalSnap, dailySnaps, now);
}

export function writeFinSummaryStateInTransaction(
  txn: Transaction,
  state: FinSummaryMutableState
): void {
  if (state.globalDirty) {
    txn.set(getFinSummaryGlobalRef(), sanitizeSummaryData(state.global));
  }
  for (const dateIso of state.dirtyDates) {
    const dayDoc = state.dailyByDate.get(dateIso);
    if (dayDoc) {
      const withRef: FinDailySummaryDoc = {
        ...dayDoc,
        ...(dayDoc.lastLedgerEntryId || state.global.lastLedgerEntryId
          ? { lastLedgerEntryId: dayDoc.lastLedgerEntryId || state.global.lastLedgerEntryId }
          : {}),
      };
      txn.set(getFinSummaryDailyRef(dateIso), sanitizeSummaryData(withRef));
    }
  }
}

// ==========================================
// CONVERSION HELPERS (summary docs -> UI view models)
// ==========================================

export function summaryGlobalToLedgerAggregations(params: {
  globalDoc: FinGlobalSummaryDoc | null;
  typeFilter?: FinLedgerEntryType | 'all';
  categoryFilter?: string;
}): FinLedgerSummaryAggregationsLike {
  const g = params.globalDoc || buildEmptyGlobalSummary();
  const typeFilter = params.typeFilter || 'all';
  const catFilter = params.categoryFilter && params.categoryFilter !== 'all' ? params.categoryFilter : '';

  const allCats = Object.values(g.topCategories || {});
  if (catFilter) {
    const matchCats = allCats.filter(
      (c) =>
        c.category === catFilter &&
        (typeFilter === 'all' || c.type === typeFilter) &&
        c.totalAmount > 0 &&
        c.count > 0
    );
    const sumBy = (grp: FinCategoryGroup) =>
      matchCats.filter((c) => c.type === grp).reduce(
        (acc, item) => ({
          total: roundMoney2(acc.total + item.totalAmount),
          count: acc.count + item.count,
        }),
        { total: 0, count: 0 }
      );
    const inc = typeFilter === 'all' || typeFilter === 'income' ? sumBy('income') : { total: 0, count: 0 };
    const exp = typeFilter === 'all' || typeFilter === 'expense' ? sumBy('expense') : { total: 0, count: 0 };
    const los = typeFilter === 'all' || typeFilter === 'loss' ? sumBy('loss') : { total: 0, count: 0 };
    return {
      totalIncome: inc.total,
      incomeCount: inc.count,
      totalExpense: exp.total,
      expenseCount: exp.count,
      totalLoss: los.total,
      lossCount: los.count,
      totalTransfer: 0,
      transferCount: 0,
      topCategories: matchCats.sort((a, b) => b.totalAmount - a.totalAmount).slice(0, 6),
    };
  }

  const topCategories: FinCategoryTotalBreakdown[] = allCats
    .filter((c) => c.totalAmount > 0 && c.count > 0 && (typeFilter === 'all' || c.type === typeFilter))
    .sort((a, b) => b.totalAmount - a.totalAmount)
    .slice(0, 6);

  return {
    totalIncome: typeFilter === 'all' || typeFilter === 'income' ? roundMoney2(g.totalIncome || 0) : 0,
    incomeCount: typeFilter === 'all' || typeFilter === 'income' ? g.incomeCount || 0 : 0,
    totalExpense: typeFilter === 'all' || typeFilter === 'expense' ? roundMoney2(g.totalExpense || 0) : 0,
    expenseCount: typeFilter === 'all' || typeFilter === 'expense' ? g.expenseCount || 0 : 0,
    totalLoss: typeFilter === 'all' || typeFilter === 'loss' ? roundMoney2(g.totalLoss || 0) : 0,
    lossCount: typeFilter === 'all' || typeFilter === 'loss' ? g.lossCount || 0 : 0,
    totalTransfer: typeFilter === 'all' || typeFilter === 'transfer' ? roundMoney2(g.totalTransfer || 0) : 0,
    transferCount: typeFilter === 'all' || typeFilter === 'transfer' ? g.transferCount || 0 : 0,
    topCategories,
  };
}

export interface FinLedgerSummaryAggregationsLike {
  totalExpense: number;
  expenseCount: number;
  totalIncome: number;
  incomeCount: number;
  totalLoss: number;
  lossCount: number;
  totalTransfer: number;
  transferCount: number;
  topCategories: FinCategoryTotalBreakdown[];
}

export function summaryDailyDocsToLedgerAggregations(params: {
  dailyDocs: FinDailySummaryDoc[];
  typeFilter?: FinLedgerEntryType | 'all';
  categoryFilter?: string;
}): FinLedgerSummaryAggregationsLike {
  const typeFilter = params.typeFilter || 'all';
  const catFilter = params.categoryFilter && params.categoryFilter !== 'all' ? params.categoryFilter : '';
  const catAccum = new Map<string, FinCategoryTotalBreakdown>();

  let totalIncome = 0;
  let incomeCount = 0;
  let totalExpense = 0;
  let expenseCount = 0;
  let totalLoss = 0;
  let lossCount = 0;
  let totalTransfer = 0;
  let transferCount = 0;

  for (const d of params.dailyDocs) {
    if (!catFilter) {
      totalIncome = roundMoney2(totalIncome + (d.totalIncome || 0));
      incomeCount += d.incomeCount || 0;
      totalExpense = roundMoney2(totalExpense + (d.totalExpense || 0));
      expenseCount += d.expenseCount || 0;
      totalLoss = roundMoney2(totalLoss + (d.totalLoss || 0));
      lossCount += d.lossCount || 0;
      totalTransfer = roundMoney2(totalTransfer + (d.totalTransfer || 0));
      transferCount += d.transferCount || 0;
    }

    for (const [key, item] of Object.entries(d.categories || {})) {
      if (catFilter && item.category !== catFilter) continue;
      if (typeFilter !== 'all' && item.type !== typeFilter) continue;
      if (catFilter) {
        if (item.type === 'income') {
          totalIncome = roundMoney2(totalIncome + item.totalAmount);
          incomeCount += item.count;
        } else if (item.type === 'expense') {
          totalExpense = roundMoney2(totalExpense + item.totalAmount);
          expenseCount += item.count;
        } else if (item.type === 'loss') {
          totalLoss = roundMoney2(totalLoss + item.totalAmount);
          lossCount += item.count;
        }
      }
      const prev = catAccum.get(key) || {
        category: item.category,
        type: item.type,
        totalAmount: 0,
        count: 0,
      };
      prev.totalAmount = roundMoney2(prev.totalAmount + item.totalAmount);
      prev.count += item.count;
      catAccum.set(key, prev);
    }
  }

  const topCategories = Array.from(catAccum.values())
    .filter((c) => c.totalAmount > 0 && c.count > 0 && (typeFilter === 'all' || c.type === typeFilter))
    .sort((a, b) => b.totalAmount - a.totalAmount)
    .slice(0, 6);

  return {
    totalIncome: typeFilter === 'all' || typeFilter === 'income' ? totalIncome : 0,
    incomeCount: typeFilter === 'all' || typeFilter === 'income' ? incomeCount : 0,
    totalExpense: typeFilter === 'all' || typeFilter === 'expense' ? totalExpense : 0,
    expenseCount: typeFilter === 'all' || typeFilter === 'expense' ? expenseCount : 0,
    totalLoss: typeFilter === 'all' || typeFilter === 'loss' ? totalLoss : 0,
    lossCount: typeFilter === 'all' || typeFilter === 'loss' ? lossCount : 0,
    totalTransfer: typeFilter === 'all' || typeFilter === 'transfer' ? totalTransfer : 0,
    transferCount: typeFilter === 'all' || typeFilter === 'transfer' ? transferCount : 0,
    topCategories,
  };
}

// ==========================================
// MANUAL BOUNDED INTEGRITY CHECK HELPER (pure calculation over provided entries)
// ==========================================

export function computeBalanceIntegrityReportFromEntries(params: {
  entries: FinLedgerEntry[];
  accounts: FinAccount[];
  storedGlobal: FinGlobalSummaryDoc | null;
  startDate: string;
  endDate: string;
  openingDate: string;
  truncated: boolean;
}): FinBalanceIntegrityReport {
  const accountDeltasPaisa = new Map<string, number>();
  for (const a of params.accounts) {
    accountDeltasPaisa.set(a.id, 0);
  }

  let d1300 = 0;
  let d2100 = 0;
  let d2150 = 0;
  let d2300 = 0;
  let reversedCount = 0;
  const unbalancedEntries: FinBalanceIntegrityReport['unbalancedEntries'] = [];

  for (const entry of params.entries) {
    if (entry.type === 'reversal') reversedCount += 1;
    let entryDr = 0;
    let entryCr = 0;
    for (const line of entry.lines || []) {
      const dr = toPaisa(line.debit);
      const cr = toPaisa(line.credit);
      entryDr += dr;
      entryCr += cr;
      if (line.cashAccountId) {
        accountDeltasPaisa.set(
          line.cashAccountId,
          (accountDeltasPaisa.get(line.cashAccountId) || 0) + (dr - cr)
        );
      }
      if (line.coaCode === COA_CODES.COURIER_RECEIVABLE) d1300 += dr - cr;
      else if (line.coaCode === COA_CODES.CUSTOMER_ADVANCES) d2100 += cr - dr;
      else if (line.coaCode === COA_CODES.DELIVERY_CHARGES_HELD) d2150 += cr - dr;
      else if (line.coaCode === COA_CODES.COURIER_PAYABLE) d2300 += cr - dr;
    }
    if (entryDr !== entryCr) {
      unbalancedEntries.push({
        id: entry.id,
        date: entry.date,
        type: entry.type,
        totalDebits: roundMoney2(entryDr / 100),
        totalCredits: roundMoney2(entryCr / 100),
      });
    }
  }

  const fullRangeFromOpening = Boolean(
    params.openingDate && (!params.startDate || params.startDate <= params.openingDate) && !params.truncated
  );

  const accountChecks: FinBalanceIntegrityAccountCheck[] = params.accounts.map((acc) => {
    const delta = roundMoney2((accountDeltasPaisa.get(acc.id) || 0) / 100);
    // Note: Opening entries themselves credit equity & debit cashAccountId, so starting from opening entries
    // the sum of ledger cash deltas IS the theoretical balance! Compare against stored currentBalance when full range scanned.
    const computedFromRange = delta;
    const stored = roundMoney2(acc.currentBalance || 0);
    const drift = fullRangeFromOpening ? roundMoney2(stored - computedFromRange) : 0;
    return {
      accountId: acc.id,
      accountName: acc.name,
      storedCurrentBalance: stored,
      openingBalance: roundMoney2(acc.openingBalance || 0),
      ledgerDeltaInRange: delta,
      computedFromOpeningAndRange: computedFromRange,
      ledgerComputedBalance: computedFromRange,
      difference: drift,
      drift,
      hasDrift: fullRangeFromOpening && Math.abs(drift) >= 0.01,
    };
  });

  const g = params.storedGlobal || buildEmptyGlobalSummary();

  return {
    startDate: params.startDate,
    endDate: params.endDate,
    scannedEntries: params.entries.length,
    reversedEntriesInScan: reversedCount,
    truncated: params.truncated,
    fullRangeFromOpening,
    accountChecks,
    computedCoa: {
      coa1300Balance: roundMoney2(d1300 / 100),
      coa2100Balance: roundMoney2(d2100 / 100),
      coa2150Balance: roundMoney2(d2150 / 100),
      coa2300Balance: roundMoney2(d2300 / 100),
    },
    storedGlobalSummary: {
      coa1300Balance: roundMoney2(g.coa1300Balance || 0),
      coa2100Balance: roundMoney2(g.coa2100Balance || 0),
      coa2150Balance: roundMoney2(g.coa2150Balance || 0),
      coa2300Balance: roundMoney2(g.coa2300Balance || 0),
    },
    unbalancedEntriesCount: unbalancedEntries.length,
    unbalancedEntries,
    checkedAt: Date.now(),
  };
}

export async function fetchBoundedLedgerForIntegrityOrRebuild(params: {
  startDate: string;
  endDate: string;
  maxDocs?: number;
}): Promise<{ entries: FinLedgerEntry[]; truncated: boolean }> {
  const cap = Math.min(Math.max(10, Number(params.maxDocs || FIN_SUMMARY_REBUILD_MAX_LEDGER_DOCS)), 500);
  try {
    const q = query(
      collection(db, 'fin_ledger'),
      where('date', '>=', params.startDate),
      where('date', '<=', params.endDate),
      orderBy('date', 'desc'),
      orderBy('createdAt', 'desc'),
      limit(cap + 1)
    );
    const snap = await getDocs(q);
    const truncated = snap.docs.length > cap;
    const entries = snap.docs
      .slice(0, cap)
      .map((d) => ({ ...(d.data() as FinLedgerEntry), id: d.id }));
    return { entries, truncated };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'fin_ledger');
  }
}

export function enumerateDateRangeIso(startIso: string, endIso: string, maxDays = FIN_SUMMARY_MAX_DAILY_DOCS): string[] {
  if (!startIso || !endIso || startIso > endIso) return [];
  const start = new Date(`${startIso}T12:00:00Z`);
  const end = new Date(`${endIso}T12:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return [];
  const out: string[] = [];
  const cur = new Date(start.getTime());
  while (cur.getTime() <= end.getTime() && out.length < maxDays) {
    out.push(getDhakaIsoDate(cur));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}

export async function readOneFinSummaryDoc(ref: DocumentReference): Promise<DocumentSnapshot> {
  return getDoc(ref);
}
