import assert from 'node:assert/strict';
import {
  formatBDTAmount,
  parseFlexibleNumber,
  roundMoney2,
} from '../src/finance/format';
import {
  assertBalancedLines,
  assertUniqueLedgerEntryId,
  buildReversalLines,
  buildTransferLedgerLines,
  computeAccountBalanceFromLedger,
} from '../src/finance/chartOfAccounts';
import {
  buildOpeningLedgerEntries,
  buildSeededAccounts,
  buildSeededCouriers,
  computeOpeningReconciliation,
  createDefaultOpeningPayload,
} from '../src/finance/openingDefaults';
import { calculateReservedOrderFinancials } from '../src/finance/orderReservations';
import {
  hasPermission,
  mergeWithDefaultRolePermissions,
} from '../src/preOrders/constants';
import { buildSidebarGroups } from '../src/navigation/sidebarConfig';
import type { FinLedgerEntry, UserProfile } from '../src/types';

function run() {
  console.log('--- Verifying SAT Finance Prompt 1 Foundation ---');

  // 1. Bangla & English digit formatting & flexible input parsing
  assert.equal(formatBDTAmount(1234.5, 'bn'), '৳১,২৩৪.৫০');
  assert.equal(formatBDTAmount(1234.5, 'en'), '৳1,234.50');
  assert.equal(formatBDTAmount(0, 'bn'), '৳০.০০');
  assert.equal(formatBDTAmount(-600, 'bn'), '-৳৬০০.০০');
  assert.equal(parseFlexibleNumber('১২৩৪.৫০'), 1234.5);
  assert.equal(parseFlexibleNumber('৳ ১,৫১৭.২৭'), 1517.27);
  assert.equal(parseFlexibleNumber('1517.27'), 1517.27);
  assert.equal(parseFlexibleNumber(''), null);
  assert.equal(parseFlexibleNumber('not-a-number'), null);
  console.log('✓ Bangla/English formatter & parser verified');

  // 2. RBAC locks: finView/finManage strictly Super Admin only
  const superAdminUser: UserProfile = {
    id: 'sa_1',
    name: 'Owner',
    email: 'skyautomationtech@gmail.com',
    role: 'superadmin',
    subBrandAccess: ['GZ', 'RTX'],
  };
  const adminWithMaliciousOverride: UserProfile = {
    id: 'adm_1',
    name: 'Admin',
    email: 'admin@example.com',
    role: 'admin',
    subBrandAccess: ['GZ', 'RTX'],
    permissionOverrides: { finView: true, finManage: true },
  };
  const managerUser: UserProfile = {
    id: 'mgr_1',
    name: 'Manager',
    email: 'mgr@example.com',
    role: 'manager',
    subBrandAccess: ['GZ'],
    permissionOverrides: { finView: true, finManage: true },
  };
  const staffUser: UserProfile = {
    id: 'stf_1',
    name: 'Staff',
    email: 'staff@example.com',
    role: 'staff',
    subBrandAccess: ['GZ'],
  };

  const mergedPerms = mergeWithDefaultRolePermissions({
    admin: { finView: true, finManage: true },
    manager: { finView: true, finManage: true },
    staff: { finView: true, finManage: true },
  });

  assert.equal(hasPermission(superAdminUser, mergedPerms, 'finView'), true);
  assert.equal(hasPermission(superAdminUser, mergedPerms, 'finManage'), true);
  assert.equal(hasPermission(adminWithMaliciousOverride, mergedPerms, 'finView'), false);
  assert.equal(hasPermission(adminWithMaliciousOverride, mergedPerms, 'finManage'), false);
  assert.equal(hasPermission(managerUser, mergedPerms, 'finView'), false);
  assert.equal(hasPermission(staffUser, mergedPerms, 'finView'), false);
  assert.equal(mergedPerms.admin.finView, false);
  assert.equal(mergedPerms.manager?.finView, false);
  assert.equal(mergedPerms.staff.finView, false);

  const superAdminSidebar = buildSidebarGroups({ user: superAdminUser, rolePermissions: mergedPerms });
  const adminSidebar = buildSidebarGroups({ user: adminWithMaliciousOverride, rolePermissions: mergedPerms });
  const managerSidebar = buildSidebarGroups({ user: managerUser, rolePermissions: mergedPerms });
  const staffSidebar = buildSidebarGroups({ user: staffUser, rolePermissions: mergedPerms });

  const finGroup = superAdminSidebar.find((g) => g.id === 'finance');
  assert.ok(finGroup, 'Super Admin sidebar must include Finance group');
  assert.deepEqual(
    finGroup?.items.map((i) => i.tab),
    ['fin_accounts', 'fin_transactions']
  );
  assert.equal(adminSidebar.some((g) => g.id === 'finance'), false);
  assert.equal(managerSidebar.some((g) => g.id === 'finance'), false);
  assert.equal(staffSidebar.some((g) => g.id === 'finance'), false);
  console.log('✓ RBAC locks & Sidebar menu hiding verified (Super Admin only)');

  // 3. Double-entry validator rejects unbalanced entries
  assert.throws(() =>
    assertBalancedLines([
      { coaCode: '1010', coaName: 'City Bank', category: 'asset', debit: 100, credit: 0 },
      { coaCode: '3900', coaName: 'Opening Adjustment', category: 'equity', debit: 0, credit: 99.99 },
    ])
  );
  console.log('✓ Double-entry balance validator verified');

  // 4. Opening defaults, seeded accounts/couriers, pre-opening separation, and reconciliation math
  const payload = createDefaultOpeningPayload();
  assert.equal(payload.openingDate, '2026-12-01');
  assert.equal(payload.sakibulAmount, null, 'Sakibul must default to empty (null)');
  assert.equal(payload.customerDueOpening, 0);
  assert.equal(payload.supplierPayableOpening, 0);
  assert.equal(payload.courierReceivableOpening, 0);

  const accounts = buildSeededAccounts(payload, 1733000000000, 'sa_1');
  assert.equal(accounts.length, 6);
  assert.equal(accounts.find((a) => a.id === 'city_bank')?.currentBalance, 2117.27);
  assert.equal(accounts.find((a) => a.id === 'cash_in_hand')?.currentBalance, 0);

  const couriers = buildSeededCouriers(1733000000000);
  assert.equal(couriers.length, 4);
  assert.equal(couriers.find((c) => c.id === 'sky_express')?.deliveryType, 'own_delivery');

  const openingEntries = buildOpeningLedgerEntries({
    payload,
    linkedPreOrderPayment: {
      paymentId: 'pay_1',
      preOrderId: 'po_1',
      preOrderNumber: 'PO-0001',
      customerName: 'Test Customer',
      amount: 600,
    },
    actorUid: 'sa_1',
    actorName: 'Super Admin',
    createdAt: 1733000000000,
  });

  // Should create 1 capital + 1 city bank opening + 7 expenses + 2 losses = 11 entries
  assert.equal(openingEntries.length, 11);
  for (const entry of openingEntries) {
    assertBalancedLines(entry.lines);
  }

  // City Bank ledger balance must equal 2117.27 and pre-opening expenses must touch ZERO accounts
  assert.equal(computeAccountBalanceFromLedger('city_bank', openingEntries), 2117.27);
  const preOpeningOutflows = openingEntries.filter((e) => e.type === 'expense' || e.type === 'loss');
  assert.equal(preOpeningOutflows.length, 9);
  for (const preEntry of preOpeningOutflows) {
    assert.equal(preEntry.isPreOpening, true);
    assert.equal(preEntry.accountIds.length, 0);
  }

  const recon = computeOpeningReconciliation(payload, 10000);
  assert.equal(recon.totalPreOpeningExpenses, 5816.0);
  assert.equal(recon.totalPreOpeningLosses, 2353.0);
  assert.equal(recon.combinedPreOpeningOutflows, 8169.0);
  assert.equal(recon.expectedNetWorth, 31381.0);
  assert.equal(recon.cityBankOwnMoney, 1517.27);
  assert.equal(recon.knownAssets, 12117.27);
  assert.equal(recon.knownLiabilities, 600.0);
  assert.equal(recon.knownNetWorth, 11517.27);
  assert.equal(recon.unexplainedDifference, roundMoney2(31381.0 - 11517.27));
  console.log('✓ Opening wizard totals, pre-opening isolation & reconciliation math verified');

  // 5. Transfer & Reversal cash balance round-trip invariance
  const transferLines = buildTransferLedgerLines({
    fromAccount: { id: 'city_bank', name: 'City Bank' },
    toAccount: { id: 'bkash', name: 'bKash' },
    amount: 500,
    memo: 'Test transfer',
  });
  const transferEntry: FinLedgerEntry = {
    id: 'trf_test_1',
    date: '2026-12-01',
    type: 'transfer',
    amount: 500,
    description: 'Transfer City Bank -> bKash',
    lines: transferLines,
    totalDebit: 500,
    totalCredit: 500,
    accountIds: ['bkash', 'city_bank'],
    isPreOpening: false,
    isOpening: false,
    source: { type: 'manual_transfer' },
    createdAt: 1733000100000,
    createdBy: 'sa_1',
    createdByName: 'Super Admin',
  };
  const afterTransferEntries = [...openingEntries, transferEntry];
  assert.equal(computeAccountBalanceFromLedger('city_bank', afterTransferEntries), 1617.27);
  assert.equal(computeAccountBalanceFromLedger('bkash', afterTransferEntries), 500);

  const revLines = buildReversalLines(transferEntry.lines);
  const reversalEntry: FinLedgerEntry = {
    ...transferEntry,
    id: 'rev_trf_test_1',
    type: 'reversal',
    reversesEntryId: transferEntry.id,
    lines: revLines,
  };
  const afterReversalEntries = [...afterTransferEntries, reversalEntry];
  assert.equal(computeAccountBalanceFromLedger('city_bank', afterReversalEntries), 2117.27);
  assert.equal(computeAccountBalanceFromLedger('bkash', afterReversalEntries), 0);

  assert.throws(() =>
    assertUniqueLedgerEntryId('opening_city_bank_2026_12_01', afterReversalEntries.map((e) => e.id))
  );
  assert.throws(() =>
    assertUniqueLedgerEntryId('rev_trf_test_1', afterReversalEntries.map((e) => e.id))
  );
  console.log('✓ Transfer, Reversal invariance & duplicate deterministic ID guard verified');

  // 6. Reserved Prompt 3 order calculation formulas
  const extOrder = calculateReservedOrderFinancials({
    invoiceTotal: 1570,
    deliveryChargeBilled: 70,
    courierFeeActual: 60,
    prepaid: 500,
    isOwnDelivery: false,
  });
  assert.equal(extOrder.codAmount, 1070);
  assert.equal(extOrder.courierRemit, 1010);
  assert.equal(extOrder.courierShortfallPayable, 0);
  assert.equal(extOrder.deliveryMargin, 10);

  const defaultFeeOrder = calculateReservedOrderFinancials({
    invoiceTotal: 1070,
    deliveryChargeBilled: 70,
    prepaid: 0,
    isOwnDelivery: false,
  });
  assert.equal(defaultFeeOrder.courierFeeActual, 70);
  assert.equal(defaultFeeOrder.deliveryMargin, 0);
  assert.equal(defaultFeeOrder.courierRemit, 1000);

  const shortfallOrder = calculateReservedOrderFinancials({
    invoiceTotal: 550,
    deliveryChargeBilled: 60,
    courierFeeActual: 80,
    prepaid: 500,
    isOwnDelivery: false,
  });
  assert.equal(shortfallOrder.codAmount, 50);
  assert.equal(shortfallOrder.courierRemit, 0);
  assert.equal(shortfallOrder.courierShortfallPayable, 30);
  assert.equal(shortfallOrder.deliveryMargin, -20);

  const skyExpressOrder = calculateReservedOrderFinancials({
    invoiceTotal: 1060,
    deliveryChargeBilled: 60,
    courierFeeActual: 99,
    prepaid: 0,
    isOwnDelivery: true,
  });
  assert.equal(skyExpressOrder.courierFeeActual, 0);
  assert.equal(skyExpressOrder.deliveryIncome, 60);
  assert.equal(skyExpressOrder.codAmount, 1060);
  assert.equal(skyExpressOrder.courierRemit, 0);
  assert.equal(skyExpressOrder.deliveryMargin, 0);
  console.log('✓ Reserved Prompt 3 order/courier formulas verified');

  console.log('ALL FIN FOUNDATION CHECKS PASSED!');
}

run();
