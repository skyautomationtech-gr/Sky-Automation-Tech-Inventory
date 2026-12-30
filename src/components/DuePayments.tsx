import React, { useState, useEffect, useMemo, useRef } from 'react';
import SafeModalPortal from './SafeModalPortal';
import { 
  Coins, 
  Search, 
  AlertTriangle, 
  Plus, 
  X, 
  CheckCircle, 
  Calendar, 
  ArrowRight, 
  FileSpreadsheet, 
  TrendingUp, 
  User, 
  Clock, 
  UserCircle,
  Trash2,
  AlertCircle,
  Filter,
  CheckCircle2,
  ChevronRight,
  ShieldAlert
} from 'lucide-react';
import { CompanySettings, Order, SubBrand, UserProfile } from '../types';
import { getOrdersPage, getDueOrders, recordOrderPayment, deleteOrderPayment, localStore } from '../firebase/db';
import {
  formatBrandBadgeMeta,
  getSellingSubBrands,
  getUserAllowedSubBrandIds,
  isLegacySatCode,
  matchesGlobalBrandFilter,
} from '../utils/subBrands';
import { useToast } from '../design-system';
import { computeStaffCourierDue } from '../finance/salesPosting';
import { roundMoney2 } from '../finance/format';

interface DuePaymentsProps {
  user: UserProfile | null;
  subBrands?: SubBrand[];
  globalBrandFilter?: string;
  companySettings?: CompanySettings | null;
}

export default function DuePayments({ user, subBrands, globalBrandFilter = 'ALL', companySettings }: DuePaymentsProps) {
  const { showToast } = useToast();
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Filtering & pagination states
  const [activeTab, setActiveTab] = useState<'still_due' | 'recently_settled'>('still_due');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [subBrandFilter, setSubBrandFilter] = useState('');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 25;

  // Modal / Drawer Interaction states
  const [selectedOrderForPayment, setSelectedOrderForPayment] = useState<Order | null>(null);
  const [selectedOrderForDetails, setSelectedOrderForDetails] = useState<Order | null>(null);
  
  // Payment deletion state
  const [deletePaymentConfirm, setDeletePaymentConfirm] = useState<{
    isOpen: boolean;
    orderId: string;
    paymentIndex: number;
    amount: number;
    method: string;
    date: number;
  } | null>(null);
  const [deletingPayment, setDeletingPayment] = useState(false);
  
  // Form fields
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'Cash' | 'bKash' | 'Nagad' | 'Rocket' | 'Bank'>('Cash');
  const [paymentRef, setPaymentRef] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [draftPaymentId, setDraftPaymentId] = useState('');
  const draftPaymentIdRef = useRef('');

  const createDraftPaymentId = () =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `ordpay_${crypto.randomUUID()}`
      : `ordpay_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

  const openPaymentModal = (order: Order) => {
    const newId = createDraftPaymentId();
    draftPaymentIdRef.current = newId;
    setDraftPaymentId(newId);
    setPaymentAmount('');
    setPaymentMethod('Cash');
    setPaymentRef('');
    setError('');
    setSelectedOrderForPayment(order);
  };

  const closePaymentModal = () => {
    if (isSubmittingRef.current) return;
    draftPaymentIdRef.current = '';
    setDraftPaymentId('');
    setSelectedOrderForPayment(null);
    setPaymentAmount('');
    setPaymentRef('');
  };

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    setCurrentPage(1);
  }, [activeTab, debouncedSearch, subBrandFilter, paymentStatusFilter]);

  const settledLoadedRef = useRef(false);

  const mergeReceivableOrders = (incoming: Order[], preserveSettled: boolean = true) => {
    setOrders((prev) => {
      const byId = new Map<string, Order>();
      if (preserveSettled) {
        prev.forEach((o) => {
          if (o && o.amountDue === 0 && o.paymentHistory && o.paymentHistory.length > 0) {
            byId.set(o.id, o);
          }
        });
      }
      const cachedSettled = localStore.get<Order[]>('orders') || [];
      cachedSettled.forEach((o) => {
        if (o && o.amountDue === 0 && o.paymentHistory && o.paymentHistory.length > 0 && !byId.has(o.id)) {
          byId.set(o.id, o);
        }
      });
      incoming.forEach((o) => {
        if (o && (o.amountDue > 0 || (o.amountDue === 0 && o.paymentHistory && o.paymentHistory.length > 0))) {
          byId.set(o.id, o);
        }
      });
      return Array.from(byId.values());
    });
  };

  const fetchData = async (options?: { includeSettled?: boolean }) => {
    const includeSettled = Boolean(options?.includeSettled);
    if (orders.length === 0) setLoading(true);
    setError('');
    try {
      if (includeSettled) {
        const [dueList, recentList] = await Promise.all([
          getDueOrders(50),
          getOrdersPage({ pageSize: 30 }).then((p) => p.items)
        ]);
        settledLoadedRef.current = true;
        mergeReceivableOrders([...(dueList || []), ...(recentList || [])], false);
      } else {
        const dueList = await getDueOrders(50);
        mergeReceivableOrders(dueList || [], true);
      }
    } catch (err: any) {
      console.error('DuePayments: Error fetching orders:', err);
      setError('Could not retrieve outstanding receivable registers.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData({ includeSettled: false });
  }, []);

  useEffect(() => {
    if (activeTab === 'recently_settled' && !settledLoadedRef.current) {
      let cancelled = false;
      setLoading(true);
      getOrdersPage({ pageSize: 30 }).then((p) => p.items)
        .then((recentList) => {
          if (cancelled) return;
          settledLoadedRef.current = true;
          mergeReceivableOrders(recentList || [], true);
        })
        .catch((err) => {
          console.error('DuePayments: Error fetching settled orders:', err);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }
  }, [activeTab]);

  const getDaysSinceOrder = (timestamp: number) => {
    const diffTime = Date.now() - timestamp;
    const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
    return diffDays >= 0 ? diffDays : 0;
  };

  const handleRecordPaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current || isSubmitting) return;
    if (!selectedOrderForPayment) return;

    const rawAmt = parseFloat(paymentAmount);
    const amt = roundMoney2(rawAmt);
    if (!Number.isFinite(rawAmt) || isNaN(amt) || amt <= 0) {
      setError('Please provide a valid, positive payment amount.');
      return;
    }

    const orderDue = roundMoney2(Number(selectedOrderForPayment.amountDue) || 0);
    if (amt > orderDue) {
      setError(`Cannot record a payment exceeding the outstanding due of ৳${orderDue.toLocaleString()}.`);
      return;
    }

    const effectivePaymentId = draftPaymentIdRef.current || draftPaymentId || createDraftPaymentId();
    draftPaymentIdRef.current = effectivePaymentId;

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setError('');
    setSuccess('');
    try {
      const result = await recordOrderPayment(
        selectedOrderForPayment.id,
        amt,
        paymentMethod,
        user?.id || 'sys',
        user?.name || 'Operator',
        {
          ...(paymentMethod !== 'Cash' && paymentRef.trim() ? { referenceNo: paymentRef.trim() } : {}),
          paymentId: effectivePaymentId,
        }
      );

      const becameSettled = amt >= orderDue;
      const okMsg = result?.alreadyRecorded
        ? `এই পেমেন্টটি ইতিমধ্যে রেকর্ড করা হয়েছে (${selectedOrderForPayment.customerName})।`
        : `Successfully recorded a payment of ৳${amt.toLocaleString()} via ${paymentMethod} for ${selectedOrderForPayment.customerName}.`;
      setSuccess(okMsg);
      showToast(okMsg, 'success');
      draftPaymentIdRef.current = '';
      setDraftPaymentId('');
      setSelectedOrderForPayment(null);
      setPaymentAmount('');
      setPaymentRef('');

      if (becameSettled && activeTab !== 'recently_settled') {
        settledLoadedRef.current = false;
      }
      await fetchData({ includeSettled: activeTab === 'recently_settled' });
    } catch (err: any) {
      console.error('Failed to record payment:', err);
      const errMsg = err?.message || 'Could not save payment to transaction logs. Please try again.';
      setError(errMsg);
      showToast(errMsg, 'error');
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleConfirmDeletePayment = async () => {
    if (!deletePaymentConfirm) return;
    setDeletingPayment(true);
    setError('');
    setSuccess('');
    try {
      const updatedOrder = await deleteOrderPayment(
        deletePaymentConfirm.orderId,
        deletePaymentConfirm.paymentIndex
      );
      const okMsg = `Payment record of ৳${deletePaymentConfirm.amount.toLocaleString()} (${deletePaymentConfirm.method}) deleted successfully. Due balance restored.`;
      setSuccess(okMsg);
      showToast(okMsg, 'success');
      setSelectedOrderForDetails(updatedOrder);
      setOrders(prev => prev.map(o => o.id === updatedOrder.id ? updatedOrder : o));
      setDeletePaymentConfirm(null);
      setTimeout(() => setSuccess(''), 4000);
    } catch (err: any) {
      console.error('Failed to delete payment:', err);
      const errMsg = `Failed to delete payment entry: ${err?.message || err}`;
      setError(errMsg);
      showToast(errMsg, 'error');
      setTimeout(() => setError(''), 4000);
    } finally {
      setDeletingPayment(false);
    }
  };

  const isAdminOrSuper = user?.role === 'superadmin' || (user?.role as string) === 'super_admin' || user?.role === 'admin';
  const allSellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: true, companySettings }),
    [subBrands, companySettings]
  );
  const allowedBrandIds = useMemo(
    () => getUserAllowedSubBrandIds(user, subBrands, { includeInactive: true, companySettings }),
    [user, subBrands, companySettings]
  );
  const filterBrandOptions = useMemo(
    () => (isAdminOrSuper ? allSellingSubBrands : allSellingSubBrands.filter((sb) => allowedBrandIds.includes(sb.shortCode))),
    [isAdminOrSuper, allSellingSubBrands, allowedBrandIds]
  );

  // Base brand-scoped orders (RBAC + global brand switcher + local brand filter)
  const brandScopedOrders = useMemo(() => orders.filter(o => {
    if (!o || o.status === 'Returned/Cancelled') return false;
    if (!isAdminOrSuper) {
      if (!o.subBrand || isLegacySatCode(o.subBrand) || !allowedBrandIds.includes(o.subBrand)) {
        return false;
      }
    }
    if (!matchesGlobalBrandFilter(o.subBrand, globalBrandFilter)) {
      return false;
    }
    if (subBrandFilter !== '') {
      if (subBrandFilter === 'LEGACY_SAT') {
        if (!(!o.subBrand || isLegacySatCode(o.subBrand))) return false;
      } else if (o.subBrand !== subBrandFilter) {
        return false;
      }
    }
    return true;
  }), [orders, globalBrandFilter, subBrandFilter, isAdminOrSuper, allowedBrandIds]);

  // Search and filter logic (memoized + debounced)
  const filteredOrders = useMemo(() => brandScopedOrders.filter(o => {
    const queryLower = (debouncedSearch || '').toLowerCase().trim();
    const custName = (o.customerName || '').toLowerCase();
    const custPhone = o.customerPhone || '';
    const ordId = (o.id || '').toLowerCase();
    const invId = (o.invoiceId || '').toLowerCase();

    const matchesSearch = !queryLower || 
      custName.includes(queryLower) ||
      custPhone.includes(queryLower) ||
      ordId.includes(queryLower) ||
      invId.includes(queryLower);

    const matchesStatus = paymentStatusFilter === '' || o.paymentStatus === paymentStatusFilter;
    const matchesTab = activeTab === 'still_due' ? o.amountDue > 0 : o.amountDue === 0;

    return matchesSearch && matchesStatus && matchesTab;
  }).sort((a, b) => {
    if (activeTab === 'recently_settled') {
      const aLastPayment = a.paymentHistory && a.paymentHistory.length > 0 ? a.paymentHistory[a.paymentHistory.length - 1].date : a.createdAt;
      const bLastPayment = b.paymentHistory && b.paymentHistory.length > 0 ? b.paymentHistory[b.paymentHistory.length - 1].date : b.createdAt;
      return bLastPayment - aLastPayment;
    }
    return b.createdAt - a.createdAt;
  }), [brandScopedOrders, debouncedSearch, paymentStatusFilter, activeTab]);

  const totalPages = Math.max(1, Math.ceil(filteredOrders.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedOrders = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredOrders.slice(start, start + pageSize);
  }, [filteredOrders, safePage]);

  // Calculate metrics (only based on brand-scoped still due orders)
  const {
    stillDueOrders,
    totalReceivable,
    aging0to30,
    aging30to60,
    aging60Plus,
    due0to30Amt,
    due30to60Amt,
    due60PlusAmt
  } = useMemo(() => {
    const due = brandScopedOrders.filter(o => o.amountDue > 0);
    const a0: Order[] = [];
    const a30: Order[] = [];
    const a60: Order[] = [];
    let totalRec = 0, d0 = 0, d30 = 0, d60 = 0;
    for (const o of due) {
      const dueAmt = roundMoney2(Number(o.amountDue) || 0);
      totalRec = roundMoney2(totalRec + dueAmt);
      const days = getDaysSinceOrder(o.createdAt);
      if (days <= 30) { a0.push(o); d0 = roundMoney2(d0 + dueAmt); }
      else if (days <= 60) { a30.push(o); d30 = roundMoney2(d30 + dueAmt); }
      else { a60.push(o); d60 = roundMoney2(d60 + dueAmt); }
    }
    return {
      stillDueOrders: due,
      totalReceivable: roundMoney2(totalRec),
      aging0to30: a0,
      aging30to60: a30,
      aging60Plus: a60,
      due0to30Amt: roundMoney2(d0),
      due30to60Amt: roundMoney2(d30),
      due60PlusAmt: roundMoney2(d60)
    };
  }, [brandScopedOrders]);

  return (
    <div className="sm-page-enter space-y-6 w-full max-w-[1920px] mx-auto pb-10">
      
      {/* Toast Notifications */}
      {error && (
        <div className="flex items-center gap-3 bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] p-4 rounded-2xl border border-[var(--color-danger-border)] text-xs font-semibold">
          <AlertTriangle size={16} className="shrink-0" />
          <p className="flex-1">{error}</p>
          <button onClick={() => setError('')} className="hover:opacity-70 cursor-pointer"><X size={14} /></button>
        </div>
      )}
      {success && (
        <div className="flex items-center gap-3 bg-[var(--color-success-bg)] text-[var(--color-success-text)] p-4 rounded-2xl border border-[var(--color-success-border)] text-xs font-semibold">
          <CheckCircle size={16} className="shrink-0" />
          <p className="flex-1">{success}</p>
          <button onClick={() => setSuccess('')} className="hover:opacity-70 cursor-pointer"><X size={14} /></button>
        </div>
      )}

      {/* Page Header */}
      <div className="sm-glass-card flex flex-col lg:flex-row lg:items-center justify-between gap-4 rounded-2xl p-5">
        <div>
          <h1 className="text-xl font-bold text-[var(--color-text-primary)] tracking-tight flex items-center gap-2">
            <Coins size={22} className="text-gold-400" />
            Due Payments & Accounts Receivable
          </h1>
          <p className="text-xs text-[var(--color-text-muted)] mt-1">
            Track customer outstanding balances, record payment settlements, and analyze aging receivables.
          </p>
        </div>

        {/* Segmented Tab Bar */}
        <div className="flex items-center gap-1 bg-[var(--color-input-bg)] p-1 rounded-xl border border-[var(--color-border-primary)]">
          <button
            onClick={() => setActiveTab('still_due')}
            className={`sm-btn-press px-4 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'still_due'
                ? 'bg-gold-500 text-[#0f172b] shadow-xs'
                : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)]'
            }`}
          >
            Still Due ({stillDueOrders.length})
          </button>
          <button
            onClick={() => setActiveTab('recently_settled')}
            className={`sm-btn-press px-4 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'recently_settled'
                ? 'bg-gold-500 text-[#0f172b] shadow-xs'
                : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)]'
            }`}
          >
            Recently Settled
          </button>
        </div>
      </div>

      {/* Aging Summary Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="sm-glass-card rounded-2xl p-5">
          <span className="text-xs font-medium text-[var(--color-text-muted)]">Total Outstanding Due</span>
          <div className="text-2xl font-black text-[var(--color-text-primary)] mt-1 tabular-nums font-mono">
            ৳ {totalReceivable.toLocaleString()}
          </div>
          <div className="text-[11px] text-[var(--color-text-muted)] mt-1">Across {stillDueOrders.length} active orders</div>
        </div>

        <div className="sm-glass-card rounded-2xl p-5 border-[var(--color-success-border)]">
          <span className="text-xs font-medium text-[var(--color-success-text)]">0 - 30 Days Current</span>
          <div className="text-2xl font-black text-[var(--color-text-primary)] mt-1 tabular-nums font-mono">
            ৳ {due0to30Amt.toLocaleString()}
          </div>
          <div className="text-[11px] text-[var(--color-text-muted)] mt-1">{aging0to30.length} orders</div>
        </div>

        <div className="sm-glass-card rounded-2xl p-5 border-[var(--color-warning-border)]">
          <span className="text-xs font-medium text-[var(--color-warning-text)]">30 - 60 Days Aging</span>
          <div className="text-2xl font-black text-[var(--color-text-primary)] mt-1 tabular-nums font-mono">
            ৳ {due30to60Amt.toLocaleString()}
          </div>
          <div className="text-[11px] text-[var(--color-text-muted)] mt-1">{aging30to60.length} orders</div>
        </div>

        <div className="sm-glass-card rounded-2xl p-5 border-[var(--color-danger-border)]">
          <span className="text-xs font-medium text-[var(--color-danger-text)]">60+ Days Critical</span>
          <div className="text-2xl font-black text-[var(--color-text-primary)] mt-1 tabular-nums font-mono">
            ৳ {due60PlusAmt.toLocaleString()}
          </div>
          <div className="text-[11px] text-[var(--color-text-muted)] mt-1">{aging60Plus.length} orders overdue</div>
        </div>
      </div>

      {/* Filter & Table Container */}
      <div className="sm-glass-card rounded-2xl p-6 min-h-[500px]">
        
        {/* Search & Filter Bar */}
        <div className="flex flex-col md:flex-row items-center justify-between gap-4 mb-6">
          <div className="relative w-full md:w-80">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" size={15} />
            <input
              type="text"
              placeholder="Search by customer, phone, order ID..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-4 py-2 text-xs rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
            />
          </div>

          <div className="flex items-center gap-3 w-full md:w-auto">
            <select
              value={subBrandFilter}
              onChange={(e) => setSubBrandFilter(e.target.value)}
              className="px-3 py-2 text-xs font-semibold rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 cursor-pointer"
            >
              <option value="">All Selling Sub-Brands</option>
              {filterBrandOptions.map((sb) => (
                <option key={sb.shortCode} value={sb.shortCode}>{sb.name} ({sb.shortCode}){!sb.active ? ' (Inactive)' : ''}</option>
              ))}
              {isAdminOrSuper && <option value="LEGACY_SAT">Legacy (SAT)</option>}
            </select>
          </div>
        </div>

        {/* Wide Desktop Data Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--color-border-primary)] text-[var(--color-text-muted)] font-semibold">
                <th className="pb-3 pl-2">Order ID</th>
                <th className="pb-3">Customer</th>
                <th className="pb-3">Age (Days)</th>
                <th className="pb-3 text-right">Total Order</th>
                <th className="pb-3 text-right">Amount Paid</th>
                <th className="pb-3 text-right">Amount Due</th>
                <th className="pb-3 text-center">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-border-subtle)]">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-[var(--color-text-muted)]">Loading receivable registers...</td>
                </tr>
              ) : paginatedOrders.length > 0 ? (
                paginatedOrders.map(order => {
                  const days = getDaysSinceOrder(order.createdAt);
                  return (
                    <tr key={order.id} className="hover:bg-[var(--color-table-row-hover)] transition-colors">
                      <td className="py-3 pl-2 font-mono font-bold text-[var(--color-text-primary)]">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span>#{order.id.slice(-6).toUpperCase()}</span>
                          {(() => {
                            const meta = formatBrandBadgeMeta(order.subBrand, subBrands, companySettings);
                            return (
                              <span
                                style={meta.badgeStyle}
                                className="px-1.5 py-0.2 text-[9px] font-bold rounded border uppercase"
                              >
                                {meta.shortLabel}
                              </span>
                            );
                          })()}
                        </div>
                        {order.source === 'pre_order' && order.preOrderNumber && (
                          <span className="inline-block mt-0.5 px-1.5 py-0.5 text-[9px] font-bold rounded bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)]">
                            PO: {order.preOrderNumber}
                          </span>
                        )}
                      </td>
                      <td className="py-3">
                        <div className="font-bold text-[var(--color-text-primary)]">{order.customerName}</div>
                        <div className="text-[10px] text-[var(--color-text-muted)]">{order.customerPhone}</div>
                      </td>
                      <td className="py-3">
                        <span className={`px-2 py-0.5 text-[10px] font-bold rounded-md border whitespace-nowrap ${
                          days >= 60 ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]' :
                          days >= 30 ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]' :
                          'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]'
                        }`}>
                          {days} days
                        </span>
                      </td>
                      <td className="py-3 text-right font-semibold text-[var(--color-text-secondary)] tabular-nums font-mono">
                        ৳ {order.totalAmount.toLocaleString()}
                      </td>
                      <td className="py-3 text-right font-semibold text-[var(--color-success-text)] tabular-nums font-mono">
                        ৳ {order.amountPaid.toLocaleString()}
                      </td>
                      <td className="py-3 text-right font-black text-[var(--color-danger-text)] tabular-nums font-mono">
                        <div>৳ {order.amountDue.toLocaleString()}</div>
                        {(() => {
                          const calc = computeStaffCourierDue(order);
                          if (!calc.isOwnDelivery && calc.codAmount > 0) {
                            return (
                              <div className="text-[10px] font-bold text-[var(--color-info-text)] mt-0.5">
                                Courier due: ৳{calc.courierRemit.toLocaleString()}
                              </div>
                            );
                          }
                          return null;
                        })()}
                      </td>
                      <td className="py-3 text-center">
                        <div className="flex items-center justify-center gap-2">
                          {order.amountDue > 0 && (
                            <button
                              onClick={() => openPaymentModal(order)}
                              className="sm-btn-press px-3 py-1 bg-gold-500 hover:bg-gold-400 text-[#0f172b] text-xs font-bold rounded-lg cursor-pointer transition-colors whitespace-nowrap shrink-0"
                            >
                              Settle Payment
                            </button>
                          )}
                          <button
                            onClick={() => setSelectedOrderForDetails(order)}
                            className="sm-btn-press px-3 py-1 bg-[var(--color-surface-muted)] text-[var(--color-text-primary)] border border-[var(--color-border-primary)] text-xs font-semibold rounded-lg hover:bg-[var(--color-surface-card-hover)] cursor-pointer whitespace-nowrap shrink-0"
                          >
                            Details
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-[var(--color-text-muted)] italic">No matching due payment records found</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {filteredOrders.length > pageSize && (
          <div className="flex items-center justify-between gap-2 pt-4 mt-4 border-t border-[var(--color-border-subtle)] text-xs text-[var(--color-text-muted)]">
            <span>
              Showing {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, filteredOrders.length)} of {filteredOrders.length}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                className="sm-btn-press px-2.5 py-1 rounded-lg border border-[var(--color-border-primary)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] disabled:opacity-40 cursor-pointer font-semibold"
              >
                Prev
              </button>
              <span className="font-mono font-bold text-[var(--color-text-primary)]">Page {safePage}/{totalPages}</span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                className="sm-btn-press px-2.5 py-1 rounded-lg border border-[var(--color-border-primary)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] disabled:opacity-40 cursor-pointer font-semibold"
              >
                Next
              </button>
            </div>
          </div>
        )}

      </div>

      {/* Record Payment Slide-Over Right Drawer */}
      {selectedOrderForPayment && (
        <SafeModalPortal
          isOpen={Boolean(selectedOrderForPayment)}
          disableClose={isSubmitting}
          onClose={closePaymentModal}
        >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-[var(--color-overlay)] backdrop-blur-xs flex justify-end"
          onClick={closePaymentModal}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sm-modal-enter bg-[var(--color-surface-card)] border-l border-[var(--color-border-primary)] w-full max-w-md h-full p-6 overflow-y-auto shadow-2xl flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between pb-4 border-b border-[var(--color-border-subtle)]">
                <h3 className="text-base font-bold text-[var(--color-text-primary)]">Record Settlement Payment</h3>
                <button onClick={closePaymentModal} disabled={isSubmitting} className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer disabled:opacity-40">
                  <X size={18} />
                </button>
              </div>

              <div className="mt-4 p-4 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-border-primary)] space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-[var(--color-text-muted)]">Customer:</span>
                  <span className="font-bold text-[var(--color-text-primary)]">{selectedOrderForPayment.customerName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--color-text-muted)]">Order ID:</span>
                  <span className="font-mono font-bold text-[var(--color-text-primary)]">#{selectedOrderForPayment.id.slice(-6).toUpperCase()}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--color-text-muted)]">Outstanding Due:</span>
                  <span className="font-black text-[var(--color-danger-text)] font-mono">৳ {roundMoney2(selectedOrderForPayment.amountDue).toLocaleString()}</span>
                </div>
                {(() => {
                  const calc = computeStaffCourierDue(selectedOrderForPayment);
                  if (!calc.isOwnDelivery && calc.codAmount > 0) {
                    return (
                      <div className="flex justify-between pt-1.5 border-t border-[var(--color-border-subtle)]">
                        <span className="text-[var(--color-info-text)] font-semibold">Courier due ({calc.courierName}):</span>
                        <span className="font-bold text-[var(--color-info-text)] font-mono">৳ {calc.courierRemit.toLocaleString()}</span>
                      </div>
                    );
                  }
                  return null;
                })()}
              </div>

              <form onSubmit={handleRecordPaymentSubmit} className="mt-6 space-y-4 text-xs">
                <div>
                  <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Payment Amount (BDT)</label>
                  <input
                    type="number"
                    step="any"
                    min="0.01"
                    max={roundMoney2(selectedOrderForPayment.amountDue)}
                    disabled={isSubmitting}
                    placeholder={`Max ৳${roundMoney2(selectedOrderForPayment.amountDue)}`}
                    value={paymentAmount}
                    onChange={(e) => setPaymentAmount(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500 disabled:opacity-60"
                    required
                  />
                </div>

                <div>
                  <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Payment Method</label>
                  <select
                    value={paymentMethod}
                    disabled={isSubmitting}
                    onChange={(e: any) => setPaymentMethod(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 cursor-pointer disabled:opacity-60"
                  >
                    <option value="Cash">Cash</option>
                    <option value="bKash">bKash</option>
                    <option value="Nagad">Nagad</option>
                    <option value="Rocket">Rocket</option>
                    <option value="Bank">City Bank / Transfer</option>
                  </select>
                </div>

                {paymentMethod !== 'Cash' && (
                  <div>
                    <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">
                      Transaction ID / Ref (Duplicate Protected)
                    </label>
                    <input
                      type="text"
                      disabled={isSubmitting}
                      placeholder="e.g. BKASH TrxID or Bank Ref"
                      value={paymentRef}
                      onChange={(e) => setPaymentRef(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500 font-mono disabled:opacity-60"
                    />
                  </div>
                )}

                <div className="pt-4 flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={closePaymentModal}
                    className="sm-btn-press px-4 py-2 rounded-xl font-bold bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] border border-[var(--color-border-primary)] cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="sm-btn-press px-4 py-2 rounded-xl font-bold bg-gold-500 hover:bg-gold-400 text-[#0f172b] cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    {isSubmitting ? 'প্রক্রিয়াধীন…' : 'Save Settlement'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
        </SafeModalPortal>
      )}

      {/* Payment Details Modal */}
      {selectedOrderForDetails && (
        <SafeModalPortal
          isOpen={Boolean(selectedOrderForDetails)}
          onClose={() => setSelectedOrderForDetails(null)}
        >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-[var(--color-overlay)] backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setSelectedOrderForDetails(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sm-modal-enter sm-glass-card rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-[var(--color-border-subtle)]">
              <h3 className="text-base font-bold text-[var(--color-text-primary)]">Payment History Details</h3>
              <button onClick={() => setSelectedOrderForDetails(null)} className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer">
                <X size={18} />
              </button>
            </div>

            <div className="text-xs space-y-3">
              <div className="font-bold text-[var(--color-text-primary)]">{selectedOrderForDetails.customerName}</div>
              <div className="space-y-1">
                {selectedOrderForDetails.paymentHistory && selectedOrderForDetails.paymentHistory.length > 0 ? (
                  selectedOrderForDetails.paymentHistory.map((ph, idx) => (
                    <div key={idx} className="flex items-center justify-between p-2.5 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-border-primary)]">
                      <div>
                        <div className="font-bold text-[var(--color-text-primary)]">৳ {ph.amount.toLocaleString()} ({ph.label || ph.method})</div>
                        <div className="text-[10px] text-[var(--color-text-muted)]">{new Date(ph.date).toLocaleString()} by {ph.recordedBy || 'Operator'}</div>
                      </div>
                      {ph.isPreOrderAdvance ? (
                        <span className="px-2 py-0.5 text-[10px] font-bold rounded bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)]">
                          PO Advance
                        </span>
                      ) : (
                        <button
                          onClick={() => setDeletePaymentConfirm({
                            isOpen: true,
                            orderId: selectedOrderForDetails.id,
                            paymentIndex: idx,
                            amount: ph.amount,
                            method: ph.method,
                            date: ph.date
                          })}
                          className="p-1 text-[var(--color-danger-text)] hover:opacity-80 cursor-pointer"
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                    </div>
                  ))
                ) : (
                  <div className="text-[var(--color-text-muted)] italic">No partial payments recorded yet</div>
                )}
              </div>
            </div>
          </div>
        </div>
        </SafeModalPortal>
      )}

      {/* Delete Payment Confirm */}
      {deletePaymentConfirm && (
        <SafeModalPortal
          isOpen={Boolean(deletePaymentConfirm)}
          onClose={() => { if (!deletingPayment) setDeletePaymentConfirm(null); }}
          disableClose={deletingPayment}
        >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[90] bg-[var(--color-overlay)] backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => { if (!deletingPayment) setDeletePaymentConfirm(null); }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sm-modal-enter sm-glass-card rounded-2xl max-w-sm w-full p-6 shadow-2xl space-y-4"
          >
            <h3 className="text-base font-bold text-[var(--color-text-primary)]">Confirm Delete Payment</h3>
            <p className="text-xs text-[var(--color-text-muted)]">
              Delete payment of ৳{deletePaymentConfirm.amount.toLocaleString()} ({deletePaymentConfirm.method})? The due balance will be restored.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setDeletePaymentConfirm(null)}
                className="sm-btn-press px-4 py-2 rounded-xl text-xs font-bold bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border border-[var(--color-border-primary)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmDeletePayment}
                disabled={deletingPayment}
                className="sm-btn-press px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white cursor-pointer"
              >
                {deletingPayment ? 'Deleting...' : 'Delete Payment'}
              </button>
            </div>
          </div>
        </div>
        </SafeModalPortal>
      )}

    </div>
  );
}
