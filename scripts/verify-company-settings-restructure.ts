/**
 * Mocked Verification Suite for Company Settings Restructure (Part 1):
 *  - Verifies complete removal of third-party client email helper files & references (SMTP preserved)
 *  - Verifies new 01-09 left-nav order and removal of legacy tab/duplicate blocks
 *  - Verifies General & Regional helpers (digitLanguage, dateFormat, currencySymbol, weekStartDay)
 *  - Verifies Unified Sticky Save Bar change tracking & Discard baseline comparison
 *  - Verifies Zero Reads on Company Settings open & lazy-cached invoiceCounters ONLY on invoice/preview
 *  - Verifies System & Integrations has zero auto-fetch on open & returns boolean-only status (no secrets)
 *
 * Strictly offline — NO production Firestore calls.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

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
      location: { hostname: 'localhost', origin: 'http://localhost:3000', pathname: '/', search: '', hash: '' },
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

function walkFiles(dirRel: string): string[] {
  const absDir = path.join(process.cwd(), dirRel);
  if (!fs.existsSync(absDir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const rel = path.join(dirRel, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(rel));
    } else {
      results.push(rel);
    }
  }
  return results;
}

function verifyEmailRemovalAndSmtpPreserved() {
  const bannedLower = 'email' + 'js';
  const deletedFiles = [
    `src/lib/${bannedLower}.ts`,
    `src/config/${bannedLower}.ts`,
  ];
  for (const rel of deletedFiles) {
    assert.equal(fs.existsSync(path.join(process.cwd(), rel)), false, `${rel} must be deleted`);
  }

  // Zero runtime references anywhere in src/, api/, package.json, .env.example
  const targets = [
    ...walkFiles('src'),
    ...walkFiles('api'),
    'package.json',
    '.env.example',
  ];
  for (const rel of targets) {
    const content = readSource(rel).toLowerCase();
    assert.equal(
      content.includes(bannedLower),
      false,
      `${rel} must contain zero ${bannedLower} references`
    );
  }

  // Verify pure SMTP helper + endpoints are intact
  assert.equal(fs.existsSync(path.join(process.cwd(), 'src/lib/email.ts')), true);
  assert.equal(fs.existsSync(path.join(process.cwd(), 'api/_smtp.ts')), true);
  assert.equal(fs.existsSync(path.join(process.cwd(), 'api/email/send-otp.ts')), true);
  assert.equal(fs.existsSync(path.join(process.cwd(), 'api/email/send-welcome.ts')), true);
  assert.equal(fs.existsSync(path.join(process.cwd(), 'api/email/status.ts')), true);

  const authSrc = readSource('src/components/SplashAndAuth.tsx');
  const userMgmtSrc = readSource('src/components/UserManagement.tsx');
  assert.ok(authSrc.includes("from '../lib/email'"), 'SplashAndAuth must import sendOTPEmail from ../lib/email');
  assert.ok(userMgmtSrc.includes("from '../lib/email'"), 'UserManagement must import sendWelcomeEmail from ../lib/email');

  console.log('✓ Legacy client email provider deleted (0 refs across src/api/package.json/.env.example) & SMTP OTP/Welcome preserved');
}

async function verifyNavStructureAndModules() {
  const { COMPANY_SETTINGS_NAV_ITEMS, buildCompanySettingsSnapshot, countCompanySettingsChanges, readLocalDeviceCacheStats } =
    await import('../src/utils/companySettingsHelpers');

  assert.deepEqual(
    COMPANY_SETTINGS_NAV_ITEMS.map((item) => [item.num, item.id, item.label]),
    [
      ['01', 'main', 'Parent Company (HQ)'],
      ['02', 'subbrands', 'Selling Sub-Brands'],
      ['03', 'invoice', 'Invoice & Payment'],
      ['04', 'inventory', 'Inventory Thresholds'],
      ['05', 'tracking', 'Public Tracking Portal'],
      ['06', 'preview', 'Live Invoice Preview'],
      ['07', 'backup', 'Data Backup & Export'],
      ['08', 'general', 'General & Regional'],
      ['09', 'system', 'System & Integrations'],
    ],
    'Left-nav modules must strictly match 01-09 specification'
  );

  // Dirty counter accuracy
  const base = buildCompanySettingsSnapshot(
    {
      companyName: 'Sky Automation Tech',
      isParent: true,
      isSellingBrand: false,
      subBrands: ['GZ'],
      prefixes: { GZ: 'GZ-INV' },
      onboarded: true,
      weekStartDay: 6,
      digitLanguage: 'en',
      dateFormat: 'DD MMM YYYY',
      currencySymbol: '৳',
    },
    [{ id: 'GZ', name: 'Gizmo', shortCode: 'GZ', invoicePrefix: 'GZ-INV', skuPrefix: 'GZ', active: true } as any]
  );
  assert.equal(countCompanySettingsChanges(base, base), 0);

  const edited = {
    ...base,
    weekStartDay: 0 as const,
    digitLanguage: 'bn' as const,
    currencySymbol: 'BDT',
  };
  assert.equal(countCompanySettingsChanges(base, edited), 3, 'Must count exact modified fields');

  // Local device cache stats helper
  localStorage.setItem('sat_cache_company_settings', '{"companyName":"Sky"}');
  localStorage.setItem('sat_sync_ts_company_settings', '1735000000000');
  localStorage.setItem('sat_data_epoch_applied', '3');
  const stats = readLocalDeviceCacheStats();
  assert.equal(stats.cacheKeyCount, 1);
  assert.equal(stats.syncTimestampCount, 1);
  assert.equal(stats.localEpoch, 3);
  assert.ok(stats.totalBytes > 10);

  // Verify App.tsx has no duplicate bottom Export & Maintenance section and wires sticky unsaved guard
  const appSrc = readSource('src/App.tsx');
  assert.ok(!appSrc.includes('Export Everything (.xlsx)'), 'App.tsx must not duplicate Data Backup & Excel Export at the bottom');
  assert.ok(appSrc.includes('companySettingsDirty'), 'App.tsx must guard navigation when Company Settings has unsaved changes');

  // Verify CompanySettingsView lazy-loads invoiceCounters ONLY on invoice / preview
  const viewSrc = readSource('src/components/CompanySettingsView.tsx');
  assert.ok(
    viewSrc.includes("(activeTab === 'invoice' || activeTab === 'preview')") &&
      viewSrc.includes('!countersLoadedRef.current'),
    'CompanySettingsView must defer invoiceCounters fetch until invoice or preview tab opens (cached per session)'
  );
  assert.ok(!viewSrc.includes('Save & Publish All Settings'), 'Old bottom Save & Publish button must be removed');
  assert.ok(viewSrc.includes('Export Config'), 'Header Export Config button must be preserved');
  assert.ok(viewSrc.includes('সব পরিবর্তন সংরক্ষিত'), 'Sticky save bar must show saved state in Bengali');
  assert.ok(viewSrc.includes('টি অসংরক্ষিত পরিবর্তন'), 'Sticky save bar must show unsaved count badge in Bengali');

  // Verify System module has zero automatic fetch on mount (button-click only)
  const sysSrc = readSource('src/components/CompanySettingsSystemModule.tsx');
  assert.equal(sysSrc.includes('useEffect('), false, 'System & Integrations module must NOT auto-run useEffect calls on open');

  console.log('✓ 01-09 Navigation, Sticky Save bar counter, Read budget lazy-loading, and No-duplicate Backup layout verified');
}

async function verifyRegionalFormattingAndSmtpHelper() {
  const {
    formatCompanyCurrency,
    formatCompanyDate,
    formatCompanyDigits,
    normalizeWeekStartDay,
  } = await import('../src/utils/dhakaDate');

  assert.equal(normalizeWeekStartDay(1), 1);
  assert.equal(normalizeWeekStartDay(99), 6);

  // Fixed UTC timestamp corresponding to 2026-12-24 in Asia/Dhaka
  const ts = Date.UTC(2026, 11, 24, 6, 0, 0);
  assert.equal(formatCompanyDigits('INV-2026', 'bn'), 'INV-২০২৬');
  assert.equal(
    formatCompanyDate(ts, { dateFormat: 'DD/MM/YYYY', digitLanguage: 'bn' }),
    '২৪/১২/২০২৬'
  );
  assert.equal(
    formatCompanyDate(ts, { dateFormat: 'YYYY-MM-DD', digitLanguage: 'en' }),
    '2026-12-24'
  );
  assert.equal(
    formatCompanyDate(ts, { dateFormat: 'DD MMM YYYY', digitLanguage: 'en' }),
    '24 Dec 2026'
  );
  assert.equal(
    formatCompanyCurrency(1500, { currencySymbol: '৳', digitLanguage: 'bn' }),
    '৳১,৫০০'
  );
  assert.equal(
    formatCompanyCurrency(1500, { currencySymbol: 'BDT ', digitLanguage: 'en' }),
    'BDT1,500'
  );

  // Test pure SMTP email client helper with mocked fetch
  const origFetch = globalThis.fetch;
  const calls: Array<{ url: string; body: any }> = [];
  (globalThis as any).fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body || '{}')) });
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const { sendOTPEmail, sendWelcomeEmail } = await import('../src/lib/email');
    const otpRes = await sendOTPEmail('user@example.com', '123456', 'Test User');
    assert.deepEqual(otpRes, { success: true });
    const welcomeRes = await sendWelcomeEmail('staff@example.com', 'EMP-0012', 'Staff Name');
    assert.deepEqual(welcomeRes, { success: true });
    assert.equal(calls[0].url, '/api/email/send-otp');
    assert.equal(calls[0].body.otp, '123456');
    assert.equal(calls[0].body.name, 'Test User');
    assert.equal(calls[1].url, '/api/email/send-welcome');
    assert.equal(calls[1].body.employeeId, 'EMP-0012');
    assert.equal(calls[1].body.name, 'Staff Name');
  } finally {
    globalThis.fetch = origFetch;
  }

  console.log('✓ General & Regional formatting (digitLanguage, dateFormat, currencySymbol, weekStartDay) and SMTP email helper verified');
}

async function verifyImageKitStatusEndpoint() {
  const { handleImageKitAuthRequest, __setImageKitAuthTestHooks } = await import('../api/_imagekit');
  const { default: statusHandler } = await import('../api/email/status');

  const SECRET_KEY = 'private_super_secret_should_never_leak';
  process.env.IMAGEKIT_PRIVATE_KEY = SECRET_KEY;
  process.env.IMAGEKIT_PUBLIC_KEY = 'public_safe_key';
  process.env.IMAGEKIT_URL_ENDPOINT = 'https://ik.imagekit.io/demo_erp';
  process.env.FIREBASE_API_KEY = 'AIzaMockFirebaseKey';

  let lookupCalled = false;
  __setImageKitAuthTestHooks({
    fetchImpl: async (url) => {
      lookupCalled = true;
      assert.ok(String(url).includes('accounts:lookup'));
      return new Response(JSON.stringify({ users: [{ localId: 'admin-1', disabled: false }] }), { status: 200 });
    },
  });

  try {
    // Normal auth request without Bearer token must return 401
    const unauth = await handleImageKitAuthRequest({
      method: 'GET',
      url: '/api/imagekit-auth',
      headers: {},
    } as unknown as IncomingMessage);
    assert.equal(unauth.status, 401);
    assert.equal(lookupCalled, false);

    // Status mode must return boolean flags only, zero secrets/signatures/tokens/URLs
    const statusRes = await handleImageKitAuthRequest({
      method: 'GET',
      url: '/api/imagekit-auth?mode=status',
      headers: {},
    } as unknown as IncomingMessage);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.body.ok, true);
    assert.equal(statusRes.body.mode, 'status');
    assert.equal(statusRes.body.configured, true);
    assert.equal(statusRes.body.hasPrivateKey, true);
    assert.equal(statusRes.body.hasPublicKey, true);
    assert.equal(statusRes.body.hasUrlEndpoint, true);
    const raw = JSON.stringify(statusRes.body);
    assert.equal(raw.includes(SECRET_KEY), false, 'ImageKit status response must NEVER leak private key');
    assert.equal(raw.includes('public_safe_key'), false, 'ImageKit status response must NEVER leak keys');
    assert.equal('signature' in statusRes.body, false, 'Status mode must NOT generate auth signature');
    assert.equal('token' in statusRes.body, false, 'Status mode must NOT generate auth token');
  } finally {
    __setImageKitAuthTestHooks({ fetchImpl: null, nowMs: null, resetRateLimit: true });
  }

  // Also test GET /api/email/status returns booleans only (never SMTP_PASS)
  process.env.SMTP_USER = 'mailer@example.com';
  process.env.SMTP_PASS = 'super-secret-smtp-password';
  let statusJson = '';
  const mockRes = {
    statusCode: 200,
    setHeader: () => {},
    end: (chunk?: string | Buffer) => {
      if (chunk) statusJson += chunk.toString();
    },
  } as unknown as ServerResponse;
  await statusHandler({ method: 'GET', headers: {} } as unknown as IncomingMessage, mockRes);
  assert.equal(mockRes.statusCode, 200);
  const parsedEmailStatus = JSON.parse(statusJson);
  assert.equal(parsedEmailStatus.smtpConfigured, true);
  assert.equal(statusJson.includes('super-secret-smtp-password'), false, 'SMTP status must NEVER leak SMTP_PASS');

  console.log('✓ ImageKit & SMTP read-only status endpoints verified (0 secrets leaked)');
}

async function main() {
  setupMockGlobals();
  verifyEmailRemovalAndSmtpPreserved();
  await verifyNavStructureAndModules();
  await verifyRegionalFormattingAndSmtpHelper();
  await verifyImageKitStatusEndpoint();
  console.log('\nALL COMPANY SETTINGS RESTRUCTURE VERIFICATION TESTS PASSED (0 production calls).');
}

main().catch((err) => {
  console.error('\nCOMPANY SETTINGS RESTRUCTURE VERIFICATION FAILED:', err);
  process.exit(1);
});
