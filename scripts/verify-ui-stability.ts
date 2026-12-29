import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  lockBodyScroll,
  unlockBodyScroll,
  getBodyScrollLockCount,
  resetBodyScrollLockForTests,
  registerModalEscape,
  getModalEscapeStackSize,
  dispatchTopModalEscape,
  resetModalEscapeStackForTests,
} from '../src/hooks/useBodyScrollLock';
import { ErrorBoundary } from '../src/components/ErrorBoundary';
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

function installFakeDom(initialOverflow = '') {
  const listeners = new Map<string, Set<(e: any) => void>>();
  const fakeBody = { style: { overflow: initialOverflow } };
  const fakeDocument = { body: fakeBody };
  const fakeWindow = {
    addEventListener(type: string, fn: (e: any) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: (e: any) => void) {
      listeners.get(type)?.delete(fn);
    },
  };
  (globalThis as any).document = fakeDocument;
  (globalThis as any).window = fakeWindow;
  return { fakeBody, listeners };
}

function teardownFakeDom() {
  resetBodyScrollLockForTests();
  resetModalEscapeStackForTests();
  delete (globalThis as any).document;
  delete (globalThis as any).window;
}

test('ref-counted body scroll lock handles stacked modals and restores original overflow', () => {
  const { fakeBody } = installFakeDom('auto');
  try {
    assert.equal(getBodyScrollLockCount(), 0);
    assert.equal(fakeBody.style.overflow, 'auto');

    lockBodyScroll();
    assert.equal(getBodyScrollLockCount(), 1);
    assert.equal(fakeBody.style.overflow, 'hidden');

    // Second stacked modal opens
    lockBodyScroll();
    assert.equal(getBodyScrollLockCount(), 2);
    assert.equal(fakeBody.style.overflow, 'hidden');

    // First modal closes — body MUST stay locked
    unlockBodyScroll();
    assert.equal(getBodyScrollLockCount(), 1);
    assert.equal(fakeBody.style.overflow, 'hidden');

    // Second modal closes — restores original 'auto'
    unlockBodyScroll();
    assert.equal(getBodyScrollLockCount(), 0);
    assert.equal(fakeBody.style.overflow, 'auto');

    // Extra unlock never goes negative
    unlockBodyScroll();
    assert.equal(getBodyScrollLockCount(), 0);
    assert.equal(fakeBody.style.overflow, 'auto');
  } finally {
    teardownFakeDom();
  }
});

test('LIFO modal Escape stack closes only topmost modal and respects busy lock', () => {
  installFakeDom('');
  try {
    const events: string[] = [];
    let busy = true;

    const unregLower = registerModalEscape(() => events.push('lower'));
    const unregUpper = registerModalEscape(
      () => events.push('upper'),
      () => !busy
    );
    assert.equal(getModalEscapeStackSize(), 2);

    // Upper modal is busy saving: Escape must NOT fall through to lower modal
    assert.equal(dispatchTopModalEscape(), false);
    assert.deepEqual(events, []);

    // Upper modal finishes saving: first Escape closes only upper
    busy = false;
    assert.equal(dispatchTopModalEscape(), true);
    assert.deepEqual(events, ['upper']);
    unregUpper();
    assert.equal(getModalEscapeStackSize(), 1);

    // Next Escape closes lower
    assert.equal(dispatchTopModalEscape(), true);
    assert.deepEqual(events, ['upper', 'lower']);
    unregLower();
    assert.equal(getModalEscapeStackSize(), 0);

    // Empty stack returns false
    assert.equal(dispatchTopModalEscape(), false);
  } finally {
    teardownFakeDom();
  }
});

test('removing a middle modal from Escape stack keeps remaining order intact', () => {
  installFakeDom('');
  try {
    const events: string[] = [];
    const u1 = registerModalEscape(() => events.push('m1'));
    const u2 = registerModalEscape(() => events.push('m2'));
    const u3 = registerModalEscape(() => events.push('m3'));

    u2();
    assert.equal(getModalEscapeStackSize(), 2);

    assert.equal(dispatchTopModalEscape(), true);
    u3();
    assert.equal(dispatchTopModalEscape(), true);
    u1();
    assert.deepEqual(events, ['m3', 'm1']);
  } finally {
    teardownFakeDom();
  }
});

test('ErrorBoundary captures thrown errors and renders dismissible overlayFallback UI', () => {
  const err = new Error('Simulated modal render crash');
  const nextState = ErrorBoundary.getDerivedStateFromError(err);
  assert.equal(nextState.hasError, true);
  assert.equal(nextState.error, err);

  const instance = new (ErrorBoundary as any)({
    children: React.createElement('div', null, 'OK'),
    fallbackTitle: 'দুঃখিত, এই অংশটি দেখানো যায়নি',
    overlayFallback: true,
    onReset: () => {},
    onClose: () => {},
  });
  instance.state = nextState;

  const html = renderToStaticMarkup(instance.render());
  assert.ok(html.includes('role="dialog"'), 'Fallback should render accessible dialog');
  assert.ok(html.includes('দুঃখিত, এই অংশটি দেখানো যায়নি'), 'Fallback title missing');
  assert.ok(html.includes('Simulated modal render crash'), 'Error message missing');
  assert.ok(html.includes('বন্ধ করুন'), 'Close button missing');
  assert.ok(html.includes('আবার চেষ্টা করুন'), 'Retry button missing');
});

test('ErrorBoundary compact mode renders Close button when onClose is provided', () => {
  const instance = new (ErrorBoundary as any)({
    children: React.createElement('div', null, 'OK'),
    compact: true,
    fallbackTitle: 'Compact crash',
    onReset: () => {},
    onClose: () => {},
  });
  instance.state = { hasError: true, error: new Error('Boom') };
  const html = renderToStaticMarkup(instance.render());
  assert.ok(html.includes('Compact crash'));
  assert.ok(html.includes('Boom'));
  assert.ok(html.includes('বন্ধ করুন'));
  assert.ok(html.includes('Retry'));
});

test('broken product references and null/empty variants render safely with unknown fallback', () => {
  const nullView = resolveSafeProductDisplay(null, null, null);
  assert.equal(nullView.name, UNKNOWN_PRODUCT_FIELD);
  assert.equal(nullView.sku, UNKNOWN_PRODUCT_FIELD);
  assert.deepEqual(nullView.variants, []);

  const brokenRefView = resolveSafeProductDisplay(
    {
      id: 'prod-1',
      name: '',
      category: 'GhostCat',
      brand: 'GhostBrand',
      variants: [null as any, { id: 'v1', color: '', model: '', stock: undefined as any }],
    },
    [{ id: 'c1', name: 'Chargers' }],
    [{ id: 'b1', name: 'Baseus' }]
  );
  assert.equal(brokenRefView.name, UNKNOWN_PRODUCT_FIELD);
  assert.equal(brokenRefView.categoryBroken, true);
  assert.equal(brokenRefView.brandBroken, true);
  assert.equal(brokenRefView.variants.length, 1);
  assert.equal(brokenRefView.variants[0].displayLabel, UNKNOWN_PRODUCT_FIELD);
  assert.equal(brokenRefView.variants[0].stock, 0);
});

test('static stability assertions across hardened modals and async guards', () => {
  const root = process.cwd();
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

  const safePortal = read('src/components/SafeModalPortal.tsx');
  assert.ok(safePortal.includes('createPortal(content, document.body)'));
  assert.ok(safePortal.includes('useBodyScrollLock(isOpen)'));
  assert.ok(safePortal.includes('registerModalEscape('));
  assert.ok(safePortal.includes('overlayFallback'));
  assert.ok(safePortal.includes('previousFocusedRef'), 'SafeModalPortal must restore focus on close');
  assert.ok(safePortal.includes("display: 'contents'"), 'SafeModalPortal must wrap focus trap container cleanly');

  const scrollHook = read('src/hooks/useBodyScrollLock.ts');
  assert.ok(scrollHook.includes("e.key === 'Tab'"), 'useBodyScrollLock must trap Tab focus inside active modal');
  assert.ok(scrollHook.includes('getContainer'), 'useBodyScrollLock must support focus trap container callback');

  const appTsx = read('src/App.tsx');
  assert.ok(appTsx.includes('getModalEscapeStackSize() === 0'), 'App.tsx must not broadcast close-all-modals while a stacked modal is open');
  assert.ok(appTsx.includes('<SafeModalPortal'), 'App.tsx settings navigation guard must use SafeModalPortal');

  const modal = read('src/design-system/Modal.tsx');
  assert.equal((modal.match(/<SafeModalPortal/g) || []).length, 2, 'Both Modal and Drawer must use SafeModalPortal');
  assert.ok(!modal.includes('document.body.style.overflow'), 'Modal/Drawer must not mutate body.style.overflow directly');
  assert.equal((modal.match(/<ErrorBoundary/g) || []).length, 2, 'Both Modal and Drawer must wrap body in ErrorBoundary');

  for (const rel of [
    'src/components/Finance/FinResponsiveSheet.tsx',
    'src/components/RebuildStaffCatalogModal.tsx',
    'src/components/ResellerSyncModal.tsx',
    'src/components/HR/HrProfileDetailModal.tsx',
    'src/components/HR/HrStaffFormModal.tsx',
    'src/components/FeatureRequestsInbox.tsx',
    'src/components/GlobalSearchPalette.tsx',
    'src/components/WelcomeTour.tsx',
    'src/components/PWAInstallButton.tsx',
    'src/components/DuePayments.tsx',
    'src/components/SupplierManagement.tsx',
    'src/components/InvoiceManagement.tsx',
    'src/components/CustomerManagement.tsx',
    'src/components/DashboardView.tsx',
    'src/components/CatalogItemSelection.tsx',
    'src/components/UserManagement.tsx',
    'src/components/CompanySettingsView.tsx',
    'src/components/PreOrders/PublicTrackingPortal.tsx',
  ]) {
    const content = read(rel);
    assert.ok(content.includes('<SafeModalPortal'), `${rel} must use SafeModalPortal`);
    assert.ok(!content.includes('document.body.style.overflow'), `${rel} must not mutate body overflow directly`);
  }

  const orderMgmt = read('src/components/OrderManagement.tsx');
  assert.ok((orderMgmt.match(/<SafeModalPortal/g) || []).length >= 8, 'All 8 OrderManagement modals must use SafeModalPortal');

  const pm = read('src/components/ProductManagement.tsx');
  assert.ok((pm.match(/<SafeModalPortal/g) || []).length >= 6, 'All 6 ProductManagement modals must use SafeModalPortal');

  const pfm = read('src/components/ProductFormModal.tsx');
  assert.ok(pfm.includes('lockBodyScroll()') && pfm.includes('unlockBodyScroll()'), 'ProductFormModal must use ref-counted scroll lock');
  assert.ok(pfm.includes('overlayFallback'), 'ProductFormModal must have ErrorBoundary overlayFallback');

  const ppr = read('src/components/PendingProductReviewModal.tsx');
  assert.ok(ppr.includes('useBodyScrollLock('), 'PendingProductReviewModal must use ref-counted scroll lock');
  assert.ok(ppr.includes('<ErrorBoundary'), 'PendingProductReviewModal must wrap body in ErrorBoundary');

  const reseller = read('src/components/ResellerSyncModal.tsx');
  assert.ok(reseller.includes('if (isSyncing) return;'), 'ResellerSyncModal missing double-click guard');
  assert.ok(reseller.includes('} finally {\n      setIsSyncing(false);'), 'ResellerSyncModal missing finally reset');

  const hrForm = read('src/components/HR/HrStaffFormModal.tsx');
  assert.ok(hrForm.includes('if (uploadingPhoto || saving) return;'), 'HrStaffFormModal missing double-click guard');
  assert.ok(hrForm.includes('} finally {\n      setSaving(false);'), 'HrStaffFormModal missing finally reset');

  const stockHistory = read('src/components/ProductStockHistoryTab.tsx');
  assert.equal((stockHistory.match(/\} finally \{/g) || []).length, 2, 'ProductStockHistoryTab must have finally in both loaders');
});

console.log(`ALL PASSED (${passed} checks)`);
