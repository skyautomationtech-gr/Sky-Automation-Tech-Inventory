import {
  FinAccount,
  FinCoaAccount,
  FinLedgerEntry,
  FinLedgerLine,
} from '../types';
import { roundMoney2 } from './format';

export const COA_CODES = {
  // Assets (Cash & Bank Accounts)
  CITY_BANK: '1010',
  CASH_IN_HAND: '1020',
  BKASH: '1030',
  NAGAD: '1040',
  ROCKET: '1050',
  REDOTPAY: '1060',
  CUSTOM_CASH_BANK: '1090',

  // Other Assets
  INVENTORY_AT_COST: '1200',
  INVENTORY_IN_TRANSIT: '1250',
  COURIER_RECEIVABLE: '1300',
  CUSTOMER_DUE: '1310',
  OTHER_RECEIVABLES: '1320',

  // Liabilities
  CUSTOMER_ADVANCES: '2100',
  DELIVERY_CHARGES_HELD: '2150',
  SUPPLIER_PAYABLE: '2200',
  COURIER_PAYABLE: '2300',

  // Equity
  OWNER_CAPITAL: '3000',
  OPENING_ADJUSTMENT: '3900',

  // Income
  SALES: '4000',
  DELIVERY_INCOME: '4100',
  DELIVERY_MARGIN: '4200',
  OTHER_INCOME: '4900',
  INCOME_REFUND: '4910',
  INCOME_SUPPLIER_REFUND: '4920',

  // Expenses
  COGS: '5000',
  EXPENSE_PAYMENT_CARD: '5100',
  EXPENSE_MFS_CHARGE: '5150',
  EXPENSE_TRANSPORT: '5200',
  EXPENSE_COURIER: '5250',
  EXPENSE_RETURN_COURIER: '5260',
  EXPENSE_PACKAGING: '5300',
  EXPENSE_OFFICE_SUPPLIES: '5400',
  EXPENSE_MARKETING: '5500',
  EXPENSE_SALARY: '5600',
  EXPENSE_RENT: '5650',
  EXPENSE_UTILITIES: '5700',
  EXPENSE_GENERAL: '5900',

  // Losses
  LOSSES: '6000',
  LOSS_DAMAGED_STOCK: '6100',
  LOSS_LOST_STOLEN: '6200',
  LOSS_EQUIPMENT: '6300',
  LOSS_SALES: '6400',
  LOSS_COURIER_SHORTFALL: '6450',
} as const;

export const COA_ACCOUNTS: Record<string, FinCoaAccount> = {
  [COA_CODES.CITY_BANK]: {
    code: COA_CODES.CITY_BANK,
    name: 'City Bank',
    category: 'asset',
    normalSide: 'debit',
    cashAccountId: 'city_bank',
  },
  [COA_CODES.CASH_IN_HAND]: {
    code: COA_CODES.CASH_IN_HAND,
    name: 'Cash in Hand',
    category: 'asset',
    normalSide: 'debit',
    cashAccountId: 'cash_in_hand',
  },
  [COA_CODES.BKASH]: {
    code: COA_CODES.BKASH,
    name: 'bKash',
    category: 'asset',
    normalSide: 'debit',
    cashAccountId: 'bkash',
  },
  [COA_CODES.NAGAD]: {
    code: COA_CODES.NAGAD,
    name: 'Nagad',
    category: 'asset',
    normalSide: 'debit',
    cashAccountId: 'nagad',
  },
  [COA_CODES.ROCKET]: {
    code: COA_CODES.ROCKET,
    name: 'Rocket',
    category: 'asset',
    normalSide: 'debit',
    cashAccountId: 'rocket',
  },
  [COA_CODES.REDOTPAY]: {
    code: COA_CODES.REDOTPAY,
    name: 'RedotPay',
    category: 'asset',
    normalSide: 'debit',
    cashAccountId: 'redotpay',
  },
  [COA_CODES.CUSTOM_CASH_BANK]: {
    code: COA_CODES.CUSTOM_CASH_BANK,
    name: 'Cash / Bank Account',
    category: 'asset',
    normalSide: 'debit',
  },
  [COA_CODES.INVENTORY_AT_COST]: {
    code: COA_CODES.INVENTORY_AT_COST,
    name: 'Inventory at Cost',
    category: 'asset',
    normalSide: 'debit',
  },
  [COA_CODES.INVENTORY_IN_TRANSIT]: {
    code: COA_CODES.INVENTORY_IN_TRANSIT,
    name: 'Inventory in Transit',
    category: 'asset',
    normalSide: 'debit',
  },
  [COA_CODES.COURIER_RECEIVABLE]: {
    code: COA_CODES.COURIER_RECEIVABLE,
    name: 'Courier Receivable',
    category: 'asset',
    normalSide: 'debit',
  },
  [COA_CODES.CUSTOMER_DUE]: {
    code: COA_CODES.CUSTOMER_DUE,
    name: 'Customer Due',
    category: 'asset',
    normalSide: 'debit',
  },
  [COA_CODES.OTHER_RECEIVABLES]: {
    code: COA_CODES.OTHER_RECEIVABLES,
    name: 'Other Receivables',
    category: 'asset',
    normalSide: 'debit',
  },
  [COA_CODES.CUSTOMER_ADVANCES]: {
    code: COA_CODES.CUSTOMER_ADVANCES,
    name: 'Customer Advances',
    category: 'liability',
    normalSide: 'credit',
  },
  [COA_CODES.DELIVERY_CHARGES_HELD]: {
    code: COA_CODES.DELIVERY_CHARGES_HELD,
    name: 'Delivery Charges Held',
    category: 'liability',
    normalSide: 'credit',
  },
  [COA_CODES.SUPPLIER_PAYABLE]: {
    code: COA_CODES.SUPPLIER_PAYABLE,
    name: 'Supplier Payable',
    category: 'liability',
    normalSide: 'credit',
  },
  [COA_CODES.COURIER_PAYABLE]: {
    code: COA_CODES.COURIER_PAYABLE,
    name: 'Courier Payable',
    category: 'liability',
    normalSide: 'credit',
  },
  [COA_CODES.OWNER_CAPITAL]: {
    code: COA_CODES.OWNER_CAPITAL,
    name: 'Owner Capital',
    category: 'equity',
    normalSide: 'credit',
  },
  [COA_CODES.OPENING_ADJUSTMENT]: {
    code: COA_CODES.OPENING_ADJUSTMENT,
    name: 'Opening Adjustment',
    category: 'equity',
    normalSide: 'credit',
  },
  [COA_CODES.SALES]: {
    code: COA_CODES.SALES,
    name: 'Sales',
    category: 'income',
    normalSide: 'credit',
  },
  [COA_CODES.DELIVERY_INCOME]: {
    code: COA_CODES.DELIVERY_INCOME,
    name: 'Delivery Income',
    category: 'income',
    normalSide: 'credit',
  },
  [COA_CODES.DELIVERY_MARGIN]: {
    code: COA_CODES.DELIVERY_MARGIN,
    name: 'Delivery Margin',
    category: 'income',
    normalSide: 'credit',
  },
  [COA_CODES.OTHER_INCOME]: {
    code: COA_CODES.OTHER_INCOME,
    name: 'Other Income',
    category: 'income',
    normalSide: 'credit',
  },
  [COA_CODES.INCOME_REFUND]: {
    code: COA_CODES.INCOME_REFUND,
    name: 'Refund Received',
    category: 'income',
    normalSide: 'credit',
  },
  [COA_CODES.INCOME_SUPPLIER_REFUND]: {
    code: COA_CODES.INCOME_SUPPLIER_REFUND,
    name: 'Supplier Refund',
    category: 'income',
    normalSide: 'credit',
  },
  [COA_CODES.COGS]: {
    code: COA_CODES.COGS,
    name: 'Cost of Goods Sold',
    category: 'expense',
    normalSide: 'debit',
  },
  [COA_CODES.EXPENSE_PAYMENT_CARD]: {
    code: COA_CODES.EXPENSE_PAYMENT_CARD,
    name: 'Payment / Card',
    category: 'expense',
    normalSide: 'debit',
  },
  [COA_CODES.EXPENSE_MFS_CHARGE]: {
    code: COA_CODES.EXPENSE_MFS_CHARGE,
    name: 'MFS Transfer Charge',
    category: 'expense',
    normalSide: 'debit',
  },
  [COA_CODES.EXPENSE_TRANSPORT]: {
    code: COA_CODES.EXPENSE_TRANSPORT,
    name: 'Transport',
    category: 'expense',
    normalSide: 'debit',
  },
  [COA_CODES.EXPENSE_COURIER]: {
    code: COA_CODES.EXPENSE_COURIER,
    name: 'Courier',
    category: 'expense',
    normalSide: 'debit',
  },
  [COA_CODES.EXPENSE_RETURN_COURIER]: {
    code: COA_CODES.EXPENSE_RETURN_COURIER,
    name: 'Return courier cost',
    category: 'expense',
    normalSide: 'debit',
  },
  [COA_CODES.EXPENSE_PACKAGING]: {
    code: COA_CODES.EXPENSE_PACKAGING,
    name: 'Packaging',
    category: 'expense',
    normalSide: 'debit',
  },
  [COA_CODES.EXPENSE_OFFICE_SUPPLIES]: {
    code: COA_CODES.EXPENSE_OFFICE_SUPPLIES,
    name: 'Office Supplies',
    category: 'expense',
    normalSide: 'debit',
  },
  [COA_CODES.EXPENSE_MARKETING]: {
    code: COA_CODES.EXPENSE_MARKETING,
    name: 'Marketing',
    category: 'expense',
    normalSide: 'debit',
  },
  [COA_CODES.EXPENSE_SALARY]: {
    code: COA_CODES.EXPENSE_SALARY,
    name: 'Salary',
    category: 'expense',
    normalSide: 'debit',
  },
  [COA_CODES.EXPENSE_RENT]: {
    code: COA_CODES.EXPENSE_RENT,
    name: 'Rent',
    category: 'expense',
    normalSide: 'debit',
  },
  [COA_CODES.EXPENSE_UTILITIES]: {
    code: COA_CODES.EXPENSE_UTILITIES,
    name: 'Utilities',
    category: 'expense',
    normalSide: 'debit',
  },
  [COA_CODES.EXPENSE_GENERAL]: {
    code: COA_CODES.EXPENSE_GENERAL,
    name: 'General Expense',
    category: 'expense',
    normalSide: 'debit',
  },
  [COA_CODES.LOSSES]: {
    code: COA_CODES.LOSSES,
    name: 'Losses',
    category: 'loss',
    normalSide: 'debit',
  },
  [COA_CODES.LOSS_DAMAGED_STOCK]: {
    code: COA_CODES.LOSS_DAMAGED_STOCK,
    name: 'Damaged Stock Loss',
    category: 'loss',
    normalSide: 'debit',
  },
  [COA_CODES.LOSS_LOST_STOLEN]: {
    code: COA_CODES.LOSS_LOST_STOLEN,
    name: 'Lost / Stolen',
    category: 'loss',
    normalSide: 'debit',
  },
  [COA_CODES.LOSS_EQUIPMENT]: {
    code: COA_CODES.LOSS_EQUIPMENT,
    name: 'Printer / Equipment Loss',
    category: 'loss',
    normalSide: 'debit',
  },
  [COA_CODES.LOSS_SALES]: {
    code: COA_CODES.LOSS_SALES,
    name: 'Sales Loss',
    category: 'loss',
    normalSide: 'debit',
  },
  [COA_CODES.LOSS_COURIER_SHORTFALL]: {
    code: COA_CODES.LOSS_COURIER_SHORTFALL,
    name: 'Courier shortfall',
    category: 'loss',
    normalSide: 'debit',
  },
};

const ACCOUNT_TO_COA_CODE: Record<string, string> = {
  city_bank: COA_CODES.CITY_BANK,
  cash_in_hand: COA_CODES.CASH_IN_HAND,
  bkash: COA_CODES.BKASH,
  nagad: COA_CODES.NAGAD,
  rocket: COA_CODES.ROCKET,
  redotpay: COA_CODES.REDOTPAY,
};

export function resolveCoaForCashAccount(account: Pick<FinAccount, 'id' | 'name'>): FinCoaAccount {
  const mappedCode = ACCOUNT_TO_COA_CODE[account.id];
  if (mappedCode && COA_ACCOUNTS[mappedCode]) {
    return {
      ...COA_ACCOUNTS[mappedCode],
      name: account.name || COA_ACCOUNTS[mappedCode].name,
      cashAccountId: account.id,
    };
  }
  return {
    code: COA_CODES.CUSTOM_CASH_BANK,
    name: account.name || 'Cash / Bank Account',
    category: 'asset',
    normalSide: 'debit',
    cashAccountId: account.id,
  };
}

export function resolveCashAccountIdForCoa(
  coaCode?: string,
  explicitCashAccountId?: string
): string | null {
  if (explicitCashAccountId && explicitCashAccountId.trim()) {
    return explicitCashAccountId.trim();
  }
  if (!coaCode) return null;
  const coa = COA_ACCOUNTS[coaCode];
  if (coa?.cashAccountId) return coa.cashAccountId;
  for (const [accId, code] of Object.entries(ACCOUNT_TO_COA_CODE)) {
    if (code === coaCode) return accId;
  }
  return null;
}

export function toPaisa(amount: number): number {
  return Math.round(roundMoney2(amount) * 100);
}

export function assertBalancedLines(lines: FinLedgerLine[]): {
  totalDebit: number;
  totalCredit: number;
} {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new Error('Double-entry ledger entry requires at least 2 lines (debit & credit).');
  }

  let debitPaisa = 0;
  let creditPaisa = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const dPaisa = toPaisa(line.debit);
    const cPaisa = toPaisa(line.credit);

    if (dPaisa < 0 || cPaisa < 0) {
      throw new Error(`Ledger line #${i + 1} (${line.coaName}) cannot have negative debit or credit.`);
    }
    if (dPaisa > 0 && cPaisa > 0) {
      throw new Error(`Ledger line #${i + 1} (${line.coaName}) cannot have both debit and credit.`);
    }
    if (dPaisa === 0 && cPaisa === 0) {
      throw new Error(`Ledger line #${i + 1} (${line.coaName}) must have a non-zero amount.`);
    }
    debitPaisa += dPaisa;
    creditPaisa += cPaisa;
  }

  if (debitPaisa <= 0) {
    throw new Error('Ledger entry total must be greater than zero.');
  }
  if (debitPaisa !== creditPaisa) {
    throw new Error(
      `Unbalanced double-entry ledger lines: Debit ৳${(debitPaisa / 100).toFixed(2)} !== Credit ৳${(creditPaisa / 100).toFixed(2)}.`
    );
  }

  return {
    totalDebit: roundMoney2(debitPaisa / 100),
    totalCredit: roundMoney2(creditPaisa / 100),
  };
}

export function extractAccountIdsFromLines(lines: FinLedgerLine[]): string[] {
  const ids = new Set<string>();
  for (const line of lines) {
    if (line.cashAccountId && line.cashAccountId.trim()) {
      ids.add(line.cashAccountId.trim());
    }
  }
  return Array.from(ids).sort();
}

export function computeCashAccountDeltaForLines(accountId: string, lines: FinLedgerLine[]): number {
  let paisa = 0;
  for (const line of lines) {
    if (line.cashAccountId === accountId) {
      paisa += toPaisa(line.debit) - toPaisa(line.credit);
    }
  }
  return roundMoney2(paisa / 100);
}

export function computeAccountBalanceFromLedger(
  accountId: string,
  entries: FinLedgerEntry[]
): number {
  let paisa = 0;
  for (const entry of entries) {
    for (const line of entry.lines || []) {
      if (line.cashAccountId === accountId) {
        paisa += toPaisa(line.debit) - toPaisa(line.credit);
      }
    }
  }
  return roundMoney2(paisa / 100);
}

export function buildTransferLedgerLines(params: {
  fromAccount: Pick<FinAccount, 'id' | 'name'>;
  toAccount: Pick<FinAccount, 'id' | 'name'>;
  amount: number;
  memo?: string;
}): FinLedgerLine[] {
  const safeAmount = roundMoney2(params.amount);
  const fromCoa = resolveCoaForCashAccount(params.fromAccount);
  const toCoa = resolveCoaForCashAccount(params.toAccount);

  const lines: FinLedgerLine[] = [
    {
      coaCode: toCoa.code,
      coaName: params.toAccount.name,
      category: 'asset',
      debit: safeAmount,
      credit: 0,
      cashAccountId: params.toAccount.id,
      memo: params.memo,
    },
    {
      coaCode: fromCoa.code,
      coaName: params.fromAccount.name,
      category: 'asset',
      debit: 0,
      credit: safeAmount,
      cashAccountId: params.fromAccount.id,
      memo: params.memo,
    },
  ];
  assertBalancedLines(lines);
  return lines;
}

export function buildReversalLines(originalLines: FinLedgerLine[]): FinLedgerLine[] {
  const swapped: FinLedgerLine[] = originalLines.map((line) => ({
    coaCode: line.coaCode,
    coaName: line.coaName,
    category: line.category,
    debit: roundMoney2(line.credit),
    credit: roundMoney2(line.debit),
    ...(line.cashAccountId ? { cashAccountId: line.cashAccountId } : {}),
    ...(line.memo ? { memo: line.memo } : {}),
  }));
  assertBalancedLines(swapped);
  return swapped;
}

export function assertUniqueLedgerEntryId(
  candidateId: string,
  existingIds: Iterable<string>
): void {
  const normalized = String(candidateId || '').trim();
  if (!normalized) {
    throw new Error('Ledger entry ID is required.');
  }
  for (const id of existingIds) {
    if (id === normalized) {
      throw new Error(`Duplicate deterministic ledger entry rejected (${normalized}).`);
    }
  }
}

export const NON_CASH_LOSS_ACCOUNT_ID = '__non_cash_asset__';

export function buildManualIncomeExpenseLossLines(params: {
  entryType: 'expense' | 'income' | 'loss';
  amount: number;
  categoryName: string;
  coaCode?: string;
  account: Pick<FinAccount, 'id' | 'name'> | null;
  memo?: string;
}): FinLedgerLine[] {
  const safeAmount = roundMoney2(params.amount);
  if (!(safeAmount > 0)) {
    throw new Error('Amount must be greater than zero.');
  }

  if (params.entryType === 'income') {
    if (!params.account) {
      throw new Error('Deposit account is required for income.');
    }
    const accCoa = resolveCoaForCashAccount(params.account);
    const incCode = params.coaCode || COA_CODES.OTHER_INCOME;
    const incMeta = COA_ACCOUNTS[incCode];
    const lines: FinLedgerLine[] = [
      {
        coaCode: accCoa.code,
        coaName: params.account.name,
        category: 'asset',
        debit: safeAmount,
        credit: 0,
        cashAccountId: params.account.id,
        memo: params.memo,
      },
      {
        coaCode: incCode,
        coaName: params.categoryName || incMeta?.name || 'Other Income',
        category: 'income',
        debit: 0,
        credit: safeAmount,
        memo: params.memo,
      },
    ];
    assertBalancedLines(lines);
    return lines;
  }

  const coaCategory = params.entryType === 'loss' ? 'loss' : 'expense';
  const defaultCode = params.entryType === 'loss' ? COA_CODES.LOSSES : COA_CODES.EXPENSE_GENERAL;
  const resolvedCode = params.coaCode || defaultCode;
  const meta = COA_ACCOUNTS[resolvedCode];

  const creditLine: FinLedgerLine =
    params.account && params.account.id !== NON_CASH_LOSS_ACCOUNT_ID
      ? {
          coaCode: resolveCoaForCashAccount(params.account).code,
          coaName: params.account.name,
          category: 'asset',
          debit: 0,
          credit: safeAmount,
          cashAccountId: params.account.id,
          memo: params.memo,
        }
      : {
          coaCode: COA_CODES.INVENTORY_AT_COST,
          coaName: 'Inventory / Non-Cash Asset',
          category: 'asset',
          debit: 0,
          credit: safeAmount,
          memo: params.memo || 'Non-cash asset write-off',
        };

  const lines: FinLedgerLine[] = [
    {
      coaCode: resolvedCode,
      coaName: params.categoryName || meta?.name || (params.entryType === 'loss' ? 'Losses' : 'Expense'),
      category: coaCategory,
      debit: safeAmount,
      credit: 0,
      memo: params.memo,
    },
    creditLine,
  ];
  assertBalancedLines(lines);
  return lines;
}

/**
 * Pure builder for Historical Expense entries (affectsBalance: false).
 * Posts Dr Expense (category COA code, default 5900) / Cr Opening Adjustment (3900).
 * Intentionally carries NO cashAccountId so account balances, cash totals, and bank totals are untouched.
 */
export function buildHistoricalExpenseLines(params: {
  amount: number;
  categoryName: string;
  coaCode?: string;
  memo?: string;
}): FinLedgerLine[] {
  const safeAmount = roundMoney2(params.amount);
  if (!(safeAmount > 0)) {
    throw new Error('Historical expense amount must be greater than zero.');
  }

  const resolvedCode = params.coaCode || COA_CODES.EXPENSE_GENERAL;
  const meta = COA_ACCOUNTS[resolvedCode];
  const lines: FinLedgerLine[] = [
    {
      coaCode: resolvedCode,
      coaName: params.categoryName || meta?.name || 'Expense',
      category: 'expense',
      debit: safeAmount,
      credit: 0,
      memo: params.memo,
    },
    {
      coaCode: COA_CODES.OPENING_ADJUSTMENT,
      coaName: 'Opening Adjustment',
      category: 'equity',
      debit: 0,
      credit: safeAmount,
      memo: params.memo || 'Historical expense offset (affectsBalance: false)',
    },
  ];
  assertBalancedLines(lines);
  return lines;
}

export function buildSweepAndFeeLines(params: {
  sourceAccount: Pick<FinAccount, 'id' | 'name'>;
  cityBankAccount: Pick<FinAccount, 'id' | 'name'>;
  amount: number;
  fee?: number;
  memo?: string;
}): {
  transferLines: FinLedgerLine[];
  feeExpenseLines: FinLedgerLine[] | null;
} {
  const safeAmount = roundMoney2(params.amount);
  const safeFee = roundMoney2(params.fee ?? 0);
  if (!(safeAmount > 0)) {
    throw new Error('Sweep amount must be greater than zero.');
  }
  if (safeFee < 0) {
    throw new Error('MFS transfer fee cannot be negative.');
  }

  const transferLines = buildTransferLedgerLines({
    fromAccount: params.sourceAccount,
    toAccount: params.cityBankAccount,
    amount: safeAmount,
    memo: params.memo,
  });

  if (safeFee <= 0) {
    return { transferLines, feeExpenseLines: null };
  }

  const feeExpenseLines = buildManualIncomeExpenseLossLines({
    entryType: 'expense',
    amount: safeFee,
    categoryName: 'MFS transfer charge',
    coaCode: COA_CODES.EXPENSE_MFS_CHARGE,
    account: params.sourceAccount,
    memo: params.memo ? `Fee for sweep: ${params.memo}` : `MFS transfer charge (${params.sourceAccount.name})`,
  });

  return { transferLines, feeExpenseLines };
}

export function resolveCoaForReceivableType(type: string): {
  code: string;
  name: string;
  isLiability: boolean;
} {
  if (type === 'supplier_payable_opening') {
    return { code: COA_CODES.SUPPLIER_PAYABLE, name: 'Supplier Payable', isLiability: true };
  }
  if (type === 'customer_due_opening') {
    return { code: COA_CODES.CUSTOMER_DUE, name: 'Customer Due', isLiability: false };
  }
  if (type === 'courier_receivable_opening') {
    return { code: COA_CODES.COURIER_RECEIVABLE, name: 'Courier Receivable', isLiability: false };
  }
  return { code: COA_CODES.OTHER_RECEIVABLES, name: 'Other Receivables', isLiability: false };
}

export function buildReceivableAdjustmentLines(params: {
  receivableType: string;
  personName: string;
  deltaAmount: number; // positive increases receivable/payable; negative reduces
  fundingAccount?: Pick<FinAccount, 'id' | 'name'> | null;
  memo?: string;
}): FinLedgerLine[] {
  const delta = roundMoney2(params.deltaAmount);
  if (delta === 0) {
    throw new Error('Adjustment amount change must be non-zero.');
  }
  const absAmount = Math.abs(delta);
  const recMeta = resolveCoaForReceivableType(params.receivableType);
  const partyLabel = `${recMeta.name} (${params.personName})`;
  const counterLineForCash = params.fundingAccount
    ? {
        coaCode: resolveCoaForCashAccount(params.fundingAccount).code,
        coaName: params.fundingAccount.name,
        category: 'asset' as const,
        cashAccountId: params.fundingAccount.id,
      }
    : {
        coaCode: COA_CODES.OPENING_ADJUSTMENT,
        coaName: 'Opening Adjustment',
        category: 'equity' as const,
      };

  const isIncrease = delta > 0;
  let lines: FinLedgerLine[];

  if (recMeta.isLiability) {
    // Liability increases on Credit, decreases on Debit
    lines = isIncrease
      ? [
          {
            ...counterLineForCash,
            debit: absAmount,
            credit: 0,
            memo: params.memo,
          },
          {
            coaCode: recMeta.code,
            coaName: partyLabel,
            category: 'liability',
            debit: 0,
            credit: absAmount,
            memo: params.memo,
          },
        ]
      : [
          {
            coaCode: recMeta.code,
            coaName: partyLabel,
            category: 'liability',
            debit: absAmount,
            credit: 0,
            memo: params.memo,
          },
          {
            ...counterLineForCash,
            debit: 0,
            credit: absAmount,
            memo: params.memo,
          },
        ];
  } else {
    // Asset Receivable increases on Debit, decreases on Credit
    lines = isIncrease
      ? [
          {
            coaCode: recMeta.code,
            coaName: partyLabel,
            category: 'asset',
            debit: absAmount,
            credit: 0,
            memo: params.memo,
          },
          {
            ...counterLineForCash,
            debit: 0,
            credit: absAmount,
            memo: params.memo,
          },
        ]
      : [
          {
            ...counterLineForCash,
            debit: absAmount,
            credit: 0,
            memo: params.memo,
          },
          {
            coaCode: recMeta.code,
            coaName: partyLabel,
            category: 'asset',
            debit: 0,
            credit: absAmount,
            memo: params.memo,
          },
        ];
  }

  assertBalancedLines(lines);
  return lines;
}

export function buildReceivableReceiptLines(params: {
  receivableType: string;
  personName: string;
  amount: number;
  depositAccount: Pick<FinAccount, 'id' | 'name'>;
  memo?: string;
}): FinLedgerLine[] {
  const safeAmount = roundMoney2(params.amount);
  if (!(safeAmount > 0)) {
    throw new Error('Received amount must be greater than zero.');
  }
  const recMeta = resolveCoaForReceivableType(params.receivableType);
  if (recMeta.isLiability) {
    throw new Error('Use Pay Payable for supplier payables rather than Received.');
  }
  const accCoa = resolveCoaForCashAccount(params.depositAccount);
  const lines: FinLedgerLine[] = [
    {
      coaCode: accCoa.code,
      coaName: params.depositAccount.name,
      category: 'asset',
      debit: safeAmount,
      credit: 0,
      cashAccountId: params.depositAccount.id,
      memo: params.memo,
    },
    {
      coaCode: recMeta.code,
      coaName: `${recMeta.name} (${params.personName})`,
      category: 'asset',
      debit: 0,
      credit: safeAmount,
      memo: params.memo,
    },
  ];
  assertBalancedLines(lines);
  return lines;
}


