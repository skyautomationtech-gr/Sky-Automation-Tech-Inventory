/**
 * Mocked Verification Suite for Lazy Chunk & Stale Module Export Recovery
 *
 * Verifies:
 *  1. Duplicate shadowed `src/utils/lazyWithRetry.tsx` is deleted.
 *  2. `extractModuleComponent` handles default, named, memo, forwardRef, and double-wrapped default exports,
 *     and cleanly rejects `{ default: undefined }`, empty objects, and primitives.
 *  3. `isChunkOrStaleExportError` catches stale export, 404 HTML MIME mismatch, and dynamic import errors.
 *  4. `vite.config.ts` prevents SW from serving index.html for /assets/, uses NetworkFirst + statuses: [200],
 *     and disables devOptions SW registration.
 *  5. `ErrorBoundary.tsx` triggers cache-clearing reload on stale chunk errors instead of looping.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import {
  extractModuleComponent,
  isChunkOrStaleExportError,
  isValidReactComponent,
} from '../src/utils/lazyWithRetry';

const root = process.cwd();
const read = (relPath: string) => fs.readFileSync(path.join(root, relPath), 'utf8');

// 1. No shadowed duplicate .tsx
assert.equal(
  fs.existsSync(path.join(root, 'src/utils/lazyWithRetry.tsx')),
  false,
  'Duplicate src/utils/lazyWithRetry.tsx must be deleted so .ts is the single source of truth'
);

// 2. Valid React component detection & extraction
const DummyFn: React.FC = () => null;
const DummyMemo = React.memo(DummyFn);
const DummyForward = React.forwardRef<HTMLDivElement>((_p, ref) =>
  React.createElement('div', { ref })
);

assert.equal(isValidReactComponent(DummyFn), true);
assert.equal(isValidReactComponent(DummyMemo), true);
assert.equal(isValidReactComponent(DummyForward), true);
assert.equal(isValidReactComponent(undefined), false);
assert.equal(isValidReactComponent(null), false);
assert.equal(isValidReactComponent({}), false);
assert.equal(isValidReactComponent('string'), false);

assert.equal(extractModuleComponent({ default: DummyFn }), DummyFn);
assert.equal(extractModuleComponent({ default: DummyMemo }), DummyMemo);
assert.equal(extractModuleComponent({ default: DummyForward }), DummyForward);
assert.equal(extractModuleComponent({ default: { default: DummyFn } }), DummyFn, 'must unwrap double-wrapped default');
assert.equal(extractModuleComponent({ TopBar: DummyFn }, 'TopBar'), DummyFn, 'must resolve named export');
assert.equal(extractModuleComponent({ default: DummyFn }, 'MissingName'), DummyFn, 'must fall back to valid default');
assert.equal(extractModuleComponent({ default: undefined }), null, 'must reject { default: undefined }');
assert.equal(extractModuleComponent({ foo: 'bar' }), null, 'must reject plain namespace object without component');
assert.equal(extractModuleComponent(null), null);

// 3. Stale chunk error detection
assert.equal(
  isChunkOrStaleExportError(
    new Error('Stale or invalid module export for "HR Management" (expected default component, received undefined).')
  ),
  true
);
assert.equal(
  isChunkOrStaleExportError(new Error('Failed to fetch dynamically imported module: https://example.com/assets/foo.js')),
  true
);
assert.equal(isChunkOrStaleExportError(new Error('MIME type text/html')), true);
assert.equal(isChunkOrStaleExportError(new Error('Permission denied')), false);

// 4. Vite PWA SW hardening checks
const viteConfig = read('vite.config.ts');
assert.ok(viteConfig.includes('/^\\/assets\\//'), 'navigateFallbackDenylist must exclude /assets/');
assert.ok(viteConfig.includes("handler: 'NetworkFirst'"), '/assets JS/CSS must use NetworkFirst');
assert.equal(viteConfig.includes('statuses: [0, 200]'), false, 'must NOT cache status 0 opaque asset responses');
assert.ok(viteConfig.includes('enabled: false'), 'devOptions.enabled must be false');

// 5. Built dist/sw.js checks (when built)
const distSw = path.join(root, 'dist', 'sw.js');
if (fs.existsSync(distSw)) {
  const swText = fs.readFileSync(distSw, 'utf8');
  assert.ok(swText.includes('NetworkFirst'), 'built dist/sw.js must use NetworkFirst for assets');
  assert.ok(swText.includes('/^\\/assets\\//'), 'built dist/sw.js must deny /assets/ from index.html fallback');
  assert.equal(swText.includes('statuses: [0, 200]'), false, 'built dist/sw.js must not cache status 0');
}

// 6. ErrorBoundary delegates stale chunk retries to cache-clearing reload
const eb = read('src/components/ErrorBoundary.tsx');
assert.ok(eb.includes('clearAssetCacheAndHardReload'), 'ErrorBoundary must clear asset caches on stale chunk errors');
assert.ok(eb.includes('isChunkOrStaleExportError'), 'ErrorBoundary must detect stale chunk errors');

console.log('ALL LAZY CHUNK & STALE EXPORT RECOVERY CHECKS PASSED');
