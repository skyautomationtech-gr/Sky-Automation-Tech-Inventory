import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { PreOrderIntegrityReport } from '../../types';
import { runPreOrderIntegrityCheck } from '../../firebase/preOrderDb';
import { Badge, Button, Modal, Skeleton } from '../../design-system';

export interface PreOrderIntegrityModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectPreOrder?: (preOrderId: string) => void;
}

export const PreOrderIntegrityModal: React.FC<PreOrderIntegrityModalProps> = ({
  isOpen,
  onClose,
  onSelectPreOrder,
}) => {
  const [report, setReport] = useState<PreOrderIntegrityReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [filterSeverity, setFilterSeverity] = useState<
    'all' | 'error' | 'warning'
  >('all');
  const [confirmOpen, setConfirmOpen] = useState(true);

  const runCheck = async () => {
    setConfirmOpen(false);
    setLoading(true);
    setError('');
    try {
      const res = await runPreOrderIntegrityCheck();
      setReport(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to run integrity check.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && !report) {
      setConfirmOpen(true);
    }
  }, [isOpen, report]);

  const filteredIssues = (report?.issues || []).filter(
    (issue) => filterSeverity === 'all' || issue.severity === filterSeverity
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Pre-Order Financial & Stock Integrity Check"
      subtitle="Read-only cross-audit of payment ledgers, supplier allocations, stock reservations, invoices, and accounting postings"
      size="xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {(['all', 'error', 'warning'] as const).map((sev) => (
              <button
                key={sev}
                type="button"
                onClick={() => setFilterSeverity(sev)}
                className={`sm-btn-press px-3 py-1 rounded-lg text-xs font-semibold border cursor-pointer capitalize ${
                  filterSeverity === sev
                    ? 'border-gold-500 bg-gold-500/15 text-gold-300'
                    : 'border-[var(--color-border-primary)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-card-hover)]'
                }`}
              >
                {sev}
              </button>
            ))}
          </div>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            isLoading={loading}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
            onClick={() => setConfirmOpen(true)}
          >
            Re-run Audit
          </Button>
        </div>

        {confirmOpen && !loading ? (
          <div className="p-5 rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] space-y-3 text-xs">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-[var(--color-warning-text)] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-bold text-[var(--color-warning-text)]">
                  Confirm Integrity Check
                </div>
                <p className="text-[var(--color-text-primary)] leading-relaxed">
                  This read-only audit <strong>will read about 1,400–1,600 documents</strong> (up to 200 pre-orders, 500 postings, 200 orders, 200 invoices, products, and 300 supplier payments). Payment/receipt/cost subcollections are read only for orders whose parent summary does not reconcile.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button variant="primary" size="sm" onClick={runCheck}>
                Confirm &amp; Run Audit
              </Button>
            </div>
          </div>
        ) : loading && !report ? (
          <div className="space-y-2">
            <Skeleton className="h-16 w-full rounded-xl" />
            <Skeleton className="h-32 w-full rounded-xl" />
          </div>
        ) : error ? (
          <div className="p-4 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-xs text-[var(--color-danger-text)]">
            {error}
          </div>
        ) : report ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
              <div className="p-3 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-input-bg)]">
                <div className="text-[11px] text-[var(--color-text-muted)]">Pre-Orders Audited</div>
                <div className="text-lg font-mono font-bold text-[var(--color-text-primary)]">
                  {report.checkedCount}
                </div>
              </div>
              <div className="p-3 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-input-bg)]">
                <div className="text-[11px] text-[var(--color-text-muted)]">Total Findings</div>
                <div className="text-lg font-mono font-bold text-[var(--color-text-primary)]">
                  {report.issueCount}
                </div>
              </div>
              <div className="p-3 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)]">
                <div className="text-[11px] text-[var(--color-danger-text)]">Errors</div>
                <div className="text-lg font-mono font-bold text-[var(--color-danger-text)]">
                  {report.errorCount}
                </div>
              </div>
              <div className="p-3 rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)]">
                <div className="text-[11px] text-[var(--color-warning-text)]">Warnings</div>
                <div className="text-lg font-mono font-bold text-[var(--color-warning-text)]">
                  {report.warningCount}
                </div>
              </div>
            </div>

            {filteredIssues.length === 0 ? (
              <div className="p-8 rounded-xl border border-[var(--color-success-border)] bg-[var(--color-success-bg)] text-center space-y-2">
                <CheckCircle2 className="w-8 h-8 text-[var(--color-success-text)] mx-auto" />
                <div className="text-sm font-bold text-[var(--color-success-text)]">
                  Zero discrepancies detected
                </div>
                <p className="text-xs text-[var(--color-text-secondary)]">
                  All audited pre-order payment ledgers, stock reservations, sales conversions, and accounting postings reconcile cleanly.
                </p>
              </div>
            ) : (
              <div className="max-h-[420px] overflow-y-auto divide-y divide-[var(--color-border-subtle)] border border-[var(--color-border-primary)] rounded-xl">
                {filteredIssues.map((issue, idx) => (
                  <div
                    key={`${issue.preOrderId}_${issue.code}_${idx}`}
                    className="p-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-[var(--color-surface-card)]"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge
                          variant={issue.severity === 'error' ? 'danger' : 'warning'}
                          size="xs"
                        >
                          {issue.severity}
                        </Badge>
                        <button
                          type="button"
                          onClick={() => {
                            if (onSelectPreOrder && issue.preOrderId) {
                              onClose();
                              onSelectPreOrder(issue.preOrderId);
                            }
                          }}
                          className="font-mono font-bold text-gold-400 hover:underline cursor-pointer"
                        >
                          {issue.preOrderNumber}
                        </button>
                        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]">
                          {issue.code}
                        </span>
                      </div>
                      <p className="text-[var(--color-text-primary)]">
                        {issue.message}
                      </p>
                      {(issue.expected !== undefined || issue.actual !== undefined) && (
                        <div className="text-[11px] font-mono text-[var(--color-text-muted)]">
                          Expected: {String(issue.expected ?? '—')} • Actual:{' '}
                          {String(issue.actual ?? '—')}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : null}

        <div className="flex items-center justify-between pt-2 border-t border-[var(--color-border-subtle)] text-[11px] text-[var(--color-text-muted)]">
          <span className="flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5 text-gold-400" />
            Read-only diagnostic; modifies zero records.
          </span>
          <Button variant="primary" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Modal>
  );
};

export default PreOrderIntegrityModal;
