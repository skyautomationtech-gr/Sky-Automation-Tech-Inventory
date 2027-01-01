import {
  collection,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  where,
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
  upsertProductInCaches,
} from './db';
import {
  readDashboardInventoryInTxn,
  readDashboardSalesPeriodInTxn,
  writeDashboardInventoryDeltaInTxn,
  writeDashboardSalesPeriodDeltaInTxn,
  type ProductChangePair,
} from './dashboardSummary';
import { roundMoney2 } from '../finance/format';
import { getDhakaIsoDate } from '../utils/dhakaDate';
import { isLegacySatCode, normalizeSubBrandCode } from '../utils/subBrands';
import {
  runWithNonBlockingStaffCatalogMirror,
  updateStaffCatalogStockInTxn,
} from '../utils/staffCatalog';
import { maybeSchedulePublicCatalogRebuildOnProductChange } from '../utils/publicCatalog';
import {
  STAFF_ORDERS_COLLECTION,
  STAFF_ORDERS_QUERY_LIMIT,
  STAFF_STATS_COLLECTION,
  ViewerOrderValidationError,
  buildViewerOrderNotes,
  computeStaffOrderTotal,
  formatViewerOrderAddress,
  getStaffStatsDocId,
  validateViewerOrderItemsAgainstProducts,
  type ConfirmViewerOrderActor,
  type ConfirmViewerOrderEdits,
  type ConfirmViewerOrderResult,
} from '../utils/viewerOrders';
import { perfTrackRead, perfTrackWrite } from '../utils/perfLogger';
import type {
  Invoice,
  Order,
  Product,
  StaffOrder,
  StaffOrderStatus,
  StockLog,
  Variant,
} from '../types';

function normalizeStaffOrderDoc(id: string, data: Record<string, any>): StaffOrder {
  return {
    ...(data as Omit<StaffOrder, 'id'>),
    id,
    status: (data.status || 'submitted') as StaffOrderStatus,
    createdBy: String(data.createdBy || ''),
    createdByName: String(data.createdByName || 'Staff'),
    createdAt: Number(data.createdAt) || 0,
    subBrand: String(data.subBrand || ''),
    customer: {
      name: String(data.customer?.name || ''),
      phone: String(data.customer?.phone || ''),
      address: String(data.customer?.address || ''),
      ...(data.customer?.area ? { area: String(data.customer.area) } : {}),
      ...(data.customer?.district ? { district: String(data.customer.district) } : {}),
    },
    items: Array.isArray(data.items)
      ? data.items.map((it: any) => ({
          productId: String(it?.productId || ''),
          variantId: String(it?.variantId || ''),
          name: String(it?.name || ''),
          sku: String(it?.sku || ''),
          qty: Number(it?.qty) || 0,
          unitPrice: Number(it?.unitPrice) || 0,
        }))
      : [],
    ...(data.deliveryCharge !== undefined ? { deliveryCharge: Number(data.deliveryCharge) || 0 } : {}),
    ...(data.discount !== undefined ? { discount: Number(data.discount) || 0 } : {}),
    ...(typeof data.note === 'string' && data.note ? { note: data.note } : {}),
    ...(data.advanceClaim && typeof data.advanceClaim === 'object'
      ? {
          advanceClaim: {
            amount: Number(data.advanceClaim.amount) || 0,
            method: String(data.advanceClaim.method || ''),
            ...(data.advanceClaim.reference ? { reference: String(data.advanceClaim.reference) } : {}),
          },
        }
      : {}),
  };
}

/**
 * Bounded one-time query for Admin Viewer Orders inbox (max 50 docs, no live listener).
 * Falls back to unordered status query + client sort if composite index is not yet deployed.
 */
export async function getStaffOrdersByStatus(
  status: 'submitted' | 'confirmed' | 'rejected'
): Promise<StaffOrder[]> {
  const colRef = collection(db, STAFF_ORDERS_COLLECTION);
  let snap;
  try {
    const q = query(
      colRef,
      where('status', '==', status),
      orderBy('createdAt', 'desc'),
      limit(STAFF_ORDERS_QUERY_LIMIT)
    );
    snap = await getDocs(q);
  } catch (err: any) {
    const code = String(err?.code || '').toLowerCase();
    const msg = String(err?.message || '').toLowerCase();
    if (code === 'failed-precondition' || msg.includes('index')) {
      const fallbackQ = query(
        colRef,
        where('status', '==', status),
        limit(STAFF_ORDERS_QUERY_LIMIT)
      );
      snap = await getDocs(fallbackQ);
    } else {
      throw err;
    }
  }
  perfTrackRead(`staff_orders/list:${status}`, snap.size || 1);
  const rows = snap.docs.map((d) => normalizeStaffOrderDoc(d.id, d.data() as Record<string, any>));
  rows.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return rows;
}

/**
 * One-time batched read of real `products/{id}` documents ONLY when Admin inspects an order detail.
 * Uses `where(documentId(), 'in', chunk)` (max 30 IDs per query — matches max items per Viewer order).
 * Never reads `staff_catalog`.
 */
export async function fetchRealProductsForViewerOrder(
  productIds: ReadonlyArray<string>
): Promise<Record<string, Product | null>> {
  const uniqueIds = Array.from(
    new Set(productIds.map((id) => String(id || '').trim()).filter(Boolean))
  );
  const result: Record<string, Product | null> = {};
  for (const pid of uniqueIds) {
    result[pid] = null;
  }
  if (uniqueIds.length === 0) return result;

  const CHUNK_SIZE = 30;
  let readsCount = 0;
  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
    const snap = await getDocs(
      query(collection(db, 'products'), where(documentId(), 'in', chunk), limit(chunk.length))
    );
    readsCount += snap.size || 1;
    snap.docs.forEach((docSnap) => {
      result[docSnap.id] = normalizeProduct(docSnap.id, docSnap.data());
    });
  }
  perfTrackRead('products/viewerOrderDetail', readsCount);
  return result;
}

async function findExistingCustomerIdByPhone(rawPhone: string): Promise<string | null> {
  const cleanPhone = String(rawPhone || '').trim();
  if (!cleanPhone) return null;
  try {
    const snap = await getDocs(
      query(collection(db, 'customers'), where('phone', '==', cleanPhone), limit(1))
    );
    perfTrackRead('customers/viewerOrderLookup', snap.size || 1);
    if (!snap.empty) return snap.docs[0].id;
    return null;
  } catch {
    return null;
  }
}

/**
 * Confirms a Viewer order in a SINGLE atomic Firestore transaction:
 *  - Re-reads `staff_orders/{id}` for idempotency (`status === 'confirmed'` -> no writes)
 *  - Re-reads REAL `products/{id}` docs (NEVER `staff_catalog`)
 *  - Validates every item: approved & not archived, stock >= qty, lastPrice set & unitPrice >= lastPrice
 *  - Zero writes if ANY check fails
 *  - Reuses `allocateInvoiceNumberInTxn`, `getNextCustomerId`, `computeAvailableStockStatus`,
 *    `writeDashboardInventoryDeltaInTxn`, `writeDashboardSalesPeriodDeltaInTxn`, and `updateStaffCatalogStockInTxn`
 *  - Records ZERO payment entries and ZERO `fin_*` postings (`advanceClaim` stays unverified metadata only)
 *  - Sets `staff_orders/{id}` to `'confirmed'` and increments `staff_stats/{uid}_{yyyy-MM}`
 */
export async function confirmViewerOrder(params: {
  staffOrderId: string;
  actor: ConfirmViewerOrderActor;
  edits?: ConfirmViewerOrderEdits;
}): Promise<ConfirmViewerOrderResult> {
  const staffOrderId = String(params.staffOrderId || '').trim();
  if (!staffOrderId) {
    throw new Error('অবৈধ Viewer Order ID।');
  }

  // Optional 1-read pre-lookup by phone so customer upsert stays inside the single transaction
  let preCustomerPhone = '';
  let matchedCustomerId: string | null = null;
  try {
    const preSnap = await getDoc(doc(db, STAFF_ORDERS_COLLECTION, staffOrderId));
    perfTrackRead('staff_orders/preConfirm', 1);
    if (preSnap.exists()) {
      const preData = normalizeStaffOrderDoc(preSnap.id, preSnap.data() as Record<string, any>);
      if (preData.status === 'confirmed') {
        return {
          status: 'already_confirmed',
          orderId: preData.orderId || '',
          staffOrder: preData,
        };
      }
      preCustomerPhone = preData.customer.phone;
      if (preCustomerPhone) {
        matchedCustomerId = await findExistingCustomerIdByPhone(preCustomerPhone);
      }
    }
  } catch {
    // Let transaction surface authoritative error
  }

  let result: ConfirmViewerOrderResult = {
    status: 'confirmed',
    orderId: '',
  };
  let createdOrderForCache: Order | null = null;
  const updatedProductsForCache: Product[] = [];
  const publicCatalogChanges: ProductChangePair[] = [];

  await runWithNonBlockingStaffCatalogMirror('confirmViewerOrder', (includeMirror) =>
    runTransaction(db, async (txn) => {
      // Reset captured variables on retry
      createdOrderForCache = null;
      updatedProductsForCache.length = 0;
      publicCatalogChanges.length = 0;

      const now = Date.now();
      const orderDate = getDhakaIsoDate(new Date(now));
      const staffOrderRef = doc(db, STAFF_ORDERS_COLLECTION, staffOrderId);
      const staffOrderSnap = await txn.get(staffOrderRef);

      if (!staffOrderSnap.exists()) {
        throw new Error('Viewer অর্ডারটি পাওয়া যায়নি।');
      }
      const staffOrder = normalizeStaffOrderDoc(
        staffOrderSnap.id,
        staffOrderSnap.data() as Record<string, any>
      );

      // Idempotency guard — zero writes if already confirmed
      if (staffOrder.status === 'confirmed') {
        result = {
          status: 'already_confirmed',
          orderId: staffOrder.orderId || '',
          staffOrder,
        };
        return;
      }
      if (staffOrder.status !== 'submitted') {
        throw new Error(`এই অর্ডারটি Confirm করা যাবে না (বর্তমান অবস্থা: ${staffOrder.status})।`);
      }

      const subBrand = normalizeSubBrandCode(staffOrder.subBrand);
      if (!subBrand || isLegacySatCode(subBrand)) {
        throw new Error(
          'Parent company (SAT) থেকে অর্ডার Confirm করা যায় না। বৈধ বিক্রয়কারী সাব-ব্র্যান্ড থাকতে হবে।'
        );
      }

      const effectiveItems =
        params.edits?.items && Array.isArray(params.edits.items)
          ? params.edits.items
          : staffOrder.items;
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

      const uniqueProductIds = Array.from(
        new Set(effectiveItems.map((it) => String(it.productId || '').trim()).filter(Boolean))
      );
      const statId = getStaffStatsDocId(staffOrder.createdBy, now);

      // --- ALL READS FIRST (real products docs, settings, counters, customer, dashboard summary, staff_stats) ---
      const companySettingsRef = doc(db, 'settings', 'company');
      const subBrandRef = doc(db, 'subBrands', subBrand);
      const countersRef = doc(db, 'settings', 'invoiceCounters');
      const staffStatsRef = doc(db, STAFF_STATS_COLLECTION, statId);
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
        staffStatsSnap,
        existingCustomerSnap,
      ] = await Promise.all([
        Promise.all(uniqueProductIds.map((pid) => txn.get(doc(db, 'products', pid)))),
        txn.get(companySettingsRef),
        txn.get(subBrandRef),
        txn.get(countersRef),
        readDashboardInventoryInTxn(txn),
        readDashboardSalesPeriodInTxn(txn, orderDate),
        txn.get(staffStatsRef),
        existingCustomerRef ? txn.get(existingCustomerRef) : Promise.resolve(null),
      ]);

      const productsById = new Map<string, Product | null>();
      uniqueProductIds.forEach((pid, idx) => {
        const snap = productSnaps[idx];
        productsById.set(pid, snap && snap.exists() ? normalizeProduct(snap.id, snap.data()) : null);
      });

      const validation = validateViewerOrderItemsAgainstProducts(effectiveItems, productsById);
      if (!validation.valid) {
        const summary = validation.issues[0]?.reason || 'আইটেম যাচাই ব্যর্থ হয়েছে।';
        throw new ViewerOrderValidationError(summary, validation.issues);
      }

      const confirmedItems = validation.resolvedItems.map((r) => r.item);
      const orderItems = validation.resolvedItems.map((r) => r.orderItem);
      const totalAmount = computeStaffOrderTotal(confirmedItems, effectiveDelivery, effectiveDiscount);

      // Determine whether existing customer matched
      const hasValidExistingCustomer =
        Boolean(existingCustomerSnap && existingCustomerSnap.exists()) &&
        String(existingCustomerSnap?.data()?.phone || '').trim() === staffOrder.customer.phone.trim();

      // If creating a new customer, call getNextCustomerId(txn) FIRST so its txn.get(customerCounter)
      // completes strictly BEFORE any other txn.set/txn.update calls.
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
          name: staffOrder.customer.name.trim() || 'Unknown',
          phone: staffOrder.customer.phone.trim(),
          address: formatViewerOrderAddress(staffOrder),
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

      // 2. Invoice number allocation (reuses exact existing settings/invoiceCounters logic)
      const { prefix, invoiceNum } = allocateInvoiceNumberInTxn(
        txn,
        subBrand,
        companySettingsSnap,
        subBrandSnap,
        countersSnap
      );

      // 3. Stock deduction + stockLogs + dashboard_summary/inventory + staff_catalog stock-only mirror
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
            reason: 'Sale',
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
        const reservedQty = updatedVariants.reduce((sum, v) => sum + (Number(v.reservedQty) || 0), 0);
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
          const changePair: ProductChangePair = {
            productId: pid,
            oldProduct: origProd,
            newProduct: nextProd,
          };
          dashInvChanges.push(changePair);
          publicCatalogChanges.push(changePair);
        }
        updatedProductsForCache.push(nextProd);
      });
      if (dashInvChanges.length > 0) {
        writeDashboardInventoryDeltaInTxn(txn, dashInvSummary, dashInvChanges, params.actor.uid, now);
      }

      // 4. Create Order (NO paymentHistory, amountPaid=0, ZERO fin_* writes!)
      const invoiceId = `INV-${now}-${Math.random().toString(36).slice(2, 11)}`;
      const courier = params.edits?.courier || 'Hand to Hand';
      const orderPayload: Omit<Order, 'id'> = {
        customerId: finalCustomerId,
        customerName: staffOrder.customer.name.trim() || 'Unknown',
        customerPhone: staffOrder.customer.phone.trim() || 'No Phone',
        subBrand,
        subBrandId: subBrand,
        salesChannel: 'Direct/WhatsApp',
        items: orderItems,
        discountAmount: effectiveDiscount,
        shippingCharge: effectiveDelivery,
        totalAmount,
        courier,
        courierTrackingNumber: '',
        paymentMethod: 'Cash',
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
        deliveryAddress: formatViewerOrderAddress(staffOrder),
        notes: buildViewerOrderNotes(staffOrder.note, staffOrder.advanceClaim),
        createdBy: params.actor.name,
        createdAt: now,
        invoiceId,
        source: 'viewer',
        viewerOrderId: staffOrder.id,
        soldBy: {
          uid: staffOrder.createdBy,
          name: staffOrder.createdByName,
        },
        ...(staffOrder.advanceClaim ? { advanceClaim: staffOrder.advanceClaim } : {}),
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

      // 5. Create Invoice (same numbering/prefix scheme as generateInvoiceForOrder)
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
        discountAmount: effectiveDiscount,
        shippingCharge: effectiveDelivery,
        totalAmount,
        amountPaid: 0,
        amountDue: totalAmount,
        paymentStatus: 'Due',
        courier,
        courierTrackingNumber: '',
        generatedAt: now,
        generatedBy: params.actor.uid,
        voided: false,
        source: 'viewer',
      };
      txn.set(doc(db, 'invoices', invoiceId), sanitizeData(invoiceData));

      // 6. Update staff_orders/{id} -> confirmed (strict allowed keys only)
      const staffOrderPatch: Record<string, any> = {
        status: 'confirmed',
        confirmedBy: params.actor.uid,
        confirmedAt: now,
        orderId,
        updatedAt: now,
        items: confirmedItems,
        deliveryCharge: effectiveDelivery,
        discount: effectiveDiscount,
      };
      txn.update(staffOrderRef, sanitizeData(staffOrderPatch));

      // 7. Update staff_stats/{uid}_{yyyy-MM} (strictly orders, revenue, updatedAt)
      const prevStatsData = staffStatsSnap && staffStatsSnap.exists() ? staffStatsSnap.data() || {} : {};
      txn.set(staffStatsRef, {
        orders: (Number(prevStatsData.orders) || 0) + 1,
        revenue: roundMoney2((Number(prevStatsData.revenue) || 0) + totalAmount),
        updatedAt: now,
      });

      createdOrderForCache = { id: orderId, ...orderPayload };
      result = {
        status: 'confirmed',
        orderId,
        invoiceId,
        invoiceNumber: invoiceNum,
        totalAmount,
        staffOrder: { ...staffOrder, ...staffOrderPatch } as StaffOrder,
      };
    })
  );

  if (result.status === 'confirmed') {
    perfTrackWrite('viewerOrders/confirm', 1);
    invalidateOrderFlowCaches(createdOrderForCache);
    updatedProductsForCache.forEach((p) => {
      upsertProductInCaches(p);
      invalidateProductStockHistoryCache(p.id);
    });
    publicCatalogChanges.forEach((chg) => {
      maybeSchedulePublicCatalogRebuildOnProductChange(
        chg.oldProduct,
        chg.newProduct,
        'confirmViewerOrder'
      );
    });
  }
  return result;
}

/**
 * Rejects a submitted Viewer order (mandatory reason).
 * Does NOT touch stock, orders, invoices, or staff_stats.
 */
export async function rejectViewerOrder(params: {
  staffOrderId: string;
  actor: ConfirmViewerOrderActor;
  reason: string;
}): Promise<StaffOrder> {
  const cleanReason = String(params.reason || '').trim();
  if (!cleanReason) {
    throw new Error('Reject করার কারণ লেখা বাধ্যতামূলক।');
  }
  const staffOrderRef = doc(db, STAFF_ORDERS_COLLECTION, params.staffOrderId);
  let updated: StaffOrder | null = null;

  await runTransaction(db, async (txn) => {
    const snap = await txn.get(staffOrderRef);
    if (!snap.exists()) {
      throw new Error('Viewer অর্ডারটি পাওয়া যায়নি।');
    }
    const current = normalizeStaffOrderDoc(snap.id, snap.data() as Record<string, any>);
    if (current.status !== 'submitted') {
      throw new Error(`এই অর্ডারটি Reject করা যাবে না (বর্তমান অবস্থা: ${current.status})।`);
    }
    const now = Date.now();
    const patch = {
      status: 'rejected' as const,
      rejectReason: cleanReason,
      confirmedBy: params.actor.uid,
      confirmedAt: now,
      updatedAt: now,
    };
    txn.update(staffOrderRef, sanitizeData(patch));
    updated = { ...current, ...patch };
  });

  perfTrackWrite('viewerOrders/reject', 1);
  return updated!;
}
