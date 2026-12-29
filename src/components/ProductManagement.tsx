import React, { useState, useEffect, useRef, useMemo } from 'react';
import { 
  Plus, 
  Search, 
  Filter, 
  Trash2, 
  Edit3, 
  Upload, 
  Download,
  ChevronDown,
  Tag, 
  Archive, 
  Grid, 
  Settings, 
  FileSpreadsheet, 
  ChevronRight, 
  ArrowUpDown,
  History,
  X,
  AlertCircle,
  Check,
  FolderPlus,
  Coins,
  PackagePlus,
  RefreshCw,
  Clock,
  Eye,
  User,
  ImageOff,
  Inbox,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertTriangle,
  Copy,
} from 'lucide-react';
import { exportProductsToCSV, exportBrandsToCSV, exportCategoriesToCSV, exportProductsToExcel } from '../utils/excelExport';
import { ResellerSyncModal } from './ResellerSyncModal';
import { RebuildStaffCatalogModal } from './RebuildStaffCatalogModal';
import ProductFormModal from './ProductFormModal';
import { STAFF_CATALOG_WARNING_EVENT } from '../utils/staffCatalog';
import PendingProductReviewModal from './PendingProductReviewModal';
import ProductStockHistoryTab from './ProductStockHistoryTab';
import ErrorBoundary from './ErrorBoundary';
import SafeModalPortal from './SafeModalPortal';
import Barcode from './Barcode';
import { LazyQRCodeSVG } from './LazyQRCodeSVG';
import { generateBarcodePDF } from '../utils/barcodePdf';
import { getBrandLogo } from '../utils/brandLogos';
import { getDhakaIsoDate } from '../utils/dhakaDate';
import {
  normalizeProductImages,
  buildCategoryPathLabel,
  buildProductFieldDiff,
} from '../utils/productImageUpload';
import { getImageUrl, imgUrl } from '../utils/imgUrl';
import {
  canViewProductCost,
  computeVariantProfitMargin,
  doesProductMatchQuery,
  formatPriceRange,
  formatVariantLabel,
  getActiveVariants,
  getProductCostPriceRange,
  getProductSellingPriceRange,
  isProductOrAnyVariantLowStock,
  isVariantActive,
  normalizeAttributeCompareKey,
  normalizeAttributeName,
  resolveVariantCostPrice,
  resolveVariantReorderThreshold,
  resolveVariantSellingPrice,
  resolveVariantSkuFallback,
} from '../utils/productVariants';
import {
  UNKNOWN_PRODUCT_FIELD,
  resolveSafeProductDisplay,
} from '../utils/safeProductView';
import {
  Product,
  Category,
  Brand,
  UserProfile,
  ProductColor,
  ProductModel,
  ProductEditHistoryEntry,
  RolePermissionsMap,
  SubBrand,
  CompanySettings,
  Variant,
} from '../types';
import {
  formatBrandBadgeMeta,
  getSellingSubBrands,
  isLegacySatCode,
  matchesGlobalBrandFilter,
  normalizeSubBrandCode,
  productNeedsBrandAssignment,
  resolveDefaultSellingSubBrand,
} from '../utils/subBrands';
import { applyBulkProductBrandAssignment } from '../firebase/subBrandsRegistry';
import { 
  updateProduct, 
  archiveProduct, 
  deleteProduct,
  addCategory, 
  deleteCategory,
  updateCategory,
  addBrand, 
  deleteBrand,
  updateBrand,
  checkProductReferencesQuick,
  getOrders,
  getInvoices,
  getProducts,
  getProductsPage,
  getLowStockProductsBounded,
  searchProductsBounded,
  getProductById,
  getPendingApprovalsFreshPage,
  batchDeletePendingDuplicates,
  syncProductBadgePendingCountCache,
  computeInventorySummaryFromProducts,
  saveInventoryDashboardSummary,
  InventoryDashboardSummary,
  ProductBadgeCounts,
  addProduct,
  addProductColor,
  deleteProductColor,
  addProductModel,
  deleteProductModel,
  getProductAvailableStock,
  getVariantAvailableStock,
  addNotification,
  localStore,
  findProductInLocalCaches,
  normalizeProduct,
} from '../firebase/db';
import {
  findDuplicateGroupsInPending,
  getDuplicateProductIds,
  pickKeepAndDeleteIds,
  type PendingDuplicateGroup,
} from '../utils/pendingDuplicates';
import type { QueryDocumentSnapshot, DocumentData } from '../firebase/meteredFirestore';

export type ProductSubTab =
  | 'catalog'
  | 'categories'
  | 'brands'
  | 'attributes'
  | 'out_of_stock'
  | 'pending'
  | 'archive'
  | 'deletion_requests';

interface ProductManagementProps {
  products: Product[];
  categories: Category[];
  brands: Brand[];
  productColors: ProductColor[];
  productModels: ProductModel[];
  user: UserProfile | null;
  rolePermissions?: RolePermissionsMap | null;
  onRefreshData?: (forceRefresh?: boolean, scope?: { tab?: string; subTab?: string; skipProductsBump?: boolean }) => Promise<void>;
  onProductMutated?: (product: Product, action: 'upsert' | 'remove') => void;
  onCategoryMutated?: (category: Category, action: 'upsert' | 'remove', extraRemovedIds?: string[]) => void;
  onBrandMutated?: (brand: Brand, action: 'upsert' | 'remove') => void;
  onColorMutated?: (color: ProductColor, action: 'upsert' | 'remove') => void;
  onModelMutated?: (model: ProductModel, action: 'upsert' | 'remove') => void;
  initialAddMode?: boolean; // opens drawer automatically if navigated from dashboard
  initialSubTab?: ProductSubTab;
  onSubTabChange?: (tab: ProductSubTab) => void;
  initialProductId?: string | null;
  clearInitialProductId?: () => void;
  onNavigateToStock?: (productId: string) => void;
  subBrands?: SubBrand[];
  globalBrandFilter?: string;
  companySettings?: CompanySettings | null;
  refreshNonce?: number;
  productBadgeCounts?: ProductBadgeCounts | null;
  onInventorySummaryUpdated?: (summary: InventoryDashboardSummary) => void;
}

function ProductThumbnail({
  product,
  alt,
  className = 'w-10 h-10 object-cover rounded-xl border border-[var(--color-border-primary)]',
  fallbackClassName = 'w-10 h-10 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-muted)]',
  wrapperClassName = 'relative inline-block shrink-0',
  showCountBadge = false,
}: {
  product: Partial<Product>;
  alt?: string;
  className?: string;
  fallbackClassName?: string;
  wrapperClassName?: string;
  showCountBadge?: boolean;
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
      <div className={fallbackClassName} title={src ? 'Image failed to load' : 'No image'}>
        {src ? <ImageOff size={15} /> : <Tag size={15} />}
      </div>
    );
  }

  return (
    <div className={wrapperClassName}>
      <img
        src={src}
        alt={alt || product.name || 'Product'}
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
        className={className}
      />
      {showCountBadge && images.length > 1 && (
        <span className="absolute -bottom-1 -right-1 px-1 py-0.2 rounded bg-gold-500 text-dark-bg text-[9px] font-mono font-bold border border-white shadow-2xs">
          +{images.length - 1}
        </span>
      )}
    </div>
  );
}

function formatShortDateTime(ts?: number): string {
  if (!ts || Number.isNaN(ts)) return '—';
  return new Date(ts).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function ProductManagement({
  products,
  categories,
  brands,
  productColors,
  productModels,
  user,
  rolePermissions,
  onRefreshData,
  onProductMutated,
  onCategoryMutated,
  onBrandMutated,
  onColorMutated,
  onModelMutated,
  initialAddMode = false,
  initialSubTab,
  onSubTabChange,
  initialProductId,
  clearInitialProductId,
  onNavigateToStock,
  subBrands,
  globalBrandFilter = 'ALL',
  companySettings,
  refreshNonce = 0,
  productBadgeCounts = null,
  onInventorySummaryUpdated,
}: ProductManagementProps) {
  const isStaff = user?.role === 'staff';
  const isSuperAdmin = user?.role === 'superadmin' || (user?.role as string) === 'super_admin';
  const isAdminOrOwner = isSuperAdmin || user?.role === 'admin';
  const canViewCost =
    canViewProductCost(user, rolePermissions) &&
    (!isStaff || user?.permissionOverrides?.viewProductCost === true);

  const activeSellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: false, companySettings }),
    [subBrands, companySettings]
  );
  const allSellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: true, companySettings }),
    [subBrands, companySettings]
  );
  const defaultSellingSubBrand = useMemo(
    () => resolveDefaultSellingSubBrand({ globalBrandFilter, user, subBrands, companySettings }),
    [globalBrandFilter, user, subBrands, companySettings]
  );

  const renderSubBrandBadge = (code?: string | null, withLogo = false) => {
    const badge = formatBrandBadgeMeta(code, subBrands, companySettings);
    return (
      <span
        style={badge.badgeStyle}
        className="inline-flex items-center gap-1 text-[10px] font-mono font-black px-2 py-0.5 rounded-full border"
        title={badge.label}
      >
        {withLogo && !badge.isNeedsAssignment && (
          <img
            src={getImageUrl(getBrandLogo(code || undefined, undefined, subBrands), { width: 120 })}
            alt={badge.shortLabel}
            loading="lazy"
            className="w-3.5 h-3.5 object-contain rounded-xs"
          />
        )}
        <span>{badge.shortLabel}</span>
      </span>
    );
  };

  // Sub tabs
  const [activeSubTab, setActiveSubTab] = useState<ProductSubTab>(initialSubTab || 'catalog');
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('table');

  // List management states
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filterCategory, setFilterCategory] = useState('');
  const [filterBrand, setFilterBrand] = useState('');
  const [filterSubBrand, setFilterSubBrand] = useState('');
  const [filterStockStatus, setFilterStockStatus] = useState<'all' | 'instock' | 'lowstock' | 'out'>('all');
  const [sortBy, setSortBy] = useState<'name' | 'stock' | 'price'>('name');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 30;

  // Bounded 30/page server-side cursor pagination states
  const [pageProducts, setPageProducts] = useState<Product[]>(() => products);
  const [pageIndex, setPageIndex] = useState(0);
  const [cursorHistory, setCursorHistory] = useState<Array<QueryDocumentSnapshot<DocumentData> | null>>([null]);
  const [nextCursor, setNextCursor] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [hasMorePage, setHasMorePage] = useState(false);
  const [pageLoading, setPageLoading] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [remoteFetchedProduct, setRemoteFetchedProduct] = useState<Product | null>(null);
  const [exportingAllCatalog, setExportingAllCatalog] = useState(false);
  const [internalRefreshTick, setInternalRefreshTick] = useState(0);
  const prevRefreshNonceRef = useRef(refreshNonce);
  const prevInternalRefreshTickRef = useRef(0);
  const pageIndexRef = useRef(0);
  pageIndexRef.current = pageIndex;
  const cursorHistoryRef = useRef<Array<QueryDocumentSnapshot<DocumentData> | null>>([null]);
  cursorHistoryRef.current = cursorHistory;

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 450);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setCurrentPage(1);
    setPageIndex(0);
    setCursorHistory([null]);
    setNextCursor(null);
    setHasMorePage(false);
  }, [debouncedSearch, filterCategory, filterBrand, filterSubBrand, filterStockStatus, sortBy, sortOrder, activeSubTab, globalBrandFilter]);

  // Pending Products Queue & Review states (always fresh from server)
  const [pendingItems, setPendingItems] = useState<Product[]>([]);
  const [pendingCursor, setPendingCursor] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [pendingHasMore, setPendingHasMore] = useState(false);
  const [pendingLoadingMore, setPendingLoadingMore] = useState(false);
  const [pendingLoadedOnce, setPendingLoadedOnce] = useState(false);
  const [pendingLastLoadedAt, setPendingLastLoadedAt] = useState<number | null>(null);
  const [pendingReconcileNote, setPendingReconcileNote] = useState('');
  const [showDuplicatesPanel, setShowDuplicatesPanel] = useState(false);
  const [dupSelectedKeepByGroup, setDupSelectedKeepByGroup] = useState<Record<string, string>>({});
  const [dupDeletingGroupKey, setDupDeletingGroupKey] = useState<string | null>(null);
  const pendingLoadTokenRef = useRef(0);
  const lastPendingEffectKeyRef = useRef('');
  const [preservePendingEdit, setPreservePendingEdit] = useState(false);
  const [reviewProductId, setReviewProductId] = useState<string | null>(null);
  const [pendingSearch, setPendingSearch] = useState('');
  const [pendingSubBrandFilter, setPendingSubBrandFilter] = useState('');
  const [pendingSubmitterFilter, setPendingSubmitterFilter] = useState('');
  const [pendingLoading, setPendingLoading] = useState(false);
  const [pendingError, setPendingError] = useState<string | null>(null);
  const [pendingActionLoadingId, setPendingActionLoadingId] = useState<string | null>(null);
  const [rejectModalProduct, setRejectModalProduct] = useState<Product | null>(null);
  const [rejectModalReason, setRejectModalReason] = useState('');
  const [rejectModalError, setRejectModalError] = useState('');
  const [submittingReject, setSubmittingReject] = useState(false);

  const pendingDuplicateGroups = useMemo(
    () => findDuplicateGroupsInPending(pendingItems),
    [pendingItems]
  );
  const pendingDuplicateIds = useMemo(
    () => getDuplicateProductIds(pendingDuplicateGroups),
    [pendingDuplicateGroups]
  );

  const effectiveProducts = useMemo(() => {
    const map = new Map<string, Product>();
    products.forEach((p) => {
      if (p?.id) map.set(p.id, p);
    });
    pageProducts.forEach((p) => {
      if (p?.id) map.set(p.id, p);
    });
    pendingItems.forEach((p) => {
      if (p?.id) map.set(p.id, p);
    });
    if (remoteFetchedProduct?.id) {
      map.set(remoteFetchedProduct.id, remoteFetchedProduct);
    }
    return Array.from(map.values());
  }, [products, pageProducts, pendingItems, remoteFetchedProduct]);

  const loadPendingFresh = async (append: boolean = false) => {
    const token = ++pendingLoadTokenRef.current;
    if (append) {
      setPendingLoadingMore(true);
    } else {
      setPendingLoading(true);
      setPageLoading(true);
      setPendingReconcileNote('');
    }
    setPendingError(null);
    setPageError(null);

    try {
      const res = await getPendingApprovalsFreshPage({
        pageSize: 100,
        cursor: append ? pendingCursor : null,
        isSuperAdmin,
        actorUid: user?.id,
        skipReconcile: append,
      });
      if (token !== pendingLoadTokenRef.current) return;

      const freshRows = res.items || [];
      if (append) {
        setPendingItems((prev) => {
          const map = new Map<string, Product>();
          prev.forEach((p) => map.set(p.id, p));
          freshRows.forEach((p) => map.set(p.id, p));
          return Array.from(map.values());
        });
      } else {
        setPendingItems(freshRows);
        setPageProducts(freshRows);
        setPendingLoadedOnce(true);
        setPendingLastLoadedAt(Date.now());
        if (res.reconciled && typeof res.previousPendingCount === 'number') {
          setPendingReconcileNote(
            `Counter synced: ${res.previousPendingCount} → ${freshRows.length}`
          );
        }
      }
      setPendingCursor(res.lastDoc || null);
      setPendingHasMore(Boolean(res.hasMore));
    } catch (err: any) {
      if (token !== pendingLoadTokenRef.current) return;
      const msg = err?.message || 'Failed to load pending products from server.';
      setPendingError(msg);
      setPageError(msg);
    } finally {
      if (token === pendingLoadTokenRef.current) {
        setPendingLoading(false);
        setPendingLoadingMore(false);
        setPageLoading(false);
      }
    }
  };

  const loadPagedTab = async (
    targetIdx: number,
    cursorOverride: QueryDocumentSnapshot<DocumentData> | null | undefined,
    forceRefresh: boolean = false
  ) => {
    if (activeSubTab === 'pending') {
      await loadPendingFresh(false);
      return;
    }

    const paginatedTabs: ProductSubTab[] = [
      'catalog',
      'out_of_stock',
      'archive',
      'deletion_requests',
    ];
    if (!paginatedTabs.includes(activeSubTab)) return;

    setPageLoading(true);
    setPageError(null);

    try {
      const cursor = cursorOverride !== undefined
        ? cursorOverride
        : (cursorHistoryRef.current[targetIdx] ?? null);

      if (activeSubTab === 'catalog' && debouncedSearch.trim()) {
        const items = await searchProductsBounded(debouncedSearch.trim(), pageSize);
        setPageProducts(items);
        setPageIndex(0);
        setNextCursor(null);
        setHasMorePage(false);
      } else if (activeSubTab === 'catalog' && filterStockStatus === 'lowstock') {
        const items = await getLowStockProductsBounded(pageSize, forceRefresh);
        setPageProducts(items);
        setPageIndex(0);
        setNextCursor(null);
        setHasMorePage(false);
      } else {
        const res = await getProductsPage(
          activeSubTab === 'catalog'
            ? filterStockStatus === 'out'
              ? { pageSize, archived: false, stockStatus: 'out_of_stock', cursor, forceRefresh }
              : { pageSize, archived: false, status: 'approved', cursor, forceRefresh }
            : activeSubTab === 'out_of_stock'
              ? { pageSize, archived: false, stockStatus: 'out_of_stock', cursor, forceRefresh }
              : activeSubTab === 'archive'
                ? { pageSize, archived: true, cursor, forceRefresh }
                : { pageSize, deletionStatus: 'pending_approval', cursor, forceRefresh }
        );
        setPageProducts(res.items || []);
        setPageIndex(targetIdx);
        setNextCursor(res.lastDoc || null);
        setHasMorePage(Boolean(res.hasMore));
        if (res.lastDoc) {
          setCursorHistory((prev) => {
            const next = prev.slice(0, targetIdx + 1);
            next[targetIdx + 1] = res.lastDoc;
            return next;
          });
        }
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to load products page.';
      setPageError(msg);
    } finally {
      setPageLoading(false);
    }
  };

  useEffect(() => {
    const nonceChanged = refreshNonce !== prevRefreshNonceRef.current;
    const internalTickChanged = internalRefreshTick !== prevInternalRefreshTickRef.current;
    prevRefreshNonceRef.current = refreshNonce;
    prevInternalRefreshTickRef.current = internalRefreshTick;
    const force = nonceChanged || internalTickChanged;
    if (activeSubTab === 'pending') {
      const pendingKey = `${activeSubTab}:${refreshNonce}:${internalRefreshTick}`;
      if (pendingKey === lastPendingEffectKeyRef.current) return;
      lastPendingEffectKeyRef.current = pendingKey;
      void loadPendingFresh(false);
      return;
    }
    lastPendingEffectKeyRef.current = '';
    const idx = force ? pageIndexRef.current : 0;
    const cursor = force ? (cursorHistoryRef.current[idx] ?? null) : null;
    void loadPagedTab(idx, cursor, force);
  }, [activeSubTab, debouncedSearch, filterStockStatus, refreshNonce, internalRefreshTick]);

  // Detail / Action States
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [detailModalTab, setDetailModalTab] = useState<'overview' | 'stock_history'>('overview');
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [editModeProduct, setEditModeProduct] = useState<Product | null>(null);

  // Admin "Set Variant Prices" Quick Modal State
  const [priceEditorProduct, setPriceEditorProduct] = useState<Product | null>(null);
  const [priceEditorVariants, setPriceEditorVariants] = useState<Variant[]>([]);
  const [priceEditorSaving, setPriceEditorSaving] = useState(false);
  const [priceEditorError, setPriceEditorError] = useState('');

  // Bulk Selling Sub-Brand Assignment Modal
  const [isBulkBrandModalOpen, setIsBulkBrandModalOpen] = useState(false);
  const [bulkTargetBrand, setBulkTargetBrand] = useState<string>(defaultSellingSubBrand);
  const [bulkAssigning, setBulkAssigning] = useState(false);

  // Category and Brand editing state
  const [newCatName, setNewCatName] = useState('');
  const [newCatSub, setNewCatSub] = useState('');
  const [newBrandName, setNewBrandName] = useState('');
  const [newBrandLogoUrl, setNewBrandLogoUrl] = useState('');
  const [newBrandSubBrands, setNewBrandSubBrands] = useState<string[]>([defaultSellingSubBrand]);
  const [newBrandCategories, setNewBrandCategories] = useState<string[]>([]);

  const [editingBrandLogoUrl, setEditingBrandLogoUrl] = useState('');
  const [editingBrandSubBrands, setEditingBrandSubBrands] = useState<string[]>([]);
  const [editingBrandCategories, setEditingBrandCategories] = useState<string[]>([]);
  
  const [deletingCatId, setDeletingCatId] = useState<string | null>(null);
  const [deletingBrandId, setDeletingBrandId] = useState<string | null>(null);

  // Attributes states
  const [newColorName, setNewColorName] = useState('');
  const [newModelName, setNewModelName] = useState('');
  const [deletingColorId, setDeletingColorId] = useState<string | null>(null);
  const [deletingModelId, setDeletingModelId] = useState<string | null>(null);
  
  // Inline edit states for categories & brands
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingCatName, setEditingCatName] = useState<string>('');
  const [editingBrandId, setEditingBrandId] = useState<string | null>(null);
  const [editingBrandName, setEditingBrandName] = useState<string>('');

  // Custom confirmation dialog state
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  } | null>(null);

  // General Status State
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState('');
  const [formWarning, setFormWarning] = useState('');

  useEffect(() => {
    const handleMirrorWarning = (e: Event) => {
      const msg = (e as CustomEvent<{ message?: string }>)?.detail?.message;
      if (msg) {
        setFormWarning(msg);
      }
    };
    window.addEventListener(STAFF_CATALOG_WARNING_EVENT, handleMirrorWarning);
    return () => window.removeEventListener(STAFF_CATALOG_WARNING_EVENT, handleMirrorWarning);
  }, []);

  // Bulk CSV Upload State
  const [isCsvModalOpen, setIsCsvModalOpen] = useState(false);
  const [isResellerSyncModalOpen, setIsResellerSyncModalOpen] = useState(false);
  const [isRebuildCatalogModalOpen, setIsRebuildCatalogModalOpen] = useState(false);
  const [csvError, setCsvError] = useState('');
  const [csvSuccess, setCsvSuccess] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Bulk Export State & Dropdown
  const [isExportDropdownOpen, setIsExportDropdownOpen] = useState(false);
  const exportDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (exportDropdownRef.current && !exportDropdownRef.current.contains(event.target as Node)) {
        setIsExportDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const doesProductBelongInSubTab = (
    product: Product,
    subTab: ProductSubTab,
    stockFilter: string
  ): boolean => {
    if (subTab === 'catalog') {
      if (stockFilter === 'out') {
        return !product.archived && product.stockStatus === 'out_of_stock';
      }
      return !product.archived && product.status === 'approved' && product.stockStatus !== 'out_of_stock';
    }
    if (subTab === 'out_of_stock') {
      return !product.archived && (product.stockStatus === 'out_of_stock' || getProductAvailableStock(product) <= 0);
    }
    if (subTab === 'pending') {
      return !product.archived && product.status === 'pending_review';
    }
    if (subTab === 'archive') {
      return Boolean(product.archived);
    }
    if (subTab === 'deletion_requests') {
      return product.deletionStatus === 'pending_approval';
    }
    return false;
  };

  const applyLocalProductMutation = (product: Product, action: 'upsert' | 'remove') => {
    if (!product?.id) return;
    if (action === 'remove') {
      setPageProducts((prev) => prev.filter((p) => p.id !== product.id));
      setPendingItems((prev) => {
        const had = prev.some((p) => p.id === product.id);
        if (!had) return prev;
        const next = prev.filter((p) => p.id !== product.id);
        if (pendingLoadedOnce && !pendingHasMore) {
          syncProductBadgePendingCountCache(next.length);
        }
        return next;
      });
      setRemoteFetchedProduct((prev) => (prev?.id === product.id ? null : prev));
      setSelectedProduct((prev) => (prev?.id === product.id ? null : prev));
      onProductMutated?.(product, 'remove');
      return;
    }

    const isPendingDoc = product.status === 'pending_review' && !product.archived;
    setPendingItems((prev) => {
      const idx = prev.findIndex((p) => p.id === product.id);
      let next = prev;
      if (isPendingDoc) {
        if (idx !== -1) {
          next = [...prev];
          next[idx] = product;
        } else {
          next = [product, ...prev];
        }
      } else if (idx !== -1) {
        next = prev.filter((p) => p.id !== product.id);
      }
      if (next !== prev && pendingLoadedOnce && !pendingHasMore) {
        syncProductBadgePendingCountCache(next.length);
      }
      return next;
    });

    const belongsHere = doesProductBelongInSubTab(product, activeSubTab, filterStockStatus);
    setPageProducts((prev) => {
      const idx = prev.findIndex((p) => p.id === product.id);
      if (belongsHere) {
        if (idx !== -1) {
          const next = [...prev];
          next[idx] = product;
          return next;
        }
        return [product, ...prev];
      }
      return idx !== -1 ? prev.filter((p) => p.id !== product.id) : prev;
    });

    setRemoteFetchedProduct((prev) => {
      if (prev?.id === product.id) return product;
      if (!isSuperAdmin && !product.archived && (product.status === 'pending_review' || product.status === 'rejected')) {
        return product;
      }
      return prev;
    });
    setSelectedProduct((prev) => (prev?.id === product.id ? product : prev));
    onProductMutated?.(product, 'upsert');
  };

  // Explicit user Refresh button for current queue (single server-fresh reload)
  const refreshQueueWithState = async () => {
    setPendingLoading(true);
    setPendingError(null);
    try {
      if (activeSubTab === 'pending') {
        await loadPendingFresh(false);
        return;
      }
      await loadPagedTab(
        pageIndexRef.current,
        cursorHistoryRef.current[pageIndexRef.current] ?? null,
        true
      );
      await onRefreshData?.(true, { tab: 'products', subTab: activeSubTab, skipProductsBump: true });
    } catch (err: any) {
      setPendingError(err?.message || 'Failed to load pending products queue.');
    } finally {
      setPendingLoading(false);
    }
  };

  const handleCleanupDuplicateGroup = (
    group: PendingDuplicateGroup,
    mode: 'newest' | 'oldest' | 'selected'
  ) => {
    if (!isSuperAdmin) return;
    const selectedKeep = dupSelectedKeepByGroup[group.groupKey];
    const { keepId, deleteIds } = pickKeepAndDeleteIds(group, mode, selectedKeep);
    if (deleteIds.length === 0) return;
    const keepProd = group.products.find((p) => p.id === keepId);
    const modeLabel =
      mode === 'newest' ? 'newest' : mode === 'oldest' ? 'oldest' : 'selected';
    showConfirm(
      `Delete ${deleteIds.length} Duplicate Product${deleteIds.length > 1 ? 's' : ''}?`,
      `Keep the ${modeLabel} entry ("${keepProd?.name || keepId}", SKU: ${keepProd?.sku || '—'}) and permanently delete the other ${deleteIds.length} duplicate pending submission(s). The pending counter will be updated in the same transaction.`,
      async () => {
        setDupDeletingGroupKey(group.groupKey);
        setFormError('');
        setFormSuccess('');
        try {
          const result = await batchDeletePendingDuplicates(deleteIds, user?.id);
          if (result.deletedIds.length > 0) {
            const deletedSet = new Set(result.deletedIds);
            setPendingItems((prev) => {
              const next = prev.filter((p) => !deletedSet.has(p.id));
              if (result.newPendingCount === null && !pendingHasMore) {
                syncProductBadgePendingCountCache(next.length);
              }
              return next;
            });
            setPageProducts((prev) => prev.filter((p) => !deletedSet.has(p.id)));
          }
          setFormSuccess(
            `Deleted ${result.deletedIds.length} duplicate product(s).${
              result.skippedIds.length > 0
                ? ` Skipped ${result.skippedIds.length} non-pending item(s).`
                : ''
            }`
          );
          setTimeout(() => setFormSuccess(''), 4000);
        } catch (err: any) {
          console.error('Duplicate cleanup failed:', err);
          setFormError(err?.message || 'Failed to delete duplicate pending products.');
          setTimeout(() => setFormError(''), 5000);
        } finally {
          setDupDeletingGroupKey(null);
        }
      }
    );
  };

  const handleViewExistingProduct = async (productId: string) => {
    const cleanId = String(productId || '').trim();
    if (!cleanId) return;
    try {
      const localMatch =
        effectiveProducts.find((p) => p.id === cleanId) ||
        findProductInLocalCaches(cleanId);
      const target = localMatch || (await getProductById(cleanId, true));
      if (!target) {
        setFormError(`Could not open product ID "${cleanId}" — it may have been removed.`);
        setTimeout(() => setFormError(''), 4000);
        return;
      }
      setIsDrawerOpen(false);
      setEditModeProduct(null);
      setPreservePendingEdit(false);
      setRemoteFetchedProduct(target);
      if (target.status === 'pending_review' && isSuperAdmin) {
        setReviewProductId(target.id);
      } else {
        setSelectedProduct(target);
        setDetailModalTab('overview');
      }
    } catch (err: any) {
      setFormError(err?.message || 'Unable to load existing product.');
      setTimeout(() => setFormError(''), 4000);
    }
  };

  // Quick Inline Pricing & Stock Edit State
  const [inlineEditProductId, setInlineEditProductId] = useState<string | null>(null);
  const [inlinePrice, setInlinePrice] = useState<number>(0);
  const [inlineStock, setInlineStock] = useState<number>(0);

  const handleOpenVariantPriceEditor = (product: Product, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!isAdminOrOwner) return;
    setPriceEditorError('');
    setPriceEditorProduct(product);
    setPriceEditorVariants(
      (product.variants || []).map((v, idx) => ({
        ...v,
        variantSku: v.variantSku || resolveVariantSkuFallback(product.sku, idx),
        sameAsProductPrice: v.sameAsProductPrice ?? true,
        sellingPrice:
          v.sameAsProductPrice !== false
            ? Number(product.sellingPrice) || 0
            : Number(v.sellingPrice ?? product.sellingPrice) || 0,
        costPrice:
          v.sameAsProductPrice !== false
            ? Number(product.costPrice) || 0
            : Number(v.costPrice ?? product.costPrice) || 0,
      }))
    );
  };

  const handleSaveVariantPrices = async () => {
    if (!priceEditorProduct || !isAdminOrOwner) return;
    setPriceEditorError('');
    for (const v of priceEditorVariants) {
      if ((Number(v.sellingPrice) || 0) < 0 || (Number(v.costPrice) || 0) < 0) {
        setPriceEditorError('Purchase and selling prices cannot be negative.');
        return;
      }
    }
    setPriceEditorSaving(true);
    try {
      const normalizedVariants = priceEditorVariants.map((v) => {
        const useBase = v.sameAsProductPrice !== false;
        return {
          ...v,
          sameAsProductPrice: useBase,
          sellingPrice: useBase
            ? Number(priceEditorProduct.sellingPrice) || 0
            : Number(v.sellingPrice) || 0,
          costPrice: useBase
            ? Number(priceEditorProduct.costPrice) || 0
            : Number(v.costPrice) || 0,
        };
      });
      const existingHistory: ProductEditHistoryEntry[] = Array.isArray(priceEditorProduct.editHistory)
        ? priceEditorProduct.editHistory
        : [];
      const diff = buildProductFieldDiff(
        priceEditorProduct,
        { ...priceEditorProduct, variants: normalizedVariants },
        canViewCost
      );
      const historyEntry: ProductEditHistoryEntry | null =
        diff.length > 0
          ? {
              id: `eh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              editedByUid: user?.id || '',
              editedByName: user?.name || 'Admin',
              editedByRole: user?.role || 'admin',
              editedAt: Date.now(),
              action: 'edited',
              note: 'Updated variant pricing via Set Variant Prices',
              changes: diff,
            }
          : null;

      const nextEditHistory = historyEntry ? [...existingHistory, historyEntry] : existingHistory;
      await updateProduct(priceEditorProduct.id, {
        variants: normalizedVariants,
        ...(historyEntry ? { editHistory: nextEditHistory } : {}),
      });
      const updatedProd =
        findProductInLocalCaches(priceEditorProduct.id) ||
        normalizeProduct(priceEditorProduct.id, {
          ...priceEditorProduct,
          variants: normalizedVariants,
          ...(historyEntry ? { editHistory: nextEditHistory } : {}),
        });
      applyLocalProductMutation(updatedProd, 'upsert');
      setPriceEditorProduct(null);
      setFormSuccess(`Updated variant prices for "${priceEditorProduct.name}".`);
      setTimeout(() => setFormSuccess(''), 3000);
    } catch (err: any) {
      setPriceEditorError(err?.message || 'Failed to save variant prices.');
    } finally {
      setPriceEditorSaving(false);
    }
  };

  const handleStartInlineEdit = (product: Product, e: React.MouseEvent) => {
    e.stopPropagation();
    if ((product.variants || []).length > 1 && isAdminOrOwner) {
      handleOpenVariantPriceEditor(product, e);
      return;
    }
    setInlineEditProductId(product.id);
    setInlinePrice(product.sellingPrice || 0);
    const totalStock = getActiveVariants(product).reduce((sum, v) => sum + (v.stock || 0), 0);
    setInlineStock(totalStock);
  };

  const handleSaveInlineEdit = async (product: Product, e: React.MouseEvent) => {
    e.stopPropagation();
    setFormError('');
    setFormSuccess('');
    try {
      const reservedSum = (product.variants || []).reduce((s, v) => s + (Number(v.reservedQty) || 0), 0);
      const nextStock = Number(inlineStock) || 0;
      const nextSellingPrice = Math.max(0, Number(inlinePrice) || 0);
      if (nextStock < reservedSum) {
        setFormError(`Cannot reduce stock below ${reservedSum} pcs currently reserved for Pre-Orders.`);
        setTimeout(() => setFormError(''), 4000);
        return;
      }

      const newVariants = (product.variants || []).map((v) =>
        v.sameAsProductPrice !== false
          ? { ...v, sellingPrice: nextSellingPrice }
          : v
      );
      if (newVariants.length > 0) {
        const otherVariantsStock = newVariants.slice(1).reduce((s, v) => s + (Number(v.stock) || 0), 0);
        const firstReserved = Number(newVariants[0].reservedQty) || 0;
        const firstNewStock = Math.max(0, nextStock - otherVariantsStock);
        if (firstNewStock < firstReserved) {
          setFormError(`First variant has ${firstReserved} pcs reserved for Pre-Orders.`);
          setTimeout(() => setFormError(''), 4000);
          return;
        }
        newVariants[0] = { ...newVariants[0], stock: firstNewStock };
      } else {
        newVariants.push({
          id: '1',
          color: 'Default',
          model: 'Standard',
          stock: nextStock,
          sameAsProductPrice: true,
          sellingPrice: nextSellingPrice,
          costPrice: Number(product.costPrice) || 0,
        });
      }

      await updateProduct(product.id, {
        sellingPrice: nextSellingPrice,
        variants: newVariants
      });

      const updatedProd =
        findProductInLocalCaches(product.id) ||
        normalizeProduct(product.id, {
          ...product,
          sellingPrice: nextSellingPrice,
          variants: newVariants,
        });
      applyLocalProductMutation(updatedProd, 'upsert');
      setInlineEditProductId(null);
      setFormSuccess(`Updated "${product.name}" price & stock successfully!`);
      setTimeout(() => setFormSuccess(''), 3000);
    } catch (err: any) {
      setFormError(err.message || 'Failed to update product inline.');
      setTimeout(() => setFormError(''), 4000);
    }
  };

  // Category CRUD states
  const [newCatLevel, setNewCatLevel] = useState<'main' | 'sub' | 'child'>('main');
  const [newCatParentMainId, setNewCatParentMainId] = useState('');
  const [newCatParentSubId, setNewCatParentSubId] = useState('');

  // Custom confirmation trigger
  const showConfirm = (title: string, message: string, onConfirm: () => void) => {
    setConfirmDialog({
      isOpen: true,
      title,
      message,
      onConfirm: () => {
        onConfirm();
        setConfirmDialog(null);
      }
    });
  };

  const handleUpdateCategory = async (id: string, name: string, level: 'main' | 'sub' | 'child', parentId: string | null) => {
    if (!name.trim()) return;
    setFormError('');
    setFormSuccess('');
    try {
      const cleanName = name.trim();
      await updateCategory(id, cleanName, level, parentId);
      setEditingCatId(null);
      onCategoryMutated?.({ id, name: cleanName, level, parentId }, 'upsert');
      setFormSuccess('Category renamed successfully!');
      setTimeout(() => setFormSuccess(''), 3500);
    } catch (err: any) {
      setFormError(err.message || 'Failed to update category.');
      setTimeout(() => setFormError(''), 3500);
    }
  };

  const handleUpdateBrand = async (
    id: string, 
    name: string, 
    logoUrl?: string, 
    subBrands?: string[], 
    categories?: string[]
  ) => {
    if (!name.trim()) return;
    setFormError('');
    setFormSuccess('');
    try {
      const cleanName = name.trim();
      await updateBrand(id, cleanName, logoUrl, subBrands, categories);
      setEditingBrandId(null);
      onBrandMutated?.(
        {
          id,
          name: cleanName,
          ...(logoUrl !== undefined ? { logoUrl } : {}),
          ...(subBrands !== undefined ? { associatedSubBrands: subBrands } : {}),
          ...(categories !== undefined ? { associatedCategories: categories } : {}),
        },
        'upsert'
      );
      setFormSuccess('Brand updated successfully!');
      setTimeout(() => setFormSuccess(''), 3500);
    } catch (err: any) {
      setFormError(err.message || 'Failed to update brand.');
      setTimeout(() => setFormError(''), 3500);
    }
  };


  // Barcode & bulk printing states
  const [selectedBarcodeTab, setSelectedBarcodeTab] = useState<'sku' | 'variants'>('sku');
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);

  // Helper to download a single barcode as a PNG image using canvas
  const downloadBarcodePng = async (value: string, label: string, subLabel?: string) => {
    const canvas = document.createElement('canvas');
    canvas.width = 450;  // 1.5 inches @ 300 DPI
    canvas.height = 300; // 1.0 inches @ 300 DPI
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    try {
      const { default: JsBarcode } = await import('jsbarcode');
      // 1. White Background with adequate margin
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 450, 300);

      // 2. Product name (small bold text at the top)
      ctx.font = 'bold 22px Helvetica, Arial, sans-serif';
      ctx.fillStyle = '#0f172a'; // Slate 900
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';

      let displayName = label;
      if (displayName.length > 25) {
        displayName = displayName.substring(0, 23) + '...';
      }
      ctx.fillText(displayName, 225, 25);

      // 3. Variant info (e.g. "Black / Standard") - smaller text below product name
      if (subLabel) {
        ctx.font = '16px Helvetica, Arial, sans-serif';
        ctx.fillStyle = '#64748b'; // Slate 500
        let displaySub = subLabel;
        if (displaySub.length > 30) {
          displaySub = displaySub.substring(0, 27) + '...';
        }
        ctx.fillText(displaySub, 225, 55);
      }

      // 4. Barcode image
      const tempCanvas = document.createElement('canvas');
      JsBarcode(tempCanvas, value, {
        format: 'CODE128',
        width: 3.5, // Thick bars for perfect scannability
        height: 100,
        displayValue: false, // Rendered manually
        margin: 0,
        background: '#ffffff',
      });

      // Draw the barcode image wide as possible (with 20px padding left/right) and centered
      const barcodeWidth = 410; // 450 - 20 * 2
      const barcodeHeight = 145;
      const barcodeX = 20;
      const barcodeY = subLabel ? 85 : 70;
      ctx.drawImage(tempCanvas, barcodeX, barcodeY, barcodeWidth, barcodeHeight);

      // 5. Short code below the barcode (Courier/Monospace, Slate 800)
      ctx.font = 'bold 20px "Courier New", Courier, monospace';
      ctx.fillStyle = '#1e293b';
      ctx.fillText(value, 225, 255);

      const dataUrl = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = `barcode-${label.replace(/[^a-zA-Z0-9]/g, '_')}-${value}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      console.error('Failed to generate PNG download:', err);
    }
  };

  // Helper to print sheet of barcodes for a single product (primary or variants)
  const printProductLabelSheet = async (product: Product, mode: 'primary' | 'variants') => {
    const itemsToPrint: { value: string; label: string; subLabel?: string; priceLabel?: string }[] = [];
    
    if (mode === 'primary') {
      // Print 36 copies of the primary barcode to fill a standard A4 sheet (4x9 grid)
      const sellRange = getProductSellingPriceRange(product);
      const primaryPrice = sellRange.isRange ? undefined : `৳${sellRange.min.toLocaleString()}`;
      for (let i = 0; i < 36; i++) {
        itemsToPrint.push({
          value: product.barcodeValue || product.sku,
          label: product.name,
          subLabel: 'Primary SKU Code',
          priceLabel: primaryPrice,
        });
      }
    } else {
      // Print copies for active variants (fallback to all if all archived). Fill the 36-slot sheet
      const activeList = getActiveVariants(product);
      const variantsList = activeList.length > 0 ? activeList : (product.variants || []);
      const repeatCount = Math.max(1, Math.floor(36 / (variantsList.length || 1)));
      variantsList.forEach(v => {
        const cleanColor = (v.color || 'Default').trim();
        const cleanModel = (v.model || 'Standard').trim();
        const vColorCode = cleanColor.toUpperCase().replace(/[^A-Z0-9]/g, '-').replace(/-+/g, '-');
        const vModelCode = cleanModel.toUpperCase().replace(/[^A-Z0-9]/g, '-').replace(/-+/g, '-');
        const fallbackBarcode = `${product.sku}-${vColorCode}-${vModelCode}`;
        const vPrice = resolveVariantSellingPrice(product, v);
        
        for (let i = 0; i < repeatCount; i++) {
          itemsToPrint.push({
            value: v.barcodeValue || fallbackBarcode,
            label: product.name,
            subLabel: formatVariantLabel(v),
            priceLabel: `৳${vPrice.toLocaleString()}`,
          });
        }
      });
    }

    await generateBarcodePDF(itemsToPrint, `${product.name}_Labels`);
  };

  // Helper to bulk download barcode sheets for selected products
  const handleBulkBarcodeDownload = async () => {
    const selectedProducts = effectiveProducts.filter(p => selectedProductIds.includes(p.id));
    if (selectedProducts.length === 0) return;

    const itemsToPrint: { value: string; label: string; subLabel?: string; priceLabel?: string }[] = [];
    selectedProducts.forEach(product => {
      const activeVariants = getActiveVariants(product);
      const list = activeVariants.length > 0 ? activeVariants : (product.variants || []);
      if (list.length > 0) {
        list.forEach(v => {
          const cleanColor = (v.color || 'Default').trim();
          const cleanModel = (v.model || 'Standard').trim();
          const vColorCode = cleanColor.toUpperCase().replace(/[^A-Z0-9]/g, '-').replace(/-+/g, '-');
          const vModelCode = cleanModel.toUpperCase().replace(/[^A-Z0-9]/g, '-').replace(/-+/g, '-');
          const fallbackBarcode = `${product.sku}-${vColorCode}-${vModelCode}`;
          const vPrice = resolveVariantSellingPrice(product, v);
          
          itemsToPrint.push({
            value: v.barcodeValue || fallbackBarcode,
            label: product.name,
            subLabel: formatVariantLabel(v),
            priceLabel: `৳${vPrice.toLocaleString()}`,
          });
        });
      } else {
        itemsToPrint.push({
          value: product.barcodeValue || product.sku,
          label: product.name,
          subLabel: 'Standard Unit',
          priceLabel: `৳${Number(product.sellingPrice || 0).toLocaleString()}`,
        });
      }
    });

    await generateBarcodePDF(itemsToPrint, `Bulk_${selectedProducts.length}_Products`);
  };

  // Handle drawer auto-trigger
  useEffect(() => {
    if (initialAddMode) {
      openAddDrawer();
    }
  }, [initialAddMode]);

  useEffect(() => {
    if (!initialSubTab) return;
    if (initialSubTab === 'attributes' && isStaff) {
      setActiveSubTab('catalog');
      return;
    }
    if (
      (initialSubTab === 'pending' || initialSubTab === 'archive' || initialSubTab === 'deletion_requests') &&
      !isSuperAdmin
    ) {
      setActiveSubTab('catalog');
      return;
    }
    setActiveSubTab(initialSubTab);
  }, [initialSubTab, isStaff, isSuperAdmin]);

  const handleSelectSubTab = (tab: ProductSubTab) => {
    setActiveSubTab(tab);
    onSubTabChange?.(tab);
  };

  useEffect(() => {
    if (!initialProductId) return;
    let cancelled = false;
    const openByProduct = (p: Product | null) => {
      if (cancelled || !p) return;
      setRemoteFetchedProduct(p);
      if (p.status === 'pending_review' && (isSuperAdmin || p.submittedBy?.uid === user?.id || p.createdById === user?.id)) {
        setReviewProductId(p.id);
      } else {
        setSelectedProduct(p);
      }
      if (clearInitialProductId) {
        clearInitialProductId();
      }
    };

    const existing = effectiveProducts.find(p => p.id === initialProductId);
    if (existing) {
      openByProduct(existing);
      return;
    }

    getProductById(initialProductId)
      .then((fetched) => {
        if (fetched) {
          openByProduct(fetched);
        } else if (!cancelled && clearInitialProductId) {
          clearInitialProductId();
        }
      })
      .catch(() => {
        if (!cancelled && clearInitialProductId) {
          clearInitialProductId();
        }
      });

    return () => {
      cancelled = true;
    };
  }, [initialProductId, effectiveProducts, clearInitialProductId, isSuperAdmin, user?.id]);

  // Reset product detail modal to Overview on every product open/change (0 stockLogs reads on open)
  useEffect(() => {
    setDetailModalTab('overview');
  }, [selectedProduct?.id]);

  // Allow Escape key to close the Product Overview modal when no child modal sits above it
  useEffect(() => {
    if (!selectedProduct || typeof window === 'undefined') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (confirmDialog?.isOpen || priceEditorProduct || isDrawerOpen || isBulkBrandModalOpen) return;
      setSelectedProduct(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedProduct, confirmDialog?.isOpen, priceEditorProduct, isDrawerOpen, isBulkBrandModalOpen]);

  // Open Add Product Modal
  const openAddDrawer = () => {
    setEditModeProduct(null);
    setPreservePendingEdit(false);
    setIsDrawerOpen(true);
  };

  // Open Edit Product Modal
  const openEditDrawer = (product: Product, preservePending: boolean = false) => {
    setEditModeProduct(product);
    setPreservePendingEdit(preservePending || product.status === 'pending_review');
    setIsDrawerOpen(true);
  };

  // Pending Queue Approval & Rejection Logic (preserves Super Admin only approval rules)
  const executeApproveProduct = async (product: Product) => {
    if (!isSuperAdmin) return;
    setPendingActionLoadingId(product.id);
    setFormError('');
    setFormSuccess('');
    try {
      const nowTs = Date.now();
      const existingHistory: ProductEditHistoryEntry[] = Array.isArray(product.editHistory)
        ? product.editHistory
        : [];
      const approvedEntry: ProductEditHistoryEntry = {
        id: `eh-${nowTs}-${Math.random().toString(36).slice(2, 6)}`,
        editedByUid: user?.id || '',
        editedByName: user?.name || 'Super Admin',
        editedByRole: user?.role || 'superadmin',
        editedAt: nowTs,
        action: 'approved',
        changes: [],
      };

      await updateProduct(product.id, {
        status: 'approved',
        rejectionReason: '',
        approvedBy: {
          uid: user?.id || '',
          name: user?.name || 'Super Admin',
          role: user?.role || 'superadmin',
        },
        approvedAt: nowTs,
        editHistory: [...existingHistory, approvedEntry],
      });

      const submitterUid = product.submittedBy?.uid || product.createdById;
      await addNotification({
        type: 'product_review',
        title: 'Product Approved',
        message: `Your product "${product.name}" (SKU: ${product.sku}) was approved by ${user?.name || 'Super Admin'} and published to the catalog.`,
        targetScreen: 'products',
        subAction: 'catalog',
        targetId: product.id,
        ...(submitterUid ? { targetUserId: submitterUid } : {}),
        forRoles: ['admin', 'manager', 'staff'],
      });

      const approvedProd =
        findProductInLocalCaches(product.id) ||
        normalizeProduct(product.id, {
          ...product,
          status: 'approved',
          rejectionReason: '',
          approvedBy: {
            uid: user?.id || '',
            name: user?.name || 'Super Admin',
            role: user?.role || 'superadmin',
          },
          approvedAt: nowTs,
          editHistory: [...existingHistory, approvedEntry],
        });
      applyLocalProductMutation(approvedProd, 'upsert');
      if (reviewProductId === product.id) {
        setReviewProductId(null);
      }
      setFormSuccess(`Approved "${product.name}" and notified submitter.`);
      setTimeout(() => setFormSuccess(''), 3500);
    } catch (err: any) {
      console.error('Approval failed:', err);
      setFormError(err?.message || `Failed to approve "${product.name}".`);
      setTimeout(() => setFormError(''), 4000);
    } finally {
      setPendingActionLoadingId(null);
    }
  };

  const handleRequestApproveProduct = (product: Product) => {
    if (!isSuperAdmin) return;
    showConfirm(
      'Approve Pending Product?',
      `Approve "${product.name}" (SKU: ${product.sku}) and publish it to the active catalog?`,
      () => {
        executeApproveProduct(product);
      }
    );
  };

  const handleConfirmRejectProduct = async (product: Product, reason: string) => {
    if (!isSuperAdmin) return;
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      throw new Error('Rejection reason is required.');
    }
    setPendingActionLoadingId(product.id);
    setFormError('');
    setFormSuccess('');
    try {
      const nowTs = Date.now();
      const existingHistory: ProductEditHistoryEntry[] = Array.isArray(product.editHistory)
        ? product.editHistory
        : [];
      const rejectedEntry: ProductEditHistoryEntry = {
        id: `eh-${nowTs}-${Math.random().toString(36).slice(2, 6)}`,
        editedByUid: user?.id || '',
        editedByName: user?.name || 'Super Admin',
        editedByRole: user?.role || 'superadmin',
        editedAt: nowTs,
        action: 'rejected',
        note: trimmedReason,
        changes: [],
      };

      await updateProduct(product.id, {
        status: 'rejected',
        rejectionReason: trimmedReason,
        rejectedBy: {
          uid: user?.id || '',
          name: user?.name || 'Super Admin',
          role: user?.role || 'superadmin',
        },
        rejectedAt: nowTs,
        editHistory: [...existingHistory, rejectedEntry],
      });

      const submitterUid = product.submittedBy?.uid || product.createdById;
      await addNotification({
        type: 'product_review',
        title: 'Product Rejected',
        message: `Your product "${product.name}" (SKU: ${product.sku}) was rejected. Reason: ${trimmedReason}`,
        rejectionReason: trimmedReason,
        targetScreen: 'products',
        subAction: 'catalog',
        targetId: product.id,
        ...(submitterUid ? { targetUserId: submitterUid } : {}),
        forRoles: ['admin', 'manager', 'staff'],
      });

      const rejectedProd =
        findProductInLocalCaches(product.id) ||
        normalizeProduct(product.id, {
          ...product,
          status: 'rejected',
          rejectionReason: trimmedReason,
          rejectedBy: {
            uid: user?.id || '',
            name: user?.name || 'Super Admin',
            role: user?.role || 'superadmin',
          },
          rejectedAt: nowTs,
          editHistory: [...existingHistory, rejectedEntry],
        });
      applyLocalProductMutation(rejectedProd, 'upsert');
      if (reviewProductId === product.id) {
        setReviewProductId(null);
      }
      setFormSuccess(`Rejected "${product.name}" and notified submitter.`);
      setTimeout(() => setFormSuccess(''), 3500);
    } catch (err: any) {
      console.error('Rejection failed:', err);
      setFormError(err?.message || `Failed to reject "${product.name}".`);
      setTimeout(() => setFormError(''), 4000);
      throw err;
    } finally {
      setPendingActionLoadingId(null);
    }
  };

  const handleApproveAllPending = (itemsToApprove: Product[]) => {
    if (!isSuperAdmin || itemsToApprove.length === 0) return;
    const safeItems = itemsToApprove.filter((p) => !pendingDuplicateIds.has(p.id));
    const skippedDupes = itemsToApprove.filter((p) => pendingDuplicateIds.has(p.id));
    if (safeItems.length === 0) {
      setShowDuplicatesPanel(true);
      setFormError(
        `All ${skippedDupes.length} selected pending product(s) are flagged as duplicates. Use "Find duplicates" to keep one and delete the rest before approving.`
      );
      setTimeout(() => setFormError(''), 5500);
      return;
    }

    const skipNote =
      skippedDupes.length > 0
        ? ` ${skippedDupes.length} duplicate-flagged product(s) will be SKIPPED so you can resolve them first.`
        : '';

    showConfirm(
      `Approve ${safeItems.length} Pending Product${safeItems.length > 1 ? 's' : ''}?`,
      `This will immediately publish ${safeItems.length} pending product(s) to the active catalog and notify submitters.${skipNote}`,
      async () => {
        setPendingLoading(true);
        setFormError('');
        setFormSuccess('');
        try {
          for (const item of safeItems) {
            const nowTs = Date.now();
            const existingHistory: ProductEditHistoryEntry[] = Array.isArray(item.editHistory)
              ? item.editHistory
              : [];
            const approvedEntry: ProductEditHistoryEntry = {
              id: `eh-${nowTs}-${Math.random().toString(36).slice(2, 6)}`,
              editedByUid: user?.id || '',
              editedByName: user?.name || 'Super Admin',
              editedByRole: user?.role || 'superadmin',
              editedAt: nowTs,
              action: 'approved',
              changes: [],
            };
            await updateProduct(item.id, {
              status: 'approved',
              rejectionReason: '',
              approvedBy: {
                uid: user?.id || '',
                name: user?.name || 'Super Admin',
                role: user?.role || 'superadmin',
              },
              approvedAt: nowTs,
              editHistory: [...existingHistory, approvedEntry],
            });
            const submitterUid = item.submittedBy?.uid || item.createdById;
            await addNotification({
              type: 'product_review',
              title: 'Product Approved',
              message: `Your product "${item.name}" (SKU: ${item.sku}) was approved by ${user?.name || 'Super Admin'} and published to the catalog.`,
              targetScreen: 'products',
              subAction: 'catalog',
              targetId: item.id,
              ...(submitterUid ? { targetUserId: submitterUid } : {}),
              forRoles: ['admin', 'manager', 'staff'],
            });
            const updatedItem =
              findProductInLocalCaches(item.id) ||
              normalizeProduct(item.id, {
                ...item,
                status: 'approved',
                rejectionReason: '',
                approvedAt: nowTs,
                editHistory: [...existingHistory, approvedEntry],
              });
            applyLocalProductMutation(updatedItem, 'upsert');
          }
          if (skippedDupes.length > 0) {
            setShowDuplicatesPanel(true);
            setFormSuccess(
              `Approved ${safeItems.length} product(s). Skipped ${skippedDupes.length} duplicate-flagged item(s) — please review them in Find duplicates.`
            );
          } else {
            setFormSuccess(`Successfully approved all ${safeItems.length} pending products!`);
          }
          setTimeout(() => setFormSuccess(''), 5000);
        } catch (err: any) {
          setFormError(err?.message || 'Failed to approve pending products.');
          setTimeout(() => setFormError(''), 4000);
        } finally {
          setPendingLoading(false);
        }
      }
    );
  };

  // Archive / Soft Delete product
  const handleArchiveProduct = async (product: Product) => {
    if (isStaff) return; // restricted
    showConfirm(
      "Confirm Product Archival",
      `Are you sure you want to archive "${product.name}"?`,
      async () => {
        try {
          await archiveProduct(product.id);
          const archivedProd =
            findProductInLocalCaches(product.id) ||
            normalizeProduct(product.id, { ...product, archived: true });
          applyLocalProductMutation(archivedProd, 'upsert');
          if (selectedProduct?.id === product.id) {
            setSelectedProduct(null);
          }
          setFormSuccess(`Successfully archived "${product.name}".`);
          setTimeout(() => setFormSuccess(''), 3000);
        } catch (err: any) {
          console.error("Archive product failed:", err);
          setFormError(`Failed to archive product: ${err.message || err}`);
        }
      }
    );
  };

  const handleUnarchiveProduct = async (product: Product) => {
    try {
      await updateProduct(product.id, { archived: false });
      const restoredProd =
        findProductInLocalCaches(product.id) ||
        normalizeProduct(product.id, { ...product, archived: false });
      applyLocalProductMutation(restoredProd, 'upsert');
      setFormSuccess(`Successfully restored "${product.name}" to catalog.`);
      setTimeout(() => setFormSuccess(''), 3000);
    } catch (err: any) {
      console.error("Unarchive product failed:", err);
      setFormError(`Failed to restore product: ${err.message || err}`);
    }
  };

  const checkProductReferences = async (
    product: Product
  ): Promise<{ ordersCount: number; invoicesCount: number; logsCount: number }> => {
    try {
      return await checkProductReferencesQuick(product.id, product as Product & { referenceCount?: number });
    } catch (error) {
      console.error("[checkProductReferences] Error checking product references:", error);
      return { ordersCount: 0, invoicesCount: 0, logsCount: 0 };
    }
  };

  const executePermanentDelete = async (product: Product, successCallback: () => void) => {
    try {
      const { ordersCount, invoicesCount, logsCount } = await checkProductReferences(product);
      
      const isReferenced = ordersCount > 0 || invoicesCount > 0 || logsCount > 0;
      
      if (isReferenced) {
        const warningDetails: string[] = [];
        if (ordersCount > 0) warningDetails.push(`${ordersCount} order(s)`);
        if (invoicesCount > 0) warningDetails.push(`${invoicesCount} invoice(s)`);
        if (logsCount > 0) warningDetails.push(`${logsCount} stock log(s)`);
        
        const warningMessage = `This product is referenced in ${warningDetails.join(', ')}. Permanently deleting it may cause those historical records to show incomplete/missing product info. Delete anyway?`;
        
        showConfirm(
          "Warning: Historical References Found!",
          warningMessage,
          async () => {
            try {
              await deleteProduct(product.id);
              successCallback();
            } catch (err: any) {
              setFormError(`Failed to delete product: ${err.message || err}`);
              setTimeout(() => setFormError(''), 3000);
            }
          }
        );
      } else {
        // No references, delete directly
        await deleteProduct(product.id);
        successCallback();
      }
    } catch (err: any) {
      setFormError(`Failed during deletion check: ${err.message || err}`);
      setTimeout(() => setFormError(''), 3000);
    }
  };

  const handleDeleteClick = (product: Product) => {
    if (user?.role === 'superadmin') {
      showConfirm(
        "Permanently Delete Product?",
        `Are you sure you want to permanently delete "${product.name}"? This action cannot be undone.`,
        async () => {
          await executePermanentDelete(product, async () => {
            applyLocalProductMutation(product, 'remove');
            if (selectedProduct?.id === product.id) {
              setSelectedProduct(null);
            }
            setFormSuccess(`Permanently deleted "${product.name}".`);
            setTimeout(() => setFormSuccess(''), 3000);
          });
        }
      );
    } else if (user?.role === 'admin') {
      showConfirm(
        "Submit Deletion Request?",
        `Are you sure you want to submit a deletion request for "${product.name}"? This product will be marked as "Deletion Pending" until a Super Admin approves it.`,
        async () => {
          try {
            const deletionReqAt = Date.now();
            const deletionReqBy = user?.name || user?.email || 'Admin';
            await updateProduct(product.id, { 
              deletionStatus: 'pending_approval',
              deletionRequestedBy: deletionReqBy,
              deletionRequestedAt: deletionReqAt
            });
            const updatedProd =
              findProductInLocalCaches(product.id) ||
              normalizeProduct(product.id, {
                ...product,
                deletionStatus: 'pending_approval',
                deletionRequestedBy: deletionReqBy,
                deletionRequestedAt: deletionReqAt,
              });
            applyLocalProductMutation(updatedProd, 'upsert');
            setFormSuccess(`Deletion request submitted for "${product.name}".`);
            setTimeout(() => setFormSuccess(''), 3000);
          } catch (err: any) {
            console.error("Submit deletion request failed:", err);
            setFormError(`Failed to submit deletion request: ${err.message || err}`);
            setTimeout(() => setFormError(''), 3000);
          }
        }
      );
    } else {
      console.warn("[handleDeleteClick] User role is not superadmin or admin. Blocked action.", user?.role);
    }
  };

  // Category CRUD Handlers
  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setFormSuccess('');
    if (!newCatName.trim()) return;
    
    try {
      let parentId: string | null = null;
      if (newCatLevel === 'sub') {
        if (!newCatParentMainId) {
          setFormError('Please select a Main Category parent.');
          return;
        }
        parentId = newCatParentMainId;
      } else if (newCatLevel === 'child') {
        if (!newCatParentSubId) {
          setFormError('Please select a Sub Category parent.');
          return;
        }
        parentId = newCatParentSubId;
      }

      const createdCat = await addCategory(newCatName.trim(), newCatLevel, parentId);
      onCategoryMutated?.(createdCat, 'upsert');
      setFormSuccess(`Category "${newCatName}" created under ${newCatLevel} level!`);
      setNewCatName('');
      setNewCatParentMainId('');
      setNewCatParentSubId('');
    } catch (err: any) {
      setFormError(err.message || 'Failed to create category.');
    }
  };

  const handleDeleteCategory = async (id: string, name: string) => {
    if (isStaff) return;
    
    setFormError('');
    setFormSuccess('');
    
    // Check if category is in use
    const inUse = effectiveProducts.some(p => 
      (p.category === name || p.mainCategory === name || p.subCategory === name || p.childCategory === name) && 
      !p.archived
    );
    if (inUse) {
      setFormError(`Cannot delete category "${name}" because it or its child nodes are currently in use by active products. Please reassign those products first.`);
      return;
    }
    
    showConfirm(
      "Delete Category?",
      `Are you sure you want to delete the category "${name}"? This will recursively delete all its nested sub and child categories.`,
      async () => {
        setDeletingCatId(id);
        try {
          const deletedIds = await deleteCategory(id);
          onCategoryMutated?.({ id, name, level: 'main', parentId: null }, 'remove', deletedIds);
          setFormSuccess(`Successfully deleted category "${name}"`);
          setTimeout(() => setFormSuccess(''), 3500);
        } catch (err: any) {
          console.warn("Delete category failed:", err.message || err);
          setFormError(`Failed to delete category: ${err.message || 'Permission denied'}`);
        } finally {
          setDeletingCatId(null);
        }
      }
    );
  };

  // Brand CRUD Handlers
  const handleAddBrand = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setFormSuccess('');
    if (!newBrandName.trim()) return;
    
    try {
      const createdBrand = await addBrand(
        newBrandName.trim(),
        newBrandLogoUrl.trim() || undefined,
        newBrandSubBrands,
        newBrandCategories
      );
      onBrandMutated?.(createdBrand, 'upsert');
      setFormSuccess(`Brand "${newBrandName}" created successfully!`);
      setNewBrandName('');
      setNewBrandLogoUrl('');
      setNewBrandSubBrands([defaultSellingSubBrand]);
      setNewBrandCategories([]);
    } catch (err: any) {
      setFormError(err.message || 'Failed to create brand.');
    }
  };

  const handleDeleteBrand = async (id: string, name: string) => {
    if (isStaff) return;
    
    setFormError('');
    setFormSuccess('');
    
    // Check if brand is in use
    const inUse = effectiveProducts.some(p => p.brand === name && !p.archived);
    if (inUse) {
      setFormError(`Cannot delete brand "${name}" because it is currently in use by one or more products. Please reassign those products first.`);
      return;
    }
    
    showConfirm(
      "Delete Brand?",
      `Are you sure you want to delete the brand "${name}"?`,
      async () => {
        setDeletingBrandId(id);
        try {
          await deleteBrand(id);
          onBrandMutated?.({ id, name }, 'remove');
          setFormSuccess(`Successfully deleted brand "${name}"`);
          setTimeout(() => setFormSuccess(''), 3500);
        } catch (err: any) {
          console.warn("Delete brand failed:", err.message || err);
          setFormError(`Failed to delete brand: ${err.message || 'Permission denied'}`);
        } finally {
          setDeletingBrandId(null);
        }
      }
    );
  };

  const handleAddColor = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setFormSuccess('');
    const trimmed = normalizeAttributeName(newColorName);
    if (!trimmed) {
      setFormError('Color name is required.');
      return;
    }
    const compareKey = normalizeAttributeCompareKey(trimmed);
    const existing = productColors.find((c) => normalizeAttributeCompareKey(c.name) === compareKey);
    if (existing || compareKey === 'default') {
      setFormError(`Color "${existing?.name || 'Default'}" already exists (duplicates are prevented).`);
      return;
    }
    
    try {
      const createdColor = await addProductColor(trimmed);
      onColorMutated?.(createdColor, 'upsert');
      setFormSuccess(`Color "${trimmed}" created!`);
      setNewColorName('');
      setTimeout(() => setFormSuccess(''), 3000);
    } catch (err: any) {
      setFormError(`Failed to create color: ${err.message || 'Permission denied'}`);
    }
  };

  const handleDeleteColor = async (id: string, name: string) => {
    if (isStaff) return;
    
    setFormError('');
    setFormSuccess('');
    
    // Check if color is in use
    const inUse = effectiveProducts.some(p => (p.variants || []).some(v => v.color === name) && !p.archived);
    if (inUse) {
      setFormError(`Cannot delete color "${name}" because it is currently in use by one or more products.`);
      return;
    }
    
    showConfirm(
      "Delete Color?",
      `Are you sure you want to delete the color "${name}"?`,
      async () => {
        setDeletingColorId(id);
        try {
          await deleteProductColor(id);
          onColorMutated?.({ id, name }, 'remove');
          setFormSuccess(`Successfully deleted color "${name}"`);
          setTimeout(() => setFormSuccess(''), 3500);
        } catch (err: any) {
          setFormError(`Failed to delete color: ${err.message || 'Permission denied'}`);
        } finally {
          setDeletingColorId(null);
        }
      }
    );
  };

  const handleAddModel = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setFormSuccess('');
    const trimmed = newModelName.trim();
    if (!trimmed) return;
    const compareKey = normalizeAttributeCompareKey(trimmed);
    const existing = productModels.find((m) => normalizeAttributeCompareKey(m.name) === compareKey);
    if (existing || compareKey === 'standard') {
      setFormError(`Model/Size "${existing?.name || 'Standard'}" already exists (duplicates are prevented).`);
      return;
    }
    
    try {
      const createdModel = await addProductModel(trimmed);
      onModelMutated?.(createdModel, 'upsert');
      setFormSuccess(`Model/Size "${trimmed}" created!`);
      setNewModelName('');
      setTimeout(() => setFormSuccess(''), 3000);
    } catch (err: any) {
      setFormError(`Failed to create model: ${err.message || 'Permission denied'}`);
    }
  };

  const handleDeleteModel = async (id: string, name: string) => {
    if (isStaff) return;
    
    setFormError('');
    setFormSuccess('');
    
    // Check if model is in use
    const inUse = effectiveProducts.some(p => (p.variants || []).some(v => v.model === name) && !p.archived);
    if (inUse) {
      setFormError(`Cannot delete model/size "${name}" because it is currently in use by one or more products.`);
      return;
    }
    
    showConfirm(
      "Delete Model/Size?",
      `Are you sure you want to delete the model/size "${name}"?`,
      async () => {
        setDeletingModelId(id);
        try {
          await deleteProductModel(id);
          onModelMutated?.({ id, name }, 'remove');
          setFormSuccess(`Successfully deleted model/size "${name}"`);
          setTimeout(() => setFormSuccess(''), 3500);
        } catch (err: any) {
          setFormError(`Failed to delete model: ${err.message || 'Permission denied'}`);
        } finally {
          setDeletingModelId(null);
        }
      }
    );
  };

  // Bulk Import CSV Handler
  const handleCsvImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setCsvError('');
    setCsvSuccess('');
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const text = event.target?.result as string;
        if (!text) return;

        // Parse CSV lines simply
        const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0);
        if (lines.length < 2) {
          setCsvError('Empty CSV or missing header columns.');
          return;
        }

        // Header mapping validation (supports base format + optional per-variant columns)
        const headers = lines[0].toLowerCase().split(',').map(h => h.trim().replace(/^"|"$/g, ''));
        const nameIdx = headers.indexOf('name');
        const skuIdx = headers.indexOf('sku');
        const categoryIdx = headers.indexOf('category');
        const brandIdx = headers.indexOf('brand');
        const subBrandIdx = headers.indexOf('subbrand');
        const costPriceIdx = headers.indexOf('costprice');
        const sellingPriceIdx = headers.indexOf('sellingprice');
        const reorderIdx = headers.indexOf('reorderthreshold');
        const colorIdx = headers.indexOf('variantcolor') !== -1 ? headers.indexOf('variantcolor') : headers.indexOf('color');
        const modelIdx = headers.indexOf('variantmodel') !== -1 ? headers.indexOf('variantmodel') : headers.indexOf('model');
        const noteIdx = headers.indexOf('variantnote');
        const variantSkuIdx = headers.indexOf('variantsku');
        const variantCostIdx = headers.indexOf('variantcostprice');
        const variantSellIdx = headers.indexOf('variantsellingprice');
        const variantStockIdx = headers.indexOf('variantstock') !== -1 ? headers.indexOf('variantstock') : headers.indexOf('stock');
        const variantThreshIdx = headers.indexOf('variantreorderthreshold');

        if (nameIdx === -1 || skuIdx === -1) {
          setCsvError('CSV must at least contain "Name" and "SKU" columns.');
          return;
        }

        // Group rows by SKU so multi-variant rows with the same SKU import into one product cleanly
        const groupedProducts = new Map<string, Omit<Product, 'id'>>();
        for (let i = 1; i < lines.length; i++) {
          const cols = lines[i].split(',').map(c => c.trim().replace(/^"|"$/g, ''));
          if (cols.length < 2) continue;

          const pName = cols[nameIdx];
          const pSku = (cols[skuIdx] || '').toUpperCase();
          if (!pName || !pSku) continue;

          const pCategory = categoryIdx !== -1 ? cols[categoryIdx] : 'Smart Phones';
          const pBrand = brandIdx !== -1 ? cols[brandIdx] : 'Generic';
          const pSubBrandRaw = subBrandIdx !== -1 ? normalizeSubBrandCode(cols[subBrandIdx]) : '';
          const matchedSelling = allSellingSubBrands.find((b) => b.shortCode === pSubBrandRaw);
          const pSubBrand = matchedSelling ? matchedSelling.shortCode : defaultSellingSubBrand;
          const pCost = canViewCost && costPriceIdx !== -1 ? Math.max(0, Number(cols[costPriceIdx]) || 0) : 0;
          const pSelling = sellingPriceIdx !== -1 ? Math.max(0, Number(cols[sellingPriceIdx]) || 0) : 0;
          const pReorder = reorderIdx !== -1 ? Math.max(0, Number(cols[reorderIdx]) || 5) : 5;

          const vColor = colorIdx !== -1 && cols[colorIdx] ? cols[colorIdx] : 'Default';
          const vModel = modelIdx !== -1 && cols[modelIdx] ? cols[modelIdx] : 'Standard';
          const vNote = noteIdx !== -1 && cols[noteIdx] ? cols[noteIdx] : undefined;
          const vCostRaw = canViewCost && variantCostIdx !== -1 && cols[variantCostIdx] !== '' ? Math.max(0, Number(cols[variantCostIdx]) || 0) : pCost;
          const vSellRaw = variantSellIdx !== -1 && cols[variantSellIdx] !== '' ? Math.max(0, Number(cols[variantSellIdx]) || 0) : pSelling;
          const vStock = variantStockIdx !== -1 && cols[variantStockIdx] !== '' ? Math.max(0, Number(cols[variantStockIdx]) || 0) : 10;
          const vThresh = variantThreshIdx !== -1 && cols[variantThreshIdx] !== '' ? Math.max(0, Number(cols[variantThreshIdx]) || 0) : undefined;
          const hasCustomPrice = (variantSellIdx !== -1 && cols[variantSellIdx] !== '' && vSellRaw !== pSelling) ||
            (canViewCost && variantCostIdx !== -1 && cols[variantCostIdx] !== '' && vCostRaw !== pCost);

          const existingProd = groupedProducts.get(pSku);
          const varIdx = (existingProd?.variants.length || 0) + 1;
          const variantObj: Variant = {
            id: `${Date.now()}-${i}-${varIdx}`,
            color: vColor,
            model: vModel,
            ...(vNote ? { variantNote: vNote } : {}),
            variantSku:
              variantSkuIdx !== -1 && cols[variantSkuIdx]
                ? cols[variantSkuIdx].toUpperCase()
                : resolveVariantSkuFallback(pSku, varIdx - 1),
            stock: vStock,
            costPrice: vCostRaw,
            sellingPrice: vSellRaw,
            sameAsProductPrice: !hasCustomPrice,
            ...(vThresh !== undefined ? { reorderThreshold: vThresh } : {}),
          };

          if (existingProd) {
            if (existingProd.variants.length < 100) {
              existingProd.variants.push(variantObj);
            }
          } else {
            groupedProducts.set(pSku, {
              name: pName,
              sku: pSku,
              category: pCategory,
              brand: pBrand,
              subBrand: pSubBrand,
              subBrandId: pSubBrand,
              costPrice: pCost,
              sellingPrice: pSelling,
              reorderThreshold: pReorder,
              images: [],
              variants: [variantObj],
              archived: false,
              createdAt: Date.now(),
              status: isSuperAdmin ? 'approved' : 'pending_review',
            });
          }
        }

        let importCount = 0;
        for (const productPayload of groupedProducts.values()) {
          const newProdId = await addProduct(productPayload, user?.id || 'csv-import', user?.name || 'CSV Bulk Agent');
          const createdProd =
            findProductInLocalCaches(newProdId) ||
            normalizeProduct(newProdId, productPayload);
          applyLocalProductMutation(createdProd, 'upsert');
          importCount++;
        }

        setCsvSuccess(`Successfully imported ${importCount} products!`);
      } catch (err: any) {
        setCsvError(err?.message || 'Parsing failed. Ensure your CSV is formatted properly with commas.');
      }
    };
    reader.readAsText(file);
  };

  // Filtering & Sorting Logic (memoized + 250ms debounced)
  const filteredProducts = useMemo(() => effectiveProducts.filter((product) => {
    if (!product) return false;
    const matchesSearch = doesProductMatchQuery(product, debouncedSearch);
    
    const matchesCategory = !filterCategory || product.category === filterCategory || product.mainCategory === filterCategory;
    const matchesBrand = !filterBrand || product.brand === filterBrand;
    const matchesGlobalBrand = matchesGlobalBrandFilter(product.subBrand, globalBrandFilter);
    const matchesSubBrand =
      !filterSubBrand
        ? true
        : filterSubBrand === 'NEEDS_ASSIGNMENT'
        ? productNeedsBrandAssignment(product, subBrands, companySettings)
        : filterSubBrand === 'LEGACY_SAT'
        ? isLegacySatCode(product.subBrand)
        : normalizeSubBrandCode(product.subBrand) === normalizeSubBrandCode(filterSubBrand);
    
    const availQty = getProductAvailableStock(product);
    const isLowAny = isProductOrAnyVariantLowStock(product);

    let matchesStock = true;
    if (filterStockStatus === 'instock') {
      matchesStock = availQty > 0 && !isLowAny;
    } else if (filterStockStatus === 'lowstock') {
      matchesStock = availQty > 0 && isLowAny;
    } else if (filterStockStatus === 'out') {
      matchesStock = availQty <= 0;
    }

    const matchesStatus = product.status === 'approved';
    const matchesArchived = !product.archived;
    const matchesStockStatus = product.stockStatus !== 'out_of_stock';
    
    return matchesSearch && matchesCategory && matchesBrand && matchesGlobalBrand && matchesSubBrand && matchesStock && matchesStatus && matchesArchived && matchesStockStatus;
  }), [effectiveProducts, debouncedSearch, filterCategory, filterBrand, filterSubBrand, filterStockStatus, globalBrandFilter, subBrands, companySettings]);

  // Sort
  const sortedProducts = useMemo(() => [...filteredProducts].sort((a, b) => {
    let factor = sortOrder === 'asc' ? 1 : -1;
    if (sortBy === 'name') {
      return a.name.localeCompare(b.name) * factor;
    } else if (sortBy === 'price') {
      return (getProductSellingPriceRange(a).min - getProductSellingPriceRange(b).min) * factor;
    } else if (sortBy === 'stock') {
      const stockA = getActiveVariants(a).reduce((sum, v) => sum + (v.stock || 0), 0);
      const stockB = getActiveVariants(b).reduce((sum, v) => sum + (v.stock || 0), 0);
      return (stockA - stockB) * factor;
    }
    return 0;
  }), [filteredProducts, sortBy, sortOrder]);

  const totalCatalogPages = Math.max(1, Math.ceil(sortedProducts.length / pageSize));
  const safeCatalogPage = Math.min(currentPage, totalCatalogPages);
  const paginatedProducts = useMemo(() => {
    const start = (safeCatalogPage - 1) * pageSize;
    return sortedProducts.slice(start, start + pageSize);
  }, [sortedProducts, safeCatalogPage]);

  const toggleSort = (field: 'name' | 'stock' | 'price') => {
    if (sortBy === field) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortBy(field);
      setSortOrder('asc');
    }
  };

  const reviewProduct = reviewProductId
    ? effectiveProducts.find((p) => p.id === reviewProductId) || null
    : null;

  return (
    <div className="space-y-6">


      {activeSubTab === 'catalog' && (
        <div className="flex flex-wrap gap-2 md:justify-end items-center">
          {/* Bulk CSV / Excel Export Dropdown */}
          <div className="relative" ref={exportDropdownRef}>
            <button
              type="button"
              onClick={() => setIsExportDropdownOpen(!isExportDropdownOpen)}
              className="flex items-center gap-1.5 py-1.5 px-3 bg-[var(--color-success-bg)] hover:bg-[var(--color-success-bg)] border border-[var(--color-success-border)] text-sm font-bold text-[var(--color-success-text)] rounded-xl cursor-pointer transition-colors shadow-2xs"
              title="Bulk Export Products to CSV or Excel"
            >
              <Download size={14} className="text-[var(--color-success-text)]" />
              Bulk CSV Export
              <ChevronDown size={13} className={`text-[var(--color-success-text)] transition-transform ${isExportDropdownOpen ? 'rotate-180' : ''}`} />
            </button>

            {isExportDropdownOpen && (
              <div className="sm-dropdown-enter absolute right-0 mt-1.5 w-64 sm-glass-card rounded-2xl shadow-xl border border-[var(--glass-border)] py-1.5 z-30">
                <div className="px-3.5 py-1.5 border-b border-[var(--color-border-subtle)] text-[10px] font-black uppercase tracking-wider text-[var(--color-text-muted)]">
                  Export Catalog Options
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setIsExportDropdownOpen(false);
                    exportProductsToCSV(
                      filteredProducts,
                      `products-filtered-${filteredProducts.length}-${getDhakaIsoDate()}.csv`,
                      { includeCost: canViewCost }
                    );
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-semibold text-[var(--color-text-primary)] hover:bg-[var(--color-success-bg)] hover:text-[var(--color-success-text)] flex items-center justify-between cursor-pointer transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <Download size={13} className="text-[var(--color-success-text)]" />
                    <span>Export Filtered ({filteredProducts.length})</span>
                  </div>
                  <span className="text-[10px] font-mono text-[var(--color-success-text)] font-bold bg-[var(--color-success-bg)] px-1.5 py-0.5 rounded">.CSV</span>
                </button>

                <button
                  type="button"
                  disabled={exportingAllCatalog}
                  onClick={async () => {
                    setIsExportDropdownOpen(false);
                    setExportingAllCatalog(true);
                    try {
                      const catalogSource =
                        products.length > 0
                          ? products
                          : await getProducts(false);
                      const activeProds = catalogSource.filter(p => !p.archived);
                      if (products.length === 0 && catalogSource.length > 0 && onInventorySummaryUpdated) {
                        const summary = computeInventorySummaryFromProducts(catalogSource, user?.id);
                        onInventorySummaryUpdated(summary);
                        void saveInventoryDashboardSummary(summary).catch(() => {});
                      }
                      exportProductsToCSV(
                        activeProds,
                        `products-all-${activeProds.length}-${getDhakaIsoDate()}.csv`,
                        { includeCost: canViewCost }
                      );
                    } catch (err: any) {
                      setFormError(err?.message || 'Failed to export catalog.');
                    } finally {
                      setExportingAllCatalog(false);
                    }
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-semibold text-[var(--color-text-primary)] hover:bg-[var(--color-success-bg)] hover:text-[var(--color-success-text)] flex items-center justify-between cursor-pointer transition-colors disabled:opacity-50"
                >
                  <div className="flex items-center gap-2">
                    <Download size={13} className="text-[var(--color-success-text)]" />
                    <span>
                      {exportingAllCatalog
                        ? 'Exporting Catalog...'
                        : products.length > 0
                          ? `Export All Catalog (${products.filter(p => !p.archived).length})`
                          : 'Export All Catalog (On-Demand)'}
                    </span>
                  </div>
                  <span className="text-[10px] font-mono text-[var(--color-success-text)] font-bold bg-[var(--color-success-bg)] px-1.5 py-0.5 rounded">.CSV</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setIsExportDropdownOpen(false);
                    exportProductsToExcel(filteredProducts, { includeCost: canViewCost });
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-semibold text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] hover:text-[var(--color-text-primary)] flex items-center justify-between cursor-pointer transition-colors border-t border-[var(--color-border-subtle)]"
                >
                  <div className="flex items-center gap-2">
                    <FileSpreadsheet size={13} className="text-[var(--color-success-text)]" />
                    <span>Export to Excel Workbook</span>
                  </div>
                  <span className="text-[10px] font-mono text-[var(--color-success-text)] font-bold bg-[var(--color-success-bg)] px-1.5 py-0.5 rounded">.XLSX</span>
                </button>
              </div>
            )}
          </div>

          <div className="flex bg-[var(--color-surface-muted)] p-1 rounded-xl border border-[var(--color-border-primary)]">
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`px-3 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                viewMode === 'table' ? 'bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-xs' : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
              }`}
              title="Table View"
            >
              <FileSpreadsheet size={13} />
              Table
            </button>
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`px-3 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                viewMode === 'grid' ? 'bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-xs' : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
              }`}
              title="Grid View"
            >
              <Grid size={13} />
              Grid
            </button>
          </div>

          {isSuperAdmin && (
            <button
              type="button"
              onClick={() => setIsRebuildCatalogModalOpen(true)}
              className="flex items-center gap-1.5 py-1.5 px-3 rounded-xl text-xs font-bold border cursor-pointer transition-colors"
              style={{
                backgroundColor: 'rgba(212, 175, 55, 0.12)',
                borderColor: 'rgba(212, 175, 55, 0.35)',
                color: 'var(--color-gold-accent)',
              }}
              title="Rebuild Viewer staff_catalog mirror (Super Admin)"
            >
              <RefreshCw size={13} />
              Rebuild staff catalog
            </button>
          )}
          <button
            onClick={() => setIsResellerSyncModalOpen(true)}
            className="flex items-center gap-1.5 py-1.5 px-3 bg-[var(--color-info-bg)] hover:bg-[var(--color-info-bg)] border border-[var(--color-info-border)] text-xs font-bold text-[var(--color-info-text)] rounded-xl cursor-pointer transition-colors"
          >
            Sky Inventory Sync
          </button>
          <button
            onClick={() => setIsCsvModalOpen(true)}
            className="flex items-center gap-1.5 py-1.5 px-3 bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-sm sm:text-sm font-semibold text-[var(--color-text-primary)] rounded-xl cursor-pointer"
          >
            <FileSpreadsheet size={14} className="text-[var(--color-success-text)]" />
            Bulk CSV Import
          </button>
          <button
            onClick={openAddDrawer}
            className="flex items-center gap-1.5 py-1.5 px-4 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-bold text-sm sm:text-sm rounded-xl cursor-pointer"
          >
            <Plus size={14} />
            Add Product
          </button>
        </div>
      )}

      {/* GLOBAL ALERTS */}
      {(formError || formWarning || formSuccess) && (
        <div className="space-y-2">
          {formError && (
            <div className="bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] p-4 rounded-2xl text-sm flex items-start gap-2 animate-in fade-in slide-in-from-top-1 duration-200">
              <AlertCircle size={16} className="text-red-500 flex-shrink-0" />
              <p className="font-semibold">{formError}</p>
            </div>
          )}
          {formWarning && (
            <div className="bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] text-[var(--color-warning-text)] p-4 rounded-2xl text-sm flex items-start justify-between gap-2 animate-in fade-in slide-in-from-top-1 duration-200">
              <div className="flex items-start gap-2 min-w-0">
                <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                <p className="font-semibold">{formWarning}</p>
              </div>
              <button
                type="button"
                onClick={() => setFormWarning('')}
                className="shrink-0 p-1 rounded-lg opacity-75 hover:opacity-100 cursor-pointer"
                aria-label="Dismiss warning"
              >
                <X size={14} />
              </button>
            </div>
          )}
          {formSuccess && (
            <div className="bg-[var(--color-success-bg)] border border-[var(--color-success-border)] text-[var(--color-success-text)] p-4 rounded-2xl text-sm flex items-center gap-2 animate-in fade-in slide-in-from-top-1 duration-200">
              <Check size={16} className="text-teal-500" />
              <p className="font-semibold">{formSuccess}</p>
            </div>
          )}
        </div>
      )}

      {/* SUB TAB 1: PRODUCT CATALOG */}
      {activeSubTab === 'catalog' && (
        <div className="space-y-4">
          {/* Submitter's Own Pending / Rejected Submissions (Non-SuperAdmin) */}
          {!isSuperAdmin && (() => {
            const mySubmissions = effectiveProducts.filter(
              (p) =>
                !p.archived &&
                (p.status === 'pending_review' || p.status === 'rejected') &&
                ((p.submittedBy?.uid && p.submittedBy.uid === user?.id) ||
                  (p.createdById && p.createdById === user?.id))
            );
            if (mySubmissions.length === 0) return null;
            return (
              <div className="bg-[var(--color-surface-card)] rounded-2xl border border-[var(--color-warning-border)] p-4 sm:p-5 space-y-3 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] pb-3">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-xl bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]">
                      <Clock size={16} />
                    </div>
                    <div>
                      <h3 className="text-sm font-black text-[var(--color-text-primary)]">
                        My Submitted Products ({mySubmissions.length})
                      </h3>
                      <p className="text-xs text-[var(--color-text-muted)]">
                        You can review and edit your own pending submissions before approval.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs sm:text-sm">
                    <thead>
                      <tr className="bg-[var(--color-surface-muted)] border-b border-[var(--color-border-primary)] text-[11px] font-mono uppercase tracking-wider text-[var(--color-text-muted)]">
                        <th className="py-2.5 px-3 font-bold">Image</th>
                        <th className="py-2.5 px-3 font-bold">Product & SKU</th>
                        <th className="py-2.5 px-3 font-bold">Category / Brand</th>
                        <th className="py-2.5 px-3 font-bold text-right">Selling Price</th>
                        <th className="py-2.5 px-3 font-bold text-center">Stock</th>
                        <th className="py-2.5 px-3 font-bold">Status</th>
                        <th className="py-2.5 px-3 font-bold text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border-subtle)]">
                      {mySubmissions.map((item) => {
                        const totalQty = getActiveVariants(item).reduce((s, v) => s + (v.stock || 0), 0);
                        const sellRange = getProductSellingPriceRange(item);
                        const canEditOwn = item.status === 'pending_review';
                        return (
                          <tr
                            key={item.id}
                            onClick={() => setReviewProductId(item.id)}
                            className="hover:bg-[var(--color-surface-muted)] cursor-pointer transition-colors"
                          >
                            <td className="py-2.5 px-3">
                              <ProductThumbnail product={item} showCountBadge />
                            </td>
                            <td className="py-2.5 px-3">
                              <p className="font-bold text-[var(--color-text-primary)] leading-tight">
                                {item.name}
                              </p>
                              <p className="text-[11px] font-mono text-[var(--color-text-muted)] mt-0.5">
                                {item.sku}
                              </p>
                            </td>
                            <td className="py-2.5 px-3 text-xs text-[var(--color-text-secondary)]">
                              <span className="block font-medium">{buildCategoryPathLabel(item)}</span>
                              <span className="text-[11px] text-[var(--color-text-muted)]">{item.brand}</span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums text-[var(--color-text-primary)]">
                              {formatPriceRange(sellRange)}
                            </td>
                            <td className="py-2.5 px-3 text-center font-mono font-bold tabular-nums text-[var(--color-text-primary)]">
                              {totalQty} pcs
                            </td>
                            <td className="py-2.5 px-3">
                              {item.status === 'rejected' ? (
                                <div className="space-y-0.5">
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/15 text-[var(--color-danger-text)] border border-rose-500/30 text-[10px] font-bold">
                                    <XCircle size={11} /> Rejected
                                  </span>
                                  {item.rejectionReason && (
                                    <p className="text-[11px] text-[var(--color-danger-text)] line-clamp-1">
                                      {item.rejectionReason}
                                    </p>
                                  )}
                                </div>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-[var(--color-warning-text)] border border-amber-500/30 text-[10px] font-bold">
                                  <Clock size={11} /> Pending Review
                                </span>
                              )}
                            </td>
                            <td
                              className="py-2.5 px-3 text-right"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setReviewProductId(item.id)}
                                  className="px-2.5 py-1.5 rounded-lg bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Eye size={13} /> View
                                </button>
                                {canEditOwn && (
                                  <button
                                    type="button"
                                    onClick={() => openEditDrawer(item, true)}
                                    className="px-2.5 py-1.5 rounded-lg bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Edit3 size={13} /> Edit
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
          
          {/* Main List Column */}
          <div className="space-y-4">
            
            {/* Filters Bar */}
            <div className="sm-glass-card p-5 rounded-3xl space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-[var(--color-border-primary)]">
                <div className="flex items-center gap-2">
                  <div className="p-2 bg-[var(--color-success-bg)] text-[var(--color-success-text)] rounded-xl">
                    <Filter size={16} />
                  </div>
                  <div>
                    <h3 className="text-xs font-black uppercase tracking-wider text-[var(--color-text-primary)]">Advanced Product Filters</h3>
                    <p className="text-[11px] text-[var(--color-text-muted)] font-medium">Filter catalog by category, brand, division, or stock status</p>
                  </div>
                </div>
                {(search || filterCategory || filterBrand || filterSubBrand || filterStockStatus !== 'all') && (
                  <button
                    onClick={() => {
                      setSearch('');
                      setFilterCategory('');
                      setFilterBrand('');
                      setFilterSubBrand('');
                      setFilterStockStatus('all');
                    }}
                    className="text-xs font-bold text-[var(--color-danger-text)] hover:text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)] px-3 py-1.5 rounded-xl transition-all cursor-pointer border border-[var(--color-danger-border)] shadow-2xs"
                  >
                    Reset Filters
                  </button>
                )}
              </div>

              <div className="relative">
                <Search className="absolute top-3.5 left-4 text-[var(--color-text-muted)]" size={18} />
                <input
                  type="text"
                  placeholder="Search products by name, SKU, variant SKU, color, model, note, barcode, or brand..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-11 w-full bg-[var(--color-input-bg)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] border border-[var(--color-input-border)] rounded-2xl py-3 text-sm focus:outline-hidden focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600 font-medium shadow-2xs transition-all"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
                
                {/* Category Filter */}
                <select
                  value={filterCategory}
                  onChange={(e) => setFilterCategory(e.target.value)}
                  className="bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] rounded-2xl py-2.5 px-3.5 text-sm text-[var(--color-text-primary)] font-semibold focus:outline-hidden focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600 shadow-2xs transition-all"
                >
                  <option value="">📁 All Categories</option>
                  {categories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                </select>

                {/* Brand Filter */}
                <select
                  value={filterBrand}
                  onChange={(e) => setFilterBrand(e.target.value)}
                  className="bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] rounded-2xl py-2.5 px-3.5 text-sm text-[var(--color-text-primary)] font-semibold focus:outline-hidden focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600 shadow-2xs transition-all"
                >
                  <option value="">🏷️ All Brands</option>
                  {brands.map(b => <option key={b.id} value={b.name}>{b.name}</option>)}
                </select>

                {/* Sub-Brand Division Filter */}
                <select
                  value={filterSubBrand}
                  onChange={(e) => setFilterSubBrand(e.target.value)}
                  className="bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] rounded-2xl py-2.5 px-3.5 text-sm text-[var(--color-text-primary)] font-semibold focus:outline-hidden focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600 shadow-2xs transition-all"
                >
                  <option value="">🏪 All Selling Sub-Brands</option>
                  {allSellingSubBrands.map((sb) => (
                    <option key={sb.shortCode} value={sb.shortCode}>
                      {sb.name} ({sb.shortCode}){!sb.active ? ' — Inactive' : ''}
                    </option>
                  ))}
                  <option value="NEEDS_ASSIGNMENT">⚠️ Needs Brand Assignment</option>
                  {!isStaff && <option value="LEGACY_SAT">🏛️ Legacy (SAT)</option>}
                </select>

                {/* Stock Alert Filter */}
                <select
                  value={filterStockStatus}
                  onChange={(e) => setFilterStockStatus(e.target.value as any)}
                  className="bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] rounded-2xl py-2.5 px-3.5 text-sm text-[var(--color-text-primary)] font-semibold focus:outline-hidden focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600 shadow-2xs transition-all"
                >
                  <option value="all">📦 All Stock States</option>
                  <option value="instock">🟢 Adequate Stock</option>
                  <option value="lowstock">🟡 Low Stock Alert</option>
                  <option value="out">🔴 Out of Stock</option>
                </select>

              </div>

              {/* Quick stock pill filters */}
              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--color-border-primary)] text-xs">
                <span className="text-[var(--color-text-muted)] font-bold uppercase tracking-wider text-[11px] mr-1">Quick Stock Filter:</span>
                <button
                  onClick={() => setFilterStockStatus('all')}
                  className={`px-3 py-1.5 rounded-xl font-bold transition-all cursor-pointer shadow-2xs ${
                    filterStockStatus === 'all' ? 'bg-gold-500 text-dark-bg shadow-xs' : 'bg-[var(--color-surface-card)] text-[var(--color-text-secondary)] border border-[var(--color-border-primary)] hover:bg-[var(--color-surface-muted)]'
                  }`}
                >
                  All Items ({products.length > 0 ? products.filter(p => !p.archived && p.status === 'approved').length : `${pageProducts.filter(p => !p.archived && p.status === 'approved').length}${hasMorePage ? '+' : ''}`})
                </button>
                <button
                  onClick={() => setFilterStockStatus('instock')}
                  className={`px-3 py-1.5 rounded-xl font-bold transition-all cursor-pointer shadow-2xs ${
                    filterStockStatus === 'instock' ? 'bg-teal-700 text-white shadow-xs' : 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border border-[var(--color-success-border)] hover:bg-[var(--color-success-bg)]'
                  }`}
                >
                  🟢 In Stock
                </button>
                <button
                  onClick={() => setFilterStockStatus('lowstock')}
                  className={`px-3 py-1.5 rounded-xl font-bold transition-all cursor-pointer shadow-2xs ${
                    filterStockStatus === 'lowstock' ? 'bg-amber-700 text-white shadow-xs' : 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] hover:bg-[var(--color-warning-bg)]'
                  }`}
                >
                  🟡 Low Stock
                </button>
                <button
                  onClick={() => setFilterStockStatus('out')}
                  className={`px-3 py-1.5 rounded-xl font-bold transition-all cursor-pointer shadow-2xs ${
                    filterStockStatus === 'out' ? 'bg-rose-600 text-white shadow-xs' : 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] hover:bg-[var(--color-danger-bg)]'
                  }`}
                >
                  🔴 Out of Stock
                </button>
              </div>
            </div>

            {/* Products Table Card / Mobile Card View */}
            <div className="sm-glass-card rounded-2xl border border-[var(--glass-border)] overflow-hidden">
              {/* Desktop View (Table vs Grid depending on viewMode) */}
              {viewMode === 'table' ? (
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="sticky top-0 z-10 bg-[var(--color-table-header-bg)]/95 backdrop-blur-md border-b border-[var(--color-border-primary)] text-[11px] font-mono tracking-wider text-[var(--color-table-header-text)] uppercase">
                        <th className="py-4 px-4 text-center font-black w-12">
                          <input
                            type="checkbox"
                            className="rounded border-[var(--color-border-primary)] text-[var(--color-success-text)] focus:ring-teal-500 cursor-pointer size-4"
                            checked={sortedProducts.length > 0 && selectedProductIds.length === sortedProducts.length}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedProductIds(sortedProducts.map(p => p.id));
                              } else {
                                setSelectedProductIds([]);
                              }
                            }}
                          />
                        </th>
                        <th className="py-4 px-4 font-black">Image</th>
                        <th className="py-4 px-4 font-black cursor-pointer hover:text-[var(--color-text-primary)]" onClick={() => toggleSort('name')}>
                          Product Info <ArrowUpDown size={12} className="inline ml-1 text-[var(--color-text-muted)]" />
                        </th>
                        <th className="py-4 px-4 font-black text-center">Division</th>
                        <th className="py-4 px-4 font-black cursor-pointer hover:text-[var(--color-text-primary)]" onClick={() => toggleSort('stock')}>
                          Stock Status <ArrowUpDown size={12} className="inline ml-1 text-[var(--color-text-muted)]" />
                        </th>
                        <th className="py-4 px-4 font-black cursor-pointer hover:text-[var(--color-text-primary)] text-right" onClick={() => toggleSort('price')}>
                          Pricing (৳) <ArrowUpDown size={12} className="inline ml-1 text-[var(--color-text-muted)]" />
                        </th>
                        <th className="py-4 px-4 text-center font-black">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border-subtle)] text-sm text-[var(--color-text-secondary)]">
                      {paginatedProducts.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-10 text-center text-[var(--color-text-muted)] italic">
                            No active gadget catalog records found.
                          </td>
                        </tr>
                      ) : (
                        paginatedProducts.map((product) => {
                          const activeVars = getActiveVariants(product);
                          const totalQty = activeVars.reduce((s, v) => s + (v.stock || 0), 0);
                          const reservedQty = Number(product.reservedQty) || 0;
                          const availQty = getProductAvailableStock(product);
                          const isLow = isProductOrAnyVariantLowStock(product);
                          const sellRange = getProductSellingPriceRange(product);
                          const costRange = getProductCostPriceRange(product);

                          return (
                            <tr 
                              key={product.id} 
                              onClick={() => setSelectedProduct(product)}
                              className={`hover:bg-[var(--color-app-gold-hover)]/5 transition-colors cursor-pointer ${
                                selectedProduct?.id === product.id ? 'bg-gold-500/10' : ''
                              }`}
                            >
                              <td className="py-3 px-4 w-10 text-center" onClick={(e) => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  className="rounded border-[var(--color-border-primary)] text-amber-500 focus:ring-amber-500 cursor-pointer size-3.5"
                                  checked={selectedProductIds.includes(product.id)}
                                  onChange={(e) => {
                                    if (e.target.checked) {
                                      setSelectedProductIds([...selectedProductIds, product.id]);
                                    } else {
                                      setSelectedProductIds(selectedProductIds.filter(id => id !== product.id));
                                    }
                                  }}
                                />
                              </td>
                              <td className="py-3 px-4">
                                <ProductThumbnail product={product} />
                              </td>
                              <td className="py-3 px-3 min-w-[150px]">
                                <p className="font-bold text-[var(--color-text-primary)] leading-tight">{product.name}</p>
                                <p className="text-sm text-[var(--color-text-muted)] font-mono mt-0.5">{product.sku}</p>
                                <div className="flex flex-wrap gap-1.5 mt-1">
                                  <span className="bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] text-[9px] font-mono font-bold px-1 rounded">
                                    {product.brand}
                                  </span>
                                  <span className="bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] text-[9px] font-mono font-bold px-1 rounded">
                                    {product.category}
                                  </span>
                                  <span className="bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] text-[9px] font-mono font-bold px-1.5 rounded">
                                    {activeVars.length} {activeVars.length === 1 ? 'var' : 'vars'}
                                  </span>
                                  {product.deletionStatus === 'pending_approval' && (
                                    <span className="bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] text-[9px] font-mono font-bold px-1.5 py-0.5 rounded animate-pulse">
                                      Deletion Pending
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="py-3 px-3 text-center">
                                {renderSubBrandBadge(product.subBrand, true)}
                              </td>
                              <td className="py-3 px-3">
                                {inlineEditProductId === product.id ? (
                                  <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                    <input
                                      type="number"
                                      value={inlineStock}
                                      onChange={(e) => setInlineStock(Number(e.target.value))}
                                      className="w-16 bg-[var(--color-surface-card)] border border-amber-400 rounded px-1 py-0.5 text-xs font-mono font-bold"
                                      placeholder="Stock"
                                    />
                                    <span className="text-xs text-[var(--color-text-muted)] font-mono">pcs</span>
                                  </div>
                                ) : (
                                  <>
                                    <span className={`inline-block font-mono font-black px-2 py-0.5 rounded-full ${
                                      availQty <= 0 
                                        ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]' 
                                        : isLow 
                                        ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]' 
                                        : 'bg-[var(--color-success-bg)] text-[var(--color-success-text)]'
                                    }`}>
                                      {reservedQty > 0 ? `${availQty} avail` : `${totalQty} pcs`}
                                    </span>
                                    {reservedQty > 0 && (
                                      <p className="text-[10px] text-[var(--color-warning-text)] mt-1 font-mono font-bold" title={(product.reservedForPreOrders || []).map(r => `${r.preOrderNumber}: ${r.qty}`).join(', ')}>
                                        Total: {totalQty} • Reserved: {reservedQty}
                                      </p>
                                    )}
                                    {isLow && availQty > 0 && (
                                      <p className="text-[9px] text-[var(--color-warning-text)] mt-1 font-sans italic font-medium">Reorder Alert</p>
                                    )}
                                  </>
                                )}
                              </td>
                              <td className="py-3 px-3 text-right">
                                {inlineEditProductId === product.id ? (
                                  <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                                    <span className="text-xs font-mono text-[var(--color-text-muted)]">৳</span>
                                    <input
                                      type="number"
                                      value={inlinePrice}
                                      onChange={(e) => setInlinePrice(Number(e.target.value))}
                                      className="w-24 bg-[var(--color-surface-card)] border border-amber-400 rounded px-1.5 py-0.5 text-xs font-mono font-bold text-right"
                                      placeholder="Price"
                                    />
                                  </div>
                                ) : (
                                  <>
                                    <p className="font-bold text-[var(--color-text-primary)] font-mono">{formatPriceRange(sellRange)}</p>
                                    {canViewCost && (
                                      <p className="text-[9px] text-[var(--color-text-muted)] font-mono">Cost: {formatPriceRange(costRange)}</p>
                                    )}
                                  </>
                                )}
                              </td>
                              <td className="py-3 px-4 text-center">
                                <div className="flex gap-1.5 justify-center" onClick={(e) => e.stopPropagation()}>
                                  {inlineEditProductId === product.id ? (
                                    <>
                                      <button
                                        onClick={(e) => handleSaveInlineEdit(product, e)}
                                        className="p-1.5 bg-emerald-600 text-white rounded hover:bg-emerald-700 cursor-pointer transition-colors shadow-xs"
                                        title="Save Quick Edit"
                                      >
                                        <Check size={14} />
                                      </button>
                                      <button
                                        onClick={() => setInlineEditProductId(null)}
                                        className="p-1.5 bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] rounded hover:bg-[var(--color-border-primary)] cursor-pointer transition-colors"
                                        title="Cancel"
                                      >
                                        <X size={14} />
                                      </button>
                                    </>
                                  ) : (
                                    <>
                                      <button
                                        onClick={(e) => handleStartInlineEdit(product, e)}
                                        className="p-1 text-[var(--color-success-text)] hover:text-[var(--color-success-text)] hover:bg-[var(--color-success-bg)] rounded cursor-pointer transition-colors"
                                        title={(product.variants || []).length > 1 && isAdminOrOwner ? 'Set Variant Prices' : 'Quick Price & Stock Edit (Inline)'}
                                      >
                                        <Coins size={14} />
                                      </button>
                                      <button
                                        onClick={() => openEditDrawer(product)}
                                        className="p-1 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] rounded cursor-pointer transition-colors"
                                        title="Edit Product"
                                      >
                                        <Edit3 size={14} />
                                      </button>
                                      <button
                                        onClick={() => handleArchiveProduct(product)}
                                        className="p-1 text-[var(--color-text-muted)] hover:text-[var(--color-warning-text)] hover:bg-[var(--color-warning-bg)] rounded cursor-pointer transition-colors"
                                        title="Archive Product"
                                      >
                                        <Archive size={14} />
                                      </button>
                                      {(user?.role === 'admin' || user?.role === 'superadmin') && (
                                        <button
                                          onClick={() => handleDeleteClick(product)}
                                          className="p-1 text-[var(--color-text-muted)] hover:text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)] rounded cursor-pointer transition-colors"
                                          title={user?.role === 'superadmin' ? "Permanently Delete Product" : "Submit Deletion Request"}
                                        >
                                          <Trash2 size={14} />
                                        </button>
                                      )}
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              ) : (
                /* Desktop Grid View */
                <div className="hidden md:grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 p-4">
                  {paginatedProducts.length === 0 ? (
                    <div className="col-span-full py-10 text-center text-[var(--color-text-muted)] italic text-xs">
                      No active gadget catalog records found.
                    </div>
                  ) : (
                    paginatedProducts.map((product) => {
                      const activeVars = getActiveVariants(product);
                      const totalQty = activeVars.reduce((s, v) => s + (v.stock || 0), 0);
                      const reservedQty = Number(product.reservedQty) || 0;
                      const availQty = getProductAvailableStock(product);
                      const isLow = isProductOrAnyVariantLowStock(product);
                      const sellRange = getProductSellingPriceRange(product);
                      const costRange = getProductCostPriceRange(product);
                      const baseProfit = sellRange.min - costRange.min;

                      return (
                        <div 
                          key={product.id} 
                          className={`sm-glass-card rounded-2xl p-3 flex flex-col justify-between hover:-translate-y-0.5 hover:border-gold-500/45 transition-all cursor-pointer ${
                            selectedProduct?.id === product.id ? 'border-amber-400 ring-2 ring-amber-300' : ''
                          }`}
                          onClick={() => setSelectedProduct(product)}
                        >
                          <div>
                            <div className="aspect-square w-full rounded-xl overflow-hidden bg-[var(--color-surface-muted)] relative flex items-center justify-center mb-3">
                              <ProductThumbnail
                                product={product}
                                wrapperClassName="relative w-full h-full block"
                                className="w-full h-full object-cover"
                                fallbackClassName="w-full h-full bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-muted)]"
                              />
                              <div className="absolute top-2 left-2" onClick={(e) => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  className="rounded border-[var(--color-border-primary)] text-amber-500 focus:ring-amber-500 cursor-pointer size-4 bg-[var(--color-surface-card)]/90"
                                  checked={selectedProductIds.includes(product.id)}
                                  onChange={(e) => {
                                    if (e.target.checked) {
                                      setSelectedProductIds([...selectedProductIds, product.id]);
                                    } else {
                                      setSelectedProductIds(selectedProductIds.filter(id => id !== product.id));
                                    }
                                  }}
                                />
                              </div>
                              <div className="absolute top-2 right-2">
                                {renderSubBrandBadge(product.subBrand)}
                              </div>
                              <div className="absolute bottom-2 left-2 flex flex-wrap gap-1">
                                <span className={`text-xs font-bold px-2 py-0.5 rounded-md shadow-xs ${
                                  availQty <= 0 ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] backdrop-blur-md' : isLow ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] backdrop-blur-md' : 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border border-[var(--color-success-border)] backdrop-blur-md'
                                }`}>
                                  {availQty <= 0 ? (reservedQty > 0 ? '0 Avail (Reserved)' : 'Out of Stock') : reservedQty > 0 ? `${availQty} avail / ${totalQty}` : `${totalQty} in stock`}
                                </span>
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-[var(--color-overlay)] text-white shadow-xs">
                                  {activeVars.length} var
                                </span>
                                {reservedQty > 0 && (
                                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-gold-500 text-dark-bg shadow-xs">
                                    Res: {reservedQty}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center justify-between text-xs text-[var(--color-text-muted)] mb-1">
                              <span className="truncate">{product.brand || product.category || 'Gadget'}</span>
                              <span className="font-mono text-xs text-[var(--color-text-muted)]">{product.sku}</span>
                            </div>

                            <h4 
                              className="text-sm font-bold text-[var(--color-text-primary)] line-clamp-2 leading-tight mb-2 hover:text-[var(--color-warning-text)] transition-colors min-h-[40px]"
                              title={product.name}
                            >
                              {product.name}
                            </h4>

                            <div className="flex items-baseline justify-between mb-3">
                              <span className="text-base font-black text-[var(--color-warning-text)] font-mono">
                                {formatPriceRange(sellRange)}
                              </span>
                              {canViewCost && (
                                <span className="text-xs text-[var(--color-text-muted)] font-mono">
                                  {sellRange.isRange || costRange.isRange
                                    ? `Cost: ${formatPriceRange(costRange)}`
                                    : `Profit: ৳${baseProfit.toLocaleString()}`}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[var(--color-border-subtle)]" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => openEditDrawer(product)}
                              className="py-1.5 px-2 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] rounded-xl text-xs font-bold transition flex items-center justify-center gap-1 cursor-pointer"
                            >
                              <Edit3 size={13} /> Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedProduct(product)}
                              className="py-1.5 px-2 bg-[var(--color-surface-card)] border border-gold-500/35 hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] rounded-xl text-xs font-bold transition flex items-center justify-center gap-1 cursor-pointer"
                            >
                              Overview
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {/* Mobile Compact 2-Column Card Grid (8-10px gaps, 8px padding, 1:1 square cover image, 34-36px buttons) */}
              <div className="md:hidden grid grid-cols-2 gap-2 p-2">
                {paginatedProducts.length === 0 ? (
                  <div className="col-span-full py-10 text-center text-[var(--color-text-muted)] italic text-xs">
                    No active gadget catalog records found.
                  </div>
                ) : (
                  paginatedProducts.map((product) => {
                    const activeVars = getActiveVariants(product);
                    const totalQty = activeVars.reduce((s, v) => s + (v.stock || 0), 0);
                    const reservedQty = Number(product.reservedQty) || 0;
                    const availQty = getProductAvailableStock(product);
                    const isLow = isProductOrAnyVariantLowStock(product);
                    const sellRange = getProductSellingPriceRange(product);

                    return (
                      <div 
                        key={product.id} 
                        className={`bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] rounded-xl p-2 flex flex-col justify-between shadow-xs hover:shadow-sm transition-all ${
                          selectedProduct?.id === product.id ? 'border-amber-400 ring-1 ring-amber-300' : ''
                        }`}
                      >
                        <div>
                          {/* Image area: 1:1 square ratio, object-fit: cover, corner radius 10-12px */}
                          <div 
                            onClick={() => setSelectedProduct(product)}
                            className="aspect-square w-full rounded-lg overflow-hidden bg-[var(--color-surface-muted)] relative flex items-center justify-center cursor-pointer mb-1.5"
                          >
                            <ProductThumbnail
                              product={product}
                              wrapperClassName="relative w-full h-full block"
                              className="w-full h-full object-cover"
                              fallbackClassName="w-full h-full bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-muted)]"
                            />

                            {/* Checkbox overlay */}
                            <div className="absolute top-1.5 left-1.5" onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                className="rounded border-[var(--color-border-primary)] text-amber-500 focus:ring-amber-500 cursor-pointer size-3.5 bg-[var(--color-surface-card)]/90"
                                checked={selectedProductIds.includes(product.id)}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedProductIds([...selectedProductIds, product.id]);
                                  } else {
                                    setSelectedProductIds(selectedProductIds.filter(id => id !== product.id));
                                  }
                                }}
                              />
                            </div>

                            {/* SubBrand Badge */}
                            <div className="absolute top-1.5 right-1.5">
                              {renderSubBrandBadge(product.subBrand)}
                            </div>

                            {/* Stock Badge */}
                            <div className="absolute bottom-1.5 left-1.5 flex gap-1 flex-wrap">
                              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded shadow-xs ${
                                availQty <= 0 ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] backdrop-blur-md' : isLow ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] backdrop-blur-md' : 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border border-[var(--color-success-border)] backdrop-blur-md'
                              }`}>
                                {availQty <= 0 ? (reservedQty > 0 ? 'Out (Res)' : 'Out') : reservedQty > 0 ? `${availQty} avail` : `${totalQty} in stock`}
                              </span>
                            </div>
                          </div>

                          {/* Secondary info (Brand, SKU) - 11-12px */}
                          <div className="flex items-center justify-between text-[11px] text-[var(--color-text-muted)] mb-0.5">
                            <span className="truncate">{product.brand || product.category || 'Gadget'}</span>
                            <span className="font-mono text-[10px] text-[var(--color-text-muted)] truncate">{product.sku}</span>
                          </div>

                          {/* Product Title - 13-14px, max 2 lines, ellipsis */}
                          <h4 
                            onClick={() => setSelectedProduct(product)}
                            className="text-[13px] font-semibold text-[var(--color-text-primary)] line-clamp-2 leading-tight cursor-pointer hover:text-[var(--color-warning-text)] transition-colors mb-1 min-h-[32px]"
                            title={product.name}
                          >
                            {product.name}
                          </h4>

                          {/* Price - 14-15px bold */}
                          <div className="text-[14px] font-bold text-[var(--color-warning-text)] font-mono tracking-tight mb-2">
                            {formatPriceRange(sellRange)}
                          </div>
                        </div>

                        {/* Action buttons: Height 34-36px, text 12-13px, icon 16px */}
                        <div className="grid grid-cols-2 gap-1 pt-1.5 border-t border-[var(--color-border-subtle)]" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => openEditDrawer(product)}
                            className="h-[34px] flex items-center justify-center gap-1 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] rounded-lg text-xs font-bold transition cursor-pointer"
                          >
                            <Edit3 size={14} /> Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedProduct(product)}
                            className="h-[34px] flex items-center justify-center gap-1 bg-[var(--color-surface-card)] border border-gold-500/35 hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] rounded-lg text-xs font-bold transition cursor-pointer"
                          >
                            Overview
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {(pageIndex > 0 || hasMorePage || sortedProducts.length > pageSize || pageLoading) && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] text-xs text-[var(--color-text-secondary)]">
                  <span>
                    {pageLoading
                      ? 'Loading products page...'
                      : sortedProducts.length > pageSize
                        ? `Showing ${(safeCatalogPage - 1) * pageSize + 1}–${Math.min(safeCatalogPage * pageSize, sortedProducts.length)} of ${sortedProducts.length} products`
                        : `Page ${pageIndex + 1} • Showing ${paginatedProducts.length} product(s) (max ${pageSize}/page)`}
                    {pageError ? ` • ${pageError}` : ''}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={pageLoading || (sortedProducts.length > pageSize ? safeCatalogPage <= 1 : pageIndex <= 0)}
                      onClick={() => {
                        if (sortedProducts.length > pageSize) {
                          setCurrentPage(p => Math.max(1, p - 1));
                        } else if (pageIndex > 0) {
                          void loadPagedTab(pageIndex - 1, cursorHistory[pageIndex - 1] ?? null);
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] disabled:opacity-40 cursor-pointer font-semibold"
                    >
                      Prev
                    </button>
                    <span className="font-mono font-bold">
                      {sortedProducts.length > pageSize
                        ? `Page ${safeCatalogPage}/${totalCatalogPages}`
                        : `Page ${pageIndex + 1}`}
                    </span>
                    <button
                      type="button"
                      disabled={pageLoading || (sortedProducts.length > pageSize ? safeCatalogPage >= totalCatalogPages : !hasMorePage)}
                      onClick={() => {
                        if (sortedProducts.length > pageSize) {
                          setCurrentPage(p => Math.min(totalCatalogPages, p + 1));
                        } else if (hasMorePage && nextCursor) {
                          void loadPagedTab(pageIndex + 1, nextCursor);
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] disabled:opacity-40 cursor-pointer font-semibold"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Bulk Barcode Printing, CSV Export & Brand Assignment Floating Action Bar */}
            {selectedProductIds.length > 0 && (
              <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 sm-glass-card text-[var(--color-text-primary)] py-3 px-4 sm:px-5 rounded-2xl shadow-2xl flex flex-wrap items-center gap-3 border border-gold-500/40 sm-modal-enter w-[94%] max-w-2xl">
                <div className="flex-1 min-w-[140px]">
                  <span className="text-sm font-bold font-mono text-gold-500 block">
                    {selectedProductIds.length} {selectedProductIds.length === 1 ? 'Product' : 'Products'} Selected
                  </span>
                  <span className="text-[10px] text-[var(--color-text-muted)] block mt-0.5 truncate">
                    Assign selling brand, export CSV, or print labels
                  </span>
                </div>
                <div className="h-6 w-px bg-[var(--color-border-primary)] hidden sm:block" />
                <div className="flex flex-wrap items-center gap-2">
                  {isAdminOrOwner && (
                    <button
                      type="button"
                      onClick={() => {
                        setBulkTargetBrand(defaultSellingSubBrand);
                        setIsBulkBrandModalOpen(true);
                      }}
                      className="px-3 py-1.5 bg-indigo-500 hover:bg-indigo-600 text-dark-bg font-bold text-xs rounded-xl flex items-center gap-1.5 transition-all shadow-xs cursor-pointer"
                      title="Assign selling sub-brand without modifying SKU or barcode"
                    >
                      <Tag size={12} />
                      Assign Brand
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const selectedItems = effectiveProducts.filter(p => selectedProductIds.includes(p.id));
                      exportProductsToCSV(
                        selectedItems,
                        `selected-products-${selectedItems.length}-${getDhakaIsoDate()}.csv`,
                        { includeCost: canViewCost }
                      );
                    }}
                    className="px-3 py-1.5 bg-emerald-500 hover:bg-emerald-600 text-dark-bg font-bold text-xs rounded-xl flex items-center gap-1.5 transition-all shadow-xs cursor-pointer"
                    title="Export selected products to CSV"
                  >
                    <Download size={12} />
                    Export CSV
                  </button>
                  <button
                    type="button"
                    onClick={handleBulkBarcodeDownload}
                    className="px-3 py-1.5 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-bold text-xs rounded-xl flex items-center gap-1.5 transition-all shadow-md cursor-pointer"
                  >
                    <Tag size={12} />
                    Barcodes
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedProductIds([])}
                    className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] text-xs font-bold px-2 py-1 cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
              </div>
            )}

            {/* BULK BRAND ASSIGNMENT MODAL */}
            {isBulkBrandModalOpen && isAdminOrOwner && (
              <SafeModalPortal
                isOpen={isBulkBrandModalOpen && isAdminOrOwner}
                onClose={() => { if (!bulkAssigning) setIsBulkBrandModalOpen(false); }}
                disableClose={bulkAssigning}
              >
              <div
                role="dialog"
                aria-modal="true"
                className="fixed inset-0 z-[95] bg-[var(--color-overlay)] backdrop-blur-xs flex items-center justify-center p-4"
                onClick={() => !bulkAssigning && setIsBulkBrandModalOpen(false)}
              >
                <div
                  className="bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-base font-black text-[var(--color-text-primary)]">
                        Assign Selling Sub-Brand
                      </h3>
                      <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                        Update {selectedProductIds.length} selected product(s). Existing SKUs &amp; printed barcodes will NOT be altered.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={bulkAssigning}
                      onClick={() => setIsBulkBrandModalOpen(false)}
                      className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                    >
                      <X size={16} />
                    </button>
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1.5">
                      Target Selling Sub-Brand
                    </label>
                    <select
                      value={bulkTargetBrand}
                      onChange={(e) => setBulkTargetBrand(e.target.value)}
                      className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] rounded-xl px-3 py-2.5 text-sm font-semibold text-[var(--color-text-primary)]"
                    >
                      {activeSellingSubBrands.map((sb) => (
                        <option key={sb.shortCode} value={sb.shortCode}>
                          {sb.name} ({sb.shortCode})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      disabled={bulkAssigning}
                      onClick={() => setIsBulkBrandModalOpen(false)}
                      className="px-4 py-2 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] text-xs font-bold cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={bulkAssigning || !bulkTargetBrand}
                      onClick={async () => {
                        setBulkAssigning(true);
                        setFormError('');
                        try {
                          const targetIdsSnapshot = [...selectedProductIds];
                          const count = await applyBulkProductBrandAssignment({
                            productIds: targetIdsSnapshot,
                            targetSubBrandId: bulkTargetBrand,
                            actor: {
                              id: user?.id || '',
                              name: user?.name || 'Admin',
                              role: user?.role || 'admin',
                            },
                          });
                          targetIdsSnapshot.forEach((pid) => {
                            const updated =
                              findProductInLocalCaches(pid) ||
                              effectiveProducts.find((p) => p.id === pid);
                            if (updated) {
                              applyLocalProductMutation(
                                { ...updated, subBrand: bulkTargetBrand, subBrandId: bulkTargetBrand },
                                'upsert'
                              );
                            }
                          });
                          setIsBulkBrandModalOpen(false);
                          setSelectedProductIds([]);
                          setFormSuccess(`Assigned ${count} product(s) to ${bulkTargetBrand} without modifying SKU or barcode.`);
                          setTimeout(() => setFormSuccess(''), 4000);
                        } catch (err: any) {
                          setFormError(err?.message || 'Failed to bulk assign sub-brand.');
                        } finally {
                          setBulkAssigning(false);
                        }
                      }}
                      className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {bulkAssigning && <Loader2 size={13} className="animate-spin" />}
                      <span>Apply Brand Tag</span>
                    </button>
                  </div>
                </div>
              </div>
              </SafeModalPortal>
            )}

            {/* FULL SCREEN PRODUCT OVERVIEW MODAL (Portaled to document.body to escape .sm-page-enter stacking context) */}
            {selectedProduct && (() => {
              const liveSelectedProduct = effectiveProducts.find((p) => p.id === selectedProduct.id) || selectedProduct;
              const safeView = resolveSafeProductDisplay(liveSelectedProduct, categories, brands);
              const overviewSellRange = getProductSellingPriceRange(liveSelectedProduct);
              const overviewCostRange = getProductCostPriceRange(liveSelectedProduct);
              const hasPrimaryBarcode = Boolean(safeView.barcodeValue);
              const hasQrValue = Boolean(safeView.qrValue);
              return (
              <SafeModalPortal
                isOpen={Boolean(selectedProduct)}
                onClose={() => setSelectedProduct(null)}
                fallbackTitle="পণ্যের তথ্য দেখানো যায়নি"
              >
              <div
                role="dialog"
                aria-modal="true"
                aria-label={safeView.name}
                className="fixed inset-0 z-[90] overflow-y-auto flex items-center justify-center p-3 sm:p-6"
              >
                {/* Backdrop layer strictly beneath modal card */}
                <div
                  aria-hidden="true"
                  className="fixed inset-0 bg-[var(--color-overlay)] backdrop-blur-sm"
                  onClick={() => setSelectedProduct(null)}
                />

                <div
                  className="relative z-10 sm-modal-enter bg-[var(--color-surface-card)] rounded-3xl shadow-2xl border border-[var(--color-border-primary)] w-full max-w-5xl max-h-[92vh] overflow-y-auto flex flex-col"
                  onClick={(e) => e.stopPropagation()}
                >
                  <ErrorBoundary
                    compact
                    fallbackTitle="পণ্যের তথ্য দেখানো যায়নি"
                    onReset={() => setSelectedProduct(null)}
                    onClose={() => setSelectedProduct(null)}
                  >
                  {/* Modal Header */}
                  <div className="sticky top-0 z-20 bg-[var(--color-surface-card)]/95 backdrop-blur-md border-b border-[var(--color-border-primary)] px-6 py-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-[10px] font-mono tracking-widest font-extrabold text-[var(--color-success-text)] bg-[var(--color-success-bg)] px-2.5 py-1 rounded-full uppercase">
                          {formatBrandBadgeMeta(liveSelectedProduct.subBrand, subBrands, companySettings).shortLabel} Product Overview
                        </span>
                        <h2 className="text-xl sm:text-2xl font-black text-[var(--color-text-primary)] mt-1 truncate">{safeView.name}</h2>
                        <p className="text-xs font-mono text-[var(--color-text-muted)]">SKU: {safeView.sku}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {isAdminOrOwner && safeView.variants.length > 0 && (
                          <button
                            type="button"
                            onClick={(e) => handleOpenVariantPriceEditor(liveSelectedProduct, e)}
                            className="px-3.5 py-2 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 shadow-xs"
                          >
                            <Coins size={14} /> <span className="hidden sm:inline">Set Variant Prices</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const prod = liveSelectedProduct;
                            setSelectedProduct(null);
                            openEditDrawer(prod);
                          }}
                          className="px-3.5 sm:px-4 py-2 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 shadow-xs"
                        >
                          <Edit3 size={14} /> <span className="hidden sm:inline">Edit Product</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedProduct(null)}
                          className="p-2 bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] rounded-full transition-colors cursor-pointer flex items-center justify-center"
                          title="Close Full Screen View"
                          aria-label="Close"
                        >
                          <X size={20} />
                        </button>
                      </div>
                    </div>

                    {/* Super Admin-only tab bar (completely hidden for all other roles) */}
                    {isSuperAdmin && (
                      <div className="inline-flex bg-[var(--color-surface-muted)] p-1 rounded-xl border border-[var(--color-border-primary)]">
                        <button
                          type="button"
                          onClick={() => setDetailModalTab('overview')}
                          className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                            detailModalTab === 'overview'
                              ? 'bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-xs'
                              : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                          }`}
                        >
                          Overview
                        </button>
                        <button
                          type="button"
                          onClick={() => setDetailModalTab('stock_history')}
                          className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer inline-flex items-center gap-1.5 ${
                            detailModalTab === 'stock_history'
                              ? 'bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-xs'
                              : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                          }`}
                        >
                          <History size={13} className="text-[var(--color-success-text)]" />
                          Stock History
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Modal Content */}
                  {isSuperAdmin && detailModalTab === 'stock_history' ? (
                    <div className="p-4 sm:p-6">
                      <ProductStockHistoryTab product={liveSelectedProduct} isSuperAdmin={isSuperAdmin} />
                    </div>
                  ) : (
                  <div className="p-6 grid grid-cols-1 md:grid-cols-3 gap-6">
                    
                    {/* Left Column: Barcode & Label Station */}
                    <div className="md:col-span-1 space-y-5">
                      <div className="bg-[var(--color-surface-muted)] rounded-2xl border border-[var(--color-border-primary)] p-5 space-y-4 shadow-2xs">
                        <div className="flex items-center justify-between border-b border-[var(--color-border-primary)] pb-3">
                          <span className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-secondary)]">Scan & Barcode Station</span>
                          <div className="flex bg-[var(--color-surface-card-hover)] p-1 rounded-xl text-xs font-bold">
                            <button 
                              type="button"
                              onClick={() => setSelectedBarcodeTab('sku')}
                              className={`px-3 py-1 rounded-lg transition-all cursor-pointer ${selectedBarcodeTab === 'sku' ? 'bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-xs' : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'}`}
                            >
                              SKU
                            </button>
                            <button 
                              type="button"
                              onClick={() => setSelectedBarcodeTab('variants')}
                              className={`px-3 py-1 rounded-lg transition-all cursor-pointer ${selectedBarcodeTab === 'variants' ? 'bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-xs' : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'}`}
                            >
                              Variants ({safeView.variants.length})
                            </button>
                          </div>
                        </div>

                        {selectedBarcodeTab === 'sku' ? (
                          <div className="space-y-4 flex flex-col items-center">
                            <div className="bg-[var(--color-surface-card)] p-5 rounded-2xl border border-[var(--color-border-primary)] flex flex-col items-center w-full shadow-3xs">
                              <div className="py-3 px-2 rounded-xl border border-[var(--color-border-primary)] w-full flex justify-center" style={{ backgroundColor: '#f8fafc' }}>
                                {hasPrimaryBarcode ? (
                                  <Barcode 
                                    value={safeView.barcodeValue} 
                                    height={80} 
                                    width={2.5} 
                                    fontSize={11}
                                    margin={5}
                                  />
                                ) : (
                                  <span className="text-xs font-mono text-[var(--color-text-muted)] py-6">{UNKNOWN_PRODUCT_FIELD}</span>
                                )}
                              </div>
                              <p className="text-[10px] text-[var(--color-text-muted)] font-mono tracking-wider mt-2 uppercase text-center font-bold">{safeView.barcodeValue || UNKNOWN_PRODUCT_FIELD}</p>
                            </div>

                            <div className="flex gap-2 w-full">
                              <button
                                type="button"
                                disabled={!hasPrimaryBarcode}
                                onClick={() => downloadBarcodePng(safeView.barcodeValue, safeView.name, 'Primary SKU Code')}
                                className="flex-1 py-2.5 bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-muted)] disabled:opacity-50 border border-[var(--color-border-primary)] rounded-xl text-xs font-bold text-[var(--color-text-primary)] flex items-center justify-center gap-1.5 transition-colors shadow-3xs cursor-pointer"
                              >
                                <Upload size={14} className="rotate-180 text-amber-500" />
                                Download PNG
                              </button>
                              <button
                                type="button"
                                disabled={!hasPrimaryBarcode}
                                onClick={() => printProductLabelSheet(liveSelectedProduct, 'primary')}
                                className="flex-1 py-2.5 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] disabled:opacity-50 rounded-xl text-xs font-bold text-dark-bg flex items-center justify-center gap-1.5 transition-colors shadow-3xs cursor-pointer"
                              >
                                <Tag size={14} />
                                Print Labels
                              </button>
                            </div>

                            <div className="w-full border-t border-dashed border-[var(--color-border-primary)] pt-3 flex items-center justify-between">
                              <div>
                                <p className="text-xs font-bold text-[var(--color-text-primary)]">QR Code</p>
                                <p className="text-[10px] text-[var(--color-text-muted)]">Scan via phone camera</p>
                              </div>
                              <div className="bg-[var(--color-surface-card)] p-2 rounded-xl border border-[var(--color-border-primary)] shadow-3xs">
                                {hasQrValue ? (
                                  <LazyQRCodeSVG 
                                    value={safeView.qrValue} 
                                    size={56} 
                                    bgColor={"#ffffff"} 
                                    fgColor={"#0f172a"} 
                                    level={"L"}
                                  />
                                ) : (
                                  <span className="text-[10px] font-mono text-[var(--color-text-muted)] px-2">{UNKNOWN_PRODUCT_FIELD}</span>
                                )}
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-3">
                            {safeView.variants.length > 0 ? (
                              <>
                                <div className="flex justify-between items-center bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] p-3 rounded-xl">
                                  <span className="text-xs font-bold text-[var(--color-warning-text)]">All Variants Barcodes</span>
                                  <button
                                    type="button"
                                    onClick={() => printProductLabelSheet(liveSelectedProduct, 'variants')}
                                    className="px-3 py-1.5 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] rounded-lg text-xs font-bold text-dark-bg flex items-center gap-1 transition-all cursor-pointer shadow-3xs"
                                  >
                                    <Tag size={12} />
                                    Print Sheet
                                  </button>
                                </div>

                                <div className="max-h-[280px] overflow-y-auto pr-1 space-y-2.5">
                                  {safeView.variants.map((sv) => {
                                    const val = sv.barcodeValue;
                                    return (
                                      <div key={sv.id} className="bg-[var(--color-surface-card)] p-3.5 rounded-xl border border-[var(--color-border-primary)] space-y-2 shadow-3xs">
                                        <div className="flex justify-between items-start">
                                          <div className="min-w-0 flex-1 pr-1">
                                            <h5 className="text-xs font-bold text-[var(--color-text-primary)] truncate">{sv.color} • {sv.model}</h5>
                                            <p className="text-[9px] font-mono text-[var(--color-text-muted)] uppercase tracking-tight truncate">{val}</p>
                                          </div>
                                          <button
                                            type="button"
                                            onClick={() => downloadBarcodePng(val, safeView.name, `${sv.color} / ${sv.model}`)}
                                            className="p-1.5 bg-[var(--color-surface-muted)] hover:bg-[var(--color-warning-bg)] text-[var(--color-text-secondary)] hover:text-[var(--color-warning-text)] rounded-lg transition-colors border border-[var(--color-border-primary)] cursor-pointer"
                                          >
                                            <Upload size={12} className="rotate-180" />
                                          </button>
                                        </div>
                                        <div className="bg-[var(--color-surface-muted)] p-2 rounded-lg border border-[var(--color-border-primary)] flex justify-center">
                                          <Barcode 
                                            value={val} 
                                            height={60} 
                                            width={2.0} 
                                            fontSize={9}
                                            margin={3}
                                          />
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </>
                            ) : (
                              <p className="text-sm text-[var(--color-text-muted)] italic text-center py-6">No variants configured.</p>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Right Column / Center: Financials, Variants Grid, Live Stock Ledger */}
                    <div className="md:col-span-2 space-y-6">
                      
                      {/* Financial Summary Box */}
                      <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-teal-950 text-white rounded-2xl p-5 shadow-md grid grid-cols-2 sm:grid-cols-4 gap-4">
                        <div>
                          <span className="text-xs text-slate-300 uppercase tracking-wider font-bold">Category</span>
                          <p className="text-sm font-bold mt-0.5 truncate" title={safeView.category}>
                            {safeView.category}
                          </p>
                          {safeView.categoryBroken && (
                            <span className="text-[10px] text-amber-300 font-medium block">রেফারেন্স নেই</span>
                          )}
                        </div>
                        <div>
                          <span className="text-xs text-slate-300 uppercase tracking-wider font-bold">Brand</span>
                          <p className="text-sm font-bold mt-0.5 truncate" title={safeView.brand}>
                            {safeView.brand}
                          </p>
                          {safeView.brandBroken && (
                            <span className="text-[10px] text-amber-300 font-medium block">রেফারেন্স নেই</span>
                          )}
                        </div>
                        {canViewCost && (
                          <div>
                            <span className="text-xs text-slate-300 uppercase tracking-wider font-bold">Cost Price</span>
                            <p className="text-base font-mono font-bold mt-0.5 text-amber-400">{formatPriceRange(overviewCostRange)}</p>
                          </div>
                        )}
                        <div>
                          <span className="text-xs text-teal-300 uppercase tracking-wider font-bold">Selling Price</span>
                          <p className="text-lg font-mono font-black mt-0.5 text-teal-300">{formatPriceRange(overviewSellRange)}</p>
                        </div>
                      </div>

                      {/* Variants Stock Distribution */}
                      <div className="space-y-3">
                        <div className="flex justify-between items-center">
                          <h4 className="text-sm font-bold text-[var(--color-text-primary)]">Variants Stock &amp; Price Distribution</h4>
                          <span className="text-xs font-mono font-bold bg-[var(--color-surface-muted)] text-[var(--color-text-primary)] px-2 py-0.5 rounded-full">
                            Default Reorder: {safeView.reorderThreshold} pcs
                          </span>
                        </div>
                        {safeView.variants.length === 0 ? (
                          <div className="p-4 rounded-xl border border-dashed border-[var(--color-border-primary)] text-center text-xs text-[var(--color-text-muted)]">
                            {UNKNOWN_PRODUCT_FIELD} — কোনো ভ্যারিয়েন্ট নেই
                          </div>
                        ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                          {safeView.variants.map((sv) => {
                            const v = sv.raw;
                            const avail = getVariantAvailableStock(v);
                            const res = sv.reservedQty;
                            const vSell = resolveVariantSellingPrice(liveSelectedProduct, v);
                            const vCost = resolveVariantCostPrice(liveSelectedProduct, v);
                            const vThresh = resolveVariantReorderThreshold(liveSelectedProduct, v);
                            const active = isVariantActive(v);
                            return (
                              <div key={sv.id} className={`p-3 rounded-xl border text-center font-mono relative shadow-3xs ${active ? 'bg-[var(--color-surface-muted)] border-[var(--color-border-primary)]' : 'bg-[var(--color-surface-muted)] border-[var(--color-border-primary)] opacity-65'}`}>
                                {!active ? (
                                  <span className="absolute -top-1.5 -right-1.5 bg-slate-500 text-white text-[9px] font-black uppercase px-2 py-0.5 rounded-full shadow-xs z-10">
                                    Archived
                                  </span>
                                ) : avail <= 0 ? (
                                  <span className="absolute -top-1.5 -right-1.5 bg-rose-600 text-white text-[9px] font-black uppercase px-2 py-0.5 rounded-full shadow-xs z-10">
                                    {res > 0 ? 'Reserved' : 'Out'}
                                  </span>
                                ) : null}
                                <p className="text-xs font-bold text-[var(--color-text-primary)] truncate" title={sv.displayLabel}>{sv.displayLabel}</p>
                                <p className="text-[10px] text-[var(--color-text-muted)] truncate mt-0.5">
                                  {sv.variantSku} • Thresh: {vThresh}
                                </p>
                                <p className={`text-base font-black mt-1 ${avail <= 0 ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-text-primary)]'}`}>
                                  {res > 0 ? `${avail} avail` : `${sv.stock} pcs`}
                                </p>
                                <div className="mt-1 pt-1 border-t border-[var(--color-border-primary)] flex items-center justify-center gap-2 text-[11px]">
                                  <span className="font-bold text-[var(--color-success-text)]">৳{vSell.toLocaleString()}</span>
                                  {canViewCost && (
                                    <span className="text-[var(--color-text-muted)]">Cost: ৳{vCost.toLocaleString()}</span>
                                  )}
                                </div>
                                {res > 0 && (
                                  <p className="text-[10px] font-bold text-[var(--color-warning-text)] mt-0.5">
                                    Total: {sv.stock} • Res: {res}
                                  </p>
                                )}
                              </div>
                            );
                          })}
                        </div>
                        )}
                      </div>

                    </div>

                  </div>
                  )}

                  {/* Modal Footer Actions */}
                  <div className="bg-[var(--color-surface-muted)] border-t border-[var(--color-border-primary)] px-6 py-4 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const prod = liveSelectedProduct;
                          setSelectedProduct(null);
                          openEditDrawer(prod);
                        }}
                        className="px-4 py-2 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 shadow-xs"
                      >
                        <Edit3 size={14} /> Edit Full Product Details
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const prod = liveSelectedProduct;
                          setSelectedProduct(null);
                          handleArchiveProduct(prod);
                        }}
                        className="px-4 py-2 bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-muted)] text-[var(--color-text-primary)] border border-[var(--color-border-primary)] rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 shadow-3xs"
                      >
                        <Archive size={14} /> Archive
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedProduct(null)}
                      className="px-5 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold transition-all cursor-pointer shadow-xs"
                    >
                      Done / Close
                    </button>
                  </div>
                  </ErrorBoundary>
                </div>
              </div>
              </SafeModalPortal>
              );
            })()}

          </div>
        </div>
      )}

      {/* SUB TAB 2: CATEGORY CRUD */}
      {activeSubTab === 'categories' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
          
          {/* Add form */}
          <div className="bg-[var(--color-surface-card)] p-5 rounded-2xl border border-[var(--color-border-subtle)] shadow-sm space-y-4">
            <h3 className="text-sm font-bold text-[var(--color-text-primary)] font-sans">Add Category Record</h3>
            <form onSubmit={handleAddCategory} className="space-y-4">
              <div>
                <label className="block text-sm font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">Category Hierarchy Level</label>
                <div className="grid grid-cols-3 gap-2 mt-1">
                  {(['main', 'sub', 'child'] as const).map((level) => (
                    <button
                      key={level}
                      type="button"
                      onClick={() => { setNewCatLevel(level); setNewCatParentMainId(''); setNewCatParentSubId(''); }}
                      className={`py-1.5 px-3 text-sm font-bold rounded-xl transition-all border cursor-pointer ${
                        newCatLevel === level
                          ? 'bg-gold-500 text-dark-bg border-gold-500 shadow-sm shadow-gold-500/20'
                          : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border-[var(--color-border-primary)] hover:bg-[var(--color-surface-card-hover)]'
                      }`}
                    >
                      {level === 'main' ? 'Main' : level === 'sub' ? 'Sub' : 'Child'}
                    </button>
                  ))}
                </div>
              </div>

              {newCatLevel === 'sub' && (
                <div>
                  <label className="block text-sm font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">Parent Main Category</label>
                  <select
                    value={newCatParentMainId}
                    onChange={(e) => setNewCatParentMainId(e.target.value)}
                    className="mt-1 w-full bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] rounded-xl py-2 px-3 text-sm text-[var(--color-text-primary)]"
                    required
                  >
                    <option value="">-- Select Main Category Parent --</option>
                    {categories.filter(c => c.level === 'main' || !c.level).map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
              )}

              {newCatLevel === 'child' && (
                <>
                  <div>
                    <label className="block text-sm font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">Filter Parent by Main Category</label>
                    <select
                      value={newCatParentMainId}
                      onChange={(e) => { setNewCatParentMainId(e.target.value); setNewCatParentSubId(''); }}
                      className="mt-1 w-full bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] rounded-xl py-2 px-3 text-sm text-[var(--color-text-primary)]"
                    >
                      <option value="">-- All Main Categories --</option>
                      {categories.filter(c => c.level === 'main' || !c.level).map(c => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">Parent Sub Category</label>
                    <select
                      value={newCatParentSubId}
                      onChange={(e) => setNewCatParentSubId(e.target.value)}
                      className="mt-1 w-full bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] rounded-xl py-2 px-3 text-sm text-[var(--color-text-primary)]"
                      required
                    >
                      <option value="">-- Select Sub Category Parent --</option>
                      {categories.filter(c => {
                        const matchesLevel = c.level === 'sub';
                        const matchesParent = !newCatParentMainId || c.parentId === newCatParentMainId;
                        return matchesLevel && matchesParent;
                      }).map(c => {
                        const mainParentName = categories.find(p => p.id === c.parentId)?.name || '';
                        return (
                          <option key={c.id} value={c.id}>
                            {c.name} {mainParentName ? `(under ${mainParentName})` : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </>
              )}

              <div>
                <label className="block text-sm font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
                  Category Name
                </label>
                <input
                  type="text"
                  placeholder={newCatLevel === 'main' ? "e.g. Audio" : newCatLevel === 'sub' ? "e.g. Earbuds" : "e.g. TWS"}
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  className="mt-1 w-full bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] rounded-xl py-2 px-3 text-sm text-[var(--color-text-primary)] focus:outline-hidden"
                  required
                />
              </div>

              <button
                type="submit"
                className="w-full bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-bold py-2.5 rounded-xl text-sm transition-all shadow-md cursor-pointer"
              >
                Create {newCatLevel === 'main' ? 'Main' : newCatLevel === 'sub' ? 'Sub' : 'Child'} Category
              </button>
            </form>
          </div>

          {/* List categories tree */}
          <div className="bg-[var(--color-surface-card)] p-5 rounded-2xl border border-[var(--color-border-subtle)] shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-[var(--color-text-primary)] font-sans">Active Product Categories Tree</h3>
                <p className="text-[11px] text-[var(--color-text-muted)] font-medium">{categories.length} Categories in hierarchical tree</p>
              </div>
              <button
                type="button"
                onClick={() => exportCategoriesToCSV(categories, products)}
                className="flex items-center gap-1.5 py-1.5 px-3 bg-[var(--color-success-bg)] hover:bg-[var(--color-success-bg)] border border-[var(--color-success-border)] text-xs font-bold text-[var(--color-success-text)] rounded-xl cursor-pointer transition-colors shadow-2xs"
                title="Bulk Export all Categories to CSV"
              >
                <Download size={13} className="text-[var(--color-success-text)]" />
                Bulk CSV Export
              </button>
            </div>
            <div className="space-y-3 max-h-[450px] overflow-y-auto pr-1">
              {categories.filter(c => c.level === 'main' || !c.level).length === 0 ? (
                <p className="text-sm text-[var(--color-text-muted)] italic text-center py-8">No categories seeded or created yet.</p>
              ) : (
                categories.filter(c => c.level === 'main' || !c.level).map((mainCat) => {
                  const subCats = categories.filter(c => c.level === 'sub' && c.parentId === mainCat.id);
                  
                  return (
                    <div key={mainCat.id} className="border border-[var(--color-border-subtle)] rounded-xl p-3 bg-[var(--color-surface-muted)] space-y-2">
                      <div className="flex justify-between items-center bg-[var(--color-surface-muted)] px-3 py-1.5 rounded-lg border border-[var(--color-border-primary)]">
                        {editingCatId === mainCat.id ? (
                          <div className="flex items-center gap-1.5 flex-grow">
                            <input
                              type="text"
                              value={editingCatName}
                              onChange={(e) => setEditingCatName(e.target.value)}
                              className="bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] rounded-md px-1.5 py-0.5 text-sm font-semibold text-[var(--color-text-primary)] focus:outline-hidden"
                            />
                            <button
                              onClick={() => handleUpdateCategory(mainCat.id, editingCatName, 'main', null)}
                              className="p-1 text-[var(--color-success-text)] hover:bg-[var(--color-success-bg)] rounded-md cursor-pointer"
                            >
                              <Check size={12} />
                            </button>
                            <button
                              onClick={() => setEditingCatId(null)}
                              className="p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-surface-muted)] rounded-md cursor-pointer"
                            >
                              <X size={12} />
                            </button>
                          </div>
                        ) : (
                          <>
                            <span className="text-sm font-black text-[var(--color-text-primary)] uppercase tracking-tight">📁 {mainCat.name}</span>
                            {!isStaff && (
                              <div className="flex items-center gap-1">
                                <button
                                  onClick={() => {
                                    setEditingCatId(mainCat.id);
                                    setEditingCatName(mainCat.name);
                                  }}
                                  className="p-1 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-card-hover)] transition-all cursor-pointer"
                                  title="Rename Category"
                                >
                                  <Edit3 size={12} />
                                </button>
                                <button
                                  onClick={() => handleDeleteCategory(mainCat.id, mainCat.name)}
                                  disabled={deletingCatId === mainCat.id}
                                  className="p-1 rounded-md text-[var(--color-text-muted)] hover:text-red-500 hover:bg-[var(--color-danger-bg)] transition-all cursor-pointer"
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            )}
                          </>
                        )}
                      </div>
 
                      {/* Render Sub categories */}
                      <div className="pl-4 space-y-2">
                        {subCats.length === 0 ? (
                          <p className="text-sm text-[var(--color-text-muted)] italic pl-3">No nested sub-categories.</p>
                        ) : (
                          subCats.map((subCat) => {
                            const childCats = categories.filter(c => c.level === 'child' && c.parentId === subCat.id);
                            
                            return (
                              <div key={subCat.id} className="border-l-2 border-[var(--color-warning-border)] pl-3 py-1 space-y-1">
                                <div className="flex justify-between items-center group">
                                  {editingCatId === subCat.id ? (
                                    <div className="flex items-center gap-1.5 flex-grow">
                                      <input
                                        type="text"
                                        value={editingCatName}
                                        onChange={(e) => setEditingCatName(e.target.value)}
                                        className="bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] rounded-md px-1.5 py-0.5 text-sm font-semibold text-[var(--color-text-primary)] focus:outline-hidden"
                                      />
                                      <button
                                        onClick={() => handleUpdateCategory(subCat.id, editingCatName, 'sub', mainCat.id)}
                                        className="p-1 text-[var(--color-success-text)] hover:bg-[var(--color-success-bg)] rounded-md cursor-pointer"
                                      >
                                        <Check size={12} />
                                      </button>
                                      <button
                                        onClick={() => setEditingCatId(null)}
                                        className="p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-surface-muted)] rounded-md cursor-pointer"
                                      >
                                        <X size={12} />
                                      </button>
                                    </div>
                                  ) : (
                                    <>
                                      <span className="text-sm font-bold text-[var(--color-text-primary)]">↳ 📂 {subCat.name}</span>
                                      {!isStaff && (
                                        <div className="flex items-center gap-1">
                                          <button
                                            onClick={() => {
                                              setEditingCatId(subCat.id);
                                              setEditingCatName(subCat.name);
                                            }}
                                            className="p-1 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-card-hover)] transition-all cursor-pointer opacity-0 group-hover:opacity-100"
                                            title="Rename Subcategory"
                                          >
                                            <Edit3 size={11} />
                                          </button>
                                          <button
                                            onClick={() => handleDeleteCategory(subCat.id, subCat.name)}
                                            disabled={deletingCatId === subCat.id}
                                            className="p-1 rounded-md text-[var(--color-text-muted)] hover:text-red-500 hover:bg-[var(--color-danger-bg)] transition-all cursor-pointer"
                                          >
                                            <Trash2 size={10} />
                                          </button>
                                        </div>
                                      )}
                                    </>
                                  )}
                                </div>
 
                                {/* Render Child categories */}
                                <div className="pl-4 space-y-1">
                                  {childCats.length === 0 ? (
                                    <p className="text-[9px] text-[var(--color-text-muted)] italic pl-3">No nested child-categories.</p>
                                  ) : (
                                    childCats.map((childCat) => (
                                      <div key={childCat.id} className="flex justify-between items-center bg-[var(--color-surface-card)] border border-[var(--color-border-subtle)] px-2 py-1 rounded-md group">
                                        {editingCatId === childCat.id ? (
                                          <div className="flex items-center gap-1.5 flex-grow">
                                            <input
                                              type="text"
                                              value={editingCatName}
                                              onChange={(e) => setEditingCatName(e.target.value)}
                                              className="bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] rounded-md px-1.5 py-0.5 text-sm font-semibold text-[var(--color-text-primary)] focus:outline-hidden"
                                            />
                                            <button
                                              onClick={() => handleUpdateCategory(childCat.id, editingCatName, 'child', subCat.id)}
                                              className="p-1 text-[var(--color-success-text)] hover:bg-[var(--color-success-bg)] rounded-md cursor-pointer"
                                            >
                                              <Check size={12} />
                                            </button>
                                            <button
                                              onClick={() => setEditingCatId(null)}
                                              className="p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-surface-muted)] rounded-md cursor-pointer"
                                            >
                                              <X size={12} />
                                            </button>
                                          </div>
                                        ) : (
                                          <>
                                            <span className="text-sm font-medium text-[var(--color-text-secondary)]">▪ {childCat.name}</span>
                                            {!isStaff && (
                                              <div className="flex items-center gap-1">
                                                <button
                                                  onClick={() => {
                                                    setEditingCatId(childCat.id);
                                                    setEditingCatName(childCat.name);
                                                  }}
                                                  className="p-0.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-card-hover)] transition-all cursor-pointer opacity-0 group-hover:opacity-100"
                                                  title="Rename Child Category"
                                                >
                                                  <Edit3 size={11} />
                                                </button>
                                                <button
                                                  onClick={() => handleDeleteCategory(childCat.id, childCat.name)}
                                                  disabled={deletingCatId === childCat.id}
                                                  className="p-0.5 text-[var(--color-text-muted)] hover:text-red-500 hover:bg-[var(--color-danger-bg)] transition-all cursor-pointer"
                                                >
                                                  <Trash2 size={10} />
                                                </button>
                                              </div>
                                            )}
                                          </>
                                        )}
                                      </div>
                                    ))
                                  )}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

        </div>
      )}

      {/* SUB TAB 3: BRAND & DIVISION MODULE */}
      {activeSubTab === 'brands' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          
          {/* Add Brand Form */}
          <div className="bg-[var(--color-surface-card)] p-5 rounded-2xl border border-[var(--color-border-primary)] shadow-xs space-y-4 lg:col-span-1">
            <div className="flex items-center justify-between border-b border-[var(--color-border-subtle)] pb-3">
              <div>
                <h3 className="text-sm font-extrabold text-[var(--color-text-primary)]">Add Brand Record</h3>
                <p className="text-[11px] text-[var(--color-text-muted)] font-medium">Create a new brand or sub-brand division</p>
              </div>
              <span className="p-2 bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] rounded-xl">
                <Tag size={16} />
              </span>
            </div>

            <form onSubmit={handleAddBrand} className="space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">
                  Brand Name <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  placeholder="e.g. Sky Automation Tech"
                  value={newBrandName}
                  onChange={(e) => setNewBrandName(e.target.value)}
                  className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] rounded-xl py-2 px-3 text-sm text-[var(--color-text-primary)] focus:bg-[var(--color-surface-card)] focus:border-amber-400 focus:outline-hidden font-medium"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">
                  Logo Image URL (Optional)
                </label>
                <input
                  type="url"
                  placeholder="https://example.com/logo.png"
                  value={newBrandLogoUrl}
                  onChange={(e) => setNewBrandLogoUrl(e.target.value)}
                  className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] rounded-xl py-2 px-3 text-sm text-[var(--color-text-primary)] focus:bg-[var(--color-surface-card)] focus:border-amber-400 focus:outline-hidden text-xs font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1.5">
                  Associated Selling Sub-Brands
                </label>
                <div className="flex flex-wrap gap-2 bg-[var(--color-surface-muted)] p-2.5 rounded-xl border border-[var(--color-border-primary)]">
                  {activeSellingSubBrands.map((brandMeta) => {
                    const sb = brandMeta.shortCode;
                    const isChecked = newBrandSubBrands.includes(sb);
                    return (
                      <label 
                        key={sb} 
                        className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold cursor-pointer transition-all border ${
                          isChecked ? 'bg-[var(--color-warning-bg)] border-[var(--color-warning-border)] text-[var(--color-warning-text)]' : 'bg-[var(--color-surface-card)] border-[var(--color-border-primary)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-muted)]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setNewBrandSubBrands([...newBrandSubBrands, sb]);
                            } else {
                              setNewBrandSubBrands(newBrandSubBrands.filter(s => s !== sb));
                            }
                          }}
                          className="sr-only"
                        />
                        <span>{brandMeta.name} ({sb})</span>
                        {isChecked && <Check size={12} className="text-[var(--color-warning-text)]" />}
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1.5">
                  Associated Categories
                </label>
                <div className="max-h-36 overflow-y-auto space-y-1 bg-[var(--color-surface-muted)] p-2.5 rounded-xl border border-[var(--color-border-primary)]">
                  {categories.filter(c => c.level === 'main' || !c.level).map((cat) => {
                    const isChecked = newBrandCategories.includes(cat.name);
                    return (
                      <label 
                        key={cat.id} 
                        className="flex items-center justify-between p-1.5 rounded-lg hover:bg-[var(--color-surface-card)] text-xs font-medium text-[var(--color-text-primary)] cursor-pointer"
                      >
                        <span>{cat.name}</span>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setNewBrandCategories([...newBrandCategories, cat.name]);
                            } else {
                              setNewBrandCategories(newBrandCategories.filter(c => c !== cat.name));
                            }
                          }}
                          className="rounded text-amber-500 focus:ring-amber-400"
                        />
                      </label>
                    );
                  })}
                </div>
              </div>

              <button
                type="submit"
                className="w-full bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-bold py-2.5 rounded-xl text-sm transition-all shadow-md cursor-pointer flex items-center justify-center gap-2"
              >
                <Plus size={16} />
                Create Brand
              </button>
            </form>
          </div>

          {/* List Brands & Computed Metrics */}
          <div className="bg-[var(--color-surface-card)] p-5 rounded-2xl border border-[var(--color-border-primary)] shadow-xs space-y-4 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] pb-3">
              <div>
                <h3 className="text-sm font-extrabold text-[var(--color-text-primary)]">Brand Management & Metrics</h3>
                <p className="text-[11px] text-[var(--color-text-muted)] font-medium">{brands.length} Brands registered in SkyMart catalog</p>
              </div>
              <button
                type="button"
                onClick={() => exportBrandsToCSV(brands, products)}
                className="flex items-center gap-1.5 py-1.5 px-3 bg-[var(--color-success-bg)] hover:bg-[var(--color-success-bg)] border border-[var(--color-success-border)] text-xs font-bold text-[var(--color-success-text)] rounded-xl cursor-pointer transition-colors shadow-2xs"
                title="Bulk Export all Brands to CSV with stock metrics"
              >
                <Download size={13} className="text-[var(--color-success-text)]" />
                Bulk CSV Export
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-h-[600px] overflow-y-auto pr-1">
              {brands.length === 0 ? (
                <div className="col-span-2 py-12 text-center text-[var(--color-text-muted)] text-xs font-medium">
                  No brands registered yet. Create your first brand on the left.
                </div>
              ) : (
                brands.map((brand) => {
                  // Compute Metrics
                  const brandProds = products.filter(p => p.brand === brand.name && !p.archived);
                  const totalProds = brandProds.length;
                  let inStockCount = 0;
                  let outOfStockCount = 0;
                  let totalUnits = 0;

                  brandProds.forEach(p => {
                    const stock = p.variants?.reduce((sum, v) => sum + (v.stock || 0), 0) ?? (p.totalStock || 0);
                    totalUnits += stock;
                    if (stock > 0) inStockCount++;
                    else outOfStockCount++;
                  });

                  const isEditing = editingBrandId === brand.id;

                  return (
                    <div key={brand.id} className="p-4 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-muted)] rounded-2xl border border-[var(--color-border-primary)] shadow-2xs space-y-3 transition-all group">
                      
                      {isEditing ? (
                        <div className="space-y-3">
                          <div>
                            <label className="block text-[10px] font-bold uppercase text-[var(--color-text-muted)]">Name</label>
                            <input
                              type="text"
                              value={editingBrandName}
                              onChange={(e) => setEditingBrandName(e.target.value)}
                              className="w-full bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] rounded-xl px-2.5 py-1 text-xs font-bold text-[var(--color-text-primary)]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold uppercase text-[var(--color-text-muted)]">Logo URL</label>
                            <input
                              type="text"
                              value={editingBrandLogoUrl}
                              onChange={(e) => setEditingBrandLogoUrl(e.target.value)}
                              placeholder="https://..."
                              className="w-full bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] rounded-xl px-2.5 py-1 text-xs font-mono text-[var(--color-text-primary)]"
                            />
                          </div>
                          <div className="flex items-center gap-2 pt-1">
                            <button
                              onClick={() => handleUpdateBrand(
                                brand.id, 
                                editingBrandName, 
                                editingBrandLogoUrl, 
                                editingBrandSubBrands, 
                                editingBrandCategories
                              )}
                              className="px-3 py-1 bg-emerald-600 text-white rounded-lg text-xs font-bold hover:bg-emerald-700 cursor-pointer flex items-center gap-1"
                            >
                              <Check size={12} /> Save
                            </button>
                            <button
                              onClick={() => setEditingBrandId(null)}
                              className="px-3 py-1 bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] rounded-lg text-xs font-bold hover:bg-[var(--color-border-primary)] cursor-pointer flex items-center gap-1"
                            >
                              <X size={12} /> Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          {/* Brand Header */}
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2.5">
                              {brand.logoUrl ? (
                                <img src={imgUrl(brand.logoUrl, 'thumb')} alt={brand.name} loading="lazy" className="w-8 h-8 rounded-lg object-contain border border-[var(--color-border-primary)] p-0.5" style={{ backgroundColor: '#f8fafc' }} />
                              ) : (
                                <div className="w-8 h-8 rounded-lg bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] font-extrabold text-xs flex items-center justify-center shrink-0">
                                  {brand.name.substring(0, 2).toUpperCase()}
                                </div>
                              )}
                              <div>
                                <h4 className="text-sm font-extrabold text-[var(--color-text-primary)] leading-tight">{brand.name}</h4>
                                {brand.associatedSubBrands && brand.associatedSubBrands.length > 0 && (
                                  <div className="flex items-center gap-1 mt-0.5">
                                    {brand.associatedSubBrands.map(sb => (
                                      <span key={sb} className="text-[9px] font-bold uppercase tracking-wider bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] px-1.5 py-0.2 rounded">
                                        {sb}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </div>

                            {!isStaff && (
                              <div className="flex items-center gap-1">
                                <button
                                  onClick={() => {
                                    setEditingBrandId(brand.id);
                                    setEditingBrandName(brand.name);
                                    setEditingBrandLogoUrl(brand.logoUrl || '');
                                    setEditingBrandSubBrands(brand.associatedSubBrands || []);
                                    setEditingBrandCategories(brand.associatedCategories || []);
                                  }}
                                  className="p-1 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-card-hover)] transition-all cursor-pointer opacity-80 group-hover:opacity-100"
                                  title="Edit Brand"
                                >
                                  <Edit3 size={13} />
                                </button>
                                <button
                                  onClick={() => handleDeleteBrand(brand.id, brand.name)}
                                  disabled={deletingBrandId === brand.id}
                                  className={`p-1 rounded-lg ${deletingBrandId === brand.id ? 'text-[var(--color-text-secondary)] cursor-not-allowed' : 'text-[var(--color-text-muted)] hover:text-red-500 hover:bg-[var(--color-danger-bg)]'}`}
                                  title="Delete Brand"
                                >
                                  {deletingBrandId === brand.id ? <div className="w-3.5 h-3.5 border-2 border-red-400 border-t-transparent rounded-full animate-spin" /> : <Trash2 size={13} />}
                                </button>
                              </div>
                            )}
                          </div>

                          {/* Categories Badges */}
                          {brand.associatedCategories && brand.associatedCategories.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {brand.associatedCategories.map(cat => (
                                <span key={cat} className="text-[10px] font-medium bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] px-1.5 py-0.2 rounded-md">
                                  {cat}
                                </span>
                              ))}
                            </div>
                          )}

                          {/* Auto-computed Metrics Grid */}
                          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[var(--color-border-primary)] text-xs">
                            <div className="bg-[var(--color-surface-card)] p-2 rounded-xl border border-[var(--color-border-subtle)] flex flex-col">
                              <span className="text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Total Products</span>
                              <span className="text-sm font-black text-[var(--color-text-primary)] mt-0.5">{totalProds} items</span>
                            </div>
                            <div className="bg-[var(--color-surface-card)] p-2 rounded-xl border border-[var(--color-border-subtle)] flex flex-col">
                              <span className="text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Total Inventory</span>
                              <span className="text-sm font-black text-[var(--color-info-text)] mt-0.5">{totalUnits} units</span>
                            </div>
                            <div className="bg-[var(--color-success-bg)] p-2 rounded-xl border border-[var(--color-success-border)] flex flex-col">
                              <span className="text-[10px] font-bold text-[var(--color-success-text)] uppercase tracking-wider">In Stock</span>
                              <span className="text-sm font-black text-[var(--color-success-text)] mt-0.5">{inStockCount} items</span>
                            </div>
                            <div className="bg-[var(--color-danger-bg)] p-2 rounded-xl border border-[var(--color-danger-border)] flex flex-col">
                              <span className="text-[10px] font-bold text-rose-500 uppercase tracking-wider">Out of Stock</span>
                              <span className="text-sm font-black text-[var(--color-danger-text)] mt-0.5">{outOfStockCount} items</span>
                            </div>
                          </div>
                        </>
                      )}

                    </div>
                  );
                })
              )}
            </div>
          </div>

        </div>
      )}

      {/* SUB TAB: PENDING PRODUCTS FOR APPROVAL */}
      {/* SUB TAB: ATTRIBUTES CRUD */}
      {activeSubTab === 'attributes' && !isStaff && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
          {/* Colors Management */}
          <div className="space-y-6">
            <div className="bg-[var(--color-surface-card)] p-5 rounded-2xl border border-[var(--color-border-subtle)] shadow-sm space-y-4">
              <h3 className="text-sm font-bold text-[var(--color-text-primary)] font-sans">Add Color Record</h3>
              <form onSubmit={handleAddColor} className="space-y-4">
                <div>
                  <label className="block text-sm font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">Color Name</label>
                  <input
                    type="text"
                    required
                    value={newColorName}
                    onChange={(e) => setNewColorName(e.target.value)}
                    placeholder="e.g. Space Black"
                    className="mt-1 w-full p-2.5 bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] rounded-lg text-sm focus:bg-[var(--color-surface-card)] focus:outline-hidden focus:ring-2 focus:ring-gold-500 transition-all"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!newColorName.trim()}
                  className="sm-btn-press w-full flex items-center justify-center gap-2 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-[#0f172b] p-2.5 rounded-lg text-sm font-bold transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Plus size={16} /> Add Color
                </button>
              </form>
            </div>
            <div className="bg-[var(--color-surface-card)] p-5 rounded-2xl border border-[var(--color-border-subtle)] shadow-sm space-y-4">
              <h3 className="text-sm font-bold text-[var(--color-text-primary)] font-sans">Active Product Colors</h3>
              {productColors.length === 0 ? (
                <div className="text-center py-6 text-[var(--color-text-muted)] text-sm">No colors added yet.</div>
              ) : (
                <div className="space-y-2">
                  {[...productColors].sort((a, b) => a.name.localeCompare(b.name)).map((c) => (
                    <div key={c.id} className="flex items-center justify-between p-3 border border-[var(--color-border-subtle)] rounded-lg hover:border-[var(--color-border-primary)] transition-colors bg-[var(--color-surface-card)]">
                      <span className="text-sm font-bold text-[var(--color-text-primary)]">{c.name}</span>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => handleDeleteColor(c.id, c.name)}
                          disabled={deletingColorId === c.id}
                          className="p-1.5 text-[var(--color-text-muted)] hover:text-red-500 transition-colors disabled:opacity-50"
                          title="Delete Color"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          {/* Models Management */}
          <div className="space-y-6">
            <div className="bg-[var(--color-surface-card)] p-5 rounded-2xl border border-[var(--color-border-subtle)] shadow-sm space-y-4">
              <h3 className="text-sm font-bold text-[var(--color-text-primary)] font-sans">Add Model/Size Record</h3>
              <form onSubmit={handleAddModel} className="space-y-4">
                <div>
                  <label className="block text-sm font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">Model/Size Name</label>
                  <input
                    type="text"
                    required
                    value={newModelName}
                    onChange={(e) => setNewModelName(e.target.value)}
                    placeholder="e.g. 256GB / XL / Standard"
                    className="mt-1 w-full p-2.5 bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] rounded-lg text-sm focus:bg-[var(--color-surface-card)] focus:outline-hidden focus:ring-2 focus:ring-gold-500 transition-all"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!newModelName.trim()}
                  className="sm-btn-press w-full flex items-center justify-center gap-2 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-[#0f172b] p-2.5 rounded-lg text-sm font-bold transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Plus size={16} /> Add Model/Size
                </button>
              </form>
            </div>
            <div className="bg-[var(--color-surface-card)] p-5 rounded-2xl border border-[var(--color-border-subtle)] shadow-sm space-y-4">
              <h3 className="text-sm font-bold text-[var(--color-text-primary)] font-sans">Active Product Models & Sizes</h3>
              {productModels.length === 0 ? (
                <div className="text-center py-6 text-[var(--color-text-muted)] text-sm">No models/sizes added yet.</div>
              ) : (
                <div className="space-y-2">
                  {productModels.sort((a,b) => a.name.localeCompare(b.name)).map((m) => (
                    <div key={m.id} className="flex items-center justify-between p-3 border border-[var(--color-border-subtle)] rounded-lg hover:border-[var(--color-border-primary)] transition-colors bg-[var(--color-surface-card)]">
                      <div className="flex items-center gap-3">
                        <span className="text-sm font-bold text-[var(--color-text-primary)]">{m.name}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => handleDeleteModel(m.id, m.name)}
                          disabled={deletingModelId === m.id}
                          className="p-1.5 text-[var(--color-text-muted)] hover:text-red-500 transition-colors disabled:opacity-50"
                          title="Delete Model/Size"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {activeSubTab === 'pending' && isSuperAdmin && (() => {
        const allPendingProducts = [...pendingItems].sort(
          (a, b) => (b.submittedAt || b.createdAt || 0) - (a.submittedAt || a.createdAt || 0)
        );

        // Build unique submitters for filter dropdown
        const submitterOptionsMap = new Map<string, string>();
        allPendingProducts.forEach((p) => {
          const key = p.submittedBy?.uid || p.createdById || p.submittedBy?.name || p.createdBy || 'unknown';
          const label = p.submittedBy?.name || p.createdBy || 'Unknown';
          if (!submitterOptionsMap.has(key)) {
            submitterOptionsMap.set(key, label);
          }
        });
        const submitterOptions = Array.from(submitterOptionsMap.entries());

        const searchLower = pendingSearch.trim().toLowerCase();
        const filteredPendingProducts = allPendingProducts.filter((p) => {
          const subName = (p.submittedBy?.name || p.createdBy || 'Unknown').toLowerCase();
          const subKey = p.submittedBy?.uid || p.createdById || p.submittedBy?.name || p.createdBy || 'unknown';
          const catPath = buildCategoryPathLabel(p).toLowerCase();

          const matchesQuery =
            !searchLower ||
            (p.name || '').toLowerCase().includes(searchLower) ||
            (p.sku || '').toLowerCase().includes(searchLower) ||
            (p.brand || '').toLowerCase().includes(searchLower) ||
            catPath.includes(searchLower) ||
            subName.includes(searchLower);

          const matchesSubBrand =
            !pendingSubBrandFilter
              ? true
              : pendingSubBrandFilter === 'NEEDS_ASSIGNMENT'
              ? productNeedsBrandAssignment(p, subBrands, companySettings)
              : pendingSubBrandFilter === 'LEGACY_SAT'
              ? isLegacySatCode(p.subBrand)
              : normalizeSubBrandCode(p.subBrand) === normalizeSubBrandCode(pendingSubBrandFilter);

          const matchesSubmitter =
            !pendingSubmitterFilter || subKey === pendingSubmitterFilter;

          return matchesQuery && matchesSubBrand && matchesSubmitter;
        });

        const hasActiveFilters = Boolean(
          pendingSearch.trim() || pendingSubBrandFilter || pendingSubmitterFilter
        );
        const hiddenByFilters = Math.max(0, allPendingProducts.length - filteredPendingProducts.length);
        const approvableFilteredCount = filteredPendingProducts.filter(
          (p) => !pendingDuplicateIds.has(p.id)
        ).length;
        const skippedFilteredDupes = filteredPendingProducts.length - approvableFilteredCount;

        return (
          <div className="w-full bg-[var(--color-surface-card)] rounded-2xl border border-[var(--color-border-primary)] shadow-xs overflow-hidden">
            {/* Queue Header */}
            <div className="px-5 py-4 border-b border-[var(--color-border-primary)] flex flex-wrap items-center justify-between gap-3 bg-[var(--color-surface-muted)]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h3 className="text-base font-black text-[var(--color-text-primary)]">
                    Pending Products Approval Queue
                  </h3>
                  <span className="px-2.5 py-0.5 rounded-full bg-amber-500/15 text-[var(--color-warning-text)] border border-amber-500/30 text-xs font-mono font-bold tabular-nums">
                    {allPendingProducts.length}{pendingHasMore ? '+' : ''} Pending
                  </span>
                  {pendingDuplicateGroups.length > 0 && (
                    <span className="px-2.5 py-0.5 rounded-full bg-rose-500/15 text-[var(--color-danger-text)] border border-rose-500/30 text-xs font-mono font-bold tabular-nums">
                      {pendingDuplicateGroups.length} Duplicate Group{pendingDuplicateGroups.length > 1 ? 's' : ''}
                    </span>
                  )}
                </div>
                <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                  Loaded fresh from server{pendingLastLoadedAt ? ` at ${formatShortDateTime(pendingLastLoadedAt)}` : ''}.
                  {pendingReconcileNote ? ` • ${pendingReconcileNote}` : ''}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowDuplicatesPanel((v) => !v)}
                  className={`px-3 py-2 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    pendingDuplicateGroups.length > 0
                      ? 'bg-[var(--color-danger-bg)] border-[var(--color-danger-border)] text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)]'
                      : 'bg-[var(--color-surface-card)] border-[var(--color-border-primary)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)]'
                  }`}
                >
                  <Copy size={13} />
                  <span>
                    Find duplicates{pendingDuplicateGroups.length > 0 ? ` (${pendingDuplicateGroups.length})` : ''}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={refreshQueueWithState}
                  disabled={pendingLoading}
                  className="px-3 py-2 rounded-xl bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw size={13} className={pendingLoading ? 'animate-spin' : ''} />
                  <span>Refresh</span>
                </button>

                {filteredPendingProducts.length > 0 && (
                  <button
                    type="button"
                    disabled={pendingLoading || Boolean(pendingActionLoadingId)}
                    onClick={() => handleApproveAllPending(filteredPendingProducts)}
                    className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-2xs cursor-pointer disabled:opacity-50 transition-colors"
                    title={
                      skippedFilteredDupes > 0
                        ? `Skips ${skippedFilteredDupes} duplicate-flagged product(s)`
                        : undefined
                    }
                  >
                    <Check size={13} />
                    <span>
                      Approve All ({approvableFilteredCount})
                      {skippedFilteredDupes > 0 ? ` · ${skippedFilteredDupes} dup skipped` : ''}
                    </span>
                  </button>
                )}
              </div>
            </div>

            {/* Active Filter Visibility Banner (never silently hide pending docs) */}
            {hasActiveFilters && (
              <div className="px-5 py-2.5 bg-[var(--color-warning-bg)] border-b border-[var(--color-warning-border)] flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--color-warning-text)] font-semibold">
                <div className="flex items-center gap-2">
                  <AlertTriangle size={14} className="shrink-0 text-amber-500" />
                  <span>
                    Filter active: showing {filteredPendingProducts.length} of {allPendingProducts.length} loaded pending products
                    {hiddenByFilters > 0 ? ` (${hiddenByFilters} hidden by active filters)` : ''}.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPendingSearch('');
                    setPendingSubBrandFilter('');
                    setPendingSubmitterFilter('');
                  }}
                  className="text-xs font-bold underline cursor-pointer"
                >
                  Show all loaded
                </button>
              </div>
            )}

            {/* Duplicate Cleanup Tool Panel (Super Admin only, 0 extra reads) */}
            {showDuplicatesPanel && (
              <div className="px-5 py-4 bg-[var(--color-danger-bg)] border-b border-[var(--color-danger-border)] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-black text-[var(--color-text-primary)] flex items-center gap-2">
                      <Copy size={15} className="text-rose-500" />
                      <span>Duplicate Detection (Loaded List — 0 extra reads)</span>
                    </h4>
                    <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">
                      Groups pending items sharing the same SKU, barcode, or normalized name + brand + category.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowDuplicatesPanel(false)}
                    className="p-1.5 rounded-lg hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-muted)] cursor-pointer"
                    aria-label="Close duplicate panel"
                  >
                    <X size={16} />
                  </button>
                </div>

                {pendingDuplicateGroups.length === 0 ? (
                  <div className="p-4 rounded-xl bg-[var(--color-surface-card)] border border-[var(--color-success-border)] text-xs font-semibold text-[var(--color-success-text)] flex items-center gap-2">
                    <CheckCircle2 size={15} />
                    <span>No duplicates found among the {allPendingProducts.length} loaded pending products.</span>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {pendingDuplicateGroups.map((group) => {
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
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="px-2 py-0.5 rounded bg-rose-500/15 text-[var(--color-danger-text)] text-[11px] font-bold">
                                {group.products.length} items · {reasonLabels}
                              </span>
                              <span className="text-[11px] font-mono text-[var(--color-text-muted)]">
                                {group.matchValues.join(', ')}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isGroupDeleting}
                                onClick={() => handleCleanupDuplicateGroup(group, 'newest')}
                                className="px-2.5 py-1.5 rounded-lg bg-gold-500 dark:bg-[var(--color-surface-muted)] text-dark-bg text-[11px] font-bold cursor-pointer disabled:opacity-50"
                              >
                                Keep newest
                              </button>
                              <button
                                type="button"
                                disabled={isGroupDeleting}
                                onClick={() => handleCleanupDuplicateGroup(group, 'oldest')}
                                className="px-2.5 py-1.5 rounded-lg bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-[var(--color-text-primary)] text-[11px] font-bold cursor-pointer disabled:opacity-50"
                              >
                                Keep oldest
                              </button>
                              <button
                                type="button"
                                disabled={isGroupDeleting}
                                onClick={() => handleCleanupDuplicateGroup(group, 'selected')}
                                className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50 inline-flex items-center gap-1"
                              >
                                {isGroupDeleting && <Loader2 size={12} className="animate-spin" />}
                                <span>Keep selected, delete the rest</span>
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                            {group.products.map((p) => {
                              const isKeep = p.id === selectedKeepId;
                              const isNewest = p.id === group.newestId;
                              const isOldest = p.id === group.oldestId;
                              const submitter = p.submittedBy?.name || p.createdBy || 'Unknown';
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
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                      <input
                                        type="radio"
                                        name={`keep-${group.groupKey}`}
                                        checked={isKeep}
                                        onChange={() =>
                                          setDupSelectedKeepByGroup((prev) => ({
                                            ...prev,
                                            [group.groupKey]: p.id,
                                          }))
                                        }
                                        className="accent-emerald-600"
                                      />
                                      <span className="text-[11px] font-bold text-[var(--color-text-primary)]">
                                        {isKeep ? 'Keep this' : 'Delete'}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-1">
                                      {isNewest && (
                                        <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-[var(--color-info-text)] text-[10px] font-bold">
                                          Newest
                                        </span>
                                      )}
                                      {isOldest && !isNewest && (
                                        <span className="px-1.5 py-0.5 rounded bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] text-[10px] font-bold">
                                          Oldest
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                  <div className="flex items-start gap-2.5">
                                    <ProductThumbnail
                                      product={p}
                                      className="w-10 h-10 object-cover rounded-lg border border-[var(--color-border-primary)] shrink-0"
                                      fallbackClassName="w-10 h-10 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-muted)] shrink-0"
                                    />
                                    <div className="min-w-0 text-xs">
                                      <p className="font-bold text-[var(--color-text-primary)] truncate">{p.name}</p>
                                      <p className="font-mono text-[11px] text-[var(--color-text-muted)] truncate">
                                        SKU: {p.sku || '—'} · Stock: {totalQty}
                                      </p>
                                      {p.barcodeValue && (
                                        <p className="font-mono text-[10px] text-[var(--color-text-muted)] truncate">
                                          BC: {p.barcodeValue}
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                  <div className="text-[11px] text-[var(--color-text-muted)] border-t border-[var(--color-border-primary)] pt-1.5 space-y-0.5">
                                    <p>Submitted by: <strong className="text-[var(--color-text-primary)]">{submitter}</strong></p>
                                    <p className="font-mono">At: {formatShortDateTime(p.submittedAt || p.createdAt)}</p>
                                    <p className="font-mono text-[10px] text-[var(--color-text-muted)] truncate">ID: {p.id}</p>
                                  </div>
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

            {/* Search & Filters Row */}
            <div className="px-5 py-3.5 border-b border-[var(--color-border-primary)] bg-[var(--color-surface-card)] grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
              <div className="md:col-span-6 relative">
                <Search
                  size={15}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]"
                />
                <input
                  type="text"
                  value={pendingSearch}
                  onChange={(e) => setPendingSearch(e.target.value)}
                  placeholder="Search by product name, SKU, category, brand, or submitter..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-sm text-[var(--color-text-primary)] focus:outline-none focus:ring-2 focus:ring-amber-400/30"
                />
              </div>

              <div className="md:col-span-3">
                <select
                  value={pendingSubBrandFilter}
                  onChange={(e) => setPendingSubBrandFilter(e.target.value)}
                  aria-label="Filter by Sub-Brand"
                  className="w-full px-3 py-2 rounded-xl bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-sm text-[var(--color-text-primary)] font-semibold cursor-pointer"
                >
                  <option value="">All Selling Sub-Brands</option>
                  {allSellingSubBrands.map((sb) => (
                    <option key={sb.shortCode} value={sb.shortCode}>
                      {sb.shortCode} — {sb.name}
                    </option>
                  ))}
                  <option value="NEEDS_ASSIGNMENT">Needs Brand Assignment</option>
                  <option value="LEGACY_SAT">Legacy (SAT)</option>
                </select>
              </div>

              <div className="md:col-span-3 flex items-center gap-2">
                <select
                  value={pendingSubmitterFilter}
                  onChange={(e) => setPendingSubmitterFilter(e.target.value)}
                  aria-label="Filter by Submitter"
                  className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-sm text-[var(--color-text-primary)] font-semibold cursor-pointer"
                >
                  <option value="">Submitted by: Everyone</option>
                  {submitterOptions.map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>

                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setPendingSearch('');
                      setPendingSubBrandFilter('');
                      setPendingSubmitterFilter('');
                    }}
                    className="px-2.5 py-2 rounded-xl bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] text-xs font-bold cursor-pointer shrink-0"
                    title="Reset filters"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>

            {/* Body States: Error / Skeleton / Empty / Full-Width Table */}
            {pendingError ? (
              <div className="p-8 flex flex-col items-center justify-center text-center space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-rose-500/15 text-rose-500 flex items-center justify-center border border-rose-500/25">
                  <AlertCircle size={22} />
                </div>
                <div>
                  <p className="text-sm font-bold text-[var(--color-text-primary)]">
                    Unable to Load Pending Queue
                  </p>
                  <p className="text-xs text-[var(--color-text-muted)] mt-1">
                    {pendingError}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={refreshQueueWithState}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw size={13} />
                  <span>Retry</span>
                </button>
              </div>
            ) : pendingLoading && allPendingProducts.length === 0 ? (
              <div className="p-5 space-y-3" aria-busy="true" aria-label="Loading pending products">
                {[0, 1, 2, 3].map((idx) => (
                  <div
                    key={idx}
                    className="flex items-center gap-4 p-3 rounded-xl bg-[var(--color-surface-muted)] animate-pulse"
                  >
                    <div className="w-11 h-11 rounded-xl bg-[var(--color-surface-card-hover)] shrink-0" />
                    <div className="flex-1 grid grid-cols-4 gap-3">
                      <div className="h-4 rounded bg-[var(--color-surface-card-hover)]" />
                      <div className="h-4 rounded bg-[var(--color-surface-card-hover)]" />
                      <div className="h-4 rounded bg-[var(--color-surface-card-hover)]" />
                      <div className="h-4 rounded bg-[var(--color-surface-card-hover)]" />
                    </div>
                  </div>
                ))}
              </div>
            ) : allPendingProducts.length === 0 ? (
              <div className="py-16 px-6 text-center flex flex-col items-center justify-center space-y-3">
                <div className="w-14 h-14 rounded-2xl bg-emerald-500/10 text-[var(--color-success-text)] border border-emerald-500/20 flex items-center justify-center">
                  <Inbox size={26} />
                </div>
                <div>
                  <p className="text-sm font-black text-[var(--color-text-primary)]">
                    No products waiting for approval
                  </p>
                  <p className="text-xs text-[var(--color-text-muted)] mt-1">
                    New or edited items submitted by Staff & Admin operators will appear here.
                  </p>
                </div>
              </div>
            ) : filteredPendingProducts.length === 0 ? (
              <div className="py-12 px-6 text-center flex flex-col items-center justify-center space-y-3">
                <p className="text-sm font-bold text-[var(--color-text-primary)]">
                  No pending products match your current search or filters.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setPendingSearch('');
                    setPendingSubBrandFilter('');
                    setPendingSubmitterFilter('');
                  }}
                  className="px-3.5 py-1.5 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] text-xs font-bold text-[var(--color-text-primary)] cursor-pointer"
                >
                  Clear Filters
                </button>
              </div>
            ) : (
              <>
                {/* Full-Width Desktop / Laptop Table */}
                <div className="hidden md:block w-full overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="bg-[var(--color-surface-muted)] border-b border-[var(--color-border-primary)] text-[11px] font-mono uppercase tracking-wider text-[var(--color-text-muted)]">
                        <th className="py-3.5 px-4 font-bold">Image</th>
                        <th className="py-3.5 px-3 font-bold">Product Name & SKU</th>
                        <th className="py-3.5 px-3 font-bold text-center">Sub-Brand</th>
                        <th className="py-3.5 px-3 font-bold">Category / Brand</th>
                        {canViewCost && (
                          <th className="py-3.5 px-3 font-bold text-right">Purchase Price</th>
                        )}
                        <th className="py-3.5 px-3 font-bold text-right">Selling Price</th>
                        <th className="py-3.5 px-3 font-bold text-right">Total Stock</th>
                        <th className="py-3.5 px-3 font-bold">Submitted by</th>
                        <th className="py-3.5 px-3 font-bold">Submitted at</th>
                        <th className="py-3.5 px-4 font-bold text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border-subtle)] text-[var(--color-text-primary)]">
                      {filteredPendingProducts.map((product) => {
                        const totalQty = getActiveVariants(product).reduce(
                          (s, v) => s + (Number(v.stock) || 0),
                          0
                        );
                        const sellRange = getProductSellingPriceRange(product);
                        const costRange = getProductCostPriceRange(product);
                        const submitterName =
                          product.submittedBy?.name || product.createdBy || 'Unknown';
                        const submitterRole = product.submittedBy?.role || 'operator';
                        const submittedAt = product.submittedAt || product.createdAt;
                        const isBusy = pendingActionLoadingId === product.id;
                        const isDup = pendingDuplicateIds.has(product.id);

                        return (
                          <tr
                            key={product.id}
                            onClick={() => setReviewProductId(product.id)}
                            className={`transition-colors cursor-pointer group ${
                              isDup
                                ? 'bg-[var(--color-danger-bg)] hover:bg-[var(--color-danger-bg)]'
                                : 'hover:bg-[var(--color-warning-bg)]'
                            }`}
                          >
                            <td className="py-3 px-4">
                              <ProductThumbnail
                                product={product}
                                showCountBadge
                                className="w-11 h-11 object-cover rounded-xl border border-[var(--color-border-primary)]"
                                fallbackClassName="w-11 h-11 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-muted)]"
                              />
                            </td>
                            <td className="py-3 px-3 min-w-[210px] max-w-[300px]">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <p className="font-bold text-[var(--color-text-primary)] leading-snug group-hover:text-[var(--color-warning-text)] dark:group-hover:text-amber-400 transition-colors">
                                  {product.name}
                                </p>
                                {isDup && (
                                  <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-[var(--color-danger-text)] border border-rose-500/30 text-[10px] font-bold uppercase">
                                    Duplicate
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-2 mt-0.5">
                                <span className="text-[11px] font-mono font-semibold text-[var(--color-text-muted)]">
                                  {product.sku}
                                </span>
                                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]">
                                  {getActiveVariants(product).length} var
                                </span>
                              </div>
                            </td>
                            <td className="py-3 px-3 text-center">
                              {renderSubBrandBadge(product.subBrand)}
                            </td>
                            <td className="py-3 px-3 min-w-[160px] max-w-[240px]">
                              <p
                                className="text-xs font-semibold text-[var(--color-text-primary)] truncate"
                                title={buildCategoryPathLabel(product)}
                              >
                                {buildCategoryPathLabel(product)}
                              </p>
                              <p className="text-[11px] text-[var(--color-text-muted)] truncate mt-0.5">
                                {product.brand || 'Generic'}
                              </p>
                            </td>
                            {canViewCost && (
                              <td className="py-3 px-3 text-right font-mono font-semibold tabular-nums text-[var(--color-text-primary)] whitespace-nowrap">
                                {formatPriceRange(costRange)}
                              </td>
                            )}
                            <td className="py-3 px-3 text-right font-mono font-bold tabular-nums text-[var(--color-text-primary)] whitespace-nowrap">
                              {formatPriceRange(sellRange)}
                            </td>
                            <td className="py-3 px-3 text-right font-mono font-bold tabular-nums text-[var(--color-text-primary)] whitespace-nowrap">
                              {totalQty} pcs
                            </td>
                            <td className="py-3 px-3 min-w-[140px]">
                              <div className="flex items-center gap-2">
                                <span className="w-7 h-7 rounded-lg bg-gold-500/20 text-[var(--color-warning-text)] border border-amber-400/30 flex items-center justify-center text-[10px] font-black shrink-0">
                                  <User size={13} />
                                </span>
                                <div className="min-w-0">
                                  <p className="text-xs font-bold text-[var(--color-text-primary)] truncate">
                                    {submitterName}
                                  </p>
                                  <p className="text-[10px] font-mono uppercase text-[var(--color-text-muted)]">
                                    {submitterRole}
                                  </p>
                                </div>
                              </div>
                            </td>
                            <td className="py-3 px-3 text-xs font-mono text-[var(--color-text-muted)] whitespace-nowrap">
                              {formatShortDateTime(submittedAt)}
                            </td>
                            <td
                              className="py-3 px-4 text-right whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setReviewProductId(product.id)}
                                  className="px-2.5 py-1.5 rounded-lg bg-gold-500 hover:bg-[var(--color-app-gold-hover)] dark:bg-[var(--color-surface-muted)] dark:hover:bg-[var(--color-surface-card)] text-dark-bg text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <Eye size={13} />
                                  <span>Review</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => openEditDrawer(product, true)}
                                  title="Edit pending product"
                                  className="p-1.5 rounded-lg bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] border border-[var(--color-border-primary)] cursor-pointer disabled:opacity-50"
                                >
                                  <Edit3 size={13} />
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleRequestApproveProduct(product)}
                                  title="Approve product"
                                  className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  {isBusy ? (
                                    <Loader2 size={13} className="animate-spin" />
                                  ) : (
                                    <Check size={13} />
                                  )}
                                  <span>Approve</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setRejectModalProduct(product);
                                    setRejectModalReason('');
                                    setRejectModalError('');
                                  }}
                                  title="Reject product"
                                  className="px-2.5 py-1.5 rounded-lg bg-[var(--color-danger-bg)] hover:bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <X size={13} />
                                  <span>Reject</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Compact Card List */}
                <div className="md:hidden divide-y divide-[var(--color-border-subtle)]">
                  {filteredPendingProducts.map((product) => {
                    const totalQty = getActiveVariants(product).reduce(
                      (s, v) => s + (Number(v.stock) || 0),
                      0
                    );
                    const sellRange = getProductSellingPriceRange(product);
                    const costRange = getProductCostPriceRange(product);
                    const submitterName =
                      product.submittedBy?.name || product.createdBy || 'Unknown';
                    const submittedAt = product.submittedAt || product.createdAt;
                    const isBusy = pendingActionLoadingId === product.id;

                    return (
                      <div
                        key={product.id}
                        onClick={() => setReviewProductId(product.id)}
                        className="p-4 space-y-3 hover:bg-[var(--color-surface-muted)] cursor-pointer"
                      >
                        <div className="flex items-start gap-3">
                          <ProductThumbnail
                            product={product}
                            showCountBadge
                            className="w-12 h-12 object-cover rounded-xl border border-[var(--color-border-primary)]"
                            fallbackClassName="w-12 h-12 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-muted)]"
                          />
                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              {renderSubBrandBadge(product.subBrand)}
                              <span className="text-[11px] font-mono text-[var(--color-text-muted)] truncate">
                                {product.sku}
                              </span>
                              {pendingDuplicateIds.has(product.id) && (
                                <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-[var(--color-danger-text)] border border-rose-500/30 text-[10px] font-bold uppercase">
                                  Duplicate
                                </span>
                              )}
                            </div>
                            <h4 className="text-sm font-bold text-[var(--color-text-primary)] mt-0.5">
                              {product.name}
                            </h4>
                            <p className="text-xs text-[var(--color-text-muted)] truncate">
                              {buildCategoryPathLabel(product)} • {product.brand}
                            </p>
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2 text-xs bg-[var(--color-surface-muted)] p-2.5 rounded-xl">
                          {canViewCost && (
                            <div>
                              <span className="text-[10px] text-[var(--color-text-muted)] block">Cost</span>
                              <span className="font-mono font-bold">
                                {formatPriceRange(costRange)}
                              </span>
                            </div>
                          )}
                          <div>
                            <span className="text-[10px] text-[var(--color-text-muted)] block">Selling</span>
                            <span className="font-mono font-bold">
                              {formatPriceRange(sellRange)}
                            </span>
                          </div>
                          <div>
                            <span className="text-[10px] text-[var(--color-text-muted)] block">Stock</span>
                            <span className="font-mono font-bold">{totalQty} pcs</span>
                          </div>
                        </div>

                        <div className="flex items-center justify-between text-[11px] text-[var(--color-text-muted)]">
                          <span>By {submitterName}</span>
                          <span className="font-mono">{formatShortDateTime(submittedAt)}</span>
                        </div>

                        <div
                          className="grid grid-cols-4 gap-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => setReviewProductId(product.id)}
                            className="py-2 rounded-lg bg-gold-500 dark:bg-[var(--color-surface-muted)] text-dark-bg text-xs font-bold cursor-pointer"
                          >
                            Review
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditDrawer(product, true)}
                            className="py-2 rounded-lg bg-[var(--color-surface-muted)] text-[var(--color-text-primary)] text-xs font-bold cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleRequestApproveProduct(product)}
                            className="py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setRejectModalProduct(product);
                              setRejectModalReason('');
                              setRejectModalError('');
                            }}
                            className="py-2 rounded-lg bg-rose-600 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Cursor Pagination Footer (100 docs/page from server) */}
                {pendingHasMore && (
                  <div className="px-5 py-3.5 border-t border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-[var(--color-text-muted)]">
                      Showing {allPendingProducts.length} pending products from server. More exist.
                    </p>
                    <button
                      type="button"
                      disabled={pendingLoadingMore}
                      onClick={() => void loadPendingFresh(true)}
                      className="px-4 py-2 rounded-xl bg-gold-500 dark:bg-[var(--color-surface-muted)] text-dark-bg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {pendingLoadingMore && <Loader2 size={13} className="animate-spin" />}
                      <span>{pendingLoadingMore ? 'Loading more...' : 'Load more'}</span>
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        );
      })()}

      {/* SUB TAB: OUT OF STOCK */}
      {activeSubTab === 'out_of_stock' && (
        <div className="bg-[var(--color-surface-card)] rounded-2xl shadow-sm border border-[var(--color-border-subtle)] overflow-hidden p-6 space-y-4">
          <div className="flex justify-between items-center">
            <div>
              <h3 className="text-sm font-black text-[var(--color-text-primary)]">Out of Stock</h3>
              <p className="text-sm text-[var(--color-text-muted)]">Products with 0 inventory remaining. Restock to move them back to the active catalog.</p>
            </div>
          </div>
          
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm text-[var(--color-text-secondary)]">
              <thead>
                <tr className="bg-[var(--color-surface-muted)] border-b border-[var(--color-border-subtle)] text-sm font-mono tracking-wider text-[var(--color-text-muted)] uppercase">
                  <th className="py-3 px-4 font-bold">Image</th>
                  <th className="py-3 px-3 font-bold">Product Info</th>
                  <th className="py-3 px-3 font-bold text-center">Division</th>
                  <th className="py-3 px-3 font-bold text-right">Price</th>
                  <th className="py-3 px-3 font-bold text-center">Stock</th>
                  <th className="py-3 px-4 text-center font-bold">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border-subtle)]">
                {effectiveProducts.filter(p => (p.stockStatus === 'out_of_stock' || getProductAvailableStock(p) <= 0) && !p.archived).length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-[var(--color-text-muted)] italic">
                      {pageLoading ? 'Loading out of stock products...' : 'No out of stock products found.'}
                    </td>
                  </tr>
                ) : (
                  effectiveProducts.filter(p => (p.stockStatus === 'out_of_stock' || getProductAvailableStock(p) <= 0) && !p.archived).map((product) => {
                    const totalQty = getActiveVariants(product).reduce((s, v) => s + (v.stock || 0), 0);
                    const reservedQty = Number(product.reservedQty) || 0;
                    const sellRange = getProductSellingPriceRange(product);
                    return (
                      <tr key={product.id} className="hover:bg-[var(--color-surface-muted)] transition-colors">
                        <td className="py-3 px-4">
                          <ProductThumbnail product={product} />
                        </td>
                        <td className="py-3 px-3">
                          <p className="font-bold text-[var(--color-text-primary)] leading-tight">{product.name}</p>
                          <p className="text-sm text-[var(--color-text-muted)] font-mono mt-0.5">{product.sku}</p>
                          <div className="flex flex-wrap gap-1.5 mt-1">
                            <span className="bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] text-[9px] font-mono font-bold px-1 rounded">
                              {product.brand}
                            </span>
                            <span className="bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] text-[9px] font-mono font-bold px-1 rounded">
                              {product.category}
                            </span>
                            {reservedQty > 0 && (
                              <span className="bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] text-[9px] font-mono font-bold px-1.5 rounded">
                                {(product.reservedForPreOrders || []).map(r => r.preOrderNumber).join(', ') || 'Pre-Order Reserved'}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-center">
                          {renderSubBrandBadge(product.subBrand)}
                        </td>
                        <td className="py-3 px-3 text-right">
                          <p className="font-bold text-[var(--color-text-primary)] font-mono">{formatPriceRange(sellRange)}</p>
                        </td>
                        <td className="py-3 px-3 text-center">
                           {reservedQty > 0 && totalQty > 0 ? (
                             <span className="text-[var(--color-warning-text)] font-black text-xs bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] px-2 py-1 rounded-md">
                               0 avail (Res: {reservedQty} / {totalQty})
                             </span>
                           ) : (
                             <span className="text-[var(--color-danger-text)] font-black text-sm bg-[var(--color-danger-bg)] px-2 py-1 rounded-md">0 pcs</span>
                           )}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <button
                            onClick={() => {
                              if (onNavigateToStock) {
                                onNavigateToStock(product.id);
                              } else {
                                setSelectedProduct(product);
                                handleSelectSubTab('catalog');
                              }
                            }}
                            className="bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg px-3 py-1.5 font-bold text-sm rounded-lg cursor-pointer flex items-center justify-center gap-1.5 shadow-xs transition-colors mx-auto"
                          >
                            <PackagePlus size={14} /> Restock
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUB TAB: ARCHIVE */}
      {activeSubTab === 'archive' && isSuperAdmin && (
        <div className="bg-[var(--color-surface-card)] rounded-2xl shadow-sm border border-[var(--color-border-subtle)] overflow-hidden p-6 space-y-4">
          <div className="flex justify-between items-center">
            <div>
              <h3 className="text-sm font-black text-[var(--color-text-primary)]">Archived Products</h3>
              <p className="text-sm text-[var(--color-text-muted)]">Soft-deleted products that have been hidden from the active catalog.</p>
            </div>
          </div>
          
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm text-[var(--color-text-secondary)]">
              <thead>
                <tr className="bg-[var(--color-surface-muted)] border-b border-[var(--color-border-subtle)] text-sm font-mono tracking-wider text-[var(--color-text-muted)] uppercase">
                  <th className="py-3 px-4 font-bold">Image</th>
                  <th className="py-3 px-3 font-bold">Product Info</th>
                  <th className="py-3 px-3 font-bold text-center">Division</th>
                  <th className="py-3 px-3 font-bold text-right">Price</th>
                  <th className="py-3 px-4 text-center font-bold">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border-subtle)]">
                {effectiveProducts.filter(p => p.archived).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-[var(--color-text-muted)] italic">
                      {pageLoading ? 'Loading archived products...' : 'No archived products found.'}
                    </td>
                  </tr>
                ) : (
                  effectiveProducts.filter(p => p.archived).map((product) => {
                    return (
                      <tr key={product.id} className="hover:bg-[var(--color-surface-muted)] transition-colors">
                        <td className="py-3 px-4">
                          <ProductThumbnail product={product} />
                        </td>
                        <td className="py-3 px-3">
                          <p className="font-bold text-[var(--color-text-primary)] leading-tight">{product.name}</p>
                          <p className="text-sm text-[var(--color-text-muted)] font-mono mt-0.5">{product.sku}</p>
                          <div className="flex flex-wrap gap-1.5 mt-1">
                            <span className="bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] text-[9px] font-mono font-bold px-1 rounded">
                              {product.brand}
                            </span>
                            <span className="bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] text-[9px] font-mono font-bold px-1 rounded">
                              {product.category}
                            </span>
                            {product.deletionStatus === 'pending_approval' && (
                              <span className="bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] text-[9px] font-mono font-bold px-1.5 py-0.5 rounded animate-pulse">
                                Deletion Pending
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-center">
                          {renderSubBrandBadge(product.subBrand)}
                        </td>
                        <td className="py-3 px-3 text-right">
                          <p className="font-bold text-[var(--color-text-primary)] font-mono">{formatPriceRange(getProductSellingPriceRange(product))}</p>
                        </td>
                        <td className="py-3 px-4 text-center">
                          <div className="flex items-center justify-center gap-2">
                            <button
                              onClick={() => handleUnarchiveProduct(product)}
                              disabled={product.deletionStatus === 'pending_approval'}
                              className={`px-3 py-1.5 font-bold text-sm rounded-lg cursor-pointer flex items-center justify-center gap-1.5 transition-all ${
                                product.deletionStatus === 'pending_approval'
                                  ? 'bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] cursor-not-allowed opacity-50'
                                  : 'bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg'
                              }`}
                              title={product.deletionStatus === 'pending_approval' ? "Cannot restore a product with pending deletion." : "Restore to Catalog"}
                            >
                              Restore to Catalog
                            </button>
                            {(user?.role === 'admin' || user?.role === 'superadmin') && (
                              <button
                                onClick={() => handleDeleteClick(product)}
                                className="p-1.5 bg-[var(--color-danger-bg)] hover:bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] hover:text-[var(--color-danger-text)] rounded-lg cursor-pointer transition-colors flex items-center justify-center"
                                title={user?.role === 'superadmin' ? "Permanently Delete Product" : "Submit Deletion Request"}
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUB TAB: DELETION REQUESTS */}
      {activeSubTab === 'deletion_requests' && user?.role === 'superadmin' && (
        <div className="bg-[var(--color-surface-card)] rounded-2xl shadow-sm border border-[var(--color-border-subtle)] overflow-hidden p-6 space-y-4">
          <div>
            <h3 className="text-sm font-black text-[var(--color-text-primary)]">Pending Deletion Requests</h3>
            <p className="text-sm text-[var(--color-text-muted)]">Products flagged for deletion by administrators. Super Admin review required.</p>
          </div>
          
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {effectiveProducts.filter(p => p.deletionStatus === 'pending_approval').length === 0 ? (
              <div className="col-span-full py-10 text-center text-[var(--color-text-muted)] italic text-sm">
                {pageLoading ? 'Loading deletion requests...' : 'No pending deletion requests found.'}
              </div>
            ) : (
              effectiveProducts.filter(p => p.deletionStatus === 'pending_approval').map((product) => {
                return (
                  <div key={product.id} className="bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] rounded-2xl p-4 space-y-3 flex flex-col justify-between sm-modal-enter">
                    <div className="space-y-3">
                      <div className="flex justify-between items-start gap-2">
                        <div>
                          {renderSubBrandBadge(product.subBrand)}
                          <h4 className="text-sm font-black text-[var(--color-text-primary)] mt-1.5">{product.name}</h4>
                          <p className="text-[9px] font-mono font-bold text-[var(--color-text-muted)] uppercase mt-0.5">SKU: {product.sku}</p>
                        </div>
                        <ProductThumbnail
                          product={product}
                          className="w-12 h-12 object-cover rounded-xl border border-[var(--color-border-primary)]"
                          fallbackClassName="w-12 h-12 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-muted)]"
                        />
                      </div>
                      
                      <div className="grid grid-cols-2 gap-y-2 gap-x-4 border-t border-[var(--color-border-subtle)] pt-2 text-sm">
                        <div>
                          <span className="text-[var(--color-text-muted)] font-medium block">Category:</span>
                          <span className="font-semibold text-[var(--color-text-primary)] truncate block">{product.category}</span>
                        </div>
                        <div>
                          <span className="text-[var(--color-text-muted)] font-medium block">Brand:</span>
                          <span className="font-semibold text-[var(--color-text-primary)] truncate block">{product.brand}</span>
                        </div>
                      </div>
                    </div>
                    
                    {!isSuperAdmin ? (
                      <div className="border-t border-[var(--color-border-primary)] pt-3 p-2.5 bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] rounded-xl text-center text-xs text-[var(--color-warning-text)] font-bold flex items-center justify-center gap-1.5">
                        <Clock size={13} className="text-[var(--color-warning-text)]" />
                        Awaiting Super Admin Approval
                      </div>
                    ) : (
                      <div className="border-t border-[var(--color-border-primary)] pt-3 flex gap-2">
                        <button
                          onClick={() => {
                            showConfirm(
                              "Approve Deletion?",
                              `Are you sure you want to permanently delete "${product.name}"? This action cannot be undone.`,
                              async () => {
                                await executePermanentDelete(product, async () => {
                                  applyLocalProductMutation(product, 'remove');
                                  setFormSuccess(`Permanently deleted "${product.name}".`);
                                  setTimeout(() => setFormSuccess(''), 3000);
                                });
                              }
                            );
                          }}
                          className="flex-grow py-1.5 bg-rose-500 hover:bg-rose-600 text-dark-bg font-bold text-sm rounded-lg shadow-3xs cursor-pointer flex items-center justify-center gap-1 transition-all"
                        >
                          <Check size={12} /> Approve (Delete)
                        </button>
                        <button
                          onClick={async () => {
                            showConfirm(
                              "Reject Deletion?",
                              `Are you sure you want to reject the deletion request for "${product.name}"? The product will remain in the catalog.`,
                              async () => {
                                try {
                                  await updateProduct(product.id, { deletionStatus: null });
                                  const updatedProd =
                                    findProductInLocalCaches(product.id) ||
                                    normalizeProduct(product.id, { ...product, deletionStatus: null });
                                  applyLocalProductMutation(updatedProd, 'upsert');
                                  setFormSuccess(`Rejected deletion request for "${product.name}".`);
                                  setTimeout(() => setFormSuccess(''), 3000);
                                } catch (err: any) {
                                  setFormError(`Failed to reject deletion request: ${err.message || err}`);
                                }
                              }
                            );
                          }}
                          className="flex-grow py-1.5 bg-[var(--color-surface-card-hover)] hover:bg-[var(--color-border-primary)] text-[var(--color-text-primary)] font-bold text-sm rounded-lg cursor-pointer flex items-center justify-center gap-1 transition-all"
                        >
                          <X size={12} /> Reject
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* UNIFIED ADD / EDIT PRODUCT MODAL (Same Photo Compression/Upload & Validation Across Roles) */}
      {isDrawerOpen && (
        <ErrorBoundary
          compact
          fallbackTitle="পণ্য এডিট ফর্ম খোলা যায়নি"
          onReset={() => {
            setIsDrawerOpen(false);
            setEditModeProduct(null);
            setPreservePendingEdit(false);
          }}
        >
          <ProductFormModal
            isOpen={isDrawerOpen}
            onClose={() => {
              setIsDrawerOpen(false);
              setEditModeProduct(null);
              setPreservePendingEdit(false);
            }}
            editModeProduct={editModeProduct}
            preservePendingStatus={preservePendingEdit}
            isStaff={isStaff}
            isSuperAdmin={isSuperAdmin}
            user={user}
            rolePermissions={rolePermissions}
            products={effectiveProducts}
            categories={categories}
            brands={brands}
            productColors={productColors}
            productModels={productModels}
            subBrands={subBrands}
            globalBrandFilter={globalBrandFilter}
            companySettings={companySettings}
            onColorAdded={(createdColor) => onColorMutated?.(createdColor, 'upsert')}
            onModelAdded={(createdModel) => onModelMutated?.(createdModel, 'upsert')}
            onOpenAttributeManagement={!isStaff ? () => handleSelectSubTab('attributes') : undefined}
            onSaved={({ message, product }) => {
              if (product) {
                applyLocalProductMutation(product, 'upsert');
              }
              setFormSuccess(message);
              setTimeout(() => setFormSuccess(''), 3500);
            }}
            onViewExistingProduct={(productId) => {
              void handleViewExistingProduct(productId);
            }}
          />
        </ErrorBoundary>
      )}

      {/* FULL-SCREEN PENDING PRODUCT REVIEW MODAL & IMAGE LIGHTBOX */}
      <PendingProductReviewModal
        product={reviewProduct}
        isOpen={Boolean(reviewProduct)}
        isStaff={isStaff}
        user={user}
        rolePermissions={rolePermissions}
        canApprove={isSuperAdmin}
        canEdit={Boolean(
          reviewProduct &&
            (isSuperAdmin ||
              (reviewProduct.status === 'pending_review' &&
                ((reviewProduct.submittedBy?.uid &&
                  reviewProduct.submittedBy.uid === user?.id) ||
                  (reviewProduct.createdById &&
                    reviewProduct.createdById === user?.id))))
        )}
        actionLoading={Boolean(
          reviewProduct && pendingActionLoadingId === reviewProduct.id
        )}
        subBrands={subBrands}
        companySettings={companySettings}
        onClose={() => setReviewProductId(null)}
        onEdit={(prod) => openEditDrawer(prod, true)}
        onRequestApprove={(prod) => handleRequestApproveProduct(prod)}
        onConfirmReject={handleConfirmRejectProduct}
      />

      {/* ADMIN "SET VARIANT PRICES" QUICK MODAL */}
      {priceEditorProduct && isAdminOrOwner && (
        <SafeModalPortal
          isOpen={Boolean(priceEditorProduct && isAdminOrOwner)}
          onClose={() => { if (!priceEditorSaving) setPriceEditorProduct(null); }}
          disableClose={priceEditorSaving}
        >
          <div
            data-confirm-dialog="true"
            role="dialog"
            aria-modal="true"
            aria-label="Set Variant Prices"
            className="fixed inset-0 z-[85] flex items-center justify-center p-4 bg-[var(--color-overlay)] backdrop-blur-xs"
            onClick={() => !priceEditorSaving && setPriceEditorProduct(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] rounded-2xl max-w-4xl w-full max-h-[88vh] flex flex-col shadow-2xl overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-[var(--color-border-primary)] flex items-center justify-between">
                <div>
                  <h3 className="text-base font-black text-[var(--color-text-primary)]">
                    Set Variant Prices — {priceEditorProduct.name}
                  </h3>
                  <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                    SKU: {priceEditorProduct.sku} • Base Sell: ৳{Number(priceEditorProduct.sellingPrice || 0).toLocaleString()}
                    {canViewCost && ` • Base Cost: ৳${Number(priceEditorProduct.costPrice || 0).toLocaleString()}`}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={priceEditorSaving}
                  onClick={() => setPriceEditorProduct(null)}
                  className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="p-5 overflow-y-auto space-y-3">
                {priceEditorError && (
                  <div className="p-3 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] text-xs font-semibold">
                    {priceEditorError}
                  </div>
                )}

                <div className="overflow-x-auto border border-[var(--color-border-primary)] rounded-xl">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-[var(--color-surface-muted)] border-b border-[var(--color-border-primary)] text-[10px] font-mono uppercase tracking-wider text-[var(--color-text-muted)]">
                        <th className="py-2.5 px-3">Variant</th>
                        <th className="py-2.5 px-3">Follow Base</th>
                        {canViewCost && <th className="py-2.5 px-3">Purchase (৳)</th>}
                        <th className="py-2.5 px-3">Selling (৳)</th>
                        {canViewCost && <th className="py-2.5 px-3 text-right">Margin</th>}
                        <th className="py-2.5 px-3 text-right">Threshold</th>
                        <th className="py-2.5 px-3 text-right">Stock</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border-subtle)]">
                      {priceEditorVariants.map((v, idx) => {
                        const followBase = v.sameAsProductPrice !== false;
                        const effSell = followBase
                          ? Number(priceEditorProduct.sellingPrice) || 0
                          : Number(v.sellingPrice) || 0;
                        const effCost = followBase
                          ? Number(priceEditorProduct.costPrice) || 0
                          : Number(v.costPrice) || 0;
                        const { profit, marginPercent: marginPct, isLoss: isBelowCost } = computeVariantProfitMargin(effSell, effCost);
                        return (
                          <tr key={v.id || idx} className={!isVariantActive(v) ? 'opacity-55' : ''}>
                            <td className="py-2.5 px-3">
                              <div className="font-bold text-[var(--color-text-primary)]">{formatVariantLabel(v)}</div>
                              <div className="text-[10px] font-mono text-[var(--color-text-muted)]">{v.variantSku || resolveVariantSkuFallback(priceEditorProduct.sku, idx)}</div>
                            </td>
                            <td className="py-2.5 px-3">
                              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={followBase}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    setPriceEditorVariants((prev) =>
                                      prev.map((item, i) =>
                                        i === idx
                                          ? {
                                              ...item,
                                              sameAsProductPrice: checked,
                                              sellingPrice: checked
                                                ? Number(priceEditorProduct.sellingPrice) || 0
                                                : item.sellingPrice,
                                              costPrice: checked
                                                ? Number(priceEditorProduct.costPrice) || 0
                                                : item.costPrice,
                                            }
                                          : item
                                      )
                                    );
                                  }}
                                />
                                <span className="text-[11px] font-semibold text-[var(--color-text-secondary)]">Same as base</span>
                              </label>
                            </td>
                            {canViewCost && (
                              <td className="py-2.5 px-3">
                                <input
                                  type="number"
                                  min="0"
                                  disabled={followBase}
                                  value={effCost}
                                  onChange={(e) => {
                                    const val = Math.max(0, Number(e.target.value) || 0);
                                    setPriceEditorVariants((prev) =>
                                      prev.map((item, i) =>
                                        i === idx ? { ...item, sameAsProductPrice: false, costPrice: val } : item
                                      )
                                    );
                                  }}
                                  className="w-24 bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] rounded-lg px-2 py-1 font-mono font-bold disabled:opacity-50"
                                />
                              </td>
                            )}
                            <td className="py-2.5 px-3">
                              <input
                                type="number"
                                min="0"
                                disabled={followBase}
                                value={effSell}
                                onChange={(e) => {
                                  const val = Math.max(0, Number(e.target.value) || 0);
                                  setPriceEditorVariants((prev) =>
                                    prev.map((item, i) =>
                                      i === idx ? { ...item, sameAsProductPrice: false, sellingPrice: val } : item
                                    )
                                  );
                                }}
                                className="w-24 bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] rounded-lg px-2 py-1 font-mono font-bold disabled:opacity-50"
                              />
                            </td>
                            {canViewCost && (
                              <td className={`py-2.5 px-3 text-right font-mono font-bold ${isBelowCost ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-success-text)]'}`}>
                                ৳{profit.toLocaleString()} ({marginPct}%)
                              </td>
                            )}
                            <td className="py-2.5 px-3 text-right">
                              <input
                                type="number"
                                min="0"
                                value={v.reorderThreshold ?? priceEditorProduct.reorderThreshold ?? 5}
                                onChange={(e) => {
                                  const val = Math.max(0, Number(e.target.value) || 0);
                                  setPriceEditorVariants((prev) =>
                                    prev.map((item, i) => (i === idx ? { ...item, reorderThreshold: val } : item))
                                  );
                                }}
                                className="w-16 bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] rounded-lg px-2 py-1 font-mono text-right"
                              />
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-bold text-[var(--color-text-primary)]">
                              {Number(v.stock) || 0} pcs
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="px-5 py-3.5 border-t border-[var(--color-border-primary)] flex items-center justify-end gap-2 bg-[var(--color-surface-muted)]">
                <button
                  type="button"
                  disabled={priceEditorSaving}
                  onClick={() => setPriceEditorProduct(null)}
                  className="px-4 py-2 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={priceEditorSaving}
                  onClick={handleSaveVariantPrices}
                  className="px-5 py-2 rounded-xl bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 sm-btn-press"
                >
                  {priceEditorSaving && <Loader2 size={13} className="animate-spin" />}
                  <span>Save Variant Prices</span>
                </button>
              </div>
            </div>
          </div>
        </SafeModalPortal>
      )}

      {/* PENDING QUEUE QUICK REJECTION DIALOG (When rejecting directly from Queue Table) */}
      {rejectModalProduct && (
        <SafeModalPortal
          isOpen={Boolean(rejectModalProduct)}
          onClose={() => { if (!submittingReject) setRejectModalProduct(null); }}
          disableClose={submittingReject}
        >
          <div
            data-confirm-dialog="true"
            role="dialog"
            aria-modal="true"
            aria-label="Reject Pending Product"
            className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-[var(--color-overlay)] backdrop-blur-xs"
            onClick={() => !submittingReject && setRejectModalProduct(null)}
          >
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const trimmed = rejectModalReason.trim();
                if (!trimmed) {
                  setRejectModalError('Please enter a rejection reason.');
                  return;
                }
                setRejectModalError('');
                setSubmittingReject(true);
                try {
                  await handleConfirmRejectProduct(rejectModalProduct, trimmed);
                  setRejectModalProduct(null);
                  setRejectModalReason('');
                } catch (err: any) {
                  setRejectModalError(err?.message || 'Failed to reject product.');
                } finally {
                  setSubmittingReject(false);
                }
              }}
              onClick={(e) => e.stopPropagation()}
              className="bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] rounded-2xl p-6 max-w-md w-full space-y-4 shadow-2xl"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-black text-[var(--color-text-primary)]">
                    Reject Pending Product
                  </h3>
                  <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                    Rejecting &ldquo;{rejectModalProduct.name}&rdquo; — reason will be sent to{' '}
                    {rejectModalProduct.submittedBy?.name ||
                      rejectModalProduct.createdBy ||
                      'the submitter'}
                    .
                  </p>
                </div>
                <button
                  type="button"
                  disabled={submittingReject}
                  onClick={() => setRejectModalProduct(null)}
                  className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-secondary)] mb-1.5">
                  Rejection Reason <span className="text-rose-500">*</span>
                </label>
                <textarea
                  rows={3}
                  autoFocus
                  required
                  value={rejectModalReason}
                  onChange={(e) => {
                    setRejectModalReason(e.target.value);
                    if (rejectModalError) setRejectModalError('');
                  }}
                  placeholder="e.g. Incorrect price, incomplete variants, or low-quality product image..."
                  className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] rounded-xl p-3 text-sm text-[var(--color-text-primary)] focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-500"
                />
                {rejectModalError && (
                  <p className="text-xs font-semibold text-[var(--color-danger-text)] mt-1">
                    {rejectModalError}
                  </p>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={submittingReject}
                  onClick={() => setRejectModalProduct(null)}
                  className="px-4 py-2 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingReject || !rejectModalReason.trim()}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {submittingReject && <Loader2 size={13} className="animate-spin" />}
                  <span>Confirm Rejection</span>
                </button>
              </div>
            </form>
          </div>
        </SafeModalPortal>
      )}

      {/* BULK CSV IMPORT MODAL */}
      {isCsvModalOpen && (
        <SafeModalPortal
          isOpen={isCsvModalOpen}
          onClose={() => setIsCsvModalOpen(false)}
          fallbackTitle="CSV ইম্পোর্ট মডাল দেখানো যায়নি"
        >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Bulk Product CSV Upload"
          className="fixed inset-0 z-[95] overflow-y-auto flex items-center justify-center p-4 bg-[var(--color-overlay)] backdrop-blur-sm"
          onClick={() => setIsCsvModalOpen(false)}
        >
          <div
            className="sm-modal-enter sm-glass-card text-[var(--color-text-primary)] rounded-2xl max-w-md w-full border border-[var(--glass-border)] shadow-2xl p-6 relative"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setIsCsvModalOpen(false)}
              aria-label="Close"
              className="absolute top-4 right-4 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
            >
              <X size={18} />
            </button>

            <h3 className="text-base font-bold text-[var(--color-text-primary)] flex items-center gap-2">
              <FileSpreadsheet className="text-[var(--color-success-text)]" />
              Bulk Product CSV Upload
            </h3>

            <p className="text-sm text-[var(--color-text-muted)] mt-2 leading-relaxed">
              Import a CSV dataset containing inventory records. Required base headers (plus optional variant columns <span className="font-mono text-xs text-[var(--color-text-secondary)]">Color, Model, VariantNote, VariantSKU, VariantCostPrice, VariantSellingPrice, VariantStock, VariantReorderThreshold</span>):
            </p>
            <div className="mt-2 bg-[var(--color-surface-muted)] text-gold-500 p-3 rounded-xl font-mono text-xs select-all overflow-x-auto border border-[var(--color-border-primary)]">
              Name, SKU, Category, Brand, SubBrand, CostPrice, SellingPrice, ReorderThreshold
            </div>

            {csvError && (
              <div className="mt-4 bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] p-3 rounded-xl text-sm flex items-start gap-2">
                <AlertCircle size={16} className="text-red-500 flex-shrink-0" />
                <p>{csvError}</p>
              </div>
            )}

            {csvSuccess && (
              <div className="mt-4 bg-[var(--color-success-bg)] border border-[var(--color-success-border)] text-[var(--color-success-text)] p-3 rounded-xl text-sm flex items-start gap-2">
                <p className="font-bold">{csvSuccess}</p>
              </div>
            )}

            <div className="mt-6 flex flex-col items-center justify-center border-2 border-dashed border-[var(--color-border-primary)] rounded-2xl p-6 hover:border-emerald-500 transition-colors cursor-pointer" onClick={() => fileInputRef.current?.click()}>
              <Upload size={32} className="text-[var(--color-text-muted)] mb-2" />
              <p className="text-sm font-bold text-[var(--color-text-primary)]">Click to upload CSV spreadsheet</p>
              <p className="text-sm text-[var(--color-text-muted)] mt-1">Only .csv extensions supported</p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv"
                className="hidden"
                onChange={handleCsvImport}
              />
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <button
                onClick={() => setIsCsvModalOpen(false)}
                className="py-2 px-4 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] font-bold text-sm rounded-xl transition-all cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
        </SafeModalPortal>
      )}

      {confirmDialog?.isOpen && (
        <SafeModalPortal
          isOpen={confirmDialog.isOpen}
          onClose={() => setConfirmDialog(null)}
        >
          <div
            data-confirm-dialog="true"
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-[var(--color-overlay)] backdrop-blur-xs"
            onClick={() => setConfirmDialog(null)}
          >
            <div
              className="sm-modal-enter sm-glass-card rounded-2xl border border-[var(--glass-border)] p-6 max-w-sm w-full space-y-4 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="space-y-1.5">
                <h3 className="text-sm font-black text-[var(--color-text-primary)] font-sans">{confirmDialog.title}</h3>
                <p className="text-sm text-[var(--color-text-muted)] leading-relaxed font-sans">{confirmDialog.message}</p>
              </div>
              <div className="flex gap-2.5 justify-end">
                <button
                  type="button"
                  onClick={() => setConfirmDialog(null)}
                  className="px-4 py-2 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-subtle)] text-[var(--color-text-secondary)] rounded-xl text-sm font-bold transition-all cursor-pointer sm-btn-press"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    confirmDialog.onConfirm();
                  }}
                  className="px-4 py-2 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg rounded-xl text-sm font-bold transition-all shadow-md shadow-gold-500/20 cursor-pointer sm-btn-press"
                >
                  Confirm
                </button>
              </div>
            </div>
          </div>
        </SafeModalPortal>
      )}

      {/* Sky Inventory Product-Only Sync Integration Modal */}
      <ResellerSyncModal
        isOpen={isResellerSyncModalOpen}
        onClose={() => setIsResellerSyncModalOpen(false)}
        products={effectiveProducts}
      />

      {/* Super Admin Rebuild Viewer Staff Catalog Mirror Modal */}
      <RebuildStaffCatalogModal
        isOpen={isRebuildCatalogModalOpen}
        onClose={() => setIsRebuildCatalogModalOpen(false)}
        isSuperAdmin={isSuperAdmin}
      />

    </div>
  );
}
