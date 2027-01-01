import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowUpDown,
  Barcode as BarcodeIcon,
  Check,
  Clock,
  Eye,
  Filter,
  ImageOff,
  Loader2,
  Package,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type { Product } from '../types';
import {
  ARCHIVE_REFRESH_COOLDOWN_MS,
  ArchiveFilters,
  ArchiveSort,
  BulkRestoreResult,
  DEFAULT_ARCHIVE_FILTERS,
  buildRestoreProductPayload,
  canPermanentlyDeleteArchivedProduct,
  computeArchiveSummary,
  extractArchiveFilterOptions,
  filterAndSortArchivedProducts,
  findActiveKeyCollisions,
  formatArchiveTimestamp,
  formatRestoreErrorBn,
  getArchivePriceDisplays,
  getArchiveRefreshCooldownSec,
  getArchiveShortCategory,
  getArchivedMetadata,
  getArchivedTotalStock,
  getPermanentDeleteExpectedSku,
  hasActiveArchiveFilters,
  isPermanentDeleteSkuMatch,
  runSequentialBulkRestore,
} from '../utils/archiveProducts';
import { imgUrl } from '../utils/imgUrl';
import { normalizeProductImages } from '../utils/productImageUpload';
import {
  formatPriceRange,
  formatVariantLabel,
  getActiveVariants,
  resolveVariantCostPrice,
  resolveVariantSellingPrice,
  resolveVariantSkuFallback,
} from '../utils/productVariants';
import SafeModalPortal from './SafeModalPortal';
import ProductImage from './ProductImage';
import { Button, Input, useToast } from '../design-system';

export interface ArchiveProductsPanelProps {
  /** All loaded products in memory (archived + active for zero-read collision detection) */
  allProducts: Product[];
  loading: boolean;
  error: string | null;
  isSuperAdmin: boolean;
  canViewCost: boolean;
  userRole?: string | null;
  hasMorePage?: boolean;
  pageIndex?: number;
  onPrevPage?: () => void;
  onNextPage?: () => void;
  onRefresh: () => void;
  renderSubBrandBadge: (code?: string | null, withLogo?: boolean) => React.ReactNode;
  checkReferences: (
    product: Product
  ) => Promise<{ ordersCount: number; invoicesCount: number; logsCount: number }>;
  onRestoreUpdate: (productId: string, payload: Pick<Product, 'archived'>) => Promise<void>;
  onPermanentDelete: (product: Product) => Promise<void>;
  onLocalRestoreUpsert: (product: Product) => void;
  onLocalRemove: (product: Product) => void;
}

function formatBDTPlain(val: number): string {
  const num = Number(val) || 0;
  try {
    return `৳${num.toLocaleString('en-BD', { maximumFractionDigits: 0 })}`;
  } catch {
    return `৳${Math.round(num)}`;
  }
}

function ArchiveThumbnail({
  product,
  sizeClass = 'w-14 h-14 sm:w-16 sm:h-16',
}: {
  product: Product;
  sizeClass?: string;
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

  if (!src || failed) {
    return (
      <div
        className={`${sizeClass} rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-muted)] shrink-0`}
        title={src ? 'ছবি লোড হয়নি' : 'ছবি নেই'}
      >
        {src ? <ImageOff className="w-5 h-5 opacity-70" /> : <Package className="w-5 h-5 opacity-70" />}
      </div>
    );
  }

  return (
    <div className={`relative ${sizeClass} shrink-0`}>
      <img
        src={src}
        alt={product.name}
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
        className="w-full h-full rounded-xl object-cover border border-[var(--color-border-subtle)]"
      />
      {images.length > 1 && (
        <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded-md bg-[#0f172b]/85 text-[#f8fafc] text-[10px] font-mono font-bold tabular-nums border border-white/15">
          +{images.length - 1}
        </span>
      )}
    </div>
  );
}

export const ArchiveProductsPanel: React.FC<ArchiveProductsPanelProps> = ({
  allProducts,
  loading,
  error,
  isSuperAdmin,
  canViewCost,
  userRole,
  hasMorePage = false,
  pageIndex = 0,
  onPrevPage,
  onNextPage,
  onRefresh,
  renderSubBrandBadge,
  checkReferences,
  onRestoreUpdate,
  onPermanentDelete,
  onLocalRestoreUpsert,
  onLocalRemove,
}) => {
  const toast = useToast();

  // Client-side filters & sort (strictly over already-loaded archived products)
  const [filters, setFilters] = useState<ArchiveFilters>(DEFAULT_ARCHIVE_FILTERS);
  const [showMobileFilters, setShowMobileFilters] = useState(false);

  // 15-second Refresh cooldown guard
  const [lastRefreshAt, setLastRefreshAt] = useState<number>(0);
  const [cooldownSec, setCooldownSec] = useState<number>(0);

  // Selection for safe bulk restore (NO bulk delete)
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [bulkRestoreModalOpen, setBulkRestoreModalOpen] = useState(false);
  const [bulkRestoring, setBulkRestoring] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{
    done: number;
    total: number;
    name: string;
  } | null>(null);
  const [bulkResult, setBulkResult] = useState<BulkRestoreResult | null>(null);

  // Exit animation tracking before removing restored/deleted card
  const [exitingIds, setExitingIds] = useState<Record<string, boolean>>({});

  // Detail modal, single restore confirm modal, single permanent delete SKU modal
  const [detailProduct, setDetailProduct] = useState<Product | null>(null);
  const [detailImageIdx, setDetailImageIdx] = useState(0);
  const [restoreTarget, setRestoreTarget] = useState<Product | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);
  const [deleteSkuInput, setDeleteSkuInput] = useState('');
  const [deleteRefSummary, setDeleteRefSummary] = useState<{
    ordersCount: number;
    invoicesCount: number;
    logsCount: number;
  } | null>(null);
  const [checkingRefs, setCheckingRefs] = useState(false);

  // Double-click guards (useRef + loading state)
  const actionInFlightRef = useRef<boolean>(false);
  const [activeActionId, setActiveActionId] = useState<string | null>(null);
  const [activeActionType, setActiveActionType] = useState<'restore' | 'delete' | null>(null);

  const canDeletePerm = canPermanentlyDeleteArchivedProduct(userRole || (isSuperAdmin ? 'superadmin' : undefined));

  // Cooldown countdown ticker
  useEffect(() => {
    if (!lastRefreshAt) {
      setCooldownSec(0);
      return;
    }
    const update = () => {
      setCooldownSec(getArchiveRefreshCooldownSec(lastRefreshAt, Date.now(), ARCHIVE_REFRESH_COOLDOWN_MS));
    };
    update();
    const timer = window.setInterval(update, 500);
    return () => window.clearInterval(timer);
  }, [lastRefreshAt]);

  const allArchivedProducts = useMemo(
    () => allProducts.filter((p) => Boolean(p.archived)),
    [allProducts]
  );

  const summaryStats = useMemo(
    () => computeArchiveSummary(allArchivedProducts),
    [allArchivedProducts]
  );

  const filterOptions = useMemo(
    () => extractArchiveFilterOptions(allArchivedProducts),
    [allArchivedProducts]
  );

  const filteredArchived = useMemo(
    () => filterAndSortArchivedProducts(allArchivedProducts, filters),
    [allArchivedProducts, filters]
  );

  // Precompute zero-read SKU/barcode collisions against loaded active products
  const collisionByProductId = useMemo(() => {
    const map = new Map<string, ReturnType<typeof findActiveKeyCollisions>>();
    for (const p of allArchivedProducts) {
      map.set(p.id, findActiveKeyCollisions(p, allProducts));
    }
    return map;
  }, [allArchivedProducts, allProducts]);

  // Prune stale selections when rows leave list
  useEffect(() => {
    const validIds = new Set(allArchivedProducts.map((p) => p.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next: Record<string, boolean> = {};
      Object.entries(prev).forEach(([id, checked]) => {
        if (checked && validIds.has(id)) next[id] = true;
        else if (checked) changed = true;
      });
      return changed ? next : prev;
    });
  }, [allArchivedProducts]);

  // Restorable items exclude products blocked by `deletionStatus === 'pending_approval'`
  const selectableVisibleProducts = useMemo(
    () => filteredArchived.filter((p) => p.deletionStatus !== 'pending_approval'),
    [filteredArchived]
  );
  const selectedVisibleProducts = useMemo(
    () => selectableVisibleProducts.filter((p) => selectedIds[p.id]),
    [selectableVisibleProducts, selectedIds]
  );
  const allSelectableChecked =
    selectableVisibleProducts.length > 0 &&
    selectedVisibleProducts.length === selectableVisibleProducts.length;

  const isFiltered = hasActiveArchiveFilters(filters);
  const activeFilterCount =
    (filters.subBrand ? 1 : 0) +
    (filters.category ? 1 : 0) +
    (filters.sort !== 'newest' ? 1 : 0);

  const handleRefreshClick = () => {
    if (loading || cooldownSec > 0) return;
    setLastRefreshAt(Date.now());
    onRefresh();
  };

  const resetFilters = () => {
    setFilters(DEFAULT_ARCHIVE_FILTERS);
  };

  const toggleSelectAllVisible = () => {
    if (allSelectableChecked) {
      setSelectedIds({});
    } else {
      const next: Record<string, boolean> = {};
      selectableVisibleProducts.forEach((p) => {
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

  const openDetailModal = (product: Product) => {
    setDetailProduct(product);
    setDetailImageIdx(0);
  };

  const openPermanentDeleteModal = (product: Product) => {
    if (!canDeletePerm || actionInFlightRef.current) return;
    setDeleteTarget(product);
    setDeleteSkuInput('');
    setDeleteRefSummary(null);
    setCheckingRefs(true);
    void checkReferences(product)
      .then((res) => setDeleteRefSummary(res))
      .catch(() => setDeleteRefSummary(null))
      .finally(() => setCheckingRefs(false));
  };

  const closePermanentDeleteModal = () => {
    if (activeActionType === 'delete' && actionInFlightRef.current) return;
    setDeleteTarget(null);
    setDeleteSkuInput('');
    setDeleteRefSummary(null);
    setCheckingRefs(false);
  };

  const handleConfirmSingleRestore = async () => {
    if (!restoreTarget || !isSuperAdmin) return;
    if (restoreTarget.deletionStatus === 'pending_approval') return;
    if (actionInFlightRef.current) return;

    actionInFlightRef.current = true;
    const target = restoreTarget;
    setActiveActionId(target.id);
    setActiveActionType('restore');
    try {
      const payload = buildRestoreProductPayload();
      await onRestoreUpdate(target.id, payload);
      setRestoreTarget(null);
      setDetailProduct((prev) => (prev?.id === target.id ? null : prev));
      setSelectedIds((prev) => {
        const next = { ...prev };
        delete next[target.id];
        return next;
      });
      animateRemoveThen([target.id], () => {
        onLocalRestoreUpsert(target);
      });
      toast.success(`"${target.name}" সক্রিয় ক্যাটালগে ফিরে এসেছে।`);
    } catch (err: unknown) {
      toast.error(formatRestoreErrorBn(err));
    } finally {
      actionInFlightRef.current = false;
      setActiveActionId(null);
      setActiveActionType(null);
    }
  };

  const handleConfirmPermanentDelete = async () => {
    if (!deleteTarget || !canDeletePerm) return;
    if (actionInFlightRef.current) return;
    if (!isPermanentDeleteSkuMatch(deleteTarget, deleteSkuInput)) return;

    actionInFlightRef.current = true;
    const target = deleteTarget;
    setActiveActionId(target.id);
    setActiveActionType('delete');
    try {
      await onPermanentDelete(target);
      setDeleteTarget(null);
      setDetailProduct((prev) => (prev?.id === target.id ? null : prev));
      setDeleteSkuInput('');
      animateRemoveThen([target.id], () => {
        onLocalRemove(target);
      });
      toast.success(`"${target.name}" স্থায়ীভাবে মুছে ফেলা হয়েছে।`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err || '');
      toast.error(msg || 'পণ্যটি স্থায়ীভাবে মোছা যায়নি।');
    } finally {
      actionInFlightRef.current = false;
      setActiveActionId(null);
      setActiveActionType(null);
    }
  };

  const openBulkRestoreModal = () => {
    if (!isSuperAdmin || selectedVisibleProducts.length === 0) return;
    setBulkResult(null);
    setBulkProgress(null);
    setBulkRestoreModalOpen(true);
  };

  const closeBulkRestoreModal = () => {
    if (bulkRestoring) return;
    setBulkRestoreModalOpen(false);
    setBulkProgress(null);
    setBulkResult(null);
  };

  const handleExecuteBulkRestore = async () => {
    if (!isSuperAdmin || selectedVisibleProducts.length === 0) return;
    if (actionInFlightRef.current) return;

    actionInFlightRef.current = true;
    setBulkRestoring(true);
    setBulkResult(null);
    const items = [...selectedVisibleProducts];
    const restoredMap = new Map<string, Product>();
    items.forEach((p) => restoredMap.set(p.id, p));

    try {
      const payload = buildRestoreProductPayload();
      const result = await runSequentialBulkRestore<Product>(
        items,
        async (item) => {
          await onRestoreUpdate(item.id, payload);
        },
        (done, total, current) => {
          setBulkProgress({ done, total, name: current.name || current.sku || '' });
        }
      );

      setBulkResult(result);

      if (result.succeededIds.length > 0) {
        // Keep failed items selected for retry; remove succeeded items with exit animation
        setSelectedIds((prev) => {
          const next = { ...prev };
          result.succeededIds.forEach((id) => {
            delete next[id];
          });
          return next;
        });
        animateRemoveThen(result.succeededIds, () => {
          result.succeededIds.forEach((id) => {
            const item = restoredMap.get(id);
            if (item) onLocalRestoreUpsert(item);
          });
        });
      }

      if (result.failedItems.length === 0) {
        toast.success(`${result.succeededIds.length}টি পণ্য সক্রিয় ক্যাটালগে ফিরে এসেছে।`);
      } else {
        toast.error(
          `${result.succeededIds.length}টি ফিরেছে, ${result.failedItems.length}টি ব্যর্থ হয়েছে। ব্যর্থগুলো তালিকায় রয়েছে।`
        );
      }
    } finally {
      actionInFlightRef.current = false;
      setBulkRestoring(false);
    }
  };

  const deleteExpected = deleteTarget ? getPermanentDeleteExpectedSku(deleteTarget) : null;
  const deleteSkuMatched = deleteTarget
    ? isPermanentDeleteSkuMatch(deleteTarget, deleteSkuInput)
    : false;
  const deleteHasRefWarning = Boolean(
    deleteRefSummary &&
      (deleteRefSummary.ordersCount > 0 ||
        deleteRefSummary.invoicesCount > 0 ||
        deleteRefSummary.logsCount > 0)
  );
  const deleteStockCount = deleteTarget ? getArchivedTotalStock(deleteTarget) : 0;

  return (
    <div className="w-full space-y-4 overflow-x-clip">
      {/* HEADER + TOOLBAR */}
      <div className="glass-surface rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-lg sm:text-xl font-bold font-display text-[var(--color-text-primary)] tracking-tight">
                Archive
              </h2>
              <span className="text-xs font-mono font-semibold tabular-nums text-[#93741e] dark:text-[#e2c255]">
                {summaryStats.totalArchived}{hasMorePage ? '+' : ''}টি পণ্য
              </span>
              {summaryStats.hasValuationData && (
                <>
                  <span aria-hidden="true" className="text-xs text-[var(--color-text-muted)]">·</span>
                  <span className="text-xs font-mono tabular-nums text-[var(--color-text-secondary)]">
                    স্টক মূল্য:{' '}
                    <strong className="text-[var(--color-text-primary)]">
                      {formatBDTPlain(
                        canViewCost ? summaryStats.totalCostValue : summaryStats.totalSellingValue
                      )}
                    </strong>{' '}
                    ({summaryStats.totalUnits} পিস)
                  </span>
                </>
              )}
            </div>
            <p className="text-xs sm:text-sm text-[var(--color-text-secondary)]">
              সরিয়ে রাখা পণ্য — সক্রিয় ক্যাটালগে দেখা যায় না, চাইলে ফিরিয়ে আনা যায়
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0 self-start">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleRefreshClick}
              disabled={loading || cooldownSec > 0}
              leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin motion-reduce:animate-none' : ''}`} />}
              title={
                cooldownSec > 0
                  ? `${cooldownSec} সেকেন্ড পর আবার রিফ্রেশ করা যাবে`
                  : 'আর্কাইভ তালিকা রিফ্রেশ করুন'
              }
            >
              {cooldownSec > 0 ? `Refresh (${cooldownSec}s)` : 'Refresh'}
            </Button>
          </div>
        </div>

        {/* Client-side Search & Filter Toolbar */}
        <div className="pt-3 border-t border-[var(--color-border-subtle)] flex flex-col sm:flex-row sm:items-center gap-2.5">
          <div className="relative flex-1 min-w-0">
            <Input
              value={filters.search}
              onChange={(e) => setFilters((prev) => ({ ...prev, search: e.target.value }))}
              placeholder="নাম, SKU, ব্র্যান্ড বা ক্যাটেগরি দিয়ে খুঁজুন..."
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
          <div className="hidden sm:flex flex-wrap items-center gap-2 shrink-0">
            <select
              value={filters.subBrand}
              onChange={(e) => setFilters((prev) => ({ ...prev, subBrand: e.target.value }))}
              aria-label="সাব-ব্র্যান্ড ফিল্টার"
              className="h-8.5 px-2.5 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] text-xs font-medium text-[var(--color-input-text)] outline-none focus:border-[#d4af37]"
            >
              <option value="">সব সাব-ব্র্যান্ড</option>
              {filterOptions.subBrands.map((sb) => (
                <option key={sb} value={sb}>
                  {sb}
                </option>
              ))}
            </select>

            <select
              value={filters.category}
              onChange={(e) => setFilters((prev) => ({ ...prev, category: e.target.value }))}
              aria-label="ক্যাটেগরি ফিল্টার"
              className="h-8.5 px-2.5 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] text-xs font-medium text-[var(--color-input-text)] outline-none focus:border-[#d4af37] max-w-[170px]"
            >
              <option value="">সব ক্যাটেগরি</option>
              {filterOptions.categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            <select
              value={filters.sort}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  sort: e.target.value as ArchiveSort,
                }))
              }
              aria-label="সাজানোর ক্রম"
              className="h-8.5 px-2.5 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] text-xs font-medium text-[var(--color-input-text)] outline-none focus:border-[#d4af37]"
            >
              <option value="newest">নতুন আর্কাইভ আগে</option>
              <option value="oldest">পুরনো আগে</option>
              <option value="name_asc">নাম অনুযায়ী</option>
            </select>

            {isFiltered && (
              <button
                type="button"
                onClick={resetFilters}
                className="text-xs font-semibold text-[#93741e] dark:text-[#e2c255] hover:underline whitespace-nowrap cursor-pointer px-1"
              >
                ফিল্টার মুছুন
              </button>
            )}
          </div>

          {/* Mobile Compact Filter & Sort Row */}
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
                  sort:
                    prev.sort === 'newest'
                      ? 'oldest'
                      : prev.sort === 'oldest'
                      ? 'name_asc'
                      : 'newest',
                }))
              }
              leftIcon={<ArrowUpDown className="w-3.5 h-3.5" />}
              className="whitespace-nowrap shrink-0"
            >
              {filters.sort === 'newest'
                ? 'নতুন আগে'
                : filters.sort === 'oldest'
                ? 'পুরনো আগে'
                : 'নাম অনুযায়ী'}
            </Button>
          </div>
        </div>
      </div>

      {/* SELECT ALL BAR (Safe bulk restore only) */}
      {isSuperAdmin && selectableVisibleProducts.length > 0 && !loading && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)]">
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--color-text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={allSelectableChecked}
              onChange={toggleSelectAllVisible}
              className="w-4 h-4 rounded border-[var(--color-border-primary)] accent-[#d4af37]"
            />
            <span>
              {selectedVisibleProducts.length > 0
                ? `${selectedVisibleProducts.length}টি বাছা হয়েছে`
                : `সব বাছো (${selectableVisibleProducts.length})`}
            </span>
          </label>
          <span className="text-[11px] text-[var(--color-text-muted)] tabular-nums">
            দেখানো হচ্ছে {filteredArchived.length} / {allArchivedProducts.length}
          </span>
        </div>
      )}

      {/* ERROR STATE */}
      {error && !loading && (
        <div className="glass-surface rounded-2xl p-6 text-center space-y-3 border border-[var(--color-danger-border)]">
          <div className="w-11 h-11 rounded-xl bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] flex items-center justify-center mx-auto">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-[var(--color-text-primary)]">
              আর্কাইভ তালিকা লোড করা যায়নি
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
            {cooldownSec > 0 ? `আবার চেষ্টা (${cooldownSec}s)` : 'আবার চেষ্টা'}
          </Button>
        </div>
      )}

      {/* SKELETON LOADING STATE */}
      {loading && allArchivedProducts.length === 0 && (
        <div className="space-y-3" aria-busy="true" aria-label="আর্কাইভ লোড হচ্ছে">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="glass-surface rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center gap-3.5"
            >
              <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl sm-skeleton shrink-0" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-52 max-w-full rounded sm-skeleton" />
                <div className="h-3 w-72 max-w-full rounded sm-skeleton" />
                <div className="h-3 w-40 rounded sm-skeleton" />
              </div>
              <div className="h-8 w-36 rounded-lg sm-skeleton shrink-0 self-end sm:self-center" />
            </div>
          ))}
        </div>
      )}

      {/* EMPTY STATE */}
      {!loading && !error && allArchivedProducts.length === 0 && (
        <div className="glass-surface rounded-2xl p-8 sm:p-10 text-center space-y-2.5">
          <div className="w-12 h-12 rounded-2xl bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] text-[#93741e] dark:text-[#e2c255] flex items-center justify-center mx-auto">
            <Archive className="w-5 h-5" />
          </div>
          <h3 className="text-base font-bold text-[var(--color-text-primary)]">
            কোনো আর্কাইভ করা পণ্য নেই
          </h3>
          <p className="text-xs sm:text-sm text-[var(--color-text-muted)] max-w-md mx-auto">
            Products &amp; Stock থেকে কোনো পণ্য সরালে এখানে জমা হবে
          </p>
        </div>
      )}

      {/* FILTER EMPTY STATE */}
      {!loading && !error && allArchivedProducts.length > 0 && filteredArchived.length === 0 && (
        <div className="glass-surface rounded-2xl p-8 text-center space-y-3">
          <div className="w-11 h-11 rounded-xl bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] flex items-center justify-center mx-auto">
            <Search className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-[var(--color-text-primary)]">
              কিছু পাওয়া যায়নি
            </h3>
            <p className="text-xs text-[var(--color-text-muted)] mt-1">
              বর্তমান সার্চ বা ফিল্টারের সাথে কোনো আর্কাইভ করা পণ্য মিলছে না।
            </p>
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={resetFilters}>
            ফিল্টার মুছুন
          </Button>
        </div>
      )}

      {/* ARCHIVED PRODUCT CARD ROWS */}
      {!error && filteredArchived.length > 0 && (
        <div className="space-y-2.5">
          {filteredArchived.map((product) => {
            const prices = getArchivePriceDisplays(product);
            const totalStock = getArchivedTotalStock(product);
            const cat = getArchiveShortCategory(product);
            const archiveMeta = getArchivedMetadata(product);
            const collision = collisionByProductId.get(product.id);
            const hasCollision = Boolean(collision?.hasCollision);
            const isPendingDeletion = product.deletionStatus === 'pending_approval';
            const isSelected = Boolean(selectedIds[product.id]);
            const isExiting = Boolean(exitingIds[product.id]);
            const isBusy = activeActionId === product.id || bulkRestoring;

            return (
              <article
                key={product.id}
                onClick={() => openDetailModal(product)}
                className={`glass-surface rounded-2xl p-4 cursor-pointer transition-all duration-200 motion-reduce:transition-none ${
                  isExiting
                    ? 'opacity-0 scale-[0.98] pointer-events-none'
                    : 'opacity-100 scale-100'
                } ${
                  isSelected
                    ? 'border-[#d4af37]/70 ring-1 ring-[#d4af37]/30'
                    : hasCollision
                    ? 'border-[var(--color-danger-border)]'
                    : 'hover:border-[#d4af37]/45'
                }`}
              >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
                  {/* Left: Checkbox + Thumbnail + Core Info */}
                  <div className="flex items-start gap-3 flex-1 min-w-0">
                    {isSuperAdmin && (
                      <div
                        className="pt-1 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          disabled={isPendingDeletion}
                          checked={isSelected}
                          onChange={() => toggleSelectOne(product.id)}
                          aria-label={`Select ${product.name}`}
                          className="w-4 h-4 rounded border-[var(--color-border-primary)] accent-[#d4af37] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                        />
                      </div>
                    )}

                    <ArchiveThumbnail product={product} />

                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3
                          className="text-sm sm:text-[15px] font-bold text-[var(--color-text-primary)] leading-snug line-clamp-2 break-words"
                          title={product.name}
                        >
                          {product.name}
                        </h3>
                        <span className="px-2 py-0.5 rounded-md border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] text-[10px] font-semibold text-[var(--color-text-secondary)] shrink-0">
                          Archived
                        </span>
                        {isPendingDeletion && (
                          <span className="px-2 py-0.5 rounded-md border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[10px] font-semibold text-[var(--color-danger-text)] shrink-0">
                            Deletion Pending
                          </span>
                        )}
                      </div>

                      {/* Clean unboxed metadata row */}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--color-text-secondary)]">
                        <span className="font-mono font-semibold text-[var(--color-text-primary)]">
                          {product.sku || '—'}
                        </span>
                        <span aria-hidden="true" className="text-[var(--color-text-muted)]">·</span>
                        {renderSubBrandBadge(product.subBrand)}
                        <span aria-hidden="true" className="text-[var(--color-text-muted)]">·</span>
                        <span className="truncate max-w-[190px]" title={cat.full}>
                          {cat.short}
                        </span>
                        <span aria-hidden="true" className="text-[var(--color-text-muted)]">·</span>
                        <span className="truncate max-w-[140px]">
                          {product.brand || 'Generic'}
                        </span>
                      </div>

                      {/* Price & Stock Numbers */}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--color-text-muted)]">
                        {canViewCost && (
                          <span className="font-mono tabular-nums">
                            ক্রয়: <strong className="text-[var(--color-text-primary)]">{formatPriceRange(prices.costRange)}</strong>
                          </span>
                        )}
                        <span className="font-mono tabular-nums">
                          বিক্রয়: <strong className="text-[var(--color-text-primary)]">{formatPriceRange(prices.sellRange)}</strong>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          স্টক: <strong className="text-[var(--color-text-primary)]">{totalStock} পিস</strong> ({prices.activeVariantCount} ভ্যারিয়েন্ট)
                        </span>
                      </div>

                      {/* Optional Archived At / By metadata (strictly hidden when absent) */}
                      {(archiveMeta.archivedAt || archiveMeta.archivedBy) && (
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[var(--color-text-muted)]">
                          {archiveMeta.archivedAt && (
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              <Clock className="w-3 h-3 shrink-0" />
                              আর্কাইভ করা হয়েছে: {formatArchiveTimestamp(archiveMeta.archivedAt)}
                            </span>
                          )}
                          {archiveMeta.archivedBy && (
                            <span className="inline-flex items-center gap-1">
                              <User className="w-3 h-3 shrink-0" />
                              {archiveMeta.archivedBy}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Zero-read In-Memory Restore Collision Warning */}
                      {hasCollision && (
                        <div className="inline-flex items-start gap-1.5 rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--color-danger-text)]">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>
                            এই SKU/বারকোড এখন অন্য পণ্যে ব্যবহৃত — ফেরালে সংঘর্ষ হতে পারে
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Right / Bottom Actions */}
                  <div
                    className={`grid ${
                      isSuperAdmin
                        ? canDeletePerm
                          ? 'grid-cols-2 sm:flex'
                          : 'grid-cols-2 sm:flex'
                        : 'grid-cols-1 sm:flex'
                    } sm:flex-wrap items-center gap-2 shrink-0 pt-2 lg:pt-0 border-t lg:border-t-0 border-[var(--color-border-subtle)]`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => openDetailModal(product)}
                      leftIcon={<Eye className="w-3.5 h-3.5" />}
                    >
                      বিস্তারিত
                    </Button>

                    {isSuperAdmin && (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={isBusy || isPendingDeletion}
                        isLoading={activeActionId === product.id && activeActionType === 'restore'}
                        onClick={() => setRestoreTarget(product)}
                        leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
                        title={
                          isPendingDeletion
                            ? 'Deletion Pending অবস্থায় পণ্য ফেরানো যাবে না'
                            : 'সক্রিয় ক্যাটালগে ফিরিয়ে আনুন'
                        }
                      >
                        ফিরিয়ে আনুন
                      </Button>
                    )}

                    {canDeletePerm && (
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        disabled={isBusy}
                        isLoading={activeActionId === product.id && activeActionType === 'delete'}
                        onClick={() => openPermanentDeleteModal(product)}
                        leftIcon={<Trash2 className="w-3.5 h-3.5" />}
                        className="col-span-2 sm:col-span-1"
                        title="স্থায়ীভাবে মুছুন (শুধু Super Admin)"
                      >
                        স্থায়ীভাবে মুছুন
                      </Button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* OPTIONAL CURSOR PAGINATION FOOTER (zero extra reads unless user clicks Next) */}
      {(pageIndex > 0 || hasMorePage) && (
        <div className="glass-surface rounded-2xl px-4 py-3 flex items-center justify-between gap-2 text-xs">
          <span className="text-[var(--color-text-muted)] tabular-nums">
            পৃষ্ঠা {pageIndex + 1} · {filteredArchived.length}টি পণ্য
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={loading || pageIndex <= 0 || !onPrevPage}
              onClick={onPrevPage}
            >
              আগের পৃষ্ঠা
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={loading || !hasMorePage || !onNextPage}
              onClick={onNextPage}
            >
              পরের পৃষ্ঠা
            </Button>
          </div>
        </div>
      )}

      {/* STICKY BULK RESTORE BAR (Safe Restore Only — NO bulk permanent delete) */}
      {isSuperAdmin && selectedVisibleProducts.length > 0 && (
        <div className="sticky bottom-3 z-20 mx-auto w-full rounded-2xl border border-[#d4af37]/50 bg-[#0f172b]/95 text-[#f8fafc] backdrop-blur-md shadow-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-xs sm:text-sm font-semibold">
            <span className="font-mono font-bold tabular-nums text-[#d4af37]">
              {selectedVisibleProducts.length} বাছা
            </span>
            <button
              type="button"
              onClick={() => setSelectedIds({})}
              className="text-xs text-slate-300 hover:text-white underline cursor-pointer"
            >
              বাতিল
            </button>
          </div>

          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={bulkRestoring}
            onClick={openBulkRestoreModal}
            leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
          >
            ফিরিয়ে আনুন ({selectedVisibleProducts.length})
          </Button>
        </div>
      )}

      {/* CENTERED DETAIL MODAL */}
      <SafeModalPortal
        isOpen={Boolean(detailProduct)}
        onClose={() => setDetailProduct(null)}
        fallbackTitle="পণ্যের বিস্তারিত দেখানো যায়নি"
      >
        {detailProduct && (() => {
          const images = normalizeProductImages(detailProduct);
          const curImg = images[detailImageIdx] || images[0];
          const variants = getActiveVariants(detailProduct);
          const totalStock = getArchivedTotalStock(detailProduct);
          const prices = getArchivePriceDisplays(detailProduct);
          const archiveMeta = getArchivedMetadata(detailProduct);
          const collision = collisionByProductId.get(detailProduct.id);
          const cat = getArchiveShortCategory(detailProduct);
          const isPendingDeletion = detailProduct.deletionStatus === 'pending_approval';

          return (
            <div
              data-confirm-dialog="true"
              className="fixed inset-0 z-[85] flex items-center justify-center p-3 sm:p-5 bg-black/65 backdrop-blur-sm animate-fadeIn"
              onClick={() => setDetailProduct(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label={`${detailProduct.name} বিস্তারিত`}
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border border-[var(--glass-border)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-2xl overflow-hidden"
              >
                {/* Header */}
                <div className="px-5 py-4 border-b border-[var(--color-border-primary)] flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {renderSubBrandBadge(detailProduct.subBrand)}
                      <span className="text-xs font-mono text-[var(--color-text-muted)]">
                        {detailProduct.sku || '—'}
                      </span>
                      <span className="px-2 py-0.5 rounded-md border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] text-[10px] font-semibold">
                        Archived
                      </span>
                    </div>
                    <h3 className="text-base sm:text-lg font-bold mt-1 break-words">
                      {detailProduct.name}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDetailProduct(null)}
                    aria-label="বন্ধ করুন"
                    className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer shrink-0"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                {/* Body */}
                <div className="p-5 overflow-y-auto space-y-4 flex-1">
                  {collision?.hasCollision && (
                    <div className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3 text-xs text-[var(--color-danger-text)] flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold">
                          এই SKU/বারকোড এখন অন্য পণ্যে ব্যবহৃত — ফেরালে সংঘর্ষ হতে পারে
                        </p>
                        {collision.conflictingProducts.length > 0 && (
                          <p className="mt-1 opacity-90">
                            মিল পাওয়া সক্রিয় পণ্য:{' '}
                            {collision.conflictingProducts
                              .map((c) => `${c.name} (${c.sku})`)
                              .join(', ')}
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Gallery + Summary */}
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
                    <div className="sm:col-span-5 space-y-2">
                      <div className="aspect-square w-full rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] overflow-hidden flex items-center justify-center">
                        <ProductImage
                          src={curImg}
                          alt={detailProduct.name}
                          preset="preview"
                          loading="eager"
                          wrapperClassName="relative w-full h-full"
                          imgClassName="w-full h-full object-contain"
                        />
                      </div>
                      {images.length > 1 && (
                        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                          {images.map((im, i) => (
                            <button
                              key={`${im}-${i}`}
                              type="button"
                              onClick={() => setDetailImageIdx(i)}
                              className={`w-11 h-11 rounded-lg overflow-hidden border-2 shrink-0 cursor-pointer ${
                                i === detailImageIdx
                                  ? 'border-[#d4af37]'
                                  : 'border-transparent opacity-65 hover:opacity-100'
                              }`}
                            >
                              <ProductImage
                                src={im}
                                alt={`Thumb ${i + 1}`}
                                preset="thumb"
                                wrapperClassName="relative w-full h-full"
                                imgClassName="w-full h-full object-cover"
                                showInitialsFallback={false}
                              />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="sm:col-span-7 space-y-3 text-xs">
                      <div className="grid grid-cols-2 gap-2.5">
                        {canViewCost && (
                          <div className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] p-3">
                            <span className="text-[11px] text-[var(--color-text-muted)] block">
                              ক্রয়মূল্য
                            </span>
                            <span className="text-sm font-mono font-bold tabular-nums mt-0.5 block">
                              {formatPriceRange(prices.costRange)}
                            </span>
                          </div>
                        )}
                        <div className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] p-3">
                          <span className="text-[11px] text-[var(--color-text-muted)] block">
                            বিক্রয়মূল্য
                          </span>
                          <span className="text-sm font-mono font-bold tabular-nums text-[#93741e] dark:text-[#e2c255] mt-0.5 block">
                            {formatPriceRange(prices.sellRange)}
                          </span>
                        </div>
                        <div className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] p-3">
                          <span className="text-[11px] text-[var(--color-text-muted)] block">
                            বাকি স্টক
                          </span>
                          <span className="text-sm font-mono font-bold tabular-nums mt-0.5 block">
                            {totalStock} পিস
                          </span>
                        </div>
                        <div className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] p-3">
                          <span className="text-[11px] text-[var(--color-text-muted)] block">
                            বারকোড
                          </span>
                          <span className="text-xs font-mono font-semibold inline-flex items-center gap-1 mt-0.5 break-all">
                            <BarcodeIcon className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-muted)]" />
                            {detailProduct.barcodeValue || '—'}
                          </span>
                        </div>
                      </div>

                      <div className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] p-3 space-y-1">
                        <p>
                          <span className="text-[var(--color-text-muted)]">ক্যাটেগরি:</span>{' '}
                          <strong className="text-[var(--color-text-primary)]">{cat.full}</strong>
                        </p>
                        <p>
                          <span className="text-[var(--color-text-muted)]">ব্র্যান্ড:</span>{' '}
                          <strong className="text-[var(--color-text-primary)]">{detailProduct.brand || 'Generic'}</strong>
                        </p>
                        {(archiveMeta.archivedAt || archiveMeta.archivedBy) && (
                          <p>
                            <span className="text-[var(--color-text-muted)]">আর্কাইভ তথ্য:</span>{' '}
                            <strong className="text-[var(--color-text-primary)]">
                              {archiveMeta.archivedAt ? formatArchiveTimestamp(archiveMeta.archivedAt) : ''}
                              {archiveMeta.archivedAt && archiveMeta.archivedBy ? ' · ' : ''}
                              {archiveMeta.archivedBy || ''}
                            </strong>
                          </p>
                        )}
                      </div>

                      {detailProduct.description && (
                        <div className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] p-3">
                          <span className="text-[11px] font-semibold text-[var(--color-text-muted)] block mb-1">
                            বিবরণ
                          </span>
                          <p className="text-xs text-[var(--color-text-secondary)] whitespace-pre-wrap leading-relaxed">
                            {detailProduct.description}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Variants List */}
                  <div className="space-y-1.5">
                    <h4 className="text-xs font-bold text-[var(--color-text-secondary)]">
                      ভ্যারিয়েন্ট ও স্টক ({variants.length}টি)
                    </h4>
                    {variants.length === 0 ? (
                      <p className="text-xs text-[var(--color-text-muted)] p-3 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)]">
                        কোনো সক্রিয় ভ্যারিয়েন্ট নেই।
                      </p>
                    ) : (
                      <div className="divide-y divide-[var(--color-border-subtle)] rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)]">
                        {variants.map((v, idx) => (
                          <div
                            key={v.id || idx}
                            className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="font-semibold text-[var(--color-text-primary)]">
                                {formatVariantLabel(v)}
                              </p>
                              <p className="font-mono text-[11px] text-[var(--color-text-muted)]">
                                {v.variantSku || resolveVariantSkuFallback(detailProduct.sku, idx)}
                                {v.barcodeValue ? ` · BC: ${v.barcodeValue}` : ''}
                              </p>
                            </div>
                            <div className="flex items-center gap-3 font-mono tabular-nums shrink-0">
                              {canViewCost && (
                                <span className="text-[11px] text-[var(--color-text-muted)]">
                                  ক্রয় ৳{resolveVariantCostPrice(detailProduct, v)}
                                </span>
                              )}
                              <span className="font-bold text-[var(--color-text-primary)]">
                                ৳{resolveVariantSellingPrice(detailProduct, v)}
                              </span>
                              <span className="px-2 py-0.5 rounded bg-[var(--color-surface-card)] border border-[var(--color-border-subtle)] font-bold">
                                {Number(v.stock) || 0} পিস
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Footer Actions */}
                <div className="px-5 py-3.5 border-t border-[var(--color-border-primary)] flex flex-wrap items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setDetailProduct(null)}
                  >
                    বন্ধ করুন
                  </Button>
                  {canDeletePerm && (
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      onClick={() => openPermanentDeleteModal(detailProduct)}
                      leftIcon={<Trash2 className="w-3.5 h-3.5" />}
                    >
                      স্থায়ীভাবে মুছুন
                    </Button>
                  )}
                  {isSuperAdmin && (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={isPendingDeletion}
                      onClick={() => setRestoreTarget(detailProduct)}
                      leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
                    >
                      ফিরিয়ে আনুন
                    </Button>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
      </SafeModalPortal>

      {/* SINGLE RESTORE CONFIRMATION MODAL */}
      <SafeModalPortal
        isOpen={Boolean(restoreTarget)}
        onClose={() => {
          if (activeActionType === 'restore' && activeActionId) return;
          setRestoreTarget(null);
        }}
        disableClose={activeActionType === 'restore' && Boolean(activeActionId)}
        fallbackTitle="ফিরিয়ে আনার মোডাল দেখানো যায়নি"
      >
        {restoreTarget && (() => {
          const collision = collisionByProductId.get(restoreTarget.id);
          const isRestoringThis = activeActionType === 'restore' && activeActionId === restoreTarget.id;

          return (
            <div
              data-confirm-dialog="true"
              className="fixed inset-0 z-[95] flex items-center justify-center p-3 sm:p-4 bg-black/65 backdrop-blur-sm animate-fadeIn"
              onClick={() => !isRestoringThis && setRestoreTarget(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label="পণ্য ফিরিয়ে আনা নিশ্চিত করুন"
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-md rounded-2xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-2xl p-5 space-y-4 sm-modal-enter"
              >
                <div className="space-y-1">
                  <h3 className="text-base font-bold font-display">
                    পণ্যটি সক্রিয় ক্যাটালগে ফিরিয়ে আনবেন?
                  </h3>
                  <p className="text-xs text-[var(--color-text-secondary)] leading-relaxed">
                    <strong>&ldquo;{restoreTarget.name}&rdquo;</strong> (SKU:{' '}
                    <span className="font-mono font-semibold">{restoreTarget.sku || '—'}</span>) সক্রিয় ক্যাটালগে ফিরবে এবং স্টাফ/অ্যাডমিনদের কাছে দৃশ্যমান হবে।
                  </p>
                </div>

                {collision?.hasCollision && (
                  <div className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3 text-xs text-[var(--color-danger-text)] flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      এই SKU/বারকোড এখন অন্য পণ্যে ব্যবহৃত — ফেরালে সংঘর্ষ হতে পারে
                    </span>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={isRestoringThis}
                    onClick={() => setRestoreTarget(null)}
                  >
                    বাতিল
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    isLoading={isRestoringThis}
                    disabled={isRestoringThis}
                    onClick={() => void handleConfirmSingleRestore()}
                    leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
                  >
                    হ্যাঁ, ফিরিয়ে আনুন
                  </Button>
                </div>
              </div>
            </div>
          );
        })()}
      </SafeModalPortal>

      {/* BULK RESTORE CONFIRMATION MODAL (Sequential progress + partial failure summary) */}
      <SafeModalPortal
        isOpen={bulkRestoreModalOpen}
        onClose={closeBulkRestoreModal}
        disableClose={bulkRestoring}
        fallbackTitle="বাল্ক ফিরিয়ে আনা মোডাল দেখানো যায়নি"
      >
        <div
          data-confirm-dialog="true"
          className="fixed inset-0 z-[95] flex items-center justify-center p-3 sm:p-4 bg-black/65 backdrop-blur-sm animate-fadeIn"
          onClick={closeBulkRestoreModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="নির্বাচিত পণ্য ফিরিয়ে আনুন"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[88vh] flex flex-col rounded-2xl border border-[var(--glass-border)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-[var(--color-border-primary)] flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold font-display">
                  {selectedVisibleProducts.length}টি পণ্য সক্রিয় ক্যাটালগে ফিরিয়ে আনবেন?
                </h3>
                <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                  নির্বাচিত পণ্যগুলো একে একে সক্রিয় ক্যাটালগে ফিরবে।
                </p>
              </div>
              <button
                type="button"
                disabled={bulkRestoring}
                onClick={closeBulkRestoreModal}
                aria-label="বন্ধ করুন"
                className="p-1.5 rounded-lg text-[var(--color-text-muted)] cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-3 flex-1 text-xs">
              <ul className="divide-y divide-[var(--color-border-subtle)] rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] max-h-48 overflow-y-auto">
                {selectedVisibleProducts.map((p) => {
                  const hasCol = Boolean(collisionByProductId.get(p.id)?.hasCollision);
                  return (
                    <li
                      key={`bulk-res-${p.id}`}
                      className="px-3 py-2 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-[var(--color-text-primary)] truncate">
                          {p.name}
                        </p>
                        <p className="font-mono text-[11px] text-[var(--color-text-muted)]">
                          {p.sku || '—'}
                        </p>
                      </div>
                      {hasCol && (
                        <span className="text-[10px] font-semibold text-[var(--color-danger-text)] shrink-0">
                          SKU/বারকোড সংঘর্ষ ঝুঁকি
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>

              {bulkProgress && bulkRestoring && (
                <div className="rounded-xl border border-[#d4af37]/40 bg-[var(--color-surface-muted)] p-3 space-y-2">
                  <div className="flex items-center justify-between font-semibold">
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#d4af37]" />
                      <span className="truncate max-w-[240px]">চলছে: {bulkProgress.name}</span>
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

              {bulkResult && !bulkRestoring && (
                <div className="rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] p-3 space-y-2">
                  <div className="flex items-center gap-3 font-bold">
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

            <div className="px-5 py-3.5 border-t border-[var(--color-border-primary)] flex items-center justify-end gap-2">
              {bulkResult && !bulkRestoring ? (
                <Button type="button" variant="primary" size="sm" onClick={closeBulkRestoreModal}>
                  বন্ধ করুন
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={bulkRestoring}
                    onClick={closeBulkRestoreModal}
                  >
                    বাতিল
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    isLoading={bulkRestoring}
                    disabled={bulkRestoring || selectedVisibleProducts.length === 0}
                    onClick={() => void handleExecuteBulkRestore()}
                    leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
                  >
                    {bulkRestoring && bulkProgress
                      ? `${bulkProgress.done}/${bulkProgress.total} হচ্ছে...`
                      : `ফিরিয়ে আনুন (${selectedVisibleProducts.length})`}
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </SafeModalPortal>

      {/* SUPER ADMIN PERMANENT DELETE CONFIRM MODAL WITH SKU TYPING */}
      <SafeModalPortal
        isOpen={Boolean(deleteTarget)}
        onClose={closePermanentDeleteModal}
        disableClose={activeActionType === 'delete' && Boolean(activeActionId)}
        fallbackTitle="স্থায়ী মোছা মোডাল দেখানো যায়নি"
      >
        {deleteTarget && deleteExpected && (
          <div
            data-confirm-dialog="true"
            className="fixed inset-0 z-[98] flex items-center justify-center p-3 sm:p-4 bg-black/65 backdrop-blur-sm animate-fadeIn"
            onClick={closePermanentDeleteModal}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="পণ্য স্থায়ীভাবে মুছুন"
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-2xl border border-[var(--color-danger-border)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-2xl p-5 space-y-4 sm-modal-enter"
            >
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base font-bold font-display text-[var(--color-danger-text)]">
                    স্থায়ীভাবে মুছে ফেলবেন?
                  </h3>
                  <p className="text-xs text-[var(--color-text-muted)] mt-0.5 leading-relaxed">
                    <strong>&ldquo;{deleteTarget.name}&rdquo;</strong> স্থায়ীভাবে মুছে যাবে। এই কাজ আর ফেরানো যাবে না।
                  </p>
                </div>
              </div>

              {(deleteStockCount > 0 || checkingRefs || deleteHasRefWarning) && (
                <div className="p-3 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-xs text-[var(--color-danger-text)] space-y-1">
                  {deleteStockCount > 0 && (
                    <div className="font-bold tabular-nums">
                      সতর্কতা: এই পণ্যে এখনও {deleteStockCount} পিস স্টক রয়েছে।
                    </div>
                  )}
                  {checkingRefs ? (
                    <div className="inline-flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      পুরোনো অর্ডার/ইনভয়েস রেকর্ড যাচাই হচ্ছে...
                    </div>
                  ) : deleteHasRefWarning && deleteRefSummary ? (
                    <div className="tabular-nums">
                      এই পণ্যটি{' '}
                      {[
                        deleteRefSummary.ordersCount > 0 ? `${deleteRefSummary.ordersCount}টি অর্ডার` : '',
                        deleteRefSummary.invoicesCount > 0 ? `${deleteRefSummary.invoicesCount}টি ইনভয়েস` : '',
                        deleteRefSummary.logsCount > 0 ? `${deleteRefSummary.logsCount}টি স্টক লগ` : '',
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
                  নিশ্চিত করতে পণ্যের {deleteExpected.mode === 'sku' ? 'SKU' : 'নাম'}{' '}
                  <span className="font-mono font-bold text-[var(--color-text-primary)] select-all">
                    {deleteExpected.expected}
                  </span>{' '}
                  টাইপ করুন:
                </label>
                <Input
                  value={deleteSkuInput}
                  onChange={(e) => setDeleteSkuInput(e.target.value)}
                  placeholder={deleteExpected.expected}
                  className="font-mono"
                  autoComplete="off"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={activeActionType === 'delete' && Boolean(activeActionId)}
                  onClick={closePermanentDeleteModal}
                >
                  বাতিল
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  disabled={
                    !deleteSkuMatched ||
                    checkingRefs ||
                    (activeActionType === 'delete' && Boolean(activeActionId))
                  }
                  isLoading={activeActionType === 'delete' && Boolean(activeActionId)}
                  onClick={() => void handleConfirmPermanentDelete()}
                  leftIcon={<Trash2 className="w-3.5 h-3.5" />}
                >
                  স্থায়ীভাবে মুছুন
                </Button>
              </div>
            </div>
          </div>
        )}
      </SafeModalPortal>

      {/* MOBILE FILTER BOTTOM SHEET (Android Back closes via SafeModalPortal) */}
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
            aria-label="আর্কাইভ ফিল্টার"
            onClick={(e) => e.stopPropagation()}
            className="w-full rounded-t-2xl border-t border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] p-5 space-y-4 shadow-2xl"
            style={{ paddingBottom: 'calc(1.25rem + env(safe-area-inset-bottom, 0px))' }}
          >
            <div className="flex items-center justify-between pb-2 border-b border-[var(--color-border-subtle)]">
              <h3 className="text-sm font-bold">ফিল্টার ও সাজানো</h3>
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
                <label className="font-semibold text-[var(--color-text-secondary)] block mb-1">
                  সাব-ব্র্যান্ড
                </label>
                <select
                  value={filters.subBrand}
                  onChange={(e) => setFilters((prev) => ({ ...prev, subBrand: e.target.value }))}
                  className="w-full h-10 px-3 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] text-xs text-[var(--color-input-text)]"
                >
                  <option value="">সব সাব-ব্র্যান্ড</option>
                  {filterOptions.subBrands.map((sb) => (
                    <option key={sb} value={sb}>
                      {sb}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-semibold text-[var(--color-text-secondary)] block mb-1">
                  ক্যাটেগরি
                </label>
                <select
                  value={filters.category}
                  onChange={(e) => setFilters((prev) => ({ ...prev, category: e.target.value }))}
                  className="w-full h-10 px-3 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] text-xs text-[var(--color-input-text)]"
                >
                  <option value="">সব ক্যাটেগরি</option>
                  {filterOptions.categories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-semibold text-[var(--color-text-secondary)] block mb-1">
                  সাজানো
                </label>
                <select
                  value={filters.sort}
                  onChange={(e) =>
                    setFilters((prev) => ({
                      ...prev,
                      sort: e.target.value as ArchiveSort,
                    }))
                  }
                  className="w-full h-10 px-3 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] text-xs text-[var(--color-input-text)]"
                >
                  <option value="newest">নতুন আর্কাইভ আগে</option>
                  <option value="oldest">পুরনো আগে</option>
                  <option value="name_asc">নাম অনুযায়ী</option>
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

export default ArchiveProductsPanel;
