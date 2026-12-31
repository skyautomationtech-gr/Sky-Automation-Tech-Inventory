import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Plus,
  Trash2,
  Upload,
  Settings,
  X,
  AlertCircle,
  Check,
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  ImageOff,
  Loader2,
  Star,
  RefreshCw,
  GripVertical,
  Copy,
  Grid,
  Archive,
  RotateCcw,
  ExternalLink,
  AlertTriangle,
  Smartphone,
  Lock,
} from 'lucide-react';
import Barcode from './Barcode';
import AttributeCombobox from './AttributeCombobox';
import ErrorBoundary from './ErrorBoundary';
import { lockBodyScroll, unlockBodyScroll } from '../hooks/useBodyScrollLock';
import {
  Product,
  Variant,
  Category,
  Brand,
  UserProfile,
  ProductColor,
  ProductModel,
  ProductEditHistoryEntry,
  SubBrand,
  CompanySettings,
  RolePermissionsMap,
} from '../types';
import {
  updateProduct,
  addProductColor,
  addProductModel,
  getNextAutoProductSku,
  getSyncFallbackNewProductSku,
  getUniqueBarcodeValue,
  addNotification,
  checkProductVariantHasHistory,
  findProductInLocalCaches,
  normalizeProduct,
  saveNewProductWithSkuRetry,
} from '../firebase/db';
import {
  uploadProductImage,
  deleteMediaObject,
  buildProductFieldDiff,
  normalizeProductImages,
} from '../utils/productImageUpload';
import {
  formatBytesCompact,
  MediaUploadError,
  validateImageUploadFile,
} from '../utils/mediaUpload';
import { imgUrl } from '../utils/imgUrl';
import {
  MANUAL_NEW_PRODUCT_SKU_REGEX,
  MANUAL_NEW_SKU_ERROR_MESSAGE,
  MAX_VARIANTS_PER_PRODUCT,
  buildVariantUniquenessKey,
  canViewProductCost,
  computeVariantProfitMargin,
  formatNewProductSku,
  formatPriceRange,
  generateNextVariantSku,
  getProductSellingPriceRange,
  isNewFormatProductSku,
  normalizeAttributeCompareKey,
  normalizeAttributeName,
  resolveSubBrandSkuLetter,
  resolveVariantCostPrice,
  resolveVariantSellingPrice,
  resolveVariantSkuFallback,
} from '../utils/productVariants';
import { useToast } from '../design-system';
import {
  formatBrandBadgeMeta,
  getSellingSubBrands,
  isLegacySatCode,
  normalizeSubBrandCode,
  resolveDefaultSellingSubBrand,
  resolveSubBrandMeta,
} from '../utils/subBrands';
import {
  generateProductIdempotencyId,
  isDuplicateProductKeyError,
} from '../utils/pendingDuplicates';
import { getEffectiveVariantPrices, validateViewerPrices } from '../utils/staffCatalog';
import {
  computeViewerPriceFeedback,
  formatReviewCategoryPath,
  getFirstInvalidFieldKey,
} from '../utils/productFormHelpers';

interface ProductFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  editModeProduct: Product | null;
  /** When true (e.g. reviewer or staff editing a pending item), saving keeps status as pending_review */
  preservePendingStatus?: boolean;
  isStaff: boolean;
  isSuperAdmin: boolean;
  user: UserProfile | null;
  rolePermissions?: RolePermissionsMap | null;
  products: Product[];
  categories: Category[];
  brands: Brand[];
  productColors: ProductColor[];
  productModels: ProductModel[];
  subBrands?: SubBrand[];
  globalBrandFilter?: string;
  companySettings?: CompanySettings | null;
  onOpenAttributeManagement?: () => void;
  onRefreshData?: () => Promise<void>;
  onColorAdded?: (color: ProductColor) => void;
  onModelAdded?: (model: ProductModel) => void;
  onSaved?: (info: {
    message: string;
    productId: string;
    status: 'pending_review' | 'approved' | 'rejected';
    product?: Product;
    isNew?: boolean;
  }) => void;
  onViewExistingProduct?: (productId: string) => void;
}

export default function ProductFormModal({
  isOpen,
  onClose,
  editModeProduct,
  preservePendingStatus = false,
  isStaff,
  isSuperAdmin,
  user,
  rolePermissions,
  products,
  categories,
  brands,
  productColors,
  productModels,
  subBrands,
  globalBrandFilter,
  companySettings,
  onOpenAttributeManagement,
  onRefreshData: _onRefreshData,
  onColorAdded,
  onModelAdded,
  onSaved,
  onViewExistingProduct,
}: ProductFormModalProps) {
  const canViewCost = canViewProductCost(user, rolePermissions) && (!isStaff || user?.permissionOverrides?.viewProductCost === true);
  const hideCostFields = !canViewCost;
  const canManageViewerPrices =
    isSuperAdmin || String(user?.role || '').toLowerCase() === 'admin';

  const activeSellingSubBrands = React.useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: false, companySettings }),
    [subBrands, companySettings]
  );
  const defaultSellingSubBrand = React.useMemo(
    () => resolveDefaultSellingSubBrand({ globalBrandFilter, user, subBrands, companySettings }),
    [globalBrandFilter, user, subBrands, companySettings]
  );

  const [formName, setFormName] = useState('');
  const [formSku, setFormSku] = useState('');
  const [formMainCategory, setFormMainCategory] = useState('');
  const [formSubCategory, setFormSubCategory] = useState('');
  const [formChildCategory, setFormChildCategory] = useState('');
  const [formCategory, setFormCategory] = useState('');
  const [formBrand, setFormBrand] = useState('');
  const [formSubBrand, setFormSubBrand] = useState<string>(defaultSellingSubBrand);
  const [formDescription, setFormDescription] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [formCostPrice, setFormCostPrice] = useState<number | ''>('');
  const [formSellingPrice, setFormSellingPrice] = useState<number | ''>('');
  const [formReorderThreshold, setFormReorderThreshold] = useState<number | ''>(5);
  const toast = useToast();
  const [formImages, setFormImages] = useState<string[]>([]);
  const [formImageThumbs, setFormImageThumbs] = useState<string[]>([]);
  type PhotoUploadStatus = 'preparing' | 'uploading' | 'done' | 'failed';
  interface ProductPhotoItem {
    id: string;
    previewUrl: string;
    url: string;
    thumbUrl?: string;
    publicId?: string;
    storagePath?: string;
    thumbStoragePath?: string;
    isExisting: boolean;
    status: PhotoUploadStatus;
    progress: number;
    sizeBytes?: number;
    originalSizeBytes?: number;
    fallbackUsed?: boolean;
    errorCode?: string;
    errorMessage?: string;
    file?: File;
    abortController?: AbortController;
  }
  const [photoItems, setPhotoItems] = useState<ProductPhotoItem[]>([]);
  const photoItemsRef = useRef<ProductPhotoItem[]>([]);
  const uploadPromisesRef = useRef<Map<string, Promise<ProductPhotoItem | null>>>(new Map());
  const sessionBucketWarnedRef = useRef(false);
  const [dragPhotoIdx, setDragPhotoIdx] = useState<number | null>(null);
  const [waitingForUploads, setWaitingForUploads] = useState(false);
  const [photoFallbackNotice, setPhotoFallbackNotice] = useState('');
  const [brokenImgIndexes, setBrokenImgIndexes] = useState<Record<number, boolean>>({});
  const [formVariants, setFormVariants] = useState<Variant[]>([
    {
      id: '1',
      color: 'Default',
      model: 'Standard',
      stock: 10,
      sameAsProductPrice: true,
    },
  ]);

  const uploadingImages = photoItems.some(
    (p) => p.status === 'preparing' || p.status === 'uploading'
  );
  const hasFailedImages = photoItems.some((p) => p.status === 'failed');

  const commitPhotoItems = (updater: (prev: ProductPhotoItem[]) => ProductPhotoItem[]) => {
    const next = updater(photoItemsRef.current);
    photoItemsRef.current = next;
    setPhotoItems(next);
    const completedUrls = next.filter((p) => p.status === 'done' && p.url).map((p) => p.url);
    const completedThumbs = next
      .filter((p) => p.status === 'done' && p.url)
      .map((p) => p.thumbUrl || p.url);
    setFormImages(completedUrls);
    setFormImageThumbs(completedThumbs);
  };

  const [isSkuDirty, setIsSkuDirty] = useState(false);
  const [wizardStep, setWizardStep] = useState<number>(1);
  const [wizardMaxStep, setWizardMaxStep] = useState<number>(1);
  const [stepErrors, setStepErrors] = useState<{ [key: string]: string }>({});
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [slowWriteWarning, setSlowWriteWarning] = useState(false);
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine === false : false
  );
  const [duplicateConflict, setDuplicateConflict] = useState<{
    productId: string;
    productName: string;
    kind: 'sku' | 'barcode';
    value: string;
  } | null>(null);
  const formSessionIdRef = useRef<string>('');
  const skuLookupSeqRef = useRef<number>(0);
  const lastAutoSkuRef = useRef<string>('');
  const submitInFlightRef = useRef<boolean>(false);
  const slowWriteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const discardDialogRef = useRef<HTMLDivElement | null>(null);
  const archiveDialogRef = useRef<HTMLDivElement | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const firstFieldRef = useRef<HTMLInputElement | null>(null);
  const previousFocusedRef = useRef<HTMLElement | null>(null);
  const handleCancelFormRef = useRef<() => void>(() => {});
  const shakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [stepDirection, setStepDirection] = useState<'forward' | 'back'>('forward');
  const [shakingField, setShakingField] = useState<string | null>(null);
  const [isDropzoneDragOver, setIsDropzoneDragOver] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    setIsOffline(navigator.onLine === false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (slowWriteTimerRef.current) {
        clearTimeout(slowWriteTimerRef.current);
        slowWriteTimerRef.current = null;
      }
      if (shakeTimerRef.current) {
        clearTimeout(shakeTimerRef.current);
        shakeTimerRef.current = null;
      }
    };
  }, []);

  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const [showCombGenerator, setShowCombGenerator] = useState(false);
  const [selectedCombColors, setSelectedCombColors] = useState<string[]>(['Default']);
  const [selectedCombModels, setSelectedCombModels] = useState<string[]>(['Standard']);
  const [combDefaultStock, setCombDefaultStock] = useState<number>(0);
  const [combUseProductPrice, setCombUseProductPrice] = useState<boolean>(true);
  const [combCustomSellPrice, setCombCustomSellPrice] = useState<string>('');
  const [combCustomCostPrice, setCombCustomCostPrice] = useState<string>('');
  const [bulkApplySellPrice, setBulkApplySellPrice] = useState<string>('');
  const [bulkApplyCostPrice, setBulkApplyCostPrice] = useState<string>('');
  const [bulkApplyQty, setBulkApplyQty] = useState<string>('');
  const [showBulkViewerPopover, setShowBulkViewerPopover] = useState(false);
  const [bulkApplyFirstPrice, setBulkApplyFirstPrice] = useState<string>('');
  const [bulkApplyLastPrice, setBulkApplyLastPrice] = useState<string>('');
  const [bulkViewerError, setBulkViewerError] = useState<string>('');
  const [archiveVariantConfirm, setArchiveVariantConfirm] = useState<{
    variant: Variant;
    reason: string;
  } | null>(null);
  const [checkingVariantId, setCheckingVariantId] = useState<string | null>(null);

  const applyResolvedAutoSku = (nextSku: string) => {
    const cleanNext = String(nextSku || '').trim().toUpperCase();
    if (!cleanNext) return;
    const prevAuto = lastAutoSkuRef.current;
    lastAutoSkuRef.current = cleanNext;
    setFormSku(cleanNext);
    setFormVariants((prev) =>
      prev.map((v, idx) => {
        const curVarSku = String(v.variantSku || '').trim().toUpperCase();
        const matchesPrevAuto =
          !curVarSku ||
          (prevAuto &&
            (curVarSku === resolveVariantSkuFallback(prevAuto, idx) ||
              curVarSku === `${prevAuto}-V${idx + 1}`));
        if (!matchesPrevAuto) return v;
        return {
          ...v,
          variantSku: resolveVariantSkuFallback(cleanNext, idx),
        };
      })
    );
  };

  // Initialize form whenever modal opens or target product changes
  useEffect(() => {
    if (!isOpen) return;
    setFormError('');
    setFormSuccess('');
    setStepErrors({});
    setBrokenImgIndexes({});
    setShowDiscardConfirm(false);
    setWaitingForUploads(false);
    setPhotoFallbackNotice('');
    setDragPhotoIdx(null);
    sessionBucketWarnedRef.current = false;
    setShowCombGenerator(false);
    setArchiveVariantConfirm(null);
    setBulkApplySellPrice('');
    setBulkApplyCostPrice('');
    setBulkApplyQty('');
    setShowBulkViewerPopover(false);
    setBulkApplyFirstPrice('');
    setBulkApplyLastPrice('');
    setBulkViewerError('');

    // Abort & revoke any lingering uploads from prior modal session
    photoItemsRef.current.forEach((p) => {
      try {
        p.abortController?.abort();
      } catch {}
      if (p.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(p.previewUrl);
      }
    });
    uploadPromisesRef.current.clear();
    setDuplicateConflict(null);
    setFormError('');
    setFormSuccess('');
    setSlowWriteWarning(false);
    submitInFlightRef.current = false;
    if (slowWriteTimerRef.current) {
      clearTimeout(slowWriteTimerRef.current);
      slowWriteTimerRef.current = null;
    }

    if (editModeProduct) {
      formSessionIdRef.current = '';
      setIsSkuDirty(true);
      setFormName(editModeProduct.name || '');
      setFormSku(editModeProduct.sku || '');
      setFormMainCategory(editModeProduct.mainCategory || editModeProduct.category || '');
      setFormSubCategory(editModeProduct.subCategory || '');
      setFormChildCategory(editModeProduct.childCategory || '');
      setFormCategory(editModeProduct.category || editModeProduct.mainCategory || '');
      setFormBrand(editModeProduct.brand || '');
      const existingSub = normalizeSubBrandCode(editModeProduct.subBrand);
      setFormSubBrand(existingSub || defaultSellingSubBrand);
      setFormDescription(editModeProduct.description || '');
      setFormNotes(editModeProduct.notes || '');
      setFormCostPrice(editModeProduct.costPrice ?? 0);
      setFormSellingPrice(editModeProduct.sellingPrice ?? '');
      setFormReorderThreshold(editModeProduct.reorderThreshold ?? 5);
      const existingUrls = normalizeProductImages(editModeProduct);
      const existingThumbs = Array.isArray(editModeProduct.imageThumbs) ? editModeProduct.imageThumbs : [];
      const existingPublicIds = Array.isArray(editModeProduct.imagePublicIds)
        ? editModeProduct.imagePublicIds
        : [];
      const seededItems: ProductPhotoItem[] = existingUrls.map((url, idx) => ({
        id: `existing-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        previewUrl: imgUrl(existingThumbs[idx] || url, 'thumb'),
        url,
        thumbUrl: existingThumbs[idx] || imgUrl(url, 'thumb'),
        publicId: existingPublicIds[idx],
        isExisting: true,
        status: 'done',
        progress: 100,
      }));
      photoItemsRef.current = seededItems;
      setPhotoItems(seededItems);
      setFormImages(existingUrls);
      setFormImageThumbs(existingUrls.map((u, idx) => existingThumbs[idx] || imgUrl(u, 'thumb')));
      const safeEditVariants = Array.isArray(editModeProduct.variants)
        ? editModeProduct.variants.filter(
            (v): v is Variant => Boolean(v && typeof v === 'object')
          )
        : [];
      setFormVariants(
        safeEditVariants.length > 0
          ? safeEditVariants.map((v, idx) => {
              const inherits =
                v.sameAsProductPrice !== undefined
                  ? v.sameAsProductPrice
                  : v.sellingPrice === undefined && v.costPrice === undefined;
              const cleanVar: Variant = {
                ...v,
                id: v.id || `var-${Date.now()}-${idx}`,
                color: String(v.color ?? '').trim() || 'Default',
                model: String(v.model ?? '').trim() || 'Standard',
                stock: Number.isFinite(Number(v.stock)) ? Number(v.stock) : 0,
                sameAsProductPrice: inherits,
                variantSku:
                  v.variantSku ||
                  resolveVariantSkuFallback(editModeProduct.sku, idx),
                sellingPrice: resolveVariantSellingPrice(editModeProduct, v),
                costPrice: resolveVariantCostPrice(editModeProduct, v),
              };
              if (typeof v.firstPrice !== 'number' || !Number.isFinite(v.firstPrice) || v.firstPrice < 0) {
                delete cleanVar.firstPrice;
              }
              if (typeof v.lastPrice !== 'number' || !Number.isFinite(v.lastPrice) || v.lastPrice < 0) {
                delete cleanVar.lastPrice;
              }
              return cleanVar;
            })
          : [
              {
                id: Date.now().toString(),
                color: 'Default',
                model: 'Standard',
                stock: 0,
                sameAsProductPrice: true,
                variantSku: resolveVariantSkuFallback(editModeProduct.sku, 0),
              },
            ]
      );
      setWizardStep(1);
      setWizardMaxStep(5);
    } else {
      // One stable idempotency ID per Add Product form session (reused on retry of the same form)
      formSessionIdRef.current = generateProductIdempotencyId();
      setIsSkuDirty(false);
      setFormName('');
      const mainCats = categories.filter((c) => c.level === 'main' || !c.level);
      const initialMain = mainCats[0]?.name || '';
      const initialBrand = brands[0]?.name || '';
      const { sku: initialSku } = getSyncFallbackNewProductSku({
        subBrand: defaultSellingSubBrand,
        subBrands,
        companySettings,
        localProducts: products,
      });
      lastAutoSkuRef.current = initialSku;
      setFormMainCategory(initialMain);
      setFormSubCategory('');
      setFormChildCategory('');
      setFormCategory(initialMain);
      setFormBrand(initialBrand);
      setFormSubBrand(defaultSellingSubBrand);
      setFormDescription('');
      setFormNotes('');
      setFormCostPrice(hideCostFields ? 0 : '');
      setFormSellingPrice('');
      setFormReorderThreshold(5);
      photoItemsRef.current = [];
      setPhotoItems([]);
      setFormImages([]);
      setFormImageThumbs([]);
      setFormVariants([
        {
          id: Date.now().toString(),
          color: 'Default',
          model: 'Standard',
          stock: 10,
          sameAsProductPrice: true,
          variantSku: resolveVariantSkuFallback(initialSku, 0),
        },
      ]);
      setWizardStep(1);
      setWizardMaxStep(1);
      setFormSku(initialSku);
    }
  }, [isOpen, editModeProduct?.id, defaultSellingSubBrand]);

  // Auto-generate SKU in add mode when user hasn't manually edited SKU (regenerates ONLY when subBrand changes)
  useEffect(() => {
    if (!isOpen || editModeProduct || isSkuDirty) return;
    let cancelled = false;
    const reqSeq = ++skuLookupSeqRef.current;

    const { sku: syncSku } = getSyncFallbackNewProductSku({
      subBrand: formSubBrand,
      subBrands,
      companySettings,
      localProducts: products,
    });
    applyResolvedAutoSku(syncSku);

    void getNextAutoProductSku({
      subBrand: formSubBrand,
      subBrands,
      companySettings,
      localProducts: products,
    }).then(({ sku }) => {
      if (cancelled || reqSeq !== skuLookupSeqRef.current) return;
      applyResolvedAutoSku(sku);
    });

    return () => {
      cancelled = true;
    };
  }, [isOpen, formSubBrand, editModeProduct, isSkuDirty, subBrands, companySettings]);

  // Lock background page scroll (ref-counted), focus first field on open, restore focus on close
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;
    previousFocusedRef.current = document.activeElement as HTMLElement | null;
    lockBodyScroll();

    const focusTimer = window.setTimeout(() => {
      if (firstFieldRef.current && dialogRef.current?.contains(firstFieldRef.current)) {
        firstFieldRef.current.focus();
      } else {
        dialogRef.current?.focus();
      }
    }, 40);

    return () => {
      window.clearTimeout(focusTimer);
      unlockBodyScroll();
      const prev = previousFocusedRef.current;
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) {
        window.setTimeout(() => prev.focus(), 0);
      }
    };
  }, [isOpen]);

  // Reset scroll to top of modal body on step change
  useEffect(() => {
    if (!isOpen) return;
    if (bodyScrollRef.current) {
      bodyScrollRef.current.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [isOpen, wizardStep]);

  // Keep fresh Esc & Tab focus trap inside the topmost active dialog
  useEffect(() => {
    if (!isOpen) return;
    const getFocusableElements = (container: HTMLElement | null): HTMLElement[] => {
      if (!container) return [];
      const selector =
        'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
      return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (archiveVariantConfirm) {
          setArchiveVariantConfirm(null);
          return;
        }
        if (showDiscardConfirm) {
          setShowDiscardConfirm(false);
          return;
        }
        if (!submitting) {
          handleCancelFormRef.current();
        }
        return;
      }

      if (e.key === 'Tab') {
        const activeContainer = archiveVariantConfirm
          ? archiveDialogRef.current
          : showDiscardConfirm
          ? discardDialogRef.current
          : dialogRef.current;
        const focusables = getFocusableElements(activeContainer);
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const activeEl = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!activeEl || activeEl === first || !activeContainer?.contains(activeEl)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (!activeEl || activeEl === last || !activeContainer?.contains(activeEl)) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, submitting, showDiscardConfirm, archiveVariantConfirm]);

  if (!isOpen) return null;

  const isPendingEditContext =
    preservePendingStatus || editModeProduct?.status === 'pending_review';

  const triggerFieldShake = (errors: { [key: string]: string }) => {
    const firstKey = getFirstInvalidFieldKey(errors);
    if (!firstKey) return;
    setShakingField(null);
    if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
    window.requestAnimationFrame(() => {
      setShakingField(firstKey);
      const container = bodyScrollRef.current || dialogRef.current;
      const target = container?.querySelector<HTMLElement>(`[data-pfm-field="${firstKey}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const focusTarget = target.querySelector<HTMLElement>(
          'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])'
        );
        if (focusTarget) {
          window.setTimeout(() => focusTarget.focus({ preventScroll: true }), 140);
        }
      }
      shakeTimerRef.current = setTimeout(() => {
        setShakingField((cur) => (cur === firstKey ? null : cur));
      }, 360);
    });
  };

  const validateStepWithResult = (step: number): { valid: boolean; errors: { [key: string]: string } } => {
    const errors: { [key: string]: string } = {};

    if (step === 1) {
      if (!formName.trim()) errors.name = 'Product Display Name is required';
      const normalizedSkuInput = formSku.trim().toUpperCase();
      if (!normalizedSkuInput) {
        errors.sku = 'SKU Code is required';
      } else if (!editModeProduct && !MANUAL_NEW_PRODUCT_SKU_REGEX.test(normalizedSkuInput)) {
        errors.sku = MANUAL_NEW_SKU_ERROR_MESSAGE;
      }
      if (!formSubBrand || isLegacySatCode(formSubBrand)) {
        errors.subBrand = 'Select an active selling sub-brand (Parent SAT does not sell directly).';
      }
      if (!formMainCategory) errors.mainCategory = 'Main Category is required';

      const mainParentId = categories.find(
        (p) => p.name === formMainCategory && (p.level === 'main' || !p.level)
      )?.id;
      const availableSubCats = formMainCategory
        ? categories.filter((c) => c.level === 'sub' && c.parentId === mainParentId)
        : [];
      if (availableSubCats.length > 0 && !formSubCategory) {
        errors.subCategory = 'Sub Category is required';
      }

      const subParentId = categories.find(
        (s) => s.name === formSubCategory && s.level === 'sub' && s.parentId === mainParentId
      )?.id;
      const availableChildCats = formSubCategory
        ? categories.filter((c) => c.level === 'child' && c.parentId === subParentId)
        : [];
      if (availableChildCats.length > 0 && !formChildCategory) {
        errors.childCategory = 'Child Category is required';
      }

      if (!formBrand && brands.length > 0) {
        errors.brand = 'Brand is required';
      }
    } else if (step === 2) {
      if (!hideCostFields) {
        if (formCostPrice === '') {
          errors.costPrice = 'Purchase Price is required';
        } else if (Number(formCostPrice) < 0) {
          errors.costPrice = 'Purchase Price cannot be negative';
        }
      }
      if (formSellingPrice === '') {
        errors.sellingPrice = 'Selling Price is required';
      } else if (Number(formSellingPrice) < 0) {
        errors.sellingPrice = 'Selling Price cannot be negative';
      } else if (Number(formSellingPrice) === 0 && !formVariants.some((v) => !v.inactive && v.sameAsProductPrice === false && Number(v.sellingPrice) > 0)) {
        errors.sellingPrice = 'Selling Price must be greater than 0';
      }
      if (Number(formReorderThreshold) < 0) {
        errors.reorderThreshold = 'Reorder threshold cannot be negative';
      }
    } else if (step === 3) {
      const activeVariants = formVariants.filter((v) => !v.inactive);
      if (activeVariants.length === 0) {
        errors.variants = 'At least one active variant configuration is required';
      } else if (formVariants.length > MAX_VARIANTS_PER_PRODUCT) {
        errors.variants = `Maximum ${MAX_VARIANTS_PER_PRODUCT} variants allowed per product (currently ${formVariants.length}).`;
      } else {
        const keyMap = new Map<string, number>();
        formVariants.forEach((v, idx) => {
          if (v.inactive) return;
          const cleanColor = normalizeAttributeName(v.color);
          const cleanModel = normalizeAttributeName(v.model);
          if (!cleanColor) {
            errors[`variant-color-${v.id || idx}`] = `Color/Finish is required for Variant #${idx + 1}`;
          }
          if (!cleanModel) {
            errors[`variant-model-${v.id || idx}`] = `Model/Size is required for Variant #${idx + 1}`;
          }
          if (Number(v.stock) < 0) {
            errors[`variant-stock-${v.id || idx}`] = `Stock cannot be negative for Variant #${idx + 1}`;
          }
          const effectiveSell =
            v.sameAsProductPrice !== false ? Number(formSellingPrice || 0) : Number(v.sellingPrice ?? 0);
          const effectiveCost =
            v.sameAsProductPrice !== false ? Number(formCostPrice || 0) : Number(v.costPrice ?? 0);
          if (effectiveSell < 0) {
            errors[`variant-sell-${v.id || idx}`] = `Selling price cannot be negative`;
          }
          if (!hideCostFields && effectiveCost < 0) {
            errors[`variant-cost-${v.id || idx}`] = `Purchase price cannot be negative`;
          }
          if (v.reorderThreshold !== undefined && Number(v.reorderThreshold) < 0) {
            errors[`variant-threshold-${v.id || idx}`] = `Threshold cannot be negative`;
          }
          if (canManageViewerPrices) {
            const viewerCheck = validateViewerPrices(v.firstPrice, v.lastPrice);
            if (viewerCheck.firstPriceError) {
              errors[`variant-first-${v.id || idx}`] = viewerCheck.firstPriceError;
            }
            if (viewerCheck.lastPriceError) {
              errors[`variant-last-${v.id || idx}`] = viewerCheck.lastPriceError;
            }
          }

          if (cleanColor && cleanModel) {
            const key = buildVariantUniquenessKey({
              color: cleanColor,
              model: cleanModel,
              variantNote: v.variantNote,
            });
            if (keyMap.has(key)) {
              const dupMsg = `Duplicate variant (${cleanColor} / ${cleanModel}${v.variantNote ? ` / ${v.variantNote}` : ''}). Change color, model, or note.`;
              errors[`variant-dup-${v.id || idx}`] = dupMsg;
              errors.variants = dupMsg;
            } else {
              keyMap.set(key, idx);
            }
          }
        });
      }
    }

    setStepErrors(errors);
    return { valid: Object.keys(errors).length === 0, errors };
  };

  const validateStep = (step: number): boolean => validateStepWithResult(step).valid;

  const handleNextStep = () => {
    const res = validateStepWithResult(wizardStep);
    if (res.valid) {
      const nextStep = Math.min(5, wizardStep + 1);
      setStepDirection('forward');
      setWizardStep(nextStep);
      setWizardMaxStep((prev) => Math.max(prev, nextStep));
      setStepErrors({});
    } else {
      triggerFieldShake(res.errors);
    }
  };

  const handlePrevStep = () => {
    if (wizardStep > 1) {
      setStepDirection('back');
      setWizardStep(wizardStep - 1);
      setStepErrors({});
    }
  };

  const handleJumpToStep = (step: number) => {
    if (step < wizardStep) {
      setStepDirection('back');
      setWizardStep(step);
      setStepErrors({});
    } else if (step <= wizardMaxStep) {
      let allValid = true;
      for (let s = 1; s < step; s++) {
        const res = validateStepWithResult(s);
        if (!res.valid) {
          allValid = false;
          setStepDirection(s < wizardStep ? 'back' : 'forward');
          setWizardStep(s);
          window.setTimeout(() => triggerFieldShake(res.errors), 50);
          break;
        }
      }
      if (allValid) {
        setStepDirection(step > wizardStep ? 'forward' : 'back');
        setWizardStep(step);
        setStepErrors({});
      }
    }
  };

  const cleanupUnsavedSessionUploads = async () => {
    const items = [...photoItemsRef.current];
    for (const p of items) {
      try {
        p.abortController?.abort();
      } catch {}
      if (p.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(p.previewUrl);
      }
      if (!p.isExisting && (p.storagePath || p.thumbStoragePath)) {
        void deleteMediaObject(p.storagePath, p.thumbStoragePath);
      }
    }
    uploadPromisesRef.current.clear();
  };

  const handleCancelForm = () => {
    const isDirty = editModeProduct
      ? formName !== editModeProduct.name ||
        formSku !== editModeProduct.sku ||
        formSubBrand !== (normalizeSubBrandCode(editModeProduct.subBrand) || defaultSellingSubBrand) ||
        formMainCategory !== (editModeProduct.mainCategory || editModeProduct.category) ||
        formSubCategory !== (editModeProduct.subCategory || '') ||
        formChildCategory !== (editModeProduct.childCategory || '') ||
        formBrand !== editModeProduct.brand ||
        formDescription !== (editModeProduct.description || '') ||
        formNotes !== (editModeProduct.notes || '') ||
        (!isStaff && Number(formCostPrice) !== Number(editModeProduct.costPrice)) ||
        Number(formSellingPrice) !== Number(editModeProduct.sellingPrice) ||
        Number(formReorderThreshold) !== Number(editModeProduct.reorderThreshold) ||
        photoItemsRef.current.some((p) => !p.isExisting) ||
        JSON.stringify(formImages) !== JSON.stringify(normalizeProductImages(editModeProduct)) ||
        JSON.stringify(formVariants) !== JSON.stringify(editModeProduct.variants || [])
      : formName.trim() !== '' ||
        Number(formSellingPrice) > 0 ||
        photoItemsRef.current.length > 0 ||
        formDescription.trim() !== '' ||
        formNotes.trim() !== '' ||
        formVariants.some(
          (v) =>
            v.color !== 'Default' ||
            v.model !== 'Standard' ||
            v.firstPrice !== undefined ||
            v.lastPrice !== undefined
        );

    if (isDirty) {
      setShowDiscardConfirm(true);
    } else {
      void cleanupUnsavedSessionUploads();
      onClose();
    }
  };
  handleCancelFormRef.current = handleCancelForm;

  const addVariantField = () => {
    if (formVariants.length >= MAX_VARIANTS_PER_PRODUCT) {
      setStepErrors((prev) => ({
        ...prev,
        variants: `Maximum ${MAX_VARIANTS_PER_PRODUCT} variants allowed per product.`,
      }));
      return;
    }
    const nextSku = generateNextVariantSku(formSku || 'SKU', formVariants);
    setFormVariants((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        color: '',
        model: '',
        variantNote: '',
        variantSku: nextSku,
        sameAsProductPrice: true,
        sellingPrice: Number(formSellingPrice || 0),
        costPrice: Number(formCostPrice || 0),
        stock: 0,
      },
    ]);
  };

  const duplicateVariantField = (source: Variant) => {
    if (formVariants.length >= MAX_VARIANTS_PER_PRODUCT) {
      setStepErrors((prev) => ({
        ...prev,
        variants: `Maximum ${MAX_VARIANTS_PER_PRODUCT} variants allowed per product.`,
      }));
      return;
    }
    const nextSku = generateNextVariantSku(formSku || 'SKU', formVariants);
    setFormVariants((prev) => [
      ...prev,
      {
        ...source,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        variantSku: nextSku,
        barcodeValue: undefined,
        reservedQty: undefined,
        reservedForPreOrders: undefined,
        inactive: false,
      },
    ]);
  };

  const handleRequestRemoveVariant = async (variant: Variant) => {
    const activeCount = formVariants.filter((v) => !v.inactive).length;
    if (!variant.inactive && activeCount <= 1) {
      toast.warning('At least 1 active variant is required.');
      return;
    }
    if (editModeProduct?.id) {
      setCheckingVariantId(variant.id);
      try {
        const res = await checkProductVariantHasHistory(editModeProduct.id, variant.id, variant);
        if (res.hasHistory) {
          setArchiveVariantConfirm({
            variant,
            reason: res.reason || 'Variant has stock or sales history.',
          });
          return;
        }
      } finally {
        setCheckingVariantId(null);
      }
    } else if ((Number(variant.stock) || 0) > 0 && formVariants.length <= 1) {
      return;
    }
    setFormVariants((prev) => prev.filter((v) => v.id !== variant.id));
  };

  const confirmArchiveVariant = () => {
    if (!archiveVariantConfirm) return;
    const targetId = archiveVariantConfirm.variant.id;
    setFormVariants((prev) =>
      prev.map((v) => (v.id === targetId ? { ...v, inactive: true, stock: 0 } : v))
    );
    setArchiveVariantConfirm(null);
    toast.success('Variant archived and hidden from new sales.');
  };

  const reactivateVariant = (id: string) => {
    setFormVariants((prev) => prev.map((v) => (v.id === id ? { ...v, inactive: false } : v)));
  };

  const updateVariantFields = (id: string, patch: Partial<Variant>) => {
    setFormVariants((prev) => prev.map((v) => (v.id === id ? { ...v, ...patch } : v)));
  };

  /**
   * Updates a variant's optional Viewer price, omitting the key completely when blank
   * (never storing `undefined` or `null`).
   */
  const updateVariantViewerPrice = (
    id: string,
    field: 'firstPrice' | 'lastPrice',
    rawValue: string
  ) => {
    setFormVariants((prev) =>
      prev.map((v) => {
        if (v.id !== id) return v;
        const next: Variant = { ...v };
        if (rawValue === '') {
          delete next[field];
        } else {
          const parsed = Number(rawValue);
          if (Number.isFinite(parsed)) {
            next[field] = parsed;
          }
        }
        return next;
      })
    );
  };

  const handleAddCustomColor = async (color: string): Promise<ProductColor> => {
    const trimmed = normalizeAttributeName(color);
    const existing = productColors.find(
      (c) => normalizeAttributeCompareKey(c.name) === normalizeAttributeCompareKey(trimmed)
    );
    if (existing) {
      return existing;
    }
    const created = await addProductColor(trimmed);
    onColorAdded?.(created);
    return created;
  };

  const handleAddCustomSize = async (size: string): Promise<ProductModel> => {
    const trimmed = normalizeAttributeName(size);
    const existing = productModels.find(
      (m) => normalizeAttributeCompareKey(m.name) === normalizeAttributeCompareKey(trimmed)
    );
    if (existing) {
      return existing;
    }
    const created = await addProductModel(trimmed);
    onModelAdded?.(created);
    return created;
  };

  const handleGenerateCombinations = () => {
    const colors = selectedCombColors.map((c) => normalizeAttributeName(c)).filter(Boolean);
    const models = selectedCombModels.map((m) => normalizeAttributeName(m)).filter(Boolean);
    if (colors.length === 0 || models.length === 0) {
      toast.warning('Pick at least one color and one model to generate combinations.');
      return;
    }
    const existingKeys = new Set(
      formVariants.filter((v) => !v.inactive).map((v) => buildVariantUniquenessKey(v))
    );
    const newVariants: Variant[] = [];
    const customSell =
      !combUseProductPrice && combCustomSellPrice !== ''
        ? Math.max(0, Number(combCustomSellPrice) || 0)
        : Number(formSellingPrice || 0);
    const customCost =
      !combUseProductPrice && combCustomCostPrice !== '' && !hideCostFields
        ? Math.max(0, Number(combCustomCostPrice) || 0)
        : Number(formCostPrice || 0);

    for (const c of colors) {
      for (const m of models) {
        const key = buildVariantUniquenessKey({ color: c, model: m, variantNote: '' });
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        const allSoFar = [...formVariants, ...newVariants];
        if (allSoFar.length >= MAX_VARIANTS_PER_PRODUCT) {
          toast.warning(`Stopped at ${MAX_VARIANTS_PER_PRODUCT} max variants per product.`);
          break;
        }
        newVariants.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${newVariants.length}`,
          color: c,
          model: m,
          variantNote: '',
          variantSku: generateNextVariantSku(formSku || 'SKU', allSoFar),
          sameAsProductPrice: combUseProductPrice,
          sellingPrice: customSell,
          costPrice: customCost,
          stock: Math.max(0, Number(combDefaultStock) || 0),
        });
      }
      if (formVariants.length + newVariants.length >= MAX_VARIANTS_PER_PRODUCT) break;
    }

    if (newVariants.length === 0) {
      toast.info('All selected combinations already exist.');
      return;
    }
    // Replace single untouched default stub if user didn't customize it
    const shouldReplaceUntouchedStub =
      formVariants.length === 1 &&
      !editModeProduct &&
      formVariants[0].color === 'Default' &&
      formVariants[0].model === 'Standard' &&
      !formVariants[0].variantNote &&
      newVariants.length > 0 &&
      !(colors.includes('Default') && models.includes('Standard'));

    if (shouldReplaceUntouchedStub) {
      setFormVariants(
        newVariants.map((v, idx) => ({
          ...v,
          variantSku: resolveVariantSkuFallback(formSku, idx),
        }))
      );
    } else {
      setFormVariants((prev) => [...prev, ...newVariants]);
    }
    setShowCombGenerator(false);
    setStepErrors({});
    toast.success(`Added ${newVariants.length} variant combination(s).`);
  };

  const handleBulkApplyPriceToAll = () => {
    const sellVal = bulkApplySellPrice.trim();
    const costVal = bulkApplyCostPrice.trim();
    if (sellVal === '' && costVal === '') return;
    const nextSell = sellVal !== '' ? Math.max(0, Number(sellVal) || 0) : undefined;
    const nextCost = !hideCostFields && costVal !== '' ? Math.max(0, Number(costVal) || 0) : undefined;
    setFormVariants((prev) =>
      prev.map((v) => {
        if (v.inactive) return v;
        return {
          ...v,
          sameAsProductPrice: false,
          sellingPrice: nextSell !== undefined ? nextSell : resolveVariantSellingPrice(Number(formSellingPrice || 0), v),
          costPrice: nextCost !== undefined ? nextCost : resolveVariantCostPrice(Number(formCostPrice || 0), v),
        };
      })
    );
    toast.success('Applied price to all active variants.');
  };

  const handleBulkApplyQuantityToAll = () => {
    if (bulkApplyQty.trim() === '') return;
    const nextQty = Math.max(0, Number(bulkApplyQty) || 0);
    setFormVariants((prev) =>
      prev.map((v) => (v.inactive ? v : { ...v, stock: nextQty }))
    );
    toast.success(`Set stock quantity to ${nextQty} for all active variants.`);
  };

  const handleBulkApplyViewerPricesToAll = () => {
    const check = validateViewerPrices(bulkApplyFirstPrice.trim(), bulkApplyLastPrice.trim());
    if (!check.valid) {
      setBulkViewerError(check.lastPriceError || check.firstPriceError || 'সঠিক দাম দিন।');
      return;
    }
    setBulkViewerError('');
    setFormVariants((prev) =>
      prev.map((v) => {
        if (v.inactive) return v;
        const next: Variant = { ...v };
        if (check.firstPrice !== null) next.firstPrice = check.firstPrice;
        else delete next.firstPrice;
        if (check.lastPrice !== null) next.lastPrice = check.lastPrice;
        else delete next.lastPrice;
        return next;
      })
    );
    setStepErrors((prev) => {
      const cleaned = { ...prev };
      Object.keys(cleaned).forEach((k) => {
        if (k.startsWith('variant-first-') || k.startsWith('variant-last-')) {
          delete cleaned[k];
        }
      });
      return cleaned;
    });
    setShowBulkViewerPopover(false);
    toast.success('সব সক্রিয় ভ্যারিয়েন্টে First/Last Price বসানো হয়েছে।');
  };

  const startUploadForPhotoItem = (item: ProductPhotoItem): Promise<ProductPhotoItem | null> => {
    const file = item.file;
    if (!file) return Promise.resolve(item);
    const controller = item.abortController || new AbortController();

    let lastPct = item.progress ?? 0;
    let compressedSizeBytes: number | undefined;
    let originalSizeBytes: number | undefined;
    const promise = (async (): Promise<ProductPhotoItem | null> => {
      try {
        const url = await uploadProductImage(file, formSku || formName || 'product', {
          signal: controller.signal,
          onMeta: (meta) => {
            compressedSizeBytes = meta.sizeBytes;
            originalSizeBytes = meta.originalSizeBytes;
          },
          onPhase: (phase) => {
            commitPhotoItems((prev) =>
              prev.map((p) => (p.id === item.id ? { ...p, status: phase } : p))
            );
          },
          onProgress: (pct) => {
            if (pct !== lastPct && (pct === 0 || pct >= 98 || Math.abs(pct - lastPct) >= 5)) {
              lastPct = pct;
              commitPhotoItems((prev) =>
                prev.map((p) => (p.id === item.id ? { ...p, progress: pct } : p))
              );
            }
          },
        });

        if (controller.signal.aborted || !photoItemsRef.current.some((p) => p.id === item.id)) {
          return null;
        }

        let updatedEntry: ProductPhotoItem | null = null;
        commitPhotoItems((prev) =>
          prev.map((p) => {
            if (p.id !== item.id) return p;
            updatedEntry = {
              ...p,
              url,
              thumbUrl: imgUrl(url, 'thumb'),
              status: 'done',
              progress: 100,
              sizeBytes: compressedSizeBytes,
              originalSizeBytes,
              fallbackUsed: false,
              errorCode: undefined,
              errorMessage: undefined,
            };
            return updatedEntry;
          })
        );
        return updatedEntry;
      } catch (err: any) {
        if (controller.signal.aborted || err?.code === 'storage/canceled') {
          return null;
        }
        const errCode = err instanceof MediaUploadError ? err.code : String(err?.code || 'upload-failed');
        const errMsg = err?.message || `Failed to upload "${file.name}".`;
        console.error('[ProductFormModal] Photo upload failed:', { id: item.id, errCode, errMsg, err });
        toast.error(`Photo upload failed (${errCode}): ${errMsg}`);
        commitPhotoItems((prev) =>
          prev.map((p) =>
            p.id === item.id
              ? {
                  ...p,
                  status: 'failed',
                  errorCode: errCode,
                  errorMessage: errMsg,
                }
              : p
          )
        );
        return null;
      } finally {
        uploadPromisesRef.current.delete(item.id);
      }
    })();

    uploadPromisesRef.current.set(item.id, promise);
    return promise;
  };

  const enqueueImageFiles = (files: File[]) => {
    if (files.length === 0) return;

    setFormError('');
    const rejectedErrors: string[] = [];
    const acceptedEntries: ProductPhotoItem[] = [];

    files.forEach((file, idx) => {
      const validationErr = validateImageUploadFile(file);
      if (validationErr) {
        rejectedErrors.push(validationErr);
        return;
      }
      const controller = new AbortController();
      const previewUrl = URL.createObjectURL(file);
      acceptedEntries.push({
        id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        previewUrl,
        url: '',
        isExisting: false,
        status: 'preparing',
        progress: 5,
        originalSizeBytes: file.size,
        file,
        abortController: controller,
      });
    });

    if (rejectedErrors.length > 0) {
      const msg = rejectedErrors.join(' ');
      setFormError(msg);
      toast.error(msg);
    }

    if (acceptedEntries.length === 0) return;

    // Instant preview immediately; Continue & Save stay enabled while uploading in background
    commitPhotoItems((prev) => [...prev, ...acceptedEntries]);
    acceptedEntries.forEach((entry) => {
      void startUploadForPhotoItem(entry);
    });
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []) as File[];
    e.target.value = '';
    enqueueImageFiles(files);
  };

  const retryPhotoUpload = (photoId: string) => {
    const target = photoItemsRef.current.find((p) => p.id === photoId);
    if (!target || !target.file) return;
    const nextController = new AbortController();
    let restarted: ProductPhotoItem | null = null;
    commitPhotoItems((prev) =>
      prev.map((p) => {
        if (p.id !== photoId) return p;
        restarted = {
          ...p,
          status: 'preparing',
          progress: 5,
          errorCode: undefined,
          errorMessage: undefined,
          abortController: nextController,
        };
        return restarted;
      })
    );
    if (restarted) {
      void startUploadForPhotoItem(restarted);
    }
  };

  const moveImage = (fromIdx: number, toIdx: number) => {
    const len = photoItemsRef.current.length;
    if (toIdx < 0 || toIdx >= len || fromIdx === toIdx) return;
    commitPhotoItems((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
    setBrokenImgIndexes({});
  };

  const setAsPrimaryImage = (idx: number) => {
    if (idx <= 0 || idx >= photoItemsRef.current.length) return;
    moveImage(idx, 0);
  };

  const removeImage = (idx: number) => {
    const target = photoItemsRef.current[idx];
    if (!target) return;
    try {
      target.abortController?.abort();
    } catch {}
    uploadPromisesRef.current.delete(target.id);
    if (target.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(target.previewUrl);
    }
    if (!target.isExisting && (target.storagePath || target.thumbStoragePath)) {
      void deleteMediaObject(target.storagePath, target.thumbStoragePath);
    }
    commitPhotoItems((prev) => prev.filter((_, i) => i !== idx));
    setBrokenImgIndexes({});
  };

  const handleAutoGenerateSku = async () => {
    setIsSkuDirty(false);
    setStepErrors((prev) => ({ ...prev, sku: '' }));
    const reqSeq = ++skuLookupSeqRef.current;
    const { sku: syncSku } = getSyncFallbackNewProductSku({
      subBrand: formSubBrand,
      subBrands,
      companySettings,
      localProducts: products,
    });
    applyResolvedAutoSku(syncSku);
    try {
      const { sku } = await getNextAutoProductSku({
        subBrand: formSubBrand,
        subBrands,
        companySettings,
        localProducts: products,
      });
      if (reqSeq === skuLookupSeqRef.current) {
        applyResolvedAutoSku(sku);
      }
    } catch {
      // fallback already applied
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (wizardStep < 5 && !editModeProduct) {
      handleNextStep();
      return;
    }

    if (submitInFlightRef.current || submitting || waitingForUploads) return;
    setFormError('');
    setFormSuccess('');
    setDuplicateConflict(null);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setIsOffline(true);
      setFormError('You are offline — product is NOT saved yet. Reconnect and press Submit once.');
      return;
    }

    const step1Check = validateStepWithResult(1);
    if (!step1Check.valid) {
      setFormError('Please complete Step 1 with valid details before saving.');
      setWizardStep(1);
      window.setTimeout(() => triggerFieldShake(step1Check.errors), 50);
      return;
    }
    const step2Check = validateStepWithResult(2);
    if (!step2Check.valid) {
      setFormError('Please complete Step 2 pricing details before saving.');
      setWizardStep(2);
      window.setTimeout(() => triggerFieldShake(step2Check.errors), 50);
      return;
    }
    const step3Check = validateStepWithResult(3);
    if (!step3Check.valid) {
      setFormError('Please complete Step 3 variants & stock before saving.');
      setWizardStep(3);
      window.setTimeout(() => triggerFieldShake(step3Check.errors), 50);
      return;
    }
    const rawSku = formSku.trim().toUpperCase();
    const isAutoGeneratedNewSku = !editModeProduct && !isSkuDirty && isNewFormatProductSku(rawSku);
    let finalSku = rawSku;
    let workingVariants = formVariants;

    if (isAutoGeneratedNewSku) {
      // If background sync updated `products` while user filled out steps 2-5, quietly advance past local collisions
      const takenLocalSkus = new Set<string>();
      for (const p of products) {
        if (p.archived) continue;
        if (p.sku) takenLocalSkus.add(p.sku.trim().toUpperCase());
        if (Array.isArray(p.variants)) {
          p.variants.forEach((v) => {
            if (v.variantSku) takenLocalSkus.add(v.variantSku.trim().toUpperCase());
          });
        }
      }
      let seq = Number(finalSku.slice(1));
      const letter = finalSku[0];
      let guard = 0;
      while (takenLocalSkus.has(finalSku) && guard < 500) {
        seq += 1;
        guard += 1;
        const nextCandidate = formatNewProductSku(letter, seq);
        workingVariants = workingVariants.map((v, idx) => {
          const curVar = String(v.variantSku || '').trim().toUpperCase();
          if (
            !curVar ||
            curVar === resolveVariantSkuFallback(finalSku, idx) ||
            curVar === `${finalSku}-V${idx + 1}`
          ) {
            return { ...v, variantSku: resolveVariantSkuFallback(nextCandidate, idx) };
          }
          return v;
        });
        finalSku = nextCandidate;
      }
    } else {
      const existingSkuMatch = products.find(
        (p) =>
          (!editModeProduct || p.id !== editModeProduct.id) &&
          !p.archived &&
          ((p.sku || '').trim().toUpperCase() === finalSku ||
            (Array.isArray(p.variants) &&
              p.variants.some((v) => (v.variantSku || '').trim().toUpperCase() === finalSku)))
      );
      if (existingSkuMatch) {
        setDuplicateConflict({
          productId: existingSkuMatch.id,
          productName: existingSkuMatch.name || '',
          kind: 'sku',
          value: finalSku,
        });
        setFormError(
          `A product with this SKU already exists: ${finalSku}${existingSkuMatch.name ? ` ("${existingSkuMatch.name}")` : ''}.`
        );
        setWizardStep(1);
        return;
      }
    }

    // Check variant SKU collisions locally (in addition to server-side transaction index enforcement)
    const seenVariantSkus = new Set<string>();
    for (let vi = 0; vi < workingVariants.length; vi += 1) {
      const v = workingVariants[vi];
      const vSku = (v.variantSku || '').trim().toUpperCase() || resolveVariantSkuFallback(finalSku, vi);
      if (seenVariantSkus.has(vSku)) {
        setFormError(`Duplicate variant SKU inside this form: ${vSku}. Each variant must have a unique SKU.`);
        setWizardStep(3);
        return;
      }
      seenVariantSkus.add(vSku);

      if (!isAutoGeneratedNewSku) {
        const otherProdMatch = products.find(
          (p) =>
            (!editModeProduct || p.id !== editModeProduct.id) &&
            !p.archived &&
            ((p.sku || '').trim().toUpperCase() === vSku ||
              (Array.isArray(p.variants) &&
                p.variants.some((ov) => (ov.variantSku || '').trim().toUpperCase() === vSku)))
        );
        if (otherProdMatch) {
          setDuplicateConflict({
            productId: otherProdMatch.id,
            productName: otherProdMatch.name || '',
            kind: 'sku',
            value: vSku,
          });
          setFormError(
            `A product with this SKU already exists: ${vSku}${otherProdMatch.name ? ` ("${otherProdMatch.name}")` : ''}.`
          );
          setWizardStep(3);
          return;
        }
      }
    }

    for (const v of formVariants) {
      if (v.inactive) continue;
      const cleanColor = normalizeAttributeName(v.color);
      const cleanModel = normalizeAttributeName(v.model);
      const existingV = editModeProduct?.variants?.find(
        (ev) => ev.id === v.id || (ev.color === cleanColor && ev.model === cleanModel)
      );
      const reservedQty = Number(existingV?.reservedQty ?? v.reservedQty) || 0;
      if (Number(v.stock) < reservedQty) {
        setFormError(
          `Variant "${cleanColor} / ${cleanModel}" has ${reservedQty} pcs reserved for Pre-Orders and cannot go below ${reservedQty}.`
        );
        setWizardStep(3);
        return;
      }
    }

    // Block only failed photos; if background uploads are still running, wait cleanly for them
    const currentFailed = photoItemsRef.current.filter((p) => p.status === 'failed');
    if (currentFailed.length > 0) {
      setFormError(
        `${currentFailed.length} photo(s) failed to upload (${currentFailed[0].errorCode || 'error'}). Please Retry or Remove the failed photo(s) before saving.`
      );
      setWizardStep(4);
      return;
    }

    const pendingPromises = Array.from(uploadPromisesRef.current.values());
    if (pendingPromises.length > 0) {
      setWaitingForUploads(true);
      try {
        await Promise.all(pendingPromises);
      } finally {
        setWaitingForUploads(false);
      }
    }

    const postWaitFailed = photoItemsRef.current.filter((p) => p.status === 'failed');
    if (postWaitFailed.length > 0) {
      setFormError(
        `${postWaitFailed.length} photo(s) failed to upload (${postWaitFailed[0].errorCode || 'error'}). Please Retry or Remove the failed photo(s) before saving.`
      );
      setWizardStep(4);
      return;
    }

    // Synchronous mutex prevents rapid double-clicks before React state updates
    if (submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    setSubmitting(true);
    setSlowWriteWarning(false);
    if (slowWriteTimerRef.current) {
      clearTimeout(slowWriteTimerRef.current);
    }
    slowWriteTimerRef.current = setTimeout(() => {
      setSlowWriteWarning(true);
    }, 4000);

    let finalStatus: 'pending_review' | 'approved' | 'rejected' = 'approved';
    if (isPendingEditContext) {
      finalStatus = 'pending_review';
    } else if (!isSuperAdmin) {
      finalStatus = 'pending_review';
    } else {
      finalStatus = 'approved';
    }

    const generatedInSession = new Set<string>();
    const isNewSkuFormat = isNewFormatProductSku(finalSku);
    const needsMigration = (val: string | undefined, originalSku?: string): boolean => {
      if (!val || !val.trim()) return true;
      if (isNewSkuFormat) {
        return false;
      }
      if (originalSku && val === originalSku) return true;
      if (val.includes('-') && val.length > 10) return true;
      if (!val.includes('-')) return true;
      return false;
    };

    const effectiveSubBrand =
      normalizeSubBrandCode(formSubBrand) && !isLegacySatCode(formSubBrand)
        ? normalizeSubBrandCode(formSubBrand)
        : defaultSellingSubBrand;
    const skuBrandPrefix =
      resolveSubBrandMeta(effectiveSubBrand, subBrands, companySettings)?.skuPrefix ||
      effectiveSubBrand;

    let mainBarcodeValue = editModeProduct?.barcodeValue;
    if (needsMigration(mainBarcodeValue, finalSku)) {
      mainBarcodeValue = getUniqueBarcodeValue(skuBrandPrefix, products, generatedInSession);
      generatedInSession.add(mainBarcodeValue);
    }

    const effectiveCostPrice = hideCostFields
      ? Number(editModeProduct?.costPrice ?? 0)
      : Number(formCostPrice || 0);
    const effectiveSellingPrice = Number(formSellingPrice || 0);

    const updatedVariants: Variant[] = workingVariants.map((v, idx) => {
      const cleanColor = normalizeAttributeName(v.color) || 'Default';
      const cleanModel = normalizeAttributeName(v.model) || 'Standard';
      const cleanNote = normalizeAttributeName(v.variantNote);
      const vColorCode = cleanColor.toUpperCase().replace(/[^A-Z0-9]/g, '-').replace(/-+/g, '-');
      const vModelCode = cleanModel.toUpperCase().replace(/[^A-Z0-9]/g, '-').replace(/-+/g, '-');
      const oldLongBarcodeValue = `${finalSku}-${vColorCode}-${vModelCode}`;

      const existingV = editModeProduct?.variants?.find(
        (ev) => ev.id === v.id || (ev.color === cleanColor && ev.model === cleanModel)
      );
      let vBarcodeValue = v.barcodeValue || existingV?.barcodeValue;

      if (
        needsMigration(vBarcodeValue, oldLongBarcodeValue) ||
        needsMigration(vBarcodeValue, finalSku)
      ) {
        vBarcodeValue = getUniqueBarcodeValue(skuBrandPrefix, products, generatedInSession);
        generatedInSession.add(vBarcodeValue);
      }

      const inherits = v.sameAsProductPrice !== false;
      const resolvedSell = inherits
        ? effectiveSellingPrice
        : Math.max(0, Number(v.sellingPrice ?? effectiveSellingPrice) || 0);
      const resolvedCost = hideCostFields
        ? Number(existingV?.costPrice ?? effectiveCostPrice)
        : inherits
        ? effectiveCostPrice
        : Math.max(0, Number(v.costPrice ?? effectiveCostPrice) || 0);

      const preservedReserved = Number(existingV?.reservedQty ?? v.reservedQty) || 0;
      const vSku = (v.variantSku || '').trim().toUpperCase() || resolveVariantSkuFallback(finalSku, idx);
      // Omit Viewer price keys completely when blank (never write undefined or null)
      const viewerCheck = canManageViewerPrices
        ? validateViewerPrices(v.firstPrice, v.lastPrice)
        : null;
      const keptFirstPrice = canManageViewerPrices
        ? viewerCheck!.firstPrice
        : typeof existingV?.firstPrice === 'number' && Number.isFinite(existingV.firstPrice) && existingV.firstPrice >= 0
          ? existingV.firstPrice
          : null;
      const keptLastPrice = canManageViewerPrices
        ? viewerCheck!.lastPrice
        : typeof existingV?.lastPrice === 'number' && Number.isFinite(existingV.lastPrice) && existingV.lastPrice >= 0
          ? existingV.lastPrice
          : null;

      const builtVariant: Variant = {
        ...v,
        color: cleanColor,
        model: cleanModel,
        ...(cleanNote ? { variantNote: cleanNote } : { variantNote: undefined }),
        variantSku: vSku,
        sameAsProductPrice: inherits,
        sellingPrice: resolvedSell,
        costPrice: resolvedCost,
        ...(v.reorderThreshold !== undefined && v.reorderThreshold !== null && String(v.reorderThreshold) !== ''
          ? { reorderThreshold: Math.max(0, Number(v.reorderThreshold) || 0) }
          : { reorderThreshold: undefined }),
        ...(v.inactive ? { inactive: true } : { inactive: undefined }),
        stock: v.inactive ? 0 : Math.max(0, Number(v.stock) || 0),
        ...(preservedReserved > 0 ? { reservedQty: preservedReserved } : {}),
        barcodeValue: vBarcodeValue,
      };
      delete builtVariant.firstPrice;
      delete builtVariant.lastPrice;
      if (keptFirstPrice !== null) builtVariant.firstPrice = keptFirstPrice;
      if (keptLastPrice !== null) builtVariant.lastPrice = keptLastPrice;
      return builtVariant;
    });

    const finalizedPhotos = photoItemsRef.current.filter((p) => p.status === 'done' && p.url);
    const cleanImages = finalizedPhotos.map((p) => p.url);
    const cleanThumbs = finalizedPhotos.map((p) => p.thumbUrl || imgUrl(p.url, 'thumb'));
    const cleanPublicIds = finalizedPhotos
      .map((p) => p.publicId)
      .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
    const nowTs = Date.now();

    const basePayload: Omit<Product, 'id'> = {
      name: formName.trim(),
      sku: finalSku,
      description: formDescription.trim(),
      notes: formNotes.trim(),
      category: formMainCategory || '',
      mainCategory: formMainCategory || '',
      subCategory: formSubCategory || '',
      childCategory: formChildCategory || '',
      brand: formBrand || '',
      subBrand: effectiveSubBrand,
      subBrandId: effectiveSubBrand,
      costPrice: effectiveCostPrice,
      sellingPrice: effectiveSellingPrice,
      reorderThreshold: Number(formReorderThreshold || 0),
      images: cleanImages,
      imageUrls: cleanImages,
      ...(cleanThumbs.length > 0 || (editModeProduct?.imageThumbs?.length ?? 0) > 0
        ? { imageThumbs: cleanThumbs }
        : {}),
      ...(cleanPublicIds.length > 0 || (editModeProduct?.imagePublicIds?.length ?? 0) > 0
        ? { imagePublicIds: cleanPublicIds }
        : {}),
      variants: updatedVariants,
      archived: false,
      createdAt: editModeProduct ? editModeProduct.createdAt : nowTs,
      barcodeValue: mainBarcodeValue,
      status: finalStatus,
      rejectionReason:
        finalStatus === 'pending_review' ? '' : editModeProduct?.rejectionReason || '',
      createdById: editModeProduct?.createdById || user?.id || '',
      createdBy: editModeProduct?.createdBy || user?.name || 'Unknown',
      submittedBy: editModeProduct?.submittedBy || {
        uid: user?.id || '',
        name: user?.name || 'Unknown',
        role: user?.role || 'staff',
        ...(user?.photoUrl ? { photoUrl: user.photoUrl } : {}),
      },
      submittedAt: editModeProduct?.submittedAt || editModeProduct?.createdAt || nowTs,
      ...(editModeProduct?.reservedQty !== undefined
        ? { reservedQty: editModeProduct.reservedQty }
        : {}),
      ...(editModeProduct?.reservedForPreOrders
        ? { reservedForPreOrders: editModeProduct.reservedForPreOrders }
        : {}),
    };

    try {
      let targetProductId = editModeProduct?.id || '';
      let successMsg = '';
      let nextEditHistory: ProductEditHistoryEntry[] = [];

      if (editModeProduct) {
        const changes = buildProductFieldDiff(editModeProduct, basePayload, canViewCost);
        const existingHistory: ProductEditHistoryEntry[] = Array.isArray(
          editModeProduct.editHistory
        )
          ? editModeProduct.editHistory
          : [];
        const isResubmission = editModeProduct.status === 'rejected' && finalStatus === 'pending_review';
        const historyEntry: ProductEditHistoryEntry = {
          id: `eh-${nowTs}-${Math.random().toString(36).slice(2, 6)}`,
          editedByUid: user?.id || '',
          editedByName: user?.name || 'Operator',
          editedByRole: user?.role || 'staff',
          editedAt: nowTs,
          action: isResubmission ? 'resubmitted' : 'edited',
          changes,
        };
        nextEditHistory = [...existingHistory, historyEntry];

        await updateProduct(editModeProduct.id, {
          ...basePayload,
          editHistory: nextEditHistory,
        });

        successMsg =
          finalStatus === 'pending_review'
            ? isResubmission
              ? 'Product updated and resubmitted for approval.'
              : 'Changes saved. Product remains pending until approved.'
            : 'Product details updated successfully!';
      } else {
        const initialHistory: ProductEditHistoryEntry = {
          id: `eh-${nowTs}`,
          editedByUid: user?.id || '',
          editedByName: user?.name || 'Operator',
          editedByRole: user?.role || 'staff',
          editedAt: nowTs,
          action: 'created',
          changes: [],
        };
        nextEditHistory = [initialHistory];

        if (!formSessionIdRef.current) {
          formSessionIdRef.current = generateProductIdempotencyId();
        }
        const saveRes = await saveNewProductWithSkuRetry({
          product: {
            ...basePayload,
            editHistory: nextEditHistory,
          },
          userId: user?.id || '',
          userName: user?.name || 'Operator',
          idempotencyId: formSessionIdRef.current,
          autoGeneratedSku: isAutoGeneratedNewSku,
          maxRetries: 3,
        });
        targetProductId = saveRes.productId;
        basePayload.sku = saveRes.savedSku;
        basePayload.variants = saveRes.savedVariants;

        if (finalStatus === 'pending_review') {
          await addNotification({
            type: 'pending_approval',
            title: 'New Product Pending Approval',
            message: `${user?.name || 'Staff'} submitted "${basePayload.name}" (SKU: ${basePayload.sku}) for review.`,
            targetScreen: 'products',
            subAction: 'pending',
            targetId: targetProductId,
            subBrand: effectiveSubBrand,
            forRoles: ['superadmin', 'admin'],
          });
        }

        successMsg =
          finalStatus === 'pending_review'
            ? 'New product submitted for review and approval!'
            : 'New product published to catalog!';
      }

      setFormSuccess(successMsg);
      photoItemsRef.current.forEach((p) => {
        if (p.previewUrl.startsWith('blob:')) {
          URL.revokeObjectURL(p.previewUrl);
        }
      });
      const savedProduct =
        findProductInLocalCaches(targetProductId) ||
        normalizeProduct(targetProductId, {
          ...(editModeProduct || {}),
          ...basePayload,
          editHistory: nextEditHistory,
        });
      onSaved?.({
        message: successMsg,
        productId: targetProductId,
        status: finalStatus,
        product: savedProduct,
        isNew: !editModeProduct,
      });
      formSessionIdRef.current = '';
      if (slowWriteTimerRef.current) {
        clearTimeout(slowWriteTimerRef.current);
        slowWriteTimerRef.current = null;
      }
      setSlowWriteWarning(false);
      submitInFlightRef.current = false;
      setSubmitting(false);
      onClose();
    } catch (err: any) {
      console.error(err);
      if (slowWriteTimerRef.current) {
        clearTimeout(slowWriteTimerRef.current);
        slowWriteTimerRef.current = null;
      }
      setSlowWriteWarning(false);
      submitInFlightRef.current = false;
      if (isDuplicateProductKeyError(err)) {
        setDuplicateConflict({
          productId: err.existingProductId,
          productName: err.existingProductName,
          kind: err.kind,
          value: err.value,
        });
        setFormError(err.message);
        if (err.kind === 'sku') setWizardStep(1);
      } else {
        setFormError(err?.message || 'Product not saved yet — failed to save product record. Please check connection and retry.');
      }
      setSubmitting(false);
    }
  };

  const profitValue = Number(formSellingPrice || 0) - Number(formCostPrice || 0);
  const marginPercent =
    Number(formSellingPrice) > 0
      ? Math.round((profitValue / Number(formSellingPrice)) * 100)
      : 0;

  const stepClass = stepDirection === 'back' ? 'pfm-step-back' : 'pfm-step-forward';
  const stepLabels = ['Basic Info', 'Pricing', 'Variants', 'Photos', 'Review'];
  const stepTitlesMobile = [
    'Basic Info',
    'Pricing & Thresholds',
    'Variants & Stock',
    'Photos & Barcode',
    'Review & Save',
  ];
  const progressPercent = ((wizardStep - 1) / 4) * 100;
  const maxProgressPercent = ((wizardMaxStep - 1) / 4) * 100;
  const displayProgressPercent = Math.max(progressPercent, maxProgressPercent);

  const reviewCategoryPath = formatReviewCategoryPath({
    mainCategory: formMainCategory,
    subCategory: formSubCategory,
    childCategory: formChildCategory,
  });

  if (typeof document === 'undefined') return null;

  return createPortal(
    <ErrorBoundary
      compact
      overlayFallback
      fallbackTitle="দুঃখিত, পণ্য ফর্মটি দেখানো যায়নি"
      onReset={onClose}
      onClose={onClose}
    >
    <div
      data-product-form-modal="true"
      className="pfm-backdrop fixed inset-0 z-[80] flex items-center justify-center p-3 sm:p-5"
      onClick={() => {
        if (!submitting && !showDiscardConfirm && !archiveVariantConfirm) {
          handleCancelForm();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pfm-modal-title"
        tabIndex={-1}
        className="pfm-shell relative w-full max-w-[760px] max-h-[calc(100vh-24px)] sm:max-h-[90vh] rounded-[24px] flex flex-col overflow-hidden focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Header + Stepper */}
        <div className="pfm-header shrink-0 px-5 sm:px-6 pt-4 pb-3">
          <div className="flex justify-between items-center gap-3">
            <div className="min-w-0">
              <h2
                id="pfm-modal-title"
                className="text-[16px] sm:text-[17px] font-bold tracking-tight text-[var(--color-text-primary)] truncate"
              >
                {editModeProduct
                  ? isPendingEditContext
                    ? 'Edit Pending Product'
                    : 'Edit Catalog Product'
                  : 'Register New Product'}
              </h2>
              <p className="text-[12px] text-[var(--color-text-muted)] mt-0.5 truncate">
                {isPendingEditContext
                  ? 'Saving keeps status pending until approved.'
                  : `${editModeProduct ? 'Update' : 'Complete'} the 5 steps below to save this product.`}
              </p>
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={handleCancelForm}
              aria-label="Close modal"
              title="Close (Esc)"
              className="size-9 shrink-0 rounded-xl flex items-center justify-center border border-[var(--pfm-card-border)] bg-[var(--pfm-card-bg)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--pfm-gold-border)] cursor-pointer transition-colors disabled:opacity-40"
            >
              <X size={18} />
            </button>
          </div>

          {/* Desktop Step Indicator (sticky inside header) */}
          <div className="hidden sm:block mt-4 px-2">
            <div className="flex items-start justify-between relative">
              <div
                className="absolute top-[15px] left-7 right-7 h-[2px] rounded-full z-0"
                style={{ backgroundColor: 'var(--pfm-step-track)' }}
              />
              <div
                className="absolute top-[15px] left-7 h-[2px] rounded-full z-0 transition-all duration-300"
                style={{
                  width: `calc((100% - 3.5rem) * ${displayProgressPercent / 100})`,
                  backgroundColor: 'var(--pfm-gold)',
                }}
              />
              {[1, 2, 3, 4, 5].map((step) => {
                const isCompleted = step < wizardStep || (Boolean(editModeProduct) && wizardMaxStep >= step && step !== wizardStep);
                const isActive = step === wizardStep;
                const isSelectable = step <= wizardMaxStep;

                return (
                  <button
                    key={step}
                    type="button"
                    disabled={!isSelectable}
                    onClick={() => handleJumpToStep(step)}
                    aria-current={isActive ? 'step' : undefined}
                    className={`relative z-10 flex flex-col items-center min-w-[64px] transition-transform ${
                      isSelectable ? 'cursor-pointer hover:scale-[1.03]' : 'cursor-not-allowed'
                    }`}
                  >
                    <div
                      className={`rounded-full flex items-center justify-center font-bold transition-all duration-200 ${
                        isActive
                          ? 'size-8 text-[13px] ring-4 shadow-sm'
                          : 'size-7 mt-0.5 text-[12px]'
                      }`}
                      style={
                        isActive
                          ? {
                              backgroundColor: 'var(--pfm-gold)',
                              color: '#0f172b',
                              border: '2px solid var(--pfm-gold)',
                              boxShadow: '0 0 0 4px rgba(212, 175, 55, 0.22)',
                            }
                          : isCompleted
                          ? {
                              backgroundColor: 'var(--pfm-gold)',
                              color: '#0f172b',
                              border: '1.5px solid var(--pfm-gold)',
                            }
                          : {
                              backgroundColor: 'var(--pfm-step-idle-bg)',
                              color: 'var(--pfm-step-idle-text)',
                              border: '1.5px solid var(--pfm-step-idle-border)',
                            }
                      }
                    >
                      {isCompleted ? <Check size={14} strokeWidth={3} /> : step}
                    </div>
                    <span
                      className={`text-[12px] mt-1.5 whitespace-nowrap ${
                        isActive
                          ? 'font-bold text-[var(--color-text-primary)]'
                          : isCompleted
                          ? 'font-semibold text-[var(--pfm-gold-text)]'
                          : 'font-medium text-[var(--pfm-step-idle-text)]'
                      }`}
                    >
                      {stepLabels[step - 1]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Mobile Step Indicator */}
          <div className="sm:hidden mt-3 space-y-1.5">
            <div className="flex justify-between items-center text-[12px] font-semibold">
              <span className="text-[var(--color-text-primary)]">
                Step {wizardStep} of 5 · {stepTitlesMobile[wizardStep - 1]}
              </span>
              <span className="font-mono tabular-nums text-[var(--pfm-gold-text)]">
                {Math.round((wizardStep / 5) * 100)}%
              </span>
            </div>
            <div
              className="h-1.5 w-full rounded-full overflow-hidden"
              style={{ backgroundColor: 'var(--pfm-step-track)' }}
            >
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${(wizardStep / 5) * 100}%`,
                  backgroundColor: 'var(--pfm-gold)',
                }}
              />
            </div>
          </div>
        </div>

        {/* Scrollable Middle Content */}
        <div
          ref={bodyScrollRef}
          className="pfm-scroll flex-1 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4 sm:py-5"
        >
          <form id="pfm-product-form" onSubmit={handleFormSubmit} className="space-y-4">
            {isOffline && (
              <div
                className="p-3 rounded-xl text-[12.5px] font-semibold flex items-start gap-2 border"
                style={{
                  backgroundColor: 'var(--pfm-warning-bg)',
                  borderColor: 'var(--pfm-warning-border)',
                  color: 'var(--pfm-warning-text)',
                }}
              >
                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                <span>
                  You are offline — changes are <strong>not saved yet</strong>. Reconnect before submitting.
                </span>
              </div>
            )}

            {submitting && slowWriteWarning && (
              <div
                className="p-3 rounded-xl text-[12.5px] font-semibold flex items-start gap-2 border"
                style={{
                  backgroundColor: 'var(--pfm-warning-bg)',
                  borderColor: 'var(--pfm-warning-border)',
                  color: 'var(--pfm-warning-text)',
                }}
              >
                <Loader2 size={15} className="shrink-0 mt-0.5 animate-spin" />
                <span>
                  Slow connection — <strong>not saved yet</strong>. Keep this form open and wait for confirmation.
                </span>
              </div>
            )}

            {formError && (
              <div className="bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] p-3 rounded-xl text-[12.5px] font-semibold flex flex-col gap-1.5">
                <div className="flex items-start gap-2">
                  <AlertCircle size={15} className="shrink-0 mt-0.5" />
                  <span>{formError}</span>
                </div>
                {duplicateConflict?.productId && onViewExistingProduct && (
                  <div className="pl-6">
                    <button
                      type="button"
                      onClick={() => onViewExistingProduct(duplicateConflict.productId)}
                      className="inline-flex items-center gap-1.5 text-[12px] font-bold underline text-[var(--color-danger-text)] hover:opacity-80 cursor-pointer"
                    >
                      <ExternalLink size={13} />
                      <span>
                        View existing product
                        {duplicateConflict.productName ? ` ("${duplicateConflict.productName}")` : ''}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {formSuccess && (
              <div className="bg-[var(--color-success-bg)] border border-[var(--color-success-border)] text-[var(--color-success-text)] p-3 rounded-xl text-[12.5px] font-semibold flex items-center gap-2">
                <Check size={15} className="shrink-0" />
                <span>{formSuccess}</span>
              </div>
            )}

            {/* STEP 1: BASIC INFO */}
            {wizardStep === 1 && (
              <div
                key="step-1"
                className={`pfm-section rounded-2xl p-4 sm:p-5 space-y-4 ${stepClass}`}
              >
                <div
                  data-pfm-field="name"
                  className={shakingField === 'name' ? 'pfm-shake' : ''}
                >
                  <label htmlFor="pfm-name" className="pfm-label">
                    Product Display Name <span className="text-rose-500 dark:text-rose-400">*</span>
                  </label>
                  <input
                    id="pfm-name"
                    ref={firstFieldRef}
                    type="text"
                    value={formName}
                    onChange={(e) => {
                      setFormName(e.target.value);
                      if (stepErrors.name) setStepErrors((prev) => ({ ...prev, name: '' }));
                    }}
                    placeholder="e.g. Realme Neo 8 5G Anti-Shock Back Cover"
                    className={`pfm-input py-2.5 px-3.5 ${stepErrors.name ? 'pfm-input-error' : ''}`}
                    aria-invalid={Boolean(stepErrors.name)}
                  />
                  {stepErrors.name && (
                    <p className="text-[12px] font-medium mt-1" style={{ color: 'var(--pfm-danger-text)' }}>
                      {stepErrors.name}
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div
                    data-pfm-field="subBrand"
                    className={shakingField === 'subBrand' ? 'pfm-shake' : ''}
                  >
                    <label htmlFor="pfm-subbrand" className="pfm-label">
                      Selling Sub-Brand <span className="text-rose-500 dark:text-rose-400">*</span>
                    </label>
                    <select
                      id="pfm-subbrand"
                      value={formSubBrand}
                      onChange={(e) => {
                        setFormSubBrand(e.target.value);
                        if (stepErrors.subBrand) setStepErrors((prev) => ({ ...prev, subBrand: '' }));
                      }}
                      className={`pfm-input py-2.5 px-3 cursor-pointer ${stepErrors.subBrand ? 'pfm-input-error' : ''}`}
                      aria-invalid={Boolean(stepErrors.subBrand)}
                    >
                      {isLegacySatCode(formSubBrand) && (
                        <option value="SAT" disabled>
                          Legacy (SAT) — Assign Selling Sub-Brand
                        </option>
                      )}
                      {!formSubBrand && (
                        <option value="">-- Select Selling Sub-Brand --</option>
                      )}
                      {activeSellingSubBrands.map((sb) => (
                        <option key={sb.shortCode} value={sb.shortCode}>
                          {sb.name} ({sb.shortCode})
                        </option>
                      ))}
                      {editModeProduct?.subBrand &&
                        !isLegacySatCode(editModeProduct.subBrand) &&
                        !activeSellingSubBrands.some(
                          (s) => s.shortCode === normalizeSubBrandCode(editModeProduct.subBrand)
                        ) && (
                          <option value={normalizeSubBrandCode(editModeProduct.subBrand)}>
                            {formatBrandBadgeMeta(editModeProduct.subBrand, subBrands, companySettings).label}
                          </option>
                        )}
                    </select>
                    {isLegacySatCode(editModeProduct?.subBrand) && (
                      <p className="text-[11.5px] font-medium mt-1" style={{ color: 'var(--pfm-warning-text)' }}>
                        Parent company SAT does not sell directly. Pick a selling sub-brand (existing SKU &amp; barcode stay unchanged).
                      </p>
                    )}
                    {stepErrors.subBrand && (
                      <p className="text-[12px] font-medium mt-1" style={{ color: 'var(--pfm-danger-text)' }}>
                        {stepErrors.subBrand}
                      </p>
                    )}
                  </div>

                  <div
                    data-pfm-field="sku"
                    className={shakingField === 'sku' ? 'pfm-shake' : ''}
                  >
                    <label htmlFor="pfm-sku" className="pfm-label">
                      SKU Code <span className="text-rose-500 dark:text-rose-400">*</span>
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        id="pfm-sku"
                        type="text"
                        value={formSku}
                        onChange={(e) => {
                          setFormSku(e.target.value);
                          setIsSkuDirty(true);
                          if (stepErrors.sku) setStepErrors((prev) => ({ ...prev, sku: '' }));
                        }}
                        placeholder={formatNewProductSku(
                          resolveSubBrandSkuLetter(formSubBrand, subBrands, companySettings),
                          1
                        )}
                        className={`pfm-input flex-1 min-w-0 py-2.5 px-3 font-mono uppercase ${
                          stepErrors.sku ? 'pfm-input-error' : ''
                        }`}
                        aria-invalid={Boolean(stepErrors.sku)}
                      />
                      <button
                        type="button"
                        onClick={handleAutoGenerateSku}
                        title="Auto-generate SKU"
                        aria-label="Auto-generate SKU"
                        className="px-3 shrink-0 rounded-xl font-semibold cursor-pointer transition-colors"
                        style={{ backgroundColor: 'var(--pfm-gold)', color: '#0f172b' }}
                      >
                        <Settings size={15} />
                      </button>
                    </div>
                    {stepErrors.sku && (
                      <p className="text-[12px] font-medium mt-1" style={{ color: 'var(--pfm-danger-text)' }}>
                        {stepErrors.sku}
                      </p>
                    )}
                  </div>

                  <div
                    data-pfm-field="mainCategory"
                    className={shakingField === 'mainCategory' ? 'pfm-shake' : ''}
                  >
                    <label htmlFor="pfm-main-cat" className="pfm-label">
                      Main Category <span className="text-rose-500 dark:text-rose-400">*</span>
                    </label>
                    <select
                      id="pfm-main-cat"
                      value={formMainCategory}
                      onChange={(e) => {
                        const val = e.target.value;
                        setFormMainCategory(val);
                        setFormSubCategory('');
                        setFormChildCategory('');
                        setFormCategory(val);
                        if (stepErrors.mainCategory) setStepErrors((prev) => ({ ...prev, mainCategory: '' }));
                      }}
                      className={`pfm-input py-2.5 px-3 cursor-pointer ${
                        stepErrors.mainCategory ? 'pfm-input-error' : ''
                      }`}
                      aria-invalid={Boolean(stepErrors.mainCategory)}
                    >
                      <option value="">-- Select Main --</option>
                      {categories
                        .filter((c) => c.level === 'main' || !c.level)
                        .map((c) => (
                          <option key={c.id} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                    </select>
                    {stepErrors.mainCategory && (
                      <p className="text-[12px] font-medium mt-1" style={{ color: 'var(--pfm-danger-text)' }}>
                        {stepErrors.mainCategory}
                      </p>
                    )}
                  </div>

                  <div
                    data-pfm-field="brand"
                    className={shakingField === 'brand' ? 'pfm-shake' : ''}
                  >
                    <label htmlFor="pfm-brand" className="pfm-label">
                      Brand {brands.length > 0 && <span className="text-rose-500 dark:text-rose-400">*</span>}
                    </label>
                    <select
                      id="pfm-brand"
                      value={formBrand}
                      onChange={(e) => {
                        setFormBrand(e.target.value);
                        if (stepErrors.brand) setStepErrors((prev) => ({ ...prev, brand: '' }));
                      }}
                      className={`pfm-input py-2.5 px-3 cursor-pointer ${stepErrors.brand ? 'pfm-input-error' : ''}`}
                      aria-invalid={Boolean(stepErrors.brand)}
                    >
                      <option value="">-- Select Brand --</option>
                      {formBrand && !brands.some((b) => b.name === formBrand) && (
                        <option value={formBrand}>{formBrand}</option>
                      )}
                      {brands.map((b) => (
                        <option key={b.id} value={b.name}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                    {stepErrors.brand && (
                      <p className="text-[12px] font-medium mt-1" style={{ color: 'var(--pfm-danger-text)' }}>
                        {stepErrors.brand}
                      </p>
                    )}
                  </div>

                  <div
                    data-pfm-field="subCategory"
                    className={shakingField === 'subCategory' ? 'pfm-shake' : ''}
                  >
                    {(() => {
                      const mainParentId = categories.find(
                        (p) => p.name === formMainCategory && (p.level === 'main' || !p.level)
                      )?.id;
                      const availableSubCats = formMainCategory
                        ? categories.filter((c) => c.level === 'sub' && c.parentId === mainParentId)
                        : [];
                      return (
                        <>
                          <label htmlFor="pfm-sub-cat" className="pfm-label">
                            Sub Category {availableSubCats.length > 0 && <span className="text-rose-500 dark:text-rose-400">*</span>}
                          </label>
                          <select
                            id="pfm-sub-cat"
                            value={formSubCategory}
                            disabled={!formMainCategory}
                            onChange={(e) => {
                              setFormSubCategory(e.target.value);
                              setFormChildCategory('');
                              if (stepErrors.subCategory) setStepErrors((prev) => ({ ...prev, subCategory: '' }));
                            }}
                            className={`pfm-input py-2.5 px-3 disabled:cursor-not-allowed ${
                              !formMainCategory ? 'pfm-input-locked' : 'cursor-pointer'
                            } ${stepErrors.subCategory ? 'pfm-input-error' : ''}`}
                            aria-invalid={Boolean(stepErrors.subCategory)}
                          >
                            <option value="">
                              {formMainCategory
                                ? availableSubCats.length > 0
                                  ? '-- Select Sub --'
                                  : 'None (N/A)'
                                : 'আগে Main Category বাছুন'}
                            </option>
                            {availableSubCats.map((c) => (
                              <option key={c.id} value={c.name}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </>
                      );
                    })()}
                    {stepErrors.subCategory && (
                      <p className="text-[12px] font-medium mt-1" style={{ color: 'var(--pfm-danger-text)' }}>
                        {stepErrors.subCategory}
                      </p>
                    )}
                  </div>

                  <div
                    data-pfm-field="childCategory"
                    className={shakingField === 'childCategory' ? 'pfm-shake' : ''}
                  >
                    {(() => {
                      const mainParentId = categories.find(
                        (p) => p.name === formMainCategory && (p.level === 'main' || !p.level)
                      )?.id;
                      const subParentId = categories.find(
                        (s) => s.name === formSubCategory && s.level === 'sub' && s.parentId === mainParentId
                      )?.id;
                      const availableChildCats = formSubCategory
                        ? categories.filter((c) => c.level === 'child' && c.parentId === subParentId)
                        : [];
                      return (
                        <>
                          <label htmlFor="pfm-child-cat" className="pfm-label">
                            Child Category {availableChildCats.length > 0 && <span className="text-rose-500 dark:text-rose-400">*</span>}
                          </label>
                          <select
                            id="pfm-child-cat"
                            value={formChildCategory}
                            disabled={!formSubCategory}
                            onChange={(e) => {
                              setFormChildCategory(e.target.value);
                              if (stepErrors.childCategory) setStepErrors((prev) => ({ ...prev, childCategory: '' }));
                            }}
                            className={`pfm-input py-2.5 px-3 disabled:cursor-not-allowed ${
                              !formSubCategory ? 'pfm-input-locked' : 'cursor-pointer'
                            } ${stepErrors.childCategory ? 'pfm-input-error' : ''}`}
                            aria-invalid={Boolean(stepErrors.childCategory)}
                          >
                            <option value="">
                              {formSubCategory
                                ? availableChildCats.length > 0
                                  ? '-- Select Child --'
                                  : 'None (N/A)'
                                : 'আগে Sub Category বাছুন'}
                            </option>
                            {availableChildCats.map((c) => (
                              <option key={c.id} value={c.name}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                          {!formSubCategory && (
                            <p className="text-[11.5px] text-[var(--color-text-muted)] mt-1">
                              আগে Sub Category বাছুন
                            </p>
                          )}
                        </>
                      );
                    })()}
                    {stepErrors.childCategory && (
                      <p className="text-[12px] font-medium mt-1" style={{ color: 'var(--pfm-danger-text)' }}>
                        {stepErrors.childCategory}
                      </p>
                    )}
                  </div>
                </div>

                <div>
                  <label htmlFor="pfm-desc" className="pfm-label">
                    Description
                  </label>
                  <textarea
                    id="pfm-desc"
                    rows={2}
                    value={formDescription}
                    onChange={(e) => setFormDescription(e.target.value)}
                    placeholder="Material, compatibility, key product specifications..."
                    className="pfm-input py-2.5 px-3.5 resize-y"
                  />
                </div>

                <div>
                  <label htmlFor="pfm-notes" className="pfm-label">
                    Internal / Submission Notes
                  </label>
                  <textarea
                    id="pfm-notes"
                    rows={2}
                    value={formNotes}
                    onChange={(e) => setFormNotes(e.target.value)}
                    placeholder="Optional supplier note, packaging detail, or reviewer context..."
                    className="pfm-input py-2.5 px-3.5 resize-y"
                  />
                </div>
              </div>
            )}

            {/* STEP 2: PRICING & THRESHOLDS */}
            {wizardStep === 2 && (
              <div
                key="step-2"
                className={`pfm-section rounded-2xl p-4 sm:p-5 space-y-4 ${stepClass}`}
              >
                <div className={`grid grid-cols-1 ${hideCostFields ? '' : 'sm:grid-cols-2'} gap-3.5`}>
                  {!hideCostFields && (
                    <div
                      data-pfm-field="costPrice"
                      className={shakingField === 'costPrice' ? 'pfm-shake' : ''}
                    >
                      <label htmlFor="pfm-cost-price" className="pfm-label">
                        Default Purchase Price <span className="text-rose-500 dark:text-rose-400">*</span>
                      </label>
                      <div className={`pfm-input-group flex rounded-xl ${stepErrors.costPrice ? 'pfm-group-error' : ''}`}>
                        <span className="pfm-input-group-prefix inline-flex items-center rounded-l-xl px-3 text-[13.5px] font-mono font-semibold">
                          ৳
                        </span>
                        <input
                          id="pfm-cost-price"
                          type="number"
                          value={formCostPrice}
                          onChange={(e) => {
                            setFormCostPrice(e.target.value === '' ? '' : Number(e.target.value));
                            if (stepErrors.costPrice) setStepErrors((prev) => ({ ...prev, costPrice: '' }));
                          }}
                          placeholder="0"
                          className="pfm-input rounded-l-none py-2.5 px-3 font-mono tabular-nums"
                          aria-invalid={Boolean(stepErrors.costPrice)}
                        />
                      </div>
                      {stepErrors.costPrice && (
                        <p className="text-[12px] font-medium mt-1" style={{ color: 'var(--pfm-danger-text)' }}>
                          {stepErrors.costPrice}
                        </p>
                      )}
                    </div>
                  )}

                  <div
                    data-pfm-field="sellingPrice"
                    className={shakingField === 'sellingPrice' ? 'pfm-shake' : ''}
                  >
                    <label htmlFor="pfm-sell-price" className="pfm-label">
                      Default Selling Price <span className="text-rose-500 dark:text-rose-400">*</span>
                    </label>
                    <div className={`pfm-input-group flex rounded-xl ${stepErrors.sellingPrice ? 'pfm-group-error' : ''}`}>
                      <span className="pfm-input-group-prefix inline-flex items-center rounded-l-xl px-3 text-[13.5px] font-mono font-semibold">
                        ৳
                      </span>
                      <input
                        id="pfm-sell-price"
                        type="number"
                        value={formSellingPrice}
                        onChange={(e) => {
                          setFormSellingPrice(e.target.value === '' ? '' : Number(e.target.value));
                          if (stepErrors.sellingPrice) setStepErrors((prev) => ({ ...prev, sellingPrice: '' }));
                        }}
                        placeholder="0"
                        className="pfm-input rounded-l-none py-2.5 px-3 font-mono font-bold tabular-nums"
                        aria-invalid={Boolean(stepErrors.sellingPrice)}
                      />
                    </div>
                    {stepErrors.sellingPrice && (
                      <p className="text-[12px] font-medium mt-1" style={{ color: 'var(--pfm-danger-text)' }}>
                        {stepErrors.sellingPrice}
                      </p>
                    )}
                  </div>
                </div>

                {!hideCostFields && Number(formSellingPrice) > 0 && (
                  <div className="pfm-card rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-[13px]">
                    <div className="flex items-center gap-2">
                      <span className="text-[var(--color-text-muted)] font-medium">Profit:</span>
                      <span
                        className={`font-mono font-bold tabular-nums ${
                          profitValue >= 0 ? 'text-[var(--color-success-text)]' : 'text-[var(--color-danger-text)]'
                        }`}
                      >
                        ৳{profitValue.toLocaleString()}
                      </span>
                    </div>
                    <span
                      className={`px-2.5 py-0.5 rounded-lg font-mono text-[12px] font-bold tabular-nums ${
                        marginPercent > 0
                          ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border border-[var(--color-success-border)]'
                          : marginPercent < 0
                          ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)]'
                          : 'bg-[var(--pfm-card-bg)] text-[var(--color-text-primary)] border border-[var(--pfm-card-border)]'
                      }`}
                    >
                      {marginPercent}% {marginPercent > 0 ? 'Margin' : marginPercent < 0 ? 'Loss' : 'Break-even'}
                    </span>
                  </div>
                )}


                <div
                  data-pfm-field="reorderThreshold"
                  className={`max-w-[260px] ${shakingField === 'reorderThreshold' ? 'pfm-shake' : ''}`}
                >
                  <label htmlFor="pfm-reorder" className="pfm-label">
                    Default Reorder Alert Threshold (Units)
                  </label>
                  <input
                    id="pfm-reorder"
                    type="number"
                    value={formReorderThreshold}
                    onChange={(e) => {
                      setFormReorderThreshold(e.target.value === '' ? '' : Number(e.target.value));
                      if (stepErrors.reorderThreshold) setStepErrors((prev) => ({ ...prev, reorderThreshold: '' }));
                    }}
                    className={`pfm-input py-2.5 px-3.5 font-mono tabular-nums ${
                      stepErrors.reorderThreshold ? 'pfm-input-error' : ''
                    }`}
                  />
                  {stepErrors.reorderThreshold && (
                    <p className="text-[12px] font-medium mt-1" style={{ color: 'var(--pfm-danger-text)' }}>
                      {stepErrors.reorderThreshold}
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* STEP 3: VARIANTS & STOCK */}
            {wizardStep === 3 && (
              <div
                key="step-3"
                className={`pfm-section rounded-2xl p-4 sm:p-5 space-y-4 ${stepClass}`}
              >
                <div className="flex flex-wrap justify-between items-center gap-2 border-b border-[var(--pfm-card-border)] pb-3">
                  <div className="flex items-center gap-2.5">
                    <h3 className="text-[14px] font-bold text-[var(--color-text-primary)]">
                      Variants ({formVariants.filter((v) => !v.inactive).length})
                    </h3>
                    {onOpenAttributeManagement && (
                      <button
                        type="button"
                        onClick={onOpenAttributeManagement}
                        className="inline-flex items-center gap-1 text-[12px] font-semibold hover:underline cursor-pointer"
                        style={{ color: 'var(--pfm-gold-text)' }}
                      >
                        Manage Attributes <ExternalLink size={12} />
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {canManageViewerPrices && (
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => {
                            setBulkViewerError('');
                            setShowBulkViewerPopover((prev) => !prev);
                          }}
                          className="text-[11.5px] font-semibold px-2.5 py-1.5 rounded-xl flex items-center gap-1.5 border cursor-pointer transition-colors"
                          style={
                            showBulkViewerPopover
                              ? { backgroundColor: 'var(--pfm-gold-soft)', color: 'var(--pfm-gold-text)', borderColor: 'var(--pfm-gold)' }
                              : {
                                  backgroundColor: 'var(--pfm-card-elevated-bg)',
                                  color: 'var(--color-text-primary)',
                                  borderColor: 'var(--pfm-card-border)',
                                }
                          }
                        >
                          <Smartphone size={12} /> সব ভ্যারিয়েন্টে একই First/Last বসান
                        </button>
                        {showBulkViewerPopover && (
                          <div className="pfm-shell fixed sm:absolute right-3 sm:right-0 top-auto sm:top-full mt-2 w-[calc(100vw-24px)] max-w-[300px] sm:w-[290px] rounded-xl p-3.5 z-30 space-y-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[12px] font-bold text-[var(--color-text-primary)]">
                                সব ভ্যারিয়েন্টে First / Last Price
                              </span>
                              <button
                                type="button"
                                onClick={() => setShowBulkViewerPopover(false)}
                                className="p-0.5 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                                aria-label="Close"
                              >
                                <X size={13} />
                              </button>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <label className="text-[11px] font-semibold text-[var(--color-text-secondary)] block mb-1">
                                  First Price (৳)
                                </label>
                                <input
                                  type="number"
                                  min={0}
                                  placeholder="ফাঁকা"
                                  value={bulkApplyFirstPrice}
                                  onChange={(e) => {
                                    setBulkApplyFirstPrice(e.target.value);
                                    if (bulkViewerError) setBulkViewerError('');
                                  }}
                                  className="pfm-input py-1.5 px-2.5 text-[12px] font-mono tabular-nums"
                                />
                              </div>
                              <div>
                                <label className="text-[11px] font-semibold text-[var(--color-text-secondary)] block mb-1">
                                  Last Price (৳)
                                </label>
                                <input
                                  type="number"
                                  min={0}
                                  placeholder="ফাঁকা"
                                  value={bulkApplyLastPrice}
                                  onChange={(e) => {
                                    setBulkApplyLastPrice(e.target.value);
                                    if (bulkViewerError) setBulkViewerError('');
                                  }}
                                  className="pfm-input py-1.5 px-2.5 text-[12px] font-mono tabular-nums"
                                />
                              </div>
                            </div>
                            {bulkViewerError && (
                              <p className="text-[11px] font-medium" style={{ color: 'var(--pfm-danger-text)' }}>
                                {bulkViewerError}
                              </p>
                            )}
                            <p className="text-[10.5px] text-[var(--color-text-muted)]">
                              খালি রাখলে ভ্যারিয়েন্ট থেকে ওই দামটি মুছে যাবে।
                            </p>
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setShowBulkViewerPopover(false)}
                                className="px-2.5 py-1.5 rounded-lg text-[11.5px] font-semibold text-[var(--color-text-secondary)] hover:bg-[var(--pfm-card-bg)] cursor-pointer"
                              >
                                বাতিল
                              </button>
                              <button
                                type="button"
                                onClick={handleBulkApplyViewerPricesToAll}
                                className="px-3 py-1.5 rounded-lg text-[11.5px] font-bold cursor-pointer"
                                style={{ backgroundColor: 'var(--pfm-gold)', color: '#0f172b' }}
                              >
                                প্রয়োগ করুন
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowCombGenerator((prev) => !prev)}
                      className="text-[12px] font-semibold px-3 py-1.5 rounded-xl flex items-center gap-1.5 border cursor-pointer transition-colors"
                      style={
                        showCombGenerator
                          ? { backgroundColor: 'var(--pfm-gold)', color: '#0f172b', borderColor: 'var(--pfm-gold)' }
                          : {
                              backgroundColor: 'var(--pfm-card-elevated-bg)',
                              color: 'var(--color-text-primary)',
                              borderColor: 'var(--pfm-card-border)',
                            }
                      }
                    >
                      <Grid size={13} /> Combinations
                    </button>
                    <button
                      type="button"
                      onClick={addVariantField}
                      disabled={formVariants.length >= MAX_VARIANTS_PER_PRODUCT}
                      className="text-[12px] font-bold px-3 py-1.5 rounded-xl flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      style={{ backgroundColor: 'var(--pfm-gold)', color: '#0f172b' }}
                    >
                      <Plus size={13} /> Add Variant
                    </button>
                  </div>
                </div>

                {/* Generate Combinations Panel */}
                {showCombGenerator && (
                  <div
                    className="pfm-card p-3.5 rounded-xl space-y-3"
                    style={{ borderColor: 'var(--pfm-gold-border)' }}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-bold" style={{ color: 'var(--pfm-gold-text)' }}>
                        Combination Generator
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowCombGenerator(false)}
                        className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                      >
                        <X size={15} />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <span className="block text-[11.5px] font-semibold text-[var(--color-text-secondary)] mb-1.5">
                          Colors ({selectedCombColors.length})
                        </span>
                        <div className="pfm-scroll max-h-28 overflow-y-auto flex flex-wrap gap-1.5 p-2 rounded-xl border border-[var(--pfm-card-border)] bg-[var(--pfm-input-bg)]">
                          {Array.from(
                            new Map(
                              [
                                { id: 'builtin-default', name: 'Default' },
                                ...productColors,
                              ].map((c) => [normalizeAttributeCompareKey(c.name), c])
                            ).values()
                          ).map((c) => {
                            const checked = selectedCombColors.some(
                              (sc) => normalizeAttributeCompareKey(sc) === normalizeAttributeCompareKey(c.name)
                            );
                            return (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() =>
                                  setSelectedCombColors((prev) =>
                                    checked
                                      ? prev.filter(
                                          (x) => normalizeAttributeCompareKey(x) !== normalizeAttributeCompareKey(c.name)
                                        )
                                      : [...prev, c.name]
                                  )
                                }
                                className="px-2 py-1 rounded-lg text-[11.5px] font-semibold border cursor-pointer transition-colors"
                                style={
                                  checked
                                    ? { backgroundColor: 'var(--pfm-gold)', color: '#0f172b', borderColor: 'var(--pfm-gold)' }
                                    : {
                                        backgroundColor: 'var(--pfm-card-bg)',
                                        color: 'var(--color-text-secondary)',
                                        borderColor: 'var(--pfm-card-border)',
                                      }
                                }
                              >
                                {c.name}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <span className="block text-[11.5px] font-semibold text-[var(--color-text-secondary)] mb-1.5">
                          Models / Sizes ({selectedCombModels.length})
                        </span>
                        <div className="pfm-scroll max-h-28 overflow-y-auto flex flex-wrap gap-1.5 p-2 rounded-xl border border-[var(--pfm-card-border)] bg-[var(--pfm-input-bg)]">
                          {Array.from(
                            new Map(
                              [
                                { id: 'builtin-std', name: 'Standard' },
                                ...productModels,
                              ].map((m) => [normalizeAttributeCompareKey(m.name), m])
                            ).values()
                          ).map((m) => {
                            const checked = selectedCombModels.some(
                              (sm) => normalizeAttributeCompareKey(sm) === normalizeAttributeCompareKey(m.name)
                            );
                            return (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() =>
                                  setSelectedCombModels((prev) =>
                                    checked
                                      ? prev.filter(
                                          (x) => normalizeAttributeCompareKey(x) !== normalizeAttributeCompareKey(m.name)
                                        )
                                      : [...prev, m.name]
                                  )
                                }
                                className="px-2 py-1 rounded-lg text-[11.5px] font-semibold border cursor-pointer transition-colors"
                                style={
                                  checked
                                    ? { backgroundColor: 'var(--pfm-gold)', color: '#0f172b', borderColor: 'var(--pfm-gold)' }
                                    : {
                                        backgroundColor: 'var(--pfm-card-bg)',
                                        color: 'var(--color-text-secondary)',
                                        borderColor: 'var(--pfm-card-border)',
                                      }
                                }
                              >
                                {m.name}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 items-end">
                      <div>
                        <label className="text-[11.5px] font-semibold text-[var(--color-text-secondary)] block mb-1">
                          Default Qty
                        </label>
                        <input
                          type="number"
                          min={0}
                          value={combDefaultStock}
                          onChange={(e) => setCombDefaultStock(Math.max(0, Number(e.target.value) || 0))}
                          className="pfm-input py-1.5 px-2.5 text-[12.5px] font-mono tabular-nums"
                        />
                      </div>
                      <label className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--color-text-primary)] cursor-pointer pb-2">
                        <input
                          type="checkbox"
                          checked={combUseProductPrice}
                          onChange={(e) => setCombUseProductPrice(e.target.checked)}
                          className="rounded border-[var(--pfm-input-border)] accent-[#d4af37]"
                        />
                        Use product price
                      </label>
                      {!combUseProductPrice && (
                        <>
                          {!hideCostFields && (
                            <div>
                              <label className="text-[11.5px] font-semibold text-[var(--color-text-secondary)] block mb-1">
                                Cost (৳)
                              </label>
                              <input
                                type="number"
                                min={0}
                                placeholder={String(formCostPrice || 0)}
                                value={combCustomCostPrice}
                                onChange={(e) => setCombCustomCostPrice(e.target.value)}
                                className="pfm-input py-1.5 px-2.5 text-[12.5px] font-mono tabular-nums"
                              />
                            </div>
                          )}
                          <div>
                            <label className="text-[11.5px] font-semibold text-[var(--color-text-secondary)] block mb-1">
                              Sell (৳)
                            </label>
                            <input
                              type="number"
                              min={0}
                              placeholder={String(formSellingPrice || 0)}
                              value={combCustomSellPrice}
                              onChange={(e) => setCombCustomSellPrice(e.target.value)}
                              className="pfm-input py-1.5 px-2.5 text-[12.5px] font-mono tabular-nums"
                            />
                          </div>
                        </>
                      )}
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[12px] text-[var(--color-text-muted)]">
                        Up to <strong className="text-[var(--color-text-primary)] tabular-nums">{selectedCombColors.length * selectedCombModels.length}</strong> combinations (max {MAX_VARIANTS_PER_PRODUCT}).
                      </span>
                      <button
                        type="button"
                        onClick={handleGenerateCombinations}
                        className="px-3 py-1.5 font-bold rounded-xl text-[12px] cursor-pointer"
                        style={{ backgroundColor: 'var(--pfm-gold)', color: '#0f172b' }}
                      >
                        Generate ({selectedCombColors.length * selectedCombModels.length})
                      </button>
                    </div>
                  </div>
                )}

                {/* Bulk Quick Apply Strip (shows when >= 2 active variants) */}
                {formVariants.filter((v) => !v.inactive).length >= 2 && (
                  <div className="pfm-card p-3 rounded-xl grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="flex items-end gap-1.5">
                      {!hideCostFields && (
                        <div className="flex-1 min-w-0">
                          <label className="text-[11px] font-semibold text-[var(--color-text-secondary)] block mb-1">
                            Cost (৳)
                          </label>
                          <input
                            type="number"
                            min={0}
                            placeholder="All"
                            value={bulkApplyCostPrice}
                            onChange={(e) => setBulkApplyCostPrice(e.target.value)}
                            className="pfm-input py-1.5 px-2.5 text-[12px] font-mono tabular-nums"
                          />
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <label className="text-[11px] font-semibold text-[var(--color-text-secondary)] block mb-1">
                          Sell (৳)
                        </label>
                        <input
                          type="number"
                          min={0}
                          placeholder="All"
                          value={bulkApplySellPrice}
                          onChange={(e) => setBulkApplySellPrice(e.target.value)}
                          className="pfm-input py-1.5 px-2.5 text-[12px] font-mono tabular-nums"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={handleBulkApplyPriceToAll}
                        className="px-2.5 py-2 rounded-xl font-bold text-[11.5px] shrink-0 cursor-pointer"
                        style={{ backgroundColor: 'var(--pfm-gold)', color: '#0f172b' }}
                      >
                        Apply Price
                      </button>
                    </div>

                    <div className="flex items-end gap-1.5">
                      <div className="flex-1 min-w-0">
                        <label className="text-[11px] font-semibold text-[var(--color-text-secondary)] block mb-1">
                          Stock Qty
                        </label>
                        <input
                          type="number"
                          min={0}
                          placeholder="Qty for all"
                          value={bulkApplyQty}
                          onChange={(e) => setBulkApplyQty(e.target.value)}
                          className="pfm-input py-1.5 px-2.5 text-[12px] font-mono tabular-nums"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={handleBulkApplyQuantityToAll}
                        className="px-2.5 py-2 rounded-xl font-bold text-[11.5px] shrink-0 cursor-pointer"
                        style={{ backgroundColor: 'var(--pfm-gold)', color: '#0f172b' }}
                      >
                        Apply Qty
                      </button>
                    </div>
                  </div>
                )}

                {stepErrors.variants && (
                  <p
                    data-pfm-field="variants"
                    className={`text-[12.5px] font-semibold bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] p-3 rounded-xl ${
                      shakingField === 'variants' ? 'pfm-shake' : ''
                    }`}
                  >
                    {stepErrors.variants}
                  </p>
                )}

                <div className="space-y-3">
                  {formVariants.map((variant, index) => {
                    const isArchivedVariant = Boolean(variant.inactive);
                    const inheritsProductPrice = variant.sameAsProductPrice !== false;
                    const effectiveSell = inheritsProductPrice
                      ? Number(formSellingPrice || 0)
                      : Number(variant.sellingPrice ?? formSellingPrice ?? 0);
                    const effectiveCost = inheritsProductPrice
                      ? Number(formCostPrice || 0)
                      : Number(variant.costPrice ?? formCostPrice ?? 0);
                    const { profit: vProfit, marginPercent: vMargin, isLoss } =
                      computeVariantProfitMargin(effectiveSell, effectiveCost);

                    if (isArchivedVariant) {
                      return (
                        <div
                          key={variant.id}
                          className="pfm-card p-3 rounded-xl border-dashed flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--color-text-secondary)]">
                              <Archive size={13} className="text-[var(--color-text-muted)] shrink-0" />
                              <span className="truncate">
                                {variant.color} / {variant.model}
                                {variant.variantNote ? ` (${variant.variantNote})` : ''}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-[var(--pfm-card-bg)] border border-[var(--pfm-card-border)] text-[10.5px] font-semibold text-[var(--color-text-muted)]">
                                Archived
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => reactivateVariant(variant.id)}
                            className="px-2.5 py-1.5 rounded-lg pfm-card text-[11.5px] font-semibold text-[var(--color-text-primary)] hover:border-[var(--pfm-gold)] flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <RotateCcw size={12} /> Reactivate
                          </button>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={variant.id}
                        className={`pfm-card p-3.5 rounded-xl space-y-3 ${
                          stepErrors[`variant-dup-${variant.id}`]
                            ? 'ring-2 ring-rose-500/30 border-rose-500'
                            : ''
                        }`}
                      >
                        <div className="flex flex-wrap justify-between items-center gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-[12.5px] font-bold text-[var(--color-text-primary)]">
                              Variant #{index + 1}
                            </span>
                            {variant.variantSku && (
                              <span className="text-[11.5px] font-mono text-[var(--color-text-muted)]">
                                · {variant.variantSku}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2.5">
                            <label className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--color-text-secondary)] cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={inheritsProductPrice}
                                onChange={(e) => {
                                  const useSame = e.target.checked;
                                  updateVariantFields(variant.id, {
                                    sameAsProductPrice: useSame,
                                    sellingPrice: Number(formSellingPrice || 0),
                                    costPrice: Number(formCostPrice || 0),
                                  });
                                }}
                                className="rounded border-[var(--pfm-input-border)] accent-[#d4af37]"
                              />
                              Same price as product
                            </label>
                            <button
                              type="button"
                              onClick={() => duplicateVariantField(variant)}
                              title="Duplicate Variant"
                              aria-label="Duplicate Variant"
                              className="p-1 text-[var(--color-text-muted)] hover:text-[var(--pfm-gold-text)] cursor-pointer"
                            >
                              <Copy size={14} />
                            </button>
                            {formVariants.filter((v) => !v.inactive).length > 1 && (
                              <button
                                type="button"
                                disabled={checkingVariantId === variant.id}
                                onClick={() => void handleRequestRemoveVariant(variant)}
                                className="p-1 text-[var(--color-text-muted)] hover:text-rose-500 cursor-pointer disabled:opacity-40"
                                title="Remove or Archive Variant"
                                aria-label="Remove or Archive Variant"
                              >
                                {checkingVariantId === variant.id ? (
                                  <Loader2 size={14} className="animate-spin" />
                                ) : (
                                  <Trash2 size={14} />
                                )}
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div
                            data-pfm-field={`variant-color-${variant.id}`}
                            className={shakingField === `variant-color-${variant.id}` ? 'pfm-shake' : ''}
                          >
                            <label className="pfm-label">
                              Color / Finish <span className="text-rose-500 dark:text-rose-400">*</span>
                            </label>
                            <AttributeCombobox
                              value={variant.color}
                              options={productColors}
                              builtinDefault="Default"
                              placeholder="Select or add color..."
                              searchPlaceholder="Search or + Add color..."
                              hasError={Boolean(stepErrors[`variant-color-${variant.id}`])}
                              onChange={(val) => {
                                updateVariantFields(variant.id, { color: val });
                                setStepErrors((prev) => ({
                                  ...prev,
                                  [`variant-color-${variant.id}`]: '',
                                  [`variant-dup-${variant.id}`]: '',
                                  variants: '',
                                }));
                              }}
                              onCreateNew={handleAddCustomColor}
                            />
                            {stepErrors[`variant-color-${variant.id}`] && (
                              <p className="text-[11.5px] font-medium mt-1" style={{ color: 'var(--pfm-danger-text)' }}>
                                {stepErrors[`variant-color-${variant.id}`]}
                              </p>
                            )}
                          </div>

                          <div
                            data-pfm-field={`variant-model-${variant.id}`}
                            className={shakingField === `variant-model-${variant.id}` ? 'pfm-shake' : ''}
                          >
                            <label className="pfm-label">
                              Model / Size <span className="text-rose-500 dark:text-rose-400">*</span>
                            </label>
                            <AttributeCombobox
                              value={variant.model}
                              options={productModels}
                              builtinDefault="Standard"
                              placeholder="Select or add model..."
                              searchPlaceholder="Search or + Add model..."
                              hasError={Boolean(stepErrors[`variant-model-${variant.id}`])}
                              onChange={(val) => {
                                updateVariantFields(variant.id, { model: val });
                                setStepErrors((prev) => ({
                                  ...prev,
                                  [`variant-model-${variant.id}`]: '',
                                  [`variant-dup-${variant.id}`]: '',
                                  variants: '',
                                }));
                              }}
                              onCreateNew={handleAddCustomSize}
                            />
                            {stepErrors[`variant-model-${variant.id}`] && (
                              <p className="text-[11.5px] font-medium mt-1" style={{ color: 'var(--pfm-danger-text)' }}>
                                {stepErrors[`variant-model-${variant.id}`]}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="pfm-label">Variant Note (Optional)</label>
                            <input
                              type="text"
                              placeholder='e.g. "with box", "EU plug"'
                              value={variant.variantNote || ''}
                              onChange={(e) => {
                                updateVariantFields(variant.id, { variantNote: e.target.value });
                                setStepErrors((prev) => ({
                                  ...prev,
                                  [`variant-dup-${variant.id}`]: '',
                                  variants: '',
                                }));
                              }}
                              className="pfm-input py-2 px-3 text-[12.5px]"
                            />
                          </div>

                          <div>
                            <label className="pfm-label">Variant SKU</label>
                            <input
                              type="text"
                              placeholder={resolveVariantSkuFallback(formSku, index)}
                              value={variant.variantSku || ''}
                              onChange={(e) =>
                                updateVariantFields(variant.id, {
                                  variantSku: e.target.value.toUpperCase(),
                                })
                              }
                              className="pfm-input py-2 px-3 text-[12.5px] font-mono uppercase"
                            />
                          </div>
                        </div>

                        {/* Per-variant pricing, stock & threshold */}
                        <div className={`grid ${hideCostFields ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-4'} gap-2.5`}>
                          {!hideCostFields && (
                            <div
                              data-pfm-field={`variant-cost-${variant.id}`}
                              className={shakingField === `variant-cost-${variant.id}` ? 'pfm-shake' : ''}
                            >
                              <label className="pfm-label">Purchase Price (৳)</label>
                              <div className="relative">
                                {inheritsProductPrice && (
                                  <Lock
                                    size={12}
                                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]"
                                  />
                                )}
                                <input
                                  type="number"
                                  min={0}
                                  disabled={inheritsProductPrice}
                                  value={effectiveCost}
                                  onChange={(e) =>
                                    updateVariantFields(variant.id, {
                                      sameAsProductPrice: false,
                                      costPrice: e.target.value === '' ? 0 : Number(e.target.value),
                                    })
                                  }
                                  className={`pfm-input py-2 text-[12.5px] font-mono tabular-nums ${
                                    inheritsProductPrice ? 'pfm-input-locked pl-7 pr-2.5 cursor-not-allowed' : 'px-2.5'
                                  }`}
                                />
                              </div>
                              {stepErrors[`variant-cost-${variant.id}`] && (
                                <p className="text-[11px] font-medium mt-0.5" style={{ color: 'var(--pfm-danger-text)' }}>
                                  {stepErrors[`variant-cost-${variant.id}`]}
                                </p>
                              )}
                            </div>
                          )}

                          <div
                            data-pfm-field={`variant-sell-${variant.id}`}
                            className={shakingField === `variant-sell-${variant.id}` ? 'pfm-shake' : ''}
                          >
                            <label className="pfm-label">Selling Price (৳)</label>
                            <div className="relative">
                              {inheritsProductPrice && (
                                <Lock
                                  size={12}
                                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]"
                                />
                              )}
                              <input
                                type="number"
                                min={0}
                                disabled={inheritsProductPrice}
                                value={effectiveSell}
                                onChange={(e) =>
                                  updateVariantFields(variant.id, {
                                    sameAsProductPrice: false,
                                    sellingPrice: e.target.value === '' ? 0 : Number(e.target.value),
                                  })
                                }
                                className={`pfm-input py-2 text-[12.5px] font-mono font-bold tabular-nums ${
                                  inheritsProductPrice ? 'pfm-input-locked pl-7 pr-2.5 cursor-not-allowed' : 'px-2.5'
                                }`}
                              />
                            </div>
                            {stepErrors[`variant-sell-${variant.id}`] && (
                              <p className="text-[11px] font-medium mt-0.5" style={{ color: 'var(--pfm-danger-text)' }}>
                                {stepErrors[`variant-sell-${variant.id}`]}
                              </p>
                            )}
                          </div>

                          <div
                            data-pfm-field={`variant-stock-${variant.id}`}
                            className={shakingField === `variant-stock-${variant.id}` ? 'pfm-shake' : ''}
                          >
                            <label className="pfm-label">Stock Qty</label>
                            <input
                              type="number"
                              min={0}
                              value={variant.stock}
                              onChange={(e) =>
                                updateVariantFields(variant.id, {
                                  stock: e.target.value === '' ? 0 : Number(e.target.value),
                                })
                              }
                              className="pfm-input py-2 px-2.5 text-[12.5px] font-mono font-bold tabular-nums"
                            />
                            {stepErrors[`variant-stock-${variant.id}`] && (
                              <p className="text-[11px] font-medium mt-0.5" style={{ color: 'var(--pfm-danger-text)' }}>
                                {stepErrors[`variant-stock-${variant.id}`]}
                              </p>
                            )}
                          </div>

                          <div>
                            <label className="pfm-label">Low-Stock Alert</label>
                            <input
                              type="number"
                              min={0}
                              placeholder={String(formReorderThreshold || 5)}
                              value={variant.reorderThreshold ?? ''}
                              onChange={(e) =>
                                updateVariantFields(variant.id, {
                                  reorderThreshold:
                                    e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)),
                                })
                              }
                              className="pfm-input py-2 px-2.5 text-[12.5px] font-mono tabular-nums"
                            />
                          </div>
                        </div>

                        {inheritsProductPrice && (
                          <p className="text-[11.5px] text-[var(--color-text-muted)] flex items-center gap-1.5 -mt-1">
                            <Lock size={11} className="shrink-0" />
                            <span>প্রোডাক্টের দাম ব্যবহার হচ্ছে</span>
                          </p>
                        )}

                        {!hideCostFields && effectiveSell > 0 && (
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-[12px] border-t border-[var(--pfm-card-border)]">
                            <span className="text-[var(--color-text-muted)]">
                              Profit:{' '}
                              <strong
                                className={`font-mono tabular-nums ${
                                  vProfit >= 0
                                    ? 'text-[var(--color-success-text)]'
                                    : 'text-[var(--color-danger-text)]'
                                }`}
                              >
                                ৳{vProfit.toLocaleString()}
                              </strong>
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-md font-mono font-bold text-[11.5px] tabular-nums ${
                                vMargin > 0
                                  ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border border-[var(--color-success-border)]'
                                  : vMargin < 0
                                  ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)]'
                                  : 'bg-[var(--pfm-card-bg)] text-[var(--color-text-secondary)] border border-[var(--pfm-card-border)]'
                              }`}
                            >
                              {vMargin}% {vMargin < 0 ? 'Loss' : 'Margin'}
                            </span>
                          </div>
                        )}

                        {!hideCostFields && isLoss && (
                          <div
                            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11.5px] font-semibold"
                            style={{
                              backgroundColor: 'var(--pfm-warning-bg)',
                              borderColor: 'var(--pfm-warning-border)',
                              color: 'var(--pfm-warning-text)',
                            }}
                          >
                            <AlertTriangle size={13} className="shrink-0" />
                            <span>Selling price (৳{effectiveSell}) is lower than purchase price (৳{effectiveCost}).</span>
                          </div>
                        )}

                        {canManageViewerPrices &&
                          (() => {
                            const vViewerFeedback = computeViewerPriceFeedback({
                              firstPriceRaw: variant.firstPrice,
                              lastPriceRaw: variant.lastPrice,
                              costPriceRaw: effectiveCost,
                              hideCostFields,
                            });
                            const legacyFirst =
                              editModeProduct?.firstPrice !== undefined &&
                              editModeProduct?.firstPrice !== null &&
                              Number.isFinite(Number(editModeProduct.firstPrice))
                                ? Number(editModeProduct.firstPrice)
                                : null;
                            const legacyLast =
                              editModeProduct?.lastPrice !== undefined &&
                              editModeProduct?.lastPrice !== null &&
                              Number.isFinite(Number(editModeProduct.lastPrice))
                                ? Number(editModeProduct.lastPrice)
                                : null;
                            const firstPlaceholder =
                              legacyFirst !== null ? `পণ্যের মান: ${legacyFirst}` : 'ঐচ্ছিক';
                            const lastPlaceholder =
                              legacyLast !== null ? `পণ্যের মান: ${legacyLast}` : 'ঐচ্ছিক';
                            const bothBlank =
                              variant.firstPrice === undefined && variant.lastPrice === undefined;
                            const firstErr =
                              stepErrors[`variant-first-${variant.id}`] || vViewerFeedback.firstPriceError;
                            const lastErr =
                              stepErrors[`variant-last-${variant.id}`] || vViewerFeedback.lastPriceError;

                            return (
                              <div className="pfm-viewer-card rounded-xl p-3 space-y-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                    <span
                                      className="size-6 rounded-md flex items-center justify-center shrink-0"
                                      style={{
                                        backgroundColor: 'var(--pfm-gold-soft)',
                                        color: 'var(--pfm-gold-text)',
                                      }}
                                    >
                                      <Smartphone size={12} />
                                    </span>
                                    <div>
                                      <span className="text-[12px] font-bold text-[var(--color-text-primary)]">
                                        Viewer প্রাইসিং
                                      </span>
                                      <span className="text-[10.5px] text-[var(--color-text-muted)] block">
                                        Last Price-এর নিচে Viewer অ্যাপে বিক্রি হবে না
                                      </span>
                                    </div>
                                  </div>
                                  {bothBlank && legacyFirst === null && legacyLast === null && (
                                    <span className="text-[11px] font-medium text-[var(--color-text-muted)]">
                                      দাম সেট হয়নি
                                    </span>
                                  )}
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                  <div
                                    data-pfm-field={`variant-first-${variant.id}`}
                                    className={shakingField === `variant-first-${variant.id}` ? 'pfm-shake' : ''}
                                  >
                                    <div className="flex items-center justify-between gap-2 mb-1">
                                      <label
                                        htmlFor={`pfm-v-first-${variant.id}`}
                                        className="text-[11.5px] font-semibold text-[var(--color-text-secondary)]"
                                      >
                                        First Price (শুরু দাম)
                                      </label>
                                      {vViewerFeedback.firstPriceMargin !== null && (
                                        <span
                                          className={`px-1.5 py-0.5 rounded text-[10.5px] font-mono font-bold tabular-nums ${
                                            vViewerFeedback.firstPriceMargin >= 0
                                              ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)]'
                                              : 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]'
                                          }`}
                                        >
                                          {vViewerFeedback.firstPriceMargin}%
                                        </span>
                                      )}
                                    </div>
                                    <div
                                      className={`pfm-input-group flex rounded-xl ${
                                        firstErr ? 'pfm-group-error' : ''
                                      }`}
                                    >
                                      <span className="pfm-input-group-prefix inline-flex items-center rounded-l-xl px-2.5 text-[12.5px] font-mono font-semibold">
                                        ৳
                                      </span>
                                      <input
                                        id={`pfm-v-first-${variant.id}`}
                                        type="number"
                                        min={0}
                                        value={variant.firstPrice ?? ''}
                                        onChange={(e) => {
                                          updateVariantViewerPrice(
                                            variant.id,
                                            'firstPrice',
                                            e.target.value
                                          );
                                          if (
                                            stepErrors[`variant-first-${variant.id}`] ||
                                            stepErrors[`variant-last-${variant.id}`]
                                          ) {
                                            setStepErrors((prev) => ({
                                              ...prev,
                                              [`variant-first-${variant.id}`]: '',
                                              [`variant-last-${variant.id}`]: '',
                                            }));
                                          }
                                        }}
                                        placeholder={firstPlaceholder}
                                        className="pfm-input rounded-l-none py-2 px-2.5 text-[12.5px] font-mono tabular-nums"
                                        aria-invalid={Boolean(firstErr)}
                                      />
                                    </div>
                                    {firstErr && (
                                      <p className="text-[11px] font-medium mt-0.5" style={{ color: 'var(--pfm-danger-text)' }}>
                                        {firstErr}
                                      </p>
                                    )}
                                  </div>

                                  <div
                                    data-pfm-field={`variant-last-${variant.id}`}
                                    className={shakingField === `variant-last-${variant.id}` ? 'pfm-shake' : ''}
                                  >
                                    <div className="flex items-center justify-between gap-2 mb-1">
                                      <label
                                        htmlFor={`pfm-v-last-${variant.id}`}
                                        className="text-[11.5px] font-semibold text-[var(--color-text-secondary)]"
                                      >
                                        Last Price (সর্বনিম্ন দাম)
                                      </label>
                                      {vViewerFeedback.lastPriceMargin !== null && (
                                        <span
                                          className={`px-1.5 py-0.5 rounded text-[10.5px] font-mono font-bold tabular-nums ${
                                            vViewerFeedback.lastPriceMargin >= 0
                                              ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)]'
                                              : 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]'
                                          }`}
                                        >
                                          {vViewerFeedback.lastPriceMargin}%
                                        </span>
                                      )}
                                    </div>
                                    <div
                                      className={`pfm-input-group flex rounded-xl ${
                                        lastErr ? 'pfm-group-error' : ''
                                      }`}
                                    >
                                      <span className="pfm-input-group-prefix inline-flex items-center rounded-l-xl px-2.5 text-[12.5px] font-mono font-semibold">
                                        ৳
                                      </span>
                                      <input
                                        id={`pfm-v-last-${variant.id}`}
                                        type="number"
                                        min={0}
                                        value={variant.lastPrice ?? ''}
                                        onChange={(e) => {
                                          updateVariantViewerPrice(
                                            variant.id,
                                            'lastPrice',
                                            e.target.value
                                          );
                                          if (stepErrors[`variant-last-${variant.id}`]) {
                                            setStepErrors((prev) => ({
                                              ...prev,
                                              [`variant-last-${variant.id}`]: '',
                                            }));
                                          }
                                        }}
                                        placeholder={lastPlaceholder}
                                        className="pfm-input rounded-l-none py-2 px-2.5 text-[12.5px] font-mono tabular-nums"
                                        aria-invalid={Boolean(lastErr)}
                                      />
                                    </div>
                                    {lastErr && (
                                      <p className="text-[11px] font-medium mt-0.5" style={{ color: 'var(--pfm-danger-text)' }}>
                                        {lastErr}
                                      </p>
                                    )}
                                  </div>
                                </div>

                                {vViewerFeedback.belowCostWarning && (
                                  <div
                                    role="status"
                                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11.5px] font-semibold"
                                    style={{
                                      backgroundColor: 'var(--pfm-warning-bg)',
                                      borderColor: 'var(--pfm-warning-border)',
                                      color: 'var(--pfm-warning-text)',
                                    }}
                                  >
                                    <AlertTriangle size={13} className="shrink-0" />
                                    <span>{vViewerFeedback.belowCostMessage}</span>
                                  </div>
                                )}
                              </div>
                            );
                          })()}

                        {stepErrors[`variant-dup-${variant.id}`] && (
                          <p className="text-[11.5px] font-medium" style={{ color: 'var(--pfm-danger-text)' }}>
                            {stepErrors[`variant-dup-${variant.id}`]}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* STEP 4: PHOTOGRAPHY & BARCODE */}
            {wizardStep === 4 && (
              <div
                key="step-4"
                className={`pfm-section rounded-2xl p-4 sm:p-5 space-y-4 ${stepClass}`}
              >
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-[14px] font-bold text-[var(--color-text-primary)]">
                        Product Photos ({photoItems.length})
                      </h3>
                      <p className="text-[12px] text-[var(--color-text-muted)]">
                        First photo is used as Cover. Drag or use arrows to reorder.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 text-[11.5px]">
                      {(() => {
                        const totalCompressedBytes = photoItems.reduce((s, p) => s + (p.sizeBytes || 0), 0);
                        return totalCompressedBytes > 0 ? (
                          <span className="font-mono font-semibold text-[var(--color-text-secondary)] tabular-nums">
                            {formatBytesCompact(totalCompressedBytes)} uploaded
                          </span>
                        ) : null;
                      })()}
                      {uploadingImages && (
                        <span className="inline-flex items-center gap-1.5 font-semibold" style={{ color: 'var(--pfm-warning-text)' }}>
                          <Loader2 size={13} className="animate-spin" />
                          Uploading...
                        </span>
                      )}
                    </div>
                  </div>

                  {photoFallbackNotice && (
                    <div
                      className="p-2.5 rounded-xl border text-[12px] flex items-start gap-2"
                      style={{
                        backgroundColor: 'var(--pfm-warning-bg)',
                        borderColor: 'var(--pfm-warning-border)',
                        color: 'var(--pfm-warning-text)',
                      }}
                    >
                      <AlertCircle size={14} className="shrink-0 mt-0.5" />
                      <span>{photoFallbackNotice}</span>
                    </div>
                  )}

                  {/* Dashed Gold Drag-and-Drop Zone */}
                  <label
                    data-drag-over={isDropzoneDragOver ? 'true' : 'false'}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDropzoneDragOver(true);
                    }}
                    onDragLeave={() => setIsDropzoneDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDropzoneDragOver(false);
                      const droppedFiles = Array.from(e.dataTransfer.files || []) as File[];
                      enqueueImageFiles(droppedFiles);
                    }}
                    className="pfm-dropzone rounded-xl px-4 py-5 flex flex-col items-center justify-center text-center cursor-pointer"
                  >
                    <div
                      className="size-10 rounded-full flex items-center justify-center mb-2"
                      style={{ backgroundColor: 'rgba(212, 175, 55, 0.18)', color: 'var(--pfm-gold-text)' }}
                    >
                      <Upload size={18} />
                    </div>
                    <span className="text-[13px] font-bold text-[var(--color-text-primary)]">
                      Click to upload or drag &amp; drop photos
                    </span>
                    <span className="text-[11.5px] text-[var(--color-text-muted)] mt-0.5">
                      JPG, PNG, WebP, HEIC · Max 8 MB per file
                    </span>
                    <input
                      type="file"
                      className="hidden"
                      accept="image/*,.heic,.heif"
                      multiple
                      onChange={handleImageUpload}
                    />
                  </label>

                  {photoItems.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                      {photoItems.map((item, idx) => {
                        const displaySrc = item.previewUrl.startsWith('blob:')
                          ? item.previewUrl
                          : imgUrl(item.thumbUrl || item.url || item.previewUrl, 'thumb');
                        const isActiveUpload = item.status === 'preparing' || item.status === 'uploading';
                        const isFailed = item.status === 'failed';
                        return (
                          <div
                            key={item.id}
                            draggable={!submitting}
                            onDragStart={() => setDragPhotoIdx(idx)}
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={() => {
                              if (dragPhotoIdx !== null && dragPhotoIdx !== idx) {
                                moveImage(dragPhotoIdx, idx);
                              }
                              setDragPhotoIdx(null);
                            }}
                            onDragEnd={() => setDragPhotoIdx(null)}
                            className={`pfm-card relative group aspect-square rounded-xl overflow-hidden transition-all ${
                              isFailed
                                ? 'border-rose-500 ring-2 ring-rose-500/30'
                                : isActiveUpload
                                ? 'border-[#d4af37]'
                                : dragPhotoIdx === idx
                                ? 'border-[#d4af37] opacity-60 scale-95'
                                : ''
                            }`}
                          >
                            {brokenImgIndexes[idx] ? (
                              <div className="w-full h-full flex flex-col items-center justify-center p-2 text-center text-[var(--color-text-muted)]">
                                <ImageOff size={18} />
                                <span className="text-[11px] mt-1 font-semibold">Load error</span>
                              </div>
                            ) : (
                              <img
                                src={displaySrc}
                                alt={`Product ${idx + 1}`}
                                className={`w-full h-full object-cover ${isActiveUpload ? 'opacity-80' : ''}`}
                                referrerPolicy="no-referrer"
                                onError={() =>
                                  setBrokenImgIndexes((prev) => ({ ...prev, [idx]: true }))
                                }
                              />
                            )}

                            {idx === 0 && (
                              <span
                                className="absolute top-1.5 left-1.5 px-2 py-0.5 rounded-md text-[10px] font-bold shadow-xs"
                                style={{ backgroundColor: 'var(--pfm-gold)', color: '#0f172b' }}
                              >
                                Cover
                              </span>
                            )}

                            {!isActiveUpload && !isFailed && (
                              <span
                                title={item.fallbackUsed ? 'Compact <=40KB fallback' : 'Upload complete'}
                                className={`absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded text-[9.5px] font-bold flex items-center gap-0.5 shadow-xs ${
                                  item.fallbackUsed
                                    ? 'bg-amber-500 text-[#0f172b]'
                                    : 'bg-emerald-600 text-white'
                                }`}
                              >
                                <Check size={10} />
                                {item.sizeBytes ? formatBytesCompact(item.sizeBytes) : item.fallbackUsed ? '40KB' : 'Done'}
                              </span>
                            )}

                            {isActiveUpload && (
                              <div className="absolute inset-x-0 top-7 mx-1.5 px-2 py-1 rounded-lg bg-[#0f172b]/85 text-white text-[10px] font-mono font-bold text-center shadow">
                                <div className="w-full h-1 bg-white/20 rounded-full overflow-hidden mb-1">
                                  <div
                                    className="h-full transition-all duration-150"
                                    style={{ width: `${item.progress}%`, backgroundColor: 'var(--pfm-gold)' }}
                                  />
                                </div>
                                {item.status === 'preparing' ? 'Compressing...' : `Uploading ${item.progress}%`}
                              </div>
                            )}

                            {isFailed && (
                              <div className="absolute inset-0 bg-[#0f172b]/85 p-2 flex flex-col items-center justify-center text-center text-white gap-1.5">
                                <AlertCircle size={16} className="text-rose-400 shrink-0" />
                                <span className="text-[10px] font-mono text-rose-300 leading-tight line-clamp-2">
                                  {item.errorCode || 'Failed'}
                                </span>
                                <div className="flex items-center gap-1 mt-0.5">
                                  <button
                                    type="button"
                                    onClick={() => retryPhotoUpload(item.id)}
                                    className="px-2 py-1 rounded text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                                    style={{ backgroundColor: 'var(--pfm-gold)', color: '#0f172b' }}
                                  >
                                    <RefreshCw size={10} /> Retry
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => removeImage(idx)}
                                    className="px-2 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-bold cursor-pointer"
                                  >
                                    Remove
                                  </button>
                                </div>
                              </div>
                            )}

                            {!isFailed && (
                              <div className="absolute inset-x-0 bottom-0 p-1 bg-[#0f172b]/75 flex items-center justify-between gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                                <div className="flex items-center gap-0.5">
                                  <span className="p-0.5 text-slate-300 cursor-grab hidden sm:inline-flex" title="Drag to reorder">
                                    <GripVertical size={12} />
                                  </span>
                                  <button
                                    type="button"
                                    disabled={idx === 0}
                                    onClick={() => moveImage(idx, idx - 1)}
                                    title="Move Left"
                                    className="p-1 rounded text-white hover:bg-white/20 disabled:opacity-30 cursor-pointer"
                                  >
                                    <ChevronLeft size={13} />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={idx === photoItems.length - 1}
                                    onClick={() => moveImage(idx, idx + 1)}
                                    title="Move Right"
                                    className="p-1 rounded text-white hover:bg-white/20 disabled:opacity-30 cursor-pointer"
                                  >
                                    <ChevronRight size={13} />
                                  </button>
                                  {idx > 0 && (
                                    <button
                                      type="button"
                                      onClick={() => setAsPrimaryImage(idx)}
                                      title="Make Cover Photo"
                                      className="p-1 rounded text-amber-300 hover:bg-white/20 cursor-pointer"
                                    >
                                      <Star size={12} />
                                    </button>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => removeImage(idx)}
                                  title="Remove Photo"
                                  className="p-1 rounded text-rose-300 hover:bg-rose-500/35 cursor-pointer"
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <p className="text-[12px] text-[var(--color-text-muted)] leading-relaxed">
                    ছবি সরালে এই পণ্য থেকে লিংক খুলে যায়; ImageKit-এ আগে আপলোড করা ফাইল থেকে যায়।
                  </p>
                </div>

                <div className="border-t border-[var(--pfm-card-border)] pt-3.5 space-y-2">
                  <div className="flex justify-between items-center">
                    <span className="text-[12.5px] font-bold text-[var(--color-text-secondary)]">
                      Live Barcode Preview
                    </span>
                    <span className="text-[12px] font-mono font-semibold" style={{ color: 'var(--pfm-gold-text)' }}>
                      {editModeProduct?.barcodeValue || formSku || 'TEMP-SKU'}
                    </span>
                  </div>
                  <div className="p-4 rounded-xl bg-white border border-slate-200 flex justify-center shadow-xs">
                    <Barcode
                      value={editModeProduct?.barcodeValue || formSku || 'TEMP-SKU-CODE'}
                      height={46}
                      width={1.5}
                      fontSize={10}
                      margin={6}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* STEP 5: REVIEW & SAVE */}
            {wizardStep === 5 && (
              <div
                key="step-5"
                className={`pfm-section rounded-2xl p-4 sm:p-5 space-y-3.5 ${stepClass}`}
              >
                <div className="pfm-card p-4 rounded-xl space-y-3">
                  <h4 className="text-[13px] font-bold text-[var(--color-text-primary)]">
                    Product Summary
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[13px]">
                    <div>
                      <span className="text-[11.5px] text-[var(--color-text-muted)] block">Name</span>
                      <span className="font-semibold text-[var(--color-text-primary)]">{formName}</span>
                    </div>
                    <div>
                      <span className="text-[11.5px] text-[var(--color-text-muted)] block">SKU</span>
                      <span className="font-mono font-semibold text-[var(--color-text-primary)]">{formSku}</span>
                    </div>
                    <div className="sm:col-span-2">
                      <span className="text-[11.5px] text-[var(--color-text-muted)] block">Category Path</span>
                      <span className="font-semibold text-[var(--color-text-primary)]">
                        {reviewCategoryPath}
                      </span>
                    </div>
                    <div>
                      <span className="text-[11.5px] text-[var(--color-text-muted)] block">Brand &amp; Sub-Brand</span>
                      <span className="font-semibold text-[var(--color-text-primary)]">
                        {formBrand || 'Generic'} ({formatBrandBadgeMeta(formSubBrand, subBrands, companySettings).label})
                      </span>
                    </div>
                    <div>
                      <span className="text-[11.5px] text-[var(--color-text-muted)] block">Reorder Threshold</span>
                      <span className="font-semibold font-mono tabular-nums text-[var(--color-text-primary)]">
                        {formReorderThreshold} units
                      </span>
                    </div>
                    {!hideCostFields && (
                      <div>
                        <span className="text-[11.5px] text-[var(--color-text-muted)] block">Default Purchase Price</span>
                        <span className="font-mono font-bold tabular-nums text-[var(--color-text-primary)]">
                          ৳{Number(formCostPrice || 0).toLocaleString()}
                        </span>
                      </div>
                    )}
                    <div>
                      <span className="text-[11.5px] text-[var(--color-text-muted)] block">Selling Price</span>
                      <span className="font-mono font-bold tabular-nums text-[var(--color-text-primary)]">
                        {formatPriceRange(
                          getProductSellingPriceRange({
                            sellingPrice: Number(formSellingPrice || 0),
                            variants: formVariants,
                          })
                        )}
                      </span>
                    </div>
                  </div>
                  {formDescription.trim() && (
                    <div className="pt-2.5 border-t border-[var(--pfm-card-border)] text-[12.5px]">
                      <span className="text-[11.5px] text-[var(--color-text-muted)] block">Description</span>
                      <p className="text-[var(--color-text-primary)] mt-0.5 leading-relaxed">{formDescription}</p>
                    </div>
                  )}
                  {formNotes.trim() && (
                    <div className="pt-2.5 border-t border-[var(--pfm-card-border)] text-[12.5px]">
                      <span className="text-[11.5px] text-[var(--color-text-muted)] block">Notes</span>
                      <p className="text-[var(--color-text-primary)] mt-0.5 leading-relaxed">{formNotes}</p>
                    </div>
                  )}
                </div>

                <div className="pfm-card p-4 rounded-xl space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-[13px] font-bold text-[var(--color-text-primary)]">
                      Variants ({formVariants.filter((v) => !v.inactive).length} active)
                    </h4>
                    <span className="text-[12px] font-mono font-semibold tabular-nums text-[var(--color-text-secondary)]">
                      Total {formVariants.filter((v) => !v.inactive).reduce((s, v) => s + (Number(v.stock) || 0), 0)} pcs
                    </span>
                  </div>
                  <div className="pfm-scroll overflow-x-auto max-h-[220px] border border-[var(--pfm-card-border)] rounded-xl">
                    <table className="w-full min-w-[540px] text-left border-collapse text-[12px]">
                      <thead className="bg-[var(--pfm-card-bg)] text-[var(--color-text-secondary)] font-semibold border-b border-[var(--pfm-card-border)]">
                        <tr>
                          <th className="py-2 px-3">Variant</th>
                          <th className="py-2 px-2.5">SKU</th>
                          {!hideCostFields && <th className="py-2 px-2.5 text-right">Cost</th>}
                          <th className="py-2 px-2.5 text-right">Sell</th>
                          {canManageViewerPrices && (
                            <>
                              <th className="py-2 px-2.5 text-right">First</th>
                              <th className="py-2 px-2.5 text-right">Last</th>
                            </>
                          )}
                          {!hideCostFields && <th className="py-2 px-2.5 text-right">Margin</th>}
                          <th className="py-2 px-3 text-right">Qty</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--pfm-card-border)]">
                        {formVariants.map((v, i) => {
                          const effSell =
                            v.sameAsProductPrice !== false
                              ? Number(formSellingPrice || 0)
                              : Number(v.sellingPrice ?? formSellingPrice ?? 0);
                          const effCost =
                            v.sameAsProductPrice !== false
                              ? Number(formCostPrice || 0)
                              : Number(v.costPrice ?? formCostPrice ?? 0);
                          const { marginPercent: vMargin } = computeVariantProfitMargin(effSell, effCost);
                          const effViewer = getEffectiveVariantPrices(editModeProduct, v);
                          const firstIsFallback = v.firstPrice === undefined && effViewer.firstPrice !== null;
                          const lastIsFallback = v.lastPrice === undefined && effViewer.lastPrice !== null;
                          return (
                            <tr key={v.id} className={v.inactive ? 'opacity-50 line-through' : ''}>
                              <td className="py-2 px-3 font-semibold text-[var(--color-text-primary)]">
                                {v.color} / {v.model}
                                {v.variantNote ? (
                                  <span className="block text-[11px] text-[var(--color-text-muted)] font-normal">
                                    {v.variantNote}
                                  </span>
                                ) : null}
                              </td>
                              <td className="py-2 px-2.5 font-mono text-[var(--color-text-muted)]">
                                {v.variantSku || resolveVariantSkuFallback(formSku, i)}
                              </td>
                              {!hideCostFields && (
                                <td className="py-2 px-2.5 text-right font-mono tabular-nums text-[var(--color-text-secondary)]">
                                  ৳{effCost.toLocaleString()}
                                </td>
                              )}
                              <td className="py-2 px-2.5 text-right font-mono font-bold tabular-nums text-[var(--color-text-primary)]">
                                ৳{effSell.toLocaleString()}
                              </td>
                              {canManageViewerPrices && (
                                <>
                                  <td
                                    className={`py-2 px-2.5 text-right font-mono tabular-nums ${
                                      firstIsFallback
                                        ? 'text-[var(--color-text-muted)]'
                                        : 'text-[var(--color-text-secondary)]'
                                    }`}
                                    title={firstIsFallback ? 'পণ্যের পুরনো মান' : undefined}
                                  >
                                    {effViewer.firstPrice !== null
                                      ? `৳${effViewer.firstPrice.toLocaleString()}`
                                      : '—'}
                                  </td>
                                  <td
                                    className={`py-2 px-2.5 text-right font-mono tabular-nums ${
                                      lastIsFallback
                                        ? 'text-[var(--color-text-muted)]'
                                        : 'text-[var(--color-text-secondary)]'
                                    }`}
                                    title={lastIsFallback ? 'পণ্যের পুরনো মান' : undefined}
                                  >
                                    {effViewer.lastPrice !== null
                                      ? `৳${effViewer.lastPrice.toLocaleString()}`
                                      : '—'}
                                  </td>
                                </>
                              )}
                              {!hideCostFields && (
                                <td
                                  className={`py-2 px-2.5 text-right font-mono font-semibold tabular-nums ${
                                    vMargin < 0 ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-success-text)]'
                                  }`}
                                >
                                  {vMargin}%
                                </td>
                              )}
                              <td className="py-2 px-3 text-right font-mono font-bold tabular-nums text-[var(--color-text-primary)]">
                                {v.inactive ? 'Archived' : `${v.stock} pcs`}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {photoItems.length > 0 && (
                  <div className="pfm-card p-4 rounded-xl space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-[13px] font-bold text-[var(--color-text-primary)]">
                        Photos ({photoItems.length})
                      </h4>
                      {uploadingImages && (
                        <span className="text-[11.5px] font-semibold flex items-center gap-1" style={{ color: 'var(--pfm-warning-text)' }}>
                          <Loader2 size={12} className="animate-spin" />
                          Uploading...
                        </span>
                      )}
                      {hasFailedImages && (
                        <span className="text-[11.5px] font-semibold" style={{ color: 'var(--pfm-danger-text)' }}>
                          Failed photo must be retried or removed
                        </span>
                      )}
                    </div>
                    <div className="pfm-scroll flex gap-2.5 overflow-x-auto pb-1">
                      {photoItems.map((p, idx) => (
                        <div key={p.id} className="relative shrink-0">
                          {brokenImgIndexes[idx] ? (
                            <div
                              className="size-14 rounded-xl border border-[var(--pfm-card-border)] bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-muted)]"
                              title="ছবি লোড হয়নি"
                            >
                              <ImageOff size={16} />
                            </div>
                          ) : (
                            <img
                              src={
                                p.previewUrl.startsWith('blob:')
                                  ? p.previewUrl
                                  : imgUrl(p.thumbUrl || p.url || p.previewUrl, 'thumb')
                              }
                              alt={`Thumb ${idx + 1}`}
                              loading="lazy"
                              decoding="async"
                              className="size-14 object-cover rounded-xl border border-[var(--pfm-card-border)]"
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setBrokenImgIndexes((prev) => ({ ...prev, [idx]: true }))
                              }
                            />
                          )}
                          {idx === 0 && (
                            <span
                              className="absolute -top-1 -left-1 px-1.5 py-0.5 rounded text-[9px] font-bold"
                              style={{ backgroundColor: 'var(--pfm-gold)', color: '#0f172b' }}
                            >
                              Cover
                            </span>
                          )}
                          {(p.status === 'preparing' || p.status === 'uploading') && (
                            <span className="absolute inset-x-0 bottom-0 bg-[#0f172b]/80 text-amber-300 text-[9px] font-mono text-center rounded-b-xl">
                              {p.progress}%
                            </span>
                          )}
                          {p.status === 'failed' && (
                            <span className="absolute inset-0 bg-rose-950/85 text-rose-200 text-[10px] font-bold flex items-center justify-center rounded-xl">
                              ERR
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {waitingForUploads && (
                  <div
                    className="rounded-xl p-3 border space-y-1.5"
                    style={{
                      backgroundColor: 'var(--pfm-warning-bg)',
                      borderColor: 'var(--pfm-warning-border)',
                    }}
                  >
                    <div className="flex items-center justify-between text-[12px] font-semibold" style={{ color: 'var(--pfm-warning-text)' }}>
                      <span className="flex items-center gap-1.5">
                        <Loader2 size={14} className="animate-spin" />
                        Finishing photo upload...
                      </span>
                      <span className="font-mono tabular-nums">
                        {Math.round(
                          photoItems.reduce((s, p) => s + p.progress, 0) / Math.max(1, photoItems.length)
                        )}%
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--pfm-step-track)' }}>
                      <div
                        className="h-full transition-all duration-150"
                        style={{
                          width: `${Math.round(
                            photoItems.reduce((s, p) => s + p.progress, 0) / Math.max(1, photoItems.length)
                          )}%`,
                          backgroundColor: 'var(--pfm-gold)',
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </form>
        </div>

        {/* Sticky Footer */}
        <div className="pfm-footer shrink-0 px-5 sm:px-6 py-3.5 flex items-center justify-between gap-2.5">
          {wizardStep > 1 ? (
            <button
              type="button"
              disabled={submitting || waitingForUploads}
              onClick={handlePrevStep}
              className="pfm-card px-4 py-2.5 text-[var(--color-text-primary)] font-semibold rounded-xl text-[13px] hover:border-[var(--pfm-gold-border)] flex items-center gap-1.5 cursor-pointer disabled:opacity-45 whitespace-nowrap"
            >
              <ArrowLeft size={15} /> Back
            </button>
          ) : (
            <button
              type="button"
              disabled={submitting || waitingForUploads}
              onClick={handleCancelForm}
              className="pfm-card px-4 py-2.5 text-[var(--color-text-secondary)] font-semibold rounded-xl text-[13px] hover:text-[var(--color-text-primary)] hover:border-[var(--pfm-gold-border)] cursor-pointer disabled:opacity-45 whitespace-nowrap"
            >
              Cancel
            </button>
          )}

          <div className="flex items-center gap-2">
            {editModeProduct && wizardStep < 5 && (
              <button
                type="button"
                disabled={submitting || waitingForUploads || hasFailedImages || isOffline}
                onClick={(e) => handleFormSubmit(e as any)}
                className="px-4 py-2.5 bg-teal-600 hover:bg-teal-700 text-white font-semibold rounded-xl text-[13px] flex items-center gap-1.5 cursor-pointer disabled:opacity-45 whitespace-nowrap"
              >
                {waitingForUploads ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    <span>Uploading...</span>
                  </>
                ) : (
                  <>
                    <Check size={15} />
                    <span>{submitting ? 'Saving...' : isOffline ? 'Offline' : 'Save Changes'}</span>
                  </>
                )}
              </button>
            )}

            {wizardStep < 5 ? (
              <button
                type="button"
                disabled={submitting}
                onClick={handleNextStep}
                className="px-5 py-2.5 font-bold rounded-xl text-[13px] flex items-center gap-1.5 cursor-pointer disabled:opacity-45 shadow-sm transition-transform active:scale-[0.98] whitespace-nowrap"
                style={{ backgroundColor: 'var(--pfm-gold)', color: '#0f172b' }}
              >
                Continue <ArrowRight size={15} />
              </button>
            ) : (
              <button
                type="submit"
                form="pfm-product-form"
                disabled={submitting || waitingForUploads || hasFailedImages || isOffline}
                className="px-5 py-2.5 font-bold rounded-xl text-[13px] flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-sm transition-transform active:scale-[0.98] whitespace-nowrap"
                style={{ backgroundColor: 'var(--pfm-gold)', color: '#0f172b' }}
              >
                {waitingForUploads ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    <span>Finishing upload...</span>
                  </>
                ) : submitting ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    <span>{slowWriteWarning ? 'Waiting...' : 'Saving...'}</span>
                  </>
                ) : isOffline ? (
                  <>
                    <AlertTriangle size={15} />
                    <span>Offline</span>
                  </>
                ) : (
                  <>
                    <Check size={15} />
                    <span>
                      {editModeProduct
                        ? 'Save Changes'
                        : isSuperAdmin
                        ? 'Publish to Catalog'
                        : 'Submit for Review'}
                    </span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Archive Variant With History Confirmation */}
      {archiveVariantConfirm && (
        <div
          className="pfm-backdrop fixed inset-0 z-[95] flex items-center justify-center p-4"
          onClick={(e) => {
            e.stopPropagation();
            setArchiveVariantConfirm(null);
          }}
        >
          <div
            ref={archiveDialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="pfm-archive-title"
            tabIndex={-1}
            className="pfm-shell rounded-2xl p-5 sm:p-6 max-w-sm w-full space-y-4 focus:outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-2.5">
              <Archive size={18} className="text-amber-500 shrink-0 mt-0.5" />
              <div>
                <h3 id="pfm-archive-title" className="text-[14px] font-bold text-[var(--color-text-primary)]">
                  Archive Variant Instead of Deleting?
                </h3>
                <p className="text-[12.5px] text-[var(--color-text-secondary)] mt-1 leading-relaxed">
                  <strong>
                    {archiveVariantConfirm.variant.color} / {archiveVariantConfirm.variant.model}
                  </strong>{' '}
                  cannot be permanently deleted ({archiveVariantConfirm.reason}). Archiving hides it
                  from new sales while keeping historical orders intact.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setArchiveVariantConfirm(null)}
                className="pfm-card px-4 py-2 text-[var(--color-text-primary)] rounded-xl text-[12.5px] font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmArchiveVariant}
                className="px-4 py-2 rounded-xl text-[12.5px] font-bold cursor-pointer"
                style={{ backgroundColor: 'var(--pfm-gold)', color: '#0f172b' }}
              >
                Archive Variant
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Discard Confirmation */}
      {showDiscardConfirm && (
        <div
          className="pfm-backdrop fixed inset-0 z-[96] flex items-center justify-center p-4"
          onClick={(e) => {
            e.stopPropagation();
            setShowDiscardConfirm(false);
          }}
        >
          <div
            ref={discardDialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="pfm-discard-title"
            tabIndex={-1}
            className="pfm-shell rounded-2xl p-5 sm:p-6 max-w-sm w-full space-y-4 focus:outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 id="pfm-discard-title" className="text-[15px] font-bold text-[var(--color-text-primary)]">
                পরিবর্তন হারিয়ে যাবে, বের হবেন?
              </h3>
              <p className="text-[12.5px] text-[var(--color-text-secondary)] leading-relaxed">
                আপনার করা পরিবর্তন এখনো সংরক্ষিত হয়নি। এখন বন্ধ করলে এগুলো হারিয়ে যাবে।
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowDiscardConfirm(false)}
                className="pfm-card px-4 py-2 text-[var(--color-text-primary)] rounded-xl text-[12.5px] font-semibold cursor-pointer"
              >
                ফর্মে থাকুন
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowDiscardConfirm(false);
                  void cleanupUnsavedSessionUploads();
                  onClose();
                }}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-[12.5px] font-bold cursor-pointer"
              >
                হ্যাঁ, বের হন
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </ErrorBoundary>,
    document.body
  );
}
