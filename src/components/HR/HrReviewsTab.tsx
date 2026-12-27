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
  style: React.CSSProperties;
  Icon: React.ComponentType<{ size?: number; className?: string }>;
} {
  if (type === 'good') {
    return {
      label: 'Positive',
      style: {
        backgroundColor: 'var(--color-success-bg)',
        color: 'var(--color-success-text)',
        borderColor: 'var(--color-success-border)',
      },
      Icon: ThumbsUp,
    };
  }
  if (type === 'bad') {
    return {
      label: 'Needs Attention',
      style: {
        backgroundColor: 'var(--color-danger-bg)',
        color: 'var(--color-danger-text)',
        borderColor: 'var(--color-danger-border)',
      },
      Icon: ThumbsDown,
    };
  }
  return {
    label: 'Mixed',
    style: {
      backgroundColor: 'var(--color-warning-bg)',
      color: 'var(--color-warning-text)',
      borderColor: 'var(--color-warning-border)',
    },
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
          className={star <= safe ? 'fill-amber-400 text-amber-400' : ''}
          style={star > safe ? { color: 'var(--color-border-primary)' } : undefined}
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
      <div className="cs-sub-surface rounded-xl p-6 text-center text-xs" style={{ color: 'var(--color-text-muted)' }}>
        Reviews for your own linked profile are private and cannot be viewed.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Active 40-Day Rating Summary & Actions */}
      <div className="cs-sub-surface rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="text-lg font-extrabold font-mono tabular-nums"
              style={{ color: 'var(--color-text-primary)' }}
            >
              {summary.averageRating !== null ? summary.averageRating.toFixed(1) : '—'}
            </span>
            {summary.averageRating !== null && (
              <StarRatingDisplay rating={Math.round(summary.averageRating)} size={14} />
            )}
            <span className="text-xs font-semibold" style={{ color: 'var(--color-text-secondary)' }}>
              {summary.activeCount} active {summary.activeCount === 1 ? 'review' : 'reviews'} (last 40 days)
            </span>
          </div>
          <div
            className="text-[11px] flex flex-wrap items-center gap-2 font-mono tabular-nums"
            style={{ color: 'var(--color-text-muted)' }}
          >
            <span className="font-semibold" style={{ color: 'var(--color-success-text)' }}>
              {summary.goodCount} positive
            </span>
            <span>·</span>
            <span className="font-semibold" style={{ color: 'var(--color-warning-text)' }}>
              {summary.mixedCount} mixed
            </span>
            <span>·</span>
            <span className="font-semibold" style={{ color: 'var(--color-danger-text)' }}>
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
            className="cs-btn-secondary min-h-[32px] px-3 py-1.5 text-xs"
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
              className="cs-btn-primary min-h-[32px] px-3.5 py-1.5 text-xs"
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
          className="sm-glass-card rounded-xl p-4 space-y-3.5"
          style={{ borderColor: 'var(--color-gold-accent)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3
                className="text-xs font-bold uppercase tracking-wider"
                style={{ color: 'var(--color-text-primary)' }}
              >
                New Performance Review
              </h3>
              <p className="text-[11px]" style={{ color: 'var(--color-text-muted)' }}>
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
                  className="p-1 rounded-md transition cursor-pointer"
                >
                  <Star
                    size={18}
                    className={value <= rating ? 'fill-amber-400 text-amber-400' : ''}
                    style={value > rating ? { color: 'var(--color-border-primary)' } : undefined}
                  />
                </button>
              ))}
              <span
                className="ml-1.5 text-xs font-bold font-mono tabular-nums"
                style={{ color: 'var(--color-text-primary)' }}
              >
                {rating}/5
              </span>
            </div>
          </div>

          {formError && (
            <div
              className="rounded-lg border px-3 py-2 text-xs flex items-center gap-2"
              style={{
                backgroundColor: 'var(--color-danger-bg)',
                borderColor: 'var(--color-danger-border)',
                color: 'var(--color-danger-text)',
              }}
            >
              <AlertCircle size={14} className="shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                className="block text-[11px] font-bold mb-1"
                style={{ color: 'var(--color-success-text)' }}
              >
                What Was Good
              </label>
              <textarea
                rows={2}
                maxLength={1500}
                value={goodPoints}
                onChange={(e) => setGoodPoints(e.target.value)}
                placeholder="Strengths, wins, punctuality..."
                className="cs-input"
              />
            </div>

            <div>
              <label
                className="block text-[11px] font-bold mb-1"
                style={{ color: 'var(--color-danger-text)' }}
              >
                What Was Bad
              </label>
              <textarea
                rows={2}
                maxLength={1500}
                value={badPoints}
                onChange={(e) => setBadPoints(e.target.value)}
                placeholder="Mistakes, missed targets, issues..."
                className="cs-input"
              />
            </div>

            <div>
              <label
                className="block text-[11px] font-bold mb-1"
                style={{ color: 'var(--color-warning-text)' }}
              >
                Improvement Needed
              </label>
              <textarea
                rows={2}
                maxLength={1500}
                value={improvement}
                onChange={(e) => setImprovement(e.target.value)}
                placeholder="Specific next steps or training..."
                className="cs-input"
              />
            </div>

            <div>
              <label
                className="block text-[11px] font-bold mb-1"
                style={{ color: 'var(--color-text-secondary)' }}
              >
                Description / Summary
              </label>
              <textarea
                rows={2}
                maxLength={1500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Overall context..."
                className="cs-input"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setShowAddForm(false)}
              className="cs-btn-secondary min-h-[32px] px-3.5 py-1.5 text-xs"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="cs-btn-primary min-h-[32px] px-4 py-1.5 text-xs"
            >
              {submitting && <Loader2 size={13} className="animate-spin" />}
              <span>{submitting ? 'Saving Review...' : 'Submit Review'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Recent (last 7 days) vs Older Tabs */}
      <div
        className="flex items-center gap-1 p-1 rounded-xl w-fit border"
        style={{
          backgroundColor: 'var(--color-surface-muted)',
          borderColor: 'var(--color-border-subtle)',
        }}
      >
        <button
          type="button"
          onClick={() => setBucketTab('recent')}
          className="px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer font-mono tabular-nums"
          style={
            bucketTab === 'recent'
              ? {
                  backgroundColor: 'var(--color-gold-accent)',
                  color: 'var(--color-gold-text-on-accent)',
                }
              : { color: 'var(--color-text-secondary)' }
          }
        >
          Recent (last 7 days) · {recentReviews.length}
        </button>
        <button
          type="button"
          onClick={() => setBucketTab('older')}
          className="px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer font-mono tabular-nums"
          style={
            bucketTab === 'older'
              ? {
                  backgroundColor: 'var(--color-gold-accent)',
                  color: 'var(--color-gold-text-on-accent)',
                }
              : { color: 'var(--color-text-secondary)' }
          }
        >
          Older · {olderReviews.length}
        </button>
      </div>

      {/* Load Error */}
      {loadError && (
        <div
          className="rounded-xl border p-3 flex items-center justify-between gap-2 text-xs"
          style={{
            backgroundColor: 'var(--color-danger-bg)',
            borderColor: 'var(--color-danger-border)',
            color: 'var(--color-danger-text)',
          }}
        >
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} className="shrink-0" />
            <span>{loadError}</span>
          </div>
          <button type="button" onClick={() => void loadFirstPage(true)} className="font-bold underline cursor-pointer">
            Retry
          </button>
        </div>
      )}

      {/* Timeline */}
      {loading && reviews.length === 0 ? (
        <div className="space-y-3">
          <div className="h-24 rounded-xl sm-skeleton" />
          <div className="h-24 rounded-xl sm-skeleton" />
        </div>
      ) : visibleReviews.length === 0 ? (
        <div
          className="cs-sub-surface rounded-xl border-dashed p-6 text-center text-xs"
          style={{ color: 'var(--color-text-muted)' }}
        >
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
              <div key={rev.id} className="cs-sub-surface rounded-xl p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-semibold"
                      style={chip.style}
                    >
                      <ChipIcon size={11} />
                      <span>{chip.label}</span>
                    </span>
                    <StarRatingDisplay rating={rev.rating} size={13} />
                    <span
                      className="text-xs font-bold font-mono tabular-nums"
                      style={{ color: 'var(--color-text-primary)' }}
                    >
                      {rev.rating}/5
                    </span>
                  </div>

                  <div
                    className="text-[11px] flex flex-wrap items-center gap-1.5"
                    style={{ color: 'var(--color-text-muted)' }}
                  >
                    <Clock size={11} />
                    <span className="font-mono tabular-nums font-medium">{expiryLabel}</span>
                  </div>
                </div>

                <div className="text-[11px] flex items-center gap-1.5" style={{ color: 'var(--color-text-muted)' }}>
                  <span className="font-semibold" style={{ color: 'var(--color-text-primary)' }}>
                    {rev.reviewerName}
                  </span>
                  <span>·</span>
                  <span className="font-mono tabular-nums">{formatDhakaDisplayDate(rev.reviewDate)}</span>
                </div>

                <div className="space-y-1.5 text-xs pt-1" style={{ color: 'var(--color-text-secondary)' }}>
                  {rev.goodPoints && (
                    <p>
                      <span className="font-bold" style={{ color: 'var(--color-success-text)' }}>
                        Good:{' '}
                      </span>
                      {rev.goodPoints}
                    </p>
                  )}
                  {rev.badPoints && (
                    <p>
                      <span className="font-bold" style={{ color: 'var(--color-danger-text)' }}>
                        Bad:{' '}
                      </span>
                      {rev.badPoints}
                    </p>
                  )}
                  {rev.improvement && (
                    <p>
                      <span className="font-bold" style={{ color: 'var(--color-warning-text)' }}>
                        Improvement:{' '}
                      </span>
                      {rev.improvement}
                    </p>
                  )}
                  {rev.description && <p style={{ color: 'var(--color-text-secondary)' }}>{rev.description}</p>}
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
                className="cs-btn-secondary"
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
