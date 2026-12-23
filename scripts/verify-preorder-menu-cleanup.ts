/**
 * Mocked Verification Suite for Pre-Order Removed Menu Cleanup:
 * ("Notifications & Reminders", "Reports & History", "Help & Guide")
 *
 * Strictly offline — NO production Firestore access.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function setupMockGlobals() {
  const store = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };
  (globalThis as any).localStorage = mockLocalStorage;
  (globalThis as any).sessionStorage = mockLocalStorage;
  if (typeof (globalThis as any).window === 'undefined') {
    (globalThis as any).window = {
      localStorage: mockLocalStorage,
      sessionStorage: mockLocalStorage,
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      location: { hostname: 'localhost', origin: 'http://localhost:3000', pathname: '/', search: '', hash: '' },
    };
  }
}

function collectFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, out);
    } else if (entry.isFile() && /\.(ts|tsx|js|jsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function verifyStaticAndRules() {
  const root = process.cwd();

  // 1. Deleted files must not exist
  const deletedRelPaths = [
    'src/components/PreOrders/RemindersCenterView.tsx',
    'src/components/PreOrders/PreOrderReportsView.tsx',
    'src/components/PreOrders/PreOrderHelpView.tsx',
    'src/preOrders/reports.ts',
    'src/preOrders/exports.ts',
  ];
  for (const rel of deletedRelPaths) {
    assert.equal(fs.existsSync(path.join(root, rel)), false, `Deleted file still exists: ${rel}`);
  }

  // 2. Zero runtime references in src/
  const forbiddenTokens = [
    'preOrderNotifications',
    'syncDailyTimeBasedReminders',
    'loadPreOrderReportsDataset',
    'evaluateTimeBasedReminderCandidates',
    'RemindersCenterView',
    'PreOrderReportsView',
    'PreOrderHelpView',
  ];
  const srcFiles = collectFiles(path.join(root, 'src'));
  for (const file of srcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    for (const token of forbiddenTokens) {
      assert.equal(
        content.includes(token),
        false,
        `Forbidden reference "${token}" found in ${path.relative(root, file)}`
      );
    }
  }

  // 3. Old links redirect to preorder_overview in App.tsx
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  assert.ok(
    appSrc.includes("'preorder_reminders'") &&
      appSrc.includes("'preorder_reports'") &&
      appSrc.includes("'preorder_help'") &&
      appSrc.includes('REMOVED_PREORDER_TABS'),
    'App.tsx must map removed Pre-Order tabs to preorder_overview'
  );

  // 4. firestore.rules blocks client writes on preOrderNotifications while allowing Super Admin reads
  const rulesSrc = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  const notifMatch = rulesSrc.match(/match \/preOrderNotifications\/\{notificationId\}\s*\{([\s\S]*?)\}/);
  assert.ok(notifMatch, 'firestore.rules must keep match /preOrderNotifications/{notificationId}');
  assert.ok(notifMatch[1].includes('allow read: if isSuperAdmin();'), 'preOrderNotifications read must be Super Admin only');
  assert.ok(notifMatch[1].includes('allow write: if false;'), 'preOrderNotifications client writes must be blocked');

  console.log('✓ Static checks & firestore.rules verification passed');
}

async function verifySidebarAndPermissions() {
  const { PRE_ORDER_NAV_ITEMS, PRE_ORDER_PERMISSION_META } = await import('../src/preOrders/constants');
  const { buildSidebarGroups } = await import('../src/navigation/sidebarConfig');

  const navIds = PRE_ORDER_NAV_ITEMS.map((i) => i.id);
  for (const removedId of ['preorder_reminders', 'preorder_reports', 'preorder_help']) {
    assert.equal(navIds.includes(removedId as any), false, `PRE_ORDER_NAV_ITEMS must exclude ${removedId}`);
  }
  assert.deepEqual(navIds, [
    'preorder_overview',
    'preorder_create',
    'preorder_list',
    'preorder_payments',
    'preorder_tracking',
    'preorder_links',
    'preorder_suppliers',
  ]);

  assert.equal(
    PRE_ORDER_PERMISSION_META.some((p) => (p.key as string) === 'preOrderReports'),
    false,
    'PRE_ORDER_PERMISSION_META must exclude preOrderReports'
  );

  for (const role of ['superadmin', 'admin', 'manager', 'staff'] as const) {
    const groups = buildSidebarGroups({
      user: {
        id: `u-${role}`,
        name: role,
        email: `${role}@example.com`,
        role,
        permissions: [
          'preOrderView',
          'preOrderCreate',
          'preOrderPayments',
          'preOrderTracking',
          'preOrderSuppliers',
        ] as any,
      } as any,
    });
    const poGroup = groups.find((g) => g.id === 'preorder');
    assert.ok(poGroup, `Pre-Order sidebar group expected for ${role}`);
    const ids = poGroup.items.map((it) => it.id);
    for (const removedId of ['preorder_reminders', 'preorder_reports', 'preorder_help']) {
      assert.equal(ids.includes(removedId), false, `Sidebar for ${role} must exclude ${removedId}`);
    }
  }

  console.log('✓ Sidebar groups & Pre-Order permission metadata verified across roles');
}

async function verifyMockedPreOrderFlows() {
  const { auth } = await import('../src/firebase/config');
  const { setMeteredFirestoreMockHandlers } = await import('../src/firebase/meteredFirestore');
  const {
    createPreOrder,
    collectPreOrderPayment,
    transitionPreOrderStatus,
  } = await import('../src/firebase/preOrderDb');

  const origUserDesc = Object.getOwnPropertyDescriptor(auth, 'currentUser');
  Object.defineProperty(auth, 'currentUser', {
    value: {
      uid: 'uid-sa',
      email: 'superadmin@example.com',
      displayName: 'Super Admin',
      stsTokenManager: { accessToken: 'mock-token' },
      getIdToken: async () => 'mock-token',
      getIdTokenResult: async () => ({ claims: { role: 'superadmin' } }),
      _stopProactiveRefresh: () => {},
      _startProactiveRefresh: () => {},
    },
    configurable: true,
  });

  const store = new Map<string, Record<string, any>>();
  store.set('fin_settings/config', {
    openingDate: '2026-12-01',
    defaultCashAccountId: 'cash',
    legacyAccountingPostingsEnabled: false,
    autoPosting: { advances: false, supplierPayments: false },
  });
  store.set('settings/preOrderCounter', { count: 10 });
  store.set('settings/customerCounter', { count: 20 });

  const writePaths: string[] = [];
  const listByCollection = (col: string) => {
    const out: Array<{ id: string; ref: { id: string; path: string }; data: () => Record<string, any> }> = [];
    const prefix = `${col}/`;
    for (const [k, v] of store.entries()) {
      if (!k.startsWith(prefix)) continue;
      const rest = k.slice(prefix.length);
      if (rest.includes('/')) continue;
      out.push({
        id: rest,
        ref: { id: rest, path: k },
        data: () => ({ ...v }),
      });
    }
    return out;
  };

  setMeteredFirestoreMockHandlers({
    getDocFromCache: async () => {
      throw new Error('cache miss');
    },
    getDocsFromCache: async () => {
      throw new Error('cache miss');
    },
    getDoc: async (ref: any) => {
      const p = String(ref?.path || '');
      const val = store.get(p);
      return {
        exists: () => Boolean(val),
        id: p.split('/').pop(),
        ref: { id: p.split('/').pop(), path: p },
        metadata: { fromCache: false },
        data: () => (val ? { ...val } : null),
      };
    },
    getDocs: async (q: any) => {
      const col = (q?._query?.path?.segments || []).join('/') || 'unknown';
      const rows = listByCollection(col);
      return {
        empty: rows.length === 0,
        size: rows.length,
        metadata: { fromCache: false },
        docs: rows,
        forEach: (cb: any) => rows.forEach((d) => cb(d)),
      };
    },
    setDoc: async (ref: any, data: any, opts?: any) => {
      const p = String(ref?.path || '');
      writePaths.push(p);
      const prev = opts?.merge ? store.get(p) || {} : {};
      store.set(p, { ...prev, ...data });
    },
    updateDoc: async (ref: any, data: any) => {
      const p = String(ref?.path || '');
      writePaths.push(p);
      const prev = store.get(p) || {};
      store.set(p, { ...prev, ...data });
    },
    runTransaction: async (_db: any, fn: (txn: any) => Promise<any>) => {
      const staged: Array<() => void> = [];
      const txn = {
        get: async (ref: any) => {
          const p = String(ref?.path || '');
          const val = store.get(p);
          return {
            exists: () => Boolean(val),
            id: p.split('/').pop(),
            ref: { id: p.split('/').pop(), path: p },
            metadata: { fromCache: false },
            data: () => (val ? { ...val } : null),
          };
        },
        set: (ref: any, data: any, opts?: any) => {
          const p = String(ref?.path || '');
          writePaths.push(p);
          staged.push(() => {
            const prev = opts?.merge ? store.get(p) || {} : {};
            store.set(p, { ...prev, ...data });
          });
        },
        update: (ref: any, data: any) => {
          const p = String(ref?.path || '');
          writePaths.push(p);
          staged.push(() => {
            const prev = store.get(p) || {};
            store.set(p, { ...prev, ...data });
          });
        },
        delete: (ref: any) => {
          const p = String(ref?.path || '');
          writePaths.push(`DELETE:${p}`);
          staged.push(() => store.delete(p));
        },
      };
      const res = await fn(txn);
      staged.forEach((apply) => apply());
      return res;
    },
  });

  const actor = { id: 'uid-sa', name: 'Super Admin', role: 'superadmin' as const };

  // 1. createPreOrder
  writePaths.length = 0;
  const created = await createPreOrder(
    {
      subBrand: 'GZ',
      customerName: 'Test Customer',
      customerPhone: '01711223344',
      customerAddress: 'Dhaka',
      items: [
        {
          itemId: 'item-1',
          productName: 'Industrial Sensor',
          qty: 2,
          chinaUnitCost: 500,
          sellingUnitPrice: 1500,
        },
      ],
      deliveryCharge: 100,
      discount: 0,
      shippingCost: 200,
      orderDate: '2026-12-20',
      initialAdvance: {
        amount: 500,
        method: 'Cash',
        autoVerify: true,
        idempotencyKey: 'init-1',
      },
      idempotencyKey: 'create-1',
    } as any,
    actor
  );
  assert.ok(created.id, 'createPreOrder must return id');
  assert.equal(
    writePaths.some((p) => p.includes('preOrderNotifications')),
    false,
    'createPreOrder must make 0 writes to preOrderNotifications'
  );
  assert.ok(writePaths.some((p) => p.startsWith('preOrders/')), 'createPreOrder must write preOrders doc');
  assert.ok(writePaths.some((p) => p.startsWith('preOrderAudit/')), 'createPreOrder must write preOrderAudit');

  // 2. collectPreOrderPayment
  writePaths.length = 0;
  const collected = await collectPreOrderPayment(
    created.id,
    {
      type: 'installment',
      amount: 500,
      method: 'Cash',
      autoVerify: true,
      idempotencyKey: 'col-1',
    },
    actor
  );
  assert.equal(collected.payment.amount, 500);
  assert.equal(
    writePaths.some((p) => p.includes('preOrderNotifications')),
    false,
    'collectPreOrderPayment must make 0 writes to preOrderNotifications'
  );
  assert.ok(writePaths.some((p) => p.includes('/payments/')), 'collectPreOrderPayment must write payment doc');
  assert.ok(writePaths.some((p) => p.startsWith('preOrderAudit/')), 'collectPreOrderPayment must write preOrderAudit');

  // 3. transitionPreOrderStatus (Advance Received -> Ordered from China)
  writePaths.length = 0;
  const updated = await transitionPreOrderStatus(
    created.id,
    {
      toStatus: 'Ordered from China',
      note: 'Placed order with supplier',
    },
    actor
  );
  assert.equal(updated.status, 'Ordered from China');
  assert.equal(
    writePaths.some((p) => p.includes('preOrderNotifications')),
    false,
    'transitionPreOrderStatus must make 0 writes to preOrderNotifications'
  );
  assert.ok(writePaths.some((p) => p.includes('/statusHistory/')), 'transitionPreOrderStatus must write statusHistory');
  assert.ok(writePaths.some((p) => p.startsWith('preOrderAudit/')), 'transitionPreOrderStatus must write preOrderAudit');

  setMeteredFirestoreMockHandlers(null);
  if (origUserDesc) Object.defineProperty(auth, 'currentUser', origUserDesc);
  console.log('✓ Mocked createPreOrder, collectPreOrderPayment, transitionPreOrderStatus passed with 0 preOrderNotifications writes');
}

async function main() {
  setupMockGlobals();
  verifyStaticAndRules();
  await verifySidebarAndPermissions();
  await verifyMockedPreOrderFlows();
  console.log('\nALL PRE-ORDER CLEANUP VERIFICATION CHECKS PASSED ✓');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\nPRE-ORDER CLEANUP VERIFICATION FAILED:', err);
    process.exit(1);
  });
