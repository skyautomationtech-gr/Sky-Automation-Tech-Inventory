import React from 'react';
import { CheckCircle2, Clock, LogOut, Timer, X } from 'lucide-react';
import type { AttendanceCheckOutSummary } from '../../types';
import {
  formatDhakaTime12h,
  formatDurationCompact,
} from '../../utils/attendanceLogic';

interface CheckOutConfirmModalProps {
  isOpen: boolean;
  checkedInAt: number | null;
  activeMinutes: number;
  idleMinutes: number;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}

export const CheckOutConfirmModal: React.FC<CheckOutConfirmModalProps> = ({
  isOpen,
  checkedInAt,
  activeMinutes,
  idleMinutes,
  submitting,
  onCancel,
  onConfirm,
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl p-5 space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
              <LogOut size={18} />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Confirm Check Out
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                End your work session now?
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1 rounded-lg cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/80 grid grid-cols-3 gap-2 text-center text-xs">
          <div>
            <span className="text-[10px] text-slate-500 block">Checked In</span>
            <span className="font-mono font-bold text-slate-900 dark:text-white">
              {checkedInAt ? formatDhakaTime12h(checkedInAt) : '—'}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-slate-500 block">Active</span>
            <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
              {formatDurationCompact(activeMinutes)}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-slate-500 block">Idle</span>
            <span className="font-mono font-bold text-amber-600 dark:text-amber-400">
              {formatDurationCompact(idleMinutes)}
            </span>
          </div>
        </div>

        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          Once you check out, the workspace will lock until you check in again.
        </p>

        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className="flex-1 py-2.5 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs cursor-pointer disabled:opacity-50"
          >
            Stay Working
          </button>
          <button
            type="button"
            onClick={() => void onConfirm()}
            disabled={submitting}
            className="flex-1 py-2.5 px-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
          >
            {submitting ? 'Checking Out...' : 'Check Out'}
          </button>
        </div>
      </div>
    </div>
  );
};

interface CheckOutSummaryModalProps {
  summary: AttendanceCheckOutSummary | null;
  onClose: () => void;
}

export const CheckOutSummaryModal: React.FC<CheckOutSummaryModalProps> = ({
  summary,
  onClose,
}) => {
  if (!summary) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl p-5 space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <CheckCircle2 size={20} />
          </div>
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              {summary.isAutoIdle ? 'Auto Checked Out (Idle)' : 'Checked Out Successfully'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Shift summary for {summary.date} (Asia/Dhaka)
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5 text-xs">
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/70">
            <span className="text-[10px] text-slate-500 flex items-center gap-1">
              <Clock size={11} /> Check-In Time
            </span>
            <span className="font-mono font-bold text-slate-900 dark:text-white mt-0.5 block">
              {formatDhakaTime12h(summary.checkInTime)}
            </span>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/70">
            <span className="text-[10px] text-slate-500 flex items-center gap-1">
              <Clock size={11} /> Check-Out Time
            </span>
            <span className="font-mono font-bold text-slate-900 dark:text-white mt-0.5 block">
              {formatDhakaTime12h(summary.checkOutTime)}
            </span>
          </div>
          <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/60">
            <span className="text-[10px] text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
              <Timer size={11} /> Total Time
            </span>
            <span className="font-mono font-black text-emerald-800 dark:text-emerald-200 mt-0.5 block text-sm">
              {formatDurationCompact(summary.totalMinutes)}
            </span>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/70">
            <span className="text-[10px] text-slate-500 block">Active / Idle</span>
            <span className="font-mono font-bold text-slate-900 dark:text-white mt-0.5 block text-sm">
              {formatDurationCompact(summary.activeMinutes)} / {formatDurationCompact(summary.idleMinutes)}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="w-full py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-black dark:bg-amber-400 dark:hover:bg-amber-300 text-white dark:text-slate-950 font-bold text-xs cursor-pointer"
        >
          Done
        </button>
      </div>
    </div>
  );
};
