import { 
  collection, 
  doc, 
  documentId,
  getDoc, 
  getDocs, 
  getDocsFromCache,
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
  startAfter,
  getCountFromServer,
  getAggregateFromServer,
  sum,
  count,
  onSnapshot,
  Unsubscribe,
  arrayUnion,
  increment,
  QueryDocumentSnapshot,
  DocumentData,
  isBreakerOrQuotaStopError,
} from './meteredFirestore';
import { pushProductToReseller } from '../services/resellerSync';
import { normalizeProductImages } from '../utils/productImageUpload';
import { db, auth } from './config';
import { perfTrackRead, perfTrackWrite, perfTrackListener } from '../utils/perfLogger';
import { triggerPublicTrackingSync } from './trackingSyncBridge';
import { getDhakaDayEndMs, getDhakaDayStartMs, getDhakaIsoDate } from '../utils/dhakaDate';
import {
  getRegistrySubBrandsSync,
  isLegacySatCode,
  normalizeSubBrandCode,
} from '../utils/subBrands';
import type { FinAccount, FinLedgerEntry, FinSettings, OrderPaymentHistory } from '../types';
import { assertBalancedLines, buildReversalLines, extractAccountIdsFromLines } from '../finance/chartOfAccounts';
import { FIN_COLLECTIONS, getDefaultFinSettings, getFinSettings, invalidateFinCache } from '../finance/finDb';
import {
  createSummaryMutableState,
  getFinSummaryDailyRef,
  readFinSummaryRefsInTransaction,
  writeFinSummaryStateInTransaction,
} from '../finance/finSummary';
import { roundMoney2 } from '../finance/format';
import {
  buildOrderPaymentLines,
  buildOrderSaleRecognitionLines,
  computeOrderCogsTotal,
  computeOrderCourierFeeActual,
  computeOrderDeliveryBilled,
  getOrderPaymentLedgerId,
  getOrderPaymentReversalLedgerId,
  getOrderSaleLedgerId,
  getOrderSaleReversalLedgerId,
  isCodPaymentMethod,
  isStatusAtOrPastRecognition,
  normalizeFinSettingsDoc,
  resolveFinAccountIdForPaymentMethod,
  resolveFinCourierFromOrder,
  writeLedgerEntryInTransaction,
} from '../finance/salesPosting';
import { buildPaymentTxnLockId, normalizePaymentTxnRef } from '../preOrders/constants';
import {
  isOrderConfirmedForDashboard,
  isOrderReturnedForDashboard,
  readDashboardInventoryInTxn,
  readDashboardSalesDailyInTxn,
  writeDashboardInventoryDeltaInTxn,
  writeDashboardSalesDailyDeltaInTxn,
  type ProductChangePair,
} from './dashboardSummary';
import {
  sanitizeData,
  OperationType,
  localStore,
  dbCache,
  isQuotaErrorMessage,
  handleFirestoreError,
  getPrivateEmploymentInfo,
  updatePrivateEmploymentInfo,
  PERMANENT_SUPERADMIN_EMAIL,
  isPermanentSuperAdminEmail,
  ensurePermanentSuperAdminProfile,
  getUserProfile,
  getPendingApprovalUsers,
  findUserProfileByEmail,
  deleteUserProfile,
  createUserProfile,
  initializeUser,
  updateUserProfile,
  getCompanySettings,
  saveCompanySettings,
  addLoginHistory,
  getLoginHistory,
  revokeAllSessions,
  FORBIDDEN_PASSWORD_FIELDS,
  stripPasswordFields,
  purgeStoredPasswordsFromFirestore,
  type PasswordPurgeResult,
} from './sessionProfile';
import {
  MAX_VARIANTS_PER_PRODUCT,
  buildVariantUniquenessKey,
  getVariantAvailableStock,
  getProductAvailableStock,
  normalizeAttributeCompareKey,
  normalizeAttributeName,
  resolveVariantCostPrice,
  resolveVariantReorderThreshold,
  resolveVariantSellingPrice,
} from '../utils/productVariants';

export {
  sanitizeData,
  OperationType,
  localStore,
  dbCache,
  isQuotaErrorMessage,
  handleFirestoreError,
  getPrivateEmploymentInfo,
  updatePrivateEmploymentInfo,
  PERMANENT_SUPERADMIN_EMAIL,
  isPermanentSuperAdminEmail,
  ensurePermanentSuperAdminProfile,
  getUserProfile,
  getPendingApprovalUsers,
  findUserProfileByEmail,
  deleteUserProfile,
  createUserProfile,
  initializeUser,
  updateUserProfile,
  getCompanySettings,
  saveCompanySettings,
  addLoginHistory,
  getLoginHistory,
  revokeAllSessions,
  FORBIDDEN_PASSWORD_FIELDS,
  stripPasswordFields,
  purgeStoredPasswordsFromFirestore,
  type PasswordPurgeResult,
  getVariantAvailableStock,
  getProductAvailableStock,
};
import { 
  UserProfile, 
  Product, 
  StockLog, 
  Category, 
  Brand, 
  CompanySettings, 
  Variant,
  Customer,
  Order,
  OrderItem,
  StockLogType,
  OrderStatus,
  Invoice,
  PaymentStatus,
  ProductColor,
  ProductModel,
  Supplier,
  SupplierPayment,
  AppNotification,
  Branch,
  AuditLog,
} from '../types';

// (Core session/profile helpers extracted to ./sessionProfile and re-exported above)

const REF_DATA_TTL_MS = 30 * 60 * 1000; // 30 minutes
const DIRECTORY_TTL_MS = 15 * 60 * 1000; // 15 minutes
const TXN_PAGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const NOTIF_TTL_MS = 3 * 60 * 1000; // 3 minutes

const dbInFlightRequests = new Map<string, Promise<any>>();
function dedupeDbRead<T>(key: string, fn: () => Promise<T>, bypass: boolean = false): Promise<T> {
  if (bypass) return fn();
  const existing = dbInFlightRequests.get(key);
  if (existing) return existing as Promise<T>;
  const promise = fn().finally(() => {
    if (dbInFlightRequests.get(key) === promise) {
      dbInFlightRequests.delete(key);
    }
  });
  dbInFlightRequests.set(key, promise);
  return promise;
}

async function getDocsCacheFirstWhenSynced(
  q: any,
  syncKey: string,
  maxAgeMs: number,
  forceRefresh: boolean = false,
  minExpectedCount?: number
) {
  if (!forceRefresh && localStore.isSyncFresh(syncKey, maxAgeMs)) {
    try {
      const cachedSnap = await getDocsFromCache(q);
      if (
        cachedSnap &&
        !cachedSnap.empty &&
        (minExpectedCount === undefined || cachedSnap.size >= minExpectedCount || cachedSnap.size > 0)
      ) {
        return cachedSnap;
      }
    } catch {
      // Cache empty or query unsupported from cache; fall through to server
    }
  }
  const serverSnap = await getDocs(q);
  localStore.markSynced(syncKey);
  return serverSnap;
}

export async function getAllUsers(forceRefresh: boolean = false): Promise<UserProfile[]> {
  if (!forceRefresh && dbCache.users) return dbCache.users;
  const freshCached = !forceRefresh ? localStore.getFresh<UserProfile[]>('all_users', DIRECTORY_TTL_MS) : null;
  if (freshCached) {
    dbCache.users = freshCached;
    return freshCached;
  }
  const cached = localStore.get<UserProfile[]>('all_users');
  if (!auth?.currentUser) return cached || [];
  return dedupeDbRead(`getAllUsers`, async () => {
    try {
      const colRef = collection(db, 'users');
      const q = query(colRef, limit(250));
      const querySnapshot = await getDocsCacheFirstWhenSynced(q, 'all_users', DIRECTORY_TTL_MS, forceRefresh);
      if (!querySnapshot?.metadata?.fromCache) {
        perfTrackRead('users/getAllUsers', querySnapshot.size || 1);
      }
      const users: UserProfile[] = [];
      querySnapshot.forEach((doc) => {
        const data = doc.data();
        users.push(stripPasswordFields({ id: doc.id, ...(data as any) } as UserProfile));
      });
      dbCache.users = users;
      localStore.set('all_users', users);
      return users;
    } catch (error: any) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('getAllUsers failed, returning local cache:', error);
      if (cached) {
        dbCache.users = cached;
        return cached;
      }
      return [];
    }
  }, forceRefresh);
}



export function subscribeToUsers(callback: (users: UserProfile[]) => void): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'users');
    const q = query(colRef, limit(250));
    const releaseListener = perfTrackListener('users/subscribe');
    const unsubscribe = onSnapshot(q, (querySnapshot) => {
      if (!querySnapshot?.metadata?.fromCache) {
        perfTrackRead('users/snapshot', querySnapshot.docChanges().length || 1);
      }
      const users: UserProfile[] = [];
      querySnapshot.forEach((doc) => {
        const data = doc.data();
        users.push(stripPasswordFields({ id: doc.id, ...(data as any) } as UserProfile));
      });
      dbCache.users = users;
      localStore.set('all_users', users);
      callback(users);
    }, (error) => {
      console.warn('subscribeToUsers listener error:', error);
      if (!isBreakerOrQuotaStopError(error)) {
        getAllUsers().then(callback).catch(() => {});
      }
    });
    return () => {
      releaseListener();
      unsubscribe();
    };
  } catch (err) {
    console.warn('Failed to attach subscribeToUsers:', err);
    if (!isBreakerOrQuotaStopError(err)) {
      getAllUsers().then(callback).catch(() => {});
    }
    return () => {};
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
// CATEGORY CRUD
// ==========================================

export async function getCategories(forceRefresh: boolean = false): Promise<Category[]> {
  if (!forceRefresh && dbCache.categories) return dbCache.categories;
  const freshCached = !forceRefresh ? localStore.getFresh<Category[]>('categories', REF_DATA_TTL_MS) : null;
  if (freshCached) {
    dbCache.categories = freshCached;
    return freshCached;
  }
  const cached = localStore.get<Category[]>('categories');
  if (!auth?.currentUser) return cached || [];
  return dedupeDbRead('getCategories', async () => {
    try {
      const colRef = collection(db, 'categories');
      const querySnapshot = await getDocsCacheFirstWhenSynced(query(colRef, limit(300)), 'categories', REF_DATA_TTL_MS, forceRefresh);
      if (!querySnapshot?.metadata?.fromCache) {
        perfTrackRead('categories/getCategories', querySnapshot.size || 1);
      }
      const categories: Category[] = [];
      querySnapshot.forEach((doc) => {
        categories.push({ id: doc.id, ...(doc.data() as any) } as Category);
      });
      dbCache.categories = categories;
      localStore.set('categories', categories);
      return categories;
    } catch (error: any) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('Error fetching categories, falling back to local storage:', error);
      return cached || [];
    }
  }, forceRefresh);
}

export function subscribeToCategories(callback: (categories: Category[]) => void): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'categories');
    const q = query(colRef, limit(300));
    const releaseListener = perfTrackListener('categories/subscribe');
    const unsubscribe = onSnapshot(q, (querySnapshot) => {
      if (!querySnapshot?.metadata?.fromCache) {
        perfTrackRead('categories/snapshot', querySnapshot.docChanges().length || 1);
      }
      const categories: Category[] = [];
      querySnapshot.forEach((doc) => {
        categories.push({ id: doc.id, ...(doc.data() as any) } as Category);
      });
      dbCache.categories = categories;
      localStore.set('categories', categories);
      callback(categories);
    }, (error) => {
      console.warn('subscribeToCategories listener notice:', error);
      if (!isBreakerOrQuotaStopError(error)) {
        getCategories().then(callback).catch(() => {});
      }
    });
    return () => {
      releaseListener();
      unsubscribe();
    };
  } catch (err) {
    console.warn('Failed to attach subscribeToCategories:', err);
    if (!isBreakerOrQuotaStopError(err)) {
      getCategories().then(callback).catch(() => {});
    }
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

export async function getBrands(forceRefresh: boolean = false): Promise<Brand[]> {
  if (!forceRefresh && dbCache.brands) return dbCache.brands;
  const freshCached = !forceRefresh ? localStore.getFresh<Brand[]>('brands', REF_DATA_TTL_MS) : null;
  if (freshCached) {
    dbCache.brands = freshCached;
    return freshCached;
  }
  const cached = localStore.get<Brand[]>('brands');
  if (!auth?.currentUser) return cached || [];
  return dedupeDbRead('getBrands', async () => {
    try {
      const colRef = collection(db, 'brands');
      const querySnapshot = await getDocsCacheFirstWhenSynced(query(colRef, limit(300)), 'brands', REF_DATA_TTL_MS, forceRefresh);
      if (!querySnapshot?.metadata?.fromCache) {
        perfTrackRead('brands/getBrands', querySnapshot.size || 1);
      }
      const brands: Brand[] = [];
      querySnapshot.forEach((doc) => {
        brands.push({ id: doc.id, ...(doc.data() as any) } as Brand);
      });
      dbCache.brands = brands;
      localStore.set('brands', brands);
      return brands;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('Error fetching brands, returning empty:', error);
      return cached || [];
    }
  }, forceRefresh);
}

export function subscribeToBrands(callback: (brands: Brand[]) => void): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'brands');
    const q = query(colRef, limit(300));
    const releaseListener = perfTrackListener('brands/subscribe');
    const unsubscribe = onSnapshot(q, (querySnapshot) => {
      if (!querySnapshot?.metadata?.fromCache) {
        perfTrackRead('brands/snapshot', querySnapshot.docChanges().length || 1);
      }
      const brands: Brand[] = [];
      querySnapshot.forEach((doc) => {
        brands.push({ id: doc.id, ...(doc.data() as any) } as Brand);
      });
      dbCache.brands = brands;
      localStore.set('brands', brands);
      callback(brands);
    }, (error) => {
      console.warn('subscribeToBrands listener notice:', error);
      if (!isBreakerOrQuotaStopError(error)) {
        getBrands().then(callback).catch(() => {});
      }
    });
    return () => {
      releaseListener();
      unsubscribe();
    };
  } catch (err) {
    console.warn('Failed to attach subscribeToBrands:', err);
    if (!isBreakerOrQuotaStopError(err)) {
      getBrands().then(callback).catch(() => {});
    }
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
export async function getProductColors(forceRefresh: boolean = false): Promise<ProductColor[]> {
  if (!forceRefresh && dbCache.colors) return dbCache.colors;
  const freshCached = !forceRefresh ? localStore.getFresh<ProductColor[]>('product_colors', REF_DATA_TTL_MS) : null;
  if (freshCached) {
    dbCache.colors = freshCached;
    return freshCached;
  }
  const cached = localStore.get<ProductColor[]>('product_colors');
  if (!auth?.currentUser) return cached || [];
  return dedupeDbRead('getProductColors', async () => {
    try {
      const colRef = collection(db, 'productColors');
      const querySnapshot = await getDocsCacheFirstWhenSynced(query(colRef, limit(300)), 'product_colors', REF_DATA_TTL_MS, forceRefresh);
      if (!querySnapshot?.metadata?.fromCache) {
        perfTrackRead('productColors/get', querySnapshot.size || 1);
      }
      const colors: ProductColor[] = [];
      querySnapshot.forEach((doc) => {
        colors.push({ id: doc.id, ...(doc.data() as any) } as ProductColor);
      });
      dbCache.colors = colors;
      localStore.set('product_colors', colors);
      return colors;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('Error fetching colors, returning empty:', error);
      return cached || [];
    }
  }, forceRefresh);
}

export function subscribeToProductColors(callback: (colors: ProductColor[]) => void): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'productColors');
    const q = query(colRef, limit(300));
    const releaseListener = perfTrackListener('productColors/subscribe');
    const unsubscribe = onSnapshot(q, (querySnapshot) => {
      if (!querySnapshot?.metadata?.fromCache) {
        perfTrackRead('productColors/snapshot', querySnapshot.docChanges().length || 1);
      }
      const colors: ProductColor[] = [];
      querySnapshot.forEach((doc) => {
        colors.push({ id: doc.id, ...(doc.data() as any) } as ProductColor);
      });
      dbCache.colors = colors;
      localStore.set('product_colors', colors);
      callback(colors);
    }, (error) => {
      console.warn('subscribeToProductColors listener notice:', error);
      if (!isBreakerOrQuotaStopError(error)) {
        getProductColors().then(callback).catch(() => {});
      }
    });
    return () => {
      releaseListener();
      unsubscribe();
    };
  } catch (err) {
    console.warn('Failed to attach subscribeToProductColors:', err);
    if (!isBreakerOrQuotaStopError(err)) {
      getProductColors().then(callback).catch(() => {});
    }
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
  invalidateProductsCache();
  try {
    const colRef = collection(db, 'productColors');
    // Targeted 1-doc lookup to avoid race duplicates without scanning the whole collection
    const snap = await getDocs(query(colRef, where('name', '==', cleanName), limit(1)));
    perfTrackRead('productColors/dupCheck', snap.size || 1);
    if (!snap.empty) {
      const d = snap.docs[0];
      const data = d.data() as any;
      return { id: d.id, name: data.name, hexCode: data.hexCode };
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
  invalidateProductsCache();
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
  invalidateProductsCache();
  const docRef = doc(db, 'productColors', id);
  try {
    await deleteDoc(docRef);
  } catch (error) {
    console.error('deleteProductColor failed:', error);
    throw error;
  }
}

export async function getProductModels(forceRefresh: boolean = false): Promise<ProductModel[]> {
  if (!forceRefresh && dbCache.models) return dbCache.models;
  const freshCached = !forceRefresh ? localStore.getFresh<ProductModel[]>('product_models', REF_DATA_TTL_MS) : null;
  if (freshCached) {
    dbCache.models = freshCached;
    return freshCached;
  }
  const cached = localStore.get<ProductModel[]>('product_models');
  if (!auth?.currentUser) return cached || [];
  return dedupeDbRead('getProductModels', async () => {
    try {
      const colRef = collection(db, 'productModels');
      const querySnapshot = await getDocsCacheFirstWhenSynced(query(colRef, limit(300)), 'product_models', REF_DATA_TTL_MS, forceRefresh);
      if (!querySnapshot?.metadata?.fromCache) {
        perfTrackRead('productModels/get', querySnapshot.size || 1);
      }
      const models: ProductModel[] = [];
      querySnapshot.forEach((doc) => {
        models.push({ id: doc.id, ...(doc.data() as any) } as ProductModel);
      });
      dbCache.models = models;
      localStore.set('product_models', models);
      return models;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('Error fetching models, returning empty:', error);
      return cached || [];
    }
  }, forceRefresh);
}

export function subscribeToProductModels(callback: (models: ProductModel[]) => void): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'productModels');
    const q = query(colRef, limit(300));
    const releaseListener = perfTrackListener('productModels/subscribe');
    const unsubscribe = onSnapshot(q, (querySnapshot) => {
      if (!querySnapshot?.metadata?.fromCache) {
        perfTrackRead('productModels/snapshot', querySnapshot.docChanges().length || 1);
      }
      const models: ProductModel[] = [];
      querySnapshot.forEach((doc) => {
        models.push({ id: doc.id, ...(doc.data() as any) } as ProductModel);
      });
      dbCache.models = models;
      localStore.set('product_models', models);
      callback(models);
    }, (error) => {
      console.warn('subscribeToProductModels listener notice:', error);
      if (!isBreakerOrQuotaStopError(error)) {
        getProductModels().then(callback).catch(() => {});
      }
    });
    return () => {
      releaseListener();
      unsubscribe();
    };
  } catch (err) {
    console.warn('Failed to attach subscribeToProductModels:', err);
    if (!isBreakerOrQuotaStopError(err)) {
      getProductModels().then(callback).catch(() => {});
    }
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
  invalidateProductsCache();
  try {
    const colRef = collection(db, 'productModels');
    const snap = await getDocs(query(colRef, where('name', '==', cleanName), limit(1)));
    perfTrackRead('productModels/dupCheck', snap.size || 1);
    if (!snap.empty) {
      const d = snap.docs[0];
      const data = d.data() as any;
      return { id: d.id, name: data.name };
    }

    const docRef = await addDoc(colRef, { name: cleanName });
    return { id: docRef.id, name: cleanName };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'productModels');
  }
}

export async function updateProductModel(id: string, name: string): Promise<void> {
  dbCache.models = null;
  invalidateProductsCache();
  try {
    const docRef = doc(db, 'productModels', id);
    await updateDoc(docRef, { name });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'productModels/' + id);
  }
}

export async function deleteProductModel(id: string): Promise<void> {
  dbCache.models = null;
  invalidateProductsCache();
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

const PRODUCTS_CACHE_TTL_MS = 15 * 60 * 1000;
const PRODUCTS_BADGE_TTL_MS = 15 * 60 * 1000;
const INVENTORY_SUMMARY_TTL_MS = 15 * 60 * 1000;
const PRODUCTS_PAGE_CACHE_TTL_MS = 5 * 60 * 1000;
let productsActiveSyncedAt = 0;
let productsArchivedSyncedAt = 0;

export interface ProductBadgeCounts {
  outOfStockCount: number;
  archiveCount: number;
  pendingProductsCount: number;
  deletionRequestsCount: number;
  fetchedAt: number;
}

export interface InventorySubBrandSummary {
  totalProducts: number;
  totalUnits: number;
  totalValuation: number;
  lowStockCount: number;
  categoryBreakdown: Record<string, number>;
}

export interface InventoryDashboardSummary {
  totalProducts: number;
  totalUnits: number;
  totalValuation: number;
  lowStockCount: number;
  outOfStockCount: number;
  categoryBreakdown: Record<string, number>;
  bySubBrand: Record<string, InventorySubBrandSummary>;
  updatedAt: number;
  updatedBy?: string;
}

export interface CursorPageResult<T> {
  items: T[];
  lastDoc: any;
  hasMore: boolean;
}

export interface ProductsPageQueryOptions {
  pageSize?: number;
  cursor?: any;
  archived?: boolean;
  stockStatus?: 'in_stock' | 'low_stock' | 'out_of_stock';
  status?: 'approved' | 'pending_review' | 'rejected';
  deletionStatus?: 'pending_approval';
  forceRefresh?: boolean;
}

const productsPageMemoryCache = new Map<string, { result: CursorPageResult<Product>; ts: number }>();
let inventorySummaryMemoryCache: { data: InventoryDashboardSummary; ts: number } | null = null;

export function invalidateProductsCache(): void {
  dbCache.products = null;
  dbCache.productsArchived = null;
  productsActiveSyncedAt = 0;
  productsArchivedSyncedAt = 0;
  productsPageMemoryCache.clear();
  localStore.invalidate('products_active');
  localStore.invalidate('products_archived');
  localStore.invalidate('products_badge_counts');
  localStore.invalidate('products_low_stock_bounded');
  try {
    localStorage.removeItem('sat_products_active_synced_at');
    localStorage.removeItem('sat_products_all_synced_at');
    localStorage.removeItem('products_badge_counts');
  } catch {}
}

export function computeInventorySummaryFromProducts(
  products: Product[],
  updatedBy?: string
): InventoryDashboardSummary {
  const summary: InventoryDashboardSummary = {
    totalProducts: 0,
    totalUnits: 0,
    totalValuation: 0,
    lowStockCount: 0,
    outOfStockCount: 0,
    categoryBreakdown: {},
    bySubBrand: {},
    updatedAt: Date.now(),
    ...(updatedBy ? { updatedBy } : {}),
  };

  for (const p of products) {
    if (!p || p.archived) continue;
    const avail = getProductAvailableStock(p);
    if (avail <= 0) {
      summary.outOfStockCount += 1;
    }
    if (p.status !== 'approved') continue;

    const activeVars = (p.variants || []).filter((v) => !v.inactive);
    const listVars = activeVars.length > 0 ? activeVars : (p.variants || []);
    const units = listVars.reduce((acc, v) => acc + Math.max(0, Number(v.stock) || 0), 0);
    const costVal = listVars.reduce((acc, v) => {
      const qty = Math.max(0, Number(v.stock) || 0);
      const cost = resolveVariantCostPrice(p.costPrice, v);
      return acc + qty * cost;
    }, 0);
    const isLow =
      avail <= (Number(p.reorderThreshold) || 0) ||
      listVars.some(
        (v) => getVariantAvailableStock(v) <= resolveVariantReorderThreshold(p.reorderThreshold, v)
      );
    const cat = p.mainCategory || p.category || 'Uncategorized';
    const rawCode = normalizeSubBrandCode(p.subBrand);
    const brandKey = !rawCode || isLegacySatCode(rawCode) ? 'LEGACY_SAT' : rawCode;

    summary.totalProducts += 1;
    summary.totalUnits += units;
    summary.totalValuation += costVal;
    if (isLow) summary.lowStockCount += 1;
    summary.categoryBreakdown[cat] = (summary.categoryBreakdown[cat] || 0) + units;

    if (!summary.bySubBrand[brandKey]) {
      summary.bySubBrand[brandKey] = {
        totalProducts: 0,
        totalUnits: 0,
        totalValuation: 0,
        lowStockCount: 0,
        categoryBreakdown: {},
      };
    }
    const sb = summary.bySubBrand[brandKey];
    sb.totalProducts += 1;
    sb.totalUnits += units;
    sb.totalValuation += costVal;
    if (isLow) sb.lowStockCount += 1;
    sb.categoryBreakdown[cat] = (sb.categoryBreakdown[cat] || 0) + units;
  }

  return summary;
}

export async function getInventoryDashboardSummary(
  forceRefresh: boolean = false
): Promise<InventoryDashboardSummary | null> {
  if (
    !forceRefresh &&
    inventorySummaryMemoryCache &&
    Date.now() - inventorySummaryMemoryCache.ts < INVENTORY_SUMMARY_TTL_MS
  ) {
    return inventorySummaryMemoryCache.data;
  }
  const freshCached = !forceRefresh
    ? localStore.getFresh<InventoryDashboardSummary>('inventory_summary', INVENTORY_SUMMARY_TTL_MS)
    : null;
  if (freshCached) {
    inventorySummaryMemoryCache = { data: freshCached, ts: Date.now() };
    return freshCached;
  }
  const fallbackCached = localStore.get<InventoryDashboardSummary>('inventory_summary');
  if (!auth?.currentUser) return fallbackCached || null;

  return dedupeDbRead('getInventoryDashboardSummary', async () => {
    try {
      const ref = doc(db, 'settings', 'inventorySummary');
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        return fallbackCached || null;
      }
      const data = snap.data() as InventoryDashboardSummary;
      if (!snap?.metadata?.fromCache) {
        perfTrackRead('settings/inventorySummary', 1);
      }
      inventorySummaryMemoryCache = { data, ts: Date.now() };
      localStore.set('inventory_summary', data);
      return data;
    } catch (err) {
      if (isBreakerOrQuotaStopError(err)) throw err;
      return fallbackCached || null;
    }
  }, forceRefresh);
}

export async function saveInventoryDashboardSummary(
  summary: InventoryDashboardSummary
): Promise<void> {
  const payload = sanitizeData({
    ...summary,
    updatedAt: summary.updatedAt || Date.now(),
  });
  await setDoc(doc(db, 'settings', 'inventorySummary'), payload, { merge: true });
  perfTrackWrite('settings/inventorySummary', 1);
  inventorySummaryMemoryCache = { data: summary, ts: Date.now() };
  localStore.set('inventory_summary', summary);
}

export async function getProductById(
  id: string,
  forceRefresh: boolean = false
): Promise<Product | null> {
  const cleanId = String(id || '').trim();
  if (!cleanId) return null;

  if (!forceRefresh) {
    const inMem =
      dbCache.products?.find((p) => p.id === cleanId) ||
      dbCache.productsArchived?.find((p) => p.id === cleanId);
    if (inMem) return inMem;
    const localActive = localStore.get<Product[]>('products_active');
    const inLocal = localActive?.find((p) => p.id === cleanId);
    if (inLocal) return inLocal;
  }

  if (!auth?.currentUser) return null;
  return dedupeDbRead(`getProductById:${cleanId}`, async () => {
    try {
      const snap = await getDoc(doc(db, 'products', cleanId));
      if (!snap.exists()) return null;
      if (!snap?.metadata?.fromCache) {
        perfTrackRead('products/getById', 1);
      }
      return normalizeProduct(snap.id, snap.data());
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      return null;
    }
  }, forceRefresh);
}

export async function getProductsPage(
  options: ProductsPageQueryOptions = {}
): Promise<CursorPageResult<Product>> {
  const safePageSize = Math.max(1, Math.min(options.pageSize ?? 30, 50));
  const isFirstPage = !options.cursor;
  const cacheKey = `${options.archived ?? 'any'}:${options.stockStatus ?? 'any'}:${options.status ?? 'any'}:${options.deletionStatus ?? 'any'}:${safePageSize}`;

  if (!options.forceRefresh && isFirstPage) {
    const mem = productsPageMemoryCache.get(cacheKey);
    if (mem && Date.now() - mem.ts < PRODUCTS_PAGE_CACHE_TTL_MS) {
      return mem.result;
    }
  }

  if (!auth?.currentUser) {
    const cachedList = (
      localStore.get<Product[]>(options.archived ? 'products_archived' : 'products_active') || []
    ).filter((p) => {
      if (options.deletionStatus) return p.deletionStatus === options.deletionStatus;
      if (options.archived !== undefined && Boolean(p.archived) !== options.archived) return false;
      if (options.stockStatus && p.stockStatus !== options.stockStatus) return false;
      if (options.status && p.status !== options.status) return false;
      return true;
    });
    return {
      items: cachedList.slice(0, safePageSize),
      lastDoc: null,
      hasMore: cachedList.length > safePageSize,
    };
  }

  const runFetch = async (): Promise<CursorPageResult<Product>> => {
    try {
      const colRef = collection(db, 'products');
      const constraints: any[] = [];

      // Keep query shapes strictly aligned with deployed indexes in firestore.indexes.json
      if (options.deletionStatus) {
        constraints.push(where('deletionStatus', '==', options.deletionStatus));
      } else if (options.archived !== undefined && options.stockStatus) {
        constraints.push(where('archived', '==', options.archived));
        constraints.push(where('stockStatus', '==', options.stockStatus));
      } else if (options.archived !== undefined && options.status) {
        constraints.push(where('archived', '==', options.archived));
        constraints.push(where('status', '==', options.status));
      } else if (options.archived !== undefined) {
        constraints.push(where('archived', '==', options.archived));
      } else if (options.status) {
        constraints.push(where('status', '==', options.status));
      }

      constraints.push(orderBy(documentId()));

      if (options.cursor) {
        const cursorId = typeof options.cursor === 'string'
          ? options.cursor
          : typeof (options.cursor as any)?.id === 'string'
            ? (options.cursor as any).id
            : null;
        if (cursorId) {
          constraints.push(startAfter(cursorId));
        } else {
          constraints.push(startAfter(options.cursor));
        }
      }
      constraints.push(limit(safePageSize + 1));

      const q = query(colRef, ...constraints);
      const snap = await getDocs(q);
      if (!snap?.metadata?.fromCache) {
        perfTrackRead('products/getPage', snap.size || 1);
      }

      const docs = snap.docs || [];
      const hasMore = docs.length > safePageSize;
      const sliceDocs = hasMore ? docs.slice(0, safePageSize) : docs;
      const items = sliceDocs.map((d: any) => normalizeProduct(d.id, d.data()));
      const result: CursorPageResult<Product> = {
        items,
        lastDoc: sliceDocs.length > 0 ? sliceDocs[sliceDocs.length - 1] : null,
        hasMore,
      };
      if (isFirstPage) {
        productsPageMemoryCache.set(cacheKey, { result, ts: Date.now() });
      }
      return result;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('getProductsPage notice:', error);
      return { items: [], lastDoc: null, hasMore: false };
    }
  };

  if (isFirstPage) {
    return dedupeDbRead(`getProductsPage:${cacheKey}`, runFetch, Boolean(options.forceRefresh));
  }
  return runFetch();
}

export async function getLowStockProductsBounded(
  limitCount: number = 30,
  forceRefresh: boolean = false
): Promise<Product[]> {
  const safeLimit = Math.max(1, Math.min(limitCount, 50));
  if (!forceRefresh) {
    const fresh = localStore.getFresh<Product[]>('products_low_stock_bounded', DIRECTORY_TTL_MS);
    if (fresh) return fresh.slice(0, safeLimit);
  }
  if (!auth?.currentUser) {
    return (localStore.get<Product[]>('products_low_stock_bounded') || []).slice(0, safeLimit);
  }
  return dedupeDbRead(`getLowStockProductsBounded:${safeLimit}`, async () => {
    try {
      const q = query(
        collection(db, 'products'),
        where('archived', '==', false),
        where('stockStatus', '==', 'low_stock'),
        limit(safeLimit)
      );
      const snap = await getDocsCacheFirstWhenSynced(
        q,
        'products_low_stock_bounded',
        DIRECTORY_TTL_MS,
        forceRefresh
      );
      if (!snap?.metadata?.fromCache) {
        perfTrackRead('products/lowStockBounded', snap.size || 1);
      }
      const items: Product[] = [];
      snap.forEach((docSnap: any) => items.push(normalizeProduct(docSnap.id, docSnap.data())));
      localStore.set('products_low_stock_bounded', items);
      return items;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      return localStore.get<Product[]>('products_low_stock_bounded') || [];
    }
  }, forceRefresh);
}

export async function searchProductsBounded(
  searchTerm: string,
  limitCount: number = 30
): Promise<Product[]> {
  const safeLimit = Math.max(1, Math.min(limitCount, 50));
  const clean = String(searchTerm || '').trim();
  if (!clean) {
    const page = await getProductsPage({ pageSize: safeLimit, archived: false });
    return page.items;
  }

  const lower = clean.toLowerCase();
  const cachedPool = new Map<string, Product>();
  (dbCache.products || localStore.get<Product[]>('products_active') || []).forEach((p) => {
    cachedPool.set(p.id, p);
  });
  productsPageMemoryCache.forEach((entry) => {
    entry.result.items.forEach((p) => cachedPool.set(p.id, p));
  });

  const cachedMatches = Array.from(cachedPool.values()).filter((p) => {
    if (p.archived) return false;
    return (
      (p.name || '').toLowerCase().includes(lower) ||
      (p.sku || '').toLowerCase().includes(lower) ||
      (p.barcodeValue || '').toLowerCase().includes(lower) ||
      (p.brand || '').toLowerCase().includes(lower)
    );
  });

  if (!auth?.currentUser || cachedMatches.length >= safeLimit) {
    return cachedMatches.slice(0, safeLimit);
  }

  try {
    const upperPrefix = clean.toUpperCase();
    const colRef = collection(db, 'products');
    const [skuSnap, nameSnap] = await Promise.all([
      getDocs(
        query(
          colRef,
          where('sku', '>=', upperPrefix),
          where('sku', '<=', `${upperPrefix}\uf8ff`),
          limit(safeLimit)
        )
      ),
      getDocs(
        query(
          colRef,
          where('name', '>=', clean),
          where('name', '<=', `${clean}\uf8ff`),
          limit(safeLimit)
        )
      ),
    ]);
    const reads = (skuSnap?.metadata?.fromCache ? 0 : skuSnap.size || 1) +
      (nameSnap?.metadata?.fromCache ? 0 : nameSnap.size || 1);
    if (reads > 0) perfTrackRead('products/searchBounded', reads);

    const byId = new Map<string, Product>();
    cachedMatches.forEach((p) => byId.set(p.id, p));
    skuSnap.forEach((d: any) => {
      const p = normalizeProduct(d.id, d.data());
      if (!p.archived) byId.set(p.id, p);
    });
    nameSnap.forEach((d: any) => {
      const p = normalizeProduct(d.id, d.data());
      if (!p.archived) byId.set(p.id, p);
    });
    return Array.from(byId.values()).slice(0, safeLimit);
  } catch (error) {
    if (isBreakerOrQuotaStopError(error)) throw error;
    return cachedMatches.slice(0, safeLimit);
  }
}

export async function getProductBadgeCounts(forceRefresh: boolean = false): Promise<ProductBadgeCounts> {
  const cached = localStore.get<ProductBadgeCounts>('products_badge_counts');
  if (!forceRefresh && cached && Date.now() - (cached.fetchedAt || 0) < PRODUCTS_BADGE_TTL_MS) {
    return cached;
  }
  if (!auth?.currentUser) {
    return (
      cached || {
        outOfStockCount: 0,
        archiveCount: 0,
        pendingProductsCount: 0,
        deletionRequestsCount: 0,
        fetchedAt: Date.now(),
      }
    );
  }
  return dedupeDbRead('getProductBadgeCounts', async () => {
    try {
      const colRef = collection(db, 'products');
      const [oosRes, archRes, pendRes, delRes] = await Promise.allSettled([
        getCountFromServer(query(colRef, where('archived', '==', false), where('stockStatus', '==', 'out_of_stock'))),
        getCountFromServer(query(colRef, where('archived', '==', true))),
        getCountFromServer(query(colRef, where('archived', '==', false), where('status', '==', 'pending_review'))),
        getCountFromServer(query(colRef, where('deletionStatus', '==', 'pending_approval'))),
      ]);
      const rejectedStop = [oosRes, archRes, pendRes, delRes].find(
        (r): r is PromiseRejectedResult => r.status === 'rejected' && isBreakerOrQuotaStopError(r.reason)
      );
      if (rejectedStop) {
        throw rejectedStop.reason;
      }
      const trackedCount = [oosRes, archRes, pendRes, delRes].filter((r) => r.status === 'fulfilled').length;
      if (trackedCount > 0) {
        perfTrackRead('products/badgeCounts', trackedCount);
      }
      const result: ProductBadgeCounts = {
        outOfStockCount: oosRes.status === 'fulfilled' ? oosRes.value.data().count : (cached?.outOfStockCount ?? 0),
        archiveCount: archRes.status === 'fulfilled' ? archRes.value.data().count : (cached?.archiveCount ?? 0),
        pendingProductsCount: pendRes.status === 'fulfilled' ? pendRes.value.data().count : (cached?.pendingProductsCount ?? 0),
        deletionRequestsCount: delRes.status === 'fulfilled' ? delRes.value.data().count : (cached?.deletionRequestsCount ?? 0),
        fetchedAt: Date.now(),
      };
      localStore.set('products_badge_counts', result);
      return result;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      return (
        cached || {
          outOfStockCount: 0,
          archiveCount: 0,
          pendingProductsCount: 0,
          deletionRequestsCount: 0,
          fetchedAt: Date.now(),
        }
      );
    }
  }, forceRefresh);
}

export async function getProducts(
  includeArchived: boolean = false,
  forceRefresh: boolean = false
): Promise<Product[]> {
  if (!forceRefresh && includeArchived && dbCache.productsArchived) return dbCache.productsArchived;
  if (!forceRefresh && !includeArchived) {
    if (dbCache.products) return dbCache.products;
    if (dbCache.productsArchived) {
      const derivedActive = dbCache.productsArchived.filter((p) => !p.archived);
      dbCache.products = derivedActive;
      return derivedActive;
    }
  }

  const cacheKey = includeArchived ? 'products_archived' : 'products_active';
  const syncedKey = includeArchived ? 'sat_products_all_synced_at' : 'sat_products_active_synced_at';
  if (!forceRefresh) {
    const freshCached = localStore.getFresh<Product[]>(cacheKey, PRODUCTS_CACHE_TTL_MS);
    if (freshCached && freshCached.length > 0) {
      if (includeArchived) dbCache.productsArchived = freshCached;
      else dbCache.products = freshCached;
      return freshCached;
    }
  }

  const cached = localStore.get<Product[]>(cacheKey);
  if (!auth?.currentUser) return cached || [];

  if (!forceRefresh && cached && cached.length > 0) {
    try {
      const memSyncedAt = includeArchived ? productsArchivedSyncedAt : productsActiveSyncedAt;
      const syncedAt = memSyncedAt > 0 ? memSyncedAt : Number(localStorage.getItem(syncedKey) || '0');
      if (syncedAt > 0 && Date.now() - syncedAt < PRODUCTS_CACHE_TTL_MS) {
        if (includeArchived) dbCache.productsArchived = cached;
        else dbCache.products = cached;
        return cached;
      }
    } catch {}
  }

  return dedupeDbRead(`getProducts:${includeArchived ? 'all' : 'active'}`, async () => {
    try {
      const colRef = collection(db, 'products');
      const q = includeArchived
        ? query(colRef, limit(600))
        : query(colRef, where('archived', '==', false), limit(400));

      let qSnapshot: any = null;
      if (!forceRefresh && (localStore.isSyncFresh(cacheKey, PRODUCTS_CACHE_TTL_MS) || (!includeArchived && localStore.isSyncFresh('products_archived', PRODUCTS_CACHE_TTL_MS)))) {
        try {
          const cacheSnap = await getDocsFromCache(q);
          if (cacheSnap && !cacheSnap.empty) {
            qSnapshot = cacheSnap;
          }
        } catch {}
      }
      if (!qSnapshot) {
        qSnapshot = await getDocs(q);
      }

      const products: Product[] = [];
      qSnapshot.forEach((docSnap: any) => {
        products.push(normalizeProduct(docSnap.id, docSnap.data()));
      });
      if (!qSnapshot?.metadata?.fromCache) {
        perfTrackRead(includeArchived ? 'products/all' : 'products/active', qSnapshot.size || 1);
      }

      const nowTs = Date.now();
      if (includeArchived) {
        dbCache.productsArchived = products;
        productsArchivedSyncedAt = nowTs;
        const activeOnly = products.filter((p) => !p.archived);
        dbCache.products = activeOnly;
        productsActiveSyncedAt = nowTs;
        localStore.set('products_active', activeOnly);
      } else {
        dbCache.products = products;
        productsActiveSyncedAt = nowTs;
      }

      localStore.set(cacheKey, products);
      try {
        localStorage.setItem(syncedKey, String(nowTs));
      } catch {}

      return products;
    } catch (error: any) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('Error fetching products, falling back to local storage:', error);
      if (cached && cached.length > 0) {
        if (includeArchived) dbCache.productsArchived = cached;
        else dbCache.products = cached;
        return cached;
      }
      return [];
    }
  }, forceRefresh);
}

export function subscribeToProducts(
  callback: (products: Product[]) => void,
  includeArchived: boolean = false
): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'products');
    const q = includeArchived
      ? query(colRef, limit(1000))
      : query(colRef, where('archived', '==', false), limit(1000));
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
      if (!isBreakerOrQuotaStopError(error)) {
        getProducts(includeArchived).then(callback).catch(() => {});
      }
    });
    
    return () => {
      releaseListener();
      unsubscribe();
    };
  } catch (err) {
    console.warn('Failed to initialize subscribeToProducts:', err);
    if (!isBreakerOrQuotaStopError(err)) {
      getProducts(includeArchived).then(callback).catch(() => {});
    }
    return () => {};
  }
}

export async function syncProductStockStatuses(): Promise<void> {
  invalidateProductsCache();
  try {
    const colRef = collection(db, 'products');
    const qSnapshot = await getDocs(query(colRef, limit(1000)));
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
  invalidateProductsCache();
  try {
    const colRef = collection(db, 'products');
    const newProdRef = doc(colRef);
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

    await runTransaction(db, async (txn) => {
      const prevInvSummary = await readDashboardInventoryInTxn(txn);
      txn.set(newProdRef, sanitizedProduct);
      if (totalQty > 0) {
        const logRef = doc(collection(db, 'stockLogs'));
        txn.set(
          logRef,
          sanitizeData({
            productId: newProdRef.id,
            productName: product.name,
            type: 'in',
            qty: totalQty,
            reason: 'Opening Stock',
            userId,
            userName,
            beforeQty: 0,
            afterQty: totalQty,
            refNo: 'OPEN-STOCK',
            timestamp: nowTs,
          })
        );
      }
      writeDashboardInventoryDeltaInTxn(
        txn,
        prevInvSummary,
        [
          {
            productId: newProdRef.id,
            oldProduct: null,
            newProduct: { id: newProdRef.id, ...sanitizedProduct } as Product,
          },
        ],
        userId || auth?.currentUser?.uid,
        nowTs
      );
    });
    perfTrackWrite('products/addProduct', 1);

    // Auto Push Product-Only to Sky Reseller App if Enabled
    const newProductObj = { id: newProdRef.id, ...sanitizedProduct } as Product;
    pushProductToReseller(newProductObj, 'add').catch(e => console.warn('Auto reseller sync failed:', e));

    return newProdRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'products');
  }
}

export async function updateProduct(id: string, updatedFields: Partial<Product>): Promise<void> {
  invalidateProductsCache();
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
    const affectsInventorySummary =
      payload.variants !== undefined ||
      payload.costPrice !== undefined ||
      payload.reorderThreshold !== undefined ||
      payload.archived !== undefined ||
      payload.status !== undefined ||
      payload.category !== undefined ||
      payload.mainCategory !== undefined ||
      payload.name !== undefined ||
      payload.reservedQty !== undefined;

    if (affectsInventorySummary) {
      await runTransaction(db, async (txn) => {
        const [oldSnap, prevInvSummary] = await Promise.all([
          txn.get(docRef),
          readDashboardInventoryInTxn(txn),
        ]);
        const oldProd = oldSnap.exists() ? ({ id, ...(oldSnap.data() as Product) } as Product) : null;
        txn.update(docRef, sanitizedData);
        if (oldProd) {
          const mergedNew = { ...oldProd, ...sanitizedData, id } as Product;
          writeDashboardInventoryDeltaInTxn(
            txn,
            prevInvSummary,
            [{ productId: id, oldProduct: oldProd, newProduct: mergedNew }],
            auth?.currentUser?.uid,
            Date.now()
          );
        }
      });
    } else {
      await updateDoc(docRef, sanitizedData);
    }
    perfTrackWrite('products/updateProduct', 1);

    // Auto Push Product-Only update to Sky Reseller App if Enabled
    const updatedObj = { id, ...payload } as Product;
    pushProductToReseller(updatedObj, 'update').catch(e => console.warn('Auto reseller sync failed:', e));
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'products/' + id);
  }
}

export async function archiveProduct(id: string): Promise<void> {
  invalidateProductsCache();
  const docRef = doc(db, 'products', id);
  try {
    await runTransaction(db, async (txn) => {
      const [oldSnap, prevInvSummary] = await Promise.all([
        txn.get(docRef),
        readDashboardInventoryInTxn(txn),
      ]);
      const oldProd = oldSnap.exists() ? ({ id, ...(oldSnap.data() as Product) } as Product) : null;
      txn.update(docRef, { archived: true });
      if (oldProd) {
        writeDashboardInventoryDeltaInTxn(
          txn,
          prevInvSummary,
          [{ productId: id, oldProduct: oldProd, newProduct: { ...oldProd, archived: true } }],
          auth?.currentUser?.uid,
          Date.now()
        );
      }
    });
    perfTrackWrite('products/archiveProduct', 1);
  } catch (error) {
    console.error(`[db.ts] archiveProduct failed for id: ${id}:`, error);
    throw error;
  }
}

export async function deleteProduct(id: string): Promise<void> {
  invalidateProductsCache();
  const docRef = doc(db, 'products', id);
  try {
    await runTransaction(db, async (txn) => {
      const [oldSnap, prevInvSummary] = await Promise.all([
        txn.get(docRef),
        readDashboardInventoryInTxn(txn),
      ]);
      const oldProd = oldSnap.exists() ? ({ id, ...(oldSnap.data() as Product) } as Product) : null;
      txn.delete(docRef);
      if (oldProd) {
        writeDashboardInventoryDeltaInTxn(
          txn,
          prevInvSummary,
          [{ productId: id, oldProduct: oldProd, newProduct: null }],
          auth?.currentUser?.uid,
          Date.now()
        );
      }
    });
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

const stockLogsMemoryCache = new Map<string, { logs: StockLog[]; ts: number }>();
const STOCK_LOGS_CACHE_TTL_MS = 3 * 60 * 1000;

export function invalidateStockLogsCache(): void {
  stockLogsMemoryCache.clear();
}

export async function getStockLogs(
  productId?: string,
  maxRows: number = 80,
  forceRefresh: boolean = false
): Promise<StockLog[]> {
  const safeLimit = Math.max(10, Math.min(maxRows, 150));
  const cacheKey = `${productId || 'ALL'}_${safeLimit}`;
  if (!forceRefresh) {
    const mem = stockLogsMemoryCache.get(cacheKey);
    if (mem && Date.now() - mem.ts < STOCK_LOGS_CACHE_TTL_MS) {
      return mem.logs;
    }
    if (productId) {
      const allMem = stockLogsMemoryCache.get(`ALL_80`) || stockLogsMemoryCache.get(`ALL_${safeLimit}`);
      if (allMem && Date.now() - allMem.ts < STOCK_LOGS_CACHE_TTL_MS) {
        return allMem.logs.filter((l) => l.productId === productId).slice(0, safeLimit);
      }
    }
  }
  if (!auth?.currentUser) return [];
  try {
    const colRef = collection(db, 'stockLogs');
    let q;
    if (productId) {
      q = query(colRef, where('productId', '==', productId), orderBy('timestamp', 'desc'), limit(safeLimit));
    } else {
      q = query(colRef, orderBy('timestamp', 'desc'), limit(safeLimit));
    }
    const querySnapshot = await getDocs(q);
    perfTrackRead(`stockLogs/get(${productId ? 'byProduct' : 'all'})`, querySnapshot.size || 1);
    const logs: StockLog[] = [];
    querySnapshot.forEach((doc) => {
      logs.push({ id: doc.id, ...(doc.data() as any) } as StockLog);
    });
    stockLogsMemoryCache.set(cacheKey, { logs, ts: Date.now() });
    return logs;
  } catch (error) {
    console.error('Error fetching stock logs:', error);
    // Fallback: If index is not yet built, query limited and sort in memory
    try {
      const colRef = collection(db, 'stockLogs');
      const qFallback = query(colRef, limit(safeLimit));
      const querySnapshot = await getDocs(qFallback);
      perfTrackRead('stockLogs/getFallback', querySnapshot.size || 1);
      const logs: StockLog[] = [];
      querySnapshot.forEach((doc) => {
        logs.push({ id: doc.id, ...(doc.data() as any) } as StockLog);
      });
      // Filter & sort
      const filtered = productId ? logs.filter(l => l.productId === productId) : logs;
      const sorted = filtered.sort((a, b) => b.timestamp - a.timestamp);
      stockLogsMemoryCache.set(cacheKey, { logs: sorted, ts: Date.now() });
      return sorted;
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
  invalidateStockLogsCache();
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



export async function clearSampleData(): Promise<void> {
  const collections = ['categories', 'brands', 'products', 'stockLogs'];
  for (const colName of collections) {
    try {
      const colRef = collection(db, colName);
      const snapshot = await getDocs(query(colRef, limit(400)));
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
}

// ==========================================
// ATTENDANCE LOGIC
// ==========================================

export async function checkInUser(userId: string, userName: string, role: string, subBrand: string): Promise<string> {
  const colRef = collection(db, 'attendance');
  const now = Date.now();
  const dateStr = getDhakaIsoDate(now);

  // 1. Safety Check: Check if user already has an open session
  // We query for ALL open sessions for this user to be sure
  const qOpen = query(
    colRef, 
    where('userId', '==', userId), 
    where('checkOutTime', '==', null),
    limit(20)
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
    
    // Ensure user profile + presence are synced
    const userDocRef = doc(db, 'users', userId);
    await updateDoc(userDocRef, {
      currentSessionStatus: 'checked_in',
      currentSessionId: latestSessionId,
      currentSessionDate: latestDate
    });
    await setDoc(
      doc(db, 'presence', userId),
      sanitizeData({
        userId,
        userName: userName || 'Operator',
        role: role || 'staff',
        checkedIn: true,
        status: 'active',
        sessionId: latestSessionId,
        sessionDate: latestDate,
        checkedInAt: sessions[0].checkInTime || now,
        lastSeenAt: serverTimestamp(),
        lastSeenAtMs: now,
        updatedAt: serverTimestamp(),
      }),
      { merge: true }
    ).catch(() => {});
    
    return latestSessionId;
  }

  const docRef = await addDoc(colRef, {
    userId,
    userName: userName || 'Operator',
    role,
    subBrand,
    checkInTime: now,
    checkOutTime: null,
    date: dateStr,
    durationMinutes: null,
    activeMinutes: 0,
    idleMinutes: 0,
    status: 'active',
    lastSeenAtMs: now,
    serverCheckInAt: serverTimestamp(),
  });

  const userDocRef = doc(db, 'users', userId);
  await updateDoc(userDocRef, {
    currentSessionStatus: 'checked_in',
    currentSessionId: docRef.id,
    currentSessionDate: dateStr
  });
  await setDoc(
    doc(db, 'presence', userId),
    sanitizeData({
      userId,
      userName: userName || 'Operator',
      role: role || 'staff',
      checkedIn: true,
      status: 'active',
      sessionId: docRef.id,
      sessionDate: dateStr,
      checkedInAt: now,
      lastSeenAt: serverTimestamp(),
      lastSeenAtMs: now,
      activeMinutes: 0,
      idleMinutes: 0,
      updatedAt: serverTimestamp(),
    }),
    { merge: true }
  ).catch(() => {});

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
  const dateStr = getDhakaIsoDate(checkInTime);

  try {
    // 1. Check for existing open session
    const qOpen = query(
      colRef,
      where('userId', '==', targetUserId),
      where('checkOutTime', '==', null),
      limit(20)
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
      activeMinutes: 0,
      idleMinutes: 0,
      status: 'active',
      lastSeenAtMs: checkInTime,
      serverCheckInAt: serverTimestamp(),
      isManualEntry: true,
      checkedInBy: adminName
    });

    // 3. Sync user profile + presence doc
    const userDocRef = doc(db, 'users', targetUserId);
    await updateDoc(userDocRef, {
      currentSessionStatus: 'checked_in',
      currentSessionId: docRef.id,
      currentSessionDate: dateStr
    });

    await setDoc(
      doc(db, 'presence', targetUserId),
      sanitizeData({
        userId: targetUserId,
        userName: targetUser.name,
        role: targetUser.role,
        checkedIn: true,
        status: 'active',
        sessionId: docRef.id,
        sessionDate: dateStr,
        checkedInAt: checkInTime,
        lastSeenAt: serverTimestamp(),
        lastSeenAtMs: checkInTime,
        deviceLabel: `Manual by ${adminName}`,
        activeMinutes: 0,
        idleMinutes: 0,
        updatedAt: serverTimestamp(),
      }),
      { merge: true }
    );

    void logAuditAction(
      'ATTENDANCE_CHECK_IN',
      'Attendance',
      docRef.id,
      targetUser.name,
      `Manual Check-In on behalf of ${targetUser.name} by ${adminName} (${dateStr})`,
      { id: adminUserId, name: adminName, role: 'superadmin' } as UserProfile
    );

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
      where('checkOutTime', '==', null),
      limit(20)
    );
    const openSnap = await getDocs(qOpen);

    if (openSnap.empty) {
      // If no open session found, just reset the status + presence to be safe
      const userDocRef = doc(db, 'users', targetUserId);
      await updateDoc(userDocRef, {
        currentSessionStatus: 'checked_out',
        currentSessionId: null,
        currentSessionDate: null
      });
      await setDoc(
        doc(db, 'presence', targetUserId),
        {
          userId: targetUserId,
          checkedIn: false,
          status: 'checked_out',
          sessionId: null,
          sessionDate: null,
          checkedInAt: null,
          lastSeenAt: serverTimestamp(),
          lastSeenAtMs: checkOutTime,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      return;
    }

    // Close all open sessions (usually there's only 1)
    let lastClosedId = '';
    for (const d of openSnap.docs) {
      lastClosedId = d.id;
      const checkInTime = d.data().checkInTime;
      const durationMinutes = Math.max(1, Math.round((checkOutTime - checkInTime) / (1000 * 60)));
      await updateDoc(doc(db, 'attendance', d.id), {
        checkOutTime,
        durationMinutes,
        status: 'checked_out',
        serverCheckOutAt: serverTimestamp(),
        isManualEntry: true,
        checkedOutBy: adminName
      });
    }

    // Reset user profile status + presence
    const userDocRef = doc(db, 'users', targetUserId);
    await updateDoc(userDocRef, {
      currentSessionStatus: 'checked_out',
      currentSessionId: null,
      currentSessionDate: null
    });
    await setDoc(
      doc(db, 'presence', targetUserId),
      {
        userId: targetUserId,
        userName: targetUser.name,
        role: targetUser.role,
        checkedIn: false,
        status: 'checked_out',
        sessionId: null,
        sessionDate: null,
        checkedInAt: null,
        lastSeenAt: serverTimestamp(),
        lastSeenAtMs: checkOutTime,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    void logAuditAction(
      'ATTENDANCE_CHECK_OUT',
      'Attendance',
      lastClosedId || targetUserId,
      targetUser.name,
      `Manual Check-Out on behalf of ${targetUser.name} by ${adminName}`,
      { id: adminUserId, name: adminName, role: 'superadmin' } as UserProfile
    );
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
          durationMinutes: durationMinutes > 0 ? durationMinutes : 1,
          status: 'checked_out',
          serverCheckOutAt: serverTimestamp(),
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
    where('checkOutTime', '==', null),
    limit(20)
  );
  const openSnap = await getDocs(qOpen);
  
  if (!openSnap.empty) {
    for (const d of openSnap.docs) {
      const checkInTime = d.data().checkInTime;
      const durationMinutes = Math.round((now - checkInTime) / (1000 * 60));
      await updateDoc(doc(db, 'attendance', d.id), {
        checkOutTime: now,
        durationMinutes: durationMinutes > 0 ? durationMinutes : 1,
        status: 'checked_out',
        serverCheckOutAt: serverTimestamp(),
      });
    }
  }

  // Always reset user profile status + presence
  const userDocRef = doc(db, 'users', userId);
  await updateDoc(userDocRef, {
    currentSessionStatus: 'checked_out',
    currentSessionId: null,
    currentSessionDate: null
  });
  await setDoc(
    doc(db, 'presence', userId),
    {
      userId,
      checkedIn: false,
      status: 'checked_out',
      sessionId: null,
      sessionDate: null,
      checkedInAt: null,
      lastSeenAt: serverTimestamp(),
      lastSeenAtMs: now,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  ).catch(() => {});
}

export async function getTodayAttendance(userId: string, forceRefresh: boolean = false): Promise<any[]> {
  if (!userId || !auth?.currentUser) return [];
  const dateStr = getDhakaIsoDate();
  const cacheKey = `attendance_today_${userId}_${dateStr}`;
  if (!forceRefresh) {
    const fresh = localStore.getFresh<any[]>(cacheKey, TXN_PAGE_TTL_MS);
    if (fresh) return fresh;
  }
  return dedupeDbRead(`getTodayAttendance:${userId}:${dateStr}`, async () => {
    try {
      const colRef = collection(db, 'attendance');
      const q = query(
        colRef,
        where('userId', '==', userId),
        where('date', '==', dateStr),
        orderBy('checkInTime', 'desc'),
        limit(20)
      );
      const querySnapshot = await getDocs(q);
      if (!querySnapshot?.metadata?.fromCache) {
        perfTrackRead('attendance/getTodayAttendance', querySnapshot.size || 1);
      }
      const records: any[] = [];
      querySnapshot.forEach((docSnap) => {
        records.push({ id: docSnap.id, ...docSnap.data() });
      });
      localStore.set(cacheKey, records);
      return records;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      throw error;
    }
  }, forceRefresh);
}

export async function deleteAttendanceRecord(id: string): Promise<void> {
  const docRef = doc(db, 'attendance', id);
  const docSnap = await getDoc(docRef);
  
  if (docSnap.exists()) {
    const data = docSnap.data();
    const userId = data.userId;
    
    // Delete the record
    await deleteDoc(docRef);
    
    // If this was the user's active session, reset their profile status + presence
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
        await setDoc(
          doc(db, 'presence', userId),
          {
            userId,
            checkedIn: false,
            status: 'checked_out',
            sessionId: null,
            sessionDate: null,
            checkedInAt: null,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        ).catch(() => {});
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
  const q = query(colRef, where('checkOutTime', '==', null), limit(200));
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
            status: 'checked_out',
            autoClosed: true,
            estimated: true,
            reviewStatus: 'pending_review',
            cleanupFlag: 'auto-closed-duplicate'
          });
          closedCount++;
        }
      }
    }
  }
  
  return closedCount;
}

export async function getAllAttendanceRecords(
  dateFilter?: string,
  userIdFilter?: string,
  options?: { startMs?: number; endMs?: number; limitCount?: number }
): Promise<any[]> {
  if (!auth?.currentUser) return [];
  const colRef = collection(db, 'attendance');
  const cap = Math.max(1, Math.min(options?.limitCount ?? 250, 1000));
  const constraints: any[] = [];

  if (dateFilter) {
    constraints.push(where('date', '==', dateFilter));
  }
  if (userIdFilter) {
    constraints.push(where('userId', '==', userIdFilter));
  }
  if (!dateFilter) {
    if (typeof options?.startMs === 'number' && Number.isFinite(options.startMs)) {
      constraints.push(where('checkInTime', '>=', options.startMs));
    }
    if (typeof options?.endMs === 'number' && Number.isFinite(options.endMs)) {
      constraints.push(where('checkInTime', '<=', options.endMs));
    }
  }
  constraints.push(orderBy('checkInTime', 'desc'));
  constraints.push(limit(cap));

  const q = query(colRef, ...constraints);

  try {
    const querySnapshot = await getDocs(q);
    const records: any[] = [];
    querySnapshot.forEach((doc) => {
      records.push({ id: doc.id, ...doc.data() });
    });
    return records;
  } catch (error) {
    if (isBreakerOrQuotaStopError(error)) throw error;
    console.warn('Error fetching attendance logs with index, falling back to bounded query:', error);
    // Bounded fallback if composite index is missing — never scan entire history unboundedly
    const fallbackQuery = query(colRef, orderBy('checkInTime', 'desc'), limit(cap));
    const querySnapshot = await getDocs(fallbackQuery);
    let records: any[] = [];
    querySnapshot.forEach((doc) => {
      records.push({ id: doc.id, ...doc.data() });
    });
    if (dateFilter) records = records.filter(r => r.date === dateFilter);
    if (userIdFilter) records = records.filter(r => r.userId === userIdFilter);
    if (!dateFilter && typeof options?.startMs === 'number') {
      records = records.filter(r => (r.checkInTime || 0) >= options.startMs!);
    }
    if (!dateFilter && typeof options?.endMs === 'number') {
      records = records.filter(r => (r.checkInTime || 0) <= options.endMs!);
    }
    return records;
  }
}

export async function cleanupOldAttendanceRecords(retentionDays: number = 30): Promise<{ deletedCount: number }> {
  const cutoffTimestamp = Date.now() - (retentionDays * 24 * 60 * 60 * 1000);
  let deletedCount = 0;

  try {
    const colRef = collection(db, 'attendance');
    // Server-filtered & bounded query so recent attendance docs are never scanned
    const oldQuery = query(
      colRef,
      where('checkInTime', '<', cutoffTimestamp),
      limit(250)
    );
    const snapshot = await getDocs(oldQuery);
    if (snapshot.empty) {
      return { deletedCount: 0 };
    }

    const batch = writeBatch(db);
    for (const docSnap of snapshot.docs) {
      batch.delete(docSnap.ref);
      deletedCount++;
    }

    if (deletedCount > 0) {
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
  if (!options?.forceRefresh && limitCount) {
    const limitedHit = dbCache.getLimitedCustomers(limitCount);
    if (limitedHit) return limitedHit;
    const freshLim = localStore.getFresh<{ limitCount: number; items: Customer[] }>('customers_limited', TXN_PAGE_TTL_MS);
    if (freshLim && freshLim.limitCount >= limitCount) {
      dbCache.setLimitedCustomers(freshLim.limitCount, freshLim.items);
      return freshLim.items.slice(0, limitCount);
    }
  }
  if (!options?.forceRefresh && !limitCount) {
    const freshFull = localStore.getFresh<Customer[]>('customers', TXN_PAGE_TTL_MS);
    if (freshFull) {
      dbCache.customers = freshFull;
      return freshFull;
    }
  }
  const cached = localStore.get<Customer[]>('customers');
  if (!auth?.currentUser) {
    return limitCount && cached ? cached.slice(0, limitCount) : (cached || []);
  }
  return dedupeDbRead(`getCustomers:${limitCount || 'all'}`, async () => {
    try {
      const colRef = collection(db, 'customers');
      const q = limitCount
        ? query(colRef, orderBy('createdAt', 'desc'), limit(limitCount))
        : query(colRef, orderBy('createdAt', 'desc'), limit(500));
      const syncKey = limitCount ? 'customers_limited' : 'customers';
      const snapshot = await getDocsCacheFirstWhenSynced(q, syncKey, TXN_PAGE_TTL_MS, Boolean(options?.forceRefresh), limitCount);
      if (!snapshot?.metadata?.fromCache) {
        perfTrackRead(`customers/getCustomers${limitCount ? `(${limitCount})` : ''}`, snapshot.size || 1);
      }
      const list: Customer[] = [];
      snapshot.forEach((docSnap: any) => {
        list.push({ id: docSnap.id, ...docSnap.data() } as Customer);
      });
      if (!limitCount) {
        dbCache.customers = list;
        localStore.set('customers', list);
      } else {
        dbCache.setLimitedCustomers(limitCount, list);
        localStore.set('customers_limited', { limitCount, items: list });
        if (limitCount >= 25) {
          const existingPage = localStore.getFresh<{ pageSize: number }>('customers_page', TXN_PAGE_TTL_MS);
          if (!existingPage || existingPage.pageSize < limitCount) {
            localStore.set('customers_page', {
              pageSize: limitCount,
              items: list,
              hasMore: list.length >= limitCount,
              lastSortValue: list[list.length - 1]?.createdAt ?? null,
            });
          }
        }
        if (!cached || cached.length === 0) {
          localStore.set('customers', list);
        }
      }
      return list;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('Error fetching customers, returning local cache:', error);
      if (cached) {
        return limitCount ? cached.slice(0, limitCount) : cached;
      }
      return [];
    }
  }, Boolean(options?.forceRefresh));
}

export async function getCollectionCount(collectionName: string, forceRefresh: boolean = false): Promise<number> {
  const countKey = `count_${collectionName}`;
  if (!forceRefresh) {
    const freshCount = localStore.getFresh<number>(countKey, TXN_PAGE_TTL_MS);
    if (typeof freshCount === 'number') return freshCount;
  }
  const staleCount = localStore.get<number>(countKey);
  if (!auth?.currentUser) return typeof staleCount === 'number' ? staleCount : 0;
  return dedupeDbRead(`getCollectionCount:${collectionName}`, async () => {
    try {
      const snap = await getCountFromServer(collection(db, collectionName));
      perfTrackRead(`${collectionName}/count`, 1);
      const total = snap.data().count;
      localStore.set(countKey, total);
      return total;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      return typeof staleCount === 'number' ? staleCount : 0;
    }
  }, forceRefresh);
}

export async function getCustomersPage(options?: {
  pageSize?: number;
  cursor?: any;
  forceRefresh?: boolean;
}): Promise<CursorPageResult<Customer>> {
  const pageSize = Math.max(10, Math.min(options?.pageSize ?? 50, 500));
  const cached = localStore.get<Customer[]>('customers') || [];
  if (!options?.forceRefresh && !options?.cursor) {
    const freshPage = localStore.getFresh<{ pageSize: number; items: Customer[]; hasMore: boolean; lastSortValue: number | null }>('customers_page', TXN_PAGE_TTL_MS);
    if (freshPage && freshPage.pageSize >= pageSize) {
      const sliced = freshPage.items.slice(0, pageSize);
      const lastItem = sliced[sliced.length - 1];
      return {
        items: sliced,
        lastDoc: lastItem?.createdAt !== undefined ? { _sortCursor: lastItem.createdAt } : null,
        hasMore: sliced.length >= pageSize && (freshPage.hasMore || freshPage.items.length > pageSize),
      };
    }
  }
  if (!auth?.currentUser) {
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
  }
  const fetchFn = async (): Promise<CursorPageResult<Customer>> => {
    try {
      const colRef = collection(db, 'customers');
      const constraints: any[] = [orderBy('createdAt', 'desc')];
      if (options?.cursor) {
        if (typeof options.cursor === 'object' && '_sortCursor' in options.cursor && options.cursor._sortCursor !== undefined) {
          constraints.push(startAfter(options.cursor._sortCursor));
        } else {
          constraints.push(startAfter(options.cursor));
        }
      }
      constraints.push(limit(pageSize));
      const q = query(colRef, ...constraints);
      const snapshot = !options?.cursor
        ? await getDocsCacheFirstWhenSynced(q, 'customers_page', TXN_PAGE_TTL_MS, Boolean(options?.forceRefresh), pageSize)
        : await getDocs(q);
      if (!snapshot?.metadata?.fromCache) {
        perfTrackRead(`customers/getCustomersPage(${pageSize})`, snapshot.size || 1);
      }
      const items = snapshot.docs.map((docSnap: any) => ({ id: docSnap.id, ...docSnap.data() } as Customer));
      if (!options?.cursor && items.length > 0) {
        localStore.set('customers', items);
        localStore.set('customers_page', {
          pageSize,
          items,
          hasMore: snapshot.docs.length >= pageSize,
          lastSortValue: items[items.length - 1]?.createdAt ?? null,
        });
        dbCache.setLimitedCustomers(pageSize, items);
        localStore.set('customers_limited', { limitCount: pageSize, items });
      }
      return {
        items,
        lastDoc: snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null,
        hasMore: snapshot.docs.length >= pageSize,
      };
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('getCustomersPage fallback to cache:', error);
      return {
        items: options?.cursor ? [] : cached.slice(0, pageSize),
        lastDoc: null,
        hasMore: false,
      };
    }
  };
  return options?.cursor ? fetchFn() : dedupeDbRead(`getCustomersPage:${pageSize}`, fetchFn, Boolean(options?.forceRefresh));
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
    const snapshot = await getDocs(query(colRef, limit(1000)));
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
    const effectiveLimit = Math.min(Math.max(limitCount || 250, 1), 500);
    const q = query(colRef, orderBy('createdAt', 'desc'), limit(effectiveLimit));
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
      if (!isBreakerOrQuotaStopError(error)) {
        getCustomers({ limitCount: effectiveLimit }).then(callback).catch(() => {});
      }
    });
    return () => {
      releaseListener();
      unsubscribe();
    };
  } catch (err) {
    console.warn('Failed to attach subscribeToCustomers:', err);
    if (!isBreakerOrQuotaStopError(err)) {
      getCustomers({ limitCount: limitCount || 250 }).then(callback).catch(() => {});
    }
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
    const snapshot = await getDocs(query(colRef, limit(1000)));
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
  if (!options?.forceRefresh && limitCount) {
    const limitedHit = dbCache.getLimitedOrders(limitCount);
    if (limitedHit) return limitedHit;
    const freshLim = localStore.getFresh<{ limitCount: number; items: Order[] }>('orders_limited', TXN_PAGE_TTL_MS);
    if (freshLim && freshLim.limitCount >= limitCount) {
      dbCache.setLimitedOrders(freshLim.limitCount, freshLim.items);
      return freshLim.items.slice(0, limitCount);
    }
  }
  if (!options?.forceRefresh && !limitCount) {
    const freshFull = localStore.getFresh<Order[]>('orders', TXN_PAGE_TTL_MS);
    if (freshFull) {
      dbCache.orders = freshFull;
      return freshFull;
    }
  }
  const cached = localStore.get<Order[]>('orders');
  if (!auth?.currentUser) {
    return limitCount && cached ? cached.slice(0, limitCount) : (cached || []);
  }
  return dedupeDbRead(`getOrders:${limitCount || 'all'}`, async () => {
    try {
      const colRef = collection(db, 'orders');
      const q = limitCount
        ? query(colRef, orderBy('createdAt', 'desc'), limit(limitCount))
        : query(colRef, orderBy('createdAt', 'desc'), limit(500));
      const syncKey = limitCount ? 'orders_limited' : 'orders';
      const snapshot = await getDocsCacheFirstWhenSynced(q, syncKey, TXN_PAGE_TTL_MS, Boolean(options?.forceRefresh), limitCount);
      if (!snapshot?.metadata?.fromCache) {
        perfTrackRead(`orders/getOrders${limitCount ? `(${limitCount})` : ''}`, snapshot.size || 1);
      }
      const list: Order[] = [];
      snapshot.forEach((docSnap: any) => {
        list.push({ id: docSnap.id, ...docSnap.data() } as Order);
      });
      if (!limitCount) {
        dbCache.orders = list;
        localStore.set('orders', list);
      } else {
        dbCache.setLimitedOrders(limitCount, list);
        localStore.set('orders_limited', { limitCount, items: list });
        if (limitCount >= 25) {
          const existingPage = localStore.getFresh<{ pageSize: number }>('orders_page', TXN_PAGE_TTL_MS);
          if (!existingPage || existingPage.pageSize < limitCount) {
            localStore.set('orders_page', {
              pageSize: limitCount,
              items: list,
              hasMore: list.length >= limitCount,
              lastSortValue: list[list.length - 1]?.createdAt ?? null,
            });
          }
        }
        if (!cached || cached.length === 0) {
          localStore.set('orders', list);
        }
      }
      return list;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('Error fetching orders, returning cached:', error);
      if (cached) {
        return limitCount ? cached.slice(0, limitCount) : cached;
      }
      return [];
    }
  }, Boolean(options?.forceRefresh));
}

export async function getOrdersPage(options?: {
  pageSize?: number;
  cursor?: any;
  dateFrom?: string;
  dateTo?: string;
  forceRefresh?: boolean;
}): Promise<CursorPageResult<Order>> {
  const pageSize = Math.max(10, Math.min(options?.pageSize ?? 50, 500));
  const cached = localStore.get<Order[]>('orders') || [];
  if (!options?.forceRefresh && !options?.cursor && !options?.dateFrom && !options?.dateTo) {
    const freshPage = localStore.getFresh<{ pageSize: number; items: Order[]; hasMore: boolean; lastSortValue: number | null }>('orders_page', TXN_PAGE_TTL_MS);
    if (freshPage && freshPage.pageSize >= pageSize) {
      const sliced = freshPage.items.slice(0, pageSize);
      const lastItem = sliced[sliced.length - 1];
      return {
        items: sliced,
        lastDoc: lastItem?.createdAt !== undefined ? { _sortCursor: lastItem.createdAt } : null,
        hasMore: sliced.length >= pageSize && (freshPage.hasMore || freshPage.items.length > pageSize),
      };
    }
  }
  if (!auth?.currentUser) {
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
  }
  const hasDateFilter = Boolean(options?.dateFrom || options?.dateTo);
  const fetchFn = async (): Promise<CursorPageResult<Order>> => {
    try {
      const colRef = collection(db, 'orders');
      const constraints: any[] = [];
      if (options?.dateFrom) {
        constraints.push(where('createdAt', '>=', getDhakaDayStartMs(options.dateFrom)));
      }
      if (options?.dateTo) {
        constraints.push(where('createdAt', '<=', getDhakaDayEndMs(options.dateTo)));
      }
      constraints.push(orderBy('createdAt', 'desc'));
      if (options?.cursor) {
        if (typeof options.cursor === 'object' && '_sortCursor' in options.cursor && options.cursor._sortCursor !== undefined) {
          constraints.push(startAfter(options.cursor._sortCursor));
        } else {
          constraints.push(startAfter(options.cursor));
        }
      }
      constraints.push(limit(pageSize));
      const q = query(colRef, ...constraints);
      const snapshot = !options?.cursor && !hasDateFilter
        ? await getDocsCacheFirstWhenSynced(q, 'orders_page', TXN_PAGE_TTL_MS, Boolean(options?.forceRefresh), pageSize)
        : await getDocs(q);
      if (!snapshot?.metadata?.fromCache) {
        perfTrackRead(`orders/getOrdersPage(${pageSize})`, snapshot.size || 1);
      }
      const items = snapshot.docs.map((docSnap: any) => ({ id: docSnap.id, ...docSnap.data() } as Order));
      if (!options?.cursor && !hasDateFilter && items.length > 0) {
        localStore.set('orders', items);
        localStore.set('orders_page', {
          pageSize,
          items,
          hasMore: snapshot.docs.length >= pageSize,
          lastSortValue: items[items.length - 1]?.createdAt ?? null,
        });
        dbCache.setLimitedOrders(pageSize, items);
        localStore.set('orders_limited', { limitCount: pageSize, items });
      }
      return {
        items,
        lastDoc: snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null,
        hasMore: snapshot.docs.length >= pageSize,
      };
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('getOrdersPage fallback to cache:', error);
      return {
        items: options?.cursor ? [] : cached.slice(0, pageSize),
        lastDoc: null,
        hasMore: false,
      };
    }
  };
  return options?.cursor || hasDateFilter
    ? fetchFn()
    : dedupeDbRead(`getOrdersPage:${pageSize}`, fetchFn, Boolean(options?.forceRefresh));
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
  } catch (error) {
    if (isBreakerOrQuotaStopError(error)) throw error;
    return [];
  }
}

export async function getDueOrders(limitCount: number = 50, forceRefresh: boolean = false): Promise<Order[]> {
  if (!auth?.currentUser) return [];
  if (!forceRefresh) {
    const freshDue = localStore.getFresh<{ limitCount: number; items: Order[] }>('due_orders', TXN_PAGE_TTL_MS);
    if (freshDue && freshDue.limitCount >= limitCount) {
      return freshDue.items.slice(0, limitCount);
    }
  }
  return dedupeDbRead(`getDueOrders:${limitCount}`, async () => {
    try {
      const colRef = collection(db, 'orders');
      const q = query(colRef, where('amountDue', '>', 0), limit(limitCount));
      const snapshot = await getDocsCacheFirstWhenSynced(q, 'due_orders', TXN_PAGE_TTL_MS, forceRefresh);
      if (!snapshot?.metadata?.fromCache) {
        perfTrackRead('orders/getDueOrders', snapshot.size || 1);
      }
      const list: Order[] = snapshot.docs.map((d: any) => ({ id: d.id, ...d.data() } as Order));
      list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      localStore.set('due_orders', { limitCount, items: list });
      return list;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('getDueOrders failed without cascading into getOrders:', error);
      const staleDue = localStore.get<{ limitCount: number; items: Order[] }>('due_orders');
      return staleDue?.items?.slice(0, limitCount) || [];
    }
  }, forceRefresh);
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
  } catch (error) {
    if (isBreakerOrQuotaStopError(error)) throw error;
    return null;
  }
}

export function subscribeToOrders(callback: (orders: Order[]) => void, limitCount?: number): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'orders');
    const effectiveLimit = Math.min(Math.max(limitCount || 200, 1), 500);
    const q = query(colRef, orderBy('createdAt', 'desc'), limit(effectiveLimit));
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
      if (!isBreakerOrQuotaStopError(error)) {
        getOrders({ limitCount }).then(callback).catch(() => {});
      }
    });
    return () => {
      releaseListener();
      unsubscribe();
    };
  } catch (err) {
    console.warn('Failed to attach subscribeToOrders:', err);
    if (!isBreakerOrQuotaStopError(err)) {
      getOrders({ limitCount }).then(callback).catch(() => {});
    }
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

  const now = orderData.createdAt || Date.now();
  const resolvedCourier = resolveFinCourierFromOrder(orderData);
  const deliveryBilled = computeOrderDeliveryBilled(orderData);
  const courierFeeActual = computeOrderCourierFeeActual(orderData);

  const initialPaid = roundMoney2(Math.max(0, Number(orderData.amountPaid || 0)));
  const normalizedHistory: OrderPaymentHistory[] =
    Array.isArray(orderData.paymentHistory) && orderData.paymentHistory.length > 0
      ? orderData.paymentHistory.map((h, idx) => ({
          ...h,
          id: h.id || (idx === 0 ? 'init' : `pay_${idx}`),
        }))
      : initialPaid > 0
      ? [
          {
            id: 'init',
            amount: initialPaid,
            method: orderData.paymentMethod || 'Cash',
            date: now,
            recordedBy: orderData.createdBy || 'Operator',
          },
        ]
      : [];

  const sanitized = sanitizeData({
    ...orderData,
    subBrand: brandCode,
    subBrandId: brandCode,
    deliveryType: orderData.deliveryType ?? resolvedCourier.deliveryType,
    courierId: orderData.courierId ?? resolvedCourier.courierId,
    deliveryChargeBilled: deliveryBilled,
    courierFeeActual,
    paymentHistory: normalizedHistory,
    createdAt: now,
  });

  const colRef = collection(db, 'orders');
  const orderRef = doc(colRef);
  const orderId = orderRef.id;
  const orderDate = getDhakaIsoDate(new Date(now));
  const actorUid = auth?.currentUser?.uid || orderData.createdBy || 'staff';
  const actorEmail = auth?.currentUser?.email || '';
  const actorName = orderData.createdBy || 'Operator';

  const nonPrePayments = normalizedHistory.filter(
    (h) => !h.isPreOrderAdvance && roundMoney2(Number(h.amount || 0)) > 0
  );
  if (
    resolvedCourier.deliveryType === 'external_courier' &&
    nonPrePayments.some((h) => isCodPaymentMethod(h.method))
  ) {
    throw new Error(
      `Cash on Delivery for external courier orders (${resolvedCourier.courierName}) cannot be collected upfront. Leave payment due and record remittance in Finance -> Courier Settlement after delivery.`
    );
  }
  const finSettingsPrelim =
    nonPrePayments.length > 0
      ? await getFinSettings().catch(() => getDefaultFinSettings())
      : getDefaultFinSettings();
  const prelimCashAccId = finSettingsPrelim.defaultCashAccountId || 'city_bank';
  const neededAccountIds = Array.from(
    new Set([
      ...nonPrePayments.map((h) => resolveFinAccountIdForPaymentMethod(h.method, prelimCashAccId)),
      ...(nonPrePayments.length > 0 ? [prelimCashAccId, 'city_bank'] : []),
    ])
  );

  try {
    let postedFinance = false;
    await runTransaction(db, async (txn) => {
      const settingsRef = doc(db, FIN_COLLECTIONS.SETTINGS, 'config');
      const saleLedgerId = getOrderSaleLedgerId(orderId);
      const saleLedgerRef = doc(db, FIN_COLLECTIONS.LEDGER, saleLedgerId);

      const [settingsSnap, saleLedgerSnap, summaryState, dashSalesDaily, ...otherSnaps] = await Promise.all([
        txn.get(settingsRef),
        txn.get(saleLedgerRef),
        readFinSummaryRefsInTransaction(txn, [orderDate], now),
        readDashboardSalesDailyInTxn(txn, orderDate),
        ...neededAccountIds.map((accId) => txn.get(doc(db, FIN_COLLECTIONS.ACCOUNTS, accId))),
        ...nonPrePayments.map((h) =>
          txn.get(doc(db, FIN_COLLECTIONS.LEDGER, getOrderPaymentLedgerId(orderId, h.id || 'init')))
        ),
      ]);

      const finSettings = normalizeFinSettingsDoc(
        settingsSnap.exists() ? (settingsSnap.data() as FinSettings) : null
      );
      const openingDate = finSettings.openingDate || '2026-12-01';
      const liveCashAccId = finSettings.defaultCashAccountId || 'city_bank';
      const shouldAutoPost =
        Boolean(finSettings.autoPosting.salesPayments) && orderDate >= openingDate;

      const accountMap = new Map<string, FinAccount>();
      for (let i = 0; i < neededAccountIds.length; i += 1) {
        const snap = otherSnaps[i];
        if (snap && snap.exists()) {
          accountMap.set(neededAccountIds[i], { ...(snap.data() as FinAccount), id: snap.id });
        }
      }
      if (shouldAutoPost && nonPrePayments.length > 0 && !accountMap.has(liveCashAccId)) {
        const extraAccSnap = await txn.get(doc(db, FIN_COLLECTIONS.ACCOUNTS, liveCashAccId));
        if (extraAccSnap.exists()) {
          accountMap.set(liveCashAccId, { ...(extraAccSnap.data() as FinAccount), id: extraAccSnap.id });
        }
      }

      if (shouldAutoPost) {
        const paySnapOffset = neededAccountIds.length;
        const deltas = new Map<string, number>();

        for (let i = 0; i < nonPrePayments.length; i += 1) {
          const p = nonPrePayments[i];
          const existingPaySnap = otherSnaps[paySnapOffset + i];
          if (existingPaySnap && existingPaySnap.exists()) continue;

          const accId = resolveFinAccountIdForPaymentMethod(p.method, liveCashAccId);
          const acc = accountMap.get(accId);
          if (!acc) {
            throw new Error(
              `Cannot record prepaid order payment: Finance account "${accId}" was not found. Configure Finance accounts first.`
            );
          }
          if (!acc.active) {
            throw new Error(`Finance account "${acc.name}" is inactive.`);
          }

          const payAmt = roundMoney2(Number(p.amount));
          const payKey = p.id || (i === 0 ? 'init' : `pay_${i}`);
          const ledgerId = getOrderPaymentLedgerId(orderId, payKey);
          const lines = buildOrderPaymentLines({
            amount: payAmt,
            account: acc,
            isAfterSaleRecognition: false,
            isOwnDelivery: resolvedCourier.deliveryType === 'own_delivery',
            memo: `Order ${orderId} prepaid deposit (${p.method})`,
          });
          const totals = assertBalancedLines(lines);
          const payEntry: FinLedgerEntry = {
            id: ledgerId,
            date: orderDate,
            type: 'advance',
            amount: totals.totalDebit,
            category: 'Order Prepaid',
            description: `Prepaid ৳${payAmt.toFixed(2)} via ${acc.name} for Order ${orderId} (${orderData.customerName})`,
            lines,
            totalDebit: totals.totalDebit,
            totalCredit: totals.totalCredit,
            accountIds: extractAccountIdsFromLines(lines),
            isPreOpening: false,
            isOpening: false,
            sellingBrand: brandCode,
            source: {
              type: 'order',
              id: orderId,
              customerName: orderData.customerName,
              note: `payment:${payKey}`,
            },
            createdAt: now,
            createdBy: actorUid,
            createdByName: actorName,
          };
          writeLedgerEntryInTransaction({
            txn,
            entry: payEntry,
            accountSnapsById: accountMap,
            accountRunningDeltas: deltas,
            actor: { id: actorUid, name: actorName, email: actorEmail },
            now,
            summaryState,
          });
          postedFinance = true;
        }

        const recognitionPoint = finSettings.saleRecognitionPoint || 'confirmation';
        if (isStatusAtOrPastRecognition(orderData.status, recognitionPoint) && !saleLedgerSnap.exists()) {
          const built = buildOrderSaleRecognitionLines({
            invoiceTotal: roundMoney2(Number(orderData.totalAmount || 0)),
            deliveryChargeBilled: deliveryBilled,
            courierFeeActual,
            prepaidApplied: initialPaid,
            cogsTotal: computeOrderCogsTotal(orderData as Order),
            isOwnDelivery: resolvedCourier.deliveryType === 'own_delivery',
            memo: `Order ${orderId} (${orderData.customerName}) via ${resolvedCourier.courierName}`,
          });
          const totals = assertBalancedLines(built.lines);
          const saleEntry: FinLedgerEntry = {
            id: saleLedgerId,
            date: orderDate,
            type: 'sale',
            amount: totals.totalDebit,
            category: 'Product Sale',
            description: `Sale recognized for Order ${orderId} (${orderData.customerName}) · Total ৳${roundMoney2(orderData.totalAmount || 0).toFixed(2)}`,
            lines: built.lines,
            totalDebit: totals.totalDebit,
            totalCredit: totals.totalCredit,
            accountIds: extractAccountIdsFromLines(built.lines),
            isPreOpening: false,
            isOpening: false,
            sellingBrand: brandCode,
            source: {
              type: 'order',
              id: orderId,
              customerName: orderData.customerName,
              note: `sale:${resolvedCourier.courierId}`,
            },
            createdAt: now,
            createdBy: actorUid,
            createdByName: actorName,
          };
          writeLedgerEntryInTransaction({
            txn,
            entry: saleEntry,
            accountSnapsById: accountMap,
            accountRunningDeltas: deltas,
            actor: { id: actorUid, name: actorName, email: actorEmail },
            now,
            summaryState,
          });
          postedFinance = true;
        }
        writeFinSummaryStateInTransaction(txn, summaryState);
      }

      txn.set(orderRef, sanitized);
      if (isOrderConfirmedForDashboard(orderData.status) || isOrderReturnedForDashboard(orderData.status)) {
        writeDashboardSalesDailyDeltaInTxn(txn, dashSalesDaily, orderDate, null, sanitized as Order, now);
      }
    });

    perfTrackWrite('orders/addOrder', 1);
    if (postedFinance) {
      invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    }
    if (orderData.customerId) {
      updateDoc(doc(db, 'customers', orderData.customerId), {
        brandIds: arrayUnion(brandCode),
      }).catch(() => {});
    }
    const cached = localStore.get<Order[]>('orders') || [];
    localStore.set('orders', [{ id: orderId, ...sanitized } as Order, ...cached]);
    return orderId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `orders/${orderId}`);
  }
}

export async function deleteOrder(id: string): Promise<void> {
  dbCache.orders = null;
  dbCache.invoices = null;
  try {
    const [saleSnap, initPaySnap] = await Promise.all([
      getDoc(doc(db, FIN_COLLECTIONS.LEDGER, getOrderSaleLedgerId(id))),
      getDoc(doc(db, FIN_COLLECTIONS.LEDGER, getOrderPaymentLedgerId(id, 'init'))),
    ]);
    if (saleSnap.exists() || initPaySnap.exists()) {
      throw new Error(
        'This order already has immutable Finance ledger entries. Mark it Returned/Cancelled instead of deleting.'
      );
    }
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
    const q = query(ordersCol, where('customerId', '==', customerId), limit(500));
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

      // 3. Read Finance settings, courier override, deterministic ledger entries, and fin_summary upfront
      const nowFin = Date.now();
      const finOrderDate = getDhakaIsoDate(new Date(updatedOrder.createdAt || nowFin));
      const resolvedCourierPrelim = resolveFinCourierFromOrder(updatedOrder);
      const saleLedgerId = getOrderSaleLedgerId(orderId);
      const revSaleLedgerId = getOrderSaleReversalLedgerId(orderId);
      const [finSettingsSnap, finCourierSnap, saleLedgerSnap, revSaleLedgerSnap, summaryState, existingOrderSnap, dashInvSummary, dashSalesDaily] =
        await Promise.all([
          transaction.get(doc(db, FIN_COLLECTIONS.SETTINGS, 'config')),
          transaction.get(doc(db, FIN_COLLECTIONS.COURIERS, resolvedCourierPrelim.courierId)),
          transaction.get(doc(db, FIN_COLLECTIONS.LEDGER, saleLedgerId)),
          transaction.get(doc(db, FIN_COLLECTIONS.LEDGER, revSaleLedgerId)),
          readFinSummaryRefsInTransaction(transaction, [finOrderDate], nowFin),
          transaction.get(orderDocRef),
          (shouldDeduct || shouldRestore) ? readDashboardInventoryInTxn(transaction) : Promise.resolve(null),
          readDashboardSalesDailyInTxn(transaction, finOrderDate),
        ]);
      if (newStatus === 'Returned/Cancelled' && saleLedgerSnap.exists() && !revSaleLedgerSnap.exists()) {
        const origSaleForDate = saleLedgerSnap.data() as FinLedgerEntry;
        if (origSaleForDate.date && !summaryState.dailyByDate.has(origSaleForDate.date)) {
          const extraDaySnap = await transaction.get(getFinSummaryDailyRef(origSaleForDate.date));
          const merged = createSummaryMutableState(
            null,
            new Map([[origSaleForDate.date, extraDaySnap]]),
            nowFin
          );
          const extraDoc = merged.dailyByDate.get(origSaleForDate.date);
          if (extraDoc) summaryState.dailyByDate.set(origSaleForDate.date, extraDoc);
        }
      }
      const finSettings = normalizeFinSettingsDoc(
        finSettingsSnap.exists() ? (finSettingsSnap.data() as FinSettings) : null
      );
      const effectiveCourier = finCourierSnap.exists()
        ? {
            courierId: finCourierSnap.id,
            courierName: String(finCourierSnap.data()?.name || resolvedCourierPrelim.courierName),
            deliveryType:
              finCourierSnap.data()?.deliveryType === 'own_delivery'
                ? ('own_delivery' as const)
                : ('external_courier' as const),
          }
        : resolvedCourierPrelim;
      
      // --- ALL WRITES MUST GO HERE ---
      // 1. Handle stock updates and stock logs
      const dashInvChanges: ProductChangePair[] = [];
      if (shouldDeduct) {
        const updatedProductDocs = new Map<string, Product>();
        for (const item of updatedOrder.items) {
          const productSnap = productSnaps.get(item.productId);
          if (productSnap && productSnap.exists()) {
            const productData = (updatedProductDocs.get(item.productId) || productSnap.data()) as Product;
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
            const nextProdState: Product = {
              ...productData,
              id: item.productId,
              variants: updatedVariants,
              totalStock: deductTotalStock,
              reservedQty: reservedTotal,
              stockStatus: deductStockStatus,
            };
            updatedProductDocs.set(item.productId, nextProdState);
            transaction.update(productRef, {
              variants: updatedVariants,
              totalStock: deductTotalStock,
              reservedQty: reservedTotal,
              stockStatus: deductStockStatus,
            });
          }
        }
        updatedProductDocs.forEach((nextProd, pid) => {
          const origSnap = productSnaps.get(pid);
          if (origSnap && origSnap.exists()) {
            dashInvChanges.push({
              productId: pid,
              oldProduct: { id: pid, ...(origSnap.data() as Product) },
              newProduct: nextProd,
            });
          }
        });
      } else if (shouldRestore) {
        const updatedProductDocs = new Map<string, Product>();
        for (const item of updatedOrder.items) {
          const productSnap = productSnaps.get(item.productId);
          if (productSnap && productSnap.exists()) {
            const productData = (updatedProductDocs.get(item.productId) || productSnap.data()) as Product;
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
            const nextProdState: Product = {
              ...productData,
              id: item.productId,
              variants: updatedVariants,
              totalStock: restoreTotalStock,
              reservedQty: reservedTotal,
              stockStatus: restoreStockStatus,
            };
            updatedProductDocs.set(item.productId, nextProdState);
            transaction.update(productRef, {
              variants: updatedVariants,
              totalStock: restoreTotalStock,
              reservedQty: reservedTotal,
              stockStatus: restoreStockStatus,
            });
          }
        }
        updatedProductDocs.forEach((nextProd, pid) => {
          const origSnap = productSnaps.get(pid);
          if (origSnap && origSnap.exists()) {
            dashInvChanges.push({
              productId: pid,
              oldProduct: { id: pid, ...(origSnap.data() as Product) },
              newProduct: nextProd,
            });
          }
        });
      }
      if (dashInvSummary && dashInvChanges.length > 0) {
        writeDashboardInventoryDeltaInTxn(transaction, dashInvSummary, dashInvChanges, userId, nowFin);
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

      // 3. Finance Sale Recognition or Return/Cancel Reversal (atomic in same transaction)
      const orderDate = finOrderDate;
      const openingDate = finSettings.openingDate || '2026-12-01';
      const recognitionPoint = finSettings.saleRecognitionPoint || 'confirmation';
      const canAutoPostSale =
        Boolean(finSettings.autoPosting.salesPayments) && orderDate >= openingDate;

      if (canAutoPostSale && isStatusAtOrPastRecognition(newStatus, recognitionPoint) && !saleLedgerSnap.exists()) {
        const deliveryBilled = computeOrderDeliveryBilled(updatedOrder);
        const courierFeeActual = computeOrderCourierFeeActual(
          {
            ...updatedOrder,
            courierId: effectiveCourier.courierId,
            deliveryType: effectiveCourier.deliveryType,
          },
          null,
          undefined
        );
        const built = buildOrderSaleRecognitionLines({
          invoiceTotal: roundMoney2(Number(updatedOrder.totalAmount || 0)),
          deliveryChargeBilled: deliveryBilled,
          courierFeeActual,
          prepaidApplied: roundMoney2(Number(updatedOrder.amountPaid || 0)),
          cogsTotal: computeOrderCogsTotal(updatedOrder),
          isOwnDelivery: effectiveCourier.deliveryType === 'own_delivery',
          memo: `Order ${orderId} (${updatedOrder.customerName}) via ${effectiveCourier.courierName}`,
        });
        const totals = assertBalancedLines(built.lines);
        const saleEntry: FinLedgerEntry = {
          id: saleLedgerId,
          date: orderDate,
          type: 'sale',
          amount: totals.totalDebit,
          category: 'Product Sale',
          description: `Sale recognized for Order ${orderId} (${updatedOrder.customerName}) · Total ৳${roundMoney2(updatedOrder.totalAmount || 0).toFixed(2)} (${effectiveCourier.courierName})`,
          lines: built.lines,
          totalDebit: totals.totalDebit,
          totalCredit: totals.totalCredit,
          accountIds: extractAccountIdsFromLines(built.lines),
          isPreOpening: false,
          isOpening: false,
          ...(updatedOrder.subBrand ? { sellingBrand: normalizeSubBrandCode(updatedOrder.subBrand) } : {}),
          source: {
            type: 'order',
            id: orderId,
            customerName: updatedOrder.customerName,
            note: `sale:${effectiveCourier.courierId}`,
          },
          createdAt: nowFin,
          createdBy: userId,
          createdByName: userName,
        };
        writeLedgerEntryInTransaction({
          txn: transaction,
          entry: saleEntry,
          accountSnapsById: new Map(),
          accountRunningDeltas: new Map(),
          actor: { id: userId, name: userName, email: auth?.currentUser?.email || '' },
          now: nowFin,
          summaryState,
        });
        updatedOrder.deliveryType = effectiveCourier.deliveryType;
        updatedOrder.courierId = effectiveCourier.courierId;
        updatedOrder.deliveryChargeBilled = deliveryBilled;
        updatedOrder.courierFeeActual = courierFeeActual;
      } else if (newStatus === 'Returned/Cancelled' && saleLedgerSnap.exists() && !revSaleLedgerSnap.exists()) {
        const origSale = saleLedgerSnap.data() as FinLedgerEntry;
        const revLines = buildReversalLines(origSale.lines);
        const revTotals = assertBalancedLines(revLines);
        const revEntry: FinLedgerEntry = {
          id: revSaleLedgerId,
          date: getDhakaIsoDate(new Date(nowFin)),
          type: 'reversal',
          amount: revTotals.totalDebit,
          category: 'Sale Reversal',
          description: `Reversal of sale for Returned/Cancelled Order ${orderId} (${updatedOrder.customerName})`,
          reversesEntryId: origSale.id,
          reversesEntryType: origSale.type,
          reversesEntryDate: origSale.date,
          reversalReason: 'Order Returned/Cancelled',
          lines: revLines,
          totalDebit: revTotals.totalDebit,
          totalCredit: revTotals.totalCredit,
          accountIds: extractAccountIdsFromLines(revLines),
          isPreOpening: false,
          isOpening: false,
          ...(origSale.sellingBrand ? { sellingBrand: origSale.sellingBrand } : {}),
          source: {
            type: 'order',
            id: orderId,
            customerName: updatedOrder.customerName,
            note: 'cancel_reversal',
          },
          createdAt: nowFin,
          createdBy: userId,
          createdByName: userName,
        };
        writeLedgerEntryInTransaction({
          txn: transaction,
          entry: revEntry,
          accountSnapsById: new Map(),
          accountRunningDeltas: new Map(),
          actor: { id: userId, name: userName, email: auth?.currentUser?.email || '' },
          now: nowFin,
          summaryState,
          targetEntryForReversal: origSale,
        });
      }

      writeFinSummaryStateInTransaction(transaction, summaryState);
      
      // 4. Update the order itself & daily dashboard sales summary
      const sanitizedOrder = sanitizeData(updatedOrder);
      delete sanitizedOrder.id;
      transaction.update(orderDocRef, sanitizedOrder);
      const prevOrderForDash = existingOrderSnap && existingOrderSnap.exists()
        ? ({ id: orderId, ...(existingOrderSnap.data() as Order) } as Order)
        : null;
      writeDashboardSalesDailyDeltaInTxn(
        transaction,
        dashSalesDaily,
        finOrderDate,
        prevOrderForDash,
        { ...(prevOrderForDash || {}), ...sanitizedOrder, id: orderId } as Order,
        nowFin
      );
    });
    invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    dbCache.orders = null;
    dbCache.invoices = null;
    invalidateProductsCache();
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

      const dashOrderDate = getDhakaIsoDate(new Date(existingOrder.createdAt || Date.now()));
      const [invoiceSnap, dashInvSummary, dashSalesDaily] = await Promise.all([
        existingOrder.invoiceId ? transaction.get(doc(db, 'invoices', existingOrder.invoiceId)) : Promise.resolve(null),
        isStockDeducted ? readDashboardInventoryInTxn(transaction) : Promise.resolve(null),
        readDashboardSalesDailyInTxn(transaction, dashOrderDate),
      ]);

      // --- ALL WRITES ---
      const dashInvChanges: ProductChangePair[] = [];
      const updatedProdStateMap = new Map<string, Product>();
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
              updatedProdStateMap.set(productId, {
                ...productData,
                id: productId,
                variants: updatedVariants,
                totalStock,
                reservedQty: reservedTotal,
                stockStatus,
              });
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
      if (dashInvSummary && updatedProdStateMap.size > 0) {
        updatedProdStateMap.forEach((nextProd, pid) => {
          const origSnap = productSnaps.get(pid);
          if (origSnap && origSnap.exists()) {
            dashInvChanges.push({
              productId: pid,
              oldProduct: { id: pid, ...(origSnap.data() as Product) },
              newProduct: nextProd,
            });
          }
        });
        if (dashInvChanges.length > 0) {
          writeDashboardInventoryDeltaInTxn(transaction, dashInvSummary, dashInvChanges, userId, Date.now());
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
      writeDashboardSalesDailyDeltaInTxn(
        transaction,
        dashSalesDaily,
        dashOrderDate,
        existingOrder,
        { ...sanitizedOrderPayload, id: orderId } as Order,
        Date.now()
      );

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
    invalidateProductsCache();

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
  if (!options?.forceRefresh && limitCount) {
    const limitedHit = dbCache.getLimitedInvoices(limitCount);
    if (limitedHit) return limitedHit;
    const freshLim = localStore.getFresh<{ limitCount: number; items: Invoice[] }>('invoices_limited', TXN_PAGE_TTL_MS);
    if (freshLim && freshLim.limitCount >= limitCount) {
      dbCache.setLimitedInvoices(freshLim.limitCount, freshLim.items);
      return freshLim.items.slice(0, limitCount);
    }
  }
  if (!options?.forceRefresh && !limitCount) {
    const freshFull = localStore.getFresh<Invoice[]>('invoices', TXN_PAGE_TTL_MS);
    if (freshFull) {
      dbCache.invoices = freshFull;
      return freshFull;
    }
  }
  const cached = localStore.get<Invoice[]>('invoices');
  if (!auth?.currentUser) {
    return limitCount && cached ? cached.slice(0, limitCount) : (cached || []);
  }
  return dedupeDbRead(`getInvoices:${limitCount || 'all'}`, async () => {
    try {
      const colRef = collection(db, 'invoices');
      const q = limitCount
        ? query(colRef, orderBy('generatedAt', 'desc'), limit(limitCount))
        : query(colRef, orderBy('generatedAt', 'desc'), limit(500));
      const syncKey = limitCount ? 'invoices_limited' : 'invoices';
      const snapshot = await getDocsCacheFirstWhenSynced(q, syncKey, TXN_PAGE_TTL_MS, Boolean(options?.forceRefresh), limitCount);
      if (!snapshot?.metadata?.fromCache) {
        perfTrackRead(`invoices/getInvoices${limitCount ? `(${limitCount})` : ''}`, snapshot.size || 1);
      }
      const list: Invoice[] = [];
      snapshot.forEach((docSnap: any) => {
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
      } else {
        dbCache.setLimitedInvoices(limitCount, list);
        localStore.set('invoices_limited', { limitCount, items: list });
        if (limitCount >= 25) {
          const existingPage = localStore.getFresh<{ pageSize: number }>('invoices_page', TXN_PAGE_TTL_MS);
          if (!existingPage || existingPage.pageSize < limitCount) {
            localStore.set('invoices_page', {
              pageSize: limitCount,
              items: list,
              hasMore: list.length >= limitCount,
              lastSortValue: list[list.length - 1]?.generatedAt ?? null,
            });
          }
        }
        if (!cached || cached.length === 0) {
          localStore.set('invoices', list);
        }
      }
      return list;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      if (cached) {
        return limitCount ? cached.slice(0, limitCount) : cached;
      }
      console.warn('Error fetching invoices, returning empty:', error);
      return [];
    }
  }, Boolean(options?.forceRefresh));
}

function normalizeVerificationInvoiceDoc(id: string, data: any): Invoice {
  return {
    id,
    invoiceNumber: data.invoiceNumber || `INV-${id.substring(0, 8)}`,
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
    ...data,
  } as Invoice;
}

/**
 * Targeted single-record lookup for QR invoice verification.
 * Replaces 500-doc getInvoices() + 500-doc getOrders() full scans with O(1) doc/limit(1) lookups.
 */
export async function findInvoiceForVerification(
  invoiceRef: string
): Promise<{ invoice: Invoice | null; order: Order | null }> {
  const cleanRef = (invoiceRef || '').trim();
  if (!cleanRef) return { invoice: null, order: null };
  const targetLower = cleanRef.toLowerCase();

  // 1. Check local cache first (0 Firestore reads if hit)
  const cachedInvoices = dbCache.invoices || localStore.get<Invoice[]>('invoices') || [];
  const cachedOrders = dbCache.orders || localStore.get<Order[]>('orders') || [];
  const cachedInv = cachedInvoices.find(
    (i) =>
      (i.invoiceNumber && i.invoiceNumber.toLowerCase() === targetLower) ||
      (i.id && i.id.toLowerCase() === targetLower)
  ) || null;
  if (cachedInv) {
    let matchedOrd: Order | null = cachedInv.orderId
      ? cachedOrders.find((o) => o.id === cachedInv.orderId) || null
      : null;
    if (!matchedOrd && cachedInv.orderId && auth?.currentUser) {
      matchedOrd = await getOrderById(cachedInv.orderId).catch(() => null);
    }
    return { invoice: cachedInv, order: matchedOrd };
  }

  const cachedOrdFallback = cachedOrders.find(
    (o) =>
      (o.invoiceId && o.invoiceId.toLowerCase() === targetLower) ||
      (o.id && o.id.toLowerCase() === targetLower)
  ) || null;
  if (cachedOrdFallback) {
    return { invoice: null, order: cachedOrdFallback };
  }

  // Respect Firestore rules when unauthenticated (public verification falls back cleanly to signed QR URL params)
  if (!auth?.currentUser) {
    return { invoice: null, order: null };
  }

  return dedupeDbRead(`findInvoiceForVerification:${targetLower}`, async () => {
    let matchedInvoice: Invoice | null = null;
    let matchedOrder: Order | null = null;

    const invoicesCol = collection(db, 'invoices');
    const numberCandidates = Array.from(new Set([cleanRef, cleanRef.toUpperCase()]));
    for (const candidate of numberCandidates) {
      try {
        const invQuery = query(invoicesCol, where('invoiceNumber', '==', candidate), limit(1));
        const snap = await getDocs(invQuery);
        perfTrackRead('invoices/verifyLookup', snap.size || 1);
        if (!snap.empty) {
          const docSnap = snap.docs[0];
          matchedInvoice = normalizeVerificationInvoiceDoc(docSnap.id, docSnap.data());
          break;
        }
      } catch (err) {
        if (isBreakerOrQuotaStopError(err)) throw err;
      }
    }

    if (!matchedInvoice) {
      try {
        const directInv = await getDoc(doc(db, 'invoices', cleanRef));
        perfTrackRead('invoices/verifyById', 1);
        if (directInv.exists()) {
          matchedInvoice = normalizeVerificationInvoiceDoc(directInv.id, directInv.data());
        }
      } catch (err) {
        if (isBreakerOrQuotaStopError(err)) throw err;
      }
    }

    if (matchedInvoice) {
      if (matchedInvoice.orderId) {
        matchedOrder = await getOrderById(matchedInvoice.orderId).catch(() => null);
      }
      return { invoice: matchedInvoice, order: matchedOrder };
    }

    // Fallback: match direct order ID or order.invoiceId with limit(1)
    try {
      matchedOrder = await getOrderById(cleanRef);
    } catch (err) {
      if (isBreakerOrQuotaStopError(err)) throw err;
    }
    if (!matchedOrder) {
      for (const candidate of numberCandidates) {
        try {
          const ordQuery = query(collection(db, 'orders'), where('invoiceId', '==', candidate), limit(1));
          const snap = await getDocs(ordQuery);
          perfTrackRead('orders/verifyByInvoiceId', snap.size || 1);
          if (!snap.empty) {
            const docSnap = snap.docs[0];
            matchedOrder = { id: docSnap.id, ...(docSnap.data() as any) } as Order;
            break;
          }
        } catch (err) {
          if (isBreakerOrQuotaStopError(err)) throw err;
        }
      }
    }

    return { invoice: null, order: matchedOrder };
  });
}

export async function getInvoicesPage(options?: {
  pageSize?: number;
  cursor?: any;
  dateFrom?: string;
  dateTo?: string;
  forceRefresh?: boolean;
}): Promise<CursorPageResult<Invoice>> {
  const pageSize = Math.max(10, Math.min(options?.pageSize ?? 50, 500));
  const cached = localStore.get<Invoice[]>('invoices') || [];
  if (!options?.forceRefresh && !options?.cursor && !options?.dateFrom && !options?.dateTo) {
    const freshPage = localStore.getFresh<{ pageSize: number; items: Invoice[]; hasMore: boolean; lastSortValue: number | null }>('invoices_page', TXN_PAGE_TTL_MS);
    if (freshPage && freshPage.pageSize >= pageSize) {
      const sliced = freshPage.items.slice(0, pageSize);
      const lastItem = sliced[sliced.length - 1];
      return {
        items: sliced,
        lastDoc: lastItem?.generatedAt !== undefined ? { _sortCursor: lastItem.generatedAt } : null,
        hasMore: sliced.length >= pageSize && (freshPage.hasMore || freshPage.items.length > pageSize),
      };
    }
  }
  if (!auth?.currentUser) {
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
  }
  const hasDateFilter = Boolean(options?.dateFrom || options?.dateTo);
  const fetchFn = async (): Promise<CursorPageResult<Invoice>> => {
    try {
      const colRef = collection(db, 'invoices');
      const constraints: any[] = [];
      if (options?.dateFrom) {
        constraints.push(where('generatedAt', '>=', getDhakaDayStartMs(options.dateFrom)));
      }
      if (options?.dateTo) {
        constraints.push(where('generatedAt', '<=', getDhakaDayEndMs(options.dateTo)));
      }
      constraints.push(orderBy('generatedAt', 'desc'));
      if (options?.cursor) {
        if (typeof options.cursor === 'object' && '_sortCursor' in options.cursor && options.cursor._sortCursor !== undefined) {
          constraints.push(startAfter(options.cursor._sortCursor));
        } else {
          constraints.push(startAfter(options.cursor));
        }
      }
      constraints.push(limit(pageSize));
      const q = query(colRef, ...constraints);
      const snapshot = !options?.cursor && !hasDateFilter
        ? await getDocsCacheFirstWhenSynced(q, 'invoices_page', TXN_PAGE_TTL_MS, Boolean(options?.forceRefresh), pageSize)
        : await getDocs(q);
      if (!snapshot?.metadata?.fromCache) {
        perfTrackRead(`invoices/getInvoicesPage(${pageSize})`, snapshot.size || 1);
      }
      const items: Invoice[] = snapshot.docs.map((docSnap: any) => {
        const data = docSnap.data();
        return {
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
          ...data,
        } as Invoice;
      });
      if (!options?.cursor && !hasDateFilter && items.length > 0) {
        localStore.set('invoices', items);
        localStore.set('invoices_page', {
          pageSize,
          items,
          hasMore: snapshot.docs.length >= pageSize,
          lastSortValue: items[items.length - 1]?.generatedAt ?? null,
        });
        dbCache.setLimitedInvoices(pageSize, items);
        localStore.set('invoices_limited', { limitCount: pageSize, items });
      }
      return {
        items,
        lastDoc: snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null,
        hasMore: snapshot.docs.length >= pageSize,
      };
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('getInvoicesPage fallback to cache:', error);
      return {
        items: options?.cursor ? [] : cached.slice(0, pageSize),
        lastDoc: null,
        hasMore: false,
      };
    }
  };
  return options?.cursor || hasDateFilter
    ? fetchFn()
    : dedupeDbRead(`getInvoicesPage:${pageSize}`, fetchFn, Boolean(options?.forceRefresh));
}

export function subscribeToInvoices(callback: (invoices: Invoice[]) => void, limitCount?: number): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'invoices');
    const effectiveLimit = Math.min(Math.max(limitCount || 200, 1), 500);
    const q = query(colRef, orderBy('generatedAt', 'desc'), limit(effectiveLimit));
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
      if (!isBreakerOrQuotaStopError(error)) {
        getInvoices({ limitCount: effectiveLimit }).then(callback).catch(() => {});
      }
    });
    return () => {
      releaseListener();
      unsubscribe();
    };
  } catch (err) {
    console.warn('Failed to attach subscribeToInvoices:', err);
    if (!isBreakerOrQuotaStopError(err)) {
      getInvoices({ limitCount: limitCount || 200 }).then(callback).catch(() => {});
    }
    return () => {};
  }
}

export async function migrateExistingInvoices(): Promise<{ totalMigrated: number }> {
  try {
    const colRef = collection(db, 'invoices');
    const snapshot = await getDocs(query(colRef, limit(1000)));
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
    
    dbCache.orders = null;
    dbCache.invoices = null;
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
    dbCache.orders = null;
    dbCache.invoices = null;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `invoices/${invoiceId}/void`);
  }
}

export async function recordOrderPayment(
  orderId: string,
  amount: number,
  method: string,
  userId: string,
  userName: string,
  options?: { referenceNo?: string }
): Promise<void> {
  let linkedPreOrderId = '';
  const now = Date.now();
  const payId = `ordpay_${now}_${Math.random().toString(36).slice(2, 7)}`;
  const payLedgerId = getOrderPaymentLedgerId(orderId, payId);
  const finSettingsPrelim = await getFinSettings().catch(() => getDefaultFinSettings());
  const prelimCashAccId = finSettingsPrelim.defaultCashAccountId || 'city_bank';
  let targetAccountId = resolveFinAccountIdForPaymentMethod(method, prelimCashAccId);
  const trimmedRef = options?.referenceNo?.trim() || '';
  const lockId = buildPaymentTxnLockId(method, trimmedRef);

  try {
    const orderRef = doc(db, 'orders', orderId);
    const lockRef = lockId ? doc(db, 'payments_txn_locks', lockId) : null;
    await runTransaction(db, async (transaction) => {
      const orderSnap = await transaction.get(orderRef);
      if (!orderSnap.exists()) {
        throw new Error('Order not found');
      }
      
      const order = orderSnap.data() as Order;
      const resolvedCourierPrelim = resolveFinCourierFromOrder(order);
      if (resolvedCourierPrelim.deliveryType === 'external_courier' && isCodPaymentMethod(method)) {
        throw new Error(
          `Cash on Delivery for external courier orders (${resolvedCourierPrelim.courierName}) cannot be recorded here. Settle courier remittance in Finance -> Courier Settlement.`
        );
      }
      
      // Perform all reads first!
      const invoiceRef = order.invoiceId ? doc(db, 'invoices', order.invoiceId) : null;
      const preOrderRef =
        order.source === 'pre_order' && order.preOrderId
          ? doc(db, 'preOrders', order.preOrderId)
          : null;
      const saleLedgerRef = doc(db, FIN_COLLECTIONS.LEDGER, getOrderSaleLedgerId(orderId));
      const finSettingsRef = doc(db, FIN_COLLECTIONS.SETTINGS, 'config');
      const finAccRef = doc(db, FIN_COLLECTIONS.ACCOUNTS, targetAccountId);
      const payLedgerRef = doc(db, FIN_COLLECTIONS.LEDGER, payLedgerId);

      const payDate = getDhakaIsoDate(new Date(now));
      const orderDashDate = getDhakaIsoDate(new Date(order.createdAt || now));
      const [
        invoiceSnap,
        preOrderSnap,
        finSettingsSnap,
        saleLedgerSnap,
        finAccSnapPrelim,
        payLedgerSnap,
        lockSnap,
        summaryState,
        dashSalesDaily,
      ] = await Promise.all([
        invoiceRef ? transaction.get(invoiceRef) : Promise.resolve(null),
        preOrderRef ? transaction.get(preOrderRef) : Promise.resolve(null),
        transaction.get(finSettingsRef),
        transaction.get(saleLedgerRef),
        transaction.get(finAccRef),
        transaction.get(payLedgerRef),
        lockRef ? transaction.get(lockRef) : Promise.resolve(null),
        readFinSummaryRefsInTransaction(transaction, [payDate], now),
        readDashboardSalesDailyInTxn(transaction, orderDashDate),
      ]);

      if (lockRef && lockSnap?.exists()) {
        const existingLock = lockSnap.data() as {
          preOrderNumber?: string;
          orderId?: string;
          invoiceNumber?: string;
          amount?: number;
        };
        const targetLabel = existingLock.preOrderNumber
          ? `Pre-Order ${existingLock.preOrderNumber}`
          : existingLock.invoiceNumber
          ? `Invoice ${existingLock.invoiceNumber}`
          : existingLock.orderId
          ? `Order ${existingLock.orderId}`
          : 'another payment';
        throw new Error(
          `DUPLICATE_TXN: Transaction ID "${trimmedRef}" (${method}) is already used on ${targetLabel}${
            existingLock.amount ? ` (৳${Number(existingLock.amount).toLocaleString()})` : ''
          }.`
        );
      }

      const finSettings = normalizeFinSettingsDoc(
        finSettingsSnap.exists() ? (finSettingsSnap.data() as FinSettings) : null
      );
      const liveCashAccId = finSettings.defaultCashAccountId || 'city_bank';
      const liveTargetAccountId = resolveFinAccountIdForPaymentMethod(method, liveCashAccId);
      let finAccSnap = finAccSnapPrelim;
      if (liveTargetAccountId !== targetAccountId) {
        targetAccountId = liveTargetAccountId;
        finAccSnap = await transaction.get(doc(db, FIN_COLLECTIONS.ACCOUNTS, targetAccountId));
      }
      const openingDate = finSettings.openingDate || '2026-12-01';
      const shouldAutoPost =
        Boolean(finSettings.autoPosting.salesPayments) && payDate >= openingDate;

      if (shouldAutoPost && !payLedgerSnap.exists()) {
        if (!finAccSnap.exists()) {
          throw new Error(
            `Cannot record payment: Finance account "${targetAccountId}" was not found. Configure accounts in Finance first.`
          );
        }
        const finAcc = { ...(finAccSnap.data() as FinAccount), id: finAccSnap.id };
        if (!finAcc.active) {
          throw new Error(`Cannot record payment: Finance account "${finAcc.name}" is inactive.`);
        }
        const resolvedCourier = resolvedCourierPrelim;
        const isAfterSaleRecognition = saleLedgerSnap.exists();
        const lines = buildOrderPaymentLines({
          amount: roundMoney2(amount),
          account: finAcc,
          isAfterSaleRecognition,
          isOwnDelivery: resolvedCourier.deliveryType === 'own_delivery',
          memo: `Order ${orderId} collection (${method}${trimmedRef ? ` · ${trimmedRef}` : ''}) - ${order.customerName}`,
        });
        const totals = assertBalancedLines(lines);
        const entry: FinLedgerEntry = {
          id: payLedgerId,
          date: payDate,
          type: isAfterSaleRecognition ? 'sale' : 'advance',
          amount: totals.totalDebit,
          category: isAfterSaleRecognition ? 'Sales Collection' : 'Order Prepaid',
          description: `${isAfterSaleRecognition ? 'Collected due' : 'Prepaid'} ৳${roundMoney2(amount).toFixed(2)} via ${finAcc.name} for Order ${orderId} (${order.customerName})${trimmedRef ? ` · TrxID: ${trimmedRef}` : ''}`,
          lines,
          totalDebit: totals.totalDebit,
          totalCredit: totals.totalCredit,
          accountIds: extractAccountIdsFromLines(lines),
          isPreOpening: false,
          isOpening: false,
          ...(order.subBrand ? { sellingBrand: normalizeSubBrandCode(order.subBrand) } : {}),
          source: {
            type: 'order',
            id: orderId,
            customerName: order.customerName,
            note: trimmedRef ? `payment:${payId}:${trimmedRef}` : `payment:${payId}`,
          },
          createdAt: now,
          createdBy: userId,
          createdByName: userName,
        };
        writeLedgerEntryInTransaction({
          txn: transaction,
          entry,
          accountSnapsById: new Map([[finAcc.id, finAcc]]),
          accountRunningDeltas: new Map(),
          actor: { id: userId, name: userName, email: auth?.currentUser?.email || '' },
          now,
          summaryState,
        });
        writeFinSummaryStateInTransaction(transaction, summaryState);
      }

      if (lockRef && lockId) {
        transaction.set(
          lockRef,
          sanitizeData({
            id: lockId,
            method,
            normalizedMethod: lockId.split('_')[0] || method.toUpperCase(),
            normalizedReferenceNo: normalizePaymentTxnRef(trimmedRef),
            referenceNo: trimmedRef,
            source: 'order',
            orderId,
            ...(order.invoiceId ? { invoiceNumber: order.invoiceId } : {}),
            paymentId: payId,
            amount: roundMoney2(amount),
            status: 'verified',
            createdBy: userId,
            createdByName: userName,
            createdAt: now,
            verifiedBy: userId,
            verifiedByName: userName,
            verifiedAt: now,
          })
        );
      }
      
      // Now perform order/invoice/preOrder writes atomically
      const paymentHistory = order.paymentHistory || [];
      const newHistoryEntry: OrderPaymentHistory = {
        id: payId,
        amount,
        method,
        ...(trimmedRef ? { referenceNo: trimmedRef } : {}),
        date: now,
        recordedBy: userName,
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
      writeDashboardSalesDailyDeltaInTxn(
        transaction,
        dashSalesDaily,
        orderDashDate,
        order,
        {
          ...order,
          paymentHistory: updatedHistory,
          amountPaid: newAmountPaid,
          amountDue: newAmountDue,
          paymentStatus: newPaymentStatus,
        },
        now
      );
      
      // Update active invoice if exists
      if (invoiceSnap && invoiceSnap.exists() && !invoiceSnap.data().voided && invoiceRef) {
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
            updatedAt: now,
            updatedBy: userId,
          })
        );
      }
    });

    // Invalidate caches to ensure real-time sync
    dbCache.orders = null;
    dbCache.invoices = null;
    invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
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
  paymentIndex: number,
  options?: { overdraftOverrideReason?: string }
): Promise<Order> {
  let linkedPreOrderId = '';
  const now = Date.now();
  try {
    const orderRef = doc(db, 'orders', orderId);
    let updatedOrderResult: Order | null = null;

    // Pre-fetch order briefly to know deterministic payment ledger key so ALL reads in transaction happen cleanly upfront
    const [preSnap, finSettingsPrelim] = await Promise.all([
      getDoc(orderRef),
      getFinSettings().catch(() => getDefaultFinSettings()),
    ]);
    if (!preSnap.exists()) {
      throw new Error('Order not found');
    }
    const prelimOrder = preSnap.data() as Order;
    const prelimHistory = prelimOrder.paymentHistory || [];
    const targetPay = prelimHistory[paymentIndex];
    const prelimPayKey = targetPay?.id || (paymentIndex === 0 ? 'init' : `h_${paymentIndex}`);
    const origLedgerId = getOrderPaymentLedgerId(orderId, prelimPayKey);
    const revLedgerId = getOrderPaymentReversalLedgerId(orderId, prelimPayKey);
    const fallbackAccId = resolveFinAccountIdForPaymentMethod(
      targetPay?.method,
      finSettingsPrelim.defaultCashAccountId || 'city_bank'
    );

    await runTransaction(db, async (transaction) => {
      const invoiceRef = prelimOrder.invoiceId ? doc(db, 'invoices', prelimOrder.invoiceId) : null;
      const preOrderRef =
        prelimOrder.source === 'pre_order' && prelimOrder.preOrderId
          ? doc(db, 'preOrders', prelimOrder.preOrderId)
          : null;

      const prelimDashDate = getDhakaIsoDate(new Date(prelimOrder.createdAt || now));
      const [orderSnap, invoiceSnap, preOrderSnap, origLedgerSnap, revLedgerSnap, fallbackAccSnap, dashSalesDaily] =
        await Promise.all([
          transaction.get(orderRef),
          invoiceRef ? transaction.get(invoiceRef) : Promise.resolve(null),
          preOrderRef ? transaction.get(preOrderRef) : Promise.resolve(null),
          transaction.get(doc(db, FIN_COLLECTIONS.LEDGER, origLedgerId)),
          transaction.get(doc(db, FIN_COLLECTIONS.LEDGER, revLedgerId)),
          transaction.get(doc(db, FIN_COLLECTIONS.ACCOUNTS, fallbackAccId)),
          readDashboardSalesDailyInTxn(transaction, prelimDashDate),
        ]);

      if (!orderSnap.exists()) {
        throw new Error('Order not found');
      }

      const order = orderSnap.data() as Order;
      const paymentHistory = [...(order.paymentHistory || [])];
      if (paymentIndex < 0 || paymentIndex >= paymentHistory.length) {
        throw new Error('Payment record index out of range');
      }

      if (paymentHistory[paymentIndex]?.isPreOrderAdvance) {
        throw new Error(
          'Pre-Order advance entry cannot be deleted from Order payment history. Manage pre-order reversals from Pre-Order Management.'
        );
      }

      if (origLedgerSnap.exists() && !revLedgerSnap.exists()) {
        const origEntry = origLedgerSnap.data() as FinLedgerEntry;
        const summaryState = await readFinSummaryRefsInTransaction(
          transaction,
          [origEntry.date],
          now
        );
        const accMap = new Map<string, FinAccount>();
        if (fallbackAccSnap && fallbackAccSnap.exists()) {
          accMap.set(fallbackAccSnap.id, { ...(fallbackAccSnap.data() as FinAccount), id: fallbackAccSnap.id });
        }
        const origAccIds = extractAccountIdsFromLines(origEntry.lines);
        for (const origAccId of origAccIds) {
          if (!accMap.has(origAccId)) {
            const extraAccSnap = await transaction.get(doc(db, FIN_COLLECTIONS.ACCOUNTS, origAccId));
            if (extraAccSnap.exists()) {
              accMap.set(extraAccSnap.id, { ...(extraAccSnap.data() as FinAccount), id: extraAccSnap.id });
            }
          }
        }
        const revLines = buildReversalLines(origEntry.lines);
        const revTotals = assertBalancedLines(revLines);
        const actorUid = auth?.currentUser?.uid || 'staff';
        const actorEmail = auth?.currentUser?.email || '';
        const revEntry: FinLedgerEntry = {
          id: revLedgerId,
          date: getDhakaIsoDate(new Date(now)),
          type: 'reversal',
          amount: revTotals.totalDebit,
          category: 'Payment Reversal',
          description: `Reversal of deleted order payment ৳${origEntry.amount.toFixed(2)} on Order ${orderId}`,
          reversesEntryId: origEntry.id,
          reversesEntryType: origEntry.type,
          reversesEntryDate: origEntry.date,
          reversalReason: 'Order payment entry deleted',
          lines: revLines,
          totalDebit: revTotals.totalDebit,
          totalCredit: revTotals.totalCredit,
          accountIds: extractAccountIdsFromLines(revLines),
          isPreOpening: false,
          isOpening: false,
          ...(origEntry.sellingBrand ? { sellingBrand: origEntry.sellingBrand } : {}),
          source: {
            type: 'order',
            id: orderId,
            customerName: order.customerName,
            note: `payment_deleted:${prelimPayKey}`,
          },
          createdAt: now,
          createdBy: actorUid,
          createdByName: actorEmail || 'Staff',
        };
        writeLedgerEntryInTransaction({
          txn: transaction,
          entry: revEntry,
          accountSnapsById: accMap,
          accountRunningDeltas: new Map(),
          actor: { id: actorUid, name: actorEmail || 'Staff', email: actorEmail },
          now,
          summaryState,
          targetEntryForReversal: origEntry,
          overdraftOverrideReason: options?.overdraftOverrideReason,
        });
        writeFinSummaryStateInTransaction(transaction, summaryState);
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
      writeDashboardSalesDailyDeltaInTxn(
        transaction,
        dashSalesDaily,
        prelimDashDate,
        order,
        { ...order, ...orderUpdates },
        now
      );

      if (invoiceSnap && invoiceSnap.exists() && !invoiceSnap.data().voided && invoiceRef) {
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
            updatedAt: now,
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
    invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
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
    const snapshot = await getDocs(query(colRef, limit(500)));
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

export async function getSuppliers(forceRefresh: boolean = false): Promise<Supplier[]> {
  if (!auth?.currentUser) return [];
  if (!forceRefresh && dbCache.suppliers) return dbCache.suppliers;
  const freshCached = !forceRefresh ? localStore.getFresh<Supplier[]>('suppliers', DIRECTORY_TTL_MS) : null;
  if (freshCached) {
    dbCache.suppliers = freshCached;
    return freshCached;
  }
  const cached = localStore.get<Supplier[]>('suppliers');
  return dedupeDbRead('getSuppliers', async () => {
    try {
      const colRef = collection(db, 'suppliers');
      const q = query(colRef, orderBy('createdAt', 'desc'), limit(250));
      const snapshot = await getDocsCacheFirstWhenSynced(q, 'suppliers', DIRECTORY_TTL_MS, forceRefresh);
      if (!snapshot?.metadata?.fromCache) {
        perfTrackRead('suppliers/getSuppliers', snapshot.size || 1);
      }
      const list: Supplier[] = [];
      snapshot.forEach((docSnap: any) => {
        list.push(mapSupplierDoc(docSnap));
      });
      dbCache.suppliers = list;
      localStore.set('suppliers', list);
      return list;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('Error fetching suppliers, returning cached:', error);
      if (cached) {
        dbCache.suppliers = cached;
        return cached;
      }
      return [];
    }
  }, forceRefresh);
}

export async function getSuppliersPage(options?: {
  pageSize?: number;
  cursor?: any;
  forceRefresh?: boolean;
}): Promise<CursorPageResult<Supplier>> {
  const pageSize = Math.max(10, Math.min(options?.pageSize ?? 50, 500));
  const cached = localStore.get<Supplier[]>('suppliers') || [];
  if (!options?.forceRefresh && !options?.cursor) {
    const freshPage = localStore.getFresh<{ pageSize: number; items: Supplier[]; hasMore: boolean; lastSortValue: number | null }>('suppliers_page', DIRECTORY_TTL_MS);
    if (freshPage && freshPage.pageSize >= pageSize) {
      const sliced = freshPage.items.slice(0, pageSize);
      const lastItem = sliced[sliced.length - 1];
      return {
        items: sliced,
        lastDoc: lastItem?.createdAt !== undefined ? { _sortCursor: lastItem.createdAt } : null,
        hasMore: sliced.length >= pageSize && (freshPage.hasMore || freshPage.items.length > pageSize),
      };
    }
  }
  if (!auth?.currentUser) {
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
  }
  const fetchFn = async (): Promise<CursorPageResult<Supplier>> => {
    try {
      const colRef = collection(db, 'suppliers');
      const constraints: any[] = [orderBy('createdAt', 'desc')];
      if (options?.cursor) {
        if (typeof options.cursor === 'object' && '_sortCursor' in options.cursor && options.cursor._sortCursor !== undefined) {
          constraints.push(startAfter(options.cursor._sortCursor));
        } else {
          constraints.push(startAfter(options.cursor));
        }
      }
      constraints.push(limit(pageSize));
      const q = query(colRef, ...constraints);
      const snapshot = !options?.cursor
        ? await getDocsCacheFirstWhenSynced(q, 'suppliers_page', DIRECTORY_TTL_MS, Boolean(options?.forceRefresh), pageSize)
        : await getDocs(q);
      if (!snapshot?.metadata?.fromCache) {
        perfTrackRead(`suppliers/getSuppliersPage(${pageSize})`, snapshot.size || 1);
      }
      const items = snapshot.docs.map((docSnap: any) => mapSupplierDoc(docSnap));
      if (!options?.cursor && items.length > 0) {
        localStore.set('suppliers', items);
        localStore.set('suppliers_page', {
          pageSize,
          items,
          hasMore: snapshot.docs.length >= pageSize,
          lastSortValue: items[items.length - 1]?.createdAt ?? null,
        });
      }
      return {
        items,
        lastDoc: snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null,
        hasMore: snapshot.docs.length >= pageSize,
      };
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('getSuppliersPage fallback to cache:', error);
      return {
        items: options?.cursor ? [] : cached.slice(0, pageSize),
        lastDoc: null,
        hasMore: false,
      };
    }
  };
  return options?.cursor ? fetchFn() : dedupeDbRead(`getSuppliersPage:${pageSize}`, fetchFn, Boolean(options?.forceRefresh));
}

export async function getSuppliersSummaryAggregate(): Promise<{
  totalCount: number;
  totalPurchases: number;
  totalOutstandingDue: number;
}> {
  if (!auth?.currentUser) {
    return { totalCount: 0, totalPurchases: 0, totalOutstandingDue: 0 };
  }
  try {
    const aggSnap = await getAggregateFromServer(collection(db, 'suppliers'), {
      totalCount: count(),
      totalOpeningBalance: sum('openingBalance'),
      totalPurchases: sum('totalPurchases'),
      totalPaid: sum('totalPaid'),
    });
    perfTrackRead('suppliers/aggregateSum', 1);
    const data = aggSnap.data() as any;
    const totalOpeningBalance = Number(data.totalOpeningBalance) || 0;
    const totalPurchases = Number(data.totalPurchases) || 0;
    const totalPaid = Number(data.totalPaid) || 0;
    return {
      totalCount: Number(data.totalCount) || 0,
      totalPurchases,
      totalOutstandingDue: totalOpeningBalance + totalPurchases - totalPaid,
    };
  } catch {
    const all = await getSuppliers().catch(() => [] as Supplier[]);
    return {
      totalCount: all.length,
      totalPurchases: all.reduce((s, sup) => s + (sup.totalPurchases || 0), 0),
      totalOutstandingDue: all.reduce((s, sup) => s + (sup.outstandingDue || 0), 0),
    };
  }
}

export function subscribeToSuppliers(callback: (suppliers: Supplier[]) => void): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'suppliers');
    const q = query(colRef, orderBy('createdAt', 'desc'), limit(250));
    const releaseListener = perfTrackListener('suppliers/subscribe');
    const unsubscribe = onSnapshot(q, (snapshot) => {
      if (!snapshot?.metadata?.fromCache) {
        perfTrackRead('suppliers/snapshot', snapshot.docChanges().length || 1);
      }
      const list: Supplier[] = [];
      snapshot.forEach((docSnap) => {
        list.push(mapSupplierDoc(docSnap));
      });
      dbCache.suppliers = list;
      localStore.set('suppliers', list);
      callback(list);
    }, (error) => {
      console.warn('subscribeToSuppliers listener notice:', error);
      if (!isBreakerOrQuotaStopError(error)) {
        getSuppliers().then(callback).catch(() => {});
      }
    });
    return () => {
      releaseListener();
      unsubscribe();
    };
  } catch (err) {
    console.warn('Failed to attach subscribeToSuppliers:', err);
    if (!isBreakerOrQuotaStopError(err)) {
      getSuppliers().then(callback).catch(() => {});
    }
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
export async function getSupplierPayments(
  supplierId?: string,
  forceRefresh: boolean = false
): Promise<SupplierPayment[]> {
  const cacheKey = `supplier_payments_${supplierId || 'ALL'}`;
  if (!forceRefresh) {
    const freshCached = localStore.getFresh<SupplierPayment[]>(cacheKey, NOTIF_TTL_MS);
    if (freshCached) return freshCached;
  }
  const staleCached = localStore.get<SupplierPayment[]>(cacheKey) || [];
  if (!auth?.currentUser) return staleCached;
  try {
    const colRef = collection(db, 'supplierPayments');
    const q = supplierId
      ? query(colRef, where('supplierId', '==', supplierId), orderBy('createdAt', 'desc'), limit(150))
      : query(colRef, orderBy('createdAt', 'desc'), limit(150));
    const snapshot = await getDocs(q);
    perfTrackRead(`supplierPayments/get(${supplierId ? 'bySupplier' : 'all'})`, snapshot.size || 1);
    const list: SupplierPayment[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...docSnap.data() } as SupplierPayment);
    });
    localStore.set(cacheKey, list);
    return list;
  } catch (error) {
    // Fallback if missing index
    try {
      const colRef = collection(db, 'supplierPayments');
      const snapshot = await getDocs(query(colRef, limit(150)));
      perfTrackRead('supplierPayments/getFallback', snapshot.size || 1);
      const list: SupplierPayment[] = [];
      snapshot.forEach(docSnap => {
        list.push({ id: docSnap.id, ...docSnap.data() } as SupplierPayment);
      });
      const filtered = supplierId ? list.filter(p => p.supplierId === supplierId) : list;
      const sorted = filtered.sort((a, b) => b.createdAt - a.createdAt);
      localStore.set(cacheKey, sorted);
      return sorted;
    } catch (inner) {
      if (staleCached.length > 0) return staleCached;
      handleFirestoreError(inner, OperationType.LIST, 'supplierPayments');
      return [];
    }
  }
}

export async function addSupplierPayment(
  paymentData: Omit<SupplierPayment, 'id' | 'createdAt'>
): Promise<string> {
  localStore.invalidate('supplier_payments_ALL');
  if (paymentData.supplierId) {
    localStore.invalidate(`supplier_payments_${paymentData.supplierId}`);
  }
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

export async function getNotifications(
  throwOnError = false,
  options?: { limitCount?: number; forceRefresh?: boolean }
): Promise<AppNotification[]> {
  if (!auth?.currentUser) return [];
  const lim = Math.max(5, Math.min(options?.limitCount ?? 15, 50));
  if (!options?.forceRefresh) {
    const fresh = localStore.getFresh<{ limitCount: number; items: AppNotification[] }>('notifications_cache', NOTIF_TTL_MS);
    if (fresh && fresh.limitCount >= lim) {
      return fresh.items.slice(0, lim);
    }
  }
  return dedupeDbRead(`getNotifications:${lim}`, async () => {
    try {
      const colRef = collection(db, 'notifications');
      const q = query(colRef, orderBy('createdAt', 'desc'), limit(lim));
      const snapshot = await getDocsCacheFirstWhenSynced(q, 'notifications_cache', NOTIF_TTL_MS, Boolean(options?.forceRefresh));
      if (!snapshot?.metadata?.fromCache) {
        perfTrackRead('notifications/get', snapshot.size || 1);
      }
      const list: AppNotification[] = [];
      snapshot.forEach((docSnap: any) => {
        list.push({ id: docSnap.id, ...docSnap.data() } as AppNotification);
      });
      localStore.set('notifications_cache', { limitCount: lim, items: list });
      return list;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('Unable to fetch remote notifications:', error);
      if (throwOnError) throw error;
      return [];
    }
  }, Boolean(options?.forceRefresh));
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
    const snapshot = await getDocs(query(colRef, limit(100)));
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
    if (isBreakerOrQuotaStopError(error)) throw error;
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
      const snap = await getDocs(query(colRef, limit(1000)));
      perfTrackRead(`${col}/exportAllData`, snap.size || 1);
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
  localStore.invalidate('audit_logs_latest');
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

export async function getAuditLogs(forceRefresh: boolean = false): Promise<AuditLog[]> {
  if (!forceRefresh) {
    const fresh = localStore.getFresh<AuditLog[]>('audit_logs_latest', NOTIF_TTL_MS);
    if (fresh) return fresh;
  }
  const stale = localStore.get<AuditLog[]>('audit_logs_latest');
  if (!auth?.currentUser) return stale || [];
  return dedupeDbRead('getAuditLogs', async () => {
    try {
      const colRef = collection(db, 'auditLogs');
      const q = query(colRef, orderBy('timestamp', 'desc'), limit(100));
      const snapshot = await getDocsCacheFirstWhenSynced(q, 'audit_logs_latest', NOTIF_TTL_MS, forceRefresh);
      if (!snapshot?.metadata?.fromCache) {
        perfTrackRead('auditLogs/getAuditLogs', snapshot.size || 1);
      }
      const logs: AuditLog[] = [];
      snapshot.forEach((docSnap: any) => {
        logs.push({ id: docSnap.id, ...docSnap.data() } as AuditLog);
      });
      localStore.set('audit_logs_latest', logs);
      return logs;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.error('Failed to fetch audit logs:', error);
      return stale || [];
    }
  }, forceRefresh);
}

// (Login history and session revocation helpers extracted to ./sessionProfile and re-exported above)

