# Sky Automation Tech — Multi-Brand Inventory & ERP

> **CRITICAL: Firestore Cost Guardrails & Architecture Rules**
> Every code change must adhere to the permanent cost rules in [`docs/FIRESTORE_RULES.md`](docs/FIRESTORE_RULES.md):
> - **Bounded Queries Only**: Every `getDocs` or `onSnapshot` query must have `.limit()` and a date range or brand filter.
> - **No Unbounded Listeners**: Realtime listeners are restricted to live Order Desk and notification counters. All other views use one-shot fetch + cache + manual **Refresh**.
> - **No Write-in-Snapshot Loops & No Auto-Write on View Open**: Background jobs must check marker docs first.
> - **Summary-First Dashboards & N+1 Prevention**: Totals come from summary docs or aggregations; no per-row `getDoc` in loops.

Web and mobile (Capacitor + PWA) inventory, order, invoice, pre-order, warranty, and consolidated multi-brand accounting platform for **Sky Automation Tech (SAT)** and its selling sub-brands (**GadgetZu**, **RTX Gadget**, and dynamically added sub-brands).

## Architecture Overview

- **Frontend**: React 19 + TypeScript + Vite 6 + Tailwind CSS v4 (`src/`)
- **Database & Auth**: Firebase Authentication + Cloud Firestore (`src/firebase/`)
  - `src/firebase/config.ts`: Firebase App, Auth persistence, persistent IndexedDB multi-tab cache, and lazy-loaded Storage.
  - `src/firebase/sessionProfile.ts`: Lightweight auth/session/profile and company-settings operations.
  - `src/firebase/db.ts`: Catalog, inventory, stock logs, orders, invoices, customers, suppliers, and accounting ledgers.
  - `src/firebase/preOrderDb.ts` & `src/firebase/preOrderBootstrap.ts`: Pre-order lifecycle, payments, supplier settlements, and role permission matrix.
  - `src/firebase/publicTrackingClient.ts`: Minimal zero-auth single-document client for `/track/:token`.
- **Media Hosting**: `src/utils/mediaUpload.ts` & `src/utils/imgUrl.ts` (ImageKit direct uploads for all new images via `/api/imagekit-auth` with client-side WebP compression; existing Cloudinary and Firebase Storage URLs kept intact for display; PDF documents remain in Firebase Storage).
- **Server**: `server.ts` (Express + Vite middlewares in development; serves static `dist/` in production).

## Environment Setup

Copy `.env.example` to `.env` if needed and keep Firebase applet configuration in `firebase-applet-config.json`. Never commit secrets or private API keys to client code.

## Scripts

```bash
npm run dev      # Start Express + Vite dev server on port 3000
npm run lint     # Run TypeScript typecheck (tsc --noEmit)
npm run build    # Build client bundle (dist/) and server bundle (dist/server.cjs)
npm start        # Run production Node server from dist/server.cjs
```

## Firebase Rules & Indexes Deployment

Deploy Firestore security rules, composite indexes, and Storage rules via Firebase CLI:

```bash
firebase deploy --only firestore:rules,firestore:indexes,storage
```

## Vercel Deployment

`vercel.json` serves the built static Vite bundle (`dist/`) with SPA fallback rewrites to `index.html` and serverless API routes under `/api/*`. Ensure `npm run build` outputs `dist/` cleanly with zero TypeScript errors before deploying.

### Vercel Environment Variables (ImageKit Uploads)

Configure these 3 environment variables in your Vercel project settings (and in your local server environment for development):

- `IMAGEKIT_PRIVATE_KEY` — Server-only ImageKit private API key used by `api/imagekit-auth.ts` to sign short-lived upload tokens. Never commit this key or expose it with a `VITE_` prefix.
- `IMAGEKIT_PUBLIC_KEY` — ImageKit public key returned alongside signed upload parameters.
- `IMAGEKIT_URL_ENDPOINT` — ImageKit delivery endpoint URL (e.g. `https://ik.imagekit.io/<your_id>`).

Existing Cloudinary settings and image URLs are retained for displaying older images without migration.
