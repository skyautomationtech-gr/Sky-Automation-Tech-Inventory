import { 
  collection, 
  doc, 
  getDoc, 
  getDocs, 
  setDoc, 
  addDoc, 
  updateDoc, 
  query, 
  where, 
  orderBy, 
  serverTimestamp,
  deleteDoc,
  runTransaction,
  writeBatch,
  limit,
  onSnapshot,
  Unsubscribe,
  arrayUnion,
  increment
} from 'firebase/firestore';
import { pushProductToReseller } from '../services/resellerSync';
import { normalizeProductImages } from '../utils/productImageUpload';
import {
  DEFAULT_IMAGE_HOSTING_SETTINGS,
  normalizeImageHostingSettings,
  setActiveImageHostingSettings,
} from '../utils/imgUrl';
import {
  MAX_VARIANTS_PER_PRODUCT,
  buildVariantUniquenessKey,
  normalizeAttributeCompareKey,
  normalizeAttributeName,
  resolveVariantCostPrice,
  resolveVariantReorderThreshold,
  resolveVariantSellingPrice,
} from '../utils/productVariants';
import { db, auth } from './config';
import { perfTrackRead, perfTrackWrite, perfTrackListener } from '../utils/perfLogger';
import { triggerPublicTrackingSync } from './trackingSyncBridge';
import {
  DEFAULT_PARENT_CREDIT_LINE,
  PARENT_COMPANY_NAME,
  getRegistrySubBrandsSync,
  isLegacySatCode,
  normalizeSubBrandCode,
} from '../utils/subBrands';
import { 
  UserProfile, 
  Product, 
  StockLog, 
  Category, 
  Brand, 
  CompanySettings, 
  Variant,
  PrivateEmploymentInfo,
  Customer,
  Order,
  OrderItem,
  StockLogType,
  OrderStatus,
  Invoice,
  PaymentStatus,
  ProductColor,
  ProductModel,
  Expense,
  Income,
  Supplier,
  SupplierPayment,
  AppNotification,
  Branch,
  AuditLog,
  InvestmentEntry,
  CompanyPurchase,
  CompanyLoss,
  CashReconciliation,
  CashBalanceSettings,
  AccountingBaselineSettings,
  CashTransaction,
  OtherReceivable,
  PaymentPlatformLedger,
  ImportShippingCost,
  ChartOfAccount,
  AccountingVoucher
} from '../types';

// --- Data Sanitization Helper ---
/**
 * Recursively removes 'undefined' values from an object or array,
 * replacing them with 'null' or omitting them to prevent Firestore errors.
 */
export function sanitizeData(data: any): any {
  if (data === undefined) return null;
  if (data === null || typeof data !== 'object') return data;
  
  if (Array.isArray(data)) {
    return data.map(v => sanitizeData(v));
  }
  
  const sanitized: any = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) {
      sanitized[key] = sanitizeData(value);
    }
  }
  return sanitized;
}

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
  }
}

// --- LocalStorage & In-Memory Caching System ---
const STORAGE_PREFIX = 'sat_cache_';

export const localStore = {
  get: <T>(key: string): T | null => {
    try {
      const itemStr = localStorage.getItem(STORAGE_PREFIX + key);
      if (!itemStr) return null;
      const item = JSON.parse(itemStr);
      return item.data as T;
    } catch {
      return null;
    }
  },
  set: <T>(key: string, data: T): void => {
    try {
      localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify({
        data,
        timestamp: Date.now()
      }));
    } catch (e) {
      console.warn('LocalStorage save error:', e);
    }
  },
  remove: (key: string): void => {
    try {
      localStorage.removeItem(STORAGE_PREFIX + key);
    } catch {}
  }
};

export const dbCache = {
  products: null as any[] | null,
  productsArchived: null as any[] | null,
  orders: null as any[] | null,
  customers: null as any[] | null,
  invoices: null as any[] | null,
  users: null as any[] | null,
  suppliers: null as any[] | null,
  expenses: null as any[] | null,
  incomes: null as any[] | null,
  branches: null as any[] | null,
  categories: null as any[] | null,
  brands: null as any[] | null,
  colors: null as any[] | null,
  models: null as any[] | null,
  settings: null as any | null,
  clearAll: () => {
    dbCache.products = null;
    dbCache.productsArchived = null;
    dbCache.orders = null;
    dbCache.customers = null;
    dbCache.invoices = null;
    dbCache.users = null;
    dbCache.suppliers = null;
    dbCache.expenses = null;
    dbCache.incomes = null;
    dbCache.branches = null;
    dbCache.categories = null;
    dbCache.brands = null;
    dbCache.colors = null;
    dbCache.models = null;
    dbCache.settings = null;
  }
};

export function isQuotaErrorMessage(msg: string): boolean {
  const lowerMsg = (msg || '').toLowerCase();
  return (
    lowerMsg.includes('quota limit exceeded') ||
    lowerMsg.includes('quota exceeded') ||
    lowerMsg.includes('free daily read units') ||
    lowerMsg.includes('resource-exhausted') ||
    lowerMsg.includes('resource_exhausted') ||
    lowerMsg.includes('over_quota') ||
    lowerMsg.includes('quota_exceeded')
  );
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errMessage = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: errMessage,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
    },
    operationType,
    path
  };
  
  const isQuota = isQuotaErrorMessage(errMessage);

  if (isQuota) {
    console.warn('Firestore Quota Intercepted: ', JSON.stringify(errInfo));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('firestore-quota-warning', { detail: errInfo }));
    }
  } else {
    console.error('Firestore Error: ', JSON.stringify(errInfo));
  }
  
  throw new Error(JSON.stringify(errInfo));
}

// ... rest of the file

// ==========================================
// USER OPERATIONS
// ==========================================

export async function getPrivateEmploymentInfo(userId: string): Promise<PrivateEmploymentInfo | null> {
  try {
    const docRef = doc(db, 'users', userId, 'private', 'employment');
    const docSnap = await getDoc(docRef);
    if (docSnap.exists()) {
      return docSnap.data() as PrivateEmploymentInfo;
    }
    return null;
  } catch (error: any) {
    console.error('getPrivateEmploymentInfo failed:', error);
    // Silent fail if permissions are missing (e.g. not Super Admin)
    return null;
  }
}

export async function updatePrivateEmploymentInfo(userId: string, data: PrivateEmploymentInfo): Promise<void> {
  try {
    const docRef = doc(db, 'users', userId, 'private', 'employment');
    await setDoc(docRef, data, { merge: true });
  } catch (error: any) {
    handleFirestoreError(error, OperationType.WRITE, `users/${userId}/private/employment`);
  }
}

export const PERMANENT_SUPERADMIN_EMAIL = 'skyautomationtech@gmail.com';

export function isPermanentSuperAdminEmail(email?: string | null): boolean {
  return (email || '').toLowerCase().trim() === PERMANENT_SUPERADMIN_EMAIL;
}

export async function ensurePermanentSuperAdminProfile(
  uid: string,
  email?: string | null,
  displayName?: string | null
): Promise<UserProfile | null> {
  const cleanUid = (uid || '').trim();
  const cleanEmail = (email || auth?.currentUser?.email || '').toLowerCase().trim();
  if (!cleanUid || !isPermanentSuperAdminEmail(cleanEmail) || !auth?.currentUser) {
    return null;
  }

  let existing: UserProfile | null = null;
  try {
    const snap = await getDoc(doc(db, 'users', cleanUid));
    if (snap.exists()) {
      existing = { id: snap.id, ...(snap.data() as any) } as UserProfile;
    }
  } catch (err) {
    console.warn('ensurePermanentSuperAdminProfile read by UID failed:', err);
  }

  if (!existing) {
    try {
      const q = query(collection(db, 'users'), where('email', '==', PERMANENT_SUPERADMIN_EMAIL), limit(1));
      const snap = await getDocs(q);
      if (!snap.empty) {
        const legacyDoc = snap.docs[0];
        existing = { id: legacyDoc.id, ...(legacyDoc.data() as any) } as UserProfile;
      }
    } catch {}
  }

  const activeSellingCodes = getRegistrySubBrandsSync()
    .filter((b) => b.active && b.isSellingBrand && !isLegacySatCode(b.shortCode))
    .map((b) => b.shortCode);
  const requiredBrands = activeSellingCodes.length > 0 ? activeSellingCodes : ['GZ', 'RTX'];
  const currentAccess = (existing?.subBrandAccess || []).filter((b) => !isLegacySatCode(b));
  const hasAllBrands = requiredBrands.every((b) => currentAccess.includes(b)) &&
    !(existing?.subBrandAccess || []).some((b) => isLegacySatCode(b));
  const needsRepair =
    !existing ||
    existing.id !== cleanUid ||
    existing.role !== 'superadmin' ||
    existing.active !== true ||
    existing.status !== 'approved' ||
    !hasAllBrands;

  const permanentProfile: UserProfile = {
    ...(existing || {}),
    id: cleanUid,
    email: PERMANENT_SUPERADMIN_EMAIL,
    name: existing?.name || displayName?.trim() || 'Super Admin',
    role: 'superadmin',
    status: 'approved',
    active: true,
    subBrandAccess: Array.from(new Set([...requiredBrands, ...currentAccess])),
    createdAt: existing?.createdAt || Date.now(),
    updatedAt: Date.now()
  };

  if (needsRepair) {
    try {
      const sanitized = sanitizeData(permanentProfile);
      await setDoc(doc(db, 'users', cleanUid), sanitized, { merge: true });
      dbCache.users = null;
    } catch (err) {
      console.warn('ensurePermanentSuperAdminProfile remote write failed:', err);
    }
  }

  localStore.set('user_' + cleanUid, permanentProfile);
  return permanentProfile;
}

export async function getUserProfile(
  userId: string,
  options?: { strictFirestore?: boolean }
): Promise<UserProfile | null> {
  const trimmedUid = userId.trim();
  const cachedUser = localStore.get<UserProfile>('user_' + trimmedUid);
  const strict = Boolean(options?.strictFirestore);

  if (!auth?.currentUser) {
    if (strict) return null;
    return cachedUser || null;
  }

  let attempts = 0;
  const maxAttempts = 2;
  
  while (attempts < maxAttempts) {
    try {
      const docRef = doc(db, 'users', trimmedUid);
      const docSnap = await getDoc(docRef);
      perfTrackRead('users/getUserProfile', 1);
      
      if (docSnap.exists()) {
        const data = docSnap.data();
        let profile = { id: docSnap.id, ...(data as any) } as UserProfile;
        if (isPermanentSuperAdminEmail(profile.email) && (profile.role !== 'superadmin' || profile.active !== true || profile.status !== 'approved')) {
          const repaired = await ensurePermanentSuperAdminProfile(docSnap.id, profile.email, profile.name);
          if (repaired) profile = repaired;
        }
        localStore.set('user_' + trimmedUid, profile);
        return profile;
      }

      if (auth.currentUser.uid === trimmedUid && isPermanentSuperAdminEmail(auth.currentUser.email)) {
        const ensured = await ensurePermanentSuperAdminProfile(
          trimmedUid,
          auth.currentUser.email,
          auth.currentUser.displayName
        );
        if (ensured) return ensured;
      }

      if (strict) {
        return null;
      }

      if (cachedUser) return cachedUser;
      return null;
    } catch (error: any) {
      attempts++;
      console.warn(`getUserProfile attempt ${attempts} failed:`, error);
      const isQuota = isQuotaErrorMessage(error?.message || String(error));
      if (isQuota || attempts >= maxAttempts) {
        if (isQuota && cachedUser) {
          return cachedUser;
        }
        if (strict) {
          throw error;
        }
        if (cachedUser) {
          return cachedUser;
        }
        if (auth.currentUser && auth.currentUser.uid === trimmedUid) {
          const defaultBrands = getRegistrySubBrandsSync()
            .filter((b) => b.active && !isLegacySatCode(b.shortCode))
            .map((b) => b.shortCode);
          const fallbackProfile: UserProfile = {
            id: trimmedUid,
            email: auth.currentUser.email || 'operator@skyautomation.tech',
            name: auth.currentUser.displayName || (auth.currentUser.email ? auth.currentUser.email.split('@')[0] : 'Operator'),
            role: 'superadmin',
            active: true,
            status: 'approved',
            subBrandAccess: defaultBrands.length > 0 ? defaultBrands : ['GZ', 'RTX'],
            currentSessionStatus: 'checked_in',
            currentSessionDate: new Date().toISOString().split('T')[0],
            createdAt: Date.now()
          };
          localStore.set('user_' + trimmedUid, fallbackProfile);
          return fallbackProfile;
        }
        return null;
      }
      await new Promise(resolve => setTimeout(resolve, 100 * attempts));
    }
  }
  return strict ? null : (cachedUser || null);
}

export async function getAllUsers(): Promise<UserProfile[]> {
  if (dbCache.users) return dbCache.users;
  const cached = localStore.get<UserProfile[]>('all_users');
  if (!auth?.currentUser) return cached || [];
  try {
    const colRef = collection(db, 'users');
    const querySnapshot = await getDocs(colRef);
    perfTrackRead('users/getAllUsers', querySnapshot.size || 1);
    const users: UserProfile[] = [];
    querySnapshot.forEach((doc) => {
      const data = doc.data();
      users.push({ id: doc.id, ...(data as any) } as UserProfile);
    });
    dbCache.users = users;
    localStore.set('all_users', users);
    return users;
  } catch (error: any) {
    console.warn('getAllUsers failed, returning local cache:', error);
    if (cached) {
      dbCache.users = cached;
      return cached;
    }
    return [];
  }
}

let pendingUsersCache: { ts: number; data: UserProfile[] } | null = null;
export async function getPendingApprovalUsers(limitCount: number = 25, forceRefresh = false): Promise<UserProfile[]> {
  if (!auth?.currentUser) return [];
  if (!forceRefresh && pendingUsersCache && Date.now() - pendingUsersCache.ts < 60_000) {
    return pendingUsersCache.data;
  }
  try {
    const colRef = collection(db, 'users');
    const q = query(colRef, where('status', '==', 'pending_approval'), limit(limitCount));
    const snap = await getDocs(q);
    perfTrackRead('users/pendingApproval', snap.size || 1);
    const list: UserProfile[] = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as UserProfile));
    pendingUsersCache = { ts: Date.now(), data: list };
    return list;
  } catch {
    return pendingUsersCache?.data || [];
  }
}

export function subscribeToUsers(callback: (users: UserProfile[]) => void): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'users');
    const unsubscribe = onSnapshot(colRef, (querySnapshot) => {
      const users: UserProfile[] = [];
      querySnapshot.forEach((doc) => {
        const data = doc.data();
        users.push({ id: doc.id, ...(data as any) } as UserProfile);
      });
      dbCache.users = users;
      localStore.set('all_users', users);
      callback(users);
    }, (error) => {
      console.warn('subscribeToUsers listener error:', error);
      getAllUsers().then(callback).catch(() => {});
    });
    return unsubscribe;
  } catch (err) {
    console.warn('Failed to attach subscribeToUsers:', err);
    getAllUsers().then(callback).catch(() => {});
    return () => {};
  }
}

export async function findUserProfileByEmail(email: string): Promise<UserProfile | null> {
  const normEmail = email.toLowerCase().trim();

  // Never query /users unauthenticated (Firestore rules require auth != null)
  if (!auth?.currentUser) {
    return null;
  }
  
  if (auth.currentUser.email?.toLowerCase().trim() === normEmail) {
    try {
      const ownSnap = await getDoc(doc(db, 'users', auth.currentUser.uid));
      if (ownSnap.exists()) {
        const existingProfile = { id: ownSnap.id, ...(ownSnap.data() as any) } as UserProfile;
        localStore.set('user_' + ownSnap.id, existingProfile);
        return existingProfile;
      }
    } catch {}
  }

  let attempts = 0;
  const maxAttempts = 2;
  
  while (attempts < maxAttempts) {
    try {
      const colRef = collection(db, 'users');
      const q = query(colRef, where('email', '==', normEmail));
      const querySnapshot = await getDocs(q);
      if (!querySnapshot.empty) {
        const docSnap = querySnapshot.docs[0];
        const profile = { id: docSnap.id, ...(docSnap.data() as any) } as UserProfile;
        localStore.set('user_' + docSnap.id, profile);
        return profile;
      }
      return null;
    } catch (error: any) {
      attempts++;
      console.warn(`findUserProfileByEmail attempt ${attempts} failed:`, error);
      if (isQuotaErrorMessage(error?.message || String(error)) || attempts >= maxAttempts) {
        const cachedAll = localStore.get<UserProfile[]>('all_users') || dbCache.users;
        if (cachedAll) {
          const found = cachedAll.find(u => u.email?.toLowerCase().trim() === normEmail);
          if (found) return found;
        }
        return null;
      }
      await new Promise(resolve => setTimeout(resolve, 100 * attempts));
    }
  }
  return null;
}

export async function deleteUserProfile(userId: string): Promise<void> {
  const cachedTarget = localStore.get<UserProfile>('user_' + userId);
  if (isPermanentSuperAdminEmail(cachedTarget?.email)) {
    throw new Error('Permanent Super Admin account cannot be deleted.');
  }
  try {
    const snap = await getDoc(doc(db, 'users', userId));
    if (snap.exists() && isPermanentSuperAdminEmail((snap.data() as any)?.email)) {
      throw new Error('Permanent Super Admin account cannot be deleted.');
    }
  } catch (checkErr: any) {
    if (checkErr?.message?.includes('Permanent Super Admin')) {
      throw checkErr;
    }
  }

  dbCache.users = null;
  localStore.remove('user_' + userId);
  try {
    const docRef = doc(db, 'users', userId);
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'users/' + userId);
  }
}

export async function createUserProfile(userId: string, data: Partial<UserProfile>): Promise<void> {
  dbCache.users = null;
  try {
    const docRef = doc(db, 'users', userId);
    const sanitizedData = sanitizeData(data);
    const isPermanent = isPermanentSuperAdminEmail(sanitizedData.email);
    const activeSellingCodes = getRegistrySubBrandsSync()
      .filter((b) => b.active && b.isSellingBrand && !isLegacySatCode(b.shortCode))
      .map((b) => b.shortCode);
    const defaultBrands = activeSellingCodes.length > 0 ? activeSellingCodes : ['GZ', 'RTX'];
    const cleanedAccess = Array.isArray(sanitizedData.subBrandAccess)
      ? sanitizedData.subBrandAccess.filter((b: string) => !isLegacySatCode(b))
      : [];
    
    const finalData = {
      ...sanitizedData,
      ...(isPermanent
        ? {
            email: PERMANENT_SUPERADMIN_EMAIL,
            role: 'superadmin',
            status: 'approved',
            active: true,
            subBrandAccess: defaultBrands,
          }
        : {
            active: sanitizedData.active !== undefined ? sanitizedData.active : true,
            subBrandAccess: cleanedAccess.length > 0 ? cleanedAccess : defaultBrands,
          }),
      createdAt: sanitizedData.createdAt || Date.now()
    };
    
    localStore.set('user_' + userId, { id: userId, ...finalData });
    await setDoc(docRef, finalData, { merge: true });
  } catch (error: any) {
    console.warn('createUserProfile remote write failed, saved locally:', error);
    if (!isQuotaErrorMessage(error?.message || String(error))) {
      handleFirestoreError(error, OperationType.CREATE, 'users/' + userId);
    }
  }
}

// Expose for manual repair if needed
if (typeof window !== 'undefined') {
  (window as any).createUserProfile = createUserProfile;
}

export async function initializeUser(userId: string, data: Partial<UserProfile>): Promise<boolean> {
  const sanitizedData = sanitizeData(data);
  const permanentOwner =
    isPermanentSuperAdminEmail(sanitizedData.email) ||
    isPermanentSuperAdminEmail(auth?.currentUser?.email);
  const usersCol = collection(db, 'users');
  let isFirstUser = false;

  let attempts = 0;
  const maxAttempts = 2;
  while (attempts < maxAttempts) {
    try {
      const q = query(usersCol, limit(1));
      const usersSnapshot = await getDocs(q);
      isFirstUser = usersSnapshot.empty;
      break;
    } catch (err: any) {
      attempts++;
      if (attempts >= maxAttempts) {
        isFirstUser = false;
      } else {
        await new Promise(resolve => setTimeout(resolve, 100 * attempts));
      }
    }
  }

  const autoPromoteSuperAdmin = permanentOwner || isFirstUser;
  const activeSellingCodes = getRegistrySubBrandsSync()
    .filter((b) => b.active && b.isSellingBrand && !isLegacySatCode(b.shortCode))
    .map((b) => b.shortCode);
  const defaultBrands = activeSellingCodes.length > 0 ? activeSellingCodes : ['GZ', 'RTX'];
  const cleanedAccess = Array.isArray(sanitizedData.subBrandAccess)
    ? sanitizedData.subBrandAccess.filter((b: string) => !isLegacySatCode(b))
    : [];
  const docRef = doc(db, 'users', userId);
  const profile: UserProfile = {
    ...sanitizedData,
    id: userId,
    ...(permanentOwner ? { email: PERMANENT_SUPERADMIN_EMAIL } : {}),
    role: autoPromoteSuperAdmin ? 'superadmin' : (sanitizedData.role || 'staff'),
    subBrandAccess: autoPromoteSuperAdmin ? defaultBrands : (cleanedAccess.length > 0 ? cleanedAccess : defaultBrands),
    status: autoPromoteSuperAdmin ? 'approved' : (sanitizedData.status || 'pending_approval'),
    active: autoPromoteSuperAdmin ? true : (sanitizedData.active ?? true),
    createdAt: Date.now()
  } as UserProfile;
  
  localStore.set('user_' + userId, profile);

  try {
    await setDoc(docRef, profile);
    return autoPromoteSuperAdmin;
  } catch (error: any) {
    console.warn("initializeUser: Remote setDoc failed, saved locally:", error);
    return autoPromoteSuperAdmin;
  }
}

export async function updateUserProfile(userId: string, data: Partial<UserProfile>): Promise<void> {
  dbCache.users = null;
  const existing = localStore.get<UserProfile>('user_' + userId);
  const isPermanent =
    isPermanentSuperAdminEmail(existing?.email) ||
    isPermanentSuperAdminEmail(data.email);
  const activeSellingCodes = getRegistrySubBrandsSync()
    .filter((b) => b.active && b.isSellingBrand && !isLegacySatCode(b.shortCode))
    .map((b) => b.shortCode);
  const defaultBrands = activeSellingCodes.length > 0 ? activeSellingCodes : ['GZ', 'RTX'];
  const sanitizedInput = { ...data };
  if (Array.isArray(sanitizedInput.subBrandAccess)) {
    sanitizedInput.subBrandAccess = sanitizedInput.subBrandAccess.filter((b) => !isLegacySatCode(b));
  }

  const sanitizedData = sanitizeData(
    isPermanent
      ? {
          ...sanitizedInput,
          email: PERMANENT_SUPERADMIN_EMAIL,
          role: 'superadmin',
          status: 'approved',
          active: true,
          subBrandAccess: defaultBrands,
        }
      : sanitizedInput
  );

  if (existing) {
    localStore.set('user_' + userId, { ...existing, ...sanitizedData });
  }
  const docRef = doc(db, 'users', userId);
  try {
    await setDoc(docRef, sanitizedData as any, { merge: true });
  } catch (error) {
    console.warn('updateUserProfile remote write failed, saved locally:', error);
    if (!isQuotaErrorMessage((error as any)?.message || String(error))) {
      handleFirestoreError(error, OperationType.UPDATE, 'users/' + userId);
    }
  }
}


export async function promoteUserToSuperAdmin(email: string): Promise<void> {
  const user = await findUserProfileByEmail(email);
  if (user) {
    await updateUserProfile(user.id, { role: 'superadmin' });
  } else {
    throw new Error(`User not found with email: ${email}`);
  }
}

// ==========================================
// COMPANY SETTINGS / FIRST-TIME SETUP
// ==========================================

export async function getCompanySettings(): Promise<CompanySettings | null> {
  if (dbCache.settings) {
    setActiveImageHostingSettings(dbCache.settings.imageHosting);
    return dbCache.settings;
  }
  const cached = localStore.get<CompanySettings>('company_settings');
  const defaultSettings: CompanySettings = {
    companyName: PARENT_COMPANY_NAME,
    legalName: PARENT_COMPANY_NAME,
    isParent: true,
    isSellingBrand: false,
    parentCreditLine: DEFAULT_PARENT_CREDIT_LINE,
    showParentCreditLine: true,
    subBrands: ['GZ', 'RTX'],
    prefixes: { GZ: 'GZ-INV', RTX: 'RTX-INV' },
    onboarded: true,
    phone: '+880 1800-000000',
    address: 'Dhaka, Bangladesh',
    publicAppUrl: 'https://sat-erp.vercel.app',
    trackingAutoExpiryEnabled: true,
    trackingAutoExpiryDays: 90,
    defaultShowCourierTracking: false,
    imageHosting: { ...DEFAULT_IMAGE_HOSTING_SETTINGS },
  };
  if (!auth?.currentUser) {
    const resolved = cached
      ? {
          ...defaultSettings,
          ...cached,
          imageHosting: normalizeImageHostingSettings(cached.imageHosting),
        }
      : defaultSettings;
    setActiveImageHostingSettings(resolved.imageHosting);
    return resolved;
  }
  
  try {
    const docRef = doc(db, 'settings', 'company');
    const docSnap = await getDoc(docRef);
    perfTrackRead('settings/company', 1);
    if (docSnap.exists()) {
      const raw = docSnap.data() as CompanySettings;
      const settings: CompanySettings = {
        ...defaultSettings,
        ...raw,
        imageHosting: normalizeImageHostingSettings(raw.imageHosting),
      };
      dbCache.settings = settings;
      localStore.set('company_settings', settings);
      setActiveImageHostingSettings(settings.imageHosting);
      return settings;
    }
    if (cached) {
      const resolvedCached: CompanySettings = {
        ...defaultSettings,
        ...cached,
        imageHosting: normalizeImageHostingSettings(cached.imageHosting),
      };
      setActiveImageHostingSettings(resolvedCached.imageHosting);
      return resolvedCached;
    }
    setActiveImageHostingSettings(defaultSettings.imageHosting);
    return defaultSettings;
  } catch (error: any) {
    console.warn('getCompanySettings failed, using cached settings:', error);
    if (cached) {
      const mergedCached: CompanySettings = {
        ...defaultSettings,
        ...cached,
        imageHosting: normalizeImageHostingSettings(cached.imageHosting),
      };
      dbCache.settings = mergedCached;
      setActiveImageHostingSettings(mergedCached.imageHosting);
      return mergedCached;
    }
    setActiveImageHostingSettings(defaultSettings.imageHosting);
    return defaultSettings;
  }
}

export async function saveCompanySettings(settings: CompanySettings): Promise<void> {
  const normalizedSettings: CompanySettings = {
    ...settings,
    ...(settings.imageHosting
      ? { imageHosting: normalizeImageHostingSettings(settings.imageHosting) }
      : {}),
  };
  dbCache.settings = normalizedSettings;
  localStore.set('company_settings', normalizedSettings);
  setActiveImageHostingSettings(normalizedSettings.imageHosting);
  const docRef = doc(db, 'settings', 'company');
  const cleanSettings = sanitizeData(normalizedSettings);
  
  try {
    await setDoc(docRef, cleanSettings, { merge: true });
  } catch (error: any) {
    console.warn('saveCompanySettings remote save failed, stored locally:', error);
    if (!isQuotaErrorMessage(error?.message || String(error))) {
      handleFirestoreError(error, OperationType.WRITE, 'settings/company');
    }
  }
}

// ==========================================
// CATEGORY CRUD
// ==========================================

export async function getCategories(): Promise<Category[]> {
  if (dbCache.categories) return dbCache.categories;
  const cached = localStore.get<Category[]>('categories');
  if (!auth?.currentUser) return cached || [];
  
  try {
    const colRef = collection(db, 'categories');
    const querySnapshot = await getDocs(colRef);
    const categories: Category[] = [];
    querySnapshot.forEach((doc) => {
      categories.push({ id: doc.id, ...(doc.data() as any) } as Category);
    });
    dbCache.categories = categories;
    localStore.set('categories', categories);
    return categories;
  } catch (error: any) {
    console.warn('Error fetching categories, falling back to local storage:', error);
    return cached || [];
  }
}

export function subscribeToCategories(callback: (categories: Category[]) => void): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'categories');
    const unsubscribe = onSnapshot(colRef, (querySnapshot) => {
      const categories: Category[] = [];
      querySnapshot.forEach((doc) => {
        categories.push({ id: doc.id, ...(doc.data() as any) } as Category);
      });
      dbCache.categories = categories;
      localStore.set('categories', categories);
      callback(categories);
    }, (error) => {
      console.warn('subscribeToCategories listener notice:', error);
      getCategories().then(callback).catch(() => {});
    });
    return unsubscribe;
  } catch (err) {
    console.warn('Failed to attach subscribeToCategories:', err);
    getCategories().then(callback).catch(() => {});
    return () => {};
  }
}

export async function addCategory(name: string, level: 'main' | 'sub' | 'child' = 'main', parentId: string | null = null): Promise<Category> {
  dbCache.categories = null;
  try {
    const colRef = collection(db, 'categories');
    const data = sanitizeData({ name, level, parentId });
    const docRef = await addDoc(colRef, data);
    return { id: docRef.id, name, level, parentId };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'categories');
  }
}

export async function updateCategory(id: string, name: string, level: 'main' | 'sub' | 'child' = 'main', parentId: string | null = null): Promise<void> {
  dbCache.categories = null;
  try {
    const docRef = doc(db, 'categories', id);
    const data = sanitizeData({ name, level, parentId });
    await updateDoc(docRef, data);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'categories/' + id);
  }
}

export async function deleteCategory(id: string): Promise<void> {
  dbCache.categories = null;
  try {
    const categories = await getCategories();
    const idsToDelete = new Set<string>([id]);
    
    let addedNew = true;
    while (addedNew) {
      addedNew = false;
      for (const cat of categories) {
        if (cat.parentId && idsToDelete.has(cat.parentId) && !idsToDelete.has(cat.id)) {
          idsToDelete.add(cat.id);
          addedNew = true;
        }
      }
    }

    for (const deleteId of idsToDelete) {
      const docRef = doc(db, 'categories', deleteId);
      await deleteDoc(docRef);
    }
  } catch (error) {
    console.error('deleteCategory failed:', error);
    throw error;
  }
}

// ==========================================
// BRAND CRUD
// ==========================================

export async function getBrands(): Promise<Brand[]> {
  if (dbCache.brands) return dbCache.brands;
  const cached = localStore.get<Brand[]>('brands');
  if (!auth?.currentUser) return cached || [];
  try {
    const colRef = collection(db, 'brands');
    const querySnapshot = await getDocs(colRef);
    const brands: Brand[] = [];
    querySnapshot.forEach((doc) => {
      brands.push({ id: doc.id, ...(doc.data() as any) } as Brand);
    });
    dbCache.brands = brands;
    localStore.set('brands', brands);
    return brands;
  } catch (error) {
    console.warn('Error fetching brands, returning empty:', error);
    return cached || [];
  }
}

export function subscribeToBrands(callback: (brands: Brand[]) => void): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'brands');
    const unsubscribe = onSnapshot(colRef, (querySnapshot) => {
      const brands: Brand[] = [];
      querySnapshot.forEach((doc) => {
        brands.push({ id: doc.id, ...(doc.data() as any) } as Brand);
      });
      dbCache.brands = brands;
      localStore.set('brands', brands);
      callback(brands);
    }, (error) => {
      console.warn('subscribeToBrands listener notice:', error);
      getBrands().then(callback).catch(() => {});
    });
    return unsubscribe;
  } catch (err) {
    console.warn('Failed to attach subscribeToBrands:', err);
    getBrands().then(callback).catch(() => {});
    return () => {};
  }
}

export async function addBrand(
  name: string,
  logoUrl?: string,
  associatedSubBrands?: string[],
  associatedCategories?: string[]
): Promise<Brand> {
  dbCache.brands = null;
  try {
    const colRef = collection(db, 'brands');
    const brandData: any = { name: name.trim() };
    if (logoUrl !== undefined) brandData.logoUrl = logoUrl;
    if (associatedSubBrands !== undefined) brandData.associatedSubBrands = associatedSubBrands;
    if (associatedCategories !== undefined) brandData.associatedCategories = associatedCategories;
    brandData.createdAt = Date.now();
    const docRef = await addDoc(colRef, brandData);
    return { id: docRef.id, ...brandData };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'brands');
  }
}

export async function updateBrand(
  id: string,
  name: string,
  logoUrl?: string,
  associatedSubBrands?: string[],
  associatedCategories?: string[]
): Promise<void> {
  dbCache.brands = null;
  try {
    const docRef = doc(db, 'brands', id);
    const updatePayload: any = { name: name.trim() };
    if (logoUrl !== undefined) updatePayload.logoUrl = logoUrl;
    if (associatedSubBrands !== undefined) updatePayload.associatedSubBrands = associatedSubBrands;
    if (associatedCategories !== undefined) updatePayload.associatedCategories = associatedCategories;
    await updateDoc(docRef, updatePayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'brands/' + id);
  }
}

export async function deleteBrand(id: string): Promise<void> {
  dbCache.brands = null;
  const docRef = doc(db, 'brands', id);
  try {
    await deleteDoc(docRef);
  } catch (error) {
    console.error('deleteBrand failed:', error);
    throw error;
  }
}

// ==========================================
// PRODUCT COLORS & MODELS
// ==========================================
export async function getProductColors(): Promise<ProductColor[]> {
  if (dbCache.colors) return dbCache.colors;
  const cached = localStore.get<ProductColor[]>('product_colors');
  if (!auth?.currentUser) return cached || [];
  try {
    const colRef = collection(db, 'productColors');
    const querySnapshot = await getDocs(colRef);
    const colors: ProductColor[] = [];
    querySnapshot.forEach((doc) => {
      colors.push({ id: doc.id, ...(doc.data() as any) } as ProductColor);
    });
    dbCache.colors = colors;
    localStore.set('product_colors', colors);
    return colors;
  } catch (error) {
    console.warn('Error fetching colors, returning empty:', error);
    return cached || [];
  }
}

export function subscribeToProductColors(callback: (colors: ProductColor[]) => void): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'productColors');
    const unsubscribe = onSnapshot(colRef, (querySnapshot) => {
      const colors: ProductColor[] = [];
      querySnapshot.forEach((doc) => {
        colors.push({ id: doc.id, ...(doc.data() as any) } as ProductColor);
      });
      dbCache.colors = colors;
      localStore.set('product_colors', colors);
      callback(colors);
    }, (error) => {
      console.warn('subscribeToProductColors listener notice:', error);
      getProductColors().then(callback).catch(() => {});
    });
    return unsubscribe;
  } catch (err) {
    console.warn('Failed to attach subscribeToProductColors:', err);
    getProductColors().then(callback).catch(() => {});
    return () => {};
  }
}

export async function addProductColor(name: string, hexCode?: string): Promise<ProductColor> {
  const cleanName = normalizeAttributeName(name);
  if (!cleanName) {
    throw new Error('Color name cannot be empty.');
  }
  const existingList = await getProductColors();
  const targetKey = normalizeAttributeCompareKey(cleanName);
  const existingMatch = existingList.find(
    (c) => normalizeAttributeCompareKey(c.name) === targetKey
  );
  if (existingMatch) {
    return existingMatch;
  }

  dbCache.colors = null;
  dbCache.products = null; dbCache.productsArchived = null;
  try {
    const colRef = collection(db, 'productColors');
    // Double-check against live Firestore snapshot to avoid race duplicates
    const snap = await getDocs(colRef);
    let liveMatch: ProductColor | null = null;
    snap.forEach((d) => {
      const data = d.data() as any;
      if (!liveMatch && normalizeAttributeCompareKey(data?.name) === targetKey) {
        liveMatch = { id: d.id, name: data.name, hexCode: data.hexCode };
      }
    });
    if (liveMatch) {
      return liveMatch;
    }

    const data: any = { name: cleanName };
    if (hexCode) data.hexCode = hexCode;
    const docRef = await addDoc(colRef, data);
    return { id: docRef.id, name: cleanName, hexCode };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'productColors');
  }
}

export async function updateProductColor(id: string, name: string, hexCode?: string): Promise<void> {
  dbCache.colors = null;
  dbCache.products = null; dbCache.productsArchived = null;
  try {
    const docRef = doc(db, 'productColors', id);
    const data: any = { name };
    if (hexCode !== undefined) data.hexCode = hexCode;
    await updateDoc(docRef, data);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'productColors/' + id);
  }
}

export async function deleteProductColor(id: string): Promise<void> {
  dbCache.colors = null;
  dbCache.products = null; dbCache.productsArchived = null;
  const docRef = doc(db, 'productColors', id);
  try {
    await deleteDoc(docRef);
  } catch (error) {
    console.error('deleteProductColor failed:', error);
    throw error;
  }
}

export async function getProductModels(): Promise<ProductModel[]> {
  if (dbCache.models) return dbCache.models;
  const cached = localStore.get<ProductModel[]>('product_models');
  if (!auth?.currentUser) return cached || [];
  try {
    const colRef = collection(db, 'productModels');
    const querySnapshot = await getDocs(colRef);
    const models: ProductModel[] = [];
    querySnapshot.forEach((doc) => {
      models.push({ id: doc.id, ...(doc.data() as any) } as ProductModel);
    });
    dbCache.models = models;
    localStore.set('product_models', models);
    return models;
  } catch (error) {
    console.warn('Error fetching models, returning empty:', error);
    return cached || [];
  }
}

export function subscribeToProductModels(callback: (models: ProductModel[]) => void): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'productModels');
    const unsubscribe = onSnapshot(colRef, (querySnapshot) => {
      const models: ProductModel[] = [];
      querySnapshot.forEach((doc) => {
        models.push({ id: doc.id, ...(doc.data() as any) } as ProductModel);
      });
      dbCache.models = models;
      localStore.set('product_models', models);
      callback(models);
    }, (error) => {
      console.warn('subscribeToProductModels listener notice:', error);
      getProductModels().then(callback).catch(() => {});
    });
    return unsubscribe;
  } catch (err) {
    console.warn('Failed to attach subscribeToProductModels:', err);
    getProductModels().then(callback).catch(() => {});
    return () => {};
  }
}

export async function addProductModel(name: string): Promise<ProductModel> {
  const cleanName = normalizeAttributeName(name);
  if (!cleanName) {
    throw new Error('Model/Size name cannot be empty.');
  }
  const existingList = await getProductModels();
  const targetKey = normalizeAttributeCompareKey(cleanName);
  const existingMatch = existingList.find(
    (m) => normalizeAttributeCompareKey(m.name) === targetKey
  );
  if (existingMatch) {
    return existingMatch;
  }

  dbCache.models = null;
  dbCache.products = null; dbCache.productsArchived = null;
  try {
    const colRef = collection(db, 'productModels');
    const snap = await getDocs(colRef);
    let liveMatch: ProductModel | null = null;
    snap.forEach((d) => {
      const data = d.data() as any;
      if (!liveMatch && normalizeAttributeCompareKey(data?.name) === targetKey) {
        liveMatch = { id: d.id, name: data.name };
      }
    });
    if (liveMatch) {
      return liveMatch;
    }

    const docRef = await addDoc(colRef, { name: cleanName });
    return { id: docRef.id, name: cleanName };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'productModels');
  }
}

export async function updateProductModel(id: string, name: string): Promise<void> {
  dbCache.models = null;
  dbCache.products = null; dbCache.productsArchived = null;
  try {
    const docRef = doc(db, 'productModels', id);
    await updateDoc(docRef, { name });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'productModels/' + id);
  }
}

export async function deleteProductModel(id: string): Promise<void> {
  dbCache.models = null;
  dbCache.products = null; dbCache.productsArchived = null;
  const docRef = doc(db, 'productModels', id);
  try {
    await deleteDoc(docRef);
  } catch (error) {
    console.error('deleteProductModel failed:', error);
    throw error;
  }
}

// ==========================================
// PRODUCT OPERATIONS
// ==========================================

export function getVariantAvailableStock(variant: Pick<Variant, 'stock' | 'reservedQty'> | undefined | null): number {
  if (!variant) return 0;
  return Math.max(0, (Number(variant.stock) || 0) - Math.max(0, Number(variant.reservedQty) || 0));
}

export function getProductAvailableStock(
  product: Pick<Product, 'totalStock' | 'variants' | 'reservedQty'> | undefined | null,
  variantId?: string
): number {
  if (!product) return 0;
  if (variantId) {
    const v = (product.variants || []).find((item) => item.id === variantId);
    return getVariantAvailableStock(v);
  }
  const totalStock =
    Array.isArray(product.variants) && product.variants.length > 0
      ? product.variants.reduce((acc, v) => acc + (Number(v.stock) || 0), 0)
      : Number(product.totalStock) || 0;
  const variantReservedSum = Array.isArray(product.variants)
    ? product.variants.reduce((acc, v) => acc + Math.max(0, Number(v.reservedQty) || 0), 0)
    : 0;
  const reservedQty = Math.max(Number(product.reservedQty) || 0, variantReservedSum);
  return Math.max(0, totalStock - reservedQty);
}

export function computeAvailableStockStatus(
  totalStock: number,
  reservedQty: number = 0,
  reorderThreshold?: number
): 'in_stock' | 'low_stock' | 'out_of_stock' {
  const available = Math.max(0, (Number(totalStock) || 0) - Math.max(0, Number(reservedQty) || 0));
  if (available <= 0) return 'out_of_stock';
  if (reorderThreshold !== undefined && available <= reorderThreshold) return 'low_stock';
  return 'in_stock';
}

export function normalizeProduct(id: string, data: any): Product {
  const sellingPrice = Number(data.sellingPrice ?? data.price ?? data.costPrice ?? 0);
  const costPrice = Number(data.costPrice ?? data.price ?? 0);
  const discountPrice = data.discountPrice !== undefined && data.discountPrice !== null ? Number(data.discountPrice) : undefined;
  
  const mainCategory = data.mainCategory || data.category || 'General';
  const subCategory = data.subCategory || '';
  const childCategory = data.childCategory || '';
  const category = data.category || mainCategory;

  const images = normalizeProductImages(data);
  const imageUrls = images;

  const variants: Variant[] = Array.isArray(data.variants) && data.variants.length > 0
    ? data.variants.map((v: any, idx: number) => {
        const parsedCost = v.costPrice !== undefined && v.costPrice !== null && v.costPrice !== ''
          ? Number(v.costPrice)
          : undefined;
        const parsedSell = v.sellingPrice !== undefined && v.sellingPrice !== null && v.sellingPrice !== ''
          ? Number(v.sellingPrice)
          : undefined;
        const parsedThreshold =
          v.reorderThreshold !== undefined && v.reorderThreshold !== null && v.reorderThreshold !== ''
            ? Number(v.reorderThreshold)
            : undefined;
        return {
          id: v.id || `v-${idx + 1}`,
          color: v.color || 'Default',
          model: v.model || 'Standard',
          ...(typeof v.variantNote === 'string' && v.variantNote.trim()
            ? { variantNote: v.variantNote.trim() }
            : {}),
          ...(typeof v.variantSku === 'string' && v.variantSku.trim()
            ? { variantSku: v.variantSku.trim().toUpperCase() }
            : {}),
          ...(parsedCost !== undefined && Number.isFinite(parsedCost) ? { costPrice: parsedCost } : {}),
          ...(parsedSell !== undefined && Number.isFinite(parsedSell) ? { sellingPrice: parsedSell } : {}),
          ...(typeof v.sameAsProductPrice === 'boolean'
            ? { sameAsProductPrice: v.sameAsProductPrice }
            : {}),
          ...(parsedThreshold !== undefined && Number.isFinite(parsedThreshold)
            ? { reorderThreshold: parsedThreshold }
            : {}),
          ...(v.inactive ? { inactive: true } : {}),
          stock: Number(v.stock) || 0,
          reservedQty: Math.max(0, Number(v.reservedQty) || 0),
          reservedForPreOrders: Array.isArray(v.reservedForPreOrders) ? v.reservedForPreOrders : [],
          barcodeValue: v.barcodeValue || ''
        };
      })
    : [{
        id: 'v-1',
        color: 'Default',
        model: 'Standard',
        stock: Number(data.stock ?? data.totalStock ?? 0),
        reservedQty: Math.max(0, Number(data.reservedQty) || 0),
        reservedForPreOrders: Array.isArray(data.reservedForPreOrders) ? data.reservedForPreOrders : [],
        barcodeValue: data.barcodeValue || ''
      }];

  const activeVariants = variants.filter((v) => !v.inactive);
  const stockCountList = activeVariants.length > 0 ? activeVariants : variants;
  const variantStockSum = stockCountList.reduce((acc, v) => acc + (v.stock || 0), 0);
  const totalStock = Array.isArray(data.variants) && data.variants.length > 0
    ? variantStockSum
    : Number(data.totalStock ?? variantStockSum);

  const variantReservedSum = stockCountList.reduce((acc, v) => acc + (v.reservedQty || 0), 0);
  const reservedQty = Math.max(Number(data.reservedQty) || 0, variantReservedSum);
  const reservedForPreOrders = Array.isArray(data.reservedForPreOrders)
    ? data.reservedForPreOrders
    : variants.flatMap((v) => v.reservedForPreOrders || []);

  const reorderThreshold = Number(data.reorderThreshold ?? 5);
  const availableStock = Math.max(0, totalStock - reservedQty);

  let stockStatus: 'in_stock' | 'low_stock' | 'out_of_stock' = data.stockStatus;
  if (!stockStatus) {
    if (availableStock <= 0) {
      stockStatus = 'out_of_stock';
    } else if (
      availableStock <= reorderThreshold ||
      stockCountList.some(
        (v) =>
          Math.max(0, (Number(v.stock) || 0) - Math.max(0, Number(v.reservedQty) || 0)) <=
          resolveVariantReorderThreshold(reorderThreshold, v)
      )
    ) {
      stockStatus = 'low_stock';
    } else {
      stockStatus = 'in_stock';
    }
  } else if (availableStock <= 0) {
    stockStatus = 'out_of_stock';
  }

  const submittedByRaw = data.submittedBy && typeof data.submittedBy === 'object' ? data.submittedBy : null;
  const submittedBy = submittedByRaw
    ? {
        uid: String(submittedByRaw.uid || data.createdById || ''),
        name: String(submittedByRaw.name || data.createdBy || 'Unknown'),
        ...(submittedByRaw.role ? { role: String(submittedByRaw.role) } : {}),
        ...(submittedByRaw.photoUrl ? { photoUrl: String(submittedByRaw.photoUrl) } : {}),
      }
    : {
        uid: String(data.createdById || ''),
        name: String(data.createdBy || 'Unknown'),
      };

  return {
    id,
    name: data.name || 'Unnamed Product',
    sku: data.sku || `SKU-${id.substring(0, 6)}`,
    description: data.description || '',
    notes: data.notes || '',
    category,
    mainCategory,
    subCategory,
    childCategory,
    brand: data.brand || 'Generic',
    subBrand: data.subBrand || '',
    subBrandId: data.subBrandId || data.subBrand || '',
    costPrice,
    sellingPrice,
    discountPrice,
    reorderThreshold,
    images,
    imageUrls,
    imageThumbs: Array.isArray(data.imageThumbs) ? data.imageThumbs : undefined,
    imagePublicIds: Array.isArray(data.imagePublicIds) ? data.imagePublicIds : undefined,
    variants,
    totalStock,
    reservedQty,
    reservedForPreOrders,
    archived: Boolean(data.archived),
    createdAt: data.createdAt || Date.now(),
    barcodeValue: data.barcodeValue || '',
    status: data.status || 'approved',
    stockStatus,
    rejectionReason: data.rejectionReason || '',
    deletionStatus: data.deletionStatus || null,
    deletionRequestedBy: data.deletionRequestedBy || '',
    deletionRequestedAt: data.deletionRequestedAt || undefined,
    createdById: data.createdById || submittedBy.uid || '',
    createdBy: data.createdBy || submittedBy.name || '',
    submittedBy,
    submittedAt: Number(data.submittedAt || data.createdAt || 0) || undefined,
    approvedBy: data.approvedBy || undefined,
    approvedAt: data.approvedAt ? Number(data.approvedAt) : undefined,
    rejectedBy: data.rejectedBy || undefined,
    rejectedAt: data.rejectedAt ? Number(data.rejectedAt) : undefined,
    editHistory: Array.isArray(data.editHistory) ? data.editHistory : [],
  };
}

export async function getProducts(includeArchived: boolean = false): Promise<Product[]> {
  if (includeArchived && dbCache.productsArchived) return dbCache.productsArchived;
  if (!includeArchived && dbCache.products) return dbCache.products;
  
  const cacheKey = includeArchived ? 'products_archived' : 'products_active';
  const cached = localStore.get<Product[]>(cacheKey);
  if (!auth?.currentUser) return cached || [];

  try {
    const colRef = collection(db, 'products');
    let qSnapshot;
    if (includeArchived) {
      qSnapshot = await getDocs(colRef);
    } else {
      const q = query(colRef, where('archived', '==', false));
      qSnapshot = await getDocs(q);
    }
    const products: Product[] = [];
    qSnapshot.forEach((docSnap) => {
      products.push(normalizeProduct(docSnap.id, docSnap.data()));
    });
    perfTrackRead(includeArchived ? 'products/all' : 'products/active', qSnapshot.size || 1);
    
    if (includeArchived) dbCache.productsArchived = products;
    else dbCache.products = products;

    localStore.set(cacheKey, products);
    
    return products;
  } catch (error: any) {
    console.warn('Error fetching products, falling back to local storage:', error);
    if (cached && cached.length > 0) {
      if (includeArchived) dbCache.productsArchived = cached;
      else dbCache.products = cached;
      return cached;
    }
    return [];
  }
}

export function subscribeToProducts(
  callback: (products: Product[]) => void,
  includeArchived: boolean = false
): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'products');
    const q = includeArchived ? colRef : query(colRef, where('archived', '==', false));
    const releaseListener = perfTrackListener(includeArchived ? 'products/all' : 'products/active');
    
    const unsubscribe = onSnapshot(q, (qSnapshot) => {
      const products: Product[] = [];
      qSnapshot.forEach((docSnap) => {
        products.push(normalizeProduct(docSnap.id, docSnap.data()));
      });
      perfTrackRead(includeArchived ? 'products/snapshotAll' : 'products/snapshotActive', qSnapshot.docChanges().length || 1);
      
      if (includeArchived) dbCache.productsArchived = products;
      else dbCache.products = products;

      const cacheKey = includeArchived ? 'products_archived' : 'products_active';
      localStore.set(cacheKey, products);
      
      callback(products);
    }, (error) => {
      console.warn('subscribeToProducts listener notice:', error);
      getProducts(includeArchived).then(callback).catch(() => {});
    });
    
    return () => {
      releaseListener();
      unsubscribe();
    };
  } catch (err) {
    console.warn('Failed to initialize subscribeToProducts:', err);
    getProducts(includeArchived).then(callback).catch(() => {});
    return () => {};
  }
}

export async function syncProductStockStatuses(): Promise<void> {
  dbCache.products = null; dbCache.productsArchived = null;
  try {
    const colRef = collection(db, 'products');
    const qSnapshot = await getDocs(colRef);
    qSnapshot.forEach((docSnap) => {
      const data = docSnap.data();
      const totalStock = data.variants?.reduce((sum: number, v: any) => sum + (v.stock || 0), 0) ?? 0;
      const reservedQty = Math.max(
        Number(data.reservedQty) || 0,
        data.variants?.reduce((sum: number, v: any) => sum + (v.reservedQty || 0), 0) ?? 0
      );
      const expectedStatus = Math.max(0, totalStock - reservedQty) <= 0 ? 'out_of_stock' : 'in_stock';
      if (data.stockStatus !== expectedStatus) {
        updateDoc(docSnap.ref, { stockStatus: expectedStatus }).catch(err => console.error('Failed sync product stockStatus:', err));
      }
    });
  } catch (err) {
    console.error('Error in syncProductStockStatuses:', err);
  }
}

function prepareVariantsForWrite(
  variants: Variant[],
  productSellingPrice?: number,
  productCostPrice?: number
): Variant[] {
  if (!Array.isArray(variants) || variants.length === 0) {
    throw new Error('At least 1 active variant is required.');
  }
  if (variants.length > MAX_VARIANTS_PER_PRODUCT) {
    throw new Error(`A product can have at most ${MAX_VARIANTS_PER_PRODUCT} variants.`);
  }
  const activeVariants = variants.filter((v) => !v.inactive);
  if (activeVariants.length === 0) {
    throw new Error('At least 1 active variant is required.');
  }

  const seenKeys = new Set<string>();
  return variants.map((v, idx) => {
    const color = normalizeAttributeName(v.color) || 'Default';
    const model = normalizeAttributeName(v.model) || 'Standard';
    const variantNote = normalizeAttributeName(v.variantNote);
    if (!v.inactive) {
      const key = buildVariantUniquenessKey({ color, model, variantNote });
      if (seenKeys.has(key)) {
        throw new Error(
          `Duplicate variant combination: "${color} / ${model}${variantNote ? ` (${variantNote})` : ''}".`
        );
      }
      seenKeys.add(key);
    }

    const inherits = v.sameAsProductPrice !== false;
    const sellPrice = inherits && productSellingPrice !== undefined
      ? Math.max(0, Number(productSellingPrice) || 0)
      : resolveVariantSellingPrice(productSellingPrice ?? 0, v);
    const costPrice = inherits && productCostPrice !== undefined
      ? Math.max(0, Number(productCostPrice) || 0)
      : resolveVariantCostPrice(productCostPrice ?? 0, v);

    if (sellPrice < 0 || costPrice < 0) {
      throw new Error('Variant prices cannot be negative.');
    }

    const cleaned: Variant = {
      id: v.id || `v-${idx + 1}`,
      color,
      model,
      stock: Math.max(0, Number(v.stock) || 0),
      sameAsProductPrice: inherits,
      sellingPrice: sellPrice,
      costPrice,
    };
    if (variantNote) cleaned.variantNote = variantNote;
    if (v.variantSku && v.variantSku.trim()) cleaned.variantSku = v.variantSku.trim().toUpperCase();
    if (v.reorderThreshold !== undefined && v.reorderThreshold !== null && Number.isFinite(Number(v.reorderThreshold))) {
      cleaned.reorderThreshold = Math.max(0, Number(v.reorderThreshold));
    }
    if (v.inactive) cleaned.inactive = true;
    if (v.reservedQty && Number(v.reservedQty) > 0) cleaned.reservedQty = Math.max(0, Number(v.reservedQty));
    if (Array.isArray(v.reservedForPreOrders) && v.reservedForPreOrders.length > 0) {
      cleaned.reservedForPreOrders = v.reservedForPreOrders;
    }
    if (v.barcodeValue) cleaned.barcodeValue = v.barcodeValue;
    return cleaned;
  });
}

export async function checkProductVariantHasHistory(
  productId: string,
  variantId: string,
  variant?: Partial<Variant>
): Promise<{ hasHistory: boolean; reason?: string }> {
  if ((Number(variant?.stock) || 0) > 0) {
    return { hasHistory: true, reason: 'Variant currently has stock on hand.' };
  }
  if ((Number(variant?.reservedQty) || 0) > 0) {
    return { hasHistory: true, reason: 'Variant has units reserved for Pre-Orders.' };
  }

  try {
    const cachedOrders = dbCache.orders || localStore.get<Order[]>('orders_list') || [];
    const matchInCachedOrder = cachedOrders.some((o) =>
      (o.items || []).some((it) => it.productId === productId && it.variantId === variantId)
    );
    if (matchInCachedOrder) {
      return { hasHistory: true, reason: 'Variant is referenced in past orders.' };
    }

    const logs = await getStockLogs(productId);
    const labelNeedle = variant?.color && variant?.model
      ? `(${variant.color} - ${variant.model})`.toLowerCase()
      : '';
    const matchLog = logs.some(
      (l) =>
        l.variantId === variantId ||
        (labelNeedle && (l.productName || '').toLowerCase().includes(labelNeedle))
    );
    if (matchLog) {
      return { hasHistory: true, reason: 'Variant has recorded stock ledger history.' };
    }

    if (cachedOrders.length === 0 && auth?.currentUser) {
      const ordSnap = await getDocs(query(collection(db, 'orders'), limit(200)));
      let foundInOrder = false;
      ordSnap.forEach((d) => {
        const data = d.data() as any;
        if (
          Array.isArray(data?.items) &&
          data.items.some((it: any) => it.productId === productId && it.variantId === variantId)
        ) {
          foundInOrder = true;
        }
      });
      if (foundInOrder) {
        return { hasHistory: true, reason: 'Variant is referenced in past orders.' };
      }
    }
  } catch (err) {
    console.warn('checkProductVariantHasHistory notice:', err);
  }

  return { hasHistory: false };
}

export async function addProduct(product: Omit<Product, 'id'>, userId: string, userName: string): Promise<string> {
  dbCache.products = null; dbCache.productsArchived = null;
  try {
    const colRef = collection(db, 'products');
    const preparedVariants = prepareVariantsForWrite(
      product.variants,
      product.sellingPrice,
      product.costPrice
    );
    const activeVariants = preparedVariants.filter((v) => !v.inactive);
    const totalQty = activeVariants.reduce((acc, v) => acc + (v.stock || 0), 0);
    const reservedQty = Math.max(
      Number(product.reservedQty) || 0,
      activeVariants.reduce((acc, v) => acc + (v.reservedQty || 0), 0)
    );
    const stockStatus = Math.max(0, totalQty - reservedQty) <= 0 ? 'out_of_stock' : 'in_stock';
    const normalizedImages = normalizeProductImages(product);
    const nowTs = Date.now();
    const submittedBy = product.submittedBy || {
      uid: product.createdById || userId || '',
      name: product.createdBy || userName || 'Unknown',
    };
    const sanitizedProduct = sanitizeData({
      ...product,
      variants: preparedVariants,
      images: normalizedImages,
      imageUrls: normalizedImages,
      createdById: product.createdById || userId || submittedBy.uid || '',
      createdBy: product.createdBy || userName || submittedBy.name || 'Unknown',
      submittedBy,
      submittedAt: product.submittedAt || nowTs,
      totalStock: totalQty,
      reservedQty,
      stockStatus,
      createdAt: product.createdAt || nowTs
    });
    const docRef = await addDoc(colRef, sanitizedProduct);
    perfTrackWrite('products/addProduct', 1);

    // Create an initial stock log / opening stock entry if opening stock > 0
    if (totalQty > 0) {
      await addStockLog({
        productId: docRef.id,
        productName: product.name,
        type: 'in',
        qty: totalQty,
        reason: 'Opening Stock',
        userId,
        userName,
        beforeQty: 0,
        afterQty: totalQty,
        refNo: 'OPEN-STOCK'
      });
    }

    // Auto Push Product-Only to Sky Reseller App if Enabled
    const newProductObj = { id: docRef.id, ...sanitizedProduct } as Product;
    pushProductToReseller(newProductObj, 'add').catch(e => console.warn('Auto reseller sync failed:', e));

    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'products');
  }
}

export async function updateProduct(id: string, updatedFields: Partial<Product>): Promise<void> {
  dbCache.products = null; dbCache.productsArchived = null;
  try {
    const payload = { ...updatedFields };
    if (payload.images !== undefined || payload.imageUrls !== undefined) {
      const normalizedImages = normalizeProductImages(payload);
      payload.images = normalizedImages;
      payload.imageUrls = normalizedImages;
    }
    if (payload.variants) {
      payload.variants = prepareVariantsForWrite(
        payload.variants,
        payload.sellingPrice,
        payload.costPrice
      );
      if (!payload.stockStatus) {
        const activeVariants = payload.variants.filter((v) => !v.inactive);
        const totalQty = activeVariants.reduce((acc, v) => acc + (v.stock || 0), 0);
        const reservedQty = Math.max(
          Number(payload.reservedQty) || 0,
          activeVariants.reduce((acc, v) => acc + (v.reservedQty || 0), 0)
        );
        payload.totalStock = totalQty;
        payload.reservedQty = reservedQty;
        payload.stockStatus = Math.max(0, totalQty - reservedQty) <= 0 ? 'out_of_stock' : 'in_stock';
      }
    }
    const docRef = doc(db, 'products', id);
    const sanitizedData = sanitizeData(payload);
    await updateDoc(docRef, sanitizedData);
    perfTrackWrite('products/updateProduct', 1);

    // Auto Push Product-Only update to Sky Reseller App if Enabled
    const updatedObj = { id, ...payload } as Product;
    pushProductToReseller(updatedObj, 'update').catch(e => console.warn('Auto reseller sync failed:', e));
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'products/' + id);
  }
}

export async function archiveProduct(id: string): Promise<void> {
  dbCache.products = null; dbCache.productsArchived = null;
  const docRef = doc(db, 'products', id);
  try {
    await updateDoc(docRef, { archived: true });
    perfTrackWrite('products/archiveProduct', 1);
  } catch (error) {
    console.error(`[db.ts] archiveProduct failed for id: ${id}:`, error);
    throw error;
  }
}

export async function deleteProduct(id: string): Promise<void> {
  dbCache.products = null; dbCache.productsArchived = null;
  const docRef = doc(db, 'products', id);
  try {
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'products/' + id);
  }
}

export function getUniqueBarcodeValue(prefix: string, products: Product[], generatedInSession?: Set<string>): string {
  const usedCodes = new Set<string>();
  products.forEach(p => {
    if (p.barcodeValue) usedCodes.add(p.barcodeValue.toUpperCase());
    p.variants?.forEach(v => {
      if (v.barcodeValue) usedCodes.add(v.barcodeValue.toUpperCase());
    });
  });
  if (generatedInSession) {
    generatedInSession.forEach(code => usedCodes.add(code.toUpperCase()));
  }

  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code = '';
  const safePrefix = (prefix || 'PRD').substring(0, 4).toUpperCase();
  do {
    let suffix = '';
    for (let i = 0; i < 4; i++) {
      suffix += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    code = `${safePrefix}-${suffix}`;
  } while (usedCodes.has(code));

  return code;
}

export async function migrateProductBarcodes(): Promise<{ updated: number, total: number }> {
  try {
    const products = await getProducts(true);
    const generatedInSession = new Set<string>();
    
    const needsMigration = (val: string | undefined, originalSku?: string): boolean => {
      if (!val) return true;
      if (originalSku && val === originalSku) return true;
      if (val.includes('-') && val.length > 10) return true;
      if (!val.includes('-')) return true;
      return false;
    };

    let updatedCount = 0;
    for (const p of products) {
      let productChanged = false;
      let newProductBarcode = p.barcodeValue;

      if (needsMigration(p.barcodeValue, p.sku)) {
        newProductBarcode = getUniqueBarcodeValue(p.subBrand || 'PRD', products, generatedInSession);
        generatedInSession.add(newProductBarcode);
        productChanged = true;
      }

      const updatedVariants = p.variants.map(v => {
        const cleanColor = v.color.trim();
        const cleanModel = v.model.trim();
        const vColorCode = cleanColor.toUpperCase().replace(/[^A-Z0-9]/g, '-').replace(/-+/g, '-');
        const vModelCode = cleanModel.toUpperCase().replace(/[^A-Z0-9]/g, '-').replace(/-+/g, '-');
        const oldLongBarcodeValue = `${p.sku}-${vColorCode}-${vModelCode}`;

        if (needsMigration(v.barcodeValue, oldLongBarcodeValue) || needsMigration(v.barcodeValue, p.sku)) {
          const newVariantBarcode = getUniqueBarcodeValue(p.subBrand || 'PRD', products, generatedInSession);
          generatedInSession.add(newVariantBarcode);
          productChanged = true;
          return {
            ...v,
            barcodeValue: newVariantBarcode
          };
        }
        return v;
      });

      if (productChanged) {
        await updateProduct(p.id, {
          barcodeValue: newProductBarcode,
          variants: updatedVariants
        });
        updatedCount++;
      }
    }

    return { updated: updatedCount, total: products.length };
  } catch (error) {
    console.error('migrateProductBarcodes: Migration failed:', error);
    return { updated: 0, total: 0 };
  }
}

// ==========================================
// STOCK LOG OPERATIONS
// ==========================================

export async function getStockLogs(productId?: string): Promise<StockLog[]> {
  try {
    const colRef = collection(db, 'stockLogs');
    let q;
    if (productId) {
      q = query(colRef, where('productId', '==', productId), orderBy('timestamp', 'desc'), limit(150));
    } else {
      q = query(colRef, orderBy('timestamp', 'desc'), limit(150));
    }
    const querySnapshot = await getDocs(q);
    const logs: StockLog[] = [];
    querySnapshot.forEach((doc) => {
      logs.push({ id: doc.id, ...(doc.data() as any) } as StockLog);
    });
    return logs;
  } catch (error) {
    console.error('Error fetching stock logs:', error);
    // Fallback: If index is not yet built, query limited and sort in memory
    try {
      const colRef = collection(db, 'stockLogs');
      const qFallback = query(colRef, limit(150));
      const querySnapshot = await getDocs(qFallback);
      const logs: StockLog[] = [];
      querySnapshot.forEach((doc) => {
        logs.push({ id: doc.id, ...(doc.data() as any) } as StockLog);
      });
      // Filter & sort
      const filtered = productId ? logs.filter(l => l.productId === productId) : logs;
      return filtered.sort((a, b) => b.timestamp - a.timestamp);
    } catch (innerError) {
      console.error('Fallback fetching logs failed:', innerError);
      return [];
    }
  }
}

/**
 * Adds a stock log and updates the corresponding product's variants stock counts in Firestore.
 */
export async function addStockLog(log: Omit<StockLog, 'id' | 'timestamp'>): Promise<void> {
  try {
    const logColRef = collection(db, 'stockLogs');
    const sanitizedData = sanitizeData({
      ...log,
      timestamp: Date.now()
    });
    await addDoc(logColRef, sanitizedData);
  } catch (error) {
    console.error('Error logging stock transaction:', error);
    handleFirestoreError(error, OperationType.CREATE, 'stockLogs');
  }
}

// ==========================================
// SEEDING HELPER (Runs if collections are empty)
// ==========================================

export async function seedInitialDataIfEmpty(): Promise<void> {
  try {
    const rolePermsRef = doc(db, 'settings', 'rolePermissions');
    const rolePermsSnap = await getDoc(rolePermsRef);
    const defaultPreOrderPerms = {
      admin: {
        preOrderView: true,
        preOrderCreate: true,
        preOrderEdit: true,
        preOrderUpdateStatus: true,
        preOrderCollectPayment: true,
        preOrderVerifyPayment: true,
        preOrderRefund: true,
        preOrderReceiveStock: true,
        preOrderConvertSale: true,
        preOrderManageTracking: true,
        preOrderSupplier: true,
        preOrderReports: true,
        preOrderViewProfit: true
      },
      manager: {
        preOrderView: true,
        preOrderCreate: true,
        preOrderEdit: true,
        preOrderUpdateStatus: true,
        preOrderCollectPayment: true,
        preOrderVerifyPayment: true,
        preOrderRefund: false,
        preOrderReceiveStock: true,
        preOrderConvertSale: true,
        preOrderManageTracking: true,
        preOrderSupplier: true,
        preOrderReports: true,
        preOrderViewProfit: false
      },
      staff: {
        preOrderView: true,
        preOrderCreate: true,
        preOrderEdit: false,
        preOrderUpdateStatus: true,
        preOrderCollectPayment: true,
        preOrderVerifyPayment: false,
        preOrderRefund: false,
        preOrderReceiveStock: true,
        preOrderConvertSale: false,
        preOrderManageTracking: false,
        preOrderSupplier: false,
        preOrderReports: false,
        preOrderViewProfit: false
      }
    };

    if (!rolePermsSnap.exists()) {
      await setDoc(rolePermsRef, {
        admin: {
          addProduct: true,
          editProduct: true,
          deleteProduct: true,
          manageCategories: true,
          stockIn: true,
          stockOut: true,
          stockAdjustment: true,
          manageOrders: true,
          voidInvoice: false,
          ...defaultPreOrderPerms.admin
        },
        manager: {
          addProduct: true,
          editProduct: true,
          deleteProduct: false,
          manageCategories: true,
          stockIn: true,
          stockOut: true,
          stockAdjustment: true,
          manageOrders: true,
          voidInvoice: false,
          ...defaultPreOrderPerms.manager
        },
        staff: {
          addProduct: false,
          editProduct: false,
          deleteProduct: false,
          manageCategories: false,
          stockIn: true,
          stockOut: true,
          stockAdjustment: false,
          manageOrders: false,
          voidInvoice: false,
          ...defaultPreOrderPerms.staff
        }
      });
    } else {
      const existing = rolePermsSnap.data() || {};
      const patch: Record<string, any> = {};
      for (const roleKey of ['admin', 'manager', 'staff'] as const) {
        const currentRoleMap = existing[roleKey] || {};
        const roleDefaults = defaultPreOrderPerms[roleKey];
        const missingKeys: Record<string, boolean> = {};
        for (const [k, v] of Object.entries(roleDefaults)) {
          if (typeof currentRoleMap[k] !== 'boolean') {
            missingKeys[k] = v;
          }
        }
        if (Object.keys(missingKeys).length > 0 || !existing[roleKey]) {
          patch[roleKey] = { ...roleDefaults, ...currentRoleMap };
        }
      }
      if (Object.keys(patch).length > 0) {
        await setDoc(rolePermsRef, patch, { merge: true });
      }
    }

    const categories = await getCategories();
    if (categories.length === 0) {
      const defaults = [
        {
          main: "Audio",
          subs: [
            { sub: "Earbuds", children: ["TWS", "Wired", "Gaming Earbuds"] },
            { sub: "Headphones", children: ["Over-Ear", "On-Ear", "Wireless ANC"] },
            { sub: "Speakers", children: ["Bluetooth", "Soundbars", "Smart Speakers"] }
          ]
        },
        {
          main: "Power & Charging",
          subs: [
            { sub: "GaN Chargers", children: ["65W USB-C", "100W Dual-Port", "Desktop Chargers"] },
            { sub: "Cables", children: ["Type-C to Type-C", "Lightning MFi", "Multi-Cables 3-in-1"] },
            { sub: "Power Banks", children: ["20000mAh Power Delivery", "Wireless MagSafe", "Pocket Chargers"] }
          ]
        },
        {
          main: "Mobile Accessories",
          subs: [
            { sub: "Protective Cases", children: ["Silicon Back Cover", "Premium Rugged Armor", "Leather Wallet Case"] },
            { sub: "Screen Protectors", children: ["Tempered Glass 9D", "Matte Gaming Film", "Privacy Protectors"] },
            { sub: "Mounts & Stands", children: ["Car MagSafe Mount", "Desktop Stand", "Ring Holders"] }
          ]
        }
      ];

      for (const item of defaults) {
        const mainCat = await addCategory(item.main, "main", null);
        for (const subItem of item.subs) {
          const subCat = await addCategory(subItem.sub, "sub", mainCat.id);
          for (const childName of subItem.children) {
            await addCategory(childName, "child", subCat.id);
          }
        }
      }
    }

    const brands = await getBrands();
    if (brands.length === 0) {
      const defaults = ['Apple', 'Samsung', 'Xiaomi', 'Anker', 'Baseus', 'Joyroom', 'Hoco', 'Ugreen', 'Realme', 'OnePlus'];
      for (const brand of defaults) {
        await addBrand(brand);
      }
    }
  } catch (e) {
    console.error('Seeding default collections error:', e);
  }
}

export async function clearSampleData(): Promise<void> {
  const collections = ['categories', 'brands', 'products', 'stockLogs', 'expenses', 'incomes'];
  for (const colName of collections) {
    try {
      const colRef = collection(db, colName);
      const snapshot = await getDocs(colRef);
      let batch = writeBatch(db);
      let count = 0;
      for (const docSnap of snapshot.docs) {
        batch.delete(doc(db, colName, docSnap.id));
        count++;
        if (count === 400) {
          await batch.commit();
          batch = writeBatch(db);
          count = 0;
        }
      }
      if (count > 0) {
        await batch.commit();
      }
    } catch (e) {
      console.error(`Error clearing ${colName}:`, e);
      throw e;
    }
  }
  dbCache.clearAll();
  localStore.remove('products');
  localStore.remove('categories');
  localStore.remove('brands');
  localStore.remove('expenses');
  localStore.remove('incomes');
}

export async function clearAllExpenses(): Promise<void> {
  dbCache.expenses = null;
  localStore.remove('expenses');
  try {
    const colRef = collection(db, 'expenses');
    const snapshot = await getDocs(colRef);
    let batch = writeBatch(db);
    let count = 0;
    for (const docSnap of snapshot.docs) {
      batch.delete(doc(db, 'expenses', docSnap.id));
      count++;
      if (count === 400) {
        await batch.commit();
        batch = writeBatch(db);
        count = 0;
      }
    }
    if (count > 0) {
      await batch.commit();
    }
  } catch (e) {
    console.warn('clearAllExpenses remote error:', e);
  }
}

export async function clearAllIncomes(): Promise<void> {
  dbCache.incomes = null;
  localStore.remove('incomes');
  try {
    const colRef = collection(db, 'incomes');
    const snapshot = await getDocs(colRef);
    let batch = writeBatch(db);
    let count = 0;
    for (const docSnap of snapshot.docs) {
      batch.delete(doc(db, 'incomes', docSnap.id));
      count++;
      if (count === 400) {
        await batch.commit();
        batch = writeBatch(db);
        count = 0;
      }
    }
    if (count > 0) {
      await batch.commit();
    }
  } catch (e) {
    console.warn('clearAllIncomes remote error:', e);
  }
}

export async function clearDemoFinancials(): Promise<{ deletedExpenses: number; deletedIncomes: number }> {
  dbCache.expenses = null;
  dbCache.incomes = null;
  
  const demoExpenseRefs = new Set([
    'BANK-LC-88412', 'BK-TRX-19482', 'UPAY-TX-77319', 'SALARY-2026-AUG', 
    'RENT-REC-08', 'NG-TRX-55102', 'RK-TRX-33190', 'GZ-INV-2026-99', 
    'CB-9942', 'ADS-AUG-01', 'PAYROLL-08', 'RENT-AUG-2026', 'ST-INV-4410', 'CARGO-7721'
  ]);
  const demoExpenseSuppliers = new Set([
    'Guangzhou Baseus Direct Co', 'Chawkbazar Poly & Bubble Store', 'Meta Ads BD Agency',
    'Store Staff & Dispatch Team', 'Motijheel Commercial Complex', 'Steadfast Courier Line',
    'Airport Cargo Pickup Transport'
  ]);

  const demoIncomeRefs = new Set([
    'COD-SETTLE-8831', 'BK-TRX-948123', 'NG-REB-20419', 'BANK-TRF-55201'
  ]);
  const demoIncomeCustomers = new Set([
    'Steadfast Courier COD Settlement', 'Ahmed Tanvir', 'Supplier Partial Rebate', 'Dhaka Recyclers Ltd'
  ]);

  const isDemoExpense = (data: Partial<Expense>) => {
    if (!data) return false;
    const ref = (data.reference || '').trim();
    const inv = (data.invoiceNo || '').trim();
    const sup = (data.supplierName || '').trim();
    const notes = (data.notes || '').toLowerCase();
    return (
      (ref && demoExpenseRefs.has(ref)) ||
      (inv && demoExpenseRefs.has(inv)) ||
      (sup && demoExpenseSuppliers.has(sup)) ||
      notes.includes('sample') ||
      notes.includes('demo') ||
      sup.includes('guangzhou baseus') ||
      sup.includes('chawkbazar') ||
      sup.includes('meta ads bd') ||
      sup.includes('motijheel commercial')
    );
  };

  const isDemoIncome = (data: Partial<Income>) => {
    if (!data) return false;
    const ref = (data.reference || '').trim();
    const cust = (data.customerName || '').trim();
    const notes = (data.notes || '').toLowerCase();
    return (
      (ref && demoIncomeRefs.has(ref)) ||
      (cust && demoIncomeCustomers.has(cust)) ||
      notes.includes('sample') ||
      notes.includes('demo') ||
      cust.includes('dhaka recyclers') ||
      cust.includes('steadfast courier cod settlement') ||
      cust.includes('supplier partial rebate')
    );
  };

  let deletedExpenses = 0;
  let deletedIncomes = 0;

  // Clear demo expenses
  try {
    const expSnap = await getDocs(collection(db, 'expenses'));
    let batch = writeBatch(db);
    let count = 0;
    for (const docSnap of expSnap.docs) {
      const data = docSnap.data() as Expense;
      if (isDemoExpense(data)) {
        batch.delete(doc(db, 'expenses', docSnap.id));
        deletedExpenses++;
        count++;
        if (count === 400) {
          await batch.commit();
          batch = writeBatch(db);
          count = 0;
        }
      }
    }
    if (count > 0) {
      await batch.commit();
    }
  } catch (e) {
    console.warn('Error deleting remote demo expenses:', e);
  }

  // Clear demo incomes
  try {
    const incSnap = await getDocs(collection(db, 'incomes'));
    let batch = writeBatch(db);
    let count = 0;
    for (const docSnap of incSnap.docs) {
      const data = docSnap.data() as Income;
      if (isDemoIncome(data)) {
        batch.delete(doc(db, 'incomes', docSnap.id));
        deletedIncomes++;
        count++;
        if (count === 400) {
          await batch.commit();
          batch = writeBatch(db);
          count = 0;
        }
      }
    }
    if (count > 0) {
      await batch.commit();
    }
  } catch (e) {
    console.warn('Error deleting remote demo incomes:', e);
  }

  // Clean local caches
  const cachedExp = localStore.get<Expense[]>('expenses') || [];
  const filteredExp = cachedExp.filter(e => !isDemoExpense(e));
  localStore.set('expenses', filteredExp);

  const cachedInc = localStore.get<Income[]>('incomes') || [];
  const filteredInc = cachedInc.filter(i => !isDemoIncome(i));
  localStore.set('incomes', filteredInc);

  return { deletedExpenses, deletedIncomes };
}

// ==========================================
// ATTENDANCE LOGIC
// ==========================================

export async function checkInUser(userId: string, userName: string, role: string, subBrand: string): Promise<string> {
  const colRef = collection(db, 'attendance');
  const now = Date.now();
  const dateStr = new Date(now).toISOString().split('T')[0];

  // 1. Safety Check: Check if user already has an open session
  // We query for ALL open sessions for this user to be sure
  const qOpen = query(
    colRef, 
    where('userId', '==', userId), 
    where('checkOutTime', '==', null)
  );
  
  const openSnap = await getDocs(qOpen);
  
  // If multiple open sessions exist, we need to handle them
  if (!openSnap.empty) {
    console.warn('User already has open session(s), cleaning up and re-using latest.');
    
    // Sort in memory just in case
    const sessions = openSnap.docs.map(d => ({ id: d.id, ...d.data() as any }));
    sessions.sort((a, b) => b.checkInTime - a.checkInTime);
    
    const latestSessionId = sessions[0].id;
    const latestDate = sessions[0].date;

    // Close other "orphan" sessions if there are more than 1
    if (sessions.length > 1) {
      for (let i = 1; i < sessions.length; i++) {
        await updateDoc(doc(db, 'attendance', sessions[i].id), {
          checkOutTime: sessions[i].checkInTime + 60000, // +1 min dummy
          durationMinutes: 1,
          cleanupFlag: 'auto-closed-on-checkin'
        });
      }
    }
    
    // Ensure user profile is synced
    const userDocRef = doc(db, 'users', userId);
    await updateDoc(userDocRef, {
      currentSessionStatus: 'checked_in',
      currentSessionId: latestSessionId,
      currentSessionDate: latestDate
    });
    
    return latestSessionId;
  }

  const docRef = await addDoc(colRef, {
    userId,
    userName,
    role,
    subBrand,
    checkInTime: now,
    checkOutTime: null,
    date: dateStr,
    durationMinutes: null
  });

  const userDocRef = doc(db, 'users', userId);
  await updateDoc(userDocRef, {
    currentSessionStatus: 'checked_in',
    currentSessionId: docRef.id,
    currentSessionDate: dateStr
  });

  return docRef.id;
}

export async function checkInOnBehalf(
  targetUserId: string,
  targetUser: UserProfile,
  adminUserId: string,
  adminName: string,
  customTime?: number
): Promise<string> {
  const colRef = collection(db, 'attendance');
  const checkInTime = customTime || Date.now();
  const dateStr = new Date(checkInTime).toISOString().split('T')[0];

  try {
    // 1. Check for existing open session
    const qOpen = query(
      colRef,
      where('userId', '==', targetUserId),
      where('checkOutTime', '==', null)
    );
    const openSnap = await getDocs(qOpen);
    if (!openSnap.empty) {
      throw new Error('User already has an open session. Please check out first.');
    }

    // 2. Create attendance record
    const subBrand =
      (targetUser.subBrandAccess || []).find((b) => !isLegacySatCode(b)) || 'GZ';
    const docRef = await addDoc(colRef, {
      userId: targetUserId,
      userName: targetUser.name,
      role: targetUser.role,
      subBrand,
      checkInTime,
      checkOutTime: null,
      date: dateStr,
      durationMinutes: null,
      isManualEntry: true,
      checkedInBy: adminName
    });

    // 3. Update user profile
    const userDocRef = doc(db, 'users', targetUserId);
    await updateDoc(userDocRef, {
      currentSessionStatus: 'checked_in',
      currentSessionId: docRef.id,
      currentSessionDate: dateStr
    });

    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `attendance/behalf_checkin/${targetUserId}`);
  }
}

export async function checkOutOnBehalf(
  targetUserId: string,
  targetUser: UserProfile,
  adminUserId: string,
  adminName: string,
  customTime?: number
): Promise<void> {
  const checkOutTime = customTime || Date.now();
  const colRef = collection(db, 'attendance');

  try {
    // 1. Try to find open session
    const qOpen = query(
      colRef,
      where('userId', '==', targetUserId),
      where('checkOutTime', '==', null)
    );
    const openSnap = await getDocs(qOpen);

    if (openSnap.empty) {
      // If no open session found, just reset the status to be safe
      const userDocRef = doc(db, 'users', targetUserId);
      await updateDoc(userDocRef, {
        currentSessionStatus: 'checked_out',
        currentSessionId: null,
        currentSessionDate: null
      });
      return;
    }

    // Close all open sessions (usually there's only 1)
    for (const d of openSnap.docs) {
      const checkInTime = d.data().checkInTime;
      const durationMinutes = Math.max(1, Math.round((checkOutTime - checkInTime) / (1000 * 60)));
      await updateDoc(doc(db, 'attendance', d.id), {
        checkOutTime,
        durationMinutes,
        isManualEntry: true,
        checkedOutBy: adminName
      });
    }

    // Reset user profile status
    const userDocRef = doc(db, 'users', targetUserId);
    await updateDoc(userDocRef, {
      currentSessionStatus: 'checked_out',
      currentSessionId: null,
      currentSessionDate: null
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `attendance/behalf_checkout/${targetUserId}`);
  }
}

export async function checkOutUser(userId: string, sessionId: string | null): Promise<void> {
  const now = Date.now();
  const colRef = collection(db, 'attendance');

  // If sessionId is provided, try to close it specifically first
  if (sessionId) {
    try {
      const docRef = doc(db, 'attendance', sessionId);
      const docSnap = await getDoc(docRef);
      if (docSnap.exists()) {
        const data = docSnap.data();
        const checkInTime = data.checkInTime;
        const durationMinutes = Math.round((now - checkInTime) / (1000 * 60));

        await updateDoc(docRef, {
          checkOutTime: now,
          durationMinutes
        });
      }
    } catch (e) {
      console.error('Failed to close specific session:', sessionId, e);
    }
  }

  // Safety: Find and close ANY other open sessions for this user
  const qOpen = query(
    colRef, 
    where('userId', '==', userId), 
    where('checkOutTime', '==', null)
  );
  const openSnap = await getDocs(qOpen);
  
  if (!openSnap.empty) {
    for (const d of openSnap.docs) {
      const checkInTime = d.data().checkInTime;
      const durationMinutes = Math.round((now - checkInTime) / (1000 * 60));
      await updateDoc(doc(db, 'attendance', d.id), {
        checkOutTime: now,
        durationMinutes: durationMinutes > 0 ? durationMinutes : 1
      });
    }
  }

  // Always reset user profile status
  const userDocRef = doc(db, 'users', userId);
  await updateDoc(userDocRef, {
    currentSessionStatus: 'checked_out',
    currentSessionId: null,
    currentSessionDate: null
  });
}

export async function getTodayAttendance(userId: string): Promise<any[]> {
  const colRef = collection(db, 'attendance');
  const dateStr = new Date().toISOString().split('T')[0];
  const q = query(colRef, where('userId', '==', userId), where('date', '==', dateStr), orderBy('checkInTime', 'desc'));
  
  const querySnapshot = await getDocs(q);
  const records: any[] = [];
  querySnapshot.forEach((doc) => {
    records.push({ id: doc.id, ...doc.data() });
  });
  return records;
}

export async function deleteAttendanceRecord(id: string): Promise<void> {
  const docRef = doc(db, 'attendance', id);
  const docSnap = await getDoc(docRef);
  
  if (docSnap.exists()) {
    const data = docSnap.data();
    const userId = data.userId;
    
    // Delete the record
    await deleteDoc(docRef);
    
    // If this was the user's active session, reset their profile status
    const userDocRef = doc(db, 'users', userId);
    const userSnap = await getDoc(userDocRef);
    if (userSnap.exists()) {
      const userData = userSnap.data();
      if (userData.currentSessionId === id) {
        await updateDoc(userDocRef, {
          currentSessionStatus: 'checked_out',
          currentSessionId: null,
          currentSessionDate: null
        });
      }
    }
  }
}

/**
 * One-time cleanup for duplicate open sessions.
 * Closes sessions that were left open when a newer one was started.
 */
export async function cleanupDuplicateSessions(): Promise<number> {
  const colRef = collection(db, 'attendance');
  // Simple query to avoid composite index errors
  const q = query(colRef, where('checkOutTime', '==', null));
  const snap = await getDocs(q);
  
  const userOpenSessions: Record<string, any[]> = {};
  snap.docs.forEach(doc => {
    const data = doc.data();
    if (!userOpenSessions[data.userId]) userOpenSessions[data.userId] = [];
    userOpenSessions[data.userId].push({ id: doc.id, ...data });
  });

  let closedCount = 0;
  for (const userId in userOpenSessions) {
    const sessions = userOpenSessions[userId];
    if (sessions.length > 1) {
      // Sort in memory by checkInTime
      sessions.sort((a, b) => a.checkInTime - b.checkInTime);
      
      const userDoc = await getDoc(doc(db, 'users', userId));
      const activeId = userDoc.exists() ? userDoc.data().currentSessionId : null;
      
      for (const session of sessions) {
        // Close sessions that are NOT the one currently active in the user profile
        // OR if none is active, close everything except the very latest one
        if (session.id !== activeId) {
          const checkOutTime = session.checkInTime + (5 * 60 * 1000); // Default 5 mins
          await updateDoc(doc(db, 'attendance', session.id), {
            checkOutTime,
            durationMinutes: 5,
            cleanupFlag: 'auto-closed-duplicate'
          });
          closedCount++;
        }
      }
    }
  }
  
  return closedCount;
}

export async function getAllAttendanceRecords(dateFilter?: string, userIdFilter?: string): Promise<any[]> {
  if (!auth?.currentUser) return [];
  const colRef = collection(db, 'attendance');
  let q = query(colRef, orderBy('checkInTime', 'desc'));
  
  // Note: we might need composite indexes if filtering by both date and userId
  if (dateFilter && !userIdFilter) {
    q = query(colRef, where('date', '==', dateFilter), orderBy('checkInTime', 'desc'));
  } else if (!dateFilter && userIdFilter) {
    q = query(colRef, where('userId', '==', userIdFilter), orderBy('checkInTime', 'desc'));
  } else if (dateFilter && userIdFilter) {
    q = query(colRef, where('date', '==', dateFilter), where('userId', '==', userIdFilter), orderBy('checkInTime', 'desc'));
  }
  
  try {
    const querySnapshot = await getDocs(q);
    const records: any[] = [];
    querySnapshot.forEach((doc) => {
      records.push({ id: doc.id, ...doc.data() });
    });
    return records;
  } catch (error) {
    console.error('Error fetching attendance logs, falling back to client-side filtering:', error);
    // Fallback if composite index is missing
    const fallbackQuery = query(colRef, orderBy('checkInTime', 'desc'));
    const querySnapshot = await getDocs(fallbackQuery);
    let records: any[] = [];
    querySnapshot.forEach((doc) => {
      records.push({ id: doc.id, ...doc.data() });
    });
    if (dateFilter) records = records.filter(r => r.date === dateFilter);
    if (userIdFilter) records = records.filter(r => r.userId === userIdFilter);
    return records;
  }
}

export async function cleanupOldAttendanceRecords(retentionDays: number = 30): Promise<{ deletedCount: number }> {
  const cutoffTimestamp = Date.now() - (retentionDays * 24 * 60 * 60 * 1000);
  let deletedCount = 0;

  try {
    const colRef = collection(db, 'attendance');
    const snapshot = await getDocs(colRef);
    let batch = writeBatch(db);
    let count = 0;

    for (const docSnap of snapshot.docs) {
      const data = docSnap.data();
      const checkInTime = data.checkInTime || 0;
      if (checkInTime < cutoffTimestamp) {
        batch.delete(docSnap.ref);
        deletedCount++;
        count++;
        if (count === 400) {
          await batch.commit();
          batch = writeBatch(db);
          count = 0;
        }
      }
    }

    if (count > 0) {
      await batch.commit();
    }
    return { deletedCount };
  } catch (err) {
    console.warn('cleanupOldAttendanceRecords error:', err);
    return { deletedCount: 0 };
  }
}

export interface ProductAttributes {
  colors: string[];
  sizes: string[];
}

export async function getProductAttributes(): Promise<ProductAttributes | null> {
  if (!auth?.currentUser) return null;
  try {
    const docRef = doc(db, 'settings', 'productAttributes');
    const docSnap = await getDoc(docRef);
    if (docSnap.exists()) {
      return docSnap.data() as ProductAttributes;
    }
    return null;
  } catch (error) {
    console.error('Error fetching product attributes:', error);
    return null;
  }
}

export async function saveProductAttributes(attributes: ProductAttributes): Promise<void> {
  const docRef = doc(db, 'settings', 'productAttributes');
  try {
    await setDoc(docRef, sanitizeData(attributes), { merge: true });
  } catch (error) {
    console.error('saveProductAttributes failed:', error);
  }
}

// ==========================================
// CUSTOMER & ORDER OPERATIONS
// ==========================================

export async function getNextCustomerId(txn?: any): Promise<string> {
  const counterRef = doc(db, 'settings', 'customerCounter');
  if (txn) {
    const snap = await txn.get(counterRef);
    let currentCount = 0;
    if (snap.exists()) {
      currentCount = snap.data().count || 0;
    }
    const nextCount = currentCount + 1;
    txn.set(counterRef, { count: nextCount }, { merge: true });
    return `CUS-${String(nextCount).padStart(4, '0')}`;
  } else {
    let nextNum = 1;
    await runTransaction(db, async (t) => {
      const snap = await t.get(counterRef);
      let currentCount = 0;
      if (snap.exists()) {
        currentCount = snap.data().count || 0;
      }
      nextNum = currentCount + 1;
      t.set(counterRef, { count: nextNum }, { merge: true });
    });
    return `CUS-${String(nextNum).padStart(4, '0')}`;
  }
}

export async function getCustomers(options?: { limitCount?: number; forceRefresh?: boolean }): Promise<Customer[]> {
  const limitCount = options?.limitCount;
  if (!options?.forceRefresh && dbCache.customers) {
    return limitCount ? dbCache.customers.slice(0, limitCount) : dbCache.customers;
  }
  const cached = localStore.get<Customer[]>('customers');
  if (!auth?.currentUser) {
    return limitCount && cached ? cached.slice(0, limitCount) : (cached || []);
  }
  try {
    const colRef = collection(db, 'customers');
    const q = limitCount
      ? query(colRef, orderBy('createdAt', 'desc'), limit(limitCount))
      : query(colRef, orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    perfTrackRead(`customers/getCustomers${limitCount ? `(${limitCount})` : ''}`, snapshot.size || 1);
    const list: Customer[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...docSnap.data() } as Customer);
    });
    if (!limitCount) {
      dbCache.customers = list;
      localStore.set('customers', list);
    }
    return list;
  } catch (error) {
    console.warn('Error fetching customers, returning local cache:', error);
    if (cached) {
      return limitCount ? cached.slice(0, limitCount) : cached;
    }
    return [];
  }
}

export async function addCustomer(customerData: Omit<Customer, 'id'>): Promise<string> {
  dbCache.customers = null;
  const colRef = collection(db, 'customers');
  let cid = customerData.customerId;
  if (!cid) {
    try {
      cid = await getNextCustomerId();
    } catch {
      cid = `CUS-${Math.floor(1000 + Math.random() * 9000)}`;
    }
  }
  const initialBrand = customerData.subBrand && !isLegacySatCode(customerData.subBrand)
    ? normalizeSubBrandCode(customerData.subBrand)
    : undefined;
  const brandIds = Array.from(
    new Set(
      [...(customerData.brandIds || []), ...(initialBrand ? [initialBrand] : [])]
        .map((b) => normalizeSubBrandCode(b))
        .filter((b) => b && !isLegacySatCode(b))
    )
  );
  const payload = {
    ...customerData,
    ...(initialBrand ? { subBrand: initialBrand } : {}),
    ...(brandIds.length > 0 ? { brandIds } : {}),
    customerId: cid,
    createdAt: customerData.createdAt || Date.now()
  };
  const sanitized = sanitizeData(payload);

  try {
    const docRef = await addDoc(colRef, sanitized);
    const currentCached = localStore.get<Customer[]>('customers') || [];
    localStore.set('customers', [{ id: docRef.id, ...sanitized } as Customer, ...currentCached]);
    return docRef.id;
  } catch (error) {
    console.warn('addCustomer remote write failed, saved locally:', error);
    const localId = `local_cust_${Date.now()}`;
    const currentCached = localStore.get<Customer[]>('customers') || [];
    localStore.set('customers', [{ id: localId, ...sanitized } as Customer, ...currentCached]);
    return localId;
  }
}

export async function migrateExistingCustomerIds(): Promise<{ totalMigrated: number; nextCounter: number }> {
  try {
    const colRef = collection(db, 'customers');
    const snapshot = await getDocs(colRef);
    const allCustomers = snapshot.docs.map(d => ({
      docId: d.id,
      data: d.data() as Customer
    }));

    // Find customers missing customerId
    const missing = allCustomers.filter(c => !c.data.customerId);

    // Get current counter
    const counterRef = doc(db, 'settings', 'customerCounter');
    const counterSnap = await getDoc(counterRef);
    let currentCount = counterSnap.exists() ? (counterSnap.data().count || 0) : 0;

    if (missing.length === 0) {
      return { totalMigrated: 0, nextCounter: currentCount };
    }

    // Sort missing by createdAt ascending (oldest first)
    missing.sort((a, b) => (a.data.createdAt || 0) - (b.data.createdAt || 0));

    const batch = writeBatch(db);
    let count = currentCount;

    for (const item of missing) {
      count++;
      const generatedId = `CUS-${String(count).padStart(4, '0')}`;
      const custRef = doc(db, 'customers', item.docId);
      batch.update(custRef, { customerId: generatedId });
    }

    batch.set(counterRef, { count }, { merge: true });
    await batch.commit();

    return { totalMigrated: missing.length, nextCounter: count };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'customers/migrateCustomerIds');
  }
}

export function subscribeToCustomers(callback: (customers: Customer[]) => void, limitCount?: number): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'customers');
    const q = limitCount
      ? query(colRef, orderBy('createdAt', 'desc'), limit(limitCount))
      : query(colRef, orderBy('createdAt', 'desc'));
    const releaseListener = perfTrackListener('customers/subscribe');
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const list: Customer[] = [];
      snapshot.forEach(docSnap => {
        list.push({ id: docSnap.id, ...docSnap.data() } as Customer);
      });
      perfTrackRead('customers/snapshot', snapshot.docChanges().length || 1);
      if (!limitCount) {
        dbCache.customers = list;
        localStore.set('customers', list);
      }
      callback(list);
    }, (error) => {
      console.warn('subscribeToCustomers listener notice:', error);
      getCustomers({ limitCount }).then(callback).catch(() => {});
    });
    return () => {
      releaseListener();
      unsubscribe();
    };
  } catch (err) {
    console.warn('Failed to attach subscribeToCustomers:', err);
    getCustomers({ limitCount }).then(callback).catch(() => {});
    return () => {};
  }
}

export async function deleteCustomer(id: string): Promise<void> {
  dbCache.customers = null;
  try {
    const docRef = doc(db, 'customers', id);
    await deleteDoc(docRef);
    const cached = localStore.get<Customer[]>('customers') || [];
    localStore.set('customers', cached.filter(c => c.id !== id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'customers/' + id);
  }
}

export async function cleanupOldCustomers(retentionDays: number = 30): Promise<{ deletedCount: number }> {
  dbCache.customers = null;
  const cutoffTimestamp = Date.now() - (retentionDays * 24 * 60 * 60 * 1000);
  let deletedCount = 0;

  try {
    const colRef = collection(db, 'customers');
    const snapshot = await getDocs(colRef);
    let batch = writeBatch(db);
    let count = 0;

    for (const docSnap of snapshot.docs) {
      const data = docSnap.data() as Customer;
      const createdAt = data.createdAt || 0;
      if (createdAt < cutoffTimestamp) {
        batch.delete(docSnap.ref);
        deletedCount++;
        count++;
        if (count === 400) {
          await batch.commit();
          batch = writeBatch(db);
          count = 0;
        }
      }
    }

    if (count > 0) {
      await batch.commit();
    }

    const cached = localStore.get<Customer[]>('customers') || [];
    localStore.set('customers', cached.filter(c => (c.createdAt || 0) >= cutoffTimestamp));
    return { deletedCount };
  } catch (err) {
    console.warn('cleanupOldCustomers error:', err);
    const cached = localStore.get<Customer[]>('customers') || [];
    const remaining = cached.filter(c => (c.createdAt || 0) >= cutoffTimestamp);
    deletedCount = cached.length - remaining.length;
    localStore.set('customers', remaining);
    return { deletedCount };
  }
}

export async function updateCustomer(id: string, customerData: Partial<Customer>): Promise<void> {
  dbCache.customers = null;
  try {
    const docRef = doc(db, 'customers', id);
    const sanitized = sanitizeData(customerData);
    await updateDoc(docRef, sanitized);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'customers/' + id);
  }
}

export async function getOrders(options?: { limitCount?: number; forceRefresh?: boolean }): Promise<Order[]> {
  const limitCount = options?.limitCount;
  if (!options?.forceRefresh && dbCache.orders) {
    return limitCount ? dbCache.orders.slice(0, limitCount) : dbCache.orders;
  }
  const cached = localStore.get<Order[]>('orders');
  if (!auth?.currentUser) {
    return limitCount && cached ? cached.slice(0, limitCount) : (cached || []);
  }
  try {
    const colRef = collection(db, 'orders');
    const q = limitCount
      ? query(colRef, orderBy('createdAt', 'desc'), limit(limitCount))
      : query(colRef, orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    perfTrackRead(`orders/getOrders${limitCount ? `(${limitCount})` : ''}`, snapshot.size || 1);
    const list: Order[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...docSnap.data() } as Order);
    });
    if (!limitCount) {
      dbCache.orders = list;
      localStore.set('orders', list);
    }
    return list;
  } catch (error) {
    console.warn('Error fetching orders, returning cached:', error);
    if (cached) {
      return limitCount ? cached.slice(0, limitCount) : cached;
    }
    return [];
  }
}

export async function getOrdersByCustomer(customerId: string, limitCount: number = 50): Promise<Order[]> {
  if (!customerId) return [];
  if (dbCache.orders) {
    return dbCache.orders.filter((o) => o.customerId === customerId).slice(0, limitCount);
  }
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'orders');
    const q = query(colRef, where('customerId', '==', customerId), limit(limitCount));
    const snapshot = await getDocs(q);
    perfTrackRead('orders/byCustomer', snapshot.size || 1);
    const list: Order[] = snapshot.docs.map((d) => ({ id: d.id, ...d.data() } as Order));
    return list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  } catch {
    return [];
  }
}

export async function getDueOrders(limitCount: number = 250): Promise<Order[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'orders');
    const q = query(colRef, where('amountDue', '>', 0), limit(limitCount));
    const snapshot = await getDocs(q);
    perfTrackRead('orders/getDueOrders', snapshot.size || 1);
    const list: Order[] = snapshot.docs.map((d) => ({ id: d.id, ...d.data() } as Order));
    return list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  } catch {
    return getOrders({ limitCount });
  }
}

export async function getOrderById(id: string): Promise<Order | null> {
  if (!id) return null;
  if (dbCache.orders) {
    const hit = dbCache.orders.find((o) => o.id === id);
    if (hit) return hit;
  }
  try {
    const snap = await getDoc(doc(db, 'orders', id));
    perfTrackRead('orders/getById', 1);
    return snap.exists() ? ({ id: snap.id, ...snap.data() } as Order) : null;
  } catch {
    return null;
  }
}

export function subscribeToOrders(callback: (orders: Order[]) => void, limitCount?: number): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'orders');
    const q = limitCount
      ? query(colRef, orderBy('createdAt', 'desc'), limit(limitCount))
      : query(colRef, orderBy('createdAt', 'desc'));
    const releaseListener = perfTrackListener('orders/subscribe');
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const list: Order[] = [];
      snapshot.forEach(docSnap => {
        list.push({ id: docSnap.id, ...docSnap.data() } as Order);
      });
      perfTrackRead('orders/snapshot', snapshot.docChanges().length || 1);
      if (!limitCount) {
        dbCache.orders = list;
        localStore.set('orders', list);
      }
      callback(list);
    }, (error) => {
      console.warn('subscribeToOrders listener notice:', error);
      getOrders({ limitCount }).then(callback).catch(() => {});
    });
    return () => {
      releaseListener();
      unsubscribe();
    };
  } catch (err) {
    console.warn('Failed to attach subscribeToOrders:', err);
    getOrders({ limitCount }).then(callback).catch(() => {});
    return () => {};
  }
}

export async function addOrder(orderData: Omit<Order, 'id'>): Promise<string> {
  const brandCode = normalizeSubBrandCode(orderData.subBrand);
  if (!brandCode || isLegacySatCode(brandCode)) {
    throw new Error('Parent company (Sky Automation Tech / SAT) does not sell to customers. Please select an active selling sub-brand.');
  }
  dbCache.orders = null;
  dbCache.invoices = null;
  const sanitized = sanitizeData({
    ...orderData,
    subBrand: brandCode,
    subBrandId: brandCode,
    createdAt: orderData.createdAt || Date.now()
  });

  try {
    const colRef = collection(db, 'orders');
    const docRef = await addDoc(colRef, sanitized);
    perfTrackWrite('orders/addOrder', 1);
    if (orderData.customerId) {
      updateDoc(doc(db, 'customers', orderData.customerId), {
        brandIds: arrayUnion(brandCode),
      }).catch(() => {});
    }
    const cached = localStore.get<Order[]>('orders') || [];
    localStore.set('orders', [{ id: docRef.id, ...sanitized } as Order, ...cached]);
    return docRef.id;
  } catch (error) {
    console.warn('addOrder remote save failed, stored locally:', error);
    const localId = `local_ord_${Date.now()}`;
    const cached = localStore.get<Order[]>('orders') || [];
    localStore.set('orders', [{ id: localId, ...sanitized } as Order, ...cached]);
    return localId;
  }
}

export async function deleteOrder(id: string): Promise<void> {
  dbCache.orders = null;
  dbCache.invoices = null;
  try {
    const docRef = doc(db, 'orders', id);
    await deleteDoc(docRef);
    perfTrackWrite('orders/deleteOrder', 1);
    const cached = localStore.get<Order[]>('orders') || [];
    localStore.set('orders', cached.filter(o => o.id !== id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'orders/' + id);
  }
}

export async function recalculateCustomerStats(
  customerId: string,
  delta?: { orderDelta?: number; ltvDelta?: number }
): Promise<void> {
  if (!customerId) return;
  try {
    const customerRef = doc(db, 'customers', customerId);
    if (delta && (delta.orderDelta !== undefined || delta.ltvDelta !== undefined)) {
      const updates: Record<string, any> = {};
      if (delta.orderDelta) updates.totalOrders = increment(delta.orderDelta);
      if (delta.ltvDelta) updates.lifetimeValue = increment(delta.ltvDelta);
      if (Object.keys(updates).length > 0) {
        await updateDoc(customerRef, updates);
        perfTrackWrite('customers/incrementalStats', 1);
        dbCache.customers = null;
      }
      return;
    }

    const ordersCol = collection(db, 'orders');
    const q = query(ordersCol, where('customerId', '==', customerId));
    const snapshot = await getDocs(q);
    perfTrackRead('customers/recalculateStats', snapshot.size || 1);
    
    let totalOrders = 0;
    let lifetimeValue = 0;
    
    snapshot.forEach(docSnap => {
      const order = docSnap.data() as Order;
      totalOrders++;
      if (order.status !== 'Returned/Cancelled') {
        lifetimeValue += order.totalAmount;
      }
    });
    
    await updateDoc(customerRef, {
      totalOrders,
      lifetimeValue
    });
    perfTrackWrite('customers/recalculateStats', 1);
  } catch (err) {
    console.error('recalculateCustomerStats failed:', err);
  }
}

// Order Status machine & Stock sync helper
export async function updateOrderAndHandleStock(
  orderId: string,
  updatedOrder: Order,
  oldStatus: OrderStatus,
  userId: string,
  userName: string
): Promise<void> {
  try {
    const orderDocRef = doc(db, 'orders', orderId);
    
    await runTransaction(db, async (transaction) => {
      const newStatus = updatedOrder.status;
      const isStockDeducted = (status: OrderStatus) => ['Confirmed', 'Packed', 'Shipped', 'Delivered'].includes(status);
      
      const shouldDeduct = !isStockDeducted(oldStatus) && isStockDeducted(newStatus);
      const shouldRestore = isStockDeducted(oldStatus) && (newStatus === 'Returned/Cancelled');
      
      // --- ALL READS MUST GO HERE ---
      // 1. Read products
      const productSnaps = new Map<string, any>();
      if (shouldDeduct || shouldRestore) {
        // Collect unique product IDs to minimize reads
        const productIds = Array.from(new Set(updatedOrder.items.map(item => item.productId)));
        for (const pid of productIds) {
          const productRef = doc(db, 'products', pid);
          const snap = await transaction.get(productRef);
          productSnaps.set(pid, snap);
        }
      }
      
      // 2. Read settings, counters, subBrand doc, and customer if auto-generating invoice
      const isAutoInvoice = newStatus === 'Confirmed' && oldStatus !== 'Confirmed' && !updatedOrder.invoiceId;
      let companySettingsSnap = null;
      let countersSnap = null;
      let subBrandSnap = null;
      let custSnapForInvoice = null;
      const companySettingsRef = doc(db, 'settings', 'company');
      const countersRef = doc(db, 'settings', 'invoiceCounters');
      
      if (isAutoInvoice) {
        const subCode = normalizeSubBrandCode(updatedOrder.subBrand);
        if (!subCode || isLegacySatCode(subCode)) {
          throw new Error('Parent company (Sky Automation Tech / SAT) cannot issue customer invoices. Assign a selling sub-brand first.');
        }
        companySettingsSnap = await transaction.get(companySettingsRef);
        countersSnap = await transaction.get(countersRef);
        subBrandSnap = await transaction.get(doc(db, 'subBrands', subCode));
        if (updatedOrder.customerId) {
          custSnapForInvoice = await transaction.get(doc(db, 'customers', updatedOrder.customerId));
        }
      }
      
      // --- ALL WRITES MUST GO HERE ---
      // 1. Handle stock updates and stock logs
      if (shouldDeduct) {
        for (const item of updatedOrder.items) {
          const productSnap = productSnaps.get(item.productId);
          if (productSnap && productSnap.exists()) {
            const productData = productSnap.data() as Product;
            const updatedVariants = productData.variants.map((v: Variant) => {
              if (v.id === item.variantId) {
                const beforeQty = v.stock;
                const avail = updatedOrder.source === 'pre_order' ? beforeQty : getVariantAvailableStock(v);
                if (updatedOrder.source !== 'pre_order' && item.qty > avail) {
                  throw new Error(
                    `Insufficient available stock for ${productData.name} (${v.color} / ${v.model}). Available: ${avail} (${v.reservedQty || 0} reserved for Pre-Orders).`
                  );
                }
                const afterQty = Math.max(0, beforeQty - item.qty);
                
                const logRef = doc(collection(db, 'stockLogs'));
                const stockLog: Omit<StockLog, 'id'> = {
                  productId: item.productId,
                  productName: productData.name,
                  type: 'sale',
                  qty: -item.qty,
                  reason: 'Sale',
                  userId,
                  userName,
                  timestamp: Date.now(),
                  beforeQty,
                  afterQty,
                  orderId,
                  variantId: v.id,
                  refNo: `ORDER-${orderId}`
                };
                transaction.set(logRef, sanitizeData(stockLog));
                
                return { ...v, stock: afterQty };
              }
              return v;
            });
            const productRef = doc(db, 'products', item.productId);
            const deductTotalStock = updatedVariants.reduce((sum: number, v: Variant) => sum + (v.stock || 0), 0);
            const reservedTotal = updatedVariants.reduce((sum: number, v: Variant) => sum + (v.reservedQty || 0), 0);
            const deductStockStatus = computeAvailableStockStatus(deductTotalStock, reservedTotal);
            transaction.update(productRef, {
              variants: updatedVariants,
              totalStock: deductTotalStock,
              reservedQty: reservedTotal,
              stockStatus: deductStockStatus,
            });
          }
        }
      } else if (shouldRestore) {
        for (const item of updatedOrder.items) {
          const productSnap = productSnaps.get(item.productId);
          if (productSnap && productSnap.exists()) {
            const productData = productSnap.data() as Product;
            const updatedVariants = productData.variants.map((v: Variant) => {
              if (v.id === item.variantId) {
                const beforeQty = v.stock;
                const afterQty = beforeQty + item.qty;
                
                const typeStr: StockLogType = newStatus === 'Returned/Cancelled' ? 'return_restock' : 'cancellation_restock';
                const reasonStr = newStatus === 'Returned/Cancelled' ? 'Return Restock' : 'Cancellation Restock';
                
                const logRef = doc(collection(db, 'stockLogs'));
                const stockLog: Omit<StockLog, 'id'> = {
                  productId: item.productId,
                  productName: productData.name,
                  type: typeStr,
                  qty: item.qty,
                  reason: reasonStr,
                  userId,
                  userName,
                  timestamp: Date.now(),
                  beforeQty,
                  afterQty,
                  orderId,
                  variantId: v.id,
                  refNo: `ORDER-RESTORE-${orderId}`
                };
                transaction.set(logRef, sanitizeData(stockLog));
                
                return { ...v, stock: afterQty };
              }
              return v;
            });
            const productRef = doc(db, 'products', item.productId);
            const restoreTotalStock = updatedVariants.reduce((sum: number, v: Variant) => sum + (v.stock || 0), 0);
            const reservedTotal = updatedVariants.reduce((sum: number, v: Variant) => sum + (v.reservedQty || 0), 0);
            const restoreStockStatus = computeAvailableStockStatus(restoreTotalStock, reservedTotal);
            transaction.update(productRef, {
              variants: updatedVariants,
              totalStock: restoreTotalStock,
              reservedQty: reservedTotal,
              stockStatus: restoreStockStatus,
            });
          }
        }
      }
      
      // 2. Handle auto-invoice writes
      if (isAutoInvoice) {
        const sub = normalizeSubBrandCode(updatedOrder.subBrand);
        const prefixes = companySettingsSnap && companySettingsSnap.exists() 
          ? companySettingsSnap.data().prefixes 
          : { GZ: 'GZ-INV', RTX: 'RTX-INV' };
        const subBrandDocData = subBrandSnap && subBrandSnap.exists() ? (subBrandSnap.data() as any) : null;
        const prefix =
          subBrandDocData?.invoicePrefix ||
          prefixes?.[sub] ||
          `${sub}-INV`;

        const cData = countersSnap && countersSnap.exists() ? countersSnap.data() : {};
        const existingByBrand: Record<string, number> = {
          ...(cData.countersByBrand || {}),
        };
        const prevCount = Number(
          existingByBrand[sub] ??
            (sub === 'GZ' ? cData.gzCounter : sub === 'RTX' ? cData.rtxCounter : 0) ??
            0
        );
        const nextNum = prevCount + 1;

        const counterPatch: Record<string, any> = {
          countersByBrand: {
            ...existingByBrand,
            [sub]: nextNum,
          },
          satCounterRetired: true,
        };
        if (sub === 'GZ') counterPatch.gzCounter = nextNum;
        if (sub === 'RTX') counterPatch.rtxCounter = nextNum;

        transaction.set(countersRef, counterPatch, { merge: true });
        
        const invoiceNum = `${prefix}-${String(nextNum).padStart(4, '0')}`;
        const invoiceId = `INV-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
        const invoiceDocRef = doc(db, 'invoices', invoiceId);
        
        const invoiceCustId = custSnapForInvoice && custSnapForInvoice.exists() ? (custSnapForInvoice.data().customerId || '') : '';

        const invoiceData = {
          id: invoiceId,
          orderId: orderId,
          invoiceNumber: invoiceNum,
          subBrand: sub,
          subBrandId: sub,
          subBrandPrefix: prefix,
          customerId: invoiceCustId,
          customerName: updatedOrder.customerName,
          customerPhone: updatedOrder.customerPhone,
          items: updatedOrder.items,
          discountAmount: updatedOrder.discountAmount || 0,
          shippingCharge: updatedOrder.shippingCharge || 0,
          totalAmount: updatedOrder.totalAmount,
          amountPaid: updatedOrder.amountPaid,
          amountDue: updatedOrder.amountDue,
          paymentStatus: updatedOrder.paymentStatus,
          courier: updatedOrder.courier,
          courierTrackingNumber: updatedOrder.courierTrackingNumber || '',
          generatedAt: Date.now(),
          generatedBy: userId,
          voided: false
        };
        
        transaction.set(invoiceDocRef, sanitizeData(invoiceData));
        updatedOrder.invoiceId = invoiceId;
      }
      
      // 3. Update the order itself
      const sanitizedOrder = sanitizeData(updatedOrder);
      delete sanitizedOrder.id;
      transaction.update(orderDocRef, sanitizedOrder);
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'orders/' + orderId);
  }
}

// Full Order Edit helper with stock delta management & invoice sync
export async function updateOrderFullDetails(
  orderId: string,
  updatedOrderData: Partial<Order> & { items: OrderItem[] },
  userId: string,
  userName: string
): Promise<Order> {
  try {
    const orderDocRef = doc(db, 'orders', orderId);
    let resultOrder: Order | null = null;

    await runTransaction(db, async (transaction) => {
      const orderSnap = await transaction.get(orderDocRef);
      if (!orderSnap.exists()) {
        throw new Error(`Order ${orderId} not found`);
      }

      const existingOrder = orderSnap.data() as Order;
      const isStockDeducted = ['Confirmed', 'Packed', 'Shipped', 'Delivered'].includes(existingOrder.status);

      // 1. Calculate stock differences if this order already had its stock deducted
      const oldQtyMap = new Map<string, { productId: string; variantId: string; qty: number }>();
      (existingOrder.items || []).forEach(item => {
        const key = `${item.productId}__${item.variantId}`;
        const curr = oldQtyMap.get(key) || { productId: item.productId, variantId: item.variantId, qty: 0 };
        curr.qty += (item.qty || 0);
        oldQtyMap.set(key, curr);
      });

      const newQtyMap = new Map<string, { productId: string; variantId: string; qty: number; productName: string }>();
      (updatedOrderData.items || []).forEach(item => {
        const key = `${item.productId}__${item.variantId}`;
        const curr = newQtyMap.get(key) || { productId: item.productId, variantId: item.variantId, qty: 0, productName: item.productName };
        curr.qty += (item.qty || 0);
        newQtyMap.set(key, curr);
      });

      const allVariantKeys = new Set([...oldQtyMap.keys(), ...newQtyMap.keys()]);
      const uniqueProductIds = new Set<string>();

      if (isStockDeducted) {
        allVariantKeys.forEach(k => {
          const pid = k.split('__')[0];
          uniqueProductIds.add(pid);
        });
      }

      // --- ALL READS FIRST ---
      const productSnaps = new Map<string, any>();
      if (isStockDeducted) {
        for (const pid of Array.from(uniqueProductIds)) {
          const pRef = doc(db, 'products', pid);
          const pSnap = await transaction.get(pRef);
          productSnaps.set(pid, pSnap);
        }
      }

      let invoiceSnap = null;
      if (existingOrder.invoiceId) {
        const invoiceRef = doc(db, 'invoices', existingOrder.invoiceId);
        invoiceSnap = await transaction.get(invoiceRef);
      }

      // --- ALL WRITES ---
      // 1. Handle stock adjustments (delta)
      if (isStockDeducted) {
        for (const key of Array.from(allVariantKeys)) {
          const oldEntry = oldQtyMap.get(key);
          const newEntry = newQtyMap.get(key);
          const oldQty = oldEntry?.qty || 0;
          const newQty = newEntry?.qty || 0;
          const delta = newQty - oldQty; // If delta > 0: need to deduct more; if delta < 0: restore stock

          if (delta !== 0) {
            const productId = key.split('__')[0];
            const variantId = key.split('__')[1];
            const pSnap = productSnaps.get(productId);

            if (pSnap && pSnap.exists()) {
              const productData = pSnap.data() as Product;
              const updatedVariants = productData.variants.map((v: Variant) => {
                if (v.id === variantId) {
                  const beforeQty = v.stock;
                  const afterQty = Math.max(0, beforeQty - delta);

                  const logRef = doc(collection(db, 'stockLogs'));
                  const stockLog: Omit<StockLog, 'id'> = {
                    productId,
                    productName: productData.name,
                    type: delta > 0 ? 'sale' : 'adjustment',
                    qty: -delta,
                    reason: delta > 0 ? `Order Edit (#${orderId.substring(0, 8)}) - Increased Qty` : `Order Edit (#${orderId.substring(0, 8)}) - Decreased Qty / Restock`,
                    userId,
                    userName,
                    timestamp: Date.now(),
                    beforeQty,
                    afterQty,
                    orderId,
                    refNo: `ORDER-EDIT-${orderId}`
                  };
                  transaction.set(logRef, sanitizeData(stockLog));

                  return { ...v, stock: afterQty };
                }
                return v;
              });

              const productRef = doc(db, 'products', productId);
              const totalStock = updatedVariants.reduce((sum: number, v: Variant) => sum + (v.stock || 0), 0);
              const reservedTotal = updatedVariants.reduce((sum: number, v: Variant) => sum + (v.reservedQty || 0), 0);
              const stockStatus = computeAvailableStockStatus(totalStock, reservedTotal);
              transaction.update(productRef, {
                variants: updatedVariants,
                totalStock,
                reservedQty: reservedTotal,
                stockStatus,
              });
            }
          }
        }
      }

      // 2. Build updated order payload
      const sanitizedOrderPayload = sanitizeData({
        ...existingOrder,
        ...updatedOrderData,
        updatedAt: Date.now(),
        updatedBy: userName
      });
      delete sanitizedOrderPayload.id;

      transaction.update(orderDocRef, sanitizedOrderPayload);

      resultOrder = {
        ...existingOrder,
        ...updatedOrderData,
        id: orderId,
        updatedAt: Date.now(),
        updatedBy: userName
      } as Order;

      // 3. Update Invoice if linked and not voided
      if (invoiceSnap && invoiceSnap.exists() && !invoiceSnap.data().voided) {
        const invRef = doc(db, 'invoices', existingOrder.invoiceId!);
        transaction.update(invRef, sanitizeData({
          customerName: updatedOrderData.customerName || existingOrder.customerName,
          customerPhone: updatedOrderData.customerPhone || existingOrder.customerPhone,
          items: updatedOrderData.items,
          discountAmount: updatedOrderData.discountAmount ?? existingOrder.discountAmount ?? 0,
          shippingCharge: updatedOrderData.shippingCharge ?? existingOrder.shippingCharge ?? 0,
          totalAmount: updatedOrderData.totalAmount,
          amountPaid: updatedOrderData.amountPaid ?? existingOrder.amountPaid,
          amountDue: updatedOrderData.amountDue,
          paymentStatus: updatedOrderData.paymentStatus,
          courier: updatedOrderData.courier || existingOrder.courier,
          courierTrackingNumber: updatedOrderData.courierTrackingNumber ?? existingOrder.courierTrackingNumber ?? '',
          subBrand: updatedOrderData.subBrand || existingOrder.subBrand,
          updatedAt: Date.now()
        }));
      }
    });

    // Invalidate caches
    dbCache.orders = null;
    dbCache.invoices = null;
    dbCache.products = null;

    return resultOrder!;
  } catch (error: any) {
    handleFirestoreError(error, OperationType.UPDATE, 'orders/' + orderId);
    throw error;
  }
}

// ==========================================
// INVOICE OPERATIONS
// ==========================================

export async function getInvoices(options?: { limitCount?: number; forceRefresh?: boolean }): Promise<Invoice[]> {
  const limitCount = options?.limitCount;
  if (!options?.forceRefresh && dbCache.invoices) {
    return limitCount ? dbCache.invoices.slice(0, limitCount) : dbCache.invoices;
  }
  const cached = localStore.get<Invoice[]>('invoices');
  if (!auth?.currentUser) {
    return limitCount && cached ? cached.slice(0, limitCount) : (cached || []);
  }
  try {
    const colRef = collection(db, 'invoices');
    const q = limitCount
      ? query(colRef, orderBy('generatedAt', 'desc'), limit(limitCount))
      : colRef;
    const snapshot = await getDocs(q);
    perfTrackRead(`invoices/getInvoices${limitCount ? `(${limitCount})` : ''}`, snapshot.size || 1);
    const list: Invoice[] = [];
    snapshot.forEach(docSnap => {
      const data = docSnap.data();
      list.push({ 
        id: docSnap.id, 
        invoiceNumber: data.invoiceNumber || `INV-${docSnap.id.substring(0, 8)}`,
        generatedAt: data.generatedAt || data.createdAt || Date.now(),
        voided: data.voided ?? false,
        discountAmount: data.discountAmount || 0,
        shippingCharge: data.shippingCharge || 0,
        totalAmount: data.totalAmount || 0,
        amountPaid: data.amountPaid || 0,
        amountDue: data.amountDue || 0,
        paymentStatus: data.paymentStatus || 'Paid',
        orderId: data.orderId || '',
        customerName: data.customerName || 'Walk-in Customer',
        customerPhone: data.customerPhone || '',
        items: data.items || [],
        ...data 
      } as Invoice);
    });
    // Sort in memory by generatedAt desc
    list.sort((a, b) => (b.generatedAt || 0) - (a.generatedAt || 0));
    if (!limitCount) {
      dbCache.invoices = list;
      localStore.set('invoices', list);
    }
    return list;
  } catch (error) {
    if (cached) {
      return limitCount ? cached.slice(0, limitCount) : cached;
    }
    console.warn('Error fetching invoices, returning empty:', error);
    return [];
  }
}

export function subscribeToInvoices(callback: (invoices: Invoice[]) => void, limitCount?: number): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'invoices');
    const q = limitCount
      ? query(colRef, orderBy('generatedAt', 'desc'), limit(limitCount))
      : colRef;
    const releaseListener = perfTrackListener('invoices/subscribe');
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const list: Invoice[] = [];
      snapshot.forEach(docSnap => {
        const data = docSnap.data();
        list.push({ 
          id: docSnap.id, 
          invoiceNumber: data.invoiceNumber || `INV-${docSnap.id.substring(0, 8)}`,
          generatedAt: data.generatedAt || data.createdAt || Date.now(),
          voided: data.voided ?? false,
          discountAmount: data.discountAmount || 0,
          shippingCharge: data.shippingCharge || 0,
          totalAmount: data.totalAmount || 0,
          amountPaid: data.amountPaid || 0,
          amountDue: data.amountDue || 0,
          paymentStatus: data.paymentStatus || 'Paid',
          orderId: data.orderId || '',
          customerName: data.customerName || 'Walk-in Customer',
          customerPhone: data.customerPhone || '',
          items: data.items || [],
          ...data 
        } as Invoice);
      });
      perfTrackRead('invoices/snapshot', snapshot.docChanges().length || 1);
      list.sort((a, b) => (b.generatedAt || 0) - (a.generatedAt || 0));
      if (!limitCount) {
        dbCache.invoices = list;
        localStore.set('invoices', list);
      }
      callback(list);
    }, (error) => {
      console.warn('subscribeToInvoices listener notice:', error);
      getInvoices({ limitCount }).then(callback).catch(() => {});
    });
    return () => {
      releaseListener();
      unsubscribe();
    };
  } catch (err) {
    console.warn('Failed to attach subscribeToInvoices:', err);
    getInvoices({ limitCount }).then(callback).catch(() => {});
    return () => {};
  }
}

export async function migrateExistingInvoices(): Promise<{ totalMigrated: number }> {
  try {
    const colRef = collection(db, 'invoices');
    const snapshot = await getDocs(colRef);
    let migratedCount = 0;
    const batch = writeBatch(db);

    snapshot.docs.forEach(docSnap => {
      const data = docSnap.data();
      const updates: Record<string, any> = {};
      let needsUpdate = false;

      if (data.generatedAt === undefined || data.generatedAt === null) {
        updates.generatedAt = data.createdAt || Date.now();
        needsUpdate = true;
      }
      if (data.voided === undefined || data.voided === null) {
        updates.voided = false;
        needsUpdate = true;
      }
      if (data.discountAmount === undefined) {
        updates.discountAmount = 0;
        needsUpdate = true;
      }
      if (data.shippingCharge === undefined) {
        updates.shippingCharge = 0;
        needsUpdate = true;
      }
      if (!data.invoiceNumber) {
        updates.invoiceNumber = `INV-${docSnap.id.substring(0, 8)}`;
        needsUpdate = true;
      }

      if (needsUpdate) {
        batch.update(doc(db, 'invoices', docSnap.id), updates);
        migratedCount++;
      }
    });

    if (migratedCount > 0) {
      await batch.commit();
      dbCache.invoices = null;
    }
    return { totalMigrated: migratedCount };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'invoices/migrateInvoices');
  }
}

export async function generateInvoiceForOrder(orderId: string, userId: string): Promise<string> {
  try {
    const orderDocRef = doc(db, 'orders', orderId);
    let invoiceIdResult = '';
    
    await runTransaction(db, async (transaction) => {
      const orderSnap = await transaction.get(orderDocRef);
      if (!orderSnap.exists()) {
        throw new Error('Order not found');
      }
      
      const order = orderSnap.data() as Order;
      if (order.invoiceId) {
        invoiceIdResult = order.invoiceId;
        return; // already has one
      }

      const sub = normalizeSubBrandCode(order.subBrand);
      if (!sub || isLegacySatCode(sub)) {
        throw new Error('Parent company (Sky Automation Tech / SAT) cannot issue customer invoices. Assign a selling sub-brand first.');
      }

      // Fetch customer details if available
      let custIdVal = '';
      if (order.customerId) {
        const custSnap = await transaction.get(doc(db, 'customers', order.customerId));
        if (custSnap.exists()) {
          custIdVal = custSnap.data().customerId || '';
        }
      }
      
      // Fetch prefixes, subBrand registry doc, and counters
      const companySettingsRef = doc(db, 'settings', 'company');
      const subBrandRef = doc(db, 'subBrands', sub);
      const countersRef = doc(db, 'settings', 'invoiceCounters');
      const [companySettingsSnap, subBrandSnap, countersSnap] = await Promise.all([
        transaction.get(companySettingsRef),
        transaction.get(subBrandRef),
        transaction.get(countersRef),
      ]);
      const prefixes = companySettingsSnap.exists() ? companySettingsSnap.data().prefixes : { GZ: 'GZ-INV', RTX: 'RTX-INV' };
      const subBrandDocData = subBrandSnap.exists() ? (subBrandSnap.data() as any) : null;
      const prefix =
        subBrandDocData?.invoicePrefix ||
        prefixes?.[sub] ||
        `${sub}-INV`;

      const cData = countersSnap.exists() ? countersSnap.data() : {};
      const existingByBrand: Record<string, number> = {
        ...(cData.countersByBrand || {}),
      };
      const prevCount = Number(
        existingByBrand[sub] ??
          (sub === 'GZ' ? cData.gzCounter : sub === 'RTX' ? cData.rtxCounter : 0) ??
          0
      );
      const nextNum = prevCount + 1;

      const counterPatch: Record<string, any> = {
        countersByBrand: {
          ...existingByBrand,
          [sub]: nextNum,
        },
        satCounterRetired: true,
      };
      if (sub === 'GZ') counterPatch.gzCounter = nextNum;
      if (sub === 'RTX') counterPatch.rtxCounter = nextNum;

      // Save counters without touching satCounter
      transaction.set(countersRef, counterPatch, { merge: true });
      
      const invoiceNum = `${prefix}-${String(nextNum).padStart(4, '0')}`;
      const invoiceId = `INV-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      const invoiceDocRef = doc(db, 'invoices', invoiceId);
      
      const invoiceData = {
        id: invoiceId,
        orderId: orderId,
        invoiceNumber: invoiceNum,
        subBrand: sub,
        subBrandId: sub,
        subBrandPrefix: prefix,
        customerId: custIdVal,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        items: order.items,
        discountAmount: order.discountAmount || 0,
        shippingCharge: order.shippingCharge || 0,
        totalAmount: order.totalAmount,
        amountPaid: order.amountPaid,
        amountDue: order.amountDue,
        paymentStatus: order.paymentStatus,
        courier: order.courier,
        courierTrackingNumber: order.courierTrackingNumber || '',
        generatedAt: Date.now(),
        generatedBy: userId,
        voided: false
      };
      
      transaction.set(invoiceDocRef, sanitizeData(invoiceData));
      transaction.update(orderDocRef, { invoiceId: invoiceId });
      
      invoiceIdResult = invoiceId;
    });
    
    return invoiceIdResult;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `orders/${orderId}/generateInvoice`);
  }
}

export async function voidInvoiceRecord(
  invoiceId: string, 
  voidedReason: string, 
  userId: string, 
  userName: string
): Promise<void> {
  try {
    const invoiceRef = doc(db, 'invoices', invoiceId);
    await runTransaction(db, async (transaction) => {
      const invoiceSnap = await transaction.get(invoiceRef);
      if (!invoiceSnap.exists()) {
        throw new Error('Invoice not found');
      }
      
      const invoice = invoiceSnap.data() as Invoice;
      if (invoice.voided) {
        throw new Error('Invoice is already voided');
      }
      
      // Perform reads first
      const orderRef = doc(db, 'orders', invoice.orderId);
      const orderSnap = await transaction.get(orderRef);
      
      // Update invoice
      transaction.update(invoiceRef, {
        voided: true,
        voidedReason,
        voidedBy: userName,
        voidedAt: Date.now()
      });
      
      // Update order - remove the invoiceId link
      if (orderSnap.exists()) {
        transaction.update(orderRef, { invoiceId: '' });
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `invoices/${invoiceId}/void`);
  }
}

export async function recordOrderPayment(
  orderId: string,
  amount: number,
  method: string,
  userId: string,
  userName: string
): Promise<void> {
  let linkedPreOrderId = '';
  try {
    const orderRef = doc(db, 'orders', orderId);
    await runTransaction(db, async (transaction) => {
      const orderSnap = await transaction.get(orderRef);
      if (!orderSnap.exists()) {
        throw new Error('Order not found');
      }
      
      const order = orderSnap.data() as Order;
      
      // Perform all reads first!
      let invoiceSnap = null;
      if (order.invoiceId) {
        const invoiceRef = doc(db, 'invoices', order.invoiceId);
        invoiceSnap = await transaction.get(invoiceRef);
      }

      let preOrderSnap = null;
      const preOrderRef =
        order.source === 'pre_order' && order.preOrderId
          ? doc(db, 'preOrders', order.preOrderId)
          : null;
      if (preOrderRef) {
        preOrderSnap = await transaction.get(preOrderRef);
      }
      
      // Now perform all calculations and writes
      const paymentHistory = order.paymentHistory || [];
      const newHistoryEntry = {
        amount,
        method,
        date: Date.now(),
        recordedBy: userName
      };
      
      const updatedHistory = [...paymentHistory, newHistoryEntry];
      const newAmountPaid = (order.amountPaid || 0) + amount;
      const newAmountDue = Math.max(0, order.totalAmount - newAmountPaid);
      
      let newPaymentStatus: PaymentStatus = 'Partial';
      if (newAmountDue <= 0) {
        newPaymentStatus = 'Paid';
      } else if (newAmountPaid === 0) {
        newPaymentStatus = 'Due';
      }
      
      transaction.update(orderRef, {
        paymentHistory: updatedHistory,
        amountPaid: newAmountPaid,
        amountDue: newAmountDue,
        paymentStatus: newPaymentStatus
      });
      
      // Update active invoice if exists
      if (invoiceSnap && invoiceSnap.exists() && !invoiceSnap.data().voided) {
        const invoiceRef = doc(db, 'invoices', order.invoiceId!);
        transaction.update(invoiceRef, {
          amountPaid: newAmountPaid,
          amountDue: newAmountDue,
          paymentStatus: newPaymentStatus
        });
      }

      // Sync linked Pre-Order due/paid & paymentState (without touching accountingPostings or double-counting cash)
      if (preOrderRef && preOrderSnap && preOrderSnap.exists()) {
        linkedPreOrderId = preOrderRef.id;
        transaction.update(
          preOrderRef,
          sanitizeData({
            advancePaid: newAmountPaid,
            dueAmount: newAmountDue,
            paymentState: newAmountDue <= 0 ? 'fully_paid' : newAmountPaid > 0 ? 'partially_paid' : 'unpaid',
            updatedAt: Date.now(),
            updatedBy: userId,
          })
        );
      }
    });

    // Invalidate caches to ensure real-time accounting & dashboard sync
    dbCache.orders = null;
    dbCache.invoices = null;
    perfTrackWrite('orders/recordPayment', 1);

    if (linkedPreOrderId) {
      void triggerPublicTrackingSync(linkedPreOrderId).catch(() => {});
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `orders/${orderId}/recordPayment`);
  }
}

export async function deleteOrderPayment(
  orderId: string,
  paymentIndex: number
): Promise<Order> {
  let linkedPreOrderId = '';
  try {
    const orderRef = doc(db, 'orders', orderId);
    let updatedOrderResult: Order | null = null;

    await runTransaction(db, async (transaction) => {
      const orderSnap = await transaction.get(orderRef);
      if (!orderSnap.exists()) {
        throw new Error('Order not found');
      }

      const order = orderSnap.data() as Order;

      let invoiceSnap = null;
      if (order.invoiceId) {
        const invoiceRef = doc(db, 'invoices', order.invoiceId);
        invoiceSnap = await transaction.get(invoiceRef);
      }

      let preOrderSnap = null;
      const preOrderRef =
        order.source === 'pre_order' && order.preOrderId
          ? doc(db, 'preOrders', order.preOrderId)
          : null;
      if (preOrderRef) {
        preOrderSnap = await transaction.get(preOrderRef);
      }

      const paymentHistory = [...(order.paymentHistory || [])];
      if (paymentIndex < 0 || paymentIndex >= paymentHistory.length) {
        throw new Error('Payment record index out of range');
      }

      if (paymentHistory[paymentIndex]?.isPreOrderAdvance) {
        throw new Error(
          'Pre-Order advance entry cannot be deleted from Order payment history. Manage pre-order reversals from Pre-Order Management.'
        );
      }

      // Remove payment record at paymentIndex
      paymentHistory.splice(paymentIndex, 1);

      const newAmountPaid = paymentHistory.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
      const newAmountDue = Math.max(0, (order.totalAmount || 0) - newAmountPaid);

      let newPaymentStatus: PaymentStatus = 'Due';
      if (newAmountDue <= 0) {
        newPaymentStatus = 'Paid';
      } else if (newAmountPaid > 0) {
        newPaymentStatus = 'Partial';
      } else {
        newPaymentStatus = 'Due';
      }

      const orderUpdates = {
        paymentHistory,
        amountPaid: newAmountPaid,
        amountDue: newAmountDue,
        paymentStatus: newPaymentStatus
      };

      transaction.update(orderRef, orderUpdates);

      if (invoiceSnap && invoiceSnap.exists() && !invoiceSnap.data().voided) {
        const invoiceRef = doc(db, 'invoices', order.invoiceId!);
        transaction.update(invoiceRef, {
          amountPaid: newAmountPaid,
          amountDue: newAmountDue,
          paymentStatus: newPaymentStatus
        });
      }

      if (preOrderRef && preOrderSnap && preOrderSnap.exists()) {
        linkedPreOrderId = preOrderRef.id;
        transaction.update(
          preOrderRef,
          sanitizeData({
            advancePaid: newAmountPaid,
            dueAmount: newAmountDue,
            paymentState: newAmountDue <= 0 ? 'fully_paid' : newAmountPaid > 0 ? 'partially_paid' : 'unpaid',
            updatedAt: Date.now(),
          })
        );
      }

      updatedOrderResult = {
        ...order,
        id: orderId,
        ...orderUpdates
      };
    });

    // Update local cache
    const cached = localStore.get<Order[]>('orders') || [];
    if (updatedOrderResult) {
      localStore.set('orders', cached.map(o => o.id === orderId ? updatedOrderResult! : o));
    }
    dbCache.orders = null;
    dbCache.invoices = null;
    perfTrackWrite('orders/deletePayment', 1);

    if (linkedPreOrderId) {
      void triggerPublicTrackingSync(linkedPreOrderId).catch(() => {});
    }

    return updatedOrderResult!;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `orders/${orderId}/deletePayment`);
    throw error;
  }
}

export async function getExpenses(): Promise<Expense[]> {
  if (dbCache.expenses) return dbCache.expenses;
  const cached = localStore.get<Expense[]>('expenses');
  if (!auth?.currentUser) return cached || [];
  try {
    const colRef = collection(db, 'expenses');
    const q = query(colRef, orderBy('date', 'desc'), orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    const expenses: Expense[] = [];
    snapshot.forEach(docSnap => {
      expenses.push({ id: docSnap.id, ...docSnap.data() } as Expense);
    });
    dbCache.expenses = expenses;
    localStore.set('expenses', expenses);
    return expenses;
  } catch (error) {
    console.warn('Error fetching expenses, returning cached:', error);
    if (cached) {
      dbCache.expenses = cached;
      return cached;
    }
    return [];
  }
}

export function subscribeToExpenses(callback: (expenses: Expense[]) => void): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'expenses');
    const q = query(colRef, orderBy('date', 'desc'), orderBy('createdAt', 'desc'));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const expenses: Expense[] = [];
      snapshot.forEach(docSnap => {
        expenses.push({ id: docSnap.id, ...docSnap.data() } as Expense);
      });
      dbCache.expenses = expenses;
      localStore.set('expenses', expenses);
      callback(expenses);
    }, (error) => {
      console.warn('subscribeToExpenses listener notice:', error);
      getExpenses().then(callback).catch(() => {});
    });
    return unsubscribe;
  } catch (err) {
    console.warn('Failed to attach subscribeToExpenses:', err);
    getExpenses().then(callback).catch(() => {});
    return () => {};
  }
}

export function generateExpenseId(): string {
  const d = new Date();
  const dateStr = d.getFullYear().toString() +
    (d.getMonth() + 1).toString().padStart(2, '0') +
    d.getDate().toString().padStart(2, '0');
  const randomSuffix = Math.floor(1000 + Math.random() * 9000).toString();
  return `EXP-${dateStr}-${randomSuffix}`;
}

export async function addExpense(expenseData: Omit<Expense, 'id'>): Promise<string> {
  dbCache.expenses = null;
  const sanitized = sanitizeData({
    ...expenseData,
    expenseId: expenseData.expenseId || generateExpenseId(),
    createdAt: expenseData.createdAt || Date.now()
  });

  try {
    const colRef = collection(db, 'expenses');
    const docRef = await addDoc(colRef, sanitized);
    const cached = localStore.get<Expense[]>('expenses') || [];
    localStore.set('expenses', [{ id: docRef.id, ...sanitized } as Expense, ...cached]);
    return docRef.id;
  } catch (error) {
    console.warn('addExpense remote save failed, stored locally:', error);
    const localId = `local_exp_${Date.now()}`;
    const cached = localStore.get<Expense[]>('expenses') || [];
    localStore.set('expenses', [{ id: localId, ...sanitized } as Expense, ...cached]);
    return localId;
  }
}

export async function updateExpense(id: string, updates: Partial<Expense>): Promise<void> {
  dbCache.expenses = null;
  const sanitized = sanitizeData(updates);
  try {
    const docRef = doc(db, 'expenses', id);
    await updateDoc(docRef, sanitized);
  } catch (error) {
    console.warn('updateExpense remote save failed, updating locally:', error);
  }
  const cached = localStore.get<Expense[]>('expenses') || [];
  const updated = cached.map(e => e.id === id ? { ...e, ...sanitized } : e);
  localStore.set('expenses', updated);
}

export async function deleteExpense(id: string, expenseId?: string): Promise<void> {
  dbCache.expenses = null;
  try {
    const docRef = doc(db, 'expenses', id);
    await deleteDoc(docRef);
  } catch (error) {
    console.warn('deleteExpense remote save failed by doc id, attempting query:', error);
  }

  try {
    const target = expenseId || id;
    if (target) {
      const q = query(collection(db, 'expenses'), where('expenseId', '==', target));
      const snap = await getDocs(q);
      for (const d of snap.docs) {
        await deleteDoc(doc(db, 'expenses', d.id));
      }
    }
  } catch (e) {
    console.warn('deleteExpense query cleanup error:', e);
  }

  const cached = localStore.get<Expense[]>('expenses') || [];
  localStore.set('expenses', cached.filter(e => e.id !== id && e.expenseId !== id && (!expenseId || e.expenseId !== expenseId)));
}

// ==========================================
// INCOME OPERATIONS
// ==========================================

export async function getIncomes(): Promise<Income[]> {
  if (dbCache.incomes) return dbCache.incomes;
  const cached = localStore.get<Income[]>('incomes');
  if (!auth?.currentUser) return cached || [];
  try {
    const colRef = collection(db, 'incomes');
    const q = query(colRef, orderBy('date', 'desc'), orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    const incomes: Income[] = [];
    snapshot.forEach(docSnap => {
      incomes.push({ id: docSnap.id, ...docSnap.data() } as Income);
    });
    dbCache.incomes = incomes;
    localStore.set('incomes', incomes);
    return incomes;
  } catch (error) {
    console.warn('Error fetching incomes, returning cached:', error);
    if (cached) {
      dbCache.incomes = cached;
      return cached;
    }
    return [];
  }
}

export function subscribeToIncomes(callback: (incomes: Income[]) => void): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'incomes');
    const q = query(colRef, orderBy('date', 'desc'), orderBy('createdAt', 'desc'));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const incomes: Income[] = [];
      snapshot.forEach(docSnap => {
        incomes.push({ id: docSnap.id, ...docSnap.data() } as Income);
      });
      dbCache.incomes = incomes;
      localStore.set('incomes', incomes);
      callback(incomes);
    }, (error) => {
      console.warn('subscribeToIncomes listener notice:', error);
      getIncomes().then(callback).catch(() => {});
    });
    return unsubscribe;
  } catch (err) {
    console.warn('Failed to attach subscribeToIncomes:', err);
    getIncomes().then(callback).catch(() => {});
    return () => {};
  }
}

export function generateIncomeId(): string {
  const d = new Date();
  const dateStr = d.getFullYear().toString() +
    (d.getMonth() + 1).toString().padStart(2, '0') +
    d.getDate().toString().padStart(2, '0');
  const randomSuffix = Math.floor(1000 + Math.random() * 9000).toString();
  return `INC-${dateStr}-${randomSuffix}`;
}

export async function addIncome(incomeData: Omit<Income, 'id'>): Promise<string> {
  dbCache.incomes = null;
  const incomeId = incomeData.incomeId || generateIncomeId();
  const sanitized = sanitizeData({
    ...incomeData,
    incomeId,
    createdAt: incomeData.createdAt || Date.now()
  });

  try {
    const colRef = collection(db, 'incomes');
    const docRef = await addDoc(colRef, sanitized);
    const cached = localStore.get<Income[]>('incomes') || [];
    localStore.set('incomes', [{ id: docRef.id, ...sanitized } as Income, ...cached]);
    return docRef.id;
  } catch (error) {
    console.warn('addIncome remote save failed, stored locally:', error);
    const localId = `local_inc_${Date.now()}`;
    const cached = localStore.get<Income[]>('incomes') || [];
    localStore.set('incomes', [{ id: localId, ...sanitized } as Income, ...cached]);
    return localId;
  }
}

export async function updateIncome(id: string, updates: Partial<Income>): Promise<void> {
  dbCache.incomes = null;
  const sanitized = sanitizeData(updates);
  try {
    const docRef = doc(db, 'incomes', id);
    await updateDoc(docRef, sanitized);
  } catch (error) {
    console.warn('updateIncome remote update failed, updating locally:', error);
  }
  const cached = localStore.get<Income[]>('incomes') || [];
  const updated = cached.map(i => i.id === id ? { ...i, ...sanitized } : i);
  localStore.set('incomes', updated);
}

export async function deleteIncome(id: string, incomeId?: string): Promise<void> {
  dbCache.incomes = null;
  try {
    const docRef = doc(db, 'incomes', id);
    await deleteDoc(docRef);
  } catch (error) {
    console.warn('deleteIncome remote delete failed by doc id, attempting query:', error);
  }

  try {
    const target = incomeId || id;
    if (target) {
      const q = query(collection(db, 'incomes'), where('incomeId', '==', target));
      const snap = await getDocs(q);
      for (const d of snap.docs) {
        await deleteDoc(doc(db, 'incomes', d.id));
      }
    }
  } catch (e) {
    console.warn('deleteIncome query cleanup error:', e);
  }

  const cached = localStore.get<Income[]>('incomes') || [];
  localStore.set('incomes', cached.filter(i => i.id !== id && i.incomeId !== id && (!incomeId || i.incomeId !== incomeId)));
}

// ==========================================
// SUPPLIER OPERATIONS
// ==========================================

export async function getNextSupplierCode(txn?: any): Promise<string> {
  const counterRef = doc(db, 'settings', 'supplierCounter');
  if (txn) {
    const snap = await txn.get(counterRef);
    let currentCount = 0;
    if (snap.exists()) {
      currentCount = snap.data().count || 0;
    }
    const nextCount = currentCount + 1;
    txn.set(counterRef, { count: nextCount }, { merge: true });
    return `SUP-${String(nextCount).padStart(4, '0')}`;
  } else {
    let nextNum = 1;
    await runTransaction(db, async (t) => {
      const snap = await t.get(counterRef);
      let currentCount = 0;
      if (snap.exists()) {
        currentCount = snap.data().count || 0;
      }
      nextNum = currentCount + 1;
      t.set(counterRef, { count: nextNum }, { merge: true });
    });
    return `SUP-${String(nextNum).padStart(4, '0')}`;
  }
}

export async function migrateExistingSupplierCodes(): Promise<{ totalMigrated: number; nextCounter: number }> {
  try {
    const colRef = collection(db, 'suppliers');
    const snapshot = await getDocs(colRef);
    const allSuppliers = snapshot.docs.map(d => ({
      docId: d.id,
      data: d.data() as Supplier
    }));

    const missing = allSuppliers.filter(s => !s.data.supplierCode);
    const counterRef = doc(db, 'settings', 'supplierCounter');
    const counterSnap = await getDoc(counterRef);
    let currentCount = counterSnap.exists() ? (counterSnap.data().count || 0) : 0;

    if (missing.length === 0) {
      return { totalMigrated: 0, nextCounter: currentCount };
    }

    missing.sort((a, b) => (a.data.createdAt || 0) - (b.data.createdAt || 0));
    const batch = writeBatch(db);
    let count = currentCount;
    for (const item of missing) {
      count++;
      const generatedCode = `SUP-${String(count).padStart(4, '0')}`;
      const suppRef = doc(db, 'suppliers', item.docId);
      const openingBal = item.data.openingBalance ?? 0;
      const totalPurch = item.data.totalPurchases || 0;
      const totalPd = item.data.totalPaid || 0;
      const currentBal = openingBal + totalPurch - totalPd;
      batch.update(suppRef, { 
        supplierCode: generatedCode,
        status: item.data.status || 'active',
        openingBalance: openingBal,
        currentBalance: currentBal,
        outstandingDue: currentBal
      });
    }
    batch.set(counterRef, { count }, { merge: true });
    await batch.commit();
    dbCache.suppliers = null;
    return { totalMigrated: missing.length, nextCounter: count };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'suppliers/migrateSupplierCodes');
    return { totalMigrated: 0, nextCounter: 0 };
  }
}

export function findDuplicateSupplier(
  suppliersList: Supplier[],
  name: string,
  phone: string,
  excludeId?: string
): { duplicateByPhone: Supplier | null; duplicateByName: Supplier | null } {
  const normPhone = (phone || '').replace(/\D/g, '');
  const normName = (name || '').trim().toLowerCase();
  let duplicateByPhone: Supplier | null = null;
  let duplicateByName: Supplier | null = null;

  for (const s of suppliersList) {
    if (excludeId && s.id === excludeId) continue;
    const sPhone = (s.phone || '').replace(/\D/g, '');
    if (normPhone.length >= 6 && sPhone && sPhone === normPhone) {
      duplicateByPhone = s;
    }
    const sName = (s.name || '').trim().toLowerCase();
    if (normName && sName === normName) {
      duplicateByName = s;
    }
  }
  return { duplicateByPhone, duplicateByName };
}

function mapSupplierDoc(docSnap: any): Supplier {
  const data = docSnap.data();
  const openingBal = data.openingBalance ?? 0;
  const totalPurch = data.totalPurchases || 0;
  const totalPd = data.totalPaid || 0;
  const currentBal = openingBal + totalPurch - totalPd;
  return {
    id: docSnap.id,
    supplierCode: data.supplierCode || `SUP-${docSnap.id.substring(0, 4)}`,
    name: data.name || '',
    companyName: data.companyName || '',
    contactPerson: data.contactPerson || '',
    phone: data.phone || '',
    email: data.email || '',
    address: data.address || '',
    supplierType: data.supplierType || 'Distributor',
    productCategory: data.productCategory || '',
    paymentMethod: data.paymentMethod || 'Cash',
    openingBalance: openingBal,
    currentBalance: currentBal,
    creditLimit: data.creditLimit || 0,
    creditDays: data.creditDays || 30,
    bankInfo: data.bankInfo || {},
    status: data.status || 'active',
    notes: data.notes || '',
    logoUrl: data.logoUrl || '',
    documentUrls: data.documentUrls || [],
    subBrand: data.subBrand || '',
    isChinaSupplier: Boolean(data.isChinaSupplier),
    whatsapp: data.whatsapp || '',
    wechatId: data.wechatId || '',
    city: data.city || '',
    country: data.country || '',
    platform: data.platform || '',
    shopUrl: data.shopUrl || '',
    totalPurchases: totalPurch,
    totalPaid: totalPd,
    outstandingDue: currentBal,
    createdAt: data.createdAt || Date.now(),
    createdBy: data.createdBy || '',
  } as Supplier;
}

export async function getSuppliers(): Promise<Supplier[]> {
  if (!auth?.currentUser) return [];
  if (dbCache.suppliers) return dbCache.suppliers;
  const cached = localStore.get<Supplier[]>('suppliers');
  try {
    const colRef = collection(db, 'suppliers');
    const q = query(colRef, orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    const list: Supplier[] = [];
    snapshot.forEach((docSnap) => {
      list.push(mapSupplierDoc(docSnap));
    });
    dbCache.suppliers = list;
    localStore.set('suppliers', list);
    return list;
  } catch (error) {
    console.warn('Error fetching suppliers, returning cached:', error);
    if (cached) {
      dbCache.suppliers = cached;
      return cached;
    }
    return [];
  }
}

export function subscribeToSuppliers(callback: (suppliers: Supplier[]) => void): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'suppliers');
    const q = query(colRef, orderBy('createdAt', 'desc'));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const list: Supplier[] = [];
      snapshot.forEach((docSnap) => {
        list.push(mapSupplierDoc(docSnap));
      });
      dbCache.suppliers = list;
      localStore.set('suppliers', list);
      callback(list);
    }, (error) => {
      console.warn('subscribeToSuppliers listener notice:', error);
      getSuppliers().then(callback).catch(() => {});
    });
    return unsubscribe;
  } catch (err) {
    console.warn('Failed to attach subscribeToSuppliers:', err);
    getSuppliers().then(callback).catch(() => {});
    return () => {};
  }
}

export async function getActiveSuppliers(): Promise<Supplier[]> {
  const all = await getSuppliers();
  return all.filter(s => s.status !== 'inactive');
}

export async function addSupplier(supplierData: Omit<Supplier, 'id' | 'supplierCode' | 'totalPurchases' | 'totalPaid' | 'outstandingDue' | 'currentBalance' | 'createdAt'>): Promise<string> {
  dbCache.suppliers = null;
  try {
    const supplierCode = await getNextSupplierCode();
    const openingBal = supplierData.openingBalance ?? 0;
    const colRef = collection(db, 'suppliers');
    const payload: Omit<Supplier, 'id'> = {
      ...supplierData,
      supplierCode,
      openingBalance: openingBal,
      currentBalance: openingBal,
      totalPurchases: 0,
      totalPaid: 0,
      outstandingDue: openingBal,
      status: supplierData.status || 'active',
      createdAt: Date.now()
    };
    const sanitized = sanitizeData(payload);
    const docRef = await addDoc(colRef, sanitized);
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'suppliers');
    return '';
  }
}

export async function updateSupplier(id: string, updates: Partial<Supplier>): Promise<void> {
  dbCache.suppliers = null;
  try {
    const docRef = doc(db, 'suppliers', id);
    // If openingBalance or totalPurchases or totalPaid changes, recompute currentBalance / outstandingDue
    const currentSnap = await getDoc(docRef);
    let computedUpdates = { ...updates };
    if (currentSnap.exists()) {
      const data = currentSnap.data() as Supplier;
      const openingBal = updates.openingBalance !== undefined ? updates.openingBalance : (data.openingBalance ?? 0);
      const totalPurch = updates.totalPurchases !== undefined ? updates.totalPurchases : (data.totalPurchases || 0);
      const totalPd = updates.totalPaid !== undefined ? updates.totalPaid : (data.totalPaid || 0);
      const currentBal = openingBal + totalPurch - totalPd;
      computedUpdates.currentBalance = currentBal;
      computedUpdates.outstandingDue = currentBal;
    }

    const sanitized = sanitizeData(computedUpdates);
    await updateDoc(docRef, sanitized);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'suppliers/' + id);
  }
}

export async function deleteSupplier(id: string): Promise<void> {
  dbCache.suppliers = null;
  try {
    const docRef = doc(db, 'suppliers', id);
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'suppliers/' + id);
  }
}

// Supplier Payments
export async function getSupplierPayments(supplierId?: string): Promise<SupplierPayment[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'supplierPayments');
    let q = query(colRef, orderBy('createdAt', 'desc'));
    if (supplierId) {
      q = query(colRef, where('supplierId', '==', supplierId), orderBy('createdAt', 'desc'));
    }
    const snapshot = await getDocs(q);
    const list: SupplierPayment[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...docSnap.data() } as SupplierPayment);
    });
    dbCache.invoices = list;
    return list;
  } catch (error) {
    // Fallback if missing index
    try {
      const colRef = collection(db, 'supplierPayments');
      const snapshot = await getDocs(colRef);
      const list: SupplierPayment[] = [];
      snapshot.forEach(docSnap => {
        list.push({ id: docSnap.id, ...docSnap.data() } as SupplierPayment);
      });
      const filtered = supplierId ? list.filter(p => p.supplierId === supplierId) : list;
      return filtered.sort((a, b) => b.createdAt - a.createdAt);
    } catch (inner) {
      handleFirestoreError(inner, OperationType.LIST, 'supplierPayments');
      return [];
    }
  }
}

export async function addSupplierPayment(
  paymentData: Omit<SupplierPayment, 'id' | 'createdAt'>
): Promise<string> {
  try {
    const colRef = collection(db, 'supplierPayments');
    const payload: Omit<SupplierPayment, 'id'> = {
      ...paymentData,
      createdAt: Date.now()
    };
    const sanitized = sanitizeData(payload);
    const docRef = await addDoc(colRef, sanitized);

    // Update supplier totalPaid & outstandingDue
    const supplierRef = doc(db, 'suppliers', paymentData.supplierId);
    const supplierSnap = await getDoc(supplierRef);
    if (supplierSnap.exists()) {
      const sData = supplierSnap.data() as Supplier;
      const newTotalPaid = (sData.totalPaid || 0) + paymentData.amount;
      const newDue = (sData.totalPurchases || 0) - newTotalPaid;
      await updateDoc(supplierRef, {
        totalPaid: newTotalPaid,
        outstandingDue: newDue
      });
    }

    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'supplierPayments');
  }
}

export async function recordSupplierPurchase(supplierId: string, purchaseAmount: number): Promise<void> {
  dbCache.suppliers = null;
  try {
    const supplierRef = doc(db, 'suppliers', supplierId);
    const supplierSnap = await getDoc(supplierRef);
    if (supplierSnap.exists()) {
      const sData = supplierSnap.data() as Supplier;
      const newTotalPurchases = (sData.totalPurchases || 0) + purchaseAmount;
      const newDue = newTotalPurchases - (sData.totalPaid || 0);
      await updateDoc(supplierRef, {
        totalPurchases: newTotalPurchases,
        outstandingDue: newDue
      });
    }
  } catch (err) {
    console.error('Failed to update supplier purchase stats:', err);
  }
}

// ==========================================
// NOTIFICATIONS OPERATIONS
// ==========================================

export async function getNotifications(throwOnError = false): Promise<AppNotification[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'notifications');
    const q = query(colRef, orderBy('createdAt', 'desc'), limit(50));
    const snapshot = await getDocs(q);
    perfTrackRead('notifications/get', snapshot.size || 1);
    const list: AppNotification[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...docSnap.data() } as AppNotification);
    });
    return list;
  } catch (error) {
    console.warn('Unable to fetch remote notifications:', error);
    if (throwOnError) throw error;
    return [];
  }
}

export async function addNotification(
  notifData: Omit<AppNotification, 'id' | 'createdAt' | 'read'>
): Promise<string> {
  try {
    const colRef = collection(db, 'notifications');
    const payload: Omit<AppNotification, 'id'> = {
      ...notifData,
      createdAt: Date.now(),
      read: false,
      readBy: []
    };
    const sanitized = sanitizeData(payload);
    const docRef = await addDoc(colRef, sanitized);
    return docRef.id;
  } catch (error) {
    console.error('Failed to add notification:', error);
    return '';
  }
}

export async function markNotificationRead(id: string, userId?: string): Promise<void> {
  if (!auth?.currentUser) return;
  try {
    const docRef = doc(db, 'notifications', id);
    await updateDoc(docRef, {
      read: true,
      ...(userId ? { readBy: arrayUnion(userId) } : {})
    });
  } catch (error) {
    console.error('Failed to mark notification read:', error);
  }
}

export async function dismissNotification(id: string, userId: string): Promise<void> {
  if (!auth?.currentUser) return;
  try {
    const docRef = doc(db, 'notifications', id);
    const docSnap = await getDoc(docRef);
    if (docSnap.exists()) {
      const current = docSnap.data().dismissedBy || [];
      if (!current.includes(userId)) {
        await updateDoc(docRef, { dismissedBy: [...current, userId] });
      }
    }
  } catch (error) {
    console.error('Failed to dismiss notification:', error);
  }
}

export async function markAllNotificationsRead(notifIds: string[], userId?: string): Promise<void> {
  if (!auth?.currentUser || notifIds.length === 0) return;
  try {
    const batch = writeBatch(db);
    for (const id of notifIds) {
      batch.update(doc(db, 'notifications', id), {
        read: true,
        ...(userId ? { readBy: arrayUnion(userId) } : {})
      });
    }
    await batch.commit();
  } catch (error) {
    console.error('Failed to mark all notifications read:', error);
  }
}




// ==========================================
// EMPLOYEE ID & BRANCH OPERATIONS
// ==========================================

export async function getNextEmployeeId(txn?: any): Promise<string> {
  const counterRef = doc(db, 'settings', 'employeeCounter');
  if (txn) {
    const snap = await txn.get(counterRef);
    let currentCount = 0;
    if (snap.exists()) {
      currentCount = snap.data().count || 0;
    }
    const nextCount = currentCount + 1;
    txn.set(counterRef, { count: nextCount }, { merge: true });
    return `EMP-${String(nextCount).padStart(4, '0')}`;
  } else {
    let nextNum = 1;
    await runTransaction(db, async (t) => {
      const snap = await t.get(counterRef);
      let currentCount = 0;
      if (snap.exists()) {
        currentCount = snap.data().count || 0;
      }
      nextNum = currentCount + 1;
      t.set(counterRef, { count: nextNum }, { merge: true });
    });
    return `EMP-${String(nextNum).padStart(4, '0')}`;
  }
}

export async function getBranches(): Promise<Branch[]> {
  if (dbCache.branches) return dbCache.branches;
  const defaultBranches: Branch[] = [
    { id: 'b1', name: 'Head Office - Dhaka', address: 'Gulshan, Dhaka', active: true },
    { id: 'b2', name: 'Warehouse - Mirpur', address: 'Mirpur 10, Dhaka', active: true },
    { id: 'b3', name: 'Branch - Chattogram', address: 'Agrabad, Chattogram', active: true }
  ];
  if (!auth?.currentUser) {
    return defaultBranches;
  }
  try {
    const colRef = collection(db, 'branches');
    const snapshot = await getDocs(colRef);
    const list: Branch[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...docSnap.data() } as Branch);
    });
    if (list.length === 0) {
      list.push(...defaultBranches);
    }
    dbCache.branches = list;
    return list;
  } catch (error) {
    console.warn('getBranches using defaults:', error);
    return defaultBranches;
  }
}

export async function addBranch(branchData: Omit<Branch, 'id'>): Promise<string> {
  dbCache.branches = null;
  try {
    const colRef = collection(db, 'branches');
    const sanitized = sanitizeData(branchData);
    const docRef = await addDoc(colRef, sanitized);
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'branches');
    return '';
  }
}

export async function updateBranch(id: string, updates: Partial<Branch>): Promise<void> {
  dbCache.branches = null;
  try {
    const docRef = doc(db, 'branches', id);
    const sanitized = sanitizeData(updates);
    await updateDoc(docRef, sanitized);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'branches/' + id);
  }
}

export async function deleteBranch(id: string): Promise<void> {
  dbCache.branches = null;
  try {
    const docRef = doc(db, 'branches', id);
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'branches/' + id);
  }
}

export async function exportAllData(): Promise<any> {
  const collections = ['products', 'orders', 'invoices', 'customers', 'suppliers', 'stockLogs', 'expenses', 'categories', 'brands', 'users', 'attendance'];
  const exportData: Record<string, any[]> = {};
  
  for (const col of collections) {
    try {
      const colRef = collection(db, col);
      const snap = await getDocs(colRef);
      const list: any[] = [];
      snap.forEach(d => {
        list.push({ id: d.id, ...d.data() });
      });
      exportData[col] = list;
    } catch (error: any) {
      console.error(`Error exporting collection "${col}":`, error);
      throw new Error(`Failed to export collection "${col}": ${error.message}`);
    }
  }
  
  return exportData;
}

export async function logAuditAction(
  action: AuditLog['action'],
  targetType: AuditLog['targetType'],
  targetId: string,
  targetName: string,
  details: string,
  user: UserProfile | null
): Promise<void> {
  try {
    const colRef = collection(db, 'auditLogs');
    const logEntry: Omit<AuditLog, 'id'> = {
      action,
      targetType,
      targetId,
      targetName,
      details,
      userId: user?.id || 'system',
      userName: user?.name || 'System / Guest',
      userRole: user?.role || 'system',
      timestamp: Date.now()
    };
    await addDoc(colRef, sanitizeData(logEntry));
  } catch (error) {
    console.error('Failed to log audit action:', error);
  }
}

export async function getAuditLogs(): Promise<AuditLog[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'auditLogs');
    const q = query(colRef, orderBy('timestamp', 'desc'), limit(100));
    const snapshot = await getDocs(q);
    const logs: AuditLog[] = [];
    snapshot.forEach(docSnap => {
      logs.push({ id: docSnap.id, ...docSnap.data() } as AuditLog);
    });
    return logs;
  } catch (error) {
    console.error('Failed to fetch audit logs:', error);
    return [];
  }
}

// ===========================================
// ACCOUNTING & FINANCIAL EQUITY SERVICES
// ===========================================

// --- 1. Total Investment Tracker ---
export async function getInvestments(): Promise<InvestmentEntry[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'investments');
    const q = query(colRef, orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    const entries: InvestmentEntry[] = [];
    snapshot.forEach(docSnap => {
      entries.push({ id: docSnap.id, ...docSnap.data() } as InvestmentEntry);
    });
    return entries;
  } catch (error) {
    console.warn('Error fetching investments:', error);
    return [];
  }
}

export function subscribeToInvestments(callback: (entries: InvestmentEntry[]) => void): Unsubscribe {
  if (!auth?.currentUser) return () => {};
  const colRef = collection(db, 'investments');
  const q = query(colRef, orderBy('createdAt', 'desc'));
  return onSnapshot(q, (snapshot) => {
    const entries: InvestmentEntry[] = [];
    snapshot.forEach(docSnap => {
      entries.push({ id: docSnap.id, ...docSnap.data() } as InvestmentEntry);
    });
    callback(entries);
  }, (error) => {
    console.warn('Investments subscription error:', error);
  });
}

export async function addInvestment(data: Omit<InvestmentEntry, 'id'>): Promise<string> {
  try {
    const colRef = collection(db, 'investments');
    const existing = await getDocs(colRef);
    if (!existing.empty) {
      throw new Error('ব্যবসায়িক মূলধন বিনিয়োগ একবারই অনুমোদিত (One-Time Capital Investment Only)। ইতিমধ্যে মূলধন বিনিয়োগ রেকর্ড বিদ্যমান এবং নতুন বিনিয়োগ যোগ করা লক করা আছে।');
    }
    const docRef = await addDoc(colRef, sanitizeData({
      ...data,
      isLocked: true,
      createdAt: data.createdAt || Date.now()
    }));
    return docRef.id;
  } catch (error) {
    if (error instanceof Error && error.message.includes('One-Time Capital Investment Only')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.CREATE, 'investments');
  }
}

export async function ensureInitialInvestmentIfEmpty(): Promise<void> {
  // No automatic seeding - keep everything completely empty
  return;
}

export async function updateInvestment(id: string, data: Partial<InvestmentEntry>): Promise<void> {
  try {
    const docRef = doc(db, 'investments', id);
    await updateDoc(docRef, sanitizeData(data));
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `investments/${id}`);
  }
}

export async function deleteInvestment(id: string): Promise<void> {
  try {
    const docRef = doc(db, 'investments', id);
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `investments/${id}`);
  }
}

// --- 2. Company Purchases / Assets Tracker ---
export async function getCompanyPurchases(): Promise<CompanyPurchase[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'companyPurchases');
    const q = query(colRef, orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    const purchases: CompanyPurchase[] = [];
    snapshot.forEach(docSnap => {
      purchases.push({ id: docSnap.id, ...docSnap.data() } as CompanyPurchase);
    });
    return purchases;
  } catch (error) {
    console.warn('Error fetching companyPurchases:', error);
    return [];
  }
}

export function subscribeToCompanyPurchases(callback: (purchases: CompanyPurchase[]) => void): Unsubscribe {
  if (!auth?.currentUser) return () => {};
  const colRef = collection(db, 'companyPurchases');
  const q = query(colRef, orderBy('createdAt', 'desc'));
  return onSnapshot(q, (snapshot) => {
    const purchases: CompanyPurchase[] = [];
    snapshot.forEach(docSnap => {
      purchases.push({ id: docSnap.id, ...docSnap.data() } as CompanyPurchase);
    });
    callback(purchases);
  }, (error) => {
    console.warn('Company purchases subscription error:', error);
  });
}

export async function addCompanyPurchase(data: Omit<CompanyPurchase, 'id'>): Promise<string> {
  try {
    const colRef = collection(db, 'companyPurchases');
    const docRef = await addDoc(colRef, sanitizeData({
      ...data,
      createdAt: data.createdAt || Date.now()
    }));
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'companyPurchases');
  }
}

export async function updateCompanyPurchase(id: string, data: Partial<CompanyPurchase>): Promise<void> {
  try {
    const docRef = doc(db, 'companyPurchases', id);
    await updateDoc(docRef, sanitizeData(data));
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `companyPurchases/${id}`);
  }
}

export async function deleteCompanyPurchase(id: string): Promise<void> {
  try {
    const docRef = doc(db, 'companyPurchases', id);
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `companyPurchases/${id}`);
  }
}

// --- 3. Company Losses Tracker ---
export async function getCompanyLosses(): Promise<CompanyLoss[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'companyLosses');
    const q = query(colRef, orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    const losses: CompanyLoss[] = [];
    snapshot.forEach(docSnap => {
      losses.push({ id: docSnap.id, ...docSnap.data() } as CompanyLoss);
    });
    return losses;
  } catch (error) {
    console.warn('Error fetching companyLosses:', error);
    return [];
  }
}

export function subscribeToCompanyLosses(callback: (losses: CompanyLoss[]) => void): Unsubscribe {
  if (!auth?.currentUser) return () => {};
  const colRef = collection(db, 'companyLosses');
  const q = query(colRef, orderBy('createdAt', 'desc'));
  return onSnapshot(q, (snapshot) => {
    const losses: CompanyLoss[] = [];
    snapshot.forEach(docSnap => {
      losses.push({ id: docSnap.id, ...docSnap.data() } as CompanyLoss);
    });
    callback(losses);
  }, (error) => {
    console.warn('Company losses subscription error:', error);
  });
}

export async function addCompanyLoss(data: Omit<CompanyLoss, 'id'>): Promise<string> {
  try {
    const colRef = collection(db, 'companyLosses');
    const docRef = await addDoc(colRef, sanitizeData({
      ...data,
      createdAt: data.createdAt || Date.now()
    }));
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'companyLosses');
  }
}

export async function updateCompanyLoss(id: string, data: Partial<CompanyLoss>): Promise<void> {
  try {
    const docRef = doc(db, 'companyLosses', id);
    await updateDoc(docRef, sanitizeData(data));
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `companyLosses/${id}`);
  }
}

export async function deleteCompanyLoss(id: string): Promise<void> {
  try {
    const docRef = doc(db, 'companyLosses', id);
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `companyLosses/${id}`);
  }
}

// --- 4. Cash Balance Settings & Reconciliations ---
export async function getCashBalanceSettings(): Promise<CashBalanceSettings | null> {
  if (!auth?.currentUser) return { openingBalance: 0, updatedAt: Date.now() };
  try {
    const docRef = doc(db, 'settings', 'cashBalance');
    const docSnap = await getDoc(docRef);
    if (docSnap.exists()) {
      return docSnap.data() as CashBalanceSettings;
    }
    return {
      openingBalance: 0,
      updatedAt: Date.now()
    };
  } catch (error) {
    console.warn('Failed to get cash balance settings, returning default:', error);
    return { openingBalance: 0, updatedAt: Date.now() };
  }
}

export async function setCashBalanceSettings(settings: Partial<CashBalanceSettings>): Promise<void> {
  try {
    const docRef = doc(db, 'settings', 'cashBalance');
    await setDoc(docRef, sanitizeData({
      ...settings,
      updatedAt: Date.now()
    }), { merge: true });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'settings/cashBalance');
  }
}

// --- 4.1 Accounting Baseline Settings ---
export const DEFAULT_ACCOUNTING_BASELINE: AccountingBaselineSettings = {
  baselineCash: 0,
  baselineInvestment: 0,
  cutoffDate: new Date().toISOString().split('T')[0],
  cutoffTimestamp: Date.now() - 3600000, // 1 hour ago default cutoff so user's current live session is counted
  note: 'Accounting baseline initialized.',
  updatedAt: Date.now(),
  updatedBy: 'Admin'
};

export async function getAccountingBaselineSettings(): Promise<AccountingBaselineSettings> {
  if (!auth?.currentUser) {
    try {
      const local = localStorage.getItem('sat_accounting_baseline');
      if (local) return { ...DEFAULT_ACCOUNTING_BASELINE, ...JSON.parse(local) };
    } catch (e) {}
    return DEFAULT_ACCOUNTING_BASELINE;
  }
  try {
    const docRef = doc(db, 'settings', 'accountingBaseline');
    const docSnap = await getDoc(docRef);
    if (docSnap.exists()) {
      return { ...DEFAULT_ACCOUNTING_BASELINE, ...docSnap.data() } as AccountingBaselineSettings;
    }
    const local = localStorage.getItem('sat_accounting_baseline');
    if (local) {
      try {
        return { ...DEFAULT_ACCOUNTING_BASELINE, ...JSON.parse(local) };
      } catch (e) {}
    }
    return DEFAULT_ACCOUNTING_BASELINE;
  } catch (error) {
    console.warn('Failed to get accounting baseline from Firestore, using default or local:', error);
    try {
      const local = localStorage.getItem('sat_accounting_baseline');
      if (local) return { ...DEFAULT_ACCOUNTING_BASELINE, ...JSON.parse(local) };
    } catch (e) {}
    return DEFAULT_ACCOUNTING_BASELINE;
  }
}

export function subscribeToAccountingBaselineSettings(callback: (settings: AccountingBaselineSettings) => void): Unsubscribe {
  if (!auth?.currentUser) return () => {};
  const docRef = doc(db, 'settings', 'accountingBaseline');
  return onSnapshot(docRef, (docSnap) => {
    if (docSnap.exists()) {
      const data = { ...DEFAULT_ACCOUNTING_BASELINE, ...docSnap.data() } as AccountingBaselineSettings;
      try { localStorage.setItem('sat_accounting_baseline', JSON.stringify(data)); } catch (e) {}
      callback(data);
    } else {
      callback(DEFAULT_ACCOUNTING_BASELINE);
    }
  }, (error) => {
    console.warn('Accounting baseline subscription warning:', error);
    callback(DEFAULT_ACCOUNTING_BASELINE);
  });
}

export async function saveAccountingBaselineSettings(settings: Partial<AccountingBaselineSettings>): Promise<void> {
  const payload = {
    ...DEFAULT_ACCOUNTING_BASELINE,
    ...settings,
    updatedAt: Date.now()
  };
  try {
    localStorage.setItem('sat_accounting_baseline', JSON.stringify(payload));
  } catch (e) {}

  try {
    const docRef = doc(db, 'settings', 'accountingBaseline');
    await setDoc(docRef, sanitizeData(payload), { merge: true });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'settings/accountingBaseline');
  }
}

// --- 4.2 Direct Cash In & Cash Out Transactions ---
export async function getCashTransactions(): Promise<CashTransaction[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'cashTransactions');
    const q = query(colRef, orderBy('timestamp', 'desc'), limit(200));
    const snapshot = await getDocs(q);
    const list: CashTransaction[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...docSnap.data() } as CashTransaction);
    });
    return list;
  } catch (error) {
    console.warn('Error fetching cashTransactions:', error);
    return [];
  }
}

export function subscribeToCashTransactions(callback: (list: CashTransaction[]) => void): Unsubscribe {
  if (!auth?.currentUser) return () => {};
  const colRef = collection(db, 'cashTransactions');
  const q = query(colRef, orderBy('timestamp', 'desc'), limit(200));
  return onSnapshot(q, (snapshot) => {
    const list: CashTransaction[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...docSnap.data() } as CashTransaction);
    });
    callback(list);
  }, (error) => {
    console.warn('CashTransactions subscription error:', error);
    callback([]);
  });
}

export async function addCashTransaction(data: Omit<CashTransaction, 'id'>): Promise<string> {
  try {
    const colRef = collection(db, 'cashTransactions');
    const docRef = await addDoc(colRef, sanitizeData({
      ...data,
      timestamp: data.timestamp || Date.now()
    }));
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'cashTransactions');
  }
}

export async function deleteCashTransaction(id: string): Promise<void> {
  try {
    const docRef = doc(db, 'cashTransactions', id);
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `cashTransactions/${id}`);
  }
}


export async function getCashReconciliations(): Promise<CashReconciliation[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'cashReconciliations');
    const q = query(colRef, orderBy('createdAt', 'desc'), limit(50));
    const snapshot = await getDocs(q);
    const list: CashReconciliation[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...docSnap.data() } as CashReconciliation);
    });
    return list;
  } catch (error) {
    console.warn('Error fetching cashReconciliations:', error);
    return [];
  }
}

export function subscribeToCashReconciliations(callback: (recs: CashReconciliation[]) => void): Unsubscribe {
  if (!auth?.currentUser) return () => {};
  const colRef = collection(db, 'cashReconciliations');
  const q = query(colRef, orderBy('createdAt', 'desc'), limit(50));
  return onSnapshot(q, (snapshot) => {
    const list: CashReconciliation[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...docSnap.data() } as CashReconciliation);
    });
    callback(list);
  }, (error) => {
    console.warn('Cash reconciliations subscription error:', error);
  });
}

export async function addCashReconciliation(data: Omit<CashReconciliation, 'id'>): Promise<string> {
  try {
    const colRef = collection(db, 'cashReconciliations');
    const docRef = await addDoc(colRef, sanitizeData({
      ...data,
      createdAt: data.createdAt || Date.now()
    }));
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'cashReconciliations');
  }
}

// --- 5. Other Receivables Tracker ---
export async function getOtherReceivables(): Promise<OtherReceivable[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'otherReceivables');
    const q = query(colRef, orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    const list: OtherReceivable[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...docSnap.data() } as OtherReceivable);
    });
    return list;
  } catch (error) {
    console.warn('Error fetching otherReceivables:', error);
    return [];
  }
}

export function subscribeToOtherReceivables(callback: (list: OtherReceivable[]) => void): Unsubscribe {
  if (!auth?.currentUser) return () => {};
  const colRef = collection(db, 'otherReceivables');
  const q = query(colRef, orderBy('createdAt', 'desc'));
  return onSnapshot(q, (snapshot) => {
    const list: OtherReceivable[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...docSnap.data() } as OtherReceivable);
    });
    callback(list);
  }, (error) => {
    console.warn('OtherReceivables subscription error:', error);
  });
}

export async function addOtherReceivable(data: Omit<OtherReceivable, 'id'>): Promise<string> {
  try {
    const colRef = collection(db, 'otherReceivables');
    const docRef = await addDoc(colRef, sanitizeData({
      ...data,
      createdAt: data.createdAt || Date.now()
    }));
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'otherReceivables');
  }
}

export async function updateOtherReceivable(id: string, data: Partial<OtherReceivable>): Promise<void> {
  try {
    const docRef = doc(db, 'otherReceivables', id);
    await updateDoc(docRef, sanitizeData(data));
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `otherReceivables/${id}`);
  }
}

export async function deleteOtherReceivable(id: string): Promise<void> {
  try {
    const docRef = doc(db, 'otherReceivables', id);
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `otherReceivables/${id}`);
  }
}

// --- 6. Payment Platform Balance Tracker ---
export async function getPaymentPlatformLedger(): Promise<PaymentPlatformLedger[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'paymentPlatformLedger');
    const q = query(colRef, orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    const list: PaymentPlatformLedger[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...docSnap.data() } as PaymentPlatformLedger);
    });
    return list;
  } catch (error) {
    console.warn('Error fetching paymentPlatformLedger:', error);
    return [];
  }
}

export function subscribeToPaymentPlatformLedger(callback: (list: PaymentPlatformLedger[]) => void): Unsubscribe {
  if (!auth?.currentUser) return () => {};
  const colRef = collection(db, 'paymentPlatformLedger');
  const q = query(colRef, orderBy('createdAt', 'desc'));
  return onSnapshot(q, (snapshot) => {
    const list: PaymentPlatformLedger[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...docSnap.data() } as PaymentPlatformLedger);
    });
    callback(list);
  }, (error) => {
    console.warn('PaymentPlatformLedger subscription error:', error);
  });
}

export async function addPaymentPlatformEntry(data: Omit<PaymentPlatformLedger, 'id'>): Promise<string> {
  try {
    const colRef = collection(db, 'paymentPlatformLedger');
    const docRef = await addDoc(colRef, sanitizeData({
      ...data,
      createdAt: data.createdAt || Date.now()
    }));
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'paymentPlatformLedger');
  }
}

export async function updatePaymentPlatformEntry(id: string, data: Partial<PaymentPlatformLedger>): Promise<void> {
  try {
    const docRef = doc(db, 'paymentPlatformLedger', id);
    await updateDoc(docRef, sanitizeData(data));
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `paymentPlatformLedger/${id}`);
  }
}

export async function deletePaymentPlatformEntry(id: string): Promise<void> {
  try {
    const docRef = doc(db, 'paymentPlatformLedger', id);
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `paymentPlatformLedger/${id}`);
  }
}

// --- 7. Import / Shipping Costs Tracker ---
export async function getImportShippingCosts(): Promise<ImportShippingCost[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'importShippingCosts');
    const q = query(colRef, orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    const list: ImportShippingCost[] = [];
    snapshot.forEach(docSnap => {
      const data = docSnap.data();
      list.push({ 
        id: docSnap.id, 
        ...data,
        amount: Number(data.totalCost) || Number(data.amount) || 0
      } as unknown as ImportShippingCost);
    });
    return list;
  } catch (error) {
    console.warn('Error fetching importShippingCosts:', error);
    return [];
  }
}

// Aliases for dashboard & accounting compatibility
export const getImportShippingRecords = getImportShippingCosts;
export const getPaymentPlatformEntries = getPaymentPlatformLedger;

export async function getStockPurchases(): Promise<any[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'stockPurchases');
    const snapshot = await getDocs(colRef);
    if (!snapshot.empty) {
      const list: any[] = [];
      snapshot.forEach(docSnap => list.push({ id: docSnap.id, ...docSnap.data() }));
      return list;
    }
    return await getSupplierPayments();
  } catch {
    return await getSupplierPayments();
  }
}

export function subscribeToImportShippingCosts(callback: (list: ImportShippingCost[]) => void): Unsubscribe {
  if (!auth?.currentUser) return () => {};
  const colRef = collection(db, 'importShippingCosts');
  const q = query(colRef, orderBy('createdAt', 'desc'));
  return onSnapshot(q, (snapshot) => {
    const list: ImportShippingCost[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...docSnap.data() } as ImportShippingCost);
    });
    callback(list);
  }, (error) => {
    console.warn('ImportShippingCosts subscription error:', error);
  });
}

export async function addImportShippingCost(data: Omit<ImportShippingCost, 'id'>): Promise<string> {
  try {
    const colRef = collection(db, 'importShippingCosts');
    const docRef = await addDoc(colRef, sanitizeData({
      ...data,
      createdAt: data.createdAt || Date.now()
    }));
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'importShippingCosts');
  }
}

export async function updateImportShippingCost(id: string, data: Partial<ImportShippingCost>): Promise<void> {
  try {
    const docRef = doc(db, 'importShippingCosts', id);
    await updateDoc(docRef, sanitizeData(data));
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `importShippingCosts/${id}`);
  }
}

export async function deleteImportShippingCost(id: string): Promise<void> {
  try {
    const docRef = doc(db, 'importShippingCosts', id);
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `importShippingCosts/${id}`);
  }
}

export async function clearAllAccountingData(includeExpenses: boolean = true): Promise<void> {
  const collectionsToClear = [
    'investments',
    'companyPurchases',
    'companyLosses',
    'otherReceivables',
    'paymentPlatformLedger',
    'importShippingCosts',
    'cashReconciliations'
  ];

  if (includeExpenses) {
    collectionsToClear.push('expenses');
  }
  collectionsToClear.push('accountingVouchers');
  collectionsToClear.push('chartOfAccounts');

  for (const colName of collectionsToClear) {
    try {
      const colRef = collection(db, colName);
      const snapshot = await getDocs(colRef);
      const deletePromises = snapshot.docs.map(docSnap => deleteDoc(doc(db, colName, docSnap.id)));
      await Promise.all(deletePromises);
    } catch (err) {
      console.warn(`Error clearing collection ${colName}:`, err);
    }
  }

  try {
    await setCashBalanceSettings({
      openingBalance: 0,
      lastReconciledAmount: 0,
      lastReconciledAt: undefined,
      reconciledBy: undefined
    });
  } catch (err) {
    console.warn('Error resetting cash balance settings:', err);
  }
}

// --- 8. Chart of Accounts Services ---
export const DEFAULT_CHART_OF_ACCOUNTS: Omit<ChartOfAccount, 'id'>[] = [
  // Assets (1000 - 1999)
  { code: '1010', name: 'নগদ ক্যাশ (Cash in Hand)', category: 'Asset', subType: 'Current Asset', description: 'মূল ক্যাশ ড্রয়ার ও তরল অর্থ', isSystem: true, balance: 0 },
  { code: '1020', name: 'বিকাশ মার্চেন্ট / এজেন্ট (bKash Balance)', category: 'Asset', subType: 'Current Asset', description: 'বিকাশ ওয়ালেট ও মার্চেন্ট ব্যালেন্স', isSystem: true, balance: 0 },
  { code: '1030', name: 'নগদ ওয়ালেট (Nagad Balance)', category: 'Asset', subType: 'Current Asset', description: 'নগদ একাউন্ট জমা', isSystem: true, balance: 0 },
  { code: '1040', name: 'ব্যাংক হিসাব (Primary Bank Account)', category: 'Asset', subType: 'Current Asset', description: 'মূল ব্যাংক চলতি / সঞ্চয়ী হিসাব', isSystem: true, balance: 0 },
  { code: '1100', name: 'পণ্য স্টক মূল্য (Inventory / Stock Asset)', category: 'Asset', subType: 'Current Asset', description: 'গুদাম ও শো-রুমের বর্তমান মজুদ পণ্যের ক্রয়মূল্য', isSystem: true, balance: 0 },
  { code: '1200', name: 'গ্রাহকের নিকট বাকি (Accounts Receivable / Dues)', category: 'Asset', subType: 'Current Asset', description: 'অর্ডার ও ইনভয়েস হতে প্রাপ্তব্য টাকা', isSystem: true, balance: 0 },
  { code: '1300', name: 'অগ্রিম ও জামানত (Advances & Deposits)', category: 'Asset', subType: 'Current Asset', description: 'দোকান জামানত ও স্টাফ অগ্রিম', isSystem: true, balance: 0 },
  { code: '1500', name: 'অফিস যন্ত্রপাতি ও কম্পিউটার (Equipment & Gadgets)', category: 'Asset', subType: 'Fixed Asset', description: 'ল্যাপটপ, প্রিন্টার, সিসিটিভি ইত্যাদি', isSystem: true, balance: 0 },

  // Liabilities (2000 - 2999)
  { code: '2010', name: 'সাপ্লায়ার দেনা (Accounts Payable / Supplier Dues)', category: 'Liability', subType: 'Current Liability', description: 'মহাজন ও ভেন্ডারদের কাছে বাকি ক্রয়মূল্য', isSystem: true, balance: 0 },
  { code: '2020', name: 'গ্রাহকের অগ্রিম জমা (Customer Advance Payments)', category: 'Liability', subType: 'Current Liability', description: 'অর্ডারের বুকিং বা অগ্রিম কিস্তি', isSystem: true, balance: 0 },
  { code: '2100', name: 'স্বল্পমেয়াদী ঋণ (Short-term Borrowings)', category: 'Liability', subType: 'Current Liability', description: 'ব্যবসায়িক বা ব্যক্তিগত ঋণ', isSystem: true, balance: 0 },

  // Equity (3000 - 3999)
  { code: '3010', name: 'মালিকের মূলধন (Owner Initial Capital / Equity)', category: 'Equity', subType: 'Equity', description: 'প্রারম্ভিক মূলধন বিনিয়োগ', isSystem: true, balance: 0 },
  { code: '3020', name: 'মালিকের উত্তোলন (Owner Drawings)', category: 'Equity', subType: 'Equity', description: 'ব্যবসা থেকে ব্যক্তিগত উত্তোলন', isSystem: true, balance: 0 },
  { code: '3030', name: 'সংরক্ষিত লাভ (Retained Earnings)', category: 'Equity', subType: 'Equity', description: 'পূর্ববর্তী মুনাফা সঞ্চিতি', isSystem: true, balance: 0 },

  // Revenue (4000 - 4999)
  { code: '4010', name: 'পণ্য বিক্রয় আয় (Sales Revenue)', category: 'Revenue', subType: 'Operating Revenue', description: 'গ্যাজেট ও এক্সেসরিজ সরাসরি ও অনলাইন বিক্রয়', isSystem: true, balance: 0 },
  { code: '4020', name: 'ডেলিভারি চার্জ আয় (Delivery Fee Collected)', category: 'Revenue', subType: 'Operating Revenue', description: 'গ্রাহকদের নিকট থেকে সংগৃহীত কুরিয়ার চার্জ', isSystem: true, balance: 0 },
  { code: '4090', name: 'অন্যান্য ব্যবসায়িক আয় (Other Revenue)', category: 'Revenue', subType: 'Non-Operating Revenue', description: 'কমিশন, ক্যাশব্যাক ও বিবিধ আয়', isSystem: true, balance: 0 },

  // Expenses (5000 - 5999)
  { code: '5010', name: 'বিক্রিত পণ্যের ক্রয়মূল্য (Cost of Goods Sold - COGS)', category: 'Expense', subType: 'Direct Cost', description: 'পণ্য কেনা ও কার্যাবলি খরচ', isSystem: true, balance: 0 },
  { code: '5020', name: 'কুরিয়ার ও শিপিং খরচ (Courier & Shipping Expense)', category: 'Expense', subType: 'Direct Cost', description: 'Steadfast, CarryBee, পেপারফ্লাই বিল', isSystem: true, balance: 0 },
  { code: '5030', name: 'প্যাকেজিং খরচ (Packaging & Boxes)', category: 'Expense', subType: 'Direct Cost', description: 'বক্স, বাবল র‍্যাপ, টেপ ও স্টিকার', isSystem: true, balance: 0 },
  { code: '5110', name: 'বিজ্ঞাপন ও প্রমোশন (Meta/Facebook Ads & Marketing)', category: 'Expense', subType: 'Operating Expense', description: 'ফেসবুক বুস্টিং, টিকটক অ্যাড ও ব্যানার', isSystem: true, balance: 0 },
  { code: '5120', name: 'দোকান / গোডাউন ভাড়া (Rent & Utilities)', category: 'Expense', subType: 'Operating Expense', description: 'অফিস ও স্টোর স্পেস ভাড়া', isSystem: true, balance: 0 },
  { code: '5130', name: 'স্টাফ বেতন ও ভাতা (Staff Salaries & Allowance)', category: 'Expense', subType: 'Operating Expense', description: 'টিম মেম্বারদের মাসিক বেতন', isSystem: true, balance: 0 },
  { code: '5140', name: 'বিদ্যুৎ, ইন্টারনেট ও মোবাইল বিল (Utilities & Telecom)', category: 'Expense', subType: 'Operating Expense', description: 'ওয়াইফাই, বিদ্যুৎ ও সিম বিল', isSystem: true, balance: 0 },
  { code: '5150', name: 'গেটওয়ে ও ব্যাংক চার্জ (MFS & Gateway Fee)', category: 'Expense', subType: 'Financial Expense', description: 'বিকাশ ও ব্যাংক লেনদেন ফি (১.৫%-১.৮%)', isSystem: true, balance: 0 },
  { code: '5190', name: 'পণ্য ক্ষতি ও অপচয় (Loss & Damages)', category: 'Expense', subType: 'Other Expense', description: 'ভাঙা, নষ্ট বা হারানো মালপত্র', isSystem: true, balance: 0 },
];

export async function getChartOfAccounts(): Promise<ChartOfAccount[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'chartOfAccounts');
    const q = query(colRef, orderBy('code', 'asc'));
    const snapshot = await getDocs(q);
    const accounts: ChartOfAccount[] = [];
    snapshot.forEach(docSnap => {
      accounts.push({ id: docSnap.id, ...docSnap.data() } as ChartOfAccount);
    });
    return accounts;
  } catch (error) {
    console.warn('Failed to fetch chart of accounts:', error);
    return [];
  }
}

export function subscribeToChartOfAccounts(callback: (accounts: ChartOfAccount[]) => void): Unsubscribe {
  if (!auth?.currentUser) return () => {};
  const colRef = collection(db, 'chartOfAccounts');
  const q = query(colRef, orderBy('code', 'asc'));
  return onSnapshot(q, (snapshot) => {
    const accounts: ChartOfAccount[] = [];
    snapshot.forEach(docSnap => {
      accounts.push({ id: docSnap.id, ...docSnap.data() } as ChartOfAccount);
    });
    callback(accounts);
  }, (error) => {
    console.warn('Chart of accounts subscription error:', error);
  });
}

export async function addChartOfAccount(data: Omit<ChartOfAccount, 'id'>): Promise<string> {
  try {
    const colRef = collection(db, 'chartOfAccounts');
    const docRef = await addDoc(colRef, sanitizeData(data));
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'chartOfAccounts');
  }
}

export async function updateChartOfAccount(id: string, data: Partial<ChartOfAccount>): Promise<void> {
  try {
    const docRef = doc(db, 'chartOfAccounts', id);
    await updateDoc(docRef, sanitizeData(data));
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `chartOfAccounts/${id}`);
  }
}

export async function deleteChartOfAccount(id: string): Promise<void> {
  try {
    const docRef = doc(db, 'chartOfAccounts', id);
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `chartOfAccounts/${id}`);
  }
}

// --- 9. Accounting Vouchers / Journal Entries ---
export async function getAccountingVouchers(): Promise<AccountingVoucher[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'accountingVouchers');
    const q = query(colRef, orderBy('createdAt', 'desc'), limit(200));
    const snapshot = await getDocs(q);
    const vouchers: AccountingVoucher[] = [];
    snapshot.forEach(docSnap => {
      vouchers.push({ id: docSnap.id, ...docSnap.data() } as AccountingVoucher);
    });
    return vouchers;
  } catch (error) {
    console.warn('Failed to fetch accounting vouchers:', error);
    return [];
  }
}

export function subscribeToAccountingVouchers(callback: (vouchers: AccountingVoucher[]) => void): Unsubscribe {
  if (!auth?.currentUser) return () => {};
  const colRef = collection(db, 'accountingVouchers');
  const q = query(colRef, orderBy('createdAt', 'desc'), limit(200));
  return onSnapshot(q, (snapshot) => {
    const vouchers: AccountingVoucher[] = [];
    snapshot.forEach(docSnap => {
      vouchers.push({ id: docSnap.id, ...docSnap.data() } as AccountingVoucher);
    });
    callback(vouchers);
  }, (error) => {
    console.warn('Accounting vouchers subscription error:', error);
  });
}

export async function addAccountingVoucher(data: Omit<AccountingVoucher, 'id'>): Promise<string> {
  try {
    const colRef = collection(db, 'accountingVouchers');
    const docRef = await addDoc(colRef, sanitizeData({
      ...data,
      createdAt: data.createdAt || Date.now()
    }));
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'accountingVouchers');
  }
}

export async function deleteAccountingVoucher(id: string): Promise<void> {
  try {
    const docRef = doc(db, 'accountingVouchers', id);
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `accountingVouchers/${id}`);
  }
}




export async function addLoginHistory(userId: string, record: { timestamp: number, userAgent: string, platform: string, status: string }): Promise<void> {
  if (!auth?.currentUser) return;
  const targetUid = userId === auth.currentUser.uid ? userId : auth.currentUser.uid;
  try {
    const colRef = collection(db, 'users', targetUid, 'loginHistory');
    await addDoc(colRef, record);
    
    // Limit to 20 records
    const q = query(colRef, orderBy('timestamp', 'desc'));
    const snapshot = await getDocs(q);
    if (snapshot.size > 20) {
        const batch = writeBatch(db);
        snapshot.docs.slice(20).forEach(doc => batch.delete(doc.ref));
        await batch.commit();
    }
  } catch (e) {
    console.warn('addLoginHistory notice:', e);
  }
}

export async function getLoginHistory(userId: string, limitCount: number = 20): Promise<any[]> {
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'users', userId, 'loginHistory');
    const q = query(colRef, orderBy('timestamp', 'desc'), limit(limitCount));
    const snapshot = await getDocs(q);
    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
  } catch (e) {
    console.warn('getLoginHistory notice:', e);
    return [];
  }
}

export async function revokeAllSessions(userId: string): Promise<void> {
  try {
    const revokedAt = Date.now();
    await updateUserProfile(userId, { sessionsRevokedAt: revokedAt });
    try {
      localStorage.setItem('sat_session_started_at', String(revokedAt));
    } catch {}
  } catch (e) {
    console.error('revokeAllSessions error:', e);
    throw e;
  }
}
