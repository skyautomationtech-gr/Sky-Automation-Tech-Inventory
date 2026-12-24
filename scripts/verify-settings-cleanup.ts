/**
 * Mocked Verification Suite for Company Settings Cleanup:
 *  - Verifies removed sections/functions/files are absent
 *  - Verifies Data Backup & Excel Export stays intact
 *  - Verifies new-customer sequential CUS-xxxx ID generation
 *  - Verifies new-product barcode generation
 *  - Verifies offline / permission-denied fails cleanly with ZERO fake fallback data
 *  - Verifies Maintenance "Force all devices to clear cache" (forceBumpDataEpoch)
 *
 * Strictly offline — NO production Firestore access.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function setupMockGlobals() {
  const store = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => void store.clear(),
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
      location: { reload: () => {}, hostname: 'localhost', origin: 'http://localhost:3000' },
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    };
  }
  return store;
}

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
}

function verifyStaticCleanup() {
  const deletedFiles = [
    'src/components/DangerZoneResetPanel.tsx',
    'src/firebase/businessResetSchema.ts',
    'src/firebase/businessResetTool.ts',
    'src/firebase/businessResetEngine.ts',
    'docs/RESET_BUSINESS_DATA.md',
    'docs/firestore.rules.reset-window.txt',
    'scripts/verify-business-reset-parta.ts',
    'scripts/verify-business-reset-partb.ts',
  ];
  for (const rel of deletedFiles) {
    assert.equal(fs.existsSync(path.join(process.cwd(), rel)), false, `${rel} must be permanently deleted`);
  }

  const appSrc = readSource('src/App.tsx');
  const settingsSrc = readSource('src/components/CompanySettingsView.tsx');
  const backupModuleSrc = readSource('src/components/CompanySettingsBackupModule.tsx');
  const dbSrc = readSource('src/firebase/db.ts');

  const forbiddenTokens = [
    'migrateExistingInvoices',
    'migrateExistingCustomerIds',
    'migrateProductBarcodes',
    'clearSampleData',
    'DangerZoneResetPanel',
    'Sandbox Database Info',
    'Keyboard Shortcuts & Hotkeys',
    'local_cust_',
    'localized fallback sandbox state',
  ];
  for (const token of forbiddenTokens) {
    assert.ok(!appSrc.includes(token), `src/App.tsx must not contain ${token}`);
    assert.ok(!settingsSrc.includes(token), `src/components/CompanySettingsView.tsx must not contain ${token}`);
    assert.ok(!backupModuleSrc.includes(token), `src/components/CompanySettingsBackupModule.tsx must not contain ${token}`);
    assert.ok(!dbSrc.includes(token), `src/firebase/db.ts must not contain ${token}`);
  }

  assert.ok(!settingsSrc.includes("id: 'danger'"), "CompanySettingsView must not have 'danger' tab");

  // Keep intact: Data Backup & Excel Export + all exports (housed in CompanySettingsBackupModule)
  const settingsAndBackupSrc = `${appSrc}\n${backupModuleSrc}`;
  const keptExports = [
    'Data Backup &amp; Excel Export',
    'exportEverythingWorkbook',
    'exportProductsToCSV',
    'exportBrandsToCSV',
    'exportProductsToExcel',
    'exportOrdersToExcel',
    'exportInvoicesToExcel',
    'exportCustomersToExcel',
    'exportSuppliersToExcel',
    'exportStockLogsToExcel',
    'exportCategoriesBrandsToExcel',
    'exportUsersToExcel',
  ];
  for (const exp of keptExports) {
    assert.ok(settingsAndBackupSrc.includes(exp), `App + CompanySettingsBackupModule must keep ${exp} intact`);
  }

  // Keep intact: Global keyboard shortcuts
  assert.ok(appSrc.includes("e.key.toLowerCase() === 'k'"), 'App.tsx must keep Ctrl+K hotkey');
  assert.ok(appSrc.includes("e.key === 'Escape'"), 'App.tsx must keep Esc hotkey');

  // Maintenance row wired between App.tsx and CompanySettingsBackupModule (no window.confirm)
  assert.ok(backupModuleSrc.includes('Force all devices to clear cache'), 'CompanySettingsBackupModule must include Maintenance cache clear button');
  assert.ok(appSrc.includes('forceBumpDataEpoch'), 'App.tsx must call forceBumpDataEpoch');
  assert.ok(!appSrc.includes('window.confirm'), 'App.tsx must not use window.confirm');

  console.log('✓ Static cleanup assertions passed (deleted files, exports intact, hotkeys intact, Maintenance wired)');
}

async function verifyMockedRuntime() {
  const { auth } = await import('../src/firebase/config');
  const { setMeteredFirestoreMockHandlers } = await import('../src/firebase/meteredFirestore');
  const { addCustomer, getNextCustomerId, getUniqueBarcodeValue } = await import('../src/firebase/db');
  const { localStore, createUserProfile, saveCompanySettings } = await import('../src/firebase/sessionProfile');
  const { forceBumpDataEpoch, setDataEpochAdapter } = await import('../src/firebase/dataEpoch');

  (auth as any).currentUser = {
    uid: 'owner-uid',
    email: 'skyautomationtech@gmail.com',
    displayName: 'Owner',
  };

  // 1. Sequential CUS-xxxx ID generation for NEW customer
  let counterCount = 4;
  let addedCustomerPayload: any = null;
  setMeteredFirestoreMockHandlers({
    runTransaction: async (_db, updateFn) => {
      const txn = {
        get: async () => ({
          exists: () => true,
          data: () => ({ count: counterCount }),
        }),
        set: (_ref: any, data: any) => {
          counterCount = data.count;
        },
        update: () => {},
        delete: () => {},
      };
      return await updateFn(txn as any);
    },
    addDoc: async (_ref, payload) => {
      addedCustomerPayload = payload;
      return { id: 'cust-real-id-5' } as any;
    },
  });

  const directId = await getNextCustomerId();
  assert.equal(directId, 'CUS-0005', 'getNextCustomerId must increment sequentially');

  const newCustomerDocId = await addCustomer({
    name: 'Test Buyer',
    phone: '01700000000',
    totalOrders: 0,
    lifetimeValue: 0,
    createdAt: 1735000000000,
  });
  assert.equal(newCustomerDocId, 'cust-real-id-5');
  assert.equal(addedCustomerPayload?.customerId, 'CUS-0006', 'addCustomer must assign sequential CUS-0006');
  console.log('✓ New customer sequential CUS-xxxx ID generation verified');

  // 2. New product barcode generation still works
  const generatedSet = new Set<string>();
  const existingProducts: any[] = [
    { id: 'p1', barcode: 'GZ-1001', variants: [{ id: 'v1', barcode: 'GZ-1002' }] },
  ];
  const barcode = getUniqueBarcodeValue('GZ', existingProducts, generatedSet);
  assert.match(barcode, /^GZ-[A-Z0-9]{4}$/, `Barcode must match GZ-XXXX format (got ${barcode})`);
  assert.notEqual(barcode, 'GZ-1001');
  assert.notEqual(barcode, 'GZ-1002');
  console.log('✓ New product barcode generation verified:', barcode);

  // 3. Offline / permission-denied fails cleanly with ZERO fake fallback writes to localStore
  localStore.invalidate('customers');
  localStore.remove('customers');
  localStore.remove('user_new-staff-1');
  localStore.remove('company_settings');

  setMeteredFirestoreMockHandlers({
    runTransaction: async (_db, updateFn) => {
      const txn = {
        get: async () => ({ exists: () => true, data: () => ({ count: 10 }) }),
        set: () => {},
        update: () => {},
        delete: () => {},
      };
      return await updateFn(txn as any);
    },
    addDoc: async () => {
      throw new Error('Missing or insufficient permissions.');
    },
    setDoc: async () => {
      throw new Error('permission-denied: offline or denied');
    },
  });

  await assert.rejects(
    () =>
      addCustomer({
        name: 'Denied Customer',
        phone: '01811111111',
        totalOrders: 0,
        lifetimeValue: 0,
        createdAt: 1735000000000,
      }),
    /permissions/i,
    'addCustomer must fail cleanly when Firestore denies write'
  );
  const custCacheAfterFail = localStore.get<any[]>('customers') || [];
  assert.equal(custCacheAfterFail.length, 0, 'addCustomer failure must NOT write fake local_cust_ data to localStore');

  await assert.rejects(
    () => createUserProfile('new-staff-1', { name: 'Fake Staff', email: 'fake@example.com', role: 'Staff' } as any),
    /permission-denied/i,
    'createUserProfile must throw on Firestore error'
  );
  assert.equal(localStore.get('user_new-staff-1'), null, 'createUserProfile failure must NOT persist fake profile locally');

  await assert.rejects(
    () => saveCompanySettings({ companyName: 'Unsaved Test', onboarded: true } as any),
    /permission-denied/i,
    'saveCompanySettings must throw on Firestore error'
  );
  assert.equal(localStore.get('company_settings'), null, 'saveCompanySettings failure must NOT persist fake company settings locally');
  console.log('✓ Offline / permission-denied failure handling verified (0 fake local fallbacks)');

  // 4. Maintenance forceBumpDataEpoch
  let epochWriteCount = 0;
  setDataEpochAdapter({
    now: () => 1735000009999,
    incrementEpochWrite: async () => {
      epochWriteCount += 1;
      return { dataEpochAt: 1735000009999 };
    },
  });
  await assert.rejects(
    () => forceBumpDataEpoch({ id: 'staff1', role: 'Staff', email: 'staff@example.com' } as any),
    /Access denied/i
  );
  const bump = await forceBumpDataEpoch({
    id: 'owner-uid',
    role: 'Super Admin',
    email: 'skyautomationtech@gmail.com',
  } as any);
  assert.equal(bump.dataEpochAt, 1735000009999);
  assert.equal(epochWriteCount, 1);
  console.log('✓ Maintenance forceBumpDataEpoch verified (Super Admin only, 1 write)');

  setDataEpochAdapter(null);
  setMeteredFirestoreMockHandlers(null);
  (auth as any).currentUser = null;
}

async function main() {
  setupMockGlobals();
  verifyStaticCleanup();
  await verifyMockedRuntime();
  console.log('\nALL SETTINGS CLEANUP VERIFICATION TESTS PASSED (0 production calls).');
}

main().catch((err) => {
  console.error('\nSETTINGS CLEANUP VERIFICATION FAILED:', err);
  process.exit(1);
});
