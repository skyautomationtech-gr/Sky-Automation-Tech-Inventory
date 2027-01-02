/**
 * Data Epoch — Cross-device cache invalidation using the existing settings/company document.
 *
 * Cost profile:
 *  - Startup check: 0 extra reads (reuses settings/company doc from the single onSnapshot listener or getCompanySettings).
 *  - Live sync: 1 singleton onSnapshot listener on settings/company (1 read on attach, 1 per change, 0 when idle).
 *  - Increment epoch: 1 write (increment(1) + dataEpochAt), 0 reads.
 */
import {
  doc,
  onSnapshot,
  increment,
  setDoc,
  runWithMaintenanceExemption,
  runWithMeterScreen,
} from './meteredFirestore';
import { db } from './config';
import { perfTrackRead } from '../utils/perfLogger';
import {
  dbCache,
  invalidatePendingUsersCache,
  isPermanentSuperAdminEmail,
  localStore,
  registerCompanySettingsEpochObserver,
  setCachedCompanySettings,
} from './sessionProfile';
import {
  invalidateProductsCache,
  invalidateProductStockHistoryCache,
  invalidateStockLogsCache,
  invalidateSuppliersSummaryCache,
} from './db';
import { resetDashboardSummaryCache } from './dashboardSummary';
import { resetDashboardLoaderCache } from './dashboardLoader';
import { invalidateHrStaffCache } from './hrDb';
import { invalidateHrReviewsCache } from './hrReviewsDb';
import { invalidateSubBrandsCache } from './subBrandsRegistry';
import {
  invalidatePreOrderStatsSummaryCache,
  invalidateRolePermissionsCache,
} from './preOrderBootstrap';
import { invalidatePreOrderRuntimeCaches } from './preOrderDb';
import type { CompanySettings, UserProfile } from '../types';

export const DATA_EPOCH_STORAGE_KEY = 'sat_data_epoch_applied';
export const DATA_EPOCH_RELOAD_GUARD_KEY = 'sat_data_epoch_reload_guard';
export const DATA_EPOCH_TOAST_FLAG_KEY = 'sat_data_epoch_toast_pending';
export const DATA_REFRESHED_EVENT = 'sat:data-refreshed';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
}

export interface DataEpochSnapshotMeta {
  fromCache?: boolean;
}

export interface DataEpochAdapter {
  getStorage?: () => StorageLike | null;
  now?: () => number;
  clearAppCaches?: () => number;
  clearFirestorePersistentCache?: () => Promise<void>;
  reloadPage?: () => void;
  subscribeCompanySettings?: (
    onNext: (settings: CompanySettings | null, meta: DataEpochSnapshotMeta) => void,
    onError: (err: unknown) => void
  ) => () => void;
  incrementEpochWrite?: (actorUid?: string) => Promise<{ dataEpochAt: number }>;
  dispatchRefreshedEvent?: () => void;
}

export interface DataEpochApplyResult {
  action:
    | 'ignored_invalid'
    | 'ignored_stale_cache'
    | 'initialized_zero'
    | 'up_to_date'
    | 'already_reloaded'
    | 'cleared_and_reloaded'
    | 'in_progress';
  localEpoch: number | null;
  remoteEpoch: number | null;
  cachesCleared: number;
  reloaded: boolean;
}

let customAdapter: DataEpochAdapter | null = null;
let isApplyingEpoch = false;
let activeUnsubscribe: (() => void) | null = null;
const settingsSubscribers = new Set<(settings: CompanySettings) => void>();

export function setDataEpochAdapter(adapter: DataEpochAdapter | null): void {
  customAdapter = adapter;
  if (!adapter) {
    isApplyingEpoch = false;
  }
}

function getStorage(): StorageLike | null {
  if (customAdapter?.getStorage) return customAdapter.getStorage();
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function nowMs(): number {
  return customAdapter?.now ? customAdapter.now() : Date.now();
}

export function normalizeDataEpoch(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const intVal = Math.floor(value);
  if (intVal < 0) return null;
  return intVal;
}

export function getStoredDataEpoch(): number | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(DATA_EPOCH_STORAGE_KEY);
    if (raw === null || raw === '') return null;
    const parsed = Number(raw);
    return normalizeDataEpoch(parsed);
  } catch {
    return null;
  }
}

export function setStoredDataEpoch(epoch: number): void {
  const normalized = normalizeDataEpoch(epoch);
  if (normalized === null) return;
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(DATA_EPOCH_STORAGE_KEY, String(normalized));
  } catch {}
}

export function consumePendingDataRefreshedToast(): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    const flag = storage.getItem(DATA_EPOCH_TOAST_FLAG_KEY);
    if (flag === '1') {
      storage.removeItem(DATA_EPOCH_TOAST_FLAG_KEY);
      return true;
    }
  } catch {}
  return false;
}

const PRESERVED_LOCAL_STORAGE_PREFIXES = [
  'firebase:',
  'sat_data_epoch_',
  'sat_theme',
  'theme',
  'sat_otp_proof',
  'sat_otp_verified',
  'sat_active_uid',
  'sat_user_session',
  'sat_login_',
  'sat_dev_fs_meter',
];

/**
 * Clears ALL client-side business caches (in-memory page caches, lookup tables,
 * localStore keys, and matching localStorage cache entries).
 * Auth tokens, theme, and reload guards are preserved.
 */
export function clearAllClientDataCaches(): number {
  let cleared = 0;

  // 1. In-memory caches across all modules
  const memoryResetters: Array<() => void> = [
    () => dbCache.clearAll(),
    () => invalidatePendingUsersCache(),
    () => invalidateProductsCache(),
    () => invalidateStockLogsCache(),
    () => invalidateProductStockHistoryCache(),
    () => resetDashboardSummaryCache(),
    () => resetDashboardLoaderCache(),
    () => invalidateHrStaffCache(),
    () => invalidateHrReviewsCache(),
    () => invalidateSubBrandsCache(),
    () => invalidatePreOrderStatsSummaryCache(),
    () => invalidateRolePermissionsCache(),
    () => invalidatePreOrderRuntimeCaches(),
    () => invalidateSuppliersSummaryCache(),
  ];

  for (const fn of memoryResetters) {
    try {
      fn();
      cleared += 1;
    } catch {}
  }

  // 2. All localStore logical keys (including lookup tables, company_settings, pages, summaries)
  try {
    cleared += localStore.removeMatching(() => true);
  } catch {}

  // 3. Any remaining raw localStorage cache entries (finance, preorders, orders, products, etc.)
  const storage = getStorage();
  if (storage) {
    const cachePrefixes = [
      'sat_',
      'cache_',
      'orders_',
      'customers_',
      'invoices_',
      'products_',
      'suppliers_',
      'preorders_',
      'pre_order_',
      'fin_',
      'hr_',
      'dashboard_',
      'categories',
      'brands',
      'sub_brands',
    ];
    const toRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (!k) continue;
      if (PRESERVED_LOCAL_STORAGE_PREFIXES.some((p) => k.startsWith(p))) continue;
      if (cachePrefixes.some((p) => k.startsWith(p)) || k.toLowerCase().includes('cache')) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      try {
        storage.removeItem(k);
        cleared += 1;
      } catch {}
    }
  }

  // 4. Notify mounted views to clear any component-level state
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('sat:data-caches-cleared'));
    }
  } catch {}

  return cleared;
}

async function defaultClearFirestorePersistentCache(): Promise<void> {
  if (!db) return;
  try {
    const { terminate, clearIndexedDbPersistence } = await import('firebase/firestore');
    try {
      await terminate(db);
    } catch (termErr) {
      console.warn('dataEpoch: terminate(db) skipped:', termErr);
    }
    try {
      await clearIndexedDbPersistence(db);
    } catch (clearErr) {
      console.warn('dataEpoch: clearIndexedDbPersistence(db) skipped:', clearErr);
    }
  } catch (err) {
    console.warn('dataEpoch: Firestore persistent cache clear skipped:', err);
  }
}

function defaultReloadPage(): void {
  if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
    window.location.reload();
  }
}

function defaultDispatchRefreshedEvent(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DATA_REFRESHED_EVENT));
  }
}

/**
 * Compares the server's dataEpoch against the local stored epoch.
 * - If equal: keeps all caches and does nothing.
 * - If missing locally and server has no epoch (or 0): initializes local to 0 without wiping.
 * - If different (or missing locally while server epoch >= 1):
 *   clears ALL local & in-memory caches, terminates Firestore & clears IndexedDB persistence,
 *   stores the new epoch + toast flag, and reloads the page at most once per epoch.
 */
export async function evaluateAndApplyDataEpoch(
  remoteEpochRaw: unknown,
  options?: { fromCache?: boolean; skipReload?: boolean }
): Promise<DataEpochApplyResult> {
  if (isApplyingEpoch) {
    return {
      action: 'in_progress',
      localEpoch: getStoredDataEpoch(),
      remoteEpoch: normalizeDataEpoch(remoteEpochRaw),
      cachesCleared: 0,
      reloaded: false,
    };
  }

  const localEpoch = getStoredDataEpoch();
  const remoteEpoch = normalizeDataEpoch(remoteEpochRaw);

  // Server doc has no dataEpoch field yet
  if (remoteEpoch === null) {
    if (localEpoch === null) {
      setStoredDataEpoch(0);
      return {
        action: 'initialized_zero',
        localEpoch: 0,
        remoteEpoch: null,
        cachesCleared: 0,
        reloaded: false,
      };
    }
    return {
      action: 'ignored_invalid',
      localEpoch,
      remoteEpoch: null,
      cachesCleared: 0,
      reloaded: false,
    };
  }

  // First-time baseline when server is still at epoch 0 (no reset/bump yet)
  if (localEpoch === null && remoteEpoch === 0) {
    setStoredDataEpoch(0);
    return {
      action: 'initialized_zero',
      localEpoch: 0,
      remoteEpoch: 0,
      cachesCleared: 0,
      reloaded: false,
    };
  }

  // Matching epoch -> keep all caches intact
  if (localEpoch !== null && localEpoch === remoteEpoch) {
    return {
      action: 'up_to_date',
      localEpoch,
      remoteEpoch,
      cachesCleared: 0,
      reloaded: false,
    };
  }

  // Guard against stale IndexedDB snapshot trying to downgrade a newer local epoch
  if (options?.fromCache && localEpoch !== null && remoteEpoch < localEpoch) {
    return {
      action: 'ignored_stale_cache',
      localEpoch,
      remoteEpoch,
      cachesCleared: 0,
      reloaded: false,
    };
  }

  // Reload-loop guard: never wipe/reload more than once for the same epoch
  const storage = getStorage();
  const epochStr = String(remoteEpoch);
  const alreadyReloadedForEpoch = storage?.getItem(DATA_EPOCH_RELOAD_GUARD_KEY) === epochStr;
  if (alreadyReloadedForEpoch) {
    setStoredDataEpoch(remoteEpoch);
    return {
      action: 'already_reloaded',
      localEpoch,
      remoteEpoch,
      cachesCleared: 0,
      reloaded: false,
    };
  }

  isApplyingEpoch = true;
  try {
    // Tear down active settings listener before terminating Firestore
    unsubscribeCompanySettingsForEpoch();

    // Mark guard & toast flag BEFORE async work / reload
    if (storage) {
      try {
        storage.setItem(DATA_EPOCH_RELOAD_GUARD_KEY, epochStr);
        storage.setItem(DATA_EPOCH_STORAGE_KEY, epochStr);
        storage.setItem(DATA_EPOCH_TOAST_FLAG_KEY, '1');
      } catch {}
    }

    const cachesCleared = customAdapter?.clearAppCaches
      ? customAdapter.clearAppCaches()
      : clearAllClientDataCaches();

    const clearPersistent = customAdapter?.clearFirestorePersistentCache
      ? customAdapter.clearFirestorePersistentCache
      : defaultClearFirestorePersistentCache;
    try {
      await clearPersistent();
    } catch (err) {
      console.warn('dataEpoch: persistent cache clear error:', err);
    }

    let reloaded = false;
    if (!options?.skipReload) {
      const reload = customAdapter?.reloadPage ? customAdapter.reloadPage : defaultReloadPage;
      reload();
      reloaded = true;
    } else {
      const dispatchEvt = customAdapter?.dispatchRefreshedEvent
        ? customAdapter.dispatchRefreshedEvent
        : defaultDispatchRefreshedEvent;
      dispatchEvt();
    }

    return {
      action: 'cleared_and_reloaded',
      localEpoch,
      remoteEpoch,
      cachesCleared,
      reloaded,
    };
  } finally {
    isApplyingEpoch = false;
  }
}

/**
 * Increments dataEpoch on the existing settings/company document (1 write, 0 reads).
 */
export async function bumpCompanyDataEpoch(actorUid?: string): Promise<{ dataEpochAt: number }> {
  if (customAdapter?.incrementEpochWrite) {
    return customAdapter.incrementEpochWrite(actorUid);
  }
  const dataEpochAt = nowMs();
  const payload: Record<string, any> = {
    dataEpoch: increment(1),
    dataEpochAt,
  };
  if (actorUid) {
    payload.dataEpochUpdatedBy = actorUid;
  }
  await setDoc(doc(db, 'settings', 'company'), payload, { merge: true });
  return { dataEpochAt };
}

/**
 * Super Admin / Owner only: increments settings/company.dataEpoch (1 write, 0 reads)
 * so every open or returning device clears all local caches, IndexedDB persistence, and reloads once.
 */
export async function forceBumpDataEpoch(
  user: UserProfile | null | undefined
): Promise<{ dataEpochAt: number }> {
  const roleNorm = String(user?.role || '').toLowerCase().replace(/[\s_-]+/g, '');
  const allowed =
    Boolean(user) &&
    (roleNorm === 'superadmin' || isPermanentSuperAdminEmail(user?.email));
  if (!allowed) {
    throw new Error('Access denied: Only Super Admin / Owner can force devices to clear cache.');
  }
  return runWithMeterScreen('company_settings_data_epoch', () =>
    runWithMaintenanceExemption('company_settings_data_epoch', () =>
      bumpCompanyDataEpoch(user?.id)
    )
  );
}

function defaultSubscribeCompanySettings(
  onNext: (settings: CompanySettings | null, meta: DataEpochSnapshotMeta) => void,
  onError: (err: unknown) => void
): () => void {
  const docRef = doc(db, 'settings', 'company');
  return onSnapshot(
    docRef,
    (snap: any) => {
      const fromCache = Boolean(snap?.metadata?.fromCache);
      if (!fromCache) {
        perfTrackRead('settings/company', 1);
      }
      if (snap && snap.exists()) {
        const normalized = setCachedCompanySettings(snap.data() as CompanySettings);
        onNext(normalized, { fromCache });
      } else {
        onNext(null, { fromCache });
      }
    },
    (err: unknown) => {
      onError(err);
    }
  );
}

/**
 * Attaches at most ONE singleton onSnapshot listener on settings/company.
 * Reused across the app so startup and live epoch checks cost 0 extra listeners/reads.
 */
export function subscribeCompanySettingsForEpoch(
  onSettings?: (settings: CompanySettings) => void,
  onError?: (err: unknown) => void
): () => void {
  if (onSettings) {
    settingsSubscribers.add(onSettings);
  }

  if (!activeUnsubscribe) {
    const subFn = customAdapter?.subscribeCompanySettings
      ? customAdapter.subscribeCompanySettings
      : defaultSubscribeCompanySettings;

    activeUnsubscribe = subFn(
      (settings, meta) => {
        if (!settings) return;
        for (const cb of settingsSubscribers) {
          try {
            cb(settings);
          } catch {}
        }
        void evaluateAndApplyDataEpoch(settings.dataEpoch, {
          fromCache: meta?.fromCache,
        });
      },
      (err) => {
        if (onError) {
          try {
            onError(err);
          } catch {}
        } else {
          console.warn('dataEpoch settings/company listener error:', err);
        }
      }
    );
  }

  return () => {
    if (onSettings) {
      settingsSubscribers.delete(onSettings);
    }
    if (settingsSubscribers.size === 0) {
      unsubscribeCompanySettingsForEpoch();
    }
  };
}

export function unsubscribeCompanySettingsForEpoch(): void {
  settingsSubscribers.clear();
  if (activeUnsubscribe) {
    try {
      activeUnsubscribe();
    } catch {}
    activeUnsubscribe = null;
  }
}

export function hasActiveCompanySettingsListener(): boolean {
  return activeUnsubscribe !== null;
}

// Observe any one-shot getCompanySettings() server read (0 extra reads)
registerCompanySettingsEpochObserver((settings, meta) => {
  void evaluateAndApplyDataEpoch(settings.dataEpoch, { fromCache: meta?.fromCache });
});
