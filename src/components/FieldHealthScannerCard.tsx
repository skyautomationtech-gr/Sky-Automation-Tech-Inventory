import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Loader2,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import {
  FIELD_HEALTH_COLLECTIONS,
  MAX_SINGLE_COLLECTION_SCAN_LIMIT,
  applySafeFieldFixes,
  estimateFieldHealthScanPlan,
  scanFirestoreFieldHealth,
  type FieldHealthFixResult,
  type FieldHealthScanReport,
  type FieldHealthScope,
} from '../firebase/fieldHealthScanner';
import type { UserProfile } from '../types';

interface FieldHealthScannerCardProps {
  user: UserProfile | null;
}

export const FieldHealthScannerCard: React.FC<FieldHealthScannerCardProps> = ({ user }) => {
  const [scope, setScope] = useState<FieldHealthScope>('SETTINGS_ONLY');
  const [maxDocs, setMaxDocs] = useState<number>(25);
  const [scanConfirmed, setScanConfirmed] = useState(false);
  const [runningScan, setRunningScan] = useState(false);
  const [scanError, setScanError] = useState('');
  const [report, setReport] = useState<FieldHealthScanReport | null>(null);

  const [fixConfirmed, setFixConfirmed] = useState(false);
  const [applyingFixes, setApplyingFixes] = useState(false);
  const [fixResult, setFixResult] = useState<FieldHealthFixResult | null>(null);

  const plan = useMemo(
    () =>
      estimateFieldHealthScanPlan({
        scope,
        requestedMaxDocs: scope === 'ALL_CORE' ? 64 : maxDocs,
      }),
    [scope, maxDocs]
  );

  const handleRunScan = async () => {
    if (!scanConfirmed || runningScan) return;
    setRunningScan(true);
    setScanError('');
    setFixResult(null);
    setFixConfirmed(false);
    try {
      const res = await scanFirestoreFieldHealth(plan, user);
      setReport(res);
    } catch (err: any) {
      setScanError(err?.message || 'Field health scan failed.');
    } finally {
      setRunningScan(false);
    }
  };

  const handleApplyFixes = async () => {
    if (!report || !fixConfirmed || applyingFixes) return;
    setApplyingFixes(true);
    setScanError('');
    try {
      const res = await applySafeFieldFixes(report.findings, user);
      setFixResult(res);
      setFixConfirmed(false);
    } catch (err: any) {
      setScanError(err?.message || 'Safe auto-fix failed.');
    } finally {
      setApplyingFixes(false);
    }
  };

  return (
    <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-4">
      <div className="border-b border-slate-100 dark:border-slate-800 pb-3">
        <span className="text-[10px] font-mono font-bold text-amber-600 uppercase tracking-widest block">
          SECTION 5E • SUPER ADMIN FIELD HEALTH DIAGNOSTICS
        </span>
        <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2 mt-0.5">
          <Database size={16} className="text-amber-500" />
          Missing Required Field Scanner &amp; Safe Repair (Dry-Run First)
        </h3>
        <p className="text-xs text-slate-500 mt-0.5">
          Checks if any accidentally deleted Firestore document field breaks queries, settings, or{' '}
          <code className="font-mono">firestore.rules</code>. Never runs automatically, never overwrites existing values, and never touches financial balances.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
            Check Scope
          </label>
          <select
            value={scope}
            onChange={(e) => {
              setScope(e.target.value as FieldHealthScope);
              setScanConfirmed(false);
              setFixConfirmed(false);
            }}
            className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-2 text-xs font-semibold"
          >
            <option value="SETTINGS_ONLY">Critical Settings, Counters &amp; Summaries (11 docs)</option>
            <option value="ALL_CORE">All Core Collections (Distributed &lt;= 64 sample docs)</option>
            {FIELD_HEALTH_COLLECTIONS.map((colName) => (
              <option key={colName} value={colName}>
                {colName}
              </option>
            ))}
          </select>
        </div>

        {scope !== 'SETTINGS_ONLY' && scope !== 'ALL_CORE' && (
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              Sample Size (Hard Cap: {MAX_SINGLE_COLLECTION_SCAN_LIMIT})
            </label>
            <input
              type="number"
              min={1}
              max={MAX_SINGLE_COLLECTION_SCAN_LIMIT}
              value={maxDocs}
              onChange={(e) => {
                const val = Math.min(
                  MAX_SINGLE_COLLECTION_SCAN_LIMIT,
                  Math.max(1, Number(e.target.value) || 1)
                );
                setMaxDocs(val);
                setScanConfirmed(false);
              }}
              className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-2 text-xs font-mono font-bold"
            />
          </div>
        )}
      </div>

      <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/60 text-xs space-y-2">
        <div className="font-bold text-amber-900 dark:text-amber-200">{plan.confirmationText}</div>
        <label className="flex items-start gap-2 cursor-pointer text-[11px] text-amber-900/90 dark:text-amber-200/90">
          <input
            type="checkbox"
            checked={scanConfirmed}
            onChange={(e) => setScanConfirmed(e.target.checked)}
            className="mt-0.5 rounded border-amber-400 text-amber-500"
          />
          <span>
            Confirm read-only dry-run scan of up to {plan.estimatedReads} document(s).
          </span>
        </label>
        <button
          type="button"
          onClick={() => void handleRunScan()}
          disabled={!scanConfirmed || runningScan}
          className="px-3.5 py-2 bg-slate-950 hover:bg-slate-900 text-amber-400 font-bold text-xs rounded-xl inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          {runningScan ? <Loader2 size={13} className="animate-spin" /> : <Database size={13} />}
          <span>{runningScan ? 'Checking Fields...' : 'Run Field Health Check'}</span>
        </button>
      </div>

      {scanError && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-200 font-semibold">
          {scanError}
        </div>
      )}

      {report && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
              <span className="text-[10px] text-slate-500 uppercase block">Docs Checked</span>
              <span className="font-mono font-black text-base">{report.scannedDocs}</span>
            </div>
            <div className="p-2.5 rounded-xl bg-rose-50/70 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-800/60">
              <span className="text-[10px] text-rose-700 dark:text-rose-300 uppercase block">Critical Missing</span>
              <span className="font-mono font-black text-base text-rose-800 dark:text-rose-200">
                {report.criticalCount}
              </span>
            </div>
            <div className="p-2.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/60">
              <span className="text-[10px] text-amber-700 dark:text-amber-300 uppercase block">Query-Index Missing</span>
              <span className="font-mono font-black text-base text-amber-900 dark:text-amber-200">
                {report.queryIndexCount}
              </span>
            </div>
            <div className="p-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/60">
              <span className="text-[10px] text-emerald-700 dark:text-emerald-300 uppercase block">Safe Auto-Fixable</span>
              <span className="font-mono font-black text-base text-emerald-800 dark:text-emerald-200">
                {report.autoFixableCount}
              </span>
            </div>
          </div>

          {report.findings.length === 0 ? (
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-200 font-semibold flex items-center gap-2">
              <CheckCircle2 size={15} className="shrink-0" />
              <span>All {report.scannedDocs} scanned document(s) have their required fields intact.</span>
            </div>
          ) : (
            <div className="max-h-72 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-xl divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {report.findings.map((finding) => (
                <div key={finding.docPath} className="p-3 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-bold text-slate-900 dark:text-white break-all">
                      {finding.docPath}
                    </span>
                    <span className="text-[11px] text-slate-500">{finding.docLabel}</span>
                  </div>
                  <div className="space-y-1">
                    {finding.issues.map((iss, idx) => (
                      <div
                        key={`${finding.docPath}_${iss.field}_${idx}`}
                        className="flex items-start gap-2 text-[11px]"
                      >
                        {iss.severity === 'critical' ? (
                          <ShieldAlert size={13} className="text-rose-500 shrink-0 mt-0.5" />
                        ) : iss.severity === 'query_index' ? (
                          <AlertTriangle size={13} className="text-amber-500 shrink-0 mt-0.5" />
                        ) : (
                          <Wrench size={13} className="text-emerald-600 shrink-0 mt-0.5" />
                        )}
                        <div className="min-w-0">
                          <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                            {iss.field}
                          </span>{' '}
                          <span className="text-slate-600 dark:text-slate-400">— {iss.reason}</span>
                          {iss.canAutoFix && (
                            <span className="ml-1.5 font-mono text-emerald-700 dark:text-emerald-300 font-semibold">
                              [Safe default: {JSON.stringify(iss.suggestedValue)}]
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                  {finding.recoveryHint && (
                    <div className="text-[11px] text-sky-700 dark:text-sky-300 font-medium pt-0.5">
                      Fix hint: {finding.recoveryHint}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {report.autoFixableCount > 0 && (
            <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/60 space-y-2 text-xs">
              <label className="flex items-start gap-2 cursor-pointer text-[11px] text-emerald-900 dark:text-emerald-200">
                <input
                  type="checkbox"
                  checked={fixConfirmed}
                  onChange={(e) => setFixConfirmed(e.target.checked)}
                  className="mt-0.5 rounded border-emerald-400 text-emerald-600"
                />
                <span>
                  Restore only the {report.autoFixableCount} safe missing non-financial field(s) above (`active`, `archived`, `stockStatus`, `productIds`, `reviewIndex`). Does not touch balances, roles, or existing values.
                </span>
              </label>
              <button
                type="button"
                onClick={() => void handleApplyFixes()}
                disabled={!fixConfirmed || applyingFixes}
                className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {applyingFixes ? <Loader2 size={13} className="animate-spin" /> : <Wrench size={13} />}
                <span>{applyingFixes ? 'Applying Safe Fixes...' : 'Apply Safe Auto-Fixes'}</span>
              </button>
            </div>
          )}

          {fixResult && (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 text-xs space-y-1">
              <div className="font-bold text-slate-900 dark:text-white">
                Restored {fixResult.fixedFields} field(s) across {fixResult.fixedDocs} document(s).
                {fixResult.skippedDocs > 0 && ` Skipped ${fixResult.skippedDocs} document(s) needing manual repair first.`}
              </div>
              {fixResult.errors.length > 0 && (
                <div className="text-[11px] font-mono text-rose-600 space-y-0.5">
                  {fixResult.errors.map((err, i) => (
                    <div key={i}>{err}</div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
