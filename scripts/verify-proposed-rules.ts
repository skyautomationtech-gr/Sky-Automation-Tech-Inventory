/**
 * Static verification script for PROPOSED_firestore.rules and PROPOSED_storage.rules.
 * Used because @firebase/rules-unit-testing & Java Firestore Emulator are not installed in this workspace.
 * Verifies role matrix logic, email_verified fallback safety, self-signup lock,
 * zero extra get() calls in helpers, and Storage rules coverage.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function readText(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function run() {
  const fsRules = readText('PROPOSED_firestore.rules');
  const liveFsRules = readText('firestore.rules');
  const stRules = readText('PROPOSED_storage.rules');

  console.log('1) Checking live rules were NOT modified/overwritten...');
  assert.ok(!liveFsRules.includes("userData().get('status', 'approved') == 'approved'"), 'Live firestore.rules should remain untouched');
  assert.ok(fsRules.includes("userData().get('status', 'approved') == 'approved'"), 'PROPOSED_firestore.rules must enforce status == approved in isActiveUser()');
  console.log('   PASS: Live firestore.rules untouched; PROPOSED_firestore.rules has approved-status gate.');

  console.log('2) Checking owner email_verified + Super Admin fallback (zero extra get())...');
  const ownerFnMatch = fsRules.match(/function isOwnerEmailSuperAdmin\(\) \{([\s\S]*?)\}/);
  assert.ok(ownerFnMatch, 'isOwnerEmailSuperAdmin() helper missing');
  assert.ok(ownerFnMatch[1].includes('request.auth.token.email_verified == true'), 'Owner email must check email_verified == true');

  const saFnMatch = fsRules.match(/function isSuperAdmin\(\) \{([\s\S]*?)\}/);
  assert.ok(saFnMatch, 'isSuperAdmin() helper missing');
  assert.ok(
    saFnMatch[1].includes('isOwnerEmailSuperAdmin()') &&
      saFnMatch[1].includes("isActiveUser() && userRole() in ['superadmin', 'super_admin']"),
    'isSuperAdmin() must retain users/{uid} role fallback when email_verified is false'
  );
  assert.ok(!saFnMatch[1].includes('get('), 'isSuperAdmin() must NOT add extra get() calls');
  console.log('   PASS: Verified email_verified guard + users/{uid} Super Admin fallback with zero extra get().');

  console.log('3) Checking users/{userId} create & update hardening...');
  const usersMatch = fsRules.match(/match \/users\/\{userId\} \{([\s\S]*?)match \/users\/\{userId\}\/loginHistory/);
  assert.ok(usersMatch, 'users match block missing');
  const usersBlock = usersMatch[1];

  // Self-signup locks
  assert.ok(usersBlock.includes("request.resource.data.get('role', 'staff') == 'staff'"), 'Self-signup must lock role=staff');
  assert.ok(
    usersBlock.includes("request.resource.data.get('status', 'pending_approval') == 'pending_approval'"),
    'Self-signup must lock status=pending_approval'
  );
  assert.ok(
    usersBlock.includes("request.resource.data.get('active', false) == false"),
    'Self-signup must lock active=false'
  );
  assert.ok(
    usersBlock.includes("!('permissionOverrides' in request.resource.data)"),
    'Self-signup must forbid permissionOverrides'
  );

  // Admin approval & Add User still allowed, but ONLY Super Admin can assign superadmin/super_admin role
  assert.ok(usersBlock.includes('isAdmin() && ('), 'Admin must retain ability to create/update non-superadmin users');
  const superAdminRoleGuard = "!(request.resource.data.get('role', 'staff') in ['superadmin', 'super_admin']) ||";
  const guardOccurrences = usersBlock.split(superAdminRoleGuard).length - 1;
  assert.equal(guardOccurrences, 2, 'Both users create and update must block non-SuperAdmin from setting superadmin/super_admin role');

  // Protected owner doc update fallback for approved Super Admin even if unverified
  assert.ok(
    usersBlock.includes('(isOwnerEmailSuperAdmin() || (isSuperAdmin() && isOwner(userId)))'),
    'Protected owner update must allow approved Super Admin self-update'
  );

  // Notifications create must allow newly signed-up pending_approval user for type == 'pending_approval' only
  const notifMatch = fsRules.match(/match \/notifications\/\{docId\} \{([\s\S]*?)\n    \}/);
  assert.ok(notifMatch, 'notifications match block missing');
  assert.ok(
    notifMatch[1].includes("request.resource.data.type == 'pending_approval'") &&
      notifMatch[1].includes("hasUserDoc() && userData().get('status', '') == 'pending_approval'"),
    'notifications create must allow signed-in pending_approval users to emit pending_approval notifications'
  );

  // Self-update fields needed by ProfileSettingsView.tsx
  for (const field of ['name', 'phone', 'address', 'dob', 'gender', 'photoUrl', 'notificationPrefs', 'twoFactorEnabled', 'lastLoginAt', 'sessionsRevokedAt', 'themePreference']) {
    assert.ok(usersBlock.includes(`'${field}'`), `Self-update allowlist missing field '${field}'`);
  }

  // Forbidden plaintext password keys
  assert.ok(fsRules.includes('!hasForbiddenPasswordKeys(request.resource.data)'), 'Password key guard missing');
  console.log('   PASS: Self-signup locked, Admin approval/Add User intact, ProfileSettings fields intact.');

  console.log('4) Checking no overly permissive allow: if true in PROPOSED_firestore.rules...');
  const allowTrueLines = fsRules
    .split('\n')
    .filter((line) => /allow\s+[\w,\s]+:\s*if\s+true\b/.test(line));
  assert.equal(allowTrueLines.length, 0, `Unexpected allow: if true in PROPOSED_firestore.rules: ${allowTrueLines.join('; ')}`);
  console.log('   PASS: Zero unconditional allow: if true in PROPOSED_firestore.rules.');

  console.log('5) Checking PROPOSED_storage.rules role gates & owner fallback...');
  assert.ok(stRules.includes('request.auth.token.email_verified == true'), 'Storage owner check must require email_verified == true');
  assert.ok(stRules.includes("userData().get('status', 'approved') == 'approved'"), 'Storage isApprovedActiveUser must check status==approved');
  assert.ok(
    stRules.includes("isApprovedActiveUser() &&") && stRules.includes("['superadmin', 'super_admin']"),
    'Storage isSuperAdmin must keep users/{uid} role fallback'
  );
  // Internal folders must NOT allow bare isSignedIn() delete
  for (const folder of ['products', 'preOrders/products', 'preOrders/receipts', 'logos', 'receipts']) {
    const idx = stRules.indexOf(`match /${folder}/`);
    assert.ok(idx !== -1, `Storage folder /${folder} missing`);
    const slice = stRules.slice(idx, idx + 320);
    assert.ok(!/allow delete:\s*if isSignedIn\(\)/.test(slice), `Storage /${folder} must NOT allow bare isSignedIn() delete`);
  }
  console.log('   PASS: PROPOSED_storage.rules verified (email_verified, approved gate, Super Admin fallback, no bare delete).');

  console.log('6) Comparing Firestore document get(/...) & exists(/...) count between live & proposed rules (zero extra reads)...');
  const countGets = (txt: string) => (txt.match(/(?<!\.)\bget\(\/databases\//g) || []).length;
  const countExists = (txt: string) => (txt.match(/(?<!\.)\bexists\(\/databases\//g) || []).length;
  assert.ok(countGets(fsRules) <= countGets(liveFsRules), 'PROPOSED_firestore.rules must NOT add extra Firestore get() reads');
  assert.ok(countExists(fsRules) <= countExists(liveFsRules), 'PROPOSED_firestore.rules must NOT add extra Firestore exists() reads');
  console.log(`   PASS: Firestore get(/databases/...) (${countGets(fsRules)} vs live ${countGets(liveFsRules)}) and exists(/databases/...) (${countExists(fsRules)} vs live ${countExists(liveFsRules)}) do not exceed live rules.`);

  console.log('6b) Checking zero unused functions in PROPOSED_firestore.rules...');
  assert.ok(!fsRules.includes('function hasCompanySettingsDoc('), 'Unused hasCompanySettingsDoc must be removed');
  assert.ok(!fsRules.includes('function companySettingsData('), 'Unused companySettingsData must be removed');
  const stripCommentsAndStrings = (txt: string) =>
    txt
      .replace(/\/\/.*$/gm, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/'[^']*'/g, "''")
      .replace(/"[^"]*"/g, '""');
  const cleanAllRules = stripCommentsAndStrings(fsRules);
  const fnNames = Array.from(fsRules.matchAll(/^\s*function\s+([A-Za-z0-9_]+)\s*\(/gm)).map((m) => m[1]);
  const unusedFns = fnNames.filter((name) => {
    const callCount = (cleanAllRules.match(new RegExp(`\\b${name}\\s*\\(`, 'g')) || []).length;
    const declCount = (cleanAllRules.match(new RegExp(`\\bfunction\\s+${name}\\s*\\(`, 'g')) || []).length;
    return callCount - declCount <= 0;
  });
  assert.deepEqual(unusedFns, [], `Unused functions found in PROPOSED_firestore.rules: ${unusedFns.join(', ')}`);
  console.log(`   PASS: All ${fnNames.length} functions in PROPOSED_firestore.rules are referenced.`);

  console.log('7) Checking Viewer M1 staff_catalog & staff_config rules...');
  assert.ok(!liveFsRules.includes('match /staff_catalog/'), 'Live firestore.rules must remain untouched (no staff_catalog)');
  assert.ok(!liveFsRules.includes('match /staff_config/'), 'Live firestore.rules must remain untouched (no staff_config)');

  const staffCatalogMatch = fsRules.match(/match \/staff_catalog\/\{productId\} \{([\s\S]*?)\n    \}/);
  assert.ok(staffCatalogMatch, 'PROPOSED_firestore.rules must define match /staff_catalog/{productId}');
  const scBlock = staffCatalogMatch[1];
  assert.ok(scBlock.includes('allow read: if isWorkingOrExempt();'), 'staff_catalog must allow read to isWorkingOrExempt()');
  assert.ok(scBlock.includes('isValidStaffCatalogDoc(request.resource.data, productId)'), 'staff_catalog must validate payload via isValidStaffCatalogDoc');
  assert.ok(scBlock.includes('allow delete: if false;'), 'staff_catalog must forbid deletes');
  // Hardened create: Admin OR (active == false && no firstPrice && no lastPrice)
  const scCreateMatch = scBlock.match(/allow create:([\s\S]*?)allow update:/);
  assert.ok(scCreateMatch, 'staff_catalog must have a dedicated allow create block');
  assert.ok(scCreateMatch[1].includes('isAdminWorking()'), 'staff_catalog create must allow isAdminWorking()');
  assert.ok(
    scCreateMatch[1].includes('request.resource.data.active == false') &&
      scCreateMatch[1].includes("!('firstPrice' in request.resource.data)") &&
      scCreateMatch[1].includes("!('lastPrice' in request.resource.data)"),
    'staff_catalog non-admin create must require active==false and absent firstPrice/lastPrice'
  );
  // Hardened update: Admin OR (preOrder stock perms && affectedKeys hasOnly variants/totalStock/updatedAt && firstPrice/lastPrice/active unchanged)
  const scUpdateMatch = scBlock.match(/allow update:([\s\S]*?)allow delete:/);
  assert.ok(scUpdateMatch, 'staff_catalog must have a dedicated allow update block');
  assert.ok(scUpdateMatch[1].includes('isAdminWorking()'), 'staff_catalog update must allow isAdminWorking()');
  assert.ok(
    scUpdateMatch[1].includes("affectedKeys().hasOnly(['variants', 'totalStock', 'updatedAt'])"),
    'staff_catalog non-admin update must restrict affectedKeys to variants/totalStock/updatedAt'
  );
  assert.ok(
    scUpdateMatch[1].includes("request.resource.data.get('firstPrice', null) == resource.data.get('firstPrice', null)") &&
      scUpdateMatch[1].includes("request.resource.data.get('lastPrice', null) == resource.data.get('lastPrice', null)") &&
      scUpdateMatch[1].includes('request.resource.data.active == resource.data.active'),
    'staff_catalog non-admin update must keep firstPrice, lastPrice, and active unchanged'
  );
  assert.ok(
    !scUpdateMatch[1].includes('request.resource.data.active == false'),
    'staff_catalog update must NOT contain generic active == false bypass'
  );
  assert.ok(
    fsRules.includes('!hasForbiddenCostFields(data)') &&
      fsRules.includes("'costPrice', 'purchasePrice', 'landedCostTotal', 'unitLandedCost'") &&
      fsRules.includes("'supplierId', 'supplierName', 'notes'") &&
      fsRules.includes("'firstPrice', 'lastPrice', 'active', 'updatedAt'"),
    'isValidStaffCatalogDoc must reject forbidden cost/supplier/notes keys and enforce allow-list'
  );

  const staffConfigMatch = fsRules.match(/match \/staff_config\/\{configId\} \{([\s\S]*?)\n    \}/);
  assert.ok(staffConfigMatch, 'PROPOSED_firestore.rules must define match /staff_config/{configId}');
  const cfgBlock = staffConfigMatch[1];
  assert.ok(cfgBlock.includes('allow read: if isWorkingOrExempt();'), 'staff_config must allow read to isWorkingOrExempt()');
  assert.ok(cfgBlock.includes('isSuperAdmin()'), 'staff_config write must require isSuperAdmin()');
  assert.ok(cfgBlock.includes('allow delete: if false;'), 'staff_config must forbid deletes');
  console.log('   PASS: staff_catalog & staff_config rules hardened with zero extra get()/exists() reads.');

  console.log('8) Checking Viewer M2 staff_orders & staff_stats rules...');
  assert.ok(!liveFsRules.includes('match /staff_orders/'), 'Live firestore.rules must remain untouched (no staff_orders)');
  assert.ok(!liveFsRules.includes('match /staff_stats/'), 'Live firestore.rules must remain untouched (no staff_stats)');

  const staffOrdersMatch = fsRules.match(/match \/staff_orders\/\{orderId\} \{([\s\S]*?)\n    \}/);
  assert.ok(staffOrdersMatch, 'PROPOSED_firestore.rules must define match /staff_orders/{orderId}');
  const soBlock = staffOrdersMatch[1];
  assert.ok(
    soBlock.includes('isAdminWorking()') && soBlock.includes('resource.data.createdBy == request.auth.uid'),
    'staff_orders read must allow only owner or isAdminWorking()'
  );
  assert.ok(
    soBlock.includes('isValidStaffOrderCreate(request.resource.data, orderId)'),
    'staff_orders create must validate via isValidStaffOrderCreate'
  );
  assert.ok(
    soBlock.includes("request.resource.data.diff(resource.data).affectedKeys().hasOnly(['status'])") &&
      soBlock.includes("resource.data.status == 'submitted'") &&
      soBlock.includes("request.resource.data.status == 'cancelled'"),
    'staff_orders creator update must only allow submitted -> cancelled with no other fields'
  );
  assert.ok(
    soBlock.includes("'status', 'confirmedBy', 'confirmedAt', 'orderId', 'rejectReason'") &&
      soBlock.includes("'updatedAt', 'items', 'deliveryCharge', 'discount'"),
    'staff_orders Admin update must enforce exact affectedKeys allow-list'
  );
  assert.ok(soBlock.includes('allow delete: if false;'), 'staff_orders must forbid deletes');
  assert.ok(
    fsRules.includes('data.items.size() >= 1 && data.items.size() <= 30') &&
      fsRules.includes('item.qty is number && item.qty > 0') &&
      fsRules.includes('item.unitPrice is number && item.unitPrice >= 0') &&
      fsRules.includes('hasNoStaffOrderCostFields(data)'),
    'staff_orders validation must enforce items 1-30, qty>0, unitPrice>=0, and reject cost fields'
  );

  const staffStatsMatch = fsRules.match(/match \/staff_stats\/\{statId\} \{([\s\S]*?)\n    \}/);
  assert.ok(staffStatsMatch, 'PROPOSED_firestore.rules must define match /staff_stats/{statId}');
  const ssBlock = staffStatsMatch[1];
  assert.ok(
    ssBlock.includes('isAdminWorking()') && ssBlock.includes("request.auth.uid + '_[0-9]{4}-[0-9]{2}$'"),
    'staff_stats read must allow only own doc or isAdminWorking()'
  );
  assert.ok(
    ssBlock.includes('allow create, update: if isAdminWorking()') &&
      ssBlock.includes("request.resource.data.keys().hasOnly(['orders', 'revenue', 'updatedAt'])"),
    'staff_stats write must require isAdminWorking() and allow only orders/revenue/updatedAt'
  );
  assert.ok(ssBlock.includes('allow delete: if false;'), 'staff_stats must forbid deletes');
  console.log('   PASS: staff_orders & staff_stats rules verified with zero extra get()/exists() reads.');

  console.log('ALL PROPOSED RULES STATIC CHECKS PASSED!');
}

run();
