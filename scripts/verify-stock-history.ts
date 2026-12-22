import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { auth } from '../src/firebase/config';
import {
  addStockLog,
  getProductStockHistoryPage,
  invalidateProductStockHistoryCache,
} from '../src/firebase/db';
import {
  resetCircuitBreaker,
  resetFirestoreMeter,
  setFirestoreMeterEnabled,
  setMeteredFirestoreMockHandlers,
} from '../src/firebase/meteredFirestore';
import {
  buildSidebarGroups,
  normalizeDefaultSubAction,
} from '../src/navigation/sidebarConfig';
import type { StockLog, UserProfile } from '../src/types';

function readText(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function makeMockLogs(productId: string, count: number, baseTs: number): StockLog[] {
  const logs: StockLog[] = [];
  for (let i = 0; i < count; i++) {
    logs.push({
      id: `${productId}-log-${String(i + 1).padStart(3, '0')}`,
      productId,
      productName: `Test Gadget ${productId} (Black / Pro)`,
      type: i % 3 === 0 ? 'in' : i % 3 === 1 ? 'sale' : 'adjustment',
      qty: i % 3 === 0 ? 5 : i % 3 === 1 ? -2 : 1,
      reason: i % 3 === 0 ? 'Supplier Purchase' : i % 3 === 1 ? 'Sale' : 'Stock Audit',
      userId: 'u-super',
      userName: 'Super Admin',
      timestamp: baseTs - i * 60_000,
      beforeQty: 10,
      afterQty: i % 3 === 0 ? 15 : i % 3 === 1 ? 8 : 11,
      refNo: i % 3 === 0 ? `PUR-${i}` : i % 3 === 1 ? `ORD-${i}` : `ADJ-${i}`,
      supplierName: i % 3 === 0 ? 'Apex Supply' : undefined,
      variantId: 'var-1',
    });
  }
  return logs;
}

function extractQueryMeta(q: any): {
  collectionPath: string;
  whereProductId?: string;
  orderByField?: string;
  orderByDir?: string;
  limitVal?: number;
  startAfterDoc?: any;
} {
  const qInternal = q?._query || q;
  const colPath = String(
    qInternal?.path?.segments?.join?.('/') ||
      qInternal?.path?.canonicalString?.() ||
      q?.path ||
      ''
  );
  let whereProductId: string | undefined;
  const filters = qInternal?.filters || [];
  for (const f of filters) {
    const fieldName = f?.field?.segments?.join?.('.') || f?.field?.canonicalString?.() || '';
    const rawVal = f?.value?.stringValue ?? f?.value?.value ?? f?.value;
    if (fieldName === 'productId' && typeof rawVal === 'string') {
      whereProductId = rawVal;
    }
  }
  let orderByField: string | undefined;
  let orderByDir: string | undefined;
  const explicitOrderBy = qInternal?.explicitOrderBy || qInternal?.orderBy || [];
  if (explicitOrderBy.length > 0) {
    const first = explicitOrderBy[0];
    orderByField = first?.field?.segments?.join?.('.') || first?.field?.canonicalString?.() || '';
    orderByDir = first?.dir || first?.direction || 'asc';
  }
  const limitVal =
    typeof qInternal?.limit === 'number'
      ? qInternal.limit
      : typeof qInternal?.limit?.value === 'number'
      ? qInternal.limit.value
      : undefined;
  const startAfterVals = qInternal?.startAt?.values || [];
  const startAfterDoc = q?._startAfterCursor || qInternal?._startAfterCursor || (startAfterVals.length > 0 ? startAfterVals : undefined);

  return {
    collectionPath: colPath,
    whereProductId,
    orderByField,
    orderByDir,
    limitVal,
    startAfterDoc,
  };
}

async function run() {
  // Mock auth.currentUser safely
  const originalAuthDescriptor = Object.getOwnPropertyDescriptor(auth, 'currentUser');
  let mockCurrentUser: any = { uid: 'u-super', email: 'super@example.com', _stopProactiveRefresh: () => {} };
  Object.defineProperty(auth, 'currentUser', {
    configurable: true,
    get: () => mockCurrentUser,
    set: () => {
      // Ignore Firebase Auth background initializeCurrentUser resetting mock user to null
    },
  });

  const baseNow = Date.now();
  let mockNow = baseNow;
  const realDateNow = Date.now;
  Date.now = () => mockNow;

  const dbLogs = [
    ...makeMockLogs('prod-A', 65, baseNow),
    ...makeMockLogs('prod-B', 8, baseNow),
  ];

  let queryCount = 0;
  let recordedQueries: Array<ReturnType<typeof extractQueryMeta>> = [];
  let simulateMissingIndex = false;
  let addedDocs: Array<{ col: string; data: any }> = [];

  // Map cursor sentinel docs cleanly because Firebase SDK query objects may store cursor values in internal structures
  let lastIssuedPageDocs = new Map<string, StockLog>();

  setMeteredFirestoreMockHandlers({
    getDocs: async (q: any) => {
      queryCount += 1;
      const meta = extractQueryMeta(q);
      recordedQueries.push(meta);

      if (simulateMissingIndex) {
        const err: any = new Error('The query requires an index. You can create it here: https://console.firebase.google.com/...');
        err.code = 'failed-precondition';
        throw err;
      }

      // Filter strictly by productId & sort desc by timestamp
      let rows = dbLogs
        .filter((l) => !meta.whereProductId || l.productId === meta.whereProductId)
        .sort((a, b) => b.timestamp - a.timestamp);

      // Extract cursor timestamp/id if startAt exists (Firebase v11 stores values in startAt.position)
      const startAtObj = q?._query?.startAt;
      const rawStartAt = (startAtObj?.position || startAtObj?.values || []) as any[];
      if (rawStartAt.length > 0) {
        assert.equal(startAtObj?.inclusive, false, 'Pagination must use startAfter (inclusive: false)');
        const firstVal = rawStartAt[0];
        const tsCandidate =
          typeof firstVal?.integerValue !== 'undefined'
            ? Number(firstVal.integerValue)
            : typeof firstVal?.doubleValue !== 'undefined'
            ? Number(firstVal.doubleValue)
            : undefined;
        if (typeof tsCandidate === 'number' && Number.isFinite(tsCandidate)) {
          rows = rows.filter((r) => r.timestamp < tsCandidate);
        } else {
          const nameRef = String(rawStartAt[rawStartAt.length - 1]?.referenceValue || '');
          const matchedId = nameRef.split('/').pop();
          if (matchedId && lastIssuedPageDocs.has(matchedId)) {
            const cursorRow = lastIssuedPageDocs.get(matchedId)!;
            rows = rows.filter((r) => r.timestamp < cursorRow.timestamp);
          }
        }
      }

      const lim = meta.limitVal ?? rows.length;
      const sliced = rows.slice(0, lim);
      const docs = sliced.map((r) => {
        lastIssuedPageDocs.set(r.id, r);
        return {
          id: r.id,
          data: () => ({ ...r }),
          _document: {
            key: { path: { segments: ['stockLogs', r.id] } },
          },
        };
      });
      return {
        size: docs.length,
        docs,
        forEach: (cb: (d: any) => void) => docs.forEach(cb),
      };
    },
    addDoc: async (ref: any, data: any) => {
      const colPath = String(ref?.path || ref?._path?.segments?.join?.('/') || 'stockLogs');
      const id = `mock-added-${addedDocs.length + 1}`;
      addedDocs.push({ col: colPath, data });
      dbLogs.push({ id, ...data });
      return { id };
    },
  });

  setFirestoreMeterEnabled(true);
  resetCircuitBreaker();
  resetFirestoreMeter();
  invalidateProductStockHistoryCache();

  try {
    // 1. Opening Stock History tab for prod-A = 1 query, <= 30 items returned (asks for limit 31)
    queryCount = 0;
    recordedQueries = [];
    const page1 = await getProductStockHistoryPage({ productId: 'prod-A', pageSize: 30, cursor: null });
    assert.equal(queryCount, 1, 'First open of Stock History must execute exactly 1 query');
    assert.equal(recordedQueries[0].collectionPath, 'stockLogs', 'Must query stockLogs collection');
    assert.equal(recordedQueries[0].whereProductId, 'prod-A', 'Must filter by productId');
    assert.equal(recordedQueries[0].orderByField, 'timestamp', 'Must order by timestamp');
    assert.equal(recordedQueries[0].orderByDir, 'desc', 'Must order descending');
    assert.equal(recordedQueries[0].limitVal, 31, 'Must request pageSize + 1 (31) to detect hasMore');
    assert.equal(page1.items.length, 30, 'Page 1 must return 30 items');
    assert.equal(page1.hasMore, true, 'Page 1 must report hasMore=true');
    assert.equal(page1.fromCache, false, 'Page 1 must come from Firestore');
    assert.ok(page1.nextCursor, 'Page 1 must return a cursor');

    // 2. Reopen within 2 minutes = 0 queries (cache hit)
    queryCount = 0;
    mockNow = baseNow + 60_000; // +1 min
    const cachedPage = await getProductStockHistoryPage({ productId: 'prod-A', pageSize: 30, cursor: null });
    assert.equal(queryCount, 0, 'Reopen within 2 minutes must execute 0 queries');
    assert.equal(cachedPage.fromCache, true, 'Reopen within 2 minutes must hit cache');
    assert.equal(cachedPage.items.length, 30, 'Cached page 1 must contain 30 items');

    // 3. Load more = 1 query with cursor
    queryCount = 0;
    const page2 = await getProductStockHistoryPage({ productId: 'prod-A', pageSize: 30, cursor: page1.nextCursor });
    assert.equal(queryCount, 1, 'Load more must execute exactly 1 query');
    assert.equal(page2.items.length, 30, 'Page 2 must return next 30 items');
    assert.equal(page2.hasMore, true, 'Page 2 must report hasMore=true (65 total)');
    assert.notEqual(page2.items[0].id, page1.items[0].id, 'Page 2 items must not duplicate page 1');

    // 3b. Reopen within 2 minutes keeps accumulated 60 cached items (0 queries)
    queryCount = 0;
    const cachedBoth = await getProductStockHistoryPage({ productId: 'prod-A', pageSize: 30, cursor: null });
    assert.equal(queryCount, 0, 'Reopen after Load more within 2 minutes must execute 0 queries');
    assert.equal(cachedBoth.items.length, 60, 'Cache should hold accumulated loaded items (60)');

    // 4. Load prod-B cache separately, then mutate prod-A via addStockLog -> only prod-A invalidated!
    queryCount = 0;
    const prodB1 = await getProductStockHistoryPage({ productId: 'prod-B', pageSize: 30, cursor: null });
    assert.equal(queryCount, 1, 'First open for prod-B executes 1 query');
    assert.equal(prodB1.items.length, 8, 'prod-B returns all 8 logs');
    assert.equal(prodB1.hasMore, false, 'prod-B hasMore must be false');

    mockNow = baseNow + 70_000;
    await addStockLog({
      productId: 'prod-A',
      productName: 'Test Gadget prod-A (Black / Pro)',
      type: 'in',
      qty: 12,
      reason: 'Supplier Purchase',
      userId: 'u-super',
      userName: 'Super Admin',
      beforeQty: 15,
      afterQty: 27,
      refNo: 'PUR-NEW',
      supplierName: 'Apex Supply',
      variantId: 'var-1',
    });
    assert.equal(addedDocs.length, 1, 'addStockLog must write a stockLogs record');
    assert.equal(addedDocs[0].col, 'stockLogs', 'addStockLog must write to stockLogs collection');

    // prod-A cache was invalidated -> 1 query
    queryCount = 0;
    const prodAAfterWrite = await getProductStockHistoryPage({ productId: 'prod-A', pageSize: 30, cursor: null });
    assert.equal(queryCount, 1, 'prod-A must re-query after stock change');
    assert.equal(prodAAfterWrite.fromCache, false, 'prod-A must not be served stale after stock change');
    assert.equal(prodAAfterWrite.items[0].refNo, 'PUR-NEW', 'Newest stock log must appear first');

    // prod-B cache is still valid -> 0 queries
    queryCount = 0;
    const prodBCached = await getProductStockHistoryPage({ productId: 'prod-B', pageSize: 30, cursor: null });
    assert.equal(queryCount, 0, 'prod-B cache must stay warm when only prod-A changes');
    assert.equal(prodBCached.fromCache, true, 'prod-B must still hit cache');

    // 5. After 2 minutes TTL expires -> 1 query
    mockNow = baseNow + 70_000 + 2 * 60 * 1000 + 1;
    queryCount = 0;
    const prodAExpired = await getProductStockHistoryPage({ productId: 'prod-A', pageSize: 30, cursor: null });
    assert.equal(queryCount, 1, 'Expired cache (>2 min) must re-query');
    assert.equal(prodAExpired.fromCache, false, 'Expired cache must not report fromCache=true');

    // 6. Missing index -> returns "Stock history needs an index" with strictly 0 fallback queries
    invalidateProductStockHistoryCache('prod-A');
    simulateMissingIndex = true;
    queryCount = 0;
    const indexErrRes = await getProductStockHistoryPage({ productId: 'prod-A', pageSize: 30, cursor: null });
    assert.equal(queryCount, 1, 'Missing index must NOT trigger any fallback query (must be exactly 1 attempt)');
    assert.equal(indexErrRes.indexMissing, true, 'Must flag indexMissing=true');
    assert.equal(indexErrRes.error, 'Stock history needs an index', 'Must return exact missing-index message');
    assert.equal(indexErrRes.items.length, 0, 'Must return empty items on missing index');
    simulateMissingIndex = false;

    // 7. Static & Navigation checks
    const sidebarSrc = readText('src/navigation/sidebarConfig.ts');
    const breadcrumbsSrc = readText('src/components/Breadcrumbs.tsx');
    const stockOpsSrc = readText('src/components/StockOperations.tsx');
    const productMgmtSrc = readText('src/components/ProductManagement.tsx');
    const stockHistoryTabSrc = readText('src/components/ProductStockHistoryTab.tsx');
    const appSrc = readText('src/App.tsx');
    const indexesJson = JSON.parse(readText('firestore.indexes.json'));

    assert.ok(!sidebarSrc.includes('inventory_stock_ledger'), 'sidebarConfig must remove inventory_stock_ledger');
    assert.ok(!sidebarSrc.includes('Master Stock Ledger'), 'sidebarConfig must remove Master Stock Ledger');
    assert.ok(!breadcrumbsSrc.includes('Master Stock Ledger'), 'Breadcrumbs must remove Master Stock Ledger');
    assert.equal(normalizeDefaultSubAction('stock', 'ledger'), 'in', 'normalizeDefaultSubAction(stock, ledger) must not return ledger');
    assert.equal(normalizeDefaultSubAction('stock', undefined), 'in', 'normalizeDefaultSubAction(stock, undefined) must return in');

    // Verify sidebar groups never contain Master Stock Ledger or subAction ledger for any role
    for (const role of ['superadmin', 'admin', 'manager', 'staff', 'reseller'] as const) {
      const groups = buildSidebarGroups({
        user: {
          id: `u-${role}`,
          name: role,
          email: `${role}@x.com`,
          role,
          status: 'active',
          subBrandAccess: ['ALL'],
        } as unknown as UserProfile,
      });
      const invGroup = groups.find((g) => g.id === 'inventory');
      assert.ok(invGroup, `Inventory group expected for ${role}`);
      assert.ok(
        !invGroup!.items.some((it) => it.id === 'inventory_stock_ledger' || it.subAction === 'ledger'),
        `Role ${role} sidebar must not include Master Stock Ledger`
      );
    }

    // Legacy stock/ledger route redirect check in App.tsx
    assert.ok(
      appSrc.includes("setCurrentTab('products')") && appSrc.includes("setProductSubTab('catalog')"),
      'App.tsx must redirect legacy stock/ledger route to Products & Stock'
    );

    // StockOperations must not load global stockLogs(80) on open, and must still call addStockLog
    assert.ok(!stockOpsSrc.includes('getStockLogs('), 'StockOperations must not call getStockLogs');
    assert.ok(!stockOpsSrc.includes('refreshLedger'), 'StockOperations must not contain refreshLedger');
    assert.ok(!stockOpsSrc.includes("activeAction === 'ledger'"), 'StockOperations must not render ledger view');
    assert.ok(stockOpsSrc.includes('addStockLog({'), 'StockOperations must keep writing stockLogs via addStockLog');
    assert.ok(
      stockOpsSrc.includes('invalidateProductStockHistoryCache(selectedProduct.id)'),
      'StockOperations must invalidate product stock history cache after writing'
    );

    // ProductManagement must NOT eagerly fetch stockLogs on drawer open
    assert.ok(!productMgmtSrc.includes('getStockLogs('), 'ProductManagement must not eagerly call getStockLogs on drawer open');
    assert.ok(productMgmtSrc.includes("setDetailModalTab('overview')"), 'ProductManagement must reset modal tab to overview on product open (0 stockLogs reads)');
    assert.ok(
      productMgmtSrc.includes('{isSuperAdmin && (') && productMgmtSrc.includes("detailModalTab === 'stock_history'"),
      'ProductManagement must strictly gate Stock History tab and view behind isSuperAdmin'
    );

    // ProductStockHistoryTab must hard-guard non-Super Admin and support Asia/Dhaka + Load more + summary + client filter
    assert.ok(stockHistoryTabSrc.includes('if (!isSuperAdmin) return null;'), 'ProductStockHistoryTab must return null for non-Super Admin');
    assert.ok(stockHistoryTabSrc.includes('formatDhakaDateTime'), 'ProductStockHistoryTab must format timestamps in Asia/Dhaka');
    assert.ok(stockHistoryTabSrc.includes('Stock history needs an index'), 'ProductStockHistoryTab must display missing index message');
    assert.ok(stockHistoryTabSrc.includes('Load more'), 'ProductStockHistoryTab must include Load more button');
    assert.ok(stockHistoryTabSrc.includes('based on {summary.count} loaded'), 'Summary must label how many loaded rows it covers');

    // Verify existing composite index in firestore.indexes.json
    const hasStockLogIndex = (indexesJson.indexes || []).some(
      (idx: any) =>
        idx.collectionGroup === 'stockLogs' &&
        idx.fields?.length === 2 &&
        idx.fields[0].fieldPath === 'productId' &&
        idx.fields[0].order === 'ASCENDING' &&
        idx.fields[1].fieldPath === 'timestamp' &&
        idx.fields[1].order === 'DESCENDING'
    );
    assert.ok(hasStockLogIndex, 'firestore.indexes.json must have stockLogs (productId ASC, timestamp DESC) composite index');

    console.log('✅ verify-stock-history PASSED:');
    console.log('   - Product Detail drawer open: 0 stockLogs reads');
    console.log('   - Stock History tab open (page 1): 1 query, limit 31, 30 rows returned');
    console.log('   - Load more (page 2): 1 query with cursor, 30 rows returned');
    console.log('   - Reopen within 2 min: 0 queries (cache hit, preserves 60 loaded rows)');
    console.log('   - Cache invalidation on addStockLog: prod-A refreshed (1 query), prod-B stayed cached (0 queries)');
    console.log('   - TTL expiry (>2 min): 1 query');
    console.log('   - Missing index: "Stock history needs an index" with 0 fallback queries');
    console.log('   - Non-Super Admin roles: Stock History tab & component completely hidden');
    console.log('   - Master Stock Ledger removed; legacy route redirects to Products & Stock');
    console.log('   - Stock In / Out / Adjustment still write stockLogs & never read stockLogs(80) on open');
  } finally {
    Date.now = realDateNow;
    setMeteredFirestoreMockHandlers(null);
    if (originalAuthDescriptor) {
      Object.defineProperty(auth, 'currentUser', originalAuthDescriptor);
    }
  }
}

run().catch((err) => {
  console.error('❌ verify-stock-history FAILED:', err);
  process.exit(1);
});
