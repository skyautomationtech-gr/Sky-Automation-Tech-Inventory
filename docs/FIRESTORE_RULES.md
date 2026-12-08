# Firestore Permanent Cost Guardrails & Architecture Rules

Every developer and future change to Sky Automation Tech must strictly adhere to the following rules to keep Firestore reads, writes, and deletes low permanently as the platform scales.

## Core Rules

1. **Bounded Queries**: Every `getDocs` or `onSnapshot` query must include `.limit()` and either a date range or brand filter. Never execute unbounded collection scans.
2. **Selective Realtime Listeners**: Realtime `onSnapshot` listeners are permitted **only** where live collaboration or immediate notification is essential (e.g., Order Desk new orders, notification counter). All other views must use one-shot fetch (`getDocs`), local in-memory/IndexedDB cache, and a manual **Refresh** button.
3. **Shared Providers & Clean Cleanup**: Use one shared provider or hook per collection. Always return and execute the unsubscribe function on unmount.
4. **Stable Dependencies**: `useEffect` and custom hook dependencies must be primitive values or memoized using `useMemo`/`useCallback`. Never pass inline object, array, or function literals into dependency arrays that trigger Firestore calls.
5. **No Write-in-Snapshot Loops**: Never write to Firestore inside an `onSnapshot` callback for the same data being observed (no `write -> snapshot -> write` loops).
6. **No Auto-Write on View Open**: Never write documents automatically when a view or dashboard opens. Background jobs and summary checks must test a small marker doc first.
7. **Summary-First Dashboards & Reports**: Totals and aggregations for dashboards and reports must come from pre-computed daily/monthly summary documents or aggregation queries (`getCountFromServer`, `getAggregateFromServer`), never by reading raw document lists.
8. **Cursor Pagination & Virtualization**: Lists must use cursor pagination (`limit` + `startAfter`, 20–50 items per page) and virtualization above 200 rows.
9. **No N+1 Queries in Loops**: Never call `getDoc` inside `map`, `forEach`, or `for` loops. Batch related reads or denormalize reference data into parent summary documents.
10. **Multi-Tier Caching**: Use in-memory TTL caches (60–120s) plus Firestore persistent local cache. Use `getDocsFromCache` first where absolute real-time freshness is not critical.
11. **Throttled Heartbeats**: Presence and heartbeat writes must use one small shared document, limited to at most **1 write every 5 minutes** while truly active, and **0 writes** when the browser tab is hidden.
12. **External Media Storage**: Photos, PDFs, and binary attachments must be uploaded to Cloudinary, never to Firestore documents or Firebase Storage as base64 strings.
13. **Cost Estimate Documentation**: Every new feature specification must explicitly document its expected reads and writes per use.

## Module Read/Write Budgets

- **Finance (`fin_*`) Foundation (Super Admin only, zero `onSnapshot` listeners)**:
  - **Accounts screen open**: 1 read (`fin_settings/config`) + ~6 reads (`fin_accounts`, `limit(100)`) = **~7 reads** cold (0 reads on 60s cache hit), **0 writes**.
  - **Transactions screen open**: 0–1 read (`fin_settings/config`) + `limit(31)` from `fin_ledger` + 0–1 read (`fin_accounts` cached) + bounded reversal lookup (`limit(100)`) = **~2–35 reads** cold (bounded strictly by page size 30), **0 writes**.
  - **Opening Balances preview**: 1 read (`fin_settings/config`) + reuses catalog `products` in memory (0 extra reads) + bounded Pre-Order payment lookup (`collectionGroup('payments')`, `limit(25)`) = **~2–26 reads**, **0 writes until explicit Confirm**.
  - **Confirm Opening Balances**: Single atomic `writeBatch` (~25 document writes total), locked permanently afterward (`openingConfirmed: true`).
  - **Transfer / Reversal**: 1 atomic `runTransaction` reading 2 accounts + 1–2 ledger docs and writing 1 ledger doc + 1 audit doc + updating affected account balances (~3–4 reads, 3–4 writes).
  - **Income & Expense screen open**: 0–1 read (`fin_settings/config`), 0–1 read (`fin_accounts` cached), `fin_categories` (`limit(100)`, cached 60s, 0 writes if uncustomized), `limit(31)` from `fin_ledger`, plus server-side `getAggregateFromServer` (`sum('amount')`, `count()`) summary queries (cached 60s by filter) = **~33–45 reads** cold, **0 writes on screen open**.
  - **Add Single / Batch ("Add Multiple") / Sweep to Bank / Receivable Adjustment or Receipt**: Single atomic `runTransaction` or `writeBatch`, 1 ledger write per row (Sweep with optional MFS charge posts 1 transfer + 1 fee expense atomically), 1 account update per touched account, and **exactly 1 `fin_audit` entry**.
  - **Receipt Photos**: Uploaded in background to Cloudinary via `uploadImage` (`folderPath: 'finance/receipts'`), never blocking ledger save, and attached to `fin_receipts/{entryId}` if upload finishes after save (**0 reads on list open**; lazy 1 `getDoc` on View Receipt click).
  - **Sales Auto-Posting (Orders & Pre-Orders inside existing `runTransaction`)**: Reads `fin_settings/config` + `fin_couriers/{id}` + deterministic `fin_ledger/{id}` + affected `fin_accounts/{id}` (~3–5 transactional `get` reads, 0 extra reads when `autoPosting` switches are OFF), writes 1–2 `fin_ledger` docs + 1 `fin_audit` doc + targeted `fin_accounts.currentBalance` update. **0 writes to legacy `accountingPostings`** by default (`legacyAccountingPostingsEnabled: false`).
  - **Sales & Collection Screen (`fin_sales`)**: Primary Ledger Analytics view runs one-shot bounded queries (`fin_ledger` with optional `sellingBrand` & date range `limit(500)` + `orders orderBy('createdAt','desc') limit(250)` + cached `fin_accounts`/`fin_settings`/`reversedIds`). **0 `onSnapshot` listeners**, **0 writes on screen open**, paginated **30/page**. The optional `2026-12-01 Backfill Queue` tab is lazy-loaded only on switch (`orders/invoices/preOrders/payments` bounded `limit(250)` each) and writes **0 docs** until explicit Super Admin confirmation (`applyBackfillEntries`).
  - **Courier Settlement Screen (`fin_courier`)**: One-shot bounded load (`orders orderBy('createdAt','desc') limit(250)` + `fin_ledger where('type','==','courier_settlement') limit(200)` + `fin_ledger limit(300)` + cached `fin_settings`/`fin_accounts`/`fin_couriers` = **~3–400 docs** cold depending on active rows, **0 `onSnapshot` listeners**, **0 writes on open**, paginated **30/page**). Single/Batch Settle (up to 20 orders) writes atomically via `runTransaction` with 1 `fin_audit` doc and deterministic `ord_{id}_settle` idempotency guard; receipt photos upload asynchronously to Cloudinary.
  - **Customer Due Screen (`fin_customer_due`)**: One-shot bounded load (`orders where('amountDue','>',0) limit(250)` + `preOrders where('advancePaid','>',0) limit(200)` + `fin_ledger limit(500)` for COA `2100` reconciliation + cached settings/couriers = **0 `onSnapshot` listeners**, **0 writes on open**, paginated **30/page**). Due collection calls `recordOrderPayment` atomically with `payments_txn_locks` duplicate guard.
