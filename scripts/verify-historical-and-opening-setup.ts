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

  // 1. Existing default opening payload preserved for legacy tests & accounting math
  const legacyDefault = createDefaultOpeningPayload();
  assert.equal(legacyDefault.openingDate, '2026-12-01');
  assert.equal(legacyDefault.cityBankBalance, 2117.27);
  assert.equal(isFinSuperAdminUser(superAdmin), true);
  assert.equal(isFinSuperAdminUser({ role: 'staff', email: 'staff@example.com' }), false);
  assert.doesNotThrow(() => assertFinSuperAdminUser(superAdmin));
  assert.throws(() => assertFinSuperAdminUser({ role: 'admin', email: 'admin@example.com' }));
  console.log('✓ Existing accounting helpers & Super Admin guards intact');

  // 2. Posted Opening (City Bank = 4091.77) + 9 Historical Expenses (March 2026 = 9839) remain exact
  const now = 1798156800000;
  assert.equal(HISTORICAL_EXPENSE_PRESETS.length, 9);
  assert.equal(
    roundMoney2(HISTORICAL_EXPENSE_PRESETS.reduce((sum, p) => sum + p.amount, 0)),
    9839
  );

  const histEntries: FinLedgerEntry[] = HISTORICAL_EXPENSE_PRESETS.map((preset, idx) =>
    buildHistoricalExpenseLedgerEntry({
      input: preset,
      user: superAdmin,
      batchId: 'hist_batch_test_1',
      createdAt: now + idx,
    })
  );
  assert.equal(toHistoricalLedgerId('hist_2026_03_redotpay'), 'hist_2026_03_redotpay');
  for (const entry of histEntries) {
    assert.equal(entry.date, HISTORICAL_EXPENSE_DEFAULT_DATE);
    assert.equal(entry.sellingBrand, HISTORICAL_EXPENSE_DEFAULT_OWNER);
    assert.ok(entry.note?.includes(HISTORICAL_EXPENSE_APPROX_NOTE));
    assert.equal(entry.isHistorical, true);
    assert.equal(entry.isPreOpening, true);
    assert.equal(entry.isOpening, false);
    assert.equal(entry.historicalDateApprox, true);
    assert.equal(entry.affectsBalance, false);
    assert.deepEqual(entry.accountIds, []);
    assert.equal(entry.lines[1].coaCode, COA_CODES.OPENING_ADJUSTMENT);
    assertBalancedLines(entry.lines);
  }

  const setupPayload = createOpeningSetupPresetPayload();
  assert.equal(setupPayload.openingDate, OPENING_SETUP_DATE);
  assert.equal(setupPayload.cityBankBalance, OPENING_SETUP_CITY_BANK_BALANCE);
  const setupAccounts = buildSeededAccounts(setupPayload, now, superAdmin.id);
  const setupLedgerEntries = buildOpeningLedgerEntries({
    payload: setupPayload,
    linkedPreOrderPayment: null,
    actorUid: superAdmin.id,
    actorName: superAdmin.name,
    createdAt: now,
  });

  const combinedEntries = [...setupLedgerEntries, ...histEntries];
  assert.equal(computeAccountBalanceFromLedger('city_bank', combinedEntries), 4091.77);
  for (const acc of setupAccounts) {
    assert.equal(
      computeAccountBalanceFromLedger(acc.id, combinedEntries),
      acc.id === 'city_bank' ? 4091.77 : 0
    );
  }

  const summaryState = createSummaryMutableState(null, new Map(), now);
  for (const entry of combinedEntries) {
    applyLedgerEntryToSummaryState({ state: summaryState, entry, now });
  }
  const marchDayDoc = summaryState.dailyByDate.get('2026-03-31');
  assert.ok(marchDayDoc, 'March 2026 daily summary doc must exist');
  assert.equal(marchDayDoc.totalExpense, 9839);
  assert.equal(marchDayDoc.expenseCount, 9);
  assert.equal(summaryState.global.totalExpense, 9839);
  assert.deepEqual(summaryState.global.collectedByAccount || {}, {});

  const marchReport = summaryDailyDocsToLedgerAggregations({
    dailyDocs: [marchDayDoc],
    typeFilter: 'expense',
  });
  assert.equal(marchReport.totalExpense, 9839);
  assert.equal(marchReport.expenseCount, 9);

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
    assert.equal(check.drift, 0);
    assert.equal(check.hasDrift, false);
  }
  console.log('✓ City Bank = 4091.77 and March 2026 Expense = 9839 remain completely unchanged');

  // 3. Opening Balances & Opening Setup UI, screens, routes, menus, and dead links permanently removed
  assert.equal(fs.existsSync('src/components/Finance/FinanceOpeningWizard.tsx'), false);
  assert.equal(fs.existsSync('src/components/Finance/FinanceOpeningSetupView.tsx'), false);

  for (const file of [
    'src/finance/tabRegistry.ts',
    'src/navigation/sidebarConfig.ts',
    'src/App.tsx',
    'src/components/Breadcrumbs.tsx',
    'src/components/Finance/FinanceHeaderBar.tsx',
    'src/components/Finance/FinanceAccountsView.tsx',
    'src/components/Finance/FinanceTransactionsView.tsx',
    'src/components/Finance/FinanceSettingsView.tsx',
    'src/components/Finance/FinanceSalesCollectionView.tsx',
  ]) {
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(!src.includes("'fin_opening'"), `${file} must not reference 'fin_opening'`);
    assert.ok(!src.includes("'fin_opening_setup'"), `${file} must not reference 'fin_opening_setup'`);
    assert.ok(!src.includes('opening-balances'), `${file} must not reference opening-balances`);
    assert.ok(!src.includes('opening-setup'), `${file} must not reference opening-setup`);
  }

  // Ensure badges for already-posted Historical entries remain in Transactions & Income/Expense views
  const txView = fs.readFileSync('src/components/Finance/FinanceTransactionsView.tsx', 'utf8');
  const ieView = fs.readFileSync('src/components/Finance/FinanceIncomeExpenseView.tsx', 'utf8');
  assert.ok(txView.includes('Historical') && txView.includes('তারিখ আনুমানিক'));
  assert.ok(ieView.includes('Historical') && ieView.includes('তারিখ আনুমানিক'));

  // Ensure Firestore rules & blueprint keep isHistorical/isOpening intact for existing records
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  assert.ok(rules.includes("'isHistorical'") && rules.includes("'historicalDateApprox'"));
  console.log('✓ Opening tabs permanently removed; Historical badges, rules & reports preserved');

  console.log('\nALL HISTORICAL DATA & OPENING TAB REMOVAL CHECKS PASSED.');
}

run();
