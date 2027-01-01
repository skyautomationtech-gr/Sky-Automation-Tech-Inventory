import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ALLOWED_WEB_ORDER_TRANSITIONS,
  WEB_ORDERS_AUTO_REFRESH_MS,
  WEB_ORDERS_CACHE_TTL_MS,
  WEB_ORDERS_PAGE_LIMIT,
  WebOrderTransitionError,
  buildWebOrderInternalNotes,
  computeWebOrdersSummary,
  createAsyncKeyedLock,
  detectDuplicateTrxIds,
  formatWebOrderAddress,
  getCachedNewWebOrdersCount,
  isAmountClaimedMismatch,
  isPermissionDeniedError,
  normalizeWebOrderDoc,
  resolveWebOrderInitialPayment,
  resolveWebOrderTargetVariant,
  setCachedNewWebOrdersCount,
  subscribeWebOrdersBadge,
  validatePaymentVerificationAllowed,
  validateWebOrderItemsStock,
  validateWebOrderStatusTransition,
  validateWebOrderSubBrand,
} from '../src/utils/webOrders';
import { buildSidebarGroups } from '../src/navigation/sidebarConfig';
import type { Product, UserProfile } from '../src/types';
import type { WebOrder } from '../src/types/webStore';

let passed = 0;
let failed = 0;

async function check(label: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${label}`);
  } catch (err: any) {
    failed += 1;
    console.error(`FAIL: ${label} -> ${err?.message || err}`);
  }
}

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 'prod_1',
    name: 'Anker PowerCore 20K',
    sku: 'ANK-20K',
    brand: 'Anker',
    category: 'Power Bank',
    subBrand: 'GZ',
    sellingPrice: 3200,
    costPrice: 2400,
    reorderThreshold: 2,
    images: [],
    archived: false,
    stockStatus: 'in_stock',
    totalStock: 10,
    reservedQty: 0,
    variants: [
      {
        id: 'var_blk',
        color: 'Black',
        model: 'Standard',
        stock: 10,
        reservedQty: 2,
        sellingPrice: 3200,
        costPrice: 2450,
      },
    ],
    createdAt: 1700000000000,
    ...overrides,
  };
}

function makeWebOrder(overrides: Partial<WebOrder> = {}): WebOrder {
  return {
    id: 'wo_001',
    orderNo: 'GZ-WEB-1001',
    status: 'new',
    createdAt: Date.now(),
    subBrand: 'GZ',
    customer: {
      name: 'Sakib Ahmed',
      phone: '01712345678',
      address: 'House 10, Road 5, Dhanmondi',
      district: 'Dhaka',
      area: 'Dhanmondi',
      note: 'Afternoon delivery',
    },
    items: [
      {
        productId: 'prod_1',
        variantId: 'var_blk',
        name: 'Anker PowerCore 20K',
        variantName: 'Black',
        qty: 2,
        unitPrice: 3200,
      },
    ],
    subtotal: 6400,
    deliveryCharge: 70,
    discount: 0,
    total: 6470,
    payment: {
      method: 'bkash',
      status: 'pending',
      senderNumber: '01712345678',
      trxId: 'TXN998877',
      amountClaimed: 6470,
    },
    source: 'web',
    clientHash: 'hash_123',
    ...overrides,
  };
}

function makeUser(role: UserProfile['role']): UserProfile {
  return {
    id: `u_${role}`,
    name: `${role} user`,
    email: `${role}@skyautomationtech.com`,
    role,
    subBrandAccess: ['GZ', 'RTX'],
    status: 'approved',
    active: true,
    createdAt: 1700000000000,
  };
}

async function run() {
  console.log('=== GadgetZu Website Orders (Web-3) Verification ===\n');

  await check('Constants enforce Web-3 read limits and intervals', () => {
    assert.equal(WEB_ORDERS_PAGE_LIMIT, 50);
    assert.equal(WEB_ORDERS_CACHE_TTL_MS, 30_000);
    assert.equal(WEB_ORDERS_AUTO_REFRESH_MS, 90_000);
  });

  await check('Stock validation checks live stock minus reservedQty and detects price diffs', () => {
    const prod = makeProduct();
    const map = new Map<string, Product | null>([['prod_1', prod]]);

    // stock = 10, reservedQty = 2 -> available = 8; requesting 5 passes
    const ok = validateWebOrderItemsStock(
      [
        {
          productId: 'prod_1',
          variantId: 'var_blk',
          name: 'Anker PowerCore 20K',
          variantName: 'Black',
          qty: 5,
          unitPrice: 3100,
        },
      ],
      map
    );
    assert.equal(ok.valid, true);
    assert.equal(ok.issues.length, 0);
    assert.equal(ok.resolvedItems.length, 1);
    assert.equal(ok.resolvedItems[0].availableBefore, 8);
    assert.equal(ok.resolvedItems[0].priceDiffers, true);
    assert.equal(ok.resolvedItems[0].orderItem.costPrice, 2450);

    // Requesting 9 fails because 2 are reserved for Pre-Orders (available 8, shortage 1)
    const shortage = validateWebOrderItemsStock(
      [
        {
          productId: 'prod_1',
          variantId: 'var_blk',
          name: 'Anker PowerCore 20K',
          variantName: 'Black',
          qty: 9,
          unitPrice: 3200,
        },
      ],
      map
    );
    assert.equal(shortage.valid, false);
    assert.equal(shortage.issues[0].availableStock, 8);
    assert.equal(shortage.issues[0].shortage, 1);
    assert.ok(shortage.issues[0].reason.includes('স্টক কম'));
    assert.ok(shortage.issues[0].reason.includes('সংরক্ষিত 2'));
  });

  await check('Stock validation catches missing, archived, inactive variants, and cumulative duplicate lines', () => {
    const prod = makeProduct({
      variants: [
        { id: 'var_blk', color: 'Black', model: 'Standard', stock: 5, reservedQty: 0, sellingPrice: 3200 },
        { id: 'var_off', color: 'Red', model: 'Standard', stock: 5, reservedQty: 0, inactive: true, sellingPrice: 3200 },
      ],
    });
    const archivedProd = makeProduct({ id: 'prod_arch', archived: true });
    const map = new Map<string, Product | null>([
      ['prod_1', prod],
      ['prod_arch', archivedProd],
      ['prod_missing', null],
    ]);

    const res = validateWebOrderItemsStock(
      [
        { productId: 'prod_missing', variantId: 'v1', name: 'Ghost', variantName: 'Std', qty: 1, unitPrice: 100 },
        { productId: 'prod_arch', variantId: 'var_blk', name: 'Archived', variantName: 'Black', qty: 1, unitPrice: 100 },
        { productId: 'prod_1', variantId: 'var_off', name: 'OffVar', variantName: 'Red', qty: 1, unitPrice: 100 },
        { productId: 'prod_1', variantId: 'var_blk', name: 'Anker', variantName: 'Black', qty: 4, unitPrice: 3200 },
        { productId: 'prod_1', variantId: 'var_blk', name: 'Anker', variantName: 'Black', qty: 3, unitPrice: 3200 },
      ],
      map
    );
    assert.equal(res.valid, false);
    assert.equal(res.issues.length, 4);
    assert.ok(res.issues[0].reason.includes('পাওয়া যায়নি'));
    assert.ok(res.issues[1].reason.includes('আর্কাইভ'));
    assert.ok(res.issues[2].reason.includes('নিষ্ক্রিয়'));
    assert.equal(res.issues[3].availableStock, 1);
    assert.equal(res.issues[3].shortage, 2);
  });

  await check('Status transition state machine enforces valid paths and mandatory notes', () => {
    assert.throws(
      () =>
        validateWebOrderStatusTransition({
          currentStatus: 'new',
          nextStatus: 'confirmed',
          viaConfirmFunction: false,
        }),
      WebOrderTransitionError
    );

    assert.doesNotThrow(() =>
      validateWebOrderStatusTransition({
        currentStatus: 'new',
        nextStatus: 'confirmed',
        viaConfirmFunction: true,
      })
    );

    for (const [from, to] of [
      ['new', 'processing'],
      ['new', 'shipped'],
      ['new', 'delivered'],
      ['confirmed', 'delivered'],
      ['confirmed', 'rejected'],
      ['processing', 'cancelled'],
      ['shipped', 'cancelled'],
      ['delivered', 'shipped'],
      ['cancelled', 'confirmed'],
      ['rejected', 'new'],
    ] as const) {
      assert.throws(
        () =>
          validateWebOrderStatusTransition({
            currentStatus: from,
            nextStatus: to,
            adminNote: 'note',
            viaConfirmFunction: to === 'confirmed',
          }),
        WebOrderTransitionError,
        `${from} -> ${to} must be blocked`
      );
    }

    assert.throws(
      () =>
        validateWebOrderStatusTransition({
          currentStatus: 'new',
          nextStatus: 'rejected',
          adminNote: '   ',
        }),
      /বাধ্যতামূলক/
    );
    assert.throws(
      () =>
        validateWebOrderStatusTransition({
          currentStatus: 'confirmed',
          nextStatus: 'cancelled',
          adminNote: '',
        }),
      /বাধ্যতামূলক/
    );

    assert.doesNotThrow(() =>
      validateWebOrderStatusTransition({ currentStatus: 'confirmed', nextStatus: 'processing' })
    );
    assert.doesNotThrow(() =>
      validateWebOrderStatusTransition({ currentStatus: 'processing', nextStatus: 'shipped' })
    );
    assert.doesNotThrow(() =>
      validateWebOrderStatusTransition({ currentStatus: 'shipped', nextStatus: 'delivered' })
    );
    assert.doesNotThrow(() =>
      validateWebOrderStatusTransition({
        currentStatus: 'confirmed',
        nextStatus: 'cancelled',
        adminNote: 'ক্রেতা নিতে চাননি',
      })
    );
    assert.deepEqual(ALLOWED_WEB_ORDER_TRANSITIONS.delivered, []);
  });

  await check('Payment verification rules, mismatch alerts, and duplicate TrxID detection', () => {
    const codOrder = makeWebOrder({
      id: 'wo_cod',
      payment: { method: 'cod', status: 'pending', amountClaimed: 0 },
    });
    const mfsOrder1 = makeWebOrder({
      id: 'wo_mfs_1',
      total: 5000,
      payment: { method: 'bkash', status: 'pending', trxId: 'abc 123 xyz', amountClaimed: 4500 },
    });
    const mfsOrder2 = makeWebOrder({
      id: 'wo_mfs_2',
      total: 5000,
      payment: { method: 'nagad', status: 'pending', trxId: 'ABC123XYZ', amountClaimed: 5000 },
    });
    const mfsOrder3 = makeWebOrder({
      id: 'wo_mfs_3',
      total: 2000,
      payment: { method: 'bkash', status: 'pending', trxId: 'UNIQUE999', amountClaimed: 2000 },
    });

    assert.throws(
      () => validatePaymentVerificationAllowed(codOrder, 'verified'),
      /COD/
    );
    assert.equal(validatePaymentVerificationAllowed(mfsOrder1, 'verified'), 'verified');
    assert.equal(validatePaymentVerificationAllowed(mfsOrder1, 'rejected'), 'rejected');
    assert.throws(() => validatePaymentVerificationAllowed(mfsOrder1, 'paid'), WebOrderTransitionError);

    assert.equal(isAmountClaimedMismatch(codOrder), false);
    assert.equal(isAmountClaimedMismatch(mfsOrder1), true);
    assert.equal(isAmountClaimedMismatch(mfsOrder2), false);

    const dupes = detectDuplicateTrxIds([codOrder, mfsOrder1, mfsOrder2, mfsOrder3]);
    assert.equal(dupes.size, 1);
    assert.deepEqual(dupes.get('ABC123XYZ'), ['wo_mfs_1', 'wo_mfs_2']);
  });

  await check('Async keyed lock blocks concurrent double-clicks on same order ID', async () => {
    const lock = createAsyncKeyedLock();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });

    const p1 = lock.run('wo_1', async () => {
      await gate;
      return 'ok';
    });
    assert.equal(lock.isLocked('wo_1'), true);
    await assert.rejects(() => lock.run('wo_1', async () => 'second'), /অপেক্ষা করুন/);

    const pOther = await lock.run('wo_2', async () => 'other_ok');
    assert.equal(pOther, 'other_ok');

    release();
    assert.equal(await p1, 'ok');
    assert.equal(lock.isLocked('wo_1'), false);
  });

  await check('Summary strips count all statuses accurately and compute Dhaka todaySales', () => {
    const now = Date.UTC(2026, 3, 10, 6, 0, 0);
    const yesterday = now - 24 * 60 * 60 * 1000;
    const orders = [
      makeWebOrder({ id: '1', status: 'new', createdAt: now, total: 1000 }),
      makeWebOrder({ id: '2', status: 'confirmed', createdAt: now, total: 2000 }),
      makeWebOrder({ id: '3', status: 'processing', createdAt: now, total: 500 }),
      makeWebOrder({ id: '4', status: 'shipped', createdAt: yesterday, total: 9000 }),
      makeWebOrder({ id: '5', status: 'delivered', createdAt: now, total: 1500 }),
      makeWebOrder({ id: '6', status: 'cancelled', createdAt: now, total: 4000 }),
      makeWebOrder({ id: '7', status: 'rejected', createdAt: now, total: 3000 }),
    ];

    const summary = computeWebOrdersSummary(orders, '2026-04-10');
    assert.deepEqual(summary, {
      newCount: 1,
      confirmedCount: 1,
      processingCount: 1,
      shippedCount: 1,
      deliveredCount: 1,
      cancelledCount: 2,
      todaySales: 5000,
    });
  });

  await check('Helpers: normalizeWebOrderDoc, address, internal notes, subBrand guard, badge store', () => {
    const doc = normalizeWebOrderDoc('wo_x', {
      orderNo: 'GZ-WEB-9',
      status: 'new',
      createdAt: { seconds: 1700000000, nanoseconds: 0 },
      subBrand: 'gz',
      customer: { name: 'Rafi', phone: '01811112222', address: '12 Main Rd', district: 'Dhaka', area: 'Banani' },
      items: [{ productId: 'p1', variantId: 'v1', name: 'Mouse', variantName: 'Black', qty: 1, unitPrice: 1200 }],
      subtotal: 1200,
      deliveryCharge: 70,
      discount: 0,
      total: 1270,
      payment: { method: 'nagad', trxId: 'NGD1', amountClaimed: 1270 },
      paymentStatus: 'verified',
      clientHash: 'h1',
    });
    assert.equal(doc.subBrand, 'GZ');
    assert.equal(doc.paymentStatus, 'verified');
    assert.equal(formatWebOrderAddress(doc), '12 Main Rd, Banani, Dhaka');
    assert.ok(buildWebOrderInternalNotes(doc).includes('GZ-WEB-9'));
    assert.ok(buildWebOrderInternalNotes(doc).includes('NGD1'));

    assert.equal(validateWebOrderSubBrand('gz'), 'GZ');
    assert.throws(() => validateWebOrderSubBrand('SAT'), WebOrderTransitionError);
    assert.equal(isPermissionDeniedError({ code: 'permission-denied' }), true);

    let notified = -1;
    const unsub = subscribeWebOrdersBadge((c) => {
      notified = c;
    });
    setCachedNewWebOrdersCount(4);
    assert.equal(getCachedNewWebOrdersCount(), 4);
    assert.equal(notified, 4);
    setCachedNewWebOrdersCount(0);
    unsub();
  });

  await check('Sidebar config restricts Website Orders to Admin & Super Admin only', () => {
    const superGroups = buildSidebarGroups({
      user: makeUser('superadmin'),
      badges: { newWebOrdersCount: 3 },
    });
    const adminGroups = buildSidebarGroups({
      user: makeUser('admin'),
      badges: { newWebOrdersCount: 3 },
    });
    const staffGroups = buildSidebarGroups({
      user: makeUser('staff'),
      badges: { newWebOrdersCount: 3 },
    });
    const managerGroups = buildSidebarGroups({
      user: makeUser('manager'),
      badges: { newWebOrdersCount: 3 },
    });

    const getWebOrdersItem = (groups: ReturnType<typeof buildSidebarGroups>) =>
      groups.find((g) => g.id === 'sales')?.items.find((i) => i.tab === 'website_orders');

    assert.equal(getWebOrdersItem(superGroups)?.badgeCount, 3);
    assert.equal(getWebOrdersItem(adminGroups)?.badgeCount, 3);
    assert.equal(getWebOrdersItem(staffGroups), undefined);
    assert.equal(getWebOrdersItem(managerGroups), undefined);
  });

  await check('Static guard: ZERO onSnapshot listeners, ZERO alert(), and rules key alignment', () => {
    const filesToCheck = [
      'src/firebase/webOrdersDb.ts',
      'src/utils/webOrders.ts',
      'src/components/WebsiteOrdersInbox.tsx',
      'src/components/WebsiteOrderDetailModal.tsx',
    ];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.resolve(rel), 'utf8');
      assert.equal(/\bonSnapshot\s*\(/.test(content), false, `${rel} must NOT call onSnapshot(`);
      assert.equal(/\bimport[^;]*\bonSnapshot\b/.test(content), false, `${rel} must NOT import onSnapshot`);
      assert.equal(/\bwindow\.alert\s*\(/.test(content), false, `${rel} must NOT call window.alert`);
      assert.equal(content.includes("collection(db, 'staff_catalog')"), false, `${rel} must NOT read staff_catalog`);
    }

    const rules = fs.readFileSync(path.resolve('PROPOSED_firestore.rules'), 'utf8');
    const requiredUpdateKeys = [
      'status',
      'paymentStatus',
      'adminNote',
      'confirmedAt',
      'confirmedBy',
      'linkedOrderId',
      'updatedAt',
      'updatedBy',
    ];
    for (const k of requiredUpdateKeys) {
      assert.ok(rules.includes(`'${k}'`), `PROPOSED_firestore.rules web_orders update must allow ${k}`);
    }
  });

  await check('Web-3k: Variantless products (variants: [] / direct stock / default variantId) validate cleanly without guessing multi-variant items', () => {
    const directStockProd = makeProduct({
      id: 'prod_direct',
      name: 'Baseus USB-C Cable',
      sellingPrice: 450,
      costPrice: 280,
      variants: [],
      totalStock: 12,
      reservedQty: 2,
    });
    const normalizedDefaultProd = makeProduct({
      id: 'prod_norm_default',
      name: 'Earphone Case',
      sellingPrice: 300,
      costPrice: 150,
      variants: [
        { id: 'v-1', color: 'Default', model: 'Standard', stock: 6, reservedQty: 1 },
      ],
      totalStock: 6,
      reservedQty: 1,
    });
    const multiVarProd = makeProduct({
      id: 'prod_multi',
      variants: [
        { id: 'v_blk', color: 'Black', model: 'Standard', stock: 5, reservedQty: 0 },
        { id: 'v_wht', color: 'White', model: 'Standard', stock: 5, reservedQty: 0 },
      ],
    });

    const map = new Map<string, Product | null>([
      ['prod_direct', directStockProd],
      ['prod_norm_default', normalizedDefaultProd],
      ['prod_multi', multiVarProd],
    ]);

    // Variantless with empty variantId and stock=12, reserved=2 -> available=10
    const okDirect = validateWebOrderItemsStock(
      [
        {
          productId: 'prod_direct',
          variantId: '',
          name: 'Baseus USB-C Cable',
          variantName: 'Default',
          qty: 4,
          unitPrice: 450,
        },
        {
          productId: 'prod_norm_default',
          variantId: 'default',
          name: 'Earphone Case',
          variantName: 'Default',
          qty: 5,
          unitPrice: 300,
        },
      ],
      map
    );
    assert.equal(okDirect.valid, true);
    assert.equal(okDirect.resolvedItems[0].orderItem.variantId, 'v-1');
    assert.equal(okDirect.resolvedItems[0].isVariantlessDirectStock, true);
    assert.equal(okDirect.resolvedItems[1].orderItem.variantId, 'v-1');

    // Requesting above direct available stock fails with accurate shortage
    const overDirect = validateWebOrderItemsStock(
      [
        {
          productId: 'prod_direct',
          variantId: 'v-1',
          name: 'Baseus USB-C Cable',
          variantName: 'Default',
          qty: 11,
          unitPrice: 450,
        },
      ],
      map
    );
    assert.equal(overDirect.valid, false);
    assert.equal(overDirect.issues[0].availableStock, 10);
    assert.equal(overDirect.issues[0].shortage, 1);

    // Multi-variant product with empty/default variantId must NOT guess
    assert.equal(resolveWebOrderTargetVariant(multiVarProd, ''), null);
    assert.equal(resolveWebOrderTargetVariant(multiVarProd, 'default'), null);
  });

  await check('Web-3k: resolveWebOrderInitialPayment handles COD, MFS verified (Paid & Partial), and unverified MFS', () => {
    const now = 1735400000000;

    // 1. COD -> Cash, Due, 0 paid
    const codPay = resolveWebOrderInitialPayment({
      webOrder: makeWebOrder({
        payment: { method: 'cod', status: 'pending', amountClaimed: 0 },
      }),
      totalAmount: 2500,
      actorName: 'Admin',
      now,
    });
    assert.equal(codPay.paymentMethod, 'Cash');
    assert.equal(codPay.paymentStatus, 'Due');
    assert.equal(codPay.amountPaid, 0);
    assert.equal(codPay.amountDue, 2500);
    assert.deepEqual(codPay.paymentHistory, []);
    assert.equal(codPay.isVerifiedMfsPrepaid, false);

    // 2. MFS verified full amount -> Paid, amountPaid=total, amountDue=0, 1 history entry
    const mfsFull = resolveWebOrderInitialPayment({
      webOrder: makeWebOrder({
        paymentStatus: 'verified',
        payment: { method: 'bkash', status: 'pending', trxId: 'BK12345', amountClaimed: 6470 },
      }),
      totalAmount: 6470,
      actorName: 'Admin',
      now,
    });
    assert.equal(mfsFull.paymentMethod, 'bKash');
    assert.equal(mfsFull.paymentStatus, 'Paid');
    assert.equal(mfsFull.amountPaid, 6470);
    assert.equal(mfsFull.amountDue, 0);
    assert.equal(mfsFull.isVerifiedMfsPrepaid, true);
    assert.equal(mfsFull.paymentHistory.length, 1);
    assert.equal(mfsFull.paymentHistory[0].id, 'web_verified');
    assert.equal(mfsFull.paymentHistory[0].referenceNo, 'BK12345');

    // 3. MFS verified partial advance -> Partial
    const mfsPartial = resolveWebOrderInitialPayment({
      webOrder: makeWebOrder({
        paymentStatus: 'verified',
        payment: { method: 'nagad', status: 'pending', trxId: 'NG9988', amountClaimed: 1000 },
      }),
      totalAmount: 2500,
      actorName: 'Admin',
      now,
    });
    assert.equal(mfsPartial.paymentMethod, 'Nagad');
    assert.equal(mfsPartial.paymentStatus, 'Partial');
    assert.equal(mfsPartial.amountPaid, 1000);
    assert.equal(mfsPartial.amountDue, 1500);
    assert.equal(mfsPartial.isVerifiedMfsPrepaid, true);

    // 4. MFS pending / rejected -> Due, 0 paid
    const mfsUnverified = resolveWebOrderInitialPayment({
      webOrder: makeWebOrder({
        paymentStatus: 'pending',
        payment: { method: 'bkash', status: 'pending', trxId: 'UNV1', amountClaimed: 2500 },
      }),
      totalAmount: 2500,
      actorName: 'Admin',
      now,
    });
    assert.equal(mfsUnverified.paymentStatus, 'Due');
    assert.equal(mfsUnverified.amountPaid, 0);
    assert.equal(mfsUnverified.amountDue, 2500);
    assert.deepEqual(mfsUnverified.paymentHistory, []);
    assert.equal(mfsUnverified.isVerifiedMfsPrepaid, false);

    // 5. Post-confirmation payment verification toggle must be blocked to prevent Order/Invoice desync
    const confirmedMfs = makeWebOrder({ status: 'confirmed', linkedOrderId: 'ord_1' });
    assert.throws(
      () => validatePaymentVerificationAllowed(confirmedMfs, 'verified'),
      WebOrderTransitionError
    );
  });

  await check('Web-3k: Structural check confirms staff_catalog, publicCatalog hook, customer recalc on cancel, finance auto-posting & variantless db fallback', () => {
    const webOrdersDbSrc = fs.readFileSync(path.resolve('src/firebase/webOrdersDb.ts'), 'utf8');
    const dbSrc = fs.readFileSync(path.resolve('src/firebase/db.ts'), 'utf8');

    assert.ok(webOrdersDbSrc.includes('updateStaffCatalogStockInTxn'));
    assert.ok(webOrdersDbSrc.includes('maybeSchedulePublicCatalogRebuildOnProductChange'));
    assert.ok(webOrdersDbSrc.includes('writeDashboardInventoryDeltaInTxn'));
    assert.ok(webOrdersDbSrc.includes('writeDashboardSalesPeriodDeltaInTxn'));
    assert.ok(webOrdersDbSrc.includes('recalculateCustomerStats'));
    assert.ok(webOrdersDbSrc.includes('resolveWebOrderInitialPayment'));
    assert.ok(webOrdersDbSrc.includes('buildOrderSaleRecognitionLines'));
    assert.ok(webOrdersDbSrc.includes('buildOrderPaymentLines'));
    assert.ok(webOrdersDbSrc.includes('payments_txn_locks'));
    assert.ok(dbSrc.includes('hasRawVariants'));
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
