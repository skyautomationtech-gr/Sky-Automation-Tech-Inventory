import type {
  AttendanceRecord,
  AttendanceSettings,
  CompanySettings,
  UserProfile,
  WorkHoursSchedule,
} from '../types';
import { DHAKA_TIMEZONE, getDhakaIsoDate, getDhakaParts } from './dhakaDate';

export const STALE_SESSION_MS = 45 * 60 * 1000;
export const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;
export const SHIFT_END_REMINDER_INTERVAL_MS = 15 * 60 * 1000;
export const MAX_SHIFT_END_SNOOZES = 3;
export const CLOCK_DRIFT_WARN_MS = 5 * 60 * 1000;
export const IDLE_WARNING_COUNTDOWN_SECONDS = 60;

export const DEFAULT_ATTENDANCE_SETTINGS: AttendanceSettings = {
  requiredRoles: ['admin', 'manager', 'staff'],
  workHours: {
    start: '10:00',
    end: '19:00',
    graceMinutes: 15,
  },
  perRole: {},
  idleTimeoutMinutes: 20,
  autoCheckOutAfterIdleMinutes: 0,
};

const ALLOWED_REQUIRED_ROLES = new Set(['admin', 'manager', 'staff']);

function sanitizeHHmm(val: unknown, fallback: string): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (!match) return fallback;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return fallback;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function normalizeAttendanceSettings(
  raw?: Partial<AttendanceSettings> | null
): AttendanceSettings {
  const requiredRolesRaw = Array.isArray(raw?.requiredRoles)
    ? raw!.requiredRoles
        .map((r) => String(r || '').toLowerCase().trim())
        .filter((r): r is 'admin' | 'manager' | 'staff' => ALLOWED_REQUIRED_ROLES.has(r))
    : [...DEFAULT_ATTENDANCE_SETTINGS.requiredRoles];

  const workHours: WorkHoursSchedule = {
    start: sanitizeHHmm(raw?.workHours?.start, DEFAULT_ATTENDANCE_SETTINGS.workHours.start),
    end: sanitizeHHmm(raw?.workHours?.end, DEFAULT_ATTENDANCE_SETTINGS.workHours.end),
    graceMinutes: Math.max(
      0,
      Math.min(180, Number(raw?.workHours?.graceMinutes ?? DEFAULT_ATTENDANCE_SETTINGS.workHours.graceMinutes) || 0)
    ),
  };

  const perRole: AttendanceSettings['perRole'] = {};
  if (raw?.perRole && typeof raw.perRole === 'object') {
    for (const roleKey of ['admin', 'manager', 'staff'] as const) {
      const override = raw.perRole[roleKey];
      if (!override) continue;
      const entry: Partial<WorkHoursSchedule> = {};
      if (override.start) entry.start = sanitizeHHmm(override.start, workHours.start);
      if (override.end) entry.end = sanitizeHHmm(override.end, workHours.end);
      if (override.graceMinutes !== undefined && override.graceMinutes !== null) {
        entry.graceMinutes = Math.max(0, Math.min(180, Number(override.graceMinutes) || 0));
      }
      if (Object.keys(entry).length > 0) {
        perRole[roleKey] = entry;
      }
    }
  }

  return {
    requiredRoles: Array.from(new Set(requiredRolesRaw)),
    workHours,
    perRole,
    idleTimeoutMinutes: Math.max(
      1,
      Math.min(240, Number(raw?.idleTimeoutMinutes ?? DEFAULT_ATTENDANCE_SETTINGS.idleTimeoutMinutes) || 20)
    ),
    autoCheckOutAfterIdleMinutes: Math.max(
      0,
      Math.min(480, Number(raw?.autoCheckOutAfterIdleMinutes ?? DEFAULT_ATTENDANCE_SETTINGS.autoCheckOutAfterIdleMinutes) || 0)
    ),
  };
}

export function isUserAttendanceExempt(user: UserProfile | null | undefined): boolean {
  if (!user) return true;
  const role = String(user.role || '').toLowerCase().trim();
  if (role === 'superadmin' || role === 'super_admin' || role === 'reseller') {
    return true;
  }
  return user.attendanceExempt === true;
}

export function isUserAttendanceRequired(
  user: UserProfile | null | undefined,
  companySettings?: CompanySettings | null
): boolean {
  if (!user) return false;
  if (isUserAttendanceExempt(user)) return false;
  const role = String(user.role || 'staff').toLowerCase().trim();
  const settings = normalizeAttendanceSettings(companySettings?.attendance);
  return settings.requiredRoles.includes(role as 'admin' | 'manager' | 'staff');
}

export function parseHHmmToMinutes(hhmm: string, fallbackMinutes: number): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec((hhmm || '').trim());
  if (!match) return fallbackMinutes;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return fallbackMinutes;
  return h * 60 + m;
}

export function getEffectiveWorkHours(
  role: string | undefined,
  settingsInput?: AttendanceSettings | null
): WorkHoursSchedule {
  const settings = normalizeAttendanceSettings(settingsInput);
  const roleKey = String(role || '').toLowerCase().trim() as 'admin' | 'manager' | 'staff';
  const override = settings.perRole?.[roleKey];
  return {
    start: override?.start || settings.workHours.start,
    end: override?.end || settings.workHours.end,
    graceMinutes:
      override?.graceMinutes !== undefined
        ? Math.max(0, Number(override.graceMinutes) || 0)
        : settings.workHours.graceMinutes,
  };
}

export function formatHHmmTo12h(hhmm: string): string {
  const mins = parseHHmmToMinutes(hhmm, 600);
  const h24 = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${period}`;
}

export function evaluateLateCheckIn(
  checkInMs: number,
  role: string | undefined,
  settingsInput?: AttendanceSettings | null
): { isLate: boolean; lateMinutes: number; scheduledStartLabel: string } {
  const schedule = getEffectiveWorkHours(role, settingsInput);
  const startMinutes = parseHHmmToMinutes(schedule.start, 10 * 60);
  const cutoffMinutes = startMinutes + schedule.graceMinutes;
  const parts = getDhakaParts(checkInMs);
  const actualMinutes = parts.hour * 60 + parts.minute;
  const diffFromStart = actualMinutes - startMinutes;
  const isLate = actualMinutes > cutoffMinutes;
  return {
    isLate,
    lateMinutes: isLate ? Math.max(1, diffFromStart) : 0,
    scheduledStartLabel: formatHHmmTo12h(schedule.start),
  };
}

export function isPastShiftEnd(
  nowMs: number,
  role: string | undefined,
  settingsInput?: AttendanceSettings | null
): { pastEnd: boolean; endLabel: string; minutesPastEnd: number } {
  const schedule = getEffectiveWorkHours(role, settingsInput);
  const endMinutes = parseHHmmToMinutes(schedule.end, 19 * 60);
  const parts = getDhakaParts(nowMs);
  const actualMinutes = parts.hour * 60 + parts.minute;
  const pastEnd = actualMinutes >= endMinutes;
  return {
    pastEnd,
    endLabel: formatHHmmTo12h(schedule.end),
    minutesPastEnd: pastEnd ? actualMinutes - endMinutes : 0,
  };
}

export function toEpochMs(val: any): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return val;
  }
  if (val && typeof val.toMillis === 'function') {
    const ms = val.toMillis();
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  if (val && typeof val.seconds === 'number') {
    return val.seconds * 1000 + Math.round((val.nanoseconds || 0) / 1e6);
  }
  return null;
}

export function isPresenceStale(
  lastSeenMs: number | null | undefined,
  nowMs: number,
  thresholdMs: number = STALE_SESSION_MS
): boolean {
  if (typeof lastSeenMs !== 'number' || !Number.isFinite(lastSeenMs) || lastSeenMs <= 0) {
    return false;
  }
  return nowMs - lastSeenMs > thresholdMs;
}

export function hasSignificantClockDrift(
  serverOffsetMs: number,
  thresholdMs: number = CLOCK_DRIFT_WARN_MS
): boolean {
  return Math.abs(serverOffsetMs || 0) > thresholdMs;
}

export function computeActiveIdleBreakdown(
  checkInTime: number,
  checkOutTime: number,
  trackedActiveMinutes?: number,
  trackedIdleMinutes?: number
): { totalMinutes: number; activeMinutes: number; idleMinutes: number } {
  const totalMinutes = Math.max(1, Math.round((checkOutTime - checkInTime) / 60000));
  const rawIdle = Math.max(0, Math.round(Number(trackedIdleMinutes || 0)));
  const idleMinutes = Math.min(totalMinutes, rawIdle);

  let activeMinutes: number;
  if (typeof trackedActiveMinutes === 'number' && Number.isFinite(trackedActiveMinutes) && trackedActiveMinutes >= 0) {
    const clampedTrackedActive = Math.min(totalMinutes, Math.round(trackedActiveMinutes));
    activeMinutes = Math.max(0, totalMinutes - idleMinutes);
    if (clampedTrackedActive <= totalMinutes - idleMinutes && idleMinutes === 0 && trackedActiveMinutes > 0) {
      activeMinutes = totalMinutes;
    }
  } else {
    activeMinutes = Math.max(0, totalMinutes - idleMinutes);
  }

  return { totalMinutes, activeMinutes, idleMinutes };
}

export function formatDurationCompact(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return '—';
  const total = Math.max(0, Math.round(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m}m`;
  return `${h}h ${m}m`;
}

export function formatDhakaTime12h(input: any): string {
  const ms = toEpochMs(input);
  if (!ms) return '—';
  try {
    return new Date(ms).toLocaleTimeString('en-US', {
      timeZone: DHAKA_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    const p = getDhakaParts(ms);
    const period = p.hour >= 12 ? 'PM' : 'AM';
    const h12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
    return `${String(h12).padStart(2, '0')}:${String(p.minute).padStart(2, '0')} ${period}`;
  }
}

export function formatDhakaFullDateTime(input: any): string {
  const ms = toEpochMs(input);
  if (!ms) return '—';
  try {
    return new Date(ms).toLocaleString('en-US', {
      timeZone: DHAKA_TIMEZONE,
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return `${getDhakaIsoDate(ms)} ${formatDhakaTime12h(ms)}`;
  }
}

export function getDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web Browser';
  const ua = navigator.userAgent || '';
  const os = /Windows/i.test(ua)
    ? 'Windows'
    : /Mac OS X|Macintosh/i.test(ua)
    ? 'Mac'
    : /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad/i.test(ua)
    ? 'iOS'
    : /Linux/i.test(ua)
    ? 'Linux'
    : 'Device';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua)
    ? 'Chrome'
    : /Firefox\//i.test(ua)
    ? 'Firefox'
    : /Safari\//i.test(ua)
    ? 'Safari'
    : 'Browser';
  return `${os} · ${browser}`;
}

export function getOrCreateTabDeviceId(): string {
  try {
    const key = 'sat_attendance_tab_device_id';
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `tab_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem(key, generated);
    return generated;
  } catch {
    return `tab_${Date.now()}`;
  }
}

export function getTodayAttendanceSummary(
  allUsers: UserProfile[],
  todayRecords: AttendanceRecord[],
  companySettings?: CompanySettings | null,
  nowMs: number = Date.now()
): {
  presentCount: number;
  absentCount: number;
  lateCount: number;
  totalMinutes: number;
  requiredActiveUsersCount: number;
} {
  const todayIso = getDhakaIsoDate(nowMs);
  const todays = todayRecords.filter((r) => r.date === todayIso);

  const presentUserIds = new Set<string>();
  const lateUserIds = new Set<string>();
  let totalMinutes = 0;

  for (const r of todays) {
    if (r.userId) presentUserIds.add(r.userId);
    if (r.isLate && r.userId) lateUserIds.add(r.userId);
    if (typeof r.durationMinutes === 'number' && Number.isFinite(r.durationMinutes)) {
      totalMinutes += Math.max(0, r.durationMinutes);
    } else if (r.checkOutTime === null && typeof r.checkInTime === 'number') {
      totalMinutes += Math.max(0, Math.round((nowMs - r.checkInTime) / 60000));
    }
  }

  const requiredUsers = allUsers.filter(
    (u) =>
      u.active !== false &&
      u.status !== 'pending_approval' &&
      u.status !== 'rejected' &&
      isUserAttendanceRequired(u, companySettings)
  );

  const absentCount = requiredUsers.filter((u) => !presentUserIds.has(u.id)).length;

  return {
    presentCount: presentUserIds.size,
    absentCount,
    lateCount: lateUserIds.size,
    totalMinutes,
    requiredActiveUsersCount: requiredUsers.length,
  };
}
