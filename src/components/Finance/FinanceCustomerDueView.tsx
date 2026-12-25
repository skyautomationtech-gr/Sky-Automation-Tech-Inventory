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
import { Badge, Button, EmptyState, Modal, useToast } from '../../design-system';
import { FinanceHeaderBar } from './FinanceHeaderBar';
import { NumberInput } from './NumberInput';
import { AnimatedMoney, formatCountDisplay } from './finUiKit';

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
        const msg = err?.message || 'গ্রাহকের বাকি ও অগ্রিমের তথ্য লোড করা যায়নি।';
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
      showToast(err?.message || 'আরো বকেয়া অর্ডার লোড করা যায়নি।', 'error');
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
      showToast(err?.message || 'আরো প্রি-অর্ডার অগ্রিম লোড করা যায়নি।', 'error');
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
      setCollectError('শূন্যের চেয়ে বেশি পরিমাণ লিখুন।');
      return;
    }
    const maxAllowed = roundMoney2(collectTarget.productDue + collectTarget.deliveryChargeBilled);
    if (amt > maxAllowed) {
      setCollectError(`পরিমাণ বাকি টাকার (${fmt(maxAllowed)}) চেয়ে বেশি হতে পারবে না।`);
      return;
    }
    if (NON_CASH_METHODS.has(collectMethod) && !collectRefNo.trim()) {
      setCollectError(`${collectMethod}-এর জন্য ট্রানজ্যাকশন আইডি/রেফারেন্স বাধ্যতামূলক।`);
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
      showToast(`${collectTarget.invoiceLabel}-এ ${fmt(amt)} আদায় হয়েছে।`, 'success');
      setCollectTarget(null);
      await loadWorkspace(true);
    } catch (err: any) {
      setCollectError(err?.message || 'পেমেন্ট সেভ করা যায়নি।');
    } finally {
      setCollectSubmitting(false);
    }
  };

  const handleExport = async (kind: 'excel' | 'pdf') => {
    if (exporting) return;
    setExporting(kind);
    try {
      const columns = [
        { key: 'brand', header: 'ব্র্যান্ড', width: 12 },
        { key: 'customer', header: 'গ্রাহক', width: 22 },
        { key: 'phone', header: 'ফোন', width: 16 },
        { key: 'orders', header: 'অর্ডার', numeric: false, width: 10 },
        { key: 'oldestDate', header: 'পুরনো বাকি', width: 14 },
        { key: 'age0_7', header: '০–৭ দিন', numeric: true, width: 14 },
        { key: 'age8_30', header: '৮–৩০ দিন', numeric: true, width: 14 },
        { key: 'age31', header: '৩১+ দিন', numeric: true, width: 14 },
        { key: 'totalDue', header: 'মোট বাকি', numeric: true, width: 16 },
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
      const filterSummary = `ব্র্যান্ড: ${brandFilter === 'ALL' ? 'সব' : brandFilter} | তারিখ: ${
        startDate || 'সব'
      } থেকে ${endDate || 'আজ'}`;
      if (kind === 'excel') {
        await exportFinanceTableToExcel({
          title: 'গ্রাহকের বাকি ও এজিং রিপোর্ট',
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
          title: 'গ্রাহকের বাকি ও এজিং রিপোর্ট',
          filename: `customer_due_${brandFilter.toLowerCase()}`,
          brandCode: brandFilter,
          filterSummary,
          columns,
          rows,
          kpis: [
            { label: 'মোট গ্রাহকের বাকি', value: fmt(breakdown.totalCustomerDue) },
            { label: 'কুরিয়ারে থাকা COD', value: fmt(breakdown.totalCourierCodInTransit) },
            { label: 'গ্রাহকের অগ্রিম', value: fmt(breakdown.operationalAdvancesTotal) },
          ],
          numberFormat: numFmt,
          subBrands,
          companySettings,
        });
      }
      showToast(`গ্রাহকের বাকি ${kind.toUpperCase()} এক্সপোর্ট হয়েছে।`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'এক্সপোর্ট করা যায়নি।', 'error');
    } finally {
      setExporting(null);
    }
  };

  const advancesMatch = Math.abs(breakdown.advancesVariance) <= 0.01;

  return (
    <div className="space-y-3.5">
      <FinanceHeaderBar
        activeTab="fin_customer_due"
        onNavigate={onNavigate}
        settings={settings}
        loading={loading}
        onRefresh={() => void loadWorkspace(true)}
        numberFormat={numFmt}
      />

      {errorMsg && (
        <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300 fin-enter">
          <AlertCircle size={14} className="shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Filters & Exports */}
      <div className="fin-glass-card rounded-2xl p-3 fin-enter">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={brandFilter}
              onChange={(e) => setBrandFilter(e.target.value)}
              aria-label="ব্র্যান্ড অনুযায়ী ফিল্টার"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
            >
              <option value="ALL">সব ব্র্যান্ড</option>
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
                placeholder="গ্রাহক, ফোন, INV/PO..."
                className="pl-7 pr-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white w-44 sm:w-52"
              />
            </div>

            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              aria-label="শুরুর তারিখ"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs font-mono text-slate-900 dark:text-white"
            />
            <span className="text-xs text-slate-500">থেকে</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              aria-label="শেষ তারিখ"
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
                তারিখ মুছুন
              </Button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="xs"
              disabled={exporting !== null || loading}
              isLoading={exporting === 'excel'}
              onClick={() => void handleExport('excel')}
              leftIcon={<FileSpreadsheet size={12} />}
              className="fin-btn-motion"
            >
              Excel
            </Button>
            <Button
              variant="outline"
              size="xs"
              disabled={exporting !== null || loading}
              isLoading={exporting === 'pdf'}
              onClick={() => void handleExport('pdf')}
              leftIcon={<Download size={12} />}
              className="fin-btn-motion"
            >
              PDF
            </Button>
          </div>
        </div>
      </div>

      {/* Compact Aging Cards */}
      {loading ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div key={idx} className="fin-glass-card rounded-2xl p-3 space-y-2 animate-pulse">
              <div className="h-3 w-20 rounded bg-slate-200 dark:bg-slate-800" />
              <div className="h-6 w-24 rounded bg-slate-200 dark:bg-slate-800" />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 fin-enter fin-enter-d1">
          <div className="fin-glass-card fin-card-hover rounded-2xl p-3">
            <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
              মোট গ্রাহকের বাকি
            </div>
            <div className="mt-1 text-lg sm:text-xl font-bold text-slate-900 dark:text-white">
              <AnimatedMoney value={breakdown.totalCustomerDue} format={numFmt} />
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              শুধু পণ্যের মূল্য (ডেলিভারি বাদে)
            </div>
          </div>
          <div className="fin-glass-card fin-card-hover rounded-2xl p-3">
            <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
              {formatDigits('0–7', numFmt)} দিন
            </div>
            <div className="mt-1 text-lg sm:text-xl font-bold text-emerald-700 dark:text-emerald-400">
              <AnimatedMoney value={breakdown.agingSummary.bucket0_7} format={numFmt} />
            </div>
          </div>
          <div className="fin-glass-card fin-card-hover rounded-2xl p-3">
            <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
              {formatDigits('8–30', numFmt)} দিন
            </div>
            <div className="mt-1 text-lg sm:text-xl font-bold text-amber-700 dark:text-[#E2C255]">
              <AnimatedMoney value={breakdown.agingSummary.bucket8_30} format={numFmt} />
            </div>
          </div>
          <div className="fin-glass-card fin-card-hover rounded-2xl p-3">
            <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
              {formatDigits('31+', numFmt)} দিন
            </div>
            <div className="mt-1 text-lg sm:text-xl font-bold text-rose-600 dark:text-rose-400">
              <AnimatedMoney value={breakdown.agingSummary.bucket31Plus} format={numFmt} />
            </div>
          </div>
        </div>
      )}

      {/* (ক) গ্রাহকের কাছে পাওনা */}
      <div className="fin-glass-card rounded-2xl overflow-hidden fin-enter fin-enter-d2">
        <div className="px-3.5 py-2.5 border-b border-slate-200/70 dark:border-slate-800/80 flex items-center gap-2">
          <UserCheck size={15} className="text-[#D4AF37] shrink-0" />
          <div>
            <h2 className="text-[15px] font-semibold text-slate-900 dark:text-white">
              (ক) গ্রাহকের কাছে পাওনা ({formatCountDisplay(breakdown.customerGroups.length, numFmt)})
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              ব্র্যান্ড ও গ্রাহক অনুযায়ী আলাদা হিসাব; বাইরের কুরিয়ারের COD এতে নেই।
            </p>
          </div>
        </div>

        {loading ? (
          <div className="p-4 space-y-2.5 animate-pulse">
            {Array.from({ length: 3 }).map((_, idx) => (
              <div key={idx} className="h-11 rounded-lg bg-slate-200/70 dark:bg-slate-800/70" />
            ))}
          </div>
        ) : pagedCustomerGroups.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<CheckCircle2 size={24} className="text-emerald-500" />}
              title="কোনো গ্রাহকের বাকি নেই"
              description="এই ফিল্টারে কোনো বকেয়া অর্ডার পাওয়া যায়নি।"
            />
          </div>
        ) : (
          <div className="divide-y divide-slate-100/80 dark:divide-slate-800/70">
            {pagedCustomerGroups.map((group) => {
              const isOpen = expandedGroups.has(group.groupKey);
              const brandMeta = formatBrandBadgeMeta(group.sellingBrand, subBrands, companySettings);
              return (
                <div key={group.groupKey} className="text-[13px]">
                  <div
                    onClick={() => toggleGroup(group.groupKey)}
                    className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 hover:bg-slate-50/70 dark:hover:bg-slate-800/35 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {isOpen ? (
                        <ChevronUp size={14} className="text-slate-400 shrink-0" />
                      ) : (
                        <ChevronDown size={14} className="text-slate-400 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-slate-900 dark:text-white">
                            {group.customerName}
                          </span>
                          <span
                            style={brandMeta.badgeStyle}
                            className="inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-bold"
                          >
                            {brandMeta.shortLabel}
                          </span>
                          <Badge variant="neutral" size="xs">
                            {formatCountDisplay(group.orderCount, numFmt)}টি অর্ডার
                          </Badge>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          {group.customerPhone || 'ফোন নেই'} · পুরনো:{' '}
                          <span className="font-mono">{formatFinDateLabel(group.oldestDueDate, numFmt)}</span> (
                          {formatCountDisplay(group.oldestAgeDays, numFmt)} দিন)
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 tabular-nums">
                      <div className="hidden sm:flex items-center gap-1 text-[10px]">
                        {group.bucket0_7 > 0 && (
                          <Badge variant="success" size="xs">
                            {formatDigits('0–7', numFmt)} দিন: {fmt(group.bucket0_7)}
                          </Badge>
                        )}
                        {group.bucket8_30 > 0 && (
                          <Badge variant="warning" size="xs">
                            {formatDigits('8–30', numFmt)} দিন: {fmt(group.bucket8_30)}
                          </Badge>
                        )}
                        {group.bucket31Plus > 0 && (
                          <Badge variant="danger" size="xs">
                            {formatDigits('31+', numFmt)} দিন: {fmt(group.bucket31Plus)}
                          </Badge>
                        )}
                      </div>
                      <div className="text-[15px] font-bold text-slate-900 dark:text-white">
                        {fmt(group.totalDue)}
                      </div>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="bg-slate-50/75 dark:bg-slate-950/50 px-3.5 py-2.5 border-t border-slate-100 dark:border-slate-800 space-y-2">
                      {group.orders.map((ordItem) => (
                        <div
                          key={ordItem.orderId}
                          className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 text-[12px]"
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
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              তারিখ: {formatFinDateLabel(ordItem.orderDateIso, numFmt)} · পণ্য:{' '}
                              {fmt(ordItem.productTotal)} · ডেলিভারি (বাদে):{' '}
                              {fmt(ordItem.deliveryChargeBilled)} · পরিশোধিত: {fmt(ordItem.amountPaid)}
                            </div>
                          </div>

                          <div className="flex items-center gap-2.5">
                            <span className="tabular-nums font-bold text-rose-600 dark:text-rose-400">
                              বাকি: {fmt(ordItem.productDue)}
                            </span>
                            <Button
                              variant="primary"
                              size="xs"
                              onClick={() => openCollectModal(ordItem)}
                              leftIcon={<Banknote size={12} />}
                              className="fin-btn-motion"
                            >
                              টাকা নিন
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
          <div className="px-3.5 py-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
            <span className="tabular-nums">
              পৃষ্ঠা {formatCountDisplay(duePage + 1, numFmt)} /{' '}
              {formatCountDisplay(dueTotalPages, numFmt)}
              {orderHasMore ? ' · আরো বকেয়া অর্ডার আছে' : ''}
            </span>
            <div className="flex items-center gap-1.5">
              {orderHasMore && (
                <Button
                  variant="secondary"
                  size="xs"
                  isLoading={loadingMoreOrders}
                  onClick={() => void handleLoadMoreOrders()}
                >
                  আরো লোড (+{formatCountDisplay(PAGE_SIZE, numFmt)})
                </Button>
              )}
              <Button
                variant="outline"
                size="xs"
                disabled={duePage <= 0}
                onClick={() => setDuePage((p) => Math.max(0, p - 1))}
                leftIcon={<ChevronLeft size={12} />}
              >
                আগের
              </Button>
              <Button
                variant="outline"
                size="xs"
                disabled={duePage + 1 >= dueTotalPages}
                onClick={() => setDuePage((p) => Math.min(dueTotalPages - 1, p + 1))}
                rightIcon={<ChevronRight size={12} />}
              >
                পরের
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* (খ) কুরিয়ারের কাছে থাকা COD টাকা */}
      <div className="fin-glass-card rounded-2xl p-3.5 space-y-3 fin-enter fin-enter-d2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Truck size={15} className="text-[#D4AF37] shrink-0" />
            <div>
              <h2 className="text-[15px] font-semibold text-slate-900 dark:text-white tabular-nums">
                (খ) কুরিয়ারের কাছে থাকা COD টাকা · {fmt(breakdown.totalCourierCodInTransit)}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                কুরিয়ার সেটেলমেন্ট ট্যাব থেকে এই টাকাগুলো নিষ্পত্তি করুন।
              </p>
            </div>
          </div>
          <Button
            variant="outline"
            size="xs"
            onClick={() => onNavigate('fin_courier')}
            rightIcon={<ArrowRight size={12} />}
            className="fin-btn-motion"
          >
            কুরিয়ার সেটেলমেন্ট
          </Button>
        </div>

        {breakdown.courierSummaries.length === 0 ? (
          <div className="text-[12px] text-slate-500 py-2">
            বাইরের কোনো কুরিয়ারের কাছে অনিষ্পত্তিকৃত COD টাকা নেই।
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {breakdown.courierSummaries.map((cs) => (
              <div
                key={cs.courierId}
                className="p-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/45 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-bold text-slate-900 dark:text-white">
                    {cs.courierName}
                  </span>
                  <Badge variant="gold" size="xs">
                    {formatCountDisplay(cs.orderCount, numFmt)}টি অর্ডার
                  </Badge>
                </div>
                <div className="text-[17px] font-bold tabular-nums text-slate-900 dark:text-white">
                  {fmt(cs.totalCodInTransit)}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  চলমান: {formatCountDisplay(cs.withCourierCount, numFmt)} · অপেক্ষমান:{' '}
                  {formatCountDisplay(cs.deliveredAwaitingCount, numFmt)} · বিতর্কিত:{' '}
                  {formatCountDisplay(cs.disputedCount, numFmt)} · পুরনো:{' '}
                  {formatCountDisplay(cs.oldestAgeDays, numFmt)} দিন
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* (গ) গ্রাহকের অগ্রিম */}
      <div className="fin-glass-card rounded-2xl overflow-hidden fin-enter fin-enter-d3">
        <div className="px-3.5 py-2.5 border-b border-slate-200/70 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-semibold text-slate-900 dark:text-white">
              (গ) গ্রাহকের অগ্রিম ({formatCountDisplay(breakdown.advancesRows.length, numFmt)})
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              সক্রিয় প্রি-অর্ডারে জমা থাকা অগ্রিম ও হিসাবের মিল
            </p>
          </div>
          <div
            className="flex flex-wrap items-center gap-2 text-xs tabular-nums"
            title={`প্রি-অর্ডার অগ্রিম: ${fmt(breakdown.operationalAdvancesTotal)} · লেজার (2100): ${fmt(breakdown.coa2100Balance)}`}
          >
            <span className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
              মোট অগ্রিম: {fmt(breakdown.operationalAdvancesTotal)}
            </span>
            <Badge variant={advancesMatch ? 'success' : 'warning'} size="xs">
              {advancesMatch
                ? 'অগ্রিম মিলছে ✓'
                : `অমিল ${fmt(Math.abs(breakdown.advancesVariance))}`}
            </Badge>
          </div>
        </div>

        {pagedAdvancesRows.length === 0 ? (
          <div className="p-5 text-[12px] text-slate-500">
            এই ফিল্টারে কোনো সক্রিয় প্রি-অর্ডার অগ্রিম নেই।
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-[13px] border-collapse">
                <thead>
                  <tr className="border-b border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-950/50 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <th className="py-2 px-3">তারিখ</th>
                    <th className="py-2 px-3">প্রি-অর্ডার</th>
                    <th className="py-2 px-3">ব্র্যান্ড</th>
                    <th className="py-2 px-3">গ্রাহক</th>
                    <th className="py-2 px-3">অবস্থা</th>
                    <th className="py-2 px-3 text-right">জমা অগ্রিম</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100/80 dark:divide-slate-800/70">
                  {pagedAdvancesRows.map((row) => {
                    const bMeta = formatBrandBadgeMeta(row.sellingBrand, subBrands, companySettings);
                    return (
                      <tr key={row.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
                        <td className="py-2 px-3 font-mono text-[12px] text-slate-600 dark:text-slate-300">
                          {formatFinDateLabel(row.date, numFmt)}
                        </td>
                        <td className="py-2 px-3 font-mono text-[12px] font-bold text-slate-900 dark:text-white">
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
                          <div className="font-medium text-slate-900 dark:text-white">
                            {row.customerName}
                          </div>
                          <div className="text-[11px] text-slate-500">{row.customerPhone}</div>
                        </td>
                        <td className="py-2 px-3">
                          <Badge variant="info" size="xs">{row.status}</Badge>
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums font-bold text-slate-900 dark:text-white">
                          {fmt(row.amount)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800/80">
              {pagedAdvancesRows.map((row) => {
                const bMeta = formatBrandBadgeMeta(row.sellingBrand, subBrands, companySettings);
                return (
                  <div key={row.id} className="p-3 space-y-1 text-[12px]">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-mono font-bold text-slate-900 dark:text-white">
                          {row.linkedNumber}
                        </span>
                        <span
                          style={bMeta.badgeStyle}
                          className="inline-flex px-1.5 py-0.5 rounded border text-[10px] font-bold"
                        >
                          {bMeta.shortLabel}
                        </span>
                      </div>
                      <span className="tabular-nums font-bold text-slate-900 dark:text-white">
                        {fmt(row.amount)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-slate-600 dark:text-slate-300">
                      <span className="truncate font-medium">{row.customerName}</span>
                      <Badge variant="info" size="xs">{row.status}</Badge>
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      {formatFinDateLabel(row.date, numFmt)}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {(breakdown.advancesRows.length > PAGE_SIZE || preOrderHasMore) && (
          <div className="px-3.5 py-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
            <span className="tabular-nums">
              পৃষ্ঠা {formatCountDisplay(advPage + 1, numFmt)} /{' '}
              {formatCountDisplay(advTotalPages, numFmt)}
              {preOrderHasMore ? ' · আরো প্রি-অর্ডার অগ্রিম আছে' : ''}
            </span>
            <div className="flex items-center gap-1.5">
              {preOrderHasMore && (
                <Button
                  variant="secondary"
                  size="xs"
                  isLoading={loadingMorePos}
                  onClick={() => void handleLoadMorePreOrders()}
                >
                  আরো লোড (+{formatCountDisplay(PAGE_SIZE, numFmt)})
                </Button>
              )}
              <Button
                variant="outline"
                size="xs"
                disabled={advPage <= 0}
                onClick={() => setAdvPage((p) => Math.max(0, p - 1))}
              >
                আগের
              </Button>
              <Button
                variant="outline"
                size="xs"
                disabled={advPage + 1 >= advTotalPages}
                onClick={() => setAdvPage((p) => Math.min(advTotalPages - 1, p + 1))}
              >
                পরের
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Collect Payment Modal (with payments_txn_locks TrxID check) */}
      <Modal
        isOpen={Boolean(collectTarget)}
        onClose={() => !collectSubmitting && setCollectTarget(null)}
        title={`বাকি আদায় · ${collectTarget?.invoiceLabel || ''}`}
        subtitle={
          collectTarget
            ? `${collectTarget.order.customerName} · পণ্যের বাকি ${fmt(collectTarget.productDue)}`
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
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              আদায়ের পরিমাণ
            </label>
            <NumberInput value={collectAmount} format={numFmt} onChange={setCollectAmount} />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              পেমেন্ট মাধ্যম
            </label>
            <select
              value={collectMethod}
              onChange={(e) => setCollectMethod(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            >
              <option value="Cash">ক্যাশ (City Bank-এ জমা)</option>
              <option value="bKash">bKash</option>
              <option value="Nagad">Nagad</option>
              <option value="Rocket">Rocket</option>
              <option value="Upay">Upay</option>
              <option value="City Bank">City Bank</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              ট্রানজ্যাকশন আইডি / রেফারেন্স{' '}
              {NON_CASH_METHODS.has(collectMethod) ? '(বাধ্যতামূলক · ডুপ্লিকেট সুরক্ষিত)' : '(ঐচ্ছিক)'}
            </label>
            <input
              type="text"
              value={collectRefNo}
              onChange={(e) => setCollectRefNo(e.target.value)}
              placeholder={NON_CASH_METHODS.has(collectMethod) ? 'যেমন: TRX998811' : 'ঐচ্ছিক রসিদ নং'}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
            />
          </div>

          <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
            <ShieldCheck size={13} className="text-emerald-500 shrink-0" />
            <span>
              অর্ডার পেমেন্ট, ইনভয়েস এবং লেজার একসাথে নিরাপদে আপডেট হবে।
            </span>
          </div>

          <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button variant="ghost" size="sm" onClick={() => setCollectTarget(null)}>
              বাতিল
            </Button>
            <Button
              variant="primary"
              size="sm"
              isLoading={collectSubmitting}
              onClick={() => void handleConfirmCollect()}
            >
              পেমেন্ট নিশ্চিত করুন
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default FinanceCustomerDueView;
