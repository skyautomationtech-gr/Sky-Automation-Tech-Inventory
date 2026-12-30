import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Barcode,
  Check,
  CheckCircle2,
  Clock,
  ImageOff,
  Loader2,
  Minus,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { Product, RolePermissionsMap, UserProfile } from '../types';
import {
  executeStockOperationTransaction,
  getProductById,
  getProductsPage,
} from '../firebase/db';
import { auth } from '../firebase/config';
import { matchesGlobalBrandFilter } from '../utils/subBrands';
import {
  canViewProductCost,
  formatVariantLabel,
  getActiveVariants,
  getVariantAvailableStock,
  resolveVariantCostPrice,
  resolveVariantReorderThreshold,
} from '../utils/productVariants';
import { normalizeProductImages } from '../utils/productImageUpload';
import { imgUrl } from '../utils/imgUrl';
import {
  ADJUST_REASON_PRESETS,
  SessionStockHistoryItem,
  StockOperationAction,
  StockOutReason,
  applyAdjustReasonPreset,
  buildStockOperationTransactionInput,
  computeLiveStockDeltaSummary,
  createSessionHistoryEntryFromResult,
  filterStockProductsByQuery,
  findProductAndVariantForEnterKey,
  formatStockTransactionErrorBn,
  formatSuccessSummaryBanner,
  getProductTotalRawStock,
  normalizeStockAction,
  pushRecentProductId,
  pushSessionHistoryItem,
  validateStockOperationForm,
} from '../utils/stockOperations';
import SafeModalPortal from './SafeModalPortal';
import { Button, Input } from '../design-system';

interface StockOperationsProps {
  products: Product[];
  user: UserProfile | null;
  rolePermissions?: RolePermissionsMap | null;
  onRefreshData?: () => Promise<void>;
  onProductMutated?: (product: Product, action: 'upsert' | 'remove') => void;
  initialAction?: string; // e.g. "in", "out", "adjust"
  onActionChange?: (action: StockOperationAction) => void;
  initialProductId?: string;
  globalBrandFilter?: string;
}

function StockProductThumb({
  product,
  sizeClass = 'w-10 h-10',
}: {
  product: Partial<Product>;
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
        {src ? <ImageOff className="w-4 h-4 opacity-70" /> : <Package className="w-4 h-4 opacity-70" />}
      </div>
    );
  }

  return (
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
      className={`${sizeClass} rounded-xl object-cover border border-[var(--color-border-subtle)] shrink-0`}
    />
  );
}

function formatDhakaTimeShort(ts: number): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

export default function StockOperations({
  products,
  user,
  rolePermissions,
  onRefreshData,
  onProductMutated,
  initialAction = 'in',
  onActionChange,
  initialProductId = '',
  globalBrandFilter = 'ALL',
}: StockOperationsProps) {
  const [lazyProducts, setLazyProducts] = useState<Product[]>([]);
  const [lazyLoading, setLazyLoading] = useState(false);
  const [lazyError, setLazyError] = useState<string | null>(null);
  const [retryLoadNonce, setRetryLoadNonce] = useState(0);

  const mergedProducts = useMemo(() => {
    const map = new Map<string, Product>();
    products.forEach((p) => {
      if (p?.id) map.set(p.id, p);
    });
    lazyProducts.forEach((p) => {
      if (p?.id && !map.has(p.id)) map.set(p.id, p);
    });
    return Array.from(map.values());
  }, [products, lazyProducts]);

  useEffect(() => {
    if (!auth?.currentUser || !user?.id) return;
    let cancelled = false;
    setLazyError(null);

    if (products.length === 0) {
      setLazyLoading(true);
      getProductsPage({ pageSize: 30, archived: false, status: 'approved' })
        .then((page) => {
          if (!cancelled && page.items.length > 0) {
            setLazyProducts((prev) => {
              const map = new Map<string, Product>(prev.map((x) => [x.id, x]));
              page.items.forEach((x) => map.set(x.id, x));
              return Array.from(map.values());
            });
          }
        })
        .catch((err: any) => {
          if (!cancelled) {
            setLazyError(err?.message || 'পণ্য তালিকা লোড করা যায়নি।');
          }
        })
        .finally(() => {
          if (!cancelled) setLazyLoading(false);
        });
    }

    if (initialProductId && !products.some((p) => p.id === initialProductId)) {
      getProductById(initialProductId)
        .then((prod) => {
          if (!cancelled && prod) {
            setLazyProducts((prev) => {
              const map = new Map<string, Product>(prev.map((x) => [x.id, x]));
              map.set(prod.id, prod);
              return Array.from(map.values());
            });
          }
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
    };
  }, [user?.id, products.length, initialProductId, retryLoadNonce]);

  const visibleProducts = useMemo(
    () =>
      mergedProducts.filter(
        (p) =>
          p.id === initialProductId ||
          !globalBrandFilter ||
          globalBrandFilter === 'ALL' ||
          matchesGlobalBrandFilter(p.subBrand, globalBrandFilter)
      ),
    [mergedProducts, globalBrandFilter, initialProductId]
  );

  const isStaff = user?.role === 'staff';
  const canViewCost =
    canViewProductCost(user, rolePermissions) &&
    (!isStaff || user?.permissionOverrides?.viewProductCost === true);

  // Action mode synced with route / sidebar
  const [activeAction, setActiveAction] = useState<StockOperationAction>(() =>
    normalizeStockAction(initialAction)
  );

  useEffect(() => {
    setActiveAction(normalizeStockAction(initialAction));
  }, [initialAction]);

  // Step 1: Searchable Combobox & Recent Products (session-only memory)
  const [selectedProductId, setSelectedProductId] = useState(initialProductId);
  const [selectedVariantId, setSelectedVariantId] = useState('');
  const [productQuery, setProductQuery] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [recentProductIds, setRecentProductIds] = useState<string[]>(() =>
    initialProductId ? [initialProductId] : []
  );

  // Step 2 & 3: Quantities, prices, reasons, notes
  const [qty, setQty] = useState<number | ''>('');
  const [costPrice, setCostPrice] = useState<number | ''>('');
  const [supplierName, setSupplierName] = useState('');
  const [refNo, setRefNo] = useState('');
  const [outReason, setOutReason] = useState<StockOutReason>('Sale');
  const [adjustNote, setAdjustNote] = useState('');
  const [selectedReasonPresetId, setSelectedReasonPresetId] = useState<string>('');
  const [physicalCount, setPhysicalCount] = useState<number | ''>('');

  // Step 4: Review confirmation modal & feedback states
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [error, setError] = useState('');
  const [successCard, setSuccessCard] = useState<{
    message: string;
    productId: string;
    variantId: string;
    productName: string;
  } | null>(null);
  const [sessionHistory, setSessionHistory] = useState<SessionStockHistoryItem[]>([]);

  // Double-click guard ref + loading
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  // Keyboard focus & combobox outside-click refs
  const comboboxRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const countInputRef = useRef<HTMLInputElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (comboboxRef.current && !comboboxRef.current.contains(e.target as Node)) {
        setIsSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const selectedProduct = useMemo(
    () => mergedProducts.find((p) => p.id === selectedProductId) || null,
    [mergedProducts, selectedProductId]
  );

  const availableVariants = useMemo(() => {
    if (!selectedProduct) return [];
    const active = getActiveVariants(selectedProduct);
    if (selectedVariantId && !active.some((v) => v.id === selectedVariantId)) {
      const pre = selectedProduct.variants.find((v) => v.id === selectedVariantId);
      return pre ? [...active, pre] : active;
    }
    return active;
  }, [selectedProduct, selectedVariantId]);

  const selectedVariant = useMemo(
    () => selectedProduct?.variants.find((v) => v.id === selectedVariantId) || null,
    [selectedProduct, selectedVariantId]
  );

  const recentProducts = useMemo(() => {
    return recentProductIds
      .map((id) => visibleProducts.find((p) => p.id === id))
      .filter((p): p is Product => Boolean(p));
  }, [recentProductIds, visibleProducts]);

  const filteredComboboxProducts = useMemo(
    () => filterStockProductsByQuery(visibleProducts, productQuery).slice(0, 30),
    [visibleProducts, productQuery]
  );

  useEffect(() => {
    setHighlightedIdx(0);
  }, [productQuery]);

  // Preserve original auto-variant selection and cost-price prefill behavior
  useEffect(() => {
    if (selectedProduct) {
      const active = getActiveVariants(selectedProduct);
      const nextVar =
        active.find((v) => v.id === selectedVariantId) || active[0] || selectedProduct.variants[0];
      if (nextVar && nextVar.id !== selectedVariantId) {
        setSelectedVariantId(nextVar.id);
      } else if (!nextVar) {
        setSelectedVariantId('');
      }
      if (canViewCost) {
        setCostPrice(resolveVariantCostPrice(selectedProduct, nextVar));
      } else {
        setCostPrice('');
      }
    } else {
      setSelectedVariantId('');
      setCostPrice('');
    }
  }, [selectedProductId, canViewCost]);

  useEffect(() => {
    if (selectedProduct && selectedVariant) {
      if (canViewCost) {
        setCostPrice(resolveVariantCostPrice(selectedProduct, selectedVariant));
      } else {
        setCostPrice('');
      }
    }
  }, [selectedVariantId, canViewCost]);

  const resetForm = () => {
    setSelectedProductId('');
    setSelectedVariantId('');
    setProductQuery('');
    setIsSearchOpen(false);
    setQty('');
    setCostPrice('');
    setSupplierName('');
    setRefNo('');
    setOutReason('Sale');
    setAdjustNote('');
    setSelectedReasonPresetId('');
    setPhysicalCount('');
    setError('');
  };

  const handleModeSwitch = (nextAction: StockOperationAction) => {
    setActiveAction(nextAction);
    setError('');
    setShowConfirmModal(false);
    onActionChange?.(nextAction);
  };

  const handlePickProduct = (product: Product, preferredVariantId?: string) => {
    setSelectedProductId(product.id);
    if (preferredVariantId) {
      setSelectedVariantId(preferredVariantId);
    } else {
      const active = getActiveVariants(product);
      const first = active[0] || product.variants[0];
      setSelectedVariantId(first?.id || '');
    }
    setRecentProductIds((prev) => pushRecentProductId(prev, product.id));
    setProductQuery('');
    setIsSearchOpen(false);
    setError('');
    setSuccessCard(null);
    window.requestAnimationFrame(() => {
      countInputRef.current?.focus();
    });
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setIsSearchOpen(true);
      setHighlightedIdx((prev) =>
        filteredComboboxProducts.length === 0
          ? 0
          : Math.min(filteredComboboxProducts.length - 1, prev + 1)
      );
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIsSearchOpen(true);
      setHighlightedIdx((prev) => Math.max(0, prev - 1));
      return;
    }
    if (e.key === 'Escape') {
      setIsSearchOpen(false);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const barcodeOrSkuHit = findProductAndVariantForEnterKey(visibleProducts, productQuery);
      if (barcodeOrSkuHit) {
        handlePickProduct(barcodeOrSkuHit.product, barcodeOrSkuHit.variantId);
        return;
      }
      const highlighted = filteredComboboxProducts[highlightedIdx];
      if (highlighted) {
        handlePickProduct(highlighted);
      }
    }
  };

  // Live stock context & constraints
  const currentVariantStock = selectedVariant ? Number(selectedVariant.stock) || 0 : 0;
  const reservedQty = selectedVariant ? Math.max(0, Number(selectedVariant.reservedQty) || 0) : 0;
  const availableVariantStock = selectedVariant ? getVariantAvailableStock(selectedVariant) : 0;

  const liveDelta = useMemo(
    () =>
      computeLiveStockDeltaSummary({
        action: activeAction,
        currentStock: currentVariantStock,
        inputValue: activeAction === 'adjust' ? physicalCount : qty,
      }),
    [activeAction, currentVariantStock, physicalCount, qty]
  );

  const isAdjustBelowReserved =
    activeAction === 'adjust' &&
    selectedVariant !== null &&
    typeof physicalCount === 'number' &&
    Number.isFinite(physicalCount) &&
    physicalCount < reservedQty;

  const isOutExceedsAvailable =
    activeAction === 'out' &&
    selectedVariant !== null &&
    typeof qty === 'number' &&
    Number.isFinite(qty) &&
    qty > availableVariantStock;

  const hasBlockingConstraint = isAdjustBelowReserved || isOutExceedsAvailable;

  const stepCountValue = (delta: number) => {
    setError('');
    if (activeAction === 'adjust') {
      const base =
        typeof physicalCount === 'number' && Number.isFinite(physicalCount)
          ? physicalCount
          : currentVariantStock;
      const next = Math.max(0, Math.min(1_000_000, Math.trunc(base) + delta));
      setPhysicalCount(next);
    } else {
      const base = typeof qty === 'number' && Number.isFinite(qty) ? qty : 0;
      const next = Math.max(1, Math.min(1_000_000, Math.trunc(base) + delta));
      setQty(next);
    }
  };

  const handleOpenReview = (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || submitting) return;
    setError('');
    setSuccessCard(null);

    const validation = validateStockOperationForm({
      action: activeAction,
      product: selectedProduct,
      variant: selectedVariant,
      qty,
      physicalCount,
      costPrice,
      canViewCost,
      adjustNote,
    });

    if (!validation.valid) {
      setError(validation.error || 'সঠিক তথ্য দিন।');
      if (
        activeAction === 'adjust' &&
        selectedProduct &&
        selectedVariant &&
        typeof physicalCount === 'number' &&
        physicalCount >= reservedQty &&
        !adjustNote.trim()
      ) {
        noteInputRef.current?.focus();
      }
      return;
    }

    setShowConfirmModal(true);
  };

  const handleConfirmExecute = async () => {
    if (submittingRef.current || submitting) return;
    if (!selectedProduct || !selectedVariant) return;

    const validation = validateStockOperationForm({
      action: activeAction,
      product: selectedProduct,
      variant: selectedVariant,
      qty,
      physicalCount,
      costPrice,
      canViewCost,
      adjustNote,
    });

    if (!validation.valid || validation.submittedQty === undefined) {
      setError(validation.error || 'সঠিক তথ্য দিন।');
      setShowConfirmModal(false);
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    const targetProduct = selectedProduct;
    const targetVariant = selectedVariant;
    const targetAction = activeAction;
    const noteText =
      targetAction === 'adjust'
        ? adjustNote.trim()
        : targetAction === 'out'
          ? outReason
          : supplierName.trim() || refNo.trim() || 'Purchase';

    try {
      const payload = buildStockOperationTransactionInput({
        productId: targetProduct.id,
        variantId: targetVariant.id,
        action: targetAction,
        submittedQty: validation.submittedQty,
        userId: user?.id || '',
        userName: user?.name || 'Operator',
        outReason,
        adjustNote,
        refNo,
        supplierName,
        parsedCost: validation.parsedCost,
        canViewCost,
      });

      const result = await executeStockOperationTransaction(payload);
      const updatedProduct = result.updatedProduct;

      setLazyProducts((prev) => {
        const exists = prev.some((p) => p.id === updatedProduct.id);
        return exists
          ? prev.map((p) => (p.id === updatedProduct.id ? updatedProduct : p))
          : [updatedProduct, ...prev];
      });
      onProductMutated?.(updatedProduct, 'upsert');

      setShowConfirmModal(false);
      setSuccessCard({
        message: formatSuccessSummaryBanner({
          productName: targetProduct.name,
          variantLabel: formatVariantLabel(targetVariant),
          beforeQty: result.beforeQty,
          afterQty: result.afterQty,
          qtyChange: result.qtyChange,
        }),
        productId: targetProduct.id,
        variantId: targetVariant.id,
        productName: targetProduct.name,
      });

      setSessionHistory((prev) =>
        pushSessionHistoryItem(
          prev,
          createSessionHistoryEntryFromResult({
            action: targetAction,
            product: targetProduct,
            variant: targetVariant,
            result,
            note: noteText,
          })
        )
      );

      resetForm();
    } catch (err: unknown) {
      setShowConfirmModal(false);
      setError(formatStockTransactionErrorBn(err));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const actionMeta =
    activeAction === 'in'
      ? {
          title: 'Stock In (ক্রয় / রিস্টক)',
          subtitle: 'নতুন কেনা বা আসা স্টক ইনভেন্টরিতে যোগ করুন',
          icon: <ArrowUpRight className="w-4 h-4 text-emerald-500 dark:text-emerald-300" />,
          badgeBg: 'bg-emerald-500/15 border-emerald-500/35 text-emerald-600 dark:text-emerald-300',
        }
      : activeAction === 'out'
        ? {
            title: 'Stock Out (বিক্রি / ক্ষতি / ফেরত)',
            subtitle: 'বিক্রি, ক্ষতিগ্রস্ত বা সরবরাহকারীর কাছে ফেরত স্টক কমান',
            icon: <ArrowDownRight className="w-4 h-4 text-rose-500 dark:text-rose-300" />,
            badgeBg: 'bg-rose-500/15 border-rose-500/35 text-rose-600 dark:text-rose-300',
          }
        : {
            title: 'Stock Adjustment (বাস্তব গণনা সমন্বয়)',
            subtitle: 'হাতে গুনে পাওয়া প্রকৃত সংখ্যার সাথে সিস্টেম স্টক মিলান',
            icon: <SlidersHorizontal className="w-4 h-4 text-[#b8860b] dark:text-[#d4af37]" />,
            badgeBg: 'bg-[#d4af37]/15 border-[#d4af37]/40 text-[#9a6f00] dark:text-[#d4af37]',
          };

  const step1Done = Boolean(selectedProduct && selectedVariant);
  const step2Done =
    step1Done &&
    liveDelta.hasValue &&
    !hasBlockingConstraint &&
    (activeAction === 'adjust'
      ? typeof physicalCount === 'number' && physicalCount >= 0
      : typeof qty === 'number' && qty > 0);

  return (
    <div className="w-full max-w-[640px] mx-auto space-y-4">
      {/* ACTION HEADER + UNIFIED MODE SWITCHER */}
      <div className="glass-surface rounded-2xl p-4 sm:p-5 border border-[var(--color-border-subtle)] bg-[var(--color-surface-card)] space-y-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${actionMeta.badgeBg}`}>
              {actionMeta.icon}
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-black text-[var(--color-text-primary)] leading-tight">
                {actionMeta.title}
              </h2>
              <p className="text-xs text-[var(--color-text-muted)]">{actionMeta.subtitle}</p>
            </div>
          </div>
        </div>

        {/* Mode Tabs (Stock In / Stock Out / Stock Adjustment) */}
        <div
          role="tablist"
          aria-label="Stock operation mode"
          className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeAction === 'in'}
            onClick={() => handleModeSwitch('in')}
            className={`px-2.5 py-2 rounded-lg text-xs font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
              activeAction === 'in'
                ? 'bg-[#0f172b] text-[#f8fafc] border border-emerald-400/50 shadow-xs'
                : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
            }`}
          >
            <ArrowUpRight className="w-3.5 h-3.5 text-emerald-400" />
            <span>Stock In</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeAction === 'out'}
            onClick={() => handleModeSwitch('out')}
            className={`px-2.5 py-2 rounded-lg text-xs font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
              activeAction === 'out'
                ? 'bg-[#0f172b] text-[#f8fafc] border border-rose-400/50 shadow-xs'
                : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
            }`}
          >
            <ArrowDownRight className="w-3.5 h-3.5 text-rose-400" />
            <span>Stock Out</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeAction === 'adjust'}
            onClick={() => handleModeSwitch('adjust')}
            className={`px-2.5 py-2 rounded-lg text-xs font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
              activeAction === 'adjust'
                ? 'bg-[#0f172b] text-[#f8fafc] border border-[#d4af37]/60 shadow-xs'
                : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#d4af37]" />
            <span>Adjustment</span>
          </button>
        </div>
      </div>

      {/* GREEN SUCCESS CARD WITH QUICK REPEAT BUTTONS */}
      {successCard && (
        <div className="rounded-2xl p-4 border border-[var(--color-success-border)] bg-[var(--color-success-bg)] text-[var(--color-success-text)] space-y-3 transition-opacity duration-200 motion-reduce:transition-none">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
            <div className="space-y-0.5 min-w-0">
              <p className="text-xs sm:text-sm font-black leading-snug">{successCard.message}</p>
              <p className="text-[11px] opacity-85">পরবর্তী ধাপের জন্য ফর্ম প্রস্তুত আছে।</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 pl-7">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                const sameProd = mergedProducts.find((p) => p.id === successCard.productId);
                if (sameProd) {
                  handlePickProduct(sameProd, successCard.variantId);
                } else {
                  setSuccessCard(null);
                  searchInputRef.current?.focus();
                }
              }}
              className="bg-[var(--color-surface-card)] text-xs font-bold"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>আবার একই পণ্য</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setSuccessCard(null);
                searchInputRef.current?.focus();
              }}
              className="text-xs font-bold"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>নতুন পণ্য</span>
            </Button>
          </div>
        </div>
      )}

      {/* ERROR BANNER */}
      {error && (
        <div className="rounded-2xl p-3.5 border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] text-xs sm:text-sm font-semibold flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* LOADING SKELETON / EMPTY / RETRY WHEN INITIAL PRODUCT LIST IS EMPTY */}
      {lazyLoading && visibleProducts.length === 0 ? (
        <div className="glass-surface rounded-2xl p-5 border border-[var(--color-border-subtle)] bg-[var(--color-surface-card)] space-y-4">
          <div className="h-5 w-40 rounded-md sm-skeleton" />
          <div className="h-11 w-full rounded-xl sm-skeleton" />
          <div className="grid grid-cols-2 gap-3">
            <div className="h-16 rounded-xl sm-skeleton" />
            <div className="h-16 rounded-xl sm-skeleton" />
          </div>
          <div className="h-10 w-full rounded-xl sm-skeleton" />
        </div>
      ) : (lazyError || visibleProducts.length === 0) && !selectedProduct ? (
        <div className="glass-surface rounded-2xl p-6 border border-[var(--color-border-subtle)] bg-[var(--color-surface-card)] text-center space-y-3">
          <Package className="w-8 h-8 mx-auto text-[var(--color-text-muted)] opacity-75" />
          <div className="space-y-1">
            <p className="text-sm font-bold text-[var(--color-text-primary)]">
              {lazyError ? 'পণ্য তালিকা লোড করতে সমস্যা হয়েছে' : 'কোনো সক্রিয় পণ্য পাওয়া যায়নি'}
            </p>
            <p className="text-xs text-[var(--color-text-muted)]">
              {lazyError || 'স্টক অপারেশন করার জন্য অন্তত একটি অনুমোদিত পণ্য প্রয়োজন।'}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setRetryLoadNonce((n) => n + 1);
              void onRefreshData?.();
            }}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>আবার চেষ্টা করুন</span>
          </Button>
        </div>
      ) : (
        /* MAIN SINGLE-COLUMN STEPPED FORM */
        <form
          onSubmit={handleOpenReview}
          className="glass-surface rounded-2xl p-4 sm:p-5 border border-[var(--color-border-subtle)] bg-[var(--color-surface-card)] space-y-5 relative"
        >
          {/* STEP 1: PRODUCT & VARIANT SELECTION */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className={`w-6 h-6 rounded-full text-xs font-black font-mono flex items-center justify-center ${
                    step1Done
                      ? 'bg-emerald-500 text-white'
                      : 'bg-[#0f172b] text-[#d4af37] border border-[#d4af37]/50'
                  }`}
                >
                  {step1Done ? <Check className="w-3.5 h-3.5" /> : '১'}
                </span>
                <h3 className="text-sm font-black text-[var(--color-text-primary)]">
                  ধাপ ১ — পণ্য ও ভ্যারিয়েন্ট বাছাই
                </h3>
              </div>

              {selectedProduct && (
                <button
                  type="button"
                  onClick={() => {
                    resetForm();
                    setSuccessCard(null);
                    window.requestAnimationFrame(() => searchInputRef.current?.focus());
                  }}
                  className="text-xs font-bold text-[#b8860b] dark:text-[#d4af37] hover:underline cursor-pointer"
                >
                  পণ্য বদলান
                </button>
              )}
            </div>

            {/* Searchable Combobox (Barcode-Enter supported) */}
            {!selectedProduct ? (
              <div ref={comboboxRef} className="space-y-2.5 relative">
                <div className="relative">
                  <Search className="w-4 h-4 text-[var(--color-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <Input
                    ref={searchInputRef}
                    type="text"
                    value={productQuery}
                    onFocus={() => setIsSearchOpen(true)}
                    onChange={(e) => {
                      setProductQuery(e.target.value);
                      setIsSearchOpen(true);
                    }}
                    onKeyDown={handleSearchKeyDown}
                    placeholder="নাম, SKU বা বারকোড স্ক্যান/লিখে Enter চাপুন..."
                    className="pl-9 pr-9 h-11 text-sm"
                    aria-label="পণ্য খুঁজুন বা বারকোড স্ক্যান করুন"
                    aria-expanded={isSearchOpen}
                    aria-autocomplete="list"
                  />
                  <Barcode className="w-4 h-4 text-[var(--color-text-muted)] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none opacity-70" />
                </div>

                {/* Recent 5 Products Quick Chips (in-memory only) */}
                {recentProducts.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-semibold text-[var(--color-text-muted)] mr-0.5">
                      সাম্প্রতিক:
                    </span>
                    {recentProducts.map((rp) => (
                      <button
                        key={rp.id}
                        type="button"
                        onClick={() => handlePickProduct(rp)}
                        className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-[var(--color-surface-muted)] hover:border-[#d4af37]/60 border border-[var(--color-border-subtle)] text-[var(--color-text-primary)] truncate max-w-[190px] cursor-pointer transition-colors"
                        title={`${rp.name} (${rp.sku})`}
                      >
                        {rp.name}
                      </button>
                    ))}
                  </div>
                )}

                {/* Search Results List */}
                {(isSearchOpen || productQuery.trim().length > 0) && (
                  <div
                    role="listbox"
                    className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-card)] shadow-xl max-h-64 overflow-y-auto divide-y divide-[var(--color-border-subtle)]"
                  >
                    {filteredComboboxProducts.length === 0 ? (
                      <div className="p-4 text-center text-xs text-[var(--color-text-muted)]">
                        &ldquo;{productQuery}&rdquo;-এর সাথে কোনো পণ্য মেলেনি।
                      </div>
                    ) : (
                      filteredComboboxProducts.map((prod, idx) => {
                        const rawStock = getProductTotalRawStock(prod);
                        const isHi = idx === highlightedIdx;
                        return (
                          <button
                            key={prod.id}
                            type="button"
                            role="option"
                            aria-selected={isHi}
                            onMouseEnter={() => setHighlightedIdx(idx)}
                            onClick={() => handlePickProduct(prod)}
                            className={`w-full px-3 py-2.5 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                              isHi
                                ? 'bg-[#d4af37]/12'
                                : 'hover:bg-[var(--color-surface-muted)]'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <StockProductThumb product={prod} sizeClass="w-9 h-9" />
                              <div className="min-w-0">
                                <p className="text-xs sm:text-sm font-bold text-[var(--color-text-primary)] truncate">
                                  {prod.name}
                                </p>
                                <p className="text-[11px] font-mono text-[var(--color-text-muted)] truncate">
                                  {prod.sku || 'No SKU'}
                                  {prod.brand ? ` · ${prod.brand}` : ''}
                                </p>
                              </div>
                            </div>
                            <span
                              className={`text-xs font-mono font-black tabular-nums shrink-0 px-2 py-0.5 rounded-md ${
                                rawStock <= 0
                                  ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]'
                                  : 'bg-[var(--color-surface-muted)] text-[var(--color-text-primary)]'
                              }`}
                            >
                              {rawStock} পিস
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            ) : (
              /* SELECTED PRODUCT SUMMARY + VARIANT CHIP/CARD PICKER */
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)]">
                  <div className="flex items-center gap-3 min-w-0">
                    <StockProductThumb product={selectedProduct} sizeClass="w-11 h-11" />
                    <div className="min-w-0">
                      <p className="text-sm font-black text-[var(--color-text-primary)] truncate">
                        {selectedProduct.name}
                      </p>
                      <p className="text-xs font-mono text-[var(--color-text-muted)] truncate">
                        {selectedProduct.sku || 'No SKU'} · মোট স্টক:{' '}
                        <span className="font-bold text-[var(--color-text-primary)] tabular-nums">
                          {getProductTotalRawStock(selectedProduct)} পিস
                        </span>
                      </p>
                    </div>
                  </div>
                </div>

                {/* Variant Picker Chips / Cards */}
                {availableVariants.length > 0 && (
                  <div className="space-y-1.5">
                    <label className="block text-xs font-bold text-[var(--color-text-secondary)]">
                      ভ্যারিয়েন্ট বাছাই করুন
                    </label>
                    <div
                      role="radiogroup"
                      aria-label="ভ্যারিয়েন্ট তালিকা"
                      className="grid grid-cols-1 sm:grid-cols-2 gap-2"
                    >
                      {availableVariants.map((v) => {
                        const isSel = v.id === selectedVariantId;
                        const vRes = Math.max(0, Number(v.reservedQty) || 0);
                        const vAvail = getVariantAvailableStock(v);
                        return (
                          <button
                            key={v.id}
                            type="button"
                            role="radio"
                            aria-checked={isSel}
                            onClick={() => {
                              setSelectedVariantId(v.id);
                              setError('');
                            }}
                            className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                              isSel
                                ? 'border-[#d4af37] bg-[#d4af37]/10 ring-1 ring-[#d4af37]/40'
                                : 'border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] hover:border-[#d4af37]/50'
                            }`}
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-[var(--color-text-primary)] truncate">
                                {formatVariantLabel(v)}
                              </p>
                              <p className="text-[10px] font-mono text-[var(--color-text-muted)] truncate">
                                {v.variantSku || 'Std'}
                                {vRes > 0 ? ` · রিজার্ভ: ${vRes}` : ''}
                                {v.inactive ? ' · নিষ্ক্রিয়' : ''}
                              </p>
                            </div>
                            <span
                              className={`text-xs font-mono font-black tabular-nums shrink-0 ${
                                vAvail <= 0
                                  ? 'text-[var(--color-danger-text)]'
                                  : 'text-[var(--color-text-primary)]'
                              }`}
                            >
                              {v.stock} পিস
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* STEP 2: STOCK INFO CARD + COUNT / QUANTITY + LIVE DELTA */}
          {selectedProduct && selectedVariant && (
            <section className="space-y-3.5 pt-4 border-t border-[var(--color-border-subtle)]">
              <div className="flex items-center gap-2">
                <span
                  className={`w-6 h-6 rounded-full text-xs font-black font-mono flex items-center justify-center ${
                    step2Done
                      ? 'bg-emerald-500 text-white'
                      : 'bg-[#0f172b] text-[#d4af37] border border-[#d4af37]/50'
                  }`}
                >
                  {step2Done ? <Check className="w-3.5 h-3.5" /> : '২'}
                </span>
                <h3 className="text-sm font-black text-[var(--color-text-primary)]">
                  ধাপ ২ —{' '}
                  {activeAction === 'adjust'
                    ? 'বাস্তব স্টক গণনা'
                    : activeAction === 'in'
                      ? 'রিস্টকের পরিমাণ'
                      : 'কমানোর পরিমাণ'}
                </h3>
              </div>

              {/* Inline Stock Context Card (replaces old side card) */}
              <div className="rounded-xl p-3.5 bg-[#0f172b] text-[#f8fafc] border border-[#d4af37]/30 space-y-2.5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-xs font-semibold text-slate-300">
                    সিস্টেমে বর্তমান স্টক
                  </span>
                  <span className="text-2xl font-black font-mono tabular-nums text-[#d4af37]">
                    {currentVariantStock.toLocaleString()} পিস
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-white/10 text-[11px]">
                  <div>
                    <span className="text-slate-400 block">রিজার্ভড (অর্ডারের জন্য আটকানো)</span>
                    <span className="font-mono font-bold tabular-nums text-amber-300">
                      {reservedQty.toLocaleString()} পিস
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">বিক্রয়যোগ্য উপলব্ধ</span>
                    <span className="font-mono font-bold tabular-nums text-slate-100">
                      {availableVariantStock.toLocaleString()} পিস
                    </span>
                  </div>
                  <div className="col-span-2 sm:col-span-1">
                    {activeAction === 'adjust' ? (
                      <>
                        <span className="text-slate-400 block">সর্বনিম্ন সম্ভাব্য</span>
                        <span className="font-mono font-bold tabular-nums text-slate-100">
                          {reservedQty.toLocaleString()} পিস
                        </span>
                      </>
                    ) : activeAction === 'out' ? (
                      <>
                        <span className="text-slate-400 block">সর্বোচ্চ Stock Out</span>
                        <span className="font-mono font-bold tabular-nums text-slate-100">
                          {availableVariantStock.toLocaleString()} পিস
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="text-slate-400 block">রিঅর্ডার সীমা</span>
                        <span className="font-mono font-bold tabular-nums text-slate-100">
                          {resolveVariantReorderThreshold(selectedProduct, selectedVariant)} পিস
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Numeric Input + Stepper */}
              <div className="space-y-2">
                <label className="block text-xs font-bold text-[var(--color-text-secondary)]">
                  {activeAction === 'adjust'
                    ? 'বাস্তবে গুনে পাওয়া সংখ্যা'
                    : activeAction === 'in'
                      ? 'যোগ করার পরিমাণ (পিস)'
                      : 'কমানোর পরিমাণ (পিস)'}
                </label>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => stepCountValue(-1)}
                    className="w-12 h-12 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] hover:border-[#d4af37] flex items-center justify-center text-[var(--color-text-primary)] cursor-pointer shrink-0"
                    aria-label="১ কমান"
                  >
                    <Minus className="w-4 h-4" />
                  </button>

                  <Input
                    ref={countInputRef}
                    type="number"
                    inputMode="numeric"
                    min={activeAction === 'adjust' ? 0 : 1}
                    max={1000000}
                    step={1}
                    value={activeAction === 'adjust' ? physicalCount : qty}
                    onChange={(e) => {
                      setError('');
                      const v = e.target.value;
                      if (activeAction === 'adjust') {
                        setPhysicalCount(v === '' ? '' : Number(v));
                      } else {
                        setQty(v === '' ? '' : Number(v));
                      }
                    }}
                    placeholder={activeAction === 'adjust' ? String(currentVariantStock) : '০'}
                    className="h-12 text-center text-lg font-mono font-black tabular-nums flex-1"
                    required
                  />

                  <button
                    type="button"
                    onClick={() => stepCountValue(1)}
                    className="w-12 h-12 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] hover:border-[#d4af37] flex items-center justify-center text-[var(--color-text-primary)] cursor-pointer shrink-0"
                    aria-label="১ বাড়ান"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Cost Price field for In/Out when canViewCost is true (preserves existing behavior) */}
              {activeAction !== 'adjust' && canViewCost && (
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-[var(--color-text-secondary)]">
                    ক্রয়মূল্য (৳)
                  </label>
                  <Input
                    type="number"
                    min={0}
                    step="any"
                    value={costPrice}
                    onChange={(e) =>
                      setCostPrice(e.target.value === '' ? '' : Number(e.target.value))
                    }
                    className="h-10 text-sm font-mono tabular-nums"
                    required
                  />
                  {activeAction === 'in' && (
                    <p className="text-[11px] text-[var(--color-text-muted)]">
                      পরিবর্তন করলে এই ভ্যারিয়েন্টের ক্রয়মূল্য আপডেট হবে।
                    </p>
                  )}
                </div>
              )}

              {/* LIVE DIFFERENCE & CONSTRAINT FEEDBACK */}
              {hasBlockingConstraint ? (
                <div className="rounded-xl p-3 border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] text-xs font-bold flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    {isAdjustBelowReserved
                      ? `নতুন স্টক রিজার্ভড সংখ্যা (${reservedQty} পিস)-এর নিচে নামতে পারবে না।`
                      : `বিক্রয়যোগ্য স্টক মাত্র ${availableVariantStock} পিস — এর বেশি Stock Out করা যাবে না।`}
                  </span>
                </div>
              ) : (
                liveDelta.hasValue && (
                  <div
                    className={`rounded-xl p-3 border text-xs flex items-center justify-between gap-2 font-mono tabular-nums ${
                      liveDelta.tone === 'increase'
                        ? 'bg-[var(--color-success-bg)] border-[var(--color-success-border)] text-[var(--color-success-text)]'
                        : liveDelta.tone === 'decrease'
                          ? 'bg-[var(--color-danger-bg)] border-[var(--color-danger-border)] text-[var(--color-danger-text)]'
                          : 'bg-[var(--color-surface-muted)] border-[var(--color-border-subtle)] text-[var(--color-text-secondary)]'
                    }`}
                  >
                    <span>
                      আগে: <strong>{liveDelta.beforeStock}</strong> → নতুন:{' '}
                      <strong>{liveDelta.afterStock}</strong> পিস
                    </span>
                    <span className="font-black text-sm">{liveDelta.labelBn}</span>
                  </div>
                )
              )}

              {activeAction === 'in' &&
                canViewCost &&
                typeof qty === 'number' &&
                qty > 0 &&
                typeof costPrice === 'number' &&
                costPrice >= 0 && (
                  <p className="text-[11px] font-mono tabular-nums text-[var(--color-text-muted)]">
                    মোট ক্রয়মূল্য: ৳{(costPrice * qty).toLocaleString()}
                  </p>
                )}
            </section>
          )}

          {/* STEP 3: REASON CHIPS / NOTES / SUPPLIER / REF */}
          {selectedProduct && selectedVariant && (
            <section className="space-y-3 pt-4 border-t border-[var(--color-border-subtle)]">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-full text-xs font-black font-mono flex items-center justify-center bg-[#0f172b] text-[#d4af37] border border-[#d4af37]/50">
                  ৩
                </span>
                <h3 className="text-sm font-black text-[var(--color-text-primary)]">
                  ধাপ ৩ —{' '}
                  {activeAction === 'adjust'
                    ? 'কারণ ও অডিট নোট'
                    : activeAction === 'in'
                      ? 'সরবরাহকারী ও চালান (ঐচ্ছিক)'
                      : 'Stock Out-এর কারণ ও রেফারেন্স'}
                </h3>
              </div>

              {activeAction === 'adjust' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-1.5">
                    {ADJUST_REASON_PRESETS.map((preset) => {
                      const active = selectedReasonPresetId === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => {
                            setSelectedReasonPresetId(preset.id);
                            setAdjustNote(applyAdjustReasonPreset(preset, adjustNote));
                            setError('');
                            noteInputRef.current?.focus();
                          }}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#0f172b] text-[#d4af37] border-[#d4af37]'
                              : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border-[var(--color-border-subtle)] hover:border-[#d4af37]/60'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-[var(--color-text-secondary)] mb-1">
                      কারণ / অডিট নোট (আবশ্যিক)
                    </label>
                    <Input
                      ref={noteInputRef}
                      type="text"
                      value={adjustNote}
                      onChange={(e) => {
                        setAdjustNote(e.target.value);
                        setError('');
                      }}
                      placeholder="যেমন: Physical audit — বাস্তব স্টক গণনার ভিত্তিতে সমন্বয়"
                      className="h-10 text-sm"
                      required
                    />
                  </div>
                </div>
              )}

              {activeAction === 'in' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-[var(--color-text-secondary)] mb-1">
                      সরবরাহকারীর নাম
                    </label>
                    <Input
                      type="text"
                      value={supplierName}
                      onChange={(e) => setSupplierName(e.target.value)}
                      placeholder="যেমন: Anker BD Importers"
                      className="h-10 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[var(--color-text-secondary)] mb-1">
                      চালান / রেফারেন্স নম্বর
                    </label>
                    <Input
                      type="text"
                      value={refNo}
                      onChange={(e) => setRefNo(e.target.value)}
                      placeholder="যেমন: PUR-789"
                      className="h-10 text-sm"
                    />
                  </div>
                </div>
              )}

              {activeAction === 'out' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-[var(--color-text-secondary)] mb-1">
                      Stock Out-এর কারণ
                    </label>
                    <select
                      value={outReason}
                      onChange={(e) => setOutReason(e.target.value as StockOutReason)}
                      className="w-full h-10 px-3 rounded-xl text-sm bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] focus:outline-hidden focus:ring-2 focus:ring-[var(--color-focus-ring)]/40"
                      required
                    >
                      <option value="Sale">Sale (বিক্রয়)</option>
                      <option value="Damage">Damage (ক্ষতিগ্রস্ত)</option>
                      <option value="Return">Return (সরবরাহকারীকে ফেরত)</option>
                      <option value="Gift/Sample">Gift / Sample</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[var(--color-text-secondary)] mb-1">
                      বিক্রয় / রেফারেন্স নম্বর
                    </label>
                    <Input
                      type="text"
                      value={refNo}
                      onChange={(e) => setRefNo(e.target.value)}
                      placeholder="যেমন: GZ-INV-204"
                      className="h-10 text-sm"
                    />
                  </div>
                </div>
              )}
            </section>
          )}

          {/* SUBMIT / REVIEW BUTTON */}
          <div className="pt-2">
            <Button
              type="submit"
              disabled={!step1Done || hasBlockingConstraint || submitting}
              className="w-full h-11 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-black text-sm shadow-[0_8px_22px_-8px_rgba(212,175,55,0.55)]"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>সংরক্ষণ হচ্ছে...</span>
                </>
              ) : (
                <span>পর্যালোচনা ও সংরক্ষণ</span>
              )}
            </Button>
          </div>
        </form>
      )}

      {/* IN-MEMORY SESSION LAST 5 OPERATIONS LIST */}
      {sessionHistory.length > 0 && (
        <div className="glass-surface rounded-2xl p-4 border border-[var(--color-border-subtle)] bg-[var(--color-surface-card)] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-black text-[var(--color-text-secondary)] flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-[#d4af37]" />
              <span>এই সেশনে করা শেষ {sessionHistory.length}টি স্টক লেনদেন</span>
            </h4>
          </div>

          <div className="divide-y divide-[var(--color-border-subtle)]">
            {sessionHistory.map((item) => (
              <div
                key={item.id}
                className="py-2 flex items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <p className="font-bold text-[var(--color-text-primary)] truncate">
                    {item.productName}
                    {item.variantLabel !== 'Default - Standard' && (
                      <span className="font-normal text-[var(--color-text-muted)]">
                        {' '}
                        ({item.variantLabel})
                      </span>
                    )}
                  </p>
                  <p className="text-[11px] text-[var(--color-text-muted)] truncate">
                    {item.note} · {formatDhakaTimeShort(item.timestamp)}
                  </p>
                </div>

                <div className="text-right font-mono tabular-nums shrink-0">
                  <span className="text-[var(--color-text-secondary)]">
                    {item.beforeQty} → {item.afterQty}
                  </span>{' '}
                  <span
                    className={`font-black ${
                      item.qtyChange > 0
                        ? 'text-[var(--color-success-text)]'
                        : item.qtyChange < 0
                          ? 'text-[var(--color-danger-text)]'
                          : 'text-[var(--color-text-muted)]'
                    }`}
                  >
                    ({item.qtyChange > 0 ? `+${item.qtyChange}` : item.qtyChange})
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* CENTERED REVIEW & CONFIRMATION MODAL (SafeModalPortal handles Android Back) */}
      <SafeModalPortal
        isOpen={Boolean(showConfirmModal && selectedProduct && selectedVariant)}
        onClose={() => {
          if (!submitting) setShowConfirmModal(false);
        }}
        title="স্টক লেনদেন নিশ্চিত করুন"
      >
        {showConfirmModal && selectedProduct && selectedVariant && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs"
            onClick={() => {
              if (!submitting) setShowConfirmModal(false);
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-2xl bg-[var(--color-surface-card)] border border-[var(--color-border-subtle)] shadow-2xl overflow-hidden"
            >
              <div className="p-4 sm:p-5 bg-[#0f172b] text-[#f8fafc] border-b border-white/10 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${actionMeta.badgeBg}`}>
                    {actionMeta.icon}
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-black truncate">লেনদেন পর্যালোচনা</h3>
                    <p className="text-[11px] text-slate-300 truncate">{actionMeta.title}</p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setShowConfirmModal(false)}
                  className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer disabled:opacity-40"
                  aria-label="বন্ধ করুন"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-4 sm:p-5 space-y-3 text-xs sm:text-sm">
                <div className="rounded-xl p-3 bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] space-y-1">
                  <p className="font-black text-[var(--color-text-primary)]">
                    {selectedProduct.name}
                  </p>
                  <p className="text-xs font-mono text-[var(--color-text-muted)]">
                    ভ্যারিয়েন্ট: {formatVariantLabel(selectedVariant)}
                    {selectedVariant.variantSku ? ` · ${selectedVariant.variantSku}` : ''}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2.5 font-mono tabular-nums">
                  <div className="rounded-xl p-3 border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)]">
                    <span className="text-[11px] text-[var(--color-text-muted)] block">
                      আগের → নতুন স্টক
                    </span>
                    <span className="text-sm sm:text-base font-black text-[var(--color-text-primary)]">
                      {liveDelta.beforeStock} → {liveDelta.afterStock} পিস
                    </span>
                  </div>
                  <div className="rounded-xl p-3 border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)]">
                    <span className="text-[11px] text-[var(--color-text-muted)] block">
                      পার্থক্য
                    </span>
                    <span
                      className={`text-sm sm:text-base font-black ${
                        liveDelta.tone === 'increase'
                          ? 'text-[var(--color-success-text)]'
                          : liveDelta.tone === 'decrease'
                            ? 'text-[var(--color-danger-text)]'
                            : 'text-[var(--color-text-secondary)]'
                      }`}
                    >
                      {liveDelta.labelBn}
                    </span>
                  </div>
                </div>

                <div className="rounded-xl p-3 border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] space-y-1 text-xs">
                  <span className="text-[var(--color-text-muted)] font-semibold block">
                    {activeAction === 'adjust'
                      ? 'কারণ / অডিট নোট:'
                      : activeAction === 'out'
                        ? 'Stock Out-এর কারণ:'
                        : 'সরবরাহকারী ও রেফারেন্স:'}
                  </span>
                  <p className="font-bold text-[var(--color-text-primary)] break-words">
                    {activeAction === 'adjust'
                      ? adjustNote.trim()
                      : activeAction === 'out'
                        ? `${outReason}${refNo.trim() ? ` (${refNo.trim()})` : ''}`
                        : [supplierName.trim(), refNo.trim()].filter(Boolean).join(' · ') ||
                          'সরাসরি Stock In'}
                  </p>
                </div>
              </div>

              <div className="p-4 sm:p-5 border-t border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] flex items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={submitting}
                  onClick={() => setShowConfirmModal(false)}
                >
                  বাতিল
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={submitting}
                  onClick={handleConfirmExecute}
                  className="bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-black min-w-[125px]"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>সংরক্ষণ হচ্ছে...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>নিশ্চিত করুন</span>
                    </>
                  )}
                </Button>
              </div>
            </div>
          </div>
        )}
      </SafeModalPortal>
    </div>
  );
}
