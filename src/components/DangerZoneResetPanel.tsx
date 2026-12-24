import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  FileJson,
  FileSpreadsheet,
  Loader2,
  Lock,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Square,
  Search,
  Trash2,
} from 'lucide-react';
import {
  RESET_BACKUP_DEFAULT_READ_CAP,
  RESET_BACKUP_MAX_READ_CAP,
  RESET_COLLECTION_SPECS,
  RESET_PREVIEW_DEFAULT_READ_CAP,
  SPARK_SAFE_DAILY_DELETE_LIMIT,
  isBackupValidForPartB,
  type ResetActionCategory,
} from '../firebase/businessResetSchema';
import {
  estimatePreviewReadCount,
  formatResetPreviewReport,
  runBusinessDataBackup,
  runBusinessResetPreview,
  triggerFileDownload,
  type BackupFileArtifact,
  type BackupProgressState,
  type BackupRunResult,
  type ResetPreviewReport,
} from '../firebase/businessResetTool';
import {
  RESET_CONFIRM_PHRASE,
  RESET_DAILY_LIMIT_MESSAGE,
  RESET_PERMISSION_GUIDE_MESSAGE,
  checkResetWindowRulesStatus,
  clearSavedResetState,
  evaluateResetGates,
  forceBumpDataEpochForDangerZone,
  formatResetFinalReport,
  getDailyDeleteCount,
  loadSavedResetState,
  runBusinessDataResetEngine,
  resetAllBusinessCountersToStartFromOne,
  sendOwnerVerificationEmail,
  zeroDashboardSummaryAndCaches,
  type ResetEngineController,
  type ResetFinalReport,
  type ResetRulesCheckResult,
  type ResetSavedState,
} from '../firebase/businessResetEngine';
import { isPermanentSuperAdminEmail } from '../firebase/sessionProfile';
import type { CompanySettings, UserProfile } from '../types';

interface DangerZoneResetPanelProps {
  user: UserProfile | null;
  companySettings?: CompanySettings | null;
  databaseId?: string;
}

const CATEGORY_BADGE_MAP: Record<ResetActionCategory, { label: string; className: string }> = {
  keep: {
    label: 'KEEP',
    className:
      'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
  },
  partial: {
    label: 'PARTIAL',
    className:
      'bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/25',
  },
  delete: {
    label: 'DELETE',
    className:
      'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25',
  },
  reset: {
    label: 'RESET',
    className:
      'bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/25',
  },
};

export const DangerZoneResetPanel: React.FC<DangerZoneResetPanelProps> = ({
  user,
  companySettings,
  databaseId = 'ai-studio-6630a5d3-18da-424e-ba5b-db65e1dcfa41',
}) => {
  const [confirmEpochMode, setConfirmEpochMode] = useState<'force' | 'post_reset' | null>(null);
  const [runningEpochBump, setRunningEpochBump] = useState(false);
  const [epochStatusMsg, setEpochStatusMsg] = useState('');
  const [epochErrorMsg, setEpochErrorMsg] = useState('');
  const [postResetEpochApplied, setPostResetEpochApplied] = useState(false);

  const [backupCheckVersion, setBackupCheckVersion] = useState(0);
  const backupStatus = useMemo(
    () => isBackupValidForPartB(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [backupCheckVersion]
  );

  // Preview state
  const [previewReadCap, setPreviewReadCap] = useState<number>(RESET_PREVIEW_DEFAULT_READ_CAP);
  const [confirmPreviewOpen, setConfirmPreviewOpen] = useState(false);
  const [runningPreview, setRunningPreview] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [previewReport, setPreviewReport] = useState<ResetPreviewReport | null>(null);
  const [copiedReport, setCopiedReport] = useState(false);

  // Backup state
  const [backupReadCap, setBackupReadCap] = useState<number>(RESET_BACKUP_DEFAULT_READ_CAP);
  const [confirmBackupOpen, setConfirmBackupOpen] = useState(false);
  const [runningBackup, setRunningBackup] = useState(false);
  const [backupError, setBackupError] = useState('');
  const [backupProgress, setBackupProgress] = useState<BackupProgressState | null>(null);
  const [backupResult, setBackupResult] = useState<BackupRunResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const estimatedPreviewReads = useMemo(() => estimatePreviewReadCount(), []);
  const estimatedBackupReads = useMemo(() => {
    if (previewReport) {
      return Math.max(
        previewReport.totalWillDelete + previewReport.totalWillKeep + previewReport.totalWillReset + 50,
        RESET_COLLECTION_SPECS.length
      );
    }
    return backupReadCap;
  }, [previewReport, backupReadCap]);

  const handleRunPreview = async () => {
    setConfirmPreviewOpen(false);
    setRunningPreview(true);
    setPreviewError('');
    setCopiedReport(false);
    try {
      const report = await runBusinessResetPreview(user, { readCap: previewReadCap });
      setPreviewReport(report);
    } catch (err: any) {
      setPreviewError(err?.message || 'Dry-run preview failed.');
    } finally {
      setRunningPreview(false);
    }
  };

  // Part B deletion engine state
  const [noBackupAck, setNoBackupAck] = useState(false);
  const [typedPhrase, setTypedPhrase] = useState('');
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [resumeRequested, setResumeRequested] = useState(false);
  const [countdownSec, setCountdownSec] = useState(5);
  const [runningReset, setRunningReset] = useState(false);
  const [resetPaused, setResetPaused] = useState(false);
  const [resetError, setResetError] = useState('');
  const [savedResetState, setSavedResetState] = useState<ResetSavedState | null>(() => {
    const s = loadSavedResetState();
    return s && s.status !== 'completed' ? s : null;
  });
  const [liveResetState, setLiveResetState] = useState<ResetSavedState | null>(null);
  const [resetSpeed, setResetSpeed] = useState(0);
  const [finalReport, setFinalReport] = useState<ResetFinalReport | null>(null);
  const [copiedFinalReport, setCopiedFinalReport] = useState(false);
  const [dailyCounterVersion, setDailyCounterVersion] = useState(0);
  const [checkingRules, setCheckingRules] = useState(false);
  const [rulesCheckResult, setRulesCheckResult] = useState<ResetRulesCheckResult | null>(null);
  const [sendingVerification, setSendingVerification] = useState(false);
  const [verificationMsg, setVerificationMsg] = useState('');
  const [clearingDashboard, setClearingDashboard] = useState(false);
  const [clearDashboardMsg, setClearDashboardMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [resettingCounters, setResettingCounters] = useState(false);
  const [resetCountersMsg, setResetCountersMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const resetControllerRef = useRef<ResetEngineController | null>(null);

  const handleResetAllIdsToOne = async () => {
    setResettingCounters(true);
    setResetCountersMsg(null);
    try {
      const res = await resetAllBusinessCountersToStartFromOne(user);
      if (res.errors.length === 0) {
        setResetCountersMsg({
          ok: true,
          text: `All business IDs reset to start from 1! Next IDs: ${res.nextIds.join(' • ')}`,
        });
      } else {
        setResetCountersMsg({
          ok: false,
          text: `Done: ${res.resetItems.length}. Errors: ${res.errors.join(' | ')}`,
        });
      }
    } catch (err: any) {
      setResetCountersMsg({
        ok: false,
        text: err?.message || 'Failed to reset counters.',
      });
    } finally {
      setResettingCounters(false);
    }
  };

  const handleZeroDashboardAndCache = async () => {
    setClearingDashboard(true);
    setClearDashboardMsg(null);
    try {
      const res = await zeroDashboardSummaryAndCaches(user);
      setClearDashboardMsg({
        ok: true,
        text: `Dashboard reset to 0! Pending approval products kept: ${res.pendingProductsCount}. Caches cleared: ${res.cachesCleared}. Open Dashboard to verify.`,
      });
    } catch (err: any) {
      setClearDashboardMsg({
        ok: false,
        text: err?.message || 'Failed to clear dashboard summary & cache.',
      });
    } finally {
      setClearingDashboard(false);
    }
  };

  const handleCheckResetRules = async () => {
    setCheckingRules(true);
    setRulesCheckResult(null);
    setVerificationMsg('');
    try {
      const res = await checkResetWindowRulesStatus(user);
      setRulesCheckResult(res);
    } catch (err: any) {
      setRulesCheckResult({
        ready: false,
        email: String(user?.email || ''),
        emailVerified: false,
        message: err?.message || 'Could not check reset rules.',
      });
    } finally {
      setCheckingRules(false);
    }
  };

  const handleSendVerificationEmail = async () => {
    setSendingVerification(true);
    setVerificationMsg('');
    try {
      const res = await sendOwnerVerificationEmail(user);
      setVerificationMsg(res.message);
      if (res.alreadyVerified) {
        await handleCheckResetRules();
      }
    } catch (err: any) {
      setVerificationMsg(err?.message || 'Failed to send verification email.');
    } finally {
      setSendingVerification(false);
    }
  };

  const isOwnerOrSuperAdmin = useMemo(() => {
    if (!user) return false;
    const role = String(user.role || '').toLowerCase();
    return role === 'superadmin' || role === 'super_admin' || isPermanentSuperAdminEmail(user.email);
  }, [user]);

  const dailyDeleteInfo = useMemo(
    () => getDailyDeleteCount(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dailyCounterVersion, liveResetState?.deletesToday]
  );

  const gatesStatus = useMemo(
    () =>
      evaluateResetGates({
        isOwnerOrSuperAdmin,
        hasPreviewInSession: previewReport !== null,
        hasValidBackup24h: backupStatus.valid,
        noBackupAcknowledged: noBackupAck,
        typedPhrase,
      }),
    [isOwnerOrSuperAdmin, previewReport, backupStatus.valid, noBackupAck, typedPhrase]
  );

  const previewTotalsByStepId = useMemo(() => {
    const map: Record<string, number> = {};
    if (!previewReport) return map;
    for (const row of previewReport.rows) {
      if (typeof row.willDelete === 'number') {
        map[row.id] = row.willDelete;
      }
      if (row.subcollections) {
        for (const sub of row.subcollections) {
          if (typeof sub.count === 'number') {
            map[`${row.id}/${sub.subcollection}`] = sub.count;
          }
        }
      }
    }
    return map;
  }, [previewReport]);

  useEffect(() => {
    if (!confirmResetOpen) return;
    setCountdownSec(5);
    const timer = window.setInterval(() => {
      setCountdownSec((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [confirmResetOpen]);

  const copyTextSafe = async (text: string, onSuccess: () => void, onFail: (msg: string) => void) => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      onSuccess();
    } catch {
      onFail('Could not copy report to clipboard.');
    }
  };

  const handleCopyReport = async () => {
    if (!previewReport) return;
    await copyTextSafe(
      formatResetPreviewReport(previewReport),
      () => {
        setCopiedReport(true);
        setTimeout(() => setCopiedReport(false), 2500);
      },
      (msg) => setPreviewError(msg)
    );
  };

  const handleCopyFinalReport = async () => {
    if (!finalReport) return;
    await copyTextSafe(
      formatResetFinalReport(finalReport),
      () => {
        setCopiedFinalReport(true);
        setTimeout(() => setCopiedFinalReport(false), 2500);
      },
      (msg) => setResetError(msg)
    );
  };

  const handleRunBackup = async () => {
    setConfirmBackupOpen(false);
    setRunningBackup(true);
    setBackupError('');
    setBackupResult(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await runBusinessDataBackup(user, {
        readCap: backupReadCap,
        databaseId,
        signal: controller.signal,
        autoDownload: true,
        onProgress: (p) => setBackupProgress(p),
      });
      setBackupResult(res);
      setBackupCheckVersion((v) => v + 1);
    } catch (err: any) {
      setBackupError(err?.message || 'Full backup failed.');
    } finally {
      abortRef.current = null;
      setRunningBackup(false);
    }
  };

  const handleCancelBackup = () => {
    abortRef.current?.abort();
  };

  const handleSingleDownload = (artifact: BackupFileArtifact) => {
    triggerFileDownload(artifact);
  };

  const handleOpenConfirmReset = (resume: boolean) => {
    setResumeRequested(resume);
    setConfirmResetOpen(true);
  };

  const handleConfirmStartReset = async () => {
    if (countdownSec > 0) return;
    setConfirmResetOpen(false);
    setRunningReset(true);
    setResetPaused(false);
    setResetError('');
    setFinalReport(null);
    setCopiedFinalReport(false);

    // Pre-flight 1-read check so unverified email or unpublished temporary rules surface immediately
    try {
      const preCheck = await checkResetWindowRulesStatus(user);
      setRulesCheckResult(preCheck);
      if (!preCheck.ready) {
        setResetError(preCheck.message);
        setRunningReset(false);
        return;
      }
    } catch (err: any) {
      setResetError(err?.message || 'Could not verify reset rules before starting.');
      setRunningReset(false);
      return;
    }

    const controller: ResetEngineController = { paused: false, cancelled: false };
    resetControllerRef.current = controller;

    try {
      const report = await runBusinessDataResetEngine({
        user,
        gates: {
          isOwnerOrSuperAdmin,
          hasPreviewInSession: previewReport !== null,
          hasValidBackup24h: backupStatus.valid,
          noBackupAcknowledged: noBackupAck,
          typedPhrase,
        },
        estimatedTotalDeletes: previewReport?.totalWillDelete || savedResetState?.estimatedTotalDeletes || 0,
        resumeFromSaved: resumeRequested,
        controller,
        onProgress: (state, speed) => {
          setLiveResetState(state);
          setResetSpeed(speed);
        },
      });
      setFinalReport(report);
      setDailyCounterVersion((v) => v + 1);
      if (report.status === 'completed') {
        setSavedResetState(null);
      } else {
        const nextSaved = loadSavedResetState();
        setSavedResetState(nextSaved && nextSaved.status !== 'completed' ? nextSaved : null);
      }
    } catch (err: any) {
      setResetError(err?.message || 'Business reset failed.');
      const nextSaved = loadSavedResetState();
      setSavedResetState(nextSaved && nextSaved.status !== 'completed' ? nextSaved : null);
    } finally {
      resetControllerRef.current = null;
      setRunningReset(false);
      setResetPaused(false);
    }
  };

  const handleTogglePauseReset = () => {
    const ctrl = resetControllerRef.current;
    if (!ctrl) return;
    const nextPaused = !ctrl.paused;
    ctrl.paused = nextPaused;
    setResetPaused(nextPaused);
  };

  const handleCancelReset = () => {
    const ctrl = resetControllerRef.current;
    if (!ctrl) return;
    ctrl.cancelled = true;
    ctrl.paused = false;
    setResetPaused(false);
  };

  const handleDiscardSavedState = () => {
    clearSavedResetState();
    setSavedResetState(null);
    setLiveResetState(null);
  };

  const handleConfirmEpochBump = async () => {
    const mode = confirmEpochMode;
    setConfirmEpochMode(null);
    if (!mode) return;
    setRunningEpochBump(true);
    setEpochStatusMsg('');
    setEpochErrorMsg('');
    try {
      const res = await forceBumpDataEpochForDangerZone(user);
      if (mode === 'post_reset') {
        setPostResetEpochApplied(true);
      }
      setEpochStatusMsg(
        `Data epoch incremented (1 write at ${new Date(res.dataEpochAt).toLocaleString()}). All devices will clear local caches, IndexedDB persistence, and reload once.`
      );
    } catch (err: any) {
      setEpochErrorMsg(err?.message || 'Failed to increment dataEpoch on settings/company.');
    } finally {
      setRunningEpochBump(false);
    }
  };

  const activeProgressState = liveResetState || savedResetState;
  const totalEstForBar =
    activeProgressState?.estimatedTotalDeletes || previewReport?.totalWillDelete || 0;
  const totalProgressPct =
    totalEstForBar > 0 && activeProgressState
      ? Math.min(100, Math.round((activeProgressState.totalDeleted / totalEstForBar) * 100))
      : activeProgressState?.phase === 'done'
      ? 100
      : 0;
  const currentDeletesToday = activeProgressState?.deletesToday ?? dailyDeleteInfo.count;
  const dailyPct = Math.min(
    100,
    Math.round((currentDeletesToday / SPARK_SAFE_DAILY_DELETE_LIMIT) * 100)
  );

  return (
    <div className="space-y-5 animate-in fade-in duration-150">
      {/* Header Banner */}
      <div className="bg-rose-50/70 dark:bg-rose-950/25 border border-rose-200 dark:border-rose-800/70 rounded-2xl p-5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="text-[10px] font-mono font-bold text-rose-600 dark:text-rose-400 uppercase tracking-widest block">
              SECTION 08 • OWNER / SUPER ADMIN ONLY
            </span>
            <h3 className="text-base font-black text-slate-900 dark:text-white flex items-center gap-2 mt-0.5">
              <ShieldAlert size={18} className="text-rose-500" />
              Reset Business Data — Part A (Preview &amp; Backup) &amp; Part B (Deletion Engine)
            </h3>
          </div>
          <span className="px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold bg-slate-900 text-amber-400 border border-slate-800">
            4 GATES • 18,000/DAY SPARK CAP
          </span>
        </div>
        <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
          Keeps <code className="font-mono">pending_review</code> products (with images), users, settings (<code className="font-mono">company</code>, <code className="font-mono">rolePermissions</code>, <code className="font-mono">preOrderSettings</code>), subBrands, attributes, and Finance structure docs untouched. Resets counters and Finance balances to zero, and deletes all other business records children-first.
        </p>

        <div
          className={`mt-2 p-3 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
            backupStatus.valid
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-200'
              : 'bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200'
          }`}
        >
          <div className="flex items-center gap-2 font-semibold">
            {backupStatus.valid ? <CheckCircle2 size={15} /> : <Lock size={15} />}
            <span>
              {backupStatus.valid && backupStatus.meta
                ? `Valid backup found (${backupStatus.ageHours}h ago — ${backupStatus.meta.totalDocs} docs exported). Backup gate satisfied.`
                : 'No completed full backup in the last 24 hours in this browser. Download a backup OR check the explicit no-backup acknowledgment in Step 3.'}
            </span>
          </div>
          <span className="font-mono font-bold text-[11px]">
            Today: {currentDeletesToday.toLocaleString()} / {SPARK_SAFE_DAILY_DELETE_LIMIT.toLocaleString()} deletes
          </span>
        </div>
      </div>

      {/* Cross-Device Cache Refresh (Data Epoch) */}
      <div className="bg-white dark:bg-slate-900 border border-amber-300/80 dark:border-amber-800/70 rounded-2xl p-5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <span className="text-[10px] font-mono font-bold text-amber-700 dark:text-amber-400 uppercase tracking-widest block">
              CROSS-DEVICE CACHE SYNC • 1 WRITE, 0 READS
            </span>
            <h4 className="text-sm font-black text-slate-900 dark:text-white mt-0.5 flex items-center gap-2">
              <RefreshCw size={15} className="text-amber-600" />
              Force All Devices to Clear Cache (Data Epoch)
            </h4>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 leading-relaxed">
              Increments <code className="font-mono">dataEpoch</code> on <code className="font-mono">settings/company</code>. Every open or returning device (Admin, staff, owner) clears all local caches, in-memory caches, and Firestore IndexedDB cache, then reloads once.
            </p>
          </div>
          <div className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[11px] font-bold text-slate-700 dark:text-slate-200 shrink-0">
            Epoch: {typeof companySettings?.dataEpoch === 'number' ? companySettings.dataEpoch : 0}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setConfirmEpochMode('force')}
            disabled={runningEpochBump || runningReset}
            className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {runningEpochBump ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            <span>Force all devices to clear cache</span>
          </button>

          {!postResetEpochApplied && (typeof companySettings?.dataEpoch !== 'number' || companySettings.dataEpoch === 0) && (
            <button
              type="button"
              onClick={() => setConfirmEpochMode('post_reset')}
              disabled={runningEpochBump || runningReset}
              className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-400 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <CheckCircle2 size={13} />
              <span>Apply epoch after reset</span>
            </button>
          )}
        </div>

        {epochStatusMsg && (
          <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-300 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-200 font-semibold">
            {epochStatusMsg}
          </div>
        )}
        {epochErrorMsg && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-300 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 font-semibold">
            {epochErrorMsg}
          </div>
        )}
      </div>

      {/* Step 1: Dry-Run Preview */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
          <div>
            <span className="text-[10px] font-mono font-bold text-slate-500 uppercase tracking-widest block">
              STEP 1 • DRY-RUN COUNT PREVIEW
            </span>
            <h4 className="text-sm font-black text-slate-900 dark:text-white mt-0.5">
              Preview What Will Be Deleted, Kept &amp; Reset
            </h4>
            <p className="text-xs text-slate-500 mt-0.5">
              Uses <code className="font-mono">getCountFromServer</code> (~1 read per 1,000 docs) so normal previews consume only ~{estimatedPreviewReads} reads.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <label className="text-[11px] font-semibold text-slate-500">Read Cap</label>
            <input
              type="number"
              min={50}
              max={5000}
              value={previewReadCap}
              onChange={(e) =>
                setPreviewReadCap(Math.max(50, Math.min(5000, Number(e.target.value) || 500)))
              }
              className="w-20 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono font-bold"
            />
            <button
              type="button"
              onClick={() => setConfirmPreviewOpen(true)}
              disabled={runningPreview || runningBackup || runningReset}
              className="px-3.5 py-2 bg-slate-950 hover:bg-slate-900 text-amber-400 font-bold text-xs rounded-xl inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {runningPreview ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
              <span>{runningPreview ? 'Counting...' : 'Preview what will be deleted'}</span>
            </button>
          </div>
        </div>

        {previewError && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-200 font-semibold">
            {previewError}
          </div>
        )}

        {previewReport && (
          <div className="space-y-4">
            {/* KPI Summary Row */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-rose-50/70 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-800/60">
                <span className="text-[10px] font-bold uppercase text-rose-700 dark:text-rose-300 block">
                  Total Will Delete
                </span>
                <span className="font-mono font-black text-xl text-rose-800 dark:text-rose-200">
                  {previewReport.totalWillDelete.toLocaleString()}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/60">
                <span className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-300 block">
                  Total Will Keep
                </span>
                <span className="font-mono font-black text-xl text-emerald-800 dark:text-emerald-200">
                  {previewReport.totalWillKeep.toLocaleString()}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/60">
                <span className="text-[10px] font-bold uppercase text-amber-800 dark:text-amber-300 block">
                  Est. Days (20k/day Spark)
                </span>
                <span className="font-mono font-black text-xl text-amber-900 dark:text-amber-200">
                  {previewReport.estimatedSparkDays}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
                <span className="text-[10px] font-bold uppercase text-slate-500 block">
                  Reads Used / Cap
                </span>
                <span className="font-mono font-black text-xl text-slate-900 dark:text-white">
                  {previewReport.readsUsed} / {previewReport.readCap}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] text-slate-500">
                Note: <code className="font-mono">publicTracking</code> blocks listing by current rules; its exact count requires the temporary Part B rule.
              </div>
              <button
                type="button"
                onClick={() => void handleCopyReport()}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {copiedReport ? <ClipboardCheck size={13} className="text-emerald-600" /> : <Copy size={13} />}
                <span>{copiedReport ? 'Report Copied' : 'Copy report'}</span>
              </button>
            </div>

            {/* Pending Review Products Kept */}
            <div className="p-3.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/20 border border-sky-200 dark:border-sky-800/60 space-y-2">
              <div className="text-xs font-bold text-sky-900 dark:text-sky-200">
                Pending Approval Products That Will Be KEPT ({previewReport.pendingReviewTotalCount})
              </div>
              {previewReport.pendingReviewProducts.length > 0 ? (
                <div className="max-h-40 overflow-y-auto divide-y divide-sky-200/60 dark:divide-sky-800/50 text-xs">
                  {previewReport.pendingReviewProducts.map((p) => (
                    <div key={p.id} className="py-1.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white">{p.name}</span>
                      <span className="font-mono text-[11px] text-sky-800 dark:text-sky-300">
                        SKU: {p.sku}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[11px] text-sky-800 dark:text-sky-300">
                  No <code className="font-mono">pending_review</code> products found.
                </div>
              )}
            </div>

            {/* Full Collection Breakdown Table */}
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-700 rounded-xl">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 text-[10px] font-bold uppercase text-slate-500">
                  <tr>
                    <th className="py-2.5 px-3">Collection / Doc</th>
                    <th className="py-2.5 px-3">Scope</th>
                    <th className="py-2.5 px-3 text-right">Will Delete</th>
                    <th className="py-2.5 px-3 text-right">Will Keep</th>
                    <th className="py-2.5 px-3 text-right">Will Reset</th>
                    <th className="py-2.5 px-3">Notes / Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {previewReport.rows.map((row) => {
                    const badge = CATEGORY_BADGE_MAP[row.category];
                    return (
                      <React.Fragment key={row.id}>
                        <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                          <td className="py-2 px-3">
                            <div className="font-mono font-bold text-slate-900 dark:text-white">
                              {row.id}
                            </div>
                            <div className="text-[11px] text-slate-500">{row.label}</div>
                          </td>
                          <td className="py-2 px-3">
                            <span
                              className={`inline-block px-2 py-0.5 rounded border text-[10px] font-mono font-bold ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-right font-mono font-bold text-rose-700 dark:text-rose-300">
                            {row.willDelete === null ? '—' : row.willDelete.toLocaleString()}
                          </td>
                          <td className="py-2 px-3 text-right font-mono font-bold text-emerald-700 dark:text-emerald-300">
                            {row.willKeep === null ? '—' : row.willKeep.toLocaleString()}
                          </td>
                          <td className="py-2 px-3 text-right font-mono font-bold text-amber-700 dark:text-amber-300">
                            {row.willReset === null ? '—' : row.willReset.toLocaleString()}
                          </td>
                          <td className="py-2 px-3 text-[11px] text-slate-600 dark:text-slate-400">
                            {row.status === 'blocked_by_rules' && (
                              <span className="font-bold text-amber-700 dark:text-amber-300 mr-1">
                                [Blocked by rules]
                              </span>
                            )}
                            {row.note}
                          </td>
                        </tr>
                        {row.subcollections?.map((sub) => (
                          <tr
                            key={`${row.id}_${sub.subcollection}`}
                            className="bg-slate-50/40 dark:bg-slate-900/40 text-[11px]"
                          >
                            <td className="py-1.5 pl-7 pr-3 font-mono text-slate-600 dark:text-slate-400">
                              └─ {sub.subcollection}
                            </td>
                            <td className="py-1.5 px-3 text-slate-500">SUB</td>
                            <td className="py-1.5 px-3 text-right font-mono text-rose-600 dark:text-rose-300">
                              {sub.count === null ? 'Backup' : sub.count.toLocaleString()}
                            </td>
                            <td className="py-1.5 px-3 text-right font-mono text-slate-400">0</td>
                            <td className="py-1.5 px-3 text-right font-mono text-slate-400">0</td>
                            <td className="py-1.5 px-3 text-slate-500">{sub.note}</td>
                          </tr>
                        ))}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Step 2: Full Backup First */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
          <div>
            <span className="text-[10px] font-mono font-bold text-slate-500 uppercase tracking-widest block">
              STEP 2 • FULL BACKUP FIRST
            </span>
            <h4 className="text-sm font-black text-slate-900 dark:text-white mt-0.5">
              Download Full Backup (JSON + CSV/Excel + Manifest)
            </h4>
            <p className="text-xs text-slate-500 mt-0.5">
              Exports every collection (including <code className="font-mono">preOrders</code> subcollections, <code className="font-mono">hr_staff/reviews</code>, and kept reference collections) plus CSV &amp; Excel for orders, invoices, customers, suppliers, products, and ledger.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <label className="text-[11px] font-semibold text-slate-500">Read Cap</label>
            <input
              type="number"
              min={100}
              max={RESET_BACKUP_MAX_READ_CAP}
              value={backupReadCap}
              onChange={(e) =>
                setBackupReadCap(
                  Math.max(100, Math.min(RESET_BACKUP_MAX_READ_CAP, Number(e.target.value) || RESET_BACKUP_DEFAULT_READ_CAP))
                )
              }
              className="w-24 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono font-bold"
            />
            {runningBackup ? (
              <button
                type="button"
                onClick={handleCancelBackup}
                className="px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Square size={12} />
                <span>Cancel</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmBackupOpen(true)}
                disabled={runningPreview || runningReset}
                className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Download size={13} />
                <span>Download full backup</span>
              </button>
            )}
          </div>
        </div>

        {backupError && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-200 font-semibold">
            {backupError}
          </div>
        )}

        {backupProgress && (
          <div className="space-y-2 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
              <span>
                {backupProgress.phase === 'done'
                  ? 'Backup Complete'
                  : backupProgress.phase === 'cancelled'
                  ? 'Backup Cancelled'
                  : `Exporting ${backupProgress.currentCollection}`}
              </span>
              <span className="font-mono">
                {backupProgress.docsExported.toLocaleString()} docs • {backupProgress.readsUsed}/{backupProgress.readCap} reads ({backupProgress.percent}%)
              </span>
            </div>
            <div className="w-full h-2 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-500 transition-all duration-200"
                style={{ width: `${backupProgress.percent}%` }}
              />
            </div>
          </div>
        )}

        {backupResult && (
          <div className="space-y-3">
            <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-900 dark:text-emerald-200 font-semibold">
              {backupResult.cancelled
                ? 'Backup cancelled before completion (Part B 24h lock was NOT unlocked).'
                : backupResult.truncated
                ? `Backup stopped at read cap (${backupResult.readsUsed}/${backupResult.readCap}). Raise read cap and re-run for a complete backup.`
                : `Backup finished: ${backupResult.totalDocs.toLocaleString()} documents exported across ${backupResult.files.length} files (${backupResult.readsUsed} reads). Saved 24h completion timestamp & counts in localStorage.`}
            </div>

            {backupResult.blockedCollections.length > 0 && (
              <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-900 dark:text-amber-200">
                <AlertTriangle size={13} className="inline mr-1" />
                Skipped due to current <code className="font-mono">firestore.rules</code>: {backupResult.blockedCollections.join(', ')}.
              </div>
            )}

            <div className="max-h-56 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {backupResult.files.map((f) => (
                <button
                  key={f.fileName}
                  type="button"
                  onClick={() => handleSingleDownload(f)}
                  className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-left flex items-center justify-between gap-2 cursor-pointer text-xs"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    {f.format === 'csv' || f.format === 'xlsx' ? (
                      <FileSpreadsheet size={14} className="text-emerald-600 shrink-0" />
                    ) : (
                      <FileJson size={14} className="text-sky-600 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="font-mono font-bold truncate text-[11px]">{f.fileName}</div>
                      <div className="text-[10px] text-slate-500">
                        {f.format.toUpperCase()} • {f.recordCount.toLocaleString()} rows
                      </div>
                    </div>
                  </div>
                  <Download size={13} className="text-slate-400 shrink-0" />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Step 3: Execute Business Reset (Part B) */}
      <div className="bg-white dark:bg-slate-900 border-2 border-rose-300/80 dark:border-rose-800/80 rounded-2xl p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rose-100 dark:border-rose-900/50 pb-3">
          <div>
            <span className="text-[10px] font-mono font-bold text-rose-600 dark:text-rose-400 uppercase tracking-widest block">
              STEP 3 • PART B DELETION ENGINE (IRREVERSIBLE)
            </span>
            <h4 className="text-sm font-black text-slate-900 dark:text-white mt-0.5 flex items-center gap-2">
              <Trash2 size={15} className="text-rose-600" />
              Execute Business Data Reset
            </h4>
            <p className="text-xs text-slate-500 mt-0.5">
              Before running, temporarily publish <code className="font-mono">docs/firestore.rules.reset-window.txt</code> in Firebase Console, then restore normal <code className="font-mono">firestore.rules</code> immediately after completion.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleResetAllIdsToOne()}
              disabled={resettingCounters || runningReset}
              className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-sky-700 hover:bg-sky-600 text-white border border-sky-600 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {resettingCounters ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
              <span>{resettingCounters ? 'Resetting IDs…' : 'Reset All IDs to 1'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleZeroDashboardAndCache()}
              disabled={clearingDashboard || runningReset}
              className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-emerald-700 hover:bg-emerald-600 text-white border border-emerald-600 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {clearingDashboard ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
              <span>{clearingDashboard ? 'Clearing…' : 'Zero Dashboard & Clear Cache'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCheckResetRules()}
              disabled={checkingRules || runningReset}
              className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-slate-900 hover:bg-slate-800 text-amber-400 border border-slate-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {checkingRules ? <Loader2 size={12} className="animate-spin" /> : <ShieldAlert size={12} />}
              <span>{checkingRules ? 'Checking…' : 'Check reset rules (1 read)'}</span>
            </button>
            <span className="px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-200 border border-rose-300 dark:border-rose-800">
              BATCH ≤ 400 • MAX 18,000/DAY
            </span>
          </div>
        </div>

        {resetCountersMsg && (
          <div
            className={`p-3 rounded-xl border text-xs font-semibold ${
              resetCountersMsg.ok
                ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                : 'bg-rose-50 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200'
            }`}
          >
            {resetCountersMsg.text}
          </div>
        )}

        {clearDashboardMsg && (
          <div
            className={`p-3 rounded-xl border text-xs font-semibold ${
              clearDashboardMsg.ok
                ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                : 'bg-rose-50 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200'
            }`}
          >
            {clearDashboardMsg.text}
          </div>
        )}

        {rulesCheckResult && (
          <div
            className={`p-3 rounded-xl border text-xs font-semibold space-y-2 ${
              rulesCheckResult.ready
                ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                : 'bg-rose-50 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-start gap-2">
                {rulesCheckResult.ready ? (
                  <CheckCircle2 size={15} className="shrink-0 mt-0.5 text-emerald-600" />
                ) : (
                  <AlertTriangle size={15} className="shrink-0 mt-0.5 text-rose-600" />
                )}
                <span>{rulesCheckResult.message}</span>
              </div>
              {!rulesCheckResult.emailVerified &&
                rulesCheckResult.email.toLowerCase() === 'skyautomationtech@gmail.com' && (
                  <button
                    type="button"
                    onClick={() => void handleSendVerificationEmail()}
                    disabled={sendingVerification}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-amber-400 text-[11px] font-bold shrink-0 cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
                  >
                    {sendingVerification && <Loader2 size={12} className="animate-spin" />}
                    <span>{sendingVerification ? 'Sending…' : 'Send verification email'}</span>
                  </button>
                )}
            </div>
            {verificationMsg && (
              <div className="p-2 rounded-lg bg-white/80 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-[11px]">
                {verificationMsg}
              </div>
            )}
          </div>
        )}

        {/* Saved-state Resume Banner */}
        {savedResetState && !runningReset && (
          <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-amber-900 dark:text-amber-200 flex items-center gap-2">
                <RotateCcw size={14} />
                <span>
                  Incomplete reset saved ({savedResetState.status.replace(/_/g, ' ')}) —{' '}
                  {savedResetState.totalDeleted.toLocaleString()} deleted so far, paused at{' '}
                  <code className="font-mono">{savedResetState.currentStepId}</code>.
                </span>
              </div>
              <button
                type="button"
                onClick={handleDiscardSavedState}
                className="text-[11px] font-bold text-slate-600 dark:text-slate-300 underline cursor-pointer"
              >
                Discard saved state
              </button>
            </div>
            <p className="text-[11px] text-amber-800 dark:text-amber-300">
              {savedResetState.lastMessage} Complete the 4 gates below, then click <strong>Resume reset</strong>.
            </p>
          </div>
        )}

        {/* 4 Safety Gates Checklist */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div
            className={`p-3 rounded-xl border flex items-start gap-2.5 ${
              gatesStatus.gatePreview
                ? 'bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                : 'bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
            }`}
          >
            {gatesStatus.gatePreview ? (
              <CheckCircle2 size={15} className="shrink-0 mt-0.5 text-emerald-600" />
            ) : (
              <Lock size={15} className="shrink-0 mt-0.5 text-slate-400" />
            )}
            <div>
              <div className="font-bold">Gate 1: Preview ran in this session</div>
              <div className="text-[11px] opacity-85">
                {previewReport
                  ? `${previewReport.totalWillDelete.toLocaleString()} delete • ${previewReport.totalWillKeep.toLocaleString()} keep • ${previewReport.totalWillReset.toLocaleString()} reset`
                  : 'Click "Preview what will be deleted" in Step 1 first.'}
              </div>
            </div>
          </div>

          <div
            className={`p-3 rounded-xl border space-y-2 ${
              gatesStatus.gateBackupOrAck
                ? 'bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                : 'bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
            }`}
          >
            <div className="flex items-start gap-2.5">
              {gatesStatus.gateBackupOrAck ? (
                <CheckCircle2 size={15} className="shrink-0 mt-0.5 text-emerald-600" />
              ) : (
                <Lock size={15} className="shrink-0 mt-0.5 text-slate-400" />
              )}
              <div>
                <div className="font-bold">Gate 2: Backup &lt; 24h OR acknowledgment</div>
                <div className="text-[11px] opacity-85">
                  {backupStatus.valid
                    ? 'Valid backup verified in this browser.'
                    : 'Tick below if you intentionally skip the backup:'}
                </div>
              </div>
            </div>
            {!backupStatus.valid && (
              <label className="flex items-start gap-2 pl-6 cursor-pointer text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                <input
                  type="checkbox"
                  checked={noBackupAck}
                  onChange={(e) => setNoBackupAck(e.target.checked)}
                  disabled={runningReset}
                  className="mt-0.5 rounded border-rose-400"
                />
                <span>I do not need a backup, all this data may be lost forever</span>
              </label>
            )}
          </div>
        </div>

        {/* Gate 3: Exact Phrase Input */}
        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
              {gatesStatus.gatePhrase ? (
                <CheckCircle2 size={14} className="text-emerald-600" />
              ) : (
                <Lock size={14} className="text-slate-400" />
              )}
              Gate 3: Type the exact confirmation phrase
            </span>
            <code className="text-[10px] font-mono bg-slate-200 dark:bg-slate-900 px-2 py-0.5 rounded select-all">
              {RESET_CONFIRM_PHRASE}
            </code>
          </div>
          <input
            type="text"
            value={typedPhrase}
            onChange={(e) => setTypedPhrase(e.target.value)}
            disabled={runningReset}
            placeholder="Type or paste the exact phrase shown above here…"
            className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 rounded-lg px-3 py-2 text-xs font-mono font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-rose-500"
          />
        </div>

        {/* Run / Resume / Pause / Cancel Buttons */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-[11px] text-slate-500">
            Gate 4 opens a final summary dialog with a <strong>5-second countdown</strong> before deleting begins.
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {runningReset ? (
              <>
                <button
                  type="button"
                  onClick={handleTogglePauseReset}
                  className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {resetPaused ? <Play size={13} /> : <Pause size={13} />}
                  <span>{resetPaused ? 'Resume' : 'Pause'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleCancelReset}
                  className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Square size={12} />
                  <span>Cancel</span>
                </button>
              </>
            ) : (
              <>
                {savedResetState && (
                  <button
                    type="button"
                    onClick={() => handleOpenConfirmReset(true)}
                    disabled={!gatesStatus.allPassed || runningPreview || runningBackup}
                    className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <RotateCcw size={13} />
                    <span>Resume reset</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleOpenConfirmReset(false)}
                  disabled={!gatesStatus.allPassed || runningPreview || runningBackup}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <Trash2 size={13} />
                  <span>Run reset</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Error / Special Stop Alerts */}
        {resetError && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-300 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 font-semibold">
            {resetError}
          </div>
        )}

        {activeProgressState &&
          (activeProgressState.status === 'daily_limit_reached' ||
            activeProgressState.status === 'quota_exceeded') && (
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-400 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-100 font-bold flex items-start gap-2">
              <AlertTriangle size={15} className="shrink-0 mt-0.5 text-amber-600" />
              <span>{RESET_DAILY_LIMIT_MESSAGE}</span>
            </div>
          )}

        {activeProgressState?.status === 'permission_denied' && (
          <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-400 dark:border-rose-700 text-xs text-rose-900 dark:text-rose-100 font-bold flex items-start gap-2">
            <ShieldAlert size={15} className="shrink-0 mt-0.5 text-rose-600" />
            <span>{RESET_PERMISSION_GUIDE_MESSAGE}</span>
          </div>
        )}

        {/* Live Progress Panel */}
        {activeProgressState && (
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                {runningReset && !resetPaused && <Loader2 size={13} className="animate-spin text-rose-500" />}
                <span className="uppercase font-mono text-[10px] px-2 py-0.5 rounded bg-slate-900 text-amber-400">
                  {activeProgressState.status.replace(/_/g, ' ')}
                </span>
                <span>{activeProgressState.lastMessage}</span>
              </div>
              <div className="font-mono font-bold text-slate-700 dark:text-slate-200">
                {resetSpeed.toFixed(1)} deletes/sec • {activeProgressState.totalReads.toLocaleString()} reads
              </div>
            </div>

            {/* Total Progress Bar */}
            <div className="space-y-1">
              <div className="flex justify-between text-[11px] font-mono font-semibold">
                <span>Total Progress ({activeProgressState.phase.replace(/_/g, ' ')})</span>
                <span>
                  {activeProgressState.totalDeleted.toLocaleString()}
                  {totalEstForBar > 0 ? ` / ${totalEstForBar.toLocaleString()}` : ''} ({totalProgressPct}%)
                </span>
              </div>
              <div className="w-full h-2.5 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                <div
                  className="h-full bg-rose-600 transition-all duration-200"
                  style={{ width: `${totalProgressPct}%` }}
                />
              </div>
            </div>

            {/* Daily Spark Limit Bar */}
            <div className="space-y-1">
              <div className="flex justify-between text-[11px] font-mono">
                <span>Daily Spark Limit ({activeProgressState.dayKeyPacific} PT)</span>
                <span>
                  {currentDeletesToday.toLocaleString()} / {SPARK_SAFE_DAILY_DELETE_LIMIT.toLocaleString()} ({dailyPct}%)
                </span>
              </div>
              <div className="w-full h-2 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    dailyPct >= 90 ? 'bg-amber-500' : 'bg-sky-500'
                  }`}
                  style={{ width: `${dailyPct}%` }}
                />
              </div>
            </div>

            {/* Per-Collection Deleted Counts */}
            {Object.keys(activeProgressState.deletedByCollection).length > 0 && (
              <div className="max-h-48 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-100 dark:bg-slate-800 text-[10px] font-bold uppercase text-slate-500 sticky top-0">
                    <tr>
                      <th className="py-1.5 px-3">Collection / Subcollection</th>
                      <th className="py-1.5 px-3 text-right">Deleted / Est. Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                    {Object.entries(activeProgressState.deletedByCollection).map(([colKey, count]) => {
                      const estTotal = previewTotalsByStepId[colKey];
                      return (
                        <tr key={colKey}>
                          <td className="py-1.5 px-3">{colKey}</td>
                          <td className="py-1.5 px-3 text-right font-bold text-rose-700 dark:text-rose-300">
                            {count.toLocaleString()}
                            {typeof estTotal === 'number' ? ` / ${estTotal.toLocaleString()}` : ''}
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

        {/* Final Report & Post-Reset Checklist */}
        {finalReport && (
          <div
            className={`p-4 rounded-xl border space-y-3 text-xs ${
              finalReport.status === 'completed'
                ? 'bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-300 dark:border-emerald-800'
                : finalReport.status === 'permission_denied' || finalReport.status === 'error'
                ? 'bg-rose-50/70 dark:bg-rose-950/25 border-rose-300 dark:border-rose-800'
                : 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-300 dark:border-amber-800'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h5
                className={`font-black flex items-center gap-2 ${
                  finalReport.status === 'completed'
                    ? 'text-emerald-900 dark:text-emerald-200'
                    : finalReport.status === 'permission_denied' || finalReport.status === 'error'
                    ? 'text-rose-900 dark:text-rose-200'
                    : 'text-amber-900 dark:text-amber-200'
                }`}
              >
                {finalReport.status === 'completed' ? (
                  <CheckCircle2 size={16} />
                ) : (
                  <AlertTriangle size={16} />
                )}
                Final Reset Report — {finalReport.status.toUpperCase()}
              </h5>
              <button
                type="button"
                onClick={() => void handleCopyFinalReport()}
                className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {copiedFinalReport ? (
                  <ClipboardCheck size={13} className="text-emerald-600" />
                ) : (
                  <Copy size={13} />
                )}
                <span>{copiedFinalReport ? 'Copied' : 'Copy report'}</span>
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono">
              <div className="p-2.5 rounded-lg bg-white/80 dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800">
                <div className="text-[10px] text-slate-500">Total Deleted</div>
                <div className="font-black text-base text-rose-700 dark:text-rose-300">
                  {finalReport.totalDeleted.toLocaleString()}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-white/80 dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800">
                <div className="text-[10px] text-slate-500">Kept Pending</div>
                <div className="font-black text-base text-emerald-700 dark:text-emerald-300">
                  {finalReport.keptPendingCount}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-white/80 dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800">
                <div className="text-[10px] text-slate-500">Skipped (Changed)</div>
                <div className="font-black text-base text-sky-700 dark:text-sky-300">
                  {finalReport.skippedStatusChanged.length}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-white/80 dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800">
                <div className="text-[10px] text-slate-500">Caches Cleared</div>
                <div className="font-black text-base text-slate-900 dark:text-white">
                  {finalReport.cachesClearedCount}
                </div>
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-white/80 dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200">
              Data Epoch Incremented:{' '}
              <span className={finalReport.dataEpochBumped ? 'text-emerald-700 dark:text-emerald-300 font-black' : 'text-amber-700 dark:text-amber-300 font-black'}>
                {finalReport.dataEpochBumped
                  ? 'YES — all other devices will clear local caches & reload once'
                  : 'NO — click "Force all devices to clear cache" above to trigger refresh'}
              </span>
            </div>

            {finalReport.resetItems.length > 0 && (
              <div className="text-[11px] space-y-1">
                <div className="font-bold text-slate-800 dark:text-slate-200">Reset Actions Completed:</div>
                <ul className="list-disc pl-5 text-slate-700 dark:text-slate-300">
                  {finalReport.resetItems.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            )}

            {finalReport.skippedStatusChanged.length > 0 && (
              <div className="text-[11px] space-y-1 text-sky-900 dark:text-sky-200">
                <div className="font-bold">Skipped Products (changed to pending_review during run):</div>
                <ul className="list-disc pl-5">
                  {finalReport.skippedStatusChanged.map((s) => (
                    <li key={s.id}>
                      <code className="font-mono">{s.id}</code>
                      {s.name ? ` (${s.name})` : ''} — {s.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {finalReport.errors.length > 0 && (
              <div className="text-[11px] space-y-1 text-rose-800 dark:text-rose-200">
                <div className="font-bold">Warnings / Errors:</div>
                <ul className="list-disc pl-5">
                  {finalReport.errors.map((err, idx) => (
                    <li key={idx}>{err}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Post-Reset Checklist */}
            <div className="p-3 rounded-lg bg-amber-50/80 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 space-y-1.5 text-[11px] text-amber-950 dark:text-amber-100">
              <div className="font-black uppercase tracking-wider text-[10px]">
                Post-Reset Checklist (Do Right Now)
              </div>
              <ol className="list-decimal pl-5 space-y-1">
                <li>
                  <strong>Restore normal Firestore rules immediately:</strong> paste normal <code className="font-mono">firestore.rules</code> into Firebase Console → Rules and click Publish.
                </li>
                <li>Re-enter <strong>Finance Opening Balances</strong> in the Finance module.</li>
                <li>Verify <strong>City Bank</strong> and all wallet/cash account balances show <strong>0</strong>.</li>
                <li>Run <strong>Data Health Check (Section 5E)</strong> in Company Settings → Integrations.</li>
              </ol>
            </div>
          </div>
        )}
      </div>

      {/* Confirmation Dialogs */}
      {confirmPreviewOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl">
            <h4 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
              <Search size={16} className="text-amber-500" />
              Confirm Read-Only Dry-Run Preview
            </h4>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              This preview <strong>will read about {estimatedPreviewReads} documents</strong> (hard cap:{' '}
              <strong>{previewReadCap}</strong> reads) using count queries. Zero writes and zero deletes will be performed.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmPreviewOpen(false)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleRunPreview()}
                className="px-3.5 py-2 rounded-xl bg-slate-950 text-amber-400 text-xs font-bold cursor-pointer"
              >
                Start Preview
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmBackupOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl">
            <h4 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
              <Download size={16} className="text-emerald-600" />
              Confirm Full Backup Download
            </h4>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              This backup <strong>will read about {estimatedBackupReads.toLocaleString()} documents</strong> (hard cap:{' '}
              <strong>{backupReadCap.toLocaleString()}</strong> reads), paced smoothly to avoid tripping the circuit breaker.
              Zero writes and zero deletes will be performed. Allow multiple downloads if your browser prompts.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmBackupOpen(false)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleRunBackup()}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold cursor-pointer"
              >
                Start Backup Download
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Gate 4: Final Reset Confirmation Dialog with 5-second Countdown */}
      {confirmResetOpen && previewReport && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border-2 border-rose-500 rounded-2xl max-w-lg w-full p-5 space-y-4 shadow-2xl">
            <h4 className="text-sm font-black text-rose-700 dark:text-rose-400 flex items-center gap-2">
              <ShieldAlert size={18} />
              Final Confirmation — {resumeRequested ? 'Resume' : 'Start'} Business Reset
            </h4>

            <div className="grid grid-cols-3 gap-2 text-center font-mono text-xs">
              <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800">
                <div className="text-[10px] text-rose-600 dark:text-rose-300 font-bold">DELETE</div>
                <div className="font-black text-base text-rose-800 dark:text-rose-200">
                  {previewReport.totalWillDelete.toLocaleString()}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800">
                <div className="text-[10px] text-emerald-600 dark:text-emerald-300 font-bold">KEEP</div>
                <div className="font-black text-base text-emerald-800 dark:text-emerald-200">
                  {previewReport.totalWillKeep.toLocaleString()}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800">
                <div className="text-[10px] text-amber-700 dark:text-amber-300 font-bold">RESET</div>
                <div className="font-black text-base text-amber-900 dark:text-amber-200">
                  {previewReport.totalWillReset.toLocaleString()}
                </div>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 text-xs space-y-1.5">
              <div className="font-bold text-sky-900 dark:text-sky-200">
                Kept <code className="font-mono">pending_review</code> Products ({previewReport.pendingReviewTotalCount}):
              </div>
              {previewReport.pendingReviewProducts.length > 0 ? (
                <div className="max-h-32 overflow-y-auto divide-y divide-sky-200/60 dark:divide-sky-800/50 text-[11px]">
                  {previewReport.pendingReviewProducts.map((p) => (
                    <div key={p.id} className="py-1 flex justify-between gap-2">
                      <span className="font-semibold truncate">{p.name}</span>
                      <span className="font-mono shrink-0">{p.sku}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[11px] text-sky-800 dark:text-sky-300">
                  None found.
                </div>
              )}
            </div>

            <div className="text-[11px] text-rose-700 dark:text-rose-300 font-semibold leading-relaxed">
              This action permanently deletes business data in Firestore. Confirm that you have published{' '}
              <code className="font-mono">docs/firestore.rules.reset-window.txt</code> and will restore normal{' '}
              <code className="font-mono">firestore.rules</code> immediately after completion.
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmResetOpen(false)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmStartReset()}
                disabled={countdownSec > 0}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {countdownSec > 0
                  ? `Confirm & Start (${countdownSec}s)`
                  : 'Confirm & Start Reset'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Data Epoch Bump Confirmation Dialog */}
      {confirmEpochMode && (
        <div className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-amber-400 dark:border-amber-700 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl">
            <h4 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
              <RefreshCw size={16} className="text-amber-600" />
              {confirmEpochMode === 'post_reset'
                ? 'Apply Data Epoch After Reset'
                : 'Force All Devices to Clear Cache'}
            </h4>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              This performs <strong>1 write</strong> (0 reads) to increment{' '}
              <code className="font-mono">settings/company.dataEpoch</code>. Every open or returning device (including Admin and staff browsers) will clear all local caches, in-memory caches, and Firestore IndexedDB cache, then reload once and show <strong>&ldquo;Data refreshed&rdquo;</strong>.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmEpochMode(null)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmEpochBump()}
                className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer"
              >
                Confirm (1 write)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
