import React, { useState, useEffect, useMemo } from 'react';
import SafeModalPortal from './SafeModalPortal';
import { 
  Search, 
  UserPlus, 
  ArrowUpDown, 
  User, 
  Phone, 
  MapPin, 
  FileText, 
  TrendingUp, 
  ShoppingBag, 
  Calendar,
  X,
  Edit,
  Eye,
  AlertCircle,
  CheckCircle2,
  Trash2,
  Copy,
  Plane,
  MessageCircle,
  ExternalLink
} from 'lucide-react';
import type { QueryDocumentSnapshot, DocumentData } from '../firebase/meteredFirestore';
import { CompanySettings, Customer, Order, PreOrder, SubBrand, UserProfile } from '../types';
import { 
  getCustomersPage,
  getCollectionCount,
  addCustomer, 
  updateCustomer, 
  deleteCustomer, 
  getOrdersByCustomer,
  localStore
} from '../firebase/db';
import { useVirtualRows } from '../hooks/useVirtualRows';
import { getPreOrdersByCustomer } from '../firebase/preOrderDb';
import { formatBDT, formatPreOrderProductLabel, normalizeBdPhone } from '../preOrders/constants';
import {
  formatBrandBadgeMeta,
  getSellingSubBrands,
  getUserAllowedSubBrandIds,
  isLegacySatCode,
  matchesGlobalBrandFilter,
  normalizeSubBrandCode,
} from '../utils/subBrands';
import { AnimatedNumber } from '../design-system';

interface CustomerManagementProps {
  user: UserProfile | null;
  initialCustomerId?: string | null;
  clearInitialCustomerId?: () => void;
  onOpenPreOrder?: (preOrderId: string) => void;
  subBrands?: SubBrand[];
  globalBrandFilter?: string;
  companySettings?: CompanySettings | null;
}

export default function CustomerManagement({ 
  user, 
  initialCustomerId,
  clearInitialCustomerId,
  onOpenPreOrder,
  subBrands,
  globalBrandFilter = 'ALL',
  companySettings
}: CustomerManagementProps) {
  // Initialize immediately from cache to prevent layout jumps
  const [customers, setCustomers] = useState<Customer[]>(() => localStore.get<Customer[]>('customers') || []);
  const [customerOrders, setCustomerOrders] = useState<Order[]>([]);
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [loading, setLoading] = useState<boolean>(() => {
    const cached = localStore.get<Customer[]>('customers');
    return !(cached && cached.length > 0);
  });
  const [lastCustomerDoc, setLastCustomerDoc] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [totalCustomersCount, setTotalCustomersCount] = useState<number>(0);
  const [hasMoreCustomers, setHasMoreCustomers] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSizeChoice, setPageSizeChoice] = useState<'25' | '100' | 'all'>('25');
  const pageSize = pageSizeChoice === 'all' ? Math.max(25, customers.length) : Number(pageSizeChoice);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [copiedPhone, setCopiedPhone] = useState<string | null>(null);

  // Filters, Search & Sort states
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedSubBrandFilter, setSelectedSubBrandFilter] = useState('');
  const [sortBy, setSortBy] = useState<'createdAt' | 'name' | 'totalOrders' | 'lifetimeValue'>('createdAt');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

  // Modal / Form states
  const [showAddModal, setShowAddModal] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [customerDetailTab, setCustomerDetailTab] = useState<'orders' | 'preorders'>('orders');
  const [customerPreOrders, setCustomerPreOrders] = useState<PreOrder[]>([]);
  const [preOrdersLoadedForId, setPreOrdersLoadedForId] = useState<string | null>(null);
  const [loadingPreOrders, setLoadingPreOrders] = useState(false);
  const [showEditForm, setShowEditForm] = useState(false);
  const [customerToDelete, setCustomerToDelete] = useState<Customer | null>(null);

  // Form Fields
  const [formName, setFormName] = useState('');
  const [formPhone, setFormPhone] = useState('');
  const [formAddress, setFormAddress] = useState('');
  const [formSubBrand, setFormSubBrand] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const isSuperAdmin = user?.role === 'superadmin' || (user?.role as string) === 'super_admin';
  const isAdminOrSuper = isSuperAdmin || user?.role === 'admin';
  const hasManageOrders = isSuperAdmin || 
    (user?.permissionOverrides?.manageOrders === true) || 
    (user?.permissionOverrides?.manageOrders !== false && user?.role === 'admin');

  const activeSellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: false, companySettings }),
    [subBrands, companySettings]
  );
  const allSellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: true, companySettings }),
    [subBrands, companySettings]
  );
  const allowedBrandIds = useMemo(
    () => getUserAllowedSubBrandIds(user, subBrands, { includeInactive: true, companySettings }),
    [user, subBrands, companySettings]
  );
  const activeAllowedBrands = useMemo(
    () => activeSellingSubBrands.filter((sb) => allowedBrandIds.includes(sb.shortCode)),
    [activeSellingSubBrands, allowedBrandIds]
  );
  const filterBrandOptions = useMemo(
    () => (isAdminOrSuper ? allSellingSubBrands : allSellingSubBrands.filter((sb) => allowedBrandIds.includes(sb.shortCode))),
    [isAdminOrSuper, allSellingSubBrands, allowedBrandIds]
  );

  const getCustomerBrands = (c: Customer): string[] => {
    const raw = [
      ...(Array.isArray(c.brandIds) ? c.brandIds : []),
      ...(c.subBrand ? [c.subBrand] : []),
    ]
      .map((b) => normalizeSubBrandCode(b))
      .filter(Boolean);
    return Array.from(new Set(raw));
  };

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    setCurrentPage(1);
  }, [debouncedSearch, selectedSubBrandFilter, sortBy, sortOrder]);

  const fetchData = async () => {
    if (customers.length === 0) setLoading(true);
    try {
      const [pageRes, totalCount] = await Promise.all([
        getCustomersPage({ pageSize: 30 }),
        getCollectionCount('customers').catch(() => 0),
      ]);
      setCustomers(pageRes.items || []);
      setLastCustomerDoc(pageRes.lastDoc);
      setHasMoreCustomers(pageRes.hasMore);
      if (totalCount > 0) setTotalCustomersCount(totalCount);
    } catch (err: any) {
      console.error('CustomerManagement: Error fetching data:', err);
      setError('Could not retrieve customer logs. Please verify connection.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  const handleLoadMoreCustomers = async () => {
    if (!lastCustomerDoc || loadingMore) return;
    setLoadingMore(true);
    try {
      const pageRes = await getCustomersPage({ pageSize: 30, cursor: lastCustomerDoc });
      setCustomers((prev) => [...prev, ...(pageRes.items || [])]);
      setLastCustomerDoc(pageRes.lastDoc);
      setHasMoreCustomers(pageRes.hasMore);
    } catch (err) {
      console.error('CustomerManagement: Load more failed:', err);
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    if (initialCustomerId && customers.length > 0) {
      const c = customers.find(x => x.id === initialCustomerId);
      if (c) {
        setSelectedCustomer(c);
      }
      if (clearInitialCustomerId) {
        clearInitialCustomerId();
      }
    }
  }, [initialCustomerId, customers, clearInitialCustomerId]);

  useEffect(() => {
    if (!selectedCustomer) {
      setCustomerPreOrders([]);
      setCustomerOrders([]);
      setPreOrdersLoadedForId(null);
      setCustomerDetailTab('orders');
      return;
    }
    setCustomerPreOrders([]);
    setPreOrdersLoadedForId(null);
    setCustomerDetailTab('orders');
    let active = true;
    setLoadingOrders(true);
    getOrdersByCustomer(selectedCustomer.id)
      .catch(() => [])
      .then((ordList) => {
        if (!active) return;
        setCustomerOrders(ordList);
      })
      .finally(() => {
        if (active) setLoadingOrders(false);
      });
    return () => {
      active = false;
    };
  }, [selectedCustomer?.id]);

  // Load customer pre-orders ONLY when the Pre-Orders tab is opened
  useEffect(() => {
    if (!selectedCustomer || customerDetailTab !== 'preorders') return;
    if (preOrdersLoadedForId === selectedCustomer.id) return;
    let active = true;
    setLoadingPreOrders(true);
    getPreOrdersByCustomer(selectedCustomer.id, selectedCustomer.phone)
      .catch(() => [])
      .then((preList) => {
        if (!active) return;
        setCustomerPreOrders(preList);
        setPreOrdersLoadedForId(selectedCustomer.id);
      })
      .finally(() => {
        if (active) setLoadingPreOrders(false);
      });
    return () => {
      active = false;
    };
  }, [selectedCustomer?.id, selectedCustomer?.phone, customerDetailTab, preOrdersLoadedForId]);

  // Bangladesh format validation
  const validateBdPhone = (phone: string) => {
    const regex = /^(?:\+88)?01[3-9]\d{8}$/;
    return regex.test(phone.trim());
  };

  const handleAddCustomerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasManageOrders) {
      setError('You do not have permission to manage customers.');
      return;
    }

    setError('');
    setSuccess('');

    if (!formName.trim()) {
      setError('Full Name is required.');
      return;
    }

    if (!validateBdPhone(formPhone)) {
      setError('Invalid Bangladesh Phone Number. Format should be 01XXXXXXXXX or +8801XXXXXXXXX');
      return;
    }

    const duplicate = customers.find(c => c.phone.trim() === formPhone.trim());
    if (duplicate) {
      setError(`A customer with phone number ${formPhone} already exists: ${duplicate.name}`);
      return;
    }

    setSubmitting(true);
    try {
      const cleanBrand = normalizeSubBrandCode(formSubBrand);
      const safeBrand = cleanBrand && !isLegacySatCode(cleanBrand) ? cleanBrand : undefined;
      const payload = {
        name: formName.trim(),
        phone: formPhone.trim(),
        address: formAddress.trim() || undefined,
        subBrand: safeBrand,
        brandIds: safeBrand ? [safeBrand] : [],
        notes: formNotes.trim() || undefined,
        totalOrders: 0,
        lifetimeValue: 0,
        createdAt: Date.now()
      };

      await addCustomer(payload);
      setSuccess(`Customer "${formName}" added successfully!`);
      setShowAddModal(false);
      resetForm();
      await fetchData();
    } catch (err: any) {
      console.error('CustomerManagement: Error saving customer:', err);
      setError('Failed to save customer. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditCustomerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCustomer) return;
    if (!hasManageOrders) {
      setError('You do not have permission to edit customers.');
      return;
    }

    setError('');
    setSuccess('');

    if (!formName.trim()) {
      setError('Full Name is required.');
      return;
    }

    if (!validateBdPhone(formPhone)) {
      setError('Invalid Bangladesh Phone Number. Format should be 01XXXXXXXXX or +8801XXXXXXXXX');
      return;
    }

    const duplicate = customers.find(c => c.phone.trim() === formPhone.trim() && c.id !== selectedCustomer.id);
    if (duplicate) {
      setError(`Another customer with phone number ${formPhone} already exists: ${duplicate.name}`);
      return;
    }

    setSubmitting(true);
    try {
      const cleanBrand = normalizeSubBrandCode(formSubBrand);
      const existingBrandIds = Array.isArray(selectedCustomer.brandIds)
        ? selectedCustomer.brandIds.map((b) => normalizeSubBrandCode(b)).filter(Boolean)
        : [];
      const nextBrandIds = cleanBrand
        ? Array.from(new Set([...existingBrandIds.filter((b) => !isLegacySatCode(b)), cleanBrand]))
        : existingBrandIds;
      const payload: Partial<Customer> = {
        name: formName.trim(),
        phone: formPhone.trim(),
        address: formAddress.trim() || '',
        subBrand: cleanBrand || '',
        brandIds: nextBrandIds,
        notes: formNotes.trim() || ''
      };

      await updateCustomer(selectedCustomer.id, payload);
      setSuccess(`Customer profile for "${formName}" updated successfully!`);
      setShowEditForm(false);
      
      setSelectedCustomer({
        ...selectedCustomer,
        ...payload
      });
      
      await fetchData();
    } catch (err: any) {
      console.error('CustomerManagement: Error updating customer:', err);
      setError('Failed to update customer profile.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteCustomer = async () => {
    if (!customerToDelete) return;
    if (!hasManageOrders) {
      setError('You do not have permission to delete customers.');
      return;
    }

    try {
      await deleteCustomer(customerToDelete.id);
      setSuccess(`Customer "${customerToDelete.name}" deleted successfully.`);
      if (selectedCustomer?.id === customerToDelete.id) {
        setSelectedCustomer(null);
      }
      setCustomerToDelete(null);
      await fetchData();
    } catch (err: any) {
      setError('Failed to delete customer.');
    }
  };

  const startEdit = (customer: Customer) => {
    setFormName(customer.name);
    setFormPhone(customer.phone);
    setFormAddress(customer.address || '');
    setFormSubBrand(customer.subBrand || '');
    setFormNotes(customer.notes || '');
    setShowEditForm(true);
  };

  const resetForm = () => {
    setFormName('');
    setFormPhone('');
    setFormAddress('');
    setFormSubBrand('');
    setFormNotes('');
  };

  const handleCopyPhone = (phone: string, e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(phone);
    setCopiedPhone(phone);
    setTimeout(() => setCopiedPhone(null), 2000);
  };

  // Filtering
  const filteredCustomers = useMemo(() => {
    return customers.filter(customer => {
      const brands = getCustomerBrands(customer);

      // 1. Sub-brand access restriction filter (admins/superadmins see all)
      if (!isAdminOrSuper) {
        if (brands.length > 0 && !brands.some((b) => allowedBrandIds.includes(b))) {
          return false;
        }
      }

      // 2. Global Brand Filter
      if (globalBrandFilter && globalBrandFilter !== 'ALL') {
        if (brands.length === 0) return false;
        if (!brands.some((b) => matchesGlobalBrandFilter(b, globalBrandFilter))) {
          return false;
        }
      }

      // 3. Specific Brand filter in UI
      if (selectedSubBrandFilter) {
        if (selectedSubBrandFilter === 'LEGACY_SAT') {
          if (!brands.some(isLegacySatCode)) return false;
        } else if (!brands.includes(selectedSubBrandFilter)) {
          return false;
        }
      }

      // 4. Search query (debounced)
      const query = debouncedSearch.toLowerCase().trim();
      if (!query) return true;
      const matchSearch = 
        (customer.name || '').toLowerCase().includes(query) ||
        (customer.phone || '').includes(query) ||
        (customer.customerId ? customer.customerId.toLowerCase().includes(query) : false) ||
        (customer.address || '').toLowerCase().includes(query);
      
      return matchSearch;
    });
  }, [customers, debouncedSearch, selectedSubBrandFilter, globalBrandFilter, isAdminOrSuper, allowedBrandIds]);

  // Sorting
  const sortedCustomers = useMemo(() => {
    return [...filteredCustomers].sort((a, b) => {
      let valA: any = a[sortBy];
      let valB: any = b[sortBy];

      if (typeof valA === 'string') {
        valA = valA.toLowerCase();
        valB = valB.toLowerCase();
      }

      if (valA < valB) return sortOrder === 'asc' ? -1 : 1;
      if (valA > valB) return sortOrder === 'asc' ? 1 : -1;
      return 0;
    });
  }, [filteredCustomers, sortBy, sortOrder]);

  const totalPages = pageSizeChoice === 'all' ? 1 : Math.max(1, Math.ceil(sortedCustomers.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedCustomers = useMemo(() => {
    if (pageSizeChoice === 'all') return sortedCustomers;
    const start = (safePage - 1) * pageSize;
    return sortedCustomers.slice(start, start + pageSize);
  }, [sortedCustomers, safePage, pageSize, pageSizeChoice]);

  const vCustomers = useVirtualRows({
    itemCount: paginatedCustomers.length,
    rowHeight: 54,
    overscan: 8,
    threshold: 80,
  });
  const renderedCustomers = vCustomers.isVirtualized
    ? paginatedCustomers.slice(vCustomers.startIndex, vCustomers.endIndex)
    : paginatedCustomers;

  const toggleSort = (field: typeof sortBy) => {
    if (sortBy === field) {
      setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortBy(field);
      setSortOrder('desc');
    }
  };

  // Metrics
  const totalLTV = useMemo(() => {
    return customers.reduce((sum, c) => sum + (c.lifetimeValue || 0), 0);
  }, [customers]);

  const totalOrdersCount = useMemo(() => {
    return customers.reduce((sum, c) => sum + (c.totalOrders || 0), 0);
  }, [customers]);

  return (
    <div className="sm-page-enter w-full max-w-full space-y-4 pb-12 overflow-x-hidden select-text touch-pan-y">
      {/* Top Header Section */}
      <div className="sm-glass-card p-4 sm:p-5 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 w-full">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[10px] font-mono font-bold text-gold-400 uppercase tracking-wider bg-gold-500/12 px-2 py-0.5 rounded-md border border-gold-500/30">
              Customer Ledger
            </span>
            <span className="text-[10px] font-mono font-bold bg-[var(--color-surface-muted)]/70 text-[var(--color-text-secondary)] px-2 py-0.5 rounded-md border border-[var(--color-border-subtle)]">
              Permanent Records
            </span>
          </div>
          <div className="flex items-center gap-2 mt-1.5 flex-wrap">
            <h1 className="text-lg sm:text-xl font-black text-[var(--color-text-primary)] tracking-tight">Customer Directory</h1>
            <span className="text-xs font-mono font-bold bg-gold-500/12 text-gold-400 px-2.5 py-0.5 rounded-full border border-gold-500/30 tabular-nums">
              {filteredCustomers.length} Total
            </span>
          </div>
          <p className="text-xs text-[var(--color-text-muted)] mt-0.5 truncate">
            Maintain client profiles, contact history, sub-brand associations, and lifetime value records.
          </p>
        </div>

        {/* Quick Action Button */}
        <div className="flex items-center gap-2 shrink-0">
          {hasManageOrders && (
            <button
              onClick={() => {
                resetForm();
                setShowAddModal(true);
              }}
              className="sm-btn-press inline-flex items-center gap-1.5 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-extrabold text-xs py-2 px-3.5 rounded-xl shadow-sm cursor-pointer"
            >
              <UserPlus size={14} />
              <span>Add Customer</span>
            </button>
          )}
        </div>
      </div>

      {/* Metrics Row (Standard Compact 3-Card Grid) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 w-full">
        <div
          className="sm-glass-card sm-stagger-item p-3.5 rounded-2xl flex items-center justify-between"
          style={{ '--sm-delay': '0ms' } as React.CSSProperties}
        >
          <div>
            <span className="text-[10px] font-mono font-bold text-[var(--color-text-muted)] uppercase tracking-wider block">Total Customers</span>
            <span className="text-lg font-black text-[var(--color-text-primary)] font-mono mt-0.5 block">
              <AnimatedNumber value={customers.length} />
            </span>
          </div>
          <div className="w-8 h-8 rounded-xl bg-[var(--color-info-bg)] border border-[var(--color-info-border)] text-[var(--color-info-text)] flex items-center justify-center shrink-0">
            <User size={15} />
          </div>
        </div>

        <div
          className="sm-glass-card sm-stagger-item p-3.5 rounded-2xl flex items-center justify-between"
          style={{ '--sm-delay': '40ms' } as React.CSSProperties}
        >
          <div>
            <span className="text-[10px] font-mono font-bold text-[var(--color-text-muted)] uppercase tracking-wider block">Total Orders</span>
            <span className="text-lg font-black text-[var(--color-text-primary)] font-mono mt-0.5 block">
              <AnimatedNumber value={totalOrdersCount} />
            </span>
          </div>
          <div className="w-8 h-8 rounded-xl bg-[var(--color-surface-muted)]/70 border border-[var(--color-border-primary)] text-[var(--color-text-primary)] flex items-center justify-center shrink-0">
            <ShoppingBag size={15} />
          </div>
        </div>

        <div
          className="sm-glass-card sm-stagger-item p-3.5 rounded-2xl flex items-center justify-between border-gold-500/25"
          style={{ '--sm-delay': '80ms' } as React.CSSProperties}
        >
          <div>
            <span className="text-[10px] font-mono font-bold text-[var(--color-text-muted)] uppercase tracking-wider block">Lifetime Value (LTV)</span>
            <span className="text-lg font-black text-gold-400 font-mono mt-0.5 block">
              <AnimatedNumber value={totalLTV} prefix="৳" />
            </span>
          </div>
          <div className="w-8 h-8 rounded-xl bg-gold-500/15 border border-gold-500/30 text-gold-400 flex items-center justify-center shrink-0">
            <TrendingUp size={15} />
          </div>
        </div>
      </div>

      {/* Notifications */}
      {error && (
        <div className="bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] px-3.5 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2 animate-fade-in">
          <AlertCircle size={14} className="shrink-0" />
          <span className="font-semibold flex-1">{error}</span>
          <button onClick={() => setError('')} className="ml-auto opacity-75 hover:opacity-100 cursor-pointer"><X size={13} /></button>
        </div>
      )}
      {success && (
        <div className="bg-[var(--color-success-bg)] border border-[var(--color-success-border)] text-[var(--color-success-text)] px-3.5 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2 animate-fade-in">
          <CheckCircle2 size={14} className="shrink-0" />
          <span className="font-semibold flex-1">{success}</span>
          <button onClick={() => setSuccess('')} className="ml-auto opacity-75 hover:opacity-100 cursor-pointer"><X size={13} /></button>
        </div>
      )}

      {/* Standardized Compact Search and Filter Bar */}
      <div className="sm-glass-card p-3 rounded-2xl flex flex-col sm:flex-row gap-2.5 items-center justify-between w-full">
        {/* Search */}
        <div className="relative w-full sm:flex-1 min-w-0">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" size={14} />
          <input
            type="text"
            placeholder="Search by customer name, phone, address, or ID..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 pl-8 pr-8 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500 transition-colors"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] p-0.5 cursor-pointer"
            >
              <X size={12} />
            </button>
          )}
        </div>

        {/* Sub-brand selector */}
        <select
          value={selectedSubBrandFilter}
          onChange={(e) => setSelectedSubBrandFilter(e.target.value)}
          className="bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-xs text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 w-full sm:w-auto shrink-0 cursor-pointer"
        >
          <option value="">All Selling Sub-brands</option>
          {filterBrandOptions.map(sb => (
            <option key={sb.shortCode} value={sb.shortCode}>{sb.name} ({sb.shortCode}){!sb.active ? ' (Inactive)' : ''}</option>
          ))}
          {isAdminOrSuper && <option value="LEGACY_SAT">Legacy (SAT)</option>}
        </select>
      </div>

      {/* Main Customers Container */}
      <div className="w-full max-w-full">
        {loading ? (
          <div className="sm-glass-card rounded-2xl p-4 space-y-2.5">
            {[0, 1, 2, 3, 4].map((idx) => (
              <div key={idx} className="sm-skeleton h-12 rounded-xl border border-[var(--color-border-subtle)]" />
            ))}
          </div>
        ) : sortedCustomers.length === 0 ? (
          <div className="sm-glass-card rounded-2xl p-10 text-center flex flex-col items-center justify-center space-y-2.5">
            <div className="w-12 h-12 rounded-2xl bg-[var(--color-surface-muted)]/60 border border-[var(--color-border-subtle)] flex items-center justify-center text-[var(--color-text-muted)]">
              <User size={24} />
            </div>
            <span className="text-xs font-mono uppercase tracking-wider font-bold text-[var(--color-text-primary)]">No Customers Found</span>
            <p className="text-xs text-[var(--color-text-muted)] max-w-sm">
              {searchQuery ? 'No customers match your search query.' : 'No customer records exist yet. Click "Add Customer" to create one.'}
            </p>
          </div>
        ) : (
          <>
            {/* 1. Mobile & Small Tablet Card Layout (100% full-width, zero horizontal wobble) */}
            <div className="block md:hidden space-y-2.5 w-full max-w-full">
              {paginatedCustomers.map((customer, idx) => (
                <div
                  key={customer.id}
                  onClick={() => {
                    setSelectedCustomer(customer);
                    setShowEditForm(false);
                  }}
                  style={{ '--sm-delay': `${Math.min(idx, 10) * 26}ms` } as React.CSSProperties}
                  className="sm-glass-card sm-stagger-item p-3.5 rounded-2xl hover:border-gold-500/40 transition-all cursor-pointer space-y-2.5 w-full"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-xl bg-gold-500/15 border border-gold-500/35 text-gold-400 font-bold flex items-center justify-center font-mono text-xs shrink-0">
                        {customer.name.charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1 truncate">
                        <div className="font-bold text-[var(--color-text-primary)] text-xs truncate">{customer.name}</div>
                        <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                          <span className="text-[10px] text-gold-400 font-bold font-mono">
                            {customer.customerId || `CUS-${customer.id.substring(0, 6).toUpperCase()}`}
                          </span>
                          {getCustomerBrands(customer).map((code) => {
                            const meta = formatBrandBadgeMeta(code, subBrands, companySettings);
                            return (
                              <span
                                key={code}
                                style={meta.badgeStyle}
                                className="text-[9px] font-mono font-bold uppercase px-1.5 py-0.2 rounded border"
                              >
                                {meta.shortLabel}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={() => {
                          setSelectedCustomer(customer);
                          setShowEditForm(false);
                        }}
                        className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] transition-colors cursor-pointer"
                        title="View Profile"
                      >
                        <Eye size={14} />
                      </button>
                      {hasManageOrders && (
                        <button
                          onClick={() => {
                            setSelectedCustomer(customer);
                            startEdit(customer);
                          }}
                          className="p-1.5 rounded-lg text-gold-400 hover:bg-gold-500/12 transition-colors cursor-pointer"
                          title="Edit"
                        >
                          <Edit size={14} />
                        </button>
                      )}
                      {hasManageOrders && (
                        <button
                          onClick={() => setCustomerToDelete(customer)}
                          className="p-1.5 rounded-lg text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)] transition-colors cursor-pointer"
                          title="Delete"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Phone & Location */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
                    <div className="flex items-center justify-between bg-[var(--color-surface-muted)]/45 px-2.5 py-1.5 rounded-xl border border-[var(--color-border-subtle)]">
                      <span className="font-mono font-semibold text-[var(--color-text-primary)] text-[11px]">{customer.phone}</span>
                      <button
                        onClick={(e) => handleCopyPhone(customer.phone, e)}
                        className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] p-0.5 rounded cursor-pointer"
                        title="Copy phone"
                      >
                        {copiedPhone === customer.phone ? (
                          <CheckCircle2 size={12} className="text-[var(--color-success-text)]" />
                        ) : (
                          <Copy size={12} />
                        )}
                      </button>
                    </div>

                    {customer.address && (
                      <div className="flex items-center gap-1.5 bg-[var(--color-surface-muted)]/45 px-2.5 py-1.5 rounded-xl border border-[var(--color-border-subtle)] text-[var(--color-text-secondary)] truncate">
                        <MapPin size={11} className="text-[var(--color-text-muted)] shrink-0" />
                        <span className="truncate text-[11px]">{customer.address}</span>
                      </div>
                    )}
                  </div>

                  {/* Stats Strip */}
                  <div className="flex items-center justify-between pt-2 border-t border-[var(--color-border-subtle)] text-[11px]">
                    <div className="text-[var(--color-text-muted)]">
                      Orders: <strong className="text-[var(--color-text-primary)] font-mono">{customer.totalOrders || 0}</strong>
                    </div>
                    <div className="text-[var(--color-text-muted)]">
                      LTV: <strong className="text-gold-400 font-mono">৳{(customer.lifetimeValue || 0).toLocaleString()}</strong>
                    </div>
                    <div className="text-[var(--color-text-muted)] font-mono text-[10px]">
                      {new Date(customer.createdAt).toLocaleDateString()}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* 2. Desktop Table Layout (100% full-width fixed columns, strictly no horizontal scrolling) */}
            <div
              ref={vCustomers.containerRef}
              onScroll={vCustomers.onScroll}
              className={`hidden md:block sm-glass-card rounded-2xl w-full ${vCustomers.isVirtualized ? 'max-h-[620px] overflow-y-auto overflow-x-hidden' : 'overflow-hidden'}`}
            >
              <table className="w-full table-fixed border-collapse text-left">
                <colgroup>
                  <col className="w-[26%]" />
                  <col className="w-[18%]" />
                  <col className="w-[20%]" />
                  <col className="w-[9%]" />
                  <col className="w-[8%]" />
                  <col className="w-[10%]" />
                  <col className="w-[9%]" />
                  <col className="w-[85px]" />
                </colgroup>
                <thead className="sticky top-0 z-10 bg-[var(--color-table-header-bg)]/95 backdrop-blur-md">
                  <tr className="border-b border-[var(--color-border-subtle)] text-[11px] font-bold uppercase tracking-wider text-[var(--color-table-header-text)]">
                    <th className="py-3 px-3.5">
                      <button onClick={() => toggleSort('name')} className="flex items-center gap-1 hover:text-gold-400 cursor-pointer transition-colors">
                        <span>Customer & ID</span>
                        <ArrowUpDown size={11} />
                      </button>
                    </th>
                    <th className="py-3 px-3">Phone Number</th>
                    <th className="py-3 px-3">Location</th>
                    <th className="py-3 px-2 text-center">Brand</th>
                    <th className="py-3 px-2 text-center">
                      <button onClick={() => toggleSort('totalOrders')} className="flex items-center gap-1 mx-auto hover:text-gold-400 cursor-pointer transition-colors">
                        <span>Orders</span>
                        <ArrowUpDown size={11} />
                      </button>
                    </th>
                    <th className="py-3 px-3 text-right">
                      <button onClick={() => toggleSort('lifetimeValue')} className="flex items-center gap-1 ml-auto hover:text-gold-400 cursor-pointer transition-colors">
                        <span>LTV (৳)</span>
                        <ArrowUpDown size={11} />
                      </button>
                    </th>
                    <th className="py-3 px-2 text-center">
                      <button onClick={() => toggleSort('createdAt')} className="flex items-center gap-1 mx-auto hover:text-gold-400 cursor-pointer transition-colors">
                        <span>Registered</span>
                        <ArrowUpDown size={11} />
                      </button>
                    </th>
                    <th className="py-3 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--color-border-subtle)] text-xs">
                  {vCustomers.isVirtualized && vCustomers.topSpacerPx > 0 && (
                    <tr>
                      <td colSpan={8} style={{ height: `${vCustomers.topSpacerPx}px`, padding: 0, border: 0 }} />
                    </tr>
                  )}
                  {renderedCustomers.map((customer, idx) => (
                    <tr
                      key={customer.id}
                      style={!vCustomers.isVirtualized ? ({ '--sm-delay': `${Math.min(idx, 10) * 24}ms` } as React.CSSProperties) : undefined}
                      className={`${!vCustomers.isVirtualized ? 'sm-stagger-item ' : ''}hover:bg-[var(--color-table-row-hover)] transition-colors cursor-pointer`}
                      onClick={() => {
                        setSelectedCustomer(customer);
                        setShowEditForm(false);
                      }}
                    >
                      {/* Customer Name & ID */}
                      <td className="py-2.5 px-3.5 overflow-hidden">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-7 h-7 rounded-lg bg-gold-500/15 border border-gold-500/35 text-gold-400 font-bold flex items-center justify-center font-mono text-xs shrink-0">
                            {customer.name.charAt(0).toUpperCase()}
                          </div>
                          <div className="min-w-0 flex-1 truncate">
                            <div className="font-bold text-[var(--color-text-primary)] truncate text-xs" title={customer.name}>{customer.name}</div>
                            <div className="text-[10px] text-gold-400 font-bold font-mono truncate">
                              {customer.customerId || `CUS-${customer.id.substring(0, 6).toUpperCase()}`}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Phone */}
                      <td className="py-2.5 px-3 overflow-hidden">
                        <div className="flex items-center gap-1 font-mono text-[var(--color-text-primary)] font-semibold text-xs truncate">
                          <span className="truncate">{customer.phone}</span>
                          <button
                            onClick={(e) => handleCopyPhone(customer.phone, e)}
                            className="text-[var(--color-text-muted)] hover:text-gold-400 p-0.5 rounded transition-colors cursor-pointer shrink-0"
                            title="Copy phone"
                          >
                            {copiedPhone === customer.phone ? (
                              <CheckCircle2 size={12} className="text-[var(--color-success-text)]" />
                            ) : (
                              <Copy size={11} />
                            )}
                          </button>
                        </div>
                      </td>

                      {/* Location */}
                      <td className="py-2.5 px-3 overflow-hidden">
                        <div className="flex items-center gap-1 text-[var(--color-text-secondary)] truncate">
                          <MapPin size={11} className="text-[var(--color-text-muted)] shrink-0" />
                          <span className="truncate text-[11px]" title={customer.address || 'No Address'}>
                            {customer.address || <span className="text-[var(--color-text-disabled)] italic">No Address</span>}
                          </span>
                        </div>
                      </td>

                      {/* Sub-brand */}
                      <td className="py-2.5 px-2 text-center overflow-hidden">
                        {getCustomerBrands(customer).length > 0 ? (
                          <div className="flex flex-wrap items-center justify-center gap-1">
                            {getCustomerBrands(customer).map((code) => {
                              const meta = formatBrandBadgeMeta(code, subBrands, companySettings);
                              return (
                                <span
                                  key={code}
                                  style={meta.badgeStyle}
                                  className="inline-block text-[10px] font-mono font-bold uppercase px-1.5 py-0.5 rounded border"
                                >
                                  {meta.shortLabel}
                                </span>
                              );
                            })}
                          </div>
                        ) : (
                          <span className="text-[var(--color-text-muted)] font-mono text-[10px]">All</span>
                        )}
                      </td>

                      {/* Total Orders */}
                      <td className="py-2.5 px-2 text-center overflow-hidden">
                        <span className="inline-flex items-center justify-center font-mono font-bold text-[11px] bg-[var(--color-surface-muted)]/70 border border-[var(--color-border-subtle)] px-2 py-0.5 rounded-md text-[var(--color-text-primary)] tabular-nums">
                          {customer.totalOrders || 0}
                        </span>
                      </td>

                      {/* LTV */}
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-gold-400 text-xs truncate overflow-hidden tabular-nums">
                        ৳{(customer.lifetimeValue || 0).toLocaleString()}
                      </td>

                      {/* Registered Date */}
                      <td className="py-2.5 px-2 text-center font-mono text-[var(--color-text-muted)] text-[11px] truncate overflow-hidden">
                        {new Date(customer.createdAt).toLocaleDateString()}
                      </td>

                      {/* Actions */}
                      <td className="py-2.5 px-3 text-right shrink-0" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-1">
                          <button
                            onClick={() => {
                              setSelectedCustomer(customer);
                              setShowEditForm(false);
                            }}
                            className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] transition-colors cursor-pointer"
                            title="View Profile"
                          >
                            <Eye size={13} />
                          </button>
                          {hasManageOrders && (
                            <button
                              onClick={() => {
                                setSelectedCustomer(customer);
                                startEdit(customer);
                              }}
                              className="p-1.5 rounded-lg text-gold-400 hover:bg-gold-500/12 transition-colors cursor-pointer"
                              title="Edit"
                            >
                              <Edit size={13} />
                            </button>
                          )}
                          {hasManageOrders && (
                            <button
                              onClick={() => setCustomerToDelete(customer)}
                              className="p-1.5 rounded-lg text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)] transition-colors cursor-pointer"
                              title="Delete"
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {vCustomers.isVirtualized && vCustomers.bottomSpacerPx > 0 && (
                    <tr>
                      <td colSpan={8} style={{ height: `${vCustomers.bottomSpacerPx}px`, padding: 0, border: 0 }} />
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {(sortedCustomers.length > 0 || hasMoreCustomers) && (
              <div className="sm-glass-card flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl text-xs text-[var(--color-text-muted)] mt-2.5">
                <span className="font-mono">
                  Showing {pageSizeChoice === 'all' ? `1–${sortedCustomers.length}` : `${(safePage - 1) * pageSize + 1}–${Math.min(safePage * pageSize, sortedCustomers.length)}`} of {sortedCustomers.length} loaded
                  {totalCustomersCount > customers.length ? ` (${totalCustomersCount} total)` : ''}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={pageSizeChoice}
                    onChange={(e) => {
                      setPageSizeChoice(e.target.value as '25' | '100' | 'all');
                      setCurrentPage(1);
                    }}
                    className="px-2.5 py-1 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input-bg)] text-[var(--color-input-text)] text-xs font-semibold cursor-pointer"
                  >
                    <option value="25">25 / page</option>
                    <option value="100">100 / page</option>
                    <option value="all">All loaded</option>
                  </select>
                  {pageSizeChoice !== 'all' && (
                    <>
                      <button
                        type="button"
                        disabled={safePage <= 1}
                        onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                        className="sm-btn-press px-2.5 py-1 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] disabled:opacity-40 cursor-pointer font-semibold"
                      >
                        Prev
                      </button>
                      <span className="font-mono font-bold text-[var(--color-text-primary)]">Page {safePage}/{totalPages}</span>
                      <button
                        type="button"
                        disabled={safePage >= totalPages}
                        onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                        className="sm-btn-press px-2.5 py-1 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] disabled:opacity-40 cursor-pointer font-semibold"
                      >
                        Next
                      </button>
                    </>
                  )}
                  {hasMoreCustomers && (
                    <button
                      type="button"
                      disabled={loadingMore}
                      onClick={handleLoadMoreCustomers}
                      className="sm-btn-press px-2.5 py-1 rounded-lg bg-gold-500/15 hover:bg-gold-500/25 border border-gold-500/35 text-gold-400 font-bold cursor-pointer disabled:opacity-50"
                    >
                      {loadingMore ? 'Loading...' : 'Load More (+200)'}
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Customer Detail & Order History Modal */}
      {selectedCustomer && (() => {
        const orderDueTotal = customerOrders.reduce((sum, ord) => sum + Math.max(0, Number(ord.amountDue || 0)), 0);
        const preOrderDueTotal = customerPreOrders
          .filter((p) => p.status !== 'Cancelled' && p.status !== 'Refunded')
          .reduce((s, p) => s + Math.max(0, p.dueAmount || 0), 0);
        const totalCombinedDue = orderDueTotal + preOrderDueTotal;

        return (
          <SafeModalPortal
            isOpen={Boolean(selectedCustomer)}
            onClose={() => setSelectedCustomer(null)}
          >
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 bg-[var(--color-overlay)] z-50 flex items-center justify-center p-3 backdrop-blur-xs animate-fade-in"
            onClick={() => setSelectedCustomer(null)}
          >
            <div
              className="sm-glass-card sm-modal-enter rounded-2xl border border-[var(--color-border-primary)] max-w-lg w-full shadow-[var(--shadow-dropdown)] overflow-hidden max-h-[85vh] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Header */}
              <div className="bg-[var(--color-surface-muted)]/55 border-b border-[var(--color-border-subtle)] p-4 flex justify-between items-center shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-gold-500 text-dark-bg font-black flex items-center justify-center text-sm shrink-0 shadow-xs">
                    {selectedCustomer.name.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1 truncate">
                    <h3 className="text-sm font-bold text-[var(--color-text-primary)] leading-tight truncate">{selectedCustomer.name}</h3>
                    <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                      <span className="text-[10px] text-gold-400 font-mono font-bold">
                        {selectedCustomer.customerId || `ID: ${selectedCustomer.id.substring(0, 8).toUpperCase()}`}
                      </span>
                      {getCustomerBrands(selectedCustomer).map((code) => {
                        const meta = formatBrandBadgeMeta(code, subBrands, companySettings);
                        return (
                          <span
                            key={code}
                            style={meta.badgeStyle}
                            className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded border"
                          >
                            {meta.shortLabel}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {hasManageOrders && !showEditForm && (
                    <button
                      onClick={() => startEdit(selectedCustomer)}
                      className="p-1.5 text-[var(--color-text-muted)] hover:text-gold-400 rounded-lg hover:bg-[var(--color-surface-card-hover)] transition-colors cursor-pointer"
                      title="Edit Customer"
                    >
                      <Edit size={14} />
                    </button>
                  )}
                  <button
                    onClick={() => setSelectedCustomer(null)}
                    className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] p-1.5 rounded-lg hover:bg-[var(--color-surface-card-hover)] transition-colors cursor-pointer"
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>

              {/* Metrics Strip */}
              <div className={`grid ${totalCombinedDue > 0 ? 'grid-cols-3' : 'grid-cols-2'} gap-2 px-4 py-2.5 bg-[var(--color-surface-muted)]/35 border-b border-[var(--color-border-subtle)] font-mono text-center text-xs shrink-0`}>
                <div className="p-1.5 rounded-xl bg-[var(--color-surface-muted)]/45 border border-[var(--color-border-subtle)]">
                  <span className="text-[9px] uppercase text-[var(--color-text-muted)] block font-bold">Lifetime Value</span>
                  <span className="font-black text-gold-400">
                    <AnimatedNumber value={selectedCustomer.lifetimeValue || 0} prefix="৳" />
                  </span>
                </div>
                <div className="p-1.5 rounded-xl bg-[var(--color-surface-muted)]/45 border border-[var(--color-border-subtle)]">
                  <span className="text-[9px] uppercase text-[var(--color-text-muted)] block font-bold">Orders Placed</span>
                  <span className="font-black text-[var(--color-text-primary)]">{selectedCustomer.totalOrders || 0} Orders</span>
                </div>
                {totalCombinedDue > 0 && (
                  <div className="p-1.5 rounded-xl bg-[var(--color-danger-bg)]/65 border border-[var(--color-danger-border)] shadow-[0_0_16px_-6px_rgba(244,63,94,0.45)]">
                    <span className="text-[9px] uppercase text-[var(--color-danger-text)] block font-bold">Outstanding Due</span>
                    <span className="font-black text-[var(--color-danger-text)]">
                      <AnimatedNumber value={totalCombinedDue} prefix="৳" />
                    </span>
                  </div>
                )}
              </div>

              {/* Modal Body */}
              <div className="p-4 overflow-y-auto space-y-3 flex-1 text-xs">
                {showEditForm ? (
                  <form onSubmit={handleEditCustomerSubmit} className="space-y-2.5">
                    <div className="flex items-center justify-between border-b border-[var(--color-border-subtle)] pb-1.5">
                      <h4 className="font-bold text-[var(--color-text-primary)] uppercase tracking-wider text-[10px]">Edit Customer Information</h4>
                    </div>

                    <div>
                      <label className="block font-bold uppercase tracking-wider text-[var(--color-text-secondary)] mb-1 text-[10px]">Full Name *</label>
                      <input
                        type="text"
                        value={formName}
                        onChange={(e) => setFormName(e.target.value)}
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-xs text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                        required
                      />
                    </div>

                    <div>
                      <label className="block font-bold uppercase tracking-wider text-[var(--color-text-secondary)] mb-1 text-[10px]">Phone Number *</label>
                      <input
                        type="text"
                        value={formPhone}
                        onChange={(e) => setFormPhone(e.target.value)}
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-xs text-[var(--color-input-text)] font-mono focus:outline-hidden focus:border-gold-500"
                        required
                      />
                    </div>

                    <div>
                      <label className="block font-bold uppercase tracking-wider text-[var(--color-text-secondary)] mb-1 text-[10px]">Delivery Address</label>
                      <textarea
                        value={formAddress}
                        onChange={(e) => setFormAddress(e.target.value)}
                        rows={2}
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-xs text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                      />
                    </div>

                    <div>
                      <label className="block font-bold uppercase tracking-wider text-[var(--color-text-secondary)] mb-1 text-[10px]">Sub-brand</label>
                      <select
                        value={formSubBrand}
                        onChange={(e) => setFormSubBrand(e.target.value)}
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-xs text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                      >
                        <option value="">No specific brand (All Selling Brands)</option>
                        {isLegacySatCode(formSubBrand) && (
                          <option value={formSubBrand} disabled>Legacy (SAT) — Reassign to a selling sub-brand</option>
                        )}
                        {activeAllowedBrands.map((sb) => (
                          <option key={sb.shortCode} value={sb.shortCode}>{sb.name} ({sb.shortCode})</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block font-bold uppercase tracking-wider text-[var(--color-text-secondary)] mb-1 text-[10px]">Notes</label>
                      <textarea
                        value={formNotes}
                        onChange={(e) => setFormNotes(e.target.value)}
                        rows={2}
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
                        placeholder="Special customer notes..."
                      />
                    </div>

                    <div className="flex gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => setShowEditForm(false)}
                        className="sm-btn-press flex-1 py-2 bg-[var(--color-surface-card-hover)] hover:bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-[var(--color-text-primary)] font-bold rounded-xl cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={submitting}
                        className="sm-btn-press flex-1 py-2 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-extrabold rounded-xl cursor-pointer disabled:opacity-50"
                      >
                        {submitting ? 'Saving...' : 'Save Changes'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    {/* Details */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="p-2.5 bg-[var(--color-surface-muted)]/40 rounded-xl border border-[var(--color-border-subtle)] flex items-center gap-2">
                        <Phone size={13} className="text-gold-400 shrink-0" />
                        <div className="min-w-0">
                          <span className="text-[9px] uppercase font-bold text-[var(--color-text-muted)] block">Phone</span>
                          <span className="font-mono font-bold text-[var(--color-text-primary)] truncate block">{selectedCustomer.phone}</span>
                        </div>
                      </div>

                      <div className="p-2.5 bg-[var(--color-surface-muted)]/40 rounded-xl border border-[var(--color-border-subtle)] flex items-center gap-2">
                        <Calendar size={13} className="text-[var(--color-text-muted)] shrink-0" />
                        <div className="min-w-0">
                          <span className="text-[9px] uppercase font-bold text-[var(--color-text-muted)] block">Registered</span>
                          <span className="font-mono text-[var(--color-text-secondary)] truncate block">{new Date(selectedCustomer.createdAt).toLocaleDateString()}</span>
                        </div>
                      </div>

                      <div className="p-2.5 bg-[var(--color-surface-muted)]/40 rounded-xl border border-[var(--color-border-subtle)] sm:col-span-2 flex items-start gap-2">
                        <MapPin size={13} className="text-[var(--color-text-muted)] shrink-0 mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <span className="text-[9px] uppercase font-bold text-[var(--color-text-muted)] block">Address</span>
                          <span className="text-[var(--color-text-secondary)] break-words">
                            {selectedCustomer.address || <span className="text-[var(--color-text-disabled)] italic">No address recorded</span>}
                          </span>
                        </div>
                      </div>

                      {selectedCustomer.notes && (
                        <div className="p-2.5 bg-gold-500/8 rounded-xl border border-gold-500/25 sm:col-span-2 flex items-start gap-2">
                          <FileText size={13} className="text-gold-400 shrink-0 mt-0.5" />
                          <div className="min-w-0 flex-1">
                            <span className="text-[9px] uppercase font-bold text-gold-400 block">Notes</span>
                            <span className="text-[var(--color-text-primary)] break-words">{selectedCustomer.notes}</span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Detail History Tabs: Orders | Pre-Orders (lazy-loaded on tab click) */}
                    <div className="flex items-center gap-2 border-b border-[var(--color-border-subtle)] pt-1">
                      <button
                        type="button"
                        onClick={() => setCustomerDetailTab('orders')}
                        className={`px-3 py-2 text-[11px] font-bold uppercase tracking-wider border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
                          customerDetailTab === 'orders'
                            ? 'border-gold-500 text-gold-400'
                            : 'border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                        }`}
                      >
                        <ShoppingBag size={12} />
                        <span>Orders ({customerOrders.length})</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setCustomerDetailTab('preorders')}
                        className={`px-3 py-2 text-[11px] font-bold uppercase tracking-wider border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
                          customerDetailTab === 'preorders'
                            ? 'border-gold-500 text-gold-400'
                            : 'border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                        }`}
                      >
                        <Plane size={12} />
                        <span>
                          Pre-Orders{preOrdersLoadedForId === selectedCustomer.id ? ` (${customerPreOrders.length})` : ''}
                        </span>
                      </button>
                    </div>

                    {/* Order History */}
                    {customerDetailTab === 'orders' && (
                    <div className="space-y-1.5 pt-1">
                      <div className="flex justify-between items-center border-b border-[var(--color-border-subtle)] pb-1">
                        <h4 className="font-bold text-[var(--color-text-secondary)] uppercase tracking-wider text-[10px] flex items-center gap-1.5">
                          <ShoppingBag size={12} className="text-gold-400" />
                          <span>Order History ({customerOrders.length})</span>
                        </h4>
                      </div>

                      {loadingOrders ? (
                        <div className="space-y-1.5">
                          <div className="sm-skeleton h-11 rounded-xl" />
                          <div className="sm-skeleton h-11 rounded-xl" />
                        </div>
                      ) : customerOrders.length === 0 ? (
                        <div className="p-4 text-center text-[var(--color-text-muted)] bg-[var(--color-surface-muted)]/35 rounded-xl border border-dashed border-[var(--color-border-primary)]">
                          <p className="text-[11px] italic">No orders recorded yet.</p>
                        </div>
                      ) : (
                        <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                          {customerOrders.map(order => {
                            const ordDue = Math.max(0, Number(order.amountDue || 0));
                            return (
                              <div
                                key={order.id}
                                className={`p-2.5 bg-[var(--color-surface-muted)]/40 rounded-xl border flex items-center justify-between ${
                                  ordDue > 0
                                    ? 'border-[var(--color-warning-border)] shadow-[0_0_16px_-8px_rgba(245,158,11,0.45)]'
                                    : 'border-[var(--color-border-subtle)]'
                                }`}
                              >
                                <div>
                                  <div className="font-mono font-bold text-[var(--color-text-primary)] text-xs flex items-center gap-1.5">
                                    <span>{order.orderNumber || order.id.substring(0, 8).toUpperCase()}</span>
                                    {ordDue > 0 && (
                                      <span className="text-[9px] px-1.5 py-0.5 rounded bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)]">
                                        Due ৳{ordDue.toLocaleString()}
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[10px] text-[var(--color-text-muted)] font-mono">
                                    {new Date(order.createdAt).toLocaleDateString()} &bull; {order.items?.length || 0} items
                                  </div>
                                </div>
                                <div className="text-right">
                                  <div className="font-mono font-bold text-gold-400 text-xs">৳{(order.total || 0).toLocaleString()}</div>
                                  <span className={`inline-block text-[9px] font-bold uppercase px-1.5 py-0.5 rounded border ${
                                    order.status === 'delivered' || order.status === 'Delivered'
                                      ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]'
                                      : order.status === 'pending' || order.status === 'Pending'
                                        ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]'
                                        : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border-[var(--color-border-subtle)]'
                                  }`}>
                                    {order.status}
                                  </span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                    )}

                    {/* Pre-Orders Summary & History (loaded only when tab opens) */}
                    {customerDetailTab === 'preorders' && (
                    <div className="space-y-2 pt-1">
                      <div className="flex justify-between items-center">
                        <h4 className="font-bold text-[var(--color-text-secondary)] uppercase tracking-wider text-[10px] flex items-center gap-1.5">
                          <Plane size={12} className="text-gold-400" />
                          <span>Pre-Orders ({customerPreOrders.length})</span>
                        </h4>
                        {selectedCustomer.phone && (
                          <div className="flex items-center gap-1.5">
                            <a
                              href={`tel:${normalizeBdPhone(selectedCustomer.phone)}`}
                              className="sm-btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--color-surface-card-hover)] hover:bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-[var(--color-text-primary)] text-[10px] font-bold"
                            >
                              <Phone size={10} />
                              Call
                            </a>
                            <a
                              href={`https://wa.me/${(() => {
                                const p = normalizeBdPhone(selectedCustomer.phone);
                                return p.startsWith('01') ? `88${p}` : p;
                              })()}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="sm-btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--color-success-bg)] text-[var(--color-success-text)] border border-[var(--color-success-border)] text-[10px] font-bold"
                            >
                              <MessageCircle size={10} />
                              WhatsApp
                            </a>
                          </div>
                        )}
                      </div>

                      {loadingPreOrders ? (
                        <div className="space-y-1.5">
                          <div className="sm-skeleton h-10 rounded-xl" />
                          <div className="sm-skeleton h-12 rounded-xl" />
                        </div>
                      ) : customerPreOrders.length === 0 ? (
                        <div className="p-4 text-center text-[var(--color-text-muted)] bg-[var(--color-surface-muted)]/35 rounded-xl border border-dashed border-[var(--color-border-primary)]">
                          <p className="text-[11px] italic">No Pre-Orders linked to this customer.</p>
                        </div>
                      ) : (
                        <>
                          <div className="grid grid-cols-3 gap-1.5 text-center">
                            <div className="p-2 rounded-xl bg-[var(--color-surface-muted)]/45 border border-[var(--color-border-subtle)]">
                              <span className="block text-[9px] font-bold uppercase text-[var(--color-text-muted)]">Active</span>
                              <span className="font-mono font-bold text-xs text-[var(--color-text-primary)]">
                                {customerPreOrders.filter((p) => p.status !== 'Delivered' && p.status !== 'Cancelled' && p.status !== 'Refunded').length}
                              </span>
                            </div>
                            <div className="p-2 rounded-xl bg-[var(--color-success-bg)]/45 border border-[var(--color-success-border)]">
                              <span className="block text-[9px] font-bold uppercase text-[var(--color-success-text)]">Paid Adv.</span>
                              <span className="font-mono font-bold text-xs text-[var(--color-success-text)]">
                                {formatBDT(customerPreOrders.reduce((s, p) => s + (p.advancePaid || 0), 0))}
                              </span>
                            </div>
                            <div className={`p-2 rounded-xl border ${
                              preOrderDueTotal > 0
                                ? 'bg-[var(--color-danger-bg)]/55 border-[var(--color-danger-border)] shadow-[0_0_16px_-6px_rgba(244,63,94,0.42)]'
                                : 'bg-[var(--color-surface-muted)]/45 border-[var(--color-border-subtle)]'
                            }`}>
                              <span className={`block text-[9px] font-bold uppercase ${
                                preOrderDueTotal > 0 ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-text-muted)]'
                              }`}>
                                Active Due
                              </span>
                              <span className={`font-mono font-black text-xs ${
                                preOrderDueTotal > 0 ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-success-text)]'
                              }`}>
                                {formatBDT(preOrderDueTotal)}
                              </span>
                            </div>
                          </div>

                          <div className="space-y-1.5 max-h-44 overflow-y-auto pr-0.5">
                            {customerPreOrders.map((po) => {
                              const poHasDue = (po.dueAmount || 0) > 0 && po.status !== 'Cancelled' && po.status !== 'Refunded';
                              return (
                                <div
                                  key={po.id}
                                  onClick={() => {
                                    if (onOpenPreOrder) {
                                      setSelectedCustomer(null);
                                      onOpenPreOrder(po.id);
                                    }
                                  }}
                                  className={`p-2.5 bg-[var(--color-surface-muted)]/40 rounded-xl border flex items-center justify-between ${
                                    poHasDue
                                      ? 'border-[var(--color-warning-border)] shadow-[0_0_14px_-8px_rgba(245,158,11,0.4)]'
                                      : 'border-[var(--color-border-subtle)]'
                                  } ${onOpenPreOrder ? 'cursor-pointer hover:border-gold-500/50 transition-colors' : ''}`}
                                >
                                  <div className="min-w-0 pr-2">
                                    <div className="font-mono font-bold text-[var(--color-text-primary)] text-xs flex items-center gap-1.5">
                                      <span>{po.preOrderNumber}</span>
                                      {(() => {
                                        const meta = formatBrandBadgeMeta(po.subBrand, subBrands, companySettings);
                                        return (
                                          <span style={meta.badgeStyle} className="text-[10px] px-1.5 py-0.2 rounded border font-bold">
                                            {meta.shortLabel}
                                          </span>
                                        );
                                      })()}
                                      {onOpenPreOrder && <ExternalLink size={10} className="text-gold-400" />}
                                    </div>
                                    <div className="text-[10px] text-[var(--color-text-muted)] truncate">
                                      {formatPreOrderProductLabel(po)} &bull; Qty {po.totalQty ?? po.qty}
                                    </div>
                                  </div>
                                  <div className="text-right shrink-0">
                                    <div className="font-mono font-bold text-[var(--color-text-primary)] text-xs">
                                      {formatBDT(po.totalAmount)}
                                    </div>
                                    <span className="inline-block text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)]">
                                      {po.status}
                                    </span>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </>
                      )}
                    </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
          </SafeModalPortal>
        );
      })()}

      {/* Add Customer Modal */}
      {showAddModal && (
        <SafeModalPortal
          isOpen={showAddModal}
          onClose={() => { if (!submitting) setShowAddModal(false); }}
          disableClose={submitting}
        >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 bg-[var(--color-overlay)] z-[90] flex items-center justify-center p-3 backdrop-blur-xs animate-fade-in"
          onClick={() => { if (!submitting) setShowAddModal(false); }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sm-glass-card sm-modal-enter rounded-2xl border border-[var(--color-border-primary)] max-w-md w-full shadow-[var(--shadow-dropdown)] overflow-hidden"
          >
            {/* Modal Header */}
            <div className="bg-[var(--color-surface-muted)]/55 border-b border-[var(--color-border-subtle)] p-4 flex justify-between items-center">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-gold-500 text-dark-bg font-bold flex items-center justify-center">
                  <UserPlus size={15} />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-[var(--color-text-primary)]">Add New Customer</h3>
                  <p className="text-[10px] text-[var(--color-text-muted)]">Create client profile in permanent ledger</p>
                </div>
              </div>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] p-1.5 rounded-lg hover:bg-[var(--color-surface-card-hover)] transition-colors cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            {/* Modal Form */}
            <form onSubmit={handleAddCustomerSubmit} className="p-4 space-y-3 text-xs">
              <div>
                <label className="block font-bold uppercase tracking-wider text-[var(--color-text-secondary)] mb-1 text-[10px]">
                  Customer Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Rahim Ahmed"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
                />
              </div>

              <div>
                <label className="block font-bold uppercase tracking-wider text-[var(--color-text-secondary)] mb-1 text-[10px]">
                  Phone Number (BD format) *
                </label>
                <input
                  type="text"
                  required
                  placeholder="017XXXXXXXX"
                  value={formPhone}
                  onChange={(e) => setFormPhone(e.target.value)}
                  className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-xs text-[var(--color-input-text)] font-mono placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
                />
              </div>

              <div>
                <label className="block font-bold uppercase tracking-wider text-[var(--color-text-secondary)] mb-1 text-[10px]">
                  Sub-brand Scope
                </label>
                <select
                  value={formSubBrand}
                  onChange={(e) => setFormSubBrand(e.target.value)}
                  className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-xs text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 cursor-pointer"
                >
                  <option value="">General Client (All Selling Brands)</option>
                  {activeAllowedBrands.map((sb) => (
                    <option key={sb.shortCode} value={sb.shortCode}>{sb.name} ({sb.shortCode})</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-bold uppercase tracking-wider text-[var(--color-text-secondary)] mb-1 text-[10px]">
                  Delivery Address
                </label>
                <textarea
                  rows={2}
                  placeholder="House, Road, Area, City..."
                  value={formAddress}
                  onChange={(e) => setFormAddress(e.target.value)}
                  className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
                />
              </div>

              <div>
                <label className="block font-bold uppercase tracking-wider text-[var(--color-text-secondary)] mb-1 text-[10px]">
                  Notes / Directives
                </label>
                <textarea
                  rows={2}
                  placeholder="Optional notes or delivery preferences..."
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
                />
              </div>

              <div className="flex gap-2 pt-2 border-t border-[var(--color-border-subtle)]">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="sm-btn-press flex-1 py-2 bg-[var(--color-surface-card-hover)] hover:bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-[var(--color-text-primary)] font-bold rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="sm-btn-press flex-1 py-2 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-extrabold rounded-xl shadow-xs cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  {submitting ? 'Adding...' : 'Save Customer'}
                </button>
              </div>
            </form>
          </div>
        </div>
        </SafeModalPortal>
      )}

      {/* Delete Confirmation Modal */}
      {customerToDelete && (
        <SafeModalPortal
          isOpen={Boolean(customerToDelete)}
          onClose={() => setCustomerToDelete(null)}
        >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 bg-[var(--color-overlay)] z-[95] flex items-center justify-center p-3 backdrop-blur-xs animate-fade-in"
          onClick={() => setCustomerToDelete(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sm-glass-card sm-modal-enter rounded-2xl border border-[var(--color-border-primary)] max-w-sm w-full p-5 shadow-[var(--shadow-dropdown)] space-y-3"
          >
            <div className="flex items-center gap-2 text-[var(--color-danger-text)]">
              <AlertCircle size={18} />
              <h3 className="font-bold text-sm text-[var(--color-text-primary)]">Delete Customer Record</h3>
            </div>
            <p className="text-xs text-[var(--color-text-secondary)] leading-relaxed">
              Are you sure you want to permanently delete <strong className="text-[var(--color-text-primary)]">{customerToDelete.name}</strong> ({customerToDelete.phone})?
            </p>
            <div className="flex gap-2 pt-2 border-t border-[var(--color-border-subtle)]">
              <button
                type="button"
                onClick={() => setCustomerToDelete(null)}
                className="sm-btn-press flex-1 py-2 bg-[var(--color-surface-card-hover)] hover:bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] text-[var(--color-text-primary)] font-bold rounded-xl text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteCustomer}
                className="sm-btn-press flex-1 py-2 bg-[var(--color-danger-bg)] hover:bg-[var(--color-danger-border)]/40 border border-[var(--color-danger-border)] text-[var(--color-danger-text)] font-bold rounded-xl text-xs cursor-pointer"
              >
                Confirm Delete
              </button>
            </div>
          </div>
        </div>
        </SafeModalPortal>
      )}
    </div>
  );
}
