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
  assert.equal(countGets(fsRules), countGets(liveFsRules), 'PROPOSED_firestore.rules must NOT add extra Firestore get() reads');
  assert.equal(countExists(fsRules), countExists(liveFsRules), 'PROPOSED_firestore.rules must NOT add extra Firestore exists() reads');
  console.log(`   PASS: Exact same Firestore get(/databases/...) (${countGets(fsRules)}) and exists(/databases/...) (${countExists(fsRules)}) count as live rules.`);

  console.log('ALL PROPOSED RULES STATIC CHECKS PASSED!');
}

run();
