import React, { useState, useEffect, useMemo } from 'react';
import {
  AttendanceRecord,
  CompanySettings,
  PresenceRecord,
  UserProfile,
} from '../types';
import {
  getAllAttendanceRecords,
  getAllUsers,
  deleteAttendanceRecord,
  cleanupDuplicateSessions,
  cleanupOldAttendanceRecords,
  checkInOnBehalf,
  checkOutOnBehalf,
} from '../firebase/db';
import {
  getOwnAttendanceRecords,
  getPendingReviewAttendanceRecords,
  getWorkingPresenceOnce,
  reviewMissedCheckOut,
  subscribeToWorkingPresence,
} from '../firebase/attendance';
import { useLowDataMode, useQuotaGuardState } from '../firebase/quotaGuardConfig';
import { formatBrandBadgeMeta, isLegacySatCode } from '../utils/subBrands';
import {
  formatDhakaDateTimeInputValue,
  getDhakaDayRange,
  getDhakaDayStartMs,
  getDhakaIsoDate,
  getDhakaMonthRange,
} from '../utils/dhakaDate';
import {
  formatDhakaFullDateTime,
  formatDhakaTime12h,
  formatDurationCompact,
  getTodayAttendanceSummary,
  toEpochMs,
} from '../utils/attendanceLogic';
import { useDialog } from '../design-system';
import {
  Clock,
  Filter,
  Calendar,
  User,
  Trash2,
  ShieldAlert,
  Sparkles,
  LogIn,
  LogOut,
  CheckCircle,
  X,
  Users,
  RotateCcw,
  AlertCircle,
  CheckCircle2,
  AlertTriangle,
  Edit3,
  RefreshCw,
} from 'lucide-react';

interface AttendanceLogProps {
  user: UserProfile | null;
  companySettings?: CompanySettings | null;
}

function parseDhakaDateTimeInput(value: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec((value || '').trim());
  if (!m) return null;
  const dayStart = getDhakaDayStartMs(m[1]);
  return dayStart + Number(m[2]) * 3600000 + Number(m[3]) * 60000;
}

export default function AttendanceLog({ user, companySettings = null }: AttendanceLogProps) {
  const dialog = useDialog();
  const [logs, setLogs] = useState<AttendanceRecord[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [pendingReviews, setPendingReviews] = useState<AttendanceRecord[]>([]);
  const [workingPresence, setWorkingPresence] = useState<PresenceRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [purgingOld, setPurgingOld] = useState(false);
  const [dateFilter, setDateFilter] = useState('');
  const [userFilter, setUserFilter] = useState('');
  const [timeframeFilter, setTimeframeFilter] = useState<'all' | 'today' | 'this_month'>('this_month');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [behalfModal, setBehalfModal] = useState<{
    type: 'checkin' | 'checkout';
    targetUser: UserProfile;
    useCustomTime: boolean;
    customDateTime: string;
    submitting: boolean;
    error: string;
  } | null>(null);

  const [reviewModal, setReviewModal] = useState<{
    record: AttendanceRecord;
    action: 'approve' | 'edit';
    customOutDateTime: string;
    reason: string;
    submitting: boolean;
    error: string;
  } | null>(null);

  const isSuperAdmin = user?.role === 'superadmin' || (user?.role as string) === 'super_admin';

  const handleOpenBehalfModal = (type: 'checkin' | 'checkout', targetUser: UserProfile) => {
    setBehalfModal({
      type,
      targetUser,
      useCustomTime: false,
      customDateTime: formatDhakaDateTimeInputValue(),
      submitting: false,
      error: '',
    });
  };

  const handleBehalfSubmit = async () => {
    if (!behalfModal) return;
    setBehalfModal((prev) => (prev ? { ...prev, submitting: true, error: '' } : null));
    try {
      let customTime: number | undefined;
      if (behalfModal.useCustomTime) {
        const parsed = parseDhakaDateTimeInput(behalfModal.customDateTime);
        if (!parsed) {
          throw new Error('Please choose a valid Dhaka date & time.');
        }
        customTime = parsed;
      }
      const adminName = user?.name || user?.email || 'Super Admin';
      const adminId = user?.id || 'sys';

      if (behalfModal.type === 'checkin') {
        await checkInOnBehalf(behalfModal.targetUser.id, behalfModal.targetUser, adminId, adminName, customTime);
      } else {
        await checkOutOnBehalf(behalfModal.targetUser.id, behalfModal.targetUser, adminId, adminName, customTime);
      }

      setBehalfModal(null);
      setNotification({
        type: 'success',
        message: `${behalfModal.targetUser.name} has been checked ${behalfModal.type === 'checkin' ? 'in' : 'out'} successfully.`,
      });
      setTimeout(() => setNotification(null), 4000);
      await fetchUsers();
      await fetchLogs();
    } catch (err: any) {
      console.error(err);
      setBehalfModal((prev) => (prev ? { ...prev, submitting: false, error: err.message || 'Action failed.' } : null));
    }
  };

  const fetchUsers = async () => {
    if (!isSuperAdmin) return;
    try {
      const u = await getAllUsers();
      setUsers(u || []);
    } catch (err) {
      console.warn('Attendance users load notice:', err);
    }
  };

  const quotaGuard = useQuotaGuardState();
  const lowDataMode = useLowDataMode();
  const livePresenceAllowed =
    !quotaGuard.safeMode && !lowDataMode && quotaGuard.killSwitches.attendanceReports;

  const fetchPendingReviews = async () => {
    if (!isSuperAdmin || !quotaGuard.killSwitches.attendanceReports) {
      setPendingReviews([]);
      return;
    }
    const list = await getPendingReviewAttendanceRecords();
    setPendingReviews(list);
  };

  const fetchLogs = async (overrideTimeframe?: 'all' | 'today' | 'this_month') => {
    if (!user?.id) return;
    const tf = overrideTimeframe ?? timeframeFilter;
    setLoading(true);
    try {
      if (isSuperAdmin) {
        const range =
          tf === 'today'
            ? getDhakaDayRange()
            : tf === 'this_month'
            ? getDhakaMonthRange()
            : null;
        const records = await getAllAttendanceRecords(
          dateFilter || undefined,
          userFilter || undefined,
          {
            startMs: !dateFilter && range ? range.startMs : undefined,
            endMs: !dateFilter && range ? range.endMs : undefined,
            limitCount: 250,
          }
        );
        setLogs((records || []) as AttendanceRecord[]);
      } else {
        const own = await getOwnAttendanceRecords(user.id, 90);
        const filtered = own.filter((r) => !dateFilter || r.date === dateFilter);
        setLogs(filtered);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!user?.id) return;
    void fetchLogs();
    if (!isSuperAdmin) {
      setWorkingPresence([]);
      return;
    }

    void fetchUsers();
    if (quotaGuard.killSwitches.attendanceReports) {
      void fetchPendingReviews();
    }

    if (!livePresenceAllowed) {
      if (quotaGuard.killSwitches.attendanceReports) {
        getWorkingPresenceOnce()
          .then((list) => setWorkingPresence(list))
          .catch(() => {});
      }
      return;
    }

    const unsubPresence = subscribeToWorkingPresence((list) => {
      setWorkingPresence(list);
    });

    return () => {
      unsubPresence();
    };
  }, [user?.id, isSuperAdmin, livePresenceAllowed, quotaGuard.killSwitches.attendanceReports]);

  const handleOpenReviewModal = (record: AttendanceRecord, action: 'approve' | 'edit') => {
    const defaultMs = record.checkOutTime || record.lastSeenAtMs || record.checkInTime + 60000;
    setReviewModal({
      record,
      action,
      customOutDateTime: formatDhakaDateTimeInputValue(defaultMs),
      reason: '',
      submitting: false,
      error: '',
    });
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewModal || !user) return;
    const reason = reviewModal.reason.trim();
    if (!reason) {
      setReviewModal((prev) => (prev ? { ...prev, error: 'Please provide a reason for this review decision.' } : null));
      return;
    }

    let editedMs: number | undefined;
    if (reviewModal.action === 'edit') {
      const parsed = parseDhakaDateTimeInput(reviewModal.customOutDateTime);
      if (!parsed || parsed <= reviewModal.record.checkInTime) {
        setReviewModal((prev) =>
          prev ? { ...prev, error: 'Check-out time must be after check-in time.' } : null
        );
        return;
      }
      editedMs = parsed;
    }

    setReviewModal((prev) => (prev ? { ...prev, submitting: true, error: '' } : null));
    try {
      await reviewMissedCheckOut({
        attendanceId: reviewModal.record.id,
        action: reviewModal.action,
        editedCheckOutMs: editedMs,
        reason,
        actor: user,
      });
      setReviewModal(null);
      setNotification({
        type: 'success',
        message:
          reviewModal.action === 'edit'
            ? 'Missed check-out time updated and verified.'
            : 'Estimated check-out time approved.',
      });
      setTimeout(() => setNotification(null), 4000);
      await Promise.all([fetchPendingReviews(), fetchLogs()]);
    } catch (err: any) {
      setReviewModal((prev) =>
        prev ? { ...prev, submitting: false, error: err?.message || 'Review update failed.' } : null
      );
    }
  };

  const handleDelete = async (id: string) => {
    const ok = await dialog.confirm({
      title: 'Delete Attendance Record',
      message: 'Delete this attendance record? This cannot be undone.',
      confirmLabel: 'Delete',
      variant: 'danger',
    });
    if (!ok) return;
    setDeletingId(id);
    try {
      await deleteAttendanceRecord(id);
      setNotification({ type: 'success', message: 'Attendance record deleted.' });
      setTimeout(() => setNotification(null), 3000);
      await Promise.all([fetchLogs(), fetchPendingReviews()]);
    } catch (error) {
      console.error(error);
      setNotification({ type: 'error', message: 'Failed to delete attendance record.' });
    } finally {
      setDeletingId(null);
    }
  };

  const handleDuplicateCleanup = async () => {
    const ok = await dialog.confirm({
      title: 'Automated Session Cleanup',
      message: 'Run automated session cleanup? This will auto-close any duplicate open sessions.',
      confirmLabel: 'Run Cleanup',
      variant: 'warning',
    });
    if (!ok) return;
    setCleaning(true);
    try {
      const count = await cleanupDuplicateSessions();
      setNotification({ type: 'success', message: `Cleanup completed. Closed ${count} orphan open session(s).` });
      setTimeout(() => setNotification(null), 4000);
      await Promise.all([fetchLogs(), fetchUsers(), fetchPendingReviews()]);
    } catch (error) {
      console.error(error);
      setNotification({ type: 'error', message: 'Cleanup failed.' });
    } finally {
      setCleaning(false);
    }
  };

  const handleManualPurgeOldRecords = async () => {
    const ok = await dialog.confirm({
      title: 'Purge Old Attendance Records',
      message: '১ মাসের (৩০ দিনের) বেশি পুরনো সমস্ত অ্যাটেনডেন্স রেকর্ড মুছে ফেলতে চান? এটি মুছে নতুন মাস থেকে ফ্রেশ শুরু হবে।',
      confirmLabel: 'মুছে ফেলুন',
      variant: 'danger',
    });
    if (!ok) return;
    setPurgingOld(true);
    try {
      const res = await cleanupOldAttendanceRecords(30);
      if (res.deletedCount > 0) {
        setNotification({
          type: 'success',
          message: `১ মাসের পুরনো ${res.deletedCount} টি অ্যাটেনডেন্স রেকর্ড সফলভাবে মোছা হয়েছে!`,
        });
      } else {
        setNotification({
          type: 'success',
          message: '১ মাসের বেশি পুরনো কোনো অ্যাটেনডেন্স রেকর্ড নেই। বর্তমান রেকর্ডগুলো ৩০ দিনের সীমার মধ্যে আছে।',
        });
      }
      setTimeout(() => setNotification(null), 4000);
      await fetchLogs();
    } catch (e: any) {
      setNotification({ type: 'error', message: 'Purge failed: ' + (e.message || 'Error') });
    } finally {
      setPurgingOld(false);
    }
  };

  const currentMonthName = useMemo(() => {
    return new Date().toLocaleString('en-US', { timeZone: 'Asia/Dhaka', month: 'long', year: 'numeric' });
  }, []);

  const todayStr = useMemo(() => getDhakaIsoDate(), []);

  const todaySummary = useMemo(() => {
    return getTodayAttendanceSummary(users, logs, companySettings);
  }, [users, logs, companySettings]);

  // Filter logs by timeframe in client (Asia/Dhaka)
  const filteredLogs = useMemo(() => {
    const currentMonthStart = getDhakaMonthRange().startMs;

    return logs.filter((log) => {
      if (timeframeFilter === 'today') {
        if (log.date !== todayStr) return false;
      } else if (timeframeFilter === 'this_month') {
        if ((log.checkInTime || 0) < currentMonthStart) return false;
      }
      return true;
    });
  }, [logs, timeframeFilter, todayStr]);

  const activeSessionsCount = useMemo(() => {
    if (workingPresence.length > 0) return workingPresence.length;
    return users.filter((u) => u.currentSessionStatus === 'checked_in').length;
  }, [workingPresence, users]);

  return (
    <div className="w-full space-y-4 max-w-full">
      {/* Header Row */}
      <div className="bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[11px] font-mono font-bold text-amber-500 uppercase tracking-widest bg-amber-50 dark:bg-amber-950/30 px-2 py-0.5 rounded-md border border-amber-200/60 dark:border-amber-800">
              {isSuperAdmin ? 'Workforce Shift Desk' : 'My Shift History'}
            </span>
            <span className="text-[11px] font-mono font-bold bg-slate-900 text-amber-400 px-2.5 py-0.5 rounded-md">
              Asia/Dhaka (UTC+6)
            </span>
          </div>
          <div className="flex items-center gap-3 mt-1.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white tracking-tight">
              {isSuperAdmin ? 'Attendance Log & Shift History' : 'My Attendance Log'}
            </h1>
            <span className="text-xs font-mono font-bold bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 px-2.5 py-0.5 rounded-full border border-slate-200 dark:border-slate-700 tabular-nums">
              {filteredLogs.length} Records
            </span>
            {isSuperAdmin && activeSessionsCount > 0 && (
              <span className="text-xs font-mono font-bold bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 px-2.5 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-800 flex items-center gap-1.5 tabular-nums">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                {activeSessionsCount} Working Now
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-1">
            {isSuperAdmin
              ? 'Team shift check-ins/outs, manual on-behalf entry, and attendance history.'
              : 'Your personal check-in, check-out, and shift history records.'}
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={() => {
              void fetchLogs();
              if (isSuperAdmin) {
                void fetchUsers();
                void fetchPendingReviews();
                void getWorkingPresenceOnce().then(setWorkingPresence).catch(() => {});
              }
            }}
            disabled={loading}
            title="Refresh Attendance Logs"
            className="inline-flex items-center gap-1.5 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs py-2 px-3 rounded-xl border border-slate-200 dark:border-slate-700 transition cursor-pointer disabled:opacity-60"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin text-amber-500' : 'text-slate-500'} />
            <span>Refresh</span>
          </button>
          {isSuperAdmin && (
            <>
              <button
                onClick={handleManualPurgeOldRecords}
                disabled={purgingOld}
                title="১ মাসের বেশি পুরনো অ্যাটেনডেন্স রেকর্ড এখনই মুছুন"
                className="inline-flex items-center gap-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs py-2 px-3 rounded-xl border border-slate-200 transition cursor-pointer"
              >
                <RotateCcw size={13} className={purgingOld ? 'animate-spin text-amber-500' : 'text-slate-500'} />
                <span>{purgingOld ? 'ক্লিন হচ্ছে...' : '১ মাসের পুরনো মুছুন'}</span>
              </button>

              <button
                onClick={handleDuplicateCleanup}
                disabled={cleaning}
                title="অতিরিক্ত ডুপ্লিকেট ওপেন সেশন ক্লোজ করুন"
                className="inline-flex items-center gap-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 font-bold text-xs py-2 px-3 rounded-xl border border-amber-200 transition cursor-pointer"
              >
                {cleaning ? (
                  <div className="w-3 h-3 border-2 border-amber-600 border-t-transparent rounded-full animate-spin" />
                ) : (
                  <Sparkles size={13} className="text-amber-600" />
                )}
                <span>ডুপ্লিকেট ক্লিন</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Today Summary Banner */}
      {isSuperAdmin ? (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="bg-white dark:bg-slate-900 p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-800 shadow-xs flex items-center justify-between">
            <div>
              <span className="text-[10px] font-mono font-bold text-slate-400 uppercase block">Present Today</span>
              <span className="text-base font-black text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">{todaySummary.presentCount}</span>
            </div>
            <div className="w-8 h-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <CheckCircle size={16} />
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-800 shadow-xs flex items-center justify-between">
            <div>
              <span className="text-[10px] font-mono font-bold text-slate-400 uppercase block">Absent (Required)</span>
              <span className="text-base font-black text-slate-900 dark:text-white font-mono tabular-nums">{todaySummary.absentCount}</span>
            </div>
            <div className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center">
              <Users size={16} />
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-800 shadow-xs flex items-center justify-between">
            <div>
              <span className="text-[10px] font-mono font-bold text-slate-400 uppercase block">Late Today</span>
              <span className="text-base font-black text-amber-600 dark:text-amber-400 font-mono tabular-nums">{todaySummary.lateCount}</span>
            </div>
            <div className="w-8 h-8 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-600 dark:text-amber-400 flex items-center justify-center">
              <Clock size={16} />
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-800 shadow-xs flex items-center justify-between">
            <div>
              <span className="text-[10px] font-mono font-bold text-slate-400 uppercase block">Hours Today</span>
              <span className="text-base font-black text-slate-900 dark:text-white font-mono tabular-nums">
                {formatDurationCompact(todaySummary.totalMinutes)}
              </span>
            </div>
            <div className="w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <Calendar size={16} />
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-800 shadow-xs flex items-center justify-between">
            <div>
              <span className="text-[10px] font-mono font-bold text-slate-400 uppercase block">Pending Review</span>
              <span className={`text-base font-black font-mono tabular-nums ${pendingReviews.length > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500'}`}>
                {pendingReviews.length}
              </span>
            </div>
            <div className="w-8 h-8 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 flex items-center justify-center">
              <AlertTriangle size={16} />
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
          <div className="bg-white p-3.5 rounded-xl border border-slate-200/80 shadow-xs flex items-center justify-between">
            <div>
              <span className="text-[10px] font-mono font-bold text-slate-400 uppercase block">Current Cycle</span>
              <span className="text-sm font-black text-slate-900">{currentMonthName}</span>
            </div>
            <Calendar size={16} className="text-amber-500" />
          </div>
          <div className="bg-white p-3.5 rounded-xl border border-slate-200/80 shadow-xs flex items-center justify-between">
            <div>
              <span className="text-[10px] font-mono font-bold text-slate-400 uppercase block">My Hours Today</span>
              <span className="text-base font-black text-emerald-600 font-mono">
                {formatDurationCompact(
                  logs
                    .filter((l) => l.date === todayStr)
                    .reduce((acc, r) => acc + Number(r.durationMinutes || 0), 0)
                )}
              </span>
            </div>
            <Clock size={16} className="text-emerald-600" />
          </div>
          <div className="bg-white p-3.5 rounded-xl border border-slate-200/80 shadow-xs flex items-center justify-between">
            <div>
              <span className="text-[10px] font-mono font-bold text-slate-400 uppercase block">Late Check-Ins</span>
              <span className="text-base font-black text-amber-600 font-mono">
                {logs.filter((l) => l.isLate).length}
              </span>
            </div>
            <AlertTriangle size={16} className="text-amber-500" />
          </div>
        </div>
      )}

      {/* Notifications */}
      {notification && (
        <div
          className={`p-3 rounded-xl text-xs flex items-center gap-2 border ${
            notification.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {notification.type === 'success' ? (
            <CheckCircle2 size={15} className="text-emerald-500 shrink-0" />
          ) : (
            <AlertCircle size={15} className="text-red-500 shrink-0" />
          )}
          <span className="font-semibold">{notification.message}</span>
        </div>
      )}

      {/* SuperAdmin: Live Working Now Panel */}
      {isSuperAdmin && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xs border border-slate-200/80 dark:border-slate-800 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2.5">
            <div className="flex items-center gap-2">
              <Users size={15} className="text-emerald-600 dark:text-emerald-400" />
              <span className="text-xs font-bold text-slate-900 dark:text-white">
                Working Now (Live Presence)
              </span>
              <span className="text-[10px] font-mono font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 px-2 py-0.5 rounded-md tabular-nums">
                {workingPresence.length} Online
              </span>
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Updates from 5-minute visible heartbeats &amp; idle detection
            </span>
          </div>

          {workingPresence.length === 0 ? (
            <div className="py-4 text-center text-xs text-slate-400 italic">
              No staff members are currently checked in.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[600px] text-xs">
                <thead className="text-[10px] uppercase tracking-wider text-slate-400 font-bold border-b border-slate-100 dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-3">Name</th>
                    <th className="py-2 px-3">Role</th>
                    <th className="py-2 px-3">Checked In</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3">Last Seen</th>
                    <th className="py-2 pl-3 text-right">Active / Idle</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {workingPresence.map((p) => {
                    const lastSeenMs = p.lastSeenAtMs || toEpochMs(p.lastSeenAt) || p.checkedInAt;
                    const statusLabel =
                      p.status === 'idle' ? 'Idle' : p.status === 'locked' ? 'Locked' : 'Active';
                    const statusCls =
                      p.status === 'idle'
                        ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                        : p.status === 'locked'
                        ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                        : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800';
                    return (
                      <tr key={p.userId}>
                        <td className="py-2 pr-3 font-bold text-slate-900 dark:text-white">
                          <div>{p.userName || p.userId}</div>
                          {p.deviceLabel && (
                            <div className="text-[10px] font-normal text-slate-400">{p.deviceLabel}</div>
                          )}
                        </td>
                        <td className="py-2 px-3 capitalize text-slate-600 dark:text-slate-300">
                          {p.role || 'staff'}
                        </td>
                        <td className="py-2 px-3 font-mono tabular-nums text-slate-800 dark:text-slate-200">
                          {formatDhakaTime12h(p.checkedInAt)}
                        </td>
                        <td className="py-2 px-3">
                          <span className={`inline-block px-2 py-0.5 rounded-md border text-[10px] font-bold ${statusCls}`}>
                            {statusLabel}
                          </span>
                        </td>
                        <td className="py-2 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {formatDhakaTime12h(lastSeenMs)}
                        </td>
                        <td className="py-2 pl-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {formatDurationCompact(p.activeMinutes || 0)} / {formatDurationCompact(p.idleMinutes || 0)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SuperAdmin: Pending Review Missed Check-Outs Queue */}
      {isSuperAdmin && pendingReviews.length > 0 && (
        <div className="bg-rose-50/40 dark:bg-rose-950/20 rounded-2xl shadow-xs border border-rose-200 dark:border-rose-800/80 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-200/70 pb-2.5">
            <div className="flex items-center gap-2">
              <AlertTriangle size={15} className="text-rose-600" />
              <span className="text-xs font-bold text-rose-900">
                Pending Review — Forgotten / Auto-Closed Check-Outs
              </span>
              <span className="text-[10px] font-mono font-bold bg-rose-100 text-rose-800 px-2 py-0.5 rounded-md">
                {pendingReviews.length} Pending
              </span>
            </div>
            <span className="text-[11px] text-rose-700">
              Approve the estimated time or enter corrected check-out time with a reason.
            </span>
          </div>

          <div className="space-y-2">
            {pendingReviews.map((rec) => (
              <div
                key={rec.id}
                className="bg-white border border-rose-200/80 rounded-xl p-3 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-slate-900">{rec.userName}</span>
                    <span className="text-[10px] font-mono uppercase bg-slate-100 text-slate-600 px-1.5 py-0.2 rounded">
                      {rec.role}
                    </span>
                    <span className="text-[10px] font-mono font-bold text-slate-500">{rec.date}</span>
                    {rec.estimated && (
                      <span className="text-[10px] font-bold bg-amber-100 text-amber-800 px-1.5 py-0.2 rounded">
                        Estimated
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-600 font-mono">
                    In: <strong>{formatDhakaTime12h(rec.checkInTime)}</strong> &rarr; Closed:{' '}
                    <strong>{formatDhakaTime12h(rec.checkOutTime)}</strong> (
                    {formatDurationCompact(rec.durationMinutes)})
                  </div>
                  {rec.checkOutReason && (
                    <div className="text-[11px] text-slate-500 italic truncate">
                      Note: {rec.checkOutReason}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleOpenReviewModal(rec, 'approve')}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] cursor-pointer"
                  >
                    Approve Estimated
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenReviewModal(rec, 'edit')}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-black text-amber-400 font-bold text-[11px] cursor-pointer inline-flex items-center gap-1"
                  >
                    <Edit3 size={11} />
                    <span>Edit Time</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SuperAdmin Staff Session Management Board */}
      {isSuperAdmin && (
        <div className="bg-white rounded-2xl shadow-xs border border-slate-200/80 p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <Clock size={14} className="text-amber-500" />
                Staff Session Status &amp; Behalf Actions
              </span>
              <span className="text-[10px] font-mono font-bold bg-slate-100 text-slate-700 px-2 py-0.2 rounded-md">
                {users.length} Members
              </span>
            </div>
            <p className="text-[11px] text-slate-500">
              Superadmin live check-in and check-out control.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5">
            {users.map((u) => {
              const isCheckedIn = u.currentSessionStatus === 'checked_in';
              return (
                <div
                  key={u.id}
                  className="border border-slate-200 rounded-xl p-2.5 bg-slate-50/50 hover:bg-white transition shadow-2xs flex flex-col justify-between gap-2"
                >
                  <div className="flex justify-between items-start gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <div
                        className={`w-7 h-7 rounded-lg flex items-center justify-center font-bold text-xs font-mono shrink-0 ${
                          isCheckedIn ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-amber-400'
                        }`}
                      >
                        {u.name.charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <h4 className="font-bold text-slate-900 text-xs truncate" title={u.name}>
                          {u.name}
                        </h4>
                        <p className="text-[9px] text-slate-500 uppercase tracking-wider truncate font-mono">
                          {u.role} &bull;{' '}
                          {u.role === 'superadmin' || u.role === 'admin'
                            ? 'All Selling'
                            : (u.subBrandAccess || []).filter((b) => !isLegacySatCode(b)).join(', ') || 'All Selling'}
                        </p>
                      </div>
                    </div>

                    <span
                      className={`text-[9px] font-bold px-1.5 py-0.2 rounded-full uppercase tracking-wider shrink-0 flex items-center gap-1 border ${
                        isCheckedIn
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-slate-100 text-slate-600 border-slate-200'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          isCheckedIn ? 'bg-emerald-500' : 'bg-slate-400'
                        }`}
                      />
                      {isCheckedIn ? 'In' : 'Out'}
                    </span>
                  </div>

                  <div className="pt-1.5 border-t border-slate-200/60">
                    {isCheckedIn ? (
                      <button
                        type="button"
                        onClick={() => handleOpenBehalfModal('checkout', u)}
                        className="w-full py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-lg text-[11px] font-bold uppercase tracking-wider transition border border-rose-200 flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <LogOut size={11} /> Check Out On Behalf
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleOpenBehalfModal('checkin', u)}
                        className="w-full py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-lg text-[11px] font-bold uppercase tracking-wider transition border border-emerald-200 flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <LogIn size={11} /> Check In On Behalf
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Filter and Log Table */}
      <div className="bg-white rounded-2xl shadow-xs border border-slate-200/80 overflow-hidden w-full">
        <div className="p-3 border-b border-slate-200/80 flex flex-col md:flex-row gap-2.5 items-center justify-between bg-slate-50/50">
          <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
            <div className="flex bg-slate-100 p-0.5 rounded-xl border border-slate-200 shrink-0">
              <button
                onClick={() => {
                  setTimeframeFilter('all');
                  void fetchLogs('all');
                }}
                className={`px-2.5 py-1 text-xs font-bold rounded-lg transition cursor-pointer ${
                  timeframeFilter === 'all' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                Latest 250
              </button>
              <button
                onClick={() => {
                  setTimeframeFilter('today');
                  void fetchLogs('today');
                }}
                className={`px-2.5 py-1 text-xs font-bold rounded-lg transition cursor-pointer ${
                  timeframeFilter === 'today' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                Today
              </button>
              <button
                onClick={() => {
                  setTimeframeFilter('this_month');
                  void fetchLogs('this_month');
                }}
                className={`px-2.5 py-1 text-xs font-bold rounded-lg transition cursor-pointer ${
                  timeframeFilter === 'this_month' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                This Month
              </button>
            </div>

            <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-xl px-2 py-1 text-xs">
              <Calendar size={13} className="text-slate-400" />
              <input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="bg-transparent text-slate-800 text-xs focus:outline-hidden"
              />
              {dateFilter && (
                <button onClick={() => setDateFilter('')} className="text-slate-400 hover:text-slate-600">
                  <X size={12} />
                </button>
              )}
            </div>

            {isSuperAdmin && (
              <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-xl px-2 py-1 text-xs">
                <User size={13} className="text-slate-400" />
                <select
                  value={userFilter}
                  onChange={(e) => setUserFilter(e.target.value)}
                  className="bg-transparent text-slate-800 text-xs focus:outline-hidden"
                >
                  <option value="">All Staff</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.role})
                    </option>
                  ))}
                </select>
                {userFilter && (
                  <button onClick={() => setUserFilter('')} className="text-slate-400 hover:text-slate-600">
                    <X size={12} />
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 w-full md:w-auto justify-end">
            <button
              onClick={fetchLogs}
              className="bg-slate-900 text-white font-bold text-xs px-3 py-1.5 rounded-xl hover:bg-slate-800 transition flex items-center gap-1 shadow-2xs cursor-pointer"
            >
              <Filter size={12} /> Apply Filter
            </button>
          </div>
        </div>

        <div className="overflow-x-auto w-full">
          {loading ? (
            <div className="p-12 text-center flex flex-col items-center justify-center space-y-2">
              <div className="w-7 h-7 border-2 border-amber-400 border-t-transparent rounded-full animate-spin" />
              <span className="text-xs font-mono text-slate-400 uppercase tracking-widest">
                LOADING ATTENDANCE...
              </span>
            </div>
          ) : filteredLogs.length === 0 ? (
            <div className="p-12 text-center text-slate-400 flex flex-col items-center justify-center">
              <Clock size={32} className="text-slate-300 mb-1.5" />
              <span className="text-xs font-mono uppercase tracking-wider font-bold text-slate-600">
                No Attendance Records Found
              </span>
              <p className="text-xs text-slate-400 mt-1 max-w-sm">
                No shift entries found matching the selected filters for this monthly cycle.
              </p>
            </div>
          ) : (
            <table className="w-full text-left border-collapse min-w-[820px]">
              <thead className="bg-slate-50/80 text-[11px] uppercase text-slate-400 font-black tracking-wider border-b border-slate-200/80">
                <tr>
                  <th className="px-3.5 py-2.5">Staff Member</th>
                  <th className="px-3.5 py-2.5">Role &amp; Brand</th>
                  <th className="px-3.5 py-2.5">Date</th>
                  <th className="px-3.5 py-2.5">Check In</th>
                  <th className="px-3.5 py-2.5">Check Out</th>
                  <th className="px-3.5 py-2.5 text-right">Total / Active / Idle</th>
                  {isSuperAdmin && <th className="px-3.5 py-2.5 text-center">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="px-3.5 py-2.5 font-bold text-slate-900">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span>{log.userName}</span>
                        {log.isLate && (
                          <span className="text-[9px] bg-amber-100 text-amber-800 font-bold px-1.5 py-0.2 rounded border border-amber-200">
                            Late +{log.lateMinutes || 1}m
                          </span>
                        )}
                        {log.isManualEntry && (
                          <span className="text-[9px] bg-slate-100 text-slate-600 font-semibold px-1.5 py-0.2 rounded border border-slate-200">
                            Manual
                          </span>
                        )}
                        {log.reviewStatus === 'pending_review' && (
                          <span className="text-[9px] bg-rose-100 text-rose-700 font-bold px-1.5 py-0.2 rounded border border-rose-200">
                            Pending Review
                          </span>
                        )}
                        {log.reviewStatus === 'approved' && (
                          <span className="text-[9px] bg-emerald-50 text-emerald-700 font-bold px-1.5 py-0.2 rounded border border-emerald-200">
                            Verified
                          </span>
                        )}
                        {log.reviewStatus === 'edited' && (
                          <span className="text-[9px] bg-indigo-50 text-indigo-700 font-bold px-1.5 py-0.2 rounded border border-indigo-200">
                            Edited
                          </span>
                        )}
                      </div>
                      {log.deviceLabel && (
                        <div className="text-[10px] font-normal text-slate-400 mt-0.5">
                          {log.deviceLabel}
                        </div>
                      )}
                    </td>

                    <td className="px-3.5 py-2.5 font-medium text-slate-500">
                      <span className="capitalize">{log.role}</span> &bull;{' '}
                      <span className="font-mono font-bold text-slate-700">
                        {log.subBrand ? formatBrandBadgeMeta(log.subBrand).shortLabel : 'Parent HQ'}
                      </span>
                    </td>

                    <td className="px-3.5 py-2.5 font-mono text-slate-600">{log.date}</td>

                    <td className="px-3.5 py-2.5 font-mono text-emerald-600 font-bold">
                      <div>
                        {formatDhakaTime12h(log.checkInTime)}
                        {log.isManualEntry && log.checkedInBy && (
                          <div className="text-[9px] text-slate-400 font-normal mt-0.5">
                            By {log.checkedInBy}
                          </div>
                        )}
                      </div>
                    </td>

                    <td className="px-3.5 py-2.5 font-mono text-slate-600 font-bold">
                      {log.checkOutTime ? (
                        <div>
                          <span>{formatDhakaTime12h(log.checkOutTime)}</span>
                          {log.estimated && (
                            <span className="ml-1 text-[9px] font-sans bg-amber-50 text-amber-700 px-1 rounded border border-amber-200">
                              Est.
                            </span>
                          )}
                          {log.isManualEntry && log.checkedOutBy && (
                            <div className="text-[9px] text-slate-400 font-normal mt-0.5">
                              By {log.checkedOutBy}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-amber-700 dark:text-amber-300 text-[10px] uppercase font-bold bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded border border-amber-200 dark:border-amber-800">
                          Active
                        </span>
                      )}
                    </td>

                    <td className="px-3.5 py-2.5 font-mono text-right">
                      <div className="font-bold text-slate-800">
                        {formatDurationCompact(log.durationMinutes)}
                      </div>
                      {(log.activeMinutes !== undefined || log.idleMinutes !== undefined) && (
                        <div className="text-[10px] text-slate-400">
                          {formatDurationCompact(log.activeMinutes || 0)} active &middot;{' '}
                          {formatDurationCompact(log.idleMinutes || 0)} idle
                        </div>
                      )}
                    </td>

                    {isSuperAdmin && (
                      <td className="px-3.5 py-2.5 text-center">
                        <div className="inline-flex items-center gap-1">
                          {log.reviewStatus === 'pending_review' && (
                            <button
                              type="button"
                              onClick={() => handleOpenReviewModal(log, 'edit')}
                              className="p-1 text-amber-600 hover:bg-amber-50 rounded-lg transition cursor-pointer"
                              title="Review / Edit Check-Out"
                            >
                              <Edit3 size={13} />
                            </button>
                          )}
                          <button
                            onClick={() => handleDelete(log.id)}
                            disabled={deletingId === log.id}
                            className="p-1 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition disabled:opacity-50 cursor-pointer"
                            title="Delete Record"
                          >
                            {deletingId === log.id ? (
                              <div className="w-3.5 h-3.5 border-2 border-red-400 border-t-transparent rounded-full animate-spin" />
                            ) : (
                              <Trash2 size={13} />
                            )}
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Super Admin Review Modal */}
      {reviewModal && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitReview}
            className="bg-white rounded-2xl max-w-md w-full shadow-xl border border-slate-200 p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {reviewModal.action === 'edit'
                    ? 'Edit Check-Out Time & Approve'
                    : 'Approve Estimated Check-Out'}
                </h3>
                <p className="text-[11px] text-slate-500">
                  {reviewModal.record.userName} &bull; {reviewModal.record.date} (In:{' '}
                  {formatDhakaTime12h(reviewModal.record.checkInTime)})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReviewModal(null)}
                className="p-1 text-slate-400 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            {reviewModal.action === 'approve' ? (
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700">
                Approving estimated check-out at{' '}
                <strong className="font-mono">
                  {formatDhakaFullDateTime(reviewModal.record.checkOutTime)}
                </strong>
                .
              </div>
            ) : (
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  Verified Check-Out Time (Asia/Dhaka)
                </label>
                <input
                  type="datetime-local"
                  value={reviewModal.customOutDateTime}
                  onChange={(e) =>
                    setReviewModal((prev) => (prev ? { ...prev, customOutDateTime: e.target.value } : null))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-mono text-slate-900"
                  required
                />
              </div>
            )}

            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                Review Reason (Required for Audit Log) *
              </label>
              <textarea
                rows={2}
                value={reviewModal.reason}
                onChange={(e) =>
                  setReviewModal((prev) => (prev ? { ...prev, reason: e.target.value } : null))
                }
                placeholder="e.g. Confirmed departure time with staff"
                className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900"
                required
              />
            </div>

            {reviewModal.error && (
              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                {reviewModal.error}
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setReviewModal(null)}
                disabled={reviewModal.submitting}
                className="flex-1 py-2 rounded-xl border border-slate-200 text-slate-700 font-bold text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={reviewModal.submitting}
                className="flex-1 py-2 rounded-xl bg-slate-900 hover:bg-black text-amber-400 font-bold text-xs cursor-pointer disabled:opacity-50"
              >
                {reviewModal.submitting ? 'Saving...' : 'Confirm Review'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Behalf Confirmation Modal */}
      {behalfModal && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-xl border border-slate-200 overflow-hidden">
            <div className="p-4 space-y-3.5">
              <div className="flex justify-between items-start">
                <div className="flex items-center gap-2.5">
                  <div
                    className={`p-2 rounded-xl ${
                      behalfModal.type === 'checkin' ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'
                    }`}
                  >
                    {behalfModal.type === 'checkin' ? <LogIn size={18} /> : <LogOut size={18} />}
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      {behalfModal.type === 'checkin' ? 'Check In On Behalf' : 'Check Out On Behalf'}
                    </h3>
                    <p className="text-[11px] text-slate-500">Superadmin Manual Shift Action</p>
                  </div>
                </div>
                <button
                  onClick={() => setBehalfModal(null)}
                  className="p-1 text-slate-400 hover:bg-slate-50 rounded-lg"
                >
                  <X size={16} />
                </button>
              </div>

              {behalfModal.error && (
                <div className="p-2.5 bg-red-50 border border-red-100 text-red-700 text-xs font-semibold rounded-xl flex items-start gap-1.5">
                  <ShieldAlert size={14} className="mt-0.5 shrink-0" />
                  <span>{behalfModal.error}</span>
                </div>
              )}

              <p className="text-xs text-slate-600">
                Are you sure you want to {behalfModal.type === 'checkin' ? 'start' : 'end'} the shift for{' '}
                <strong className="text-slate-900">{behalfModal.targetUser.name}</strong>?
              </p>

              <div className="space-y-2">
                <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={behalfModal.useCustomTime}
                    onChange={(e) =>
                      setBehalfModal((prev) => (prev ? { ...prev, useCustomTime: e.target.checked } : null))
                    }
                    className="rounded border-slate-300 text-amber-500 focus:ring-amber-500"
                  />
                  Specify custom date &amp; time (Asia/Dhaka)
                </label>

                {behalfModal.useCustomTime && (
                  <div className="space-y-1">
                    <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                      Shift Date &amp; Time (Asia/Dhaka)
                    </label>
                    <input
                      type="datetime-local"
                      value={behalfModal.customDateTime}
                      onChange={(e) =>
                        setBehalfModal((prev) => (prev ? { ...prev, customDateTime: e.target.value } : null))
                      }
                      className="w-full bg-white border border-slate-200 rounded-xl px-3 py-1.5 text-xs text-slate-800 font-medium focus:outline-hidden focus:border-amber-400"
                    />
                  </div>
                )}
              </div>

              <div className="flex gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setBehalfModal(null)}
                  disabled={behalfModal.submitting}
                  className="flex-1 py-1.5 border border-slate-200 hover:bg-slate-50 text-slate-700 font-bold text-xs rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleBehalfSubmit}
                  disabled={behalfModal.submitting}
                  className={`flex-1 py-1.5 font-bold text-xs uppercase tracking-wider rounded-xl transition text-white flex items-center justify-center gap-1.5 shadow-xs ${
                    behalfModal.type === 'checkin' ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-rose-600 hover:bg-rose-500'
                  }`}
                >
                  {behalfModal.submitting ? (
                    <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  ) : behalfModal.type === 'checkin' ? (
                    <LogIn size={13} />
                  ) : (
                    <LogOut size={13} />
                  )}
                  Confirm
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

