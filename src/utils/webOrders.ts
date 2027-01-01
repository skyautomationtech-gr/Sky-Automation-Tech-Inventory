import { roundMoney2 } from '../finance/format';
import { getDhakaIsoDate, getDhakaParts } from './dhakaDate';
import { resolveVariantSellingPrice } from './productVariants';
import { isLegacySatCode, normalizeSubBrandCode } from './subBrands';
import type {
  OrderItem,
  OrderPaymentHistory,
  PaymentMethod,
  PaymentStatus,
  Product,
  Variant,
} from '../types';
import type { WebOrder, WebOrderItem, WebOrderStatus } from '../types/webStore';

export const WEB_ORDERS_COLLECTION = 'web_orders';
export const WEB_ORDERS_PAGE_LIMIT = 50;
export const WEB_ORDERS_CACHE_TTL_MS = 30_000; // 30 seconds
export const WEB_ORDERS_AUTO_REFRESH_MS = 90_000; // 90 seconds (visible tab only)

export type WebOrderPaymentVerificationStatus = 'pending' | 'verified' | 'rejected';

/**
 * Allowed status transitions for `web_orders`:
 * - `new -> confirmed` (ONLY via confirmWebOrder)
 * - `new -> cancelled | rejected` (mandatory adminNote)
 * - `confirmed -> processing | cancelled` (cancel requires adminNote & restores stock + cancels linked order)
 * - `processing -> shipped`
 * - `shipped -> delivered`
 */
export const ALLOWED_WEB_ORDER_TRANSITIONS: Record<WebOrderStatus, readonly WebOrderStatus[]> = {
  new: ['confirmed', 'cancelled', 'rejected'],
  confirmed: ['processing', 'cancelled'],
  processing: ['shipped'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
  rejected: [],
};

export const WEB_ORDER_STATUS_LABELS_BN: Record<WebOrderStatus, string> = {
  new: 'নতুন',
  confirmed: 'নিশ্চিত',
  processing: 'প্রক্রিয়াধীন',
  shipped: 'শিপড',
  delivered: 'ডেলিভারড',
  cancelled: 'বাতিল',
  rejected: 'প্রত্যাখ্যাত',
};

export const WEB_PAYMENT_STATUS_LABELS_BN: Record<WebOrderPaymentVerificationStatus, string> = {
  pending: 'যাচাই বাকি',
  verified: 'যাচাই হয়েছে',
  rejected: 'ভুয়া / অমিল',
};

export class WebOrderStockValidationError extends Error {
  readonly issues: WebOrderItemStockIssue[];
  constructor(message: string, issues: WebOrderItemStockIssue[]) {
    super(message);
    this.name = 'WebOrderStockValidationError';
    this.issues = issues;
  }
}

export class WebOrderUnverifiedPaymentError extends Error {
  constructor(message = 'এই MFS অর্ডারের পেমেন্ট এখনও যাচাই করা হয়নি। তবুও নিশ্চিত করতে চান?') {
    super(message);
    this.name = 'WebOrderUnverifiedPaymentError';
  }
}

export class WebOrderTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebOrderTransitionError';
  }
}

export interface WebOrderItemStockIssue {
  index: number;
  productId: string;
  variantId: string;
  name: string;
  variantName: string;
  requestedQty: number;
  availableStock: number;
  shortage: number;
  reason: string;
}

export interface WebOrderResolvedItem {
  webItem: WebOrderItem;
  orderItem: OrderItem;
  product: Product;
  variant: Variant;
  isVariantlessDirectStock?: boolean;
  availableBefore: number;
  liveUnitPrice: number;
  priceDiffers: boolean;
}

export interface WebOrderItemsValidationResult {
  valid: boolean;
  issues: WebOrderItemStockIssue[];
  resolvedItems: WebOrderResolvedItem[];
}

export interface WebOrdersSummary {
  newCount: number;
  confirmedCount: number;
  processingCount: number;
  shippedCount: number;
  deliveredCount: number;
  cancelledCount: number; // includes cancelled + rejected
  todaySales: number;
}

const BN_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];

export function toBnDigits(value: string | number): string {
  return String(value).replace(/\d/g, (d) => BN_DIGITS[Number(d)] ?? d);
}

export function formatBdtBn(amount: number): string {
  const rounded = roundMoney2(Number(amount) || 0);
  return `৳${rounded.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

export function parseWebOrderTimestamp(value: any): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value.toMillis === 'function') {
    const ms = value.toMillis();
    if (Number.isFinite(ms)) return ms;
  }
  if (value && typeof value.seconds === 'number') {
    return value.seconds * 1000 + Math.floor((Number(value.nanoseconds) || 0) / 1e6);
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export function formatDhakaDateTimeCompact(ts: number): string {
  if (!ts) return '—';
  const p = getDhakaParts(ts);
  const h12 = p.hour % 12 || 12;
  const ampm = p.hour >= 12 ? 'PM' : 'AM';
  const min = String(p.minute).padStart(2, '0');
  return `${p.isoDate} · ${h12}:${min} ${ampm}`;
}

export function formatRelativeTimeBn(ts: number, now = Date.now()): string {
  if (!ts) return '—';
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 60) return 'এইমাত্র';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${toBnDigits(diffMin)} মিনিট আগে`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${toBnDigits(diffHr)} ঘণ্টা আগে`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${toBnDigits(diffDay)} দিন আগে`;
  return formatDhakaDateTimeCompact(ts);
}

export function normalizeWebOrderDoc(id: string, data: Record<string, any>): WebOrder {
  const rawPaymentStatus = String(data.paymentStatus || '').trim().toLowerCase();
  const paymentStatus: WebOrderPaymentVerificationStatus | undefined =
    rawPaymentStatus === 'verified' || rawPaymentStatus === 'rejected' || rawPaymentStatus === 'pending'
      ? rawPaymentStatus
      : undefined;

  return {
    id,
    orderNo: String(data.orderNo || id),
    status: (data.status || 'new') as WebOrderStatus,
    createdAt: parseWebOrderTimestamp(data.createdAt),
    subBrand: (normalizeSubBrandCode(data.subBrand || 'GZ') || 'GZ') as WebOrder['subBrand'],
    customer: {
      name: String(data.customer?.name || ''),
      phone: String(data.customer?.phone || ''),
      address: String(data.customer?.address || ''),
      district: String(data.customer?.district || ''),
      ...(data.customer?.area ? { area: String(data.customer.area) } : {}),
      ...(data.customer?.note ? { note: String(data.customer.note) } : {}),
    },
    items: Array.isArray(data.items)
      ? data.items.map((it: any) => ({
          productId: String(it?.productId || ''),
          variantId: String(it?.variantId || ''),
          name: String(it?.name || ''),
          variantName: String(it?.variantName || ''),
          qty: Number(it?.qty) || 0,
          unitPrice: roundMoney2(Number(it?.unitPrice) || 0),
        }))
      : [],
    subtotal: roundMoney2(Number(data.subtotal) || 0),
    deliveryCharge: roundMoney2(Number(data.deliveryCharge) || 0),
    discount: roundMoney2(Number(data.discount) || 0),
    total: roundMoney2(Number(data.total) || 0),
    payment: {
      method: String(data.payment?.method || 'cod'),
      status: 'pending',
      ...(data.payment?.senderNumber ? { senderNumber: String(data.payment.senderNumber) } : {}),
      ...(data.payment?.trxId ? { trxId: String(data.payment.trxId) } : {}),
      amountClaimed: roundMoney2(Number(data.payment?.amountClaimed) || 0),
    },
    source: 'web',
    clientHash: String(data.clientHash || ''),
    ...(paymentStatus ? { paymentStatus } : {}),
    ...(typeof data.adminNote === 'string' ? { adminNote: data.adminNote } : {}),
    ...(data.confirmedAt ? { confirmedAt: parseWebOrderTimestamp(data.confirmedAt) } : {}),
    ...(typeof data.confirmedBy === 'string' ? { confirmedBy: data.confirmedBy } : {}),
    ...(typeof data.linkedOrderId === 'string' ? { linkedOrderId: data.linkedOrderId } : {}),
    ...(data.updatedAt ? { updatedAt: parseWebOrderTimestamp(data.updatedAt) } : {}),
    ...(typeof data.updatedBy === 'string' ? { updatedBy: data.updatedBy } : {}),
  };
}

export function isCodPaymentMethod(rawMethod: string | undefined | null): boolean {
  const m = String(rawMethod || '').trim().toLowerCase();
  return !m || m === 'cod' || m === 'cash' || m === 'cash_on_delivery';
}

export function getEffectiveWebPaymentStatus(order: Pick<WebOrder, 'payment' | 'paymentStatus'>): WebOrderPaymentVerificationStatus {
  const s = String(order.paymentStatus || '').trim().toLowerCase();
  if (s === 'verified' || s === 'rejected' || s === 'pending') return s;
  return 'pending';
}

export function formatPaymentMethodLabel(rawMethod: string): string {
  const m = String(rawMethod || '').trim().toLowerCase();
  if (m === 'cod' || m === 'cash' || m === 'cash_on_delivery') return 'COD';
  if (m === 'bkash') return 'bKash';
  if (m === 'nagad') return 'Nagad';
  if (m === 'rocket') return 'Rocket';
  if (m === 'upay') return 'Upay';
  if (m === 'bank') return 'Bank';
  if (m === 'bangla_qr' || m === 'qr') return 'Bangla QR';
  return rawMethod || 'অন্যান্য';
}

export function mapWebPaymentMethodToOrderPaymentMethod(rawMethod: string): PaymentMethod {
  const m = String(rawMethod || '').trim().toLowerCase();
  if (isCodPaymentMethod(m)) return 'Cash';
  if (m.includes('bkash')) return 'bKash';
  if (m.includes('nagad')) return 'Nagad';
  return 'Bank Transfer';
}

export function normalizeTrxId(raw?: string | null): string {
  return String(raw || '').trim().replace(/\s+/g, '').toUpperCase();
}

/**
 * Returns map of normalized TrxID -> order IDs for any TrxID appearing in 2+ loaded orders.
 */
export function detectDuplicateTrxIds(orders: ReadonlyArray<WebOrder>): Map<string, string[]> {
  const byTrx = new Map<string, string[]>();
  for (const order of orders) {
    if (isCodPaymentMethod(order.payment?.method)) continue;
    const norm = normalizeTrxId(order.payment?.trxId);
    if (!norm) continue;
    const list = byTrx.get(norm) || [];
    list.push(order.id);
    byTrx.set(norm, list);
  }
  const duplicates = new Map<string, string[]>();
  byTrx.forEach((ids, trx) => {
    if (ids.length >= 2) {
      duplicates.set(trx, ids);
    }
  });
  return duplicates;
}

export function isAmountClaimedMismatch(order: Pick<WebOrder, 'payment' | 'total'>): boolean {
  if (isCodPaymentMethod(order.payment?.method)) return false;
  const claimed = roundMoney2(Number(order.payment?.amountClaimed) || 0);
  const total = roundMoney2(Number(order.total) || 0);
  return Math.abs(claimed - total) > 0.01;
}

export interface ResolvedWebOrderPayment {
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  amountPaid: number;
  amountDue: number;
  paymentHistory: OrderPaymentHistory[];
  isVerifiedMfsPrepaid: boolean;
  verifiedTrxId: string;
}

/**
 * Resolves initial payment fields (`paymentMethod`, `paymentStatus`, `amountPaid`, `amountDue`, `paymentHistory`)
 * for an internal `Order` & `Invoice` created when confirming a website order:
 * - COD: always `Cash`, `Due`, `amountPaid: 0`, `amountDue: totalAmount`, `paymentHistory: []`
 * - Non-COD with `paymentStatus === 'verified'`: credits `min(totalAmount, amountClaimed)` into
 *   `amountPaid`, computes remaining `amountDue`, sets `Paid`/`Partial`, and records 1 verified entry.
 * - Non-COD with `pending` / `rejected`: `Due`, `amountPaid: 0`, `paymentHistory: []`.
 */
export function resolveWebOrderInitialPayment(params: {
  webOrder: Pick<WebOrder, 'payment' | 'paymentStatus'>;
  totalAmount: number;
  actorName: string;
  now?: number;
}): ResolvedWebOrderPayment {
  const safeTotal = roundMoney2(Math.max(0, Number(params.totalAmount) || 0));
  const methodRaw = params.webOrder?.payment?.method || 'cod';
  const paymentMethod = mapWebPaymentMethodToOrderPaymentMethod(methodRaw);
  const now = Number.isFinite(params.now) ? Number(params.now) : Date.now();

  if (isCodPaymentMethod(methodRaw)) {
    return {
      paymentMethod: 'Cash',
      paymentStatus: 'Due',
      amountPaid: 0,
      amountDue: safeTotal,
      paymentHistory: [],
      isVerifiedMfsPrepaid: false,
      verifiedTrxId: '',
    };
  }

  const effectiveStatus = getEffectiveWebPaymentStatus(params.webOrder);
  if (effectiveStatus === 'verified') {
    const claimed = roundMoney2(Math.max(0, Number(params.webOrder?.payment?.amountClaimed) || 0));
    const amountPaid = roundMoney2(Math.min(safeTotal, claimed));
    const amountDue = roundMoney2(Math.max(0, roundMoney2(safeTotal - amountPaid)));
    const verifiedTrxId = String(params.webOrder?.payment?.trxId || '').trim();
    const paymentStatus: PaymentStatus =
      amountPaid <= 0 ? 'Due' : amountDue <= 0 ? 'Paid' : 'Partial';
    const paymentHistory: OrderPaymentHistory[] =
      amountPaid > 0
        ? [
            {
              id: 'web_verified',
              amount: amountPaid,
              method: paymentMethod,
              ...(verifiedTrxId ? { referenceNo: verifiedTrxId } : {}),
              date: now,
              recordedBy: params.actorName || 'Admin',
            },
          ]
        : [];
    return {
      paymentMethod,
      paymentStatus,
      amountPaid,
      amountDue,
      paymentHistory,
      isVerifiedMfsPrepaid: amountPaid > 0,
      verifiedTrxId,
    };
  }

  return {
    paymentMethod,
    paymentStatus: 'Due',
    amountPaid: 0,
    amountDue: safeTotal,
    paymentHistory: [],
    isVerifiedMfsPrepaid: false,
    verifiedTrxId: '',
  };
}

export function validatePaymentVerificationAllowed(
  order: Pick<WebOrder, 'payment'> & Partial<Pick<WebOrder, 'status'>>,
  nextStatus: string
): WebOrderPaymentVerificationStatus {
  if (order.status && order.status !== 'new') {
    throw new WebOrderTransitionError(
      `অর্ডার "${WEB_ORDER_STATUS_LABELS_BN[order.status]}" অবস্থায় থাকায় এখান থেকে পেমেন্ট যাচাই পরিবর্তন করা যাবে না। মূল অর্ডার বা Due Payments থেকে পেমেন্ট রেকর্ড করুন।`
    );
  }
  if (isCodPaymentMethod(order.payment?.method)) {
    throw new WebOrderTransitionError('COD অর্ডারে পেমেন্ট যাচাই প্রযোজ্য নয়।');
  }
  if (nextStatus !== 'verified' && nextStatus !== 'rejected' && nextStatus !== 'pending') {
    throw new WebOrderTransitionError('অবৈধ পেমেন্ট স্ট্যাটাস।');
  }
  return nextStatus;
}

export function validateWebOrderStatusTransition(params: {
  currentStatus: WebOrderStatus;
  nextStatus: WebOrderStatus;
  adminNote?: string;
  viaConfirmFunction?: boolean;
}): void {
  const { currentStatus, nextStatus, adminNote, viaConfirmFunction = false } = params;

  if (currentStatus === nextStatus) {
    throw new WebOrderTransitionError(
      `অর্ডারটি আগে থেকেই "${WEB_ORDER_STATUS_LABELS_BN[currentStatus]}" অবস্থায় আছে।`
    );
  }

  if (nextStatus === 'confirmed' && !viaConfirmFunction) {
    throw new WebOrderTransitionError(
      'অর্ডার নিশ্চিত করতে "অর্ডার নিশ্চিত করুন" বোতাম ব্যবহার করুন।'
    );
  }

  const allowed = ALLOWED_WEB_ORDER_TRANSITIONS[currentStatus] || [];
  if (!allowed.includes(nextStatus)) {
    throw new WebOrderTransitionError(
      `"${WEB_ORDER_STATUS_LABELS_BN[currentStatus]}" অবস্থা থেকে "${WEB_ORDER_STATUS_LABELS_BN[nextStatus]}" অবস্থায় নেওয়া যাবে না।`
    );
  }

  if (nextStatus === 'cancelled' || nextStatus === 'rejected') {
    if (!String(adminNote || '').trim()) {
      throw new WebOrderTransitionError(
        nextStatus === 'rejected'
          ? 'প্রত্যাখ্যান করার কারণ লেখা বাধ্যতামূলক।'
          : 'বাতিল করার কারণ লেখা বাধ্যতামূলক।'
      );
    }
  }
}

export interface ResolvedWebOrderVariant {
  variant: Variant;
  isVariantlessDirectStock: boolean;
}

/**
 * Resolves a product variant for a website order item, including variantless products
 * where stock is stored directly on the product document (`variants: []` / undefined,
 * or normalized to a single default `v-1` variant).
 */
export function resolveWebOrderTargetVariant(
  product: Product,
  rawVariantId?: string | null
): ResolvedWebOrderVariant | null {
  const reqVarId = String(rawVariantId || '').trim();
  const list = Array.isArray(product.variants) ? product.variants.filter(Boolean) : [];

  if (list.length > 0) {
    const exact = reqVarId ? list.find((v) => v.id === reqVarId) : undefined;
    if (exact) {
      return { variant: exact, isVariantlessDirectStock: false };
    }
    if (list.length === 1) {
      const sole = list[0];
      const lowerReq = reqVarId.toLowerCase();
      const isDefaultSynthetic =
        sole.id === 'v-1' &&
        String(sole.color || '').toLowerCase() === 'default' &&
        String(sole.model || '').toLowerCase() === 'standard';
      if (
        isDefaultSynthetic &&
        (!reqVarId ||
          lowerReq === 'default' ||
          lowerReq === 'standard' ||
          reqVarId === product.id)
      ) {
        return { variant: sole, isVariantlessDirectStock: false };
      }
    }
    return null;
  }

  // Variantless product: fallback to direct product-level `stock` / `totalStock`
  const lowerReq = reqVarId.toLowerCase();
  if (
    reqVarId &&
    reqVarId !== 'v-1' &&
    lowerReq !== 'default' &&
    lowerReq !== 'standard' &&
    reqVarId !== product.id
  ) {
    return null;
  }

  const rawStock = Number((product as any).stock ?? product.totalStock ?? 0);
  const rawReserved = Math.max(0, Number(product.reservedQty) || 0);
  const syntheticVariant: Variant = {
    id: reqVarId || 'v-1',
    color: 'Default',
    model: 'Standard',
    stock: Number.isFinite(rawStock) ? Math.max(0, rawStock) : 0,
    reservedQty: Number.isFinite(rawReserved) ? rawReserved : 0,
    ...(typeof product.sellingPrice === 'number' && Number.isFinite(product.sellingPrice)
      ? { sellingPrice: product.sellingPrice }
      : {}),
    ...(typeof product.costPrice === 'number' && Number.isFinite(product.costPrice)
      ? { costPrice: product.costPrice }
      : {}),
  };
  return { variant: syntheticVariant, isVariantlessDirectStock: true };
}

export function validateWebOrderItemsStock(
  items: ReadonlyArray<WebOrderItem>,
  productsById: Map<string, Product | null>
): WebOrderItemsValidationResult {
  const issues: WebOrderItemStockIssue[] = [];
  const resolvedItems: WebOrderResolvedItem[] = [];
  // Track cumulative requested qty per product+variant when same variant appears in multiple lines
  const cumulativeByKey = new Map<string, number>();

  items.forEach((item, index) => {
    const qty = Number(item.qty) || 0;
    if (!item.productId || !Number.isInteger(qty) || qty <= 0) {
      issues.push({
        index,
        productId: item.productId,
        variantId: item.variantId,
        name: item.name || 'অজানা পণ্য',
        variantName: item.variantName || '',
        requestedQty: qty,
        availableStock: 0,
        shortage: Math.max(0, qty),
        reason: `${item.name || 'পণ্য'}: অবৈধ পরিমাণ বা পণ্য আইডি।`,
      });
      return;
    }

    const product = productsById.get(item.productId) || null;
    if (!product) {
      issues.push({
        index,
        productId: item.productId,
        variantId: item.variantId,
        name: item.name,
        variantName: item.variantName,
        requestedQty: qty,
        availableStock: 0,
        shortage: qty,
        reason: `${item.name}: পণ্যটি ডাটাবেসে পাওয়া যায়নি।`,
      });
      return;
    }

    if (product.archived) {
      issues.push({
        index,
        productId: item.productId,
        variantId: item.variantId,
        name: product.name || item.name,
        variantName: item.variantName,
        requestedQty: qty,
        availableStock: 0,
        shortage: qty,
        reason: `${product.name || item.name}: পণ্যটি আর্কাইভ করা হয়েছে।`,
      });
      return;
    }

    const resolvedTarget = resolveWebOrderTargetVariant(product, item.variantId);
    const variant = resolvedTarget?.variant;

    if (!variant || variant.inactive) {
      issues.push({
        index,
        productId: item.productId,
        variantId: item.variantId,
        name: product.name || item.name,
        variantName: item.variantName,
        requestedQty: qty,
        availableStock: 0,
        shortage: qty,
        reason: `${product.name || item.name} (${item.variantName || item.variantId || 'Default'}): ভ্যারিয়েন্টটি পাওয়া যায়নি বা নিষ্ক্রিয়।`,
      });
      return;
    }

    const liveStock = Number(variant.stock) || 0;
    const reservedQty = Number(variant.reservedQty) || 0;
    const rawAvailable = Math.max(0, liveStock - reservedQty);

    const key = `${item.productId}::${variant.id}`;
    const alreadyRequested = cumulativeByKey.get(key) || 0;
    const availableForThisLine = Math.max(0, rawAvailable - alreadyRequested);
    cumulativeByKey.set(key, alreadyRequested + qty);

    if (qty > availableForThisLine) {
      const shortage = qty - availableForThisLine;
      const vLabel = item.variantName || [variant.color, variant.model].filter(Boolean).join(' / ') || variant.id;
      issues.push({
        index,
        productId: item.productId,
        variantId: variant.id,
        name: product.name || item.name,
        variantName: vLabel,
        requestedQty: qty,
        availableStock: availableForThisLine,
        shortage,
        reason: `${product.name || item.name} (${vLabel}): স্টক কম — প্রয়োজন ${qty}, উপলব্ধ ${availableForThisLine} (ঘাটতি ${shortage}${reservedQty > 0 ? `, সংরক্ষিত ${reservedQty}` : ''})।`,
      });
      return;
    }

    const liveUnitPrice = roundMoney2(resolveVariantSellingPrice(product, variant));
    const orderUnitPrice = roundMoney2(Number(item.unitPrice) || 0);
    const variantLabel =
      item.variantName ||
      [variant.color, variant.model && variant.model.toLowerCase() !== 'standard' ? variant.model : '']
        .filter(Boolean)
        .join(' / ') ||
      variant.color ||
      'Standard';

    const orderItem: OrderItem = {
      productId: product.id,
      variantId: variant.id,
      productName: product.name || item.name,
      variantLabel,
      ...(variant.variantSku ? { variantSku: variant.variantSku } : {}),
      qty,
      unitPrice: orderUnitPrice,
      ...(typeof variant.costPrice === 'number' && Number.isFinite(variant.costPrice)
        ? { costPrice: variant.costPrice }
        : typeof product.costPrice === 'number' && Number.isFinite(product.costPrice)
          ? { costPrice: product.costPrice }
          : {}),
    };

    resolvedItems.push({
      webItem: item,
      orderItem,
      product,
      variant,
      isVariantlessDirectStock: Boolean(resolvedTarget?.isVariantlessDirectStock),
      availableBefore: availableForThisLine,
      liveUnitPrice,
      priceDiffers: Math.abs(liveUnitPrice - orderUnitPrice) > 0.01,
    });
  });

  return {
    valid: issues.length === 0,
    issues,
    resolvedItems,
  };
}

export function formatWebOrderAddress(order: Pick<WebOrder, 'customer'>): string {
  return [
    order.customer?.address,
    order.customer?.area,
    order.customer?.district,
  ]
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .join(', ');
}

export function buildWebOrderInternalNotes(order: WebOrder): string {
  const parts: string[] = [`Website Order: ${order.orderNo}`];
  const payLabel = formatPaymentMethodLabel(order.payment.method);
  if (isCodPaymentMethod(order.payment.method)) {
    parts.push('পেমেন্ট: ক্যাশ অন ডেলিভারি (COD)');
  } else {
    const payStatus = getEffectiveWebPaymentStatus(order);
    parts.push(
      `পেমেন্ট দাবি: ${payLabel} · ${formatBdtBn(order.payment.amountClaimed)} (${WEB_PAYMENT_STATUS_LABELS_BN[payStatus]})`
    );
    if (order.payment.senderNumber) parts.push(`প্রেরক: ${order.payment.senderNumber}`);
    if (order.payment.trxId) parts.push(`TrxID: ${order.payment.trxId}`);
  }
  if (order.customer.note) parts.push(`ক্রেতার নোট: ${order.customer.note}`);
  if (order.adminNote) parts.push(`Admin নোট: ${order.adminNote}`);
  return parts.join(' | ');
}

export function validateWebOrderSubBrand(rawSubBrand: string): string {
  const code = normalizeSubBrandCode(rawSubBrand);
  if (!code || isLegacySatCode(code)) {
    throw new WebOrderTransitionError('Parent company (SAT) থেকে ওয়েব অর্ডার নিশ্চিত করা যায় না।');
  }
  return code;
}

export function computeWebOrdersSummary(
  orders: ReadonlyArray<WebOrder>,
  todayIso: string = getDhakaIsoDate()
): WebOrdersSummary {
  const summary: WebOrdersSummary = {
    newCount: 0,
    confirmedCount: 0,
    processingCount: 0,
    shippedCount: 0,
    deliveredCount: 0,
    cancelledCount: 0,
    todaySales: 0,
  };

  for (const order of orders) {
    switch (order.status) {
      case 'new':
        summary.newCount += 1;
        break;
      case 'confirmed':
        summary.confirmedCount += 1;
        break;
      case 'processing':
        summary.processingCount += 1;
        break;
      case 'shipped':
        summary.shippedCount += 1;
        break;
      case 'delivered':
        summary.deliveredCount += 1;
        break;
      case 'cancelled':
      case 'rejected':
        summary.cancelledCount += 1;
        break;
    }

    const createdMs = parseWebOrderTimestamp(order.createdAt);
    if (
      createdMs > 0 &&
      getDhakaIsoDate(new Date(createdMs)) === todayIso &&
      order.status !== 'cancelled' &&
      order.status !== 'rejected'
    ) {
      summary.todaySales = roundMoney2(summary.todaySales + (Number(order.total) || 0));
    }
  }

  return summary;
}

export function isPermissionDeniedError(err: any): boolean {
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === 'permission-denied' ||
    code === 'permission_denied' ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('permission denied')
  );
}

/**
 * Simple keyed async lock to guard against double-clicks and concurrent duplicate mutations.
 */
export function createAsyncKeyedLock() {
  const active = new Set<string>();
  return {
    isLocked(key: string): boolean {
      return active.has(key);
    },
    async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
      if (active.has(key)) {
        throw new Error('এই কাজটি ইতিমধ্যে চলছে, অনুগ্রহ করে একটু অপেক্ষা করুন।');
      }
      active.add(key);
      try {
        return await fn();
      } finally {
        active.delete(key);
      }
    },
  };
}

// ==========================================
// Cached Sidebar Badge Store (ZERO Firestore reads / listeners)
// ==========================================
let cachedNewWebOrdersCount = 0;
const badgeListeners = new Set<(count: number) => void>();

export function getCachedNewWebOrdersCount(): number {
  return cachedNewWebOrdersCount;
}

export function setCachedNewWebOrdersCount(count: number): void {
  const normalized = Math.max(0, Math.floor(Number(count) || 0));
  if (normalized === cachedNewWebOrdersCount) return;
  cachedNewWebOrdersCount = normalized;
  badgeListeners.forEach((cb) => {
    try {
      cb(normalized);
    } catch {}
  });
}

export function subscribeWebOrdersBadge(listener: (count: number) => void): () => void {
  badgeListeners.add(listener);
  return () => {
    badgeListeners.delete(listener);
  };
}
