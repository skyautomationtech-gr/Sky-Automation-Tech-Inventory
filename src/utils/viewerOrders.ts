import { roundMoney2 } from '../finance/format';
import { normalizeBdPhone } from '../preOrders/constants';
import { getDhakaMonthPrefix } from './dhakaDate';
import { getVariantAvailableStock } from './productVariants';
import { renderOrderMessageTemplate, type StaffOrderMessageTemplates } from './staffConfig';
import type {
  OrderItem,
  Product,
  StaffOrder,
  StaffOrderAdvanceClaim,
  StaffOrderItem,
  Variant,
} from '../types';

export const STAFF_ORDERS_COLLECTION = 'staff_orders';
export const STAFF_STATS_COLLECTION = 'staff_stats';
export const STAFF_ORDERS_QUERY_LIMIT = 50;
export const STAFF_ORDER_MAX_ITEMS = 30;

export const STAFF_ORDER_ALLOWED_CREATE_KEYS = [
  'id',
  'status',
  'createdBy',
  'createdByName',
  'createdAt',
  'subBrand',
  'customer',
  'items',
  'deliveryCharge',
  'discount',
  'note',
  'advanceClaim',
] as const;

export const STAFF_ORDER_ADMIN_UPDATE_KEYS = [
  'status',
  'confirmedBy',
  'confirmedAt',
  'orderId',
  'rejectReason',
  'updatedAt',
  'items',
  'deliveryCharge',
  'discount',
] as const;

export const STAFF_ORDER_FORBIDDEN_COST_KEYS = [
  'costPrice',
  'purchasePrice',
  'landedCostTotal',
  'unitLandedCost',
  'chinaUnitCost',
  'shippingCost',
  'expectedProfit',
  'profit',
  'expense',
  'expenses',
  'supplierUnitCost',
  'supplierId',
  'supplierName',
  'internalNotes',
  'actualShippingCost',
  'internationalFreight',
  'customsDuty',
  'localTransport',
  'handlingOther',
  'shippingExpenses',
] as const;

export interface ViewerOrderItemIssue {
  index: number;
  productId: string;
  variantId: string;
  name: string;
  code:
    | 'invalid_qty'
    | 'invalid_price'
    | 'product_not_found'
    | 'product_unavailable'
    | 'variant_not_found'
    | 'last_price_missing'
    | 'below_last_price'
    | 'insufficient_stock';
  reason: string;
  lastPrice?: number;
  availableStock?: number;
}

export interface ViewerOrderValidationResult {
  valid: boolean;
  issues: ViewerOrderItemIssue[];
  resolvedItems: Array<{
    item: StaffOrderItem;
    product: Product;
    variant: Variant;
    orderItem: OrderItem;
    lastPrice: number;
  }>;
}

export function getStaffStatsDocId(uid: string, timestampMs: number = Date.now()): string {
  const cleanUid = String(uid || '').trim();
  const monthPrefix = getDhakaMonthPrefix(timestampMs);
  return `${cleanUid}_${monthPrefix}`;
}

export function computeStaffOrderSubtotal(items: ReadonlyArray<Pick<StaffOrderItem, 'qty' | 'unitPrice'>>): number {
  const raw = (items || []).reduce((sum, item) => {
    const q = Math.max(0, Number(item.qty) || 0);
    const p = Math.max(0, Number(item.unitPrice) || 0);
    return sum + q * p;
  }, 0);
  return roundMoney2(raw);
}

export function computeStaffOrderTotal(
  items: ReadonlyArray<Pick<StaffOrderItem, 'qty' | 'unitPrice'>>,
  deliveryCharge?: number,
  discount?: number
): number {
  const subtotal = computeStaffOrderSubtotal(items);
  const delivery = Math.max(0, Number(deliveryCharge) || 0);
  const disc = Math.max(0, Number(discount) || 0);
  return roundMoney2(Math.max(0, subtotal + delivery - disc));
}

export function formatViewerOrderItemsSummary(
  items: ReadonlyArray<Pick<StaffOrderItem, 'name' | 'qty'>>
): string {
  if (!Array.isArray(items) || items.length === 0) return '-';
  return items.map((it) => `${it.name} x${it.qty}`).join(', ');
}

export function formatViewerOrderAddress(order: StaffOrder): string {
  const parts = [
    order.customer?.address,
    order.customer?.area,
    order.customer?.district,
  ]
    .map((p) => String(p || '').trim())
    .filter(Boolean);
  return parts.join(', ') || 'No Address';
}

export function buildViewerOrderNotes(
  note?: string,
  advanceClaim?: StaffOrderAdvanceClaim | null
): string | undefined {
  const parts: string[] = [];
  const cleanNote = String(note || '').trim();
  if (cleanNote) parts.push(cleanNote);
  if (advanceClaim && Number(advanceClaim.amount) > 0) {
    const refText = advanceClaim.reference ? `, Ref: ${advanceClaim.reference}` : '';
    parts.push(
      `[অগ্রিম দাবি — যাচাই হয়নি: ৳${roundMoney2(Number(advanceClaim.amount))} (${advanceClaim.method}${refText})]`
    );
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

export function buildViewerOrderWhatsAppUrl(phone: string, message: string): string {
  const normalized = normalizeBdPhone(phone || '');
  const digits = normalized.replace(/[^\d]/g, '');
  let waDigits = digits;
  if (waDigits.startsWith('01') && waDigits.length === 11) {
    waDigits = `88${waDigits}`;
  } else if (waDigits.startsWith('00')) {
    waDigits = waDigits.slice(2);
  }
  const encodedText = encodeURIComponent(String(message || ''));
  return waDigits ? `https://wa.me/${waDigits}?text=${encodedText}` : `https://wa.me/?text=${encodedText}`;
}

export function buildViewerOrderMessage(params: {
  kind: 'confirmed' | 'rejected';
  order: StaffOrder;
  templates: StaffOrderMessageTemplates;
  orderRefNo?: string;
}): string {
  const { kind, order, templates, orderRefNo } = params;
  const total = computeStaffOrderTotal(order.items, order.deliveryCharge, order.discount);
  const advanceClaimAmt = Math.max(0, Number(order.advanceClaim?.amount) || 0);
  const due = Math.max(0, roundMoney2(total - advanceClaimAmt));
  const template =
    kind === 'confirmed' ? templates.orderConfirmed.bn : templates.orderRejected.bn;
  let rendered = renderOrderMessageTemplate(template, {
    customerName: order.customer?.name || 'গ্রাহক',
    orderNo: orderRefNo || order.orderId || order.id,
    total,
    items: formatViewerOrderItemsSummary(order.items),
    advance: advanceClaimAmt,
    due,
  });
  if (kind === 'rejected' && order.rejectReason?.trim()) {
    rendered = `${rendered}\nকারণ: ${order.rejectReason.trim()}`;
  }
  return rendered;
}

function resolveProductLastPrice(product: Partial<Product>): number | null {
  if (product.lastPrice === undefined || product.lastPrice === null || (product.lastPrice as unknown) === '') {
    return null;
  }
  const parsed = Number(product.lastPrice);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

function buildVariantLabel(variant: Variant): string {
  const color = String(variant.color || '').trim();
  const model = String(variant.model || '').trim();
  if (color && model && model.toLowerCase() !== 'standard') {
    return `${color} / ${model}`;
  }
  return color || model || 'Default';
}

/**
 * Validates every Viewer order item against real `products/{id}` documents (NEVER `staff_catalog`).
 * Checks:
 *   (a) product exists, status === 'approved', archived !== true
 *   (b) variant exists/active & aggregated available stock >= total requested qty
 *   (c) product.lastPrice is set (otherwise exact reason "Last Price সেট নেই") & unitPrice >= lastPrice
 */
export function validateViewerOrderItemsAgainstProducts(
  items: ReadonlyArray<StaffOrderItem>,
  productsById: ReadonlyMap<string, Product | null>
): ViewerOrderValidationResult {
  const issues: ViewerOrderItemIssue[] = [];
  const resolvedItems: ViewerOrderValidationResult['resolvedItems'] = [];

  if (!Array.isArray(items) || items.length === 0) {
    return {
      valid: false,
      issues: [
        {
          index: -1,
          productId: '',
          variantId: '',
          name: 'অর্ডার আইটেম',
          code: 'invalid_qty',
          reason: 'কমপক্ষে ১টি আইটেম থাকতে হবে।',
        },
      ],
      resolvedItems: [],
    };
  }

  // Aggregate requested qty per (productId, variantId) so split lines cannot oversell stock
  const requestedByKey = new Map<string, number>();
  for (const item of items) {
    const key = `${item.productId}::${item.variantId}`;
    requestedByKey.set(key, (requestedByKey.get(key) || 0) + (Number(item.qty) || 0));
  }

  items.forEach((item, index) => {
    const qty = Number(item.qty);
    const unitPrice = Number(item.unitPrice);
    const itemName = String(item.name || item.productId || 'Product');

    if (!Number.isFinite(qty) || qty <= 0) {
      issues.push({
        index,
        productId: item.productId,
        variantId: item.variantId,
        name: itemName,
        code: 'invalid_qty',
        reason: 'পরিমাণ (qty) ০-এর বেশি হতে হবে।',
      });
      return;
    }

    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      issues.push({
        index,
        productId: item.productId,
        variantId: item.variantId,
        name: itemName,
        code: 'invalid_price',
        reason: 'দাম সঠিক সংখ্যা হতে হবে।',
      });
      return;
    }

    const product = productsById.get(item.productId);
    if (!product) {
      issues.push({
        index,
        productId: item.productId,
        variantId: item.variantId,
        name: itemName,
        code: 'product_not_found',
        reason: 'প্রোডাক্ট ডাটাবেসে পাওয়া যায়নি।',
      });
      return;
    }

    const status = String(product.status || 'approved');
    if (status !== 'approved' || product.archived === true) {
      issues.push({
        index,
        productId: item.productId,
        variantId: item.variantId,
        name: product.name || itemName,
        code: 'product_unavailable',
        reason:
          product.archived === true
            ? 'প্রোডাক্টটি আর্কাইভ করা হয়েছে।'
            : `প্রোডাক্টটি approved নয় (status: ${status})।`,
      });
      return;
    }

    const variants = Array.isArray(product.variants) ? product.variants : [];
    const variant = variants.find((v) => v && v.id === item.variantId && !v.inactive);
    if (!variant) {
      issues.push({
        index,
        productId: item.productId,
        variantId: item.variantId,
        name: product.name || itemName,
        code: 'variant_not_found',
        reason: 'ভ্যারিয়েন্ট পাওয়া যায়নি বা নিষ্ক্রিয়।',
      });
      return;
    }

    const availStock = getVariantAvailableStock(variant);
    const totalReqQty = requestedByKey.get(`${item.productId}::${item.variantId}`) || qty;
    let itemHasError = false;

    if (totalReqQty > availStock) {
      itemHasError = true;
      issues.push({
        index,
        productId: item.productId,
        variantId: item.variantId,
        name: product.name || itemName,
        code: 'insufficient_stock',
        reason: `স্টক কম (উপলব্ধ: ${availStock}, চাহিদা: ${totalReqQty})`,
        availableStock: availStock,
      });
    }

    const lastPrice = resolveProductLastPrice(product);
    if (lastPrice === null) {
      itemHasError = true;
      issues.push({
        index,
        productId: item.productId,
        variantId: item.variantId,
        name: product.name || itemName,
        code: 'last_price_missing',
        reason: 'Last Price সেট নেই',
      });
    } else if (unitPrice < lastPrice) {
      itemHasError = true;
      issues.push({
        index,
        productId: item.productId,
        variantId: item.variantId,
        name: product.name || itemName,
        code: 'below_last_price',
        reason: `দাম Last Price (৳${lastPrice})-এর নিচে (৳${unitPrice})`,
        lastPrice,
      });
    }

    if (!itemHasError && lastPrice !== null) {
      const unitCost =
        Number.isFinite(Number(variant.costPrice)) && Number(variant.costPrice) > 0
          ? Number(variant.costPrice)
          : Number.isFinite(Number(product.costPrice))
            ? Number(product.costPrice)
            : 0;
      const orderItem: OrderItem = {
        productId: product.id,
        variantId: variant.id,
        productName: product.name || itemName,
        variantLabel: buildVariantLabel(variant),
        variantSku: variant.variantSku || item.sku || product.sku || '',
        qty: Math.round(qty),
        unitPrice: roundMoney2(unitPrice),
        costPrice: roundMoney2(unitCost),
      };
      resolvedItems.push({
        item: {
          ...item,
          name: product.name || itemName,
          sku: item.sku || variant.variantSku || product.sku || '',
          qty: Math.round(qty),
          unitPrice: roundMoney2(unitPrice),
        },
        product,
        variant,
        orderItem,
        lastPrice,
      });
    }
  });

  return {
    valid: issues.length === 0,
    issues,
    resolvedItems,
  };
}

export class ViewerOrderValidationError extends Error {
  public readonly issues: ViewerOrderItemIssue[];
  constructor(message: string, issues: ViewerOrderItemIssue[]) {
    super(message);
    this.name = 'ViewerOrderValidationError';
    this.issues = issues;
  }
}

export interface ConfirmViewerOrderResult {
  status: 'confirmed' | 'already_confirmed';
  orderId: string;
  invoiceId?: string;
  invoiceNumber?: string;
  totalAmount?: number;
  staffOrder?: StaffOrder;
}

export interface ConfirmViewerOrderActor {
  uid: string;
  name: string;
}

export interface ConfirmViewerOrderEdits {
  items?: StaffOrderItem[];
  deliveryCharge?: number;
  discount?: number;
  courier?: string;
}

export interface MockableConfirmStore {
  getStaffOrder: (id: string) => StaffOrder | null;
  getProduct: (productId: string) => Product | null;
  findCustomerIdByPhone: (phone: string) => string | null;
  getCustomer: (id: string) => Record<string, any> | null;
  nextCustomerId: () => string;
  nextInvoiceNumber: (subBrand: string) => { prefix: string; invoiceNum: string };
  getStaffStats: (statId: string) => { orders: number; revenue: number; updatedAt: number } | null;
  newOrderId: () => string;
  newInvoiceId: () => string;
  writeOrder: (id: string, data: Record<string, any>) => void;
  writeInvoice: (id: string, data: Record<string, any>) => void;
  writeCustomer: (id: string, data: Record<string, any>, isNew: boolean) => void;
  writeProductStock: (id: string, nextProduct: Product) => void;
  writeStockLog: (data: Record<string, any>) => void;
  writeDashboardInventory: (productChanges: Array<{ productId: string; before: Product; after: Product }>) => void;
  writeDashboardSales: (dateIso: string, order: Record<string, any>) => void;
  writeStaffCatalogStock: (productId: string, nextProduct: Product) => void;
  writeStaffOrderUpdate: (id: string, patch: Record<string, any>) => void;
  writeStaffStats: (statId: string, data: { orders: number; revenue: number; updatedAt: number }) => void;
}

/**
 * Pure transactional execution core used by offline mock tests (`scripts/verify-viewer-m2.ts`)
 * so validation, stock deduction, idempotency, staff_stats update, and ZERO fin_* writes
 * are rigorously verified without touching production Firestore.
 */
export function runConfirmViewerOrderWithStore(
  params: {
    staffOrderId: string;
    actor: ConfirmViewerOrderActor;
    edits?: ConfirmViewerOrderEdits;
    nowMs?: number;
    dateIso?: string;
  },
  store: MockableConfirmStore
): ConfirmViewerOrderResult {
  const now = params.nowMs ?? Date.now();
  const dateIso = params.dateIso || '2026-12-28';
  const staffOrder = store.getStaffOrder(params.staffOrderId);
  if (!staffOrder) {
    throw new Error('Viewer অর্ডারটি পাওয়া যায়নি।');
  }
  if (staffOrder.status === 'confirmed') {
    return {
      status: 'already_confirmed',
      orderId: staffOrder.orderId || '',
      staffOrder,
    };
  }
  if (staffOrder.status !== 'submitted') {
    throw new Error(`এই অর্ডারটি Confirm করা যাবে না (বর্তমান অবস্থা: ${staffOrder.status})।`);
  }

  const effectiveItems =
    params.edits?.items && Array.isArray(params.edits.items) ? params.edits.items : staffOrder.items;
  const effectiveDelivery = Math.max(
    0,
    roundMoney2(
      params.edits?.deliveryCharge !== undefined
        ? Number(params.edits.deliveryCharge)
        : Number(staffOrder.deliveryCharge || 0)
    )
  );
  const effectiveDiscount = Math.max(
    0,
    roundMoney2(
      params.edits?.discount !== undefined
        ? Number(params.edits.discount)
        : Number(staffOrder.discount || 0)
    )
  );

  // Read REAL products docs (never staff_catalog)
  const uniquePids = Array.from(new Set(effectiveItems.map((i) => i.productId)));
  const productMap = new Map<string, Product | null>();
  for (const pid of uniquePids) {
    productMap.set(pid, store.getProduct(pid));
  }

  const validation = validateViewerOrderItemsAgainstProducts(effectiveItems, productMap);
  if (!validation.valid) {
    const firstMsg = validation.issues[0]?.reason || 'আইটেম যাচাই ব্যর্থ হয়েছে।';
    throw new ViewerOrderValidationError(firstMsg, validation.issues);
  }

  const totalAmount = computeStaffOrderTotal(
    validation.resolvedItems.map((r) => r.item),
    effectiveDelivery,
    effectiveDiscount
  );

  const subBrand = String(staffOrder.subBrand || '').trim().toUpperCase();
  if (!subBrand || subBrand === 'SAT') {
    throw new Error('বিক্রয়কারী সাব-ব্র্যান্ড নির্বাচন করা নেই।');
  }

  const statId = getStaffStatsDocId(staffOrder.createdBy, now);
  const prevStats = store.getStaffStats(statId);
  const existingCustId = store.findCustomerIdByPhone(staffOrder.customer.phone);
  const existingCust = existingCustId ? store.getCustomer(existingCustId) : null;

  // --- Writes begin only after EVERY check has passed ---
  const orderId = store.newOrderId();
  const invoiceId = store.newInvoiceId();
  const { prefix, invoiceNum } = store.nextInvoiceNumber(subBrand);

  // Customer upsert
  const customerId = existingCustId || `cust_${orderId}`;
  if (existingCust && existingCustId) {
    const prevBrands: string[] = Array.isArray(existingCust.brandIds) ? existingCust.brandIds : [];
    store.writeCustomer(
      existingCustId,
      {
        ...existingCust,
        totalOrders: (Number(existingCust.totalOrders) || 0) + 1,
        lifetimeValue: roundMoney2((Number(existingCust.lifetimeValue) || 0) + totalAmount),
        brandIds: Array.from(new Set([...prevBrands, subBrand])),
      },
      false
    );
  } else {
    store.writeCustomer(
      customerId,
      {
        customerId: store.nextCustomerId(),
        name: staffOrder.customer.name.trim(),
        phone: staffOrder.customer.phone.trim(),
        address: formatViewerOrderAddress(staffOrder),
        subBrand,
        brandIds: [subBrand],
        totalOrders: 1,
        lifetimeValue: totalAmount,
        createdAt: now,
      },
      true
    );
  }

  // Stock deduction + stockLogs + dashboard inventory + staff_catalog stock patch
  const workingProducts = new Map<string, Product>();
  const origProducts = new Map<string, Product>();
  for (const res of validation.resolvedItems) {
    const pid = res.product.id;
    const baseProd = workingProducts.get(pid) || res.product;
    if (!origProducts.has(pid)) origProducts.set(pid, res.product);

    const nextVariants = (baseProd.variants || []).map((v) => {
      if (v.id !== res.variant.id) return v;
      const beforeQty = Number(v.stock) || 0;
      const afterQty = Math.max(0, beforeQty - res.orderItem.qty);
      store.writeStockLog({
        productId: pid,
        productName: baseProd.name,
        type: 'sale',
        qty: -res.orderItem.qty,
        reason: 'Sale',
        userId: params.actor.uid,
        userName: params.actor.name,
        timestamp: now,
        beforeQty,
        afterQty,
        orderId,
        variantId: v.id,
        refNo: `ORDER-${orderId}`,
      });
      return { ...v, stock: afterQty };
    });

    const totalStock = nextVariants.reduce((sum, v) => sum + (Number(v.stock) || 0), 0);
    const reservedQty = nextVariants.reduce((sum, v) => sum + (Number(v.reservedQty) || 0), 0);
    const nextProd: Product = {
      ...baseProd,
      variants: nextVariants,
      totalStock,
      reservedQty,
    };
    workingProducts.set(pid, nextProd);
  }

  const invChanges: Array<{ productId: string; before: Product; after: Product }> = [];
  workingProducts.forEach((nextProd, pid) => {
    store.writeProductStock(pid, nextProd);
    store.writeStaffCatalogStock(pid, nextProd);
    const before = origProducts.get(pid);
    if (before) invChanges.push({ productId: pid, before, after: nextProd });
  });
  store.writeDashboardInventory(invChanges);

  // Real order — ZERO paymentHistory, amountPaid=0, advanceClaim stored ONLY as claim info
  const orderPayload: Record<string, any> = {
    customerId,
    customerName: staffOrder.customer.name.trim(),
    customerPhone: staffOrder.customer.phone.trim(),
    subBrand,
    subBrandId: subBrand,
    salesChannel: 'Direct/WhatsApp',
    items: validation.resolvedItems.map((r) => r.orderItem),
    discountAmount: effectiveDiscount,
    shippingCharge: effectiveDelivery,
    totalAmount,
    courier: params.edits?.courier || 'Hand to Hand',
    courierTrackingNumber: '',
    paymentMethod: 'Cash',
    paymentStatus: 'Due',
    amountPaid: 0,
    amountDue: totalAmount,
    paymentHistory: [],
    status: 'Confirmed',
    statusHistory: [{ status: 'Confirmed', timestamp: now, changedBy: params.actor.name }],
    deliveryAddress: formatViewerOrderAddress(staffOrder),
    notes: buildViewerOrderNotes(staffOrder.note, staffOrder.advanceClaim),
    createdBy: params.actor.name,
    createdAt: now,
    invoiceId,
    source: 'viewer',
    viewerOrderId: staffOrder.id,
    soldBy: { uid: staffOrder.createdBy, name: staffOrder.createdByName },
    ...(staffOrder.advanceClaim ? { advanceClaim: staffOrder.advanceClaim } : {}),
  };
  store.writeOrder(orderId, orderPayload);
  store.writeDashboardSales(dateIso, { id: orderId, ...orderPayload });

  // Invoice
  store.writeInvoice(invoiceId, {
    id: invoiceId,
    orderId,
    invoiceNumber: invoiceNum,
    subBrand,
    subBrandId: subBrand,
    subBrandPrefix: prefix,
    customerId,
    customerName: orderPayload.customerName,
    customerPhone: orderPayload.customerPhone,
    items: orderPayload.items,
    discountAmount: effectiveDiscount,
    shippingCharge: effectiveDelivery,
    totalAmount,
    amountPaid: 0,
    amountDue: totalAmount,
    paymentStatus: 'Due',
    courier: orderPayload.courier,
    courierTrackingNumber: '',
    generatedAt: now,
    generatedBy: params.actor.uid,
    voided: false,
    source: 'viewer',
  });

  // Update staff_orders -> confirmed
  const staffOrderPatch: Record<string, any> = {
    status: 'confirmed',
    confirmedBy: params.actor.uid,
    confirmedAt: now,
    orderId,
    updatedAt: now,
    items: validation.resolvedItems.map((r) => r.item),
    deliveryCharge: effectiveDelivery,
    discount: effectiveDiscount,
  };
  store.writeStaffOrderUpdate(staffOrder.id, staffOrderPatch);

  // Update staff_stats/{uid}_{yyyy-MM} — ONLY orders, revenue, updatedAt
  store.writeStaffStats(statId, {
    orders: (prevStats?.orders || 0) + 1,
    revenue: roundMoney2((prevStats?.revenue || 0) + totalAmount),
    updatedAt: now,
  });

  return {
    status: 'confirmed',
    orderId,
    invoiceId,
    invoiceNumber: invoiceNum,
    totalAmount,
    staffOrder: { ...staffOrder, ...staffOrderPatch } as StaffOrder,
  };
}
