import {
  addDoc,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  isBreakerOrQuotaStopError,
  limit,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from './meteredFirestore';
import { auth, db } from './config';
import { perfTrackRead } from '../utils/perfLogger';
import {
  DEFAULT_IMAGE_HOSTING_SETTINGS,
  normalizeImageHostingSettings,
  setActiveImageHostingSettings,
} from '../utils/imgUrl';
import {
  DEFAULT_PARENT_CREDIT_LINE,
  PARENT_COMPANY_NAME,
  getRegistrySubBrandsSync,
  isLegacySatCode,
} from '../utils/subBrands';
import type {
  CompanySettings,
  PrivateEmploymentInfo,
  UserProfile,
} from '../types';
import { getDhakaIsoDate } from '../utils/dhakaDate';

export const FORBIDDEN_PASSWORD_FIELDS = [
  'customPassword',
  'tempPassword',
  'initialPassword',
  'password',
  'plainPassword',
  'rawPassword',
  'credentials',
  'plainCredentials',
] as const;

export function stripPasswordFields<T>(data: T): T {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  const clone: Record<string, any> = { ...(data as Record<string, any>) };
  for (const key of FORBIDDEN_PASSWORD_FIELDS) {
    if (key in clone) {
      delete clone[key];
    }
  }
  return clone as T;
}

export function sanitizeData(data: any): any {
  if (data === undefined) return null;
  if (data === null || typeof data !== 'object') return data;

  if (Array.isArray(data)) {
    return data.map((v) => sanitizeData(v));
  }

  const sanitized: any = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) {
      sanitized[key] = sanitizeData(value);
    }
  }
  return sanitized;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
  };
}

const STORAGE_PREFIX = 'sat_cache_';
const SYNC_TS_PREFIX = 'sat_sync_ts_';
const MAX_LOCAL_STORAGE_ITEM_BYTES = 350 * 1024; // ~350KB per cached key so critical small TTL keys never hit 5MB quota
const EVICTABLE_LARGE_CACHE_KEYS = [
  'products_archived',
  'products_active',
  'orders',
  'orders_limited',
  'orders_page',
  'customers',
  'customers_limited',
  'customers_page',
  'invoices',
  'invoices_limited',
  'invoices_page',
  'supplier_payments_ALL',
];
const memoryLocalCache = new Map<string, { data: any; timestamp: number }>();
const memorySyncTimestamps = new Map<string, number>();

function pruneOversizedLocalStorage(): void {
  if (typeof localStorage === 'undefined') return;
  for (const k of EVICTABLE_LARGE_CACHE_KEYS) {
    try {
      localStorage.removeItem(STORAGE_PREFIX + k);
    } catch {}
  }
}

export const localStore = {
  markSynced: (key: string, ts: number = Date.now()): void => {
    memorySyncTimestamps.set(key, ts);
    try {
      localStorage.setItem(SYNC_TS_PREFIX + key, String(ts));
    } catch {
      pruneOversizedLocalStorage();
      try {
        localStorage.setItem(SYNC_TS_PREFIX + key, String(ts));
      } catch {}
    }
  },
  isSyncFresh: (key: string, maxAgeMs: number): boolean => {
    let ts = memorySyncTimestamps.get(key) || 0;
    if (ts <= 0) {
      try {
        ts = Number(localStorage.getItem(SYNC_TS_PREFIX + key) || '0');
        if (ts > 0) memorySyncTimestamps.set(key, ts);
      } catch {
        ts = 0;
      }
    }
    return ts > 0 && Date.now() - ts <= maxAgeMs;
  },
  get: <T>(key: string): T | null => {
    const mem = memoryLocalCache.get(key);
    if (mem && mem.data !== undefined && mem.data !== null) {
      return mem.data as T;
    }
    try {
      const itemStr = localStorage.getItem(STORAGE_PREFIX + key);
      if (!itemStr) return null;
      const item = JSON.parse(itemStr);
      if (item && item.data !== undefined) {
        memoryLocalCache.set(key, {
          data: item.data,
          timestamp: typeof item.timestamp === 'number' ? item.timestamp : 0,
        });
      }
      return item.data as T;
    } catch {
      return null;
    }
  },
  getFresh: <T>(key: string, maxAgeMs: number): T | null => {
    const mem = memoryLocalCache.get(key);
    if (mem && mem.timestamp > 0 && Date.now() - mem.timestamp <= maxAgeMs) {
      return mem.data as T;
    }
    try {
      const itemStr = localStorage.getItem(STORAGE_PREFIX + key);
      if (!itemStr) return null;
      const item = JSON.parse(itemStr);
      if (!item || typeof item.timestamp !== 'number' || item.timestamp <= 0) return null;
      memoryLocalCache.set(key, { data: item.data, timestamp: item.timestamp });
      if (Date.now() - item.timestamp > maxAgeMs) return null;
      return item.data as T;
    } catch {
      return null;
    }
  },
  set: <T>(key: string, data: T): void => {
    const nowTs = Date.now();
    const entry = { data, timestamp: nowTs };
    memoryLocalCache.set(key, entry);
    localStore.markSynced(key, nowTs);
    try {
      const serialized = JSON.stringify(entry);
      if (serialized.length > MAX_LOCAL_STORAGE_ITEM_BYTES) {
        // Keep oversized payloads in RAM + rely on IndexedDB persistentLocalCache & sat_sync_ts_* across reloads
        try {
          localStorage.removeItem(STORAGE_PREFIX + key);
        } catch {}
        return;
      }
      localStorage.setItem(STORAGE_PREFIX + key, serialized);
    } catch (e) {
      pruneOversizedLocalStorage();
      try {
        const serialized = JSON.stringify(entry);
        if (serialized.length <= MAX_LOCAL_STORAGE_ITEM_BYTES) {
          localStorage.setItem(STORAGE_PREFIX + key, serialized);
        }
      } catch {
        console.warn('LocalStorage save skipped after prune:', key, e);
      }
    }
  },
  invalidate: (key: string): void => {
    const mem = memoryLocalCache.get(key);
    if (mem) {
      memoryLocalCache.set(key, { data: mem.data, timestamp: 0 });
    }
    memorySyncTimestamps.delete(key);
    try {
      localStorage.removeItem(SYNC_TS_PREFIX + key);
    } catch {}
    try {
      const itemStr = localStorage.getItem(STORAGE_PREFIX + key);
      if (!itemStr) return;
      const item = JSON.parse(itemStr);
      localStorage.setItem(
        STORAGE_PREFIX + key,
        JSON.stringify({
          data: item?.data ?? null,
          timestamp: 0,
        })
      );
    } catch {}
  },
  remove: (key: string): void => {
    memoryLocalCache.delete(key);
    memorySyncTimestamps.delete(key);
    try {
      localStorage.removeItem(SYNC_TS_PREFIX + key);
    } catch {}
    try {
      localStorage.removeItem(STORAGE_PREFIX + key);
    } catch {}
  },
  removeMatching: (predicate: (key: string) => boolean): number => {
    let removed = 0;
    const keysToDelete = new Set<string>();
    for (const k of memoryLocalCache.keys()) {
      if (predicate(k)) keysToDelete.add(k);
    }
    for (const k of memorySyncTimestamps.keys()) {
      if (predicate(k)) keysToDelete.add(k);
    }
    if (typeof localStorage !== 'undefined') {
      try {
        for (let i = 0; i < localStorage.length; i += 1) {
          const storageKey = localStorage.key(i);
          if (!storageKey) continue;
          if (storageKey.startsWith(STORAGE_PREFIX)) {
            const logicalKey = storageKey.slice(STORAGE_PREFIX.length);
            if (predicate(logicalKey)) keysToDelete.add(logicalKey);
          } else if (storageKey.startsWith(SYNC_TS_PREFIX)) {
            const logicalKey = storageKey.slice(SYNC_TS_PREFIX.length);
            if (predicate(logicalKey)) keysToDelete.add(logicalKey);
          }
        }
      } catch {}
    }
    for (const k of keysToDelete) {
      localStore.remove(k);
      removed += 1;
    }
    return removed;
  },
};

export interface LimitedQueryCacheEntry<T> {
  limitCount: number;
  data: T[];
  fetchedAt: number;
}

const LIMITED_CACHE_TTL_MS = 5 * 60 * 1000;

let _ordersCache: any[] | null = null;
let _customersCache: any[] | null = null;
let _invoicesCache: any[] | null = null;
let _ordersLimitedCache: LimitedQueryCacheEntry<any> | null = null;
let _customersLimitedCache: LimitedQueryCacheEntry<any> | null = null;
let _invoicesLimitedCache: LimitedQueryCacheEntry<any> | null = null;
let _usersCache: any[] | null = null;
let _suppliersCache: any[] | null = null;
let _categoriesCache: any[] | null = null;
let _brandsCache: any[] | null = null;
let _colorsCache: any[] | null = null;
let _modelsCache: any[] | null = null;
let _settingsCache: any | null = null;

export const dbCache = {
  products: null as any[] | null,
  productsArchived: null as any[] | null,
  get orders(): any[] | null {
    return _ordersCache;
  },
  set orders(val: any[] | null) {
    _ordersCache = val;
    _ordersLimitedCache = null;
    if (val === null) {
      localStore.invalidate('orders');
      localStore.invalidate('orders_limited');
      localStore.invalidate('orders_page');
      localStore.invalidate('due_orders');
      localStore.invalidate('count_orders');
    }
  },
  get customers(): any[] | null {
    return _customersCache;
  },
  set customers(val: any[] | null) {
    _customersCache = val;
    _customersLimitedCache = null;
    if (val === null) {
      localStore.invalidate('customers');
      localStore.invalidate('customers_limited');
      localStore.invalidate('customers_page');
      localStore.invalidate('count_customers');
    }
  },
  get invoices(): any[] | null {
    return _invoicesCache;
  },
  set invoices(val: any[] | null) {
    _invoicesCache = val;
    _invoicesLimitedCache = null;
    if (val === null) {
      localStore.invalidate('invoices');
      localStore.invalidate('invoices_limited');
      localStore.invalidate('invoices_page');
      localStore.invalidate('count_invoices');
    }
  },
  getLimitedOrders(limitCount: number): any[] | null {
    if (!_ordersLimitedCache) return null;
    if (Date.now() - _ordersLimitedCache.fetchedAt > LIMITED_CACHE_TTL_MS) {
      _ordersLimitedCache = null;
      return null;
    }
    if (_ordersLimitedCache.limitCount >= limitCount) {
      return _ordersLimitedCache.data.slice(0, limitCount);
    }
    return null;
  },
  setLimitedOrders(limitCount: number, data: any[]): void {
    _ordersLimitedCache = { limitCount, data, fetchedAt: Date.now() };
  },
  getLimitedCustomers(limitCount: number): any[] | null {
    if (!_customersLimitedCache) return null;
    if (Date.now() - _customersLimitedCache.fetchedAt > LIMITED_CACHE_TTL_MS) {
      _customersLimitedCache = null;
      return null;
    }
    if (_customersLimitedCache.limitCount >= limitCount) {
      return _customersLimitedCache.data.slice(0, limitCount);
    }
    return null;
  },
  setLimitedCustomers(limitCount: number, data: any[]): void {
    _customersLimitedCache = { limitCount, data, fetchedAt: Date.now() };
  },
  getLimitedInvoices(limitCount: number): any[] | null {
    if (!_invoicesLimitedCache) return null;
    if (Date.now() - _invoicesLimitedCache.fetchedAt > LIMITED_CACHE_TTL_MS) {
      _invoicesLimitedCache = null;
      return null;
    }
    if (_invoicesLimitedCache.limitCount >= limitCount) {
      return _invoicesLimitedCache.data.slice(0, limitCount);
    }
    return null;
  },
  setLimitedInvoices(limitCount: number, data: any[]): void {
    _invoicesLimitedCache = { limitCount, data, fetchedAt: Date.now() };
  },
  get users(): any[] | null {
    return _usersCache;
  },
  set users(val: any[] | null) {
    _usersCache = val;
    if (val === null) localStore.invalidate('all_users');
  },
  get suppliers(): any[] | null {
    return _suppliersCache;
  },
  set suppliers(val: any[] | null) {
    _suppliersCache = val;
    if (val === null) {
      localStore.invalidate('suppliers');
      localStore.invalidate('suppliers_page');
    }
  },
  expenses: null as any[] | null,
  incomes: null as any[] | null,
  branches: null as any[] | null,
  get categories(): any[] | null {
    return _categoriesCache;
  },
  set categories(val: any[] | null) {
    _categoriesCache = val;
    if (val === null) localStore.invalidate('categories');
  },
  get brands(): any[] | null {
    return _brandsCache;
  },
  set brands(val: any[] | null) {
    _brandsCache = val;
    if (val === null) localStore.invalidate('brands');
  },
  get colors(): any[] | null {
    return _colorsCache;
  },
  set colors(val: any[] | null) {
    _colorsCache = val;
    if (val === null) localStore.invalidate('product_colors');
  },
  get models(): any[] | null {
    return _modelsCache;
  },
  set models(val: any[] | null) {
    _modelsCache = val;
    if (val === null) localStore.invalidate('product_models');
  },
  get settings(): any | null {
    return _settingsCache;
  },
  set settings(val: any | null) {
    _settingsCache = val;
    if (val === null) localStore.invalidate('company_settings');
  },
  clearAll: () => {
    dbCache.products = null;
    dbCache.productsArchived = null;
    _ordersCache = null;
    _customersCache = null;
    _invoicesCache = null;
    _ordersLimitedCache = null;
    _customersLimitedCache = null;
    _invoicesLimitedCache = null;
    _usersCache = null;
    _suppliersCache = null;
    dbCache.expenses = null;
    dbCache.incomes = null;
    dbCache.branches = null;
    _categoriesCache = null;
    _brandsCache = null;
    _colorsCache = null;
    _modelsCache = null;
    _settingsCache = null;
    localStore.invalidate('hr_staff_list');
  },
};

export function isQuotaErrorMessage(msg: string): boolean {
  const lowerMsg = (msg || '').toLowerCase();
  return (
    lowerMsg.includes('quota limit exceeded') ||
    lowerMsg.includes('quota exceeded') ||
    lowerMsg.includes('free daily read units') ||
    lowerMsg.includes('resource-exhausted') ||
    lowerMsg.includes('resource_exhausted') ||
    lowerMsg.includes('over_quota') ||
    lowerMsg.includes('quota_exceeded')
  );
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  if (
    error instanceof Error &&
    error.message.startsWith('{"error":') &&
    error.message.includes('"operationType":') &&
    error.message.includes('"authInfo":')
  ) {
    throw error;
  }
  const errMessage = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: errMessage,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
    },
    operationType,
    path,
  };

  const isQuota = isQuotaErrorMessage(errMessage);

  if (isQuota) {
    console.warn('Firestore Quota Intercepted: ', JSON.stringify(errInfo));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('firestore-quota-warning', { detail: errInfo }));
      window.dispatchEvent(new CustomEvent('firestore-quota-exceeded', { detail: errInfo }));
    }
  } else {
    console.error('Firestore Error: ', JSON.stringify(errInfo));
  }

  throw new Error(JSON.stringify(errInfo));
}

export async function getPrivateEmploymentInfo(
  userId: string
): Promise<PrivateEmploymentInfo | null> {
  try {
    const docRef = doc(db, 'users', userId, 'private', 'employment');
    const docSnap = await getDoc(docRef);
    if (docSnap.exists()) {
      return docSnap.data() as PrivateEmploymentInfo;
    }
    return null;
  } catch (error: any) {
    console.error('getPrivateEmploymentInfo failed:', error);
    return null;
  }
}

export async function updatePrivateEmploymentInfo(
  userId: string,
  data: PrivateEmploymentInfo
): Promise<void> {
  try {
    const docRef = doc(db, 'users', userId, 'private', 'employment');
    await setDoc(docRef, sanitizeData(data), { merge: true });
  } catch (error: any) {
    handleFirestoreError(error, OperationType.WRITE, `users/${userId}/private/employment`);
  }
}

export const PERMANENT_SUPERADMIN_EMAIL = 'skyautomationtech@gmail.com';

export function isPermanentSuperAdminEmail(email?: string | null): boolean {
  return (email || '').toLowerCase().trim() === PERMANENT_SUPERADMIN_EMAIL;
}

const syncedPermanentSuperAdminUids = new Set<string>();

function getPermSyncSessionKey(uid: string): string {
  return `sat_perm_sa_synced_${uid}`;
}

export function hasPermanentSuperAdminSyncedThisSession(uid: string): boolean {
  if (!uid) return false;
  if (syncedPermanentSuperAdminUids.has(uid)) return true;
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(getPermSyncSessionKey(uid)) === '1') {
      syncedPermanentSuperAdminUids.add(uid);
      return true;
    }
  } catch {}
  return false;
}

function markPermanentSuperAdminSyncedThisSession(uid: string): void {
  if (!uid) return;
  syncedPermanentSuperAdminUids.add(uid);
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(getPermSyncSessionKey(uid), '1');
    }
  } catch {}
}

export function resetPermanentSuperAdminSessionGuard(uid?: string): void {
  if (uid) {
    syncedPermanentSuperAdminUids.delete(uid);
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem(getPermSyncSessionKey(uid));
      }
    } catch {}
    return;
  }
  syncedPermanentSuperAdminUids.clear();
  try {
    if (typeof sessionStorage !== 'undefined') {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith('sat_perm_sa_synced_')) {
          sessionStorage.removeItem(k);
        }
      }
    }
  } catch {}
}

export function areProfileValuesEqual(a: any, b: any): boolean {
  if (Object.is(a, b)) return true;
  if (a === undefined && b === undefined) return true;
  if (a === null || b === null || typeof a !== typeof b) return false;
  if (typeof a !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!areProfileValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
  const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!areProfileValuesEqual(a[k], b[k])) return false;
  }
  return true;
}

export async function ensurePermanentSuperAdminProfile(
  uid: string,
  email?: string | null,
  displayName?: string | null
): Promise<UserProfile | null> {
  const cleanUid = (uid || '').trim();
  const cleanEmail = (email || auth?.currentUser?.email || '').toLowerCase().trim();
  if (!cleanUid || !isPermanentSuperAdminEmail(cleanEmail) || !auth?.currentUser) {
    return null;
  }

  const cachedExisting = localStore.get<UserProfile>('user_' + cleanUid);
  if (hasPermanentSuperAdminSyncedThisSession(cleanUid) && cachedExisting) {
    return cachedExisting;
  }

  let existing: UserProfile | null = null;
  let readErr: any = null;
  try {
    const snap = await getDoc(doc(db, 'users', cleanUid));
    if (snap.exists()) {
      existing = stripPasswordFields({ id: snap.id, ...(snap.data() as any) } as UserProfile);
    }
  } catch (err) {
    readErr = err;
    console.warn('ensurePermanentSuperAdminProfile read by UID failed:', err);
  }

  if (!existing && !hasPermanentSuperAdminSyncedThisSession(cleanUid)) {
    try {
      const q = query(
        collection(db, 'users'),
        where('email', '==', PERMANENT_SUPERADMIN_EMAIL),
        limit(1)
      );
      const snap = await getDocs(q);
      readErr = null;
      if (!snap.empty) {
        const legacyDoc = snap.docs[0];
        existing = stripPasswordFields({ id: legacyDoc.id, ...(legacyDoc.data() as any) } as UserProfile);
      }
    } catch (qErr) {
      if (!readErr) readErr = qErr;
    }
  }

  // Fail closed if Firestore is completely unreachable (do not mint offline superadmin)
  if (!existing && readErr) {
    throw readErr;
  }

  const activeSellingCodes = getRegistrySubBrandsSync()
    .filter((b) => b.active && b.isSellingBrand && !isLegacySatCode(b.shortCode))
    .map((b) => b.shortCode);
  const requiredBrands = activeSellingCodes.length > 0 ? activeSellingCodes : ['GZ', 'RTX'];
  const currentAccess = (existing?.subBrandAccess || []).filter((b) => !isLegacySatCode(b));
  const mergedAccess = Array.from(new Set([...requiredBrands, ...currentAccess]));

  const permanentProfile: UserProfile = stripPasswordFields({
    ...(existing || {}),
    id: cleanUid,
    email: PERMANENT_SUPERADMIN_EMAIL,
    name: existing?.name || displayName?.trim() || 'Super Admin',
    role: 'superadmin',
    status: 'approved',
    active: true,
    subBrandAccess: mergedAccess,
    createdAt: existing?.createdAt || Date.now(),
    updatedAt: existing?.updatedAt || Date.now(),
  });

  if (!hasPermanentSuperAdminSyncedThisSession(cleanUid)) {
    let repairPatch: Partial<UserProfile> | null = null;
    if (!existing || existing.id !== cleanUid) {
      repairPatch = { ...permanentProfile, updatedAt: Date.now() };
    } else {
      const diff: Partial<UserProfile> = {};
      if (existing.email !== PERMANENT_SUPERADMIN_EMAIL) diff.email = PERMANENT_SUPERADMIN_EMAIL;
      if (existing.role !== 'superadmin') diff.role = 'superadmin';
      if (existing.status !== 'approved') diff.status = 'approved';
      if (existing.active !== true) diff.active = true;
      if (!areProfileValuesEqual(existing.subBrandAccess || [], mergedAccess)) {
        diff.subBrandAccess = mergedAccess;
      }
      if (Object.keys(diff).length > 0) {
        diff.updatedAt = Date.now();
        repairPatch = diff;
      }
    }

    if (repairPatch) {
      const sanitized = sanitizeData(stripPasswordFields(repairPatch));
      await setDoc(doc(db, 'users', cleanUid), sanitized, { merge: true });
      upsertUserInCache(permanentProfile);
    }
    markPermanentSuperAdminSyncedThisSession(cleanUid);
  }

  localStore.set('user_' + cleanUid, permanentProfile);
  return permanentProfile;
}

export function upsertUserInCache(userPatch: Partial<UserProfile> & { id: string }): void {
  const cleanId = String(userPatch.id || '').trim();
  if (!cleanId) return;
  const sanitizedPatch = stripPasswordFields(userPatch as any) as Partial<UserProfile>;

  const list = dbCache.users || localStore.get<UserProfile[]>('all_users');
  if (Array.isArray(list)) {
    const idx = list.findIndex((u) => u.id === cleanId);
    let nextList: UserProfile[];
    if (idx !== -1) {
      const merged = stripPasswordFields({ ...list[idx], ...sanitizedPatch, id: cleanId } as UserProfile);
      nextList = [...list];
      nextList[idx] = merged;
    } else {
      const created = stripPasswordFields({ ...sanitizedPatch, id: cleanId } as UserProfile);
      nextList = [...list, created];
    }
    dbCache.users = nextList;
    localStore.set('all_users', nextList);
  }

  if (pendingUsersCache) {
    const idx = pendingUsersCache.data.findIndex((u) => u.id === cleanId);
    const nextStatus = sanitizedPatch.status ?? (idx !== -1 ? pendingUsersCache.data[idx].status : undefined);
    if (nextStatus === 'pending_approval') {
      const base = idx !== -1 ? pendingUsersCache.data[idx] : ({} as UserProfile);
      const merged = stripPasswordFields({ ...base, ...sanitizedPatch, id: cleanId } as UserProfile);
      const nextPending =
        idx !== -1
          ? pendingUsersCache.data.map((u, i) => (i === idx ? merged : u))
          : [merged, ...pendingUsersCache.data];
      pendingUsersCache = { ...pendingUsersCache, data: nextPending };
    } else if (idx !== -1) {
      pendingUsersCache = {
        ...pendingUsersCache,
        data: pendingUsersCache.data.filter((u) => u.id !== cleanId),
      };
    }
  }
}

export function removeUserFromCache(userId: string): void {
  const cleanId = String(userId || '').trim();
  if (!cleanId) return;
  const list = dbCache.users || localStore.get<UserProfile[]>('all_users');
  if (Array.isArray(list)) {
    const nextList = list.filter((u) => u.id !== cleanId);
    dbCache.users = nextList;
    localStore.set('all_users', nextList);
  }
  if (pendingUsersCache) {
    pendingUsersCache = {
      ...pendingUsersCache,
      data: pendingUsersCache.data.filter((u) => u.id !== cleanId),
    };
  }
  localStore.remove('user_' + cleanId);
}

const userProfileInFlight = new Map<string, Promise<UserProfile | null>>();

export async function getUserProfile(
  userId: string,
  _options?: { strictFirestore?: boolean }
): Promise<UserProfile | null> {
  const trimmedUid = (userId || '').trim();
  if (!trimmedUid || !auth?.currentUser) {
    return null;
  }

  const existing = userProfileInFlight.get(trimmedUid);
  if (existing) {
    return existing;
  }

  const run = (async (): Promise<UserProfile | null> => {
    let attempts = 0;
    const maxAttempts = 2;
    let lastError: any = null;

    while (attempts < maxAttempts) {
      try {
        const docRef = doc(db, 'users', trimmedUid);
        const docSnap = await getDoc(docRef);
        perfTrackRead('users/getUserProfile', 1);

      if (docSnap.exists()) {
        const data = docSnap.data();
        let profile = stripPasswordFields({ id: docSnap.id, ...(data as any) } as UserProfile);
        if (
          isPermanentSuperAdminEmail(profile.email) &&
          !hasPermanentSuperAdminSyncedThisSession(docSnap.id) &&
          (profile.role !== 'superadmin' ||
            profile.active !== true ||
            profile.status !== 'approved')
        ) {
          const repaired = await ensurePermanentSuperAdminProfile(
            docSnap.id,
            profile.email,
            profile.name
          );
          if (repaired) profile = repaired;
        }
        localStore.set('user_' + trimmedUid, profile);
        return profile;
      }

      if (
        auth.currentUser.uid === trimmedUid &&
        isPermanentSuperAdminEmail(auth.currentUser.email)
      ) {
        const ensured = await ensurePermanentSuperAdminProfile(
          trimmedUid,
          auth.currentUser.email,
          auth.currentUser.displayName
        );
        if (ensured) return ensured;
      }

      // Document does not exist -> return null (fail closed, never return cached or elevated role)
      return null;
    } catch (error: any) {
      lastError = error;
      attempts++;
      console.warn(`getUserProfile attempt ${attempts} failed:`, error);
      const isQuota = isQuotaErrorMessage(error?.message || String(error));
      if (isQuota || attempts >= maxAttempts) {
        // Always fail closed on Firestore failure for all callers (never assume superadmin or stale role)
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 100 * attempts));
    }
  }
    throw lastError || new Error('Failed to load user profile from Firestore.');
  })().finally(() => {
    if (userProfileInFlight.get(trimmedUid) === run) {
      userProfileInFlight.delete(trimmedUid);
    }
  });

  userProfileInFlight.set(trimmedUid, run);
  return run;
}

const PENDING_USERS_TTL_MS = 2 * 60 * 1000;
let pendingUsersCache: { ts: number; data: UserProfile[]; limitCount: number } | null = null;
let pendingUsersInFlight: Promise<UserProfile[]> | null = null;
export function invalidatePendingUsersCache(): void {
  pendingUsersCache = null;
  pendingUsersInFlight = null;
}
export async function getPendingApprovalUsers(
  limitCount: number = 25,
  forceRefresh = false
): Promise<UserProfile[]> {
  if (!auth?.currentUser) return [];
  if (
    !forceRefresh &&
    pendingUsersCache &&
    pendingUsersCache.limitCount >= limitCount &&
    Date.now() - pendingUsersCache.ts < PENDING_USERS_TTL_MS
  ) {
    return pendingUsersCache.data.slice(0, limitCount);
  }
  if (!forceRefresh && pendingUsersInFlight) {
    return pendingUsersInFlight;
  }
  const run = (async () => {
    try {
      const colRef = collection(db, 'users');
      const q = query(colRef, where('status', '==', 'pending_approval'), limit(limitCount));
      const snap = await getDocs(q);
      perfTrackRead('users/pendingApproval', snap.size || 1);
      const list: UserProfile[] = snap.docs.map(
        (d) => ({ id: d.id, ...(d.data() as any) } as UserProfile)
      );
      pendingUsersCache = { ts: Date.now(), data: list, limitCount };
      return list;
    } catch (err) {
      if (isBreakerOrQuotaStopError(err)) throw err;
      return pendingUsersCache?.data || [];
    } finally {
      if (pendingUsersInFlight === run) {
        pendingUsersInFlight = null;
      }
    }
  })();
  if (!forceRefresh) pendingUsersInFlight = run;
  return run;
}

export async function findUserProfileByEmail(email: string): Promise<UserProfile | null> {
  const normEmail = email.toLowerCase().trim();

  if (!auth?.currentUser) {
    return null;
  }

  if (auth.currentUser.email?.toLowerCase().trim() === normEmail) {
    try {
      const ownSnap = await getDoc(doc(db, 'users', auth.currentUser.uid));
      if (ownSnap.exists()) {
        const existingProfile = { id: ownSnap.id, ...(ownSnap.data() as any) } as UserProfile;
        localStore.set('user_' + ownSnap.id, existingProfile);
        return existingProfile;
      }
    } catch {}
  }

  let attempts = 0;
  const maxAttempts = 2;

  while (attempts < maxAttempts) {
    try {
      const colRef = collection(db, 'users');
      const q = query(colRef, where('email', '==', normEmail), limit(1));
      const querySnapshot = await getDocs(q);
      if (!querySnapshot.empty) {
        const docSnap = querySnapshot.docs[0];
        const profile = { id: docSnap.id, ...(docSnap.data() as any) } as UserProfile;
        localStore.set('user_' + docSnap.id, profile);
        return profile;
      }
      return null;
    } catch (error: any) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      attempts++;
      console.warn(`findUserProfileByEmail attempt ${attempts} failed:`, error);
      if (isQuotaErrorMessage(error?.message || String(error)) || attempts >= maxAttempts) {
        const cachedAll = localStore.get<UserProfile[]>('all_users') || dbCache.users;
        if (cachedAll) {
          const found = cachedAll.find((u) => u.email?.toLowerCase().trim() === normEmail);
          if (found) return found;
        }
        return null;
      }
      await new Promise((resolve) => setTimeout(resolve, 100 * attempts));
    }
  }
  return null;
}

export async function deleteUserProfile(userId: string): Promise<void> {
  const cachedTarget = localStore.get<UserProfile>('user_' + userId);
  if (isPermanentSuperAdminEmail(cachedTarget?.email)) {
    throw new Error('Permanent Super Admin account cannot be deleted.');
  }
  try {
    const snap = await getDoc(doc(db, 'users', userId));
    if (snap.exists() && isPermanentSuperAdminEmail((snap.data() as any)?.email)) {
      throw new Error('Permanent Super Admin account cannot be deleted.');
    }
  } catch (checkErr: any) {
    if (checkErr?.message?.includes('Permanent Super Admin')) {
      throw checkErr;
    }
  }

  localStore.remove('user_' + userId);
  try {
    const docRef = doc(db, 'users', userId);
    await deleteDoc(docRef);
    removeUserFromCache(userId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'users/' + userId);
  }
}

export async function createUserProfile(
  userId: string,
  data: Partial<UserProfile>
): Promise<void> {
  try {
    const docRef = doc(db, 'users', userId);
    const sanitizedData = sanitizeData(stripPasswordFields(data));
    const isPermanent = isPermanentSuperAdminEmail(sanitizedData.email);
    const activeSellingCodes = getRegistrySubBrandsSync()
      .filter((b) => b.active && b.isSellingBrand && !isLegacySatCode(b.shortCode))
      .map((b) => b.shortCode);
    const defaultBrands = activeSellingCodes.length > 0 ? activeSellingCodes : ['GZ', 'RTX'];
    const cleanedAccess = Array.isArray(sanitizedData.subBrandAccess)
      ? sanitizedData.subBrandAccess.filter((b: string) => !isLegacySatCode(b))
      : [];

    const finalData = stripPasswordFields({
      ...sanitizedData,
      ...(isPermanent
        ? {
            email: PERMANENT_SUPERADMIN_EMAIL,
            role: 'superadmin',
            status: 'approved',
            active: true,
            subBrandAccess: defaultBrands,
          }
        : {
            active: sanitizedData.active !== undefined ? sanitizedData.active : true,
            subBrandAccess: cleanedAccess.length > 0 ? cleanedAccess : defaultBrands,
          }),
      createdAt: sanitizedData.createdAt || Date.now(),
    });

    const mergedProfile = { id: userId, ...finalData } as UserProfile;
    localStore.set('user_' + userId, mergedProfile);
    await setDoc(docRef, finalData, { merge: true });
    upsertUserInCache(mergedProfile);
  } catch (error: any) {
    console.warn('createUserProfile remote write failed, saved locally:', error);
    if (!isQuotaErrorMessage(error?.message || String(error))) {
      handleFirestoreError(error, OperationType.CREATE, 'users/' + userId);
    }
  }
}

export async function initializeUser(
  userId: string,
  data: Partial<UserProfile>
): Promise<boolean> {
  const sanitizedData = sanitizeData(stripPasswordFields(data));
  const permanentOwner =
    isPermanentSuperAdminEmail(sanitizedData.email) ||
    isPermanentSuperAdminEmail(auth?.currentUser?.email);
  const usersCol = collection(db, 'users');
  let isFirstUser = false;

  let attempts = 0;
  const maxAttempts = 2;
  while (attempts < maxAttempts) {
    try {
      const q = query(usersCol, limit(1));
      const usersSnapshot = await getDocs(q);
      isFirstUser = usersSnapshot.empty;
      break;
    } catch {
      attempts++;
      if (attempts >= maxAttempts) {
        isFirstUser = false;
      } else {
        await new Promise((resolve) => setTimeout(resolve, 100 * attempts));
      }
    }
  }

  const autoPromoteSuperAdmin = permanentOwner || isFirstUser;
  const activeSellingCodes = getRegistrySubBrandsSync()
    .filter((b) => b.active && b.isSellingBrand && !isLegacySatCode(b.shortCode))
    .map((b) => b.shortCode);
  const defaultBrands = activeSellingCodes.length > 0 ? activeSellingCodes : ['GZ', 'RTX'];
  const cleanedAccess = Array.isArray(sanitizedData.subBrandAccess)
    ? sanitizedData.subBrandAccess.filter((b: string) => !isLegacySatCode(b))
    : [];
  const docRef = doc(db, 'users', userId);
  const profile: UserProfile = stripPasswordFields({
    ...sanitizedData,
    id: userId,
    ...(permanentOwner ? { email: PERMANENT_SUPERADMIN_EMAIL } : {}),
    role: autoPromoteSuperAdmin ? 'superadmin' : sanitizedData.role || 'staff',
    subBrandAccess: autoPromoteSuperAdmin
      ? defaultBrands
      : cleanedAccess.length > 0
        ? cleanedAccess
        : defaultBrands,
    status: autoPromoteSuperAdmin ? 'approved' : sanitizedData.status || 'pending_approval',
    active: autoPromoteSuperAdmin ? true : sanitizedData.active ?? true,
    createdAt: Date.now(),
  } as UserProfile);

  localStore.set('user_' + userId, profile);

  try {
    await setDoc(docRef, sanitizeData(stripPasswordFields(profile)));
    return autoPromoteSuperAdmin;
  } catch (error: any) {
    console.warn('initializeUser: Remote setDoc failed, saved locally:', error);
    return autoPromoteSuperAdmin;
  }
}

export async function updateUserProfile(
  userId: string,
  data: Partial<UserProfile>
): Promise<void> {
  const existingFromSingle = localStore.get<UserProfile>('user_' + userId);
  const existingFromList =
    existingFromSingle ||
    (dbCache.users || localStore.get<UserProfile[]>('all_users') || []).find((u) => u.id === userId) ||
    null;
  const existing = existingFromList;

  const isPermanent =
    isPermanentSuperAdminEmail(existing?.email) || isPermanentSuperAdminEmail(data.email);
  const activeSellingCodes = getRegistrySubBrandsSync()
    .filter((b) => b.active && b.isSellingBrand && !isLegacySatCode(b.shortCode))
    .map((b) => b.shortCode);
  const defaultBrands = activeSellingCodes.length > 0 ? activeSellingCodes : ['GZ', 'RTX'];
  const sanitizedInput = stripPasswordFields({ ...data });
  if (Array.isArray(sanitizedInput.subBrandAccess)) {
    sanitizedInput.subBrandAccess = sanitizedInput.subBrandAccess.filter(
      (b) => !isLegacySatCode(b)
    );
  }

  const candidateData: Record<string, any> = sanitizeData(stripPasswordFields(sanitizedInput));
  if (isPermanent) {
    if (!existing || existing.email !== PERMANENT_SUPERADMIN_EMAIL) {
      candidateData.email = PERMANENT_SUPERADMIN_EMAIL;
    }
    if (!existing || existing.role !== 'superadmin') {
      candidateData.role = 'superadmin';
    }
    if (!existing || existing.status !== 'approved') {
      candidateData.status = 'approved';
    }
    if (!existing || existing.active !== true) {
      candidateData.active = true;
    }
    if (!existing || !areProfileValuesEqual(existing.subBrandAccess || [], defaultBrands)) {
      const mergedBrands = Array.from(
        new Set([...(existing?.subBrandAccess || []).filter((b) => !isLegacySatCode(b)), ...defaultBrands])
      );
      if (!existing || !areProfileValuesEqual(existing.subBrandAccess || [], mergedBrands)) {
        candidateData.subBrandAccess = mergedBrands;
      }
    }
  }

  // Only write fields that actually differ from the known cached profile (never write identical values)
  const changedPatch: Record<string, any> = {};
  for (const [key, value] of Object.entries(candidateData)) {
    if (value === undefined) continue;
    if (!existing || !areProfileValuesEqual((existing as any)[key], value)) {
      changedPatch[key] = value;
    }
  }

  if (existing && Object.keys(changedPatch).length === 0) {
    // Nothing changed — skip Firestore write completely and keep in-memory cache intact
    return;
  }

  const nextProfile = existing
    ? stripPasswordFields({ ...existing, ...changedPatch, id: userId } as UserProfile)
    : undefined;
  if (nextProfile) {
    localStore.set('user_' + userId, nextProfile);
  }
  const docRef = doc(db, 'users', userId);
  try {
    await setDoc(docRef, changedPatch as any, { merge: true });
    upsertUserInCache({ ...(existing || {}), ...changedPatch, id: userId });
  } catch (error) {
    console.warn('updateUserProfile remote write failed, saved locally:', error);
    if (!isQuotaErrorMessage((error as any)?.message || String(error))) {
      handleFirestoreError(error, OperationType.UPDATE, 'users/' + userId);
    }
  }
}

export function getDefaultCompanySettings(): CompanySettings {
  return {
    companyName: PARENT_COMPANY_NAME,
    legalName: PARENT_COMPANY_NAME,
    isParent: true,
    isSellingBrand: false,
    parentCreditLine: DEFAULT_PARENT_CREDIT_LINE,
    showParentCreditLine: true,
    subBrands: ['GZ', 'RTX'],
    prefixes: { GZ: 'GZ-INV', RTX: 'RTX-INV' },
    onboarded: true,
    phone: '+880 1800-000000',
    address: 'Dhaka, Bangladesh',
    publicAppUrl: 'https://sat-erp.vercel.app',
    trackingAutoExpiryEnabled: true,
    trackingAutoExpiryDays: 90,
    defaultShowCourierTracking: false,
    imageHosting: { ...DEFAULT_IMAGE_HOSTING_SETTINGS },
  };
}

export function normalizeCompanySettings(raw: Partial<CompanySettings> | null | undefined): CompanySettings {
  const defaultSettings = getDefaultCompanySettings();
  if (!raw) return defaultSettings;
  return {
    ...defaultSettings,
    ...raw,
    imageHosting: normalizeImageHostingSettings(raw.imageHosting),
  };
}

type CompanySettingsEpochObserver = (
  settings: CompanySettings,
  meta?: { fromCache?: boolean }
) => void;
let companySettingsEpochObserver: CompanySettingsEpochObserver | null = null;

export function registerCompanySettingsEpochObserver(
  observer: CompanySettingsEpochObserver | null
): void {
  companySettingsEpochObserver = observer;
}

export function setCachedCompanySettings(settings: CompanySettings): CompanySettings {
  const normalized = normalizeCompanySettings(settings);
  dbCache.settings = normalized;
  localStore.set('company_settings', normalized);
  setActiveImageHostingSettings(normalized.imageHosting);
  return normalized;
}

let companySettingsInFlight: Promise<CompanySettings | null> | null = null;
export async function getCompanySettings(): Promise<CompanySettings | null> {
  if (dbCache.settings) {
    setActiveImageHostingSettings(dbCache.settings.imageHosting);
    return dbCache.settings;
  }
  const freshCached = localStore.getFresh<CompanySettings>('company_settings', 30 * 60 * 1000);
  const cached = freshCached || localStore.get<CompanySettings>('company_settings');
  const defaultSettings = getDefaultCompanySettings();
  if (!auth?.currentUser || freshCached) {
    const resolved = cached ? normalizeCompanySettings(cached) : defaultSettings;
    if (freshCached) {
      dbCache.settings = resolved;
    }
    setActiveImageHostingSettings(resolved.imageHosting);
    return resolved;
  }

  if (companySettingsInFlight) {
    return companySettingsInFlight;
  }

  companySettingsInFlight = (async () => {
    try {
      const docRef = doc(db, 'settings', 'company');
      const docSnap = await getDoc(docRef);
      perfTrackRead('settings/company', 1);
      if (docSnap.exists()) {
        const raw = docSnap.data() as CompanySettings;
        const settings = setCachedCompanySettings(raw);
        if (companySettingsEpochObserver) {
          companySettingsEpochObserver(settings, {
            fromCache: Boolean((docSnap as any)?.metadata?.fromCache),
          });
        }
        return settings;
      }
      if (cached) {
        const resolvedCached = normalizeCompanySettings(cached);
        setActiveImageHostingSettings(resolvedCached.imageHosting);
        return resolvedCached;
      }
      setActiveImageHostingSettings(defaultSettings.imageHosting);
      return defaultSettings;
    } catch (error: any) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('getCompanySettings failed, using cached settings:', error);
      if (cached) {
        const mergedCached = normalizeCompanySettings(cached);
        dbCache.settings = mergedCached;
        setActiveImageHostingSettings(mergedCached.imageHosting);
        return mergedCached;
      }
      setActiveImageHostingSettings(defaultSettings.imageHosting);
      return defaultSettings;
    } finally {
      companySettingsInFlight = null;
    }
  })();

  return companySettingsInFlight;
}

export async function saveCompanySettings(settings: CompanySettings): Promise<void> {
  const existing = dbCache.settings || localStore.get<CompanySettings>('company_settings');
  const mergedWithEpoch: CompanySettings = {
    ...settings,
    ...(settings.dataEpoch === undefined && typeof existing?.dataEpoch === 'number'
      ? { dataEpoch: existing.dataEpoch }
      : {}),
    ...(settings.dataEpochAt === undefined && typeof existing?.dataEpochAt === 'number'
      ? { dataEpochAt: existing.dataEpochAt }
      : {}),
    ...(settings.dataEpochUpdatedBy === undefined && existing?.dataEpochUpdatedBy
      ? { dataEpochUpdatedBy: existing.dataEpochUpdatedBy }
      : {}),
  };
  const normalizedSettings: CompanySettings = {
    ...mergedWithEpoch,
    ...(mergedWithEpoch.imageHosting
      ? { imageHosting: normalizeImageHostingSettings(mergedWithEpoch.imageHosting) }
      : {}),
  };
  dbCache.settings = normalizedSettings;
  localStore.set('company_settings', normalizedSettings);
  setActiveImageHostingSettings(normalizedSettings.imageHosting);
  const docRef = doc(db, 'settings', 'company');
  const cleanSettings = sanitizeData(normalizedSettings);

  try {
    await setDoc(docRef, cleanSettings, { merge: true });
  } catch (error: any) {
    console.warn('saveCompanySettings remote save failed, stored locally:', error);
    if (!isQuotaErrorMessage(error?.message || String(error))) {
      handleFirestoreError(error, OperationType.WRITE, 'settings/company');
    }
  }
}

const LOGIN_HISTORY_DEDUPE_MS = 60 * 1000;
const loginHistoryInFlight = new Map<string, Promise<void>>();
const loginHistoryLastWrittenAt = new Map<string, number>();

export async function addLoginHistory(
  userId: string,
  record: { timestamp: number; userAgent: string; platform: string; status: string }
): Promise<void> {
  if (!auth?.currentUser) return;
  const targetUid = userId === auth.currentUser.uid ? userId : auth.currentUser.uid;
  const now = Date.now();
  const lastWritten = loginHistoryLastWrittenAt.get(targetUid) || 0;
  if (lastWritten > 0 && now - lastWritten < LOGIN_HISTORY_DEDUPE_MS) {
    return;
  }
  const existing = loginHistoryInFlight.get(targetUid);
  if (existing) return existing;

  const run = (async () => {
    try {
      const colRef = collection(db, 'users', targetUid, 'loginHistory');
      await addDoc(colRef, sanitizeData(record));
      loginHistoryLastWrittenAt.set(targetUid, Date.now());
    } catch (e) {
      if (isBreakerOrQuotaStopError(e)) throw e;
      console.warn('addLoginHistory notice:', e);
    } finally {
      if (loginHistoryInFlight.get(targetUid) === run) {
        loginHistoryInFlight.delete(targetUid);
      }
    }
  })();

  loginHistoryInFlight.set(targetUid, run);
  return run;
}

export async function getLoginHistory(
  userId: string,
  limitCount: number = 20
): Promise<any[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'users', userId, 'loginHistory');
    const q = query(colRef, orderBy('timestamp', 'desc'), limit(limitCount));
    const snapshot = await getDocs(q);
    return snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
  } catch (e) {
    if (isBreakerOrQuotaStopError(e)) throw e;
    console.warn('getLoginHistory notice:', e);
    return [];
  }
}

export async function revokeAllSessions(userId: string): Promise<void> {
  try {
    const revokedAt = Date.now();
    await updateUserProfile(userId, { sessionsRevokedAt: revokedAt });
    try {
      localStorage.setItem('sat_session_started_at', String(revokedAt));
    } catch {}
  } catch (e) {
    console.error('revokeAllSessions error:', e);
    throw e;
  }
}

export interface PasswordPurgeResult {
  mode: 'dry_run' | 'apply';
  scannedDocs: number;
  affectedDocs: number;
  fieldsFoundOrRemoved: number;
  collectionsAffected: Record<string, number>;
  fieldNames: string[];
  localCacheClearedCount: number;
}

/**
 * Super-Admin-only security purge tool:
 * Scans users, users/{uid}/private, and notifications for plaintext password fields
 * WITHOUT reading, displaying, or logging any password values.
 */
export async function purgeStoredPasswordsFromFirestore(
  mode: 'dry_run' | 'apply',
  _actor: { id: string; name: string }
): Promise<PasswordPurgeResult> {
  if (!auth?.currentUser) {
    throw new Error('Authentication required.');
  }

  const fieldNamesSet = new Set<string>();
  const collectionsAffected: Record<string, number> = {
    users: 0,
    usersPrivate: 0,
    notifications: 0,
  };
  let scannedDocs = 0;
  let affectedDocs = 0;
  let fieldsCount = 0;

  const findForbiddenKeys = (data: Record<string, any> | undefined): string[] => {
    if (!data || typeof data !== 'object') return [];
    const found: string[] = [];
    for (const key of FORBIDDEN_PASSWORD_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(data, key) && data[key] !== undefined) {
        found.push(key);
      }
    }
    return found;
  };

  // 1. Scan users + users/{uid}/private (bounded)
  const usersSnap = await getDocs(query(collection(db, 'users'), limit(500)));
  for (const userDoc of usersSnap.docs) {
    scannedDocs += 1;
    const keys = findForbiddenKeys(userDoc.data());
    if (keys.length > 0) {
      affectedDocs += 1;
      fieldsCount += keys.length;
      collectionsAffected.users += 1;
      keys.forEach((k) => fieldNamesSet.add(k));
      if (mode === 'apply') {
        const patch: Record<string, any> = {};
        keys.forEach((k) => {
          patch[k] = deleteField();
        });
        await updateDoc(userDoc.ref, patch);
      }
    }

    try {
      const privSnap = await getDocs(query(collection(db, 'users', userDoc.id, 'private'), limit(10)));
      for (const privDoc of privSnap.docs) {
        scannedDocs += 1;
        const pKeys = findForbiddenKeys(privDoc.data());
        if (pKeys.length > 0) {
          affectedDocs += 1;
          fieldsCount += pKeys.length;
          collectionsAffected.usersPrivate += 1;
          pKeys.forEach((k) => fieldNamesSet.add(k));
          if (mode === 'apply') {
            const patch: Record<string, any> = {};
            pKeys.forEach((k) => {
              patch[k] = deleteField();
            });
            await updateDoc(privDoc.ref, patch);
          }
        }
      }
    } catch {
      // Ignore if private subcollection not readable/empty
    }
  }

  // 2. Scan notifications (bounded)
  for (const colKey of ['notifications'] as const) {
    try {
      const snap = await getDocs(query(collection(db, colKey), limit(300)));
      for (const d of snap.docs) {
        scannedDocs += 1;
        const kList = findForbiddenKeys(d.data());
        if (kList.length > 0) {
          affectedDocs += 1;
          fieldsCount += kList.length;
          collectionsAffected[colKey] += 1;
          kList.forEach((k) => fieldNamesSet.add(k));
          if (mode === 'apply') {
            const patch: Record<string, any> = {};
            kList.forEach((k) => {
              patch[k] = deleteField();
            });
            await updateDoc(d.ref, patch);
          }
        }
      }
    } catch {
      // Ignore collection if inaccessible
    }
  }

  // 3. Clean any legacy cached objects in localStorage
  let localCacheClearedCount = 0;
  try {
    if (typeof localStorage !== 'undefined') {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith('sat_')) continue;
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const hasAny = FORBIDDEN_PASSWORD_FIELDS.some((f) => raw.includes(`"${f}"`));
        if (hasAny) {
          localCacheClearedCount += 1;
          if (mode === 'apply') {
            try {
              const parsed = JSON.parse(raw);
              if (Array.isArray(parsed?.data)) {
                parsed.data = parsed.data.map((item: any) => stripPasswordFields(item));
                localStorage.setItem(key, JSON.stringify(parsed));
              } else if (parsed?.data && typeof parsed.data === 'object') {
                parsed.data = stripPasswordFields(parsed.data);
                localStorage.setItem(key, JSON.stringify(parsed));
              } else if (parsed && typeof parsed === 'object') {
                localStorage.setItem(key, JSON.stringify(stripPasswordFields(parsed)));
              }
            } catch {
              localStorage.removeItem(key);
            }
          }
        }
      }
    }
  } catch {}

  const fieldNames = Array.from(fieldNamesSet);

  if (mode === 'apply') {
    dbCache.users = null;
  }

  return {
    mode,
    scannedDocs,
    affectedDocs,
    fieldsFoundOrRemoved: fieldsCount,
    collectionsAffected,
    fieldNames,
    localCacheClearedCount,
  };
}

