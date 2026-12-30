import React, { useState, useEffect } from 'react';
import { 
  ArrowUpRight, 
  ArrowDownRight, 
  SlidersHorizontal, 
  AlertCircle,
  Clock,
} from 'lucide-react';
import { Product, UserProfile, RolePermissionsMap } from '../types';
import {
  executeStockOperationTransaction,
  getVariantAvailableStock,
  getProductsPage,
  getProductById,
} from '../firebase/db';
import { auth } from '../firebase/config';
import { matchesGlobalBrandFilter } from '../utils/subBrands';
import {
  canViewProductCost,
  formatVariantLabel,
  getActiveVariants,
  resolveVariantCostPrice,
  resolveVariantReorderThreshold,
} from '../utils/productVariants';
import { getDhakaIsoDate } from '../utils/dhakaDate';

interface StockOperationsProps {
  products: Product[];
  user: UserProfile | null;
  rolePermissions?: RolePermissionsMap | null;
  onRefreshData?: () => Promise<void>;
  onProductMutated?: (product: Product, action: 'upsert' | 'remove') => void;
  initialAction?: string; // e.g. "in", "out", "adjust"
  onActionChange?: (action: 'in' | 'out' | 'adjust') => void;
  initialProductId?: string;
  globalBrandFilter?: string;
}

export default function StockOperations({
  products,
  user,
  rolePermissions,
  onRefreshData: _onRefreshData,
  onProductMutated,
  initialAction = 'in',
  onActionChange,
  initialProductId = '',
  globalBrandFilter = 'ALL',
}: StockOperationsProps) {
  const [lazyProducts, setLazyProducts] = useState<Product[]>([]);
  const mergedProducts = React.useMemo(() => {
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
    if (products.length === 0) {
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
        .catch(() => {});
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
  }, [user?.id, products.length, initialProductId]);

  const visibleProducts = React.useMemo(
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
  const canViewCost = canViewProductCost(user, rolePermissions) && (!isStaff || user?.permissionOverrides?.viewProductCost === true);

  const normalizeAction = (act?: string): 'in' | 'out' | 'adjust' => {
    if (act === 'in' || act === 'out' || act === 'adjust') return act;
    return 'in';
  };

  // Tabs for action selection
  const [activeAction, setActiveAction] = useState<'in' | 'out' | 'adjust'>(
    normalizeAction(initialAction)
  );

  useEffect(() => {
    setActiveAction(normalizeAction(initialAction));
  }, [initialAction]);

  // Selector choices
  const [selectedProductId, setSelectedProductId] = useState(initialProductId);
  const [selectedVariantId, setSelectedVariantId] = useState('');
  
  // Fields for Operations
  const [qty, setQty] = useState<number | ''>('');
  const [costPrice, setCostPrice] = useState<number | ''>('');
  const [supplierName, setSupplierName] = useState('');
  const [refNo, setRefNo] = useState('');
  const [dateStr, setDateStr] = useState(() => getDhakaIsoDate());
  
  // Reasons for out/adjust
  const [outReason, setOutReason] = useState<'Sale' | 'Damage' | 'Return' | 'Gift/Sample'>('Sale');
  const [adjustNote, setAdjustNote] = useState('');
  const [physicalCount, setPhysicalCount] = useState<number | ''>('');

  // Feedback states
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = React.useRef(false);

  // Pre-fill variant prices on selection
  const selectedProduct = mergedProducts.find(p => p.id === selectedProductId);
  const availableVariants = React.useMemo(() => {
    if (!selectedProduct) return [];
    const active = getActiveVariants(selectedProduct);
    if (selectedVariantId && !active.some(v => v.id === selectedVariantId)) {
      const pre = selectedProduct.variants.find(v => v.id === selectedVariantId);
      return pre ? [...active, pre] : active;
    }
    return active;
  }, [selectedProduct, selectedVariantId]);
  const selectedVariant = selectedProduct?.variants.find(v => v.id === selectedVariantId);

  useEffect(() => {
    if (selectedProduct) {
      const active = getActiveVariants(selectedProduct);
      const nextVar = active.find(v => v.id === selectedVariantId) || active[0] || selectedProduct.variants[0];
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
    setQty('');
    setCostPrice('');
    setSupplierName('');
    setRefNo('');
    setOutReason('Sale');
    setAdjustNote('');
    setPhysicalCount('');
    setError('');
  };

  const handleTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || submitting) return;
    setError('');
    setSuccess('');

    if (!selectedProductId || !selectedVariantId) {
      setError('অনুগ্রহ করে একটি পণ্য এবং নির্দিষ্ট ভ্যারিয়েন্ট নির্বাচন করুন।');
      return;
    }

    if (!selectedProduct || !selectedVariant) {
      setError('পণ্যের তথ্য সঠিক নয়।');
      return;
    }

    const MAX_STOCK_QTY = 1_000_000;
    let submittedQty = 0;

    if (activeAction === 'in' || activeAction === 'out') {
      if (qty === '' || typeof qty !== 'number' || !Number.isFinite(qty) || !Number.isInteger(qty) || qty <= 0) {
        setError('পরিমাণ অবশ্যই ০-এর বেশি পূর্ণসংখ্যা (integer) হতে হবে।');
        return;
      }
      if (qty > MAX_STOCK_QTY) {
        setError(`একবারে সর্বোচ্চ ${MAX_STOCK_QTY.toLocaleString()} পিস পর্যন্ত স্টক অপারেশন করা যাবে।`);
        return;
      }
      submittedQty = qty;
    } else {
      if (
        physicalCount === '' ||
        typeof physicalCount !== 'number' ||
        !Number.isFinite(physicalCount) ||
        !Number.isInteger(physicalCount) ||
        physicalCount < 0
      ) {
        setError('প্রকৃত স্টক সংখ্যা (Physical Count) অবশ্যই শূন্য বা ধনাত্মক পূর্ণসংখ্যা হতে হবে।');
        return;
      }
      if (physicalCount > MAX_STOCK_QTY) {
        setError(`সর্বোচ্চ ${MAX_STOCK_QTY.toLocaleString()} পিস পর্যন্ত স্টক সমন্বয় করা যাবে।`);
        return;
      }
      submittedQty = physicalCount;
    }

    const parsedCost =
      costPrice !== '' && !Number.isNaN(Number(costPrice)) && Number.isFinite(Number(costPrice))
        ? Number(costPrice)
        : undefined;
    if (activeAction === 'in' && canViewCost && parsedCost !== undefined && parsedCost < 0) {
      setError('ক্রয়মূল্য ঋণাত্মক হতে পারে না।');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);

    try {
      const result = await executeStockOperationTransaction({
        productId: selectedProduct.id,
        variantId: selectedVariant.id,
        action: activeAction,
        quantity: submittedQty,
        userId: user?.id || '',
        userName: user?.name || 'Operator',
        outReason,
        adjustNote,
        refNo: refNo || '',
        supplierName: activeAction === 'in' ? supplierName || '' : '',
        costPrice: parsedCost,
        updateCostPrice: activeAction === 'in' && canViewCost && parsedCost !== undefined && parsedCost >= 0,
      });

      const updatedProduct = result.updatedProduct;
      setLazyProducts((prev) => {
        const exists = prev.some((p) => p.id === updatedProduct.id);
        return exists
          ? prev.map((p) => (p.id === updatedProduct.id ? updatedProduct : p))
          : [updatedProduct, ...prev];
      });
      onProductMutated?.(updatedProduct, 'upsert');

      setSuccess(`Successfully executed inventory transaction! Stock updated (${result.beforeQty} → ${result.afterQty}).`);
      resetForm();
    } catch (err: any) {
      setError(err?.message || 'স্টক অপারেশন সম্পন্ন করা যায়নি।');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* SUCCESS / ERROR NOTIFICATIONS */}
      {success && (
        <div className="animate-fadeIn bg-[var(--color-success-bg)] border border-[var(--color-success-border)] text-[var(--color-success-text)] px-3.5 py-2.5 rounded-xl text-xs flex items-center gap-2">
          <CheckCircle2Icon className="shrink-0" />
          <p className="font-semibold">{success}</p>
        </div>
      )}

      {error && (
        <div className="animate-fadeIn bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] px-3.5 py-2.5 rounded-xl text-xs flex items-start gap-2">
          <AlertCircle size={15} className="shrink-0 mt-0.5" />
          <p className="font-medium">{error}</p>
        </div>
      )}

      {/* TRANSACTION FORMS */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Main Entry form card */}
        <div className="sm-stagger-item sm-glass-card lg:col-span-7 p-4 sm:p-5 rounded-2xl space-y-4 relative overflow-hidden">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px] bg-gradient-to-r from-transparent via-gold-500/60 to-transparent"
          />
          <h3 className="text-[13px] font-bold text-[var(--color-text-primary)] font-display flex items-center gap-2 pb-2 border-b border-[var(--color-border-subtle)]">
            {activeAction === 'in' && <ArrowUpRight size={16} className="text-[var(--color-success-text)]" />}
            {activeAction === 'out' && <ArrowDownRight size={16} className="text-[var(--color-danger-text)]" />}
            {activeAction === 'adjust' && <SlidersHorizontal size={15} className="text-[var(--color-warning-text)]" />}
            Create {activeAction === 'in' ? 'Stock IN (Purchase)' : activeAction === 'out' ? 'Stock OUT (Loss/Sale)' : 'Stock Adjustment'} Transaction
          </h3>

          <form onSubmit={handleTransaction} className="space-y-3.5">
            {/* Product selector */}
            <div>
              <label className="block text-[11.5px] font-semibold text-[var(--color-text-secondary)]">
                Select Product
              </label>
              <div className="flex gap-2">
                <select
                  value={selectedProductId}
                  onChange={(e) => setSelectedProductId(e.target.value)}
                  className="mt-1 w-full h-9 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl px-2.5 text-xs text-[var(--color-input-text)] focus:outline-hidden focus:ring-2 focus:ring-[var(--color-focus-ring)]/40 focus:border-[var(--color-focus-ring)] transition-colors"
                  required
                >
                  <option value="">-- Choose Gadget --</option>
                  {visibleProducts.map(p => (
                    <option key={p.id} value={p.id}>{p.name} [{p.sku}]</option>
                  ))}
                </select>
              </div>
            </div>

            {/* Variant selector */}
            {selectedProduct && (
              <div>
                <label className="block text-[11.5px] font-semibold text-[var(--color-text-secondary)]">
                  Product Variant Color & Model
                </label>
                <select
                  value={selectedVariantId}
                  onChange={(e) => setSelectedVariantId(e.target.value)}
                  className="mt-1 w-full h-9 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl px-2.5 text-xs text-[var(--color-input-text)] focus:outline-hidden focus:ring-2 focus:ring-[var(--color-focus-ring)]/40 focus:border-[var(--color-focus-ring)] transition-colors"
                  required
                >
                  <option value="">-- Choose Variant --</option>
                  {availableVariants.map(v => {
                    const avail = getVariantAvailableStock(v);
                    const res = Number(v.reservedQty) || 0;
                    const label = formatVariantLabel(v);
                    return (
                      <option key={v.id} value={v.id}>
                        {label}{v.variantSku ? ` [${v.variantSku}]` : ''} (Avail: {avail} / Total: {v.stock}{res > 0 ? ` / Reserved: ${res}` : ''}{v.inactive ? ' • Inactive' : ''})
                      </option>
                    );
                  })}
                </select>
                {selectedVariant && (Number(selectedVariant.reservedQty) || 0) > 0 && (
                  <p className="mt-1.5 text-[11px] font-semibold text-[var(--color-warning-text)] bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] rounded-lg px-2.5 py-1.5 tabular-nums">
                    Total: {selectedVariant.stock} • Reserved for Pre-Orders: {selectedVariant.reservedQty} • Available for Stock OUT: {getVariantAvailableStock(selectedVariant)}
                  </p>
                )}
              </div>
            )}

            {/* Input for STOCK IN & OUT */}
            {activeAction !== 'adjust' ? (
              <div className={`grid gap-3 ${canViewCost ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'}`}>
                <div>
                  <label className="block text-[11.5px] font-semibold text-[var(--color-text-secondary)]">
                    Quantity (Units)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="1000000"
                    step="1"
                    value={qty}
                    onChange={(e) => setQty(e.target.value === '' ? '' : Number(e.target.value))}
                    className="mt-1 w-full h-9 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl px-3 text-xs tabular-nums text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:ring-2 focus:ring-[var(--color-focus-ring)]/40 focus:border-[var(--color-focus-ring)]"
                    required
                  />
                </div>
                {canViewCost && (
                  <div>
                    <label className="block text-[11.5px] font-semibold text-[var(--color-text-secondary)]">
                      Purchase Cost Price (৳)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={costPrice}
                      onChange={(e) => setCostPrice(e.target.value === '' ? '' : Number(e.target.value))}
                      className="mt-1 w-full h-9 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl px-3 text-xs tabular-nums text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:ring-2 focus:ring-[var(--color-focus-ring)]/40 focus:border-[var(--color-focus-ring)]"
                      required
                    />
                    {activeAction === 'in' && (
                      <p className="text-[10.5px] text-[var(--color-text-muted)] mt-1">
                        Updates this variant&apos;s purchase price when changed.
                      </p>
                    )}
                  </div>
                )}
              </div>
            ) : (
              /* Input for ADJUSTMENT */
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="bg-[var(--color-surface-muted)]/55 p-2.5 rounded-xl border border-[var(--color-border-subtle)] text-center font-mono">
                  <p className="text-[10.5px] text-[var(--color-text-muted)]">Current Stock</p>
                  <p className="text-sm font-bold text-[var(--color-text-primary)] mt-0.5 tabular-nums">
                    {selectedVariant ? `${selectedVariant.stock} units` : 'N/A'}
                  </p>
                </div>
                <div>
                  <label className="block text-[11.5px] font-semibold text-[var(--color-text-secondary)]">
                    Actual Physical Count
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="1000000"
                    step="1"
                    value={physicalCount}
                    onChange={(e) => setPhysicalCount(e.target.value === '' ? '' : Number(e.target.value))}
                    className="mt-1 w-full h-9 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl px-3 text-xs tabular-nums text-[var(--color-input-text)] focus:outline-hidden focus:ring-2 focus:ring-[var(--color-focus-ring)]/40 focus:border-[var(--color-focus-ring)]"
                    required
                  />
                </div>
              </div>
            )}

            {/* Specific fields depending on Action type */}
            {activeAction === 'in' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11.5px] font-semibold text-[var(--color-text-secondary)]">
                    Supplier Name
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Anker BD Importers"
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                    className="mt-1 w-full h-9 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl px-3 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:ring-2 focus:ring-[var(--color-focus-ring)]/40 focus:border-[var(--color-focus-ring)]"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-semibold text-[var(--color-text-secondary)]">
                    Reference Number (Invoice)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. PUR-789"
                    value={refNo}
                    onChange={(e) => setRefNo(e.target.value)}
                    className="mt-1 w-full h-9 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl px-3 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:ring-2 focus:ring-[var(--color-focus-ring)]/40 focus:border-[var(--color-focus-ring)]"
                  />
                </div>
              </div>
            )}

            {activeAction === 'out' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11.5px] font-semibold text-[var(--color-text-secondary)]">
                    Reason for Stock OUT
                  </label>
                  <select
                    value={outReason}
                    onChange={(e) => setOutReason(e.target.value as any)}
                    className="mt-1 w-full h-9 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl px-2.5 text-xs text-[var(--color-input-text)] focus:outline-hidden focus:ring-2 focus:ring-[var(--color-focus-ring)]/40 focus:border-[var(--color-focus-ring)]"
                    required
                  >
                    <option value="Sale">Sale (Standard retail)</option>
                    <option value="Damage">Damage (Faulty unit)</option>
                    <option value="Return">Return to Manufacturer</option>
                    <option value="Gift/Sample">Gift / Sample Distribution</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11.5px] font-semibold text-[var(--color-text-secondary)]">
                    Sales / Reference #
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. GZ-INV-204"
                    value={refNo}
                    onChange={(e) => setRefNo(e.target.value)}
                    className="mt-1 w-full h-9 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl px-3 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:ring-2 focus:ring-[var(--color-focus-ring)]/40 focus:border-[var(--color-focus-ring)]"
                  />
                </div>
              </div>
            )}

            {activeAction === 'adjust' && (
              <div>
                <label className="block text-[11.5px] font-semibold text-[var(--color-text-secondary)]">
                  Audit Note / Reason
                </label>
                <input
                  type="text"
                  placeholder="e.g. Discrepancy from June physical audit"
                  value={adjustNote}
                  onChange={(e) => setAdjustNote(e.target.value)}
                  className="mt-1 w-full h-9 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl px-3 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:ring-2 focus:ring-[var(--color-focus-ring)]/40 focus:border-[var(--color-focus-ring)]"
                  required
                />
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="sm-btn-press w-full bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-bold py-2.5 rounded-xl text-xs shadow-[0_8px_22px_-8px_rgba(212,175,55,0.55)] flex justify-center items-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {submitting ? 'Updating Inventory Records...' : 'Execute Transaction Log'}
            </button>
          </form>
        </div>

        {/* Interactive Info card column */}
        <div
          style={{ '--sm-delay': '60ms' } as React.CSSProperties}
          className="sm-stagger-item sm-glass-card lg:col-span-5 p-4 sm:p-5 rounded-2xl space-y-3.5 sticky top-4"
        >
          <h4 className="text-[12px] font-bold text-[var(--color-text-secondary)] flex items-center gap-1.5 pb-2 border-b border-[var(--color-border-subtle)]">
            <Clock size={14} className="text-gold-500" />
            Dynamic Context Check
          </h4>
          {selectedProduct && selectedVariant ? (
            <div className="space-y-3">
              <div className="p-3.5 bg-[var(--color-surface-muted)]/45 rounded-xl border border-[var(--color-border-subtle)] space-y-1.5">
                <span className="text-[10.5px] font-semibold text-[var(--color-app-gold-hover)]">
                  Active Target Selected
                </span>
                <h5 className="text-sm font-bold text-[var(--color-text-primary)] font-display">{selectedProduct.name}</h5>
                <p className="text-[11px] font-mono text-[var(--color-text-muted)]">
                  Variant: {formatVariantLabel(selectedVariant)}
                  {selectedVariant.variantSku ? ` • ${selectedVariant.variantSku}` : ''}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-center">
                <div className="p-3 bg-[var(--color-surface-muted)]/45 rounded-xl border border-[var(--color-border-subtle)]">
                  <p className="text-[10.5px] text-[var(--color-text-muted)]">Live Stock</p>
                  <p className="text-base font-black text-[var(--color-text-primary)] mt-0.5 font-mono tabular-nums">{selectedVariant.stock} pcs</p>
                </div>
                <div className="p-3 bg-[var(--color-surface-muted)]/45 rounded-xl border border-[var(--color-border-subtle)]">
                  <p className="text-[10.5px] text-[var(--color-text-muted)]">Reorder Alert</p>
                  <p className="text-base font-black text-[var(--color-text-primary)] mt-0.5 font-mono tabular-nums">{resolveVariantReorderThreshold(selectedProduct, selectedVariant)} pcs</p>
                </div>
              </div>

              {activeAction === 'in' && typeof qty === 'number' && qty > 0 && (
                <div className="p-3.5 bg-[var(--color-success-bg)] border border-[var(--color-success-border)] rounded-xl space-y-1 text-[var(--color-success-text)] text-xs">
                  <p className="font-bold">Summary of proposed transaction:</p>
                  <p className="tabular-nums">• Stock will increase from <span className="font-bold">{selectedVariant.stock}</span> to <span className="font-bold">{selectedVariant.stock + qty}</span> units.</p>
                  {canViewCost && typeof costPrice === 'number' && (
                    <p className="tabular-nums">• Total investment cost of ৳<span className="font-bold">{(costPrice * qty).toLocaleString()}</span> will be recorded.</p>
                  )}
                </div>
              )}

              {activeAction === 'out' && typeof qty === 'number' && qty > 0 && (
                <div className="p-3.5 bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] rounded-xl space-y-1 text-[var(--color-danger-text)] text-xs">
                  <p className="font-bold">Summary of proposed transaction:</p>
                  <p className="tabular-nums">• Stock will decrease from <span className="font-bold">{selectedVariant.stock}</span> to <span className="font-bold">{selectedVariant.stock - qty}</span> units.</p>
                  <p>• Reason logged as: <span className="font-bold font-mono">{outReason}</span></p>
                </div>
              )}
            </div>
          ) : (
            <div className="text-center py-8 text-[var(--color-text-muted)]">
              <p className="text-xs max-w-xs mx-auto leading-relaxed">
                Select a target gadget product and variant to display dynamic pre-transaction calculations and safety constraints.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// Simple icons inside
function CheckCircle2Icon(props: any) {
  return (
    <svg
      {...props}
      xmlns="http://www.w3.org/2000/svg"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="text-[var(--color-success-text)] shrink-0"
    >
      <path d="M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}
