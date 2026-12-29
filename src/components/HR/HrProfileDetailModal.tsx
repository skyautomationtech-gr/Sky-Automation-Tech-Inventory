import React, { useState } from 'react';
import SafeModalPortal from '../SafeModalPortal';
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
  style: React.CSSProperties;
  Icon: React.ComponentType<{ size?: number; className?: string }>;
} {
  switch (status) {
    case 'Active':
      return {
        label: 'Active',
        style: {
          backgroundColor: 'var(--color-success-bg)',
          color: 'var(--color-success-text)',
          borderColor: 'var(--color-success-border)',
        },
        Icon: CheckCircle2,
      };
    case 'Contract Expired':
      return {
        label: 'Contract Expired',
        style: {
          backgroundColor: 'var(--color-danger-bg)',
          color: 'var(--color-danger-text)',
          borderColor: 'var(--color-danger-border)',
        },
        Icon: Clock,
      };
    case 'Suspended':
      return {
        label: 'Suspended',
        style: {
          backgroundColor: 'var(--color-warning-bg)',
          color: 'var(--color-warning-text)',
          borderColor: 'var(--color-warning-border)',
        },
        Icon: Ban,
      };
    case 'Inactive':
    default:
      return {
        label: 'Inactive',
        style: {
          backgroundColor: 'var(--color-surface-muted)',
          color: 'var(--color-text-muted)',
          borderColor: 'var(--color-border-primary)',
        },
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
    <SafeModalPortal isOpen onClose={onClose}>
    <div
      className="fixed inset-0 z-50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto"
      style={{ backgroundColor: 'var(--color-overlay)' }}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="hr-profile-detail-title"
    >
      <div
        className="sm-glass-card sm-modal-enter w-full sm:max-w-2xl rounded-t-3xl sm:rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header Banner */}
        <div
          className="px-5 pt-4 pb-3 border-b space-y-3"
          style={{
            borderColor: 'var(--color-border-subtle)',
            backgroundColor: 'var(--color-surface-card)',
          }}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              <div
                className="w-14 h-14 rounded-2xl overflow-hidden border flex items-center justify-center font-bold text-lg shrink-0"
                style={{
                  backgroundColor: 'var(--color-surface-muted)',
                  borderColor: 'var(--color-border-primary)',
                  color: 'var(--color-gold-accent)',
                }}
              >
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
                    className="text-base sm:text-lg font-extrabold truncate"
                    style={{ color: 'var(--color-text-primary)' }}
                  >
                    {profile.fullName}
                  </h2>
                  <span
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold"
                    style={statusMeta.style}
                  >
                    <StatusIcon size={12} />
                    <span>{statusMeta.label}</span>
                  </span>
                </div>
                <div
                  className="text-xs font-mono flex flex-wrap items-center gap-x-2 gap-y-0.5"
                  style={{ color: 'var(--color-text-muted)' }}
                >
                  <span className="font-bold" style={{ color: 'var(--color-text-primary)' }}>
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
              className="p-2 rounded-xl transition cursor-pointer shrink-0"
              style={{ color: 'var(--color-text-muted)' }}
            >
              <X size={18} />
            </button>
          </div>

          {/* Profile / Reviews Tabs */}
          <div
            className="flex items-center gap-1 p-1 rounded-xl w-fit border"
            style={{
              backgroundColor: 'var(--color-surface-muted)',
              borderColor: 'var(--color-border-subtle)',
            }}
          >
            <button
              type="button"
              onClick={() => setActiveTab('overview')}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 cursor-pointer"
              style={
                activeTab === 'overview'
                  ? {
                      backgroundColor: 'var(--color-gold-accent)',
                      color: 'var(--color-gold-text-on-accent)',
                    }
                  : { color: 'var(--color-text-secondary)' }
              }
            >
              <User size={13} />
              <span>Profile Overview</span>
            </button>
            {canSeeReviews && (
              <button
                type="button"
                onClick={() => setActiveTab('reviews')}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 cursor-pointer tabular-nums"
                style={
                  activeTab === 'reviews'
                    ? {
                        backgroundColor: 'var(--color-gold-accent)',
                        color: 'var(--color-gold-text-on-accent)',
                      }
                    : { color: 'var(--color-text-secondary)' }
                }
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
              <div className="cs-sub-surface rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div
                    className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider"
                    style={{ color: 'var(--color-text-primary)' }}
                  >
                    <Calendar size={14} style={{ color: 'var(--color-gold-accent)' }} />
                    <span>Contract &amp; Tenure</span>
                  </div>
                  <span
                    className="text-xs font-semibold font-mono tabular-nums"
                    style={{
                      color:
                        effectiveStatus === 'Contract Expired' || remainingDays < 0
                          ? 'var(--color-danger-text)'
                          : endingSoon
                          ? 'var(--color-warning-text)'
                          : 'var(--color-success-text)',
                    }}
                  >
                    {remainingLabel}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                  {[
                    { label: 'Joining Date', val: formatDhakaDisplayDate(profile.joiningDate) },
                    { label: 'Tenure', val: tenure },
                    { label: 'Contract Start', val: formatDhakaDisplayDate(profile.contractStartDate) },
                    { label: 'Contract End', val: formatDhakaDisplayDate(profile.contractEndDate) },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="rounded-lg p-2.5 border"
                      style={{
                        backgroundColor: 'var(--color-surface-card)',
                        borderColor: 'var(--color-border-subtle)',
                      }}
                    >
                      <p
                        className="text-[10px] font-semibold uppercase tracking-wider"
                        style={{ color: 'var(--color-text-muted)' }}
                      >
                        {item.label}
                      </p>
                      <p
                        className="text-xs font-bold font-mono mt-0.5 tabular-nums"
                        style={{ color: 'var(--color-text-primary)' }}
                      >
                        {item.val}
                      </p>
                    </div>
                  ))}
                </div>

                <div
                  className="flex flex-wrap items-center justify-between gap-2 text-xs pt-2 border-t"
                  style={{ borderColor: 'var(--color-border-subtle)', color: 'var(--color-text-muted)' }}
                >
                  <span>
                    Contract term:{' '}
                    <strong className="font-mono tabular-nums" style={{ color: 'var(--color-text-primary)' }}>
                      {profile.contractMonths} {profile.contractMonths === 1 ? 'month' : 'months'}
                    </strong>
                  </span>
                  <span>
                    Stored status:{' '}
                    <strong style={{ color: 'var(--color-text-primary)' }}>{profile.status}</strong>
                    {effectiveStatus !== profile.status && (
                      <span style={{ color: 'var(--color-danger-text)' }}>
                        {' '}
                        · Overridden to Contract Expired
                      </span>
                    )}
                  </span>
                </div>
              </div>

              {/* Contact & Emergency Section */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="cs-sub-surface rounded-xl p-4 space-y-2.5">
                  <div
                    className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider"
                    style={{ color: 'var(--color-text-primary)' }}
                  >
                    <Phone size={14} style={{ color: 'var(--color-gold-accent)' }} />
                    <span>Direct Contact</span>
                  </div>
                  <div className="space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span style={{ color: 'var(--color-text-muted)' }}>Phone</span>
                      <span className="font-mono font-semibold tabular-nums" style={{ color: 'var(--color-text-primary)' }}>
                        {profile.phone}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1" style={{ color: 'var(--color-text-muted)' }}>
                        <Mail size={12} /> Email
                      </span>
                      <span className="font-medium truncate" style={{ color: 'var(--color-text-secondary)' }}>
                        {profile.email || 'Not provided'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1" style={{ color: 'var(--color-text-muted)' }}>
                        <Link2 size={12} /> Linked App User
                      </span>
                      <span className="font-medium truncate" style={{ color: 'var(--color-text-secondary)' }}>
                        {profile.linkedUserName
                          ? `${profile.linkedUserName}`
                          : profile.linkedUserUid
                          ? profile.linkedUserUid
                          : 'None'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="cs-sub-surface rounded-xl p-4 space-y-2.5">
                  <div
                    className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider"
                    style={{ color: 'var(--color-text-primary)' }}
                  >
                    <ShieldAlert size={14} style={{ color: 'var(--color-warning-text)' }} />
                    <span>Emergency Contact</span>
                  </div>
                  <div className="space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span style={{ color: 'var(--color-text-muted)' }}>Contact Name</span>
                      <span className="font-semibold truncate" style={{ color: 'var(--color-text-primary)' }}>
                        {profile.emergencyContactName || 'Not provided'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span style={{ color: 'var(--color-text-muted)' }}>Emergency Phone</span>
                      <span className="font-mono font-semibold tabular-nums" style={{ color: 'var(--color-text-primary)' }}>
                        {profile.emergencyContactPhone || 'Not provided'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Quick Active 40-day Rating Callout (0 extra reads) */}
              {canSeeReviews && ratingSummary && (
                <div className="cs-sub-surface rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold" style={{ color: 'var(--color-text-primary)' }}>
                      Active Review Score (last 40 days)
                    </p>
                    <div
                      className="flex items-center gap-2 text-xs font-mono tabular-nums"
                      style={{ color: 'var(--color-text-secondary)' }}
                    >
                      {ratingSummary.averageRating !== null ? (
                        <>
                          <StarRatingDisplay rating={Math.round(ratingSummary.averageRating)} size={13} />
                          <span className="font-bold" style={{ color: 'var(--color-text-primary)' }}>
                            {ratingSummary.averageRating.toFixed(1)}
                          </span>
                          <span>
                            · {ratingSummary.activeCount}{' '}
                            {ratingSummary.activeCount === 1 ? 'review' : 'reviews'}
                          </span>
                        </>
                      ) : (
                        <span style={{ color: 'var(--color-text-muted)' }}>
                          No active reviews in the last 40 days
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('reviews')}
                    className="cs-btn-secondary min-h-[32px] px-3 py-1.5 text-xs"
                  >
                    Open Reviews Tab
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div
          className="px-5 py-3.5 border-t flex items-center justify-between gap-3"
          style={{
            borderColor: 'var(--color-border-subtle)',
            backgroundColor: 'var(--color-surface-card)',
          }}
        >
          <button type="button" onClick={onClose} className="cs-btn-secondary">
            Close
          </button>

          {canManageHr && (
            <button type="button" onClick={() => onEdit(profile)} className="cs-btn-primary">
              <Edit3 size={14} />
              <span>Edit HR Profile</span>
            </button>
          )}
        </div>
      </div>
    </div>
    </SafeModalPortal>
  );
};

