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
} from './meteredFirestore';
import { pushProductToReseller } from '../services/resellerSync';
import { normalizeProductImages } from '../utils/productImageUpload';
import { db, auth } from './config';
import { perfTrackRead, perfTrackWrite, perfTrackListener } from '../utils/perfLogger';
import { triggerPublicTrackingSync } from './trackingSyncBridge';
import { triggerFinanceSummarySync } from './financeSyncBridge';
import { getDhakaDayEndMs, getDhakaDayStartMs, getDhakaIsoDate, getDhakaParts } from '../utils/dhakaDate';
import {
  getRegistrySubBrandsSync,
  isLegacySatCode,
  normalizeSubBrandCode,
  SHARED_ACCOUNTING_TAG,
} from '../utils/subBrands';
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
  AccountingVoucher,
  AccountingAllocationSettings,
  AccountingBulkTagCollection
} from '../types';

// (Core session/profile helpers extracted to ./sessionProfile and re-exported above)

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
      users.push(stripPasswordFields({ id: doc.id, ...(data as any) } as UserProfile));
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



export function subscribeToUsers(callback: (users: UserProfile[]) => void): () => void {
  if (!auth?.currentUser) return () => {};
  try {
    const colRef = collection(db, 'users');
    const unsubscribe = onSnapshot(colRef, (querySnapshot) => {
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
      getAllUsers().then(callback).catch(() => {});
    });
    return unsubscribe;
  } catch (err) {
    console.warn('Failed to attach subscribeToUsers:', err);
    getAllUsers().then(callback).catch(() => {});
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
  invalidateProductsCache();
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
  invalidateProductsCache();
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

const PRODUCTS_CACHE_TTL_MS = 5 * 60 * 1000;
const PRODUCTS_BADGE_TTL_MS = 5 * 60 * 1000;

export interface ProductBadgeCounts {
  outOfStockCount: number;
  archiveCount: number;
  pendingProductsCount: number;
  deletionRequestsCount: number;
  fetchedAt: number;
}

export interface CursorPageResult<T> {
  items: T[];
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
}

export function invalidateProductsCache(): void {
  dbCache.products = null;
  dbCache.productsArchived = null;
  try {
    localStorage.removeItem('sat_products_active_synced_at');
    localStorage.removeItem('sat_products_all_synced_at');
    localStorage.removeItem('products_badge_counts');
  } catch {}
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
  try {
    const colRef = collection(db, 'products');
    const [oosRes, archRes, pendRes, delRes] = await Promise.allSettled([
      getCountFromServer(query(colRef, where('archived', '==', false), where('stockStatus', '==', 'out_of_stock'))),
      getCountFromServer(query(colRef, where('archived', '==', true))),
      getCountFromServer(query(colRef, where('archived', '==', false), where('status', '==', 'pending_review'))),
      getCountFromServer(query(colRef, where('deletionStatus', '==', 'pending_approval'))),
    ]);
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
  } catch {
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
}

export async function getProducts(
  includeArchived: boolean = false,
  forceRefresh: boolean = false
): Promise<Product[]> {
  if (!forceRefresh && includeArchived && dbCache.productsArchived) return dbCache.productsArchived;
  if (!forceRefresh && !includeArchived && dbCache.products) return dbCache.products;
  
  const cacheKey = includeArchived ? 'products_archived' : 'products_active';
  const syncedKey = includeArchived ? 'sat_products_all_synced_at' : 'sat_products_active_synced_at';
  const cached = localStore.get<Product[]>(cacheKey);
  if (!auth?.currentUser) return cached || [];

  if (!forceRefresh && cached && cached.length > 0) {
    try {
      const syncedAt = Number(localStorage.getItem(syncedKey) || '0');
      if (syncedAt > 0 && Date.now() - syncedAt < PRODUCTS_CACHE_TTL_MS) {
        if (includeArchived) dbCache.productsArchived = cached;
        else dbCache.products = cached;
        return cached;
      }
    } catch {}
  }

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
    try {
      localStorage.setItem(syncedKey, String(Date.now()));
    } catch {}
    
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
  invalidateProductsCache();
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
  invalidateProductsCache();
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
  invalidateProductsCache();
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
  invalidateProductsCache();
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
    triggerFinanceSummarySync([Date.now()]);
  } catch (error) {
    console.error('Error logging stock transaction:', error);
    handleFirestoreError(error, OperationType.CREATE, 'stockLogs');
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
  const dateStr = getDhakaIsoDate(now);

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
      where('checkOutTime', '==', null)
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
    where('checkOutTime', '==', null)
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

export async function getTodayAttendance(userId: string): Promise<any[]> {
  const colRef = collection(db, 'attendance');
  const dateStr = getDhakaIsoDate();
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
    } else {
      dbCache.setLimitedCustomers(limitCount, list);
      if (!cached || cached.length === 0) {
        localStore.set('customers', list);
      }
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

export async function getCollectionCount(collectionName: string): Promise<number> {
  if (!auth?.currentUser) return 0;
  try {
    const snap = await getCountFromServer(collection(db, collectionName));
    perfTrackRead(`${collectionName}/count`, 1);
    return snap.data().count;
  } catch {
    return 0;
  }
}

export async function getCustomersPage(options?: {
  pageSize?: number;
  cursor?: QueryDocumentSnapshot<DocumentData> | null;
}): Promise<CursorPageResult<Customer>> {
  const pageSize = Math.max(10, Math.min(options?.pageSize ?? 200, 500));
  const cached = localStore.get<Customer[]>('customers') || [];
  if (!auth?.currentUser) {
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
  }
  try {
    const colRef = collection(db, 'customers');
    const constraints: any[] = [orderBy('createdAt', 'desc')];
    if (options?.cursor) constraints.push(startAfter(options.cursor));
    constraints.push(limit(pageSize));
    const snapshot = await getDocs(query(colRef, ...constraints));
    perfTrackRead(`customers/getCustomersPage(${pageSize})`, snapshot.size || 1);
    const items = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() } as Customer));
    if (!options?.cursor && items.length > 0) {
      localStore.set('customers', items);
    }
    return {
      items,
      lastDoc: snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null,
      hasMore: snapshot.docs.length >= pageSize,
    };
  } catch (error) {
    console.warn('getCustomersPage fallback to cache:', error);
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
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
  if (!options?.forceRefresh && limitCount) {
    const limitedHit = dbCache.getLimitedOrders(limitCount);
    if (limitedHit) return limitedHit;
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
    } else {
      dbCache.setLimitedOrders(limitCount, list);
      if (!cached || cached.length === 0) {
        localStore.set('orders', list);
      }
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

export async function getOrdersPage(options?: {
  pageSize?: number;
  cursor?: QueryDocumentSnapshot<DocumentData> | null;
  dateFrom?: string;
  dateTo?: string;
}): Promise<CursorPageResult<Order>> {
  const pageSize = Math.max(10, Math.min(options?.pageSize ?? 100, 500));
  const cached = localStore.get<Order[]>('orders') || [];
  if (!auth?.currentUser) {
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
  }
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
    if (options?.cursor) constraints.push(startAfter(options.cursor));
    constraints.push(limit(pageSize));
    const snapshot = await getDocs(query(colRef, ...constraints));
    perfTrackRead(`orders/getOrdersPage(${pageSize})`, snapshot.size || 1);
    const items = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() } as Order));
    if (!options?.cursor && !options?.dateFrom && !options?.dateTo && items.length > 0) {
      localStore.set('orders', items);
    }
    return {
      items,
      lastDoc: snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null,
      hasMore: snapshot.docs.length >= pageSize,
    };
  } catch (error) {
    console.warn('getOrdersPage fallback to cache:', error);
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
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
    triggerFinanceSummarySync([sanitized.createdAt, Date.now()]);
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
    triggerFinanceSummarySync([Date.now()]);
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
    invalidateProductsCache();
    triggerFinanceSummarySync([resultOrder?.createdAt, Date.now()]);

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
    } else {
      dbCache.setLimitedInvoices(limitCount, list);
      if (!cached || cached.length === 0) {
        localStore.set('invoices', list);
      }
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

export async function getInvoicesPage(options?: {
  pageSize?: number;
  cursor?: QueryDocumentSnapshot<DocumentData> | null;
  dateFrom?: string;
  dateTo?: string;
}): Promise<CursorPageResult<Invoice>> {
  const pageSize = Math.max(10, Math.min(options?.pageSize ?? 100, 500));
  const cached = localStore.get<Invoice[]>('invoices') || [];
  if (!auth?.currentUser) {
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
  }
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
    if (options?.cursor) constraints.push(startAfter(options.cursor));
    constraints.push(limit(pageSize));
    const snapshot = await getDocs(query(colRef, ...constraints));
    perfTrackRead(`invoices/getInvoicesPage(${pageSize})`, snapshot.size || 1);
    const items: Invoice[] = snapshot.docs.map((docSnap) => {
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
    if (!options?.cursor && !options?.dateFrom && !options?.dateTo && items.length > 0) {
      localStore.set('invoices', items);
    }
    return {
      items,
      lastDoc: snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null,
      hasMore: snapshot.docs.length >= pageSize,
    };
  } catch (error) {
    console.warn('getInvoicesPage fallback to cache:', error);
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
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
    triggerFinanceSummarySync([Date.now()]);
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
    triggerFinanceSummarySync([updatedOrderResult?.createdAt, Date.now()]);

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

export async function getExpensesPage(options?: {
  pageSize?: number;
  cursor?: QueryDocumentSnapshot<DocumentData> | null;
  startDate?: string;
  endDate?: string;
}): Promise<CursorPageResult<Expense>> {
  const pageSize = Math.max(10, Math.min(options?.pageSize ?? 150, 500));
  const cached = localStore.get<Expense[]>('expenses') || [];
  if (!auth?.currentUser) {
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
  }
  try {
    const colRef = collection(db, 'expenses');
    const constraints: any[] = [];
    if (options?.startDate) constraints.push(where('date', '>=', options.startDate));
    if (options?.endDate) constraints.push(where('date', '<=', options.endDate));
    constraints.push(orderBy('date', 'desc'));
    constraints.push(orderBy('createdAt', 'desc'));
    if (options?.cursor) constraints.push(startAfter(options.cursor));
    constraints.push(limit(pageSize));
    const snapshot = await getDocs(query(colRef, ...constraints));
    perfTrackRead(`expenses/getExpensesPage(${pageSize})`, snapshot.size || 1);
    const items = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() } as Expense));
    return {
      items,
      lastDoc: snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null,
      hasMore: snapshot.docs.length >= pageSize,
    };
  } catch (error) {
    console.warn('getExpensesPage fallback to cache:', error);
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
  }
}

export async function getExpensesSummaryAggregate(
  startDate?: string,
  endDate?: string
): Promise<{ totalCount: number; totalAmount: number }> {
  if (!auth?.currentUser) return { totalCount: 0, totalAmount: 0 };
  try {
    const colRef = collection(db, 'expenses');
    const constraints: any[] = [];
    if (startDate) constraints.push(where('date', '>=', startDate));
    if (endDate) constraints.push(where('date', '<=', endDate));
    const q = constraints.length > 0 ? query(colRef, ...constraints) : colRef;
    const aggSnap = await getAggregateFromServer(q, {
      totalCount: count(),
      totalAmount: sum('amount'),
    });
    perfTrackRead('expenses/aggregateSum', 1);
    return {
      totalCount: Number(aggSnap.data().totalCount) || 0,
      totalAmount: Number(aggSnap.data().totalAmount) || 0,
    };
  } catch {
    const all = await getExpenses().catch(() => [] as Expense[]);
    const filtered = all.filter((e) => {
      if (startDate && (e.date || '') < startDate) return false;
      if (endDate && (e.date || '') > endDate) return false;
      return true;
    });
    return {
      totalCount: filtered.length,
      totalAmount: filtered.reduce((s, e) => s + (Number(e.amount) || 0), 0),
    };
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
  const p = getDhakaParts();
  const dateStr = p.year.toString() +
    String(p.month).padStart(2, '0') +
    String(p.day).padStart(2, '0');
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
    triggerFinanceSummarySync([sanitized.date, sanitized.createdAt, Date.now()]);
    return docRef.id;
  } catch (error) {
    console.warn('addExpense remote save failed, stored locally:', error);
    const localId = `local_exp_${Date.now()}`;
    const cached = localStore.get<Expense[]>('expenses') || [];
    localStore.set('expenses', [{ id: localId, ...sanitized } as Expense, ...cached]);
    return localId;
  }
}

export async function addExpensesBatch(
  items: Array<Omit<Expense, 'id'>>,
  user: UserProfile | null
): Promise<{ count: number; totalAmount: number; ids: string[] }> {
  if (!items || items.length === 0) {
    throw new Error('No expense rows to save.');
  }
  dbCache.expenses = null;
  const now = Date.now();
  const prepared: Array<{ id: string; data: Omit<Expense, 'id'> }> = [];
  const p = getDhakaParts();
  const dateTag =
    p.year.toString() +
    String(p.month).padStart(2, '0') +
    String(p.day).padStart(2, '0');

  items.forEach((raw, idx) => {
    const uniqueSuffix = Math.floor(1000 + Math.random() * 9000);
    const docRef = doc(collection(db, 'expenses'));
    const sanitized = sanitizeData({
      ...raw,
      expenseId: raw.expenseId || `EXP-${dateTag}-${uniqueSuffix}-${idx + 1}`,
      createdAt: raw.createdAt || now + idx,
    });
    prepared.push({ id: docRef.id, data: sanitized });
  });

  const totalAmount = prepared.reduce((s, r) => s + (Number(r.data.amount) || 0), 0);
  const summaryNames = prepared
    .slice(0, 8)
    .map((r) => `${r.data.supplierName || r.data.category} (৳${(Number(r.data.amount) || 0).toLocaleString()})`)
    .join(', ');
  const extraCount = prepared.length > 8 ? ` +${prepared.length - 8} more` : '';

  const batch = writeBatch(db);
  for (const item of prepared) {
    batch.set(doc(db, 'expenses', item.id), item.data);
  }
  const auditRef = doc(collection(db, 'auditLogs'));
  batch.set(
    auditRef,
    sanitizeData({
      action: 'CREATE',
      targetType: 'Expense',
      targetId: prepared[0].id,
      targetName: `Batch Expenses (${prepared.length} items)`,
      details: `Added ${prepared.length} expenses totaling ৳${totalAmount.toLocaleString()}: ${summaryNames}${extraCount}`,
      userId: user?.id || 'system',
      userName: user?.name || 'Admin',
      userRole: user?.role || 'admin',
      timestamp: now,
    })
  );

  await batch.commit();

  const cached = localStore.get<Expense[]>('expenses') || [];
  const createdEntries = prepared.map((x) => ({ id: x.id, ...x.data } as Expense));
  localStore.set('expenses', [...createdEntries, ...cached]);

  const syncDates = Array.from(new Set(prepared.map((x) => x.data.date).filter(Boolean)));
  triggerFinanceSummarySync([...syncDates, now]);

  return {
    count: prepared.length,
    totalAmount,
    ids: prepared.map((x) => x.id),
  };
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
  const prev = cached.find((e) => e.id === id);
  const updated = cached.map(e => e.id === id ? { ...e, ...sanitized } : e);
  localStore.set('expenses', updated);
  triggerFinanceSummarySync([prev?.date, sanitized.date, Date.now()]);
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
  const prev = cached.find((e) => e.id === id || e.expenseId === id || (expenseId && e.expenseId === expenseId));
  localStore.set('expenses', cached.filter(e => e.id !== id && e.expenseId !== id && (!expenseId || e.expenseId !== expenseId)));
  triggerFinanceSummarySync([prev?.date, prev?.createdAt, Date.now()]);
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

export async function getIncomesPage(options?: {
  pageSize?: number;
  cursor?: QueryDocumentSnapshot<DocumentData> | null;
  startDate?: string;
  endDate?: string;
}): Promise<CursorPageResult<Income>> {
  const pageSize = Math.max(10, Math.min(options?.pageSize ?? 150, 500));
  const cached = localStore.get<Income[]>('incomes') || [];
  if (!auth?.currentUser) {
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
  }
  try {
    const colRef = collection(db, 'incomes');
    const constraints: any[] = [];
    if (options?.startDate) constraints.push(where('date', '>=', options.startDate));
    if (options?.endDate) constraints.push(where('date', '<=', options.endDate));
    constraints.push(orderBy('date', 'desc'));
    constraints.push(orderBy('createdAt', 'desc'));
    if (options?.cursor) constraints.push(startAfter(options.cursor));
    constraints.push(limit(pageSize));
    const snapshot = await getDocs(query(colRef, ...constraints));
    perfTrackRead(`incomes/getIncomesPage(${pageSize})`, snapshot.size || 1);
    const items = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() } as Income));
    return {
      items,
      lastDoc: snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null,
      hasMore: snapshot.docs.length >= pageSize,
    };
  } catch (error) {
    console.warn('getIncomesPage fallback to cache:', error);
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
  }
}

export async function getIncomesSummaryAggregate(
  startDate?: string,
  endDate?: string
): Promise<{ totalCount: number; totalAmount: number }> {
  if (!auth?.currentUser) return { totalCount: 0, totalAmount: 0 };
  try {
    const colRef = collection(db, 'incomes');
    const constraints: any[] = [];
    if (startDate) constraints.push(where('date', '>=', startDate));
    if (endDate) constraints.push(where('date', '<=', endDate));
    const q = constraints.length > 0 ? query(colRef, ...constraints) : colRef;
    const aggSnap = await getAggregateFromServer(q, {
      totalCount: count(),
      totalAmount: sum('amount'),
    });
    perfTrackRead('incomes/aggregateSum', 1);
    return {
      totalCount: Number(aggSnap.data().totalCount) || 0,
      totalAmount: Number(aggSnap.data().totalAmount) || 0,
    };
  } catch {
    const all = await getIncomes().catch(() => [] as Income[]);
    const filtered = all.filter((inc) => {
      if (startDate && (inc.date || '') < startDate) return false;
      if (endDate && (inc.date || '') > endDate) return false;
      return true;
    });
    return {
      totalCount: filtered.length,
      totalAmount: filtered.reduce((s, inc) => s + (Number(inc.amount) || 0), 0),
    };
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
  const p = getDhakaParts();
  const dateStr = p.year.toString() +
    String(p.month).padStart(2, '0') +
    String(p.day).padStart(2, '0');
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
    triggerFinanceSummarySync([sanitized.date, sanitized.createdAt, Date.now()]);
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
  const prev = cached.find((i) => i.id === id);
  const updated = cached.map(i => i.id === id ? { ...i, ...sanitized } : i);
  localStore.set('incomes', updated);
  triggerFinanceSummarySync([prev?.date, sanitized.date, Date.now()]);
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
  const prev = cached.find((i) => i.id === id || i.incomeId === id || (incomeId && i.incomeId === incomeId));
  localStore.set('incomes', cached.filter(i => i.id !== id && i.incomeId !== id && (!incomeId || i.incomeId !== incomeId)));
  triggerFinanceSummarySync([prev?.date, prev?.createdAt, Date.now()]);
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

export async function getSuppliersPage(options?: {
  pageSize?: number;
  cursor?: QueryDocumentSnapshot<DocumentData> | null;
}): Promise<CursorPageResult<Supplier>> {
  const pageSize = Math.max(10, Math.min(options?.pageSize ?? 100, 500));
  const cached = localStore.get<Supplier[]>('suppliers') || [];
  if (!auth?.currentUser) {
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
  }
  try {
    const colRef = collection(db, 'suppliers');
    const constraints: any[] = [orderBy('createdAt', 'desc')];
    if (options?.cursor) constraints.push(startAfter(options.cursor));
    constraints.push(limit(pageSize));
    const snapshot = await getDocs(query(colRef, ...constraints));
    perfTrackRead(`suppliers/getSuppliersPage(${pageSize})`, snapshot.size || 1);
    const items = snapshot.docs.map((docSnap) => mapSupplierDoc(docSnap));
    if (!options?.cursor && items.length > 0) {
      localStore.set('suppliers', items);
    }
    return {
      items,
      lastDoc: snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null,
      hasMore: snapshot.docs.length >= pageSize,
    };
  } catch (error) {
    console.warn('getSuppliersPage fallback to cache:', error);
    return {
      items: options?.cursor ? [] : cached.slice(0, pageSize),
      lastDoc: null,
      hasMore: false,
    };
  }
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

    triggerFinanceSummarySync([payload.createdAt, Date.now()]);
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

export async function migrateBaselineInvestmentToLedger(params: {
  date: string;
  amount: number;
  note?: string;
  subBrand?: string;
  user: UserProfile | null;
}): Promise<{ investmentId: string; amount: number; beforeBaseline: number; afterBaseline: number }> {
  const { date, amount, note, subBrand, user } = params;
  if (!user || user.role !== 'superadmin') {
    throw new Error('Only Super Admin can execute baseline capital migration.');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test((date || '').trim())) {
    throw new Error('Please choose a valid capital date (YYYY-MM-DD).');
  }
  const numAmount = Number(amount);
  if (!Number.isFinite(numAmount) || numAmount <= 0) {
    throw new Error('Migration capital amount must be greater than 0.');
  }

  const colRef = collection(db, 'investments');
  const existing = await getDocs(colRef);
  if (!existing.empty) {
    throw new Error(
      'Investments ledger already contains entries. Migration aborted to avoid duplicate capital.'
    );
  }

  const baseline = await getAccountingBaselineSettings();
  if (baseline.baselineInvestmentMigrated) {
    throw new Error('Baseline investment has already been migrated to the Investments ledger.');
  }

  const beforeBaseline = Number(baseline.baselineInvestment) || 39550;
  const cutoffFloorMs = Math.max(
    getDhakaDayStartMs(baseline.cutoffDate || '2026-03-31') || 0,
    Number(baseline.cutoffTimestamp) || 0
  );
  const now = Date.now();
  const createdAtMs = Math.max(now, cutoffFloorMs + 1000);
  const targetBrand = (subBrand || SHARED_ACCOUNTING_TAG).trim() || SHARED_ACCOUNTING_TAG;
  const entryNote = (note || '').trim() || 'Owner investment';

  const invRef = doc(colRef);
  const baseRef = doc(db, 'settings', 'accountingBaseline');
  const auditRef = doc(collection(db, 'auditLogs'));

  const updatedBaseline: AccountingBaselineSettings = {
    ...DEFAULT_ACCOUNTING_BASELINE,
    ...baseline,
    baselineInvestment: 0,
    baselineInvestmentMigrated: true,
    updatedAt: now,
    updatedBy: user?.name || 'Super Admin',
  };

  const batch = writeBatch(db);
  batch.set(
    invRef,
    sanitizeData({
      title: 'Owner capital',
      amount: numAmount,
      date: date.trim(),
      note: entryNote,
      subBrand: targetBrand,
      subBrandId: targetBrand,
      source: 'baseline_migration',
      isLocked: true,
      createdBy: user?.name || 'Super Admin',
      createdAt: createdAtMs,
    })
  );
  batch.set(baseRef, sanitizeData(updatedBaseline), { merge: true });
  batch.set(
    auditRef,
    sanitizeData({
      action: 'UPDATE',
      targetType: 'Accounting',
      targetId: invRef.id,
      targetName: 'Owner Capital Baseline Migration',
      details: `Migrated baseline investment ৳${numAmount.toLocaleString()} into investments/${invRef.id} (date=${date}, brand=${targetBrand}) and cleared baselineInvestment from ৳${beforeBaseline.toLocaleString()} to ৳0 (baselineInvestmentMigrated=true).`,
      userId: user?.id || 'system',
      userName: user?.name || 'Super Admin',
      userRole: user?.role || 'superadmin',
      timestamp: now,
    })
  );

  await batch.commit();
  try {
    localStorage.setItem('sat_accounting_baseline', JSON.stringify(updatedBaseline));
  } catch (e) {}

  triggerFinanceSummarySync([date.trim(), now]);

  return {
    investmentId: invRef.id,
    amount: numAmount,
    beforeBaseline,
    afterBaseline: 0,
  };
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
    triggerFinanceSummarySync([data.date, data.createdAt, Date.now()]);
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
    triggerFinanceSummarySync([Date.now()]);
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
    triggerFinanceSummarySync([data.date, data.createdAt, Date.now()]);
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'companyLosses');
  }
}

export async function addCompanyLossesBatch(
  items: Array<Omit<CompanyLoss, 'id'>>,
  user: UserProfile | null
): Promise<{ count: number; totalAmount: number; ids: string[] }> {
  if (!items || items.length === 0) {
    throw new Error('No loss rows to save.');
  }
  const now = Date.now();
  const prepared: Array<{ id: string; data: Omit<CompanyLoss, 'id'> }> = [];

  items.forEach((raw, idx) => {
    const docRef = doc(collection(db, 'companyLosses'));
    const sanitized = sanitizeData({
      ...raw,
      createdAt: raw.createdAt || now + idx,
    });
    prepared.push({ id: docRef.id, data: sanitized });
  });

  const totalAmount = prepared.reduce((s, r) => s + (Number(r.data.amount) || 0), 0);
  const summaryNames = prepared
    .slice(0, 8)
    .map((r) => `${r.data.title} (৳${(Number(r.data.amount) || 0).toLocaleString()})`)
    .join(', ');
  const extraCount = prepared.length > 8 ? ` +${prepared.length - 8} more` : '';

  const batch = writeBatch(db);
  for (const item of prepared) {
    batch.set(doc(db, 'companyLosses', item.id), item.data);
  }
  const auditRef = doc(collection(db, 'auditLogs'));
  batch.set(
    auditRef,
    sanitizeData({
      action: 'CREATE',
      targetType: 'Accounting',
      targetId: prepared[0].id,
      targetName: `Batch Company Losses (${prepared.length} items)`,
      details: `Added ${prepared.length} company losses totaling ৳${totalAmount.toLocaleString()}: ${summaryNames}${extraCount}`,
      userId: user?.id || 'system',
      userName: user?.name || 'Admin',
      userRole: user?.role || 'admin',
      timestamp: now,
    })
  );

  await batch.commit();

  const syncDates = Array.from(new Set(prepared.map((x) => x.data.date).filter(Boolean)));
  triggerFinanceSummarySync([...syncDates, now]);

  return {
    count: prepared.length,
    totalAmount,
    ids: prepared.map((x) => x.id),
  };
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
    triggerFinanceSummarySync([Date.now()]);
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
  baselineInvestmentMigrated: false,
  cutoffDate: getDhakaIsoDate(),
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
    triggerFinanceSummarySync([data.timestamp, Date.now()]);
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'cashTransactions');
  }
}

export async function deleteCashTransaction(id: string): Promise<void> {
  try {
    const docRef = doc(db, 'cashTransactions', id);
    await deleteDoc(docRef);
    triggerFinanceSummarySync([Date.now()]);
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

// --- 10. Per-Brand Shared Cost Allocation Settings & Bulk Legacy Brand Tagging ---
export const DEFAULT_ACCOUNTING_ALLOCATION: AccountingAllocationSettings = {
  defaultRule: { basis: 'revenue' },
  categoryRules: {},
  monthlySnapshots: {},
  updatedAt: 0,
  updatedBy: 'system',
};

const ALLOCATION_STORAGE_KEY = 'sat_accounting_allocation_settings';

export async function getAccountingAllocationSettings(): Promise<AccountingAllocationSettings> {
  if (!auth?.currentUser) {
    try {
      const local = localStorage.getItem(ALLOCATION_STORAGE_KEY);
      if (local) return { ...DEFAULT_ACCOUNTING_ALLOCATION, ...JSON.parse(local) };
    } catch {}
    return DEFAULT_ACCOUNTING_ALLOCATION;
  }
  try {
    const docRef = doc(db, 'settings', 'accountingAllocation');
    const docSnap = await getDoc(docRef);
    perfTrackRead('settings/accountingAllocation', 1);
    if (docSnap.exists()) {
      const merged = {
        ...DEFAULT_ACCOUNTING_ALLOCATION,
        ...(docSnap.data() as Partial<AccountingAllocationSettings>),
      };
      try { localStorage.setItem(ALLOCATION_STORAGE_KEY, JSON.stringify(merged)); } catch {}
      return merged;
    }
    try {
      const local = localStorage.getItem(ALLOCATION_STORAGE_KEY);
      if (local) return { ...DEFAULT_ACCOUNTING_ALLOCATION, ...JSON.parse(local) };
    } catch {}
    return DEFAULT_ACCOUNTING_ALLOCATION;
  } catch (error) {
    console.warn('Failed to fetch accountingAllocation settings:', error);
    try {
      const local = localStorage.getItem(ALLOCATION_STORAGE_KEY);
      if (local) return { ...DEFAULT_ACCOUNTING_ALLOCATION, ...JSON.parse(local) };
    } catch {}
    return DEFAULT_ACCOUNTING_ALLOCATION;
  }
}

export function subscribeToAccountingAllocationSettings(
  callback: (settings: AccountingAllocationSettings) => void
): Unsubscribe {
  if (!auth?.currentUser) return () => {};
  const docRef = doc(db, 'settings', 'accountingAllocation');
  const unsub = onSnapshot(
    docRef,
    (docSnap) => {
      if (docSnap.exists()) {
        const merged: AccountingAllocationSettings = {
          ...DEFAULT_ACCOUNTING_ALLOCATION,
          ...(docSnap.data() as Partial<AccountingAllocationSettings>),
        };
        try { localStorage.setItem(ALLOCATION_STORAGE_KEY, JSON.stringify(merged)); } catch {}
        callback(merged);
      } else {
        callback(DEFAULT_ACCOUNTING_ALLOCATION);
      }
    },
    (error) => {
      console.warn('Accounting allocation subscription warning:', error);
      callback(DEFAULT_ACCOUNTING_ALLOCATION);
    }
  );
  const releaseListener = perfTrackListener('settings/accountingAllocation');
  return () => {
    releaseListener();
    unsub();
  };
}

export async function saveAccountingAllocationSettings(
  settings: Partial<AccountingAllocationSettings>,
  user?: UserProfile | null
): Promise<AccountingAllocationSettings> {
  const payload: AccountingAllocationSettings = {
    ...DEFAULT_ACCOUNTING_ALLOCATION,
    ...settings,
    updatedAt: Date.now(),
    updatedBy: settings.updatedBy || user?.name || 'Super Admin',
  };
  try { localStorage.setItem(ALLOCATION_STORAGE_KEY, JSON.stringify(payload)); } catch {}
  try {
    const docRef = doc(db, 'settings', 'accountingAllocation');
    await setDoc(docRef, sanitizeData(payload), { merge: true });
    perfTrackWrite('settings/accountingAllocation', 1);
    if (user) {
      void logAuditAction(
        'UPDATE',
        'Accounting',
        'accountingAllocation',
        'Shared Cost Allocation Rules',
        `Updated default allocation basis (${payload.defaultRule.basis}); locked months: ${Object.values(payload.monthlySnapshots || {}).filter((s) => s.locked).map((s) => s.month).join(', ') || 'none'}`,
        user
      );
    }
    return payload;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'settings/accountingAllocation');
  }
}

export async function bulkAssignAccountingSubBrand(
  targets: Array<{ collection: AccountingBulkTagCollection; id: string }>,
  targetSubBrand: string,
  user: UserProfile | null
): Promise<{ updatedCount: number }> {
  const cleanTarget = (targetSubBrand || '').trim();
  if (!cleanTarget) {
    throw new Error('Target brand or parent/shared tag is required.');
  }
  if (!targets || targets.length === 0) {
    return { updatedCount: 0 };
  }

  const now = Date.now();
  const CHUNK_SIZE = 350;
  let updatedCount = 0;

  try {
    for (let i = 0; i < targets.length; i += CHUNK_SIZE) {
      const slice = targets.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const item of slice) {
        if (!item?.id || !item?.collection) continue;
        const docRef = doc(db, item.collection, item.id);
        if (item.collection === 'accountingPostings') {
          batch.update(docRef, {
            subBrand: cleanTarget,
            updatedAt: now,
            taggedBy: user?.id || user?.name || 'superadmin',
          });
        } else {
          batch.update(docRef, {
            subBrand: cleanTarget,
            subBrandId: cleanTarget,
            updatedAt: now,
          });
        }
        updatedCount += 1;
      }
      await batch.commit();
      perfTrackWrite('accounting/bulkTagSubBrand', slice.length);
    }

    const colSummary = targets.reduce<Record<string, number>>((acc, t) => {
      acc[t.collection] = (acc[t.collection] || 0) + 1;
      return acc;
    }, {});

    await logAuditAction(
      'UPDATE',
      'Accounting',
      `BULK_TAG_${cleanTarget}`,
      `Bulk Brand Tagging -> ${cleanTarget}`,
      `Tagged ${updatedCount} legacy accounting record(s) to "${cleanTarget}" (${Object.entries(colSummary)
        .map(([k, v]) => `${k}: ${v}`)
        .join(', ')})`,
      user
    );

    return { updatedCount };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'accounting/bulkTagSubBrand');
  }
}

// (Login history and session revocation helpers extracted to ./sessionProfile and re-exported above)

