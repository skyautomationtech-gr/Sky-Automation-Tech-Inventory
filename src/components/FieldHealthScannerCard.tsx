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
    <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
      <div className="cs-module-header">
        <span
          className="text-[10px] font-mono font-bold uppercase tracking-widest block"
          style={{ color: 'var(--color-gold-accent)' }}
        >
          SECTION 9F • SUPER ADMIN FIELD HEALTH DIAGNOSTICS
        </span>
        <h3 className="text-sm font-black flex items-center gap-2 mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
          <Database size={16} style={{ color: 'var(--color-gold-accent)' }} />
          Missing Required Field Scanner &amp; Safe Repair (Dry-Run First)
        </h3>
        <p className="cs-help mt-0.5">
          Checks if any accidentally deleted Firestore document field breaks queries, settings, or{' '}
          <code className="font-mono">firestore.rules</code>. Never runs automatically, never overwrites existing values, and never touches financial balances.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="cs-label" htmlFor="cs-fh-scope">Check Scope</label>
          <select
            id="cs-fh-scope"
            value={scope}
            onChange={(e) => {
              setScope(e.target.value as FieldHealthScope);
              setScanConfirmed(false);
              setFixConfirmed(false);
            }}
            className="cs-input font-semibold"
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
            <label className="cs-label" htmlFor="cs-fh-size">
              Sample Size (Hard Cap: {MAX_SINGLE_COLLECTION_SCAN_LIMIT})
            </label>
            <input
              id="cs-fh-size"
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
              className="cs-input font-mono font-bold"
            />
          </div>
        )}
      </div>

      <div
        className="p-3.5 rounded-xl border text-xs space-y-2.5"
        style={{
          backgroundColor: 'var(--color-warning-bg)',
          borderColor: 'var(--color-warning-border)',
          color: 'var(--color-warning-text)',
        }}
      >
        <div className="font-bold">{plan.confirmationText}</div>
        <label className="flex items-start gap-2 cursor-pointer text-[11px]">
          <input
            type="checkbox"
            checked={scanConfirmed}
            onChange={(e) => setScanConfirmed(e.target.checked)}
            className="mt-0.5 rounded"
            style={{ accentColor: 'var(--color-gold-accent)' }}
          />
          <span>
            Confirm read-only dry-run scan of up to {plan.estimatedReads} document(s).
          </span>
        </label>
        <button
          type="button"
          onClick={() => void handleRunScan()}
          disabled={!scanConfirmed || runningScan}
          className="cs-btn-primary"
        >
          {runningScan ? <Loader2 size={13} className="animate-spin" /> : <Database size={13} />}
          <span>{runningScan ? 'Checking Fields...' : 'Run Field Health Check'}</span>
        </button>
      </div>

      {scanError && (
        <div
          className="p-3 rounded-xl border text-xs font-semibold"
          style={{
            backgroundColor: 'var(--color-danger-bg)',
            borderColor: 'var(--color-danger-border)',
            color: 'var(--color-danger-text)',
          }}
        >
          {scanError}
        </div>
      )}

      {report && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="cs-sub-surface p-2.5 rounded-xl">
              <span className="cs-label mb-0.5">Docs Checked</span>
              <span className="font-mono font-black text-base tabular-nums" style={{ color: 'var(--color-text-primary)' }}>
                {report.scannedDocs}
              </span>
            </div>
            <div
              className="p-2.5 rounded-xl border"
              style={{
                backgroundColor: 'var(--color-danger-bg)',
                borderColor: 'var(--color-danger-border)',
                color: 'var(--color-danger-text)',
              }}
            >
              <span className="text-[10px] font-bold uppercase block">Critical Missing</span>
              <span className="font-mono font-black text-base tabular-nums">
                {report.criticalCount}
              </span>
            </div>
            <div
              className="p-2.5 rounded-xl border"
              style={{
                backgroundColor: 'var(--color-warning-bg)',
                borderColor: 'var(--color-warning-border)',
                color: 'var(--color-warning-text)',
              }}
            >
              <span className="text-[10px] font-bold uppercase block">Query-Index Missing</span>
              <span className="font-mono font-black text-base tabular-nums">
                {report.queryIndexCount}
              </span>
            </div>
            <div
              className="p-2.5 rounded-xl border"
              style={{
                backgroundColor: 'var(--color-success-bg)',
                borderColor: 'var(--color-success-border)',
                color: 'var(--color-success-text)',
              }}
            >
              <span className="text-[10px] font-bold uppercase block">Safe Auto-Fixable</span>
              <span className="font-mono font-black text-base tabular-nums">
                {report.autoFixableCount}
              </span>
            </div>
          </div>

          {report.findings.length === 0 ? (
            <div
              className="p-3 rounded-xl border text-xs font-semibold flex items-center gap-2"
              style={{
                backgroundColor: 'var(--color-success-bg)',
                borderColor: 'var(--color-success-border)',
                color: 'var(--color-success-text)',
              }}
            >
              <CheckCircle2 size={15} className="shrink-0" />
              <span>All {report.scannedDocs} scanned document(s) have their required fields intact.</span>
            </div>
          ) : (
            <div
              className="max-h-72 overflow-y-auto border rounded-xl divide-y text-xs"
              style={{ borderColor: 'var(--color-border-primary)' }}
            >
              {report.findings.map((finding) => (
                <div
                  key={finding.docPath}
                  className="p-3 space-y-1.5"
                  style={{ borderColor: 'var(--color-border-subtle)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-bold break-all" style={{ color: 'var(--color-text-primary)' }}>
                      {finding.docPath}
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--color-text-muted)' }}>
                      {finding.docLabel}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {finding.issues.map((iss, idx) => (
                      <div
                        key={`${finding.docPath}_${iss.field}_${idx}`}
                        className="flex items-start gap-2 text-[11px]"
                      >
                        {iss.severity === 'critical' ? (
                          <ShieldAlert size={13} className="shrink-0 mt-0.5" style={{ color: 'var(--color-danger-text)' }} />
                        ) : iss.severity === 'query_index' ? (
                          <AlertTriangle size={13} className="shrink-0 mt-0.5" style={{ color: 'var(--color-warning-text)' }} />
                        ) : (
                          <Wrench size={13} className="shrink-0 mt-0.5" style={{ color: 'var(--color-success-text)' }} />
                        )}
                        <div className="min-w-0">
                          <span className="font-mono font-bold" style={{ color: 'var(--color-text-primary)' }}>
                            {iss.field}
                          </span>{' '}
                          <span style={{ color: 'var(--color-text-muted)' }}>— {iss.reason}</span>
                          {iss.canAutoFix && (
                            <span className="ml-1.5 font-mono font-semibold" style={{ color: 'var(--color-success-text)' }}>
                              [Safe default: {JSON.stringify(iss.suggestedValue)}]
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                  {finding.recoveryHint && (
                    <div className="text-[11px] font-medium pt-0.5" style={{ color: 'var(--color-info-text)' }}>
                      Fix hint: {finding.recoveryHint}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {report.autoFixableCount > 0 && (
            <div
              className="p-3 rounded-xl border space-y-2 text-xs"
              style={{
                backgroundColor: 'var(--color-success-bg)',
                borderColor: 'var(--color-success-border)',
                color: 'var(--color-success-text)',
              }}
            >
              <label className="flex items-start gap-2 cursor-pointer text-[11px]">
                <input
                  type="checkbox"
                  checked={fixConfirmed}
                  onChange={(e) => setFixConfirmed(e.target.checked)}
                  className="mt-0.5 rounded"
                  style={{ accentColor: 'var(--color-success-text)' }}
                />
                <span>
                  Restore only the {report.autoFixableCount} safe missing non-financial field(s) above (`active`, `archived`, `stockStatus`, `productIds`, `reviewIndex`). Does not touch balances, roles, or existing values.
                </span>
              </label>
              <button
                type="button"
                onClick={() => void handleApplyFixes()}
                disabled={!fixConfirmed || applyingFixes}
                className="cs-btn-secondary"
              >
                {applyingFixes ? <Loader2 size={13} className="animate-spin" /> : <Wrench size={13} />}
                <span>{applyingFixes ? 'Applying Safe Fixes...' : 'Apply Safe Auto-Fixes'}</span>
              </button>
            </div>
          )}

          {fixResult && (
            <div className="cs-sub-surface p-3 rounded-xl text-xs space-y-1">
              <div className="font-bold" style={{ color: 'var(--color-text-primary)' }}>
                Restored {fixResult.fixedFields} field(s) across {fixResult.fixedDocs} document(s).
                {fixResult.skippedDocs > 0 && ` Skipped ${fixResult.skippedDocs} document(s) needing manual repair first.`}
              </div>
              {fixResult.errors.length > 0 && (
                <div className="text-[11px] font-mono space-y-0.5" style={{ color: 'var(--color-danger-text)' }}>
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
