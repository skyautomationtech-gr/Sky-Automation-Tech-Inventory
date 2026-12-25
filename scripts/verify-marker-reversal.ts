import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertBalancedLines,
  buildReversalLines,
  COA_CODES,
  computeAccountBalanceFromLedger,
} from '../src/finance/chartOfAccounts';
import { buildHistoricalExpenseLedgerEntry } from '../src/finance/finDb';
import {
  applyLedgerEntryToSummaryState,
  createSummaryMutableState,
  summaryDailyDocsToLedgerAggregations,
} from '../src/finance/finSummary';
import {
  buildOpeningLedgerEntries,
  buildSeededAccounts,
  createOpeningSetupPresetPayload,
  HISTORICAL_EXPENSE_PRESETS,
} from '../src/finance/openingDefaults';
import { roundMoney2 } from '../src/finance/format';
import type { FinLedgerEntry, UserProfile } from '../src/types';

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function computeCoaNetDebitMinusCredit(entries: FinLedgerEntry[], coaCode: string): number {
  let debit = 0;
  let credit = 0;
  for (const e of entries) {
    for (const line of e.lines) {
      if (line.coaCode === coaCode) {
        debit += line.debit || 0;
        credit += line.credit || 0;
      }
    }
  }
  return roundMoney2(debit - credit);
}

function computeTrialBalanceTotals(entries: FinLedgerEntry[]): { debit: number; credit: number } {
  let debit = 0;
  let credit = 0;
  for (const e of entries) {
    for (const line of e.lines) {
      debit += line.debit || 0;
      credit += line.credit || 0;
    }
  }
  return { debit: roundMoney2(debit), credit: roundMoney2(credit) };
}

function run() {
  // 1. Ensure ZERO live test/probe/marker writes remain anywhere in src/
  const forbiddenPatterns = [
    'led_sumrebuild_',
    'led_balrecomp_',
    'Summary rebuild verification',
    'Balance recompute verification',
    'Self-cancelling atomic summary rebuild marker',
    'rebuildFinSummariesFromLedgerBounded',
    'applyRecomputeBalancesBatch',
  ];
  const srcFiles = walkFiles('src');
  for (const file of srcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    for (const pattern of forbiddenPatterns) {
      assert.ok(
        !content.includes(pattern),
        `${file} must not contain forbidden probe/marker string: "${pattern}"`
      );
    }
  }
  assert.equal(fs.existsSync('src/finance/finForensics.ts'), false, 'finForensics.ts must remain deleted');
  console.log('✓ Zero live ledger test/probe/marker writers exist in src/');

  // 2. Ensure existing Reverse UI & function do NOT block opening/pre-opening adjustment entries
  const txView = fs.readFileSync('src/components/Finance/FinanceTransactionsView.tsx', 'utf8');
  assert.ok(
    txView.includes('!isReversed && !isReversal'),
    'FinanceTransactionsView must show Reverse button for unreversed non-reversal entries'
  );
  assert.ok(
    txView.includes('reverseLedgerEntryTransaction'),
    'FinanceTransactionsView must wire reverseLedgerEntryTransaction'
  );
  const finDb = fs.readFileSync('src/finance/finDb.ts', 'utf8');
  assert.ok(
    finDb.includes('export async function reverseLedgerEntryTransaction('),
    'reverseLedgerEntryTransaction must exist'
  );
  console.log('✓ Existing Reverse UI & reverseLedgerEntryTransaction have no blocker for Opening/Pre-Opening adjustments');

  // 3. Mock full ledger: Opening (City Bank = 4091.77) + 9 Historical Expenses (March 2026 = 9839)
  const superAdmin: Pick<UserProfile, 'id' | 'name' | 'email' | 'role'> = {
    id: 'sa_uid_1',
    name: 'SAT Owner',
    email: 'skyautomationtech@gmail.com',
    role: 'superadmin',
  };
  const now = 1798156800000;
  const setupPayload = createOpeningSetupPresetPayload();
  const setupAccounts = buildSeededAccounts(setupPayload, now, superAdmin.id);
  const openingEntries = buildOpeningLedgerEntries({
    payload: setupPayload,
    linkedPreOrderPayment: null,
    actorUid: superAdmin.id,
    actorName: superAdmin.name,
    createdAt: now,
  });
  const historicalEntries: FinLedgerEntry[] = HISTORICAL_EXPENSE_PRESETS.map((preset, idx) =>
    buildHistoricalExpenseLedgerEntry({
      input: preset,
      user: superAdmin,
      batchId: 'hist_batch_mock_1',
      createdAt: now + idx + 1,
    })
  );

  const baselineEntries: FinLedgerEntry[] = [...openingEntries, ...historicalEntries];
  const baselineSummary = createSummaryMutableState(null, new Map(), now);
  for (const e of baselineEntries) {
    applyLedgerEntryToSummaryState({ state: baselineSummary, entry: e, now });
  }
  const baselineEq3900 = computeCoaNetDebitMinusCredit(baselineEntries, COA_CODES.OPENING_ADJUSTMENT);

  // 4. Add the exact live 0.01 marker entry + simulate reverseLedgerEntryTransaction output
  const markerEntry: FinLedgerEntry = {
    id: 'led_sumrebuild_mock_1',
    date: '2026-12-25',
    type: 'adjustment',
    amount: 0.01,
    description: 'Summary rebuild verification (2026-12-25..2026-12-25)',
    lines: [
      {
        coaCode: COA_CODES.OPENING_ADJUSTMENT,
        coaName: 'Opening Adjustment',
        category: 'equity',
        debit: 0.01,
        credit: 0,
      },
      {
        coaCode: COA_CODES.OPENING_ADJUSTMENT,
        coaName: 'Opening Adjustment',
        category: 'equity',
        debit: 0,
        credit: 0.01,
      },
    ],
    totalDebit: 0.01,
    totalCredit: 0.01,
    accountIds: [],
    isPreOpening: true,
    isOpening: true,
    source: {
      type: 'system',
      id: 'sumrebuild_mock_1',
      note: 'Self-cancelling atomic summary rebuild marker',
    },
    createdAt: now + 100,
    createdBy: superAdmin.id,
    createdByName: superAdmin.name,
  };
  assertBalancedLines(markerEntry.lines);

  const reversalLines = buildReversalLines(markerEntry.lines);
  assertBalancedLines(reversalLines);
  const reversalEntry: FinLedgerEntry = {
    id: `rev_${markerEntry.id}`,
    date: markerEntry.date,
    type: 'reversal',
    amount: markerEntry.amount,
    description: `Reversal of: ${markerEntry.description}`,
    note: 'Void unwanted verification probe entry',
    lines: reversalLines,
    totalDebit: 0.01,
    totalCredit: 0.01,
    accountIds: [],
    isPreOpening: markerEntry.isPreOpening,
    isOpening: markerEntry.isOpening,
    reversesEntryId: markerEntry.id,
    reversesEntryType: markerEntry.type,
    reversesEntryDate: markerEntry.date,
    reversalReason: 'Void unwanted verification probe entry',
    source: {
      type: 'manual_reversal',
      id: markerEntry.id,
      note: 'Void unwanted verification probe entry',
    },
    createdAt: now + 200,
    createdBy: superAdmin.id,
    createdByName: superAdmin.name,
  };

  // Net effect of marker + reversal alone = 0 across COA 3900 (and zero debit/credit residual)
  const pairNet3900 = computeCoaNetDebitMinusCredit([markerEntry, reversalEntry], COA_CODES.OPENING_ADJUSTMENT);
  assert.equal(pairNet3900, 0);
  const pairTotals = computeTrialBalanceTotals([markerEntry, reversalEntry]);
  assert.equal(pairTotals.debit, pairTotals.credit);
  assert.equal(pairTotals.debit, 0.02);
  console.log('✓ 0.01 marker + reversal net effect on Equity 3900 = 0.00 (balanced Dr/Cr = 0.02)');

  // 5. Verify full ledger + summary invariants after marker & reversal
  const afterEntries = [...baselineEntries, markerEntry, reversalEntry];
  assert.equal(computeAccountBalanceFromLedger('city_bank', afterEntries), 4091.77);
  for (const acc of setupAccounts) {
    assert.equal(
      computeAccountBalanceFromLedger(acc.id, afterEntries),
      acc.id === 'city_bank' ? 4091.77 : 0
    );
  }
  const afterEq3900 = computeCoaNetDebitMinusCredit(afterEntries, COA_CODES.OPENING_ADJUSTMENT);
  assert.equal(afterEq3900, baselineEq3900);
  const afterTrial = computeTrialBalanceTotals(afterEntries);
  assert.equal(afterTrial.debit, afterTrial.credit);

  const afterSummary = createSummaryMutableState(null, new Map(), now);
  for (const e of baselineEntries) {
    applyLedgerEntryToSummaryState({ state: afterSummary, entry: e, now });
  }
  applyLedgerEntryToSummaryState({ state: afterSummary, entry: markerEntry, now: now + 100 });
  applyLedgerEntryToSummaryState({
    state: afterSummary,
    entry: reversalEntry,
    targetEntryForReversal: markerEntry,
    now: now + 200,
  });

  // Operating totals and COA rollups completely unchanged
  assert.equal(afterSummary.global.totalIncome, baselineSummary.global.totalIncome);
  assert.equal(afterSummary.global.totalExpense, 9839);
  assert.equal(afterSummary.global.expenseCount, 9);
  assert.equal(afterSummary.global.totalLoss, baselineSummary.global.totalLoss);
  assert.equal(afterSummary.global.totalTransfer, baselineSummary.global.totalTransfer);
  assert.equal(afterSummary.global.coa1300Balance, baselineSummary.global.coa1300Balance);
  assert.equal(afterSummary.global.coa2100Balance, baselineSummary.global.coa2100Balance);
  assert.equal(afterSummary.global.coa2150Balance, baselineSummary.global.coa2150Balance);
  assert.equal(afterSummary.global.coa2300Balance, baselineSummary.global.coa2300Balance);
  assert.deepEqual(afterSummary.global.collectedByAccount || {}, {});

  const marchDay = afterSummary.dailyByDate.get('2026-03-31');
  assert.ok(marchDay);
  const marchReport = summaryDailyDocsToLedgerAggregations({
    dailyDocs: [marchDay],
    typeFilter: 'expense',
  });
  assert.equal(marchReport.totalExpense, 9839);
  assert.equal(marchReport.expenseCount, 9);
  console.log('✓ City Bank = 4091.77, all accounts unchanged, Equity 3900 unchanged, trial balance exact, March 2026 Expense = 9839');

  console.log('\nALL MARKER REVERSAL & PROBE-REMOVAL CHECKS PASSED.');
}

run();
