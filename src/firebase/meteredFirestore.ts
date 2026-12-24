import {
  addDoc as fbAddDoc,
  arrayRemove,
  arrayUnion,
  collection,
  collectionGroup,
  count,
  deleteDoc as fbDeleteDoc,
  deleteField,
  doc,
  documentId,
  getAggregateFromServer as fbGetAggregateFromServer,
  getCountFromServer as fbGetCountFromServer,
  getDoc as fbGetDoc,
  getDocFromCache as fbGetDocFromCache,
  getDocFromServer as fbGetDocFromServer,
  getDocs as fbGetDocs,
  getDocsFromCache as fbGetDocsFromCache,
  getDocsFromServer as fbGetDocsFromServer,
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
  Timestamp,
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
  arrayRemove,
  arrayUnion,
  collection,
  collectionGroup,
  count,
  deleteField,
  doc,
  documentId,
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
  Timestamp,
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
const PERSISTED_QUOTA_WINDOW_KEY = 'sat_fs_quota_window_v1';
const READ_SPIKE_THRESHOLD_PER_MIN = 350;
export const FINANCE_MAX_READS_PER_MIN = 350;
export const GENERAL_SCREEN_MAX_READS_PER_MIN = 450;
export const GLOBAL_MAX_READS_PER_MIN = 600;
export const GLOBAL_MAX_READS_PER_10_MIN = 2200;
const SPIKE_WINDOW_MS = 60 * 1000;
const TEN_MIN_WINDOW_MS = 10 * 60 * 1000;

export const CIRCUIT_BREAKER_WINDOW_MS = 10 * 1000;
export const CIRCUIT_BREAKER_MAX_CALLS = 4; // Trips on 5th identical callsite+collection+op call in 10s (first sign of a loop)
export const CIRCUIT_BREAKER_COLLECTION_BURST_MAX = 8; // Trips on 9th call to the same collection+op in 10s across any callsites
export const CIRCUIT_BREAKER_CALLSITE_READS_LIMIT = 350;
const CIRCUIT_BREAKER_CALLSITE_MIN_CALLS = 4;

export interface ParsedCallSite {
  callSite: string;
  file: string;
  line: string;
  functionName: string;
  callerChain?: string;
}

export interface CircuitBreakerTrip {
  callSite: string;
  file: string;
  line: string;
  functionName: string;
  op: string;
  collection: string;
  screen: string;
  callsIn10s: number;
  blockedAttempts: number;
  trippedAt: number;
}

export class FirestoreCircuitBreakerError extends Error {
  trip: CircuitBreakerTrip;
  constructor(trip: CircuitBreakerTrip) {
    super(
      `[Firestore Circuit Breaker] Stopped "${trip.callSite}" (${trip.functionName} in ${trip.file}:${trip.line}) after ${trip.callsIn10s} calls in 10s (op=${trip.op}, collection=${trip.collection})`
    );
    this.name = 'FirestoreCircuitBreakerError';
    this.trip = trip;
  }
}

export class FirestoreQuotaCapError extends Error {
  screen: string;
  readsLastMinute: number;
  maxPerMinute: number;
  collection: string;
  constructor(screen: string, readsLastMinute: number, collection: string, maxPerMinute = FINANCE_MAX_READS_PER_MIN) {
    const scopeLabel = isFinanceScreenName(screen) ? 'Finance Quota Cap' : 'Read Spike Protection';
    super(
      `[${scopeLabel}] Blocked ${collection} read on "${screen}": ${readsLastMinute}/${maxPerMinute} reads used in the last 60 seconds. Wait up to 60s before retrying.`
    );
    this.name = 'FirestoreQuotaCapError';
    this.screen = screen;
    this.readsLastMinute = readsLastMinute;
    this.maxPerMinute = maxPerMinute;
    this.collection = collection;
  }
}

export function isBreakerOrQuotaStopError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof FirestoreCircuitBreakerError || err instanceof FirestoreQuotaCapError) {
    return true;
  }
  const name = typeof (err as any)?.name === 'string' ? (err as any).name : '';
  return name === 'FirestoreCircuitBreakerError' || name === 'FirestoreQuotaCapError';
}

export interface MeterOffenderEntry {
  key: string;
  callSite: string;
  file: string;
  functionName: string;
  op: string;
  collection: string;
  screen: string;
  listenerName: string;
  reads: number;
  writes: number;
  cacheHits: number;
  calls: number;
  lastAt: number;
}

export interface ActiveListenerInfo {
  id: string;
  listenerName: string;
  callSite: string;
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

export const CANONICAL_ERP_MODULES = [
  'Login',
  'Dashboard',
  'Products',
  'Orders',
  'Invoices',
  'Inventory',
  'Sales',
  'Purchases',
  'Finance',
  'HR',
] as const;

export type CanonicalErpModule = typeof CANONICAL_ERP_MODULES[number];

export interface ModuleReadStats {
  reads: number;
  writes: number;
  cacheHits: number;
  calls: number;
}

export interface FirestoreMeterSnapshot {
  enabled: boolean;
  startedAt: number;
  currentScreen: string;
  totalCalls: number;
  totalReads: number;
  totalWrites: number;
  totalCacheHits: number;
  byCollection: Record<string, { reads: number; writes: number; calls: number; cacheHits: number }>;
  byScreen: Record<string, { reads: number; writes: number; calls: number; cacheHits: number }>;
  byModule: Record<CanonicalErpModule, ModuleReadStats>;
  byListener: Record<string, { reads: number; updates: number; collection: string; screen: string }>;
  topOffenders: MeterOffenderEntry[];
  activeListeners: ActiveListenerInfo[];
  spikeAlerts: ReadSpikeAlert[];
  circuitBreakerTrips: CircuitBreakerTrip[];
}

function detectMeterUrlParam(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('meter') === '1';
  } catch {
    return false;
  }
}

export function isFinanceScreenName(screen: string): boolean {
  return String(screen || '').startsWith('fin_');
}

function readInitialMeterEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (detectMeterUrlParam()) return true;
    const stored = window.localStorage?.getItem(METER_STORAGE_KEY);
    if (stored === 'true') return true;
    return false;
  } catch {
    return false;
  }
}

let meterEnabled: boolean = readInitialMeterEnabled();
const meterUrlForced: boolean = detectMeterUrlParam();
let currentScreen = 'startup';
let pendingListenerLabel: string | null = null;
let startedAt = Date.now();
let totalCalls = 0;
let totalReads = 0;
let totalWrites = 0;
let totalCacheHits = 0;
let listenerSeq = 0;

const byCollection = new Map<
  string,
  { reads: number; writes: number; calls: number; cacheHits: number }
>();
const byScreen = new Map<string, { reads: number; writes: number; calls: number; cacheHits: number }>();
const byModule = new Map<CanonicalErpModule, ModuleReadStats>(
  CANONICAL_ERP_MODULES.map((m) => [m, { reads: 0, writes: 0, cacheHits: 0, calls: 0 }])
);

export function normalizeErpModule(screen: string): CanonicalErpModule {
  const s = String(screen || '').trim().toLowerCase();
  if (!s || s === 'startup' || s === 'login' || s === 'auth' || s === 'splash' || s.includes('login') || s.includes('otp')) {
    return 'Login';
  }
  if (s === 'dashboard' || s === 'overview' || s === 'settings') {
    return 'Dashboard';
  }
  if (s === 'products' || s.startsWith('product') || s === 'categories' || s === 'brands' || s === 'attributes') {
    return 'Products';
  }
  if (s === 'orders' || s.startsWith('order') || s.startsWith('preorder')) {
    return 'Orders';
  }
  if (s === 'invoices' || s.startsWith('invoice') || s === 'receivables' || s === 'due_payments') {
    return 'Invoices';
  }
  if (s === 'stock' || s.startsWith('stock') || s === 'inventory') {
    return 'Inventory';
  }
  if (s === 'fin_sales' || s === 'fin_courier' || s === 'fin_customer_due' || s === 'sales' || s === 'customers') {
    return 'Sales';
  }
  if (s === 'suppliers' || s.startsWith('purchase') || s === 'procurement') {
    return 'Purchases';
  }
  if (s.startsWith('fin_') || s === 'finance') {
    return 'Finance';
  }
  if (s === 'users' || s === 'hr' || s === 'staff' || s.includes('hr')) {
    return 'HR';
  }
  return 'Dashboard';
}

const byListener = new Map<
  string,
  { reads: number; updates: number; collection: string; screen: string }
>();
const offenders = new Map<string, MeterOffenderEntry>();
const activeListeners = new Map<string, ActiveListenerInfo>();
const listenerUnsubById = new Map<string, () => void>();

// 10-second sliding loop circuit breaker per call site + collection burst detector
const callSiteTimestamps = new Map<string, number[]>();
const collectionOpTimestamps = new Map<string, number[]>();
const callSiteReadTimestamps = new Map<string, Array<{ ts: number; count: number }>>();
const trippedCallSites = new Map<string, CircuitBreakerTrip>();

// 60-second & 10-minute sliding read spike detector per screen + global (persisted across reloads)
const screenReadTimestamps = new Map<string, Array<{ ts: number; count: number }>>();
let globalReadTimestamps: Array<{ ts: number; count: number }> = [];
const lastSpikeWarnedAt = new Map<string, number>();
let spikeAlerts: ReadSpikeAlert[] = [];

type PersistedBucket = [number, string, number]; // [bucket10sSec, screen, count]
let quotaWindowSaveTimer: ReturnType<typeof setTimeout> | null = null;

function hydratePersistedQuotaWindow(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const raw = window.localStorage.getItem(PERSISTED_QUOTA_WINDOW_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const now = Date.now();
    const minCutoff = now - SPIKE_WINDOW_MS;
    const tenMinCutoff = now - TEN_MIN_WINDOW_MS;
    for (const item of parsed) {
      if (!Array.isArray(item) || item.length < 3) continue;
      const ts = Number(item[0]) * 1000;
      const scr = String(item[1] || 'unknown');
      const cnt = Number(item[2] || 0);
      if (!Number.isFinite(ts) || !Number.isFinite(cnt) || cnt <= 0 || ts < tenMinCutoff) continue;
      globalReadTimestamps.push({ ts, count: cnt });
      if (ts >= minCutoff) {
        const list = screenReadTimestamps.get(scr) || [];
        list.push({ ts, count: cnt });
        screenReadTimestamps.set(scr, list);
      }
    }
  } catch {}
}

function flushPersistedQuotaWindowNow(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const now = Date.now();
    const tenMinCutoff = now - TEN_MIN_WINDOW_MS;
    const aggregated = new Map<string, PersistedBucket>();
    // Aggregate screen events for last 60s + global events up to 10m into compact 10s buckets
    screenReadTimestamps.forEach((list, scr) => {
      for (const e of list) {
        if (e.ts < now - SPIKE_WINDOW_MS) continue;
        const bSec = Math.floor(e.ts / 10_000) * 10;
        const key = `${bSec}:${scr}`;
        const existing = aggregated.get(key);
        if (existing) existing[2] += e.count;
        else aggregated.set(key, [bSec, scr, e.count]);
      }
    });
    for (const e of globalReadTimestamps) {
      if (e.ts < tenMinCutoff || e.ts >= now - SPIKE_WINDOW_MS) continue;
      const bSec = Math.floor(e.ts / 10_000) * 10;
      const key = `${bSec}:_g`;
      const existing = aggregated.get(key);
      if (existing) existing[2] += e.count;
      else aggregated.set(key, [bSec, '_g', e.count]);
    }
    const payload = Array.from(aggregated.values()).slice(-120);
    window.localStorage.setItem(PERSISTED_QUOTA_WINDOW_KEY, JSON.stringify(payload));
  } catch {}
}

function schedulePersistedQuotaWindowSave(): void {
  if (typeof window === 'undefined') return;
  if (quotaWindowSaveTimer) return;
  quotaWindowSaveTimer = setTimeout(() => {
    quotaWindowSaveTimer = null;
    flushPersistedQuotaWindowNow();
  }, 400);
}

hydratePersistedQuotaWindow();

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

function cleanFilePath(rawLocation: string): { file: string; line: string } {
  const withoutQuery = (rawLocation || '').replace(/\?[^\s:)]+/g, '').trim();
  const srcMatch = /(?:^|\/)(src\/[^:)]+|scripts\/[^:)]+):(\d+)/.exec(withoutQuery);
  if (srcMatch) {
    return { file: srcMatch[1], line: srcMatch[2] };
  }
  const genericMatch = /([^/\\():]+\.[a-zA-Z0-9]+):(\d+)/.exec(withoutQuery);
  if (genericMatch) {
    return { file: genericMatch[1], line: genericMatch[2] };
  }
  return { file: withoutQuery || 'unknown', line: '0' };
}

const TRANSPARENT_WRAPPER_NAMES = new Set([
  'getDocsCacheFirstWhenSynced',
  'dedupeDbRead',
  'dedupeFinRead',
  'captureCallSite',
  'checkCircuitBreaker',
  'recordOp',
]);

function parseRawStackFrame(lineText: string): { file: string; line: string; functionName: string } | null {
  const v8Named = /^at\s+(?:async\s+)?([^\s(]+)\s+\((.+)\)$/.exec(lineText);
  if (v8Named) {
    const fnName = v8Named[1].replace(/^Object\./, '');
    const loc = cleanFilePath(v8Named[2]);
    return { file: loc.file, line: loc.line, functionName: fnName };
  }
  const v8Anon = /^at\s+(?:async\s+)?(.+)$/.exec(lineText);
  if (v8Anon) {
    const loc = cleanFilePath(v8Anon[1]);
    return { file: loc.file, line: loc.line, functionName: 'anonymous' };
  }
  const ffMatch = /^([^@]*)@(.+)$/.exec(lineText);
  if (ffMatch) {
    const fnName = ffMatch[1] || 'anonymous';
    const loc = cleanFilePath(ffMatch[2]);
    return { file: loc.file, line: loc.line, functionName: fnName };
  }
  return null;
}

export function captureCallSite(): ParsedCallSite {
  try {
    const stack = new Error().stack || '';
    const lines = stack.split('\n').slice(1);
    const frames: Array<{ file: string; line: string; functionName: string }> = [];

    for (const rawLine of lines) {
      const lineText = rawLine.trim();
      if (!lineText) continue;
      if (
        lineText.includes('meteredFirestore') ||
        lineText.includes('captureCallSite') ||
        lineText.includes('checkCircuitBreaker') ||
        lineText.includes('recordOp') ||
        lineText.includes('node_modules') ||
        lineText.startsWith('node:')
      ) {
        continue;
      }
      const parsed = parseRawStackFrame(lineText);
      if (!parsed) continue;
      frames.push(parsed);
      if (frames.length >= 6) break;
    }

    if (frames.length > 0) {
      const nonWrapperFrames = frames.filter((f) => {
        const shortName = f.functionName.split('.').pop() || f.functionName;
        return !TRANSPARENT_WRAPPER_NAMES.has(shortName);
      });
      const primary = nonWrapperFrames[0] || frames[0];
      const caller = nonWrapperFrames.find(
        (f, idx) => idx > 0 && (f.file !== primary.file || f.functionName !== primary.functionName)
      );
      const baseLabel = `${primary.file}:${primary.line} (${primary.functionName})`;
      const callerLabel = caller ? `${caller.file}:${caller.line} (${caller.functionName})` : undefined;
      const callSite = callerLabel ? `${baseLabel} <- ${callerLabel}` : baseLabel;
      return {
        callSite,
        file: primary.file,
        line: primary.line,
        functionName: primary.functionName,
        ...(callerLabel ? { callerChain: callerLabel } : {}),
      };
    }
  } catch {}
  return {
    callSite: 'unknown:0 (unknown)',
    file: 'unknown',
    line: '0',
    functionName: 'unknown',
  };
}

function haltListenersForCallSite(callSite: string): void {
  activeListeners.forEach((info, id) => {
    if (info.callSite === callSite) {
      const unsub = listenerUnsubById.get(id);
      if (unsub) {
        try {
          unsub();
        } catch {}
      }
    }
  });
}

let maintenanceExemptionActive = false;
let maintenanceExemptionLabel = '';

export async function runWithMaintenanceExemption<T>(
  label: string,
  fn: () => Promise<T>
): Promise<T> {
  const prevActive = maintenanceExemptionActive;
  const prevLabel = maintenanceExemptionLabel;
  maintenanceExemptionActive = true;
  maintenanceExemptionLabel = label || 'maintenance';
  try {
    return await fn();
  } finally {
    maintenanceExemptionActive = prevActive;
    maintenanceExemptionLabel = prevLabel;
  }
}

export function isMaintenanceExemptionActive(): boolean {
  return maintenanceExemptionActive;
}

function checkCircuitBreaker(
  site: ParsedCallSite,
  op: string,
  collectionName: string,
  screenName: string
): void {
  if (maintenanceExemptionActive) return;
  const breakerKey = `${site.callSite}::${collectionName}::${op}`;
  const existingTrip = trippedCallSites.get(breakerKey) || trippedCallSites.get(site.callSite);
  if (existingTrip) {
    existingTrip.blockedAttempts += 1;
    scheduleNotify();
    throw new FirestoreCircuitBreakerError(existingTrip);
  }

  const now = Date.now();
  const cutoff = now - CIRCUIT_BREAKER_WINDOW_MS;

  const timestamps = callSiteTimestamps.get(breakerKey) || [];
  timestamps.push(now);
  while (timestamps.length > 0 && timestamps[0] < cutoff) {
    timestamps.shift();
  }
  callSiteTimestamps.set(breakerKey, timestamps);

  const colOpKey = `${collectionName}::${op}`;
  const colTimestamps = collectionOpTimestamps.get(colOpKey) || [];
  colTimestamps.push(now);
  while (colTimestamps.length > 0 && colTimestamps[0] < cutoff) {
    colTimestamps.shift();
  }
  collectionOpTimestamps.set(colOpKey, colTimestamps);

  const callSiteLoopExceeded = timestamps.length > CIRCUIT_BREAKER_MAX_CALLS;
  const collectionBurstExceeded = colTimestamps.length > CIRCUIT_BREAKER_COLLECTION_BURST_MAX;

  if (callSiteLoopExceeded || collectionBurstExceeded) {
    const observedCount = callSiteLoopExceeded ? timestamps.length : colTimestamps.length;
    const limitUsed = callSiteLoopExceeded
      ? CIRCUIT_BREAKER_MAX_CALLS
      : CIRCUIT_BREAKER_COLLECTION_BURST_MAX;
    const trip: CircuitBreakerTrip = {
      callSite: site.callSite,
      file: site.file,
      line: site.line,
      functionName: site.functionName,
      op,
      collection: collectionName,
      screen: screenName,
      callsIn10s: observedCount,
      blockedAttempts: 1,
      trippedAt: now,
    };
    trippedCallSites.set(breakerKey, trip);
    console.error(
      `[SAT FIRESTORE CIRCUIT BREAKER TRIPPED] File: "${site.file}" (line ${site.line}) | Function: "${site.functionName}"${site.callerChain ? ` | Caller: "${site.callerChain}"` : ''} | Op: ${op} | Collection: "${collectionName}" | Screen: "${screenName}" | Calls in 10s: ${observedCount} (> ${limitUsed}). Stopping this call site to protect Firebase Spark quota.`
    );
    haltListenersForCallSite(site.callSite);
    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('sat-firestore-circuit-breaker', { detail: trip }));
      } catch {}
    }
    scheduleNotify();
    throw new FirestoreCircuitBreakerError(trip);
  }
}

function normalizeCollectionPath(rawPath: string): string {
  const clean = (rawPath || '').replace(/^\/+/, '').trim();
  if (!clean) return 'unknown';
  const parts = clean.split('/').filter(Boolean);
  if (parts.length <= 2) return parts[0];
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

function getGlobalWindowReads(now = Date.now()): number {
  const cutoff10m = now - TEN_MIN_WINDOW_MS;
  while (globalReadTimestamps.length > 0 && globalReadTimestamps[0].ts < cutoff10m) {
    globalReadTimestamps.shift();
  }
  const cutoff1m = now - SPIKE_WINDOW_MS;
  let sum1m = 0;
  for (const item of globalReadTimestamps) {
    if (item.ts >= cutoff1m) sum1m += item.count;
  }
  return sum1m;
}

export function getGlobalReadsLast10Minutes(now = Date.now()): number {
  const cutoff10m = now - TEN_MIN_WINDOW_MS;
  while (globalReadTimestamps.length > 0 && globalReadTimestamps[0].ts < cutoff10m) {
    globalReadTimestamps.shift();
  }
  return globalReadTimestamps.reduce((acc, item) => acc + item.count, 0);
}

function getWindowReadsForScreen(screen: string, now = Date.now()): number {
  const list = screenReadTimestamps.get(screen);
  if (!list || list.length === 0) return 0;
  const cutoff = now - SPIKE_WINDOW_MS;
  while (list.length > 0 && list[0].ts < cutoff) {
    list.shift();
  }
  return list.reduce((acc, item) => acc + item.count, 0);
}

export function getScreenReadsLastMinute(screen?: string): number {
  const target = screen || currentScreen;
  return getWindowReadsForScreen(target, Date.now());
}

export function resetFinanceQuotaCap(screen?: string): void {
  if (screen) {
    screenReadTimestamps.delete(screen);
    lastSpikeWarnedAt.delete(screen);
  } else {
    Array.from(screenReadTimestamps.keys()).forEach((k) => {
      if (isFinanceScreenName(k)) {
        screenReadTimestamps.delete(k);
        lastSpikeWarnedAt.delete(k);
      }
    });
  }
  flushPersistedQuotaWindowNow();
  scheduleNotify();
}

function emitSpikeAlert(screen: string, readsLastMinute: number, collectionName: string, now: number): void {
  const lastWarn = lastSpikeWarnedAt.get(screen) || 0;
  if (now - lastWarn > 5 * 1000) {
    lastSpikeWarnedAt.set(screen, now);
    const alert: ReadSpikeAlert = {
      id: `${screen}_${now}`,
      screen,
      readsLastMinute,
      at: now,
      collection: collectionName,
    };
    spikeAlerts = [alert, ...spikeAlerts].slice(0, 10);
    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('sat-firestore-read-spike', { detail: alert }));
      } catch {}
    }
    scheduleNotify();
  }
}

function checkFinanceQuotaCap(screen: string, collectionName: string): void {
  if (maintenanceExemptionActive) return;
  const now = Date.now();
  const globalLast10m = getGlobalReadsLast10Minutes(now);
  if (globalLast10m >= GLOBAL_MAX_READS_PER_10_MIN) {
    emitSpikeAlert(screen, globalLast10m, collectionName, now);
    throw new FirestoreQuotaCapError(screen, globalLast10m, collectionName, GLOBAL_MAX_READS_PER_10_MIN);
  }

  const globalLastMinute = getGlobalWindowReads(now);
  if (globalLastMinute >= GLOBAL_MAX_READS_PER_MIN) {
    emitSpikeAlert(screen, globalLastMinute, collectionName, now);
    throw new FirestoreQuotaCapError(screen, globalLastMinute, collectionName, GLOBAL_MAX_READS_PER_MIN);
  }

  const maxForScreen = isFinanceScreenName(screen)
    ? FINANCE_MAX_READS_PER_MIN
    : GENERAL_SCREEN_MAX_READS_PER_MIN;
  const sumLastMinute = getWindowReadsForScreen(screen, now);
  if (sumLastMinute >= maxForScreen) {
    emitSpikeAlert(screen, sumLastMinute, collectionName, now);
    throw new FirestoreQuotaCapError(screen, sumLastMinute, collectionName, maxForScreen);
  }
}

function recordCallSiteReads(
  site: ParsedCallSite,
  op: string,
  collectionName: string,
  screenName: string,
  reads: number
): void {
  if (reads <= 0 || trippedCallSites.has(site.callSite)) return;
  const now = Date.now();
  const list = callSiteReadTimestamps.get(site.callSite) || [];
  list.push({ ts: now, count: reads });
  const cutoff = now - CIRCUIT_BREAKER_WINDOW_MS;
  while (list.length > 0 && list[0].ts < cutoff) {
    list.shift();
  }
  callSiteReadTimestamps.set(site.callSite, list);

  if (list.length >= CIRCUIT_BREAKER_CALLSITE_MIN_CALLS) {
    const sumReads10s = list.reduce((acc, item) => acc + item.count, 0);
    if (sumReads10s >= CIRCUIT_BREAKER_CALLSITE_READS_LIMIT) {
      const trip: CircuitBreakerTrip = {
        callSite: site.callSite,
        file: site.file,
        line: site.line,
        functionName: site.functionName,
        op,
        collection: collectionName,
        screen: screenName,
        callsIn10s: list.length,
        blockedAttempts: 1,
        trippedAt: now,
      };
      trippedCallSites.set(site.callSite, trip);
      console.error(
        `[SAT FIRESTORE VOLUME BREAKER TRIPPED] File: "${site.file}" (line ${site.line}) | Function: "${site.functionName}" | Op: ${op} | Collection: "${collectionName}" | Screen: "${screenName}" | ${sumReads10s} doc reads across ${list.length} calls in 10s.`
      );
      haltListenersForCallSite(site.callSite);
      if (typeof window !== 'undefined') {
        try {
          window.dispatchEvent(new CustomEvent('sat-firestore-circuit-breaker', { detail: trip }));
        } catch {}
      }
      scheduleNotify();
    }
  }
}

function recordSpikeCheck(screen: string, collectionName: string, count: number): void {
  if (count <= 0) return;
  const now = Date.now();
  const cutoff10m = now - TEN_MIN_WINDOW_MS;
  const cutoff1m = now - SPIKE_WINDOW_MS;

  globalReadTimestamps.push({ ts: now, count });
  while (globalReadTimestamps.length > 0 && globalReadTimestamps[0].ts < cutoff10m) {
    globalReadTimestamps.shift();
  }

  const list = screenReadTimestamps.get(screen) || [];
  list.push({ ts: now, count });
  while (list.length > 0 && list[0].ts < cutoff1m) {
    list.shift();
  }
  screenReadTimestamps.set(screen, list);
  if (count >= 10) {
    flushPersistedQuotaWindowNow();
  } else {
    schedulePersistedQuotaWindowSave();
  }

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
        `[SAT FIRESTORE QUOTA GUARD] Screen "${screen}" triggered ${sumLastMinute} reads in the last 60s (last collection: ${collectionName}).`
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
  callSite?: ParsedCallSite;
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
  const site = params.callSite || {
    callSite: 'unknown:0 (unknown)',
    file: 'unknown',
    line: '0',
    functionName: 'unknown',
  };

  if (reads > 0) {
    recordSpikeCheck(screen, params.collection, reads);
    recordCallSiteReads(site, params.op, params.collection, screen, reads);
    perfTrackRead(reads, `${params.op}:${params.collection}`);
  }
  if (writes > 0) {
    perfTrackWrite(writes, `${params.op}:${params.collection}`);
  }

  const canonicalMod = normalizeErpModule(screen);
  const modBucket = byModule.get(canonicalMod) || { reads: 0, writes: 0, cacheHits: 0, calls: 0 };
  modBucket.reads += reads;
  modBucket.writes += writes;
  modBucket.cacheHits += cacheHits;
  modBucket.calls += 1;
  byModule.set(canonicalMod, modBucket);

  const effectiveMeterActive = meterEnabled || meterUrlForced || isFinanceScreenName(screen);
  if (!effectiveMeterActive) return;

  totalCalls += 1;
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

  const scrBucket = byScreen.get(screen) || { reads: 0, writes: 0, calls: 0, cacheHits: 0 };
  scrBucket.reads += reads;
  scrBucket.writes += writes;
  scrBucket.calls += 1;
  scrBucket.cacheHits += cacheHits;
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

  const offKey = `${site.callSite}::${params.collection}::${params.op}`;
  const existing = offenders.get(offKey) || {
    key: offKey,
    callSite: site.callSite,
    file: site.file,
    functionName: site.functionName,
    op: params.op,
    collection: params.collection,
    screen,
    listenerName,
    reads: 0,
    writes: 0,
    cacheHits: 0,
    calls: 0,
    lastAt: Date.now(),
  };
  existing.reads += reads;
  existing.writes += writes;
  existing.cacheHits += cacheHits;
  existing.calls += 1;
  existing.lastAt = Date.now();
  offenders.set(offKey, existing);

  scheduleNotify();
}

export function setMeterScreen(screen: string): void {
  currentScreen = screen || 'unknown';
  if (isFinanceScreenName(currentScreen) && !meterEnabled) {
    // Auto-record Finance screens in memory even in PROD so the live Finance read meter always stays accurate
    meterEnabled = true;
  }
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
  return meterEnabled || meterUrlForced;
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
  totalCalls = 0;
  totalReads = 0;
  totalWrites = 0;
  totalCacheHits = 0;
  byCollection.clear();
  byScreen.clear();
  CANONICAL_ERP_MODULES.forEach((m) => {
    byModule.set(m, { reads: 0, writes: 0, cacheHits: 0, calls: 0 });
  });
  byListener.clear();
  offenders.clear();
  spikeAlerts = [];
  screenReadTimestamps.clear();
  globalReadTimestamps = [];
  lastSpikeWarnedAt.clear();
  try {
    window.localStorage?.removeItem(PERSISTED_QUOTA_WINDOW_KEY);
  } catch {}
  scheduleNotify();
}

export function getCircuitBreakerTrips(): CircuitBreakerTrip[] {
  return Array.from(trippedCallSites.values()).sort((a, b) => b.trippedAt - a.trippedAt);
}

export interface MeteredFirestoreMockHandlers {
  getDocs?: (q: any) => Promise<any>;
  getDocsFromCache?: (q: any) => Promise<any>;
  getDocsFromServer?: (q: any) => Promise<any>;
  getDoc?: (ref: any) => Promise<any>;
  getDocFromCache?: (ref: any) => Promise<any>;
  getCountFromServer?: (q: any) => Promise<any>;
  addDoc?: (ref: any, data: any) => Promise<any>;
  setDoc?: (ref: any, data: any, options?: any) => Promise<any>;
  updateDoc?: (ref: any, ...rest: any[]) => Promise<any>;
  deleteDoc?: (ref: any) => Promise<any>;
  writeBatch?: (firestore: any) => any;
  runTransaction?: (
    firestore: any,
    updateFunction: (tx: Transaction) => Promise<any>,
    options?: TransactionOptions
  ) => Promise<any>;
}

let mockHandlers: MeteredFirestoreMockHandlers | null = null;

export function setMeteredFirestoreMockHandlers(handlers: MeteredFirestoreMockHandlers | null): void {
  mockHandlers = handlers;
}

export function resetCircuitBreaker(callSite?: string): void {
  if (callSite) {
    trippedCallSites.forEach((trip, key) => {
      if (key === callSite || trip.callSite === callSite) {
        trippedCallSites.delete(key);
        callSiteTimestamps.delete(key);
        collectionOpTimestamps.delete(`${trip.collection}::${trip.op}`);
      }
    });
    callSiteReadTimestamps.delete(callSite);
    scheduleNotify();
  } else {
    trippedCallSites.clear();
    callSiteTimestamps.clear();
    collectionOpTimestamps.clear();
    callSiteReadTimestamps.clear();
    resetFirestoreMeter();
  }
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

export function getModuleReadReport(): Record<CanonicalErpModule, ModuleReadStats> {
  const report = {} as Record<CanonicalErpModule, ModuleReadStats>;
  CANONICAL_ERP_MODULES.forEach((m) => {
    const entry = byModule.get(m);
    report[m] = entry
      ? { ...entry }
      : { reads: 0, writes: 0, cacheHits: 0, calls: 0 };
  });
  return report;
}

export function getFirestoreMeterSnapshot(): FirestoreMeterSnapshot {
  const topOffenders = Array.from(offenders.values())
    .sort((a, b) => b.reads + b.writes * 2 + b.calls - (a.reads + a.writes * 2 + a.calls))
    .slice(0, 10);

  return {
    enabled: meterEnabled,
    startedAt,
    currentScreen,
    totalCalls,
    totalReads,
    totalWrites,
    totalCacheHits,
    byCollection: Object.fromEntries(byCollection.entries()),
    byScreen: Object.fromEntries(byScreen.entries()),
    byModule: getModuleReadReport(),
    byListener: Object.fromEntries(byListener.entries()),
    topOffenders,
    activeListeners: Array.from(activeListeners.values()),
    spikeAlerts: [...spikeAlerts],
    circuitBreakerTrips: getCircuitBreakerTrips(),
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
  const site = captureCallSite();
  const col = extractFirestoreCollection(reference);
  const screenAtCall = currentScreen;
  const label = pendingListenerLabel;
  checkCircuitBreaker(site, 'getDoc', col, screenAtCall);
  checkFinanceQuotaCap(screenAtCall, col);
  const snap = mockHandlers?.getDoc ? await mockHandlers.getDoc(reference) : await fbGetDoc(reference);
  recordOp({
    op: 'getDoc',
    collection: col,
    callSite: site,
    reads: snap?.metadata?.fromCache ? 0 : 1,
    cacheHits: snap?.metadata?.fromCache ? 1 : 0,
    listenerName: label || undefined,
    screenOverride: screenAtCall,
  });
  return snap;
}) as unknown as typeof fbGetDoc;

export const getDocFromServer = (async (reference: any) => {
  const site = captureCallSite();
  const col = extractFirestoreCollection(reference);
  const screenAtCall = currentScreen;
  checkCircuitBreaker(site, 'getDocFromServer', col, screenAtCall);
  checkFinanceQuotaCap(screenAtCall, col);
  const snap = await fbGetDocFromServer(reference);
  recordOp({
    op: 'getDocFromServer',
    collection: col,
    callSite: site,
    reads: 1,
    screenOverride: screenAtCall,
  });
  return snap;
}) as unknown as typeof fbGetDocFromServer;

export const getDocFromCache = (async (reference: any) => {
  const site = captureCallSite();
  const col = extractFirestoreCollection(reference);
  const screenAtCall = currentScreen;
  checkCircuitBreaker(site, 'getDocFromCache', col, screenAtCall);
  const snap = mockHandlers?.getDocFromCache
    ? await mockHandlers.getDocFromCache(reference)
    : await fbGetDocFromCache(reference);
  recordOp({
    op: 'getDocFromCache',
    collection: col,
    callSite: site,
    reads: 0,
    cacheHits: 1,
    screenOverride: screenAtCall,
  });
  return snap;
}) as unknown as typeof fbGetDocFromCache;

export const getDocs = (async (q: any) => {
  const site = captureCallSite();
  const col = extractFirestoreCollection(q);
  const screenAtCall = currentScreen;
  const label = pendingListenerLabel;
  checkCircuitBreaker(site, 'getDocs', col, screenAtCall);
  checkFinanceQuotaCap(screenAtCall, col);
  const snap = mockHandlers?.getDocs ? await mockHandlers.getDocs(q) : await fbGetDocs(q);
  const fromCache = Boolean(snap?.metadata?.fromCache);
  const docsRead = fromCache ? 0 : Math.max(1, Number(snap?.size || 0));
  recordOp({
    op: 'getDocs',
    collection: col,
    callSite: site,
    reads: docsRead,
    cacheHits: fromCache ? Math.max(1, Number(snap?.size || 0)) : 0,
    listenerName: label || undefined,
    screenOverride: screenAtCall,
  });
  return snap;
}) as unknown as typeof fbGetDocs;

export const getDocsFromCache = (async (q: any) => {
  const site = captureCallSite();
  const col = extractFirestoreCollection(q);
  const screenAtCall = currentScreen;
  checkCircuitBreaker(site, 'getDocsFromCache', col, screenAtCall);
  const snap = mockHandlers?.getDocsFromCache
    ? await mockHandlers.getDocsFromCache(q)
    : await fbGetDocsFromCache(q);
  recordOp({
    op: 'getDocsFromCache',
    collection: col,
    callSite: site,
    reads: 0,
    cacheHits: Math.max(1, Number(snap?.size || 0)),
    screenOverride: screenAtCall,
  });
  return snap;
}) as unknown as typeof fbGetDocsFromCache;

export const getDocsFromServer = (async (q: any) => {
  const site = captureCallSite();
  const col = extractFirestoreCollection(q);
  const screenAtCall = currentScreen;
  checkCircuitBreaker(site, 'getDocsFromServer', col, screenAtCall);
  checkFinanceQuotaCap(screenAtCall, col);
  const snap = mockHandlers?.getDocsFromServer
    ? await mockHandlers.getDocsFromServer(q)
    : mockHandlers?.getDocs
    ? await mockHandlers.getDocs(q)
    : await fbGetDocsFromServer(q);
  const docsRead = Math.max(1, Number(snap?.size || 0));
  recordOp({
    op: 'getDocsFromServer',
    collection: col,
    callSite: site,
    reads: docsRead,
    screenOverride: screenAtCall,
  });
  return snap;
}) as unknown as typeof fbGetDocsFromServer;

export const getCountFromServer = (async (q: any) => {
  const site = captureCallSite();
  const col = extractFirestoreCollection(q);
  const screenAtCall = currentScreen;
  checkCircuitBreaker(site, 'getCountFromServer', col, screenAtCall);
  checkFinanceQuotaCap(screenAtCall, col);
  const res = mockHandlers?.getCountFromServer
    ? await mockHandlers.getCountFromServer(q)
    : await fbGetCountFromServer(q);
  recordOp({
    op: 'getCountFromServer',
    collection: col,
    callSite: site,
    reads: 1,
    screenOverride: screenAtCall,
  });
  return res;
}) as unknown as typeof fbGetCountFromServer;

export const getAggregateFromServer = (async (q: any, aggregateSpec: any) => {
  const site = captureCallSite();
  const col = extractFirestoreCollection(q);
  const screenAtCall = currentScreen;
  checkCircuitBreaker(site, 'getAggregateFromServer', col, screenAtCall);
  checkFinanceQuotaCap(screenAtCall, col);
  const res = await fbGetAggregateFromServer(q, aggregateSpec);
  recordOp({
    op: 'getAggregateFromServer',
    collection: col,
    callSite: site,
    reads: 1,
    screenOverride: screenAtCall,
  });
  return res;
}) as unknown as typeof fbGetAggregateFromServer;

const DATA_URL_WRITE_PATTERN = /^\s*data:(?:image\/|[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,)/i;

export function findDataUrlFieldPath(
  value: unknown,
  path: string = 'root',
  depth: number = 0
): string | null {
  if (depth > 20 || value === null || value === undefined) return null;
  if (typeof value === 'string') {
    if (DATA_URL_WRITE_PATTERN.test(value)) {
      return path;
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const match = findDataUrlFieldPath(value[i], `${path}[${i}]`, depth + 1);
      if (match) return match;
    }
    return null;
  }
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      return null;
    }
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const match = findDataUrlFieldPath(v, path === 'root' ? k : `${path}.${k}`, depth + 1);
      if (match) return match;
    }
  }
  return null;
}

export function assertNoDataUrlsInFirestorePayload(value: unknown, colName: string): void {
  const matchPath = findDataUrlFieldPath(value);
  if (matchPath) {
    throw new Error(
      `Blocked base64/data URL write to Firestore "${colName}" at "${matchPath}". Upload media to Cloudinary or Firebase Storage and save the HTTPS URL only.`
    );
  }
}

export const setDoc = (async (reference: any, data: any, options?: any) => {
  const site = captureCallSite();
  const col = extractFirestoreCollection(reference);
  const screenAtCall = currentScreen;
  assertNoDataUrlsInFirestorePayload(data, col);
  checkCircuitBreaker(site, 'setDoc', col, screenAtCall);
  const res = mockHandlers?.setDoc
    ? options !== undefined
      ? await mockHandlers.setDoc(reference, data, options)
      : await mockHandlers.setDoc(reference, data)
    : options !== undefined
      ? await fbSetDoc(reference, data, options)
      : await fbSetDoc(reference, data);
  recordOp({
    op: 'setDoc',
    collection: col,
    callSite: site,
    writes: 1,
    screenOverride: screenAtCall,
  });
  return res;
}) as unknown as typeof fbSetDoc;

export const updateDoc = (async (reference: any, ...rest: any[]) => {
  const site = captureCallSite();
  const col = extractFirestoreCollection(reference);
  const screenAtCall = currentScreen;
  assertNoDataUrlsInFirestorePayload(rest, col);
  checkCircuitBreaker(site, 'updateDoc', col, screenAtCall);
  const res = mockHandlers?.updateDoc
    ? await mockHandlers.updateDoc(reference, ...rest)
    : await (fbUpdateDoc as any)(reference, ...rest);
  recordOp({
    op: 'updateDoc',
    collection: col,
    callSite: site,
    writes: 1,
    screenOverride: screenAtCall,
  });
  return res;
}) as unknown as typeof fbUpdateDoc;

export const addDoc = (async (reference: any, data: any) => {
  const site = captureCallSite();
  const col = extractFirestoreCollection(reference);
  const screenAtCall = currentScreen;
  assertNoDataUrlsInFirestorePayload(data, col);
  checkCircuitBreaker(site, 'addDoc', col, screenAtCall);
  const res = mockHandlers?.addDoc
    ? await mockHandlers.addDoc(reference, data)
    : await fbAddDoc(reference, data);
  recordOp({
    op: 'addDoc',
    collection: col,
    callSite: site,
    writes: 1,
    screenOverride: screenAtCall,
  });
  return res;
}) as unknown as typeof fbAddDoc;

export const deleteDoc = (async (reference: any) => {
  const site = captureCallSite();
  const col = extractFirestoreCollection(reference);
  const screenAtCall = currentScreen;
  checkCircuitBreaker(site, 'deleteDoc', col, screenAtCall);
  const res = mockHandlers?.deleteDoc
    ? await mockHandlers.deleteDoc(reference)
    : await fbDeleteDoc(reference);
  recordOp({
    op: 'deleteDoc',
    collection: col,
    callSite: site,
    writes: 1,
    screenOverride: screenAtCall,
  });
  return res;
}) as unknown as typeof fbDeleteDoc;

export const writeBatch = ((firestore: any) => {
  if (mockHandlers?.writeBatch) {
    return mockHandlers.writeBatch(firestore);
  }
  const batch = fbWriteBatch(firestore);
  const queuedOps: Array<{ op: string; collection: string }> = [];
  const screenAtCreate = currentScreen;
  const createSite = captureCallSite();

  const wrapped: WriteBatch = {
    set(ref: any, data: any, options?: any) {
      const col = extractFirestoreCollection(ref);
      assertNoDataUrlsInFirestorePayload(data, col);
      queuedOps.push({ op: 'batch.set', collection: col });
      if (options !== undefined) {
        (batch.set as any)(ref, data, options);
      } else {
        (batch.set as any)(ref, data);
      }
      return wrapped;
    },
    update(ref: any, data: any, ...more: any[]) {
      const col = extractFirestoreCollection(ref);
      assertNoDataUrlsInFirestorePayload(data, col);
      assertNoDataUrlsInFirestorePayload(more, col);
      queuedOps.push({ op: 'batch.update', collection: col });
      (batch.update as any)(ref, data, ...more);
      return wrapped;
    },
    delete(ref: any) {
      queuedOps.push({ op: 'batch.delete', collection: extractFirestoreCollection(ref) });
      batch.delete(ref);
      return wrapped;
    },
    async commit() {
      const commitSite = captureCallSite();
      const firstCol = queuedOps[0]?.collection || 'batch';
      checkCircuitBreaker(
        createSite.file !== 'unknown' ? createSite : commitSite,
        'writeBatch',
        firstCol,
        screenAtCreate
      );
      await batch.commit();
      for (const item of queuedOps) {
        recordOp({
          op: item.op,
          collection: item.collection,
          callSite: createSite.file !== 'unknown' ? createSite : commitSite,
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
  const site = captureCallSite();
  const screenAtStart = currentScreen;
  checkCircuitBreaker(site, 'runTransaction', 'transaction', screenAtStart);
  let txWrites: Array<{ op: string; collection: string }> = [];

  const result = mockHandlers?.runTransaction
    ? await mockHandlers.runTransaction(
        firestore,
        async (tx) => {
          txWrites = [];
          const wrappedTx: Transaction = {
            get: (async (ref: any) => {
              const col = extractFirestoreCollection(ref);
              checkFinanceQuotaCap(screenAtStart, col);
              const snap = await tx.get(ref);
              recordOp({
                op: 'tx.get',
                collection: col,
                callSite: site,
                reads: 1,
                screenOverride: screenAtStart,
              });
              return snap;
            }) as Transaction['get'],
            set(ref: any, data: any, opts?: any) {
              const col = extractFirestoreCollection(ref);
              assertNoDataUrlsInFirestorePayload(data, col);
              txWrites.push({ op: 'tx.set', collection: col });
              if (opts !== undefined) {
                (tx.set as any)(ref, data, opts);
              } else {
                (tx.set as any)(ref, data);
              }
              return wrappedTx;
            },
            update(ref: any, data: any, ...more: any[]) {
              const col = extractFirestoreCollection(ref);
              assertNoDataUrlsInFirestorePayload(data, col);
              assertNoDataUrlsInFirestorePayload(more, col);
              txWrites.push({ op: 'tx.update', collection: col });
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
      )
    : await fbRunTransaction(
        firestore,
        async (tx) => {
          txWrites = [];
          const wrappedTx: Transaction = {
            get: (async (ref: any) => {
              const col = extractFirestoreCollection(ref);
              checkFinanceQuotaCap(screenAtStart, col);
              const snap = await tx.get(ref);
              recordOp({
                op: 'tx.get',
                collection: col,
                callSite: site,
                reads: 1,
                screenOverride: screenAtStart,
              });
              return snap;
            }) as Transaction['get'],
            set(ref: any, data: any, opts?: any) {
              const col = extractFirestoreCollection(ref);
              assertNoDataUrlsInFirestorePayload(data, col);
              txWrites.push({ op: 'tx.set', collection: col });
              if (opts !== undefined) {
                (tx.set as any)(ref, data, opts);
              } else {
                (tx.set as any)(ref, data);
              }
              return wrappedTx;
            },
            update(ref: any, data: any, ...more: any[]) {
              const col = extractFirestoreCollection(ref);
              assertNoDataUrlsInFirestorePayload(data, col);
              assertNoDataUrlsInFirestorePayload(more, col);
              txWrites.push({ op: 'tx.update', collection: col });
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
      callSite: site,
      writes: 1,
      screenOverride: screenAtStart,
    });
  }
  return result;
}) as unknown as typeof fbRunTransaction;

export const onSnapshot = ((...args: any[]) => {
  const site = captureCallSite();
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

  try {
    checkCircuitBreaker(site, 'onSnapshot', col, screenAtAttach);
  } catch (err) {
    if (onErrorFn) {
      try {
        onErrorFn(err);
      } catch {}
    }
    return () => {};
  }

  let initialHandled = false;
  let lastDocHash: string | null = null;
  let unsubscribed = false;

  const info: ActiveListenerInfo = {
    id: listenerId,
    listenerName,
    callSite: site.callSite,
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

  const cleanupListener = () => {
    if (unsubscribed) return;
    unsubscribed = true;
    activeListeners.delete(listenerId);
    listenerUnsubById.delete(listenerId);
    detachPerf();
    scheduleNotify();
  };

  const wrappedNext = (snap: any) => {
    if (unsubscribed) return;
    try {
      checkCircuitBreaker(site, 'onSnapshot.next', col, screenAtAttach);
    } catch (err) {
      if (onErrorFn) {
        try {
          onErrorFn(err);
        } catch {}
      }
      return;
    }

    let deltaReads = 0;
    const isQuerySnap = snap && typeof snap.docChanges === 'function';
    const fromCache = Boolean(snap?.metadata?.fromCache);

    if (!initialHandled) {
      initialHandled = true;
      if (isQuerySnap) {
        deltaReads = fromCache ? 0 : Math.max(1, Number(snap.size || 0));
      } else {
        deltaReads = fromCache ? 0 : 1;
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
        callSite: site,
        reads: deltaReads,
        listenerName,
        screenOverride: screenAtAttach,
      });
    } else {
      info.updates += 1;
      recordOp({
        op: 'onSnapshot',
        collection: col,
        callSite: site,
        reads: 0,
        cacheHits: fromCache ? 1 : 0,
        listenerName,
        screenOverride: screenAtAttach,
      });
    }

    if (onNextFn) onNextFn(snap);
  };

  const wrappedError = (err: any) => {
    if (onErrorFn) onErrorFn(err);
  };

  const wrappedComplete = () => {
    cleanupListener();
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

  const fullUnsub = () => {
    cleanupListener();
    try {
      rawUnsub();
    } catch {}
  };

  listenerUnsubById.set(listenerId, fullUnsub);
  return fullUnsub;
}) as unknown as typeof fbOnSnapshot;

if (typeof window !== 'undefined') {
  (window as any).__SAT_FS_METER__ = {
    getSnapshot: getFirestoreMeterSnapshot,
    getModuleReport: getModuleReadReport,
    reset: resetFirestoreMeter,
    enable: () => setFirestoreMeterEnabled(true),
    disable: () => setFirestoreMeterEnabled(false),
    isEnabled: isFirestoreMeterEnabled,
    setScreen: setMeterScreen,
    getScreenReadsLastMinute,
    getGlobalReadsLast10Minutes,
    resetFinanceQuotaCap,
    getTrips: getCircuitBreakerTrips,
    resetBreaker: resetCircuitBreaker,
    logTopOffenders: () => console.table(getFirestoreMeterSnapshot().topOffenders),
  };
}

