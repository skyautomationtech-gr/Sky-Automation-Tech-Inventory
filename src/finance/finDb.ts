import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  setDoc,
  startAfter,
  updateDoc,
  where,
  writeBatch,
  type DocumentSnapshot,
} from '../firebase/meteredFirestore';
import type { QueryConstraint } from 'firebase/firestore';
import { db } from '../firebase/config';
import { handleFirestoreError, OperationType, sanitizeData } from '../firebase/sessionProfile';
import { getDhakaIsoDate } from '../utils/dhakaDate';
import type {
  FinAccount,
  FinAccountRole,
  FinAccountType,
  FinAuditAction,
  FinAuditEntry,
  FinCourier,
  FinCourierDeliveryType,
  FinLedgerEntry,
  FinLedgerEntryType,
  FinNumberDisplayFormat,
  FinOpeningLinkedPaymentMatch,
  FinOpeningWizardPayload,
  FinReceivableEntry,
  FinReceivableType,
  FinSettings,
  UserProfile,
} from '../types';
import {
  assertBalancedLines,
  buildReversalLines,
  buildTransferLedgerLines,
  computeCashAccountDeltaForLines,
  extractAccountIdsFromLines,
} from './chartOfAccounts';
import { roundMoney2 } from './format';
import {
  buildOpeningLedgerEntries,
  buildSeededAccounts,
  buildSeededCouriers,
  FINANCE_OPENING_DATE,
} from './openingDefaults';

export const FIN_COLLECTIONS = {
  ACCOUNTS: 'fin_accounts',
  LEDGER: 'fin_ledger',
  AUDIT: 'fin_audit',
  SETTINGS: 'fin_settings',
  COURIERS: 'fin_couriers',
  RECEIVABLES: 'fin_receivables',
} as const;

const CACHE_TTL_MS = 60 * 1000;

interface CachedValue<T> {
  data: T;
  fetchedAt: number;
}

const finMemoryCache: {
  settings: CachedValue<FinSettings> | null;
  accounts: CachedValue<FinAccount[]> | null;
  couriers: CachedValue<FinCourier[]> | null;
  receivables: CachedValue<FinReceivableEntry[]> | null;
  reversedIds: CachedValue<string[]> | null;
} = {
  settings: null,
  accounts: null,
  couriers: null,
  receivables: null,
  reversedIds: null,
};

function isCacheFresh<T>(entry: CachedValue<T> | null): entry is CachedValue<T> {
  return Boolean(entry && Date.now() - entry.fetchedAt < CACHE_TTL_MS);
}

export function invalidateFinCache(
  keys?: Array<'settings' | 'accounts' | 'couriers' | 'receivables' | 'reversedIds'>
): void {
  if (!keys || keys.length === 0) {
    finMemoryCache.settings = null;
    finMemoryCache.accounts = null;
    finMemoryCache.couriers = null;
    finMemoryCache.receivables = null;
    finMemoryCache.reversedIds = null;
    return;
  }
  for (const key of keys) {
    finMemoryCache[key] = null;
  }
}

export function getDefaultFinSettings(): FinSettings {
  return {
    id: 'config',
    numberFormat: 'bn',
    autoPosting: {
      salesPayments: false,
      advances: false,
      courierSettlement: false,
      supplierPayments: false,
    },
    openingConfirmed: false,
    openingDate: FINANCE_OPENING_DATE,
    updatedAt: 0,
  };
}

function normalizeIdFragment(value: string): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

function buildRandomSuffix(): string {
  return Math.random().toString(36).slice(2, 8);
}

function buildAuditEntry(params: {
  id?: string;
  action: FinAuditAction;
  targetCollection: string;
  targetId: string;
  summary: string;
  details?: Record<string, unknown>;
  user: Pick<UserProfile, 'id' | 'email' | 'name'>;
  createdAt?: number;
}): FinAuditEntry {
  const now = params.createdAt ?? Date.now();
  return {
    id: params.id || `audit_${now}_${buildRandomSuffix()}`,
    action: params.action,
    targetCollection: params.targetCollection,
    targetId: params.targetId,
    summary: params.summary.slice(0, 400),
    ...(params.details ? { details: sanitizeData(params.details) } : {}),
    actorUid: params.user.id,
    actorEmail: params.user.email || '',
    actorName: params.user.name || params.user.email || 'Super Admin',
    createdAt: now,
  };
}

export async function getFinSettings(options?: { forceRefresh?: boolean }): Promise<FinSettings> {
  if (!options?.forceRefresh && isCacheFresh(finMemoryCache.settings)) {
    return finMemoryCache.settings.data;
  }
  const path = `${FIN_COLLECTIONS.SETTINGS}/config`;
  try {
    const snap = await getDoc(doc(db, FIN_COLLECTIONS.SETTINGS, 'config'));
    const defaults = getDefaultFinSettings();
    const resolved: FinSettings = snap.exists()
      ? {
          ...defaults,
          ...(snap.data() as Partial<FinSettings>),
          id: 'config',
          numberFormat: (snap.data()?.numberFormat === 'en' ? 'en' : 'bn') as FinNumberDisplayFormat,
          autoPosting: {
            ...defaults.autoPosting,
            ...(snap.data()?.autoPosting || {}),
          },
        }
      : defaults;
    finMemoryCache.settings = { data: resolved, fetchedAt: Date.now() };
    return resolved;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveFinSettings(
  patch: {
    numberFormat?: FinNumberDisplayFormat;
    autoPosting?: Partial<FinSettings['autoPosting']>;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<FinSettings> {
  const path = `${FIN_COLLECTIONS.SETTINGS}/config`;
  try {
    const current = await getFinSettings({ forceRefresh: true });
    const now = Date.now();
    const next: FinSettings = {
      ...current,
      numberFormat: patch.numberFormat ?? current.numberFormat,
      autoPosting: {
        ...current.autoPosting,
        ...(patch.autoPosting || {}),
      },
      updatedAt: now,
      updatedBy: user.id,
    };
    const batch = writeBatch(db);
    batch.set(doc(db, FIN_COLLECTIONS.SETTINGS, 'config'), sanitizeData(next), { merge: true });
    const audit = buildAuditEntry({
      action: 'SETTINGS_UPDATED',
      targetCollection: FIN_COLLECTIONS.SETTINGS,
      targetId: 'config',
      summary: `Updated Finance settings (digits: ${next.numberFormat})`,
      details: { numberFormat: next.numberFormat, autoPosting: next.autoPosting },
      user,
      createdAt: now,
    });
    batch.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
    await batch.commit();
    finMemoryCache.settings = { data: next, fetchedAt: Date.now() };
    return next;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function getFinAccounts(options?: { forceRefresh?: boolean }): Promise<FinAccount[]> {
  if (!options?.forceRefresh && isCacheFresh(finMemoryCache.accounts)) {
    return finMemoryCache.accounts.data;
  }
  const path = FIN_COLLECTIONS.ACCOUNTS;
  try {
    const q = query(
      collection(db, FIN_COLLECTIONS.ACCOUNTS),
      orderBy('sortOrder', 'asc'),
      limit(100)
    );
    const snap = await getDocs(q);
    const list = snap.docs
      .map((d) => ({ ...(d.data() as FinAccount), id: d.id }))
      .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));
    finMemoryCache.accounts = { data: list, fetchedAt: Date.now() };
    return list;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createFinAccount(
  input: {
    name: string;
    type: FinAccountType;
    role: FinAccountRole;
    note?: string;
    openingBalance?: number;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<FinAccount> {
  const cleanName = input.name.trim();
  if (!cleanName) {
    throw new Error('Account name is required.');
  }
  const safeSlug = normalizeIdFragment(cleanName) || 'account';
  const accountId = `acc_${safeSlug}_${buildRandomSuffix()}`;
  const path = `${FIN_COLLECTIONS.ACCOUNTS}/${accountId}`;
  try {
    const existing = await getFinAccounts();
    const maxSort = existing.reduce((max, acc) => Math.max(max, acc.sortOrder || 0), 6);
    const now = Date.now();
    const initialBal = roundMoney2(Math.max(0, input.openingBalance ?? 0));

    const newAccount: FinAccount = {
      id: accountId,
      name: cleanName.slice(0, 80),
      type: input.type,
      role: input.role,
      openingBalance: initialBal,
      currentBalance: initialBal,
      active: true,
      isSystemSeeded: false,
      sortOrder: maxSort + 1,
      note: (input.note || '').trim().slice(0, 200),
      createdAt: now,
      updatedAt: now,
      createdBy: user.id,
      updatedBy: user.id,
    };

    const batch = writeBatch(db);
    batch.set(doc(db, FIN_COLLECTIONS.ACCOUNTS, accountId), sanitizeData(newAccount));

    if (initialBal > 0) {
      const lines = [
        {
          coaCode: '1090',
          coaName: newAccount.name,
          category: 'asset' as const,
          debit: initialBal,
          credit: 0,
          cashAccountId: accountId,
          memo: 'New account initial balance',
        },
        {
          coaCode: '3900',
          coaName: 'Opening Adjustment',
          category: 'equity' as const,
          debit: 0,
          credit: initialBal,
          memo: `Initial balance for ${newAccount.name}`,
        },
      ];
      const totals = assertBalancedLines(lines);
      const ledgerId = `led_acc_${now}_${buildRandomSuffix()}`;
      const ledgerEntry: FinLedgerEntry = {
        id: ledgerId,
        date: getDhakaIsoDate(new Date(now)),
        type: 'opening',
        amount: totals.totalDebit,
        category: 'Account Initial Balance',
        description: `Initial balance for ${newAccount.name}`,
        lines,
        totalDebit: totals.totalDebit,
        totalCredit: totals.totalCredit,
        accountIds: [accountId],
        isPreOpening: false,
        isOpening: true,
        source: { type: 'system', id: accountId },
        createdAt: now,
        createdBy: user.id,
        createdByName: user.name || user.email || 'Super Admin',
      };
      batch.set(doc(db, FIN_COLLECTIONS.LEDGER, ledgerId), sanitizeData(ledgerEntry));
    }

    const audit = buildAuditEntry({
      action: 'ACCOUNT_CREATED',
      targetCollection: FIN_COLLECTIONS.ACCOUNTS,
      targetId: accountId,
      summary: `Created account ${newAccount.name} (${newAccount.type})`,
      details: { accountId, type: newAccount.type, role: newAccount.role, initialBal },
      user,
      createdAt: now,
    });
    batch.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));

    await batch.commit();
    invalidateFinCache(['accounts']);
    return newAccount;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateFinAccount(
  accountId: string,
  patch: {
    name?: string;
    note?: string;
    active?: boolean;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<void> {
  const path = `${FIN_COLLECTIONS.ACCOUNTS}/${accountId}`;
  try {
    const now = Date.now();
    const updatePayload: Record<string, unknown> = {
      updatedAt: now,
      updatedBy: user.id,
    };
    if (typeof patch.name === 'string') {
      const clean = patch.name.trim();
      if (!clean) throw new Error('Account name cannot be empty.');
      updatePayload.name = clean.slice(0, 80);
    }
    if (typeof patch.note === 'string') {
      updatePayload.note = patch.note.trim().slice(0, 200);
    }
    if (typeof patch.active === 'boolean') {
      updatePayload.active = patch.active;
    }

    const batch = writeBatch(db);
    batch.update(doc(db, FIN_COLLECTIONS.ACCOUNTS, accountId), sanitizeData(updatePayload));
    const audit = buildAuditEntry({
      action: 'ACCOUNT_UPDATED',
      targetCollection: FIN_COLLECTIONS.ACCOUNTS,
      targetId: accountId,
      summary: `Updated account ${accountId}`,
      details: updatePayload,
      user,
      createdAt: now,
    });
    batch.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
    await batch.commit();
    invalidateFinCache(['accounts']);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function postTransferTransaction(
  params: {
    fromAccountId: string;
    toAccountId: string;
    amount: number;
    date?: string;
    note?: string;
    idempotencyKey?: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<FinLedgerEntry> {
  const { fromAccountId, toAccountId } = params;
  const amount = roundMoney2(params.amount);
  if (!fromAccountId || !toAccountId) {
    throw new Error('Both source and destination accounts are required.');
  }
  if (fromAccountId === toAccountId) {
    throw new Error('Source and destination accounts must be different.');
  }
  if (!(amount > 0)) {
    throw new Error('Transfer amount must be greater than zero.');
  }

  const now = Date.now();
  const date = params.date || getDhakaIsoDate(new Date(now));
  const ledgerId = params.idempotencyKey
    ? `trf_${normalizeIdFragment(params.idempotencyKey)}`
    : `trf_${now}_${buildRandomSuffix()}`;
  const path = `${FIN_COLLECTIONS.LEDGER}/${ledgerId}`;

  try {
    const createdEntry = await runTransaction(db, async (tx) => {
      const fromRef = doc(db, FIN_COLLECTIONS.ACCOUNTS, fromAccountId);
      const toRef = doc(db, FIN_COLLECTIONS.ACCOUNTS, toAccountId);
      const ledgerRef = doc(db, FIN_COLLECTIONS.LEDGER, ledgerId);

      const [fromSnap, toSnap, ledgerSnap] = await Promise.all([
        tx.get(fromRef),
        tx.get(toRef),
        tx.get(ledgerRef),
      ]);

      if (ledgerSnap.exists()) {
        throw new Error(`Duplicate transfer rejected (${ledgerId}).`);
      }
      if (!fromSnap.exists() || !toSnap.exists()) {
        throw new Error('Selected account could not be found.');
      }

      const fromAcc = { ...(fromSnap.data() as FinAccount), id: fromSnap.id };
      const toAcc = { ...(toSnap.data() as FinAccount), id: toSnap.id };

      if (!fromAcc.active || !toAcc.active) {
        throw new Error('Cannot transfer using an inactive account.');
      }
      if (roundMoney2(fromAcc.currentBalance) < amount) {
        throw new Error(
          `Insufficient balance in ${fromAcc.name} (available ৳${roundMoney2(fromAcc.currentBalance).toFixed(2)}).`
        );
      }

      const lines = buildTransferLedgerLines({
        fromAccount: fromAcc,
        toAccount: toAcc,
        amount,
        memo: params.note?.trim(),
      });
      const totals = assertBalancedLines(lines);

      const nextFromBal = roundMoney2(fromAcc.currentBalance - amount);
      const nextToBal = roundMoney2(toAcc.currentBalance + amount);

      const noteSuffix = params.note?.trim() ? ` — ${params.note.trim()}` : '';
      const entry: FinLedgerEntry = {
        id: ledgerId,
        date,
        type: 'transfer',
        amount: totals.totalDebit,
        category: 'Internal Transfer',
        description: `Transfer: ${fromAcc.name} → ${toAcc.name}${noteSuffix}`.slice(0, 380),
        lines,
        totalDebit: totals.totalDebit,
        totalCredit: totals.totalCredit,
        accountIds: extractAccountIdsFromLines(lines),
        isPreOpening: false,
        isOpening: false,
        source: {
          type: 'manual_transfer',
          note: params.note?.trim() || undefined,
        },
        createdAt: now,
        createdBy: user.id,
        createdByName: user.name || user.email || 'Super Admin',
      };

      const audit = buildAuditEntry({
        action: 'TRANSFER_POSTED',
        targetCollection: FIN_COLLECTIONS.LEDGER,
        targetId: ledgerId,
        summary: `Transferred ৳${amount.toFixed(2)} from ${fromAcc.name} to ${toAcc.name}`,
        details: { fromAccountId, toAccountId, amount, date },
        user,
        createdAt: now,
      });

      tx.update(fromRef, {
        currentBalance: nextFromBal,
        updatedAt: now,
        updatedBy: user.id,
      });
      tx.update(toRef, {
        currentBalance: nextToBal,
        updatedAt: now,
        updatedBy: user.id,
      });
      tx.set(ledgerRef, sanitizeData(entry));
      tx.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));

      return entry;
    });

    invalidateFinCache(['accounts']);
    return createdEntry;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function reverseLedgerEntryTransaction(
  params: {
    entryId: string;
    reason: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<FinLedgerEntry> {
  const cleanReason = params.reason.trim();
  if (!cleanReason) {
    throw new Error('A reversal reason is required.');
  }
  const reversalId = `rev_${params.entryId}`;
  const path = `${FIN_COLLECTIONS.LEDGER}/${reversalId}`;
  const now = Date.now();
  const today = getDhakaIsoDate(new Date(now));

  try {
    const created = await runTransaction(db, async (tx) => {
      const origRef = doc(db, FIN_COLLECTIONS.LEDGER, params.entryId);
      const revRef = doc(db, FIN_COLLECTIONS.LEDGER, reversalId);

      const [origSnap, revSnap] = await Promise.all([tx.get(origRef), tx.get(revRef)]);
      if (!origSnap.exists()) {
        throw new Error('Original ledger entry was not found.');
      }
      if (revSnap.exists()) {
        throw new Error('This ledger entry has already been reversed.');
      }

      const original = { ...(origSnap.data() as FinLedgerEntry), id: origSnap.id };
      if (original.type === 'reversal' || original.reversesEntryId) {
        throw new Error('Cannot reverse a reversal entry.');
      }

      const reversalLines = buildReversalLines(original.lines);
      const totals = assertBalancedLines(reversalLines);
      const affectedAccountIds = extractAccountIdsFromLines(reversalLines);

      const accountSnaps = await Promise.all(
        affectedAccountIds.map((accId) => tx.get(doc(db, FIN_COLLECTIONS.ACCOUNTS, accId)))
      );

      for (let i = 0; i < affectedAccountIds.length; i += 1) {
        const accId = affectedAccountIds[i];
        const accSnap = accountSnaps[i];
        if (!accSnap.exists()) continue;
        const acc = accSnap.data() as FinAccount;
        const delta = computeCashAccountDeltaForLines(accId, reversalLines);
        if (delta !== 0) {
          tx.update(doc(db, FIN_COLLECTIONS.ACCOUNTS, accId), {
            currentBalance: roundMoney2((acc.currentBalance || 0) + delta),
            updatedAt: now,
            updatedBy: user.id,
          });
        }
      }

      const reversalEntry: FinLedgerEntry = {
        id: reversalId,
        date: today,
        type: 'reversal',
        amount: totals.totalDebit,
        category: original.category || 'Reversal',
        description: `Reversal of [${original.description}]: ${cleanReason}`.slice(0, 390),
        lines: reversalLines,
        totalDebit: totals.totalDebit,
        totalCredit: totals.totalCredit,
        accountIds: affectedAccountIds,
        isPreOpening: original.isPreOpening,
        isOpening: original.isOpening,
        ...(original.sellingBrand ? { sellingBrand: original.sellingBrand } : {}),
        reversesEntryId: original.id,
        reversalReason: cleanReason.slice(0, 250),
        source: {
          type: 'manual_reversal',
          id: original.id,
          note: cleanReason.slice(0, 250),
        },
        createdAt: now,
        createdBy: user.id,
        createdByName: user.name || user.email || 'Super Admin',
      };

      const audit = buildAuditEntry({
        action: 'ENTRY_REVERSED',
        targetCollection: FIN_COLLECTIONS.LEDGER,
        targetId: reversalId,
        summary: `Reversed ledger entry ${original.id}: ${cleanReason.slice(0, 120)}`,
        details: {
          reversesEntryId: original.id,
          reason: cleanReason,
          amount: totals.totalDebit,
        },
        user,
        createdAt: now,
      });

      tx.set(revRef, sanitizeData(reversalEntry));
      tx.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
      return reversalEntry;
    });

    invalidateFinCache(['accounts', 'reversedIds']);
    return created;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export interface FinLedgerPageResult {
  entries: FinLedgerEntry[];
  hasMore: boolean;
  lastDoc: DocumentSnapshot | null;
}

export async function getLedgerPage(params: {
  pageSize?: number;
  cursor?: DocumentSnapshot | null;
  startDate?: string;
  endDate?: string;
  accountId?: string;
  type?: FinLedgerEntryType | 'all';
}): Promise<FinLedgerPageResult> {
  const pageSize = Math.min(Math.max(params.pageSize ?? 30, 10), 50);
  const constraints: QueryConstraint[] = [];

  if (params.accountId && params.accountId !== 'all') {
    constraints.push(where('accountIds', 'array-contains', params.accountId));
  }
  if (params.type && params.type !== 'all') {
    constraints.push(where('type', '==', params.type));
  }
  if (params.startDate) {
    constraints.push(where('date', '>=', params.startDate));
  }
  if (params.endDate) {
    constraints.push(where('date', '<=', params.endDate));
  }

  constraints.push(orderBy('date', 'desc'));
  constraints.push(orderBy('createdAt', 'desc'));
  if (params.cursor) {
    constraints.push(startAfter(params.cursor));
  }
  constraints.push(limit(pageSize + 1));

  try {
    const snap = await getDocs(query(collection(db, FIN_COLLECTIONS.LEDGER), ...constraints));
    const hasMore = snap.docs.length > pageSize;
    const docs = hasMore ? snap.docs.slice(0, pageSize) : snap.docs;
    const entries = docs.map((d) => ({ ...(d.data() as FinLedgerEntry), id: d.id }));
    const lastDoc = docs.length > 0 ? docs[docs.length - 1] : null;
    return { entries, hasMore, lastDoc };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, FIN_COLLECTIONS.LEDGER);
  }
}

export async function getReversedEntryIdsSet(options?: {
  forceRefresh?: boolean;
}): Promise<Set<string>> {
  if (!options?.forceRefresh && isCacheFresh(finMemoryCache.reversedIds)) {
    return new Set(finMemoryCache.reversedIds.data);
  }
  try {
    const snap = await getDocs(
      query(
        collection(db, FIN_COLLECTIONS.LEDGER),
        where('type', '==', 'reversal'),
        orderBy('date', 'desc'),
        orderBy('createdAt', 'desc'),
        limit(100)
      )
    );
    const ids = snap.docs
      .map((d) => String((d.data() as FinLedgerEntry).reversesEntryId || '').trim())
      .filter(Boolean);
    finMemoryCache.reversedIds = { data: ids, fetchedAt: Date.now() };
    return new Set(ids);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, FIN_COLLECTIONS.LEDGER);
  }
}

export async function getFinCouriers(options?: { forceRefresh?: boolean }): Promise<FinCourier[]> {
  if (!options?.forceRefresh && isCacheFresh(finMemoryCache.couriers)) {
    return finMemoryCache.couriers.data;
  }
  try {
    const snap = await getDocs(
      query(collection(db, FIN_COLLECTIONS.COURIERS), orderBy('sortOrder', 'asc'), limit(100))
    );
    const list = snap.docs
      .map((d) => ({ ...(d.data() as FinCourier), id: d.id }))
      .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));
    finMemoryCache.couriers = { data: list, fetchedAt: Date.now() };
    return list;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, FIN_COLLECTIONS.COURIERS);
  }
}

export async function upsertFinCourier(
  input: {
    id?: string;
    name: string;
    coverageNote: string;
    deliveryType: FinCourierDeliveryType;
    defaultSettlementAccountId: string;
    active?: boolean;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<FinCourier> {
  const cleanName = input.name.trim();
  if (!cleanName) throw new Error('Courier name is required.');
  const now = Date.now();
  const isNew = !input.id;
  const courierId = input.id || `cour_${normalizeIdFragment(cleanName) || 'courier'}_${buildRandomSuffix()}`;
  const path = `${FIN_COLLECTIONS.COURIERS}/${courierId}`;

  try {
    const existingList = await getFinCouriers();
    const existing = existingList.find((c) => c.id === courierId);
    const maxSort = existingList.reduce((max, c) => Math.max(max, c.sortOrder || 0), 4);

    const record: FinCourier = {
      id: courierId,
      name: cleanName.slice(0, 80),
      coverageNote: input.coverageNote.trim().slice(0, 160),
      deliveryType: input.deliveryType,
      defaultSettlementAccountId: input.defaultSettlementAccountId || 'city_bank',
      active: input.active ?? existing?.active ?? true,
      sortOrder: existing?.sortOrder ?? maxSort + 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const batch = writeBatch(db);
    if (isNew || !existing) {
      batch.set(doc(db, FIN_COLLECTIONS.COURIERS, courierId), sanitizeData(record));
    } else {
      batch.update(doc(db, FIN_COLLECTIONS.COURIERS, courierId), sanitizeData(record));
    }
    const audit = buildAuditEntry({
      action: isNew ? 'COURIER_CREATED' : 'COURIER_UPDATED',
      targetCollection: FIN_COLLECTIONS.COURIERS,
      targetId: courierId,
      summary: `${isNew ? 'Added' : 'Updated'} courier ${record.name}`,
      details: {
        courierId,
        deliveryType: record.deliveryType,
        defaultSettlementAccountId: record.defaultSettlementAccountId,
        active: record.active,
      },
      user,
      createdAt: now,
    });
    batch.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
    await batch.commit();
    invalidateFinCache(['couriers']);
    return record;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function getFinReceivables(options?: {
  forceRefresh?: boolean;
}): Promise<FinReceivableEntry[]> {
  if (!options?.forceRefresh && isCacheFresh(finMemoryCache.receivables)) {
    return finMemoryCache.receivables.data;
  }
  try {
    const snap = await getDocs(
      query(
        collection(db, FIN_COLLECTIONS.RECEIVABLES),
        orderBy('createdAt', 'desc'),
        limit(100)
      )
    );
    const list = snap.docs.map((d) => ({ ...(d.data() as FinReceivableEntry), id: d.id }));
    finMemoryCache.receivables = { data: list, fetchedAt: Date.now() };
    return list;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, FIN_COLLECTIONS.RECEIVABLES);
  }
}

/**
 * Read-only lookup to find the existing ৳600 Pre-Order payment in `preOrders/{id}/payments`
 * so the Opening Wizard can link it without creating any duplicate Pre-Order records.
 */
export async function findExistingPreOrderAdvanceMatch(
  expectedAmount = 600
): Promise<FinOpeningLinkedPaymentMatch | null> {
  try {
    const paymentsSnap = await getDocs(
      query(collectionGroup(db, 'payments'), orderBy('createdAt', 'desc'), limit(25))
    );
    const matchDoc = paymentsSnap.docs.find((d) => {
      const data = d.data() as any;
      const amt = roundMoney2(Number(data?.amount || 0));
      const isRejected = data?.status === 'rejected';
      const isCustomerInflow =
        data?.type === 'advance' || data?.type === 'installment' || data?.type === 'additional';
      return !isRejected && isCustomerInflow && amt === roundMoney2(expectedAmount);
    });

    if (!matchDoc) return null;
    const pData = matchDoc.data() as any;
    const preOrderRef = matchDoc.ref.parent.parent;
    let customerName: string | undefined;
    if (preOrderRef) {
      const parentSnap = await getDoc(preOrderRef);
      if (parentSnap.exists()) {
        customerName = (parentSnap.data() as any)?.customerName || undefined;
      }
    }

    return {
      paymentId: matchDoc.id,
      preOrderId: pData.preOrderId || preOrderRef?.id || '',
      preOrderNumber: pData.preOrderNumber || undefined,
      customerName,
      amount: roundMoney2(Number(pData.amount || expectedAmount)),
      method: pData.method || undefined,
      date: pData.date || undefined,
    };
  } catch (err) {
    console.warn('[Finance] Pre-order ৳600 advance lookup skipped:', err);
    return null;
  }
}

/**
 * Atomically seeds the 6 cash/bank/MFS accounts, 4 couriers, opening double-entry ledger entries,
 * pre-opening expenses/losses, Sakibul/opening receivables, and marks `fin_settings/config.openingConfirmed = true`.
 * Fails immediately if already confirmed to prevent duplicate opening postings.
 */
export async function confirmOpeningBalancesBatch(params: {
  payload: FinOpeningWizardPayload;
  linkedPreOrderPayment: FinOpeningLinkedPaymentMatch | null;
  user: Pick<UserProfile, 'id' | 'email' | 'name'>;
}): Promise<FinSettings> {
  const { payload, linkedPreOrderPayment, user } = params;
  const settingsPath = `${FIN_COLLECTIONS.SETTINGS}/config`;

  try {
    const currentSettings = await getFinSettings({ forceRefresh: true });
    if (currentSettings.openingConfirmed) {
      throw new Error('Opening balances have already been confirmed and locked.');
    }

    const now = Date.now();
    const openingDate = payload.openingDate || FINANCE_OPENING_DATE;
    const actorName = user.name || user.email || 'Super Admin';

    const accounts = buildSeededAccounts(payload, now, user.id);
    const couriers = buildSeededCouriers(now);
    const ledgerEntries = buildOpeningLedgerEntries({
      payload,
      linkedPreOrderPayment,
      actorUid: user.id,
      actorName,
      createdAt: now,
    });

    const receivables: FinReceivableEntry[] = [
      {
        id: 'opening_other_sakibul',
        type: 'other_receivable',
        personName: 'Sakibul',
        description: 'Other receivable recorded in Opening Balances Wizard',
        amount:
          payload.sakibulAmount !== null && Number.isFinite(payload.sakibulAmount)
            ? roundMoney2(Math.max(0, payload.sakibulAmount))
            : null,
        status: 'open',
        isOpening: true,
        date: openingDate,
        createdAt: now,
        updatedAt: now,
        createdBy: user.id,
      },
    ];

    if (roundMoney2(payload.customerDueOpening) > 0) {
      receivables.push({
        id: 'opening_customer_due_2026_12_01',
        type: 'customer_due_opening',
        personName: 'Opening Customer Due',
        description: 'Opening customer receivable baseline',
        amount: roundMoney2(payload.customerDueOpening),
        status: 'open',
        isOpening: true,
        date: openingDate,
        createdAt: now + 1,
        updatedAt: now + 1,
        createdBy: user.id,
      });
    }
    if (roundMoney2(payload.supplierPayableOpening) > 0) {
      receivables.push({
        id: 'opening_supplier_payable_2026_12_01',
        type: 'supplier_payable_opening',
        personName: 'Opening Supplier Payable',
        description: 'Opening supplier payable baseline',
        amount: roundMoney2(payload.supplierPayableOpening),
        status: 'open',
        isOpening: true,
        date: openingDate,
        createdAt: now + 2,
        updatedAt: now + 2,
        createdBy: user.id,
      });
    }
    if (roundMoney2(payload.courierReceivableOpening) > 0) {
      receivables.push({
        id: 'opening_courier_receivable_2026_12_01',
        type: 'courier_receivable_opening',
        personName: 'Opening Courier Receivable',
        description: 'Opening courier COD receivable baseline',
        amount: roundMoney2(payload.courierReceivableOpening),
        status: 'open',
        isOpening: true,
        date: openingDate,
        createdAt: now + 3,
        updatedAt: now + 3,
        createdBy: user.id,
      });
    }

    (payload.customItems || []).forEach((item, idx) => {
      if (!item.personName.trim() || !(roundMoney2(item.amount) > 0)) return;
      receivables.push({
        id: `opening_custom_${now}_${idx}`,
        type: item.type,
        personName: item.personName.trim().slice(0, 100),
        description: (item.description || item.personName).trim().slice(0, 200),
        amount: roundMoney2(item.amount),
        status: 'open',
        isOpening: true,
        date: openingDate,
        createdAt: now + 10 + idx,
        updatedAt: now + 10 + idx,
        createdBy: user.id,
      });
    });

    const nextSettings: FinSettings = {
      ...currentSettings,
      id: 'config',
      openingConfirmed: true,
      openingDate,
      openingConfirmedAt: now,
      openingConfirmedBy: user.id,
      openingConfirmedByName: actorName,
      updatedAt: now,
      updatedBy: user.id,
    };

    const audit = buildAuditEntry({
      id: `audit_opening_${now}`,
      action: 'OPENING_CONFIRMED',
      targetCollection: FIN_COLLECTIONS.SETTINGS,
      targetId: 'config',
      summary: `Confirmed Opening Balances (${openingDate}) with ${accounts.length} accounts, ${couriers.length} couriers, ${ledgerEntries.length} ledger entries`,
      details: {
        openingDate,
        investmentAmount: roundMoney2(payload.investmentAmount),
        cityBankBalance: roundMoney2(payload.cityBankBalance),
        customerAdvanceAmount: roundMoney2(payload.customerAdvanceAmount),
        expensesCount: payload.expenses.length,
        lossesCount: payload.losses.length,
        sakibulAmount: receivables[0].amount,
      },
      user,
      createdAt: now,
    });

    const batch = writeBatch(db);
    for (const acc of accounts) {
      batch.set(doc(db, FIN_COLLECTIONS.ACCOUNTS, acc.id), sanitizeData(acc));
    }
    for (const courier of couriers) {
      batch.set(doc(db, FIN_COLLECTIONS.COURIERS, courier.id), sanitizeData(courier));
    }
    for (const entry of ledgerEntries) {
      batch.set(doc(db, FIN_COLLECTIONS.LEDGER, entry.id), sanitizeData(entry));
    }
    for (const rec of receivables) {
      batch.set(doc(db, FIN_COLLECTIONS.RECEIVABLES, rec.id), sanitizeData(rec));
    }
    batch.set(doc(db, FIN_COLLECTIONS.SETTINGS, 'config'), sanitizeData(nextSettings));
    batch.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));

    await batch.commit();
    invalidateFinCache();
    return nextSettings;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, settingsPath);
  }
}

export async function upsertFinReceivable(
  input: {
    id?: string;
    type: FinReceivableType;
    personName: string;
    description: string;
    amount: number | null;
    date?: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<FinReceivableEntry> {
  const cleanName = input.personName.trim();
  if (!cleanName) throw new Error('Party or person name is required.');
  const now = Date.now();
  const entryId =
    input.id || `rec_${normalizeIdFragment(cleanName) || 'item'}_${now}_${buildRandomSuffix()}`;
  const path = `${FIN_COLLECTIONS.RECEIVABLES}/${entryId}`;

  try {
    const existingSnap = input.id ? await getDoc(doc(db, FIN_COLLECTIONS.RECEIVABLES, entryId)) : null;
    const existing = existingSnap?.exists() ? (existingSnap.data() as FinReceivableEntry) : null;
    const nextRecord: FinReceivableEntry = {
      id: entryId,
      type: input.type,
      personName: cleanName.slice(0, 120),
      description: (input.description || cleanName).trim().slice(0, 300),
      amount:
        input.amount !== null && Number.isFinite(input.amount)
          ? roundMoney2(Math.max(0, input.amount))
          : null,
      status: existing?.status || 'open',
      isOpening: existing?.isOpening ?? true,
      date: existing?.date || input.date || FINANCE_OPENING_DATE,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      createdBy: existing?.createdBy || user.id,
    };

    const batch = writeBatch(db);
    if (existing) {
      batch.update(doc(db, FIN_COLLECTIONS.RECEIVABLES, entryId), sanitizeData(nextRecord));
    } else {
      batch.set(doc(db, FIN_COLLECTIONS.RECEIVABLES, entryId), sanitizeData(nextRecord));
    }
    const audit = buildAuditEntry({
      action: 'RECEIVABLE_CREATED',
      targetCollection: FIN_COLLECTIONS.RECEIVABLES,
      targetId: entryId,
      summary: `${existing ? 'Updated' : 'Recorded'} ${nextRecord.type} for ${nextRecord.personName}`,
      details: { amount: nextRecord.amount, type: nextRecord.type },
      user,
      createdAt: now,
    });
    batch.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
    await batch.commit();
    invalidateFinCache(['receivables']);
    return nextRecord;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

