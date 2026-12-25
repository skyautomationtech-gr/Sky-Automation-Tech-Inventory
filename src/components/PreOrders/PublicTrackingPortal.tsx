import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Box,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardCheck,
  Copy,
  ExternalLink,
  FileCheck2,
  Globe,
  Headphones,
  Mail,
  MapPin,
  MessageCircle,
  Moon,
  Package,
  PackageCheck,
  Phone,
  Plane,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShoppingBag,
  Sun,
  Truck,
  User,
  Wallet,
  Warehouse,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { PreOrderStatus, PublicTrackingItem, PublicTrackingRecord } from '../../types';
import { PRE_ORDER_FORWARD_FLOW, formatBDT, normalizeBdPhone } from '../../preOrders/constants';
import { sanitizePublicHref, sanitizePublicImageUrl } from '../../preOrders/tracking';
import { sanitizeHexColor } from '../../utils/subBrands';
import { getDhakaParts } from '../../utils/dhakaDate';
import { APP_LOGO_URL } from '../../utils/brandLogos';
import { imgUrl } from '../../utils/imgUrl';
import { PublicTrackingFetchResult, getPublicTrackingByToken } from '../../firebase/publicTrackingClient';

export interface PublicTrackingPortalProps {
  token: string;
}

type Lang = 'en' | 'bn';

interface LightboxPhoto {
  url: string;
  title: string;
  subtitle?: string;
}

const STAGE_LABELS_BN: Record<PreOrderStatus, string> = {
  'Advance Received': 'অগ্রিম গ্রহণ হয়েছে',
  'Order Confirmed': 'অর্ডার কনফার্ম',
  'Ordered from China': 'চায়নায় অর্ডার সম্পন্ন',
  'China Warehouse': 'চায়না ওয়্যারহাউস',
  'International Shipment': 'আন্তর্জাতিক শিপমেন্ট',
  'Customs Clearance': 'কাস্টমস ক্লিয়ারেন্স',
  'Arrived in Bangladesh': 'বাংলাদেশে পৌঁছেছে',
  'Received in Stock': 'স্টকে রিসিভ হয়েছে',
  'Ready for Delivery': 'ডেলিভারির জন্য প্রস্তুত',
  'Out for Delivery': 'ডেলিভারিম্যান রওনা হয়েছে',
  Delivered: 'ডেলিভারি সম্পন্ন',
  Cancelled: 'বাতিল হয়েছে',
  Refunded: 'রিফান্ড সম্পন্ন',
};

const PAYMENT_TYPE_LABELS: Record<
  'advance' | 'installment' | 'additional' | 'refund',
  { en: string; bn: string }
> = {
  advance: { en: 'Advance', bn: 'অগ্রিম' },
  installment: { en: 'Installment', bn: 'কিস্তি' },
  additional: { en: 'Additional Payment', bn: 'অতিরিক্ত পেমেন্ট' },
  refund: { en: 'Refund', bn: 'রিফান্ড' },
};

const COPY = {
  en: {
    trackYourOrder: 'Track your order',
    orderId: 'Order ID',
    hello: 'Hello',
    customerFallback: 'Valued Customer',
    deliveryDetailsTitle: 'Delivery Details',
    recipientLabel: 'Customer Name',
    phoneLabel: 'Phone',
    addressLabel: 'Delivery Address',
    qty: 'Qty',
    orderedItemsTitle: 'Ordered Items',
    itemsCount: (n: number, q: number) => `${n} item${n === 1 ? '' : 's'} · ${q} pcs`,
    progressTitle: 'Order Progress',
    stepOf: (step: number, total: number) => `Step ${step} of ${total}`,
    expectedArrivalPrefix: 'Expected arrival:',
    arrivalPendingText: 'will be updated soon',
    deliveredText: 'Delivered',
    arrivingToday: 'Arriving today',
    daysLeft: (d: number) => `${d} day${d === 1 ? '' : 's'} left`,
    arrivedOrUpdating: 'In final transit — updating soon',
    courierTitle: 'Courier & Dispatch Tracking',
    courierLabel: 'Courier',
    trackingNoLabel: 'Tracking No.',
    trackCourier: 'Track on Carrier',
    copied: 'Copied',
    copy: 'Copy',
    timelineTitle: 'Live Updates Timeline',
    noUpdatesYet: 'Your order is confirmed. Tracking updates will appear here as your parcel progresses.',
    showAllUpdates: (n: number) => `Show all ${n} updates`,
    showFewer: 'Show fewer updates',
    orderSummaryTitle: 'Payment Summary',
    orderTotal: 'Order Total',
    verifiedPaid: 'Paid',
    remainingDue: 'Due',
    percentPaid: (pct: number) => `${pct}% paid`,
    refundedLabel: 'Refunded',
    paymentHistoryTitle: 'Verified Payment History',
    noPaymentsYet: 'No verified payments recorded yet.',
    pendingNote:
      'Only verified payments are shown above. Pending transfers appear automatically once confirmed.',
    noteTitle: 'Order Note',
    warrantyTitle: 'Warranty & Policy',
    supportTitle: 'Need Help With This Order?',
    supportSubtitle: 'Our team is ready to assist you directly.',
    whatsappBtn: 'WhatsApp',
    callBtn: 'Call',
    emailBtn: 'Email Support',
    lastUpdated: 'Last updated',
    refresh: 'Refresh',
    refreshing: 'Refreshing...',
    notFoundTitle: 'Tracking Link Unavailable',
    notFoundDesc:
      'This order tracking link is invalid, has been deactivated, or has expired. Please check your link or contact the store for an updated tracking link.',
    networkTitle: 'Unable to Load Tracking Status',
    retry: 'Retry',
    cancelledBannerTitle: 'This Order Was Cancelled',
    refundedBannerTitle: 'Order Cancelled & Refunded',
    poweredBy: 'Powered by Sky Automation Tech',
    tapToZoom: 'Tap photo to zoom',
    zoomReset: 'Reset',
    closeViewer: 'Close image viewer',
  },
  bn: {
    trackYourOrder: 'অর্ডার ট্র্যাকিং',
    orderId: 'অর্ডার আইডি',
    hello: 'হ্যালো',
    customerFallback: 'সম্মানিত গ্রাহক',
    deliveryDetailsTitle: 'ডেলিভারি তথ্য',
    recipientLabel: 'গ্রাহকের নাম',
    phoneLabel: 'মোবাইল',
    addressLabel: 'ডেলিভারি ঠিকানা',
    qty: 'পরিমাণ',
    orderedItemsTitle: 'অর্ডারকৃত পণ্যসমূহ',
    itemsCount: (n: number, q: number) => `${n}টি পণ্য · মোট ${q} পিস`,
    progressTitle: 'অর্ডারের অগ্রগতি',
    stepOf: (step: number, total: number) => `ধাপ ${step} / ${total}`,
    expectedArrivalPrefix: 'সম্ভাব্য পৌঁছানো:',
    arrivalPendingText: 'শীঘ্রই আপডেট করা হবে',
    deliveredText: 'ডেলিভারি সম্পন্ন',
    arrivingToday: 'আজ পৌঁছানোর সম্ভাবনা',
    daysLeft: (d: number) => `আর ${d} দিন বাকি`,
    arrivedOrUpdating: 'চূড়ান্ত পর্যায়ে রয়েছে — আপডেট আসছে',
    courierTitle: 'কুরিয়ার ট্র্যাকিং',
    courierLabel: 'কুরিয়ার',
    trackingNoLabel: 'ট্র্যাকিং নম্বর',
    trackCourier: 'কুরিয়ারে দেখুন',
    copied: 'কপি হয়েছে',
    copy: 'কপি',
    timelineTitle: 'লাইভ আপডেট টাইমলাইন',
    noUpdatesYet: 'আপনার অর্ডারটি নিশ্চিত হয়েছে। প্রতিটি ধাপের আপডেট এখানে দেখা যাবে।',
    showAllUpdates: (n: number) => `সবগুলো (${n}টি) আপডেট দেখুন`,
    showFewer: 'কম দেখুন',
    orderSummaryTitle: 'পেমেন্ট হিসাব',
    orderTotal: 'মোট মূল্য',
    verifiedPaid: 'পরিশোধিত',
    remainingDue: 'বাকি বকেয়া',
    percentPaid: (pct: number) => `${pct}% পরিশোধিত`,
    refundedLabel: 'রিফান্ড',
    paymentHistoryTitle: 'যাচাইকৃত পেমেন্ট তালিকা',
    noPaymentsYet: 'এখনো কোনো যাচাইকৃত পেমেন্ট যুক্ত হয়নি।',
    pendingNote:
      'শুধুমাত্র যাচাইকৃত পেমেন্টগুলো এখানে দেখানো হয়। যাচাই সম্পন্ন হলে নতুন পেমেন্ট যুক্ত হবে।',
    noteTitle: 'অর্ডার নোট',
    warrantyTitle: 'ওয়ারেন্টি ও নীতিমালা',
    supportTitle: 'অর্ডার সংক্রান্ত সহায়তা প্রয়োজন?',
    supportSubtitle: 'সরাসরি আমাদের সাপোর্ট টিমের সাথে যোগাযোগ করুন।',
    whatsappBtn: 'হোয়াটসঅ্যাপ',
    callBtn: 'কল করুন',
    emailBtn: 'ইমেইল সাপোর্ট',
    lastUpdated: 'সর্বশেষ আপডেট',
    refresh: 'রিফ্রেশ',
    refreshing: 'আপডেট হচ্ছে...',
    notFoundTitle: 'ট্র্যাকিং লিংকটি কার্যকর নয়',
    notFoundDesc:
      'এই ট্র্যাকিং লিংকটি সঠিক নয়, নিষ্ক্রিয় করা হয়েছে অথবা মেয়াদ শেষ হয়েছে। অনুগ্রহ করে সঠিক লিংক যাচাই করুন অথবা স্টোরের সাথে যোগাযোগ করুন।',
    networkTitle: 'তথ্য লোড করা যাচ্ছে না',
    retry: 'আবার চেষ্টা করুন',
    cancelledBannerTitle: 'এই অর্ডারটি বাতিল করা হয়েছে',
    refundedBannerTitle: 'অর্ডার বাতিল ও টাকা ফেরত সম্পন্ন',
    poweredBy: 'Powered by Sky Automation Tech',
    tapToZoom: 'বড় করে দেখতে ছবিতে ট্যাপ করুন',
    zoomReset: 'রিসেট',
    closeViewer: 'ছবি বন্ধ করুন',
  },
} as const;

const CONFETTI_PARTICLES = [
  { left: '8%', delay: '0ms', tx: '-24px', rot: '220deg', color: '#10B981' },
  { left: '16%', delay: '80ms', tx: '18px', rot: '-180deg', color: '#F59E0B' },
  { left: '24%', delay: '40ms', tx: '-14px', rot: '290deg', color: '#0EA5E9' },
  { left: '34%', delay: '120ms', tx: '22px', rot: '-250deg', color: '#10B981' },
  { left: '44%', delay: '30ms', tx: '-20px', rot: '200deg', color: '#EC4899' },
  { left: '55%', delay: '90ms', tx: '26px', rot: '-210deg', color: '#F59E0B' },
  { left: '64%', delay: '20ms', tx: '-18px', rot: '260deg', color: '#8B5CF6' },
  { left: '74%', delay: '110ms', tx: '14px', rot: '-280deg', color: '#10B981' },
  { left: '83%', delay: '50ms', tx: '-22px', rot: '240deg', color: '#0EA5E9' },
  { left: '91%', delay: '100ms', tx: '18px', rot: '-230deg', color: '#F59E0B' },
];

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = sanitizeHexColor(hex, '#0F766E').replace('#', '');
  const num = parseInt(clean, 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

function rgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getStageIcon(stage: PreOrderStatus) {
  switch (stage) {
    case 'Advance Received':
      return Wallet;
    case 'Order Confirmed':
      return ClipboardCheck;
    case 'Ordered from China':
      return ShoppingBag;
    case 'China Warehouse':
      return Warehouse;
    case 'International Shipment':
      return Plane;
    case 'Customs Clearance':
      return FileCheck2;
    case 'Arrived in Bangladesh':
      return MapPin;
    case 'Received in Stock':
      return PackageCheck;
    case 'Ready for Delivery':
      return Box;
    case 'Out for Delivery':
      return Truck;
    case 'Delivered':
      return CheckCircle2;
    case 'Refunded':
      return RotateCcw;
    case 'Cancelled':
      return XCircle;
    default:
      return Package;
  }
}

function upsertMetaTag(name: string, content: string): () => void {
  const selector = `meta[name="${name}"]`;
  const existing = document.head.querySelector(selector) as HTMLMetaElement | null;
  if (existing) {
    const prev = existing.getAttribute('content') || '';
    existing.setAttribute('content', content);
    return () => {
      existing.setAttribute('content', prev);
    };
  }
  const el = document.createElement('meta');
  el.setAttribute('name', name);
  el.setAttribute('content', content);
  document.head.appendChild(el);
  return () => {
    el.remove();
  };
}

function formatDateOnly(isoOrMs: string | number): string {
  if (!isoOrMs) return '—';
  if (typeof isoOrMs === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(isoOrMs)) {
    const [y, m, d] = isoOrMs.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }
  const dt = new Date(isoOrMs);
  if (Number.isNaN(dt.getTime())) return String(isoOrMs);
  return dt.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatDateTimeShort(ts: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatExpectedArrivalLine(
  estimatedDate: string | undefined,
  status: PreOrderStatus,
  lang: Lang
): string {
  const c = COPY[lang];
  if (status === 'Delivered') {
    return estimatedDate
      ? `${c.deliveredText} · ${formatDateOnly(estimatedDate)}`
      : c.deliveredText;
  }
  if (!estimatedDate || !/^\d{4}-\d{2}-\d{2}$/.test(estimatedDate)) {
    return `${c.expectedArrivalPrefix} ${c.arrivalPendingText}`;
  }

  const [y, m, d] = estimatedDate.split('-').map(Number);
  const etaUtc = Date.UTC(y, m - 1, d);
  const nowParts = getDhakaParts();
  const todayUtc = Date.UTC(nowParts.year, nowParts.monthIndex, nowParts.day);
  const diffDays = Math.round((etaUtc - todayUtc) / (1000 * 60 * 60 * 24));
  const formatted = formatDateOnly(estimatedDate);

  if (diffDays === 0) {
    return `${c.expectedArrivalPrefix} ${formatted} · ${c.arrivingToday}`;
  }
  if (diffDays > 0) {
    return `${c.expectedArrivalPrefix} ${formatted} · ${c.daysLeft(diffDays)}`;
  }
  return `${c.expectedArrivalPrefix} ${formatted} · ${c.arrivedOrUpdating}`;
}

function getInitialChar(name?: string): string {
  const clean = String(name || '').trim();
  if (!clean) return 'P';
  return clean.charAt(0).toUpperCase();
}

function resolveItemRawImage(item: PublicTrackingItem, fallbackOrderImg?: string): string {
  const legacyItem = item as PublicTrackingItem & { imageUrl?: string; thumbUrl?: string };
  return (
    item.productThumbUrl ||
    item.productImageUrl ||
    legacyItem.thumbUrl ||
    legacyItem.imageUrl ||
    fallbackOrderImg ||
    ''
  );
}

function resolveItemFullImage(item: PublicTrackingItem, fallbackOrderImg?: string): string {
  const legacyItem = item as PublicTrackingItem & { imageUrl?: string; thumbUrl?: string };
  return (
    item.productImageUrl ||
    legacyItem.imageUrl ||
    item.productThumbUrl ||
    legacyItem.thumbUrl ||
    fallbackOrderImg ||
    ''
  );
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  return reduced;
}

function useCountUpNumber(target: number, disabled: boolean, durationMs = 520): number {
  const safeTarget = Number.isFinite(target) ? Math.max(0, target) : 0;
  const [val, setVal] = useState<number>(disabled ? safeTarget : 0);
  const prevTargetRef = useRef<number>(disabled ? safeTarget : 0);

  useEffect(() => {
    if (disabled) {
      setVal(safeTarget);
      prevTargetRef.current = safeTarget;
      return;
    }
    const startVal = prevTargetRef.current;
    const diff = safeTarget - startVal;
    if (Math.abs(diff) < 0.01) {
      setVal(safeTarget);
      return;
    }

    let rafId = 0;
    const startTime = performance.now();

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = startVal + diff * eased;
      setVal(next);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        setVal(safeTarget);
        prevTargetRef.current = safeTarget;
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [safeTarget, disabled, durationMs]);

  return Math.round(val);
}

const InvalidLinkIllustration: React.FC = () => (
  <svg
    viewBox="0 0 120 100"
    className="w-28 h-24 mx-auto"
    fill="none"
    aria-hidden="true"
  >
    <circle cx="60" cy="52" r="38" className="fill-slate-100 dark:fill-slate-800/80" />
    <path
      d="M34 42L60 28L86 42V70L60 84L34 70V42Z"
      className="fill-white dark:fill-slate-900 stroke-slate-300 dark:stroke-slate-600"
      strokeWidth="2.5"
      strokeLinejoin="round"
    />
    <path
      d="M34 42L60 55L86 42M60 55V84"
      className="stroke-slate-300 dark:stroke-slate-600"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="84" cy="30" r="13" className="fill-amber-100 dark:fill-amber-900/50 stroke-amber-400" strokeWidth="2" />
    <path
      d="M84 24V31M84 35.5H84.01"
      className="stroke-amber-600 dark:stroke-amber-300"
      strokeWidth="2.4"
      strokeLinecap="round"
    />
  </svg>
);

export const PublicTrackingPortal: React.FC<PublicTrackingPortalProps> = ({ token }) => {
  const [lang, setLang] = useState<Lang>('en');
  const [isDark, setIsDark] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  const reducedMotion = usePrefersReducedMotion();

  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'not_found' }
    | { status: 'network_error'; message: string }
    | { status: 'ok'; record: PublicTrackingRecord }
  >({ status: 'loading' });

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastFetchedAt, setLastFetchedAt] = useState<number>(Date.now());
  const [showAllTimeline, setShowAllTimeline] = useState(false);
  const [copiedOrderId, setCopiedOrderId] = useState(false);
  const [copiedTrackingNo, setCopiedTrackingNo] = useState(false);
  const [failedImgKeys, setFailedImgKeys] = useState<Record<string, boolean>>({});
  const [lightboxState, setLightboxState] = useState<{
    photos: LightboxPhoto[];
    index: number;
    zoom: number;
  } | null>(null);
  const [showConfetti, setShowConfetti] = useState(false);
  const confettiPlayedForTokenRef = useRef<string>('');

  const c = COPY[lang];

  // Clear window.name, enforce noindex/nofollow & no-referrer meta tags
  useEffect(() => {
    try {
      window.name = '';
    } catch {
      // ignore
    }
    const restoreRobots = upsertMetaTag('robots', 'noindex, nofollow');
    const restoreReferrer = upsertMetaTag('referrer', 'no-referrer');
    return () => {
      restoreRobots();
      restoreReferrer();
    };
  }, []);

  // Safe document title — NEVER include token
  useEffect(() => {
    const prevTitle = document.title;
    if (state.status === 'ok' && state.record.brandName) {
      document.title = `Track your order – ${state.record.brandName}`;
    } else {
      document.title = 'Track your order';
    }
    return () => {
      document.title = prevTitle;
    };
  }, [state]);

  const fetchTracking = useCallback(
    async (silent = false) => {
      if (silent) {
        setIsRefreshing(true);
      } else {
        setState({ status: 'loading' });
      }

      const res: PublicTrackingFetchResult = await getPublicTrackingByToken(token);
      setLastFetchedAt(Date.now());
      setIsRefreshing(false);

      if (res.status === 'ok') {
        setState({ status: 'ok', record: res.record });
      } else if (res.status === 'not_found') {
        setState({ status: 'not_found' });
      } else {
        setState((prev) =>
          silent && prev.status === 'ok'
            ? prev
            : { status: 'network_error', message: res.message }
        );
      }
    },
    [token]
  );

  // Reset image failure cache & confetti gate when token changes
  useEffect(() => {
    setFailedImgKeys({});
    setLightboxState(null);
    confettiPlayedForTokenRef.current = '';
    setShowConfetti(false);
  }, [token]);

  // Initial fetch + visibility-aware 15-minute single-getDoc polling (paused when hidden)
  useEffect(() => {
    const POLL_INTERVAL_MS = 900_000;
    let lastFetchAt = Date.now();
    let interval: number | null = null;

    const startPolling = () => {
      if (interval !== null) return;
      interval = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          lastFetchAt = Date.now();
          fetchTracking(true);
        }
      }, POLL_INTERVAL_MS);
    };

    const stopPolling = () => {
      if (interval !== null) {
        window.clearInterval(interval);
        interval = null;
      }
    };

    fetchTracking(false);
    if (document.visibilityState === 'visible') {
      startPolling();
    }

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        if (Date.now() - lastFetchAt >= POLL_INTERVAL_MS) {
          lastFetchAt = Date.now();
          fetchTracking(true);
        }
        startPolling();
      } else {
        stopPolling();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      stopPolling();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [fetchTracking]);

  const record = state.status === 'ok' ? state.record : null;

  // Trigger Delivered confetti once cleanly (skipped if reduced motion is enabled)
  useEffect(() => {
    if (!record || reducedMotion) return;
    if (record.status === 'Delivered' && confettiPlayedForTokenRef.current !== token) {
      confettiPlayedForTokenRef.current = token;
      setShowConfetti(true);
      const timer = window.setTimeout(() => setShowConfetti(false), 2300);
      return () => window.clearTimeout(timer);
    }
  }, [record, token, reducedMotion]);

  // Keyboard support for Full-Screen Zoomable Image Viewer
  useEffect(() => {
    if (!lightboxState) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxState(null);
      } else if (e.key === 'ArrowRight' && lightboxState.photos.length > 1) {
        setLightboxState((prev) =>
          prev
            ? { ...prev, index: (prev.index + 1) % prev.photos.length, zoom: 1 }
            : null
        );
      } else if (e.key === 'ArrowLeft' && lightboxState.photos.length > 1) {
        setLightboxState((prev) =>
          prev
            ? {
                ...prev,
                index: (prev.index - 1 + prev.photos.length) % prev.photos.length,
                zoom: 1,
              }
            : null
        );
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxState]);

  const combinedTimeline = useMemo(() => {
    if (!record) return [];
    type Item =
      | {
          key: string;
          kind: 'status';
          timestamp: number;
          status: PreOrderStatus;
          title: string;
          message: string;
        }
      | {
          key: string;
          kind: 'shipment';
          timestamp: number;
          dateLabel: string;
          title: string;
          message: string;
        };

    const items: Item[] = [];
    (record.statusHistory || []).forEach((s, idx) => {
      const stageText = lang === 'bn' ? STAGE_LABELS_BN[s.status] || s.status : s.status;
      items.push({
        key: `st-${idx}-${s.timestamp}`,
        kind: 'status',
        timestamp: Number(s.timestamp || 0),
        status: s.status,
        title: stageText,
        message: s.publicMessage?.trim() || '',
      });
    });

    (record.shipmentEvents || []).forEach((ev, idx) => {
      if (!ev.message?.trim()) return;
      items.push({
        key: `ev-${idx}-${ev.timestamp}`,
        kind: 'shipment',
        timestamp: Number(ev.timestamp || 0),
        dateLabel: [ev.date, ev.time].filter(Boolean).join(' '),
        title: lang === 'bn' ? 'শিপমেন্ট আপডেট' : 'Shipment Update',
        message: ev.message.trim(),
      });
    });

    return items.sort((a, b) => b.timestamp - a.timestamp);
  }, [record, lang]);

  const visibleTimeline = showAllTimeline ? combinedTimeline : combinedTimeline.slice(0, 4);

  const stageLabel = (st: PreOrderStatus) =>
    lang === 'bn' ? STAGE_LABELS_BN[st] || st : st;

  const accentHex = sanitizeHexColor(record?.accentColor, '#0F766E');

  const countTotal = useCountUpNumber(Number(record?.totalAmount || 0), reducedMotion);
  const countPaid = useCountUpNumber(Number(record?.advancePaid || 0), reducedMotion);
  const countDue = useCountUpNumber(Number(record?.dueAmount || 0), reducedMotion);

  const handleCopyText = async (val: string, kind: 'order' | 'tracking') => {
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      if (kind === 'order') {
        setCopiedOrderId(true);
        window.setTimeout(() => setCopiedOrderId(false), 1800);
      } else {
        setCopiedTrackingNo(true);
        window.setTimeout(() => setCopiedTrackingNo(false), 1800);
      }
    } catch {
      // ignore clipboard restrictions
    }
  };

  const markImgFailed = (key: string) => {
    setFailedImgKeys((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  return (
    <div className={isDark ? 'dark' : ''}>
      <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-[#070B14] dark:text-slate-100 transition-colors relative overflow-x-hidden">
        {/* Soft ambient accent backdrop */}
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-x-0 top-0 h-72 opacity-55 dark:opacity-35"
          style={{
            background: `radial-gradient(65% 100% at 50% 0%, ${rgba(accentHex, 0.18)}, transparent 75%)`,
          }}
        />

        {/* Light CSS confetti burst when Delivered (once, zero heavy libraries) */}
        {showConfetti && !reducedMotion && (
          <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-x-0 top-0 h-72 z-40 overflow-hidden"
          >
            {CONFETTI_PARTICLES.map((p, i) => (
              <span
                key={i}
                className="pt-confetti-piece absolute top-2 w-2.5 h-2.5 rounded-sm"
                style={
                  {
                    left: p.left,
                    backgroundColor: p.color,
                    animationDelay: p.delay,
                    '--pt-tx': p.tx,
                    '--pt-rot': p.rot,
                  } as React.CSSProperties
                }
              />
            ))}
          </div>
        )}

        <div className="relative z-10 max-w-lg lg:max-w-5xl mx-auto px-4 sm:px-6 pt-4 pb-28 lg:pb-10 space-y-4">
          {/* Top Utility Strip (Language & Theme toggles — zero ERP navigation) */}
          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 min-w-0">
              <ShieldCheck
                className="w-4 h-4 shrink-0"
                style={{ color: accentHex }}
              />
              <span className="truncate">{record?.brandName || c.trackYourOrder}</span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setLang((prev) => (prev === 'en' ? 'bn' : 'en'))}
                className="min-h-[44px] px-3.5 rounded-xl glass-surface text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer active:scale-[0.97] transition-transform"
                aria-label="Toggle Language"
              >
                <Globe className="w-3.5 h-3.5" style={{ color: accentHex }} />
                {lang === 'en' ? 'বাংলা' : 'English'}
              </button>

              <button
                type="button"
                onClick={() => setIsDark((d) => !d)}
                className="min-h-[44px] w-[44px] rounded-xl glass-surface text-slate-600 dark:text-slate-300 inline-flex items-center justify-center cursor-pointer active:scale-[0.97] transition-transform"
                aria-label="Toggle dark mode"
              >
                {isDark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* STATE 1: SHIMMER LOADING SKELETON */}
          {state.status === 'loading' && (
            <div className="space-y-4">
              <div className="h-44 rounded-2xl bg-white/80 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-800 pt-shimmer-track" />
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-7 space-y-4">
                  <div className="h-28 rounded-2xl bg-white/80 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-800 pt-shimmer-track" />
                  <div className="h-36 rounded-2xl bg-white/80 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-800 pt-shimmer-track" />
                  <div className="h-56 rounded-2xl bg-white/80 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-800 pt-shimmer-track" />
                </div>
                <div className="lg:col-span-5 space-y-4">
                  <div className="h-48 rounded-2xl bg-white/80 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-800 pt-shimmer-track" />
                  <div className="h-44 rounded-2xl bg-white/80 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-800 pt-shimmer-track" />
                </div>
              </div>
            </div>
          )}

          {/* STATE 2: INVALID / DISABLED / EXPIRED */}
          {state.status === 'not_found' && (
            <div className="max-w-lg mx-auto glass-surface rounded-2xl p-7 text-center space-y-4 shadow-sm pt-fade-up">
              <InvalidLinkIllustration />
              <div className="space-y-2">
                <h1 className="text-lg font-bold text-slate-900 dark:text-white">
                  {c.notFoundTitle}
                </h1>
                <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  {c.notFoundDesc}
                </p>
              </div>
            </div>
          )}

          {/* STATE 3: NETWORK ERROR */}
          {state.status === 'network_error' && (
            <div className="max-w-lg mx-auto glass-surface rounded-2xl border border-rose-200 dark:border-rose-900/60 p-7 text-center space-y-4 shadow-sm pt-fade-up">
              <div className="w-14 h-14 rounded-2xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
                <AlertCircle className="w-7 h-7" />
              </div>
              <div className="space-y-2">
                <h1 className="text-lg font-bold text-slate-900 dark:text-white">
                  {c.networkTitle}
                </h1>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  {state.message}
                </p>
              </div>
              <button
                type="button"
                onClick={() => fetchTracking(false)}
                className="min-h-[44px] px-5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-950 text-sm font-semibold inline-flex items-center gap-2 cursor-pointer active:scale-[0.97] transition-transform"
              >
                <RefreshCw className="w-4 h-4" />
                {c.retry}
              </button>
            </div>
          )}

          {/* STATE 4: ACTIVE ORDER TRACKING */}
          {state.status === 'ok' && record && (() => {
            const safeLogo = sanitizePublicImageUrl(record.brandLogoUrl, APP_LOGO_URL);
            const safeRootImg = sanitizePublicImageUrl(
              record.productThumbUrl || record.productImageUrl,
              ''
            );
            const safeRootFullImg = sanitizePublicImageUrl(
              record.productImageUrl || record.productThumbUrl,
              ''
            );
            const status = record.status || 'Advance Received';
            const isCancelledOrRefunded = status === 'Cancelled' || status === 'Refunded';
            const isDelivered = status === 'Delivered';
            const forwardIndex = PRE_ORDER_FORWARD_FLOW.indexOf(status);
            const progressPct =
              isDelivered
                ? 100
                : forwardIndex >= 0
                ? Math.round(((forwardIndex + 1) / PRE_ORDER_FORWARD_FLOW.length) * 100)
                : 0;

            const StatusHeroIcon = getStageIcon(status);
            const expectedArrivalLine = formatExpectedArrivalLine(
              record.estimatedArrivalDate,
              status,
              lang
            );

            const fullCustomerName =
              (record.customerName || record.customerFirstName || '').trim() ||
              c.customerFallback;
            const phoneMasked = (record.phoneMasked || '').trim();
            const deliveryAddress = (record.deliveryAddress || '').trim();

            const safeCarrierUrl = sanitizePublicHref(record.carrierTrackingUrl);
            const hasCourierInfo = Boolean(
              record.courier || record.trackingNumber || safeCarrierUrl
            );

            const totalAmount = Number(record.totalAmount || 0);
            const advancePaid = Number(record.advancePaid || 0);
            const paidPct =
              totalAmount > 0
                ? Math.min(100, Math.max(0, Math.round((advancePaid / totalAmount) * 100)))
                : 0;

            const supportPhone = record.supportContact?.phone?.trim() || '';
            const supportWaRaw = record.supportContact?.whatsapp?.trim() || '';
            const normWa = normalizeBdPhone(supportWaRaw);
            const waHref = normWa
              ? `https://wa.me/${
                  normWa.startsWith('01') && normWa.length === 11 ? `88${normWa}` : normWa
                }?text=${encodeURIComponent(
                  `Hello ${record.brandName || ''}, inquiry regarding Order ${record.preOrderNo || ''}`
                )}`
              : '';
            const supportEmail = record.supportContact?.email?.trim() || '';

            const itemsList: PublicTrackingItem[] =
              Array.isArray(record.items) && record.items.length > 0 ? record.items : [];

            const lightboxPhotos: LightboxPhoto[] =
              itemsList.length > 0
                ? itemsList
                    .map((it, idx) => {
                      const raw = resolveItemFullImage(
                        it,
                        idx === 0 ? safeRootFullImg : ''
                      );
                      const clean = sanitizePublicImageUrl(raw, '');
                      if (!clean) return null;
                      const sub = [it.variant, it.color, it.model].filter(Boolean).join(' · ');
                      return {
                        url: imgUrl(clean, 'full'),
                        title: it.productName,
                        subtitle: sub || undefined,
                      } as LightboxPhoto;
                    })
                    .filter((p): p is LightboxPhoto => Boolean(p))
                : safeRootFullImg
                ? [
                    {
                      url: imgUrl(safeRootFullImg, 'full'),
                      title: record.productName || 'Ordered Product',
                      subtitle: [record.variant, record.color, record.model]
                        .filter(Boolean)
                        .join(' · '),
                    },
                  ]
                : [];

            const openPhotoViewer = (targetUrl: string) => {
              if (!targetUrl || lightboxPhotos.length === 0) return;
              const matchIndex = lightboxPhotos.findIndex((p) => p.url === targetUrl);
              setLightboxState({
                photos: lightboxPhotos,
                index: matchIndex >= 0 ? matchIndex : 0,
                zoom: 1,
              });
            };

            return (
              <>
                {/* HERO HEADER */}
                <section
                  className="relative overflow-hidden rounded-2xl glass-surface p-4 sm:p-6 shadow-sm pt-fade-up"
                  style={{
                    borderColor: rgba(accentHex, isDark ? 0.35 : 0.25),
                    backgroundImage: `linear-gradient(135deg, ${rgba(
                      accentHex,
                      isDark ? 0.22 : 0.11
                    )} 0%, transparent 62%)`,
                  }}
                >
                  {/* Ambient Animated Accent Orb */}
                  <div
                    aria-hidden="true"
                    className="pt-orb-float pointer-events-none absolute -top-12 -right-12 w-44 h-44 rounded-full blur-2xl"
                    style={{ background: rgba(accentHex, isDark ? 0.24 : 0.18) }}
                  />

                  <div className="relative z-10 space-y-4">
                    {/* Top row: Brand Logo + Name + Order ID + Copy */}
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className="w-12 h-12 rounded-xl bg-white dark:bg-slate-950 p-1.5 border flex items-center justify-center shrink-0 overflow-hidden shadow-xs"
                          style={{ borderColor: rgba(accentHex, 0.3) }}
                        >
                          <img
                            src={imgUrl(safeLogo, 'thumb')}
                            alt={record.brandName || 'Brand'}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-contain"
                            onError={(e) => {
                              e.currentTarget.onerror = null;
                              e.currentTarget.src = APP_LOGO_URL;
                            }}
                          />
                        </div>
                        <div className="min-w-0">
                          <div
                            className="text-[11px] font-semibold uppercase tracking-wider"
                            style={{ color: accentHex }}
                          >
                            {c.trackYourOrder}
                          </div>
                          <h1 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate">
                            {record.brandName}
                          </h1>
                          <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
                            {c.hello},{' '}
                            <span className="font-semibold text-slate-900 dark:text-white">
                              {fullCustomerName}
                            </span>
                          </p>
                        </div>
                      </div>

                      {/* Order ID badge with copy button */}
                      <div className="flex items-center gap-2 shrink-0">
                        <div
                          className="px-3 py-1.5 rounded-xl border bg-white/75 dark:bg-slate-950/60 backdrop-blur-xs"
                          style={{ borderColor: rgba(accentHex, 0.32) }}
                        >
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                            {c.orderId}
                          </div>
                          <div className="flex items-center gap-2 mt-0.5">
                            <span className="font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                              {record.preOrderNo}
                            </span>
                            {record.preOrderNo && (
                              <button
                                type="button"
                                onClick={() => handleCopyText(record.preOrderNo!, 'order')}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer active:scale-[0.97] transition-transform"
                                aria-label="Copy Order ID"
                              >
                                {copiedOrderId ? (
                                  <>
                                    <Check className="w-3 h-3 text-emerald-500" />
                                    <span className="hidden sm:inline">{c.copied}</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3" />
                                    <span className="hidden sm:inline">{c.copy}</span>
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Large Current Status Glass Banner */}
                    <div
                      className="rounded-xl p-3.5 sm:p-4 border bg-white/80 dark:bg-slate-950/65 backdrop-blur-sm flex items-start sm:items-center justify-between gap-3"
                      style={{
                        borderColor: isCancelledOrRefunded
                          ? 'rgba(244, 63, 94, 0.35)'
                          : isDelivered
                          ? 'rgba(16, 185, 129, 0.35)'
                          : rgba(accentHex, 0.32),
                      }}
                    >
                      <div className="flex items-start sm:items-center gap-3 min-w-0">
                        <div className="relative shrink-0 mt-0.5 sm:mt-0">
                          {!isCancelledOrRefunded && !isDelivered && (
                            <span
                              aria-hidden="true"
                              className="pt-pulse-ring absolute inset-0 rounded-xl"
                              style={{ backgroundColor: rgba(accentHex, 0.35) }}
                            />
                          )}
                          <div
                            className="relative w-10 h-10 rounded-xl flex items-center justify-center text-white shadow-xs"
                            style={{
                              backgroundColor: isCancelledOrRefunded
                                ? '#E11D48'
                                : isDelivered
                                ? '#10B981'
                                : accentHex,
                            }}
                          >
                            <StatusHeroIcon className="w-5 h-5" />
                          </div>
                        </div>

                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            {!isCancelledOrRefunded && (
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{
                                  backgroundColor: isDelivered ? '#10B981' : accentHex,
                                }}
                              />
                            )}
                            <span className="text-sm sm:text-base font-bold text-slate-900 dark:text-white leading-snug">
                              {stageLabel(status)}
                            </span>
                          </div>
                          {!isCancelledOrRefunded && (
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1.5 tabular-nums">
                              <CalendarClock className="w-3.5 h-3.5 shrink-0 opacity-75" />
                              <span>{expectedArrivalLine}</span>
                            </p>
                          )}
                        </div>
                      </div>

                      {!isCancelledOrRefunded && forwardIndex >= 0 && (
                        <div className="hidden sm:block text-right shrink-0">
                          <div className="font-mono text-xs font-bold tabular-nums text-slate-700 dark:text-slate-200">
                            {c.stepOf(forwardIndex + 1, PRE_ORDER_FORWARD_FLOW.length)}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </section>

                {/* MAIN RESPONSIVE 2-COLUMN LAYOUT ON LAPTOP (1024px+), STACKED ON MOBILE */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                  {/* LEFT COLUMN: 1) Delivery Details, 2) Ordered Items, 3) Order Progress + Courier */}
                  <div className="lg:col-span-7 space-y-4">
                    {/* 1. DELIVERY DETAILS CARD */}
                    <section
                      className="glass-surface rounded-2xl p-4 sm:p-5 shadow-xs space-y-3 pt-fade-up lg:hover:-translate-y-0.5 transition-transform duration-200"
                      style={{ animationDelay: '40ms' }}
                    >
                      <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        <User className="w-3.5 h-3.5" style={{ color: accentHex }} />
                        <h3>{c.deliveryDetailsTitle}</h3>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                        <div className="rounded-xl bg-white/70 dark:bg-slate-950/50 border border-slate-200/70 dark:border-slate-800 px-3.5 py-2.5">
                          <div className="text-[11px] font-medium text-slate-400">
                            {c.recipientLabel}
                          </div>
                          <div className="font-semibold text-slate-900 dark:text-white mt-0.5 break-words">
                            {fullCustomerName}
                          </div>
                        </div>

                        {phoneMasked && (
                          <div className="rounded-xl bg-white/70 dark:bg-slate-950/50 border border-slate-200/70 dark:border-slate-800 px-3.5 py-2.5">
                            <div className="text-[11px] font-medium text-slate-400">
                              {c.phoneLabel}
                            </div>
                            <div className="font-mono font-semibold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                              {phoneMasked}
                            </div>
                          </div>
                        )}

                        {deliveryAddress && (
                          <div className="sm:col-span-2 rounded-xl bg-white/70 dark:bg-slate-950/50 border border-slate-200/70 dark:border-slate-800 px-3.5 py-2.5 flex items-start gap-2">
                            <MapPin
                              className="w-4 h-4 shrink-0 mt-0.5"
                              style={{ color: accentHex }}
                            />
                            <div className="min-w-0">
                              <div className="text-[11px] font-medium text-slate-400">
                                {c.addressLabel}
                              </div>
                              <div className="text-sm text-slate-800 dark:text-slate-100 mt-0.5 leading-snug break-words">
                                {deliveryAddress}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    </section>

                    {/* 2. ORDERED ITEMS CARD */}
                    <section
                      className="glass-surface rounded-2xl p-4 sm:p-5 shadow-xs space-y-3 pt-fade-up lg:hover:-translate-y-0.5 transition-transform duration-200"
                      style={{ animationDelay: '90ms' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          <Package className="w-3.5 h-3.5" style={{ color: accentHex }} />
                          <h3>{c.orderedItemsTitle}</h3>
                        </div>
                        {lightboxPhotos.length > 0 && (
                          <span className="text-[11px] text-slate-400 hidden sm:inline">
                            {c.tapToZoom}
                          </span>
                        )}
                      </div>

                      {itemsList.length > 0 ? (
                        <div className="space-y-3">
                          {itemsList.map((item, idx) => {
                            const rawThumb = resolveItemRawImage(
                              item,
                              idx === 0 ? safeRootImg : ''
                            );
                            const safeThumb = sanitizePublicImageUrl(rawThumb, '');
                            const fullRaw = resolveItemFullImage(
                              item,
                              idx === 0 ? safeRootFullImg : ''
                            );
                            const safeFull = sanitizePublicImageUrl(fullRaw, safeThumb);
                            const imgKey = `item-${item.itemId || idx}`;
                            const hasWorkingImg = Boolean(safeThumb && !failedImgKeys[imgKey]);
                            const thumbSrc = hasWorkingImg ? imgUrl(safeThumb, 'thumb') : '';
                            const fullSrc = safeFull ? imgUrl(safeFull, 'full') : '';

                            return (
                              <div
                                key={`${item.productName}-${idx}`}
                                className="flex items-start gap-3.5 p-3 rounded-xl bg-white/70 dark:bg-slate-950/50 border border-slate-200/70 dark:border-slate-800"
                              >
                                {hasWorkingImg ? (
                                  <button
                                    type="button"
                                    onClick={() => openPhotoViewer(fullSrc)}
                                    className="relative w-[88px] h-[88px] rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shrink-0 cursor-zoom-in group active:scale-[0.97] transition-transform"
                                    aria-label={`View ${item.productName}`}
                                  >
                                    <img
                                      src={thumbSrc}
                                      alt={item.productName}
                                      loading="lazy"
                                      decoding="async"
                                      referrerPolicy="no-referrer"
                                      className="w-full h-full object-cover"
                                      onError={() => markImgFailed(imgKey)}
                                    />
                                    <span className="absolute bottom-1 right-1 w-6 h-6 rounded-md bg-slate-950/65 text-white flex items-center justify-center opacity-85 group-hover:opacity-100">
                                      <ZoomIn className="w-3.5 h-3.5" />
                                    </span>
                                  </button>
                                ) : (
                                  <div
                                    className="w-[88px] h-[88px] rounded-xl border flex flex-col items-center justify-center shrink-0"
                                    style={{
                                      backgroundColor: rgba(accentHex, isDark ? 0.16 : 0.08),
                                      borderColor: rgba(accentHex, 0.28),
                                      color: accentHex,
                                    }}
                                  >
                                    <Package className="w-6 h-6 opacity-80" />
                                    <span className="text-xs font-bold mt-0.5">
                                      {getInitialChar(item.productName)}
                                    </span>
                                  </div>
                                )}

                                <div className="min-w-0 flex-1 space-y-1.5">
                                  <div className="flex items-start justify-between gap-2">
                                    <h2 className="text-sm font-bold text-slate-900 dark:text-white leading-snug">
                                      {item.productName}
                                    </h2>
                                    {typeof item.lineTotal === 'number' && item.lineTotal > 0 && (
                                      <span className="font-mono text-sm font-bold text-slate-900 dark:text-white shrink-0 tabular-nums">
                                        {formatBDT(item.lineTotal)}
                                      </span>
                                    )}
                                  </div>

                                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                    <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800/90 text-slate-700 dark:text-slate-200 font-semibold tabular-nums">
                                      {c.qty}: {item.qty || 1}
                                      {typeof item.sellingUnitPrice === 'number' &&
                                      item.sellingUnitPrice > 0
                                        ? ` × ${formatBDT(item.sellingUnitPrice)}`
                                        : ''}
                                    </span>
                                    {item.variant && (
                                      <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300">
                                        {item.variant}
                                      </span>
                                    )}
                                    {item.color && (
                                      <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300">
                                        {item.color}
                                      </span>
                                    )}
                                    {item.model && (
                                      <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300 font-mono">
                                        {item.model}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            );
                          })}

                          <div className="text-xs font-medium text-slate-500 dark:text-slate-400 text-right tabular-nums">
                            {c.itemsCount(
                              itemsList.length,
                              record.totalQty ||
                                record.qty ||
                                itemsList.reduce((s, it) => s + (it.qty || 1), 0)
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start gap-3.5 p-3 rounded-xl bg-white/70 dark:bg-slate-950/50 border border-slate-200/70 dark:border-slate-800">
                          {safeRootImg && !failedImgKeys['root-product'] ? (
                            <button
                              type="button"
                              onClick={() =>
                                openPhotoViewer(imgUrl(safeRootFullImg || safeRootImg, 'full'))
                              }
                              className="relative w-[88px] h-[88px] rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shrink-0 cursor-zoom-in group active:scale-[0.97] transition-transform"
                              aria-label={`View ${record.productName || 'Ordered product'}`}
                            >
                              <img
                                src={imgUrl(safeRootImg, 'thumb')}
                                alt={record.productName || 'Ordered product'}
                                loading="lazy"
                                decoding="async"
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover"
                                onError={() => markImgFailed('root-product')}
                              />
                              <span className="absolute bottom-1 right-1 w-6 h-6 rounded-md bg-slate-950/65 text-white flex items-center justify-center opacity-85 group-hover:opacity-100">
                                <ZoomIn className="w-3.5 h-3.5" />
                              </span>
                            </button>
                          ) : (
                            <div
                              className="w-[88px] h-[88px] rounded-xl border flex flex-col items-center justify-center shrink-0"
                              style={{
                                backgroundColor: rgba(accentHex, isDark ? 0.16 : 0.08),
                                borderColor: rgba(accentHex, 0.28),
                                color: accentHex,
                              }}
                            >
                              <Package className="w-6 h-6 opacity-80" />
                              <span className="text-xs font-bold mt-0.5">
                                {getInitialChar(record.productName)}
                              </span>
                            </div>
                          )}

                          <div className="min-w-0 flex-1 space-y-2">
                            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white leading-snug">
                              {record.productName}
                            </h2>
                            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                              <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800/90 text-slate-700 dark:text-slate-200 font-semibold tabular-nums">
                                {c.qty}: {record.qty || 1}
                              </span>
                              {record.variant && (
                                <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300">
                                  {record.variant}
                                </span>
                              )}
                              {record.color && (
                                <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300">
                                  {record.color}
                                </span>
                              )}
                              {record.model && (
                                <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300 font-mono">
                                  {record.model}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </section>

                    {/* 3. ORDER PROGRESS CARD (OR CANCELLED / REFUNDED BANNER) */}
                    {isCancelledOrRefunded ? (
                      <section
                        className="rounded-2xl bg-rose-50/90 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-900/70 p-4 sm:p-5 space-y-2 pt-fade-up"
                        style={{ animationDelay: '140ms' }}
                      >
                        <div className="flex items-center gap-2.5 text-rose-800 dark:text-rose-200 font-bold text-sm sm:text-base">
                          {status === 'Refunded' ? (
                            <RotateCcw className="w-5 h-5 shrink-0" />
                          ) : (
                            <XCircle className="w-5 h-5 shrink-0" />
                          )}
                          <span>
                            {status === 'Refunded' ? c.refundedBannerTitle : c.cancelledBannerTitle}
                          </span>
                        </div>
                        {Number(record.refundedAmount || 0) > 0 && (
                          <p className="text-xs sm:text-sm text-rose-700 dark:text-rose-300 tabular-nums">
                            {c.refundedLabel}:{' '}
                            <strong className="font-mono">
                              {formatBDT(record.refundedAmount || 0)}
                            </strong>
                          </p>
                        )}
                      </section>
                    ) : (
                      <section
                        className="glass-surface rounded-2xl p-4 sm:p-5 shadow-xs space-y-4 pt-fade-up lg:hover:-translate-y-0.5 transition-transform duration-200"
                        style={{ animationDelay: '140ms' }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            {c.progressTitle}
                          </h3>
                          {forwardIndex >= 0 && (
                            <span
                              className="text-xs font-mono font-bold tabular-nums"
                              style={{ color: accentHex }}
                            >
                              {c.stepOf(forwardIndex + 1, PRE_ORDER_FORWARD_FLOW.length)}
                            </span>
                          )}
                        </div>

                        {/* Animated gradient progress track */}
                        <div className="h-2 rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full pt-progress-scale"
                            style={{
                              width: `${progressPct}%`,
                              backgroundImage: `linear-gradient(90deg, ${accentHex}, #10B981)`,
                            }}
                          />
                        </div>

                        {/* 11-Stage Stepper with icons, pulsing active ring, muted future steps */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {PRE_ORDER_FORWARD_FLOW.map((stepName, idx) => {
                            const completed =
                              forwardIndex > idx || (isDelivered && idx === forwardIndex);
                            const active = forwardIndex === idx && !isDelivered;
                            const StepIcon = getStageIcon(stepName);

                            return (
                              <div
                                key={stepName}
                                className={`flex items-center gap-2.5 px-3 py-2 rounded-xl border text-xs transition-colors ${
                                  active
                                    ? 'font-bold text-slate-900 dark:text-white'
                                    : completed
                                    ? 'bg-emerald-50/60 dark:bg-emerald-950/25 border-emerald-200/70 dark:border-emerald-900/50 text-emerald-800 dark:text-emerald-300 font-medium'
                                    : 'bg-slate-50/60 dark:bg-slate-950/30 border-slate-200/50 dark:border-slate-800/70 text-slate-400 dark:text-slate-500'
                                }`}
                                style={
                                  active
                                    ? {
                                        backgroundColor: rgba(accentHex, isDark ? 0.18 : 0.1),
                                        borderColor: rgba(accentHex, 0.45),
                                      }
                                    : undefined
                                }
                              >
                                <div className="relative shrink-0">
                                  {active && (
                                    <span
                                      aria-hidden="true"
                                      className="pt-pulse-ring absolute inset-0 rounded-full"
                                      style={{ backgroundColor: rgba(accentHex, 0.4) }}
                                    />
                                  )}
                                  <span
                                    className={`relative w-6 h-6 rounded-full flex items-center justify-center ${
                                      completed
                                        ? 'bg-emerald-500 text-white'
                                        : active
                                        ? 'text-white'
                                        : 'bg-slate-200/80 dark:bg-slate-800 text-slate-400 dark:text-slate-500'
                                    }`}
                                    style={active ? { backgroundColor: accentHex } : undefined}
                                  >
                                    {completed ? (
                                      <Check className="w-3.5 h-3.5" />
                                    ) : (
                                      <StepIcon className="w-3.5 h-3.5" />
                                    )}
                                  </span>
                                </div>
                                <span className="truncate">{stageLabel(stepName)}</span>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    )}

                    {/* Conditional Courier & Dispatch Tracking Card */}
                    {hasCourierInfo && (
                      <section
                        className="glass-surface rounded-2xl p-4 sm:p-5 shadow-xs space-y-3 pt-fade-up"
                        style={{ animationDelay: '170ms' }}
                      >
                        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          <Truck className="w-4 h-4" style={{ color: accentHex }} />
                          <span>{c.courierTitle}</span>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="space-y-1 text-xs">
                            {record.courier && (
                              <div>
                                <span className="text-slate-400">{c.courierLabel}: </span>
                                <span className="font-semibold text-slate-900 dark:text-white">
                                  {record.courier}
                                </span>
                              </div>
                            )}
                            {record.trackingNumber && (
                              <div className="flex items-center gap-2">
                                <span className="text-slate-400">{c.trackingNoLabel}: </span>
                                <span className="font-mono font-bold text-slate-900 dark:text-white">
                                  {record.trackingNumber}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopyText(record.trackingNumber!, 'tracking')
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer active:scale-[0.97] transition-transform"
                                >
                                  {copiedTrackingNo ? (
                                    <>
                                      <Check className="w-3 h-3 text-emerald-500" />
                                      {c.copied}
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3 h-3" />
                                      {c.copy}
                                    </>
                                  )}
                                </button>
                              </div>
                            )}
                          </div>

                          {safeCarrierUrl && (
                            <a
                              href={safeCarrierUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="min-h-[44px] px-4 rounded-xl text-white text-xs font-semibold inline-flex items-center gap-1.5 active:scale-[0.97] transition-transform"
                              style={{ backgroundColor: accentHex }}
                            >
                              {c.trackCourier}
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          )}
                        </div>
                      </section>
                    )}
                  </div>

                  {/* RIGHT COLUMN: 4) Live Updates Timeline, 5) Payment Summary, 6) Desktop Help */}
                  <div className="lg:col-span-5 space-y-4">
                    {/* 4. LIVE UPDATES TIMELINE */}
                    <section
                      className="glass-surface rounded-2xl p-4 sm:p-5 shadow-xs space-y-3.5 pt-fade-up lg:hover:-translate-y-0.5 transition-transform duration-200"
                      style={{ animationDelay: '120ms' }}
                    >
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        {c.timelineTitle}
                      </h3>

                      {visibleTimeline.length === 0 ? (
                        <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                          {c.noUpdatesYet}
                        </p>
                      ) : (
                        <div className="relative pl-5 space-y-3.5">
                          {/* Self-drawing vertical timeline rail */}
                          {visibleTimeline.length > 1 && (
                            <span
                              aria-hidden="true"
                              className="pt-line-draw absolute left-[7px] top-2 bottom-3 w-px bg-slate-200 dark:bg-slate-700"
                            />
                          )}

                          {visibleTimeline.map((item, idx) => {
                            const isLatest = idx === 0;
                            return (
                              <div
                                key={item.key}
                                className={`relative pt-fade-up rounded-xl p-2.5 -ml-1 transition-colors ${
                                  isLatest
                                    ? 'bg-white/85 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800 shadow-xs'
                                    : ''
                                }`}
                                style={{ animationDelay: `${Math.min(idx * 55, 280)}ms` }}
                              >
                                <span
                                  aria-hidden="true"
                                  className={`absolute -left-[16px] top-3.5 w-3 h-3 rounded-full ring-4 ring-slate-50 dark:ring-[#070B14] ${
                                    isLatest
                                      ? ''
                                      : item.kind === 'shipment'
                                      ? 'bg-sky-500'
                                      : 'bg-emerald-500'
                                  }`}
                                  style={isLatest ? { backgroundColor: accentHex } : undefined}
                                />

                                <div className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                                  {item.title}
                                </div>
                                {item.message && (
                                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                                    {item.message}
                                  </p>
                                )}
                                <p className="text-[11px] font-mono text-slate-400 mt-1 tabular-nums">
                                  {item.timestamp
                                    ? formatDateTimeShort(item.timestamp)
                                    : item.kind === 'shipment'
                                    ? item.dateLabel
                                    : ''}
                                </p>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {combinedTimeline.length > 4 && (
                        <button
                          type="button"
                          onClick={() => setShowAllTimeline((prev) => !prev)}
                          className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white/60 dark:bg-slate-950/40 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1.5 cursor-pointer active:scale-[0.98] transition-transform"
                        >
                          {showAllTimeline ? (
                            <>
                              <ChevronUp className="w-4 h-4" />
                              {c.showFewer}
                            </>
                          ) : (
                            <>
                              <ChevronDown className="w-4 h-4" />
                              {c.showAllUpdates(combinedTimeline.length)}
                            </>
                          )}
                        </button>
                      )}
                    </section>

                    {/* Public Note & Warranty Policy (if present) */}
                    {(record.publicNote || record.warrantyPolicyText) && (
                      <section
                        className="glass-surface rounded-2xl p-4 text-xs space-y-2.5 pt-fade-up"
                        style={{ animationDelay: '160ms' }}
                      >
                        {record.publicNote && (
                          <div className="space-y-1">
                            <div
                              className="font-bold uppercase tracking-wider text-[11px]"
                              style={{ color: accentHex }}
                            >
                              {c.noteTitle}
                            </div>
                            <p className="text-slate-700 dark:text-slate-200 leading-relaxed">
                              {record.publicNote}
                            </p>
                          </div>
                        )}
                        {record.warrantyPolicyText && (
                          <div
                            className={`space-y-1 ${
                              record.publicNote
                                ? 'pt-2.5 border-t border-slate-200/70 dark:border-slate-800'
                                : ''
                            }`}
                          >
                            <div className="font-bold uppercase tracking-wider text-[11px] text-slate-500 dark:text-slate-400">
                              {c.warrantyTitle}
                            </div>
                            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                              {record.warrantyPolicyText}
                            </p>
                          </div>
                        )}
                      </section>
                    )}

                    {/* 5. PAYMENT SUMMARY CARD */}
                    <section
                      className="glass-surface rounded-2xl p-4 sm:p-5 shadow-xs space-y-4 pt-fade-up lg:hover:-translate-y-0.5 transition-transform duration-200"
                      style={{ animationDelay: '180ms' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          {c.orderSummaryTitle}
                        </h3>
                        {totalAmount > 0 && (
                          <span className="text-xs font-mono font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums">
                            {c.percentPaid(paidPct)}
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-3 gap-2 tabular-nums">
                        <div className="p-2.5 sm:p-3 rounded-xl bg-white/75 dark:bg-slate-950/55 border border-slate-200/70 dark:border-slate-800">
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {c.orderTotal}
                          </div>
                          <div className="font-mono font-bold text-sm text-slate-900 dark:text-white mt-0.5">
                            {formatBDT(countTotal)}
                          </div>
                        </div>

                        <div className="p-2.5 sm:p-3 rounded-xl bg-emerald-50/75 dark:bg-emerald-950/35 border border-emerald-200/80 dark:border-emerald-900/60">
                          <div className="text-[11px] text-emerald-700 dark:text-emerald-300">
                            {c.verifiedPaid}
                          </div>
                          <div className="font-mono font-bold text-sm text-emerald-800 dark:text-emerald-300 mt-0.5">
                            {formatBDT(countPaid)}
                          </div>
                        </div>

                        <div
                          className={`p-2.5 sm:p-3 rounded-xl border ${
                            Number(record.dueAmount || 0) > 0
                              ? 'bg-amber-50/80 dark:bg-amber-950/25 border-amber-300/60 dark:border-amber-800/60'
                              : 'bg-white/75 dark:bg-slate-950/55 border-slate-200/70 dark:border-slate-800'
                          }`}
                        >
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {c.remainingDue}
                          </div>
                          <div
                            className={`font-mono font-bold text-sm mt-0.5 ${
                              Number(record.dueAmount || 0) > 0
                                ? 'text-amber-700 dark:text-amber-300'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {formatBDT(countDue)}
                          </div>
                        </div>
                      </div>

                      {/* % Paid Animated Bar */}
                      {totalAmount > 0 && (
                        <div className="h-2 rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full pt-progress-scale"
                            style={{
                              width: `${paidPct}%`,
                              backgroundImage: `linear-gradient(90deg, ${accentHex}, #10B981)`,
                            }}
                          />
                        </div>
                      )}

                      {Number(record.refundedAmount || 0) > 0 && (
                        <div className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 flex items-center justify-between text-xs tabular-nums">
                          <span className="font-medium text-rose-700 dark:text-rose-300">
                            {c.refundedLabel}
                          </span>
                          <span className="font-mono font-bold text-rose-800 dark:text-rose-200">
                            {formatBDT(record.refundedAmount)}
                          </span>
                        </div>
                      )}

                      {/* Verified Payment History */}
                      <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 space-y-2.5">
                        <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                          {c.paymentHistoryTitle}
                        </div>

                        {!record.paymentHistory || record.paymentHistory.length === 0 ? (
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {c.noPaymentsYet}
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {record.paymentHistory.map((p, idx) => {
                              const typeCfg =
                                PAYMENT_TYPE_LABELS[p.type] || PAYMENT_TYPE_LABELS.installment;
                              const isRefund = p.type === 'refund';
                              return (
                                <div
                                  key={`${p.date}-${idx}`}
                                  className="flex items-center justify-between gap-3 py-2 px-3 rounded-xl bg-white/70 dark:bg-slate-950/50 border border-slate-200/60 dark:border-slate-800 text-xs tabular-nums"
                                >
                                  <div className="min-w-0">
                                    <div className="font-semibold text-slate-800 dark:text-slate-100">
                                      {typeCfg[lang]} &bull; {p.method}
                                    </div>
                                    <div className="text-[11px] font-mono text-slate-400">
                                      {formatDateTimeShort(p.date)}
                                    </div>
                                  </div>
                                  <div
                                    className={`font-mono font-bold shrink-0 ${
                                      isRefund
                                        ? 'text-rose-600 dark:text-rose-400'
                                        : 'text-emerald-700 dark:text-emerald-400'
                                    }`}
                                  >
                                    {isRefund ? '-' : ''}
                                    {formatBDT(p.amount)}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        <p className="text-[11px] text-slate-400 leading-relaxed">
                          {c.pendingNote}
                        </p>
                      </div>
                    </section>

                    {/* 6. HELP CARD — DESKTOP VIEW */}
                    {(waHref || supportPhone || supportEmail) && (
                      <section
                        className="hidden lg:block glass-surface rounded-2xl p-5 shadow-xs space-y-3 pt-fade-up"
                        style={{ animationDelay: '220ms' }}
                      >
                        <div className="flex items-start gap-2.5">
                          <div
                            className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 text-white"
                            style={{ backgroundColor: accentHex }}
                          >
                            <Headphones className="w-4 h-4" />
                          </div>
                          <div>
                            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                              {c.supportTitle}
                            </h3>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              {c.supportSubtitle}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-2">
                          {waHref && (
                            <a
                              href={waHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex-1 min-w-[125px] min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 active:scale-[0.97] transition-all"
                            >
                              <MessageCircle className="w-4 h-4" />
                              {c.whatsappBtn}
                            </a>
                          )}
                          {supportPhone && (
                            <a
                              href={`tel:${supportPhone.replace(/[^\d+]/g, '')}`}
                              className="flex-1 min-w-[115px] min-h-[44px] px-4 rounded-xl text-white text-xs font-semibold inline-flex items-center justify-center gap-2 active:scale-[0.97] transition-transform"
                              style={{ backgroundColor: accentHex }}
                            >
                              <Phone className="w-4 h-4" />
                              {c.callBtn}
                            </a>
                          )}
                          {supportEmail && (
                            <a
                              href={`mailto:${supportEmail}`}
                              className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/60 dark:bg-slate-950/50 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-white dark:hover:bg-slate-900 active:scale-[0.98] transition-all"
                            >
                              <Mail className="w-3.5 h-3.5" />
                              {c.emailBtn}
                            </a>
                          )}
                        </div>
                      </section>
                    )}
                  </div>
                </div>

                {/* REFRESH STATUS BAR */}
                <div className="flex items-center justify-between gap-2 px-1 pt-1 text-[11px] text-slate-400">
                  <span className="font-mono tabular-nums">
                    {c.lastUpdated}: {formatDateTimeShort(record.updatedAt || lastFetchedAt)}
                  </span>
                  <button
                    type="button"
                    disabled={isRefreshing}
                    onClick={() => fetchTracking(true)}
                    className="min-h-[44px] px-3 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-slate-900/80 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 active:scale-[0.97] transition-transform"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                    {isRefreshing ? c.refreshing : c.refresh}
                  </button>
                </div>

                {/* MOBILE STICKY GLASS HELP BAR (compact <= 15% viewport height) */}
                {(waHref || supportPhone || supportEmail) && (
                  <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 glass-surface border-t border-slate-200/80 dark:border-slate-800/90 px-3 py-2 shadow-lg">
                    <div className="max-w-lg mx-auto flex items-center gap-2">
                      {waHref && (
                        <a
                          href={waHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex-1 min-h-[44px] px-3 rounded-xl bg-emerald-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 active:scale-[0.97] transition-transform"
                        >
                          <MessageCircle className="w-4 h-4 shrink-0" />
                          <span>{c.whatsappBtn}</span>
                        </a>
                      )}
                      {supportPhone && (
                        <a
                          href={`tel:${supportPhone.replace(/[^\d+]/g, '')}`}
                          className="flex-1 min-h-[44px] px-3 rounded-xl text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 active:scale-[0.97] transition-transform"
                          style={{ backgroundColor: accentHex }}
                        >
                          <Phone className="w-4 h-4 shrink-0" />
                          <span>{c.callBtn}</span>
                        </a>
                      )}
                      {supportEmail && (
                        <a
                          href={`mailto:${supportEmail}`}
                          aria-label={c.emailBtn}
                          className="min-h-[44px] w-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-900 text-slate-700 dark:text-slate-200 inline-flex items-center justify-center shrink-0 active:scale-[0.97] transition-transform"
                        >
                          <Mail className="w-4 h-4" />
                        </a>
                      )}
                    </div>
                  </div>
                )}
              </>
            );
          })()}

          {/* Neutral Brand Footer */}
          <footer className="pt-2 text-center text-[11px] text-slate-400">
            {c.poweredBy}
          </footer>
        </div>

        {/* FULL-SCREEN ZOOMABLE PRODUCT PHOTO VIEWER */}
        {lightboxState && lightboxState.photos[lightboxState.index] && (() => {
          const activePhoto = lightboxState.photos[lightboxState.index];
          const canPrev = lightboxState.photos.length > 1;
          return (
            <div
              role="dialog"
              aria-modal="true"
              aria-label={activePhoto.title}
              className="fixed inset-0 z-50 bg-slate-950/92 backdrop-blur-md flex flex-col justify-between p-4 select-none"
              onClick={() => setLightboxState(null)}
            >
              {/* Top viewer bar */}
              <div
                className="flex items-center justify-between gap-3 text-white"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="min-w-0">
                  <div className="text-sm font-bold truncate">{activePhoto.title}</div>
                  {activePhoto.subtitle && (
                    <div className="text-xs text-slate-300 truncate">{activePhoto.subtitle}</div>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      setLightboxState((prev) =>
                        prev ? { ...prev, zoom: Math.max(1, Number((prev.zoom - 0.5).toFixed(1))) } : null
                      )
                    }
                    disabled={lightboxState.zoom <= 1}
                    className="min-h-[44px] w-[44px] rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-40 text-white inline-flex items-center justify-center cursor-pointer"
                    aria-label="Zoom out"
                  >
                    <ZoomOut className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setLightboxState((prev) =>
                        prev ? { ...prev, zoom: prev.zoom > 1 ? 1 : 2 } : null
                      )
                    }
                    className="min-h-[44px] px-3 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-mono font-semibold text-white cursor-pointer"
                  >
                    {lightboxState.zoom === 1 ? '1×' : `${lightboxState.zoom}×`}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setLightboxState((prev) =>
                        prev ? { ...prev, zoom: Math.min(3, Number((prev.zoom + 0.5).toFixed(1))) } : null
                      )
                    }
                    disabled={lightboxState.zoom >= 3}
                    className="min-h-[44px] w-[44px] rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-40 text-white inline-flex items-center justify-center cursor-pointer"
                    aria-label="Zoom in"
                  >
                    <ZoomIn className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setLightboxState(null)}
                    className="min-h-[44px] w-[44px] rounded-xl bg-white/15 hover:bg-white/25 text-white inline-flex items-center justify-center cursor-pointer"
                    aria-label={c.closeViewer}
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {/* Main zoomable canvas */}
              <div
                className="flex-1 flex items-center justify-center overflow-auto my-3 relative"
                onClick={(e) => {
                  if (e.target === e.currentTarget) setLightboxState(null);
                }}
              >
                {canPrev && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLightboxState((prev) =>
                        prev
                          ? {
                              ...prev,
                              index: (prev.index - 1 + prev.photos.length) % prev.photos.length,
                              zoom: 1,
                            }
                          : null
                      );
                    }}
                    className="absolute left-1 sm:left-3 z-10 min-h-[44px] w-[44px] rounded-full bg-slate-900/75 hover:bg-slate-900 text-white inline-flex items-center justify-center cursor-pointer border border-white/15"
                    aria-label="Previous photo"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                )}

                <img
                  src={activePhoto.url}
                  alt={activePhoto.title}
                  referrerPolicy="no-referrer"
                  onClick={(e) => {
                    e.stopPropagation();
                    setLightboxState((prev) =>
                      prev ? { ...prev, zoom: prev.zoom > 1 ? 1 : 2 } : null
                    );
                  }}
                  style={{
                    transform: `scale(${lightboxState.zoom})`,
                    transition: reducedMotion ? 'none' : 'transform 200ms cubic-bezier(0.16, 1, 0.3, 1)',
                  }}
                  className={`max-h-[75vh] max-w-[90vw] object-contain rounded-xl shadow-2xl ${
                    lightboxState.zoom > 1 ? 'cursor-zoom-out' : 'cursor-zoom-in'
                  }`}
                />

                {canPrev && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLightboxState((prev) =>
                        prev
                          ? {
                              ...prev,
                              index: (prev.index + 1) % prev.photos.length,
                              zoom: 1,
                            }
                          : null
                      );
                    }}
                    className="absolute right-1 sm:right-3 z-10 min-h-[44px] w-[44px] rounded-full bg-slate-900/75 hover:bg-slate-900 text-white inline-flex items-center justify-center cursor-pointer border border-white/15"
                    aria-label="Next photo"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                )}
              </div>

              {/* Pagination dots */}
              {lightboxState.photos.length > 1 && (
                <div
                  className="flex items-center justify-center gap-2 pb-1"
                  onClick={(e) => e.stopPropagation()}
                >
                  {lightboxState.photos.map((_, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() =>
                        setLightboxState((prev) =>
                          prev ? { ...prev, index: idx, zoom: 1 } : null
                        )
                      }
                      className={`h-2 rounded-full transition-all cursor-pointer ${
                        idx === lightboxState.index ? 'w-6 bg-white' : 'w-2 bg-white/40'
                      }`}
                      aria-label={`Photo ${idx + 1}`}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })()}
      </div>
    </div>
  );
};

export default PublicTrackingPortal;
