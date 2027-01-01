import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  X,
  Check,
  Edit3,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  ImageOff,
  Maximize2,
  User,
  Calendar,
  Clock,
  Tag,
  Layers,
  Package,
  FileText,
  History,
  AlertTriangle,
  ShieldCheck,
  Loader2,
} from 'lucide-react';
import Barcode from './Barcode';
import ErrorBoundary from './ErrorBoundary';
import { registerModalEscape, useBodyScrollLock } from '../hooks/useBodyScrollLock';
import {
  evaluatePendingProductChecks,
  getPendingAgeInfo,
} from '../utils/pendingApprovals';
import {
  CompanySettings,
  Product,
  RolePermissionsMap,
  SubBrand,
  UserProfile as UserType,
} from '../types';
import {
  normalizeProductImages,
  buildCategoryPathLabel,
} from '../utils/productImageUpload';
import { imgUrl as toSizedImgUrl } from '../utils/imgUrl';
import { formatBrandBadgeMeta } from '../utils/subBrands';
import {
  canViewProductCost,
  computeVariantProfitMargin,
  formatPriceRange,
  formatVariantLabel,
  getActiveVariants,
  getProductCostPriceRange,
  getProductSellingPriceRange,
  isVariantActive,
  resolveVariantCostPrice,
  resolveVariantReorderThreshold,
  resolveVariantSellingPrice,
  resolveVariantSkuFallback,
} from '../utils/productVariants';

interface PendingProductReviewModalProps {
  product: Product | null;
  isOpen: boolean;
  isStaff: boolean;
  user?: UserType | null;
  rolePermissions?: RolePermissionsMap | null;
  canApprove: boolean;
  canEdit: boolean;
  actionLoading?: boolean;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
  onClose: () => void;
  onEdit: (product: Product) => void;
  onRequestApprove: (product: Product) => void;
  onConfirmReject: (product: Product, reason: string) => Promise<void> | void;
  isDuplicate?: boolean;
  queueIndex?: number;
  queueTotal?: number;
  hasPrev?: boolean;
  hasNext?: boolean;
  onNavigatePrev?: () => void;
  onNavigateNext?: () => void;
}

function formatDateTime(ts?: number): string {
  if (!ts || Number.isNaN(ts)) return 'Unknown date';
  return new Date(ts).toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getInitials(name: string): string {
  const parts = (name || 'U').trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return (parts[0] || 'U').slice(0, 2).toUpperCase();
}

export default function PendingProductReviewModal({
  product,
  isOpen,
  isStaff,
  user,
  rolePermissions,
  canApprove,
  canEdit,
  actionLoading = false,
  subBrands,
  companySettings,
  onClose,
  onEdit,
  onRequestApprove,
  onConfirmReject,
  isDuplicate = false,
  queueIndex,
  queueTotal,
  hasPrev = false,
  hasNext = false,
  onNavigatePrev,
  onNavigateNext,
}: PendingProductReviewModalProps) {
  const [selectedImageIdx, setSelectedImageIdx] = useState(0);
  const [brokenImages, setBrokenImages] = useState<Record<number, boolean>>({});
  const [avatarFailed, setAvatarFailed] = useState(false);

  // Full-size Lightbox state
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);
  const [lightboxZoom, setLightboxZoom] = useState(1);

  // Reject Reason Modal state
  const [isRejectDialogOpen, setIsRejectDialogOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectError, setRejectError] = useState('');
  const [submittingReject, setSubmittingReject] = useState(false);

  const images = useMemo(() => (product ? normalizeProductImages(product) : []), [product]);

  useEffect(() => {
    setSelectedImageIdx(0);
    setBrokenImages({});
    setAvatarFailed(false);
    setIsLightboxOpen(false);
    setLightboxZoom(1);
    setIsRejectDialogOpen(false);
    setRejectReason('');
    setRejectError('');
  }, [product?.id, isOpen]);

  // Clamp selected index when images change after edit
  useEffect(() => {
    if (selectedImageIdx >= images.length && images.length > 0) {
      setSelectedImageIdx(0);
    }
  }, [images.length, selectedImageIdx]);

  // Keyboard navigation for Lightbox, Reject dialog, and Review Modal
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isRejectDialogOpen) {
        if (e.key === 'Escape' && !submittingReject) {
          e.preventDefault();
          e.stopPropagation();
          setIsRejectDialogOpen(false);
        }
        return;
      }

      if (isLightboxOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          setIsLightboxOpen(false);
          setLightboxZoom(1);
        } else if (e.key === 'ArrowRight' && images.length > 1) {
          e.preventDefault();
          setSelectedImageIdx((prev) => (prev + 1) % images.length);
          setLightboxZoom(1);
        } else if (e.key === 'ArrowLeft' && images.length > 1) {
          e.preventDefault();
          setSelectedImageIdx((prev) => (prev - 1 + images.length) % images.length);
          setLightboxZoom(1);
        } else if (e.key === '+' || e.key === '=') {
          e.preventDefault();
          setLightboxZoom((z) => Math.min(3, Number((z + 0.5).toFixed(1))));
        } else if (e.key === '-') {
          e.preventDefault();
          setLightboxZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))));
        }
        return;
      }

      if (e.key === 'Escape' && !actionLoading) {
        // Only close if no higher-z modal (like ProductFormModal z-75 or ConfirmDialog z-100) is open
        const higherModal = document.querySelector('[data-product-form-modal="true"], [data-confirm-dialog="true"]');
        if (!higherModal) {
          e.preventDefault();
          onClose();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isOpen,
    isLightboxOpen,
    isRejectDialogOpen,
    submittingReject,
    actionLoading,
    images.length,
    onClose,
  ]);

  // Register with shared Android Back / Escape LIFO stack
  useEffect(() => {
    if (!isOpen || !product) return;
    const unregister = registerModalEscape(
      () => {
        if (isRejectDialogOpen) {
          if (!submittingReject) setIsRejectDialogOpen(false);
          return;
        }
        if (isLightboxOpen) {
          setIsLightboxOpen(false);
          setLightboxZoom(1);
          return;
        }
        if (!actionLoading) {
          onClose();
        }
      },
      () => {
        if (typeof document !== 'undefined') {
          const higherModal = document.querySelector(
            '[data-product-form-modal="true"], [data-confirm-dialog="true"]'
          );
          if (higherModal) return false;
        }
        return !(submittingReject || actionLoading);
      }
    );
    return unregister;
  }, [isOpen, product?.id, isRejectDialogOpen, isLightboxOpen, submittingReject, actionLoading, onClose]);

  useBodyScrollLock(Boolean(isOpen && product));

  if (!isOpen || !product || typeof document === 'undefined') return null;

  const canViewCost = user ? canViewProductCost(user, rolePermissions) : !isStaff;
  const variants = product.variants || [];
  const activeVariants = getActiveVariants(product);
  const archivedVariantCount = Math.max(0, variants.length - activeVariants.length);
  const totalStock = activeVariants.reduce((sum, v) => sum + (Number(v.stock) || 0), 0);
  const categoryPath = buildCategoryPathLabel(product);
  const submitterName = product.submittedBy?.name || product.createdBy || 'Unknown';
  const submitterRole = product.submittedBy?.role || 'operator';
  const submitterPhoto = product.submittedBy?.photoUrl;
  const submittedTimestamp = product.submittedAt || product.createdAt;
  const sellingRange = getProductSellingPriceRange(product);
  const costRange = getProductCostPriceRange(product);
  const sellingPrice = sellingRange.min;
  const costPrice = costRange.min;
  const profit = sellingPrice - costPrice;
  const marginPct = sellingPrice > 0 ? Math.round((profit / sellingPrice) * 100) : 0;
  const checklistItems = evaluatePendingProductChecks(product, isDuplicate);
  const warningCount = checklistItems.filter((c) => c.severity !== 'pass').length;
  const ageInfo = getPendingAgeInfo(product);

  const historyList = Array.isArray(product.editHistory)
    ? [...product.editHistory].sort((a, b) => (b.editedAt || 0) - (a.editedAt || 0))
    : [];

  const activeImageSrc = images[selectedImageIdx];
  const activeImageBroken = Boolean(brokenImages[selectedImageIdx]);

  const handleOpenLightbox = (idx: number) => {
    setSelectedImageIdx(idx);
    setLightboxZoom(1);
    setIsLightboxOpen(true);
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = rejectReason.trim();
    if (!trimmed) {
      setRejectError('Please provide a clear rejection reason so the submitter knows what to fix.');
      return;
    }
    setRejectError('');
    setSubmittingReject(true);
    try {
      await onConfirmReject(product, trimmed);
      setIsRejectDialogOpen(false);
      setRejectReason('');
    } catch (err: any) {
      setRejectError(err?.message || 'Failed to reject product.');
    } finally {
      setSubmittingReject(false);
    }
  };

  const statusBadge =
    product.status === 'rejected'
      ? {
          label: 'Rejected',
          cls: 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]',
        }
      : product.status === 'approved'
      ? {
          label: 'Approved',
          cls: 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]',
        }
      : {
          label: 'Pending Review',
          cls: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]',
        };

  return createPortal(
    <div
      data-pending-review-modal="true"
      role="dialog"
      aria-modal="true"
      aria-label={`Review ${product.name}`}
      className="fixed inset-0 z-[70] flex flex-col bg-[var(--color-bg-primary)] text-[var(--color-text-primary)]"
    >
      {/* Top Sticky Glass Header */}
      <header className="shrink-0 bg-[var(--color-surface-card)]/90 backdrop-blur-md border-b border-[var(--color-border-primary)] px-4 sm:px-6 lg:px-8 py-3 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onClose}
            disabled={actionLoading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-subtle)] text-[var(--color-text-primary)] text-xs font-bold transition-colors cursor-pointer shrink-0 sm-btn-press"
          >
            <ArrowLeft size={15} />
            <span>Back</span>
          </button>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              {(() => {
                const badge = formatBrandBadgeMeta(product.subBrand, subBrands, companySettings);
                return (
                  <span
                    style={badge.badgeStyle}
                    className="text-[10px] font-mono font-black px-2 py-0.5 rounded-md uppercase border"
                  >
                    {badge.shortLabel}
                  </span>
                );
              })()}
              <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${statusBadge.cls}`}>
                {statusBadge.label}
              </span>
              <span className="text-xs font-mono text-[var(--color-text-muted)] truncate">
                SKU: {product.sku}
              </span>
              {product.status === 'pending_review' && (
                <span
                  className={`text-[11px] font-semibold inline-flex items-center gap-1 tabular-nums ${
                    ageInfo.severity === 'danger'
                      ? 'text-[var(--color-danger-text)]'
                      : ageInfo.severity === 'amber'
                      ? 'text-[var(--color-warning-text)]'
                      : 'text-[var(--color-text-muted)]'
                  }`}
                >
                  <Clock size={11} />
                  {ageInfo.label}
                </span>
              )}
            </div>
            <h1 className="text-base sm:text-lg font-black text-[var(--color-text-primary)] truncate mt-0.5">
              {product.name}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {typeof queueTotal === 'number' && queueTotal > 1 && typeof queueIndex === 'number' && queueIndex >= 0 && (
            <div className="inline-flex items-center gap-1 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] p-0.5">
              <button
                type="button"
                disabled={!hasPrev || actionLoading}
                onClick={onNavigatePrev}
                title="আগের অপেক্ষমাণ পণ্য"
                aria-label="Previous pending product"
                className="p-1.5 rounded-lg text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronLeft size={16} />
              </button>
              <span className="text-[11px] font-mono font-bold tabular-nums px-1.5 text-[var(--color-text-secondary)]">
                {queueIndex + 1}/{queueTotal}
              </span>
              <button
                type="button"
                disabled={!hasNext || actionLoading}
                onClick={onNavigateNext}
                title="পরের অপেক্ষমাণ পণ্য"
                aria-label="Next pending product"
                className="p-1.5 rounded-lg text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            disabled={actionLoading}
            title="Close Review (Esc)"
            aria-label="Close Review"
            className="p-2 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-subtle)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] transition-colors cursor-pointer shrink-0 sm-btn-press"
          >
            <X size={20} />
          </button>
        </div>
      </header>

      {/* Main Full-Width Two-Column Body */}
      <main className="flex-1 min-h-0 overflow-y-auto">
        <ErrorBoundary
          compact
          fallbackTitle="দুঃখিত, পণ্যের রিভিউ দেখানো যায়নি"
          onReset={onClose}
          onClose={onClose}
        >
        <div className="max-w-[1540px] mx-auto p-4 sm:p-6 lg:p-8 grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-7">
          {/* LEFT COLUMN: Image Gallery */}
          <section className="lg:col-span-5 space-y-4">
            <div className="sm-glass-card rounded-2xl border border-[var(--glass-border)] p-4 space-y-4 lg:sticky lg:top-6">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-black uppercase tracking-wider text-[var(--color-text-secondary)]">
                  Product Gallery ({images.length})
                </h2>
                {images.length > 0 && !activeImageBroken && (
                  <button
                    type="button"
                    onClick={() => handleOpenLightbox(selectedImageIdx)}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-gold-500 hover:underline cursor-pointer"
                  >
                    <Maximize2 size={13} />
                    <span>Open Full-Size</span>
                  </button>
                )}
              </div>

              {/* Main Photo Stage */}
              <div className="relative aspect-square w-full rounded-xl overflow-hidden bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] flex items-center justify-center group">
                {images.length === 0 ? (
                  <div className="flex flex-col items-center justify-center p-8 text-center text-[var(--color-text-muted)]">
                    <div className="w-14 h-14 rounded-2xl bg-[var(--color-surface-card)] border border-[var(--color-border-subtle)] flex items-center justify-center mb-3">
                      <ImageOff size={26} />
                    </div>
                    <p className="text-sm font-bold text-[var(--color-text-primary)]">
                      No Product Photos Uploaded
                    </p>
                    <p className="text-xs text-[var(--color-text-secondary)] mt-1 max-w-xs">
                      Click Edit Product below to upload photos before or after review.
                    </p>
                  </div>
                ) : activeImageBroken ? (
                  <div className="flex flex-col items-center justify-center p-8 text-center text-[var(--color-text-muted)]">
                    <div className="w-14 h-14 rounded-2xl bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] flex items-center justify-center mb-3 border border-[var(--color-danger-border)]">
                      <ImageOff size={26} />
                    </div>
                    <p className="text-sm font-bold text-[var(--color-text-primary)]">
                      Image Failed to Load
                    </p>
                    <p className="text-xs text-[var(--color-text-secondary)] mt-1 max-w-xs">
                      The stored image URL could not be rendered. Try re-uploading via Edit Product.
                    </p>
                  </div>
                ) : (
                  <>
                    <img
                      src={toSizedImgUrl(activeImageSrc, 'full')}
                      alt={`${product.name} photo ${selectedImageIdx + 1}`}
                      referrerPolicy="no-referrer"
                      onClick={() => handleOpenLightbox(selectedImageIdx)}
                      onError={() =>
                        setBrokenImages((prev) => ({ ...prev, [selectedImageIdx]: true }))
                      }
                      className="w-full h-full object-contain cursor-zoom-in transition-transform duration-200 group-hover:scale-[1.02]"
                    />
                    <button
                      type="button"
                      onClick={() => handleOpenLightbox(selectedImageIdx)}
                      aria-label="Open image in lightbox"
                      className="absolute bottom-3 right-3 px-3 py-1.5 rounded-xl bg-[var(--color-overlay)] border border-[var(--color-border-primary)] text-[var(--color-text-primary)] hover:border-gold-500/60 text-xs font-bold flex items-center gap-1.5 opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity cursor-pointer shadow-lg backdrop-blur-md"
                    >
                      <ZoomIn size={14} className="text-gold-500" />
                      <span>Zoom</span>
                    </button>
                  </>
                )}

                {images.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedImageIdx((prev) => (prev - 1 + images.length) % images.length)
                      }
                      aria-label="Previous photo"
                      className="absolute left-2.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-[var(--color-surface-card)]/90 backdrop-blur-md border border-[var(--color-border-primary)] text-[var(--color-text-primary)] hover:border-gold-500/60 flex items-center justify-center shadow-md hover:scale-105 transition cursor-pointer"
                    >
                      <ChevronLeft size={18} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedImageIdx((prev) => (prev + 1) % images.length)}
                      aria-label="Next photo"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-[var(--color-surface-card)]/90 backdrop-blur-md border border-[var(--color-border-primary)] text-[var(--color-text-primary)] hover:border-gold-500/60 flex items-center justify-center shadow-md hover:scale-105 transition cursor-pointer"
                    >
                      <ChevronRight size={18} />
                    </button>
                    <span className="absolute top-3 left-3 px-2.5 py-1 rounded-lg bg-[var(--color-overlay)] border border-[var(--color-border-subtle)] backdrop-blur-md text-[var(--color-text-primary)] text-[11px] font-mono font-bold tabular-nums">
                      {selectedImageIdx + 1} / {images.length}
                    </span>
                  </>
                )}
              </div>

              {/* All Uploaded Thumbnails */}
              {images.length > 0 && (
                <div className="grid grid-cols-5 sm:grid-cols-6 gap-2.5">
                  {images.map((imgUrl, idx) => {
                    const isSelected = idx === selectedImageIdx;
                    const isThumbBroken = Boolean(brokenImages[idx]);
                    return (
                      <button
                        key={`${idx}-${imgUrl.slice(0, 20)}`}
                        type="button"
                        onClick={() => setSelectedImageIdx(idx)}
                        onDoubleClick={() => handleOpenLightbox(idx)}
                        className={`relative aspect-square rounded-xl overflow-hidden border transition-all cursor-pointer bg-[var(--color-surface-muted)] ${
                          isSelected
                            ? 'border-gold-500 ring-2 ring-gold-500/45'
                            : 'border-[var(--color-border-subtle)] hover:border-gold-500/50'
                        }`}
                        title={`Photo ${idx + 1} (click to preview, double-click to zoom)`}
                      >
                        {isThumbBroken ? (
                          <div className="w-full h-full flex items-center justify-center text-[var(--color-danger-text)]">
                            <ImageOff size={16} />
                          </div>
                        ) : (
                          <img
                            src={toSizedImgUrl(imgUrl, 'thumb')}
                            alt={`Thumbnail ${idx + 1}`}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setBrokenImages((prev) => ({ ...prev, [idx]: true }))
                            }
                            className="w-full h-full object-cover"
                          />
                        )}
                        {idx === 0 && (
                          <span className="absolute bottom-1 left-1 px-1 py-0.5 rounded bg-[var(--color-overlay)] text-gold-500 text-[8px] font-black uppercase backdrop-blur-xs">
                            Cover
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* RIGHT COLUMN: Complete Specifications, Variants, Submitter & History */}
          <section className="lg:col-span-7 space-y-5">
            {/* Rejection Alert Banner if already rejected */}
            {product.status === 'rejected' && product.rejectionReason && (
              <div className="bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] rounded-2xl p-4 flex items-start gap-3">
                <AlertTriangle size={18} className="text-[var(--color-danger-text)] shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-xs font-black uppercase tracking-wider text-[var(--color-danger-text)]">
                    Rejection Reason
                  </p>
                  <p className="text-sm font-medium text-[var(--color-danger-text)] mt-1 opacity-90">
                    {product.rejectionReason}
                  </p>
                </div>
              </div>
            )}

            {/* Pre-Approval Automatic Checklist Card (informational only — never blocks approval) */}
            {product.status === 'pending_review' && (
              <div className="sm-glass-card rounded-2xl border border-[var(--glass-border)] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-xs font-bold text-[var(--color-text-primary)] flex items-center gap-1.5">
                    <ShieldCheck size={15} className="text-[#d4af37]" />
                    <span>অনুমোদনের আগে চেকলিস্ট</span>
                  </h2>
                  <span
                    className={`text-[11px] font-semibold tabular-nums ${
                      warningCount > 0
                        ? 'text-[var(--color-warning-text)]'
                        : 'text-[var(--color-success-text)]'
                    }`}
                  >
                    {warningCount > 0
                      ? `${warningCount}টি সতর্কতা (অনুমোদন আটকাবে না)`
                      : 'সব চেক ঠিক আছে'}
                  </span>
                </div>

                <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {checklistItems.map((item) => {
                    const iconCls =
                      item.severity === 'danger'
                        ? 'text-[var(--color-danger-text)] border-[var(--color-danger-border)] bg-[var(--color-danger-bg)]'
                        : item.severity === 'warning'
                        ? 'text-[var(--color-warning-text)] border-[var(--color-warning-border)] bg-[var(--color-warning-bg)]'
                        : 'text-[var(--color-success-text)] border-[var(--color-success-border)] bg-[var(--color-success-bg)]';
                    return (
                      <li
                        key={item.id}
                        title={item.reason}
                        className={`rounded-xl border px-3 py-2 flex items-start gap-2 text-xs ${iconCls}`}
                      >
                        <span className="font-bold shrink-0 mt-0.5" aria-hidden="true">
                          {item.severity === 'pass' ? '✓' : '⚠'}
                        </span>
                        <div className="min-w-0">
                          <p className="font-bold leading-snug">{item.label}</p>
                          <p className="text-[11px] opacity-85 mt-0.5 leading-snug">
                            {item.reason}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {/* Pricing & Stock Key Metrics */}
            <div
              className={`grid grid-cols-2 ${
                canViewCost ? 'sm:grid-cols-4' : 'sm:grid-cols-3'
              } gap-3`}
            >
              {canViewCost && (
                <div className="sm-glass-card rounded-2xl p-3.5 border border-[var(--glass-border)]">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] block">
                    Purchase Price
                  </span>
                  <span className="text-lg font-black font-mono tabular-nums text-[var(--color-text-primary)] mt-1 block">
                    {formatPriceRange(costRange)}
                  </span>
                </div>
              )}

              <div className="sm-glass-card rounded-2xl p-3.5 border border-gold-500/30">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] block">
                  Selling Price
                </span>
                <span className="text-lg font-black font-mono tabular-nums text-gold-500 mt-1 block">
                  {formatPriceRange(sellingRange)}
                </span>
              </div>

              {canViewCost && (
                <div className="sm-glass-card rounded-2xl p-3.5 border border-[var(--glass-border)]">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] block">
                    {sellingRange.isRange || costRange.isRange ? 'Base Margin' : 'Profit / Margin'}
                  </span>
                  <div className="mt-1 flex items-baseline gap-1.5 flex-wrap">
                    <span
                      className={`text-lg font-black font-mono tabular-nums ${
                        profit >= 0
                          ? 'text-[var(--color-success-text)]'
                          : 'text-[var(--color-danger-text)]'
                      }`}
                    >
                      ৳{profit.toLocaleString()}
                    </span>
                    <span className="text-xs font-mono font-bold text-[var(--color-text-muted)]">
                      ({marginPct}%)
                    </span>
                  </div>
                </div>
              )}

              <div className="sm-glass-card rounded-2xl p-3.5 border border-[var(--glass-border)]">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] block">
                  Total Stock
                </span>
                <div className="mt-1 flex items-baseline gap-1.5 flex-wrap">
                  <span className="text-lg font-black font-mono tabular-nums text-[var(--color-text-primary)]">
                    {totalStock} pcs
                  </span>
                  <span className="text-[11px] text-[var(--color-text-muted)]">
                    ({activeVariants.length} active{archivedVariantCount > 0 ? `, ${archivedVariantCount} archived` : ''})
                  </span>
                </div>
              </div>

              {!canViewCost && (
                <div className="sm-glass-card rounded-2xl p-3.5 border border-[var(--glass-border)]">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] block">
                    Reorder Threshold
                  </span>
                  <span className="text-lg font-black font-mono tabular-nums text-[var(--color-text-primary)] mt-1 block">
                    {Number(product.reorderThreshold ?? 5)} pcs
                  </span>
                </div>
              )}
            </div>

            {/* Classification, Reorder Threshold & Barcode */}
            <div className="sm-glass-card border border-[var(--glass-border)] rounded-2xl p-4 sm:p-5 grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
              <div className="md:col-span-7 space-y-3 text-sm">
                <div className="flex items-start gap-2.5">
                  <Layers size={16} className="text-gold-500 shrink-0 mt-0.5" />
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] block">
                      Category Path (3-Level)
                    </span>
                    <span className="font-bold text-[var(--color-text-primary)]">
                      {categoryPath}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-2 border-t border-[var(--color-border-subtle)]">
                  <div className="flex items-start gap-2">
                    <Tag size={15} className="text-[var(--color-text-muted)] shrink-0 mt-0.5" />
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] block">
                        Brand
                      </span>
                      <span className="font-bold text-[var(--color-text-primary)]">
                        {product.brand || 'Generic'}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-start gap-2">
                    <Package size={15} className="text-[var(--color-text-muted)] shrink-0 mt-0.5" />
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] block">
                        Reorder Threshold
                      </span>
                      <span className="font-mono font-bold text-[var(--color-text-primary)]">
                        {Number(product.reorderThreshold ?? 5)} units
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="md:col-span-5 bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] rounded-xl p-3 flex flex-col items-center justify-center">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1.5">
                  Generated Barcode
                </span>
                <div
                  className="px-3 py-2 rounded-lg border border-[var(--color-border-primary)] max-w-full overflow-hidden"
                  style={{ backgroundColor: '#f8fafc' }}
                >
                  <Barcode
                    value={product.barcodeValue || product.sku}
                    height={46}
                    width={1.5}
                    fontSize={10}
                    margin={4}
                  />
                </div>
                <span className="text-[11px] font-mono font-bold text-[var(--color-text-secondary)] mt-1.5">
                  {product.barcodeValue || product.sku}
                </span>
              </div>
            </div>

            {/* Description & Notes */}
            <div className="sm-glass-card border border-[var(--glass-border)] rounded-2xl p-4 sm:p-5 space-y-3.5">
              <div className="flex items-center gap-2 border-b border-[var(--color-border-subtle)] pb-2.5">
                <FileText size={15} className="text-gold-500" />
                <h3 className="text-xs font-black uppercase tracking-wider text-[var(--color-text-secondary)]">
                  Description & Submission Notes
                </h3>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] block mb-1">
                    Description
                  </span>
                  <p className="text-[var(--color-text-secondary)] whitespace-pre-wrap leading-relaxed text-xs sm:text-sm">
                    {product.description?.trim() ? product.description : 'No product description provided.'}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] block mb-1">
                    Internal / Submission Notes
                  </span>
                  <p className="text-[var(--color-text-secondary)] whitespace-pre-wrap leading-relaxed text-xs sm:text-sm">
                    {product.notes?.trim() ? product.notes : 'No submission notes provided.'}
                  </p>
                </div>
              </div>
            </div>

            {/* Attributes / Variants Table */}
            <div className="sm-glass-card border border-[var(--glass-border)] rounded-2xl overflow-hidden">
              <div className="px-4 sm:px-5 py-3 border-b border-[var(--color-border-subtle)] flex items-center justify-between">
                <h3 className="text-xs font-black uppercase tracking-wider text-[var(--color-text-secondary)]">
                  Attributes & Physical Variants ({variants.length})
                </h3>
                <span className="text-xs font-mono font-bold text-gold-500 tabular-nums">
                  Active Stock: {totalStock} pcs
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs sm:text-sm">
                  <thead>
                    <tr className="sticky top-0 bg-[var(--color-table-header-bg)]/95 backdrop-blur-md border-b border-[var(--color-border-primary)] text-[10px] font-mono uppercase tracking-wider text-[var(--color-table-header-text)]">
                      <th className="py-2.5 px-3 font-bold">#</th>
                      <th className="py-2.5 px-3 font-bold">Variant</th>
                      <th className="py-2.5 px-3 font-bold">SKU / Barcode</th>
                      {canViewCost && <th className="py-2.5 px-3 font-bold text-right">Cost</th>}
                      <th className="py-2.5 px-3 font-bold text-right">Sell</th>
                      {canViewCost && <th className="py-2.5 px-3 font-bold text-right">Margin</th>}
                      <th className="py-2.5 px-3 font-bold text-right">Thresh</th>
                      <th className="py-2.5 px-3 font-bold text-right">Stock</th>
                      <th className="py-2.5 px-3 font-bold text-center">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border-subtle)]">
                    {variants.length === 0 ? (
                      <tr>
                        <td
                          colSpan={canViewCost ? 9 : 7}
                          className="py-6 text-center text-[var(--color-text-muted)] italic"
                        >
                          No variants configured.
                        </td>
                      </tr>
                    ) : (
                      variants.map((v, idx) => {
                        const vSell = resolveVariantSellingPrice(product, v);
                        const vCost = resolveVariantCostPrice(product, v);
                        const { profit: vProfit, marginPercent: vMargin, isLoss: isBelowCost } =
                          computeVariantProfitMargin(vSell, vCost);
                        const active = isVariantActive(v);
                        const vThreshold = resolveVariantReorderThreshold(product, v);
                        return (
                          <tr
                            key={v.id || idx}
                            className={
                              active
                                ? 'hover:bg-[var(--color-table-row-hover)] transition-colors'
                                : 'opacity-60 bg-[var(--color-surface-muted)]/60'
                            }
                          >
                            <td className="py-2.5 px-3 font-mono text-[var(--color-text-muted)]">{idx + 1}</td>
                            <td className="py-2.5 px-3">
                              <div className="font-semibold text-[var(--color-text-primary)]">
                                {formatVariantLabel(v)}
                              </div>
                              {v.variantNote && (
                                <div className="text-[10px] text-[var(--color-text-muted)]">
                                  Note: {v.variantNote}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--color-text-secondary)]">
                              <div>{v.variantSku || resolveVariantSkuFallback(product.sku, idx)}</div>
                              <div className="text-[10px] text-[var(--color-text-muted)]">
                                {v.barcodeValue || 'Auto-assigned'}
                              </div>
                            </td>
                            {canViewCost && (
                              <td className="py-2.5 px-3 text-right font-mono text-xs text-[var(--color-text-secondary)] tabular-nums">
                                ৳{vCost.toLocaleString()}
                              </td>
                            )}
                            <td className="py-2.5 px-3 text-right font-mono text-xs font-bold text-gold-500 tabular-nums">
                              ৳{vSell.toLocaleString()}
                              {v.sameAsProductPrice !== false && (
                                <span className="block text-[9px] font-normal text-[var(--color-text-muted)]">
                                  base price
                                </span>
                              )}
                            </td>
                            {canViewCost && (
                              <td
                                className={`py-2.5 px-3 text-right font-mono text-xs font-bold tabular-nums ${
                                  isBelowCost
                                    ? 'text-[var(--color-danger-text)]'
                                    : 'text-[var(--color-success-text)]'
                                }`}
                              >
                                ৳{vProfit.toLocaleString()} ({vMargin}%)
                              </td>
                            )}
                            <td className="py-2.5 px-3 text-right font-mono text-xs text-[var(--color-text-muted)] tabular-nums">
                              {vThreshold}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-black tabular-nums text-[var(--color-text-primary)]">
                              {Number(v.stock) || 0} pcs
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                                  active
                                    ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]'
                                    : 'bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] border-[var(--color-border-subtle)]'
                                }`}
                              >
                                {active ? 'Active' : 'Archived'}
                              </span>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Submitter & Metadata Card */}
            <div className="sm-glass-card border border-[var(--glass-border)] rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3.5 min-w-0">
                {submitterPhoto && !avatarFailed ? (
                  <img
                    src={toSizedImgUrl(submitterPhoto, 'thumb')}
                    alt={submitterName}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onError={() => setAvatarFailed(true)}
                    className="w-11 h-11 rounded-xl object-cover border border-[var(--color-border-primary)] shrink-0"
                  />
                ) : (
                  <div className="w-11 h-11 rounded-xl bg-gold-500/15 text-gold-500 border border-gold-500/30 font-black text-sm flex items-center justify-center shrink-0">
                    {getInitials(submitterName)}
                  </div>
                )}

                <div className="min-w-0">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] block">
                    Submitted By
                  </span>
                  <div className="flex flex-wrap items-center gap-2 mt-0.5">
                    <span className="text-sm font-black text-[var(--color-text-primary)] truncate">
                      {submitterName}
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] text-[10px] font-mono font-bold uppercase text-[var(--color-text-secondary)]">
                      {submitterRole}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-col sm:items-end gap-1 text-xs text-[var(--color-text-secondary)]">
                <div className="flex items-center gap-1.5">
                  <Calendar size={13} className="text-[var(--color-text-muted)]" />
                  <span className="font-mono font-semibold">
                    {formatDateTime(submittedTimestamp)}
                  </span>
                </div>
                {product.approvedBy && product.approvedAt && (
                  <div className="flex items-center gap-1.5 text-[var(--color-success-text)] font-semibold">
                    <ShieldCheck size={13} />
                    <span>
                      Approved by {product.approvedBy.name} ({formatDateTime(product.approvedAt)})
                    </span>
                  </div>
                )}
                {product.rejectedBy && product.rejectedAt && (
                  <div className="flex items-center gap-1.5 text-[var(--color-danger-text)] font-semibold">
                    <Clock size={13} />
                    <span>
                      Rejected by {product.rejectedBy.name} ({formatDateTime(product.rejectedAt)})
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Edit History & Change Diff Timeline */}
            <div className="sm-glass-card border border-[var(--glass-border)] rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between border-b border-[var(--color-border-subtle)] pb-2.5">
                <div className="flex items-center gap-2">
                  <History size={15} className="text-gold-500" />
                  <h3 className="text-xs font-black uppercase tracking-wider text-[var(--color-text-secondary)]">
                    Audit & Edit History ({historyList.length})
                  </h3>
                </div>
              </div>

              {historyList.length === 0 ? (
                <p className="text-xs text-[var(--color-text-muted)] py-2">
                  Submitted on {formatDateTime(submittedTimestamp)} by {submitterName}. No reviewer edits recorded yet.
                </p>
              ) : (
                <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
                  {historyList.map((entry) => {
                    const visibleChanges = (entry.changes || []).filter(
                      (c) =>
                        canViewCost ||
                        (c.field !== 'costPrice' &&
                          !/cost\s*price/i.test(c.label || '') &&
                          !/\bcost:৳/i.test(`${c.before || ''} ${c.after || ''}`))
                    );
                    const actionBadgeCls =
                      entry.action === 'approved'
                        ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]'
                        : entry.action === 'rejected'
                        ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]'
                        : entry.action === 'created'
                        ? 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border-[var(--color-border-subtle)]'
                        : 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]';

                    return (
                      <div
                        key={entry.id}
                        className="p-3 rounded-xl bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs">
                            <span
                              className={`px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase ${actionBadgeCls}`}
                            >
                              {entry.action}
                            </span>
                            <span className="font-bold text-[var(--color-text-primary)] flex items-center gap-1">
                              <User size={12} className="text-[var(--color-text-muted)]" />
                              {entry.editedByName}
                            </span>
                            {entry.editedByRole && (
                              <span className="text-[10px] font-mono uppercase text-[var(--color-text-muted)]">
                                ({entry.editedByRole})
                              </span>
                            )}
                          </div>
                          <span className="text-[11px] font-mono text-[var(--color-text-muted)]">
                            {formatDateTime(entry.editedAt)}
                          </span>
                        </div>

                        {entry.note && (
                          <p className="text-xs text-[var(--color-text-secondary)] bg-[var(--color-surface-card)] px-2.5 py-1.5 rounded-lg border border-[var(--color-border-subtle)]">
                            {entry.note}
                          </p>
                        )}

                        {visibleChanges.length > 0 && (
                          <div className="space-y-1 pt-1">
                            {visibleChanges.map((chg, i) => (
                              <div
                                key={`${entry.id}-c-${i}`}
                                className="text-[11px] flex flex-wrap items-baseline gap-1.5 text-[var(--color-text-secondary)]"
                              >
                                <span className="font-bold text-[var(--color-text-primary)]">
                                  {chg.label}:
                                </span>
                                <span className="line-through text-[var(--color-danger-text)] font-mono break-all">
                                  {chg.before}
                                </span>
                                <span className="text-[var(--color-text-muted)]">→</span>
                                <span className="text-[var(--color-success-text)] font-mono font-semibold break-all">
                                  {chg.after}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>
        </ErrorBoundary>
      </main>

      {/* Sticky Bottom Glass Action Bar */}
      <footer className="shrink-0 bg-[var(--color-surface-card)]/90 backdrop-blur-md border-t border-[var(--color-border-primary)] px-4 sm:px-6 lg:px-8 py-3">
        <div className="max-w-[1540px] mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-[var(--color-text-secondary)] font-medium">
            {product.status === 'pending_review'
              ? 'Editing saves changes to this pending submission without auto-approving it.'
              : `Current status: ${statusBadge.label}`}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 ml-auto">
            {canEdit && (
              <button
                type="button"
                disabled={actionLoading}
                onClick={() => onEdit(product)}
                className="px-4 py-2 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] border border-[var(--color-border-primary)] text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 sm-btn-press"
              >
                <Edit3 size={14} />
                <span>Edit Product</span>
              </button>
            )}

            {canApprove && product.status === 'pending_review' && (
              <>
                <button
                  type="button"
                  disabled={actionLoading}
                  onClick={() => {
                    setRejectReason('');
                    setRejectError('');
                    setIsRejectDialogOpen(true);
                  }}
                  className="px-4 py-2 rounded-xl bg-[var(--color-danger-bg)] hover:opacity-90 text-[var(--color-danger-text)] border border-[var(--color-danger-border)] text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50 sm-btn-press"
                >
                  <X size={14} />
                  <span>Reject</span>
                </button>

                <button
                  type="button"
                  disabled={actionLoading}
                  onClick={() => onRequestApprove(product)}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-dark-bg text-xs font-bold flex items-center gap-1.5 shadow-md shadow-emerald-600/20 transition-all cursor-pointer disabled:opacity-50 sm-btn-press"
                >
                  {actionLoading ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Check size={14} />
                  )}
                  <span>Approve Product</span>
                </button>
              </>
            )}
          </div>
        </div>
      </footer>

      {/* FULL-SIZE IMAGE LIGHTBOX */}
      {isLightboxOpen && images.length > 0 && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Product Image Lightbox"
          className="fixed inset-0 z-[95] bg-[var(--color-bg-primary)]/95 backdrop-blur-xl flex flex-col text-[var(--color-text-primary)]"
          onClick={() => {
            setIsLightboxOpen(false);
            setLightboxZoom(1);
          }}
        >
          {/* Lightbox Top Controls */}
          <div
            className="px-4 sm:px-6 py-3.5 border-b border-[var(--color-border-primary)] flex items-center justify-between gap-3 shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="min-w-0">
              <p className="text-sm font-bold truncate text-[var(--color-text-primary)]">{product.name}</p>
              <p className="text-xs font-mono text-[var(--color-text-muted)]">
                Photo {selectedImageIdx + 1} of {images.length} • Zoom {Math.round(lightboxZoom * 100)}%
              </p>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setLightboxZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))}
                disabled={lightboxZoom <= 1}
                title="Zoom Out (-)"
                className="p-2 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-subtle)] disabled:opacity-35 transition cursor-pointer"
              >
                <ZoomOut size={16} />
              </button>
              <button
                type="button"
                onClick={() => setLightboxZoom(1)}
                disabled={lightboxZoom === 1}
                title="Reset Zoom"
                className="p-2 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-subtle)] disabled:opacity-35 transition cursor-pointer"
              >
                <RotateCcw size={16} />
              </button>
              <button
                type="button"
                onClick={() => setLightboxZoom((z) => Math.min(3, Number((z + 0.5).toFixed(1))))}
                disabled={lightboxZoom >= 3}
                title="Zoom In (+)"
                className="p-2 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-subtle)] disabled:opacity-35 transition cursor-pointer"
              >
                <ZoomIn size={16} />
              </button>
              <div className="w-px h-5 bg-[var(--color-border-primary)] mx-1" />
              <button
                type="button"
                onClick={() => {
                  setIsLightboxOpen(false);
                  setLightboxZoom(1);
                }}
                title="Close Lightbox (Esc)"
                className="p-2 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-danger-bg)] hover:text-[var(--color-danger-text)] border border-[var(--color-border-subtle)] transition cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          {/* Lightbox Image Viewport */}
          <div
            className="flex-1 min-h-0 relative flex items-center justify-center overflow-auto p-4 sm:p-8"
            onClick={(e) => e.stopPropagation()}
          >
            {activeImageBroken ? (
              <div className="flex flex-col items-center justify-center text-[var(--color-text-muted)] gap-2">
                <ImageOff size={40} />
                <p className="text-sm font-semibold">Unable to display this image</p>
              </div>
            ) : (
              <img
                src={toSizedImgUrl(activeImageSrc, 'full')}
                alt={`${product.name} full view ${selectedImageIdx + 1}`}
                referrerPolicy="no-referrer"
                onClick={() => setLightboxZoom((z) => (z > 1 ? 1 : 2))}
                onError={() =>
                  setBrokenImages((prev) => ({ ...prev, [selectedImageIdx]: true }))
                }
                style={{
                  transform: `scale(${lightboxZoom})`,
                  transformOrigin: 'center center',
                }}
                className={`max-h-full max-w-full object-contain rounded-xl transition-transform duration-150 select-none ${
                  lightboxZoom > 1 ? 'cursor-zoom-out' : 'cursor-zoom-in'
                }`}
              />
            )}

            {images.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedImageIdx((prev) => (prev - 1 + images.length) % images.length);
                    setLightboxZoom(1);
                  }}
                  aria-label="Previous image"
                  className="fixed left-4 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-[var(--color-surface-card)]/90 backdrop-blur-md hover:border-gold-500/60 text-[var(--color-text-primary)] border border-[var(--color-border-primary)] flex items-center justify-center shadow-xl cursor-pointer"
                >
                  <ChevronLeft size={22} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedImageIdx((prev) => (prev + 1) % images.length);
                    setLightboxZoom(1);
                  }}
                  aria-label="Next image"
                  className="fixed right-4 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-[var(--color-surface-card)]/90 backdrop-blur-md hover:border-gold-500/60 text-[var(--color-text-primary)] border border-[var(--color-border-primary)] flex items-center justify-center shadow-xl cursor-pointer"
                >
                  <ChevronRight size={22} />
                </button>
              </>
            )}
          </div>

          {/* Lightbox Bottom Thumbnails */}
          {images.length > 1 && (
            <div
              className="px-4 py-3 border-t border-[var(--color-border-primary)] flex items-center justify-center gap-2 overflow-x-auto shrink-0"
              onClick={(e) => e.stopPropagation()}
            >
              {images.map((imgUrl, idx) => (
                <button
                  key={`lb-${idx}`}
                  type="button"
                  onClick={() => {
                    setSelectedImageIdx(idx);
                    setLightboxZoom(1);
                  }}
                  className={`w-12 h-12 rounded-lg overflow-hidden border-2 shrink-0 cursor-pointer transition ${
                    idx === selectedImageIdx
                      ? 'border-gold-500 scale-105'
                      : 'border-[var(--color-border-subtle)] opacity-60 hover:opacity-100'
                  }`}
                >
                  {brokenImages[idx] ? (
                    <div className="w-full h-full bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-muted)]">
                      <ImageOff size={14} />
                    </div>
                  ) : (
                    <img
                      src={toSizedImgUrl(imgUrl, 'thumb')}
                      alt={`Thumb ${idx + 1}`}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setBrokenImages((prev) => ({ ...prev, [idx]: true }))
                      }
                      className="w-full h-full object-cover"
                    />
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* REJECTION REASON DIALOG */}
      {isRejectDialogOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Reject Pending Product"
          className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-[var(--color-overlay)] backdrop-blur-sm"
          onClick={() => !submittingReject && setIsRejectDialogOpen(false)}
        >
          <form
            onSubmit={handleRejectSubmit}
            onClick={(e) => e.stopPropagation()}
            className="sm-modal-enter sm-glass-card border border-[var(--glass-border)] rounded-2xl p-6 max-w-md w-full space-y-4 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-black text-[var(--color-text-primary)]">
                  Reject Pending Product
                </h3>
                <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">
                  A rejection reason is required and will be sent to {submitterName}.
                </p>
              </div>
              <button
                type="button"
                disabled={submittingReject}
                onClick={() => setIsRejectDialogOpen(false)}
                className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-secondary)] mb-1.5">
                Reason for Rejection <span className="text-[var(--color-danger-text)]">*</span>
              </label>
              <textarea
                rows={3}
                autoFocus
                required
                value={rejectReason}
                onChange={(e) => {
                  setRejectReason(e.target.value);
                  if (rejectError) setRejectError('');
                }}
                placeholder="e.g. Incorrect selling price, blurry photos, or missing model variant..."
                className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl p-3 text-sm text-[var(--color-input-text)] placeholder-[var(--color-placeholder)] focus:outline-none focus:ring-2 focus:ring-[var(--color-danger-border)] focus:border-[var(--color-danger-text)]"
              />
              {rejectError && (
                <p className="text-xs font-semibold text-[var(--color-danger-text)] mt-1">
                  {rejectError}
                </p>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={submittingReject}
                onClick={() => setIsRejectDialogOpen(false)}
                className="px-4 py-2 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-subtle)] text-[var(--color-text-primary)] text-xs font-bold cursor-pointer sm-btn-press"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingReject || !rejectReason.trim()}
                className="px-4 py-2 rounded-xl bg-[var(--color-danger-bg)] hover:opacity-90 border border-[var(--color-danger-border)] disabled:opacity-50 text-[var(--color-danger-text)] text-xs font-bold flex items-center gap-1.5 cursor-pointer sm-btn-press"
              >
                {submittingReject && <Loader2 size={13} className="animate-spin" />}
                <span>Confirm Rejection</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>,
    document.body
  );
}
