import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  formatVariantLabel,
  getActiveVariants,
  getProductSellingPriceRange,
  getProductCostPriceRange,
  getProductAvailableStock,
  isProductOrAnyVariantLowStock,
  computeProductInventoryValue,
  resolveVariantByOrderItem,
  doesProductMatchQuery,
} from '../src/utils/productVariants';
import {
  UNKNOWN_PRODUCT_FIELD,
  resolveSafeProductDisplay,
} from '../src/utils/safeProductView';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test('missing fields fall back to — অজানা —', () => {
  const view = resolveSafeProductDisplay({ id: 'p-empty' } as any, [], []);
  assert.equal(view.name, UNKNOWN_PRODUCT_FIELD);
  assert.equal(view.sku, UNKNOWN_PRODUCT_FIELD);
  assert.equal(view.category, UNKNOWN_PRODUCT_FIELD);
  assert.equal(view.brand, UNKNOWN_PRODUCT_FIELD);
  assert.equal(view.categoryBroken, false);
  assert.equal(view.brandBroken, false);
  assert.equal(view.reorderThreshold, 5);
  assert.deepEqual(view.variants, []);
});

test('broken category and brand references are flagged safely without crashing', () => {
  const view = resolveSafeProductDisplay(
    {
      id: 'p-broken',
      name: 'Broken Ref Product',
      sku: 'GZ-BRK-001',
      category: 'Deleted Category',
      brand: 'Deleted Brand',
      variants: [],
    } as any,
    [{ id: 'c1', name: 'Cables' }],
    [{ id: 'b1', name: 'Anker' }]
  );
  assert.equal(view.category, 'Deleted Category');
  assert.equal(view.categoryBroken, true);
  assert.equal(view.brand, 'Deleted Brand');
  assert.equal(view.brandBroken, true);
  assert.deepEqual(view.variants, []);
});

test('null/undefined variants and malformed variant fields never crash', () => {
  const malformedProduct: any = {
    id: 'p-malformed',
    name: null,
    sku: undefined,
    sellingPrice: 500,
    costPrice: 300,
    variants: [
      null,
      undefined,
      {
        id: 'v-bad',
        color: null,
        model: undefined,
        stock: Number.NaN,
        reservedQty: -3,
      },
      {
        color: '  Black  ',
        model: 123,
        stock: 7,
        variantNote: 'Pro',
      },
    ],
  };

  const view = resolveSafeProductDisplay(malformedProduct, null, null);
  assert.equal(view.name, UNKNOWN_PRODUCT_FIELD);
  assert.equal(view.variants.length, 2);
  assert.equal(view.variants[0].color, UNKNOWN_PRODUCT_FIELD);
  assert.equal(view.variants[0].model, UNKNOWN_PRODUCT_FIELD);
  assert.equal(view.variants[0].stock, 0);
  assert.equal(view.variants[0].reservedQty, 0);
  assert.ok(view.variants[0].barcodeValue.includes('SKU-VAR-V1'));
  assert.equal(view.variants[1].color, 'Black');
  assert.equal(view.variants[1].model, '123');
  assert.equal(view.variants[1].displayLabel, 'Black • 123 (Pro)');

  // All productVariants helpers must handle null/undefined entries safely
  assert.equal(getActiveVariants(malformedProduct).length, 2);
  assert.equal(getProductSellingPriceRange(malformedProduct).min, 500);
  assert.equal(getProductCostPriceRange(malformedProduct).min, 300);
  assert.equal(getProductAvailableStock(malformedProduct), 7);
  assert.equal(typeof isProductOrAnyVariantLowStock(malformedProduct), 'boolean');
  assert.equal(computeProductInventoryValue(malformedProduct), 2100);
  assert.equal(resolveVariantByOrderItem(malformedProduct, 'v-bad')?.id, 'v-bad');
  assert.equal(doesProductMatchQuery(malformedProduct, 'black'), true);
  assert.equal(formatVariantLabel(null), 'Standard');
  assert.equal(formatVariantLabel({ color: null, model: undefined } as any), 'Default - Standard');
});

test('variants: null and variants: undefined render safely', () => {
  const pNull: any = { id: 'p-null-v', name: 'No Var', sku: 'NV-1', variants: null, totalStock: 4 };
  const pUndef: any = { id: 'p-undef-v', name: 'No Var 2', sku: 'NV-2' };
  assert.equal(resolveSafeProductDisplay(pNull).variants.length, 0);
  assert.equal(resolveSafeProductDisplay(pUndef).variants.length, 0);
  assert.equal(getProductAvailableStock(pNull), 4);
  assert.equal(getProductAvailableStock(pUndef), 0);
});

test('static checks: Product Overview modal portal, z-index, backdrop, Escape, ErrorBoundary, and .sm-page-enter', () => {
  const root = process.cwd();
  const pm = fs.readFileSync(path.join(root, 'src/components/ProductManagement.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/index.css'), 'utf8');
  const barcode = fs.readFileSync(path.join(root, 'src/components/Barcode.tsx'), 'utf8');

  assert.ok(pm.includes('FULL SCREEN PRODUCT OVERVIEW MODAL (Portaled to document.body'), 'Overview modal should be portaled');
  assert.ok(pm.includes('className="fixed inset-0 z-[90] overflow-y-auto flex items-center justify-center p-3 sm:p-6"'), 'Overview modal should use z-[90] and overflow-y-auto');
  assert.ok(pm.includes('aria-hidden="true"\n                  className="fixed inset-0 bg-[var(--color-overlay)] backdrop-blur-sm"\n                  onClick={() => setSelectedProduct(null)}'), 'Backdrop click-outside handler missing');
  assert.ok(pm.includes("if (e.key !== 'Escape') return;"), 'Escape key handler missing');
  assert.ok(pm.includes('fallbackTitle="পণ্যের তথ্য দেখানো যায়নি"'), 'Overview modal ErrorBoundary missing');
  assert.ok(pm.includes('fallbackTitle="পণ্য এডিট ফর্ম খোলা যায়নি"'), 'ProductFormModal ErrorBoundary missing');
  assert.ok(!pm.includes('v.color.trim()'), 'Unsafe v.color.trim() still present');
  assert.ok(!pm.includes('v.model.trim()'), 'Unsafe v.model.trim() still present');

  const smPageEnterMatch = css.match(/\.sm-page-enter\s*\{[^}]*\}/);
  assert.ok(smPageEnterMatch, '.sm-page-enter block not found');
  assert.ok(!smPageEnterMatch[0].includes('will-change'), '.sm-page-enter should not force permanent will-change containing block');
  const kfMatch = css.match(/@keyframes\s+smPageEnter\s*\{[\s\S]*?\n\}/);
  assert.ok(kfMatch && kfMatch[0].includes('transform: none;'), 'smPageEnter keyframe should finish with transform: none');

  assert.ok(barcode.includes('try {') && barcode.includes('catch (err)'), 'Barcode should catch JsBarcode errors');
});

console.log(`ALL PASSED (${passed} checks)`);
