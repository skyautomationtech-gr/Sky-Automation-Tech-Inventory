import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  MessageCircle,
  Package,
  Phone,
  ShieldAlert,
  ShieldCheck,
  Truck,
  X,
  XCircle,
} from 'lucide-react';
import SafeModalPortal from './SafeModalPortal';
import ProductImage from './ProductImage';
import { Button, useToast } from '../design-system';
import {
  WEB_ORDER_STATUS_LABELS_BN,
  WEB_PAYMENT_STATUS_LABELS_BN,
  WebOrderStockValidationError,
  WebOrderUnverifiedPaymentError,
  formatBdtBn,
  formatDhakaDateTimeCompact,
  formatPaymentMethodLabel,
  formatRelativeTimeBn,
  formatWebOrderAddress,
  getEffectiveWebPaymentStatus,
  isAmountClaimedMismatch,
  isCodPaymentMethod,
  normalizeTrxId,
  parseWebOrderTimestamp,
  resolveWebOrderTargetVariant,
  validateWebOrderItemsStock,
  type WebOrderItemStockIssue,
  type WebOrderPaymentVerificationStatus,
} from '../utils/webOrders';
import {
  confirmWebOrder,
  fetchRealProductsForWebOrder,
  setPaymentStatus,
  updateWebOrderStatus,
} from '../firebase/webOrdersDb';
import { resolveVariantSellingPrice } from '../utils/productVariants';
import { normalizeBdPhoneInput } from '../utils/webStoreValidation';
import type { Product, UserProfile } from '../types';
import type { WebOrder, WebOrderStatus } from '../types/webStore';

export interface WebsiteOrderDetailModalProps {
  order: WebOrder | null;
  allLoadedOrders: WebOrder[];
  user: UserProfile;
  duplicateTrxMap: Map<string, string[]>;
  onClose: () => void;
  onOrderUpdated: (updated: WebOrder) => void;
  onNavigateToOrder?: (orderId: string) => void;
}

const STATUS_BADGE_CLASSES: Record<WebOrderStatus, string> = {
  new: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]',
  confirmed: 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]',
  processing: 'bg-[var(--color-info-bg)] text-[var(--color-info-text)] border-[var(--color-info-border)]',
  shipped: 'bg-[var(--color-info-bg)] text-[var(--color-info-text)] border-[var(--color-info-border)]',
  delivered: 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]',
  cancelled: 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]',
  rejected: 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]',
};

function getWhatsappHref(phone: string, orderNo: string): string {
  const local = normalizeBdPhoneInput(phone);
  const digits = local.startsWith('01') ? `88${local}` : phone.replace(/[^\d]/g, '');
  const text = encodeURIComponent(`আসসালামু আলাইকুম, আপনার GadgetZu অর্ডার (${orderNo}) সম্পর্কে যোগাযোগ করছি।`);
  return `https://wa.me/${digits}?text=${text}`;
}

export const WebsiteOrderDetailModal: React.FC<WebsiteOrderDetailModalProps> = ({
  order,
  allLoadedOrders,
  user,
  duplicateTrxMap,
  onClose,
  onOrderUpdated,
  onNavigateToOrder,
}) => {
  const { showToast } = useToast();
  const [productsMap, setProductsMap] = useState<Record<string, Product | null>>({});
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [adminNote, setAdminNote] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [stockIssues, setStockIssues] = useState<WebOrderItemStockIssue[]>([]);

  // Sub-modals for confirmations
  const [confirmPrompt, setConfirmPrompt] = useState<'normal' | 'unverified_mfs' | null>(null);
  const [cancelRejectMode, setCancelRejectMode] = useState<'cancelled' | 'rejected' | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  const busyRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Android Back button support while modal is open
  useEffect(() => {
    if (!order || typeof window === 'undefined') return;
    const stateTag = { __smWebOrderModal: order.id };
    let poppedByHandler = false;
    try {
      window.history.pushState(stateTag, '');
    } catch {}

    const handlePopState = () => {
      if (busyRef.current) return;
      poppedByHandler = true;
      onCloseRef.current();
    };
    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      if (!poppedByHandler) {
        try {
          if (window.history.state?.__smWebOrderModal === order.id) {
            window.history.back();
          }
        } catch {}
      }
    };
  }, [order?.id]);

  // Reset local state & load live product stock when opening an order
  useEffect(() => {
    if (!order) return;
    setAdminNote(order.adminNote || '');
    setActionError(null);
    setStockIssues([]);
    setConfirmPrompt(null);
    setCancelRejectMode(null);
    setCancelReason('');
    setCopiedKey(null);

    const pids: string[] = Array.from(
      new Set<string>(order.items.map((it) => String(it.productId || '').trim()).filter(Boolean))
    );
    if (pids.length === 0) {
      setProductsMap({});
      return;
    }

    let cancelled = false;
    setLoadingProducts(true);
    fetchRealProductsForWebOrder(pids)
      .then((map) => {
        if (!cancelled) setProductsMap(map);
      })
      .catch(() => {
        if (!cancelled) setProductsMap({});
      })
      .finally(() => {
        if (!cancelled) setLoadingProducts(false);
      });

    return () => {
      cancelled = true;
    };
  }, [order?.id]);

  const liveValidation = useMemo(() => {
    if (!order || loadingProducts || Object.keys(productsMap).length === 0) return null;
    const map = new Map<string, Product | null>(Object.entries(productsMap));
    return validateWebOrderItemsStock(order.items, map);
  }, [order, productsMap, loadingProducts]);

  if (!order) return null;

  const isCod = isCodPaymentMethod(order.payment.method);
  const payLabel = formatPaymentMethodLabel(order.payment.method);
  const payStatus = getEffectiveWebPaymentStatus(order);
  const amountMismatch = isAmountClaimedMismatch(order);
  const normTrx = normalizeTrxId(order.payment.trxId);
  const dupOrderIds = normTrx ? (duplicateTrxMap.get(normTrx) || []).filter((id) => id !== order.id) : [];
  const hasDuplicateTrx = !isCod && dupOrderIds.length > 0;
  const dupOrderNos = dupOrderIds
    .map((id) => allLoadedOrders.find((o) => o.id === id)?.orderNo || id)
    .slice(0, 3);

  const mergedIssues = stockIssues.length > 0 ? stockIssues : (order.status === 'new' ? liveValidation?.issues || [] : []);
  const hasStockShortage = order.status === 'new' && mergedIssues.length > 0;
  const actor = { uid: user.id, name: user.name || user.email || 'Admin' };

  const copyText = async (text: string, key: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      showToast(`${label} কপি হয়েছে`, 'success');
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      showToast('কপি করা যায়নি', 'error');
    }
  };

  const handleSetPaymentStatus = async (next: WebOrderPaymentVerificationStatus) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyAction(`pay_${next}`);
    setActionError(null);
    try {
      const updated = await setPaymentStatus({
        webOrderId: order.id,
        paymentStatus: next,
        actor,
      });
      onOrderUpdated(updated);
      showToast(`পেমেন্ট অবস্থা: ${WEB_PAYMENT_STATUS_LABELS_BN[next]}`, 'success');
    } catch (err: any) {
      setActionError(err?.message || 'পেমেন্ট অবস্থা হালনাগাদ করা যায়নি।');
    } finally {
      busyRef.current = false;
      setBusyAction(null);
    }
  };

  const executeConfirm = async (allowUnverifiedMfs: boolean) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyAction('confirm');
    setActionError(null);
    setStockIssues([]);
    try {
      const res = await confirmWebOrder({
        webOrderId: order.id,
        actor,
        allowUnverifiedMfs,
      });
      setConfirmPrompt(null);
      onOrderUpdated(res.webOrder);
      if (res.status === 'already_confirmed') {
        showToast('এই অর্ডারটি আগেই নিশ্চিত হয়েছে।', 'info');
      } else {
        showToast(`অর্ডার নিশ্চিত হয়েছে · ইনভয়েস: ${res.invoiceNumber || res.orderId}`, 'success');
      }
    } catch (err: any) {
      if (err instanceof WebOrderUnverifiedPaymentError) {
        setConfirmPrompt('unverified_mfs');
      } else if (err instanceof WebOrderStockValidationError) {
        setStockIssues(err.issues);
        setConfirmPrompt(null);
        setActionError(`স্টক ঘাটতির কারণে নিশ্চিত করা যায়নি: ${err.message}`);
      } else {
        setConfirmPrompt(null);
        setActionError(err?.message || 'অর্ডার নিশ্চিত করতে সমস্যা হয়েছে।');
      }
    } finally {
      busyRef.current = false;
      setBusyAction(null);
    }
  };

  const openConfirmFlow = () => {
    if (hasStockShortage) {
      setActionError(mergedIssues.map((i) => i.reason).join(' | '));
      return;
    }
    if (!isCod && payStatus !== 'verified') {
      setConfirmPrompt('unverified_mfs');
    } else {
      setConfirmPrompt('normal');
    }
  };

  const handleTransitionStatus = async (nextStatus: WebOrderStatus, noteOverride?: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyAction(`status_${nextStatus}`);
    setActionError(null);
    try {
      const updated = await updateWebOrderStatus({
        webOrderId: order.id,
        nextStatus,
        adminNote: noteOverride !== undefined ? noteOverride : adminNote.trim(),
        actor,
      });
      setCancelRejectMode(null);
      setCancelReason('');
      onOrderUpdated(updated);
      showToast(`অর্ডার এখন "${WEB_ORDER_STATUS_LABELS_BN[nextStatus]}" অবস্থায় আছে।`, 'success');
    } catch (err: any) {
      setActionError(err?.message || 'অর্ডারের অবস্থা পরিবর্তন করা যায়নি।');
    } finally {
      busyRef.current = false;
      setBusyAction(null);
    }
  };

  const createdMs = parseWebOrderTimestamp(order.createdAt);
  const fullAddress = formatWebOrderAddress(order);

  return (
    <SafeModalPortal
      isOpen={Boolean(order)}
      onClose={() => {
        if (!busyRef.current) onClose();
      }}
      disableClose={Boolean(busyAction)}
      fallbackTitle="অর্ডার বিস্তারিত দেখানো যায়নি"
    >
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-4"
        role="dialog"
        aria-modal="true"
        aria-label={`ওয়েব অর্ডার ${order.orderNo}`}
      >
        {/* Backdrop */}
        <div
          className="fixed inset-0 bg-[var(--color-overlay)] backdrop-blur-xs"
          onClick={() => {
            if (!busyRef.current) onClose();
          }}
        />

        {/* Centered Modal (Desktop) / Full-Screen Sheet (Mobile) */}
        <div className="relative z-10 w-full h-full sm:h-auto sm:max-h-[90vh] sm:max-w-3xl rounded-none sm:rounded-2xl border-0 sm:border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] shadow-2xl flex flex-col overflow-hidden">
          {/* Header */}
          <div className="px-4 sm:px-6 py-3.5 border-b border-[var(--color-border-subtle)] flex items-start justify-between gap-3 shrink-0 bg-[var(--color-surface-card)]">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[16px] sm:text-[18px] font-bold font-mono tabular-nums text-[var(--color-text-primary)] truncate">
                  {order.orderNo}
                </h2>
                <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold border ${STATUS_BADGE_CLASSES[order.status]}`}>
                  {WEB_ORDER_STATUS_LABELS_BN[order.status]}
                </span>
              </div>
              <p className="mt-0.5 text-[11.5px] text-[var(--color-text-muted)] font-mono tabular-nums">
                {formatDhakaDateTimeCompact(createdMs)} ({formatRelativeTimeBn(createdMs)}) · {order.subBrand}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (!busyRef.current) onClose();
              }}
              disabled={Boolean(busyAction)}
              aria-label="বন্ধ করুন"
              className="sm-btn-press w-9 h-9 rounded-full flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] cursor-pointer shrink-0 disabled:opacity-40"
            >
              <X size={18} />
            </button>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
            {actionError && (
              <div
                role="alert"
                className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] px-3.5 py-2.5 text-xs flex items-start gap-2"
              >
                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                <span>{actionError}</span>
              </div>
            )}

            {/* Customer Card */}
            <section className="rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)]/40 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-[var(--color-text-muted)]">গ্রাহকের তথ্য</div>
                  <div className="text-sm font-bold text-[var(--color-text-primary)]">{order.customer.name}</div>
                  <div className="text-xs font-mono tabular-nums text-[var(--color-text-secondary)]">
                    {order.customer.phone}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <a
                    href={`tel:${order.customer.phone}`}
                    className="sm-btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)]"
                  >
                    <Phone size={13} />
                    কল
                  </a>
                  <a
                    href={getWhatsappHref(order.customer.phone, order.orderNo)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="sm-btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--color-success-bg)] text-[var(--color-success-text)] border border-[var(--color-success-border)] hover:opacity-90"
                  >
                    <MessageCircle size={13} />
                    WhatsApp
                  </a>
                </div>
              </div>
              <div className="flex items-start justify-between gap-2 text-xs text-[var(--color-text-secondary)] pt-2 border-t border-[var(--color-border-subtle)]">
                <span className="leading-relaxed">{fullAddress || 'ঠিকানা দেওয়া হয়নি'}</span>
                {fullAddress && (
                  <button
                    type="button"
                    onClick={() => copyText(fullAddress, 'address', 'ঠিকানা')}
                    className="sm-btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shrink-0 cursor-pointer"
                  >
                    {copiedKey === 'address' ? <Check size={12} /> : <Copy size={12} />}
                    {copiedKey === 'address' ? 'কপি হয়েছে' : 'কপি'}
                  </button>
                )}
              </div>
              {order.customer.note && (
                <p className="text-xs text-[var(--color-text-muted)]">
                  ক্রেতার নোট: <span className="text-[var(--color-text-primary)]">{order.customer.note}</span>
                </p>
              )}
            </section>

            {/* Payment Card */}
            <section className="rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)]/40 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-semibold text-[var(--color-text-muted)]">পেমেন্ট:</span>
                  <span className="text-xs font-bold text-[var(--color-text-primary)]">{payLabel}</span>
                  {!isCod && (
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10.5px] font-semibold border ${
                        payStatus === 'verified'
                          ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]'
                          : payStatus === 'rejected'
                            ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]'
                            : 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]'
                      }`}
                    >
                      {WEB_PAYMENT_STATUS_LABELS_BN[payStatus]}
                    </span>
                  )}
                </div>
                <span className="text-sm font-bold font-mono tabular-nums text-[var(--color-gold-accent)]">
                  মোট: {formatBdtBn(order.total)}
                </span>
              </div>

              {isCod ? (
                <p className="text-xs text-[var(--color-text-muted)]">
                  ক্যাশ অন ডেলিভারি (COD) — এই অর্ডারে আলাদা পেমেন্ট যাচাই প্রযোজ্য নয়।
                </p>
              ) : (
                <div className="space-y-2 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <span className="text-[var(--color-text-muted)] block text-[11px]">প্রেরকের নম্বর</span>
                      <span className="font-mono tabular-nums font-semibold text-[var(--color-text-primary)]">
                        {order.payment.senderNumber || '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[var(--color-text-muted)] block text-[11px]">TrxID</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-semibold text-[var(--color-text-primary)] truncate">
                          {order.payment.trxId || '—'}
                        </span>
                        {order.payment.trxId && (
                          <button
                            type="button"
                            onClick={() => copyText(order.payment.trxId!, 'trx', 'TrxID')}
                            aria-label="TrxID কপি করুন"
                            className="p-1 rounded hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-muted)] cursor-pointer"
                          >
                            {copiedKey === 'trx' ? <Check size={12} /> : <Copy size={12} />}
                          </button>
                        )}
                      </div>
                    </div>
                    <div>
                      <span className="text-[var(--color-text-muted)] block text-[11px]">দাবিকৃত পরিমাণ</span>
                      <span
                        className={`font-mono tabular-nums font-bold ${
                          amountMismatch ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-success-text)]'
                        }`}
                      >
                        {formatBdtBn(order.payment.amountClaimed)}
                      </span>
                    </div>
                  </div>

                  {amountMismatch && (
                    <div className="rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] px-3 py-2 flex items-center gap-2 font-medium">
                      <AlertTriangle size={14} className="shrink-0" />
                      <span>
                        সতর্কতা: দাবিকৃত পরিমাণ ({formatBdtBn(order.payment.amountClaimed)}) অর্ডারের মোট ({formatBdtBn(order.total)})-এর সাথে মিলছে না!
                      </span>
                    </div>
                  )}

                  {hasDuplicateTrx && (
                    <div className="rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] px-3 py-2 flex items-center gap-2 font-medium">
                      <ShieldAlert size={14} className="shrink-0" />
                      <span>
                        ডুপ্লিকেট TrxID! এই TrxID অন্য অর্ডারেও পাওয়া গেছে: {dupOrderNos.join(', ')}
                      </span>
                    </div>
                  )}

                  {/* Payment verification buttons (only while order is 'new') */}
                  {order.status === 'new' ? (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={Boolean(busyAction) || payStatus === 'verified'}
                        onClick={() => handleSetPaymentStatus('verified')}
                        className="sm-btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[var(--color-success-border)] bg-[var(--color-success-bg)] text-[var(--color-success-text)] disabled:opacity-45 cursor-pointer"
                      >
                        <ShieldCheck size={13} />
                        {busyAction === 'pay_verified' ? 'আপডেট হচ্ছে...' : 'পেমেন্ট যাচাই হয়েছে'}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyAction) || payStatus === 'rejected'}
                        onClick={() => handleSetPaymentStatus('rejected')}
                        className="sm-btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] disabled:opacity-45 cursor-pointer"
                      >
                        <XCircle size={13} />
                        {busyAction === 'pay_rejected' ? 'আপডেট হচ্ছে...' : 'পেমেন্ট ভুয়া/অমিল'}
                      </button>
                    </div>
                  ) : (
                    <p className="text-[11px] text-[var(--color-text-muted)] pt-1">
                      অর্ডার নিশ্চিত/বন্ধ হওয়ার পর মূল অর্ডার বা Due Payments থেকে পেমেন্ট সমন্বয় করুন।
                    </p>
                  )}
                </div>
              )}
            </section>

            {/* Items List */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold text-[var(--color-text-primary)]">
                  আইটেম তালিকা ({order.items.length})
                </h3>
                {loadingProducts && (
                  <span className="text-[11px] text-[var(--color-text-muted)]">স্টক যাচাই হচ্ছে...</span>
                )}
              </div>

              <div className="divide-y divide-[var(--color-border-subtle)] rounded-xl border border-[var(--color-border-primary)] overflow-hidden">
                {order.items.map((item, idx) => {
                  const prod = productsMap[item.productId] || null;
                  const variant = prod ? resolveWebOrderTargetVariant(prod, item.variantId)?.variant : undefined;
                  const liveStock = variant
                    ? Math.max(0, (Number(variant.stock) || 0) - (Number(variant.reservedQty) || 0))
                    : null;
                  const livePrice = prod && variant ? resolveVariantSellingPrice(prod, variant) : null;
                  const priceChanged =
                    livePrice !== null && Math.abs(livePrice - item.unitPrice) > 0.01;
                  const itemIssue = mergedIssues.find((iss) => iss.index === idx);

                  return (
                    <div key={`${item.productId}-${item.variantId}-${idx}`} className="p-3 space-y-1.5">
                      <div className="flex items-start gap-3">
                        <ProductImage
                          product={prod}
                          alt={item.name}
                          wrapperClassName="relative w-11 h-11 rounded-lg overflow-hidden shrink-0 border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)]"
                          imgClassName="w-full h-full object-cover"
                        />
                        <div className="flex-1 min-w-0">
                          <p className="text-xs sm:text-sm font-semibold text-[var(--color-text-primary)] truncate">
                            {item.name}
                          </p>
                          <p className="text-[11px] text-[var(--color-text-muted)]">
                            {item.variantName || 'Standard'}
                            {!loadingProducts && liveStock !== null && (
                              <>
                                <span className="mx-1.5">·</span>
                                <span
                                  className={`font-mono tabular-nums font-medium ${
                                    liveStock >= item.qty
                                      ? 'text-[var(--color-success-text)]'
                                      : 'text-[var(--color-danger-text)]'
                                  }`}
                                >
                                  উপলব্ধ স্টক: {liveStock}
                                </span>
                              </>
                            )}
                          </p>
                        </div>
                        <div className="text-right font-mono tabular-nums text-xs shrink-0">
                          <div className="text-[var(--color-text-secondary)]">
                            {item.qty} × {formatBdtBn(item.unitPrice)}
                          </div>
                          <div className="font-bold text-[var(--color-text-primary)]">
                            {formatBdtBn(item.qty * item.unitPrice)}
                          </div>
                        </div>
                      </div>

                      {priceChanged && (
                        <p className="text-[11px] font-medium text-[var(--color-warning-text)] flex items-center gap-1.5">
                          <AlertTriangle size={12} className="shrink-0" />
                          <span>
                            দাম পরিবর্তিত: অর্ডারের দাম {formatBdtBn(item.unitPrice)}, বর্তমান দাম {formatBdtBn(livePrice!)}
                          </span>
                        </p>
                      )}
                      {itemIssue && (
                        <p className="text-[11px] font-medium text-[var(--color-danger-text)] flex items-center gap-1.5">
                          <AlertTriangle size={12} className="shrink-0" />
                          <span>{itemIssue.reason}</span>
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Totals Breakdown */}
              <div className="rounded-xl bg-[var(--color-surface-muted)]/40 border border-[var(--color-border-subtle)] px-3.5 py-2.5 text-xs font-mono tabular-nums space-y-1">
                <div className="flex justify-between text-[var(--color-text-muted)]">
                  <span>সাবটোটাল</span>
                  <span>{formatBdtBn(order.subtotal)}</span>
                </div>
                <div className="flex justify-between text-[var(--color-text-muted)]">
                  <span>ডেলিভারি চার্জ</span>
                  <span>{formatBdtBn(order.deliveryCharge)}</span>
                </div>
                {order.discount > 0 && (
                  <div className="flex justify-between text-[var(--color-text-muted)]">
                    <span>ডিসকাউন্ট</span>
                    <span>−{formatBdtBn(order.discount)}</span>
                  </div>
                )}
                <div className="flex justify-between pt-1.5 border-t border-[var(--color-border-subtle)] font-bold text-sm text-[var(--color-gold-accent)]">
                  <span>মোট</span>
                  <span>{formatBdtBn(order.total)}</span>
                </div>
              </div>
            </section>

            {/* Admin Note + Status Timeline */}
            <section className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="block space-y-1">
                <span className="font-semibold text-[var(--color-text-primary)]">Admin নোট</span>
                <textarea
                  rows={2}
                  value={adminNote}
                  onChange={(e) => setAdminNote(e.target.value)}
                  placeholder="অভ্যন্তরীণ নোট বা মন্তব্য..."
                  className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-xs text-[var(--color-input-text)] focus:outline-hidden focus:ring-2 focus:ring-gold-500/40"
                />
              </label>
              <div className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)]/30 p-3 space-y-1.5">
                <div className="font-semibold text-[var(--color-text-primary)]">স্ট্যাটাস টাইমলাইন</div>
                <div className="text-[11px] text-[var(--color-text-muted)] font-mono tabular-nums space-y-1">
                  <div>তৈরি: {formatDhakaDateTimeCompact(createdMs)}</div>
                  {order.confirmedAt ? (
                    <div>নিশ্চিত: {formatDhakaDateTimeCompact(order.confirmedAt)}</div>
                  ) : null}
                  {order.updatedAt ? (
                    <div>সর্বশেষ আপডেট: {formatDhakaDateTimeCompact(order.updatedAt)}</div>
                  ) : null}
                  <div>বর্তমান অবস্থা: {WEB_ORDER_STATUS_LABELS_BN[order.status]}</div>
                </div>
              </div>
            </section>

            {/* Inline Cancel / Reject Reason Form */}
            {cancelRejectMode && (
              <div className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)]/60 p-3.5 space-y-2.5">
                <p className="text-xs font-bold text-[var(--color-danger-text)]">
                  {cancelRejectMode === 'rejected'
                    ? 'প্রত্যাখ্যান করার কারণ (বাধ্যতামূলক)'
                    : order.status === 'confirmed'
                      ? 'বাতিল করার কারণ (স্টক ফেরত যাবে ও সংশ্লিষ্ট অর্ডার বাতিল হবে)'
                      : 'বাতিল করার কারণ (বাধ্যতামূলক)'}
                </p>
                <textarea
                  rows={2}
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="যেমন: গ্রাহক অর্ডার বাতিল করেছেন / স্টক শেষ / ভুয়া পেমেন্ট"
                  className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-xs text-[var(--color-input-text)]"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={Boolean(busyAction) || !cancelReason.trim()}
                    onClick={() => handleTransitionStatus(cancelRejectMode, cancelReason.trim())}
                    className="sm-btn-press px-4 py-2 rounded-xl text-xs font-semibold border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] disabled:opacity-45 cursor-pointer"
                  >
                    {busyAction ? 'প্রক্রিয়া চলছে...' : cancelRejectMode === 'rejected' ? 'প্রত্যাখ্যান নিশ্চিত' : 'বাতিল নিশ্চিত'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => {
                      setCancelRejectMode(null);
                      setCancelReason('');
                    }}
                    className="px-3 py-2 rounded-xl text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                  >
                    ফিরে যান
                  </button>
                </div>
              </div>
            )}

            {/* Inline Confirmation Prompt */}
            {confirmPrompt && (
              <div
                className={`rounded-xl border p-3.5 space-y-2.5 ${
                  confirmPrompt === 'unverified_mfs'
                    ? 'border-[var(--color-warning-border)] bg-[var(--color-warning-bg)]/80'
                    : 'border-[var(--color-success-border)] bg-[var(--color-success-bg)]/80'
                }`}
              >
                <p
                  className={`text-xs font-bold ${
                    confirmPrompt === 'unverified_mfs'
                      ? 'text-[var(--color-warning-text)]'
                      : 'text-[var(--color-success-text)]'
                  }`}
                >
                  {confirmPrompt === 'unverified_mfs'
                    ? 'সতর্কতা: এই MFS অর্ডারের পেমেন্ট এখনও যাচাই হয়নি! তবুও নিশ্চিত করতে চান?'
                    : 'অর্ডারটি নিশ্চিত করলে মূল অর্ডার তৈরি হবে এবং স্টক সরাসরি কমে যাবে।'}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={Boolean(busyAction)}
                    onClick={() => executeConfirm(confirmPrompt === 'unverified_mfs')}
                  >
                    {busyAction === 'confirm'
                      ? 'নিশ্চিত হচ্ছে...'
                      : confirmPrompt === 'unverified_mfs'
                        ? 'তবুও নিশ্চিত করুন'
                        : 'হ্যাঁ, নিশ্চিত করুন'}
                  </Button>
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => setConfirmPrompt(null)}
                    className="px-3 py-2 rounded-xl text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                  >
                    বাতিল
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Sticky Footer Actions */}
          <div className="px-4 sm:px-6 py-3 border-t border-[var(--color-border-subtle)] bg-[var(--color-surface-card)] flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              {order.status === 'new' && (
                <>
                  <button
                    type="button"
                    disabled={Boolean(busyAction) || loadingProducts || hasStockShortage}
                    onClick={openConfirmFlow}
                    className="sm-btn-press inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#d4af37] text-slate-950 hover:opacity-90 disabled:opacity-45 cursor-pointer"
                  >
                    <CheckCircle2 size={14} />
                    অর্ডার নিশ্চিত করুন
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => {
                      setConfirmPrompt(null);
                      setCancelRejectMode('rejected');
                    }}
                    className="sm-btn-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] disabled:opacity-45 cursor-pointer"
                  >
                    <XCircle size={14} />
                    প্রত্যাখ্যান
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => {
                      setConfirmPrompt(null);
                      setCancelRejectMode('cancelled');
                    }}
                    className="sm-btn-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border border-[var(--color-border-primary)] bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] disabled:opacity-45 cursor-pointer"
                  >
                    বাতিল
                  </button>
                </>
              )}

              {order.status === 'confirmed' && (
                <>
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => handleTransitionStatus('processing')}
                    className="sm-btn-press inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#d4af37] text-slate-950 hover:opacity-90 disabled:opacity-45 cursor-pointer"
                  >
                    <Package size={14} />
                    {busyAction === 'status_processing' ? 'আপডেট হচ্ছে...' : 'প্রক্রিয়াধীন'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => setCancelRejectMode('cancelled')}
                    className="sm-btn-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] disabled:opacity-45 cursor-pointer"
                  >
                    <XCircle size={14} />
                    বাতিল (স্টক ফেরত)
                  </button>
                </>
              )}

              {order.status === 'processing' && (
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() => handleTransitionStatus('shipped')}
                  className="sm-btn-press inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#d4af37] text-slate-950 hover:opacity-90 disabled:opacity-45 cursor-pointer"
                >
                  <Truck size={14} />
                  {busyAction === 'status_shipped' ? 'আপডেট হচ্ছে...' : 'শিপড'}
                </button>
              )}

              {order.status === 'shipped' && (
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() => handleTransitionStatus('delivered')}
                  className="sm-btn-press inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--color-success-bg)] text-[var(--color-success-text)] border border-[var(--color-success-border)] hover:opacity-90 disabled:opacity-45 cursor-pointer"
                >
                  <CheckCircle2 size={14} />
                  {busyAction === 'status_delivered' ? 'আপডেট হচ্ছে...' : 'ডেলিভারড'}
                </button>
              )}
            </div>

            {order.linkedOrderId && onNavigateToOrder && (
              <button
                type="button"
                onClick={() => {
                  const id = order.linkedOrderId!;
                  onClose();
                  onNavigateToOrder(id);
                }}
                className="sm-btn-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border border-[var(--color-border-primary)] bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] hover:border-gold-500/50 cursor-pointer"
              >
                <ExternalLink size={13} />
                সংশ্লিষ্ট অর্ডার দেখুন
              </button>
            )}
          </div>
        </div>
      </div>
    </SafeModalPortal>
  );
};

export default WebsiteOrderDetailModal;
