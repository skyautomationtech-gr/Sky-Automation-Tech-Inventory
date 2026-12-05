import {
  addDoc as fbAddDoc,
  arrayUnion,
  collection,
  collectionGroup,
  count,
  deleteDoc as fbDeleteDoc,
  deleteField,
  doc,
  getAggregateFromServer as fbGetAggregateFromServer,
  getCountFromServer as fbGetCountFromServer,
  getDoc as fbGetDoc,
  getDocFromCache as fbGetDocFromCache,
  getDocFromServer as fbGetDocFromServer,
  getDocs as fbGetDocs,
  getDocsFromCache as fbGetDocsFromCache,
  getFirestore,
  increment,
  initializeFirestore,
  limit,
  onSnapshot as fbOnSnapshot,
  orderBy,
  persistentLocalCache,
  persistentMultipleTabManager,
  query,
  runTransaction as fbRunTransaction,
  serverTimestamp,
  setDoc as fbSetDoc,
  startAfter,
  sum,
  updateDoc as fbUpdateDoc,
  where,
  writeBatch as fbWriteBatch,
  type CollectionReference,
  type DocumentData,
  type DocumentReference,
  type DocumentSnapshot,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
  type SetOptions,
  type SnapshotListenOptions,
  type Transaction,
  type TransactionOptions,
  type Unsubscribe,
  type UpdateData,
  type WithFieldValue,
  type WriteBatch,
} from 'firebase/firestore';
import {
  perfSetScreen,
  perfTrackListener,
  perfTrackRead,
  perfTrackWrite,
} from '../utils/perfLogger';

export {
  arrayUnion,
  collection,
  collectionGroup,
  count,
  deleteField,
  doc,
  getFirestore,
  increment,
  initializeFirestore,
  limit,
  orderBy,
  persistentLocalCache,
  persistentMultipleTabManager,
  query,
  serverTimestamp,
  startAfter,
  sum,
  where,
};

export type {
  CollectionReference,
  DocumentData,
  DocumentReference,
  DocumentSnapshot,
  Query,
  QueryDocumentSnapshot,
  QuerySnapshot,
  SetOptions,
  SnapshotListenOptions,
  Transaction,
  TransactionOptions,
  Unsubscribe,
  UpdateData,
  WithFieldValue,
  WriteBatch,
};

const IS_DEV = Boolean((import.meta as any)?.env?.DEV);
const METER_STORAGE_KEY = 'sat_dev_fs_meter_enabled';
const READ_SPIKE_THRESHOLD_PER_MIN = 500;
const SPIKE_WINDOW_MS = 60 * 1000;

export interface MeterOffenderEntry {
  key: string;
  op: string;
  collection: string;
  screen: string;
  listenerName: string;
  reads: number;
  writes: number;
  calls: number;
  lastAt: number;
}

export interface ActiveListenerInfo {
  id: string;
  listenerName: string;
  collection: string;
  screen: string;
  startedAt: number;
  reads: number;
  updates: number;
}

export interface ReadSpikeAlert {
  id: string;
  screen: string;
  readsLastMinute: number;
  at: number;
  collection: string;
}

export interface FirestoreMeterSnapshot {
  enabled: boolean;
  startedAt: number;
  currentScreen: string;
  totalReads: number;
  totalWrites: number;
  totalCacheHits: number;
  byCollection: Record<string, { reads: number; writes: number; calls: number; cacheHits: number }>;
  byScreen: Record<string, { reads: number; writes: number; calls: number }>;
  byListener: Record<string, { reads: number; updates: number; collection: string; screen: string }>;
  topOffenders: MeterOffenderEntry[];
  activeListeners: ActiveListenerInfo[];
  spikeAlerts: ReadSpikeAlert[];
}

function readInitialMeterEnabled(): boolean {
  if (!IS_DEV || typeof window === 'undefined') return false;
  try {
    return window.localStorage?.getItem(METER_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

let meterEnabled: boolean = readInitialMeterEnabled();
let currentScreen = 'startup';
let pendingListenerLabel: string | null = null;
let startedAt = Date.now();
let totalReads = 0;
let totalWrites = 0;
let totalCacheHits = 0;
let listenerSeq = 0;

const byCollection = new Map<
  string,
  { reads: number; writes: number; calls: number; cacheHits: number }
>();
const byScreen = new Map<string, { reads: number; writes: number; calls: number }>();
const byListener = new Map<
  string,
  { reads: number; updates: number; collection: string; screen: string }
>();
const offenders = new Map<string, MeterOffenderEntry>();
const activeListeners = new Map<string, ActiveListenerInfo>();

// 60-second sliding read spike detector per screen (always runs in DEV with zero Firestore cost)
const screenReadTimestamps = new Map<string, Array<{ ts: number; count: number }>>();
const lastSpikeWarnedAt = new Map<string, number>();
let spikeAlerts: ReadSpikeAlert[] = [];

const meterSubscribers = new Set<() => void>();
let notifyTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleNotify(): void {
  if (meterSubscribers.size === 0) return;
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = null;
    meterSubscribers.forEach((cb) => {
      try {
        cb();
      } catch {}
    });
  }, 150);
}

function normalizeCollectionPath(rawPath: string): string {
  const clean = (rawPath || '').replace(/^\/+/, '').trim();
  if (!clean) return 'unknown';
  const parts = clean.split('/').filter(Boolean);
  if (parts.length <= 2) return parts[0];
  // e.g. preOrders/{id}/payments -> preOrders/*/payments
  const normalized: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    normalized.push(parts[i]);
    if (i + 2 < parts.length) normalized.push('*');
  }
  return normalized.join('/');
}

export function extractFirestoreCollection(target: any): string {
  if (!target) return 'unknown';
  try {
    if (typeof target.path === 'string' && target.path.length > 0) {
      return normalizeCollectionPath(target.path);
    }
    const q = target._query;
    if (q) {
      if (typeof q.collectionGroup === 'string' && q.collectionGroup.length > 0) {
        return `cg:${q.collectionGroup}`;
      }
      const segments = q.path?.segments;
      if (Array.isArray(segments) && segments.length > 0) {
        return normalizeCollectionPath(segments.join('/'));
      }
    }
    if (target._path?.segments && Array.isArray(target._path.segments)) {
      return normalizeCollectionPath(target._path.segments.join('/'));
    }
  } catch {}
  return 'unknown';
}

function recordSpikeCheck(screen: string, collectionName: string, count: number): void {
  if (!IS_DEV || count <= 0) return;
  const now = Date.now();
  const list = screenReadTimestamps.get(screen) || [];
  list.push({ ts: now, count });
  const cutoff = now - SPIKE_WINDOW_MS;
  while (list.length > 0 && list[0].ts < cutoff) {
    list.shift();
  }
  screenReadTimestamps.set(screen, list);

  const sumLastMinute = list.reduce((acc, item) => acc + item.count, 0);
  if (sumLastMinute > READ_SPIKE_THRESHOLD_PER_MIN) {
    const lastWarn = lastSpikeWarnedAt.get(screen) || 0;
    if (now - lastWarn > 30 * 1000) {
      lastSpikeWarnedAt.set(screen, now);
      const alert: ReadSpikeAlert = {
        id: `${screen}_${now}`,
        screen,
        readsLastMinute: sumLastMinute,
        at: now,
        collection: collectionName,
      };
      spikeAlerts = [alert, ...spikeAlerts].slice(0, 10);
      console.warn(
        `[SAT FIRESTORE QUOTA GUARD] Screen "${screen}" triggered ${sumLastMinute} reads in the last 60s (last collection: ${collectionName}). Consider Low Data Mode or checking active listeners.`
      );
      if (typeof window !== 'undefined') {
        try {
          window.dispatchEvent(new CustomEvent('sat-firestore-read-spike', { detail: alert }));
        } catch {}
      }
      scheduleNotify();
    }
  }
}

function recordOp(params: {
  op: string;
  collection: string;
  reads?: number;
  writes?: number;
  cacheHits?: number;
  listenerName?: string;
  screenOverride?: string;
}): void {
  const reads = Math.max(0, Math.round(params.reads || 0));
  const writes = Math.max(0, Math.round(params.writes || 0));
  const cacheHits = Math.max(0, Math.round(params.cacheHits || 0));
  const screen = params.screenOverride || currentScreen || 'unknown';
  const listenerName = params.listenerName || params.op;

  if (reads > 0) {
    recordSpikeCheck(screen, params.collection, reads);
    perfTrackRead(reads, `${params.op}:${params.collection}`);
  }
  if (writes > 0) {
    perfTrackWrite(writes, `${params.op}:${params.collection}`);
  }

  if (!meterEnabled) return;

  totalReads += reads;
  totalWrites += writes;
  totalCacheHits += cacheHits;

  const colBucket = byCollection.get(params.collection) || {
    reads: 0,
    writes: 0,
    calls: 0,
    cacheHits: 0,
  };
  colBucket.reads += reads;
  colBucket.writes += writes;
  colBucket.calls += 1;
  colBucket.cacheHits += cacheHits;
  byCollection.set(params.collection, colBucket);

  const scrBucket = byScreen.get(screen) || { reads: 0, writes: 0, calls: 0 };
  scrBucket.reads += reads;
  scrBucket.writes += writes;
  scrBucket.calls += 1;
  byScreen.set(screen, scrBucket);

  if (params.listenerName) {
    const lstBucket = byListener.get(params.listenerName) || {
      reads: 0,
      updates: 0,
      collection: params.collection,
      screen,
    };
    lstBucket.reads += reads;
    lstBucket.updates += 1;
    byListener.set(params.listenerName, lstBucket);
  }

  if (reads > 0 || writes > 0) {
    const offKey = `${screen}::${params.collection}::${listenerName}`;
    const existing = offenders.get(offKey) || {
      key: offKey,
      op: params.op,
      collection: params.collection,
      screen,
      listenerName,
      reads: 0,
      writes: 0,
      calls: 0,
      lastAt: Date.now(),
    };
    existing.reads += reads;
    existing.writes += writes;
    existing.calls += 1;
    existing.lastAt = Date.now();
    offenders.set(offKey, existing);
  }

  scheduleNotify();
}

export function setMeterScreen(screen: string): void {
  currentScreen = screen || 'unknown';
  perfSetScreen(currentScreen);
  scheduleNotify();
}

export function getMeterScreen(): string {
  return currentScreen;
}

export async function runWithMeterScreen<T>(screen: string, fn: () => Promise<T>): Promise<T> {
  const prev = currentScreen;
  currentScreen = screen || prev;
  try {
    return await fn();
  } finally {
    currentScreen = prev;
  }
}

export function withListenerLabel<T>(label: string, fn: () => T): T {
  const prev = pendingListenerLabel;
  pendingListenerLabel = label;
  try {
    return fn();
  } finally {
    pendingListenerLabel = prev;
  }
}

export function isFirestoreMeterEnabled(): boolean {
  return meterEnabled;
}

export function setFirestoreMeterEnabled(enabled: boolean): void {
  const next = Boolean(enabled);
  meterEnabled = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage?.setItem(METER_STORAGE_KEY, next ? 'true' : 'false');
    } catch {}
  }
  scheduleNotify();
}

export function resetFirestoreMeter(): void {
  startedAt = Date.now();
  totalReads = 0;
  totalWrites = 0;
  totalCacheHits = 0;
  byCollection.clear();
  byScreen.clear();
  byListener.clear();
  offenders.clear();
  spikeAlerts = [];
  screenReadTimestamps.clear();
  lastSpikeWarnedAt.clear();
  scheduleNotify();
}

export function getReadSpikeAlerts(): ReadSpikeAlert[] {
  return [...spikeAlerts];
}

export function dismissReadSpikeAlerts(): void {
  spikeAlerts = [];
  scheduleNotify();
}

export function subscribeFirestoreMeter(cb: () => void): () => void {
  meterSubscribers.add(cb);
  return () => {
    meterSubscribers.delete(cb);
  };
}

export function getFirestoreMeterSnapshot(): FirestoreMeterSnapshot {
  const topOffenders = Array.from(offenders.values())
    .sort((a, b) => b.reads + b.writes * 2 - (a.reads + a.writes * 2))
    .slice(0, 10);

  return {
    enabled: meterEnabled,
    startedAt,
    currentScreen,
    totalReads,
    totalWrites,
    totalCacheHits,
    byCollection: Object.fromEntries(byCollection.entries()),
    byScreen: Object.fromEntries(byScreen.entries()),
    byListener: Object.fromEntries(byListener.entries()),
    topOffenders,
    activeListeners: Array.from(activeListeners.values()),
    spikeAlerts: [...spikeAlerts],
  };
}

function safeDocDataHash(snap: any): string {
  try {
    if (!snap || typeof snap.exists !== 'function' || !snap.exists()) return '__missing__';
    return JSON.stringify(snap.data());
  } catch {
    return String(Date.now());
  }
}

// ==========================================
// METERED FIRESTORE SDK WRAPPERS
// ==========================================

export const getDoc = (async (reference: any) => {
  const col = extractFirestoreCollection(reference);
  const screenAtCall = currentScreen;
  const label = pendingListenerLabel;
  const snap = await fbGetDoc(reference);
  recordOp({
    op: 'getDoc',
    collection: col,
    reads: snap?.metadata?.fromCache ? 0 : 1,
    cacheHits: snap?.metadata?.fromCache ? 1 : 0,
    listenerName: label || undefined,
    screenOverride: screenAtCall,
  });
  return snap;
}) as unknown as typeof fbGetDoc;

export const getDocFromServer = (async (reference: any) => {
  const col = extractFirestoreCollection(reference);
  const screenAtCall = currentScreen;
  const snap = await fbGetDocFromServer(reference);
  recordOp({
    op: 'getDocFromServer',
    collection: col,
    reads: 1,
    screenOverride: screenAtCall,
  });
  return snap;
}) as unknown as typeof fbGetDocFromServer;

export const getDocFromCache = (async (reference: any) => {
  const col = extractFirestoreCollection(reference);
  const screenAtCall = currentScreen;
  const snap = await fbGetDocFromCache(reference);
  recordOp({
    op: 'getDocFromCache',
    collection: col,
    reads: 0,
    cacheHits: 1,
    screenOverride: screenAtCall,
  });
  return snap;
}) as unknown as typeof fbGetDocFromCache;

export const getDocs = (async (q: any) => {
  const col = extractFirestoreCollection(q);
  const screenAtCall = currentScreen;
  const label = pendingListenerLabel;
  const snap = await fbGetDocs(q);
  const fromCache = Boolean(snap?.metadata?.fromCache);
  const docsRead = fromCache ? 0 : Math.max(1, Number(snap?.size || 0));
  recordOp({
    op: 'getDocs',
    collection: col,
    reads: docsRead,
    cacheHits: fromCache ? Math.max(1, Number(snap?.size || 0)) : 0,
    listenerName: label || undefined,
    screenOverride: screenAtCall,
  });
  return snap;
}) as unknown as typeof fbGetDocs;

export const getDocsFromCache = (async (q: any) => {
  const col = extractFirestoreCollection(q);
  const screenAtCall = currentScreen;
  const snap = await fbGetDocsFromCache(q);
  recordOp({
    op: 'getDocsFromCache',
    collection: col,
    reads: 0,
    cacheHits: Math.max(1, Number(snap?.size || 0)),
    screenOverride: screenAtCall,
  });
  return snap;
}) as unknown as typeof fbGetDocsFromCache;

export const getCountFromServer = (async (q: any) => {
  const col = extractFirestoreCollection(q);
  const screenAtCall = currentScreen;
  const res = await fbGetCountFromServer(q);
  recordOp({
    op: 'getCountFromServer',
    collection: col,
    reads: 1,
    screenOverride: screenAtCall,
  });
  return res;
}) as unknown as typeof fbGetCountFromServer;

export const getAggregateFromServer = (async (q: any, aggregateSpec: any) => {
  const col = extractFirestoreCollection(q);
  const screenAtCall = currentScreen;
  const res = await fbGetAggregateFromServer(q, aggregateSpec);
  recordOp({
    op: 'getAggregateFromServer',
    collection: col,
    reads: 1,
    screenOverride: screenAtCall,
  });
  return res;
}) as unknown as typeof fbGetAggregateFromServer;

export const setDoc = (async (reference: any, data: any, options?: any) => {
  const col = extractFirestoreCollection(reference);
  const screenAtCall = currentScreen;
  const res =
    options !== undefined
      ? await fbSetDoc(reference, data, options)
      : await fbSetDoc(reference, data);
  recordOp({
    op: 'setDoc',
    collection: col,
    writes: 1,
    screenOverride: screenAtCall,
  });
  return res;
}) as unknown as typeof fbSetDoc;

export const updateDoc = (async (reference: any, ...rest: any[]) => {
  const col = extractFirestoreCollection(reference);
  const screenAtCall = currentScreen;
  const res = await (fbUpdateDoc as any)(reference, ...rest);
  recordOp({
    op: 'updateDoc',
    collection: col,
    writes: 1,
    screenOverride: screenAtCall,
  });
  return res;
}) as unknown as typeof fbUpdateDoc;

export const addDoc = (async (reference: any, data: any) => {
  const col = extractFirestoreCollection(reference);
  const screenAtCall = currentScreen;
  const res = await fbAddDoc(reference, data);
  recordOp({
    op: 'addDoc',
    collection: col,
    writes: 1,
    screenOverride: screenAtCall,
  });
  return res;
}) as unknown as typeof fbAddDoc;

export const deleteDoc = (async (reference: any) => {
  const col = extractFirestoreCollection(reference);
  const screenAtCall = currentScreen;
  const res = await fbDeleteDoc(reference);
  recordOp({
    op: 'deleteDoc',
    collection: col,
    writes: 1,
    screenOverride: screenAtCall,
  });
  return res;
}) as unknown as typeof fbDeleteDoc;

export const writeBatch = ((firestore: any) => {
  const batch = fbWriteBatch(firestore);
  const queuedOps: Array<{ op: string; collection: string }> = [];
  const screenAtCreate = currentScreen;

  const wrapped: WriteBatch = {
    set(ref: any, data: any, options?: any) {
      queuedOps.push({ op: 'batch.set', collection: extractFirestoreCollection(ref) });
      if (options !== undefined) {
        (batch.set as any)(ref, data, options);
      } else {
        (batch.set as any)(ref, data);
      }
      return wrapped;
    },
    update(ref: any, data: any, ...more: any[]) {
      queuedOps.push({ op: 'batch.update', collection: extractFirestoreCollection(ref) });
      (batch.update as any)(ref, data, ...more);
      return wrapped;
    },
    delete(ref: any) {
      queuedOps.push({ op: 'batch.delete', collection: extractFirestoreCollection(ref) });
      batch.delete(ref);
      return wrapped;
    },
    async commit() {
      await batch.commit();
      for (const item of queuedOps) {
        recordOp({
          op: item.op,
          collection: item.collection,
          writes: 1,
          screenOverride: screenAtCreate,
        });
      }
    },
  };
  return wrapped;
}) as unknown as typeof fbWriteBatch;

export const runTransaction = (async (
  firestore: any,
  updateFunction: (tx: Transaction) => Promise<any>,
  options?: TransactionOptions
) => {
  const screenAtStart = currentScreen;
  let txWrites: Array<{ op: string; collection: string }> = [];

  const result = await fbRunTransaction(
    firestore,
    async (tx) => {
      txWrites = [];
      const wrappedTx: Transaction = {
        get: (async (ref: any) => {
          const snap = await tx.get(ref);
          recordOp({
            op: 'tx.get',
            collection: extractFirestoreCollection(ref),
            reads: 1,
            screenOverride: screenAtStart,
          });
          return snap;
        }) as Transaction['get'],
        set(ref: any, data: any, opts?: any) {
          txWrites.push({ op: 'tx.set', collection: extractFirestoreCollection(ref) });
          if (opts !== undefined) {
            (tx.set as any)(ref, data, opts);
          } else {
            (tx.set as any)(ref, data);
          }
          return wrappedTx;
        },
        update(ref: any, data: any, ...more: any[]) {
          txWrites.push({ op: 'tx.update', collection: extractFirestoreCollection(ref) });
          (tx.update as any)(ref, data, ...more);
          return wrappedTx;
        },
        delete(ref: any) {
          txWrites.push({ op: 'tx.delete', collection: extractFirestoreCollection(ref) });
          tx.delete(ref);
          return wrappedTx;
        },
      };
      return updateFunction(wrappedTx);
    },
    options
  );

  for (const item of txWrites) {
    recordOp({
      op: item.op,
      collection: item.collection,
      writes: 1,
      screenOverride: screenAtStart,
    });
  }
  return result;
}) as unknown as typeof fbRunTransaction;

export const onSnapshot = ((...args: any[]) => {
  const target = args[0];
  const col = extractFirestoreCollection(target);
  const screenAtAttach = currentScreen;
  const listenerId = `lst_${++listenerSeq}`;
  const listenerName = pendingListenerLabel || `${screenAtAttach}:${col}`;

  let listenOpts: SnapshotListenOptions | undefined;
  let onNextFn: ((snap: any) => void) | undefined;
  let onErrorFn: ((err: any) => void) | undefined;
  let onCompleteFn: (() => void) | undefined;

  if (typeof args[1] === 'function') {
    onNextFn = args[1];
    onErrorFn = typeof args[2] === 'function' ? args[2] : undefined;
    onCompleteFn = typeof args[3] === 'function' ? args[3] : undefined;
  } else if (
    args[1] &&
    typeof args[1] === 'object' &&
    ('next' in args[1] || 'error' in args[1] || 'complete' in args[1])
  ) {
    const obs = args[1];
    onNextFn = typeof obs.next === 'function' ? obs.next.bind(obs) : undefined;
    onErrorFn = typeof obs.error === 'function' ? obs.error.bind(obs) : undefined;
    onCompleteFn = typeof obs.complete === 'function' ? obs.complete.bind(obs) : undefined;
  } else if (args[1] && typeof args[1] === 'object') {
    listenOpts = args[1];
    if (typeof args[2] === 'function') {
      onNextFn = args[2];
      onErrorFn = typeof args[3] === 'function' ? args[3] : undefined;
      onCompleteFn = typeof args[4] === 'function' ? args[4] : undefined;
    } else if (args[2] && typeof args[2] === 'object') {
      const obs = args[2];
      onNextFn = typeof obs.next === 'function' ? obs.next.bind(obs) : undefined;
      onErrorFn = typeof obs.error === 'function' ? obs.error.bind(obs) : undefined;
      onCompleteFn = typeof obs.complete === 'function' ? obs.complete.bind(obs) : undefined;
    }
  }

  let initialHandled = false;
  let lastDocHash: string | null = null;

  const info: ActiveListenerInfo = {
    id: listenerId,
    listenerName,
    collection: col,
    screen: screenAtAttach,
    startedAt: Date.now(),
    reads: 0,
    updates: 0,
  };
  if (IS_DEV || meterEnabled) {
    activeListeners.set(listenerId, info);
  }
  const detachPerf = perfTrackListener(listenerName);
  scheduleNotify();

  const wrappedNext = (snap: any) => {
    let deltaReads = 0;
    const isQuerySnap = snap && typeof snap.docChanges === 'function';

    if (!initialHandled) {
      initialHandled = true;
      if (isQuerySnap) {
        deltaReads = Math.max(1, Number(snap.size || 0));
      } else {
        deltaReads = 1;
        lastDocHash = safeDocDataHash(snap);
      }
    } else if (isQuerySnap) {
      try {
        const changes = snap.docChanges();
        deltaReads = Array.isArray(changes) ? changes.length : 0;
      } catch {
        deltaReads = 0;
      }
    } else {
      const nextHash = safeDocDataHash(snap);
      if (nextHash !== lastDocHash) {
        lastDocHash = nextHash;
        deltaReads = 1;
      }
    }

    if (deltaReads > 0) {
      info.reads += deltaReads;
      info.updates += 1;
      recordOp({
        op: 'onSnapshot',
        collection: col,
        reads: deltaReads,
        listenerName,
        screenOverride: screenAtAttach,
      });
    } else if (meterEnabled) {
      const lstBucket = byListener.get(listenerName) || {
        reads: 0,
        updates: 0,
        collection: col,
        screen: screenAtAttach,
      };
      lstBucket.updates += 1;
      byListener.set(listenerName, lstBucket);
      scheduleNotify();
    }

    if (onNextFn) onNextFn(snap);
  };

  const wrappedError = (err: any) => {
    if (onErrorFn) onErrorFn(err);
  };

  const wrappedComplete = () => {
    activeListeners.delete(listenerId);
    detachPerf();
    scheduleNotify();
    if (onCompleteFn) onCompleteFn();
  };

  const rawUnsub = listenOpts
    ? (fbOnSnapshot as any)(target, listenOpts, {
        next: wrappedNext,
        error: wrappedError,
        complete: wrappedComplete,
      })
    : (fbOnSnapshot as any)(target, {
        next: wrappedNext,
        error: wrappedError,
        complete: wrappedComplete,
      });

  return () => {
    activeListeners.delete(listenerId);
    detachPerf();
    scheduleNotify();
    try {
      rawUnsub();
    } catch {}
  };
}) as unknown as typeof fbOnSnapshot;

if (IS_DEV && typeof window !== 'undefined') {
  (window as any).__SAT_FS_METER__ = {
    getSnapshot: getFirestoreMeterSnapshot,
    reset: resetFirestoreMeter,
    enable: () => setFirestoreMeterEnabled(true),
    disable: () => setFirestoreMeterEnabled(false),
    isEnabled: isFirestoreMeterEnabled,
    setScreen: setMeterScreen,
    logTopOffenders: () => console.table(getFirestoreMeterSnapshot().topOffenders),
  };
}
