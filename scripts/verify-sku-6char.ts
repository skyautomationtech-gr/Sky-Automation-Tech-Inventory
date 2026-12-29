/**
 * Comprehensive verification suite for new 6-character SKU rules (Stock Mate).
 * Runs purely in-memory with mocked DB callbacks & asserts all 11 scenarios
 * against the real implementation helpers (no live Firestore writes/reads).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MANUAL_NEW_PRODUCT_SKU_REGEX,
  MANUAL_NEW_SKU_ERROR_MESSAGE,
  NEW_PRODUCT_SKU_REGEX,
  formatNewProductSku,
  generateNextVariantSku,
  getVariantDisplaySku,
  indexToVariantAlphaSuffix,
  isNewFormatProductSku,
  parseNewProductSkuSeq,
  recordSavedNewProductSku,
  resetSkuSequenceCacheForTests,
  resolveSubBrandSkuLetter,
  resolveVariantSkuFallback,
} from '../src/utils/productVariants';
import {
  getNextAutoProductSku,
  normalizeProduct,
  saveNewProductWithSkuRetry,
} from '../src/firebase/db';
import { resolveAutoPreOrderProductSkuAndVariant } from '../src/firebase/preOrderDb';
import { resolveSafeProductDisplay } from '../src/utils/safeProductView';
import { buildStaffCatalogDoc } from '../src/utils/staffCatalog';
import {
  DuplicateProductKeyError,
  normalizeUniqueIndexDocId,
} from '../src/utils/pendingDuplicates';
import type { Product, SubBrand, Variant } from '../src/types';

function needsMigrationCheck(val: string | undefined, skuPrefix: string): boolean {
  if (!val || !val.trim()) return true;
  if (isNewFormatProductSku(skuPrefix)) return false;
  return !val.toUpperCase().startsWith(skuPrefix.toUpperCase());
}

function validateNewProductManualSku(sku: string, isEditMode: boolean): string | null {
  const normalized = sku.trim().toUpperCase();
  if (!normalized) return 'SKU is required.';
  if (!isEditMode && !MANUAL_NEW_PRODUCT_SKU_REGEX.test(normalized)) {
    return MANUAL_NEW_SKU_ERROR_MESSAGE;
  }
  return null;
}

async function run() {
  resetSkuSequenceCacheForTests();

  // 1. Legacy GZ products ignored -> new GZ starts at G00001
  console.log('1. New GZ product ignores old GZ-CHA-BAS-003 -> G00001');
  const queryCounts1 = new Map<string, number>();
  const legacyOnlyProducts: Array<Pick<Product, 'sku'>> = [
    { sku: 'GZ-CHA-BAS-003' },
    { sku: 'GZ-SWI-001' },
    { sku: 'RTX-HUB-012' },
  ];
  const r1 = await getNextAutoProductSku({
    subBrand: 'GZ',
    localProducts: legacyOnlyProducts,
    queryMaxByLetter: async (letter) => {
      queryCounts1.set(letter, (queryCounts1.get(letter) || 0) + 1);
      return 0;
    },
  });
  assert.equal(r1.sku, 'G00001');
  assert.equal(r1.letter, 'G');
  assert.equal(r1.seq, 1);
  assert.equal(NEW_PRODUCT_SKU_REGEX.test(r1.sku), true);
  assert.equal(queryCounts1.get('G'), 1);

  // 2. DB has G00007 -> returns G00008
  console.log('2. DB has G00007 -> returns G00008');
  resetSkuSequenceCacheForTests();
  const queryCounts2 = new Map<string, number>();
  const r2 = await getNextAutoProductSku({
    subBrand: 'GZ',
    localProducts: legacyOnlyProducts,
    queryMaxByLetter: async (letter) => {
      queryCounts2.set(letter, (queryCounts2.get(letter) || 0) + 1);
      return letter === 'G' ? 7 : 0;
    },
  });
  assert.equal(r2.sku, 'G00008');
  assert.equal(queryCounts2.get('G'), 1);

  // 3. RTX independent sequence R00001 + switching back to GZ hits session cache (no extra DB read)
  console.log('3. RTX gets R00001, switching back to GZ uses session cache (query count stays 1)');
  const r3Rtx = await getNextAutoProductSku({
    subBrand: 'RTX',
    localProducts: legacyOnlyProducts,
    queryMaxByLetter: async (letter) => {
      queryCounts2.set(letter, (queryCounts2.get(letter) || 0) + 1);
      return 0;
    },
  });
  assert.equal(r3Rtx.sku, 'R00001');
  assert.equal(queryCounts2.get('R'), 1);

  // Simulate saving G00008 and switching back to GZ
  recordSavedNewProductSku('G00008');
  const r3BackToGz = await getNextAutoProductSku({
    subBrand: 'GZ',
    localProducts: legacyOnlyProducts,
    queryMaxByLetter: async (letter) => {
      queryCounts2.set(letter, (queryCounts2.get(letter) || 0) + 1);
      return 999; // Must NOT be called because session cache is warm!
    },
  });
  assert.equal(r3BackToGz.sku, 'G00009');
  assert.equal(queryCounts2.get('G'), 1, 'Session cache must prevent re-querying DB for G');

  // 4. Local products has higher sequence (G00012) than DB/session (8) -> G00013
  console.log('4. Merges max(dbOrSession, local) + 1 -> G00013');
  const r4LocalHigher = await getNextAutoProductSku({
    subBrand: 'GZ',
    localProducts: [{ sku: 'G00012' }, { sku: 'G00005' }],
    queryMaxByLetter: async () => 8,
  });
  assert.equal(r4LocalHigher.sku, 'G00013');

  // 5. Custom sub-brand letter collision avoidance
  console.log('5. Custom sub-brand letter collision avoidance');
  const makeSubBrand = (code: string, name: string, skuPrefix?: string): SubBrand => ({
    id: code,
    shortCode: code,
    name,
    invoicePrefix: `${code}-INV`,
    accentColor: '#000000',
    active: true,
    isSellingBrand: true,
    createdAt: 0,
    updatedAt: 0,
    ...(skuPrefix ? { skuPrefix } : {}),
  });
  const customSubBrands: SubBrand[] = [
    makeSubBrand('GZ', 'Gadget Zone'),
    makeSubBrand('RTX', 'Raytecx'),
    makeSubBrand('GT', 'Gadget Tech'),
    makeSubBrand('GL', 'Glow Labs', 'L'),
  ];
  assert.equal(resolveSubBrandSkuLetter('GZ', customSubBrands), 'G');
  assert.equal(resolveSubBrandSkuLetter('RTX', customSubBrands), 'R');
  // 'GT' starts with 'G' which is used by 'GZ', so next unused uppercase char from 'GT' is 'T'
  assert.equal(resolveSubBrandSkuLetter('GT', customSubBrands), 'T');
  // Explicit skuPrefix 'L' honored
  assert.equal(resolveSubBrandSkuLetter('GL', customSubBrands), 'L');

  // 6. saveNewProductWithSkuRetry: auto retry up to 3x, fails cleanly on >3, manual never retries, barcode never retries
  console.log('6. saveNewProductWithSkuRetry behavior');
  resetSkuSequenceCacheForTests();
  const baseProductPayload: Omit<Product, 'id'> = {
    name: 'Test Hub',
    sku: 'G00008',
    category: 'Smart Home',
    brand: 'Tuya',
    subBrand: 'GZ',
    costPrice: 500,
    sellingPrice: 1200,
    reorderThreshold: 5,
    images: [],
    variants: [
      { id: 'v1', color: 'Black', model: 'A', variantSku: 'G00008A', stock: 5 },
      { id: 'v2', color: 'White', model: 'B', variantSku: 'CUSTOM-KEEP', stock: 3 },
      { id: 'v3', color: 'Blue', model: 'C', stock: 2 },
    ] as Variant[],
    totalStock: 10,
    archived: false,
    status: 'approved',
    createdAt: Date.now(),
  };

  // 6a: Collides twice (G00008, G00009), succeeds on G00010
  let callCount6a = 0;
  const savedSkus6a: string[] = [];
  const res6a = await saveNewProductWithSkuRetry({
    product: baseProductPayload,
    userId: 'u1',
    userName: 'Admin',
    autoGeneratedSku: true,
    maxRetries: 3,
    addProductFn: async (prod) => {
      callCount6a += 1;
      savedSkus6a.push(prod.sku);
      if (callCount6a <= 2) {
        throw new DuplicateProductKeyError({
          kind: 'sku',
          value: prod.sku,
          existingProductId: 'other-id',
        });
      }
      assert.equal(prod.variants[0].variantSku, 'G00010A', 'Derived variant SKU must advance with product SKU');
      assert.equal(prod.variants[1].variantSku, 'CUSTOM-KEEP', 'Custom manual variant SKU must be preserved');
      assert.equal(prod.variants[2].variantSku, 'G00010C', 'Blank variant SKU gets C suffix');
      return 'new-prod-id-6a';
    },
  });
  assert.deepEqual(savedSkus6a, ['G00008', 'G00009', 'G00010']);
  assert.equal(res6a.savedSku, 'G00010');
  assert.equal(res6a.attempts, 3);

  // 6b: Collides 4 times (>3 max retries) -> throws after 4 attempts
  let callCount6b = 0;
  await assert.rejects(
    () =>
      saveNewProductWithSkuRetry({
        product: baseProductPayload,
        userId: 'u1',
        userName: 'Admin',
        autoGeneratedSku: true,
        maxRetries: 3,
        addProductFn: async (prod) => {
          callCount6b += 1;
          throw new DuplicateProductKeyError({
            kind: 'sku',
            value: prod.sku,
            existingProductId: 'other-id',
          });
        },
      }),
    (err: any) => err?.kind === 'sku' && err?.value === 'G00011'
  );
  assert.equal(callCount6b, 4);

  // 6c: Manual SKU collision never retries silently
  let callCount6c = 0;
  await assert.rejects(
    () =>
      saveNewProductWithSkuRetry({
        product: baseProductPayload,
        userId: 'u1',
        userName: 'Admin',
        autoGeneratedSku: false,
        maxRetries: 3,
        addProductFn: async (prod) => {
          callCount6c += 1;
          throw new DuplicateProductKeyError({
            kind: 'sku',
            value: prod.sku,
            existingProductId: 'other-id',
          });
        },
      }),
    (err: any) => err?.kind === 'sku' && err?.value === 'G00008'
  );
  assert.equal(callCount6c, 1);

  // 6d: Barcode collision does NOT retry SKU
  let callCount6d = 0;
  await assert.rejects(
    () =>
      saveNewProductWithSkuRetry({
        product: baseProductPayload,
        userId: 'u1',
        userName: 'Admin',
        autoGeneratedSku: true,
        maxRetries: 3,
        addProductFn: async () => {
          callCount6d += 1;
          throw new DuplicateProductKeyError({
            kind: 'barcode',
            value: '880123456',
            existingProductId: 'other-id',
          });
        },
      }),
    (err: any) => err?.kind === 'barcode'
  );
  assert.equal(callCount6d, 1);

  // 7. Shared Variant SKU Helper & Legacy Preservation
  console.log('7. Variant SKU helper & legacy preservation');
  assert.equal(indexToVariantAlphaSuffix(0), 'A');
  assert.equal(indexToVariantAlphaSuffix(1), 'B');
  assert.equal(indexToVariantAlphaSuffix(25), 'Z');
  assert.equal(indexToVariantAlphaSuffix(26), 'AA');
  assert.equal(indexToVariantAlphaSuffix(27), 'AB');

  assert.equal(resolveVariantSkuFallback('G00001', 0), 'G00001A');
  assert.equal(resolveVariantSkuFallback('G00001', 25), 'G00001Z');
  assert.equal(resolveVariantSkuFallback('G00001', 26), 'G00001AA');
  assert.equal(resolveVariantSkuFallback('GZ-CHA-BAS-003', 0), 'GZ-CHA-BAS-003-V1');
  assert.equal(resolveVariantSkuFallback('GZ-CHA-BAS-003', 1), 'GZ-CHA-BAS-003-V2');

  assert.equal(
    getVariantDisplaySku('G00001', { variantSku: 'CUSTOM-LEGACY-01' }, 0),
    'CUSTOM-LEGACY-01'
  );
  assert.equal(getVariantDisplaySku('G00001', { variantSku: '' }, 2), 'G00001C');

  assert.equal(
    generateNextVariantSku('G00001', [{ variantSku: 'G00001A' } as Variant]),
    'G00001B'
  );
  assert.equal(
    generateNextVariantSku('GZ-CHA-BAS-003', [{ variantSku: 'GZ-CHA-BAS-003-V1' } as Variant]),
    'GZ-CHA-BAS-003-V2'
  );

  const safeNewView = resolveSafeProductDisplay({
    id: 'p-new',
    name: 'New Lock',
    sku: 'G00001',
    variants: [{ id: 'v1', color: 'Black', model: 'Std', stock: 1 }],
  });
  assert.equal(safeNewView.variants[0].variantSku, 'G00001A');
  const safeLegacyView = resolveSafeProductDisplay({
    id: 'p-old',
    name: 'Old Switch',
    sku: 'GZ-CHA-BAS-003',
    variants: [{ id: 'v1', color: 'Black', model: 'Std', stock: 1 }],
  });
  assert.equal(safeLegacyView.variants[0].variantSku, 'GZ-CHA-BAS-003-V1');

  // 8. Barcode needsMigration check
  console.log('8. Barcode migration guard');
  assert.equal(needsMigrationCheck('880123456', 'G00001'), false);
  assert.equal(needsMigrationCheck('', 'G00001'), true);
  assert.equal(needsMigrationCheck('   ', 'G00001'), true);
  assert.equal(needsMigrationCheck('OLD-123', 'GZ-CHA-BAS-003'), true);
  assert.equal(needsMigrationCheck('GZ-CHA-BAS-003-1', 'GZ-CHA-BAS-003'), false);

  // 9. Manual SKU validation rules (new product vs edit mode)
  console.log('9. Manual SKU validation rules');
  assert.equal(validateNewProductManualSku('G00001', false), null);
  assert.equal(validateNewProductManualSku('AB1234', false), null);
  assert.equal(validateNewProductManualSku('G0001', false), MANUAL_NEW_SKU_ERROR_MESSAGE);
  assert.equal(validateNewProductManualSku('G000001', false), MANUAL_NEW_SKU_ERROR_MESSAGE);
  assert.equal(validateNewProductManualSku('GZ-001', false), MANUAL_NEW_SKU_ERROR_MESSAGE);
  assert.equal(validateNewProductManualSku('GZ-CHA-BAS-003', true), null, 'Existing product edit must remain exempt');

  // 10. Pre-order auto-create helper & read-before-write audit
  console.log('10. Pre-order auto-create helper & transaction ordering check');
  resetSkuSequenceCacheForTests();
  const poAuto = await resolveAutoPreOrderProductSkuAndVariant({
    explicitSku: '',
    subBrand: 'RTX',
    localProducts: [],
    getNextAutoSkuFn: async ({ subBrand, offset }) => ({
      sku: formatNewProductSku('R', 4 + (offset || 0)),
      letter: 'R',
      seq: 4 + (offset || 0),
    }),
  });
  assert.equal(poAuto.sku, 'R00004');
  assert.equal(poAuto.variantSku, 'R00004A');
  assert.equal(poAuto.autoGeneratedSku, true);

  const poExplicit = await resolveAutoPreOrderProductSkuAndVariant({
    explicitSku: 'PO-GZ-2026-1',
    subBrand: 'GZ',
  });
  assert.equal(poExplicit.sku, 'PO-GZ-2026-1');
  assert.equal(poExplicit.variantSku, 'PO-GZ-2026-1-V1');
  assert.equal(poExplicit.autoGeneratedSku, false);

  // Verify read-before-write order in src/firebase/preOrderDb.ts
  const preOrderDbSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/firebase/preOrderDb.ts'),
    'utf8'
  );
  const idxReadUnique = preOrderDbSrc.indexOf('readProductUniqueIndexSnapsInTxn(');
  const idxAssertUnique = preOrderDbSrc.indexOf('assertProductUniqueIndexSnapsFree(');
  const idxNewProdSet = preOrderDbSrc.indexOf('txn.set(newProdRef,');
  const idxWriteUnique = preOrderDbSrc.indexOf('writeProductUniqueIndexesInTxn(txn, uniqueEntries');
  assert.ok(idxReadUnique > 0 && idxAssertUnique > idxReadUnique);
  assert.ok(idxNewProdSet > idxAssertUnique, 'Unique index reads must happen before txn.set(newProdRef)');
  assert.ok(idxWriteUnique > idxNewProdSet, 'Unique index writes must happen alongside txn.set(newProdRef)');

  // 11. CODE128, normalizeProduct, buildStaffCatalogDoc, unique index IDs
  console.log('11. CODE128, normalizeProduct, staffCatalog & uniqueIndex ID compatibility');
  for (const code of ['G00001', 'G00001A', 'G00001AA', 'R99999ZZ']) {
    assert.equal(/^[\x20-\x7E]+$/.test(code), true, `CODE128 printable ASCII check failed for ${code}`);
    const docId = normalizeUniqueIndexDocId('sku', code);
    assert.equal(docId, `sku_${code}`);
    assert.equal(/^[a-zA-Z0-9_-]{1,128}$/.test(docId), true);
  }
  const normalizedNew = normalizeProduct('new-id', {
    name: 'Smart Curtain',
    sku: 'G00001',
    category: 'Smart Home',
    brand: 'Tuya',
    subBrand: 'GZ',
    costPrice: 1000,
    sellingPrice: 1800,
    reorderThreshold: 5,
    variants: [{ id: 'v1', color: 'White', model: 'Std', variantSku: 'G00001A', stock: 3 }],
  });
  assert.equal(normalizedNew.sku, 'G00001');
  assert.equal(normalizedNew.variants[0].variantSku, 'G00001A');

  const catalogDoc = buildStaffCatalogDoc('new-id', normalizedNew, Date.now());
  assert.equal(catalogDoc.sku, 'G00001');
  assert.equal(catalogDoc.variants.length, 1);
  assert.equal(catalogDoc.variants[0].id, 'v1');

  assert.equal(parseNewProductSkuSeq('G00001'), 1);
  assert.equal(parseNewProductSkuSeq('G00001', 'R'), null);
  assert.equal(parseNewProductSkuSeq('GZ-CHA-BAS-003'), null);

  console.log('\nALL 11 6-CHAR SKU VERIFICATION CHECKS PASSED!');
}

run().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
