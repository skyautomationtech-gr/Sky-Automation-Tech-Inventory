import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Inbox,
  MessageSquare,
  Pencil,
  RefreshCw,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  confirmViewerOrder,
  fetchRealProductsForViewerOrder,
  getStaffOrdersByStatus,
  rejectViewerOrder,
} from '../firebase/viewerOrdersDb';
import {
  cloneDefaultOrderMessageTemplates,
  loadStaffOrderMessageConfig,
  type StaffOrderMessageTemplates,
} from '../utils/staffConfig';
import {
  ViewerOrderValidationError,
  buildViewerOrderMessage,
  buildViewerOrderWhatsAppUrl,
  computeStaffOrderSubtotal,
  computeStaffOrderTotal,
  formatViewerOrderAddress,
  formatViewerOrderItemsSummary,
  validateViewerOrderItemsAgainstProducts,
  type ViewerOrderItemIssue,
} from '../utils/viewerOrders';
import { getDhakaParts } from '../utils/dhakaDate';
import { getEffectiveVariantPrices } from '../utils/staffCatalog';
import type { Product, StaffOrder, StaffOrderItem, UserProfile } from '../types';

type InboxTab = 'submitted' | 'confirmed' | 'rejected';

const COURIER_OPTIONS = [
  'Hand to Hand',
  'CarryBee (Inside Dhaka)',
  'Steadfast (Outside Dhaka)',
  'Paperfly',
];

function formatBdt(amount: number): string {
  const num = Number(amount) || 0;
  return `৳${num.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

function formatDhakaTime(ts?: number): string {
  if (!ts) return '—';
  const p = getDhakaParts(ts);
  const h12 = p.hour % 12 || 12;
  const ampm = p.hour >= 12 ? 'PM' : 'AM';
  const min = String(p.minute).padStart(2, '0');
  return `${p.isoDate} · ${h12}:${min} ${ampm}`;
}

interface ViewerOrdersInboxProps {
  user: UserProfile | null;
}

export default function ViewerOrdersInbox({ user }: ViewerOrdersInboxProps) {
  const isAdminOrSuperAdmin =
    user?.role === 'superadmin' ||
    user?.role === 'admin' ||
    (user?.role as string) === 'super_admin';

  const [activeTab, setActiveTab] = useState<InboxTab>('submitted');
  const [listsByTab, setListsByTab] = useState<Record<InboxTab, StaffOrder[]>>({
    submitted: [],
    confirmed: [],
    rejected: [],
  });
  const loadedTabsRef = useRef<Record<InboxTab, boolean>>({
    submitted: false,
    confirmed: false,
    rejected: false,
  });

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedOrder, setSelectedOrder] = useState<StaffOrder | null>(null);
  const [realProductsMap, setRealProductsMap] = useState<Record<string, Product | null>>({});
  const [loadingProducts, setLoadingProducts] = useState(false);

  const [editMode, setEditMode] = useState(false);
  const [editItems, setEditItems] = useState<StaffOrderItem[]>([]);
  const [editDelivery, setEditDelivery] = useState('0');
  const [editDiscount, setEditDiscount] = useState('0');
  const [selectedCourier, setSelectedCourier] = useState('Hand to Hand');
  const [itemIssues, setItemIssues] = useState<ViewerOrderItemIssue[]>([]);

  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Post-action customer message panel (templates loaded lazily on demand)
  const templatesRef = useRef<StaffOrderMessageTemplates | null>(null);
  const [messagePanel, setMessagePanel] = useState<{
    kind: 'confirmed' | 'rejected';
    phone: string;
    orderRefNo: string;
    text: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [loadingTemplate, setLoadingTemplate] = useState(false);

  const loadTab = useCallback(async (tab: InboxTab, force = false) => {
    if (!force && loadedTabsRef.current[tab]) return;
    setLoading(true);
    setError(null);
    try {
      const rows = await getStaffOrdersByStatus(tab);
      loadedTabsRef.current[tab] = true;
      setListsByTab((prev) => ({ ...prev, [tab]: rows }));
    } catch (err: any) {
      setError(err?.message || 'Viewer Orders লোড করতে সমস্যা হয়েছে।');
    } finally {
      setLoading(false);
    }
  }, []);

  // Load ONLY the Submitted tab once on mount (1 bounded query, no live listener)
  useEffect(() => {
    if (!isAdminOrSuperAdmin) return;
    loadTab('submitted', false);
  }, [isAdminOrSuperAdmin, loadTab]);

  const handleSelectTab = (tab: InboxTab) => {
    setActiveTab(tab);
    setSelectedOrder(null);
    setEditMode(false);
    setRejectOpen(false);
    setItemIssues([]);
    setNotice(null);
    loadTab(tab, false);
  };

  const handleRefresh = () => {
    setNotice(null);
    loadTab(activeTab, true);
  };

  const inspectOrder = useCallback(async (order: StaffOrder) => {
    setSelectedOrder(order);
    setEditMode(false);
    setRejectOpen(false);
    setRejectReason('');
    setItemIssues([]);
    setError(null);
    setNotice(null);
    setMessagePanel(null);
    setCopied(false);
    setEditItems(order.items.map((it) => ({ ...it })));
    setEditDelivery(String(order.deliveryCharge ?? 0));
    setEditDiscount(String(order.discount ?? 0));
    setSelectedCourier('Hand to Hand');

    if (order.status === 'submitted' && order.items.length > 0) {
      setLoadingProducts(true);
      try {
        const pids = order.items.map((it) => it.productId);
        const map = await fetchRealProductsForViewerOrder(pids);
        setRealProductsMap(map);
      } catch (err: any) {
        setError(err?.message || 'আসল প্রোডাক্ট তথ্য লোড করা যায়নি।');
      } finally {
        setLoadingProducts(false);
      }
    } else {
      setRealProductsMap({});
    }
  }, []);

  const ensureTemplatesLoaded = useCallback(async (): Promise<StaffOrderMessageTemplates> => {
    if (templatesRef.current) return templatesRef.current;
    setLoadingTemplate(true);
    try {
      const res = await loadStaffOrderMessageConfig({ createIfMissing: false });
      templatesRef.current = res.config.templates;
      return res.config.templates;
    } catch {
      const fallback = cloneDefaultOrderMessageTemplates();
      templatesRef.current = fallback;
      return fallback;
    } finally {
      setLoadingTemplate(false);
    }
  }, []);

  const openCustomerMessageForOrder = useCallback(
    async (kind: 'confirmed' | 'rejected', order: StaffOrder, orderRefNo?: string) => {
      const templates = await ensureTemplatesLoaded();
      const text = buildViewerOrderMessage({
        kind,
        order,
        templates,
        orderRefNo: orderRefNo || order.orderId || order.id,
      });
      setMessagePanel({
        kind,
        phone: order.customer.phone,
        orderRefNo: orderRefNo || order.orderId || order.id,
        text,
      });
      setCopied(false);
    },
    [ensureTemplatesLoaded]
  );

  // Live client preview of item validation against the real fetched products
  const liveValidation = useMemo(() => {
    if (!selectedOrder || selectedOrder.status !== 'submitted' || loadingProducts) return null;
    if (Object.keys(realProductsMap).length === 0) return null;
    const map = new Map<string, Product | null>(Object.entries(realProductsMap));
    const itemsToCheck = editMode ? editItems : selectedOrder.items;
    return validateViewerOrderItemsAgainstProducts(itemsToCheck, map);
  }, [selectedOrder, realProductsMap, loadingProducts, editMode, editItems]);

  const effectiveItems = editMode ? editItems : selectedOrder?.items || [];
  const effectiveDelivery = editMode
    ? Math.max(0, Number(editDelivery) || 0)
    : Number(selectedOrder?.deliveryCharge || 0);
  const effectiveDiscount = editMode
    ? Math.max(0, Number(editDiscount) || 0)
    : Number(selectedOrder?.discount || 0);
  const effectiveSubtotal = computeStaffOrderSubtotal(effectiveItems);
  const effectiveTotal = computeStaffOrderTotal(effectiveItems, effectiveDelivery, effectiveDiscount);

  const handleConfirm = async () => {
    if (!selectedOrder || !user) return;
    setSubmitting(true);
    setError(null);
    setItemIssues([]);
    try {
      const actor = {
        uid: user.id,
        name: user.name || user.email || 'Admin',
      };
      const edits = editMode
        ? {
            items: editItems,
            deliveryCharge: Math.max(0, Number(editDelivery) || 0),
            discount: Math.max(0, Number(editDiscount) || 0),
            courier: selectedCourier,
          }
        : { courier: selectedCourier };

      const res = await confirmViewerOrder({
        staffOrderId: selectedOrder.id,
        actor,
        edits,
      });

      if (res.status === 'already_confirmed') {
        setNotice(`এই অর্ডারটি আগেই Confirm করা হয়েছে (Order ID: ${res.orderId})।`);
      } else {
        setNotice(
          `অর্ডার Confirm সম্পন্ন হয়েছে! ইনভয়েস: ${res.invoiceNumber || res.invoiceId || res.orderId}`
        );
      }

      const confirmedOrder: StaffOrder = res.staffOrder || {
        ...selectedOrder,
        status: 'confirmed',
        orderId: res.orderId,
      };
      setListsByTab((prev) => ({
        ...prev,
        submitted: prev.submitted.filter((o) => o.id !== selectedOrder.id),
        confirmed: loadedTabsRef.current.confirmed
          ? [confirmedOrder, ...prev.confirmed.filter((o) => o.id !== confirmedOrder.id)]
          : prev.confirmed,
      }));
      setSelectedOrder(confirmedOrder);
      setEditMode(false);
      await openCustomerMessageForOrder(
        'confirmed',
        confirmedOrder,
        res.invoiceNumber || res.orderId
      );
    } catch (err: any) {
      if (err instanceof ViewerOrderValidationError) {
        setItemIssues(err.issues);
        setError(`Confirm আটকে দেওয়া হয়েছে: ${err.message}`);
      } else {
        setError(err?.message || 'অর্ডার Confirm করতে সমস্যা হয়েছে।');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async () => {
    if (!selectedOrder || !user) return;
    if (!rejectReason.trim()) {
      setError('Reject করার কারণ লেখা বাধ্যতামূলক।');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const updated = await rejectViewerOrder({
        staffOrderId: selectedOrder.id,
        actor: {
          uid: user.id,
          name: user.name || user.email || 'Admin',
        },
        reason: rejectReason.trim(),
      });
      setListsByTab((prev) => ({
        ...prev,
        submitted: prev.submitted.filter((o) => o.id !== selectedOrder.id),
        rejected: loadedTabsRef.current.rejected
          ? [updated, ...prev.rejected.filter((o) => o.id !== updated.id)]
          : prev.rejected,
      }));
      setSelectedOrder(updated);
      setRejectOpen(false);
      setNotice('অর্ডারটি Reject করা হয়েছে। স্টক বা অর্ডারে কোনো পরিবর্তন হয়নি।');
      await openCustomerMessageForOrder('rejected', updated);
    } catch (err: any) {
      setError(err?.message || 'অর্ডার Reject করতে সমস্যা হয়েছে।');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyMessage = async () => {
    if (!messagePanel) return;
    try {
      await navigator.clipboard.writeText(messagePanel.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('বার্তা কপি করা যায়নি। অনুগ্রহ করে ম্যানুয়ালি সিলেক্ট করে কপি করুন।');
    }
  };

  if (!isAdminOrSuperAdmin) {
    return (
      <div className="p-6">
        <div className="sm-glass-card rounded-2xl p-8 text-center border border-[var(--color-border-primary)]">
          <AlertTriangle size={28} className="mx-auto text-[var(--color-warning-text)] mb-3" />
          <h2 className="text-lg font-semibold text-[var(--color-text-primary)]">
            অ্যাক্সেস সীমিত
          </h2>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">
            Viewer Orders ইনবক্স শুধু Admin এবং Super Admin ব্যবহার করতে পারবেন।
          </p>
        </div>
      </div>
    );
  }

  const activeRows = listsByTab[activeTab] || [];
  const mergedIssues: ViewerOrderItemIssue[] =
    itemIssues.length > 0 ? itemIssues : liveValidation?.issues || [];

  return (
    <div className="p-4 sm:p-6 space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-[var(--color-text-primary)]">
            Viewer Orders
          </h1>
          <p className="text-xs sm:text-sm text-[var(--color-text-muted)] mt-0.5">
            মোবাইল সেলস অ্যাপ থেকে আসা অনুরোধ · একবারে সর্বোচ্চ ৫০টি · লাইভ listener নেই
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading}
            className="sm-btn-press inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            রিফ্রেশ
          </button>
        </div>
      </div>

      {/* Segmented Filter Tabs */}
      <div className="inline-flex items-center gap-1 p-1 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)]">
        {(
          [
            { id: 'submitted', label: 'Submitted' },
            { id: 'confirmed', label: 'Confirmed' },
            { id: 'rejected', label: 'Rejected' },
          ] as const
        ).map((tab) => {
          const isActive = activeTab === tab.id;
          const count = loadedTabsRef.current[tab.id] ? listsByTab[tab.id].length : null;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => handleSelectTab(tab.id)}
              className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                isActive
                  ? 'bg-[var(--color-gold-accent)] text-[var(--color-gold-text-on-accent)]'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
              }`}
            >
              {tab.label}
              {count !== null && (
                <span className="ml-1.5 font-mono tabular-nums opacity-85">{count}</span>
              )}
            </button>
          );
        })}
      </div>

      {/* Feedback banners */}
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] px-4 py-3 text-xs sm:text-sm flex items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle size={16} className="shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="opacity-80 hover:opacity-100 cursor-pointer shrink-0"
            aria-label="Close error"
          >
            <X size={15} />
          </button>
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="rounded-xl border border-[var(--color-success-border)] bg-[var(--color-success-bg)] text-[var(--color-success-text)] px-4 py-3 text-xs sm:text-sm flex items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2">
            <CheckCircle2 size={16} className="shrink-0 mt-0.5" />
            <span>{notice}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="opacity-80 hover:opacity-100 cursor-pointer shrink-0"
            aria-label="Close notice"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Main Split Layout: List + Detail Panel */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Orders List */}
        <div
          className={`sm-glass-card rounded-2xl border border-[var(--color-border-primary)] overflow-hidden ${
            selectedOrder ? 'xl:col-span-5' : 'xl:col-span-12'
          }`}
        >
          {loading ? (
            <div className="divide-y divide-[var(--color-border-subtle)]">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="p-4 animate-pulse space-y-2">
                  <div className="h-4 w-48 rounded bg-[var(--color-surface-card-hover)]" />
                  <div className="h-3 w-72 max-w-full rounded bg-[var(--color-surface-card-hover)]" />
                  <div className="h-3 w-36 rounded bg-[var(--color-surface-card-hover)]" />
                </div>
              ))}
            </div>
          ) : activeRows.length === 0 ? (
            <div className="p-12 text-center">
              <Inbox size={32} className="mx-auto text-[var(--color-text-muted)] mb-3" />
              <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                এই তালিকায় কোনো Viewer Order নেই
              </p>
              <p className="text-xs text-[var(--color-text-muted)] mt-1">
                নতুন অনুরোধ দেখতে “রিফ্রেশ” বোতামে ক্লিক করুন।
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--color-border-subtle)]">
              {activeRows.map((order) => {
                const isSelected = selectedOrder?.id === order.id;
                const total = computeStaffOrderTotal(
                  order.items,
                  order.deliveryCharge,
                  order.discount
                );
                return (
                  <button
                    key={order.id}
                    type="button"
                    onClick={() => inspectOrder(order)}
                    className={`w-full text-left p-4 transition-colors cursor-pointer block ${
                      isSelected
                        ? 'bg-[var(--color-surface-card-hover)]'
                        : 'hover:bg-[var(--color-surface-card-hover)]/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-sm font-semibold text-[var(--color-text-primary)]">
                          <span className="truncate">{order.customer.name || 'গ্রাহক'}</span>
                          <span className="text-xs font-mono font-normal text-[var(--color-text-muted)] tabular-nums">
                            {order.customer.phone}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-[var(--color-text-muted)]">
                          <span>স্টাফ: {order.createdByName}</span>
                          <span aria-hidden="true">·</span>
                          <span>{order.subBrand}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {formatDhakaTime(order.createdAt)}
                          </span>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-sm font-semibold font-mono tabular-nums text-[var(--color-gold-accent)]">
                          {formatBdt(total)}
                        </div>
                        <div className="text-[11px] text-[var(--color-text-muted)] font-mono tabular-nums">
                          {order.items.length} আইটেম
                        </div>
                      </div>
                    </div>

                    <p className="mt-2 text-xs text-[var(--color-text-secondary)] truncate">
                      {formatViewerOrderItemsSummary(order.items)}
                    </p>

                    {order.advanceClaim && order.advanceClaim.amount > 0 && (
                      <p className="mt-1.5 text-[11px] text-[var(--color-warning-text)] font-medium">
                        অগ্রিম দাবি: {formatBdt(order.advanceClaim.amount)} ({order.advanceClaim.method}
                        {order.advanceClaim.reference ? ` · Ref: ${order.advanceClaim.reference}` : ''}) — যাচাই হয়নি
                      </p>
                    )}

                    {order.status === 'rejected' && order.rejectReason && (
                      <p className="mt-1.5 text-[11px] text-[var(--color-danger-text)]">
                        কারণ: {order.rejectReason}
                      </p>
                    )}
                    {order.status === 'confirmed' && order.orderId && (
                      <p className="mt-1.5 text-[11px] text-[var(--color-success-text)] font-mono tabular-nums">
                        Order ID: {order.orderId}
                      </p>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Detail / Action Panel */}
        {selectedOrder && (
          <div className="xl:col-span-7 sm-glass-card rounded-2xl border border-[var(--color-border-primary)] p-5 space-y-5">
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-[var(--color-border-subtle)]">
              <div className="min-w-0">
                <h2 className="text-lg font-semibold text-[var(--color-text-primary)] truncate">
                  {selectedOrder.customer.name}
                </h2>
                <div className="mt-1 flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-[var(--color-text-muted)]">
                  <span className="font-mono tabular-nums">{selectedOrder.customer.phone}</span>
                  <span aria-hidden="true">·</span>
                  <span>{selectedOrder.subBrand}</span>
                  <span aria-hidden="true">·</span>
                  <span>স্টাফ: {selectedOrder.createdByName}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {formatDhakaTime(selectedOrder.createdAt)}
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-[var(--color-text-secondary)]">
                  ঠিকানা: {formatViewerOrderAddress(selectedOrder)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedOrder(null);
                  setEditMode(false);
                  setRejectOpen(false);
                }}
                className="p-2 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] cursor-pointer shrink-0"
                aria-label="Close detail panel"
              >
                <X size={16} />
              </button>
            </div>

            {/* Advance Claim Info (Unverified) */}
            {selectedOrder.advanceClaim && selectedOrder.advanceClaim.amount > 0 && (
              <div className="rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-4 py-3 text-xs text-[var(--color-warning-text)]">
                <span className="font-semibold">
                  অগ্রিম দাবি (যাচাই হয়নি): {formatBdt(selectedOrder.advanceClaim.amount)}
                </span>
                <span className="mx-1.5">·</span>
                <span>{selectedOrder.advanceClaim.method}</span>
                {selectedOrder.advanceClaim.reference && (
                  <>
                    <span className="mx-1.5">·</span>
                    <span className="font-mono">Ref: {selectedOrder.advanceClaim.reference}</span>
                  </>
                )}
                <p className="mt-1 opacity-90">
                  Confirm করলে কোনো payment বা Finance পোস্টিং তৈরি হবে না। পরে Orders থেকে নিজে পেমেন্ট সংগ্রহ করবেন।
                </p>
              </div>
            )}

            {selectedOrder.note && (
              <div className="text-xs text-[var(--color-text-secondary)]">
                <span className="font-semibold text-[var(--color-text-primary)]">নোট:</span>{' '}
                {selectedOrder.note}
              </div>
            )}

            {/* Items Table */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
                  আইটেম তালিকা ({effectiveItems.length})
                </h3>
                {selectedOrder.status === 'submitted' && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditMode((prev) => !prev);
                      setItemIssues([]);
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--color-gold-accent)] hover:opacity-85 cursor-pointer"
                  >
                    <Pencil size={13} />
                    {editMode ? 'এডিট বাতিল করুন' : 'এডিট করে Confirm'}
                  </button>
                )}
              </div>

              {loadingProducts && (
                <p className="text-xs text-[var(--color-text-muted)]">
                  আসল products ডকুমেন্ট থেকে স্টক ও Last Price যাচাই হচ্ছে...
                </p>
              )}

              <div className="divide-y divide-[var(--color-border-subtle)] border-y border-[var(--color-border-subtle)]">
                {effectiveItems.map((item, idx) => {
                  const realProd = realProductsMap[item.productId];
                  const itemErrs = mergedIssues.filter((iss) => iss.index === idx);
                  const variant = realProd?.variants?.find((v) => v.id === item.variantId);
                  const prodLastPrice = realProd
                    ? getEffectiveVariantPrices(realProd, variant).lastPrice
                    : null;
                  const liveStock = variant
                    ? Math.max(0, (Number(variant.stock) || 0) - (Number(variant.reservedQty) || 0))
                    : null;

                  return (
                    <div key={`${item.productId}-${item.variantId}-${idx}`} className="py-3 space-y-2">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-[var(--color-text-primary)] truncate">
                            {item.name}
                          </p>
                          <div className="text-[11px] text-[var(--color-text-muted)] font-mono tabular-nums flex items-center flex-wrap gap-x-2">
                            {item.sku && <span>SKU: {item.sku}</span>}
                            {variant && (
                              <span>
                                {variant.color}
                                {variant.model && variant.model.toLowerCase() !== 'standard'
                                  ? ` / ${variant.model}`
                                  : ''}
                              </span>
                            )}
                            {selectedOrder.status === 'submitted' && !loadingProducts && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>
                                  Last Price:{' '}
                                  {prodLastPrice !== null ? formatBdt(prodLastPrice) : 'সেট নেই'}
                                </span>
                                {liveStock !== null && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>স্টক: {liveStock}</span>
                                  </>
                                )}
                              </>
                            )}
                          </div>
                        </div>

                        <div className="text-right shrink-0 flex items-center gap-2">
                          {editMode ? (
                            <>
                              <input
                                type="number"
                                min={1}
                                value={item.qty}
                                onChange={(e) => {
                                  const nextQty = Math.max(1, Math.round(Number(e.target.value) || 1));
                                  setEditItems((prev) =>
                                    prev.map((row, rIdx) =>
                                      rIdx === idx ? { ...row, qty: nextQty } : row
                                    )
                                  );
                                }}
                                aria-label={`Quantity for ${item.name}`}
                                className="w-16 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2 py-1 text-xs font-mono tabular-nums text-[var(--color-input-text)] text-right"
                              />
                              <input
                                type="number"
                                min={prodLastPrice ?? 0}
                                value={item.unitPrice}
                                onChange={(e) => {
                                  const nextPrice = Math.max(0, Number(e.target.value) || 0);
                                  setEditItems((prev) =>
                                    prev.map((row, rIdx) =>
                                      rIdx === idx ? { ...row, unitPrice: nextPrice } : row
                                    )
                                  );
                                }}
                                aria-label={`Unit price for ${item.name}`}
                                className="w-24 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2 py-1 text-xs font-mono tabular-nums text-[var(--color-input-text)] text-right"
                              />
                              {editItems.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditItems((prev) => prev.filter((_, rIdx) => rIdx !== idx));
                                    setItemIssues([]);
                                  }}
                                  className="p-1.5 rounded-lg text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)] cursor-pointer"
                                  title="আইটেম বাদ দিন"
                                  aria-label={`Remove ${item.name}`}
                                >
                                  <Trash2 size={14} />
                                </button>
                              )}
                            </>
                          ) : (
                            <div className="font-mono tabular-nums text-xs">
                              <div className="text-[var(--color-text-secondary)]">
                                {item.qty} × {formatBdt(item.unitPrice)}
                              </div>
                              <div className="font-semibold text-[var(--color-text-primary)]">
                                {formatBdt(item.qty * item.unitPrice)}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>

                      {itemErrs.length > 0 && (
                        <div className="space-y-1">
                          {itemErrs.map((iss, eIdx) => (
                            <p
                              key={eIdx}
                              className="text-[11px] font-medium text-[var(--color-danger-text)] flex items-center gap-1.5"
                            >
                              <AlertTriangle size={12} className="shrink-0" />
                              <span>{iss.reason}</span>
                            </p>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Pricing Summary & Optional Admin Edits */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              {selectedOrder.status === 'submitted' && (
                <div className="space-y-3">
                  <label className="block space-y-1">
                    <span className="text-[var(--color-text-muted)]">কুরিয়ার</span>
                    <select
                      value={selectedCourier}
                      onChange={(e) => setSelectedCourier(e.target.value)}
                      className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-xs text-[var(--color-input-text)]"
                    >
                      {COURIER_OPTIONS.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </label>
                  {editMode && (
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block space-y-1">
                        <span className="text-[var(--color-text-muted)]">ডেলিভারি চার্জ</span>
                        <input
                          type="number"
                          min={0}
                          value={editDelivery}
                          onChange={(e) => setEditDelivery(e.target.value)}
                          className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-xs font-mono tabular-nums text-[var(--color-input-text)]"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[var(--color-text-muted)]">ডিসকাউন্ট</span>
                        <input
                          type="number"
                          min={0}
                          value={editDiscount}
                          onChange={(e) => setEditDiscount(e.target.value)}
                          className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-xs font-mono tabular-nums text-[var(--color-input-text)]"
                        />
                      </label>
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-1.5 sm:ml-auto w-full max-w-xs font-mono tabular-nums">
                <div className="flex justify-between text-[var(--color-text-muted)]">
                  <span>সাবটোটাল</span>
                  <span>{formatBdt(effectiveSubtotal)}</span>
                </div>
                <div className="flex justify-between text-[var(--color-text-muted)]">
                  <span>ডেলিভারি চার্জ</span>
                  <span>{formatBdt(effectiveDelivery)}</span>
                </div>
                <div className="flex justify-between text-[var(--color-text-muted)]">
                  <span>ডিসকাউন্ট</span>
                  <span>−{formatBdt(effectiveDiscount)}</span>
                </div>
                <div className="flex justify-between pt-2 border-t border-[var(--color-border-subtle)] text-sm font-semibold text-[var(--color-gold-accent)]">
                  <span>মোট</span>
                  <span>{formatBdt(effectiveTotal)}</span>
                </div>
              </div>
            </div>

            {/* Action Buttons for Submitted Orders */}
            {selectedOrder.status === 'submitted' && (
              <div className="space-y-4 pt-3 border-t border-[var(--color-border-subtle)]">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={handleConfirm}
                    disabled={
                      submitting ||
                      loadingProducts ||
                      Boolean(liveValidation && !liveValidation.valid)
                    }
                    className="sm-btn-press inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-semibold bg-[var(--color-gold-accent)] text-[var(--color-gold-text-on-accent)] hover:opacity-90 disabled:opacity-45 cursor-pointer"
                  >
                    <CheckCircle2 size={15} />
                    {submitting
                      ? 'Confirm হচ্ছে...'
                      : editMode
                        ? 'এডিট সেভ ও Confirm করুন'
                        : 'Confirm করুন'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setRejectOpen((prev) => !prev)}
                    disabled={submitting}
                    className="sm-btn-press inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] hover:opacity-90 disabled:opacity-45 cursor-pointer"
                  >
                    <XCircle size={15} />
                    Reject করুন
                  </button>
                </div>

                {rejectOpen && (
                  <div className="space-y-2.5 pt-2">
                    <label className="block space-y-1">
                      <span className="text-xs font-semibold text-[var(--color-text-primary)]">
                        Reject করার কারণ (বাধ্যতামূলক)
                      </span>
                      <textarea
                        rows={2}
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="যেমন: স্টক শেষ / গ্রাহকের নম্বর বন্ধ / Last Price-এর নিচে"
                        className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-xs text-[var(--color-input-text)] focus:outline-hidden focus:ring-2 focus:ring-[var(--color-focus-ring)]/40"
                      />
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleReject}
                        disabled={submitting || !rejectReason.trim()}
                        className="sm-btn-press px-4 py-2 rounded-xl text-xs font-semibold border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] disabled:opacity-45 cursor-pointer"
                      >
                        Reject নিশ্চিত করুন
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRejectOpen(false);
                          setRejectReason('');
                        }}
                        className="px-3 py-2 rounded-xl text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                      >
                        বাতিল
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Existing Confirmed/Rejected Action to Prepare Customer Message */}
            {(selectedOrder.status === 'confirmed' || selectedOrder.status === 'rejected') &&
              !messagePanel && (
                <div className="pt-3 border-t border-[var(--color-border-subtle)] flex items-center justify-between gap-3">
                  <div className="text-xs text-[var(--color-text-muted)]">
                    {selectedOrder.status === 'confirmed'
                      ? `Confirmed · Order ID: ${selectedOrder.orderId || '—'}`
                      : `Rejected · কারণ: ${selectedOrder.rejectReason || '—'}`}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      openCustomerMessageForOrder(
                        selectedOrder.status === 'confirmed' ? 'confirmed' : 'rejected',
                        selectedOrder
                      )
                    }
                    disabled={loadingTemplate}
                    className="sm-btn-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border border-[var(--color-border-primary)] bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <MessageSquare size={14} />
                    {loadingTemplate ? 'লোড হচ্ছে...' : 'বার্তা তৈরি করুন'}
                  </button>
                </div>
              )}

            {/* Customer Message Copy / WhatsApp Panel */}
            {messagePanel && (
              <div className="pt-4 border-t border-[var(--color-border-subtle)] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
                    গ্রাহকের জন্য বার্তা ({messagePanel.kind === 'confirmed' ? 'Confirmed' : 'Rejected'})
                  </h3>
                  <button
                    type="button"
                    onClick={() => setMessagePanel(null)}
                    className="text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                  >
                    লুকান
                  </button>
                </div>
                <textarea
                  rows={5}
                  value={messagePanel.text}
                  onChange={(e) =>
                    setMessagePanel((prev) => (prev ? { ...prev, text: e.target.value } : null))
                  }
                  className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2.5 text-xs text-[var(--color-input-text)] leading-relaxed"
                />
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={handleCopyMessage}
                    className="sm-btn-press inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold border border-[var(--color-border-primary)] bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] cursor-pointer"
                  >
                    {copied ? <Check size={14} /> : <Copy size={14} />}
                    {copied ? 'কপি হয়েছে' : 'কপি করো'}
                  </button>
                  <a
                    href={buildViewerOrderWhatsAppUrl(messagePanel.phone, messagePanel.text)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="sm-btn-press inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--color-gold-accent)] text-[var(--color-gold-text-on-accent)] hover:opacity-90"
                  >
                    <ExternalLink size={14} />
                    WhatsApp-এ পাঠাও
                  </a>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
