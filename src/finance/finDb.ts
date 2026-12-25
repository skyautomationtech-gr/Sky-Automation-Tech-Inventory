import {
  collection,
  collectionGroup,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  setDoc,
  startAfter,
  where,
  writeBatch,
  type DocumentSnapshot,
} from '../firebase/meteredFirestore';
import type { QueryConstraint } from 'firebase/firestore';
import { db } from '../firebase/config';
import {
  handleFirestoreError,
  isPermanentSuperAdminEmail,
  localStore,
  OperationType,
  sanitizeData,
} from '../firebase/sessionProfile';
import { getDhakaIsoDate } from '../utils/dhakaDate';
import type {
  FinAccount,
  FinAccountRole,
  FinAccountType,
  FinAuditAction,
  FinAuditEntry,
  FinBalanceIntegrityReport,
  FinCategory,
  FinCategoryGroup,
  FinCategoryTotalBreakdown,
  FinCourier,
  FinCourierDeliveryType,
  FinDailySummaryDoc,
  FinGlobalSummaryDoc,
  FinLedgerEntry,
  FinLedgerEntryType,
  FinLedgerSummaryAggregations,
  FinNumberDisplayFormat,
  FinOpeningLinkedPaymentMatch,
  FinOpeningWizardPayload,
  FinReceiptAttachment,
  FinReceivableEntry,
  FinReceivableType,
  FinSettings,
  UserProfile,
} from '../types';
import {
  NON_CASH_LOSS_ACCOUNT_ID,
  assertBalancedLines,
  buildHistoricalExpenseLines,
  buildManualIncomeExpenseLossLines,
  buildReceivableAdjustmentLines,
  buildReceivableReceiptLines,
  buildReversalLines,
  buildSweepAndFeeLines,
  buildTransferLedgerLines,
  computeCashAccountDeltaForLines,
  extractAccountIdsFromLines,
} from './chartOfAccounts';
import {
  DEFAULT_FIN_CATEGORIES,
  getDefaultCoaForCategoryGroup,
  mergeCategoriesWithDefaults,
} from './categories';
import { roundMoney2 } from './format';
import {
  buildOpeningLedgerEntries,
  buildSeededAccounts,
  buildSeededCouriers,
  FINANCE_OPENING_DATE,
} from './openingDefaults';
import {
  applyLedgerEntryToSummaryState,
  buildEmptyGlobalSummary,
  computeBalanceIntegrityReportFromEntries,
  createSummaryMutableState,
  enumerateDateRangeIso,
  fetchBoundedLedgerForIntegrityOrRebuild,
  FIN_SUMMARY_COLLECTION,
  FIN_SUMMARY_MAX_DAILY_DOCS,
  getFinSummaryDailyDocId,
  getFinSummaryDailyRef,
  getFinSummaryGlobalRef,
  readFinSummaryRefsInTransaction,
  summaryDailyDocsToLedgerAggregations,
  summaryGlobalToLedgerAggregations,
  writeFinSummaryStateInTransaction,
} from './finSummary';

export const FIN_COLLECTIONS = {
  ACCOUNTS: 'fin_accounts',
  LEDGER: 'fin_ledger',
  AUDIT: 'fin_audit',
  SETTINGS: 'fin_settings',
  COURIERS: 'fin_couriers',
  RECEIVABLES: 'fin_receivables',
  CATEGORIES: 'fin_categories',
  RECEIPTS: 'fin_receipts',
  SUMMARY: FIN_SUMMARY_COLLECTION,
} as const;

export const FIN_CACHE_TTL_MS = 2 * 60 * 1000;
export const FIN_META_CACHE_TTL_MS = 15 * 60 * 1000;

const FIN_LOCAL_CACHE_KEYS = {
  settings: 'fin_meta_settings',
  accounts: 'fin_meta_accounts',
  categories: 'fin_meta_categories',
  couriers: 'fin_meta_couriers',
  reversedIds: 'fin_meta_reversed_ids',
} as const;

type FinMetaCacheKey = keyof typeof FIN_LOCAL_CACHE_KEYS;

function readFinMetaCache<T>(key: FinMetaCacheKey): T | null {
  const mem = finMemoryCache[key] as CachedValue<T> | null | undefined;
  if (mem && Date.now() - mem.fetchedAt < FIN_META_CACHE_TTL_MS) {
    return mem.data;
  }
  const persisted = localStore.getFresh<T>(FIN_LOCAL_CACHE_KEYS[key], FIN_META_CACHE_TTL_MS);
  if (persisted !== null && persisted !== undefined) {
    (finMemoryCache as any)[key] = { data: persisted, fetchedAt: Date.now() };
    return persisted;
  }
  return null;
}

function writeFinMetaCache<T>(key: FinMetaCacheKey, data: T): void {
  (finMemoryCache as any)[key] = { data, fetchedAt: Date.now() };
  try {
    localStore.set(FIN_LOCAL_CACHE_KEYS[key], data);
  } catch {}
}

function clearFinMetaCache(key?: FinMetaCacheKey): void {
  if (!key) {
    (Object.values(FIN_LOCAL_CACHE_KEYS) as string[]).forEach((storageKey) => {
      try {
        localStore.invalidate(storageKey);
      } catch {}
    });
    return;
  }
  try {
    localStore.invalidate(FIN_LOCAL_CACHE_KEYS[key]);
  } catch {}
}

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
  categories: CachedValue<FinCategory[]> | null;
  summaryGlobal: CachedValue<FinGlobalSummaryDoc | null> | null;
  summaryDaily: Map<string, CachedValue<FinDailySummaryDoc | null>>;
  aggregations: Map<string, CachedValue<FinLedgerSummaryAggregations>>;
  receipts: Map<string, CachedValue<FinReceiptAttachment | null>>;
  ledgerPages: Map<string, CachedValue<FinLedgerPageResult>>;
} = {
  settings: null,
  accounts: null,
  couriers: null,
  receivables: null,
  reversedIds: null,
  categories: null,
  summaryGlobal: null,
  summaryDaily: new Map(),
  aggregations: new Map(),
  receipts: new Map(),
  ledgerPages: new Map(),
};

const finInFlight = new Map<string, Promise<unknown>>();
const finPageCacheClearers = new Set<() => void>();

export function registerFinPageCacheClearer(clearer: () => void): () => void {
  finPageCacheClearers.add(clearer);
  return () => {
    finPageCacheClearers.delete(clearer);
  };
}

function dedupeFinRead<T>(key: string, fetcher: () => Promise<T>, bypass?: boolean): Promise<T> {
  if (!bypass) {
    const existing = finInFlight.get(key) as Promise<T> | undefined;
    if (existing) return existing;
  }
  const p = fetcher().finally(() => {
    if (finInFlight.get(key) === p) {
      finInFlight.delete(key);
    }
  });
  finInFlight.set(key, p);
  return p;
}

function isCacheFresh<T>(entry: CachedValue<T> | null | undefined): entry is CachedValue<T> {
  return Boolean(entry && Date.now() - entry.fetchedAt < FIN_CACHE_TTL_MS);
}

export type FinCacheKey =
  | 'settings'
  | 'accounts'
  | 'couriers'
  | 'receivables'
  | 'reversedIds'
  | 'categories'
  | 'summaryGlobal'
  | 'summaryDaily'
  | 'aggregations'
  | 'receipts'
  | 'ledgerPages';

export function invalidateFinCache(keys?: FinCacheKey[]): void {
  if (!keys || keys.length === 0) {
    finMemoryCache.settings = null;
    finMemoryCache.accounts = null;
    finMemoryCache.couriers = null;
    finMemoryCache.receivables = null;
    finMemoryCache.reversedIds = null;
    finMemoryCache.categories = null;
    finMemoryCache.summaryGlobal = null;
    finMemoryCache.summaryDaily.clear();
    finMemoryCache.aggregations.clear();
    finMemoryCache.receipts.clear();
    finMemoryCache.ledgerPages.clear();
    clearFinMetaCache();
    finPageCacheClearers.forEach((fn) => {
      try {
        fn();
      } catch {}
    });
    return;
  }
  let shouldClearPages = false;
  for (const key of keys) {
    if (key === 'aggregations') {
      finMemoryCache.aggregations.clear();
      shouldClearPages = true;
    } else if (key === 'receipts') {
      finMemoryCache.receipts.clear();
    } else if (key === 'summaryDaily') {
      finMemoryCache.summaryDaily.clear();
      shouldClearPages = true;
    } else if (key === 'ledgerPages') {
      finMemoryCache.ledgerPages.clear();
      shouldClearPages = true;
    } else {
      if (key === 'accounts' || key === 'summaryGlobal' || key === 'reversedIds') {
        shouldClearPages = true;
      }
      finMemoryCache[key] = null;
      if (key in FIN_LOCAL_CACHE_KEYS) {
        clearFinMetaCache(key as FinMetaCacheKey);
      }
    }
  }
  if (shouldClearPages) {
    finMemoryCache.ledgerPages.clear();
    finPageCacheClearers.forEach((fn) => {
      try {
        fn();
      } catch {}
    });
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
    saleRecognitionPoint: 'confirmation',
    legacyAccountingPostingsEnabled: false,
    courierUnsettledThresholdDays: 7,
    defaultCashAccountId: 'city_bank',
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
  if (!options?.forceRefresh) {
    const cached = readFinMetaCache<FinSettings>('settings');
    if (cached) return cached;
  }
  const path = `${FIN_COLLECTIONS.SETTINGS}/config`;
  return dedupeFinRead(
    'settings',
    async () => {
      try {
        const snap = await getDoc(doc(db, FIN_COLLECTIONS.SETTINGS, 'config'));
        const defaults = getDefaultFinSettings();
        const raw = snap.exists() ? (snap.data() as Partial<FinSettings>) : {};
        const resolved: FinSettings = snap.exists()
          ? {
              ...defaults,
              ...raw,
              id: 'config',
              numberFormat: (raw.numberFormat === 'en' ? 'en' : 'bn') as FinNumberDisplayFormat,
              saleRecognitionPoint: raw.saleRecognitionPoint === 'delivered' ? 'delivered' : 'confirmation',
              legacyAccountingPostingsEnabled:
                typeof raw.legacyAccountingPostingsEnabled === 'boolean'
                  ? raw.legacyAccountingPostingsEnabled
                  : defaults.legacyAccountingPostingsEnabled,
              courierUnsettledThresholdDays:
                typeof raw.courierUnsettledThresholdDays === 'number' &&
                Number.isFinite(raw.courierUnsettledThresholdDays) &&
                raw.courierUnsettledThresholdDays >= 1
                  ? Math.min(90, Math.round(raw.courierUnsettledThresholdDays))
                  : defaults.courierUnsettledThresholdDays,
              defaultCashAccountId:
                typeof raw.defaultCashAccountId === 'string' &&
                raw.defaultCashAccountId.trim() &&
                raw.defaultCashAccountId !== 'cash_in_hand'
                  ? raw.defaultCashAccountId.trim()
                  : defaults.defaultCashAccountId,
              autoPosting: {
                ...defaults.autoPosting,
                ...(raw.autoPosting || {}),
              },
            }
          : defaults;
        writeFinMetaCache('settings', resolved);
        return resolved;
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, path);
      }
    },
    Boolean(options?.forceRefresh)
  );
}

export async function saveFinSettings(
  patch: {
    numberFormat?: FinNumberDisplayFormat;
    autoPosting?: Partial<FinSettings['autoPosting']>;
    saleRecognitionPoint?: 'confirmation' | 'delivered';
    legacyAccountingPostingsEnabled?: boolean;
    courierUnsettledThresholdDays?: number;
    defaultCashAccountId?: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<FinSettings> {
  const path = `${FIN_COLLECTIONS.SETTINGS}/config`;
  try {
    const current = await getFinSettings({ forceRefresh: true });
    const now = Date.now();
    const resolvedThreshold =
      typeof patch.courierUnsettledThresholdDays === 'number' &&
      Number.isFinite(patch.courierUnsettledThresholdDays)
        ? Math.max(1, Math.min(90, Math.round(patch.courierUnsettledThresholdDays)))
        : (current.courierUnsettledThresholdDays ?? 7);
    const candidateCashAcc =
      typeof patch.defaultCashAccountId === 'string' ? patch.defaultCashAccountId.trim() : undefined;
    if (candidateCashAcc === 'cash_in_hand') {
      throw new Error('Cash in Hand is disabled. Select City Bank or an active Bank/MFS wallet.');
    }
    const resolvedDefaultCashAccountId =
      candidateCashAcc ||
      (current.defaultCashAccountId && current.defaultCashAccountId !== 'cash_in_hand'
        ? current.defaultCashAccountId
        : 'city_bank');
    const next: FinSettings = {
      ...current,
      numberFormat: patch.numberFormat ?? current.numberFormat,
      saleRecognitionPoint: patch.saleRecognitionPoint ?? current.saleRecognitionPoint ?? 'confirmation',
      legacyAccountingPostingsEnabled:
        typeof patch.legacyAccountingPostingsEnabled === 'boolean'
          ? patch.legacyAccountingPostingsEnabled
          : (current.legacyAccountingPostingsEnabled ?? false),
      courierUnsettledThresholdDays: resolvedThreshold,
      defaultCashAccountId: resolvedDefaultCashAccountId,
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
      summary: `Updated Finance settings (digits: ${next.numberFormat}, saleRecognition: ${next.saleRecognitionPoint}, cashAccount: ${next.defaultCashAccountId}, courierThresholdDays: ${next.courierUnsettledThresholdDays})`,
      details: {
        numberFormat: next.numberFormat,
        saleRecognitionPoint: next.saleRecognitionPoint,
        legacyAccountingPostingsEnabled: next.legacyAccountingPostingsEnabled,
        courierUnsettledThresholdDays: next.courierUnsettledThresholdDays,
        defaultCashAccountId: next.defaultCashAccountId,
        autoPosting: next.autoPosting,
      },
      user,
      createdAt: now,
    });
    batch.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
    await batch.commit();
    writeFinMetaCache('settings', next);
    return next;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function getFinAccounts(options?: { forceRefresh?: boolean }): Promise<FinAccount[]> {
  if (!options?.forceRefresh) {
    const cached = readFinMetaCache<FinAccount[]>('accounts');
    if (cached) return cached;
  }
  const path = FIN_COLLECTIONS.ACCOUNTS;
  return dedupeFinRead(
    'accounts',
    async () => {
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
        writeFinMetaCache('accounts', list);
        return list;
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, path);
      }
    },
    Boolean(options?.forceRefresh)
  );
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
    const initialLedgerId = initialBal > 0 ? `led_acc_${now}_${buildRandomSuffix()}` : undefined;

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
      ...(initialLedgerId ? { lastLedgerEntryId: initialLedgerId } : {}),
      createdAt: now,
      updatedAt: now,
      createdBy: user.id,
      updatedBy: user.id,
    };

    let createdLedgerEntry: FinLedgerEntry | null = null;
    if (initialBal > 0 && initialLedgerId) {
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
      createdLedgerEntry = {
        id: initialLedgerId,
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

    if (createdLedgerEntry) {
      const entryToWrite = createdLedgerEntry;
      await runTransaction(db, async (tx) => {
        const summaryState = await readFinSummaryRefsInTransaction(tx, [entryToWrite.date], now);
        applyLedgerEntryToSummaryState({ state: summaryState, entry: entryToWrite, now });
        tx.set(doc(db, FIN_COLLECTIONS.ACCOUNTS, accountId), sanitizeData(newAccount));
        tx.set(doc(db, FIN_COLLECTIONS.LEDGER, entryToWrite.id), sanitizeData(entryToWrite));
        tx.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
        writeFinSummaryStateInTransaction(tx, summaryState);
      });
    } else {
      const batch = writeBatch(db);
      batch.set(doc(db, FIN_COLLECTIONS.ACCOUNTS, accountId), sanitizeData(newAccount));
      batch.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
      await batch.commit();
    }

    invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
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

// ==========================================
// CATEGORIES CRUD (ZERO WRITES ON VIEW OPEN)
// ==========================================

export async function getFinCategories(options?: {
  forceRefresh?: boolean;
}): Promise<FinCategory[]> {
  if (!options?.forceRefresh) {
    const cached = readFinMetaCache<FinCategory[]>('categories');
    if (cached) return cached;
  }
  return dedupeFinRead(
    'categories',
    async () => {
      try {
        const snap = await getDocs(
          query(collection(db, FIN_COLLECTIONS.CATEGORIES), orderBy('sortOrder', 'asc'), limit(100))
        );
        const customDocs = snap.docs.map((d) => ({ ...(d.data() as FinCategory), id: d.id }));
        const merged = mergeCategoriesWithDefaults(customDocs);
        writeFinMetaCache('categories', merged);
        return merged;
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, FIN_COLLECTIONS.CATEGORIES);
      }
    },
    Boolean(options?.forceRefresh)
  );
}

export async function saveFinCategory(
  input: {
    id?: string;
    name: string;
    group: FinCategoryGroup;
    coaCode?: string;
    active?: boolean;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<FinCategory> {
  const cleanName = input.name.trim();
  if (!cleanName) throw new Error('Category name is required.');
  const now = Date.now();
  const isNew = !input.id;
  const categoryId =
    input.id ||
    `cat_${input.group}_${normalizeIdFragment(cleanName) || 'item'}_${buildRandomSuffix()}`;
  const path = `${FIN_COLLECTIONS.CATEGORIES}/${categoryId}`;

  try {
    const existingList = await getFinCategories({ forceRefresh: true });
    const dup = existingList.find(
      (c) =>
        c.group === input.group &&
        c.id !== categoryId &&
        c.name.trim().toLowerCase() === cleanName.toLowerCase()
    );
    if (dup) {
      throw new Error(`Category "${cleanName}" already exists under ${input.group}.`);
    }

    const existing = existingList.find((c) => c.id === categoryId);
    const groupMaxSort = existingList
      .filter((c) => c.group === input.group)
      .reduce((m, c) => Math.max(m, c.sortOrder || 0), 100);

    const record: FinCategory = {
      id: categoryId,
      name: cleanName.slice(0, 80),
      group: existing?.group || input.group,
      coaCode: input.coaCode || existing?.coaCode || getDefaultCoaForCategoryGroup(input.group),
      active: input.active ?? existing?.active ?? true,
      isDefault: existing?.isDefault ?? false,
      sortOrder: existing?.sortOrder ?? groupMaxSort + 10,
      createdAt: existing?.createdAt && existing.createdAt > 0 ? existing.createdAt : now,
      updatedAt: now,
    };

    const existingSnap = await getDoc(doc(db, FIN_COLLECTIONS.CATEGORIES, categoryId));
    const batch = writeBatch(db);
    if (existingSnap.exists()) {
      batch.update(doc(db, FIN_COLLECTIONS.CATEGORIES, categoryId), sanitizeData(record));
    } else {
      batch.set(doc(db, FIN_COLLECTIONS.CATEGORIES, categoryId), sanitizeData(record));
    }

    const audit = buildAuditEntry({
      action: 'CATEGORY_UPDATED',
      targetCollection: FIN_COLLECTIONS.CATEGORIES,
      targetId: categoryId,
      summary: `${isNew ? 'Added' : 'Updated'} ${record.group} category "${record.name}"`,
      details: { categoryId, group: record.group, active: record.active },
      user,
      createdAt: now,
    });
    batch.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));

    await batch.commit();
    invalidateFinCache(['categories']);
    return record;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function toggleFinCategoryActive(
  category: FinCategory,
  active: boolean,
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<FinCategory> {
  return saveFinCategory(
    {
      id: category.id,
      name: category.name,
      group: category.group,
      coaCode: category.coaCode,
      active,
    },
    user
  );
}

// ==========================================
// MANUAL INCOME / EXPENSE / LOSS / BATCH
// ==========================================

export function assertOrPrepareOverdraftOverride(params: {
  account: Pick<FinAccount, 'id' | 'name' | 'currentBalance'>;
  nextBalance: number;
  overdraftOverrideReason?: string;
  ledgerId: string;
  user: Pick<UserProfile, 'id' | 'email' | 'name'>;
  now: number;
  contextLabel?: string;
}): FinAuditEntry | null {
  const safeNext = roundMoney2(params.nextBalance);
  if (safeNext >= 0) return null;
  const reason = params.overdraftOverrideReason?.trim();
  if (!reason) {
    throw new Error(
      `Overdraft blocked: "${params.account.name}" would become negative (৳${safeNext.toFixed(
        2
      )}, available ৳${roundMoney2(params.account.currentBalance || 0).toFixed(
        2
      )}). Super Admin override + reason required.`
    );
  }
  return buildAuditEntry({
    id: `audit_overdraft_${params.ledgerId}_${params.account.id}`.slice(0, 120),
    action: 'OVERRIDDEN_NEGATIVE_BALANCE',
    targetCollection: FIN_COLLECTIONS.ACCOUNTS,
    targetId: params.account.id,
    summary: `Super Admin overrode negative balance on ${params.account.name} (৳${roundMoney2(
      params.account.currentBalance || 0
    ).toFixed(2)} → ৳${safeNext.toFixed(2)}): ${reason.slice(0, 140)}`,
    details: {
      accountId: params.account.id,
      accountName: params.account.name,
      beforeBalance: roundMoney2(params.account.currentBalance || 0),
      afterBalance: safeNext,
      ledgerId: params.ledgerId,
      context: params.contextLabel || 'ledger_posting',
      reason: reason.slice(0, 300),
    },
    user: params.user,
    createdAt: params.now,
  });
}

export async function postIncomeExpenseLossTransaction(
  params: {
    entryType: 'expense' | 'income' | 'loss';
    amount: number;
    date?: string;
    accountId: string;
    categoryName: string;
    coaCode?: string;
    description: string;
    note?: string;
    receiptUrl?: string;
    idempotencyKey?: string;
    overdraftOverrideReason?: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<FinLedgerEntry> {
  const amount = roundMoney2(params.amount);
  const cleanDesc = params.description.trim();
  const cleanCat = params.categoryName.trim() || 'Other';
  if (!(amount > 0)) {
    throw new Error('Amount must be greater than zero.');
  }
  if (!cleanDesc) {
    throw new Error('Description is required.');
  }
  if (params.accountId === 'cash_in_hand') {
    throw new Error('Cash in Hand is disabled. Select City Bank or an active wallet.');
  }
  if (params.entryType === 'income' && params.accountId === NON_CASH_LOSS_ACCOUNT_ID) {
    throw new Error('Select a valid Bank / MFS account for income.');
  }

  const now = Date.now();
  const date = params.date || getDhakaIsoDate(new Date(now));
  const prefix = params.entryType === 'expense' ? 'exp' : params.entryType === 'income' ? 'inc' : 'los';
  const ledgerId = params.idempotencyKey
    ? `${prefix}_${normalizeIdFragment(params.idempotencyKey)}`
    : `${prefix}_${now}_${buildRandomSuffix()}`;
  const path = `${FIN_COLLECTIONS.LEDGER}/${ledgerId}`;
  const isNonCashLoss =
    params.entryType === 'loss' && params.accountId === NON_CASH_LOSS_ACCOUNT_ID;

  try {
    const createdEntry = await runTransaction(db, async (tx) => {
      const ledgerRef = doc(db, FIN_COLLECTIONS.LEDGER, ledgerId);
      const accRef = !isNonCashLoss && params.accountId ? doc(db, FIN_COLLECTIONS.ACCOUNTS, params.accountId) : null;
      if (!isNonCashLoss && !params.accountId) {
        throw new Error('Please select an account.');
      }

      const [ledgerSnap, accSnap, summaryState] = await Promise.all([
        tx.get(ledgerRef),
        accRef ? tx.get(accRef) : Promise.resolve(null),
        readFinSummaryRefsInTransaction(tx, [date], now),
      ]);
      if (ledgerSnap.exists()) {
        throw new Error(`Duplicate entry rejected (${ledgerId}).`);
      }

      let targetAcc: FinAccount | null = null;
      if (!isNonCashLoss) {
        if (!accSnap || !accSnap.exists()) {
          throw new Error('Selected account could not be found.');
        }
        targetAcc = { ...(accSnap.data() as FinAccount), id: accSnap.id };
        if (!targetAcc.active) {
          throw new Error(`Account "${targetAcc.name}" is inactive.`);
        }
      }

      const lines = buildManualIncomeExpenseLossLines({
        entryType: params.entryType,
        amount,
        categoryName: cleanCat,
        coaCode: params.coaCode,
        account: targetAcc,
        memo: params.note?.trim() || cleanDesc,
      });
      const totals = assertBalancedLines(lines);
      const accountIds = extractAccountIdsFromLines(lines);

      let overdraftAudit: FinAuditEntry | null = null;
      if (targetAcc) {
        const delta = computeCashAccountDeltaForLines(targetAcc.id, lines);
        const nextBalance = roundMoney2((targetAcc.currentBalance || 0) + delta);
        overdraftAudit = assertOrPrepareOverdraftOverride({
          account: targetAcc,
          nextBalance,
          overdraftOverrideReason: params.overdraftOverrideReason,
          ledgerId,
          user,
          now,
          contextLabel: `manual_${params.entryType}`,
        });
        tx.update(doc(db, FIN_COLLECTIONS.ACCOUNTS, targetAcc.id), {
          currentBalance: nextBalance,
          lastLedgerEntryId: ledgerId,
          updatedAt: now,
          updatedBy: user.id,
        });
      }

      const sourceType =
        params.entryType === 'expense'
          ? 'manual_expense'
          : params.entryType === 'income'
          ? 'manual_income'
          : 'manual_loss';

      const entry: FinLedgerEntry = {
        id: ledgerId,
        date,
        type: params.entryType,
        amount: totals.totalDebit,
        category: cleanCat.slice(0, 120),
        description: cleanDesc.slice(0, 400),
        ...(params.note?.trim() ? { note: params.note.trim().slice(0, 300) } : {}),
        ...(params.receiptUrl ? { receiptUrl: params.receiptUrl, receiptAttached: true } : {}),
        lines,
        totalDebit: totals.totalDebit,
        totalCredit: totals.totalCredit,
        accountIds,
        isPreOpening: false,
        isOpening: false,
        source: {
          type: sourceType,
          note: params.note?.trim() || undefined,
        },
        createdAt: now,
        createdBy: user.id,
        createdByName: user.name || user.email || 'Super Admin',
      };

      const audit = buildAuditEntry({
        action: 'LEDGER_POSTED',
        targetCollection: FIN_COLLECTIONS.LEDGER,
        targetId: ledgerId,
        summary: `Posted ${params.entryType} [${cleanCat}] ৳${amount.toFixed(2)}: ${cleanDesc.slice(0, 120)}`,
        details: {
          entryType: params.entryType,
          category: cleanCat,
          accountId: targetAcc?.id || 'non_cash',
          amount,
          date,
        },
        user,
        createdAt: now,
      });

      applyLedgerEntryToSummaryState({ state: summaryState, entry, now });
      tx.set(ledgerRef, sanitizeData(entry));
      tx.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
      if (overdraftAudit) {
        tx.set(doc(db, FIN_COLLECTIONS.AUDIT, overdraftAudit.id), sanitizeData(overdraftAudit));
      }
      writeFinSummaryStateInTransaction(tx, summaryState);
      return entry;
    });

    invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    return createdEntry;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export interface FinBatchRowInput {
  date: string;
  title: string;
  amount: number;
  categoryName: string;
  coaCode?: string;
  accountId: string;
  note?: string;
}

export async function postBatchIncomeExpenseTransaction(
  params: {
    entryType: 'expense' | 'income' | 'loss';
    rows: FinBatchRowInput[];
    overdraftOverrideReason?: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<{ batchId: string; entries: FinLedgerEntry[]; totalAmount: number }> {
  const { entryType, rows } = params;
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('Add at least one row before submitting the batch.');
  }
  if (rows.length > 25) {
    throw new Error('Batch is limited to 25 rows at a time to preserve atomic commits.');
  }

  const now = Date.now();
  const batchId = `batch_${now}_${buildRandomSuffix()}`;
  const prefix = entryType === 'expense' ? 'exp' : entryType === 'income' ? 'inc' : 'los';

  rows.forEach((row, idx) => {
    if (!row.title.trim()) {
      throw new Error(`Row #${idx + 1}: Title / description is required.`);
    }
    if (!(roundMoney2(row.amount) > 0)) {
      throw new Error(`Row #${idx + 1}: Amount must be greater than zero.`);
    }
    if (!row.date) {
      throw new Error(`Row #${idx + 1}: Date is required.`);
    }
    if (row.accountId === 'cash_in_hand') {
      throw new Error(`Row #${idx + 1}: Cash in Hand is disabled. Use City Bank or an active wallet.`);
    }
    if (entryType === 'income' && row.accountId === NON_CASH_LOSS_ACCOUNT_ID) {
      throw new Error(`Row #${idx + 1}: Select a Bank / MFS account for income.`);
    }
    if (!row.accountId) {
      throw new Error(`Row #${idx + 1}: Account is required.`);
    }
  });

  const uniqueAccountIds = Array.from(
    new Set(
      rows
        .map((r) => r.accountId)
        .filter((id) => Boolean(id) && id !== NON_CASH_LOSS_ACCOUNT_ID)
    )
  );

  const path = FIN_COLLECTIONS.LEDGER;

  try {
    const result = await runTransaction(db, async (tx) => {
      const uniqueDates = Array.from(new Set(rows.map((r) => r.date).filter(Boolean)));
      const [accSnaps, summaryState] = await Promise.all([
        Promise.all(uniqueAccountIds.map((accId) => tx.get(doc(db, FIN_COLLECTIONS.ACCOUNTS, accId)))),
        readFinSummaryRefsInTransaction(tx, uniqueDates, now),
      ]);
      const accountMap = new Map<string, FinAccount>();
      for (let i = 0; i < uniqueAccountIds.length; i += 1) {
        const snap = accSnaps[i];
        if (!snap.exists()) {
          throw new Error(`Account "${uniqueAccountIds[i]}" was not found.`);
        }
        const acc = { ...(snap.data() as FinAccount), id: snap.id };
        if (!acc.active) {
          throw new Error(`Account "${acc.name}" is inactive.`);
        }
        accountMap.set(uniqueAccountIds[i], acc);
      }

      const accountDeltas = new Map<string, number>();
      const accountLastLedgerIds = new Map<string, string>();
      const createdEntries: FinLedgerEntry[] = [];
      let totalAmount = 0;

      rows.forEach((row, idx) => {
        const safeAmount = roundMoney2(row.amount);
        totalAmount = roundMoney2(totalAmount + safeAmount);
        const isNonCash = entryType === 'loss' && row.accountId === NON_CASH_LOSS_ACCOUNT_ID;
        const targetAcc = isNonCash ? null : accountMap.get(row.accountId) || null;
        if (!isNonCash && !targetAcc) {
          throw new Error(`Row #${idx + 1}: Selected account missing.`);
        }

        const cleanDesc = row.title.trim();
        const cleanCat = row.categoryName.trim() || 'Other';
        const lines = buildManualIncomeExpenseLossLines({
          entryType,
          amount: safeAmount,
          categoryName: cleanCat,
          coaCode: row.coaCode,
          account: targetAcc,
          memo: row.note?.trim() || cleanDesc,
        });
        const totals = assertBalancedLines(lines);
        const ledgerId = `${prefix}_${now}_b${idx + 1}_${buildRandomSuffix()}`;

        if (targetAcc) {
          const delta = computeCashAccountDeltaForLines(targetAcc.id, lines);
          accountDeltas.set(
            targetAcc.id,
            roundMoney2((accountDeltas.get(targetAcc.id) || 0) + delta)
          );
          accountLastLedgerIds.set(targetAcc.id, ledgerId);
        }

        const entry: FinLedgerEntry = {
          id: ledgerId,
          date: row.date,
          type: entryType,
          amount: totals.totalDebit,
          category: cleanCat.slice(0, 120),
          description: cleanDesc.slice(0, 400),
          ...(row.note?.trim() ? { note: row.note.trim().slice(0, 300) } : {}),
          lines,
          totalDebit: totals.totalDebit,
          totalCredit: totals.totalCredit,
          accountIds: extractAccountIdsFromLines(lines),
          isPreOpening: false,
          isOpening: false,
          batchId,
          source: {
            type: 'manual_batch',
            id: batchId,
            note: row.note?.trim() || undefined,
          },
          createdAt: now + idx,
          createdBy: user.id,
          createdByName: user.name || user.email || 'Super Admin',
        };
        createdEntries.push(entry);
        applyLedgerEntryToSummaryState({ state: summaryState, entry, now });
      });

      const overdraftAudits: FinAuditEntry[] = [];
      for (const [accId, delta] of accountDeltas.entries()) {
        const acc = accountMap.get(accId)!;
        const projected = roundMoney2((acc.currentBalance || 0) + delta);
        const odAudit = assertOrPrepareOverdraftOverride({
          account: acc,
          nextBalance: projected,
          overdraftOverrideReason: params.overdraftOverrideReason,
          ledgerId: accountLastLedgerIds.get(accId) || batchId,
          user,
          now,
          contextLabel: `batch_${entryType}`,
        });
        if (odAudit) overdraftAudits.push(odAudit);
      }

      for (const [accId, delta] of accountDeltas.entries()) {
        if (delta === 0) continue;
        const acc = accountMap.get(accId)!;
        tx.update(doc(db, FIN_COLLECTIONS.ACCOUNTS, accId), {
          currentBalance: roundMoney2((acc.currentBalance || 0) + delta),
          lastLedgerEntryId: accountLastLedgerIds.get(accId) || createdEntries[0].id,
          updatedAt: now,
          updatedBy: user.id,
        });
      }

      for (const entry of createdEntries) {
        tx.set(doc(db, FIN_COLLECTIONS.LEDGER, entry.id), sanitizeData(entry));
      }

      const audit = buildAuditEntry({
        id: `audit_${batchId}`,
        action: 'BATCH_LEDGER_POSTED',
        targetCollection: FIN_COLLECTIONS.LEDGER,
        targetId: batchId,
        summary: `Posted batch of ${createdEntries.length} ${entryType} entries totaling ৳${totalAmount.toFixed(2)}`,
        details: {
          batchId,
          entryType,
          rowCount: createdEntries.length,
          totalAmount,
        },
        user,
        createdAt: now,
      });
      tx.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
      for (const odAudit of overdraftAudits) {
        tx.set(doc(db, FIN_COLLECTIONS.AUDIT, odAudit.id), sanitizeData(odAudit));
      }
      writeFinSummaryStateInTransaction(tx, summaryState);

      return { batchId, entries: createdEntries, totalAmount };
    });

    invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    return result;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

// ==========================================
// TRANSFER & SWEEP TO CITY BANK
// ==========================================

export async function postTransferTransaction(
  params: {
    fromAccountId: string;
    toAccountId: string;
    amount: number;
    date?: string;
    note?: string;
    idempotencyKey?: string;
    overdraftOverrideReason?: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<FinLedgerEntry> {
  const { fromAccountId, toAccountId } = params;
  const amount = roundMoney2(params.amount);
  if (!fromAccountId || !toAccountId) {
    throw new Error('Both source and destination accounts are required.');
  }
  if (fromAccountId === 'cash_in_hand' || toAccountId === 'cash_in_hand') {
    throw new Error('Cash in Hand is disabled. Use City Bank or an active wallet.');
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

      const [fromSnap, toSnap, ledgerSnap, summaryState] = await Promise.all([
        tx.get(fromRef),
        tx.get(toRef),
        tx.get(ledgerRef),
        readFinSummaryRefsInTransaction(tx, [date], now),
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

      const lines = buildTransferLedgerLines({
        fromAccount: fromAcc,
        toAccount: toAcc,
        amount,
        memo: params.note?.trim(),
      });
      const totals = assertBalancedLines(lines);

      const nextFromBal = roundMoney2(fromAcc.currentBalance - amount);
      const nextToBal = roundMoney2(toAcc.currentBalance + amount);
      const overdraftAudit = assertOrPrepareOverdraftOverride({
        account: fromAcc,
        nextBalance: nextFromBal,
        overdraftOverrideReason: params.overdraftOverrideReason,
        ledgerId,
        user,
        now,
        contextLabel: 'manual_transfer',
      });

      const noteSuffix = params.note?.trim() ? ` — ${params.note.trim()}` : '';
      const entry: FinLedgerEntry = {
        id: ledgerId,
        date,
        type: 'transfer',
        amount: totals.totalDebit,
        category: 'Internal Transfer',
        description: `Transfer: ${fromAcc.name} → ${toAcc.name}${noteSuffix}`.slice(0, 380),
        ...(params.note?.trim() ? { note: params.note.trim().slice(0, 300) } : {}),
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

      applyLedgerEntryToSummaryState({ state: summaryState, entry, now });
      tx.update(fromRef, {
        currentBalance: nextFromBal,
        lastLedgerEntryId: ledgerId,
        updatedAt: now,
        updatedBy: user.id,
      });
      tx.update(toRef, {
        currentBalance: nextToBal,
        lastLedgerEntryId: ledgerId,
        updatedAt: now,
        updatedBy: user.id,
      });
      tx.set(ledgerRef, sanitizeData(entry));
      tx.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
      if (overdraftAudit) {
        tx.set(doc(db, FIN_COLLECTIONS.AUDIT, overdraftAudit.id), sanitizeData(overdraftAudit));
      }
      writeFinSummaryStateInTransaction(tx, summaryState);

      return entry;
    });

    invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    return createdEntry;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function postSweepToCityBankTransaction(
  params: {
    fromAccountId: string;
    toAccountId?: string;
    amount: number;
    fee?: number;
    date?: string;
    note?: string;
    overdraftOverrideReason?: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<{ transferEntry: FinLedgerEntry; feeEntry: FinLedgerEntry | null }> {
  const fromAccountId = params.fromAccountId;
  const toAccountId = params.toAccountId || 'city_bank';
  const amount = roundMoney2(params.amount);
  const fee = roundMoney2(params.fee ?? 0);

  if (!fromAccountId || !toAccountId) {
    throw new Error('Source and destination bank account are required.');
  }
  if (fromAccountId === 'cash_in_hand' || toAccountId === 'cash_in_hand') {
    throw new Error('Cash in Hand is disabled. Use MFS Wallet Sweep to City Bank.');
  }
  if (fromAccountId === toAccountId) {
    throw new Error('Cannot sweep an account into itself.');
  }
  if (!(amount > 0)) {
    throw new Error('Sweep amount must be greater than zero.');
  }
  if (fee < 0) {
    throw new Error('Transfer fee cannot be negative.');
  }

  const now = Date.now();
  const date = params.date || getDhakaIsoDate(new Date(now));
  const transferId = `swp_${now}_${buildRandomSuffix()}`;
  const feeId = fee > 0 ? `swpfee_${now}_${buildRandomSuffix()}` : null;
  const path = `${FIN_COLLECTIONS.LEDGER}/${transferId}`;

  try {
    const result = await runTransaction(db, async (tx) => {
      const fromRef = doc(db, FIN_COLLECTIONS.ACCOUNTS, fromAccountId);
      const toRef = doc(db, FIN_COLLECTIONS.ACCOUNTS, toAccountId);
      const transferRef = doc(db, FIN_COLLECTIONS.LEDGER, transferId);
      const feeRef = feeId ? doc(db, FIN_COLLECTIONS.LEDGER, feeId) : null;

      const [fromSnap, toSnap, transferSnap, feeSnap, summaryState] = await Promise.all([
        tx.get(fromRef),
        tx.get(toRef),
        tx.get(transferRef),
        feeRef ? tx.get(feeRef) : Promise.resolve(null),
        readFinSummaryRefsInTransaction(tx, [date], now),
      ]);

      if (transferSnap.exists() || (feeSnap && feeSnap.exists())) {
        throw new Error('Duplicate sweep rejected.');
      }
      if (!fromSnap.exists() || !toSnap.exists()) {
        throw new Error('Source wallet or City Bank account could not be found.');
      }

      const fromAcc = { ...(fromSnap.data() as FinAccount), id: fromSnap.id };
      const toAcc = { ...(toSnap.data() as FinAccount), id: toSnap.id };

      if (!fromAcc.active || !toAcc.active) {
        throw new Error('Both accounts must be active to complete sweep.');
      }

      const totalWalletDeduction = roundMoney2(amount + fee);
      const available = roundMoney2(fromAcc.currentBalance);
      const nextFromBal = roundMoney2(available - totalWalletDeduction);
      const nextToBal = roundMoney2((toAcc.currentBalance || 0) + amount);
      const overdraftAudit = assertOrPrepareOverdraftOverride({
        account: fromAcc,
        nextBalance: nextFromBal,
        overdraftOverrideReason: params.overdraftOverrideReason,
        ledgerId: feeId || transferId,
        user,
        now,
        contextLabel: 'manual_sweep',
      });

      const { transferLines, feeExpenseLines } = buildSweepAndFeeLines({
        sourceAccount: fromAcc,
        cityBankAccount: toAcc,
        amount,
        fee,
        memo: params.note?.trim(),
      });
      const transferTotals = assertBalancedLines(transferLines);

      const noteSuffix = params.note?.trim() ? ` — ${params.note.trim()}` : '';

      const transferEntry: FinLedgerEntry = {
        id: transferId,
        date,
        type: 'transfer',
        amount: transferTotals.totalDebit,
        category: 'Sweep to City Bank',
        description: `Sweep to ${toAcc.name}: from ${fromAcc.name}${noteSuffix}`.slice(0, 380),
        ...(params.note?.trim() ? { note: params.note.trim().slice(0, 300) } : {}),
        ...(feeId ? { pairedEntryId: feeId } : {}),
        lines: transferLines,
        totalDebit: transferTotals.totalDebit,
        totalCredit: transferTotals.totalCredit,
        accountIds: extractAccountIdsFromLines(transferLines),
        isPreOpening: false,
        isOpening: false,
        source: {
          type: 'manual_sweep',
          note: params.note?.trim() || undefined,
        },
        createdAt: now,
        createdBy: user.id,
        createdByName: user.name || user.email || 'Super Admin',
      };

      let feeEntry: FinLedgerEntry | null = null;
      if (feeRef && feeId && feeExpenseLines) {
        const feeTotals = assertBalancedLines(feeExpenseLines);
        feeEntry = {
          id: feeId,
          date,
          type: 'expense',
          amount: feeTotals.totalDebit,
          category: 'MFS transfer charge',
          description: `MFS transfer charge for ${fromAcc.name} sweep to ${toAcc.name}${noteSuffix}`.slice(0, 380),
          ...(params.note?.trim() ? { note: params.note.trim().slice(0, 300) } : {}),
          pairedEntryId: transferId,
          lines: feeExpenseLines,
          totalDebit: feeTotals.totalDebit,
          totalCredit: feeTotals.totalCredit,
          accountIds: extractAccountIdsFromLines(feeExpenseLines),
          isPreOpening: false,
          isOpening: false,
          source: {
            type: 'manual_sweep',
            id: transferId,
            note: params.note?.trim() || undefined,
          },
          createdAt: now + 1,
          createdBy: user.id,
          createdByName: user.name || user.email || 'Super Admin',
        };
      }

      const audit = buildAuditEntry({
        id: `audit_${transferId}`,
        action: 'SWEEP_POSTED',
        targetCollection: FIN_COLLECTIONS.LEDGER,
        targetId: transferId,
        summary: `Sweep ৳${amount.toFixed(2)} from ${fromAcc.name} to ${toAcc.name}${fee > 0 ? ` (+ ৳${fee.toFixed(2)} MFS transfer charge)` : ''}`,
        details: {
          fromAccountId,
          toAccountId,
          amount,
          fee,
          feeEntryId: feeId,
          date,
        },
        user,
        createdAt: now,
      });

      applyLedgerEntryToSummaryState({ state: summaryState, entry: transferEntry, now });
      if (feeEntry) {
        applyLedgerEntryToSummaryState({ state: summaryState, entry: feeEntry, now: now + 1 });
      }

      tx.update(fromRef, {
        currentBalance: nextFromBal,
        lastLedgerEntryId: feeId || transferId,
        updatedAt: now,
        updatedBy: user.id,
      });
      tx.update(toRef, {
        currentBalance: nextToBal,
        lastLedgerEntryId: transferId,
        updatedAt: now,
        updatedBy: user.id,
      });
      tx.set(transferRef, sanitizeData(transferEntry));
      if (feeRef && feeEntry) {
        tx.set(feeRef, sanitizeData(feeEntry));
      }
      tx.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
      if (overdraftAudit) {
        tx.set(doc(db, FIN_COLLECTIONS.AUDIT, overdraftAudit.id), sanitizeData(overdraftAudit));
      }
      writeFinSummaryStateInTransaction(tx, summaryState);

      return { transferEntry, feeEntry };
    });

    invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    return result;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

// ==========================================
// LEDGER-BACKED REVERSALS (PAIR AWARE)
// ==========================================

export async function reverseLedgerEntryTransaction(
  params: {
    entryId: string;
    reason: string;
    overdraftOverrideReason?: string;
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

      // Check linked paired entry (e.g. Sweep transfer + MFS transfer charge fee)
      let pairedEntry: FinLedgerEntry | null = null;
      let revPairedId: string | null = null;
      if (original.pairedEntryId) {
        const pairedRef = doc(db, FIN_COLLECTIONS.LEDGER, original.pairedEntryId);
        const candidateRevPairedId = `rev_${original.pairedEntryId}`;
        const revPairedRef = doc(db, FIN_COLLECTIONS.LEDGER, candidateRevPairedId);
        const [pairedSnap, revPairedSnap] = await Promise.all([
          tx.get(pairedRef),
          tx.get(revPairedRef),
        ]);
        if (pairedSnap.exists() && !revPairedSnap.exists()) {
          pairedEntry = { ...(pairedSnap.data() as FinLedgerEntry), id: pairedSnap.id };
          revPairedId = candidateRevPairedId;
        }
      }

      const reversalLines = buildReversalLines(original.lines);
      const totals = assertBalancedLines(reversalLines);
      const pairedReversalLines = pairedEntry ? buildReversalLines(pairedEntry.lines) : null;
      const pairedTotals = pairedReversalLines ? assertBalancedLines(pairedReversalLines) : null;

      const allAffectedAccountIds = Array.from(
        new Set([
          ...extractAccountIdsFromLines(reversalLines),
          ...(pairedReversalLines ? extractAccountIdsFromLines(pairedReversalLines) : []),
        ])
      );

      const [accountSnaps, summaryState] = await Promise.all([
        Promise.all(allAffectedAccountIds.map((accId) => tx.get(doc(db, FIN_COLLECTIONS.ACCOUNTS, accId)))),
        readFinSummaryRefsInTransaction(
          tx,
          [original.date, ...(pairedEntry ? [pairedEntry.date] : [])],
          now
        ),
      ]);

      const overdraftAudits: FinAuditEntry[] = [];
      for (let i = 0; i < allAffectedAccountIds.length; i += 1) {
        const accId = allAffectedAccountIds[i];
        const accSnap = accountSnaps[i];
        if (!accSnap.exists()) continue;
        const acc = { ...(accSnap.data() as FinAccount), id: accSnap.id };
        const deltaPrimary = computeCashAccountDeltaForLines(accId, reversalLines);
        const deltaPaired = pairedReversalLines
          ? computeCashAccountDeltaForLines(accId, pairedReversalLines)
          : 0;
        const combinedDelta = roundMoney2(deltaPrimary + deltaPaired);
        if (combinedDelta !== 0) {
          const nextBal = roundMoney2((acc.currentBalance || 0) + combinedDelta);
          const ledgerRefId = revPairedId && deltaPaired !== 0 ? revPairedId : reversalId;
          // Allow recovering legacy cash_in_hand back toward 0 without overdraft lock if improving balance
          if (!(accId === 'cash_in_hand' && combinedDelta > 0)) {
            const odAudit = assertOrPrepareOverdraftOverride({
              account: acc,
              nextBalance: nextBal,
              overdraftOverrideReason: params.overdraftOverrideReason,
              ledgerId: ledgerRefId,
              user,
              now,
              contextLabel: 'entry_reversal',
            });
            if (odAudit) overdraftAudits.push(odAudit);
          }
          tx.update(doc(db, FIN_COLLECTIONS.ACCOUNTS, accId), {
            currentBalance: nextBal,
            lastLedgerEntryId: ledgerRefId,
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
        accountIds: extractAccountIdsFromLines(reversalLines),
        isPreOpening: original.isPreOpening,
        isOpening: original.isOpening,
        ...(original.sellingBrand ? { sellingBrand: original.sellingBrand } : {}),
        reversesEntryId: original.id,
        reversesEntryType: original.type,
        reversesEntryDate: original.date,
        reversalReason: cleanReason.slice(0, 250),
        ...(revPairedId ? { pairedEntryId: revPairedId } : {}),
        source: {
          type: 'manual_reversal',
          id: original.id,
          note: cleanReason.slice(0, 250),
        },
        createdAt: now,
        createdBy: user.id,
        createdByName: user.name || user.email || 'Super Admin',
      };

      tx.set(revRef, sanitizeData(reversalEntry));
      applyLedgerEntryToSummaryState({
        state: summaryState,
        entry: reversalEntry,
        targetEntryForReversal: original,
        now,
      });

      if (pairedEntry && revPairedId && pairedReversalLines && pairedTotals) {
        const pairedRevEntry: FinLedgerEntry = {
          id: revPairedId,
          date: today,
          type: 'reversal',
          amount: pairedTotals.totalDebit,
          category: pairedEntry.category || 'Reversal',
          description: `Reversal of [${pairedEntry.description}]: ${cleanReason}`.slice(0, 390),
          lines: pairedReversalLines,
          totalDebit: pairedTotals.totalDebit,
          totalCredit: pairedTotals.totalCredit,
          accountIds: extractAccountIdsFromLines(pairedReversalLines),
          isPreOpening: pairedEntry.isPreOpening,
          isOpening: pairedEntry.isOpening,
          reversesEntryId: pairedEntry.id,
          reversesEntryType: pairedEntry.type,
          reversesEntryDate: pairedEntry.date,
          reversalReason: cleanReason.slice(0, 250),
          pairedEntryId: reversalId,
          source: {
            type: 'manual_reversal',
            id: pairedEntry.id,
            note: cleanReason.slice(0, 250),
          },
          createdAt: now + 1,
          createdBy: user.id,
          createdByName: user.name || user.email || 'Super Admin',
        };
        tx.set(doc(db, FIN_COLLECTIONS.LEDGER, revPairedId), sanitizeData(pairedRevEntry));
        applyLedgerEntryToSummaryState({
          state: summaryState,
          entry: pairedRevEntry,
          targetEntryForReversal: pairedEntry,
          now: now + 1,
        });
      }

      const audit = buildAuditEntry({
        action: 'ENTRY_REVERSED',
        targetCollection: FIN_COLLECTIONS.LEDGER,
        targetId: reversalId,
        summary: `Reversed ledger entry ${original.id}${pairedEntry ? ' & paired fee' : ''}: ${cleanReason.slice(0, 120)}`,
        details: {
          reversesEntryId: original.id,
          pairedReversedId: pairedEntry?.id || null,
          reason: cleanReason,
          amount: totals.totalDebit,
        },
        user,
        createdAt: now,
      });
      tx.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
      for (const odAudit of overdraftAudits) {
        tx.set(doc(db, FIN_COLLECTIONS.AUDIT, odAudit.id), sanitizeData(odAudit));
      }
      writeFinSummaryStateInTransaction(tx, summaryState);

      return reversalEntry;
    });

    invalidateFinCache(['accounts', 'reversedIds', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    return created;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

// ==========================================
// RECEIPT ATTACHMENTS (BACKGROUND NON-BLOCKING)
// ==========================================

export async function saveFinReceiptAttachment(
  params: {
    entryId: string;
    url: string;
    thumbUrl?: string;
    fileName?: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<FinReceiptAttachment> {
  const now = Date.now();
  const docData: FinReceiptAttachment = {
    id: params.entryId,
    entryId: params.entryId,
    url: params.url.slice(0, 1000),
    ...(params.thumbUrl ? { thumbUrl: params.thumbUrl.slice(0, 1000) } : {}),
    ...(params.fileName ? { fileName: params.fileName.slice(0, 200) } : {}),
    uploadedAt: now,
    uploadedBy: user.id,
  };
  const path = `${FIN_COLLECTIONS.RECEIPTS}/${params.entryId}`;
  try {
    await setDoc(doc(db, FIN_COLLECTIONS.RECEIPTS, params.entryId), sanitizeData(docData), {
      merge: true,
    });
    finMemoryCache.receipts.set(params.entryId, { data: docData, fetchedAt: now });
    return docData;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function getFinReceiptAttachment(
  entryId: string
): Promise<FinReceiptAttachment | null> {
  const cached = finMemoryCache.receipts.get(entryId);
  if (isCacheFresh(cached)) {
    return cached.data;
  }
  const path = `${FIN_COLLECTIONS.RECEIPTS}/${entryId}`;
  try {
    const snap = await getDoc(doc(db, FIN_COLLECTIONS.RECEIPTS, entryId));
    const resolved = snap.exists() ? (snap.data() as FinReceiptAttachment) : null;
    finMemoryCache.receipts.set(entryId, { data: resolved, fetchedAt: Date.now() });
    return resolved;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

// ==========================================
// PAGINATION & FIRESTORE AGGREGATIONS
// ==========================================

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
  typesIn?: FinLedgerEntryType[];
  category?: string;
  forceRefresh?: boolean;
}): Promise<FinLedgerPageResult> {
  const pageSize = Math.min(Math.max(params.pageSize ?? 30, 10), 50);
  const pageCacheKey = !params.cursor
    ? JSON.stringify({
        p: pageSize,
        s: params.startDate || '',
        e: params.endDate || '',
        a: params.accountId || 'all',
        t: params.type || 'all',
        ti: params.typesIn || [],
        c: params.category || 'all',
      })
    : '';

  if (pageCacheKey && !params.forceRefresh) {
    const cached = finMemoryCache.ledgerPages.get(pageCacheKey);
    if (isCacheFresh(cached)) {
      return cached.data;
    }
  }

  const runFetch = async (): Promise<FinLedgerPageResult> => {
    const constraints: QueryConstraint[] = [];

    const hasAccountFilter = Boolean(params.accountId && params.accountId !== 'all');
    if (hasAccountFilter) {
      constraints.push(where('accountIds', 'array-contains', params.accountId));
    }
    if (params.type && params.type !== 'all') {
      constraints.push(where('type', '==', params.type));
    } else if (!hasAccountFilter && params.typesIn && params.typesIn.length > 0) {
      // Only combine `in` when `array-contains` is NOT present (Firestore constraint)
      constraints.push(where('type', 'in', params.typesIn));
    }

    if (params.category && params.category !== 'all') {
      constraints.push(where('category', '==', params.category));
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
      const result: FinLedgerPageResult = { entries, hasMore, lastDoc };
      if (pageCacheKey) {
        finMemoryCache.ledgerPages.set(pageCacheKey, { data: result, fetchedAt: Date.now() });
      }
      return result;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, FIN_COLLECTIONS.LEDGER);
    }
  };

  if (pageCacheKey) {
    return dedupeFinRead(`ledgerPage:${pageCacheKey}`, runFetch, Boolean(params.forceRefresh));
  }
  return runFetch();
}

export async function getReversedEntryIdsSet(options?: {
  forceRefresh?: boolean;
}): Promise<Set<string>> {
  if (!options?.forceRefresh) {
    const cached = readFinMetaCache<string[]>('reversedIds');
    if (cached) return new Set(cached);
  }
  return dedupeFinRead(
    'reversedIds',
    async () => {
      try {
        const snap = await getDocs(
          query(
            collection(db, FIN_COLLECTIONS.LEDGER),
            where('type', '==', 'reversal'),
            orderBy('date', 'desc'),
            orderBy('createdAt', 'desc'),
            limit(50)
          )
        );
        const ids = snap.docs
          .map((d) => String((d.data() as FinLedgerEntry).reversesEntryId || '').trim())
          .filter(Boolean);
        writeFinMetaCache('reversedIds', ids);
        return new Set(ids);
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, FIN_COLLECTIONS.LEDGER);
      }
    },
    Boolean(options?.forceRefresh)
  );
}

/**
 * Pure aggregation formula (shared by tests & single-page category breakdown fallback)
 * so totals on Income & Expense and Transactions stay 100% consistent.
 */
export function computeSummaryFromEntries(
  entries: FinLedgerEntry[],
  reversedIds: Set<string> = new Set(),
  filters?: {
    startDate?: string;
    endDate?: string;
    accountId?: string;
    type?: FinLedgerEntryType | 'all';
    category?: string;
  }
): FinLedgerSummaryAggregations {
  const activeReversed = new Set<string>(reversedIds);
  for (const e of entries) {
    if (e.type === 'reversal' && e.reversesEntryId) {
      activeReversed.add(e.reversesEntryId);
    }
  }

  let totalExpense = 0;
  let expenseCount = 0;
  let totalIncome = 0;
  let incomeCount = 0;
  let totalLoss = 0;
  let lossCount = 0;
  let totalTransfer = 0;
  let transferCount = 0;

  const catBuckets = new Map<string, FinCategoryTotalBreakdown>();

  for (const entry of entries) {
    if (entry.type === 'reversal') continue;
    if (activeReversed.has(entry.id) || entry.reversedByEntryId) continue;

    if (filters?.startDate && entry.date < filters.startDate) continue;
    if (filters?.endDate && entry.date > filters.endDate) continue;
    if (
      filters?.accountId &&
      filters.accountId !== 'all' &&
      !(entry.accountIds || []).includes(filters.accountId)
    ) {
      continue;
    }
    if (filters?.type && filters.type !== 'all' && entry.type !== filters.type) continue;
    if (filters?.category && filters.category !== 'all' && entry.category !== filters.category) continue;

    const amt = roundMoney2(entry.amount || entry.totalDebit || 0);
    if (entry.type === 'expense') {
      totalExpense = roundMoney2(totalExpense + amt);
      expenseCount += 1;
    } else if (entry.type === 'income') {
      totalIncome = roundMoney2(totalIncome + amt);
      incomeCount += 1;
    } else if (entry.type === 'loss') {
      totalLoss = roundMoney2(totalLoss + amt);
      lossCount += 1;
    } else if (entry.type === 'transfer') {
      totalTransfer = roundMoney2(totalTransfer + amt);
      transferCount += 1;
    }

    if (entry.type === 'expense' || entry.type === 'income' || entry.type === 'loss') {
      const catName = (entry.category || 'Other').trim() || 'Other';
      const bucketKey = `${entry.type}::${catName}`;
      const existing = catBuckets.get(bucketKey) || {
        category: catName,
        type: entry.type,
        totalAmount: 0,
        count: 0,
      };
      existing.totalAmount = roundMoney2(existing.totalAmount + amt);
      existing.count += 1;
      catBuckets.set(bucketKey, existing);
    }
  }

  const topCategories = Array.from(catBuckets.values())
    .sort((a, b) => b.totalAmount - a.totalAmount)
    .slice(0, 6);

  return {
    totalExpense,
    expenseCount,
    totalIncome,
    incomeCount,
    totalLoss,
    lossCount,
    totalTransfer,
    transferCount,
    topCategories,
  };
}

/**
 * Fetches cached `fin_summary/global` (1 document read, 2-min cache).
 */
export async function getFinSummaryGlobal(options?: {
  forceRefresh?: boolean;
}): Promise<FinGlobalSummaryDoc | null> {
  if (!options?.forceRefresh && isCacheFresh(finMemoryCache.summaryGlobal)) {
    return finMemoryCache.summaryGlobal.data;
  }
  const path = `${FIN_COLLECTIONS.SUMMARY}/global`;
  return dedupeFinRead(
    'summaryGlobal',
    async () => {
      try {
        const snap = await getDoc(getFinSummaryGlobalRef());
        const resolved = snap.exists()
          ? ({ ...(snap.data() as FinGlobalSummaryDoc), id: 'global' } as FinGlobalSummaryDoc)
          : null;
        finMemoryCache.summaryGlobal = { data: resolved, fetchedAt: Date.now() };
        return resolved;
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, path);
      }
    },
    Boolean(options?.forceRefresh)
  );
}

/**
 * Fetches bounded `fin_summary/daily_{YYYY-MM-DD}` docs for a date range (2-min cache).
 * - For 1-7 days, reads individual docs by ID (or cache).
 * - For 8-62 days, queries `date >= startDate && date <= endDate` (max 62 docs) and warms cache.
 */
export async function getFinSummaryDailyRange(params: {
  startDate: string;
  endDate: string;
  forceRefresh?: boolean;
}): Promise<FinDailySummaryDoc[]> {
  const days = enumerateDateRangeIso(params.startDate, params.endDate, FIN_SUMMARY_MAX_DAILY_DOCS);
  if (days.length === 0) return [];

  if (!params.forceRefresh) {
    const cachedAll: FinDailySummaryDoc[] = [];
    let allFresh = true;
    for (const day of days) {
      const c = finMemoryCache.summaryDaily.get(day);
      if (!isCacheFresh(c)) {
        allFresh = false;
        break;
      }
      if (c.data) cachedAll.push(c.data);
    }
    if (allFresh) return cachedAll;
  }

  try {
    if (days.length <= 7) {
      const toFetch = params.forceRefresh
        ? days
        : days.filter((d) => !isCacheFresh(finMemoryCache.summaryDaily.get(d)));
      if (toFetch.length > 0) {
        const targetIds = toFetch.map((d) => getFinSummaryDailyDocId(d));
        const snap = await getDocs(
          query(collection(db, FIN_COLLECTIONS.SUMMARY), where(documentId(), 'in', targetIds), limit(7))
        );
        const byId = new Map<string, FinDailySummaryDoc>();
        snap.docs.forEach((docSnap) => {
          byId.set(docSnap.id, { ...(docSnap.data() as FinDailySummaryDoc), id: docSnap.id });
        });
        const now = Date.now();
        toFetch.forEach((d) => {
          const docVal = byId.get(getFinSummaryDailyDocId(d)) || null;
          finMemoryCache.summaryDaily.set(d, { data: docVal, fetchedAt: now });
        });
      }
      const result: FinDailySummaryDoc[] = [];
      for (const day of days) {
        const val = finMemoryCache.summaryDaily.get(day)?.data;
        if (val) result.push(val);
      }
      return result;
    }

    const snap = await getDocs(
      query(
        collection(db, FIN_COLLECTIONS.SUMMARY),
        where('date', '>=', params.startDate),
        where('date', '<=', params.endDate),
        limit(FIN_SUMMARY_MAX_DAILY_DOCS)
      )
    );
    const byDate = new Map<string, FinDailySummaryDoc>();
    snap.docs.forEach((d) => {
      const data = { ...(d.data() as FinDailySummaryDoc), id: d.id };
      if (data.date) byDate.set(data.date, data);
    });
    const now = Date.now();
    for (const day of days) {
      finMemoryCache.summaryDaily.set(day, { data: byDate.get(day) || null, fetchedAt: now });
    }
    return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, FIN_COLLECTIONS.SUMMARY);
  }
}

/**
 * Low-read ledger aggregations: reads from atomic `fin_summary` docs (global or daily_*)
 * or computes directly from the loaded page entries when filtering by a specific cash account.
 * NEVER fans out multiple `getAggregateFromServer` index scans.
 */
export async function getFinLedgerSummaryAggregations(params: {
  startDate?: string;
  endDate?: string;
  accountId?: string;
  type?: FinLedgerEntryType | 'all';
  category?: string;
  loadedPageEntries?: FinLedgerEntry[];
  loadedHasMore?: boolean;
  reversedIds?: Set<string>;
  categories?: FinCategory[];
  forceRefresh?: boolean;
}): Promise<FinLedgerSummaryAggregations> {
  const filterKey = JSON.stringify({
    s: params.startDate || '',
    e: params.endDate || '',
    a: params.accountId || 'all',
    t: params.type || 'all',
    c: params.category || 'all',
  });

  if (!params.forceRefresh) {
    const cached = finMemoryCache.aggregations.get(filterKey);
    if (isCacheFresh(cached)) {
      return cached.data;
    }
  }

  try {
    let summary: FinLedgerSummaryAggregations;

    const hasAccountFilter = Boolean(params.accountId && params.accountId !== 'all');
    if (hasAccountFilter && params.loadedPageEntries) {
      summary = computeSummaryFromEntries(
        params.loadedPageEntries,
        params.reversedIds || new Set(),
        {
          startDate: params.startDate,
          endDate: params.endDate,
          accountId: params.accountId,
          type: params.type,
          category: params.category,
        }
      );
    } else if (params.startDate && params.endDate) {
      const dailyDocs = await getFinSummaryDailyRange({
        startDate: params.startDate,
        endDate: params.endDate,
        forceRefresh: params.forceRefresh,
      });
      summary = summaryDailyDocsToLedgerAggregations({
        dailyDocs,
        typeFilter: params.type,
        categoryFilter: params.category,
      });
    } else if (!params.startDate && !params.endDate) {
      const globalDoc = await getFinSummaryGlobal({ forceRefresh: params.forceRefresh });
      summary = summaryGlobalToLedgerAggregations({
        globalDoc,
        typeFilter: params.type,
        categoryFilter: params.category,
      });
    } else {
      summary = computeSummaryFromEntries(
        params.loadedPageEntries || [],
        params.reversedIds || new Set(),
        {
          startDate: params.startDate,
          endDate: params.endDate,
          accountId: params.accountId,
          type: params.type,
          category: params.category,
        }
      );
    }

    finMemoryCache.aggregations.set(filterKey, { data: summary, fetchedAt: Date.now() });
    return summary;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, FIN_COLLECTIONS.SUMMARY);
  }
}

export async function getFinCouriers(options?: { forceRefresh?: boolean }): Promise<FinCourier[]> {
  if (!options?.forceRefresh) {
    const cached = readFinMetaCache<FinCourier[]>('couriers');
    if (cached) return cached;
  }
  return dedupeFinRead(
    'couriers',
    async () => {
      try {
        const snap = await getDocs(
          query(collection(db, FIN_COLLECTIONS.COURIERS), orderBy('sortOrder', 'asc'), limit(100))
        );
        const list = snap.docs
          .map((d) => ({ ...(d.data() as FinCourier), id: d.id }))
          .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));
        writeFinMetaCache('couriers', list);
        return list;
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, FIN_COLLECTIONS.COURIERS);
      }
    },
    Boolean(options?.forceRefresh)
  );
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
    if (input.defaultSettlementAccountId === 'cash_in_hand') {
      throw new Error('Cash in Hand is disabled. Select City Bank or an MFS wallet.');
    }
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
 * Ledger-backed Receivable/Payable add or amount adjustment.
 * Direct edits without ledger entries are prohibited.
 */
export async function postReceivableAdjustmentTransaction(
  input: {
    id?: string;
    type: FinReceivableType;
    personName: string;
    description: string;
    targetAmount: number;
    fundingAccountId?: string | null; // optional: if lent out from a cash/bank account today
    date?: string;
    note?: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<{ receivable: FinReceivableEntry; ledgerEntry: FinLedgerEntry }> {
  const cleanName = input.personName.trim();
  if (!cleanName) throw new Error('Party or person name is required.');

  const targetAmount = roundMoney2(input.targetAmount);
  if (targetAmount < 0) {
    throw new Error('Amount cannot be negative.');
  }

  const now = Date.now();
  const date = input.date || getDhakaIsoDate(new Date(now));
  const recId =
    input.id || `rec_${normalizeIdFragment(cleanName) || 'item'}_${now}_${buildRandomSuffix()}`;
  const ledgerId = `led_recadj_${now}_${buildRandomSuffix()}`;
  const path = `${FIN_COLLECTIONS.RECEIVABLES}/${recId}`;

  try {
    const result = await runTransaction(db, async (tx) => {
      const recRef = doc(db, FIN_COLLECTIONS.RECEIVABLES, recId);
      const ledgerRef = doc(db, FIN_COLLECTIONS.LEDGER, ledgerId);
      const fundingRef =
        input.fundingAccountId && input.fundingAccountId !== 'opening_adjustment'
          ? doc(db, FIN_COLLECTIONS.ACCOUNTS, input.fundingAccountId)
          : null;

      const [recSnap, ledgerSnap, fundingSnap, summaryState] = await Promise.all([
        tx.get(recRef),
        tx.get(ledgerRef),
        fundingRef ? tx.get(fundingRef) : Promise.resolve(null),
        readFinSummaryRefsInTransaction(tx, [date], now),
      ]);

      if (ledgerSnap.exists()) {
        throw new Error('Duplicate receivable ledger adjustment rejected.');
      }

      const existing = recSnap.exists() ? (recSnap.data() as FinReceivableEntry) : null;
      const previousAmount = existing?.amount ?? 0;
      const deltaAmount = roundMoney2(targetAmount - previousAmount);

      if (deltaAmount === 0) {
        throw new Error(
          'No amount change entered. Balance changes require a non-zero ledger adjustment.'
        );
      }

      let fundingAcc: FinAccount | null = null;
      if (fundingRef) {
        if (!fundingSnap?.exists()) {
          throw new Error('Selected funding account was not found.');
        }
        fundingAcc = { ...(fundingSnap.data() as FinAccount), id: fundingSnap.id };
        if (!fundingAcc.active) {
          throw new Error(`Account "${fundingAcc.name}" is inactive.`);
        }
      }

      const lines = buildReceivableAdjustmentLines({
        receivableType: input.type,
        personName: cleanName,
        deltaAmount,
        fundingAccount: fundingAcc,
        memo: input.note?.trim() || input.description.trim() || cleanName,
      });
      const totals = assertBalancedLines(lines);

      let recOverdraftAudit: FinAuditEntry | null = null;
      if (fundingAcc) {
        if (fundingAcc.id === 'cash_in_hand') {
          throw new Error('Cash in Hand is disabled. Use City Bank or an active wallet.');
        }
        const cashDelta = computeCashAccountDeltaForLines(fundingAcc.id, lines);
        const projected = roundMoney2((fundingAcc.currentBalance || 0) + cashDelta);
        recOverdraftAudit = assertOrPrepareOverdraftOverride({
          account: fundingAcc,
          nextBalance: projected,
          overdraftOverrideReason: undefined,
          ledgerId,
          user,
          now,
          contextLabel: 'receivable_adjustment',
        });
        if (cashDelta !== 0) {
          tx.update(fundingRef!, {
            currentBalance: projected,
            lastLedgerEntryId: ledgerId,
            updatedAt: now,
            updatedBy: user.id,
          });
        }
      }

      const isOpeningEntry = existing ? existing.isOpening && !fundingAcc : !fundingAcc;
      const nextReceivable: FinReceivableEntry = {
        id: recId,
        type: existing?.type || input.type,
        personName: cleanName.slice(0, 120),
        description: (input.description || cleanName).trim().slice(0, 300),
        amount: targetAmount,
        status: targetAmount === 0 ? 'settled' : 'open',
        isOpening: existing?.isOpening ?? false,
        date: existing?.date || date,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        createdBy: existing?.createdBy || user.id,
      };

      const actionWord = existing
        ? deltaAmount > 0
          ? `Increased ${cleanName} by ৳${deltaAmount.toFixed(2)}`
          : `Adjusted ${cleanName} down by ৳${Math.abs(deltaAmount).toFixed(2)}`
        : `Recorded ${cleanName} (৳${targetAmount.toFixed(2)})`;

      const ledgerEntry: FinLedgerEntry = {
        id: ledgerId,
        date,
        type: 'adjustment',
        amount: totals.totalDebit,
        category: 'Receivable Adjustment',
        description: `${actionWord}${input.note?.trim() ? ` — ${input.note.trim()}` : ''}`.slice(0, 390),
        ...(input.note?.trim() ? { note: input.note.trim().slice(0, 300) } : {}),
        lines,
        totalDebit: totals.totalDebit,
        totalCredit: totals.totalCredit,
        accountIds: extractAccountIdsFromLines(lines),
        isPreOpening: false,
        isOpening: isOpeningEntry,
        source: {
          type: 'receivable_adjustment',
          id: recId,
          note: input.note?.trim() || undefined,
        },
        createdAt: now,
        createdBy: user.id,
        createdByName: user.name || user.email || 'Super Admin',
      };

      const audit = buildAuditEntry({
        id: `audit_${ledgerId}`,
        action: existing ? 'RECEIVABLE_UPDATED' : 'RECEIVABLE_CREATED',
        targetCollection: FIN_COLLECTIONS.RECEIVABLES,
        targetId: recId,
        summary: `${actionWord} via ledger ${ledgerId}`,
        details: {
          recId,
          previousAmount,
          newAmount: targetAmount,
          deltaAmount,
          fundingAccountId: fundingAcc?.id || 'opening_adjustment',
          ledgerId,
        },
        user,
        createdAt: now,
      });

      applyLedgerEntryToSummaryState({ state: summaryState, entry: ledgerEntry, now });

      if (existing) {
        tx.update(recRef, sanitizeData(nextReceivable));
      } else {
        tx.set(recRef, sanitizeData(nextReceivable));
      }
      tx.set(ledgerRef, sanitizeData(ledgerEntry));
      tx.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
      if (recOverdraftAudit) {
        tx.set(doc(db, FIN_COLLECTIONS.AUDIT, recOverdraftAudit.id), sanitizeData(recOverdraftAudit));
      }
      writeFinSummaryStateInTransaction(tx, summaryState);

      return { receivable: nextReceivable, ledgerEntry };
    });

    invalidateFinCache(['receivables', 'accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    return result;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function recordReceivableReceivedTransaction(
  params: {
    receivableId: string;
    receivedAmount: number;
    depositAccountId: string;
    date?: string;
    note?: string;
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name'>
): Promise<{ receivable: FinReceivableEntry; ledgerEntry: FinLedgerEntry }> {
  const receivedAmount = roundMoney2(params.receivedAmount);
  if (!(receivedAmount > 0)) {
    throw new Error('Received amount must be greater than zero.');
  }
  if (!params.depositAccountId || params.depositAccountId === 'cash_in_hand') {
    throw new Error('Select a valid Bank / MFS account (Cash in Hand is disabled).');
  }

  const now = Date.now();
  const date = params.date || getDhakaIsoDate(new Date(now));
  const ledgerId = `led_recpay_${now}_${buildRandomSuffix()}`;
  const path = `${FIN_COLLECTIONS.RECEIVABLES}/${params.receivableId}`;

  try {
    const result = await runTransaction(db, async (tx) => {
      const recRef = doc(db, FIN_COLLECTIONS.RECEIVABLES, params.receivableId);
      const accRef = doc(db, FIN_COLLECTIONS.ACCOUNTS, params.depositAccountId);
      const ledgerRef = doc(db, FIN_COLLECTIONS.LEDGER, ledgerId);

      const [recSnap, accSnap, ledgerSnap, summaryState] = await Promise.all([
        tx.get(recRef),
        tx.get(accRef),
        tx.get(ledgerRef),
        readFinSummaryRefsInTransaction(tx, [date], now),
      ]);

      if (ledgerSnap.exists()) {
        throw new Error('Duplicate receipt rejected.');
      }
      if (!recSnap.exists()) {
        throw new Error('Receivable record was not found.');
      }
      if (!accSnap.exists()) {
        throw new Error('Selected deposit account was not found.');
      }

      const rec = { ...(recSnap.data() as FinReceivableEntry), id: recSnap.id };
      const acc = { ...(accSnap.data() as FinAccount), id: accSnap.id };

      if (!acc.active) {
        throw new Error(`Account "${acc.name}" is inactive.`);
      }
      if (rec.type === 'supplier_payable_opening') {
        throw new Error('Supplier payables cannot use Record Received.');
      }
      const currentDue = roundMoney2(rec.amount ?? 0);
      if (!(currentDue > 0)) {
        throw new Error(`${rec.personName} has no remaining balance to receive.`);
      }
      if (receivedAmount > currentDue) {
        throw new Error(
          `Received amount (৳${receivedAmount.toFixed(2)}) exceeds remaining receivable (৳${currentDue.toFixed(2)}).`
        );
      }

      const lines = buildReceivableReceiptLines({
        receivableType: rec.type,
        personName: rec.personName,
        amount: receivedAmount,
        depositAccount: acc,
        memo: params.note?.trim(),
      });
      const totals = assertBalancedLines(lines);

      const remaining = roundMoney2(currentDue - receivedAmount);
      const nextReceivable: FinReceivableEntry = {
        ...rec,
        amount: remaining,
        status: remaining === 0 ? 'settled' : 'open',
        updatedAt: now,
      };

      const ledgerEntry: FinLedgerEntry = {
        id: ledgerId,
        date,
        type: 'adjustment',
        amount: totals.totalDebit,
        category: 'Receivable Collection',
        description: `Received ৳${receivedAmount.toFixed(2)} from ${rec.personName} into ${acc.name}${params.note?.trim() ? ` — ${params.note.trim()}` : ''}`.slice(0, 390),
        ...(params.note?.trim() ? { note: params.note.trim().slice(0, 300) } : {}),
        lines,
        totalDebit: totals.totalDebit,
        totalCredit: totals.totalCredit,
        accountIds: extractAccountIdsFromLines(lines),
        isPreOpening: false,
        isOpening: false,
        source: {
          type: 'receivable_payment',
          id: rec.id,
          note: params.note?.trim() || undefined,
        },
        createdAt: now,
        createdBy: user.id,
        createdByName: user.name || user.email || 'Super Admin',
      };

      const audit = buildAuditEntry({
        id: `audit_${ledgerId}`,
        action: 'RECEIVABLE_PAYMENT_RECEIVED',
        targetCollection: FIN_COLLECTIONS.RECEIVABLES,
        targetId: rec.id,
        summary: `Received ৳${receivedAmount.toFixed(2)} from ${rec.personName} into ${acc.name} (remaining ৳${remaining.toFixed(2)})`,
        details: {
          receivableId: rec.id,
          receivedAmount,
          remaining,
          depositAccountId: acc.id,
          ledgerId,
        },
        user,
        createdAt: now,
      });

      applyLedgerEntryToSummaryState({ state: summaryState, entry: ledgerEntry, now });

      tx.update(accRef, {
        currentBalance: roundMoney2((acc.currentBalance || 0) + receivedAmount),
        lastLedgerEntryId: ledgerId,
        updatedAt: now,
        updatedBy: user.id,
      });
      tx.update(recRef, sanitizeData(nextReceivable));
      tx.set(ledgerRef, sanitizeData(ledgerEntry));
      tx.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
      writeFinSummaryStateInTransaction(tx, summaryState);

      return { receivable: nextReceivable, ledgerEntry };
    });

    invalidateFinCache(['receivables', 'accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    return result;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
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

    const [
      existingAccSnap,
      existingCouriersSnap,
      existingReceivablesSnap,
      existingGlobalSnap,
      existingLedgerSnap,
    ] = await Promise.all([
      getDocs(query(collection(db, FIN_COLLECTIONS.ACCOUNTS), limit(50))),
      getDocs(query(collection(db, FIN_COLLECTIONS.COURIERS), limit(50))),
      getDocs(query(collection(db, FIN_COLLECTIONS.RECEIVABLES), limit(50))),
      getDoc(getFinSummaryGlobalRef()),
      ledgerEntries.length > 0
        ? getDocs(
            query(
              collection(db, FIN_COLLECTIONS.LEDGER),
              where(
                documentId(),
                'in',
                ledgerEntries.map((e) => e.id).slice(0, 30)
              ),
              limit(30)
            )
          )
        : Promise.resolve(null),
    ]);

    const existingAccById = new Map<string, FinAccount>();
    existingAccSnap.docs.forEach((d) => {
      existingAccById.set(d.id, { ...(d.data() as FinAccount), id: d.id });
    });
    const existingCourierIds = new Set(existingCouriersSnap.docs.map((d) => d.id));
    const existingReceivableIds = new Set(existingReceivablesSnap.docs.map((d) => d.id));
    const existingLedgerIds = new Set(
      existingLedgerSnap ? existingLedgerSnap.docs.map((d) => d.id) : []
    );

    // Guard against duplicate or non-zero City Bank before committing
    const existingCityBanks = Array.from(existingAccById.values()).filter(
      (a) =>
        a.id.toLowerCase() === 'city_bank' ||
        String(a.name || '').trim().toLowerCase() === 'city bank'
    );
    if (existingCityBanks.length > 1) {
      throw new Error(
        `একাধিক "City Bank" অ্যাকাউন্ট পাওয়া গেছে (${existingCityBanks.length}টি)। আগে ডুপ্লিকেট ঠিক করুন।`
      );
    }
    if (existingCityBanks.length === 1) {
      const cb = existingCityBanks[0];
      if (cb.id !== 'city_bank') {
        throw new Error(
          `বিদ্যমান "City Bank" অ্যাকাউন্টের ID "${cb.id}" ("city_bank" নয়)। ডুপ্লিকেট এড়াতে থামানো হলো।`
        );
      }
      const existingBal = roundMoney2(Number(cb.currentBalance || 0));
      if (existingBal !== 0) {
        throw new Error(
          `"City Bank"-এর বর্তমান ব্যালেন্স ৳${existingBal.toFixed(2)} (০ নয়)। তাই Opening Balance বসানো হয়নি।`
        );
      }
    }

    // Filter out any already-existing opening ledger IDs (never trigger allow update: if false)
    const collidingOpeningIds = ledgerEntries
      .map((e) => e.id)
      .filter((id) => existingLedgerIds.has(id));
    if (collidingOpeningIds.length > 0) {
      throw new Error(
        `Opening ledger এন্ট্রি আগেই তৈরি আছে (${collidingOpeningIds.join(', ')})। ডুপ্লিকেট এড়াতে থামানো হলো।`
      );
    }

    // Explicitly whitelist ONLY keys allowed by firestore.rules isValidFinSettings hasOnly()
    const safeDefaultCashAccountId =
      currentSettings.defaultCashAccountId &&
      currentSettings.defaultCashAccountId !== 'cash_in_hand'
        ? currentSettings.defaultCashAccountId
        : undefined;
    const nextSettings: FinSettings = {
      id: 'config',
      numberFormat: currentSettings.numberFormat === 'en' ? 'en' : 'bn',
      ...(safeDefaultCashAccountId
        ? { defaultCashAccountId: safeDefaultCashAccountId }
        : {}),
      saleRecognitionPoint:
        currentSettings.saleRecognitionPoint === 'delivered'
          ? 'delivered'
          : 'confirmation',
      legacyAccountingPostingsEnabled: Boolean(
        currentSettings.legacyAccountingPostingsEnabled
      ),
      courierUnsettledThresholdDays:
        typeof currentSettings.courierUnsettledThresholdDays === 'number' &&
        Number.isFinite(currentSettings.courierUnsettledThresholdDays) &&
        currentSettings.courierUnsettledThresholdDays >= 1
          ? Math.min(90, Math.round(currentSettings.courierUnsettledThresholdDays))
          : 7,
      autoPosting: {
        salesPayments: Boolean(currentSettings.autoPosting?.salesPayments),
        advances: Boolean(currentSettings.autoPosting?.advances),
        courierSettlement: Boolean(currentSettings.autoPosting?.courierSettlement),
        supplierPayments: Boolean(currentSettings.autoPosting?.supplierPayments),
      },
      openingConfirmed: true,
      openingDate,
      openingConfirmedAt: now,
      openingConfirmedBy: user.id,
      openingConfirmedByName: actorName.slice(0, 120),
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
      const existingAcc = existingAccById.get(acc.id);
      if (!existingAcc) {
        batch.set(doc(db, FIN_COLLECTIONS.ACCOUNTS, acc.id), sanitizeData(acc));
      } else if (roundMoney2(acc.currentBalance) !== 0 && acc.lastLedgerEntryId) {
        // Update ONLY allowed mutable fields so createdAt/openingBalance/createdBy stay immutable
        batch.update(doc(db, FIN_COLLECTIONS.ACCOUNTS, acc.id), {
          currentBalance: roundMoney2(acc.currentBalance),
          lastLedgerEntryId: acc.lastLedgerEntryId,
          updatedAt: now,
          updatedBy: user.id,
        });
      }
    }
    for (const courier of couriers) {
      if (!existingCourierIds.has(courier.id)) {
        batch.set(doc(db, FIN_COLLECTIONS.COURIERS, courier.id), sanitizeData(courier));
      }
    }
    for (const entry of ledgerEntries) {
      batch.set(doc(db, FIN_COLLECTIONS.LEDGER, entry.id), sanitizeData(entry));
    }
    for (const rec of receivables) {
      if (!existingReceivableIds.has(rec.id)) {
        batch.set(doc(db, FIN_COLLECTIONS.RECEIVABLES, rec.id), sanitizeData(rec));
      }
    }

    // Preserve existing fin_summary/global (e.g., Historical expenses posted before Opening Setup)
    const summaryState = createSummaryMutableState(existingGlobalSnap, new Map(), now);
    for (const entry of ledgerEntries) {
      applyLedgerEntryToSummaryState({ state: summaryState, entry, now });
    }
    if (summaryState.globalDirty && ledgerEntries.length > 0) {
      batch.set(getFinSummaryGlobalRef(), sanitizeData(summaryState.global));
    }
    for (const dIso of summaryState.dirtyDates) {
      const dayDoc = summaryState.dailyByDate.get(dIso);
      if (dayDoc) {
        batch.set(getFinSummaryDailyRef(dIso), sanitizeData(dayDoc));
      }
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

// ==========================================
// MANUAL BOUNDED INTEGRITY CHECK & SUMMARY REBUILD (OFF BY DEFAULT)
// ==========================================

export async function runManualBalanceIntegrityCheck(params: {
  startDate: string;
  endDate: string;
  maxDocs?: number;
}): Promise<FinBalanceIntegrityReport> {
  const [{ entries, truncated }, accounts, settings, storedGlobal] = await Promise.all([
    fetchBoundedLedgerForIntegrityOrRebuild({
      startDate: params.startDate,
      endDate: params.endDate,
      maxDocs: params.maxDocs,
    }),
    getFinAccounts({ forceRefresh: false }),
    getFinSettings({ forceRefresh: false }),
    getFinSummaryGlobal({ forceRefresh: true }),
  ]);

  return computeBalanceIntegrityReportFromEntries({
    entries,
    accounts,
    storedGlobal,
    startDate: params.startDate,
    endDate: params.endDate,
    openingDate: settings.openingDate || FINANCE_OPENING_DATE,
    truncated,
  });
}

export async function rebuildFinSummariesFromLedgerBounded(params: {
  startDate: string;
  endDate: string;
  maxDocs?: number;
  user: Pick<UserProfile, 'id' | 'email' | 'name'>;
}): Promise<{
  scannedEntries: number;
  updatedDailyDocs: number;
  rebuiltGlobal: boolean;
  truncated: boolean;
  globalSummary: FinGlobalSummaryDoc | null;
}> {
  const [{ entries, truncated }, settings] = await Promise.all([
    fetchBoundedLedgerForIntegrityOrRebuild({
      startDate: params.startDate,
      endDate: params.endDate,
      maxDocs: params.maxDocs,
    }),
    getFinSettings({ forceRefresh: false }),
  ]);

  const now = Date.now();
  const byId = new Map<string, FinLedgerEntry>(entries.map((e) => [e.id, e]));
  const chronological = [...entries].sort(
    (a, b) => a.date.localeCompare(b.date) || (a.createdAt || 0) - (b.createdAt || 0)
  );
  const state = createSummaryMutableState(null, new Map(), now);
  for (const entry of chronological) {
    const target = entry.reversesEntryId ? byId.get(entry.reversesEntryId) || null : null;
    applyLedgerEntryToSummaryState({
      state,
      entry,
      targetEntryForReversal: target,
      now,
    });
  }

  const openingDate = settings.openingDate || FINANCE_OPENING_DATE;
  const shouldWriteGlobal = params.startDate <= openingDate && !truncated;
  const markerLedgerId = `led_sumrebuild_${now}_${buildRandomSuffix()}`;
  const markerLines = [
    {
      coaCode: '3900',
      coaName: 'Opening Adjustment',
      category: 'equity' as const,
      debit: 0.01,
      credit: 0,
      memo: 'Summary rebuild verification marker',
    },
    {
      coaCode: '3900',
      coaName: 'Opening Adjustment',
      category: 'equity' as const,
      debit: 0,
      credit: 0.01,
      memo: 'Summary rebuild verification marker (self-cancelling)',
    },
  ];
  const markerEntry: FinLedgerEntry = {
    id: markerLedgerId,
    date: getDhakaIsoDate(new Date(now)),
    type: 'adjustment',
    amount: 0.01,
    category: 'Summary Rebuild Marker',
    description: `Summary rebuild verification (${params.startDate}..${params.endDate})`,
    lines: markerLines,
    totalDebit: 0.01,
    totalCredit: 0.01,
    accountIds: [],
    isPreOpening: true,
    isOpening: true,
    source: {
      type: 'system',
      id: `sumrebuild_${now}`,
      note: 'Self-cancelling atomic summary rebuild marker',
    },
    createdAt: now,
    createdBy: params.user.id,
    createdByName: params.user.name || params.user.email || 'Super Admin',
  };

  if (shouldWriteGlobal) {
    state.global.rebuiltAt = now;
    state.global.rebuiltFromDate = params.startDate;
    state.global.rebuiltToDate = params.endDate;
  }
  state.global.lastLedgerEntryId = markerLedgerId;
  state.global.updatedAt = now;

  // Write via bounded batches (<= 450 writes per batch)
  const batch = writeBatch(db);
  batch.set(doc(db, FIN_COLLECTIONS.LEDGER, markerLedgerId), sanitizeData(markerEntry));
  if (shouldWriteGlobal) {
    batch.set(getFinSummaryGlobalRef(), sanitizeData(state.global));
  }
  let dailyCount = 0;
  for (const dIso of state.dirtyDates) {
    if (dailyCount >= 400) break;
    const dayDoc = state.dailyByDate.get(dIso);
    if (dayDoc) {
      batch.set(
        getFinSummaryDailyRef(dIso),
        sanitizeData({
          ...dayDoc,
          lastLedgerEntryId: markerLedgerId,
          updatedAt: now,
        })
      );
      dailyCount += 1;
    }
  }
  const audit = buildAuditEntry({
    id: `audit_sum_rebuild_${now}`,
    action: 'BALANCE_RECOMPUTED',
    targetCollection: FIN_COLLECTIONS.SUMMARY,
    targetId: shouldWriteGlobal ? 'global' : `${params.startDate}_${params.endDate}`,
    summary: `Manual bounded summary rebuild (${params.startDate}..${params.endDate}): ${entries.length} ledger docs, ${dailyCount} daily summaries${shouldWriteGlobal ? ', global rebuilt' : ''}`,
    details: {
      startDate: params.startDate,
      endDate: params.endDate,
      scannedEntries: entries.length,
      dailyCount,
      rebuiltGlobal: shouldWriteGlobal,
      markerLedgerId,
    },
    user: params.user,
    createdAt: now,
  });
  batch.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
  await batch.commit();

  invalidateFinCache(['summaryGlobal', 'summaryDaily', 'aggregations']);
  return {
    scannedEntries: entries.length,
    updatedDailyDocs: dailyCount,
    rebuiltGlobal: shouldWriteGlobal,
    truncated,
    globalSummary: shouldWriteGlobal ? state.global : null,
  };
}

// ==========================================
// HISTORICAL (affectsBalance: false) ENTRIES — SUPER ADMIN ONLY
// ==========================================

export interface HistoricalExpenseInput {
  idempotencyKey: string;
  title: string;
  amount: number;
  date: string; // YYYY-MM-DD
  categoryName: string;
  coaCode?: string;
  owner?: string;
  note?: string;
}

export interface HistoricalExpenseBatchResult {
  batchId: string;
  postedEntries: FinLedgerEntry[];
  skippedIds: string[];
  totalPostedAmount: number;
}

export interface OpeningSetupPresetGuardResult {
  canConfirm: boolean;
  reasons: string[];
  cityBankCount: number;
  cityBankBalance: number | null;
}

export function isFinSuperAdminUser(
  user: Partial<Pick<UserProfile, 'role' | 'email'>> | null | undefined
): boolean {
  if (!user) return false;
  const role = String(user.role || '').trim().toLowerCase();
  return role === 'superadmin' || role === 'super_admin' || isPermanentSuperAdminEmail(user.email);
}

export function assertFinSuperAdminUser(
  user: Partial<Pick<UserProfile, 'role' | 'email'>> | null | undefined
): void {
  if (!isFinSuperAdminUser(user)) {
    throw new Error('শুধুমাত্র Super Admin এই Historical / Opening Setup কাজটি করতে পারবেন।');
  }
}

export function toHistoricalLedgerId(idempotencyKey: string): string {
  const norm = normalizeIdFragment(idempotencyKey);
  if (!norm) {
    throw new Error('Historical expense idempotencyKey is required.');
  }
  return norm.startsWith('hist_') ? norm : `hist_${norm}`;
}

/**
 * Pure builder for a Historical Expense ledger entry (affectsBalance: false).
 * - Dr Expense (category COA code, default 5900) / Cr Opening Adjustment (3900)
 * - accountIds: [] (zero effect on fin_accounts, cash totals, or bank totals)
 * - Flags: isHistorical: true, isPreOpening: true, isOpening: false, historicalDateApprox: true, affectsBalance: false
 */
export function buildHistoricalExpenseLedgerEntry(params: {
  input: HistoricalExpenseInput;
  user: Pick<UserProfile, 'id' | 'email' | 'name'>;
  batchId?: string;
  createdAt?: number;
}): FinLedgerEntry {
  const { input, user } = params;
  const cleanTitle = String(input.title || '').trim();
  if (!cleanTitle) {
    throw new Error('Historical expense description is required.');
  }
  const safeAmount = roundMoney2(Number(input.amount));
  if (!(safeAmount > 0)) {
    throw new Error(`Historical expense "${cleanTitle}": amount must be greater than zero.`);
  }
  const cleanDate = String(input.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
    throw new Error(`Historical expense "${cleanTitle}": date must be YYYY-MM-DD.`);
  }
  const cleanCat = String(input.categoryName || 'Other').trim() || 'Other';
  const cleanOwner = String(input.owner || 'SAT').trim() || 'SAT';
  const baseNote = String(input.note || 'তারিখ আনুমানিক').trim();
  const mergedNote = [
    baseNote.includes('তারিখ আনুমানিক') ? baseNote : `${baseNote} · তারিখ আনুমানিক`,
    `Owner: ${cleanOwner}`,
  ]
    .filter(Boolean)
    .join(' · ')
    .slice(0, 300);

  const ledgerId = toHistoricalLedgerId(input.idempotencyKey);
  const lines = buildHistoricalExpenseLines({
    amount: safeAmount,
    categoryName: cleanCat,
    coaCode: input.coaCode,
    memo: `${cleanTitle} (${mergedNote})`,
  });
  const totals = assertBalancedLines(lines);
  const createdAt = params.createdAt ?? Date.now();

  return {
    id: ledgerId,
    date: cleanDate,
    type: 'expense',
    amount: totals.totalDebit,
    category: cleanCat.slice(0, 120),
    description: cleanTitle.slice(0, 400),
    note: mergedNote,
    lines,
    totalDebit: totals.totalDebit,
    totalCredit: totals.totalCredit,
    accountIds: [],
    isPreOpening: true,
    isOpening: false,
    isHistorical: true,
    historicalDateApprox: true,
    affectsBalance: false,
    sellingBrand: cleanOwner.slice(0, 40),
    ...(params.batchId ? { batchId: params.batchId } : {}),
    source: {
      type: 'manual_expense',
      id: ledgerId,
      note: 'Historical expense — affectsBalance:false',
    },
    createdAt,
    createdBy: user.id,
    createdByName: user.name || user.email || 'Super Admin',
  };
}

/**
 * Pure safety guard for the Super Admin Opening Setup preset (City Bank = 4091.77, 2026-12-25).
 * Blocks posting if non-Super Admin, already confirmed, City Bank duplicated/missing (when accounts exist),
 * or City Bank balance !== 0.
 */
export function evaluateOpeningSetupPresetGuard(params: {
  settings: Pick<FinSettings, 'openingConfirmed'>;
  accounts: Array<Pick<FinAccount, 'id' | 'name' | 'currentBalance'>>;
  user: Partial<Pick<UserProfile, 'role' | 'email'>> | null | undefined;
}): OpeningSetupPresetGuardResult {
  const { settings, accounts, user } = params;
  const reasons: string[] = [];

  if (!isFinSuperAdminUser(user)) {
    reasons.push('শুধুমাত্র Super Admin এই অপারেশনটি করতে পারবেন।');
  }
  if (settings.openingConfirmed) {
    reasons.push('Opening Balance আগেই confirm ও lock করা আছে। নতুন করে বসানো যাবে না।');
  }

  const cityBankMatches = (accounts || []).filter((acc) => {
    const idNorm = String(acc.id || '').trim().toLowerCase();
    const nameNorm = String(acc.name || '').trim().toLowerCase();
    return idNorm === 'city_bank' || nameNorm === 'city bank';
  });

  if (accounts.length > 0 && cityBankMatches.length === 0) {
    reasons.push('বিদ্যমান অ্যাকাউন্ট তালিকায় "City Bank" পাওয়া যায়নি।');
  } else if (cityBankMatches.length > 1) {
    reasons.push(`একাধিক "City Bank" অ্যাকাউন্ট পাওয়া গেছে (${cityBankMatches.length}টি)। আগে ডুপ্লিকেট ঠিক করুন।`);
  } else if (cityBankMatches.length === 1) {
    const bal = roundMoney2(Number(cityBankMatches[0].currentBalance || 0));
    if (bal !== 0) {
      reasons.push(`"City Bank"-এর বর্তমান ব্যালেন্স ৳${bal.toFixed(2)} (০ নয়)। তাই Opening Balance বসানো নিষ্ক্রিয়।`);
    }
  }

  const cityBankBalance =
    cityBankMatches.length === 1 ? roundMoney2(Number(cityBankMatches[0].currentBalance || 0)) : null;

  return {
    canConfirm: reasons.length === 0,
    reasons,
    cityBankCount: cityBankMatches.length,
    cityBankBalance,
  };
}

/**
 * Bounded point-lookup of deterministic historical ledger IDs (never lists fin_ledger).
 */
export async function checkExistingHistoricalLedgerIds(
  idempotencyKeys: string[]
): Promise<string[]> {
  const uniqueIds = Array.from(
    new Set(
      (idempotencyKeys || [])
        .map((k) => {
          try {
            return toHistoricalLedgerId(k);
          } catch {
            return '';
          }
        })
        .filter(Boolean)
    )
  ).slice(0, 30);

  if (uniqueIds.length === 0) return [];
  const snap = await getDocs(
    query(
      collection(db, FIN_COLLECTIONS.LEDGER),
      where(documentId(), 'in', uniqueIds),
      limit(30)
    )
  );
  return snap.docs.map((d) => d.id);
}

/**
 * Super Admin-only idempotent batch writer for Historical Expense entries (affectsBalance: false).
 * - Never reads or writes fin_accounts.
 * - Uses deterministic ledger IDs so double-clicks / reruns skip existing entries cleanly.
 * - Writes fin_ledger, updates fin_summary (daily + global), and records fin_audit.
 */
export async function postHistoricalExpensesBatch(
  params: {
    rows: HistoricalExpenseInput[];
  },
  user: Pick<UserProfile, 'id' | 'email' | 'name' | 'role'>
): Promise<HistoricalExpenseBatchResult> {
  assertFinSuperAdminUser(user);

  const rawRows = params.rows || [];
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    throw new Error('কমপক্ষে একটি Historical খরচ নির্বাচন করুন।');
  }
  if (rawRows.length > 25) {
    throw new Error('একবারে সর্বোচ্চ ২৫টি Historical খরচ বসানো যাবে।');
  }

  const now = Date.now();
  const batchId = `hist_batch_${now}_${buildRandomSuffix()}`;

  // Validate & intra-batch deduplicate by deterministic ledgerId
  const seenKeys = new Set<string>();
  const uniqueCandidates: Array<{ ledgerId: string; input: HistoricalExpenseInput }> = [];
  const skippedIds: string[] = [];

  for (const row of rawRows) {
    const ledgerId = toHistoricalLedgerId(row.idempotencyKey);
    if (seenKeys.has(ledgerId)) {
      skippedIds.push(ledgerId);
      continue;
    }
    seenKeys.add(ledgerId);
    // Validate early before opening transaction
    buildHistoricalExpenseLedgerEntry({
      input: row,
      user,
      batchId,
      createdAt: now,
    });
    uniqueCandidates.push({ ledgerId, input: row });
  }

  const path = FIN_COLLECTIONS.LEDGER;

  try {
    const result = await runTransaction(db, async (tx) => {
      const uniqueDates = Array.from(
        new Set(uniqueCandidates.map((c) => c.input.date).filter(Boolean))
      );

      // Reads: ONLY deterministic fin_ledger refs + fin_summary refs. Zero fin_accounts reads/writes!
      const [existingSnaps, summaryState] = await Promise.all([
        Promise.all(
          uniqueCandidates.map((c) => tx.get(doc(db, FIN_COLLECTIONS.LEDGER, c.ledgerId)))
        ),
        readFinSummaryRefsInTransaction(tx, uniqueDates, now),
      ]);

      const postedEntries: FinLedgerEntry[] = [];
      const txSkippedIds: string[] = [...skippedIds];
      let totalPostedAmount = 0;

      uniqueCandidates.forEach((candidate, idx) => {
        if (existingSnaps[idx]?.exists()) {
          txSkippedIds.push(candidate.ledgerId);
          return;
        }
        const entry = buildHistoricalExpenseLedgerEntry({
          input: candidate.input,
          user,
          batchId,
          createdAt: now + idx,
        });
        postedEntries.push(entry);
        totalPostedAmount = roundMoney2(totalPostedAmount + entry.amount);
        applyLedgerEntryToSummaryState({ state: summaryState, entry, now });
        tx.set(doc(db, FIN_COLLECTIONS.LEDGER, entry.id), sanitizeData(entry));
      });

      if (postedEntries.length > 0) {
        const audit = buildAuditEntry({
          id: `audit_${batchId}`,
          action: rawRows.length > 1 ? 'BATCH_LEDGER_POSTED' : 'LEDGER_POSTED',
          targetCollection: FIN_COLLECTIONS.LEDGER,
          targetId: postedEntries.length === 1 ? postedEntries[0].id : batchId,
          summary: `Posted ${postedEntries.length} historical expense(s) totaling ৳${totalPostedAmount.toFixed(2)} (affectsBalance: false${txSkippedIds.length > 0 ? `, skipped ${txSkippedIds.length} duplicate(s)` : ''})`,
          details: {
            batchId,
            isHistorical: true,
            isPreOpening: true,
            isOpening: false,
            historicalDateApprox: true,
            affectsBalance: false,
            postedCount: postedEntries.length,
            skippedCount: txSkippedIds.length,
            skippedIds: txSkippedIds,
            postedIds: postedEntries.map((e) => e.id),
            totalPostedAmount,
          },
          user,
          createdAt: now,
        });
        tx.set(doc(db, FIN_COLLECTIONS.AUDIT, audit.id), sanitizeData(audit));
        writeFinSummaryStateInTransaction(tx, summaryState);
      }

      return {
        batchId,
        postedEntries,
        skippedIds: txSkippedIds,
        totalPostedAmount,
      };
    });

    if (result.postedEntries.length > 0) {
      invalidateFinCache(['aggregations', 'summaryGlobal', 'summaryDaily', 'ledgerPages']);
    }
    return result;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

/**
 * Super Admin-only idempotent single Historical Expense entry helper (affectsBalance: false).
 */
export async function postHistoricalExpenseTransaction(
  input: HistoricalExpenseInput,
  user: Pick<UserProfile, 'id' | 'email' | 'name' | 'role'>
): Promise<{ entry: FinLedgerEntry | null; skipped: boolean; ledgerId: string }> {
  const ledgerId = toHistoricalLedgerId(input.idempotencyKey);
  const res = await postHistoricalExpensesBatch({ rows: [input] }, user);
  return {
    entry: res.postedEntries[0] || null,
    skipped: res.postedEntries.length === 0,
    ledgerId,
  };
}


