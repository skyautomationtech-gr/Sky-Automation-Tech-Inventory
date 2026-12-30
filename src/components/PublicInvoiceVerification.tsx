import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  Phone,
  MessageCircle,
  Building2,
  User,
  ArrowRight,
  Package,
  Receipt,
} from 'lucide-react';
import { auth } from '../firebase/config';
import { findInvoiceForVerification } from '../firebase/db';
import { Invoice, Order } from '../types';
import { APP_LOGO_URL, APP_NAME, getSubBrandCompanyInfo } from '../utils/brandLogos';
import { getImageUrl } from '../utils/imgUrl';
import { DEFAULT_SELLING_SUB_BRANDS, formatBrandBadgeMeta } from '../utils/subBrands';

interface PublicInvoiceVerificationProps {
  onDismiss?: () => void;
}

export const PublicInvoiceVerification: React.FC<PublicInvoiceVerificationProps> = ({ onDismiss }) => {
  const [params, setParams] = useState<{
    inv: string;
    brand: string;
    brandName: string;
    name: string;
    phone: string;
    total: number;
    due: number;
    paid: number;
    date: string;
    order: string;
  }>({
    inv: '',
    brand: 'GZ',
    brandName: '',
    name: '',
    phone: '',
    total: 0,
    due: 0,
    paid: 0,
    date: new Date().toLocaleDateString('en-GB'),
    order: '',
  });

  const [liveInvoice, setLiveInvoice] = useState<Invoice | null>(null);
  const [liveOrder, setLiveOrder] = useState<Order | null>(null);
  const [isSignedInSession, setIsSignedInSession] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    try {
      const extractParam = (key: string): string => {
        if (typeof window === 'undefined') return '';
        try {
          const searchParams = new URLSearchParams(window.location.search);
          if (searchParams.has(key)) return searchParams.get(key) || '';

          if (window.location.hash) {
            const qIndex = window.location.hash.indexOf('?');
            if (qIndex !== -1) {
              const hashParams = new URLSearchParams(window.location.hash.substring(qIndex));
              if (hashParams.has(key)) return hashParams.get(key) || '';
            }
          }

          const regex = new RegExp(`[?&]${key}=([^&#]*)`, 'i');
          const match = window.location.href.match(regex);
          if (match && match[1]) {
            return decodeURIComponent(match[1].replace(/\+/g, ' '));
          }
        } catch {}
        return '';
      };

      const inv = extractParam('verify_inv') || extractParam('inv') || '';
      const brand = extractParam('brand') || extractParam('b') || 'GZ';
      const brandName = extractParam('bn') || '';
      const name = extractParam('name') || extractParam('n') || '';
      const phone = extractParam('phone') || extractParam('ph') || '';
      const total = parseFloat(extractParam('total') || extractParam('t') || '0');
      const due = parseFloat(extractParam('due') || extractParam('d') || '0');
      const paid = parseFloat(extractParam('paid') || extractParam('p') || '0');
      const date = extractParam('date') || new Date().toLocaleDateString('en-GB');
      const order = extractParam('order') || '';

      setParams({
        inv,
        brand,
        brandName,
        name,
        phone,
        total: Number.isFinite(total) ? total : 0,
        due: Number.isFinite(due) ? due : 0,
        paid: Number.isFinite(paid) ? paid : 0,
        date,
        order,
      });

      if (inv) {
        findInvoiceForVerification(inv)
          .then(({ invoice, order: matchedOrder }) => {
            if (!active) return;
            const signedIn = Boolean(auth?.currentUser);
            setIsSignedInSession(signedIn);
            if (signedIn && invoice) setLiveInvoice(invoice);
            if (signedIn && matchedOrder) setLiveOrder(matchedOrder);
          })
          .catch((err) => {
            if (!active) return;
            console.warn('Public verification fallback to QR params:', err);
          })
          .finally(() => {
            if (active) setLoading(false);
          });
      } else {
        setIsSignedInSession(Boolean(auth?.currentUser));
        setLoading(false);
      }
    } catch {
      if (active) setLoading(false);
    }

    return () => {
      active = false;
    };
  }, []);

  const isServerVerified = !loading && isSignedInSession && Boolean(liveInvoice || liveOrder);

  const resolvedBrandCode =
    (isServerVerified ? liveInvoice?.subBrand || liveOrder?.subBrand : undefined) || params.brand || 'GZ';
  const info = getSubBrandCompanyInfo(resolvedBrandCode, null, DEFAULT_SELLING_SUB_BRANDS);
  const badgeMeta = formatBrandBadgeMeta(resolvedBrandCode, DEFAULT_SELLING_SUB_BRANDS);
  const resolvedBrandName =
    info.isLegacySat
      ? 'Sky Automation Tech'
      : params.brandName && info.companyName === resolvedBrandCode
      ? params.brandName
      : info.companyName;
  const brandMeta = {
    name: resolvedBrandName,
    logoUrl: info.logoUrl,
    tagline: info.tagline,
    phone: info.phone,
    whatsapp: (info.whatsapp || '01577351518').replace(/[^0-9]/g, '').replace(/^01/, '8801'),
    email: info.email,
    badge: info.isLegacySat ? 'LEGACY (SAT)' : `${info.shortCode}-OFFICIAL`,
    parentCreditLine: info.showParentCreditLine ? info.parentCreditLine : '',
  };

  const invNumber = (isServerVerified ? liveInvoice?.invoiceNumber : undefined) || params.inv || 'N/A';
  const customerName =
    (isServerVerified ? liveInvoice?.customerName || liveOrder?.customerName : undefined) ||
    params.name ||
    'Valued Customer';
  const customerPhone =
    (isServerVerified ? liveInvoice?.customerPhone || liveOrder?.customerPhone : undefined) ||
    params.phone ||
    '';

  const grandTotal =
    (isServerVerified ? liveInvoice?.totalAmount ?? liveOrder?.totalAmount : undefined) ?? (params.total || 0);
  const paidAmt =
    (isServerVerified
      ? liveInvoice?.amountPaid ?? (liveInvoice as any)?.paidAmount ?? liveOrder?.amountPaid
      : undefined) ?? (params.paid || 0);

  const rawDueAmt = isServerVerified
    ? liveInvoice?.amountDue ?? (liveInvoice as any)?.dueAmount ?? liveOrder?.amountDue
    : undefined;
  const dueAmt =
    rawDueAmt !== undefined
      ? rawDueAmt
      : isServerVerified
      ? Math.max(0, grandTotal - paidAmt)
      : params.due || 0;

  const isCOD = dueAmt > 0;

  const maskedPhone =
    customerPhone.length > 6 ? `${customerPhone.slice(0, 3)}****${customerPhone.slice(-4)}` : customerPhone;

  return (
    <div className="min-h-screen bg-[#0f172b] text-[#e8ecf5] flex flex-col justify-between py-6 px-4 sm:px-6 font-sans">
      {/* Top Banner / Verification Status */}
      <div className="max-w-md w-full mx-auto space-y-4">
        {/* Verification Status Card */}
        <div
          className={`sm-glass-card rounded-3xl p-5 shadow-2xl text-center relative overflow-hidden ${
            isServerVerified
              ? 'border-emerald-500/40 shadow-emerald-950/40'
              : 'border-amber-500/40 shadow-amber-950/30'
          }`}
        >
          <div
            className={`absolute -top-16 -right-16 w-36 h-36 rounded-full blur-2xl ${
              isServerVerified ? 'bg-emerald-500/10' : 'bg-amber-500/10'
            }`}
          />
          <div className="absolute -bottom-16 -left-16 w-36 h-36 bg-blue-500/10 rounded-full blur-2xl" />

          <div className="flex items-center justify-center gap-3 mb-3">
            <div
              className={`w-12 h-12 rounded-xl bg-white/95 p-1 border shadow-md flex items-center justify-center overflow-hidden ${
                isServerVerified ? 'border-emerald-500/40' : 'border-amber-500/40'
              }`}
            >
              <img
                src={getImageUrl(brandMeta.logoUrl, { width: 160 })}
                alt={brandMeta.name}
                crossOrigin="anonymous"
                className="w-full h-full object-contain"
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.src = APP_LOGO_URL;
                }}
              />
            </div>
            {isServerVerified ? (
              <div className="p-2 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-emerald-400 animate-bounce">
                <ShieldCheck size={28} strokeWidth={2.5} />
              </div>
            ) : (
              <div className="p-2 bg-amber-500/10 border border-amber-500/30 rounded-xl text-amber-400">
                <AlertTriangle size={28} strokeWidth={2.5} />
              </div>
            )}
          </div>

          {loading ? (
            <div className="inline-block bg-slate-800 border border-slate-700 text-slate-300 font-bold text-[10px] tracking-widest uppercase px-3 py-1 rounded-full mb-1">
              Checking Verification Status...
            </div>
          ) : isServerVerified ? (
            <div className="inline-block bg-emerald-500/15 border border-emerald-500/40 text-emerald-400 font-black text-[10px] tracking-widest uppercase px-3 py-1 rounded-full mb-1">
              Official Authenticity Verified
            </div>
          ) : (
            <div className="inline-block bg-amber-500/15 border border-amber-500/40 text-amber-300 font-black text-[10px] tracking-wide px-3 py-1 rounded-full mb-1">
              QR-এ থাকা তথ্য (সার্ভার-যাচাই হয়নি)
            </div>
          )}

          <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
            {loading
              ? 'Invoice Details'
              : isServerVerified
              ? 'Authentic Digital Invoice'
              : 'QR ইনভয়েস তথ্য'}
          </h1>

          {!loading && !isServerVerified && (
            <p className="text-xs text-amber-200/90 mt-1.5 bg-amber-950/40 border border-amber-500/25 rounded-xl px-3 py-2">
              এই তথ্য নিশ্চিত করতে Sky Automation Tech-এর সঙ্গে যোগাযোগ করুন
            </p>
          )}

          <p className="text-xs text-slate-400 mt-1.5">
            {isServerVerified ? 'Issued & Authenticated by ' : 'Brand listed in QR: '}
            <strong className="text-slate-200">{brandMeta.name}</strong>
            {badgeMeta.isLegacySat && (
              <span className="ml-1.5 inline-block text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700 font-mono">
                Legacy (SAT)
              </span>
            )}
          </p>
          {brandMeta.parentCreditLine && (
            <p className="text-[10px] text-slate-400 mt-0.5">{brandMeta.parentCreditLine}</p>
          )}

          <div className="mt-4 bg-slate-950/80 border border-slate-800 rounded-2xl p-3 flex items-center justify-between">
            <div className="text-left">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                {isServerVerified ? 'Invoice Number' : 'দাবিকৃত Invoice Number'}
              </span>
              <span className="text-base font-black text-amber-400 font-mono tracking-wide">{invNumber}</span>
            </div>
            <div className="text-right">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">Issue Date</span>
              <span className="text-xs font-semibold text-slate-300">
                {isServerVerified && liveInvoice?.generatedAt
                  ? new Date(liveInvoice.generatedAt).toLocaleDateString('en-GB')
                  : params.date}
              </span>
            </div>
          </div>
        </div>

        {/* Financial & COD Summary Banner */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-3xl p-5 shadow-xl space-y-3.5">
          <div className="flex items-center justify-between pb-3 border-b border-slate-800">
            <div className="flex items-center gap-2">
              <Receipt size={18} className="text-amber-400" />
              <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
                {isServerVerified ? 'Payment Breakdown' : 'দাবিকৃত পেমেন্ট তথ্য (QR)'}
              </span>
            </div>
            <span
              className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                !isServerVerified
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                  : isCOD
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                  : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
              }`}
            >
              {!isServerVerified
                ? isCOD
                  ? 'দাবিকৃত COD'
                  : 'দাবিকৃত পরিশোধিত'
                : isCOD
                ? 'Cash on Delivery'
                : 'Paid in Full'}
            </span>
          </div>

          <div className="space-y-2 text-xs">
            <div className="flex justify-between text-slate-400">
              <span>{isServerVerified ? 'Total Invoice Amount:' : 'দাবিকৃত মোট বিল:'}</span>
              <span className="font-bold text-slate-200">৳{grandTotal.toLocaleString()}</span>
            </div>
            {paidAmt > 0 && (
              <div className="flex justify-between text-emerald-400 font-medium">
                <span>{isServerVerified ? 'Advance Received:' : 'দাবিকৃত অগ্রিম:'}</span>
                <span>৳{paidAmt.toLocaleString()}</span>
              </div>
            )}
          </div>

          {/* Prominent Payable Highlight */}
          <div
            className={`p-3.5 rounded-2xl text-center border ${
              !isServerVerified
                ? 'bg-amber-950/35 border-amber-500/35 text-amber-200'
                : isCOD
                ? 'bg-gradient-to-r from-amber-950/50 to-orange-950/50 border-amber-500/40 text-amber-200'
                : 'bg-emerald-950/40 border-emerald-500/30 text-emerald-200'
            }`}
          >
            <span className="text-[10px] uppercase font-black tracking-widest opacity-90 block">
              {!isServerVerified
                ? isCOD
                  ? 'দাবিকৃত বকেয়া (Claimed COD)'
                  : 'দাবিকৃত পরিশোধ অবস্থা (QR)'
                : isCOD
                ? 'Amount to Collect on Delivery (COD)'
                : 'Payment Status'}
            </span>
            <div className="text-2xl font-black mt-0.5 tracking-tight text-white font-mono">
              {isCOD
                ? `৳${dueAmt.toLocaleString()}`
                : isServerVerified
                ? '৳0 (Fully Paid)'
                : '৳0 (দাবিকৃত পরিশোধিত)'}
            </div>
          </div>
        </div>

        {/* Customer & Order Details */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-3xl p-5 shadow-xl space-y-3">
          <div className="flex items-center gap-2 pb-2 border-b border-slate-800">
            <User size={16} className="text-blue-400" />
            <span className="text-xs font-bold uppercase tracking-wider text-slate-300">Recipient Information</span>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <span className="text-[10px] text-slate-400 font-bold uppercase block">Customer Name</span>
              <span className="font-semibold text-slate-200">{customerName}</span>
            </div>
            {customerPhone && (
              <div>
                <span className="text-[10px] text-slate-400 font-bold uppercase block">Contact Phone</span>
                <span className="font-mono font-semibold text-slate-200">{maskedPhone}</span>
              </div>
            )}
            <div>
              <span className="text-[10px] text-slate-400 font-bold uppercase block">Brand Channel</span>
              <span className="font-semibold text-slate-200">{brandMeta.name}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 font-bold uppercase block">Dispatch Partner</span>
              <span className="font-semibold text-slate-200">
                {(isServerVerified ? liveInvoice?.courier || liveOrder?.courier : undefined) || 'Direct Dispatch'}
              </span>
            </div>
          </div>

          {/* Items if available from verified DB record */}
          {isServerVerified && (liveInvoice?.items || liveOrder?.items) && (
            <div className="border-t border-slate-800 pt-3">
              <span className="text-[10px] text-slate-400 font-bold uppercase block mb-1.5 flex items-center gap-1">
                <Package size={12} />
                Purchased Items ({(liveInvoice?.items || liveOrder?.items || []).length})
              </span>
              <div className="space-y-1 max-h-32 overflow-y-auto">
                {(liveInvoice?.items || liveOrder?.items || []).map((item, i) => (
                  <div
                    key={i}
                    className="flex justify-between items-center bg-slate-950/60 p-2 rounded-xl text-xs border border-slate-800/80"
                  >
                    <div className="truncate max-w-[200px]">
                      <span className="font-semibold text-slate-200">{item.productName}</span>
                      {item.variantLabel && (
                        <span className="text-[10px] text-slate-400 block">{item.variantLabel}</span>
                      )}
                    </div>
                    <span className="font-mono font-bold text-amber-400">Qty: {item.qty}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Official Support & Contact Channels */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-3xl p-5 shadow-xl space-y-3">
          <div className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
            <Building2 size={16} className="text-emerald-400" />
            Official Helpdesk & Support
          </div>

          <p className="text-[11px] text-slate-400 leading-relaxed">
            Need help regarding this invoice or delivery? Reach our official customer service:
          </p>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <a
              href={`tel:${brandMeta.phone}`}
              className="flex items-center justify-center gap-2 py-2.5 px-3 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-bold transition-all border border-slate-700 active:scale-95"
            >
              <Phone size={14} className="text-emerald-400" />
              Call Helpline
            </a>

            <a
              href={`https://wa.me/${brandMeta.whatsapp}?text=Hello%20${encodeURIComponent(
                brandMeta.name
              )},%20I%20am%20verifying%20Invoice%20${encodeURIComponent(invNumber)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-2 py-2.5 px-3 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition-all shadow-lg shadow-emerald-950/50 active:scale-95"
            >
              <MessageCircle size={14} />
              WhatsApp
            </a>
          </div>
        </div>
      </div>

      {/* Footer & Dismiss / Staff Login */}
      <div className="max-w-md w-full mx-auto pt-6 pb-2 text-center space-y-3">
        <p className="text-[10px] text-slate-400 font-mono">
          {APP_NAME} © {new Date().getFullYear()} • QR Verification
        </p>

        {onDismiss && (
          <button
            onClick={onDismiss}
            className="inline-flex items-center gap-1.5 text-xs text-amber-400 hover:text-amber-300 font-bold py-1 px-3 rounded-lg hover:bg-slate-900 transition-colors"
          >
            <span>Go to Staff & Operator Login</span>
            <ArrowRight size={12} />
          </button>
        )}
      </div>
    </div>
  );
};
