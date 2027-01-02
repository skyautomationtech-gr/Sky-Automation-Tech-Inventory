import { 
  collection, 
  doc, 
  documentId,
  getDoc, 
  getDocs, 
  getDocsFromCache,
  getDocsFromServer,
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
  arrayUnion,
  increment,
  QueryDocumentSnapshot,
  DocumentData,
  type Transaction,
  isBreakerOrQuotaStopError,
} from './meteredFirestore';
import { pushProductToReseller } from '../services/resellerSync';
import { normalizeProductImages } from '../utils/productImageUpload';
import { db, auth } from './config';
import { perfTrackRead, perfTrackWrite } from '../utils/perfLogger';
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
  readDashboardSalesPeriodInTxn,
  reconcilePendingProductsCountInTxn,
  syncCachedPendingProductsCount,
  writeDashboardInventoryDeltaInTxn,
  writeDashboardSalesPeriodDeltaInTxn,
  type ProductChangePair,
} from './dashboardSummary';
import {
  parseOptionalPrice,
  runWithNonBlockingStaffCatalogMirror,
  updateStaffCatalogStockInTxn,
  writeStaffCatalogMirrorInTxn,
} from '../utils/staffCatalog';
import { maybeSchedulePublicCatalogRebuildOnProductChange } from '../utils/publicCatalog';
import {
  PRODUCT_BARCODE_INDEX_COLLECTION,
  PRODUCT_SKU_INDEX_COLLECTION,
  DuplicateProductKeyError,
  collectProductUniqueKeys,
  isDuplicateProductKeyError,
  sanitizeIdempotencyDocId,
  type UniqueKeyEntry,
} from '../utils/pendingDuplicates';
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
  computeNextSkuNumberFromSources,
  formatNewProductSku,
  formatVariantLabel,
  getSessionSkuCacheEntry,
  getVariantAvailableStock,
  getProductAvailableStock,
  isNewFormatProductSku,
  markSessionSkuDbMax,
  normalizeAttributeCompareKey,
  normalizeAttributeName,
  parseNewProductSkuSeq,
  recordSavedNewProductSku,
  resolveSubBrandSkuLetter,
  resolveVariantCostPrice,
  resolveVariantReorderThreshold,
  resolveVariantSellingPrice,
  resolveVariantSkuFallback,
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
  SubBrand,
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
        (minExpectedCount === undefined
          ? true
          : !cachedSnap.empty && (cachedSnap.size >= minExpectedCount || cachedSnap.size > 0))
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

function upsertCategoryInCache(cat: Category): void {
  const existing = dbCache.categories || localStore.get<Category[]>('categories');
  if (!Array.isArray(existing)) return;
  const idx = existing.findIndex((c) => c.id === cat.id);
  const next = idx !== -1 ? existing.map((c, i) => (i === idx ? cat : c)) : [...existing, cat];
  dbCache.categories = next;
  localStore.set('categories', next);
  localStore.markSynced('categories');
}

function removeCategoriesFromCache(idsToDelete: Set<string>): void {
  const existing = dbCache.categories || localStore.get<Category[]>('categories');
  if (!Array.isArray(existing)) return;
  const next = existing.filter((c) => !idsToDelete.has(c.id));
  dbCache.categories = next;
  localStore.set('categories', next);
  localStore.markSynced('categories');
}

export async function addCategory(name: string, level: 'main' | 'sub' | 'child' = 'main', parentId: string | null = null): Promise<Category> {
  try {
    const colRef = collection(db, 'categories');
    const data = sanitizeData({ name, level, parentId });
    const docRef = await addDoc(colRef, data);
    const created: Category = { id: docRef.id, name, level, parentId };
    upsertCategoryInCache(created);
    return created;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'categories');
  }
}

export async function updateCategory(id: string, name: string, level: 'main' | 'sub' | 'child' = 'main', parentId: string | null = null): Promise<void> {
  try {
    const docRef = doc(db, 'categories', id);
    const data = sanitizeData({ name, level, parentId });
    await updateDoc(docRef, data);
    upsertCategoryInCache({ id, name, level, parentId });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'categories/' + id);
  }
}

export async function deleteCategory(id: string): Promise<string[]> {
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

    const deleteIdList = Array.from(idsToDelete);
    for (let i = 0; i < deleteIdList.length; i += 400) {
      const batch = writeBatch(db);
      for (const deleteId of deleteIdList.slice(i, i + 400)) {
        batch.delete(doc(db, 'categories', deleteId));
      }
      await batch.commit();
    }
    removeCategoriesFromCache(idsToDelete);
    return deleteIdList;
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

function upsertBrandInCache(brand: Brand): void {
  const existing = dbCache.brands || localStore.get<Brand[]>('brands');
  if (!Array.isArray(existing)) return;
  const idx = existing.findIndex((b) => b.id === brand.id);
  const next =
    idx !== -1
      ? existing.map((b, i) => (i === idx ? { ...b, ...brand } : b))
      : [...existing, brand];
  dbCache.brands = next;
  localStore.set('brands', next);
  localStore.markSynced('brands');
}

function removeBrandFromCache(id: string): void {
  const existing = dbCache.brands || localStore.get<Brand[]>('brands');
  if (!Array.isArray(existing)) return;
  const next = existing.filter((b) => b.id !== id);
  dbCache.brands = next;
  localStore.set('brands', next);
  localStore.markSynced('brands');
}

export async function addBrand(
  name: string,
  logoUrl?: string,
  associatedSubBrands?: string[],
  associatedCategories?: string[]
): Promise<Brand> {
  try {
    const colRef = collection(db, 'brands');
    const brandData: any = { name: name.trim() };
    if (logoUrl !== undefined) brandData.logoUrl = logoUrl;
    if (associatedSubBrands !== undefined) brandData.associatedSubBrands = associatedSubBrands;
    if (associatedCategories !== undefined) brandData.associatedCategories = associatedCategories;
    brandData.createdAt = Date.now();
    const docRef = await addDoc(colRef, brandData);
    const created: Brand = { id: docRef.id, ...brandData };
    upsertBrandInCache(created);
    return created;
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
  try {
    const docRef = doc(db, 'brands', id);
    const updatePayload: any = { name: name.trim() };
    if (logoUrl !== undefined) updatePayload.logoUrl = logoUrl;
    if (associatedSubBrands !== undefined) updatePayload.associatedSubBrands = associatedSubBrands;
    if (associatedCategories !== undefined) updatePayload.associatedCategories = associatedCategories;
    await updateDoc(docRef, updatePayload);
    upsertBrandInCache({ id, ...updatePayload } as Brand);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'brands/' + id);
  }
}

export async function deleteBrand(id: string): Promise<void> {
  const docRef = doc(db, 'brands', id);
  try {
    await deleteDoc(docRef);
    removeBrandFromCache(id);
  } catch (error) {
    console.error('deleteBrand failed:', error);
    throw error;
  }
}

// ==========================================
// PRODUCT COLORS & MODELS
// ==========================================
export async function getProductColors(forceRefresh: boolean = false): Promise<ProductColor[]> {
  const sanitizeList = (list: ProductColor[]): ProductColor[] =>
    list
      .map((c) => ({ id: c.id, name: normalizeAttributeName(c.name) }))
      .filter((c) => Boolean(c.id && c.name));

  if (!forceRefresh && dbCache.colors) return dbCache.colors;
  const freshCached = !forceRefresh ? localStore.getFresh<ProductColor[]>('product_colors', REF_DATA_TTL_MS) : null;
  if (freshCached) {
    const cleanFresh = sanitizeList(freshCached);
    dbCache.colors = cleanFresh;
    return cleanFresh;
  }
  const cached = localStore.get<ProductColor[]>('product_colors');
  if (!auth?.currentUser) return cached ? sanitizeList(cached) : [];
  return dedupeDbRead('getProductColors', async () => {
    try {
      const colRef = collection(db, 'productColors');
      const querySnapshot = await getDocsCacheFirstWhenSynced(query(colRef, limit(300)), 'product_colors', REF_DATA_TTL_MS, forceRefresh);
      if (!querySnapshot?.metadata?.fromCache) {
        perfTrackRead('productColors/get', querySnapshot.size || 1);
      }
      const colors: ProductColor[] = [];
      querySnapshot.forEach((docSnap) => {
        const data = docSnap.data() as { name?: unknown };
        const cleanName = normalizeAttributeName(typeof data?.name === 'string' ? data.name : '');
        if (cleanName) {
          // Intentionally ignore legacy hexCode field on old Firestore documents
          colors.push({ id: docSnap.id, name: cleanName });
        }
      });
      dbCache.colors = colors;
      localStore.set('product_colors', colors);
      return colors;
    } catch (error) {
      if (isBreakerOrQuotaStopError(error)) throw error;
      console.warn('Error fetching colors, returning empty:', error);
      return cached ? sanitizeList(cached) : [];
    }
  }, forceRefresh);
}

function upsertColorInCache(color: ProductColor): void {
  const existing = dbCache.colors || localStore.get<ProductColor[]>('product_colors');
  if (!Array.isArray(existing)) return;
  const cleanEntry: ProductColor = { id: color.id, name: normalizeAttributeName(color.name) };
  const idx = existing.findIndex((c) => c.id === cleanEntry.id);
  const next =
    idx !== -1
      ? existing.map((c, i) => (i === idx ? cleanEntry : { id: c.id, name: normalizeAttributeName(c.name) }))
      : [...existing.map((c) => ({ id: c.id, name: normalizeAttributeName(c.name) })), cleanEntry];
  dbCache.colors = next;
  localStore.set('product_colors', next);
  localStore.markSynced('product_colors');
}

function removeColorFromCache(id: string): void {
  const existing = dbCache.colors || localStore.get<ProductColor[]>('product_colors');
  if (!Array.isArray(existing)) return;
  const next = existing
    .filter((c) => c.id !== id)
    .map((c) => ({ id: c.id, name: normalizeAttributeName(c.name) }));
  dbCache.colors = next;
  localStore.set('product_colors', next);
  localStore.markSynced('product_colors');
}

export async function addProductColor(name: string): Promise<ProductColor> {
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
    return { id: existingMatch.id, name: existingMatch.name };
  }

  try {
    const colRef = collection(db, 'productColors');
    // Targeted 1-doc lookup to avoid race duplicates without scanning the whole collection
    const snap = await getDocs(query(colRef, where('name', '==', cleanName), limit(1)));
    perfTrackRead('productColors/dupCheck', snap.size || 1);
    if (!snap.empty) {
      const d = snap.docs[0];
      const data = d.data() as { name?: unknown };
      const found: ProductColor = {
        id: d.id,
        name: normalizeAttributeName(typeof data?.name === 'string' ? data.name : cleanName),
      };
      upsertColorInCache(found);
      return found;
    }

    const docRef = await addDoc(colRef, { name: cleanName });
    const created: ProductColor = { id: docRef.id, name: cleanName };
    upsertColorInCache(created);
    return created;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'productColors');
  }
}

export async function updateProductColor(id: string, name: string): Promise<void> {
  const cleanName = normalizeAttributeName(name);
  if (!cleanName) {
    throw new Error('Color name cannot be empty.');
  }
  const existingList = await getProductColors();
  const targetKey = normalizeAttributeCompareKey(cleanName);
  const duplicate = existingList.find(
    (c) => c.id !== id && normalizeAttributeCompareKey(c.name) === targetKey
  );
  if (duplicate) {
    throw new Error(`Color "${duplicate.name}" already exists.`);
  }
  try {
    const docRef = doc(db, 'productColors', id);
    await updateDoc(docRef, { name: cleanName });
    upsertColorInCache({ id, name: cleanName });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'productColors/' + id);
  }
}

export async function deleteProductColor(id: string): Promise<void> {
  const docRef = doc(db, 'productColors', id);
  try {
    await deleteDoc(docRef);
    removeColorFromCache(id);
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

function upsertModelInCache(model: ProductModel): void {
  const existing = dbCache.models || localStore.get<ProductModel[]>('product_models');
  if (!Array.isArray(existing)) return;
  const idx = existing.findIndex((m) => m.id === model.id);
  const next =
    idx !== -1
      ? existing.map((m, i) => (i === idx ? { ...m, ...model } : m))
      : [...existing, model];
  dbCache.models = next;
  localStore.set('product_models', next);
  localStore.markSynced('product_models');
}

function removeModelFromCache(id: string): void {
  const existing = dbCache.models || localStore.get<ProductModel[]>('product_models');
  if (!Array.isArray(existing)) return;
  const next = existing.filter((m) => m.id !== id);
  dbCache.models = next;
  localStore.set('product_models', next);
  localStore.markSynced('product_models');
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

  try {
    const colRef = collection(db, 'productModels');
    const snap = await getDocs(query(colRef, where('name', '==', cleanName), limit(1)));
    perfTrackRead('productModels/dupCheck', snap.size || 1);
    if (!snap.empty) {
      const d = snap.docs[0];
      const data = d.data() as any;
      const found: ProductModel = { id: d.id, name: data.name };
      upsertModelInCache(found);
      return found;
    }

    const docRef = await addDoc(colRef, { name: cleanName });
    const created: ProductModel = { id: docRef.id, name: cleanName };
    upsertModelInCache(created);
    return created;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'productModels');
  }
}

export async function updateProductModel(id: string, name: string): Promise<void> {
  try {
    const docRef = doc(db, 'productModels', id);
    await updateDoc(docRef, { name });
    upsertModelInCache({ id, name });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'productModels/' + id);
  }
}

export async function deleteProductModel(id: string): Promise<void> {
  const docRef = doc(db, 'productModels', id);
  try {
    await deleteDoc(docRef);
    removeModelFromCache(id);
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
  const parsedFirstPrice = parseOptionalPrice(data.firstPrice);
  const firstPrice = parsedFirstPrice !== null && Number.isFinite(parsedFirstPrice) && parsedFirstPrice >= 0 ? parsedFirstPrice : null;
  const parsedLastPrice = parseOptionalPrice(data.lastPrice);
  const lastPrice = parsedLastPrice !== null && Number.isFinite(parsedLastPrice) && parsedLastPrice >= 0 ? parsedLastPrice : null;
  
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
        const parsedVarFirstPrice = parseOptionalPrice(v.firstPrice);
        const parsedVarLastPrice = parseOptionalPrice(v.lastPrice);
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
          ...(parsedVarFirstPrice !== null && Number.isFinite(parsedVarFirstPrice) && parsedVarFirstPrice >= 0
            ? { firstPrice: parsedVarFirstPrice }
            : {}),
          ...(parsedVarLastPrice !== null && Number.isFinite(parsedVarLastPrice) && parsedVarLastPrice >= 0
            ? { lastPrice: parsedVarLastPrice }
            : {}),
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
    firstPrice,
    lastPrice,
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

function matchesPageCacheKey(cacheKey: string, p: Product): boolean {
  const [archivedStr, stockStatusStr, statusStr, deletionStatusStr] = cacheKey.split(':');
  if (deletionStatusStr && deletionStatusStr !== 'any') {
    return p.deletionStatus === deletionStatusStr;
  }
  if (archivedStr !== 'any' && stockStatusStr !== 'any') {
    return Boolean(p.archived) === (archivedStr === 'true') && p.stockStatus === stockStatusStr;
  }
  if (archivedStr !== 'any' && statusStr !== 'any') {
    return Boolean(p.archived) === (archivedStr === 'true') && p.status === statusStr;
  }
  if (archivedStr !== 'any') {
    return Boolean(p.archived) === (archivedStr === 'true');
  }
  if (statusStr !== 'any') {
    return p.status === statusStr;
  }
  return true;
}

export function findProductInLocalCaches(id: string): Product | null {
  const cleanId = String(id || '').trim();
  if (!cleanId) return null;
  const inMem =
    dbCache.products?.find((p) => p.id === cleanId) ||
    dbCache.productsArchived?.find((p) => p.id === cleanId);
  if (inMem) return inMem;
  for (const entry of productsPageMemoryCache.values()) {
    const hit = entry.result.items.find((p) => p.id === cleanId);
    if (hit) return hit;
  }
  const localActive = localStore.get<Product[]>('products_active');
  const inActive = localActive?.find((p) => p.id === cleanId);
  if (inActive) return inActive;
  const localArchived = localStore.get<Product[]>('products_archived');
  const inArchived = localArchived?.find((p) => p.id === cleanId);
  if (inArchived) return inArchived;
  const localLow = localStore.get<Product[]>('products_low_stock_bounded');
  return localLow?.find((p) => p.id === cleanId) || null;
}

export function upsertProductInCaches(product: Product): void {
  if (!product?.id) return;
  const nowTs = Date.now();

  productsPageMemoryCache.forEach((entry, cacheKey) => {
    const items = entry.result.items;
    const idx = items.findIndex((p) => p.id === product.id);
    const matches = matchesPageCacheKey(cacheKey, product);
    if (matches) {
      if (idx !== -1) {
        const nextItems = [...items];
        nextItems[idx] = product;
        entry.result = { ...entry.result, items: nextItems };
      } else {
        const pageSizeToken = Number(cacheKey.split(':')[4]) || 30;
        const nextItems = [product, ...items].slice(0, pageSizeToken);
        entry.result = {
          ...entry.result,
          items: nextItems,
          hasMore: entry.result.hasMore || items.length + 1 > pageSizeToken,
        };
      }
      entry.ts = nowTs;
    } else if (idx !== -1) {
      const nextItems = items.filter((p) => p.id !== product.id);
      entry.result = { ...entry.result, items: nextItems };
      entry.ts = nowTs;
    }
  });

  const existingLocalActive = localStore.get<Product[]>('products_active');
  const activePool = dbCache.products || existingLocalActive;
  if (Array.isArray(activePool)) {
    const nextActive = product.archived
      ? activePool.filter((p) => p.id !== product.id)
      : activePool.some((p) => p.id === product.id)
      ? activePool.map((p) => (p.id === product.id ? product : p))
      : [product, ...activePool];
    if (dbCache.products) dbCache.products = nextActive;
    if (existingLocalActive) {
      localStore.set('products_active', nextActive);
      localStore.markSynced('products_active');
    }
  }

  const existingLocalArchived = localStore.get<Product[]>('products_archived');
  const allPool = dbCache.productsArchived || existingLocalArchived;
  if (Array.isArray(allPool)) {
    const nextAll = allPool.some((p) => p.id === product.id)
      ? allPool.map((p) => (p.id === product.id ? product : p))
      : [product, ...allPool];
    if (dbCache.productsArchived) dbCache.productsArchived = nextAll;
    if (existingLocalArchived) {
      localStore.set('products_archived', nextAll);
      localStore.markSynced('products_archived');
    }
  }

  const lowPool = localStore.get<Product[]>('products_low_stock_bounded');
  if (Array.isArray(lowPool)) {
    const isLow = !product.archived && product.stockStatus === 'low_stock';
    const nextLow = isLow
      ? lowPool.some((p) => p.id === product.id)
        ? lowPool.map((p) => (p.id === product.id ? product : p))
        : [product, ...lowPool].slice(0, 50)
      : lowPool.filter((p) => p.id !== product.id);
    localStore.set('products_low_stock_bounded', nextLow);
    localStore.markSynced('products_low_stock_bounded');
  }
}

export function removeProductFromCaches(productId: string): void {
  const cleanId = String(productId || '').trim();
  if (!cleanId) return;

  productsPageMemoryCache.forEach((entry) => {
    if (entry.result.items.some((p) => p.id === cleanId)) {
      entry.result = {
        ...entry.result,
        items: entry.result.items.filter((p) => p.id !== cleanId),
      };
    }
  });

  if (Array.isArray(dbCache.products)) {
    dbCache.products = dbCache.products.filter((p) => p.id !== cleanId);
  }
  const localActive = localStore.get<Product[]>('products_active');
  if (Array.isArray(localActive)) {
    localStore.set('products_active', localActive.filter((p) => p.id !== cleanId));
  }

  if (Array.isArray(dbCache.productsArchived)) {
    dbCache.productsArchived = dbCache.productsArchived.filter((p) => p.id !== cleanId);
  }
  const localAll = localStore.get<Product[]>('products_archived');
  if (Array.isArray(localAll)) {
    localStore.set('products_archived', localAll.filter((p) => p.id !== cleanId));
  }

  const localLow = localStore.get<Product[]>('products_low_stock_bounded');
  if (Array.isArray(localLow)) {
    localStore.set('products_low_stock_bounded', localLow.filter((p) => p.id !== cleanId));
  }
}

export function patchProductsInCaches(productIds: string[], patch: Partial<Product>): void {
  const idSet = new Set(productIds.filter(Boolean));
  if (idSet.size === 0) return;

  const patchList = (list: Product[]): Product[] =>
    list.map((p) => (idSet.has(p.id) ? ({ ...p, ...patch, id: p.id } as Product) : p));

  productsPageMemoryCache.forEach((entry) => {
    if (entry.result.items.some((p) => idSet.has(p.id))) {
      entry.result = { ...entry.result, items: patchList(entry.result.items) };
    }
  });

  if (Array.isArray(dbCache.products)) {
    dbCache.products = patchList(dbCache.products);
  }
  const localActive = localStore.get<Product[]>('products_active');
  if (Array.isArray(localActive)) {
    localStore.set('products_active', patchList(localActive));
  }
  if (Array.isArray(dbCache.productsArchived)) {
    dbCache.productsArchived = patchList(dbCache.productsArchived);
  }
  const localAll = localStore.get<Product[]>('products_archived');
  if (Array.isArray(localAll)) {
    localStore.set('products_archived', patchList(localAll));
  }
  const localLow = localStore.get<Product[]>('products_low_stock_bounded');
  if (Array.isArray(localLow)) {
    localStore.set('products_low_stock_bounded', patchList(localLow));
  }
}

export function invalidateProductsCache(): void {
  dbCache.products = null;
  dbCache.productsArchived = null;
  productsActiveSyncedAt = 0;
  productsArchivedSyncedAt = 0;
  productsPageMemoryCache.clear();
  inventorySummaryMemoryCache = null;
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
    const inAnyCache = findProductInLocalCaches(cleanId);
    if (inAnyCache) return inAnyCache;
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

export interface PendingApprovalsFreshPageOptions {
  pageSize?: number;
  cursor?: any;
  isSuperAdmin?: boolean;
  actorUid?: string;
  skipReconcile?: boolean;
}

export interface PendingApprovalsFreshPageResult extends CursorPageResult<Product> {
  queriedCount: number;
  loadedFromServer: boolean;
  reconciled?: boolean;
  previousPendingCount?: number;
}

export function syncProductBadgePendingCountCache(freshCount: number): void {
  const safeCount = Math.max(0, Math.round(Number(freshCount) || 0));
  const cached = localStore.get<ProductBadgeCounts>('products_badge_counts');
  if (cached) {
    localStore.set('products_badge_counts', {
      ...cached,
      pendingProductsCount: safeCount,
      fetchedAt: Date.now(),
    });
  } else {
    localStore.set('products_badge_counts', {
      outOfStockCount: 0,
      archiveCount: 0,
      pendingProductsCount: safeCount,
      deletionRequestsCount: 0,
      fetchedAt: Date.now(),
    });
  }
  syncCachedPendingProductsCount(safeCount);
}

/**
 * Strictly server-fresh Pending Approvals reader.
 * Bypasses productsPageMemoryCache, localStore, and Firestore IndexedDB persistentLocalCache.
 * Uses existing composite index: products (archived ASC, status ASC).
 * When the first page loads fully (!cursor && !hasMore), updates the sidebar badge immediately
 * and (for Super Admin only) reconciles dashboard_summary/inventory.pendingProductsCount in a single txn.
 */
export async function getPendingApprovalsFreshPage(
  options: PendingApprovalsFreshPageOptions = {}
): Promise<PendingApprovalsFreshPageResult> {
  const safePageSize = Math.max(1, Math.min(options.pageSize ?? 100, 100));
  const isFirstPage = !options.cursor;

  if (!auth?.currentUser) {
    return {
      items: [],
      lastDoc: null,
      hasMore: false,
      queriedCount: 0,
      loadedFromServer: false,
    };
  }

  const colRef = collection(db, 'products');
  const constraints: any[] = [
    where('archived', '==', false),
    where('status', '==', 'pending_review'),
    orderBy(documentId()),
  ];

  if (options.cursor) {
    const cursorId =
      typeof options.cursor === 'string'
        ? options.cursor
        : typeof options.cursor?.id === 'string'
          ? options.cursor.id
          : null;
    if (cursorId) {
      constraints.push(startAfter(cursorId));
    } else {
      constraints.push(startAfter(options.cursor));
    }
  }
  constraints.push(limit(safePageSize + 1));

  const q = query(colRef, ...constraints);
  const snap = await getDocsFromServer(q);
  const docs = snap.docs || [];
  perfTrackRead('products/pendingFreshPage', snap.size || 1);

  const hasMore = docs.length > safePageSize;
  const sliceDocs = hasMore ? docs.slice(0, safePageSize) : docs;
  const items = sliceDocs.map((d: any) => normalizeProduct(d.id, d.data()));
  const lastDoc = sliceDocs.length > 0 ? sliceDocs[sliceDocs.length - 1] : null;

  let reconciled: boolean | undefined;
  let previousPendingCount: number | undefined;

  if (isFirstPage && !hasMore) {
    syncProductBadgePendingCountCache(items.length);
    if (options.isSuperAdmin && !options.skipReconcile) {
      try {
        const res = await reconcilePendingProductsCountInTxn(
          items.length,
          options.actorUid || auth?.currentUser?.uid
        );
        reconciled = res.reconciled;
        previousPendingCount = res.previousCount;
      } catch (err) {
        if (isBreakerOrQuotaStopError(err)) throw err;
        console.warn('Pending counter reconcile notice:', err);
      }
    }
  }

  return {
    items,
    lastDoc,
    hasMore,
    queriedCount: snap.size ?? docs.length,
    loadedFromServer: true,
    reconciled,
    previousPendingCount,
  };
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

export function prepareVariantsForWrite(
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
    const parsedVarFirstPrice = parseOptionalPrice(v.firstPrice);
    if (parsedVarFirstPrice !== null && Number.isFinite(parsedVarFirstPrice) && parsedVarFirstPrice >= 0) {
      cleaned.firstPrice = parsedVarFirstPrice;
    }
    const parsedVarLastPrice = parseOptionalPrice(v.lastPrice);
    if (parsedVarLastPrice !== null && Number.isFinite(parsedVarLastPrice) && parsedVarLastPrice >= 0) {
      cleaned.lastPrice = parsedVarLastPrice;
    }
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

function getUniqueIndexCollectionName(kind: 'sku' | 'barcode'): string {
  return kind === 'sku' ? PRODUCT_SKU_INDEX_COLLECTION : PRODUCT_BARCODE_INDEX_COLLECTION;
}

function buildUniqueIndexPayload(
  entry: UniqueKeyEntry,
  productId: string,
  productName: string,
  nowTs: number
) {
  return sanitizeData({
    key: entry.docId,
    rawValue: String(entry.rawValue || '').slice(0, 128),
    kind: entry.kind,
    source: entry.source,
    productId: String(productId).slice(0, 128),
    productName: String(productName || '').slice(0, 160),
    createdAt: nowTs,
    updatedAt: nowTs,
  });
}

export async function readProductUniqueIndexSnapsInTxn(
  txn: Transaction,
  entries: UniqueKeyEntry[]
) {
  if (entries.length === 0) return [];
  return Promise.all(
    entries.map((entry) =>
      txn.get(doc(db, getUniqueIndexCollectionName(entry.kind), entry.docId))
    )
  );
}

export function assertProductUniqueIndexSnapsFree(
  entries: UniqueKeyEntry[],
  snaps: any[],
  ownerProductId: string
): void {
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const snap = snaps[i];
    if (snap && snap.exists()) {
      const data = snap.data() as any;
      const ownerId = String(data?.productId || '');
      if (ownerId && ownerId !== ownerProductId) {
        throw new DuplicateProductKeyError({
          kind: entry.kind,
          value: entry.rawValue,
          existingProductId: ownerId,
          existingProductName: String(data?.productName || ''),
        });
      }
    }
  }
}

export function writeProductUniqueIndexesInTxn(
  txn: Transaction,
  entries: UniqueKeyEntry[],
  productId: string,
  productName: string,
  nowTs: number
): void {
  for (const entry of entries) {
    const idxRef = doc(db, getUniqueIndexCollectionName(entry.kind), entry.docId);
    txn.set(idxRef, buildUniqueIndexPayload(entry, productId, productName, nowTs));
  }
}

export async function addProduct(
  product: Omit<Product, 'id'>,
  userId: string,
  userName: string,
  options?: { idempotencyId?: string }
): Promise<string> {
  try {
    const colRef = collection(db, 'products');
    const idempotentDocId = sanitizeIdempotencyDocId(options?.idempotencyId);
    const newProdRef = idempotentDocId ? doc(db, 'products', idempotentDocId) : doc(colRef);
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
      archived: Boolean(product.archived),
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

    const { skuKeys, barcodeKeys } = collectProductUniqueKeys(sanitizedProduct as Partial<Product>);
    const allUniqueEntries = [...skuKeys, ...barcodeKeys];

    let createdStockLog: StockLog | null = null;
    let alreadyExisted = false;

    await runWithNonBlockingStaffCatalogMirror('addProduct', (includeMirror) =>
      runTransaction(db, async (txn) => {
        createdStockLog = null;
        alreadyExisted = false;
        // Idempotency guard: if retrying the same form session ID, return existing doc without duplicating writes/counters
        if (idempotentDocId) {
          const existingProdSnap = await txn.get(newProdRef);
          if (existingProdSnap.exists()) {
            alreadyExisted = true;
            return;
          }
        }

        const [prevInvSummary, indexSnaps] = await Promise.all([
          readDashboardInventoryInTxn(txn),
          readProductUniqueIndexSnapsInTxn(txn, allUniqueEntries),
        ]);

        assertProductUniqueIndexSnapsFree(allUniqueEntries, indexSnaps, newProdRef.id);

        txn.set(newProdRef, sanitizedProduct);
        if (includeMirror) {
          writeStaffCatalogMirrorInTxn(
            txn,
            newProdRef.id,
            { id: newProdRef.id, ...sanitizedProduct } as Product,
            nowTs
          );
        }
        writeProductUniqueIndexesInTxn(txn, allUniqueEntries, newProdRef.id, product.name, nowTs);

        if (totalQty > 0) {
          const logRef = doc(collection(db, 'stockLogs'));
          const logPayload = sanitizeData({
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
          });
          txn.set(logRef, logPayload);
          createdStockLog = { id: logRef.id, ...(logPayload as any) } as StockLog;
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
      })
    );

    if (alreadyExisted) {
      return newProdRef.id;
    }

    perfTrackWrite('products/addProduct', 1);
    recordSavedNewProductSku(sanitizedProduct.sku);

    const newProductObj = normalizeProduct(newProdRef.id, sanitizedProduct);
    upsertProductInCaches(newProductObj);
    if (createdStockLog) {
      prependStockLogToCaches(createdStockLog);
    }

    // Auto Push Product-Only to Sky Reseller App if Enabled
    pushProductToReseller(newProductObj, 'add').catch(e => console.warn('Auto reseller sync failed:', e));
    maybeSchedulePublicCatalogRebuildOnProductChange(null, newProductObj, 'addProduct');

    return newProdRef.id;
  } catch (error) {
    if (isDuplicateProductKeyError(error)) {
      throw error;
    }
    handleFirestoreError(error, OperationType.CREATE, 'products');
  }
}

export async function updateProduct(id: string, updatedFields: Partial<Product>): Promise<void> {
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
    const affectsUniqueKeys =
      payload.sku !== undefined ||
      payload.barcodeValue !== undefined ||
      payload.variants !== undefined;
    const affectsInventorySummary =
      affectsUniqueKeys ||
      payload.costPrice !== undefined ||
      payload.sellingPrice !== undefined ||
      payload.firstPrice !== undefined ||
      payload.lastPrice !== undefined ||
      payload.brand !== undefined ||
      payload.subBrand !== undefined ||
      payload.subBrandId !== undefined ||
      payload.images !== undefined ||
      payload.imageUrls !== undefined ||
      payload.imageThumbs !== undefined ||
      payload.totalStock !== undefined ||
      payload.reorderThreshold !== undefined ||
      payload.archived !== undefined ||
      payload.status !== undefined ||
      payload.stockStatus !== undefined ||
      payload.deletionStatus !== undefined ||
      payload.category !== undefined ||
      payload.mainCategory !== undefined ||
      payload.name !== undefined ||
      payload.reservedQty !== undefined;

    let capturedOldProd: Product | null = null;
    if (affectsInventorySummary) {
      await runWithNonBlockingStaffCatalogMirror('updateProduct', (includeMirror) =>
        runTransaction(db, async (txn) => {
          capturedOldProd = null;
          const [oldSnap, prevInvSummary] = await Promise.all([
            txn.get(docRef),
            readDashboardInventoryInTxn(txn),
          ]);
          const oldProd = oldSnap.exists() ? ({ id, ...(oldSnap.data() as Product) } as Product) : null;
          capturedOldProd = oldProd;
          const mergedNew = oldProd ? ({ ...oldProd, ...sanitizedData, id } as Product) : null;

          let keysToClaim: UniqueKeyEntry[] = [];
          let keysToRelease: UniqueKeyEntry[] = [];
          let releaseSnaps: any[] = [];

          if (affectsUniqueKeys && oldProd && mergedNew) {
            const oldCollected = collectProductUniqueKeys(oldProd);
            const newCollected = collectProductUniqueKeys(mergedNew);
            const oldMap = new Map<string, UniqueKeyEntry>();
            [...oldCollected.skuKeys, ...oldCollected.barcodeKeys].forEach((e) =>
              oldMap.set(`${e.kind}:${e.docId}`, e)
            );
            const newMap = new Map<string, UniqueKeyEntry>();
            [...newCollected.skuKeys, ...newCollected.barcodeKeys].forEach((e) =>
              newMap.set(`${e.kind}:${e.docId}`, e)
            );

            keysToClaim = Array.from(newMap.entries())
              .filter(([k]) => !oldMap.has(k))
              .map(([, v]) => v);
            keysToRelease = Array.from(oldMap.entries())
              .filter(([k]) => !newMap.has(k))
              .map(([, v]) => v);

            if (keysToClaim.length > 0 || keysToRelease.length > 0) {
              const [claimSnaps, relSnaps] = await Promise.all([
                Promise.all(
                  keysToClaim.map((entry) =>
                    txn.get(doc(db, getUniqueIndexCollectionName(entry.kind), entry.docId))
                  )
                ),
                Promise.all(
                  keysToRelease.map((entry) =>
                    txn.get(doc(db, getUniqueIndexCollectionName(entry.kind), entry.docId))
                  )
                ),
              ]);
              releaseSnaps = relSnaps;

              for (let i = 0; i < keysToClaim.length; i += 1) {
                const entry = keysToClaim[i];
                const snap = claimSnaps[i];
                if (snap && snap.exists()) {
                  const data = snap.data() as any;
                  const ownerId = String(data?.productId || '');
                  if (ownerId && ownerId !== id) {
                    throw new DuplicateProductKeyError({
                      kind: entry.kind,
                      value: entry.rawValue,
                      existingProductId: ownerId,
                      existingProductName: String(data?.productName || ''),
                    });
                  }
                }
              }
            }
          }

          const nowTs = Date.now();
          txn.update(docRef, sanitizedData);

          if (includeMirror && mergedNew) {
            writeStaffCatalogMirrorInTxn(txn, id, mergedNew, nowTs);
          }

          if (keysToClaim.length > 0 && mergedNew) {
            for (const entry of keysToClaim) {
              const idxRef = doc(db, getUniqueIndexCollectionName(entry.kind), entry.docId);
              txn.set(idxRef, buildUniqueIndexPayload(entry, id, mergedNew.name, nowTs));
            }
          }
          if (keysToRelease.length > 0) {
            for (let i = 0; i < keysToRelease.length; i += 1) {
              const entry = keysToRelease[i];
              const snap = releaseSnaps[i];
              if (snap && snap.exists() && String(snap.data()?.productId || '') === id) {
                txn.delete(doc(db, getUniqueIndexCollectionName(entry.kind), entry.docId));
              }
            }
          }

          if (oldProd && mergedNew) {
            writeDashboardInventoryDeltaInTxn(
              txn,
              prevInvSummary,
              [{ productId: id, oldProduct: oldProd, newProduct: mergedNew }],
              auth?.currentUser?.uid,
              nowTs
            );
          }
        })
      );
    } else {
      await updateDoc(docRef, sanitizedData);
    }
    perfTrackWrite('products/updateProduct', 1);

    const basePrev = capturedOldProd || findProductInLocalCaches(id);
    const mergedAfterUpdate = basePrev ? normalizeProduct(id, { ...basePrev, ...sanitizedData }) : null;
    if (mergedAfterUpdate) {
      upsertProductInCaches(mergedAfterUpdate);
    }
    if (payload.variants !== undefined || payload.totalStock !== undefined) {
      invalidateProductStockHistoryCache(id);
    }

    // Auto Push Product-Only update to Sky Reseller App if Enabled
    const updatedObj = { id, ...payload } as Product;
    pushProductToReseller(updatedObj, 'update').catch(e => console.warn('Auto reseller sync failed:', e));
    if (basePrev && mergedAfterUpdate) {
      maybeSchedulePublicCatalogRebuildOnProductChange(basePrev, mergedAfterUpdate, 'updateProduct');
    } else if (mergedAfterUpdate) {
      maybeSchedulePublicCatalogRebuildOnProductChange(null, mergedAfterUpdate, 'updateProduct');
    }
  } catch (error) {
    if (isDuplicateProductKeyError(error)) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, 'products/' + id);
  }
}

export class StockOperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StockOperationError';
  }
}

export interface StockOperationTransactionInput {
  productId: string;
  variantId: string;
  action: 'in' | 'out' | 'adjust';
  /** Positive integer for 'in'/'out'; non-negative integer physical count for 'adjust'. */
  quantity: number;
  userId: string;
  userName: string;
  outReason?: string;
  adjustNote?: string;
  refNo?: string;
  supplierName?: string;
  costPrice?: number;
  updateCostPrice?: boolean;
}

export interface StockOperationTransactionResult {
  updatedProduct: Product;
  stockLog: StockLog;
  beforeQty: number;
  afterQty: number;
  qtyChange: number;
}

const MAX_STOCK_OPERATION_QTY = 1_000_000;

export async function executeStockOperationTransaction(
  input: StockOperationTransactionInput
): Promise<StockOperationTransactionResult> {
  const productId = String(input.productId || '').trim();
  const variantId = String(input.variantId || '').trim();
  if (!productId || !variantId) {
    throw new StockOperationError('অনুগ্রহ করে একটি পণ্য এবং নির্দিষ্ট ভ্যারিয়েন্ট নির্বাচন করুন।');
  }

  const rawQty = Number(input.quantity);
  if (!Number.isFinite(rawQty) || !Number.isInteger(rawQty)) {
    throw new StockOperationError('পরিমাণ অবশ্যই একটি পূর্ণসংখ্যা (integer) হতে হবে।');
  }
  if ((input.action === 'in' || input.action === 'out') && rawQty <= 0) {
    throw new StockOperationError('স্টক ইন বা আউটের পরিমাণ শূন্যের (০) বেশি হতে হবে।');
  }
  if (input.action === 'adjust' && rawQty < 0) {
    throw new StockOperationError('সমন্বিত স্টক (Physical Count) ঋণাত্মক হতে পারে না।');
  }
  if (rawQty > MAX_STOCK_OPERATION_QTY) {
    throw new StockOperationError(
      `একবারে সর্বোচ্চ ${MAX_STOCK_OPERATION_QTY.toLocaleString()} পিস পর্যন্ত স্টক অপারেশন অনুমোদিত।`
    );
  }

  if (input.action === 'in' && input.updateCostPrice && input.costPrice !== undefined) {
    const parsedCostCheck = Number(input.costPrice);
    if (!Number.isFinite(parsedCostCheck) || parsedCostCheck < 0) {
      throw new StockOperationError('ক্রয়মূল্য ঋণাত্মক বা অকার্যকর হতে পারে না।');
    }
  }

  const prodRef = doc(db, 'products', productId);
  let capturedOldStockProduct: Product | null = null;
  let capturedUpdatedProduct: Product | null = null;
  let capturedStockLog: StockLog | null = null;
  let capturedBeforeQty = 0;
  let capturedAfterQty = 0;
  let capturedQtyChange = 0;

  try {
    await runWithNonBlockingStaffCatalogMirror('stockOperation', (includeMirror) =>
      runTransaction(db, async (txn) => {
        capturedOldStockProduct = null;
        capturedUpdatedProduct = null;
        capturedStockLog = null;
        capturedBeforeQty = 0;
        capturedAfterQty = 0;
        capturedQtyChange = 0;

        // ALL READS FIRST inside transaction
        const [prodSnap, prevInvSummary] = await Promise.all([
          txn.get(prodRef),
          readDashboardInventoryInTxn(txn),
        ]);

        if (!prodSnap.exists()) {
          throw new StockOperationError('পণ্যটি ডাটাবেসে পাওয়া যায়নি।');
        }

        const liveProd = { id: productId, ...(prodSnap.data() as Product) } as Product;
        const liveVariants = Array.isArray(liveProd.variants) ? liveProd.variants : [];
        const targetIdx = liveVariants.findIndex((v) => v.id === variantId);
        if (targetIdx < 0) {
          throw new StockOperationError('নির্বাচিত ভ্যারিয়েন্টটি পণ্যে পাওয়া যায়নি।');
        }

        const targetVar = liveVariants[targetIdx];
        const currentStock = Number(targetVar.stock) || 0;
        const reserved = Number(targetVar.reservedQty) || 0;
        const availStock = Math.max(0, currentStock - reserved);

        let newStock = currentStock;
        let qtyChange = 0;
        let logType: StockLogType = 'in';
        let reasonLabel = '';

        if (input.action === 'in') {
          qtyChange = rawQty;
          newStock = currentStock + rawQty;
          logType = 'in';
          reasonLabel = 'Supplier Purchase';
        } else if (input.action === 'out') {
          if (rawQty > availStock || currentStock - rawQty < 0) {
            throw new StockOperationError(
              reserved > 0
                ? `নতুন স্টক ঋণাত্মক বা সংরক্ষিত স্টকের কম হতে পারে না! বিক্রয়যোগ্য স্টক মাত্র ${availStock} পিস (মোট ${currentStock} পিসের মধ্যে ${reserved} পিস প্রি-অর্ডারের জন্য সংরক্ষিত)।`
                : `নতুন স্টক ঋণাত্মক হতে পারে না! বর্তমান লাইভ স্টক মাত্র ${currentStock} পিস।`
            );
          }
          qtyChange = -rawQty;
          newStock = currentStock - rawQty;
          logType = 'out';
          reasonLabel = input.outReason || 'Sale';
        } else {
          if (rawQty < reserved || rawQty < 0) {
            throw new StockOperationError(
              `নতুন স্টক ঋণাত্মক বা সংরক্ষিত স্টকের কম হতে পারে না! প্রি-অর্ডারের জন্য ${reserved} পিস সংরক্ষিত থাকায় প্রকৃত সংখ্যা ${reserved}-এর কম হতে পারবে না।`
            );
          }
          qtyChange = rawQty - currentStock;
          newStock = rawQty;
          logType = 'adjustment';
          reasonLabel = `Adjustment: ${input.adjustNote || 'Physical Stock Audit Count'}`;
        }

        const parsedCost =
          input.action === 'in' &&
          input.updateCostPrice &&
          input.costPrice !== undefined &&
          Number.isFinite(Number(input.costPrice)) &&
          Number(input.costPrice) >= 0
            ? roundMoney2(Number(input.costPrice))
            : undefined;

        const rawUpdatedVariants = liveVariants.map((v) => {
          if (v.id !== variantId) return v;
          if (parsedCost === undefined) {
            return { ...v, stock: newStock };
          }
          const prodBaseCost = Number(liveProd.costPrice) || 0;
          const keepInheriting = v.sameAsProductPrice !== false && parsedCost === prodBaseCost;
          return {
            ...v,
            stock: newStock,
            costPrice: parsedCost,
            sameAsProductPrice: keepInheriting,
          };
        });

        const updatedVariants = prepareVariantsForWrite(
          rawUpdatedVariants,
          liveProd.sellingPrice,
          liveProd.costPrice
        );
        const activeVariants = updatedVariants.filter((v) => !v.inactive);
        const totalQty = activeVariants.reduce((acc, v) => acc + (Number(v.stock) || 0), 0);
        const totalReserved = activeVariants.reduce(
          (acc, v) => acc + (Number(v.reservedQty) || 0),
          0
        );
        const stockStatus = computeAvailableStockStatus(totalQty, totalReserved);
        const nowTs = Date.now();

        const prodUpdatePayload = sanitizeData({
          variants: updatedVariants,
          totalStock: totalQty,
          reservedQty: totalReserved,
          stockStatus,
        });

        const mergedNewProd = {
          ...liveProd,
          ...prodUpdatePayload,
          id: productId,
        } as Product;

        const logRef = doc(collection(db, 'stockLogs'));
        const purchasePriceVal =
          input.action === 'in' && input.updateCostPrice
            ? parsedCost ?? resolveVariantCostPrice(liveProd, targetVar)
            : undefined;
        const sanitizedLog = sanitizeData({
          productId,
          variantId: targetVar.id,
          productName: `${liveProd.name} (${formatVariantLabel(targetVar)})`,
          type: logType,
          qty: qtyChange,
          reason: reasonLabel,
          userId: input.userId || '',
          userName: input.userName || 'Operator',
          beforeQty: currentStock,
          afterQty: newStock,
          refNo: input.refNo || '',
          supplierName: input.action === 'in' ? input.supplierName || '' : '',
          ...(purchasePriceVal !== undefined ? { purchasePrice: purchasePriceVal } : {}),
          timestamp: nowTs,
        });

        // ALL WRITES ATOMICALLY IN SAME TRANSACTION
        txn.update(prodRef, prodUpdatePayload);
        if (includeMirror) {
          updateStaffCatalogStockInTxn(txn, productId, mergedNewProd, nowTs);
        }
        txn.set(logRef, sanitizedLog);
        writeDashboardInventoryDeltaInTxn(
          txn,
          prevInvSummary,
          [{ productId, oldProduct: liveProd, newProduct: mergedNewProd }],
          input.userId || auth?.currentUser?.uid,
          nowTs
        );

        capturedOldStockProduct = liveProd;
        capturedUpdatedProduct = mergedNewProd;
        capturedStockLog = { id: logRef.id, ...(sanitizedLog as any) } as StockLog;
        capturedBeforeQty = currentStock;
        capturedAfterQty = newStock;
        capturedQtyChange = qtyChange;
      })
    );

    perfTrackWrite('products/stockOperation', 1);

    const normalizedProd = normalizeProduct(productId, capturedUpdatedProduct!);
    upsertProductInCaches(normalizedProd);
    invalidateProductStockHistoryCache(productId);
    if (capturedStockLog) {
      prependStockLogToCaches(capturedStockLog);
    }

    pushProductToReseller(normalizedProd, 'update').catch((e) =>
      console.warn('Auto reseller sync failed:', e)
    );
    maybeSchedulePublicCatalogRebuildOnProductChange(
      capturedOldStockProduct,
      normalizedProd,
      'stockOperation'
    );

    return {
      updatedProduct: normalizedProd,
      stockLog: capturedStockLog!,
      beforeQty: capturedBeforeQty,
      afterQty: capturedAfterQty,
      qtyChange: capturedQtyChange,
    };
  } catch (error) {
    if (error instanceof StockOperationError || (error as any)?.name === 'StockOperationError') {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, 'products/' + productId);
  }
}

export async function archiveProduct(id: string): Promise<void> {
  const docRef = doc(db, 'products', id);
  try {
    let capturedOldProd: Product | null = null;
    await runWithNonBlockingStaffCatalogMirror('archiveProduct', (includeMirror) =>
      runTransaction(db, async (txn) => {
        capturedOldProd = null;
        const [oldSnap, prevInvSummary] = await Promise.all([
          txn.get(docRef),
          readDashboardInventoryInTxn(txn),
        ]);
        const oldProd = oldSnap.exists() ? ({ id, ...(oldSnap.data() as Product) } as Product) : null;
        capturedOldProd = oldProd;
        const nowTs = Date.now();
        txn.update(docRef, { archived: true });
        if (oldProd) {
          if (includeMirror) {
            writeStaffCatalogMirrorInTxn(txn, id, { ...oldProd, archived: true }, nowTs);
          }
          writeDashboardInventoryDeltaInTxn(
            txn,
            prevInvSummary,
            [{ productId: id, oldProduct: oldProd, newProduct: { ...oldProd, archived: true } }],
            auth?.currentUser?.uid,
            nowTs
          );
        }
      })
    );
    perfTrackWrite('products/archiveProduct', 1);

    const basePrev = capturedOldProd || findProductInLocalCaches(id);
    if (basePrev) {
      const archivedProd = normalizeProduct(id, { ...basePrev, archived: true });
      upsertProductInCaches(archivedProd);
      maybeSchedulePublicCatalogRebuildOnProductChange(basePrev, archivedProd, 'archiveProduct');
    }
  } catch (error) {
    console.error(`[db.ts] archiveProduct failed for id: ${id}:`, error);
    throw error;
  }
}

export async function deleteProduct(id: string): Promise<void> {
  const docRef = doc(db, 'products', id);
  try {
    let capturedDeletedProd: Product | null = null;
    await runTransaction(db, async (txn) => {
      capturedDeletedProd = null;
      const [oldSnap, prevInvSummary] = await Promise.all([
        txn.get(docRef),
        readDashboardInventoryInTxn(txn),
      ]);
      const oldProd = oldSnap.exists() ? ({ id, ...(oldSnap.data() as Product) } as Product) : null;
      capturedDeletedProd = oldProd;
      const ownedEntries = oldProd
        ? (() => {
            const c = collectProductUniqueKeys(oldProd);
            return [...c.skuKeys, ...c.barcodeKeys];
          })()
        : [];
      const indexSnaps =
        ownedEntries.length > 0
          ? await Promise.all(
              ownedEntries.map((entry) =>
                txn.get(doc(db, getUniqueIndexCollectionName(entry.kind), entry.docId))
              )
            )
          : [];

      txn.delete(docRef);
      for (let i = 0; i < ownedEntries.length; i += 1) {
        const snap = indexSnaps[i];
        if (snap && snap.exists() && String(snap.data()?.productId || '') === id) {
          txn.delete(doc(db, getUniqueIndexCollectionName(ownedEntries[i].kind), ownedEntries[i].docId));
        }
      }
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
    removeProductFromCaches(id);
    if (capturedDeletedProd) {
      maybeSchedulePublicCatalogRebuildOnProductChange(capturedDeletedProd, null, 'deleteProduct');
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'products/' + id);
  }
}

export interface BatchDeletePendingDuplicatesResult {
  deletedIds: string[];
  skippedIds: string[];
  newPendingCount: number | null;
}

/**
 * Super Admin duplicate cleanup helper.
 * Deletes ONLY pending_review, non-archived docs passed in productIds, releases any
 * productSkuIndex / productBarcodeIndex docs owned by those deleted IDs, and decrements
 * dashboard_summary/inventory.pendingProductsCount in the same transaction.
 */
export async function batchDeletePendingDuplicates(
  productIds: string[],
  actorUid?: string
): Promise<BatchDeletePendingDuplicatesResult> {
  const uniqueIds = Array.from(
    new Set(productIds.map((id) => String(id || '').trim()).filter(Boolean))
  );
  if (uniqueIds.length === 0) {
    return { deletedIds: [], skippedIds: [], newPendingCount: null };
  }

  const deletedIds: string[] = [];
  const skippedIds: string[] = [];
  let newPendingCount: number | null = null;
  const CHUNK_SIZE = 25;

  for (let start = 0; start < uniqueIds.length; start += CHUNK_SIZE) {
    const chunk = uniqueIds.slice(start, start + CHUNK_SIZE);
    await runTransaction(db, async (txn) => {
      const [prodSnaps, prevInvSummary] = await Promise.all([
        Promise.all(chunk.map((pid) => txn.get(doc(db, 'products', pid)))),
        readDashboardInventoryInTxn(txn),
      ]);

      const eligible: Array<{ id: string; product: Product }> = [];
      const chunkSkipped: string[] = [];
      const indexEntryMap = new Map<string, UniqueKeyEntry>();

      for (let i = 0; i < chunk.length; i += 1) {
        const pid = chunk[i];
        const snap = prodSnaps[i];
        if (!snap || !snap.exists()) {
          chunkSkipped.push(pid);
          continue;
        }
        const data = snap.data() as Product;
        if (data.status !== 'pending_review' || data.archived === true) {
          chunkSkipped.push(pid);
          continue;
        }
        const fullProd = { ...data, id: pid } as Product;
        eligible.push({ id: pid, product: fullProd });
        const { skuKeys, barcodeKeys } = collectProductUniqueKeys(fullProd);
        [...skuKeys, ...barcodeKeys].forEach((entry) => {
          indexEntryMap.set(`${entry.kind}:${entry.docId}`, entry);
        });
      }

      const indexEntries = Array.from(indexEntryMap.values());
      const indexSnaps =
        indexEntries.length > 0
          ? await Promise.all(
              indexEntries.map((entry) =>
                txn.get(doc(db, getUniqueIndexCollectionName(entry.kind), entry.docId))
              )
            )
          : [];

      const deletedIdSet = new Set(eligible.map((e) => e.id));
      for (const item of eligible) {
        txn.delete(doc(db, 'products', item.id));
      }
      for (let i = 0; i < indexEntries.length; i += 1) {
        const snap = indexSnaps[i];
        if (snap && snap.exists() && deletedIdSet.has(String(snap.data()?.productId || ''))) {
          txn.delete(doc(db, getUniqueIndexCollectionName(indexEntries[i].kind), indexEntries[i].docId));
        }
      }

      if (eligible.length > 0) {
        const changes: ProductChangePair[] = eligible.map((e) => ({
          productId: e.id,
          oldProduct: e.product,
          newProduct: null,
        }));
        writeDashboardInventoryDeltaInTxn(
          txn,
          prevInvSummary,
          changes,
          actorUid || auth?.currentUser?.uid,
          Date.now()
        );
        const prevPending = Math.max(0, Math.round(Number(prevInvSummary?.pendingProductsCount) || 0));
        newPendingCount = Math.max(0, prevPending - eligible.length);
      } else {
        newPendingCount = Math.max(0, Math.round(Number(prevInvSummary?.pendingProductsCount) || 0));
      }

      eligible.forEach((e) => deletedIds.push(e.id));
      chunkSkipped.forEach((pid) => skippedIds.push(pid));
    });
  }

  for (const pid of deletedIds) {
    removeProductFromCaches(pid);
  }
  if (newPendingCount !== null) {
    syncProductBadgePendingCountCache(newPendingCount);
  }
  perfTrackWrite('products/batchDeletePendingDuplicates', deletedIds.length);
  return { deletedIds, skippedIds, newPendingCount };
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

function getPooledLocalProductsForSku(
  explicit?: Array<Pick<Product, 'sku'>>
): Array<Pick<Product, 'sku'>> {
  if (Array.isArray(explicit) && explicit.length > 0) {
    return explicit;
  }
  const active = dbCache.products || localStore.get<Product[]>('products_active') || [];
  const archived = dbCache.productsArchived || localStore.get<Product[]>('products_archived') || [];
  return [...active, ...archived];
}

export function getSyncFallbackNewProductSku(params: {
  subBrand?: string | null;
  subBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
  localProducts?: Array<Pick<Product, 'sku'>>;
  offset?: number;
}): { sku: string; letter: string; seq: number } {
  const letter = resolveSubBrandSkuLetter(
    params.subBrand,
    params.subBrands,
    params.companySettings
  );
  const entry = getSessionSkuCacheEntry(letter);
  return computeNextSkuNumberFromSources({
    letter,
    dbOrSessionMax: entry.maxSeq,
    localProducts: getPooledLocalProductsForSku(params.localProducts),
    offset: params.offset,
  });
}

export async function getNextAutoProductSku(params: {
  subBrand?: string | null;
  subBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
  localProducts?: Array<Pick<Product, 'sku'>>;
  bypassSessionCache?: boolean;
  offset?: number;
  queryMaxByLetter?: (letter: string) => Promise<number>;
}): Promise<{ sku: string; letter: string; seq: number }> {
  const letter = resolveSubBrandSkuLetter(
    params.subBrand,
    params.subBrands,
    params.companySettings
  );
  const entry = getSessionSkuCacheEntry(letter);

  if (!entry.dbQueried || params.bypassSessionCache) {
    if (params.queryMaxByLetter) {
      const dbMax = await params.queryMaxByLetter(letter);
      markSessionSkuDbMax(letter, dbMax);
    } else if (auth?.currentUser) {
      try {
        const snap = await getDocs(
          query(
            collection(db, 'products'),
            where('sku', '>=', `${letter}00000`),
            where('sku', '<=', `${letter}99999`),
            orderBy('sku', 'desc'),
            limit(1)
          )
        );
        const reads = snap?.metadata?.fromCache ? 0 : Math.max(1, snap.size);
        if (reads > 0) perfTrackRead('products/nextSkuSeq', reads);
        const topSku = snap.docs[0]?.data()?.sku as string | undefined;
        const dbMax = parseNewProductSkuSeq(topSku, letter) ?? 0;
        markSessionSkuDbMax(letter, dbMax);
      } catch (err) {
        if (isBreakerOrQuotaStopError(err)) throw err;
        console.warn('[db.ts] getNextAutoProductSku fallback to local/cache:', err);
      }
    }
  }

  return computeNextSkuNumberFromSources({
    letter,
    dbOrSessionMax: getSessionSkuCacheEntry(letter).maxSeq,
    localProducts: getPooledLocalProductsForSku(params.localProducts),
    offset: params.offset,
  });
}

function isDerivedVariantSkuFor(
  variantSku: string | undefined | null,
  productSku: string,
  index: number
): boolean {
  const cleanVar = String(variantSku || '').trim().toUpperCase();
  if (!cleanVar) return true;
  if (cleanVar === resolveVariantSkuFallback(productSku, index)) return true;
  if (cleanVar === `${productSku}-V${index + 1}`) return true;
  if (cleanVar.startsWith(productSku) && /^[A-Z]+$/.test(cleanVar.slice(productSku.length))) {
    return true;
  }
  return false;
}

export async function saveNewProductWithSkuRetry(params: {
  product: Omit<Product, 'id'>;
  userId: string;
  userName: string;
  idempotencyId?: string;
  autoGeneratedSku: boolean;
  maxRetries?: number;
  addProductFn?: typeof addProduct;
}): Promise<{
  productId: string;
  savedSku: string;
  savedVariants: Variant[];
  attempts: number;
}> {
  const addFn = params.addProductFn || addProduct;
  const maxRetries = Math.max(0, Math.floor(params.maxRetries ?? 3));

  let currentSku = String(params.product.sku || '').trim().toUpperCase();
  let currentVariants: Variant[] = Array.isArray(params.product.variants)
    ? params.product.variants.map((v) => ({ ...v }))
    : [];

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const attemptPayload: Omit<Product, 'id'> = {
      ...params.product,
      sku: currentSku,
      variants: currentVariants,
    };
    try {
      const productId = await addFn(
        attemptPayload,
        params.userId,
        params.userName,
        params.idempotencyId ? { idempotencyId: params.idempotencyId } : undefined
      );
      recordSavedNewProductSku(currentSku);
      return {
        productId,
        savedSku: currentSku,
        savedVariants: currentVariants,
        attempts: attempt + 1,
      };
    } catch (err) {
      const parsedSeq = parseNewProductSkuSeq(currentSku);
      const canRetry =
        params.autoGeneratedSku &&
        attempt < maxRetries &&
        parsedSeq !== null &&
        isDuplicateProductKeyError(err) &&
        err.kind === 'sku';

      if (!canRetry || parsedSeq === null) {
        throw err;
      }

      recordSavedNewProductSku(currentSku);
      const nextSku = formatNewProductSku(currentSku[0], parsedSeq + 1);
      currentVariants = currentVariants.map((v, idx) =>
        isDerivedVariantSkuFor(v.variantSku, currentSku, idx)
          ? { ...v, variantSku: resolveVariantSkuFallback(nextSku, idx) }
          : v
      );
      currentSku = nextSku;
    }
  }

  throw new Error('Failed to allocate unique SKU after retries.');
}

/**
 * Lightweight limit(1) existence check for permanent product deletion.
 * Checks product.referenceCount if present, fresh local caches for orders/invoices (0 reads),
 * and otherwise executes bounded limit(1) queries by productId.
 */
export async function checkProductReferencesQuick(
  productId: string,
  productMeta?: { referenceCount?: number } | null
): Promise<{ ordersCount: number; invoicesCount: number; logsCount: number }> {
  if (!productId) return { ordersCount: 0, invoicesCount: 0, logsCount: 0 };
  if (typeof productMeta?.referenceCount === 'number' && productMeta.referenceCount === 0) {
    return { ordersCount: 0, invoicesCount: 0, logsCount: 0 };
  }
  if (!auth?.currentUser) return { ordersCount: 0, invoicesCount: 0, logsCount: 0 };

  const cachedOrders = localStore.getFresh<any[]>('orders', 5 * 60_000);
  const cachedInvoices = localStore.getFresh<any[]>('invoices', 5 * 60_000);

  const checkOrders = async (): Promise<number> => {
    if (cachedOrders) {
      return cachedOrders.some((o) => o?.items?.some((it: any) => it?.productId === productId)) ? 1 : 0;
    }
    const snap = await getDocs(
      query(collection(db, 'orders'), where('productIds', 'array-contains', productId), limit(1))
    ).catch(() => null);
    perfTrackRead('orders/existsByProduct', snap ? Math.max(snap.size, 0) : 0);
    return snap && !snap.empty ? 1 : 0;
  };

  const checkInvoices = async (): Promise<number> => {
    if (cachedInvoices) {
      return cachedInvoices.some((i) => i?.items?.some((it: any) => it?.productId === productId)) ? 1 : 0;
    }
    const snap = await getDocs(
      query(collection(db, 'invoices'), where('productIds', 'array-contains', productId), limit(1))
    ).catch(() => null);
    perfTrackRead('invoices/existsByProduct', snap ? Math.max(snap.size, 0) : 0);
    return snap && !snap.empty ? 1 : 0;
  };

  const checkLogs = async (): Promise<number> => {
    const snap = await getDocs(
      query(collection(db, 'stockLogs'), where('productId', '==', productId), limit(1))
    ).catch(() => null);
    perfTrackRead('stockLogs/existsByProduct', snap ? Math.max(snap.size, 0) : 0);
    return snap && !snap.empty ? 1 : 0;
  };

  const [ordersCount, invoicesCount, logsCount] = await Promise.all([
    checkOrders(),
    checkInvoices(),
    checkLogs(),
  ]);
  return { ordersCount, invoicesCount, logsCount };
}

// ==========================================
// STOCK LOG OPERATIONS
// ==========================================

const stockLogsMemoryCache = new Map<string, { logs: StockLog[]; ts: number }>();
const STOCK_LOGS_CACHE_TTL_MS = 3 * 60 * 1000;

export interface ProductStockHistoryPage {
  items: StockLog[];
  nextCursor: any | null;
  hasMore: boolean;
  fromCache: boolean;
  indexMissing?: boolean;
  error?: string;
}

const PRODUCT_STOCK_HISTORY_CACHE_TTL_MS = 2 * 60 * 1000;
const productStockHistoryCache = new Map<
  string,
  { items: StockLog[]; nextCursor: any | null; hasMore: boolean; ts: number; pageSize: number }
>();

export function invalidateProductStockHistoryCache(productId?: string): void {
  if (productId) {
    productStockHistoryCache.delete(productId);
  } else {
    productStockHistoryCache.clear();
  }
}

export function invalidateStockLogsCache(): void {
  stockLogsMemoryCache.clear();
  productStockHistoryCache.clear();
}

function isMissingIndexError(err: unknown): boolean {
  const code = String((err as any)?.code || '').toLowerCase();
  const msg = String((err as any)?.message || '').toLowerCase();
  return code === 'failed-precondition' || msg.includes('requires an index') || msg.includes('need an index') || (msg.includes('index') && msg.includes('create'));
}

/**
 * Paginated per-product Stock History query (Super Admin UI).
 * Uses ONLY the composite index (productId ASC, timestamp DESC).
 * Strictly NO silent fallback to unfiltered stockLogs reads.
 */
export async function getProductStockHistoryPage({
  productId,
  pageSize = 30,
  cursor = null,
  forceRefresh = false,
}: {
  productId: string;
  pageSize?: number;
  cursor?: any | null;
  forceRefresh?: boolean;
}): Promise<ProductStockHistoryPage> {
  const cleanId = String(productId || '').trim();
  if (!cleanId) {
    return { items: [], nextCursor: null, hasMore: false, fromCache: false };
  }
  const safePageSize = Math.max(1, Math.min(Number(pageSize) || 30, 50));
  const isFirstPage = !cursor;

  if (isFirstPage && !forceRefresh) {
    const cached = productStockHistoryCache.get(cleanId);
    if (
      cached &&
      cached.pageSize === safePageSize &&
      Date.now() - cached.ts < PRODUCT_STOCK_HISTORY_CACHE_TTL_MS
    ) {
      return {
        items: cached.items,
        nextCursor: cached.nextCursor,
        hasMore: cached.hasMore,
        fromCache: true,
      };
    }
  }

  if (!auth?.currentUser) {
    return { items: [], nextCursor: null, hasMore: false, fromCache: false };
  }

  try {
    const constraints: any[] = [
      where('productId', '==', cleanId),
      orderBy('timestamp', 'desc'),
    ];
    if (cursor) {
      if (
        typeof cursor === 'object' &&
        cursor !== null &&
        '_sortCursor' in cursor &&
        cursor._sortCursor !== undefined
      ) {
        constraints.push(startAfter(cursor._sortCursor));
      } else {
        constraints.push(startAfter(cursor));
      }
    }
    constraints.push(limit(safePageSize + 1));

    const q = query(collection(db, 'stockLogs'), ...constraints);
    const snap = await getDocs(q);
    perfTrackRead('stockLogs/getProductHistoryPage', snap.size || 0);

    const docs = snap.docs;
    const hasMore = docs.length > safePageSize;
    const pageDocs = hasMore ? docs.slice(0, safePageSize) : docs;
    const pageItems: StockLog[] = pageDocs.map((d) => ({ id: d.id, ...(d.data() as any) } as StockLog));
    const lastDoc = hasMore && pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null;
    const lastItem = hasMore && pageItems.length > 0 ? pageItems[pageItems.length - 1] : null;
    const nextCursor = lastDoc
      ? typeof lastDoc.exists === 'function'
        ? lastDoc
        : lastItem?.timestamp !== undefined
        ? { _sortCursor: lastItem.timestamp }
        : null
      : null;

    const nowTs = Date.now();
    if (isFirstPage) {
      productStockHistoryCache.set(cleanId, {
        items: pageItems,
        nextCursor,
        hasMore,
        ts: nowTs,
        pageSize: safePageSize,
      });
    } else {
      const existing = productStockHistoryCache.get(cleanId);
      const baseItems = existing && existing.pageSize === safePageSize ? existing.items : [];
      const seenIds = new Set(baseItems.map((it) => it.id));
      const mergedItems = [...baseItems, ...pageItems.filter((it) => !seenIds.has(it.id))];
      productStockHistoryCache.set(cleanId, {
        items: mergedItems,
        nextCursor,
        hasMore,
        ts: nowTs,
        pageSize: safePageSize,
      });
    }

    return {
      items: pageItems,
      nextCursor,
      hasMore,
      fromCache: false,
    };
  } catch (error: any) {
    if (isMissingIndexError(error)) {
      return {
        items: [],
        nextCursor: null,
        hasMore: false,
        fromCache: false,
        indexMissing: true,
        error: 'Stock history needs an index',
      };
    }
    console.error('Error fetching product stock history page:', error);
    return {
      items: [],
      nextCursor: null,
      hasMore: false,
      fromCache: false,
      error: error?.message || 'Failed to load stock history.',
    };
  }
}

function prependStockLogToCaches(createdLog: StockLog): void {
  const nowTs = Date.now();
  if (createdLog.productId) {
    productStockHistoryCache.delete(createdLog.productId);
  }
  stockLogsMemoryCache.forEach((entry, key) => {
    const [scopeKey, limitStr] = key.split('_');
    if (scopeKey === 'ALL' || scopeKey === createdLog.productId) {
      const safeLimit = Number(limitStr) || 80;
      const deduped = entry.logs.filter((l) => l.id !== createdLog.id);
      entry.logs = [createdLog, ...deduped].slice(0, safeLimit);
      entry.ts = nowTs;
    }
  });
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
 * Targeted supplier stock log query using stored `supplierName` field
 * (avoids reading 50 global stock logs and filtering in the browser).
 */
export async function getStockLogsBySupplier(
  supplierName: string,
  maxRows: number = 50,
  forceRefresh: boolean = false
): Promise<StockLog[]> {
  const cleanName = String(supplierName || '').trim();
  if (!cleanName || !auth?.currentUser) return [];
  const safeLimit = Math.max(1, Math.min(maxRows, 100));
  const cacheKey = `SUPPLIER_${cleanName.toLowerCase()}_${safeLimit}`;
  if (!forceRefresh) {
    const mem = stockLogsMemoryCache.get(cacheKey);
    if (mem && Date.now() - mem.ts < STOCK_LOGS_CACHE_TTL_MS) {
      return mem.logs;
    }
  }
  try {
    const q = query(
      collection(db, 'stockLogs'),
      where('supplierName', '==', cleanName),
      limit(safeLimit)
    );
    const snap = await getDocs(q);
    perfTrackRead('stockLogs/get(bySupplier)', snap.size || 0);
    const logs: StockLog[] = [];
    snap.forEach((d) => {
      logs.push({ id: d.id, ...(d.data() as any) } as StockLog);
    });
    const sorted = logs.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    stockLogsMemoryCache.set(cacheKey, { logs: sorted, ts: Date.now() });
    return sorted;
  } catch (err) {
    console.warn('getStockLogsBySupplier failed:', err);
    return [];
  }
}

/**
 * Adds a stock log and updates only the stock logs cache cleanly without invalidating product caches.
 */
export async function addStockLog(log: Omit<StockLog, 'id' | 'timestamp'>): Promise<StockLog> {
  try {
    const logColRef = collection(db, 'stockLogs');
    const sanitizedData = sanitizeData({
      ...log,
      timestamp: Date.now()
    });
    const docRef = await addDoc(logColRef, sanitizedData);
    const createdLog: StockLog = { id: docRef.id, ...(sanitizedData as any) };
    prependStockLogToCaches(createdLog);
    return createdLog;
  } catch (error) {
    console.error('Error logging stock transaction:', error);
    handleFirestoreError(error, OperationType.CREATE, 'stockLogs');
  }
}



export interface ProductAttributes {
  colors: string[];
  sizes: string[];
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
    cid = await getNextCustomerId();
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
    handleFirestoreError(error, OperationType.CREATE, 'customers');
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
  const hasDateFilter = Boolean(options?.dateFrom || options?.dateTo);
  const pageCacheKey = hasDateFilter
    ? `orders_page_${options?.dateFrom || 'any'}_${options?.dateTo || 'any'}`
    : 'orders_page';
  if (!options?.forceRefresh && !options?.cursor) {
    const freshPage = localStore.getFresh<{ pageSize: number; items: Order[]; hasMore: boolean; lastSortValue: number | null }>(pageCacheKey, TXN_PAGE_TTL_MS);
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
      const snapshot = !options?.cursor
        ? await getDocsCacheFirstWhenSynced(q, pageCacheKey, TXN_PAGE_TTL_MS, Boolean(options?.forceRefresh), pageSize)
        : await getDocs(q);
      if (!snapshot?.metadata?.fromCache) {
        perfTrackRead(`orders/getOrdersPage(${pageSize})`, snapshot.size || 1);
      }
      const items = snapshot.docs.map((docSnap: any) => ({ id: docSnap.id, ...docSnap.data() } as Order));
      if (!options?.cursor) {
        localStore.set(pageCacheKey, {
          pageSize,
          items,
          hasMore: snapshot.docs.length >= pageSize,
          lastSortValue: items[items.length - 1]?.createdAt ?? null,
        });
        if (!hasDateFilter && items.length > 0) {
          localStore.set('orders', items);
          dbCache.setLimitedOrders(pageSize, items);
          localStore.set('orders_limited', { limitCount: pageSize, items });
        }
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
  return options?.cursor
    ? fetchFn()
    : dedupeDbRead(`getOrdersPage:${pageCacheKey}:${pageSize}`, fetchFn, Boolean(options?.forceRefresh));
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

      const [settingsSnap, saleLedgerSnap, summaryState, dashSalesPeriod, ...otherSnaps] = await Promise.all([
        txn.get(settingsRef),
        txn.get(saleLedgerRef),
        readFinSummaryRefsInTransaction(txn, [orderDate], now),
        readDashboardSalesPeriodInTxn(txn, orderDate),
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
        writeDashboardSalesPeriodDeltaInTxn(txn, dashSalesPeriod, orderDate, null, sanitized as Order, now);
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
    const updatedOrderProductsForCache: Product[] = [];
    const updatedOrderPublicChanges: ProductChangePair[] = [];
    
    await runWithNonBlockingStaffCatalogMirror('updateOrderAndHandleStock', (includeMirror) =>
      runTransaction(db, async (transaction) => {
        updatedOrderProductsForCache.length = 0;
        updatedOrderPublicChanges.length = 0;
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
      const [finSettingsSnap, finCourierSnap, saleLedgerSnap, revSaleLedgerSnap, summaryState, existingOrderSnap, dashInvSummary, dashSalesPeriod] =
        await Promise.all([
          transaction.get(doc(db, FIN_COLLECTIONS.SETTINGS, 'config')),
          transaction.get(doc(db, FIN_COLLECTIONS.COURIERS, resolvedCourierPrelim.courierId)),
          transaction.get(doc(db, FIN_COLLECTIONS.LEDGER, saleLedgerId)),
          transaction.get(doc(db, FIN_COLLECTIONS.LEDGER, revSaleLedgerId)),
          readFinSummaryRefsInTransaction(transaction, [finOrderDate], nowFin),
          transaction.get(orderDocRef),
          (shouldDeduct || shouldRestore) ? readDashboardInventoryInTxn(transaction) : Promise.resolve(null),
          readDashboardSalesPeriodInTxn(transaction, finOrderDate),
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
            const rawSnapData = productSnap.data() || {};
            const productData = (updatedProductDocs.get(item.productId) || rawSnapData) as Product;
            const hasRawVariants = Array.isArray(productData.variants) && productData.variants.length > 0;
            const sourceVariants: Variant[] = hasRawVariants
              ? productData.variants
              : [
                  {
                    id: item.variantId || 'v-1',
                    color: 'Default',
                    model: 'Standard',
                    stock: Number((productData as any).stock ?? productData.totalStock ?? 0),
                    reservedQty: Math.max(0, Number(productData.reservedQty) || 0),
                  },
                ];
            const reqVarLower = String(item.variantId || '').trim().toLowerCase();
            const matchSingleDefault =
              !hasRawVariants ||
              (sourceVariants.length === 1 &&
                sourceVariants[0].id === 'v-1' &&
                (!reqVarLower || reqVarLower === 'default' || reqVarLower === 'standard'));
            const targetVarId = matchSingleDefault ? sourceVariants[0].id : item.variantId;

            const updatedVariants = sourceVariants.map((v: Variant) => {
              if (v.id === targetVarId) {
                const beforeQty = Number(v.stock) || 0;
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
            const deductUpdatePayload: Record<string, any> = {
              variants: updatedVariants,
              totalStock: deductTotalStock,
              reservedQty: reservedTotal,
              stockStatus: deductStockStatus,
            };
            if ('stock' in rawSnapData || !Array.isArray(rawSnapData.variants) || rawSnapData.variants.length === 0) {
              deductUpdatePayload.stock = deductTotalStock;
            }
            transaction.update(productRef, deductUpdatePayload);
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
            const rawSnapData = productSnap.data() || {};
            const productData = (updatedProductDocs.get(item.productId) || rawSnapData) as Product;
            const hasRawVariants = Array.isArray(productData.variants) && productData.variants.length > 0;
            const sourceVariants: Variant[] = hasRawVariants
              ? productData.variants
              : [
                  {
                    id: item.variantId || 'v-1',
                    color: 'Default',
                    model: 'Standard',
                    stock: Number((productData as any).stock ?? productData.totalStock ?? 0),
                    reservedQty: Math.max(0, Number(productData.reservedQty) || 0),
                  },
                ];
            const reqVarLower = String(item.variantId || '').trim().toLowerCase();
            const matchSingleDefault =
              !hasRawVariants ||
              (sourceVariants.length === 1 &&
                sourceVariants[0].id === 'v-1' &&
                (!reqVarLower || reqVarLower === 'default' || reqVarLower === 'standard'));
            const targetVarId = matchSingleDefault ? sourceVariants[0].id : item.variantId;

            const updatedVariants = sourceVariants.map((v: Variant) => {
              if (v.id === targetVarId) {
                const beforeQty = Number(v.stock) || 0;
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
            const restoreUpdatePayload: Record<string, any> = {
              variants: updatedVariants,
              totalStock: restoreTotalStock,
              reservedQty: reservedTotal,
              stockStatus: restoreStockStatus,
            };
            if ('stock' in rawSnapData || !Array.isArray(rawSnapData.variants) || rawSnapData.variants.length === 0) {
              restoreUpdatePayload.stock = restoreTotalStock;
            }
            transaction.update(productRef, restoreUpdatePayload);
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
      dashInvChanges.forEach((chg) => {
        if (chg.newProduct) {
          if (includeMirror) {
            updateStaffCatalogStockInTxn(transaction, chg.productId, chg.newProduct, nowFin);
          }
          updatedOrderProductsForCache.push(normalizeProduct(chg.productId, chg.newProduct));
          updatedOrderPublicChanges.push(chg);
        }
      });
      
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
      writeDashboardSalesPeriodDeltaInTxn(
        transaction,
        dashSalesPeriod,
        finOrderDate,
        prevOrderForDash,
        { ...(prevOrderForDash || {}), ...sanitizedOrder, id: orderId } as Order,
        nowFin
      );
      })
    );
    invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
    dbCache.orders = null;
    dbCache.invoices = null;
    updatedOrderProductsForCache.forEach((p) => {
      upsertProductInCaches(p);
      invalidateProductStockHistoryCache(p.id);
    });
    updatedOrderPublicChanges.forEach((chg) => {
      maybeSchedulePublicCatalogRebuildOnProductChange(
        chg.oldProduct,
        chg.newProduct,
        'updateOrderAndHandleStock'
      );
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
    const editedOrderProductsForCache: Product[] = [];
    const editedOrderPublicChanges: ProductChangePair[] = [];

    await runWithNonBlockingStaffCatalogMirror('updateOrderFullDetails', (includeMirror) =>
      runTransaction(db, async (transaction) => {
        editedOrderProductsForCache.length = 0;
        editedOrderPublicChanges.length = 0;
        resultOrder = null;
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
      const [invoiceSnap, dashInvSummary, dashSalesPeriod] = await Promise.all([
        existingOrder.invoiceId ? transaction.get(doc(db, 'invoices', existingOrder.invoiceId)) : Promise.resolve(null),
        isStockDeducted ? readDashboardInventoryInTxn(transaction) : Promise.resolve(null),
        readDashboardSalesPeriodInTxn(transaction, dashOrderDate),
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
      if (updatedProdStateMap.size > 0) {
        const mirrorNowTs = Date.now();
        updatedProdStateMap.forEach((nextProd, pid) => {
          if (includeMirror) {
            updateStaffCatalogStockInTxn(transaction, pid, nextProd, mirrorNowTs);
          }
          editedOrderProductsForCache.push(normalizeProduct(pid, nextProd));
          const origSnap = productSnaps.get(pid);
          if (origSnap && origSnap.exists()) {
            const changePair: ProductChangePair = {
              productId: pid,
              oldProduct: { id: pid, ...(origSnap.data() as Product) },
              newProduct: nextProd,
            };
            dashInvChanges.push(changePair);
            editedOrderPublicChanges.push(changePair);
          }
        });
        if (dashInvSummary && dashInvChanges.length > 0) {
          writeDashboardInventoryDeltaInTxn(transaction, dashInvSummary, dashInvChanges, userId, mirrorNowTs);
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
      writeDashboardSalesPeriodDeltaInTxn(
        transaction,
        dashSalesPeriod,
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
      })
    );

    // Invalidate caches
    dbCache.orders = null;
    dbCache.invoices = null;
    editedOrderProductsForCache.forEach((p) => {
      upsertProductInCaches(p);
      invalidateProductStockHistoryCache(p.id);
    });
    editedOrderPublicChanges.forEach((chg) => {
      maybeSchedulePublicCatalogRebuildOnProductChange(
        chg.oldProduct,
        chg.newProduct,
        'updateOrderFullDetails'
      );
    });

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

  if (typeof (auth as any)?.authStateReady === 'function') {
    await (auth as any).authStateReady().catch(() => undefined);
  }
  if (!auth?.currentUser) {
    return { invoice: null, order: null };
  }

  const targetLower = cleanRef.toLowerCase();

  // 1. Check local cache first (0 Firestore reads if hit; authenticated sessions only)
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
    if (!matchedOrd && cachedInv.orderId) {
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
  const hasDateFilter = Boolean(options?.dateFrom || options?.dateTo);
  const pageCacheKey = hasDateFilter
    ? `invoices_page_${options?.dateFrom || 'any'}_${options?.dateTo || 'any'}`
    : 'invoices_page';
  if (!options?.forceRefresh && !options?.cursor) {
    const freshPage = localStore.getFresh<{ pageSize: number; items: Invoice[]; hasMore: boolean; lastSortValue: number | null }>(pageCacheKey, TXN_PAGE_TTL_MS);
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
      const snapshot = !options?.cursor
        ? await getDocsCacheFirstWhenSynced(q, pageCacheKey, TXN_PAGE_TTL_MS, Boolean(options?.forceRefresh), pageSize)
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
      if (!options?.cursor) {
        localStore.set(pageCacheKey, {
          pageSize,
          items,
          hasMore: snapshot.docs.length >= pageSize,
          lastSortValue: items[items.length - 1]?.generatedAt ?? null,
        });
        if (!hasDateFilter && items.length > 0) {
          localStore.set('invoices', items);
          dbCache.setLimitedInvoices(pageSize, items);
          localStore.set('invoices_limited', { limitCount: pageSize, items });
        }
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
  return options?.cursor
    ? fetchFn()
    : dedupeDbRead(`getInvoicesPage:${pageCacheKey}:${pageSize}`, fetchFn, Boolean(options?.forceRefresh));
}


export interface AllocatedInvoiceNumber {
  prefix: string;
  nextNum: number;
  invoiceNum: string;
}

/**
 * Shared transactional invoice counter allocator reusing the exact existing
 * `settings/invoiceCounters`, `subBrands/{sub}`, and `settings/company` scheme.
 */
export function allocateInvoiceNumberInTxn(
  transaction: any,
  subBrand: string,
  companySettingsSnap: any,
  subBrandSnap: any,
  countersSnap: any
): AllocatedInvoiceNumber {
  const sub = normalizeSubBrandCode(subBrand);
  if (!sub || isLegacySatCode(sub)) {
    throw new Error('Parent company (Sky Automation Tech / SAT) cannot issue customer invoices. Assign a selling sub-brand first.');
  }
  const prefixes =
    companySettingsSnap && companySettingsSnap.exists()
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

  const countersRef = doc(db, 'settings', 'invoiceCounters');
  transaction.set(countersRef, counterPatch, { merge: true });

  const invoiceNum = `${prefix}-${String(nextNum).padStart(4, '0')}`;
  return { prefix, nextNum, invoiceNum };
}

export function invalidateOrderFlowCaches(createdOrder?: Order | null): void {
  dbCache.orders = null;
  dbCache.invoices = null;
  dbCache.customers = null;
  if (createdOrder) {
    const cached = localStore.get<Order[]>('orders') || [];
    localStore.set('orders', [createdOrder, ...cached]);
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
      const { prefix, invoiceNum } = allocateInvoiceNumberInTxn(
        transaction,
        sub,
        companySettingsSnap,
        subBrandSnap,
        countersSnap
      );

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

export class PaymentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaymentValidationError';
  }
}

export async function recordOrderPayment(
  orderId: string,
  amount: number,
  method: string,
  userId: string,
  userName: string,
  options?: { referenceNo?: string; paymentId?: string }
): Promise<{ paymentId: string; alreadyRecorded: boolean }> {
  let linkedPreOrderId = '';
  const now = Date.now();
  const safeAmount = roundMoney2(amount);
  if (!Number.isFinite(safeAmount) || safeAmount <= 0) {
    throw new PaymentValidationError('পেমেন্টের পরিমাণ শূন্যের (০) চেয়ে বেশি হতে হবে।');
  }

  const customPayId = typeof options?.paymentId === 'string' ? options.paymentId.trim() : '';
  const payId = customPayId || `ordpay_${now}_${Math.random().toString(36).slice(2, 7)}`;
  const payLedgerId = getOrderPaymentLedgerId(orderId, payId);
  const finSettingsPrelim = await getFinSettings().catch(() => getDefaultFinSettings());
  const prelimCashAccId = finSettingsPrelim.defaultCashAccountId || 'city_bank';
  let targetAccountId = resolveFinAccountIdForPaymentMethod(method, prelimCashAccId);
  const trimmedRef = options?.referenceNo?.trim() || '';
  const lockId = buildPaymentTxnLockId(method, trimmedRef);
  let idempotentSkip = false;

  try {
    const orderRef = doc(db, 'orders', orderId);
    const lockRef = lockId ? doc(db, 'payments_txn_locks', lockId) : null;
    await runTransaction(db, async (transaction) => {
      idempotentSkip = false;
      const orderSnap = await transaction.get(orderRef);
      if (!orderSnap.exists()) {
        throw new PaymentValidationError('অর্ডারটি পাওয়া যায়নি।');
      }

      const order = orderSnap.data() as Order;
      const existingHistory = Array.isArray(order.paymentHistory) ? order.paymentHistory : [];

      // Idempotency guard: if this exact paymentId was already persisted on the order, do NOT double-count or rewrite
      if (customPayId && existingHistory.some((p) => p?.id === customPayId)) {
        idempotentSkip = true;
        return;
      }

      // Live due / overpayment protection inside transaction
      const liveTotal = roundMoney2(Math.max(0, Number(order.totalAmount || 0)));
      const livePaidBefore = roundMoney2(Math.max(0, Number(order.amountPaid || 0)));
      const liveDue = roundMoney2(
        Math.max(
          0,
          order.amountDue !== undefined && order.amountDue !== null
            ? Number(order.amountDue)
            : roundMoney2(liveTotal - livePaidBefore)
        )
      );
      if (liveDue <= 0) {
        throw new PaymentValidationError('এই অর্ডারের কোনো বকেয়া অবশিষ্ট নেই।');
      }
      if (safeAmount > liveDue) {
        throw new PaymentValidationError(
          `পেমেন্টের পরিমাণ (৳${safeAmount.toLocaleString()}) অবশিষ্ট বকেয়ার (৳${liveDue.toLocaleString()}) চেয়ে বেশি হতে পারে না।`
        );
      }

      const resolvedCourierPrelim = resolveFinCourierFromOrder(order);
      if (resolvedCourierPrelim.deliveryType === 'external_courier' && isCodPaymentMethod(method)) {
        throw new PaymentValidationError(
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
        dashSalesPeriod,
      ] = await Promise.all([
        invoiceRef ? transaction.get(invoiceRef) : Promise.resolve(null),
        preOrderRef ? transaction.get(preOrderRef) : Promise.resolve(null),
        transaction.get(finSettingsRef),
        transaction.get(saleLedgerRef),
        transaction.get(finAccRef),
        transaction.get(payLedgerRef),
        lockRef ? transaction.get(lockRef) : Promise.resolve(null),
        readFinSummaryRefsInTransaction(transaction, [payDate], now),
        readDashboardSalesPeriodInTxn(transaction, orderDashDate),
      ]);

      if (lockRef && lockSnap?.exists()) {
        const existingLock = lockSnap.data() as {
          preOrderNumber?: string;
          orderId?: string;
          invoiceNumber?: string;
          amount?: number;
          paymentId?: string;
        };
        if (customPayId && existingLock.paymentId === customPayId) {
          idempotentSkip = true;
          return;
        }
        const targetLabel = existingLock.preOrderNumber
          ? `Pre-Order ${existingLock.preOrderNumber}`
          : existingLock.invoiceNumber
          ? `Invoice ${existingLock.invoiceNumber}`
          : existingLock.orderId
          ? `Order ${existingLock.orderId}`
          : 'another payment';
        throw new PaymentValidationError(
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
          throw new PaymentValidationError(
            `Cannot record payment: Finance account "${targetAccountId}" was not found. Configure accounts in Finance first.`
          );
        }
        const finAcc = { ...(finAccSnap.data() as FinAccount), id: finAccSnap.id };
        if (!finAcc.active) {
          throw new PaymentValidationError(`Cannot record payment: Finance account "${finAcc.name}" is inactive.`);
        }
        const resolvedCourier = resolvedCourierPrelim;
        const isAfterSaleRecognition = saleLedgerSnap.exists();
        const lines = buildOrderPaymentLines({
          amount: safeAmount,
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
          description: `${isAfterSaleRecognition ? 'Collected due' : 'Prepaid'} ৳${safeAmount.toFixed(2)} via ${finAcc.name} for Order ${orderId} (${order.customerName})${trimmedRef ? ` · TrxID: ${trimmedRef}` : ''}`,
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
            amount: safeAmount,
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

      // Now perform order/invoice/preOrder writes atomically using roundMoney2
      const newHistoryEntry: OrderPaymentHistory = {
        id: payId,
        amount: safeAmount,
        method,
        ...(trimmedRef ? { referenceNo: trimmedRef } : {}),
        date: now,
        recordedBy: userName,
      };

      const updatedHistory = [...existingHistory, newHistoryEntry];
      const newAmountPaid = roundMoney2(livePaidBefore + safeAmount);
      const newAmountDue = roundMoney2(Math.max(0, roundMoney2(liveTotal - newAmountPaid)));

      let newPaymentStatus: PaymentStatus = 'Partial';
      if (newAmountDue <= 0) {
        newPaymentStatus = 'Paid';
      } else if (newAmountPaid <= 0) {
        newPaymentStatus = 'Due';
      }

      transaction.update(orderRef, {
        paymentHistory: updatedHistory,
        amountPaid: newAmountPaid,
        amountDue: newAmountDue,
        paymentStatus: newPaymentStatus,
      });
      writeDashboardSalesPeriodDeltaInTxn(
        transaction,
        dashSalesPeriod,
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
          paymentStatus: newPaymentStatus,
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

    if (!idempotentSkip) {
      dbCache.orders = null;
      dbCache.invoices = null;
      invalidateFinCache(['accounts', 'aggregations', 'summaryGlobal', 'summaryDaily']);
      perfTrackWrite('orders/recordPayment', 1);

      if (linkedPreOrderId) {
        void triggerPublicTrackingSync(linkedPreOrderId).catch(() => {});
      }
    }

    return { paymentId: payId, alreadyRecorded: idempotentSkip };
  } catch (error) {
    if (error instanceof PaymentValidationError || (error as any)?.name === 'PaymentValidationError') {
      throw error;
    }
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
      const [orderSnap, invoiceSnap, preOrderSnap, origLedgerSnap, revLedgerSnap, fallbackAccSnap, dashSalesPeriod] =
        await Promise.all([
          transaction.get(orderRef),
          invoiceRef ? transaction.get(invoiceRef) : Promise.resolve(null),
          preOrderRef ? transaction.get(preOrderRef) : Promise.resolve(null),
          transaction.get(doc(db, FIN_COLLECTIONS.LEDGER, origLedgerId)),
          transaction.get(doc(db, FIN_COLLECTIONS.LEDGER, revLedgerId)),
          transaction.get(doc(db, FIN_COLLECTIONS.ACCOUNTS, fallbackAccId)),
          readDashboardSalesPeriodInTxn(transaction, prelimDashDate),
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
      writeDashboardSalesPeriodDeltaInTxn(
        transaction,
        dashSalesPeriod,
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

const SUPPLIERS_SUMMARY_SHORT_TTL_MS = 30 * 1000;
let cachedSuppliersSummary: {
  data: { totalCount: number; totalPurchases: number; totalOutstandingDue: number };
  ts: number;
} | null = null;

export function invalidateSuppliersSummaryCache(): void {
  cachedSuppliersSummary = null;
  localStore.invalidate('dashboard_suppliers_summary');
}

export async function getSuppliersSummaryAggregate(options?: {
  throwOnError?: boolean;
  forceRefresh?: boolean;
}): Promise<{
  totalCount: number;
  totalPurchases: number;
  totalOutstandingDue: number;
}> {
  if (!auth?.currentUser) {
    if (options?.throwOnError) {
      throw new Error('Authentication required to read supplier summary.');
    }
    return { totalCount: 0, totalPurchases: 0, totalOutstandingDue: 0 };
  }
  if (
    !options?.forceRefresh &&
    cachedSuppliersSummary &&
    Date.now() - cachedSuppliersSummary.ts < SUPPLIERS_SUMMARY_SHORT_TTL_MS
  ) {
    return cachedSuppliersSummary.data;
  }
  return dedupeDbRead('getSuppliersSummaryAggregate', async () => {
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
      const result = {
        totalCount: Number(data.totalCount) || 0,
        totalPurchases,
        totalOutstandingDue: totalOpeningBalance + totalPurchases - totalPaid,
      };
      cachedSuppliersSummary = { data: result, ts: Date.now() };
      return result;
    } catch (err) {
      if (options?.throwOnError) {
        throw err;
      }
      const all = await getSuppliers().catch(() => [] as Supplier[]);
      const fallback = {
        totalCount: all.length,
        totalPurchases: all.reduce((s, sup) => s + (sup.totalPurchases || 0), 0),
        totalOutstandingDue: all.reduce((s, sup) => s + (sup.outstandingDue || 0), 0),
      };
      cachedSuppliersSummary = { data: fallback, ts: Date.now() };
      return fallback;
    }
  });
}

export async function addSupplier(supplierData: Omit<Supplier, 'id' | 'supplierCode' | 'totalPurchases' | 'totalPaid' | 'outstandingDue' | 'currentBalance' | 'createdAt'>): Promise<string> {
  dbCache.suppliers = null;
  invalidateSuppliersSummaryCache();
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
  invalidateSuppliersSummaryCache();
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
  invalidateSuppliersSummaryCache();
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
  invalidateSuppliersSummaryCache();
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
  invalidateSuppliersSummaryCache();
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
  const collections = ['products', 'orders', 'invoices', 'customers', 'suppliers', 'stockLogs', 'expenses', 'categories', 'brands', 'users'];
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

// (Login history and session revocation helpers extracted to ./sessionProfile and re-exported above)

