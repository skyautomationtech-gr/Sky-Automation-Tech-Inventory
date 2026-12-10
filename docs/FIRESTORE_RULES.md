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

- **Finance (`fin_*`) Quota-Hardened Architecture (Super Admin UI, zero `onSnapshot` listeners, 2-min TTL cache, 500 reads/min circuit breaker)**:
  - **Live Quota Meter & Circuit Breaker**: Any `?meter=1` or Finance session tracks real-time reads/min and aborts further reads via `FirestoreQuotaCapError` if a Finance view exceeds **500 reads/minute**.
  - **Pre-Aggregated `fin_summary` Docs**: Every ledger transaction (manual, sweep, settlement, order sale/payment, pre-order advance/conversion/supplier payment) atomically reads & updates `fin_summary/global` and `fin_summary/daily_{YYYY-MM-DD}`.
  - **Accounts screen open**: 1 read (`fin_settings/config`) + ~7 reads (`fin_accounts`, `limit(100)`) + 1 read (`fin_summary/global`) = **~9 reads** cold (**0 reads** within 2-min TTL cache), **0 writes**. Manual Balance Integrity Check and Summary Rebuild are **OFF by default** (`financeIntegrityCheck`, `financeSummaryRebuild`), require an explicit date range + confirmation prompt (`<= 500` `fin_ledger` docs max), and never run on open.
  - **Transactions screen open**: Defaults to **Current Month** (`month`), NOT `'all'`. Reads `fin_settings/config` (cached) + `fin_accounts` (cached) + `fin_ledger` (`limit(31)` cursor page) + bounded reversal check (`limit(50)`, cached 2m) + `fin_summary` (`1` global or `<= 31` daily docs cached) = **~32–65 reads** cold (**0 reads** on cache hit), **0 writes**. Filter changes re-use 2-min cache and fetch at most 1 page (30 rows).
  - **Opening Balances preview**: Reads `fin_settings/config` (1 read) first. When `openingConfirmed === true`, skips Pre-Order payment and product scans (**~1–8 reads** total, **0 writes**). When unconfirmed, bounded `collectionGroup('payments')` (`limit(25)`). Confirming runs 1 atomic `writeBatch` including initial `fin_summary` docs.
  - **Income & Expense screen open**: Defaults to **Current Month**, reads cached settings/accounts/categories + `fin_ledger` (`limit(31)` cursor page) + cached `fin_summary` daily/global docs (eliminating multi-query `getAggregateFromServer` fan-out) = **~32–65 reads** cold (**0 reads** on cache hit), **0 writes**.
  - **Add Single / Batch / Sweep / Receivable Adjustment or Receipt**: Atomic `runTransaction` or `writeBatch` updating `fin_ledger`, touched `fin_accounts`, `fin_summary/global`, touched `fin_summary/daily_*`, and **1 `fin_audit`** doc. Receipt photos upload asynchronously to Cloudinary (`fin_receipts/{entryId}` is lazy `1 getDoc` only when opening a receipt).
  - **Sales Auto-Posting (Orders & Pre-Orders inside existing `runTransaction`)**: Reads `fin_settings/config` + `fin_couriers/{id}` + deterministic `fin_ledger/{id}` + affected `fin_accounts/{id}` + `fin_summary/global` + `fin_summary/daily_{date}` (~5–7 transactional `get` reads, 0 extra reads when `autoPosting` is OFF), writes atomically. **0 writes to legacy `accountingPostings`** by default.
  - **Sales & Collection Screen (`fin_sales`)**: Defaults to **This Week** (Sat–Fri). KPIs and the daily bar chart come from `fin_summary/daily_*` (**1–7 docs** cached 2m). Order rows paginate at **30 rows/page** with cursor `"Load more"`, fetching ONLY missing visible `orders` docs via a 2-min ID cache (**~15–45 reads** cold, **0 writes**). The Backfill Queue tab does **NOT** auto-scan on tab click; it requires `financeBackfillScan` enabled (default OFF), a date range + per-collection cap (`default 50`, max `150`), and explicit user confirmation.
  - **Courier Settlement Screen (`fin_courier`)**: Defaults to **Delivered awaiting settlement** (`delivered_unsettled`), paginated at **30 orders/page** via single-field cursor query (no composite index needed) + 1 `fin_summary/global` read (**~31 reads** cold, **0 reads** on 2m cache hit, **0 writes**). Viewing/Reversing a settlement fetches that 1 ledger doc by ID lazily (`1 getDoc`).
  - **Customer Due Screen (`fin_customer_due`)**: Cursor-paginated **30 due orders + 30 active pre-orders** + 1 `fin_summary/global` read for COA `2100` reconciliation (eliminating the `500`-doc `fin_ledger` scan = **~30–62 reads** cold, **0 writes**).

