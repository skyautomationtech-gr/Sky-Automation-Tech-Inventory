import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  GitMerge,
  ImagePlus,
  Link2,
  Loader2,
  Lock,
  Minus,
  Package,
  Pencil,
  Phone,
  Plus,
  Receipt,
  RotateCcw,
  Sparkles,
  Trash2,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import {
  Category,
  CompanySettings,
  Customer,
  PreOrderPaymentMethod,
  Product,
  RolePermissionsMap,
  SubBrand,
  Supplier,
  UserProfile,
} from '../../types';
import {
  getSellingSubBrands,
  getUserAllowedSubBrandIds,
  normalizeSubBrandCode,
  resolveDefaultSellingSubBrand,
} from '../../utils/subBrands';
import {
  MAX_PRE_ORDER_ITEMS,
  PRE_ORDER_PAYMENT_METHODS,
  formatBDT,
  getTodayIsoDate,
  hasPermission,
  isPreOrderAdminRole,
  isValidBdPhone,
  normalizeBdPhone,
} from '../../preOrders/constants';
import {
  getInitialPreOrderStatus,
  roundMoney,
  toPaisa,
} from '../../preOrders/calculations';
import {
  CREATE_PRE_ORDER_STEPS,
  CreatePreOrderStepId,
  buildCreatePreOrderPayload,
  canJumpToWizardStep,
  computeWizardFinancialsPreview,
  extractLineIdFromFieldKey,
  getFirstInvalidFieldKey,
  validateAllCreatePreOrderSteps,
  validateCreatePreOrderStep,
} from '../../preOrders/createPreOrderWizard';
import {
  deleteMediaObject,
  uploadPreOrderImage,
  validateImageFile,
} from '../../preOrders/imageUpload';
import { formatBytesCompact } from '../../utils/mediaUpload';
import { getImageUrl, imgUrl } from '../../utils/imgUrl';
import { getModalEscapeStackSize } from '../../hooks/useBodyScrollLock';
import { registerNativeOverlayBackHandler } from '../../utils/androidBackButton';
import {
  addProductColor,
  addProductModel,
  addSupplier,
  getProductColors,
  getProductModels,
  getSuppliers,
} from '../../firebase/db';
import {
  CreatePreOrderResult,
  actorFromUser,
  createPreOrder,
  lookupCustomerByPhone,
} from '../../firebase/preOrderDb';
import {
  Button,
  Card,
  ConfirmDialog,
  CurrencyInput,
  Drawer,
  FormField,
  Input,
  Select,
  Textarea,
  useToast,
} from '../../design-system';
import { PreOrderStatusBadge, SubBrandBadge } from './PreOrderStatusBadge';
import AttributeCombobox, { AttributeOption } from '../AttributeCombobox';
import {
  formatPriceRange,
  formatVariantLabel,
  getActiveVariants,
  getProductSellingPriceRange,
  normalizeAttributeCompareKey,
  normalizeAttributeName,
  resolveVariantCostPrice,
  resolveVariantSellingPrice,
} from '../../utils/productVariants';

export interface CreatePreOrderViewProps {
  user: UserProfile;
  rolePermissions: RolePermissionsMap | null;
  products: Product[];
  categories: Category[];
  companySettings?: CompanySettings | null;
  subBrands?: SubBrand[];
  globalBrandFilter?: string;
  onCancel: () => void;
  onCreated: (result: CreatePreOrderResult) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

interface DraftPreOrderLine {
  itemId: string;
  linkedProductId: string;
  linkedVariantId: string;
  productName: string;
  category: string;
  sku: string;
  model: string;
  variant: string;
  color: string;
  qty: number;
  sellingUnitPrice: string;
  chinaUnitCost: string;
  notes: string;
  imageFile: File | null;
  imagePreview: string;
  uploadedImageUrl: string;
  uploadedThumbUrl: string;
  storagePath?: string;
  thumbStoragePath?: string;
  uploadStatus: 'idle' | 'preparing' | 'uploading' | 'done' | 'failed';
  uploadProgress: number;
  uploadError?: string;
  uploadErrorCode?: string;
  compressedBytes?: number;
  fallbackUsed?: boolean;
}

function getLocalDateTimeInputValue(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function createEmptyLine(itemId: string): DraftPreOrderLine {
  return {
    itemId,
    linkedProductId: '',
    linkedVariantId: '',
    productName: '',
    category: '',
    sku: '',
    model: '',
    variant: '',
    color: '',
    qty: 1,
    sellingUnitPrice: '',
    chinaUnitCost: '',
    notes: '',
    imageFile: null,
    imagePreview: '',
    uploadedImageUrl: '',
    uploadedThumbUrl: '',
    uploadStatus: 'idle',
    uploadProgress: 0,
  };
}

function isLineTouched(line: DraftPreOrderLine): boolean {
  return Boolean(
    line.linkedProductId ||
      line.linkedVariantId ||
      line.productName.trim() ||
      line.sku.trim() ||
      line.model.trim() ||
      line.variant.trim() ||
      line.color.trim() ||
      line.notes.trim() ||
      Number(line.sellingUnitPrice) > 0 ||
      Number(line.chinaUnitCost) > 0 ||
      line.qty > 1 ||
      line.imageFile ||
      line.imagePreview
  );
}

function getLineIdentitySignature(line: DraftPreOrderLine): string {
  if (line.linkedProductId) {
    return `cat:${line.linkedProductId}:${line.linkedVariantId || 'default'}`;
  }
  const name = line.productName.trim().toLowerCase();
  if (!name) return '';
  return `custom:${name}:${line.model.trim().toLowerCase()}:${line.variant.trim().toLowerCase()}:${line.color
    .trim()
    .toLowerCase()}`;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export const CreatePreOrderView: React.FC<CreatePreOrderViewProps> = ({
  user,
  rolePermissions,
  products,
  categories,
  companySettings,
  subBrands,
  globalBrandFilter,
  onCancel,
  onCreated,
  onDirtyChange,
}) => {
  const toast = useToast();

  const canCreate = hasPermission(user, rolePermissions, 'preOrderCreate');
  const canViewProfit = hasPermission(user, rolePermissions, 'preOrderViewProfit');
  const canViewChinaCost =
    hasPermission(user, rolePermissions, 'preOrderSupplier') || canViewProfit;
  const isAdminActor = isPreOrderAdminRole(user.role);
  const canAddSupplier =
    hasPermission(user, rolePermissions, 'preOrderSupplier') || canCreate;

  const activeSellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: false, companySettings }),
    [subBrands, companySettings]
  );

  const allowedSubBrands = useMemo<string[]>(() => {
    const ids = getUserAllowedSubBrandIds(user, subBrands, {
      includeInactive: false,
      companySettings,
    });
    return ids.length > 0 ? ids : activeSellingSubBrands.map((sb) => sb.shortCode);
  }, [user, subBrands, companySettings, activeSellingSubBrands]);

  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey());
  const submitInFlightRef = useRef<boolean>(false);
  const lookupSeqRef = useRef<number>(0);
  const lineSeqRef = useRef<number>(2);
  const wizardTopRef = useRef<HTMLDivElement | null>(null);
  const formRootRef = useRef<HTMLFormElement | null>(null);
  const hasMountedStepRef = useRef<boolean>(false);

  // Wizard Navigation State
  const [currentStep, setCurrentStep] = useState<CreatePreOrderStepId>(1);
  const [maxValidatedStep, setMaxValidatedStep] = useState<CreatePreOrderStepId>(1);
  const [stepDirection, setStepDirection] = useState<'forward' | 'back'>('forward');
  const [expandedLineIds, setExpandedLineIds] = useState<Record<string, boolean>>({
    'item-1': true,
  });

  // Section 1 — Customer
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerWhatsapp, setCustomerWhatsapp] = useState('');
  const [whatsappSameAsPhone, setWhatsappSameAsPhone] = useState(true);
  const [customerAddress, setCustomerAddress] = useState('');
  const [existingCustomer, setExistingCustomer] = useState<Customer | null>(null);
  const [isLookingUpCustomer, setIsLookingUpCustomer] = useState(false);
  const [customerLookupDonePhone, setCustomerLookupDonePhone] = useState('');

  // Section 2 — Multi-Line Order Items
  const [lines, setLines] = useState<DraftPreOrderLine[]>(() => [createEmptyLine('item-1')]);
  const [dismissedDuplicatePairs, setDismissedDuplicatePairs] = useState<Record<string, boolean>>({});
  const [pendingRemoveLineId, setPendingRemoveLineId] = useState<string | null>(null);

  // Section 3 — Order-Level Charges & Totals
  const [shippingCost, setShippingCost] = useState<string>('');
  const [deliveryCharge, setDeliveryCharge] = useState<string>('0');
  const [discount, setDiscount] = useState<string>('0');

  // Section 4 — Advance Payment
  const [advanceAmount, setAdvanceAmount] = useState<string>('0');
  const [paymentMethod, setPaymentMethod] = useState<PreOrderPaymentMethod>('bKash');
  const [paymentRefNo, setPaymentRefNo] = useState('');
  const [initDuplicateNeedsOverride, setInitDuplicateNeedsOverride] = useState(false);
  const [initDuplicateOverrideReason, setInitDuplicateOverrideReason] = useState('');
  const [paymentReceivedAt, setPaymentReceivedAt] = useState<string>(() =>
    getLocalDateTimeInputValue()
  );
  const [autoVerifyAdvance, setAutoVerifyAdvance] = useState<boolean>(() =>
    isPreOrderAdminRole(user.role)
  );
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptPreview, setReceiptPreview] = useState('');
  const [uploadedReceiptUrl, setUploadedReceiptUrl] = useState('');
  const [receiptStoragePath, setReceiptStoragePath] = useState<string | undefined>(undefined);
  const [receiptUploadStatus, setReceiptUploadStatus] = useState<
    'idle' | 'preparing' | 'uploading' | 'done' | 'failed'
  >('idle');
  const [receiptUploadProgress, setReceiptUploadProgress] = useState(0);
  const [receiptUploadError, setReceiptUploadError] = useState<string | undefined>(undefined);
  const [receiptUploadErrorCode, setReceiptUploadErrorCode] = useState<string | undefined>(
    undefined
  );
  const [receiptCompressedBytes, setReceiptCompressedBytes] = useState<number | undefined>(
    undefined
  );
  const [receiptFallbackUsed, setReceiptFallbackUsed] = useState(false);

  const lineUploadPromisesRef = useRef<Map<string, Promise<string | null>>>(new Map());
  const lineAbortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const receiptUploadPromiseRef = useRef<Promise<string | null> | null>(null);
  const receiptAbortRef = useRef<AbortController | null>(null);
  const linesRef = useRef<DraftPreOrderLine[]>(lines);
  linesRef.current = lines;
  const sessionUploadedPathsRef = useRef<Array<{ storagePath?: string; thumbStoragePath?: string }>>(
    []
  );
  const savedSuccessRef = useRef(false);
  const [submitWaitPercent, setSubmitWaitPercent] = useState(0);

  // Section 5 — Supplier & Dates
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [loadingSuppliers, setLoadingSuppliers] = useState(false);
  const [supplierId, setSupplierId] = useState('');
  const [supplierOrderRef, setSupplierOrderRef] = useState('');
  const [orderDate, setOrderDate] = useState<string>(() => getTodayIsoDate());
  const [estimatedDeliveryDate, setEstimatedDeliveryDate] = useState('');
  const [subBrand, setSubBrand] = useState<string>(() =>
    resolveDefaultSellingSubBrand({
      globalBrandFilter,
      user,
      subBrands,
      companySettings,
    })
  );
  const [notes, setNotes] = useState('');
  const [internalNotes, setInternalNotes] = useState('');

  // Submission & validation state
  const [submitting, setSubmitting] = useState(false);
  const [submitStatusText, setSubmitStatusText] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);

  // Quick Add Supplier Drawer
  const [showAddSupplier, setShowAddSupplier] = useState(false);
  const [newSupName, setNewSupName] = useState('');
  const [newSupPhone, setNewSupPhone] = useState('');
  const [newSupCompany, setNewSupCompany] = useState('');
  const [newSupAddress, setNewSupAddress] = useState('');
  const [savingSupplier, setSavingSupplier] = useState(false);

  const currentStepRef = useRef<CreatePreOrderStepId>(currentStep);
  currentStepRef.current = currentStep;
  const submittingRef = useRef<boolean>(submitting);
  submittingRef.current = submitting;

  const goToStep = useCallback((target: CreatePreOrderStepId) => {
    setCurrentStep((prev) => {
      if (prev === target) return prev;
      setStepDirection(target > prev ? 'forward' : 'back');
      return target;
    });
  }, []);

  // Scroll reset when switching steps
  useEffect(() => {
    if (!hasMountedStepRef.current) {
      hasMountedStepRef.current = true;
      return;
    }
    const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
    if (wizardTopRef.current) {
      wizardTopRef.current.scrollIntoView({ behavior, block: 'start' });
    } else if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior });
    }
  }, [currentStep]);

  // Android Back (Part 5 native stack) & Escape key support for steps 2–4
  useEffect(() => {
    const unregisterNativeBack = registerNativeOverlayBackHandler(() => {
      if (submittingRef.current) return true;
      if (currentStepRef.current > 1) {
        goToStep((currentStepRef.current - 1) as CreatePreOrderStepId);
        return true;
      }
      return false;
    });
    return unregisterNativeBack;
  }, [goToStep]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (submittingRef.current) return;
      if (getModalEscapeStackSize() > 0) return;
      if (typeof document !== 'undefined' && document.querySelector('[role="listbox"]')) return;
      if (currentStepRef.current > 1) {
        e.preventDefault();
        goToStep((currentStepRef.current - 1) as CreatePreOrderStepId);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [goToStep]);

  useEffect(() => {
    let active = true;
    setLoadingSuppliers(true);
    getSuppliers()
      .then((list) => {
        if (active) setSuppliers(list.filter((s) => s.status !== 'inactive'));
      })
      .catch((err) => {
        console.warn('Could not load suppliers:', err);
      })
      .finally(() => {
        if (active) setLoadingSuppliers(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const [sharedColors, setSharedColors] = useState<AttributeOption[]>([]);
  const [sharedModels, setSharedModels] = useState<AttributeOption[]>([]);

  useEffect(() => {
    let active = true;
    Promise.all([
      getProductColors().catch(() => []),
      getProductModels().catch(() => []),
    ]).then(([colors, models]) => {
      if (!active) return;
      setSharedColors(colors || []);
      setSharedModels(models || []);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleCreateSharedColor = async (rawName: string) => {
    const clean = normalizeAttributeName(rawName);
    if (!clean) return '';
    const existing = sharedColors.find(
      (c) => normalizeAttributeCompareKey(c.name) === normalizeAttributeCompareKey(clean)
    );
    if (existing) return existing;
    const createdAttr = await addProductColor(clean);
    const created: AttributeOption = { id: createdAttr.id, name: createdAttr.name };
    setSharedColors((prev) =>
      prev.some((c) => normalizeAttributeCompareKey(c.name) === normalizeAttributeCompareKey(clean))
        ? prev
        : [...prev, created]
    );
    return created;
  };

  const handleCreateSharedModel = async (rawName: string) => {
    const clean = normalizeAttributeName(rawName);
    if (!clean) return '';
    const existing = sharedModels.find(
      (m) => normalizeAttributeCompareKey(m.name) === normalizeAttributeCompareKey(clean)
    );
    if (existing) return existing;
    const createdAttr = await addProductModel(clean);
    const created: AttributeOption = { id: createdAttr.id, name: createdAttr.name };
    setSharedModels((prev) =>
      prev.some((m) => normalizeAttributeCompareKey(m.name) === normalizeAttributeCompareKey(clean))
        ? prev
        : [...prev, created]
    );
    return created;
  };

  useEffect(() => {
    if (!allowedSubBrands.includes(subBrand)) {
      setSubBrand(
        resolveDefaultSellingSubBrand({
          globalBrandFilter,
          user,
          subBrands,
          companySettings,
        })
      );
    }
  }, [allowedSubBrands, subBrand, globalBrandFilter, user, subBrands, companySettings]);

  useEffect(() => {
    const code = normalizeSubBrandCode(globalBrandFilter);
    if (code && allowedSubBrands.includes(code)) {
      setSubBrand(code);
    }
  }, [globalBrandFilter, allowedSubBrands]);

  useEffect(() => {
    if (whatsappSameAsPhone) {
      setCustomerWhatsapp(customerPhone);
    }
  }, [whatsappSameAsPhone, customerPhone]);

  const isDirty = useMemo(() => {
    return Boolean(
      customerPhone.trim() ||
        customerName.trim() ||
        customerAddress.trim() ||
        lines.length > 1 ||
        lines.some((l) => isLineTouched(l)) ||
        Number(advanceAmount) > 0 ||
        Number(deliveryCharge) > 0 ||
        Number(discount) > 0 ||
        Number(shippingCost) > 0 ||
        supplierId ||
        notes.trim() ||
        internalNotes.trim()
    );
  }, [
    customerPhone,
    customerName,
    customerAddress,
    lines,
    advanceAmount,
    deliveryCharge,
    discount,
    shippingCost,
    supplierId,
    notes,
    internalNotes,
  ]);

  useEffect(() => {
    onDirtyChange?.(isDirty && !submitting);
    return () => onDirtyChange?.(false);
  }, [isDirty, submitting, onDirtyChange]);

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty && !submitting) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty, submitting]);

  // Cleanup any in-flight uploads & orphaned newly uploaded Storage objects if form is abandoned
  useEffect(() => {
    return () => {
      lineAbortControllersRef.current.forEach((ctrl) => ctrl.abort());
      lineAbortControllersRef.current.clear();
      receiptAbortRef.current?.abort();
      if (!savedSuccessRef.current) {
        sessionUploadedPathsRef.current.forEach((entry) => {
          void deleteMediaObject(entry.storagePath, entry.thumbStoragePath);
        });
      }
      linesRef.current.forEach((l) => {
        if (l.imagePreview && l.imagePreview.startsWith('blob:')) {
          URL.revokeObjectURL(l.imagePreview);
        }
      });
    };
  }, []);

  // Automatic Customer Phone Lookup
  useEffect(() => {
    const norm = normalizeBdPhone(customerPhone);
    if (!isValidBdPhone(norm)) {
      setExistingCustomer(null);
      setCustomerLookupDonePhone('');
      setIsLookingUpCustomer(false);
      return;
    }
    if (norm === customerLookupDonePhone) return;

    const seq = ++lookupSeqRef.current;
    setIsLookingUpCustomer(true);
    const timer = setTimeout(async () => {
      try {
        const found = await lookupCustomerByPhone(norm);
        if (seq !== lookupSeqRef.current) return;
        setCustomerLookupDonePhone(norm);
        if (found) {
          setExistingCustomer(found);
          setCustomerName(found.name || '');
          setCustomerAddress(found.address || '');
          const foundWa = found.whatsapp ? normalizeBdPhone(found.whatsapp) : norm;
          if (foundWa && foundWa !== norm) {
            setWhatsappSameAsPhone(false);
            setCustomerWhatsapp(foundWa);
          } else {
            setWhatsappSameAsPhone(true);
            setCustomerWhatsapp(norm);
          }
          setFieldErrors((prev) => {
            const next = { ...prev };
            delete next.customerPhone;
            delete next.customerName;
            delete next.customerAddress;
            return next;
          });
        } else {
          setExistingCustomer(null);
        }
      } catch (err) {
        if (seq === lookupSeqRef.current) {
          console.warn('Customer phone lookup failed:', err);
        }
      } finally {
        if (seq === lookupSeqRef.current) {
          setIsLookingUpCustomer(false);
        }
      }
    }, 260);

    return () => clearTimeout(timer);
  }, [customerPhone, customerLookupDonePhone]);

  // Central Financial Calculations (Single Source of Truth across all lines)
  const parsedShipping = canViewChinaCost ? Number(shippingCost || 0) : 0;
  const parsedAdvance = Number(advanceAmount || 0);

  const canAutoVerifyCash = isAdminActor && paymentMethod === 'Cash';
  const shouldVerify = canAutoVerifyCash && autoVerifyAdvance;

  const financials = useMemo(
    () =>
      computeWizardFinancialsPreview({
        lines,
        canViewChinaCost,
        deliveryCharge,
        discount,
        shippingCost,
        advanceAmount,
        shouldVerify,
      }),
    [lines, canViewChinaCost, deliveryCharge, discount, shippingCost, advanceAmount, shouldVerify]
  );

  const totalChinaProductCost = useMemo(() => {
    if (!canViewChinaCost) return 0;
    const paisa = lines.reduce((sum, it) => {
      const q = Math.max(0, Math.round(Number(it.qty) || 0));
      const china = Number.isFinite(Number(it.chinaUnitCost))
        ? Math.max(0, Number(it.chinaUnitCost) || 0)
        : 0;
      return sum + Math.round(q * toPaisa(china));
    }, 0);
    return paisa / 100;
  }, [lines, canViewChinaCost]);

  const startStatus = getInitialPreOrderStatus(parsedAdvance);

  const productLinkOptions = useMemo(() => {
    return products
      .filter((p) => !p.archived)
      .map((p) => {
        const total = p.totalStock ?? p.stock ?? 0;
        const avail = Math.max(0, total - (p.reservedQty || 0));
        const priceRange = getProductSellingPriceRange(p);
        return {
          value: p.id,
          label: p.name,
          sublabel: [
            p.sku ? `SKU: ${p.sku}` : '',
            p.category || '',
            `Avail: ${avail} / Stock: ${total}`,
          ]
            .filter(Boolean)
            .join(' • '),
          badge:
            priceRange.min > 0
              ? priceRange.isRange
                ? formatPriceRange(priceRange)
                : formatBDT(priceRange.min)
              : undefined,
        };
      });
  }, [products]);

  const baseCategoryNames = useMemo(() => {
    const names = new Set<string>(categories.map((c) => c.name).filter(Boolean));
    lines.forEach((l) => {
      if (l.category) names.add(l.category);
    });
    return Array.from(names).map((name) => ({ value: name, label: name }));
  }, [categories, lines]);

  const supplierOptions = useMemo(() => {
    return suppliers.map((s) => ({
      value: s.id,
      label: s.name,
      sublabel: [s.supplierCode, s.companyName, s.phone].filter(Boolean).join(' • '),
    }));
  }, [suppliers]);

  const selectedSupplier = useMemo(
    () => suppliers.find((s) => s.id === supplierId),
    [suppliers, supplierId]
  );

  // Helper to update a single line safely
  const updateLine = (itemId: string, patch: Partial<DraftPreOrderLine>) => {
    setLines((prev) => prev.map((l) => (l.itemId === itemId ? { ...l, ...patch } : l)));
  };

  const clearItemError = (key: string) => {
    if (fieldErrors[key]) {
      setFieldErrors((p) => {
        const copy = { ...p };
        delete copy[key];
        return copy;
      });
    }
  };

  const toggleLineExpanded = (itemId: string) => {
    setExpandedLineIds((prev) => ({
      ...prev,
      [itemId]: !prev[itemId],
    }));
  };

  const handleAddLine = () => {
    if (lines.length >= MAX_PRE_ORDER_ITEMS) {
      toast.warning(`Maximum ${MAX_PRE_ORDER_ITEMS} line items allowed per pre-order.`);
      return;
    }
    const newId = `item-${lineSeqRef.current++}`;
    setLines((prev) => [...prev, createEmptyLine(newId)]);
    setExpandedLineIds((prev) => ({ ...prev, [newId]: true }));
  };

  const handleDuplicateLine = (index: number) => {
    if (lines.length >= MAX_PRE_ORDER_ITEMS) {
      toast.warning(`Maximum ${MAX_PRE_ORDER_ITEMS} line items allowed per pre-order.`);
      return;
    }
    const src = lines[index];
    if (!src) return;
    const newId = `item-${lineSeqRef.current++}`;
    const clone: DraftPreOrderLine = {
      ...src,
      itemId: newId,
    };
    setLines((prev) => {
      const next = [...prev];
      next.splice(index + 1, 0, clone);
      return next;
    });
    setExpandedLineIds((prev) => ({ ...prev, [newId]: true }));
  };

  const handleMoveLine = (index: number, dir: -1 | 1) => {
    const targetIdx = index + dir;
    if (targetIdx < 0 || targetIdx >= lines.length) return;
    setLines((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(targetIdx, 0, moved);
      return next;
    });
  };

  const handleRequestRemoveLine = (itemId: string) => {
    if (lines.length <= 1) return;
    const target = lines.find((l) => l.itemId === itemId);
    if (target && isLineTouched(target)) {
      setPendingRemoveLineId(itemId);
    } else {
      cleanupLineMedia(itemId);
      setLines((prev) => prev.filter((l) => l.itemId !== itemId));
      setExpandedLineIds((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
    }
  };

  const confirmRemoveLine = () => {
    if (!pendingRemoveLineId) return;
    cleanupLineMedia(pendingRemoveLineId);
    setLines((prev) =>
      prev.length > 1 ? prev.filter((l) => l.itemId !== pendingRemoveLineId) : prev
    );
    setExpandedLineIds((prev) => {
      const next = { ...prev };
      delete next[pendingRemoveLineId];
      return next;
    });
    setPendingRemoveLineId(null);
  };

  // Detect duplicate signature across lines
  const duplicateMatches = useMemo(() => {
    const firstBySig = new Map<string, { idx: number; itemId: string }>();
    const dupMap: Record<string, { targetIdx: number; targetItemId: string; sig: string }> = {};
    lines.forEach((l, idx) => {
      const sig = getLineIdentitySignature(l);
      if (!sig) return;
      const existing = firstBySig.get(sig);
      if (existing) {
        dupMap[l.itemId] = {
          targetIdx: existing.idx,
          targetItemId: existing.itemId,
          sig,
        };
      } else {
        firstBySig.set(sig, { idx, itemId: l.itemId });
      }
    });
    return dupMap;
  }, [lines]);

  const handleMergeDuplicateLine = (sourceItemId: string, targetItemId: string) => {
    setLines((prev) => {
      const src = prev.find((l) => l.itemId === sourceItemId);
      const tgt = prev.find((l) => l.itemId === targetItemId);
      if (!src || !tgt) return prev;
      return prev
        .map((l) =>
          l.itemId === targetItemId
            ? { ...l, qty: Math.max(1, (Number(l.qty) || 1) + (Number(src.qty) || 1)) }
            : l
        )
        .filter((l) => l.itemId !== sourceItemId);
    });
    setExpandedLineIds((prev) => {
      const next = { ...prev };
      delete next[sourceItemId];
      return next;
    });
    toast.success('Merged quantities into a single line item.');
  };

  const handleLinkProductChange = (itemId: string, prodId: string) => {
    clearItemError(`item_${itemId}_productName`);
    clearItemError(`item_${itemId}_sellingUnitPrice`);
    if (!prodId) {
      updateLine(itemId, { linkedProductId: '', linkedVariantId: '' });
      return;
    }
    const found = products.find((p) => p.id === prodId);
    if (!found) return;

    const currentLine = lines.find((l) => l.itemId === itemId);
    const activeVars = getActiveVariants(found);
    const firstVar = activeVars[0];
    const patch: Partial<DraftPreOrderLine> = {
      linkedProductId: prodId,
      linkedVariantId: '',
      productName: found.name,
      category: found.category || currentLine?.category || '',
      sku: firstVar?.variantSku || found.sku || currentLine?.sku || '',
    };

    if (firstVar) {
      patch.linkedVariantId = firstVar.id;
      patch.color = firstVar.color || '';
      patch.model = firstVar.model || '';
      patch.variant =
        firstVar.variantNote || [firstVar.color, firstVar.model].filter(Boolean).join(' / ');
    } else {
      patch.model = found.model || '';
      patch.color = found.color || '';
    }

    const resolvedSell = resolveVariantSellingPrice(found, firstVar);
    if (resolvedSell > 0) {
      patch.sellingUnitPrice = String(resolvedSell);
    }
    const resolvedCost = firstVar
      ? resolveVariantCostPrice(found, firstVar)
      : Number(found.purchasePrice ?? found.costPrice) || 0;
    if (canViewChinaCost && resolvedCost > 0 && !currentLine?.chinaUnitCost) {
      patch.chinaUnitCost = String(resolvedCost);
    }
    const catalogImg =
      found.imageUrl ||
      (Array.isArray(found.images) ? found.images[0] : '') ||
      (Array.isArray(found.imageUrls) ? found.imageUrls[0] : '') ||
      '';
    const catalogThumb =
      (Array.isArray(found.imageThumbs) ? found.imageThumbs[0] : '') || '';
    if (catalogImg || catalogThumb) {
      cleanupLineMedia(itemId);
      patch.imageFile = null;
      patch.imagePreview = catalogThumb || catalogImg;
      patch.uploadedImageUrl = catalogImg || catalogThumb;
      patch.uploadedThumbUrl = catalogThumb;
      patch.uploadStatus = 'done';
      patch.uploadProgress = 100;
      patch.uploadError = undefined;
      patch.uploadErrorCode = undefined;
      patch.storagePath = undefined;
      patch.thumbStoragePath = undefined;
    }
    updateLine(itemId, patch);
  };

  const handleVariantSelect = (itemId: string, prodId: string, varId: string) => {
    if (!varId) {
      updateLine(itemId, { linkedVariantId: '' });
      return;
    }
    const foundProd = products.find((p) => p.id === prodId);
    const varItem = foundProd?.variants?.find((v) => v.id === varId);
    if (!varItem) {
      updateLine(itemId, { linkedVariantId: varId });
      return;
    }
    const sellPrice = resolveVariantSellingPrice(foundProd, varItem);
    const costPrice = canViewChinaCost ? resolveVariantCostPrice(foundProd, varItem) : 0;
    const currentLine = linesRef.current.find((l) => l.itemId === itemId);
    const fallbackProdImg =
      foundProd?.imageUrl ||
      (Array.isArray(foundProd?.images) ? foundProd.images[0] : '') ||
      (Array.isArray(foundProd?.imageUrls) ? foundProd.imageUrls[0] : '') ||
      '';
    const fallbackProdThumb =
      (Array.isArray(foundProd?.imageThumbs) ? foundProd.imageThumbs[0] : '') || '';
    updateLine(itemId, {
      linkedVariantId: varId,
      sku: varItem.variantSku || foundProd?.sku || '',
      color: varItem.color || '',
      model: varItem.model || '',
      variant: varItem.variantNote || [varItem.color, varItem.model].filter(Boolean).join(' / '),
      ...(sellPrice > 0 ? { sellingUnitPrice: String(sellPrice) } : {}),
      ...(canViewChinaCost && costPrice > 0 ? { chinaUnitCost: String(costPrice) } : {}),
      ...(!currentLine?.uploadedImageUrl &&
      !currentLine?.imageFile &&
      (fallbackProdImg || fallbackProdThumb)
        ? {
            imagePreview: fallbackProdThumb || fallbackProdImg,
            uploadedImageUrl: fallbackProdImg || fallbackProdThumb,
            uploadedThumbUrl: fallbackProdThumb,
            uploadStatus: 'done' as const,
            uploadProgress: 100,
          }
        : {}),
    });
  };

  const handleAutoSku = (itemId: string, productNameVal: string, index: number) => {
    const base = (productNameVal || 'ITEM')
      .replace(/[^a-zA-Z0-9]/g, '')
      .toUpperCase()
      .slice(0, 4)
      .padEnd(3, 'X');
    const suffix = String(Date.now()).slice(-4);
    updateLine(itemId, { sku: `PO-${subBrand}-${base}-${index + 1}${suffix.slice(-2)}` });
  };

  const cleanupLineMedia = (itemId: string) => {
    lineAbortControllersRef.current.get(itemId)?.abort();
    lineAbortControllersRef.current.delete(itemId);
    lineUploadPromisesRef.current.delete(itemId);
    const existing = linesRef.current.find((l) => l.itemId === itemId);
    if (!existing) return;
    if (existing.imagePreview && existing.imagePreview.startsWith('blob:')) {
      URL.revokeObjectURL(existing.imagePreview);
    }
    if (existing.storagePath) {
      const stillUsedElsewhere = linesRef.current.some(
        (l) => l.itemId !== itemId && l.storagePath === existing.storagePath
      );
      if (!stillUsedElsewhere) {
        void deleteMediaObject(existing.storagePath, existing.thumbStoragePath);
      }
    }
  };

  const startLineBackgroundUpload = (itemId: string, file: File) => {
    lineAbortControllersRef.current.get(itemId)?.abort();
    const controller = new AbortController();
    lineAbortControllersRef.current.set(itemId, controller);

    updateLine(itemId, {
      uploadStatus: 'preparing',
      uploadProgress: 5,
      uploadError: undefined,
      uploadErrorCode: undefined,
    });

    let compressedSizeBytes: number | undefined;
    const uploadPromise = uploadPreOrderImage(file, 'products', {
      signal: controller.signal,
      onMeta: (meta) => {
        compressedSizeBytes = meta.sizeBytes;
      },
      onPhase: (phase) => {
        if (controller.signal.aborted) return;
        updateLine(itemId, { uploadStatus: phase === 'preparing' ? 'preparing' : 'uploading' });
      },
      onProgress: (pct) => {
        if (controller.signal.aborted) return;
        updateLine(itemId, { uploadProgress: pct });
      },
    })
      .then((url) => {
        if (controller.signal.aborted) return null;
        updateLine(itemId, {
          uploadStatus: 'done',
          uploadProgress: 100,
          uploadedImageUrl: url,
          uploadedThumbUrl: getImageUrl(url, { width: 200 }),
          storagePath: undefined,
          thumbStoragePath: undefined,
          compressedBytes: compressedSizeBytes,
          fallbackUsed: false,
          uploadError: undefined,
          uploadErrorCode: undefined,
        });
        return url;
      })
      .catch((err: any) => {
        if (controller.signal.aborted || err?.code === 'storage/canceled') return null;
        const code = err?.code || 'upload-failed';
        const message = err?.message || 'Photo upload failed.';
        console.error('[CreatePreOrderView] Line image upload failed:', code, err);
        updateLine(itemId, {
          uploadStatus: 'failed',
          uploadProgress: 0,
          uploadError: message,
          uploadErrorCode: code,
        });
        toast.error(`Item photo failed (${code}): ${message}`);
        return null;
      })
      .finally(() => {
        if (lineAbortControllersRef.current.get(itemId) === controller) {
          lineAbortControllersRef.current.delete(itemId);
        }
      });

    lineUploadPromisesRef.current.set(itemId, uploadPromise);
    return uploadPromise;
  };

  const handleLineImageSelect = (itemId: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const err = validateImageFile(file);
    if (err) {
      toast.error(err);
      return;
    }
    cleanupLineMedia(itemId);
    const blobUrl = URL.createObjectURL(file);
    updateLine(itemId, {
      imageFile: file,
      uploadedImageUrl: '',
      uploadedThumbUrl: '',
      storagePath: undefined,
      thumbStoragePath: undefined,
      imagePreview: blobUrl,
      uploadStatus: 'preparing',
      uploadProgress: 5,
      uploadError: undefined,
      uploadErrorCode: undefined,
      compressedBytes: undefined,
      fallbackUsed: false,
    });
    void startLineBackgroundUpload(itemId, file);
  };

  const handleClearLineImage = (itemId: string) => {
    cleanupLineMedia(itemId);
    updateLine(itemId, {
      imageFile: null,
      imagePreview: '',
      uploadedImageUrl: '',
      uploadedThumbUrl: '',
      storagePath: undefined,
      thumbStoragePath: undefined,
      uploadStatus: 'idle',
      uploadProgress: 0,
      uploadError: undefined,
      uploadErrorCode: undefined,
      compressedBytes: undefined,
      fallbackUsed: false,
    });
  };

  const cleanupReceiptMedia = () => {
    receiptAbortRef.current?.abort();
    receiptAbortRef.current = null;
    receiptUploadPromiseRef.current = null;
    if (receiptPreview && receiptPreview.startsWith('blob:')) {
      URL.revokeObjectURL(receiptPreview);
    }
    if (receiptStoragePath) {
      void deleteMediaObject(receiptStoragePath);
    }
  };

  const startReceiptBackgroundUpload = (file: File) => {
    receiptAbortRef.current?.abort();
    const controller = new AbortController();
    receiptAbortRef.current = controller;

    setReceiptUploadStatus('preparing');
    setReceiptUploadProgress(5);
    setReceiptUploadError(undefined);
    setReceiptUploadErrorCode(undefined);

    let compressedSizeBytes: number | undefined;
    const p = uploadPreOrderImage(file, 'receipts', {
      signal: controller.signal,
      onMeta: (meta) => {
        compressedSizeBytes = meta.sizeBytes;
      },
      onPhase: (phase) => {
        if (!controller.signal.aborted) {
          setReceiptUploadStatus(phase === 'preparing' ? 'preparing' : 'uploading');
        }
      },
      onProgress: (pct) => {
        if (!controller.signal.aborted) {
          setReceiptUploadProgress(pct);
        }
      },
    })
      .then((url) => {
        if (controller.signal.aborted) return null;
        setUploadedReceiptUrl(url);
        setReceiptStoragePath(undefined);
        setReceiptCompressedBytes(compressedSizeBytes);
        setReceiptFallbackUsed(false);
        setReceiptUploadStatus('done');
        setReceiptUploadProgress(100);
        return url;
      })
      .catch((err: any) => {
        if (controller.signal.aborted || err?.code === 'storage/canceled') return null;
        const code = err?.code || 'upload-failed';
        const message = err?.message || 'Receipt upload failed.';
        console.error('[CreatePreOrderView] Receipt upload failed:', code, err);
        setReceiptUploadStatus('failed');
        setReceiptUploadProgress(0);
        setReceiptUploadError(message);
        setReceiptUploadErrorCode(code);
        toast.error(`Receipt upload failed (${code}): ${message}`);
        return null;
      })
      .finally(() => {
        if (receiptAbortRef.current === controller) {
          receiptAbortRef.current = null;
        }
      });

    receiptUploadPromiseRef.current = p;
    return p;
  };

  const handleReceiptSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const err = validateImageFile(file);
    if (err) {
      toast.error(err);
      return;
    }
    cleanupReceiptMedia();
    setReceiptFile(file);
    setUploadedReceiptUrl('');
    setReceiptStoragePath(undefined);
    setReceiptCompressedBytes(undefined);
    setReceiptFallbackUsed(false);
    setReceiptPreview(URL.createObjectURL(file));
    void startReceiptBackgroundUpload(file);
  };

  const handleClearReceipt = () => {
    cleanupReceiptMedia();
    setReceiptFile(null);
    setReceiptPreview('');
    setUploadedReceiptUrl('');
    setReceiptStoragePath(undefined);
    setReceiptUploadStatus('idle');
    setReceiptUploadProgress(0);
    setReceiptUploadError(undefined);
    setReceiptUploadErrorCode(undefined);
    setReceiptCompressedBytes(undefined);
    setReceiptFallbackUsed(false);
  };

  const handleCreateQuickSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSupName.trim()) {
      toast.error('Supplier name is required.');
      return;
    }
    if (!newSupPhone.trim()) {
      toast.error('Supplier phone / contact is required.');
      return;
    }
    setSavingSupplier(true);
    try {
      const createdId = await addSupplier({
        name: newSupName.trim(),
        companyName: newSupCompany.trim() || undefined,
        phone: newSupPhone.trim(),
        address: newSupAddress.trim() || undefined,
        supplierType: 'Importer',
        subBrand,
        status: 'active',
        createdBy: user.id,
      });
      if (!createdId) {
        throw new Error('Could not create supplier. Please verify your permissions.');
      }
      const updatedList = await getSuppliers();
      setSuppliers(updatedList.filter((s) => s.status !== 'inactive'));
      setSupplierId(createdId);
      setShowAddSupplier(false);
      setNewSupName('');
      setNewSupPhone('');
      setNewSupCompany('');
      setNewSupAddress('');
      toast.success('Supplier created and selected.');
    } catch (err: any) {
      console.error('Quick supplier creation failed:', err);
      toast.error(err?.message || 'Failed to add supplier.');
    } finally {
      setSavingSupplier(false);
    }
  };

  const getValidationSnapshot = () => ({
    customerPhone,
    customerName,
    customerWhatsapp,
    whatsappSameAsPhone,
    customerAddress,
    lines,
    canViewChinaCost,
    shippingCost,
    deliveryCharge,
    discount,
    advanceAmount,
    paymentMethod,
    paymentRefNo,
    initDuplicateNeedsOverride,
    initDuplicateOverrideReason,
    orderDate,
    estimatedDeliveryDate,
    subtotal: financials.subtotal,
    totalAmount: financials.totalAmount,
  });

  const focusFieldByKey = useCallback((fieldKey: string | null) => {
    if (!fieldKey) return;
    const expandLineId = extractLineIdFromFieldKey(fieldKey);
    if (expandLineId) {
      setExpandedLineIds((prev) => ({ ...prev, [expandLineId]: true }));
    }
    const attemptFocus = () => {
      const root = formRootRef.current;
      if (!root) return;
      const wrapper = root.querySelector<HTMLElement>(`[data-field-key="${fieldKey}"]`);
      if (!wrapper) return;
      const focusable = wrapper.querySelector<HTMLElement>(
        'input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])'
      );
      wrapper.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'center',
      });
      if (focusable) {
        focusable.focus({ preventScroll: true });
      }
    };
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => window.requestAnimationFrame(attemptFocus));
    }
  }, []);

  const expandLinesWithErrors = useCallback((errors: Record<string, string>) => {
    const lineIdsToExpand: string[] = [];
    Object.keys(errors).forEach((key) => {
      const lineId = extractLineIdFromFieldKey(key);
      if (lineId) lineIdsToExpand.push(lineId);
    });
    if (lineIdsToExpand.length > 0) {
      setExpandedLineIds((prev) => {
        const next = { ...prev };
        lineIdsToExpand.forEach((id) => {
          next[id] = true;
        });
        return next;
      });
    }
  }, []);

  const handleNextStep = () => {
    if (currentStep >= 4 || submitting) return;
    const snapshot = getValidationSnapshot();
    const stepErrors = validateCreatePreOrderStep(currentStep, snapshot);
    if (Object.keys(stepErrors).length > 0) {
      setFieldErrors((prev) => ({ ...prev, ...stepErrors }));
      expandLinesWithErrors(stepErrors);
      const firstKey = getFirstInvalidFieldKey(stepErrors, lines);
      const firstErr = firstKey ? stepErrors[firstKey] : Object.values(stepErrors)[0];
      toast.error(firstErr);
      focusFieldByKey(firstKey);
      return;
    }

    // Clear errors belonging to the completed step
    setFieldErrors((prev) => {
      const next = { ...prev };
      if (currentStep === 1) {
        delete next.customerPhone;
        delete next.customerName;
        delete next.customerWhatsapp;
        delete next.customerAddress;
      } else if (currentStep === 2) {
        delete next.items;
        Object.keys(next).forEach((k) => {
          if (k.startsWith('item_')) delete next[k];
        });
      } else if (currentStep === 3) {
        delete next.shippingCost;
        delete next.deliveryCharge;
        delete next.discount;
        delete next.advanceAmount;
        delete next.paymentRefNo;
        delete next.initDuplicateOverrideReason;
        delete next.estimatedDeliveryDate;
      }
      return next;
    });

    const nextStep = (currentStep + 1) as CreatePreOrderStepId;
    setMaxValidatedStep((prev) => (nextStep > prev ? nextStep : prev));
    goToStep(nextStep);
  };

  const handleBackStep = () => {
    if (submitting) return;
    if (currentStep > 1) {
      goToStep((currentStep - 1) as CreatePreOrderStepId);
    } else {
      if (isDirty) {
        setShowCancelConfirm(true);
      } else {
        onCancel();
      }
    }
  };

  const handleStepperClick = (targetStep: CreatePreOrderStepId) => {
    if (submitting) return;
    if (!canJumpToWizardStep(targetStep, currentStep, maxValidatedStep)) {
      toast.warning('সামনের ধাপে যেতে আগে বর্তমান ধাপের তথ্য সম্পূর্ণ করুন।');
      return;
    }
    goToStep(targetStep);
  };

  const handleSavePreOrder = async () => {
    if (!canCreate || submitting || submitInFlightRef.current) return;

    const { errors, firstInvalidStep, firstInvalidFieldKey } = validateAllCreatePreOrderSteps(
      getValidationSnapshot()
    );
    setFieldErrors(errors);
    if (firstInvalidStep) {
      expandLinesWithErrors(errors);
      const firstErr = firstInvalidFieldKey
        ? errors[firstInvalidFieldKey]
        : Object.values(errors)[0];
      toast.error(firstErr);
      goToStep(firstInvalidStep);
      focusFieldByKey(firstInvalidFieldKey);
      return;
    }

    submitInFlightRef.current = true;
    setSubmitting(true);
    setSubmitWaitPercent(0);
    try {
      const failedLines = linesRef.current.filter((l) => l.uploadStatus === 'failed');
      if (failedLines.length > 0 || (parsedAdvance > 0 && receiptUploadStatus === 'failed')) {
        if (failedLines.length > 0) {
          goToStep(2);
          setExpandedLineIds((prev) => {
            const next = { ...prev };
            failedLines.forEach((l) => {
              next[l.itemId] = true;
            });
            return next;
          });
        } else {
          goToStep(3);
        }
        toast.error(
          'One or more photos failed to upload. Please click Retry or Remove on the failed photo(s).'
        );
        return;
      }

      const activePromises: Array<Promise<any>> = [];
      linesRef.current.forEach((l) => {
        if (l.imageFile && !l.uploadedImageUrl) {
          const existingP = lineUploadPromisesRef.current.get(l.itemId);
          activePromises.push(existingP || startLineBackgroundUpload(l.itemId, l.imageFile));
        }
      });
      if (parsedAdvance > 0 && receiptFile && !uploadedReceiptUrl) {
        activePromises.push(
          receiptUploadPromiseRef.current || startReceiptBackgroundUpload(receiptFile)
        );
      }

      if (activePromises.length > 0) {
        setSubmitStatusText('Finishing photo upload...');
        const progressTimer = setInterval(() => {
          const currentLines = linesRef.current;
          const activeItems = currentLines.filter((l) => l.imageFile && !l.uploadedImageUrl);
          const pctSum =
            activeItems.reduce((s, l) => s + l.uploadProgress, 0) +
            (parsedAdvance > 0 && receiptFile && !uploadedReceiptUrl ? receiptUploadProgress : 0);
          const denom =
            activeItems.length + (parsedAdvance > 0 && receiptFile && !uploadedReceiptUrl ? 1 : 0);
          if (denom > 0) {
            setSubmitWaitPercent(Math.min(99, Math.round(pctSum / denom)));
          }
        }, 120);
        try {
          await Promise.all(activePromises);
        } finally {
          clearInterval(progressTimer);
        }
      }

      // Re-check latest refs after awaiting uploads
      const latestLines = linesRef.current;
      const postWaitFailed = latestLines.filter((l) => l.uploadStatus === 'failed');
      if (postWaitFailed.length > 0 || (parsedAdvance > 0 && receiptUploadStatus === 'failed')) {
        if (postWaitFailed.length > 0) {
          goToStep(2);
        } else {
          goToStep(3);
        }
        toast.error(
          'Photo upload failed while saving. Click Retry or Remove on the highlighted photo.'
        );
        return;
      }

      setSubmitWaitPercent(100);
      setSubmitStatusText('Saving multi-item pre-order transaction...');
      const parsedReceivedTs = paymentReceivedAt
        ? new Date(paymentReceivedAt).getTime()
        : Date.now();
      const finalReceiptUrl =
        uploadedReceiptUrl ||
        (receiptPreview && !receiptPreview.startsWith('blob:') ? receiptPreview : '');

      const { payload, itemsPayload, totalQty } = buildCreatePreOrderPayload({
        subBrand,
        existingCustomer,
        customerName,
        customerPhone,
        customerWhatsapp,
        whatsappSameAsPhone,
        customerAddress,
        lines: latestLines,
        canViewChinaCost,
        canViewProfit,
        deliveryCharge,
        discount,
        shippingCost,
        orderDate,
        selectedSupplier,
        supplierOrderRef,
        estimatedDeliveryDate,
        notes,
        internalNotes,
        idempotencyKey: idempotencyKeyRef.current,
        companySettings,
        parsedAdvance,
        paymentMethod,
        paymentRefNo,
        finalReceiptUrl,
        parsedReceivedTs,
        shouldVerify,
        initDuplicateOverrideReason,
      });

      const result = await createPreOrder(payload, actorFromUser(user));

      savedSuccessRef.current = true;
      onDirtyChange?.(false);
      toast.success(
        `Pre-Order ${result.preOrderNumber} created (${itemsPayload.length} item${
          itemsPayload.length === 1 ? '' : 's'
        }, ${totalQty} pcs).`
      );
      if (result.trackingSyncWarning) {
        toast.warning(result.trackingSyncWarning);
      }
      onCreated(result);
    } catch (err: any) {
      console.error('Create Pre-Order failed:', err);
      const rawMsg = err?.message || 'Failed to save Pre-Order. Your form data has been kept.';
      if (rawMsg.startsWith('DUPLICATE_TXN_ADMIN:')) {
        setInitDuplicateNeedsOverride(true);
        const clean = rawMsg.replace('DUPLICATE_TXN_ADMIN:', '').trim();
        setFieldErrors((prev) => ({ ...prev, paymentRefNo: clean }));
        goToStep(3);
        focusFieldByKey('paymentRefNo');
        toast.error(clean);
      } else if (rawMsg.startsWith('DUPLICATE_TXN_VERIFIED:') || rawMsg.startsWith('DUPLICATE_TXN:')) {
        setInitDuplicateNeedsOverride(false);
        setInitDuplicateOverrideReason('');
        const clean = rawMsg.replace(/^DUPLICATE_TXN(_VERIFIED)?:\s*/, '').trim();
        setFieldErrors((prev) => ({ ...prev, paymentRefNo: clean }));
        goToStep(3);
        focusFieldByKey('paymentRefNo');
        toast.error(clean);
      } else {
        toast.error(rawMsg);
      }
    } finally {
      submitInFlightRef.current = false;
      setSubmitting(false);
      setSubmitStatusText('');
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (currentStep < 4) {
      handleNextStep();
    } else {
      void handleSavePreOrder();
    }
  };

  if (!canCreate) {
    return (
      <Card padding="lg" className="max-w-xl mx-auto mt-8 text-center sm-page-enter">
        <div className="w-12 h-12 rounded-xl bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] flex items-center justify-center mx-auto mb-3">
          <Lock className="w-5 h-5" />
        </div>
        <h2 className="text-base font-bold text-[var(--color-text-primary)]">
          Permission Required
        </h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Your role does not currently have permission to create Pre-Orders (`preOrderCreate`).
        </p>
        <div className="mt-5">
          <Button variant="secondary" onClick={onCancel}>
            Back to All Pre-Orders
          </Button>
        </div>
      </Card>
    );
  }

  const activeStepMeta = CREATE_PRE_ORDER_STEPS[currentStep - 1];
  const stepAnimationClass = stepDirection === 'forward' ? 'pfm-step-forward' : 'pfm-step-back';
  const progressPercent = (currentStep / CREATE_PRE_ORDER_STEPS.length) * 100;

  return (
    <form
      ref={formRootRef}
      onSubmit={handleFormSubmit}
      className="w-full max-w-[720px] mx-auto pb-6 space-y-5 sm-page-enter"
      noValidate
    >
      {/* Top Anchor & Header */}
      <div ref={wizardTopRef} className="scroll-mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => (isDirty ? setShowCancelConfirm(true) : onCancel())}
            className="w-9 h-9 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] flex items-center justify-center text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-card-hover)] cursor-pointer transition-colors shrink-0 sm-btn-press"
            title="Back to All Pre-Orders"
            aria-label="Back to All Pre-Orders"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-[var(--color-text-primary)] font-display tracking-tight truncate">
              Create Pre-Order
            </h1>
            <p className="text-xs text-[var(--color-text-muted)] mt-0.5 truncate">
              <span className="font-mono font-semibold">PO-0001</span> · তৈরির সময় স্টক কাটে না
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <SubBrandBadge subBrand={subBrand} subBrands={subBrands} />
          <PreOrderStatusBadge status={startStatus} size="xs" />
        </div>
      </div>

      {/* Stepper — Desktop horizontal & Mobile compact numeric progress bar */}
      <nav aria-label="Pre-Order steps" className="glass-surface rounded-2xl p-3.5 sm:px-5 sm:py-4">
        {/* Desktop Stepper */}
        <ol className="hidden sm:flex items-center justify-between gap-2">
          {CREATE_PRE_ORDER_STEPS.map((step, index) => {
            const isActive = currentStep === step.id;
            const isDone = step.id < currentStep;
            const canClick = canJumpToWizardStep(step.id, currentStep, maxValidatedStep);

            return (
              <React.Fragment key={step.id}>
                <li className="flex items-center min-w-0">
                  <button
                    type="button"
                    onClick={() => handleStepperClick(step.id)}
                    disabled={!canClick}
                    aria-current={isActive ? 'step' : undefined}
                    className={`group inline-flex items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors whitespace-nowrap shrink-0 ${
                      canClick ? 'cursor-pointer hover:bg-[var(--color-surface-card-hover)]' : 'cursor-not-allowed opacity-50'
                    }`}
                  >
                    <span
                      className={`w-7 h-7 rounded-full inline-flex items-center justify-center text-xs font-bold font-mono tabular-nums border transition-colors shrink-0 ${
                        isActive
                          ? 'bg-[#d4af37] border-[#d4af37] text-[#0f172b]'
                          : isDone
                          ? 'bg-[#d4af37]/15 border-[#d4af37]/60 text-[#93741e] dark:text-[#e2c255]'
                          : 'bg-[var(--color-surface-muted)] border-[var(--color-border-primary)] text-[var(--color-text-muted)]'
                      }`}
                    >
                      {isDone ? <Check className="w-3.5 h-3.5" strokeWidth={2.75} /> : step.id}
                    </span>
                    <span
                      className={`text-xs font-semibold transition-colors ${
                        isActive
                          ? 'text-[var(--color-text-primary)]'
                          : isDone
                          ? 'text-[var(--color-text-secondary)]'
                          : 'text-[var(--color-text-muted)]'
                      }`}
                    >
                      {step.shortTitle}
                    </span>
                  </button>
                </li>
                {index < CREATE_PRE_ORDER_STEPS.length - 1 && (
                  <li
                    aria-hidden="true"
                    className={`flex-1 h-px min-w-[16px] transition-colors ${
                      step.id < currentStep
                        ? 'bg-[#d4af37]/65'
                        : 'bg-[var(--color-border-primary)]'
                    }`}
                  />
                )}
              </React.Fragment>
            );
          })}
        </ol>

        {/* Mobile Compact Stepper */}
        <div className="sm:hidden space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-mono font-bold tabular-nums text-[#93741e] dark:text-[#e2c255] shrink-0">
                ধাপ {currentStep}/4
              </span>
              <span aria-hidden="true" className="text-[var(--color-text-muted)]">·</span>
              <span className="font-semibold text-[var(--color-text-primary)] truncate">
                {activeStepMeta.shortTitle}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {CREATE_PRE_ORDER_STEPS.map((step) => {
                const isActive = currentStep === step.id;
                const isDone = step.id < currentStep;
                const canClick = canJumpToWizardStep(step.id, currentStep, maxValidatedStep);
                return (
                  <button
                    key={step.id}
                    type="button"
                    disabled={!canClick}
                    onClick={() => handleStepperClick(step.id)}
                    aria-label={`ধাপ ${step.id}: ${step.shortTitle}`}
                    aria-current={isActive ? 'step' : undefined}
                    className={`w-6 h-6 rounded-full inline-flex items-center justify-center text-[11px] font-mono font-bold tabular-nums transition-colors ${
                      isActive
                        ? 'bg-[#d4af37] text-[#0f172b]'
                        : isDone
                        ? 'bg-[#d4af37]/20 text-[#93741e] dark:text-[#e2c255]'
                        : 'bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] opacity-60'
                    } ${canClick ? 'cursor-pointer' : 'cursor-not-allowed'}`}
                  >
                    {isDone ? <Check className="w-3 h-3" strokeWidth={2.75} /> : step.id}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="h-1 w-full rounded-full bg-[var(--color-surface-muted)] overflow-hidden">
            <div
              className="h-full bg-[#d4af37] transition-all duration-200"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        </div>
      </nav>

      {/* Active Step Container */}
      <div key={currentStep} className={stepAnimationClass}>
        {/* STEP 1 — গ্রাহক */}
        {currentStep === 1 && (
          <Card padding="md" className="glass-surface">
            <div className="pb-3.5 mb-4 border-b border-[var(--color-border-subtle)] flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-[var(--color-text-primary)] font-display">
                  ১. {activeStepMeta.title}
                </h2>
                <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                  {activeStepMeta.subtitle}
                </p>
              </div>

              {isLookingUpCustomer ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--color-info-text)]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ফোন যাচাই হচ্ছে...
                </span>
              ) : existingCustomer ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--color-success-text)]">
                  <UserCheck className="w-3.5 h-3.5 shrink-0" />
                  বিদ্যমান গ্রাহক · {existingCustomer.customerId || 'CUS'} · {existingCustomer.totalOrders || 0} অর্ডার
                </span>
              ) : isValidBdPhone(customerPhone) && customerLookupDonePhone ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#93741e] dark:text-[#e2c255]">
                  <UserPlus className="w-3.5 h-3.5 shrink-0" />
                  নতুন গ্রাহক (স্বয়ংক্রিয় CUS-xxxx)
                </span>
              ) : null}
            </div>

            <div className="space-y-4">
              <div data-field-key="customerPhone">
                <FormField
                  label="ফোন নম্বর (Phone Number)"
                  required
                  error={fieldErrors.customerPhone}
                  hint="বাংলাদেশ ফরম্যাট (01XXXXXXXXX)। লিখলেই বিদ্যমান গ্রাহক শনাক্ত হবে।"
                >
                  <Input
                    value={customerPhone}
                    onChange={(e) => {
                      setCustomerPhone(e.target.value);
                      clearItemError('customerPhone');
                    }}
                    onBlur={() => {
                      const norm = normalizeBdPhone(customerPhone);
                      if (isValidBdPhone(norm)) setCustomerPhone(norm);
                    }}
                    placeholder="01XXXXXXXXX"
                    inputMode="tel"
                    autoComplete="tel"
                    leftAddon={<Phone className="w-3.5 h-3.5" />}
                  />
                </FormField>
              </div>

              <div data-field-key="customerName">
                <FormField
                  label="গ্রাহকের নাম (Customer Name)"
                  required
                  error={fieldErrors.customerName}
                >
                  <Input
                    value={customerName}
                    onChange={(e) => {
                      setCustomerName(e.target.value);
                      clearItemError('customerName');
                    }}
                    placeholder="সম্পূর্ণ নাম লিখুন"
                    autoComplete="name"
                  />
                </FormField>
              </div>

              <div data-field-key="customerWhatsapp">
                <FormField
                  label="WhatsApp নম্বর"
                  error={fieldErrors.customerWhatsapp}
                >
                  <div className="space-y-2">
                    <Input
                      value={whatsappSameAsPhone ? customerPhone : customerWhatsapp}
                      disabled={whatsappSameAsPhone}
                      onChange={(e) => {
                        setCustomerWhatsapp(e.target.value);
                        clearItemError('customerWhatsapp');
                      }}
                      onBlur={() => {
                        if (!whatsappSameAsPhone && customerWhatsapp.trim()) {
                          const norm = normalizeBdPhone(customerWhatsapp);
                          if (isValidBdPhone(norm)) setCustomerWhatsapp(norm);
                        }
                      }}
                      placeholder="01XXXXXXXXX"
                      inputMode="tel"
                    />
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--color-text-secondary)] cursor-pointer select-none min-h-[28px]">
                      <input
                        type="checkbox"
                        checked={whatsappSameAsPhone}
                        onChange={(e) => setWhatsappSameAsPhone(e.target.checked)}
                        className="w-4 h-4 rounded border-[var(--color-border-primary)] accent-[#d4af37]"
                      />
                      ফোনের মতোই
                    </label>
                  </div>
                </FormField>
              </div>

              <div data-field-key="customerAddress">
                <FormField
                  label="ডেলিভারি ঠিকানা (Delivery Address)"
                  required
                  error={fieldErrors.customerAddress}
                >
                  <Textarea
                    rows={3}
                    value={customerAddress}
                    onChange={(e) => {
                      setCustomerAddress(e.target.value);
                      clearItemError('customerAddress');
                    }}
                    placeholder="বাড়ি, রোড, এলাকা, জেলা..."
                  />
                </FormField>
              </div>
            </div>
          </Card>
        )}

        {/* STEP 2 — পণ্য (Collapsible Cards) */}
        {currentStep === 2 && (
          <Card padding="md" className="glass-surface">
            <div className="pb-3.5 mb-4 border-b border-[var(--color-border-subtle)] flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-[var(--color-text-primary)] font-display">
                  ২. {activeStepMeta.title} ({lines.length})
                </h2>
                <p className="text-xs text-[var(--color-text-muted)] mt-0.5 tabular-nums">
                  মোট {financials.qty} পিস · সর্বোচ্চ {MAX_PRE_ORDER_ITEMS}টি আইটেম · তৈরির সময় স্টক কাটে না
                </p>
              </div>

              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleAddLine}
                disabled={lines.length >= MAX_PRE_ORDER_ITEMS}
                leftIcon={<Plus className="w-3.5 h-3.5 text-[#93741e] dark:text-[#e2c255]" />}
                className="whitespace-nowrap shrink-0"
              >
                Add Another Product
              </Button>
            </div>

            {fieldErrors.items && (
              <div
                data-field-key="items"
                className="mb-3 p-2.5 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-xs text-[var(--color-danger-text)] flex items-center gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{fieldErrors.items}</span>
              </div>
            )}

            <div className="space-y-3">
              {lines.map((line, idx) => {
                const linkedProd = line.linkedProductId
                  ? products.find((p) => p.id === line.linkedProductId)
                  : undefined;
                const prodVariants = getActiveVariants(linkedProd);
                const lineSelling = Math.max(0, Number(line.sellingUnitPrice) || 0);
                const lineTotal = roundMoney((Number(line.qty) || 0) * lineSelling);
                const dupInfo = duplicateMatches[line.itemId];
                const dismissKey = `${line.itemId}:${dupInfo?.sig || ''}`;
                const showDuplicateBanner = Boolean(dupInfo && !dismissedDuplicatePairs[dismissKey]);
                const isExpanded = Boolean(expandedLineIds[line.itemId]);
                const lineHasError = Boolean(
                  fieldErrors[`item_${line.itemId}_productName`] ||
                    fieldErrors[`item_${line.itemId}_qty`] ||
                    fieldErrors[`item_${line.itemId}_sellingUnitPrice`] ||
                    fieldErrors[`item_${line.itemId}_chinaUnitCost`] ||
                    line.uploadStatus === 'failed'
                );

                return (
                  <div
                    key={line.itemId}
                    className={`rounded-xl border transition-colors ${
                      lineHasError
                        ? 'border-[var(--color-danger-border)] bg-[var(--color-surface-muted)]'
                        : 'border-[var(--color-border-primary)] bg-[var(--color-surface-muted)]'
                    }`}
                  >
                    {/* Collapsible Item Card Header */}
                    <div className="p-3 flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => toggleLineExpanded(line.itemId)}
                        aria-expanded={isExpanded}
                        className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <span
                          className={`inline-flex items-center justify-center w-6 h-6 rounded-md font-mono text-xs font-bold tabular-nums shrink-0 ${
                            lineHasError
                              ? 'bg-rose-600 text-white'
                              : 'bg-[#d4af37] text-[#0f172b]'
                          }`}
                        >
                          {idx + 1}
                        </span>
                        {line.imagePreview && (
                          <img
                            src={
                              line.imagePreview.startsWith('blob:')
                                ? line.imagePreview
                                : imgUrl(line.imagePreview, 'thumb')
                            }
                            alt={line.productName || `Item ${idx + 1}`}
                            referrerPolicy="no-referrer"
                            className="w-8 h-8 rounded-md object-cover border border-[var(--color-border-subtle)] shrink-0"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-xs font-bold text-[var(--color-text-primary)] truncate">
                              {line.productName.trim() || `Item #${idx + 1}`}
                            </span>
                            {lineHasError && (
                              <AlertCircle className="w-3.5 h-3.5 text-[var(--color-danger-text)] shrink-0" />
                            )}
                          </div>
                          <div className="text-[11px] text-[var(--color-text-muted)] truncate tabular-nums">
                            {line.qty} × {formatBDT(lineSelling)}
                            {line.variant || line.color
                              ? ` · ${[line.variant, line.color].filter(Boolean).join(' / ')}`
                              : ''}
                          </div>
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <span className="font-mono text-xs font-bold text-[var(--color-text-primary)] tabular-nums mr-1">
                          {formatBDT(lineTotal)}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleMoveLine(idx, -1)}
                          disabled={idx === 0}
                          title="ওপরে সরান"
                          aria-label={`Move item ${idx + 1} up`}
                          className="w-7 h-7 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed sm-btn-press"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMoveLine(idx, 1)}
                          disabled={idx === lines.length - 1}
                          title="নিচে সরান"
                          aria-label={`Move item ${idx + 1} down`}
                          className="w-7 h-7 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed sm-btn-press"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDuplicateLine(idx)}
                          disabled={lines.length >= MAX_PRE_ORDER_ITEMS}
                          title="ডুপ্লিকেট করুন"
                          aria-label={`Duplicate item ${idx + 1}`}
                          className="w-7 h-7 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] flex items-center justify-center text-[var(--color-text-secondary)] hover:border-[#d4af37]/70 hover:text-[var(--color-text-primary)] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed sm-btn-press"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        {lines.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRequestRemoveLine(line.itemId)}
                            title="আইটেম মুছুন"
                            aria-label={`Remove item ${idx + 1}`}
                            className="w-7 h-7 rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] flex items-center justify-center cursor-pointer sm-btn-press"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => toggleLineExpanded(line.itemId)}
                          aria-label={isExpanded ? 'ভাঁজ করুন' : 'খুলুন'}
                          className="w-7 h-7 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] flex items-center justify-center text-[var(--color-text-secondary)] cursor-pointer hover:text-[var(--color-text-primary)] sm-btn-press"
                        >
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Expanded Line Body */}
                    {isExpanded && (
                      <div className="px-3.5 pb-4 pt-3 border-t border-[var(--color-border-subtle)] space-y-4">
                        {/* Optional Duplicate Detection Helper */}
                        {showDuplicateBanner && dupInfo && (
                          <div className="p-2.5 rounded-xl bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] text-xs text-[var(--color-warning-text)] flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <GitMerge className="w-4 h-4 shrink-0" />
                              <span>
                                <strong>Item #{dupInfo.targetIdx + 1}</strong>-এর সাথে একই পণ্য/ভ্যারিয়েন্ট। পরিমাণ একত্র করবেন?
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <Button
                                type="button"
                                variant="primary"
                                size="xs"
                                onClick={() =>
                                  handleMergeDuplicateLine(line.itemId, dupInfo.targetItemId)
                                }
                              >
                                Merge Qty
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                size="xs"
                                onClick={() =>
                                  setDismissedDuplicatePairs((prev) => ({
                                    ...prev,
                                    [dismissKey]: true,
                                  }))
                                }
                              >
                                Keep Separate
                              </Button>
                            </div>
                          </div>
                        )}

                        {/* Optional Link to existing catalog product */}
                        <div className="space-y-3 pb-3 border-b border-[var(--color-border-subtle)]">
                          <FormField
                            label="Link to Existing Catalog Product (Optional)"
                            hint={
                              line.linkedProductId
                                ? 'ক্যাটালগে লিংক করা আছে — তৈরির সময় স্টক পরিবর্তিত হবে না।'
                                : 'নতুন China ইমপোর্ট পণ্যের জন্য ফাঁকা রাখুন।'
                            }
                          >
                            <div className="flex items-center gap-2">
                              <Link2 className="w-4 h-4 text-[var(--color-text-muted)] shrink-0" />
                              <Select
                                options={productLinkOptions}
                                value={line.linkedProductId}
                                onChange={(val) =>
                                  handleLinkProductChange(line.itemId, String(val || ''))
                                }
                                placeholder="Search existing catalog product..."
                                searchable
                                isClearable
                              />
                            </div>
                          </FormField>

                          {line.linkedProductId && prodVariants.length > 0 && (
                            <FormField label="Product Variant (Color / Model / Size)">
                              <Select
                                options={prodVariants.map((v) => {
                                  const avail = Math.max(0, (v.stock || 0) - (v.reservedQty || 0));
                                  const vPrice = resolveVariantSellingPrice(linkedProd, v);
                                  return {
                                    value: v.id,
                                    label: `${formatVariantLabel(v)}${
                                      v.variantSku ? ` [${v.variantSku}]` : ''
                                    }`,
                                    sublabel: `${formatBDT(vPrice)} • Avail: ${avail} • On hand: ${
                                      v.stock || 0
                                    } pcs`,
                                  };
                                })}
                                value={line.linkedVariantId}
                                onChange={(val) =>
                                  handleVariantSelect(
                                    line.itemId,
                                    line.linkedProductId,
                                    String(val || '')
                                  )
                                }
                                placeholder="Select variant..."
                              />
                            </FormField>
                          )}
                        </div>

                        {/* Product Attributes & Per-Line Pricing */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div
                            data-field-key={`item_${line.itemId}_productName`}
                            className="sm:col-span-2"
                          >
                            <FormField
                              label="Product Name"
                              required
                              error={fieldErrors[`item_${line.itemId}_productName`]}
                            >
                              <Input
                                value={line.productName}
                                onChange={(e) => {
                                  updateLine(line.itemId, { productName: e.target.value });
                                  clearItemError(`item_${line.itemId}_productName`);
                                }}
                                placeholder="e.g. Zigbee Smart Curtain Motor Tuya WiFi"
                              />
                            </FormField>
                          </div>

                          <FormField label="Category">
                            <Select
                              options={baseCategoryNames}
                              value={line.category}
                              onChange={(val) =>
                                updateLine(line.itemId, { category: String(val || '') })
                              }
                              placeholder="Select category..."
                              searchable
                              isClearable
                            />
                          </FormField>

                          <FormField label="SKU (Optional)">
                            <div className="flex items-center gap-1.5">
                              <Input
                                value={line.sku}
                                onChange={(e) => updateLine(line.itemId, { sku: e.target.value })}
                                placeholder="SKU"
                                className="font-mono"
                              />
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => handleAutoSku(line.itemId, line.productName, idx)}
                                leftIcon={<Sparkles className="w-3 h-3" />}
                                className="shrink-0 whitespace-nowrap"
                              >
                                Auto
                              </Button>
                            </div>
                          </FormField>

                          <FormField label="Model / Size">
                            <AttributeCombobox
                              value={line.model}
                              options={sharedModels}
                              builtinDefault="Standard"
                              placeholder="Select or add model/size..."
                              searchPlaceholder="Search or add model..."
                              onChange={(val) => updateLine(line.itemId, { model: val })}
                              onCreateNew={handleCreateSharedModel}
                            />
                          </FormField>

                          <FormField label="Color / Finish">
                            <AttributeCombobox
                              value={line.color}
                              options={sharedColors}
                              builtinDefault="Default"
                              placeholder="Select or add color..."
                              searchPlaceholder="Search or add color..."
                              onChange={(val) => updateLine(line.itemId, { color: val })}
                              onCreateNew={handleCreateSharedColor}
                            />
                          </FormField>

                          <FormField label="Variant / Note" className="sm:col-span-2">
                            <Input
                              value={line.variant}
                              onChange={(e) => updateLine(line.itemId, { variant: e.target.value })}
                              placeholder="e.g. 3 Meter / EU Plug / with box"
                            />
                          </FormField>

                          <div data-field-key={`item_${line.itemId}_qty`}>
                            <FormField
                              label="Quantity"
                              required
                              error={fieldErrors[`item_${line.itemId}_qty`]}
                            >
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateLine(line.itemId, {
                                      qty: Math.max(1, (Number(line.qty) || 1) - 1),
                                    })
                                  }
                                  className="w-9 h-9 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] flex items-center justify-center text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] cursor-pointer sm-btn-press"
                                  aria-label="Decrease quantity"
                                >
                                  <Minus className="w-4 h-4" />
                                </button>
                                <Input
                                  type="number"
                                  min={1}
                                  step={1}
                                  value={line.qty}
                                  onChange={(e) => {
                                    const n = Math.round(Number(e.target.value) || 0);
                                    updateLine(line.itemId, { qty: n < 1 ? 1 : n });
                                    clearItemError(`item_${line.itemId}_qty`);
                                  }}
                                  className="w-20 text-center font-mono font-bold tabular-nums"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateLine(line.itemId, {
                                      qty: (Number(line.qty) || 1) + 1,
                                    })
                                  }
                                  className="w-9 h-9 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] flex items-center justify-center text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] cursor-pointer sm-btn-press"
                                  aria-label="Increase quantity"
                                >
                                  <Plus className="w-4 h-4" />
                                </button>
                              </div>
                            </FormField>
                          </div>

                          <div data-field-key={`item_${line.itemId}_sellingUnitPrice`}>
                            <FormField
                              label="Selling Price / Unit (৳)"
                              required
                              error={fieldErrors[`item_${line.itemId}_sellingUnitPrice`]}
                            >
                              <CurrencyInput
                                min={0}
                                value={line.sellingUnitPrice}
                                onChange={(e) => {
                                  updateLine(line.itemId, { sellingUnitPrice: e.target.value });
                                  clearItemError(`item_${line.itemId}_sellingUnitPrice`);
                                }}
                                placeholder="0"
                              />
                            </FormField>
                          </div>

                          {canViewChinaCost && (
                            <div
                              data-field-key={`item_${line.itemId}_chinaUnitCost`}
                              className="sm:col-span-2"
                            >
                              <FormField
                                label="China Purchase / Unit (৳)"
                                error={fieldErrors[`item_${line.itemId}_chinaUnitCost`]}
                                hint="Stored in private cost record"
                              >
                                <CurrencyInput
                                  min={0}
                                  value={line.chinaUnitCost}
                                  onChange={(e) => {
                                    updateLine(line.itemId, { chinaUnitCost: e.target.value });
                                    clearItemError(`item_${line.itemId}_chinaUnitCost`);
                                  }}
                                  placeholder="0"
                                />
                              </FormField>
                            </div>
                          )}

                          <FormField label="Item Note (Optional)" className="sm:col-span-2">
                            <Input
                              value={line.notes}
                              onChange={(e) => updateLine(line.itemId, { notes: e.target.value })}
                              placeholder="Specific plug, engraving, or packing note for this item..."
                            />
                          </FormField>

                          {/* Per-line Photo Upload */}
                          <FormField label="Product Photo (Optional)" className="sm:col-span-2">
                            <div className="flex flex-wrap items-center gap-3">
                              {line.imagePreview ? (
                                <div className="flex items-center gap-3 p-2 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)]">
                                  <div className="relative w-14 h-14 rounded-lg overflow-hidden bg-[var(--color-surface-muted)] shrink-0">
                                    <img
                                      src={
                                        line.imagePreview.startsWith('blob:')
                                          ? line.imagePreview
                                          : imgUrl(line.imagePreview, 'thumb')
                                      }
                                      alt={line.productName || 'Item preview'}
                                      referrerPolicy="no-referrer"
                                      className="w-full h-full object-cover"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleClearLineImage(line.itemId)}
                                      className="absolute top-0.5 right-0.5 w-5 h-5 rounded bg-rose-600 text-white flex items-center justify-center hover:bg-rose-700 cursor-pointer shadow"
                                      title="Remove image"
                                      aria-label="Remove image"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                    </button>
                                  </div>
                                  <div className="min-w-[140px] max-w-[240px] space-y-1">
                                    {(line.uploadStatus === 'preparing' ||
                                      line.uploadStatus === 'uploading') && (
                                      <>
                                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--color-warning-text)]">
                                          <Loader2 className="w-3 h-3 animate-spin" />
                                          <span>
                                            {line.uploadStatus === 'preparing'
                                              ? 'Compressing...'
                                              : `Uploading ${line.uploadProgress}%`}
                                          </span>
                                        </div>
                                        <div className="w-full h-1.5 rounded-full bg-[var(--color-surface-muted)] overflow-hidden">
                                          <div
                                            className="h-full bg-[#d4af37] transition-all duration-150"
                                            style={{ width: `${Math.max(8, line.uploadProgress)}%` }}
                                          />
                                        </div>
                                      </>
                                    )}
                                    {line.uploadStatus === 'done' && (
                                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--color-success-text)]">
                                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                        <span>
                                          {line.fallbackUsed
                                            ? `Compact preview (${formatBytesCompact(line.compressedBytes)})`
                                            : line.compressedBytes
                                            ? `Uploaded • ${formatBytesCompact(line.compressedBytes)}`
                                            : 'Ready'}
                                        </span>
                                      </div>
                                    )}
                                    {line.uploadStatus === 'failed' && (
                                      <div className="space-y-1">
                                        <div className="text-[11px] font-semibold text-[var(--color-danger-text)] truncate">
                                          Failed ({line.uploadErrorCode || 'error'})
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                          {line.imageFile && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                void startLineBackgroundUpload(
                                                  line.itemId,
                                                  line.imageFile!
                                                )
                                              }
                                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] text-[10px] font-bold cursor-pointer"
                                            >
                                              <RotateCcw className="w-2.5 h-2.5" />
                                              Retry
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            onClick={() => handleClearLineImage(line.itemId)}
                                            className="px-2 py-0.5 rounded bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] text-[10px] font-bold cursor-pointer"
                                          >
                                            Remove
                                          </button>
                                        </div>
                                      </div>
                                    )}
                                    {line.imageFile && (
                                      <div className="text-[10px] text-[var(--color-text-muted)] truncate">
                                        {line.imageFile.name}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              ) : (
                                <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-dashed border-[var(--color-border-primary)] bg-[var(--color-surface-card)] hover:border-[#d4af37] text-xs font-semibold text-[var(--color-text-primary)] cursor-pointer transition-colors">
                                  <ImagePlus className="w-4 h-4 text-[#93741e] dark:text-[#e2c255]" />
                                  Upload Photo
                                  <input
                                    type="file"
                                    accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"
                                    className="hidden"
                                    onChange={(e) => handleLineImageSelect(line.itemId, e)}
                                  />
                                </label>
                              )}
                            </div>
                          </FormField>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}

              <button
                type="button"
                onClick={handleAddLine}
                disabled={lines.length >= MAX_PRE_ORDER_ITEMS}
                className="w-full py-2.5 rounded-xl border border-dashed border-[var(--color-border-primary)] hover:border-[#d4af37] bg-[var(--color-surface-muted)] text-xs font-semibold text-[var(--color-text-primary)] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 sm-btn-press"
              >
                <Plus className="w-4 h-4 text-[#93741e] dark:text-[#e2c255]" />
                Add Another Product or Variant ({lines.length}/{MAX_PRE_ORDER_ITEMS})
              </button>
            </div>
          </Card>
        )}

        {/* STEP 3 — ডেলিভারি ও পেমেন্ট (ALL existing charge, advance, brand, supplier, date & note fields) */}
        {currentStep === 3 && (
          <Card padding="md" className="glass-surface space-y-6">
            <div className="pb-3.5 border-b border-[var(--color-border-subtle)] flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-[var(--color-text-primary)] font-display">
                  ৩. {activeStepMeta.title}
                </h2>
                <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                  {activeStepMeta.subtitle}
                </p>
              </div>
              <PreOrderStatusBadge status={startStatus} size="xs" />
            </div>

            {/* Charges & Brand */}
            <div className="space-y-3.5">
              <div className="text-xs font-bold text-[var(--color-text-secondary)]">
                অর্ডার চার্জ ও ব্র্যান্ড
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div data-field-key="deliveryCharge">
                  <FormField
                    label="Customer Delivery Charge (৳)"
                    error={fieldErrors.deliveryCharge}
                  >
                    <CurrencyInput
                      min={0}
                      value={deliveryCharge}
                      onChange={(e) => {
                        setDeliveryCharge(e.target.value);
                        clearItemError('deliveryCharge');
                      }}
                      placeholder="0"
                    />
                  </FormField>
                </div>

                <div data-field-key="discount">
                  <FormField
                    label="Order Discount (৳)"
                    error={fieldErrors.discount}
                    hint={`Max: ${formatBDT(financials.subtotal)}`}
                  >
                    <CurrencyInput
                      min={0}
                      value={discount}
                      onChange={(e) => {
                        setDiscount(e.target.value);
                        clearItemError('discount');
                      }}
                      placeholder="0"
                    />
                  </FormField>
                </div>

                {canViewChinaCost && (
                  <div data-field-key="shippingCost">
                    <FormField
                      label="Import Shipping Cost (Total ৳)"
                      error={fieldErrors.shippingCost}
                      hint="Freight & customs estimate for whole order"
                    >
                      <CurrencyInput
                        min={0}
                        value={shippingCost}
                        onChange={(e) => {
                          setShippingCost(e.target.value);
                          clearItemError('shippingCost');
                        }}
                        placeholder="0"
                      />
                    </FormField>
                  </div>
                )}

                <FormField label="Selling Sub-Brand (GZ / RTX)" required>
                  <Select
                    options={allowedSubBrands.map((b) => {
                      const meta = activeSellingSubBrands.find((sb) => sb.shortCode === b);
                      return {
                        value: b,
                        label: meta ? `${meta.shortCode} — ${meta.name}` : b,
                      };
                    })}
                    value={subBrand}
                    onChange={(val) => setSubBrand(String(val))}
                    searchable={false}
                  />
                </FormField>
              </div>
            </div>

            {/* Advance Payment */}
            <div className="pt-5 border-t border-[var(--color-border-subtle)] space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-[var(--color-text-secondary)]">
                  অ্যাডভান্স পেমেন্ট ও শুরুর স্ট্যাটাস
                </div>
                <span className="text-[11px] text-[var(--color-text-muted)]">
                  শুরুর স্ট্যাটাস স্বয়ংক্রিয়ভাবে নির্ধারিত হয়
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div data-field-key="advanceAmount">
                  <FormField
                    label="Advance Amount (৳)"
                    error={fieldErrors.advanceAmount}
                    hint={
                      parsedAdvance > 0
                        ? 'অ্যাডভান্স থাকলে "Advance Received" স্ট্যাটাস দিয়ে শুরু হবে।'
                        : '0 রাখলে সরাসরি "Order Confirmed" স্ট্যাটাস দিয়ে শুরু হবে।'
                    }
                  >
                    <CurrencyInput
                      min={0}
                      value={advanceAmount}
                      onChange={(e) => {
                        setAdvanceAmount(e.target.value);
                        clearItemError('advanceAmount');
                      }}
                      placeholder="0"
                    />
                  </FormField>
                </div>

                <FormField label="Payment Method">
                  <Select
                    options={PRE_ORDER_PAYMENT_METHODS.map((m) => ({ value: m, label: m }))}
                    value={paymentMethod}
                    onChange={(val) => {
                      setPaymentMethod(val as PreOrderPaymentMethod);
                      setInitDuplicateNeedsOverride(false);
                      setInitDuplicateOverrideReason('');
                    }}
                    searchable={false}
                    disabled={parsedAdvance <= 0}
                  />
                </FormField>

                {parsedAdvance > 0 && (
                  <>
                    <div data-field-key="paymentRefNo">
                      <FormField
                        label="Transaction ID / Reference"
                        required={paymentMethod !== 'Cash'}
                        error={fieldErrors.paymentRefNo}
                        hint={
                          paymentMethod === 'Cash'
                            ? 'Optional cash voucher / slip reference'
                            : `Required for ${paymentMethod} deposits`
                        }
                      >
                        <Input
                          value={paymentRefNo}
                          onChange={(e) => {
                            setPaymentRefNo(e.target.value);
                            setInitDuplicateNeedsOverride(false);
                            setInitDuplicateOverrideReason('');
                            clearItemError('paymentRefNo');
                          }}
                          placeholder="e.g. TRX9A8B7C6D"
                          className="font-mono"
                        />
                      </FormField>
                    </div>

                    <FormField label="Received Date & Time">
                      <Input
                        type="datetime-local"
                        value={paymentReceivedAt}
                        onChange={(e) => setPaymentReceivedAt(e.target.value)}
                      />
                    </FormField>

                    <FormField
                      label="Payment Receipt (Optional)"
                      hint="Instant preview • compressed & uploaded in background"
                      className="sm:col-span-2"
                    >
                      <div className="flex flex-wrap items-center gap-3">
                        {receiptPreview ? (
                          <div className="flex items-center gap-3 p-2 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)]">
                            <div className="relative w-14 h-14 rounded-lg overflow-hidden bg-[var(--color-surface-muted)] shrink-0">
                              <img
                                src={receiptPreview}
                                alt="Receipt preview"
                                className="w-full h-full object-cover"
                              />
                              <button
                                type="button"
                                onClick={handleClearReceipt}
                                className="absolute top-0.5 right-0.5 w-5 h-5 rounded bg-rose-600 text-white flex items-center justify-center cursor-pointer shadow"
                                title="Remove receipt"
                                aria-label="Remove receipt"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                            <div className="min-w-[140px] max-w-[240px] space-y-1">
                              {(receiptUploadStatus === 'preparing' ||
                                receiptUploadStatus === 'uploading') && (
                                <>
                                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--color-warning-text)]">
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                    <span>
                                      {receiptUploadStatus === 'preparing'
                                        ? 'Compressing...'
                                        : `Uploading ${receiptUploadProgress}%`}
                                    </span>
                                  </div>
                                  <div className="w-full h-1.5 rounded-full bg-[var(--color-surface-muted)] overflow-hidden">
                                    <div
                                      className="h-full bg-[#d4af37] transition-all duration-150"
                                      style={{ width: `${Math.max(8, receiptUploadProgress)}%` }}
                                    />
                                  </div>
                                </>
                              )}
                              {receiptUploadStatus === 'done' && (
                                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--color-success-text)]">
                                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                  <span>
                                    {receiptFallbackUsed
                                      ? `Compact preview (${formatBytesCompact(receiptCompressedBytes)})`
                                      : receiptCompressedBytes
                                      ? `Uploaded • ${formatBytesCompact(receiptCompressedBytes)}`
                                      : 'Uploaded'}
                                  </span>
                                </div>
                              )}
                              {receiptUploadStatus === 'failed' && (
                                <div className="space-y-1">
                                  <div className="text-[11px] font-semibold text-[var(--color-danger-text)]">
                                    Failed ({receiptUploadErrorCode || 'error'}):{' '}
                                    {receiptUploadError}
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    {receiptFile && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void startReceiptBackgroundUpload(receiptFile)
                                        }
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] text-[10px] font-bold cursor-pointer"
                                      >
                                        <RotateCcw className="w-2.5 h-2.5" />
                                        Retry
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={handleClearReceipt}
                                      className="px-2 py-0.5 rounded bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] text-[10px] font-bold cursor-pointer"
                                    >
                                      Remove
                                    </button>
                                  </div>
                                </div>
                              )}
                              {receiptFile && (
                                <div className="text-[10px] text-[var(--color-text-muted)] truncate">
                                  {receiptFile.name}
                                </div>
                              )}
                            </div>
                          </div>
                        ) : (
                          <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-dashed border-[var(--color-border-primary)] hover:border-[#d4af37] text-xs font-semibold text-[var(--color-text-primary)] cursor-pointer transition-colors">
                            <Receipt className="w-4 h-4 text-[#93741e] dark:text-[#e2c255]" />
                            Attach Receipt Image
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"
                              className="hidden"
                              onChange={handleReceiptSelect}
                            />
                          </label>
                        )}
                      </div>
                    </FormField>

                    {canAutoVerifyCash ? (
                      <div className="sm:col-span-2">
                        <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--color-text-primary)] cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={autoVerifyAdvance}
                            onChange={(e) => setAutoVerifyAdvance(e.target.checked)}
                            className="w-4 h-4 rounded border-[var(--color-border-primary)] accent-[#d4af37]"
                          />
                          Auto-verify Cash advance immediately (Admin / Super Admin only — reduces Remaining Due right away)
                        </label>
                      </div>
                    ) : (
                      <div className="sm:col-span-2 p-2.5 rounded-lg bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] text-xs text-[var(--color-warning-text)] flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        {paymentMethod !== 'Cash' ? (
                          <span>
                            Non-cash payments (<strong>{paymentMethod}</strong>) always start as{' '}
                            <strong>Pending Verification</strong> and do not reduce Remaining Due until approved by another verifier.
                          </span>
                        ) : (
                          <span>
                            Cash entry will start as <strong>Pending Verification</strong> until approved by an authorized verifier.
                          </span>
                        )}
                      </div>
                    )}

                    {initDuplicateNeedsOverride && isAdminActor && (
                      <div
                        data-field-key="initDuplicateOverrideReason"
                        className="sm:col-span-2 p-3 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] space-y-2"
                      >
                        <div className="flex items-center gap-2 text-xs font-bold text-[var(--color-danger-text)]">
                          <AlertCircle className="w-4 h-4 shrink-0" />
                          Pending Duplicate Transaction ID Detected — Admin Override Required
                        </div>
                        <FormField
                          label="Admin Override Reason"
                          required
                          error={fieldErrors.initDuplicateOverrideReason}
                        >
                          <Input
                            value={initDuplicateOverrideReason}
                            onChange={(e) => {
                              setInitDuplicateOverrideReason(e.target.value);
                              clearItemError('initDuplicateOverrideReason');
                            }}
                            placeholder="Explain why this duplicate pending Transaction ID is valid..."
                          />
                        </FormField>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Supplier & Dates */}
            <div className="pt-5 border-t border-[var(--color-border-subtle)] space-y-3.5">
              <div className="text-xs font-bold text-[var(--color-text-secondary)]">
                সাপ্লায়ার ও তারিখ
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FormField label="Supplier">
                  <div className="flex items-center gap-2">
                    <Select
                      options={supplierOptions}
                      value={supplierId}
                      onChange={(val) => setSupplierId(String(val || ''))}
                      placeholder={loadingSuppliers ? 'Loading suppliers...' : 'Select supplier...'}
                      searchable
                      isClearable
                    />
                    {canAddSupplier && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="md"
                        onClick={() => setShowAddSupplier(true)}
                        leftIcon={<Plus className="w-3.5 h-3.5" />}
                        className="shrink-0 whitespace-nowrap"
                      >
                        New
                      </Button>
                    )}
                  </div>
                </FormField>

                <FormField label="Supplier Order ID / Ref">
                  <Input
                    value={supplierOrderRef}
                    onChange={(e) => setSupplierOrderRef(e.target.value)}
                    placeholder="e.g. 1688-3940284920"
                    className="font-mono"
                  />
                </FormField>

                <FormField label="Order Date" required>
                  <Input
                    type="date"
                    value={orderDate}
                    onChange={(e) => setOrderDate(e.target.value)}
                  />
                </FormField>

                <div data-field-key="estimatedDeliveryDate">
                  <FormField
                    label="Expected Arrival Date"
                    error={fieldErrors.estimatedDeliveryDate}
                    hint="Used to flag overdue shipments"
                  >
                    <Input
                      type="date"
                      min={orderDate || undefined}
                      value={estimatedDeliveryDate}
                      onChange={(e) => {
                        setEstimatedDeliveryDate(e.target.value);
                        clearItemError('estimatedDeliveryDate');
                      }}
                    />
                  </FormField>
                </div>
              </div>
            </div>

            {/* Notes */}
            <div className="pt-5 border-t border-[var(--color-border-subtle)] space-y-3.5">
              <div className="text-xs font-bold text-[var(--color-text-secondary)]">
                নোট
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FormField
                  label="Public Note (Customer-Visible)"
                  className={canViewProfit ? '' : 'sm:col-span-2'}
                >
                  <Textarea
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Special color/plug instructions or delivery remarks..."
                  />
                </FormField>

                {canViewProfit && (
                  <FormField
                    label="Internal Note (Admin / Profit Role Only)"
                    hint="Stored securely in restricted private record; never exposed to Staff or Tracking links"
                  >
                    <Textarea
                      rows={2}
                      value={internalNotes}
                      onChange={(e) => setInternalNotes(e.target.value)}
                      placeholder="Private margin, sourcing negotiation, or freight notes..."
                    />
                  </FormField>
                )}
              </div>
            </div>
          </Card>
        )}

        {/* STEP 4 — রিভিউ ও সেভ (Single Unified Review Card) */}
        {currentStep === 4 && (
          <Card padding="md" className="glass-surface space-y-5">
            <div className="pb-3.5 border-b border-[var(--color-border-subtle)] flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-[var(--color-text-primary)] font-display">
                  ৪. {activeStepMeta.title}
                </h2>
                <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                  {activeStepMeta.subtitle}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <SubBrandBadge subBrand={subBrand} subBrands={subBrands} />
                <PreOrderStatusBadge status={startStatus} size="xs" />
              </div>
            </div>

            {/* Review Section: Customer */}
            <section className="space-y-2 pb-4 border-b border-[var(--color-border-subtle)]">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-[var(--color-text-secondary)]">
                  গ্রাহক তথ্য
                </h3>
                <button
                  type="button"
                  onClick={() => goToStep(1)}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#93741e] dark:text-[#e2c255] hover:underline cursor-pointer whitespace-nowrap"
                >
                  <Pencil className="w-3 h-3" />
                  সম্পাদনা
                </button>
              </div>
              <div className="text-sm font-semibold text-[var(--color-text-primary)]">
                {customerName.trim() || 'Not entered'}
                {existingCustomer && (
                  <span className="ml-2 text-xs font-normal text-[var(--color-success-text)]">
                    · বিদ্যমান গ্রাহক ({existingCustomer.customerId || 'CUS'})
                  </span>
                )}
              </div>
              <div className="text-xs text-[var(--color-text-secondary)] font-mono tabular-nums space-x-2">
                <span>{normalizeBdPhone(customerPhone) || '—'}</span>
                {!whatsappSameAsPhone && customerWhatsapp.trim() && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>WA: {normalizeBdPhone(customerWhatsapp)}</span>
                  </>
                )}
              </div>
              <div className="text-xs text-[var(--color-text-muted)] leading-relaxed">
                {customerAddress.trim() || '—'}
              </div>
            </section>

            {/* Review Section: Items */}
            <section className="space-y-2.5 pb-4 border-b border-[var(--color-border-subtle)]">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-[var(--color-text-secondary)] inline-flex items-center gap-1.5 tabular-nums">
                  <Package className="w-3.5 h-3.5" />
                  পণ্য তালিকা ({lines.length}টি · {financials.qty} পিস)
                </h3>
                <button
                  type="button"
                  onClick={() => goToStep(2)}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#93741e] dark:text-[#e2c255] hover:underline cursor-pointer whitespace-nowrap"
                >
                  <Pencil className="w-3 h-3" />
                  সম্পাদনা
                </button>
              </div>

              <div className="divide-y divide-[var(--color-border-subtle)]">
                {lines.map((line, idx) => {
                  const sp = Math.max(0, Number(line.sellingUnitPrice) || 0);
                  const lt = roundMoney((Number(line.qty) || 0) * sp);
                  const meta = [line.sku, line.model, line.variant, line.color]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <div
                      key={line.itemId}
                      className="py-2.5 flex items-start justify-between gap-3 text-xs"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        {line.imagePreview ? (
                          <img
                            src={
                              line.imagePreview.startsWith('blob:')
                                ? line.imagePreview
                                : imgUrl(line.imagePreview, 'thumb')
                            }
                            alt={line.productName || `Item ${idx + 1}`}
                            referrerPolicy="no-referrer"
                            className="w-9 h-9 rounded-lg object-cover border border-[var(--color-border-subtle)] shrink-0"
                          />
                        ) : (
                          <span className="w-6 h-6 rounded-md bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] font-mono font-bold text-[11px] flex items-center justify-center shrink-0 tabular-nums mt-0.5">
                            {idx + 1}
                          </span>
                        )}
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--color-text-primary)] truncate">
                            {line.productName.trim() || `Item #${idx + 1}`}
                          </div>
                          {meta && (
                            <div className="text-[11px] text-[var(--color-text-muted)] truncate mt-0.5">
                              {meta}
                            </div>
                          )}
                          <div className="text-[11px] text-[var(--color-text-secondary)] font-mono tabular-nums mt-0.5">
                            {line.qty} × {formatBDT(sp)}
                          </div>
                          {line.notes.trim() && (
                            <div className="text-[11px] text-[var(--color-text-muted)] italic mt-0.5">
                              Note: {line.notes.trim()}
                            </div>
                          )}
                        </div>
                      </div>
                      <span className="font-mono font-bold text-[var(--color-text-primary)] tabular-nums shrink-0">
                        {formatBDT(lt)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Review Section: Delivery, Payment, Supplier & Notes */}
            <section className="space-y-2 pb-4 border-b border-[var(--color-border-subtle)]">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-[var(--color-text-secondary)]">
                  ডেলিভারি, পেমেন্ট ও নোট
                </h3>
                <button
                  type="button"
                  onClick={() => goToStep(3)}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#93741e] dark:text-[#e2c255] hover:underline cursor-pointer whitespace-nowrap"
                >
                  <Pencil className="w-3 h-3" />
                  সম্পাদনা
                </button>
              </div>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-xs">
                <div className="flex justify-between gap-2">
                  <dt className="text-[var(--color-text-muted)]">Sub-Brand</dt>
                  <dd className="font-semibold text-[var(--color-text-primary)]">{subBrand}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-[var(--color-text-muted)]">Order Date</dt>
                  <dd className="font-mono tabular-nums text-[var(--color-text-primary)]">{orderDate}</dd>
                </div>
                {estimatedDeliveryDate && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-[var(--color-text-muted)]">Expected Arrival</dt>
                    <dd className="font-mono tabular-nums text-[var(--color-text-primary)]">
                      {estimatedDeliveryDate}
                    </dd>
                  </div>
                )}
                {selectedSupplier && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-[var(--color-text-muted)]">Supplier</dt>
                    <dd className="font-medium text-[var(--color-text-primary)] truncate">
                      {selectedSupplier.name}
                    </dd>
                  </div>
                )}
                {supplierOrderRef.trim() && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-[var(--color-text-muted)]">Supplier Ref</dt>
                    <dd className="font-mono text-[var(--color-text-primary)] truncate">
                      {supplierOrderRef.trim()}
                    </dd>
                  </div>
                )}
                {parsedAdvance > 0 && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-[var(--color-text-muted)]">Advance Method</dt>
                    <dd className="font-medium text-[var(--color-text-primary)]">
                      {paymentMethod}
                      {paymentRefNo.trim() ? ` · ${paymentRefNo.trim()}` : ''}
                    </dd>
                  </div>
                )}
              </dl>
              {notes.trim() && (
                <div className="pt-1.5 text-xs text-[var(--color-text-secondary)]">
                  <span className="font-semibold text-[var(--color-text-muted)]">Public Note: </span>
                  {notes.trim()}
                </div>
              )}
              {canViewProfit && internalNotes.trim() && (
                <div className="text-xs text-[var(--color-text-secondary)]">
                  <span className="font-semibold text-[var(--color-text-muted)]">Internal Note: </span>
                  {internalNotes.trim()}
                </div>
              )}
            </section>

            {/* Review Section: Financial Totals */}
            <section className="space-y-2 text-xs tabular-nums">
              <div className="flex justify-between text-[var(--color-text-secondary)]">
                <span>Subtotal ({financials.qty} pcs)</span>
                <span className="font-mono font-semibold">{formatBDT(financials.subtotal)}</span>
              </div>
              <div className="flex justify-between text-[var(--color-text-secondary)]">
                <span>Delivery Charge</span>
                <span className="font-mono">{formatBDT(financials.deliveryCharge)}</span>
              </div>
              <div className="flex justify-between text-[var(--color-text-secondary)]">
                <span>Discount</span>
                <span className="font-mono text-[var(--color-danger-text)]">
                  -{formatBDT(financials.discount)}
                </span>
              </div>

              <div className="pt-2.5 border-t border-[var(--color-border-primary)] flex justify-between items-baseline">
                <span className="text-sm font-bold text-[var(--color-text-primary)]">
                  Total Amount
                </span>
                <span className="text-base font-bold font-mono text-[var(--color-text-primary)]">
                  {formatBDT(financials.totalAmount)}
                </span>
              </div>

              <div className="flex justify-between text-[var(--color-text-secondary)]">
                <span>
                  Advance ({shouldVerify ? 'Verified' : parsedAdvance > 0 ? 'Pending Verify' : 'None'})
                </span>
                <span className="font-mono font-semibold text-[var(--color-success-text)]">
                  {formatBDT(parsedAdvance)}
                </span>
              </div>

              <div className="p-3 rounded-xl bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] flex justify-between items-center">
                <span className="font-bold text-[var(--color-warning-text)]">
                  Remaining Due
                </span>
                <span className="text-base font-bold font-mono text-[var(--color-warning-text)]">
                  {formatBDT(financials.dueAmount)}
                </span>
              </div>
            </section>

            {/* Restricted Profitability Section (EXACT existing permission rule) */}
            {canViewProfit && (
              <section
                data-testid="profitability-restricted"
                className="pt-4 border-t border-[var(--color-border-subtle)] space-y-2 text-xs tabular-nums"
              >
                <div className="text-[11px] font-bold text-[var(--color-text-muted)]">
                  Profitability (Restricted)
                </div>
                <div className="flex justify-between text-[var(--color-text-secondary)]">
                  <span>China Cost ({financials.qty} units)</span>
                  <span className="font-mono">{formatBDT(totalChinaProductCost)}</span>
                </div>
                <div className="flex justify-between text-[var(--color-text-secondary)]">
                  <span>Import Shipping</span>
                  <span className="font-mono">{formatBDT(parsedShipping || 0)}</span>
                </div>
                <div className="flex justify-between font-bold text-[var(--color-success-text)] pt-1">
                  <span>Expected Profit</span>
                  <span className="font-mono">
                    {formatBDT(financials.expectedProfit)} ({financials.expectedProfitPercent}%)
                  </span>
                </div>
              </section>
            )}
          </Card>
        )}
      </div>

      {/* Sticky Bottom Action Bar (with running Total & Remaining Due chip) */}
      <div
        className="sticky bottom-0 z-30 rounded-2xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)]/95 backdrop-blur-md shadow-lg"
        style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
      >
        <div className="px-3 sm:px-4 py-2.5 flex items-center justify-between gap-2 sm:gap-3">
          {/* Compact Running Total Chip / Saving Progress */}
          <div className="min-w-0 flex-1">
            {submitStatusText ? (
              <div className="space-y-1">
                <div className="text-[11px] font-semibold text-[#93741e] dark:text-[#e2c255] truncate">
                  {submitStatusText}
                </div>
                {submitWaitPercent > 0 && submitWaitPercent < 100 && (
                  <div className="w-28 h-1 rounded-full bg-[var(--color-surface-muted)] overflow-hidden">
                    <div
                      className="h-full bg-[#d4af37] transition-all duration-150"
                      style={{ width: `${submitWaitPercent}%` }}
                    />
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] sm:text-xs font-mono tabular-nums">
                <div className="inline-flex items-baseline gap-1 whitespace-nowrap">
                  <span className="font-sans text-[var(--color-text-muted)]">মোট</span>
                  <span className="font-bold text-[var(--color-text-primary)]">
                    {formatBDT(financials.totalAmount)}
                  </span>
                </div>
                <span aria-hidden="true" className="text-[var(--color-border-primary)]">·</span>
                <div className="inline-flex items-baseline gap-1 whitespace-nowrap">
                  <span className="font-sans text-[var(--color-text-muted)]">বাকি</span>
                  <span className="font-bold text-[var(--color-warning-text)]">
                    {formatBDT(financials.dueAmount)}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Step Navigation / Save Buttons */}
          <div className="flex items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={submitting}
              onClick={handleBackStep}
              className="whitespace-nowrap shrink-0"
            >
              {currentStep === 1 ? 'Cancel' : '← পিছনে'}
            </Button>

            {currentStep < 4 ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={handleNextStep}
                disabled={submitting}
                rightIcon={<ArrowRight className="w-3.5 h-3.5" />}
                className="whitespace-nowrap shrink-0"
              >
                পরবর্তী
              </Button>
            ) : (
              <Button
                type="submit"
                variant="primary"
                size="sm"
                isLoading={submitting}
                disabled={submitting}
                className="whitespace-nowrap shrink-0"
              >
                Save Pre-Order ({lines.length} Item{lines.length === 1 ? '' : 's'})
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Remove Touched Line Confirmation */}
      <ConfirmDialog
        isOpen={Boolean(pendingRemoveLineId)}
        onClose={() => setPendingRemoveLineId(null)}
        onConfirm={confirmRemoveLine}
        title="Remove this item line?"
        message="This product line has entered details. Removing it will delete its quantity and pricing from this Pre-Order."
        confirmLabel="Remove Item"
        cancelLabel="Keep Item"
        variant="warning"
      />

      {/* Discard Changes Confirmation */}
      <ConfirmDialog
        isOpen={showCancelConfirm}
        onClose={() => setShowCancelConfirm(false)}
        onConfirm={() => {
          setShowCancelConfirm(false);
          onDirtyChange?.(false);
          onCancel();
        }}
        title="ফর্মের তথ্য মুছে যাবে, নিশ্চিত?"
        message="এই ফর্মে অসংরক্ষিত গ্রাহক বা পণ্যের তথ্য আছে। বের হলে সেগুলো মুছে যাবে।"
        confirmLabel="হ্যাঁ, বের হন"
        cancelLabel="কাজ চালিয়ে যান"
        variant="warning"
      />

      {/* Quick Add Supplier Drawer */}
      <Drawer
        isOpen={showAddSupplier}
        onClose={() => !savingSupplier && setShowAddSupplier(false)}
        title="Add New Supplier"
        subtitle="Creates a supplier in /suppliers with sequential SUP-xxxx code and selects it here."
        width="sm"
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              disabled={savingSupplier}
              onClick={() => setShowAddSupplier(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              isLoading={savingSupplier}
              onClick={handleCreateQuickSupplier}
            >
              Save Supplier
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-xs text-[var(--color-text-muted)] pb-2 border-b border-[var(--color-border-subtle)]">
            <Building2 className="w-4 h-4 text-[#93741e] dark:text-[#e2c255]" />
            Reusable across Inventory &amp; Pre-Order procurement
          </div>
          <FormField label="Supplier Name" required>
            <Input
              value={newSupName}
              onChange={(e) => setNewSupName(e.target.value)}
              placeholder="e.g. Shenzhen SmartHome Trading Co."
            />
          </FormField>
          <FormField label="Phone / WeChat / Contact" required>
            <Input
              value={newSupPhone}
              onChange={(e) => setNewSupPhone(e.target.value)}
              placeholder="+86 ... or 01XXXXXXXXX"
            />
          </FormField>
          <FormField label="Company Name (Optional)">
            <Input
              value={newSupCompany}
              onChange={(e) => setNewSupCompany(e.target.value)}
              placeholder="Company or store name (1688 / Alibaba)"
            />
          </FormField>
          <FormField label="Address / Location (Optional)">
            <Textarea
              rows={2}
              value={newSupAddress}
              onChange={(e) => setNewSupAddress(e.target.value)}
              placeholder="Guangzhou / Shenzhen / Dhaka office..."
            />
          </FormField>
        </div>
      </Drawer>
    </form>
  );
};

export default CreatePreOrderView;
