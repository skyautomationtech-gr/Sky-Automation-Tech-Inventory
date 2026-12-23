import type {
  HrDashboardMetrics,
  HrDisplayStatus,
  HrStaffProfile,
  HrStaffStatus,
} from '../types';
import { getDhakaDayDiff, getDhakaIsoDate } from '../utils/dhakaDate';

export const HR_STATUS_OPTIONS: readonly HrStaffStatus[] = ['Active', 'Inactive', 'Suspended'];

export const FORBIDDEN_HR_SENSITIVE_FIELDS = [
  'salary',
  'basicSalary',
  'grossSalary',
  'wage',
  'compensation',
  'nid',
  'nidNumber',
  'nationalId',
  'bank',
  'bankName',
  'bankAccount',
  'bankDetails',
  'accountNumber',
  'routingNumber',
  'iban',
  'password',
  'customPassword',
  'tempPassword',
  'initialPassword',
  'plainPassword',
  'rawPassword',
  'credentials',
  'plainCredentials',
] as const;

const FORBIDDEN_HR_KEY_SET = new Set<string>(
  FORBIDDEN_HR_SENSITIVE_FIELDS.map((k) => k.toLowerCase())
);

export function stripForbiddenHrFields<T extends Record<string, unknown>>(obj: T): Partial<T> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(obj)) {
    if (FORBIDDEN_HR_KEY_SET.has(key.toLowerCase())) continue;
    out[key] = val;
  }
  return out as Partial<T>;
}

export function hasForbiddenHrFields(obj: Record<string, unknown> | null | undefined): string[] {
  if (!obj || typeof obj !== 'object') return [];
  return Object.keys(obj).filter((k) => FORBIDDEN_HR_KEY_SET.has(k.toLowerCase()));
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoDate(value: string | null | undefined): boolean {
  if (!value || typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!ISO_DATE_RE.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() === m - 1 &&
    check.getUTCDate() === d
  );
}

function parseIsoParts(value: string): { year: number; month: number; day: number } | null {
  if (!isValidIsoDate(value)) return null;
  const [year, month, day] = value.trim().split('-').map(Number);
  return { year, month, day };
}

function daysInMonthUtc(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

export function calculateContractMonths(startDate: string, endDate: string): number {
  const start = parseIsoParts(startDate);
  const end = parseIsoParts(endDate);
  if (!start || !end) return 0;
  if (endDate <= startDate) return 0;

  let years = end.year - start.year;
  let months = end.month - start.month;
  let days = end.day - start.day;

  if (days < 0) {
    months -= 1;
    const prevMonth = end.month === 1 ? 12 : end.month - 1;
    const prevYear = end.month === 1 ? end.year - 1 : end.year;
    days += daysInMonthUtc(prevYear, prevMonth);
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }

  const totalMonths = years * 12 + months + days / 30;
  return Math.max(0, Math.round(totalMonths * 10) / 10);
}

export function calculateTenureLabel(
  joiningDate: string,
  todayIso: string = getDhakaIsoDate()
): string {
  const start = parseIsoParts(joiningDate);
  const end = parseIsoParts(todayIso);
  if (!start || !end) return '—';

  if (joiningDate > todayIso) {
    const daysUntil = getDhakaDayDiff(todayIso, joiningDate);
    return daysUntil === 1 ? 'Starts in 1 day' : `Starts in ${daysUntil} days`;
  }
  if (joiningDate === todayIso) {
    return 'Joined today';
  }

  let years = end.year - start.year;
  let months = end.month - start.month;
  let days = end.day - start.day;

  if (days < 0) {
    months -= 1;
    const prevMonth = end.month === 1 ? 12 : end.month - 1;
    const prevYear = end.month === 1 ? end.year - 1 : end.year;
    days += daysInMonthUtc(prevYear, prevMonth);
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }

  const parts: string[] = [];
  if (years > 0) {
    parts.push(`${years} ${years === 1 ? 'year' : 'years'}`);
  }
  if (months > 0) {
    parts.push(`${months} ${months === 1 ? 'month' : 'months'}`);
  }
  if (parts.length === 0) {
    return days === 1 ? '1 day' : `${Math.max(0, days)} days`;
  }
  return parts.join(' ');
}

export function getContractRemainingDays(
  contractEndDate: string,
  todayIso: string = getDhakaIsoDate()
): number {
  if (!isValidIsoDate(contractEndDate) || !isValidIsoDate(todayIso)) return 0;
  return getDhakaDayDiff(todayIso, contractEndDate);
}

export function isContractExpired(
  contractEndDate: string,
  todayIso: string = getDhakaIsoDate()
): boolean {
  if (!isValidIsoDate(contractEndDate) || !isValidIsoDate(todayIso)) return false;
  return contractEndDate < todayIso;
}

export function getEffectiveHrStatus(
  profile: Pick<HrStaffProfile, 'status' | 'contractEndDate'>,
  todayIso: string = getDhakaIsoDate()
): HrDisplayStatus {
  const baseStatus: HrStaffStatus =
    profile.status === 'Inactive' || profile.status === 'Suspended'
      ? profile.status
      : 'Active';
  if (baseStatus === 'Active' && isContractExpired(profile.contractEndDate, todayIso)) {
    return 'Contract Expired';
  }
  return baseStatus;
}

export function isContractEndingSoon(
  profile: Pick<HrStaffProfile, 'status' | 'contractEndDate'>,
  todayIso: string = getDhakaIsoDate(),
  windowDays: number = 30
): boolean {
  if (profile.status !== 'Active') return false;
  if (isContractExpired(profile.contractEndDate, todayIso)) return false;
  const remaining = getContractRemainingDays(profile.contractEndDate, todayIso);
  return remaining >= 0 && remaining <= windowDays;
}

export function formatContractRemainingLabel(
  profile: Pick<HrStaffProfile, 'status' | 'contractEndDate'>,
  todayIso: string = getDhakaIsoDate()
): string {
  if (!isValidIsoDate(profile.contractEndDate)) return 'No end date';
  const remaining = getContractRemainingDays(profile.contractEndDate, todayIso);
  if (remaining < 0) {
    const overdue = Math.abs(remaining);
    return overdue === 1 ? 'Expired 1 day ago' : `Expired ${overdue} days ago`;
  }
  if (remaining === 0) return 'Ends today';
  if (remaining === 1) return '1 day left';
  return `${remaining} days left`;
}

export function computeHrDashboardMetrics(
  list: HrStaffProfile[],
  todayIso: string = getDhakaIsoDate()
): HrDashboardMetrics {
  const metrics: HrDashboardMetrics = {
    total: list.length,
    active: 0,
    inactive: 0,
    contractExpired: 0,
    suspended: 0,
    endingWithin30Days: 0,
  };

  for (const item of list) {
    const effective = getEffectiveHrStatus(item, todayIso);
    if (effective === 'Active') metrics.active += 1;
    else if (effective === 'Inactive') metrics.inactive += 1;
    else if (effective === 'Contract Expired') metrics.contractExpired += 1;
    else if (effective === 'Suspended') metrics.suspended += 1;

    if (isContractEndingSoon(item, todayIso, 30)) {
      metrics.endingWithin30Days += 1;
    }
  }

  return metrics;
}

export function normalizeHrPhone(phone: string | null | undefined): string {
  const raw = String(phone || '').trim();
  if (!raw) return '';
  const digits = raw.replace(/[^\d]/g, '');
  if (!digits) return '';
  // Normalize Bangladesh international prefix 8801XXXXXXXXX -> 01XXXXXXXXX
  if (digits.length === 13 && digits.startsWith('8801')) {
    return '0' + digits.slice(3);
  }
  if (digits.length === 12 && digits.startsWith('881')) {
    return '0' + digits.slice(2);
  }
  return digits;
}

export function formatHrId(seqNumber: number): string {
  const safe = Math.max(1, Math.floor(Number(seqNumber) || 1));
  return `HR-${String(safe).padStart(4, '0')}`;
}

export function filterHrStaffList(
  list: HrStaffProfile[],
  {
    search = '',
    statusFilter = 'all',
    todayIso = getDhakaIsoDate(),
  }: {
    search?: string;
    statusFilter?: 'all' | HrDisplayStatus | 'ending_30';
    todayIso?: string;
  }
): HrStaffProfile[] {
  const q = search.trim().toLowerCase();
  const qDigits = normalizeHrPhone(q);

  return list.filter((item) => {
    const effective = getEffectiveHrStatus(item, todayIso);
    if (statusFilter === 'ending_30') {
      if (!isContractEndingSoon(item, todayIso, 30)) return false;
    } else if (statusFilter !== 'all') {
      if (effective !== statusFilter) return false;
    }

    if (!q) return true;
    const nameMatch = (item.fullName || '').toLowerCase().includes(q);
    const idMatch = (item.hrId || '').toLowerCase().includes(q);
    const rawPhoneMatch = (item.phone || '').toLowerCase().includes(q);
    const normPhoneMatch =
      Boolean(qDigits) && normalizeHrPhone(item.phone).includes(qDigits);
    const emailMatch = (item.email || '').toLowerCase().includes(q);
    return nameMatch || idMatch || rawPhoneMatch || normPhoneMatch || emailMatch;
  });
}

export interface HrStaffWriteInput {
  fullName: string;
  photoUrl?: string;
  phone: string;
  email?: string;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  joiningDate: string;
  contractStartDate: string;
  contractEndDate: string;
  status: HrStaffStatus;
  linkedUserUid?: string;
  linkedUserName?: string;
}

export function validateHrStaffInput(
  input: HrStaffWriteInput & Record<string, unknown>,
  existingList: HrStaffProfile[] = [],
  editingId?: string
): { valid: true; message?: undefined } | { valid: false; message: string } {
  const forbidden = hasForbiddenHrFields(input);
  if (forbidden.length > 0) {
    return {
      valid: false,
      message: `Sensitive or restricted fields (${forbidden.join(', ')}) are not allowed in HR profiles.`,
    };
  }

  const fullName = String(input.fullName || '').trim();
  if (fullName.length < 2) {
    return { valid: false, message: 'Full name is required (minimum 2 characters).' };
  }
  if (fullName.length > 120) {
    return { valid: false, message: 'Full name must be 120 characters or fewer.' };
  }

  const phone = String(input.phone || '').trim();
  const normalizedPhone = normalizeHrPhone(phone);
  if (!phone || normalizedPhone.length < 6) {
    return { valid: false, message: 'A valid phone number is required.' };
  }

  const duplicatePhone = existingList.find(
    (other) => other.id !== editingId && normalizeHrPhone(other.phone) === normalizedPhone
  );
  if (duplicatePhone) {
    return {
      valid: false,
      message: `Phone number already belongs to ${duplicatePhone.fullName} (${duplicatePhone.hrId}).`,
    };
  }

  const email = String(input.email || '').trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { valid: false, message: 'Please enter a valid email address or leave it blank.' };
  }

  const photoUrl = String(input.photoUrl || '').trim();
  if (photoUrl) {
    if (/^data:/i.test(photoUrl)) {
      return { valid: false, message: 'Base64 image data URLs are not allowed. Upload the photo first.' };
    }
    if (!/^https?:\/\//i.test(photoUrl)) {
      return { valid: false, message: 'Photo URL must be a valid HTTP/HTTPS image link.' };
    }
  }

  if (!isValidIsoDate(input.joiningDate)) {
    return { valid: false, message: 'Joining date must be a valid YYYY-MM-DD date.' };
  }

  if (!isValidIsoDate(input.contractStartDate)) {
    return { valid: false, message: 'Contract start date must be a valid YYYY-MM-DD date.' };
  }

  if (!isValidIsoDate(input.contractEndDate)) {
    return { valid: false, message: 'Contract end date must be a valid YYYY-MM-DD date.' };
  }

  if (input.contractEndDate <= input.contractStartDate) {
    return {
      valid: false,
      message: 'Contract end date must be strictly after the contract start date.',
    };
  }

  if (!HR_STATUS_OPTIONS.includes(input.status)) {
    return {
      valid: false,
      message: 'Status must be Active, Inactive, or Suspended.',
    };
  }

  return { valid: true };
}
