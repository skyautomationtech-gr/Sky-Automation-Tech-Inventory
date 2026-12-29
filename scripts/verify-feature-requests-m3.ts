/**
 * Verification script for Feature M3 (Staff Feature Requests & Feedback).
 * Tests:
 *  - Filter counts (all/new/in_review/done/rejected)
 *  - Status, type, and search filtering
 *  - Local newest-first sorting (no Firestore orderBy)
 *  - Update payload strictly allows ONLY permitted keys (+ repliedAt only when reply non-empty)
 *  - Local cache patch on save (zero extra read)
 *  - 5-minute session cache TTL check
 *  - 15-second refresh cooldown guard
 *  - Zero onSnapshot / zero orderBy in featureRequestsDb.ts & FeatureRequestsInbox.tsx
 *  - Admin/Super Admin only sidebar visibility under People & CRM
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  FEATURE_REQUESTS_CACHE_TTL_MS,
  FEATURE_REQUESTS_LIMIT,
  FEATURE_REQUESTS_REFRESH_COOLDOWN_MS,
  FEATURE_REQUEST_ALLOWED_UPDATE_KEYS,
  applyLocalFeatureRequestPatch,
  buildFeatureRequestUpdatePayload,
  computeFeatureRequestCounts,
  createFeatureRequestSessionCache,
  filterFeatureRequests,
  getFeatureRequestRefreshCooldownRemainingMs,
  isFeatureRequestCacheFresh,
  isValidFeatureRequestId,
  sortFeatureRequestsNewestFirst,
} from '../src/utils/featureRequests';
import { buildSidebarGroups } from '../src/navigation/sidebarConfig';
import type { FeatureRequest, UserProfile } from '../src/types';

function readText(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function run() {
  const sample: FeatureRequest[] = [
    {
      id: 'aaaa1111bbbb2222cccc',
      type: 'feature',
      title: 'Export CSV Summary',
      description: 'Need CSV export for daily orders.',
      createdBy: 'u1',
      createdByName: 'Rahim Mia',
      createdByEmail: 'rahim@example.com',
      createdByRole: 'staff',
      createdAt: 1000,
      status: 'new',
    },
    {
      id: 'dddd3333eeee4444ffff',
      type: 'bug',
      title: 'Discount field crash',
      description: 'App freezes on negative discount.',
      createdBy: 'u2',
      createdByName: 'Karim Uddin',
      createdByEmail: 'karim@example.com',
      createdByRole: 'manager',
      createdAt: 3000,
      status: 'in_review',
    },
    {
      id: 'gggg5555hhhh6666iiii',
      type: 'suggestion',
      title: 'Faster search shortcut',
      description: 'Add keyboard shortcut / for search.',
      createdBy: 'u3',
      createdByName: 'Nadia Islam',
      createdByEmail: 'nadia@example.com',
      createdByRole: 'staff',
      createdAt: 2000,
      status: 'done',
      adminReply: 'Added in latest build',
      repliedAt: 2500,
    },
    {
      id: 'jjjj7777kkkk8888llll',
      type: 'feature',
      title: 'Sound alert on login',
      description: 'Play beep on login.',
      createdBy: 'u1',
      createdByName: 'Rahim Mia',
      createdByEmail: 'rahim@example.com',
      createdByRole: 'staff',
      createdAt: 500,
      status: 'rejected',
    },
  ];

  console.log('1) Checking ID validation & local newest-first sorting...');
  assert.equal(isValidFeatureRequestId('abcde12345fghij67890'), true);
  assert.equal(isValidFeatureRequestId('ABCDE12345fghij67890'), false);
  assert.equal(isValidFeatureRequestId('too-short'), false);
  const sorted = sortFeatureRequestsNewestFirst(sample);
  assert.deepEqual(
    sorted.map((r) => r.createdAt),
    [3000, 2000, 1000, 500],
    'Items must sort newest-first locally'
  );
  console.log('   PASS: Local newest-first sort & ID format verified.');

  console.log('2) Checking filter counts and status/type/search filters...');
  const counts = computeFeatureRequestCounts(sample);
  assert.deepEqual(counts, {
    all: 4,
    new: 1,
    in_review: 1,
    done: 1,
    rejected: 1,
  });
  assert.equal(filterFeatureRequests(sample, { status: 'new' }).length, 1);
  assert.equal(filterFeatureRequests(sample, { type: 'feature' }).length, 2);
  assert.equal(filterFeatureRequests(sample, { search: 'rahim' }).length, 2);
  assert.equal(filterFeatureRequests(sample, { search: 'discount' }).length, 1);
  assert.equal(filterFeatureRequests(sample, { status: 'rejected', type: 'bug' }).length, 0);
  console.log('   PASS: Filter counts & multi-criteria filtering verified.');

  console.log('3) Checking update payload strictly contains only allowed keys...');
  const nowMs = 1730000000000;
  const payloadWithReply = buildFeatureRequestUpdatePayload({
    status: 'done',
    adminReply: '  Fixed now!  ',
    updatedBy: 'admin_uid_1',
    nowMs,
  });
  const allowedSet = new Set<string>(FEATURE_REQUEST_ALLOWED_UPDATE_KEYS);
  assert.ok(Object.keys(payloadWithReply).every((k) => allowedSet.has(k)), 'Unexpected key in payloadWithReply');
  assert.equal(payloadWithReply.status, 'done');
  assert.equal(payloadWithReply.adminReply, 'Fixed now!');
  assert.equal(payloadWithReply.repliedAt, nowMs);
  assert.equal(payloadWithReply.updatedAt, nowMs);
  assert.equal(payloadWithReply.updatedBy, 'admin_uid_1');

  const payloadNoReply = buildFeatureRequestUpdatePayload({
    status: 'in_review',
    adminReply: '   ',
    updatedBy: 'admin_uid_1',
    nowMs,
  });
  assert.ok(Object.keys(payloadNoReply).every((k) => allowedSet.has(k)), 'Unexpected key in payloadNoReply');
  assert.equal('repliedAt' in payloadNoReply, false, 'repliedAt must be omitted when reply is blank');

  assert.throws(
    () =>
      buildFeatureRequestUpdatePayload({
        status: 'in_review',
        adminReply: 'a'.repeat(1001),
        updatedBy: 'admin_uid_1',
        nowMs,
      }),
    'Must reject adminReply > 1000 chars'
  );
  console.log('   PASS: Save payload strictly enforces allowed keys & repliedAt rule.');

  console.log('4) Checking local cache patch on save (zero extra read)...');
  const patched = applyLocalFeatureRequestPatch(sorted, sample[0].id, payloadWithReply);
  assert.ok(patched);
  const updatedRow = patched!.find((r) => r.id === sample[0].id)!;
  assert.equal(updatedRow.status, 'done');
  assert.equal(updatedRow.adminReply, 'Fixed now!');
  assert.equal(updatedRow.repliedAt, nowMs);
  assert.equal(updatedRow.updatedBy, 'admin_uid_1');
  assert.equal(sample[0].status, 'new', 'Original array must not be mutated');
  console.log('   PASS: Local cache row patch verified.');

  console.log('5) Checking 5-minute session cache TTL & 15-second refresh guard...');
  const cache = createFeatureRequestSessionCache();
  assert.equal(isFeatureRequestCacheFresh(cache, 1000), false);
  cache.items = sorted;
  cache.fetchedAt = 10_000;
  cache.lastManualRefreshAt = 10_000;
  assert.equal(FEATURE_REQUESTS_CACHE_TTL_MS, 5 * 60 * 1000);
  assert.equal(FEATURE_REQUESTS_REFRESH_COOLDOWN_MS, 15 * 1000);
  assert.equal(FEATURE_REQUESTS_LIMIT, 100);
  assert.equal(isFeatureRequestCacheFresh(cache, 10_000 + 5 * 60 * 1000 - 1), true);
  assert.equal(isFeatureRequestCacheFresh(cache, 10_000 + 5 * 60 * 1000), false);
  assert.equal(getFeatureRequestRefreshCooldownRemainingMs(10_000, 10_000 + 14_000), 1_000);
  assert.equal(getFeatureRequestRefreshCooldownRemainingMs(10_000, 10_000 + 15_000), 0);
  console.log('   PASS: 5-min session cache & 15s refresh cooldown verified.');

  console.log('6) Checking zero onSnapshot & zero orderBy in M3 data/UI modules...');
  const stripComments = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const dbSrc = stripComments(readText('src/firebase/featureRequestsDb.ts'));
  const uiSrc = stripComments(readText('src/components/FeatureRequestsInbox.tsx'));
  assert.ok(!dbSrc.includes('onSnapshot'), 'featureRequestsDb.ts must NOT use onSnapshot');
  assert.ok(!uiSrc.includes('onSnapshot'), 'FeatureRequestsInbox.tsx must NOT use onSnapshot');
  assert.ok(!/\borderBy\s*\(/.test(dbSrc), 'featureRequestsDb.ts must NOT call orderBy()');
  assert.ok(dbSrc.includes('limit(FEATURE_REQUESTS_LIMIT)'), 'featureRequestsDb.ts must cap reads with limit(100)');
  console.log('   PASS: Zero onSnapshot, zero orderBy, limit(100) enforced.');

  console.log('7) Checking sidebar visibility (Admin & Super Admin only, inside People & CRM)...');
  const makeUser = (role: UserProfile['role']): UserProfile => ({
    id: `uid_${role}`,
    email: `${role}@example.com`,
    name: role,
    role,
    subBrandAccess: ['GZ'],
    active: true,
    status: 'approved',
  });
  for (const [role, expected] of [
    ['superadmin', true],
    ['admin', true],
    ['manager', false],
    ['staff', false],
  ] as const) {
    const groups = buildSidebarGroups({ user: makeUser(role as UserProfile['role']) });
    const crmGroup = groups.find((g) => g.id === 'crm');
    const hasRequests = Boolean(crmGroup?.items.some((it) => it.tab === 'feature_requests' && it.label === 'Requests'));
    assert.equal(hasRequests, expected, `Sidebar Requests visibility mismatch for role=${role}`);
  }
  console.log('   PASS: Requests sidebar item shown only for Admin & Super Admin under People & CRM.');

  console.log('ALL M3 FEATURE REQUESTS TESTS PASSED!');
}

run();
