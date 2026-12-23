import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Polyfill browser localStorage for localStore in Node offline tests
const memStorage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
  setItem: (k: string, v: string) => {
    memStorage.set(k, String(v));
  },
  removeItem: (k: string) => {
    memStorage.delete(k);
  },
  clear: () => {
    memStorage.clear();
  },
};

import {
  DEFAULT_ROLE_PERMISSIONS,
  hasPermission,
  mergeWithDefaultRolePermissions,
} from '../src/preOrders/constants';
import { buildSidebarGroups } from '../src/navigation/sidebarConfig';
import {
  HR_REVIEW_INDEX_MAX,
  HR_REVIEW_SNIPPET_MAX,
  HR_REVIEW_TTL_MS,
  buildHrReviewSnippet,
  calculateContractMonths,
  calculateTenureLabel,
  canViewerSeeHrReviews,
  computeHrDashboardMetrics,
  computeHrDashboardReviewStats,
  filterHrStaffList,
  formatHrId,
  formatReviewExpiryLabel,
  getActiveReviewIndex,
  getEffectiveHrStatus,
  getHrReviewType,
  getProfileRatingSummary,
  pruneAndAppendReviewIndex,
  validateHrReviewInput,
  validateHrStaffInput,
} from '../src/hr/hrCalculations';
import {
  HR_STAFF_QUERY_LIMIT,
  createHrStaff,
  getHrStaffList,
  invalidateHrStaffCache,
  setHrDbTestAdapter,
  updateHrStaff,
} from '../src/firebase/hrDb';
import {
  HR_REVIEWS_PAGE_LIMIT,
  addHrStaffReview,
  getHrReviewsPage,
  invalidateHrReviewsCache,
  setHrReviewsTestAdapter,
} from '../src/firebase/hrReviewsDb';
import type { HrReview, HrReviewIndexEntry, HrStaffProfile, UserProfile } from '../src/types';

function makeUser(overrides: Partial<UserProfile>): UserProfile {
  return {
    id: overrides.id || 'u_test',
    name: overrides.name || 'Test User',
    email: overrides.email || 'test@example.com',
    role: overrides.role || 'admin',
    active: true,
    ...overrides,
  } as UserProfile;
}

async function run() {
  // 1. Permissions & RBAC lock checks
  assert.equal(DEFAULT_ROLE_PERMISSIONS.admin.hrView, true);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.admin.hrReview, true);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.admin.hrManage, false);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.manager?.hrView, false);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.staff.hrView, false);

  const superAdmin = makeUser({ id: 'sa_1', name: 'Super Boss', role: 'superadmin' });
  const adminWithTamperedOverride = makeUser({
    id: 'adm_1',
    name: 'Reviewer Admin',
    role: 'admin',
    permissionOverrides: { hrManage: true },
  });
  const linkedHrUser = makeUser({
    id: 'u_linked_hr',
    name: 'Ayesha Rahman',
    role: 'admin',
  });
  const staffNoHr = makeUser({ id: 'stf_1', role: 'staff' });

  const tamperedRolePerms = mergeWithDefaultRolePermissions({
    admin: { hrView: true, hrManage: true, hrReview: true } as any,
    staff: { hrView: false, hrManage: true } as any,
  });

  assert.equal(tamperedRolePerms.admin.hrManage, false, 'mergeWithDefaultRolePermissions must lock hrManage false for admin');
  assert.equal(tamperedRolePerms.staff.hrManage, false, 'mergeWithDefaultRolePermissions must lock hrManage false for staff');

  assert.equal(hasPermission(superAdmin, tamperedRolePerms, 'hrManage'), true);
  assert.equal(hasPermission(superAdmin, tamperedRolePerms, 'hrView'), true);
  assert.equal(hasPermission(adminWithTamperedOverride, tamperedRolePerms, 'hrView'), true);
  assert.equal(hasPermission(adminWithTamperedOverride, tamperedRolePerms, 'hrReview'), true);
  assert.equal(hasPermission(adminWithTamperedOverride, tamperedRolePerms, 'hrManage'), false, 'Admin must NEVER get hrManage');
  assert.equal(hasPermission(staffNoHr, tamperedRolePerms, 'hrView'), false);

  // Sidebar visibility under People & CRM
  const adminGroups = buildSidebarGroups({ user: adminWithTamperedOverride, rolePermissions: tamperedRolePerms });
  const adminCrm = adminGroups.find((g) => g.id === 'crm');
  assert.ok(adminCrm?.items.some((i) => i.tab === 'hr' && i.label === 'HR Management'));

  const staffGroups = buildSidebarGroups({ user: staffNoHr, rolePermissions: tamperedRolePerms });
  const staffCrm = staffGroups.find((g) => g.id === 'crm');
  assert.ok(!staffCrm?.items.some((i) => i.tab === 'hr'));

  // 2. Date, contract, tenure & browser-computed "Contract Expired" checks (Asia/Dhaka)
  assert.equal(calculateContractMonths('2026-01-01', '2027-01-01'), 12);
  assert.equal(calculateContractMonths('2026-01-01', '2026-07-01'), 6);
  assert.equal(calculateContractMonths('2026-07-01', '2026-07-01'), 0);
  assert.equal(calculateTenureLabel('2025-09-23', '2026-12-23'), '1 year 3 months');

  const todayDhaka = '2026-12-23';
  const sampleStaff: HrStaffProfile[] = [
    {
      id: 'doc_1',
      hrId: 'HR-0001',
      fullName: 'Ayesha Rahman',
      phone: '01711000001',
      joiningDate: '2025-09-23',
      contractStartDate: '2026-01-01',
      contractEndDate: '2027-01-10', // ends in 18 days
      contractMonths: 12.3,
      status: 'Active',
      linkedUserUid: 'u_linked_hr',
      linkedUserName: 'Ayesha Rahman',
      createdAt: 1000,
      updatedAt: 1000,
    },
    {
      id: 'doc_2',
      hrId: 'HR-0002',
      fullName: 'Kamrul Hasan',
      phone: '01711000002',
      joiningDate: '2024-05-01',
      contractStartDate: '2025-12-01',
      contractEndDate: '2026-12-01', // expired before today
      contractMonths: 12,
      status: 'Active', // stored Active, computed Contract Expired
      createdAt: 2000,
      updatedAt: 2000,
    },
    {
      id: 'doc_3',
      hrId: 'HR-0003',
      fullName: 'Nusrat Jahan',
      phone: '01711000003',
      joiningDate: '2025-01-15',
      contractStartDate: '2025-01-15',
      contractEndDate: '2026-06-15',
      contractMonths: 17,
      status: 'Inactive',
      createdAt: 3000,
      updatedAt: 3000,
    },
    {
      id: 'doc_4',
      hrId: 'HR-0004',
      fullName: 'Tanvir Ahmed',
      phone: '01711000004',
      joiningDate: '2025-06-01',
      contractStartDate: '2026-01-01',
      contractEndDate: '2027-06-01',
      contractMonths: 17,
      status: 'Suspended',
      createdAt: 4000,
      updatedAt: 4000,
    },
  ];

  assert.equal(getEffectiveHrStatus(sampleStaff[0], todayDhaka), 'Active');
  assert.equal(getEffectiveHrStatus(sampleStaff[1], todayDhaka), 'Contract Expired');
  assert.equal(getEffectiveHrStatus(sampleStaff[2], todayDhaka), 'Inactive');
  assert.equal(getEffectiveHrStatus(sampleStaff[3], todayDhaka), 'Suspended');

  const metrics = computeHrDashboardMetrics(sampleStaff, todayDhaka);
  assert.deepEqual(metrics, {
    total: 4,
    active: 1,
    inactive: 1,
    contractExpired: 1,
    suspended: 1,
    endingWithin30Days: 1,
  });

  // Client-side search & filter
  assert.equal(filterHrStaffList(sampleStaff, { search: 'HR-0002', todayIso: todayDhaka }).length, 1);
  assert.equal(filterHrStaffList(sampleStaff, { search: '+8801711000001', todayIso: todayDhaka }).length, 1);
  assert.equal(filterHrStaffList(sampleStaff, { statusFilter: 'Contract Expired', todayIso: todayDhaka }).length, 1);
  assert.equal(filterHrStaffList(sampleStaff, { statusFilter: 'ending_30', todayIso: todayDhaka }).length, 1);

  // Validation guards (phone uniqueness, dates, base64, sensitive keys)
  assert.equal(
    validateHrStaffInput(
      {
        fullName: 'Duplicate Phone',
        phone: '+8801711000001',
        joiningDate: '2026-01-01',
        contractStartDate: '2026-01-01',
        contractEndDate: '2027-01-01',
        status: 'Active',
      },
      sampleStaff
    ).valid,
    false
  );
  assert.equal(
    validateHrStaffInput(
      {
        fullName: 'Bad Dates',
        phone: '01811000099',
        joiningDate: '2026-01-01',
        contractStartDate: '2026-06-01',
        contractEndDate: '2026-05-01',
        status: 'Active',
      },
      sampleStaff
    ).valid,
    false
  );
  assert.equal(
    validateHrStaffInput(
      {
        fullName: 'Bad Field',
        phone: '01811000099',
        joiningDate: '2026-01-01',
        contractStartDate: '2026-01-01',
        contractEndDate: '2027-01-01',
        status: 'Active',
        salary: 50000,
      } as any,
      sampleStaff
    ).valid,
    false
  );

  // 3. Offline mocked hrDb read/write/cache behavior
  invalidateHrStaffCache();
  let fetchCalls = 0;
  let lastLimitUsed = 0;
  let txnCreateCalls = 0;
  let updateDocCalls = 0;
  let counterSeq = 1;
  const mockStore: HrStaffProfile[] = [...sampleStaff.slice(0, 1)];

  setHrDbTestAdapter({
    async fetchHrStaffList(limitCount: number) {
      fetchCalls += 1;
      lastLimitUsed = limitCount;
      return [...mockStore];
    },
    async createHrStaffWithTransaction(payload) {
      txnCreateCalls += 1;
      assert.equal((payload as any).salary, undefined, 'Sensitive fields must never reach DB');
      assert.notEqual((payload as any).status, 'Contract Expired');
      const hrId = formatHrId(counterSeq++);
      const created: HrStaffProfile = {
        ...payload,
        id: `hr_doc_${txnCreateCalls}`,
        hrId,
      };
      mockStore.push(created);
      return created;
    },
    async updateHrStaffDoc(id, patch) {
      updateDocCalls += 1;
      const idx = mockStore.findIndex((x) => x.id === id);
      assert.ok(idx >= 0);
      mockStore[idx] = { ...mockStore[idx], ...patch };
    },
  });

  // Cold open: 1 query with limit <= 100
  const firstLoad = await getHrStaffList(false);
  assert.equal(fetchCalls, 1);
  assert.equal(lastLimitUsed, HR_STAFF_QUERY_LIMIT);
  assert.ok(lastLimitUsed <= 100);
  assert.equal(firstLoad.length, 1);

  // Re-open within 15m: 0 reads
  const secondLoad = await getHrStaffList(false);
  assert.equal(fetchCalls, 1, 'Re-open within 15m must hit cache with 0 reads');
  assert.equal(secondLoad.length, 1);

  // Admin cannot create or edit HR profile
  await assert.rejects(
    () =>
      createHrStaff(
        {
          fullName: 'Blocked Admin Save',
          phone: '01911223344',
          joiningDate: '2026-12-01',
          contractStartDate: '2026-12-01',
          contractEndDate: '2027-12-01',
          status: 'Active',
        },
        adminWithTamperedOverride
      ),
    /Only Super Admin/
  );
  assert.equal(txnCreateCalls, 0);

  await assert.rejects(
    () =>
      updateHrStaff(
        'doc_1',
        {
          fullName: 'Blocked Admin Edit',
          phone: '01711000001',
          joiningDate: '2025-09-23',
          contractStartDate: '2026-01-01',
          contractEndDate: '2027-01-10',
          status: 'Inactive',
        },
        adminWithTamperedOverride
      ),
    /Only Super Admin/
  );
  assert.equal(updateDocCalls, 0);

  // Super Admin creates HR profile -> 1 transaction, updates cache in place (0 re-fetches)
  const createdProfile = await createHrStaff(
    {
      fullName: 'Sadia Islam',
      photoUrl: 'https://ik.imagekit.io/demo/profiles/sadia.webp',
      phone: '01911223344',
      email: 'sadia@example.com',
      joiningDate: '2026-12-01',
      contractStartDate: '2026-12-01',
      contractEndDate: '2027-12-01',
      status: 'Active',
    },
    superAdmin
  );
  assert.equal(txnCreateCalls, 1);
  assert.equal(createdProfile.hrId, 'HR-0001');
  const afterCreateCached = await getHrStaffList(false);
  assert.equal(fetchCalls, 1, 'Post-create list read must use updated cache (0 re-fetch reads)');
  assert.equal(afterCreateCached.length, 2);

  // Super Admin edits HR profile -> 1 update write, updates cache in place (0 re-fetches)
  const editedProfile = await updateHrStaff(
    createdProfile.id,
    {
      fullName: 'Sadia Islam Chowdhury',
      photoUrl: 'https://ik.imagekit.io/demo/profiles/sadia.webp',
      phone: '01911223344',
      email: 'sadia@example.com',
      joiningDate: '2026-12-01',
      contractStartDate: '2026-12-01',
      contractEndDate: '2027-12-01',
      status: 'Inactive',
    },
    superAdmin
  );
  assert.equal(updateDocCalls, 1);
  assert.equal(editedProfile.status, 'Inactive');
  const afterEditCached = await getHrStaffList(false);
  assert.equal(fetchCalls, 1, 'Post-edit list read must use updated cache (0 re-fetch reads)');
  assert.equal(
    afterEditCached.find((x) => x.id === createdProfile.id)?.fullName,
    'Sadia Islam Chowdhury'
  );

  // 4. HR Management Part 2: Pure Review Calculations, Expiry, Snippets, Privacy & Dashboard 0-Read Stats
  assert.equal(getHrReviewType(5), 'good');
  assert.equal(getHrReviewType(4), 'good');
  assert.equal(getHrReviewType(3), 'mixed');
  assert.equal(getHrReviewType(2), 'bad');
  assert.equal(getHrReviewType(1), 'bad');

  const longText = 'A'.repeat(120);
  const snippet = buildHrReviewSnippet({ goodPoints: longText });
  assert.ok(snippet.length <= HR_REVIEW_SNIPPET_MAX, 'Review snippet must be capped at 80 characters');
  assert.ok(snippet.endsWith('…'));

  const baseNowMs = Date.UTC(2026, 11, 23, 6, 0, 0);
  assert.equal(formatReviewExpiryLabel(baseNowMs + 5 * 86400 * 1000, baseNowMs), 'Expires in 5 days');
  assert.equal(formatReviewExpiryLabel(baseNowMs - 1000, baseNowMs), 'Expired');

  // Index pruning & cap at 40 entries
  const expiredEntry: HrReviewIndexEntry = {
    id: 'rev_expired',
    rating: 2,
    type: 'bad',
    reviewerName: 'Old Admin',
    dateMs: baseNowMs - 45 * 86400 * 1000,
    expiresAtMs: baseNowMs - 5 * 86400 * 1000,
    snippet: 'Expired review',
  };
  const manyActive: HrReviewIndexEntry[] = Array.from({ length: 42 }, (_, idx) => ({
    id: `rev_${idx}`,
    rating: (idx % 5) + 1,
    type: getHrReviewType((idx % 5) + 1),
    reviewerName: 'Reviewer',
    dateMs: baseNowMs - idx * 60_000,
    expiresAtMs: baseNowMs + HR_REVIEW_TTL_MS - idx * 60_000,
    snippet: `Review #${idx}`,
  }));
  const pruned = pruneAndAppendReviewIndex([expiredEntry, ...manyActive.slice(1)], manyActive[0], baseNowMs);
  assert.ok(!pruned.some((r) => r.id === 'rev_expired'), 'Expired entries must be pruned');
  assert.equal(pruned.length, HR_REVIEW_INDEX_MAX, 'reviewIndex must never exceed 40 entries');

  // Self-review & self-read privacy enforcement
  assert.equal(canViewerSeeHrReviews(sampleStaff[0], 'u_linked_hr'), false, 'Linked HR user must NEVER see their own reviews');
  assert.equal(canViewerSeeHrReviews(sampleStaff[0], 'adm_1'), true);
  assert.equal(
    validateHrReviewInput(
      { rating: 5, goodPoints: 'Self praise', badPoints: '', improvement: '', description: '' },
      sampleStaff[0],
      'u_linked_hr'
    ).valid,
    false,
    'Self-review must fail validation'
  );
  assert.equal(
    validateHrReviewInput(
      { rating: 4, goodPoints: '', badPoints: '', improvement: '', description: '' },
      sampleStaff[0],
      'adm_1'
    ).valid,
    false,
    'At least one text field is required'
  );
  assert.equal(
    validateHrReviewInput(
      { rating: 5, goodPoints: 'Clean handover', badPoints: '', improvement: '', description: '', salary: 1000 } as any,
      sampleStaff[0],
      'adm_1'
    ).valid,
    false,
    'Sensitive fields must fail review validation'
  );

  // Dashboard 0-read stats & card rating summaries filter expired entries and exclude self-linked profile
  const doc1Active1: HrReviewIndexEntry = {
    id: 'r_active_1',
    rating: 5,
    type: 'good',
    reviewerName: 'Reviewer Admin',
    dateMs: baseNowMs - 1000,
    expiresAtMs: baseNowMs + 39 * 86400 * 1000,
    snippet: 'Fast dispatch execution',
  };
  const doc1Expired: HrReviewIndexEntry = {
    id: 'r_expired_hidden',
    rating: 1,
    type: 'bad',
    reviewerName: 'Reviewer Admin',
    dateMs: baseNowMs - 41 * 86400 * 1000,
    expiresAtMs: baseNowMs - 86400 * 1000,
    snippet: 'Should be hidden immediately after 40 days',
  };
  const doc2Active: HrReviewIndexEntry = {
    id: 'r_active_2',
    rating: 3,
    type: 'mixed',
    reviewerName: 'Super Boss',
    dateMs: baseNowMs - 5000,
    expiresAtMs: baseNowMs + 38 * 86400 * 1000,
    snippet: 'Good speed, needs follow-up note',
  };

  const staffWithReviews: HrStaffProfile[] = [
    { ...sampleStaff[0], reviewIndex: [doc1Active1, doc1Expired] },
    { ...sampleStaff[1], reviewIndex: [doc2Active] },
  ];

  assert.equal(getActiveReviewIndex(staffWithReviews[0], 'adm_1', baseNowMs).length, 1);
  const doc1Summary = getProfileRatingSummary(staffWithReviews[0], 'adm_1', baseNowMs);
  assert.equal(doc1Summary.activeCount, 1);
  assert.equal(doc1Summary.averageRating, 5);
  assert.equal(doc1Summary.goodCount, 1);

  // Linked user sees 0 reviews on their own card summary
  const selfSummary = getProfileRatingSummary(staffWithReviews[0], 'u_linked_hr', baseNowMs);
  assert.equal(selfSummary.activeCount, 0);
  assert.equal(selfSummary.averageRating, null);

  // Dashboard totals for admin viewer vs linked HR user
  const adminDashReviews = computeHrDashboardReviewStats(staffWithReviews, 'adm_1', baseNowMs, 10);
  assert.equal(adminDashReviews.totalActiveReviews, 2);
  assert.equal(adminDashReviews.recentReviews.length, 2);
  assert.equal(adminDashReviews.recentReviews[0].id, 'r_active_1');

  const linkedUserDashReviews = computeHrDashboardReviewStats(staffWithReviews, 'u_linked_hr', baseNowMs, 10);
  assert.equal(linkedUserDashReviews.totalActiveReviews, 1, 'Linked user dashboard must exclude their own HR reviews');
  assert.equal(linkedUserDashReviews.recentReviews[0].hrDocId, 'doc_2');

  // 5. Offline mocked hrReviewsDb: 1 txn add, 0 extra dashboard/list reads, 1 bounded query <= 20, 2m cache, 40-day filter
  invalidateHrReviewsCache();
  let reviewQueryCount = 0;
  let lastReviewLimit = 0;
  let lastReviewCursorUsed: unknown = null;
  let reviewTxnCount = 0;
  const mockReviewsByHr = new Map<string, HrReview[]>([
    [
      'doc_1',
      [
        {
          id: 'rev_old_unpruned_ttl',
          hrDocId: 'doc_1',
          goodPoints: 'Old expired doc still awaiting Firestore background TTL cleanup',
          badPoints: '',
          improvement: '',
          description: '',
          rating: 1,
          reviewerUid: 'sa_1',
          reviewerName: 'Super Boss',
          reviewDate: '2026-11-01',
          createdAtMs: baseNowMs - 42 * 86400 * 1000,
          expiresAtMs: baseNowMs - 2 * 86400 * 1000, // >40 days old!
        },
        {
          id: 'rev_page_1',
          hrDocId: 'doc_1',
          goodPoints: 'Always on time',
          badPoints: '',
          improvement: 'Share tracking links earlier',
          description: '',
          rating: 5,
          reviewerUid: 'sa_1',
          reviewerName: 'Super Boss',
          reviewDate: '2026-12-20',
          createdAtMs: baseNowMs - 3 * 86400 * 1000,
          expiresAtMs: baseNowMs + 37 * 86400 * 1000,
        },
      ],
    ],
  ]);

  setHrReviewsTestAdapter({
    async fetchReviewsPage({ hrDocId, pageLimit, cursor }) {
      reviewQueryCount += 1;
      lastReviewLimit = pageLimit;
      lastReviewCursorUsed = cursor;
      const list = [...(mockReviewsByHr.get(hrDocId) || [])].sort(
        (a, b) => b.createdAtMs - a.createdAtMs
      );
      if (cursor === 'cursor_page_2') {
        return {
          items: [
            {
              id: 'rev_page_2',
              hrDocId,
              goodPoints: 'Handled peak shift smoothly',
              badPoints: '',
              improvement: '',
              description: '',
              rating: 4,
              reviewerUid: 'adm_1',
              reviewerName: 'Reviewer Admin',
              reviewDate: '2026-12-10',
              createdAtMs: baseNowMs - 13 * 86400 * 1000,
              expiresAtMs: baseNowMs + 27 * 86400 * 1000,
            },
          ],
          cursor: null,
          hasMore: false,
        };
      }
      return {
        items: list.slice(0, pageLimit),
        cursor: 'cursor_page_2',
        hasMore: true,
      };
    },
    async createReviewTransaction({ hrDocId, reviewPayload, nowMs }) {
      reviewTxnCount += 1;
      const staffIdx = mockStore.findIndex((s) => s.id === hrDocId);
      assert.ok(staffIdx >= 0);
      assert.notEqual(mockStore[staffIdx].linkedUserUid, reviewPayload.reviewerUid);

      const newReview: HrReview = {
        id: `rev_txn_${reviewTxnCount}`,
        hrDocId,
        goodPoints: reviewPayload.goodPoints,
        badPoints: reviewPayload.badPoints,
        improvement: reviewPayload.improvement,
        description: reviewPayload.description,
        rating: reviewPayload.rating,
        reviewerUid: reviewPayload.reviewerUid,
        reviewerName: reviewPayload.reviewerName,
        reviewDate: reviewPayload.reviewDate,
        createdAtMs: nowMs,
        expiresAtMs: reviewPayload.expiresAtMs,
      };

      const prevList = mockReviewsByHr.get(hrDocId) || [];
      mockReviewsByHr.set(hrDocId, [newReview, ...prevList]);

      const entry: HrReviewIndexEntry = {
        id: newReview.id,
        rating: newReview.rating,
        type: getHrReviewType(newReview.rating),
        reviewerName: newReview.reviewerName,
        dateMs: nowMs,
        expiresAtMs: newReview.expiresAtMs,
        snippet: buildHrReviewSnippet(newReview),
      };
      const nextReviewIndex = pruneAndAppendReviewIndex(
        mockStore[staffIdx].reviewIndex,
        entry,
        nowMs
      );
      mockStore[staffIdx] = { ...mockStore[staffIdx], reviewIndex: nextReviewIndex };
      return { review: newReview, nextReviewIndex };
    },
  });

  // Reviews tab cold open -> 1 query <= 20 docs; expired >40d review hidden immediately
  const reviewsCold = await getHrReviewsPage('doc_1', { nowMs: baseNowMs });
  assert.equal(reviewQueryCount, 1);
  assert.equal(lastReviewLimit, HR_REVIEWS_PAGE_LIMIT);
  assert.ok(lastReviewLimit <= 20);
  assert.equal(reviewsCold.fromCache, false);
  assert.equal(reviewsCold.items.length, 1, 'Expired (>40d) review must be filtered immediately');
  assert.equal(reviewsCold.items[0].id, 'rev_page_1');

  // Reopen Reviews tab within 2 minutes -> 0 reads
  const reviewsWarm = await getHrReviewsPage('doc_1', { nowMs: baseNowMs + 60_000 });
  assert.equal(reviewQueryCount, 1, 'Reopening Reviews tab <2m must execute 0 reads');
  assert.equal(reviewsWarm.fromCache, true);
  assert.equal(reviewsWarm.items.length, 1);

  // Cursor Load More -> 1 query passing cursor
  const reviewsMore = await getHrReviewsPage('doc_1', {
    cursor: reviewsWarm.cursor,
    nowMs: baseNowMs + 60_000,
  });
  assert.equal(reviewQueryCount, 2);
  assert.equal(lastReviewCursorUsed, 'cursor_page_2');
  assert.equal(reviewsMore.items[0].id, 'rev_page_2');

  // Linked HR user CANNOT submit a review for themselves (0 transactions)
  await assert.rejects(
    () =>
      addHrStaffReview(
        'doc_1',
        { rating: 5, goodPoints: 'Self review attempt', badPoints: '', improvement: '', description: '' },
        mockStore[0],
        linkedHrUser,
        tamperedRolePerms,
        { nowMs: baseNowMs }
      ),
    /own linked profile/
  );
  assert.equal(reviewTxnCount, 0);

  // Admin with hrReview submits a review -> 1 transaction, updates reviewIndex in same txn, invalidates 2m review cache & patches 15m HR list cache (0 re-fetch reads)
  const submitResult = await addHrStaffReview(
    'doc_1',
    {
      rating: 4,
      goodPoints: 'Very responsive customer calls',
      badPoints: '',
      improvement: 'Double check courier labels',
      description: '',
    },
    mockStore[0],
    adminWithTamperedOverride,
    tamperedRolePerms,
    { nowMs: baseNowMs + 90_000 }
  );
  assert.equal(reviewTxnCount, 1, 'Adding a review must run 1 transaction');
  assert.equal(
    submitResult.review.expiresAtMs,
    baseNowMs + 90_000 + HR_REVIEW_TTL_MS,
    'expiresAt must equal createdAt + 40 days'
  );
  assert.equal(submitResult.nextReviewIndex[0].type, 'good');

  // 15m HR list cache updated in place -> 0 re-fetch reads!
  const listAfterReview = await getHrStaffList(false);
  assert.equal(fetchCalls, 1, 'Submitting a review must NOT trigger any hr_staff list re-fetch read');
  assert.equal(
    listAfterReview.find((s) => s.id === 'doc_1')?.reviewIndex?.[0]?.id,
    submitResult.review.id
  );

  // Reopen Reviews tab after new review -> 2m cache was invalidated so fetches fresh page (1 query)
  const reviewsAfterSubmit = await getHrReviewsPage('doc_1', { nowMs: baseNowMs + 91_000 });
  assert.equal(reviewQueryCount, 3);
  assert.equal(reviewsAfterSubmit.fromCache, false);
  assert.equal(reviewsAfterSubmit.items[0].id, submitResult.review.id);

  // Cleanup adapters & caches
  setHrReviewsTestAdapter(null);
  invalidateHrReviewsCache();
  setHrDbTestAdapter(null);
  invalidateHrStaffCache();

  // 6. Static checks on firestore.rules, TTL doc, DB helpers, and UI views
  const rulesText = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.ok(rulesText.includes('match /hr_staff/{hrId}'));
  assert.ok(rulesText.includes('match /hr_counters/{counterId}'));
  assert.ok(rulesText.includes('match /reviews/{reviewId}'));
  assert.ok(
    rulesText.includes("request.resource.data.diff(resource.data).affectedKeys().hasOnly(['reviewIndex'])"),
    'Admin reviewIndex-only update gate missing from firestore.rules'
  );
  assert.ok(rulesText.includes('request.resource.data.reviewIndex is list'));
  assert.ok(rulesText.includes('request.resource.data.reviewIndex.size() <= 40'));
  assert.ok(rulesText.includes('isLinkedHrSelf(hrId)'));
  assert.ok(rulesText.includes('data.createdAt == request.time'));
  assert.ok(rulesText.includes("duration.value(40, 'd')"));
  assert.ok(rulesText.includes('data.rating is int'));
  assert.ok(rulesText.includes('data.reviewerUid == request.auth.uid'));
  assert.ok(rulesText.includes('allow update, delete: if false;'));
  assert.ok(rulesText.includes("'salary'") && rulesText.includes("'nidNumber'") && rulesText.includes("'bankAccount'"));
  assert.ok(!rulesText.includes("'Contract Expired'"), 'Contract Expired must never be stored in Firestore');

  const ttlDocText = fs.readFileSync(path.resolve('docs/HR_REVIEW_TTL.md'), 'utf8');
  assert.ok(ttlDocText.includes('reviews') && ttlDocText.includes('expiresAt') && ttlDocText.includes('24'));

  const reviewsDbText = fs.readFileSync(path.resolve('src/firebase/hrReviewsDb.ts'), 'utf8');
  assert.ok(!/\b(updateDoc|deleteDoc)\b/.test(reviewsDbText), 'hrReviewsDb must never update or delete reviews');

  const hrViewText = fs.readFileSync(path.resolve('src/components/HR/HrManagementView.tsx'), 'utf8');
  const hrViewEffect = hrViewText.match(/useEffect\(\(\) => \{([\s\S]*?)\}, \[[^\]]*\]\);/);
  assert.ok(hrViewEffect && hrViewEffect[1].includes('loadData(false)'));
  assert.ok(!/(createHrStaff|updateHrStaff|addHrStaffReview|setDoc|updateDoc|addDoc|runTransaction)/.test(hrViewEffect[1]));
  assert.ok(hrViewText.includes('Total Reviews') && hrViewText.includes('Recent Reviews'));

  const reviewsTabText = fs.readFileSync(path.resolve('src/components/HR/HrReviewsTab.tsx'), 'utf8');
  const reviewsTabEffect = reviewsTabText.match(/useEffect\(\(\) => \{([\s\S]*?)\}, \[[^\]]*\]\);/);
  assert.ok(reviewsTabEffect && reviewsTabEffect[1].includes('loadFirstPage(false)'));
  assert.ok(!/(addHrStaffReview|setDoc|updateDoc|deleteDoc|runTransaction)/.test(reviewsTabEffect[1]));
  assert.ok(reviewsTabText.includes('Recent (last 7 days)') && reviewsTabText.includes('Older'));
  assert.ok(reviewsTabText.includes('last 40 days'));
  assert.ok(!reviewsTabText.includes('Delete Review') && !reviewsTabText.includes('Edit Review'));

  const detailModalText = fs.readFileSync(path.resolve('src/components/HR/HrProfileDetailModal.tsx'), 'utf8');
  assert.ok(detailModalText.includes('canViewerSeeHrReviews'));
  assert.ok(detailModalText.includes("activeTab === 'reviews'"));

  console.log('verify-hr-management: ALL CHECKS PASSED (Part 1 + Part 2)');
}

run().catch((err) => {
  console.error('verify-hr-management FAILED:', err);
  process.exit(1);
});
