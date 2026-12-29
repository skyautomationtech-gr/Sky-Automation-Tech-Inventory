import React, { useEffect, useState } from 'react';
import SafeModalPortal from './SafeModalPortal';
import {
  X,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Database,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import {
  REBUILD_MAX_MIRRORS_READ,
  REBUILD_MAX_PRODUCTS_READ,
  REBUILD_MAX_TOTAL_READS,
  executeStaffCatalogRebuild,
  previewStaffCatalogRebuild,
  type StaffCatalogRebuildPreview,
  type StaffCatalogRebuildResult,
} from '../utils/staffCatalog';

interface RebuildStaffCatalogModalProps {
  isOpen: boolean;
  onClose: () => void;
  isSuperAdmin: boolean;
}

export function RebuildStaffCatalogModal({
  isOpen,
  onClose,
  isSuperAdmin,
}: RebuildStaffCatalogModalProps) {
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [preview, setPreview] = useState<StaffCatalogRebuildPreview | null>(null);
  const [result, setResult] = useState<StaffCatalogRebuildResult | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setPreview(null);
    setResult(null);
    setConfirmed(false);
    setError('');
  }, [isOpen]);

  if (!isOpen || !isSuperAdmin) return null;

  const handleLoadPreview = async () => {
    setLoadingPreview(true);
    setError('');
    setResult(null);
    setConfirmed(false);
    try {
      const plan = await previewStaffCatalogRebuild();
      setPreview(plan);
    } catch (err: any) {
      setError(err?.message || 'Preview লোড করতে সমস্যা হয়েছে।');
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleExecute = async () => {
    if (!preview || !confirmed) return;
    setExecuting(true);
    setError('');
    try {
      const res = await executeStaffCatalogRebuild(preview);
      setResult(res);
    } catch (err: any) {
      setError(err?.message || 'Rebuild চালানো সম্ভব হয়নি (rules চেক করুন)।');
    } finally {
      setExecuting(false);
    }
  };

  return (
    <SafeModalPortal isOpen={isOpen && isSuperAdmin} onClose={onClose} disableClose={executing}>
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-4 backdrop-blur-md animate-fade-in"
      style={{ backgroundColor: 'rgba(6, 10, 22, 0.78)' }}
      onClick={() => { if (!executing) onClose(); }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="rebuild-staff-catalog-title"
    >
      <div
        className="sm-glass-card w-full max-w-xl rounded-2xl border shadow-2xl overflow-hidden"
        style={{
          borderColor: 'var(--color-border-primary)',
          backgroundColor: 'var(--color-surface-card)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-start justify-between gap-3 px-5 py-4 border-b"
          style={{ borderColor: 'var(--color-border-subtle)' }}
        >
          <div className="flex items-start gap-3 min-w-0">
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border"
              style={{
                backgroundColor: 'rgba(212, 175, 55, 0.12)',
                borderColor: 'rgba(212, 175, 55, 0.35)',
                color: 'var(--color-gold-accent)',
              }}
            >
              <Database size={18} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2
                  id="rebuild-staff-catalog-title"
                  className="text-base font-bold truncate"
                  style={{ color: 'var(--color-text-primary)' }}
                >
                  Rebuild Staff Catalog
                </h2>
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider border"
                  style={{
                    backgroundColor: 'rgba(212, 175, 55, 0.1)',
                    borderColor: 'rgba(212, 175, 55, 0.3)',
                    color: 'var(--color-gold-accent)',
                  }}
                >
                  <ShieldCheck size={11} /> Super Admin
                </span>
              </div>
              <p className="text-xs mt-0.5" style={{ color: 'var(--color-text-muted)' }}>
                Viewer অ্যাপের জন্য <span className="font-mono">staff_catalog</span> মিরর সিঙ্ক করুন (কোনো ডিলিট নেই, কোনো cost ফিল্ড যাবে না)।
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={executing}
            className="p-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
            style={{ color: 'var(--color-text-muted)' }}
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Read Cap Info */}
          <div
            className="rounded-xl p-3.5 border text-xs flex items-start gap-2.5"
            style={{
              backgroundColor: 'var(--color-surface-muted)',
              borderColor: 'var(--color-border-primary)',
              color: 'var(--color-text-secondary)',
            }}
          >
            <AlertTriangle size={15} className="shrink-0 mt-0.5" style={{ color: 'var(--color-gold-accent)' }} />
            <div className="space-y-1">
              <p className="font-semibold" style={{ color: 'var(--color-text-primary)' }}>
                সর্বোচ্চ রিড সীমা: {REBUILD_MAX_TOTAL_READS} রিড (হার্ড ক্যাপ)
              </p>
              <p>
                Preview লোড করলে সর্বোচ্চ <span className="font-mono tabular-nums">{REBUILD_MAX_PRODUCTS_READ}</span>টি products এবং{' '}
                <span className="font-mono tabular-nums">{REBUILD_MAX_MIRRORS_READ}</span>টি staff_catalog ডকুমেন্ট পড়া হবে। পুরোনো বা orphan মিরর ডিলিট না করে শুধু{' '}
                <span className="font-mono">active: false</span> করা হবে।
              </p>
            </div>
          </div>

          {error && (
            <div
              className="rounded-xl p-3 border text-xs font-semibold flex items-start gap-2"
              style={{
                backgroundColor: 'var(--color-danger-bg)',
                borderColor: 'var(--color-danger-border)',
                color: 'var(--color-danger-text)',
              }}
            >
              <AlertTriangle size={15} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Step 1: Load Preview */}
          {!preview && !result && (
            <div className="flex items-center justify-end pt-1">
              <button
                type="button"
                onClick={handleLoadPreview}
                disabled={loadingPreview}
                className="sm-btn-press inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg cursor-pointer disabled:opacity-50"
              >
                {loadingPreview ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    Preview লোড হচ্ছে...
                  </>
                ) : (
                  <>
                    <RefreshCw size={15} />
                    Load Preview
                  </>
                )}
              </button>
            </div>
          )}

          {/* Step 2: Preview Summary + Confirmation */}
          {preview && !result && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {[
                  { label: 'Products স্ক্যান', value: preview.productsScanned },
                  { label: 'নতুন তৈরি', value: preview.toCreate, accent: 'var(--color-success-text)' },
                  { label: 'আপডেট হবে', value: preview.toUpdate, accent: 'var(--color-gold-accent)' },
                  { label: 'Inactive হবে', value: preview.toDeactivate, accent: 'var(--color-warning-text)' },
                ].map((stat) => (
                  <div
                    key={stat.label}
                    className="rounded-xl p-3 border"
                    style={{
                      backgroundColor: 'var(--color-surface-muted)',
                      borderColor: 'var(--color-border-primary)',
                    }}
                  >
                    <p className="text-[11px] font-medium" style={{ color: 'var(--color-text-muted)' }}>
                      {stat.label}
                    </p>
                    <p
                      className="text-xl font-bold font-mono tabular-nums mt-0.5"
                      style={{ color: stat.accent || 'var(--color-text-primary)' }}
                    >
                      {stat.value}
                    </p>
                  </div>
                ))}
              </div>

              <div
                className="rounded-xl p-3 border text-xs flex flex-wrap items-center justify-between gap-2"
                style={{
                  backgroundColor: 'var(--color-surface-muted)',
                  borderColor: 'var(--color-border-subtle)',
                  color: 'var(--color-text-secondary)',
                }}
              >
                <span>
                  Active মিরর: <strong className="font-mono tabular-nums" style={{ color: 'var(--color-success-text)' }}>{preview.activeCount}</strong> · Inactive (rejected/archived): <strong className="font-mono tabular-nums" style={{ color: 'var(--color-text-primary)' }}>{preview.inactiveCount}</strong>
                </span>
                <span>
                  ব্যবহৃত রিড: <strong className="font-mono tabular-nums" style={{ color: 'var(--color-gold-accent)' }}>{preview.readsUsed}</strong> / {REBUILD_MAX_TOTAL_READS}
                </span>
              </div>

              {preview.readCapReached && (
                <div
                  className="rounded-xl p-3 border text-xs font-medium flex items-start gap-2"
                  style={{
                    backgroundColor: 'var(--color-warning-bg)',
                    borderColor: 'var(--color-warning-border)',
                    color: 'var(--color-warning-text)',
                  }}
                >
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  <span>
                    সতর্কতা: হার্ড রিড ক্যাপ ({REBUILD_MAX_PRODUCTS_READ} products / {REBUILD_MAX_MIRRORS_READ} mirrors) স্পর্শ করেছে। শুধু স্ক্যান করা ডকুমেন্টগুলো আপডেট হবে।
                  </span>
                </div>
              )}

              <label
                className="flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer select-none"
                style={{
                  backgroundColor: confirmed ? 'rgba(212, 175, 55, 0.08)' : 'var(--color-surface-muted)',
                  borderColor: confirmed ? 'rgba(212, 175, 55, 0.45)' : 'var(--color-border-primary)',
                }}
              >
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-amber-500 rounded cursor-pointer"
                />
                <span className="text-xs leading-relaxed" style={{ color: 'var(--color-text-primary)' }}>
                  আমি নিশ্চিত করছি যে {preview.toCreate}টি নতুন তৈরি, {preview.toUpdate}টি আপডেট ও {preview.toDeactivate}টি orphan মিরর <span className="font-mono">active: false</span> করা হবে (কোনো ডিলিট হবে না)।
                </span>
              </label>

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleLoadPreview}
                  disabled={loadingPreview || executing}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold border cursor-pointer disabled:opacity-40"
                  style={{
                    backgroundColor: 'var(--color-surface-muted)',
                    borderColor: 'var(--color-border-primary)',
                    color: 'var(--color-text-primary)',
                  }}
                >
                  পুনরায় Preview
                </button>
                <button
                  type="button"
                  onClick={handleExecute}
                  disabled={!confirmed || executing}
                  className="sm-btn-press inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {executing ? (
                    <>
                      <Loader2 size={15} className="animate-spin" />
                      Rebuild চলছে...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 size={15} />
                      Rebuild শুরু করুন
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Step 3: Result */}
          {result && (
            <div className="space-y-4">
              <div
                className="rounded-xl p-4 border space-y-3"
                style={{
                  backgroundColor: 'var(--color-success-bg)',
                  borderColor: 'var(--color-success-border)',
                  color: 'var(--color-success-text)',
                }}
              >
                <div className="flex items-center gap-2 font-bold text-sm">
                  <CheckCircle2 size={17} />
                  <span>Staff Catalog Rebuild সম্পন্ন হয়েছে</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div>
                    <span className="opacity-80 block">তৈরি হয়েছে</span>
                    <strong className="text-base font-mono tabular-nums">{result.created}</strong>
                  </div>
                  <div>
                    <span className="opacity-80 block">আপডেট হয়েছে</span>
                    <strong className="text-base font-mono tabular-nums">{result.updated}</strong>
                  </div>
                  <div>
                    <span className="opacity-80 block">Deactivated</span>
                    <strong className="text-base font-mono tabular-nums">{result.deactivated}</strong>
                  </div>
                  <div>
                    <span className="opacity-80 block">ব্যবহৃত রিড</span>
                    <strong className="text-base font-mono tabular-nums">{result.readsUsed}</strong>
                  </div>
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  className="sm-btn-press px-4 py-2 rounded-xl text-sm font-bold bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg cursor-pointer"
                >
                  বন্ধ করুন
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
    </SafeModalPortal>
  );
}
