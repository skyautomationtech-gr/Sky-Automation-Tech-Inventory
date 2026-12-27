import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DocumentData, QueryDocumentSnapshot } from '../../firebase/meteredFirestore';
import {
  AlertCircle,
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Database,
  Edit3,
  Eye,
  Filter,
  MoreVertical,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  Brand,
  Category,
  CompanySettings,
  PreOrder,
  PreOrderListFilterPreset,
  PreOrderPaymentState,
  PreOrderStatus,
  Product,
  RolePermissionsMap,
  Supplier,
  UserProfile,
} from '../../types';
import {
  PRE_ORDER_STATUSES,
  formatBDT,
  formatPreOrderProductLabel,
  hasPermission,
  isPreOrderAdminRole,
  isPreOrderOverdue,
  isPreOrderPartiallyReceived,
  normalizePreOrderItems,
} from '../../preOrders/constants';
import { imgUrl } from '../../utils/imgUrl';
import { getSuppliers } from '../../firebase/db';
import {
  PreOrderSortField,
  actorFromUser,
  migrateLegacyPreOrdersToItems,
  queryPreOrdersPage,
} from '../../firebase/preOrderDb';
import {
  Button,
  Card,
  ConfirmDialog,
  Input,
  SearchInput,
  Select,
  Skeleton,
  useToast,
} from '../../design-system';
import {
  OverdueTag,
  PartiallyReceivedTag,
  PreOrderStatusBadge,
  SubBrandBadge,
} from './PreOrderStatusBadge';
import {
  SubBrand,
} from '../../types';
import {
  getSellingSubBrands,
  getUserAllowedSubBrandIds,
} from '../../utils/subBrands';
import PreOrderDetailDrawer from './PreOrderDetailDrawer';
import PreOrderStatusDialog from './PreOrderStatusDialog';
import PreOrderIntegrityModal from './PreOrderIntegrityModal';

export interface AllPreOrdersViewProps {
  user: UserProfile;
  rolePermissions: RolePermissionsMap | null;
  categories: Category[];
  brands?: Brand[];
  products?: Product[];
  companySettings?: CompanySettings | null;
  subBrands?: SubBrand[];
  globalBrandFilter?: string;
  onCreateNew: () => void;
  onNavigate?: (tab: string, subAction?: string, initialId?: string | null) => void;
  initialSelectedPreOrderId?: string | null;
  onClearInitialSelected?: () => void;
  initialFilter?: PreOrderListFilterPreset | null;
  onClearInitialFilter?: () => void;
}

export const AllPreOrdersView: React.FC<AllPreOrdersViewProps> = ({
  user,
  rolePermissions,
  categories,
  brands,
  products,
  companySettings,
  subBrands,
  globalBrandFilter,
  onCreateNew,
  onNavigate,
  initialSelectedPreOrderId,
  onClearInitialSelected,
  initialFilter,
  onClearInitialFilter,
}) => {
  const isAdmin = isPreOrderAdminRole(user.role);
  const canView = hasPermission(user, rolePermissions, 'preOrderView');
  const canCreate = hasPermission(user, rolePermissions, 'preOrderCreate');

  const sellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: true, companySettings }),
    [subBrands, companySettings]
  );

  const allowedSubBrands = useMemo<string[] | undefined>(() => {
    if (isAdmin) return undefined;
    const ids = getUserAllowedSubBrandIds(user, subBrands, {
      includeInactive: true,
      companySettings,
    });
    return ids.length > 0 ? ids : sellingSubBrands.map((sb) => sb.shortCode);
  }, [isAdmin, user, subBrands, companySettings, sellingSubBrands]);

  const brandFilterOptions = useMemo(() => {
    const visible = isAdmin
      ? sellingSubBrands
      : sellingSubBrands.filter((sb) => !allowedSubBrands || allowedSubBrands.includes(sb.shortCode));
    const opts = [
      { value: 'ALL', label: 'All Sub-Brands' },
      ...visible.map((sb) => ({
        value: sb.shortCode,
        label: sb.active ? `${sb.shortCode} — ${sb.name}` : `${sb.shortCode} — ${sb.name} (Inactive)`,
      })),
    ];
    if (isAdmin) {
      opts.push({ value: 'LEGACY_SAT', label: 'Legacy (SAT)' });
    }
    return opts;
  }, [isAdmin, sellingSubBrands, allowedSubBrands]);

  // Filter & Search States
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedStatuses, setSelectedStatuses] = useState<PreOrderStatus[]>([]);
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);
  const statusMenuRef = useRef<HTMLDivElement>(null);

  const [subBrandFilter, setSubBrandFilter] = useState<string>(() =>
    globalBrandFilter && globalBrandFilter !== 'ALL' ? globalBrandFilter : 'ALL'
  );
  const [supplierFilter, setSupplierFilter] = useState<string>('ALL');
  const [paymentStateFilter, setPaymentStateFilter] = useState<'ALL' | PreOrderPaymentState>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [overdueOnly, setOverdueOnly] = useState(false);

  // Sorting & Cursor Pagination
  const [sortField, setSortField] = useState<PreOrderSortField>('createdAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [pageSize, setPageSize] = useState<25 | 50 | 100>(25);
  const [cursorState, setCursorState] = useState<{
    key: string;
    history: Array<QueryDocumentSnapshot<DocumentData> | null>;
    index: number;
  }>({
    key: '',
    history: [null],
    index: 0,
  });
  const [nextCursor, setNextCursor] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [hasMore, setHasMore] = useState(false);

  // Data States
  const [items, setItems] = useState<PreOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [indexNotice, setIndexNotice] = useState('');
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [activeDrawerId, setActiveDrawerId] = useState<string | null>(
    initialSelectedPreOrderId || null
  );
  const [drawerEditMode, setDrawerEditMode] = useState(false);
  const [openMenuRowId, setOpenMenuRowId] = useState<string | null>(null);
  const [statusTargetOrder, setStatusTargetOrder] = useState<PreOrder | null>(null);
  const [showIntegrityModal, setShowIntegrityModal] = useState(false);
  const [expandedRowIds, setExpandedRowIds] = useState<Record<string, boolean>>({});
  const [showMigrateConfirm, setShowMigrateConfirm] = useState(false);
  const [migratingLegacy, setMigratingLegacy] = useState(false);

  const toast = useToast();
  const canEdit = hasPermission(user, rolePermissions, 'preOrderEdit');
  const canUpdateStatus = hasPermission(user, rolePermissions, 'preOrderUpdateStatus');

  // Sync external initial selection (e.g. immediately after creating a Pre-Order)
  useEffect(() => {
    if (initialSelectedPreOrderId) {
      setActiveDrawerId(initialSelectedPreOrderId);
    }
  }, [initialSelectedPreOrderId]);

  // Apply filter preset coming from Overview Dashboard or Reminders
  useEffect(() => {
    if (!initialFilter) return;
    setSelectedStatuses(initialFilter.statuses ? [...initialFilter.statuses] : []);
    setSubBrandFilter(initialFilter.subBrand || 'ALL');
    setPaymentStateFilter(initialFilter.paymentState || 'ALL');
    setOverdueOnly(Boolean(initialFilter.overdueOnly));
    if (initialFilter.searchTerm !== undefined) {
      setSearchInput(initialFilter.searchTerm);
      setDebouncedSearch(initialFilter.searchTerm.trim());
    } else {
      setSearchInput('');
      setDebouncedSearch('');
    }
    setSupplierFilter('ALL');
    setDateFrom('');
    setDateTo('');
  }, [initialFilter]);

  useEffect(() => {
    if (globalBrandFilter && !initialFilter?.subBrand) {
      setSubBrandFilter(globalBrandFilter);
    }
  }, [globalBrandFilter, initialFilter?.subBrand]);

  // Close multi-select status dropdown & row actions menu on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (statusMenuRef.current && !statusMenuRef.current.contains(e.target as Node)) {
        setStatusMenuOpen(false);
      }
      setOpenMenuRowId(null);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // Load suppliers for dropdown filter & detail drawer
  useEffect(() => {
    getSuppliers()
      .then((list) => setSuppliers(list))
      .catch(() => {});
  }, []);

  // Debounce search input
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 280);
    return () => clearTimeout(t);
  }, [searchInput]);

  const allowedSubBrandsKey = allowedSubBrands ? allowedSubBrands.join(',') : '';
  const selectedStatusesKey = selectedStatuses.join(',');

  const filterKey = [
    debouncedSearch,
    selectedStatusesKey,
    subBrandFilter,
    allowedSubBrandsKey,
    supplierFilter,
    paymentStateFilter,
    dateFrom,
    dateTo,
    overdueOnly ? '1' : '0',
    sortField,
    sortDir,
    String(pageSize),
  ].join('|');

  const isSameFilterKey = cursorState.key === filterKey;
  const pageIndex = isSameFilterKey ? cursorState.index : 0;
  const currentCursor = isSameFilterKey ? (cursorState.history[cursorState.index] ?? null) : null;

  const fetchPage = useCallback(async () => {
    if (!canView) return;
    setLoading(true);
    setError('');
    setIndexNotice('');
    try {
      const res = await queryPreOrdersPage({
        pageSize,
        cursor: currentCursor,
        statuses: selectedStatuses,
        subBrand: subBrandFilter,
        allowedSubBrands,
        supplierId: supplierFilter,
        paymentState: paymentStateFilter,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        overdueOnly,
        searchTerm: debouncedSearch || undefined,
        sortField,
        sortDir,
      });
      setItems(res.items);
      setNextCursor(res.lastDoc);
      setHasMore(res.hasMore);
      if (res.indexNotice) setIndexNotice(res.indexNotice);
    } catch (err: any) {
      console.error('Failed to query Pre-Orders:', err);
      setError(err?.message || 'Unable to load Pre-Orders.');
    } finally {
      setLoading(false);
    }
  }, [
    canView,
    pageSize,
    currentCursor,
    filterKey,
    selectedStatusesKey,
    subBrandFilter,
    allowedSubBrandsKey,
    supplierFilter,
    paymentStateFilter,
    dateFrom,
    dateTo,
    overdueOnly,
    debouncedSearch,
    sortField,
    sortDir,
  ]);

  useEffect(() => {
    fetchPage();
  }, [fetchPage]);

  const handleSort = (field: PreOrderSortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(field === 'estimatedDeliveryDate' || field === 'preOrderNumber' ? 'asc' : 'desc');
    }
  };

  const renderSortIcon = (field: PreOrderSortField) => {
    if (sortField !== field) {
      return <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3.5 h-3.5 text-gold-400" />
    ) : (
      <ArrowDown className="w-3.5 h-3.5 text-gold-400" />
    );
  };

  const toggleStatusFilter = (status: PreOrderStatus) => {
    setSelectedStatuses((prev) =>
      prev.includes(status) ? prev.filter((s) => s !== status) : [...prev, status]
    );
  };

  const hasActiveFilters = Boolean(
    debouncedSearch ||
      selectedStatuses.length > 0 ||
      subBrandFilter !== 'ALL' ||
      supplierFilter !== 'ALL' ||
      paymentStateFilter !== 'ALL' ||
      dateFrom ||
      dateTo ||
      overdueOnly
  );

  const resetFilters = () => {
    setSearchInput('');
    setDebouncedSearch('');
    setSelectedStatuses([]);
    setSubBrandFilter('ALL');
    setSupplierFilter('ALL');
    setPaymentStateFilter('ALL');
    setDateFrom('');
    setDateTo('');
    setOverdueOnly(false);
    onClearInitialFilter?.();
  };

  const handleNextPage = () => {
    if (!hasMore || !nextCursor) return;
    setCursorState((prev) => {
      const baseHistory = prev.key === filterKey ? prev.history : [null];
      const baseIndex = prev.key === filterKey ? prev.index : 0;
      return {
        key: filterKey,
        history: [...baseHistory.slice(0, baseIndex + 1), nextCursor],
        index: baseIndex + 1,
      };
    });
  };

  const handlePrevPage = () => {
    if (pageIndex <= 0) return;
    setCursorState((prev) => {
      const baseHistory = prev.key === filterKey ? prev.history : [null];
      const baseIndex = prev.key === filterKey ? prev.index : 0;
      return {
        key: filterKey,
        history: baseHistory,
        index: Math.max(0, baseIndex - 1),
      };
    });
  };

  if (!canView) {
    return (
      <Card padding="lg" className="max-w-xl mx-auto mt-8 text-center">
        <AlertCircle className="w-10 h-10 text-rose-400 mx-auto mb-3" />
        <h2 className="text-base font-bold text-[var(--color-text-primary)]">
          Access Restricted
        </h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Your role does not currently have permission to view Pre-Orders (`preOrderView`).
        </p>
      </Card>
    );
  }

  return (
    <div className="max-w-[1600px] mx-auto space-y-5 sm-page-enter">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[var(--color-text-primary)] font-display tracking-tight">
            All Pre-Orders
          </h1>
          <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
            Track customer pre-orders, advance deposits, remaining dues, and supplier procurement
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {isAdmin && (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setShowMigrateConfirm(true)}
                isLoading={migratingLegacy}
                leftIcon={<Database className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />}
                title="Convert legacy single-product pre-orders to multi-item format (safe & idempotent)"
              >
                Migrate Old Pre-Orders
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setShowIntegrityModal(true)}
                leftIcon={<ShieldCheck className="w-3.5 h-3.5 text-gold-400" />}
              >
                Integrity Check
              </Button>
            </>
          )}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={fetchPage}
            leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
          >
            Refresh
          </Button>
          {canCreate && (
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={onCreateNew}
              leftIcon={<Plus className="w-4 h-4" />}
            >
              Create Pre-Order
            </Button>
          )}
        </div>
      </div>

      {initialFilter?.label && (
        <div className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] text-xs text-[var(--color-warning-text)]">
          <span>
            Dashboard Filter Preset: <strong>{initialFilter.label}</strong>
          </span>
          <button
            type="button"
            onClick={resetFilters}
            className="inline-flex items-center gap-1 font-semibold text-gold-400 hover:underline cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            Clear Preset
          </button>
        </div>
      )}

      {/* Filters Toolbar */}
      <Card padding="sm" className="space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-12 gap-2.5 items-center">
          {/* Search */}
          <div className="lg:col-span-4">
            <SearchInput
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onClear={() => setSearchInput('')}
              placeholder="Search PO-0001, phone, customer, product, SKU, supplier ref..."
              sizeVariant="md"
              isSoftUI={false}
            />
          </div>

          {/* Status Multi-Select */}
          <div className="lg:col-span-2 relative" ref={statusMenuRef}>
            <button
              type="button"
              onClick={() => setStatusMenuOpen((o) => !o)}
              className="w-full h-9 px-3 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-input-bg)] text-xs font-medium text-[var(--color-text-primary)] flex items-center justify-between cursor-pointer hover:border-gold-500/60 focus:outline-none focus:border-gold-500"
            >
              <span className="truncate flex items-center gap-1.5">
                <Filter className="w-3.5 h-3.5 text-[var(--color-text-muted)] shrink-0" />
                {selectedStatuses.length === 0
                  ? 'All Statuses'
                  : `${selectedStatuses.length} Status${selectedStatuses.length > 1 ? 'es' : ''}`}
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--color-text-muted)] shrink-0" />
            </button>

            {statusMenuOpen && (
              <div className="sm-dropdown-enter sm-glass-card absolute left-0 mt-1.5 w-64 z-40 rounded-xl border border-[var(--color-border-primary)] shadow-2xl p-2 space-y-1 max-h-72 overflow-y-auto scrollbar-thin">
                <div className="flex items-center justify-between px-2 py-1 border-b border-[var(--color-border-subtle)] mb-1">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]">
                    Filter Statuses
                  </span>
                  {selectedStatuses.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedStatuses([])}
                      className="text-[11px] font-semibold text-gold-400 hover:underline cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                {PRE_ORDER_STATUSES.map((st) => {
                  const checked = selectedStatuses.includes(st);
                  return (
                    <label
                      key={st}
                      className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-[var(--color-surface-card-hover)] cursor-pointer text-xs text-[var(--color-text-primary)]"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleStatusFilter(st)}
                        className="rounded border-[var(--color-border-primary)] text-gold-500 focus:ring-gold-500 accent-[#d4af37]"
                      />
                      <span className="truncate">{st}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {/* Sub-Brand */}
          <div className="lg:col-span-2">
            <Select
              options={brandFilterOptions}
              value={subBrandFilter}
              onChange={(val) => setSubBrandFilter(String(val))}
              searchable={false}
            />
          </div>

          {/* Payment State */}
          <div className="lg:col-span-2">
            <Select
              options={[
                { value: 'ALL', label: 'All Payment States' },
                { value: 'unpaid', label: 'Unpaid' },
                { value: 'partially_paid', label: 'Partially Paid' },
                { value: 'fully_paid', label: 'Fully Paid' },
                { value: 'refunded', label: 'Refunded' },
              ]}
              value={paymentStateFilter}
              onChange={(val) =>
                setPaymentStateFilter(val as 'ALL' | PreOrderPaymentState)
              }
              searchable={false}
            />
          </div>

          {/* Overdue Toggle */}
          <div className="lg:col-span-2 flex items-center gap-2">
            <button
              type="button"
              onClick={() => setOverdueOnly((v) => !v)}
              className={`flex-1 h-9 px-3 rounded-lg border text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer sm-btn-press ${
                overdueOnly
                  ? 'bg-rose-500/20 text-rose-300 border-rose-500/60'
                  : 'bg-[var(--color-input-bg)] text-[var(--color-text-secondary)] border-[var(--color-border-primary)] hover:border-rose-500/50'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              Overdue Only
            </button>
          </div>
        </div>

        {/* Second row: Supplier, Date From, Date To, Reset */}
        <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-[var(--color-border-subtle)]">
          <div className="w-56">
            <Select
              options={[
                { value: 'ALL', label: 'All Suppliers' },
                ...suppliers.map((s) => ({
                  value: s.id,
                  label: s.name,
                  sublabel: s.supplierCode,
                })),
              ]}
              value={supplierFilter}
              onChange={(val) => setSupplierFilter(String(val || 'ALL'))}
              searchable
            />
          </div>

          <div className="flex items-center gap-2 text-xs text-[var(--color-text-muted)]">
            <span className="font-medium">Order Date:</span>
            <Input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              sizeVariant="sm"
              className="w-36"
              aria-label="Order date from"
            />
            <span>to</span>
            <Input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              sizeVariant="sm"
              className="w-36"
              aria-label="Order date to"
            />
          </div>

          {hasActiveFilters && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={resetFilters}
              leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
              className="ml-auto"
            >
              Reset Filters
            </Button>
          )}
        </div>
      </Card>

      {/* Optional Index Fallback Notice */}
      {indexNotice && (
        <div className="px-4 py-2.5 rounded-xl bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] text-xs text-[var(--color-warning-text)] flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{indexNotice}</span>
        </div>
      )}

      {/* Error State */}
      {error && (
        <Card padding="md" className="border-[var(--color-danger-border)] bg-[var(--color-danger-bg)]">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-sm text-[var(--color-danger-text)]">
              <AlertCircle className="w-5 h-5 shrink-0" />
              <span>{error}</span>
            </div>
            <Button type="button" variant="secondary" size="sm" onClick={fetchPage}>
              Retry
            </Button>
          </div>
        </Card>
      )}

      {/* Wide Data Table */}
      <Card padding="none" className="overflow-hidden">
        <div className="overflow-x-auto max-h-[68vh] scrollbar-thin">
          <table className="w-full text-left border-collapse min-w-[1160px]">
            <thead className="sticky top-0 z-20 bg-[var(--color-table-header-bg)] backdrop-blur-sm border-b border-[var(--color-border-primary)] text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]">
              <tr>
                <th className="px-4 py-3 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => handleSort('preOrderNumber')}
                    className="inline-flex items-center gap-1 hover:text-[var(--color-text-primary)] cursor-pointer"
                  >
                    Pre-Order No {renderSortIcon('preOrderNumber')}
                  </button>
                </th>
                <th className="px-4 py-3 whitespace-nowrap">Customer</th>
                <th className="px-4 py-3 whitespace-nowrap">Product</th>
                <th className="px-4 py-3 whitespace-nowrap">Status</th>
                <th className="px-4 py-3 whitespace-nowrap text-right">
                  <button
                    type="button"
                    onClick={() => handleSort('totalAmount')}
                    className="inline-flex items-center gap-1 hover:text-[var(--color-text-primary)] cursor-pointer ml-auto"
                  >
                    Total {renderSortIcon('totalAmount')}
                  </button>
                </th>
                <th className="px-4 py-3 whitespace-nowrap text-right">Advance Paid</th>
                <th className="px-4 py-3 whitespace-nowrap text-right">
                  <button
                    type="button"
                    onClick={() => handleSort('dueAmount')}
                    className="inline-flex items-center gap-1 hover:text-[var(--color-text-primary)] cursor-pointer ml-auto"
                  >
                    Due {renderSortIcon('dueAmount')}
                  </button>
                </th>
                <th className="px-4 py-3 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => handleSort('estimatedDeliveryDate')}
                    className="inline-flex items-center gap-1 hover:text-[var(--color-text-primary)] cursor-pointer"
                  >
                    Expected Arrival {renderSortIcon('estimatedDeliveryDate')}
                  </button>
                </th>
                <th className="px-4 py-3 whitespace-nowrap">Supplier</th>
                <th className="px-4 py-3 whitespace-nowrap">Brand</th>
                <th className="px-4 py-3 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => handleSort('createdAt')}
                    className="inline-flex items-center gap-1 hover:text-[var(--color-text-primary)] cursor-pointer"
                  >
                    Created {renderSortIcon('createdAt')}
                  </button>
                </th>
                <th className="px-4 py-3 whitespace-nowrap text-right">Actions</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-[var(--color-border-subtle)] text-xs">
              {loading ? (
                Array.from({ length: 6 }).map((_, idx) => (
                  <tr key={idx}>
                    <td colSpan={12} className="px-4 py-2.5">
                      <Skeleton variant="table-row" />
                    </td>
                  </tr>
                ))
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={12} className="px-6 py-14 text-center">
                    <div className="max-w-sm mx-auto space-y-3">
                      <div className="w-12 h-12 rounded-2xl bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] flex items-center justify-center mx-auto">
                        <Package className="w-6 h-6" />
                      </div>
                      <h3 className="text-sm font-bold text-[var(--color-text-primary)]">
                        {hasActiveFilters
                          ? 'No matching Pre-Orders found'
                          : 'No Pre-Orders created yet'}
                      </h3>
                      <p className="text-xs text-[var(--color-text-muted)]">
                        {hasActiveFilters
                          ? 'Try adjusting your search keywords, date range, or status filters.'
                          : 'Create your first customer pre-order to begin tracking China imports and advance deposits.'}
                      </p>
                      <div className="pt-1 flex items-center justify-center gap-2">
                        {hasActiveFilters && (
                          <Button variant="secondary" size="sm" onClick={resetFilters}>
                            Clear Filters
                          </Button>
                        )}
                        {canCreate && (
                          <Button
                            variant="primary"
                            size="sm"
                            leftIcon={<Plus className="w-3.5 h-3.5" />}
                            onClick={onCreateNew}
                          >
                            Create Pre-Order
                          </Button>
                        )}
                      </div>
                    </div>
                  </td>
                </tr>
              ) : (
                items.map((row) => {
                  const overdue = isPreOrderOverdue(
                    row.estimatedDeliveryDate,
                    row.status,
                    row.stockReceived
                  );
                  const rowItems = normalizePreOrderItems(row);
                  const primaryItem = rowItems[0];
                  const thumbUrl =
                    primaryItem?.thumbUrl ||
                    row.productThumb ||
                    primaryItem?.imageUrl ||
                    row.productImage;
                  const totalQty = row.totalQty ?? rowItems.reduce((s, it) => s + (Number(it.qty) || 0), 0);
                  const totalReceived = rowItems.reduce(
                    (s, it) => s + (Number(it.receivedQty) || 0),
                    0
                  ) || row.stockReceivedQty || 0;
                  const partiallyReceived = isPreOrderPartiallyReceived(row);
                  const isExpanded = Boolean(expandedRowIds[row.id]);
                  const hasMultipleLines = rowItems.length > 1;

                  return (
                    <React.Fragment key={row.id}>
                    <tr
                      onClick={() => setActiveDrawerId(row.id)}
                      className="hover:bg-[var(--color-table-row-hover)] transition-colors cursor-pointer"
                    >
                      <td className="px-4 py-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setActiveDrawerId(row.id);
                          }}
                          className="font-mono font-bold text-gold-400 hover:underline cursor-pointer"
                        >
                          {row.preOrderNumber}
                        </button>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="font-semibold text-[var(--color-text-primary)] truncate max-w-[160px]">
                          {row.customerName}
                        </div>
                        <div className="text-[11px] font-mono text-[var(--color-text-muted)]">
                          {row.customerPhone}
                        </div>
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5 min-w-[220px] max-w-[290px]">
                          {thumbUrl ? (
                            <img
                              src={imgUrl(thumbUrl, 'thumb')}
                              alt={primaryItem?.productName || row.productName}
                              loading="lazy"
                              decoding="async"
                              className="w-8 h-8 rounded-lg object-cover border border-[var(--color-border-primary)] shrink-0"
                            />
                          ) : (
                            <div className="w-8 h-8 rounded-lg bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] flex items-center justify-center shrink-0">
                              <Package className="w-4 h-4" />
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-[var(--color-text-primary)] truncate">
                              {formatPreOrderProductLabel(row)}
                            </div>
                            <div className="text-[11px] text-[var(--color-text-muted)] flex flex-wrap items-center gap-1.5">
                              <span>
                                {rowItems.length} item{rowItems.length > 1 ? 's' : ''} ·{' '}
                                <span className="font-mono font-bold">{totalQty}</span> pcs
                              </span>
                              {primaryItem?.sku && !hasMultipleLines ? (
                                <span>• {primaryItem.sku}</span>
                              ) : null}
                              {hasMultipleLines && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setExpandedRowIds((prev) => ({
                                      ...prev,
                                      [row.id]: !prev[row.id],
                                    }));
                                  }}
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[var(--color-surface-muted)] text-[10px] font-semibold text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer"
                                >
                                  {isExpanded ? 'Hide items' : `+${rowItems.length - 1} lines`}
                                  <ChevronDown
                                    className={`w-3 h-3 transition-transform ${
                                      isExpanded ? 'rotate-180' : ''
                                    }`}
                                  />
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex flex-col items-start gap-1">
                          <PreOrderStatusBadge status={row.status} size="xs" />
                          {partiallyReceived && <PartiallyReceivedTag />}
                          {row.convertedInvoiceNumber && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-[var(--color-success-bg)] text-[var(--color-success-text)] border border-[var(--color-success-border)]">
                              {row.convertedInvoiceNumber}
                            </span>
                          )}
                          {!row.convertedSaleId && totalReceived > 0 && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)]">
                              Reserved: {totalReceived}/{totalQty}
                            </span>
                          )}
                          {row.status === 'Cancelled' &&
                            (row.advancePaid || 0) - (row.refundedAmount || 0) > 0 && (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)]">
                                Refund required
                              </span>
                            )}
                        </div>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap text-right font-mono font-bold tabular-nums text-[var(--color-text-primary)]">
                        {formatBDT(row.totalAmount)}
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap text-right font-mono tabular-nums">
                        <div className="font-semibold text-emerald-400">
                          {formatBDT(row.advancePaid)}
                        </div>
                        {(row.pendingAmount || 0) > 0 && (
                          <div className="text-[10px] text-amber-400">
                            +{formatBDT(row.pendingAmount)} pending
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap text-right font-mono font-bold tabular-nums">
                        <span
                          className={
                            row.dueAmount > 0
                              ? 'text-amber-400'
                              : 'text-[var(--color-text-muted)]'
                          }
                        >
                          {formatBDT(row.dueAmount)}
                        </span>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[var(--color-text-secondary)]">
                            {row.estimatedDeliveryDate || '—'}
                          </span>
                          {overdue && <OverdueTag />}
                        </div>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="text-[var(--color-text-primary)] truncate max-w-[140px]">
                          {row.supplierName || '—'}
                        </div>
                        {row.supplierOrderRef && (
                          <div className="text-[10px] font-mono text-[var(--color-text-muted)] truncate max-w-[140px]">
                            {row.supplierOrderRef}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <SubBrandBadge subBrand={row.subBrand} subBrands={subBrands} />
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap font-mono text-[var(--color-text-muted)]">
                        {new Date(row.createdAt).toLocaleDateString('en-GB', {
                          day: '2-digit',
                          month: 'short',
                          year: '2-digit',
                        })}
                      </td>

                      <td
                        className="px-4 py-3 whitespace-nowrap text-right relative"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            leftIcon={<Eye className="w-3.5 h-3.5" />}
                            onClick={() => {
                              setDrawerEditMode(false);
                              setActiveDrawerId(row.id);
                            }}
                          >
                            View
                          </Button>
                          <button
                            type="button"
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenMenuRowId((prev) => (prev === row.id ? null : row.id));
                            }}
                            className="w-7 h-7 rounded-md inline-flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] cursor-pointer"
                            aria-label={`Actions for ${row.preOrderNumber}`}
                          >
                            <MoreVertical className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {openMenuRowId === row.id && (
                          <div
                            onMouseDown={(e) => e.stopPropagation()}
                            className="sm-dropdown-enter sm-glass-card absolute right-4 top-11 z-40 w-44 rounded-xl border border-[var(--color-border-primary)] shadow-2xl p-1 text-left"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuRowId(null);
                                setDrawerEditMode(false);
                                setActiveDrawerId(row.id);
                              }}
                              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />
                              View Details
                            </button>
                            {canEdit &&
                              !['Delivered', 'Cancelled', 'Refunded'].includes(row.status) && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenMenuRowId(null);
                                    setDrawerEditMode(true);
                                    setActiveDrawerId(row.id);
                                  }}
                                  className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] cursor-pointer"
                                >
                                  <Edit3 className="w-3.5 h-3.5 text-gold-400" />
                                  Edit Pre-Order
                                </button>
                              )}
                            {canUpdateStatus &&
                              row.status !== 'Delivered' &&
                              row.status !== 'Refunded' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenMenuRowId(null);
                                    setStatusTargetOrder(row);
                                  }}
                                  className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] cursor-pointer"
                                >
                                  <ArrowRightLeft className="w-3.5 h-3.5 text-sky-400" />
                                  Update Status
                                </button>
                              )}
                          </div>
                        )}
                      </td>
                    </tr>
                    {isExpanded && hasMultipleLines && (
                      <tr className="bg-[var(--color-surface-muted)]/35">
                        <td colSpan={12} className="px-6 py-2.5">
                          <div className="rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] overflow-hidden">
                            <table className="w-full text-[11px] text-left">
                              <thead className="bg-[var(--color-table-header-bg)] text-[var(--color-text-muted)] uppercase tracking-wider">
                                <tr>
                                  <th className="px-3 py-1.5">Line Item</th>
                                  <th className="px-3 py-1.5">Variant / Color / Model</th>
                                  <th className="px-3 py-1.5 text-right">Qty</th>
                                  <th className="px-3 py-1.5 text-right">Received</th>
                                  <th className="px-3 py-1.5 text-right">Unit Price</th>
                                  <th className="px-3 py-1.5 text-right">Line Total</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[var(--color-border-subtle)]">
                                {rowItems.map((it) => {
                                  const varText = [it.model, it.variant, it.color]
                                    .filter(Boolean)
                                    .join(' / ');
                                  return (
                                    <tr key={it.itemId}>
                                      <td className="px-3 py-1.5 font-medium text-[var(--color-text-primary)]">
                                        {it.productName}
                                        {it.sku ? (
                                          <span className="ml-1.5 font-mono text-[10px] text-[var(--color-text-muted)]">
                                            ({it.sku})
                                          </span>
                                        ) : null}
                                      </td>
                                      <td className="px-3 py-1.5 text-[var(--color-text-secondary)]">
                                        {varText || '—'}
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono font-semibold text-[var(--color-text-primary)]">
                                        {it.qty}
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono text-[var(--color-text-secondary)]">
                                        {it.receivedQty || 0}/{it.qty}
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono text-[var(--color-text-primary)]">
                                        {formatBDT(it.sellingUnitPrice)}
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono font-bold text-[var(--color-text-primary)]">
                                        {formatBDT(it.lineTotal ?? it.qty * it.sellingUnitPrice)}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </td>
                      </tr>
                    )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Cursor Pagination Footer */}
        <div className="px-4 py-3 border-t border-[var(--color-border-subtle)] bg-[var(--color-table-header-bg)]/60 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-[var(--color-text-muted)]">
            <span>Rows per page:</span>
            <div className="w-20">
              <Select
                options={[
                  { value: 25, label: '25' },
                  { value: 50, label: '50' },
                  { value: 100, label: '100' },
                ]}
                value={pageSize}
                onChange={(val) => setPageSize(Number(val) as 25 | 50 | 100)}
                searchable={false}
                size="sm"
              />
            </div>
            <span className="ml-2 font-mono">
              Showing {items.length} record{items.length === 1 ? '' : 's'} (Page{' '}
              {pageIndex + 1})
            </span>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={pageIndex === 0 || loading}
              onClick={handlePrevPage}
              leftIcon={<ChevronLeft className="w-3.5 h-3.5" />}
            >
              Previous
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={!hasMore || loading}
              onClick={handleNextPage}
              rightIcon={<ChevronRight className="w-3.5 h-3.5" />}
            >
              Next
            </Button>
          </div>
        </div>
      </Card>

      {/* Slide-Over Detail & Edit Drawer */}
      <PreOrderDetailDrawer
        preOrderId={activeDrawerId}
        isOpen={Boolean(activeDrawerId)}
        initialEditMode={drawerEditMode}
        onClose={() => {
          setActiveDrawerId(null);
          setDrawerEditMode(false);
          onClearInitialSelected?.();
        }}
        user={user}
        rolePermissions={rolePermissions}
        categories={categories}
        brands={brands}
        products={products}
        suppliers={suppliers}
        companySettings={companySettings}
        subBrands={subBrands}
        onNavigate={onNavigate}
        onUpdated={fetchPage}
      />

      {/* Quick Update Status Dialog */}
      <PreOrderStatusDialog
        isOpen={Boolean(statusTargetOrder)}
        onClose={() => setStatusTargetOrder(null)}
        order={statusTargetOrder}
        user={user}
        onUpdated={fetchPage}
      />

      {/* Admin Integrity Check Modal */}
      {isAdmin && (
        <PreOrderIntegrityModal
          isOpen={showIntegrityModal}
          onClose={() => setShowIntegrityModal(false)}
          onSelectPreOrder={(poId) => {
            setDrawerEditMode(false);
            setActiveDrawerId(poId);
          }}
        />
      )}

      {/* One-time Idempotent Legacy Migration ConfirmDialog */}
      {isAdmin && (
        <ConfirmDialog
          isOpen={showMigrateConfirm}
          onClose={() => !migratingLegacy && setShowMigrateConfirm(false)}
          onConfirm={async () => {
            if (migratingLegacy) return;
            setMigratingLegacy(true);
            try {
              const res = await migrateLegacyPreOrdersToItems(actorFromUser(user));
              if (res.errors.length > 0) {
                toast.warning(
                  `Migrated ${res.migrated} pre-orders (${res.skipped} already up-to-date), with ${res.errors.length} error(s).`
                );
              } else if (res.migrated === 0) {
                toast.info(
                  `All ${res.scanned} pre-orders are already in multi-item format.`
                );
              } else {
                toast.success(
                  `Migrated ${res.migrated} legacy pre-order(s) to multi-item format (${res.skipped} skipped).`
                );
              }
              setShowMigrateConfirm(false);
              await fetchPage();
            } catch (err: any) {
              toast.error(err?.message || 'Legacy pre-order migration failed.');
            } finally {
              setMigratingLegacy(false);
            }
          }}
          title="Migrate Old Pre-Orders to Items Format?"
          message="This safe, idempotent action converts older single-product pre-orders into the new multi-item line format, adds search keywords, and strips any private cost fields from root pre-order documents without changing totals, payments, or statuses."
          confirmLabel={migratingLegacy ? 'Migrating...' : 'Run Migration'}
          variant="warning"
          isLoading={migratingLegacy}
        />
      )}
    </div>
  );
};

export default AllPreOrdersView;
