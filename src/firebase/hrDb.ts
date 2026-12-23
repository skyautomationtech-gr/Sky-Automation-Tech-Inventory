import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  updateDoc,
} from './meteredFirestore';
import { db } from './config';
import { localStore } from './sessionProfile';
import type { HrReviewIndexEntry, HrStaffProfile, UserProfile } from '../types';
import {
  calculateContractMonths,
  formatHrId,
  normalizeHrReviewIndexArray,
  stripForbiddenHrFields,
  validateHrStaffInput,
  type HrStaffWriteInput,
} from '../hr/hrCalculations';

export const HR_STAFF_COLLECTION = 'hr_staff';
export const HR_COUNTERS_COLLECTION = 'hr_counters';
export const HR_MAIN_COUNTER_DOC = 'main';
export const HR_STAFF_CACHE_KEY = 'hr_staff_list';
export const HR_STAFF_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const HR_STAFF_QUERY_LIMIT = 100;

export interface HrDbAdapter {
  fetchHrStaffList: (limitCount: number) => Promise<HrStaffProfile[]>;
  createHrStaffWithTransaction: (
    payload: Omit<HrStaffProfile, 'id' | 'hrId'>
  ) => Promise<HrStaffProfile>;
  updateHrStaffDoc: (
    id: string,
    patch: Partial<HrStaffProfile>
  ) => Promise<void>;
}

let inMemoryHrList: HrStaffProfile[] | null = null;
let inMemoryHrFetchedAt = 0;
let customTestAdapter: HrDbAdapter | null = null;

export function setHrDbTestAdapter(adapter: HrDbAdapter | null): void {
  customTestAdapter = adapter;
}

export function invalidateHrStaffCache(): void {
  inMemoryHrList = null;
  inMemoryHrFetchedAt = 0;
  localStore.invalidate(HR_STAFF_CACHE_KEY);
}

export function getCachedHrStaffSync(): HrStaffProfile[] | null {
  if (!localStore.isSyncFresh(HR_STAFF_CACHE_KEY, HR_STAFF_CACHE_TTL_MS)) {
    inMemoryHrList = null;
    inMemoryHrFetchedAt = 0;
    return null;
  }
  if (inMemoryHrList && inMemoryHrFetchedAt > 0 && Date.now() - inMemoryHrFetchedAt <= HR_STAFF_CACHE_TTL_MS) {
    return inMemoryHrList;
  }
  const fresh = localStore.getFresh<HrStaffProfile[]>(HR_STAFF_CACHE_KEY, HR_STAFF_CACHE_TTL_MS);
  if (Array.isArray(fresh)) {
    inMemoryHrList = fresh;
    inMemoryHrFetchedAt = Date.now();
    return fresh;
  }
  return null;
}

function writeHrStaffCache(list: HrStaffProfile[]): HrStaffProfile[] {
  const sorted = [...list].sort((a, b) => (a.hrId || '').localeCompare(b.hrId || ''));
  inMemoryHrList = sorted;
  inMemoryHrFetchedAt = Date.now();
  localStore.set(HR_STAFF_CACHE_KEY, sorted);
  return sorted;
}

function mapHrDoc(id: string, raw: Record<string, any>): HrStaffProfile {
  const clean = stripForbiddenHrFields(raw) as Record<string, any>;
  return {
    id,
    hrId: String(clean.hrId || ''),
    fullName: String(clean.fullName || ''),
    photoUrl: clean.photoUrl ? String(clean.photoUrl) : undefined,
    phone: String(clean.phone || ''),
    email: clean.email ? String(clean.email) : undefined,
    emergencyContactName: clean.emergencyContactName ? String(clean.emergencyContactName) : undefined,
    emergencyContactPhone: clean.emergencyContactPhone ? String(clean.emergencyContactPhone) : undefined,
    joiningDate: String(clean.joiningDate || ''),
    contractStartDate: String(clean.contractStartDate || ''),
    contractEndDate: String(clean.contractEndDate || ''),
    contractMonths:
      typeof clean.contractMonths === 'number'
        ? clean.contractMonths
        : calculateContractMonths(String(clean.contractStartDate || ''), String(clean.contractEndDate || '')),
    status:
      clean.status === 'Inactive' || clean.status === 'Suspended'
        ? clean.status
        : 'Active',
    linkedUserUid: clean.linkedUserUid ? String(clean.linkedUserUid) : undefined,
    linkedUserName: clean.linkedUserName ? String(clean.linkedUserName) : undefined,
    createdAt: Number(clean.createdAt || 0),
    updatedAt: Number(clean.updatedAt || clean.createdAt || 0),
    createdByUid: clean.createdByUid ? String(clean.createdByUid) : undefined,
    updatedByUid: clean.updatedByUid ? String(clean.updatedByUid) : undefined,
    reviewIndex: normalizeHrReviewIndexArray(clean.reviewIndex),
  };
}

export function patchHrStaffReviewIndexInCache(
  hrDocId: string,
  reviewIndex: HrReviewIndexEntry[]
): void {
  const cached = getCachedHrStaffSync();
  if (!cached) return;
  const updated = cached.map((item) =>
    item.id === hrDocId ? { ...item, reviewIndex } : item
  );
  writeHrStaffCache(updated);
}

function assertSuperAdminActor(actor: UserProfile | null | undefined): void {
  const role = actor?.role === ('super_admin' as any) ? 'superadmin' : actor?.role;
  if (role !== 'superadmin') {
    throw new Error('Only Super Admin can create or edit HR profiles.');
  }
}

function buildSanitizedCreatePayload(
  input: HrStaffWriteInput,
  actorUid: string,
  nowTs: number
): Omit<HrStaffProfile, 'id' | 'hrId'> {
  const contractMonths = calculateContractMonths(input.contractStartDate, input.contractEndDate);
  const payload: Record<string, unknown> = {
    fullName: input.fullName.trim(),
    phone: input.phone.trim(),
    joiningDate: input.joiningDate.trim(),
    contractStartDate: input.contractStartDate.trim(),
    contractEndDate: input.contractEndDate.trim(),
    contractMonths,
    status: input.status,
    createdAt: nowTs,
    updatedAt: nowTs,
    createdByUid: actorUid,
    updatedByUid: actorUid,
  };
  if (input.photoUrl?.trim()) payload.photoUrl = input.photoUrl.trim();
  if (input.email?.trim()) payload.email = input.email.trim();
  if (input.emergencyContactName?.trim()) payload.emergencyContactName = input.emergencyContactName.trim();
  if (input.emergencyContactPhone?.trim()) payload.emergencyContactPhone = input.emergencyContactPhone.trim();
  if (input.linkedUserUid?.trim()) payload.linkedUserUid = input.linkedUserUid.trim();
  if (input.linkedUserName?.trim()) payload.linkedUserName = input.linkedUserName.trim();
  return stripForbiddenHrFields(payload) as Omit<HrStaffProfile, 'id' | 'hrId'>;
}

const defaultAdapter: HrDbAdapter = {
  async fetchHrStaffList(limitCount: number): Promise<HrStaffProfile[]> {
    const q = query(
      collection(db, HR_STAFF_COLLECTION),
      orderBy('hrId', 'asc'),
      limit(limitCount)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapHrDoc(d.id, d.data() as Record<string, any>));
  },

  async createHrStaffWithTransaction(
    payload: Omit<HrStaffProfile, 'id' | 'hrId'>
  ): Promise<HrStaffProfile> {
    const counterRef = doc(db, HR_COUNTERS_COLLECTION, HR_MAIN_COUNTER_DOC);
    const newDocRef = doc(collection(db, HR_STAFF_COLLECTION));

    const created = await runTransaction(db, async (txn) => {
      const counterSnap = await txn.get(counterRef);
      const currentNext = counterSnap.exists()
        ? Number((counterSnap.data() as Record<string, any>)?.nextNumber || 1)
        : 1;
      const safeNext = Number.isFinite(currentNext) && currentNext >= 1 ? Math.floor(currentNext) : 1;
      const hrId = formatHrId(safeNext);

      const docData: Record<string, unknown> = {
        ...stripForbiddenHrFields(payload as Record<string, unknown>),
        hrId,
      };

      txn.set(
        counterRef,
        {
          id: HR_MAIN_COUNTER_DOC,
          nextNumber: safeNext + 1,
          lastHrId: hrId,
          updatedAt: Number(payload.updatedAt || Date.now()),
        },
        { merge: true }
      );
      txn.set(newDocRef, docData);

      return mapHrDoc(newDocRef.id, docData);
    });

    return created;
  },

  async updateHrStaffDoc(id: string, patch: Partial<HrStaffProfile>): Promise<void> {
    const ref = doc(db, HR_STAFF_COLLECTION, id);
    await updateDoc(ref, stripForbiddenHrFields(patch as Record<string, unknown>) as Record<string, any>);
  },
};

function getAdapter(): HrDbAdapter {
  return customTestAdapter || defaultAdapter;
}

export async function getHrStaffList(forceRefresh = false): Promise<HrStaffProfile[]> {
  if (!forceRefresh) {
    const cached = getCachedHrStaffSync();
    if (cached !== null) {
      return cached;
    }
  }

  const rows = await getAdapter().fetchHrStaffList(HR_STAFF_QUERY_LIMIT);
  return writeHrStaffCache(rows);
}

export async function createHrStaff(
  input: HrStaffWriteInput,
  actor: UserProfile | null | undefined,
  existingList?: HrStaffProfile[]
): Promise<HrStaffProfile> {
  assertSuperAdminActor(actor);

  const listForValidation = existingList ?? getCachedHrStaffSync() ?? [];
  const check = validateHrStaffInput(input as HrStaffWriteInput & Record<string, unknown>, listForValidation);
  if (!check.valid) {
    throw new Error(check.message);
  }

  const nowTs = Date.now();
  const payload = buildSanitizedCreatePayload(input, actor?.id || '', nowTs);
  const created = await getAdapter().createHrStaffWithTransaction(payload);

  const currentList = getCachedHrStaffSync() ?? listForValidation;
  writeHrStaffCache([...currentList.filter((x) => x.id !== created.id), created]);
  return created;
}

export async function updateHrStaff(
  id: string,
  input: HrStaffWriteInput,
  actor: UserProfile | null | undefined,
  existingList?: HrStaffProfile[]
): Promise<HrStaffProfile> {
  assertSuperAdminActor(actor);
  if (!id) throw new Error('Missing HR profile ID.');

  const listForValidation = existingList ?? getCachedHrStaffSync() ?? [];
  const existing = listForValidation.find((item) => item.id === id);
  if (!existing) {
    throw new Error('HR profile not found in loaded records.');
  }

  const check = validateHrStaffInput(
    input as HrStaffWriteInput & Record<string, unknown>,
    listForValidation,
    id
  );
  if (!check.valid) {
    throw new Error(check.message);
  }

  const nowTs = Date.now();
  const contractMonths = calculateContractMonths(input.contractStartDate, input.contractEndDate);

  const patch: Record<string, unknown> = {
    fullName: input.fullName.trim(),
    photoUrl: input.photoUrl?.trim() || '',
    phone: input.phone.trim(),
    email: input.email?.trim() || '',
    emergencyContactName: input.emergencyContactName?.trim() || '',
    emergencyContactPhone: input.emergencyContactPhone?.trim() || '',
    joiningDate: input.joiningDate.trim(),
    contractStartDate: input.contractStartDate.trim(),
    contractEndDate: input.contractEndDate.trim(),
    contractMonths,
    status: input.status,
    linkedUserUid: input.linkedUserUid?.trim() || '',
    linkedUserName: input.linkedUserName?.trim() || '',
    updatedAt: nowTs,
    updatedByUid: actor?.id || '',
  };

  await getAdapter().updateHrStaffDoc(id, stripForbiddenHrFields(patch) as Partial<HrStaffProfile>);

  const updated: HrStaffProfile = {
    ...existing,
    fullName: String(patch.fullName),
    photoUrl: patch.photoUrl ? String(patch.photoUrl) : undefined,
    phone: String(patch.phone),
    email: patch.email ? String(patch.email) : undefined,
    emergencyContactName: patch.emergencyContactName ? String(patch.emergencyContactName) : undefined,
    emergencyContactPhone: patch.emergencyContactPhone ? String(patch.emergencyContactPhone) : undefined,
    joiningDate: String(patch.joiningDate),
    contractStartDate: String(patch.contractStartDate),
    contractEndDate: String(patch.contractEndDate),
    contractMonths,
    status: input.status,
    linkedUserUid: patch.linkedUserUid ? String(patch.linkedUserUid) : undefined,
    linkedUserName: patch.linkedUserName ? String(patch.linkedUserName) : undefined,
    updatedAt: nowTs,
    updatedByUid: actor?.id || '',
  };

  const currentList = getCachedHrStaffSync() ?? listForValidation;
  writeHrStaffCache(currentList.map((item) => (item.id === id ? updated : item)));
  return updated;
}
