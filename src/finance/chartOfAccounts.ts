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
  COURIER_RECEIVABLE: '1300',
  CUSTOMER_DUE: '1310',
  OTHER_RECEIVABLES: '1320',

  // Liabilities
  CUSTOMER_ADVANCES: '2100',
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

  // Expenses
  COGS: '5000',
  EXPENSE_PAYMENT_CARD: '5100',
  EXPENSE_TRANSPORT: '5200',
  EXPENSE_PACKAGING: '5300',
  EXPENSE_OFFICE_SUPPLIES: '5400',
  EXPENSE_MARKETING: '5500',
  EXPENSE_GENERAL: '5900',

  // Losses
  LOSSES: '6000',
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
  [COA_CODES.EXPENSE_TRANSPORT]: {
    code: COA_CODES.EXPENSE_TRANSPORT,
    name: 'Transport',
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

