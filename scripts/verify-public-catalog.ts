import assert from 'node:assert/strict';
import {
  PUBLIC_CATALOG_FORBIDDEN_KEYS,
  PUBLIC_CATALOG_MAX_BYTES,
  PUBLIC_CATALOG_MAX_PRODUCTS_PER_DOC,
  buildProductSlug,
  buildPublicCatalogDocs,
  filterPublicImageUrls,
  getUtf8ByteLength,
  resolvePublicVariantStockState,
  shouldRebuildPublicCatalogForChange,
} from '../src/utils/publicCatalog';
import { WEB_STORE_SUPPORTED_SUB_BRANDS } from '../src/types/webStore';

let passed = 0;
let failed = 0;

function check(label: string, fn: () => void): void {
  try {
    fn();
    passed += 1;
    console.log(`PASS: ${label}`);
  } catch (err: any) {
    failed += 1;
    console.error(`FAIL: ${label} -> ${err?.message || err}`);
  }
}

function makeRichProduct(overrides: Record<string, any> = {}): Record<string, any> {
  return {
    id: overrides.id ?? 'prod_alpha_001',
    name: overrides.name ?? 'Ugreen 65W GaN Fast Charger',
    subBrand: overrides.subBrand ?? 'GZ',
    status: overrides.status ?? 'approved',
    archived: overrides.archived ?? false,
    deletionStatus: overrides.deletionStatus ?? null,
    mainCategory: 'Chargers',
    subCategory: 'Wall Chargers',
    childCategory: 'GaN 65W',
    brand: 'Ugreen',
    description:
      overrides.description ??
      'Compact 65W GaN III 3-port fast charger suitable for laptops, tablets, and smartphones with PD 3.0 and PPS support.',
    sellingPrice: 2850,
    purchasePrice: 1750,
    costPrice: 'SECRET_COST_999',
    landedCostTotal: 1920,
    unitLandedCost: 1920,
    chinaUnitCost: 1450,
    shippingCost: 300,
    expectedProfit: 930,
    profit: 930,
    supplierUnitCost: 1450,
    supplierId: 'SECRET_SUPPLIER_666',
    supplierName: 'SECRET_SUPPLIER_NAME_666',
    internalNotes: 'SECRET_NOTE_555',
    notes: 'SECRET_NOTE_555',
    lastPrice: 'SECRET_LASTPRICE_444',
    firstPrice: 'SECRET_FIRSTPRICE_333',
    barcode: 'SECRET_BARCODE_888',
    barcodeValue: 'SECRET_BARCODE_888',
    sku: 'SECRET_SKU_777',
    createdBy: 'SECRET_CREATOR_222',
    createdById: 'uid_secret_222',
    submittedBy: 'SECRET_CREATOR_222',
    approvedBy: 'SECRET_ADMIN_222',
    editHistory: [{ action: 'SECRET_HISTORY_111', at: 1700000000000 }],
    deletionRequestedBy: 'SECRET_CREATOR_222',
    deletionRequestedAt: 1700000000000,
    reorderThreshold: 5,
    imageUrls: [
      'https://ik.imagekit.io/gadgetzu/products/ugreen-65w-1.webp',
      'https://ik.imagekit.io/gadgetzu/products/ugreen-65w-2.webp',
    ],
    images: [
      'https://ik.imagekit.io/gadgetzu/products/ugreen-65w-1.webp',
      'data:image/png;base64,iVBORw0KGgo=',
      'blob:https://example.com/123',
      'http://insecure.example.com/a.jpg',
      'javascript:alert(1)',
      '/relative/path.jpg',
    ],
    createdAt: 1735689600000,
    variants: [
      {
        id: 'var_black',
        color: 'Space Black',
        model: 'Standard',
        stock: 94127,
        reservedQty: 17329,
        reorderThreshold: 5,
        sameAsProductPrice: true,
        sellingPrice: 2850,
        purchasePrice: 1750,
        costPrice: 'SECRET_COST_999',
        lastPrice: 'SECRET_LASTPRICE_444',
        firstPrice: 'SECRET_FIRSTPRICE_333',
        sku: 'SECRET_SKU_777',
        variantSku: 'SECRET_SKU_777',
        barcode: 'SECRET_BARCODE_888',
        barcodeValue: 'SECRET_BARCODE_888',
        supplierUnitCost: 1450,
        reservedForPreOrders: 17329,
        inactive: false,
      },
      {
        id: 'var_white',
        color: 'Ceramic White',
        model: 'EU Plug',
        stock: 3,
        reservedQty: 0,
        sameAsProductPrice: false,
        sellingPrice: 2990,
        inactive: false,
      },
      {
        id: 'var_inactive',
        color: 'Hidden Red',
        model: 'Discontinued',
        stock: 50,
        reservedQty: 0,
        sameAsProductPrice: true,
        sellingPrice: 2850,
        inactive: true,
      },
    ],
    ...overrides,
  };
}

function collectAllKeys(value: unknown, out: Set<string>): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectAllKeys(item, out);
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out.add(k);
    collectAllKeys(v, out);
  }
}

console.log('=== GadgetZu Public Catalog Verification ===\n');

check('Supported sub-brands include GZ and RTX only', () => {
  assert.deepEqual([...WEB_STORE_SUPPORTED_SUB_BRANDS], ['GZ', 'RTX']);
});

check('Inclusion/exclusion filters subBrand, status, archived, deletionStatus, inactive variants, hiddenProductIds', () => {
  const input = [
    makeRichProduct({ id: 'keep_gz', subBrand: 'GZ' }),
    makeRichProduct({ id: 'drop_rtx', subBrand: 'RTX' }),
    makeRichProduct({ id: 'drop_sat', subBrand: 'SAT' }),
    makeRichProduct({ id: 'drop_pending', status: 'pending_review' }),
    makeRichProduct({ id: 'drop_rejected', status: 'rejected' }),
    makeRichProduct({ id: 'drop_archived', archived: true }),
    makeRichProduct({ id: 'drop_del_pending', deletionStatus: 'pending_approval' }),
    makeRichProduct({ id: 'drop_hidden' }),
    makeRichProduct({
      id: 'drop_all_inactive',
      variants: [
        { id: 'v1', color: 'Black', stock: 10, inactive: true, sellingPrice: 100 },
      ],
    }),
    makeRichProduct({ id: 'drop_no_variants', variants: [] }),
  ];

  const built = buildPublicCatalogDocs(input, {
    subBrand: 'GZ',
    hiddenProductIds: ['drop_hidden'],
    updatedAt: 1700000000000,
  });

  assert.equal(built.productCount, 1);
  assert.equal(built.products[0].id, 'keep_gz');
  assert.equal(built.products[0].variants.length, 2, 'inactive variant must be excluded');
});

check('stockState boundary logic (0, reserved==stock, reorderThreshold, default=3, threshold=0)', () => {
  assert.equal(resolvePublicVariantStockState({ stock: 0, reservedQty: 0 }), 'out');
  assert.equal(resolvePublicVariantStockState({ stock: 5, reservedQty: 5 }), 'out');
  assert.equal(resolvePublicVariantStockState({ stock: 5, reservedQty: 7 }), 'out');
  assert.equal(resolvePublicVariantStockState({ stock: 3, reservedQty: 0 }), 'low');
  assert.equal(resolvePublicVariantStockState({ stock: 4, reservedQty: 0 }), 'in');
  assert.equal(
    resolvePublicVariantStockState({ stock: 5, reservedQty: 0, reorderThreshold: 5 }),
    'low'
  );
  assert.equal(
    resolvePublicVariantStockState({ stock: 6, reservedQty: 0, reorderThreshold: 5 }),
    'in'
  );
  assert.equal(
    resolvePublicVariantStockState({ stock: 1, reservedQty: 0, reorderThreshold: 0 }),
    'in'
  );
  assert.equal(
    resolvePublicVariantStockState({ stock: 0, reservedQty: 0, reorderThreshold: 0 }),
    'out'
  );

  // Product rollup: in > low > out
  const allOut = buildPublicCatalogDocs(
    [
      makeRichProduct({
        id: 'p_out',
        variants: [{ id: 'v1', stock: 0, sellingPrice: 100 }],
      }),
    ],
    { subBrand: 'GZ' }
  );
  assert.equal(allOut.products[0].stockState, 'out');

  const mixedLowOut = buildPublicCatalogDocs(
    [
      makeRichProduct({
        id: 'p_low',
        variants: [
          { id: 'v1', stock: 0, sellingPrice: 100 },
          { id: 'v2', stock: 2, sellingPrice: 100 },
        ],
      }),
    ],
    { subBrand: 'GZ' }
  );
  assert.equal(mixedLowOut.products[0].stockState, 'low');

  const mixedInLow = buildPublicCatalogDocs(
    [
      makeRichProduct({
        id: 'p_in',
        variants: [
          { id: 'v1', stock: 2, sellingPrice: 100 },
          { id: 'v2', stock: 10, sellingPrice: 100 },
        ],
      }),
    ],
    { subBrand: 'GZ' }
  );
  assert.equal(mixedInLow.products[0].stockState, 'in');
});

check('Slug generation (ASCII kebab + 6-char id, pure Bengali fallback)', () => {
  assert.equal(
    buildProductSlug('Ugreen 65W GaN Fast Charger!', 'prod_alpha_001'),
    'ugreen-65w-gan-fast-charger-prodal'
  );
  assert.equal(
    buildProductSlug('ওয়্যারলেস মাউস প্রো', 'gz_bengali_99'),
    'product-gz_bengali_99'
  );
  assert.equal(
    buildProductSlug('Anker Soundcore R50i', 'abc123def456'),
    'anker-soundcore-r50i-abc123'
  );
});

check('Price range uses product.sellingPrice inheritance and variant override', () => {
  const built = buildPublicCatalogDocs([makeRichProduct()], { subBrand: 'GZ' });
  const prod = built.products[0];
  assert.equal(prod.priceFrom, 2850);
  assert.equal(prod.priceTo, 2990);
  assert.equal(prod.variants[0].price, 2850);
  assert.equal(prod.variants[1].price, 2990);
});

check('Image URL filter keeps only valid https:// URLs and deduplicates', () => {
  const filtered = filterPublicImageUrls(makeRichProduct());
  assert.deepEqual(filtered, [
    'https://ik.imagekit.io/gadgetzu/products/ugreen-65w-1.webp',
    'https://ik.imagekit.io/gadgetzu/products/ugreen-65w-2.webp',
  ]);
});

check('Deny-list deep scan: zero forbidden keys or secret canary values leak into JSON', () => {
  const built = buildPublicCatalogDocs([makeRichProduct()], {
    subBrand: 'GZ',
    updatedAt: 1735689600000,
  });
  const payload = built.docs[0].data;
  const serialized = JSON.stringify(payload);
  const foundKeys = new Set<string>();
  collectAllKeys(payload, foundKeys);

  for (const forbidden of PUBLIC_CATALOG_FORBIDDEN_KEYS) {
    assert.equal(foundKeys.has(forbidden), false, `Forbidden key leaked: ${forbidden}`);
  }

  const secretCanaries = [
    'SECRET_COST_999',
    'SECRET_BARCODE_888',
    'SECRET_SKU_777',
    'SECRET_SUPPLIER_666',
    'SECRET_SUPPLIER_NAME_666',
    'SECRET_NOTE_555',
    'SECRET_LASTPRICE_444',
    'SECRET_FIRSTPRICE_333',
    'SECRET_CREATOR_222',
    'SECRET_ADMIN_222',
    'SECRET_HISTORY_111',
    '94127',
    '17329',
  ];
  for (const canary of secretCanaries) {
    assert.equal(serialized.includes(canary), false, `Secret canary leaked: ${canary}`);
  }
});

check('Chunking splits when >120 products (125 -> meta + 2 chunks)', () => {
  const many = Array.from({ length: 125 }, (_, i) =>
    makeRichProduct({ id: `prod_${String(i + 1).padStart(3, '0')}` })
  );
  const built = buildPublicCatalogDocs(many, { subBrand: 'GZ', updatedAt: 1700000000000 });
  assert.equal(built.chunkCount, 2);
  assert.equal(built.docs.length, 3);
  assert.equal(built.docs[0].docId, 'GZ');
  assert.equal((built.docs[0].data as any).chunks, 2);
  assert.deepEqual((built.docs[0].data as any).products, []);
  assert.equal(built.docs[1].docId, 'GZ_1');
  assert.equal(built.docs[1].data.products.length, PUBLIC_CATALOG_MAX_PRODUCTS_PER_DOC);
  assert.equal(built.docs[2].docId, 'GZ_2');
  assert.equal(built.docs[2].data.products.length, 5);
});

check('Chunking splits when byte size exceeds 700KB (every chunk <= 700KB)', () => {
  const bigDesc = 'A'.repeat(250 * 1024); // ~250KB each -> 4 products > 700KB
  const heavy = Array.from({ length: 4 }, (_, i) =>
    makeRichProduct({ id: `heavy_${i + 1}`, description: bigDesc })
  );
  const built = buildPublicCatalogDocs(heavy, { subBrand: 'GZ', updatedAt: 1700000000000 });
  assert.ok(built.chunkCount >= 2, `expected >= 2 chunks, got ${built.chunkCount}`);
  for (const entry of built.docs) {
    assert.ok(
      entry.bytes <= PUBLIC_CATALOG_MAX_BYTES,
      `doc ${entry.docId} is ${entry.bytes} bytes > ${PUBLIC_CATALOG_MAX_BYTES}`
    );
  }
});

check('Hash is deterministic across updatedAt and input ordering; changes on public edit', () => {
  const p1 = makeRichProduct({ id: 'p_001', sellingPrice: 1000 });
  const p2 = makeRichProduct({ id: 'p_002', sellingPrice: 2000 });

  const a = buildPublicCatalogDocs([p1, p2], { subBrand: 'GZ', updatedAt: 1000 });
  const b = buildPublicCatalogDocs([p2, p1], { subBrand: 'GZ', updatedAt: 9999999 });
  assert.equal(a.hash, b.hash);

  const p2PriceChanged = makeRichProduct({ id: 'p_002', sellingPrice: 2050 });
  const c = buildPublicCatalogDocs([p1, p2PriceChanged], { subBrand: 'GZ', updatedAt: 1000 });
  assert.notEqual(a.hash, c.hash);

  const p2NameChanged = makeRichProduct({ id: 'p_002', name: 'Renamed Product' });
  const d = buildPublicCatalogDocs([p1, p2NameChanged], { subBrand: 'GZ', updatedAt: 1000 });
  assert.notEqual(a.hash, d.hash);

  const p2StockLow = makeRichProduct({
    id: 'p_002',
    sellingPrice: 2000,
    variants: [
      { id: 'var_black', color: 'Space Black', model: 'Standard', stock: 2, reservedQty: 0, reorderThreshold: 5, sellingPrice: 2000 },
    ],
  });
  const e = buildPublicCatalogDocs([p1, p2StockLow], { subBrand: 'GZ', updatedAt: 1000 });
  assert.notEqual(a.hash, e.hash);
});

check('shouldRebuildPublicCatalogForChange ignores raw stock & internal edits, triggers on public/stockState changes', () => {
  const base = makeRichProduct({
    sellingPrice: 1500,
    variants: [
      { id: 'v1', color: 'Black', model: 'Standard', stock: 20, reservedQty: 0, reorderThreshold: 3, sameAsProductPrice: true, sellingPrice: 1500 },
    ],
  });

  // Raw stock 20 -> 19 (both 'in') => NO rebuild
  const stock19 = {
    ...base,
    variants: [{ ...base.variants[0], stock: 19 }],
  };
  assert.equal(shouldRebuildPublicCatalogForChange(base, stock19), false);

  // Internal-only edits => NO rebuild
  const internalOnly = {
    ...base,
    costPrice: 999,
    purchasePrice: 888,
    sku: 'NEW-SKU',
    barcodeValue: '999999',
    notes: 'Updated internal memo',
    lastPrice: 1200,
  };
  assert.equal(shouldRebuildPublicCatalogForChange(base, internalOnly), false);

  // stockState transition 4 -> 3 ('in' -> 'low') => REBUILD
  const stock4 = { ...base, variants: [{ ...base.variants[0], stock: 4 }] };
  const stock3 = { ...base, variants: [{ ...base.variants[0], stock: 3 }] };
  assert.equal(shouldRebuildPublicCatalogForChange(stock4, stock3), true);

  // stockState transition 1 -> 0 ('low' -> 'out') => REBUILD
  const stock1 = { ...base, variants: [{ ...base.variants[0], stock: 1 }] };
  const stock0 = { ...base, variants: [{ ...base.variants[0], stock: 0 }] };
  assert.equal(shouldRebuildPublicCatalogForChange(stock1, stock0), true);

  // Price change => REBUILD
  assert.equal(shouldRebuildPublicCatalogForChange(base, { ...base, sellingPrice: 1600 }), true);

  // Archive toggle => REBUILD
  assert.equal(shouldRebuildPublicCatalogForChange(base, { ...base, archived: true }), true);

  // Image change => REBUILD
  assert.equal(
    shouldRebuildPublicCatalogForChange(base, {
      ...base,
      imageUrls: ['https://ik.imagekit.io/gadgetzu/products/new.webp'],
    }),
    true
  );

  // Sub-brand change => REBUILD
  assert.equal(shouldRebuildPublicCatalogForChange(base, { ...base, subBrand: 'RTX' }), true);
});

// Print sample single-product JSON & realistic size measurements (33 / 100 / 300 products)
const sampleBuilt = buildPublicCatalogDocs([makeRichProduct()], {
  subBrand: 'GZ',
  updatedAt: 1735689600000,
});
console.log('\n--- Sample Single Public Product JSON ---');
console.log(JSON.stringify(sampleBuilt.products[0], null, 2));

console.log('\n--- Measured Payload Size Estimates (typical rich product) ---');
for (const count of [33, 100, 300]) {
  const dataset = Array.from({ length: count }, (_, i) =>
    makeRichProduct({ id: `prod_${String(i + 1).padStart(4, '0')}` })
  );
  const res = buildPublicCatalogDocs(dataset, { subBrand: 'GZ', updatedAt: 1735689600000 });
  const maxDocBytes = Math.max(...res.docs.map((d) => d.bytes));
  console.log(
    `  ${count} products -> total ${(res.totalBytes / 1024).toFixed(1)} KB, ` +
      `docs=${res.docs.length} (chunks=${res.chunkCount}), ` +
      `maxDoc=${(maxDocBytes / 1024).toFixed(1)} KB`
  );
}

console.log(`\nSingle sample product JSON bytes: ${getUtf8ByteLength(JSON.stringify(sampleBuilt.products[0]))} bytes`);
console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
