import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  startAfter,
  where,
  type QueryDocumentSnapshot,
} from './meteredFirestore';
import { db } from './config';
import { sanitizeData } from './sessionProfile';
import {
  allocateInvoiceNumberInTxn,
  computeAvailableStockStatus,
  getNextCustomerId,
  invalidateOrderFlowCaches,
  invalidateProductStockHistoryCache,
  normalizeProduct,
  updateOrderAndHandleStock,
  upsertProductInCaches,
} from './db';
import {
  readDashboardInventoryInTxn,
  readDashboardSalesPeriodInTxn,
  writeDashboardInventoryDeltaInTxn,
  writeDashboardSalesPeriodDeltaInTxn,
  type ProductChangePair,
} from './dashboardSummary';
import { fetchRealProductsForViewerOrder } from './viewerOrdersDb';
import { roundMoney2 } from '../finance/format';
import { getDhakaIsoDate } from '../utils/dhakaDate';
import {
  runWithNonBlockingStaffCatalogMirror,
  updateStaffCatalogStockInTxn,
} from '../utils/staffCatalog';
import { maybeSchedulePublicCatalogRebuildOnProductChange } from '../utils/publicCatalog';
import { perfTrackRead, perfTrackWrite } from '../utils/perfLogger';
import {
  WEB_ORDERS_CACHE_TTL_MS,
  WEB_ORDERS_COLLECTION,
  WEB_ORDERS_PAGE_LIMIT,
  WebOrderStockValidationError,
  WebOrderTransitionError,
  WebOrderUnverifiedPaymentError,
  buildWebOrderInternalNotes,
  createAsyncKeyedLock,
  formatWebOrderAddress,
  getEffectiveWebPaymentStatus,
  isCodPaymentMethod,
  mapWebPaymentMethodToOrderPaymentMethod,
  normalizeWebOrderDoc,
  setCachedNewWebOrdersCount,
  validatePaymentVerificationAllowed,
  validateWebOrderItemsStock,
  validateWebOrderStatusTransition,
  validateWebOrderSubBrand,
  type WebOrderPaymentVerificationStatus,
} from '../utils/webOrders';
import type { Invoice, Order, Product, StockLog, Variant } from '../types';
import type { WebOrder, WebOrderStatus } from '../types/webStore';

export interface WebOrderActor {
  uid: string;
  name: string;
}

export interface FetchWebOrdersResult {
  orders: WebOrder[];
  lastDoc: QueryDocumentSnapshot | null;
  hasMore: boolean;
  fromCache: boolean;
  fetchedAt: number;
}

export interface ConfirmWebOrderResult {
  status: 'confirmed' | 'already_confirmed';
  orderId: string;
  invoiceId?: string;
  invoiceNumber?: string;
  totalAmount?: number;
  webOrder: WebOrder;
}

const firstPageCache: {
  result: FetchWebOrdersResult | null;
  expiresAt: number;
} = {
  result: null,
  expiresAt: 0,
};

const confirmLock = createAsyncKeyedLock();
const statusLock = createAsyncKeyedLock();
const paymentLock = createAsyncKeyedLock();

export function invalidateWebOrdersCache(): void {
  firstPageCache.result = null;
  firstPageCache.expiresAt = 0;
}

function updateCachedOrderPatch(updated: WebOrder): void {
  if (!firstPageCache.result) return;
  const nextOrders = firstPageCache.result.orders.map((o) => (o.id === updated.id ? updated : o));
  firstPageCache.result = {
    ...firstPageCache.result,
    orders: nextOrders,
  };
  setCachedNewWebOrdersCount(nextOrders.filter((o) => o.status === 'new').length);
}

/**
 * Fetches `web_orders` ordered by `createdAt desc`, paginated in batches of 50.
 * Uses a 30-second in-memory cache for the first page. Zero live `onSnapshot` listeners.
 */
export async function fetchWebOrders(options?: {
  cursor?: QueryDocumentSnapshot | null;
  force?: boolean;
}): Promise<FetchWebOrdersResult> {
  const cursor = options?.cursor || null;
  const force = Boolean(options?.force);
  const now = Date.now();

  if (!cursor && !force && firstPageCache.result && now < firstPageCache.expiresAt) {
    return { ...firstPageCache.result, fromCache: true };
  }

  const colRef = collection(db, WEB_ORDERS_COLLECTION);
  const q = cursor
    ? query(
        colRef,
        orderBy('createdAt', 'desc'),
        startAfter(cursor),
        limit(WEB_ORDERS_PAGE_LIMIT)
      )
    : query(colRef, orderBy('createdAt', 'desc'), limit(WEB_ORDERS_PAGE_LIMIT));

  const snap = await getDocs(q);
  perfTrackRead(cursor ? 'web_orders/loadMore' : 'web_orders/list', snap.size || 1);

  const orders = snap.docs.map((d) => normalizeWebOrderDoc(d.id, d.data() as Record<string, any>));
  const lastDoc = snap.docs.length > 0 ? (snap.docs[snap.docs.length - 1] as QueryDocumentSnapshot) : null;
  const hasMore = snap.docs.length === WEB_ORDERS_PAGE_LIMIT;

  const result: FetchWebOrdersResult = {
    orders,
    lastDoc,
    hasMore,
    fromCache: false,
    fetchedAt: now,
  };

  if (!cursor) {
    firstPageCache.result = result;
    firstPageCache.expiresAt = now + WEB_ORDERS_CACHE_TTL_MS;
    setCachedNewWebOrdersCount(orders.filter((o) => o.status === 'new').length);
  }

  return result;
}

/**
 * Reuses Viewer Orders batched real-product reader (`documentId() in`, max 30 per query).
 * Never reads `staff_catalog`.
 */
export const fetchRealProductsForWebOrder = fetchRealProductsForViewerOrder;

async function findExistingCustomerIdByPhone(rawPhone: string): Promise<string | null> {
  const cleanPhone = String(rawPhone || '').trim();
  if (!cleanPhone) return null;
  try {
    const snap = await getDocs(
      query(collection(db, 'customers'), where('phone', '==', cleanPhone), limit(1))
    );
    perfTrackRead('customers/webOrderLookup', snap.size || 1);
    if (!snap.empty) return snap.docs[0].id;
    return null;
  } catch {
    return null;
  }
}

/**
 * Confirms a `new` web order in a SINGLE atomic Firestore transaction:
 * 1. Re-reads `web_orders/{id}` and verifies `status === 'new'` (idempotent reject if already processed).
 * 2. Warns (requires `allowUnverifiedMfs: true`) if non-COD paymentStatus !== 'verified'.
 * 3. Re-reads real `products/{id}` docs and verifies every line item: exists, not archived,
 *    variant active, available stock (`stock - reservedQty`) >= qty. Zero writes if ANY check fails.
 * 4. Directly deducts `variant.stock` (same convention as `confirmViewerOrder` & `updateOrderAndHandleStock`),
 *    writes `stockLogs` (`type: 'sale'`), updates `dashboard_summary/inventory`, and mirrors `staff_catalog`.
 * 5. Creates `orders/{orderId}` (`source: 'website'`, `webOrderId`), creates `invoices/{invoiceId}`
 *    via `allocateInvoiceNumberInTxn`, upserts customer, updates `dashboard_summary/sales_*`.
 * 6. Updates `web_orders/{id}` using strictly rules-allowed keys only.
 */
export async function confirmWebOrder(params: {
  webOrderId: string;
  actor: WebOrderActor;
  allowUnverifiedMfs?: boolean;
  courier?: string;
}): Promise<ConfirmWebOrderResult> {
  const webOrderId = String(params.webOrderId || '').trim();
  if (!webOrderId) {
    throw new Error('অবৈধ Website Order ID।');
  }

  return confirmLock.run(webOrderId, async () => {
    // Optional pre-lookup so customer upsert stays inside the single transaction
    let matchedCustomerId: string | null = null;
    try {
      const preSnap = await getDoc(doc(db, WEB_ORDERS_COLLECTION, webOrderId));
      perfTrackRead('web_orders/preConfirm', 1);
      if (preSnap.exists()) {
        const preData = normalizeWebOrderDoc(preSnap.id, preSnap.data() as Record<string, any>);
        if (preData.status === 'confirmed' && preData.linkedOrderId) {
          return {
            status: 'already_confirmed',
            orderId: preData.linkedOrderId,
            webOrder: preData,
          };
        }
        if (preData.status !== 'new') {
          throw new WebOrderTransitionError('এই অর্ডারটি আগেই প্রক্রিয়া হয়েছে।');
        }
        if (
          !isCodPaymentMethod(preData.payment.method) &&
          getEffectiveWebPaymentStatus(preData) !== 'verified' &&
          !params.allowUnverifiedMfs
        ) {
          throw new WebOrderUnverifiedPaymentError();
        }
        if (preData.customer.phone) {
          matchedCustomerId = await findExistingCustomerIdByPhone(preData.customer.phone);
        }
      }
    } catch (err) {
      if (
        err instanceof WebOrderTransitionError ||
        err instanceof WebOrderUnverifiedPaymentError
      ) {
        throw err;
      }
      // Let transaction surface authoritative error
    }

    let result: ConfirmWebOrderResult | null = null;
    let createdOrderForCache: Order | null = null;
    const updatedProductsForCache: Product[] = [];
    const publicCatalogChanges: ProductChangePair[] = [];

    await runWithNonBlockingStaffCatalogMirror('confirmWebOrder', (includeMirror) =>
      runTransaction(db, async (txn) => {
        // Reset captures on retry
        createdOrderForCache = null;
        updatedProductsForCache.length = 0;
        publicCatalogChanges.length = 0;
        result = null;

        const now = Date.now();
        const orderDate = getDhakaIsoDate(new Date(now));
        const webOrderRef = doc(db, WEB_ORDERS_COLLECTION, webOrderId);
        const webOrderSnap = await txn.get(webOrderRef);

        if (!webOrderSnap.exists()) {
          throw new Error('ওয়েব অর্ডারটি পাওয়া যায়নি।');
        }

        const webOrder = normalizeWebOrderDoc(
          webOrderSnap.id,
          webOrderSnap.data() as Record<string, any>
        );

        if (webOrder.status === 'confirmed' && webOrder.linkedOrderId) {
          result = {
            status: 'already_confirmed',
            orderId: webOrder.linkedOrderId,
            webOrder,
          };
          return;
        }
        if (webOrder.status !== 'new') {
          throw new WebOrderTransitionError('এই অর্ডারটি আগেই প্রক্রিয়া হয়েছে।');
        }

        if (
          !isCodPaymentMethod(webOrder.payment.method) &&
          getEffectiveWebPaymentStatus(webOrder) !== 'verified' &&
          !params.allowUnverifiedMfs
        ) {
          throw new WebOrderUnverifiedPaymentError();
        }

        const subBrand = validateWebOrderSubBrand(webOrder.subBrand);
        const uniqueProductIds = Array.from(
          new Set(webOrder.items.map((it) => String(it.productId || '').trim()).filter(Boolean))
        );

        // --- ALL READS FIRST ---
        const companySettingsRef = doc(db, 'settings', 'company');
        const subBrandRef = doc(db, 'subBrands', subBrand);
        const countersRef = doc(db, 'settings', 'invoiceCounters');
        const existingCustomerRef = matchedCustomerId
          ? doc(db, 'customers', matchedCustomerId)
          : null;

        const [
          productSnaps,
          companySettingsSnap,
          subBrandSnap,
          countersSnap,
          dashInvSummary,
          dashSalesPeriod,
          existingCustomerSnap,
        ] = await Promise.all([
          Promise.all(uniqueProductIds.map((pid) => txn.get(doc(db, 'products', pid)))),
          txn.get(companySettingsRef),
          txn.get(subBrandRef),
          txn.get(countersRef),
          readDashboardInventoryInTxn(txn),
          readDashboardSalesPeriodInTxn(txn, orderDate),
          existingCustomerRef ? txn.get(existingCustomerRef) : Promise.resolve(null),
        ]);

        const productsById = new Map<string, Product | null>();
        uniqueProductIds.forEach((pid, idx) => {
          const snap = productSnaps[idx];
          productsById.set(
            pid,
            snap && snap.exists() ? normalizeProduct(snap.id, snap.data()) : null
          );
        });

        const validation = validateWebOrderItemsStock(webOrder.items, productsById);
        if (!validation.valid) {
          const summaryMsg = validation.issues.map((i) => i.reason).join(' | ');
          throw new WebOrderStockValidationError(summaryMsg, validation.issues);
        }

        const orderItems = validation.resolvedItems.map((r) => r.orderItem);
        const totalAmount = roundMoney2(
          Math.max(
            0,
            orderItems.reduce((sum, it) => sum + (Number(it.qty) || 0) * (Number(it.unitPrice) || 0), 0) +
              (Number(webOrder.deliveryCharge) || 0) -
              (Number(webOrder.discount) || 0)
          )
        );

        const hasValidExistingCustomer =
          Boolean(existingCustomerSnap && existingCustomerSnap.exists()) &&
          String(existingCustomerSnap?.data()?.phone || '').trim() ===
            webOrder.customer.phone.trim();

        const orderRef = doc(collection(db, 'orders'));
        const orderId = orderRef.id;
        let finalCustomerId = '';
        let customerCodeForInvoice = '';
        let newCustomerPayload: Record<string, any> | null = null;

        if (hasValidExistingCustomer && existingCustomerSnap) {
          finalCustomerId = existingCustomerSnap.id;
          customerCodeForInvoice = String(existingCustomerSnap.data()?.customerId || '');
        } else {
          const newCustRef = doc(collection(db, 'customers'));
          finalCustomerId = newCustRef.id;
          customerCodeForInvoice = await getNextCustomerId(txn);
          newCustomerPayload = {
            customerId: customerCodeForInvoice,
            name: webOrder.customer.name.trim() || 'Website Customer',
            phone: webOrder.customer.phone.trim(),
            address: formatWebOrderAddress(webOrder),
            subBrand,
            brandIds: [subBrand],
            totalOrders: 1,
            lifetimeValue: totalAmount,
            createdAt: now,
          };
        }

        // --- ALL WRITES BELOW ---
        // 1. Customer upsert
        if (hasValidExistingCustomer && existingCustomerSnap && existingCustomerRef) {
          const cData = existingCustomerSnap.data() || {};
          const prevBrands = Array.isArray(cData.brandIds) ? cData.brandIds : [];
          const nextBrands = Array.from(new Set([...prevBrands, subBrand]));
          txn.update(existingCustomerRef, {
            totalOrders: (Number(cData.totalOrders) || 0) + 1,
            lifetimeValue: roundMoney2((Number(cData.lifetimeValue) || 0) + totalAmount),
            brandIds: nextBrands,
          });
        } else if (newCustomerPayload) {
          txn.set(doc(db, 'customers', finalCustomerId), sanitizeData(newCustomerPayload));
        }

        // 2. Invoice number allocation (existing numbering convention)
        const { prefix, invoiceNum } = allocateInvoiceNumberInTxn(
          txn,
          subBrand,
          companySettingsSnap,
          subBrandSnap,
          countersSnap
        );

        // 3. Direct stock deduction + stockLogs + dashboard_summary/inventory + staff_catalog mirror
        const workingProducts = new Map<string, Product>();
        for (const res of validation.resolvedItems) {
          const pid = res.product.id;
          const baseProd = workingProducts.get(pid) || res.product;
          const updatedVariants = (baseProd.variants || []).map((v: Variant) => {
            if (v.id !== res.variant.id) return v;
            const beforeQty = Number(v.stock) || 0;
            const afterQty = Math.max(0, beforeQty - res.orderItem.qty);
            const logRef = doc(collection(db, 'stockLogs'));
            const stockLog: Omit<StockLog, 'id'> = {
              productId: pid,
              productName: baseProd.name,
              type: 'sale',
              qty: -res.orderItem.qty,
              reason: 'Website Order Sale',
              userId: params.actor.uid,
              userName: params.actor.name,
              timestamp: now,
              beforeQty,
              afterQty,
              orderId,
              variantId: v.id,
              refNo: `ORDER-${orderId}`,
            };
            txn.set(logRef, sanitizeData(stockLog));
            return { ...v, stock: afterQty };
          });

          const totalStock = updatedVariants.reduce((sum, v) => sum + (Number(v.stock) || 0), 0);
          const reservedQty = updatedVariants.reduce(
            (sum, v) => sum + (Number(v.reservedQty) || 0),
            0
          );
          const stockStatus = computeAvailableStockStatus(totalStock, reservedQty);
          workingProducts.set(pid, {
            ...baseProd,
            variants: updatedVariants,
            totalStock,
            reservedQty,
            stockStatus,
          });
        }

        const dashInvChanges: ProductChangePair[] = [];
        workingProducts.forEach((nextProd, pid) => {
          txn.update(doc(db, 'products', pid), {
            variants: nextProd.variants,
            totalStock: nextProd.totalStock,
            reservedQty: nextProd.reservedQty,
            stockStatus: nextProd.stockStatus,
          });
          if (includeMirror) {
            updateStaffCatalogStockInTxn(txn, pid, nextProd, now);
          }
          const origProd = productsById.get(pid);
          if (origProd) {
            const pair: ProductChangePair = {
              productId: pid,
              oldProduct: origProd,
              newProduct: nextProd,
            };
            dashInvChanges.push(pair);
            publicCatalogChanges.push(pair);
          }
          updatedProductsForCache.push(nextProd);
        });
        if (dashInvChanges.length > 0) {
          writeDashboardInventoryDeltaInTxn(txn, dashInvSummary, dashInvChanges, params.actor.uid, now);
        }

        // 4. Create Order (source: 'website', webOrderId link; zero unverified fin_* posting)
        const invoiceId = `INV-${now}-${Math.random().toString(36).slice(2, 11)}`;
        const isInsideDhaka = String(webOrder.customer.district || '').trim().toLowerCase() === 'dhaka';
        const courier =
          params.courier ||
          (isInsideDhaka ? 'CarryBee (Inside Dhaka)' : 'Steadfast (Outside Dhaka)');

        const orderPayload: Omit<Order, 'id'> = {
          customerId: finalCustomerId,
          customerName: webOrder.customer.name.trim() || 'Website Customer',
          customerPhone: webOrder.customer.phone.trim() || 'No Phone',
          subBrand,
          subBrandId: subBrand,
          salesChannel: 'Direct/WhatsApp',
          items: orderItems,
          discountAmount: webOrder.discount,
          shippingCharge: webOrder.deliveryCharge,
          totalAmount,
          courier,
          courierTrackingNumber: '',
          paymentMethod: mapWebPaymentMethodToOrderPaymentMethod(webOrder.payment.method),
          paymentStatus: 'Due',
          amountPaid: 0,
          amountDue: totalAmount,
          paymentHistory: [],
          status: 'Confirmed',
          statusHistory: [
            {
              status: 'Confirmed',
              timestamp: now,
              changedBy: params.actor.name,
            },
          ],
          deliveryAddress: formatWebOrderAddress(webOrder),
          notes: buildWebOrderInternalNotes(webOrder),
          createdBy: params.actor.name,
          createdAt: now,
          invoiceId,
          source: 'website',
          webOrderId: webOrder.id,
        };
        const sanitizedOrder = sanitizeData(orderPayload);
        txn.set(orderRef, sanitizedOrder);
        writeDashboardSalesPeriodDeltaInTxn(
          txn,
          dashSalesPeriod,
          orderDate,
          null,
          { id: orderId, ...sanitizedOrder } as Order,
          now
        );

        // 5. Create Invoice (existing numbering & prefix convention)
        const invoiceData: Invoice = {
          id: invoiceId,
          orderId,
          invoiceNumber: invoiceNum,
          subBrand,
          subBrandId: subBrand,
          subBrandPrefix: prefix,
          customerId: customerCodeForInvoice,
          customerName: orderPayload.customerName,
          customerPhone: orderPayload.customerPhone,
          items: orderItems,
          discountAmount: webOrder.discount,
          shippingCharge: webOrder.deliveryCharge,
          totalAmount,
          amountPaid: 0,
          amountDue: totalAmount,
          paymentStatus: 'Due',
          courier,
          courierTrackingNumber: '',
          generatedAt: now,
          generatedBy: params.actor.uid,
          voided: false,
          source: 'website',
        };
        txn.set(doc(db, 'invoices', invoiceId), sanitizeData(invoiceData));

        // 6. Update web_orders/{id} (strictly rules-allowed keys only!)
        const webOrderPatch = {
          status: 'confirmed' as const,
          linkedOrderId: orderId,
          confirmedAt: now,
          confirmedBy: params.actor.uid,
          updatedAt: now,
          updatedBy: params.actor.uid,
        };
        txn.update(webOrderRef, sanitizeData(webOrderPatch));

        createdOrderForCache = { id: orderId, ...orderPayload };
        result = {
          status: 'confirmed',
          orderId,
          invoiceId,
          invoiceNumber: invoiceNum,
          totalAmount,
          webOrder: { ...webOrder, ...webOrderPatch },
        };
      })
    );

    const finalResult = result!;
    if (finalResult.status === 'confirmed') {
      perfTrackWrite('web_orders/confirm', 1);
      updateCachedOrderPatch(finalResult.webOrder);
      invalidateOrderFlowCaches(createdOrderForCache);
      updatedProductsForCache.forEach((p) => {
        upsertProductInCaches(p);
        invalidateProductStockHistoryCache(p.id);
      });
      publicCatalogChanges.forEach((chg) => {
        maybeSchedulePublicCatalogRebuildOnProductChange(
          chg.oldProduct,
          chg.newProduct,
          'confirmWebOrder'
        );
      });
    }
    return finalResult;
  });
}

/**
 * Updates a web order's workflow status enforcing `ALLOWED_WEB_ORDER_TRANSITIONS`.
 * - Rejects `new -> confirmed` (must use `confirmWebOrder`).
 * - Requires `adminNote` for `cancelled` and `rejected`.
 * - If cancelling a `confirmed` web order with a `linkedOrderId`, reuses `updateOrderAndHandleStock`
 *   to restore stock, write restock logs, reverse any finance entry, and cancel the linked order.
 */
export async function updateWebOrderStatus(params: {
  webOrderId: string;
  nextStatus: WebOrderStatus;
  adminNote?: string;
  actor: WebOrderActor;
}): Promise<WebOrder> {
  const webOrderId = String(params.webOrderId || '').trim();
  if (!webOrderId) {
    throw new Error('অবৈধ Website Order ID।');
  }

  return statusLock.run(webOrderId, async () => {
    const webOrderRef = doc(db, WEB_ORDERS_COLLECTION, webOrderId);
    const snap = await getDoc(webOrderRef);
    perfTrackRead('web_orders/statusCheck', 1);

    if (!snap.exists()) {
      throw new Error('ওয়েব অর্ডারটি পাওয়া যায়নি।');
    }
    const current = normalizeWebOrderDoc(snap.id, snap.data() as Record<string, any>);
    const cleanNote = String(params.adminNote || '').trim();

    validateWebOrderStatusTransition({
      currentStatus: current.status,
      nextStatus: params.nextStatus,
      adminNote: cleanNote,
      viaConfirmFunction: false,
    });

    // If cancelling a confirmed order that already has a linked internal order,
    // reuse existing `updateOrderAndHandleStock` FIRST so stock restoration & order cancellation succeed atomically.
    if (current.status === 'confirmed' && params.nextStatus === 'cancelled' && current.linkedOrderId) {
      const orderRef = doc(db, 'orders', current.linkedOrderId);
      const orderSnap = await getDoc(orderRef);
      perfTrackRead('orders/webCancelLookup', 1);
      if (orderSnap.exists()) {
        const linkedOrder = { id: orderSnap.id, ...(orderSnap.data() as Omit<Order, 'id'>) } as Order;
        const oldOrderStatus = linkedOrder.status;
        if (oldOrderStatus !== 'Returned/Cancelled') {
          const nowCancel = Date.now();
          const cancelledOrder: Order = {
            ...linkedOrder,
            status: 'Returned/Cancelled',
            statusHistory: [
              ...(Array.isArray(linkedOrder.statusHistory) ? linkedOrder.statusHistory : []),
              {
                status: 'Returned/Cancelled',
                timestamp: nowCancel,
                changedBy: params.actor.name,
              },
            ],
            notes: [linkedOrder.notes, `Website Order বাতিল: ${cleanNote}`]
              .filter(Boolean)
              .join(' | '),
          };
          await updateOrderAndHandleStock(
            current.linkedOrderId,
            cancelledOrder,
            oldOrderStatus,
            params.actor.uid,
            params.actor.name
          );
        }
      }
    }

    let updated: WebOrder | null = null;
    await runTransaction(db, async (txn) => {
      const freshSnap = await txn.get(webOrderRef);
      if (!freshSnap.exists()) {
        throw new Error('ওয়েব অর্ডারটি পাওয়া যায়নি।');
      }
      const fresh = normalizeWebOrderDoc(freshSnap.id, freshSnap.data() as Record<string, any>);
      validateWebOrderStatusTransition({
        currentStatus: fresh.status,
        nextStatus: params.nextStatus,
        adminNote: cleanNote,
        viaConfirmFunction: false,
      });

      const now = Date.now();
      const patch: Record<string, any> = {
        status: params.nextStatus,
        updatedAt: now,
        updatedBy: params.actor.uid,
      };
      if (cleanNote) {
        patch.adminNote = cleanNote;
      }
      txn.update(webOrderRef, sanitizeData(patch));
      updated = { ...fresh, ...patch };
    });

    perfTrackWrite('web_orders/updateStatus', 1);
    updateCachedOrderPatch(updated!);
    return updated!;
  });
}

/**
 * Sets `paymentStatus` on a non-COD web order (strictly rules-allowed keys only).
 */
export async function setPaymentStatus(params: {
  webOrderId: string;
  paymentStatus: WebOrderPaymentVerificationStatus;
  actor: WebOrderActor;
}): Promise<WebOrder> {
  const webOrderId = String(params.webOrderId || '').trim();
  if (!webOrderId) {
    throw new Error('অবৈধ Website Order ID।');
  }

  return paymentLock.run(webOrderId, async () => {
    const webOrderRef = doc(db, WEB_ORDERS_COLLECTION, webOrderId);
    let updated: WebOrder | null = null;

    await runTransaction(db, async (txn) => {
      const snap = await txn.get(webOrderRef);
      if (!snap.exists()) {
        throw new Error('ওয়েব অর্ডারটি পাওয়া যায়নি।');
      }
      const current = normalizeWebOrderDoc(snap.id, snap.data() as Record<string, any>);
      const validated = validatePaymentVerificationAllowed(current, params.paymentStatus);
      const now = Date.now();
      const patch = {
        paymentStatus: validated,
        updatedAt: now,
        updatedBy: params.actor.uid,
      };
      txn.update(webOrderRef, sanitizeData(patch));
      updated = { ...current, ...patch };
    });

    perfTrackWrite('web_orders/setPaymentStatus', 1);
    updateCachedOrderPatch(updated!);
    return updated!;
  });
}
