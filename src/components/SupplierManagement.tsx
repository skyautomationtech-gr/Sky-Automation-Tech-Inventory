import React, { useState, useEffect } from 'react';
import SafeModalPortal from './SafeModalPortal';
import { 
  Truck, 
  Search, 
  Plus, 
  Phone, 
  MapPin, 
  DollarSign, 
  Calendar, 
  FileText, 
  CreditCard, 
  ChevronRight, 
  X, 
  Edit3, 
  Trash2, 
  AlertCircle,
  CheckCircle2,
  Building2,
  Filter
} from 'lucide-react';
import type { QueryDocumentSnapshot, DocumentData } from '../firebase/meteredFirestore';
import { Supplier, SupplierPayment, StockLog, UserProfile, SubBrand, CompanySettings } from '../types';
import { 
  getSuppliersPage,
  getSuppliersSummaryAggregate,
  addSupplier, 
  updateSupplier, 
  deleteSupplier, 
  getSupplierPayments, 
  addSupplierPayment, 
  getStockLogsBySupplier 
} from '../firebase/db';
import { useVirtualRows } from '../hooks/useVirtualRows';
import {
  SHARED_ACCOUNTING_TAG,
  PARENT_COMPANY_NAME,
  getSellingSubBrands,
  formatBrandBadgeMeta,
  isLegacySatCode,
  isSharedAccountingTag,
  normalizeSubBrandCode,
} from '../utils/subBrands';
import { SubBrandBadge } from './PreOrders/PreOrderStatusBadge';
import { getDhakaIsoDate } from '../utils/dhakaDate';
import { AnimatedNumber, useDialog, useToast } from '../design-system';

interface SupplierManagementProps {
  user: UserProfile | null;
  rolePermissions: any;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
  globalBrandFilter?: string;
}

export default function SupplierManagement({
  user,
  rolePermissions,
  subBrands,
  companySettings,
  globalBrandFilter,
}: SupplierManagementProps) {
  const dialog = useDialog();
  const { showToast } = useToast();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [lastSupplierDoc, setLastSupplierDoc] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [hasMoreSuppliers, setHasMoreSuppliers] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [supplierSummary, setSupplierSummary] = useState<{
    totalCount: number;
    totalPurchases: number;
    totalOutstandingDue: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [subBrandFilter, setSubBrandFilter] = useState(() => {
    if (!globalBrandFilter || globalBrandFilter === 'ALL') return '';
    return globalBrandFilter;
  });

  React.useEffect(() => {
    if (!globalBrandFilter || globalBrandFilter === 'ALL') {
      setSubBrandFilter('');
    } else {
      setSubBrandFilter(globalBrandFilter);
    }
  }, [globalBrandFilter]);

  const activeSellingSubBrands = React.useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: false, companySettings }),
    [subBrands, companySettings]
  );
  const allSellingSubBrands = React.useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: true, companySettings }),
    [subBrands, companySettings]
  );

  // Selected supplier detail view
  const [selectedSupplier, setSelectedSupplier] = useState<Supplier | null>(null);
  const [supplierPayments, setSupplierPayments] = useState<SupplierPayment[]>([]);
  const [supplierStockLogs, setSupplierStockLogs] = useState<StockLog[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailTab, setDetailTab] = useState<'purchases' | 'payments'>('purchases');

  // Modals / Drawers
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);

  // Supplier Form State
  const [formData, setFormData] = useState({
    name: '',
    companyName: '',
    contactPerson: '',
    phone: '',
    email: '',
    address: '',
    supplierType: 'Distributor' as string,
    productCategory: 'Mobile Accessories' as string,
    paymentMethod: 'Cash' as string,
    openingBalance: '0',
    creditLimit: '',
    creditDays: '30',
    status: 'active' as 'active' | 'inactive',
    notes: '',
    logoUrl: '',
    subBrand: SHARED_ACCOUNTING_TAG as string,
    showBankInfo: false,
    bankName: '',
    accountNumber: '',
    accountName: '',
    branch: ''
  });

  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [paymentData, setPaymentData] = useState({
    amount: '',
    paymentMethod: 'Cash' as string,
    referenceNo: '',
    notes: '',
    date: getDhakaIsoDate()
  });

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const isSuperAdmin = user?.role === 'superadmin';
  const hasManagePermission = isSuperAdmin || (rolePermissions && (rolePermissions.canManageSuppliers || rolePermissions.all));

  useEffect(() => {
    fetchSuppliers();
  }, []);

  const fetchSuppliers = async () => {
    setLoading(true);
    try {
      const [pageRes, summaryRes] = await Promise.all([
        getSuppliersPage({ pageSize: 30 }),
        getSuppliersSummaryAggregate().catch(() => null),
      ]);
      setSuppliers(pageRes.items || []);
      setLastSupplierDoc(pageRes.lastDoc);
      setHasMoreSuppliers(pageRes.hasMore);
      if (summaryRes) setSupplierSummary(summaryRes);
    } catch (error) {
      console.error('Failed to fetch suppliers:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleLoadMoreSuppliers = async () => {
    if (!lastSupplierDoc || loadingMore) return;
    setLoadingMore(true);
    try {
      const pageRes = await getSuppliersPage({ pageSize: 30, cursor: lastSupplierDoc });
      setSuppliers((prev) => [...prev, ...(pageRes.items || [])]);
      setLastSupplierDoc(pageRes.lastDoc);
      setHasMoreSuppliers(pageRes.hasMore);
    } catch (error) {
      console.error('Failed to load more suppliers:', error);
    } finally {
      setLoadingMore(false);
    }
  };

  const handleOpenDetail = async (supplier: Supplier) => {
    setSelectedSupplier(supplier);
    setLoadingDetail(true);
    try {
      const [payments, logs] = await Promise.all([
        getSupplierPayments(supplier.id),
        getStockLogsBySupplier(supplier.name, 50)
      ]);
      setSupplierPayments(payments || []);
      setSupplierStockLogs(logs || []);
    } catch (err) {
      console.error('Failed to load supplier details:', err);
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleOpenAddModal = () => {
    setEditingSupplier(null);
    setFormData({
      name: '',
      companyName: '',
      contactPerson: '',
      phone: '',
      email: '',
      address: '',
      supplierType: 'Distributor',
      productCategory: 'Mobile Accessories',
      paymentMethod: 'Cash',
      openingBalance: '0',
      creditLimit: '',
      creditDays: '30',
      status: 'active',
      notes: '',
      logoUrl: '',
      subBrand: SHARED_ACCOUNTING_TAG,
      showBankInfo: false,
      bankName: '',
      accountNumber: '',
      accountName: '',
      branch: ''
    });
    setFormError(null);
    setIsAddModalOpen(true);
  };

  const handleOpenEditModal = (supplier: Supplier, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingSupplier(supplier);
    setFormData({
      name: supplier.name,
      companyName: supplier.companyName || '',
      contactPerson: supplier.contactPerson || '',
      phone: supplier.phone,
      email: supplier.email || '',
      address: supplier.address || '',
      supplierType: supplier.supplierType || 'Distributor',
      productCategory: typeof supplier.productCategory === 'string' ? supplier.productCategory : 'Mobile Accessories',
      paymentMethod: supplier.paymentMethod || 'Cash',
      openingBalance: supplier.openingBalance !== undefined ? String(supplier.openingBalance) : '0',
      creditLimit: supplier.creditLimit !== undefined && supplier.creditLimit !== 0 ? String(supplier.creditLimit) : '',
      creditDays: supplier.creditDays !== undefined ? String(supplier.creditDays) : '30',
      status: supplier.status || 'active',
      notes: supplier.notes || '',
      logoUrl: supplier.logoUrl || '',
      subBrand: !supplier.subBrand || supplier.subBrand === 'ALL' ? SHARED_ACCOUNTING_TAG : supplier.subBrand,
      showBankInfo: !!supplier.bankInfo?.bankName || !!supplier.bankInfo?.accountNumber,
      bankName: supplier.bankInfo?.bankName || '',
      accountNumber: supplier.bankInfo?.accountNumber || '',
      accountName: supplier.bankInfo?.accountName || '',
      branch: supplier.bankInfo?.branch || ''
    });
    setFormError(null);
    setIsAddModalOpen(true);
  };

  const handleDeleteSupplier = async (id: string, name: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const ok = await dialog.confirm({
      title: 'Delete Supplier',
      message: `Are you sure you want to delete supplier "${name}"?`,
      confirmLabel: 'Delete',
      variant: 'danger',
    });
    if (!ok) return;
    try {
      await deleteSupplier(id);
      if (selectedSupplier?.id === id) setSelectedSupplier(null);
      fetchSuppliers();
      showToast(`Supplier "${name}" deleted.`, 'success');
    } catch (err: any) {
      showToast(`Failed to delete supplier: ${err.message || 'Error occurred'}`, 'error');
    }
  };

  const handleSubmitSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.name.trim() || !formData.phone.trim()) {
      setFormError('Supplier Name and Mobile Number are required.');
      return;
    }

    const cleanPhone = formData.phone.replace(/\D/g, '');
    if (cleanPhone.length < 11 || !cleanPhone.startsWith('01')) {
      setFormError('Please enter a valid 11-digit Bangladesh mobile number (e.g. 01XXXXXXXXX).');
      return;
    }

    const openingBal = parseFloat(formData.openingBalance) || 0;
    const creditLim = formData.creditLimit ? parseFloat(formData.creditLimit) : 0;
    const credDays = formData.creditDays ? parseInt(formData.creditDays, 10) : 30;

    const bankInfoObj = (formData.bankName || formData.accountNumber || formData.accountName || formData.branch) ? {
      bankName: formData.bankName.trim(),
      accountNumber: formData.accountNumber.trim(),
      accountName: formData.accountName.trim(),
      branch: formData.branch.trim()
    } : undefined;

    setSubmitting(true);
    setFormError(null);
    try {
      if (editingSupplier) {
        await updateSupplier(editingSupplier.id, {
          name: formData.name.trim(),
          companyName: formData.companyName.trim(),
          contactPerson: formData.contactPerson.trim(),
          phone: formData.phone.trim(),
          email: formData.email.trim(),
          address: formData.address.trim(),
          supplierType: formData.supplierType,
          productCategory: formData.productCategory,
          paymentMethod: formData.paymentMethod,
          openingBalance: openingBal,
          creditLimit: creditLim,
          creditDays: credDays,
          bankInfo: bankInfoObj,
          status: formData.status,
          notes: formData.notes.trim(),
          logoUrl: formData.logoUrl.trim(),
          subBrand: formData.subBrand
        });
      } else {
        await addSupplier({
          name: formData.name.trim(),
          companyName: formData.companyName.trim(),
          contactPerson: formData.contactPerson.trim(),
          phone: formData.phone.trim(),
          email: formData.email.trim(),
          address: formData.address.trim(),
          supplierType: formData.supplierType,
          productCategory: formData.productCategory,
          paymentMethod: formData.paymentMethod,
          openingBalance: openingBal,
          creditLimit: creditLim,
          creditDays: credDays,
          bankInfo: bankInfoObj,
          status: formData.status,
          notes: formData.notes.trim(),
          logoUrl: formData.logoUrl.trim(),
          subBrand: formData.subBrand
        });
      }
      setIsAddModalOpen(false);
      fetchSuppliers();
    } catch (err: any) {
      setFormError(err.message || 'Failed to save supplier.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenPaymentModal = () => {
    setPaymentData({
      amount: '',
      paymentMethod: 'Cash',
      referenceNo: '',
      notes: '',
      date: getDhakaIsoDate()
    });
    setFormError(null);
    setIsPaymentModalOpen(true);
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSupplier) return;
    const pAmt = parseFloat(paymentData.amount);
    if (isNaN(pAmt) || pAmt <= 0) {
      setFormError('Please specify a valid payment amount.');
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      await addSupplierPayment({
        supplierId: selectedSupplier.id,
        amount: pAmt,
        paymentMethod: paymentData.paymentMethod,
        referenceNo: paymentData.referenceNo.trim(),
        notes: paymentData.notes.trim(),
        date: paymentData.date,
        recordedBy: user?.name || user?.email || 'Operator'
      });

      setIsPaymentModalOpen(false);
      handleOpenDetail(selectedSupplier);
      fetchSuppliers();
    } catch (err: any) {
      setFormError(err.message || 'Failed to record supplier payment.');
    } finally {
      setSubmitting(false);
    }
  };

  // Filtered suppliers
  const filteredSuppliers = suppliers.filter(s => {
    const q = searchQuery.toLowerCase().trim();
    const matchQ = !q || 
      s.name.toLowerCase().includes(q) || 
      (s.companyName || '').toLowerCase().includes(q) ||
      s.phone.includes(q) ||
      (s.address || '').toLowerCase().includes(q);

    let matchSubBrand = true;
    if (subBrandFilter) {
      const upper = subBrandFilter.toUpperCase();
      if (upper === 'LEGACY_SAT' || upper === 'SAT') {
        matchSubBrand = isLegacySatCode(s.subBrand);
      } else if (upper === 'SHARED' || subBrandFilter === SHARED_ACCOUNTING_TAG) {
        matchSubBrand = !s.subBrand || s.subBrand === 'ALL' || isSharedAccountingTag(s.subBrand);
      } else {
        matchSubBrand =
          normalizeSubBrandCode(s.subBrand) === normalizeSubBrandCode(subBrandFilter) ||
          !s.subBrand ||
          s.subBrand === 'ALL' ||
          isSharedAccountingTag(s.subBrand);
      }
    }
    const matchStatus = statusFilter === 'all' || s.status === statusFilter;

    return matchQ && matchSubBrand && matchStatus;
  });

  const totalSuppliersCount =
    supplierSummary && (supplierSummary.totalCount > 0 || hasMoreSuppliers)
      ? supplierSummary.totalCount
      : suppliers.length;
  const totalPurchasesSum =
    supplierSummary && (supplierSummary.totalCount > 0 || hasMoreSuppliers)
      ? supplierSummary.totalPurchases
      : suppliers.reduce((s, sup) => s + (sup.totalPurchases || 0), 0);
  const totalOutstandingDueSum =
    supplierSummary && (supplierSummary.totalCount > 0 || hasMoreSuppliers)
      ? supplierSummary.totalOutstandingDue
      : suppliers.reduce((s, sup) => s + (sup.outstandingDue || 0), 0);

  const vSuppliers = useVirtualRows({
    itemCount: filteredSuppliers.length,
    rowHeight: 52,
    overscan: 8,
    threshold: 80,
  });
  const visibleSuppliers = vSuppliers.isVirtualized
    ? filteredSuppliers.slice(vSuppliers.startIndex, vSuppliers.endIndex)
    : filteredSuppliers;

  return (
    <div className="sm-page-enter space-y-5 w-full max-w-[1920px] mx-auto pb-10">

      {/* Page Header */}
      <div className="sm-glass-card flex flex-col lg:flex-row lg:items-center justify-between gap-4 rounded-2xl p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-gold-500/15 border border-gold-500/30 text-gold-400 flex items-center justify-center shrink-0">
            <Truck size={20} />
          </div>
          <div>
            <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-gold-400">
              Vendor Network & Payables
            </span>
            <h1 className="text-lg sm:text-xl font-black text-[var(--color-text-primary)] tracking-tight">
              Supplier Directory & Vendor Ledger
            </h1>
            <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
              Manage wholesale product suppliers, track purchase stock-ins, and settle vendor balances.
            </p>
          </div>
        </div>

        {hasManagePermission && (
          <button
            onClick={handleOpenAddModal}
            className="sm-btn-press inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg text-xs font-extrabold rounded-xl shadow-sm cursor-pointer shrink-0"
          >
            <Plus size={15} />
            Add New Supplier
          </button>
        )}
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
        <div
          className="sm-glass-card sm-stagger-item rounded-2xl p-4 flex items-center justify-between"
          style={{ '--sm-delay': '0ms' } as React.CSSProperties}
        >
          <div>
            <span className="text-[11px] font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
              Total Registered Vendors
            </span>
            <div className="text-2xl font-black text-[var(--color-text-primary)] mt-1 font-mono tabular-nums">
              <AnimatedNumber value={totalSuppliersCount} />
            </div>
          </div>
          <div className="w-9 h-9 rounded-xl bg-[var(--color-info-bg)] border border-[var(--color-info-border)] text-[var(--color-info-text)] flex items-center justify-center shrink-0">
            <Building2 size={17} />
          </div>
        </div>

        {isSuperAdmin ? (
          <>
            <div
              className="sm-glass-card sm-stagger-item rounded-2xl p-4 flex items-center justify-between"
              style={{ '--sm-delay': '40ms' } as React.CSSProperties}
            >
              <div>
                <span className="text-[11px] font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
                  Total Volume Purchased
                </span>
                <div className="text-2xl font-black text-[var(--color-text-primary)] mt-1 font-mono tabular-nums">
                  <AnimatedNumber value={totalPurchasesSum} prefix="৳ " locale="en-BD" />
                </div>
              </div>
              <div className="w-9 h-9 rounded-xl bg-gold-500/15 border border-gold-500/30 text-gold-400 flex items-center justify-center shrink-0">
                <DollarSign size={17} />
              </div>
            </div>

            <div
              className={`sm-glass-card sm-stagger-item rounded-2xl p-4 flex items-center justify-between transition-all ${
                totalOutstandingDueSum > 0
                  ? 'border-[var(--color-danger-border)] shadow-[0_0_26px_-8px_rgba(244,63,94,0.34)]'
                  : ''
              }`}
              style={{ '--sm-delay': '80ms' } as React.CSSProperties}
            >
              <div>
                <span className={`text-[11px] font-semibold uppercase tracking-wider ${
                  totalOutstandingDueSum > 0 ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-text-muted)]'
                }`}>
                  Total Vendor Dues Owed
                </span>
                <div className={`text-2xl font-black mt-1 font-mono tabular-nums ${
                  totalOutstandingDueSum > 0 ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-success-text)]'
                }`}>
                  <AnimatedNumber value={totalOutstandingDueSum} prefix="৳ " locale="en-BD" />
                </div>
              </div>
              <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
                totalOutstandingDueSum > 0
                  ? 'bg-[var(--color-danger-bg)] border-[var(--color-danger-border)] text-[var(--color-danger-text)]'
                  : 'bg-[var(--color-success-bg)] border-[var(--color-success-border)] text-[var(--color-success-text)]'
              }`}>
                <CreditCard size={17} />
              </div>
            </div>
          </>
        ) : (
          <div
            className="md:col-span-2 sm-glass-card sm-stagger-item rounded-2xl p-4 text-xs text-[var(--color-text-muted)] italic flex items-center gap-2.5"
            style={{ '--sm-delay': '40ms' } as React.CSSProperties}
          >
            <AlertCircle size={15} className="text-gold-400 shrink-0" />
            <span>Financial ledger summaries are restricted to Super Admin role only.</span>
          </div>
        )}
      </div>

      {/* Table & Filter Container */}
      <div className="sm-glass-card rounded-2xl p-4 sm:p-5 min-h-[460px] space-y-4">

        {/* Search & Filter Controls */}
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
          <div className="relative w-full md:w-80">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" size={14} />
            <input
              type="text"
              placeholder="Search by vendor name, company, phone..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-8 py-2 text-xs rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500 transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2.5 w-full md:w-auto">
            <div className="relative flex-1 md:flex-initial">
              <Filter size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] pointer-events-none" />
              <select
                value={subBrandFilter}
                onChange={(e) => setSubBrandFilter(e.target.value)}
                className="w-full md:w-auto pl-8 pr-3 py-2 text-xs font-semibold rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 cursor-pointer"
              >
                <option value="">All Suppliers</option>
                <option value={SHARED_ACCOUNTING_TAG}>Parent / Shared ({PARENT_COMPANY_NAME})</option>
                {allSellingSubBrands.map((sb) => (
                  <option key={sb.shortCode} value={sb.shortCode}>
                    {sb.name} ({sb.shortCode})
                  </option>
                ))}
                <option value="LEGACY_SAT">Legacy (SAT)</option>
              </select>
            </div>
          </div>
        </div>

        {/* Loading Skeleton */}
        {loading ? (
          <div className="space-y-2.5 py-2">
            {[0, 1, 2, 3, 4].map((idx) => (
              <div key={idx} className="sm-skeleton h-12 rounded-xl border border-[var(--color-border-subtle)]" />
            ))}
          </div>
        ) : visibleSuppliers.length === 0 ? (
          <div className="py-14 text-center flex flex-col items-center justify-center space-y-2.5">
            <div className="w-12 h-12 rounded-2xl bg-[var(--color-surface-muted)]/60 border border-[var(--color-border-subtle)] flex items-center justify-center text-[var(--color-text-muted)]">
              <Truck size={22} />
            </div>
            <div>
              <p className="text-sm font-bold text-[var(--color-text-primary)]">No suppliers found</p>
              <p className="text-xs text-[var(--color-text-muted)] mt-0.5 max-w-xs mx-auto">
                {searchQuery || subBrandFilter
                  ? 'Try clearing your search or sub-brand filter.'
                  : 'Register a vendor or wholesaler to start tracking purchases and balances.'}
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* Mobile Compact Cards */}
            <div className="block md:hidden space-y-2.5">
              {filteredSuppliers.map((supplier, idx) => {
                const due = supplier.outstandingDue || 0;
                const hasDue = due > 0;
                return (
                  <div
                    key={supplier.id}
                    onClick={() => handleOpenDetail(supplier)}
                    style={{ '--sm-delay': `${Math.min(idx, 10) * 26}ms` } as React.CSSProperties}
                    className={`sm-stagger-item rounded-xl p-3.5 bg-[var(--color-surface-muted)]/35 border cursor-pointer transition-all space-y-2.5 ${
                      hasDue
                        ? 'border-[var(--color-warning-border)] shadow-[0_0_20px_-8px_rgba(245,158,11,0.38)]'
                        : 'border-[var(--color-border-subtle)] hover:border-[var(--color-border-primary)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-[var(--color-text-primary)] text-xs truncate">
                            {supplier.name}
                          </span>
                          {hasDue && (
                            <span className="w-2 h-2 rounded-full bg-[var(--color-warning-text)] shadow-[0_0_8px_rgba(251,191,36,0.75)] shrink-0" />
                          )}
                        </div>
                        <p className="text-[11px] text-[var(--color-text-muted)] truncate mt-0.5">
                          {supplier.companyName || supplier.contactPerson || 'N/A'}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <button
                          onClick={(e) => handleOpenEditModal(supplier, e)}
                          className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-gold-400 hover:bg-[var(--color-surface-card-hover)] cursor-pointer transition-colors"
                          title="Edit"
                        >
                          <Edit3 size={14} />
                        </button>
                        <button
                          onClick={(e) => handleDeleteSupplier(supplier.id, supplier.name, e)}
                          className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)] cursor-pointer transition-colors"
                          title="Delete"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-mono text-[var(--color-text-secondary)] flex items-center gap-1">
                        <Phone size={11} className="text-[var(--color-text-muted)]" />
                        {supplier.phone}
                      </span>
                      <SubBrandBadge
                        subBrand={!supplier.subBrand || supplier.subBrand === 'ALL' ? SHARED_ACCOUNTING_TAG : supplier.subBrand}
                        subBrands={subBrands}
                      />
                    </div>

                    {isSuperAdmin && (
                      <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[var(--color-border-subtle)] text-[11px]">
                        <div>
                          <span className="text-[var(--color-text-muted)] block text-[10px]">Purchases</span>
                          <span className="font-mono font-bold text-[var(--color-text-primary)] tabular-nums">
                            ৳ {(supplier.totalPurchases || 0).toLocaleString('en-BD')}
                          </span>
                        </div>
                        <div className="text-right">
                          <span className="text-[var(--color-text-muted)] block text-[10px]">Balance Due</span>
                          <span className={`font-mono font-black tabular-nums ${
                            hasDue ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-success-text)]'
                          }`}>
                            ৳ {due.toLocaleString('en-BD')}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Desktop Data Table */}
            <div
              ref={vSuppliers.containerRef}
              onScroll={vSuppliers.onScroll}
              className={`hidden md:block overflow-x-auto rounded-xl border border-[var(--color-border-subtle)] ${vSuppliers.isVirtualized ? 'max-h-[600px] overflow-y-auto' : ''}`}
            >
              <table className="w-full text-left text-xs border-collapse">
                <thead className="sticky top-0 z-10 bg-[var(--color-table-header-bg)]/95 backdrop-blur-md">
                  <tr className="border-b border-[var(--color-border-subtle)] text-[11px] uppercase tracking-wider text-[var(--color-table-header-text)] font-bold">
                    <th className="py-3 pl-4 pr-2">Vendor Name</th>
                    <th className="py-3 px-2">Company / Contact</th>
                    <th className="py-3 px-2">Mobile Number</th>
                    <th className="py-3 px-2">Sub-Brand</th>
                    {isSuperAdmin && <th className="py-3 px-2 text-right">Total Purchases</th>}
                    {isSuperAdmin && <th className="py-3 px-2 text-right">Balance Due</th>}
                    <th className="py-3 px-3 text-center">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--color-border-subtle)]">
                  {vSuppliers.isVirtualized && vSuppliers.topSpacerPx > 0 && (
                    <tr>
                      <td colSpan={7} style={{ height: `${vSuppliers.topSpacerPx}px`, padding: 0, border: 0 }} />
                    </tr>
                  )}
                  {visibleSuppliers.map((supplier, idx) => {
                    const due = supplier.outstandingDue || 0;
                    const hasDue = due > 0;
                    return (
                      <tr
                        key={supplier.id}
                        onClick={() => handleOpenDetail(supplier)}
                        style={!vSuppliers.isVirtualized ? ({ '--sm-delay': `${Math.min(idx, 10) * 24}ms` } as React.CSSProperties) : undefined}
                        className={`${!vSuppliers.isVirtualized ? 'sm-stagger-item ' : ''}hover:bg-[var(--color-table-row-hover)] cursor-pointer transition-colors ${
                          hasDue ? 'bg-[var(--color-warning-bg)]/25' : ''
                        }`}
                      >
                        <td className="py-2.5 pl-4 pr-2 font-bold text-[var(--color-text-primary)]">
                          <div className="flex items-center gap-2">
                            {hasDue && (
                              <span
                                title="Outstanding Balance Due"
                                className="w-1.5 h-1.5 rounded-full bg-[var(--color-warning-text)] shadow-[0_0_8px_rgba(251,191,36,0.75)] shrink-0"
                              />
                            )}
                            <span>{supplier.name}</span>
                          </div>
                        </td>
                        <td className="py-2.5 px-2 text-[var(--color-text-secondary)]">
                          {supplier.companyName || supplier.contactPerson || 'N/A'}
                        </td>
                        <td className="py-2.5 px-2 font-mono text-[var(--color-text-secondary)]">
                          {supplier.phone}
                        </td>
                        <td className="py-2.5 px-2">
                          <SubBrandBadge
                            subBrand={!supplier.subBrand || supplier.subBrand === 'ALL' ? SHARED_ACCOUNTING_TAG : supplier.subBrand}
                            subBrands={subBrands}
                          />
                        </td>
                        {isSuperAdmin && (
                          <td className="py-2.5 px-2 text-right font-bold text-[var(--color-text-primary)] font-mono tabular-nums">
                            ৳ {(supplier.totalPurchases || 0).toLocaleString('en-BD')}
                          </td>
                        )}
                        {isSuperAdmin && (
                          <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                            {hasDue ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md font-black bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] shadow-[0_0_12px_-3px_rgba(244,63,94,0.35)]">
                                ৳ {due.toLocaleString('en-BD')}
                              </span>
                            ) : (
                              <span className="font-bold text-[var(--color-success-text)]">
                                ৳ 0
                              </span>
                            )}
                          </td>
                        )}
                        <td className="py-2.5 px-3 text-center">
                          <div className="flex items-center justify-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                            <button
                              onClick={(e) => handleOpenEditModal(supplier, e)}
                              className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-gold-400 hover:bg-[var(--color-surface-card-hover)] cursor-pointer transition-colors"
                              title="Edit supplier"
                            >
                              <Edit3 size={14} />
                            </button>
                            <button
                              onClick={(e) => handleDeleteSupplier(supplier.id, supplier.name, e)}
                              className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)] cursor-pointer transition-colors"
                              title="Delete supplier"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {vSuppliers.isVirtualized && vSuppliers.bottomSpacerPx > 0 && (
                    <tr>
                      <td colSpan={7} style={{ height: `${vSuppliers.bottomSpacerPx}px`, padding: 0, border: 0 }} />
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}

        {(suppliers.length > 0 || hasMoreSuppliers) && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--color-border-subtle)] text-xs text-[var(--color-text-muted)]">
            <span className="font-mono">
              Loaded {suppliers.length}
              {totalSuppliersCount > suppliers.length ? ` of ${totalSuppliersCount}` : ''} suppliers
            </span>
            {hasMoreSuppliers && (
              <button
                type="button"
                disabled={loadingMore}
                onClick={handleLoadMoreSuppliers}
                className="sm-btn-press px-3 py-1.5 rounded-xl bg-gold-500/15 hover:bg-gold-500/25 border border-gold-500/35 text-gold-400 font-bold cursor-pointer disabled:opacity-50"
              >
                {loadingMore ? 'Loading...' : 'Load More (+100)'}
              </button>
            )}
          </div>
        )}

      </div>

      {/* Supplier Detail Slide-Over Drawer */}
      {selectedSupplier && (
        <SafeModalPortal
          isOpen={Boolean(selectedSupplier)}
          onClose={() => setSelectedSupplier(null)}
        >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-[var(--color-overlay)] backdrop-blur-xs flex justify-end animate-fade-in"
          onClick={() => setSelectedSupplier(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="animate-slideInRight bg-[var(--color-surface-card)]/96 backdrop-blur-xl border-l border-[var(--color-border-primary)] w-full max-w-xl h-full p-5 sm:p-6 overflow-y-auto shadow-[var(--shadow-dropdown)] flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between pb-4 border-b border-[var(--color-border-subtle)]">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-gold-500/15 border border-gold-500/35 text-gold-400 font-black flex items-center justify-center font-mono text-sm shrink-0">
                    {selectedSupplier.name.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-base font-bold text-[var(--color-text-primary)] truncate">{selectedSupplier.name}</h3>
                    <p className="text-xs text-[var(--color-text-muted)] font-mono mt-0.5 truncate">
                      {selectedSupplier.phone} |{' '}
                      {formatBrandBadgeMeta(
                        !selectedSupplier.subBrand || selectedSupplier.subBrand === 'ALL'
                          ? SHARED_ACCOUNTING_TAG
                          : selectedSupplier.subBrand,
                        subBrands,
                        companySettings
                      ).label}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setSelectedSupplier(null)}
                  className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] cursor-pointer transition-colors"
                >
                  <X size={18} />
                </button>
              </div>

              {(selectedSupplier.companyName || selectedSupplier.address) && (
                <div className="mt-3 flex flex-wrap gap-3 text-[11px] text-[var(--color-text-secondary)]">
                  {selectedSupplier.companyName && (
                    <span className="inline-flex items-center gap-1">
                      <Building2 size={12} className="text-gold-400" />
                      {selectedSupplier.companyName}
                    </span>
                  )}
                  {selectedSupplier.address && (
                    <span className="inline-flex items-center gap-1">
                      <MapPin size={12} className="text-[var(--color-text-muted)]" />
                      {selectedSupplier.address}
                    </span>
                  )}
                </div>
              )}

              {/* Financial Balance Summary */}
              {isSuperAdmin && (
                <div className="mt-4 grid grid-cols-3 gap-2.5 text-center text-xs">
                  <div className="p-3 rounded-xl bg-[var(--color-surface-muted)]/45 border border-[var(--color-border-subtle)]">
                    <span className="text-[var(--color-text-muted)] block text-[10px] uppercase tracking-wider font-semibold">Purchased</span>
                    <span className="font-bold text-[var(--color-text-primary)] font-mono text-sm mt-0.5 block">
                      <AnimatedNumber value={selectedSupplier.totalPurchases || 0} prefix="৳" />
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-[var(--color-success-bg)]/50 border border-[var(--color-success-border)]">
                    <span className="text-[var(--color-success-text)] block text-[10px] uppercase tracking-wider font-semibold">Total Paid</span>
                    <span className="font-bold text-[var(--color-success-text)] font-mono text-sm mt-0.5 block">
                      <AnimatedNumber value={selectedSupplier.totalPaid || 0} prefix="৳" />
                    </span>
                  </div>
                  <div className={`p-3 rounded-xl border ${
                    (selectedSupplier.outstandingDue || 0) > 0
                      ? 'bg-[var(--color-danger-bg)]/65 border-[var(--color-danger-border)] shadow-[0_0_18px_-6px_rgba(244,63,94,0.45)]'
                      : 'bg-[var(--color-surface-muted)]/45 border-[var(--color-border-subtle)]'
                  }`}>
                    <span className={`block text-[10px] uppercase tracking-wider font-semibold ${
                      (selectedSupplier.outstandingDue || 0) > 0 ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-text-muted)]'
                    }`}>
                      Balance Due
                    </span>
                    <span className={`font-black font-mono text-sm mt-0.5 block ${
                      (selectedSupplier.outstandingDue || 0) > 0 ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-success-text)]'
                    }`}>
                      <AnimatedNumber value={selectedSupplier.outstandingDue || 0} prefix="৳" />
                    </span>
                  </div>
                </div>
              )}

              {/* Action Button */}
              {isSuperAdmin && hasManagePermission && (
                <button
                  onClick={handleOpenPaymentModal}
                  className="sm-btn-press w-full mt-4 py-2.5 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-extrabold text-xs rounded-xl shadow-sm cursor-pointer"
                >
                  + Record Supplier Payment
                </button>
              )}

              {/* Detail Tabs */}
              <div className="mt-5 flex border-b border-[var(--color-border-subtle)] gap-5 text-xs">
                <button
                  onClick={() => setDetailTab('purchases')}
                  className={`pb-2.5 font-bold border-b-2 transition-colors cursor-pointer ${
                    detailTab === 'purchases'
                      ? 'border-gold-500 text-gold-400'
                      : 'border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  Stock In History ({supplierStockLogs.length})
                </button>
                <button
                  onClick={() => setDetailTab('payments')}
                  className={`pb-2.5 font-bold border-b-2 transition-colors cursor-pointer ${
                    detailTab === 'payments'
                      ? 'border-gold-500 text-gold-400'
                      : 'border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  Payments ({supplierPayments.length})
                </button>
              </div>

              {/* Tab Data */}
              <div className="mt-4 space-y-2 text-xs">
                {loadingDetail ? (
                  <div className="space-y-2">
                    <div className="sm-skeleton h-12 rounded-xl" />
                    <div className="sm-skeleton h-12 rounded-xl" />
                    <div className="sm-skeleton h-12 rounded-xl" />
                  </div>
                ) : detailTab === 'purchases' ? (
                  supplierStockLogs.length === 0 ? (
                    <div className="p-6 text-center rounded-xl border border-dashed border-[var(--color-border-primary)] text-[var(--color-text-muted)] italic">
                      No stock-in records found for this vendor.
                    </div>
                  ) : (
                    supplierStockLogs.map(log => (
                      <div key={log.id} className="p-3 rounded-xl bg-[var(--color-surface-muted)]/40 border border-[var(--color-border-subtle)] flex justify-between items-center gap-2">
                        <div className="min-w-0">
                          <div className="font-bold text-[var(--color-text-primary)] truncate">{log.productName}</div>
                          <div className="text-[10.5px] text-[var(--color-text-muted)] mt-0.5 font-mono">
                            {new Date(log.timestamp).toLocaleDateString()} | Qty: +{log.qty}
                          </div>
                        </div>
                        {log.purchasePrice && (
                          <div className="font-mono font-bold text-gold-400 shrink-0 tabular-nums">
                            ৳{(log.purchasePrice * log.qty).toLocaleString()}
                          </div>
                        )}
                      </div>
                    ))
                  )
                ) : supplierPayments.length === 0 ? (
                  <div className="p-6 text-center rounded-xl border border-dashed border-[var(--color-border-primary)] text-[var(--color-text-muted)] italic">
                    No vendor payments recorded yet.
                  </div>
                ) : (
                  supplierPayments.map(pmt => (
                    <div key={pmt.id} className="p-3 rounded-xl bg-[var(--color-surface-muted)]/40 border border-[var(--color-border-subtle)] flex justify-between items-center gap-2">
                      <div>
                        <div className="font-bold text-[var(--color-text-primary)] font-mono">
                          ৳{pmt.amount.toLocaleString()} <span className="text-[var(--color-text-secondary)] font-sans font-medium">({pmt.paymentMethod})</span>
                        </div>
                        <div className="text-[10.5px] text-[var(--color-text-muted)] mt-0.5">
                          {pmt.date} | By: {pmt.recordedBy}
                        </div>
                      </div>
                      <span className="px-2 py-0.5 rounded-md bg-[var(--color-success-bg)] border border-[var(--color-success-border)] text-[var(--color-success-text)] font-bold text-[10px]">
                        Paid
                      </span>
                    </div>
                  ))
                )}
              </div>

            </div>
          </div>
        </div>
        </SafeModalPortal>
      )}

      {/* Add / Edit Supplier Modal */}
      {isAddModalOpen && (
        <SafeModalPortal
          isOpen={isAddModalOpen}
          onClose={() => { if (!submitting) setIsAddModalOpen(false); }}
          disableClose={submitting}
        >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[90] bg-[var(--color-overlay)] backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in"
          onClick={() => { if (!submitting) setIsAddModalOpen(false); }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sm-glass-card sm-modal-enter border border-[var(--color-border-primary)] rounded-2xl max-w-lg w-full p-5 sm:p-6 shadow-[var(--shadow-dropdown)] space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between pb-3 border-b border-[var(--color-border-subtle)]">
              <h3 className="text-base font-bold text-[var(--color-text-primary)] flex items-center gap-2">
                <Truck size={16} className="text-gold-400" />
                {editingSupplier ? 'Edit Supplier Record' : 'Register New Vendor / Supplier'}
              </h3>
              <button
                onClick={() => setIsAddModalOpen(false)}
                className="p-1 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] cursor-pointer transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            {formError && (
              <div className="p-3 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] text-xs font-semibold flex items-center gap-2">
                <AlertCircle size={14} className="shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            <form onSubmit={handleSubmitSupplier} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Supplier / Vendor Name *</label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
                  required
                />
              </div>

              <div>
                <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Mobile Phone Number *</label>
                <input
                  type="text"
                  placeholder="01XXXXXXXXX"
                  value={formData.phone}
                  onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] font-mono placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Company / Store</label>
                  <input
                    type="text"
                    value={formData.companyName}
                    onChange={(e) => setFormData({ ...formData, companyName: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Importer / Sub-Brand Scope</label>
                  <select
                    value={formData.subBrand}
                    onChange={(e) => setFormData({ ...formData, subBrand: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 cursor-pointer"
                  >
                    <option value={SHARED_ACCOUNTING_TAG}>Parent / Shared (All Selling Brands)</option>
                    {activeSellingSubBrands.map((sb) => (
                      <option key={sb.shortCode} value={sb.shortCode}>
                        {sb.name} ({sb.shortCode})
                      </option>
                    ))}
                    {isLegacySatCode(formData.subBrand) && (
                      <option value="SAT" disabled>Legacy (SAT) — select Shared or a selling brand</option>
                    )}
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Address</label>
                <input
                  type="text"
                  value={formData.address}
                  onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
                />
              </div>

              <div className="pt-3 border-t border-[var(--color-border-subtle)] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  className="sm-btn-press px-4 py-2 rounded-xl font-bold bg-[var(--color-surface-card-hover)] hover:bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-[var(--color-text-primary)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="sm-btn-press px-4 py-2 rounded-xl font-extrabold bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg cursor-pointer disabled:opacity-50"
                >
                  {submitting ? 'Saving...' : 'Save Vendor'}
                </button>
              </div>
            </form>
          </div>
        </div>
        </SafeModalPortal>
      )}

      {/* Record Payment Modal */}
      {isPaymentModalOpen && selectedSupplier && (
        <SafeModalPortal
          isOpen={Boolean(isPaymentModalOpen && selectedSupplier)}
          onClose={() => { if (!submitting) setIsPaymentModalOpen(false); }}
          disableClose={submitting}
        >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[95] bg-[var(--color-overlay)] backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in"
          onClick={() => { if (!submitting) setIsPaymentModalOpen(false); }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sm-glass-card sm-modal-enter border border-[var(--color-border-primary)] rounded-2xl max-w-md w-full p-5 sm:p-6 shadow-[var(--shadow-dropdown)] space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-[var(--color-border-subtle)]">
              <h3 className="text-base font-bold text-[var(--color-text-primary)] flex items-center gap-2">
                <CreditCard size={16} className="text-gold-400" />
                Record Vendor Payment
              </h3>
              <button
                onClick={() => setIsPaymentModalOpen(false)}
                className="p-1 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] cursor-pointer transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            {formError && (
              <div className="p-3 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] text-xs font-semibold flex items-center gap-2">
                <AlertCircle size={14} className="shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            <form onSubmit={handleSubmitPayment} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Payment Amount (BDT) *</label>
                <input
                  type="number"
                  placeholder="0.00"
                  value={paymentData.amount}
                  onChange={(e) => setPaymentData({ ...paymentData, amount: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] font-mono placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
                  required
                />
              </div>

              <div>
                <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Payment Method</label>
                <select
                  value={paymentData.paymentMethod}
                  onChange={(e: any) => setPaymentData({ ...paymentData, paymentMethod: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 cursor-pointer"
                >
                  <option value="Cash">Cash</option>
                  <option value="bKash">bKash</option>
                  <option value="Nagad">Nagad</option>
                  <option value="Bank">Bank Transfer</option>
                </select>
              </div>

              <div className="pt-3 border-t border-[var(--color-border-subtle)] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsPaymentModalOpen(false)}
                  className="sm-btn-press px-4 py-2 rounded-xl font-bold bg-[var(--color-surface-card-hover)] hover:bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-[var(--color-text-primary)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="sm-btn-press px-4 py-2 rounded-xl font-extrabold bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg cursor-pointer disabled:opacity-50"
                >
                  {submitting ? 'Recording...' : 'Record Payment'}
                </button>
              </div>
            </form>
          </div>
        </div>
        </SafeModalPortal>
      )}

    </div>
  );
}
