import type {
  FeatureRequest,
  FeatureRequestStatus,
  FeatureRequestType,
} from '../types';

export const FEATURE_REQUESTS_COLLECTION = 'feature_requests';
export const FEATURE_REQUESTS_LIMIT = 100;
export const FEATURE_REQUESTS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const FEATURE_REQUESTS_REFRESH_COOLDOWN_MS = 15 * 1000; // 15 seconds

export const FEATURE_REQUEST_MAX_TITLE_LEN = 80;
export const FEATURE_REQUEST_MAX_DESCRIPTION_LEN = 1000;
export const FEATURE_REQUEST_MAX_REPLY_LEN = 1000;

export const FEATURE_REQUEST_TYPES: readonly FeatureRequestType[] = [
  'feature',
  'bug',
  'suggestion',
] as const;

export const FEATURE_REQUEST_STATUSES: readonly FeatureRequestStatus[] = [
  'new',
  'in_review',
  'done',
  'rejected',
] as const;

export const FEATURE_REQUEST_ALLOWED_CREATE_KEYS = [
  'id',
  'type',
  'title',
  'description',
  'createdBy',
  'createdByName',
  'createdByEmail',
  'createdByRole',
  'createdAt',
  'status',
] as const;

export const FEATURE_REQUEST_ALLOWED_UPDATE_KEYS = [
  'status',
  'adminReply',
  'updatedAt',
  'updatedBy',
  'repliedAt',
] as const;

export const FEATURE_REQUEST_STATUS_LABELS: Record<FeatureRequestStatus, string> = {
  new: 'নতুন',
  in_review: 'দেখছি',
  done: 'সম্পন্ন',
  rejected: 'বাতিল',
};

export const FEATURE_REQUEST_TYPE_LABELS: Record<FeatureRequestType, string> = {
  feature: 'ফিচার',
  bug: 'বাগ',
  suggestion: 'পরামর্শ',
};

export interface FeatureRequestCounts {
  all: number;
  new: number;
  in_review: number;
  done: number;
  rejected: number;
}

export interface FeatureRequestFilterOptions {
  status?: 'all' | FeatureRequestStatus;
  type?: 'all' | FeatureRequestType;
  search?: string;
}

export interface FeatureRequestUpdatePayload {
  status: FeatureRequestStatus;
  adminReply?: string;
  updatedAt: number;
  updatedBy: string;
  repliedAt?: number;
}

export function isValidFeatureRequestId(id: string): boolean {
  return typeof id === 'string' && /^[a-z0-9]{20}$/.test(id);
}

export function sortFeatureRequestsNewestFirst(items: readonly FeatureRequest[]): FeatureRequest[] {
  return [...items].sort((a, b) => {
    const diff = (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
    if (diff !== 0) return diff;
    return a.id.localeCompare(b.id);
  });
}

export function computeFeatureRequestCounts(items: readonly FeatureRequest[]): FeatureRequestCounts {
  const counts: FeatureRequestCounts = {
    all: items.length,
    new: 0,
    in_review: 0,
    done: 0,
    rejected: 0,
  };
  for (const item of items) {
    if (item.status === 'new') counts.new += 1;
    else if (item.status === 'in_review') counts.in_review += 1;
    else if (item.status === 'done') counts.done += 1;
    else if (item.status === 'rejected') counts.rejected += 1;
  }
  return counts;
}

export function filterFeatureRequests(
  items: readonly FeatureRequest[],
  options: FeatureRequestFilterOptions = {}
): FeatureRequest[] {
  const status = options.status ?? 'all';
  const type = options.type ?? 'all';
  const q = (options.search ?? '').trim().toLowerCase();

  return items.filter((item) => {
    if (status !== 'all' && item.status !== status) return false;
    if (type !== 'all' && item.type !== type) return false;
    if (q) {
      const titleMatch = (item.title || '').toLowerCase().includes(q);
      const nameMatch = (item.createdByName || '').toLowerCase().includes(q);
      if (!titleMatch && !nameMatch) return false;
    }
    return true;
  });
}

export function buildFeatureRequestUpdatePayload(input: {
  status: FeatureRequestStatus;
  adminReply?: string;
  updatedBy: string;
  nowMs?: number;
}): FeatureRequestUpdatePayload {
  if (!FEATURE_REQUEST_STATUSES.includes(input.status)) {
    throw new Error(`Invalid status: ${String(input.status)}`);
  }
  const updatedBy = String(input.updatedBy || '').trim();
  if (!updatedBy) {
    throw new Error('updatedBy uid is required');
  }
  const replyRaw = typeof input.adminReply === 'string' ? input.adminReply.trim() : '';
  if (replyRaw.length > FEATURE_REQUEST_MAX_REPLY_LEN) {
    throw new Error(`উত্তর সর্বোচ্চ ${FEATURE_REQUEST_MAX_REPLY_LEN} অক্ষরের হতে পারে।`);
  }

  const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const payload: FeatureRequestUpdatePayload = {
    status: input.status,
    updatedAt: nowMs,
    updatedBy,
  };

  if (replyRaw.length > 0) {
    payload.adminReply = replyRaw;
    payload.repliedAt = nowMs;
  } else if (typeof input.adminReply === 'string') {
    payload.adminReply = '';
  }

  return payload;
}

export interface FeatureRequestSessionCacheState {
  items: FeatureRequest[] | null;
  fetchedAt: number;
  lastManualRefreshAt: number;
}

export function createFeatureRequestSessionCache(): FeatureRequestSessionCacheState {
  return {
    items: null,
    fetchedAt: 0,
    lastManualRefreshAt: 0,
  };
}

export function isFeatureRequestCacheFresh(
  cache: FeatureRequestSessionCacheState,
  nowMs: number = Date.now(),
  ttlMs: number = FEATURE_REQUESTS_CACHE_TTL_MS
): boolean {
  return cache.items !== null && cache.fetchedAt > 0 && nowMs - cache.fetchedAt < ttlMs;
}

export function getFeatureRequestRefreshCooldownRemainingMs(
  lastRefreshAt: number,
  nowMs: number = Date.now(),
  cooldownMs: number = FEATURE_REQUESTS_REFRESH_COOLDOWN_MS
): number {
  if (!lastRefreshAt || lastRefreshAt <= 0) return 0;
  const remaining = cooldownMs - (nowMs - lastRefreshAt);
  return remaining > 0 ? remaining : 0;
}

export function applyLocalFeatureRequestPatch(
  items: readonly FeatureRequest[] | null,
  id: string,
  patch: FeatureRequestUpdatePayload
): FeatureRequest[] | null {
  if (!items) return null;
  return items.map((item) => {
    if (item.id !== id) return item;
    return {
      ...item,
      status: patch.status,
      updatedAt: patch.updatedAt,
      updatedBy: patch.updatedBy,
      ...(patch.adminReply !== undefined ? { adminReply: patch.adminReply } : {}),
      ...(patch.repliedAt !== undefined ? { repliedAt: patch.repliedAt } : {}),
    };
  });
}

export function formatRoleLabel(role: string): string {
  const normalized = (role || '').trim().toLowerCase();
  if (normalized === 'superadmin' || normalized === 'super_admin') return 'Super Admin';
  if (normalized === 'admin') return 'Admin';
  if (normalized === 'manager') return 'Manager';
  if (normalized === 'staff') return 'Staff';
  return role || 'Staff';
}
