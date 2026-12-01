import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Info,
  LogIn,
  LogOut,
  ShieldAlert,
  Timer,
} from 'lucide-react';
import type {
  AttendanceCheckOutSummary,
  AttendanceRecord,
  CompanySettings,
  UserProfile,
} from '../../types';
import {
  formatDhakaDateTimeInputValue,
  getDhakaDayStartMs,
  getDhakaParts,
  DHAKA_TIMEZONE,
} from '../../utils/dhakaDate';
import {
  formatDhakaFullDateTime,
  formatDhakaTime12h,
  formatDurationCompact,
  getEffectiveWorkHours,
  hasSignificantClockDrift,
  toEpochMs,
} from '../../utils/attendanceLogic';

interface CheckInGateProps {
  user: UserProfile;
  companySettings: CompanySettings | null;
  serverOffsetMs: number;
  pendingMissedSession: AttendanceRecord | null;
  missedLastActiveMs?: number | null;
  checkInError: string | null;
  checkingIn: boolean;
  resolvingMissed: boolean;
  lastCheckOutSummary: AttendanceCheckOutSummary | null;
  onDismissSummary: () => void;
  onCheckIn: () => Promise<void>;
  onResolveMissed: (params: {
    mode: 'last_active' | 'manual';
    manualCheckOutMs?: number;
    reason?: string;
  }) => Promise<void>;
  onLogout: () => Promise<void>;
}

function getDhakaGreeting(hour: number): string {
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

export const CheckInGate: React.FC<CheckInGateProps> = ({
  user,
  companySettings,
  serverOffsetMs,
  pendingMissedSession,
  missedLastActiveMs,
  checkInError,
  checkingIn,
  resolvingMissed,
  lastCheckOutSummary,
  onDismissSummary,
  onCheckIn,
  onResolveMissed,
  onLogout,
}) => {
  const [nowMs, setNowMs] = useState(() => Date.now() + serverOffsetMs);
  const [resolveMode, setResolveMode] = useState<'last_active' | 'manual'>('last_active');
  const [manualInput, setManualInput] = useState(() =>
    formatDhakaDateTimeInputValue(Date.now() + serverOffsetMs)
  );
  const [manualReason, setManualReason] = useState('');
  const [resolveError, setResolveError] = useState('');

  useEffect(() => {
    setNowMs(Date.now() + serverOffsetMs);
    const id = window.setInterval(() => {
      setNowMs(Date.now() + serverOffsetMs);
    }, 1000);
    return () => window.clearInterval(id);
  }, [serverOffsetMs]);

  useEffect(() => {
    if (pendingMissedSession) {
      const baseMs =
        missedLastActiveMs ||
        toEpochMs(pendingMissedSession.lastSeenAtMs) ||
        pendingMissedSession.checkInTime + 60000;
      setManualInput(formatDhakaDateTimeInputValue(baseMs));
      setResolveMode('last_active');
      setManualReason('');
      setResolveError('');
    }
  }, [pendingMissedSession?.id, missedLastActiveMs]);

  const dhakaParts = useMemo(() => getDhakaParts(nowMs), [nowMs]);
  const greeting = getDhakaGreeting(dhakaParts.hour);
  const clockDrift = hasSignificantClockDrift(serverOffsetMs);
  const effectiveSchedule = useMemo(
    () => getEffectiveWorkHours(user.role, companySettings?.attendance),
    [user.role, companySettings?.attendance]
  );

  const formattedDate = useMemo(() => {
    try {
      return new Date(nowMs).toLocaleDateString('en-US', {
        timeZone: DHAKA_TIMEZONE,
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
      });
    } catch {
      return dhakaParts.isoDate;
    }
  }, [nowMs, dhakaParts.isoDate]);

  const formattedClock = useMemo(() => {
    try {
      return new Date(nowMs).toLocaleTimeString('en-US', {
        timeZone: DHAKA_TIMEZONE,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      });
    } catch {
      return formatDhakaTime12h(nowMs);
    }
  }, [nowMs]);

  const lastActiveDisplayMs = useMemo(() => {
    if (!pendingMissedSession) return null;
    return (
      missedLastActiveMs ||
      pendingMissedSession.lastSeenAtMs ||
      pendingMissedSession.checkInTime
    );
  }, [pendingMissedSession, missedLastActiveMs]);

  const parseDhakaDateTimeInput = (value: string): number | null => {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec((value || '').trim());
    if (!m) return null;
    const dayStart = getDhakaDayStartMs(m[1]);
    return dayStart + Number(m[2]) * 3600000 + Number(m[3]) * 60000;
  };

  const handleMissedSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingMissedSession || resolvingMissed) return;
    setResolveError('');
    if (resolveMode === 'manual') {
      const parsedMs = parseDhakaDateTimeInput(manualInput);
      if (!parsedMs || parsedMs <= pendingMissedSession.checkInTime) {
        setResolveError('Please enter a valid check-out time after your check-in time.');
        return;
      }
      if (!manualReason.trim()) {
        setResolveError('Please explain why you missed checking out.');
        return;
      }
      try {
        await onResolveMissed({
          mode: 'manual',
          manualCheckOutMs: parsedMs,
          reason: manualReason.trim(),
        });
      } catch (err: any) {
        setResolveError(err?.message || 'Could not resolve missed check-out.');
      }
      return;
    }

    try {
      await onResolveMissed({ mode: 'last_active' });
    } catch (err: any) {
      setResolveError(err?.message || 'Could not resolve missed check-out.');
    }
  };

  const logoSrc = companySettings?.logoUrl || '/sat_logo.jpg';
  const companyTitle = companySettings?.companyName || 'Sky Automation Tech';

  return (
    <div className="min-h-screen w-full bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col justify-center items-center p-4 sm:p-6">
      <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-xl overflow-hidden">
        {/* Brand Top Header */}
        <div className="p-6 sm:p-7 border-b border-slate-100 dark:border-slate-800 flex flex-col items-center text-center space-y-3">
          <div className="w-16 h-16 rounded-2xl bg-slate-900 border border-slate-700/80 p-1.5 shadow-md flex items-center justify-center overflow-hidden">
            <img
              src={logoSrc}
              alt={companyTitle}
              className="w-full h-full object-contain rounded-xl bg-white"
            />
          </div>
          <div>
            <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-amber-600 dark:text-amber-400">
              {companyTitle}
            </span>
            <h1 className="text-xl font-black text-slate-900 dark:text-white mt-0.5">
              {greeting}, {user.name}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 capitalize">
              Role: <span className="font-semibold text-slate-700 dark:text-slate-200">{user.role}</span> &bull; Shift {formatDhakaTime12h(getDhakaDayStartMs(dhakaParts.isoDate) + Number(effectiveSchedule.start.split(':')[0]) * 3600000 + Number(effectiveSchedule.start.split(':')[1]) * 60000)} – {formatDhakaTime12h(getDhakaDayStartMs(dhakaParts.isoDate) + Number(effectiveSchedule.end.split(':')[0]) * 3600000 + Number(effectiveSchedule.end.split(':')[1]) * 60000)}
            </p>
          </div>
        </div>

        {/* Live Dhaka Time */}
        <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-100 dark:border-slate-800 text-center">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            <Clock size={13} className="text-amber-500" />
            <span>Asia/Dhaka Standard Time</span>
          </div>
          <div className="text-3xl font-mono font-black tracking-tight text-slate-900 dark:text-white mt-1 tabular-nums">
            {formattedClock}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{formattedDate}</div>
        </div>

        <div className="p-6 space-y-4">
          {/* Clock Drift Warning */}
          {clockDrift && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-xs flex items-start gap-2">
              <AlertTriangle size={15} className="shrink-0 mt-0.5 text-amber-600" />
              <div>
                <p className="font-bold">Device clock is out of sync</p>
                <p className="text-[11px] mt-0.5 leading-snug">
                  Your computer or phone clock differs from server time by more than 5 minutes. Server timestamps are still used for attendance records.
                </p>
              </div>
            </div>
          )}

          {/* Post Check-Out Summary Banner */}
          {lastCheckOutSummary && !pendingMissedSession && (
            <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/70 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                  <Timer size={14} />
                  Today&apos;s Shift Summary ({lastCheckOutSummary.date})
                </span>
                <button
                  type="button"
                  onClick={onDismissSummary}
                  className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="bg-white/80 dark:bg-slate-900/70 rounded-xl p-2 border border-emerald-100 dark:border-emerald-900/50">
                  <span className="text-slate-500 block">Check In</span>
                  <span className="font-mono font-bold text-slate-900 dark:text-white">
                    {formatDhakaTime12h(lastCheckOutSummary.checkInTime)}
                  </span>
                </div>
                <div className="bg-white/80 dark:bg-slate-900/70 rounded-xl p-2 border border-emerald-100 dark:border-emerald-900/50">
                  <span className="text-slate-500 block">Check Out</span>
                  <span className="font-mono font-bold text-slate-900 dark:text-white">
                    {formatDhakaTime12h(lastCheckOutSummary.checkOutTime)}
                  </span>
                </div>
                <div className="bg-white/80 dark:bg-slate-900/70 rounded-xl p-2 border border-emerald-100 dark:border-emerald-900/50">
                  <span className="text-slate-500 block">Total Time</span>
                  <span className="font-mono font-bold text-emerald-700 dark:text-emerald-300">
                    {formatDurationCompact(lastCheckOutSummary.totalMinutes)}
                  </span>
                </div>
                <div className="bg-white/80 dark:bg-slate-900/70 rounded-xl p-2 border border-emerald-100 dark:border-emerald-900/50">
                  <span className="text-slate-500 block">Active Time</span>
                  <span className="font-mono font-bold text-slate-900 dark:text-white">
                    {formatDurationCompact(lastCheckOutSummary.activeMinutes)}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Unclosed Previous Session Dialog */}
          {pendingMissedSession ? (
            <form onSubmit={handleMissedSubmit} className="space-y-3.5">
              <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/70 text-xs space-y-1.5">
                <div className="font-bold text-rose-800 dark:text-rose-200 flex items-center gap-1.5">
                  <ShieldAlert size={15} className="shrink-0" />
                  <span>You did not check out</span>
                </div>
                <p className="text-rose-700 dark:text-rose-300 leading-relaxed">
                  You checked in on <span className="font-mono font-bold">{pendingMissedSession.date}</span> at{' '}
                  <span className="font-mono font-bold">
                    {formatDhakaTime12h(pendingMissedSession.checkInTime)}
                  </span>
                  . Last active at{' '}
                  <span className="font-mono font-bold">
                    {formatDhakaFullDateTime(lastActiveDisplayMs)}
                  </span>
                  .
                </p>
              </div>

              <div className="space-y-2 text-xs">
                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50">
                  <input
                    type="radio"
                    name="missed_mode"
                    checked={resolveMode === 'last_active'}
                    onChange={() => setResolveMode('last_active')}
                    className="mt-0.5 text-amber-500"
                  />
                  <div>
                    <div className="font-bold text-slate-900 dark:text-white">
                      Use last active time ({formatDhakaTime12h(lastActiveDisplayMs)})
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Recommended default. Marked as estimated for Super Admin review.
                    </div>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50">
                  <input
                    type="radio"
                    name="missed_mode"
                    checked={resolveMode === 'manual'}
                    onChange={() => setResolveMode('manual')}
                    className="mt-0.5 text-amber-500"
                  />
                  <div className="flex-1 space-y-2">
                    <div className="font-bold text-slate-900 dark:text-white">
                      Enter real check-out time
                    </div>
                    {resolveMode === 'manual' && (
                      <div className="space-y-2 pt-1">
                        <input
                          type="datetime-local"
                          value={manualInput}
                          onChange={(e) => setManualInput(e.target.value)}
                          className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white"
                          required
                        />
                        <textarea
                          rows={2}
                          value={manualReason}
                          onChange={(e) => setManualReason(e.target.value)}
                          placeholder="Reason required (e.g. Browser closed after shift ended)"
                          className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white"
                          required
                        />
                      </div>
                    )}
                  </div>
                </label>
              </div>

              {resolveError && (
                <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-medium">
                  {resolveError}
                </div>
              )}

              <button
                type="submit"
                disabled={resolvingMissed}
                className="w-full py-3.5 px-4 rounded-2xl bg-slate-900 hover:bg-black dark:bg-amber-400 dark:hover:bg-amber-300 text-white dark:text-slate-950 font-black text-sm tracking-wide transition cursor-pointer disabled:opacity-50 flex items-center justify-center gap-2 shadow-md"
              >
                {resolvingMissed ? 'Closing Previous Session...' : 'Close Missed Session & Continue'}
              </button>
            </form>
          ) : (
            <>
              {checkInError && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-start gap-2">
                  <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                  <span>{checkInError}</span>
                </div>
              )}

              <button
                type="button"
                onClick={() => void onCheckIn()}
                disabled={checkingIn}
                className="w-full py-4 px-5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-emerald-400 text-white font-black text-base tracking-wide transition shadow-lg shadow-emerald-600/20 flex items-center justify-center gap-2.5 cursor-pointer disabled:cursor-not-allowed"
              >
                {checkingIn ? (
                  <>
                    <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    <span>Checking In...</span>
                  </>
                ) : (
                  <>
                    <LogIn size={20} />
                    <span>Check In to Start Work</span>
                  </>
                )}
              </button>
            </>
          )}

          {/* Honest Web App Limitation Help Text */}
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/80 text-[11px] text-slate-600 dark:text-slate-400 flex items-start gap-2 leading-relaxed">
            <Info size={14} className="text-slate-400 shrink-0 mt-0.5" />
            <span>
              Web apps cannot stop a user from closing a browser tab or laptop. To protect shift accuracy, this workspace stays locked until you Check In, warns before closing while checked in, sends a 5-minute active heartbeat, and flags forgotten check-outs for Super Admin review.
            </span>
          </div>

          <div className="pt-1 flex justify-center">
            <button
              type="button"
              onClick={() => void onLogout()}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400 transition cursor-pointer py-1 px-2"
            >
              <LogOut size={13} />
              <span>Logout</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
