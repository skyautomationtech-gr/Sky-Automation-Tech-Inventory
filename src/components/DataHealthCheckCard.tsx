import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileJson,
  FileSpreadsheet,
  Info,
  Loader2,
  PlusCircle,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  MAX_DATA_HEALTH_TOTAL_READS,
  buildDataHealthJsonString,
  exportDataHealthToExcel,
  getDataHealthReadPlanSummary,
  loadCachedDataHealthReport,
  runDataHealthCheck,
  type DataHealthCheckReport,
  type DataHealthStatus,
} from '../firebase/dataHealthCheck';
import {
  createMissingDefaultDocs,
  planMissingDefaultDocs,
  type DefaultDocPlan,
  type DefaultDocProvisionResult,
} from '../firebase/defaultDocProvisioner';
import { formatDhakaDateTime } from '../utils/dhakaDate';
import type { UserProfile } from '../types';

interface DataHealthCheckCardProps {
  user: UserProfile | null;
}

type StatusFilter = 'all' | DataHealthStatus;

export const DataHealthCheckCard: React.FC<DataHealthCheckCardProps> = ({ user }) => {
  const [confirmed, setConfirmed] = useState(false);
  const [running, setRunning] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState<DataHealthCheckReport | null>(() =>
    loadCachedDataHealthReport()
  );
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [showPlanBreakdown, setShowPlanBreakdown] = useState(false);
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});

  // Separate create-if-not-exists provisioner state (strictly outside read-only Data Health Check)
  const [defaultDocPlan, setDefaultDocPlan] = useState<DefaultDocPlan | null>(null);
  const [planningDefaults, setPlanningDefaults] = useState(false);
  const [provisionConfirmed, setProvisionConfirmed] = useState(false);
  const [provisioningDefaults, setProvisioningDefaults] = useState(false);
  const [provisionResult, setProvisionResult] = useState<DefaultDocProvisionResult | null>(null);
  const [provisionError, setProvisionError] = useState('');

  const plan = useMemo(() => getDataHealthReadPlanSummary(), []);

  const handlePlanDefaults = async () => {
    if (planningDefaults || provisioningDefaults) return;
    setPlanningDefaults(true);
    setProvisionError('');
    setProvisionResult(null);
    setProvisionConfirmed(false);
    try {
      const nextPlan = await planMissingDefaultDocs(user);
      setDefaultDocPlan(nextPlan);
    } catch (err: any) {
      setProvisionError(err?.message || 'অনুপস্থিত ডিফল্ট ডকুমেন্ট যাচাই করা যায়নি।');
    } finally {
      setPlanningDefaults(false);
    }
  };

  const handleApplyMissingDefaults = async () => {
    if (!defaultDocPlan || defaultDocPlan.missingItems.length === 0 || !provisionConfirmed || provisioningDefaults) {
      return;
    }
    setProvisioningDefaults(true);
    setProvisionError('');
    try {
      const res = await createMissingDefaultDocs(
        defaultDocPlan.missingItems.map((i) => i.path),
        user
      );
      setProvisionResult(res);
      setProvisionConfirmed(false);
      // Re-run read-only preview so UI reflects the updated state (0 extra writes)
      const refreshed = await planMissingDefaultDocs(user);
      setDefaultDocPlan(refreshed);
    } catch (err: any) {
      setProvisionError(err?.message || 'ডিফল্ট ডকুমেন্ট তৈরি করা যায়নি।');
    } finally {
      setProvisioningDefaults(false);
    }
  };

  const handleRun = async () => {
    if (!confirmed || running) return;
    setRunning(true);
    setError('');
    try {
      const res = await runDataHealthCheck(user, {
        maxReadsBudget: MAX_DATA_HEALTH_TOTAL_READS,
        saveCache: true,
      });
      setReport(res);
      setConfirmed(false);
      setStatusFilter('all');
    } catch (err: any) {
      setError(err?.message || 'Data Health Check চালানো যায়নি।');
    } finally {
      setRunning(false);
    }
  };

  const handleDownloadJson = () => {
    if (!report) return;
    const json = buildDataHealthJsonString(report);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `stock-mate-data-health-${new Date(report.checkedAt).toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDownloadExcel = async () => {
    if (!report || exportingExcel) return;
    setExportingExcel(true);
    setError('');
    try {
      await exportDataHealthToExcel(report);
    } catch (err: any) {
      setError(err?.message || 'Excel ডাউনলোড করা যায়নি।');
    } finally {
      setExportingExcel(false);
    }
  };

  const toggleSection = (secId: string) => {
    setExpandedSections((prev) => ({ ...prev, [secId]: !prev[secId] }));
  };

  const filteredFindings = useMemo(() => {
    if (!report) return [];
    if (statusFilter === 'all') return report.findings;
    return report.findings.filter((f) => f.status === statusFilter);
  }, [report, statusFilter]);

  const statusBadge = (status: DataHealthStatus) => {
    if (status === 'ok') {
      return {
        label: '✓ ঠিক',
        icon: <CheckCircle2 size={14} className="shrink-0 mt-0.5" />,
        style: {
          backgroundColor: 'var(--color-success-bg)',
          borderColor: 'var(--color-success-border)',
          color: 'var(--color-success-text)',
        },
      };
    }
    if (status === 'info') {
      return {
        label: 'ℹ প্রথম ব্যবহারে নিজে তৈরি হবে',
        icon: <Info size={14} className="shrink-0 mt-0.5" />,
        style: {
          backgroundColor: 'var(--color-info-bg)',
          borderColor: 'var(--color-info-border)',
          color: 'var(--color-info-text)',
        },
      };
    }
    if (status === 'warning') {
      return {
        label: '⚠ সতর্কতা',
        icon: <AlertTriangle size={14} className="shrink-0 mt-0.5" />,
        style: {
          backgroundColor: 'var(--color-warning-bg)',
          borderColor: 'var(--color-warning-border)',
          color: 'var(--color-warning-text)',
        },
      };
    }
    return {
      label: '✗ সমস্যা',
      icon: <XCircle size={14} className="shrink-0 mt-0.5" />,
      style: {
        backgroundColor: 'var(--color-danger-bg)',
        borderColor: 'var(--color-danger-border)',
        color: 'var(--color-danger-text)',
      },
    };
  };

  return (
    <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
      <div className="cs-module-header">
        <span
          className="text-[10px] font-mono font-bold uppercase tracking-widest block"
          style={{ color: 'var(--color-gold-accent)' }}
        >
          SECTION 9F • SUPER ADMIN READ-ONLY DIAGNOSTICS
        </span>
        <h3
          className="text-sm font-black flex items-center gap-2 mt-0.5"
          style={{ color: 'var(--color-text-primary)' }}
        >
          <ShieldCheck size={16} style={{ color: 'var(--color-gold-accent)' }} />
          Data Health Check (শুধু পড়ে রিপোর্ট দেয়)
        </h3>
        <p className="cs-help mt-0.5">
          কোম্পানির সেটিংস, রোল, প্রোডাক্ট অবস্থা, SKU, স্টক, অনাথ রেকর্ড, দৈনিক সামারি, Finance লেজার, Auth ও{' '}
          <code className="font-mono">dataEpoch</code> পরীক্ষা করে। <strong>কিছু লেখে না, মুছে না, কোনো লিসেনার খোলে না</strong> ও হিসাব লজিক বদলায় না।
        </p>
      </div>

      {/* Confirmation & Read Budget Box */}
      <div
        className="p-3.5 rounded-xl border text-xs space-y-2.5"
        style={{
          backgroundColor: 'var(--color-warning-bg)',
          borderColor: 'var(--color-warning-border)',
          color: 'var(--color-warning-text)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-bold">
            আনুমানিক সর্বোচ্চ রিড: <span className="font-mono">{plan.maxReads}</span> ডকুমেন্ট (কঠোর সীমা, 0 write, 0 delete)
          </div>
          <button
            type="button"
            onClick={() => setShowPlanBreakdown((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-bold underline cursor-pointer"
          >
            {showPlanBreakdown ? 'রিড তালিকা লুকাও' : 'রিড তালিকা দেখো'}
            {showPlanBreakdown ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>
        </div>

        {showPlanBreakdown && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1 text-[11px]">
            {plan.breakdown.map((row) => (
              <div
                key={row.labelBn}
                className="flex items-center justify-between px-2.5 py-1.5 rounded-lg border"
                style={{
                  borderColor: 'var(--color-warning-border)',
                  backgroundColor: 'rgba(255,255,255,0.06)',
                }}
              >
                <span className="truncate pr-2">{row.labelBn}</span>
                <span className="font-mono font-bold tabular-nums shrink-0">≤ {row.limit}</span>
              </div>
            ))}
          </div>
        )}

        <label className="flex items-start gap-2 cursor-pointer text-[11px]">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            className="mt-0.5 rounded"
            style={{ accentColor: 'var(--color-gold-accent)' }}
          />
          <span>
            নিশ্চিত করছি: সর্বোচ্চ {plan.maxReads}টি ডকুমেন্ট পড়ে শুধু স্বাস্থ্য রিপোর্ট তৈরি হবে (কোনো ডেটা পরিবর্তন বা ডিলিট হবে না)।
          </span>
        </label>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRun()}
            disabled={!confirmed || running}
            className="cs-btn-primary"
          >
            {running ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={13} />}
            <span>{running ? 'পরীক্ষা চলছে...' : 'Data Health Check চালান'}</span>
          </button>
          {report && (
            <>
              <button
                type="button"
                onClick={() => void handleDownloadExcel()}
                disabled={exportingExcel}
                className="cs-btn-secondary"
              >
                {exportingExcel ? <Loader2 size={13} className="animate-spin" /> : <FileSpreadsheet size={13} />}
                <span>Excel ডাউনলোড</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadJson}
                className="cs-btn-secondary"
              >
                <FileJson size={13} />
                <span>JSON ডাউনলোড</span>
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div
          className="p-3 rounded-xl border text-xs font-semibold"
          style={{
            backgroundColor: 'var(--color-danger-bg)',
            borderColor: 'var(--color-danger-border)',
            color: 'var(--color-danger-text)',
          }}
        >
          {error}
        </div>
      )}

      {report && (
        <div className="space-y-4">
          {/* Cached report meta */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]" style={{ color: 'var(--color-text-muted)' }}>
            <span>
              সর্বশেষ পরীক্ষা: <strong style={{ color: 'var(--color-text-primary)' }}>{formatDhakaDateTime(report.checkedAt)}</strong>
              {report.checkedByEmail ? ` (${report.checkedByEmail})` : ''}
            </span>
            <span className="font-mono">
              ব্যবহৃত রিড: {report.readsUsed} / {report.maxReadsBudget} • ০ Write • ০ Delete
            </span>
          </div>

          {/* Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
            <div
              className="p-2.5 rounded-xl border"
              style={{
                backgroundColor: 'var(--color-success-bg)',
                borderColor: 'var(--color-success-border)',
                color: 'var(--color-success-text)',
              }}
            >
              <span className="text-[10px] font-bold block">✓ ঠিক</span>
              <span className="font-mono font-black text-base tabular-nums">{report.totalOk}</span>
            </div>
            <div
              className="p-2.5 rounded-xl border"
              style={{
                backgroundColor: 'var(--color-info-bg)',
                borderColor: 'var(--color-info-border)',
                color: 'var(--color-info-text)',
              }}
            >
              <span className="text-[10px] font-bold block">ℹ নিজে তৈরি হবে</span>
              <span className="font-mono font-black text-base tabular-nums">{report.totalInfo ?? 0}</span>
            </div>
            <div
              className="p-2.5 rounded-xl border"
              style={{
                backgroundColor: 'var(--color-warning-bg)',
                borderColor: 'var(--color-warning-border)',
                color: 'var(--color-warning-text)',
              }}
            >
              <span className="text-[10px] font-bold block">⚠ সতর্কতা</span>
              <span className="font-mono font-black text-base tabular-nums">{report.totalWarning}</span>
            </div>
            <div
              className="p-2.5 rounded-xl border"
              style={{
                backgroundColor: 'var(--color-danger-bg)',
                borderColor: 'var(--color-danger-border)',
                color: 'var(--color-danger-text)',
              }}
            >
              <span className="text-[10px] font-bold block">✗ সমস্যা</span>
              <span className="font-mono font-black text-base tabular-nums">{report.totalError}</span>
            </div>
            <div className="cs-sub-surface p-2.5 rounded-xl">
              <span className="cs-label mb-0.5">ব্যবহৃত রিড</span>
              <span className="font-mono font-black text-base tabular-nums" style={{ color: 'var(--color-text-primary)' }}>
                {report.readsUsed}
              </span>
            </div>
          </div>

          {/* Product Status Breakdown Summary Card */}
          {report.productStatusBreakdown && (
            <div className="cs-sub-surface p-3.5 rounded-xl space-y-2 text-[11px]">
              <div className="font-black text-xs" style={{ color: 'var(--color-text-primary)' }}>
                প্রোডাক্ট অবস্থা অনুযায়ী (মোট {report.productStatusBreakdown.totalFetched}টি পড়া হয়েছে)
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="p-2 rounded-lg border" style={{ borderColor: 'var(--color-border-subtle)' }}>
                  <span className="block text-[10px]" style={{ color: 'var(--color-text-muted)' }}>Inventory (Approved)</span>
                  <span className="font-mono font-black text-sm tabular-nums" style={{ color: 'var(--color-success-text)' }}>
                    {report.productStatusBreakdown.inventoryApprovedCount}
                  </span>
                </div>
                <div className="p-2 rounded-lg border" style={{ borderColor: 'var(--color-border-subtle)' }}>
                  <span className="block text-[10px]" style={{ color: 'var(--color-text-muted)' }}>Pending Approvals</span>
                  <span className="font-mono font-black text-sm tabular-nums" style={{ color: 'var(--color-warning-text)' }}>
                    {report.productStatusBreakdown.pendingReviewCount}
                  </span>
                </div>
                <div className="p-2 rounded-lg border" style={{ borderColor: 'var(--color-border-subtle)' }}>
                  <span className="block text-[10px]" style={{ color: 'var(--color-text-muted)' }}>অতিরিক্ত / বাদ পড়া</span>
                  <span
                    className="font-mono font-black text-sm tabular-nums"
                    style={{
                      color:
                        report.productStatusBreakdown.extraCount > 0
                          ? 'var(--color-danger-text)'
                          : 'var(--color-text-primary)',
                    }}
                  >
                    {report.productStatusBreakdown.extraCount}
                  </span>
                </div>
                <div className="p-2 rounded-lg border" style={{ borderColor: 'var(--color-border-subtle)' }}>
                  <span className="block text-[10px]" style={{ color: 'var(--color-text-muted)' }}>Legacy Audit মোট</span>
                  <span className="font-mono font-black text-sm tabular-nums" style={{ color: 'var(--color-text-primary)' }}>
                    {report.productStatusBreakdown.totalFetched}
                  </span>
                </div>
              </div>
              {report.productStatusBreakdown.extraDocs.length > 0 && (
                <ul className="pl-3 list-disc font-mono text-[10px] space-y-0.5" style={{ color: 'var(--color-warning-text)' }}>
                  {report.productStatusBreakdown.extraDocs.map((d) => (
                    <li key={d.id} className="break-all">
                      {d.id} ({d.name}, SKU: {d.sku}) — status={d.status}, archived={String(d.archived)} — {d.excludedFromBn}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Important Notes (e.g. autoPosting OFF) */}
          {report.notesBn.length > 0 && (
            <div
              className="p-3 rounded-xl border text-xs space-y-1"
              style={{
                backgroundColor: 'var(--color-info-bg)',
                borderColor: 'var(--color-info-border)',
                color: 'var(--color-info-text)',
              }}
            >
              {report.notesBn.map((n, i) => (
                <div key={i} className="font-semibold">• {n}</div>
              ))}
            </div>
          )}

          {/* Priority Fix Order */}
          {report.fixPriorityOrder.length > 0 && (
            <div className="cs-sub-surface p-3.5 rounded-xl space-y-2">
              <div className="text-xs font-black flex items-center gap-1.5" style={{ color: 'var(--color-text-primary)' }}>
                <Download size={13} style={{ color: 'var(--color-gold-accent)' }} />
                প্রথমে কোনটা ঠিক করতে হবে (প্রস্তাবিত ক্রম — স্বয়ংক্রিয়ভাবে চালানো হয় না)
              </div>
              <ol className="space-y-1.5 text-[11px] max-h-56 overflow-y-auto pr-1">
                {report.fixPriorityOrder.map((item, idx) => {
                  const badge = statusBadge(item.status);
                  return (
                    <li
                      key={`prio_${item.id}`}
                      className="p-2 rounded-lg border flex items-start gap-2"
                      style={{ borderColor: 'var(--color-border-subtle)' }}
                    >
                      <span className="font-mono font-black shrink-0" style={{ color: 'var(--color-text-muted)' }}>
                        {idx + 1}.
                      </span>
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold" style={{ color: badge.style.color }}>
                            {badge.label}
                          </span>
                          <span className="font-bold" style={{ color: 'var(--color-text-primary)' }}>
                            {item.titleBn}
                          </span>
                        </div>
                        <div style={{ color: 'var(--color-text-muted)' }}>{item.reasonBn}</div>
                        <div className="font-medium" style={{ color: 'var(--color-info-text)' }}>
                          প্রস্তাবিত মেরামত: {item.proposedSafeFixBn} ({item.whereToFixBn})
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
          )}

          {/* Status Filter Buttons */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {(
              [
                { id: 'all', label: `সব (${report.findings.length})` },
                { id: 'error', label: `✗ সমস্যা (${report.totalError})` },
                { id: 'warning', label: `⚠ সতর্কতা (${report.totalWarning})` },
                { id: 'info', label: `ℹ নিজে তৈরি হবে (${report.totalInfo ?? 0})` },
                { id: 'ok', label: `✓ ঠিক (${report.totalOk})` },
              ] as Array<{ id: StatusFilter; label: string }>
            ).map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() => setStatusFilter(btn.id)}
                className="px-2.5 py-1 rounded-lg border font-bold cursor-pointer transition-colors"
                style={
                  statusFilter === btn.id
                    ? {
                        backgroundColor: 'var(--color-gold-accent)',
                        borderColor: 'var(--color-gold-accent)',
                        color: 'var(--color-gold-text-on-accent)',
                      }
                    : {
                        backgroundColor: 'transparent',
                        borderColor: 'var(--color-border-primary)',
                        color: 'var(--color-text-primary)',
                      }
                }
              >
                {btn.label}
              </button>
            ))}
          </div>

          {/* Detailed Section-by-Section Findings */}
          <div className="space-y-2">
            {report.sections.map((sec) => {
              const secItems = filteredFindings.filter((f) => f.section === sec.id);
              if (secItems.length === 0) return null;
              const isOpen = expandedSections[sec.id] ?? (sec.errorCount > 0 || statusFilter !== 'all');
              return (
                <div
                  key={sec.id}
                  className="rounded-xl border overflow-hidden"
                  style={{ borderColor: 'var(--color-border-primary)' }}
                >
                  <button
                    type="button"
                    onClick={() => toggleSection(sec.id)}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-xs font-bold cursor-pointer cs-sub-surface"
                  >
                    <span style={{ color: 'var(--color-text-primary)' }}>{sec.titleBn}</span>
                    <span className="flex items-center gap-2 font-mono text-[11px] shrink-0">
                      {sec.okCount > 0 && <span style={{ color: 'var(--color-success-text)' }}>✓{sec.okCount}</span>}
                      {(sec.infoCount ?? 0) > 0 && <span style={{ color: 'var(--color-info-text)' }}>ℹ{sec.infoCount}</span>}
                      {sec.warningCount > 0 && <span style={{ color: 'var(--color-warning-text)' }}>⚠{sec.warningCount}</span>}
                      {sec.errorCount > 0 && <span style={{ color: 'var(--color-danger-text)' }}>✗{sec.errorCount}</span>}
                      {isOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </span>
                  </button>

                  {isOpen && (
                    <div className="divide-y text-[11px]" style={{ borderColor: 'var(--color-border-subtle)' }}>
                      {secItems.map((item) => {
                        const badge = statusBadge(item.status);
                        return (
                          <div
                            key={item.id}
                            className="p-3 space-y-1"
                            style={{ borderColor: 'var(--color-border-subtle)' }}
                          >
                            <div className="flex items-start gap-2">
                              <span style={{ color: badge.style.color }}>{badge.icon}</span>
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="flex flex-wrap items-center justify-between gap-1">
                                  <span className="font-bold" style={{ color: 'var(--color-text-primary)' }}>
                                    {item.titleBn}
                                  </span>
                                  <span className="font-mono text-[10px]" style={{ color: 'var(--color-text-muted)' }}>
                                    {item.target}
                                  </span>
                                </div>
                                <div style={{ color: 'var(--color-text-secondary)' }}>{item.reasonBn}</div>
                                {item.status !== 'ok' && (
                                  <div className="text-[10.5px]" style={{ color: 'var(--color-info-text)' }}>
                                    কোথায়: {item.whereToFixBn} • প্রস্তাবিত: {item.proposedSafeFixBn}
                                  </div>
                                )}
                                {item.details && item.details.length > 0 && (
                                  <ul
                                    className="mt-1 pl-3 space-y-0.5 font-mono text-[10px] list-disc"
                                    style={{ color: 'var(--color-text-muted)' }}
                                  >
                                    {item.details.map((d, i) => (
                                      <li key={i} className="break-all">{d}</li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Separate Safe Create-If-Not-Exists Default Document Provisioner */}
      <div
        className="pt-4 mt-2 border-t space-y-3"
        style={{ borderColor: 'var(--color-border-primary)' }}
      >
        <div>
          <h4
            className="text-xs font-black flex items-center gap-1.5"
            style={{ color: 'var(--color-text-primary)' }}
          >
            <PlusCircle size={14} style={{ color: 'var(--color-gold-accent)' }} />
            অনুপস্থিত ডিফল্ট ডকুমেন্ট তৈরি করো (আলাদা নিরাপদ টুল)
          </h4>
          <p className="cs-help mt-0.5">
            উপরের Data Health Check থেকে সম্পূর্ণ আলাদা। এটি শুধু <strong>অনুপস্থিত</strong> নন-ফাইন্যান্সিয়াল ডিফল্ট ডকুমেন্ট (যেমন{' '}
            <code className="font-mono">rolePermissions</code>, <code className="font-mono">preOrderSettings</code> ও কাউন্টার) তৈরি করে —{' '}
            <strong>runTransaction-এ বিদ্যমান ডকুমেন্ট কখনো ওভাররাইট করে না</strong> এবং Finance ডেটা/ব্যালেন্স স্পর্শ করে না।
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handlePlanDefaults()}
            disabled={planningDefaults || provisioningDefaults}
            className="cs-btn-secondary"
          >
            {planningDefaults ? <Loader2 size={13} className="animate-spin" /> : <Info size={13} />}
            <span>{planningDefaults ? 'যাচাই চলছে...' : 'কোনগুলো অনুপস্থিত যাচাই করো (প্রিভিউ)'}</span>
          </button>
        </div>

        {provisionError && (
          <div
            className="p-2.5 rounded-xl border text-xs font-semibold"
            style={{
              backgroundColor: 'var(--color-danger-bg)',
              borderColor: 'var(--color-danger-border)',
              color: 'var(--color-danger-text)',
            }}
          >
            {provisionError}
          </div>
        )}

        {defaultDocPlan && (
          <div className="cs-sub-surface p-3.5 rounded-xl space-y-2.5 text-[11px]">
            <div className="flex flex-wrap items-center justify-between gap-2 font-bold" style={{ color: 'var(--color-text-primary)' }}>
              <span>
                তৈরি হবে: <span className="font-mono">{defaultDocPlan.plannedWrites}</span>টি | আগে থেকেই আছে:{' '}
                <span className="font-mono">{defaultDocPlan.existingItems.length}</span>টি
              </span>
              <span className="font-mono" style={{ color: 'var(--color-text-muted)' }}>
                প্রিভিউ রিড: {defaultDocPlan.estimatedReads} • সম্ভাব্য Write: {defaultDocPlan.plannedWrites}
              </span>
            </div>

            {defaultDocPlan.missingItems.length === 0 ? (
              <div
                className="p-2.5 rounded-lg border font-semibold"
                style={{
                  backgroundColor: 'var(--color-success-bg)',
                  borderColor: 'var(--color-success-border)',
                  color: 'var(--color-success-text)',
                }}
              >
                ✓ সব নিরাপদ ডিফল্ট ডকুমেন্ট আগে থেকেই বিদ্যমান — নতুন কিছু তৈরি করার প্রয়োজন নেই।
              </div>
            ) : (
              <>
                <ul className="space-y-1.5">
                  {defaultDocPlan.missingItems.map((item) => (
                    <li
                      key={item.path}
                      className="p-2 rounded-lg border"
                      style={{ borderColor: 'var(--color-border-subtle)' }}
                    >
                      <div className="font-mono font-bold" style={{ color: 'var(--color-text-primary)' }}>
                        + {item.path} ({item.labelBn})
                      </div>
                      <div style={{ color: 'var(--color-text-muted)' }}>{item.descriptionBn}</div>
                    </li>
                  ))}
                </ul>

                <label className="flex items-start gap-2 cursor-pointer" style={{ color: 'var(--color-text-primary)' }}>
                  <input
                    type="checkbox"
                    checked={provisionConfirmed}
                    onChange={(e) => setProvisionConfirmed(e.target.checked)}
                    className="mt-0.5 rounded"
                    style={{ accentColor: 'var(--color-gold-accent)' }}
                  />
                  <span>
                    নিশ্চিত করছি: উপরের {defaultDocPlan.plannedWrites}টি অনুপস্থিত ডকুমেন্ট create-if-not-exists দিয়ে তৈরি হবে (আগের কোনো ডকুমেন্ট ওভাররাইট হবে না ও Finance ডেটা বদলাবে না)।
                  </span>
                </label>

                <button
                  type="button"
                  onClick={() => void handleApplyMissingDefaults()}
                  disabled={!provisionConfirmed || provisioningDefaults}
                  className="cs-btn-primary"
                >
                  {provisioningDefaults ? <Loader2 size={13} className="animate-spin" /> : <PlusCircle size={13} />}
                  <span>
                    {provisioningDefaults
                      ? 'তৈরি হচ্ছে...'
                      : 'অনুপস্থিত ডিফল্ট ডকুমেন্ট তৈরি করো'}
                  </span>
                </button>
              </>
            )}
          </div>
        )}

        {provisionResult && (
          <div
            className="p-3 rounded-xl border text-[11px] space-y-1"
            style={{
              backgroundColor: 'var(--color-info-bg)',
              borderColor: 'var(--color-info-border)',
              color: 'var(--color-info-text)',
            }}
          >
            <div className="font-bold">
              ফলাফল: তৈরি হয়েছে {provisionResult.createdCount}টি | স্কিপ (আগে ছিল) {provisionResult.skippedCount}টি | ত্রুটি{' '}
              {provisionResult.errorCount}টি
            </div>
            <ul className="pl-3 list-disc font-mono text-[10px]">
              {provisionResult.results.map((r) => (
                <li key={r.path}>
                  {r.path}: {r.messageBn}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
};
