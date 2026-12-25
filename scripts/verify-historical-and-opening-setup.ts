import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  assertBalancedLines,
  COA_CODES,
  computeAccountBalanceFromLedger,
} from '../src/finance/chartOfAccounts';
import {
  assertFinSuperAdminUser,
  buildHistoricalExpenseLedgerEntry,
  evaluateOpeningSetupPresetGuard,
  isFinSuperAdminUser,
  toHistoricalLedgerId,
} from '../src/finance/finDb';
import {
  applyLedgerEntryToSummaryState,
  computeBalanceIntegrityReportFromEntries,
  createSummaryMutableState,
  summaryDailyDocsToLedgerAggregations,
} from '../src/finance/finSummary';
import {
  buildOpeningLedgerEntries,
  buildSeededAccounts,
  createDefaultOpeningPayload,
  createOpeningSetupPresetPayload,
  HISTORICAL_EXPENSE_APPROX_NOTE,
  HISTORICAL_EXPENSE_DEFAULT_DATE,
  HISTORICAL_EXPENSE_DEFAULT_OWNER,
  HISTORICAL_EXPENSE_PRESETS,
  OPENING_SETUP_CITY_BANK_BALANCE,
  OPENING_SETUP_DATE,
} from '../src/finance/openingDefaults';
import { roundMoney2 } from '../src/finance/format';
import type { FinLedgerEntry, UserProfile } from '../src/types';

function run() {
  const superAdmin: Pick<UserProfile, 'id' | 'name' | 'email' | 'role'> = {
    id: 'sa_uid_1',
    name: 'SAT Owner',
    email: 'skyautomationtech@gmail.com',
    role: 'superadmin',
  };

  const staffUser = {
    id: 'staff_1',
    name: 'Staff Member',
    email: 'staff@example.com',
    role: 'staff' as const,
  };

  const adminUser = {
    id: 'admin_1',
    name: 'Admin Member',
    email: 'admin@example.com',
    role: 'admin' as const,
  };

  // 1. Existing default opening payload preserved for legacy tests
  const legacyDefault = createDefaultOpeningPayload();
  assert.equal(legacyDefault.openingDate, '2026-12-01');
  assert.equal(legacyDefault.cityBankBalance, 2117.27);
  console.log('✓ Existing createDefaultOpeningPayload() invariants preserved');

  // 2. Super Admin RBAC check
  assert.equal(isFinSuperAdminUser(superAdmin), true);
  assert.equal(isFinSuperAdminUser({ role: 'super_admin' as any, email: 'x@y.com' }), true);
  assert.equal(isFinSuperAdminUser({ role: 'staff', email: 'skyautomationtech@gmail.com' }), true);
  assert.equal(isFinSuperAdminUser(staffUser), false);
  assert.equal(isFinSuperAdminUser(adminUser), false);
  assert.equal(isFinSuperAdminUser(null), false);
  assert.doesNotThrow(() => assertFinSuperAdminUser(superAdmin));
  assert.throws(() => assertFinSuperAdminUser(staffUser));
  assert.throws(() => assertFinSuperAdminUser(adminUser));
  console.log('✓ Super Admin-only guard blocks non-superadmin users');

  // 3. 9 Historical expense presets check
  assert.equal(HISTORICAL_EXPENSE_PRESETS.length, 9);
  const presetSum = roundMoney2(
    HISTORICAL_EXPENSE_PRESETS.reduce((sum, p) => sum + p.amount, 0)
  );
  assert.equal(presetSum, 9839);
  for (const p of HISTORICAL_EXPENSE_PRESETS) {
    assert.equal(p.date, '2026-03-31');
    assert.equal(p.date, HISTORICAL_EXPENSE_DEFAULT_DATE);
    assert.equal(p.owner, 'SAT');
    assert.equal(p.owner, HISTORICAL_EXPENSE_DEFAULT_OWNER);
    assert.equal(p.note, HISTORICAL_EXPENSE_APPROX_NOTE);
  }
  assert.deepEqual(
    HISTORICAL_EXPENSE_PRESETS.map((p) => p.amount),
    [1581, 1585, 1000, 500, 400, 390, 360, 1670, 2353]
  );
  console.log('✓ 9 Historical expense presets match exact values, total = 9839');

  // 4. Historical ledger entry structure, zero account impact, balanced Dr/Cr (3900)
  const now = 1798156800000;
  const histEntries: FinLedgerEntry[] = HISTORICAL_EXPENSE_PRESETS.map((preset, idx) =>
    buildHistoricalExpenseLedgerEntry({
      input: preset,
      user: superAdmin,
      batchId: 'hist_batch_test_1',
      createdAt: now + idx,
    })
  );

  // Idempotent ledger ID generation (no double hist_ prefix)
  assert.equal(toHistoricalLedgerId('hist_2026_03_redotpay'), 'hist_2026_03_redotpay');
  assert.equal(toHistoricalLedgerId('2026_03_redotpay'), 'hist_2026_03_redotpay');

  let totalHistDr = 0;
  let totalHistCr = 0;
  let totalCoa3900Cr = 0;
  for (const entry of histEntries) {
    assert.equal(entry.type, 'expense');
    assert.deepEqual(entry.accountIds, []);
    assert.equal(entry.isHistorical, true);
    assert.equal(entry.isPreOpening, true);
    assert.equal(entry.isOpening, false);
    assert.equal(entry.historicalDateApprox, true);
    assert.equal(entry.affectsBalance, false);
    assert.equal(entry.date, '2026-03-31');
    assert.equal(entry.sellingBrand, 'SAT');
    assert.ok(entry.note?.includes('তারিখ আনুমানিক'));
    assert.equal(entry.lines.length, 2);
    assert.equal(entry.lines[0].cashAccountId, undefined);
    assert.equal(entry.lines[1].cashAccountId, undefined);
    assert.equal(entry.lines[1].coaCode, COA_CODES.OPENING_ADJUSTMENT);
    const totals = assertBalancedLines(entry.lines);
    totalHistDr = roundMoney2(totalHistDr + totals.totalDebit);
    totalHistCr = roundMoney2(totalHistCr + totals.totalCredit);
    totalCoa3900Cr = roundMoney2(totalCoa3900Cr + entry.lines[1].credit);
  }
  assert.equal(totalHistDr, 9839);
  assert.equal(totalHistCr, 9839);
  assert.equal(totalCoa3900Cr, 9839);
  console.log('✓ All 9 historical entries balanced Dr Expense / Cr 3900 with zero cashAccountId');

  // 5. Idempotency simulation: running batch twice skips all duplicates
  const store = new Map<string, FinLedgerEntry>();
  const simulateBatch = (inputs: typeof HISTORICAL_EXPENSE_PRESETS) => {
    let posted = 0;
    let skipped = 0;
    for (const row of inputs) {
      const id = toHistoricalLedgerId(row.idempotencyKey);
      if (store.has(id)) {
        skipped += 1;
        continue;
      }
      store.set(
        id,
        buildHistoricalExpenseLedgerEntry({
          input: row,
          user: superAdmin,
          batchId: 'sim_batch',
          createdAt: now,
        })
      );
      posted += 1;
    }
    return { posted, skipped };
  };
  const firstRun = simulateBatch(HISTORICAL_EXPENSE_PRESETS);
  const secondRun = simulateBatch(HISTORICAL_EXPENSE_PRESETS);
  assert.deepEqual(firstRun, { posted: 9, skipped: 0 });
  assert.deepEqual(secondRun, { posted: 0, skipped: 9 });
  assert.equal(store.size, 9);
  console.log('✓ Idempotent batch prevents duplicates on double-click/rerun');

  // 6. Opening Setup preset (City Bank = 4091.77, date = 2026-12-25)
  const setupPayload = createOpeningSetupPresetPayload();
  assert.equal(setupPayload.openingDate, '2026-12-25');
  assert.equal(setupPayload.openingDate, OPENING_SETUP_DATE);
  assert.equal(setupPayload.cityBankBalance, 4091.77);
  assert.equal(setupPayload.cityBankBalance, OPENING_SETUP_CITY_BANK_BALANCE);
  assert.equal(setupPayload.investmentAmount, 0);
  assert.equal(setupPayload.customerAdvanceAmount, 0);
  assert.equal(setupPayload.cashInHandBalance, 0);
  assert.equal(setupPayload.bkashBalance, 0);
  assert.equal(setupPayload.nagadBalance, 0);
  assert.equal(setupPayload.rocketBalance, 0);
  assert.equal(setupPayload.redotpayBalance, 0);
  assert.equal(setupPayload.expenses.length, 0);
  assert.equal(setupPayload.losses.length, 0);
  assert.equal(setupPayload.sakibulAmount, null);

  const setupAccounts = buildSeededAccounts(setupPayload, now, superAdmin.id);
  const totalSeededBalance = roundMoney2(
    setupAccounts.reduce((sum, a) => sum + a.currentBalance, 0)
  );
  assert.equal(setupAccounts.find((a) => a.id === 'city_bank')?.currentBalance, 4091.77);
  assert.equal(totalSeededBalance, 4091.77);

  const setupLedgerEntries = buildOpeningLedgerEntries({
    payload: setupPayload,
    linkedPreOrderPayment: null,
    actorUid: superAdmin.id,
    actorName: superAdmin.name,
    createdAt: now,
  });
  assert.equal(setupLedgerEntries.length, 1);
  assert.equal(setupLedgerEntries[0].type, 'opening');
  assert.equal(setupLedgerEntries[0].isOpening, true);
  assert.equal(setupLedgerEntries[0].date, '2026-12-25');
  assert.equal(setupLedgerEntries[0].totalDebit, 4091.77);
  assert.equal(setupLedgerEntries[0].totalCredit, 4091.77);
  assertBalancedLines(setupLedgerEntries[0].lines);
  assert.ok(setupLedgerEntries[0].lines[0].memo?.includes('2026-12-25'));

  // Combined ledger: Opening + 9 Historical -> City Bank stays EXACT 4091.77
  const combinedEntries = [...setupLedgerEntries, ...histEntries];
  assert.equal(computeAccountBalanceFromLedger('city_bank', combinedEntries), 4091.77);
  for (const acc of setupAccounts) {
    if (acc.id === 'city_bank') {
      assert.equal(computeAccountBalanceFromLedger(acc.id, combinedEntries), 4091.77);
    } else {
      assert.equal(computeAccountBalanceFromLedger(acc.id, combinedEntries), 0);
    }
  }
  console.log('✓ Opening Setup preset produces exact 1 entry (4091.77) and historical entries touch 0 balances');

  // 7. Summary reporting: March 2026 expense = 9839; isOpening:true stays excluded
  const summaryState = createSummaryMutableState(null, new Map(), now);
  for (const entry of combinedEntries) {
    applyLedgerEntryToSummaryState({ state: summaryState, entry, now });
  }
  // Also add an isOpening:true expense entry to prove it stays excluded
  const openingExcludedExp: FinLedgerEntry = {
    id: 'opening_exp_excluded_test',
    date: '2026-03-31',
    type: 'expense',
    amount: 777,
    category: 'Other',
    description: 'Opening expense should remain excluded',
    lines: [
      { coaCode: '5900', coaName: 'Other', category: 'expense', debit: 777, credit: 0 },
      { coaCode: '3900', coaName: 'Opening Adjustment', category: 'equity', debit: 0, credit: 777 },
    ],
    totalDebit: 777,
    totalCredit: 777,
    accountIds: [],
    isPreOpening: true,
    isOpening: true,
    source: { type: 'opening_wizard', id: 'test' },
    createdAt: now + 99,
    createdBy: superAdmin.id,
    createdByName: superAdmin.name,
  };
  applyLedgerEntryToSummaryState({ state: summaryState, entry: openingExcludedExp, now });

  const marchDayDoc = summaryState.dailyByDate.get('2026-03-31');
  assert.ok(marchDayDoc, 'March 2026 daily summary doc must exist');
  assert.equal(marchDayDoc.totalExpense, 9839);
  assert.equal(marchDayDoc.expenseCount, 9);
  assert.equal(summaryState.global.totalExpense, 9839);
  assert.equal(summaryState.global.expenseCount, 9);
  assert.deepEqual(summaryState.global.collectedByAccount || {}, {});

  const marchReport = summaryDailyDocsToLedgerAggregations({
    dailyDocs: [marchDayDoc],
    typeFilter: 'expense',
  });
  assert.equal(marchReport.totalExpense, 9839);
  assert.equal(marchReport.expenseCount, 9);

  // Integrity check confirms zero drift & zero unbalanced entries
  const integrity = computeBalanceIntegrityReportFromEntries({
    entries: combinedEntries,
    accounts: setupAccounts,
    storedGlobal: summaryState.global,
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    openingDate: '2026-12-25',
    truncated: false,
  });
  assert.equal(integrity.unbalancedEntriesCount, 0);
  for (const check of integrity.accountChecks) {
    assert.equal(check.hasDrift, false, `Unexpected drift on ${check.accountId}`);
    assert.equal(check.drift, 0);
  }
  console.log('✓ March 2026 Expense report = 9839, isOpening:true excluded, trial balance & integrity clean');

  // 8. Opening Setup preset safety guards
  assert.equal(
    evaluateOpeningSetupPresetGuard({
      settings: { openingConfirmed: false },
      accounts: [],
      user: superAdmin,
    }).canConfirm,
    true
  );
  assert.equal(
    evaluateOpeningSetupPresetGuard({
      settings: { openingConfirmed: false },
      accounts: [{ id: 'city_bank', name: 'City Bank', currentBalance: 0 }],
      user: superAdmin,
    }).canConfirm,
    true
  );
  assert.equal(
    evaluateOpeningSetupPresetGuard({
      settings: { openingConfirmed: true },
      accounts: [{ id: 'city_bank', name: 'City Bank', currentBalance: 0 }],
      user: superAdmin,
    }).canConfirm,
    false
  );
  assert.equal(
    evaluateOpeningSetupPresetGuard({
      settings: { openingConfirmed: false },
      accounts: [{ id: 'bkash', name: 'bKash', currentBalance: 0 }],
      user: superAdmin,
    }).canConfirm,
    false
  );
  assert.equal(
    evaluateOpeningSetupPresetGuard({
      settings: { openingConfirmed: false },
      accounts: [
        { id: 'city_bank', name: 'City Bank', currentBalance: 0 },
        { id: 'city_bank_2', name: 'City Bank', currentBalance: 0 },
      ],
      user: superAdmin,
    }).canConfirm,
    false
  );
  assert.equal(
    evaluateOpeningSetupPresetGuard({
      settings: { openingConfirmed: false },
      accounts: [{ id: 'city_bank', name: 'City Bank', currentBalance: 100 }],
      user: superAdmin,
    }).canConfirm,
    false
  );
  assert.equal(
    evaluateOpeningSetupPresetGuard({
      settings: { openingConfirmed: false },
      accounts: [{ id: 'city_bank', name: 'City Bank', currentBalance: 0 }],
      user: staffUser,
    }).canConfirm,
    false
  );
  console.log('✓ Opening Setup safety guard blocks confirmed/duplicate/non-zero/missing City Bank & non-superadmin');

  // 9. Firestore rules, blueprint, registry, sidebar & UI badges static checks
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  assert.ok(rules.includes("'isHistorical'"), 'firestore.rules missing isHistorical');
  assert.ok(rules.includes("'historicalDateApprox'"), 'firestore.rules missing historicalDateApprox');
  assert.ok(rules.includes("'affectsBalance'"), 'firestore.rules missing affectsBalance');
  assert.ok(rules.includes('request.resource.data.isHistorical == false'), 'firestore.rules must block non-superadmin isHistorical writes');

  const blueprint = fs.readFileSync('firebase-blueprint.json', 'utf8');
  assert.ok(blueprint.includes('"isHistorical"'));
  assert.ok(blueprint.includes('"historicalDateApprox"'));
  assert.ok(blueprint.includes('"affectsBalance"'));

  const tabReg = fs.readFileSync('src/finance/tabRegistry.ts', 'utf8');
  assert.ok(tabReg.includes("id: 'fin_opening_setup'"));
  assert.ok(tabReg.includes("route: '/finance/opening-setup'"));

  const sidebar = fs.readFileSync('src/navigation/sidebarConfig.ts', 'utf8');
  assert.ok(sidebar.includes("id: 'fin_opening_setup'"));

  const appTsx = fs.readFileSync('src/App.tsx', 'utf8');
  assert.ok(appTsx.includes("'fin_opening_setup'"));

  const txView = fs.readFileSync('src/components/Finance/FinanceTransactionsView.tsx', 'utf8');
  assert.ok(txView.includes('Historical') && txView.includes('তারিখ আনুমানিক'));

  const ieView = fs.readFileSync('src/components/Finance/FinanceIncomeExpenseView.tsx', 'utf8');
  assert.ok(ieView.includes('Historical') && ieView.includes('তারিখ আনুমানিক'));
  console.log('✓ Rules, blueprint, route registration, sidebar, RBAC & UI badges verified');

  console.log('\nALL HISTORICAL & OPENING SETUP CHECKS PASSED.');
}

run();
