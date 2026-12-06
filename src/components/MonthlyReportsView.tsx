import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  History,
  Info,
  Lock,
  Plus,
  RefreshCw,
  Share2,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  CompanySettings,
  MonthlyClosingDoc,
  MonthlyClosingDriftResult,
  MonthlyClosingReportData,
  MonthlyClosingVersionDoc,
  SubBrand,
  UserProfile,
} from '../types';
import {
  formatDhakaDateTime,
  formatDhakaMonthTitle,
  getDhakaMonthPrefix,
  shiftDhakaYearMonth,
} from '../utils/dhakaDate';
import { getSellingSubBrands } from '../utils/subBrands';
import { buildMonthlyClosingDocId } from '../utils/monthlyClosingCalc';
import {
  downloadMonthlyClosingPdf,
  downloadMonthlySummaryOnePagePdf,
  exportMonthlyClosingExcel,
  triggerBlobDownload,
} from '../utils/monthlyClosingExport';
import {
  checkClosedMonthsForDrift,
  generateAndSaveMonthlyClosing,
  generateCurrentMonthDraftData,
  listMonthlyClosings,
  listMonthlyClosingVersions,
  loadCurrentMonthDraftDataset,
  loadMonthlyClosingRawDataset,
  type MonthlyClosingDataset,
} from '../firebase/monthlyClosings';
import { isFeatureEnabled, useQuotaGuardConfig } from '../firebase/quotaGuardConfig';
import { useLowDataMode } from '../firebase/lowDataMode';
import { useToast } from '../design-system/Toast';

interface MonthlyReportsViewProps {
  user: UserProfile;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
  globalBrandFilter?: string;
  initialDocId?: string | null;
  onClearInitialDocId?: () => void;
}

const fmtBdt = (n: unknown): string => {
  const num = Number(n);
  const clean = Number.isFinite(num) ? num : 0;
  const abs = Math.abs(clean);
  const str = abs.toLocaleString('en-BD', {
    minimumFractionDigits: abs % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return clean < 0 ? `-৳${str}` : `৳${str}`;
};

const fmtPct = (n: unknown): string => {
  const num = Number(n);
  return `${(Number.isFinite(num) ? num : 0).toFixed(1)}%`;
};

const fmtBytes = (bytes?: number): string => {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

type ActiveModalState =
  | { type: 'none' }
  | { type: 'generate'; defaultYearMonth: string }
  | { type: 'regenerate'; docItem: MonthlyClosingDoc }
  | { type: 'share'; docItem: MonthlyClosingDoc };

export const MonthlyReportsView: React.FC<MonthlyReportsViewProps> = ({
  user,
  subBrands = [],
  companySettings = null,
  globalBrandFilter = 'ALL',
  initialDocId = null,
  onClearInitialDocId,
}) => {
  const toast = useToast();
  const sellingBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: false, companySettings }),
    [subBrands, companySettings]
  );

  const [brandScope, setBrandScope] = useState<string>(() => {
    if (!globalBrandFilter || globalBrandFilter === 'ALL' || globalBrandFilter === 'LEGACY_SAT') {
      return 'ALL';
    }
    return globalBrandFilter;
  });

  useEffect(() => {
    if (!globalBrandFilter || globalBrandFilter === 'ALL' || globalBrandFilter === 'LEGACY_SAT') {
      setBrandScope('ALL');
    } else {
      setBrandScope(globalBrandFilter);
    }
  }, [globalBrandFilter]);

  const quotaGuard = useQuotaGuardConfig();
  const lowDataMode = useLowDataMode();
  const autoDraftAllowed = quotaGuard.killSwitches.monthlyClosing && !lowDataMode && !quotaGuard.safeMode;

  const [loading, setLoading] = useState(true);
  const [checkingDrift, setCheckingDrift] = useState(false);
  const [closings, setClosings] = useState<MonthlyClosingDoc[]>([]);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [draftReport, setDraftReport] = useState<MonthlyClosingReportData | null>(null);
  const cachedDatasetRef = React.useRef<MonthlyClosingDataset | null>(null);
  const [driftMap, setDriftMap] = useState<Record<string, MonthlyClosingDriftResult>>({});

  // Progress & busy action tracking
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [progressPct, setProgressPct] = useState<number>(0);

  // Detail modal state
  const [detailTarget, setDetailTarget] = useState<{
    title: string;
    report: MonthlyClosingReportData;
    closingDoc?: MonthlyClosingDoc;
  } | null>(null);
  const [versionsList, setVersionsList] = useState<MonthlyClosingVersionDoc[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [viewingVersion, setViewingVersion] = useState<MonthlyClosingVersionDoc | null>(null);

  // Modals: Generate now / Regenerate / Share
  const [modalState, setModalState] = useState<ActiveModalState>({ type: 'none' });
  const [generateYmInput, setGenerateYmInput] = useState<string>(() =>
    shiftDhakaYearMonth(getDhakaMonthPrefix(Date.now()), -1)
  );
  const [reasonInput, setReasonInput] = useState<string>('');
  const [reasonError, setReasonError] = useState<string | null>(null);

  const lastClosedYearMonth = useMemo(
    () => shiftDhakaYearMonth(getDhakaMonthPrefix(Date.now()), -1),
    []
  );

  const pastMonthOptions = useMemo(() => {
    const list: Array<{ yearMonth: string; label: string }> = [];
    for (let i = 0; i < 18; i++) {
      const ym = shiftDhakaYearMonth(lastClosedYearMonth, -i);
      list.push({ yearMonth: ym, label: `${formatDhakaMonthTitle(ym)} (${ym})` });
    }
    return list;
  }, [lastClosedYearMonth]);

  const loadReportsAndDraft = useCallback(
    async (options?: { forceReloadDraft?: boolean; includeDraft?: boolean }, isCancelled?: () => boolean) => {
      const forceReloadDraft = Boolean(options?.forceReloadDraft);
      const shouldLoadDraft =
        options?.includeDraft !== undefined
          ? options.includeDraft
          : isFeatureEnabled('monthlyClosing') && !lowDataMode;

      setLoading(true);
      setArchiveError(null);
      try {
        const currentYm = getDhakaMonthPrefix(Date.now());
        const closingsPromise = listMonthlyClosings(brandScope, 60);
        const datasetPromise = shouldLoadDraft
          ? !forceReloadDraft && cachedDatasetRef.current
            ? Promise.resolve(cachedDatasetRef.current)
            : loadCurrentMonthDraftDataset(currentYm, forceReloadDraft)
          : Promise.resolve(null);

        const [closingsRes, datasetRes] = await Promise.allSettled([
          closingsPromise,
          datasetPromise,
        ]);

        if (isCancelled?.()) return;

        if (datasetRes.status === 'fulfilled' && datasetRes.value) {
          cachedDatasetRef.current = datasetRes.value;
          const draftRes = await generateCurrentMonthDraftData({
            brandScope,
            dataset: datasetRes.value,
          });
          if (!isCancelled?.()) {
            setDraftReport(draftRes.reportData);
          }
        } else if (datasetRes.status === 'rejected') {
          toast.error(datasetRes.reason?.message || 'Failed to compute current month summary.');
        }

        if (closingsRes.status === 'fulfilled') {
          const savedList = closingsRes.value;
          if (!isCancelled?.()) {
            setClosings(savedList);
            // Use stored drift metadata inside MonthlyClosingDoc without auto-scanning 16 collections;
            // full drift recalculation runs ONLY when Super Admin clicks "Verify Changes".
            const storedDrift: Record<string, MonthlyClosingDriftResult> = {};
            savedList.forEach((c) => {
              if (c.driftDetected) {
                storedDrift[c.id] = {
                  changed: true,
                  checkedAt: c.driftCheckedAt || c.latestGeneratedAt || Date.now(),
                  diffs: c.driftDiffs || [],
                };
              }
            });
            setDriftMap(storedDrift);
          }
        } else {
          const errMsg =
            closingsRes.reason?.message || 'Unable to load closed monthly reports archive.';
          if (!isCancelled?.()) {
            setClosings([]);
            setDriftMap({});
            setArchiveError(errMsg);
          }
        }
      } catch (err: any) {
        if (!isCancelled?.()) {
          toast.error(err?.message || 'Failed to load monthly closing reports.');
        }
      } finally {
        if (!isCancelled?.()) {
          setLoading(false);
        }
      }
    },
    [brandScope, lowDataMode]
  );

  useEffect(() => {
    let cancelled = false;
    void loadReportsAndDraft(undefined, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadReportsAndDraft]);

  const openClosingDetails = useCallback(
    async (docItem: MonthlyClosingDoc) => {
      setViewingVersion(null);
      setDetailTarget({
        title: `${docItem.monthTitle} — ${docItem.brandScopeLabel}`,
        report: docItem.reportData,
        closingDoc: docItem,
      });
      setLoadingVersions(true);
      try {
        const vers = await listMonthlyClosingVersions(docItem.id);
        setVersionsList(vers);
      } catch {
        setVersionsList([]);
      } finally {
        setLoadingVersions(false);
      }
    },
    []
  );

  // Open specific month if navigated from notification
  useEffect(() => {
    if (!initialDocId || closings.length === 0) return;
    const match = closings.find((c) => c.id === initialDocId);
    if (match) {
      void openClosingDetails(match);
      onClearInitialDocId?.();
    }
  }, [initialDocId, closings, openClosingDetails, onClearInitialDocId]);

  const handleRunDriftCheck = async () => {
    setCheckingDrift(true);
    try {
      const freshDataset = await loadMonthlyClosingRawDataset(true);
      cachedDatasetRef.current = freshDataset;
      const savedList = await listMonthlyClosings(brandScope, 60);
      setClosings(savedList);
      const draftRes = await generateCurrentMonthDraftData({
        brandScope,
        dataset: freshDataset,
      });
      setDraftReport(draftRes.reportData);

      const drift = await checkClosedMonthsForDrift({
        closings: savedList,
        dataset: freshDataset,
        persistFlags: true,
      });
      setDriftMap(drift);

      const changedCount = Object.values(drift).filter((d) => d.changed).length;
      if (changedCount > 0) {
        toast.warning(`${changedCount} closed month(s) detected post-closing edits.`);
      } else {
        toast.success('All closed monthly reports match current ledger records.');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to verify closed reports.');
    } finally {
      setCheckingDrift(false);
    }
  };

  const handleGenerateOrRegenerateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const isRegen = modalState.type === 'regenerate';
    const targetYm =
      modalState.type === 'generate'
        ? generateYmInput
        : modalState.type === 'regenerate'
        ? modalState.docItem.yearMonth
        : '';

    if (!targetYm) return;
    if (targetYm > lastClosedYearMonth) {
      setReasonError('Only closed past months can be finalized. Use the Draft row for the current month.');
      return;
    }

    const trimmedReason = reasonInput.trim();
    if (isRegen && trimmedReason.length < 3) {
      setReasonError('Please enter a brief audit reason (at least 3 characters) to regenerate.');
      return;
    }

    setReasonError(null);
    const busyKey = buildMonthlyClosingDocId(targetYm, brandScope);
    setActionBusyId(busyKey);
    setProgressPct(5);
    setProgressText(
      `${isRegen ? 'Regenerating' : 'Generating'} ${formatDhakaMonthTitle(targetYm)}...`
    );

    try {
      const freshDataset = await loadMonthlyClosingRawDataset(true);
      cachedDatasetRef.current = freshDataset;
      const saved = await generateAndSaveMonthlyClosing({
        yearMonth: targetYm,
        brandScope,
        actor: user,
        reason: trimmedReason || (isRegen ? 'Manual regeneration' : 'Manual generation by Super Admin'),
        isAutoGenerated: false,
        notifySuperAdmin: false,
        dataset: freshDataset,
        onProgress: (pct) => setProgressPct(pct),
      });

      if (saved.uploadWarning) {
        toast.warning(saved.uploadWarning);
      } else {
        toast.success(
          `${saved.closingDoc.monthTitle} v${saved.closingDoc.latestVersion} saved & uploaded.`
        );
      }

      setModalState({ type: 'none' });
      setReasonInput('');
      await loadReportsAndDraft({ forceReloadDraft: true, includeDraft: true });

      // If details drawer is currently open for this doc, refresh it
      if (detailTarget?.closingDoc?.id === saved.closingDoc.id) {
        await openClosingDetails(saved.closingDoc);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to generate monthly report.');
    } finally {
      setActionBusyId(null);
      setProgressText(null);
      setProgressPct(0);
    }
  };

  const handleDownloadFullPdf = async (
    report: MonthlyClosingReportData,
    meta: { version: number; reason?: string; generatedByName?: string; generatedAt?: number },
    storedUrl?: string
  ) => {
    const busyKey = `pdf_${report.yearMonth}_${meta.version}`;
    setActionBusyId(busyKey);
    setProgressPct(10);
    setProgressText(`Building A4 PDF for ${report.monthTitle}...`);

    try {
      // For stored non-draft PDFs with valid URL, download directly cleanly or fallback to local render
      if (!report.isDraft && storedUrl) {
        try {
          const resp = await fetch(storedUrl);
          if (resp.ok) {
            const blob = await resp.blob();
            const scope = report.brandScope === 'ALL' ? 'Consolidated' : report.brandScope;
            triggerBlobDownload(blob, `Monthly_Closing_${report.yearMonth}_${scope}_v${meta.version}.pdf`);
            setActionBusyId(null);
            setProgressText(null);
            setProgressPct(0);
            return;
          }
        } catch {
          // Fall back to deterministic client A4 render
        }
      }

      await downloadMonthlyClosingPdf(report, meta, (pct) => setProgressPct(pct));
    } catch (err: any) {
      toast.error(err?.message || 'Failed to build PDF.');
    } finally {
      setActionBusyId(null);
      setProgressText(null);
      setProgressPct(0);
    }
  };

  const handleDownloadOnePagePdf = async (
    report: MonthlyClosingReportData,
    meta: { version: number; reason?: string; generatedByName?: string; generatedAt?: number }
  ) => {
    const busyKey = `pdf1_${report.yearMonth}_${meta.version}`;
    setActionBusyId(busyKey);
    setProgressPct(15);
    setProgressText(`Building 1-Page Executive Summary for ${report.monthTitle}...`);
    try {
      await downloadMonthlySummaryOnePagePdf(report, meta, (pct) => setProgressPct(pct));
    } catch (err: any) {
      toast.error(err?.message || 'Failed to generate 1-page summary PDF.');
    } finally {
      setActionBusyId(null);
      setProgressText(null);
      setProgressPct(0);
    }
  };

  const handleDownloadExcel = async (
    report: MonthlyClosingReportData,
    meta: { version: number }
  ) => {
    const busyKey = `xlsx_${report.yearMonth}_${meta.version}`;
    setActionBusyId(busyKey);
    try {
      await exportMonthlyClosingExcel(report, meta);
      toast.success(`Excel workbook downloaded for ${report.monthTitle}.`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to export Excel workbook.');
    } finally {
      setActionBusyId(null);
    }
  };

  const isSuperAdmin =
    user.role === 'superadmin' || (user.role as string) === 'super_admin';

  if (!isSuperAdmin) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-2xl p-8 max-w-lg mx-auto text-center space-y-3 my-12">
        <Lock className="w-8 h-8 text-red-600 mx-auto" />
        <h2 className="text-base font-bold text-red-900">Access Restricted</h2>
        <p className="text-sm text-red-700">
          Monthly Closing Reports contain full-company P&amp;L, Cash Balances, and immutable snapshots and are restricted to Super Admin only.
        </p>
      </div>
    );
  }

  const activeReportView = viewingVersion ? viewingVersion.reportData : detailTarget?.report || null;
  const activeVersionMeta = viewingVersion
    ? {
        version: viewingVersion.version,
        reason: viewingVersion.reason,
        generatedByName: viewingVersion.generatedByName,
        generatedAt: viewingVersion.generatedAt,
      }
    : detailTarget?.closingDoc
    ? {
        version: detailTarget.closingDoc.latestVersion,
        reason: detailTarget.closingDoc.latestReason,
        generatedByName: detailTarget.closingDoc.latestGeneratedByName,
        generatedAt: detailTarget.closingDoc.latestGeneratedAt,
      }
    : {
        version: 0,
        reason: 'Live Month-to-Date Draft',
        generatedByName: user.name || user.email || 'Super Admin',
        generatedAt: Date.now(),
      };

  const activeDrift =
    detailTarget?.closingDoc
      ? driftMap[detailTarget.closingDoc.id] ||
        (detailTarget.closingDoc.driftDetected
          ? {
              changed: true,
              checkedAt: detailTarget.closingDoc.driftCheckedAt || Date.now(),
              diffs: detailTarget.closingDoc.driftDiffs || [],
            }
          : null)
      : null;

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Page Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <FileText className="w-5 h-5 text-slate-800 dark:text-amber-400" />
            <h1 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
              Monthly Closing Reports
            </h1>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Immutable A4 financial closing statements &amp; Excel packs strictly reconciled with Finance Summary and Accounting Overview.
          </p>
        </div>

        <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 shrink-0">
          {/* Brand Scope Selector */}
          <select
            aria-label="Filter reports by brand"
            value={brandScope}
            onChange={(e) => setBrandScope(e.target.value)}
            className="h-9 px-3 text-xs font-semibold rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900"
          >
            <option value="ALL">Consolidated (All Brands)</option>
            {sellingBrands.map((b) => (
              <option key={b.shortCode} value={b.shortCode}>
                {b.name} ({b.shortCode})
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={handleRunDriftCheck}
            disabled={loading || checkingDrift || actionBusyId !== null}
            className="h-9 px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingDrift ? 'animate-spin' : ''}`} />
            <span>Verify Changes</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setGenerateYmInput(lastClosedYearMonth);
              setReasonInput('');
              setReasonError(null);
              setModalState({ type: 'generate', defaultYearMonth: lastClosedYearMonth });
            }}
            disabled={loading || actionBusyId !== null}
            className="h-9 px-4 rounded-xl bg-slate-900 hover:bg-black dark:bg-amber-500 dark:hover:bg-amber-400 dark:text-slate-950 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Generate Now</span>
          </button>
        </div>
      </div>

      {/* Honest Client-Side Trigger Note */}
      <div className="bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-3 flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300">
        <Info className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
        <div>
          <span className="font-semibold">Automatic Closing Schedule: </span>
          Reports are generated when the Super Admin opens the app after month end. Missing past months are closed sequentially under a multi-tab lock, and closed snapshots remain preserved forever across versions.
        </div>
      </div>

      {/* Active Progress Bar */}
      {progressText && (
        <div className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-800 dark:text-slate-200">
            <span>{progressText}</span>
            <span className="tabular-nums">{progressPct}%</span>
          </div>
          <div className="w-full h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-slate-900 dark:bg-amber-400 transition-all duration-200"
              style={{ width: `${Math.min(100, Math.max(5, progressPct))}%` }}
            />
          </div>
        </div>
      )}

      {/* Current Month (Month-to-Date) DRAFT Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Clock className="w-4 h-4 text-amber-600" />
            <div>
              <div className="text-sm font-bold text-slate-900 dark:text-white">
                Current month (month-to-date)
                {draftReport ? ` — ${draftReport.monthTitle}` : ''}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                {draftReport
                  ? `${draftReport.dateRangeLabel} (Asia/Dhaka) · Live preview stamped with DRAFT watermark`
                  : 'Calculating month-to-date numbers...'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadReportsAndDraft({ forceReloadDraft: true, includeDraft: true })}
              disabled={loading || checkingDrift}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{draftReport ? 'Refresh Draft' : 'Load Month Draft'}</span>
            </button>
            <span className="text-xs font-bold uppercase tracking-wider px-2.5 py-1 rounded-md border border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-300">
              {autoDraftAllowed ? 'Draft month-to-date' : 'Manual Refresh Mode'}
            </span>
          </div>
        </div>

        {draftReport ? (
          <div className="p-5 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 flex-1">
              <div>
                <div className="text-[11px] font-medium text-slate-500 uppercase">Sales Revenue</div>
                <div className="text-base font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                  {fmtBdt(draftReport.periodMetrics.salesRevenue)}
                </div>
                <div className="text-[11px] text-slate-500 tabular-nums">
                  {draftReport.periodMetrics.ordersCount} orders
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-slate-500 uppercase">Expenses &amp; Losses</div>
                <div className="text-base font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                  {fmtBdt(
                    draftReport.periodMetrics.expensesTotal +
                      draftReport.periodMetrics.lossesTotal
                  )}
                </div>
                <div className="text-[11px] text-slate-500 tabular-nums">
                  COGS {fmtBdt(draftReport.periodMetrics.cogs)}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-slate-500 uppercase">Net Profit</div>
                <div className="text-base font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                  {fmtBdt(draftReport.periodMetrics.netProfit)}
                </div>
                <div className="text-[11px] text-slate-500 tabular-nums">
                  Margin {fmtPct(draftReport.periodMetrics.netMarginPct)}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-slate-500 uppercase">Cash Closing (Live)</div>
                <div className="text-base font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                  {fmtBdt(draftReport.section10CashBalances.actualClosingCash)}
                </div>
                <div className="text-[11px] text-slate-500 tabular-nums">
                  Inv {fmtBdt(draftReport.section7Inventory.totalCostValue)}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() =>
                  handleDownloadFullPdf(draftReport, {
                    version: 0,
                    reason: 'Live Month-to-Date Draft',
                    generatedByName: user.name || user.email || 'Super Admin',
                    generatedAt: Date.now(),
                  })
                }
                disabled={actionBusyId !== null}
                className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download PDF</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  handleDownloadOnePagePdf(draftReport, {
                    version: 0,
                    reason: 'Live Month-to-Date Draft',
                    generatedByName: user.name || user.email || 'Super Admin',
                    generatedAt: Date.now(),
                  })
                }
                disabled={actionBusyId !== null}
                className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>1-Page PDF</span>
              </button>

              <button
                type="button"
                onClick={() => handleDownloadExcel(draftReport, { version: 0 })}
                disabled={actionBusyId !== null}
                className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Excel</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setViewingVersion(null);
                  setVersionsList([]);
                  setDetailTarget({
                    title: `Current Month Draft — ${draftReport.monthTitle}`,
                    report: draftReport,
                  });
                }}
                className="h-8 px-3 rounded-lg bg-slate-900 hover:bg-black text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <span>Open Details</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : (
          <div className="p-6 text-xs text-slate-500">Loading current month summary...</div>
        )}
      </div>

      {/* Closed Months Archive List */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Closed Monthly Reports ({closings.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Newest first · Scope: {brandScope === 'ALL' ? 'Consolidated (All Brands)' : brandScope}
            </p>
          </div>
        </div>

        {archiveError ? (
          <div className="p-6 m-4 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <div className="text-xs text-red-800 dark:text-red-200 space-y-0.5">
                <div className="font-bold">Could not load saved monthly reports archive</div>
                <div>{archiveError}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadReportsAndDraft(true)}
              className="h-8 px-3 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-semibold shrink-0 cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : loading ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Loading monthly closing history...
          </div>
        ) : closings.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <Calendar className="w-8 h-8 text-slate-400 mx-auto" />
            <div className="text-sm font-semibold text-slate-800 dark:text-slate-200">
              No closed monthly reports saved for this scope yet
            </div>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Use &ldquo;Generate Now&rdquo; to create a closing snapshot for any past month, or wait until month end when Consolidated closes automatically.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {closings.map((docItem) => {
              const drift = driftMap[docItem.id];
              const isDrifted =
                drift?.changed ?? docItem.status === 'changed_after_closing';

              return (
                <div
                  key={docItem.id}
                  className="p-5 flex flex-col gap-4 hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors"
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span className="text-base font-bold text-slate-900 dark:text-white">
                          {docItem.monthTitle}
                        </span>
                        <span className="text-xs font-mono font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded">
                          v{docItem.latestVersion}
                        </span>
                        {isDrifted ? (
                          <span className="text-xs font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700 px-2 py-0.5 rounded inline-flex items-center gap-1">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            <span>Changed after closing</span>
                          </span>
                        ) : (
                          <span className="text-xs font-bold text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 px-2 py-0.5 rounded inline-flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Final</span>
                          </span>
                        )}
                      </div>

                      <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap gap-x-3 gap-y-1">
                        <span>{docItem.dateRangeLabel}</span>
                        <span>&middot;</span>
                        <span>Generated {formatDhakaDateTime(docItem.latestGeneratedAt)}</span>
                        <span>&middot;</span>
                        <span>By {docItem.latestGeneratedByName}</span>
                        {docItem.latestPdfSizeBytes ? (
                          <>
                            <span>&middot;</span>
                            <span>PDF {fmtBytes(docItem.latestPdfSizeBytes)}</span>
                          </>
                        ) : null}
                      </div>

                      {isDrifted && (
                        <div className="text-xs text-amber-800 dark:text-amber-300 font-medium pt-0.5">
                          Numbers changed after closing, regenerate to publish v{docItem.latestVersion + 1} (keeps v{docItem.latestVersion} archived).
                        </div>
                      )}
                    </div>

                    {/* Key Metrics Row */}
                    <div className="grid grid-cols-3 gap-4 sm:gap-6 shrink-0">
                      <div>
                        <div className="text-[11px] text-slate-500 uppercase">Sales</div>
                        <div className="text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                          {fmtBdt(docItem.keyFigures.sales)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500 uppercase">Net Profit</div>
                        <div className="text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                          {fmtBdt(docItem.keyFigures.netProfit)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500 uppercase">Closing Cash</div>
                        <div className="text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                          {fmtBdt(docItem.reportData.section10CashBalances.actualClosingCash)}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Row Actions */}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        handleDownloadFullPdf(
                          docItem.reportData,
                          {
                            version: docItem.latestVersion,
                            reason: docItem.latestReason,
                            generatedByName: docItem.latestGeneratedByName,
                            generatedAt: docItem.latestGeneratedAt,
                          },
                          docItem.latestPdfUrl
                        )
                      }
                      disabled={actionBusyId !== null}
                      className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download PDF</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        handleDownloadOnePagePdf(docItem.reportData, {
                          version: docItem.latestVersion,
                          reason: docItem.latestReason,
                          generatedByName: docItem.latestGeneratedByName,
                          generatedAt: docItem.latestGeneratedAt,
                        })
                      }
                      disabled={actionBusyId !== null}
                      className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>1-Page Summary PDF</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        handleDownloadExcel(docItem.reportData, { version: docItem.latestVersion })
                      }
                      disabled={actionBusyId !== null}
                      className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      <span>Excel</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => openClosingDetails(docItem)}
                      className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 cursor-pointer"
                    >
                      <History className="w-3.5 h-3.5" />
                      <span>Open Details</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setReasonInput('');
                        setReasonError(null);
                        setModalState({ type: 'regenerate', docItem });
                      }}
                      disabled={actionBusyId !== null}
                      className={`h-8 px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                        isDrifted
                          ? 'bg-amber-600 hover:bg-amber-700 text-white'
                          : 'border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-slate-800 dark:text-slate-100'
                      }`}
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Regenerate</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setModalState({ type: 'share', docItem })}
                      className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 cursor-pointer"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>Share</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Generate / Regenerate Modal */}
      {(modalState.type === 'generate' || modalState.type === 'regenerate') && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleGenerateOrRegenerateSubmit}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  {modalState.type === 'regenerate'
                    ? `Regenerate ${modalState.docItem.monthTitle}`
                    : 'Generate Monthly Closing Report'}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Scope: {brandScope === 'ALL' ? 'Consolidated (All Brands)' : brandScope}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalState({ type: 'none' })}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {modalState.type === 'regenerate' ? (
              <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-xl p-3 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                <div className="font-bold">Version Archiving &amp; Audit Guarantee</div>
                <div>
                  Creating <strong>v{modalState.docItem.latestVersion + 1}</strong> keeps previous version{' '}
                  <strong>v{modalState.docItem.latestVersion}</strong> and its PDF permanently preserved in History, and records an Audit Log entry.
                </div>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Select Closed Month (Asia/Dhaka)
                </label>
                <select
                  value={generateYmInput}
                  onChange={(e) => setGenerateYmInput(e.target.value)}
                  className="w-full h-10 px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
                >
                  {pastMonthOptions.map((opt) => (
                    <option key={opt.yearMonth} value={opt.yearMonth}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                {modalState.type === 'regenerate'
                  ? 'Reason for Regeneration (Required for Audit Log)'
                  : 'Generation Note (Optional)'}
              </label>
              <textarea
                rows={3}
                value={reasonInput}
                onChange={(e) => setReasonInput(e.target.value)}
                placeholder={
                  modalState.type === 'regenerate'
                    ? 'e.g., Late utility bill entered after month end'
                    : 'e.g., Monthly Super Admin review pack'
                }
                className="w-full p-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
              />
              {reasonError && (
                <p className="text-xs text-red-600 font-semibold mt-1">{reasonError}</p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setModalState({ type: 'none' })}
                className="h-9 px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={actionBusyId !== null}
                className="h-9 px-4 rounded-xl bg-slate-900 hover:bg-black text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {modalState.type === 'regenerate' ? 'Save New Version' : 'Generate & Save'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Share Modal */}
      {modalState.type === 'share' && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Share {modalState.docItem.monthTitle} (v{modalState.docItem.latestVersion})
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Protected access link for authorized directors / Super Admin only.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalState({ type: 'none' })}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-3 text-xs text-slate-700 dark:text-slate-300 space-y-1">
              <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
                <Lock className="w-3.5 h-3.5" />
                <span>Security &amp; Access Policy</span>
              </div>
              <p>
                Monthly report PDFs are stored under Super Admin Firebase rules and are never public. Recipients must hold Super Admin Firebase access or receive the downloaded file directly.
              </p>
            </div>

            {modalState.docItem.latestPdfUrl ? (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      const url = modalState.docItem.latestPdfUrl!;
                      const text = `${modalState.docItem.companyName || 'Sky Automation Tech'} — ${modalState.docItem.monthTitle} Monthly Closing Report (v${modalState.docItem.latestVersion})\nNet Profit: ${fmtBdt(modalState.docItem.keyFigures.netProfit)}\nProtected PDF: ${url}`;
                      if (typeof navigator !== 'undefined' && navigator.share) {
                        try {
                          await navigator.share({
                            title: `${modalState.docItem.monthTitle} Monthly Report`,
                            text,
                            url,
                          });
                          return;
                        } catch {}
                      }
                      await navigator.clipboard?.writeText(url);
                      toast.success('Protected PDF URL copied to clipboard.');
                    }}
                    className="h-9 px-3.5 rounded-xl bg-slate-900 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>Share / Copy Protected Link</span>
                  </button>

                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(
                      `${modalState.docItem.monthTitle} Monthly Closing Report (v${modalState.docItem.latestVersion}, ${modalState.docItem.brandScopeLabel}) — Sales: ${fmtBdt(
                        modalState.docItem.keyFigures.sales
                      )}, Net Profit: ${fmtBdt(
                        modalState.docItem.keyFigures.netProfit
                      )}. Protected PDF (Super Admin access required): ${
                        modalState.docItem.latestPdfUrl
                      }`
                    )}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-9 px-3.5 rounded-xl border border-emerald-300 bg-emerald-50 text-emerald-900 text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>WhatsApp Link</span>
                  </a>
                </div>
              </div>
            ) : (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-3">
                No remote Storage URL was attached to this version (for example if Storage rules blocked upload). Click &ldquo;Download PDF&rdquo; and share the local PDF file directly.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Full Details & Immutable Version History Modal */}
      {detailTarget && activeReportView && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-6xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50 dark:bg-slate-800/50">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  {detailTarget.title}
                  {viewingVersion ? ` (Historical v${viewingVersion.version})` : ''}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {activeReportView.dateRangeLabel} (Asia/Dhaka) &middot;{' '}
                  {activeReportView.isDraft
                    ? 'DRAFT (Month-to-Date)'
                    : `FINAL v${activeVersionMeta.version} · Reason: ${activeVersionMeta.reason}`}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    handleDownloadFullPdf(
                      activeReportView,
                      activeVersionMeta,
                      viewingVersion
                        ? viewingVersion.pdfUrl
                        : detailTarget.closingDoc?.latestPdfUrl
                    )
                  }
                  disabled={actionBusyId !== null}
                  className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadOnePagePdf(activeReportView, activeVersionMeta)}
                  disabled={actionBusyId !== null}
                  className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>1-Page PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadExcel(activeReportView, activeVersionMeta)}
                  disabled={actionBusyId !== null}
                  className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Excel</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDetailTarget(null);
                    setViewingVersion(null);
                    setVersionsList([]);
                  }}
                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto space-y-6 text-xs">
              {/* Post-closing Drift Warning */}
              {activeDrift?.changed && !viewingVersion && (
                <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 rounded-xl p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-bold text-amber-900 dark:text-amber-200">
                      <AlertTriangle className="w-4 h-4" />
                      <span>Numbers changed after closing, regenerate</span>
                    </div>
                    {detailTarget.closingDoc && (
                      <button
                        type="button"
                        onClick={() => {
                          setReasonInput('');
                          setReasonError(null);
                          setModalState({ type: 'regenerate', docItem: detailTarget.closingDoc! });
                        }}
                        className="h-7 px-3 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-bold cursor-pointer"
                      >
                        Regenerate Now
                      </button>
                    )}
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-amber-300/70 text-[11px] text-amber-900 dark:text-amber-200">
                          <th className="py-1.5 pr-3">Metric</th>
                          <th className="py-1.5 px-3 text-right">Closed Snapshot</th>
                          <th className="py-1.5 px-3 text-right">Current Ledger</th>
                          <th className="py-1.5 pl-3 text-right">Diff</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeDrift.diffs.map((d) => (
                          <tr key={d.metric} className="border-b border-amber-200/50 tabular-nums">
                            <td className="py-1.5 pr-3 font-semibold">{d.metric}</td>
                            <td className="py-1.5 px-3 text-right">{fmtBdt(d.closedValue)}</td>
                            <td className="py-1.5 px-3 text-right">{fmtBdt(d.currentRawValue)}</td>
                            <td className="py-1.5 pl-3 text-right font-bold">{fmtBdt(d.diff)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Immutable Version History */}
              {detailTarget.closingDoc && (
                <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                      <History className="w-4 h-4" />
                      <span>Version History (Immutable Snapshots)</span>
                    </div>
                    {viewingVersion && (
                      <button
                        type="button"
                        onClick={() => setViewingVersion(null)}
                        className="text-xs font-bold text-slate-700 dark:text-amber-400 underline cursor-pointer"
                      >
                        Back to Latest (v{detailTarget.closingDoc.latestVersion})
                      </button>
                    )}
                  </div>

                  {loadingVersions ? (
                    <div className="text-slate-500">Loading version history...</div>
                  ) : versionsList.length === 0 ? (
                    <div className="text-slate-500">
                      Showing v{detailTarget.closingDoc.latestVersion} ({detailTarget.closingDoc.latestReason})
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-700 text-[11px] text-slate-500 uppercase">
                            <th className="py-1.5 pr-3">Version</th>
                            <th className="py-1.5 px-3">Generated</th>
                            <th className="py-1.5 px-3">Author</th>
                            <th className="py-1.5 px-3">Reason</th>
                            <th className="py-1.5 px-3 text-right">Net Profit</th>
                            <th className="py-1.5 pl-3 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {versionsList.map((ver) => {
                            const isCurrentViewing =
                              (viewingVersion && viewingVersion.id === ver.id) ||
                              (!viewingVersion && ver.version === detailTarget.closingDoc?.latestVersion);
                            return (
                              <tr
                                key={ver.id}
                                className={`border-b border-slate-200/60 dark:border-slate-800 ${
                                  isCurrentViewing ? 'bg-white dark:bg-slate-900 font-semibold' : ''
                                }`}
                              >
                                <td className="py-2 pr-3 font-mono font-bold">v{ver.version}</td>
                                <td className="py-2 px-3">{formatDhakaDateTime(ver.generatedAt)}</td>
                                <td className="py-2 px-3">{ver.generatedByName}</td>
                                <td className="py-2 px-3">{ver.reason}</td>
                                <td className="py-2 px-3 text-right tabular-nums">
                                  {fmtBdt(ver.keyFigures.netProfit)}
                                </td>
                                <td className="py-2 pl-3 text-right space-x-2">
                                  <button
                                    type="button"
                                    onClick={() => setViewingVersion(ver)}
                                    className="text-slate-800 dark:text-amber-400 underline cursor-pointer"
                                  >
                                    View
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleDownloadFullPdf(
                                        ver.reportData,
                                        {
                                          version: ver.version,
                                          reason: ver.reason,
                                          generatedByName: ver.generatedByName,
                                          generatedAt: ver.generatedAt,
                                        },
                                        ver.pdfUrl
                                      )
                                    }
                                    className="text-slate-800 dark:text-slate-200 underline cursor-pointer"
                                  >
                                    PDF
                                  </button>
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

              {/* Sections 1 - 12 Compact Executive Breakdown */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800">
                  <div className="text-[11px] text-slate-500">1. Sales Revenue</div>
                  <div className="text-base font-bold tabular-nums mt-0.5">
                    {fmtBdt(activeReportView.section1Sales.salesRevenue)}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {activeReportView.section1Sales.ordersCount} orders &middot; Disc{' '}
                    {fmtBdt(activeReportView.section1Sales.discountTotal)}
                  </div>
                </div>
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800">
                  <div className="text-[11px] text-slate-500">2. Stock-In Purchases</div>
                  <div className="text-base font-bold tabular-nums mt-0.5">
                    {fmtBdt(activeReportView.section2Purchases.stockInPurchasesTotal)}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {activeReportView.section2Purchases.stockInUnits} units &middot; Assets{' '}
                    {fmtBdt(activeReportView.section2Purchases.fixedAssetPurchasesTotal)}
                  </div>
                </div>
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800">
                  <div className="text-[11px] text-slate-500">3. COGS &amp; Gross Profit</div>
                  <div className="text-base font-bold tabular-nums mt-0.5">
                    {fmtBdt(activeReportView.section3Cogs.grossProfit)}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    COGS {fmtBdt(activeReportView.section3Cogs.cogs)} (
                    {fmtPct(activeReportView.section3Cogs.grossMarginPct)})
                  </div>
                </div>
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800">
                  <div className="text-[11px] text-slate-500">4–6. Net Profit</div>
                  <div className="text-base font-bold tabular-nums mt-0.5">
                    {fmtBdt(activeReportView.periodMetrics.netProfit)}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Exp {fmtBdt(activeReportView.section4Expenses.expensesTotal)} &middot; Loss{' '}
                    {fmtBdt(activeReportView.section5Losses.lossesTotal)}
                  </div>
                </div>
              </div>

              {/* Section 6 & 11: Brand Comparison & P&L */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-2.5">
                <div className="font-bold text-slate-900 dark:text-white">
                  Section 6 &amp; 11 — Brand-by-Brand P&amp;L &amp; Consolidated Reconciliation
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-700 text-[11px] text-slate-500 uppercase">
                        <th className="py-1.5 pr-3">Brand</th>
                        <th className="py-1.5 px-2 text-right">Orders</th>
                        <th className="py-1.5 px-2 text-right">Sales</th>
                        <th className="py-1.5 px-2 text-right">COGS</th>
                        <th className="py-1.5 px-2 text-right">Gross Profit</th>
                        <th className="py-1.5 px-2 text-right">Direct Exp+Loss</th>
                        <th className="py-1.5 px-2 text-right">Shared Alloc</th>
                        <th className="py-1.5 pl-2 text-right">Net Profit</th>
                      </tr>
                    </thead>
                    <tbody className="tabular-nums">
                      {activeReportView.brandComparison.rows.map((r) => (
                        <tr key={r.code} className="border-b border-slate-100 dark:border-slate-800">
                          <td className="py-1.5 pr-3 font-semibold">
                            {r.label} ({r.code})
                          </td>
                          <td className="py-1.5 px-2 text-right">{r.ordersCount}</td>
                          <td className="py-1.5 px-2 text-right">{fmtBdt(r.salesRevenue)}</td>
                          <td className="py-1.5 px-2 text-right">{fmtBdt(r.cogs)}</td>
                          <td className="py-1.5 px-2 text-right">{fmtBdt(r.grossProfit)}</td>
                          <td className="py-1.5 px-2 text-right">
                            {fmtBdt(r.directExpenses + r.directLosses)}
                          </td>
                          <td className="py-1.5 px-2 text-right">
                            {fmtBdt(r.allocatedSharedTotal)}
                          </td>
                          <td className="py-1.5 pl-2 text-right font-bold">
                            {fmtBdt(r.netProfitAfterAllocation)}
                          </td>
                        </tr>
                      ))}
                      <tr className="bg-slate-50 dark:bg-slate-800/60 font-bold">
                        <td className="py-2 pr-3">CONSOLIDATED TOTAL</td>
                        <td className="py-2 px-2 text-right">
                          {activeReportView.brandComparison.consolidated.ordersCount}
                        </td>
                        <td className="py-2 px-2 text-right">
                          {fmtBdt(activeReportView.brandComparison.consolidated.salesRevenue)}
                        </td>
                        <td className="py-2 px-2 text-right">
                          {fmtBdt(activeReportView.brandComparison.consolidated.cogs)}
                        </td>
                        <td className="py-2 px-2 text-right">
                          {fmtBdt(activeReportView.brandComparison.consolidated.grossProfit)}
                        </td>
                        <td className="py-2 px-2 text-right">
                          {fmtBdt(
                            activeReportView.brandComparison.consolidated.totalExpenses +
                              activeReportView.brandComparison.consolidated.totalLosses
                          )}
                        </td>
                        <td className="py-2 px-2 text-right">৳0</td>
                        <td className="py-2 pl-2 text-right">
                          {fmtBdt(activeReportView.brandComparison.consolidated.netProfit)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Sections 7, 8, 9, 10 Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-2">
                  <div className="font-bold text-slate-900 dark:text-white">
                    Section 7 &amp; 8 — Inventory &amp; Pre-Orders
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {activeReportView.section7Inventory.valuationNote}
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1 tabular-nums">
                    <div>
                      <span className="text-slate-500">Inventory Cost:</span>{' '}
                      <strong>{fmtBdt(activeReportView.section7Inventory.totalCostValue)}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Units:</span>{' '}
                      <strong>{activeReportView.section7Inventory.totalQty}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Selling Value:</span>{' '}
                      <strong>{fmtBdt(activeReportView.section7Inventory.totalSellingValue)}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Open Pre-Orders:</span>{' '}
                      <strong>{activeReportView.section8PreOrders.openPreOrdersCount}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Goods in Transit:</span>{' '}
                      <strong>
                        {fmtBdt(activeReportView.section8PreOrders.goodsInTransitValue)}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Advances Held:</span>{' '}
                      <strong>
                        {fmtBdt(activeReportView.section8PreOrders.customerAdvancesHeld)}
                      </strong>
                    </div>
                  </div>
                </div>

                <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-2">
                  <div className="font-bold text-slate-900 dark:text-white">
                    Section 9 &amp; 10 — Receivables, Payables &amp; Cash Identity
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1 tabular-nums">
                    <div>
                      <span className="text-slate-500">Customer Due:</span>{' '}
                      <strong>
                        {fmtBdt(activeReportView.section9ReceivablesPayables.customerDueTotal)}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Supplier Balances:</span>{' '}
                      <strong>
                        {fmtBdt(
                          activeReportView.section9ReceivablesPayables.supplierBalancesTotal
                        )}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Cash Opening:</span>{' '}
                      <strong>
                        {fmtBdt(activeReportView.section10CashBalances.openingCash)}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Money In / Out:</span>{' '}
                      <strong>
                        +{fmtBdt(activeReportView.section10CashBalances.moneyIn)} / -
                        {fmtBdt(activeReportView.section10CashBalances.moneyOut)}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Closing Cash:</span>{' '}
                      <strong>
                        {fmtBdt(activeReportView.section10CashBalances.actualClosingCash)}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Own Cash:</span>{' '}
                      <strong>{fmtBdt(activeReportView.section10CashBalances.ownCash)}</strong>
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {activeReportView.section10CashBalances.cashModeNote}
                  </div>
                </div>
              </div>

              {/* Section 12: Automated Verification & Check */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    <span>Section 12 — Verification Against Part 3A, Overview &amp; Reports</span>
                  </div>
                  <span
                    className={`font-bold px-2 py-0.5 rounded ${
                      activeReportView.verification.allOk
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : 'bg-amber-50 text-amber-800 border border-amber-200'
                    }`}
                  >
                    {activeReportView.verification.allOk ? 'ALL CHECKS MATCH (0 DIFF)' : 'REVIEW'}
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-700 text-[11px] text-slate-500 uppercase">
                        <th className="py-1.5 pr-3">Metric</th>
                        <th className="py-1.5 px-2 text-right">Monthly Report</th>
                        <th className="py-1.5 px-2 text-right">Raw Recompute</th>
                        <th className="py-1.5 px-2 text-right">Diff</th>
                        <th className="py-1.5 pl-2 text-center">Status</th>
                      </tr>
                    </thead>
                    <tbody className="tabular-nums">
                      {activeReportView.verification.rows.map((row) => (
                        <tr key={row.metric} className="border-b border-slate-100 dark:border-slate-800">
                          <td className="py-1.5 pr-3 font-semibold">{row.metric}</td>
                          <td className="py-1.5 px-2 text-right">{fmtBdt(row.summaryValue)}</td>
                          <td className="py-1.5 px-2 text-right">{fmtBdt(row.rawValue)}</td>
                          <td className="py-1.5 px-2 text-right">{fmtBdt(row.diffVsRaw)}</td>
                          <td className="py-1.5 pl-2 text-center font-bold">{row.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default MonthlyReportsView;
