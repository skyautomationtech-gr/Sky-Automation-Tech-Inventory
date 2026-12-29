import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ErrorBoundary from './ErrorBoundary';
import SafeModalPortal from './SafeModalPortal';
import {
  Bug,
  CheckCircle2,
  Clock,
  Eye,
  Lightbulb,
  Loader2,
  Mail,
  MessageSquarePlus,
  RefreshCw,
  Search,
  Sparkles,
  User as UserIcon,
  X,
  XCircle,
} from 'lucide-react';
import {
  fetchFeatureRequests,
  updateFeatureRequest,
} from '../firebase/featureRequestsDb';
import {
  FEATURE_REQUESTS_REFRESH_COOLDOWN_MS,
  FEATURE_REQUEST_MAX_REPLY_LEN,
  FEATURE_REQUEST_STATUSES,
  FEATURE_REQUEST_STATUS_LABELS,
  FEATURE_REQUEST_TYPES,
  FEATURE_REQUEST_TYPE_LABELS,
  applyLocalFeatureRequestPatch,
  computeFeatureRequestCounts,
  filterFeatureRequests,
  formatRoleLabel,
  getFeatureRequestRefreshCooldownRemainingMs,
} from '../utils/featureRequests';
import { getDhakaParts } from '../utils/dhakaDate';
import type {
  FeatureRequest,
  FeatureRequestStatus,
  FeatureRequestType,
  UserProfile,
} from '../types';

function formatDhakaTime(ts?: number): string {
  if (!ts) return '—';
  const p = getDhakaParts(ts);
  const h12 = p.hour % 12 || 12;
  const ampm = p.hour >= 12 ? 'PM' : 'AM';
  const min = String(p.minute).padStart(2, '0');
  return `${p.isoDate} · ${h12}:${min} ${ampm}`;
}

function StatusBadge({ status }: { status: FeatureRequestStatus }) {
  const styles: Record<FeatureRequestStatus, string> = {
    new: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
    in_review: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
    done: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
    rejected: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  };
  const icons: Record<FeatureRequestStatus, React.ReactNode> = {
    new: <Clock size={12} className="shrink-0" />,
    in_review: <Eye size={12} className="shrink-0" />,
    done: <CheckCircle2 size={12} className="shrink-0" />,
    rejected: <XCircle size={12} className="shrink-0" />,
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap ${styles[status]}`}
    >
      {icons[status]}
      {FEATURE_REQUEST_STATUS_LABELS[status]}
    </span>
  );
}

function TypeBadge({ type }: { type: FeatureRequestType }) {
  const styles: Record<FeatureRequestType, string> = {
    feature: 'bg-[var(--color-gold-accent)]/15 text-amber-800 dark:text-amber-200 border-[var(--color-gold-accent)]/35',
    bug: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25',
    suggestion: 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border-indigo-500/25',
  };
  const icons: Record<FeatureRequestType, React.ReactNode> = {
    feature: <Sparkles size={12} className="shrink-0" />,
    bug: <Bug size={12} className="shrink-0" />,
    suggestion: <Lightbulb size={12} className="shrink-0" />,
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap ${styles[type]}`}
    >
      {icons[type]}
      {FEATURE_REQUEST_TYPE_LABELS[type]}
    </span>
  );
}

interface FeatureRequestsInboxProps {
  user: UserProfile | null;
}

export default function FeatureRequestsInbox({ user }: FeatureRequestsInboxProps) {
  const isAdminOrSuperAdmin =
    user?.role === 'superadmin' ||
    user?.role === 'admin' ||
    (user?.role as string) === 'super_admin';

  const [items, setItems] = useState<FeatureRequest[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<'all' | FeatureRequestStatus>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | FeatureRequestType>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [lastFetchedAt, setLastFetchedAt] = useState(0);
  const [cooldownSec, setCooldownSec] = useState(0);
  const cooldownRef = useRef(0);

  // Detail modal state
  const [selected, setSelected] = useState<FeatureRequest | null>(null);
  const [draftStatus, setDraftStatus] = useState<FeatureRequestStatus>('new');
  const [draftReply, setDraftReply] = useState('');
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const startCooldownTimer = useCallback((anchorMs: number) => {
    cooldownRef.current = anchorMs;
    const rem = getFeatureRequestRefreshCooldownRemainingMs(anchorMs, Date.now());
    setCooldownSec(Math.ceil(rem / 1000));
  }, []);

  const isCoolingDown = cooldownSec > 0;
  useEffect(() => {
    if (!isCoolingDown) return;
    const id = window.setInterval(() => {
      const rem = getFeatureRequestRefreshCooldownRemainingMs(cooldownRef.current, Date.now());
      const next = Math.ceil(rem / 1000);
      setCooldownSec(next);
      if (next <= 0) {
        window.clearInterval(id);
      }
    }, 500);
    return () => window.clearInterval(id);
  }, [isCoolingDown]);

  const loadRequests = useCallback(
    async (force = false) => {
      setLoading(true);
      setError(null);
      if (force) setNotice(null);
      try {
        const res = await fetchFeatureRequests({ force });
        setItems(res.items);
        setLastFetchedAt(res.fetchedAt);
        if (force && res.fromCache && res.cooldownRemainingMs > 0) {
          const secs = Math.ceil(res.cooldownRemainingMs / 1000);
          setCooldownSec(secs);
          setNotice(`অনুগ্রহ করে ${secs} সেকেন্ড পর আবার রিফ্রেশ করুন।`);
        } else if (!res.fromCache) {
          startCooldownTimer(res.fetchedAt);
        } else if (res.cooldownRemainingMs > 0) {
          setCooldownSec(Math.ceil(res.cooldownRemainingMs / 1000));
        }
      } catch (err: any) {
        setError(err?.message || 'অনুরোধগুলো লোড করতে সমস্যা হয়েছে।');
      } finally {
        setLoading(false);
      }
    },
    [startCooldownTimer]
  );

  // Single capped load on mount (uses 5-min session memory cache; zero live listeners)
  useEffect(() => {
    if (!isAdminOrSuperAdmin) return;
    loadRequests(false);
  }, [isAdminOrSuperAdmin, loadRequests]);

  const counts = useMemo(() => computeFeatureRequestCounts(items), [items]);
  const filteredItems = useMemo(
    () =>
      filterFeatureRequests(items, {
        status: statusFilter,
        type: typeFilter,
        search: searchQuery,
      }),
    [items, statusFilter, typeFilter, searchQuery]
  );

  const openDetail = (req: FeatureRequest) => {
    setSelected(req);
    setDraftStatus(req.status);
    setDraftReply(req.adminReply || '');
    setModalError(null);
  };

  const handleSave = async () => {
    if (!selected || !user?.id) return;
    if (draftReply.trim().length > FEATURE_REQUEST_MAX_REPLY_LEN) {
      setModalError(`উত্তর সর্বোচ্চ ${FEATURE_REQUEST_MAX_REPLY_LEN} অক্ষরের হতে পারে।`);
      return;
    }
    setSaving(true);
    setModalError(null);
    setNotice(null);
    try {
      const payload = await updateFeatureRequest(selected.id, {
        status: draftStatus,
        adminReply: draftReply,
        updatedBy: user.id,
      });
      setItems((prev) => applyLocalFeatureRequestPatch(prev, selected.id, payload) || []);
      setSelected(null);
      setNotice('অনুরোধের অবস্থা ও উত্তর সংরক্ষণ করা হয়েছে।');
    } catch (err: any) {
      setModalError(err?.message || 'সংরক্ষণ করতে সমস্যা হয়েছে।');
    } finally {
      setSaving(false);
    }
  };

  if (!isAdminOrSuperAdmin) {
    return (
      <div className="mx-auto max-w-2xl rounded-2xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] p-8 text-center">
        <MessageSquarePlus className="mx-auto mb-3 text-[var(--color-gold-accent)]" size={32} />
        <h2 className="text-base font-bold text-[var(--color-text-primary)]">
          শুধুমাত্র Admin ও Super Admin প্রবেশ করতে পারবেন
        </h2>
        <p className="mt-1.5 text-sm text-[var(--color-text-muted)]">
          স্টাফদের ফিচার অনুরোধ ও মতামত দেখার অনুমতি আপনার নেই।
        </p>
      </div>
    );
  }

  const statusChips: Array<{ key: 'all' | FeatureRequestStatus; label: string; count: number }> = [
    { key: 'all', label: 'সব', count: counts.all },
    { key: 'new', label: FEATURE_REQUEST_STATUS_LABELS.new, count: counts.new },
    { key: 'in_review', label: FEATURE_REQUEST_STATUS_LABELS.in_review, count: counts.in_review },
    { key: 'done', label: FEATURE_REQUEST_STATUS_LABELS.done, count: counts.done },
    { key: 'rejected', label: FEATURE_REQUEST_STATUS_LABELS.rejected, count: counts.rejected },
  ];

  const cooldownSecondsLabel = cooldownSec > 0 ? `${cooldownSec}s` : '';
  const isRefreshBlocked = loading || cooldownSec > 0;

  return (
    <div className="space-y-4">
      {/* Header card */}
      <div className="rounded-2xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)]/90 backdrop-blur-md p-4 sm:p-5 shadow-sm">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--color-gold-accent)]/15 border border-[var(--color-gold-accent)]/30 text-[var(--color-gold-accent)]">
              <MessageSquarePlus size={20} />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-[var(--color-text-primary)]">
                Requests
              </h1>
              <p className="text-xs text-[var(--color-text-muted)]">
                স্টাফদের ফিচার অনুরোধ, বাগ রিপোর্ট ও মতামত
                {lastFetchedAt > 0 ? ` · সর্বশেষ আপডেট: ${formatDhakaTime(lastFetchedAt)}` : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => loadRequests(true)}
            disabled={isRefreshBlocked}
            title={`Refresh (${Math.round(FEATURE_REQUESTS_REFRESH_COOLDOWN_MS / 1000)}s cooldown)`}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-secondary)] px-3.5 py-2 text-xs font-semibold text-[var(--color-text-primary)] transition hover:border-[var(--color-gold-accent)]/60 hover:bg-[var(--color-gold-accent)]/10 disabled:cursor-not-allowed disabled:opacity-55 cursor-pointer"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            <span>{cooldownSecondsLabel ? `রিফ্রেশ (${cooldownSecondsLabel})` : 'রিফ্রেশ'}</span>
          </button>
        </div>

        {/* Status Filter Chips */}
        <div className="mt-4 flex flex-wrap gap-2">
          {statusChips.map((chip) => {
            const active = statusFilter === chip.key;
            return (
              <button
                key={chip.key}
                type="button"
                onClick={() => setStatusFilter(chip.key)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                  active
                    ? 'border-[var(--color-gold-accent)] bg-[var(--color-gold-accent)]/20 text-[var(--color-text-primary)] shadow-xs'
                    : 'border-[var(--color-border-primary)] bg-[var(--color-surface-secondary)]/70 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-gold-accent)]/40'
                }`}
              >
                <span>{chip.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                    active
                      ? 'bg-[var(--color-gold-accent)] text-slate-950'
                      : 'bg-[var(--color-surface-card)] text-[var(--color-text-muted)]'
                  }`}
                >
                  {chip.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Type Filter + Search */}
        <div className="mt-3 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTypeFilter('all')}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                typeFilter === 'all'
                  ? 'border-[var(--color-gold-accent)]/70 bg-[var(--color-gold-accent)]/15 text-[var(--color-text-primary)]'
                  : 'border-[var(--color-border-primary)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
              }`}
            >
              সব ধরন
            </button>
            {FEATURE_REQUEST_TYPES.map((t) => {
              const active = typeFilter === t;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTypeFilter(t)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                    active
                      ? 'border-[var(--color-gold-accent)]/70 bg-[var(--color-gold-accent)]/15 text-[var(--color-text-primary)]'
                      : 'border-[var(--color-border-primary)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  {FEATURE_REQUEST_TYPE_LABELS[t]}
                </button>
              );
            })}
          </div>

          <div className="relative w-full sm:w-72">
            <Search
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="শিরোনাম বা প্রেরকের নাম খুঁজুন..."
              className="w-full rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-secondary)] pl-9 pr-8 py-1.5 text-xs text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:border-[var(--color-gold-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--color-gold-accent)]/20"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                aria-label="Clear search"
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Feedback messages */}
      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-emerald-700/70 hover:text-emerald-700 dark:text-emerald-300/70 cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* List */}
      {loading && items.length === 0 ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)]/80 py-14 text-sm text-[var(--color-text-muted)]">
          <Loader2 size={18} className="animate-spin text-[var(--color-gold-accent)]" />
          <span>অনুরোধ লোড হচ্ছে...</span>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--color-border-primary)] bg-[var(--color-surface-card)]/70 py-14 px-6 text-center">
          <MessageSquarePlus
            size={32}
            className="mx-auto mb-2.5 text-[var(--color-gold-accent)]/70"
          />
          <p className="text-sm font-semibold text-[var(--color-text-primary)]">
            এখনো কোনো অনুরোধ নেই
          </p>
          <p className="mt-1 text-xs text-[var(--color-text-muted)]">
            {items.length > 0
              ? 'বর্তমান ফিল্টারের সাথে মিলছে এমন কোনো অনুরোধ পাওয়া যায়নি।'
              : 'স্টাফরা Viewer অ্যাপ থেকে অনুরোধ পাঠালে এখানে দেখাবে।'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5">
          {filteredItems.map((req) => (
            <button
              key={req.id}
              type="button"
              onClick={() => openDetail(req)}
              className="group w-full text-left rounded-2xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)]/90 backdrop-blur-sm p-3.5 sm:p-4 transition duration-150 hover:border-[var(--color-gold-accent)]/60 hover:shadow-md hover:-translate-y-[1px] cursor-pointer"
            >
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <TypeBadge type={req.type} />
                    <span className="text-sm font-bold text-[var(--color-text-primary)] group-hover:text-[var(--color-gold-accent)] transition-colors break-words">
                      {req.title}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--color-text-muted)]">
                    <span className="inline-flex items-center gap-1 font-medium text-[var(--color-text-secondary,var(--color-text-primary))]">
                      <UserIcon size={12} className="opacity-70" />
                      {req.createdByName}
                    </span>
                    <span className="rounded bg-[var(--color-surface-secondary)] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide">
                      {formatRoleLabel(req.createdByRole)}
                    </span>
                    <span>{formatDhakaTime(req.createdAt)}</span>
                    {req.adminReply && req.adminReply.trim().length > 0 && (
                      <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                        · উত্তর দেওয়া হয়েছে
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2 self-start sm:self-center">
                  <StatusBadge status={req.status} />
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Centered Glass Detail Modal */}
      {selected && (
        <SafeModalPortal
          isOpen={Boolean(selected)}
          onClose={() => { if (!saving) setSelected(null); }}
          disableClose={saving}
        >
          <div
            className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-950/55 backdrop-blur-sm p-3 sm:p-5"
            onClick={(e) => {
              if (e.target === e.currentTarget && !saving) setSelected(null);
            }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="feature-request-modal-title"
          >
            <div className="relative w-full max-w-[680px] max-h-[90vh] flex flex-col overflow-hidden rounded-2xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)]/95 backdrop-blur-xl shadow-2xl">
              {/* Modal Header */}
              <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border-primary)] px-5 py-4">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <TypeBadge type={selected.type} />
                    <StatusBadge status={selected.status} />
                  </div>
                  <h2
                    id="feature-request-modal-title"
                    className="text-base sm:text-lg font-bold text-[var(--color-text-primary)] break-words"
                  >
                    {selected.title}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => !saving && setSelected(null)}
                  disabled={saving}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-secondary)] text-[var(--color-text-muted)] transition hover:border-[var(--color-gold-accent)]/60 hover:text-[var(--color-text-primary)] cursor-pointer disabled:opacity-50"
                  aria-label="Close modal"
                >
                  <X size={16} />
                </button>
              </div>

              {/* Modal Body */}
              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                <ErrorBoundary
                  compact
                  fallbackTitle="দুঃখিত, এই অংশটি দেখানো যায়নি"
                  onReset={() => setSelected(null)}
                  onClose={() => setSelected(null)}
                >
                {/* Submitter meta */}
                <div className="grid grid-cols-1 gap-2 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-secondary)]/65 p-3 text-xs sm:grid-cols-2">
                  <div className="flex items-center gap-2 text-[var(--color-text-primary)]">
                    <UserIcon size={14} className="shrink-0 text-[var(--color-gold-accent)]" />
                    <span className="font-semibold truncate">{selected.createdByName}</span>
                    <span className="rounded bg-[var(--color-surface-card)] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[var(--color-text-muted)]">
                      {formatRoleLabel(selected.createdByRole)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[var(--color-text-muted)]">
                    <Clock size={14} className="shrink-0 text-[var(--color-gold-accent)]" />
                    <span>{formatDhakaTime(selected.createdAt)}</span>
                  </div>
                  {selected.createdByEmail && (
                    <div className="flex items-center gap-2 text-[var(--color-text-muted)] sm:col-span-2 min-w-0">
                      <Mail size={14} className="shrink-0 text-[var(--color-gold-accent)]" />
                      <span className="truncate">{selected.createdByEmail}</span>
                    </div>
                  )}
                </div>

                {/* Description */}
                <div className="space-y-1.5">
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]">
                    বিবরণ
                  </label>
                  <div className="rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-secondary)]/45 p-3.5 text-sm leading-relaxed text-[var(--color-text-primary)] whitespace-pre-wrap break-words">
                    {selected.description}
                  </div>
                </div>

                {/* Status selector */}
                <div className="space-y-1.5">
                  <label
                    htmlFor="feature-request-status"
                    className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]"
                  >
                    অবস্থা (Status)
                  </label>
                  <select
                    id="feature-request-status"
                    value={draftStatus}
                    onChange={(e) => setDraftStatus(e.target.value as FeatureRequestStatus)}
                    className="w-full rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-secondary)] px-3 py-2 text-sm font-medium text-[var(--color-text-primary)] focus:border-[var(--color-gold-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--color-gold-accent)]/20"
                  >
                    {FEATURE_REQUEST_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {FEATURE_REQUEST_STATUS_LABELS[st]}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Admin Reply */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="feature-request-reply"
                      className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]"
                    >
                      উত্তর/নোট
                    </label>
                    <span
                      className={`text-[11px] font-medium ${
                        draftReply.length > FEATURE_REQUEST_MAX_REPLY_LEN
                          ? 'text-rose-500'
                          : 'text-[var(--color-text-muted)]'
                      }`}
                    >
                      {draftReply.length}/{FEATURE_REQUEST_MAX_REPLY_LEN}
                    </span>
                  </div>
                  <textarea
                    id="feature-request-reply"
                    rows={4}
                    maxLength={FEATURE_REQUEST_MAX_REPLY_LEN}
                    value={draftReply}
                    onChange={(e) => setDraftReply(e.target.value)}
                    placeholder="স্টাফের জন্য উত্তর বা অভ্যন্তরীণ নোট লিখুন..."
                    className="w-full resize-none rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-secondary)] px-3.5 py-2.5 text-sm text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:border-[var(--color-gold-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--color-gold-accent)]/20"
                  />
                  {selected.repliedAt && (
                    <p className="text-[11px] text-[var(--color-text-muted)]">
                      সর্বশেষ উত্তর: {formatDhakaTime(selected.repliedAt)}
                    </p>
                  )}
                </div>

                {modalError && (
                  <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2 text-xs font-medium text-rose-700 dark:text-rose-300">
                    {modalError}
                  </div>
                )}
                </ErrorBoundary>
              </div>

              {/* Modal Footer */}
              <div className="flex items-center justify-end gap-2.5 border-t border-[var(--color-border-primary)] bg-[var(--color-surface-secondary)]/40 px-5 py-3.5">
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  disabled={saving}
                  className="rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] px-4 py-2 text-xs font-semibold text-[var(--color-text-primary)] transition hover:bg-[var(--color-surface-secondary)] cursor-pointer disabled:opacity-50"
                >
                  বাতিল
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={saving}
                  className="inline-flex items-center gap-2 rounded-xl bg-[var(--color-gold-accent)] px-4 py-2 text-xs font-bold text-slate-950 shadow-sm transition hover:brightness-105 cursor-pointer disabled:opacity-60"
                >
                  {saving && <Loader2 size={14} className="animate-spin" />}
                  <span>সংরক্ষণ করুন</span>
                </button>
              </div>
            </div>
          </div>
        </SafeModalPortal>
      )}
    </div>
  );
}
