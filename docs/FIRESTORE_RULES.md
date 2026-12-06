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
