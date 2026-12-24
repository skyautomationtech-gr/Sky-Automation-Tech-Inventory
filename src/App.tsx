import React, { Suspense, useState, useEffect, useMemo, useRef } from 'react';
import { onAuthStateChanged, signOut, EmailAuthProvider, reauthenticateWithCredential, type User } from 'firebase/auth';
import { auth, isFirebaseConfigured } from './firebase/config';
import {
  getUserProfile,
  findUserProfileByEmail,
  createUserProfile,
  getCompanySettings,
  getPendingApprovalUsers,
  saveCompanySettings,
  isPermanentSuperAdminEmail,
  ensurePermanentSuperAdminProfile,
  hasPermanentSuperAdminSyncedThisSession,
  stripPasswordFields,
  upsertUserInCache,
  addLoginHistory,
  localStore,
  dbCache,
} from './firebase/sessionProfile';
import { getProductAvailableStock } from './utils/productVariants';
import { formatDhakaDateTime, getDhakaIsoDate } from './utils/dhakaDate';
import type { InventoryDashboardSummary, ProductBadgeCounts } from './firebase/db';
import {
  getCachedDashboardInventorySummary,
  loadDashboardInventorySummaryOnce,
  onDashboardInventorySummaryChange,
  reconcilePendingSignupsCountInTxn,
  syncCachedPendingSignupsCount,
  type DashboardInventorySummaryDoc,
} from './firebase/dashboardSummary';
import {
  DATA_REFRESHED_EVENT,
  consumePendingDataRefreshedToast,
  subscribeCompanySettingsForEpoch,
  unsubscribeCompanySettingsForEpoch,
} from './firebase/dataEpoch';
import type {
  UserProfile,
  Product,
  Category,
  Brand,
  CompanySettings,
  ProductColor,
  ProductModel,
  RolePermissionsMap,
  SubBrand,
} from './types';
import {
  getCircuitBreakerTrips,
  isBreakerOrQuotaStopError,
  resetCircuitBreaker,
  setMeterScreen,
  type CircuitBreakerTrip,
} from './firebase/meteredFirestore';
import { resetDashboardLoaderCache } from './firebase/dashboardLoader';
import {
  getCachedRolePermissionsSync,
  getPreOrderStatsSummary,
  getRolePermissions,
} from './firebase/preOrderBootstrap';
import { hasPermission } from './preOrders/constants';
import { SidebarBadgeCounts, normalizeDefaultSubAction } from './navigation/sidebarConfig';
import { setActiveImageHostingSettings } from './utils/imgUrl';
import {
  getRegistrySubBrandsSync,
  getSellingSubBrands,
  getUserAllowedSubBrandIds,
  isLegacySatCode,
  normalizeSubBrandCode,
} from './utils/subBrands';
import { getSubBrands } from './firebase/subBrandsRegistry';
import {
  perfMarkDashboardVisible,
  perfSetScreen,
  perfTimeAsync,
} from './utils/perfLogger';
import {
  AlertTriangle,
  RefreshCw,
  ShieldAlert,
  Key,
  Mail,
  Eye,
  EyeOff,
  Lock,
  CheckCircle2,
  AlertCircle,
  Send,
  X,
  Copy,
  Check,
} from 'lucide-react';

import type { ProductSubTab } from './components/ProductManagement';
import ErrorBoundary from './components/ErrorBoundary';
import { lazyWithRetry } from './utils/lazyWithRetry';
import SplashAndAuth from './components/SplashAndAuth';
import { OfflineIndicator } from './components/OfflineIndicator';
import { VersionUpdateToast } from './components/VersionUpdateToast';
import { ThemeProvider } from './design-system/ThemeContext';
import { ToastProvider, useToast } from './design-system/Toast';
import { ConfirmDialog, DialogProvider } from './design-system/Modal';

// Lazy-loaded chrome & standalone portals (keeps initial shell lean, with retry fallback)
const OnboardingWizard = lazyWithRetry(
  () => import('./components/OnboardingWizard'),
  'src/components/OnboardingWizard.tsx',
  { label: 'Onboarding Wizard' }
);
const Sidebar = lazyWithRetry(
  () => import('./components/Sidebar'),
  'src/components/Sidebar.tsx',
  { compact: true, label: 'Sidebar Navigation' }
);
const TopBar = lazyWithRetry(
  () => import('./components/TopBar'),
  'src/components/TopBar.tsx',
  { exportName: 'TopBar', compact: true, label: 'Top Header Bar' }
);
const WelcomeTour = lazyWithRetry(
  () => import('./components/WelcomeTour'),
  'src/components/WelcomeTour.tsx',
  { exportName: 'WelcomeTour', compact: true, label: 'Welcome Tour' }
);
const PublicTrackingPortal = lazyWithRetry(
  () => import('./components/PreOrders/PublicTrackingPortal'),
  'src/components/PreOrders/PublicTrackingPortal.tsx',
  { label: 'Public Tracking Portal' }
);
const PublicInvoiceVerification = lazyWithRetry(
  () => import('./components/PublicInvoiceVerification'),
  'src/components/PublicInvoiceVerification.tsx',
  { exportName: 'PublicInvoiceVerification', label: 'Invoice Verification' }
);

// Route-level lazy views (loaded only when user opens that module)
const DashboardView = lazyWithRetry(
  () => import('./components/DashboardView'),
  'src/components/DashboardView.tsx',
  { label: 'Dashboard' }
);
const ProductManagement = lazyWithRetry(
  () => import('./components/ProductManagement'),
  'src/components/ProductManagement.tsx',
  { label: 'Inventory & Products' }
);
const StockOperations = lazyWithRetry(
  () => import('./components/StockOperations'),
  'src/components/StockOperations.tsx',
  { label: 'Stock Operations' }
);
const UserManagement = lazyWithRetry(
  () => import('./components/UserManagement'),
  'src/components/UserManagement.tsx',
  { label: 'User Management' }
);
const CustomerManagement = lazyWithRetry(
  () => import('./components/CustomerManagement'),
  'src/components/CustomerManagement.tsx',
  { label: 'Customer Directory' }
);
const OrderManagement = lazyWithRetry(
  () => import('./components/OrderManagement'),
  'src/components/OrderManagement.tsx',
  { label: 'Order Desk' }
);
const InvoiceManagement = lazyWithRetry(
  () => import('./components/InvoiceManagement'),
  'src/components/InvoiceManagement.tsx',
  { label: 'Invoices' }
);
const DuePayments = lazyWithRetry(
  () => import('./components/DuePayments'),
  'src/components/DuePayments.tsx',
  { label: 'Due Payments' }
);
const SupplierManagement = lazyWithRetry(
  () => import('./components/SupplierManagement'),
  'src/components/SupplierManagement.tsx',
  { label: 'Supplier Directory' }
);
const HrManagementView = lazyWithRetry(
  () => import('./components/HR/HrManagementView'),
  'src/components/HR/HrManagementView.tsx',
  { label: 'HR Management' }
);
const CompanySettingsView = lazyWithRetry(
  () => import('./components/CompanySettingsView'),
  'src/components/CompanySettingsView.tsx',
  { label: 'Company Settings' }
);
const ProfileSettingsView = lazyWithRetry(
  () => import('./components/ProfileSettingsView'),
  'src/components/ProfileSettingsView.tsx',
  { label: 'Profile Settings' }
);
import {
  FINANCE_TAB_MAP,
  type FinanceTabId,
  clearFinanceBrowserUrlIfActive,
  getFinanceTabBySlug,
  getLastOpenedFinanceTab,
  isFinanceTabId,
  parseFinanceRouteFromUrl,
  saveLastOpenedFinanceTab,
  syncFinanceBrowserUrl,
} from './finance/tabRegistry';
const PreOrderOverviewView = lazyWithRetry(
  () => import('./components/PreOrders/PreOrderOverviewView'),
  'src/components/PreOrders/PreOrderOverviewView.tsx',
  { label: 'Pre-Order Overview' }
);
const CreatePreOrderView = lazyWithRetry(
  () => import('./components/PreOrders/CreatePreOrderView'),
  'src/components/PreOrders/CreatePreOrderView.tsx',
  { label: 'Create Pre-Order' }
);
const AllPreOrdersView = lazyWithRetry(
  () => import('./components/PreOrders/AllPreOrdersView'),
  'src/components/PreOrders/AllPreOrdersView.tsx',
  { label: 'All Pre-Orders' }
);
const PaymentManagementView = lazyWithRetry(
  () => import('./components/PreOrders/PaymentManagementView'),
  'src/components/PreOrders/PaymentManagementView.tsx',
  { label: 'Pre-Order Payments' }
);
const PreOrderSupplierManagementView = lazyWithRetry(
  () => import('./components/PreOrders/PreOrderSupplierManagementView'),
  'src/components/PreOrders/PreOrderSupplierManagementView.tsx',
  { label: 'Pre-Order Suppliers' }
);
const ShipmentTrackingView = lazyWithRetry(
  () => import('./components/PreOrders/ShipmentTrackingView'),
  'src/components/PreOrders/ShipmentTrackingView.tsx',
  { label: 'Shipment Tracking' }
);
const CustomerTrackingLinksView = lazyWithRetry(
  () => import('./components/PreOrders/CustomerTrackingLinksView'),
  'src/components/PreOrders/CustomerTrackingLinksView.tsx',
  { label: 'Customer Tracking Links' }
);

const RouteSkeleton: React.FC = () => (
  <div className="space-y-4 animate-pulse p-2">
    <div className="h-8 w-56 bg-slate-200 dark:bg-slate-800 rounded-xl" />
    <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
      <div className="h-24 bg-slate-200 dark:bg-slate-800 rounded-2xl" />
      <div className="h-24 bg-slate-200 dark:bg-slate-800 rounded-2xl" />
      <div className="h-24 bg-slate-200 dark:bg-slate-800 rounded-2xl" />
      <div className="h-24 bg-slate-200 dark:bg-slate-800 rounded-2xl" />
    </div>
    <div className="h-64 bg-slate-200 dark:bg-slate-800 rounded-2xl" />
  </div>
);

const FullScreenLoader: React.FC<{ label?: string }> = ({ label = 'Loading...' }) => (
  <div className="min-h-screen bg-slate-950 flex flex-col justify-center items-center">
    <div className="w-10 h-10 border-4 border-amber-400 border-t-transparent rounded-full animate-spin mb-3" />
    <p className="text-xs font-mono text-slate-400 uppercase tracking-widest">{label}</p>
  </div>
);

const TrackingSyncWarningBridge: React.FC = () => {
  const { showToast } = useToast();
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<string>)?.detail;
      if (detail) {
        showToast(detail, 'warning');
      }
    };
    const onDataRefreshed = () => {
      showToast('Data refreshed', 'success');
    };
    if (consumePendingDataRefreshedToast()) {
      showToast('Data refreshed', 'success');
    }
    window.addEventListener('preorder-tracking-sync-warning', handler);
    window.addEventListener(DATA_REFRESHED_EVENT, onDataRefreshed);
    return () => {
      window.removeEventListener('preorder-tracking-sync-warning', handler);
      window.removeEventListener(DATA_REFRESHED_EVENT, onDataRefreshed);
    };
  }, [showToast]);
  return null;
};

const parsePublicTrackingRoute = (): { isTrackingRoute: boolean; token: string } => {
  if (typeof window === 'undefined') return { isTrackingRoute: false, token: '' };
  const pathname = window.location.pathname;
  if (!/^\/track(\/|$)/i.test(pathname)) {
    return { isTrackingRoute: false, token: '' };
  }
  const match = pathname.match(/^\/track\/([^/?#]+)/i);
  if (!match || !match[1]) return { isTrackingRoute: true, token: '' };
  try {
    return { isTrackingRoute: true, token: decodeURIComponent(match[1]).trim() };
  } catch {
    return { isTrackingRoute: true, token: match[1].trim() };
  }
};

// Helpers to inspect and clear cached auth/session markers
const hasCachedUserSession = (): boolean => {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean(
      localStorage.getItem('sat_user_session') ||
      localStorage.getItem('sat_otp_verified') === 'true' ||
      sessionStorage.getItem('sat_otp_verified') === 'true' ||
      localStorage.getItem('sat_active_uid')
    );
  } catch {
    return false;
  }
};

const clearCachedAuthSession = () => {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem('sat_otp_verified');
    localStorage.removeItem('sat_otp_verified');
    localStorage.removeItem('sat_user_session');
    localStorage.removeItem('sat_active_uid');
    localStorage.removeItem('sat_session_started_at');
  } catch {}
};

function AppContent() {
  const { showToast } = useToast();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [profileLoaded, setProfileLoaded] = useState<boolean>(false);
  const [profileLoadError, setProfileLoadError] = useState<string | null>(null);
  const [retryingProfile, setRetryingProfile] = useState<boolean>(false);
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState<string>('');
  const [isQuotaExceeded, setIsQuotaExceeded] = useState(false);
  const [circuitBreakerTrips, setCircuitBreakerTrips] = useState<CircuitBreakerTrip[]>(() =>
    getCircuitBreakerTrips()
  );
  const [breakerToastDismissed, setBreakerToastDismissed] = useState(false);
  const [breakerCopied, setBreakerCopied] = useState(false);

  const checkIfQuotaError = (err: any): boolean => {
    const msg = err?.message || String(err);
    const lowerMsg = msg.toLowerCase();
    return (
      lowerMsg.includes('quota limit exceeded') ||
      lowerMsg.includes('quota exceeded') ||
      lowerMsg.includes('free daily read units') ||
      lowerMsg.includes('resource-exhausted') ||
      lowerMsg.includes('resource_exhausted') ||
      lowerMsg.includes('over_quota') ||
      lowerMsg.includes('quota_exceeded')
    );
  };
  
  // App structure states (hydrate from local cache immediately for instant first paint)
  const [companySettings, setCompanySettings] = useState<CompanySettings | null>(() =>
    localStore.get<CompanySettings>('company_settings')
  );
  const [isOnboarding, setIsOnboarding] = useState(false);
  const [currentTab, setCurrentTab] = useState('dashboard');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('sat_sidebar_collapsed') === 'true';
    } catch {
      return false;
    }
  });
  const [showWelcomeTour, setShowWelcomeTour] = useState<boolean>(() => {
    try {
      return localStorage.getItem('sat_welcome_tour_dismissed') !== 'true';
    } catch {
      return false;
    }
  });

  // Applet Data States (instant hydration from localStore)
  const [products, setProducts] = useState<Product[]>(
    () => localStore.get<Product[]>('products_archived') || localStore.get<Product[]>('products_active') || []
  );
  const [hasFullCatalog, setHasFullCatalog] = useState<boolean>(() =>
    Boolean(localStore.get<Product[]>('products_archived'))
  );
  const [productBadgeCounts, setProductBadgeCounts] = useState<ProductBadgeCounts | null>(() =>
    localStore.get<ProductBadgeCounts>('products_badge_counts')
  );
  const [inventorySummary, setInventorySummary] = useState<InventoryDashboardSummary | null>(() =>
    localStore.get<InventoryDashboardSummary>('inventory_summary')
  );
  const [dashboardInventorySummary, setDashboardInventorySummary] = useState<DashboardInventorySummaryDoc | null>(() =>
    getCachedDashboardInventorySummary() ||
    localStore.get<DashboardInventorySummaryDoc>('dashboard_inventory_summary')
  );
  const [productsRefreshNonce, setProductsRefreshNonce] = useState(0);
  const [categories, setCategories] = useState<Category[]>(
    () => localStore.get<Category[]>('categories') || []
  );
  const [brands, setBrands] = useState<Brand[]>(
    () => localStore.get<Brand[]>('brands') || []
  );
  const [productColors, setProductColors] = useState<ProductColor[]>(
    () => localStore.get<ProductColor[]>('product_colors') || []
  );
  const [productModels, setProductModels] = useState<ProductModel[]>(
    () => localStore.get<ProductModel[]>('product_models') || []
  );
  const [rolePermissions, setRolePermissions] = useState<RolePermissionsMap | null>(() =>
    getCachedRolePermissionsSync()
  );
  const [rolePermissionsLoaded, setRolePermissionsLoaded] = useState<boolean>(() =>
    Boolean(getCachedRolePermissionsSync())
  );
  const [firebaseAuthed, setFirebaseAuthed] = useState<boolean>(() => Boolean(auth?.currentUser));
  const [dataLoading, setDataLoading] = useState(false);

  // Dynamic Sub-Brands Registry & Global Brand Scope Filter
  const [subBrands, setSubBrands] = useState<SubBrand[]>(() =>
    getRegistrySubBrandsSync(localStore.get<CompanySettings>('company_settings'))
  );
  const [globalBrandFilter, setGlobalBrandFilter] = useState<string>('ALL');

  // Public QR Invoice Verification state
  const [isPublicVerification, setIsPublicVerification] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const search = window.location.search || '';
      const hash = window.location.hash || '';
      const href = window.location.href || '';
      return (
        search.includes('verify_inv') ||
        search.includes('inv=') ||
        hash.includes('verify_inv') ||
        hash.includes('inv=') ||
        href.includes('verify_inv=') ||
        href.includes('?inv=')
      );
    }
    return false;
  });

  // Deep-linking search target states
  const [initialProductId, setInitialProductId] = useState<string | null>(null);
  const [initialOrderId, setInitialOrderId] = useState<string | null>(null);
  const [initialCustomerId, setInitialCustomerId] = useState<string | null>(null);
  const [selectedPreOrderId, setSelectedPreOrderId] = useState<string | null>(null);
  const [preOrderListPreset, setPreOrderListPreset] = useState<
    import('./types').PreOrderListFilterPreset | null
  >(null);
  const [preOrderCreateDirty, setPreOrderCreateDirty] = useState(false);
  const [pendingNavigation, setPendingNavigation] = useState<{
    tab: string;
    subAction?: string;
    initialId?: string | null;
  } | null>(null);

  // Sub-action passing & sidebar deep-link tracking
  const [currentSubAction, setCurrentSubAction] = useState<string | undefined>(undefined);
  const [initialProductAddMode, setInitialProductAddMode] = useState(false);
  const [productSubTab, setProductSubTab] = useState<ProductSubTab>('catalog');
  const [initialStockAction, setInitialStockAction] = useState('in');
  const [initialStockProductId, setInitialStockProductId] = useState('');
  const [initialOrderCreateMode, setInitialOrderCreateMode] = useState(false);
  const [usersSubTab, setUsersSubTab] = useState<'registry' | 'pending' | 'permissions'>('registry');
  const [pendingUsersCount, setPendingUsersCount] = useState<number>(0);
  const [pendingUsersLoaded, setPendingUsersLoaded] = useState<boolean>(false);
  const [pendingPreOrderVerificationsCount, setPendingPreOrderVerificationsCount] = useState<number>(0);

  const subBrandsSeededUidRef = useRef<string | null>(null);

  const [showClearDataModal, setShowClearDataModal] = useState(false);
  const [clearDataPassword, setClearDataPassword] = useState('');
  const [clearDataOtp, setClearDataOtp] = useState('');
  const [generatedClearDataOtp, setGeneratedClearDataOtp] = useState<string | null>(null);
  const [otpExpiryTime, setOtpExpiryTime] = useState<number | null>(null);
  const [clearDataOtpAttempts, setClearDataOtpAttempts] = useState<number>(0);
  const [isSendingClearDataOtp, setIsSendingClearDataOtp] = useState(false);
  const [clearDataOtpCountdown, setClearDataOtpCountdown] = useState(0);
  const [clearDataOtpSuccessMsg, setClearDataOtpSuccessMsg] = useState('');
  const [showClearPassword, setShowClearPassword] = useState(false);
  const [clearingDataError, setClearingDataError] = useState('');
  const [isClearingData, setIsClearingData] = useState(false);

  // OTP Resend Countdown Timer
  useEffect(() => {
    let timer: any;
    if (clearDataOtpCountdown > 0) {
      timer = setInterval(() => {
        setClearDataOtpCountdown(prev => (prev > 0 ? prev - 1 : 0));
      }, 1000);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [clearDataOtpCountdown]);

  const [isMigratingBarcodes, setIsMigratingBarcodes] = useState(false);
  const [migrationResult, setMigrationResult] = useState<string | null>(null);

  const [isMigratingCustomerIds, setIsMigratingCustomerIds] = useState(false);
  const [customerIdMigrationResult, setCustomerIdMigrationResult] = useState<string | null>(null);

  const [pendingManualTool, setPendingManualTool] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    run: () => Promise<void>;
  } | null>(null);

  const executeMigrateCustomerIds = async () => {
    setIsMigratingCustomerIds(true);
    setCustomerIdMigrationResult(null);
    try {
      const { migrateExistingCustomerIds } = await import('./firebase/db');
      const res = await migrateExistingCustomerIds();
      if (res) {
        setCustomerIdMigrationResult(`Successfully assigned Customer IDs to ${res.totalMigrated} existing customer(s). Next counter is at CUS-${String(res.nextCounter + 1).padStart(4, '0')}.`);
      } else {
        setCustomerIdMigrationResult('Migration complete. All existing customers already have Customer IDs.');
      }
    } catch (err: any) {
      console.error('Customer ID Migration error:', err);
      setCustomerIdMigrationResult(`Migration failed: ${err.message || 'Error occurred'}`);
    } finally {
      setIsMigratingCustomerIds(false);
    }
  };

  const handleMigrateCustomerIds = () => {
    setPendingManualTool({
      title: 'Migrate Customer IDs',
      message: 'This migration will read about 100–500 documents (all customer records) and update any missing sequential IDs.',
      confirmLabel: 'Confirm & Run',
      run: executeMigrateCustomerIds,
    });
  };

  const [isMigratingInvoices, setIsMigratingInvoices] = useState(false);
  const [invoiceMigrationResult, setInvoiceMigrationResult] = useState<string | null>(null);

  const executeMigrateInvoices = async () => {
    setIsMigratingInvoices(true);
    setInvoiceMigrationResult(null);
    try {
      const { migrateExistingInvoices } = await import('./firebase/db');
      const res = await migrateExistingInvoices();
      if (res && res.totalMigrated > 0) {
        setInvoiceMigrationResult(`Successfully updated ${res.totalMigrated} legacy invoice(s) with required fields.`);
      } else {
        setInvoiceMigrationResult('All existing invoices are already up to date.');
      }
    } catch (err: any) {
      console.error('Invoice migration error:', err);
      setInvoiceMigrationResult(`Migration failed: ${err.message || 'Error occurred'}`);
    } finally {
      setIsMigratingInvoices(false);
    }
  };

  const handleMigrateInvoices = () => {
    setPendingManualTool({
      title: 'Migrate Legacy Invoices',
      message: 'This migration will read about 100–500 documents (invoice records) and backfill missing fields.',
      confirmLabel: 'Confirm & Run',
      run: executeMigrateInvoices,
    });
  };

  // Listen to Auth State, Global Quota Exceeded, and Firestore Circuit Breaker events
  useEffect(() => {
    const handleQuotaEvent = (e: Event) => {
      console.warn("Global Quota Event Received:", e);
      setIsQuotaExceeded(true);
    };
    const handleBreakerEvent = () => {
      setCircuitBreakerTrips(getCircuitBreakerTrips());
      setBreakerToastDismissed(false);
      setBreakerCopied(false);
    };
    window.addEventListener('firestore-quota-exceeded', handleQuotaEvent);
    window.addEventListener('sat-firestore-circuit-breaker', handleBreakerEvent);
    return () => {
      window.removeEventListener('firestore-quota-exceeded', handleQuotaEvent);
      window.removeEventListener('sat-firestore-circuit-breaker', handleBreakerEvent);
    };
  }, []);

  // Global Keyboard Shortcut Manager: Ctrl+K for search, Esc to close modals/drawers, Enter for primary form submissions
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('open-global-search'));
      }
      if (e.key === 'Escape') {
        window.dispatchEvent(new CustomEvent('close-all-modals'));
      }
      if (e.key === 'Enter' && e.target instanceof HTMLElement) {
        if (e.target.tagName === 'INPUT' && e.target.getAttribute('type') !== 'submit') {
          const form = e.target.closest('form');
          if (form) {
            const submitBtn = form.querySelector('button[type="submit"]') as HTMLButtonElement;
            if (submitBtn && !submitBtn.disabled) {
              // Form submission handled or triggered
            }
          }
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);


  const [publicTrackingRoute, setPublicTrackingRoute] = useState<{
    isTrackingRoute: boolean;
    token: string;
  }>(() => parsePublicTrackingRoute());

  const resolveAuthenticatedProfile = async (
    firebaseUser: User,
    isMountedRef: { current: boolean }
  ) => {
    setFirebaseAuthed(true);
    setAuthReady(true);
    setProfileLoadError(null);

    // Check device-bound OTP verified marker BEFORE hitting Firestore so password-only
    // pre-OTP sign-in transitions in SplashAndAuth do not trigger duplicate profile reads.
    let isOtpVerified = false;
    try {
      const otpFlag =
        sessionStorage.getItem('sat_otp_verified') === 'true' ||
        localStorage.getItem('sat_otp_verified') === 'true';
      const verifiedUid = localStorage.getItem('sat_active_uid');
      isOtpVerified = otpFlag && (!verifiedUid || verifiedUid === firebaseUser.uid);
    } catch {}

    if (!isOtpVerified) {
      if (!isMountedRef.current) return;
      setUser(null);
      setProfileLoaded(false);
      setProfileLoadError(null);
      setAuthChecking(false);
      return;
    }

    let profile: UserProfile | null = null;
    let firestoreError: any = null;

    try {
      profile = await getUserProfile(firebaseUser.uid, { strictFirestore: true });
    } catch (profileErr: any) {
      if (checkIfQuotaError(profileErr)) {
        setIsQuotaExceeded(true);
      }
      firestoreError = profileErr;
      console.warn('App: Strict UID profile lookup failed:', profileErr);
    }

    // Fallback: Resolve legacy/migrated profile by email only when strict lookup succeeded with null
    if (!profile && !firestoreError && firebaseUser.email) {
      try {
        profile = await findUserProfileByEmail(firebaseUser.email);
        if (profile && profile.id !== firebaseUser.uid) {
          const healedProfile = { ...profile, id: firebaseUser.uid };
          try {
            await createUserProfile(firebaseUser.uid, healedProfile);
            profile = (await getUserProfile(firebaseUser.uid, { strictFirestore: true })) || healedProfile;
          } catch (e) {
            console.warn('Could not self-heal profile UID:', e);
          }
        }
      } catch (emailErr: any) {
        if (checkIfQuotaError(emailErr)) {
          setIsQuotaExceeded(true);
        }
        firestoreError = emailErr;
      }
    }

    if (
      !firestoreError &&
      isPermanentSuperAdminEmail(firebaseUser.email) &&
      !hasPermanentSuperAdminSyncedThisSession(firebaseUser.uid)
    ) {
      if (!profile || profile.role !== 'superadmin' || profile.active !== true || profile.status !== 'approved') {
        try {
          const ensured = await ensurePermanentSuperAdminProfile(
            firebaseUser.uid,
            firebaseUser.email,
            firebaseUser.displayName || profile?.name
          );
          if (ensured) {
            profile = ensured;
          }
        } catch (superErr: any) {
          if (checkIfQuotaError(superErr)) {
            setIsQuotaExceeded(true);
          }
          firestoreError = superErr;
        }
      }
    }

    if (!isMountedRef.current) return;

    // Fail closed if Firestore is unreachable: NEVER assume any role or grant access
    if (firestoreError && !profile) {
      setUser(null);
      setProfileLoaded(false);
      setProfileLoadError(
        checkIfQuotaError(firestoreError)
          ? 'Firestore quota limit exceeded. Please retry in a moment or check Firebase billing.'
          : firestoreError?.message || 'Unable to verify your user profile from Firestore. Please check your connection and retry.'
      );
      return;
    }

    if (!profile) {
      console.warn('App: Firebase Auth user has no Firestore profile document. Signing out cleanly.');
      const hadCache = hasCachedUserSession();
      clearCachedAuthSession();
      dbCache.clearAll();
      try { await signOut(auth); } catch {}
      if (!isMountedRef.current) return;
      setUser(null);
      setFirebaseAuthed(false);
      setProfileLoaded(false);
      setProfileLoadError(null);
      setCompanySettings(null);
      setIsOnboarding(false);
      if (hadCache) {
        setSessionExpiredMessage('Session expired, please log in again');
      }
      return;
    }

    // Safety Check: Suspended Account
    if (profile.active === false && profile.role !== 'superadmin') {
      console.warn('App: Attempted access by suspended account:', profile.email);
      await handleLogout();
      return;
    }

    // Validate session revocation ONLY when this browser recorded a prior session start timestamp
    try {
      const startedAtRaw = localStorage.getItem('sat_session_started_at');
      const startedAt = startedAtRaw ? Number(startedAtRaw) : 0;
      if (
        typeof profile.sessionsRevokedAt === 'number' &&
        Number.isFinite(profile.sessionsRevokedAt) &&
        startedAt > 0 &&
        startedAt < profile.sessionsRevokedAt
      ) {
        console.warn('App: Session was revoked from another device. Signing out.');
        clearCachedAuthSession();
        dbCache.clearAll();
        try { await signOut(auth); } catch {}
        if (!isMountedRef.current) return;
        setUser(null);
        setFirebaseAuthed(false);
        setProfileLoaded(false);
        setProfileLoadError(null);
        setCompanySettings(null);
        setIsOnboarding(false);
        setSessionExpiredMessage('Session expired, please log in again');
        return;
      }
      if (!startedAtRaw) {
        localStorage.setItem('sat_session_started_at', String(Date.now()));
      }
    } catch {}

    try {
      sessionStorage.setItem('sat_otp_verified', 'true');
      localStorage.setItem('sat_otp_verified', 'true');
      localStorage.setItem('sat_active_uid', firebaseUser.uid);
      localStorage.setItem('sat_user_session', JSON.stringify(profile));
    } catch {}

    if (!isMountedRef.current) return;
    setSessionExpiredMessage('');
    setProfileLoadError(null);
    setUser(profile);
    setProfileLoaded(true);

    const cachedSettings = localStore.get<CompanySettings>('company_settings');
    if (cachedSettings?.imageHosting) {
      setActiveImageHostingSettings(cachedSettings.imageHosting);
    }
    if (cachedSettings?.onboarded) {
      setCompanySettings(cachedSettings);
      setIsOnboarding(false);
      setAuthChecking(false);
      // Singleton onSnapshot listener on settings/company refreshes settings & checks dataEpoch (0 extra reads)
    } else {
      try {
        const settings = await getCompanySettings();
        if (!isMountedRef.current) return;
        if (settings && settings.onboarded) {
          setCompanySettings(settings);
          setIsOnboarding(false);
        } else {
          setIsOnboarding(true);
        }
      } catch (settingsErr: any) {
        if (checkIfQuotaError(settingsErr)) {
          setIsQuotaExceeded(true);
        }
        throw settingsErr;
      }
    }
  };

  const handleRetryProfileLoad = async () => {
    if (!auth?.currentUser) {
      setProfileLoadError(null);
      return;
    }
    setRetryingProfile(true);
    try {
      await resolveAuthenticatedProfile(auth.currentUser, { current: true });
    } catch (err: any) {
      setProfileLoadError(err?.message || 'Unable to load your profile. Please check your connection and retry.');
    } finally {
      setRetryingProfile(false);
    }
  };

  useEffect(() => {
    // Public customer tracking route /track/:token executes ZERO auth listeners or ERP fetches
    if (publicTrackingRoute.isTrackingRoute) {
      setAuthChecking(false);
      return;
    }

    const isMountedRef = { current: true };
    
    if (!isFirebaseConfigured) {
      clearCachedAuthSession();
      setAuthChecking(false);
      return;
    }

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!isMountedRef.current) return;

      try {
        if (firebaseUser) {
          await resolveAuthenticatedProfile(firebaseUser, isMountedRef);
        } else {
          // Firebase Auth user is null: NEVER restore a cached local session without auth.currentUser.
          if (!isMountedRef.current) return;
          const hadCachedSession = hasCachedUserSession();
          if (hadCachedSession) {
            console.warn('App: Cached session found while Firebase Auth user is null. Clearing stale cache.');
          }
          unsubscribeCompanySettingsForEpoch();
          clearCachedAuthSession();
          dbCache.clearAll();
          resetDashboardLoaderCache();
          setFirebaseAuthed(false);
          setProfileLoaded(false);
          setProfileLoadError(null);
          setAuthReady(true);
          setUser(null);
          setCompanySettings(null);
          setIsOnboarding(false);
          if (hadCachedSession) {
            setSessionExpiredMessage('Session expired, please log in again');
          }
          if (auth?.currentUser) {
            try {
              await signOut(auth);
            } catch {}
          }
        }
      } catch (err: any) {
        if (checkIfQuotaError(err)) {
          console.warn('Info: Quota Exceeded in onAuthStateChanged:', err);
          setIsQuotaExceeded(true);
          if (auth?.currentUser && isMountedRef.current) {
            setProfileLoadError('Firestore quota limit exceeded. Please try again shortly.');
          }
        } else {
          console.error('Error in onAuthStateChanged:', err);
          if (auth?.currentUser && isMountedRef.current) {
            setProfileLoadError(err?.message || 'Database unreachable while verifying your session.');
          } else {
            const hadCache = hasCachedUserSession();
            clearCachedAuthSession();
            dbCache.clearAll();
            if (!isMountedRef.current) return;
            setFirebaseAuthed(false);
            setProfileLoaded(false);
            setAuthReady(true);
            setUser(null);
            setCompanySettings(null);
            setIsOnboarding(false);
            if (hadCache) {
              setSessionExpiredMessage('Session expired, please log in again');
            }
          }
        }
      } finally {
        if (isMountedRef.current) {
          setAuthReady(true);
          setAuthChecking(false);
        }
      }
    });

    return () => {
      isMountedRef.current = false;
      unsubscribe();
      unsubscribeCompanySettingsForEpoch();
    };
  }, [publicTrackingRoute.isTrackingRoute]);

  // Single live listener on settings/company for reactive settings + Data Epoch cache invalidation
  // (1 read on attach, 1 read per server change, 0 when idle; unsubscribed on logout)
  useEffect(() => {
    if (publicTrackingRoute.isTrackingRoute || !firebaseAuthed || !profileLoaded || !user?.id) {
      return;
    }
    const unsub = subscribeCompanySettingsForEpoch(
      (settings) => {
        setCompanySettings(settings);
        setIsOnboarding(!settings.onboarded);
      },
      (settingsErr: any) => {
        if (checkIfQuotaError(settingsErr)) {
          setIsQuotaExceeded(true);
        }
      }
    );
    return () => {
      unsub();
    };
  }, [publicTrackingRoute.isTrackingRoute, firebaseAuthed, profileLoaded, user?.id]);

  // Keep App-level inventory summary synced with transactional dashboard_summary/inventory updates (0 extra reads)
  useEffect(() => {
    return onDashboardInventorySummaryChange((summaryDoc) => {
      setDashboardInventorySummary(summaryDoc);
      if (summaryDoc) {
        localStore.set('dashboard_inventory_summary', summaryDoc);
      }
    });
  }, []);

  // Immediately clear in-memory business state when Business Reset finishes in this tab
  useEffect(() => {
    const onResetCleared = () => {
      setProducts([]);
      setHasFullCatalog(false);
      setProductBadgeCounts(null);
      setInventorySummary(null);
      setDashboardInventorySummary(null);
      setProductsRefreshNonce((n) => n + 1);
    };
    window.addEventListener('sat:business-reset-cleared', onResetCleared);
    return () => window.removeEventListener('sat:business-reset-cleared', onResetCleared);
  }, []);

  // Surgical state mutators (used after saves instead of full-app re-fetches)
  const handleProductMutated = (product: Product, action: 'upsert' | 'remove') => {
    if (!product?.id) return;
    setProducts((prev) => {
      if (prev.length === 0 && !hasFullCatalog) return prev;
      if (action === 'remove') {
        return prev.filter((p) => p.id !== product.id);
      }
      const idx = prev.findIndex((p) => p.id === product.id);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = product;
        return next;
      }
      return [product, ...prev];
    });
  };

  const handleCategoryMutated = (
    category: Category,
    action: 'upsert' | 'remove',
    extraRemovedIds?: string[]
  ) => {
    if (!category?.id) return;
    setCategories((prev) => {
      if (action === 'remove') {
        const removeSet = new Set<string>([category.id, ...(extraRemovedIds || [])]);
        return prev.filter((c) => !removeSet.has(c.id));
      }
      const idx = prev.findIndex((c) => c.id === category.id);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = { ...next[idx], ...category };
        return next;
      }
      return [...prev, category];
    });
  };

  const handleBrandMutated = (brand: Brand, action: 'upsert' | 'remove') => {
    if (!brand?.id) return;
    setBrands((prev) => {
      if (action === 'remove') {
        return prev.filter((b) => b.id !== brand.id);
      }
      const idx = prev.findIndex((b) => b.id === brand.id);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = { ...next[idx], ...brand };
        return next;
      }
      return [...prev, brand];
    });
  };

  const handleColorMutated = (color: ProductColor, action: 'upsert' | 'remove') => {
    if (!color?.id) return;
    const cleanColor: ProductColor = { id: color.id, name: color.name };
    setProductColors((prev) => {
      if (action === 'remove') {
        return prev.filter((c) => c.id !== cleanColor.id);
      }
      const idx = prev.findIndex((c) => c.id === cleanColor.id);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = cleanColor;
        return next;
      }
      return [...prev, cleanColor];
    });
  };

  const handleModelMutated = (model: ProductModel, action: 'upsert' | 'remove') => {
    if (!model?.id) return;
    setProductModels((prev) => {
      if (action === 'remove') {
        return prev.filter((m) => m.id !== model.id);
      }
      const idx = prev.findIndex((m) => m.id === model.id);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = { ...next[idx], ...model };
        return next;
      }
      return [...prev, model];
    });
  };

  // Explicit user Refresh ONLY: reloads solely the current screen's data (never the full startup batch)
  const refreshAppDataInFlightRef = useRef<Promise<void> | null>(null);
  const refreshApplicationData = (
    forceRefresh: boolean = true,
    scope?: { tab?: string; subTab?: string; skipProductsBump?: boolean }
  ): Promise<void> => {
    if (refreshAppDataInFlightRef.current) {
      return refreshAppDataInFlightRef.current;
    }
    const targetTab = scope?.tab ?? currentTab;
    const targetSubTab = scope?.subTab ?? productSubTab;

    const run = (async () => {
      setDataLoading(true);
      try {
        if (targetTab === 'products') {
          const dbMod = await import('./firebase/db');
          if (targetSubTab === 'categories') {
            const catsList = await dbMod.getCategories(forceRefresh);
            if (catsList) setCategories(catsList);
          } else if (targetSubTab === 'brands') {
            const brandsList = await dbMod.getBrands(forceRefresh);
            if (brandsList) setBrands(brandsList);
          } else if (targetSubTab === 'attributes') {
            const [colorsList, modelsList] = await Promise.all([
              dbMod.getProductColors(forceRefresh),
              dbMod.getProductModels(forceRefresh),
            ]);
            if (colorsList) setProductColors(colorsList);
            if (modelsList) setProductModels(modelsList);
          } else {
            if (!scope?.skipProductsBump) {
              setProductsRefreshNonce((prev) => prev + 1);
            }
            await loadDashboardInventorySummaryOnce(forceRefresh).catch(() => null);
          }
        } else if (targetTab === 'dashboard') {
          await loadDashboardInventorySummaryOnce(forceRefresh).catch(() => null);
        } else if (targetTab === 'users') {
          if (user?.role === 'superadmin' && usersSubTab === 'pending') {
            const pendingUsers = await getPendingApprovalUsers(25, forceRefresh);
            setPendingUsersCount(pendingUsers.length);
            setPendingUsersLoaded(true);
            syncCachedPendingSignupsCount(pendingUsers.length);
            void reconcilePendingSignupsCountInTxn(pendingUsers.length, user?.id).catch(() => null);
          }
        } else if (
          targetTab === 'preorder_overview' ||
          targetTab === 'preorder_list' ||
          targetTab === 'preorder_payments'
        ) {
          if (hasPermission(user, rolePermissions, 'preOrderView')) {
            const stats = await getPreOrderStatsSummary({ forceRefresh });
            setPendingPreOrderVerificationsCount(stats?.pendingPaymentCount || 0);
          }
        } else {
          await loadDashboardInventorySummaryOnce(forceRefresh).catch(() => null);
        }
      } catch (error: any) {
        console.warn("Firestore access error in refreshApplicationData:", error);
        if (checkIfQuotaError(error)) {
          setIsQuotaExceeded(true);
        }
        if (isBreakerOrQuotaStopError(error)) {
          setCircuitBreakerTrips(getCircuitBreakerTrips());
        }
      } finally {
        setDataLoading(false);
        refreshAppDataInFlightRef.current = null;
      }
    })();
    refreshAppDataInFlightRef.current = run;
    return run;
  };

  // Sync in-memory user & caches after profile/theme/photo save with 0 extra Firestore reads
  const refreshUserProfile = async (patch?: Partial<UserProfile>) => {
    if (!user?.id) return;
    const cached = localStore.get<UserProfile>('user_' + user.id);
    const baseProfile = cached && cached.id === user.id ? cached : user;
    const nextProfile: UserProfile = stripPasswordFields({
      ...baseProfile,
      ...(patch || {}),
      id: user.id,
    });
    setUser(nextProfile);
    localStore.set('user_' + user.id, nextProfile);
    upsertUserInCache(nextProfile);
    try {
      localStorage.setItem('sat_user_session', JSON.stringify(nextProfile));
    } catch {}
  };

  const isWorkspaceReady = Boolean(
    !publicTrackingRoute.isTrackingRoute &&
      authReady &&
      user &&
      firebaseAuthed &&
      profileLoaded &&
      !isOnboarding
  );

  // Load dynamic subBrands registry once from localStorage/TTL cache (no live listener or seed scan)
  useEffect(() => {
    if (!isWorkspaceReady || !user?.id) {
      return;
    }
    let mounted = true;
    if (subBrandsSeededUidRef.current !== user.id) {
      subBrandsSeededUidRef.current = user.id;
      getSubBrands({ companySettings })
        .then((list) => {
          if (mounted && list?.length) setSubBrands(list);
        })
        .catch(() => {});
    }
    return () => {
      mounted = false;
    };
  }, [isWorkspaceReady, user?.id]);

  // Keep globalBrandFilter synchronized with user permissions and localStorage
  useEffect(() => {
    if (!user?.id) return;
    const isAdminUser =
      user.role === 'superadmin' || user.role === 'admin' || (user.role as string) === 'super_admin';
    const activeSelling = getSellingSubBrands(subBrands, { includeInactive: false, companySettings });
    const allowedIds = getUserAllowedSubBrandIds(user, subBrands, { companySettings });
    const storageKey = `sat_brand_filter_${user.id}`;
    let saved = 'ALL';
    try {
      saved = localStorage.getItem(storageKey) || 'ALL';
    } catch {}

    if (!isAdminUser && allowedIds.length === 1) {
      setGlobalBrandFilter(allowedIds[0]);
      return;
    }

    if (saved === 'LEGACY_SAT') {
      setGlobalBrandFilter(isAdminUser ? 'LEGACY_SAT' : 'ALL');
      return;
    }

    const code = normalizeSubBrandCode(saved);
    if (code && code !== 'ALL' && !isLegacySatCode(code)) {
      const valid = activeSelling.some((sb) => sb.shortCode === code) && (isAdminUser || allowedIds.includes(code));
      if (valid) {
        setGlobalBrandFilter(code);
        return;
      }
    }
    setGlobalBrandFilter('ALL');
  }, [user?.id, user?.role, user?.subBrandAccess, subBrands, companySettings]);

  const handleGlobalBrandFilterChange = (nextFilter: string) => {
    setGlobalBrandFilter(nextFilter);
    if (user?.id) {
      try {
        localStorage.setItem(`sat_brand_filter_${user.id}`, nextFilter);
      } catch {}
    }
  };

  const loadedLookupsRef = useRef<{
    categories: boolean;
    brands: boolean;
    colors: boolean;
    models: boolean;
  }>({ categories: false, brands: false, colors: false, models: false });

  useEffect(() => {
    if (isWorkspaceReady && user) {
      perfMarkDashboardVisible();
      let cancelled = false;

      // Load only role permissions and summary badge doc on login; catalog lookups load lazily per screen.
      Promise.all([
        getRolePermissions(),
        currentTab !== 'dashboard'
          ? loadDashboardInventorySummaryOnce(false).catch((err) => {
              if (isBreakerOrQuotaStopError(err)) throw err;
              return null;
            })
          : Promise.resolve(getCachedDashboardInventorySummary()),
      ])
        .then(([perms, invSummaryDoc]) => {
          if (cancelled) return;
          setRolePermissions(perms);
          setRolePermissionsLoaded(true);
          if (invSummaryDoc) setDashboardInventorySummary(invSummaryDoc);
        })
        .catch((err) => {
          if (isBreakerOrQuotaStopError(err)) {
            setCircuitBreakerTrips(getCircuitBreakerTrips());
          }
          if (!cancelled) setRolePermissionsLoaded(true);
        });

      return () => {
        cancelled = true;
      };
    }
  }, [isWorkspaceReady, user?.id]);

  // Lazy-load catalog lookup tables (30-min TTL cached) only when a screen/form requiring them opens.
  useEffect(() => {
    if (!isWorkspaceReady || !user) return;
    const needCategories = [
      'products',
      'preorder_create',
      'preorder_list',
      'preorder_payments',
      'preorder_suppliers',
      'preorder_tracking',
      'preorder_links',
    ].includes(currentTab);
    const needBrands = ['products', 'preorder_list', 'preorder_payments'].includes(currentTab);
    const needColorsModels = currentTab === 'products';

    const fetchCategories = needCategories && !loadedLookupsRef.current.categories;
    const fetchBrands = needBrands && !loadedLookupsRef.current.brands;
    const fetchColors = needColorsModels && !loadedLookupsRef.current.colors;
    const fetchModels = needColorsModels && !loadedLookupsRef.current.models;

    if (!fetchCategories && !fetchBrands && !fetchColors && !fetchModels) return;

    let cancelled = false;
    import('./firebase/db')
      .then((dbMod) => {
        if (cancelled) return;
        const tasks: Array<Promise<void>> = [];
        if (fetchCategories) {
          loadedLookupsRef.current.categories = true;
          tasks.push(
            dbMod
              .getCategories()
              .then((cats) => {
                if (!cancelled && cats) setCategories(cats);
              })
              .catch(() => {
                loadedLookupsRef.current.categories = false;
              })
          );
        }
        if (fetchBrands) {
          loadedLookupsRef.current.brands = true;
          tasks.push(
            dbMod
              .getBrands()
              .then((brs) => {
                if (!cancelled && brs) setBrands(brs);
              })
              .catch(() => {
                loadedLookupsRef.current.brands = false;
              })
          );
        }
        if (fetchColors) {
          loadedLookupsRef.current.colors = true;
          tasks.push(
            dbMod
              .getProductColors()
              .then((cols) => {
                if (!cancelled && cols) setProductColors(cols);
              })
              .catch(() => {
                loadedLookupsRef.current.colors = false;
              })
          );
        }
        if (fetchModels) {
          loadedLookupsRef.current.models = true;
          tasks.push(
            dbMod
              .getProductModels()
              .then((mods) => {
                if (!cancelled && mods) setProductModels(mods);
              })
              .catch(() => {
                loadedLookupsRef.current.models = false;
              })
          );
        }
        void Promise.all(tasks);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [isWorkspaceReady, user?.id, currentTab]);

  // Handle Auth success from Login Screen
  const handleAuthSuccess = async (profile: UserProfile) => {
    if (isFirebaseConfigured && !auth?.currentUser) {
      console.warn('App: Blocked handleAuthSuccess because Firebase Auth currentUser is null.');
      clearCachedAuthSession();
      setUser(null);
      setFirebaseAuthed(false);
      setProfileLoaded(false);
      setSessionExpiredMessage('Session expired, please log in again');
      return;
    }

    const effectiveProfile =
      auth?.currentUser?.uid && profile.id !== auth.currentUser.uid
        ? { ...profile, id: auth.currentUser.uid }
        : profile;
    try {
      sessionStorage.setItem('sat_otp_verified', 'true');
      localStorage.setItem('sat_otp_verified', 'true');
      if (auth?.currentUser?.uid) {
        localStorage.setItem('sat_active_uid', auth.currentUser.uid);
      }
      localStorage.setItem('sat_session_started_at', String(Date.now()));
      localStorage.setItem('sat_user_session', JSON.stringify(effectiveProfile));
      
      // Track login in background when Firebase Auth session is active
      if (auth?.currentUser) {
        void addLoginHistory(effectiveProfile.id, {
          timestamp: Date.now(),
          userAgent: navigator.userAgent,
          platform: navigator.platform,
          status: 'success',
        }).catch(() => {});
      }
    } catch (e) {}
    setSessionExpiredMessage('');
    setFirebaseAuthed(Boolean(auth?.currentUser));
    setProfileLoaded(true);
    setAuthReady(true);
    setUser(effectiveProfile);

    const cachedSettings = localStore.get<CompanySettings>('company_settings');
    if (cachedSettings?.onboarded) {
      setCompanySettings(cachedSettings);
      setIsOnboarding(false);
      // Singleton onSnapshot listener refreshes companySettings & checks dataEpoch (0 extra reads)
      void getRolePermissions()
        .then((perms) => {
          setRolePermissions(perms);
          setRolePermissionsLoaded(true);
        })
        .catch(() => {});
      return;
    }

    try {
      const [settings, perms] = await Promise.all([
        getCompanySettings(),
        getRolePermissions().catch(() => null),
      ]);
      if (perms) {
        setRolePermissions(perms);
        setRolePermissionsLoaded(true);
      }
      if (settings && settings.onboarded) {
        setCompanySettings(settings);
        setIsOnboarding(false);
      } else {
        setIsOnboarding(true);
      }
    } catch (error: any) {
      if (checkIfQuotaError(error)) {
        setIsQuotaExceeded(true);
      } else {
        setIsOnboarding(true);
      }
    }
  };

  // Handle Onboarding Completion
  const handleOnboardingComplete = (settings: CompanySettings) => {
    setCompanySettings(settings);
    setIsOnboarding(false);
  };

  // Handle Logout
  const handleLogout = async () => {
    unsubscribeCompanySettingsForEpoch();
    clearCachedAuthSession();
    dbCache.clearAll();
    resetDashboardLoaderCache();
    try {
      await signOut(auth);
    } catch (e) {}
    setFirebaseAuthed(false);
    setProfileLoaded(false);
    setSessionExpiredMessage('');
    setUser(null);
    setRolePermissions(null);
    setRolePermissionsLoaded(false);
    setCompanySettings(null);
    setIsOnboarding(false);
    setCurrentTab('dashboard');
    setCurrentSubAction(undefined);
    setPendingUsersCount(0);
    setPendingUsersLoaded(false);
    setPendingPreOrderVerificationsCount(0);
  };

  const REMOVED_FINANCE_TABS = new Set([
    'accounting',
    'financials',
    'finance_summary',
    'reports',
    'monthly_reports',
  ]);
  const REMOVED_PREORDER_TABS = new Set([
    'preorder_reminders',
    'preorder_reports',
    'preorder_help',
  ]);
  const SUPERADMIN_ONLY_TABS = new Set([
    'settings',
    'finance',
    'fin_accounts',
    'fin_transactions',
    'fin_income_expense',
    'fin_sales',
    'fin_courier',
    'fin_customer_due',
    'fin_opening',
    'fin_settings',
  ]);
  const isUserSuperAdmin = user?.role === 'superadmin' || (user?.role as string) === 'super_admin';
  const isUserStaff = user?.role === 'staff';

  useEffect(() => {
    const handlePopState = () => {
      setPublicTrackingRoute(parsePublicTrackingRoute());
      const parsedFin = parseFinanceRouteFromUrl();
      if (parsedFin) {
        if (isUserSuperAdmin && hasPermission(user, rolePermissions, 'finView')) {
          saveLastOpenedFinanceTab(parsedFin.tabId);
          perfSetScreen(parsedFin.tabId);
          setMeterScreen(parsedFin.tabId);
          setCurrentTab(parsedFin.tabId);
          setCurrentSubAction(undefined);
        } else if (user) {
          clearFinanceBrowserUrlIfActive('dashboard');
          setCurrentTab('dashboard');
          setCurrentSubAction(undefined);
        }
      } else {
        const histTab = window.history.state?.tab;
        if (typeof histTab === 'string' && !histTab.startsWith('fin_') && histTab !== 'finance') {
          setCurrentTab(histTab);
          setCurrentSubAction(undefined);
        } else if (currentTab.startsWith('fin_')) {
          setCurrentTab('dashboard');
          setCurrentSubAction(undefined);
        }
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [user, isUserSuperAdmin, rolePermissions, currentTab]);

  const sidebarBadges: SidebarBadgeCounts = useMemo(() => {
    const outOfStockCount = hasFullCatalog
      ? products.filter(
          (p) => !p.archived && (p.stockStatus === 'out_of_stock' || getProductAvailableStock(p) <= 0)
        ).length
      : (dashboardInventorySummary?.outOfStockCount ??
        productBadgeCounts?.outOfStockCount ??
        inventorySummary?.outOfStockCount ??
        products.filter(
          (p) => !p.archived && (p.stockStatus === 'out_of_stock' || getProductAvailableStock(p) <= 0)
        ).length);
    const archiveCount = hasFullCatalog
      ? products.filter((p) => p.archived).length
      : (dashboardInventorySummary?.archiveCount ??
        productBadgeCounts?.archiveCount ??
        products.filter((p) => p.archived).length);
    const pendingProductsCount = hasFullCatalog
      ? products.filter((p) => !p.archived && p.status === 'pending_review').length
      : (dashboardInventorySummary?.pendingProductsCount ??
        productBadgeCounts?.pendingProductsCount ??
        products.filter((p) => !p.archived && p.status === 'pending_review').length);
    const deletionRequestsCount = hasFullCatalog
      ? products.filter((p) => p.deletionStatus === 'pending_approval').length
      : (dashboardInventorySummary?.deletionRequestsCount ??
        productBadgeCounts?.deletionRequestsCount ??
        products.filter((p) => p.deletionStatus === 'pending_approval').length);
    return {
      outOfStockCount,
      archiveCount,
      pendingProductsCount,
      deletionRequestsCount,
      pendingPreOrderVerificationsCount,
      pendingUsersCount,
    };
  }, [
    products,
    hasFullCatalog,
    dashboardInventorySummary,
    productBadgeCounts,
    inventorySummary,
    pendingPreOrderVerificationsCount,
    pendingUsersCount,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined' || !user) return;
    try {
      const url = new URL(window.location.href);
      const queryTab = (url.searchParams.get('tab') || url.searchParams.get('page') || '').trim().toLowerCase();
      const hashTab = (window.location.hash || '').replace(/^#\/?/, '').split('?')[0].trim().toLowerCase();
      const pathSeg = (window.location.pathname || '').replace(/^\/+/, '').split('/')[0].trim().toLowerCase();
      if (
        REMOVED_FINANCE_TABS.has(queryTab) ||
        REMOVED_FINANCE_TABS.has(hashTab) ||
        REMOVED_FINANCE_TABS.has(pathSeg)
      ) {
        url.searchParams.delete('tab');
        url.searchParams.delete('page');
        url.hash = '';
        if (REMOVED_FINANCE_TABS.has(pathSeg)) {
          url.pathname = '/';
        }
        window.history.replaceState({}, '', url.pathname + url.search);
        setCurrentTab('dashboard');
        setCurrentSubAction(undefined);
        showToast('Finance section was removed', 'info');
        return;
      }

      if (
        REMOVED_PREORDER_TABS.has(queryTab) ||
        REMOVED_PREORDER_TABS.has(hashTab) ||
        REMOVED_PREORDER_TABS.has(pathSeg)
      ) {
        url.searchParams.delete('tab');
        url.searchParams.delete('page');
        url.hash = '';
        if (REMOVED_PREORDER_TABS.has(pathSeg)) {
          url.pathname = '/';
        }
        window.history.replaceState({}, '', url.pathname + url.search);
        setCurrentTab('preorder_overview');
        setCurrentSubAction(undefined);
        return;
      }

      const parsedFin = parseFinanceRouteFromUrl(window.location);
      if (parsedFin) {
        if (isUserSuperAdmin && hasPermission(user, rolePermissions, 'finView')) {
          saveLastOpenedFinanceTab(parsedFin.tabId);
          perfSetScreen(parsedFin.tabId);
          setMeterScreen(parsedFin.tabId);
          setCurrentTab(parsedFin.tabId);
          setCurrentSubAction(undefined);
          syncFinanceBrowserUrl(parsedFin.tabId, true);
        } else {
          clearFinanceBrowserUrlIfActive('dashboard');
          setCurrentTab('dashboard');
          setCurrentSubAction(undefined);
        }
      }
    } catch {}
  }, [user?.id, isUserSuperAdmin]);

  useEffect(() => {
    if (!user) return;
    if (REMOVED_FINANCE_TABS.has(currentTab)) {
      setCurrentTab('dashboard');
      setCurrentSubAction(undefined);
      showToast('Finance section was removed', 'info');
    } else if (REMOVED_PREORDER_TABS.has(currentTab)) {
      perfSetScreen('preorder_overview');
      setMeterScreen('preorder_overview');
      setCurrentTab('preorder_overview');
      setCurrentSubAction(undefined);
    } else if (!isUserSuperAdmin && SUPERADMIN_ONLY_TABS.has(currentTab)) {
      clearFinanceBrowserUrlIfActive('dashboard');
      setCurrentTab('dashboard');
      setCurrentSubAction(undefined);
    }
  }, [user, isUserSuperAdmin, currentTab]);

  // Execute navigation immediately (after any dirty confirmation)
  const performNavigate = (tab: string, subAction?: string, initialId?: string | null) => {
    let resolvedTab = tab === 'due_payments' ? 'receivables' : tab;
    if (REMOVED_FINANCE_TABS.has(resolvedTab)) {
      setCurrentTab('dashboard');
      setCurrentSubAction(undefined);
      showToast('Finance section was removed', 'info');
      return;
    }
    if (REMOVED_PREORDER_TABS.has(resolvedTab)) {
      resolvedTab = 'preorder_overview';
    }

    if (resolvedTab === 'finance') {
      const subMatch = subAction ? getFinanceTabBySlug(subAction) : null;
      resolvedTab = subMatch ? subMatch.id : getLastOpenedFinanceTab();
    }

    if (SUPERADMIN_ONLY_TABS.has(resolvedTab) && !isUserSuperAdmin) {
      clearFinanceBrowserUrlIfActive('dashboard');
      setCurrentTab('dashboard');
      setCurrentSubAction(undefined);
      return;
    }

    if (isFinanceTabId(resolvedTab)) {
      if (!hasPermission(user, rolePermissions, 'finView')) {
        clearFinanceBrowserUrlIfActive('dashboard');
        setCurrentTab('dashboard');
        setCurrentSubAction(undefined);
        return;
      }
      saveLastOpenedFinanceTab(resolvedTab);
      syncFinanceBrowserUrl(resolvedTab, false);
    } else {
      clearFinanceBrowserUrlIfActive(resolvedTab);
    }

    if (resolvedTab === 'hr' && !hasPermission(user, rolePermissions, 'hrView')) {
      clearFinanceBrowserUrlIfActive('dashboard');
      setCurrentTab('dashboard');
      setCurrentSubAction(undefined);
      return;
    }

    const normalizedSub = normalizeDefaultSubAction(resolvedTab, subAction);
    perfSetScreen(resolvedTab);
    setMeterScreen(resolvedTab);
    setCurrentTab(resolvedTab);
    setCurrentSubAction(normalizedSub);

    if (resolvedTab === 'products') {
      if (subAction === 'add' || subAction === 'create') {
        setInitialProductAddMode(true);
        setProductSubTab('catalog');
      } else {
        setInitialProductAddMode(false);
        const targetSub = (normalizedSub || 'catalog') as ProductSubTab;
        if (targetSub === 'attributes' && isUserStaff) {
          setProductSubTab('catalog');
          setCurrentSubAction('catalog');
        } else if (
          (targetSub === 'pending' || targetSub === 'archive' || targetSub === 'deletion_requests') &&
          !isUserSuperAdmin
        ) {
          setProductSubTab('catalog');
          setCurrentSubAction('catalog');
        } else {
          setProductSubTab(targetSub);
        }
      }
      setInitialProductId(initialId || null);
    } else {
      setInitialProductAddMode(false);
      setInitialProductId(null);
    }

    if (resolvedTab === 'stock') {
      if (normalizedSub === 'in' || normalizedSub === 'out' || normalizedSub === 'adjust') {
        setInitialStockAction(normalizedSub);
        setCurrentSubAction(normalizedSub);
      } else {
        // Legacy "Master Stock Ledger" route redirects to Products & Stock
        setCurrentTab('products');
        setProductSubTab('catalog');
        setCurrentSubAction('catalog');
        setInitialStockAction('in');
      }
    } else {
      setInitialStockAction('in');
    }

    if (resolvedTab === 'orders') {
      const openCreate = subAction === 'create' || subAction === 'new';
      setInitialOrderCreateMode(openCreate);
      setInitialOrderId(initialId || null);
      setCurrentSubAction(openCreate ? 'create' : 'list');
    } else {
      setInitialOrderCreateMode(false);
      setInitialOrderId(null);
    }

    if (resolvedTab === 'users') {
      const targetUserTab: 'registry' | 'pending' | 'permissions' =
        isUserSuperAdmin && (normalizedSub === 'pending' || normalizedSub === 'permissions')
          ? normalizedSub
          : 'registry';
      setUsersSubTab(targetUserTab);
      setCurrentSubAction(targetUserTab);
    }

    if (resolvedTab === 'customers') {
      setInitialCustomerId(initialId || null);
    } else {
      setInitialCustomerId(null);
    }

    if (resolvedTab === 'preorder_list') {
      if (initialId) setSelectedPreOrderId(initialId);
    } else {
      setSelectedPreOrderId(null);
      setPreOrderListPreset(null);
    }
  };

  // Safe navigation from quick actions (with unsaved Pre-Order guard)
  const navigateToTab = (tab: string, subAction?: string, initialId?: string | null) => {
    if (currentTab === 'preorder_create' && preOrderCreateDirty && tab !== 'preorder_create') {
      setPendingNavigation({ tab, subAction, initialId });
      return;
    }
    performNavigate(tab, subAction, initialId);
  };

  const executeMigrateBarcodes = async () => {
    if (user?.role !== 'superadmin' && user?.role !== 'super_admin') return;
    setIsMigratingBarcodes(true);
    setMigrationResult(null);
    try {
      const { migrateProductBarcodes } = await import('./firebase/db');
      const result = await migrateProductBarcodes();
      setMigrationResult(`${result.updated} products updated, ${result.total - result.updated} products already had valid barcodes.`);
      setProductsRefreshNonce((prev) => prev + 1);
    } catch (err) {
      setMigrationResult("Migration failed. Please check logs.");
    } finally {
      setIsMigratingBarcodes(false);
    }
  };

  const handleMigrateBarcodes = () => {
    if (user?.role !== 'superadmin' && user?.role !== 'super_admin') return;
    const estProducts = inventorySummary?.activeProductsCount || 120;
    setPendingManualTool({
      title: 'Migrate Legacy Barcodes',
      message: `This migration will read about ${estProducts} documents (product catalog) and batch-update any legacy barcodes.`,
      confirmLabel: 'Confirm & Run',
      run: executeMigrateBarcodes,
    });
  };

  const [lastExportTime, setLastExportTime] = useState<string>(() => localStorage.getItem('last_backup_time') || 'Never');
  const [exportingType, setExportingType] = useState<string | null>(null);
  const [exportMessage, setExportMessage] = useState<string | null>(null);

  const estimateExportReads = (typeName: string): string => {
    const productCount = inventorySummary?.activeProductsCount || 120;
    if (typeName === 'All Collections (Multi-Sheet)') {
      return `${productCount + 600}–${productCount + 1200}`;
    }
    if (typeName === 'Products' || typeName === 'Products (CSV)') {
      return String(productCount);
    }
    if (typeName === 'Brands (CSV)' || typeName === 'Categories & Brands' || typeName === 'Users & Staff') {
      return '20–100';
    }
    return '100–500';
  };

  const executeExcelExport = async (typeName: string, loaderFn: () => Promise<any>) => {
    setExportingType(typeName);
    setExportMessage(null);
    try {
      await perfTimeAsync(`Excel Export (${typeName})`, loaderFn);
      const nowStr = formatDhakaDateTime();
      setLastExportTime(nowStr);
      localStorage.setItem('last_backup_time', nowStr);
      setExportMessage(`Successfully exported ${typeName} to Excel (.xlsx).`);
    } catch (err: any) {
      console.error(`Export failed for ${typeName}:`, err);
      setExportMessage(`Export failed for ${typeName}: ${err.message}`);
    } finally {
      setExportingType(null);
    }
  };

  const handleRunExcelExport = (typeName: string, loaderFn: () => Promise<any>) => {
    const estReads = estimateExportReads(typeName);
    setPendingManualTool({
      title: `Export ${typeName}`,
      message: `This export will read about ${estReads} documents from Firestore (reusing fresh caches where available). Continue?`,
      confirmLabel: 'Confirm & Export',
      run: () => executeExcelExport(typeName, loaderFn),
    });
  };

  const generateAndSendClearDataOtp = async () => {
    const targetEmail = user?.email || auth.currentUser?.email || '';
    if (!targetEmail) {
      setClearingDataError('Account email address is missing; cannot send OTP.');
      return;
    }
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    const code = String(100000 + (arr[0] % 900000));
    setIsSendingClearDataOtp(true);
    setClearingDataError('');
    setClearDataOtpSuccessMsg('');

    try {
      const { sendOTPEmail } = await import('./lib/emailjs');
      const res = await sendOTPEmail(targetEmail, code, user?.name || 'Super Admin');
      if (res.success) {
        setGeneratedClearDataOtp(code);
        setOtpExpiryTime(Date.now() + 5 * 60 * 1000); // 5 mins
        setClearDataOtpAttempts(0);
        setClearDataOtpSuccessMsg(`Security OTP sent to ${targetEmail}`);
        setClearDataOtpCountdown(60);
      } else {
        setGeneratedClearDataOtp(null);
        setOtpExpiryTime(null);
        setClearingDataError(res.error || 'Could not send the code, try again');
      }
    } catch (err: any) {
      setGeneratedClearDataOtp(null);
      setOtpExpiryTime(null);
      setClearingDataError(err?.message || 'Could not send the code, try again');
    } finally {
      setIsSendingClearDataOtp(false);
    }
  };

  const handleClearSampleData = async () => {
    if (user?.role !== 'superadmin' && user?.role !== 'super_admin') return;
    setShowClearDataModal(true);
    setClearDataPassword('');
    setClearDataOtp('');
    setClearDataOtpAttempts(0);
    setClearingDataError('');
    setClearDataOtpSuccessMsg('');
    setShowClearPassword(false);
    await generateAndSendClearDataOtp();
  };

  const executeClearSampleData = async () => {
    if ((user?.role !== 'superadmin' && user?.role !== 'super_admin') || !auth.currentUser) return;
    
    // Step 1: Validate Password
    if (!clearDataPassword.trim()) {
      setClearingDataError('Please enter your Super Admin account password.');
      return;
    }
    
    // Step 2: Validate OTP (5-min expiry, max 5 attempts, single-use)
    const cleanOtp = clearDataOtp.trim().replace(/\s+/g, '');
    if (!cleanOtp) {
      setClearingDataError('Please enter the 6-digit email OTP verification code.');
      return;
    }

    if (cleanOtp.length !== 6) {
      setClearingDataError('OTP must be exactly 6 digits.');
      return;
    }

    if (!generatedClearDataOtp) {
      setClearingDataError('No OTP active. Please click Resend OTP.');
      return;
    }

    if (otpExpiryTime && Date.now() > otpExpiryTime) {
      setGeneratedClearDataOtp(null);
      setOtpExpiryTime(null);
      setClearingDataError('OTP has expired. Please click Resend OTP.');
      return;
    }

    if (clearDataOtpAttempts >= 5) {
      setGeneratedClearDataOtp(null);
      setOtpExpiryTime(null);
      setClearingDataError('Too many invalid OTP attempts. Please click Resend OTP.');
      return;
    }

    if (cleanOtp !== generatedClearDataOtp) {
      const nextAttempts = clearDataOtpAttempts + 1;
      setClearDataOtpAttempts(nextAttempts);
      if (nextAttempts >= 5) {
        setGeneratedClearDataOtp(null);
        setOtpExpiryTime(null);
        setClearingDataError('Too many invalid OTP attempts. Please click Resend OTP.');
      } else {
        setClearingDataError('Invalid OTP code. Please check the code sent to your email.');
      }
      return;
    }

    // Consume OTP immediately (single-use)
    setGeneratedClearDataOtp(null);
    setOtpExpiryTime(null);
    setClearDataOtpAttempts(0);

    // Step 3: Verify Password via Firebase Auth Re-authentication
    setIsClearingData(true);
    setClearingDataError('');

    try {
      const userEmail = auth.currentUser.email || user?.email || '';
      const credential = EmailAuthProvider.credential(userEmail, clearDataPassword);
      await reauthenticateWithCredential(auth.currentUser, credential);
      
      // Step 4: Execute Permanent Data Deletion
      setDataLoading(true);
      const { clearSampleData } = await import('./firebase/db');
      await clearSampleData();
      setProducts([]);
      setHasFullCatalog(false);
      setCategories([]);
      setBrands([]);
      setProductColors([]);
      setProductModels([]);
      setProductBadgeCounts(null);
      setInventorySummary(null);
      setDashboardInventorySummary(null);
      setProductsRefreshNonce((prev) => prev + 1);
      
      setShowClearDataModal(false);
      setClearDataPassword('');
      setClearDataOtp('');
      setGeneratedClearDataOtp(null);
      showToast(
        'Sample data has been permanently cleared after Dual-Factor (Password + OTP) verification.',
        'success'
      );
    } catch (error: any) {
      console.warn('Clear data failed:', error.message || error);
      if (error.code === 'auth/wrong-password' || error.code === 'auth/invalid-credential') {
        setClearingDataError('Incorrect password. Please verify your Super Admin password.');
      } else {
        setClearingDataError('Authentication failed: ' + (error.message || 'Unknown error'));
      }
    } finally {
      setIsClearingData(false);
      setDataLoading(false);
    }
  };

  // Standalone zero-auth Customer Public Tracking Portal (/track/:token)
  if (publicTrackingRoute.isTrackingRoute) {
    return (
      <ErrorBoundary fallbackTitle="Order Tracking Unavailable">
        <Suspense fallback={<FullScreenLoader label="Loading Order Tracking..." />}>
          <PublicTrackingPortal token={publicTrackingRoute.token} />
        </Suspense>
      </ErrorBoundary>
    );
  }

  // If public verification requested via QR code scan
  if (isPublicVerification) {
    return (
      <ErrorBoundary fallbackTitle="Invoice Verification Unavailable" modulePath="src/components/PublicInvoiceVerification.tsx">
        <Suspense fallback={<FullScreenLoader label="Verifying Invoice..." />}>
          <PublicInvoiceVerification 
            onDismiss={() => {
              setIsPublicVerification(false);
              try {
                const url = new URL(window.location.href);
                url.searchParams.delete('verify_inv');
                url.searchParams.delete('inv');
                url.searchParams.delete('brand');
                url.searchParams.delete('total');
                url.searchParams.delete('due');
                url.searchParams.delete('paid');
                url.searchParams.delete('phone');
                url.searchParams.delete('name');
                url.searchParams.delete('date');
                url.searchParams.delete('order');
                window.history.replaceState({}, '', url.pathname + (url.search ? url.search : ''));
              } catch (e) {}
            }}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  if (authChecking) {
    return <FullScreenLoader label="Authenticating Operator Session..." />;
  }

  if (!isFirebaseConfigured) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col justify-center items-center p-6 text-center">
        <div className="max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-3">
          <h2 className="text-lg font-bold text-white">Firebase Configuration Required</h2>
          <p className="text-xs text-slate-400">
            Authentication and database services are not configured for this environment.
          </p>
        </div>
      </div>
    );
  }

  // Fail-closed Firestore unreachable screen (never assumes any role)
  if (firebaseAuthed && auth?.currentUser && profileLoadError && !user) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col justify-center items-center p-6 text-center">
        <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4 shadow-xl">
          <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-400 flex items-center justify-center mx-auto">
            <AlertTriangle size={24} />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-lg font-bold text-white">Unable to Verify Profile</h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              {profileLoadError}
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
            <button
              type="button"
              onClick={handleRetryProfileLoad}
              disabled={retryingProfile}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={14} className={retryingProfile ? 'animate-spin' : ''} />
              {retryingProfile ? 'Retrying...' : 'Retry Loading Profile'}
            </button>
            <button
              type="button"
              onClick={handleLogout}
              disabled={retryingProfile}
              className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Auth Guard: Wait until both Firebase Auth user and Firestore profile doc are loaded
  if (!user || !profileLoaded || !firebaseAuthed) {
    return (
      <ErrorBoundary fallbackTitle="Sign-In Screen Unavailable" modulePath="src/components/SplashAndAuth.tsx">
        <Suspense fallback={<FullScreenLoader label="Loading Sign-In..." />}>
          <SplashAndAuth
            onAuthSuccess={handleAuthSuccess}
            sessionExpiredMessage={sessionExpiredMessage}
            onDismissSessionExpired={() => setSessionExpiredMessage('')}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  // Onboarding Wizard Guard
  if (isOnboarding) {
    return (
      <ErrorBoundary fallbackTitle="Workspace Setup Unavailable" modulePath="src/components/OnboardingWizard.tsx">
        <Suspense fallback={<FullScreenLoader label="Preparing Workspace Setup..." />}>
          <OnboardingWizard onComplete={handleOnboardingComplete} userId={user.id} />
        </Suspense>
      </ErrorBoundary>
    );
  }

  return (
    <ThemeProvider
      userId={user.id}
      initialUserPreference={user.themePreference}
      onThemePersisted={(newPref) => {
        void refreshUserProfile({ themePreference: newPref });
      }}
    >
      <TrackingSyncWarningBridge />
      <div className="h-screen w-full max-w-full bg-slate-100 dark:bg-slate-950 text-slate-800 dark:text-slate-100 flex flex-col lg:flex-row transition-colors">
          
          {/* Sidebar Navigation */}
          <ErrorBoundary compact fallbackTitle="Sidebar failed to load" modulePath="src/components/Sidebar.tsx">
            <Suspense fallback={<aside className="hidden lg:block w-64 shrink-0 bg-slate-900" />}>
              <Sidebar 
                currentTab={currentTab} 
                currentSubAction={currentSubAction}
                setCurrentTab={navigateToTab} 
                onNavigate={navigateToTab}
                user={user} 
                rolePermissions={rolePermissions}
                badges={sidebarBadges}
                onLogout={handleLogout}
                isOpen={isSidebarOpen}
                setIsOpen={setIsSidebarOpen}
                companyName={companySettings?.companyName || 'Sky Automation Tech'}
                logoUrl={companySettings?.logoUrl || '/sat_logo.jpg'}
                isCollapsed={isSidebarCollapsed}
                setIsCollapsed={(collapsed) => {
                  setIsSidebarCollapsed(collapsed);
                  try { localStorage.setItem('sat_sidebar_collapsed', String(collapsed)); } catch {}
                }}
                subBrands={subBrands}
                globalBrandFilter={globalBrandFilter}
                onGlobalBrandFilterChange={handleGlobalBrandFilterChange}
              />
            </Suspense>
          </ErrorBoundary>

          {/* Main Content Workspace */}
          <div className="flex-1 flex flex-col h-full min-h-0 min-w-0 max-w-full bg-slate-50 dark:bg-slate-950">
            
            {/* Sticky Top Header Bar (Laptop & Mobile Glass Header) */}
            <ErrorBoundary compact fallbackTitle="Top header failed to load" modulePath="src/components/TopBar.tsx">
              <Suspense fallback={<div className="h-16 border-b border-slate-200 dark:border-slate-800" />}>
                <TopBar 
                  currentTab={currentTab}
                currentSubAction={currentSubAction}
                onNavigate={navigateToTab}
                user={user}
                rolePermissions={rolePermissions}
                rolePermissionsReady={rolePermissionsLoaded || isUserSuperAdmin}
                products={products}
                companySettings={companySettings}
                onLogout={handleLogout}
                isSidebarCollapsed={isSidebarCollapsed}
                onToggleSidebarCollapse={() => {
                  setIsSidebarCollapsed(prev => {
                    const next = !prev;
                    try { localStorage.setItem('sat_sidebar_collapsed', String(next)); } catch {}
                    return next;
                  });
                }}
                onOpenMobileSidebar={() => setIsSidebarOpen(true)}
                dataLoading={dataLoading}
              />
              </Suspense>
            </ErrorBoundary>

            {/* Scrollable Main Workspace */}
            <main className="flex-1 overflow-y-auto overflow-x-hidden p-4 md:p-6 lg:p-8 bg-slate-50 dark:bg-slate-950 w-full max-w-full min-w-0">
              <Suspense fallback={<RouteSkeleton />}>
          
          {/* Compact Dismissible Circuit Breaker Toast (Super Admin Only — never shown to normal staff) */}
          {isUserSuperAdmin && circuitBreakerTrips.length > 0 && !breakerToastDismissed && (() => {
            const activeTrip = circuitBreakerTrips[0];
            const copyText = [
              `Call site: ${activeTrip.callSite}`,
              `Function: ${activeTrip.functionName} (${activeTrip.file}:${activeTrip.line})`,
              `Op: ${activeTrip.op}`,
              `Collection: ${activeTrip.collection}`,
              `Screen: ${activeTrip.screen}`,
              `Calls in 10s: ${activeTrip.callsIn10s}`,
              `Blocked attempts: ${activeTrip.blockedAttempts}`,
            ].join('\n');
            return (
              <div
                role="status"
                aria-live="polite"
                className="fixed bottom-4 right-4 z-50 w-[min(390px,calc(100vw-2rem))] rounded-2xl bg-slate-900 text-slate-100 border border-amber-400/40 shadow-2xl p-3.5 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <ShieldAlert size={16} className="text-amber-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white leading-snug">
                        Firestore Loop Breaker Paused Writes/Reads
                      </p>
                      <p className="text-[11px] font-mono text-amber-200/90 break-all mt-0.5">
                        {activeTrip.callSite} · {activeTrip.op} ({activeTrip.collection}) · {activeTrip.callsIn10s}/10s
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="Dismiss circuit breaker notice"
                    onClick={() => setBreakerToastDismissed(true)}
                    className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
                  >
                    <X size={14} />
                  </button>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                        navigator.clipboard.writeText(copyText).then(() => {
                          setBreakerCopied(true);
                          setTimeout(() => setBreakerCopied(false), 2000);
                        }).catch(() => {});
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-[11px] flex items-center gap-1.5 cursor-pointer border border-slate-700"
                  >
                    {breakerCopied ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                    <span>{breakerCopied ? 'Copied' : 'Copy details'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      resetCircuitBreaker();
                      setCircuitBreakerTrips([]);
                      setBreakerToastDismissed(false);
                      setBreakerCopied(false);
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[11px] cursor-pointer"
                  >
                    Re-arm Breaker
                  </button>
                </div>
              </div>
            );
          })()}

          {isQuotaExceeded && (
            <div className="mb-6 bg-amber-500/10 border border-amber-500/20 rounded-xl p-4 flex items-center justify-between gap-3">
              <p className="text-xs text-amber-700 dark:text-amber-300 font-medium">
                Firestore read quota notice detected. Cached session data is active where available.
              </p>
              <button
                type="button"
                onClick={() => setIsQuotaExceeded(false)}
                className="px-3 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold rounded-lg cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Loading Indicator - Desktop Only */}
          {dataLoading && (
            <div className="hidden lg:flex fixed top-4 right-4 bg-slate-900 border border-amber-400/20 text-white font-mono text-sm px-3 py-1.5 rounded-lg items-center gap-2 shadow-lg z-50">
              <div className="w-2.5 h-2.5 bg-amber-400 rounded-full animate-ping" />
              SYNCHRONIZING RECONCILIATIONS...
            </div>
          )}

        {/* Tab 1: Dashboard View */}
        {currentTab === 'dashboard' && (
          <ErrorBoundary fallbackTitle="Dashboard encountered an issue" modulePath="src/components/DashboardView.tsx">
            <DashboardView 
              products={products} 
              user={user} 
              rolePermissions={rolePermissions}
              onNavigateToTab={navigateToTab} 
              onUserUpdate={refreshUserProfile}
              subBrands={subBrands}
              globalBrandFilter={globalBrandFilter}
              onGlobalBrandFilterChange={handleGlobalBrandFilterChange}
              inventorySummary={inventorySummary}
              onInventorySummaryUpdated={setInventorySummary}
              pendingProductsBadgeCount={sidebarBadges.pendingProductsCount}
              pendingUsersCount={pendingUsersLoaded ? pendingUsersCount : null}
            />
          </ErrorBoundary>
        )}

        {/* Tab 2: Product Management View */}
        {currentTab === 'products' && (
          <ErrorBoundary fallbackTitle="Product Management encountered an issue">
            <ProductManagement 
              products={products} 
              categories={categories} 
              brands={brands} 
              productColors={productColors}
              productModels={productModels}
              user={user} 
              rolePermissions={rolePermissions}
              onRefreshData={refreshApplicationData}
              onProductMutated={handleProductMutated}
              onCategoryMutated={handleCategoryMutated}
              onBrandMutated={handleBrandMutated}
              onColorMutated={handleColorMutated}
              onModelMutated={handleModelMutated}
              initialAddMode={initialProductAddMode}
              initialSubTab={productSubTab}
              onSubTabChange={(subTab) => {
                setProductSubTab(subTab);
                setCurrentSubAction(subTab);
              }}
              initialProductId={initialProductId}
              clearInitialProductId={() => setInitialProductId(null)}
              onNavigateToStock={(productId) => {
                setInitialStockAction('in');
                setInitialStockProductId(productId);
                setCurrentTab('stock');
                setCurrentSubAction('in');
              }}
              subBrands={subBrands}
              globalBrandFilter={globalBrandFilter}
              companySettings={companySettings}
              refreshNonce={productsRefreshNonce}
              productBadgeCounts={productBadgeCounts}
              onInventorySummaryUpdated={setInventorySummary}
            />
          </ErrorBoundary>
        )}

        {/* Tab 3: Stock Operations View */}
        {currentTab === 'stock' && (
          <ErrorBoundary fallbackTitle="Stock Operations encountered an issue">
            <StockOperations 
              products={products.filter(p => !p.archived)} 
              user={user} 
              rolePermissions={rolePermissions}
              onRefreshData={refreshApplicationData}
              onProductMutated={handleProductMutated}
              initialAction={initialStockAction}
              onActionChange={(act) => {
                setInitialStockAction(act);
                setCurrentSubAction(act);
              }}
              initialProductId={initialStockProductId}
              globalBrandFilter={globalBrandFilter}
            />
          </ErrorBoundary>
        )}

        {/* Tab 2b: Pre-Order Management Routes */}
        {currentTab === 'preorder_overview' && (
          <ErrorBoundary fallbackTitle="Pre-Order Overview encountered an issue">
            <PreOrderOverviewView
              user={user}
              rolePermissions={rolePermissions}
              companySettings={companySettings}
              subBrands={subBrands}
              globalBrandFilter={globalBrandFilter}
              onNavigate={navigateToTab}
              onOpenPreOrderList={(preset) => {
                setPreOrderListPreset(preset);
                performNavigate('preorder_list');
              }}
            />
          </ErrorBoundary>
        )}

        {currentTab === 'preorder_create' && (
          <ErrorBoundary fallbackTitle="Create Pre-Order encountered an issue">
            <CreatePreOrderView
              user={user}
              rolePermissions={rolePermissions}
              products={products}
              categories={categories}
              companySettings={companySettings}
              subBrands={subBrands}
              globalBrandFilter={globalBrandFilter}
              onDirtyChange={setPreOrderCreateDirty}
              onCancel={() => {
                setPreOrderCreateDirty(false);
                performNavigate('preorder_list');
              }}
              onCreated={(result) => {
                setPreOrderCreateDirty(false);
                performNavigate('preorder_list', undefined, result.id);
              }}
            />
          </ErrorBoundary>
        )}

        {currentTab === 'preorder_list' && (
          <ErrorBoundary fallbackTitle="All Pre-Orders encountered an issue">
            <AllPreOrdersView
              user={user}
              rolePermissions={rolePermissions}
              categories={categories}
              brands={brands}
              products={products}
              companySettings={companySettings}
              subBrands={subBrands}
              globalBrandFilter={globalBrandFilter}
              onCreateNew={() => navigateToTab('preorder_create')}
              onNavigate={navigateToTab}
              initialSelectedPreOrderId={selectedPreOrderId}
              onClearInitialSelected={() => setSelectedPreOrderId(null)}
              initialFilter={preOrderListPreset}
              onClearInitialFilter={() => setPreOrderListPreset(null)}
            />
          </ErrorBoundary>
        )}

        {currentTab === 'preorder_payments' && (
          <ErrorBoundary fallbackTitle="Pre-Order Payment Management encountered an issue">
            <PaymentManagementView
              user={user}
              rolePermissions={rolePermissions}
              categories={categories}
              brands={brands}
              products={products}
              companySettings={companySettings}
              subBrands={subBrands}
              globalBrandFilter={globalBrandFilter}
              onNavigate={navigateToTab}
            />
          </ErrorBoundary>
        )}

        {currentTab === 'preorder_suppliers' && (
          <ErrorBoundary fallbackTitle="Pre-Order Supplier Management encountered an issue">
            <PreOrderSupplierManagementView
              user={user}
              rolePermissions={rolePermissions}
              categories={categories}
              companySettings={companySettings}
            />
          </ErrorBoundary>
        )}

        {currentTab === 'preorder_tracking' && (
          <ErrorBoundary fallbackTitle="Pre-Order Shipment Tracking encountered an issue">
            <ShipmentTrackingView
              user={user}
              rolePermissions={rolePermissions}
              categories={categories}
              companySettings={companySettings}
              subBrands={subBrands}
              globalBrandFilter={globalBrandFilter}
            />
          </ErrorBoundary>
        )}

        {currentTab === 'preorder_links' && (
          <ErrorBoundary fallbackTitle="Customer Tracking Links encountered an issue">
            <CustomerTrackingLinksView
              user={user}
              rolePermissions={rolePermissions}
              categories={categories}
              companySettings={companySettings}
              subBrands={subBrands}
              globalBrandFilter={globalBrandFilter}
              onNavigateSettings={isUserSuperAdmin ? () => navigateToTab('settings') : undefined}
            />
          </ErrorBoundary>
        )}

        {/* Tab 4: User Management View */}
        {currentTab === 'users' && (
          <ErrorBoundary fallbackTitle="User Management encountered an issue">
            <UserManagement
              user={user}
              rolePermissions={rolePermissions}
              onRolePermissionsUpdated={(updated) => setRolePermissions(updated)}
              initialTab={usersSubTab}
              onTabChange={(tab) => {
                setUsersSubTab(tab);
                setCurrentSubAction(tab);
              }}
              subBrands={subBrands}
            />
          </ErrorBoundary>
        )}

        {/* Tab Customers: Customer Directory View */}
        {currentTab === 'customers' && (
          <ErrorBoundary fallbackTitle="Customer Directory encountered an issue">
            <CustomerManagement 
              user={user} 
              initialCustomerId={initialCustomerId}
              clearInitialCustomerId={() => setInitialCustomerId(null)}
              onOpenPreOrder={(preOrderId) => navigateToTab('preorder_list', 'detail', preOrderId)}
              subBrands={subBrands}
              globalBrandFilter={globalBrandFilter}
              companySettings={companySettings}
            />
          </ErrorBoundary>
        )}

        {/* Tab Orders: Order Desk View */}
        {currentTab === 'orders' && (
          <ErrorBoundary fallbackTitle="Order Desk encountered an issue">
            <OrderManagement 
              user={user} 
              initialOrderId={initialOrderId}
              clearInitialOrderId={() => setInitialOrderId(null)}
              initialCreateMode={initialOrderCreateMode}
              clearInitialCreateMode={() => setInitialOrderCreateMode(false)}
              onCreateModeChange={(isOpen) => {
                if (currentTab === 'orders') {
                  setCurrentSubAction(isOpen ? 'create' : 'list');
                }
              }}
              subBrands={subBrands}
              globalBrandFilter={globalBrandFilter}
              companySettings={companySettings}
            />
          </ErrorBoundary>
        )}

        {/* Tab Invoices: Invoice Desk View */}
        {currentTab === 'invoices' && (
          <ErrorBoundary fallbackTitle="Invoice Desk encountered an issue">
            <InvoiceManagement
              user={user}
              subBrands={subBrands}
              globalBrandFilter={globalBrandFilter}
              companySettings={companySettings}
            />
          </ErrorBoundary>
        )}

        {/* Tab Receivables: Due Payments View */}
        {currentTab === 'receivables' && (
          <ErrorBoundary fallbackTitle="Due Payments encountered an issue">
            <DuePayments
              user={user}
              subBrands={subBrands}
              globalBrandFilter={globalBrandFilter}
              companySettings={companySettings}
            />
          </ErrorBoundary>
        )}

        {/* Tab Profile: Profile Settings */}
        {currentTab === 'profile' && (
          <ErrorBoundary fallbackTitle="Profile Settings encountered an issue">
            <ProfileSettingsView user={user} onRefreshUser={refreshUserProfile} />
          </ErrorBoundary>
        )}

        {/* Tab Suppliers: Supplier Management View */}
        {currentTab === 'suppliers' && (
          <ErrorBoundary fallbackTitle="Supplier Management encountered an issue">
            <SupplierManagement
              user={user}
              rolePermissions={rolePermissions || {}}
              subBrands={subBrands}
              companySettings={companySettings}
              globalBrandFilter={globalBrandFilter}
            />
          </ErrorBoundary>
        )}

        {/* Tab HR: HR Management View */}
        {currentTab === 'hr' && (
          <ErrorBoundary fallbackTitle="HR Management encountered an issue">
            <HrManagementView
              user={user}
              rolePermissions={rolePermissions}
            />
          </ErrorBoundary>
        )}

        {/* Unified Finance & Treasury Views via Tab Registry (Super Admin Only) */}
        {(currentTab === 'finance' || isFinanceTabId(currentTab)) && (() => {
          if (!isUserSuperAdmin || !hasPermission(user, rolePermissions, 'finView')) {
            return (
              <div className="bg-red-50 border border-red-200 rounded-3xl p-8 max-w-lg mx-auto text-center space-y-4 my-12 shadow-sm">
                <h2 className="text-base font-extrabold text-red-800 uppercase tracking-tight">Access Restricted</h2>
                <p className="text-sm text-red-600 leading-relaxed">
                  Finance &amp; Treasury is restricted to Super Admin only.
                </p>
              </div>
            );
          }
          const activeFinTab: FinanceTabId = isFinanceTabId(currentTab)
            ? currentTab
            : getLastOpenedFinanceTab();
          const ActiveFinComponent = FINANCE_TAB_MAP[activeFinTab].component;
          return (
            <ErrorBoundary fallbackTitle="Finance encountered an issue">
              <ActiveFinComponent
                user={user}
                products={products}
                subBrands={subBrands}
                companySettings={companySettings}
                onNavigate={(nextTab) => performNavigate(nextTab)}
                onOpenOrder={(orderId) => performNavigate('orders', 'list', orderId)}
              />
            </ErrorBoundary>
          );
        })()}

        {/* Tab 5: Settings View (Super Admin Only) */}
        {currentTab === 'settings' && (
          isUserSuperAdmin ? (
          <div className="space-y-6">
            <ErrorBoundary fallbackTitle="Company Settings encountered an issue">
              <CompanySettingsView
                user={user}
                companySettings={companySettings}
                onSave={async (updatedFields) => {
                  const updated = {
                    ...(companySettings || {
                      companyName: 'Sky Automation Tech',
                      isParent: true,
                      isSellingBrand: false,
                      subBrands: getSellingSubBrands(subBrands).map((s) => s.shortCode),
                      onboarded: true
                    }),
                    ...updatedFields
                  };
                  await saveCompanySettings(updated as CompanySettings);
                  setCompanySettings(updated as CompanySettings);
                }}
                subBrands={subBrands}
                onSubBrandsUpdated={setSubBrands}
              />
            </ErrorBoundary>

            <div className="bg-amber-50/40 p-4 border border-amber-200/40 rounded-2xl space-y-2">
              <h3 className="text-sm font-bold text-amber-800">Sandbox Database Info</h3>
              <p className="text-sm text-amber-700 leading-relaxed">
                Database connected: <span className="font-mono bg-amber-400/10 px-1 rounded">Firestore ({companySettings?.companyName})</span>. 
                In case of offline use or missing rules, the app gracefully activates localized fallback sandbox state so your operators never experience any operational friction.
              </p>
            </div>

            {(user?.role === 'superadmin' || user?.role === 'super_admin') && (
              <div className="pt-6 border-t border-slate-100 flex flex-col gap-6">
                <div className="bg-slate-50 p-5 rounded-2xl border border-slate-100 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <h3 className="text-base font-bold text-slate-900">Data Backup & Excel Export</h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Download individual or combined Excel (.xlsx) spreadsheets with clean column headers and formatted dates. Last exported: <span className="font-semibold text-slate-700">{lastExportTime}</span>
                      </p>
                      {exportMessage && <p className={`text-xs font-bold mt-2 ${exportMessage.includes('failed') ? 'text-red-600' : 'text-emerald-600'}`}>{exportMessage}</p>}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleRunExcelExport('All Collections (Multi-Sheet)', async () =>
                          (await import('./utils/excelExport')).exportEverythingWorkbook({
                            includeCost: hasPermission(user, rolePermissions, 'viewProductCost'),
                          })
                        )
                      }
                      disabled={exportingType !== null}
                      className="py-2.5 px-5 bg-slate-900 hover:bg-black text-white font-bold text-xs rounded-xl cursor-pointer disabled:opacity-50 shrink-0 shadow-xs flex items-center gap-2"
                    >
                      {exportingType === 'All Collections (Multi-Sheet)' ? 'Exporting Everything...' : 'Export Everything (.xlsx)'}
                    </button>
                  </div>

                  <div className="pt-4 border-t border-slate-200/60 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                    <button
                      type="button"
                      onClick={() =>
                        handleRunExcelExport('Products (CSV)', async () =>
                          (await import('./utils/excelExport')).exportProductsToCSV(undefined, undefined, {
                            includeCost: hasPermission(user, rolePermissions, 'viewProductCost'),
                          })
                        )
                      }
                      disabled={exportingType !== null}
                      className="py-2.5 px-4 bg-emerald-50 hover:bg-emerald-100/80 border border-emerald-200 text-emerald-900 font-bold text-xs rounded-xl cursor-pointer disabled:opacity-50 text-left transition-colors flex items-center justify-between shadow-2xs"
                    >
                      <span>Export Products (.csv)</span>
                      {exportingType === 'Products (CSV)' ? <span className="animate-spin text-emerald-600">⏳</span> : <span className="text-[10px] font-mono bg-emerald-200/60 px-1.5 py-0.5 rounded text-emerald-800">CSV</span>}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleRunExcelExport('Brands (CSV)', async () => (await import('./utils/excelExport')).exportBrandsToCSV())}
                      disabled={exportingType !== null}
                      className="py-2.5 px-4 bg-emerald-50 hover:bg-emerald-100/80 border border-emerald-200 text-emerald-900 font-bold text-xs rounded-xl cursor-pointer disabled:opacity-50 text-left transition-colors flex items-center justify-between shadow-2xs"
                    >
                      <span>Export Brands (.csv)</span>
                      {exportingType === 'Brands (CSV)' ? <span className="animate-spin text-emerald-600">⏳</span> : <span className="text-[10px] font-mono bg-emerald-200/60 px-1.5 py-0.5 rounded text-emerald-800">CSV</span>}
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        handleRunExcelExport('Products', async () =>
                          (await import('./utils/excelExport')).exportProductsToExcel(undefined, {
                            includeCost: hasPermission(user, rolePermissions, 'viewProductCost'),
                          })
                        )
                      }
                      disabled={exportingType !== null}
                      className="py-2.5 px-4 bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 font-semibold text-xs rounded-xl cursor-pointer disabled:opacity-50 text-left transition-colors flex items-center justify-between"
                    >
                      <span>Export Products (.xlsx)</span>
                      {exportingType === 'Products' && <span className="animate-spin text-amber-500">⏳</span>}
                    </button>
                    
                    <button
                      type="button"
                      onClick={() => handleRunExcelExport('Orders', async () => (await import('./utils/excelExport')).exportOrdersToExcel())}
                      disabled={exportingType !== null}
                      className="py-2.5 px-4 bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 font-semibold text-xs rounded-xl cursor-pointer disabled:opacity-50 text-left transition-colors flex items-center justify-between"
                    >
                      <span>Export Orders (.xlsx)</span>
                      {exportingType === 'Orders' && <span className="animate-spin text-amber-500">⏳</span>}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleRunExcelExport('Invoices', async () => (await import('./utils/excelExport')).exportInvoicesToExcel())}
                      disabled={exportingType !== null}
                      className="py-2.5 px-4 bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 font-semibold text-xs rounded-xl cursor-pointer disabled:opacity-50 text-left transition-colors flex items-center justify-between"
                    >
                      <span>Export Invoices (.xlsx)</span>
                      {exportingType === 'Invoices' && <span className="animate-spin text-amber-500">⏳</span>}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleRunExcelExport('Customers', async () => (await import('./utils/excelExport')).exportCustomersToExcel())}
                      disabled={exportingType !== null}
                      className="py-2.5 px-4 bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 font-semibold text-xs rounded-xl cursor-pointer disabled:opacity-50 text-left transition-colors flex items-center justify-between"
                    >
                      <span>Export Customers (.xlsx)</span>
                      {exportingType === 'Customers' && <span className="animate-spin text-amber-500">⏳</span>}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleRunExcelExport('Suppliers', async () => (await import('./utils/excelExport')).exportSuppliersToExcel())}
                      disabled={exportingType !== null}
                      className="py-2.5 px-4 bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 font-semibold text-xs rounded-xl cursor-pointer disabled:opacity-50 text-left transition-colors flex items-center justify-between"
                    >
                      <span>Export Suppliers (.xlsx)</span>
                      {exportingType === 'Suppliers' && <span className="animate-spin text-amber-500">⏳</span>}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleRunExcelExport('Stock Logs', async () => (await import('./utils/excelExport')).exportStockLogsToExcel())}
                      disabled={exportingType !== null}
                      className="py-2.5 px-4 bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 font-semibold text-xs rounded-xl cursor-pointer disabled:opacity-50 text-left transition-colors flex items-center justify-between"
                    >
                      <span>Export Stock Logs (.xlsx)</span>
                      {exportingType === 'Stock Logs' && <span className="animate-spin text-amber-500">⏳</span>}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleRunExcelExport('Categories & Brands', async () => (await import('./utils/excelExport')).exportCategoriesBrandsToExcel())}
                      disabled={exportingType !== null}
                      className="py-2.5 px-4 bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 font-semibold text-xs rounded-xl cursor-pointer disabled:opacity-50 text-left transition-colors flex items-center justify-between"
                    >
                      <span>Export Categories & Brands</span>
                      {exportingType === 'Categories & Brands' && <span className="animate-spin text-amber-500">⏳</span>}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleRunExcelExport('Users & Staff', async () => (await import('./utils/excelExport')).exportUsersToExcel())}
                      disabled={exportingType !== null}
                      className="py-2.5 px-4 bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 font-semibold text-xs rounded-xl cursor-pointer disabled:opacity-50 text-left transition-colors flex items-center justify-between"
                    >
                      <span>Export Users/Staff (.xlsx)</span>
                      {exportingType === 'Users & Staff' && <span className="animate-spin text-amber-500">⏳</span>}
                    </button>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-50 p-4 rounded-2xl border border-slate-100">
                  <div>
                    <h3 className="text-sm font-bold text-slate-800">Migrate Legacy Invoices</h3>
                    <p className="text-sm text-slate-500 mt-1">Ensure all older invoices have required fields (generatedAt, voided, etc.) so they appear in the Invoice List.</p>
                    {invoiceMigrationResult && <p className="text-sm font-bold text-emerald-600 mt-2">{invoiceMigrationResult}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={handleMigrateInvoices}
                    disabled={isMigratingInvoices}
                    className="py-2 px-4 bg-slate-800 hover:bg-slate-900 text-white font-bold text-sm rounded-xl cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    {isMigratingInvoices ? 'Migrating Invoices...' : 'Migrate Invoices'}
                  </button>
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-50 p-4 rounded-2xl border border-slate-100">
                  <div>
                    <h3 className="text-sm font-bold text-slate-800">Assign Sequential Customer IDs (CUS-0001)</h3>
                    <p className="text-sm text-slate-500 mt-1">Generate and assign unique 4-digit sequential Customer IDs to any existing customers missing an ID.</p>
                    {customerIdMigrationResult && <p className="text-sm font-bold text-emerald-600 mt-2">{customerIdMigrationResult}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={handleMigrateCustomerIds}
                    disabled={isMigratingCustomerIds}
                    className="py-2 px-4 bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-sm rounded-xl cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    {isMigratingCustomerIds ? 'Assigning IDs...' : 'Migrate Customer IDs'}
                  </button>
                </div>

                <div className="flex justify-between items-center bg-slate-50 p-4 rounded-2xl border border-slate-100">
                  <div>
                    <h3 className="text-sm font-bold text-slate-800">Migrate Legacy Barcodes</h3>
                    <p className="text-sm text-slate-500 mt-1">Convert old random barcodes to the new structured format (e.g., SAT-A1B2).</p>
                    {migrationResult && <p className="text-sm font-bold text-emerald-600 mt-2">{migrationResult}</p>}
                    {migrationResult && <p className="text-sm font-bold text-amber-600 mt-1">IMPORTANT: Please reprint all old labels to match the new format!</p>}
                  </div>
                  <button
                    type="button"
                    onClick={handleMigrateBarcodes}
                    disabled={isMigratingBarcodes}
                    className="py-2 px-4 bg-slate-800 hover:bg-slate-900 text-white font-semibold text-sm rounded-xl cursor-pointer disabled:opacity-50"
                  >
                    {isMigratingBarcodes ? 'Migrating...' : 'Run Migration'}
                  </button>
                </div>

                <div className="flex justify-between items-center">
                  <div>
                    <h3 className="text-sm font-bold text-red-600">Danger Zone</h3>
                    <p className="text-sm text-slate-500">Permanently delete all products, categories, brands, and stock logs.</p>
                  </div>
                  <button
                    type="button"
                    onClick={handleClearSampleData}
                    className="py-2 px-4 bg-red-50 hover:bg-red-100 border border-red-200 text-red-600 font-semibold text-sm rounded-xl cursor-pointer"
                  >
                    Clear Sample Data
                  </button>
                </div>
              </div>
            )}
          </div>
          ) : (
            <div className="bg-red-50 border border-red-200 rounded-3xl p-8 max-w-lg mx-auto text-center space-y-4 my-12 shadow-sm">
              <h2 className="text-base font-extrabold text-red-800 uppercase tracking-tight">Access Restricted</h2>
              <p className="text-sm text-red-600 leading-relaxed">
                Company Settings is restricted to Super Admin only.
              </p>
            </div>
          )
        )}



              </Suspense>
      </main>

      {/* Danger Zone Dual-Factor Confirmation Modal (Password + OTP Protected) */}
      {showClearDataModal && (
        <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-xs z-50 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-5 sm:p-6 border border-slate-200 animate-in fade-in zoom-in duration-150">
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-red-100 text-red-600 rounded-xl flex items-center justify-center shrink-0 border border-red-200">
                  <ShieldAlert size={22} />
                </div>
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-mono font-bold bg-red-50 text-red-600 border border-red-200 px-1.5 py-0.2 rounded uppercase">
                      Dual-Factor Security
                    </span>
                  </div>
                  <h3 className="text-base font-bold text-slate-900 mt-0.5">Danger Zone: Wipe Sample Data</h3>
                </div>
              </div>
              <button 
                onClick={() => {
                  setShowClearDataModal(false);
                  setClearDataPassword('');
                  setClearDataOtp('');
                  setClearingDataError('');
                }}
                disabled={isClearingData}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 transition"
              >
                <X size={16} />
              </button>
            </div>

            <div className="mt-3.5 space-y-4">
              <div className="bg-red-50/70 border border-red-200/80 rounded-xl p-3 text-xs text-red-800 space-y-1">
                <p className="font-bold flex items-center gap-1.5">
                  <AlertTriangle size={14} className="text-red-600 shrink-0" />
                  Irreversible System Action
                </p>
                <p className="text-[11px] leading-relaxed text-red-700">
                  This will permanently wipe all products, categories, brands, orders, invoices, and stock logs. Requires both <strong>Super Admin Password</strong> and <strong>Email OTP Verification</strong>.
                </p>
              </div>

              {/* Step 1: Password Input */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label className="font-bold text-slate-700 flex items-center gap-1.5">
                    <Key size={13} className="text-amber-500" />
                    <span>1. Super Admin Password</span>
                  </label>
                </div>
                <div className="relative">
                  <input 
                    type={showClearPassword ? "text" : "password"}
                    value={clearDataPassword}
                    onChange={(e) => setClearDataPassword(e.target.value)}
                    disabled={isClearingData}
                    className="w-full bg-slate-50 border border-slate-200 rounded-lg py-2 pl-3 pr-9 text-xs text-slate-800 focus:outline-hidden focus:ring-1 focus:ring-red-500 font-mono"
                    placeholder="Enter account password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowClearPassword(!showClearPassword)}
                    className="absolute top-2 right-2.5 text-slate-400 hover:text-slate-600"
                  >
                    {showClearPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </div>

              {/* Step 2: 6-Digit Email OTP Verification */}
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-xs">
                  <label className="font-bold text-slate-700 flex items-center gap-1.5">
                    <Mail size={13} className="text-amber-500" />
                    <span>2. Email OTP Code</span>
                  </label>
                  <button
                    type="button"
                    onClick={generateAndSendClearDataOtp}
                    disabled={clearDataOtpCountdown > 0 || isSendingClearDataOtp || isClearingData}
                    className="text-[11px] font-bold text-amber-600 hover:text-amber-700 disabled:text-slate-400 disabled:cursor-not-allowed flex items-center gap-1"
                  >
                    {isSendingClearDataOtp ? (
                      <RefreshCw size={11} className="animate-spin" />
                    ) : (
                      <Send size={11} />
                    )}
                    <span>
                      {clearDataOtpCountdown > 0 
                        ? `Resend in ${clearDataOtpCountdown}s` 
                        : isSendingClearDataOtp ? 'Sending...' : 'Resend OTP'}
                    </span>
                  </button>
                </div>

                <div className="relative">
                  <input 
                    type="text" 
                    maxLength={6}
                    value={clearDataOtp}
                    onChange={(e) => setClearDataOtp(e.target.value.replace(/\D/g, ''))}
                    disabled={isClearingData}
                    className="w-full bg-slate-50 border border-slate-200 rounded-lg py-2 px-3 text-center text-sm font-mono font-bold tracking-widest text-slate-900 focus:outline-hidden focus:ring-1 focus:ring-red-500"
                    placeholder="6-Digit OTP"
                  />
                </div>

                {clearDataOtpSuccessMsg && (
                  <p className="text-[11px] text-emerald-700 font-medium flex items-center gap-1 mt-1">
                    <CheckCircle2 size={12} className="text-emerald-500 shrink-0" />
                    <span>{clearDataOtpSuccessMsg}</span>
                  </p>
                )}
                <p className="text-[10px] text-slate-400">
                  Verification OTP has been dispatched to: <span className="font-mono font-bold text-slate-600">{user?.email || auth.currentUser?.email}</span>
                </p>
              </div>

              {/* Error Message */}
              {clearingDataError && (
                <div className="bg-red-50 border border-red-200 text-red-700 px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-2">
                  <AlertCircle size={14} className="text-red-500 shrink-0" />
                  <span>{clearingDataError}</span>
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setShowClearDataModal(false);
                    setClearDataPassword('');
                    setClearDataOtp('');
                    setClearingDataError('');
                  }}
                  disabled={isClearingData}
                  className="flex-1 py-2 px-3 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 font-bold text-xs rounded-lg transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={executeClearSampleData}
                  disabled={isClearingData || !clearDataPassword || clearDataOtp.length !== 6}
                  className="flex-1 py-2 px-3 bg-red-600 hover:bg-red-700 disabled:bg-red-300 disabled:cursor-not-allowed text-white font-bold text-xs rounded-lg transition cursor-pointer flex items-center justify-center gap-1.5 shadow-xs"
                >
                  {isClearingData ? (
                    <>
                      <RefreshCw size={13} className="animate-spin" />
                      <span>Verifying & Wiping...</span>
                    </>
                  ) : (
                    <>
                      <Lock size={13} />
                      <span>Verify & Wipe Data</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Persistent Offline Connectivity Indicator */}
      <OfflineIndicator />
      <VersionUpdateToast />

      {/* First-Run Welcome Tour Overlay for Approved Employees */}
      {showWelcomeTour && user && (
        <Suspense fallback={null}>
          <WelcomeTour
            userName={user.name}
            onClose={() => setShowWelcomeTour(false)}
          />
        </Suspense>
      )}

      {/* Unsaved Pre-Order Navigation Guard */}
      <ConfirmDialog
        isOpen={Boolean(pendingNavigation)}
        onClose={() => setPendingNavigation(null)}
        onConfirm={() => {
          const target = pendingNavigation;
          setPendingNavigation(null);
          setPreOrderCreateDirty(false);
          if (target) {
            performNavigate(target.tab, target.subAction, target.initialId);
          }
        }}
        title="Leave without saving Pre-Order?"
        message="You have unsaved customer or product details in your Pre-Order draft. Navigating away will discard them."
        confirmLabel="Discard & Leave"
        cancelLabel="Stay Here"
        variant="warning"
      />

      {/* Manual Migration / Export Read-Count Confirmation */}
      <ConfirmDialog
        isOpen={Boolean(pendingManualTool)}
        onClose={() => setPendingManualTool(null)}
        onConfirm={() => {
          const tool = pendingManualTool;
          setPendingManualTool(null);
          if (tool) {
            void tool.run();
          }
        }}
        title={pendingManualTool?.title || 'Confirm Manual Tool'}
        message={pendingManualTool?.message || ''}
        confirmLabel={pendingManualTool?.confirmLabel || 'Confirm'}
        cancelLabel="Cancel"
        variant="warning"
      />
      </div>
    </div>
    </ThemeProvider>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <DialogProvider>
        <AppContent />
      </DialogProvider>
    </ToastProvider>
  );
}
