/**
 * End-to-end pipeline verification for variant-level Viewer (Mobile Sales) prices:
 *   Form state (sameAsProductPrice checked & unchecked; 2 variants: one priced, one blank)
 *     -> Submit variant payload builder (exact ProductFormModal logic)
 *     -> Real `prepareVariantsForWrite` (src/firebase/db.ts)
 *     -> Real `sanitizeData` (src/firebase/sessionProfile.ts)
 *     -> Mock Firestore `products/{id}` write (update merge & create set)
 *     -> Real `normalizeProduct` (re-read / cache hydrate / reopen Edit Form)
 *     -> Real `buildStaffCatalogDoc` (admin save mirror & Rebuild)
 *     -> Real `buildStaffCatalogStockPatch` (non-admin stock update preserves variant prices)
 *     -> Real `validateViewerOrderItemsAgainstProducts` (Viewer order Confirm floor check)
 */
import assert from 'node:assert/strict';
import { normalizeProduct, prepareVariantsForWrite } from '../src/firebase/db';
import { sanitizeData } from '../src/firebase/sessionProfile';
import {
  buildStaffCatalogDoc,
  buildStaffCatalogStockPatch,
  getEffectiveVariantPrices,
  validateViewerPrices,
} from '../src/utils/staffCatalog';
import { validateViewerOrderItemsAgainstProducts } from '../src/utils/viewerOrders';
import type { Product, Variant } from '../src/types';

/** Mirrors ProductFormModal.tsx submit variant builder faithfully */
function buildSubmittedVariants(
  formVariants: Variant[],
  opts: {
    sellingPrice: number;
    costPrice: number;
    canManageViewerPrices: boolean;
    existingVariants?: Variant[];
  }
): Variant[] {
  return formVariants.map((v, idx) => {
    const existingV = opts.existingVariants?.find((ev) => ev.id === v.id);
    const inherits = v.sameAsProductPrice !== false;
    const resolvedSell = inherits
      ? opts.sellingPrice
      : Math.max(0, Number(v.sellingPrice ?? opts.sellingPrice) || 0);
    const resolvedCost = inherits
      ? opts.costPrice
      : Math.max(0, Number(v.costPrice ?? opts.costPrice) || 0);

    const viewerCheck = opts.canManageViewerPrices
      ? validateViewerPrices(v.firstPrice, v.lastPrice)
      : null;
    const keptFirstPrice = opts.canManageViewerPrices
      ? viewerCheck!.firstPrice
      : typeof existingV?.firstPrice === 'number' && Number.isFinite(existingV.firstPrice) && existingV.firstPrice >= 0
        ? existingV.firstPrice
        : null;
    const keptLastPrice = opts.canManageViewerPrices
      ? viewerCheck!.lastPrice
      : typeof existingV?.lastPrice === 'number' && Number.isFinite(existingV.lastPrice) && existingV.lastPrice >= 0
        ? existingV.lastPrice
        : null;

    const builtVariant: Variant = {
      ...v,
      color: v.color || 'Default',
      model: v.model || 'Standard',
      variantSku: v.variantSku || `TEST-V${idx + 1}`,
      sameAsProductPrice: inherits,
      sellingPrice: resolvedSell,
      costPrice: resolvedCost,
      stock: v.inactive ? 0 : Math.max(0, Number(v.stock) || 0),
    };
    delete builtVariant.firstPrice;
    delete builtVariant.lastPrice;
    if (keptFirstPrice !== null) builtVariant.firstPrice = keptFirstPrice;
    if (keptLastPrice !== null) builtVariant.lastPrice = keptLastPrice;
    return builtVariant;
  });
}

function runPipelineCase(label: string, sameAsProductPrice: boolean) {
  console.log(`\nCase: ${label} (sameAsProductPrice=${sameAsProductPrice})`);

  // Mock Firestore store
  const productsCol = new Map<string, Record<string, any>>();
  const staffCatalogCol = new Map<string, Record<string, any>>();

  const initialProduct: Product = {
    id: 'prod-test-1',
    name: 'Test Smart Switch',
    sku: 'GZ-TSW-01',
    category: 'Smart Home',
    brand: 'Tuya',
    subBrand: 'GZ',
    costPrice: 500,
    sellingPrice: 1200,
    reorderThreshold: 5,
    images: [],
    variants: [
      { id: 'v1', color: 'Black', model: '1-Gang', stock: 10, sameAsProductPrice, sellingPrice: 1200, costPrice: 500 },
      { id: 'v2', color: 'White', model: '2-Gang', stock: 8, sameAsProductPrice, sellingPrice: 1200, costPrice: 500 },
    ],
    totalStock: 18,
    archived: false,
    status: 'approved',
    createdAt: 1700000000000,
  };
  productsCol.set(initialProduct.id, structuredClone(initialProduct));

  // 1) Form state: v1 has Viewer prices (1500/1200), v2 is blank (no keys)
  const formVariants: Variant[] = [
    {
      id: 'v1',
      color: 'Black',
      model: '1-Gang',
      stock: 10,
      sameAsProductPrice,
      sellingPrice: 1200,
      costPrice: 500,
      firstPrice: 1500,
      lastPrice: 1200,
    },
    {
      id: 'v2',
      color: 'White',
      model: '2-Gang',
      stock: 8,
      sameAsProductPrice,
      sellingPrice: 1200,
      costPrice: 500,
    },
  ];

  // 2) Submit payload (exact ProductFormModal builder)
  const submittedVariants = buildSubmittedVariants(formVariants, {
    sellingPrice: 1200,
    costPrice: 500,
    canManageViewerPrices: true,
    existingVariants: initialProduct.variants,
  });
  assert.equal(submittedVariants[0].firstPrice, 1500, 'Form submit must include v1.firstPrice');
  assert.equal(submittedVariants[0].lastPrice, 1200, 'Form submit must include v1.lastPrice');
  assert.equal('firstPrice' in submittedVariants[1], false, 'Blank v2 must omit firstPrice key');
  assert.equal('lastPrice' in submittedVariants[1], false, 'Blank v2 must omit lastPrice key');

  // 3) Real updateProduct write path: prepareVariantsForWrite -> sanitizeData -> txn.update
  const preparedVariants = prepareVariantsForWrite(submittedVariants, 1200, 500);
  const sanitizedUpdate = sanitizeData({
    sellingPrice: 1200,
    costPrice: 500,
    variants: preparedVariants,
  });
  const existingDoc = productsCol.get(initialProduct.id)!;
  const mergedDoc = { ...existingDoc, ...sanitizedUpdate };
  productsCol.set(initialProduct.id, mergedDoc);

  // 4) Verify WRITTEN Firestore document has v1 numeric prices and omits v2 keys
  const writtenV1 = mergedDoc.variants.find((v: Variant) => v.id === 'v1');
  const writtenV2 = mergedDoc.variants.find((v: Variant) => v.id === 'v2');
  assert.strictEqual(writtenV1.firstPrice, 1500, 'Firestore written v1.firstPrice must be 1500');
  assert.strictEqual(writtenV1.lastPrice, 1200, 'Firestore written v1.lastPrice must be 1200');
  assert.equal('firstPrice' in writtenV2, false, 'Firestore written v2 must omit firstPrice');
  assert.equal('lastPrice' in writtenV2, false, 'Firestore written v2 must omit lastPrice');

  // 5) Re-read / reopen Edit Form via real normalizeProduct
  const reloadedProduct = normalizeProduct(initialProduct.id, productsCol.get(initialProduct.id)!);
  assert.strictEqual(reloadedProduct.variants[0].firstPrice, 1500, 'Reopened edit form v1.firstPrice must be 1500');
  assert.strictEqual(reloadedProduct.variants[0].lastPrice, 1200, 'Reopened edit form v1.lastPrice must be 1200');
  assert.equal('firstPrice' in reloadedProduct.variants[1], false, 'Reopened v2 must omit firstPrice');
  assert.equal('lastPrice' in reloadedProduct.variants[1], false, 'Reopened v2 must omit lastPrice');

  // 6) Admin mirror write / Rebuild via real buildStaffCatalogDoc
  const mirror = buildStaffCatalogDoc(initialProduct.id, mergedDoc, 1700000001000);
  staffCatalogCol.set(initialProduct.id, mirror);
  assert.strictEqual(mirror.firstPrice, 1500, 'Mirror top-level firstPrice must be min (1500)');
  assert.strictEqual(mirror.lastPrice, 1200, 'Mirror top-level lastPrice must be min (1200)');
  assert.strictEqual(mirror.variants[0].firstPrice, 1500, 'Mirror v1.firstPrice must be 1500');
  assert.strictEqual(mirror.variants[0].lastPrice, 1200, 'Mirror v1.lastPrice must be 1200');
  assert.equal('firstPrice' in mirror.variants[1], false, 'Mirror v2 must omit firstPrice');
  assert.equal('lastPrice' in mirror.variants[1], false, 'Mirror v2 must omit lastPrice');

  // 7) Non-admin stock update preserves variant prices
  const stockDecremented = {
    ...mergedDoc,
    variants: mergedDoc.variants.map((v: Variant) =>
      v.id === 'v1' ? { ...v, stock: 7 } : v
    ),
  };
  const stockPatch = buildStaffCatalogStockPatch(stockDecremented, 1700000002000);
  assert.strictEqual(stockPatch.variants[0].firstPrice, 1500, 'Stock patch must preserve v1.firstPrice');
  assert.strictEqual(stockPatch.variants[0].lastPrice, 1200, 'Stock patch must preserve v1.lastPrice');
  assert.equal('firstPrice' in stockPatch.variants[1], false, 'Stock patch v2 must omit firstPrice');

  // 8) Viewer order validation uses real saved variant prices
  const map = new Map<string, Product | null>([[reloadedProduct.id, reloadedProduct]]);
  const okCheck = validateViewerOrderItemsAgainstProducts(
    [{ productId: reloadedProduct.id, variantId: 'v1', name: reloadedProduct.name, sku: 'S1', qty: 1, unitPrice: 1200 }],
    map
  );
  assert.equal(okCheck.valid, true, 'v1 order at 1200 must pass');
  const failBlankV2 = validateViewerOrderItemsAgainstProducts(
    [{ productId: reloadedProduct.id, variantId: 'v2', name: reloadedProduct.name, sku: 'S2', qty: 1, unitPrice: 1200 }],
    map
  );
  assert.equal(failBlankV2.valid, false, 'v2 without lastPrice must fail');
  assert.equal(failBlankV2.issues[0].code, 'last_price_missing');

  // Check effective helper directly
  assert.deepEqual(getEffectiveVariantPrices(reloadedProduct, reloadedProduct.variants[0]), {
    firstPrice: 1500,
    lastPrice: 1200,
  });
  assert.deepEqual(getEffectiveVariantPrices(reloadedProduct, reloadedProduct.variants[1]), {
    firstPrice: null,
    lastPrice: null,
  });

  console.log(`   PASS: ${label}`);
}

function run() {
  runPipelineCase('Checked "Same price as product"', true);
  runPipelineCase('Unchecked "Same price as product"', false);

  // Edge case: numeric string inputs & clearing existing values
  console.log('\nCase: Edge cases (numeric strings, zero, clearing to blank, NaN/negative omitted)');
  const edgePrepared = prepareVariantsForWrite(
    [
      { id: 'v1', color: 'Red', model: 'A', stock: 5, firstPrice: '1800' as any, lastPrice: '1400' as any, sameAsProductPrice: true, sellingPrice: 1500, costPrice: 1000 },
      { id: 'v2', color: 'Blue', model: 'B', stock: 5, firstPrice: '' as any, lastPrice: null as any, sameAsProductPrice: true, sellingPrice: 1500, costPrice: 1000 },
      { id: 'v3', color: 'Green', model: 'C', stock: 5, firstPrice: 0, lastPrice: 0, sameAsProductPrice: true, sellingPrice: 1500, costPrice: 1000 },
      { id: 'v4', color: 'Yellow', model: 'D', stock: 5, firstPrice: Number.NaN, lastPrice: -50, sameAsProductPrice: true, sellingPrice: 1500, costPrice: 1000 },
    ],
    1500,
    1000
  );
  assert.strictEqual(edgePrepared[0].firstPrice, 1800);
  assert.strictEqual(edgePrepared[0].lastPrice, 1400);
  assert.equal('firstPrice' in edgePrepared[1], false);
  assert.equal('lastPrice' in edgePrepared[1], false);
  assert.strictEqual(edgePrepared[2].firstPrice, 0);
  assert.strictEqual(edgePrepared[2].lastPrice, 0);
  assert.equal('firstPrice' in edgePrepared[3], false);
  assert.equal('lastPrice' in edgePrepared[3], false);
  console.log('   PASS: Edge cases verified (numbers stored as numbers, blanks/null/NaN/negative omitted).');

  console.log('\nALL END-TO-END VARIANT VIEWER PRICE SAVE TESTS PASSED!');
}

run();
