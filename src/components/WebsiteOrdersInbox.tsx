import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { QueryDocumentSnapshot } from 'firebase/firestore';
import {
  AlertTriangle,
  ChevronRight,
  Globe,
  Inbox,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import { WebsiteOrderDetailModal } from './WebsiteOrderDetailModal';
import { fetchWebOrders } from '../firebase/webOrdersDb';
import {
  WEB_ORDERS_AUTO_REFRESH_MS,
  WEB_ORDER_STATUS_LABELS_BN,
  WEB_PAYMENT_STATUS_LABELS_BN,
  computeWebOrdersSummary,
  detectDuplicateTrxIds,
  formatBdtBn,
  formatDhakaDateTimeCompact,
  formatPaymentMethodLabel,
  formatRelativeTimeBn,
  getEffectiveWebPaymentStatus,
  isAmountClaimedMismatch,
  isCodPaymentMethod,
  isPermissionDeniedError,
  normalizeTrxId,
  parseWebOrderTimestamp,
  toBnDigits,
} from '../utils/webOrders';
import {
  getDhakaIsoDate,
  getDhakaMonthRange,
  getDhakaWeekRange,
} from '../utils/dhakaDate';
import type { UserProfile } from '../types';
import type { WebOrder, WebOrderStatus } from '../types/webStore';

export interface WebsiteOrdersInboxProps {
  user: UserProfile | null;
  onNavigateToOrder?: (orderId: string) => void;
}

type DatePreset = 'all' | 'today' | 'week' | 'month' | 'custom';

function getStatusRailClass(status: WebOrderStatus): string {
  switch (status) {
    case 'new':
      return 'bg-[#d4af37]';
    case 'confirmed':
      return 'bg-emerald-500';
    case 'processing':
      return 'bg-sky-500';
    case 'shipped':
      return 'bg-indigo-500';
    case 'delivered':
      return 'bg-teal-500';
    case 'cancelled':
    case 'rejected':
      return 'bg-rose-500';
  }
}

function getStatusBadgeClass(status: WebOrderStatus): string {
  switch (status) {
    case 'new':
      return 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]';
    case 'confirmed':
    case 'delivered':
      return 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]';
    case 'processing':
    case 'shipped':
      return 'bg-[var(--color-info-bg)] text-[var(--color-info-text)] border-[var(--color-info-border)]';
    case 'cancelled':
    case 'rejected':
      return 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]';
  }
}

export const WebsiteOrdersInbox: React.FC<WebsiteOrdersInboxProps> = ({
  user,
  onNavigateToOrder,
}) => {
  const isPrivileged =
    user?.role === 'superadmin' ||
    user?.role === 'admin' ||
    (user?.role as string) === 'super_admin';

  const [orders, setOrders] = useState<WebOrder[]>([]);
  const [lastDoc, setLastDoc] = useState<QueryDocumentSnapshot | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastFetchedAt, setLastFetchedAt] = useState<number>(0);

  // Filters
  const [statusFilter, setStatusFilter] = useState<WebOrderStatus | 'all'>('all');
  const [methodFilter, setMethodFilter] = useState<string>('all');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<string>('all');
  const [datePreset, setDatePreset] = useState<DatePreset>('all');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [searchText, setSearchText] = useState('');

  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const refreshInFlightRef = useRef(false);
  const lastDocRef = useRef<QueryDocumentSnapshot | null>(null);
  lastDocRef.current = lastDoc;

  const loadFirstPage = useCallback(async (options?: { force?: boolean; silent?: boolean }) => {
    if (!isPrivileged || refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    if (!options?.silent) {
      setLoading(true);
    }
    setError(null);
    try {
      const res = await fetchWebOrders({ force: options?.force });
      setOrders((prev) => {
        if (options?.silent && prev.length > res.orders.length) {
          // Keep already-loaded older pages merged cleanly on silent refresh
          const freshIds = new Set(res.orders.map((o) => o.id));
          return [...res.orders, ...prev.filter((o) => !freshIds.has(o.id))];
        }
        return res.orders;
      });
      if (!options?.silent || !lastDocRef.current) {
        setLastDoc(res.lastDoc);
        setHasMore(res.hasMore);
      }
      setLastFetchedAt(res.fetchedAt);
    } catch (err: any) {
      if (isPermissionDeniedError(err)) {
        setError('rules এখনও publish হয়নি (অনুমতি পাওয়া যায়নি)।');
      } else {
        setError(err?.message || 'ওয়েব অর্ডার লোড করতে সমস্যা হয়েছে।');
      }
    } finally {
      refreshInFlightRef.current = false;
      if (!options?.silent) {
        setLoading(false);
      }
    }
  }, [isPrivileged]);

  const handleLoadMore = useCallback(async () => {
    if (!hasMore || !lastDoc || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const res = await fetchWebOrders({ cursor: lastDoc, force: true });
      setOrders((prev) => {
        const seen = new Set(prev.map((o) => o.id));
        return [...prev, ...res.orders.filter((o) => !seen.has(o.id))];
      });
      setLastDoc(res.lastDoc);
      setHasMore(res.hasMore);
    } catch (err: any) {
      if (isPermissionDeniedError(err)) {
        setError('rules এখনও publish হয়নি (অনুমতি পাওয়া যায়নি)।');
      } else {
        setError(err?.message || 'আরও অর্ডার লোড করা যায়নি।');
      }
    } finally {
      setLoadingMore(false);
    }
  }, [hasMore, lastDoc, loadingMore]);

  // Initial load on mount (uses 30s cache, zero onSnapshot listeners)
  useEffect(() => {
    if (!isPrivileged) return;
    void loadFirstPage({ force: false });
  }, [isPrivileged]);

  // Silent 90-second refresh ONLY when tab is visible and page is open
  useEffect(() => {
    if (!isPrivileged) return;
    const interval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      void loadFirstPage({ force: true, silent: true });
    }, WEB_ORDERS_AUTO_REFRESH_MS);
    return () => window.clearInterval(interval);
  }, [isPrivileged, loadFirstPage]);

  const summary = useMemo(() => computeWebOrdersSummary(orders), [orders]);
  const duplicateTrxMap = useMemo(() => detectDuplicateTrxIds(orders), [orders]);

  const availableMethods = useMemo(() => {
    const set = new Set<string>(['cod', 'bkash', 'nagad', 'rocket', 'upay', 'bank']);
    orders.forEach((o) => {
      if (o.payment?.method) set.add(o.payment.method.toLowerCase());
    });
    return Array.from(set);
  }, [orders]);

  const filteredOrders = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const todayIso = getDhakaIsoDate();
    const weekRange = datePreset === 'week' ? getDhakaWeekRange() : null;
    const monthRange = datePreset === 'month' ? getDhakaMonthRange() : null;

    return orders.filter((order) => {
      if (statusFilter !== 'all' && order.status !== statusFilter) return false;
      if (methodFilter !== 'all' && String(order.payment?.method || '').toLowerCase() !== methodFilter) {
        return false;
      }
      if (paymentStatusFilter !== 'all') {
        if (isCodPaymentMethod(order.payment?.method)) {
          if (paymentStatusFilter !== 'cod') return false;
        } else if (getEffectiveWebPaymentStatus(order) !== paymentStatusFilter) {
          return false;
        }
      }

      if (datePreset !== 'all') {
        const ms = parseWebOrderTimestamp(order.createdAt);
        if (!ms) return false;
        const iso = getDhakaIsoDate(new Date(ms));
        if (datePreset === 'today' && iso !== todayIso) return false;
        if (weekRange && (iso < weekRange.startIso || iso > weekRange.endIso)) return false;
        if (monthRange && (iso < monthRange.startIso || iso > monthRange.endIso)) return false;
        if (datePreset === 'custom') {
          if (customStartDate && iso < customStartDate) return false;
          if (customEndDate && iso > customEndDate) return false;
        }
      }

      if (q) {
        const hay = [
          order.orderNo,
          order.customer?.name,
          order.customer?.phone,
          order.payment?.trxId,
          order.payment?.senderNumber,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    orders,
    statusFilter,
    methodFilter,
    paymentStatusFilter,
    datePreset,
    customStartDate,
    customEndDate,
    searchText,
  ]);

  const selectedOrder = useMemo(
    () => (selectedOrderId ? orders.find((o) => o.id === selectedOrderId) || null : null),
    [orders, selectedOrderId]
  );

  const handleOrderUpdated = useCallback((updated: WebOrder) => {
    setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
  }, []);

  if (!isPrivileged) {
    return (
      <div className="p-6">
        <div className="sm-glass-card rounded-2xl p-8 text-center border border-[var(--color-border-primary)] max-w-lg mx-auto">
          <AlertTriangle size={28} className="mx-auto text-[var(--color-warning-text)] mb-3" />
          <h2 className="text-lg font-bold text-[var(--color-text-primary)]">অ্যাক্সেস সীমিত</h2>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">
            Website Orders ইনবক্স শুধু Admin এবং Super Admin দেখতে পারবেন।
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="fin-canvas-mesh min-h-full p-3 sm:p-5 lg:p-6">
      <div className="max-w-[1160px] mx-auto space-y-4">
        {/* Header Card */}
        <section className="sm-glass-card rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl fin-badge-gold flex items-center justify-center shrink-0">
              <Globe size={20} />
            </div>
            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-bold tracking-tight text-[var(--color-text-primary)]">
                Website Orders
              </h1>
              <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                GadgetZu ওয়েবসাইট অর্ডার ইনবক্স · একবারে ৫০টি
                {lastFetchedAt > 0 && (
                  <>
                    <span className="mx-1.5">·</span>
                    <span className="font-mono tabular-nums">
                      সর্বশেষ আপডেট: {formatDhakaDateTimeCompact(lastFetchedAt)}
                    </span>
                  </>
                )}
              </p>
            </div>
          </div>

          <button
            type="button"
            data-fin-compact="true"
            onClick={() => void loadFirstPage({ force: true })}
            disabled={loading}
            className="sm-btn-press inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            রিফ্রেশ
          </button>
        </section>

        {/* Summary Strip (computed from loaded list — 0 extra reads) */}
        <section className="sm-glass-card rounded-2xl p-3.5 sm:p-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
            {[
              { label: 'নতুন', value: toBnDigits(summary.newCount), tone: 'text-[#d4af37]' },
              { label: 'নিশ্চিত', value: toBnDigits(summary.confirmedCount), tone: 'text-[var(--color-success-text)]' },
              { label: 'প্রক্রিয়াধীন', value: toBnDigits(summary.processingCount), tone: 'text-[var(--color-info-text)]' },
              { label: 'শিপড', value: toBnDigits(summary.shippedCount), tone: 'text-[var(--color-info-text)]' },
              { label: 'ডেলিভারড', value: toBnDigits(summary.deliveredCount), tone: 'text-[var(--color-success-text)]' },
              { label: 'বাতিল', value: toBnDigits(summary.cancelledCount), tone: 'text-[var(--color-danger-text)]' },
            ].map((item) => (
              <div key={item.label} className="space-y-0.5">
                <div className="text-[11px] font-semibold text-[var(--color-text-muted)]">
                  {item.label}
                </div>
                <div className={`text-lg font-bold font-mono tabular-nums ${item.tone}`}>
                  {item.value}
                </div>
              </div>
            ))}
            <div className="col-span-2 sm:col-span-2 lg:col-span-1 space-y-0.5">
              <div className="text-[11px] font-semibold text-[var(--color-text-muted)]">
                আজকের বিক্রয়
              </div>
              <div className="text-lg font-bold font-mono tabular-nums fin-text-gold">
                {formatBdtBn(summary.todaySales)}
              </div>
            </div>
          </div>
        </section>

        {/* Filter Card */}
        <section className="sm-glass-card rounded-2xl p-3 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="fin-tab-group inline-flex items-center gap-0.5 p-1 rounded-xl overflow-x-auto max-w-full no-scrollbar">
              {(
                [
                  { id: 'all', label: 'সব' },
                  { id: 'today', label: 'আজ' },
                  { id: 'week', label: 'এই সপ্তাহ' },
                  { id: 'month', label: 'এই মাস' },
                  { id: 'custom', label: 'কাস্টম' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  data-fin-compact="true"
                  onClick={() => setDatePreset(p.id)}
                  className={`sm-btn-press px-2.5 py-1 rounded-lg text-[11.5px] font-semibold whitespace-nowrap cursor-pointer ${
                    datePreset === p.id ? 'fin-tab-btn-active' : 'fin-tab-btn'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <select
              aria-label="স্ট্যাটাস ফিল্টার"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as WebOrderStatus | 'all')}
              className="rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--color-input-text)] cursor-pointer"
            >
              <option value="all">সব স্ট্যাটাস</option>
              {(Object.keys(WEB_ORDER_STATUS_LABELS_BN) as WebOrderStatus[]).map((st) => (
                <option key={st} value={st}>
                  {WEB_ORDER_STATUS_LABELS_BN[st]}
                </option>
              ))}
            </select>

            <select
              aria-label="পেমেন্ট পদ্ধতি ফিল্টার"
              value={methodFilter}
              onChange={(e) => setMethodFilter(e.target.value)}
              className="rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--color-input-text)] cursor-pointer"
            >
              <option value="all">সব পেমেন্ট পদ্ধতি</option>
              {availableMethods.map((m) => (
                <option key={m} value={m}>
                  {formatPaymentMethodLabel(m)}
                </option>
              ))}
            </select>

            <select
              aria-label="পেমেন্ট অবস্থা ফিল্টার"
              value={paymentStatusFilter}
              onChange={(e) => setPaymentStatusFilter(e.target.value)}
              className="rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--color-input-text)] cursor-pointer"
            >
              <option value="all">সব পেমেন্ট অবস্থা</option>
              <option value="cod">COD</option>
              <option value="pending">যাচাই বাকি</option>
              <option value="verified">যাচাই হয়েছে</option>
              <option value="rejected">ভুয়া / অমিল</option>
            </select>

            <div className="relative flex-1 min-w-[180px]">
              <Search
                size={13}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]"
              />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="অর্ডার নম্বর, নাম, ফোন, TrxID..."
                className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] pl-8 pr-8 py-1.5 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)]"
              />
              {searchText && (
                <button
                  type="button"
                  data-fin-compact="true"
                  onClick={() => setSearchText('')}
                  aria-label="সার্চ মুছুন"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>

          {datePreset === 'custom' && (
            <div className="flex flex-wrap items-center gap-2 text-xs pt-1">
              <input
                type="date"
                aria-label="শুরুর তারিখ"
                value={customStartDate}
                onChange={(e) => setCustomStartDate(e.target.value)}
                className="rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1 text-xs text-[var(--color-input-text)]"
              />
              <span className="text-[var(--color-text-muted)]">থেকে</span>
              <input
                type="date"
                aria-label="শেষের তারিখ"
                value={customEndDate}
                onChange={(e) => setCustomEndDate(e.target.value)}
                className="rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1 text-xs text-[var(--color-input-text)]"
              />
            </div>
          )}
        </section>

        {/* Error Banner */}
        {error && (
          <div
            role="alert"
            className="sm-glass-card rounded-2xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] px-4 py-3 text-xs sm:text-sm flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle size={16} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              data-fin-compact="true"
              onClick={() => setError(null)}
              aria-label="ত্রুটি বন্ধ করুন"
              className="opacity-80 hover:opacity-100 cursor-pointer shrink-0"
            >
              <X size={15} />
            </button>
          </div>
        )}

        {/* Orders Feed */}
        {loading ? (
          <div className="space-y-2">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="sm-glass-card rounded-2xl p-4 animate-pulse space-y-2">
                <div className="h-4 w-48 rounded bg-[var(--color-surface-card-hover)]" />
                <div className="h-3 w-72 max-w-full rounded bg-[var(--color-surface-card-hover)]" />
              </div>
            ))}
          </div>
        ) : filteredOrders.length === 0 ? (
          <div className="sm-glass-card rounded-2xl py-12 px-6 text-center max-w-md mx-auto">
            <div className="w-12 h-12 rounded-2xl fin-badge-gold flex items-center justify-center mx-auto mb-3">
              <Inbox size={24} />
            </div>
            <h3 className="text-sm font-bold text-[var(--color-text-primary)]">
              {orders.length === 0
                ? 'এখনও কোনো ওয়েব-অর্ডার আসেনি'
                : 'ফিল্টারে কোনো অর্ডার পাওয়া যায়নি'}
            </h3>
            <p className="text-xs text-[var(--color-text-muted)] mt-1">
              {orders.length === 0
                ? 'GadgetZu ওয়েবসাইটে নতুন অর্ডার এলে এখানে দেখা যাবে।'
                : 'ফিল্টার বদলে আবার চেষ্টা করুন।'}
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {filteredOrders.map((order) => {
              const createdMs = parseWebOrderTimestamp(order.createdAt);
              const isCod = isCodPaymentMethod(order.payment.method);
              const payLabel = formatPaymentMethodLabel(order.payment.method);
              const payStatus = getEffectiveWebPaymentStatus(order);
              const mismatch = isAmountClaimedMismatch(order);
              const normTrx = normalizeTrxId(order.payment.trxId);
              const isDupTrx = !isCod && Boolean(normTrx) && (duplicateTrxMap.get(normTrx)?.length || 0) >= 2;
              const totalQty = order.items.reduce((sum, it) => sum + (Number(it.qty) || 0), 0);

              return (
                <button
                  key={order.id}
                  type="button"
                  data-fin-compact="true"
                  onClick={() => setSelectedOrderId(order.id)}
                  className={`w-full text-left sm-glass-card fin-card-hover rounded-2xl overflow-hidden flex items-stretch gap-3 p-3 sm:px-4 sm:py-3 cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-gold-500 ${
                    order.status === 'new' ? 'ring-1 ring-[#d4af37]/40 bg-[#d4af37]/[0.03]' : ''
                  }`}
                >
                  {/* Colored Left Rail */}
                  <span
                    aria-hidden="true"
                    className={`w-1.5 rounded-full shrink-0 my-0.5 ${getStatusRailClass(order.status)}`}
                  />

                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-xs sm:text-sm font-bold font-mono tabular-nums text-[var(--color-text-primary)]">
                        {order.orderNo}
                      </span>
                      <span className="text-xs font-semibold text-[var(--color-text-primary)] truncate">
                        {order.customer.name}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-[var(--color-text-muted)]">
                        {order.customer.phone}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-md font-semibold border ${getStatusBadgeClass(order.status)}`}>
                        {WEB_ORDER_STATUS_LABELS_BN[order.status]}
                      </span>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md font-semibold border ${
                          isCod
                            ? 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border-[var(--color-border-primary)]'
                            : payStatus === 'verified'
                              ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]'
                              : payStatus === 'rejected'
                                ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]'
                                : 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]'
                        }`}
                      >
                        {isCod ? 'COD' : `${payLabel} · ${WEB_PAYMENT_STATUS_LABELS_BN[payStatus]}`}
                      </span>
                      <span className="text-[var(--color-text-muted)] font-mono tabular-nums">
                        {formatRelativeTimeBn(createdMs)}
                      </span>
                      <span aria-hidden="true" className="text-[var(--color-text-muted)]">·</span>
                      <span className="text-[var(--color-text-muted)] font-mono tabular-nums">
                        {toBnDigits(totalQty)} পিস ({toBnDigits(order.items.length)} আইটেম)
                      </span>
                      {isDupTrx && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-semibold bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)]">
                          <ShieldAlert size={11} />
                          ডুপ্লিকেট TrxID
                        </span>
                      )}
                      {mismatch && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-semibold bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)]">
                          <AlertTriangle size={11} />
                          পরিমাণ অমিল
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <div className="text-right">
                      <div className="text-sm font-bold font-mono tabular-nums fin-text-gold">
                        {formatBdtBn(order.total)}
                      </div>
                      <div className="text-[10.5px] text-[var(--color-text-muted)] font-mono tabular-nums">
                        {order.subBrand}
                      </div>
                    </div>
                    <ChevronRight size={16} className="text-[var(--color-text-muted)]" />
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* Load More Pagination Card */}
        {hasMore && !loading && (
          <div className="sm-glass-card rounded-2xl p-3 flex items-center justify-center">
            <button
              type="button"
              data-fin-compact="true"
              onClick={handleLoadMore}
              disabled={loadingMore}
              className="sm-btn-press px-5 py-2 rounded-xl text-xs font-semibold border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] cursor-pointer disabled:opacity-50"
            >
              {loadingMore ? 'লোড হচ্ছে...' : 'আরও লোড করুন (পরের ৫০টি)'}
            </button>
          </div>
        )}
      </div>

      {/* Centered Detail Modal (Desktop) / Full-Screen Sheet (Mobile) */}
      {user && (
        <WebsiteOrderDetailModal
          order={selectedOrder}
          allLoadedOrders={orders}
          user={user}
          duplicateTrxMap={duplicateTrxMap}
          onClose={() => setSelectedOrderId(null)}
          onOrderUpdated={handleOrderUpdated}
          onNavigateToOrder={onNavigateToOrder}
        />
      )}
    </div>
  );
};

export default WebsiteOrdersInbox;
