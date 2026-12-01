import React, { useEffect, useRef, useState } from 'react';
import { BellRing, Clock, LogOut } from 'lucide-react';
import type { AttendanceSettings } from '../../types';
import {
  isPastShiftEnd,
  MAX_SHIFT_END_SNOOZES,
  SHIFT_END_REMINDER_INTERVAL_MS,
} from '../../utils/attendanceLogic';

interface ShiftEndBannerProps {
  checkedIn: boolean;
  userRole: string | undefined;
  attendanceSettings?: AttendanceSettings | null;
  serverOffsetMs: number;
  onRequestCheckOut: () => void;
}

function playShiftEndChime() {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, now); // D5
    osc.frequency.setValueAtTime(880, now + 0.14); // A5
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.48);
  } catch {}
}

export const ShiftEndBanner: React.FC<ShiftEndBannerProps> = ({
  checkedIn,
  userRole,
  attendanceSettings,
  serverOffsetMs,
  onRequestCheckOut,
}) => {
  const [shiftInfo, setShiftInfo] = useState<{
    pastEnd: boolean;
    endLabel: string;
    minutesPastEnd: number;
  }>({ pastEnd: false, endLabel: '07:00 PM', minutesPastEnd: 0 });
  const [snoozeCount, setSnoozeCount] = useState(0);
  const [snoozedUntilMs, setSnoozedUntilMs] = useState(0);
  const [notifPermission, setNotifPermission] = useState<string>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'denied'
  );
  const lastAlertAtRef = useRef<number>(0);
  const askedPermissionRef = useRef(false);

  useEffect(() => {
    if (!checkedIn) {
      setSnoozeCount(0);
      setSnoozedUntilMs(0);
      lastAlertAtRef.current = 0;
      return;
    }

    const evaluate = () => {
      const nowMs = Date.now() + serverOffsetMs;
      const evalRes = isPastShiftEnd(nowMs, userRole, attendanceSettings);
      setShiftInfo(evalRes);

      if (evalRes.pastEnd && Date.now() >= snoozedUntilMs) {
        if (
          typeof Notification !== 'undefined' &&
          Notification.permission === 'default' &&
          !askedPermissionRef.current
        ) {
          askedPermissionRef.current = true;
          Notification.requestPermission()
            .then((perm) => setNotifPermission(perm))
            .catch(() => {});
        }

        if (Date.now() - lastAlertAtRef.current >= SHIFT_END_REMINDER_INTERVAL_MS) {
          lastAlertAtRef.current = Date.now();
          playShiftEndChime();
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            try {
              new Notification('Shift Ended — Please Check Out', {
                body: `Your scheduled shift ended at ${evalRes.endLabel}. Please check out before leaving.`,
              });
            } catch {}
          }
        }
      }
    };

    evaluate();
    const id = window.setInterval(evaluate, 30000);
    return () => window.clearInterval(id);
  }, [checkedIn, userRole, attendanceSettings, serverOffsetMs, snoozedUntilMs]);

  if (!checkedIn || !shiftInfo.pastEnd) return null;
  const isSnoozed = Date.now() < snoozedUntilMs;
  if (isSnoozed) return null;

  const canSnooze = snoozeCount < MAX_SHIFT_END_SNOOZES;

  const handleSnooze = () => {
    if (!canSnooze) return;
    setSnoozeCount((c) => c + 1);
    setSnoozedUntilMs(Date.now() + SHIFT_END_REMINDER_INTERVAL_MS);
  };

  return (
    <div className="bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-800/80 px-4 lg:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="w-7 h-7 rounded-lg bg-amber-500/20 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
          <BellRing size={15} />
        </div>
        <div className="min-w-0">
          <span className="font-bold text-amber-900 dark:text-amber-200">
            Shift ended at {shiftInfo.endLabel} (Asia/Dhaka).
          </span>{' '}
          <span className="text-amber-800 dark:text-amber-300">
            Please remember to Check Out before closing the app.
          </span>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {typeof Notification !== 'undefined' && notifPermission === 'default' && (
          <button
            type="button"
            onClick={() => {
              Notification.requestPermission()
                .then((p) => setNotifPermission(p))
                .catch(() => {});
            }}
            className="px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 font-semibold cursor-pointer"
          >
            Enable Desktop Alert
          </button>
        )}

        {canSnooze && (
          <button
            type="button"
            onClick={handleSnooze}
            className="px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-slate-900 hover:bg-white border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 font-bold cursor-pointer inline-flex items-center gap-1"
          >
            <Clock size={12} />
            <span>Snooze 15 min ({MAX_SHIFT_END_SNOOZES - snoozeCount} left)</span>
          </button>
        )}

        <button
          type="button"
          onClick={onRequestCheckOut}
          className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold cursor-pointer inline-flex items-center gap-1.5 shadow-2xs"
        >
          <LogOut size={12} />
          <span>Check Out Now</span>
        </button>
      </div>
    </div>
  );
};
