import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Edit3,
  Eye,
  Lock,
  MessageSquare,
  Phone,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  Users,
  X,
} from 'lucide-react';
import type {
  HrDisplayStatus,
  HrReviewIndexEntry,
  HrStaffProfile,
  RolePermissionsMap,
  UserProfile,
} from '../../types';
import { hasPermission } from '../../preOrders/constants';
import {
  calculateTenureLabel,
  canViewerSeeHrReviews,
  computeHrDashboardMetrics,
  computeHrDashboardReviewStats,
  filterHrStaffList,
  formatContractRemainingLabel,
  getContractRemainingDays,
  getEffectiveHrStatus,
  getProfileRatingSummary,
  isContractEndingSoon,
  type HrStaffWriteInput,
} from '../../hr/hrCalculations';
import {
  createHrStaff,
  getCachedHrStaffSync,
  getHrStaffList,
  updateHrStaff,
} from '../../firebase/hrDb';
import { formatDhakaDisplayDate, getDhakaIsoDate } from '../../utils/dhakaDate';
import { imgUrl } from '../../utils/imgUrl';
import { useToast } from '../../design-system/Toast';
import {
  HrProfileDetailModal,
  getHrStatusBadgeMeta,
  getInitials,
} from './HrProfileDetailModal';
import { getReviewChipMeta, StarRatingDisplay } from './HrReviewsTab';
import { HrStaffFormModal } from './HrStaffFormModal';

interface HrManagementViewProps {
  user: UserProfile;
  rolePermissions: RolePermissionsMap | null;
}

type FilterOptionId = 'all' | HrDisplayStatus | 'ending_30';

export default function HrManagementView({
  user,
  rolePermissions,
}: HrManagementViewProps) {
  const { showToast } = useToast();

  const canViewHr = hasPermission(user, rolePermissions, 'hrView');
  const isSuperAdmin =
    user?.role === 'superadmin' || (user?.role as string) === 'super_admin';
  const canManageHr = isSuperAdmin && hasPermission(user, rolePermissions, 'hrManage');

  const [staffList, setStaffList] = useState<HrStaffProfile[]>(
    () => getCachedHrStaffSync() ?? []
  );
  const [loading, setLoading] = useState<boolean>(
    () => canViewHr && getCachedHrStaffSync() === null
  );
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<FilterOptionId>('all');

  const [detailState, setDetailState] = useState<{
    profile: HrStaffProfile;
    initialTab: 'overview' | 'reviews';
  } | null>(null);
  const [formState, setFormState] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    target: HrStaffProfile | null;
  }>({ open: false, mode: 'create', target: null });

  const todayIso = getDhakaIsoDate();

  const loadData = useCallback(
    async (force = false) => {
      if (!canViewHr) return;
      if (force) setRefreshing(true);
      else if (getCachedHrStaffSync() === null) setLoading(true);

      setLoadError('');
      try {
        const list = await getHrStaffList(force);
        setStaffList(list);
      } catch (err: any) {
        setLoadError(err?.message || 'Unable to load HR staff records.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [canViewHr]
  );

  // Loads once from 15m cache (0 reads when warm) or single bounded query (limit 100); NEVER writes.
  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  const metrics = useMemo(
    () => computeHrDashboardMetrics(staffList, todayIso),
    [staffList, todayIso]
  );

  const reviewStats = useMemo(
    () => computeHrDashboardReviewStats(staffList, user?.id),
    [staffList, user?.id]
  );

  const filteredStaff = useMemo(
    () => filterHrStaffList(staffList, { search, statusFilter, todayIso }),
    [staffList, search, statusFilter, todayIso]
  );

  const handleReviewCreated = useCallback(
    (hrDocId: string, nextReviewIndex: HrReviewIndexEntry[]) => {
      setStaffList((prev) =>
        prev.map((item) =>
          item.id === hrDocId ? { ...item, reviewIndex: nextReviewIndex } : item
        )
      );
      setDetailState((prev) =>
        prev && prev.profile.id === hrDocId
          ? { ...prev, profile: { ...prev.profile, reviewIndex: nextReviewIndex } }
          : prev
      );
    },
    []
  );

  const handleCreateOrUpdateSubmit = async (
    input: HrStaffWriteInput,
    editingId?: string
  ) => {
    if (!canManageHr) {
      throw new Error('Only Super Admin can save HR profile changes.');
    }

    if (editingId) {
      const updated = await updateHrStaff(editingId, input, user, staffList);
      setStaffList((prev) => prev.map((item) => (item.id === editingId ? updated : item)));
      if (detailState?.profile.id === editingId) {
        setDetailState((prev) => (prev ? { ...prev, profile: updated } : null));
      }
      setFormState({ open: false, mode: 'create', target: null });
      showToast(`Updated ${updated.fullName} (${updated.hrId})`, 'success');
      return;
    }

    const created = await createHrStaff(input, user, staffList);
    setStaffList((prev) =>
      [...prev.filter((x) => x.id !== created.id), created].sort((a, b) =>
        (a.hrId || '').localeCompare(b.hrId || '')
      )
    );
    setFormState({ open: false, mode: 'create', target: null });
    showToast(`Created HR profile ${created.hrId} · ${created.fullName}`, 'success');
  };

  if (!canViewHr) {
    return (
      <div
        className="sm-glass-card max-w-lg mx-auto my-12 rounded-2xl border p-8 text-center space-y-3"
        style={{ borderColor: 'var(--color-danger-border)' }}
      >
        <div
          className="w-11 h-11 rounded-xl border flex items-center justify-center mx-auto"
          style={{
            backgroundColor: 'var(--color-danger-bg)',
            borderColor: 'var(--color-danger-border)',
            color: 'var(--color-danger-text)',
          }}
        >
          <Lock size={20} />
        </div>
        <h2 className="text-base font-extrabold" style={{ color: 'var(--color-text-primary)' }}>
          Access Restricted
        </h2>
        <p className="text-xs leading-relaxed" style={{ color: 'var(--color-text-muted)' }}>
          You do not have permission to view HR Management. Ask your Super Admin to enable HR view access.
        </p>
      </div>
    );
  }

  const statTiles: Array<{
    id: FilterOptionId;
    label: string;
    value: number;
    tone: 'slate' | 'emerald' | 'amber' | 'rose' | 'muted' | 'orange';
    hint: string;
  }> = [
    {
      id: 'all',
      label: 'Total HR',
      value: metrics.total,
      tone: 'slate',
      hint: 'All profiles',
    },
    {
      id: 'Active',
      label: 'Active HR',
      value: metrics.active,
      tone: 'emerald',
      hint: 'Valid contracts',
    },
    {
      id: 'ending_30',
      label: 'Ending ≤ 30d',
      value: metrics.endingWithin30Days,
      tone: 'amber',
      hint: 'Needs renewal',
    },
    {
      id: 'Contract Expired',
      label: 'Contract Expired',
      value: metrics.contractExpired,
      tone: 'rose',
      hint: 'Past end date',
    },
    {
      id: 'Inactive',
      label: 'Inactive',
      value: metrics.inactive,
      tone: 'muted',
      hint: 'Offboarded / paused',
    },
    {
      id: 'Suspended',
      label: 'Suspended',
      value: metrics.suspended,
      tone: 'orange',
      hint: 'On hold',
    },
  ];

  const filterChips: Array<{ id: FilterOptionId; label: string; count: number }> = [
    { id: 'all', label: 'All', count: metrics.total },
    { id: 'Active', label: 'Active', count: metrics.active },
    { id: 'ending_30', label: 'Ending in 30d', count: metrics.endingWithin30Days },
    { id: 'Contract Expired', label: 'Contract Expired', count: metrics.contractExpired },
    { id: 'Inactive', label: 'Inactive', count: metrics.inactive },
    { id: 'Suspended', label: 'Suspended', count: metrics.suspended },
  ];

  return (
    <div className="space-y-5 pb-8 sm-page-enter">
      {/* Header */}
      <div className="sm-glass-card rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="text-[10px] font-mono font-bold uppercase tracking-widest"
              style={{ color: 'var(--color-gold-accent)' }}
            >
              HUMAN RESOURCES
            </span>
            {!canManageHr && (
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold"
                style={{
                  backgroundColor: 'var(--color-surface-muted)',
                  borderColor: 'var(--color-border-primary)',
                  color: 'var(--color-text-secondary)',
                }}
              >
                <Eye size={12} />
                <span>Read-only View</span>
              </span>
            )}
          </div>
          <h1
            className="text-xl sm:text-2xl font-extrabold tracking-tight mt-0.5"
            style={{ color: 'var(--color-text-primary)' }}
          >
            HR Management
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--color-text-muted)' }}>
            Staff profiles, joining tenure, and contract lifecycles · Asia/Dhaka ({formatDhakaDisplayDate(todayIso)})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={refreshing || loading}
            onClick={() => void loadData(true)}
            className="cs-btn-secondary"
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />
            <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
          </button>

          {canManageHr && (
            <button
              type="button"
              onClick={() => setFormState({ open: true, mode: 'create', target: null })}
              className="cs-btn-primary"
            >
              <Plus size={15} />
              <span>Add HR Profile</span>
            </button>
          )}
        </div>
      </div>

      {/* HR Dashboard KPI Bento Strip (0 extra reads) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3">
        {statTiles.map((tile) => {
          const isSelected = statusFilter === tile.id;
          const accentValueColor =
            tile.tone === 'emerald'
              ? 'var(--color-success-text)'
              : tile.tone === 'amber' || tile.tone === 'orange'
              ? 'var(--color-warning-text)'
              : tile.tone === 'rose'
              ? 'var(--color-danger-text)'
              : tile.tone === 'muted'
              ? 'var(--color-text-muted)'
              : 'var(--color-text-primary)';

          return (
            <button
              key={tile.id}
              type="button"
              onClick={() =>
                setStatusFilter((prev) => (prev === tile.id && tile.id !== 'all' ? 'all' : tile.id))
              }
              className="sm-glass-card text-left rounded-2xl p-3.5 transition cursor-pointer"
              style={
                isSelected
                  ? {
                      borderColor: 'var(--color-gold-accent)',
                      backgroundColor: 'var(--color-surface-card-hover)',
                    }
                  : undefined
              }
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold truncate" style={{ color: 'var(--color-text-muted)' }}>
                  {tile.label}
                </span>
              </div>
              <div
                className="text-2xl font-extrabold font-mono tabular-nums mt-1"
                style={{ color: accentValueColor }}
              >
                {loading ? '—' : tile.value}
              </div>
              <div className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--color-text-muted)' }}>
                {tile.hint}
              </div>
            </button>
          );
        })}

        {/* Total Active Reviews KPI (from reviewIndex, 0 extra reads) */}
        <div className="sm-glass-card rounded-2xl p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold truncate" style={{ color: 'var(--color-text-muted)' }}>
              Total Reviews
            </span>
          </div>
          <div
            className="text-2xl font-extrabold font-mono tabular-nums mt-1"
            style={{ color: 'var(--color-gold-accent)' }}
          >
            {loading ? '—' : reviewStats.totalActiveReviews}
          </div>
          <div className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--color-text-muted)' }}>
            Active (last 40d)
          </div>
        </div>
      </div>

      {/* Recent Reviews Panel (latest 10 from reviewIndex, 0 extra reads) */}
      <div className="sm-glass-card rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MessageSquare size={15} style={{ color: 'var(--color-gold-accent)' }} />
            <h2
              className="text-xs font-bold uppercase tracking-wider"
              style={{ color: 'var(--color-text-primary)' }}
            >
              Recent Reviews (Latest 10)
            </h2>
          </div>
          <span className="text-[11px]" style={{ color: 'var(--color-text-muted)' }}>
            Active 40-day window · Auto-expires permanently
          </span>
        </div>

        {reviewStats.recentReviews.length === 0 ? (
          <p className="text-xs py-2" style={{ color: 'var(--color-text-muted)' }}>
            No active HR reviews submitted in the last 40 days.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {reviewStats.recentReviews.map((item) => {
              const chip = getReviewChipMeta(item.type);
              const ChipIcon = chip.Icon;
              const targetProfile = staffList.find((p) => p.id === item.hrDocId);
              const itemDateIso = getDhakaIsoDate(new Date(item.dateMs || Date.now()));
              return (
                <button
                  key={`${item.hrDocId}_${item.id}`}
                  type="button"
                  onClick={() => {
                    if (targetProfile) {
                      setDetailState({ profile: targetProfile, initialTab: 'reviews' });
                    }
                  }}
                  className="cs-sub-surface text-left rounded-xl p-3 transition cursor-pointer space-y-1.5 hover:border-[var(--color-gold-accent)]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-bold truncate" style={{ color: 'var(--color-text-primary)' }}>
                        {item.hrName}
                      </span>
                      <span className="text-[10px] font-mono shrink-0" style={{ color: 'var(--color-text-muted)' }}>
                        {item.hrId}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <StarRatingDisplay rating={item.rating} size={11} />
                      <span
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold border"
                        style={chip.style}
                      >
                        <ChipIcon size={10} />
                        <span>{chip.label}</span>
                      </span>
                    </div>
                  </div>
                  {item.snippet && (
                    <p className="text-xs line-clamp-1" style={{ color: 'var(--color-text-secondary)' }}>
                      {item.snippet}
                    </p>
                  )}
                  <div
                    className="text-[11px] flex items-center gap-1.5 tabular-nums"
                    style={{ color: 'var(--color-text-muted)' }}
                  >
                    <span>By {item.reviewerName}</span>
                    <span>·</span>
                    <span>{formatDhakaDisplayDate(itemDateIso)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Search & Status Filters (0 extra Firestore reads) */}
      <div className="sm-glass-card rounded-2xl p-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search
            size={15}
            className="absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--color-text-muted)' }}
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, phone, or HR ID (e.g. HR-0001)..."
            className="cs-input pl-9 pr-8"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
              style={{ color: 'var(--color-text-muted)' }}
            >
              <X size={14} />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
          {filterChips.map((chip) => {
            const active = statusFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => setStatusFilter(chip.id)}
                className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold whitespace-nowrap transition cursor-pointer flex items-center gap-1.5 tabular-nums border"
                style={
                  active
                    ? {
                        backgroundColor: 'var(--color-gold-accent)',
                        borderColor: 'var(--color-gold-accent)',
                        color: 'var(--color-gold-text-on-accent)',
                      }
                    : {
                        backgroundColor: 'var(--color-surface-muted)',
                        borderColor: 'var(--color-border-subtle)',
                        color: 'var(--color-text-secondary)',
                      }
                }
              >
                <span>{chip.label}</span>
                <span className="text-[10px] font-mono opacity-80">{chip.count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Error State */}
      {loadError && (
        <div
          className="rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
          style={{
            backgroundColor: 'var(--color-danger-bg)',
            borderColor: 'var(--color-danger-border)',
            color: 'var(--color-danger-text)',
          }}
        >
          <div className="flex items-start gap-2.5 text-xs">
            <AlertTriangle size={16} className="shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Could not load HR records</p>
              <p className="opacity-85">{loadError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadData(true)}
            className="cs-btn-danger self-start sm:self-auto"
          >
            Retry
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && staffList.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="sm-glass-card h-44 rounded-2xl p-4 space-y-3">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-xl sm-skeleton" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-32 rounded sm-skeleton" />
                  <div className="h-3 w-24 rounded sm-skeleton" />
                </div>
              </div>
              <div className="h-12 w-full rounded-xl sm-skeleton" />
            </div>
          ))}
        </div>
      ) : filteredStaff.length === 0 ? (
        /* Empty State */
        <div className="sm-glass-card rounded-2xl p-10 text-center space-y-3">
          <div
            className="w-12 h-12 rounded-2xl border flex items-center justify-center mx-auto"
            style={{
              backgroundColor: 'var(--color-surface-muted)',
              borderColor: 'var(--color-border-primary)',
              color: 'var(--color-text-muted)',
            }}
          >
            <Users size={22} />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-bold" style={{ color: 'var(--color-text-primary)' }}>
              {staffList.length === 0 ? 'No HR profiles created yet' : 'No HR profiles match your filters'}
            </h3>
            <p className="text-xs max-w-md mx-auto" style={{ color: 'var(--color-text-muted)' }}>
              {staffList.length === 0
                ? canManageHr
                  ? 'Add your first HR staff record to track joining dates, tenure, and contract end dates.'
                  : 'Super Admin has not added any HR staff records yet.'
                : 'Try clearing your search query or switching the status filter.'}
            </p>
          </div>
          <div className="pt-1 flex justify-center gap-2">
            {staffList.length > 0 && (search || statusFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setStatusFilter('all');
                }}
                className="cs-btn-secondary"
              >
                Reset Filters
              </button>
            )}
            {staffList.length === 0 && canManageHr && (
              <button
                type="button"
                onClick={() => setFormState({ open: true, mode: 'create', target: null })}
                className="cs-btn-primary"
              >
                <Plus size={14} />
                <span>Create First HR Profile</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        /* HR Profile Cards Grid */
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredStaff.map((profile) => {
            const effectiveStatus = getEffectiveHrStatus(profile, todayIso);
            const badgeMeta = getHrStatusBadgeMeta(effectiveStatus);
            const StatusIcon = badgeMeta.Icon;
            const tenure = calculateTenureLabel(profile.joiningDate, todayIso);
            const remainingLabel = formatContractRemainingLabel(profile, todayIso);
            const remainingDays = getContractRemainingDays(profile.contractEndDate, todayIso);
            const endingSoon = isContractEndingSoon(profile, todayIso, 30);
            const canSeeCardReviews = canViewerSeeHrReviews(profile, user?.id);
            const ratingSummary = canSeeCardReviews ? getProfileRatingSummary(profile, user?.id) : null;

            return (
              <article
                key={profile.id}
                onClick={() => setDetailState({ profile, initialTab: 'overview' })}
                className="sm-glass-card group rounded-2xl p-4 transition cursor-pointer flex flex-col justify-between gap-3.5 hover:border-[var(--color-gold-accent)]"
              >
                {/* Top Card Info */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className="w-12 h-12 rounded-xl overflow-hidden border flex items-center justify-center font-bold text-sm shrink-0"
                      style={{
                        backgroundColor: 'var(--color-surface-muted)',
                        borderColor: 'var(--color-border-primary)',
                        color: 'var(--color-gold-accent)',
                      }}
                    >
                      {profile.photoUrl ? (
                        <img
                          src={imgUrl(profile.photoUrl, 'thumb')}
                          alt={profile.fullName}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span>{getInitials(profile.fullName)}</span>
                      )}
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <h3
                        className="text-sm font-extrabold truncate transition-colors"
                        style={{ color: 'var(--color-text-primary)' }}
                      >
                        {profile.fullName}
                      </h3>
                      <div
                        className="text-[11px] flex items-center gap-1.5 flex-wrap"
                        style={{ color: 'var(--color-text-muted)' }}
                      >
                        <span className="font-mono font-bold" style={{ color: 'var(--color-text-secondary)' }}>
                          {profile.hrId}
                        </span>
                        <span>·</span>
                        <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                          <Phone size={10} />
                          {profile.phone}
                        </span>
                      </div>
                    </div>
                  </div>

                  <span
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-semibold shrink-0"
                    style={badgeMeta.style}
                  >
                    <StatusIcon size={11} />
                    <span>{badgeMeta.label}</span>
                  </span>
                </div>

                {/* Hairline Metrics Strip */}
                <div
                  className="grid grid-cols-2 gap-2.5 pt-3 border-t text-xs"
                  style={{ borderColor: 'var(--color-border-subtle)' }}
                >
                  <div>
                    <p
                      className="text-[10px] font-semibold uppercase tracking-wider"
                      style={{ color: 'var(--color-text-muted)' }}
                    >
                      Joining &amp; Tenure
                    </p>
                    <p
                      className="font-bold font-mono mt-0.5 tabular-nums truncate"
                      style={{ color: 'var(--color-text-primary)' }}
                    >
                      {formatDhakaDisplayDate(profile.joiningDate)}
                    </p>
                    <p className="text-[11px] truncate" style={{ color: 'var(--color-text-muted)' }}>
                      {tenure}
                    </p>
                  </div>

                  <div>
                    <p
                      className="text-[10px] font-semibold uppercase tracking-wider"
                      style={{ color: 'var(--color-text-muted)' }}
                    >
                      Contract End
                    </p>
                    <p
                      className="font-bold font-mono mt-0.5 tabular-nums truncate"
                      style={{ color: 'var(--color-text-primary)' }}
                    >
                      {formatDhakaDisplayDate(profile.contractEndDate)}
                    </p>
                    <p
                      className="text-[11px] font-semibold font-mono tabular-nums truncate flex items-center gap-1"
                      style={{
                        color:
                          effectiveStatus === 'Contract Expired' || remainingDays < 0
                            ? 'var(--color-danger-text)'
                            : endingSoon
                            ? 'var(--color-warning-text)'
                            : 'var(--color-success-text)',
                      }}
                    >
                      <CalendarClock size={11} className="shrink-0" />
                      <span>{remainingLabel}</span>
                    </p>
                  </div>
                </div>

                {/* Card Footer Actions & 40-Day Rating (0 extra reads) */}
                <div
                  className="pt-2.5 border-t flex items-center justify-between gap-2 text-[11px]"
                  style={{ borderColor: 'var(--color-border-subtle)' }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => setDetailState({ profile, initialTab: 'overview' })}
                      className="font-semibold hover:underline cursor-pointer flex items-center gap-1 shrink-0"
                      style={{ color: 'var(--color-gold-accent)' }}
                    >
                      <ShieldCheck size={13} />
                      <span>View Profile</span>
                    </button>

                    {canSeeCardReviews && ratingSummary && (
                      <button
                        type="button"
                        onClick={() => setDetailState({ profile, initialTab: 'reviews' })}
                        className="text-[11px] font-semibold flex items-center gap-1 truncate cursor-pointer font-mono tabular-nums"
                        style={{ color: 'var(--color-text-secondary)' }}
                        title="Active reviews in the last 40 days"
                      >
                        <Star
                          size={12}
                          className={
                            ratingSummary.averageRating !== null ? 'fill-amber-400 text-amber-400 shrink-0' : 'shrink-0'
                          }
                          style={
                            ratingSummary.averageRating === null ? { color: 'var(--color-text-muted)' } : undefined
                          }
                        />
                        <span>
                          {ratingSummary.averageRating !== null
                            ? `${ratingSummary.averageRating.toFixed(1)} (${ratingSummary.activeCount})`
                            : '0 reviews'}
                        </span>
                      </button>
                    )}
                  </div>

                  {canManageHr && (
                    <button
                      type="button"
                      onClick={() => setFormState({ open: true, mode: 'edit', target: profile })}
                      className="cs-btn-secondary min-h-[28px] px-2.5 py-1 text-[11px] shrink-0"
                    >
                      <Edit3 size={12} />
                      <span>Edit</span>
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Profile Detail Modal (0 reads on open; Reviews tab lazy-loads on open) */}
      {detailState && (
        <HrProfileDetailModal
          profile={detailState.profile}
          currentUser={user}
          rolePermissions={rolePermissions}
          canManageHr={canManageHr}
          initialTab={detailState.initialTab}
          onClose={() => setDetailState(null)}
          onEdit={(target) => {
            setDetailState(null);
            setFormState({ open: true, mode: 'edit', target });
          }}
          onReviewCreated={handleReviewCreated}
        />
      )}

      {/* Add / Edit Form Modal (Super Admin only) */}
      {formState.open && canManageHr && (
        <HrStaffFormModal
          mode={formState.mode}
          initialProfile={formState.target}
          existingList={staffList}
          onClose={() => setFormState({ open: false, mode: 'create', target: null })}
          onSubmit={handleCreateOrUpdateSubmit}
        />
      )}
    </div>
  );
}
