import assert from 'node:assert/strict';
import {
  PUBLIC_CATALOG_FORBIDDEN_KEYS,
  PUBLIC_CATALOG_MAX_BYTES,
  PUBLIC_CATALOG_MAX_PRODUCTS_PER_DOC,
  buildProductSlug,
  buildPublicCatalogDocs,
  filterPublicImageUrls,
  getUtf8ByteLength,
  inspectPublicCatalogExclusions,
  isCurrentSessionAllowedToRebuildPublicCatalog,
  maybeSchedulePublicCatalogRebuildOnProductChange,
  rebuildPublicCatalog,
  resetPublicCatalogRuntimeForTests,
  resolvePublicVariantStockState,
  schedulePublicCatalogStartupSelfHeal,
  setPublicCatalogSessionRole,
  shouldRebuildPublicCatalogForChange,
} from '../src/utils/publicCatalog';
import {
  DEFAULT_WEB_STORE_SETTINGS,
  WEB_STORE_SUPPORTED_SUB_BRANDS,
} from '../src/types/webStore';
import {
  analyzePublicCatalogIssues,
  canEnableWebStore,
  isValidBdPhone,
  reorderPaymentMethods,
  validatePaymentMethod,
} from '../src/utils/webStoreValidation';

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

// === Web-2 Tests ===
check('Web-2 Gap 2: Catalog hooks silently skip for non-Admin/unapproved/inactive roles', () => {
  const base = makeRichProduct({ id: 'rg_1', sellingPrice: 1000 });
  const priceChanged = makeRichProduct({ id: 'rg_1', sellingPrice: 1200 });

  for (const denied of [
    null,
    { id: 'u1', role: 'staff' as const, status: 'approved' as const, active: true },
    { id: 'u2', role: 'manager' as const, status: 'approved' as const, active: true },
    { id: 'u3', role: 'admin' as const, status: 'pending_approval' as const, active: true },
    { id: 'u4', role: 'admin' as const, status: 'approved' as const, active: false },
  ]) {
    resetPublicCatalogRuntimeForTests();
    setPublicCatalogSessionRole(denied);
    assert.equal(isCurrentSessionAllowedToRebuildPublicCatalog(), false);
    assert.equal(maybeSchedulePublicCatalogRebuildOnProductChange(base, priceChanged, 'test'), false);
  }

  for (const allowed of [
    { id: 'a1', role: 'admin' as const, status: 'approved' as const, active: true },
    { id: 's1', role: 'superadmin' as const, status: 'approved' as const, active: true },
  ]) {
    resetPublicCatalogRuntimeForTests();
    setPublicCatalogSessionRole(allowed);
    assert.equal(isCurrentSessionAllowedToRebuildPublicCatalog(), true);
    assert.equal(maybeSchedulePublicCatalogRebuildOnProductChange(base, priceChanged, 'test'), true);
  }
  resetPublicCatalogRuntimeForTests();
});

check('Web-2 Enable gate: blocks without payment method or valid delivery charge', () => {
  const noPayment = {
    ...DEFAULT_WEB_STORE_SETTINGS,
    enabled: false,
    cod: { enabled: false },
    methods: [],
    banglaQr: { enabled: false, imageUrl: '', caption: '' },
    delivery: { insideDhaka: 70, outsideDhaka: 120, freeAbove: null },
  };
  assert.equal(canEnableWebStore(noPayment).allowed, false);

  const badDelivery = {
    ...noPayment,
    cod: { enabled: true },
    delivery: { insideDhaka: 6000, outsideDhaka: 120, freeAbove: null },
  };
  assert.equal(canEnableWebStore(badDelivery).allowed, false);

  const qrNoImage = {
    ...noPayment,
    banglaQr: { enabled: true, imageUrl: '', caption: 'QR' },
  };
  assert.equal(canEnableWebStore(qrNoImage).allowed, false);

  const validWithCod = { ...noPayment, cod: { enabled: true } };
  assert.equal(canEnableWebStore(validWithCod).allowed, true);

  const validWithMfs = {
    ...noPayment,
    methods: [
      {
        id: 'm1',
        type: 'bkash' as const,
        label: 'bKash',
        accountNumber: '01712345678',
        accountType: 'personal' as const,
        instructions: '',
        enabled: true,
      },
    ],
  };
  assert.equal(canEnableWebStore(validWithMfs).allowed, true);

  const validWithQr = {
    ...noPayment,
    banglaQr: { enabled: true, imageUrl: 'https://ik.imagekit.io/gz/qr.png', caption: '' },
  };
  assert.equal(canEnableWebStore(validWithQr).allowed, true);
});

check('Web-2 BD phone validation & MFS add/reorder/validation', () => {
  assert.equal(isValidBdPhone('01712345678'), true);
  assert.equal(isValidBdPhone('+8801712345678'), true);
  assert.equal(isValidBdPhone('01912-345678'), true);
  assert.equal(isValidBdPhone('01212345678'), false);
  assert.equal(isValidBdPhone('02712345678'), false);
  assert.equal(isValidBdPhone('0171234567'), false);

  assert.equal(
    validatePaymentMethod({ type: 'bkash', label: 'bKash', accountNumber: '01712345678', instructions: '' }).length,
    0
  );
  assert.ok(
    validatePaymentMethod({ type: 'nagad', label: 'Nagad', accountNumber: '12345', instructions: '' }).length > 0
  );
  assert.equal(
    validatePaymentMethod({ type: 'bank', label: 'City Bank', accountNumber: 'AC: 1234567890, Gulshan', instructions: '' }).length,
    0
  );

  const m1 = { id: '1', type: 'bkash' as const, label: 'bKash', accountNumber: '01712345678', accountType: 'personal' as const, instructions: '', enabled: true };
  const m2 = { id: '2', type: 'nagad' as const, label: 'Nagad', accountNumber: '01812345678', accountType: 'agent' as const, instructions: '', enabled: true };
  const m3 = { id: '3', type: 'rocket' as const, label: 'Rocket', accountNumber: '019123456789', accountType: 'merchant' as const, instructions: '', enabled: false };

  const movedUp = reorderPaymentMethods([m1, m2, m3], 1, 'up');
  assert.deepEqual(movedUp.map((m) => m.id), ['2', '1', '3']);
  const movedDown = reorderPaymentMethods(movedUp, 0, 'down');
  assert.deepEqual(movedDown.map((m) => m.id), ['1', '2', '3']);
  const boundaryNoop = reorderPaymentMethods([m1, m2], 0, 'up');
  assert.deepEqual(boundaryNoop.map((m) => m.id), ['1', '2']);
});

check('Web-2 Visibility -> hiddenProductIds bundle reflection & hide-all empty bundle', () => {
  const prods = [makeRichProduct({ id: 'p_a' }), makeRichProduct({ id: 'p_b' }), makeRichProduct({ id: 'p_c' })];
  const oneHidden = buildPublicCatalogDocs(prods, { subBrand: 'GZ', hiddenProductIds: ['p_b'] });
  assert.deepEqual(oneHidden.products.map((p) => p.id), ['p_a', 'p_c']);

  const allHidden = buildPublicCatalogDocs(prods, { subBrand: 'GZ', hiddenProductIds: ['p_a', 'p_b', 'p_c'] });
  assert.equal(allHidden.productCount, 0);
  assert.equal(allHidden.chunkCount, 0);
  assert.deepEqual(allHidden.products, []);
  assert.deepEqual((allHidden.docs[0].data as any).products, []);
});

check('Web-2 Catalog issue analyzer detects missing_image, zero_price, no_variants', () => {
  const issues = analyzePublicCatalogIssues([
    makeRichProduct({ id: 'ok_prod' }),
    makeRichProduct({ id: 'no_img', imageUrls: [], images: [] }),
    makeRichProduct({ id: 'zero_pr', sellingPrice: 0, variants: [{ id: 'v1', stock: 5, sellingPrice: 0 }] }),
    makeRichProduct({ id: 'no_var', variants: [] }),
    makeRichProduct({ id: 'hidden_no_img', imageUrls: [], images: [] }),
  ] as any, ['hidden_no_img'], 'GZ');

  assert.equal(issues.length, 3);
  assert.deepEqual(issues.find((i) => i.productId === 'no_img')?.issues, ['missing_image']);
  assert.deepEqual(issues.find((i) => i.productId === 'zero_pr')?.issues, ['zero_price']);
  assert.deepEqual(issues.find((i) => i.productId === 'no_var')?.issues, ['no_variants']);
});

check('Web-6a Exclusion diagnostic returns Bengali reasons for every exclusion rule and keeps Firestore doc schema unchanged', () => {
  const sampleProducts = [
    makeRichProduct({ id: 'keep_valid', name: 'Valid GZ Charger', subBrand: 'GZ' }),
    makeRichProduct({ id: '', name: 'Missing ID Product', subBrand: 'GZ' }),
    makeRichProduct({ id: 'ex_hidden', name: 'Hidden Product', subBrand: 'GZ' }),
    makeRichProduct({ id: 'ex_rtx', name: 'RTX Brand Product', subBrand: 'RTX' }),
    makeRichProduct({ id: 'ex_sat', name: 'SAT Legacy Product', subBrand: 'SAT' }),
    makeRichProduct({ id: 'ex_nobrand', name: 'No Brand Product', subBrand: '' }),
    makeRichProduct({ id: 'ex_pending', name: 'Pending Product', status: 'pending_review' }),
    makeRichProduct({ id: 'ex_rejected', name: 'Rejected Product', status: 'rejected' }),
    makeRichProduct({ id: 'ex_archived', name: 'Archived Product', archived: true }),
    makeRichProduct({ id: 'ex_del_pending', name: 'Delete Pending Product', deletionStatus: 'pending_approval' }),
    makeRichProduct({ id: 'ex_no_var', name: 'Empty Variants Product', variants: [] }),
    makeRichProduct({
      id: 'ex_inactive_var',
      name: 'All Inactive Variants Product',
      variants: [{ id: 'v_inact', color: 'Black', stock: 4, sellingPrice: 1200, inactive: true }],
    }),
  ];

  const built = buildPublicCatalogDocs(sampleProducts, {
    subBrand: 'GZ',
    hiddenProductIds: ['ex_hidden'],
    updatedAt: 1700000000000,
  });

  const inspected = inspectPublicCatalogExclusions(sampleProducts, {
    subBrand: 'GZ',
    hiddenProductIds: ['ex_hidden'],
  });

  assert.equal(built.productCount, 1);
  assert.equal(built.products[0].id, 'keep_valid');
  assert.deepEqual(built.excludedProducts, inspected);
  assert.equal(built.excludedProducts.length, 11);

  const byName = new Map(built.excludedProducts.map((item) => [item.name, item]));
  assert.deepEqual(byName.get('Missing ID Product')?.reasons, ['missing_id']);
  assert.deepEqual(byName.get('Missing ID Product')?.reasonLabelsBn, ['আইডি নেই']);

  assert.deepEqual(byName.get('Hidden Product')?.reasons, ['hidden']);
  assert.deepEqual(byName.get('Hidden Product')?.reasonLabelsBn, ['লুকানো (দৃশ্যমানতা সেটিংস)']);

  assert.deepEqual(byName.get('RTX Brand Product')?.reasons, ['wrong_subbrand']);
  assert.deepEqual(byName.get('RTX Brand Product')?.reasonLabelsBn, ['সাব-ব্র্যান্ড ভিন্ন (RTX)']);

  assert.deepEqual(byName.get('SAT Legacy Product')?.reasons, ['wrong_subbrand']);
  assert.deepEqual(byName.get('SAT Legacy Product')?.reasonLabelsBn, ['সাব-ব্র্যান্ড ভিন্ন (SAT)']);

  assert.deepEqual(byName.get('No Brand Product')?.reasons, ['wrong_subbrand']);
  assert.deepEqual(byName.get('No Brand Product')?.reasonLabelsBn, ['সাব-ব্র্যান্ড নেই']);

  assert.deepEqual(byName.get('Pending Product')?.reasons, ['unapproved']);
  assert.deepEqual(byName.get('Pending Product')?.reasonLabelsBn, ['অননুমোদিত (অনুমোদনের অপেক্ষায়)']);

  assert.deepEqual(byName.get('Rejected Product')?.reasons, ['unapproved']);
  assert.deepEqual(byName.get('Rejected Product')?.reasonLabelsBn, ['অননুমোদিত (প্রত্যাখ্যাত)']);

  assert.deepEqual(byName.get('Archived Product')?.reasons, ['archived']);
  assert.deepEqual(byName.get('Archived Product')?.reasonLabelsBn, ['আর্কাইভ করা']);

  assert.deepEqual(byName.get('Delete Pending Product')?.reasons, ['pending_deletion']);
  assert.deepEqual(byName.get('Delete Pending Product')?.reasonLabelsBn, ['মুছে ফেলার অপেক্ষায়']);

  assert.deepEqual(byName.get('Empty Variants Product')?.reasons, ['no_variants']);
  assert.deepEqual(byName.get('Empty Variants Product')?.reasonLabelsBn, ['ভ্যারিয়েন্ট নেই']);

  assert.deepEqual(byName.get('All Inactive Variants Product')?.reasons, ['all_variants_inactive']);
  assert.deepEqual(byName.get('All Inactive Variants Product')?.reasonLabelsBn, ['সব ভ্যারিয়েন্ট নিষ্ক্রিয়']);

  // Firestore document payload MUST remain strictly untouched (no excludedProducts persisted)
  const docKeys = Object.keys(built.docs[0].data).sort();
  assert.deepEqual(docKeys, ['hash', 'productCount', 'products', 'subBrand', 'updatedAt', 'version']);
  assert.equal('excludedProducts' in (built.docs[0].data as any), false);
});

async function runAsyncChecks(): Promise<void> {
  try {
    resetPublicCatalogRuntimeForTests();
    setPublicCatalogSessionRole({ id: 'staff_x', role: 'staff', status: 'approved', active: true });
    const staffRes = await rebuildPublicCatalog('GZ', { products: [makeRichProduct()] as any });
    assert.equal(staffRes.written, false);
    assert.equal(staffRes.reason, 'unauthorized_role');
    assert.equal(staffRes.readsUsed, 0);
    assert.equal(staffRes.writesUsed, 0);

    // Gap 3 startup self-heal: skipped for staff, runs once per session for admin
    assert.equal(
      schedulePublicCatalogStartupSelfHeal({ subBrand: 'GZ', delayMs: 5, products: [makeRichProduct()] as any }),
      false
    );

    resetPublicCatalogRuntimeForTests();
    setPublicCatalogSessionRole({ id: 'admin_x', role: 'admin', status: 'approved', active: true });
    assert.equal(
      schedulePublicCatalogStartupSelfHeal({ subBrand: 'GZ', delayMs: 5, products: [] }),
      false,
      'skipped when no products cached'
    );

    let healCalls = 0;
    const first = schedulePublicCatalogStartupSelfHeal({
      subBrand: 'GZ',
      delayMs: 10,
      products: [makeRichProduct()] as any,
      onExecute: () => { healCalls += 1; },
    });
    const second = schedulePublicCatalogStartupSelfHeal({
      subBrand: 'GZ',
      delayMs: 10,
      products: [makeRichProduct()] as any,
      onExecute: () => { healCalls += 1; },
    });
    assert.equal(first, true);
    assert.equal(second, false, 'must run at most once per session');
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(healCalls, 1);

    resetPublicCatalogRuntimeForTests();
    passed += 1;
    console.log('PASS: Web-2 Async: Staff rebuild returns unauthorized_role (0 R/W) & Admin self-heal runs once per session');
  } catch (err: any) {
    failed += 1;
    console.error(`FAIL: Web-2 Async checks -> ${err?.message || err}`);
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

void runAsyncChecks();
