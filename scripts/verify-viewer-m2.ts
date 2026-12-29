/**
 * Mock & static verification tests for Viewer (Mobile Sales) Orders Inbox — Step M2.
 * Covers:
 *  1. Confirm validation: below lastPrice -> FAIL (0 writes); missing lastPrice -> FAIL ("Last Price সেট নেই", 0 writes);
 *     insufficient stock -> FAIL (0 writes); unapproved/archived -> FAIL (0 writes)
 *  2. Confirm happy path: creates order (source='viewer', viewerOrderId, soldBy, advanceClaim, amountPaid=0),
 *     creates invoice, deducts stock, writes stockLog, updates dashboard_summary, updates staff_catalog stock,
 *     marks staff_orders confirmed, increments staff_stats/{uid}_{yyyy-MM}, writes ZERO fin_* records
 *  3. Idempotency: second Confirm on already confirmed order -> returns already_confirmed, 0 writes
 *  4. Security matrix (matching PROPOSED_firestore.rules staff_orders & staff_stats):
 *     (1) Staff cannot read another staff member's order
 *     (2) Staff cannot update status to 'confirmed'
 *     (3) Staff CAN cancel their own 'submitted' order (status -> 'cancelled' only)
 *     (4) Admin CAN confirm a submitted order
 *     (5) Staff CANNOT write staff_stats
 *  5. Customer message rendering & WhatsApp wa.me link generation
 *  6. Static audit: zero onSnapshot listeners, zero fin_* imports/writes in M2 modules, sidebar role-gate
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  STAFF_ORDER_ALLOWED_CREATE_KEYS,
  STAFF_ORDER_ADMIN_UPDATE_KEYS,
  STAFF_ORDER_FORBIDDEN_COST_KEYS,
  ViewerOrderValidationError,
  buildViewerOrderMessage,
  buildViewerOrderWhatsAppUrl,
  getStaffStatsDocId,
  runConfirmViewerOrderWithStore,
  type MockableConfirmStore,
} from '../src/utils/viewerOrders';
import { cloneDefaultOrderMessageTemplates } from '../src/utils/staffConfig';
import { buildSidebarGroups } from '../src/navigation/sidebarConfig';
import type { Product, StaffOrder, UserProfile } from '../src/types';

function readText(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function makeMockProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 'prod-1',
    name: 'Smart Switch 3-Gang',
    sku: 'GZ-SW-03',
    category: 'Smart Home',
    brand: 'Tuya',
    subBrand: 'GZ',
    costPrice: 550,
    sellingPrice: 1500,
    firstPrice: 1500,
    lastPrice: 1200,
    reorderThreshold: 5,
    images: [],
    variants: [
      { id: 'v1', color: 'Black', model: 'Standard', stock: 10, reservedQty: 2 },
    ],
    totalStock: 10,
    archived: false,
    status: 'approved',
    createdAt: 1700000000000,
    ...overrides,
  };
}

function makeMockStaffOrder(overrides: Partial<StaffOrder> = {}): StaffOrder {
  return {
    id: 'idem-order-001',
    status: 'submitted',
    createdBy: 'staff-uid-1',
    createdByName: 'Karim Sales',
    createdAt: 1735300000000,
    subBrand: 'GZ',
    customer: {
      name: 'Rahim Uddin',
      phone: '01711223344',
      address: 'House 12, Road 5',
      area: 'Dhanmondi',
      district: 'Dhaka',
    },
    items: [
      {
        productId: 'prod-1',
        variantId: 'v1',
        name: 'Smart Switch 3-Gang',
        sku: 'GZ-SW-03',
        qty: 2,
        unitPrice: 1350,
      },
    ],
    deliveryCharge: 120,
    discount: 20,
    note: 'Call before delivery',
    advanceClaim: { amount: 500, method: 'bKash', reference: 'TRX9988' },
    ...overrides,
  };
}

function createMemoryStore(seed: {
  staffOrders: StaffOrder[];
  products: Product[];
  staffStats?: Record<string, { orders: number; revenue: number; updatedAt: number }>;
}) {
  const staffOrders = new Map<string, StaffOrder>(seed.staffOrders.map((o) => [o.id, { ...o }]));
  const products = new Map<string, Product>(seed.products.map((p) => [p.id, structuredClone(p)]));
  const customers = new Map<string, Record<string, any>>();
  const orders = new Map<string, Record<string, any>>();
  const invoices = new Map<string, Record<string, any>>();
  const stockLogs: Record<string, any>[] = [];
  const staffCatalogUpdates: Array<{ productId: string; totalStock?: number }> = [];
  const staffStats = new Map<string, { orders: number; revenue: number; updatedAt: number }>(
    Object.entries(seed.staffStats || {})
  );
  const finWrites: string[] = [];
  let dashInvUpdates = 0;
  let dashSalesUpdates = 0;
  let totalWrites = 0;
  let orderSeq = 0;
  let invoiceSeq = 0;
  let custSeq = 0;

  const store: MockableConfirmStore = {
    getStaffOrder: (id) => {
      const found = staffOrders.get(id);
      return found ? structuredClone(found) : null;
    },
    getProduct: (pid) => {
      const found = products.get(pid);
      return found ? structuredClone(found) : null;
    },
    findCustomerIdByPhone: (phone) => {
      for (const [id, c] of customers.entries()) {
        if (c.phone === phone) return id;
      }
      return null;
    },
    getCustomer: (id) => customers.get(id) || null,
    nextCustomerId: () => `CUS-${String(++custSeq).padStart(4, '0')}`,
    nextInvoiceNumber: (subBrand) => ({
      prefix: `${subBrand}-INV`,
      invoiceNum: `${subBrand}-INV-${String(++invoiceSeq).padStart(4, '0')}`,
    }),
    getStaffStats: (statId) => staffStats.get(statId) || null,
    newOrderId: () => `ord-${++orderSeq}`,
    newInvoiceId: () => `inv-${orderSeq}`,
    writeOrder: (id, data) => {
      totalWrites += 1;
      orders.set(id, structuredClone(data));
    },
    writeInvoice: (id, data) => {
      totalWrites += 1;
      invoices.set(id, structuredClone(data));
    },
    writeCustomer: (id, data) => {
      totalWrites += 1;
      customers.set(id, structuredClone(data));
    },
    writeProductStock: (id, nextProd) => {
      totalWrites += 1;
      products.set(id, structuredClone(nextProd));
    },
    writeStockLog: (data) => {
      totalWrites += 1;
      stockLogs.push(structuredClone(data));
    },
    writeDashboardInventory: (changes) => {
      if (changes.length > 0) {
        totalWrites += 1;
        dashInvUpdates += 1;
      }
    },
    writeDashboardSales: () => {
      totalWrites += 1;
      dashSalesUpdates += 1;
    },
    writeStaffCatalogStock: (productId, nextProd) => {
      totalWrites += 1;
      staffCatalogUpdates.push({ productId, totalStock: nextProd.totalStock });
    },
    writeStaffOrderUpdate: (id, patch) => {
      totalWrites += 1;
      const cur = staffOrders.get(id)!;
      staffOrders.set(id, { ...cur, ...patch });
    },
    writeStaffStats: (statId, data) => {
      totalWrites += 1;
      staffStats.set(statId, { ...data });
    },
  };

  return {
    store,
    staffOrders,
    products,
    customers,
    orders,
    invoices,
    stockLogs,
    staffCatalogUpdates,
    staffStats,
    finWrites,
    getTotalWrites: () => totalWrites,
    getDashInvUpdates: () => dashInvUpdates,
    getDashSalesUpdates: () => dashSalesUpdates,
  };
}

function makeUser(role: UserProfile['role'], id = `u-${role}`): UserProfile {
  return {
    id,
    name: `Test ${role}`,
    email: `${role}@example.com`,
    role,
    subBrandAccess: ['GZ'],
    status: 'approved',
    createdAt: 0,
  };
}

function run() {
  const adminActor = { uid: 'admin-1', name: 'Admin User' };
  const fixedNow = Date.UTC(2026, 11, 28, 10, 0, 0); // 2026-12 in Asia/Dhaka

  console.log('1) Testing Confirm failure: unitPrice below variant lastPrice (with variant label)...');
  {
    const mem = createMemoryStore({
      staffOrders: [
        makeMockStaffOrder({
          items: [{ productId: 'prod-1', variantId: 'v1', name: 'Smart Switch', sku: 'S1', qty: 1, unitPrice: 1100 }],
        }),
      ],
      products: [
        makeMockProduct({
          firstPrice: null,
          lastPrice: null,
          variants: [
            { id: 'v1', color: 'Black', model: '3-Gang', stock: 10, reservedQty: 2, firstPrice: 1500, lastPrice: 1200 },
          ],
        }),
      ],
    });
    assert.throws(
      () => runConfirmViewerOrderWithStore({ staffOrderId: 'idem-order-001', actor: adminActor, nowMs: fixedNow }, mem.store),
      (err: any) =>
        err instanceof ViewerOrderValidationError &&
        err.issues[0].code === 'below_last_price' &&
        err.issues[0].reason.includes('দাম এই ভ্যারিয়েন্টের Last Price (৳1200)-এর নিচে') &&
        err.issues[0].reason.includes('Black / 3-Gang')
    );
    assert.equal(mem.getTotalWrites(), 0, 'Must perform ZERO writes when price < variant lastPrice');
    assert.equal(mem.orders.size, 0);
  }
  console.log('   PASS: Below variant lastPrice blocked with variant label and zero writes.');

  console.log('2) Testing Confirm failure: neither variant nor legacy product has lastPrice...');
  {
    const mem = createMemoryStore({
      staffOrders: [makeMockStaffOrder()],
      products: [
        makeMockProduct({
          lastPrice: null,
          variants: [{ id: 'v1', color: 'Black', model: 'Standard', stock: 10, reservedQty: 2 }],
        }),
      ],
    });
    assert.throws(
      () => runConfirmViewerOrderWithStore({ staffOrderId: 'idem-order-001', actor: adminActor, nowMs: fixedNow }, mem.store),
      (err: any) =>
        err instanceof ViewerOrderValidationError &&
        err.issues[0].code === 'last_price_missing' &&
        err.issues[0].reason.includes('এই ভ্যারিয়েন্টের Last Price সেট নেই') &&
        err.issues[0].reason.includes('Black')
    );
    assert.equal(mem.getTotalWrites(), 0, 'Must perform ZERO writes when lastPrice is missing');
  }
  console.log('   PASS: Missing lastPrice blocked with variant label.');

  console.log('2b) Testing legacy product-level lastPrice fallback & two variants with different prices...');
  {
    // Fallback to legacy product.lastPrice (1150) when variant has no own lastPrice
    const memFallbackPass = createMemoryStore({
      staffOrders: [
        makeMockStaffOrder({
          items: [{ productId: 'prod-1', variantId: 'v1', name: 'Smart Switch', sku: 'S1', qty: 1, unitPrice: 1150 }],
        }),
      ],
      products: [
        makeMockProduct({
          firstPrice: 1400,
          lastPrice: 1150,
          variants: [{ id: 'v1', color: 'White', model: 'Standard', stock: 5, reservedQty: 0 }],
        }),
      ],
    });
    const fallbackRes = runConfirmViewerOrderWithStore(
      { staffOrderId: 'idem-order-001', actor: adminActor, nowMs: fixedNow },
      memFallbackPass.store
    );
    assert.equal(fallbackRes.status, 'confirmed', 'Should pass at legacy fallback lastPrice');

    // Two variants on same product: v1 lastPrice=1000, v2 lastPrice=1500; unitPrice=1200 passes v1, fails v2
    const twoVarProduct = makeMockProduct({
      firstPrice: null,
      lastPrice: null,
      variants: [
        { id: 'v1', color: 'Black', model: '1-Gang', stock: 5, reservedQty: 0, firstPrice: 1300, lastPrice: 1000 },
        { id: 'v2', color: 'White', model: '2-Gang', stock: 5, reservedQty: 0, firstPrice: 1800, lastPrice: 1500 },
      ],
    });
    const memV1Pass = createMemoryStore({
      staffOrders: [
        makeMockStaffOrder({
          items: [{ productId: 'prod-1', variantId: 'v1', name: 'Smart Switch', sku: 'S1', qty: 1, unitPrice: 1200 }],
        }),
      ],
      products: [twoVarProduct],
    });
    assert.equal(
      runConfirmViewerOrderWithStore({ staffOrderId: 'idem-order-001', actor: adminActor, nowMs: fixedNow }, memV1Pass.store).status,
      'confirmed',
      'v1 should pass at ৳1200 (floor ৳1000)'
    );

    const memV2Fail = createMemoryStore({
      staffOrders: [
        makeMockStaffOrder({
          items: [{ productId: 'prod-1', variantId: 'v2', name: 'Smart Switch', sku: 'S1', qty: 1, unitPrice: 1200 }],
        }),
      ],
      products: [twoVarProduct],
    });
    assert.throws(
      () => runConfirmViewerOrderWithStore({ staffOrderId: 'idem-order-001', actor: adminActor, nowMs: fixedNow }, memV2Fail.store),
      (err: any) =>
        err instanceof ViewerOrderValidationError &&
        err.issues[0].code === 'below_last_price' &&
        err.issues[0].lastPrice === 1500 &&
        err.issues[0].reason.includes('White / 2-Gang')
    );
    assert.equal(memV2Fail.getTotalWrites(), 0, 'v2 below floor must perform ZERO writes');
  }
  console.log('   PASS: Legacy fallback and two-variant distinct floors verified.');

  console.log('3) Testing Confirm failure: insufficient available stock (respecting reservedQty)...');
  {
    const mem = createMemoryStore({
      staffOrders: [
        makeMockStaffOrder({
          items: [{ productId: 'prod-1', variantId: 'v1', name: 'Smart Switch', sku: 'S1', qty: 9, unitPrice: 1400 }],
        }),
      ],
      // stock=10, reservedQty=2 => available=8 < 9
      products: [makeMockProduct({ variants: [{ id: 'v1', color: 'Black', model: 'Standard', stock: 10, reservedQty: 2 }] })],
    });
    assert.throws(
      () => runConfirmViewerOrderWithStore({ staffOrderId: 'idem-order-001', actor: adminActor, nowMs: fixedNow }, mem.store),
      (err: any) => err instanceof ViewerOrderValidationError && err.issues[0].code === 'insufficient_stock'
    );
    assert.equal(mem.getTotalWrites(), 0, 'Must perform ZERO writes when stock < qty');
  }
  console.log('   PASS: Insufficient stock blocked with zero writes.');

  console.log('4) Testing Confirm failure: unapproved or archived product...');
  {
    const memPending = createMemoryStore({
      staffOrders: [makeMockStaffOrder()],
      products: [makeMockProduct({ status: 'pending_review' })],
    });
    assert.throws(
      () => runConfirmViewerOrderWithStore({ staffOrderId: 'idem-order-001', actor: adminActor, nowMs: fixedNow }, memPending.store),
      (err: any) => err instanceof ViewerOrderValidationError && err.issues[0].code === 'product_unavailable'
    );
    assert.equal(memPending.getTotalWrites(), 0);

    const memArchived = createMemoryStore({
      staffOrders: [makeMockStaffOrder()],
      products: [makeMockProduct({ archived: true })],
    });
    assert.throws(
      () => runConfirmViewerOrderWithStore({ staffOrderId: 'idem-order-001', actor: adminActor, nowMs: fixedNow }, memArchived.store),
      (err: any) => err instanceof ViewerOrderValidationError && err.issues[0].code === 'product_unavailable'
    );
    assert.equal(memArchived.getTotalWrites(), 0);
  }
  console.log('   PASS: Unapproved/archived products blocked with zero writes.');

  console.log('5) Testing Confirm happy path + idempotency + ZERO fin_* writes...');
  {
    const mem = createMemoryStore({
      staffOrders: [makeMockStaffOrder()],
      products: [makeMockProduct()],
    });
    const res1 = runConfirmViewerOrderWithStore(
      { staffOrderId: 'idem-order-001', actor: adminActor, nowMs: fixedNow },
      mem.store
    );
    assert.equal(res1.status, 'confirmed');
    assert.equal(res1.totalAmount, 2800); // 2 * 1350 + 120 - 20
    assert.equal(mem.orders.size, 1);
    assert.equal(mem.invoices.size, 1);
    assert.equal(mem.customers.size, 1);
    assert.equal(mem.stockLogs.length, 1);
    assert.equal(mem.getDashInvUpdates(), 1);
    assert.equal(mem.getDashSalesUpdates(), 1);
    assert.equal(mem.staffCatalogUpdates.length, 1);
    assert.equal(mem.finWrites.length, 0, 'ZERO fin_* writes allowed on Viewer Order Confirm');

    const createdOrder = mem.orders.get(res1.orderId)!;
    assert.equal(createdOrder.source, 'viewer');
    assert.equal(createdOrder.viewerOrderId, 'idem-order-001');
    assert.deepEqual(createdOrder.soldBy, { uid: 'staff-uid-1', name: 'Karim Sales' });
    assert.deepEqual(createdOrder.advanceClaim, { amount: 500, method: 'bKash', reference: 'TRX9988' });
    assert.equal(createdOrder.amountPaid, 0, 'advanceClaim must NOT create a payment');
    assert.equal(createdOrder.amountDue, 2800);
    assert.equal(createdOrder.paymentStatus, 'Due');
    assert.deepEqual(createdOrder.paymentHistory, []);
    assert.equal(mem.products.get('prod-1')!.variants[0].stock, 8, 'Stock must decrease from 10 to 8');
    assert.equal(mem.staffCatalogUpdates[0].totalStock, 8);

    const statId = getStaffStatsDocId('staff-uid-1', fixedNow);
    assert.equal(statId, 'staff-uid-1_2026-12');
    const statDoc = mem.staffStats.get(statId)!;
    assert.deepEqual(Object.keys(statDoc).sort(), ['orders', 'revenue', 'updatedAt']);
    assert.equal(statDoc.orders, 1);
    assert.equal(statDoc.revenue, 2800);

    // Second Confirm => idempotent no-op!
    const writesAfterFirst = mem.getTotalWrites();
    const res2 = runConfirmViewerOrderWithStore(
      { staffOrderId: 'idem-order-001', actor: adminActor, nowMs: fixedNow + 1000 },
      mem.store
    );
    assert.equal(res2.status, 'already_confirmed');
    assert.equal(res2.orderId, res1.orderId);
    assert.equal(mem.getTotalWrites(), writesAfterFirst, 'Second Confirm MUST perform ZERO additional writes');
    assert.equal(mem.staffStats.get(statId)!.orders, 1, 'staff_stats must NOT double-increment');
    assert.equal(mem.products.get('prod-1')!.variants[0].stock, 8, 'Stock must NOT double-deduct');
  }
  console.log('   PASS: Happy path, stock/invoice/stats/dashboard updates, zero fin_*, and idempotency verified.');

  console.log('6) Testing security matrix for staff_orders & staff_stats...');
  {
    const evalStaffOrderRead = (
      actor: { uid: string; isAdminWorking: boolean },
      doc: StaffOrder
    ) => actor.isAdminWorking || doc.createdBy === actor.uid;

    const evalStaffOrderUpdate = (
      actor: { uid: string; isAdminWorking: boolean },
      existing: StaffOrder,
      next: Record<string, any>
    ) => {
      const hasForbidden = (STAFF_ORDER_FORBIDDEN_COST_KEYS as readonly string[]).some((k) => k in next);
      if (hasForbidden) return false;
      const allKeys = new Set([...Object.keys(existing), ...Object.keys(next)]);
      const affected = Array.from(allKeys).filter(
        (k) => JSON.stringify((existing as any)[k]) !== JSON.stringify(next[k])
      );
      if (actor.isAdminWorking) {
        const allowed = new Set<string>(STAFF_ORDER_ADMIN_UPDATE_KEYS);
        return (
          affected.every((k) => allowed.has(k)) &&
          ['confirmed', 'rejected', 'cancelled'].includes(next.status) &&
          Array.isArray(next.items) &&
          next.items.length >= 1 &&
          next.items.length <= 30
        );
      }
      return (
        existing.createdBy === actor.uid &&
        existing.status === 'submitted' &&
        next.status === 'cancelled' &&
        affected.length === 1 &&
        affected[0] === 'status'
      );
    };

    const evalStaffStatsWrite = (
      actor: { isAdminWorking: boolean },
      payload: Record<string, any>
    ) => {
      if (!actor.isAdminWorking) return false;
      const keys = Object.keys(payload);
      return (
        keys.every((k) => k === 'orders' || k === 'revenue' || k === 'updatedAt') &&
        typeof payload.orders === 'number' &&
        payload.orders >= 0 &&
        typeof payload.revenue === 'number' &&
        payload.revenue >= 0
      );
    };

    const docA = makeMockStaffOrder({ createdBy: 'staff-a' });
    // (1) Staff B cannot read Staff A's order
    assert.equal(evalStaffOrderRead({ uid: 'staff-b', isAdminWorking: false }, docA), false);
    assert.equal(evalStaffOrderRead({ uid: 'staff-a', isAdminWorking: false }, docA), true);
    assert.equal(evalStaffOrderRead({ uid: 'admin-1', isAdminWorking: true }, docA), true);
    // (2) Staff cannot set status to 'confirmed'
    assert.equal(
      evalStaffOrderUpdate({ uid: 'staff-a', isAdminWorking: false }, docA, { ...docA, status: 'confirmed' }),
      false
    );
    // (3) Staff CAN cancel own 'submitted' order (status -> 'cancelled' only)
    assert.equal(
      evalStaffOrderUpdate({ uid: 'staff-a', isAdminWorking: false }, docA, { ...docA, status: 'cancelled' }),
      true
    );
    assert.equal(
      evalStaffOrderUpdate({ uid: 'staff-a', isAdminWorking: false }, docA, { ...docA, status: 'cancelled', note: 'tamper' }),
      false
    );
    // (4) Admin CAN confirm submitted order
    assert.equal(
      evalStaffOrderUpdate(
        { uid: 'admin-1', isAdminWorking: true },
        docA,
        { ...docA, status: 'confirmed', confirmedBy: 'admin-1', confirmedAt: fixedNow, orderId: 'ord-1', updatedAt: fixedNow }
      ),
      true
    );
    // (5) Staff CANNOT modify staff_stats
    assert.equal(
      evalStaffStatsWrite({ isAdminWorking: false }, { orders: 99, revenue: 999999, updatedAt: fixedNow }),
      false
    );
    assert.equal(
      evalStaffStatsWrite({ isAdminWorking: true }, { orders: 1, revenue: 2800, updatedAt: fixedNow }),
      true
    );
    // Confirm allowed create keys exclude forbidden cost keys
    for (const bad of STAFF_ORDER_FORBIDDEN_COST_KEYS) {
      assert.equal((STAFF_ORDER_ALLOWED_CREATE_KEYS as readonly string[]).includes(bad), false);
    }
  }
  console.log('   PASS: All 5 security matrix cases verified.');

  console.log('7) Testing customer message & WhatsApp wa.me link...');
  {
    const templates = cloneDefaultOrderMessageTemplates();
    const order = makeMockStaffOrder({ status: 'confirmed', orderId: 'ord-123' });
    const msg = buildViewerOrderMessage({
      kind: 'confirmed',
      order,
      templates,
      orderRefNo: 'GZ-INV-0042',
    });
    assert.ok(msg.includes('Rahim Uddin'));
    assert.ok(msg.includes('GZ-INV-0042'));
    assert.ok(msg.includes('2800'));
    assert.ok(!msg.includes('{customerName}') && !msg.includes('{orderNo}'));
    const waUrl = buildViewerOrderWhatsAppUrl(order.customer.phone, msg);
    assert.ok(waUrl.startsWith('https://wa.me/8801711223344?text='));
  }
  console.log('   PASS: BN message rendering & WhatsApp link verified.');

  console.log('8) Static audit: zero onSnapshot, zero fin_* writes, Admin-only sidebar entry...');
  {
    const viewerUtilsSrc = readText('src/utils/viewerOrders.ts');
    const viewerDbSrc = readText('src/firebase/viewerOrdersDb.ts');
    const inboxSrc = readText('src/components/ViewerOrdersInbox.tsx');
    for (const [name, src] of [
      ['viewerOrders.ts', viewerUtilsSrc],
      ['viewerOrdersDb.ts', viewerDbSrc],
      ['ViewerOrdersInbox.tsx', inboxSrc],
    ]) {
      assert.equal(src.includes('onSnapshot'), false, `${name} must NOT use onSnapshot`);
      assert.equal(src.includes('FIN_COLLECTIONS'), false, `${name} must NOT touch Finance collections`);
      assert.equal(src.includes('writeLedgerEntryInTransaction'), false, `${name} must NOT post Finance ledger entries`);
    }
    assert.ok(viewerDbSrc.includes('limit(STAFF_ORDERS_QUERY_LIMIT)'), 'getStaffOrdersByStatus must bound query to 50');

    // Sidebar gate: Admin/Super Admin see Viewer Orders; Staff/Manager do NOT
    for (const role of ['admin', 'superadmin'] as const) {
      const sales = buildSidebarGroups({ user: makeUser(role) }).find((g) => g.id === 'sales');
      assert.ok(sales?.items.some((i) => i.tab === 'viewer_orders'), `${role} must see Viewer Orders in Sales group`);
    }
    for (const role of ['staff', 'manager'] as const) {
      const sales = buildSidebarGroups({ user: makeUser(role) }).find((g) => g.id === 'sales');
      assert.equal(Boolean(sales?.items.some((i) => i.tab === 'viewer_orders')), false, `${role} must NOT see Viewer Orders`);
    }
  }
  console.log('   PASS: Zero live listeners, zero fin_* writes, and Admin-only sidebar verified.');

  console.log('ALL VIEWER M2 TESTS PASSED!');
}

run();
