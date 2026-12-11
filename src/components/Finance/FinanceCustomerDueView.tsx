import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Banknote,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Loader2,
  Search,
  ShieldCheck,
  Truck,
  UserCheck,
} from 'lucide-react';
import type { DocumentSnapshot } from 'firebase/firestore';
import type {
  FinCourier,
  FinSettings,
  Order,
  PreOrder,
} from '../../types';
import {
  getDefaultFinSettings,
  getFinCouriers,
  getFinSettings,
} from '../../finance/finDb';
import {
  buildCustomerDueBreakdown,
  exportFinanceTableToExcel,
  exportFinanceTableToPdf,
  fetchCustomerDuePage,
  type CustomerDueOrderItem,
} from '../../finance/salesAnalytics';
import type { FinanceTabCommonProps } from '../../finance/tabRegistry';
import { formatBDTAmount, formatDigits, formatFinDateLabel, roundMoney2 } from '../../finance/format';
import { recordOrderPayment } from '../../firebase/db';
import { formatBrandBadgeMeta, getSellingSubBrands } from '../../utils/subBrands';
import { Badge, Button, Card, EmptyState, Modal, useToast } from '../../design-system';
import { FinanceHeaderBar } from './FinanceHeaderBar';
import { NumberInput } from './NumberInput';

const PAGE_SIZE = 30;
const NON_CASH_METHODS = new Set(['bKash', 'Nagad', 'Rocket', 'City Bank']);

export const FinanceCustomerDueView: React.FC<FinanceTabCommonProps> = ({
  user,
  subBrands,
  companySettings,
  onNavigate,
  onOpenOrder,
}) => {
  const { showToast } = useToast();

  const [settings, setSettings] = useState<FinSettings>(getDefaultFinSettings);
  const [couriers, setCouriers] = useState<FinCourier[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [preOrders, setPreOrders] = useState<PreOrder[]>([]);
  const [orderHasMore, setOrderHasMore] = useState(false);
  const [orderLastDoc, setOrderLastDoc] = useState<DocumentSnapshot | null>(null);
  const [preOrderHasMore, setPreOrderHasMore] = useState(false);
  const [preOrderLastDoc, setPreOrderLastDoc] = useState<DocumentSnapshot | null>(null);
  const [loadingMoreOrders, setLoadingMoreOrders] = useState(false);
  const [loadingMorePos, setLoadingMorePos] = useState(false);
  const [coa2100Balance, setCoa2100Balance] = useState(0);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters
  const [brandFilter, setBrandFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [duePage, setDuePage] = useState(0);
  const [advPage, setAdvPage] = useState(0);
  const [exporting, setExporting] = useState<'excel' | 'pdf' | null>(null);

  // Collect Payment Modal (reuses recordOrderPayment + payments_txn_locks)
  const [collectTarget, setCollectTarget] = useState<CustomerDueOrderItem | null>(null);
  const [collectAmount, setCollectAmount] = useState<number | null>(0);
  const [collectMethod, setCollectMethod] = useState<string>('Cash');
  const [collectRefNo, setCollectRefNo] = useState('');
  const [collectSubmitting, setCollectSubmitting] = useState(false);
  const [collectError, setCollectError] = useState<string | null>(null);

  const loadWorkspace = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const [loadedSettings, loadedCouriers, page] = await Promise.all([
          getFinSettings({ forceRefresh }),
          getFinCouriers({ forceRefresh }),
          fetchCustomerDuePage({ pageSize: PAGE_SIZE, includeSummary: true, forceRefresh }),
        ]);
        setSettings(loadedSettings);
        setCouriers(loadedCouriers);
        setOrders(page.orders);
        setPreOrders(page.preOrders);
        setOrderHasMore(page.orderHasMore);
        setOrderLastDoc(page.orderLastDoc);
        setPreOrderHasMore(page.preOrderHasMore);
        setPreOrderLastDoc(page.preOrderLastDoc);
        setCoa2100Balance(page.coa2100Balance);
      } catch (err: any) {
        const msg = err?.message || 'Failed to load Customer Due & Advances workspace.';
        setErrorMsg(msg);
        showToast(msg, 'error');
      } finally {
        setLoading(false);
      }
    },
    [showToast]
  );

  const handleLoadMoreOrders = async () => {
    if (!orderHasMore || !orderLastDoc || loadingMoreOrders) return;
    setLoadingMoreOrders(true);
    try {
      const page = await fetchCustomerDuePage({
        orderCursor: orderLastDoc,
        loadOrders: true,
        loadPreOrders: false,
        includeSummary: false,
        pageSize: PAGE_SIZE,
      });
      setOrders((prev) => {
        const seen = new Set(prev.map((o) => o.id));
        return [...prev, ...page.orders.filter((o) => !seen.has(o.id))];
      });
      setOrderHasMore(page.orderHasMore);
      setOrderLastDoc(page.orderLastDoc);
    } catch (err: any) {
      showToast(err?.message || 'Could not load more due orders.', 'error');
    } finally {
      setLoadingMoreOrders(false);
    }
  };

  const handleLoadMorePreOrders = async () => {
    if (!preOrderHasMore || !preOrderLastDoc || loadingMorePos) return;
    setLoadingMorePos(true);
    try {
      const page = await fetchCustomerDuePage({
        preOrderCursor: preOrderLastDoc,
        loadOrders: false,
        loadPreOrders: true,
        includeSummary: false,
        pageSize: PAGE_SIZE,
      });
      setPreOrders((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        return [...prev, ...page.preOrders.filter((p) => !seen.has(p.id))];
      });
      setPreOrderHasMore(page.preOrderHasMore);
      setPreOrderLastDoc(page.preOrderLastDoc);
    } catch (err: any) {
      showToast(err?.message || 'Could not load more pre-order advances.', 'error');
    } finally {
      setLoadingMorePos(false);
    }
  };

  useEffect(() => {
    void loadWorkspace(false);
  }, [loadWorkspace]);

  const numFmt = settings.numberFormat;
  const fmt = useCallback((amt: number) => formatBDTAmount(amt, numFmt), [numFmt]);
  const sellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { companySettings }),
    [subBrands, companySettings]
  );

  const breakdown = useMemo(
    () =>
      buildCustomerDueBreakdown({
        orders,
        preOrders,
        couriers,
        coa2100Balance,
        brandFilter,
        searchQuery,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
      }),
    [orders, preOrders, couriers, coa2100Balance, brandFilter, searchQuery, startDate, endDate]
  );

  useEffect(() => {
    setDuePage(0);
    setAdvPage(0);
  }, [brandFilter, searchQuery, startDate, endDate]);

  const dueTotalPages = Math.max(1, Math.ceil(breakdown.customerGroups.length / PAGE_SIZE));
  const pagedCustomerGroups = useMemo(() => {
    const idx = Math.min(duePage, dueTotalPages - 1);
    return breakdown.customerGroups.slice(idx * PAGE_SIZE, (idx + 1) * PAGE_SIZE);
  }, [breakdown.customerGroups, duePage, dueTotalPages]);

  const advTotalPages = Math.max(1, Math.ceil(breakdown.advancesRows.length / PAGE_SIZE));
  const pagedAdvancesRows = useMemo(() => {
    const idx = Math.min(advPage, advTotalPages - 1);
    return breakdown.advancesRows.slice(idx * PAGE_SIZE, (idx + 1) * PAGE_SIZE);
  }, [breakdown.advancesRows, advPage, advTotalPages]);

  const toggleGroup = (key: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const openCollectModal = (item: CustomerDueOrderItem) => {
    setCollectTarget(item);
    setCollectAmount(item.productDue);
    setCollectMethod('Cash');
    setCollectRefNo('');
    setCollectError(null);
  };

  const handleConfirmCollect = async () => {
    if (!collectTarget || collectSubmitting) return;
    const amt = roundMoney2(collectAmount || 0);
    if (!(amt > 0)) {
      setCollectError('Enter a payment amount greater than ৳0.00.');
      return;
    }
    const maxAllowed = roundMoney2(collectTarget.productDue + collectTarget.deliveryChargeBilled);
    if (amt > maxAllowed) {
      setCollectError(`Amount cannot exceed order remaining balance (${fmt(maxAllowed)}).`);
      return;
    }
    if (NON_CASH_METHODS.has(collectMethod) && !collectRefNo.trim()) {
      setCollectError(`Transaction ID / Reference is required for ${collectMethod} to prevent duplicates.`);
      return;
    }
    setCollectSubmitting(true);
    setCollectError(null);
    try {
      await recordOrderPayment(
        collectTarget.orderId,
        amt,
        collectMethod,
        user.id,
        user.name || user.email || 'Super Admin',
        collectRefNo.trim() ? { referenceNo: collectRefNo.trim() } : undefined
      );
      showToast(`Collected ${fmt(amt)} for ${collectTarget.invoiceLabel}.`, 'success');
      setCollectTarget(null);
      await loadWorkspace(true);
    } catch (err: any) {
      setCollectError(err?.message || 'Failed to record customer due payment.');
    } finally {
      setCollectSubmitting(false);
    }
  };

  const handleExport = async (kind: 'excel' | 'pdf') => {
    if (exporting) return;
    setExporting(kind);
    try {
      const columns = [
        { key: 'brand', header: 'Brand', width: 12 },
        { key: 'customer', header: 'Customer', width: 22 },
        { key: 'phone', header: 'Phone', width: 16 },
        { key: 'orders', header: 'Orders', numeric: false, width: 10 },
        { key: 'oldestDate', header: 'Oldest Due', width: 14 },
        { key: 'age0_7', header: '0-7d', numeric: true, width: 14 },
        { key: 'age8_30', header: '8-30d', numeric: true, width: 14 },
        { key: 'age31', header: '31+d', numeric: true, width: 14 },
        { key: 'totalDue', header: 'Product Due', numeric: true, width: 16 },
      ];
      const rows = breakdown.customerGroups.map((g) => ({
        brand: g.sellingBrand,
        customer: g.customerName,
        phone: g.customerPhone || '—',
        orders: g.orderCount,
        oldestDate: g.oldestDueDate,
        age0_7: g.bucket0_7,
        age8_30: g.bucket8_30,
        age31: g.bucket31Plus,
        totalDue: g.totalDue,
      }));
      const filterSummary = `Brand: ${brandFilter} | Date: ${startDate || 'All'} to ${endDate || 'Today'}`;
      if (kind === 'excel') {
        await exportFinanceTableToExcel({
          title: 'Customer Due & Aging Report',
          filename: `customer_due_${brandFilter.toLowerCase()}`,
          brandCode: brandFilter,
          filterSummary,
          columns,
          rows,
          subBrands,
          companySettings,
        });
      } else {
        await exportFinanceTableToPdf({
          title: 'Customer Due & Aging Report',
          filename: `customer_due_${brandFilter.toLowerCase()}`,
          brandCode: brandFilter,
          filterSummary,
          columns,
          rows,
          kpis: [
            { label: 'Total Customer Due', value: fmt(breakdown.totalCustomerDue) },
            { label: 'Courier COD in Transit', value: fmt(breakdown.totalCourierCodInTransit) },
            { label: 'Advances Held (PO)', value: fmt(breakdown.operationalAdvancesTotal) },
            { label: 'COA 2100 Balance', value: fmt(breakdown.coa2100Balance) },
          ],
          numberFormat: numFmt,
          subBrands,
          companySettings,
        });
      }
      showToast(`Exported Customer Due ${kind.toUpperCase()}.`, 'success');
    } catch (err: any) {
      showToast(err?.message || `Export failed.`, 'error');
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="space-y-4">
      <FinanceHeaderBar
        activeTab="fin_customer_due"
        onNavigate={onNavigate}
        settings={settings}
        loading={loading}
        onRefresh={() => void loadWorkspace(true)}
        numberFormat={numFmt}
      />

      {errorMsg && (
        <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
          <AlertCircle size={14} className="shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Filters & Exports */}
      <Card padding="sm">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={brandFilter}
              onChange={(e) => setBrandFilter(e.target.value)}
              aria-label="Filter by brand"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
            >
              <option value="ALL">All Brands</option>
              {sellingSubBrands.map((sb) => (
                <option key={sb.shortCode} value={sb.shortCode}>
                  {sb.name} ({sb.shortCode})
                </option>
              ))}
            </select>

            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Customer, phone, INV/PO..."
                className="pl-7 pr-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white w-48"
              />
            </div>

            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              aria-label="Start date"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs font-mono text-slate-900 dark:text-white"
            />
            <span className="text-xs text-slate-400">to</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              aria-label="End date"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs font-mono text-slate-900 dark:text-white"
            />
            {(startDate || endDate) && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  setStartDate('');
                  setEndDate('');
                }}
              >
                Clear Dates
              </Button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="xs"
              disabled={exporting !== null}
              isLoading={exporting === 'excel'}
              onClick={() => void handleExport('excel')}
              leftIcon={<FileSpreadsheet size={12} />}
            >
              Excel
            </Button>
            <Button
              variant="outline"
              size="xs"
              disabled={exporting !== null}
              isLoading={exporting === 'pdf'}
              onClick={() => void handleExport('pdf')}
              leftIcon={<Download size={12} />}
            >
              PDF
            </Button>
          </div>
        </div>
      </Card>

      {/* (a) CUSTOMERS WHO OWE US (Own delivery / credit orders, delivery excluded, per brand+customer) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card padding="sm">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Customers Owe Us (Product Only)
          </div>
          <div className="mt-1 text-lg font-mono font-bold text-slate-900 dark:text-white">
            {fmt(breakdown.totalCustomerDue)}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            Delivery excluded · Excludes external COD
          </div>
        </Card>
        <Card padding="sm">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Aging 0–7 Days
          </div>
          <div className="mt-1 text-lg font-mono font-bold text-emerald-700 dark:text-emerald-400">
            {fmt(breakdown.agingSummary.bucket0_7)}
          </div>
        </Card>
        <Card padding="sm">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Aging 8–30 Days
          </div>
          <div className="mt-1 text-lg font-mono font-bold text-amber-700 dark:text-[#E2C255]">
            {fmt(breakdown.agingSummary.bucket8_30)}
          </div>
        </Card>
        <Card padding="sm">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Aging 31+ Days
          </div>
          <div className="mt-1 text-lg font-mono font-bold text-rose-600 dark:text-rose-400">
            {fmt(breakdown.agingSummary.bucket31Plus)}
          </div>
        </Card>
      </div>

      <Card
        header={
          <div className="flex items-center justify-between w-full">
            <div className="flex items-center gap-2">
              <UserCheck size={15} className="text-[#D4AF37]" />
              <div>
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                  (a) Customers Who Owe Us ({formatDigits(breakdown.customerGroups.length, numFmt)})
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Grouped separately per brand &amp; customer. External courier COD is excluded.
                </p>
              </div>
            </div>
          </div>
        }
        padding="none"
      >
        {loading ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 size={15} className="animate-spin text-[#D4AF37]" />
            <span>Loading customer receivables...</span>
          </div>
        ) : pagedCustomerGroups.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<CheckCircle2 size={24} className="text-emerald-500" />}
              title="No Customer Product Dues"
              description="No own-delivery / credit orders currently carry unpaid product balances matching these filters."
            />
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {pagedCustomerGroups.map((group) => {
              const isOpen = expandedGroups.has(group.groupKey);
              const brandMeta = formatBrandBadgeMeta(group.sellingBrand, subBrands, companySettings);
              return (
                <div key={group.groupKey} className="text-xs">
                  <div
                    onClick={() => toggleGroup(group.groupKey)}
                    className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {isOpen ? (
                        <ChevronUp size={14} className="text-slate-400 shrink-0" />
                      ) : (
                        <ChevronDown size={14} className="text-slate-400 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-slate-900 dark:text-white">
                            {group.customerName}
                          </span>
                          <span
                            style={brandMeta.badgeStyle}
                            className="inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-bold"
                          >
                            {brandMeta.shortLabel}
                          </span>
                          <Badge variant="neutral" size="xs">
                            {formatDigits(group.orderCount, numFmt)} order{group.orderCount > 1 ? 's' : ''}
                          </Badge>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {group.customerPhone || 'No phone'} · Oldest:{' '}
                          <span className="font-mono">{formatFinDateLabel(group.oldestDueDate, numFmt)}</span> (
                          {formatDigits(group.oldestAgeDays, numFmt)}d)
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 font-mono">
                      <div className="hidden sm:flex items-center gap-1.5 text-[10px]">
                        {group.bucket0_7 > 0 && (
                          <Badge variant="success" size="xs">0–7d: {fmt(group.bucket0_7)}</Badge>
                        )}
                        {group.bucket8_30 > 0 && (
                          <Badge variant="warning" size="xs">8–30d: {fmt(group.bucket8_30)}</Badge>
                        )}
                        {group.bucket31Plus > 0 && (
                          <Badge variant="danger" size="xs">31+d: {fmt(group.bucket31Plus)}</Badge>
                        )}
                      </div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white">
                        {fmt(group.totalDue)}
                      </div>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="bg-slate-50/75 dark:bg-slate-950/60 px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 space-y-2">
                      {group.orders.map((ordItem) => (
                        <div
                          key={ordItem.orderId}
                          className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900"
                        >
                          <div className="space-y-0.5">
                            <button
                              type="button"
                              onClick={() => onOpenOrder?.(ordItem.orderId)}
                              className="inline-flex items-center gap-1 font-mono font-bold text-slate-900 dark:text-white hover:text-[#D4AF37] cursor-pointer"
                            >
                              <span>{ordItem.invoiceLabel}</span>
                              {onOpenOrder && <ExternalLink size={10} />}
                            </button>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              Date: {formatFinDateLabel(ordItem.orderDateIso, numFmt)} · Product:{' '}
                              {fmt(ordItem.productTotal)} · Delivery Billed (excluded):{' '}
                              {fmt(ordItem.deliveryChargeBilled)} · Paid: {fmt(ordItem.amountPaid)}
                            </div>
                          </div>

                          <div className="flex items-center gap-2.5">
                            <span className="font-mono font-bold text-rose-600 dark:text-rose-400">
                              Due: {fmt(ordItem.productDue)}
                            </span>
                            <Button
                              variant="primary"
                              size="xs"
                              onClick={() => openCollectModal(ordItem)}
                              leftIcon={<Banknote size={12} />}
                            >
                              Collect Payment
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {(breakdown.customerGroups.length > PAGE_SIZE || orderHasMore) && (
          <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              Page {formatDigits(duePage + 1, numFmt)} of {formatDigits(dueTotalPages, numFmt)}
              {orderHasMore ? ' · More due orders in Firestore' : ''}
            </span>
            <div className="flex items-center gap-1.5">
              {orderHasMore && (
                <Button
                  variant="secondary"
                  size="xs"
                  isLoading={loadingMoreOrders}
                  onClick={() => void handleLoadMoreOrders()}
                >
                  Load More (+{PAGE_SIZE})
                </Button>
              )}
              <Button
                variant="outline"
                size="xs"
                disabled={duePage <= 0}
                onClick={() => setDuePage((p) => Math.max(0, p - 1))}
                leftIcon={<ChevronLeft size={12} />}
              >
                Prev
              </Button>
              <Button
                variant="outline"
                size="xs"
                disabled={duePage + 1 >= dueTotalPages}
                onClick={() => setDuePage((p) => Math.min(dueTotalPages - 1, p + 1))}
                rightIcon={<ChevronRight size={12} />}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* (b) MONEY WITH COURIERS (COD IN TRANSIT) */}
      <Card
        header={
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <div className="flex items-center gap-2">
              <Truck size={15} className="text-[#D4AF37]" />
              <div>
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                  (b) Money With Couriers (COD in Transit) · {fmt(breakdown.totalCourierCodInTransit)}
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Tracked separately by external courier; settle directly in Courier Settlement.
                </p>
              </div>
            </div>
            <Button
              variant="outline"
              size="xs"
              onClick={() => onNavigate('fin_courier')}
              rightIcon={<ArrowRight size={12} />}
            >
              Open Courier Settlement
            </Button>
          </div>
        }
        padding="md"
      >
        {breakdown.courierSummaries.length === 0 ? (
          <div className="text-xs text-slate-500 py-2">
            No unsettled external courier COD in transit.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {breakdown.courierSummaries.map((cs) => (
              <div
                key={cs.courierId}
                className="p-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-1.5"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900 dark:text-white">
                    {cs.courierName}
                  </span>
                  <Badge variant="gold" size="xs">
                    {formatDigits(cs.orderCount, numFmt)} orders
                  </Badge>
                </div>
                <div className="text-base font-mono font-bold text-slate-900 dark:text-white">
                  {fmt(cs.totalCodInTransit)}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  With courier: {formatDigits(cs.withCourierCount, numFmt)} · Awaiting:{' '}
                  {formatDigits(cs.deliveredAwaitingCount, numFmt)} · Disputed:{' '}
                  {formatDigits(cs.disputedCount, numFmt)} · Oldest:{' '}
                  {formatDigits(cs.oldestAgeDays, numFmt)}d
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* (c) CUSTOMER ADVANCES HELD (PRE-ORDERS RECONCILED AGAINST COA 2100) */}
      <Card
        header={
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <div>
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                (c) Customer Advances Held ({formatDigits(breakdown.advancesRows.length, numFmt)})
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Active Pre-Orders with advance paid vs COA 2100 (Customer Advances) balance.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
              <Badge variant="neutral" size="xs">
                Pre-Orders: {fmt(breakdown.operationalAdvancesTotal)}
              </Badge>
              <Badge variant="info" size="xs">
                COA 2100: {fmt(breakdown.coa2100Balance)}
              </Badge>
              <Badge
                variant={Math.abs(breakdown.advancesVariance) <= 0.01 ? 'success' : 'warning'}
                size="xs"
              >
                Diff: {formatBDTAmount(breakdown.advancesVariance, numFmt, { showPlus: true })}
              </Badge>
            </div>
          </div>
        }
        padding="none"
      >
        {pagedAdvancesRows.length === 0 ? (
          <div className="p-5 text-xs text-slate-500">
            No active pre-order advances matching current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 text-[10px] font-bold uppercase text-slate-500">
                  <th className="py-2 px-3">Date</th>
                  <th className="py-2 px-3">Pre-Order</th>
                  <th className="py-2 px-3">Brand</th>
                  <th className="py-2 px-3">Customer</th>
                  <th className="py-2 px-3">Status</th>
                  <th className="py-2 px-3 text-right">Advance Held</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {pagedAdvancesRows.map((row) => {
                  const bMeta = formatBrandBadgeMeta(row.sellingBrand, subBrands, companySettings);
                  return (
                    <tr key={row.id}>
                      <td className="py-2 px-3 font-mono text-slate-600 dark:text-slate-300">
                        {formatFinDateLabel(row.date, numFmt)}
                      </td>
                      <td className="py-2 px-3 font-mono font-bold text-slate-900 dark:text-white">
                        {row.linkedNumber}
                      </td>
                      <td className="py-2 px-3">
                        <span
                          style={bMeta.badgeStyle}
                          className="inline-flex px-1.5 py-0.5 rounded border text-[10px] font-bold"
                        >
                          {bMeta.shortLabel}
                        </span>
                      </td>
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {row.customerName}
                        </div>
                        <div className="text-[11px] text-slate-500">{row.customerPhone}</div>
                      </td>
                      <td className="py-2 px-3">
                        <Badge variant="info" size="xs">{row.status}</Badge>
                      </td>
                      <td className="py-2 px-3 text-right font-mono font-bold text-slate-900 dark:text-white">
                        {fmt(row.amount)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {(breakdown.advancesRows.length > PAGE_SIZE || preOrderHasMore) && (
          <div className="px-4 py-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              Page {formatDigits(advPage + 1, numFmt)} of {formatDigits(advTotalPages, numFmt)}
              {preOrderHasMore ? ' · More pre-order advances in Firestore' : ''}
            </span>
            <div className="flex items-center gap-1.5">
              {preOrderHasMore && (
                <Button
                  variant="secondary"
                  size="xs"
                  isLoading={loadingMorePos}
                  onClick={() => void handleLoadMorePreOrders()}
                >
                  Load More (+{PAGE_SIZE})
                </Button>
              )}
              <Button
                variant="outline"
                size="xs"
                disabled={advPage <= 0}
                onClick={() => setAdvPage((p) => Math.max(0, p - 1))}
              >
                Prev
              </Button>
              <Button
                variant="outline"
                size="xs"
                disabled={advPage + 1 >= advTotalPages}
                onClick={() => setAdvPage((p) => Math.min(advTotalPages - 1, p + 1))}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* Collect Payment Modal (with payments_txn_locks TrxID check) */}
      <Modal
        isOpen={Boolean(collectTarget)}
        onClose={() => !collectSubmitting && setCollectTarget(null)}
        title={`Collect Due Payment · ${collectTarget?.invoiceLabel || ''}`}
        subtitle={
          collectTarget
            ? `${collectTarget.order.customerName} · Product Due ${fmt(collectTarget.productDue)}`
            : undefined
        }
        size="sm"
      >
        <div className="space-y-3 text-xs">
          {collectError && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 flex items-center gap-2">
              <AlertTriangle size={13} className="shrink-0" />
              <span>{collectError}</span>
            </div>
          )}

          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Amount to Collect
            </label>
            <NumberInput value={collectAmount} format={numFmt} onChange={setCollectAmount} />
          </div>

          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Payment Method
            </label>
            <select
              value={collectMethod}
              onChange={(e) => setCollectMethod(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            >
              <option value="Cash">Cash received (deposited to City Bank)</option>
              <option value="bKash">bKash</option>
              <option value="Nagad">Nagad</option>
              <option value="Rocket">Rocket</option>
              <option value="Upay">Upay</option>
              <option value="City Bank">City Bank</option>
            </select>
          </div>

          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Transaction ID / Reference{' '}
              {NON_CASH_METHODS.has(collectMethod) ? '(Required · Duplicate Protected)' : '(Optional)'}
            </label>
            <input
              type="text"
              value={collectRefNo}
              onChange={(e) => setCollectRefNo(e.target.value)}
              placeholder={NON_CASH_METHODS.has(collectMethod) ? 'e.g. TRX998811' : 'Optional receipt ref'}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
            />
          </div>

          <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
            <ShieldCheck size={13} className="text-emerald-500 shrink-0" />
            <span>
              Atomically updates order payment, invoice, and{' '}
              <span className="font-mono">fin_ledger</span> (with TrxID duplicate lock).
            </span>
          </div>

          <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button variant="ghost" size="sm" onClick={() => setCollectTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              isLoading={collectSubmitting}
              onClick={() => void handleConfirmCollect()}
            >
              Confirm Payment
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default FinanceCustomerDueView;
