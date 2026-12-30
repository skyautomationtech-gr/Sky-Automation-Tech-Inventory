import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  FileSpreadsheet,
  Filter,
  ImageOff,
  Loader2,
  Package,
  PackagePlus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type { Product } from '../types';
import type {
  StockOperationTransactionInput,
  StockOperationTransactionResult,
} from '../firebase/db';
import {
  DEFAULT_OUT_OF_STOCK_FILTERS,
  OUT_OF_STOCK_REFRESH_COOLDOWN_MS,
  OutOfStockFilters,
  OutOfStockSort,
  OutOfStockTab,
  VariantRestockDraft,
  computeOutOfStockSummary,
  createInitialRestockDrafts,
  exportOutOfStockToExcel,
  extractOutOfStockFilterOptions,
  filterAndSortOutOfStockProducts,
  formatReorderListClipboardText,
  getOutOfStockPriceDisplays,
  getOutOfStockRefreshCooldownSec,
  getOutOfStockShortCategory,
  hasActiveOutOfStockFilters,
  isProductLowStock,
  isProductOutOfStock,
  partitionStockAlertProducts,
  resolveProductReorderThreshold,
  runSequentialRestockTransactions,
  validateRestockDrafts,
} from '../utils/outOfStock';
import { imgUrl } from '../utils/imgUrl';
import { normalizeProductImages } from '../utils/productImageUpload';
import {
  formatPriceRange,
  formatVariantLabel,
  getActiveVariants,
  getProductAvailableStock,
  getVariantAvailableStock,
  resolveVariantReorderThreshold,
  resolveVariantSkuFallback,
} from '../utils/productVariants';
import SafeModalPortal from './SafeModalPortal';
import { Button, Input, useToast } from '../design-system';

export interface OutOfStockPanelProps {
  /** All loaded products already held in memory (zero new Firestore reads). */
  allProducts: Product[];
  loading: boolean;
  error: string | null;
  canRestock: boolean;
  canViewCost: boolean;
  currentUserId: string;
  currentUserName: string;
  hasMorePage?: boolean;
  pageIndex?: number;
  onPrevPage?: () => void;
  onNextPage?: () => void;
  onRefresh: () => void;
  renderSubBrandBadge: (code?: string | null, withLogo?: boolean) => React.ReactNode;
  onExecuteStockIn: (
    input: StockOperationTransactionInput
  ) => Promise<StockOperationTransactionResult>;
  onLocalUpsert: (product: Product) => void;
  onOpenFullStockOps?: (productId: string) => void;
}

function StockCardThumbnail({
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

export const OutOfStockPanel: React.FC<OutOfStockPanelProps> = ({
  allProducts,
  loading,
  error,
  canRestock,
  canViewCost,
  currentUserId,
  currentUserName,
  hasMorePage = false,
  pageIndex = 0,
  onPrevPage,
  onNextPage,
  onRefresh,
  renderSubBrandBadge,
  onExecuteStockIn,
  onLocalUpsert,
  onOpenFullStockOps,
}) => {
  const toast = useToast();

  // Tabs & client-side filters over already-loaded products (zero new Firestore reads)
  const [activeTab, setActiveTab] = useState<OutOfStockTab>('out_of_stock');
  const [filters, setFilters] = useState<OutOfStockFilters>(DEFAULT_OUT_OF_STOCK_FILTERS);
  const [showMobileFilters, setShowMobileFilters] = useState(false);
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [exitingIds, setExitingIds] = useState<Record<string, boolean>>({});

  // 15-second refresh cooldown guard
  const [lastRefreshAt, setLastRefreshAt] = useState<number>(0);
  const [cooldownSec, setCooldownSec] = useState<number>(0);

  // Copy & Excel export feedback states
  const [copiedRecently, setCopiedRecently] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);

  // Quick Restock modal state + strict double-click ref guard
  const [restockTarget, setRestockTarget] = useState<Product | null>(null);
  const [restockDrafts, setRestockDrafts] = useState<VariantRestockDraft[]>([]);
  const [restockNote, setRestockNote] = useState('');
  const [restockError, setRestockError] = useState('');
  const [restockVariantErrors, setRestockVariantErrors] = useState<Record<string, string>>({});
  const [restockSubmitting, setRestockSubmitting] = useState(false);
  const [restockProgress, setRestockProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });
  const restockGuardRef = useRef(false);
  const exitTimersRef = useRef<number[]>([]);

  useEffect(() => {
    return () => {
      exitTimersRef.current.forEach((id) => window.clearTimeout(id));
      exitTimersRef.current = [];
    };
  }, []);

  useEffect(() => {
    if (!lastRefreshAt) return;
    const sync = () => {
      const remaining = getOutOfStockRefreshCooldownSec(lastRefreshAt);
      setCooldownSec(remaining);
    };
    sync();
    const timer = window.setInterval(sync, 500);
    return () => window.clearInterval(timer);
  }, [lastRefreshAt]);

  // Partition in-memory products cleanly into out_of_stock and low_stock (0 new reads)
  const { outOfStock, lowStock } = useMemo(
    () => partitionStockAlertProducts(allProducts),
    [allProducts]
  );

  const summary = useMemo(
    () => computeOutOfStockSummary(outOfStock, lowStock),
    [outOfStock, lowStock]
  );

  const tabProducts = activeTab === 'out_of_stock' ? outOfStock : lowStock;

  const filterOptions = useMemo(
    () => extractOutOfStockFilterOptions(tabProducts),
    [tabProducts]
  );

  const filteredProducts = useMemo(
    () => filterAndSortOutOfStockProducts(tabProducts, filters),
    [tabProducts, filters]
  );

  const filtersActive = hasActiveOutOfStockFilters(filters);

  const handleGuardedRefresh = () => {
    const remaining = getOutOfStockRefreshCooldownSec(lastRefreshAt);
    if (remaining > 0) {
      toast.info(`অনুগ্রহ করে ${remaining} সেকেন্ড পর আবার রিফ্রেশ করুন।`);
      return;
    }
    setLastRefreshAt(Date.now());
    setCooldownSec(Math.ceil(OUT_OF_STOCK_REFRESH_COOLDOWN_MS / 1000));
    onRefresh();
  };

  const resetFilters = () => {
    setFilters(DEFAULT_OUT_OF_STOCK_FILTERS);
  };

  const toggleExpanded = (productId: string) => {
    setExpandedCards((prev) => ({ ...prev, [productId]: !prev[productId] }));
  };

  const openRestockModal = (product: Product) => {
    if (!canRestock) return;
    setRestockTarget(product);
    setRestockDrafts(createInitialRestockDrafts(product));
    setRestockNote('');
    setRestockError('');
    setRestockVariantErrors({});
    setRestockProgress({ done: 0, total: 0 });
  };

  const closeRestockModal = () => {
    if (restockSubmitting) return;
    setRestockTarget(null);
    setRestockError('');
    setRestockVariantErrors({});
  };

  const handleDraftToggle = (variantId: string) => {
    setRestockError('');
    setRestockVariantErrors((prev) => {
      if (!prev[variantId]) return prev;
      const next = { ...prev };
      delete next[variantId];
      return next;
    });
    setRestockDrafts((prev) =>
      prev.map((d) => (d.variantId === variantId ? { ...d, selected: !d.selected } : d))
    );
  };

  const handleDraftQtyChange = (variantId: string, value: string) => {
    setRestockError('');
    setRestockVariantErrors((prev) => {
      if (!prev[variantId]) return prev;
      const next = { ...prev };
      delete next[variantId];
      return next;
    });
    setRestockDrafts((prev) =>
      prev.map((d) =>
        d.variantId === variantId
          ? {
              ...d,
              quantityInput: value,
              selected: value.trim() ? true : d.selected,
            }
          : d
      )
    );
  };

  const handleQuickPresetAdd = (variantId: string, presetQty: number) => {
    setRestockError('');
    setRestockVariantErrors((prev) => {
      const next = { ...prev };
      delete next[variantId];
      return next;
    });
    setRestockDrafts((prev) =>
      prev.map((d) => {
        if (d.variantId !== variantId) return d;
        const cur = /^\d+$/.test(d.quantityInput.trim()) ? Number(d.quantityInput.trim()) : 0;
        return {
          ...d,
          selected: true,
          quantityInput: String(Math.min(1_000_000, cur + presetQty)),
        };
      })
    );
  };

  const handleConfirmRestock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canRestock || !restockTarget) return;
    if (restockGuardRef.current || restockSubmitting) return;

    const variants = getActiveVariants(restockTarget);
    const check = validateRestockDrafts(variants, restockDrafts);
    if (!check.valid) {
      setRestockError(check.error || 'সঠিক পরিমাণ লিখুন।');
      setRestockVariantErrors(check.variantErrors);
      return;
    }

    restockGuardRef.current = true;
    setRestockSubmitting(true);
    setRestockError('');
    setRestockVariantErrors({});
    setRestockProgress({ done: 0, total: check.lines.length });

    const targetSnapshot = restockTarget;
    const prevTabMembership =
      activeTab === 'out_of_stock'
        ? isProductOutOfStock(targetSnapshot)
        : isProductLowStock(targetSnapshot);

    try {
      const res = await runSequentialRestockTransactions({
        product: targetSnapshot,
        lines: check.lines,
        userId: currentUserId,
        userName: currentUserName,
        note: restockNote,
        executor: onExecuteStockIn,
        onProgress: (done, total) => setRestockProgress({ done, total }),
      });

      if (res.latestProduct) {
        const latest = res.latestProduct;
        const stillInCurrentTab =
          activeTab === 'out_of_stock'
            ? isProductOutOfStock(latest)
            : isProductLowStock(latest);

        if (prevTabMembership && !stillInCurrentTab && res.failedLines.length === 0) {
          const reducedMotion =
            typeof window !== 'undefined' &&
            window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

          if (reducedMotion) {
            onLocalUpsert(latest);
          } else {
            setExitingIds((prev) => ({ ...prev, [latest.id]: true }));
            const tid = window.setTimeout(() => {
              onLocalUpsert(latest);
              setExitingIds((prev) => {
                const next = { ...prev };
                delete next[latest.id];
                return next;
              });
            }, 220);
            exitTimersRef.current.push(tid);
          }
        } else {
          onLocalUpsert(latest);
        }
      }

      if (res.failedLines.length === 0) {
        toast.success(
          `"${targetSnapshot.name}"-এ +${res.totalUnitsAdded.toLocaleString()} পিস রিস্টক সংরক্ষিত হয়েছে।`
        );
        setRestockTarget(null);
      } else {
        const failNames = res.failedLines.map((f) => `${f.label}: ${f.error}`).join(' | ');
        if (res.succeededVariantIds.length > 0) {
          toast.warning(
            `${res.succeededVariantIds.length}টি ভ্যারিয়েন্ট আপডেট হয়েছে, তবে ${res.failedLines.length}টিতে সমস্যা হয়েছে।`
          );
          if (res.latestProduct) {
            setRestockTarget(res.latestProduct);
            setRestockDrafts((prev) =>
              prev.filter((d) => res.failedLines.some((f) => f.variantId === d.variantId))
            );
          }
        }
        setRestockError(failNames);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'রিস্টক সংরক্ষণ করা যায়নি।';
      setRestockError(msg);
    } finally {
      restockGuardRef.current = false;
      setRestockSubmitting(false);
    }
  };

  const handleCopyReorderList = async () => {
    if (filteredProducts.length === 0) return;
    const text = formatReorderListClipboardText(filteredProducts, activeTab);
    if (!text) return;

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', 'true');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopiedRecently(true);
      toast.success(`${filteredProducts.length}টি পণ্যের রিঅর্ডার তালিকা কপি হয়েছে (WhatsApp-এ পেস্ট করতে পারবেন)।`);
      const tid = window.setTimeout(() => setCopiedRecently(false), 2200);
      exitTimersRef.current.push(tid);
    } catch {
      toast.error('ক্লিপবোর্ডে কপি করা যায়নি। অনুগ্রহ করে ব্রাউজার অনুমতি যাচাই করুন।');
    }
  };

  const handleExportExcel = async () => {
    if (filteredProducts.length === 0 || exportingExcel) return;
    setExportingExcel(true);
    try {
      await exportOutOfStockToExcel(filteredProducts, {
        includeCost: canViewCost,
        activeTab,
      });
      toast.success(`${filteredProducts.length}টি পণ্যের Excel তালিকা ডাউনলোড হয়েছে।`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Excel তৈরি করা যায়নি।';
      toast.error(msg);
    } finally {
      setExportingExcel(false);
    }
  };

  return (
    <div className="space-y-4 w-full max-w-full overflow-x-hidden">
      {/* HEADER BAR */}
      <div className="glass-surface rounded-2xl p-4 sm:p-5 border border-[var(--color-border-subtle)] bg-[var(--color-surface-card)]">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <div className="w-9 h-9 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-4 h-4 text-rose-500 dark:text-rose-300" />
              </div>
              <div className="min-w-0">
                <h2 className="text-lg sm:text-xl font-black tracking-tight text-[var(--color-text-primary)]">
                  Out of Stock
                </h2>
                <p className="text-xs sm:text-sm text-[var(--color-text-muted)]">
                  স্টক শেষ বা কম থাকা পণ্য — হাতে থাকা ডেটা থেকে দ্রুত রিস্টক ও রিঅর্ডার তালিকা তৈরি করুন
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 shrink-0">
            {/* Stat Chip: Out of Stock Count ONLY (no locked revenue estimates) */}
            <div className="px-3 py-2 rounded-xl bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] flex items-center gap-2.5">
              <span className="text-[11px] font-semibold text-[var(--color-text-muted)]">
                স্টক শেষ পণ্য
              </span>
              <span className="text-sm font-black font-mono tabular-nums text-[var(--color-danger-text)]">
                {summary.outOfStockCount.toLocaleString()}
              </span>
            </div>

            <div className="px-3 py-2 rounded-xl bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] flex items-center gap-2.5">
              <span className="text-[11px] font-semibold text-[var(--color-text-muted)]">
                কম স্টক
              </span>
              <span className="text-sm font-black font-mono tabular-nums text-[var(--color-warning-text)]">
                {summary.lowStockCount.toLocaleString()}
              </span>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleGuardedRefresh}
              disabled={loading || cooldownSec > 0}
              className="whitespace-nowrap shrink-0"
              title={
                cooldownSec > 0
                  ? `${cooldownSec} সেকেন্ড পর আবার রিফ্রেশ করা যাবে`
                  : 'সার্ভার ক্যাশ যাচাই করে রিফ্রেশ করুন'
              }
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{cooldownSec > 0 ? `Refresh (${cooldownSec}s)` : 'Refresh'}</span>
            </Button>
          </div>
        </div>

        {/* TABS & REORDER EXPORT ACTIONS */}
        <div className="mt-4 pt-3.5 border-t border-[var(--color-border-subtle)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          {/* Two Tabs over in-memory loaded data (0 new reads) */}
          <div
            role="tablist"
            aria-label="Stock alert tabs"
            className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] w-full sm:w-auto"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'out_of_stock'}
              onClick={() => setActiveTab('out_of_stock')}
              className={`flex-1 sm:flex-initial px-3.5 py-2 rounded-lg text-xs font-bold transition-colors flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === 'out_of_stock'
                  ? 'bg-[#0f172b] text-[#f8fafc] border border-[#d4af37]/60 shadow-xs'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
              }`}
            >
              <span>স্টক শেষ</span>
              <span
                className={`px-1.5 py-0.5 rounded-md text-[11px] font-mono font-black tabular-nums ${
                  activeTab === 'out_of_stock'
                    ? 'bg-rose-500/20 text-rose-200 border border-rose-400/35'
                    : 'bg-[var(--color-surface-card)] text-[var(--color-danger-text)] border border-[var(--color-border-subtle)]'
                }`}
              >
                {summary.outOfStockCount}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'low_stock'}
              onClick={() => setActiveTab('low_stock')}
              className={`flex-1 sm:flex-initial px-3.5 py-2 rounded-lg text-xs font-bold transition-colors flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === 'low_stock'
                  ? 'bg-[#0f172b] text-[#f8fafc] border border-[#d4af37]/60 shadow-xs'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
              }`}
            >
              <span>কম স্টক</span>
              <span
                className={`px-1.5 py-0.5 rounded-md text-[11px] font-mono font-black tabular-nums ${
                  activeTab === 'low_stock'
                    ? 'bg-amber-500/20 text-amber-200 border border-amber-400/35'
                    : 'bg-[var(--color-surface-card)] text-[var(--color-warning-text)] border border-[var(--color-border-subtle)]'
                }`}
              >
                {summary.lowStockCount}
              </span>
            </button>
          </div>

          {/* Reorder List Actions (Copy for WhatsApp + Lazy Excel Export) */}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCopyReorderList}
              disabled={filteredProducts.length === 0}
              className="flex-1 sm:flex-initial whitespace-nowrap shrink-0"
            >
              {copiedRecently ? (
                <Check className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedRecently ? 'কপি হয়েছে' : 'রিঅর্ডার তালিকা কপি করুন'}</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleExportExcel}
              disabled={filteredProducts.length === 0 || exportingExcel}
              className="flex-1 sm:flex-initial whitespace-nowrap shrink-0"
            >
              {exportingExcel ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileSpreadsheet className="w-3.5 h-3.5" />
              )}
              <span>Excel হিসেবে নামান</span>
            </Button>
          </div>
        </div>
      </div>

      {/* CLIENT-SIDE SEARCH & FILTER TOOLBAR */}
      <div className="glass-surface rounded-2xl p-3.5 sm:p-4 border border-[var(--color-border-subtle)] bg-[var(--color-surface-card)]">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          {/* Search Input */}
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-[var(--color-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              type="text"
              value={filters.search}
              onChange={(e) => setFilters((prev) => ({ ...prev, search: e.target.value }))}
              placeholder="নাম, SKU, ব্র্যান্ড বা ক্যাটাগরি দিয়ে খুঁজুন..."
              className="pl-9 pr-8 h-10 text-sm"
            />
            {filters.search && (
              <button
                type="button"
                onClick={() => setFilters((prev) => ({ ...prev, search: '' }))}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                aria-label="সার্চ মুছুন"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Mobile Filter Trigger */}
          <div className="flex sm:hidden items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowMobileFilters(true)}
              className="flex-1 justify-center"
            >
              <Filter className="w-3.5 h-3.5" />
              <span>ফিল্টার ও সাজানো</span>
              {filtersActive && (
                <span className="ml-1 w-2 h-2 rounded-full bg-gold-500 inline-block" />
              )}
            </Button>
            {filtersActive && (
              <Button type="button" variant="ghost" size="sm" onClick={resetFilters}>
                মুছুন
              </Button>
            )}
          </div>

          {/* Desktop Inline Filter Controls */}
          <div className="hidden sm:flex flex-wrap items-center gap-2 shrink-0">
            <select
              value={filters.subBrand}
              onChange={(e) => setFilters((prev) => ({ ...prev, subBrand: e.target.value }))}
              aria-label="সাব-ব্র্যান্ড ফিল্টার"
              className="h-10 px-3 rounded-xl text-xs font-semibold bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] text-[var(--color-text-primary)] focus:outline-none focus:ring-2 focus:ring-gold-500/40"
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
              aria-label="ক্যাটাগরি ফিল্টার"
              className="h-10 px-3 rounded-xl text-xs font-semibold bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] text-[var(--color-text-primary)] focus:outline-none focus:ring-2 focus:ring-gold-500/40 max-w-[180px]"
            >
              <option value="">সব ক্যাটাগরি</option>
              {filterOptions.categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            <select
              value={filters.sort}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, sort: e.target.value as OutOfStockSort }))
              }
              aria-label="তালিকা সাজানো"
              className="h-10 px-3 rounded-xl text-xs font-semibold bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] text-[var(--color-text-primary)] focus:outline-none focus:ring-2 focus:ring-gold-500/40"
            >
              <option value="stock_asc">সবচেয়ে কম স্টক আগে</option>
              <option value="price_desc">সবচেয়ে বেশি দামি আগে</option>
              <option value="name_asc">নাম অনুযায়ী (A–Z)</option>
            </select>

            {filtersActive && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={resetFilters}
                className="whitespace-nowrap shrink-0"
              >
                ফিল্টার মুছুন
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* ERROR STATE */}
      {error && (
        <div className="glass-surface rounded-2xl p-4 border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-2.5 text-[var(--color-danger-text)]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="text-xs sm:text-sm font-semibold">{error}</div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRefresh}
            className="self-start sm:self-auto shrink-0"
          >
            আবার চেষ্টা করুন
          </Button>
        </div>
      )}

      {/* LOADING SKELETONS */}
      {loading && tabProducts.length === 0 ? (
        <div className="grid grid-cols-1 gap-3">
          {[1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className="glass-surface rounded-2xl p-4 border border-[var(--color-border-subtle)] bg-[var(--color-surface-card)] flex items-center gap-4"
            >
              <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl sm-skeleton shrink-0" />
              <div className="flex-1 space-y-2.5 min-w-0">
                <div className="h-4 w-2/5 rounded-md sm-skeleton" />
                <div className="h-3 w-1/3 rounded-md sm-skeleton" />
                <div className="h-3 w-1/2 rounded-md sm-skeleton" />
              </div>
              <div className="h-9 w-24 rounded-xl sm-skeleton shrink-0" />
            </div>
          ))}
        </div>
      ) : tabProducts.length === 0 ? (
        /* EMPTY STATE (UNFILTERED) */
        <div className="glass-surface rounded-2xl p-8 sm:p-10 border border-[var(--color-border-subtle)] bg-[var(--color-surface-card)] text-center space-y-2.5">
          <div className="w-12 h-12 rounded-2xl mx-auto bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-500 dark:text-emerald-300">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <h3 className="text-base sm:text-lg font-black text-[var(--color-text-primary)]">
            {activeTab === 'out_of_stock'
              ? 'সব পণ্যে স্টক আছে ✓'
              : 'কোনো পণ্য কম স্টকে নেই'}
          </h3>
          <p className="text-xs sm:text-sm text-[var(--color-text-muted)] max-w-md mx-auto">
            {activeTab === 'out_of_stock'
              ? 'বর্তমানে লোড করা ক্যাটালগে কোনো স্টক-শূন্য পণ্য নেই।'
              : 'বর্তমানে হাতে থাকা কোনো পণ্য reorder সীমার নিচে বা সমান নয়।'}
          </p>
        </div>
      ) : filteredProducts.length === 0 ? (
        /* FILTERED EMPTY STATE */
        <div className="glass-surface rounded-2xl p-8 sm:p-10 border border-[var(--color-border-subtle)] bg-[var(--color-surface-card)] text-center space-y-3">
          <Search className="w-9 h-9 mx-auto text-[var(--color-text-muted)] opacity-70" />
          <div className="space-y-1">
            <h3 className="text-base font-black text-[var(--color-text-primary)]">কিছু পাওয়া যায়নি</h3>
            <p className="text-xs sm:text-sm text-[var(--color-text-muted)]">
              আপনার সার্চ বা ফিল্টারের সাথে কোনো পণ্য মেলেনি।
            </p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={resetFilters}>
            ফিল্টার মুছুন
          </Button>
        </div>
      ) : (
        /* PRODUCT CARD LIST (NO HORIZONTAL SCROLL) */
        <div className="space-y-3">
          {filteredProducts.map((product) => {
            const { costRange, sellRange, activeVariants } = getOutOfStockPriceDisplays(product);
            const totalAvailable = getProductAvailableStock(product);
            const totalRawStock = activeVariants.reduce((sum, v) => sum + (Number(v.stock) || 0), 0);
            const reservedQty = Math.max(0, Number(product.reservedQty) || 0);
            const prodThreshold = resolveProductReorderThreshold(product);
            const catMeta = getOutOfStockShortCategory(product);
            const isExpanded = Boolean(expandedCards[product.id]);
            const isExiting = Boolean(exitingIds[product.id]);
            const zeroVariantsCount = activeVariants.filter(
              (v) => getVariantAvailableStock(v) <= 0
            ).length;

            return (
              <div
                key={product.id}
                className={`glass-surface rounded-2xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-card)] p-3.5 sm:p-4 transition-all duration-200 motion-reduce:transition-none ${
                  isExiting ? 'opacity-0 scale-[0.98]' : 'opacity-100 scale-100'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center gap-3.5">
                  {/* LEFT: Thumbnail + Identity */}
                  <div className="flex items-start gap-3 flex-1 min-w-0">
                    <StockCardThumbnail product={product} />

                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <h3
                          className="text-sm sm:text-[15px] font-bold text-[var(--color-text-primary)] line-clamp-2 leading-snug break-words"
                          title={product.name}
                        >
                          {product.name}
                        </h3>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--color-text-muted)]">
                        <span className="font-mono font-semibold text-[var(--color-text-secondary)]">
                          {product.sku || 'No SKU'}
                        </span>
                        <span aria-hidden="true">·</span>
                        {renderSubBrandBadge(product.subBrand)}
                        {product.brand && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate max-w-[140px]">{product.brand}</span>
                          </>
                        )}
                        {catMeta.short && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate max-w-[180px]" title={catMeta.full}>
                              {catMeta.short}
                            </span>
                          </>
                        )}
                      </div>

                      {/* Prices & Stock Summary Row */}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1 text-xs">
                        <div className="flex items-center gap-1.5 font-mono tabular-nums">
                          <span className="text-[var(--color-text-muted)]">বিক্রয়:</span>
                          <span className="font-bold text-[var(--color-text-primary)]">
                            {formatPriceRange(sellRange)}
                          </span>
                        </div>

                        {canViewCost && (
                          <div className="flex items-center gap-1.5 font-mono tabular-nums">
                            <span className="text-[var(--color-text-muted)]">ক্রয়:</span>
                            <span className="font-semibold text-[var(--color-text-secondary)]">
                              {formatPriceRange(costRange)}
                            </span>
                          </div>
                        )}

                        {/* Stock Status Chip */}
                        {activeTab === 'out_of_stock' || totalAvailable <= 0 ? (
                          reservedQty > 0 && totalRawStock > 0 ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-lg text-[11px] font-bold tabular-nums bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)]">
                              ০ উপলব্ধ (রিজার্ভ {reservedQty} / {totalRawStock})
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-lg text-[11px] font-bold tabular-nums bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)]">
                              ০ পিস (স্টক শেষ)
                            </span>
                          )
                        ) : (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-lg text-[11px] font-bold tabular-nums bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)]">
                            {totalAvailable} / {prodThreshold} পিস (কম স্টক)
                          </span>
                        )}

                        {activeVariants.length > 0 && (
                          <span className="text-[11px] font-mono tabular-nums text-[var(--color-text-muted)]">
                            {activeVariants.length} ভ্যারিয়েন্ট
                            {zeroVariantsCount > 0 && ` (${zeroVariantsCount}টি শূন্য)`}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* RIGHT: Card Actions */}
                  <div className="flex items-center justify-end gap-2 pt-2 sm:pt-0 border-t sm:border-t-0 border-[var(--color-border-subtle)] shrink-0">
                    {activeVariants.length > 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => toggleExpanded(product.id)}
                        className="whitespace-nowrap shrink-0 text-xs"
                        aria-expanded={isExpanded}
                      >
                        <span>ভ্যারিয়েন্ট</span>
                        {isExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </Button>
                    )}

                    {canRestock && (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => openRestockModal(product)}
                        className="bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-bold whitespace-nowrap shrink-0 shadow-xs"
                      >
                        <PackagePlus className="w-3.5 h-3.5" />
                        <span>Restock</span>
                      </Button>
                    )}
                  </div>
                </div>

                {/* COLLAPSIBLE COMPACT VARIANT BREAKDOWN */}
                {activeVariants.length > 0 && (
                  <div className="mt-3 pt-2.5 border-t border-[var(--color-border-subtle)]">
                    {!isExpanded ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {activeVariants.slice(0, 4).map((v) => {
                          const vAvail = getVariantAvailableStock(v);
                          const vThresh = resolveVariantReorderThreshold(prodThreshold, v);
                          const toneClass =
                            vAvail <= 0
                              ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]'
                              : vAvail <= vThresh
                                ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]'
                                : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border-[var(--color-border-subtle)]';
                          return (
                            <span
                              key={v.id}
                              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg text-[11px] font-medium border tabular-nums ${toneClass}`}
                            >
                              <span className="truncate max-w-[140px]">
                                {formatVariantLabel(v)}
                              </span>
                              <span className="font-mono font-black">{vAvail}</span>
                            </span>
                          );
                        })}
                        {activeVariants.length > 4 && (
                          <button
                            type="button"
                            onClick={() => toggleExpanded(product.id)}
                            className="text-[11px] font-bold text-[#b8860b] dark:text-[#d4af37] hover:underline px-1.5 py-0.5 cursor-pointer"
                          >
                            + আরও {activeVariants.length - 4}টি দেখুন
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {activeVariants.map((v, vIdx) => {
                          const vAvail = getVariantAvailableStock(v);
                          const vReserved = Math.max(0, Number(v.reservedQty) || 0);
                          const vThresh = resolveVariantReorderThreshold(prodThreshold, v);
                          const vSku =
                            v.variantSku ||
                            (product.sku ? resolveVariantSkuFallback(product.sku, vIdx) : '');
                          const isZero = vAvail <= 0;
                          const isLow = !isZero && vAvail <= vThresh;
                          return (
                            <div
                              key={v.id}
                              className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border text-xs ${
                                isZero
                                  ? 'bg-[var(--color-danger-bg)] border-[var(--color-danger-border)]'
                                  : isLow
                                    ? 'bg-[var(--color-warning-bg)] border-[var(--color-warning-border)]'
                                    : 'bg-[var(--color-surface-muted)] border-[var(--color-border-subtle)]'
                              }`}
                            >
                              <div className="min-w-0">
                                <p className="font-semibold text-[var(--color-text-primary)] truncate">
                                  {formatVariantLabel(v)}
                                </p>
                                {vSku && (
                                  <p className="text-[10px] font-mono text-[var(--color-text-muted)] truncate">
                                    {vSku}
                                  </p>
                                )}
                              </div>
                              <div className="text-right shrink-0 font-mono tabular-nums">
                                <span
                                  className={`font-black ${
                                    isZero
                                      ? 'text-[var(--color-danger-text)]'
                                      : isLow
                                        ? 'text-[var(--color-warning-text)]'
                                        : 'text-[var(--color-text-primary)]'
                                  }`}
                                >
                                  {vAvail} পিস
                                </span>
                                {vReserved > 0 && (
                                  <p className="text-[10px] text-[var(--color-text-muted)]">
                                    রিজার্ভ: {vReserved}
                                  </p>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* SERVER PAGINATION FOOTER FOR OUT OF STOCK TAB */}
      {activeTab === 'out_of_stock' && (pageIndex > 0 || hasMorePage) && (
        <div className="flex items-center justify-between gap-3 pt-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onPrevPage}
            disabled={loading || pageIndex === 0}
          >
            আগের পাতা
          </Button>
          <span className="text-xs font-mono tabular-nums text-[var(--color-text-muted)]">
            পাতা {pageIndex + 1}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onNextPage}
            disabled={loading || !hasMorePage}
          >
            পরের পাতা
          </Button>
        </div>
      )}

      {/* MOBILE FILTER BOTTOM SHEET */}
      <SafeModalPortal
        isOpen={showMobileFilters}
        onClose={() => setShowMobileFilters(false)}
        title="ফিল্টার ও সাজানো"
      >
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-xs sm:hidden"
          onClick={() => setShowMobileFilters(false)}
        >
          <div
            className="w-full rounded-t-2xl bg-[var(--color-surface-card)] border-t border-[var(--color-border-subtle)] p-4 pb-6 space-y-4 max-h-[85vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-black text-[var(--color-text-primary)]">
                ফিল্টার ও সাজানো
              </h3>
              <button
                type="button"
                onClick={() => setShowMobileFilters(false)}
                className="p-2 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
                aria-label="বন্ধ করুন"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-[var(--color-text-secondary)] mb-1">
                  সাব-ব্র্যান্ড
                </label>
                <select
                  value={filters.subBrand}
                  onChange={(e) => setFilters((prev) => ({ ...prev, subBrand: e.target.value }))}
                  className="w-full h-11 px-3 rounded-xl text-sm bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] text-[var(--color-text-primary)]"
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
                <label className="block text-xs font-bold text-[var(--color-text-secondary)] mb-1">
                  ক্যাটাগরি
                </label>
                <select
                  value={filters.category}
                  onChange={(e) => setFilters((prev) => ({ ...prev, category: e.target.value }))}
                  className="w-full h-11 px-3 rounded-xl text-sm bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] text-[var(--color-text-primary)]"
                >
                  <option value="">সব ক্যাটাগরি</option>
                  {filterOptions.categories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-[var(--color-text-secondary)] mb-1">
                  তালিকা সাজানো
                </label>
                <select
                  value={filters.sort}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, sort: e.target.value as OutOfStockSort }))
                  }
                  className="w-full h-11 px-3 rounded-xl text-sm bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] text-[var(--color-text-primary)]"
                >
                  <option value="stock_asc">সবচেয়ে কম স্টক আগে</option>
                  <option value="price_desc">সবচেয়ে বেশি দামি আগে</option>
                  <option value="name_asc">নাম অনুযায়ী (A–Z)</option>
                </select>
              </div>
            </div>

            <div className="flex items-center gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                onClick={() => {
                  resetFilters();
                  setShowMobileFilters(false);
                }}
              >
                ফিল্টার মুছুন
              </Button>
              <Button
                type="button"
                className="flex-1 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-bold"
                onClick={() => setShowMobileFilters(false)}
              >
                প্রয়োগ করুন
              </Button>
            </div>
          </div>
        </div>
      </SafeModalPortal>

      {/* CENTERED QUICK RESTOCK MODAL */}
      <SafeModalPortal
        isOpen={Boolean(restockTarget && canRestock)}
        onClose={closeRestockModal}
        title="দ্রুত রিস্টক (Stock In)"
      >
        {restockTarget && canRestock && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs"
            onClick={closeRestockModal}
          >
            <form
              onSubmit={handleConfirmRestock}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg rounded-2xl bg-[var(--color-surface-card)] border border-[var(--color-border-subtle)] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
            >
              {/* Modal Header */}
              <div className="p-4 sm:p-5 border-b border-[var(--color-border-subtle)] flex items-start justify-between gap-3 bg-[#0f172b] text-[#f8fafc]">
                <div className="flex items-center gap-3 min-w-0">
                  <StockCardThumbnail product={restockTarget} sizeClass="w-12 h-12" />
                  <div className="min-w-0">
                    <h3 className="text-sm sm:text-base font-black text-[#f8fafc] line-clamp-1">
                      {restockTarget.name}
                    </h3>
                    <p className="text-xs text-slate-300 font-mono">
                      {restockTarget.sku || 'No SKU'} · উপলব্ধ:{' '}
                      <span className="font-bold text-[#d4af37] tabular-nums">
                        {getProductAvailableStock(restockTarget)} পিস
                      </span>
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closeRestockModal}
                  disabled={restockSubmitting}
                  className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer disabled:opacity-40"
                  aria-label="মোডাল বন্ধ করুন"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Modal Body */}
              <div className="p-4 sm:p-5 space-y-4 overflow-y-auto">
                {restockError && (
                  <div className="rounded-xl p-3 border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] text-xs font-semibold flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{restockError}</span>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-bold text-[var(--color-text-secondary)]">
                      ভ্যারিয়েন্ট বাছাই ও যোগ করার পরিমাণ (পূর্ণসংখ্যা ১–১,০০০,০০০)
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        const allSelected = restockDrafts.every((d) => d.selected);
                        setRestockDrafts((prev) =>
                          prev.map((d) => ({ ...d, selected: !allSelected }))
                        );
                      }}
                      disabled={restockSubmitting}
                      className="text-xs font-bold text-[#b8860b] dark:text-[#d4af37] hover:underline cursor-pointer"
                    >
                      {restockDrafts.every((d) => d.selected) ? 'সব আনচেক' : 'সব বাছো'}
                    </button>
                  </div>

                  <div className="space-y-2.5">
                    {getActiveVariants(restockTarget).map((v) => {
                      const draft = restockDrafts.find((d) => d.variantId === v.id) || {
                        variantId: v.id,
                        selected: false,
                        quantityInput: '',
                      };
                      const vAvail = getVariantAvailableStock(v);
                      const vRawStock = Number(v.stock) || 0;
                      const parsedAdd = /^\d+$/.test(draft.quantityInput.trim())
                        ? Number(draft.quantityInput.trim())
                        : 0;
                      const vErr = restockVariantErrors[v.id];

                      return (
                        <div
                          key={v.id}
                          className={`rounded-xl p-3 border transition-colors ${
                            draft.selected
                              ? 'border-[#d4af37]/60 bg-[#d4af37]/5'
                              : 'border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)]'
                          }`}
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                            <label className="flex items-start gap-2.5 cursor-pointer flex-1 min-w-0">
                              <input
                                type="checkbox"
                                checked={draft.selected}
                                disabled={restockSubmitting}
                                onChange={() => handleDraftToggle(v.id)}
                                className="mt-1 h-4 w-4 accent-[#d4af37] rounded cursor-pointer shrink-0"
                              />
                              <div className="min-w-0">
                                <p className="text-xs sm:text-sm font-bold text-[var(--color-text-primary)] truncate">
                                  {formatVariantLabel(v)}
                                </p>
                                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums text-[var(--color-text-muted)]">
                                  <span>
                                    বর্তমান:{' '}
                                    <strong
                                      className={
                                        vAvail <= 0
                                          ? 'text-[var(--color-danger-text)]'
                                          : 'text-[var(--color-text-primary)]'
                                      }
                                    >
                                      {vAvail} পিস
                                    </strong>
                                  </span>
                                  {draft.selected && parsedAdd > 0 && (
                                    <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                                      → পরে: {(vRawStock + parsedAdd).toLocaleString()} পিস
                                    </span>
                                  )}
                                </div>
                              </div>
                            </label>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                disabled={restockSubmitting}
                                onClick={() => handleQuickPresetAdd(v.id, 5)}
                                className="px-2 py-1.5 rounded-lg text-[11px] font-mono font-bold bg-[var(--color-surface-card)] border border-[var(--color-border-subtle)] text-[var(--color-text-secondary)] hover:border-[#d4af37] cursor-pointer"
                              >
                                +5
                              </button>
                              <button
                                type="button"
                                disabled={restockSubmitting}
                                onClick={() => handleQuickPresetAdd(v.id, 10)}
                                className="px-2 py-1.5 rounded-lg text-[11px] font-mono font-bold bg-[var(--color-surface-card)] border border-[var(--color-border-subtle)] text-[var(--color-text-secondary)] hover:border-[#d4af37] cursor-pointer"
                              >
                                +10
                              </button>
                              <Input
                                type="number"
                                inputMode="numeric"
                                min={1}
                                max={1000000}
                                step={1}
                                value={draft.quantityInput}
                                disabled={restockSubmitting}
                                onChange={(e) => handleDraftQtyChange(v.id, e.target.value)}
                                placeholder="পরিমাণ"
                                className="w-24 h-9 text-sm font-mono tabular-nums text-right"
                              />
                            </div>
                          </div>

                          {vErr && (
                            <p className="mt-1.5 text-[11px] font-semibold text-[var(--color-danger-text)]">
                              {vErr}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Optional Note */}
                <div>
                  <label className="block text-xs font-bold text-[var(--color-text-secondary)] mb-1">
                    নোট / চালান রেফারেন্স (ঐচ্ছিক)
                  </label>
                  <Input
                    type="text"
                    value={restockNote}
                    disabled={restockSubmitting}
                    onChange={(e) => setRestockNote(e.target.value)}
                    placeholder="যেমন: চালান #১২৩ বা সরবরাহকারীর নোট"
                    maxLength={120}
                    className="h-10 text-sm"
                  />
                </div>
              </div>

              {/* Modal Footer */}
              <div className="p-4 sm:p-5 border-t border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                {onOpenFullStockOps ? (
                  <button
                    type="button"
                    disabled={restockSubmitting}
                    onClick={() => {
                      const pid = restockTarget.id;
                      closeRestockModal();
                      onOpenFullStockOps(pid);
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer disabled:opacity-40"
                  >
                    <span>পূর্ণ Stock Operations-এ খুলুন</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <div />
                )}

                <div className="flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={closeRestockModal}
                    disabled={restockSubmitting}
                  >
                    বাতিল
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={restockSubmitting}
                    className="bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-bold min-w-[120px]"
                  >
                    {restockSubmitting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>
                          {restockProgress.total > 1
                            ? `সংরক্ষণ (${restockProgress.done}/${restockProgress.total})`
                            : 'সংরক্ষণ হচ্ছে...'}
                        </span>
                      </>
                    ) : (
                      <>
                        <PackagePlus className="w-3.5 h-3.5" />
                        <span>সংরক্ষণ</span>
                      </>
                    )}
                  </Button>
                </div>
              </div>
            </form>
          </div>
        )}
      </SafeModalPortal>
    </div>
  );
};

export default OutOfStockPanel;
