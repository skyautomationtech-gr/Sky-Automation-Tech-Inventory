import {
  FinAccount,
  FinCourier,
  FinLedgerEntry,
  FinLedgerLine,
  FinOpeningExpenseDraft,
  FinOpeningLinkedPaymentMatch,
  FinOpeningLossDraft,
  FinOpeningReconciliation,
  FinOpeningWizardPayload,
  Product,
} from '../types';
import { computeProductInventoryValue } from '../utils/productVariants';
import { assertBalancedLines, COA_CODES, extractAccountIdsFromLines } from './chartOfAccounts';
import { roundMoney2 } from './format';

export const FINANCE_OPENING_DATE = '2026-12-01';

export const DEFAULT_EXPENSE_COA_OPTIONS: Array<{ code: string; name: string }> = [
  { code: COA_CODES.EXPENSE_PAYMENT_CARD, name: 'Payment / Card' },
  { code: COA_CODES.EXPENSE_TRANSPORT, name: 'Transport' },
  { code: COA_CODES.EXPENSE_PACKAGING, name: 'Packaging' },
  { code: COA_CODES.EXPENSE_OFFICE_SUPPLIES, name: 'Office Supplies' },
  { code: COA_CODES.EXPENSE_MARKETING, name: 'Marketing' },
  { code: COA_CODES.EXPENSE_GENERAL, name: 'General Expense' },
];

export const INITIAL_OPENING_EXPENSE_DRAFTS: FinOpeningExpenseDraft[] = [
  {
    id: 'opening_exp_redotpay',
    description: 'RedotPay',
    coaCode: COA_CODES.EXPENSE_PAYMENT_CARD,
    coaName: 'Payment / Card',
    amount: 1581.0,
  },
  {
    id: 'opening_exp_road_bill',
    description: 'Road bill',
    coaCode: COA_CODES.EXPENSE_TRANSPORT,
    coaName: 'Transport',
    amount: 1585.0,
  },
  {
    id: 'opening_exp_poly',
    description: 'Poly',
    coaCode: COA_CODES.EXPENSE_PACKAGING,
    coaName: 'Packaging',
    amount: 1000.0,
  },
  {
    id: 'opening_exp_mat',
    description: 'Mat',
    coaCode: COA_CODES.EXPENSE_PACKAGING,
    coaName: 'Packaging',
    amount: 500.0,
  },
  {
    id: 'opening_exp_a4_paper',
    description: 'A4 paper',
    coaCode: COA_CODES.EXPENSE_OFFICE_SUPPLIES,
    coaName: 'Office Supplies',
    amount: 400.0,
  },
  {
    id: 'opening_exp_fb_boost',
    description: 'FB boost',
    coaCode: COA_CODES.EXPENSE_MARKETING,
    coaName: 'Marketing',
    amount: 390.0,
  },
  {
    id: 'opening_exp_box',
    description: 'Box (watch box)',
    coaCode: COA_CODES.EXPENSE_PACKAGING,
    coaName: 'Packaging',
    amount: 360.0,
  },
];

export const INITIAL_OPENING_LOSS_DRAFTS: FinOpeningLossDraft[] = [
  {
    id: 'opening_loss_printer',
    description: 'Printer loss',
    amount: 2000.0,
  },
  {
    id: 'opening_loss_sales',
    description: 'Sales loss',
    amount: 353.0,
  },
];

export function createDefaultOpeningPayload(): FinOpeningWizardPayload {
  return {
    openingDate: FINANCE_OPENING_DATE,
    investmentAmount: 39550.0,
    cityBankBalance: 2117.27,
    customerAdvanceAmount: 600.0,
    cashInHandBalance: 0,
    bkashBalance: 0,
    nagadBalance: 0,
    rocketBalance: 0,
    redotpayBalance: 0,
    expenses: INITIAL_OPENING_EXPENSE_DRAFTS.map((item) => ({ ...item })),
    losses: INITIAL_OPENING_LOSS_DRAFTS.map((item) => ({ ...item })),
    sakibulAmount: null, // Intentionally EMPTY unless user fills it
    customerDueOpening: 0,
    supplierPayableOpening: 0,
    courierReceivableOpening: 0,
    customItems: [],
  };
}

export const OPENING_SETUP_DATE = '2026-12-25';
export const OPENING_SETUP_CITY_BANK_BALANCE = 4091.77;
export const HISTORICAL_EXPENSE_DEFAULT_DATE = '2026-03-31';
export const HISTORICAL_EXPENSE_DEFAULT_OWNER = 'SAT';
export const HISTORICAL_EXPENSE_APPROX_NOTE = 'তারিখ আনুমানিক';

export interface HistoricalExpensePreset {
  idempotencyKey: string;
  title: string;
  amount: number;
  date: string;
  categoryName: string;
  coaCode: string;
  owner: string;
  note: string;
}

/**
 * Super Admin Opening Setup preset (City Bank = 4091.77 on 2026-12-25, all other accounts 0).
 * Keeps createDefaultOpeningPayload() intact for existing Opening Wizard defaults & tests.
 */
export function createOpeningSetupPresetPayload(): FinOpeningWizardPayload {
  return {
    openingDate: OPENING_SETUP_DATE,
    investmentAmount: 0,
    cityBankBalance: OPENING_SETUP_CITY_BANK_BALANCE,
    customerAdvanceAmount: 0,
    cashInHandBalance: 0,
    bkashBalance: 0,
    nagadBalance: 0,
    rocketBalance: 0,
    redotpayBalance: 0,
    expenses: [],
    losses: [],
    sakibulAmount: null,
    customerDueOpening: 0,
    supplierPayableOpening: 0,
    courierReceivableOpening: 0,
    customItems: [],
  };
}

/**
 * 9 Historical (pre-opening, affectsBalance:false) expense rows dated 2026-03-31, owner SAT.
 * Exact total = 9839.
 */
export const HISTORICAL_EXPENSE_PRESETS: readonly HistoricalExpensePreset[] = [
  {
    idempotencyKey: 'hist_2026_03_redotpay',
    title: 'Redot pay',
    amount: 1581,
    date: HISTORICAL_EXPENSE_DEFAULT_DATE,
    categoryName: 'Payment/Card',
    coaCode: '5100',
    owner: HISTORICAL_EXPENSE_DEFAULT_OWNER,
    note: HISTORICAL_EXPENSE_APPROX_NOTE,
  },
  {
    idempotencyKey: 'hist_2026_03_road_bill',
    title: 'Road bill',
    amount: 1585,
    date: HISTORICAL_EXPENSE_DEFAULT_DATE,
    categoryName: 'Transport',
    coaCode: '5200',
    owner: HISTORICAL_EXPENSE_DEFAULT_OWNER,
    note: HISTORICAL_EXPENSE_APPROX_NOTE,
  },
  {
    idempotencyKey: 'hist_2026_03_poly',
    title: 'পলি',
    amount: 1000,
    date: HISTORICAL_EXPENSE_DEFAULT_DATE,
    categoryName: 'Packaging',
    coaCode: '5300',
    owner: HISTORICAL_EXPENSE_DEFAULT_OWNER,
    note: HISTORICAL_EXPENSE_APPROX_NOTE,
  },
  {
    idempotencyKey: 'hist_2026_03_mat',
    title: 'ম্যাট',
    amount: 500,
    date: HISTORICAL_EXPENSE_DEFAULT_DATE,
    categoryName: 'Packaging',
    coaCode: '5300',
    owner: HISTORICAL_EXPENSE_DEFAULT_OWNER,
    note: HISTORICAL_EXPENSE_APPROX_NOTE,
  },
  {
    idempotencyKey: 'hist_2026_03_a4_paper',
    title: 'A4 paper',
    amount: 400,
    date: HISTORICAL_EXPENSE_DEFAULT_DATE,
    categoryName: 'Office supplies',
    coaCode: '5400',
    owner: HISTORICAL_EXPENSE_DEFAULT_OWNER,
    note: HISTORICAL_EXPENSE_APPROX_NOTE,
  },
  {
    idempotencyKey: 'hist_2026_03_fb_boost',
    title: 'FB boost',
    amount: 390,
    date: HISTORICAL_EXPENSE_DEFAULT_DATE,
    categoryName: 'Marketing',
    coaCode: '5500',
    owner: HISTORICAL_EXPENSE_DEFAULT_OWNER,
    note: HISTORICAL_EXPENSE_APPROX_NOTE,
  },
  {
    idempotencyKey: 'hist_2026_03_watch_box',
    title: 'বস্ত্র (ঘড়ি বস্ত্র)',
    amount: 360,
    date: HISTORICAL_EXPENSE_DEFAULT_DATE,
    categoryName: 'Packaging',
    coaCode: '5300',
    owner: HISTORICAL_EXPENSE_DEFAULT_OWNER,
    note: HISTORICAL_EXPENSE_APPROX_NOTE,
  },
  {
    idempotencyKey: 'hist_2026_03_prev_poly',
    title: 'আগের পলি',
    amount: 1670,
    date: HISTORICAL_EXPENSE_DEFAULT_DATE,
    categoryName: 'Packaging',
    coaCode: '5300',
    owner: HISTORICAL_EXPENSE_DEFAULT_OWNER,
    note: HISTORICAL_EXPENSE_APPROX_NOTE,
  },
  {
    idempotencyKey: 'hist_2026_03_loss',
    title: 'লস (Loss)',
    amount: 2353,
    date: HISTORICAL_EXPENSE_DEFAULT_DATE,
    categoryName: 'Other',
    coaCode: '5900',
    owner: HISTORICAL_EXPENSE_DEFAULT_OWNER,
    note: HISTORICAL_EXPENSE_APPROX_NOTE,
  },
];

export function buildSeededAccounts(
  payload: FinOpeningWizardPayload,
  now: number,
  actorUid: string
): FinAccount[] {
  return [
    {
      id: 'city_bank',
      name: 'City Bank',
      type: 'bank',
      role: 'main_bank',
      openingBalance: roundMoney2(payload.cityBankBalance),
      currentBalance: roundMoney2(payload.cityBankBalance),
      active: true,
      isSystemSeeded: true,
      sortOrder: 1,
      note: 'Main company settlement bank account',
      ...(roundMoney2(payload.cityBankBalance) > 0
        ? { lastLedgerEntryId: 'opening_city_bank_2026_12_01' }
        : {}),
      createdAt: now,
      updatedAt: now,
      createdBy: actorUid,
      updatedBy: actorUid,
    },
    {
      id: 'cash_in_hand',
      name: 'Cash in Hand',
      type: 'cash',
      role: 'cash',
      openingBalance: 0,
      currentBalance: 0,
      active: false,
      isSystemSeeded: true,
      sortOrder: 99,
      note: 'Disabled — all cash payments deposit directly to City Bank',
      createdAt: now,
      updatedAt: now,
      createdBy: actorUid,
      updatedBy: actorUid,
    },
    {
      id: 'bkash',
      name: 'bKash',
      type: 'mfs',
      role: 'collection_wallet',
      openingBalance: roundMoney2(payload.bkashBalance),
      currentBalance: roundMoney2(payload.bkashBalance),
      active: true,
      isSystemSeeded: true,
      sortOrder: 3,
      note: 'Mobile financial service collection wallet',
      ...(roundMoney2(payload.bkashBalance) > 0
        ? { lastLedgerEntryId: 'opening_bkash_2026_12_01' }
        : {}),
      createdAt: now,
      updatedAt: now,
      createdBy: actorUid,
      updatedBy: actorUid,
    },
    {
      id: 'nagad',
      name: 'Nagad',
      type: 'mfs',
      role: 'collection_wallet',
      openingBalance: roundMoney2(payload.nagadBalance),
      currentBalance: roundMoney2(payload.nagadBalance),
      active: true,
      isSystemSeeded: true,
      sortOrder: 4,
      note: 'Mobile financial service collection wallet',
      ...(roundMoney2(payload.nagadBalance) > 0
        ? { lastLedgerEntryId: 'opening_nagad_2026_12_01' }
        : {}),
      createdAt: now,
      updatedAt: now,
      createdBy: actorUid,
      updatedBy: actorUid,
    },
    {
      id: 'rocket',
      name: 'Rocket',
      type: 'mfs',
      role: 'collection_wallet',
      openingBalance: roundMoney2(payload.rocketBalance),
      currentBalance: roundMoney2(payload.rocketBalance),
      active: true,
      isSystemSeeded: true,
      sortOrder: 5,
      note: 'Mobile financial service collection wallet',
      ...(roundMoney2(payload.rocketBalance) > 0
        ? { lastLedgerEntryId: 'opening_rocket_2026_12_01' }
        : {}),
      createdAt: now,
      updatedAt: now,
      createdBy: actorUid,
      updatedBy: actorUid,
    },
    {
      id: 'redotpay',
      name: 'RedotPay',
      type: 'mfs',
      role: 'collection_wallet',
      openingBalance: roundMoney2(payload.redotpayBalance),
      currentBalance: roundMoney2(payload.redotpayBalance),
      active: true,
      isSystemSeeded: true,
      sortOrder: 6,
      note: 'International card / wallet account',
      ...(roundMoney2(payload.redotpayBalance) > 0
        ? { lastLedgerEntryId: 'opening_redotpay_2026_12_01' }
        : {}),
      createdAt: now,
      updatedAt: now,
      createdBy: actorUid,
      updatedBy: actorUid,
    },
  ];
}

export function buildSeededCouriers(now: number): FinCourier[] {
  return [
    {
      id: 'carrybee',
      name: 'Carrybee',
      coverageNote: 'outside Dhaka',
      deliveryType: 'external_courier',
      defaultSettlementAccountId: 'city_bank',
      active: true,
      sortOrder: 1,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'steadfast',
      name: 'Steadfast',
      coverageNote: 'inside Dhaka',
      deliveryType: 'external_courier',
      defaultSettlementAccountId: 'city_bank',
      active: true,
      sortOrder: 2,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'paperfly',
      name: 'Paperfly',
      coverageNote: 'all Bangladesh',
      deliveryType: 'external_courier',
      defaultSettlementAccountId: 'city_bank',
      active: true,
      sortOrder: 3,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'sky_express',
      name: 'Sky Express',
      coverageNote: 'own delivery by us, no external courier',
      deliveryType: 'own_delivery',
      defaultSettlementAccountId: 'city_bank',
      active: true,
      sortOrder: 4,
      createdAt: now,
      updatedAt: now,
    },
  ];
}

export function computeActiveCatalogInventoryAtCost(products: Product[]): {
  totalValue: number;
  productCount: number;
  unitCount: number;
} {
  let totalValue = 0;
  let productCount = 0;
  let unitCount = 0;

  for (const product of products || []) {
    if (!product || product.archived) continue;
    if (product.status === 'pending_review' || product.status === 'rejected') continue;
    const val = roundMoney2(computeProductInventoryValue(product));
    if (val > 0 || (Number(product.totalStock) || 0) > 0) {
      productCount += 1;
      totalValue = roundMoney2(totalValue + val);
      const variants = Array.isArray(product.variants) ? product.variants : [];
      if (variants.length > 0) {
        unitCount += variants.reduce((sum, v) => sum + Math.max(0, Number(v.stock) || 0), 0);
      } else {
        unitCount += Math.max(0, Number(product.totalStock) || 0);
      }
    }
  }

  return {
    totalValue: roundMoney2(totalValue),
    productCount,
    unitCount,
  };
}

export function computeOpeningReconciliation(
  payload: FinOpeningWizardPayload,
  inventoryAtCost: number
): FinOpeningReconciliation {
  const investmentAmount = roundMoney2(payload.investmentAmount);
  const totalPreOpeningExpenses = roundMoney2(
    (payload.expenses || []).reduce((sum, e) => sum + roundMoney2(Math.max(0, e.amount)), 0)
  );
  const totalPreOpeningLosses = roundMoney2(
    (payload.losses || []).reduce((sum, l) => sum + roundMoney2(Math.max(0, l.amount)), 0)
  );
  const combinedPreOpeningOutflows = roundMoney2(totalPreOpeningExpenses + totalPreOpeningLosses);
  const expectedNetWorth = roundMoney2(investmentAmount - combinedPreOpeningOutflows);

  const cityBankBalance = roundMoney2(payload.cityBankBalance);
  const customerAdvanceLiability = roundMoney2(payload.customerAdvanceAmount);
  const cityBankOwnMoney = roundMoney2(cityBankBalance - customerAdvanceLiability);

  const openingAccountTotal = roundMoney2(
    cityBankBalance +
      roundMoney2(payload.bkashBalance) +
      roundMoney2(payload.nagadBalance) +
      roundMoney2(payload.rocketBalance) +
      roundMoney2(payload.redotpayBalance)
  );

  const customOtherReceivables = (payload.customItems || [])
    .filter((item) => item.type === 'other_receivable' && item.amount > 0)
    .reduce((sum, item) => sum + roundMoney2(item.amount), 0);
  const customCustomerDue = (payload.customItems || [])
    .filter((item) => item.type === 'customer_due_opening' && item.amount > 0)
    .reduce((sum, item) => sum + roundMoney2(item.amount), 0);
  const customCourierRec = (payload.customItems || [])
    .filter((item) => item.type === 'courier_receivable_opening' && item.amount > 0)
    .reduce((sum, item) => sum + roundMoney2(item.amount), 0);
  const customSupplierPay = (payload.customItems || [])
    .filter((item) => item.type === 'supplier_payable_opening' && item.amount > 0)
    .reduce((sum, item) => sum + roundMoney2(item.amount), 0);

  const otherReceivablesTotal = roundMoney2(
    (payload.sakibulAmount !== null && Number.isFinite(payload.sakibulAmount)
      ? Math.max(0, payload.sakibulAmount)
      : 0) + customOtherReceivables
  );
  const customerDueOpening = roundMoney2(Math.max(0, payload.customerDueOpening) + customCustomerDue);
  const courierReceivableOpening = roundMoney2(
    Math.max(0, payload.courierReceivableOpening) + customCourierRec
  );
  const supplierPayableOpening = roundMoney2(
    Math.max(0, payload.supplierPayableOpening) + customSupplierPay
  );

  const safeInventory = roundMoney2(Math.max(0, inventoryAtCost));
  const knownAssets = roundMoney2(
    openingAccountTotal +
      safeInventory +
      otherReceivablesTotal +
      customerDueOpening +
      courierReceivableOpening
  );
  const knownLiabilities = roundMoney2(customerAdvanceLiability + supplierPayableOpening);
  const knownNetWorth = roundMoney2(knownAssets - knownLiabilities);
  const unexplainedDifference = roundMoney2(expectedNetWorth - knownNetWorth);

  return {
    investmentAmount,
    totalPreOpeningExpenses,
    totalPreOpeningLosses,
    combinedPreOpeningOutflows,
    expectedNetWorth,
    openingAccountTotal,
    cityBankOwnMoney,
    inventoryAtCost: safeInventory,
    otherReceivablesTotal,
    customerDueOpening,
    courierReceivableOpening,
    knownAssets,
    customerAdvanceLiability,
    supplierPayableOpening,
    knownLiabilities,
    knownNetWorth,
    unexplainedDifference,
  };
}

export function buildOpeningLedgerEntries(params: {
  payload: FinOpeningWizardPayload;
  linkedPreOrderPayment: FinOpeningLinkedPaymentMatch | null;
  actorUid: string;
  actorName: string;
  createdAt: number;
}): FinLedgerEntry[] {
  const { payload, linkedPreOrderPayment, actorUid, actorName, createdAt } = params;
  const date = payload.openingDate || FINANCE_OPENING_DATE;
  const entries: FinLedgerEntry[] = [];

  // 1. Company Investment (Capital, Pre-Opening equity record)
  const investmentAmount = roundMoney2(payload.investmentAmount);
  if (investmentAmount > 0) {
    const capLines: FinLedgerLine[] = [
      {
        coaCode: COA_CODES.OPENING_ADJUSTMENT,
        coaName: 'Opening Adjustment',
        category: 'equity',
        debit: investmentAmount,
        credit: 0,
        memo: 'Company investment baseline',
      },
      {
        coaCode: COA_CODES.OWNER_CAPITAL,
        coaName: 'Owner Capital',
        category: 'equity',
        debit: 0,
        credit: investmentAmount,
        memo: 'Company Investment',
      },
    ];
    const capTotals = assertBalancedLines(capLines);
    entries.push({
      id: 'opening_capital_2026_12_01',
      date,
      type: 'capital',
      amount: capTotals.totalDebit,
      category: 'Owner Capital',
      description: 'Company Investment (Pre-Opening Capital)',
      lines: capLines,
      totalDebit: capTotals.totalDebit,
      totalCredit: capTotals.totalCredit,
      accountIds: extractAccountIdsFromLines(capLines),
      isPreOpening: true,
      isOpening: true,
      source: {
        type: 'opening_wizard',
        id: 'company_investment',
        note: 'Initial company owner capital',
      },
      createdAt,
      createdBy: actorUid,
      createdByName: actorName,
    });
  }

  // 2. City Bank Opening Balance (Dr City Bank 2117.27 / Cr Customer Advances 600.00 + Cr Opening Adjustment 1517.27)
  const cityBankTotal = roundMoney2(payload.cityBankBalance);
  const advancePortion = roundMoney2(Math.min(cityBankTotal, Math.max(0, payload.customerAdvanceAmount)));
  const ownPortion = roundMoney2(cityBankTotal - advancePortion);
  if (cityBankTotal > 0) {
    const bankLines: FinLedgerLine[] = [
      {
        coaCode: COA_CODES.CITY_BANK,
        coaName: 'City Bank',
        category: 'asset',
        debit: cityBankTotal,
        credit: 0,
        cashAccountId: 'city_bank',
        memo: `Opening balance as of ${date}`,
      },
    ];
    if (advancePortion > 0) {
      bankLines.push({
        coaCode: COA_CODES.CUSTOMER_ADVANCES,
        coaName: 'Customer Advances',
        category: 'liability',
        debit: 0,
        credit: advancePortion,
        memo: linkedPreOrderPayment?.preOrderNumber
          ? `Linked pre-order advance (${linkedPreOrderPayment.preOrderNumber})`
          : 'Pre-Order customer advance held in City Bank',
      });
    }
    if (ownPortion > 0) {
      bankLines.push({
        coaCode: COA_CODES.OPENING_ADJUSTMENT,
        coaName: 'Opening Adjustment',
        category: 'equity',
        debit: 0,
        credit: ownPortion,
        memo: 'City Bank own money',
      });
    }
    const bankTotals = assertBalancedLines(bankLines);
    entries.push({
      id: 'opening_city_bank_2026_12_01',
      date,
      type: 'opening',
      amount: bankTotals.totalDebit,
      category: 'Bank Opening',
      description: 'City Bank Opening Balance (Own money + Linked Pre-Order Advance)',
      lines: bankLines,
      totalDebit: bankTotals.totalDebit,
      totalCredit: bankTotals.totalCredit,
      accountIds: extractAccountIdsFromLines(bankLines),
      isPreOpening: false,
      isOpening: true,
      source: linkedPreOrderPayment
        ? {
            type: 'pre_order_payment',
            id: linkedPreOrderPayment.paymentId,
            preOrderId: linkedPreOrderPayment.preOrderId,
            preOrderNumber: linkedPreOrderPayment.preOrderNumber,
            customerName: linkedPreOrderPayment.customerName,
            note: 'Linked existing Pre-Order ৳600 advance included in City Bank opening balance',
          }
        : {
            type: 'opening_wizard',
            id: 'city_bank_opening',
            note: 'City Bank opening balance',
          },
      createdAt: createdAt + 1,
      createdBy: actorUid,
      createdByName: actorName,
    });
  }

  // Optional non-zero opening balances for other cash/MFS wallets if user overrides defaults
  const optionalWalletEntries: Array<{
    id: string;
    accountId: string;
    coaCode: string;
    name: string;
    amount: number;
  }> = [
    { id: 'opening_bkash_2026_12_01', accountId: 'bkash', coaCode: COA_CODES.BKASH, name: 'bKash', amount: roundMoney2(payload.bkashBalance) },
    { id: 'opening_nagad_2026_12_01', accountId: 'nagad', coaCode: COA_CODES.NAGAD, name: 'Nagad', amount: roundMoney2(payload.nagadBalance) },
    { id: 'opening_rocket_2026_12_01', accountId: 'rocket', coaCode: COA_CODES.ROCKET, name: 'Rocket', amount: roundMoney2(payload.rocketBalance) },
    { id: 'opening_redotpay_2026_12_01', accountId: 'redotpay', coaCode: COA_CODES.REDOTPAY, name: 'RedotPay', amount: roundMoney2(payload.redotpayBalance) },
  ];

  optionalWalletEntries.forEach((w, idx) => {
    if (w.amount > 0) {
      const wLines: FinLedgerLine[] = [
        {
          coaCode: w.coaCode,
          coaName: w.name,
          category: 'asset',
          debit: w.amount,
          credit: 0,
          cashAccountId: w.accountId,
          memo: 'Opening balance',
        },
        {
          coaCode: COA_CODES.OPENING_ADJUSTMENT,
          coaName: 'Opening Adjustment',
          category: 'equity',
          debit: 0,
          credit: w.amount,
          memo: `${w.name} opening balance`,
        },
      ];
      const wTotals = assertBalancedLines(wLines);
      entries.push({
        id: w.id,
        date,
        type: 'opening',
        amount: wTotals.totalDebit,
        category: 'Wallet Opening',
        description: `${w.name} Opening Balance`,
        lines: wLines,
        totalDebit: wTotals.totalDebit,
        totalCredit: wTotals.totalCredit,
        accountIds: extractAccountIdsFromLines(wLines),
        isPreOpening: false,
        isOpening: true,
        source: {
          type: 'opening_wizard',
          id: w.accountId,
        },
        createdAt: createdAt + 2 + idx,
        createdBy: actorUid,
        createdByName: actorName,
      });
    }
  });

  // 3. Pre-Opening Expenses (do NOT change current account balances)
  (payload.expenses || []).forEach((exp, idx) => {
    const amt = roundMoney2(exp.amount);
    if (amt <= 0) return;
    const lines: FinLedgerLine[] = [
      {
        coaCode: exp.coaCode || COA_CODES.EXPENSE_GENERAL,
        coaName: exp.coaName || 'General Expense',
        category: 'expense',
        debit: amt,
        credit: 0,
        memo: exp.description,
      },
      {
        coaCode: COA_CODES.OPENING_ADJUSTMENT,
        coaName: 'Opening Adjustment',
        category: 'equity',
        debit: 0,
        credit: amt,
        memo: 'Pre-opening expense offset (before 2026-12-01)',
      },
    ];
    const totals = assertBalancedLines(lines);
    entries.push({
      id: exp.id.startsWith('opening_') ? exp.id : `opening_exp_${idx + 1}`,
      date,
      type: 'expense',
      amount: totals.totalDebit,
      category: exp.coaName || 'General Expense',
      description: `${exp.description} (${exp.coaName})`,
      lines,
      totalDebit: totals.totalDebit,
      totalCredit: totals.totalCredit,
      accountIds: [],
      isPreOpening: true,
      isOpening: true,
      source: {
        type: 'opening_wizard',
        id: exp.id,
        note: 'Pre-opening expense before 2026-12-01; touches zero account balances',
      },
      createdAt: createdAt + 20 + idx,
      createdBy: actorUid,
      createdByName: actorName,
    });
  });

  // 4. Pre-Opening Losses (do NOT change current account balances)
  (payload.losses || []).forEach((loss, idx) => {
    const amt = roundMoney2(loss.amount);
    if (amt <= 0) return;
    const lines: FinLedgerLine[] = [
      {
        coaCode: COA_CODES.LOSSES,
        coaName: 'Losses',
        category: 'loss',
        debit: amt,
        credit: 0,
        memo: loss.description,
      },
      {
        coaCode: COA_CODES.OPENING_ADJUSTMENT,
        coaName: 'Opening Adjustment',
        category: 'equity',
        debit: 0,
        credit: amt,
        memo: 'Pre-opening loss offset (before 2026-12-01)',
      },
    ];
    const totals = assertBalancedLines(lines);
    entries.push({
      id: loss.id.startsWith('opening_') ? loss.id : `opening_loss_${idx + 1}`,
      date,
      type: 'loss',
      amount: totals.totalDebit,
      category: 'Losses',
      description: loss.description,
      lines,
      totalDebit: totals.totalDebit,
      totalCredit: totals.totalCredit,
      accountIds: [],
      isPreOpening: true,
      isOpening: true,
      source: {
        type: 'opening_wizard',
        id: loss.id,
        note: 'Pre-opening loss before 2026-12-01; touches zero account balances',
      },
      createdAt: createdAt + 50 + idx,
      createdBy: actorUid,
      createdByName: actorName,
    });
  });

  return entries;
}
