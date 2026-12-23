import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Clock,
  Loader2,
  MessageSquarePlus,
  RefreshCw,
  Star,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';
import type {
  HrReview,
  HrReviewIndexEntry,
  HrReviewType,
  HrStaffProfile,
  RolePermissionsMap,
  UserProfile,
} from '../../types';
import { hasPermission } from '../../preOrders/constants';
import {
  canViewerSeeHrReviews,
  formatReviewExpiryLabel,
  getHrReviewType,
  getProfileRatingSummary,
  isHrReviewActive,
  isReviewWithinLast7Days,
  validateHrReviewInput,
} from '../../hr/hrCalculations';
import { addHrStaffReview, getHrReviewsPage } from '../../firebase/hrReviewsDb';
import { formatDhakaDisplayDate } from '../../utils/dhakaDate';
import { useToast } from '../../design-system/Toast';

interface HrReviewsTabProps {
  profile: HrStaffProfile;
  currentUser: UserProfile;
  rolePermissions: RolePermissionsMap | null;
  onReviewCreated: (hrDocId: string, nextReviewIndex: HrReviewIndexEntry[]) => void;
}

type ReviewBucketTab = 'recent' | 'older';

export function getReviewChipMeta(type: HrReviewType): {
  label: string;
  className: string;
  Icon: React.ComponentType<{ size?: number; className?: string }>;
} {
  if (type === 'good') {
    return {
      label: 'Positive',
      className:
        'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
      Icon: ThumbsUp,
    };
  }
  if (type === 'bad') {
    return {
      label: 'Needs Attention',
      className:
        'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25',
      Icon: ThumbsDown,
    };
  }
  return {
    label: 'Mixed',
    className:
      'bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/25',
    Icon: AlertCircle,
  };
}

export const StarRatingDisplay: React.FC<{ rating: number; size?: number }> = ({
  rating,
  size = 13,
}) => {
  const safe = Math.max(0, Math.min(5, Math.round(rating)));
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={`${safe} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((star) => (
        <Star
          key={star}
          size={size}
          className={
            star <= safe
              ? 'fill-amber-400 text-amber-500'
              : 'text-slate-300 dark:text-slate-700'
          }
        />
      ))}
    </span>
  );
};

export const HrReviewsTab: React.FC<HrReviewsTabProps> = ({
  profile,
  currentUser,
  rolePermissions,
  onReviewCreated,
}) => {
  const { showToast } = useToast();
  const allowedToSee = canViewerSeeHrReviews(profile, currentUser?.id);
  const canAddReview =
    allowedToSee && hasPermission(currentUser, rolePermissions, 'hrReview');

  const [reviews, setReviews] = useState<HrReview[]>([]);
  const [cursor, setCursor] = useState<unknown | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [bucketTab, setBucketTab] = useState<ReviewBucketTab>('recent');

  // Add Review Form State
  const [showAddForm, setShowAddForm] = useState(false);
  const [rating, setRating] = useState<number>(5);
  const [goodPoints, setGoodPoints] = useState('');
  const [badPoints, setBadPoints] = useState('');
  const [improvement, setImprovement] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  const nowMs = Date.now();
  const summary = useMemo(
    () => getProfileRatingSummary(profile, currentUser?.id, nowMs),
    [profile, currentUser?.id, nowMs]
  );

  const loadFirstPage = useCallback(
    async (forceRefresh = false) => {
      if (!allowedToSee) return;
      setLoading(true);
      setLoadError('');
      try {
        const res = await getHrReviewsPage(profile.id, { forceRefresh });
        setReviews(res.items);
        setCursor(res.cursor);
        setHasMore(res.hasMore);
      } catch (err: any) {
        setLoadError(err?.message || 'Unable to load HR reviews.');
      } finally {
        setLoading(false);
      }
    },
    [allowedToSee, profile.id]
  );

  // Lazy-loads strictly when the Reviews tab mounts; 2-minute cache returns 0 reads on quick reopen; never writes.
  useEffect(() => {
    void loadFirstPage(false);
  }, [loadFirstPage]);

  const handleLoadMore = async () => {
    if (!cursor || loadingMore || !hasMore) return;
    setLoadingMore(true);
    setLoadError('');
    try {
      const res = await getHrReviewsPage(profile.id, { cursor });
      setReviews((prev) => {
        const seen = new Set(prev.map((r) => r.id));
        const combined = [...prev];
        for (const item of res.items) {
          if (!seen.has(item.id)) combined.push(item);
        }
        return combined;
      });
      setCursor(res.cursor);
      setHasMore(res.hasMore);
    } catch (err: any) {
      setLoadError(err?.message || 'Failed to load older reviews.');
    } finally {
      setLoadingMore(false);
    }
  };

  const activeReviews = useMemo(() => {
    const currentNow = Date.now();
    return reviews.filter((r) => isHrReviewActive(r.expiresAtMs, currentNow));
  }, [reviews]);

  const recentReviews = useMemo(() => {
    const currentNow = Date.now();
    return activeReviews.filter((r) => isReviewWithinLast7Days(r.createdAtMs, currentNow));
  }, [activeReviews]);

  const olderReviews = useMemo(() => {
    const currentNow = Date.now();
    return activeReviews.filter((r) => !isReviewWithinLast7Days(r.createdAtMs, currentNow));
  }, [activeReviews]);

  const visibleReviews = bucketTab === 'recent' ? recentReviews : olderReviews;

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAddReview || submitting) return;

    const input = {
      goodPoints: goodPoints.trim(),
      badPoints: badPoints.trim(),
      improvement: improvement.trim(),
      description: description.trim(),
      rating,
    };

    const check = validateHrReviewInput(input, profile, currentUser.id);
    if (!check.valid) {
      setFormError(check.message);
      return;
    }

    setSubmitting(true);
    setFormError('');
    try {
      const { review, nextReviewIndex } = await addHrStaffReview(
        profile.id,
        input,
        profile,
        currentUser,
        rolePermissions
      );
      setReviews((prev) => [review, ...prev.filter((r) => r.id !== review.id)]);
      onReviewCreated(profile.id, nextReviewIndex);
      setGoodPoints('');
      setBadPoints('');
      setImprovement('');
      setDescription('');
      setRating(5);
      setShowAddForm(false);
      setBucketTab('recent');
      showToast('HR review saved (auto-expires after 40 days).', 'success');
    } catch (err: any) {
      setFormError(err?.message || 'Could not submit review.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!allowedToSee) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
        Reviews for your own linked profile are private and cannot be viewed.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Active 40-Day Rating Summary & Actions */}
      <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-lg font-extrabold text-slate-900 dark:text-white tabular-nums">
              {summary.averageRating !== null ? summary.averageRating.toFixed(1) : '—'}
            </span>
            {summary.averageRating !== null && (
              <StarRatingDisplay rating={Math.round(summary.averageRating)} size={14} />
            )}
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              {summary.activeCount} active {summary.activeCount === 1 ? 'review' : 'reviews'} (last 40 days)
            </span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2 tabular-nums">
            <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
              {summary.goodCount} positive
            </span>
            <span>·</span>
            <span className="text-amber-600 dark:text-amber-400 font-semibold">
              {summary.mixedCount} mixed
            </span>
            <span>·</span>
            <span className="text-rose-600 dark:text-rose-400 font-semibold">
              {summary.badCount} needs attention
            </span>
            <span>·</span>
            <span>Auto-removed after 40 days</span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadFirstPage(true)}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>

          {canAddReview && (
            <button
              type="button"
              onClick={() => {
                setShowAddForm((prev) => !prev);
                setFormError('');
              }}
              className="px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-amber-400 text-xs font-bold transition flex items-center gap-1.5 cursor-pointer"
            >
              {showAddForm ? <X size={13} /> : <MessageSquarePlus size={13} />}
              <span>{showAddForm ? 'Cancel' : 'Add Review'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Add Review Form (Immutable create-only) */}
      {showAddForm && canAddReview && (
        <form
          onSubmit={handleSubmitReview}
          className="rounded-xl border border-teal-500/35 bg-white/95 dark:bg-slate-900/90 p-4 space-y-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                New Performance Review
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Reviews are permanent for 40 days (no edits or deletions) and auto-expire afterwards.
              </p>
            </div>
            <div className="flex items-center gap-1">
              {[1, 2, 3, 4, 5].map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setRating(value)}
                  aria-label={`Rate ${value} star${value === 1 ? '' : 's'}`}
                  className="p-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
                >
                  <Star
                    size={18}
                    className={
                      value <= rating
                        ? 'fill-amber-400 text-amber-500'
                        : 'text-slate-300 dark:text-slate-700'
                    }
                  />
                </button>
              ))}
              <span className="ml-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 tabular-nums">
                {rating}/5
              </span>
            </div>
          </div>

          {formError && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
              <AlertCircle size={14} className="shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-emerald-700 dark:text-emerald-400 mb-1">
                What Was Good
              </label>
              <textarea
                rows={2}
                maxLength={1500}
                value={goodPoints}
                onChange={(e) => setGoodPoints(e.target.value)}
                placeholder="Strengths, wins, punctuality..."
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-rose-700 dark:text-rose-400 mb-1">
                What Was Bad
              </label>
              <textarea
                rows={2}
                maxLength={1500}
                value={badPoints}
                onChange={(e) => setBadPoints(e.target.value)}
                placeholder="Mistakes, missed targets, issues..."
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-amber-700 dark:text-amber-400 mb-1">
                Improvement Needed
              </label>
              <textarea
                rows={2}
                maxLength={1500}
                value={improvement}
                onChange={(e) => setImprovement(e.target.value)}
                placeholder="Specific next steps or training..."
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                Description / Summary
              </label>
              <textarea
                rows={2}
                maxLength={1500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Overall context..."
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setShowAddForm(false)}
              className="px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-1.5 rounded-lg bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-amber-400 text-xs font-bold transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {submitting && <Loader2 size={13} className="animate-spin" />}
              <span>{submitting ? 'Saving Review...' : 'Submit Review'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Recent (last 7 days) vs Older Tabs */}
      <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 w-fit">
        <button
          type="button"
          onClick={() => setBucketTab('recent')}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer tabular-nums ${
            bucketTab === 'recent'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          Recent (last 7 days) · {recentReviews.length}
        </button>
        <button
          type="button"
          onClick={() => setBucketTab('older')}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer tabular-nums ${
            bucketTab === 'older'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          Older · {olderReviews.length}
        </button>
      </div>

      {/* Load Error */}
      {loadError && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-3 flex items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-300">
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} className="shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadFirstPage(true)}
            className="font-bold underline cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Timeline */}
      {loading && reviews.length === 0 ? (
        <div className="space-y-3 animate-pulse">
          <div className="h-24 rounded-xl bg-slate-200/70 dark:bg-slate-800/70" />
          <div className="h-24 rounded-xl bg-slate-200/70 dark:bg-slate-800/70" />
        </div>
      ) : visibleReviews.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
          {activeReviews.length === 0
            ? 'No active reviews within the last 40 days.'
            : bucketTab === 'recent'
            ? 'No reviews submitted in the last 7 days.'
            : 'No older active reviews (8–40 days).'}
        </div>
      ) : (
        <div className="space-y-3">
          {visibleReviews.map((rev) => {
            const type = getHrReviewType(rev.rating);
            const chip = getReviewChipMeta(type);
            const ChipIcon = chip.Icon;
            const expiryLabel = formatReviewExpiryLabel(rev.expiresAtMs, Date.now());

            return (
              <div
                key={rev.id}
                className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-slate-900/75 p-4 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-semibold ${chip.className}`}
                    >
                      <ChipIcon size={11} />
                      <span>{chip.label}</span>
                    </span>
                    <StarRatingDisplay rating={rev.rating} size={13} />
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-100 tabular-nums">
                      {rev.rating}/5
                    </span>
                  </div>

                  <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-1.5">
                    <Clock size={11} />
                    <span className="tabular-nums font-medium">{expiryLabel}</span>
                  </div>
                </div>

                <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    {rev.reviewerName}
                  </span>
                  <span>·</span>
                  <span className="tabular-nums">
                    {formatDhakaDisplayDate(rev.reviewDate)}
                  </span>
                </div>

                <div className="space-y-1.5 text-xs text-slate-700 dark:text-slate-200 pt-1">
                  {rev.goodPoints && (
                    <p>
                      <span className="font-bold text-emerald-700 dark:text-emerald-400">
                        Good:{' '}
                      </span>
                      {rev.goodPoints}
                    </p>
                  )}
                  {rev.badPoints && (
                    <p>
                      <span className="font-bold text-rose-700 dark:text-rose-400">
                        Bad:{' '}
                      </span>
                      {rev.badPoints}
                    </p>
                  )}
                  {rev.improvement && (
                    <p>
                      <span className="font-bold text-amber-700 dark:text-amber-400">
                        Improvement:{' '}
                      </span>
                      {rev.improvement}
                    </p>
                  )}
                  {rev.description && (
                    <p className="text-slate-600 dark:text-slate-300">{rev.description}</p>
                  )}
                </div>
              </div>
            );
          })}

          {hasMore && (
            <div className="pt-1 flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={handleLoadMore}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {loadingMore && <Loader2 size={13} className="animate-spin" />}
                <span>{loadingMore ? 'Loading more...' : 'Load more reviews'}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
