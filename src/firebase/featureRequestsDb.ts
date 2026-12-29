import {
  collection,
  doc,
  getDocs,
  limit,
  query,
  updateDoc,
} from './meteredFirestore';
import { db } from './config';
import { perfTrackRead, perfTrackWrite } from '../utils/perfLogger';
import {
  FEATURE_REQUESTS_COLLECTION,
  FEATURE_REQUESTS_LIMIT,
  applyLocalFeatureRequestPatch,
  buildFeatureRequestUpdatePayload,
  createFeatureRequestSessionCache,
  getFeatureRequestRefreshCooldownRemainingMs,
  isFeatureRequestCacheFresh,
  sortFeatureRequestsNewestFirst,
  type FeatureRequestUpdatePayload,
} from '../utils/featureRequests';
import type {
  FeatureRequest,
  FeatureRequestStatus,
  FeatureRequestType,
} from '../types';

const sessionCache = createFeatureRequestSessionCache();

function normalizeFeatureRequestDoc(id: string, data: Record<string, any>): FeatureRequest {
  const rawType = String(data.type || 'suggestion');
  const type: FeatureRequestType =
    rawType === 'feature' || rawType === 'bug' || rawType === 'suggestion'
      ? rawType
      : 'suggestion';

  const rawStatus = String(data.status || 'new');
  const status: FeatureRequestStatus =
    rawStatus === 'new' ||
    rawStatus === 'in_review' ||
    rawStatus === 'done' ||
    rawStatus === 'rejected'
      ? rawStatus
      : 'new';

  return {
    id,
    type,
    title: String(data.title || ''),
    description: String(data.description || ''),
    createdBy: String(data.createdBy || ''),
    createdByName: String(data.createdByName || 'Unknown'),
    createdByEmail: String(data.createdByEmail || ''),
    createdByRole: String(data.createdByRole || 'staff'),
    createdAt: Number(data.createdAt) || 0,
    status,
    ...(typeof data.adminReply === 'string' ? { adminReply: data.adminReply } : {}),
    ...(typeof data.updatedAt === 'number' ? { updatedAt: data.updatedAt } : {}),
    ...(typeof data.updatedBy === 'string' ? { updatedBy: data.updatedBy } : {}),
    ...(typeof data.repliedAt === 'number' ? { repliedAt: data.repliedAt } : {}),
  };
}

export interface FetchFeatureRequestsResult {
  items: FeatureRequest[];
  fromCache: boolean;
  cooldownRemainingMs: number;
  fetchedAt: number;
}

export function getFeatureRequestsCacheSnapshot(): {
  items: FeatureRequest[] | null;
  fetchedAt: number;
  lastManualRefreshAt: number;
} {
  return {
    items: sessionCache.items ? [...sessionCache.items] : null,
    fetchedAt: sessionCache.fetchedAt,
    lastManualRefreshAt: sessionCache.lastManualRefreshAt,
  };
}

export function resetFeatureRequestsCache(): void {
  sessionCache.items = null;
  sessionCache.fetchedAt = 0;
  sessionCache.lastManualRefreshAt = 0;
}

/**
 * Single capped one-shot query (limit 100, NO orderBy, NO onSnapshot).
 * Uses a 5-minute in-memory session cache and 15-second manual refresh cooldown.
 */
export async function fetchFeatureRequests(options?: {
  force?: boolean;
}): Promise<FetchFeatureRequestsResult> {
  const now = Date.now();
  const force = Boolean(options?.force);

  if (!force && isFeatureRequestCacheFresh(sessionCache, now)) {
    return {
      items: sessionCache.items!,
      fromCache: true,
      cooldownRemainingMs: getFeatureRequestRefreshCooldownRemainingMs(
        sessionCache.lastManualRefreshAt || sessionCache.fetchedAt,
        now
      ),
      fetchedAt: sessionCache.fetchedAt,
    };
  }

  if (force) {
    const cooldownRef = sessionCache.lastManualRefreshAt || sessionCache.fetchedAt;
    const remaining = getFeatureRequestRefreshCooldownRemainingMs(cooldownRef, now);
    if (remaining > 0 && sessionCache.items !== null) {
      return {
        items: sessionCache.items,
        fromCache: true,
        cooldownRemainingMs: remaining,
        fetchedAt: sessionCache.fetchedAt,
      };
    }
  }

  const q = query(
    collection(db, FEATURE_REQUESTS_COLLECTION),
    limit(FEATURE_REQUESTS_LIMIT)
  );
  const snap = await getDocs(q);
  perfTrackRead(Math.max(1, snap.size), 'feature_requests_inbox_fetch');

  const items = sortFeatureRequestsNewestFirst(
    snap.docs.map((d) => normalizeFeatureRequestDoc(d.id, d.data() as Record<string, any>))
  );

  sessionCache.items = items;
  sessionCache.fetchedAt = now;
  sessionCache.lastManualRefreshAt = now;

  return {
    items,
    fromCache: false,
    cooldownRemainingMs: 0,
    fetchedAt: now,
  };
}

/**
 * Updates ONLY allowed admin fields (`status`, `adminReply`, `updatedAt`, `updatedBy`, optional `repliedAt`)
 * and patches the in-memory session cache immediately without an extra Firestore read.
 */
export async function updateFeatureRequest(
  id: string,
  input: {
    status: FeatureRequestStatus;
    adminReply?: string;
    updatedBy: string;
  }
): Promise<FeatureRequestUpdatePayload> {
  if (!id) throw new Error('Request ID is required');
  const payload = buildFeatureRequestUpdatePayload({
    status: input.status,
    adminReply: input.adminReply,
    updatedBy: input.updatedBy,
    nowMs: Date.now(),
  });

  await updateDoc(doc(db, FEATURE_REQUESTS_COLLECTION, id), payload as Record<string, any>);
  perfTrackWrite(1, 'feature_requests_admin_update');

  sessionCache.items = applyLocalFeatureRequestPatch(sessionCache.items, id, payload);
  return payload;
}
