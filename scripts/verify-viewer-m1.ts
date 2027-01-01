/**
 * Mock & static verification tests for Viewer (Mobile Sales) Foundation — Step M1.
 * Tests:
 *  1. validateViewerPrices (blank, negative, lastPrice > firstPrice, valid)
 *  2. buildStaffCatalogDoc strict allow-list (strips all cost/profit/supplier/notes keys,
 *     active flag logic for approved/pending/rejected/archived, excludes inactive variants)
 *  3. computeStaffCatalogRebuildPlan (create / update / deactivate orphan — zero deletes)
 *  4. normalizeStaffOrderMessageTemplates & renderOrderMessageTemplate (all 6 placeholders)
 *  5. Static audit: zero new onSnapshot listeners, zero auto-reads on mount in M1 UI/helpers
 *  6. Static audit: ProductFormModal includes exact helper text & Admin/Super Admin gate
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  STAFF_CATALOG_ALLOWED_KEYS,
  STAFF_CATALOG_FORBIDDEN_KEYS,
  REBUILD_MAX_TOTAL_READS,
  validateViewerPrices,
  getEffectiveVariantPrices,
  buildStaffCatalogDoc,
  buildStaffCatalogStockPatch,
  computeStaffCatalogRebuildPlan,
} from '../src/utils/staffCatalog';
import {
  ORDER_MESSAGE_PLACEHOLDERS,
  normalizeStaffOrderMessageTemplates,
  renderOrderMessageTemplate,
} from '../src/utils/staffConfig';

function readText(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function run() {
  console.log('1) Testing validateViewerPrices...');
  const blank = validateViewerPrices('', '');
  assert.equal(blank.valid, true);
  assert.equal(blank.firstPrice, null);
  assert.equal(blank.lastPrice, null);

  const nullVals = validateViewerPrices(null, undefined);
  assert.equal(nullVals.valid, true);
  assert.equal(nullVals.firstPrice, null);
  assert.equal(nullVals.lastPrice, null);

  const valid = validateViewerPrices(1500, 1200);
  assert.equal(valid.valid, true);
  assert.equal(valid.firstPrice, 1500);
  assert.equal(valid.lastPrice, 1200);

  const equalPrices = validateViewerPrices(1000, 1000);
  assert.equal(equalPrices.valid, true);

  const negFirst = validateViewerPrices(-10, 5);
  assert.equal(negFirst.valid, false);
  assert.ok(negFirst.firstPriceError);

  const negLast = validateViewerPrices(100, -1);
  assert.equal(negLast.valid, false);
  assert.ok(negLast.lastPriceError);

  const inverted = validateViewerPrices(1000, 1200);
  assert.equal(inverted.valid, false);
  assert.ok(inverted.lastPriceError);

  const nanInput = validateViewerPrices('abc', 100);
  assert.equal(nanInput.valid, false);
  assert.ok(nanInput.firstPriceError);
  console.log('   PASS: validateViewerPrices handles all cases.');

  console.log('2) Testing buildStaffCatalogDoc strict allow-list & forbidden-field exclusion...');
  const leakyProduct: Record<string, any> = {
    id: 'prod-1',
    name: 'Smart Switch Pro',
    sku: 'GZ-SW-01',
    brand: 'Tuya',
    category: 'Smart Home',
    subBrand: 'GZ',
    imageThumbs: ['https://cdn.example.com/thumb.webp'],
    imageUrls: ['https://cdn.example.com/full.webp'],
    costPrice: 500,
    purchasePrice: 480,
    landedCostTotal: 540,
    unitLandedCost: 540,
    chinaUnitCost: 400,
    shippingCost: 140,
    expectedProfit: 300,
    profit: 300,
    supplierUnitCost: 400,
    supplierId: 'sup-99',
    supplierName: 'Secret Factory',
    notes: 'internal margin note',
    internalNotes: 'do not leak',
    actualShippingCost: 135,
    internationalFreight: 80,
    customsDuty: 30,
    localTransport: 15,
    handlingOther: 10,
    shippingExpenses: 135,
    firstPrice: 1200,
    lastPrice: 950,
    status: 'approved',
    archived: false,
    variants: [
      { id: 'v1', color: 'Black', model: '3-Gang', stock: 7, costPrice: 500, sellingPrice: 1200, firstPrice: 1400, lastPrice: 1100 },
      { id: 'v2', color: 'White', model: '3-Gang', stock: 3, costPrice: 500, sellingPrice: 1350, firstPrice: 1250, lastPrice: 980 },
      { id: 'v3', color: 'Gold', model: 'Old', stock: 99, inactive: true, sellingPrice: 50, firstPrice: 100, lastPrice: 50 },
    ],
  };

  const mirror = buildStaffCatalogDoc('prod-1', leakyProduct, 1700000000000);
  const mirrorKeys = Object.keys(mirror);
  for (const k of mirrorKeys) {
    assert.ok(
      (STAFF_CATALOG_ALLOWED_KEYS as readonly string[]).includes(k),
      `Unexpected non-allow-listed key in mirror: ${k}`
    );
  }
  for (const bad of STAFF_CATALOG_FORBIDDEN_KEYS) {
    assert.equal(bad in (mirror as any), false, `Forbidden field leaked into mirror: ${bad}`);
  }
  assert.equal(mirror.variants.length, 2, 'Inactive variant must be excluded');
  assert.equal(mirror.totalStock, 10, 'totalStock must sum active variants only');
  assert.equal(mirror.active, true);
  assert.equal(mirror.imageUrl, 'https://cdn.example.com/thumb.webp');
  assert.equal(mirror.firstPrice, 1200, 'Top-level firstPrice must be min sellingPrice across active variants');
  assert.equal(mirror.lastPrice, 980, 'Top-level lastPrice must be min across active variants');
  assert.equal(mirror.variants[0].firstPrice, 1200);
  assert.equal(mirror.variants[0].lastPrice, 1100);
  assert.equal(mirror.variants[1].firstPrice, 1350);
  assert.equal(mirror.variants[1].lastPrice, 980);
  for (const v of mirror.variants) {
    assert.deepEqual(Object.keys(v).sort(), ['color', 'firstPrice', 'id', 'lastPrice', 'model', 'name', 'stock']);
    for (const bad of STAFF_CATALOG_FORBIDDEN_KEYS) {
      assert.equal(bad in (v as any), false, `Forbidden field leaked into variant mirror: ${bad}`);
    }
  }
  const fallbackEff = getEffectiveVariantPrices({ sellingPrice: 1200, firstPrice: 1500, lastPrice: 950 }, {});
  assert.deepEqual(fallbackEff, { firstPrice: 1200, lastPrice: 950 });
  const overrideEff = getEffectiveVariantPrices(
    { sellingPrice: 1200, firstPrice: 1500, lastPrice: 950 },
    { sellingPrice: 1350, firstPrice: 1900, lastPrice: 1100 }
  );
  assert.deepEqual(overrideEff, { firstPrice: 1350, lastPrice: 1100 });
  const partialEff = getEffectiveVariantPrices(
    { sellingPrice: 1200, firstPrice: 1500, lastPrice: 950 },
    { lastPrice: 1050 }
  );
  assert.deepEqual(partialEff, { firstPrice: 1200, lastPrice: 1050 });

  // Status & archive gating
  assert.equal(buildStaffCatalogDoc('p2', { ...leakyProduct, status: 'rejected' }).active, false);
  assert.equal(buildStaffCatalogDoc('p3', { ...leakyProduct, status: 'pending_review' }).active, false);
  assert.equal(buildStaffCatalogDoc('p4', { ...leakyProduct, archived: true }).active, false);
  assert.equal(buildStaffCatalogDoc('p5', { ...leakyProduct, status: 'approved', archived: false }).active, true);
  console.log('   PASS: Strict allow-list & active flag gating verified.');

  console.log('3) Testing computeStaffCatalogRebuildPlan...');
  assert.equal(REBUILD_MAX_TOTAL_READS, 400);
  const plan = computeStaffCatalogRebuildPlan(
    [
      { id: 'p-new', data: { name: 'New', status: 'approved', archived: false, variants: [{ id: 'v1', color: 'Blk', model: 'Std', stock: 5 }] } },
      { id: 'p-upd', data: { name: 'Upd', status: 'rejected', archived: false, variants: [{ id: 'v1', color: 'Wht', model: 'Std', stock: 2 }] } },
    ],
    ['p-upd', 'p-orphan'],
    1700000000000
  );
  assert.equal(plan.productsScanned, 2);
  assert.equal(plan.existingMirrorsScanned, 2);
  assert.equal(plan.toCreate, 1);
  assert.equal(plan.toUpdate, 1);
  assert.equal(plan.toDeactivate, 1);
  assert.deepEqual(plan.orphanMirrorIds, ['p-orphan']);
  assert.equal(plan.activeCount, 1);
  assert.equal(plan.inactiveCount, 1);
  console.log('   PASS: Rebuild plan diff counts verified (zero deletes).');

  console.log('4) Testing staff_config order message templates...');
  const normalized = normalizeStaffOrderMessageTemplates({
    orderConfirmed: { bn: 'হ্যালো {customerName} #{orderNo} ৳{total} {items} {advance} {due}' },
  });
  assert.ok(normalized.orderSubmitted.bn.length > 0);
  assert.ok(normalized.orderRejected.en.length > 0);
  const rendered = renderOrderMessageTemplate(normalized.orderConfirmed.bn, {
    customerName: 'রহিম',
    orderNo: '1042',
    total: 2500,
    items: 'Switch x2',
    advance: 500,
    due: 2000,
  });
  for (const token of ORDER_MESSAGE_PLACEHOLDERS) {
    assert.equal(rendered.includes(token), false, `Placeholder ${token} was not replaced`);
  }
  assert.ok(rendered.includes('রহিম') && rendered.includes('1042') && rendered.includes('2500'));
  console.log('   PASS: Order message template normalization & rendering verified.');

  console.log('5) Static audit: zero new onSnapshot listeners & zero auto-reads on mount...');
  const staffCatalogSrc = readText('src/utils/staffCatalog.ts');
  const staffConfigSrc = readText('src/utils/staffConfig.ts');
  const rebuildModalSrc = readText('src/components/RebuildStaffCatalogModal.tsx');
  const msgEditorSrc = readText('src/components/ViewerOrderMessageEditor.tsx');
  for (const [name, src] of [
    ['staffCatalog.ts', staffCatalogSrc],
    ['staffConfig.ts', staffConfigSrc],
    ['RebuildStaffCatalogModal.tsx', rebuildModalSrc],
    ['ViewerOrderMessageEditor.tsx', msgEditorSrc],
  ]) {
    assert.equal(src.includes('onSnapshot'), false, `${name} must NOT add any onSnapshot listener`);
  }
  assert.equal(msgEditorSrc.includes('useEffect'), false, 'ViewerOrderMessageEditor must NOT auto-load on mount');
  assert.equal(
    rebuildModalSrc.includes('previewStaffCatalogRebuild()'),
    true,
    'RebuildStaffCatalogModal must load preview explicitly'
  );
  assert.equal(
    staffCatalogSrc.includes('limit(REBUILD_MAX_PRODUCTS_READ)') &&
      staffCatalogSrc.includes('limit(REBUILD_MAX_MIRRORS_READ)'),
    true,
    'Rebuild preview must enforce bounded query limits'
  );
  console.log('   PASS: Zero new listeners & zero page-load reads verified.');

  console.log('6) Static audit: ProductFormModal pricing helper text & role gate...');
  const formModalSrc = readText('src/components/ProductFormModal.tsx');
  assert.ok(
    formModalSrc.includes('Last Price-এর নিচে Viewer অ্যাপে বিক্রি হবে না'),
    'ProductFormModal must display required Last Price helper text'
  );
  assert.ok(
    formModalSrc.includes('canManageViewerPrices'),
    'ProductFormModal must gate firstPrice/lastPrice to Admin/Super Admin'
  );
  assert.ok(
    formModalSrc.includes('শুধু Selling Price-এ বিক্রি (Viewer অর্ডার কনফার্ম করতে Last Price লাগবে)'),
    'ProductFormModal must show neutral empty Last Price message'
  );
  console.log('   PASS: ProductFormModal helper text and role gate verified.');

  console.log('7) Testing stock-only patch & null price omission + security matrix...');
  // Pending product without prices must omit firstPrice/lastPrice keys completely
  const pendingNoPrices = buildStaffCatalogDoc('p-pending', {
    name: 'Pending Item',
    status: 'pending_review',
    archived: false,
    firstPrice: null,
    lastPrice: null,
    variants: [{ id: 'v1', color: 'Red', model: 'Std', stock: 3 }],
  });
  assert.equal(pendingNoPrices.active, false);
  assert.equal('firstPrice' in pendingNoPrices, false, 'firstPrice key must be omitted when null');
  assert.equal('lastPrice' in pendingNoPrices, false, 'lastPrice key must be omitted when null');
  assert.equal('firstPrice' in pendingNoPrices.variants[0], false, 'variant firstPrice key must be omitted when unset');
  assert.equal('lastPrice' in pendingNoPrices.variants[0], false, 'variant lastPrice key must be omitted when unset');

  // Stock-only patch must ONLY contain variants, totalStock, updatedAt
  // AND must preserve each active variant's effective firstPrice/lastPrice!
  const stockPatch = buildStaffCatalogStockPatch(
    {
      name: 'Should Not Appear',
      firstPrice: 1,
      lastPrice: 1,
      active: false,
      variants: [
        { id: 'v1', color: 'Black', model: '3-Gang', stock: 4, sellingPrice: 1200, firstPrice: 1400, lastPrice: 950 },
        { id: 'v2', color: 'White', model: '3-Gang', stock: 2, sellingPrice: 1300, firstPrice: 1500, lastPrice: 1050 },
        { id: 'v3', color: 'Old', model: 'Old', stock: 99, inactive: true },
      ],
    },
    1700000001234
  );
  assert.deepEqual(Object.keys(stockPatch).sort(), ['totalStock', 'updatedAt', 'variants']);
  assert.equal(stockPatch.totalStock, 6);
  assert.equal(stockPatch.variants.length, 2);
  assert.equal(stockPatch.variants[0].firstPrice, 1200, 'Stock patch must derive v1 firstPrice from sellingPrice');
  assert.equal(stockPatch.variants[0].lastPrice, 950, 'Stock patch must preserve v1 lastPrice');
  assert.equal(stockPatch.variants[1].firstPrice, 1300, 'Stock patch must derive v2 firstPrice from sellingPrice');
  assert.equal(stockPatch.variants[1].lastPrice, 1050, 'Stock patch must preserve v2 lastPrice');

  // Mirror policy evaluator matching PROPOSED_firestore.rules staff_catalog semantics
  const evalStaffCatalogUpdate = (
    actor: { isAdminWorking: boolean; hasStockPerm: boolean },
    existing: Record<string, any>,
    next: Record<string, any>,
    productId: string
  ): boolean => {
    const allowedKeys = new Set<string>(STAFF_CATALOG_ALLOWED_KEYS);
    const forbiddenExtra = ['costPrice', 'purchasePrice', 'landedCostTotal', 'unitLandedCost', 'profit', 'supplierId', 'supplierName', 'notes'];
    const keys = Object.keys(next);
    const isValidDoc =
      keys.every((k) => allowedKeys.has(k)) &&
      forbiddenExtra.every((k) => !(k in next)) &&
      (STAFF_CATALOG_FORBIDDEN_KEYS as readonly string[]).every((k) => !(k in next)) &&
      next.productId === productId &&
      typeof next.active === 'boolean' &&
      typeof next.totalStock === 'number' &&
      next.totalStock >= 0 &&
      Array.isArray(next.variants);
    if (!isValidDoc) return false;
    if (actor.isAdminWorking) return true;
    if (!actor.hasStockPerm) return false;
    const allKeys = new Set([...Object.keys(existing), ...Object.keys(next)]);
    const affected = Array.from(allKeys).filter(
      (k) => JSON.stringify(existing[k]) !== JSON.stringify(next[k])
    );
    const stockOnly = affected.every((k) => k === 'variants' || k === 'totalStock' || k === 'updatedAt');
    const unchangedProtected =
      (next.firstPrice ?? null) === (existing.firstPrice ?? null) &&
      (next.lastPrice ?? null) === (existing.lastPrice ?? null) &&
      next.active === existing.active;
    return stockOnly && unchangedProtected;
  };

  const evalStaffCatalogCreate = (
    actor: { isAdminWorking: boolean },
    next: Record<string, any>
  ): boolean => {
    if (actor.isAdminWorking) return true;
    return next.active === false && !('firstPrice' in next) && !('lastPrice' in next);
  };

  const existingMirror = {
    productId: 'prod-1',
    name: 'Smart Switch Pro',
    sku: 'GZ-SW-01',
    brand: 'Tuya',
    category: 'Smart Home',
    model: '3-Gang',
    imageUrl: 'https://cdn.example.com/thumb.webp',
    subBrand: 'GZ',
    variants: [{ id: 'v1', name: 'Black / 3-Gang', color: 'Black', model: '3-Gang', stock: 10 }],
    totalStock: 10,
    firstPrice: 1200,
    lastPrice: 950,
    active: true,
    updatedAt: 1700000000000,
  };

  // Case (1): Staff CANNOT modify lastPrice
  assert.equal(
    evalStaffCatalogUpdate(
      { isAdminWorking: false, hasStockPerm: true },
      existingMirror,
      { ...existingMirror, lastPrice: 100, updatedAt: 1700000002000 },
      'prod-1'
    ),
    false,
    'Staff MUST NOT be able to modify lastPrice'
  );
  // Case (2): Staff CAN modify ONLY stock fields (variants, totalStock, updatedAt)
  assert.equal(
    evalStaffCatalogUpdate(
      { isAdminWorking: false, hasStockPerm: true },
      existingMirror,
      { ...existingMirror, ...stockPatch },
      'prod-1'
    ),
    true,
    'Staff with stock perm MUST be able to update variants/totalStock/updatedAt'
  );
  // Case (3): Admin CAN modify all allow-listed fields (prices, active, name, etc.)
  assert.equal(
    evalStaffCatalogUpdate(
      { isAdminWorking: true, hasStockPerm: false },
      existingMirror,
      { ...existingMirror, name: 'Renamed', firstPrice: 1400, lastPrice: 1100, active: false, updatedAt: 1700000003000 },
      'prod-1'
    ),
    true,
    'Admin MUST be able to update all allow-listed fields'
  );
  // Case (4): Staff CANNOT deactivate another product (active = false)
  assert.equal(
    evalStaffCatalogUpdate(
      { isAdminWorking: false, hasStockPerm: true },
      existingMirror,
      { ...existingMirror, active: false, updatedAt: 1700000004000 },
      'prod-1'
    ),
    false,
    'Staff MUST NOT be able to set active=false on an existing product'
  );
  // Non-admin create checks
  assert.equal(evalStaffCatalogCreate({ isAdminWorking: false }, pendingNoPrices), true);
  assert.equal(
    evalStaffCatalogCreate({ isAdminWorking: false }, { ...pendingNoPrices, active: true }),
    false
  );
  assert.equal(
    evalStaffCatalogCreate({ isAdminWorking: false }, { ...pendingNoPrices, lastPrice: 500 }),
    false
  );
  // Verify order/preOrder callers use stock-only updater
  const dbSrc = readText('src/firebase/db.ts');
  const preOrderDbSrc = readText('src/firebase/preOrderDb.ts');
  assert.ok(dbSrc.includes('updateStaffCatalogStockInTxn('), 'db.ts must use updateStaffCatalogStockInTxn for order stock changes');
  assert.ok(preOrderDbSrc.includes('updateStaffCatalogStockInTxn('), 'preOrderDb.ts must use updateStaffCatalogStockInTxn for pre-order stock changes');
  console.log('   PASS: All 4 security cases + stock-only mirror write contract verified.');

  console.log('ALL VIEWER M1 TESTS PASSED!');
}

run();
