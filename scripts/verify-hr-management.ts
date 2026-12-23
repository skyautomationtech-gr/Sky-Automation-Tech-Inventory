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
  calculateContractMonths,
  calculateTenureLabel,
  computeHrDashboardMetrics,
  filterHrStaffList,
  formatHrId,
  getEffectiveHrStatus,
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
import type { HrStaffProfile, UserProfile } from '../src/types';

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

  const superAdmin = makeUser({ id: 'sa_1', role: 'superadmin' });
  const adminWithTamperedOverride = makeUser({
    id: 'adm_1',
    role: 'admin',
    permissionOverrides: { hrManage: true },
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

  // Admin cannot create or edit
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

  setHrDbTestAdapter(null);
  invalidateHrStaffCache();

  // 4. Static checks on firestore.rules and UI views
  const rulesText = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.ok(rulesText.includes('match /hr_staff/{hrId}'));
  assert.ok(rulesText.includes('match /hr_counters/{counterId}'));
  assert.ok(
    rulesText.includes("request.resource.data.diff(resource.data).affectedKeys().hasOnly(['reviewIndex'])"),
    'Admin reviewIndex-only update gate missing from firestore.rules'
  );
  assert.ok(rulesText.includes("'salary'") && rulesText.includes("'nidNumber'") && rulesText.includes("'bankAccount'"));
  assert.ok(!rulesText.includes("'Contract Expired'"), 'Contract Expired must never be stored in Firestore');

  const hrViewText = fs.readFileSync(path.resolve('src/components/HR/HrManagementView.tsx'), 'utf8');
  const effectMatch = hrViewText.match(/useEffect\(\(\) => \{([\s\S]*?)\}, \[[^\]]*\]\);/);
  assert.ok(effectMatch && effectMatch[1].includes('loadData(false)'));
  assert.ok(!/(createHrStaff|updateHrStaff|setDoc|updateDoc|addDoc|runTransaction)/.test(effectMatch[1]));

  console.log('verify-hr-management: ALL CHECKS PASSED');
}

run().catch((err) => {
  console.error('verify-hr-management FAILED:', err);
  process.exit(1);
});
