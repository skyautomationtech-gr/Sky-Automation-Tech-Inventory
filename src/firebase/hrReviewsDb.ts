import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  startAfter,
  Timestamp,
} from './meteredFirestore';
import { db } from './config';
import { localStore } from './sessionProfile';
import { hasPermission } from '../preOrders/constants';
import {
  buildHrReviewSnippet,
  getHrReviewType,
  HR_REVIEW_TTL_MS,
  isHrReviewActive,
  normalizeHrReviewIndexArray,
  pruneAndAppendReviewIndex,
  stripForbiddenHrFields,
  validateHrReviewInput,
  type HrReviewWriteInput,
} from '../hr/hrCalculations';
import { patchHrStaffReviewIndexInCache } from './hrDb';
import { getDhakaIsoDate } from '../utils/dhakaDate';
import type {
  HrReview,
  HrReviewIndexEntry,
  HrStaffProfile,
  RolePermissionsMap,
  UserProfile,
} from '../types';

export const HR_REVIEWS_SUBCOLLECTION = 'reviews';
export const HR_REVIEWS_PAGE_LIMIT = 20;
export const HR_REVIEWS_CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes per HR

export interface HrReviewsPageResult {
  items: HrReview[];
  cursor: unknown | null;
  hasMore: boolean;
  fromCache: boolean;
}

export interface HrReviewsDbAdapter {
  fetchReviewsPage: (params: {
    hrDocId: string;
    pageLimit: number;
    cursor: unknown | null;
  }) => Promise<{ items: HrReview[]; cursor: unknown | null; hasMore: boolean }>;
  createReviewTransaction: (params: {
    hrDocId: string;
    reviewPayload: {
      goodPoints: string;
      badPoints: string;
      improvement: string;
      description: string;
      rating: number;
      reviewerUid: string;
      reviewerName: string;
      reviewDate: string;
      expiresAtMs: number;
    };
    nowMs: number;
  }) => Promise<{
    review: HrReview;
    nextReviewIndex: HrReviewIndexEntry[];
  }>;
}

interface CachedHrReviewsEntry {
  items: HrReview[];
  cursor: unknown | null;
  hasMore: boolean;
  fetchedAt: number;
}

const perHrReviewsCache = new Map<string, CachedHrReviewsEntry>();
let customReviewsAdapter: HrReviewsDbAdapter | null = null;
let lastSeenSessionTs = 0;

function syncSessionClearGuard(): void {
  // Clears per-HR RAM review cache if session cache was wiped (e.g. logout/account switch)
  const fresh = localStore.isSyncFresh('hr_staff_list', 24 * 60 * 60 * 1000);
  if (!fresh && lastSeenSessionTs > 0 && perHrReviewsCache.size > 0) {
    perHrReviewsCache.clear();
  }
  if (fresh) {
    lastSeenSessionTs = Date.now();
  }
}

export function setHrReviewsTestAdapter(adapter: HrReviewsDbAdapter | null): void {
  customReviewsAdapter = adapter;
}

export function invalidateHrReviewsCache(hrDocId?: string): void {
  if (hrDocId) {
    perHrReviewsCache.delete(hrDocId);
  } else {
    perHrReviewsCache.clear();
  }
}

function toMillis(val: any): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (val && typeof val.toMillis === 'function') return val.toMillis();
  if (val && typeof val.seconds === 'number') {
    return val.seconds * 1000 + Math.floor(Number(val.nanoseconds || 0) / 1e6);
  }
  return 0;
}

function mapHrReviewDoc(
  id: string,
  hrDocId: string,
  raw: Record<string, any>
): HrReview {
  const clean = stripForbiddenHrFields(raw) as Record<string, any>;
  return {
    id,
    hrDocId,
    goodPoints: String(clean.goodPoints || ''),
    badPoints: String(clean.badPoints || ''),
    improvement: String(clean.improvement || ''),
    description: String(clean.description || ''),
    rating: Math.max(1, Math.min(5, Math.round(Number(clean.rating || 1)))),
    reviewerUid: String(clean.reviewerUid || ''),
    reviewerName: String(clean.reviewerName || 'Reviewer'),
    reviewDate: String(clean.reviewDate || ''),
    createdAtMs: toMillis(clean.createdAt),
    expiresAtMs: toMillis(clean.expiresAt),
  };
}

const defaultReviewsAdapter: HrReviewsDbAdapter = {
  async fetchReviewsPage({ hrDocId, pageLimit, cursor }) {
    const colRef = collection(db, 'hr_staff', hrDocId, HR_REVIEWS_SUBCOLLECTION);
    const q = cursor
      ? query(colRef, orderBy('createdAt', 'desc'), startAfter(cursor), limit(pageLimit))
      : query(colRef, orderBy('createdAt', 'desc'), limit(pageLimit));

    const snap = await getDocs(q);
    const items = snap.docs.map((d) =>
      mapHrReviewDoc(d.id, hrDocId, d.data() as Record<string, any>)
    );
    const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
    return {
      items,
      cursor: lastDoc,
      hasMore: snap.docs.length === pageLimit,
    };
  },

  async createReviewTransaction({ hrDocId, reviewPayload, nowMs }) {
    const hrRef = doc(db, 'hr_staff', hrDocId);
    const reviewColRef = collection(db, 'hr_staff', hrDocId, HR_REVIEWS_SUBCOLLECTION);
    const newReviewRef = doc(reviewColRef);

    return runTransaction(db, async (txn) => {
      const hrSnap = await txn.get(hrRef);
      if (!hrSnap.exists()) {
        throw new Error('HR profile record not found.');
      }
      const hrData = hrSnap.data() as Record<string, any>;
      if (hrData?.linkedUserUid && hrData.linkedUserUid === reviewPayload.reviewerUid) {
        throw new Error('You cannot submit an HR review for your own linked profile.');
      }

      const existingIndex = normalizeHrReviewIndexArray(hrData?.reviewIndex);
      const indexEntry: HrReviewIndexEntry = {
        id: newReviewRef.id,
        rating: reviewPayload.rating,
        type: getHrReviewType(reviewPayload.rating),
        reviewerName: reviewPayload.reviewerName,
        dateMs: nowMs,
        expiresAtMs: reviewPayload.expiresAtMs,
        snippet: buildHrReviewSnippet(reviewPayload),
      };

      const nextReviewIndex = pruneAndAppendReviewIndex(existingIndex, indexEntry, nowMs);

      txn.set(newReviewRef, {
        goodPoints: reviewPayload.goodPoints,
        badPoints: reviewPayload.badPoints,
        improvement: reviewPayload.improvement,
        description: reviewPayload.description,
        rating: reviewPayload.rating,
        reviewerUid: reviewPayload.reviewerUid,
        reviewerName: reviewPayload.reviewerName,
        reviewDate: reviewPayload.reviewDate,
        createdAt: serverTimestamp(),
        expiresAt: Timestamp.fromMillis(reviewPayload.expiresAtMs),
      });

      // Only updates reviewIndex so Admin hrReview rule (affectedKeys().hasOnly(['reviewIndex'])) passes
      txn.update(hrRef, {
        reviewIndex: nextReviewIndex,
      });

      const review: HrReview = {
        id: newReviewRef.id,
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

      return { review, nextReviewIndex };
    });
  },
};

function getReviewsAdapter(): HrReviewsDbAdapter {
  return customReviewsAdapter || defaultReviewsAdapter;
}

export async function getHrReviewsPage(
  hrDocId: string,
  options?: {
    cursor?: unknown | null;
    forceRefresh?: boolean;
    nowMs?: number;
  }
): Promise<HrReviewsPageResult> {
  syncSessionClearGuard();
  const nowMs = options?.nowMs ?? Date.now();
  const cursor = options?.cursor ?? null;
  const forceRefresh = Boolean(options?.forceRefresh);

  if (!cursor && !forceRefresh) {
    const cached = perHrReviewsCache.get(hrDocId);
    if (cached && nowMs - cached.fetchedAt <= HR_REVIEWS_CACHE_TTL_MS) {
      return {
        items: cached.items.filter((r) => isHrReviewActive(r.expiresAtMs, nowMs)),
        cursor: cached.cursor,
        hasMore: cached.hasMore,
        fromCache: true,
      };
    }
  }

  const page = await getReviewsAdapter().fetchReviewsPage({
    hrDocId,
    pageLimit: HR_REVIEWS_PAGE_LIMIT,
    cursor,
  });

  // Never show reviews whose expiresAt is in the past even if server TTL deletion hasn't run yet
  const activePageItems = page.items.filter((r) => isHrReviewActive(r.expiresAtMs, nowMs));

  const prev = cursor ? perHrReviewsCache.get(hrDocId) : null;
  const seen = new Set<string>();
  const merged: HrReview[] = [];
  for (const item of [...(prev?.items || []), ...activePageItems]) {
    if (!isHrReviewActive(item.expiresAtMs, nowMs)) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  merged.sort((a, b) => b.createdAtMs - a.createdAtMs);

  perHrReviewsCache.set(hrDocId, {
    items: merged,
    cursor: page.cursor,
    hasMore: page.hasMore,
    fetchedAt: nowMs,
  });

  return {
    items: activePageItems,
    cursor: page.cursor,
    hasMore: page.hasMore,
    fromCache: false,
  };
}

export async function addHrStaffReview(
  hrDocId: string,
  input: HrReviewWriteInput,
  targetProfile: HrStaffProfile,
  actor: UserProfile | null | undefined,
  rolePermissions: RolePermissionsMap | null | undefined,
  options?: { nowMs?: number }
): Promise<{ review: HrReview; nextReviewIndex: HrReviewIndexEntry[] }> {
  if (!actor || !hasPermission(actor, rolePermissions, 'hrReview')) {
    throw new Error('You do not have permission to submit HR reviews.');
  }

  const validation = validateHrReviewInput(
    input as HrReviewWriteInput & Record<string, unknown>,
    targetProfile,
    actor.id
  );
  if (!validation.valid) {
    throw new Error(validation.message);
  }

  const nowMs = options?.nowMs ?? Date.now();
  const expiresAtMs = nowMs + HR_REVIEW_TTL_MS;
  const reviewDate = getDhakaIsoDate(new Date(nowMs));

  const result = await getReviewsAdapter().createReviewTransaction({
    hrDocId,
    nowMs,
    reviewPayload: {
      goodPoints: String(input.goodPoints || '').trim(),
      badPoints: String(input.badPoints || '').trim(),
      improvement: String(input.improvement || '').trim(),
      description: String(input.description || '').trim(),
      rating: Math.round(Number(input.rating)),
      reviewerUid: actor.id,
      reviewerName: (actor.name || actor.email || 'Reviewer').trim().slice(0, 120),
      reviewDate,
      expiresAtMs,
    },
  });

  // Invalidate per-HR 2-min review cache and update 15-min HR list cache in place (0 extra reads)
  invalidateHrReviewsCache(hrDocId);
  patchHrStaffReviewIndexInCache(hrDocId, result.nextReviewIndex);

  return result;
}
