import React, { useState } from 'react';
import {
  Ban,
  Calendar,
  CheckCircle2,
  Clock,
  Edit3,
  Link2,
  Mail,
  MessageSquare,
  PauseCircle,
  Phone,
  ShieldAlert,
  User,
  X,
} from 'lucide-react';
import type {
  HrDisplayStatus,
  HrReviewIndexEntry,
  HrStaffProfile,
  RolePermissionsMap,
  UserProfile,
} from '../../types';
import {
  calculateTenureLabel,
  canViewerSeeHrReviews,
  formatContractRemainingLabel,
  getContractRemainingDays,
  getEffectiveHrStatus,
  getProfileRatingSummary,
  isContractEndingSoon,
} from '../../hr/hrCalculations';
import { formatDhakaDisplayDate, getDhakaIsoDate } from '../../utils/dhakaDate';
import { imgUrl } from '../../utils/imgUrl';
import { HrReviewsTab, StarRatingDisplay } from './HrReviewsTab';

interface HrProfileDetailModalProps {
  profile: HrStaffProfile;
  currentUser: UserProfile;
  rolePermissions: RolePermissionsMap | null;
  canManageHr: boolean;
  initialTab?: 'overview' | 'reviews';
  onClose: () => void;
  onEdit: (profile: HrStaffProfile) => void;
  onReviewCreated: (hrDocId: string, nextReviewIndex: HrReviewIndexEntry[]) => void;
}

export function getHrStatusBadgeMeta(status: HrDisplayStatus): {
  label: HrDisplayStatus;
  className: string;
  Icon: React.ComponentType<{ size?: number; className?: string }>;
} {
  switch (status) {
    case 'Active':
      return {
        label: 'Active',
        className:
          'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
        Icon: CheckCircle2,
      };
    case 'Contract Expired':
      return {
        label: 'Contract Expired',
        className:
          'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25',
        Icon: Clock,
      };
    case 'Suspended':
      return {
        label: 'Suspended',
        className:
          'bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/25',
        Icon: Ban,
      };
    case 'Inactive':
    default:
      return {
        label: 'Inactive',
        className:
          'bg-slate-500/12 text-slate-700 dark:text-slate-300 border-slate-400/30',
        Icon: PauseCircle,
      };
  }
}

export function getInitials(name: string): string {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'HR';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export const HrProfileDetailModal: React.FC<HrProfileDetailModalProps> = ({
  profile,
  currentUser,
  rolePermissions,
  canManageHr,
  initialTab = 'overview',
  onClose,
  onEdit,
  onReviewCreated,
}) => {
  const canSeeReviews = canViewerSeeHrReviews(profile, currentUser?.id);
  const [activeTab, setActiveTab] = useState<'overview' | 'reviews'>(
    initialTab === 'reviews' && canSeeReviews ? 'reviews' : 'overview'
  );

  const todayIso = getDhakaIsoDate();
  const effectiveStatus = getEffectiveHrStatus(profile, todayIso);
  const statusMeta = getHrStatusBadgeMeta(effectiveStatus);
  const StatusIcon = statusMeta.Icon;
  const tenure = calculateTenureLabel(profile.joiningDate, todayIso);
  const remainingLabel = formatContractRemainingLabel(profile, todayIso);
  const remainingDays = getContractRemainingDays(profile.contractEndDate, todayIso);
  const endingSoon = isContractEndingSoon(profile, todayIso, 30);
  const ratingSummary = canSeeReviews
    ? getProfileRatingSummary(profile, currentUser?.id)
    : null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="hr-profile-detail-title"
    >
      <div
        className="w-full sm:max-w-2xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border border-slate-200/80 dark:border-slate-800 rounded-t-3xl sm:rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header Banner */}
        <div className="px-5 pt-4 pb-3 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/50 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-14 h-14 rounded-2xl overflow-hidden border border-slate-200/80 dark:border-slate-700 bg-gradient-to-br from-slate-800 to-slate-950 text-amber-300 flex items-center justify-center font-bold text-lg shrink-0">
                {profile.photoUrl ? (
                  <img
                    src={imgUrl(profile.photoUrl, 'card')}
                    alt={profile.fullName}
                    className="w-full h-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span>{getInitials(profile.fullName)}</span>
                )}
              </div>
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="hr-profile-detail-title"
                    className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white truncate"
                  >
                    {profile.fullName}
                  </h2>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold ${statusMeta.className}`}
                  >
                    <StatusIcon size={12} />
                    <span>{statusMeta.label}</span>
                  </span>
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 font-mono flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="font-bold text-slate-700 dark:text-slate-200">
                    {profile.hrId}
                  </span>
                  <span>·</span>
                  <span>Joined {formatDhakaDisplayDate(profile.joiningDate)}</span>
                  <span>·</span>
                  <span>{tenure}</span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close HR profile"
              className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition cursor-pointer shrink-0"
            >
              <X size={18} />
            </button>
          </div>

          {/* Profile / Reviews Tabs */}
          <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/80 w-fit">
            <button
              type="button"
              onClick={() => setActiveTab('overview')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'overview'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <User size={13} />
              <span>Profile Overview</span>
            </button>
            {canSeeReviews && (
              <button
                type="button"
                onClick={() => setActiveTab('reviews')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 cursor-pointer tabular-nums ${
                  activeTab === 'reviews'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <MessageSquare size={13} />
                <span>
                  Reviews{ratingSummary ? ` (${ratingSummary.activeCount})` : ''}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {activeTab === 'reviews' && canSeeReviews ? (
            <HrReviewsTab
              profile={profile}
              currentUser={currentUser}
              rolePermissions={rolePermissions}
              onReviewCreated={onReviewCreated}
            />
          ) : (
            <>
              {/* Contract & Tenure Section */}
              <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                    <Calendar size={14} className="text-teal-600 dark:text-teal-400" />
                    <span>Contract &amp; Tenure</span>
                  </div>
                  <span
                    className={`text-xs font-semibold tabular-nums ${
                      effectiveStatus === 'Contract Expired' || remainingDays < 0
                        ? 'text-rose-600 dark:text-rose-400'
                        : endingSoon
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {remainingLabel}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                  <div className="bg-white/90 dark:bg-slate-900/80 border border-slate-200/70 dark:border-slate-800 rounded-lg p-2.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Joining Date
                    </p>
                    <p className="text-xs font-bold text-slate-900 dark:text-slate-100 mt-0.5 tabular-nums">
                      {formatDhakaDisplayDate(profile.joiningDate)}
                    </p>
                  </div>
                  <div className="bg-white/90 dark:bg-slate-900/80 border border-slate-200/70 dark:border-slate-800 rounded-lg p-2.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Tenure
                    </p>
                    <p className="text-xs font-bold text-slate-900 dark:text-slate-100 mt-0.5 tabular-nums">
                      {tenure}
                    </p>
                  </div>
                  <div className="bg-white/90 dark:bg-slate-900/80 border border-slate-200/70 dark:border-slate-800 rounded-lg p-2.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Contract Start
                    </p>
                    <p className="text-xs font-bold text-slate-900 dark:text-slate-100 mt-0.5 tabular-nums">
                      {formatDhakaDisplayDate(profile.contractStartDate)}
                    </p>
                  </div>
                  <div className="bg-white/90 dark:bg-slate-900/80 border border-slate-200/70 dark:border-slate-800 rounded-lg p-2.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Contract End
                    </p>
                    <p className="text-xs font-bold text-slate-900 dark:text-slate-100 mt-0.5 tabular-nums">
                      {formatDhakaDisplayDate(profile.contractEndDate)}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-200/70 dark:border-slate-800/80">
                  <span>
                    Contract term:{' '}
                    <strong className="text-slate-800 dark:text-slate-200 tabular-nums">
                      {profile.contractMonths} {profile.contractMonths === 1 ? 'month' : 'months'}
                    </strong>
                  </span>
                  <span>
                    Stored status:{' '}
                    <strong className="text-slate-800 dark:text-slate-200">
                      {profile.status}
                    </strong>
                    {effectiveStatus !== profile.status && (
                      <span className="text-rose-600 dark:text-rose-400">
                        {' '}
                        · Overridden to Contract Expired
                      </span>
                    )}
                  </span>
                </div>
              </div>

              {/* Contact & Emergency Section */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60 p-4 space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                    <Phone size={14} className="text-slate-400" />
                    <span>Direct Contact</span>
                  </div>
                  <div className="space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">Phone</span>
                      <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                        {profile.phone}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1">
                        <Mail size={12} /> Email
                      </span>
                      <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                        {profile.email || 'Not provided'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1">
                        <Link2 size={12} /> Linked App User
                      </span>
                      <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                        {profile.linkedUserName
                          ? `${profile.linkedUserName}`
                          : profile.linkedUserUid
                          ? profile.linkedUserUid
                          : 'None'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60 p-4 space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                    <ShieldAlert size={14} className="text-amber-500" />
                    <span>Emergency Contact</span>
                  </div>
                  <div className="space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">Contact Name</span>
                      <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {profile.emergencyContactName || 'Not provided'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">Emergency Phone</span>
                      <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                        {profile.emergencyContactPhone || 'Not provided'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Quick Active 40-day Rating Callout (0 extra reads) */}
              {canSeeReviews && ratingSummary && (
                <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/30 p-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold text-slate-800 dark:text-slate-100">
                      Active Review Score (last 40 days)
                    </p>
                    <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                      {ratingSummary.averageRating !== null ? (
                        <>
                          <StarRatingDisplay rating={Math.round(ratingSummary.averageRating)} size={13} />
                          <span className="font-bold text-slate-900 dark:text-white">
                            {ratingSummary.averageRating.toFixed(1)}
                          </span>
                          <span>
                            · {ratingSummary.activeCount}{' '}
                            {ratingSummary.activeCount === 1 ? 'review' : 'reviews'}
                          </span>
                        </>
                      ) : (
                        <span className="text-slate-500 dark:text-slate-400">
                          No active reviews in the last 40 days
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('reviews')}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-teal-700 dark:text-teal-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
                  >
                    Open Reviews Tab
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200/70 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/50 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
          >
            Close
          </button>

          {canManageHr && (
            <button
              type="button"
              onClick={() => onEdit(profile)}
              className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-amber-400 text-xs font-bold transition flex items-center gap-1.5 cursor-pointer"
            >
              <Edit3 size={14} />
              <span>Edit HR Profile</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

