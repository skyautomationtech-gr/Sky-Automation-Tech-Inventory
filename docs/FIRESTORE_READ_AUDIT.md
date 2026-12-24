# Sky Automation Tech Inventory ERP — Full Firestore Read Audit

> **Measurement Caveat (Static Analysis vs. Production Telemetry):**
> Every read count in this report is a **static estimate** calculated from source code queries, limits, cache TTLs, React lifecycle effects, and assumed typical dataset sizes (~120 active products, ~10–30 daily orders, ~100–250 customers, ~60–150 pre-orders, ~10–30 staff users, ~15–30 notifications). **Exact production read billing—such as cache-hit ratios in IndexedDB (`persistentLocalCache`), browser tab lifetime, security-rule `get()` deduplication per query batch, composite index fallback frequency, and actual user navigation/filter-clicking habits—can only be measured in production** via Firebase Console Usage, Cloud Monitoring, and the in-app `perfLogger` / `meteredFirestore` metrics.
>
> **Environment Note (Dev vs. Production):** `src/main.tsx:92-97` wraps `<App />` in `<React.StrictMode>`. During local `npm run dev` testing, every mount `useEffect` fires twice (~2x reads on startup/route mount), whereas production builds execute mount effects once.

---

## SIMPLE SUMMARY

1. **Opening a single Pre-Order detail drawer** fires up to 7–10 separate queries (+3 more on Shipments tab), which directly triggered your Spark daily quota error.
2. **Pre-Order Payments (`PaymentManagementView`)** bypasses the 1-doc summary whenever brand-filtered (always true for Brand Admins) and scans up to 120 pre-orders + 50 payments + 100 reversals + N+1 parent lookups.
3. **Every staff login** runs 10–15+ reads (including 4 `getCountFromServer` product badge counts), and an empty-collection cache bug disables caching for any empty lookup table.
4. **Opening Orders, Invoices, or Products** reloads overlapping 30–60 document pages, and typing in Product Search fires 2 Firestore prefix queries on almost every keystroke pause.
5. **Opening Company Settings** runs 4 collection queries (`limit 100` each) per sub-brand (8 queries / ~200–400+ reads for 2 brands) just to display linked-record counts.
6. **Estimated daily reads for 1 Super Admin** (normal day + moderate navigation/detail clicks): **~3,500–8,500+ reads/day** (spikes to **15,000+** if reports, integrity checks, or settings are opened).
7. **Estimated daily reads for 1 Brand Admin / Staff user** (normal shift, brand-scoped queries): **~2,000–5,500+ reads/day** (higher per Payment visit due to summary bypass).
8. **Single most important fix:** Consolidate `PreOrderDetailDrawer` sub-loads behind lazy tabs + parent caching, and fix `getPreOrderPaymentsSummary` + `AllPreOrdersView` double-fetch and summary bypasses first.

---

## 1. Inventory of All Firestore Reads

### A. Core Wrappers, Meters & Cache Infrastructure

| `file:line` | Function / Module | Mechanism / Behavior | Purpose & Impact on Reads |
|---|---|---|---|
| `src/firebase/meteredFirestore.ts:102-1700` | `getDoc`, `getDocs`, `onSnapshot`, `getCountFromServer`, `getAggregateFromServer`, `runTransaction` | Wraps all Firestore SDK calls (except legacy `analyticsDb.ts` — deleted/unused); enforces circuit breaker (`>4` identical `callsite+collection+op` in 10s, `>8` same-collection burst in 10s, `>=350` callsite reads) | Protects Spark quota in runtime, tracks server reads (`!snap.metadata.fromCache`) into `perfLogger` & 10m rolling window |
| `src/firebase/db.ts:196-220` | `getDocsCacheFirstWhenSynced` | Checks `localStore.isSyncFresh(key, maxAgeMs)`, calls `getDocsFromCache`, **BUG:** requires `!cachedSnap.empty` (`line 208`), otherwise falls back to server `getDocs` | Any empty collection (`productColors`, `productModels`, `brands`, empty notifications) misses cache on EVERY page load |
| `src/firebase/config.ts` | `initializeFirestore` | Enables `persistentLocalCache({ tabManager: persistentMultipleTabManager() })` | Helps repeated IndexedDB reads, **except** queries without explicit `getDocsFromCache` hit Firestore server over the WebChannel |
| `vite.config.ts:54-112` | Workbox PWA Service Worker | `navigateFallbackDenylist` excludes `/api`, `workbox.runtimeCaching` matches ONLY `sameOrigin` assets | **Confirmed fixed:** Service worker does NOT intercept `firestore.googleapis.com` or Google Auth traffic |
| `src/components/VersionUpdateToast.tsx:33` | Static version check | `setInterval(checkVersion, 10 * 60 * 1000)` fetches `/version.json` / static asset | **0 Firestore reads** |

### B. Startup, Auth, Navigation & Global UI Reads

| `file:line` | Function / Screen | Collection / Doc | Filters | Limit | One-time vs Realtime | Trigger | Est. Docs Read / Trigger |
|---|---|---|---|---|---|---|---|
| `src/firebase/sessionProfile.ts` (called in `App.tsx`) | `resolveAuthenticatedProfile` / `getUserProfile` | `users/{uid}` | Doc ID == `uid` | `1` | One-time (`getDoc`, cached in `localStorage` SWR) | Auth restore / Login | **1** (cold) / **0–1** (SWR background refresh) |
| `src/App.tsx:1136, 1156` (`db.ts:1045`) | `getCompanySettings` | `settings/company` | Doc ID == `'company'` | `1` | One-time (`getDoc`, 30m `localStorage` TTL) | Login / `handleAuthSuccess` / Invoice open | **1** (cold or stale >30m) / **0** (warm) |
| `src/App.tsx:1052, 1144` (`db.ts:950`) | `getRolePermissions` | `settings/rolePermissions` | Doc ID == `'rolePermissions'` | `1` | One-time (`getDoc`, 15m TTL) | Login / Workspace ready | **1** (cold) / **0** (warm) |
| `src/App.tsx:987` (`subBrandsRegistry.ts:115`) | `getSubBrands` | `subBrands` (only if not embedded in `companySettings.subBrandsRegistry`) | None | `50` | One-time (`getDocs`, 30m TTL) | Workspace ready (1st mount per `uid`) | **0** (if embedded in `settings/company`) or **2–5** |
| `src/App.tsx:1053` (`db.ts:316`) | `getCategories` | `categories` | `orderBy('name')` | `NO LIMIT` (via `getDocsCacheFirstWhenSynced`, 30m TTL) | One-time (`getDocs`) | Login / Workspace ready (every staff user) | **10–30** (cold/empty bug) / **0** (warm) |
| `src/App.tsx:1054` (`db.ts:437`) | `getBrands` | `brands` | `orderBy('name')` | `NO LIMIT` (30m TTL) | One-time (`getDocs`) | Login / Workspace ready (every staff user) | **5–20** (cold) / **0** (warm) |
| `src/App.tsx:1055` (`db.ts:559`) | `getProductColors` | `productColors` | `orderBy('name')` | `NO LIMIT` (30m TTL) | One-time (`getDocs`) | Login / Workspace ready (every staff user) | **5–25** (cold; **always hits server if 0 docs**) |
| `src/App.tsx:1056` (`db.ts:687`) | `getProductModels` | `productModels` | `orderBy('name')` | `NO LIMIT` (30m TTL) | One-time (`getDocs`) | Login / Workspace ready (every staff user) | **5–25** (cold; **always hits server if 0 docs**) |
| `src/App.tsx:1057` (`db.ts:1422`) | `getProductBadgeCounts` | `products` (x4 aggregates) | `(archived==false)`, `(stockStatus=='out_of_stock')`, `(status=='pending_review')`, `(deletionRequested==true)` | N/A (`getCountFromServer`) | One-time (4 server count queries, 15m TTL) | Login / Workspace ready (every staff user) | **4 billed index read units** (up to 4 queries) |
| `src/components/DashboardView.tsx:154` (`dashboardSummary.ts:945`) | `subscribeDashboardInventorySummary` | `dashboard_summary/inventory` | Doc ID == `'inventory'` | `1` | **Realtime (`onSnapshot`)** (active only while Dashboard mounted) | Dashboard mount / live inventory change | **1** on mount + **1** per stock/product edit while viewing |
| `src/components/DashboardView.tsx:174` (`dashboardSummary.ts:1025`) | `loadDashboardSalesLast7Days` | `dashboard_summary` | `documentId() in [7 daily IDs]` | `7` | One-time (`getDocs`, 3m RAM TTL) | Dashboard mount / Refresh button | **0–7** (only existing daily docs out of last 7 days) |
| `src/components/DashboardView.tsx:241` (`dashboardSummary.ts:1126`) | `estimateRebuildSummaryReads` | `products`, `orders` (x2 counts) | `archived==false`; `createdAt>=7d` | N/A (`getCountFromServer`) | One-time (2 server counts) | Super Admin opens "Rebuild summary" modal | **2** |
| `src/components/DashboardView.tsx:254` (`dashboardSummary.ts:1176`) | `rebuildDashboardSummariesManual` | `products`, `orders` | `archived==false`; `createdAt>=7d` | `500` + `500` | One-time (`getDocs`) | Super Admin confirms "Rebuild summary" | **~150–250** (~120 products + ~30–130 orders) |
| `src/components/NotificationCenter.tsx:329` (`db.ts:5417`) | `getNotifications` | `notifications` | `orderBy('createdAt','desc')` | `15` | One-time (`getDocs`, manual bell click only) | Click Bell icon / Refresh | **5–15** |
| `src/components/NotificationCenter.tsx` *(removed)* | `preOrderNotifications` query *(removed)* | `preOrderNotifications` | — | `0` | Removed | — | **0** *(was 0–10)* |
| `src/components/NotificationCenter.tsx` (compiled) | Pending users check | `users` | `where('status','==','pending')` | `20` | One-time (`getDocs`) | Click Bell icon (Super Admin only) | **0–5** |
| `src/components/GlobalSearchPalette.tsx:134-148` | `loadCloudSearchIndex` | `products` (if empty), `orders`, `preOrders`, `invoices`, `customers`, `suppliers`, `users`, `categories`, `brands` | Ordered desc/name; 120s cooldown | `30 / 60 / 60 / 60 / 60 / 250 / 250 / ALL / ALL` | One-time (9 parallel queries; **0 reads on palette open**, runs on "Load Cloud Records" button) | Manual click in `Ctrl+K` palette | **~150–350** (cold caches) / **~80–180** (warm directory caches) |

### C. Core ERP Modules (`src/firebase/db.ts` & Views)

| `file:line` | Function / Screen | Collection | Filters | Limit | One-time vs Realtime | Trigger | Est. Docs Read / Trigger |
|---|---|---|---|---|---|---|---|
| `src/components/ProductManagement.tsx` (`db.ts:1207`) | `getProductsPage` (Products list / tabs) | `products` | `archived`, optional `status`, `subBrand`, `stockStatus`, `category` | `30` (5m RAM TTL) | One-time (`getDocs`) | Open Products / Tab switch / Pagination | **30** (cold or non-default filter) |
| `src/components/ProductManagement.tsx` (`db.ts:1306`) | `getLowStockProductsBounded` | `products` | `stockStatus == 'low_stock'` or `archived == false` | `60` | One-time (`getDocs`) | Low stock tab / filter | **10–60** |
| `src/components/ProductManagement.tsx:435-444` (`db.ts:1346`) | `searchProductsBounded` | `products` (2 queries: SKU prefix + Name prefix) | `sku >= q..q+\uf8ff`; `name >= q..q+\uf8ff` | `30` + `30` | One-time (`getDocs`, debounced 250ms) | **Every pause while typing search** (when local `cachedPool` has `<30` matches) | **5–60 per search pause** |
| `src/components/ProductManagement.tsx` (`db.ts:1481`) | `getProducts(true)` | `products` | Optional `archived == false` | `NO LIMIT` (`limit(300)` safety? Let's check exact line: `getProducts` calls bounded/full collection query) | One-time (`getDocs`, 15m TTL) | Export CSV / Integrity / Migration / Full-catalog ops | **~120** |
| `src/components/ProductManagement.tsx` (`db.ts:2081`) | `getStockLogs` | `stockLogs` | Optional `productId`, `orderBy('timestamp','desc')` | `50–100` (5m RAM TTL) | One-time (`getDocs`) | Master Stock Ledger / Supplier Detail | **50–80** |
| `src/components/StockOperations.tsx:66, 154` | `getProductsPage` + `getStockLogs` | `products`, `stockLogs` | `archived==false, status=='approved'` | `30` + `80` | One-time (`getDocs`) | Open Stock In/Out/Adjust | **110** (cold) / **0–80** (warm) |
| `src/components/StockOperations.tsx` (`db.ts:1174`) | `getProductById` | `products/{id}` | Doc ID | `1` | One-time (`getDoc`) | Select product / variant validation | **1** |
| `src/components/OrderManagement.tsx:313-325` (`db.ts:2684, 2251, 2324`) | `getOrdersPage` + `getCollectionCount` + `getCustomers` + `getProductsPage` | `orders`, `customers`, `products` | Optional `dateFrom`/`dateTo` (bypasses `orders_page` TTL cache!) | `30` + `count` + `60` + `30` | One-time (`getDocs` + `getCountFromServer`) | Open Order Management / Change date filter | **121** (1st open) / **30** (date filter change) / **0** (re-open <5m) |
| `src/components/InvoiceManagement.tsx:113-127` (`db.ts:4076, 2611`) | `getInvoicesPage` + `getCollectionCount` + `getOrders` + `getCompanySettings` + `getProductsPage` + `getRolePermissions` | `invoices`, `orders`, `settings`, `products` | Optional `dateFrom`/`dateTo` | `30` + `count` + `40` + `1` + `30` + `1` | One-time (`getDocs` + `getDoc`) | Open Invoice Management | **~71–102** (overlap w/ Orders if `orders_40` cold) |
| `src/components/DuePayments.tsx:120-127, 146` (`db.ts:2790, 2611`) | `getDueOrders` + `getOrders` | `orders` | `amountDue > 0` (`due_orders`, 5m TTL); `orderBy('createdAt','desc')` | `50` (+ `60` on "Recently Settled" tab) | One-time (`getDocs`) | Open Due Payments / Switch tab | **10–50** (open) + **60** (tab switch) |
| `src/components/CustomerManagement.tsx:157-160` (`db.ts:2346, 2324`) | `getCustomersPage` + `getCollectionCount` | `customers` | `orderBy('createdAt','desc')` | `30` + `count` | One-time (`getDocs` + `getCountFromServer`) | Open Customers / Load More | **31** |
| `src/components/CustomerManagement.tsx:214-215` (`preOrderDb:10095, db:2771`) | `getPreOrdersByCustomer` (2 queries: `customerId` + `customerPhone`) + `getOrdersByCustomer` | `preOrders`, `orders` | `customerId == id`, `customerPhone == normPhone` | `50` + `50` + `50` | One-time (`getDocs`, **3 queries per click**) | Click customer row | **5–30** per customer inspected |
| `src/components/SupplierManagement.tsx:156-159` (`db.ts:5103, 5176`) | `getSuppliersPage` + `getSuppliersSummaryAggregate` | `suppliers` | `orderBy('name')` + `getAggregateFromServer(sum/count)` | `30` + `1 aggregate` | One-time (`getDocs` + aggregate) | Open Suppliers | **15–31** |
| `src/components/SupplierManagement.tsx:190-193` (`db.ts:5313, 2081`) | `getSupplierPayments` + `getStockLogs` | `supplierPayments`, `stockLogs` | `supplierId == id`; global `stockLogs` filtered client-side! | `100` + `50` | One-time (`getDocs`) | Click supplier row | **50–70** |
| `src/components/UserManagement.tsx:310` (`db.ts:222`) | `getAllUsers` | `users` | `orderBy('name')` | `250` (15m TTL) | One-time (`getDocs`) | Open User Management / Staff refresh | **10–30** |
| `src/components/CompanySettingsView.tsx:423, 439` (`subBrandsRegistry.ts:528`) | `invoiceCounters` `getDoc` + `countSubBrandReferences` per brand | `settings/invoiceCounters`, `products`, `orders`, `invoices`, `preOrders` | `where('subBrand','==',code)` x4 **per selling brand** | `1` + (`4 × 100`) per brand | One-time (`getDoc` + `4N` queries; **re-runs if `sellingBrands` ref changes**) | Open Company Settings | **~200–801** (for 2 brands; scales linearly with brand count!) |
| `src/components/ProfileSettingsView.tsx` | Login history load | `users/{uid}/loginHistory` | `orderBy('timestamp','desc')` | `10–20` | One-time (`getDocs`) | Open Profile Settings | **10–20** |
| `src/utils/dataUrlScanner.ts` | `scanLargeFirestoreDocuments` | `products`, `orders`, `invoices`, `preOrders`, `customers`, `users` | None | `300–500` per collection | One-time (`getDocs`) | Manual button in Settings Diagnostics | **~400–800** per click |
| `src/utils/excelExport.ts:81+` | Bulk CSV / Excel / Full Backup Export | `products`, `orders`, `invoices`, `customers`, `suppliers`, `stockLogs`, `categories`, `brands`, `users` | None | `up to 1,000` per collection | One-time (`getDocs`) | Manual Export button click | **~300–1,500** per export |
| `src/firebase/db.ts` (transactions) | `addProduct`, `updateProduct`, `addOrder`, `updateOrder`, `addStockLog`, etc. | `products`, `orders`, `dashboard_summary/inventory`, `dashboard_summary/sales_daily_*`, counters | Doc IDs | `1–5` docs inside `runTransaction` (`txn.get`) | Transaction read-before-write | Write mutations | **2–6 reads per mutation** |

### D. Pre-Orders Module (`src/firebase/preOrderDb.ts` & Views)

| `file:line` | Function / Screen | Collection | Filters | Limit | One-time vs Realtime | Trigger | Est. Docs Read / Trigger |
|---|---|---|---|---|---|---|---|
| `src/components/PreOrders/PreOrderOverviewView.tsx:255` (`preOrderDb.ts:9796`) | `loadPreOrderDashboardData` (`loadDetailed: false`) | `preOrderStats/summary`, `preOrderAudit`, `preOrderSettings/config` | `orderBy('timestamp','desc')` | `1` + `16` + `1` (3m RAM cache) | One-time (`getDoc` + `getDocs`) | Open Pre-Order Overview | **18** (cold) / **0** (warm <3m) |
| `src/components/PreOrders/PreOrderOverviewView.tsx:255` (`preOrderDb.ts:9872`) | `loadPreOrderDashboardData` (`loadDetailed: true`) | `preOrderStats`, `preOrders`, `payments` (CG), `accountingPostings`, `preOrderAudit`, `preOrderSupplierPayments`, `preOrderSettings`, `private/cost` (N+1 up to 20) | `orderBy('createdAt','desc')` | `1 + 100 + 100 + 120 + 16 + 100 + 1 + 20` | One-time (`getDocs` + N+1 `getDoc`) | Click "Load Detailed Analytics" | **~150–458** |
| `src/components/PreOrders/AllPreOrdersView.tsx:245, 287` (`preOrderDb.ts:1470`) | `getSuppliers` + `queryPreOrdersPage` | `suppliers`, `preOrders` | Optional `subBrand`, `status`, `supplierId`, `paymentState` + **index-error fallback drops filters!** | `250` (15m cached) + `26` (`pageSize+1`) | One-time (`getDocs`; **double-fetches on filter change from page > 0**) | Open All Pre-Orders / Filter / Paginate | **26** (+ up to 250 cold suppliers; **52** on double-fetch) |
| `src/components/PreOrders/PreOrderDetailDrawer.tsx:465-499` (`preOrderDb.ts:1706`) | `getPreOrderFullDetail` + `getPreOrderSupplierPayments` (2 queries) + `getPreOrderReceipts` + `getPreOrderAccountingPostings` | `preOrders/{id}`, `payments`, `statusHistory`, `private/cost`, `preOrderAudit`, `preOrderSupplierPayments` (x2), `receipts`, `accountingPostings` | `preOrderId == id`, `orderBy` | `1 + 100 + 100 + 1 + 100 + 50 + 50 + 25 + 50` (9 queries parallel!) | One-time (**fires 6–9 queries on every click**) | **Click ANY Pre-Order row** to open drawer | **~15–45 docs across 7–9 separate queries** (+7–18 rule `get()` reads!) |
| `src/components/PreOrders/PreOrderShipmentTab.tsx:196-200` | `getPreOrderShipment` + `getPreOrderShipmentDocs` + `getPreOrderShipmentEvents` | `preOrders/{id}/shipment/details`, `shipmentDocs`, `shipmentEvents` | `preOrderId` | `1 + 50 + 100` (3 queries) | One-time (`getDoc` + `getDocs`) | **Switch to Shipments tab in drawer** | **~5–25** across 3 queries (+3–6 rule reads) |
| `src/components/PreOrders/PaymentManagementView.tsx:276` (`preOrderDb.ts:4622`) | `getPreOrderPaymentsSummary` | Unfiltered: `preOrderStats/summary` + `preOrders` (`dueAmount>0`). **Filtered / Brand Admin: `preOrders` + `payments` CG** | If `allowedSubBrands` or `subBrand !== 'ALL'`, bypasses summary doc! | Unfiltered: `1 + 50`. Brand-filtered: **`120 + 50`** | One-time (`getDoc`/`getDocs`, 3m RAM cache) | Open Pre-Order Payments / Change Brand filter | **10–51** (Super Admin ALL) / **~110–170** (Brand Admin or brand filter!) |
| `src/components/PreOrders/PaymentManagementView.tsx:291, 304` (`preOrderDb.ts:4387, 4527`) | `queryPreOrderPaymentsGroup` / `queryPreOrderDueList` + `getSuppliers` | `payments` CG (reversals + page) + **N+1 `getDoc(preOrders/{id})`** + `suppliers` | `status`/`type`/`method`/`subBrand`; reversals `type=='reversal'` | `100` reversals (3m cache) + `26` payments + `up to 10` parent `getDoc` | One-time (**double-fetches on filter change from page > 0**) | Open Payments / Filter / Change tab | **~40–136** (cold) / **26–36** (warm) |
| `src/components/PreOrders/ShipmentTrackingView.tsx:126, 183` (`preOrderDb.ts:5567`) | `getSuppliers` + `queryShipmentTrackingOrders` | `suppliers`, `preOrders` | `where('status','in', SHIPMENT_STAGES)` (5 stages) | `250` (cached) + `60` | One-time (`getDocs`) | Open Shipment Tracking | **20–60** (+ cold suppliers) |
| `src/components/PreOrders/CustomerTrackingLinksView.tsx:218, 246` | `getSuppliers` + `queryPreOrdersPage` + `checkAndExpireCompletedTrackingLinks` | `suppliers`, `preOrders` | Same as `queryPreOrdersPage` | `250` (cached) + `25` (**x2 if auto-expiry triggers!**) | One-time (`getDocs`) | Open Customer Tracking Links | **25** (or **50** if links auto-expired on mount) |
| *(Removed)* `RemindersCenterView.tsx` | Removed (`queryPreOrderNotifications` / `syncDailyTimeBasedReminders`) | `preOrderNotifications` (rules: Super Admin read-only, `write: if false`) | — | `0` | Removed | Redirects to `preorder_overview` | **0** *(was 15–32; +100–300 sync)* |
| `src/components/PreOrders/PreOrderSupplierManagementView.tsx:153, 177-184` | `getSuppliers` + on click: `getPreOrdersBySupplier` + `getPreOrderSupplierPaymentsBySupplier` + **`getPreOrderPrivateCostsMap` (N+1)** | `suppliers`, `preOrders`, `preOrderSupplierPayments`, `private/cost` | `supplierId == id` | `250` + on click: `150 + 200 + up to 25 getDoc` | One-time (`getDocs` + N+1 `getDoc`) | Open Pre-Order Suppliers / Click supplier | **15–30** open; **30–100** per supplier click |
| *(Removed)* `PreOrderReportsView.tsx` | Removed (`loadPreOrderReportsDataset`) | Removed | — | `0` | Removed | Redirects to `preorder_overview` | **0** *(was 250–700/load)* |
| `src/components/PreOrders/PreOrderIntegrityModal.tsx` (`preOrderDb.ts:9415`) | `runPreOrderIntegrityCheck` | `preOrders`, `accountingPostings`, `orders`, `invoices`, `products`, `supPays` + **N+1 loop per pre-order (`payments` + `private/cost` + `receipts`)** | `source == 'pre_order'`; per-order subcollections | `200 + 500 + 200 + 200 + ~120 + 300 + (3 queries × up to 200 preOrders)` | One-time (`getDocs`/`getDoc`) | Manual "Run Integrity Check" button | **~600–2,000+** per click |
| `src/components/PreOrders/PreOrderOverviewView.tsx` (`preOrderDb.ts:9540`) | `rebuildPreOrderStats` | `preOrderStats`, `preOrders`, `payments` CG, `supPays`, `postings` + **N+1 `private/cost` up to 180 active** | `status == 'pending'` | `1 + 1000 + 500 + 500 + 1000 + 180 getDoc` | One-time | Manual "Rebuild Stats" button | **~300–800+** per click |
| `src/preOrders/preOrderBootstrap.ts` | `preOrderBootstrap` | Reads `preOrderStats/summary` if missing during bootstrap | `doc('preOrderStats/summary')` | `1` | One-time | Legacy/helper | **0–1** |
| `src/firebase/publicTrackingClient.ts` & `PublicTrackingPortal.tsx` | Public tracking portal | `publicTracking/{token}` | Token doc ID | `1` | One-time (`getDoc`) | External customer opens `/track/:token` | **1** |

### E. Finance Module (`src/finance/*` & `src/components/Finance/*`)

| `file:line` | Function / Screen | Collection | Filters | Limit | One-time vs Realtime | Trigger | Est. Docs Read / Trigger |
|---|---|---|---|---|---|---|---|
| `src/finance/finDb.ts:293, 423, 616, 1867, 2047` | `getFinSettings`, `getFinAccounts`, `getFinCategories`, `getFinCouriers`, `getReversedLedgerEntryIds` | `fin_settings/config`, `fin_accounts`, `fin_categories`, `fin_couriers`, `fin_ledger` | `type == 'reversal'` | `1 + 20 + 30 + 20 + 50` (RAM cached 3–15m, **wiped on F5 reload**) | One-time (`getDoc`/`getDocs`) | First open of any Finance tab | **~25–60** (cold) / **0** (warm) |
| `src/components/Finance/FinanceAccountsView.tsx:204` (`finDb.ts:1999, 2068`) | `getFinSummaryGlobal` + `getRecentOpeningEntries` + `finAccounts` + `finSettings` | `fin_summary/global`, `fin_ledger` (`isOpening==true`) | `isOpening == true` | `1 + 20` + shared metadata | One-time | Open Finance Accounts | **~10–35** (cold) / **0** (warm) |
| `src/components/Finance/FinanceTransactionsView.tsx` & `FinanceIncomeExpenseView.tsx` (`finDb.ts:1836, 2186`) | `getLedgerPage` + `getFinLedgerSummary` (`getFinSummaryDailyRange` for 7d/30d) | `fin_ledger`, `fin_summary` (`daily_*` range query) | `date >= from`, `date <= to`, optional `type`/`accountId` | `30` (`fin_ledger`) + `up to 31` (`fin_summary` for month preset) | One-time (`getDocs`) | Open Transactions or Income/Expense / Filter | **~35–65** |
| `src/components/Finance/FinanceSalesCollectionView.tsx` (`salesAnalytics.ts:774, 988`) | `getSalesCollectionPage` + `orders` batch hydration + `fin_summary` range | `fin_ledger`, `orders`, `fin_summary` | `type in ['sale','advance']`; `documentId() in chunk(10)` | `30` + `(up to 3 queries × 10 orders)` + `7–31` | One-time (`getDocs` + chunked `in`) | Open Sales & Collection | **~50–90** |
| `src/components/Finance/FinanceCourierSettlementView.tsx` (`courierSettlement.ts:643`) | `loadCourierSettlementPage` | `orders`, `fin_couriers`, `fin_accounts`, `fin_settings` | Courier pending settlement statuses | `30–50` | One-time (`getDocs`) | Open Courier Settlement | **~25–50** |
| `src/components/Finance/FinanceCustomerDueView.tsx` (`salesAnalytics.ts:461-462`) | `loadCustomerDuePage` | `orders`, `preOrders`, `fin_summary/global` | `amountDue > 0`; `dueAmount > 0` | `30` + `30` + `1` | One-time (`getDocs`) | Open Customer Due | **~20–61** |
| `src/finance/salesPosting.ts:1887-1925` | `previewBackfillFromDate` | `fin_ledger`, `orders`, `invoices`, `preOrders`, `payments` CG | `date >= fromDate` | `500` per collection | One-time (6 parallel queries) | Super Admin clicks Finance Backfill Preview | **~150–600** |
| `src/finance/finForensics.ts:149-160` | `runBoundedFinanceForensics` | `fin_ledger`, `fin_accounts`, `orders` | Date bounded | `200–500` | One-time | Super Admin clicks Finance Integrity / Forensics | **~150–400** |

---

## 2. Hidden Read Patterns

1. **Multi-Query Fan-Out on Pre-Order Drawer Open (`PreOrderDetailDrawer.tsx:465-499` + `PreOrderShipmentTab.tsx:196-200`):**
   - Clicking a single pre-order row calls `getPreOrderFullDetail` (**5 parallel queries**: `preOrders/{id}` + `payments limit 100` + `statusHistory limit 100` + `private/cost` + `preOrderAudit limit 100`) **plus** 4 more conditional sibling queries (`preOrderSupplierPayments` runs **2** separate queries at `preOrderDb.ts:6873` + `preOrderReceipts` + `accountingPostings`), AND switching to the Shipments tab fires **3 more queries** (`shipment/details`, `shipmentDocs`, `shipmentEvents`).
   - Result: **7 to 12 Firestore queries + 7 to 20 security-rule `get()` reads** on every single pre-order click. Clicking through 10 pre-orders can easily consume **250–600 reads** and hit Spark quota bursts.
2. **Silent Brand-Filter Summary Bypass (`preOrderDb.ts:4642-4674`):**
   - `getPreOrderPaymentsSummary` only uses the 1-doc `preOrderStats/summary` fast path when `allowedSubBrands` is empty AND `subBrandFilter === 'ALL'`.
   - For **every Brand Admin / staff member** (who always have `allowedSubBrands`) OR whenever a Super Admin switches the header scope to a specific brand (`GZ`, `RTX`), it **falls back to reading up to 120 `preOrders` + 50 `payments`** on every open or 3m cache expiry!
3. **Pagination + Filter Double-Fetch Bug (`PaymentManagementView.tsx:253-348` & `AllPreOrdersView.tsx:262-331`):**
   - When the user is on page 2 (`currentCursor !== null`) and changes any filter/tab/search, React executes the `useEffect` resetting `pageIndex = 0` AND the `loadData()`/`fetchPage()` `useEffect` in the **same commit** with the stale page-2 `currentCursor`, then fires a **second** `loadData()`/`fetchPage()` on the next render once `currentCursor` becomes `null`. Result: **2x Firestore queries on every filter change from page > 1**.
4. **`getDocsCacheFirstWhenSynced` Empty-Collection Bug (`src/firebase/db.ts:206-210`):**
   - The cache check explicitly requires `cachedSnap && !cachedSnap.empty`. If a collection or query legitimately has **0 documents** (common for `productColors`, `productModels`, `brands`, or `out_of_stock` queries early on), `getDocsCacheFirstWhenSynced` treats the 0-doc local cache as a miss and hits the Firestore server **every reload** even when `localStore.isSyncFresh` is `true`! (Note: Firestore still bills 1 read for a query returning 0 results!)
5. **Security Rules `get()` Multiplier (`firestore.rules:55-120` & every `match` block):**
   - Nearly every rule checks `isWorkingOrExempt()`, `isAdminWorking()`, or `hasPreOrderPerm()`.
   - Those helpers execute `get(/databases/$(database)/documents/users/$(request.auth.uid))` and `get(/databases/$(database)/documents/settings/rolePermissions)`.
   - While Firestore caches rule reads *within a single query request*, **every distinct `getDoc`/`getDocs` request from the client triggers up to 1–2 extra billed rule reads**. Therefore, screens firing 6–12 parallel queries (`App.tsx` login batch, `PreOrderDetailDrawer`, `CompanySettingsView`, `GlobalSearchPalette`, `FinanceTransactionsView`) pay **+6 to +20 hidden rule reads per screen action**.
6. **Live vs. Dead Listeners (`onSnapshot`) & `<StrictMode>`:**
   - **Active `onSnapshot`:** Only **1** active realtime listener exists at runtime (`DashboardView.tsx:154` -> `dashboard_summary/inventory`), which properly unsubscribes on unmount and stays at **0 idle reads** unless an inventory/product write updates that single doc. **However**, navigating away from Dashboard and returning unmounts and re-subscribes `onSnapshot`, costing 1 read if stale/uncached.
   - **Dead `onSnapshot` wrappers:** `db.ts` (`267, 353, 474, 596, 724, 1593, 2515, 2842, 4189, 5217`) and `preOrderDb.ts:7127` still define 11 legacy `subscribeTo*` helpers with `limit(250..1000)`, but none are called in current UI components.
   - **`<StrictMode>` (`src/main.tsx:92-97`):** Doubles all mount reads during `npm run dev` testing (e.g., Dashboard + Login mounts run twice in dev).
7. **N+1 Query Loops:**
   - `runPreOrderIntegrityCheck` (`preOrderDb.ts:9436-9447`): Runs 3 queries (`payments`, `private/cost`, `receipts`) **for EVERY pre-order** (up to 200 × 3 = **600 extra queries**).
   - `getPreOrderPrivateCostsMap` (`preOrderDb.ts:6985`): Loops `Promise.all` of `getDoc(preOrders/{id}/private/cost)` (capped at 20–25 in Overview/Reports/Suppliers, **but 180 in `rebuildPreOrderStats`!**).
   - `queryPreOrderPaymentsGroup` (`preOrderDb.ts:4482-4495`): Up to **10** N+1 `getDoc('preOrders/{id}')` calls for payments missing `customerName`/`subBrand`.
   - `CustomerManagement.tsx:213-216`: Clicking a customer fires 3 queries (`preOrders` by `customerId` + `preOrders` by `customerPhone` + `orders` by `customerId`).
   - `CompanySettingsView.tsx:436-445`: Loops `countSubBrandReferences` (`4` queries × `limit(100)`) **for every selling sub-brand** on mount (and re-runs whenever `sellingBrands` array identity changes via parent prop update!).
8. **Typing Search Keystroke Queries (`ProductManagement.tsx:435-444` -> `db.ts:1346`):**
   - `searchProductsBounded` tries filtering the local `cachedPool` first, **but if local matches `< 30`**, it falls back to **2 Firestore range queries (`sku >= q`, `name >= q`)** after a 250ms debounce. With ~120 products, almost any specific search term has `< 30` matches, so **every keystroke pause triggers 2 Firestore queries**!
9. **RAM-Only Caches Wiped on F5 Refresh & Short TTLs:**
   - `finDb` (`finMemoryCache`), `productsPageMemoryCache`, `preOrderDashboardCache`, `paymentsSummaryCache`, and `stockLogsMemoryCache` live **only in JS memory** (`3–5m` TTL). A single browser reload (`F5`) or short 5-minute pause wipes them completely, causing full cold re-fetches.
   - `localStore` uses `5m` TTL on transactional pages (`orders_page`, `invoices_page`, `due_orders`) and date filters bypass `orders_page` / `invoices_page` caches completely (`db.ts:2693, 4085`).
10. **Cross-Module Overlapping Reads:**
    - `OrderManagement` loads `getOrdersPage(30)` + `getCustomers(60)` + `getProductsPage(30)`. Switching to `InvoiceManagement` loads `getInvoicesPage(30)` + **`getOrders({ limitCount: 40 })`** (different cache key than `getOrdersPage`, re-reading the same recent orders!) + `getProductsPage(30)`. Switching to `StockOperations` loads `getProductsPage(30)` + `getStockLogs(80)`.
11. **Index-Error Silent Fallbacks Dropping `where` Filters (`preOrderDb.ts:1556-1583, 4448-4466, 4584-4608`):**
    - If any composite index is missing or building, `queryPreOrdersPage`, `queryPreOrderPaymentsGroup`, and `queryPreOrderDueList` catch `failed-precondition` and silently re-query the collection **without `where` filters** and filter client-side—charging twice on the error path and reading irrelevant docs.
12. **What Runs on Login for EVERY Staff User (`App.tsx:980-1087, 1130-1158`):**
    - `users/{uid}` (1) + `settings/company` (1) + `settings/rolePermissions` (1) + `subBrands` (0–5) + `categories` (~15) + `brands` (~10) + `productColors` (~10, *never cached if empty!*) + `productModels` (~10, *never cached if empty!*) + **4 `getCountFromServer` queries** (`getProductBadgeCounts`) + Dashboard mount (**1 `dashboard_summary/inventory` listener + up to 7 `sales_daily_*` docs**).
    - Note: `NotificationCenter.tsx` is **lazy** (0 reads until Bell click), and `GlobalSearchPalette.tsx` is **lazy** (0 reads until "Load Cloud Records" click).

---

## 3. Per-Screen Cost Table

*Assumptions: Typical dataset (~120 products, daily orders, ~100–200 customers, ~80 pre-orders), production build (no StrictMode 2x), single tab.*

| Screen / Menu Item | (a) First Open (Cold Session) | (b) Re-Open (Warm <5m / After 15m TTL) | (c) Idle 10 Minutes | Notes |
|---|---|---|---|---|
| **Login + Auth Bootstrap (Every Staff User)** | **~35–75** (incl. 4 badge counts + rules `get()`) | **0–8** (on warm SWR reload; **+20–50** if any ref collection is empty!) | **0** | Empty `productColors`/`productModels`/`brands` force server query on every page reload (`db.ts:208`). |
| **Dashboard (`DashboardView`)** | **2–8** (`1` inventory + `0–7` daily sales docs) | **1** (resubscribes `inventory`) / **2–8** (after 3m TTL) | **0** *(unless stock/order edited live -> +1 per edit)* | **1** active `onSnapshot` only while mounted. Manual "Rebuild summary" reads **~150–250**. |
| **Dashboard Combined Total: 1 Login + 10m Idle (Super Admin)** | **~40–83** | — | **0** | Includes rule `get()` reads across login + summary batch. |
| **Dashboard Combined Total: 1 Login + 10m Idle (Brand Admin)** | **~40–83** | — | **0** | Identical startup path; Brand Admin sees filtered daily bucket from same `sales_daily_*` docs. |
| **Products & Stock (`ProductManagement`)** | **30** | **0** (<5m) / **30** (>5m or tab change) | **0** | **Hidden Trap:** Typing search with `<30` local matches fires **2 queries per keystroke pause** (up to **60** reads/pause). |
| **Stock Operations (`StockIn / Out / Adjust / Master Ledger`)** | **80–110** (`30` products + `50–80` stockLogs) | **0** (<5m) / **80–110** (>5m) | **0** | Shared `products_page` cache with Products if opened `<5m`. |
| **Order Management (`OrderManagement`)** | **121** (`30` orders + `1` count + `60` customers + `30` products) | **0** (<5m) / **30–121** (>5m or date filter) | **0** | Date filter bypasses 5m cache (**30** reads per date edit). |
| **Invoice Management (`InvoiceManagement`)** | **~71–102** (`30` inv + `1` count + `40` orders + `30` products + settings/perms) | **0** (<5m) / **30–71** (>5m) | **0** | `getOrders(40)` duplicates recent orders already read by `OrderManagement`. |
| **Due Payments (`DuePayments`)** | **10–50** (`getDueOrders`) + **40–60** on Settled tab | **0** (<5m) / **10–50** (>5m) | **0** | `Recently Settled` tab triggers uncached `getOrders(60)`. |
| **Customer Management (`CustomerManagement`)** | **31** (+ **5–30** per customer row click) | **0** (<5m) / **31** (>5m) | **0** | Clicking customer fires 3 queries (`preOrders` x2 + `orders`). |
| **Supplier Management (`SupplierManagement`)** | **15–31** (+ **50–70** per supplier click) | **15–31** (no list page TTL cache!) | **0** | Clicking supplier reads `stockLogs(50)` globally and filters client-side. |
| **Pre-Orders: Overview (`PreOrderOverviewView`)** | **18** (`1` stats + `16` audit + `1` settings) | **0** (<3m) / **18** (>3m) | **0** | Clicking "Load Detailed" triggers **~150–458** reads. |
| **Pre-Orders: All Pre-Orders (`AllPreOrdersView`)** | **26** (+ **15–30** cold `suppliers`) | **26** (**no page cache!**) | **0** | Filter change from page >1 fires **52** reads (double-fetch bug). |
| **Pre-Order Detail Drawer + Shipments Tab** | **~20–70** (7–12 queries total across Detail + Shipments) | **~20–70** (never cached per order!) | **0** | Highest burst per click; **direct cause of Spark quota error**. |
| **Pre-Orders: Payments (`PaymentManagementView`)** | **40–90** (Super Admin) / **140–250** (Brand Admin!) | **26–36** (<3m) / **40–250** (>3m) | **0** | **Brand Admin bypasses summary doc** (`120 preOrders + 50 payments`). Also double-fetches on filter from page >1. |
| **Pre-Orders: Shipment Tracking (`ShipmentTrackingView`)** | **20–60** (+ cold `suppliers`) | **20–60** (no cache) | **0** | Bounded to 5 active stages, `limit(60)`. |
| **Pre-Orders: Customer Tracking Links** | **25** (**50** if auto-expiry triggers!) | **25** (no cache) | **0** | Auto-expiry re-calls `fetchPage()` immediately after batch update. |
| **Pre-Orders: Reminders Center** *(Removed)* | **0** *(removed)* | **0** | **0** | Removed; redirects to Pre-Order Overview. |
| **Pre-Orders: Pre-Order Suppliers** | **15–30** (+ **30–100** per supplier click) | **0–30** (suppliers 15m TTL) | **0** | Detail loads up to 25 N+1 `private/cost` docs. |
| **Pre-Orders: Reports** *(Removed)* | **0** *(removed)* | **0** | **0** | Removed (`loadPreOrderReportsDataset` deleted); redirects to Pre-Order Overview. |
| **Finance: Accounts (`FinanceAccountsView`)** | **~25–60** (metadata + `fin_summary/global` + openings) | **0** (<3–15m) / **~25–60** (after reload) | **0** | All Finance caches are RAM-only (wiped on browser refresh). |
| **Finance: Transactions / Income & Expense** | **~35–65** (`30` ledger + up to `31` daily summary docs) | **0** (<3m) / **~35–65** | **0** | Month preset queries up to 31 `fin_summary/daily_*` docs. |
| **Finance: Sales & Collection** | **~50–90** (`30` ledger + chunked `orders` + summaries) | **0–30** | **0** | Chunked `where(documentId(),'in',10)` `orders` hydration. |
| **Finance: Courier Settlement / Customer Due** | **~25–61** | **0–61** | **0** | Bounded `limit(30)` queries. |
| **User Management (`UserManagement`)** | **10–30** (`limit 250`, 15m TTL) | **0** (<15m) | **0** | Low cost for small team. |
| **Company Settings (`CompanySettingsView`)** | **~200–801** (for 2 sub-brands: 8 queries × `limit 100`) | **~200–801** (re-runs on mount & `sellingBrands` ref update!) | **0** | Scans 4 collections per sub-brand just for UI delete-lock counts. |
| **Global Search (`Ctrl+K`) / Notifications Bell** | **0** on open (**150–350** Search Cloud; **15–30** Bell) | **0** (<2m cooldown) | **0** | Both cleanly lazy until explicit user click. |

---

## 4. Top 15 Read Consumers (Ranked by Estimated Reads/Day)

| Rank | Consumer / Pattern | Est. Reads / Day (1–3 Staff) | Exact Fix | Risk |
|---|---|---|---|---|
| **1** | **`PreOrderDetailDrawer` + `PreOrderShipmentTab`** (`PreOrderDetailDrawer.tsx:465-499`, `PreOrderShipmentTab.tsx:196-200`) | **800 – 2,500+** | Lazy-load `auditLogs`, `receipts`, `accountingPostings`, and `supplierPayments` **only when their tab is clicked**, not on drawer open; cache per-order drawer bundle in RAM for 2m; merge `preOrderSupplierPayments` dual queries via a single `preOrderIds` array or `preOrderId`. | **Low** |
| **2** | **`getPreOrderPaymentsSummary` Brand-Scope Bypass** (`preOrderDb.ts:4642-4674`) | **600 – 2,000+** | Store per-brand payment KPIs inside `preOrderStats/summary.byBrand[brandCode]` (updated in existing payment/status transactions) so Brand Admins & brand filters read **1 doc** instead of `120 preOrders + 50 payments`. | **Medium** |
| **3** | **`CompanySettingsView` Sub-Brand Reference Scan** (`CompanySettingsView.tsx:421-459`, `subBrandsRegistry.ts:528-553`) | **400 – 1,600+** | Replace `limit(100)` `getDocs` scans with lazy `limit(1)` existence checks triggered **only when clicking Delete** on a sub-brand (not on Settings page mount), and memoize `sellingBrands` with `useMemo`. | **Low** |
| **4** | **`ProductManagement` Keystroke Search (`searchProductsBounded`)** (`ProductManagement.tsx:435-444`, `db.ts:1346`) | **300 – 1,200** | Increase debounce from `250ms` to `450ms`, require min `2–3` chars for Firestore fallback, and cache/search the ~120-item catalog locally (since ~120 products = 1 single cached fetch of `120` docs in `localStore`, eliminating all keystroke queries). | **Low** |
| **5** | **`AllPreOrdersView` & `PaymentManagementView` Filter Double-Fetch + Uncached Pages** (`AllPreOrdersView.tsx:262-331`, `PaymentManagementView.tsx:253-348`) | **300 – 1,000** | Combine cursor-reset and fetch into a single handler/effect (so filter changes from page >1 fire **1** query instead of **2**), and add short `2m` stale-while-revalidate query caching. Also cache `reversedPaymentIds` from `preOrderStats` or longer TTL. | **Low** |
| **6** | **Login Startup Batch + Empty-Collection Cache Bug** (`App.tsx:1051-1061`, `db.ts:206-210`) | **300 – 900** | Fix `getDocsCacheFirstWhenSynced` (`db.ts:208`) so `cachedSnap` is accepted when `localStore.isSyncFresh` is true **even if `cachedSnap.empty`** (fixing empty `productColors`, `productModels`, `brands`); move non-essential `categories`/`brands`/`colors`/`models` loading out of login into Catalog/Order screens or combine into 1 `settings/catalogMeta` doc. | **Low** |
| **7** | **`OrderManagement` + `InvoiceManagement` + `StockOperations` Overlapping Page Loads** (`OrderManagement.tsx:320`, `InvoiceManagement.tsx:120`) | **300 – 800** | Share one unified `orders` recent cache (`orders_page` feeding `InvoiceManagement`'s recent-orders selector instead of separate `getOrders(40)`), and extend `TXN_PAGE_TTL_MS` / persist page snapshot cleanly on mutations. | **Low** |
| **8** | **Security Rules `get()` Overhead on Multi-Query Screens** (`firestore.rules:55-120`) | **300 – 900** *(hidden rule reads)* | Reduce query count per screen (Ranks #1, #3, #4, #6 directly cut rule reads 1-for-1) and replace 2-doc rule checks (`users/{uid}` + `settings/rolePermissions`) on routine reads where role claims or single `users/{uid}` doc suffice. | **Medium** |
| **9** | **Manual Integrity / Rebuild / Export Spikes** (`runPreOrderIntegrityCheck`, `rebuildPreOrderStats`, `excelExport.ts`) | **200 – 1,500** *(per usage day)* | In `runPreOrderIntegrityCheck`, skip subcollection N+1 loops (`payments`/`receipts`/`privateCost`) unless summary fields on `preOrders/{id}` show a discrepancy; add cooldown warnings & read previews before running. | **Low** |
| **10** | **`ProductBadgeCounts` (`getCountFromServer` ×4 on every login / 15m)** (`db.ts:1422`, `App.tsx:1057`) | **100 – 300** | Serve `lowStockCount` from `dashboard_summary/inventory` (already subscribed/loaded) and bundle `pendingReviewCount` / `outOfStockCount` inside `dashboard_summary/inventory` instead of running 4 `getCountFromServer` queries on every login. | **Low** |
| **11** | **`PreOrderOverviewView` "Load Detailed" + `preOrderAudit` Feed** (`preOrderDb.ts:9872`) | **150 – 500** | Keep default summary-only view (already 18 reads) and only fetch `preOrderAudit` when Audit section is expanded, or include last 5 activity items inside `preOrderStats/summary`. | **Low** |
| **12** | **Finance Tabs RAM-Only Cache Wipe + 31-Doc Monthly Summary Range** (`finDb.ts`, `FinanceTransactionsView`) | **150 – 450** | Persist `finSettings`, `finAccounts`, `finCategories`, `finCouriers`, and `reversedLedgerIds` in `localStore` (15m TTL) so F5 refreshes don't re-read static Finance metadata. | **Low** |
| **13** | **`GlobalSearchPalette` "Load Cloud Records" (`Ctrl+K`)** (`GlobalSearchPalette.tsx:123-167`) | **150 – 400** *(on click)* | Only fetch the active selected filter category (or reuse already-cached `products`/`orders`/`customers`) instead of firing 9 collection queries simultaneously on one click. | **Low** |
| **14** | **`SupplierManagement` & `PreOrderSupplierManagement` Detail Clicks** (`SupplierManagement.tsx:190`, `PreOrderSupplierManagementView.tsx:177`) | **100 – 300** | Stop reading global `getStockLogs(undefined, 50)` on supplier click and filtering client-side; query `stockLogs` with `where('supplierId','==',id)` (or `supplierName`), and reuse `orders` / cache `private/cost` in RAM. | **Low** |
| **15** | **`CustomerManagement` Detail Click (3 Queries / Customer)** (`CustomerManagement.tsx:213-216`) | **60 – 200** | Lazy-load Pre-Orders tab only if customer history tab for pre-orders is selected, and deduplicate `customerId` vs `customerPhone` query (skip phone query if `customerId` returned orders or store normalized phone on customer). | **Low** |

---

## 5. Features Not Worth Their Read Cost

1. **Upfront Sub-Brand Linked-Record Counts in Company Settings (`CompanySettingsView.tsx:435-446`):** Scans `products`, `orders`, `invoices`, and `preOrders` (`limit 100` each = 400 docs/brand) on every visit just to render a static badge saying `(X linked records)` next to Delete. **Fix:** Remove upfront counting completely; check `limit(1)` only when an admin clicks Delete.
2. **Eager Loading of Audit Logs, Accounting Postings, Receipts & Dual Supplier-Payment Queries on Every Pre-Order Drawer Open (`PreOrderDetailDrawer.tsx:465-499`):** Staff opening a pre-order just to check status, phone number, or log a payment immediately trigger reads on `preOrderAudit`, `accountingPostings`, `receipts`, and two `preOrderSupplierPayments` queries—even though those live in secondary sections/tabs. **Fix:** Make Audit, Accounting Postings, Receipts, and Shipments strictly click-to-load tabs.
3. **Eager Product Attribute Tables (`productColors`, `productModels`, `brands`, `categories`) Loaded at Login for Non-Catalog Roles (`App.tsx:1053-1056`):** Every staff login triggers 4 separate `getDocs` calls upfront (and empty ones bypass cache forever due to the `!cachedSnap.empty` bug). **Fix:** Load them only when opening Add/Edit Product or Stock forms, or combine into one `settings/catalogTaxonomy` document (1 read total!).
4. **In-Modal Integrity Cross-Audit N+1 Subcollection Scan (`runPreOrderIntegrityCheck`, `preOrderDb.ts:9436-9447`):** Performs up to 600 individual subcollection queries (`payments`, `private/cost`, `receipts` × 200 orders) in a single click. **Fix:** Only inspect subcollections for pre-orders whose cached summary fields fail reconciliation, or reduce scan window to last 30 active orders.
5. **Eager `dueOrdersCount` Query Inside `getPreOrderPaymentsSummary` (`preOrderDb.ts:4650-4655`):** Even on the "1-doc summary fast path", if `totalCustomerDue > 0`, it fires an extra `getDocs(where('dueAmount', '>', 0), limit(50))` just to display a count badge of due orders! **Fix:** Store `dueOrdersCount` directly inside `preOrderStats/summary`.

---

## 6. Write Loops & Read-Before-Write Amplification

1. **Legacy Barcode Migration Unbatched Transaction Loop *(Permanently Removed from Settings)*:**
   - Previously looped sequentially across products via `updateProduct`. That legacy migration tool and button have been permanently deleted from `Company Settings` and `src/firebase/db.ts`; new products still generate unique barcodes automatically on creation.
2. **`CustomerTrackingLinksView` Auto-Expiry Mount Sweep + Auto Re-Fetch (`CustomerTrackingLinksView.tsx:265-285`):**
   - On first admin load, `checkAndExpireCompletedTrackingLinks` loops updates over completed orders (updating `preOrders`, `publicTracking`, `preOrderAudit`), and if `expiredCount > 0`, immediately invokes `fetchPage()` a second time (doubling the page read cost).
3. **`trackingSyncBridge` / `syncPublicTracking` Background Read Amplification (`preOrderDb.ts:5795+`):**
   - Every Pre-Order status update, shipment update, or payment verification triggers `queueBackgroundTrackingSync(preOrderId)`, which reads `preOrders/{id}` + `payments (100)` + `statusHistory (100)` + `shipmentEvents (100)` + `settings/company` + `orders/{convertedId}` + `getProductById` per linked product before writing `publicTracking/{token}`. High edit volume triggers heavy hidden read bursts.
4. **Sequential `deleteCategory` / Unbatched Deletes (`db.ts:423-426`) & `applyHistoricalBrandReassignment` (`subBrandsRegistry.ts:762-774`):**
   - `deleteCategory` awaits `deleteDoc` one item at a time inside a loop.
   - `applyHistoricalBrandReassignment` executes sequential `await getDoc` inside its reassignment loop before committing batches.
5. **Transaction Contention & Double Reads on `dashboard_summary/inventory` (`db.ts:1811, 1900, 1935, 1963`):**
   - Every product edit, stock adjustment, or order creation enters a Firestore transaction reading and rewriting the single `dashboard_summary/inventory` document alongside `products/{id}` / `orders/{id}`. Rapid bulk imports or concurrent staff stock updates can cause Firestore transaction retries (multiplying reads/writes).
6. **Login History Write on Every Auth Session (`App.tsx:1116`):**
   - `addLoginHistory` writes a document to `users/{uid}/loginHistory` on every `handleAuthSuccess`, plus rule evaluation reads. Low volume, but contributes to auth-time Firestore traffic.

---

## 7. Proposed Fix Plan (Split into Small Parts)

### Part 1 — Immediate High-ROI, Zero-Risk Wins (Cuts ~60–75% of Daily Reads)
1. **Fix `getDocsCacheFirstWhenSynced` empty-collection bug (`src/firebase/db.ts:206-210`):** Trust `localStore.isSyncFresh` even when `cachedSnap.empty === true` (eliminates permanent server hits on empty `productColors`/`productModels`/`brands`).
2. **Fix Double-Fetch on Filter Reset (`AllPreOrdersView.tsx:262-331` & `PaymentManagementView.tsx:253-348`):** Reset `cursorHistory`/`pageIndex` cleanly inside the filter handler or skip fetching when `pageIndex > 0` is being reset in the same render cycle.
3. **Remove Upfront Brand Reference Scans in `CompanySettingsView.tsx:421-459`:** Remove `countSubBrandReferences` from mount `useEffect` and run a `limit(1)` check **only** when the user clicks Delete on a sub-brand.
4. **Stop Keystroke Firestore Spam in `ProductManagement.tsx:435-444` (`db.ts:1346`):** For ~120 products, load/cache the catalog page locally (`localStore` 15m) and run search client-side first, OR increase debounce to `450ms` + require `>= 3` characters before hitting `searchProductsBounded`.

### Part 2 — Pre-Order Drawer & Payments Summary Optimization (Eliminates Quota Spikes)
5. **Lazy-Tab Loading in `PreOrderDetailDrawer.tsx:465-499`:** On drawer open, fetch ONLY `preOrders/{id}` + `payments` + `private/cost` (if permitted) + `statusHistory`. Load `preOrderAudit`, `preOrderReceipts`, `accountingPostings`, `preOrderSupplierPayments`, and `PreOrderShipmentTab` **only when the user clicks that tab**, and cache drawer results by `preOrderId` in RAM for 2 minutes.
6. **Per-Brand KPIs in `preOrderStats/summary` (`preOrderDb.ts:4622-4674`):** Store `dueOrdersCount` and a `byBrand: Record<string, ...>` map inside `preOrderStats/summary` so Brand Admins and brand-filtered Payment views read **1 document** instead of `120 preOrders + 50 payments`.
7. **Consolidate Dual `preOrderSupplierPayments` Queries (`preOrderDb.ts:6873`):** Standardize on `preOrderIds` `array-contains` (backfill or dual-write `preOrderIds` on new/edited supplier payments) to cut 2 queries to 1.

### Part 3 — Startup, Cross-Module Caching & Badges
8. **Consolidate Login Startup Reads (`App.tsx:1051-1061`):**
   - Fold `lowStockCount`, `outOfStockCount`, and `pendingReviewCount` into `dashboard_summary/inventory` instead of firing 4 `getCountFromServer` queries on every login.
   - Defer `categories`, `brands`, `productColors`, `productModels` until Product/Order/Stock forms open (or pack them into 1 `settings/catalogTaxonomy` doc).
9. **Unify `OrderManagement` & `InvoiceManagement` Recent Orders + Persist `finDb` Metadata:**
   - Have `InvoiceManagement` read the shared `orders_page` cache instead of triggering a separate `getOrders({ limitCount: 40 })` key.
   - Persist `finSettings`, `finAccounts`, `finCategories`, and `finCouriers` in `localStore` (15m TTL) so F5 refreshes stay at 0 metadata reads.

### Part 4 — Manual Diagnostics, Backfills & Write-Loop Cleanup
10. **Tame `runPreOrderIntegrityCheck`, `GlobalSearchPalette`, & `syncPublicTracking`:**
    - Make `runPreOrderIntegrityCheck` compare parent-doc denormalized totals first and fetch subcollections only on mismatches.
    - Change `GlobalSearchPalette` "Load Cloud Records" to query only the active tab/filter (or reuse cached `localStore` arrays).
    - Batch `deleteCategory` and `applyHistoricalBrandReassignment` to eliminate N+1 read-modify-write loops (and permanently remove obsolete legacy migration tools from Settings).


---

# Supplement: Complete Screen/Modal Coverage, Composite Index Audit & Updated Top 15

> **Supplement Scope:** This appendix audits every remaining sidebar menu item, sub-item, in-screen tab, modal, standalone portal, and global action across the application, plus a 1-to-1 cross-check of all composite-index and `COLLECTION_GROUP` queries against `firestore.indexes.json` and silent `failed-precondition` fallbacks. All estimates assume the same dataset (~120 active products, daily orders, ~100–250 customers, ~60–150 pre-orders, ~10–30 staff, production build without `<React.StrictMode>` 2×).

---

## 8. Complete Coverage Matrix: Every Sidebar Menu Item, Sub-Item, Tab, Modal & Portal

### A. Sidebar Navigation Checklist (`src/navigation/sidebarConfig.ts:100-409`)

| Sidebar Group | Menu Item / Sub-Item | Route (`tab` / `subAction`) | Report 1 Status | Supplement Status / Notes |
|---|---|---|---|---|
| **Dashboard** | Dashboard | `dashboard` | Covered (§1.B, §3) | Modals/cards (`liveLoginCodes`, Rebuild Summary) detailed below |
| **Inventory** | Products & Stock | `products` / `catalog` | Partially Covered | Uncovered: Detail Drawer, Edit/Add, Variant Price, Bulk Brand, CSV, Reseller Sync, Delete check, On-Demand Export |
| **Inventory** | Categories | `products` / `categories` | **Uncovered** | Covered in Table 8.B (0 reads on open; `deleteCategory` + `refreshApplicationData(true)` on mutate) |
| **Inventory** | Brands | `products` / `brands` | **Uncovered** | Covered in Table 8.B (0 reads on open; `refreshApplicationData(true)` on mutate) |
| **Inventory** | Attributes | `products` / `attributes` | **Uncovered** | Covered in Table 8.B (0 reads on open; `refreshApplicationData(true)` on mutate) |
| **Inventory** | Stock In | `stock` / `in` | Covered (§1.C, §3) | Shares `StockOperations`; confirmed parity across sub-actions below |
| **Inventory** | Stock Out | `stock` / `out` | Covered (§1.C, §3) | Same `StockOperations` mount (`productsPage(30)` + `stockLogs(80)`) |
| **Inventory** | Stock Adjustment | `stock` / `adjust` | Covered (§1.C, §3) | Same `StockOperations` mount |
| **Inventory** | Master Stock Ledger | `stock` / `ledger` | Covered (§1.C, §3) | Same `StockOperations` mount (`80` logs, 5m RAM cache) |
| **Inventory** | Out of Stock | `products` / `out_of_stock` | **Uncovered** | Covered in Table 8.B (`getProductsPage` with `(archived==false, stockStatus=='out_of_stock')`) |
| **Inventory** | Archive *(Super Admin)* | `products` / `archive` | **Uncovered** | Covered in Table 8.B (`getProductsPage` with `archived==true`) |
| **Inventory** | Pending Approvals *(Super Admin)* | `products` / `pending` | **Uncovered** | Covered in Table 8.B + Review/Reject modals |
| **Inventory** | Deletion Requests *(Super Admin)* | `products` / `deletion_requests` | **Uncovered** | Covered in Table 8.B (`deletionStatus=='pending_approval'`) |
| **Pre-Order Mgmt** | Overview Dashboard | `preorder_overview` | Covered (§1.D, §3) | Rebuild Stats Diff modal detailed below |
| **Pre-Order Mgmt** | Create Pre-Order | `preorder_create` | **Uncovered** | Covered in Table 8.B (`suppliers(250)` + `lookupCustomerByPhone` on phone entry) |
| **Pre-Order Mgmt** | All Pre-Orders | `preorder_list` | Covered (§1.D, §3) | Detail Drawer + 13 Pre-Order modals detailed below |
| **Pre-Order Mgmt** | Payment Management | `preorder_payments` | Covered (§1.D, §3) | `PreOrderPaymentModals` + `PreOrderPaymentReceiptModal` detailed below |
| **Pre-Order Mgmt** | Shipment Tracking | `preorder_tracking` | Covered (§1.D, §3) | `PreOrderShipmentTab` / status modals covered |
| **Pre-Order Mgmt** | Customer Tracking Links | `preorder_links` | Covered (§1.D, §3) | `bulkGenerateTrackingLinks` / `resyncAllPublicTrackingLinks` noted |
| **Pre-Order Mgmt** | Supplier Management | `preorder_suppliers` | Covered (§1.D, §3) | `SupplierPaymentModal` detailed below |
| **Pre-Order Mgmt** | Notifications & Reminders *(Removed)* | `preorder_reminders` | Redirected | Redirects to `preorder_overview` (0 reads/writes to `preOrderNotifications`) |
| **Pre-Order Mgmt** | Reports & History *(Removed)* | `preorder_reports` | Redirected | Redirects to `preorder_overview` (`loadPreOrderReportsDataset` removed) |
| **Pre-Order Mgmt** | Help & Guide *(Removed)* | `preorder_help` | Redirected | Redirects to `preorder_overview` |
| **Sales** | Order Desk | `orders` / `create` | **Uncovered** | Covered in Table 8.B (mounts `OrderManagement` + opens Create Order modal) |
| **Sales** | Orders | `orders` / `list` | Covered (§1.C, §3) | Create / Edit / Detail / Payment / Courier / Override modals detailed below |
| **Sales** | Invoices | `invoices` | Covered (§1.C, §3) | Print / Preview & Void modals detailed below |
| **Sales** | Due Payments | `receivables` | Covered (§1.C, §3) | Outstanding vs Recently Settled tabs + Collect modal detailed below |
| **Finance** | Accounts | `fin_accounts` | Covered (§1.E, §3) | Sweep, Transfer, Rebuild, Audit, Forensics, Dec6 Correction modals detailed below |
| **Finance** | Transactions | `fin_transactions` | Covered (§1.E, §3) | Reverse Ledger Entry & `FinReceiptModal` detailed below |
| **Finance** | Income & Expense | `fin_income_expense` | Covered (§1.E, §3) | Single/Batch Entry, Category Manager, Reverse & Receipt modals detailed below |
| **Finance** | Sales & Collection | `fin_sales` | Covered (§1.E, §3) | Bounded Backfill Preview/Confirm modals detailed below |
| **Finance** | Courier Settlement | `fin_courier` | Covered (§1.E, §3) | Settle, Dispute, Return, Pay Payable, Reverse, Receipt modals detailed below |
| **Finance** | Customer Due | `fin_customer_due` | Covered (§1.E, §3) | Collect Payment modal detailed below |
| **Finance** | Opening Balances | `fin_opening` | **Uncovered** | Covered in Table 8.B (**Reads `getProducts(false)` + CG `payments(25)` if unconfirmed!**) |
| **Finance** | Couriers & Settings | `fin_settings` | **Uncovered** | Covered in Table 8.B (`fin_settings` + `fin_couriers` + `fin_accounts`) |
| **People & CRM** | Customer Directory | `customers` | Covered (§1.C, §3) | Add/Edit Customer modal detailed below |
| **People & CRM** | Supplier Directory | `suppliers` | Covered (§1.C, §3) | Add/Edit Supplier & Record Payment modals detailed below |
| **People & CRM** | Staff Permissions *(Super Admin)* | `users` / `permissions` | **Uncovered** | Covered in Table 8.B (mounts `UserManagement`, saves `settings/rolePermissions`) |
| **People & CRM** | User Management | `users` / `registry` | Partially Covered | Same `UserManagement` mount + Add/Edit/Overrides/Delete modals detailed below |
| **People & CRM** | Sign-up Approvals *(Super Admin)* | `users` / `pending` | **Uncovered** | Covered in Table 8.B (same `UserManagement` mount + Approve/Reject confirm) |
| **Company Settings** *(Super Admin collapsible group, 9 modules)* | Parent HQ, Sub-Brands, Invoice, Inventory, Tracking, Preview, Backup, Regional, System | `settings` / `<slug>` | Covered (§18) | Moved out of Administration into a Finance-style collapsible sidebar group; inner nav & mobile chip bar removed; **0 extra reads** on open/module switch |
| **Administration** | Profile Settings (5 tabs) | `profile` | Partially Covered | Split per tab: `personal`, `employment`, `account`, `notifications` vs `security` (`loginHistory`) |
| **Global / Standalone** | Notifications Bell, Search (`Ctrl+K`), Public Invoice Verify, Public Tracking Portal, Onboarding, `refreshApplicationData` | Global / URL | Partially Covered | Bell & Search covered; Verify, Public Tracking 5m poll, Onboarding & `refreshApplicationData(true)` detailed below |

---

### B. Full Read Audit of All Uncovered Screens, Tabs, Modals, Exports, Migrations & Portals

| Screen / Tab / Modal | `file:line` | Collection(s) | Filters | Limit | One-time vs Realtime | Trigger | 1st Open Reads | Re-open (<5m / >15m) | Idle 10m |
|---|---|---|---|---|---|---|---|---|---|
| **Dashboard: Live Login Codes card** | `DashboardView.tsx:271-275` | `liveLoginCodes` | None | `20` | One-time (`getDocs`) | Super Admin clicks Load/Refresh on Login Codes card | **0–20** | **0–20** (uncached) | **0** |
| **Inventory: Categories Tab** | `ProductManagement.tsx:2492+` (`App.tsx`) | — *(renders `categories` prop from login)* | None | — | Props only | Switch to `Inventory -> Categories` | **0** | **0** | **0** (+ ~50–120 via `refreshApplicationData(true)` on save/delete) |
| **Inventory: Brands Tab** | `ProductManagement.tsx` (`App.tsx`) | — *(renders `brands` prop from login)* | None | — | Props only | Switch to `Inventory -> Brands` | **0** | **0** | **0** (+ ~50–120 via `refreshApplicationData(true)` on save/delete) |
| **Inventory: Attributes Tab** *(Colors & Models)* | `ProductManagement.tsx` (`App.tsx`) | — *(renders `productColors`/`productModels` props)* | None | — | Props only | Switch to `Inventory -> Attributes` | **0** | **0** | **0** (+ ~50–120 via `refreshApplicationData(true)` on save/delete) |
| **Inventory: Out of Stock Tab** | `ProductManagement.tsx:401-402` (`db.ts:1247`) | `products` | `archived==false`, `stockStatus=='out_of_stock'`, `orderBy(documentId())` | `30` (5m RAM cache) | One-time (`getDocs`) | Switch to `Out of Stock` | **1–30** | **0** (<5m) / **1–30** (>5m) | **0** |
| **Inventory: Archive Tab** | `ProductManagement.tsx:405-406` (`db.ts:1253`) | `products` | `archived==true`, `orderBy(documentId())` | `30` (5m RAM cache) | One-time (`getDocs`) | Super Admin opens `Archive` | **1–30** | **0** (<5m) / **1–30** (>5m) | **0** |
| **Inventory: Pending Approvals Tab** | `ProductManagement.tsx:403-404` (`db.ts:1250`) | `products` | `archived==false`, `status=='pending_review'`, `orderBy(documentId())` | `30` (5m RAM cache) | One-time (`getDocs`) | Super Admin opens `Pending Approvals` | **1–30** | **0** (<5m) / **1–30** (>5m) | **0** |
| **Inventory: Deletion Requests Tab** | `ProductManagement.tsx:407` (`db.ts:1245`) | `products` | `deletionStatus=='pending_approval'`, `orderBy(documentId())` | `30` (5m RAM cache) | One-time (`getDocs`) | Super Admin opens `Deletion Requests` | **1–30** | **0** (<5m) / **1–30** (>5m) | **0** |
| **Products: Product Detail Drawer** | `ProductManagement.tsx:992-1000` (`db.ts:2081`) | `stockLogs` *(+ `products/{id}` if via `initialProductId`)* | `productId==selectedProduct.id`, `orderBy('timestamp','desc')` | `50` (5m RAM cache) | One-time (`getDocs`) | Click any product row to open Detail Drawer | **5–50** *(0 if `ALL_80` stockLogs warm)* | **0** (<5m) / **5–50** (>5m) | **0** |
| **Products: Permanent Delete Check** | `ProductManagement.tsx:1248-1267` | `orders`, `invoices`, `stockLogs` | `orderBy(createdAt/generatedAt desc)` / `productId==id` | `40 + 40 + 15` | One-time (`getDocs`) | Click Permanent Delete on product (Super Admin) | **55–95** *(0 on orders/invoices if warm <5m)* | **1–15** (<5m) / **55–95** (>5m) | **0** |
| **Products: Export All Catalog (On-Demand)** | `ProductManagement.tsx:1840-1859` (`db.ts:1481`) | `products` | `archived==false` | `400` | One-time (`getDocs`) | Export dropdown -> "Export All Catalog" when `products` prop empty | **~120** *(+1 write to `dashboard_summary/inventory`)* | **0** (<15m) / **~120** (>15m) | **0** |
| **Products: Add/Edit Drawer, Variant Price, Bulk Brand, CSV Upload, Pending Review, Reject Reason, Reseller Sync Modals** | `ProductFormModal.tsx`, `PendingProductReviewModal.tsx`, `ResellerSyncModal.tsx:112-132`, `ProductManagement.tsx` | None on open *(uses props/selection)* | — | — | None on open | Open modal / drawer *(Note: Save calls `onRefreshData()` -> `refreshApplicationData(true)`!)* | **0** on open | **0** on open | **0** |
| **Stock: In / Out / Adjust / Master Ledger Tabs** | `StockOperations.tsx:65-90, 154` | `products`, `stockLogs` (+ `products/{initialProductId}`) | `archived==false, status=='approved'`; `orderBy('timestamp','desc')` | `30 + 80` | One-time (`getDocs`) | Open any of the 4 Stock sub-items *(tab switches within Stock = 0 extra)* | **80–110** *(30 if `products_page` cold)* | **0** (<5m) / **80–110** (>5m) | **0** |
| **Pre-Orders: Create Pre-Order Tab** | `CreatePreOrderView.tsx:340, 512` (`preOrderDb.ts:560`) | `suppliers` (mount); `customerPhones/{norm}` + `customers` (on valid BD phone) | `phone in [01..., +8801..., 8801...]` | `250` (`suppliers`); `1` (`customerPhones`) + `1` (`customers`) | One-time (`getDocs`/`getDoc`) | Open `Create Pre-Order` + type valid BD customer phone | **0–30** open *(15m cached suppliers)* + **1–2** per phone lookup | **0** (<15m) + **1–2** per new phone | **0** |
| **Pre-Orders: Help & Guide Tab** *(Removed)* | — *(deleted)* | None | — | — | Removed | Redirects to `preorder_overview` | **0** | **0** | **0** |
| **Pre-Orders: Detail Drawer Modals** *(Collect, Refund, Reverse, Reject, Self-Verify, Status, Convert, Cancel, Supplier Pay, Reverse Sup Pay, Tracking Share, Customer Msg, Receipt Viewer)* | `PreOrderPaymentModals.tsx`, `PreOrderStatusDialog.tsx`, `ConvertToSaleModal.tsx`, `CancelReconcileModal.tsx`, `SupplierPaymentModal.tsx`, `TrackingLinkShareModal.tsx`, `CustomerMessageModal.tsx:84`, `PreOrderPaymentReceiptModal.tsx` | None *(except `CustomerMessageModal` reads cached `preOrderSettings/config`)* | Doc ID `'config'` | `1` (cached) | One-time (`getDoc`) | Open modal from Pre-Order drawer *(submit executes transaction read+write)* | **0–1** on open | **0** | **0** |
| **Pre-Orders: Receive Stock Modal** | `PreOrderDetailDrawer.tsx:552` (`ReceiveStockModal.tsx`) | `products`, `brands` (when `products` prop empty) | `archived==false` | `30` + ALL `brands` | One-time (`getDocs`) | Click "Receive Stock" inside Pre-Order drawer when `products=[]` | **0–30** *(0 if `brands` cached at login & `products_page` warm)* | **0** (<5m) | **0** |
| **Sales: Order Desk (`orders / create`)** | `App.tsx:2145`, `OrderManagement.tsx:313-325, 388` | `orders`, `customers`, `products` | `orderBy('createdAt','desc')`; `archived==false, status=='approved'` | `30 + count + 60 + 30` | One-time (`getDocs` + `getCountFromServer`) | Open `Sales -> Order Desk` *(mounts `OrderManagement` + Create Order modal)* | **121** *(0 on modal itself)* | **0** (<5m) / **121** (>5m) | **0** |
| **Sales: Order Modals** *(Create, Edit, Detail, Record Payment, Delete Payment, Delivery Override)* | `OrderManagement.tsx:2337-3633` | None on open *(txn reads on submit)* | — | — | None on open | Open any Order modal / drawer | **0** on open | **0** | **0** |
| **Sales: Pay Courier Fee & Return Courier Cost Modals** | `OrderManagement.tsx:937, 1006` | `fin_accounts` | None (`active` filtered client-side) | `20` (RAM cached 15m) | One-time (`getDocs`) | Super Admin opens Pay Courier Fee / Return Cost modal on an order | **~10–20** (cold) | **0** (<15m) | **0** |
| **Sales: Invoice Modals** *(Print/Preview, Void Reason)* | `InvoiceManagement.tsx:753-1380` | None on open | — | — | None on open | Click View/Print or Void on an invoice | **0** on open | **0** | **0** |
| **Sales: Due Payments Collect Modal** | `DuePayments.tsx` | None on open | — | — | None on open | Click "Collect Payment" on a due order | **0** on open | **0** | **0** |
| **Finance: Opening Balances (`fin_opening`)** | `FinanceOpeningWizard.tsx:92-115` (`finDb.ts:2641`, `db.ts:1481`) | If `!openingConfirmed`: `fin_settings/config`, `payments` CG, `products`. If confirmed: `fin_settings/config`, `fin_accounts`, `fin_couriers`, `fin_receivables` | CG `payments`: `orderBy('createdAt','desc')`; `products`: `archived==false` | `!confirmed`: `1 + 25 + 400`; `confirmed`: `1 + 20 + 100 + 100` | One-time (`getDoc`/`getDocs`) | Open `Finance -> Opening Balances` | **~146** *(if unconfirmed & `products=[]`)* / **~20–70** *(if confirmed)* | **26** *(unconfirmed, `products` 15m warm)* / **0** *(confirmed, <3–15m RAM)* | **0** |
| **Finance: Couriers & Settings (`fin_settings`)** | `FinanceSettingsView.tsx:106-110` | `fin_settings/config`, `fin_couriers`, `fin_accounts` | `orderBy('sortOrder','asc')` | `1 + 100 + 20` | One-time (`getDoc`/`getDocs`, RAM cache) | Open `Finance -> Couriers & Settings` | **~10–30** (cold) | **0** (warm RAM) / **~10–30** (after F5) | **0** |
| **Finance: Add/Edit Courier, Sweep, Transfer, Add Account, Record Receivable/Payable, Single/Batch Entry, Categories, Reverse, Collect Customer Due, Courier Settle/Dispute/Return/Pay, `FinReceiptModal`** | `FinanceAccountsView.tsx`, `FinanceTransactionsView.tsx`, `FinanceIncomeExpenseView.tsx`, `FinanceCourierSettlementView.tsx`, `FinanceCustomerDueView.tsx`, `FinReceiptModal.tsx` | None on modal open | — | — | None on open *(txn reads on submit)* | Click action button / Receipt / Reverse inside Finance tabs | **0** on open | **0** | **0** |
| **Finance: Bounded Audit / Summary Rebuild / Recompute Balances** | `FinanceAccountsView.tsx` (`finSummary.ts:787`, `finForensics.ts:937`) | `fin_ledger` | `date >= startDate`, `date <= endDate`, `orderBy('date','desc'), orderBy('createdAt','desc')` | `500` *(default modal cap `auditMaxDocs`)* | One-time (`getDocs`) | Super Admin confirms Integrity Audit or Summary Rebuild modal | **~50–500** | **~50–500** (uncached) | **0** |
| **Finance: Backfill Confirm Modal** | `FinanceSalesCollectionView.tsx:1482-1579` (`salesPosting.ts`) | Uses Preview data *(re-verified inside txns on Apply)* | — | — | None on modal open *(writes txns on Confirm)* | Click "Backfill Missing Postings" | **150–600** (Preview) + writes | — | **0** |
| **People & CRM: Staff Permissions (`users / permissions`)** | `UserManagement.tsx:226-230` (`App.tsx:2125`) | `settings/rolePermissions`, `subBrands`, `users` | `orderBy('name')` | `1 + 50 + 250` (15–30m TTL) | One-time (`getDoc`/`getDocs`) | Super Admin opens `Staff Permissions` | **10–35** (cold) / **0** (warm) | **0** (<15m) | **0** |
| **People & CRM: Sign-up Approvals (`users / pending`)** | `UserManagement.tsx:226-230` (`App.tsx:2125`) | Same as `UserManagement` *(filters `status=='pending_approval'` in memory)* | `orderBy('name')` | `1 + 50 + 250` | One-time (`getDoc`/`getDocs`) | Super Admin opens `Sign-up Approvals` | **10–35** (cold) / **0** (warm) | **0** (<15m) | **0** |
| **People & CRM: Customer / Supplier / User Add-Edit-Override Modals** | `CustomerManagement.tsx`, `SupplierManagement.tsx`, `UserManagement.tsx` | None on open | — | — | None on open | Click Add / Edit / Permission Overrides modal | **0** on open | **0** | **0** |
| **Admin: Settings Excel/CSV Backups (10 buttons)** | `App.tsx:2284-2412` (`excelExport.ts:81-581`) | `products`, `orders`, `invoices`, `customers`, `suppliers`, `stockLogs`, `categories`, `brands`, `users` | `archived==false` (optional) | Up to `1,000` per collection (`600` all products) | One-time (`getDocs`) | Click any CSV/Excel Export or "Export Everything" | **~50–1,500** per click | **0–1,500** (depends on collection cache) | **0** |
| **Admin: Settings Legacy Migrations (Invoices / Customer IDs / Barcodes)** | `App.tsx:2415-2461` (`db.ts:1631, 2011, 2564, 4240`) | `invoices`, `customers`, `products` | None | `1,000` / `600` | One-time (`getDocs` + write/txn loops) | Click Migrate Invoices / Customer IDs / Barcodes | **~100–500** (+ `~240` txn reads in Barcode migration!) | **~100–500** | **0** |
| **Admin: Settings Wipe Sample Data Modal** | `App.tsx:2495-2618` | `products`, `categories`, `brands`, `orders`, `invoices`, `stockLogs` | None | Full wipe (`1,000`/batch) | One-time (`getDocs` + `writeBatch`) | Dual-factor confirm in Danger Zone modal | **~300–1,500+** | — | **0** |
| **Admin: Settings Legacy Image Scan** | `CompanySettingsView.tsx:1053` | `products` | None (`includeArchived=true`) | `600` (15m cached) | One-time (`getDocs`) | Click "Scan Legacy Product Images" | **~120** (cold) / **0** (warm) | **0** (<15m) | **0** |
| **Admin: Settings Large Doc / Base64 Scanner** | `CompanySettingsView.tsx:1098` (`dataUrlScanner.ts:208`) | `products`, `orders`, `invoices`, `preOrders`, `customers`, `users` | None | Hard-capped `<= 50` total docs/run | One-time (`getDocs`) | Click "Run Bounded Dry-Run Scan" | **<= 50** | **<= 50** | **0** |
| **Admin: Settings Historical Brand Reassignment** | `CompanySettingsView.tsx`, `subBrandsRegistry.ts:682-685` | `products`, `orders`, `invoices`, `preOrders` | `subBrand == 'SAT'` (on orders/invoices/preOrders) | `500` × 4 | One-time (`getDocs` + sequential `getDoc` on apply) | Super Admin runs Legacy SAT Brand Reassignment preview/apply | **~150–600** preview (+ **N** `getDoc` on apply) | **~150–600** | **0** |
| **Admin: Profile Settings (`personal`, `employment`, `account`, `notifications` tabs)** | `ProfileSettingsView.tsx:1-250` | None *(uses `user` prop)* | — | — | None | Open `Profile Settings` (4 non-security tabs) | **0** | **0** | **0** |
| **Admin: Profile Settings (`security` tab)** | `ProfileSettingsView.tsx:100-116` (`sessionProfile.ts:1125`) | `users/{uid}/loginHistory` | `orderBy('timestamp','desc')` | `10–20` | One-time (`getDocs`) | Open `Profile Settings -> Security` tab | **10–20** | **10–20** (no cache) | **0** |
| **Global: `refreshApplicationData(true)`** | `App.tsx:882-946` | `dashboard_summary/inventory`, `products` (×4 count), `categories`, `brands`, `productColors`, `productModels`, `users`, `preOrderStats/summary` | `forceRefresh=true` bypasses ALL caches! | `1 + 4 counts + ALL cats/brands/colors/models + 25 users + 1 stats` | One-time (`getDoc` + `getDocs` + `getCountFromServer`) | **Any Product / Stock / Category / Brand / User save or Refresh button** | **~50–120+ per save/refresh** *(incl. rule `get()` reads)* | **~50–120+** every call | **0** |
| **Standalone: Public Invoice Verification (`?verify_inv=`)** | `PublicInvoiceVerification.tsx:94` (`db.ts:4017-4069`) | `invoices`, `orders` | `invoiceNumber==candidate`, `invoiceId==candidate` | `1` per query | One-time (`getDocs`/`getDoc`) | Open QR / invoice verification link | **1–4** | **1–4** | **0** |
| **Standalone: Public Pre-Order Tracking (`/track/:token`)** | `PublicTrackingPortal.tsx:571-592` (`publicTrackingClient.ts`) | `publicTracking/{token}` | Doc ID == `token` | `1` | One-time `getDoc` + **5m polling timer** | External customer opens `/track/:token` | **1** | **1** | **~2 reads / 10m** (every 5m while visible) |
| **Standalone: Onboarding Wizard** | `OnboardingWizard.tsx:63-70` | None *(writes `settings/company` & `users/{uid}`)* | — | — | Writes only | Initial unconfigured workspace setup | **0** | **0** | **0** |

---

## 9. Composite Index Audit (`firestore.indexes.json` Cross-Check & Silent Fallbacks)

### A. Complete Audit of Multi-Clause (`where` / `orderBy`) & `COLLECTION_GROUP` Queries vs. `firestore.indexes.json`

| Code Location (`file:line`) | Collection / Scope | Query Clauses (`where` + `orderBy`) | In `firestore.indexes.json`? | Notes / Impact When Missing |
|---|---|---|---|---|
| `preOrderDb.ts:1519-1544` (`queryPreOrdersPage`) | `preOrders` | `subBrand ==` + `orderBy('createdAt','desc')` | **Yes** (L4) | Works |
| `preOrderDb.ts:1526-1544` (`queryPreOrdersPage`) | `preOrders` | `status ==` + `orderBy('createdAt','desc')` | **Yes** (L12) | Works |
| `preOrderDb.ts:1520-1544` (`queryPreOrdersPage`) | `preOrders` | `subBrand ==` + `status ==` + `orderBy('createdAt','desc')` | **Yes** (L20) | Also used by `getPreOrders` (`1608-1614`) |
| `preOrderDb.ts:1532-1544` (`queryPreOrdersPage`) | `preOrders` | `supplierId ==` + `orderBy('createdAt','desc')` | **Yes** (L29) | Also used by `getPreOrdersBySupplier` (`6960`) |
| `preOrderDb.ts:1535-1544` (`queryPreOrdersPage`) | `preOrders` | `paymentState ==` + `orderBy('createdAt','desc')` | **Yes** (L37) | Works |
| `preOrderDb.ts:1520,1535-1544` | `preOrders` | `subBrand ==` + `paymentState ==` + `orderBy('createdAt','desc')` | **Yes** (L53) | Works |
| `preOrderDb.ts:1500-1505` (`queryPreOrdersPage` phone search) | `preOrders` | `customerPhone ==` + `orderBy('createdAt','desc')` | **Yes** (L45) | Note: client-side brand check if Brand Admin searches phone |
| **`preOrderDb.ts:1519-1544` (`queryPreOrdersPage` multi-filter)** | `preOrders` | **`subBrand + supplierId + createdAt desc`** *(Brand Admin + Supplier filter!)* | **MISSING** | **Triggers `failed-precondition` fallback (drops ALL filters!)** |
| **`preOrderDb.ts:1519-1544` (`queryPreOrdersPage` multi-filter)** | `preOrders` | **`status + supplierId`**, **`status + paymentState`**, **`supplierId + paymentState`**, or **3-filter `subBrand + status + paymentState` + `createdAt desc`** | **MISSING** | **Every multi-filter combination triggers `failed-precondition` unfiltered fallback!** |
| **`preOrderDb.ts:1539` (`queryPreOrdersPage` alt sort)** | `preOrders` | **`sortDir='asc'` on `createdAt`** with ANY filter (`subBrand`/`status`/`supplierId`/`paymentState`), OR **`dueAmount` / `estimatedDeliveryDate`** with `status`/`supplierId`/`paymentState`/`desc` (only `subBrand+dueAmount desc`, `subBrand+EDD asc`, `status+EDD asc`, `customsStatus+EDD asc` exist) | **MISSING** *(partial)* | **Any non-covered filter + sort combination triggers `failed-precondition` unfiltered fallback!** |
| `preOrderDb.ts:4567` (`queryPreOrderDueList`) | `preOrders` | `dueAmount > 0` + `orderBy('dueAmount','asc')` + `orderBy('createdAt','asc')` | **Yes** (L126) | Has fallback at `4584` if index building/missing |
| `preOrderDb.ts:4421-4437` (`queryPreOrderPaymentsGroup`) | `payments` (`COLLECTION_GROUP`) | `status ==` + `createdAt desc`; `type ==` + `createdAt desc`; `method ==` + `createdAt desc`; `subBrand ==` + `createdAt desc`; `status ==` + `subBrand ==` + `createdAt desc` | **Yes** (L143–181) | Works when only 1 filter or `status + subBrand` |
| **`preOrderDb.ts:4423-4437` (`queryPreOrderPaymentsGroup`)** | `payments` (`COLLECTION_GROUP`) | **`type ==` + `subBrand ==` + `orderBy('createdAt','desc')`** *(Brand Admin + Payment Type filter!)* | **MISSING** | **Triggers `failed-precondition` fallback (drops ALL filters!)** |
| **`preOrderDb.ts:4425-4437` (`queryPreOrderPaymentsGroup`)** | `payments` (`COLLECTION_GROUP`) | **`method ==` + `subBrand ==` + `orderBy('createdAt','desc')`** *(Brand Admin + bKash/Cash/Bank filter!)* | **MISSING** | **Triggers `failed-precondition` fallback (drops ALL filters!)** |
| `preOrderDb.ts:4405` (`reversedPaymentIds`) | `payments` (`COLLECTION_GROUP`) | `where('type','==','reversal')` *(no `orderBy`)* | **Yes** (`fieldOverrides` L505) | Covered by single-field `COLLECTION_GROUP` override on `type` |
| **`preOrderDb.ts:4672, 9550`** (`getPreOrderPaymentsSummary`, `rebuildPreOrderStats`) | `payments` (`COLLECTION_GROUP`) | **`where('status','==','pending')`** *(no `orderBy`)* | **MISSING `fieldOverrides`** | **`fieldOverrides` (`L494-512`) only lists `createdAt` & `type` — NOT `status`!** Fails silently via `.catch(() => null)` unless manually added in Console, causing `pendingPaymentCount = 0` for Brand Admins! |
| `preOrderDb.ts:6882` (`getPreOrderSupplierPayments`) | `preOrderSupplierPayments` | `preOrderIds array-contains` + `createdAt desc` | **Yes** (L102) | Covered; swallows error with `.catch(() => null)` |
| `preOrderDb.ts:6890` (`getPreOrderSupplierPayments`) | `preOrderSupplierPayments` | `preOrderId ==` + `createdAt desc` | **Yes** (L86) | Covered; swallows error with `.catch(() => null)` |
| `preOrderDb.ts:6929` (`getPreOrderSupplierPaymentsBySupplier`) | `preOrderSupplierPayments` | `supplierId ==` + `createdAt desc` | **Yes** (L94) | Fallback keeps `where('supplierId')` |
| `preOrderDb.ts:7037` (`getPreOrderAuditLogs`) | `preOrderAudit` | `preOrderId ==` + `timestamp desc` | **Yes** (L78) | Throws non-permission errors |
| **`preOrderDb.ts:7095-7098` (`getPreOrderAccountingPostings`)** | `accountingPostings` | `preOrderId ==` + `orderBy('timestamp','desc')` | **Sort Mismatch** (L184 has `timestamp: ASCENDING`) | While Firestore can sometimes invert equality-prefixed indexes, `preOrderDb.ts:7101` explicitly catches `failed-precondition` for `timestamp DESC` mismatch and runs unordered fallback |
| `db.ts:1247, 1442` (`getProductsPage`, `getProductBadgeCounts`) | `products` | `archived ==` + `stockStatus ==` (+ implicit `__name__`) | **Yes** (L265) | Works |
| `db.ts:1250, 1444` (`getProductsPage`, `getProductBadgeCounts`) | `products` | `archived ==` + `status ==` (+ implicit `__name__`) | **Yes** (L273) | Works |
| `db.ts:2105` (`getStockLogs`) | `stockLogs` | `productId ==` + `orderBy('timestamp','desc')` | **Yes** (L208) | Has broad fallback at `db.ts:2122` on any error |
| `db.ts:5327` (`getSupplierPayments`) | `supplierPayments` | `supplierId ==` + `orderBy('createdAt','desc')` | **Yes** (L257) | Has broad fallback at `db.ts:5341` on any error |
| `finDb.ts:1808-1836` (`getLedgerPage`) | `fin_ledger` | Any subset of `accountIds CONTAINS`, `type == / in`, `category ==`, `date >= / <=` + `orderBy('date','desc'), orderBy('createdAt','desc')` | **Yes** (L369–443) | All 8 index combinations deployed in `firestore.indexes.json`! |
| `finDb.ts:1868` (`getReversedEntryIdsSet`) | `fin_ledger` | `type == 'reversal'` + `date desc, createdAt desc` | **Yes** (L377) | Covered |
| `finSummary.ts:787`, `finForensics.ts:150,937`, `salesPosting.ts:1888` | `fin_ledger` | `date >= / <=` + `date desc, createdAt desc` | **Yes** (L369) | Covered |
| `salesAnalytics.ts:993-1013` (`getSalesCollectionPage`) | `fin_ledger` | `sellingBrand ==` + optional `date >= / <=` + `date desc, createdAt desc` | **Yes** (L485) | Covered |
| *Legacy / Unused Indexes in `firestore.indexes.json`* | `attendance` (3), `expenses` (3), `incomes` (3), `companyPurchases` (1), `companyLosses` (1), `otherReceivables` (1), `investments` (1), `importShippingCosts` (1), `financeDaily` (1), `monthlyClosings` (1) | Historical / removed collections | **16 Unused Composite Indexes** | Dead weight (no write cost if collections aren't written, except `incomes`/`expenses` if any legacy writes exist) |

*(Note: Single-field `where(A) + orderBy(A)` range queries like `db.ts:1385, 1393` SKU/Name search, `db.ts:2718-2723` orders date filter, `db.ts:4110-4115` invoices date filter, `salesAnalytics.ts:431-458` due orders/preOrders, and `finDb.ts:2069` `fin_summary` date range are satisfied by Firestore's built-in single-field indexes.)*

---

### B. Every Silent `failed-precondition` / Error Fallback & Extra Read Cost

| `file:line` | Function | Trigger Condition | What the Fallback Does | Extra Reads per Trigger |
|---|---|---|---|---|
| `src/firebase/preOrderDb.ts:1556-1583` | `queryPreOrdersPage` | Any missing multi-filter or alt-sort index in `preOrders` (e.g., **Brand + Supplier**, **Status + Supplier**, **Status + Payment**, **`createdAt asc` + filter**) | Catches `failed-precondition`, **drops ALL `where` filters**, re-queries `preOrders` by `orderBy('createdAt','desc'), limit(26)`, and filters client-side | **+26 unfiltered reads** per page (plus user must page through irrelevant brand/status docs to find sparse matches -> **50–150+ wasted reads**) |
| `src/firebase/preOrderDb.ts:4448-4466` | `queryPreOrderPaymentsGroup` | Missing `COLLECTION_GROUP payments` index (always happens on **Brand + Type** or **Brand + Method**) | Catches `failed-precondition`, **drops ALL `where` filters**, re-queries `collectionGroup('payments')` by `orderBy('createdAt','desc'), limit(26)`, hydrates up to 10 parent `preOrders`, and filters client-side | **+26 unfiltered payment reads + up to 10 parent `getDoc` reads = +26–36 reads per page** (and 2x when combined with pagination reset bug!) |
| `src/firebase/preOrderDb.ts:4584-4608` | `queryPreOrderDueList` | Missing/building `(dueAmount ASC, createdAt ASC)` index on `preOrders` | Catches `failed-precondition`, **drops `where('dueAmount','>',0)`**, reads oldest `preOrders` (`orderBy('createdAt','asc'), limit(51)` — mostly old settled/cancelled orders!) | **+51 mostly irrelevant old pre-order reads** per page |
| `src/firebase/db.ts:2117-2137` | `getStockLogs` | Missing `(productId, timestamp desc)` index or error on `stockLogs` | Catches any error, runs **unfiltered & unordered** `query(collection(db,'stockLogs'), limit(safeLimit))` (`50–80`) and filters `productId` in memory | **+50–80 unrelated `stockLogs` reads** (and misses logs for the selected product if not in the arbitrary 50!) |
| `src/firebase/db.ts:5337-5351` | `getSupplierPayments` | Missing `(supplierId, createdAt desc)` index or error on `supplierPayments` | Catches any error, runs **unfiltered & unordered** `query(collection(db,'supplierPayments'), limit(150))` and filters `supplierId` in memory | **+50–150 unrelated `supplierPayments` reads** |
| `src/firebase/preOrderDb.ts:4671-4673 & 9550` | `getPreOrderPaymentsSummary` / `rebuildPreOrderStats` | Missing `fieldOverrides` `COLLECTION_GROUP` exemption on `payments.status` | `.catch(() => null)` silently swallows failure! Notice `getPreOrderPaymentsSummary` already ran the `120 preOrders` query in `Promise.all` (**reads wasted if `pending` count silently drops to 0**) | **0 extra reads on fail**, but silently zeroes `pendingCountApprox` while spending 120 `preOrders` reads |
| `src/firebase/preOrderDb.ts:7101-7108` | `getPreOrderAccountingPostings` | `failed-precondition` on `(preOrderId, timestamp DESC)` when `firestore.indexes.json` has `ASC` | Drops `orderBy('timestamp','desc')`, keeps `where('preOrderId','==',id)`, sorts in memory | **+1–50 reads** (bounded by `limitCount`, same filter kept) |
| `src/firebase/preOrderDb.ts:6938-6950 & 6969-6981` | `getPreOrderSupplierPaymentsBySupplier` / `getPreOrdersBySupplier` | `failed-precondition` on `(supplierId, createdAt desc)` | Drops `orderBy`, keeps `where('supplierId','==',id)`, sorts in memory | **+1–150 reads** (same filter kept) |
| `src/firebase/preOrderDb.ts:1511-1514` | `queryPreOrdersPage` (phone/PO search) | Error on `customerPhone + createdAt desc` or prefix query | Silently falls through to `buildPrimaryQuery()` cursor scan (and its own fallback if needed) | **+26 reads** |

---

## 10. Updated Top 15 Read Consumers (After Full Audit + Index & Action Findings)

> **What Changed from Report 1:**
> - **Rank #5 (`AllPreOrdersView` & `PaymentManagementView`)** increased from `300–1,000` to **`400–1,400`** because the **missing `preOrders` & `COLLECTION_GROUP payments` composite indexes** (`subBrand+supplierId`, `type+subBrand`, `method+subBrand`) silently trigger **unfiltered 26-doc scans** on top of the filter-reset double-fetch bug.
> - **Rank #6 (`Login Startup` + Forced `refreshApplicationData(true)`)** increased from `300–900` to **`500–1,400`** because **`App.tsx:882-946` re-runs the entire ~11-query startup batch with `forceRefresh=true` (bypassing every cache)** after every product, stock, category, brand, or user save/refresh!
> - **Rank #12 (`Finance` metadata & `Opening Balances`)** now notes that **`FinanceOpeningWizard.tsx:107-112`** reads **`getProducts(false)` (~120 docs) + CG `payments(25)`** whenever `!openingConfirmed` because `App.tsx` no longer preloads `products`.

| New Rank | Consumer / Pattern (with New Findings Highlighted) | Est. Reads / Day (1–3 Staff) | Exact Fix | Risk |
|---|---|---|---|---|
| **1** *(same)* | **`PreOrderDetailDrawer` + `PreOrderShipmentTab`** (`PreOrderDetailDrawer.tsx:465-499`, `PreOrderShipmentTab.tsx:196-200`) | **800 – 2,500+** | Lazy-load `auditLogs`, `receipts`, `accountingPostings`, and `supplierPayments` only on tab click; cache per-order drawer bundle in RAM 2m; unify `preOrderSupplierPayments` queries. | **Low** |
| **2** *(same)* | **`getPreOrderPaymentsSummary` Brand-Scope Bypass + Missing `payments.status` CG Override** (`preOrderDb.ts:4642-4674`) | **600 – 2,000+** | Store `dueOrdersCount` & `byBrand[code]` inside `preOrderStats/summary` (1 read for all roles) and add `status` `COLLECTION_GROUP` override in `firestore.indexes.json` if ungrouped `pending` queries remain. | **Medium** |
| **3** *(same)* | **`CompanySettingsView` Sub-Brand Reference Scan** (`CompanySettingsView.tsx:421-459`, `subBrandsRegistry.ts:528-553`) | **400 – 1,600+** | Remove upfront `countSubBrandReferences` from mount `useEffect` (4×100 reads/brand); check `limit(1)` only when Delete is clicked. | **Low** |
| **4** *(▲ up)* | **`Login Startup Batch` + `refreshApplicationData(true)` Forced Cache Bypass After Mutations** (`App.tsx:882-946, 1051-1061`, `db.ts:206-210`) | **500 – 1,400** *(was #6)* | Fix `getDocsCacheFirstWhenSynced` empty-cache bug (`db.ts:208`); stop passing `forceRefresh=true` to all 11 queries inside `refreshApplicationData` after every product/stock/category save (only refresh changed slice!); fold badge counts into `dashboard_summary/inventory`. | **Low** |
| **5** *(same, ▲ est)* | **`AllPreOrdersView` & `PaymentManagementView` Filter Double-Fetch + Missing Composite Indexes Fallback** (`AllPreOrdersView.tsx:262-331`, `PaymentManagementView.tsx:253-348`, `preOrderDb.ts:1556, 4448`) | **400 – 1,400** | Add missing composite indexes to `firestore.indexes.json` (`preOrders`: `subBrand+supplierId+createdAt desc`, `status+supplierId`, `status+paymentState`; `payments` CG: `type+subBrand+createdAt desc`, `method+subBrand+createdAt desc`) AND fix filter-reset double-fetch + add 2m SWR cache. | **Low** |
| **6** *(▼ from #4)* | **`ProductManagement` Keystroke Search (`searchProductsBounded`)** (`ProductManagement.tsx:435-444`, `db.ts:1346`) | **300 – 1,200** | Increase debounce to `450ms`, require `>= 3` chars before server fallback, or cache the ~120-product catalog in `localStore` (15m) for 0-read local filtering. | **Low** |
| **7** *(same)* | **`OrderManagement` + `InvoiceManagement` + `StockOperations` + `CustomerManagement` Page Overlap & Detail Clicks** (`OrderManagement.tsx:320`, `InvoiceManagement.tsx:120`, `ProductManagement.tsx:994, 1254`) | **300 – 850** | Share `orders_page` cache with `InvoiceManagement` (instead of separate `getOrders(40)`) & `ProductManagement.checkProductReferences`; reuse cached `ALL_80` stockLogs when clicking a product row; extend `TXN_PAGE_TTL_MS`. | **Low** |
| **8** *(same)* | **Security Rules `get()` Overhead on Multi-Query Screens** (`firestore.rules:55-120`) | **300 – 900** *(hidden rule reads)* | Directly reduced by cutting concurrent queries in #1, #3, #4, #5, #6, #7; simplify 2-doc rule checks where single `users/{uid}` check suffices. | **Medium** |
| **9** *(same)* | **Manual Integrity / Rebuild / Export / Legacy Migration Spikes** (`runPreOrderIntegrityCheck`, `rebuildPreOrderStats`, `excelExport.ts`, `ProductManagement.tsx:1843`, `App.tsx:2284-2615`) | **200 – 1,500** *(per usage day)* | Make integrity check compare parent summary fields first before scanning subcollections; batch Barcode migration; warn on `Export All Catalog (On-Demand)` when `products=[]`. | **Low** |
| **10** *(same)* | **`ProductBadgeCounts` (`getCountFromServer` ×4 on Login + Every `refreshApplicationData(true)`)** (`db.ts:1422`, `App.tsx:893, 1057`) | **150 – 450** | Store `outOfStockCount`, `archiveCount`, `pendingProductsCount`, and `deletionRequestsCount` inside `dashboard_summary/inventory` instead of running 4 `getCountFromServer` calls per login & mutation. | **Low** |
| **11** *(same)* | **`PreOrderOverviewView` "Load Detailed" + `preOrderAudit` Feed** (`preOrderDb.ts:9872`) | **150 – 500** | Keep default summary-only view; lazy-load `preOrderAudit` only when Activity panel is opened or embed last 5 items in `preOrderStats/summary`. | **Low** |
| **12** *(updated)* | **Finance RAM-Only Caches + `Opening Balances` (`!openingConfirmed`) Catalog Scan** (`finDb.ts`, `FinanceOpeningWizard.tsx:107-112`, `FinanceTransactionsView`) | **150 – 500** | Persist `finSettings`, `finAccounts`, `finCategories`, `finCouriers`, `reversedLedgerIds` in `localStore` (15m TTL); read `dashboard_summary/inventory.totalValuation` in `FinanceOpeningWizard` instead of calling `getProducts(false)` (~120 reads). | **Low** |
| **13** *(same)* | **`GlobalSearchPalette` "Load Cloud Records" (`Ctrl+K`)** (`GlobalSearchPalette.tsx:123-167`) | **150 – 400** *(on click)* | Query only the active selected entity tab or reuse already-cached `localStore` arrays instead of firing 9 queries at once. | **Low** |
| **14** *(same)* | **`SupplierManagement` & `PreOrderSupplierManagement` Detail Clicks** (`SupplierManagement.tsx:190`, `PreOrderSupplierManagementView.tsx:177`) | **100 – 300** | Query `stockLogs` with `where('supplierId')` instead of reading 50 global `stockLogs`; reuse cached orders/private costs. | **Low** |
| **15** *(same)* | **`CustomerManagement` Detail Click (3 Queries / Customer) + `PublicTrackingPortal` 5m Polling** (`CustomerManagement.tsx:213-216`, `PublicTrackingPortal.tsx:575`) | **60 – 250** | Lazy-load Customer Pre-Orders tab on demand & deduplicate `customerId` vs `customerPhone` lookup; optionally increase external `/track/:token` poll interval from 5m to 10–15m. | **Low** |


---

# Part 5: Final Verification & Static Audit Status (2026-12-21)

> **Static Analysis Only:** All read counts below are static estimates from current source code (production build without `<React.StrictMode>` 2x), assuming typical dataset sizes (~120 active products, ~10–30 daily orders, ~100–250 customers, ~60–150 pre-orders, ~10–30 staff, ~2 selling sub-brands). Exact production billing must be confirmed in Firebase Console Usage.

## 11. Small Safe Fixes Applied in Part 5
1. **`src/firebase/db.ts:206-212` (`getDocsCacheFirstWhenSynced`)**: Accept empty `cachedSnap` when `localStore.isSyncFresh(syncKey, maxAgeMs)` is true and `minExpectedCount === undefined`, fixing repeated server hits on legitimately empty collections (`productColors`, `productModels`, `brands`).
2. **`src/components/CompanySettingsView.tsx:449-461`**: Keyed the counter/reference-count `useEffect` by primitive `sellingBrandCodesKey` (sorted comma-joined `shortCode`s) instead of the `sellingBrands` array reference so `loadCountersAndRefs` does not re-fire on unrelated `companySettings`/`subBrandsList` reference updates.
3. **`src/components/ProductManagement.tsx:344`**: Increased product search debounce from `250ms` to `450ms` to reduce prefix query bursts while typing.

## 12. Estimated Reads by Role (Current Code)

### A. Key User Flows (Super Admin vs. Brand Admin)
| Flow | Super Admin (Cold / Warm) | Brand Admin (Cold / Warm) | Notes |
|---|---|---|---|
| **Login + Idle 10 minutes** | **~18–65** cold / **1–8** warm / **0** idle | **~18–65** cold / **1–8** warm / **0** idle | `users/{uid}` (1) + `settings/company` (1) + `settings/rolePermissions` (1) + `subBrands` (0–5) + ref tables (`categories`, `brands`, `productColors`, `productModels`, 30m TTL, empty cached) + Dashboard (`1` `onSnapshot` + `0–7` daily sales docs). **0** `getCountFromServer` badge queries; **0** attendance/presence reads. |
| **One product edit** (`updateProduct`) | **2** txn reads (`products/{id}` + `dashboard_summary/inventory`) + **0** startup queries | **2** txn reads + **0** startup queries | Only 1 write (`products/{id}` + summary delta); local caches patched in-place. Non-inventory-affecting fields = **0** reads. |
| **One stock-in** (`StockOperations`) | **2** txn reads (`products/{id}` + `dashboard_summary/inventory`) + **0** startup queries | **2** txn reads + **0** startup queries | `addStockLog` appends 1 doc and prepends to local cache; **0** full reloads. |
| **One pre-order drawer open** (`PreOrderDetailDrawer`) | **<= 4 queries** (~5–25 docs) / **0** reopen <2m | **<= 3 queries** (~4–20 docs, no `private/cost` if restricted) / **0** reopen <2m | Loads only `preOrders/{id}`, `payments` (limit 100), `statusHistory` (limit 50), and `private/cost` if permitted. All other tabs (`audit`, `receipts`, `accountingPostings`, `supplierPayments`, `shipments`) are lazy & cached 2m. |
| **One payment collection** (`collectPreOrderPayment`) | **~10–15 + `2K` docs** (Cash auto-verified) / **~5–7 + `2K`** (non-Cash pending) | **~5–7 + `2K` docs** (non-Cash pending or non-admin) | `K` = existing payments on that order (read once via query + locked via `txn.get`). Auto-verified Cash reads `opening_city_bank`, `fin_accounts/{id}`, `fin_ledger/{advId}`, `fin_summary/global`, `fin_summary/daily_{date}`. |

### B. Opening Each Sidebar Screen Once (Cold Session / Warm Cache)
| Sidebar Screen | Super Admin | Brand Admin | Notes |
|---|---|---|---|
| **Dashboard** | 1–8 / 1 | 1–8 / 1 | Single `onSnapshot` on `dashboard_summary/inventory` + up to 7 daily sales docs (3m RAM cache). |
| **Products & Stock / Out of Stock / Archive / Pending / Deletion Requests** | 1–30 / 0 (<5m) | 1–30 / 0 (<5m) | Brand Admin cannot access Archive / Pending / Deletion Requests. Search debounce now 450ms. |
| **Categories / Brands / Attributes** | 0 / 0 | 0 / 0 | Renders cached login props; mutations patch local state only. |
| **Stock In / Out / Adjust / Master Ledger** | 80–110 / 0 (<5m) | 80–110 / 0 (<5m) | Shares `products_page(30)` + `stockLogs(80)`. |
| **Pre-Orders: Overview** | 18 / 0 (<3m) | 18 / 0 (<3m) | "Load Detailed" is manual button only. |
| **Pre-Orders: Create Pre-Order** | 0–30 / 0 (<15m) | 0–30 / 0 (<15m) | Cached `suppliers(250)`; +1–2 docs per BD phone lookup. |
| **Pre-Orders: All Pre-Orders** | 26 (+cold suppliers) | 26 (+cold suppliers) | All composite indexes added; zero silent unfiltered fallback; `filterKey` cursor fix prevents double-fetch. |
| **Pre-Orders: Payment Management** | 27–37 (1 summary + 26 page + up to 10 parents) | 27–37 (1 summary + 26 page + up to 10 parents) | **Fixed:** Brand Admin now uses 1-doc `preOrderStats/summary.byBrand` (no 120+50 scan!). |
| **Pre-Orders: Shipment Tracking** | 20–60 (+cold suppliers) | 20–60 (+cold suppliers) | Bounded `limit(60)`. |
| **Pre-Orders: Customer Tracking Links** | 25 (50 if auto-expiry runs) | 25 (50 if auto-expiry runs) | Bulk actions gated behind confirmation dialog. |
| **Pre-Orders: Supplier Management** | 15–30 (+30–100 on click) | Restricted / same if permitted | Bounded `limit(150/200)` + max 25 `private/cost`. |
| **Pre-Orders: Reminders Center** *(Removed)* | 0 | 0 | Removed; redirects to `preorder_overview`. |
| **Pre-Orders: Reports & History** *(Removed)* | 0 | 0 | Removed; redirects to `preorder_overview`. |
| **Pre-Orders: Help & Guide** *(Removed)* | 0 | 0 | Removed; redirects to `preorder_overview`. |
| **Sales: Order Desk / Orders** | 121 / 0 (<5m) | 121 / 0 (<5m) | `orders(30) + count(1) + customers(60) + products(30)`. |
| **Sales: Invoices** | 71–102 / 0 (<5m) | 71–102 / 0 (<5m) | Still calls separate `getOrders({ limitCount: 40 })` (see §13.D). |
| **Sales: Due Payments** | 10–50 (+60 on Settled tab) | 10–50 (+60 on Settled tab) | Bounded `dueOrders(50)`. |
| **Finance: Accounts** | ~9–35 / 0 (<15m meta) | Super Admin Only | 15m `localStore` cache persists across F5 refresh. |
| **Finance: Transactions / Income & Expense** | ~32–65 / 0 (warm) | Super Admin Only | Defaults to current month; `fin_ledger(31)` + `fin_summary`. |
| **Finance: Sales & Collection** | ~15–65 / 0 (warm) | Super Admin Only | Chunked `in` (`<=30` IDs) order hydration + daily summaries. |
| **Finance: Courier Settlement / Customer Due** | ~25–62 / 0 (warm) | Super Admin Only | Bounded `limit(30)` pages + `fin_summary/global`. |
| **Finance: Opening Balances** | **1** (unconfirmed) / 0 (confirmed warm) | Super Admin Only | Uses `settings/inventorySummary` (1 doc); payment match manual button only. |
| **Finance: Couriers & Settings** | ~10–30 / 0 (warm <15m) | Super Admin Only | 15m `localStore` metadata cache. |
| **People & CRM: Customers** | 31 (+0–2 on Pre-Orders tab) | 31 (+0–2 on Pre-Orders tab) | Pre-Orders lazy-loaded on tab click; phone query skipped on `customerId` hit. |
| **People & CRM: Suppliers** | 15–31 (+scoped `stockLogs` on click) | 15–31 (+scoped `stockLogs` on click) | Uses `where('supplierName', '==', ...)` `limit(50)`. |
| **People & CRM: Users / Permissions / Sign-up Approvals** | 10–35 / 0 (<15m) | 10–35 (registry) / Super Admin Only (perms/pending) | Cached 15m (`limit(250)`). |
| **Administration: Company Settings** | ~200–801 (1st open, 2 brands) | Super Admin Only | **Fixed:** No longer re-fires on reference-identity changes (`sellingBrandCodesKey`), though initial upfront `countSubBrandReferences` remains (see §13.D). |
| **Administration: Profile Settings** | 0 (4 tabs) / 10–20 (`security`) | 0 (4 tabs) / 10–20 (`security`) | `loginHistory` only on Security tab. |

## 13. Static Audit Findings (Limits, Listeners, Loops & Remaining Items)

### A. Queries Still Without `limit(...)`
- **Zero unbounded `getDocs` / `onSnapshot` collection scans remain in runtime code.**
- The only `query(...)` calls without `limit(...)` are:
  1. `src/finance/salesAnalytics.ts:774` — `where(documentId(), 'in', chunk)` (strictly capped by chunk size `<= 30` IDs).
  2. `src/firebase/db.ts:1709-1712` — `getProductBadgeCounts` using `getCountFromServer(...)` (legacy fallback; no longer called on login).
  3. `src/firebase/dashboardSummary.ts:1239-1249` — `estimateRebuildSummaryReads` using `getCountFromServer(...)` (manual rebuild dialog only).
  4. `src/firebase/db.ts:2754` & `5613` — `getCollectionCount` (`getCountFromServer`) and `getSuppliersSummaryAggregate` (`getAggregateFromServer`).

### B. `onSnapshot` Listeners & Unsubscribe Hygiene
- **Active runtime listener (1 total):** `src/components/DashboardView.tsx:154` -> `subscribeDashboardInventorySummary` (`src/firebase/dashboardSummary.ts:1059`), **properly unsubscribed** in the effect cleanup (`return () => { cancelled = true; unsubscribeInventory(); }`).
- **In-memory/local pub-sub helpers (0 Firestore reads):** `subscribeLowDataMode`, `subscribeFirestoreMeter`, `subscribeQuotaGuardConfig`, `subscribeSubBrandsChange` — all properly unsubscribed.
- **Unused legacy `onSnapshot` wrappers (0 active callers):** 10 `subscribeTo*` helpers in `src/firebase/db.ts` (`261, 347, 493, 638, 788, 1848, 2928, 3255, 4610, 5639`) + `subscribeToAccountingPostings` in `src/firebase/preOrderDb.ts:7394`. Safe to delete in a future cleanup PR.

### C. `useEffect` Loop & Timer Check
- **`setInterval` loops:** Only **1** Firestore-touching interval exists: `src/components/PreOrders/PublicTrackingPortal.tsx:579` (**15 minutes**, paused when tab is hidden via `visibilitychange`). All other intervals are local clocks, countdown timers, upload progress bars, or `/version.json` static fetch (0 Firestore reads).
- **`useEffect` dependencies:** `CompanySettingsView.tsx:449` was stabilized to `[sellingBrandCodesKey]` in Part 5. Remaining object/array deps flagged by static scan (`App.tsx:1136` brand-filter sync, `App.tsx:1367` `popstate` handler, `CompanySettingsView.tsx:525` local form state, `CreatePreOrderView.tsx:407` local form sync, `PreOrderDetailDrawer.tsx:458/462` prop mirrors, `ProfileSettingsView.tsx:86` form fields) do **not** trigger Firestore reads/writes and cannot cause read loops.

### D. Remaining Unfixed Items from Original `docs/FIRESTORE_READ_AUDIT.md` (Low Priority / Optional)
1. **`CompanySettingsView` upfront `countSubBrandReferences`** (`CompanySettingsView.tsx:435-446`): Initial mount still runs 4 × `limit(100)` queries per sub-brand (~200–801 reads for 2 brands, once per visit) to power the Delete button disabled state (`canDelete = refCount === 0`). Moving to lazy `limit(1)` check on Delete click would save those reads whenever Settings is opened.
2. **`InvoiceManagement` overlapping `getOrders({ limitCount: 40 })`** (`InvoiceManagement.tsx:123`): Uses a separate cache key from `OrderManagement`'s `orders_page(30)`, duplicating recent order reads if both screens are opened cold.
3. **`DuePayments` "Recently Settled" tab** (`DuePayments.tsx:122, 146`): Still calls `getOrders({ limitCount: 60 })` on tab switch.
4. **`OrderManagement` / `InvoiceManagement` date filters**: Still bypass the 5m `orders_page` / `invoices_page` TTL cache (30 reads per date change).
5. **Login reference tables (`categories`, `brands`, `productColors`, `productModels`)**: Still loaded on login (30m cached; empty-collection bug fixed in Part 5) rather than deferred until opening Product/Order/Stock forms or packed into 1 doc.
6. **`ProductManagement` `searchProductsBounded`**: Debounce increased to 450ms in Part 5, but still falls back to 2 prefix queries for any search query with `<30` local matches (could use min 2–3 chars or a cached ~120-item catalog pool).
7. **`CustomerTrackingLinksView` auto-expiry re-fetch**: When `trackingAutoExpiryEnabled` expires links on mount, it immediately re-calls `fetchPage()` (1 extra page read on that mount).
8. **`ProfileSettingsView` `security` tab**: `loginHistory` (`limit 10–20`) has no TTL cache.
9. **Legacy `firestore.indexes.json` entries & unused `subscribeTo*` wrappers**: 16 legacy composite indexes (removed collections such as `attendance`, etc.) and 11 unused `subscribeTo*` helper functions can be pruned later.
10. **Security Rules `get()` overhead**: Cutting query fan-out across Parts 1B–5 already reduced hidden rule `get()` reads proportionally; simplifying 2-doc helper checks into custom claims or single-doc checks remains a future option if rule reads ever matter.


---

# Part 6: Final Small Items Complete (2026-12-21)

All remaining low-priority items targeted in Part 6 have been completed with no changes to accounting logic, permissions, brand rules, or existing Firestore data.

## 14. Part 6 Changes & Before/After Estimates

| Item | Before | After | Key Files |
|---|---|---|---|
| **1. Company Settings (`countSubBrandReferences`)** | 4 × `limit(100)` per sub-brand on page open (~200–801 reads for 2 brands) | **0 reads** on open; **4 × `limit(1)`** only when Delete is clicked (Delete enabled by default unless only active brand; clear blocking error listing matching collections) | `src/components/CompanySettingsView.tsx`, `src/firebase/subBrandsRegistry.ts` |
| **2. InvoiceManagement orders lookup** | Separate `getOrders({ limitCount: 40 })` (up to 40 reads) | Reuses shared **`orders_page`** cache via `getOrdersPage({ pageSize: 30 })` (**0 reads** when warm <5m) | `src/components/InvoiceManagement.tsx` |
| **3. DuePayments Recently Settled** | Uncached `getOrders({ limitCount: 60 })` (up to 60 reads) | Shared 5m-cached `getOrdersPage({ pageSize: 30 })` (**0–30 reads**, **0** when warm <5m) | `src/components/DuePayments.tsx` |
| **4. Orders & Invoices date filters** | Bypassed cache on every date filter edit (30 reads each) | Date-scoped cache keys (`orders_page_{from}_{to}`, `invoices_page_{from}_{to}`) with **5m TTL** (**0 reads** on repeat range) | `src/firebase/db.ts` |
| **5. Login catalog lookups** | Loaded `categories`, `brands`, `productColors`, `productModels` on every login (~25–100 cold reads) | **0 reads** at login / Dashboard / Finance / CRM / Settings; lazily loaded per screen (30m TTL cache) only when Product/Pre-Order screens requiring them open | `src/App.tsx` |
| **6. Dead code cleanup** | 11 unused `subscribeTo*` wrappers + 4 unused read helpers (`getProductAttributes`, `getActiveSuppliers`, `getPreOrdersList`, `getPreOrderNotifications`) | Removed cleanly along with unused `onSnapshot`, `Unsubscribe`, and `perfTrackListener` imports in `db.ts` and `preOrderDb.ts` (0 `onSnapshot` refs remain in either file) | `src/firebase/db.ts`, `src/firebase/preOrderDb.ts` |

---

# Pre-Order Menu Cleanup (Notifications & Reminders, Reports & History, Help & Guide)

Permanently removed **"Notifications & Reminders"** (`preorder_reminders`), **"Reports & History"** (`preorder_reports`), and **"Help & Guide"** (`preorder_help`) while preserving Pre-Order Overview (`preOrderStats/summary`), Create Pre-Order, All Pre-Orders, Payment Management, Shipment Tracking, Customer Tracking Links, Supplier Management, Order Drawer Audit tab (`preOrderAudit`), `accountingPostings`, and Finance auto-posting.

## 15. Before vs. After Reads & Writes

| Flow / Feature | Before (Reads / Writes) | After (Reads / Writes) | Notes |
|---|---|---|---|
| **Create Pre-Order (`createPreOrder`)** | Writes `preOrderNotifications` doc (+1 write) alongside order/payment/audit/stats/finance | **0 `preOrderNotifications` writes** | All core pre-order, payment, audit, stats, and finance ledger writes preserved |
| **Collect / Verify / Refund Payment (`collectPreOrderPayment`, `verifyPreOrderPayment`, `recordPreOrderRefund`)** | +1 write to `preOrderNotifications` per action | **0 `preOrderNotifications` writes** | Payment, lock, audit, stats, and finance ledger writes preserved |
| **Status Change / Receive Stock / Convert to Sale / Cancel (`updatePreOrderStatus`, `receivePreOrderStock`, `convertPreOrderToSale`, `cancelAndReconcilePreOrder`)** | +1 write to `preOrderNotifications` per transition | **0 `preOrderNotifications` writes** | Status history, stock, invoice/order, audit, stats, and finance writes preserved |
| **Header Notification Bell (`NotificationCenter.tsx`)** | `getDocs(preOrderNotifications limit 10)` (**1–10 reads** on open/refresh) + `markAllPreOrderNotificationsRead` batches (**1–10 writes**) | **0 reads / 0 writes** to `preOrderNotifications` | Bell continues showing ERP notifications, low stock alerts, and pending user approvals |
| **Reminders Center & Daily Sync (`RemindersCenterView`, `syncDailyTimeBasedReminders`)** | **15–32 reads** on open; **+100–300 reads + up to 500 writes** on Refresh | **0 reads / 0 writes** (view & sync removed) | Route `preorder_reminders` redirects to `preorder_overview` |
| **Pre-Order Reports (`PreOrderReportsView`, `loadPreOrderReportsDataset`)** | **250–700 reads** per Load Report click | **0 reads / 0 writes** (view & dataset loader removed) | Route `preorder_reports` redirects to `preorder_overview` |
| **Help & Guide (`PreOrderHelpView`)** | **0 reads / 0 writes** | **0 reads / 0 writes** (view removed) | Route `preorder_help` redirects to `preorder_overview` |
| **Firestore Rules (`preOrderNotifications`)** | Writable by working pre-order users | `allow read: if isSuperAdmin(); allow write: if false;` | Existing `preOrderNotifications` documents left untouched in Firestore |

---

# HR Management (Part 1: Profiles, Contracts, Dashboard)

Added **HR Management** under **People & CRM** (`tab: 'hr'`) with RBAC permissions `hrView` (Admin default ON), `hrManage` (Super Admin ONLY — locked in UI, helpers, and `firestore.rules`), and `hrReview` (Admin default ON, prepared for Part 2).

## 16. HR Management Read & Write Cost Breakdown

| Action | Firestore Reads | Firestore Writes | Notes |
|---|---|---|---|
| **Open HR Management (cold)** | **1 query** (`<= 100` docs, `limit(100)`) | **0** | Cached in RAM + `localStore` for **15 minutes** |
| **Re-open HR Management (< 15m)** | **0** | **0** | Served from 15-minute `hr_staff_list` cache |
| **HR Dashboard KPIs / Search / Status Filter** | **0** | **0** | All KPIs and `"Contract Expired"` status computed client-side (`Asia/Dhaka`) |
| **Open HR Profile Detail Modal** | **0** | **0** | Reads from loaded record in memory |
| **Create HR Profile (Super Admin Save)** | **1** (`hr_counters/main` txn read) | **2** (`hr_counters/main` + `hr_staff/{id}` inside `runTransaction`) | Updates 15m cache in place (**0** re-fetch reads) |
| **Edit HR Profile (Super Admin Save)** | **0** | **1** (`hr_staff/{id}` `updateDoc`) | Updates 15m cache in place (**0** re-fetch reads) |
| **Manual Refresh Button** | **1 query** (`<= 100` docs) | **0** | Explicit click only |

---

# HR Management (Part 2: HR Reviews with Automatic 40-Day Expiry)

Added immutable performance reviews under `hr_staff/{hrDocId}/reviews/{reviewId}` with a compact `reviewIndex` array (max 40 entries, 80-char snippets) stored on `hr_staff` and updated atomically inside the create-review transaction. Reviews auto-expire after **40 days** via immediate client-side `expiresAtMs > nowMs` filtering plus Firestore TTL (`docs/HR_REVIEW_TTL.md`), with zero client delete jobs/timers and zero self-access for the reviewed HR's `linkedUserUid`.

## 17. HR Reviews Read & Write Cost Breakdown

| Action | Firestore Reads | Firestore Writes | Notes |
|---|---|---|---|
| **HR Dashboard `"Total Reviews"`, `"Recent Reviews"` (Latest 10) & Card Star Averages** | **0 extra reads** | **0** | Computed strictly from active `hr_staff.reviewIndex` entries (`expiresAtMs > nowMs`) already in the 15m HR list |
| **Open HR Profile Modal (Overview tab)** | **0** | **0** | Reviews tab is NOT loaded on modal open |
| **Open `"Reviews"` Tab (cold)** | **1 query** (`<= 20` docs, `limit(20)`) | **0** | Ordered `createdAt desc`, cached **2 minutes** per HR, immediately filtered for `expiresAtMs > nowMs` |
| **Re-open `"Reviews"` Tab (< 2m)** | **0** | **0** | Served from per-HR 2-minute RAM cache |
| **Click `"Load more reviews"`** | **1 query** (`<= 20` docs, `startAfter`) | **0** | Cursor pagination on `createdAt desc` |
| **Submit New Review (`addHrStaffReview`)** | **1** (`hr_staff/{id}` inside `runTransaction`) | **2** (`reviews/{id}` set + `hr_staff/{id}` `reviewIndex`-only update) | Invalidates 2m review cache & patches 15m HR list cache in place (**0** list re-fetch reads) |
| **Edit or Delete Review (Any Role)** | **0** (Blocked) | **0** (Blocked) | `firestore.rules` sets `allow update, delete: if false;` on `reviews/{reviewId}`; no UI actions exist |
| **Automatic 40-Day Deletion** | **0** app reads | **0** app writes/deletes | Handled server-side by Firestore TTL policy (`reviews` collection group, `expiresAt` field) |

---

# Company Settings Sidebar Navigation & Routes (Section 18)

Moved the 9 **Company Settings** modules out of the inner `"Settings Nav"` (`Configuration Modules`) panel and mobile chip bar into a Finance-style collapsible **`Company Settings`** group in the main sidebar (**Super Admin only**). Each module uses its own icon + label (no numbers) and direct route (`/settings/<slug>`), with bare `/settings` redirecting to `/settings/parent`. `CompanySettingsView` stays mounted across module switches so all 9 modules share one unified draft, sticky Save bar, unsaved count, and sidebar navigation warning.

| Sidebar Sub-Item | Route | Firestore Reads | Network / API Calls | Notes |
|---|---|---|---|---|
| **Parent Company (HQ)** | `/settings/parent` | **0 extra reads** | **0** | Uses `companySettings` & `subBrands` props already in memory; `invoiceCounters` is NOT fetched on mount |
| **Selling Sub-Brands** | `/settings/brands` | **0 extra reads** | **0** | Delete runs `4 × limit(1)` check only when Delete is clicked |
| **Invoice & Payment** | `/settings/invoice` | **1 `getDoc`** (`settings/invoiceCounters`, cold) / **0** (warm) | **0** | Lazy-loaded once per session via `countersLoadedRef` |
| **Inventory Thresholds** | `/settings/inventory` | **0 extra reads** | **0** | Uses in-memory `settings/company` |
| **Public Tracking Portal** | `/settings/tracking` | **0 extra reads** | **0** | Uses in-memory `settings/company`; shortcut from `CustomerTrackingLinksView` opens `/settings/tracking` |
| **Live Invoice Preview** | `/settings/preview` | **1 `getDoc`** (`settings/invoiceCounters`, cold) / **0** (warm) | **0** | Shares session-cached `countersLoadedRef` with Invoice & Payment |
| **Data Backup & Export** | `/settings/backup` | **0 on open** | **0** | Export & Maintenance Epoch actions are confirmation-gated manual clicks |
| **General & Regional** | `/settings/regional` | **0 extra reads** | **0** | Saves `weekStartDay`, `digitLanguage`, `dateFormat`, and `currencySymbol` inside existing `settings/company` |
| **System & Integrations** | `/settings/system` | **0 on open** | **0 on open** | App Version (`/version.json`), SMTP Status (`/api/email/status`), ImageKit Status (`/api/imagekit-auth?mode=status`), Test Upload, Legacy Image Audit, Base64 Scanner, and Field Health Scanner run ONLY on explicit button click (zero secrets exposed) |

**Switching between Company Settings modules** triggers **0 extra Firestore reads** (except the single session-cached `settings/invoiceCounters` read on the first visit to `invoice` or `preview`).



