import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  Check,
  ChevronDown,
  ChevronUp,
  Coins,
  Edit3,
  Eye,
  MoreHorizontal,
  Package,
  Trash2,
  X,
} from 'lucide-react';
import type { Product } from '../types';
import {
  formatPriceRange,
  getActiveVariants,
  getProductCostPriceRange,
  getProductSellingPriceRange,
} from '../utils/productVariants';
import { buildCategoryPathLabel } from '../utils/productImageUpload';
import {
  formatBDTPlain,
  getLastCategorySegment,
  getProductStockVisual,
  getProductVariantRows,
} from '../utils/productsCatalogUi';
import ProductImage from './ProductImage';
import { Button } from '../design-system';

export interface ProductsCatalogFeedProps {
  products: Product[];
  allFilteredCount: number;
  viewMode: 'table' | 'grid';
  loading: boolean;
  canViewCost: boolean;
  isAdminOrOwner: boolean;
  isStaff: boolean;
  userRole?: string;
  hasActiveFilters: boolean;
  onClearFilters: () => void;
  selectedProductId?: string | null;
  selectedProductIds: string[];
  onToggleSelectProduct: (id: string, checked: boolean) => void;
  onToggleSelectAllFiltered: (checked: boolean) => void;
  expandedId: string | null;
  onToggleExpand: (id: string) => void;
  onViewOverview: (product: Product) => void;
  onEditProduct: (product: Product) => void;
  onArchiveProduct: (product: Product) => void;
  onDeleteProduct: (product: Product) => void;
  onStartInlineEdit: (product: Product, e: React.MouseEvent) => void;
  inlineEditProductId: string | null;
  inlineStock: number;
  inlinePrice: number;
  onChangeInlineStock: (val: number) => void;
  onChangeInlinePrice: (val: number) => void;
  onSaveInlineEdit: (product: Product, e: React.MouseEvent) => void;
  onCancelInlineEdit: () => void;
  renderSubBrandBadge: (code?: string | null, withLogo?: boolean) => React.ReactNode;
}

const VARIANT_STATUS_CLASS: Record<string, string> = {
  active:
    'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]',
  low:
    'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]',
  out:
    'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]',
  inactive:
    'bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] border-[var(--color-border-primary)]',
};

export const ProductsCatalogFeed: React.FC<ProductsCatalogFeedProps> = ({
  products,
  allFilteredCount,
  viewMode,
  loading,
  canViewCost,
  isAdminOrOwner,
  isStaff,
  userRole,
  hasActiveFilters,
  onClearFilters,
  selectedProductId,
  selectedProductIds,
  onToggleSelectProduct,
  onToggleSelectAllFiltered,
  expandedId,
  onToggleExpand,
  onViewOverview,
  onEditProduct,
  onArchiveProduct,
  onDeleteProduct,
  onStartInlineEdit,
  inlineEditProductId,
  inlineStock,
  inlinePrice,
  onChangeInlineStock,
  onChangeInlinePrice,
  onSaveInlineEdit,
  onCancelInlineEdit,
  renderSubBrandBadge,
}) => {
  const [openActionMenuId, setOpenActionMenuId] = useState<string | null>(null);
  const actionMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openActionMenuId) return;
    const handleOutside = (e: MouseEvent) => {
      if (actionMenuRef.current && !actionMenuRef.current.contains(e.target as Node)) {
        setOpenActionMenuId(null);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenActionMenuId(null);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [openActionMenuId]);

  const canDelete = userRole === 'admin' || userRole === 'superadmin';
  const allSelected = allFilteredCount > 0 && selectedProductIds.length === allFilteredCount;

  if (loading && products.length === 0) {
    return (
      <div className="space-y-2.5">
        {viewMode === 'grid' ? (
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-4">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
              <div key={i} className="h-[290px] rounded-2xl sm-skeleton" />
            ))}
          </div>
        ) : (
          [1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className="h-[88px] rounded-2xl sm-skeleton" />
          ))
        )}
      </div>
    );
  }

  if (products.length === 0) {
    return (
      <div className="sm-glass-card rounded-3xl py-12 px-6 flex flex-col items-center text-center max-w-md mx-auto">
        <div className="w-14 h-14 rounded-2xl fin-badge-gold flex items-center justify-center mb-3.5">
          <Package size={26} />
        </div>
        <h3 className="text-[15px] font-bold text-[var(--color-text-primary)]">
          {hasActiveFilters ? 'কিছু পাওয়া যায়নি' : 'কোনো পণ্য পাওয়া যায়নি'}
        </h3>
        <p className="mt-1 text-[13px] text-[var(--color-text-muted)]">
          {hasActiveFilters
            ? 'এই ফিল্টার বা সার্চে কোনো পণ্য মেলেনি। শর্ত বদলে বা মুছে আবার দেখুন।'
            : 'এখনো কোনো সক্রিয় পণ্য ক্যাটালগে যুক্ত হয়নি।'}
        </p>
        {hasActiveFilters && (
          <Button
            variant="secondary"
            size="sm"
            onClick={onClearFilters}
            className="mt-4 sm-btn-press"
          >
            ফিল্টার মুছুন
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      {/* Subtle Select-All Bar (preserves multi-select capability without heavy table header) */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-2">
        <label className="inline-flex items-center gap-2 text-[12px] font-medium text-[var(--color-text-secondary)] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={allSelected}
            onChange={(e) => onToggleSelectAllFiltered(e.target.checked)}
            className="rounded border-[var(--color-border-primary)] text-amber-500 focus:ring-amber-500 cursor-pointer size-3.5"
          />
          <span>
            সব বাছাই করুন ({allFilteredCount})
          </span>
        </label>
        {loading && (
          <span className="text-[11px] font-medium text-[var(--color-text-muted)]">
            হালনাগাদ হচ্ছে...
          </span>
        )}
      </div>

      {viewMode === 'grid' ? (
        /* GRID VIEW (Transactions visual language + crisp 4:3 card images) */
        <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5 sm:gap-4">
          {products.map((product, idx) => {
            const activeVars = getActiveVariants(product);
            const stockVis = getProductStockVisual(product);
            const sellRange = getProductSellingPriceRange(product);
            const costRange = getProductCostPriceRange(product);
            const baseProfit = sellRange.min - costRange.min;
            const fullCatPath = buildCategoryPathLabel(product) || product.category || '';
            const shortCat = getLastCategorySegment(fullCatPath);

            return (
              <div
                key={product.id}
                style={{ '--sm-delay': `${Math.min(idx * 18, 160)}ms` } as React.CSSProperties}
                onClick={() => onViewOverview(product)}
                className={`sm-glass-card fin-card-hover sm-stagger-item rounded-2xl overflow-hidden flex flex-col justify-between cursor-pointer ${
                  selectedProductId === product.id
                    ? 'border-gold-500 ring-1 ring-gold-500/50'
                    : ''
                }`}
              >
                {/* Thin Top Colored Rail matching stock tone */}
                <div aria-hidden="true" className={`h-1 w-full ${stockVis.railClass}`} />

                <div className="p-2.5 sm:p-3 flex flex-col flex-1 justify-between gap-2.5">
                  <div>
                    {/* 4:3 Image Container */}
                    <div className="aspect-[4/3] w-full rounded-xl overflow-hidden bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] relative mb-2.5">
                      <ProductImage
                        product={product}
                        preset="card"
                        wrapperClassName="relative w-full h-full block"
                        imgClassName="w-full h-full object-cover transition-transform duration-200 hover:scale-[1.03] motion-reduce:transition-none motion-reduce:transform-none"
                        fallbackClassName="w-full h-full bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-muted)]"
                        showCountBadge
                      />

                      <div
                        className="absolute top-2 left-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={selectedProductIds.includes(product.id)}
                          onChange={(e) => onToggleSelectProduct(product.id, e.target.checked)}
                          aria-label={`${product.name} বাছাই`}
                          className="rounded border-[var(--color-border-primary)] text-amber-500 focus:ring-amber-500 cursor-pointer size-4 bg-[var(--color-surface-card)]/90"
                        />
                      </div>

                      <div className="absolute top-2 right-2">
                        {renderSubBrandBadge(product.subBrand)}
                      </div>

                      <div className="absolute bottom-2 left-2 flex flex-wrap gap-1 max-w-[calc(100%-3rem)]">
                        <span
                          className={`inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold border backdrop-blur-md shadow-xs tabular-nums ${stockVis.chipClass}`}
                        >
                          {stockVis.availQty <= 0
                            ? stockVis.reservedQty > 0
                              ? '0 avail'
                              : 'Out'
                            : stockVis.chipLabel}
                        </span>
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold bg-[#0f172b]/80 text-[#f8fafc] border border-white/15 tabular-nums">
                          {activeVars.length} {activeVars.length === 1 ? 'var' : 'vars'}
                        </span>
                      </div>
                    </div>

                    {/* Brand & SKU */}
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--color-text-muted)] mb-1">
                      <span className="truncate" title={fullCatPath}>
                        {product.brand || shortCat || '—'}
                      </span>
                      <span className="font-mono text-[10.5px] shrink-0 truncate max-w-[55%]">
                        {product.sku}
                      </span>
                    </div>

                    {/* Title (2 lines max) */}
                    <h4
                      title={product.name}
                      className="text-[13px] sm:text-[13.5px] font-semibold text-[var(--color-text-primary)] line-clamp-2 leading-snug min-h-[36px]"
                    >
                      {product.name}
                    </h4>

                    {stockVis.isLow && stockVis.availQty > 0 && (
                      <p className="mt-1 text-[10.5px] font-semibold text-[var(--color-warning-text)]">
                        Reorder Alert
                      </p>
                    )}

                    {/* Pricing */}
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 mt-2">
                      <span className="text-[14px] sm:text-[15px] font-mono font-bold tabular-nums text-[var(--color-text-primary)]">
                        {formatPriceRange(sellRange)}
                      </span>
                      {canViewCost && (
                        <span className="text-[10.5px] font-mono tabular-nums text-[var(--color-text-muted)]">
                          {sellRange.isRange || costRange.isRange
                            ? `Cost: ${formatPriceRange(costRange)}`
                            : `Profit: ${formatBDTPlain(baseProfit)}`}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Card Actions */}
                  <div
                    className="grid grid-cols-2 gap-1.5 pt-2 border-t border-[var(--color-border-subtle)]"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => onEditProduct(product)}
                      className="sm-btn-press h-[34px] inline-flex items-center justify-center gap-1 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] border border-[var(--color-border-subtle)] text-[11.5px] font-semibold cursor-pointer"
                    >
                      <Edit3 size={13} />
                      <span>এডিট</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onViewOverview(product)}
                      className="sm-btn-press h-[34px] inline-flex items-center justify-center gap-1 rounded-xl fin-badge-gold text-[11.5px] font-semibold cursor-pointer"
                    >
                      <Eye size={13} />
                      <span>বিস্তারিত</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* CARD-ROW LIST VIEW (Transactions visual language: rail + thumb + info + right metrics + collapsible variants) */
        <div className="space-y-2">
          {products.map((product, rowIdx) => {
            const activeVars = getActiveVariants(product);
            const stockVis = getProductStockVisual(product);
            const sellRange = getProductSellingPriceRange(product);
            const costRange = getProductCostPriceRange(product);
            const isExpanded = expandedId === product.id;
            const isInlineEditing = inlineEditProductId === product.id;
            const isSelected = selectedProductId === product.id;
            const fullCatPath = buildCategoryPathLabel(product) || product.category || '';
            const shortCat = getLastCategorySegment(fullCatPath);
            const variantRows = isExpanded ? getProductVariantRows(product, canViewCost) : [];

            return (
              <div
                key={product.id}
                style={{ '--sm-delay': `${Math.min(rowIdx * 18, 160)}ms` } as React.CSSProperties}
                className={`sm-glass-card fin-card-hover sm-stagger-item rounded-2xl transition-colors ${
                  isSelected ? 'border-gold-500/60 ring-1 ring-gold-500/35' : ''
                } ${openActionMenuId === product.id ? 'relative z-20' : 'overflow-hidden'}`}
              >
                {/* Main Row */}
                <div
                  role="button"
                  tabIndex={0}
                  aria-expanded={isExpanded}
                  onClick={() => {
                    if (!isInlineEditing) onToggleExpand(product.id);
                  }}
                  onKeyDown={(e) => {
                    if (isInlineEditing) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onToggleExpand(product.id);
                    }
                  }}
                  className="w-full text-left flex items-stretch gap-2.5 sm:gap-3 p-3 sm:px-4 sm:py-3 cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-gold-500"
                >
                  {/* Colored Status Rail */}
                  <span
                    aria-hidden="true"
                    className={`w-1.5 rounded-full shrink-0 my-0.5 ${stockVis.railClass}`}
                  />

                  {/* Checkbox */}
                  <div
                    className="flex items-center shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      checked={selectedProductIds.includes(product.id)}
                      onChange={(e) => onToggleSelectProduct(product.id, e.target.checked)}
                      aria-label={`${product.name} বাছাই`}
                      className="rounded border-[var(--color-border-primary)] text-amber-500 focus:ring-amber-500 cursor-pointer size-4"
                    />
                  </div>

                  {/* 56px Thumbnail with hover preview & +N count chip */}
                  <div
                    className="flex items-center shrink-0"
                    onClick={(e) => {
                      e.stopPropagation();
                      onViewOverview(product);
                    }}
                    title="ছবি ও বিস্তারিত দেখুন"
                  >
                    <ProductImage
                      product={product}
                      preset="thumb"
                      wrapperClassName="relative w-14 h-14 rounded-xl overflow-hidden shrink-0 border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] shadow-2xs hover:border-gold-500/60 transition-colors"
                      showCountBadge
                      enableHoverPreview
                    />
                  </div>

                  {/* Center Content: Name (2 lines), SKU, Chip row */}
                  <div className="flex-1 min-w-0 flex flex-col justify-center gap-1">
                    <div className="flex flex-col gap-0.5 min-w-0">
                      <span
                        title={product.name}
                        className="text-[13.5px] sm:text-[14px] font-semibold text-[var(--color-text-primary)] line-clamp-2 leading-snug"
                      >
                        {product.name}
                      </span>
                      <span className="text-[11.5px] font-mono text-[var(--color-text-muted)] truncate">
                        {product.sku}
                      </span>
                    </div>

                    {/* Chips Row */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                      {product.brand && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md font-medium fin-surface-subtle text-[var(--color-text-secondary)] border truncate max-w-[140px]">
                          {product.brand}
                        </span>
                      )}
                      {shortCat && (
                        <span
                          title={fullCatPath}
                          className="inline-flex items-center px-2 py-0.5 rounded-md font-medium fin-surface-subtle text-[var(--color-text-muted)] border truncate max-w-[150px]"
                        >
                          {shortCat}
                        </span>
                      )}
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md font-mono font-bold bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] tabular-nums">
                        {activeVars.length} {activeVars.length === 1 ? 'var' : 'vars'}
                      </span>
                      {renderSubBrandBadge(product.subBrand, true)}
                      {product.deletionStatus === 'pending_approval' && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md font-bold bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)]">
                          Deletion Pending
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Right Side: Stock + Price + Cost + Chevron + Actions */}
                  <div className="flex items-center gap-2 sm:gap-3 shrink-0 self-center">
                    {isInlineEditing ? (
                      <div
                        className="flex flex-col sm:flex-row items-end sm:items-center gap-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-center gap-1">
                          <span className="text-[10.5px] font-mono text-[var(--color-text-muted)]">Qty</span>
                          <input
                            type="number"
                            value={inlineStock}
                            onChange={(e) => onChangeInlineStock(Number(e.target.value))}
                            className="w-16 bg-[var(--color-input-bg)] text-[var(--color-input-text)] border border-gold-500 rounded-lg px-1.5 py-1 text-xs font-mono font-bold text-right"
                          />
                        </div>
                        <div className="flex items-center gap-1">
                          <span className="text-[10.5px] font-mono text-[var(--color-text-muted)]">৳</span>
                          <input
                            type="number"
                            value={inlinePrice}
                            onChange={(e) => onChangeInlinePrice(Number(e.target.value))}
                            className="w-20 bg-[var(--color-input-bg)] text-[var(--color-input-text)] border border-gold-500 rounded-lg px-1.5 py-1 text-xs font-mono font-bold text-right"
                          />
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={(e) => onSaveInlineEdit(product, e)}
                            title="সংরক্ষণ করুন"
                            className="w-7 h-7 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 inline-flex items-center justify-center cursor-pointer"
                          >
                            <Check size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={onCancelInlineEdit}
                            title="বাতিল"
                            className="w-7 h-7 rounded-lg bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] inline-flex items-center justify-center cursor-pointer"
                          >
                            <X size={14} />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {/* Stock Chip (Desktop/Tablet) */}
                        <div className="hidden sm:flex flex-col items-end min-w-[84px]">
                          <span
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-lg text-[11.5px] font-mono font-bold border tabular-nums whitespace-nowrap ${stockVis.chipClass}`}
                          >
                            {stockVis.chipLabel}
                          </span>
                          {stockVis.reservedQty > 0 && (
                            <span
                              title={(product.reservedForPreOrders || [])
                                .map((r) => `${r.preOrderNumber}: ${r.qty}`)
                                .join(', ')}
                              className="text-[10px] font-mono text-[var(--color-warning-text)] mt-0.5 tabular-nums whitespace-nowrap"
                            >
                              T:{stockVis.totalQty} · R:{stockVis.reservedQty}
                            </span>
                          )}
                          {stockVis.isLow && stockVis.availQty > 0 && (
                            <span className="text-[10px] font-semibold text-[var(--color-warning-text)] mt-0.5 whitespace-nowrap">
                              Reorder Alert
                            </span>
                          )}
                        </div>

                        {/* Price & Cost */}
                        <div className="flex flex-col items-end min-w-[78px] sm:min-w-[104px]">
                          <span className="text-[13.5px] sm:text-[14.5px] font-mono font-bold tabular-nums text-[var(--color-text-primary)] whitespace-nowrap">
                            {formatPriceRange(sellRange)}
                          </span>
                          {canViewCost && (
                            <span className="text-[10.5px] font-mono tabular-nums text-[var(--color-text-muted)] whitespace-nowrap">
                              Cost: {formatPriceRange(costRange)}
                            </span>
                          )}
                          {/* Compact Stock chip on small phone */}
                          <span
                            className={`sm:hidden mt-1 inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold border tabular-nums whitespace-nowrap ${stockVis.chipClass}`}
                          >
                            {stockVis.chipLabel}
                          </span>
                        </div>

                        {/* Desktop Action Icons */}
                        <div
                          className="hidden md:flex items-center gap-0.5 pl-1 border-l border-[var(--color-border-subtle)]"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={(e) => onStartInlineEdit(product, e)}
                            title={
                              (product.variants || []).length > 1 && isAdminOrOwner
                                ? 'Set Variant Prices'
                                : 'Quick Price & Stock Edit (Inline)'
                            }
                            aria-label="ভ্যারিয়েন্ট দাম বা কুইক এডিট"
                            className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-[var(--color-success-text)] hover:bg-[var(--color-success-bg)] cursor-pointer transition-colors"
                          >
                            <Coins size={15} />
                          </button>
                          <button
                            type="button"
                            onClick={() => onEditProduct(product)}
                            title="Edit Product"
                            aria-label="Edit Product"
                            className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] cursor-pointer transition-colors"
                          >
                            <Edit3 size={15} />
                          </button>
                          {!isStaff && (
                            <button
                              type="button"
                              onClick={() => onArchiveProduct(product)}
                              title="Archive Product"
                              aria-label="Archive Product"
                              className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-warning-text)] hover:bg-[var(--color-warning-bg)] cursor-pointer transition-colors"
                            >
                              <Archive size={15} />
                            </button>
                          )}
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => onDeleteProduct(product)}
                              title={
                                userRole === 'superadmin'
                                  ? 'Permanently Delete Product'
                                  : 'Submit Deletion Request'
                              }
                              aria-label="Delete Product"
                              className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)] cursor-pointer transition-colors"
                            >
                              <Trash2 size={15} />
                            </button>
                          )}
                        </div>

                        {/* Mobile "⋯" Actions Menu */}
                        <div
                          className="md:hidden relative"
                          ref={openActionMenuId === product.id ? actionMenuRef : undefined}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setOpenActionMenuId((prev) =>
                                prev === product.id ? null : product.id
                              )
                            }
                            aria-haspopup="menu"
                            aria-expanded={openActionMenuId === product.id}
                            aria-label="আরও অ্যাকশন"
                            className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] cursor-pointer"
                          >
                            <MoreHorizontal size={16} />
                          </button>

                          {openActionMenuId === product.id && (
                            <div
                              role="menu"
                              className="sm-dropdown-enter absolute right-0 mt-1.5 w-48 sm-glass-card rounded-2xl shadow-2xl border border-[var(--glass-border)] py-1 z-40"
                            >
                              <button
                                type="button"
                                role="menuitem"
                                onClick={(e) => {
                                  setOpenActionMenuId(null);
                                  onStartInlineEdit(product, e);
                                }}
                                className="w-full px-3 py-2 text-left text-xs font-semibold text-[var(--color-success-text)] hover:bg-[var(--color-surface-muted)] flex items-center gap-2 cursor-pointer"
                              >
                                <Coins size={14} />
                                <span>
                                  {(product.variants || []).length > 1 && isAdminOrOwner
                                    ? 'ভ্যারিয়েন্ট দাম'
                                    : 'কুইক দাম/স্টক'}
                                </span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setOpenActionMenuId(null);
                                  onEditProduct(product);
                                }}
                                className="w-full px-3 py-2 text-left text-xs font-semibold text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] flex items-center gap-2 cursor-pointer"
                              >
                                <Edit3 size={14} />
                                <span>এডিট</span>
                              </button>
                              {!isStaff && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setOpenActionMenuId(null);
                                    onArchiveProduct(product);
                                  }}
                                  className="w-full px-3 py-2 text-left text-xs font-semibold text-[var(--color-warning-text)] hover:bg-[var(--color-surface-muted)] flex items-center gap-2 cursor-pointer"
                                >
                                  <Archive size={14} />
                                  <span>আর্কাইভ</span>
                                </button>
                              )}
                              {canDelete && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setOpenActionMenuId(null);
                                    onDeleteProduct(product);
                                  }}
                                  className="w-full px-3 py-2 text-left text-xs font-semibold text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)] flex items-center gap-2 cursor-pointer border-t border-[var(--color-border-subtle)]"
                                >
                                  <Trash2 size={14} />
                                  <span>মুছুন</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Expand Chevron */}
                        <span className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--color-text-muted)] fin-surface-subtle border shrink-0">
                          {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {/* Collapsible Inline Variant Drawer (Strictly In-Memory Data) */}
                {isExpanded && (
                  <div className="border-t border-[var(--color-border-subtle)] fin-surface-subtle px-3.5 sm:px-5 py-3 space-y-3 sm-page-enter rounded-b-2xl">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[var(--color-text-muted)]">
                        <span>
                          ভ্যারিয়েন্ট তালিকা:{' '}
                          <strong className="font-mono text-[var(--color-text-primary)] tabular-nums">
                            {variantRows.length}
                          </strong>
                        </span>
                        {fullCatPath && (
                          <span className="truncate max-w-[300px]" title={fullCatPath}>
                            ক্যাটেগরি: <span className="text-[var(--color-text-secondary)]">{fullCatPath}</span>
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => onStartInlineEdit(product, e)}
                          className="sm-btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-[11.5px] font-semibold bg-[var(--color-surface-card)] text-[var(--color-text-primary)] border border-[var(--color-border-primary)] hover:bg-[var(--color-surface-card-hover)] cursor-pointer"
                        >
                          <Coins size={12} className="text-[var(--color-success-text)]" />
                          <span>
                            {(product.variants || []).length > 1 && isAdminOrOwner
                              ? 'ভ্যারিয়েন্ট দাম'
                              : 'কুইক এডিট'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onViewOverview(product)}
                          className="sm-btn-press inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-[11.5px] font-semibold fin-badge-gold cursor-pointer"
                        >
                          <Eye size={13} />
                          <span>বিস্তারিত দেখুন</span>
                        </button>
                      </div>
                    </div>

                    {variantRows.length === 0 ? (
                      <div className="rounded-xl border fin-surface-elevated px-3 py-3 text-xs text-[var(--color-text-muted)] text-center">
                        কোনো ভ্যারিয়েন্ট রেকর্ড পাওয়া যায়নি।
                      </div>
                    ) : (
                      <div className="rounded-xl border fin-surface-elevated divide-y divide-[var(--color-border-subtle)] overflow-hidden">
                        {variantRows.map((vr) => (
                          <div
                            key={vr.id}
                            className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[12px]"
                          >
                            <div className="flex items-center gap-2.5 min-w-0 flex-1">
                              <ProductImage
                                src={vr.thumbUrl}
                                alt={vr.label}
                                preset="thumb"
                                wrapperClassName="relative w-8 h-8 rounded-lg overflow-hidden shrink-0 border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)]"
                                showInitialsFallback={false}
                              />
                              <div className="min-w-0">
                                <div className="font-semibold text-[var(--color-text-primary)] truncate">
                                  {vr.label}
                                </div>
                                <div className="font-mono text-[10.5px] text-[var(--color-text-muted)] truncate">
                                  {vr.sku}
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 sm:gap-3 shrink-0 font-mono tabular-nums text-[11.5px]">
                              <span className="font-bold text-[var(--color-text-primary)] whitespace-nowrap">
                                {vr.reservedQty > 0
                                  ? `${vr.availQty}/${vr.stock} pcs`
                                  : `${vr.stock} pcs`}
                              </span>
                              <span className="font-bold text-[var(--color-text-primary)] whitespace-nowrap">
                                {formatBDTPlain(vr.sellingPrice)}
                              </span>
                              {canViewCost && vr.costPrice !== null && (
                                <span className="text-[10.5px] text-[var(--color-text-muted)] whitespace-nowrap">
                                  Cost: {formatBDTPlain(vr.costPrice)}
                                </span>
                              )}
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-sans font-semibold border whitespace-nowrap ${
                                  VARIANT_STATUS_CLASS[vr.status]
                                }`}
                              >
                                {vr.statusLabel}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default ProductsCatalogFeed;
