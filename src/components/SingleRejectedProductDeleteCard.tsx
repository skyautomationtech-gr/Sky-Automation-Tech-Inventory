import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Search,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  MAX_REFERENCE_SCAN_TOTAL_DOCS,
  TARGET_REJECTED_PRODUCT_ID,
  TARGET_REJECTED_PRODUCT_NAME_HINT,
  TARGET_REJECTED_PRODUCT_SKU,
  executeSingleRejectedProductDelete,
  formatBengaliNumber,
  previewSingleRejectedProductCleanup,
  type RejectedProductDeleteResult,
  type RejectedProductPreviewReport,
} from '../firebase/singleRejectedProductCleanup';
import { removeProductFromCaches } from '../firebase/db';
import { formatDhakaDateTime } from '../utils/dhakaDate';
import type { UserProfile } from '../types';

interface SingleRejectedProductDeleteCardProps {
  user: UserProfile | null;
}

export const SingleRejectedProductDeleteCard: React.FC<SingleRejectedProductDeleteCardProps> = ({
  user,
}) => {
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [confirmNonZeroStock, setConfirmNonZeroStock] = useState(false);
  const [preview, setPreview] = useState<RejectedProductPreviewReport | null>(null);
  const [deleteResult, setDeleteResult] = useState<RejectedProductDeleteResult | null>(null);
  const [error, setError] = useState('');

  const handlePreview = async () => {
    if (loadingPreview || deleting) return;
    setLoadingPreview(true);
    setError('');
    setConfirmed(false);
    setConfirmNonZeroStock(false);
    setDeleteResult(null);
    try {
      const report = await previewSingleRejectedProductCleanup(user);
      setPreview(report);
    } catch (err: any) {
      setError(err?.message || 'প্রিভিউ লোড করতে সমস্যা হয়েছে।');
    } finally {
      setLoadingPreview(false);
    }
  };

  const canSubmitDelete =
    Boolean(preview?.canDelete) &&
    confirmed &&
    (!preview?.requiresNonZeroStockAck || confirmNonZeroStock);

  const handleDelete = async () => {
    if (deleting || loadingPreview || !canSubmitDelete) return;
    setDeleting(true);
    setError('');
    try {
      const result = await executeSingleRejectedProductDelete(user, {
        confirmed: true,
        confirmNonZeroStock: preview?.requiresNonZeroStockAck ? confirmNonZeroStock : false,
      });
      removeProductFromCaches(TARGET_REJECTED_PRODUCT_ID);
      setDeleteResult(result);
      setConfirmed(false);
      setConfirmNonZeroStock(false);
      setPreview(null);
    } catch (err: any) {
      setError(err?.message || 'মোছার সময় সমস্যা হয়েছে।');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
      <div className="cs-module-header flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border"
            style={{
              backgroundColor: 'var(--color-danger-bg)',
              borderColor: 'var(--color-danger-border)',
              color: 'var(--color-danger-text)',
            }}
          >
            <Trash2 size={17} />
          </div>
          <div className="min-w-0">
            <span
              className="text-[10px] font-mono font-bold uppercase tracking-widest block"
              style={{ color: 'var(--color-danger-text)' }}
            >
              SECTION 9G • SUPER ADMIN ONE-TIME CLEANUP
            </span>
            <h3 className="text-sm font-black mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
              এককালীন Rejected প্রোডাক্ট ডিলিট টুল
            </h3>
            <p className="cs-help mt-0.5">
              টার্গেট কোডে নির্দিষ্ট:{' '}
              <code className="font-mono font-bold">products/{TARGET_REJECTED_PRODUCT_ID}</code> (
              {TARGET_REJECTED_PRODUCT_SKU} — {TARGET_REJECTED_PRODUCT_NAME_HINT})। অন্য কোনো প্রোডাক্ট,{' '}
              <code className="font-mono">dashboard_summary</code>, কাউন্টার বা Finance ডেটা কখনো ছোঁবে না।
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handlePreview()}
          disabled={loadingPreview || deleting}
          className="cs-btn-secondary shrink-0"
        >
          {loadingPreview ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
          <span>{loadingPreview ? 'যাচাই হচ্ছে...' : 'ধাপ ১: প্রিভিউ (শুধু পড়া)'}</span>
        </button>
      </div>

      {error && (
        <div
          className="p-3 rounded-xl border text-xs font-semibold flex items-start gap-2"
          style={{
            backgroundColor: 'var(--color-danger-bg)',
            borderColor: 'var(--color-danger-border)',
            color: 'var(--color-danger-text)',
          }}
        >
          <XCircle size={15} className="shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {deleteResult && (
        <div
          className="p-3.5 rounded-xl border text-xs space-y-2"
          style={{
            backgroundColor: 'var(--color-success-bg)',
            borderColor: 'var(--color-success-border)',
            color: 'var(--color-success-text)',
          }}
        >
          <div className="font-bold flex items-center gap-2">
            <CheckCircle2 size={15} className="shrink-0" />
            <span>
              একটি writeBatch-এ মোট {deleteResult.batchWriteCount}টি ডকুমেন্ট সফলভাবে মুছে ফেলা হয়েছে (
              {formatDhakaDateTime(deleteResult.executedAt)})।
            </span>
          </div>
          <div className="text-[11px] font-semibold">
            মুছে ফেলা প্রোডাক্ট: {deleteResult.deletedProduct.name || '—'} • SKU:{' '}
            <span className="font-mono">{deleteResult.deletedProduct.sku || '—'}</span> • স্টক:{' '}
            <span className="font-mono tabular-nums">
              {formatBengaliNumber(deleteResult.deletedProduct.stock)} ({deleteResult.deletedProduct.stock})
            </span>
          </div>
          <ul className="list-disc pl-5 font-mono text-[11px] space-y-0.5">
            {deleteResult.deletedPaths.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          {deleteResult.skippedForeignIndexPaths.length > 0 && (
            <div className="text-[11px] opacity-90">
              অন্য প্রোডাক্টের মালিকানাধীন হওয়ায় বাদ রাখা হয়েছে:{' '}
              <span className="font-mono">{deleteResult.skippedForeignIndexPaths.join(', ')}</span>
            </div>
          )}
        </div>
      )}

      {preview && (
        <div className="space-y-4">
          {/* Step 1A: Target Product Details */}
          <div className="cs-sub-surface rounded-xl p-3.5 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold" style={{ color: 'var(--color-text-primary)' }}>
                প্রোডাক্ট তথ্য ({preview.targetProductId})
              </span>
              <span
                className="font-mono text-[11px]"
                style={{ color: 'var(--color-text-muted)' }}
              >
                মোট আনুমানিক রিড: {preview.totalReadsEstimate} • রেফারেন্স স্ক্যান:{' '}
                {preview.totalReferenceDocsScanned}/{MAX_REFERENCE_SCAN_TOTAL_DOCS}
              </span>
            </div>

            {preview.exists && preview.product ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                <div className="space-y-0.5">
                  <span className="cs-label mb-0">নাম</span>
                  <span className="font-bold block break-words" style={{ color: 'var(--color-text-primary)' }}>
                    {preview.product.name || '—'}
                  </span>
                </div>
                <div className="space-y-0.5">
                  <span className="cs-label mb-0">SKU</span>
                  <span className="font-mono font-bold block" style={{ color: 'var(--color-text-primary)' }}>
                    {preview.product.sku || '—'}
                  </span>
                </div>
                <div className="space-y-0.5">
                  <span className="cs-label mb-0">Status</span>
                  <span
                    className="font-mono font-bold block"
                    style={{
                      color:
                        preview.product.status === 'rejected'
                          ? 'var(--color-success-text)'
                          : 'var(--color-danger-text)',
                    }}
                  >
                    {preview.product.status || '(খালি)'}
                  </span>
                </div>
                <div className="space-y-0.5">
                  <span className="cs-label mb-0">Archived</span>
                  <span className="font-mono font-bold block" style={{ color: 'var(--color-text-primary)' }}>
                    {preview.product.archived ? 'true' : 'false'}
                  </span>
                </div>
                <div className="space-y-0.5">
                  <span className="cs-label mb-0">Stock</span>
                  <span
                    className="font-mono font-bold tabular-nums block"
                    style={{
                      color:
                        preview.product.effectiveStock === 0
                          ? 'var(--color-success-text)'
                          : 'var(--color-warning-text)',
                    }}
                  >
                    {preview.product.totalStockField} (variant: {preview.product.variantStockSum})
                  </span>
                </div>
                <div className="space-y-0.5">
                  <span className="cs-label mb-0">createdAt</span>
                  <span className="font-mono tabular-nums block" style={{ color: 'var(--color-text-primary)' }}>
                    {preview.product.createdAt ? formatDhakaDateTime(preview.product.createdAt) : '—'}
                  </span>
                </div>
              </div>
            ) : (
              <div className="text-xs font-semibold" style={{ color: 'var(--color-warning-text)' }}>
                products/{preview.targetProductId} ডকুমেন্টটি পাওয়া যায়নি।
              </div>
            )}
          </div>

          {/* Step 1B: Index Documents */}
          <div className="cs-sub-surface rounded-xl p-3.5 space-y-2 text-xs">
            <div className="font-bold" style={{ color: 'var(--color-text-primary)' }}>
              productSkuIndex ও productBarcodeIndex ডকুমেন্ট ({preview.indexDocs.length}টি পাওয়া গেছে)
            </div>
            {preview.indexDocs.length === 0 ? (
              <p className="cs-help">কোনো সংশ্লিষ্ট index ডকুমেন্ট পাওয়া যায়নি।</p>
            ) : (
              <div className="space-y-1.5">
                {preview.indexDocs.map((idxDoc) => (
                  <div
                    key={idxDoc.path}
                    className="p-2 rounded-lg border flex flex-wrap items-center justify-between gap-2 text-[11px]"
                    style={{
                      borderColor: idxDoc.ownedByTarget
                        ? 'var(--color-danger-border)'
                        : 'var(--color-warning-border)',
                      backgroundColor: idxDoc.ownedByTarget
                        ? 'var(--color-danger-bg)'
                        : 'var(--color-warning-bg)',
                      color: idxDoc.ownedByTarget
                        ? 'var(--color-danger-text)'
                        : 'var(--color-warning-text)',
                    }}
                  >
                    <span className="font-mono font-bold break-all">
                      {idxDoc.path} {idxDoc.rawValue ? `(${idxDoc.rawValue})` : ''}
                    </span>
                    <span className="font-semibold">
                      {idxDoc.ownedByTarget
                        ? 'এই প্রোডাক্টের — একসাথে মুছবে'
                        : `অন্য প্রোডাক্টের (${idxDoc.ownerProductId || 'অজানা'}) — বাদ থাকবে`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Step 1C: Bounded Reference Check (<= 50 docs total) */}
          <div className="cs-sub-surface rounded-xl p-3.5 space-y-2 text-xs">
            <div className="font-bold" style={{ color: 'var(--color-text-primary)' }}>
              ব্যবহার যাচাই (সর্বোচ্চ {MAX_REFERENCE_SCAN_TOTAL_DOCS} ডকুমেন্ট স্ক্যান)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
              {preview.references.map((ref) => {
                const isIssue = ref.matchedDocIds.length > 0 || Boolean(ref.error);
                return (
                  <div
                    key={ref.collection}
                    className="p-2.5 rounded-lg border space-y-1 text-[11px]"
                    style={{
                      borderColor: isIssue
                        ? 'var(--color-danger-border)'
                        : 'var(--color-border-subtle)',
                      backgroundColor: isIssue
                        ? 'var(--color-danger-bg)'
                        : 'var(--color-surface-card)',
                      color: isIssue ? 'var(--color-danger-text)' : 'var(--color-text-primary)',
                    }}
                  >
                    <div className="font-mono font-bold">{ref.collection}</div>
                    <div className="tabular-nums opacity-85">
                      স্ক্যান: {ref.scannedDocs}/{ref.limit}
                      {ref.truncated && ref.strategy === 'bounded_scan' ? ' (সীমাবদ্ধ)' : ''}
                    </div>
                    {ref.error ? (
                      <div className="font-semibold">{ref.error}</div>
                    ) : ref.matchedDocIds.length > 0 ? (
                      <div className="font-bold">মিল: {ref.matchedDocIds.length}টি</div>
                    ) : (
                      <div className="font-semibold" style={{ color: 'var(--color-success-text)' }}>
                        ০টি মিল
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Warnings */}
          {preview.warningsBn.length > 0 && (
            <div
              className="p-3 rounded-xl border text-xs space-y-1"
              style={{
                backgroundColor: 'var(--color-warning-bg)',
                borderColor: 'var(--color-warning-border)',
                color: 'var(--color-warning-text)',
              }}
            >
              {preview.warningsBn.map((w, i) => (
                <div key={i} className="flex items-start gap-2">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {/* Step 2 & Step 3: Gate Outcome & Confirmed Single-Batch Delete */}
          {preview.canDelete ? (
            <div
              className="p-3.5 rounded-xl border space-y-3 text-xs"
              style={{
                backgroundColor: 'var(--color-danger-bg)',
                borderColor: 'var(--color-danger-border)',
                color: 'var(--color-danger-text)',
              }}
            >
              <div className="font-bold flex items-center gap-2">
                <ShieldAlert size={15} className="shrink-0" />
                <span>সব শর্ত পূরণ হয়েছে — শুধু নিচের ডকুমেন্টগুলো এক writeBatch-এ মুছে যাবে:</span>
              </div>
              <ul className="list-disc pl-5 font-mono text-[11px] space-y-0.5">
                <li>products/{TARGET_REJECTED_PRODUCT_ID}</li>
                {preview.ownedIndexDocs.map((d) => (
                  <li key={d.path}>{d.path}</li>
                ))}
              </ul>
              <label className="flex items-start gap-2 cursor-pointer text-[11px] font-semibold">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                  className="mt-0.5 rounded"
                  style={{ accentColor: 'var(--color-danger-text)' }}
                />
                <span>
                  আমি নিশ্চিত করছি যে উপরের rejected প্রোডাক্ট (কোনো order/invoice/stockLog/preOrder/stockPurchase-এ অব্যবহৃত) এবং এর নিজস্ব index ডকুমেন্টগুলো স্থায়ীভাবে মুছে ফেলতে চাই।
                </span>
              </label>
              {preview.requiresNonZeroStockAck && (
                <label
                  className="flex items-start gap-2 cursor-pointer text-[11px] font-semibold p-2.5 rounded-lg border"
                  style={{
                    backgroundColor: 'var(--color-warning-bg)',
                    borderColor: 'var(--color-warning-border)',
                    color: 'var(--color-warning-text)',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={confirmNonZeroStock}
                    onChange={(e) => setConfirmNonZeroStock(e.target.checked)}
                    className="mt-0.5 rounded"
                    style={{ accentColor: 'var(--color-warning-text)' }}
                  />
                  <span>
                    আমি নিশ্চিত করছি এই rejected প্রোডাক্টের স্টক (
                    {formatBengaliNumber(preview.nonZeroStockValue)}) বাস্তবে নেই, এটা ভুল/টেস্ট ডেটা
                  </span>
                </label>
              )}
              <button
                type="button"
                onClick={() => void handleDelete()}
                disabled={!canSubmitDelete || deleting}
                className="cs-btn-danger"
              >
                {deleting ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                <span>{deleting ? 'মুছে ফেলা হচ্ছে...' : 'মুছো'}</span>
              </button>
            </div>
          ) : (
            <div
              className="p-3.5 rounded-xl border space-y-2 text-xs"
              style={{
                backgroundColor: 'var(--color-warning-bg)',
                borderColor: 'var(--color-warning-border)',
                color: 'var(--color-warning-text)',
              }}
            >
              <div className="font-bold flex items-center gap-2">
                <XCircle size={15} className="shrink-0" />
                <span>মোছার শর্ত পূরণ হয়নি — &ldquo;মুছো&rdquo; বোতাম নিষ্ক্রিয় রাখা হয়েছে:</span>
              </div>
              <ul className="list-disc pl-5 space-y-0.5">
                {preview.blockReasonsBn.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
              <button type="button" disabled className="cs-btn-danger opacity-50 cursor-not-allowed">
                <Trash2 size={13} />
                <span>মুছো</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
