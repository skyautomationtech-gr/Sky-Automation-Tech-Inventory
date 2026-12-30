import type { Product, Variant } from '../types';
import type {
  StockOperationTransactionInput,
  StockOperationTransactionResult,
} from '../firebase/db';
import {
  doesProductMatchQuery,
  formatVariantLabel,
  getActiveVariants,
  getProductAvailableStock,
  getVariantAvailableStock,
  resolveVariantCostPrice,
} from './productVariants';

export type StockOperationAction = 'in' | 'out' | 'adjust';
export type StockOutReason = 'Sale' | 'Damage' | 'Return' | 'Gift/Sample';

export const MAX_STOCK_OPERATION_QTY = 1_000_000;
export const MAX_RECENT_PRODUCTS = 5;
export const MAX_SESSION_HISTORY = 5;

export interface AdjustReasonPreset {
  id: string;
  label: string;
  defaultNote: string;
}

export const ADJUST_REASON_PRESETS: readonly AdjustReasonPreset[] = [
  {
    id: 'physical_audit',
    label: 'Physical audit',
    defaultNote: 'Physical audit — বাস্তব স্টক গণনার ভিত্তিতে সমন্বয়',
  },
  {
    id: 'damaged',
    label: 'Damaged',
    defaultNote: 'Damaged — ক্ষতিগ্রস্ত বা নষ্ট পণ্য বাদ দেওয়া হয়েছে',
  },
  {
    id: 'lost',
    label: 'Lost',
    defaultNote: 'Lost — গুদাম গণনায় ঘাটতি পাওয়া গেছে',
  },
  {
    id: 'found',
    label: 'Found',
    defaultNote: 'Found — অতিরিক্ত বা খুঁজে পাওয়া পণ্য যোগ হয়েছে',
  },
  {
    id: 'return',
    label: 'Return',
    defaultNote: 'Return — ফেরত আসা পণ্যের স্টক সমন্বয়',
  },
  {
    id: 'data_correction',
    label: 'Data correction',
    defaultNote: 'Data correction — সিস্টেম এন্ট্রি ভুল সংশোধন',
  },
] as const;

export interface LiveStockDeltaSummary {
  hasValue: boolean;
  beforeStock: number;
  afterStock: number;
  delta: number;
  tone: 'increase' | 'decrease' | 'unchanged' | 'neutral';
  labelBn: string;
  signedLabel: string;
}

export interface SessionStockHistoryItem {
  id: string;
  action: StockOperationAction;
  productId: string;
  productName: string;
  variantId: string;
  variantLabel: string;
  beforeQty: number;
  afterQty: number;
  qtyChange: number;
  note: string;
  timestamp: number;
}

export function normalizeStockAction(act?: string): StockOperationAction {
  if (act === 'in' || act === 'out' || act === 'adjust') return act;
  return 'in';
}

export function getProductTotalRawStock(product: Product): number {
  const active = getActiveVariants(product);
  if (active.length === 0) {
    return Math.max(0, Number(product.totalStock) || 0);
  }
  return active.reduce((sum, v) => sum + Math.max(0, Number(v.stock) || 0), 0);
}

/**
 * Searches visible products by name, SKU, brand, category, product barcode,
 * or variant SKU/barcode/color/model using strictly in-memory loaded products.
 */
export function filterStockProductsByQuery(
  products: ReadonlyArray<Product>,
  query: string
): Product[] {
  const q = String(query || '').trim();
  if (!q) return [...products];
  return products.filter((p) => doesProductMatchQuery(p, q));
}

/**
 * Resolves exact barcode or SKU match first (for keyboard-wedge barcode scanners pressing Enter),
 * checking variant barcodeValue/variantSku first, then product barcodeValue/sku,
 * and finally single matching search result fallback.
 */
export function findProductAndVariantForEnterKey(
  products: ReadonlyArray<Product>,
  rawQuery: string
): { product: Product; variantId?: string } | null {
  const clean = String(rawQuery || '').trim().toUpperCase();
  if (!clean) return null;

  // 1. Exact variant barcodeValue match
  for (const product of products) {
    for (const v of getActiveVariants(product)) {
      if (String(v.barcodeValue || '').trim().toUpperCase() === clean) {
        return { product, variantId: v.id };
      }
    }
  }

  // 2. Exact variantSku match
  for (const product of products) {
    for (const v of getActiveVariants(product)) {
      if (String(v.variantSku || '').trim().toUpperCase() === clean) {
        return { product, variantId: v.id };
      }
    }
  }

  // 3. Exact product barcodeValue or SKU match
  for (const product of products) {
    if (String(product.barcodeValue || '').trim().toUpperCase() === clean) {
      const firstActive = getActiveVariants(product)[0];
      return { product, variantId: firstActive?.id };
    }
    if (String(product.sku || '').trim().toUpperCase() === clean) {
      const firstActive = getActiveVariants(product)[0];
      return { product, variantId: firstActive?.id };
    }
  }

  // 4. Single filtered search result fallback
  const filtered = filterStockProductsByQuery(products, rawQuery);
  if (filtered.length === 1) {
    const product = filtered[0];
    const firstActive = getActiveVariants(product)[0];
    return { product, variantId: firstActive?.id };
  }

  return null;
}

export function pushRecentProductId(
  prevIds: ReadonlyArray<string>,
  productId: string,
  limit: number = MAX_RECENT_PRODUCTS
): string[] {
  const clean = String(productId || '').trim();
  if (!clean) return [...prevIds];
  return [clean, ...prevIds.filter((id) => id !== clean)].slice(0, Math.max(1, limit));
}

export function pushSessionHistoryItem(
  prev: ReadonlyArray<SessionStockHistoryItem>,
  item: SessionStockHistoryItem,
  limit: number = MAX_SESSION_HISTORY
): SessionStockHistoryItem[] {
  return [item, ...prev.filter((x) => x.id !== item.id)].slice(0, Math.max(1, limit));
}

export function applyAdjustReasonPreset(
  preset: AdjustReasonPreset,
  _currentNote?: string
): string {
  return preset.defaultNote;
}

/**
 * Computes live stock delta summary for UI feedback across all 3 operation modes.
 */
export function computeLiveStockDeltaSummary(params: {
  action: StockOperationAction;
  currentStock: number;
  inputValue: number | '';
}): LiveStockDeltaSummary {
  const before = Number(params.currentStock) || 0;
  if (params.inputValue === '' || typeof params.inputValue !== 'number' || !Number.isFinite(params.inputValue)) {
    return {
      hasValue: false,
      beforeStock: before,
      afterStock: before,
      delta: 0,
      tone: 'neutral',
      labelBn: '',
      signedLabel: '0',
    };
  }

  let after = before;
  if (params.action === 'in') {
    after = before + params.inputValue;
  } else if (params.action === 'out') {
    after = before - params.inputValue;
  } else {
    after = params.inputValue;
  }

  const delta = after - before;
  if (delta > 0) {
    return {
      hasValue: true,
      beforeStock: before,
      afterStock: after,
      delta,
      tone: 'increase',
      labelBn: `+${delta.toLocaleString()} (বাড়বে)`,
      signedLabel: `+${delta}`,
    };
  }
  if (delta < 0) {
    const abs = Math.abs(delta);
    return {
      hasValue: true,
      beforeStock: before,
      afterStock: after,
      delta,
      tone: 'decrease',
      labelBn: `−${abs.toLocaleString()} (কমবে)`,
      signedLabel: `−${abs}`,
    };
  }
  return {
    hasValue: true,
    beforeStock: before,
    afterStock: after,
    delta: 0,
    tone: 'unchanged',
    labelBn: 'কোনো পরিবর্তন নেই',
    signedLabel: '0',
  };
}

/**
 * Exact validation mirroring existing StockOperations.tsx + executeStockOperationTransaction rules:
 * - 'in' / 'out': positive integer 1..1,000,000
 * - 'out': also blocks quantity > available stock (stock - reservedQty)
 * - 'adjust': non-negative integer 0..1,000,000, blocks physicalCount < reservedQty, requires audit note
 * - 'in' with canViewCost: costPrice must not be negative
 */
export function validateStockOperationForm(params: {
  action: StockOperationAction;
  product?: Product | null;
  variant?: Variant | null;
  qty: number | '';
  physicalCount: number | '';
  costPrice: number | '';
  canViewCost: boolean;
  adjustNote: string;
}): {
  valid: boolean;
  submittedQty?: number;
  parsedCost?: number;
  error?: string;
} {
  if (!params.product || !params.variant) {
    return {
      valid: false,
      error: 'অনুগ্রহ করে একটি পণ্য এবং নির্দিষ্ট ভ্যারিয়েন্ট নির্বাচন করুন।',
    };
  }

  const currentStock = Number(params.variant.stock) || 0;
  const reserved = Math.max(0, Number(params.variant.reservedQty) || 0);
  const availStock = Math.max(0, currentStock - reserved);

  let submittedQty = 0;

  if (params.action === 'in' || params.action === 'out') {
    const q = params.qty;
    if (q === '' || typeof q !== 'number' || !Number.isFinite(q) || !Number.isInteger(q) || q <= 0) {
      return {
        valid: false,
        error: 'পরিমাণ অবশ্যই ০-এর বেশি পূর্ণসংখ্যা (integer) হতে হবে।',
      };
    }
    if (q > MAX_STOCK_OPERATION_QTY) {
      return {
        valid: false,
        error: `একবারে সর্বোচ্চ ${MAX_STOCK_OPERATION_QTY.toLocaleString()} পিস পর্যন্ত স্টক অপারেশন করা যাবে।`,
      };
    }
    if (params.action === 'out' && (q > availStock || currentStock - q < 0)) {
      return {
        valid: false,
        error:
          reserved > 0
            ? `বিক্রয়যোগ্য স্টক মাত্র ${availStock} পিস (মোট ${currentStock} পিসের মধ্যে ${reserved} পিস প্রি-অর্ডারের জন্য রিজার্ভড) — এর বেশি কমানো যাবে না।`
            : `বর্তমান লাইভ স্টক মাত্র ${currentStock} পিস — এর বেশি Stock Out করা যাবে না।`,
      };
    }
    submittedQty = q;
  } else {
    const pc = params.physicalCount;
    if (
      pc === '' ||
      typeof pc !== 'number' ||
      !Number.isFinite(pc) ||
      !Number.isInteger(pc) ||
      pc < 0
    ) {
      return {
        valid: false,
        error: 'প্রকৃত স্টক সংখ্যা (Physical Count) অবশ্যই শূন্য বা ধনাত্মক পূর্ণসংখ্যা হতে হবে।',
      };
    }
    if (pc > MAX_STOCK_OPERATION_QTY) {
      return {
        valid: false,
        error: `সর্বোচ্চ ${MAX_STOCK_OPERATION_QTY.toLocaleString()} পিস পর্যন্ত স্টক সমন্বয় করা যাবে।`,
      };
    }
    if (pc < reserved) {
      return {
        valid: false,
        error: `নতুন স্টক রিজার্ভড সংখ্যা (${reserved} পিস)-এর নিচে নামতে পারবে না।`,
      };
    }
    if (!String(params.adjustNote || '').trim()) {
      return {
        valid: false,
        error: 'অনুগ্রহ করে কারণ বা অডিট নোট লিখুন।',
      };
    }
    submittedQty = pc;
  }

  const parsedCost =
    params.costPrice !== '' &&
    !Number.isNaN(Number(params.costPrice)) &&
    Number.isFinite(Number(params.costPrice))
      ? Number(params.costPrice)
      : undefined;

  if (params.action === 'in' && params.canViewCost && parsedCost !== undefined && parsedCost < 0) {
    return {
      valid: false,
      error: 'ক্রয়মূল্য ঋণাত্মক হতে পারে না।',
    };
  }

  return {
    valid: true,
    submittedQty,
    parsedCost,
  };
}

/**
 * Exact payload builder matching the existing StockOperations.tsx -> executeStockOperationTransaction call.
 */
export function buildStockOperationTransactionInput(params: {
  productId: string;
  variantId: string;
  action: StockOperationAction;
  submittedQty: number;
  userId: string;
  userName: string;
  outReason: StockOutReason;
  adjustNote: string;
  refNo: string;
  supplierName: string;
  parsedCost?: number;
  canViewCost: boolean;
}): StockOperationTransactionInput {
  return {
    productId: params.productId,
    variantId: params.variantId,
    action: params.action,
    quantity: params.submittedQty,
    userId: params.userId || '',
    userName: params.userName || 'Operator',
    outReason: params.outReason,
    adjustNote: params.adjustNote,
    refNo: params.refNo || '',
    supplierName: params.action === 'in' ? params.supplierName || '' : '',
    costPrice: params.parsedCost,
    updateCostPrice:
      params.action === 'in' &&
      params.canViewCost &&
      params.parsedCost !== undefined &&
      params.parsedCost >= 0,
  };
}

export function formatStockTransactionErrorBn(err: unknown): string {
  const obj = err && typeof err === 'object' ? (err as { code?: unknown; message?: unknown }) : null;
  const code = obj && typeof obj.code === 'string' ? obj.code : '';
  const msg =
    err instanceof Error
      ? err.message
      : obj && typeof obj.message === 'string'
        ? obj.message
        : typeof err === 'string'
          ? err
          : '';
  const combined = `${code} ${msg}`.trim();
  if (!combined) return 'স্টক অপারেশন সম্পন্ন করা যায়নি।';
  if (/permission|insufficient/i.test(combined)) {
    return 'আপনার এই স্টক অপারেশন করার অনুমতি নেই।';
  }
  if (/network|offline|unavailable/i.test(combined)) {
    return 'নেটওয়ার্ক সংযোগের সমস্যার কারণে স্টক আপডেট করা যায়নি। আবার চেষ্টা করুন।';
  }
  return msg || 'স্টক অপারেশন সম্পন্ন করা যায়নি।';
}

export function formatSuccessSummaryBanner(params: {
  productName: string;
  variantLabel?: string;
  beforeQty: number;
  afterQty: number;
  qtyChange: number;
}): string {
  const changeStr =
    params.qtyChange > 0
      ? `+${params.qtyChange}`
      : params.qtyChange < 0
        ? `−${Math.abs(params.qtyChange)}`
        : '0';
  const vSuffix = params.variantLabel && params.variantLabel !== 'Default - Standard' ? ` (${params.variantLabel})` : '';
  return `${params.productName}${vSuffix}: ${params.beforeQty} → ${params.afterQty} (${changeStr}) — লগে সংরক্ষিত`;
}

export function createSessionHistoryEntryFromResult(params: {
  action: StockOperationAction;
  product: Product;
  variant: Variant;
  result: StockOperationTransactionResult;
  note: string;
  timestamp?: number;
}): SessionStockHistoryItem {
  const now = params.timestamp ?? Date.now();
  return {
    id: params.result.stockLog?.id || `local_${now}_${Math.random().toString(36).slice(2, 7)}`,
    action: params.action,
    productId: params.product.id,
    productName: params.product.name,
    variantId: params.variant.id,
    variantLabel: formatVariantLabel(params.variant),
    beforeQty: params.result.beforeQty,
    afterQty: params.result.afterQty,
    qtyChange: params.result.qtyChange,
    note: params.note,
    timestamp: now,
  };
}

export {
  formatVariantLabel,
  getProductAvailableStock,
  getVariantAvailableStock,
  resolveVariantCostPrice,
};
