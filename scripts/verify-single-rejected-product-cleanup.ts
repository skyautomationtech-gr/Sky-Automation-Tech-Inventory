import assert from 'node:assert/strict';
import {
  MAX_REFERENCE_SCAN_TOTAL_DOCS,
  REFERENCE_COLLECTION_LIMITS,
  TARGET_REJECTED_PRODUCT_ID,
  TARGET_REJECTED_PRODUCT_SKU,
  documentReferencesTargetProduct,
  executeSingleRejectedProductDelete,
  formatBengaliNumber,
  previewSingleRejectedProductCleanup,
  setSingleRejectedProductTestAdapter,
  type SingleRejectedProductAdapter,
} from '../src/firebase/singleRejectedProductCleanup';
import type { UserProfile } from '../src/types';

const superAdmin: UserProfile = {
  id: 'sa_1',
  email: 'skyautomationtech@gmail.com',
  name: 'Owner',
  role: 'superadmin',
  active: true,
  status: 'approved',
  subBrandAccess: ['GZ', 'RTX'],
};

const regularAdmin: UserProfile = {
  id: 'adm_1',
  email: 'admin@example.com',
  name: 'Admin',
  role: 'admin',
  active: true,
  status: 'approved',
  subBrandAccess: ['GZ'],
};

interface MockDbState {
  docs: Map<string, Record<string, any>>;
  batches: string[][];
  referenceReads: number;
}

function makeAdapter(state: MockDbState): SingleRejectedProductAdapter {
  const refCols = new Set(['orders', 'invoices', 'stockLogs', 'preOrders', 'stockPurchases']);
  return {
    async getDocByPath(col, id) {
      return state.docs.get(`${col}/${id}`) || null;
    },
    async queryByProductId(col, productId, maxLimit) {
      const out: Array<{ id: string; data: Record<string, any> }> = [];
      for (const [path, data] of state.docs.entries()) {
        if (!path.startsWith(`${col}/`)) continue;
        if (data.productId === productId) {
          out.push({ id: path.slice(col.length + 1), data });
          if (out.length >= maxLimit) break;
        }
      }
      if (refCols.has(col)) state.referenceReads += out.length;
      return out;
    },
    async listDocsBounded(col, maxLimit) {
      const out: Array<{ id: string; data: Record<string, any> }> = [];
      for (const [path, data] of state.docs.entries()) {
        if (!path.startsWith(`${col}/`)) continue;
        out.push({ id: path.slice(col.length + 1), data });
        if (out.length >= maxLimit) break;
      }
      if (refCols.has(col)) state.referenceReads += out.length;
      return out;
    },
    async deletePathsInSingleBatch(paths) {
      state.batches.push([...paths]);
      for (const p of paths) {
        state.docs.delete(p);
      }
    },
  };
}

function makeBaseProduct(overrides: Partial<Record<string, any>> = {}): Record<string, any> {
  return {
    name: 'RIMLO C01 80W ক্যাবল',
    sku: TARGET_REJECTED_PRODUCT_SKU,
    barcodeValue: 'BAR-RIL-001',
    status: 'rejected',
    archived: false,
    totalStock: 0,
    variants: [{ id: 'v1', variantSku: `${TARGET_REJECTED_PRODUCT_SKU}-BK`, stock: 0 }],
    createdAt: 1735000000000,
    ...overrides,
  };
}

async function runTests() {
  // Verify sum of collection limits equals MAX_REFERENCE_SCAN_TOTAL_DOCS (50)
  const limitSum = Object.values(REFERENCE_COLLECTION_LIMITS).reduce((a, b) => a + b, 0);
  assert.equal(limitSum, MAX_REFERENCE_SCAN_TOTAL_DOCS);
  assert.equal(MAX_REFERENCE_SCAN_TOTAL_DOCS, 50);

  // Verify nested reference matcher
  assert.equal(
    documentReferencesTargetProduct({ items: [{ productId: TARGET_REJECTED_PRODUCT_ID }] }),
    true
  );
  assert.equal(
    documentReferencesTargetProduct({ items: [{ linkedProductId: TARGET_REJECTED_PRODUCT_ID }] }),
    true
  );
  assert.equal(
    documentReferencesTargetProduct({ productIds: ['other', TARGET_REJECTED_PRODUCT_ID] }),
    true
  );
  assert.equal(
    documentReferencesTargetProduct({ items: [{ productId: 'someone_else' }] }),
    false
  );

  // 1. Non-Super Admin is blocked
  {
    const state: MockDbState = { docs: new Map(), batches: [], referenceReads: 0 };
    state.docs.set(`products/${TARGET_REJECTED_PRODUCT_ID}`, makeBaseProduct());
    setSingleRejectedProductTestAdapter(makeAdapter(state));
    await assert.rejects(() => previewSingleRejectedProductCleanup(regularAdmin));
    await assert.rejects(() =>
      executeSingleRejectedProductDelete(regularAdmin, { confirmed: true })
    );
    assert.equal(state.batches.length, 0);
  }

  assert.equal(formatBengaliNumber(3), '৩');

  // 2. (গ) status !== 'rejected' (e.g. approved, pending_review, draft, empty) NEVER deletes even with both checkboxes
  for (const badStatus of ['approved', 'pending_review', 'draft', '']) {
    for (const stockPatch of [{ totalStock: 0 }, { totalStock: 3 }]) {
      const state: MockDbState = { docs: new Map(), batches: [], referenceReads: 0 };
      state.docs.set(
        `products/${TARGET_REJECTED_PRODUCT_ID}`,
        makeBaseProduct({ status: badStatus, ...stockPatch })
      );
      setSingleRejectedProductTestAdapter(makeAdapter(state));
      const preview = await previewSingleRejectedProductCleanup(superAdmin);
      assert.equal(preview.canDelete, false, `status=${badStatus} must block delete`);
      assert.equal(preview.requiresNonZeroStockAck, false);
      await assert.rejects(() =>
        executeSingleRejectedProductDelete(superAdmin, {
          confirmed: true,
          confirmNonZeroStock: true,
        })
      );
      assert.equal(state.batches.length, 0);
      assert.equal(state.docs.has(`products/${TARGET_REJECTED_PRODUCT_ID}`), true);
    }
  }

  // 3. (ক) rejected + stock 3 (totalStock or variant stock) WITHOUT second checkbox MUST NOT delete
  for (const badStockPatch of [
    { totalStock: 3 },
    { totalStock: 0, variants: [{ id: 'v1', stock: 3 }] },
  ]) {
    const state: MockDbState = { docs: new Map(), batches: [], referenceReads: 0 };
    state.docs.set(`products/${TARGET_REJECTED_PRODUCT_ID}`, makeBaseProduct(badStockPatch));
    setSingleRejectedProductTestAdapter(makeAdapter(state));
    const preview = await previewSingleRejectedProductCleanup(superAdmin);
    assert.equal(preview.canDelete, true, 'rejected + stock 3 should allow gated delete with 2nd checkbox');
    assert.equal(preview.requiresNonZeroStockAck, true);
    assert.equal(preview.nonZeroStockValue, 3);
    // Missing second checkbox -> blocked!
    await assert.rejects(() =>
      executeSingleRejectedProductDelete(superAdmin, { confirmed: true })
    );
    await assert.rejects(() =>
      executeSingleRejectedProductDelete(superAdmin, {
        confirmed: true,
        confirmNonZeroStock: false,
      })
    );
    assert.equal(state.batches.length, 0);
    assert.equal(state.docs.has(`products/${TARGET_REJECTED_PRODUCT_ID}`), true);
  }

  // 3b. (খ) rejected + stock 3 WITH BOTH checkboxes -> deletes exactly 1 product + owned index docs & records name/SKU/stock 3
  {
    const state: MockDbState = { docs: new Map(), batches: [], referenceReads: 0 };
    state.docs.set(
      `products/${TARGET_REJECTED_PRODUCT_ID}`,
      makeBaseProduct({ totalStock: 3, variants: [{ id: 'v1', variantSku: `${TARGET_REJECTED_PRODUCT_SKU}-BK`, stock: 3 }] })
    );
    state.docs.set('products/other_product', makeBaseProduct({ status: 'approved', totalStock: 5 }));
    state.docs.set('productSkuIndex/sku_SAT-MTA-RIL-001', {
      productId: TARGET_REJECTED_PRODUCT_ID,
      rawValue: TARGET_REJECTED_PRODUCT_SKU,
      kind: 'sku',
    });
    state.docs.set('dashboard_summary/inventory', { outOfStockCount: 2, skuCount: 33 });
    state.docs.set('settings/invoiceCounters', { countersByBrand: { GZ: 5, RTX: 2 } });
    state.docs.set('fin_summary/global', { totalCash: 100000 });

    setSingleRejectedProductTestAdapter(makeAdapter(state));
    const res = await executeSingleRejectedProductDelete(superAdmin, {
      confirmed: true,
      confirmNonZeroStock: true,
    });
    assert.equal(state.batches.length, 1);
    assert.deepEqual(res.deletedProduct, {
      id: TARGET_REJECTED_PRODUCT_ID,
      name: 'RIMLO C01 80W ক্যাবল',
      sku: TARGET_REJECTED_PRODUCT_SKU,
      stock: 3,
      totalStockField: 3,
      variantStockSum: 3,
    });
    assert.deepEqual(
      res.deletedPaths.sort(),
      ['productSkuIndex/sku_SAT-MTA-RIL-001', `products/${TARGET_REJECTED_PRODUCT_ID}`].sort()
    );
    assert.equal(state.docs.has(`products/${TARGET_REJECTED_PRODUCT_ID}`), false);
    assert.equal(state.docs.has('productSkuIndex/sku_SAT-MTA-RIL-001'), false);
    assert.equal(state.docs.has('products/other_product'), true);
    assert.deepEqual(state.docs.get('dashboard_summary/inventory'), { outOfStockCount: 2, skuCount: 33 });
    assert.deepEqual(state.docs.get('settings/invoiceCounters'), { countersByBrand: { GZ: 5, RTX: 2 } });
    assert.deepEqual(state.docs.get('fin_summary/global'), { totalCash: 100000 });
  }

  // 4. (ঘ) Reference in ANY of orders / invoices / stockLogs / preOrders / stockPurchases NEVER deletes (even with rejected + stock 3 + both checkboxes)
  const refCases: Array<[string, Record<string, any>]> = [
    ['orders/o1', { items: [{ productId: TARGET_REJECTED_PRODUCT_ID, qty: 1 }] }],
    ['invoices/i1', { items: [{ productId: TARGET_REJECTED_PRODUCT_ID, qty: 1 }] }],
    ['stockLogs/sl1', { productId: TARGET_REJECTED_PRODUCT_ID, qty: 2 }],
    ['preOrders/po1', { items: [{ linkedProductId: TARGET_REJECTED_PRODUCT_ID }] }],
    ['stockPurchases/sp1', { items: [{ productId: TARGET_REJECTED_PRODUCT_ID, qty: 5 }] }],
  ];
  for (const [docPath, docData] of refCases) {
    const state: MockDbState = { docs: new Map(), batches: [], referenceReads: 0 };
    state.docs.set(`products/${TARGET_REJECTED_PRODUCT_ID}`, makeBaseProduct({ totalStock: 3 }));
    state.docs.set(docPath, docData);
    setSingleRejectedProductTestAdapter(makeAdapter(state));
    const preview = await previewSingleRejectedProductCleanup(superAdmin);
    assert.equal(preview.canDelete, false, `ref in ${docPath} must block delete`);
    await assert.rejects(() =>
      executeSingleRejectedProductDelete(superAdmin, {
        confirmed: true,
        confirmNonZeroStock: true,
      })
    );
    assert.equal(state.batches.length, 0);
  }

  // 5. Missing confirmation blocks deletion
  {
    const state: MockDbState = { docs: new Map(), batches: [], referenceReads: 0 };
    state.docs.set(`products/${TARGET_REJECTED_PRODUCT_ID}`, makeBaseProduct());
    setSingleRejectedProductTestAdapter(makeAdapter(state));
    await assert.rejects(() =>
      executeSingleRejectedProductDelete(superAdmin, { confirmed: false })
    );
    assert.equal(state.batches.length, 0);
  }

  // 6. When ALL gates pass: deletes ONLY 1 product + owned index docs in 1 writeBatch;
  //    preserves foreign-owned index doc, other products, dashboard_summary, counters, and fin_* docs!
  {
    const state: MockDbState = { docs: new Map(), batches: [], referenceReads: 0 };
    state.docs.set(`products/${TARGET_REJECTED_PRODUCT_ID}`, makeBaseProduct());
    state.docs.set('products/other_product', makeBaseProduct({ status: 'approved', totalStock: 5 }));
    state.docs.set('productSkuIndex/sku_SAT-MTA-RIL-001', {
      productId: TARGET_REJECTED_PRODUCT_ID,
      rawValue: 'SAT-MTA-RIL-001',
      kind: 'sku',
    });
    state.docs.set('productSkuIndex/sku_SAT-MTA-RIL-001-BK', {
      productId: 'other_product', // Foreign owner — must NOT be deleted!
      rawValue: 'SAT-MTA-RIL-001-BK',
      kind: 'sku',
    });
    state.docs.set('productBarcodeIndex/bc_BAR-RIL-001', {
      productId: TARGET_REJECTED_PRODUCT_ID,
      rawValue: 'BAR-RIL-001',
      kind: 'barcode',
    });
    state.docs.set('dashboard_summary/inventory', { outOfStockCount: 3, skuCount: 33 });
    state.docs.set('settings/invoiceCounters', { countersByBrand: { GZ: 5, RTX: 2 } });
    state.docs.set('fin_summary/global', { totalCash: 100000 });
    // Add 30 unrelated orders to confirm bounded read cap <= 50
    for (let i = 0; i < 30; i += 1) {
      state.docs.set(`orders/ord_${i}`, { items: [{ productId: 'other_product', qty: 1 }] });
      state.docs.set(`invoices/inv_${i}`, { items: [{ productId: 'other_product', qty: 1 }] });
    }

    setSingleRejectedProductTestAdapter(makeAdapter(state));
    const preview = await previewSingleRejectedProductCleanup(superAdmin);
    assert.equal(preview.canDelete, true);
    assert.ok(preview.totalReferenceDocsScanned <= 50, `ref reads ${preview.totalReferenceDocsScanned} <= 50`);
    assert.equal(preview.ownedIndexDocs.length, 2);
    assert.equal(preview.foreignIndexDocs.length, 1);

    const res = await executeSingleRejectedProductDelete(superAdmin, { confirmed: true });
    assert.equal(state.batches.length, 1, 'must use exactly ONE writeBatch');
    assert.deepEqual(
      res.deletedPaths.sort(),
      [
        'productBarcodeIndex/bc_BAR-RIL-001',
        'productSkuIndex/sku_SAT-MTA-RIL-001',
        `products/${TARGET_REJECTED_PRODUCT_ID}`,
      ].sort()
    );
    assert.deepEqual(res.skippedForeignIndexPaths, ['productSkuIndex/sku_SAT-MTA-RIL-001-BK']);

    // Verify deleted docs are gone
    assert.equal(state.docs.has(`products/${TARGET_REJECTED_PRODUCT_ID}`), false);
    assert.equal(state.docs.has('productSkuIndex/sku_SAT-MTA-RIL-001'), false);
    assert.equal(state.docs.has('productBarcodeIndex/bc_BAR-RIL-001'), false);

    // Verify untouched docs remain intact
    assert.equal(state.docs.has('productSkuIndex/sku_SAT-MTA-RIL-001-BK'), true);
    assert.equal(state.docs.has('products/other_product'), true);
    assert.deepEqual(state.docs.get('dashboard_summary/inventory'), { outOfStockCount: 3, skuCount: 33 });
    assert.deepEqual(state.docs.get('settings/invoiceCounters'), { countersByBrand: { GZ: 5, RTX: 2 } });
    assert.deepEqual(state.docs.get('fin_summary/global'), { totalCash: 100000 });
  }

  setSingleRejectedProductTestAdapter(null);
  console.log('PASS: verify-single-rejected-product-cleanup (all scenarios including non-zero stock 2nd checkbox passed)');
}

runTests().catch((err) => {
  setSingleRejectedProductTestAdapter(null);
  console.error('FAIL:', err);
  process.exit(1);
});
