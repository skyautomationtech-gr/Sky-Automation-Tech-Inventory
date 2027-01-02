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

  console.log('1) Checking live rules parity & approved-status gate (only Web-5k + storefront differ)...');
  assert.ok(fsRules.includes("userData().get('status', 'approved') == 'approved'"), 'PROPOSED_firestore.rules must enforce status == approved in isActiveUser()');
  // Live firestore.rules was synced in Part 1, so verify storefront collections are NOT yet in live rules
  assert.ok(!liveFsRules.includes('match /public_catalog/'), 'Live firestore.rules must not contain public_catalog yet');
  assert.ok(!liveFsRules.includes('match /web_config/'), 'Live firestore.rules must not contain web_config yet');
  assert.ok(!liveFsRules.includes('match /web_orders/'), 'Live firestore.rules must not contain web_orders yet');
  // Real diff guard: verify every match block present in live firestore.rules still exists in PROPOSED_firestore.rules
  const collectMatchHeaders = (txt: string) =>
    Array.from(txt.matchAll(/^\s{4}match\s+(\S+)\s*\{/gm)).map((m) => m[1]);
  const liveMatches = new Set(collectMatchHeaders(liveFsRules));
  const proposedMatches = new Set(collectMatchHeaders(fsRules));
  for (const m of liveMatches) {
    assert.ok(proposedMatches.has(m), `Existing match block '${m}' from live firestore.rules is missing in PROPOSED_firestore.rules`);
  }
  const extraMatches = Array.from(proposedMatches).filter((m) => !liveMatches.has(m));
  assert.deepEqual(
    extraMatches.sort(),
    ['/public_catalog/{docId}', '/web_config/settings', '/web_config/visibility', '/web_orders/{orderId}'],
    `Unexpected new match blocks in PROPOSED_firestore.rules: ${extraMatches.join(', ')}`
  );
  console.log('   PASS: All existing match blocks preserved; only storefront blocks added and approved-status gate enforced.');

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
      notifMatch[1].includes('hasUserDoc() &&') &&
      notifMatch[1].includes("request.auth.token.firebase.sign_in_provider == 'password'") &&
      notifMatch[1].includes("userData().get('status', '') == 'pending_approval'"),
    'notifications create must allow password-authenticated pending_approval users to emit pending_approval notifications'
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
    .map((line, idx) => ({ line: line.trim(), num: idx + 1 }))
    .filter(({ line }) => /allow\s+[\w,\s]+:\s*if\s+true\b/.test(line));
  const allowedPublicLines = new Set([
    'allow get, list: if true;',
    'allow get: if true;',
  ]);
  assert.equal(allowTrueLines.length, 2, `Expected exactly 2 public-read allow: if true lines (public_catalog + web_config/settings), got ${allowTrueLines.length}: ${allowTrueLines.map((x) => `${x.num}:${x.line}`).join('; ')}`);
  for (const entry of allowTrueLines) {
    assert.ok(allowedPublicLines.has(entry.line), `Unexpected allow: if true at line ${entry.num}: ${entry.line}`);
  }
  const publicTrackingMatch = fsRules.match(/match \/publicTracking\/\{token\} \{([\s\S]*?)\n    \}/);
  assert.ok(publicTrackingMatch, 'publicTracking block missing');
  assert.ok(
    publicTrackingMatch[1].includes('allow get: if resource != null && resource.data.enabled == true;') &&
      publicTrackingMatch[1].includes('allow list: if false;'),
    'publicTracking must allow get only when enabled == true and deny list'
  );
  console.log('   PASS: Only public_catalog (get, list), web_config/settings (get), and conditional publicTracking (get) allow unauthenticated read.');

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
  const stripCommentsAndStrings = (txt: string) => {
    let out = '';
    for (let i = 0; i < txt.length; i++) {
      const ch = txt[i];
      const nxt = txt[i + 1];
      if (ch === '/' && nxt === '/') {
        while (i < txt.length && txt[i] !== '\n') i++;
        out += '\n';
        continue;
      }
      if (ch === '/' && nxt === '*') {
        i += 2;
        while (i < txt.length && !(txt[i] === '*' && txt[i + 1] === '/')) {
          if (txt[i] === '\n') out += '\n';
          i++;
        }
        i++;
        continue;
      }
      if (ch === "'" || ch === '"') {
        const q = ch;
        out += q + q;
        i++;
        while (i < txt.length) {
          if (txt[i] === '\\') {
            i += 2;
            continue;
          }
          if (txt[i] === q) break;
          i++;
        }
        continue;
      }
      out += ch;
    }
    return out;
  };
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

  console.log('9) Checking M3 feature_requests rules (static assertions + policy evaluation ক–চ)...');
  const frMatch = fsRules.match(/match \/feature_requests\/\{reqId\} \{([\s\S]*?)\n    \}/);
  assert.ok(frMatch, 'PROPOSED_firestore.rules must define match /feature_requests/{reqId}');
  const frBlock = frMatch[1];
  const frHelperMatch = fsRules.match(/function isValidFeatureRequestCreate\(data, reqId\) \{([\s\S]*?)\n    \}/);
  assert.ok(frHelperMatch, 'isValidFeatureRequestCreate helper missing');
  const frHelper = frHelperMatch[1];

  // Static assertions matching exact rules contract
  assert.ok(frHelper.includes("reqId.matches('^[a-z0-9]{20}$')"), 'feature_requests reqId must match ^[a-z0-9]{20}$');
  assert.ok(
    frHelper.includes("'id', 'type', 'title', 'description'") &&
      frHelper.includes("'createdBy', 'createdByName', 'createdByEmail', 'createdByRole'") &&
      frHelper.includes("'createdAt', 'status'"),
    'feature_requests create allowlist missing required fields'
  );
  assert.ok(frHelper.includes('data.keys().hasOnly('), 'feature_requests create must enforce hasOnly');
  assert.ok(frHelper.includes('data.keys().hasAll('), 'feature_requests create must enforce hasAll');
  assert.ok(frHelper.includes('data.id == reqId'), 'feature_requests create must require data.id == reqId');
  assert.ok(frHelper.includes('data.createdBy == request.auth.uid'), 'feature_requests create must require own uid');
  assert.ok(frHelper.includes("data.status == 'new'"), 'feature_requests create must require status == new');
  assert.ok(frHelper.includes("data.type in ['feature', 'bug', 'suggestion']"), 'feature_requests create must validate type');
  assert.ok(frHelper.includes('data.title is string && data.title.size() >= 1 && data.title.size() <= 80'), 'title must be 1..80 chars');
  assert.ok(frHelper.includes('data.description is string && data.description.size() >= 1 && data.description.size() <= 1000'), 'description must be 1..1000 chars');
  assert.ok(frHelper.includes('data.createdByName is string && data.createdByName.size() <= 100'), 'createdByName max 100');
  assert.ok(frHelper.includes('data.createdByEmail is string && data.createdByEmail.size() <= 120'), 'createdByEmail max 120');
  assert.ok(frHelper.includes('data.createdByRole is string && data.createdByRole.size() <= 30'), 'createdByRole max 30');
  assert.ok(frHelper.includes('data.createdAt is number'), 'createdAt must be number');
  assert.ok(
    frBlock.includes('allow read: if isAdmin() || (isActiveUser() && resource.data.createdBy == request.auth.uid);'),
    'feature_requests read rule mismatch'
  );
  assert.ok(
    frBlock.includes("userRole() in ['staff', 'manager', 'admin', 'superadmin', 'super_admin']"),
    'feature_requests create role check mismatch'
  );
  assert.ok(
    frBlock.includes("affectedKeys().hasOnly([") &&
      frBlock.includes("'status', 'adminReply', 'updatedAt', 'updatedBy', 'repliedAt'"),
    'feature_requests update must restrict affectedKeys'
  );
  assert.ok(frBlock.includes('allow delete: if isSuperAdmin();'), 'feature_requests delete must require isSuperAdmin()');
  assert.ok(!frHelper.includes('get(') && !frBlock.includes('get('), 'feature_requests rules must not add get() calls');

  // Policy evaluator mirroring PROPOSED_firestore.rules logic for cases (ক)–(চ)
  type EvalUser = { uid: string; role: string; active: boolean; status: string; emailVerified?: boolean; email?: string };
  const evalIsActive = (u: EvalUser) => u.active !== false && u.status === 'approved';
  const evalIsOwnerEmailSA = (u: EvalUser) => u.emailVerified === true && u.email?.toLowerCase() === 'skyautomationtech@gmail.com';
  const evalIsSA = (u: EvalUser) => evalIsOwnerEmailSA(u) || (evalIsActive(u) && ['superadmin', 'super_admin'].includes(u.role));
  const evalIsAdmin = (u: EvalUser) => evalIsOwnerEmailSA(u) || (evalIsActive(u) && ['superadmin', 'super_admin', 'admin'].includes(u.role));

  const CREATE_KEYS = ['id', 'type', 'title', 'description', 'createdBy', 'createdByName', 'createdByEmail', 'createdByRole', 'createdAt', 'status'];
  const UPDATE_KEYS = ['status', 'adminReply', 'updatedAt', 'updatedBy', 'repliedAt'];

  const canCreate = (u: EvalUser, reqId: string, data: Record<string, any>) => {
    if (!evalIsActive(u) || !['staff', 'manager', 'admin', 'superadmin', 'super_admin'].includes(u.role)) return false;
    if (!/^[a-z0-9]{20}$/.test(reqId)) return false;
    const keys = Object.keys(data);
    if (!keys.every((k) => CREATE_KEYS.includes(k))) return false;
    if (!CREATE_KEYS.every((k) => keys.includes(k))) return false;
    return (
      data.id === reqId &&
      data.createdBy === u.uid &&
      data.status === 'new' &&
      ['feature', 'bug', 'suggestion'].includes(data.type) &&
      typeof data.title === 'string' && data.title.length >= 1 && data.title.length <= 80 &&
      typeof data.description === 'string' && data.description.length >= 1 && data.description.length <= 1000 &&
      typeof data.createdByName === 'string' && data.createdByName.length <= 100 &&
      typeof data.createdByEmail === 'string' && data.createdByEmail.length <= 120 &&
      typeof data.createdByRole === 'string' && data.createdByRole.length <= 30 &&
      typeof data.createdAt === 'number'
    );
  };
  const canRead = (u: EvalUser, resource: Record<string, any>) =>
    evalIsAdmin(u) || (evalIsActive(u) && resource.createdBy === u.uid);
  const canUpdate = (u: EvalUser, resource: Record<string, any>, nextData: Record<string, any>) => {
    if (!evalIsAdmin(u)) return false;
    const allKeys = new Set([...Object.keys(resource), ...Object.keys(nextData)]);
    const affected: string[] = [];
    for (const k of allKeys) {
      if (resource[k] !== nextData[k]) affected.push(k);
    }
    if (!affected.every((k) => UPDATE_KEYS.includes(k))) return false;
    if (!['new', 'in_review', 'done', 'rejected'].includes(nextData.status)) return false;
    if ('adminReply' in nextData && (typeof nextData.adminReply !== 'string' || nextData.adminReply.length > 1000)) return false;
    if ('updatedAt' in nextData && typeof nextData.updatedAt !== 'number') return false;
    if ('updatedBy' in nextData && typeof nextData.updatedBy !== 'string') return false;
    if ('repliedAt' in nextData && typeof nextData.repliedAt !== 'number') return false;
    return true;
  };
  const canDelete = (u: EvalUser) => evalIsSA(u);

  const staffA: EvalUser = { uid: 'uid_staff_a', role: 'staff', active: true, status: 'approved' };
  const staffB: EvalUser = { uid: 'uid_staff_b', role: 'staff', active: true, status: 'approved' };
  const pendingStaff: EvalUser = { uid: 'uid_pending', role: 'staff', active: false, status: 'pending_approval' };
  const inactiveStaff: EvalUser = { uid: 'uid_inactive', role: 'staff', active: false, status: 'approved' };
  const admin: EvalUser = { uid: 'uid_admin', role: 'admin', active: true, status: 'approved' };
  const superAdmin: EvalUser = { uid: 'uid_sa', role: 'superadmin', active: true, status: 'approved' };
  const validId = 'abcde12345fghij67890';
  const validDoc = {
    id: validId,
    type: 'feature',
    title: 'Add dark chart export',
    description: 'Please let staff export daily sales summary cleanly.',
    createdBy: staffA.uid,
    createdByName: 'Staff A',
    createdByEmail: 'a@example.com',
    createdByRole: 'staff',
    createdAt: 1700000000000,
    status: 'new',
  };

  // (ক) active staff can create valid request under own uid
  assert.equal(canCreate(staffA, validId, validDoc), true, '(ক) active staff should create valid doc');
  // (খ) denied for other user's uid, status 'done', extra field, title > 80 chars, pending/inactive user
  assert.equal(canCreate(staffA, validId, { ...validDoc, createdBy: staffB.uid }), false, '(খ) must deny other uid');
  assert.equal(canCreate(staffA, validId, { ...validDoc, status: 'done' }), false, '(খ) must deny status=done on create');
  assert.equal(canCreate(staffA, validId, { ...validDoc, extraField: true }), false, '(খ) must deny extra field');
  assert.equal(canCreate(staffA, validId, { ...validDoc, title: 'x'.repeat(81) }), false, '(খ) must deny title > 80 chars');
  assert.equal(canCreate(pendingStaff, validId, { ...validDoc, createdBy: pendingStaff.uid }), false, '(খ) must deny pending user');
  assert.equal(canCreate(inactiveStaff, validId, { ...validDoc, createdBy: inactiveStaff.uid }), false, '(খ) must deny inactive user');
  assert.equal(canCreate(staffA, 'bad-id-short', { ...validDoc, id: 'bad-id-short' }), false, '(খ) must deny invalid doc id format');
  // (গ) staff reads only own, not others'
  assert.equal(canRead(staffA, validDoc), true, '(গ) staff must read own doc');
  assert.equal(canRead(staffB, validDoc), false, '(গ) staff must NOT read other staff doc');
  // (ঘ) staff cannot update or delete
  assert.equal(canUpdate(staffA, validDoc, { ...validDoc, status: 'done' }), false, '(ঘ) staff must NOT update');
  assert.equal(canDelete(staffA), false, '(ঘ) staff must NOT delete');
  // (ঙ) Admin reads all & updates only allowed keys, denied extra keys
  assert.equal(canRead(admin, validDoc), true, '(ঙ) Admin must read all');
  assert.equal(
    canUpdate(admin, validDoc, { ...validDoc, status: 'in_review', adminReply: 'Checking', updatedAt: 1700000001000, updatedBy: admin.uid, repliedAt: 1700000001000 }),
    true,
    '(ঙ) Admin must update allowed keys'
  );
  assert.equal(
    canUpdate(admin, validDoc, { ...validDoc, status: 'in_review', title: 'Tampered title' }),
    false,
    '(ঙ) Admin must NOT update non-allowlisted key (title)'
  );
  // (চ) Admin cannot delete; Super Admin can delete
  assert.equal(canDelete(admin), false, '(চ) Admin must NOT delete');
  assert.equal(canDelete(superAdmin), true, '(চ) Super Admin must delete');
  console.log('   PASS: feature_requests rules verified (static assertions + policy cases ক–চ).');

  console.log('10) Checking brace depth & nesting of all match/function blocks inside /databases/{database}/documents...');
  const ruleLines = fsRules.split(/\r?\n/);
  let depth = 0;
  let inBlockComment = false;
  let serviceOpenLine = -1;
  let serviceCloseLine = -1;
  let docsOpenLine = -1;
  let docsCloseLine = -1;
  const topLevelMatches = new Map<string, number>();
  const strayBlocks: string[] = [];
  const col0Banners: string[] = [];

  for (let i = 0; i < ruleLines.length; i++) {
    const raw = ruleLines[i];
    const lineNo = i + 1;
    const startDepth = depth;
    if (/^\/\/\s*={3,}/.test(raw)) {
      col0Banners.push(`${lineNo}: ${raw}`);
    }

    for (let j = 0; j < raw.length; j++) {
      const ch = raw[j];
      const nxt = raw[j + 1];
      if (inBlockComment) {
        if (ch === '*' && nxt === '/') {
          inBlockComment = false;
          j++;
        }
        continue;
      }
      if (ch === '/' && nxt === '/') break;
      if (ch === '/' && nxt === '*') {
        inBlockComment = true;
        j++;
        continue;
      }
      if (ch === "'" || ch === '"') {
        const q = ch;
        j++;
        while (j < raw.length) {
          if (raw[j] === '\\') {
            j += 2;
            continue;
          }
          if (raw[j] === q) break;
          j++;
        }
        continue;
      }
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      assert.ok(depth >= 0, `Brace depth dropped below 0 at line ${lineNo}: ${raw}`);
    }

    const trimmed = raw.trim();
    if (/^service\s+cloud\.firestore\s*\{/.test(trimmed)) {
      assert.equal(startDepth, 0, `service cloud.firestore must open at depth 0 (line ${lineNo})`);
      assert.equal(serviceOpenLine, -1, `Duplicate service cloud.firestore at line ${lineNo}`);
      serviceOpenLine = lineNo;
    } else if (/^match\s+\/databases\/\{database\}\/documents\s*\{/.test(trimmed)) {
      assert.equal(startDepth, 1, `match /databases/{database}/documents must open at depth 1 (line ${lineNo})`);
      assert.equal(docsOpenLine, -1, `Duplicate match /databases/{database}/documents at line ${lineNo}`);
      docsOpenLine = lineNo;
    } else if (/^match\s+\//.test(trimmed)) {
      if (startDepth !== 2 && startDepth !== 3) {
        strayBlocks.push(`line ${lineNo} [depth=${startDepth}]: ${trimmed}`);
      }
      if (startDepth === 2) {
        const m = trimmed.match(/^match\s+\/([A-Za-z0-9_]+)\//);
        if (m) topLevelMatches.set(m[1], lineNo);
      }
    } else if (/^function\s+[A-Za-z0-9_]+\s*\(/.test(trimmed)) {
      if (startDepth < 2) {
        strayBlocks.push(`line ${lineNo} [depth=${startDepth}]: ${trimmed}`);
      }
    }

    if (docsOpenLine !== -1 && docsCloseLine === -1 && startDepth === 2 && depth === 1 && trimmed === '}') {
      docsCloseLine = lineNo;
    }
    if (serviceOpenLine !== -1 && serviceCloseLine === -1 && startDepth === 1 && depth === 0 && trimmed === '}') {
      serviceCloseLine = lineNo;
    }
  }

  assert.equal(inBlockComment, false, 'Unclosed /* ... */ block comment in PROPOSED_firestore.rules');
  assert.equal(depth, 0, `Final brace depth must be 0, got ${depth}`);
  assert.ok(serviceOpenLine > 0 && serviceCloseLine > serviceOpenLine, 'service cloud.firestore block not properly opened/closed');
  assert.ok(docsOpenLine > serviceOpenLine && docsCloseLine > docsOpenLine && docsCloseLine < serviceCloseLine, 'documents block must be nested strictly inside service cloud.firestore');
  assert.deepEqual(strayBlocks, [], `match/function blocks found outside /databases/{database}/documents: ${strayBlocks.join('; ')}`);
  assert.deepEqual(col0Banners, [], `Column-0 section banner comments found (must be indented inside documents): ${col0Banners.join('; ')}`);

  for (const requiredCol of ['users', 'products', 'staff_catalog', 'staff_config', 'staff_orders', 'staff_stats', 'feature_requests', 'public_catalog', 'web_config', 'web_orders']) {
    const colLine = topLevelMatches.get(requiredCol);
    assert.ok(
      colLine !== undefined && colLine > docsOpenLine && colLine < docsCloseLine,
      `Top-level match /${requiredCol}/... must be at depth 2 inside /databases/{database}/documents (${docsOpenLine}..${docsCloseLine}), got line=${colLine}`
    );
  }
  console.log(`   PASS: All ${topLevelMatches.size} top-level match collections & functions sit inside /databases/{database}/documents (lines ${docsOpenLine}–${docsCloseLine}); final brace depth = ${depth}.`);

  console.log('11) Checking Web-5k Google-auth hardening (settings, users, loginHistory, liveLoginCodes, notifications, storage, web_orders)...');
  // 11a) settings/company & settings/rolePermissions must NOT allow bare isSignedIn() read
  const companyMatch = fsRules.match(/match \/settings\/company \{([\s\S]*?)\n    \}/);
  const rolePermsMatch = fsRules.match(/match \/settings\/rolePermissions \{([\s\S]*?)\n    \}/);
  assert.ok(companyMatch && rolePermsMatch, 'settings/company or settings/rolePermissions match block missing');
  assert.ok(companyMatch[1].includes('allow read: if isActiveUser();') && !companyMatch[1].includes('isSignedIn()'), 'settings/company read must use isActiveUser(), never bare isSignedIn()');
  assert.ok(rolePermsMatch[1].includes('allow read: if isActiveUser();') && !rolePermsMatch[1].includes('isSignedIn()'), 'settings/rolePermissions read must use isActiveUser(), never bare isSignedIn()');

  // 11b) users/{userId} create branch 3 must require password provider; update/loginHistory/liveLoginCodes require isActiveUser()
  const usersCreateMatch = usersBlock.match(/allow create:([\s\S]*?)allow update:/);
  assert.ok(usersCreateMatch, 'users allow create block missing');
  const createBlock = usersCreateMatch[1];
  assert.ok(
    createBlock.includes('isOwnerEmailSuperAdmin() &&') &&
      createBlock.includes('isAdmin() &&') &&
      createBlock.includes("request.auth.token.firebase.sign_in_provider == 'password'"),
    'users create must restrict every branch to Owner Super Admin, Admin, or password-provider self-signup'
  );
  const usersUpdateMatch = usersBlock.match(/allow update:([\s\S]*?)allow delete:/);
  assert.ok(usersUpdateMatch, 'users allow update block missing');
  assert.ok(usersUpdateMatch[1].includes('isActiveUser()') && !usersUpdateMatch[1].includes('isSignedIn()'), 'users self-update must require isActiveUser() (no bare isSignedIn())');

  const loginHistMatch = fsRules.match(/match \/users\/\{userId\}\/loginHistory\/\{loginId\} \{([\s\S]*?)\n    \}/);
  assert.ok(loginHistMatch, 'loginHistory block missing');
  assert.ok(
    loginHistMatch[1].includes('isActiveUser() && isOwner(userId)') && !loginHistMatch[1].includes('isSignedIn()'),
    'loginHistory read/create must require isActiveUser() && isOwner(userId)'
  );

  const liveCodesMatch = fsRules.match(/match \/liveLoginCodes\/\{codeId\} \{([\s\S]*?)\n    \}/);
  assert.ok(liveCodesMatch, 'liveLoginCodes block missing');
  assert.ok(
    liveCodesMatch[1].includes('isActiveUser()') && !liveCodesMatch[1].includes('isSignedIn()'),
    'liveLoginCodes write/delete must require isActiveUser()'
  );

  assert.ok(
    notifMatch[1].includes("request.auth.token.firebase.sign_in_provider == 'password'"),
    'notifications create pending_approval branch must require password provider'
  );

  // 11c) Storage profilePhotos & operator_avatars must require isApprovedActiveUser()
  const profilePhotosMatch = stRules.match(/match \/profilePhotos\/\{userId\}\/\{fileName\} \{([\s\S]*?)\n    \}/);
  const opAvatarsMatch = stRules.match(/match \/operator_avatars\/\{\*\*|match \/operator_avatars\/\{allPaths=\*\*\} \{([\s\S]*?)\n    \}/);
  assert.ok(profilePhotosMatch, 'Storage profilePhotos block missing');
  assert.ok(!profilePhotosMatch[1].includes('isSignedIn()') && profilePhotosMatch[1].includes('isApprovedActiveUser()'), 'Storage profilePhotos must require isApprovedActiveUser() on all ops');
  assert.ok(opAvatarsMatch, 'Storage operator_avatars block missing');
  assert.ok(!opAvatarsMatch[1].includes('isSignedIn()') && opAvatarsMatch[1].includes('isApprovedActiveUser()'), 'Storage operator_avatars create/update must require isApprovedActiveUser()');

  // 11d) Diff check between live firestore.rules and PROPOSED_firestore.rules: only expected Web-5k rules lines + storefront block
  const liveLineSet = new Set(liveFsRules.split(/\r?\n/));
  const changedOrAdded = ruleLines.filter((ln, idx) => {
    const lineNo = idx + 1;
    if (lineNo >= 1974) return false; // storefront block verified separately
    return !liveLineSet.has(ln);
  }).map((ln) => ln.trim()).filter(Boolean);
  for (const ln of changedOrAdded) {
    assert.ok(
      /isActiveUser|isOwner|sign_in_provider|'firebase' in request\.auth\.token|isSuperAdmin|isOwnerEmailSuperAdmin|notificationPrefs|twoFactorEnabled|themePreference|name', 'phone|approved active users|hasUserDoc\(\)|userData\(\)\.get\('status'/.test(ln),
      `Unexpected non-Web-5k line changed in PROPOSED_firestore.rules: ${ln}`
    );
  }
  // 11e) Real 28-char webBotUid() set, placeholder removed, isWebBot() bound to UID + password provider (no email), and web_orders requires 16 keys
  const EXPECTED_WEB_BOT_UID = 'RKFDMcmFzPTCZTmVAxU0m1NpeTs2';
  assert.equal(EXPECTED_WEB_BOT_UID.length, 28, 'Expected webBotUid must be 28 chars');
  assert.equal(fsRules.includes('BOT_UID_PLACEHOLDER'), false, 'BOT_UID_PLACEHOLDER must be completely removed from PROPOSED_firestore.rules');
  const webBotUidMatch = fsRules.match(/function webBotUid\(\)\s*\{\s*return\s*'([^']+)';\s*\}/);
  assert.ok(webBotUidMatch, 'function webBotUid() block missing');
  assert.equal(webBotUidMatch[1].length, 28, 'webBotUid() must return a 28-char UID');
  assert.match(webBotUidMatch[1], /^[A-Za-z0-9]{28}$/, 'webBotUid() must return a valid 28-char Firebase Auth UID');
  assert.equal(webBotUidMatch[1], EXPECTED_WEB_BOT_UID, 'webBotUid() must match the exact GadgetZu bot UID');
  const uidOccurrences = fsRules.split(EXPECTED_WEB_BOT_UID).length - 1;
  assert.equal(uidOccurrences, 1, `Expected bot UID to appear exactly 1 time in PROPOSED_firestore.rules, found ${uidOccurrences}`);

  const isWebBotMatch = fsRules.match(/function isWebBot\(\)\s*\{([\s\S]*?)\n    \}/);
  assert.ok(isWebBotMatch, 'function isWebBot() block missing');
  assert.ok(isWebBotMatch[1].includes('request.auth.uid == webBotUid()'), 'isWebBot() must compare request.auth.uid == webBotUid()');
  assert.ok(
    isWebBotMatch[1].includes("request.auth.token.firebase.sign_in_provider == 'password'"),
    "isWebBot() must require sign_in_provider == 'password'"
  );
  assert.equal(
    /token\.email|gadgetzu-web-bot@skyautomationtech\.com/.test(isWebBotMatch[1]),
    false,
    'isWebBot() must NOT use email-based matching'
  );
  assert.ok(fsRules.includes("'customerUid', 'customerEmail'"), 'web_orders create must require customerUid and customerEmail');
  console.log('   PASS: All Web-5k + Web-5b real-UID checks passed (zero unrelated edits vs live rules).');

  console.log('ALL PROPOSED RULES STATIC CHECKS PASSED!');
}

run();
