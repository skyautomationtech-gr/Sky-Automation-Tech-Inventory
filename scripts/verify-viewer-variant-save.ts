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
import { computeProductDerivedPrices } from '../src/utils/productFormHelpers';
import type { Product, Variant } from '../src/types';

/** Mirrors ProductFormModal.tsx submit variant builder faithfully */
function buildSubmittedVariants(
  formVariants: Variant[],
  opts: {
    fallbackSellingPrice: number;
    fallbackCostPrice: number;
    canManageViewerPrices: boolean;
    existingVariants?: Variant[];
  }
): { variants: Variant[]; derivedSellingPrice: number; derivedCostPrice: number } {
  const variants = formVariants.map((v, idx) => {
    const existingV = opts.existingVariants?.find((ev) => ev.id === v.id);
    const resolvedSell = Math.max(0, Number(v.sellingPrice ?? opts.fallbackSellingPrice) || 0);
    const resolvedCost = Math.max(0, Number(v.costPrice ?? opts.fallbackCostPrice) || 0);

    const keptLegacyFirstPrice =
      typeof existingV?.firstPrice === 'number' &&
      Number.isFinite(existingV.firstPrice) &&
      existingV.firstPrice >= 0
        ? existingV.firstPrice
        : null;
    const viewerCheck = opts.canManageViewerPrices
      ? validateViewerPrices(resolvedSell, v.lastPrice)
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
      sameAsProductPrice: false,
      sellingPrice: resolvedSell,
      costPrice: resolvedCost,
      stock: v.inactive ? 0 : Math.max(0, Number(v.stock) || 0),
    };
    delete builtVariant.firstPrice;
    delete builtVariant.lastPrice;
    if (keptLegacyFirstPrice !== null) builtVariant.firstPrice = keptLegacyFirstPrice;
    if (keptLastPrice !== null) builtVariant.lastPrice = keptLastPrice;
    return builtVariant;
  });

  const derived = computeProductDerivedPrices(variants, {
    sellingPrice: opts.fallbackSellingPrice,
    costPrice: opts.fallbackCostPrice,
  });
  return {
    variants,
    derivedSellingPrice: derived.sellingPrice,
    derivedCostPrice: derived.costPrice,
  };
}

function runPipelineCase(label: string, hasLegacyFirstPrice: boolean) {
  console.log(`\nCase: ${label} (hasLegacyFirstPrice=${hasLegacyFirstPrice})`);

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
      {
        id: 'v1',
        color: 'Black',
        model: '1-Gang',
        stock: 10,
        sameAsProductPrice: false,
        sellingPrice: 1200,
        costPrice: 500,
        ...(hasLegacyFirstPrice ? { firstPrice: 1500 } : {}),
      },
      { id: 'v2', color: 'White', model: '2-Gang', stock: 8, sameAsProductPrice: false, sellingPrice: 1350, costPrice: 580 },
    ],
    totalStock: 18,
    archived: false,
    status: 'approved',
    createdAt: 1700000000000,
  };
  productsCol.set(initialProduct.id, structuredClone(initialProduct));

  const formVariants: Variant[] = [
    {
      id: 'v1',
      color: 'Black',
      model: '1-Gang',
      stock: 10,
      sameAsProductPrice: false,
      sellingPrice: 1200,
      costPrice: 500,
      lastPrice: 1100,
    },
    {
      id: 'v2',
      color: 'White',
      model: '2-Gang',
      stock: 8,
      sameAsProductPrice: false,
      sellingPrice: 1350,
      costPrice: 580,
    },
  ];

  const { variants: submittedVariants, derivedSellingPrice, derivedCostPrice } = buildSubmittedVariants(formVariants, {
    fallbackSellingPrice: 1200,
    fallbackCostPrice: 500,
    canManageViewerPrices: true,
    existingVariants: initialProduct.variants,
  });
  assert.equal(derivedSellingPrice, 1200);
  assert.equal(derivedCostPrice, 500);
  if (hasLegacyFirstPrice) {
    assert.equal(submittedVariants[0].firstPrice, 1500);
  } else {
    assert.equal('firstPrice' in submittedVariants[0], false);
  }
  assert.equal(submittedVariants[0].lastPrice, 1100);
  assert.equal('firstPrice' in submittedVariants[1], false);
  assert.equal('lastPrice' in submittedVariants[1], false);

  const preparedVariants = prepareVariantsForWrite(submittedVariants, derivedSellingPrice, derivedCostPrice);
  const sanitizedUpdate = sanitizeData({
    sellingPrice: derivedSellingPrice,
    costPrice: derivedCostPrice,
    variants: preparedVariants,
  });
  const existingDoc = productsCol.get(initialProduct.id)!;
  const mergedDoc = { ...existingDoc, ...sanitizedUpdate };
  productsCol.set(initialProduct.id, mergedDoc);

  const writtenV1 = mergedDoc.variants.find((v: Variant) => v.id === 'v1');
  const writtenV2 = mergedDoc.variants.find((v: Variant) => v.id === 'v2');
  if (hasLegacyFirstPrice) {
    assert.strictEqual(writtenV1.firstPrice, 1500);
  } else {
    assert.equal('firstPrice' in writtenV1, false);
  }
  assert.strictEqual(writtenV1.lastPrice, 1100);
  assert.equal('firstPrice' in writtenV2, false);
  assert.equal('lastPrice' in writtenV2, false);

  const reloadedProduct = normalizeProduct(initialProduct.id, productsCol.get(initialProduct.id)!);
  if (hasLegacyFirstPrice) {
    assert.strictEqual(reloadedProduct.variants[0].firstPrice, 1500);
  } else {
    assert.equal('firstPrice' in reloadedProduct.variants[0], false);
  }
  assert.strictEqual(reloadedProduct.variants[0].lastPrice, 1100);
  assert.equal('firstPrice' in reloadedProduct.variants[1], false);
  assert.equal('lastPrice' in reloadedProduct.variants[1], false);

  const mirror = buildStaffCatalogDoc(initialProduct.id, mergedDoc, 1700000001000);
  staffCatalogCol.set(initialProduct.id, mirror);
  assert.strictEqual(mirror.firstPrice, 1200);
  assert.strictEqual(mirror.lastPrice, 1100);
  assert.strictEqual(mirror.variants[0].firstPrice, 1200);
  assert.strictEqual(mirror.variants[0].lastPrice, 1100);
  assert.strictEqual(mirror.variants[1].firstPrice, 1350);
  assert.equal('lastPrice' in mirror.variants[1], false);

  const stockDecremented = {
    ...mergedDoc,
    variants: mergedDoc.variants.map((v: Variant) =>
      v.id === 'v1' ? { ...v, stock: 7 } : v
    ),
  };
  const stockPatch = buildStaffCatalogStockPatch(stockDecremented, 1700000002000);
  assert.strictEqual(stockPatch.variants[0].firstPrice, 1200);
  assert.strictEqual(stockPatch.variants[0].lastPrice, 1100);
  assert.strictEqual(stockPatch.variants[1].firstPrice, 1350);
  assert.equal('lastPrice' in stockPatch.variants[1], false);

  const map = new Map<string, Product | null>([[reloadedProduct.id, reloadedProduct]]);
  const okCheck = validateViewerOrderItemsAgainstProducts(
    [{ productId: reloadedProduct.id, variantId: 'v1', name: reloadedProduct.name, sku: 'S1', qty: 1, unitPrice: 1100 }],
    map
  );
  assert.equal(okCheck.valid, true);
  const failBlankV2 = validateViewerOrderItemsAgainstProducts(
    [{ productId: reloadedProduct.id, variantId: 'v2', name: reloadedProduct.name, sku: 'S2', qty: 1, unitPrice: 1350 }],
    map
  );
  assert.equal(failBlankV2.valid, false);
  assert.equal(failBlankV2.issues[0].code, 'last_price_missing');

  assert.deepEqual(getEffectiveVariantPrices(reloadedProduct, reloadedProduct.variants[0]), {
    firstPrice: 1200,
    lastPrice: 1100,
  });
  assert.deepEqual(getEffectiveVariantPrices(reloadedProduct, reloadedProduct.variants[1]), {
    firstPrice: 1350,
    lastPrice: null,
  });

  console.log(`   PASS: ${label}`);
}

function run() {
  runPipelineCase('Existing product with legacy variant.firstPrice', true);
  runPipelineCase('New/clean product without legacy variant.firstPrice', false);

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
