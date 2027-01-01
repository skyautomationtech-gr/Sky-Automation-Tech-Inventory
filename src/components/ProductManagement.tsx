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
  Package,
  SlidersHorizontal,
  ChevronLeft,
} from 'lucide-react';
import { exportProductsToCSV, exportBrandsToCSV, exportCategoriesToCSV, exportProductsToExcel } from '../utils/excelExport';
import { ResellerSyncModal } from './ResellerSyncModal';
import { RebuildStaffCatalogModal } from './RebuildStaffCatalogModal';
import ProductFormModal from './ProductFormModal';
import { STAFF_CATALOG_WARNING_EVENT } from '../utils/staffCatalog';
import PendingProductReviewModal from './PendingProductReviewModal';
import PendingApprovalsPanel from './PendingApprovalsPanel';
import DeletionRequestsPanel from './DeletionRequestsPanel';
import ArchiveProductsPanel from './ArchiveProductsPanel';
import OutOfStockPanel from './OutOfStockPanel';
import AttributesPanel from './AttributesPanel';
import BrandsPanel from './BrandsPanel';
import CategoriesPanel from './CategoriesPanel';
import { getAttributePermissions } from '../utils/productAttributes';
import { getBrandPermissions, type BrandWritePayload } from '../utils/brandsManagement';
import { getCategoryPermissions } from '../utils/categoriesManagement';
import { canPerformRestock } from '../utils/outOfStock';
import {
  buildApproveProductPayload,
  buildRejectProductPayload,
} from '../utils/pendingApprovals';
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
import { getImageUrl } from '../utils/imgUrl';
import ProductImage from './ProductImage';
import { ProductOverviewGallery } from './ProductGalleryModal';
import ProductsCatalogFeed from './ProductsCatalogFeed';
import { FinResponsiveSheet } from './Finance/FinResponsiveSheet';
import { Button } from '../design-system';
import {
  ProductImagePreset,
  getVariantImageUrl,
  readStoredProductsViewMode,
  writeStoredProductsViewMode,
} from '../utils/productImageHelpers';
import {
  CATALOG_SORT_OPTIONS,
  computeCatalogSummary,
  computeQuickStockCounts,
  formatBDTPlain,
  getActiveCatalogFilterChips,
  getCatalogSortLabel,
  type ActiveCatalogFilterChipKey,
  type CatalogStockFilter,
} from '../utils/productsCatalogUi';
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
  executeStockOperationTransaction,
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
  preset = 'thumb',
  className = 'w-full h-full object-cover',
  fallbackClassName = 'w-full h-full bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-muted)]',
  wrapperClassName = 'relative w-14 h-14 rounded-xl overflow-hidden shrink-0 border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)]',
  showCountBadge = false,
  enableHoverPreview = false,
}: {
  product: Partial<Product>;
  alt?: string;
  preset?: ProductImagePreset;
  className?: string;
  fallbackClassName?: string;
  wrapperClassName?: string;
  showCountBadge?: boolean;
  enableHoverPreview?: boolean;
}) {
  return (
    <ProductImage
      product={product}
      alt={alt}
      preset={preset}
      wrapperClassName={wrapperClassName}
      imgClassName={className}
      fallbackClassName={fallbackClassName}
      showCountBadge={showCountBadge}
      enableHoverPreview={enableHoverPreview}
    />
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
            referrerPolicy="no-referrer"
            onError={(e) => {
              e.currentTarget.style.display = 'none';
            }}
            className="w-3.5 h-3.5 object-contain rounded-xs"
          />
        )}
        <span>{badge.shortLabel}</span>
      </span>
    );
  };

  // Sub tabs
  const [activeSubTab, setActiveSubTab] = useState<ProductSubTab>(initialSubTab || 'catalog');
  const [viewMode, setViewMode] = useState<'table' | 'grid'>(() => readStoredProductsViewMode());

  const handleChangeViewMode = (mode: 'table' | 'grid') => {
    setViewMode(mode);
    writeStoredProductsViewMode(mode);
  };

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
  const [pendingVisibleOrderIds, setPendingVisibleOrderIds] = useState<string[]>([]);
  const [pendingExternalAction, setPendingExternalAction] = useState<{
    type: 'approve' | 'reject';
    product: Product;
    nonce: number;
  } | null>(null);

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

  // More Actions Dropdown (Groups Export, Import, Sky Sync, Rebuild)
  const [isExportDropdownOpen, setIsExportDropdownOpen] = useState(false);
  const exportDropdownRef = useRef<HTMLDivElement>(null);

  // Transactions-style UI states (purely client-side, zero Firestore reads)
  const [expandedProductId, setExpandedProductId] = useState<string | null>(null);
  const [isFilterPopoverOpen, setIsFilterPopoverOpen] = useState(false);
  const filterPopoverRef = useRef<HTMLDivElement>(null);
  const [isSortDropdownOpen, setIsSortDropdownOpen] = useState(false);
  const sortDropdownRef = useRef<HTMLDivElement>(null);
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);

  useEffect(() => {
    if (!isExportDropdownOpen && !isFilterPopoverOpen && !isSortDropdownOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (isExportDropdownOpen && exportDropdownRef.current && !exportDropdownRef.current.contains(target)) {
        setIsExportDropdownOpen(false);
      }
      if (isFilterPopoverOpen && filterPopoverRef.current && !filterPopoverRef.current.contains(target)) {
        setIsFilterPopoverOpen(false);
      }
      if (isSortDropdownOpen && sortDropdownRef.current && !sortDropdownRef.current.contains(target)) {
        setIsSortDropdownOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsExportDropdownOpen(false);
        setIsFilterPopoverOpen(false);
        setIsSortDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isExportDropdownOpen, isFilterPopoverOpen, isSortDropdownOpen]);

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

  // Raw single approve helper — preserves exact Firestore write payload & notification,
  // rethrowing errors so sequential bulk actions can handle partial failures safely.
  const approvePendingProductRaw = async (product: Product) => {
    if (!isSuperAdmin) return;
    const nowTs = Date.now();
    const payload = buildApproveProductPayload(product, user, nowTs);
    await updateProduct(product.id, payload);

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
        ...payload,
      });
    applyLocalProductMutation(approvedProd, 'upsert');
    if (reviewProductId === product.id) {
      setReviewProductId(null);
    }
  };

  // Pending Queue Approval & Rejection Logic (preserves Super Admin only approval rules)
  const executeApproveProduct = async (product: Product) => {
    if (!isSuperAdmin) return;
    setPendingActionLoadingId(product.id);
    setFormError('');
    setFormSuccess('');
    try {
      await approvePendingProductRaw(product);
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

  // Raw single reject helper — preserves exact Firestore write payload & required reason
  const rejectPendingProductRaw = async (product: Product, reason: string) => {
    if (!isSuperAdmin) return;
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      throw new Error('Rejection reason is required.');
    }
    const nowTs = Date.now();
    const payload = buildRejectProductPayload(product, user, trimmedReason, nowTs);
    await updateProduct(product.id, payload);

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
        ...payload,
      });
    applyLocalProductMutation(rejectedProd, 'upsert');
    if (reviewProductId === product.id) {
      setReviewProductId(null);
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
    setPendingActionLoadingId(product.id);
    setFormError('');
    setFormSuccess('');
    try {
      await rejectPendingProductRaw(product, reason);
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

  // Pure in-memory summary & filter chip derivations (zero new Firestore reads)
  const catalogSummary = useMemo(
    () => computeCatalogSummary(filteredProducts),
    [filteredProducts]
  );

  const quickStockSource = products.length > 0 ? products : pageProducts;
  const quickStockCounts = useMemo(
    () => computeQuickStockCounts(quickStockSource),
    [quickStockSource]
  );
  const quickAllCountSuffix = products.length === 0 && hasMorePage ? '+' : '';

  const activeFilterChips = useMemo(
    () =>
      getActiveCatalogFilterChips({
        search,
        filterCategory,
        filterBrand,
        filterSubBrand,
        filterStockStatus,
        subBrands,
        companySettings,
      }),
    [search, filterCategory, filterBrand, filterSubBrand, filterStockStatus, subBrands, companySettings]
  );
  const hasActiveCatalogFilters = activeFilterChips.length > 0;
  const advancedFilterCount =
    (filterCategory ? 1 : 0) + (filterBrand ? 1 : 0) + (filterSubBrand ? 1 : 0);

  const clearAllCatalogFilters = () => {
    setSearch('');
    setFilterCategory('');
    setFilterBrand('');
    setFilterSubBrand('');
    setFilterStockStatus('all');
  };

  const removeSingleFilterChip = (key: ActiveCatalogFilterChipKey) => {
    if (key === 'search') setSearch('');
    else if (key === 'category') setFilterCategory('');
    else if (key === 'brand') setFilterBrand('');
    else if (key === 'subBrand') setFilterSubBrand('');
    else if (key === 'stockStatus') setFilterStockStatus('all');
  };

  const reviewProduct = reviewProductId
    ? effectiveProducts.find((p) => p.id === reviewProductId) || null
    : null;

  return (
    <div className="space-y-4">


      {activeSubTab === 'catalog' && (
        <header className="sm-glass-card sm-page-enter rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 relative z-30">
          {/* Left: Gold Icon Badge + Title */}
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl fin-badge-gold flex items-center justify-center shadow-xs shrink-0">
              <Package size={17} />
            </div>
            <h1 className="text-[16px] sm:text-[18px] font-bold tracking-tight text-[var(--color-text-primary)] truncate whitespace-nowrap">
              Products & Stock
            </h1>
          </div>

          {/* Right: Refresh, Table/Grid Toggle, "আরও ▾" Menu, "+ Add Product" (equal 38px height, wraps cleanly on phone) */}
          <div className="flex flex-wrap items-center gap-2">
          {/* Primary Control 1: Table / Grid Toggle (Persisted in localStorage) */}
          <div
            role="group"
            aria-label="ভিউ মোড পরিবর্তন"
            className="inline-flex items-center bg-[var(--color-surface-muted)] p-1 rounded-xl border border-[var(--color-border-primary)] h-[38px] shrink-0"
          >
            <button
              type="button"
              onClick={() => handleChangeViewMode('table')}
              aria-pressed={viewMode === 'table'}
              className={`h-[28px] px-3 text-xs font-bold rounded-lg transition-all cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                viewMode === 'table'
                  ? 'bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-xs'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
              }`}
              title="Table View"
            >
              <FileSpreadsheet size={13} />
              <span>Table</span>
            </button>
            <button
              type="button"
              onClick={() => handleChangeViewMode('grid')}
              aria-pressed={viewMode === 'grid'}
              className={`h-[28px] px-3 text-xs font-bold rounded-lg transition-all cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                viewMode === 'grid'
                  ? 'bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-xs'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
              }`}
              title="Grid View"
            >
              <Grid size={13} />
              <span>Grid</span>
            </button>
          </div>

          {/* Secondary Actions Grouped inside "আরও ▾" Dropdown */}
          <div className="relative shrink-0" ref={exportDropdownRef}>
            <button
              type="button"
              onClick={() => setIsExportDropdownOpen((prev) => !prev)}
              aria-haspopup="menu"
              aria-expanded={isExportDropdownOpen}
              className="h-[38px] px-3.5 bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-xs font-bold text-[var(--color-text-primary)] rounded-xl cursor-pointer transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 shadow-2xs"
              title="এক্সপোর্ট, ইম্পোর্ট ও সিঙ্ক অপশন"
            >
              <span>আরও</span>
              <ChevronDown
                size={14}
                className={`text-[var(--color-text-muted)] transition-transform duration-150 motion-reduce:transition-none ${
                  isExportDropdownOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {isExportDropdownOpen && (
              <div
                role="menu"
                className="sm-dropdown-enter absolute right-0 mt-1.5 w-72 max-w-[calc(100vw-2rem)] sm-glass-card rounded-2xl shadow-xl border border-[var(--glass-border)] py-1.5 z-40 overflow-hidden"
              >
                <div className="px-3.5 py-1.5 border-b border-[var(--color-border-subtle)] text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]">
                  Bulk CSV Export
                </div>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsExportDropdownOpen(false);
                    exportProductsToCSV(
                      filteredProducts,
                      `products-filtered-${filteredProducts.length}-${getDhakaIsoDate()}.csv`,
                      { includeCost: canViewCost }
                    );
                  }}
                  className="w-full px-3.5 py-2.5 text-left hover:bg-[var(--color-surface-muted)] flex items-start gap-2.5 cursor-pointer transition-colors"
                >
                  <Download size={14} className="text-[var(--color-success-text)] mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[var(--color-text-primary)] truncate">
                        Export Filtered ({filteredProducts.length})
                      </span>
                      <span className="text-[10px] font-mono text-[var(--color-success-text)] font-bold shrink-0">.CSV</span>
                    </div>
                    <p className="text-[11px] text-[var(--color-text-muted)] leading-snug mt-0.5">
                      বর্তমান ফিল্টার করা পণ্যগুলো CSV-তে ডাউনলোড
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  disabled={exportingAllCatalog}
                  onClick={async () => {
                    setIsExportDropdownOpen(false);
                    setExportingAllCatalog(true);
                    try {
                      const catalogSource =
                        products.length > 0
                          ? products
                          : await getProducts(false);
                      const activeProds = catalogSource.filter((p) => !p.archived);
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
                  className="w-full px-3.5 py-2.5 text-left hover:bg-[var(--color-surface-muted)] flex items-start gap-2.5 cursor-pointer transition-colors disabled:opacity-50"
                >
                  <Download size={14} className="text-[var(--color-success-text)] mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[var(--color-text-primary)] truncate">
                        {exportingAllCatalog
                          ? 'Exporting Catalog...'
                          : products.length > 0
                            ? `Export All Catalog (${products.filter((p) => !p.archived).length})`
                            : 'Export All Catalog'}
                      </span>
                      <span className="text-[10px] font-mono text-[var(--color-success-text)] font-bold shrink-0">.CSV</span>
                    </div>
                    <p className="text-[11px] text-[var(--color-text-muted)] leading-snug mt-0.5">
                      সব সক্রিয় পণ্যের সম্পূর্ণ তালিকা CSV আকারে
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsExportDropdownOpen(false);
                    exportProductsToExcel(filteredProducts, { includeCost: canViewCost });
                  }}
                  className="w-full px-3.5 py-2.5 text-left hover:bg-[var(--color-surface-muted)] flex items-start gap-2.5 cursor-pointer transition-colors"
                >
                  <FileSpreadsheet size={14} className="text-[var(--color-success-text)] mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[var(--color-text-primary)] truncate">
                        Export to Excel Workbook
                      </span>
                      <span className="text-[10px] font-mono text-[var(--color-success-text)] font-bold shrink-0">.XLSX</span>
                    </div>
                    <p className="text-[11px] text-[var(--color-text-muted)] leading-snug mt-0.5">
                      ফিল্টার করা পণ্য Excel ফাইলে রপ্তানি
                    </p>
                  </div>
                </button>

                <div className="my-1 border-t border-[var(--color-border-subtle)]" />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsExportDropdownOpen(false);
                    setIsCsvModalOpen(true);
                  }}
                  className="w-full px-3.5 py-2.5 text-left hover:bg-[var(--color-surface-muted)] flex items-start gap-2.5 cursor-pointer transition-colors"
                >
                  <Upload size={14} className="text-[var(--color-text-secondary)] mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <span className="text-xs font-bold text-[var(--color-text-primary)] block">
                      Bulk CSV Import
                    </span>
                    <p className="text-[11px] text-[var(--color-text-muted)] leading-snug mt-0.5">
                      CSV স্প্রেডশিট থেকে একসাথে পণ্য আপলোড
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsExportDropdownOpen(false);
                    setIsResellerSyncModalOpen(true);
                  }}
                  className="w-full px-3.5 py-2.5 text-left hover:bg-[var(--color-surface-muted)] flex items-start gap-2.5 cursor-pointer transition-colors"
                >
                  <RefreshCw size={14} className="text-[var(--color-info-text)] mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <span className="text-xs font-bold text-[var(--color-text-primary)] block">
                      Sky Inventory Sync
                    </span>
                    <p className="text-[11px] text-[var(--color-text-muted)] leading-snug mt-0.5">
                      রিসেলার ক্যাটালগে শুধু পণ্যের তথ্য সিঙ্ক করুন
                    </p>
                  </div>
                </button>

                {isSuperAdmin && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsExportDropdownOpen(false);
                      setIsRebuildCatalogModalOpen(true);
                    }}
                    className="w-full px-3.5 py-2.5 text-left hover:bg-[#d4af37]/12 flex items-start gap-2.5 cursor-pointer transition-colors border-t border-[var(--color-border-subtle)]"
                  >
                    <RefreshCw size={14} className="text-[#d4af37] mt-0.5 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <span className="text-xs font-bold text-[var(--color-text-primary)] block">
                        Rebuild staff catalog
                      </span>
                      <p className="text-[11px] text-[var(--color-text-muted)] leading-snug mt-0.5">
                        Viewer staff_catalog মিরর পুনরায় তৈরি (Super Admin)
                      </p>
                    </div>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Refresh Button (respects existing refreshQueueWithState cache/guard) */}
          <button
            type="button"
            onClick={() => void refreshQueueWithState()}
            disabled={pageLoading || pendingLoading}
            aria-label="পুনরায় লোড করুন"
            title="পুনরায় লোড করুন"
            className="sm-btn-press h-[38px] px-3 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-card-hover)] text-xs font-semibold text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-gold-500"
          >
            <RefreshCw
              size={14}
              className={pageLoading || pendingLoading ? 'animate-spin fin-text-gold' : ''}
            />
            <span className="hidden sm:inline">রিফ্রেশ</span>
          </button>

          {/* Primary Control 2: + Add Product (Gold) */}
          <button
            type="button"
            onClick={openAddDrawer}
            className="sm-btn-press h-[38px] px-4 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-bold text-xs rounded-xl cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors shadow-xs"
          >
            <Plus size={15} />
            <span>Add Product</span>
          </button>
          </div>
        </header>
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
          
          {/* Summary Strip (Transactions visual language: 4 tiles, or 6 when canViewCost) */}
          <section className="sm-glass-card sm-page-enter rounded-2xl p-3 sm:px-5 sm:py-3.5">
            <div
              className={`grid gap-3 sm:gap-5 ${
                canViewCost ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6' : 'grid-cols-2 lg:grid-cols-4'
              }`}
            >
              <div className="space-y-0.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
                  মোট পণ্য
                </div>
                {pageLoading && filteredProducts.length === 0 ? (
                  <div className="h-6 w-16 rounded-md sm-skeleton" />
                ) : (
                  <div className="text-[18px] sm:text-[20px] font-bold font-mono tabular-nums text-[var(--color-text-primary)]">
                    {catalogSummary.totalProducts.toLocaleString('en-US')}
                  </div>
                )}
                <div className="text-[11px] text-[var(--color-text-muted)]">
                  বর্তমান ফিল্টারে
                </div>
              </div>

              <div className="space-y-0.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
                  মোট স্টক-ইউনিট
                </div>
                {pageLoading && filteredProducts.length === 0 ? (
                  <div className="h-6 w-20 rounded-md sm-skeleton" />
                ) : (
                  <div className="text-[18px] sm:text-[20px] font-bold font-mono tabular-nums text-[var(--color-info-text)]">
                    {catalogSummary.totalUnits.toLocaleString('en-US')}
                  </div>
                )}
                <div className="text-[11px] text-[var(--color-text-muted)]">
                  সক্রিয় ভ্যারিয়েন্টে
                </div>
              </div>

              <div className="space-y-0.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
                  কম স্টক পণ্য
                </div>
                {pageLoading && filteredProducts.length === 0 ? (
                  <div className="h-6 w-14 rounded-md sm-skeleton" />
                ) : (
                  <div className="text-[18px] sm:text-[20px] font-bold font-mono tabular-nums text-[var(--color-warning-text)]">
                    {catalogSummary.lowStockCount.toLocaleString('en-US')}
                  </div>
                )}
                <div className="text-[11px] text-[var(--color-text-muted)]">
                  Reorder Alert
                </div>
              </div>

              <div className="space-y-0.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
                  স্টক-শেষ পণ্য
                </div>
                {pageLoading && filteredProducts.length === 0 ? (
                  <div className="h-6 w-14 rounded-md sm-skeleton" />
                ) : (
                  <div className="text-[18px] sm:text-[20px] font-bold font-mono tabular-nums text-[var(--color-danger-text)]">
                    {catalogSummary.outOfStockCount.toLocaleString('en-US')}
                  </div>
                )}
                <div className="text-[11px] text-[var(--color-text-muted)]">
                  উপলব্ধ ০ টি
                </div>
              </div>

              {canViewCost && (
                <>
                  <div className="space-y-0.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
                      স্টক-মূল্য (ক্রয়)
                    </div>
                    {pageLoading && filteredProducts.length === 0 ? (
                      <div className="h-6 w-24 rounded-md sm-skeleton" />
                    ) : (
                      <div className="text-[18px] sm:text-[20px] font-bold font-mono tabular-nums fin-text-gold">
                        {formatBDTPlain(catalogSummary.totalCostValue)}
                      </div>
                    )}
                    <div className="text-[11px] text-[var(--color-text-muted)]">
                      ক্রয়মূল্যে হিসাব
                    </div>
                  </div>

                  <div className="space-y-0.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
                      সম্ভাব্য বিক্রয়-মূল্য
                    </div>
                    {pageLoading && filteredProducts.length === 0 ? (
                      <div className="h-6 w-24 rounded-md sm-skeleton" />
                    ) : (
                      <div className="text-[18px] sm:text-[20px] font-bold font-mono tabular-nums text-[var(--color-success-text)]">
                        {formatBDTPlain(catalogSummary.totalSellingValue)}
                      </div>
                    )}
                    <div className="text-[11px] text-[var(--color-text-muted)]">
                      বিক্রয়মূল্যে হিসাব
                    </div>
                  </div>
                </>
              )}
            </div>
          </section>

          {/* Compact Single-Card Filter Bar (Transactions visual language) */}
          <section className="sm-glass-card sm-stagger-item rounded-2xl p-3 space-y-2.5 relative z-20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {/* Left: Segmented Quick Stock Chips + Search */}
              <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
                <div
                  role="tablist"
                  aria-label="স্টক ফিল্টার"
                  className="fin-tab-group inline-flex items-center gap-0.5 p-1 rounded-xl overflow-x-auto max-w-full no-scrollbar"
                >
                  {(
                    [
                      { id: 'all', label: `সব (${quickStockCounts.all}${quickAllCountSuffix})` },
                      { id: 'instock', label: 'স্টকে' },
                      { id: 'lowstock', label: 'কম স্টক' },
                      { id: 'out', label: 'স্টক-শেষ' },
                    ] as Array<{ id: CatalogStockFilter; label: string }>
                  ).map((chip) => (
                    <button
                      key={chip.id}
                      type="button"
                      role="tab"
                      aria-selected={filterStockStatus === chip.id}
                      onClick={() => setFilterStockStatus(chip.id)}
                      className={`sm-btn-press px-3 py-1.5 rounded-lg text-[12px] font-semibold whitespace-nowrap cursor-pointer tabular-nums ${
                        filterStockStatus === chip.id ? 'fin-tab-btn-active' : 'fin-tab-btn'
                      }`}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>

                {/* Desktop Search Input */}
                <div className="hidden md:flex relative min-w-[210px] max-w-[340px] flex-1">
                  <Search
                    size={14}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]"
                  />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="খুঁজুন (নাম, SKU, রঙ, মডেল, বারকোড...)"
                    className="w-full h-[36px] rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] pl-8 pr-7 text-[12.5px] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch('')}
                      aria-label="সার্চ মুছুন"
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              </div>

              {/* Right: Filter Dropdown/Sheet + Sort Dropdown + Reset */}
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                {/* Desktop Filter Popover */}
                <div className="hidden md:block relative" ref={filterPopoverRef}>
                  <button
                    type="button"
                    onClick={() => {
                      setIsFilterPopoverOpen((prev) => !prev);
                      setIsSortDropdownOpen(false);
                    }}
                    aria-haspopup="menu"
                    aria-expanded={isFilterPopoverOpen}
                    className={`sm-btn-press h-[36px] inline-flex items-center gap-1.5 px-3 rounded-xl text-[12px] font-semibold border whitespace-nowrap cursor-pointer ${
                      advancedFilterCount > 0
                        ? 'fin-badge-gold'
                        : 'bg-[var(--color-surface-card)] text-[var(--color-text-primary)] border-[var(--color-border-primary)] hover:bg-[var(--color-surface-card-hover)]'
                    }`}
                  >
                    <Filter size={13} className={advancedFilterCount > 0 ? '' : 'fin-text-gold'} />
                    <span>ফিল্টার</span>
                    {advancedFilterCount > 0 && (
                      <span className="px-1.5 py-0.2 rounded-md text-[10px] font-mono font-bold bg-gold-500 text-dark-bg tabular-nums">
                        {advancedFilterCount}
                      </span>
                    )}
                    <ChevronDown
                      size={13}
                      className={`text-[var(--color-text-muted)] transition-transform duration-150 motion-reduce:transition-none ${
                        isFilterPopoverOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {isFilterPopoverOpen && (
                    <div
                      role="menu"
                      className="sm-dropdown-enter absolute right-0 mt-1.5 w-72 sm-glass-card rounded-2xl shadow-2xl border border-[var(--glass-border)] p-3.5 space-y-3 z-40"
                    >
                      <div className="flex items-center justify-between pb-2 border-b border-[var(--color-border-subtle)]">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]">
                          ক্যাটেগরি, ব্র্যান্ড ও সাব-ব্র্যান্ড
                        </span>
                        {advancedFilterCount > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setFilterCategory('');
                              setFilterBrand('');
                              setFilterSubBrand('');
                            }}
                            className="text-[11px] font-semibold text-[var(--color-danger-text)] hover:underline cursor-pointer"
                          >
                            মুছুন
                          </button>
                        )}
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)]">
                          ক্যাটেগরি
                        </label>
                        <select
                          value={filterCategory}
                          onChange={(e) => setFilterCategory(e.target.value)}
                          className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-2 text-[12px] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 cursor-pointer"
                        >
                          <option value="">সব ক্যাটেগরি</option>
                          {categories.map((c) => (
                            <option key={c.id} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)]">
                          ব্র্যান্ড
                        </label>
                        <select
                          value={filterBrand}
                          onChange={(e) => setFilterBrand(e.target.value)}
                          className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-2 text-[12px] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 cursor-pointer"
                        >
                          <option value="">সব ব্র্যান্ড</option>
                          {brands.map((b) => (
                            <option key={b.id} value={b.name}>
                              {b.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)]">
                          সেলিং সাব-ব্র্যান্ড
                        </label>
                        <select
                          value={filterSubBrand}
                          onChange={(e) => setFilterSubBrand(e.target.value)}
                          className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-2 text-[12px] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 cursor-pointer"
                        >
                          <option value="">সব সাব-ব্র্যান্ড</option>
                          {allSellingSubBrands.map((sb) => (
                            <option key={sb.shortCode} value={sb.shortCode}>
                              {sb.name} ({sb.shortCode}){!sb.active ? ' — Inactive' : ''}
                            </option>
                          ))}
                          <option value="NEEDS_ASSIGNMENT">Needs Brand Assignment</option>
                          {!isStaff && <option value="LEGACY_SAT">Legacy (SAT)</option>}
                        </select>
                      </div>
                    </div>
                  )}
                </div>

                {/* Mobile Filter Sheet Trigger */}
                <button
                  type="button"
                  onClick={() => setMobileFilterOpen(true)}
                  className="md:hidden sm-btn-press h-[36px] inline-flex items-center gap-1.5 px-3 rounded-xl text-[12px] font-semibold bg-[var(--color-surface-card)] text-[var(--color-text-primary)] border border-[var(--color-border-primary)] cursor-pointer whitespace-nowrap"
                >
                  <SlidersHorizontal size={13} className="fin-text-gold" />
                  <span>ফিল্টার</span>
                  {advancedFilterCount > 0 && (
                    <span className="px-1.5 py-0.2 rounded-md text-[10px] font-mono font-bold bg-gold-500 text-dark-bg tabular-nums">
                      {advancedFilterCount}
                    </span>
                  )}
                </button>

                {/* Sort Dropdown ("সাজান ▾") */}
                <div className="relative" ref={sortDropdownRef}>
                  <button
                    type="button"
                    onClick={() => {
                      setIsSortDropdownOpen((prev) => !prev);
                      setIsFilterPopoverOpen(false);
                    }}
                    aria-haspopup="menu"
                    aria-expanded={isSortDropdownOpen}
                    className="sm-btn-press h-[36px] inline-flex items-center gap-1.5 px-3 rounded-xl text-[12px] font-semibold bg-[var(--color-surface-card)] text-[var(--color-text-primary)] border border-[var(--color-border-primary)] hover:bg-[var(--color-surface-card-hover)] whitespace-nowrap cursor-pointer"
                  >
                    <ArrowUpDown size={13} className="fin-text-gold" />
                    <span className="hidden sm:inline">{getCatalogSortLabel(sortBy, sortOrder)}</span>
                    <span className="sm:hidden">সাজান</span>
                    <ChevronDown
                      size={13}
                      className={`text-[var(--color-text-muted)] transition-transform duration-150 motion-reduce:transition-none ${
                        isSortDropdownOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {isSortDropdownOpen && (
                    <div
                      role="menu"
                      className="sm-dropdown-enter absolute right-0 mt-1.5 w-48 sm-glass-card rounded-2xl shadow-2xl border border-[var(--glass-border)] py-1.5 z-40"
                    >
                      <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] border-b border-[var(--color-border-subtle)] mb-1">
                        সাজান
                      </div>
                      {CATALOG_SORT_OPTIONS.map((opt) => {
                        const active = sortBy === opt.field && sortOrder === opt.order;
                        return (
                          <button
                            key={`${opt.field}_${opt.order}`}
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setSortBy(opt.field);
                              setSortOrder(opt.order);
                              setIsSortDropdownOpen(false);
                            }}
                            className={`w-full px-3 py-2 text-left text-[12px] flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                              active
                                ? 'bg-gold-500/15 text-[var(--color-text-primary)] font-bold'
                                : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-muted)] font-medium'
                            }`}
                          >
                            <span>{opt.label}</span>
                            {active && <Check size={13} className="fin-text-gold shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Reset Button */}
                {hasActiveCatalogFilters && (
                  <button
                    type="button"
                    onClick={clearAllCatalogFilters}
                    title="সব ফিল্টার মুছুন"
                    className="sm-btn-press h-[36px] inline-flex items-center gap-1 px-2.5 rounded-xl text-[12px] font-semibold text-[var(--color-danger-text)] bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] hover:opacity-90 whitespace-nowrap cursor-pointer"
                  >
                    <X size={13} />
                    <span>রিসেট</span>
                  </button>
                )}
              </div>
            </div>

            {/* Mobile Search Input */}
            <div className="md:hidden relative">
              <Search
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="নাম, SKU, রঙ, মডেল, বারকোড খুঁজুন..."
                className="w-full h-[38px] rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] pl-8 pr-8 text-[12.5px] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="সার্চ মুছুন"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded-md text-[var(--color-text-muted)] cursor-pointer"
                >
                  <X size={14} />
                </button>
              )}
            </div>

            {/* Removable Active Filter Chips */}
            {activeFilterChips.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]">
                {activeFilterChips.map((chip) => (
                  <button
                    key={chip.key}
                    type="button"
                    onClick={() => removeSingleFilterChip(chip.key)}
                    className={`sm-btn-press inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg border cursor-pointer ${
                      chip.isGold
                        ? 'fin-badge-gold'
                        : 'fin-surface-subtle text-[var(--color-text-primary)]'
                    }`}
                  >
                    <span>{chip.label}</span>
                    <X size={11} />
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Products Feed (Transactions-style Card Rows & Grid View) */}
          <div className="sm-page-enter">
            <ProductsCatalogFeed
              products={paginatedProducts}
              allFilteredCount={sortedProducts.length}
              viewMode={viewMode}
              loading={pageLoading}
              canViewCost={canViewCost}
              isAdminOrOwner={isAdminOrOwner}
              isStaff={isStaff}
              userRole={user?.role}
              hasActiveFilters={hasActiveCatalogFilters}
              onClearFilters={clearAllCatalogFilters}
              selectedProductId={selectedProduct?.id}
              selectedProductIds={selectedProductIds}
              onToggleSelectProduct={(id, checked) => {
                if (checked) {
                  setSelectedProductIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
                } else {
                  setSelectedProductIds((prev) => prev.filter((item) => item !== id));
                }
              }}
              onToggleSelectAllFiltered={(checked) => {
                if (checked) {
                  setSelectedProductIds(sortedProducts.map((p) => p.id));
                } else {
                  setSelectedProductIds([]);
                }
              }}
              expandedId={expandedProductId}
              onToggleExpand={(id) =>
                setExpandedProductId((prev) => (prev === id ? null : id))
              }
              onViewOverview={(p) => setSelectedProduct(p)}
              onEditProduct={(p) => openEditDrawer(p)}
              onArchiveProduct={(p) => handleArchiveProduct(p)}
              onDeleteProduct={(p) => handleDeleteClick(p)}
              onStartInlineEdit={handleStartInlineEdit}
              inlineEditProductId={inlineEditProductId}
              inlineStock={inlineStock}
              inlinePrice={inlinePrice}
              onChangeInlineStock={setInlineStock}
              onChangeInlinePrice={setInlinePrice}
              onSaveInlineEdit={handleSaveInlineEdit}
              onCancelInlineEdit={() => setInlineEditProductId(null)}
              renderSubBrandBadge={renderSubBrandBadge}
            />
          </div>

          {/* Separate Pagination Card (Transactions style, max 30/page preserved) */}
          <div className="sm-glass-card rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span className="text-[var(--color-text-muted)] tabular-nums">
              {pageLoading
                ? 'লোড হচ্ছে...'
                : sortedProducts.length > pageSize
                ? `পৃষ্ঠা ${safeCatalogPage}/${totalCatalogPages} · দেখানো হচ্ছে ${(safeCatalogPage - 1) * pageSize + 1}–${Math.min(safeCatalogPage * pageSize, sortedProducts.length)} (মোট ${sortedProducts.length} টি)`
                : `পৃষ্ঠা ${pageIndex + 1} · দেখানো হচ্ছে ${paginatedProducts.length} টি`}
              {pageError ? ` · ${pageError}` : ''}
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                variant="secondary"
                size="xs"
                className="sm-btn-press whitespace-nowrap"
                disabled={
                  pageLoading ||
                  (sortedProducts.length > pageSize ? safeCatalogPage <= 1 : pageIndex <= 0)
                }
                onClick={() => {
                  if (sortedProducts.length > pageSize) {
                    setCurrentPage((p) => Math.max(1, p - 1));
                  } else if (pageIndex > 0) {
                    void loadPagedTab(pageIndex - 1, cursorHistory[pageIndex - 1] ?? null);
                  }
                }}
                leftIcon={<ChevronLeft size={13} />}
              >
                আগের
              </Button>
              <Button
                variant="secondary"
                size="xs"
                className="sm-btn-press whitespace-nowrap"
                disabled={
                  pageLoading ||
                  (sortedProducts.length > pageSize
                    ? safeCatalogPage >= totalCatalogPages
                    : !hasMorePage)
                }
                onClick={() => {
                  if (sortedProducts.length > pageSize) {
                    setCurrentPage((p) => Math.min(totalCatalogPages, p + 1));
                  } else if (hasMorePage && nextCursor) {
                    void loadPagedTab(pageIndex + 1, nextCursor);
                  }
                }}
                rightIcon={<ChevronRight size={13} />}
              >
                পরের
              </Button>
            </div>
          </div>

          {/* Mobile Bottom Filter Sheet (uses SafeModalPortal via FinResponsiveSheet) */}
          <FinResponsiveSheet
            isOpen={mobileFilterOpen}
            onClose={() => setMobileFilterOpen(false)}
            title="পণ্য ফিল্টার"
            subtitle="ক্যাটেগরি, ব্র্যান্ড বা সাব-ব্র্যান্ড অনুযায়ী বাছাই করুন"
            mobileOnlyBottom
          >
            <div className="space-y-4 text-[13px]">
              <div>
                <label className="block text-[11px] font-medium text-[var(--color-text-muted)] mb-1">
                  ক্যাটেগরি
                </label>
                <select
                  value={filterCategory}
                  onChange={(e) => setFilterCategory(e.target.value)}
                  className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)]"
                >
                  <option value="">সব ক্যাটেগরি</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-[var(--color-text-muted)] mb-1">
                  ব্র্যান্ড
                </label>
                <select
                  value={filterBrand}
                  onChange={(e) => setFilterBrand(e.target.value)}
                  className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)]"
                >
                  <option value="">সব ব্র্যান্ড</option>
                  {brands.map((b) => (
                    <option key={b.id} value={b.name}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-[var(--color-text-muted)] mb-1">
                  সেলিং সাব-ব্র্যান্ড
                </label>
                <select
                  value={filterSubBrand}
                  onChange={(e) => setFilterSubBrand(e.target.value)}
                  className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)]"
                >
                  <option value="">সব সাব-ব্র্যান্ড</option>
                  {allSellingSubBrands.map((sb) => (
                    <option key={sb.shortCode} value={sb.shortCode}>
                      {sb.name} ({sb.shortCode}){!sb.active ? ' — Inactive' : ''}
                    </option>
                  ))}
                  <option value="NEEDS_ASSIGNMENT">Needs Brand Assignment</option>
                  {!isStaff && <option value="LEGACY_SAT">Legacy (SAT)</option>}
                </select>
              </div>

              <div className="pt-2 flex items-center justify-between gap-2 border-t border-[var(--color-border-subtle)]">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    clearAllCatalogFilters();
                    setMobileFilterOpen(false);
                  }}
                >
                  রিসেট
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => setMobileFilterOpen(false)}
                >
                  প্রয়োগ করুন
                </Button>
              </div>
            </div>
          </FinResponsiveSheet>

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
                  <div className="sticky top-0 z-20 bg-[var(--color-surface-card)]/95 backdrop-blur-md border-b border-[var(--color-border-primary)] px-4 sm:px-6 py-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                      <div className="min-w-0 flex-1 flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <span className="text-[10px] font-mono tracking-widest font-extrabold text-[var(--color-success-text)] bg-[var(--color-success-bg)] px-2.5 py-0.5 rounded-full uppercase inline-block">
                            {formatBrandBadgeMeta(liveSelectedProduct.subBrand, subBrands, companySettings).shortLabel} Product Overview
                          </span>
                          <h2
                            className="text-lg sm:text-2xl font-black text-[var(--color-text-primary)] mt-1.5 leading-snug break-words line-clamp-2"
                            title={safeView.name}
                          >
                            {safeView.name}
                          </h2>
                          <p className="text-xs font-mono text-[var(--color-text-muted)] mt-0.5">SKU: {safeView.sku}</p>
                        </div>

                        <button
                          type="button"
                          onClick={() => setSelectedProduct(null)}
                          className="sm:hidden p-2 bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] rounded-full transition-colors cursor-pointer flex items-center justify-center shrink-0"
                          title="Close Full Screen View"
                          aria-label="Close"
                        >
                          <X size={18} />
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {isAdminOrOwner && safeView.variants.length > 0 && (
                          <button
                            type="button"
                            onClick={(e) => handleOpenVariantPriceEditor(liveSelectedProduct, e)}
                            className="h-[36px] px-3.5 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg rounded-xl text-xs font-bold transition-all cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 shadow-xs"
                          >
                            <Coins size={14} /> <span>Set Variant Prices</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const prod = liveSelectedProduct;
                            setSelectedProduct(null);
                            openEditDrawer(prod);
                          }}
                          className="h-[36px] px-3.5 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg rounded-xl text-xs font-bold transition-all cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 shadow-xs"
                        >
                          <Edit3 size={14} /> <span>Edit Product</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedProduct(null)}
                          className="hidden sm:flex p-2 bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] rounded-full transition-colors cursor-pointer items-center justify-center shrink-0"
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
                    
                    {/* Left Column: Product Gallery + Barcode & Label Station */}
                    <div className="md:col-span-1 space-y-5">
                      <ProductOverviewGallery
                        product={liveSelectedProduct}
                        onAddPhoto={() => {
                          const prod = liveSelectedProduct;
                          setSelectedProduct(null);
                          openEditDrawer(prod);
                        }}
                      />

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
                            const variantImgUrl = getVariantImageUrl(v, liveSelectedProduct);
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
                                <div className="flex items-center gap-2.5 text-left mb-2">
                                  <ProductImage
                                    src={variantImgUrl}
                                    alt={sv.displayLabel}
                                    preset="thumb"
                                    wrapperClassName="relative w-9 h-9 rounded-lg overflow-hidden shrink-0 border border-[var(--color-border-primary)] bg-[var(--color-surface-card)]"
                                    showInitialsFallback={false}
                                  />
                                  <div className="min-w-0 flex-1">
                                    <p className="text-xs font-bold text-[var(--color-text-primary)] truncate" title={sv.displayLabel}>{sv.displayLabel}</p>
                                    <p className="text-[10px] text-[var(--color-text-muted)] truncate mt-0.5">
                                      {sv.variantSku} • Thresh: {vThresh}
                                    </p>
                                  </div>
                                </div>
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
      )}

      {/* SUB TAB 2: CATEGORY TREE MODULE */}
      {activeSubTab === 'categories' && (
        <CategoriesPanel
          categories={categories}
          loadedProducts={effectiveProducts}
          user={user}
          loading={pageLoading}
          error={pageError}
          onRefresh={async () => {
            await onRefreshData?.(true, {
              tab: 'products',
              subTab: 'categories',
              skipProductsBump: true,
            });
          }}
          onCreateCategory={async ({ name, level, parentId }) => {
            if (!getCategoryPermissions(user).canWrite) {
              throw new Error('শুধু Admin বা Super Admin ক্যাটেগরি তৈরি করতে পারেন।');
            }
            const createdCat = await addCategory(name, level, parentId);
            onCategoryMutated?.(createdCat, 'upsert');
            return createdCat;
          }}
          onUpdateCategory={async ({ id, name, level, parentId }) => {
            if (!getCategoryPermissions(user).canWrite) {
              throw new Error('শুধু Admin বা Super Admin ক্যাটেগরি এডিট করতে পারেন।');
            }
            await updateCategory(id, name, level, parentId);
            onCategoryMutated?.({ id, name, level, parentId }, 'upsert');
          }}
          onDeleteCategory={async (id, name) => {
            if (!getCategoryPermissions(user).canWrite) {
              throw new Error('শুধু Admin বা Super Admin ক্যাটেগরি মুছে ফেলতে পারেন।');
            }
            const inUse = effectiveProducts.some(
              (p) =>
                (p.category === name ||
                  p.mainCategory === name ||
                  p.subCategory === name ||
                  p.childCategory === name) &&
                !p.archived
            );
            if (inUse) {
              throw new Error(
                `Cannot delete category "${name}" because it or its child nodes are currently in use by active products. Please reassign those products first.`
              );
            }
            const deletedIds = await deleteCategory(id);
            onCategoryMutated?.({ id, name, level: 'main', parentId: null }, 'remove', deletedIds);
          }}
          onExportCsv={() => exportCategoriesToCSV(categories, effectiveProducts)}
          onViewCategoryProducts={(categoryName: string) => {
            setFilterCategory(categoryName);
            handleSelectSubTab('catalog');
          }}
        />
      )}

      {/* SUB TAB 3: BRAND & DIVISION MODULE */}
      {activeSubTab === 'brands' && (
        <BrandsPanel
          brands={brands}
          categories={categories}
          loadedProducts={effectiveProducts}
          activeSellingSubBrands={activeSellingSubBrands}
          defaultSellingSubBrand={defaultSellingSubBrand}
          user={user}
          onRefresh={async () => {
            await onRefreshData?.(true, {
              tab: 'products',
              subTab: 'brands',
              skipProductsBump: true,
            });
          }}
          onCreateBrand={async (payload: BrandWritePayload) => {
            if (!getBrandPermissions(user).canWrite) {
              throw new Error('শুধু Admin বা Super Admin ব্র্যান্ড তৈরি করতে পারেন।');
            }
            const createdBrand = await addBrand(
              payload.name,
              payload.logoUrl,
              payload.associatedSubBrands,
              payload.associatedCategories
            );
            onBrandMutated?.(createdBrand, 'upsert');
            return createdBrand;
          }}
          onUpdateBrand={async (id: string, payload: BrandWritePayload) => {
            if (!getBrandPermissions(user).canWrite) {
              throw new Error('শুধু Admin বা Super Admin ব্র্যান্ড এডিট করতে পারেন।');
            }
            await updateBrand(
              id,
              payload.name,
              payload.logoUrl,
              payload.associatedSubBrands,
              payload.associatedCategories
            );
            onBrandMutated?.(
              {
                id,
                name: payload.name,
                ...(payload.logoUrl !== undefined ? { logoUrl: payload.logoUrl } : {}),
                associatedSubBrands: payload.associatedSubBrands,
                associatedCategories: payload.associatedCategories,
              },
              'upsert'
            );
          }}
          onDeleteBrand={async (id: string, name: string) => {
            if (!getBrandPermissions(user).canWrite) {
              throw new Error('শুধু Admin বা Super Admin ব্র্যান্ড মুছে ফেলতে পারেন।');
            }
            await deleteBrand(id);
            onBrandMutated?.({ id, name }, 'remove');
          }}
          onExportCsv={() => exportBrandsToCSV(brands, effectiveProducts)}
          onViewBrandProducts={(brandName: string) => {
            setFilterBrand(brandName);
            handleSelectSubTab('catalog');
          }}
        />
      )}

      {/* SUB TAB: PENDING PRODUCTS FOR APPROVAL */}
      {/* SUB TAB: ATTRIBUTES CRUD */}
      {activeSubTab === 'attributes' && !isStaff && (
        <AttributesPanel
          productColors={productColors}
          productModels={productModels}
          loadedProducts={effectiveProducts}
          user={user}
          loading={pageLoading}
          error={pageError}
          onRefresh={async () => {
            await onRefreshData?.(true, { tab: 'products', subTab: 'attributes' });
          }}
          onAddColor={async (name) => {
            if (!getAttributePermissions(user).canAdd) {
              throw new Error('আপনার রঙ যোগ করার অনুমতি নেই।');
            }
            const created = await addProductColor(name);
            onColorMutated?.(created, 'upsert');
            return created;
          }}
          onDeleteColor={async (id, name) => {
            if (!getAttributePermissions(user).canDelete) {
              throw new Error('শুধু অ্যাডমিন বা সুপার অ্যাডমিন রঙ মুছতে পারবেন।');
            }
            await deleteProductColor(id);
            onColorMutated?.({ id, name }, 'remove');
          }}
          onAddModel={async (name) => {
            if (!getAttributePermissions(user).canAdd) {
              throw new Error('আপনার মডেল/সাইজ যোগ করার অনুমতি নেই।');
            }
            const created = await addProductModel(name);
            onModelMutated?.(created, 'upsert');
            return created;
          }}
          onDeleteModel={async (id, name) => {
            if (!getAttributePermissions(user).canDelete) {
              throw new Error('শুধু অ্যাডমিন বা সুপার অ্যাডমিন মডেল/সাইজ মুছতে পারবেন।');
            }
            await deleteProductModel(id);
            onModelMutated?.({ id, name }, 'remove');
          }}
        />
      )}
      {activeSubTab === 'pending' && isSuperAdmin && (
        <PendingApprovalsPanel
          pendingItems={pendingItems}
          loading={pendingLoading}
          loadingMore={pendingLoadingMore}
          error={pendingError}
          hasMore={pendingHasMore}
          lastLoadedAt={pendingLastLoadedAt}
          reconcileNote={pendingReconcileNote}
          isSuperAdmin={isSuperAdmin}
          canViewCost={canViewCost}
          subBrands={subBrands}
          companySettings={companySettings}
          duplicateGroups={pendingDuplicateGroups}
          duplicateIds={pendingDuplicateIds}
          showDuplicatesPanel={showDuplicatesPanel}
          onToggleDuplicatesPanel={(open) =>
            setShowDuplicatesPanel((prev) => (typeof open === 'boolean' ? open : !prev))
          }
          dupSelectedKeepByGroup={dupSelectedKeepByGroup}
          onSelectKeepDuplicate={(groupKey, productId) =>
            setDupSelectedKeepByGroup((prev) => ({
              ...prev,
              [groupKey]: productId,
            }))
          }
          dupDeletingGroupKey={dupDeletingGroupKey}
          onCleanupDuplicateGroup={handleCleanupDuplicateGroup}
          renderSubBrandBadge={renderSubBrandBadge}
          onRefresh={refreshQueueWithState}
          onLoadMore={() => loadPendingFresh(true)}
          onReview={(prod) => setReviewProductId(prod.id)}
          onEdit={(prod) => openEditDrawer(prod, true)}
          onApproveOneRaw={approvePendingProductRaw}
          onRejectOneRaw={rejectPendingProductRaw}
          onVisibleOrderChange={setPendingVisibleOrderIds}
          externalActionRequest={pendingExternalAction}
          onClearExternalAction={() => setPendingExternalAction(null)}
          onNotify={(kind, message) => {
            if (kind === 'success') {
              setFormError('');
              setFormSuccess(message);
              setTimeout(() => setFormSuccess(''), 4500);
            } else {
              setFormSuccess('');
              setFormError(message);
              setTimeout(() => setFormError(''), 5500);
            }
          }}
        />
      )}

      {/* SUB TAB: OUT OF STOCK */}
      {activeSubTab === 'out_of_stock' && (
        <OutOfStockPanel
          allProducts={effectiveProducts}
          loading={pageLoading}
          error={pageError}
          canRestock={canPerformRestock(user, rolePermissions)}
          canViewCost={canViewCost}
          currentUserId={user?.id || ''}
          currentUserName={user?.name || 'Operator'}
          hasMorePage={hasMorePage}
          pageIndex={pageIndex}
          onPrevPage={() => {
            if (pageIndex > 0) {
              void loadPagedTab(pageIndex - 1, cursorHistory[pageIndex - 1] ?? null);
            }
          }}
          onNextPage={() => {
            if (hasMorePage && nextCursor) {
              void loadPagedTab(pageIndex + 1, nextCursor);
            }
          }}
          onRefresh={() => {
            setPageIndex(0);
            pageIndexRef.current = 0;
            setCursorHistory([null]);
            cursorHistoryRef.current = [null];
            setInternalRefreshTick((t) => t + 1);
          }}
          renderSubBrandBadge={renderSubBrandBadge}
          onExecuteStockIn={executeStockOperationTransaction}
          onLocalUpsert={(updatedProduct) => {
            applyLocalProductMutation(updatedProduct, 'upsert');
          }}
          onOpenFullStockOps={(productId) => {
            if (onNavigateToStock) {
              onNavigateToStock(productId);
            } else {
              const target = effectiveProducts.find((p) => p.id === productId);
              if (target) {
                setSelectedProduct(target);
              }
              handleSelectSubTab('catalog');
            }
          }}
        />
      )}

      {/* SUB TAB: ARCHIVE */}
      {activeSubTab === 'archive' && isSuperAdmin && (
        <ArchiveProductsPanel
          allProducts={effectiveProducts}
          loading={pageLoading}
          error={pageError}
          isSuperAdmin={isSuperAdmin}
          canViewCost={canViewCost}
          userRole={user?.role}
          hasMorePage={hasMorePage}
          pageIndex={pageIndex}
          onPrevPage={() => {
            if (pageIndex > 0) {
              void loadPagedTab(pageIndex - 1, cursorHistory[pageIndex - 1] ?? null);
            }
          }}
          onNextPage={() => {
            if (hasMorePage && nextCursor) {
              void loadPagedTab(pageIndex + 1, nextCursor);
            }
          }}
          onRefresh={() => {
            setPageIndex(0);
            pageIndexRef.current = 0;
            setCursorHistory([null]);
            cursorHistoryRef.current = [null];
            setInternalRefreshTick((t) => t + 1);
          }}
          renderSubBrandBadge={renderSubBrandBadge}
          checkReferences={checkProductReferences}
          onRestoreUpdate={async (productId, payload) => {
            await updateProduct(productId, payload);
          }}
          onPermanentDelete={async (product) => {
            await deleteProduct(product.id);
          }}
          onLocalRestoreUpsert={(product) => {
            const restoredProd =
              findProductInLocalCaches(product.id) ||
              normalizeProduct(product.id, { ...product, archived: false });
            applyLocalProductMutation(restoredProd, 'upsert');
          }}
          onLocalRemove={(product) => {
            applyLocalProductMutation(product, 'remove');
            if (selectedProduct?.id === product.id) {
              setSelectedProduct(null);
            }
          }}
        />
      )}

      {/* SUB TAB: DELETION REQUESTS */}
      {activeSubTab === 'deletion_requests' && user?.role === 'superadmin' && (
        <DeletionRequestsPanel
          products={effectiveProducts}
          loading={pageLoading}
          error={pageError}
          isSuperAdmin={isSuperAdmin}
          renderSubBrandBadge={renderSubBrandBadge}
          onRefresh={() => {
            setPageIndex(0);
            pageIndexRef.current = 0;
            setCursorHistory([null]);
            cursorHistoryRef.current = [null];
            setInternalRefreshTick((t) => t + 1);
          }}
          checkReferences={checkProductReferences}
          onPermanentDelete={async (product) => {
            await deleteProduct(product.id);
          }}
          onRejectUpdate={async (productId, payload) => {
            await updateProduct(productId, payload);
          }}
          onLocalRemove={(product) => {
            applyLocalProductMutation(product, 'remove');
            if (selectedProduct?.id === product.id) {
              setSelectedProduct(null);
            }
          }}
          onLocalRejectUpsert={(product) => {
            const updatedProd =
              findProductInLocalCaches(product.id) ||
              normalizeProduct(product.id, { ...product, deletionStatus: null });
            applyLocalProductMutation(updatedProd, 'upsert');
          }}
        />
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
      {(() => {
        const orderedIds =
          pendingVisibleOrderIds.length > 0
            ? pendingVisibleOrderIds.filter((id) => pendingItems.some((p) => p.id === id))
            : pendingItems.map((p) => p.id);
        const curIdx = reviewProduct ? orderedIds.indexOf(reviewProduct.id) : -1;
        const canNavQueue = Boolean(reviewProduct && reviewProduct.status === 'pending_review' && curIdx !== -1 && orderedIds.length > 1);

        return (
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
            isDuplicate={Boolean(reviewProduct && pendingDuplicateIds.has(reviewProduct.id))}
            queueIndex={canNavQueue ? curIdx : undefined}
            queueTotal={canNavQueue ? orderedIds.length : undefined}
            hasPrev={canNavQueue && curIdx > 0}
            hasNext={canNavQueue && curIdx < orderedIds.length - 1}
            onNavigatePrev={() => {
              if (curIdx > 0) setReviewProductId(orderedIds[curIdx - 1]);
            }}
            onNavigateNext={() => {
              if (curIdx >= 0 && curIdx < orderedIds.length - 1) {
                setReviewProductId(orderedIds[curIdx + 1]);
              }
            }}
            onClose={() => setReviewProductId(null)}
            onEdit={(prod) => openEditDrawer(prod, true)}
            onRequestApprove={(prod) => {
              if (activeSubTab === 'pending' && isSuperAdmin) {
                setPendingExternalAction({
                  type: 'approve',
                  product: prod,
                  nonce: Date.now(),
                });
              } else {
                handleRequestApproveProduct(prod);
              }
            }}
            onConfirmReject={handleConfirmRejectProduct}
          />
        );
      })()}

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
