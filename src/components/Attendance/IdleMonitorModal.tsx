import React, { useEffect, useRef, useState } from 'react';
import { Lock, Play, Timer } from 'lucide-react';
import type { PresenceStatus } from '../../types';
import { IDLE_WARNING_COUNTDOWN_SECONDS } from '../../utils/attendanceLogic';

interface IdleMonitorModalProps {
  enabled: boolean;
  idleTimeoutMinutes: number;
  autoCheckOutAfterIdleMinutes: number;
  initialActiveMinutes?: number;
  initialIdleMinutes?: number;
  onStatusChange: (
    status: PresenceStatus,
    activeMinutes: number,
    idleMinutes: number
  ) => void;
  onCountersUpdate: (activeMinutes: number, idleMinutes: number) => void;
  onAutoCheckOut: (activeMinutes: number, idleMinutes: number) => Promise<void>;
}

export const IdleMonitorModal: React.FC<IdleMonitorModalProps> = ({
  enabled,
  idleTimeoutMinutes,
  autoCheckOutAfterIdleMinutes,
  initialActiveMinutes = 0,
  initialIdleMinutes = 0,
  onStatusChange,
  onCountersUpdate,
  onAutoCheckOut,
}) => {
  const [phase, setPhase] = useState<'active' | 'warning' | 'locked'>('active');
  const [countdown, setCountdown] = useState(IDLE_WARNING_COUNTDOWN_SECONDS);

  const lastActivityRef = useRef<number>(Date.now());
  const lockedAtRef = useRef<number | null>(null);
  const activeMsRef = useRef<number>(Math.max(0, initialActiveMinutes) * 60000);
  const idleMsRef = useRef<number>(Math.max(0, initialIdleMinutes) * 60000);
  const lastTickRef = useRef<number>(Date.now());
  const phaseRef = useRef(phase);
  const autoCheckedOutTriggeredRef = useRef(false);

  phaseRef.current = phase;

  useEffect(() => {
    if (!enabled) {
      setPhase('active');
      lockedAtRef.current = null;
      autoCheckedOutTriggeredRef.current = false;
      return;
    }

    lastActivityRef.current = Date.now();
    lastTickRef.current = Date.now();
    activeMsRef.current = Math.max(activeMsRef.current, initialActiveMinutes * 60000);
    idleMsRef.current = Math.max(idleMsRef.current, initialIdleMinutes * 60000);
    autoCheckedOutTriggeredRef.current = false;

    const handleUserActivity = () => {
      if (phaseRef.current === 'locked') return; // Locked screen requires explicit Resume click
      lastActivityRef.current = Date.now();
    };

    const events: (keyof WindowEventMap)[] = [
      'mousemove',
      'mousedown',
      'keydown',
      'touchstart',
      'scroll',
    ];
    events.forEach((ev) => window.addEventListener(ev, handleUserActivity, { passive: true }));

    const interval = window.setInterval(() => {
      const now = Date.now();
      const delta = Math.max(0, Math.min(10000, now - lastTickRef.current));
      lastTickRef.current = now;

      const idleThresholdMs = Math.max(1, idleTimeoutMinutes) * 60000;
      const elapsedSinceActivity = now - lastActivityRef.current;

      if (phaseRef.current === 'locked' || phaseRef.current === 'warning') {
        idleMsRef.current += delta;
      } else if (elapsedSinceActivity < idleThresholdMs) {
        activeMsRef.current += delta;
      } else {
        idleMsRef.current += delta;
      }

      const activeMin = Math.round(activeMsRef.current / 60000);
      const idleMin = Math.round(idleMsRef.current / 60000);
      onCountersUpdate(activeMin, idleMin);

      if (phaseRef.current === 'active' && elapsedSinceActivity >= idleThresholdMs) {
        phaseRef.current = 'warning';
        setPhase('warning');
        setCountdown(IDLE_WARNING_COUNTDOWN_SECONDS);
        onStatusChange('idle', activeMin, idleMin);
      } else if (phaseRef.current === 'warning') {
        if (elapsedSinceActivity < idleThresholdMs) {
          // User moved mouse during countdown? Keep explicit button or let button confirm
        }
        setCountdown((prev) => {
          if (prev <= 1) {
            phaseRef.current = 'locked';
            lockedAtRef.current = now;
            setPhase('locked');
            onStatusChange('locked', activeMin, idleMin);
            return 0;
          }
          return prev - 1;
        });
      } else if (
        phaseRef.current === 'locked' &&
        autoCheckOutAfterIdleMinutes > 0 &&
        lockedAtRef.current &&
        !autoCheckedOutTriggeredRef.current
      ) {
        const autoLimitMs = autoCheckOutAfterIdleMinutes * 60000;
        if (now - lockedAtRef.current >= autoLimitMs) {
          autoCheckedOutTriggeredRef.current = true;
          void onAutoCheckOut(activeMin, idleMin);
        }
      }
    }, 1000);

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, handleUserActivity));
      window.clearInterval(interval);
    };
  }, [enabled, idleTimeoutMinutes, autoCheckOutAfterIdleMinutes]);

  const handleConfirmStillWorking = () => {
    lastActivityRef.current = Date.now();
    lockedAtRef.current = null;
    phaseRef.current = 'active';
    setPhase('active');
    setCountdown(IDLE_WARNING_COUNTDOWN_SECONDS);
    onStatusChange(
      'active',
      Math.round(activeMsRef.current / 60000),
      Math.round(idleMsRef.current / 60000)
    );
  };

  if (!enabled || phase === 'active') return null;

  if (phase === 'warning') {
    return (
      <div className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4">
        <div className="w-full max-w-sm bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 rounded-2xl shadow-2xl p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-amber-100 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
            <Timer size={24} />
          </div>
          <div>
            <h3 className="text-lg font-black text-slate-900 dark:text-white">
              Are you still working?
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              No activity detected for {idleTimeoutMinutes} minute(s). Locking workspace in{' '}
              <span className="font-mono font-bold text-amber-600 dark:text-amber-400">
                {countdown}s
              </span>
              .
            </p>
          </div>
          <button
            type="button"
            onClick={handleConfirmStillWorking}
            className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm cursor-pointer transition shadow-md"
          >
            Yes, I&apos;m Still Working
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl p-7 text-center space-y-5">
        <div className="w-14 h-14 rounded-2xl bg-slate-100 dark:bg-slate-800 text-amber-500 flex items-center justify-center mx-auto">
          <Lock size={26} />
        </div>
        <div>
          <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-amber-600 dark:text-amber-400">
            Session Locked Due to Inactivity
          </span>
          <h3 className="text-xl font-black text-slate-900 dark:text-white mt-1">
            You are still checked in
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
            Your idle time is being recorded separately. Click Resume when you return to work.
          </p>
        </div>
        <button
          type="button"
          onClick={handleConfirmStillWorking}
          className="w-full py-3.5 px-5 rounded-2xl bg-slate-900 hover:bg-black dark:bg-amber-400 dark:hover:bg-amber-300 text-white dark:text-slate-950 font-black text-sm cursor-pointer transition flex items-center justify-center gap-2 shadow-lg"
        >
          <Play size={16} />
          <span>Resume Working</span>
        </button>
      </div>
    </div>
  );
};
