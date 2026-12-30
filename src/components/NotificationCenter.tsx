import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { registerNativeOverlayBackHandler } from '../utils/androidBackButton';
import {
  Bell,
  BellOff,
  CheckCheck,
  AlertTriangle,
  ShoppingBag,
  Clock,
  UserCheck,
  RefreshCw,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import {
  isBreakerOrQuotaStopError,
} from '../firebase/meteredFirestore';
import type {
  AppNotification,
  Product,
  RolePermissionsMap,
  UserProfile,
} from '../types';
import {
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  getLowStockProductsBounded,
  getPendingApprovalUsers,
  getProductAvailableStock,
} from '../firebase/db';
import { auth } from '../firebase/config';

interface NotificationCenterProps {
  user: UserProfile | null;
  rolePermissions?: RolePermissionsMap | null;
  rolePermissionsReady?: boolean;
  products?: Product[];
  currentTab?: string;
  currentSubAction?: string;
  onNavigate?: (tab: string, subAction?: string, initialId?: string | null) => void;
}

interface UnifiedNotificationItem {
  id: string;
  source: 'erp';
  type: string;
  title: string;
  message: string;
  createdAt: number;
  read: boolean;
  targetScreen?: string;
  subAction?: string;
  targetId?: string;
}

interface PanelPosition {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
}

type FilterTab = 'all' | 'unread';

const ANIMATION_DURATION_MS = 150;

function formatRelativeTime(timestamp: number): string {
  if (!timestamp || Number.isNaN(timestamp)) return '';
  const diffMs = Date.now() - timestamp;
  if (diffMs < 45_000) return 'Just now';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days}d ago`;
  return new Date(timestamp).toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
  });
}

export default function NotificationCenter({
  user,
  rolePermissions = null,
  rolePermissionsReady = false,
  products: propProducts,
  currentTab,
  currentSubAction,
  onNavigate,
}: NotificationCenterProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isMounted, setIsMounted] = useState(false);
  const [isVisible, setIsVisible] = useState(false);
  const [activeTab, setActiveTab] = useState<FilterTab>('all');

  const [notifications, setNotifications] = useState<UnifiedNotificationItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [panelPos, setPanelPos] = useState<PanelPosition>({
    top: 72,
    left: 16,
    width: 380,
    maxHeight: 480,
  });

  // Persist locally-read synthetic alert IDs (low_stock_*, pending_users_alert) per user session
  const localReadStorageKey = `sat_local_read_notifs_${user?.id || 'guest'}`;
  const [locallyReadIds, setLocallyReadIds] = useState<Set<string>>(() => {
    try {
      const saved = sessionStorage.getItem(localReadStorageKey);
      return saved ? new Set(JSON.parse(saved) as string[]) : new Set();
    } catch {
      return new Set();
    }
  });

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(localReadStorageKey);
      setLocallyReadIds(saved ? new Set(JSON.parse(saved) as string[]) : new Set());
    } catch {
      setLocallyReadIds(new Set());
    }
  }, [localReadStorageKey]);

  const markSyntheticIdsRead = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      setLocallyReadIds((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.add(id));
        try {
          sessionStorage.setItem(localReadStorageKey, JSON.stringify(Array.from(next)));
        } catch {}
        return next;
      });
    },
    [localReadStorageKey]
  );

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const locallyReadRef = useRef(locallyReadIds);
  locallyReadRef.current = locallyReadIds;
  const pendingApprovalCacheRef = useRef<{ ts: number; count: number }>({ ts: 0, count: 0 });

  const isSuperAdmin = user?.role === 'superadmin' || (user?.role as string) === 'super_admin';

  // Compile unified notifications from Firestore docs + Inventory alerts + User approvals
  const compileNotificationsList = useCallback(
    async (
      dbNotifs: AppNotification[]
    ): Promise<UnifiedNotificationItem[]> => {
      if (!user) return [];
      const readSet = locallyReadRef.current;
      const mergedMap = new Map<string, UnifiedNotificationItem>();

      // 1. Stored ERP notifications
      dbNotifs
        .filter(
          (n) =>
            !n.dismissedBy?.includes(user.id || '') &&
            n.type !== 'monthly_report_ready' &&
            (isSuperAdmin || n.type !== 'pending_approval') &&
            (!n.targetUserId || n.targetUserId === user.id)
        )
        .forEach((n) => {
          const isRead = Boolean(n.read || n.readBy?.includes(user.id || ''));
          mergedMap.set(n.id, {
            id: n.id,
            source: 'erp',
            type: n.type,
            title: n.title,
            message: n.message,
            createdAt: n.createdAt,
            read: isRead,
            targetScreen: n.targetScreen,
            subAction: n.subAction,
            targetId: n.targetId,
          });
        });

      // 2. Low Stock Check (reuses already-loaded products when available; otherwise runs a bounded low_stock query <= 30)
      const productsList =
        propProducts && propProducts.length > 0
          ? propProducts
          : await getLowStockProductsBounded(30).catch((err) => {
              if (isBreakerOrQuotaStopError(err)) throw err;
              return [] as Product[];
            });

      productsList
        .filter((p) => !p.archived)
        .forEach((p) => {
          const totalStock = getProductAvailableStock(p);
          const minThreshold = p.reorderThreshold || 5;
          if (totalStock <= minThreshold) {
            const id = `low_stock_${p.id}`;
            if (!mergedMap.has(id)) {
              mergedMap.set(id, {
                id,
                source: 'erp',
                type: 'low_stock',
                title: 'Low Stock Warning',
                message: `Product "${p.name}" has reached low stock level (${totalStock} units remaining).`,
                createdAt: p.createdAt || Date.now(),
                read: readSet.has(id),
                targetScreen: 'products',
              });
            }
          }
        });

      // 3. Pending Staff / Sign-up Approvals Check (Super Admin only - cached 3m across snapshot callbacks)
      if (isSuperAdmin) {
        const now = Date.now();
        let pendingCount = pendingApprovalCacheRef.current.count;
        if (now - pendingApprovalCacheRef.current.ts > 3 * 60 * 1000) {
          const pendingUsers = await getPendingApprovalUsers(20).catch((err) => {
            if (isBreakerOrQuotaStopError(err)) throw err;
            return [];
          });
          pendingCount = pendingUsers.length;
          pendingApprovalCacheRef.current = { ts: now, count: pendingCount };
        }
        if (pendingCount > 0 && !mergedMap.has('pending_users_alert')) {
          mergedMap.set('pending_users_alert', {
            id: 'pending_users_alert',
            source: 'erp',
            type: 'pending_approval',
            title: 'Pending Account Approvals',
            message: `There are ${pendingCount} pending user account(s) awaiting approval.`,
            createdAt: Date.now(),
            read: readSet.has('pending_users_alert'),
            targetScreen: 'users',
          });
        }
      }

      return Array.from(mergedMap.values()).sort((a, b) => b.createdAt - a.createdAt);
    },
    [user, isSuperAdmin, propProducts]
  );

  // Latest snapshot refs so product updates NEVER trigger Firestore reads
  const latestErpRef = useRef<AppNotification[]>([]);
  const compileFnRef = useRef(compileNotificationsList);
  compileFnRef.current = compileNotificationsList;

  const fetchAndCompileNotifications = useCallback(async (forceRefresh: boolean = false) => {
    if (!auth?.currentUser || !user?.id) return;
    setLoading(true);
    setFetchError(null);
    if (forceRefresh) {
      pendingApprovalCacheRef.current.ts = 0; // force fresh pending-users check on explicit refresh
    }
    try {
      const dbNotifs = await getNotifications(true, { limitCount: 15, forceRefresh });

      latestErpRef.current = dbNotifs;

      const compiled = await compileFnRef.current(dbNotifs);
      setNotifications(compiled);
      setHasLoadedOnce(true);
    } catch (err: any) {
      console.error('Failed to load notifications:', err);
      const isSuperAdmin = user?.role === 'superadmin';
      const message = isBreakerOrQuotaStopError(err)
        ? isSuperAdmin
          ? err?.message || 'Firestore safety circuit breaker stopped repeated reads.'
          : 'Notifications are temporarily paused. Please wait a moment and try again.'
        : err?.code === 'permission-denied' ||
            String(err?.message || '').toLowerCase().includes('permission')
          ? 'Unable to load notifications due to missing permissions.'
          : 'Could not load notifications right now. Please try again.';
      setFetchError(message);
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  // Re-compile locally from in-memory refs when products array updates (0 Firestore reads)
  useEffect(() => {
    if (!auth?.currentUser || !user?.id || !hasLoadedOnce) return;
    compileFnRef.current(latestErpRef.current)
      .then((compiled) => setNotifications(compiled))
      .catch(() => {});
  }, [propProducts, hasLoadedOnce, user?.id]);

  // Compute portal fixed position from trigger's bounding rect, clamped inside viewport
  const updatePosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    if (!triggerEl || typeof window === 'undefined') return;

    const rect = triggerEl.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const margin = 8;
    const gap = 8;
    const width = Math.min(380, Math.max(260, viewportW - margin * 2));

    // Right-aligned to the bell button, clamped inside viewport horizontally
    let left = rect.right - width;
    left = Math.max(margin, Math.min(left, viewportW - width - margin));

    // Vertically positioned below the bell, capped at 70vh and available space
    const preferredMaxHeight = Math.round(viewportH * 0.7);
    const spaceBelow = viewportH - rect.bottom - gap - margin;
    const spaceAbove = rect.top - gap - margin;

    let top = rect.bottom + gap;
    let maxHeight = Math.min(preferredMaxHeight, Math.max(220, spaceBelow));

    if (spaceBelow < 240 && spaceAbove > spaceBelow) {
      maxHeight = Math.min(preferredMaxHeight, Math.max(220, spaceAbove));
      top = Math.max(margin, rect.top - gap - maxHeight);
    }

    setPanelPos({ top, left, width, maxHeight });
  }, []);

  // Open / close 150ms animation lifecycle
  useEffect(() => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }

    if (isOpen) {
      setIsMounted(true);
      updatePosition();
      const raf = window.requestAnimationFrame(() => {
        updatePosition();
        setIsVisible(true);
      });
      return () => window.cancelAnimationFrame(raf);
    } else {
      setIsVisible(false);
      closeTimerRef.current = window.setTimeout(() => {
        setIsMounted(false);
      }, ANIMATION_DURATION_MS);
    }
  }, [isOpen, updatePosition]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  // Keep panel aligned on resize / scroll
  useEffect(() => {
    if (!isMounted) return;
    const handleReposition = () => updatePosition();
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [isMounted, updatePosition]);

  // Close on outside click & Escape
  useEffect(() => {
    if (!isOpen) return;

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        panelRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      ) {
        return;
      }
      setIsOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    const unregisterNativeBack = registerNativeOverlayBackHandler(() => {
      setIsOpen(false);
      triggerRef.current?.focus();
      return true;
    });
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
      unregisterNativeBack();
    };
  }, [isOpen]);

  // Close automatically on route/tab navigation
  useEffect(() => {
    setIsOpen(false);
  }, [currentTab, currentSubAction]);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );

  const visibleItems = useMemo(() => {
    const filtered =
      activeTab === 'unread'
        ? notifications.filter((n) => !n.read)
        : notifications;
    return filtered.slice(0, 30);
  }, [notifications, activeTab]);

  const handleMarkAllRead = async () => {
    if (!user || unreadCount === 0) return;
    const unread = notifications.filter((n) => !n.read);

    const syntheticIds = unread
      .filter(
        (n) =>
          n.source === 'erp' &&
          (n.id.startsWith('low_stock') || n.id.startsWith('pending'))
      )
      .map((n) => n.id);
    const erpUnreadIds = unread
      .filter(
        (n) =>
          !n.id.startsWith('low_stock') &&
          !n.id.startsWith('pending')
      )
      .map((n) => n.id);

    markSyntheticIdsRead(syntheticIds);
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));

    if (erpUnreadIds.length > 0) {
      await markAllNotificationsRead(erpUnreadIds, user.id).catch(() => {});
    }
  };

  const handleItemClick = async (notif: UnifiedNotificationItem) => {
    if (!notif.read && user) {
      if (notif.id.startsWith('low_stock') || notif.id.startsWith('pending')) {
        markSyntheticIdsRead([notif.id]);
      }
      setNotifications((prev) =>
        prev.map((n) => (n.id === notif.id ? { ...n, read: true } : n))
      );
      if (!notif.id.startsWith('low_stock') && !notif.id.startsWith('pending')) {
        await markNotificationRead(notif.id, user.id).catch(() => {});
      }
    }

    if (notif.targetScreen && onNavigate) {
      const targetTab =
        notif.targetScreen === 'due_payments' ? 'receivables' : notif.targetScreen;
      const targetSubAction =
        notif.subAction ||
        (notif.type === 'pending_approval' && (targetTab === 'users' || targetTab === 'products')
          ? 'pending'
          : undefined);
      onNavigate(targetTab, targetSubAction, notif.targetId || null);
      setIsOpen(false);
    }
  };

  const getIconForItem = (item: UnifiedNotificationItem) => {
    switch (item.type) {
      case 'low_stock':
        return <AlertTriangle size={16} className="text-amber-500" />;
      case 'order_status':
        return <ShoppingBag size={16} className="text-blue-500" />;
      case 'due_payment':
        return <Clock size={16} className="text-rose-500" />;
      case 'pending_approval':
        return <UserCheck size={16} className="text-teal-500" />;
      case 'product_review':
        return item.title.toLowerCase().includes('reject') ? (
          <XCircle size={16} className="text-rose-500" />
        ) : (
          <CheckCircle2 size={16} className="text-emerald-500" />
        );
      default:
        return <Bell size={16} className="text-slate-500 dark:text-slate-400" />;
    }
  };

  const portalDropdown =
    isMounted && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label="Notifications"
            style={{
              position: 'fixed',
              top: `${panelPos.top}px`,
              left: `${panelPos.left}px`,
              width: `${panelPos.width}px`,
              maxHeight: `${panelPos.maxHeight}px`,
              zIndex: 1000,
            }}
            className={`
              flex flex-col overflow-hidden rounded-2xl
              sm-glass-card border border-[var(--color-border-primary)]
              shadow-2xl text-[var(--color-text-primary)]
              origin-top-right transition-[opacity,transform] duration-150 ease-out
              ${
                isVisible
                  ? 'opacity-100 translate-y-0 scale-100 pointer-events-auto'
                  : 'opacity-0 -translate-y-1.5 scale-95 pointer-events-none'
              }
            `}
          >
            {/* Header Row */}
            <div className="px-4 py-3 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface-card-hover)]/75 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <Bell size={16} className="text-[var(--color-gold-accent)] shrink-0" />
                <h3 className="text-sm font-bold text-[var(--color-text-primary)] truncate">
                  Notifications
                </h3>
                {unreadCount > 0 && (
                  <span className="px-1.5 py-0.5 bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] text-[10px] font-mono tabular-nums font-bold rounded-full leading-none shrink-0">
                    {unreadCount}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => fetchAndCompileNotifications(true)}
                  disabled={loading}
                  title="Refresh notifications"
                  className="text-[11px] font-semibold text-[var(--color-text-secondary)] hover:text-[var(--color-gold-accent)] flex items-center gap-1 cursor-pointer rounded px-1.5 py-0.5 disabled:opacity-50"
                >
                  <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
                  <span className="hidden sm:inline">Refresh</span>
                </button>
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={handleMarkAllRead}
                    className="text-[11px] font-semibold text-[var(--color-gold-accent)] hover:underline flex items-center gap-1 cursor-pointer focus:outline-none focus:ring-2 focus:ring-[var(--color-focus-ring)]/40 rounded px-1 py-0.5"
                  >
                    <CheckCheck size={13} />
                    <span>Mark all read</span>
                  </button>
                )}
              </div>
            </div>

            {/* Filter Tabs Row (All / Unread) */}
            <div
              role="tablist"
              aria-label="Notification filter"
              className="px-4 py-2 border-b border-[var(--color-border-subtle)] flex items-center gap-2 bg-[var(--color-surface-card)]/60 shrink-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'all'}
                onClick={() => setActiveTab('all')}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-[var(--color-focus-ring)]/40 ${
                  activeTab === 'all'
                    ? 'bg-[var(--color-gold-accent)] text-[var(--color-gold-text-on-accent)] font-bold shadow-2xs'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)]'
                }`}
              >
                All ({notifications.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'unread'}
                onClick={() => setActiveTab('unread')}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-[var(--color-focus-ring)]/40 ${
                  activeTab === 'unread'
                    ? 'bg-[var(--color-gold-accent)] text-[var(--color-gold-text-on-accent)] font-bold shadow-2xs'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)]'
                }`}
              >
                Unread ({unreadCount})
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-[var(--color-border-subtle)]">
              {fetchError ? (
                <div className="p-4 m-3 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] flex items-start gap-3">
                  <AlertTriangle size={18} className="text-[var(--color-danger-text)] shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-semibold text-[var(--color-danger-text)]">
                      Failed to fetch notifications
                    </p>
                    <p className="text-[11px] text-[var(--color-danger-text)]/90 mt-0.5 leading-snug">
                      {fetchError}
                    </p>
                    <button
                      type="button"
                      onClick={() => fetchAndCompileNotifications(true)}
                      className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-rose-500/40"
                    >
                      <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
                      <span>Retry</span>
                    </button>
                  </div>
                </div>
              ) : loading && !hasLoadedOnce ? (
                <div className="p-3 space-y-2.5" aria-busy="true" aria-label="Loading notifications">
                  {[0, 1, 2, 3].map((idx) => (
                    <div
                      key={idx}
                      className="flex items-start gap-3 p-2.5 rounded-xl bg-[var(--color-surface-card-hover)]/60"
                    >
                      <div className="w-8 h-8 rounded-xl sm-skeleton shrink-0" />
                      <div className="flex-1 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="h-3 w-2/3 rounded sm-skeleton" />
                          <div className="h-2.5 w-10 rounded sm-skeleton" />
                        </div>
                        <div className="h-2.5 w-full rounded sm-skeleton" />
                        <div className="h-2.5 w-4/5 rounded sm-skeleton" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : visibleItems.length === 0 ? (
                <div className="py-10 px-6 text-center flex flex-col items-center justify-center gap-2">
                  <div className="w-11 h-11 rounded-2xl bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] flex items-center justify-center text-[var(--color-text-muted)]">
                    <BellOff size={20} />
                  </div>
                  <p className="text-xs font-semibold text-[var(--color-text-primary)] mt-1">
                    {activeTab === 'unread' && notifications.length > 0
                      ? 'No unread notifications'
                      : 'No notifications yet'}
                  </p>
                  <p className="text-[11px] text-[var(--color-text-muted)]">
                    {activeTab === 'unread' && notifications.length > 0
                      ? 'You are caught up on all alerts.'
                      : 'Inventory and order alerts will show up here.'}
                  </p>
                </div>
              ) : (
                visibleItems.map((notif) => (
                  <button
                    key={`${notif.source}_${notif.id}`}
                    type="button"
                    onClick={() => handleItemClick(notif)}
                    className={`w-full text-left p-3.5 hover:bg-[var(--color-surface-card-hover)] transition-colors cursor-pointer flex items-start gap-3 focus:outline-none focus:bg-[var(--color-surface-card-hover)] ${
                      !notif.read ? 'bg-[var(--color-gold-accent)]/8' : ''
                    }`}
                  >
                    <div className="p-2 rounded-xl bg-[var(--color-surface-card-hover)] border border-[var(--color-border-subtle)] shrink-0 mt-0.5">
                      {getIconForItem(notif)}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <h4
                          className={`text-xs truncate ${
                            !notif.read
                              ? 'font-bold text-[var(--color-text-primary)]'
                              : 'font-medium text-[var(--color-text-secondary)]'
                          }`}
                        >
                          {notif.subBrand ? `[${notif.subBrand}] ` : ''}
                          {notif.title}
                        </h4>
                        <span
                          className="text-[10px] text-[var(--color-text-muted)] font-mono shrink-0"
                          title={new Date(notif.createdAt).toLocaleString()}
                        >
                          {formatRelativeTime(notif.createdAt)}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--color-text-muted)] mt-0.5 leading-snug line-clamp-2">
                        {notif.message}
                      </p>
                    </div>

                    {!notif.read && (
                      <span
                        className="w-2 h-2 rounded-full bg-[var(--color-gold-accent)] shrink-0 mt-2 ring-2 ring-[var(--color-gold-accent)]/20"
                        aria-label="Unread"
                      />
                    )}
                  </button>
                ))
              )}
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <div className="relative inline-flex items-center">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          const next = !isOpen;
          setIsOpen(next);
          if (next && (!hasLoadedOnce || fetchError)) {
            fetchAndCompileNotifications(false);
          }
        }}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label={unreadCount > 0 ? `Notifications (${unreadCount} unread)` : 'Notifications'}
        title="Notifications & Alerts"
        className={`relative w-10 h-10 flex items-center justify-center rounded-xl border transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-[var(--color-focus-ring)]/40 ${
          isOpen
            ? 'bg-[var(--color-gold-accent)]/15 text-[var(--color-gold-accent)] border-[var(--color-gold-accent)]/50 shadow-xs'
            : 'bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] border-[var(--color-border-primary)] shadow-2xs'
        }`}
      >
        <Bell size={18} />
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 flex h-5 min-w-[20px] px-1 items-center justify-center rounded-full bg-rose-600 text-[10px] font-bold text-white shadow-xs ring-2 ring-[var(--color-bg-primary)] tabular-nums">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {portalDropdown}
    </div>
  );
}
