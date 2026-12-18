import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  isBreakerOrQuotaStopError,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from './meteredFirestore';
import { auth, db } from './config';
import { sanitizeData } from './sessionProfile';
import { getDhakaIsoDate } from '../utils/dhakaDate';
import { isLegacySatCode } from '../utils/subBrands';
import { perfTrackListener, perfTrackRead, perfTrackWrite } from '../utils/perfLogger';
import {
  computeActiveIdleBreakdown,
  evaluateLateCheckIn,
  formatDhakaFullDateTime,
  formatDhakaTime12h,
  getDeviceLabel,
  getOrCreateTabDeviceId,
  isPresenceStale,
  normalizeAttendanceSettings,
  STALE_SESSION_MS,
  toEpochMs,
} from '../utils/attendanceLogic';
import type {
  AppNotification,
  AttendanceCheckOutSummary,
  AttendanceRecord,
  AttendanceSettings,
  AuditLog,
  PresenceRecord,
  PresenceStatus,
  UserProfile,
} from '../types';

export class AlreadyCheckedInError extends Error {
  checkedInAtMs: number;
  deviceLabel?: string;
  constructor(checkedInAtMs: number, deviceLabel?: string) {
    const timeText = formatDhakaTime12h(checkedInAtMs);
    super(`Already checked in on another device since ${timeText}`);
    this.name = 'AlreadyCheckedInError';
    this.checkedInAtMs = checkedInAtMs;
    this.deviceLabel = deviceLabel;
  }
}

async function writeAttendanceAudit(
  action: AuditLog['action'],
  targetId: string,
  targetName: string,
  details: string,
  actor: Pick<UserProfile, 'id' | 'name' | 'role'> | null
): Promise<void> {
  if (!auth?.currentUser) return;
  try {
    const entry: Omit<AuditLog, 'id'> = {
      action,
      targetType: 'Attendance',
      targetId,
      targetName,
      details,
      userId: actor?.id || auth.currentUser.uid,
      userName: actor?.name || auth.currentUser.email || 'Operator',
      userRole: actor?.role || 'staff',
      timestamp: Date.now(),
    };
    await addDoc(collection(db, 'auditLogs'), sanitizeData(entry));
    perfTrackWrite('auditLogs/attendance');
  } catch (err) {
    console.warn('Attendance audit log notice:', err);
  }
}

async function notifySuperAdminsAttendance(
  notif: Omit<AppNotification, 'id' | 'createdAt' | 'read' | 'readBy'>
): Promise<void> {
  if (!auth?.currentUser) return;
  try {
    const payload: Omit<AppNotification, 'id'> = {
      ...notif,
      forRoles: ['superadmin'],
      targetScreen: 'attendance',
      createdAt: Date.now(),
      read: false,
      readBy: [],
    };
    await addDoc(collection(db, 'notifications'), sanitizeData(payload));
    perfTrackWrite('notifications/attendance');
  } catch (err) {
    console.warn('Attendance notification notice:', err);
  }
}

const OWN_PRESENCE_TTL_MS = 30 * 1000;
const ownPresenceCache = new Map<string, { data: PresenceRecord | null; ts: number }>();
const ownPresenceInFlight = new Map<string, Promise<PresenceRecord | null>>();

/**
 * Fetches single presence/{uid} document once (deduped + cached 30s to prevent duplicate mount reads).
 */
export async function getOwnPresenceOnce(
  uid: string,
  forceRefresh: boolean = false
): Promise<PresenceRecord | null> {
  if (!uid || !auth?.currentUser) return null;
  if (!forceRefresh) {
    const cached = ownPresenceCache.get(uid);
    if (cached && Date.now() - cached.ts < OWN_PRESENCE_TTL_MS) {
      return cached.data;
    }
    const existing = ownPresenceInFlight.get(uid);
    if (existing) return existing;
  }

  const run = (async () => {
    try {
      const snap = await getDoc(doc(db, 'presence', uid));
      perfTrackRead('presence/own_once', 1);
      const record = snap.exists() ? ({ ...(snap.data() as PresenceRecord), userId: snap.id }) : null;
      ownPresenceCache.set(uid, { data: record, ts: Date.now() });
      return record;
    } catch (err) {
      if (isBreakerOrQuotaStopError(err)) throw err;
      console.warn('getOwnPresenceOnce notice:', err);
      return null;
    } finally {
      if (ownPresenceInFlight.get(uid) === run) {
        ownPresenceInFlight.delete(uid);
      }
    }
  })();

  ownPresenceInFlight.set(uid, run);
  return run;
}

const CLOCK_OFFSET_SESSION_KEY = 'sat_server_clock_offset_v1';
const CLOCK_OFFSET_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Probes Firestore server clock offset relative to client Date.now() once per 24h
 * without writing/re-triggering own presence listeners on every page load.
 */
export async function probeServerClockOffset(uid: string): Promise<number> {
  if (!auth?.currentUser || !uid) return 0;
  try {
    if (typeof window !== 'undefined') {
      const raw = window.localStorage?.getItem(`${CLOCK_OFFSET_SESSION_KEY}_${uid}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.offset === 'number' && Date.now() - Number(parsed.ts || 0) < CLOCK_OFFSET_TTL_MS) {
          return parsed.offset;
        }
      }
    }
  } catch {}

  try {
    const ref = doc(db, 'presence', uid);
    const snapBefore = await getDoc(ref);
    perfTrackRead('presence/probe_get', 1);

    if (snapBefore.exists()) {
      await updateDoc(ref, {
        clockProbeAt: serverTimestamp(),
      });
    } else {
      await setDoc(
        ref,
        {
          userId: uid,
          checkedIn: false,
          status: 'checked_out',
          sessionId: null,
          sessionDate: null,
          clockProbeAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }
    perfTrackWrite('presence/probe_write');

    const serverSnap = await getDocFromServer(ref);
    perfTrackRead('presence/probe_server', 1);
    const probeMs = toEpochMs(serverSnap.data()?.clockProbeAt);
    if (!probeMs) return 0;
    const offset = probeMs - Date.now();
    try {
      window.localStorage?.setItem(
        `${CLOCK_OFFSET_SESSION_KEY}_${uid}`,
        JSON.stringify({ offset, ts: Date.now() })
      );
    } catch {}
    return offset;
  } catch (err) {
    console.warn('Clock offset probe failed:', err);
    return 0;
  }
}

/**
 * Subscribe ONLY to the user's single presence/{uid} document.
 * Allows pre-check-in gate to stay lightweight and re-lock across tabs automatically.
 */
export function subscribeToOwnPresence(
  uid: string,
  onData: (presence: PresenceRecord | null) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  if (!uid || !auth?.currentUser) {
    onData(null);
    return () => {};
  }
  const release = perfTrackListener(`presence/${uid}`);
  const ref = doc(db, 'presence', uid);
  const unsub = onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      onData({ ...(snap.data() as PresenceRecord), userId: snap.id });
    },
    (err) => {
      console.warn('Own presence listener error:', err);
      onError?.(err);
    }
  );
  return () => {
    release();
    unsub();
  };
}

const workingPresenceSubs = new Set<(list: PresenceRecord[]) => void>();
let workingPresenceUnsub: Unsubscribe | null = null;
let workingPresenceReleasePerf: (() => void) | null = null;
let lastWorkingPresenceList: PresenceRecord[] = [];

const WORKING_PRESENCE_TTL_MS = 2 * 60 * 1000;
let workingPresenceFetchedAt = 0;
let workingPresenceInFlight: Promise<PresenceRecord[]> | null = null;

/**
 * One-shot fetch for currently checked-in team members (2-min in-memory cache + in-flight dedup).
 */
export async function getWorkingPresenceOnce(
  forceRefresh: boolean = false
): Promise<PresenceRecord[]> {
  if (!auth?.currentUser) return [];
  if (
    !forceRefresh &&
    workingPresenceFetchedAt > 0 &&
    Date.now() - workingPresenceFetchedAt < WORKING_PRESENCE_TTL_MS
  ) {
    return lastWorkingPresenceList;
  }
  if (!forceRefresh && workingPresenceInFlight) {
    return workingPresenceInFlight;
  }

  const run = (async () => {
    try {
      const q = query(collection(db, 'presence'), where('checkedIn', '==', true), limit(50));
      const snap = await getDocs(q);
      perfTrackRead('presence/working_once', snap.size || 1);
      const items: PresenceRecord[] = [];
      snap.forEach((d) => {
        items.push({ ...(d.data() as PresenceRecord), userId: d.id });
      });
      items.sort((a, b) => (a.checkedInAt || 0) - (b.checkedInAt || 0));
      lastWorkingPresenceList = items;
      workingPresenceFetchedAt = Date.now();
      return items;
    } catch (err) {
      if (isBreakerOrQuotaStopError(err)) throw err;
      console.warn('getWorkingPresenceOnce notice:', err);
      return lastWorkingPresenceList;
    } finally {
      if (workingPresenceInFlight === run) {
        workingPresenceInFlight = null;
      }
    }
  })();

  workingPresenceInFlight = run;
  return run;
}

/**
 * Super Admin shared ref-counted live listener for currently checked-in team members.
 * Prevents duplicate presence listeners across Dashboard and Attendance Log.
 */
export function subscribeToWorkingPresence(
  onData: (list: PresenceRecord[]) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  if (!auth?.currentUser) {
    onData([]);
    return () => {};
  }

  workingPresenceSubs.add(onData);
  if (lastWorkingPresenceList.length > 0) {
    try {
      onData(lastWorkingPresenceList);
    } catch {}
  }

  if (!workingPresenceUnsub) {
    workingPresenceReleasePerf = perfTrackListener('presence/working_now');
    const q = query(collection(db, 'presence'), where('checkedIn', '==', true), limit(50));
    workingPresenceUnsub = onSnapshot(
      q,
      (snap) => {
        const items: PresenceRecord[] = [];
        snap.forEach((d) => {
          items.push({ ...(d.data() as PresenceRecord), userId: d.id });
        });
        items.sort((a, b) => (a.checkedInAt || 0) - (b.checkedInAt || 0));
        lastWorkingPresenceList = items;
        workingPresenceSubs.forEach((cb) => {
          try {
            cb(items);
          } catch {}
        });
      },
      (err) => {
        console.warn('Working presence listener error:', err);
        onError?.(err);
      }
    );
  }

  return () => {
    workingPresenceSubs.delete(onData);
    if (workingPresenceSubs.size === 0 && workingPresenceUnsub) {
      try {
        workingPresenceReleasePerf?.();
      } catch {}
      try {
        workingPresenceUnsub();
      } catch {}
      workingPresenceUnsub = null;
      workingPresenceReleasePerf = null;
    }
  };
}

const openSessionInFlight = new Map<string, Promise<AttendanceRecord | null>>();

export async function findOpenUnclosedSessionForUser(
  uid: string
): Promise<AttendanceRecord | null> {
  if (!auth?.currentUser || !uid) return null;
  const existing = openSessionInFlight.get(uid);
  if (existing) return existing;

  const run = (async () => {
    try {
      const q = query(
        collection(db, 'attendance'),
        where('userId', '==', uid),
        where('checkOutTime', '==', null),
        limit(10)
      );
      const snap = await getDocs(q);
      perfTrackRead('attendance/open_check', snap.size || 1);
      if (snap.empty) return null;
      const rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AttendanceRecord, 'id'>) }));
      rows.sort((a, b) => (b.checkInTime || 0) - (a.checkInTime || 0));
      return rows[0];
    } catch (err) {
      if (isBreakerOrQuotaStopError(err)) throw err;
      console.warn('Failed to inspect open sessions:', err);
      return null;
    } finally {
      if (openSessionInFlight.get(uid) === run) {
        openSessionInFlight.delete(uid);
      }
    }
  })();

  openSessionInFlight.set(uid, run);
  return run;
}

export async function strictCheckIn(params: {
  user: UserProfile;
  attendanceSettings?: AttendanceSettings | null;
  serverOffsetMs?: number;
  subBrand?: string;
}): Promise<{
  sessionId: string;
  checkInTime: number;
  date: string;
  isLate: boolean;
  lateMinutes: number;
}> {
  const { user, attendanceSettings, serverOffsetMs = 0 } = params;
  if (!auth?.currentUser) {
    throw new Error('Authentication required before checking in.');
  }

  const effectiveNowMs = Date.now() + serverOffsetMs;
  const dateStr = getDhakaIsoDate(effectiveNowMs);
  const settings = normalizeAttendanceSettings(attendanceSettings);
  const lateEval = evaluateLateCheckIn(effectiveNowMs, user.role, settings);
  const deviceId = getOrCreateTabDeviceId();
  const deviceLabel = getDeviceLabel();
  const resolvedSubBrand =
    params.subBrand ||
    (user.subBrandAccess || []).find((b) => !isLegacySatCode(b)) ||
    'GZ';

  // Run pre-check for unclosed orphan attendance sessions older than 45m first
  // so stale check-in attempts don't lock the user forever
  const existingOpen = await findOpenUnclosedSessionForUser(user.id);
  const presenceRef = doc(db, 'presence', user.id);
  const presenceSnapPre = await getDoc(presenceRef);
  perfTrackRead('presence/pre_checkin', 1);

  if (existingOpen && existingOpen.checkOutTime === null) {
    const existingPresence = presenceSnapPre.exists() ? (presenceSnapPre.data() as PresenceRecord) : null;
    const lastSeen =
      toEpochMs(existingPresence?.lastSeenAt) ??
      existingPresence?.lastSeenAtMs ??
      existingOpen.lastSeenAtMs ??
      existingOpen.checkInTime;

    if (!isPresenceStale(lastSeen, effectiveNowMs, STALE_SESSION_MS)) {
      throw new AlreadyCheckedInError(existingOpen.checkInTime, existingPresence?.deviceLabel || existingOpen.deviceLabel);
    }
  }

  const attendanceRef = doc(collection(db, 'attendance'));
  const userRef = doc(db, 'users', user.id);

  await runTransaction(db, async (tx) => {
    const pSnap = await tx.get(presenceRef);
    const pData = pSnap.exists() ? (pSnap.data() as PresenceRecord) : null;

    if (pData?.checkedIn === true) {
      const pLastSeen =
        toEpochMs(pData.lastSeenAt) ?? pData.lastSeenAtMs ?? pData.checkedInAt ?? effectiveNowMs;
      if (!isPresenceStale(pLastSeen, effectiveNowMs, STALE_SESSION_MS)) {
        throw new AlreadyCheckedInError(pData.checkedInAt || effectiveNowMs, pData.deviceLabel || undefined);
      }

      // Close stale session referenced by presence atomically
      if (pData.sessionId) {
        const staleAttRef = doc(db, 'attendance', pData.sessionId);
        const staleAttSnap = await tx.get(staleAttRef);
        if (staleAttSnap.exists() && staleAttSnap.data().checkOutTime == null) {
          const staleIn = Number(staleAttSnap.data().checkInTime || pData.checkedInAt || pLastSeen);
          const staleOut = Math.max(staleIn + 60000, pLastSeen);
          const breakdown = computeActiveIdleBreakdown(
            staleIn,
            staleOut,
            staleAttSnap.data().activeMinutes,
            staleAttSnap.data().idleMinutes
          );
          tx.update(staleAttRef, {
            checkOutTime: staleOut,
            durationMinutes: breakdown.totalMinutes,
            activeMinutes: breakdown.activeMinutes,
            idleMinutes: breakdown.idleMinutes,
            status: 'checked_out',
            autoClosed: true,
            estimated: true,
            reviewStatus: 'pending_review',
            serverCheckOutAt: serverTimestamp(),
          });
        }
      }
    }

    const safeUserName = (user.name || user.email || 'Operator').trim();
    const attPayload: Omit<AttendanceRecord, 'id'> = {
      userId: user.id,
      userName: safeUserName,
      role: user.role,
      subBrand: resolvedSubBrand,
      checkInTime: effectiveNowMs,
      checkOutTime: null,
      date: dateStr,
      durationMinutes: null,
      activeMinutes: 0,
      idleMinutes: 0,
      status: 'active',
      isLate: lateEval.isLate,
      lateMinutes: lateEval.lateMinutes,
      deviceId,
      deviceLabel,
      lastSeenAtMs: effectiveNowMs,
      serverCheckInAt: serverTimestamp(),
    };

    tx.set(attendanceRef, sanitizeData(attPayload));
    tx.set(
      presenceRef,
      sanitizeData({
        userId: user.id,
        userName: safeUserName,
        role: user.role,
        checkedIn: true,
        status: 'active' as PresenceStatus,
        sessionId: attendanceRef.id,
        sessionDate: dateStr,
        checkedInAt: effectiveNowMs,
        lastSeenAt: serverTimestamp(),
        lastSeenAtMs: effectiveNowMs,
        deviceId,
        deviceLabel,
        activeMinutes: 0,
        idleMinutes: 0,
        updatedAt: serverTimestamp(),
      }),
      { merge: true }
    );
    tx.update(userRef, {
      currentSessionStatus: 'checked_in',
      currentSessionId: attendanceRef.id,
      currentSessionDate: dateStr,
    });
  });
  perfTrackWrite('attendance/strict_checkin');

  void writeAttendanceAudit(
    'ATTENDANCE_CHECK_IN',
    attendanceRef.id,
    user.name,
    lateEval.isLate
      ? `Checked in LATE by ${lateEval.lateMinutes}m at ${formatDhakaTime12h(effectiveNowMs)} (${deviceLabel})`
      : `Checked in on time at ${formatDhakaTime12h(effectiveNowMs)} (${deviceLabel})`,
    user
  );

  if (lateEval.isLate) {
    void notifySuperAdminsAttendance({
      type: 'attendance_late',
      title: 'Late Check-In Alert',
      message: `${user.name} (${user.role}) checked in ${lateEval.lateMinutes}m late at ${formatDhakaTime12h(effectiveNowMs)}.`,
      targetId: attendanceRef.id,
      subBrand: resolvedSubBrand,
    });
  }

  return {
    sessionId: attendanceRef.id,
    checkInTime: effectiveNowMs,
    date: dateStr,
    isLate: lateEval.isLate,
    lateMinutes: lateEval.lateMinutes,
  };
}

export async function strictCheckOut(params: {
  user: UserProfile;
  sessionId: string | null;
  activeMinutes?: number;
  idleMinutes?: number;
  serverOffsetMs?: number;
  reason?: string;
  isAutoIdle?: boolean;
}): Promise<AttendanceCheckOutSummary> {
  const { user, activeMinutes = 0, idleMinutes = 0, serverOffsetMs = 0, reason, isAutoIdle = false } = params;
  if (!auth?.currentUser) {
    throw new Error('Authentication required before checking out.');
  }

  const effectiveNowMs = Date.now() + serverOffsetMs;
  const presenceRef = doc(db, 'presence', user.id);
  const userRef = doc(db, 'users', user.id);

  // Resolve target session id from arg or presence/open query
  let targetSessionId = params.sessionId || null;
  if (!targetSessionId) {
    const pSnap = await getDoc(presenceRef);
    if (pSnap.exists()) {
      targetSessionId = (pSnap.data() as PresenceRecord).sessionId || null;
    }
  }
  if (!targetSessionId) {
    const openSession = await findOpenUnclosedSessionForUser(user.id);
    targetSessionId = openSession?.id || null;
  }

  let checkInTime = effectiveNowMs;
  let sessionDate = getDhakaIsoDate(effectiveNowMs);
  let resolvedSummary: AttendanceCheckOutSummary | null = null;

  await runTransaction(db, async (tx) => {
    const pSnap = await tx.get(presenceRef);
    const pData = pSnap.exists() ? (pSnap.data() as PresenceRecord) : null;
    const effId = targetSessionId || pData?.sessionId || null;

    if (effId) {
      const attRef = doc(db, 'attendance', effId);
      const attSnap = await tx.get(attRef);
      if (attSnap.exists()) {
        const d = attSnap.data() as AttendanceRecord;
        checkInTime = Number(d.checkInTime || pData?.checkedInAt || effectiveNowMs);
        sessionDate = d.date || getDhakaIsoDate(checkInTime);
        if (d.checkOutTime == null) {
          const breakdown = computeActiveIdleBreakdown(
            checkInTime,
            effectiveNowMs,
            Math.max(activeMinutes, Number(d.activeMinutes || 0)),
            Math.max(idleMinutes, Number(d.idleMinutes || 0))
          );
          tx.update(
            attRef,
            sanitizeData({
              checkOutTime: effectiveNowMs,
              durationMinutes: breakdown.totalMinutes,
              activeMinutes: breakdown.activeMinutes,
              idleMinutes: breakdown.idleMinutes,
              status: 'checked_out',
              autoClosed: isAutoIdle ? true : false,
              estimated: false,
              ...(isAutoIdle ? { reviewStatus: 'pending_review' } : {}),
              ...(reason ? { checkOutReason: reason } : {}),
              serverCheckOutAt: serverTimestamp(),
            })
          );
          resolvedSummary = {
            sessionId: effId,
            date: sessionDate,
            checkInTime,
            checkOutTime: effectiveNowMs,
            totalMinutes: breakdown.totalMinutes,
            activeMinutes: breakdown.activeMinutes,
            idleMinutes: breakdown.idleMinutes,
            isAutoIdle,
          };
        } else {
          // Idempotent already-closed
          const breakdown = computeActiveIdleBreakdown(
            checkInTime,
            d.checkOutTime,
            d.activeMinutes,
            d.idleMinutes
          );
          resolvedSummary = {
            sessionId: effId,
            date: sessionDate,
            checkInTime,
            checkOutTime: d.checkOutTime,
            totalMinutes: breakdown.totalMinutes,
            activeMinutes: breakdown.activeMinutes,
            idleMinutes: breakdown.idleMinutes,
            isAutoIdle: Boolean(d.autoClosed),
          };
        }
      }
    }

    tx.set(
      presenceRef,
      sanitizeData({
        userId: user.id,
        userName: user.name,
        role: user.role,
        checkedIn: false,
        status: 'checked_out' as PresenceStatus,
        sessionId: null,
        sessionDate: null,
        checkedInAt: null,
        lastSeenAt: serverTimestamp(),
        lastSeenAtMs: effectiveNowMs,
        updatedAt: serverTimestamp(),
      }),
      { merge: true }
    );
    tx.update(userRef, {
      currentSessionStatus: 'checked_out',
      currentSessionId: null,
      currentSessionDate: null,
    });
  });
  perfTrackWrite('attendance/strict_checkout');

  // Sweep any duplicate/orphan open sessions for the same user
  try {
    const q = query(
      collection(db, 'attendance'),
      where('userId', '==', user.id),
      where('checkOutTime', '==', null),
      limit(20)
    );
    const snap = await getDocs(q);
    if (!snap.empty) {
      const batch = writeBatch(db);
      snap.forEach((d) => {
        const start = Number(d.data().checkInTime || effectiveNowMs);
        const breakdown = computeActiveIdleBreakdown(start, effectiveNowMs);
        batch.update(d.ref, {
          checkOutTime: effectiveNowMs,
          durationMinutes: breakdown.totalMinutes,
          activeMinutes: breakdown.activeMinutes,
          idleMinutes: breakdown.idleMinutes,
          status: 'checked_out',
          serverCheckOutAt: serverTimestamp(),
        });
      });
      await batch.commit();
    }
  } catch (err) {
    console.warn('Orphan checkout sweep notice:', err);
  }

  const finalSummary: AttendanceCheckOutSummary = resolvedSummary || {
    sessionId: targetSessionId || 'session',
    date: sessionDate,
    checkInTime,
    checkOutTime: effectiveNowMs,
    totalMinutes: Math.max(1, Math.round((effectiveNowMs - checkInTime) / 60000)),
    activeMinutes,
    idleMinutes,
    isAutoIdle,
  };

  void writeAttendanceAudit(
    isAutoIdle ? 'ATTENDANCE_AUTO_CLOSE' : 'ATTENDANCE_CHECK_OUT',
    finalSummary.sessionId,
    user.name,
    isAutoIdle
      ? `Auto checked out after idle timeout (${finalSummary.totalMinutes}m total, ${finalSummary.idleMinutes}m idle)`
      : `Checked out at ${formatDhakaTime12h(finalSummary.checkOutTime)} (${finalSummary.totalMinutes}m total, ${finalSummary.activeMinutes}m active)`,
    user
  );

  return finalSummary;
}

/**
 * Resolves a missed check-out when a user re-opens the app with an unclosed session.
 */
export async function resolveMissedCheckOut(params: {
  user: UserProfile;
  attendanceRecord: AttendanceRecord;
  mode: 'last_active' | 'manual';
  manualCheckOutMs?: number;
  reason?: string;
  serverOffsetMs?: number;
}): Promise<void> {
  const { user, attendanceRecord, mode, manualCheckOutMs, reason, serverOffsetMs = 0 } = params;
  if (!auth?.currentUser) throw new Error('Authentication required.');

  const effectiveNowMs = Date.now() + serverOffsetMs;
  const attRef = doc(db, 'attendance', attendanceRecord.id);
  const presenceRef = doc(db, 'presence', user.id);
  const userRef = doc(db, 'users', user.id);

  let fallbackLastActive =
    attendanceRecord.lastSeenAtMs || attendanceRecord.checkInTime + 60000;
  try {
    const pSnap = await getDoc(presenceRef);
    if (pSnap.exists()) {
      const pData = pSnap.data() as PresenceRecord;
      const pSeen = toEpochMs(pData.lastSeenAt) ?? pData.lastSeenAtMs;
      if (pSeen && pSeen > fallbackLastActive) fallbackLastActive = pSeen;
    }
  } catch {}

  const chosenOutMs =
    mode === 'manual' && manualCheckOutMs
      ? Math.max(attendanceRecord.checkInTime + 60000, manualCheckOutMs)
      : Math.max(attendanceRecord.checkInTime + 60000, fallbackLastActive);

  if (mode === 'manual' && (!reason || !reason.trim())) {
    throw new Error('Please enter a reason when specifying a manual check-out time.');
  }

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(attRef);
    if (snap.exists() && snap.data().checkOutTime == null) {
      const checkInTime = Number(snap.data().checkInTime || attendanceRecord.checkInTime);
      const breakdown = computeActiveIdleBreakdown(
        checkInTime,
        chosenOutMs,
        snap.data().activeMinutes,
        snap.data().idleMinutes
      );
      tx.update(
        attRef,
        sanitizeData({
          checkOutTime: chosenOutMs,
          durationMinutes: breakdown.totalMinutes,
          activeMinutes: breakdown.activeMinutes,
          idleMinutes: breakdown.idleMinutes,
          status: 'checked_out',
          autoClosed: true,
          estimated: true,
          reviewStatus: 'pending_review',
          checkOutReason:
            mode === 'manual'
              ? reason!.trim()
              : 'User forgot to check out; closed using last active heartbeat.',
          serverCheckOutAt: serverTimestamp(),
        })
      );
    }

    tx.set(
      presenceRef,
      sanitizeData({
        userId: user.id,
        userName: user.name,
        role: user.role,
        checkedIn: false,
        status: 'checked_out' as PresenceStatus,
        sessionId: null,
        sessionDate: null,
        checkedInAt: null,
        lastSeenAt: serverTimestamp(),
        lastSeenAtMs: effectiveNowMs,
        updatedAt: serverTimestamp(),
      }),
      { merge: true }
    );
    tx.update(userRef, {
      currentSessionStatus: 'checked_out',
      currentSessionId: null,
      currentSessionDate: null,
    });
  });
  perfTrackWrite('attendance/resolve_missed');

  const timeDesc = formatDhakaFullDateTime(chosenOutMs);
  void writeAttendanceAudit(
    'ATTENDANCE_MISSED_CLOSE',
    attendanceRecord.id,
    user.name,
    `Missed check-out resolved (${mode === 'manual' ? 'manual time' : 'last active time'}: ${timeDesc})${reason ? ` — Reason: ${reason.trim()}` : ''}`,
    user
  );

  void notifySuperAdminsAttendance({
    type: 'attendance_missed_checkout',
    title: 'Missed Check-Out Pending Review',
    message: `${user.name} missed check-out on ${attendanceRecord.date}. Closed at ${formatDhakaTime12h(chosenOutMs)} (pending review).`,
    targetId: attendanceRecord.id,
  });
}

/**
 * Sends a 5-minute heartbeat (only call when tab is visible and checked in).
 * Writes strictly 1 small presence/{uid} document per beat (session totals sync on check-out/status change).
 */
export async function sendPresenceHeartbeat(params: {
  uid: string;
  sessionId?: string | null;
  status: PresenceStatus;
  activeMinutes: number;
  idleMinutes: number;
  serverOffsetMs?: number;
}): Promise<void> {
  if (!auth?.currentUser || !params.uid) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  const effectiveNowMs = Date.now() + (params.serverOffsetMs || 0);
  try {
    await updateDoc(
      doc(db, 'presence', params.uid),
      sanitizeData({
        status: params.status,
        lastSeenAt: serverTimestamp(),
        lastSeenAtMs: effectiveNowMs,
        activeMinutes: Math.max(0, Math.round(params.activeMinutes)),
        idleMinutes: Math.max(0, Math.round(params.idleMinutes)),
        updatedAt: serverTimestamp(),
      })
    );
    perfTrackWrite('presence/heartbeat');
  } catch (err) {
    console.warn('Heartbeat update failed:', err);
  }
}

export async function updatePresenceStatusOnly(params: {
  uid: string;
  sessionId?: string | null;
  status: PresenceStatus;
  activeMinutes: number;
  idleMinutes: number;
}): Promise<void> {
  if (!auth?.currentUser || !params.uid) return;
  try {
    await updateDoc(
      doc(db, 'presence', params.uid),
      sanitizeData({
        status: params.status,
        activeMinutes: Math.max(0, Math.round(params.activeMinutes)),
        idleMinutes: Math.max(0, Math.round(params.idleMinutes)),
        updatedAt: serverTimestamp(),
      })
    );
    if (params.sessionId) {
      await updateDoc(
        doc(db, 'attendance', params.sessionId),
        sanitizeData({
          status: params.status,
          activeMinutes: Math.max(0, Math.round(params.activeMinutes)),
          idleMinutes: Math.max(0, Math.round(params.idleMinutes)),
        })
      ).catch(() => {});
    }
  } catch (err) {
    console.warn('Presence status update notice:', err);
  }
}

/**
 * Idempotent stale-session sweeper (no server scheduler required):
 * Finds checked-in sessions whose lastSeenAt > 45 minutes ago and closes them at lastSeenAt.
 */
export async function closeStaleAttendanceSessions(params: {
  actor: UserProfile;
  serverOffsetMs?: number;
}): Promise<number> {
  if (!auth?.currentUser) return 0;
  const { actor, serverOffsetMs = 0 } = params;
  const effectiveNowMs = Date.now() + serverOffsetMs;
  let closedCount = 0;

  try {
    const qPresence = query(collection(db, 'presence'), where('checkedIn', '==', true), limit(100));
    const snap = await getDocs(qPresence);
    perfTrackRead('presence/stale_sweep', snap.size || 1);

    for (const pDoc of snap.docs) {
      const pData = pDoc.data() as PresenceRecord;
      const uid = pDoc.id;
      const lastSeen =
        toEpochMs(pData.lastSeenAt) ?? pData.lastSeenAtMs ?? pData.checkedInAt ?? null;
      if (!isPresenceStale(lastSeen, effectiveNowMs, STALE_SESSION_MS)) {
        continue;
      }

      const staleCloseMs = Math.max((pData.checkedInAt || lastSeen!) + 60000, lastSeen!);
      let closedSessionId: string | null = null;
      let targetUserName = pData.userName || uid;

      await runTransaction(db, async (tx) => {
        const freshPSnap = await tx.get(pDoc.ref);
        if (!freshPSnap.exists()) return;
        const freshP = freshPSnap.data() as PresenceRecord;
        if (freshP.checkedIn !== true) return;
        const freshLastSeen =
          toEpochMs(freshP.lastSeenAt) ?? freshP.lastSeenAtMs ?? freshP.checkedInAt ?? null;
        if (!isPresenceStale(freshLastSeen, effectiveNowMs, STALE_SESSION_MS)) return;

        if (freshP.sessionId) {
          const attRef = doc(db, 'attendance', freshP.sessionId);
          const attSnap = await tx.get(attRef);
          if (attSnap.exists() && attSnap.data().checkOutTime == null) {
            const attData = attSnap.data() as AttendanceRecord;
            targetUserName = attData.userName || targetUserName;
            const breakdown = computeActiveIdleBreakdown(
              Number(attData.checkInTime || freshP.checkedInAt || staleCloseMs - 60000),
              staleCloseMs,
              attData.activeMinutes,
              attData.idleMinutes
            );
            tx.update(attRef, {
              checkOutTime: staleCloseMs,
              durationMinutes: breakdown.totalMinutes,
              activeMinutes: breakdown.activeMinutes,
              idleMinutes: breakdown.idleMinutes,
              status: 'checked_out',
              autoClosed: true,
              estimated: true,
              reviewStatus: 'pending_review',
              checkOutReason: 'Auto-closed after >45m without heartbeat.',
              serverCheckOutAt: serverTimestamp(),
            });
            closedSessionId = freshP.sessionId;
          }
        }

        tx.update(pDoc.ref, {
          checkedIn: false,
          status: 'checked_out',
          sessionId: null,
          sessionDate: null,
          checkedInAt: null,
          updatedAt: serverTimestamp(),
        });
        if (uid === actor.id || actor.role === 'superadmin' || actor.role === 'admin') {
          tx.update(doc(db, 'users', uid), {
            currentSessionStatus: 'checked_out',
            currentSessionId: null,
            currentSessionDate: null,
          });
        }
      });

      if (closedSessionId) {
        if (uid !== actor.id && actor.role !== 'superadmin' && actor.role !== 'admin') {
          void updateDoc(doc(db, 'users', uid), {
            currentSessionStatus: 'checked_out',
            currentSessionId: null,
            currentSessionDate: null,
          }).catch(() => {});
        }
        closedCount++;
        void writeAttendanceAudit(
          'ATTENDANCE_AUTO_CLOSE',
          closedSessionId,
          targetUserName,
          `Stale session auto-closed at ${formatDhakaFullDateTime(staleCloseMs)} (>45m inactive)`,
          actor
        );
        void notifySuperAdminsAttendance({
          type: 'attendance_missed_checkout',
          title: 'Stale Session Auto-Closed',
          message: `${targetUserName} had no activity for >45m. Session auto-closed at ${formatDhakaTime12h(staleCloseMs)} (pending review).`,
          targetId: closedSessionId,
        });
      }
    }
  } catch (err) {
    console.warn('Stale attendance sweep notice:', err);
  }

  return closedCount;
}

export async function getPendingReviewAttendanceRecords(): Promise<AttendanceRecord[]> {
  if (!auth?.currentUser) return [];
  try {
    const q = query(
      collection(db, 'attendance'),
      where('reviewStatus', '==', 'pending_review'),
      limit(100)
    );
    const snap = await getDocs(q);
    perfTrackRead('attendance/pending_review', snap.size || 1);
    const items = snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<AttendanceRecord, 'id'>),
    }));
    items.sort((a, b) => (b.checkInTime || 0) - (a.checkInTime || 0));
    return items;
  } catch (err) {
    if (isBreakerOrQuotaStopError(err)) throw err;
    console.warn('Failed to fetch pending review attendance records:', err);
    return [];
  }
}

export async function reviewMissedCheckOut(params: {
  attendanceId: string;
  action: 'approve' | 'edit';
  editedCheckOutMs?: number;
  reason: string;
  actor: UserProfile;
}): Promise<void> {
  const { attendanceId, action, editedCheckOutMs, reason, actor } = params;
  if (!auth?.currentUser) throw new Error('Authentication required.');
  const cleanReason = (reason || '').trim();
  if (!cleanReason) {
    throw new Error('A review reason is required.');
  }

  const attRef = doc(db, 'attendance', attendanceId);
  let targetUserName = 'Staff';

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(attRef);
    if (!snap.exists()) throw new Error('Attendance session not found.');
    const data = snap.data() as AttendanceRecord;
    targetUserName = data.userName || targetUserName;

    if (action === 'edit') {
      if (!editedCheckOutMs || editedCheckOutMs <= data.checkInTime) {
        throw new Error('Edited check-out time must be after check-in time.');
      }
      const breakdown = computeActiveIdleBreakdown(
        data.checkInTime,
        editedCheckOutMs,
        data.activeMinutes,
        data.idleMinutes
      );
      tx.update(attRef, {
        checkOutTime: editedCheckOutMs,
        durationMinutes: breakdown.totalMinutes,
        activeMinutes: breakdown.activeMinutes,
        idleMinutes: breakdown.idleMinutes,
        estimated: false,
        reviewStatus: 'edited',
        reviewedBy: actor.id,
        reviewedByName: actor.name,
        reviewedAt: Date.now(),
        reviewNote: cleanReason,
      });
    } else {
      tx.update(attRef, {
        reviewStatus: 'approved',
        reviewedBy: actor.id,
        reviewedByName: actor.name,
        reviewedAt: Date.now(),
        reviewNote: cleanReason,
      });
    }
  });
  perfTrackWrite('attendance/review');

  void writeAttendanceAudit(
    'ATTENDANCE_REVIEW',
    attendanceId,
    targetUserName,
    action === 'edit' && editedCheckOutMs
      ? `Edited missed check-out to ${formatDhakaFullDateTime(editedCheckOutMs)} — Reason: ${cleanReason}`
      : `Approved estimated missed check-out — Reason: ${cleanReason}`,
    actor
  );
}

/**
 * Fetches own attendance history for non-SuperAdmin staff views (avoids reading others' records).
 */
export async function getOwnAttendanceRecords(uid: string, maxRows: number = 60): Promise<AttendanceRecord[]> {
  if (!auth?.currentUser || !uid) return [];
  try {
    const q = query(
      collection(db, 'attendance'),
      where('userId', '==', uid),
      orderBy('checkInTime', 'desc'),
      limit(maxRows)
    );
    const snap = await getDocs(q);
    perfTrackRead('attendance/own_list', snap.size || 1);
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<AttendanceRecord, 'id'>),
    }));
  } catch (err) {
    if (isBreakerOrQuotaStopError(err)) throw err;
    // Fallback without orderBy if composite index isn't built yet
    const qFallback = query(collection(db, 'attendance'), where('userId', '==', uid), limit(maxRows));
    const snap = await getDocs(qFallback);
    perfTrackRead('attendance/own_list_fallback', snap.size || 1);
    const list = snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<AttendanceRecord, 'id'>),
    }));
    list.sort((a, b) => (b.checkInTime || 0) - (a.checkInTime || 0));
    return list.slice(0, maxRows);
  }
}
