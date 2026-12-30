import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Check,
  CheckCircle2,
  Clock,
  Filter,
  ImageOff,
  Loader2,
  Package,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type { Product } from '../types';
import {
  DEFAULT_DELETION_FILTERS,
  DeletionRequestFilters,
  DeletionRequestSort,
  REFRESH_COOLDOWN_MS,
  buildRejectDeletionPayload,
  extractDeletionFilterOptions,
  filterAndSortDeletionRequests,
  formatDeletionTimestamp,
  getDeleteConfirmExpectedValue,
  getDeletionProductRiskSummary,
  getRefreshCooldownRemainingSec,
  hasActiveDeletionFilters,
  isDeleteConfirmSkuMatch,
} from '../utils/deletionRequests';
import { imgUrl } from '../utils/imgUrl';
import SafeModalPortal from './SafeModalPortal';
import { Button, Input, useToast } from '../design-system';

export interface DeletionRequestsPanelProps {
  products: Product[];
  loading: boolean;
  error: string | null;
  isSuperAdmin: boolean;
  onRefresh: () => void;
  renderSubBrandBadge: (code?: string | null, withLogo?: boolean) => React.ReactNode;
  checkReferences: (
    product: Product
  ) => Promise<{ ordersCount: number; invoicesCount: number; logsCount: number }>;
  onPermanentDelete: (product: Product) => Promise<void>;
  onRejectUpdate: (productId: string, payload: Pick<Product, 'deletionStatus'>) => Promise<void>;
  onLocalRemove: (product: Product) => void;
  onLocalRejectUpsert: (product: Product) => void;
}

function resolveProductThumb(product: Product): string {
  const thumb =
    (Array.isArray(product.imageThumbs) && product.imageThumbs[0]) ||
    (Array.isArray(product.imageUrls) && product.imageUrls[0]) ||
    (Array.isArray(product.images) && product.images[0]) ||
    '';
  return thumb ? imgUrl(thumb, 'thumb') : '';
}

function getOptionalProductReason(product: Product): string {
  // Existing Product schema does NOT store a deletion reason field; only show if present dynamically.
  const dyn = (product as Product & { deletionReason?: unknown }).deletionReason;
  return typeof dyn === 'string' ? dyn.trim() : '';
}

function formatBDTPlain(val: number): string {
  const num = Number(val) || 0;
  try {
    return `৳${num.toLocaleString('en-BD', { maximumFractionDigits: 2 })}`;
  } catch {
    return `৳${num}`;
  }
}

export const DeletionRequestsPanel: React.FC<DeletionRequestsPanelProps> = ({
  products,
  loading,
  error,
  isSuperAdmin,
  onRefresh,
  renderSubBrandBadge,
  checkReferences,
  onPermanentDelete,
  onRejectUpdate,
  onLocalRemove,
  onLocalRejectUpsert,
}) => {
  const toast = useToast();

  // Client-side filters & sort (strictly over already-loaded pending requests)
  const [filters, setFilters] = useState<DeletionRequestFilters>(DEFAULT_DELETION_FILTERS);
  const [showMobileFilters, setShowMobileFilters] = useState(false);

  // 15-second Refresh cooldown guard
  const [lastRefreshAt, setLastRefreshAt] = useState<number>(0);
  const [cooldownSec, setCooldownSec] = useState<number>(0);

  // Selection for safe bulk reject (NO bulk delete / bulk approve)
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [showBulkRejectModal, setShowBulkRejectModal] = useState(false);
  const [bulkRejecting, setBulkRejecting] = useState(false);

  // Exit animation tracking before removing approved/rejected card from list
  const [exitingIds, setExitingIds] = useState<Record<string, boolean>>({});

  // Detail modal, SKU-confirmed permanent delete modal & single reject modal
  const [detailProduct, setDetailProduct] = useState<Product | null>(null);
  const [approveTarget, setApproveTarget] = useState<Product | null>(null);
  const [approveSkuInput, setApproveSkuInput] = useState('');
  const [approveRefSummary, setApproveRefSummary] = useState<{
    ordersCount: number;
    invoicesCount: number;
    logsCount: number;
  } | null>(null);
  const [checkingRefs, setCheckingRefs] = useState(false);
  const [rejectTarget, setRejectTarget] = useState<Product | null>(null);

  // Double-click guards (useRef + loading state)
  const actionInFlightRef = useRef<boolean>(false);
  const [activeActionId, setActiveActionId] = useState<string | null>(null);
  const [activeActionType, setActiveActionType] = useState<'approve' | 'reject' | null>(null);

  // Cooldown countdown ticker
  useEffect(() => {
    if (!lastRefreshAt) {
      setCooldownSec(0);
      return;
    }
    const update = () => {
      const rem = getRefreshCooldownRemainingSec(lastRefreshAt, Date.now(), REFRESH_COOLDOWN_MS);
      setCooldownSec(rem);
    };
    update();
    const timer = window.setInterval(update, 500);
    return () => window.clearInterval(timer);
  }, [lastRefreshAt]);

  const allPendingProducts = useMemo(
    () => products.filter((p) => p.deletionStatus === 'pending_approval'),
    [products]
  );

  const filterOptions = useMemo(
    () => extractDeletionFilterOptions(allPendingProducts),
    [allPendingProducts]
  );

  const filteredRequests = useMemo(
    () => filterAndSortDeletionRequests(allPendingProducts, filters),
    [allPendingProducts, filters]
  );

  // Drop stale selections when rows leave the list
  useEffect(() => {
    const validIds = new Set(allPendingProducts.map((p) => p.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next: Record<string, boolean> = {};
      Object.entries(prev).forEach(([id, checked]) => {
        if (checked && validIds.has(id)) {
          next[id] = true;
        } else if (checked) {
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [allPendingProducts]);

  const selectedVisibleIds = useMemo(
    () => filteredRequests.filter((p) => selectedIds[p.id]).map((p) => p.id),
    [filteredRequests, selectedIds]
  );
  const allVisibleSelected =
    filteredRequests.length > 0 && selectedVisibleIds.length === filteredRequests.length;

  const isFiltered = hasActiveDeletionFilters(filters);

  const handleRefreshClick = () => {
    if (loading || cooldownSec > 0) return;
    setLastRefreshAt(Date.now());
    onRefresh();
  };

  const resetFilters = () => {
    setFilters(DEFAULT_DELETION_FILTERS);
  };

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds({});
    } else {
      const next: Record<string, boolean> = {};
      filteredRequests.forEach((p) => {
        next[p.id] = true;
      });
      setSelectedIds(next);
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const animateRemoveThen = (ids: string[], fn: () => void) => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      fn();
      return;
    }
    setExitingIds((prev) => {
      const next = { ...prev };
      ids.forEach((id) => {
        next[id] = true;
      });
      return next;
    });
    window.setTimeout(() => {
      fn();
      setExitingIds((prev) => {
        const next = { ...prev };
        ids.forEach((id) => {
          delete next[id];
        });
        return next;
      });
    }, 200);
  };

  const openApproveModal = (product: Product) => {
    if (!isSuperAdmin || actionInFlightRef.current) return;
    setApproveTarget(product);
    setApproveSkuInput('');
    setApproveRefSummary(null);
    setCheckingRefs(true);
    // Uses existing lightweight checkProductReferencesQuick (cached local orders/invoices + limit(1))
    void checkReferences(product)
      .then((res) => {
        setApproveRefSummary(res);
      })
      .catch(() => {
        setApproveRefSummary(null);
      })
      .finally(() => {
        setCheckingRefs(false);
      });
  };

  const closeApproveModal = () => {
    if (activeActionType === 'approve' && actionInFlightRef.current) return;
    setApproveTarget(null);
    setApproveSkuInput('');
    setApproveRefSummary(null);
    setCheckingRefs(false);
  };

  const handleConfirmApproveDelete = async () => {
    if (!approveTarget || !isSuperAdmin) return;
    if (!isDeleteConfirmSkuMatch(approveTarget, approveSkuInput)) return;
    if (actionInFlightRef.current) return;

    actionInFlightRef.current = true;
    setActiveActionId(approveTarget.id);
    setActiveActionType('approve');

    const target = approveTarget;
    try {
      await onPermanentDelete(target);
      setApproveTarget(null);
      setApproveSkuInput('');
      setApproveRefSummary(null);
      if (detailProduct?.id === target.id) setDetailProduct(null);
      toast.success(`"${target.name}" স্থায়ীভাবে মুছে ফেলা হয়েছে।`);
      animateRemoveThen([target.id], () => onLocalRemove(target));
    } catch (err: any) {
      toast.error(`পণ্যটি মোছা যায়নি: ${err?.message || 'আবার চেষ্টা করুন।'}`);
    } finally {
      actionInFlightRef.current = false;
      setActiveActionId(null);
      setActiveActionType(null);
    }
  };

  const handleConfirmRejectSingle = async () => {
    if (!rejectTarget || !isSuperAdmin) return;
    if (actionInFlightRef.current) return;

    actionInFlightRef.current = true;
    setActiveActionId(rejectTarget.id);
    setActiveActionType('reject');

    const target = rejectTarget;
    try {
      await onRejectUpdate(target.id, buildRejectDeletionPayload());
      setRejectTarget(null);
      if (detailProduct?.id === target.id) setDetailProduct(null);
      toast.success(`"${target.name}"-এর মোছার অনুরোধ প্রত্যাখ্যান করা হয়েছে।`);
      animateRemoveThen([target.id], () => onLocalRejectUpsert(target));
    } catch (err: any) {
      toast.error(`প্রত্যাখ্যান করা যায়নি: ${err?.message || 'আবার চেষ্টা করুন।'}`);
    } finally {
      actionInFlightRef.current = false;
      setActiveActionId(null);
      setActiveActionType(null);
    }
  };

  const handleConfirmBulkReject = async () => {
    if (!isSuperAdmin || selectedVisibleIds.length === 0) return;
    if (actionInFlightRef.current) return;

    const targets = filteredRequests.filter((p) => selectedVisibleIds.includes(p.id));
    if (targets.length === 0) return;

    actionInFlightRef.current = true;
    setBulkRejecting(true);

    const succeeded: Product[] = [];
    const failedNames: string[] = [];
    const payload = buildRejectDeletionPayload();

    try {
      for (const product of targets) {
        try {
          await onRejectUpdate(product.id, payload);
          succeeded.push(product);
        } catch {
          failedNames.push(product.name);
        }
      }

      setShowBulkRejectModal(false);
      setSelectedIds({});

      if (succeeded.length > 0) {
        if (detailProduct && succeeded.some((p) => p.id === detailProduct.id)) {
          setDetailProduct(null);
        }
        toast.success(`${succeeded.length}টি মোছার অনুরোধ প্রত্যাখ্যান করা হয়েছে।`);
        animateRemoveThen(
          succeeded.map((p) => p.id),
          () => {
            succeeded.forEach((p) => onLocalRejectUpsert(p));
          }
        );
      }

      if (failedNames.length > 0) {
        toast.error(`${failedNames.length}টি অনুরোধ প্রত্যাখ্যান করা যায়নি।`);
      }
    } finally {
      actionInFlightRef.current = false;
      setBulkRejecting(false);
    }
  };

  const activeFilterCount = [
    filters.requester ? 1 : 0,
    filters.subBrand ? 1 : 0,
    filters.sort !== 'newest' ? 1 : 0,
  ].reduce((s, n) => s + n, 0);

  const skuMatched = approveTarget
    ? isDeleteConfirmSkuMatch(approveTarget, approveSkuInput)
    : false;
  const approveExpected = approveTarget ? getDeleteConfirmExpectedValue(approveTarget) : null;
  const approveRisk = approveTarget ? getDeletionProductRiskSummary(approveTarget) : null;
  const detailRisk = detailProduct ? getDeletionProductRiskSummary(detailProduct) : null;

  const hasApproveRefWarning = Boolean(
    approveRefSummary &&
      (approveRefSummary.ordersCount > 0 ||
        approveRefSummary.invoicesCount > 0 ||
        approveRefSummary.logsCount > 0)
  );

  return (
    <div className="space-y-4 sm-page-enter">
      {/* Header Surface */}
      <div className="glass-surface rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-bold text-[var(--color-text-primary)] font-display tracking-tight">
              Deletion Requests
            </h2>
            <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
              অ্যাডমিনদের পাঠানো পণ্য মোছার অনুরোধ — অনুমোদনে পণ্য স্থায়ীভাবে মুছে যাবে (Super Admin পর্যালোচনা আবশ্যক)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="inline-flex items-center gap-2 text-xs text-[var(--color-text-secondary)] mr-1 tabular-nums">
              <span className="font-semibold text-[var(--color-warning-text)]">
                অপেক্ষমাণ: <span className="font-mono font-bold">{allPendingProducts.length}</span>
              </span>
            </div>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleRefreshClick}
              disabled={loading || cooldownSec > 0}
              leftIcon={
                <RefreshCw
                  className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
                />
              }
              className="whitespace-nowrap shrink-0"
            >
              {cooldownSec > 0 ? `Refresh (${cooldownSec}s)` : 'Refresh'}
            </Button>
          </div>
        </div>

        {/* Search & Filter Toolbar */}
        <div className="pt-3 border-t border-[var(--color-border-subtle)] flex flex-col sm:flex-row sm:items-center gap-2.5">
          {/* Search */}
          <div className="relative flex-1 min-w-0">
            <Input
              value={filters.search}
              onChange={(e) => setFilters((prev) => ({ ...prev, search: e.target.value }))}
              placeholder="পণ্যের নাম, SKU বা অনুরোধকারী খুঁজুন..."
              leftAddon={<Search className="w-3.5 h-3.5" />}
              rightAddon={
                filters.search ? (
                  <button
                    type="button"
                    onClick={() => setFilters((prev) => ({ ...prev, search: '' }))}
                    className="p-0.5 hover:text-[var(--color-text-primary)] cursor-pointer"
                    aria-label="সার্চ মুছুন"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                ) : undefined
              }
            />
          </div>

          {/* Desktop Filters */}
          <div className="hidden sm:flex items-center gap-2 shrink-0">
            <span className="text-[11px] font-medium text-[var(--color-text-muted)] px-2 py-1.5 rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] whitespace-nowrap">
              অবস্থা: অপেক্ষমাণ
            </span>

            <select
              value={filters.requester}
              onChange={(e) => setFilters((prev) => ({ ...prev, requester: e.target.value }))}
              aria-label="অনুরোধকারী ফিল্টার"
              className="h-8.5 px-2.5 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] text-xs font-medium text-[var(--color-input-text)] outline-none focus:border-[#d4af37]"
            >
              <option value="">সব অনুরোধকারী</option>
              {filterOptions.requesters.map((req) => (
                <option key={req} value={req}>
                  {req}
                </option>
              ))}
            </select>

            <select
              value={filters.subBrand}
              onChange={(e) => setFilters((prev) => ({ ...prev, subBrand: e.target.value }))}
              aria-label="ব্র্যান্ড ফিল্টার"
              className="h-8.5 px-2.5 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] text-xs font-medium text-[var(--color-input-text)] outline-none focus:border-[#d4af37]"
            >
              <option value="">সব ব্র্যান্ড</option>
              {filterOptions.subBrands.map((sb) => (
                <option key={sb} value={sb}>
                  {sb}
                </option>
              ))}
            </select>

            <select
              value={filters.sort}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  sort: e.target.value as DeletionRequestSort,
                }))
              }
              aria-label="সাজানোর ক্রম"
              className="h-8.5 px-2.5 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] text-xs font-medium text-[var(--color-input-text)] outline-none focus:border-[#d4af37]"
            >
              <option value="newest">নতুন আগে</option>
              <option value="oldest">পুরনো আগে</option>
            </select>

            {isFiltered && (
              <button
                type="button"
                onClick={resetFilters}
                className="text-xs font-semibold text-[#93741e] dark:text-[#e2c255] hover:underline whitespace-nowrap cursor-pointer px-1"
              >
                মুছুন
              </button>
            )}
          </div>

          {/* Mobile Compact Filter Button */}
          <div className="flex sm:hidden items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setShowMobileFilters(true)}
              leftIcon={<Filter className="w-3.5 h-3.5" />}
              className="flex-1 justify-center"
            >
              ফিল্টার{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() =>
                setFilters((prev) => ({
                  ...prev,
                  sort: prev.sort === 'newest' ? 'oldest' : 'newest',
                }))
              }
              leftIcon={<ArrowUpDown className="w-3.5 h-3.5" />}
              className="whitespace-nowrap shrink-0"
            >
              {filters.sort === 'newest' ? 'নতুন আগে' : 'পুরনো আগে'}
            </Button>
          </div>
        </div>
      </div>

      {/* Bulk Reject Bar (Safe only — NO bulk approve/delete) */}
      {isSuperAdmin && filteredRequests.length > 0 && !loading && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)]">
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--color-text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={allVisibleSelected}
              onChange={toggleSelectAllVisible}
              className="w-4 h-4 rounded border-[var(--color-border-primary)] accent-[#d4af37]"
            />
            <span>
              {selectedVisibleIds.length > 0
                ? `${selectedVisibleIds.length}টি নির্বাচিত`
                : `সব নির্বাচন করুন (${filteredRequests.length})`}
            </span>
          </label>

          {selectedVisibleIds.length > 0 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedIds({})}
                className="text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
              >
                বাতিল
              </button>
              <Button
                type="button"
                variant="secondary"
                size="xs"
                onClick={() => setShowBulkRejectModal(true)}
                disabled={bulkRejecting}
                leftIcon={<X className="w-3.5 h-3.5" />}
                className="whitespace-nowrap"
              >
                নির্বাচিতগুলো প্রত্যাখ্যান ({selectedVisibleIds.length})
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Error State with Retry */}
      {error && !loading && (
        <div className="glass-surface rounded-2xl p-6 text-center space-y-3 border border-[var(--color-danger-border)]">
          <div className="w-11 h-11 rounded-xl bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] flex items-center justify-center mx-auto">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-[var(--color-text-primary)]">
              তালিকা লোড করা যায়নি
            </h3>
            <p className="text-xs text-[var(--color-text-muted)] mt-1">{error}</p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleRefreshClick}
            disabled={cooldownSec > 0}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            {cooldownSec > 0 ? `পুনরায় চেষ্টা (${cooldownSec}s)` : 'পুনরায় চেষ্টা করুন'}
          </Button>
        </div>
      )}

      {/* Skeleton Loading State (No spinner) */}
      {loading && (
        <div className="space-y-3" aria-busy="true" aria-label="অনুরোধ লোড হচ্ছে">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="glass-surface rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center gap-3.5"
            >
              <div className="w-14 h-14 rounded-xl sm-skeleton shrink-0" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-48 rounded sm-skeleton" />
                <div className="h-3 w-72 max-w-full rounded sm-skeleton" />
                <div className="h-3 w-36 rounded sm-skeleton" />
              </div>
              <div className="flex gap-2 shrink-0">
                <div className="h-8 w-24 rounded-lg sm-skeleton" />
                <div className="h-8 w-20 rounded-lg sm-skeleton" />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Empty State */}
      {!loading && !error && allPendingProducts.length === 0 && (
        <div className="glass-surface rounded-2xl px-6 py-12 text-center space-y-3">
          <div className="w-14 h-14 rounded-2xl bg-[#d4af37]/12 text-[#93741e] dark:text-[#e2c255] flex items-center justify-center mx-auto border border-[#d4af37]/25">
            <CheckCircle2 className="w-7 h-7" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-[var(--color-text-primary)]">
              কোনো অপেক্ষমাণ মোছার অনুরোধ নেই
            </h3>
            <p className="text-xs text-[var(--color-text-muted)] max-w-sm mx-auto leading-relaxed">
              Products &amp; Stock থেকে কোনো পণ্যে মোছার অনুরোধ করলে এখানে আসবে
            </p>
          </div>
        </div>
      )}

      {/* Filter-Empty State */}
      {!loading && !error && allPendingProducts.length > 0 && filteredRequests.length === 0 && (
        <div className="glass-surface rounded-2xl px-6 py-10 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] flex items-center justify-center mx-auto">
            <Search className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-[var(--color-text-primary)]">
              কিছু পাওয়া যায়নি
            </h3>
            <p className="text-xs text-[var(--color-text-muted)]">
              বর্তমান সার্চ বা ফিল্টারের সাথে কোনো অপেক্ষমাণ অনুরোধ মেলেনি।
            </p>
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={resetFilters}>
            ফিল্টার মুছুন
          </Button>
        </div>
      )}

      {/* Request Cards List */}
      {!loading && !error && filteredRequests.length > 0 && (
        <div className="space-y-3">
          {filteredRequests.map((product) => {
            const risk = getDeletionProductRiskSummary(product);
            const thumb = resolveProductThumb(product);
            const reason = getOptionalProductReason(product);
            const isSelected = Boolean(selectedIds[product.id]);
            const isExiting = Boolean(exitingIds[product.id]);
            const isRowBusy = activeActionId === product.id;

            return (
              <div
                key={product.id}
                className={`glass-surface rounded-2xl p-3.5 sm:p-4 transition-all duration-200 ${
                  isExiting ? 'opacity-0 scale-[0.97] pointer-events-none' : 'opacity-100 scale-100'
                } ${
                  isSelected
                    ? 'border-[#d4af37]/70'
                    : 'hover:border-[#d4af37]/40'
                }`}
              >
                <div className="flex flex-col md:flex-row md:items-center gap-3.5">
                  {/* Left: Checkbox + Thumb + Info (clickable for detail modal) */}
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    {isSuperAdmin && (
                      <label
                        className="pt-1 shrink-0 cursor-pointer"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectOne(product.id)}
                          aria-label={`${product.name} নির্বাচন করুন`}
                          className="w-4 h-4 rounded border-[var(--color-border-primary)] accent-[#d4af37]"
                        />
                      </label>
                    )}

                    <button
                      type="button"
                      onClick={() => setDetailProduct(product)}
                      className="flex items-start gap-3 min-w-0 flex-1 text-left cursor-pointer group"
                    >
                      {thumb ? (
                        <img
                          src={thumb}
                          alt={product.name}
                          referrerPolicy="no-referrer"
                          className="w-14 h-14 rounded-xl object-cover border border-[var(--color-border-primary)] shrink-0 bg-[var(--color-surface-muted)]"
                        />
                      ) : (
                        <div className="w-14 h-14 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-muted)] shrink-0">
                          <ImageOff className="w-5 h-5" />
                        </div>
                      )}

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="text-sm font-bold text-[var(--color-text-primary)] group-hover:text-[#93741e] dark:group-hover:text-[#e2c255] transition-colors truncate max-w-full">
                            {product.name}
                          </span>
                          {renderSubBrandBadge(product.subBrand)}
                        </div>

                        {/* Unboxed metadata line with · separators */}
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--color-text-muted)] tabular-nums">
                          <span className="font-mono font-semibold text-[var(--color-text-secondary)]">
                            SKU: {product.sku || '—'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              risk.hasStockWarning
                                ? 'font-semibold text-[var(--color-danger-text)]'
                                : 'text-[var(--color-text-secondary)]'
                            }
                          >
                            স্টক: <span className="font-mono">{risk.totalStock}</span>
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            ভ্যারিয়েন্ট: <span className="font-mono">{risk.variantCount}</span>
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 font-semibold text-[var(--color-warning-text)]">
                            <Clock className="w-3 h-3" />
                            অপেক্ষমাণ
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--color-text-muted)]">
                          <span className="inline-flex items-center gap-1">
                            <User className="w-3 h-3" />
                            {product.deletionRequestedBy || 'অ্যাডমিন'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {formatDeletionTimestamp(product.deletionRequestedAt)}
                          </span>
                        </div>

                        {reason && (
                          <p className="text-xs text-[var(--color-text-secondary)] line-clamp-2 pt-0.5">
                            {reason}
                          </p>
                        )}
                      </div>
                    </button>
                  </div>

                  {/* Right / Bottom: Action Buttons */}
                  <div className="shrink-0 pt-2.5 border-t border-[var(--color-border-subtle)] md:pt-0 md:border-t-0">
                    {!isSuperAdmin ? (
                      <div className="text-xs font-semibold text-[var(--color-warning-text)] inline-flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5" />
                        Super Admin অনুমোদনের অপেক্ষায়
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 md:flex items-center gap-2">
                        <Button
                          type="button"
                          variant="danger"
                          size="sm"
                          disabled={isRowBusy || bulkRejecting}
                          isLoading={isRowBusy && activeActionType === 'approve'}
                          onClick={() => openApproveModal(product)}
                          leftIcon={<Trash2 className="w-3.5 h-3.5" />}
                          className="w-full md:w-auto justify-center whitespace-nowrap"
                        >
                          অনুমোদন (মুছুন)
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isRowBusy || bulkRejecting}
                          isLoading={isRowBusy && activeActionType === 'reject'}
                          onClick={() => setRejectTarget(product)}
                          leftIcon={<X className="w-3.5 h-3.5" />}
                          className="w-full md:w-auto justify-center whitespace-nowrap"
                        >
                          প্রত্যাখ্যান
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* CENTERED DETAIL MODAL (Android Back & Escape handled automatically by SafeModalPortal) */}
      <SafeModalPortal
        isOpen={Boolean(detailProduct)}
        onClose={() => setDetailProduct(null)}
        fallbackTitle="অনুরোধের বিস্তারিত দেখানো যায়নি"
      >
        {detailProduct && detailRisk && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-sm animate-fadeIn">
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Deletion request details"
              className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-2xl sm-modal-enter"
            >
              {/* Modal Header */}
              <div className="px-5 py-4 border-b border-[var(--color-border-subtle)] flex items-start justify-between gap-3 sticky top-0 bg-[var(--color-surface-card)] z-10">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-base font-bold font-display truncate">
                      {detailProduct.name}
                    </h3>
                    {renderSubBrandBadge(detailProduct.subBrand)}
                  </div>
                  <p className="text-xs font-mono text-[var(--color-text-muted)] mt-0.5 tabular-nums">
                    SKU: {detailProduct.sku || '—'} · অবস্থা: অপেক্ষমাণ
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDetailProduct(null)}
                  aria-label="বন্ধ করুন"
                  className="w-8 h-8 rounded-lg border border-[var(--color-border-primary)] flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Modal Body */}
              <div className="p-5 space-y-4 text-xs">
                {/* Explicit Red Warning when stock or references remain */}
                {(detailRisk.hasStockWarning || detailRisk.hasReferenceWarning) && (
                  <div className="p-3.5 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] flex items-start gap-2.5">
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <div className="font-bold">
                        {detailRisk.hasStockWarning
                          ? 'এই পণ্যে এখনও স্টক আছে'
                          : 'এই পণ্যের সাথে সম্পর্কিত তথ্য রয়েছে'}
                      </div>
                      <p className="leading-relaxed tabular-nums">
                        {detailRisk.hasStockWarning && (
                          <>
                            মোট স্টক: <strong>{detailRisk.totalStock}</strong>
                            {detailRisk.reservedQty > 0
                              ? ` (রিজার্ভ: ${detailRisk.reservedQty})`
                              : ''}
                            ।{' '}
                          </>
                        )}
                        {detailRisk.hasReferenceWarning && (
                          <>
                            সম্পর্কিত রেকর্ড সংখ্যা: <strong>{detailRisk.referenceCount}</strong>।{' '}
                          </>
                        )}
                        স্থায়ীভাবে মুছলে এই তথ্যগুলোর ইতিহাস প্রভাবিত হতে পারে।
                      </p>
                    </div>
                  </div>
                )}

                {/* Product Summary */}
                <div className="flex items-start gap-3.5">
                  {resolveProductThumb(detailProduct) ? (
                    <img
                      src={resolveProductThumb(detailProduct)}
                      alt={detailProduct.name}
                      referrerPolicy="no-referrer"
                      className="w-20 h-20 rounded-xl object-cover border border-[var(--color-border-primary)] shrink-0"
                    />
                  ) : (
                    <div className="w-20 h-20 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-muted)] shrink-0">
                      <ImageOff className="w-6 h-6" />
                    </div>
                  )}

                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 flex-1 min-w-0">
                    <div>
                      <dt className="text-[var(--color-text-muted)]">ক্যাটাগরি</dt>
                      <dd className="font-semibold text-[var(--color-text-primary)] truncate">
                        {detailProduct.category || '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[var(--color-text-muted)]">ব্র্যান্ড</dt>
                      <dd className="font-semibold text-[var(--color-text-primary)] truncate">
                        {detailProduct.brand || '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[var(--color-text-muted)]">বিক্রয়মূল্য</dt>
                      <dd className="font-mono font-semibold tabular-nums text-[var(--color-text-primary)]">
                        {formatBDTPlain(detailProduct.sellingPrice)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[var(--color-text-muted)]">মোট স্টক</dt>
                      <dd className="font-mono font-bold tabular-nums text-[var(--color-text-primary)]">
                        {detailRisk.totalStock} পিস
                      </dd>
                    </div>
                  </dl>
                </div>

                {/* Request Meta & Reason */}
                <div className="pt-3 border-t border-[var(--color-border-subtle)] space-y-1.5">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="text-[var(--color-text-muted)]">অনুরোধকারী</span>
                    <span className="font-semibold text-[var(--color-text-primary)]">
                      {detailProduct.deletionRequestedBy || 'অ্যাডমিন'}
                    </span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="text-[var(--color-text-muted)]">অনুরোধের সময়</span>
                    <span className="font-mono tabular-nums text-[var(--color-text-primary)]">
                      {formatDeletionTimestamp(detailProduct.deletionRequestedAt)}
                    </span>
                  </div>
                  <div className="pt-1.5">
                    <div className="text-[var(--color-text-muted)] mb-1">অনুরোধের কারণ</div>
                    <p className="text-[var(--color-text-secondary)] leading-relaxed">
                      {getOptionalProductReason(detailProduct) || 'বর্তমান ডেটাতে কোনো কারণ সংরক্ষিত নেই।'}
                    </p>
                  </div>
                </div>

                {/* Variant & Stock List */}
                <div className="pt-3 border-t border-[var(--color-border-subtle)] space-y-2">
                  <div className="font-bold text-[var(--color-text-secondary)] inline-flex items-center gap-1.5 tabular-nums">
                    <Package className="w-3.5 h-3.5" />
                    ভ্যারিয়েন্ট ও স্টক তালিকা ({detailRisk.variantCount})
                  </div>
                  {detailRisk.variantCount === 0 ? (
                    <p className="text-[var(--color-text-muted)]">কোনো আলাদা ভ্যারিয়েন্ট নেই।</p>
                  ) : (
                    <div className="divide-y divide-[var(--color-border-subtle)] rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] overflow-hidden">
                      {detailProduct.variants.map((v) => {
                        const label = [v.color, v.model, v.variantNote]
                          .filter(Boolean)
                          .join(' · ') || 'Standard';
                        return (
                          <div
                            key={v.id}
                            className="px-3 py-2 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="font-semibold text-[var(--color-text-primary)] truncate">
                                {label}
                              </div>
                              {v.variantSku && (
                                <div className="text-[10px] font-mono text-[var(--color-text-muted)] truncate">
                                  {v.variantSku}
                                </div>
                              )}
                            </div>
                            <div className="font-mono font-bold tabular-nums shrink-0 text-[var(--color-text-primary)]">
                              {Math.max(0, Math.round(Number(v.stock) || 0))} পিস
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Modal Footer Actions */}
              <div className="px-5 py-3.5 border-t border-[var(--color-border-subtle)] flex flex-wrap items-center justify-end gap-2 bg-[var(--color-surface-card)] sticky bottom-0">
                {!isSuperAdmin ? (
                  <span className="text-xs font-semibold text-[var(--color-warning-text)] mr-auto inline-flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    Super Admin অনুমোদনের অপেক্ষায়
                  </span>
                ) : (
                  <>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setRejectTarget(detailProduct)}
                      leftIcon={<X className="w-3.5 h-3.5" />}
                    >
                      প্রত্যাখ্যান
                    </Button>
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      onClick={() => openApproveModal(detailProduct)}
                      leftIcon={<Trash2 className="w-3.5 h-3.5" />}
                    >
                      অনুমোদন (মুছুন)
                    </Button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </SafeModalPortal>

      {/* SKU-CONFIRM PERMANENT DELETE MODAL */}
      <SafeModalPortal
        isOpen={Boolean(approveTarget)}
        onClose={closeApproveModal}
        disableClose={activeActionType === 'approve' && Boolean(activeActionId)}
        fallbackTitle="নিশ্চিতকরণ মোডাল দেখানো যায়নি"
      >
        {approveTarget && approveExpected && approveRisk && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/65 backdrop-blur-sm animate-fadeIn">
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Confirm permanent product deletion"
              className="w-full max-w-md rounded-2xl border border-[var(--color-danger-border)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-2xl p-5 space-y-4 sm-modal-enter"
            >
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base font-bold font-display">
                    স্থায়ীভাবে মুছে ফেলবেন?
                  </h3>
                  <p className="text-xs text-[var(--color-text-muted)] mt-0.5 leading-relaxed">
                    "{approveTarget.name}" ক্যাটালগ থেকে <strong>স্থায়ীভাবে মুছে যাবে</strong>। এই কাজ ফেরানো যাবে না।
                  </p>
                </div>
              </div>

              {(approveRisk.hasStockWarning || checkingRefs || hasApproveRefWarning) && (
                <div className="p-3 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-xs text-[var(--color-danger-text)] space-y-1">
                  {approveRisk.hasStockWarning && (
                    <div className="font-bold tabular-nums">
                      এই পণ্যে এখনও স্টক আছে ({approveRisk.totalStock} পিস)
                    </div>
                  )}
                  {checkingRefs ? (
                    <div className="inline-flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      পুরোনো অর্ডার/ইনভয়েস রেকর্ড যাচাই হচ্ছে...
                    </div>
                  ) : hasApproveRefWarning && approveRefSummary ? (
                    <div className="tabular-nums">
                      সতর্কতা: এই পণ্যটি{' '}
                      {[
                        approveRefSummary.ordersCount > 0
                          ? `${approveRefSummary.ordersCount}টি অর্ডার`
                          : '',
                        approveRefSummary.invoicesCount > 0
                          ? `${approveRefSummary.invoicesCount}টি ইনভয়েস`
                          : '',
                        approveRefSummary.logsCount > 0
                          ? `${approveRefSummary.logsCount}টি স্টক লগ`
                          : '',
                      ]
                        .filter(Boolean)
                        .join(', ')}
                      -এ যুক্ত আছে।
                    </div>
                  ) : null}
                </div>
              )}

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-[var(--color-text-secondary)] block">
                  নিশ্চিত করতে পণ্যের{' '}
                  {approveExpected.mode === 'sku' ? 'SKU' : 'নাম'}{' '}
                  <span className="font-mono font-bold text-[var(--color-text-primary)] select-all">
                    {approveExpected.expected}
                  </span>{' '}
                  টাইপ করুন:
                </label>
                <Input
                  value={approveSkuInput}
                  onChange={(e) => setApproveSkuInput(e.target.value)}
                  placeholder={approveExpected.expected}
                  className="font-mono"
                  autoComplete="off"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={activeActionType === 'approve' && Boolean(activeActionId)}
                  onClick={closeApproveModal}
                >
                  বাতিল
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  disabled={
                    !skuMatched ||
                    checkingRefs ||
                    (activeActionType === 'approve' && Boolean(activeActionId))
                  }
                  isLoading={activeActionType === 'approve' && Boolean(activeActionId)}
                  onClick={() => void handleConfirmApproveDelete()}
                  leftIcon={<Trash2 className="w-3.5 h-3.5" />}
                >
                  অনুমোদন ও স্থায়ীভাবে মুছুন
                </Button>
              </div>
            </div>
          </div>
        )}
      </SafeModalPortal>

      {/* SINGLE REJECT CONFIRM MODAL */}
      <SafeModalPortal
        isOpen={Boolean(rejectTarget)}
        onClose={() => {
          if (activeActionType === 'reject' && activeActionId) return;
          setRejectTarget(null);
        }}
        disableClose={activeActionType === 'reject' && Boolean(activeActionId)}
        fallbackTitle="প্রত্যাখ্যান মোডাল দেখানো যায়নি"
      >
        {rejectTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-sm animate-fadeIn">
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Reject deletion request"
              className="w-full max-w-md rounded-2xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-2xl p-5 space-y-4 sm-modal-enter"
            >
              <div className="space-y-1">
                <h3 className="text-base font-bold font-display">
                  মোছার অনুরোধ প্রত্যাখ্যান করবেন?
                </h3>
                <p className="text-xs text-[var(--color-text-muted)] leading-relaxed">
                  "{rejectTarget.name}" ক্যাটালগে অক্ষত থাকবে এবং অপেক্ষমাণ তালিকা থেকে সরে যাবে।
                </p>
              </div>

              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={activeActionType === 'reject' && Boolean(activeActionId)}
                  onClick={() => setRejectTarget(null)}
                >
                  বাতিল
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  isLoading={activeActionType === 'reject' && Boolean(activeActionId)}
                  disabled={activeActionType === 'reject' && Boolean(activeActionId)}
                  onClick={() => void handleConfirmRejectSingle()}
                  leftIcon={<Check className="w-3.5 h-3.5" />}
                >
                  প্রত্যাখ্যান নিশ্চিত করুন
                </Button>
              </div>
            </div>
          </div>
        )}
      </SafeModalPortal>

      {/* BULK REJECT CONFIRM MODAL */}
      <SafeModalPortal
        isOpen={showBulkRejectModal}
        onClose={() => !bulkRejecting && setShowBulkRejectModal(false)}
        disableClose={bulkRejecting}
        fallbackTitle="বাল্ক প্রত্যাখ্যান মোডাল দেখানো যায়নি"
      >
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-sm animate-fadeIn">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Bulk reject deletion requests"
            className="w-full max-w-md rounded-2xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-2xl p-5 space-y-4 sm-modal-enter"
          >
            <div className="space-y-1">
              <h3 className="text-base font-bold font-display">
                {selectedVisibleIds.length}টি অনুরোধ প্রত্যাখ্যান করবেন?
              </h3>
              <p className="text-xs text-[var(--color-text-muted)] leading-relaxed">
                নির্বাচিত সব পণ্য ক্যাটালগে অক্ষত থাকবে। নিরাপত্তার কারণে বাল্ক-অনুমোদন (মোছা) দেওয়া হয়নি।
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={bulkRejecting}
                onClick={() => setShowBulkRejectModal(false)}
              >
                বাতিল
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                isLoading={bulkRejecting}
                disabled={bulkRejecting}
                onClick={() => void handleConfirmBulkReject()}
              >
                সব প্রত্যাখ্যান করুন
              </Button>
            </div>
          </div>
        </div>
      </SafeModalPortal>

      {/* MOBILE FILTER BOTTOM SHEET */}
      <SafeModalPortal
        isOpen={showMobileFilters}
        onClose={() => setShowMobileFilters(false)}
        fallbackTitle="ফিল্টার দেখানো যায়নি"
      >
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm animate-fadeIn sm:hidden"
          onClick={() => setShowMobileFilters(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="ফিল্টার অপশন"
            onClick={(e) => e.stopPropagation()}
            className="w-full rounded-t-2xl border-t border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] p-5 space-y-4 shadow-2xl"
            style={{ paddingBottom: 'calc(1.25rem + env(safe-area-inset-bottom, 0px))' }}
          >
            <div className="flex items-center justify-between pb-2 border-b border-[var(--color-border-subtle)]">
              <h3 className="text-sm font-bold">ফিল্টার</h3>
              <button
                type="button"
                onClick={() => setShowMobileFilters(false)}
                aria-label="বন্ধ করুন"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--color-text-muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <div className="font-semibold text-[var(--color-text-secondary)] mb-1">অবস্থা</div>
                <div className="px-3 py-2 rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]">
                  অপেক্ষমাণ (বর্তমানে শুধু অপেক্ষমাণ অনুরোধ লোড হয়)
                </div>
              </div>

              <div>
                <label className="font-semibold text-[var(--color-text-secondary)] block mb-1">
                  অনুরোধকারী
                </label>
                <select
                  value={filters.requester}
                  onChange={(e) => setFilters((prev) => ({ ...prev, requester: e.target.value }))}
                  className="w-full h-10 px-3 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] text-xs text-[var(--color-input-text)]"
                >
                  <option value="">সব অনুরোধকারী</option>
                  {filterOptions.requesters.map((req) => (
                    <option key={req} value={req}>
                      {req}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-semibold text-[var(--color-text-secondary)] block mb-1">
                  ব্র্যান্ড
                </label>
                <select
                  value={filters.subBrand}
                  onChange={(e) => setFilters((prev) => ({ ...prev, subBrand: e.target.value }))}
                  className="w-full h-10 px-3 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] text-xs text-[var(--color-input-text)]"
                >
                  <option value="">সব ব্র্যান্ড</option>
                  {filterOptions.subBrands.map((sb) => (
                    <option key={sb} value={sb}>
                      {sb}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  resetFilters();
                  setShowMobileFilters(false);
                }}
              >
                ফিল্টার মুছুন
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => setShowMobileFilters(false)}
              >
                প্রয়োগ করুন
              </Button>
            </div>
          </div>
        </div>
      </SafeModalPortal>
    </div>
  );
};

export default DeletionRequestsPanel;
