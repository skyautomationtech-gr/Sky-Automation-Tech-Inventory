import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  where,
  writeBatch,
} from '../firebase/meteredFirestore';
import { db } from '../firebase/config';
import { handleFirestoreError, OperationType, sanitizeData } from '../firebase/sessionProfile';
import { getDhakaIsoDate } from '../utils/dhakaDate';
import type {
  FinAuditEntry,
  FinBalanceIntegrityReport,
  FinLedgerEntry,
  UserProfile,
} from '../types';
import { COA_CODES } from './chartOfAccounts';
import { FIN_COLLECTIONS, invalidateFinCache } from './finDb';
import {
  applyLedgerEntryToSummaryState,
  createSummaryMutableState,
  getFinSummaryDailyRef,
  getFinSummaryGlobalRef,
} from './finSummary';

function buildRandomSuffix(): string {
  return Math.random().toString(36).slice(2, 8);
}

export interface RecomputeBalancesPreview {
  accountChanges: Array<{
    accountId: string;
    accountName: string;
    beforeStored: number;
    ledgerComputed: number;
    drift: number;
    willDeactivateCash: boolean;
  }>;
  coaComparison: {
    before: FinBalanceIntegrityReport['storedGlobalSummary'];
    after: FinBalanceIntegrityReport['computedCoa'];
  };
  scannedEntries: number;
  startDate: string;
  endDate: string;
}

export function buildRecomputeBalancesPreview(
  report: FinBalanceIntegrityReport
): RecomputeBalancesPreview {
  if (!report.fullRangeFromOpening || report.truncated) {
    throw new Error(
      'Balance recomputation requires an untruncated scan starting from Opening Date (2026-12-01).'
    );
  }
  const accountChanges = report.accountChecks
    .filter((c) => c.hasDrift || (c.accountId === 'cash_in_hand' && c.ledgerComputedBalance === 0))
    .map((c) => ({
      accountId: c.accountId,
      accountName: c.accountName,
      beforeStored: c.storedCurrentBalance,
      ledgerComputed: c.ledgerComputedBalance,
      drift: c.drift,
      willDeactivateCash: c.accountId === 'cash_in_hand' && c.ledgerComputedBalance === 0,
    }));

  return {
    accountChanges,
    coaComparison: {
      before: report.storedGlobalSummary,
      after: report.computedCoa,
    },
    scannedEntries: report.scannedEntries,
    startDate: report.startDate,
    endDate: report.endDate,
  };
}

/**
 * Recomputes stored `fin_accounts.currentBalance` & `fin_summary` from a full bounded ledger scan,
 * appending a ৳0.01 self-cancelling verification marker so Firestore rules validate ledger-backed updates atomically.
 */
export async function applyRecomputeBalancesBatch(params: {
  report: FinBalanceIntegrityReport;
  reason: string;
  user: Pick<UserProfile, 'id' | 'email' | 'name'>;
}): Promise<{ updatedAccounts: number; updatedDailyDocs: number }> {
  const { report, user } = params;
  const cleanReason =
    params.reason.trim() || 'Recompute account & summary balances from immutable ledger entries';
  if (!report.fullRangeFromOpening || report.truncated) {
    throw new Error(
      'Cannot recompute balances from a partial or truncated scan. Scan from 2026-12-01 with full entries.'
    );
  }

  const now = Date.now();
  const markerLedgerId = `led_balrecomp_${now}_${buildRandomSuffix()}`;

  // Fetch bounded entries again to rebuild fin_summary docs deterministically alongside accounts
  const snap = await getDocs(
    query(
      collection(db, FIN_COLLECTIONS.LEDGER),
      where('date', '>=', report.startDate),
      where('date', '<=', report.endDate),
      orderBy('date', 'desc'),
      orderBy('createdAt', 'desc'),
      limit(500)
    )
  );
  const entries = snap.docs.map((d) => ({ ...(d.data() as FinLedgerEntry), id: d.id }));
  const byId = new Map<string, FinLedgerEntry>(entries.map((e) => [e.id, e]));
  const chronological = [...entries].sort(
    (a, b) => a.date.localeCompare(b.date) || (a.createdAt || 0) - (b.createdAt || 0)
  );
  const summaryState = createSummaryMutableState(null, new Map(), now);
  for (const entry of chronological) {
    const target = entry.reversesEntryId ? byId.get(entry.reversesEntryId) || null : null;
    applyLedgerEntryToSummaryState({
      state: summaryState,
      entry,
      targetEntryForReversal: target,
      now,
    });
  }

  const markerEntry: FinLedgerEntry = {
    id: markerLedgerId,
    date: getDhakaIsoDate(new Date(now)),
    type: 'adjustment',
    amount: 0.01,
    category: 'Balance Recompute Marker',
    description: `Balance recompute verification (${report.startDate}..${report.endDate}): ${cleanReason}`.slice(
      0,
      390
    ),
    lines: [
      {
        coaCode: COA_CODES.OPENING_ADJUSTMENT,
        coaName: 'Opening Adjustment',
        category: 'equity',
        debit: 0.01,
        credit: 0,
        memo: 'Recompute ledger verification marker',
      },
      {
        coaCode: COA_CODES.OPENING_ADJUSTMENT,
        coaName: 'Opening Adjustment',
        category: 'equity',
        debit: 0,
        credit: 0.01,
        memo: 'Recompute ledger verification marker (self-cancelling)',
      },
    ],
    totalDebit: 0.01,
    totalCredit: 0.01,
    accountIds: [],
    isPreOpening: true,
    isOpening: true,
    source: {
      type: 'system',
      id: `balrecomp_${now}`,
      note: cleanReason.slice(0, 200),
    },
    createdAt: now,
    createdBy: user.id,
    createdByName: user.name || user.email || 'Super Admin',
  };

  summaryState.global.lastLedgerEntryId = markerLedgerId;
  summaryState.global.rebuiltAt = now;
  summaryState.global.rebuiltFromDate = report.startDate;
  summaryState.global.rebuiltToDate = report.endDate;
  summaryState.global.updatedAt = now;

  const batch = writeBatch(db);
  batch.set(doc(db, FIN_COLLECTIONS.LEDGER, markerLedgerId), sanitizeData(markerEntry));

  let updatedAccounts = 0;
  for (const chk of report.accountChecks) {
    const shouldDeactivateCash = chk.accountId === 'cash_in_hand' && chk.ledgerComputedBalance === 0;
    if (chk.hasDrift || shouldDeactivateCash) {
      batch.update(doc(db, FIN_COLLECTIONS.ACCOUNTS, chk.accountId), {
        currentBalance: chk.ledgerComputedBalance,
        lastLedgerEntryId: markerLedgerId,
        ...(shouldDeactivateCash
          ? {
              active: false,
              note: 'Disabled — all cash payments deposit directly to City Bank',
            }
          : {}),
        updatedAt: now,
        updatedBy: user.id,
      });
      updatedAccounts += 1;
    }
  }

  batch.set(getFinSummaryGlobalRef(), sanitizeData(summaryState.global));

  let updatedDailyDocs = 0;
  for (const dIso of summaryState.dirtyDates) {
    if (updatedDailyDocs >= 350) break;
    const dayDoc = summaryState.dailyByDate.get(dIso);
    if (dayDoc) {
      batch.set(
        getFinSummaryDailyRef(dIso),
        sanitizeData({
          ...dayDoc,
          lastLedgerEntryId: markerLedgerId,
          updatedAt: now,
        })
      );
      updatedDailyDocs += 1;
    }
  }

  const audit: FinAuditEntry = {
    id: `audit_recompute_${now}_${buildRandomSuffix()}`,
    action: 'BALANCE_RECOMPUTED',
    targetCollection: FIN_COLLECTIONS.ACCOUNTS,
    targetId: 'all',
    summary: `Recomputed ${updatedAccounts} account balances & ${updatedDailyDocs} daily summaries from ${entries.length} ledger entries: ${cleanReason.slice(
      0,
      140
    )}`,
    details: {
      reason: cleanReason,
      scannedEntries: entries.length,
      markerLedgerId,
      accountDrifts: report.accountChecks.filter((c) => c.hasDrift).map((c) => ({
        accountId: c.accountId,
        storedBefore: c.storedCurrentBalance,
        recomputed: c.ledgerComputedBalance,
      })),
    },
    actorUid: user.id,
    actorEmail: user.email || '',
    actorName: user.name || user.email || 'Super Admin',
    createdAt: now,
  };
  batch.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));

  try {
    await batch.commit();
    invalidateFinCache(['accounts', 'summaryGlobal', 'summaryDaily', 'aggregations']);
    return { updatedAccounts, updatedDailyDocs };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, FIN_COLLECTIONS.ACCOUNTS);
  }
}
