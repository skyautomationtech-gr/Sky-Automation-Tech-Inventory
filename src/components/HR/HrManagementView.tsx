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
      <div className="max-w-lg mx-auto my-12 rounded-2xl border border-rose-200/80 dark:border-rose-900/60 bg-white/80 dark:bg-slate-900/80 backdrop-blur-md p-8 text-center space-y-3">
        <div className="w-11 h-11 rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
          <Lock size={20} />
        </div>
        <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
          Access Restricted
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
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
    <div className="space-y-5 pb-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
              HR Management
            </h1>
            {!canManageHr && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-slate-300/80 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800/80 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                <Eye size={12} />
                <span>Read-only View</span>
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Staff profiles, joining tenure, and contract lifecycles · Asia/Dhaka ({formatDhakaDisplayDate(todayIso)})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={refreshing || loading}
            onClick={() => void loadData(true)}
            className="px-3.5 py-2 rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 backdrop-blur-md text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />
            <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
          </button>

          {canManageHr && (
            <button
              type="button"
              onClick={() => setFormState({ open: true, mode: 'create', target: null })}
              className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-amber-400 text-xs font-bold transition flex items-center gap-1.5 cursor-pointer"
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
          const accentValueClass =
            tile.tone === 'emerald'
              ? 'text-emerald-600 dark:text-emerald-400'
              : tile.tone === 'amber'
              ? 'text-amber-600 dark:text-amber-400'
              : tile.tone === 'rose'
              ? 'text-rose-600 dark:text-rose-400'
              : tile.tone === 'orange'
              ? 'text-orange-600 dark:text-orange-400'
              : tile.tone === 'muted'
              ? 'text-slate-500 dark:text-slate-400'
              : 'text-slate-900 dark:text-white';

          return (
            <button
              key={tile.id}
              type="button"
              onClick={() =>
                setStatusFilter((prev) => (prev === tile.id && tile.id !== 'all' ? 'all' : tile.id))
              }
              className={`text-left rounded-2xl border p-3.5 transition cursor-pointer backdrop-blur-md ${
                isSelected
                  ? 'border-teal-500/60 dark:border-teal-400/60 bg-teal-500/8 dark:bg-teal-500/12'
                  : 'border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-slate-900/75 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                  {tile.label}
                </span>
              </div>
              <div className={`text-2xl font-extrabold tabular-nums mt-1 ${accentValueClass}`}>
                {loading ? '—' : tile.value}
              </div>
              <div className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5 truncate">
                {tile.hint}
              </div>
            </button>
          );
        })}

        {/* Total Active Reviews KPI (from reviewIndex, 0 extra reads) */}
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-slate-900/75 backdrop-blur-md p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
              Total Reviews
            </span>
          </div>
          <div className="text-2xl font-extrabold tabular-nums mt-1 text-teal-600 dark:text-teal-400">
            {loading ? '—' : reviewStats.totalActiveReviews}
          </div>
          <div className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5 truncate">
            Active (last 40d)
          </div>
        </div>
      </div>

      {/* Recent Reviews Panel (latest 10 from reviewIndex, 0 extra reads) */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-slate-900/75 backdrop-blur-md p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MessageSquare size={15} className="text-teal-600 dark:text-teal-400" />
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
              Recent Reviews (Latest 10)
            </h2>
          </div>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Active 40-day window · Auto-expires permanently
          </span>
        </div>

        {reviewStats.recentReviews.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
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
                  className="text-left rounded-xl border border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 hover:border-teal-500/45 dark:hover:border-teal-400/45 p-3 transition cursor-pointer space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {item.hrName}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400 shrink-0">
                        {item.hrId}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <StarRatingDisplay rating={item.rating} size={11} />
                      <span
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold border ${chip.className}`}
                      >
                        <ChipIcon size={10} />
                        <span>{chip.label}</span>
                      </span>
                    </div>
                  </div>
                  {item.snippet && (
                    <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-1">
                      {item.snippet}
                    </p>
                  )}
                  <div className="text-[11px] text-slate-400 dark:text-slate-500 flex items-center gap-1.5 tabular-nums">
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
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-slate-900/75 backdrop-blur-md p-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search
            size={15}
            className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, phone, or HR ID (e.g. HR-0001)..."
            className="w-full pl-9 pr-8 py-2 rounded-xl border border-slate-200/90 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/60 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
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
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold whitespace-nowrap transition cursor-pointer flex items-center gap-1.5 tabular-nums ${
                  active
                    ? 'bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950'
                    : 'bg-slate-100/90 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-700'
                }`}
              >
                <span>{chip.label}</span>
                <span
                  className={`text-[10px] ${
                    active ? 'opacity-85' : 'text-slate-400 dark:text-slate-500'
                  }`}
                >
                  {chip.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Error State */}
      {loadError && (
        <div className="rounded-2xl border border-rose-200 dark:border-rose-900/70 bg-rose-50/80 dark:bg-rose-950/30 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-rose-700 dark:text-rose-300">
            <AlertTriangle size={16} className="shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Could not load HR records</p>
              <p className="opacity-85">{loadError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadData(true)}
            className="px-3.5 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 transition cursor-pointer self-start sm:self-auto"
          >
            Retry
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && staffList.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 animate-pulse">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-44 rounded-2xl border border-slate-200/70 dark:border-slate-800 bg-white/60 dark:bg-slate-900/60"
            />
          ))}
        </div>
      ) : filteredStaff.length === 0 ? (
        /* Empty State */
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-slate-900/75 backdrop-blur-md p-10 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 flex items-center justify-center mx-auto">
            <Users size={22} />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              {staffList.length === 0
                ? 'No HR profiles created yet'
                : 'No HR profiles match your filters'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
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
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
              >
                Reset Filters
              </button>
            )}
            {staffList.length === 0 && canManageHr && (
              <button
                type="button"
                onClick={() => setFormState({ open: true, mode: 'create', target: null })}
                className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-bold hover:bg-slate-800 dark:hover:bg-amber-400 transition flex items-center gap-1.5 cursor-pointer"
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
            const ratingSummary = canSeeCardReviews
              ? getProfileRatingSummary(profile, user?.id)
              : null;

            return (
              <article
                key={profile.id}
                onClick={() => setDetailState({ profile, initialTab: 'overview' })}
                className="group rounded-2xl border border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-slate-900/75 backdrop-blur-md p-4 hover:border-teal-500/45 dark:hover:border-teal-400/45 transition cursor-pointer flex flex-col justify-between gap-3.5"
              >
                {/* Top Card Info */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-12 h-12 rounded-xl overflow-hidden border border-slate-200/80 dark:border-slate-700 bg-gradient-to-br from-slate-800 to-slate-950 text-amber-300 flex items-center justify-center font-bold text-sm shrink-0">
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
                      <h3 className="text-sm font-extrabold text-slate-900 dark:text-white truncate group-hover:text-teal-700 dark:group-hover:text-teal-300 transition-colors">
                        {profile.fullName}
                      </h3>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono font-bold text-slate-700 dark:text-slate-200">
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
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-semibold shrink-0 ${badgeMeta.className}`}
                  >
                    <StatusIcon size={11} />
                    <span>{badgeMeta.label}</span>
                  </span>
                </div>

                {/* Hairline Metrics Strip */}
                <div className="grid grid-cols-2 gap-2.5 pt-3 border-t border-slate-200/70 dark:border-slate-800/80 text-xs">
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Joining &amp; Tenure
                    </p>
                    <p className="font-bold text-slate-800 dark:text-slate-100 mt-0.5 tabular-nums truncate">
                      {formatDhakaDisplayDate(profile.joiningDate)}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {tenure}
                    </p>
                  </div>

                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Contract End
                    </p>
                    <p className="font-bold text-slate-800 dark:text-slate-100 mt-0.5 tabular-nums truncate">
                      {formatDhakaDisplayDate(profile.contractEndDate)}
                    </p>
                    <p
                      className={`text-[11px] font-semibold tabular-nums truncate flex items-center gap-1 ${
                        effectiveStatus === 'Contract Expired' || remainingDays < 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : endingSoon
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      <CalendarClock size={11} className="shrink-0" />
                      <span>{remainingLabel}</span>
                    </p>
                  </div>
                </div>

                {/* Card Footer Actions & 40-Day Rating (0 extra reads) */}
                <div
                  className="pt-2.5 border-t border-slate-200/60 dark:border-slate-800/70 flex items-center justify-between gap-2 text-[11px]"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => setDetailState({ profile, initialTab: 'overview' })}
                      className="font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer flex items-center gap-1 shrink-0"
                    >
                      <ShieldCheck size={13} />
                      <span>View Profile</span>
                    </button>

                    {canSeeCardReviews && ratingSummary && (
                      <button
                        type="button"
                        onClick={() => setDetailState({ profile, initialTab: 'reviews' })}
                        className="text-[11px] text-slate-600 dark:text-slate-300 hover:text-amber-600 dark:hover:text-amber-400 font-semibold flex items-center gap-1 truncate cursor-pointer tabular-nums"
                        title="Active reviews in the last 40 days"
                      >
                        <Star
                          size={12}
                          className={
                            ratingSummary.averageRating !== null
                              ? 'fill-amber-400 text-amber-500 shrink-0'
                              : 'text-slate-400 shrink-0'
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
                      onClick={() =>
                        setFormState({ open: true, mode: 'edit', target: profile })
                      }
                      className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700 font-semibold transition flex items-center gap-1 cursor-pointer shrink-0"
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
