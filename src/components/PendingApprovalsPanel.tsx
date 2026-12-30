import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Edit3,
  Eye,
  Filter,
  ImageOff,
  Inbox,
  Loader2,
  RefreshCw,
  Search,
  Tag,
  User,
  X,
} from 'lucide-react';
import SafeModalPortal from './SafeModalPortal';
import type {
  CompanySettings,
  Product,
  SubBrand,
} from '../types';
import type { PendingDuplicateGroup } from '../utils/pendingDuplicates';
import { normalizeProductImages } from '../utils/productImageUpload';
import { imgUrl } from '../utils/imgUrl';
import { formatPriceRange, getActiveVariants } from '../utils/productVariants';
import { getSellingSubBrands } from '../utils/subBrands';
import {
  BulkRunResult,
  computePendingQueueSummary,
  DEFAULT_PENDING_FILTERS,
  filterAndSortPendingProducts,
  formatPendingDateTime,
  getPendingAgeInfo,
  getPendingProductMetrics,
  getPendingRefreshCooldownSec,
  getPendingWarningChecks,
  getShortCategoryPath,
  hasActivePendingFilters,
  PENDING_REFRESH_COOLDOWN_MS,
  PendingApprovalFilters,
  PendingApprovalSort,
  PendingCheckItem,
  runSequentialBulkAction,
} from '../utils/pendingApprovals';

function PendingThumb({
  product,
  onClick,
}: {
  product: Product;
  onClick?: () => void;
}) {
  const images = normalizeProductImages(product);
  const fullSrc = images[0];
  const rawThumb =
    Array.isArray(product.imageThumbs) && product.imageThumbs[0]
      ? product.imageThumbs[0]
      : fullSrc;
  const thumbSrc = rawThumb ? imgUrl(rawThumb, 'thumb') : fullSrc;
  const [useFullFallback, setUseFullFallback] = useState(false);
  const [failed, setFailed] = useState(false);
  const src = useFullFallback ? fullSrc : thumbSrc;

  useEffect(() => {
    setUseFullFallback(false);
    setFailed(false);
  }, [thumbSrc, fullSrc]);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Review ${product.name}`}
      className="relative w-14 h-14 sm:w-16 sm:h-16 rounded-xl overflow-hidden border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] flex items-center justify-center shrink-0 cursor-pointer group/thumb focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d4af37]/60"
    >
      {!src || failed ? (
        <div
          className="w-full h-full flex flex-col items-center justify-center text-[var(--color-text-muted)]"
          title={src ? 'ছবি লোড হয়নি' : 'ছবি নেই'}
        >
          {src ? <ImageOff size={18} /> : <Tag size={18} />}
        </div>
      ) : (
        <img
          src={src}
          alt={product.name || 'Product'}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => {
            if (!useFullFallback && fullSrc && src !== fullSrc) {
              setUseFullFallback(true);
            } else {
              setFailed(true);
            }
          }}
          className="w-full h-full object-cover transition-transform duration-200 group-hover/thumb:scale-105 motion-reduce:transition-none motion-reduce:transform-none"
        />
      )}
      {images.length > 1 && (
        <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded-md bg-[#0f172b]/85 text-[#f8fafc] text-[10px] font-mono font-bold tabular-nums border border-white/15 backdrop-blur-xs">
          +{images.length - 1}
        </span>
      )}
    </button>
  );
}

export interface PendingApprovalsPanelProps {
  pendingItems: Product[];
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  hasMore: boolean;
  lastLoadedAt: number | null;
  reconcileNote?: string;
  isSuperAdmin: boolean;
  canViewCost: boolean;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
  duplicateGroups: PendingDuplicateGroup[];
  duplicateIds: ReadonlySet<string>;
  showDuplicatesPanel: boolean;
  onToggleDuplicatesPanel: (open?: boolean) => void;
  dupSelectedKeepByGroup: Record<string, string>;
  onSelectKeepDuplicate: (groupKey: string, productId: string) => void;
  dupDeletingGroupKey: string | null;
  onCleanupDuplicateGroup: (
    group: PendingDuplicateGroup,
    mode: 'newest' | 'oldest' | 'selected'
  ) => void;
  renderSubBrandBadge: (subBrand?: string | null) => React.ReactNode;
  onRefresh: () => Promise<void> | void;
  onLoadMore: () => Promise<void> | void;
  onReview: (product: Product) => void;
  onEdit: (product: Product) => void;
  onApproveOneRaw: (product: Product) => Promise<void>;
  onRejectOneRaw: (product: Product, reason: string) => Promise<void>;
  onNotify?: (kind: 'success' | 'error', message: string) => void;
  onVisibleOrderChange?: (ids: string[]) => void;
  /** External request from Review modal to open single approve/reject confirmation */
  externalActionRequest?: {
    type: 'approve' | 'reject';
    product: Product;
    nonce: number;
  } | null;
  onClearExternalAction?: () => void;
}

type ConfirmModalState =
  | { mode: 'approve'; items: Product[] }
  | { mode: 'reject'; items: Product[] }
  | null;

export default function PendingApprovalsPanel({
  pendingItems,
  loading,
  loadingMore,
  error,
  hasMore,
  lastLoadedAt,
  reconcileNote,
  isSuperAdmin,
  canViewCost,
  subBrands = [],
  companySettings,
  duplicateGroups,
  duplicateIds,
  showDuplicatesPanel,
  onToggleDuplicatesPanel,
  dupSelectedKeepByGroup,
  onSelectKeepDuplicate,
  dupDeletingGroupKey,
  onCleanupDuplicateGroup,
  renderSubBrandBadge,
  onRefresh,
  onLoadMore,
  onReview,
  onEdit,
  onApproveOneRaw,
  onRejectOneRaw,
  onNotify,
  onVisibleOrderChange,
  externalActionRequest,
  onClearExternalAction,
}: PendingApprovalsPanelProps) {
  const [filters, setFilters] = useState<PendingApprovalFilters>(DEFAULT_PENDING_FILTERS);
  const [isMobileFilterOpen, setIsMobileFilterOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [exitingIds, setExitingIds] = useState<Set<string>>(new Set());
  const [expandedWarningKey, setExpandedWarningKey] = useState<string | null>(null);

  // Refresh 15s cooldown guard
  const lastRefreshAtRef = useRef<number>(lastLoadedAt || 0);
  const [cooldownSec, setCooldownSec] = useState<number>(0);

  // Double-click guard & modal state
  const actionInFlightRef = useRef(false);
  const [confirmState, setConfirmState] = useState<ConfirmModalState>(null);
  const [ackChecked, setAckChecked] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectError, setRejectError] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number; name: string } | null>(null);
  const [bulkResult, setBulkResult] = useState<BulkRunResult | null>(null);
  const [singleBusyId, setSingleBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (lastLoadedAt && lastLoadedAt > lastRefreshAtRef.current) {
      lastRefreshAtRef.current = lastLoadedAt;
    }
  }, [lastLoadedAt]);

  useEffect(() => {
    const update = () => {
      setCooldownSec(getPendingRefreshCooldownSec(lastRefreshAtRef.current, Date.now(), PENDING_REFRESH_COOLDOWN_MS));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [lastLoadedAt]);

  // Keep selectedIds pruned to existing pendingItems
  useEffect(() => {
    const validIds = new Set(pendingItems.map((p) => p.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [pendingItems]);

  // Open confirmation modal when triggered from Review detail page
  useEffect(() => {
    if (!externalActionRequest || !isSuperAdmin) return;
    openConfirmModal(externalActionRequest.type, [externalActionRequest.product]);
    onClearExternalAction?.();
  }, [externalActionRequest?.nonce]);

  const allSellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { companySettings: companySettings || undefined }),
    [subBrands, companySettings]
  );

  const submitterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of pendingItems) {
      const key =
        p.submittedBy?.uid ||
        p.createdById ||
        p.submittedBy?.name ||
        p.createdBy ||
        'unknown';
      const label = p.submittedBy?.name || p.createdBy || 'Unknown';
      if (!map.has(key)) map.set(key, label);
    }
    return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [pendingItems]);

  const summary = useMemo(
    () => computePendingQueueSummary(pendingItems, duplicateIds),
    [pendingItems, duplicateIds]
  );

  const visibleProducts = useMemo(
    () =>
      filterAndSortPendingProducts(pendingItems, filters, {
        duplicateIds,
        subBrands,
        companySettings,
      }),
    [pendingItems, filters, duplicateIds, subBrands, companySettings]
  );

  // Publish visible order for Review detail prev/next navigation
  const visibleIdsKey = visibleProducts.map((p) => p.id).join('|');
  useEffect(() => {
    onVisibleOrderChange?.(visibleProducts.map((p) => p.id));
  }, [visibleIdsKey]);

  const hasActiveFilters = hasActivePendingFilters(filters);
  const hiddenByFilters = Math.max(0, pendingItems.length - visibleProducts.length);

  const visibleIds = useMemo(() => visibleProducts.map((p) => p.id), [visibleProducts]);
  const selectedVisibleCount = visibleIds.filter((id) => selectedIds.has(id)).length;
  const allVisibleSelected = visibleIds.length > 0 && selectedVisibleCount === visibleIds.length;
  const selectedProducts = useMemo(
    () => pendingItems.filter((p) => selectedIds.has(p.id)),
    [pendingItems, selectedIds]
  );

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      if (allVisibleSelected) {
        const next = new Set(prev);
        visibleIds.forEach((id) => next.delete(id));
        return next;
      }
      const next = new Set(prev);
      visibleIds.forEach((id) => next.add(id));
      return next;
    });
  };

  const handleGuardedRefresh = async () => {
    if (loading) return;
    const rem = getPendingRefreshCooldownSec(lastRefreshAtRef.current, Date.now(), PENDING_REFRESH_COOLDOWN_MS);
    if (rem > 0) {
      setCooldownSec(rem);
      return;
    }
    lastRefreshAtRef.current = Date.now();
    setCooldownSec(Math.ceil(PENDING_REFRESH_COOLDOWN_MS / 1000));
    await onRefresh();
  };

  const openConfirmModal = (mode: 'approve' | 'reject', items: Product[]) => {
    if (!isSuperAdmin || items.length === 0) return;
    setBulkResult(null);
    setBulkProgress(null);
    setAckChecked(false);
    setRejectReason('');
    setRejectError('');
    setConfirmState({ mode, items });
  };

  const closeConfirmModal = () => {
    if (bulkBusy) return;
    setConfirmState(null);
    setBulkProgress(null);
    setBulkResult(null);
    setAckChecked(false);
    setRejectReason('');
    setRejectError('');
  };

  const animateRemoveIds = (ids: string[]) => {
    if (ids.length === 0) return;
    setExitingIds((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => next.add(id));
      return next;
    });
    window.setTimeout(() => {
      setExitingIds((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.delete(id));
        return next;
      });
    }, 240);
  };

  const handleExecuteConfirm = async () => {
    if (!confirmState || !isSuperAdmin) return;
    if (actionInFlightRef.current) return;

    if (confirmState.mode === 'approve') {
      if (!ackChecked) return;
      const safeItems = confirmState.items.filter((p) => !duplicateIds.has(p.id));
      const skippedDupes = confirmState.items.filter((p) => duplicateIds.has(p.id));
      if (safeItems.length === 0) {
        onToggleDuplicatesPanel(true);
        onNotify?.(
          'error',
          `বাছাই করা সব ${skippedDupes.length}টি পণ্য ডুপ্লিকেট হিসেবে চিহ্নিত। আগে Find duplicates দিয়ে ঠিক করুন।`
        );
        closeConfirmModal();
        return;
      }

      actionInFlightRef.current = true;
      setBulkBusy(true);
      setBulkResult(null);
      if (safeItems.length === 1) setSingleBusyId(safeItems[0].id);

      try {
        const result = await runSequentialBulkAction<Product>(
          safeItems,
          async (item) => {
            await onApproveOneRaw(item);
            animateRemoveIds([item.id]);
          },
          (done, total, current) => {
            setBulkProgress({ done, total, name: current.name || current.sku || '' });
          }
        );

        // Keep failed items selected for easy retry; clear succeeded ones
        setSelectedIds((prev) => {
          const next = new Set(prev);
          result.succeededIds.forEach((id) => next.delete(id));
          return next;
        });

        setBulkResult(result);

        if (skippedDupes.length > 0) {
          onToggleDuplicatesPanel(true);
        }

        if (result.failedItems.length === 0) {
          const skipSuffix =
            skippedDupes.length > 0 ? ` (${skippedDupes.length}টি ডুপ্লিকেট স্কিপ হয়েছে)` : '';
          onNotify?.(
            'success',
            `${result.succeededIds.length}টি পণ্য অনুমোদিত হয়েছে${skipSuffix}।`
          );
          if (safeItems.length === 1 && skippedDupes.length === 0) {
            setConfirmState(null);
            setBulkProgress(null);
            setBulkResult(null);
            setAckChecked(false);
          }
        } else {
          onNotify?.(
            'error',
            `${result.succeededIds.length}টি সফল, ${result.failedItems.length}টি ব্যর্থ হয়েছে। ব্যর্থ পণ্যগুলো তালিকায় রয়েছে।`
          );
        }
      } finally {
        actionInFlightRef.current = false;
        setBulkBusy(false);
        setSingleBusyId(null);
      }
      return;
    }

    // Reject mode
    const trimmed = rejectReason.trim();
    if (!trimmed) {
      setRejectError('প্রত্যাখ্যানের কারণ লেখা বাধ্যতামূলক, যাতে জমাদাতা বুঝতে পারেন কী ঠিক করতে হবে।');
      return;
    }
    setRejectError('');
    const items = confirmState.items;
    actionInFlightRef.current = true;
    setBulkBusy(true);
    setBulkResult(null);
    if (items.length === 1) setSingleBusyId(items[0].id);

    try {
      const result = await runSequentialBulkAction<Product>(
        items,
        async (item) => {
          await onRejectOneRaw(item, trimmed);
          animateRemoveIds([item.id]);
        },
        (done, total, current) => {
          setBulkProgress({ done, total, name: current.name || current.sku || '' });
        }
      );

      setSelectedIds((prev) => {
        const next = new Set(prev);
        result.succeededIds.forEach((id) => next.delete(id));
        return next;
      });

      setBulkResult(result);

      if (result.failedItems.length === 0) {
        onNotify?.('success', `${result.succeededIds.length}টি পণ্য প্রত্যাখ্যাত হয়েছে এবং জমাদাতাকে জানানো হয়েছে।`);
        if (items.length === 1) {
          setConfirmState(null);
          setBulkProgress(null);
          setBulkResult(null);
          setRejectReason('');
        }
      } else {
        onNotify?.(
          'error',
          `${result.succeededIds.length}টি প্রত্যাখ্যাত, ${result.failedItems.length}টি ব্যর্থ হয়েছে। ব্যর্থ পণ্যগুলো তালিকায় রয়েছে।`
        );
      }
    } finally {
      actionInFlightRef.current = false;
      setBulkBusy(false);
      setSingleBusyId(null);
    }
  };

  const renderWarningChip = (productId: string, check: PendingCheckItem) => {
    const key = `${productId}:${check.id}`;
    const isExpanded = expandedWarningKey === key;
    const cls =
      check.severity === 'danger'
        ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]'
        : 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]';

    return (
      <div key={key} className="relative inline-flex" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          onClick={() => setExpandedWarningKey(isExpanded ? null : key)}
          onMouseEnter={() => setExpandedWarningKey(key)}
          onMouseLeave={() => setExpandedWarningKey((cur) => (cur === key ? null : cur))}
          title={check.reason}
          className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-opacity hover:opacity-90 whitespace-nowrap ${cls}`}
        >
          <AlertTriangle size={11} className="shrink-0" />
          <span>{check.shortLabel}</span>
        </button>
        {isExpanded && (
          <div
            role="tooltip"
            className="absolute left-0 top-full mt-1.5 z-30 w-64 max-w-[75vw] rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] p-2.5 shadow-xl text-xs leading-relaxed"
          >
            <p className="font-bold mb-0.5">{check.label}</p>
            <p className="text-[var(--color-text-secondary)]">{check.reason}</p>
          </div>
        )}
      </div>
    );
  };

  const modalItems = confirmState?.items || [];
  const modalApprovable = useMemo(
    () =>
      confirmState?.mode === 'approve'
        ? modalItems.filter((p) => !duplicateIds.has(p.id))
        : modalItems,
    [confirmState, modalItems, duplicateIds]
  );
  const modalSkippedDupes = useMemo(
    () =>
      confirmState?.mode === 'approve'
        ? modalItems.filter((p) => duplicateIds.has(p.id))
        : [],
    [confirmState, modalItems, duplicateIds]
  );
  const modalWarnedItems = useMemo(
    () =>
      modalItems
        .map((p) => ({
          product: p,
          warnings: getPendingWarningChecks(p, duplicateIds.has(p.id)),
        }))
        .filter((x) => x.warnings.length > 0),
    [modalItems, duplicateIds]
  );

  return (
    <div className="w-full space-y-4 pb-6 overflow-x-clip">
      {/* Header & Summary Strip */}
      <div className="sm-glass-card rounded-2xl border border-[var(--glass-border)] p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-lg font-bold tracking-tight text-[var(--color-text-primary)]">
              Pending Approvals
            </h3>
            <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">
              স্টাফ ও অ্যাডমিনদের জমা দেওয়া অপেক্ষমাণ পণ্য যাচাই করে অনুমোদন বা প্রত্যাখ্যান করুন।
              {lastLoadedAt ? ` · সর্বশেষ লোড: ${formatPendingDateTime(lastLoadedAt)}` : ''}
              {reconcileNote ? ` · ${reconcileNote}` : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onToggleDuplicatesPanel()}
              className={`px-3 py-2 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                duplicateGroups.length > 0
                  ? 'bg-[var(--color-danger-bg)] border-[var(--color-danger-border)] text-[var(--color-danger-text)]'
                  : 'bg-[var(--color-surface-muted)] border-[var(--color-border-primary)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)]'
              }`}
            >
              <Copy size={13} />
              <span>
                Find duplicates{duplicateGroups.length > 0 ? ` (${duplicateGroups.length})` : ''}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleGuardedRefresh()}
              disabled={loading || cooldownSec > 0}
              className="px-3.5 py-2 rounded-xl bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              title={cooldownSec > 0 ? `${cooldownSec} সেকেন্ড পর আবার রিফ্রেশ করুন` : 'সার্ভার থেকে পুনরায় লোড করুন'}
            >
              <RefreshCw size={13} className={loading ? 'animate-spin motion-reduce:animate-none' : ''} />
              <span>{cooldownSec > 0 ? `Refresh (${cooldownSec}s)` : 'Refresh'}</span>
            </button>
          </div>
        </div>

        {/* Summary Stat Row */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 pt-1 border-t border-[var(--color-border-subtle)]">
          <div className="pt-2">
            <span className="text-[11px] font-medium text-[var(--color-text-muted)] block">
              মোট অপেক্ষমাণ
            </span>
            <span className="text-xl font-bold font-mono tabular-nums text-[var(--color-text-primary)]">
              {summary.total}{hasMore ? '+' : ''}
            </span>
          </div>
          <div className="pt-2">
            <span className="text-[11px] font-medium text-[var(--color-text-muted)] block">
              সতর্কতাসহ
            </span>
            <span
              className={`text-xl font-bold font-mono tabular-nums ${
                summary.withWarnings > 0
                  ? 'text-[var(--color-warning-text)]'
                  : 'text-[var(--color-text-primary)]'
              }`}
            >
              {summary.withWarnings}
            </span>
          </div>
          <div className="pt-2">
            <span className="text-[11px] font-medium text-[var(--color-text-muted)] block">
              ৩+ দিন পুরনো
            </span>
            <span
              className={`text-xl font-bold font-mono tabular-nums ${
                summary.aged3Plus > 0
                  ? 'text-[var(--color-danger-text)]'
                  : 'text-[var(--color-text-primary)]'
              }`}
            >
              {summary.aged3Plus}
            </span>
          </div>
          {summary.duplicateCount > 0 && (
            <div className="pt-2">
              <span className="text-[11px] font-medium text-[var(--color-text-muted)] block">
                ডুপ্লিকেট ফ্ল্যাগ
              </span>
              <span className="text-xl font-bold font-mono tabular-nums text-[var(--color-danger-text)]">
                {summary.duplicateCount}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Duplicate Cleanup Tool Panel (preserved exact logic, 0 extra reads) */}
      {showDuplicatesPanel && (
        <div className="sm-glass-card rounded-2xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-bold text-[var(--color-text-primary)] flex items-center gap-2">
                <Copy size={15} className="text-[var(--color-danger-text)]" />
                <span>Duplicate Detection (লোড করা তালিকা — ০ নতুন read)</span>
              </h4>
              <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">
                একই SKU, বারকোড বা নাম+ব্র্যান্ড+ক্যাটেগরি থাকা অপেক্ষমাণ পণ্যগুলো একসাথে দেখায়।
              </p>
            </div>
            <button
              type="button"
              onClick={() => onToggleDuplicatesPanel(false)}
              className="p-1.5 rounded-lg hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-muted)] cursor-pointer"
              aria-label="Close duplicate panel"
            >
              <X size={16} />
            </button>
          </div>

          {duplicateGroups.length === 0 ? (
            <div className="p-4 rounded-xl bg-[var(--color-surface-card)] border border-[var(--color-success-border)] text-xs font-semibold text-[var(--color-success-text)] flex items-center gap-2">
              <CheckCircle2 size={15} />
              <span>লোড করা {pendingItems.length}টি পণ্যের মধ্যে কোনো ডুপ্লিকেট পাওয়া যায়নি।</span>
            </div>
          ) : (
            <div className="space-y-4">
              {duplicateGroups.map((group) => {
                const selectedKeepId = dupSelectedKeepByGroup[group.groupKey] || group.newestId;
                const isGroupDeleting = dupDeletingGroupKey === group.groupKey;
                const reasonLabels = group.reasons
                  .map((r) =>
                    r === 'sku' ? 'Same SKU' : r === 'barcode' ? 'Same Barcode' : 'Same Name+Brand+Category'
                  )
                  .join(' · ');

                return (
                  <div
                    key={group.groupKey}
                    className="rounded-xl bg-[var(--color-surface-card)] border border-[var(--color-danger-border)] p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-bold text-[var(--color-danger-text)]">
                          {group.products.length} items · {reasonLabels}
                        </span>
                        <span className="text-[11px] font-mono text-[var(--color-text-muted)] break-all">
                          {group.matchValues.join(', ')}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isGroupDeleting}
                          onClick={() => onCleanupDuplicateGroup(group, 'newest')}
                          className="px-2.5 py-1.5 rounded-lg bg-[#d4af37] text-[#0f172b] text-xs font-bold cursor-pointer disabled:opacity-50"
                        >
                          Keep newest
                        </button>
                        <button
                          type="button"
                          disabled={isGroupDeleting}
                          onClick={() => onCleanupDuplicateGroup(group, 'oldest')}
                          className="px-2.5 py-1.5 rounded-lg bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-[var(--color-text-primary)] text-xs font-semibold cursor-pointer disabled:opacity-50"
                        >
                          Keep oldest
                        </button>
                        <button
                          type="button"
                          disabled={isGroupDeleting}
                          onClick={() => onCleanupDuplicateGroup(group, 'selected')}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50 inline-flex items-center gap-1"
                        >
                          {isGroupDeleting && <Loader2 size={12} className="animate-spin" />}
                          <span>Keep selected, delete rest</span>
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                      {group.products.map((p) => {
                        const isKeep = p.id === selectedKeepId;
                        const totalQty = getActiveVariants(p).reduce(
                          (s, v) => s + (Number(v.stock) || 0),
                          0
                        );
                        return (
                          <label
                            key={p.id}
                            className={`flex flex-col gap-2 p-3 rounded-xl border cursor-pointer transition-colors ${
                              isKeep
                                ? 'border-emerald-500 bg-[var(--color-success-bg)]'
                                : 'border-[var(--color-border-primary)] bg-[var(--color-surface-muted)]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="inline-flex items-center gap-2 font-bold text-[var(--color-text-primary)]">
                                <input
                                  type="radio"
                                  name={`keep-${group.groupKey}`}
                                  checked={isKeep}
                                  onChange={() => onSelectKeepDuplicate(group.groupKey, p.id)}
                                  className="accent-emerald-600"
                                />
                                {isKeep ? 'Keep this' : 'Delete'}
                              </span>
                              <span className="text-[11px] text-[var(--color-text-muted)]">
                                {p.id === group.newestId
                                  ? 'Newest'
                                  : p.id === group.oldestId
                                  ? 'Oldest'
                                  : ''}
                              </span>
                            </div>
                            <p className="text-xs font-bold text-[var(--color-text-primary)] line-clamp-1">
                              {p.name}
                            </p>
                            <p className="text-[11px] font-mono text-[var(--color-text-muted)] truncate">
                              SKU: {p.sku || '—'} · Stock: {totalQty}
                            </p>
                            <p className="text-[11px] text-[var(--color-text-muted)] truncate">
                              {p.submittedBy?.name || p.createdBy || 'Unknown'} · {formatPendingDateTime(p.submittedAt || p.createdAt)}
                            </p>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Toolbar: Search + Desktop Filters + Mobile Filter Button + Select All */}
      <div className="sm-glass-card rounded-2xl border border-[var(--glass-border)] p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center">
          <div className="relative flex-1 min-w-0">
            <Search
              size={15}
              className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] pointer-events-none"
            />
            <input
              type="text"
              value={filters.search}
              onChange={(e) => setFilters((prev) => ({ ...prev, search: e.target.value }))}
              placeholder="নাম, SKU, ক্যাটেগরি, ব্র্যান্ড বা জমাদাতা দিয়ে খুঁজুন..."
              className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-sm text-[var(--color-input-text)] placeholder-[var(--color-placeholder)] focus:outline-none focus:ring-2 focus:ring-[#d4af37]/40 focus:border-[#d4af37]"
            />
          </div>

          {/* Mobile compact filter & sort row */}
          <div className="flex sm:hidden items-center gap-2">
            <button
              type="button"
              onClick={() => setIsMobileFilterOpen(true)}
              className="flex-1 py-2.5 px-3 rounded-xl bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-xs font-semibold text-[var(--color-text-primary)] inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Filter size={14} />
              <span>ফিল্টার</span>
              {hasActiveFilters && (
                <span className="text-[#d4af37] font-mono">•</span>
              )}
            </button>
            <button
              type="button"
              onClick={() =>
                setFilters((prev) => ({ ...prev, warningsOnly: !prev.warningsOnly }))
              }
              className={`py-2.5 px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                filters.warningsOnly
                  ? 'bg-[var(--color-warning-bg)] border-[var(--color-warning-border)] text-[var(--color-warning-text)]'
                  : 'bg-[var(--color-surface-muted)] border-[var(--color-border-primary)] text-[var(--color-text-primary)]'
              }`}
            >
              <AlertTriangle size={13} />
              <span>সতর্কতা</span>
            </button>
          </div>

          {/* Desktop filters */}
          <div className="hidden sm:flex flex-wrap items-center gap-2">
            <select
              value={filters.subBrand}
              onChange={(e) => setFilters((prev) => ({ ...prev, subBrand: e.target.value }))}
              aria-label="Filter by Sub-Brand"
              className="px-3 py-2.5 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-xs font-semibold text-[var(--color-input-text)] cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#d4af37]/40"
            >
              <option value="">সব সাব-ব্র্যান্ড</option>
              {allSellingSubBrands.map((sb) => (
                <option key={sb.shortCode} value={sb.shortCode}>
                  {sb.shortCode} — {sb.name}
                </option>
              ))}
              <option value="NEEDS_ASSIGNMENT">Needs Brand Assignment</option>
              <option value="LEGACY_SAT">Legacy (SAT)</option>
            </select>

            <select
              value={filters.submitter}
              onChange={(e) => setFilters((prev) => ({ ...prev, submitter: e.target.value }))}
              aria-label="Filter by Submitter"
              className="px-3 py-2.5 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-xs font-semibold text-[var(--color-input-text)] cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#d4af37]/40 max-w-[190px]"
            >
              <option value="">সব জমাদাতা</option>
              {submitterOptions.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>

            <select
              value={filters.sort}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  sort: e.target.value as PendingApprovalSort,
                }))
              }
              aria-label="Sort pending products"
              className="px-3 py-2.5 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-xs font-semibold text-[var(--color-input-text)] cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#d4af37]/40"
            >
              <option value="oldest">পুরনো আগে (ডিফল্ট)</option>
              <option value="newest">নতুন আগে</option>
              <option value="margin_low">মার্জিন কম আগে</option>
            </select>

            <button
              type="button"
              onClick={() =>
                setFilters((prev) => ({ ...prev, warningsOnly: !prev.warningsOnly }))
              }
              className={`px-3 py-2.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                filters.warningsOnly
                  ? 'bg-[var(--color-warning-bg)] border-[var(--color-warning-border)] text-[var(--color-warning-text)]'
                  : 'bg-[var(--color-surface-muted)] border-[var(--color-border-primary)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)]'
              }`}
            >
              <AlertTriangle size={13} />
              <span>শুধু সতর্কতাওয়ালা</span>
            </button>
          </div>
        </div>

        {/* Sub-row: Select All + Active filter info */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--color-border-subtle)] text-xs">
          <div className="flex flex-wrap items-center gap-3">
            {isSuperAdmin && visibleProducts.length > 0 && (
              <label className="inline-flex items-center gap-2 cursor-pointer select-none font-semibold text-[var(--color-text-primary)]">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={toggleSelectAllVisible}
                  className="w-4 h-4 rounded accent-[#d4af37] cursor-pointer"
                />
                <span>
                  সব বাছো ({visibleProducts.length})
                </span>
              </label>
            )}
            <span className="text-[var(--color-text-muted)] tabular-nums">
              দেখানো হচ্ছে {visibleProducts.length} / {pendingItems.length}
              {hiddenByFilters > 0 ? ` (${hiddenByFilters}টি ফিল্টারে লুকানো)` : ''}
            </span>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => setFilters(DEFAULT_PENDING_FILTERS)}
              className="text-xs font-semibold text-[#d4af37] hover:underline cursor-pointer"
            >
              ফিল্টার মুছুন
            </button>
          )}
        </div>
      </div>

      {/* Body States */}
      {error ? (
        <div className="sm-glass-card rounded-2xl border border-[var(--color-danger-border)] p-8 flex flex-col items-center justify-center text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] flex items-center justify-center border border-[var(--color-danger-border)]">
            <AlertCircle size={22} />
          </div>
          <div>
            <p className="text-sm font-bold text-[var(--color-text-primary)]">
              অপেক্ষমাণ তালিকা লোড করা যায়নি
            </p>
            <p className="text-xs text-[var(--color-text-secondary)] mt-1">{error}</p>
          </div>
          <button
            type="button"
            onClick={() => void handleGuardedRefresh()}
            disabled={loading}
            className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={13} />
            <span>আবার চেষ্টা করুন</span>
          </button>
        </div>
      ) : loading && pendingItems.length === 0 ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading pending approvals">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="sm-glass-card rounded-2xl border border-[var(--glass-border)] p-4 flex flex-col lg:flex-row gap-4 animate-pulse motion-reduce:animate-none"
            >
              <div className="flex items-start gap-3 flex-1">
                <div className="w-4 h-4 rounded bg-[var(--color-surface-card-hover)] mt-1 shrink-0" />
                <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl bg-[var(--color-surface-card-hover)] shrink-0" />
                <div className="flex-1 space-y-2 py-1">
                  <div className="h-4 w-2/3 rounded bg-[var(--color-surface-card-hover)]" />
                  <div className="h-3 w-1/2 rounded bg-[var(--color-surface-card-hover)]" />
                  <div className="h-3 w-1/3 rounded bg-[var(--color-surface-card-hover)]" />
                </div>
              </div>
              <div className="grid grid-cols-4 gap-3 lg:w-80">
                <div className="h-10 rounded-lg bg-[var(--color-surface-card-hover)]" />
                <div className="h-10 rounded-lg bg-[var(--color-surface-card-hover)]" />
                <div className="h-10 rounded-lg bg-[var(--color-surface-card-hover)]" />
                <div className="h-10 rounded-lg bg-[var(--color-surface-card-hover)]" />
              </div>
            </div>
          ))}
        </div>
      ) : pendingItems.length === 0 ? (
        <div className="sm-glass-card rounded-2xl border border-[var(--glass-border)] py-16 px-6 text-center flex flex-col items-center justify-center space-y-3">
          <div className="w-14 h-14 rounded-2xl bg-[var(--color-success-bg)] text-[var(--color-success-text)] border border-[var(--color-success-border)] flex items-center justify-center">
            <Inbox size={26} />
          </div>
          <div>
            <p className="text-base font-bold text-[var(--color-text-primary)]">
              সব পণ্য রিভিউ হয়ে গেছে
            </p>
            <p className="text-xs text-[var(--color-text-secondary)] mt-1 max-w-sm">
              বর্তমানে অনুমোদনের অপেক্ষায় কোনো পণ্য নেই। নতুন পণ্য জমা পড়লে এখানে দেখা যাবে।
            </p>
          </div>
        </div>
      ) : visibleProducts.length === 0 ? (
        <div className="sm-glass-card rounded-2xl border border-[var(--glass-border)] py-12 px-6 text-center flex flex-col items-center justify-center space-y-3">
          <p className="text-sm font-bold text-[var(--color-text-primary)]">
            কিছু পাওয়া যায়নি
          </p>
          <p className="text-xs text-[var(--color-text-secondary)]">
            বর্তমান সার্চ বা ফিল্টারের সাথে কোনো অপেক্ষমাণ পণ্য মিলছে না।
          </p>
          <button
            type="button"
            onClick={() => setFilters(DEFAULT_PENDING_FILTERS)}
            className="px-4 py-2 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] text-xs font-semibold text-[var(--color-text-primary)] cursor-pointer"
          >
            ফিল্টার মুছুন
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {visibleProducts.map((product) => {
            const metrics = getPendingProductMetrics(product);
            const age = getPendingAgeInfo(product);
            const cat = getShortCategoryPath(product, 2);
            const isDup = duplicateIds.has(product.id);
            const warnings = getPendingWarningChecks(product, isDup);
            const isSelected = selectedIds.has(product.id);
            const isExiting = exitingIds.has(product.id);
            const isBusy = singleBusyId === product.id || bulkBusy;
            const submitterName =
              product.submittedBy?.name || product.createdBy || 'Unknown';
            const submitterRole = product.submittedBy?.role || 'operator';
            const submittedAt = product.submittedAt || product.createdAt;

            const marginCls =
              metrics.worstMarginPct === null
                ? 'text-[var(--color-text-muted)]'
                : metrics.hasLoss || metrics.worstMarginPct <= 0
                ? 'text-[var(--color-danger-text)]'
                : metrics.hasLowMargin
                ? 'text-[var(--color-warning-text)]'
                : 'text-[var(--color-success-text)]';

            const ageCls =
              age.severity === 'danger'
                ? 'text-[var(--color-danger-text)] font-bold'
                : age.severity === 'amber'
                ? 'text-[var(--color-warning-text)] font-semibold'
                : 'text-[var(--color-text-muted)]';

            return (
              <article
                key={product.id}
                onClick={() => onReview(product)}
                className={`sm-glass-card rounded-2xl border p-4 cursor-pointer transition-all duration-200 motion-reduce:transition-none ${
                  isExiting
                    ? 'opacity-0 scale-[0.98] pointer-events-none'
                    : 'opacity-100 scale-100'
                } ${
                  isDup
                    ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)]/35'
                    : isSelected
                    ? 'border-[#d4af37]/70 ring-1 ring-[#d4af37]/30'
                    : 'border-[var(--glass-border)] hover:border-[#d4af37]/45'
                }`}
              >
                <div className="flex flex-col xl:flex-row xl:items-center gap-4">
                  {/* Left: Checkbox + Thumbnail + Info */}
                  <div className="flex items-start gap-3 flex-1 min-w-0">
                    {isSuperAdmin && (
                      <div
                        className="pt-1 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectOne(product.id)}
                          aria-label={`Select ${product.name}`}
                          className="w-4 h-4 rounded accent-[#d4af37] cursor-pointer"
                        />
                      </div>
                    )}

                    <PendingThumb
                      product={product}
                      onClick={() => onReview(product)}
                    />

                    <div className="flex-1 min-w-0 space-y-1.5">
                      <h4
                        className="text-sm sm:text-[15px] font-bold text-[var(--color-text-primary)] leading-snug line-clamp-2 break-words"
                        title={product.name}
                      >
                        {product.name}
                      </h4>

                      {/* Clean unboxed metadata row */}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--color-text-secondary)]">
                        <span className="font-mono font-semibold text-[var(--color-text-primary)]">
                          {product.sku || '—'}
                        </span>
                        <span aria-hidden="true" className="text-[var(--color-text-muted)]">·</span>
                        <span className="font-mono tabular-nums">
                          {metrics.activeVariantCount} ভ্যারিয়েন্ট
                        </span>
                        <span aria-hidden="true" className="text-[var(--color-text-muted)]">·</span>
                        {renderSubBrandBadge(product.subBrand)}
                        <span aria-hidden="true" className="text-[var(--color-text-muted)]">·</span>
                        <span className="truncate max-w-[200px]" title={cat.full}>
                          {cat.short}
                        </span>
                        <span aria-hidden="true" className="text-[var(--color-text-muted)]">·</span>
                        <span className="truncate max-w-[140px]">
                          {product.brand || 'Generic'}
                        </span>
                      </div>

                      {/* Warning badges (interactive explanation, never block approval) */}
                      {warnings.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {warnings.map((w) => renderWarningChip(product.id, w))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Right: Compact Numeric Grid (no horizontal overflow) */}
                  <div
                    className={`grid ${
                      canViewCost ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'
                    } gap-2.5 sm:gap-3 xl:w-[340px] shrink-0 pt-2 xl:pt-0 border-t xl:border-t-0 border-[var(--color-border-subtle)]`}
                  >
                    {canViewCost && (
                      <div className="min-w-0">
                        <span className="text-[11px] text-[var(--color-text-muted)] block">
                          ক্রয়মূল্য
                        </span>
                        <span className="text-xs sm:text-[13px] font-mono font-semibold tabular-nums text-[var(--color-text-primary)] truncate block">
                          {formatPriceRange({
                            min: metrics.costMin,
                            max: metrics.costMax,
                            isRange: metrics.costMax > metrics.costMin,
                          })}
                        </span>
                      </div>
                    )}
                    <div className="min-w-0">
                      <span className="text-[11px] text-[var(--color-text-muted)] block">
                        বিক্রয়মূল্য
                      </span>
                      <span className="text-xs sm:text-[13px] font-mono font-bold tabular-nums text-[var(--color-text-primary)] truncate block">
                        {formatPriceRange({
                          min: metrics.sellMin,
                          max: metrics.sellMax,
                          isRange: metrics.sellMax > metrics.sellMin,
                        })}
                      </span>
                    </div>
                    <div className="min-w-0">
                      <span className="text-[11px] text-[var(--color-text-muted)] block">
                        মার্জিন %
                      </span>
                      <span className={`text-xs sm:text-[13px] font-mono font-bold tabular-nums block ${marginCls}`}>
                        {metrics.worstMarginPct === null ? '—' : `${metrics.worstMarginPct}%`}
                      </span>
                    </div>
                    <div className="min-w-0">
                      <span className="text-[11px] text-[var(--color-text-muted)] block">
                        মোট স্টক
                      </span>
                      <span className="text-xs sm:text-[13px] font-mono font-bold tabular-nums text-[var(--color-text-primary)] block">
                        {metrics.totalStock} pcs
                      </span>
                    </div>
                  </div>
                </div>

                {/* Footer Row: Submitter + Waiting Age + Always-Visible Actions */}
                <div
                  className="mt-3 pt-3 border-t border-[var(--color-border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--color-text-muted)] min-w-0">
                    <span className="inline-flex items-center gap-1.5 text-[var(--color-text-primary)] font-semibold">
                      <User size={13} className="text-[#d4af37] shrink-0" />
                      <span className="truncate max-w-[160px]">{submitterName}</span>
                    </span>
                    <span className="text-[11px] font-mono text-[var(--color-text-muted)]">
                      ({submitterRole})
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-[11px] tabular-nums">
                      {formatPendingDateTime(submittedAt)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className={`inline-flex items-center gap-1 text-[11px] tabular-nums ${ageCls}`}>
                      <Clock size={12} className="shrink-0" />
                      <span>{age.label}</span>
                    </span>
                  </div>

                  {/* Always-visible action buttons (full-width grid on mobile) */}
                  <div
                    className={`grid ${
                      isSuperAdmin ? 'grid-cols-2 sm:flex' : 'grid-cols-1 sm:flex'
                    } sm:flex-wrap items-center gap-2 shrink-0`}
                  >
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => onReview(product)}
                      className="px-3 py-2 rounded-xl bg-[#d4af37] hover:bg-[#c5a028] text-[#0f172b] text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    >
                      <Eye size={13} />
                      <span>Review</span>
                    </button>

                    {isSuperAdmin && (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onEdit(product)}
                          className="px-3 py-2 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] text-[var(--color-text-primary)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                        >
                          <Edit3 size={13} />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => openConfirmModal('approve', [product])}
                          className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                        >
                          {singleBusyId === product.id ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : (
                            <Check size={13} />
                          )}
                          <span>Approve</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => openConfirmModal('reject', [product])}
                          className="px-3 py-2 rounded-xl bg-[var(--color-danger-bg)] hover:opacity-90 border border-[var(--color-danger-border)] text-[var(--color-danger-text)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                        >
                          <X size={13} />
                          <span>Reject</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Server cursor pagination footer (preserved) */}
      {hasMore && (
        <div className="sm-glass-card rounded-2xl border border-[var(--glass-border)] px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-[var(--color-text-secondary)]">
            সার্ভার থেকে {pendingItems.length}টি অপেক্ষমাণ পণ্য দেখানো হচ্ছে। আরও পণ্য রয়েছে।
          </p>
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => void onLoadMore()}
            className="px-4 py-2 rounded-xl bg-[#d4af37] hover:bg-[#c5a028] text-[#0f172b] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            {loadingMore && <Loader2 size={13} className="animate-spin" />}
            <span>{loadingMore ? 'লোড হচ্ছে...' : 'আরও লোড করুন'}</span>
          </button>
        </div>
      )}

      {/* Sticky Selection Bulk Bar (replaces old one-click Approve All) */}
      {isSuperAdmin && selectedProducts.length > 0 && (
        <div className="sticky bottom-3 z-20 mx-auto w-full rounded-2xl border border-[#d4af37]/50 bg-[#0f172b]/95 text-[#f8fafc] backdrop-blur-md shadow-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-xs sm:text-sm font-semibold">
            <span className="font-mono font-bold tabular-nums text-[#d4af37]">
              {selectedProducts.length} বাছা
            </span>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="text-xs text-slate-300 hover:text-white underline cursor-pointer"
            >
              বাতিল
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => openConfirmModal('reject', selectedProducts)}
              className="px-3.5 py-2 rounded-xl bg-rose-600/20 hover:bg-rose-600/30 border border-rose-400/50 text-rose-200 text-xs font-bold cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              প্রত্যাখ্যান
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => openConfirmModal('approve', selectedProducts)}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <Check size={13} />
              <span>অনুমোদন</span>
            </button>
          </div>
        </div>
      )}

      {/* Mobile Filter Bottom Sheet (Android Back closes via SafeModalPortal) */}
      <SafeModalPortal
        isOpen={isMobileFilterOpen}
        onClose={() => setIsMobileFilterOpen(false)}
      >
        <div
          className="fixed inset-0 z-[80] flex items-end justify-center bg-[var(--color-overlay)] backdrop-blur-xs"
          onClick={() => setIsMobileFilterOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Filter pending products"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-t-3xl bg-[var(--color-surface-card)] border-t border-[var(--color-border-primary)] p-5 pb-7 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h4 className="text-base font-bold text-[var(--color-text-primary)]">
                ফিল্টার ও সাজানো
              </h4>
              <button
                type="button"
                onClick={() => setIsMobileFilterOpen(false)}
                className="p-1.5 rounded-lg text-[var(--color-text-muted)] cursor-pointer"
                aria-label="Close filters"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-[var(--color-text-secondary)] block mb-1">
                  সাব-ব্র্যান্ড
                </label>
                <select
                  value={filters.subBrand}
                  onChange={(e) => setFilters((prev) => ({ ...prev, subBrand: e.target.value }))}
                  className="w-full px-3 py-2.5 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-sm text-[var(--color-input-text)]"
                >
                  <option value="">সব সাব-ব্র্যান্ড</option>
                  {allSellingSubBrands.map((sb) => (
                    <option key={sb.shortCode} value={sb.shortCode}>
                      {sb.shortCode} — {sb.name}
                    </option>
                  ))}
                  <option value="NEEDS_ASSIGNMENT">Needs Brand Assignment</option>
                  <option value="LEGACY_SAT">Legacy (SAT)</option>
                </select>
              </div>

              <div>
                <label className="text-xs font-semibold text-[var(--color-text-secondary)] block mb-1">
                  জমাদাতা
                </label>
                <select
                  value={filters.submitter}
                  onChange={(e) => setFilters((prev) => ({ ...prev, submitter: e.target.value }))}
                  className="w-full px-3 py-2.5 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-sm text-[var(--color-input-text)]"
                >
                  <option value="">সব জমাদাতা</option>
                  {submitterOptions.map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-xs font-semibold text-[var(--color-text-secondary)] block mb-1">
                  সাজানো
                </label>
                <select
                  value={filters.sort}
                  onChange={(e) =>
                    setFilters((prev) => ({
                      ...prev,
                      sort: e.target.value as PendingApprovalSort,
                    }))
                  }
                  className="w-full px-3 py-2.5 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-sm text-[var(--color-input-text)]"
                >
                  <option value="oldest">পুরনো আগে (ডিফল্ট)</option>
                  <option value="newest">নতুন আগে</option>
                  <option value="margin_low">মার্জিন কম আগে</option>
                </select>
              </div>

              <label className="flex items-center gap-2.5 text-sm font-semibold text-[var(--color-text-primary)] pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={filters.warningsOnly}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, warningsOnly: e.target.checked }))
                  }
                  className="w-4 h-4 accent-[#d4af37]"
                />
                <span>শুধু সতর্কতাওয়ালা পণ্য দেখান</span>
              </label>
            </div>

            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setFilters(DEFAULT_PENDING_FILTERS);
                  setIsMobileFilterOpen(false);
                }}
                className="flex-1 py-2.5 rounded-xl bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-xs font-semibold text-[var(--color-text-primary)] cursor-pointer"
              >
                ফিল্টার মুছুন
              </button>
              <button
                type="button"
                onClick={() => setIsMobileFilterOpen(false)}
                className="flex-1 py-2.5 rounded-xl bg-[#d4af37] text-[#0f172b] text-xs font-bold cursor-pointer"
              >
                প্রয়োগ করুন
              </button>
            </div>
          </div>
        </div>
      </SafeModalPortal>

      {/* Centered Single / Bulk Approve & Reject Confirmation Modal */}
      <SafeModalPortal
        isOpen={Boolean(confirmState)}
        onClose={closeConfirmModal}
        disableClose={bulkBusy}
      >
        {confirmState && (
          <div
            data-confirm-dialog="true"
            role="dialog"
            aria-modal="true"
            aria-label={confirmState.mode === 'approve' ? 'অনুমোদন নিশ্চিত করুন' : 'প্রত্যাখ্যান নিশ্চিত করুন'}
            className="fixed inset-0 z-[95] flex items-center justify-center p-4 bg-[var(--color-overlay)] backdrop-blur-xs"
            onClick={closeConfirmModal}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-xl max-h-[88vh] flex flex-col rounded-2xl border border-[var(--glass-border)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-2xl overflow-hidden"
            >
              {/* Modal Header */}
              <div className="px-5 py-4 border-b border-[var(--color-border-primary)] flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold">
                    {confirmState.mode === 'approve'
                      ? `${modalApprovable.length}টি পণ্য অনুমোদন করবেন?`
                      : `${modalItems.length}টি পণ্য প্রত্যাখ্যান করবেন?`}
                  </h3>
                  <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">
                    {confirmState.mode === 'approve'
                      ? 'অনুমোদনের পর পণ্যগুলো মূল ক্যাটালগে প্রকাশিত হবে এবং জমাদাতাকে জানানো হবে।'
                      : 'প্রত্যাখ্যানের কারণ জমাদাতাকে পাঠানো হবে এবং পণ্যগুলো pending তালিকা থেকে সরে যাবে।'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={closeConfirmModal}
                  className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer disabled:opacity-40"
                  aria-label="Close confirmation modal"
                >
                  <X size={18} />
                </button>
              </div>

              {/* Modal Body */}
              <div className="p-5 overflow-y-auto space-y-4 flex-1">
                {/* Duplicate skip notice */}
                {modalSkippedDupes.length > 0 && (
                  <div className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3 text-xs text-[var(--color-danger-text)]">
                    <p className="font-bold">
                      {modalSkippedDupes.length}টি ডুপ্লিকেট পণ্য স্কিপ করা হবে
                    </p>
                    <p className="mt-0.5">
                      এগুলো অনুমোদিত হবে না। অনুগ্রহ করে Find duplicates প্যানেল থেকে আগে সমাধান করুন।
                    </p>
                  </div>
                )}

                {/* Highlighted Warnings Section */}
                {confirmState.mode === 'approve' && modalWarnedItems.length > 0 && (
                  <div className="rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-3.5 space-y-2">
                    <p className="text-xs font-bold text-[var(--color-warning-text)] flex items-center gap-1.5">
                      <AlertTriangle size={14} />
                      <span>সতর্কতাওয়ালা পণ্য ({modalWarnedItems.length}টি)</span>
                    </p>
                    <ul className="space-y-1.5 text-xs">
                      {modalWarnedItems.map(({ product, warnings }) => {
                        const hasDanger = warnings.some((w) => w.severity === 'danger');
                        return (
                          <li
                            key={`warn-${product.id}`}
                            className={`rounded-lg px-2.5 py-2 border ${
                              hasDanger
                                ? 'bg-[var(--color-danger-bg)] border-[var(--color-danger-border)] text-[var(--color-danger-text)]'
                                : 'bg-[var(--color-surface-card)] border-[var(--color-warning-border)] text-[var(--color-text-primary)]'
                            }`}
                          >
                            <p className="font-bold truncate">
                              {product.name}{' '}
                              <span className="font-mono font-normal opacity-80">
                                ({product.sku})
                              </span>
                            </p>
                            <p className="text-[11px] opacity-90 mt-0.5">
                              {warnings.map((w) => w.shortLabel).join(' · ')}
                            </p>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}

                {/* Full Item List */}
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-[var(--color-text-secondary)]">
                    বাছাই করা পণ্য ({modalItems.length}টি)
                  </p>
                  <ul className="divide-y divide-[var(--color-border-subtle)] rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] max-h-44 overflow-y-auto">
                    {modalItems.map((p) => (
                      <li
                        key={`list-${p.id}`}
                        className="px-3 py-2 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold text-[var(--color-text-primary)] truncate">
                            {p.name}
                          </p>
                          <p className="font-mono text-[11px] text-[var(--color-text-muted)]">
                            {p.sku || '—'}
                            {duplicateIds.has(p.id) && confirmState.mode === 'approve'
                              ? ' · ডুপ্লিকেট (স্কিপ)'
                              : ''}
                          </p>
                        </div>
                        <span className="font-mono text-[11px] text-[var(--color-text-secondary)] shrink-0 tabular-nums">
                          {getActiveVariants(p).reduce((s, v) => s + (Number(v.stock) || 0), 0)} pcs
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Required Rejection Reason (only for Reject mode — uses existing Firestore field) */}
                {confirmState.mode === 'reject' && !bulkResult && (
                  <div>
                    <label className="block text-xs font-bold text-[var(--color-text-secondary)] mb-1.5">
                      প্রত্যাখ্যানের কারণ <span className="text-[var(--color-danger-text)]">*</span>
                    </label>
                    <textarea
                      rows={3}
                      value={rejectReason}
                      disabled={bulkBusy}
                      onChange={(e) => {
                        setRejectReason(e.target.value);
                        if (rejectError) setRejectError('');
                      }}
                      placeholder="যেমন: ভুল বিক্রয়মূল্য, অস্পষ্ট ছবি, বা ভ্যারিয়েন্ট তথ্য অসম্পূর্ণ..."
                      className="w-full rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] p-3 text-sm text-[var(--color-input-text)] placeholder-[var(--color-placeholder)] focus:outline-none focus:ring-2 focus:ring-[var(--color-danger-border)]"
                    />
                    {rejectError && (
                      <p className="text-xs font-semibold text-[var(--color-danger-text)] mt-1">
                        {rejectError}
                      </p>
                    )}
                  </div>
                )}

                {/* Mandatory "আমি দেখেছি" checkbox for Approve */}
                {confirmState.mode === 'approve' && !bulkResult && (
                  <label className="flex items-start gap-2.5 p-3 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={ackChecked}
                      disabled={bulkBusy}
                      onChange={(e) => setAckChecked(e.target.checked)}
                      className="w-4 h-4 mt-0.5 accent-[#d4af37] cursor-pointer"
                    />
                    <span className="text-xs font-semibold text-[var(--color-text-primary)] leading-relaxed">
                      আমি দেখেছি — উপরের পণ্যগুলো ও সতর্কতাগুলো যাচাই করেছি এবং মূল ক্যাটালগে প্রকাশ করতে সম্মত।
                    </span>
                  </label>
                )}

                {/* Progress Bar */}
                {bulkProgress && bulkBusy && (
                  <div className="rounded-xl border border-[#d4af37]/40 bg-[var(--color-surface-muted)] p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="inline-flex items-center gap-1.5 text-[var(--color-text-primary)]">
                        <Loader2 size={13} className="animate-spin text-[#d4af37]" />
                        <span className="truncate max-w-[260px]">
                          চলছে: {bulkProgress.name}
                        </span>
                      </span>
                      <span className="font-mono tabular-nums text-[#d4af37]">
                        {bulkProgress.done}/{bulkProgress.total}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-[var(--color-border-primary)] overflow-hidden">
                      <div
                        className="h-full bg-[#d4af37] transition-all duration-200 motion-reduce:transition-none"
                        style={{
                          width: `${
                            bulkProgress.total > 0
                              ? Math.round((bulkProgress.done / bulkProgress.total) * 100)
                              : 0
                          }%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {/* Bulk Summary Result */}
                {bulkResult && !bulkBusy && (
                  <div className="rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] p-3.5 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center gap-3 font-bold">
                      <span className="text-[var(--color-success-text)] tabular-nums">
                        সফল: {bulkResult.succeededIds.length}
                      </span>
                      <span className="text-[var(--color-danger-text)] tabular-nums">
                        ব্যর্থ: {bulkResult.failedItems.length}
                      </span>
                    </div>
                    {bulkResult.failedItems.length > 0 && (
                      <ul className="space-y-1 text-[11px] text-[var(--color-danger-text)]">
                        {bulkResult.failedItems.map((f) => (
                          <li key={f.id}>
                            <strong>{f.name}:</strong> {f.error}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              {/* Modal Footer */}
              <div className="px-5 py-3.5 border-t border-[var(--color-border-primary)] flex items-center justify-end gap-2">
                {bulkResult && !bulkBusy ? (
                  <button
                    type="button"
                    onClick={closeConfirmModal}
                    className="px-4 py-2 rounded-xl bg-[#d4af37] text-[#0f172b] text-xs font-bold cursor-pointer"
                  >
                    বন্ধ করুন
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={bulkBusy}
                      onClick={closeConfirmModal}
                      className="px-4 py-2 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] text-xs font-semibold text-[var(--color-text-primary)] cursor-pointer disabled:opacity-50"
                    >
                      বাতিল
                    </button>
                    {confirmState.mode === 'approve' ? (
                      <button
                        type="button"
                        disabled={bulkBusy || !ackChecked || modalApprovable.length === 0}
                        onClick={() => void handleExecuteConfirm()}
                        className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        {bulkBusy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                        <span>
                          {bulkBusy && bulkProgress
                            ? `${bulkProgress.done}/${bulkProgress.total} হচ্ছে...`
                            : `অনুমোদন নিশ্চিত (${modalApprovable.length})`}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={bulkBusy || !rejectReason.trim()}
                        onClick={() => void handleExecuteConfirm()}
                        className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        {bulkBusy ? <Loader2 size={13} className="animate-spin" /> : <X size={13} />}
                        <span>
                          {bulkBusy && bulkProgress
                            ? `${bulkProgress.done}/${bulkProgress.total} হচ্ছে...`
                            : `প্রত্যাখ্যান নিশ্চিত (${modalItems.length})`}
                        </span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </SafeModalPortal>
    </div>
  );
}
