import React, { useState, useEffect, useMemo, useRef } from 'react';
import { doc, getDoc } from '../firebase/meteredFirestore';
import type {
  CompanySettings,
  Product,
  SubBrand,
  UserProfile,
} from '../types';
import { db } from '../firebase/config';
import {
  deleteMediaObject,
  formatBytesCompact,
  uploadImage,
  validateImageUploadFile,
} from '../utils/mediaUpload';
import {
  imgUrl,
  isCloudinaryUrl,
  isImageKitUrl,
} from '../utils/imgUrl';
import { normalizeProductImages } from '../utils/productImageUpload';
import {
  type CompanyDateFormat,
  type CompanyDigitLanguage,
  formatCompanyCurrency,
  formatCompanyDate,
  formatCompanyDigits,
  getDhakaIsoDate,
  normalizeCurrencySymbol,
  normalizeDateFormat,
  normalizeDigitLanguage,
  normalizeWeekStartDay,
} from '../utils/dhakaDate';
import {
  Building2,
  Tag,
  Receipt,
  Sliders,
  Eye,
  Save,
  Upload,
  CheckCircle2,
  AlertCircle,
  Phone,
  Mail,
  MapPin,
  Smartphone,
  CreditCard,
  MessageSquare,
  Hash,
  FileText,
  Download,
  ShieldCheck,
  Link2,
  Plus,
  Edit3,
  Trash2,
  Power,
  Users,
  RefreshCw,
  X,
  ArrowRight,
  Info,
  Loader2,
  RotateCcw,
  Globe,
  Cpu,
} from 'lucide-react';
import { getProducts } from '../firebase/db';
import {
  DEFAULT_PUBLIC_APP_URL,
  DEFAULT_TRACKING_AUTO_EXPIRY_DAYS,
  DEFAULT_TRACKING_SHARE_TEMPLATE_BN,
  DEFAULT_TRACKING_SHARE_TEMPLATE_EN,
  isValidHttpsUrl,
} from '../preOrders/tracking';
import {
  BulkResyncTrackingResult,
  actorFromUser,
  resyncAllPublicTrackingLinks,
} from '../firebase/preOrderDb';
import {
  DEFAULT_PARENT_CREDIT_LINE,
  PARENT_COMPANY_NAME,
  SUB_BRAND_ACCENT_PALETTE,
  getRegistrySubBrandsSync,
  getSellingSubBrands,
  isValidHexColor,
  normalizeSubBrandCode,
  sanitizeHexColor,
} from '../utils/subBrands';
import {
  LegacySatReassignmentPreview,
  applyHistoricalBrandReassignment,
  createSubBrand,
  deleteUnusedSubBrand,
  getLegacySatReassignmentPreview,
  getSubBrands,
  migrateUsersSatAccess,
  subscribeSubBrandsChange,
  toggleSubBrandActive,
  updateSubBrand,
} from '../firebase/subBrandsRegistry';
import {
  Base64CleanResult,
  LargeBlobScanReport,
  MAX_LARGE_DOC_SCAN_LIMIT,
  SCANNABLE_COLLECTIONS,
  ScannableCollection,
  cleanFoundDataUrlsManual,
  estimateDataUrlScanPlan,
  scanFirestoreForLargeBlobs,
} from '../firebase/dataUrlScanner';
import { isPermanentSuperAdminEmail } from '../firebase/sessionProfile';
import {
  COMPANY_SETTINGS_NAV_ITEMS,
  type CompanySettingsFormSnapshot,
  type CompanySettingsTabId,
  buildCompanySettingsSnapshot,
  countCompanySettingsChanges,
  getDirtyTabs,
} from '../utils/companySettingsHelpers';
import { CompanySettingsBackupModule } from './CompanySettingsBackupModule';
import { CompanySettingsGeneralModule } from './CompanySettingsGeneralModule';
import {
  CompanySettingsSystemModule,
  type ImageUploadTestResult,
  type MigrationScanResult,
} from './CompanySettingsSystemModule';

interface CompanySettingsViewProps {
  user: UserProfile | null;
  companySettings: CompanySettings | null;
  onSave: (updatedSettings: Partial<CompanySettings>) => Promise<void>;
  subBrands?: SubBrand[];
  onSubBrandsUpdated?: (list: SubBrand[]) => void;
  onDirtyChange?: (isDirty: boolean) => void;
  canViewProductCost?: boolean;
  lastExportTime?: string;
  lastBackupTs?: number | null;
  lastExportByType?: Record<string, string>;
  exportingType?: string | null;
  exportMessage?: string | null;
  onRunExcelExport?: (typeName: string, loaderFn: () => Promise<any>) => void;
  isBumpingDataEpoch?: boolean;
  dataEpochMessage?: string | null;
  onForceBumpDataEpoch?: () => void;
}

interface SubBrandFormState {
  mode: 'create' | 'edit';
  originalId?: string;
  name: string;
  shortCode: string;
  invoicePrefix: string;
  skuPrefix: string;
  logoUrl: string;
  accentColor: string;
  phone: string;
  whatsapp: string;
  email: string;
  address: string;
  website: string;
  facebook: string;
  instagram: string;
  tiktok: string;
  youtube: string;
  tagline: string;
  invoiceTerms: string;
  invoiceFooterNote: string;
  warrantyPolicyText: string;
  active: boolean;
}

const EMPTY_SUB_BRAND_FORM: SubBrandFormState = {
  mode: 'create',
  name: '',
  shortCode: '',
  invoicePrefix: '',
  skuPrefix: '',
  logoUrl: '',
  accentColor: '#0F766E',
  phone: '01577351518',
  whatsapp: '01577351518',
  email: '',
  address: 'House #12, Road #3, Block-A, Banasree, Dhaka',
  website: '',
  facebook: '',
  instagram: '',
  tiktok: '',
  youtube: '',
  tagline: '',
  invoiceTerms: 'Goods once sold are non-refundable. Please verify items upon delivery.',
  invoiceFooterNote: '',
  warrantyPolicyText: 'Standard seller warranty applies as noted on your invoice.',
  active: true,
};

export default function CompanySettingsView({
  user,
  companySettings,
  onSave,
  subBrands: propSubBrands,
  onSubBrandsUpdated,
  onDirtyChange,
  canViewProductCost = false,
  lastExportTime = 'Never',
  lastBackupTs = null,
  lastExportByType = {},
  exportingType = null,
  exportMessage = null,
  onRunExcelExport,
  isBumpingDataEpoch = false,
  dataEpochMessage = null,
  onForceBumpDataEpoch,
}: CompanySettingsViewProps) {
  const isSuperAdmin =
    String(user?.role || '').toLowerCase() === 'superadmin' ||
    String(user?.role || '').toLowerCase() === 'super_admin' ||
    isPermanentSuperAdminEmail(user?.email);

  // Active Tab
  const [activeTab, setActiveTab] = useState<CompanySettingsTabId>('main');
  const [pendingTabSwitch, setPendingTabSwitch] = useState<CompanySettingsTabId | null>(null);
  const [saveSuccessPulse, setSaveSuccessPulse] = useState(false);

  // Dynamic Sub-Brands Registry State
  const [subBrandsList, setSubBrandsList] = useState<SubBrand[]>(() =>
    propSubBrands && propSubBrands.length > 0
      ? propSubBrands
      : getRegistrySubBrandsSync(companySettings)
  );
  const [countersByBrand, setCountersByBrand] = useState<Record<string, number>>({});
  const [satCounterReadOnly, setSatCounterReadOnly] = useState<number>(0);
  const [countersLoaded, setCountersLoaded] = useState(false);
  const countersLoadedRef = useRef(false);
  const [previewBrandCode, setPreviewBrandCode] = useState<string>('GZ');

  // Sub-Brand Modal State
  const [brandModalOpen, setBrandModalOpen] = useState(false);
  const [brandForm, setBrandForm] = useState<SubBrandFormState>(EMPTY_SUB_BRAND_FORM);
  const [savingBrand, setSavingBrand] = useState(false);
  const [brandModalError, setBrandModalError] = useState('');

  // Legacy SAT Migration Tools State
  const [runningUserMigration, setRunningUserMigration] = useState(false);
  const [userMigrationSummary, setUserMigrationSummary] = useState<string | null>(null);
  const [reassignModalOpen, setReassignModalOpen] = useState(false);
  const [loadingReassignPreview, setLoadingReassignPreview] = useState(false);
  const [reassignPreview, setReassignPreview] = useState<LegacySatReassignmentPreview | null>(null);
  const [selectedProdIds, setSelectedProdIds] = useState<string[]>([]);
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [selectedInvoiceIds, setSelectedInvoiceIds] = useState<string[]>([]);
  const [selectedPreOrderIds, setSelectedPreOrderIds] = useState<string[]>([]);
  const [reassignTargetBrand, setReassignTargetBrand] = useState<string>('GZ');
  const [applyingReassign, setApplyingReassign] = useState(false);

  // Main Parent Company Form State
  const [companyName, setCompanyName] = useState('');
  const [tagline, setTagline] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [logoPreview, setLogoPreview] = useState('');
  const [logoStatus, setLogoStatus] = useState<'idle' | 'preparing' | 'uploading' | 'done' | 'failed'>('idle');
  const [logoProgress, setLogoProgress] = useState(0);
  const [logoError, setLogoError] = useState<string | undefined>(undefined);
  const [logoBytes, setLogoBytes] = useState<number | undefined>(undefined);
  const mainLogoAbortRef = useRef<AbortController | null>(null);
  const mainLogoPromiseRef = useRef<Promise<string | null> | null>(null);
  const mainLogoPathRef = useRef<string | undefined>(undefined);

  const [brandLogoFile, setBrandLogoFile] = useState<File | null>(null);
  const [brandLogoPreview, setBrandLogoPreview] = useState('');
  const [brandLogoStatus, setBrandLogoStatus] = useState<'idle' | 'preparing' | 'uploading' | 'done' | 'failed'>('idle');
  const [brandLogoProgress, setBrandLogoProgress] = useState(0);
  const [brandLogoError, setBrandLogoError] = useState<string | undefined>(undefined);
  const [brandLogoBytes, setBrandLogoBytes] = useState<number | undefined>(undefined);
  const brandLogoAbortRef = useRef<AbortController | null>(null);
  const brandLogoPromiseRef = useRef<Promise<string | null> | null>(null);
  const brandLogoPathRef = useRef<string | undefined>(undefined);

  const [parentCreditLine, setParentCreditLine] = useState(DEFAULT_PARENT_CREDIT_LINE);
  const [showParentCreditLine, setShowParentCreditLine] = useState(true);

  // Payment Methods
  const [bkashNagad, setBkashNagad] = useState('');
  const [bankInfo, setBankInfo] = useState('');
  const [whatsappContact, setWhatsappContact] = useState('');
  const [invoiceTerms, setInvoiceTerms] = useState('');

  // Dynamic Invoice Prefixes keyed by selling brand shortCode
  const [brandPrefixes, setBrandPrefixes] = useState<Record<string, string>>({});

  // Thresholds & General Regional Preferences
  const [lowStockThreshold, setLowStockThreshold] = useState(5);
  const [agingBucket1, setAgingBucket1] = useState(15);
  const [agingBucket2, setAgingBucket2] = useState(30);
  const [weekStartDay, setWeekStartDay] = useState<0 | 1 | 2 | 3 | 4 | 5 | 6>(6);
  const [supplierTerms, setSupplierTerms] = useState('Standard payment terms: Net 15 days.');
  const [digitLanguage, setDigitLanguage] = useState<CompanyDigitLanguage>('en');
  const [dateFormat, setDateFormat] = useState<CompanyDateFormat>('DD MMM YYYY');
  const [currencySymbol, setCurrencySymbol] = useState<string>('৳');

  // System & Integrations manual diagnostic states (0 network calls on mount/open)
  const [testingImageHosting, setTestingImageHosting] = useState(false);
  const [testUploadResult, setTestUploadResult] = useState<ImageUploadTestResult | null>(null);
  const [scanningMigration, setScanningMigration] = useState(false);
  const [migrationScan, setMigrationScan] = useState<MigrationScanResult | null>(null);

  // Public Tracking Portal Settings
  const [publicAppUrl, setPublicAppUrl] = useState(DEFAULT_PUBLIC_APP_URL);
  const [trackingAutoExpiryEnabled, setTrackingAutoExpiryEnabled] = useState(true);
  const [trackingAutoExpiryDays, setTrackingAutoExpiryDays] = useState(
    DEFAULT_TRACKING_AUTO_EXPIRY_DAYS
  );
  const [defaultShowCourierTracking, setDefaultShowCourierTracking] = useState(false);
  const [showDeliveryAddressOnTracking, setShowDeliveryAddressOnTracking] = useState(true);
  const [showMaskedPhoneOnTracking, setShowMaskedPhoneOnTracking] = useState(true);
  const [resyncingAllTracking, setResyncingAllTracking] = useState(false);
  const [resyncTrackingResult, setResyncTrackingResult] =
    useState<BulkResyncTrackingResult | null>(null);
  const [trackingTemplateEn, setTrackingTemplateEn] = useState(DEFAULT_TRACKING_SHARE_TEMPLATE_EN);
  const [trackingTemplateBn, setTrackingTemplateBn] = useState(DEFAULT_TRACKING_SHARE_TEMPLATE_BN);

  // UI state
  const [saving, setSaving] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Super Admin Bounded Large Document / Base64 Scanner (Section 5D)
  const [scanCollectionChoice, setScanCollectionChoice] = useState<ScannableCollection | 'ALL_PRIMARY'>('ALL_PRIMARY');
  const [scanMaxDocs, setScanMaxDocs] = useState<number>(MAX_LARGE_DOC_SCAN_LIMIT);
  const [scanConfirmed, setScanConfirmed] = useState(false);
  const [runningLargeDocScan, setRunningLargeDocScan] = useState(false);
  const [largeDocReport, setLargeDocReport] = useState<LargeBlobScanReport | null>(null);
  const [cleanConfirmed, setCleanConfirmed] = useState(false);
  const [cleaningBase64, setCleaningBase64] = useState(false);
  const [cleanBase64Result, setCleanBase64Result] = useState<Base64CleanResult | null>(null);

  const largeDocScanPlan = useMemo(
    () =>
      estimateDataUrlScanPlan({
        selectedCollection: scanCollectionChoice,
        requestedMaxDocs: scanMaxDocs,
      }),
    [scanCollectionChoice, scanMaxDocs]
  );

  const sellingBrands = useMemo(
    () => getSellingSubBrands(subBrandsList, { includeInactive: true, companySettings }),
    [subBrandsList, companySettings]
  );

  const activeSellingBrands = useMemo(
    () => getSellingSubBrands(subBrandsList, { includeInactive: false, companySettings }),
    [subBrandsList, companySettings]
  );

  useEffect(() => {
    if (propSubBrands && propSubBrands.length > 0) {
      setSubBrandsList(propSubBrands);
    }
  }, [propSubBrands]);

  useEffect(() => {
    getSubBrands({ forceRefresh: false, companySettings })
      .then((list) => {
        if (list.length > 0) {
          setSubBrandsList(list);
          onSubBrandsUpdated?.(list);
        }
      })
      .catch(() => {});

    const unsub = subscribeSubBrandsChange((list) => {
      setSubBrandsList(list);
      onSubBrandsUpdated?.(list);
    });
    return () => unsub();
  }, [companySettings]);

  const loadInvoiceCounters = async () => {
    try {
      const cSnap = await getDoc(doc(db, 'settings', 'invoiceCounters'));
      countersLoadedRef.current = true;
      setCountersLoaded(true);
      if (cSnap.exists()) {
        const d = cSnap.data();
        const byBrand: Record<string, number> = { ...(d.countersByBrand || {}) };
        if (byBrand.GZ === undefined && d.gzCounter !== undefined) byBrand.GZ = Number(d.gzCounter);
        if (byBrand.RTX === undefined && d.rtxCounter !== undefined)
          byBrand.RTX = Number(d.rtxCounter);
        setCountersByBrand(byBrand);
        setSatCounterReadOnly(Number(d.satCounter || 0));
      }
    } catch {}
  };

  const sellingBrandCodesKey = useMemo(
    () => sellingBrands.map((b) => b.shortCode).sort().join(','),
    [sellingBrands]
  );

  // Keep preview/reassign default codes synchronized (0 Firestore reads on Company Settings open)
  useEffect(() => {
    if (sellingBrands.length > 0) {
      if (!sellingBrands.some((b) => b.shortCode === previewBrandCode)) {
        setPreviewBrandCode(activeSellingBrands[0]?.shortCode || sellingBrands[0].shortCode);
      }
      if (!activeSellingBrands.some((b) => b.shortCode === reassignTargetBrand)) {
        setReassignTargetBrand(activeSellingBrands[0]?.shortCode || 'GZ');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sellingBrandCodesKey]);

  // Lazy-fetch settings/invoiceCounters (1 getDoc) ONLY when Invoice (03) or Live Preview (06) opens
  useEffect(() => {
    if (
      (activeTab === 'invoice' || activeTab === 'preview') &&
      !countersLoadedRef.current &&
      sellingBrands.length > 0
    ) {
      void loadInvoiceCounters();
    }
  }, [activeTab, sellingBrands.length]);

  const applySnapshotToForm = (snap: CompanySettingsFormSnapshot) => {
    setCompanyName(snap.companyName);
    setTagline(snap.tagline);
    setAddress(snap.address);
    setPhone(snap.phone);
    setEmail(snap.email);
    setLogoUrl(snap.logoUrl);
    setParentCreditLine(snap.parentCreditLine);
    setShowParentCreditLine(snap.showParentCreditLine);

    setBkashNagad(snap.bkashNagad);
    setBankInfo(snap.bankInfo);
    setWhatsappContact(snap.whatsappContact);
    setInvoiceTerms(snap.invoiceTerms);
    setBrandPrefixes(snap.brandPrefixes);

    setLowStockThreshold(snap.lowStockThreshold);
    setAgingBucket1(snap.agingBucket1);
    setAgingBucket2(snap.agingBucket2);
    setWeekStartDay(snap.weekStartDay);
    setSupplierTerms(snap.supplierTerms);

    setDigitLanguage(snap.digitLanguage);
    setDateFormat(snap.dateFormat);
    setCurrencySymbol(snap.currencySymbol);

    setPublicAppUrl(snap.publicAppUrl);
    setTrackingAutoExpiryEnabled(snap.trackingAutoExpiryEnabled);
    setTrackingAutoExpiryDays(snap.trackingAutoExpiryDays);
    setDefaultShowCourierTracking(snap.defaultShowCourierTracking);
    setShowDeliveryAddressOnTracking(snap.showDeliveryAddressOnTracking);
    setShowMaskedPhoneOnTracking(snap.showMaskedPhoneOnTracking);
    setTrackingTemplateEn(snap.trackingTemplateEn);
    setTrackingTemplateBn(snap.trackingTemplateBn);
  };

  const baselineSnapshot = useMemo(
    () => buildCompanySettingsSnapshot(companySettings, sellingBrands),
    [companySettings, sellingBrands]
  );

  // Sync initial settings from prop
  useEffect(() => {
    if (companySettings) {
      applySnapshotToForm(buildCompanySettingsSnapshot(companySettings, sellingBrands));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companySettings]);

  // Keep dynamic prefix inputs initialized from subBrands & companySettings.prefixes
  useEffect(() => {
    setBrandPrefixes((prev) => {
      const next: Record<string, string> = {};
      sellingBrands.forEach((sb) => {
        next[sb.shortCode] =
          prev[sb.shortCode] ||
          companySettings?.prefixes?.[sb.shortCode] ||
          sb.invoicePrefix ||
          `${sb.shortCode}-INV`;
      });
      return next;
    });
  }, [sellingBrands, companySettings]);

  const draftSnapshot: CompanySettingsFormSnapshot = useMemo(
    () => ({
      companyName,
      tagline,
      address,
      phone,
      email,
      logoUrl,
      parentCreditLine,
      showParentCreditLine,
      bkashNagad,
      bankInfo,
      whatsappContact,
      invoiceTerms,
      brandPrefixes,
      lowStockThreshold,
      agingBucket1,
      agingBucket2,
      supplierTerms,
      publicAppUrl,
      trackingAutoExpiryEnabled,
      trackingAutoExpiryDays,
      defaultShowCourierTracking,
      showDeliveryAddressOnTracking,
      showMaskedPhoneOnTracking,
      trackingTemplateEn,
      trackingTemplateBn,
      weekStartDay,
      digitLanguage,
      dateFormat,
      currencySymbol,
    }),
    [
      companyName,
      tagline,
      address,
      phone,
      email,
      logoUrl,
      parentCreditLine,
      showParentCreditLine,
      bkashNagad,
      bankInfo,
      whatsappContact,
      invoiceTerms,
      brandPrefixes,
      lowStockThreshold,
      agingBucket1,
      agingBucket2,
      supplierTerms,
      publicAppUrl,
      trackingAutoExpiryEnabled,
      trackingAutoExpiryDays,
      defaultShowCourierTracking,
      showDeliveryAddressOnTracking,
      showMaskedPhoneOnTracking,
      trackingTemplateEn,
      trackingTemplateBn,
      weekStartDay,
      digitLanguage,
      dateFormat,
      currencySymbol,
    ]
  );

  const dirtyCount = useMemo(() => {
    if (!isSuperAdmin) return 0;
    const baseCount = countCompanySettingsChanges(baselineSnapshot, draftSnapshot);
    const pendingUploadDiff = logoFile && logoStatus !== 'done' ? 1 : 0;
    return baseCount + pendingUploadDiff;
  }, [isSuperAdmin, baselineSnapshot, draftSnapshot, logoFile, logoStatus]);

  const dirtyTabs = useMemo(() => {
    if (!isSuperAdmin) return new Set<CompanySettingsTabId>();
    const hasPendingLogo = Boolean(logoFile && logoStatus !== 'done');
    return getDirtyTabs(baselineSnapshot, draftSnapshot, hasPendingLogo);
  }, [isSuperAdmin, baselineSnapshot, draftSnapshot, logoFile, logoStatus]);

  const activeNavIndex = useMemo(
    () => Math.max(0, COMPANY_SETTINGS_NAV_ITEMS.findIndex((item) => item.id === activeTab)),
    [activeTab]
  );

  useEffect(() => {
    onDirtyChange?.(dirtyCount > 0);
  }, [dirtyCount, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  useEffect(() => {
    if (dirtyCount <= 0) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [dirtyCount]);

  const handleDiscardChanges = () => {
    cleanupMainLogoUpload(true);
    setLogoFile(null);
    setLogoPreview('');
    setLogoStatus('idle');
    setLogoProgress(0);
    setLogoError(undefined);
    setErrorMsg('');
    applySnapshotToForm(baselineSnapshot);
  };

  const handleRequestTabSwitch = (nextTab: CompanySettingsTabId) => {
    if (nextTab === activeTab) return;
    if (isSuperAdmin && dirtyCount > 0) {
      setPendingTabSwitch(nextTab);
      return;
    }
    setActiveTab(nextTab);
  };

  // Esc closes modals
  useEffect(() => {
    const onCloseAll = () => {
      setBrandModalOpen(false);
      setReassignModalOpen(false);
    };
    window.addEventListener('close-all-modals', onCloseAll);
    return () => window.removeEventListener('close-all-modals', onCloseAll);
  }, []);

  const cleanupMainLogoUpload = (deleteStorageObj: boolean) => {
    mainLogoAbortRef.current?.abort();
    mainLogoAbortRef.current = null;
    mainLogoPromiseRef.current = null;
    if (logoPreview && logoPreview.startsWith('blob:')) {
      URL.revokeObjectURL(logoPreview);
    }
    if (deleteStorageObj && mainLogoPathRef.current) {
      void deleteMediaObject(mainLogoPathRef.current);
      mainLogoPathRef.current = undefined;
    }
  };

  const cleanupBrandLogoUpload = (deleteStorageObj: boolean) => {
    brandLogoAbortRef.current?.abort();
    brandLogoAbortRef.current = null;
    brandLogoPromiseRef.current = null;
    if (brandLogoPreview && brandLogoPreview.startsWith('blob:')) {
      URL.revokeObjectURL(brandLogoPreview);
    }
    if (deleteStorageObj && brandLogoPathRef.current) {
      void deleteMediaObject(brandLogoPathRef.current);
      brandLogoPathRef.current = undefined;
    }
  };

  useEffect(() => {
    return () => {
      cleanupMainLogoUpload(true);
      cleanupBrandLogoUpload(true);
    };
  }, []);

  const startMainLogoUpload = (file: File) => {
    mainLogoAbortRef.current?.abort();
    const controller = new AbortController();
    mainLogoAbortRef.current = controller;
    setLogoStatus('preparing');
    setLogoProgress(5);
    setLogoError(undefined);

    let compressedSizeBytes: number | undefined;
    const p = uploadImage(file, '/brands', {
      signal: controller.signal,
      onMeta: (meta) => {
        compressedSizeBytes = meta.sizeBytes;
      },
      onPhase: (phase) => {
        if (!controller.signal.aborted) {
          setLogoStatus(phase === 'preparing' ? 'preparing' : 'uploading');
        }
      },
      onProgress: (pct) => {
        if (!controller.signal.aborted) {
          setLogoProgress(pct);
        }
      },
    })
      .then((url) => {
        if (controller.signal.aborted) {
          return null;
        }
        setLogoUrl(url);
        setLogoBytes(compressedSizeBytes);
        setLogoStatus('done');
        setLogoProgress(100);
        setSuccessMsg(
          compressedSizeBytes
            ? `Main logo uploaded (${formatBytesCompact(compressedSizeBytes)}). Click "Save Settings" to apply.`
            : 'Main logo uploaded. Click "Save Settings" to apply.'
        );
        return url;
      })
      .catch((err: any) => {
        if (controller.signal.aborted || err?.code === 'storage/canceled') return null;
        const code = err?.code || 'upload-failed';
        const message = err?.message || 'Logo upload failed.';
        console.error('[CompanySettingsView] Main logo upload failed:', code, err);
        setLogoStatus('failed');
        setLogoProgress(0);
        setLogoError(`${code}: ${message}`);
        return null;
      })
      .finally(() => {
        if (mainLogoAbortRef.current === controller) {
          mainLogoAbortRef.current = null;
        }
      });

    mainLogoPromiseRef.current = p;
    return p;
  };

  // Handle Logo Upload for Main Parent Company
  const handleMainLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const err = validateImageUploadFile(file);
    if (err) {
      setErrorMsg(err);
      return;
    }
    cleanupMainLogoUpload(true);
    setErrorMsg('');
    setLogoFile(file);
    setLogoPreview(URL.createObjectURL(file));
    void startMainLogoUpload(file);
  };

  // Open Create Sub-Brand Modal
  const openCreateBrandModal = () => {
    cleanupBrandLogoUpload(true);
    setBrandLogoFile(null);
    setBrandLogoPreview('');
    setBrandLogoStatus('idle');
    setBrandLogoProgress(0);
    setBrandLogoError(undefined);
    setBrandLogoBytes(undefined);
    setBrandModalError('');
    setBrandForm({
      ...EMPTY_SUB_BRAND_FORM,
      address: address || EMPTY_SUB_BRAND_FORM.address,
      phone: phone || EMPTY_SUB_BRAND_FORM.phone,
      whatsapp: whatsappContact || phone || EMPTY_SUB_BRAND_FORM.whatsapp,
      accentColor: SUB_BRAND_ACCENT_PALETTE[sellingBrands.length % SUB_BRAND_ACCENT_PALETTE.length].hex,
    });
    setBrandModalOpen(true);
  };

  // Open Edit Sub-Brand Modal
  const openEditBrandModal = (brand: SubBrand) => {
    cleanupBrandLogoUpload(true);
    setBrandLogoFile(null);
    setBrandLogoPreview('');
    setBrandLogoStatus('idle');
    setBrandLogoProgress(0);
    setBrandLogoError(undefined);
    setBrandLogoBytes(undefined);
    setBrandModalError('');
    setBrandForm({
      mode: 'edit',
      originalId: brand.shortCode,
      name: brand.name || '',
      shortCode: brand.shortCode,
      invoicePrefix: brand.invoicePrefix || `${brand.shortCode}-INV`,
      skuPrefix: brand.skuPrefix || brand.shortCode,
      logoUrl: brand.logoUrl || '',
      accentColor: sanitizeHexColor(brand.accentColor, '#0F766E'),
      phone: brand.phone || '',
      whatsapp: brand.whatsapp || '',
      email: brand.email || '',
      address: brand.address || '',
      website: brand.website || '',
      facebook: brand.socialLinks?.facebook || '',
      instagram: brand.socialLinks?.instagram || '',
      tiktok: brand.socialLinks?.tiktok || '',
      youtube: brand.socialLinks?.youtube || '',
      tagline: brand.tagline || '',
      invoiceTerms: brand.invoiceTerms || '',
      invoiceFooterNote: brand.invoiceFooterNote || '',
      warrantyPolicyText: brand.warrantyPolicyText || '',
      active: brand.active !== false,
    });
    setBrandModalOpen(true);
  };

  const startBrandLogoUpload = (file: File) => {
    brandLogoAbortRef.current?.abort();
    const controller = new AbortController();
    brandLogoAbortRef.current = controller;
    setBrandLogoStatus('preparing');
    setBrandLogoProgress(5);
    setBrandLogoError(undefined);

    let compressedSizeBytes: number | undefined;
    const p = uploadImage(file, '/brands', {
      signal: controller.signal,
      onMeta: (meta) => {
        compressedSizeBytes = meta.sizeBytes;
      },
      onPhase: (phase) => {
        if (!controller.signal.aborted) {
          setBrandLogoStatus(phase === 'preparing' ? 'preparing' : 'uploading');
        }
      },
      onProgress: (pct) => {
        if (!controller.signal.aborted) {
          setBrandLogoProgress(pct);
        }
      },
    })
      .then((url) => {
        if (controller.signal.aborted) {
          return null;
        }
        setBrandForm((prev) => ({ ...prev, logoUrl: url }));
        setBrandLogoBytes(compressedSizeBytes);
        setBrandLogoStatus('done');
        setBrandLogoProgress(100);
        return url;
      })
      .catch((err: any) => {
        if (controller.signal.aborted || err?.code === 'storage/canceled') return null;
        const code = err?.code || 'upload-failed';
        const message = err?.message || 'Brand logo upload failed.';
        console.error('[CompanySettingsView] Brand logo upload failed:', code, err);
        setBrandLogoStatus('failed');
        setBrandLogoProgress(0);
        setBrandLogoError(`${code}: ${message}`);
        return null;
      })
      .finally(() => {
        if (brandLogoAbortRef.current === controller) {
          brandLogoAbortRef.current = null;
        }
      });

    brandLogoPromiseRef.current = p;
    return p;
  };

  const handleModalLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const err = validateImageUploadFile(file);
    if (err) {
      setBrandModalError(err);
      return;
    }
    cleanupBrandLogoUpload(true);
    setBrandModalError('');
    setBrandLogoFile(file);
    setBrandLogoPreview(URL.createObjectURL(file));
    void startBrandLogoUpload(file);
  };

  const handleSaveSubBrandModal = async (e: React.FormEvent) => {
    e.preventDefault();
    setBrandModalError('');
    if (!isSuperAdmin) return;

    const cleanAccent = sanitizeHexColor(brandForm.accentColor, '#0F766E');
    if (!isValidHexColor(cleanAccent)) {
      setBrandModalError('Accent color must be a valid 6-digit hex code (#RRGGBB).');
      return;
    }
    if (brandLogoStatus === 'failed') {
      setBrandModalError('Brand logo upload failed. Click Retry or Clear the logo.');
      return;
    }

    setSavingBrand(true);
    try {
      let resolvedBrandLogo = brandForm.logoUrl;
      if (brandLogoFile && brandLogoStatus !== 'done') {
        const waitedUrl = await (brandLogoPromiseRef.current || startBrandLogoUpload(brandLogoFile));
        if (!waitedUrl) {
          setBrandModalError('Brand logo upload failed. Click Retry or Clear the logo.');
          return;
        }
        resolvedBrandLogo = waitedUrl;
      }

      const socialLinks = {
        facebook: brandForm.facebook.trim() || undefined,
        instagram: brandForm.instagram.trim() || undefined,
        tiktok: brandForm.tiktok.trim() || undefined,
        youtube: brandForm.youtube.trim() || undefined,
      };

      if (brandForm.mode === 'create') {
        await createSubBrand({
          name: brandForm.name,
          shortCode: brandForm.shortCode,
          invoicePrefix: brandForm.invoicePrefix,
          skuPrefix: brandForm.skuPrefix || brandForm.shortCode,
          logoUrl: resolvedBrandLogo,
          accentColor: cleanAccent,
          phone: brandForm.phone,
          whatsapp: brandForm.whatsapp,
          email: brandForm.email,
          address: brandForm.address,
          website: brandForm.website,
          socialLinks,
          tagline: brandForm.tagline,
          invoiceTerms: brandForm.invoiceTerms,
          invoiceFooterNote: brandForm.invoiceFooterNote,
          warrantyPolicyText: brandForm.warrantyPolicyText,
          active: brandForm.active,
        });
        setSuccessMsg(`Created selling sub-brand "${brandForm.name.trim()}" (${normalizeSubBrandCode(brandForm.shortCode)}).`);
      } else if (brandForm.originalId) {
        await updateSubBrand(brandForm.originalId, {
          name: brandForm.name,
          invoicePrefix: brandForm.invoicePrefix,
          skuPrefix: brandForm.skuPrefix || brandForm.shortCode,
          logoUrl: resolvedBrandLogo,
          accentColor: cleanAccent,
          phone: brandForm.phone,
          whatsapp: brandForm.whatsapp,
          email: brandForm.email,
          address: brandForm.address,
          website: brandForm.website,
          socialLinks,
          tagline: brandForm.tagline,
          invoiceTerms: brandForm.invoiceTerms,
          invoiceFooterNote: brandForm.invoiceFooterNote,
          warrantyPolicyText: brandForm.warrantyPolicyText,
          active: brandForm.active,
        });
        setSuccessMsg(`Updated selling sub-brand "${brandForm.name.trim()}".`);
      }

      brandLogoPathRef.current = undefined;
      setBrandLogoFile(null);
      const fresh = await getSubBrands({ forceRefresh: true, companySettings });
      setSubBrandsList(fresh);
      onSubBrandsUpdated?.(fresh);
      setBrandModalOpen(false);
      setTimeout(() => setSuccessMsg(''), 4000);
    } catch (err: any) {
      setBrandModalError(err?.message || 'Could not save sub-brand.');
    } finally {
      setSavingBrand(false);
    }
  };

  const handleToggleBrandStatus = async (brand: SubBrand) => {
    if (!isSuperAdmin) return;
    setErrorMsg('');
    try {
      await toggleSubBrandActive(brand.shortCode, brand.active === false);
      const fresh = await getSubBrands({ forceRefresh: true, companySettings });
      setSubBrandsList(fresh);
      onSubBrandsUpdated?.(fresh);
      setSuccessMsg(
        `${brand.name} is now ${brand.active === false ? 'Active' : 'Inactive'}.`
      );
      setTimeout(() => setSuccessMsg(''), 3000);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to update sub-brand status.');
    }
  };

  const handleDeleteBrand = async (brand: SubBrand) => {
    if (!isSuperAdmin) return;
    setErrorMsg('');
    try {
      await deleteUnusedSubBrand(brand.shortCode);
      const fresh = await getSubBrands({ forceRefresh: true, companySettings });
      setSubBrandsList(fresh);
      onSubBrandsUpdated?.(fresh);
      setSuccessMsg(`Deleted unused sub-brand ${brand.name} (${brand.shortCode}).`);
      setTimeout(() => setSuccessMsg(''), 3000);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Cannot delete sub-brand.');
    }
  };

  const handleRunUserSatCleanup = async () => {
    if (!isSuperAdmin) return;
    setRunningUserMigration(true);
    setErrorMsg('');
    setUserMigrationSummary(null);
    try {
      const res = await migrateUsersSatAccess();
      setUserMigrationSummary(
        `Scanned ${res.totalScanned} operator account(s); updated ${res.updatedCount} account(s) to remove SAT access and assign active selling sub-brands.`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to clean SAT from user access.');
    } finally {
      setRunningUserMigration(false);
    }
  };

  const handleOpenReassignModal = async () => {
    setReassignModalOpen(true);
    setLoadingReassignPreview(true);
    setErrorMsg('');
    try {
      const preview = await getLegacySatReassignmentPreview();
      setReassignPreview(preview);
      setSelectedProdIds(preview.products.map((p) => p.id));
      setSelectedOrderIds(preview.orders.map((o) => o.id));
      setSelectedInvoiceIds(preview.invoices.map((i) => i.id));
      setSelectedPreOrderIds(preview.preOrders.map((po) => po.id));
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to scan legacy SAT records.');
    } finally {
      setLoadingReassignPreview(false);
    }
  };

  const handleConfirmReassignment = async () => {
    if (!user || !reassignTargetBrand) return;
    setApplyingReassign(true);
    setErrorMsg('');
    try {
      const res = await applyHistoricalBrandReassignment({
        productIds: selectedProdIds,
        orderIds: selectedOrderIds,
        invoiceIds: selectedInvoiceIds,
        preOrderIds: selectedPreOrderIds,
        targetSubBrandId: reassignTargetBrand,
        actor: { id: user.id, name: user.name, role: user.role },
      });
      setReassignModalOpen(false);
      setSuccessMsg(
        `Reassigned tags to ${reassignTargetBrand} (Products: ${res.products}, Orders: ${res.orders}, Invoices: ${res.invoices}, Pre-Orders: ${res.preOrders}). Printed IDs, SKUs & barcodes preserved.`
      );
      void loadInvoiceCounters();
      setTimeout(() => setSuccessMsg(''), 5000);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to reassign records.');
    } finally {
      setApplyingReassign(false);
    }
  };

  const handleTestImageUpload = async () => {
    if (!isSuperAdmin || testingImageHosting) return;
    setTestingImageHosting(true);
    setTestUploadResult(null);
    const t0 = performance.now();

    try {
      // Generate tiny valid PNG test image in browser
      const canvas = document.createElement('canvas');
      canvas.width = 16;
      canvas.height = 16;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#0F766E';
        ctx.fillRect(0, 0, 16, 16);
        ctx.fillStyle = '#F59E0B';
        ctx.fillRect(4, 4, 8, 8);
      }
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Could not generate test PNG blob.'))),
          'image/png'
        );
      });
      const testFile = new File([blob], `sat-test-${Date.now()}.png`, { type: 'image/png' });

      const uploadedUrl = await uploadImage(testFile, '/misc', {
        maxDimension: 128,
      });

      const durationMs = Math.round(performance.now() - t0);
      setTestUploadResult({
        ok: true,
        url: uploadedUrl,
        provider: 'ImageKit',
        durationMs,
      });
    } catch (err: any) {
      const durationMs = Math.round(performance.now() - t0);
      setTestUploadResult({
        ok: false,
        provider: 'ImageKit',
        durationMs,
        error: err?.message || 'Test upload failed.',
      });
    } finally {
      setTestingImageHosting(false);
    }
  };

  const canManageLegacyMigration = isSuperAdmin || user?.role === 'admin';

  const scanLegacyProductImages = async () => {
    if (!canManageLegacyMigration || scanningMigration) return;
    setScanningMigration(true);
    try {
      const allProducts = await getProducts(true);
      let alreadyCloudinaryCount = 0;
      let legacyUrlCount = 0;
      const candidates: Array<{ product: Product; legacyUrls: string[] }> = [];

      for (const product of allProducts) {
        const urls = normalizeProductImages(product);
        const legacyUrls: string[] = [];
        for (const u of urls) {
          if (isImageKitUrl(u) || isCloudinaryUrl(u)) {
            alreadyCloudinaryCount++;
          } else if (u.toLowerCase().startsWith('https://')) {
            legacyUrls.push(u);
          }
        }
        if (legacyUrls.length > 0) {
          legacyUrlCount += legacyUrls.length;
          candidates.push({ product, legacyUrls });
        }
      }

      const scan = {
        totalProducts: allProducts.length,
        productsNeedingMigration: candidates.length,
        legacyUrlCount,
        alreadyCloudinaryCount,
        candidates,
      };
      setMigrationScan(scan);
      return scan;
    } catch (err: any) {
      setErrorMsg(`Scan failed: ${err?.message || 'Could not inspect products.'}`);
      return null;
    } finally {
      setScanningMigration(false);
    }
  };

  const handleRunLargeDocDryRunScan = async () => {
    if (!isSuperAdmin || !scanConfirmed || runningLargeDocScan) return;
    setRunningLargeDocScan(true);
    setErrorMsg('');
    setCleanBase64Result(null);
    setCleanConfirmed(false);
    try {
      const report = await scanFirestoreForLargeBlobs(largeDocScanPlan, user);
      setLargeDocReport(report);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Large document dry-run scan failed.');
    } finally {
      setRunningLargeDocScan(false);
    }
  };

  const handleCleanScannedBase64 = async () => {
    if (!isSuperAdmin || !largeDocReport || !cleanConfirmed || cleaningBase64) return;
    const targets = largeDocReport.findings.filter((f) => f.dataUrlFields.length > 0);
    if (targets.length === 0) return;
    setCleaningBase64(true);
    setErrorMsg('');
    try {
      const res = await cleanFoundDataUrlsManual(targets, user);
      setCleanBase64Result(res);
      setSuccessMsg(
        `Stripped inline base64 data URLs from ${res.cleanedFields} field(s) across ${res.cleanedDocs} document(s). No documents were deleted.`
      );
      setCleanConfirmed(false);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to clean base64 fields.');
    } finally {
      setCleaningBase64(false);
    }
  };

  // Submit Save All Global Settings
  const handleSaveAll = async (e?: React.FormEvent): Promise<boolean> => {
    if (e) e.preventDefault();
    if (!isSuperAdmin) {
      setErrorMsg('You must have Super Admin permissions to modify global settings.');
      return false;
    }

    const cleanPublicAppUrl = publicAppUrl.trim().replace(/\/+$/, '');
    if (cleanPublicAppUrl && !isValidHttpsUrl(cleanPublicAppUrl)) {
      setErrorMsg(
        'Public Tracking Base URL must be a valid https:// URL (e.g. https://sat-erp.vercel.app).'
      );
      setActiveTab('tracking');
      return false;
    }

    // Validate no selling brand prefix starts with SAT-
    for (const [code, prefix] of Object.entries(brandPrefixes)) {
      const upper = String(prefix || '').trim().toUpperCase();
      if (upper.startsWith('SAT-')) {
        setErrorMsg(`Prefix for ${code} cannot start with SAT- (reserved for retired Parent Company invoices).`);
        setActiveTab('invoice');
        return false;
      }
    }

    if (logoStatus === 'failed') {
      setErrorMsg('Main company logo upload failed. Click Retry or Reset Default before saving.');
      setActiveTab('main');
      return false;
    }

    setSaving(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      let resolvedMainLogo = logoUrl;
      if (logoFile && logoStatus !== 'done') {
        const waitedUrl = await (mainLogoPromiseRef.current || startMainLogoUpload(logoFile));
        if (!waitedUrl) {
          setErrorMsg('Main company logo upload failed. Click Retry or Reset Default.');
          return false;
        }
        resolvedMainLogo = waitedUrl;
      }

      const nextPrefixes: Record<string, string> = {};
      const nextSubBrandDetails: CompanySettings['subBrandDetails'] = {};

      for (const sb of sellingBrands) {
        const cleanPrefix = (brandPrefixes[sb.shortCode] || sb.invoicePrefix || `${sb.shortCode}-INV`)
          .trim()
          .toUpperCase()
          .replace(/\s+/g, '-');
        nextPrefixes[sb.shortCode] = cleanPrefix;
        nextSubBrandDetails[sb.shortCode] = {
          companyName: sb.name,
          address: sb.address || address.trim(),
          phone: sb.phone || phone.trim(),
          whatsapp: sb.whatsapp || whatsappContact.trim(),
          email: sb.email || email.trim(),
          website: sb.website || '',
          socialLinks: sb.socialLinks || {},
          logoUrl: sb.logoUrl || '',
          accentColor: sb.accentColor,
          invoiceTerms: sb.invoiceTerms || invoiceTerms.trim(),
          invoiceFooterNote: sb.invoiceFooterNote || '',
          warrantyPolicyText: sb.warrantyPolicyText || '',
          tagline: sb.tagline || '',
        };

        // Sync edited invoicePrefix back to /subBrands/{id} if changed
        if (cleanPrefix && cleanPrefix !== sb.invoicePrefix) {
          try {
            await updateSubBrand(sb.shortCode, { invoicePrefix: cleanPrefix });
          } catch {}
        }
      }

      const payload: Partial<CompanySettings> = {
        companyName: companyName.trim() || PARENT_COMPANY_NAME,
        legalName: companyName.trim() || PARENT_COMPANY_NAME,
        isParent: true,
        isSellingBrand: false,
        parentCreditLine: parentCreditLine.trim() || DEFAULT_PARENT_CREDIT_LINE,
        showParentCreditLine,
        footerTagline: tagline.trim(),
        address: address.trim(),
        phone: phone.trim(),
        email: email.trim(),
        logoUrl: resolvedMainLogo,
        invoiceTerms: invoiceTerms.trim(),
        paymentMethodsInfo: {
          bkashNagad: bkashNagad.trim(),
          bankInfo: bankInfo.trim(),
          whatsappContact: whatsappContact.trim(),
        },
        subBrands: activeSellingBrands.map((b) => b.shortCode),
        prefixes: nextPrefixes,
        subBrandDetails: nextSubBrandDetails,
        defaultReorderThreshold: Number(lowStockThreshold) || 5,
        agingThresholds: {
          bucket1MaxDays: Number(agingBucket1) || 15,
          bucket2MaxDays: Number(agingBucket2) || 30,
        },
        weekStartDay: normalizeWeekStartDay(weekStartDay),
        supplierTermsNote: supplierTerms.trim(),
        digitLanguage: normalizeDigitLanguage(digitLanguage),
        dateFormat: normalizeDateFormat(dateFormat),
        currencySymbol: normalizeCurrencySymbol(currencySymbol),
        publicAppUrl: cleanPublicAppUrl,
        trackingAutoExpiryEnabled,
        trackingAutoExpiryDays: Math.max(
          1,
          Number(trackingAutoExpiryDays) || DEFAULT_TRACKING_AUTO_EXPIRY_DAYS
        ),
        defaultShowCourierTracking,
        showDeliveryAddressOnTracking,
        showMaskedPhoneOnTracking,
        trackingShareTemplates: {
          en: trackingTemplateEn.trim() || DEFAULT_TRACKING_SHARE_TEMPLATE_EN,
          bn: trackingTemplateBn.trim() || DEFAULT_TRACKING_SHARE_TEMPLATE_BN,
        },
      };

      await onSave(payload);
      mainLogoPathRef.current = undefined;
      setLogoFile(null);
      setSuccessMsg('Settings updated and published successfully across all terminals!');
      setSaveSuccessPulse(true);
      setTimeout(() => setSaveSuccessPulse(false), 2400);
      setTimeout(() => setSuccessMsg(''), 4000);
      return true;
    } catch (err: any) {
      console.error('Settings save failed:', err);
      setErrorMsg('Failed to save settings: ' + (err.message || 'Error'));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleResyncAllTrackingLinks = async () => {
    if (!isSuperAdmin || resyncingAllTracking) return;
    setResyncingAllTracking(true);
    setResyncTrackingResult(null);
    setErrorMsg('');
    try {
      const effectiveSettings: CompanySettings = {
        ...(companySettings || ({} as CompanySettings)),
        publicAppUrl: publicAppUrl.trim().replace(/\/+$/, ''),
        trackingAutoExpiryEnabled,
        trackingAutoExpiryDays: Math.max(
          1,
          Number(trackingAutoExpiryDays) || DEFAULT_TRACKING_AUTO_EXPIRY_DAYS
        ),
        defaultShowCourierTracking,
        showDeliveryAddressOnTracking,
        showMaskedPhoneOnTracking,
      };
      const res = await resyncAllPublicTrackingLinks(
        actorFromUser(user),
        effectiveSettings,
        (progress) => setResyncTrackingResult(progress)
      );
      setResyncTrackingResult(res);
      setSuccessMsg(
        `Resynced ${res.synced} public tracking link${res.synced === 1 ? '' : 's'} (scanned ${res.scanned}${
          res.failed > 0 ? `, ${res.failed} failed` : ''
        }).`
      );
      setTimeout(() => setSuccessMsg(''), 5000);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to resync tracking links.');
    } finally {
      setResyncingAllTracking(false);
    }
  };

  // Export JSON Backup
  const handleExportConfig = () => {
    const configData = {
      companyName,
      isParent: true,
      isSellingBrand: false,
      parentCreditLine,
      showParentCreditLine,
      tagline,
      address,
      phone,
      email,
      paymentMethodsInfo: { bkashNagad, bankInfo, whatsappContact },
      prefixes: brandPrefixes,
      sellingSubBrands: sellingBrands,
      thresholds: { lowStockThreshold, agingBucket1, agingBucket2, supplierTerms },
      generalAndRegional: {
        timezone: 'Asia/Dhaka',
        weekStartDay,
        digitLanguage,
        dateFormat,
        currencySymbol,
      },
      publicTrackingPortal: {
        publicAppUrl,
        trackingAutoExpiryEnabled,
        trackingAutoExpiryDays,
        defaultShowCourierTracking,
        showDeliveryAddressOnTracking,
        showMaskedPhoneOnTracking,
        trackingShareTemplates: { en: trackingTemplateEn, bn: trackingTemplateBn },
      },
      exportedAt: new Date().toISOString(),
    };

    const blob = new Blob([JSON.stringify(configData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `SAT_Company_Settings_Backup_${getDhakaIsoDate()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const previewBrand = useMemo(
    () =>
      sellingBrands.find((b) => b.shortCode === previewBrandCode) ||
      activeSellingBrands[0] ||
      sellingBrands[0],
    [sellingBrands, activeSellingBrands, previewBrandCode]
  );

  const navIconMap: Record<CompanySettingsTabId, typeof Building2> = {
    main: Building2,
    subbrands: Tag,
    invoice: Receipt,
    inventory: Sliders,
    tracking: Link2,
    preview: Eye,
    backup: Download,
    general: Globe,
    system: Cpu,
  };

  return (
    <div className="w-full space-y-4 max-w-full">
      {/* Top Header Section */}
      <div className="cs-glass-panel rounded-2xl p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className="text-[10px] font-mono font-bold uppercase tracking-widest px-2 py-0.5 rounded-md border whitespace-nowrap"
              style={{
                backgroundColor: 'var(--color-surface-card-hover)',
                borderColor: 'var(--color-border-primary)',
                color: 'var(--color-gold-accent)',
              }}
            >
              Global Platform Configuration
            </span>
            <span
              className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md border whitespace-nowrap tabular-nums"
              style={{
                backgroundColor: 'var(--color-surface-card)',
                borderColor: 'var(--color-border-subtle)',
                color: 'var(--color-text-secondary)',
              }}
            >
              Parent + {activeSellingBrands.length} Selling Brand{activeSellingBrands.length === 1 ? '' : 's'}
            </span>
          </div>
          <h1
            className="text-lg sm:text-xl font-black tracking-tight mt-1.5"
            style={{ color: 'var(--color-text-primary)' }}
          >
            Parent Company, Selling Sub-Brands &amp; Invoice Settings
          </h1>
          <p className="cs-help mt-1">
            Manage parent importer identity ({PARENT_COMPANY_NAME}), dynamic selling sub-brands, invoice prefixes, and tracking portals.
          </p>
        </div>

        {/* Action Export Button */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportConfig}
            className="cs-btn-secondary"
            title="Download settings backup file"
          >
            <Download size={14} />
            <span>Export Config</span>
          </button>
        </div>
      </div>

      {/* Auth Status Notification Banner */}
      <div
        className="px-3.5 py-2.5 rounded-xl border flex items-center justify-between text-xs"
        style={
          isSuperAdmin
            ? {
                backgroundColor: 'var(--color-success-bg)',
                borderColor: 'var(--color-success-border)',
                color: 'var(--color-success-text)',
              }
            : {
                backgroundColor: 'var(--color-info-bg)',
                borderColor: 'var(--color-info-border)',
                color: 'var(--color-info-text)',
              }
        }
      >
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck size={15} className="shrink-0" />
          <span className="font-semibold">
            {isSuperAdmin
              ? 'Super Admin Authorized: You can configure parent company metadata, create or edit selling sub-brands, and manage system settings.'
              : 'Read-Only Mode: Contact Super Admin to modify platform or sub-brand settings.'}
          </span>
        </div>
      </div>

      {/* Notifications */}
      {errorMsg && (
        <div
          className="px-3.5 py-2.5 rounded-xl border text-xs flex items-center gap-2"
          style={{
            backgroundColor: 'var(--color-danger-bg)',
            borderColor: 'var(--color-danger-border)',
            color: 'var(--color-danger-text)',
          }}
        >
          <AlertCircle size={15} className="shrink-0" />
          <span className="font-semibold flex-1">{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg('')} className="opacity-75 hover:opacity-100 cursor-pointer">
            <X size={14} />
          </button>
        </div>
      )}
      {successMsg && (
        <div
          className="px-3.5 py-2.5 rounded-xl border text-xs flex items-center gap-2 cs-module-enter"
          style={{
            backgroundColor: 'var(--color-success-bg)',
            borderColor: 'var(--color-success-border)',
            color: 'var(--color-success-text)',
          }}
        >
          <CheckCircle2 size={15} className="shrink-0 cs-check-pop" />
          <span className="font-semibold flex-1">{successMsg}</span>
          <button type="button" onClick={() => setSuccessMsg('')} className="opacity-75 hover:opacity-100 cursor-pointer">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Mobile Sticky Horizontally Scrollable Chip Bar */}
      <div className="lg:hidden sticky top-2 z-20 cs-glass-panel rounded-2xl p-1.5">
        <div className="cs-chip-scroll flex items-center gap-1.5">
          {COMPANY_SETTINGS_NAV_ITEMS.map((item) => {
            const Icon = navIconMap[item.id];
            const active = activeTab === item.id;
            const isTabDirty = dirtyTabs.has(item.id);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleRequestTabSwitch(item.id)}
                className="inline-flex items-center gap-1.5 px-3 min-h-[34px] rounded-xl text-[11px] font-bold shrink-0 whitespace-nowrap cursor-pointer border transition-colors"
                style={
                  active
                    ? {
                        backgroundColor: 'var(--color-gold-accent)',
                        color: 'var(--color-gold-text-on-accent)',
                        borderColor: 'var(--color-gold-accent)',
                      }
                    : {
                        backgroundColor: 'var(--color-surface-card)',
                        color: 'var(--color-text-secondary)',
                        borderColor: 'var(--color-border-subtle)',
                      }
                }
              >
                <Icon size={13} className="shrink-0" />
                <span className="font-mono text-[10px] opacity-80 tabular-nums">{item.num}</span>
                <span>{item.label}</span>
                {isTabDirty && (
                  <span
                    aria-label="Unsaved changes"
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: active
                        ? 'var(--color-gold-text-on-accent)'
                        : 'var(--color-warning-text)',
                    }}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Desktop Left-Nav Settings Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Desktop Glass Left Navigation Panel with Sliding Active Highlight */}
        <aside className="hidden lg:block lg:col-span-3 cs-glass-panel rounded-2xl p-3 lg:sticky lg:top-4">
          <div
            className="px-2.5 pb-2.5 mb-2 border-b"
            style={{ borderColor: 'var(--color-border-subtle)' }}
          >
            <span
              className="text-[10px] font-mono font-bold uppercase tracking-widest block"
              style={{ color: 'var(--color-gold-accent)' }}
            >
              SETTINGS NAV
            </span>
            <h3 className="text-xs font-black mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
              Configuration Modules
            </h3>
          </div>

          <div className="cs-nav-rail space-y-1">
            <div
              aria-hidden="true"
              className="cs-nav-indicator"
              style={{
                left: 0,
                right: 0,
                transform: `translate3d(0, ${activeNavIndex * 42}px, 0)`,
              }}
            />

            {COMPANY_SETTINGS_NAV_ITEMS.map((item) => {
              const Icon = navIconMap[item.id];
              const active = activeTab === item.id;
              const isTabDirty = dirtyTabs.has(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleRequestTabSwitch(item.id)}
                  className="relative z-10 w-full h-[38px] flex items-center justify-between px-2.5 rounded-[0.65rem] text-xs font-bold cursor-pointer transition-colors"
                  style={{
                    color: active
                      ? 'var(--color-gold-text-on-accent)'
                      : 'var(--color-text-secondary)',
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Icon size={14} className="shrink-0 opacity-90" />
                    <span className="truncate">{item.label}</span>
                    {isTabDirty && (
                      <span
                        title="Unsaved changes in this module"
                        aria-label="Unsaved changes"
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{
                          backgroundColor: active
                            ? 'var(--color-gold-text-on-accent)'
                            : 'var(--color-warning-text)',
                        }}
                      />
                    )}
                  </div>
                  <span className="text-[10px] font-mono opacity-75 shrink-0 tabular-nums">
                    {item.num}
                  </span>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Right Active Module Form Container */}
        <div className="lg:col-span-9 space-y-4 min-w-0">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSaveAll();
            }}
          >
            {/* ========================================================================= */}
            {/* PART 1: PARENT COMPANY PROFILE */}
            {/* ========================================================================= */}
            {activeTab === 'main' && (
              <div className="space-y-4 cs-module-enter">
                <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
                  <div className="cs-module-header flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-3 min-w-0">
                      <div
                        className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border"
                        style={{
                          backgroundColor: 'var(--color-surface-card-hover)',
                          borderColor: 'var(--color-border-subtle)',
                          color: 'var(--color-gold-accent)',
                        }}
                      >
                        <Building2 size={17} />
                      </div>
                      <div className="min-w-0">
                        <span
                          className="text-[10px] font-mono font-bold uppercase tracking-widest block"
                          style={{ color: 'var(--color-gold-accent)' }}
                        >
                          SECTION 1 • PARENT / IMPORTER ENTITY
                        </span>
                        <h3 className="text-sm font-black mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
                          Parent / Importer Company Profile ({PARENT_COMPANY_NAME})
                        </h3>
                        <p className="cs-help mt-0.5">
                          Sky Automation Tech operates strictly as the parent importer and shared operations HQ.
                        </p>
                      </div>
                    </div>
                    <span
                      className="text-[10px] font-mono font-bold px-2.5 py-1 rounded-md border whitespace-nowrap shrink-0"
                      style={{
                        backgroundColor: 'var(--color-surface-card-hover)',
                        borderColor: 'var(--color-border-primary)',
                        color: 'var(--color-text-secondary)',
                      }}
                    >
                      Non-Selling Parent (isParent = true)
                    </span>
                  </div>

                  {/* Structural Rule Callout */}
                  <div
                    className="p-3.5 rounded-xl border flex items-start gap-2.5 text-xs"
                    style={{
                      backgroundColor: 'var(--color-warning-bg)',
                      borderColor: 'var(--color-warning-border)',
                      color: 'var(--color-warning-text)',
                    }}
                  >
                    <Info size={15} className="shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="font-bold">Parent Company Separation Rule Active</p>
                      <p className="text-[11px] leading-relaxed opacity-95">
                        <strong>Sky Automation Tech (SAT)</strong> does not sell directly to customers, hold customer accounts, or issue customer invoices. All sales, invoices, pre-orders, warranty claims, and loyalty records belong to an active selling sub-brand ({activeSellingBrands.map((b) => b.name).join(', ') || 'GadgetZu, RTX Gadget'}).
                      </p>
                    </div>
                  </div>

                  {/* Core Identity Fields */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div>
                      <label className="cs-label" htmlFor="cs-hq-name">
                        Parent Company Legal Name *
                      </label>
                      <input
                        id="cs-hq-name"
                        type="text"
                        disabled={!isSuperAdmin}
                        value={companyName}
                        onChange={(e) => setCompanyName(e.target.value)}
                        placeholder="e.g. Sky Automation Tech"
                        className="cs-input font-bold"
                        required
                      />
                    </div>

                    <div>
                      <label className="cs-label" htmlFor="cs-hq-tagline">
                        Corporate Tagline / Slogan
                      </label>
                      <input
                        id="cs-hq-tagline"
                        type="text"
                        disabled={!isSuperAdmin}
                        value={tagline}
                        onChange={(e) => setTagline(e.target.value)}
                        placeholder="e.g. Smart solutions, better future"
                        className="cs-input"
                      />
                    </div>
                  </div>

                  {/* HQ Contact Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                    <div>
                      <label className="cs-label flex items-center gap-1" htmlFor="cs-hq-address">
                        <MapPin size={11} /> Headquarter Address
                      </label>
                      <input
                        id="cs-hq-address"
                        type="text"
                        disabled={!isSuperAdmin}
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        className="cs-input"
                      />
                    </div>

                    <div>
                      <label className="cs-label flex items-center gap-1" htmlFor="cs-hq-phone">
                        <Phone size={11} /> HQ Hotline Phone
                      </label>
                      <input
                        id="cs-hq-phone"
                        type="text"
                        disabled={!isSuperAdmin}
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        className="cs-input font-mono font-bold"
                      />
                    </div>

                    <div>
                      <label className="cs-label flex items-center gap-1" htmlFor="cs-hq-email">
                        <Mail size={11} /> Official HQ Email
                      </label>
                      <input
                        id="cs-hq-email"
                        type="email"
                        disabled={!isSuperAdmin}
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="cs-input"
                      />
                    </div>
                  </div>
                </div>

                {/* Grouped Card: Credit Line & Logo */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Parent Credit Line Configuration */}
                  <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h4 className="text-xs font-extrabold uppercase tracking-wider" style={{ color: 'var(--color-text-primary)' }}>
                          Sub-Brand Credit Line
                        </h4>
                        <p className="cs-help mt-0.5">
                          Optional subtitle shown on selling sub-brand invoices, receipts, and tracking portal.
                        </p>
                      </div>
                      <label className="inline-flex items-center cursor-pointer shrink-0">
                        <input
                          type="checkbox"
                          className="sr-only cs-toggle-input"
                          disabled={!isSuperAdmin}
                          checked={showParentCreditLine}
                          onChange={(e) => setShowParentCreditLine(e.target.checked)}
                          aria-label="Display on Receipts & Tracking"
                        />
                        <span className="cs-toggle-track">
                          <span className="cs-toggle-thumb" />
                        </span>
                      </label>
                    </div>
                    <input
                      type="text"
                      disabled={!isSuperAdmin || !showParentCreditLine}
                      value={parentCreditLine}
                      onChange={(e) => setParentCreditLine(e.target.value)}
                      placeholder={DEFAULT_PARENT_CREDIT_LINE}
                      className="cs-input font-semibold"
                    />
                    <span className="cs-help">
                      {showParentCreditLine ? 'Visible on receipts & tracking.' : 'Hidden on receipts & tracking.'}
                    </span>
                  </div>

                  {/* Main HQ Logo Card */}
                  <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-3">
                    <h4 className="text-xs font-extrabold uppercase tracking-wider" style={{ color: 'var(--color-text-primary)' }}>
                      Parent Company Logo
                    </h4>
                    <div className="cs-sub-surface rounded-xl p-3 flex items-center gap-3.5">
                      <div
                        className="w-16 h-16 rounded-xl p-1.5 flex items-center justify-center shrink-0 border"
                        style={{
                          backgroundColor: 'var(--color-surface-card)',
                          borderColor: 'var(--color-border-primary)',
                        }}
                      >
                        <img
                          src={logoPreview || imgUrl(logoUrl || '/sat_logo.jpg', 'thumb')}
                          alt="Logo Preview"
                          className="w-full h-full object-contain rounded"
                          onError={(e) => {
                            e.currentTarget.onerror = null;
                            e.currentTarget.src = '/sat_logo.jpg';
                          }}
                        />
                      </div>

                      <div className="flex-1 min-w-0 space-y-1.5 text-xs">
                        <div className="flex items-center gap-2 flex-wrap">
                          {isSuperAdmin && (
                            <label className="cs-btn-primary text-[11px] min-h-[32px] px-3 cursor-pointer">
                              <Upload size={12} />
                              <span>Upload</span>
                              <input
                                type="file"
                                accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"
                                onChange={handleMainLogoUpload}
                                className="hidden"
                              />
                            </label>
                          )}
                          {logoUrl && (
                            <button
                              type="button"
                              onClick={() => {
                                cleanupMainLogoUpload(true);
                                setLogoFile(null);
                                setLogoPreview('');
                                setLogoStatus('idle');
                                setLogoProgress(0);
                                setLogoError(undefined);
                                setLogoUrl('/sat_logo.jpg');
                              }}
                              className="text-[11px] font-semibold px-2 py-1 cursor-pointer hover:underline"
                              style={{ color: 'var(--color-text-muted)' }}
                            >
                              Reset Default
                            </button>
                          )}
                        </div>
                        {(logoStatus === 'preparing' || logoStatus === 'uploading') && (
                          <div className="space-y-1">
                            <div
                              className="flex items-center gap-1.5 text-[11px] font-semibold"
                              style={{ color: 'var(--color-warning-text)' }}
                            >
                              <Loader2 size={11} className="animate-spin" />
                              <span>{logoStatus === 'preparing' ? 'Compressing...' : `Uploading ${logoProgress}%`}</span>
                            </div>
                            <div className="cs-progress-track">
                              <div className="cs-progress-bar" />
                            </div>
                          </div>
                        )}
                        {logoStatus === 'done' && logoBytes && (
                          <span
                            className="inline-flex items-center gap-1 text-[11px] font-semibold"
                            style={{ color: 'var(--color-success-text)' }}
                          >
                            <CheckCircle2 size={12} /> Ready ({formatBytesCompact(logoBytes)})
                          </span>
                        )}
                        {logoStatus === 'failed' && (
                          <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--color-danger-text)' }}>
                            <span className="truncate">{logoError}</span>
                            {logoFile && (
                              <button
                                type="button"
                                onClick={() => void startMainLogoUpload(logoFile)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded font-bold cursor-pointer border"
                                style={{
                                  backgroundColor: 'var(--color-warning-bg)',
                                  borderColor: 'var(--color-warning-border)',
                                  color: 'var(--color-warning-text)',
                                }}
                              >
                                <RotateCcw size={10} /> Retry
                              </button>
                            )}
                          </div>
                        )}
                        <p className="cs-help">Used in ERP sidebar, login screen, and HQ header.</p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ========================================================================= */}
            {/* PART 2: DYNAMIC SELLING SUB-BRANDS REGISTRY */}
            {/* ========================================================================= */}
            {activeTab === 'subbrands' && (
              <div className="space-y-4 cs-module-enter">
                <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
                  <div className="cs-module-header flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div
                        className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border"
                        style={{
                          backgroundColor: 'var(--color-surface-card-hover)',
                          borderColor: 'var(--color-border-subtle)',
                          color: 'var(--color-gold-accent)',
                        }}
                      >
                        <Tag size={17} />
                      </div>
                      <div className="min-w-0">
                        <span
                          className="text-[10px] font-mono font-bold uppercase tracking-widest block"
                          style={{ color: 'var(--color-gold-accent)' }}
                        >
                          SECTION 2 • SELLING BRANDS REGISTRY
                        </span>
                        <h3 className="text-sm font-black mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
                          Selling Sub-Brands Management
                        </h3>
                        <p className="cs-help mt-0.5">
                          Add unlimited selling sub-brands without code changes across products, orders, invoices, pre-orders, and permissions.
                        </p>
                      </div>
                    </div>

                    {isSuperAdmin && (
                      <button
                        type="button"
                        onClick={openCreateBrandModal}
                        className="cs-btn-primary shrink-0"
                      >
                        <Plus size={14} />
                        <span>Add Sub-Brand</span>
                      </button>
                    )}
                  </div>

                  {/* Sub-Brand Cards Grid */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    {sellingBrands.map((brand) => {
                      const currentCount = countersByBrand[brand.shortCode];
                      const nextInvoicePreview =
                        countersLoaded && currentCount !== undefined
                          ? `${brand.invoicePrefix}-${String(currentCount + 1).padStart(4, '0')}`
                          : `${brand.invoicePrefix}-••••`;
                      const isOnlyActive =
                        brand.active !== false && activeSellingBrands.length <= 1;
                      const canDelete = !isOnlyActive && isSuperAdmin;
                      const isActive = brand.active !== false;

                      return (
                        <div
                          key={brand.shortCode}
                          className={`cs-sub-surface cs-glass-card-hover rounded-2xl p-4 space-y-3 ${
                            isActive ? '' : 'opacity-75'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-center gap-3 min-w-0">
                              <div
                                className="w-11 h-11 rounded-xl p-1 border flex items-center justify-center shrink-0"
                                style={{
                                  backgroundColor: 'var(--color-surface-card)',
                                  borderColor: brand.accentColor,
                                }}
                              >
                                {brand.logoUrl ? (
                                  <img
                                    src={imgUrl(brand.logoUrl, 'thumb')}
                                    alt={brand.name}
                                    loading="lazy"
                                    className="w-full h-full object-contain rounded-lg"
                                  />
                                ) : (
                                  <span
                                    className="font-black text-xs"
                                    style={{ color: brand.accentColor }}
                                  >
                                    {brand.shortCode.slice(0, 3)}
                                  </span>
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <h4 className="font-black text-sm truncate" style={{ color: 'var(--color-text-primary)' }}>
                                    {brand.name}
                                  </h4>
                                  <span
                                    className="px-1.5 py-0.5 text-[10px] font-mono font-bold rounded border whitespace-nowrap"
                                    style={{
                                      backgroundColor: `${brand.accentColor}1A`,
                                      color: brand.accentColor,
                                      borderColor: `${brand.accentColor}55`,
                                    }}
                                  >
                                    {brand.shortCode}
                                  </span>
                                  <span
                                    className="px-1.5 py-0.5 text-[10px] font-bold rounded border whitespace-nowrap"
                                    style={
                                      isActive
                                        ? {
                                            backgroundColor: 'var(--color-success-bg)',
                                            borderColor: 'var(--color-success-border)',
                                            color: 'var(--color-success-text)',
                                          }
                                        : {
                                            backgroundColor: 'var(--color-surface-muted)',
                                            borderColor: 'var(--color-border-primary)',
                                            color: 'var(--color-text-muted)',
                                          }
                                    }
                                  >
                                    {isActive ? 'Active' : 'Inactive'}
                                  </span>
                                </div>
                                <p className="cs-help truncate mt-0.5">
                                  {brand.tagline || 'Selling Sub-Brand'}
                                </p>
                              </div>
                            </div>

                            <span
                              className="w-4 h-4 rounded-full border shrink-0 mt-1"
                              style={{
                                backgroundColor: brand.accentColor,
                                borderColor: 'var(--color-border-primary)',
                              }}
                              title={`Accent: ${brand.accentColor}`}
                            />
                          </div>

                          <div
                            className="grid grid-cols-2 gap-2.5 text-[11px] rounded-xl p-2.5 border"
                            style={{
                              backgroundColor: 'var(--color-surface-card)',
                              borderColor: 'var(--color-border-subtle)',
                            }}
                          >
                            <div>
                              <span className="text-[10px] block" style={{ color: 'var(--color-text-muted)' }}>Invoice Prefix</span>
                              <span className="font-mono font-bold" style={{ color: 'var(--color-text-primary)' }}>
                                {brand.invoicePrefix}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] block" style={{ color: 'var(--color-text-muted)' }}>Next Invoice #</span>
                              <span className="font-mono font-bold tabular-nums" style={{ color: 'var(--color-text-primary)' }}>
                                {nextInvoicePreview}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] block" style={{ color: 'var(--color-text-muted)' }}>SKU Prefix</span>
                              <span className="font-mono font-semibold" style={{ color: 'var(--color-text-secondary)' }}>
                                {brand.skuPrefix || brand.shortCode}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] block" style={{ color: 'var(--color-text-muted)' }}>Phone / Support</span>
                              <span className="font-mono font-semibold truncate block" style={{ color: 'var(--color-text-secondary)' }}>
                                {brand.phone || '—'}
                              </span>
                            </div>
                          </div>

                          {isSuperAdmin && (
                            <div className="flex items-center justify-between gap-2 pt-0.5">
                              <span className="text-[10px] font-mono" style={{ color: 'var(--color-text-muted)' }}>
                                Links checked on delete
                              </span>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openEditBrandModal(brand)}
                                  className="cs-btn-secondary min-h-[30px] px-2.5 text-[11px]"
                                >
                                  <Edit3 size={12} />
                                  <span>Edit</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isOnlyActive}
                                  onClick={() => handleToggleBrandStatus(brand)}
                                  title={
                                    isOnlyActive
                                      ? 'At least one active selling brand is required'
                                      : isActive
                                        ? 'Deactivate sub-brand'
                                        : 'Activate sub-brand'
                                  }
                                  className="cs-btn-secondary min-h-[30px] px-2.5 text-[11px]"
                                >
                                  <Power size={12} />
                                  <span>{isActive ? 'Disable' : 'Enable'}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={!canDelete}
                                  onClick={() => handleDeleteBrand(brand)}
                                  title={
                                    isOnlyActive
                                      ? 'Cannot delete last active selling brand'
                                      : 'Delete unused sub-brand (checks linked records on click)'
                                  }
                                  className="cs-btn-danger min-h-[30px] px-2"
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Legacy SAT Migration & Data Hygiene Panel */}
                {isSuperAdmin && (
                  <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-3.5">
                    <div>
                      <span
                        className="text-[10px] font-mono font-bold uppercase tracking-widest block"
                        style={{ color: 'var(--color-gold-accent)' }}
                      >
                        LEGACY DATA TOOLS (ONE-TIME &amp; CLEANUP)
                      </span>
                      <h4 className="text-sm font-black mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
                        SAT Access Cleanup &amp; Historical Record Tag Reassignment
                      </h4>
                      <p className="cs-help mt-0.5">
                        Existing invoice numbers, pre-order numbers, SKUs, barcodes, and historical counters are never overwritten.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      <div className="cs-sub-surface rounded-xl p-3.5 space-y-2.5">
                        <div className="flex items-center gap-2 text-xs font-bold" style={{ color: 'var(--color-text-primary)' }}>
                          <Users size={15} style={{ color: 'var(--color-gold-accent)' }} />
                          <span>Clean &ldquo;SAT&rdquo; from User Permissions</span>
                        </div>
                        <p className="cs-help leading-relaxed">
                          Removes legacy <span className="font-mono font-bold">SAT</span> from <span className="font-mono">users.subBrandAccess</span> and ensures admins &amp; migrated staff have active selling sub-brands.
                        </p>
                        <button
                          type="button"
                          onClick={handleRunUserSatCleanup}
                          disabled={runningUserMigration}
                          className="cs-btn-primary"
                        >
                          <RefreshCw size={13} className={runningUserMigration ? 'animate-spin' : ''} />
                          <span>{runningUserMigration ? 'Cleaning Users...' : 'Clean SAT from User Access'}</span>
                        </button>
                        {userMigrationSummary && (
                          <p
                            className="text-[11px] font-semibold rounded-lg p-2 border"
                            style={{
                              backgroundColor: 'var(--color-success-bg)',
                              borderColor: 'var(--color-success-border)',
                              color: 'var(--color-success-text)',
                            }}
                          >
                            {userMigrationSummary}
                          </p>
                        )}
                      </div>

                      <div className="cs-sub-surface rounded-xl p-3.5 space-y-2.5">
                        <div className="flex items-center gap-2 text-xs font-bold" style={{ color: 'var(--color-text-primary)' }}>
                          <ArrowRight size={15} style={{ color: 'var(--color-info-text)' }} />
                          <span>Reassign Legacy SAT / Unassigned Records</span>
                        </div>
                        <p className="cs-help leading-relaxed">
                          Inspect historical products, orders, invoices, or pre-orders still tagged <span className="font-mono font-bold">SAT</span> or unassigned, and optionally re-tag them to GadgetZu, RTX Gadget, or another selling brand.
                        </p>
                        <button
                          type="button"
                          onClick={handleOpenReassignModal}
                          className="cs-btn-secondary"
                        >
                          <Tag size={13} />
                          <span>Review &amp; Reassign Legacy Records</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ========================================================================= */}
            {/* PART 3: INVOICE & PAYMENT SETUP */}
            {/* ========================================================================= */}
            {activeTab === 'invoice' && (
              <div className="space-y-4 cs-module-enter">
                <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
                  <div className="cs-module-header flex items-start gap-3">
                    <div
                      className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border"
                      style={{
                        backgroundColor: 'var(--color-surface-card-hover)',
                        borderColor: 'var(--color-border-subtle)',
                        color: 'var(--color-gold-accent)',
                      }}
                    >
                      <Receipt size={17} />
                    </div>
                    <div className="min-w-0">
                      <span
                        className="text-[10px] font-mono font-bold uppercase tracking-widest block"
                        style={{ color: 'var(--color-gold-accent)' }}
                      >
                        SECTION 3
                      </span>
                      <h3 className="text-sm font-black mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
                        Invoice Prefixes &amp; Payment Instructions
                      </h3>
                      <p className="cs-help mt-0.5">
                        Configure serial number prefixes per selling sub-brand, receiving accounts, and master invoice terms.
                      </p>
                    </div>
                  </div>

                  {/* Clean Selling Brand Serial Prefix Cards */}
                  <div className="space-y-2.5">
                    <h4 className="cs-label flex items-center gap-1.5 mb-0">
                      <Hash size={12} style={{ color: 'var(--color-gold-accent)' }} />
                      Selling Sub-Brand Serial Prefixes
                    </h4>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {sellingBrands.map((sb) => {
                        const currentCount = countersByBrand[sb.shortCode] ?? 0;
                        const currentPrefix =
                          brandPrefixes[sb.shortCode] ?? sb.invoicePrefix ?? `${sb.shortCode}-INV`;
                        const isInvalidSatPrefix = currentPrefix.trim().toUpperCase().startsWith('SAT-');
                        return (
                          <div
                            key={sb.shortCode}
                            className="cs-sub-surface rounded-xl p-3.5 space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <label className="text-xs font-bold truncate" style={{ color: 'var(--color-text-primary)' }}>
                                {sb.name} ({sb.shortCode})
                              </label>
                              <span
                                className="w-2.5 h-2.5 rounded-full shrink-0 border"
                                style={{
                                  backgroundColor: sb.accentColor,
                                  borderColor: 'var(--color-border-primary)',
                                }}
                              />
                            </div>
                            <input
                              type="text"
                              disabled={!isSuperAdmin}
                              value={currentPrefix}
                              onChange={(e) =>
                                setBrandPrefixes((prev) => ({
                                  ...prev,
                                  [sb.shortCode]: e.target.value,
                                }))
                              }
                              placeholder={`${sb.shortCode}-INV`}
                              className="cs-input font-mono font-bold"
                              style={{
                                borderColor: isInvalidSatPrefix ? 'var(--color-danger-border)' : undefined,
                              }}
                            />
                            {isInvalidSatPrefix ? (
                              <span className="block text-[10px] font-semibold" style={{ color: 'var(--color-danger-text)' }}>
                                Cannot start with SAT- (reserved for retired HQ).
                              </span>
                            ) : (
                              <div className="text-[10px] font-mono tabular-nums" style={{ color: 'var(--color-text-muted)' }}>
                                Next: {currentPrefix}-{String(currentCount + 1).padStart(4, '0')}
                              </div>
                            )}
                          </div>
                        );
                      })}

                      {/* Retired SAT Historical Counter Reference */}
                      <div
                        className="rounded-xl p-3.5 space-y-2 border border-dashed opacity-85"
                        style={{
                          backgroundColor: 'var(--color-surface-card-hover)',
                          borderColor: 'var(--color-border-primary)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-xs font-bold truncate" style={{ color: 'var(--color-text-muted)' }}>
                            {PARENT_COMPANY_NAME} (SAT)
                          </label>
                          <span
                            className="text-[9px] font-mono font-bold uppercase px-1.5 py-0.5 rounded border whitespace-nowrap"
                            style={{
                              backgroundColor: 'var(--color-surface-muted)',
                              borderColor: 'var(--color-border-primary)',
                              color: 'var(--color-text-muted)',
                            }}
                          >
                            Retired
                          </span>
                        </div>
                        <input
                          type="text"
                          disabled
                          value="SAT-INV (Parent HQ — No Invoices)"
                          className="cs-input font-mono"
                        />
                        <div className="text-[10px] font-mono tabular-nums" style={{ color: 'var(--color-text-muted)' }}>
                          Historical count preserved: {satCounterReadOnly}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Payment Methods & Default Terms */}
                <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
                  <div className="space-y-3">
                    <h4 className="cs-label flex items-center gap-1.5 mb-0">
                      <CreditCard size={12} style={{ color: 'var(--color-gold-accent)' }} />
                      Customer Payment Receiving Channels (Printed on Invoices)
                    </h4>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                      <div>
                        <label className="cs-label flex items-center gap-1" htmlFor="cs-pay-bkash">
                          <Smartphone size={11} /> bKash / Nagad Number
                        </label>
                        <input
                          id="cs-pay-bkash"
                          type="text"
                          disabled={!isSuperAdmin}
                          value={bkashNagad}
                          onChange={(e) => setBkashNagad(e.target.value)}
                          placeholder="01577351518"
                          className="cs-input font-mono font-bold"
                        />
                      </div>

                      <div>
                        <label className="cs-label flex items-center gap-1" htmlFor="cs-pay-bank">
                          <Building2 size={11} /> Bank Account Info
                        </label>
                        <input
                          id="cs-pay-bank"
                          type="text"
                          disabled={!isSuperAdmin}
                          value={bankInfo}
                          onChange={(e) => setBankInfo(e.target.value)}
                          placeholder="DBBL - 105.***.***.18"
                          className="cs-input font-bold"
                        />
                      </div>

                      <div>
                        <label className="cs-label flex items-center gap-1" htmlFor="cs-pay-wa">
                          <MessageSquare size={11} /> WhatsApp Slip Submission
                        </label>
                        <input
                          id="cs-pay-wa"
                          type="text"
                          disabled={!isSuperAdmin}
                          value={whatsappContact}
                          onChange={(e) => setWhatsappContact(e.target.value)}
                          placeholder="01577351518"
                          className="cs-input font-mono font-bold"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="pt-3 border-t" style={{ borderColor: 'var(--color-border-subtle)' }}>
                    <label className="cs-label flex items-center gap-1" htmlFor="cs-inv-terms">
                      <FileText size={11} /> Default Master Invoice Policy / Terms &amp; Conditions
                    </label>
                    <textarea
                      id="cs-inv-terms"
                      rows={3}
                      disabled={!isSuperAdmin}
                      value={invoiceTerms}
                      onChange={(e) => setInvoiceTerms(e.target.value)}
                      className="cs-input font-mono"
                      placeholder="Goods once sold are non-refundable. Please verify items at delivery."
                    />
                  </div>
                </div>
              </div>
            )}

            {/* ========================================================================= */}
            {/* PART 4: INVENTORY & AGING THRESHOLDS */}
            {/* ========================================================================= */}
            {activeTab === 'inventory' && (
              <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4 cs-module-enter">
                <div className="cs-module-header flex items-start gap-3">
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border"
                    style={{
                      backgroundColor: 'var(--color-surface-card-hover)',
                      borderColor: 'var(--color-border-subtle)',
                      color: 'var(--color-gold-accent)',
                    }}
                  >
                    <Sliders size={17} />
                  </div>
                  <div className="min-w-0">
                    <span
                      className="text-[10px] font-mono font-bold uppercase tracking-widest block"
                      style={{ color: 'var(--color-gold-accent)' }}
                    >
                      SECTION 4
                    </span>
                    <h3 className="text-sm font-black mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
                      Inventory Reorder Levels &amp; Due Payment Aging
                    </h3>
                    <p className="cs-help mt-0.5">
                      Set automated low stock triggers, credit aging buckets, and standard vendor terms.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                  <div className="cs-sub-surface rounded-xl p-3.5 space-y-2">
                    <label className="cs-label mb-0" htmlFor="cs-low-stock">
                      Low Stock Alert Level (Qty)
                    </label>
                    <input
                      id="cs-low-stock"
                      type="number"
                      disabled={!isSuperAdmin}
                      value={lowStockThreshold}
                      onChange={(e) => setLowStockThreshold(Number(e.target.value))}
                      min={1}
                      className="cs-input font-mono font-bold tabular-nums"
                    />
                    <span className="cs-help">Products at or below this trigger alerts.</span>
                  </div>

                  <div className="cs-sub-surface rounded-xl p-3.5 space-y-2">
                    <label className="cs-label mb-0" htmlFor="cs-aging-1">
                      Aging Warning Bucket 1
                    </label>
                    <input
                      id="cs-aging-1"
                      type="number"
                      disabled={!isSuperAdmin}
                      value={agingBucket1}
                      onChange={(e) => setAgingBucket1(Number(e.target.value))}
                      min={1}
                      className="cs-input font-mono font-bold tabular-nums"
                      style={{ color: 'var(--color-warning-text)' }}
                    />
                    <span className="cs-help">Days overdue for moderate warning.</span>
                  </div>

                  <div className="cs-sub-surface rounded-xl p-3.5 space-y-2">
                    <label className="cs-label mb-0" htmlFor="cs-aging-2">
                      Aging Critical Bucket 2
                    </label>
                    <input
                      id="cs-aging-2"
                      type="number"
                      disabled={!isSuperAdmin}
                      value={agingBucket2}
                      onChange={(e) => setAgingBucket2(Number(e.target.value))}
                      min={1}
                      className="cs-input font-mono font-bold tabular-nums"
                      style={{ color: 'var(--color-danger-text)' }}
                    />
                    <span className="cs-help">Days overdue for critical warning.</span>
                  </div>
                </div>

                <div className="pt-2 border-t" style={{ borderColor: 'var(--color-border-subtle)' }}>
                  <label className="cs-label" htmlFor="cs-supplier-terms">
                    Default Supplier Payment Terms Note
                  </label>
                  <textarea
                    id="cs-supplier-terms"
                    rows={2}
                    disabled={!isSuperAdmin}
                    value={supplierTerms}
                    onChange={(e) => setSupplierTerms(e.target.value)}
                    placeholder="Standard payment terms: Net 15 days."
                    className="cs-input"
                  />
                </div>
              </div>
            )}

            {/* ========================================================================= */}
            {/* SECTION 5: CUSTOMER PUBLIC TRACKING PORTAL SETTINGS */}
            {/* ========================================================================= */}
            {activeTab === 'tracking' && (
              <div className="space-y-4 cs-module-enter">
                <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
                  <div className="cs-module-header flex items-start gap-3">
                    <div
                      className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border"
                      style={{
                        backgroundColor: 'var(--color-surface-card-hover)',
                        borderColor: 'var(--color-border-subtle)',
                        color: 'var(--color-gold-accent)',
                      }}
                    >
                      <Link2 size={17} />
                    </div>
                    <div className="min-w-0">
                      <span
                        className="text-[10px] font-mono font-bold uppercase tracking-widest block"
                        style={{ color: 'var(--color-gold-accent)' }}
                      >
                        SECTION 5 • PUBLIC TRACKING PORTAL
                      </span>
                      <h3 className="text-sm font-black mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
                        Customer Public Tracking Portal Settings
                      </h3>
                      <p className="cs-help mt-0.5">
                        Configure your hosted domain URL, automatic link expiry rules, courier privacy default, and share templates.
                      </p>
                    </div>
                  </div>

                  {/* Public Base URL */}
                  <div className="cs-sub-surface rounded-xl p-3.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="cs-label mb-0" htmlFor="cs-public-url">
                        Public App Base URL (Vercel Hosted SPA) *
                      </label>
                      {publicAppUrl.trim() ? (
                        isValidHttpsUrl(publicAppUrl) ? (
                          <span
                            className="text-[10px] font-mono font-bold px-2 py-0.5 rounded border whitespace-nowrap"
                            style={{
                              backgroundColor: 'var(--color-success-bg)',
                              borderColor: 'var(--color-success-border)',
                              color: 'var(--color-success-text)',
                            }}
                          >
                            Valid HTTPS Base URL
                          </span>
                        ) : (
                          <span
                            className="text-[10px] font-mono font-bold px-2 py-0.5 rounded border whitespace-nowrap"
                            style={{
                              backgroundColor: 'var(--color-danger-bg)',
                              borderColor: 'var(--color-danger-border)',
                              color: 'var(--color-danger-text)',
                            }}
                          >
                            Must start with https://
                          </span>
                        )
                      ) : (
                        <span
                          className="text-[10px] font-mono font-bold px-2 py-0.5 rounded border whitespace-nowrap"
                          style={{
                            backgroundColor: 'var(--color-warning-bg)',
                            borderColor: 'var(--color-warning-border)',
                            color: 'var(--color-warning-text)',
                          }}
                        >
                          Unconfigured — Copy &amp; Share disabled
                        </span>
                      )}
                    </div>
                    <input
                      id="cs-public-url"
                      type="url"
                      disabled={!isSuperAdmin}
                      value={publicAppUrl}
                      onChange={(e) => setPublicAppUrl(e.target.value)}
                      placeholder="https://sat-erp.vercel.app"
                      className="cs-input font-mono"
                      style={{
                        borderColor:
                          publicAppUrl.trim() && !isValidHttpsUrl(publicAppUrl)
                            ? 'var(--color-danger-border)'
                            : undefined,
                      }}
                    />
                    {publicAppUrl.trim() && !isValidHttpsUrl(publicAppUrl) ? (
                      <p className="text-[11px] font-semibold" style={{ color: 'var(--color-danger-text)' }}>
                        Enter a valid https:// domain (for example https://sat-erp.vercel.app).
                      </p>
                    ) : (
                      <p className="cs-help">
                        Sample generated URL:{' '}
                        <span className="font-mono" style={{ color: 'var(--color-text-secondary)' }}>
                          {isValidHttpsUrl(publicAppUrl)
                            ? `${publicAppUrl.trim().replace(/\/+$/, '')}/track/<256-bit-token>`
                            : 'Enter a valid https:// URL above'}
                        </span>
                      </p>
                    )}
                  </div>
                </div>

                {/* Grouped Smooth Toggle Switches */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-3.5">
                    <h4 className="cs-label mb-0">Link Lifecycle</h4>

                    <div className="cs-sub-surface rounded-xl p-3.5 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <span className="block text-xs font-bold" style={{ color: 'var(--color-text-primary)' }}>
                          Auto-expire completed tracking links
                        </span>
                        <span className="cs-help mt-0.5">
                          Automatically disable &amp; strip public tracking snapshots N days after Delivered, Cancelled, or Refunded.
                        </span>
                      </div>
                      <label className="inline-flex items-center cursor-pointer shrink-0 mt-0.5">
                        <input
                          type="checkbox"
                          className="sr-only cs-toggle-input"
                          disabled={!isSuperAdmin}
                          checked={trackingAutoExpiryEnabled}
                          onChange={(e) => setTrackingAutoExpiryEnabled(e.target.checked)}
                          aria-label="Auto-expire completed tracking links"
                        />
                        <span className="cs-toggle-track">
                          <span className="cs-toggle-thumb" />
                        </span>
                      </label>
                    </div>

                    <div>
                      <label className="cs-label" htmlFor="cs-expiry-days">
                        Auto-Expiry Days After Completion
                      </label>
                      <input
                        id="cs-expiry-days"
                        type="number"
                        min={1}
                        max={365}
                        disabled={!isSuperAdmin || !trackingAutoExpiryEnabled}
                        value={trackingAutoExpiryDays}
                        onChange={(e) =>
                          setTrackingAutoExpiryDays(Math.max(1, Number(e.target.value) || 90))
                        }
                        className="cs-input max-w-[140px] font-mono font-bold tabular-nums"
                      />
                    </div>
                  </div>

                  <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-2.5">
                    <h4 className="cs-label mb-0">Customer Privacy Controls</h4>

                    <div className="cs-sub-surface rounded-xl p-3 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <span className="block text-xs font-bold" style={{ color: 'var(--color-text-primary)' }}>
                          Show courier tracking by default
                        </span>
                        <span className="cs-help mt-0.5">
                          When OFF (recommended), courier name, tracking #, and URL stay hidden until toggled per order.
                        </span>
                      </div>
                      <label className="inline-flex items-center cursor-pointer shrink-0 mt-0.5">
                        <input
                          type="checkbox"
                          className="sr-only cs-toggle-input"
                          disabled={!isSuperAdmin}
                          checked={defaultShowCourierTracking}
                          onChange={(e) => setDefaultShowCourierTracking(e.target.checked)}
                          aria-label="Show courier tracking to customers by default"
                        />
                        <span className="cs-toggle-track">
                          <span className="cs-toggle-thumb" />
                        </span>
                      </label>
                    </div>

                    <div className="cs-sub-surface rounded-xl p-3 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <span className="block text-xs font-bold" style={{ color: 'var(--color-text-primary)' }}>
                          Show delivery address on tracking page
                        </span>
                        <span className="cs-help mt-0.5">
                          Default ON. Shows only delivery address on the whitelisted card (resync after toggling).
                        </span>
                      </div>
                      <label className="inline-flex items-center cursor-pointer shrink-0 mt-0.5">
                        <input
                          type="checkbox"
                          className="sr-only cs-toggle-input"
                          disabled={!isSuperAdmin}
                          checked={showDeliveryAddressOnTracking}
                          onChange={(e) => setShowDeliveryAddressOnTracking(e.target.checked)}
                          aria-label="Show delivery address on the tracking page"
                        />
                        <span className="cs-toggle-track">
                          <span className="cs-toggle-thumb" />
                        </span>
                      </label>
                    </div>

                    <div className="cs-sub-surface rounded-xl p-3 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <span className="block text-xs font-bold" style={{ color: 'var(--color-text-primary)' }}>
                          Show masked phone
                        </span>
                        <span className="cs-help mt-0.5">
                          Default ON. Shows only first 3 &amp; last 3 digits (e.g. 018*****495). Full numbers never exposed.
                        </span>
                      </div>
                      <label className="inline-flex items-center cursor-pointer shrink-0 mt-0.5">
                        <input
                          type="checkbox"
                          className="sr-only cs-toggle-input"
                          disabled={!isSuperAdmin}
                          checked={showMaskedPhoneOnTracking}
                          onChange={(e) => setShowMaskedPhoneOnTracking(e.target.checked)}
                          aria-label="Show masked phone"
                        />
                        <span className="cs-toggle-track">
                          <span className="cs-toggle-thumb" />
                        </span>
                      </label>
                    </div>
                  </div>
                </div>

                {/* Admin Bulk Resync Action */}
                <div
                  className="rounded-2xl p-4 border flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  style={{
                    backgroundColor: 'var(--color-warning-bg)',
                    borderColor: 'var(--color-warning-border)',
                    color: 'var(--color-warning-text)',
                  }}
                >
                  <div className="min-w-0">
                    <h4 className="text-xs font-extrabold flex items-center gap-1.5">
                      <RefreshCw size={14} />
                      Re-sync Existing Public Tracking Links
                    </h4>
                    <p className="text-[11px] opacity-95 mt-0.5">
                      Applies updated privacy settings (address/masked phone), product images, and full customer names to all existing <span className="font-mono">publicTracking</span> snapshots. Save settings first if you changed options above.
                    </p>
                    {resyncTrackingResult && (
                      <p
                        className="text-[11px] font-bold mt-1.5 tabular-nums"
                        style={{ color: 'var(--color-success-text)' }}
                      >
                        Scanned {resyncTrackingResult.scanned} &middot; Synced {resyncTrackingResult.synced}
                        {resyncTrackingResult.skippedNoToken > 0
                          ? ` · No token ${resyncTrackingResult.skippedNoToken}`
                          : ''}
                        {resyncTrackingResult.failed > 0
                          ? ` · Failed ${resyncTrackingResult.failed}`
                          : ''}
                      </p>
                    )}
                  </div>

                  {isSuperAdmin && (
                    <button
                      type="button"
                      disabled={resyncingAllTracking}
                      onClick={handleResyncAllTrackingLinks}
                      className="cs-btn-primary shrink-0"
                    >
                      <RefreshCw size={13} className={resyncingAllTracking ? 'animate-spin' : ''} />
                      <span>{resyncingAllTracking ? 'Resyncing...' : 'Resync all tracking links'}</span>
                    </button>
                  )}
                </div>

                {/* WhatsApp / SMS Share Message Templates */}
                <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-3.5">
                  <div>
                    <h4 className="cs-label mb-0.5">Share Message Templates (English &amp; বাংলা)</h4>
                    <p className="cs-help">
                      Variables:{' '}
                      <span className="font-mono" style={{ color: 'var(--color-text-secondary)' }}>
                        {'{firstName}'}, {'{orderId}'}, {'{productName}'}, {'{brandName}'}, {'{status}'}, {'{trackingUrl}'}, {'{totalAmount}'}, {'{dueAmount}'}
                      </span>
                    </p>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-xs font-semibold" style={{ color: 'var(--color-text-secondary)' }} htmlFor="cs-tpl-en">
                          English Template
                        </label>
                        {isSuperAdmin && (
                          <button
                            type="button"
                            onClick={() => setTrackingTemplateEn(DEFAULT_TRACKING_SHARE_TEMPLATE_EN)}
                            className="text-[11px] font-semibold hover:underline cursor-pointer"
                            style={{ color: 'var(--color-gold-accent)' }}
                          >
                            Reset Default
                          </button>
                        )}
                      </div>
                      <textarea
                        id="cs-tpl-en"
                        rows={3}
                        disabled={!isSuperAdmin}
                        value={trackingTemplateEn}
                        onChange={(e) => setTrackingTemplateEn(e.target.value)}
                        className="cs-input"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-xs font-semibold" style={{ color: 'var(--color-text-secondary)' }} htmlFor="cs-tpl-bn">
                          বাংলা টেমপ্লেট (Bangla Template)
                        </label>
                        {isSuperAdmin && (
                          <button
                            type="button"
                            onClick={() => setTrackingTemplateBn(DEFAULT_TRACKING_SHARE_TEMPLATE_BN)}
                            className="text-[11px] font-semibold hover:underline cursor-pointer"
                            style={{ color: 'var(--color-gold-accent)' }}
                          >
                            Reset Default
                          </button>
                        )}
                      </div>
                      <textarea
                        id="cs-tpl-bn"
                        rows={3}
                        disabled={!isSuperAdmin}
                        value={trackingTemplateBn}
                        onChange={(e) => setTrackingTemplateBn(e.target.value)}
                        className="cs-input"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ========================================================================= */}
            {/* SECTION 6: LIVE SELLING BRAND INVOICE PREVIEW (HEX-ONLY) */}
            {/* ========================================================================= */}
            {activeTab === 'preview' && previewBrand && (
              <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4 cs-module-enter">
                <div className="cs-module-header flex items-start gap-3">
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border"
                    style={{
                      backgroundColor: 'var(--color-surface-card-hover)',
                      borderColor: 'var(--color-border-subtle)',
                      color: 'var(--color-gold-accent)',
                    }}
                  >
                    <Eye size={17} />
                  </div>
                  <div className="min-w-0">
                    <span
                      className="text-[10px] font-mono font-bold uppercase tracking-widest block"
                      style={{ color: 'var(--color-gold-accent)' }}
                    >
                      SECTION 6 • LIVE INVOICE PREVIEW
                    </span>
                    <h3 className="text-sm font-black mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
                      Live Selling Sub-Brand Invoice Visualizer
                    </h3>
                    <p className="cs-help mt-0.5">
                      Invoices &amp; receipts are issued strictly under selling sub-brands (never parent SAT).
                    </p>
                  </div>
                </div>

                {/* Responsive Side-by-Side Layout: Controls + Live Paper Sheet */}
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
                  <div className="xl:col-span-4 space-y-3">
                    <div className="cs-sub-surface rounded-xl p-3.5 space-y-2.5">
                      <span className="cs-label mb-0">Select Sub-Brand</span>
                      <div className="flex flex-col gap-1.5">
                        {sellingBrands.map((b) => {
                          const selected = previewBrand.shortCode === b.shortCode;
                          return (
                            <button
                              key={b.shortCode}
                              type="button"
                              onClick={() => setPreviewBrandCode(b.shortCode)}
                              className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-bold cursor-pointer border transition-colors text-left"
                              style={
                                selected
                                  ? {
                                      backgroundColor: b.accentColor,
                                      borderColor: b.accentColor,
                                      color: '#FFFFFF',
                                    }
                                  : {
                                      backgroundColor: 'var(--color-surface-card)',
                                      borderColor: 'var(--color-border-subtle)',
                                      color: 'var(--color-text-secondary)',
                                    }
                              }
                            >
                              <span className="truncate">{b.name} ({b.shortCode})</span>
                              <span
                                className="w-2.5 h-2.5 rounded-full shrink-0 border"
                                style={{
                                  backgroundColor: selected ? '#FFFFFF' : b.accentColor,
                                  borderColor: 'transparent',
                                }}
                              />
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="cs-sub-surface rounded-xl p-3.5 space-y-2 text-xs">
                      <span className="cs-label mb-0">Active Format Snapshot</span>
                      <div className="flex items-center justify-between gap-2">
                        <span style={{ color: 'var(--color-text-muted)' }}>Prefix</span>
                        <span className="font-mono font-bold" style={{ color: 'var(--color-text-primary)' }}>
                          {brandPrefixes[previewBrand.shortCode] || previewBrand.invoicePrefix}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span style={{ color: 'var(--color-text-muted)' }}>Date</span>
                        <span className="font-mono font-semibold tabular-nums" style={{ color: 'var(--color-text-primary)' }}>
                          {formatCompanyDate(Date.now(), { dateFormat, digitLanguage })}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span style={{ color: 'var(--color-text-muted)' }}>Currency</span>
                        <span className="font-mono font-semibold" style={{ color: 'var(--color-text-primary)' }}>
                          {currencySymbol} ({digitLanguage.toUpperCase()})
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="xl:col-span-8 min-w-0">
                    {/* Hex-only Mock Paper Invoice Sheet */}
                    <div
                      className="w-full p-5 sm:p-6 rounded-2xl shadow-sm font-sans space-y-5 overflow-x-auto"
                      style={{
                        backgroundColor: '#FFFFFF',
                        color: '#0F172A',
                        border: '1px solid #CBD5E1',
                        borderTop: `5px solid ${previewBrand.accentColor}`,
                      }}
                    >
                  <div
                    className="flex justify-between items-start pb-4"
                    style={{ borderBottom: '1px solid #E2E8F0' }}
                  >
                    <div className="flex items-center gap-3">
                      <div
                        className="w-12 h-12 rounded-xl p-1.5 flex items-center justify-center shrink-0"
                        style={{ backgroundColor: '#0F172A' }}
                      >
                        {previewBrand.logoUrl ? (
                          <img
                            src={imgUrl(previewBrand.logoUrl, 'thumb')}
                            alt={previewBrand.name}
                            className="w-full h-full object-contain bg-white rounded"
                          />
                        ) : (
                          <span
                            className="text-sm font-black"
                            style={{ color: previewBrand.accentColor }}
                          >
                            {previewBrand.shortCode}
                          </span>
                        )}
                      </div>
                      <div>
                        <h2
                          className="text-base font-black uppercase leading-tight"
                          style={{ color: '#0F172A' }}
                        >
                          {previewBrand.name}
                        </h2>
                        <p
                          className="text-[11px] font-semibold"
                          style={{ color: previewBrand.accentColor }}
                        >
                          {previewBrand.tagline || tagline}
                        </p>
                        <p className="text-[10px] mt-0.5" style={{ color: '#64748B' }}>
                          {previewBrand.address || address} • {previewBrand.phone || phone}
                        </p>
                        {showParentCreditLine && parentCreditLine.trim() && (
                          <p className="text-[10px] font-semibold mt-0.5" style={{ color: '#94A3B8' }}>
                            {parentCreditLine}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="text-right">
                      <span
                        className="text-xs font-black uppercase tracking-widest block"
                        style={{ color: '#64748B' }}
                      >
                        TAX INVOICE
                      </span>
                      <span
                        className="font-mono font-bold text-sm block mt-0.5"
                        style={{ color: previewBrand.accentColor }}
                      >
                        {(brandPrefixes[previewBrand.shortCode] || previewBrand.invoicePrefix)}-
                        {String((countersByBrand[previewBrand.shortCode] ?? 0) + 1).padStart(4, '0')}
                      </span>
                      <span className="text-[10px] font-mono" style={{ color: '#64748B' }}>
                        {formatCompanyDate(Date.now(), { dateFormat, digitLanguage })}
                      </span>
                    </div>
                  </div>

                  {/* Mock Items Table */}
                  <div
                    className="rounded-xl overflow-hidden text-xs"
                    style={{ border: '1px solid #E2E8F0' }}
                  >
                    <table className="w-full text-left">
                      <thead
                        className="text-[10px] uppercase font-bold"
                        style={{
                          backgroundColor: '#F8FAFC',
                          color: '#64748B',
                          borderBottom: '1px solid #E2E8F0',
                        }}
                      >
                        <tr>
                          <th className="p-2.5">Item Description</th>
                          <th className="p-2.5 text-center">Qty</th>
                          <th className="p-2.5 text-right">Rate</th>
                          <th className="p-2.5 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr style={{ borderBottom: '1px solid #F1F5F9' }}>
                          <td className="p-2.5 font-bold">Baseus 65W GaN5 Pro Fast Charger (Black)</td>
                          <td className="p-2.5 text-center font-mono">
                            {formatCompanyDigits(2, digitLanguage)}
                          </td>
                          <td className="p-2.5 text-right font-mono">
                            {formatCompanyCurrency(2450, { currencySymbol, digitLanguage })}
                          </td>
                          <td className="p-2.5 text-right font-mono font-bold">
                            {formatCompanyCurrency(4900, { currencySymbol, digitLanguage })}
                          </td>
                        </tr>
                        <tr>
                          <td className="p-2.5 font-bold">Baseus Cafule PD Type-C 100W Cable 2M</td>
                          <td className="p-2.5 text-center font-mono">
                            {formatCompanyDigits(1, digitLanguage)}
                          </td>
                          <td className="p-2.5 text-right font-mono">
                            {formatCompanyCurrency(650, { currencySymbol, digitLanguage })}
                          </td>
                          <td className="p-2.5 text-right font-mono font-bold">
                            {formatCompanyCurrency(650, { currencySymbol, digitLanguage })}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  {/* Total Summary */}
                  <div className="flex justify-end text-xs">
                    <div className="w-56 space-y-1 text-right">
                      <div className="flex justify-between" style={{ color: '#64748B' }}>
                        <span>Subtotal:</span>
                        <span className="font-mono font-bold" style={{ color: '#0F172A' }}>
                          {formatCompanyCurrency(5550, { currencySymbol, digitLanguage })}
                        </span>
                      </div>
                      <div className="flex justify-between" style={{ color: '#64748B' }}>
                        <span>Delivery Charge:</span>
                        <span className="font-mono font-bold" style={{ color: '#0F172A' }}>
                          {formatCompanyCurrency(60, { currencySymbol, digitLanguage })}
                        </span>
                      </div>
                      <div
                        className="flex justify-between text-sm font-black pt-1.5"
                        style={{ borderTop: '1px solid #CBD5E1', color: '#0F172A' }}
                      >
                        <span>Total Amount:</span>
                        <span className="font-mono" style={{ color: previewBrand.accentColor }}>
                          {formatCompanyCurrency(5610, { currencySymbol, digitLanguage })}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Footnote */}
                  <div
                    className="p-3 rounded-xl text-[11px] space-y-1.5"
                    style={{ backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0' }}
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-[10px]" style={{ color: '#475569' }}>
                      <div>
                        bKash/Nagad: <strong>{bkashNagad}</strong>
                      </div>
                      <div>
                        Bank: <strong>{bankInfo}</strong>
                      </div>
                    </div>
                    {previewBrand.warrantyPolicyText && (
                      <p className="text-[10px]" style={{ color: '#475569' }}>
                        <strong>Warranty:</strong> {previewBrand.warrantyPolicyText}
                      </p>
                    )}
                    <p
                      className="text-[10px] italic pt-1"
                      style={{ color: '#64748B', borderTop: '1px solid #E2E8F0' }}
                    >
                      {previewBrand.invoiceTerms || invoiceTerms}
                    </p>
                    {previewBrand.invoiceFooterNote && (
                      <p className="text-[10px] font-bold" style={{ color: previewBrand.accentColor }}>
                        {previewBrand.invoiceFooterNote}
                      </p>
                    )}
                  </div>
                </div>
                  </div>
                </div>
              </div>
            )}

            {/* ========================================================================= */}
            {/* SECTION 7: DATA BACKUP & EXPORT */}
            {/* ========================================================================= */}
            {activeTab === 'backup' && (
              <CompanySettingsBackupModule
                isSuperAdmin={isSuperAdmin}
                canViewProductCost={canViewProductCost}
                lastExportTime={lastExportTime}
                lastBackupTs={lastBackupTs}
                lastExportByType={lastExportByType}
                sellingBrands={sellingBrands}
                exportingType={exportingType}
                exportMessage={exportMessage}
                onRunExcelExport={
                  onRunExcelExport ||
                  ((_typeName, loader) => {
                    void loader();
                  })
                }
                dataEpoch={typeof companySettings?.dataEpoch === 'number' ? companySettings.dataEpoch : 0}
                isBumpingDataEpoch={isBumpingDataEpoch}
                dataEpochMessage={dataEpochMessage}
                onForceBumpDataEpoch={onForceBumpDataEpoch || (() => {})}
              />
            )}

            {/* ========================================================================= */}
            {/* SECTION 8: GENERAL & REGIONAL */}
            {/* ========================================================================= */}
            {activeTab === 'general' && (
              <CompanySettingsGeneralModule
                isSuperAdmin={isSuperAdmin}
                weekStartDay={weekStartDay}
                onChangeWeekStartDay={setWeekStartDay}
                digitLanguage={digitLanguage}
                onChangeDigitLanguage={setDigitLanguage}
                dateFormat={dateFormat}
                onChangeDateFormat={setDateFormat}
                currencySymbol={currencySymbol}
                onChangeCurrencySymbol={setCurrencySymbol}
              />
            )}

            {/* ========================================================================= */}
            {/* SECTION 9: SYSTEM & INTEGRATIONS */}
            {/* ========================================================================= */}
            {activeTab === 'system' && (
              <CompanySettingsSystemModule
                user={user}
                isSuperAdmin={isSuperAdmin}
                canManageLegacyMigration={canManageLegacyMigration}
                companySettings={companySettings}
                testingImageHosting={testingImageHosting}
                testUploadResult={testUploadResult}
                onTestImageUpload={() => void handleTestImageUpload()}
                scanningMigration={scanningMigration}
                migrationScan={migrationScan}
                onScanLegacyProductImages={() => void scanLegacyProductImages()}
                scannableCollections={SCANNABLE_COLLECTIONS}
                maxLargeDocScanLimit={MAX_LARGE_DOC_SCAN_LIMIT}
                scanCollectionChoice={scanCollectionChoice}
                onChangeScanCollectionChoice={setScanCollectionChoice}
                scanMaxDocs={scanMaxDocs}
                onChangeScanMaxDocs={setScanMaxDocs}
                scanConfirmed={scanConfirmed}
                onChangeScanConfirmed={setScanConfirmed}
                largeDocScanPlan={largeDocScanPlan}
                runningLargeDocScan={runningLargeDocScan}
                onRunLargeDocDryRunScan={() => void handleRunLargeDocDryRunScan()}
                largeDocReport={largeDocReport}
                cleanConfirmed={cleanConfirmed}
                onChangeCleanConfirmed={setCleanConfirmed}
                cleaningBase64={cleaningBase64}
                onCleanScannedBase64={() => void handleCleanScannedBase64()}
                cleanBase64Result={cleanBase64Result}
              />
            )}

            {/* Unified Sticky Save Bar */}
            {isSuperAdmin && (
              <div className="sticky bottom-3 z-20 mt-4 cs-glass-panel cs-sticky-enter rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs">
                  <span
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-mono font-bold tabular-nums border"
                    style={
                      dirtyCount > 0
                        ? {
                            backgroundColor: 'var(--color-warning-bg)',
                            borderColor: 'var(--color-warning-border)',
                            color: 'var(--color-warning-text)',
                          }
                        : saveSuccessPulse
                          ? {
                              backgroundColor: 'var(--color-success-bg)',
                              borderColor: 'var(--color-success-border)',
                              color: 'var(--color-success-text)',
                            }
                          : {
                              backgroundColor: 'var(--color-surface-card-hover)',
                              borderColor: 'var(--color-border-subtle)',
                              color: 'var(--color-text-secondary)',
                            }
                    }
                  >
                    {saveSuccessPulse && dirtyCount === 0 && (
                      <CheckCircle2 size={13} className="cs-check-pop shrink-0" />
                    )}
                    <span>
                      {dirtyCount > 0
                        ? `${dirtyCount} টি অসংরক্ষিত পরিবর্তন`
                        : 'সব পরিবর্তন সংরক্ষিত'}
                    </span>
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleDiscardChanges}
                    disabled={dirtyCount === 0 || saving}
                    className="cs-btn-secondary"
                  >
                    <RotateCcw size={13} />
                    <span>Discard</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleSaveAll()}
                    disabled={saving || dirtyCount === 0}
                    className="cs-btn-primary uppercase tracking-wider px-5"
                  >
                    {saving ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : saveSuccessPulse && dirtyCount === 0 ? (
                      <CheckCircle2 size={14} className="cs-check-pop" />
                    ) : (
                      <Save size={14} />
                    )}
                    <span>{saving ? 'Saving...' : 'Save Settings'}</span>
                  </button>
                </div>
              </div>
            )}
          </form>
        </div>
      </div>

      {/* Unsaved Changes Warning Modal Before Switching Module */}
      {pendingTabSwitch && (
        <div
          className="fixed inset-0 z-50 backdrop-blur-xs flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--color-overlay)' }}
        >
          <div className="cs-glass-panel rounded-2xl w-full max-w-md p-5 space-y-4 cs-module-enter">
            <div className="space-y-1">
              <h3 className="text-sm font-black flex items-center gap-2" style={{ color: 'var(--color-text-primary)' }}>
                <AlertCircle size={16} style={{ color: 'var(--color-warning-text)' }} />
                অসংরক্ষিত পরিবর্তন রয়েছে ({dirtyCount})
              </h3>
              <p className="cs-help text-xs leading-relaxed">
                মডিউল পরিবর্তন করার আগে আপনার পরিবর্তনগুলো Save বা Discard করতে চান?
              </p>
            </div>
            <div
              className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t"
              style={{ borderColor: 'var(--color-border-subtle)' }}
            >
              <button
                type="button"
                onClick={() => setPendingTabSwitch(null)}
                className="cs-btn-secondary"
              >
                Stay Here
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = pendingTabSwitch;
                  setPendingTabSwitch(null);
                  handleDiscardChanges();
                  setActiveTab(target);
                }}
                className="cs-btn-danger"
              >
                Discard &amp; Switch
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = pendingTabSwitch;
                  const ok = await handleSaveAll();
                  if (ok) {
                    setPendingTabSwitch(null);
                    setActiveTab(target);
                  } else {
                    setPendingTabSwitch(null);
                  }
                }}
                disabled={saving}
                className="cs-btn-primary"
              >
                {saving ? 'Saving...' : 'Save & Switch'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* ADD / EDIT SELLING SUB-BRAND MODAL */}
      {/* ========================================================================= */}
      {brandModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950/60">
              <div>
                <h3 className="text-base font-black text-slate-900 dark:text-white">
                  {brandForm.mode === 'create'
                    ? 'Add New Selling Sub-Brand'
                    : `Edit Selling Sub-Brand (${brandForm.shortCode})`}
                </h3>
                <p className="text-xs text-slate-500">
                  Customer-facing identity, invoice prefix, SKU prefix, and hex accent color.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBrandModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveSubBrandModal} className="flex-1 overflow-y-auto p-5 space-y-4">
              {brandModalError && (
                <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs font-semibold flex items-center gap-2">
                  <AlertCircle size={14} className="shrink-0" />
                  <span>{brandModalError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-600 dark:text-slate-300 mb-1">
                    Brand Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={brandForm.name}
                    onChange={(e) => {
                      const val = e.target.value;
                      setBrandForm((prev) => {
                        if (prev.mode === 'create' && !prev.shortCode) {
                          const suggested = val
                            .trim()
                            .toUpperCase()
                            .replace(/[^A-Z0-9]/g, '')
                            .slice(0, 6);
                          return {
                            ...prev,
                            name: val,
                            shortCode: suggested,
                            invoicePrefix: suggested ? `${suggested}-INV` : prev.invoicePrefix,
                            skuPrefix: suggested || prev.skuPrefix,
                          };
                        }
                        return { ...prev, name: val };
                      });
                    }}
                    placeholder="e.g. Nova Gear"
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-600 dark:text-slate-300 mb-1">
                    Short Code * {brandForm.mode === 'edit' && '(Locked)'}
                  </label>
                  <input
                    type="text"
                    required
                    disabled={brandForm.mode === 'edit'}
                    value={brandForm.shortCode}
                    onChange={(e) => {
                      const code = normalizeSubBrandCode(e.target.value);
                      setBrandForm((prev) => ({
                        ...prev,
                        shortCode: code,
                        invoicePrefix:
                          !prev.invoicePrefix || prev.invoicePrefix === `${prev.shortCode}-INV`
                            ? code
                              ? `${code}-INV`
                              : ''
                            : prev.invoicePrefix,
                        skuPrefix:
                          !prev.skuPrefix || prev.skuPrefix === prev.shortCode
                            ? code
                            : prev.skuPrefix,
                      }));
                    }}
                    placeholder="e.g. NOVA"
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-mono font-bold uppercase text-slate-900 dark:text-white disabled:opacity-60"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-600 dark:text-slate-300 mb-1">
                    Invoice Prefix *
                  </label>
                  <input
                    type="text"
                    required
                    value={brandForm.invoicePrefix}
                    onChange={(e) =>
                      setBrandForm((prev) => ({
                        ...prev,
                        invoicePrefix: e.target.value.toUpperCase().replace(/\s+/g, '-'),
                      }))
                    }
                    placeholder="e.g. NOVA-INV"
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-600 dark:text-slate-300 mb-1">
                    SKU Prefix (New Products)
                  </label>
                  <input
                    type="text"
                    value={brandForm.skuPrefix}
                    onChange={(e) =>
                      setBrandForm((prev) => ({
                        ...prev,
                        skuPrefix: normalizeSubBrandCode(e.target.value),
                      }))
                    }
                    placeholder="e.g. NOVA"
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {/* Hex Accent Color Picker */}
              <div className="p-3.5 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-xl space-y-2">
                <label className="block text-[11px] font-bold uppercase text-slate-600 dark:text-slate-300">
                  Accent Color (#RRGGBB — Print &amp; PDF Safe) *
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  {SUB_BRAND_ACCENT_PALETTE.map((swatch) => (
                    <button
                      key={swatch.hex}
                      type="button"
                      onClick={() => setBrandForm((prev) => ({ ...prev, accentColor: swatch.hex }))}
                      title={swatch.label}
                      className={`w-7 h-7 rounded-lg border-2 cursor-pointer transition-transform ${
                        brandForm.accentColor.toUpperCase() === swatch.hex
                          ? 'scale-110 border-slate-950 ring-2 ring-amber-400'
                          : 'border-white'
                      }`}
                      style={{ backgroundColor: swatch.hex }}
                    />
                  ))}
                  <input
                    type="color"
                    value={sanitizeHexColor(brandForm.accentColor, '#0F766E')}
                    onChange={(e) =>
                      setBrandForm((prev) => ({
                        ...prev,
                        accentColor: e.target.value.toUpperCase(),
                      }))
                    }
                    className="w-8 h-7 rounded border border-slate-300 cursor-pointer"
                  />
                  <input
                    type="text"
                    value={brandForm.accentColor}
                    onChange={(e) =>
                      setBrandForm((prev) => ({ ...prev, accentColor: e.target.value.toUpperCase() }))
                    }
                    placeholder="#0F766E"
                    className="w-24 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-mono font-bold"
                  />
                </div>
              </div>

              {/* Logo Upload + URL */}
              <div className="p-3.5 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-xl flex flex-col sm:flex-row items-center gap-3">
                <div className="w-14 h-14 rounded-xl bg-slate-950 p-1.5 flex items-center justify-center shrink-0">
                  {(brandLogoPreview || brandForm.logoUrl) ? (
                    <img
                      src={brandLogoPreview || imgUrl(brandForm.logoUrl, 'thumb')}
                      alt="Brand Logo"
                      className="w-full h-full object-contain bg-white rounded"
                    />
                  ) : (
                    <span className="text-xs font-black" style={{ color: brandForm.accentColor }}>
                      {brandForm.shortCode || 'LOGO'}
                    </span>
                  )}
                </div>
                <div className="flex-1 w-full space-y-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <label className="cursor-pointer bg-slate-900 text-amber-400 font-bold text-xs px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5">
                      <Upload size={12} />
                      <span>Upload Logo</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"
                        onChange={handleModalLogoUpload}
                        className="hidden"
                      />
                    </label>
                    {(brandLogoPreview || brandForm.logoUrl) && (
                      <button
                        type="button"
                        onClick={() => {
                          cleanupBrandLogoUpload(true);
                          setBrandLogoFile(null);
                          setBrandLogoPreview('');
                          setBrandLogoStatus('idle');
                          setBrandLogoProgress(0);
                          setBrandLogoError(undefined);
                          setBrandLogoBytes(undefined);
                          setBrandForm((p) => ({ ...p, logoUrl: '' }));
                        }}
                        className="text-xs text-rose-500 font-semibold cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                    {(brandLogoStatus === 'preparing' || brandLogoStatus === 'uploading') && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-amber-600 font-semibold">
                        <Loader2 size={11} className="animate-spin" />
                        {brandLogoStatus === 'preparing' ? 'Compressing...' : `${brandLogoProgress}%`}
                      </span>
                    )}
                    {brandLogoStatus === 'done' && brandLogoBytes && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 font-semibold">
                        <CheckCircle2 size={11} /> {formatBytesCompact(brandLogoBytes)}
                      </span>
                    )}
                    {brandLogoStatus === 'failed' && brandLogoFile && (
                      <button
                        type="button"
                        onClick={() => void startBrandLogoUpload(brandLogoFile)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[11px] font-bold cursor-pointer"
                      >
                        <RotateCcw size={10} /> Retry
                      </button>
                    )}
                  </div>
                  {brandLogoError && (
                    <p className="text-[11px] text-rose-600">{brandLogoError}</p>
                  )}
                  <input
                    type="text"
                    value={brandForm.logoUrl}
                    onChange={(e) => setBrandForm((p) => ({ ...p, logoUrl: e.target.value }))}
                    placeholder="Or paste /logo_url.jpg or https://..."
                    className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1 text-[11px] font-mono"
                  />
                </div>
              </div>

              {/* Contact & Details */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Phone
                  </label>
                  <input
                    type="text"
                    value={brandForm.phone}
                    onChange={(e) => setBrandForm((p) => ({ ...p, phone: e.target.value }))}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    WhatsApp
                  </label>
                  <input
                    type="text"
                    value={brandForm.whatsapp}
                    onChange={(e) => setBrandForm((p) => ({ ...p, whatsapp: e.target.value }))}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Support Email
                  </label>
                  <input
                    type="email"
                    value={brandForm.email}
                    onChange={(e) => setBrandForm((p) => ({ ...p, email: e.target.value }))}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Tagline
                  </label>
                  <input
                    type="text"
                    value={brandForm.tagline}
                    onChange={(e) => setBrandForm((p) => ({ ...p, tagline: e.target.value }))}
                    placeholder="Smart Gadgets & Accessories"
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Website
                  </label>
                  <input
                    type="text"
                    value={brandForm.website}
                    onChange={(e) => setBrandForm((p) => ({ ...p, website: e.target.value }))}
                    placeholder="https://..."
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                  Address
                </label>
                <input
                  type="text"
                  value={brandForm.address}
                  onChange={(e) => setBrandForm((p) => ({ ...p, address: e.target.value }))}
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div>
                  <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">Facebook</label>
                  <input
                    type="text"
                    value={brandForm.facebook}
                    onChange={(e) => setBrandForm((p) => ({ ...p, facebook: e.target.value }))}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px]"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">Instagram</label>
                  <input
                    type="text"
                    value={brandForm.instagram}
                    onChange={(e) => setBrandForm((p) => ({ ...p, instagram: e.target.value }))}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px]"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">TikTok</label>
                  <input
                    type="text"
                    value={brandForm.tiktok}
                    onChange={(e) => setBrandForm((p) => ({ ...p, tiktok: e.target.value }))}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px]"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">YouTube</label>
                  <input
                    type="text"
                    value={brandForm.youtube}
                    onChange={(e) => setBrandForm((p) => ({ ...p, youtube: e.target.value }))}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Invoice Footer Note
                  </label>
                  <input
                    type="text"
                    value={brandForm.invoiceFooterNote}
                    onChange={(e) => setBrandForm((p) => ({ ...p, invoiceFooterNote: e.target.value }))}
                    placeholder="Thank you for shopping with us!"
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Warranty Policy Text
                  </label>
                  <input
                    type="text"
                    value={brandForm.warrantyPolicyText}
                    onChange={(e) => setBrandForm((p) => ({ ...p, warrantyPolicyText: e.target.value }))}
                    placeholder="Standard warranty applies."
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                  Invoice Terms &amp; Conditions
                </label>
                <textarea
                  rows={2}
                  value={brandForm.invoiceTerms}
                  onChange={(e) => setBrandForm((p) => ({ ...p, invoiceTerms: e.target.value }))}
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-2.5 text-xs font-mono"
                />
              </div>

              {/* Live Hex-Only Preview */}
              <div
                className="p-3.5 rounded-xl flex items-center justify-between gap-3"
                style={{
                  backgroundColor: '#FFFFFF',
                  color: '#0F172A',
                  border: `1px solid ${sanitizeHexColor(brandForm.accentColor, '#0F766E')}`,
                  borderLeft: `6px solid ${sanitizeHexColor(brandForm.accentColor, '#0F766E')}`,
                }}
              >
                <div className="min-w-0">
                  <div className="text-xs font-black uppercase truncate">
                    {brandForm.name || 'Sub-Brand Name'} ({brandForm.shortCode || 'CODE'})
                  </div>
                  <div
                    className="text-[11px] font-semibold truncate"
                    style={{ color: sanitizeHexColor(brandForm.accentColor, '#0F766E') }}
                  >
                    {brandForm.tagline || 'Tagline preview'}
                  </div>
                  {showParentCreditLine && parentCreditLine.trim() && (
                    <div className="text-[10px]" style={{ color: '#64748B' }}>
                      {parentCreditLine}
                    </div>
                  )}
                </div>
                <div className="text-right font-mono text-xs shrink-0">
                  <div className="font-bold" style={{ color: sanitizeHexColor(brandForm.accentColor, '#0F766E') }}>
                    {brandForm.invoicePrefix || 'CODE-INV'}-0001
                  </div>
                  <div className="text-[10px]" style={{ color: '#64748B' }}>
                    {brandForm.invoiceFooterNote || 'Footer preview'}
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setBrandModalOpen(false)}
                  className="px-4 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingBrand}
                  className="px-5 py-2 text-xs font-bold bg-slate-950 hover:bg-slate-900 text-amber-400 rounded-xl cursor-pointer disabled:opacity-50"
                >
                  {savingBrand
                    ? 'Saving...'
                    : brandForm.mode === 'create'
                      ? 'Create Selling Sub-Brand'
                      : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* REASSIGN LEGACY SAT RECORDS MODAL */}
      {/* ========================================================================= */}
      {reassignModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950/60">
              <div>
                <h3 className="text-base font-black text-slate-900 dark:text-white">
                  Reassign Legacy SAT &amp; Unassigned Records
                </h3>
                <p className="text-xs text-slate-500">
                  Tags reporting subBrand only — printed invoice/PO numbers, SKUs &amp; barcodes never change.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReassignModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              {loadingReassignPreview ? (
                <div className="py-10 text-center text-slate-500">Scanning Firestore collections...</div>
              ) : reassignPreview ? (
                <>
                  <div className="p-3 bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <span className="font-bold text-slate-800 dark:text-slate-200 block">
                        Target Selling Sub-Brand
                      </span>
                      <span className="text-[11px] text-slate-500">
                        Selected records will be tagged to this selling brand.
                      </span>
                    </div>
                    <select
                      value={reassignTargetBrand}
                      onChange={(e) => setReassignTargetBrand(e.target.value)}
                      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold"
                    >
                      {activeSellingBrands.map((sb) => (
                        <option key={sb.shortCode} value={sb.shortCode}>
                          {sb.name} ({sb.shortCode})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
                    <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200">
                      <span className="text-[10px] font-bold text-amber-700 block">Products</span>
                      <span className="text-base font-black text-amber-900 font-mono">
                        {selectedProdIds.length}/{reassignPreview.products.length}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-xl bg-blue-50 border border-blue-200">
                      <span className="text-[10px] font-bold text-blue-700 block">Orders</span>
                      <span className="text-base font-black text-blue-900 font-mono">
                        {selectedOrderIds.length}/{reassignPreview.orders.length}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-xl bg-purple-50 border border-purple-200">
                      <span className="text-[10px] font-bold text-purple-700 block">Invoices</span>
                      <span className="text-base font-black text-purple-900 font-mono">
                        {selectedInvoiceIds.length}/{reassignPreview.invoices.length}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-xl bg-teal-50 border border-teal-200">
                      <span className="text-[10px] font-bold text-teal-700 block">Pre-Orders</span>
                      <span className="text-base font-black text-teal-900 font-mono">
                        {selectedPreOrderIds.length}/{reassignPreview.preOrders.length}
                      </span>
                    </div>
                  </div>

                  {reassignPreview.products.length +
                    reassignPreview.orders.length +
                    reassignPreview.invoices.length +
                    reassignPreview.preOrders.length ===
                  0 ? (
                    <div className="p-6 text-center bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 font-semibold">
                      No legacy SAT or unassigned records found! Everything is already assigned to selling sub-brands.
                    </div>
                  ) : (
                    <div className="space-y-3 max-h-60 overflow-y-auto pr-1">
                      {reassignPreview.products.length > 0 && (
                        <div className="border border-slate-200 rounded-xl p-2.5 space-y-1">
                          <div className="flex justify-between font-bold text-slate-700">
                            <span>Products ({reassignPreview.products.length})</span>
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedProdIds(
                                  selectedProdIds.length === reassignPreview.products.length
                                    ? []
                                    : reassignPreview.products.map((p) => p.id)
                                )
                              }
                              className="text-amber-600 cursor-pointer"
                            >
                              {selectedProdIds.length === reassignPreview.products.length
                                ? 'Unselect All'
                                : 'Select All'}
                            </button>
                          </div>
                          {reassignPreview.products.slice(0, 30).map((p) => (
                            <label key={p.id} className="flex items-center gap-2 text-[11px] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={selectedProdIds.includes(p.id)}
                                onChange={(e) =>
                                  setSelectedProdIds((prev) =>
                                    e.target.checked
                                      ? [...prev, p.id]
                                      : prev.filter((id) => id !== p.id)
                                  )
                                }
                              />
                              <span className="truncate font-semibold">{p.name}</span>
                              <span className="font-mono text-slate-400 ml-auto">{p.sku}</span>
                            </label>
                          ))}
                        </div>
                      )}

                      {reassignPreview.orders.length > 0 && (
                        <div className="border border-slate-200 rounded-xl p-2.5 space-y-1">
                          <div className="flex justify-between font-bold text-slate-700">
                            <span>Legacy SAT Orders ({reassignPreview.orders.length})</span>
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedOrderIds(
                                  selectedOrderIds.length === reassignPreview.orders.length
                                    ? []
                                    : reassignPreview.orders.map((o) => o.id)
                                )
                              }
                              className="text-amber-600 cursor-pointer"
                            >
                              {selectedOrderIds.length === reassignPreview.orders.length
                                ? 'Unselect All'
                                : 'Select All'}
                            </button>
                          </div>
                          {reassignPreview.orders.slice(0, 30).map((o) => (
                            <label key={o.id} className="flex items-center gap-2 text-[11px] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={selectedOrderIds.includes(o.id)}
                                onChange={(e) =>
                                  setSelectedOrderIds((prev) =>
                                    e.target.checked
                                      ? [...prev, o.id]
                                      : prev.filter((id) => id !== o.id)
                                  )
                                }
                              />
                              <span className="font-mono font-bold">#{o.id.slice(-6)}</span>
                              <span className="truncate">{o.customerName}</span>
                              <span className="font-mono text-slate-400 ml-auto">
                                ৳{Number(o.totalAmount || 0).toLocaleString()}
                              </span>
                            </label>
                          ))}
                        </div>
                      )}

                      {reassignPreview.invoices.length > 0 && (
                        <div className="border border-slate-200 rounded-xl p-2.5 space-y-1">
                          <div className="flex justify-between font-bold text-slate-700">
                            <span>Legacy SAT Invoices ({reassignPreview.invoices.length})</span>
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedInvoiceIds(
                                  selectedInvoiceIds.length === reassignPreview.invoices.length
                                    ? []
                                    : reassignPreview.invoices.map((i) => i.id)
                                )
                              }
                              className="text-amber-600 cursor-pointer"
                            >
                              {selectedInvoiceIds.length === reassignPreview.invoices.length
                                ? 'Unselect All'
                                : 'Select All'}
                            </button>
                          </div>
                          {reassignPreview.invoices.slice(0, 30).map((inv) => (
                            <label key={inv.id} className="flex items-center gap-2 text-[11px] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={selectedInvoiceIds.includes(inv.id)}
                                onChange={(e) =>
                                  setSelectedInvoiceIds((prev) =>
                                    e.target.checked
                                      ? [...prev, inv.id]
                                      : prev.filter((id) => id !== inv.id)
                                  )
                                }
                              />
                              <span className="font-mono font-bold">{inv.invoiceNumber}</span>
                              <span className="truncate">{inv.customerName}</span>
                            </label>
                          ))}
                        </div>
                      )}

                      {reassignPreview.preOrders.length > 0 && (
                        <div className="border border-slate-200 rounded-xl p-2.5 space-y-1">
                          <div className="flex justify-between font-bold text-slate-700">
                            <span>Legacy SAT Pre-Orders ({reassignPreview.preOrders.length})</span>
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedPreOrderIds(
                                  selectedPreOrderIds.length === reassignPreview.preOrders.length
                                    ? []
                                    : reassignPreview.preOrders.map((po) => po.id)
                                )
                              }
                              className="text-amber-600 cursor-pointer"
                            >
                              {selectedPreOrderIds.length === reassignPreview.preOrders.length
                                ? 'Unselect All'
                                : 'Select All'}
                            </button>
                          </div>
                          {reassignPreview.preOrders.slice(0, 30).map((po) => (
                            <label key={po.id} className="flex items-center gap-2 text-[11px] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={selectedPreOrderIds.includes(po.id)}
                                onChange={(e) =>
                                  setSelectedPreOrderIds((prev) =>
                                    e.target.checked
                                      ? [...prev, po.id]
                                      : prev.filter((id) => id !== po.id)
                                  )
                                }
                              />
                              <span className="font-mono font-bold">{po.preOrderNumber}</span>
                              <span className="truncate">{po.customerName}</span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : null}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2 bg-slate-50 dark:bg-slate-950/60">
              <button
                type="button"
                onClick={() => setReassignModalOpen(false)}
                className="px-4 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                disabled={
                  applyingReassign ||
                  selectedProdIds.length +
                    selectedOrderIds.length +
                    selectedInvoiceIds.length +
                    selectedPreOrderIds.length ===
                    0
                }
                onClick={handleConfirmReassignment}
                className="px-5 py-2 text-xs font-bold bg-teal-600 hover:bg-teal-700 text-white rounded-xl cursor-pointer disabled:opacity-40"
              >
                {applyingReassign
                  ? 'Applying...'
                  : `Reassign Selected (${selectedProdIds.length + selectedOrderIds.length + selectedInvoiceIds.length + selectedPreOrderIds.length})`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
