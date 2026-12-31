import React, { useState, useMemo } from 'react';
import SafeModalPortal from './SafeModalPortal';
import { Product, OrderItem, SubBrand, CompanySettings } from '../types';
import { formatBrandBadgeMeta } from '../utils/subBrands';
import { 
  ShoppingCart, 
  Plus, 
  Minus, 
  Trash2, 
  ArrowRight, 
  Image as ImageIcon, 
  Search, 
  Zap, 
  Filter, 
  X, 
  ShoppingBag, 
  CheckCircle2,
  Eye,
  ChevronLeft,
  ChevronRight,
  Layers
} from 'lucide-react';
import { getProductAvailableStock, getVariantAvailableStock } from '../firebase/db';
import {
  doesProductMatchQuery,
  formatVariantLabel,
  getActiveVariants,
  isVariantLowStock,
  resolveVariantCostPrice,
  resolveVariantSellingPrice,
} from '../utils/productVariants';
import ProductImage from './ProductImage';
import { getProductImageSet } from '../utils/productImageHelpers';

interface CatalogItemSelectionProps {
  products: Product[];
  orderItems: OrderItem[];
  setOrderItems: React.Dispatch<React.SetStateAction<OrderItem[]>>;
  onNext: () => void;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
}

export default function CatalogItemSelection({
  products,
  orderItems,
  setOrderItems,
  onNext,
  subBrands,
  companySettings,
}: CatalogItemSelectionProps) {
  // Local state for product selections: productId -> { color?, model?, variantId, qty }
  const [selections, setSelections] = useState<Record<string, { color?: string; model?: string; variantId: string; qty: number }>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [selectedBrand, setSelectedBrand] = useState<string>('All');
  const [isMobileCartOpen, setIsMobileCartOpen] = useState(false);
  const [addedNotification, setAddedNotification] = useState<string | null>(null);

  // Product Detail Modal state
  const [detailModalProduct, setDetailModalProduct] = useState<Product | null>(null);
  const [modalImageIndex, setModalImageIndex] = useState(0);

  // Extract unique categories & brands for filtering
  const categories = useMemo(() => {
    const set = new Set<string>();
    products.forEach(p => {
      if (p.category) set.add(p.category);
    });
    return ['All', ...Array.from(set)];
  }, [products]);

  const brands = useMemo(() => {
    const set = new Set<string>();
    products.forEach(p => {
      if (p.brand) set.add(p.brand);
    });
    return ['All', ...Array.from(set)];
  }, [products]);

  // Filter products by search, category, and brand
  const filteredProducts = useMemo(() => {
    return products.filter(p => {
      const matchesSearch = doesProductMatchQuery(p, searchQuery);
      const matchesCategory = selectedCategory === 'All' || p.category === selectedCategory;
      const matchesBrand = selectedBrand === 'All' || p.brand === selectedBrand;
      const matchesStockStatus = p.stockStatus !== 'out_of_stock' && getProductAvailableStock(p) > 0;
      return matchesSearch && matchesCategory && matchesBrand && matchesStockStatus;
    });
  }, [products, searchQuery, selectedCategory, selectedBrand]);

  // Helper to get selection state for a product (uses active variants)
  const getSelection = (product: Product) => {
    const availVariants = getActiveVariants(product);
    const current = selections[product.id];
    if (current) {
      if (availVariants.length === 0 || availVariants.some(v => v.id === current.variantId)) {
        return current;
      }
      const fallback = availVariants[0];
      return {
        color: fallback?.color || '',
        model: fallback?.model || '',
        variantId: fallback?.id || 'no-variant',
        qty: current.qty || 1
      };
    }

    const firstVariant = availVariants[0];
    return {
      color: firstVariant?.color || '',
      model: firstVariant?.model || '',
      variantId: firstVariant?.id || 'no-variant',
      qty: 1
    };
  };

  const updateSelection = (productId: string, updates: Partial<{ color: string; model: string; variantId: string; qty: number }>) => {
    setSelections(prev => {
      const existing = prev[productId] || { variantId: '', qty: 1 };
      return {
        ...prev,
        [productId]: { ...existing, ...updates }
      };
    });
  };

  // Color selection update
  const handleColorSelect = (product: Product, color: string) => {
    const sel = getSelection(product);
    const targetModel = sel.model;
    const availVariants = getActiveVariants(product);

    const matchedVariant = availVariants.find(v => v.color === color && (!targetModel || v.model === targetModel)) ||
                           availVariants.find(v => v.color === color) ||
                           availVariants[0];

    updateSelection(product.id, {
      color,
      model: matchedVariant?.model || targetModel,
      variantId: matchedVariant?.id || 'no-variant'
    });
  };

  // Model selection update
  const handleModelSelect = (product: Product, model: string) => {
    const sel = getSelection(product);
    const targetColor = sel.color;
    const availVariants = getActiveVariants(product);

    const matchedVariant = availVariants.find(v => v.model === model && (!targetColor || v.color === targetColor)) ||
                           availVariants.find(v => v.model === model) ||
                           availVariants[0];

    updateSelection(product.id, {
      model,
      color: matchedVariant?.color || targetColor,
      variantId: matchedVariant?.id || 'no-variant'
    });
  };

  // Unified variant selection
  const handleVariantSelect = (product: Product, variantId: string) => {
    const variant = getActiveVariants(product).find(v => v.id === variantId);
    if (variant) {
      updateSelection(product.id, {
        variantId: variant.id,
        color: variant.color || '',
        model: variant.model || ''
      });
    }
  };

  // Quantity stepper (respects available stock excluding reserved pre-order units)
  const handleQtyChange = (product: Product, delta: number) => {
    const sel = getSelection(product);
    const availVariants = getActiveVariants(product);
    const variant = availVariants.find(v => v.id === sel.variantId) || availVariants[0];
    const maxAvail = variant ? getVariantAvailableStock(variant) : getProductAvailableStock(product);
    const requested = sel.qty + delta;
    if (delta > 0 && maxAvail > 0 && requested > maxAvail) {
      const reserved = variant ? (Number(variant.reservedQty) || 0) : (Number(product.reservedQty) || 0);
      setAddedNotification(`Max ${maxAvail} available${reserved > 0 ? ` (${reserved} reserved for pre-orders)` : ''}`);
      setTimeout(() => setAddedNotification(null), 2500);
    }
    const newQty = Math.max(1, maxAvail > 0 ? Math.min(maxAvail, requested) : requested);
    updateSelection(product.id, { qty: newQty });
  };

  // Add to Cart
  const handleAddToCart = (product: Product) => {
    const sel = getSelection(product);
    const availVariants = getActiveVariants(product);
    const variant = availVariants.find(v => v.id === sel.variantId) || availVariants[0];
    const maxAvail = variant ? getVariantAvailableStock(variant) : getProductAvailableStock(product);
    const reserved = variant ? (Number(variant.reservedQty) || 0) : (Number(product.reservedQty) || 0);

    const vLabel = variant ? formatVariantLabel(variant) : 'Standard';
    const vId = variant ? variant.id : 'no-variant';

    const existingInCart = orderItems.find(item => item.productId === product.id && item.variantId === vId)?.qty || 0;
    if (maxAvail <= 0 || existingInCart + sel.qty > maxAvail) {
      const remaining = Math.max(0, maxAvail - existingInCart);
      setAddedNotification(
        remaining === 0
          ? `Cannot add: 0 available (${reserved} reserved for pre-orders)`
          : `Only ${remaining} more unit(s) available (${reserved} reserved for pre-orders)`
      );
      setTimeout(() => setAddedNotification(null), 3000);
      return;
    }

    const resolvedUnitPrice = resolveVariantSellingPrice(product, variant);
    const resolvedCostPrice = resolveVariantCostPrice(product, variant);
    const newItem: OrderItem = {
      productId: product.id,
      variantId: vId,
      ...(variant?.variantSku ? { variantSku: variant.variantSku } : {}),
      productName: product.name,
      variantLabel: vLabel,
      qty: sel.qty,
      unitPrice: resolvedUnitPrice,
      costPrice: resolvedCostPrice,
    };

    setOrderItems(prev => {
      const existingIdx = prev.findIndex(item => item.productId === newItem.productId && item.variantId === newItem.variantId);
      if (existingIdx >= 0) {
        const copy = [...prev];
        copy[existingIdx] = { ...copy[existingIdx], qty: copy[existingIdx].qty + newItem.qty };
        return copy;
      }
      return [...prev, newItem];
    });

    updateSelection(product.id, { qty: 1 });
    setAddedNotification(`Added ${sel.qty}x ${product.name} (${vLabel})`);
    setTimeout(() => setAddedNotification(null), 2500);
  };

  // Buy Now (Fast Single/Direct Checkout)
  const handleBuyNow = (product: Product) => {
    const sel = getSelection(product);
    const availVariants = getActiveVariants(product);
    const variant = availVariants.find(v => v.id === sel.variantId) || availVariants[0];
    const maxAvail = variant ? getVariantAvailableStock(variant) : getProductAvailableStock(product);
    const reserved = variant ? (Number(variant.reservedQty) || 0) : (Number(product.reservedQty) || 0);

    const vLabel = variant ? formatVariantLabel(variant) : 'Standard';
    const vId = variant ? variant.id : 'no-variant';

    const existingInCart = orderItems.find(item => item.productId === product.id && item.variantId === vId)?.qty || 0;
    if (maxAvail <= 0 || existingInCart + sel.qty > maxAvail) {
      const remaining = Math.max(0, maxAvail - existingInCart);
      setAddedNotification(
        remaining === 0
          ? `Cannot buy: 0 available (${reserved} reserved for pre-orders)`
          : `Only ${remaining} unit(s) available (${reserved} reserved for pre-orders)`
      );
      setTimeout(() => setAddedNotification(null), 3000);
      return;
    }

    const resolvedUnitPrice = resolveVariantSellingPrice(product, variant);
    const resolvedCostPrice = resolveVariantCostPrice(product, variant);
    const newItem: OrderItem = {
      productId: product.id,
      variantId: vId,
      ...(variant?.variantSku ? { variantSku: variant.variantSku } : {}),
      productName: product.name,
      variantLabel: vLabel,
      qty: sel.qty,
      unitPrice: resolvedUnitPrice,
      costPrice: resolvedCostPrice,
    };

    setOrderItems(prev => {
      const existingIdx = prev.findIndex(item => item.productId === newItem.productId && item.variantId === newItem.variantId);
      if (existingIdx >= 0) {
        const copy = [...prev];
        copy[existingIdx] = { ...copy[existingIdx], qty: copy[existingIdx].qty + newItem.qty };
        return copy;
      }
      return [...prev, newItem];
    });

    onNext();
  };

  const updateCartQty = (index: number, delta: number) => {
    setOrderItems(prev => {
      const copy = [...prev];
      const item = copy[index];
      const newQty = item.qty + delta;
      if (newQty < 1) return copy;
      if (delta > 0) {
        const prod = products.find(p => p.id === item.productId);
        const variant = prod?.variants?.find(v => v.id === item.variantId);
        if (prod) {
          const maxAvail = variant ? getVariantAvailableStock(variant) : getProductAvailableStock(prod);
          if (newQty > maxAvail) {
            const reserved = variant ? (Number(variant.reservedQty) || 0) : (Number(prod.reservedQty) || 0);
            setAddedNotification(`Max ${maxAvail} unit(s) available${reserved > 0 ? ` (${reserved} reserved for pre-orders)` : ''}`);
            setTimeout(() => setAddedNotification(null), 2500);
            return copy;
          }
        }
      }
      copy[index].qty = newQty;
      return copy;
    });
  };

  const removeCartItem = (index: number) => {
    setOrderItems(prev => prev.filter((_, i) => i !== index));
  };

  const clearCart = () => {
    setOrderItems([]);
  };

  const orderTotal = orderItems.reduce((sum, item) => sum + (item.unitPrice * item.qty), 0);
  const totalItemCount = orderItems.reduce((sum, item) => sum + item.qty, 0);

  return (
    <div className="flex flex-col lg:flex-row gap-3 items-start relative min-h-[500px]">

      {/* Toast Notification */}
      {addedNotification && (
        <div className="fixed bottom-4 right-4 z-50 sm-glass-card border border-gold-500/40 px-3.5 py-2.5 rounded-xl shadow-2xl flex items-center gap-2 sm-modal-enter">
          <CheckCircle2 size={16} className="text-gold-500 shrink-0" />
          <span className="text-xs font-semibold text-[var(--color-text-primary)]">{addedNotification}</span>
        </div>
      )}

      {/* Main Catalog View */}
      <div className="flex-1 w-full space-y-3 min-w-0">

        {/* Page Title & Subtitle */}
        <div className="flex items-center justify-between pb-2 border-b border-[var(--color-border-primary)]">
          <div>
            <h1 className="text-[19px] font-bold text-[var(--color-text-primary)] leading-tight">
              Product Catalog
            </h1>
            <p className="text-[11px] text-[var(--color-text-secondary)] mt-0.5">
              Select gadgets to add to order cart or buy directly
            </p>
          </div>
          <span className="text-[11px] font-mono font-semibold text-gold-500 bg-gold-500/10 border border-gold-500/25 px-2.5 py-0.5 rounded-lg">
            {filteredProducts.length} items
          </span>
        </div>

        {/* Search Bar & Filter Chips */}
        <div className="sm-glass-card p-2.5 rounded-xl space-y-2.5">

          {/* Search Bar - Height 40px */}
          <div className="relative w-full">
            <Search className="absolute left-3 top-3 h-4 w-4 text-[var(--color-text-muted)]" />
            <input
              type="text"
              placeholder="Search catalog by name, product SKU, variant SKU, note or color..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full h-10 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 pl-9 pr-8 text-xs font-medium text-[var(--color-input-text)] placeholder-[var(--color-placeholder)] focus:outline-hidden focus:border-[var(--color-focus-ring)] focus:ring-1 focus:ring-[var(--color-focus-ring)] transition-colors"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-2.5 h-5 w-5 flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {/* Filter Chips - Height 30px, horizontal scroll */}
          {brands.length > 1 && (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
              <span className="text-[11px] font-semibold text-[var(--color-text-muted)] shrink-0 flex items-center gap-1 mr-1">
                <Filter size={12} /> Brand:
              </span>
              {brands.map(brand => {
                const isActive = selectedBrand === brand;
                return (
                  <button
                    key={brand}
                    onClick={() => setSelectedBrand(brand)}
                    className={`h-[30px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap transition-all shrink-0 cursor-pointer border sm-btn-press ${
                      isActive
                        ? 'bg-gold-500 text-dark-bg border-gold-500 shadow-sm shadow-gold-500/20'
                        : 'bg-[var(--color-surface-muted)] border-[var(--color-border-subtle)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-card-hover)] hover:text-[var(--color-text-primary)] hover:border-gold-500/40'
                    }`}
                  >
                    {brand}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Category Chips/Icons */}
        {categories.length > 1 && (
          <div className="space-y-1.5">
            <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--color-text-secondary)]">
              Categories
            </h2>
            <div className="flex items-start gap-2.5 overflow-x-auto no-scrollbar py-1">
              {categories.map(cat => {
                const isActive = selectedCategory === cat;
                const initial = cat === 'All' ? '★' : cat.charAt(0).toUpperCase();
                return (
                  <button
                    key={cat}
                    onClick={() => setSelectedCategory(cat)}
                    className="flex flex-col items-center shrink-0 group cursor-pointer focus:outline-hidden sm-btn-press"
                  >
                    <div className={`w-[52px] h-[52px] rounded-xl flex items-center justify-center text-sm font-bold transition-all border ${
                      isActive
                        ? 'bg-gold-500 text-dark-bg border-gold-500 shadow-md shadow-gold-500/25 ring-2 ring-gold-500/30'
                        : 'bg-[var(--color-surface-card)] text-[var(--color-text-primary)] border-[var(--color-border-primary)] hover:border-gold-500/50 hover:bg-[var(--color-surface-card-hover)]'
                    }`}>
                      {cat === 'All' ? <Layers size={20} /> : <span className="text-base font-black">{initial}</span>}
                    </div>
                    <span className={`text-[11px] mt-1 text-center w-[58px] truncate leading-tight ${
                      isActive ? 'font-bold text-gold-500' : 'text-[var(--color-text-secondary)] font-medium'
                    }`}>
                      {cat}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Section Heading: Products */}
        <div className="flex items-center justify-between pt-1">
          <h2 className="text-base font-bold text-[var(--color-text-primary)]">
            Products ({filteredProducts.length})
          </h2>
          {(searchQuery || selectedCategory !== 'All' || selectedBrand !== 'All') && (
            <button
              onClick={() => {
                setSearchQuery('');
                setSelectedCategory('All');
                setSelectedBrand('All');
              }}
              className="text-[11px] font-semibold text-[var(--color-danger-text)] hover:underline cursor-pointer"
            >
              Reset Filters
            </button>
          )}
        </div>

        {/* Product Cards Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 xl:grid-cols-5 gap-2 sm:gap-2.5">
          {filteredProducts.map((product, prodIdx) => {
            const availVariants = getActiveVariants(product);
            const currentSel = getSelection(product);
            const activeVariant = availVariants.find(v => v.id === currentSel.variantId) || availVariants[0];
            const activeStock = activeVariant ? getVariantAvailableStock(activeVariant) : getProductAvailableStock(product);
            const activeReserved = activeVariant ? (Number(activeVariant.reservedQty) || 0) : (Number(product.reservedQty) || 0);
            const uniqueColors = Array.from(new Set(availVariants.map(v => v.color).filter(Boolean) || [])) as string[];
            const uniqueModels = Array.from(new Set(availVariants.map(v => v.model).filter(Boolean) || [])) as string[];
            const isOutOfStock = activeStock <= 0 || product.stockStatus === 'out_of_stock';
            const isLowStock = !isOutOfStock && isVariantLowStock(product, activeVariant);
            const activeSellPrice = resolveVariantSellingPrice(product, activeVariant);
            const activeSku = activeVariant?.variantSku || product.sku;

            return (
              <div
                key={product.id}
                style={{ '--sm-delay': `${Math.min(prodIdx, 12) * 30}ms` } as React.CSSProperties}
                className="sm-stagger-item sm-glass-card rounded-xl p-2 flex flex-col justify-between hover:-translate-y-0.5 hover:border-gold-500/40 transition-all duration-200 group"
              >
                {/* Product Image Area */}
                <div>
                  <div
                    onClick={() => {
                      setDetailModalProduct(product);
                      setModalImageIndex(0);
                    }}
                    className="aspect-square w-full rounded-xl overflow-hidden bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] relative flex items-center justify-center cursor-pointer mb-1.5"
                  >
                    <ProductImage
                      product={product}
                      preset="card"
                      wrapperClassName="relative w-full h-full"
                      imgClassName="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300 motion-reduce:transition-none motion-reduce:transform-none"
                      showCountBadge
                    />

                    {/* Sub-brand / Brand Badge */}
                    <div className="absolute top-1.5 left-1.5 flex flex-wrap gap-1 max-w-[85%]">
                      {product.subBrand && (() => {
                        const badge = formatBrandBadgeMeta(product.subBrand, subBrands, companySettings);
                        return (
                          <span
                            style={badge.badgeStyle}
                            className="border text-[10px] font-bold px-1.5 py-0.5 rounded shadow-xs inline-flex items-center gap-0.5 backdrop-blur-xs"
                          >
                            {badge.shortLabel}
                          </span>
                        );
                      })()}
                      {activeReserved > 0 && (
                        <span className="bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] backdrop-blur-xs text-[9px] font-bold px-1.5 py-0.5 rounded shadow-xs">
                          Res: {activeReserved}
                        </span>
                      )}
                    </div>

                    {/* Stock Badge */}
                    <div className="absolute bottom-1.5 right-1.5">
                      {isOutOfStock ? (
                        <span className="bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] backdrop-blur-md text-[10px] font-bold px-1.5 py-0.5 rounded-md shadow-xs">
                          {activeReserved > 0 ? 'Out (Reserved)' : 'Out'}
                        </span>
                      ) : isLowStock ? (
                        <span className="bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] backdrop-blur-md text-[10px] font-bold px-1.5 py-0.5 rounded-md shadow-xs">
                          Low: {activeStock}
                        </span>
                      ) : (
                        <span className="bg-[var(--color-success-bg)] text-[var(--color-success-text)] border border-[var(--color-success-border)] backdrop-blur-md text-[10px] font-bold px-1.5 py-0.5 rounded-md shadow-xs">
                          {activeStock} avail
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Secondary info (Brand, SKU) */}
                  <div className="flex items-center justify-between text-[11px] text-[var(--color-text-secondary)] mb-0.5 gap-1">
                    <span className="truncate">{product.brand || product.category || 'Gadget'}</span>
                    <span className="font-mono text-[10px] text-[var(--color-text-muted)] truncate" title={activeSku}>{activeSku}</span>
                  </div>

                  {/* Product Name */}
                  <h3
                    onClick={() => {
                      setDetailModalProduct(product);
                      setModalImageIndex(0);
                    }}
                    className="text-[13px] font-semibold text-[var(--color-text-primary)] line-clamp-2 leading-tight cursor-pointer hover:text-gold-500 transition-colors mb-1 min-h-[32px]"
                    title={product.name}
                  >
                    {product.name}
                  </h3>

                  {/* Price */}
                  <div className="flex items-baseline gap-1 mb-1.5 flex-wrap">
                    <span className="text-[15px] font-bold text-gold-500 font-mono tracking-tight tabular-nums">
                      ৳{activeSellPrice.toLocaleString()}
                    </span>
                    <span className="text-[10px] font-mono text-[var(--color-text-muted)]">/ unit</span>
                    {activeVariant?.variantNote && (
                      <span className="text-[10px] bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] text-[var(--color-text-secondary)] px-1.5 py-0.5 rounded truncate max-w-[110px]" title={activeVariant.variantNote}>
                        {activeVariant.variantNote}
                      </span>
                    )}
                  </div>

                  {/* Compact Variant Options */}
                  {availVariants.length > 0 && (
                    <div className="mb-2 space-y-1">
                      {uniqueColors.length > 0 && (
                        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar py-0.5">
                          <span className="text-[10px] text-[var(--color-text-muted)] uppercase font-semibold">C:</span>
                          {uniqueColors.slice(0, 3).map(color => (
                            <button
                              key={color}
                              type="button"
                              onClick={() => handleColorSelect(product, color!)}
                              className={`h-5 px-1.5 text-[10px] font-bold rounded border truncate max-w-[60px] cursor-pointer transition-colors ${
                                currentSel.color === color
                                  ? 'bg-gold-500/20 text-gold-500 border-gold-500/60'
                                  : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border-[var(--color-border-subtle)] hover:border-gold-500/40'
                              }`}
                            >
                              {color}
                            </button>
                          ))}
                          {uniqueColors.length > 3 && (
                            <span className="text-[10px] text-[var(--color-text-muted)]">+{uniqueColors.length - 3}</span>
                          )}
                        </div>
                      )}
                      {uniqueModels.length > 0 && (
                        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar py-0.5">
                          <span className="text-[10px] text-[var(--color-text-muted)] uppercase font-semibold">M:</span>
                          {uniqueModels.slice(0, 2).map(model => (
                            <button
                              key={model}
                              type="button"
                              onClick={() => handleModelSelect(product, model!)}
                              className={`h-5 px-1.5 text-[10px] font-bold rounded border truncate max-w-[65px] cursor-pointer transition-colors ${
                                currentSel.model === model
                                  ? 'bg-gold-500/20 text-gold-500 border-gold-500/60'
                                  : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border-[var(--color-border-subtle)] hover:border-gold-500/40'
                              }`}
                            >
                              {model}
                            </button>
                          ))}
                          {uniqueModels.length > 2 && (
                            <span className="text-[10px] text-[var(--color-text-muted)]">+{uniqueModels.length - 2}</span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Bottom Controls */}
                <div className="space-y-1.5 pt-1.5 border-t border-[var(--color-border-subtle)]">

                  {/* Quantity Stepper */}
                  <div className="flex items-center justify-between bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] rounded-lg px-1.5 py-0.5">
                    <button
                      type="button"
                      onClick={() => handleQtyChange(product, -1)}
                      className="w-6 h-6 flex items-center justify-center bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] rounded text-xs font-bold transition-all cursor-pointer"
                      aria-label="Decrease quantity"
                    >
                      <Minus size={12} />
                    </button>
                    <span className="font-mono font-bold text-xs text-[var(--color-text-primary)] tabular-nums">
                      {currentSel.qty}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleQtyChange(product, 1)}
                      className="w-6 h-6 flex items-center justify-center bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] rounded text-xs font-bold transition-all cursor-pointer"
                      aria-label="Increase quantity"
                    >
                      <Plus size={12} />
                    </button>
                  </div>

                  {/* Buttons: View / Add / Order */}
                  <div className="grid grid-cols-3 gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setDetailModalProduct(product);
                        setModalImageIndex(0);
                      }}
                      className="h-[34px] bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-subtle)] text-[var(--color-text-primary)] rounded-lg text-xs font-bold flex items-center justify-center gap-1 cursor-pointer transition px-1 sm-btn-press"
                      title="View Details"
                    >
                      <Eye size={15} className="shrink-0" />
                      <span className="hidden sm:inline">View</span>
                    </button>

                    <button
                      type="button"
                      disabled={isOutOfStock}
                      onClick={() => handleAddToCart(product)}
                      className={`h-[34px] rounded-lg text-xs font-bold flex items-center justify-center gap-1 transition px-1 sm-btn-press ${
                        isOutOfStock
                          ? 'bg-[var(--color-surface-muted)] text-[var(--color-text-disabled)] cursor-not-allowed'
                          : 'bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg cursor-pointer shadow-sm shadow-gold-500/20'
                      }`}
                      title="Add to Cart"
                    >
                      <ShoppingCart size={15} className="shrink-0" />
                      <span>Add</span>
                    </button>

                    <button
                      type="button"
                      disabled={isOutOfStock}
                      onClick={() => handleBuyNow(product)}
                      className={`h-[34px] rounded-lg text-xs font-bold flex items-center justify-center gap-1 transition px-1 sm-btn-press border ${
                        isOutOfStock
                          ? 'bg-[var(--color-surface-muted)] border-[var(--color-border-subtle)] text-[var(--color-text-disabled)] cursor-not-allowed'
                          : 'bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-card-hover)] border-gold-500/40 text-[var(--color-text-primary)] cursor-pointer'
                      }`}
                      title="Order Now"
                    >
                      <Zap size={15} className={`shrink-0 ${isOutOfStock ? 'text-[var(--color-text-disabled)]' : 'text-gold-500'}`} />
                      <span>Order</span>
                    </button>
                  </div>

                </div>

              </div>
            );
          })}

          {filteredProducts.length === 0 && (
            <div className="col-span-full py-12 text-center sm-glass-card rounded-xl p-6">
              <div className="w-12 h-12 rounded-2xl bg-gold-500/10 border border-gold-500/25 flex items-center justify-center mx-auto mb-3 text-gold-500">
                <ShoppingBag size={24} />
              </div>
              <p className="text-[var(--color-text-primary)] font-bold text-sm">No products matched your search or filters.</p>
              <button
                onClick={() => { setSearchQuery(''); setSelectedCategory('All'); setSelectedBrand('All'); }}
                className="mt-2.5 text-xs font-bold text-gold-500 hover:underline cursor-pointer"
              >
                Reset Filters & Search
              </button>
            </div>
          )}
        </div>

      </div>

      {/* Floating Mobile Cart Trigger */}
      <div className="lg:hidden fixed bottom-4 left-4 right-4 z-40">
        <button
          onClick={() => setIsMobileCartOpen(!isMobileCartOpen)}
          className="w-full sm-glass-card border border-gold-500/45 text-[var(--color-text-primary)] p-3 rounded-xl shadow-2xl flex items-center justify-between cursor-pointer sm-btn-press"
        >
          <div className="flex items-center gap-2.5">
            <div className="relative">
              <ShoppingCart size={18} className="text-gold-500" />
              {totalItemCount > 0 && (
                <span className="absolute -top-1.5 -right-1.5 bg-gold-500 text-dark-bg text-[10px] font-bold w-4 h-4 rounded-full flex items-center justify-center">
                  {totalItemCount}
                </span>
              )}
            </div>
            <span className="font-bold text-xs">Order Cart ({totalItemCount})</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-gold-500 font-bold text-sm font-mono tabular-nums">৳{orderTotal.toLocaleString()}</span>
            <ArrowRight size={14} />
          </div>
        </button>
      </div>

      {/* Cart View Sidebar (Desktop) & Drawer (Mobile) */}
      <div className={`
        w-full lg:w-80 shrink-0 transition-all duration-200
        ${isMobileCartOpen ? 'fixed inset-x-0 bottom-0 top-16 z-50 bg-[var(--color-bg-primary)]/95 backdrop-blur-xl p-3 overflow-y-auto' : 'hidden lg:block'}
      `}>
        <div className="sm-glass-card border border-[var(--glass-border)] rounded-xl p-3.5 sticky top-4 shadow-xl">

          {/* Cart Header */}
          <div className="flex items-center justify-between mb-3 border-b border-[var(--color-border-subtle)] pb-2.5">
            <div className="flex items-center gap-2">
              <div className="p-1.5 bg-gold-500/15 border border-gold-500/30 rounded-lg">
                <ShoppingCart size={16} className="text-gold-500" />
              </div>
              <div>
                <h2 className="text-xs font-bold text-[var(--color-text-primary)] uppercase tracking-wider">
                  Order Cart
                </h2>
                <span className="text-[10px] font-mono text-[var(--color-text-muted)]">
                  {totalItemCount} {totalItemCount === 1 ? 'unit' : 'units'} selected
                </span>
              </div>
            </div>

            {orderItems.length > 0 && (
              <button
                onClick={clearCart}
                className="text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-danger-text)] underline font-medium cursor-pointer"
              >
                Clear
              </button>
            )}

            {isMobileCartOpen && (
              <button
                onClick={() => setIsMobileCartOpen(false)}
                className="lg:hidden p-1 text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer"
                aria-label="Close cart"
              >
                <X size={18} />
              </button>
            )}
          </div>

          {/* Cart Items List */}
          <div className="space-y-2 max-h-[45vh] overflow-y-auto pr-1 no-scrollbar">
            {orderItems.length === 0 ? (
              <div className="text-center py-8 flex flex-col items-center justify-center gap-2">
                <div className="w-12 h-12 bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] rounded-xl flex items-center justify-center text-[var(--color-text-muted)]">
                  <ShoppingCart size={20} />
                </div>
                <div>
                  <p className="text-[var(--color-text-primary)] text-xs font-semibold">Your cart is empty.</p>
                  <p className="text-[var(--color-text-muted)] text-[11px] mt-0.5">Select products to add to cart.</p>
                </div>
              </div>
            ) : (
              orderItems.map((item, idx) => (
                <div
                  key={idx}
                  className="bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] p-2.5 rounded-lg flex gap-2.5 relative"
                >
                  <div className="flex-1 min-w-0 pr-4">
                    <div className="font-semibold text-[var(--color-text-primary)] text-xs truncate" title={item.productName}>
                      {item.productName}
                    </div>
                    <div className="text-[10px] text-gold-500 font-medium">
                      {item.variantLabel}
                    </div>
                    <div className="text-[var(--color-text-primary)] font-bold text-xs mt-1 font-mono tabular-nums">
                      ৳{(item.unitPrice * item.qty).toLocaleString()}
                      <span className="text-[10px] text-[var(--color-text-muted)] font-normal ml-1">
                        (৳{item.unitPrice} ea)
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-col items-end justify-between">
                    <button
                      onClick={() => removeCartItem(idx)}
                      className="text-[var(--color-text-muted)] hover:text-[var(--color-danger-text)] p-0.5 cursor-pointer"
                      title="Remove item"
                    >
                      <Trash2 size={13} />
                    </button>

                    <div className="flex items-center gap-1 bg-[var(--color-surface-card)] rounded-md p-0.5 border border-[var(--color-border-subtle)]">
                      <button
                        onClick={() => updateCartQty(idx, -1)}
                        className="w-4 h-4 flex items-center justify-center bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] rounded text-[10px] cursor-pointer"
                      >
                        <Minus size={9} />
                      </button>
                      <span className="text-[11px] font-mono font-bold text-[var(--color-text-primary)] w-3.5 text-center tabular-nums">{item.qty}</span>
                      <button
                        onClick={() => updateCartQty(idx, 1)}
                        className="w-4 h-4 flex items-center justify-center bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] rounded text-[10px] cursor-pointer"
                      >
                        <Plus size={9} />
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Cart Footer Summary */}
          <div className="mt-4 pt-3 border-t border-[var(--color-border-subtle)] space-y-2.5">
            <div className="flex justify-between items-center text-xs">
              <span className="text-[var(--color-text-secondary)] font-medium">Subtotal ({totalItemCount} items)</span>
              <span className="text-sm font-bold text-gold-500 font-mono tabular-nums">৳{orderTotal.toLocaleString()}</span>
            </div>

            <button
              type="button"
              onClick={onNext}
              disabled={orderItems.length === 0}
              className="w-full h-[36px] bg-gold-500 hover:bg-[var(--color-app-gold-hover)] disabled:bg-[var(--color-surface-muted)] disabled:text-[var(--color-text-disabled)] disabled:cursor-not-allowed text-dark-bg font-bold text-xs rounded-lg flex items-center justify-center gap-1.5 transition-all shadow-md shadow-gold-500/20 cursor-pointer sm-btn-press"
            >
              <span>Proceed to Checkout</span>
              <ArrowRight size={14} />
            </button>
          </div>

        </div>
      </div>

      {/* Product Detail Modal */}
      {detailModalProduct && (
        <SafeModalPortal
          isOpen={Boolean(detailModalProduct)}
          onClose={() => setDetailModalProduct(null)}
          fallbackTitle="পণ্যের বিস্তারিত দেখানো যায়নি"
        >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[90] bg-[var(--color-overlay)] backdrop-blur-sm flex items-center justify-center p-3"
          onClick={() => setDetailModalProduct(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sm-modal-enter sm-glass-card rounded-2xl shadow-2xl border border-[var(--glass-border)] w-full max-w-lg max-h-[90vh] overflow-y-auto flex flex-col"
          >

            {/* Modal Header */}
            <div className="sticky top-0 z-10 bg-[var(--color-surface-card)]/95 backdrop-blur-md border-b border-[var(--color-border-primary)] px-4 py-2.5 flex items-center justify-between">
              <div className="min-w-0">
                <span className="text-[10px] font-mono font-bold text-gold-500 uppercase">
                  {formatBrandBadgeMeta(detailModalProduct.subBrand, subBrands, companySettings).shortLabel} • {detailModalProduct.brand || 'Product Details'}
                </span>
                <h2 className="text-[18px] font-bold text-[var(--color-text-primary)] leading-tight truncate">
                  {detailModalProduct.name}
                </h2>
              </div>
              <button
                onClick={() => setDetailModalProduct(null)}
                className="w-7 h-7 rounded-lg bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-subtle)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] flex items-center justify-center cursor-pointer transition shrink-0 ml-2"
                title="Close"
              >
                <X size={16} />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-3.5 space-y-3">

              {/* Image Gallery */}
              {(() => {
                const detailImgs = getProductImageSet(detailModalProduct).images;
                const safeDetailIdx =
                  detailImgs.length > 0 ? Math.min(modalImageIndex, detailImgs.length - 1) : 0;
                return (
                  <div className="space-y-2">
                    <div className="w-full max-h-[40vh] h-60 bg-[var(--color-surface-muted)] rounded-xl overflow-hidden relative flex items-center justify-center border border-[var(--color-border-subtle)]">
                      {detailImgs.length > 0 ? (
                        <ProductImage
                          src={detailImgs[safeDetailIdx]}
                          alt={detailModalProduct.name}
                          preset="preview"
                          loading="eager"
                          wrapperClassName="relative w-full h-full"
                          imgClassName="w-full h-full object-contain"
                        />
                      ) : (
                        <div className="flex flex-col items-center justify-center text-[var(--color-text-muted)] gap-1">
                          <ImageIcon size={32} />
                          <span className="text-xs">ছবি নেই</span>
                        </div>
                      )}

                      {detailImgs.length > 1 && (
                        <div className="absolute inset-x-2 top-1/2 -translate-y-1/2 flex items-center justify-between pointer-events-none">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setModalImageIndex((prev) => (prev > 0 ? prev - 1 : detailImgs.length - 1));
                            }}
                            aria-label="আগের ছবি"
                            className="w-7 h-7 rounded-full bg-[var(--color-overlay)] text-[var(--color-text-primary)] border border-[var(--color-border-primary)] flex items-center justify-center pointer-events-auto hover:border-gold-500/60 cursor-pointer shadow-md"
                          >
                            <ChevronLeft size={16} />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setModalImageIndex((prev) => (prev < detailImgs.length - 1 ? prev + 1 : 0));
                            }}
                            aria-label="পরের ছবি"
                            className="w-7 h-7 rounded-full bg-[var(--color-overlay)] text-[var(--color-text-primary)] border border-[var(--color-border-primary)] flex items-center justify-center pointer-events-auto hover:border-gold-500/60 cursor-pointer shadow-md"
                          >
                            <ChevronRight size={16} />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Thumbnail Strip */}
                    {detailImgs.length > 1 && (
                      <div className="flex gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                        {detailImgs.map((img, i) => (
                          <button
                            key={i}
                            type="button"
                            onClick={() => setModalImageIndex(i)}
                            className={`w-12 h-12 rounded-lg overflow-hidden border shrink-0 cursor-pointer transition-all ${
                              safeDetailIdx === i
                                ? 'border-gold-500 ring-2 ring-gold-500/40'
                                : 'border-[var(--color-border-subtle)] opacity-70 hover:opacity-100'
                            }`}
                          >
                            <ProductImage
                              src={img}
                              preset="thumb"
                              alt=""
                              wrapperClassName="relative w-full h-full"
                              imgClassName="w-full h-full object-cover"
                              showInitialsFallback={false}
                            />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Price & Stock info */}
              {(() => {
                const modalAvailVariants = getActiveVariants(detailModalProduct);
                const modalSel = getSelection(detailModalProduct);
                const modalVariant = modalAvailVariants.find(v => v.id === modalSel.variantId) || modalAvailVariants[0];
                const modalPrice = resolveVariantSellingPrice(detailModalProduct, modalVariant);
                const modalSku = modalVariant?.variantSku || detailModalProduct.sku;
                const modalAvail = modalVariant ? getVariantAvailableStock(modalVariant) : getProductAvailableStock(detailModalProduct);
                const modalColors = Array.from(new Set(modalAvailVariants.map(v => v.color).filter((c): c is string => Boolean(c))));
                const modalModels = Array.from(new Set(modalAvailVariants.map(v => v.model).filter((m): m is string => Boolean(m))));

                return (
                  <>
                    <div className="bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] rounded-xl p-2.5 flex items-center justify-between gap-2">
                      <div>
                        <span className="text-[11px] text-[var(--color-text-secondary)] font-medium">Selling Price:</span>
                        <div className="text-[15px] font-bold text-gold-500 font-mono tracking-tight tabular-nums">
                          ৳{modalPrice.toLocaleString()}
                        </div>
                        {modalVariant?.variantNote && (
                          <span className="inline-block mt-0.5 text-[10px] bg-[var(--color-surface-card)] border border-[var(--color-border-subtle)] text-[var(--color-text-secondary)] px-1.5 py-0.5 rounded">
                            {modalVariant.variantNote}
                          </span>
                        )}
                      </div>
                      <div className="text-right">
                        <span className="text-[11px] text-[var(--color-text-secondary)] font-medium">SKU / Stock:</span>
                        <div className="text-xs font-mono font-bold text-[var(--color-text-primary)]">
                          {modalSku}
                        </div>
                        <div className="text-[10px] font-mono text-[var(--color-success-text)] font-semibold">
                          {modalAvail} available
                        </div>
                      </div>
                    </div>

                    {/* Variant Options inside Modal */}
                    {modalAvailVariants.length > 0 && (
                      <div className="space-y-2 bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] rounded-xl p-2.5">
                        <span className="text-xs font-bold text-[var(--color-text-primary)] block">Select Variant:</span>

                        {/* Colors */}
                        {modalColors.length > 0 && (
                          <div className="space-y-1">
                            <span className="text-[11px] text-[var(--color-text-secondary)] font-medium">Color:</span>
                            <div className="flex flex-wrap gap-1">
                              {modalColors.map(col => (
                                <button
                                  key={col}
                                  type="button"
                                  onClick={() => handleColorSelect(detailModalProduct, col)}
                                  className={`h-[30px] px-2.5 rounded-lg text-xs font-semibold border cursor-pointer transition-colors ${
                                    modalSel.color === col
                                      ? 'bg-gold-500 text-dark-bg border-gold-500'
                                      : 'bg-[var(--color-surface-card)] text-[var(--color-text-secondary)] border-[var(--color-border-primary)] hover:border-gold-500/50 hover:text-[var(--color-text-primary)]'
                                  }`}
                                >
                                  {col}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Models */}
                        {modalModels.length > 0 && (
                          <div className="space-y-1">
                            <span className="text-[11px] text-[var(--color-text-secondary)] font-medium">Model / Size:</span>
                            <div className="flex flex-wrap gap-1">
                              {modalModels.map(mod => (
                                <button
                                  key={mod}
                                  type="button"
                                  onClick={() => handleModelSelect(detailModalProduct, mod)}
                                  className={`h-[30px] px-2.5 rounded-lg text-xs font-semibold border cursor-pointer transition-colors ${
                                    modalSel.model === mod
                                      ? 'bg-gold-500 text-dark-bg border-gold-500'
                                      : 'bg-[var(--color-surface-card)] text-[var(--color-text-secondary)] border-[var(--color-border-primary)] hover:border-gold-500/50 hover:text-[var(--color-text-primary)]'
                                  }`}
                                >
                                  {mod}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                );
              })()}

              {/* Quantity Stepper & Modal Action Buttons */}
              <div className="pt-2 border-t border-[var(--color-border-subtle)] flex items-center gap-2">
                <div className="flex items-center bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] rounded-lg px-2 h-[36px]">
                  <button
                    type="button"
                    onClick={() => handleQtyChange(detailModalProduct, -1)}
                    className="w-5 h-5 flex items-center justify-center text-[var(--color-text-primary)] font-bold cursor-pointer"
                  >
                    <Minus size={12} />
                  </button>
                  <span className="font-mono font-bold text-xs text-[var(--color-text-primary)] px-2 tabular-nums">
                    {getSelection(detailModalProduct).qty}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleQtyChange(detailModalProduct, 1)}
                    className="w-5 h-5 flex items-center justify-center text-[var(--color-text-primary)] font-bold cursor-pointer"
                  >
                    <Plus size={12} />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    handleAddToCart(detailModalProduct);
                    setDetailModalProduct(null);
                  }}
                  className="flex-1 h-[36px] bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm shadow-gold-500/20 cursor-pointer transition sm-btn-press"
                >
                  <ShoppingCart size={15} />
                  Add to Cart
                </button>

                <button
                  type="button"
                  onClick={() => {
                    handleBuyNow(detailModalProduct);
                    setDetailModalProduct(null);
                  }}
                  className="flex-1 h-[36px] bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-card-hover)] border border-gold-500/40 text-[var(--color-text-primary)] rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition sm-btn-press"
                >
                  <Zap size={15} className="text-gold-500" />
                  Order Now
                </button>
              </div>

            </div>

          </div>
        </div>
        </SafeModalPortal>
      )}

    </div>
  );
}
